import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Sql } from './db.ts'
import { acquireStoreOwner, sqliteLock } from './inspect.ts'

export interface ResetDataSummary {
  tasks: number
  connections: number
  messages: number
  sessions: number
  unsettled: number
}

export interface PendingResetMarker {
  version: 1
  requestedAt: number
  force: boolean
  instanceDigest: string | null
  sessionIds: string[]
  counts: ResetDataSummary
}

export interface ResetPluginResult {
  reset: true
  clearedSessions: number
  clearedProjcache: number
  clearedCluskit: boolean
}

const pendingName = 'cluskit-reset-pending.json'
const sessionPrefix = /^(?:session-cluskit-|cluskit-router-|cluskit-worker-)/u
const isWin = () => process.platform === 'win32'
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false })

export function pendingResetPath(home: string) {
  return join(home, pendingName)
}

function instanceDigestIfPresent(home: string): string | null {
  const dir = join(home, 'cluskit'), key = join(dir, 'instance.key')
  if (!stat(dir)?.isDirectory() || !stat(key)?.isFile()) return null
  const dirInfo = lstatSync(dir, { bigint: true })
  const fd = openSync(key, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.size !== 32 || st.nlink !== 1 || (!isWin() && (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0)))
      throw Error('invalid_instance_key')
    return createHash('sha256').update(dirInfo.dev.toString() + ':' + dirInfo.ino + '\0').update(readFileSync(fd)).digest('hex')
  } finally { closeSync(fd) }
}

function assertPrivateMarker(file: string) {
  const st = lstatSync(file)
  if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) throw Error('unsafe_reset_marker')
  if (!isWin() && (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0)) throw Error('unsafe_reset_marker')
}

export function readPendingReset(home: string): PendingResetMarker | null {
  const file = pendingResetPath(home)
  if (!stat(file)) return null
  assertPrivateMarker(file)
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<PendingResetMarker>
  if (!raw || raw.version !== 1 || typeof raw.requestedAt !== 'number' || typeof raw.force !== 'boolean'
    || (raw.instanceDigest !== null && (typeof raw.instanceDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.instanceDigest)))
    || !raw.counts || ['tasks','connections','messages','sessions','unsettled'].some(k => !Number.isSafeInteger(raw.counts?.[k as keyof ResetDataSummary]))
    || !Array.isArray(raw.sessionIds) || raw.sessionIds.some(x => typeof x !== 'string'))
    throw Error('invalid_reset_marker')
  return raw as PendingResetMarker
}

export function writePendingReset(home: string, marker: Omit<PendingResetMarker, 'instanceDigest'>): PendingResetMarker {
  const full: PendingResetMarker = { ...marker, instanceDigest: instanceDigestIfPresent(home) }
  const file = pendingResetPath(home)
  if (stat(file)) assertPrivateMarker(file)
  writeFileSync(file, JSON.stringify(full, null, 2) + '\n', { mode: 0o600, flush: true })
  return full
}

export function clearPendingReset(home: string): boolean {
  const file = pendingResetPath(home)
  if (!stat(file)) return false
  assertPrivateMarker(file)
  rmSync(file, { force: true })
  return true
}

function safeCount(sql: Sql, table: string, where = ''): number {
  if (!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return 0
  const row = sql.prepare(`SELECT count(*) AS n FROM ${table}${where ? ' WHERE ' + where : ''}`).get()
  return Number(row?.n ?? 0)
}

export function readResetSummaryIn(sql: Sql): ResetDataSummary {
  const tasks = safeCount(sql, 'tasks')
  const connections = safeCount(sql, 'mcp_connections')
  const messages = safeCount(sql, 'assistant_inputs')
  const sessions = safeCount(sql, 'assistant_session_members')
  const unsettled =
    safeCount(sql, 'ops_operations', "effect_state IN ('prepared','dispatched','unknown')") +
    safeCount(sql, 'publications', "status IN ('dispatched','unknown')") +
    safeCount(sql, 'physical_holds', 'released_at IS NULL') +
    safeCount(sql, 'ops_waits', 'closed_at IS NULL') +
    safeCount(sql, 'discovery_scan_leases', 'settled_at IS NULL AND submitted_at IS NOT NULL')
  return { tasks, connections, messages, sessions, unsettled }
}

export function collectCluskitSessionIdsIn(sql: Sql): string[] {
  const ids = new Set<string>()
  const addFrom = (table: string, col: string) => {
    if (!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return
    for (const row of sql.prepare(`SELECT DISTINCT ${col} AS sid FROM ${table} WHERE ${col} IS NOT NULL`).all()) {
      if (typeof row.sid === 'string' && row.sid) ids.add(row.sid)
    }
  }
  addFrom('assistant_session_members', 'session_id')
  addFrom('assistant_display_bindings', 'display_session_id')
  addFrom('router_epochs', 'source_session_id')
  addFrom('router_epochs', 'execution_session_id')
  addFrom('run_assignments', 'execution_session_id')
  addFrom('mcp_session_authority', 'assistant_session_id')
  addFrom('assistant_chat_jobs', 'session_id')
  return [...ids]
}

function readHeaderSessionId(sessionDir: string): string | null {
  for (const name of ['header.json', 'events.jsonl']) {
    const file = join(sessionDir, name)
    const info = stat(file)
    if (!info?.isFile() || info.isSymbolicLink()) continue
    try {
      const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0]?.trim()
      if (!firstLine) continue
      const parsed = JSON.parse(firstLine) as { id?: unknown; header?: { id?: unknown } }
      const id = typeof parsed.id === 'string' ? parsed.id : typeof parsed.header?.id === 'string' ? parsed.header.id : null
      if (id) return id
    } catch { /* Ignore unreadable headers */ }
  }
  return null
}

function collectDiskInfo(home: string, force: boolean, extraSessionIds: readonly string[]) {
  const ids = new Set(extraSessionIds)
  const dbFile = join(home, 'cluskit', 'ops.db')
  if (stat(dbFile)?.isFile()) {
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(dbFile, { readOnly: true })
      db.exec('PRAGMA busy_timeout=5000')
      const sql: Sql = { exec: s => db!.exec(s), prepare: s => db!.prepare(s) }
      const summary = readResetSummaryIn(sql)
      if (!force && summary.unsettled > 0) throw Error('reset_unsettled_work')
      for (const sid of collectCluskitSessionIdsIn(sql)) ids.add(sid)
    } catch (e) {
      if (e instanceof Error && e.message === 'reset_unsettled_work') throw e
      if (!force) throw e
    } finally {
      db?.close()
    }
  }
  return ids
}

export function resetPluginData(
  home: string,
  options: { force?: boolean; sessionIds?: readonly string[]; keepOwnerLock?: boolean } = {},
): ResetPluginResult {
  return executeReset(home, options)!
}

function executeReset(home: string, options: { force?: boolean; sessionIds?: readonly string[]; keepOwnerLock?: boolean }, pending?: PendingResetMarker): ResetPluginResult | null {
  const root = existsSync(home) ? realpathSync(home) : home
  const force = options.force === true
  const cluskitDir = join(root, 'cluskit')
  const hasCluskit = Boolean(stat(cluskitDir)?.isDirectory())
  let owner: DatabaseSync | undefined
  if (hasCluskit) {
    owner = acquireStoreOwner(root, 'exclusive')
  }
  let sessionIds: Set<string>
  try {
    if (pending) {
      const marker = readPendingReset(root)
      if (!marker || marker.requestedAt !== pending.requestedAt || marker.instanceDigest !== pending.instanceDigest) return null
      if (!marker.instanceDigest || marker.instanceDigest !== instanceDigestIfPresent(root)) {
        clearPendingReset(root)
        return null
      }
    }
    if (hasCluskit) {
      const cogFile = join(cluskitDir, 'cognition.sqlite')
      if (stat(cogFile)?.isFile()) sqliteLock(cogFile, 'exclusive').close()
    }
    sessionIds = collectDiskInfo(root, force, options.sessionIds ?? [])
    if (hasCluskit) {
      for (const entry of readdirSync(cluskitDir)) {
        if (['owner.sqlite', 'owner.sqlite-wal', 'owner.sqlite-shm', 'owner.sqlite-journal'].includes(entry)) continue
        rmSync(join(cluskitDir, entry), { recursive: true, force: true })
      }
    }
  } finally {
    owner?.close()
  }
  if (hasCluskit && !options.keepOwnerLock) {
    rmSync(cluskitDir, { recursive: true, force: true })
  }

  rmSync(join(root, '.cluskit-control-locks'), { recursive: true, force: true })
  rmSync(join(root, 'cluskit-control-plane.json'), { force: true })

  let clearedSessions = 0
  const sessionsDir = join(root, 'sessions')
  if (stat(sessionsDir)?.isDirectory()) {
    for (const entry of readdirSync(sessionsDir)) {
      const full = join(sessionsDir, entry)
      if (!stat(full)?.isDirectory()) continue
      for (const segment of readdirSync(full)) {
        const session = join(full, segment)
        if (!stat(session)?.isDirectory()) continue
        // DSH encodeSegment escapes UTF-16 code units as ~XXXX.
        const id = readHeaderSessionId(session) ?? segment.replace(/~([0-9A-F]{4})/gu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
        if (!sessionPrefix.test(id) && !sessionIds.has(id)) continue
        rmSync(session, { recursive: true, force: true })
        clearedSessions++
      }
    }
  }

  let clearedProjcache = 0
  const cacheDir = join(root, 'storages', 'session_projcache', 'sessions')
  if (stat(cacheDir)?.isDirectory()) {
    for (const entry of readdirSync(cacheDir)) {
      if (!entry.endsWith('.json')) continue
      const sid = entry.slice(0, -5)
      if (sessionPrefix.test(sid) || sessionIds.has(sid)) {
        rmSync(join(cacheDir, entry), { force: true })
        clearedProjcache++
      }
    }
  }

  clearPendingReset(root)
  return { reset: true, clearedSessions, clearedProjcache, clearedCluskit: hasCluskit }
}

export function consumePendingReset(home: string, keepOwnerLock = true): ResetPluginResult | null {
  const marker = readPendingReset(home)
  if (!marker) return null
  return executeReset(home, { force: marker.force, sessionIds: marker.sessionIds, keepOwnerLock }, marker)
}
