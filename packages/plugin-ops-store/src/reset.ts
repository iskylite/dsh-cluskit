import { createHash } from 'node:crypto'
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { OpsDatabase, type Sql } from './db.ts'
import { acquireStoreOwner, sqliteLock } from './inspect.ts'

export const ALL_RESET_SCOPES = ['conversations', 'ledger', 'templates', 'mcp', 'policies'] as const
export type ResetScope = (typeof ALL_RESET_SCOPES)[number]

const scopeSet = new Set<string>(ALL_RESET_SCOPES)
const policySettingKeys = ['sensing', 'mcp_soft_nudge', 'backup_schedule', 'internal_ledger_tools', 'default_permission'] as const

export function normalizeResetScopes(raw?: readonly string[] | null): ResetScope[] {
  if (raw === undefined || raw === null) return [...ALL_RESET_SCOPES]
  if (!Array.isArray(raw) || raw.length === 0) throw Error('invalid_reset_scopes')
  const picked = new Set<ResetScope>()
  for (const item of raw) {
    if (typeof item !== 'string' || !scopeSet.has(item)) throw Error('invalid_reset_scopes')
    picked.add(item as ResetScope)
  }
  // Ledger business records (benchmark_runs, incidents, deliveries, etc.) reference tasks.
  if (picked.has('ledger')) picked.add('conversations')
  return ALL_RESET_SCOPES.filter(scope => picked.has(scope))
}

export function isFullResetScopes(scopes: readonly ResetScope[]): boolean {
  return scopes.length === ALL_RESET_SCOPES.length && ALL_RESET_SCOPES.every(s => scopes.includes(s))
}

export function parseResetScopesArg(value: string): ResetScope[] {
  const parts = value.split(',').map(s => s.trim()).filter(Boolean)
  return normalizeResetScopes(parts)
}

export interface ResetDataSummary {
  tasks: number
  connections: number
  messages: number
  sessions: number
  unsettled: number
  traces?: number
  assets?: number
  benchmarks?: number
  incidents?: number
  templates?: number
  skills?: number
  memories?: number
  modelPolicies?: number
  schedules?: number
}

export interface PendingResetMarker {
  version: 1
  requestedAt: number
  force: boolean
  instanceDigest: string | null
  sessionIds: string[]
  counts: ResetDataSummary
  scopes?: ResetScope[]
}

export interface ResetPluginResult {
  reset: true
  scopes: ResetScope[]
  fullReset: boolean
  clearedSessions: number
  clearedProjcache: number
  clearedCluskit: boolean
}

const pendingName = 'cluskit-reset-pending.json'
const sessionPrefix = /^(?:session-cluskit-|cluskit-router-|cluskit-worker-)/u
const isWin = () => process.platform === 'win32'
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false })
const ownerLockFiles = new Set(['owner.sqlite', 'owner.sqlite-wal', 'owner.sqlite-shm', 'owner.sqlite-journal'])

// Tables copied into a fresh ops.db when preserving each unchecked scope (FK-safe order).
const PRESERVED_MCP_TABLES = [
  'mcp_connections',
  'mcp_connection_tools',
  'mcp_tool_async_contracts',
  'mcp_tool_components',
  'mcp_tool_display',
  'mcp_domain_classify_errors',
] as const

const PRESERVED_POLICY_TABLES = [
  'model_routing_policies',
  'model_routing_policy_revisions',
  'runtime_limits_v2',
  'runtime_limits_v3',
] as const

const PRESERVED_TEMPLATE_TABLES = [
  'benchmark_profiles',
  'benchmark_profile_default',
  'benchmark_profile_drafts',
  'debug_bundle_templates',
  'config_baseline_specs',
  'config_global_stage_switches',
  'configuration_baselines',
  'skill_bundles',
  'skill_bundle_files',
  'rsi_eval_policy',
  'memories',
] as const

const PRESERVED_LEDGER_TABLES = [
  'ops_assets',
  'asset_topology_relations',
  'asset_debug_bindings',
  'config_asset_template_choices',
] as const

const SINGLETON_REPLACE_TABLES = new Set([
  'benchmark_profile_default',
  'config_global_stage_switches',
  'rsi_eval_policy',
  'runtime_limits_v2',
  'runtime_limits_v3',
])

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
  if (raw.scopes !== undefined) {
    try {
      raw.scopes = normalizeResetScopes(raw.scopes)
    } catch {
      throw Error('invalid_reset_marker')
    }
  }
  return raw as PendingResetMarker
}

export function writePendingReset(home: string, marker: Omit<PendingResetMarker, 'instanceDigest'>): PendingResetMarker {
  const scopes = normalizeResetScopes(marker.scopes)
  const full: PendingResetMarker = { ...marker, scopes, instanceDigest: instanceDigestIfPresent(home) }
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

function tableExists(sql: Sql, table: string): boolean {
  return Boolean(sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
}

function safeCount(sql: Sql, table: string, where = ''): number {
  if (!tableExists(sql, table)) return 0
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
    safeCount(sql, 'discovery_scan_leases', 'settled_at IS NULL AND submitted_at IS NOT NULL') +
    safeCount(sql, 'mcp_jobs', "state='running'")
  const traces = safeCount(sql, 'mcp_connection_calls') + safeCount(sql, 'watchdog_events') + safeCount(sql, 'task_run_diagnostics')
  const assets = safeCount(sql, 'ops_assets')
  const benchmarks = safeCount(sql, 'benchmark_runs')
  const incidents = safeCount(sql, 'incidents')
  const templates = safeCount(sql, 'benchmark_profiles') + safeCount(sql, 'debug_bundle_templates') + safeCount(sql, 'config_baseline_specs')
  const skills = safeCount(sql, 'skill_bundles')
  const memories = safeCount(sql, 'memories')
  const modelPolicies = safeCount(sql, 'model_routing_policies')
  const schedules = safeCount(sql, 'assistant_schedule_heads')
  return { tasks, connections, messages, sessions, unsettled, traces, assets, benchmarks, incidents, templates, skills, memories, modelPolicies, schedules }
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

function listColumns(db: DatabaseSync, table: string): string[] {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(r => String(r.name))
}

function readTableSnapshot(db: DatabaseSync, table: string, where = '', params: readonly SQLInputValue[] = []): { columns: string[]; rows: Record<string, SQLInputValue>[] } | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return null
  const columns = listColumns(db, table)
  if (!columns.length) return null
  const rows = db.prepare(`SELECT * FROM ${table}${where ? ' WHERE ' + where : ''}`).all(...params) as Record<string, SQLInputValue>[]
  return { columns, rows }
}

function writeTableSnapshot(sql: Sql, targetCols: readonly string[], table: string, snap: { columns: string[]; rows: Record<string, SQLInputValue>[] } | null, replace = false) {
  if (!snap || !snap.rows.length) return
  const cols = snap.columns.filter(c => targetCols.includes(c))
  if (!cols.length) return
  const verb = replace ? 'INSERT OR REPLACE INTO' : 'INSERT INTO'
  const stmt = sql.prepare(`${verb} ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
  for (const row of snap.rows) {
    stmt.run(...cols.map(c => (row[c] ?? null) as SQLInputValue))
  }
}

function removeDbFiles(dir: string, base: string) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(join(dir, base + suffix), { force: true })
  }
}

export function rebuildOpsDbWithPreserved(cluskitDir: string, scopes: readonly ResetScope[], force: boolean) {
  const dbFile = join(cluskitDir, 'ops.db')
  if (!stat(dbFile)?.isFile()) return

  const clearLedger = scopes.includes('ledger')
  const clearTemplates = scopes.includes('templates')
  const clearMcp = scopes.includes('mcp')
  const clearPolicies = scopes.includes('policies')

  // FK-safe order of preserved root tables.
  const tableOrder: string[] = []
  if (!clearMcp) tableOrder.push(...PRESERVED_MCP_TABLES)
  if (!clearPolicies) tableOrder.push(...PRESERVED_POLICY_TABLES)
  if (!clearTemplates) tableOrder.push(...PRESERVED_TEMPLATE_TABLES)
  if (!clearLedger) tableOrder.push(...PRESERVED_LEDGER_TABLES)

  const snapshots = new Map<string, { columns: string[]; rows: Record<string, SQLInputValue>[] } | null>()
  let settingsSnap: { columns: string[]; rows: Record<string, SQLInputValue>[] } | null = null

  const oldDb = new DatabaseSync(dbFile, { readOnly: true })
  try {
    oldDb.exec('PRAGMA busy_timeout=5000')
    for (const table of tableOrder) {
      snapshots.set(table, readTableSnapshot(oldDb, table))
    }
    if (!clearMcp || !clearPolicies) {
      const clauses: string[] = []
      const params: SQLInputValue[] = []
      if (!clearMcp) clauses.push("key LIKE 'skills:%'")
      if (!clearPolicies) {
        clauses.push(`key IN (${policySettingKeys.map(() => '?').join(',')})`)
        params.push(...policySettingKeys)
      }
      settingsSnap = readTableSnapshot(oldDb, 'assistant_settings', clauses.join(' OR '), params)
    }
  } catch (e) {
    if (!force) throw e
  } finally {
    oldDb.close()
  }

  const stageDir = mkdtempSync(join(cluskitDir, '.cluskit-reset-stage-'))
  chmodSync(stageDir, 0o700)
  const stagedDbFile = join(stageDir, 'ops.db')
  try {
    writeFileSync(stagedDbFile, '', { mode: 0o600, flag: 'wx' })
    const fresh = new OpsDatabase(stagedDbFile, true)
    try {
      const targetColsByTable = new Map<string, string[]>()
      const inspector = new DatabaseSync(stagedDbFile, { readOnly: true })
      try {
        for (const table of tableOrder) {
          if (inspector.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
            targetColsByTable.set(table, listColumns(inspector, table))
          }
        }
        if (settingsSnap && inspector.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_settings'").get()) {
          targetColsByTable.set('assistant_settings', listColumns(inspector, 'assistant_settings'))
        }
      } finally {
        inspector.close()
      }

      fresh.writeTx(sql => {
        for (const table of tableOrder) {
          const snap = snapshots.get(table) ?? null
          const targetCols = targetColsByTable.get(table)
          if (!targetCols) continue
          writeTableSnapshot(sql, targetCols, table, snap, SINGLETON_REPLACE_TABLES.has(table))
        }
        if (settingsSnap) {
          const cols = targetColsByTable.get('assistant_settings')
          if (cols) writeTableSnapshot(sql, cols, 'assistant_settings', settingsSnap, true)
        }
      })

      const fkCheck = new DatabaseSync(stagedDbFile, { readOnly: true })
      try {
        const bad = fkCheck.prepare('PRAGMA foreign_key_check').get()
        if (bad) throw Error('reset_foreign_key_violation')
      } finally {
        fkCheck.close()
      }
    } finally {
      fresh.close()
    }

    removeDbFiles(cluskitDir, 'ops.db')
    chmodSync(stagedDbFile, 0o600)
    renameSync(stagedDbFile, dbFile)
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

export function clearTargetedScopesInPlace(cluskitDir: string, scopes: readonly ResetScope[]) {
  const dbFile = join(cluskitDir, 'ops.db')
  if (!stat(dbFile)?.isFile()) return
  const clearTemplates = scopes.includes('templates')
  const clearMcp = scopes.includes('mcp')
  const clearPolicies = scopes.includes('policies')

  // Immutable triggers guard benchmark_profiles / memories / configuration_baselines against DELETE.
  if (clearTemplates) throw Error('reset_templates_require_conversations')

  const db = new DatabaseSync(dbFile)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
    db.exec('BEGIN IMMEDIATE')
    try {
      if (clearMcp) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_settings'").get()) {
          db.prepare("DELETE FROM assistant_settings WHERE key LIKE 'skills:%'").run()
        }
        for (const table of [...PRESERVED_MCP_TABLES].reverse()) {
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
            db.prepare(`DELETE FROM ${table}`).run()
          }
        }
      }
      if (clearPolicies) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_settings'").get()) {
          db.prepare(`DELETE FROM assistant_settings WHERE key IN (${policySettingKeys.map(() => '?').join(',')})`).run(...policySettingKeys)
        }
        for (const table of ['model_routing_policy_revisions', 'model_routing_policies']) {
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
            db.prepare(`DELETE FROM ${table}`).run()
          }
        }
      }
      db.exec('COMMIT')
    } catch (e) {
      if (db.isTransaction) try { db.exec('ROLLBACK') } catch { /* ignore */ }
      const msg = e instanceof Error ? e.message : String(e)
      if (/FOREIGN KEY constraint failed/iu.test(msg)) throw Error('reset_scope_referenced_by_history')
      throw e
    }
  } finally {
    db.close()
  }
}

export function clearCluskitSessions(root: string, sessionIds: ReadonlySet<string>): { clearedSessions: number; clearedProjcache: number } {
  let clearedSessions = 0
  let clearedProjcache = 0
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
  return { clearedSessions, clearedProjcache }
}

export function resetPluginData(
  home: string,
  options: { force?: boolean; sessionIds?: readonly string[]; keepOwnerLock?: boolean; scopes?: readonly ResetScope[] } = {},
): ResetPluginResult {
  return executeReset(home, options)!
}

function executeReset(
  home: string,
  options: { force?: boolean; sessionIds?: readonly string[]; keepOwnerLock?: boolean; scopes?: readonly ResetScope[] },
  pending?: PendingResetMarker,
): ResetPluginResult | null {
  const root = existsSync(home) ? realpathSync(home) : home
  const force = options.force === true
  const scopes = normalizeResetScopes(options.scopes)
  const fullReset = isFullResetScopes(scopes)
  const clearConversations = scopes.includes('conversations')
  const clearTemplates = scopes.includes('templates')
  const clearMcp = scopes.includes('mcp')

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
      if (fullReset) {
        for (const entry of readdirSync(cluskitDir)) {
          if (ownerLockFiles.has(entry)) continue
          rmSync(join(cluskitDir, entry), { recursive: true, force: true })
        }
      } else if (clearConversations) {
        rebuildOpsDbWithPreserved(cluskitDir, scopes, force)
        if (clearTemplates) removeDbFiles(cluskitDir, 'cognition.sqlite')
        if (clearMcp) rmSync(join(cluskitDir, 'instance.key'), { force: true })
        rmSync(join(cluskitDir, 'workspaces'), { recursive: true, force: true })
        rmSync(join(cluskitDir, 'runtime-health.json'), { force: true })
      } else {
        clearTargetedScopesInPlace(cluskitDir, scopes)
        if (clearMcp) rmSync(join(cluskitDir, 'instance.key'), { force: true })
      }
    }
  } finally {
    owner?.close()
  }
  if (fullReset && hasCluskit && !options.keepOwnerLock) {
    rmSync(cluskitDir, { recursive: true, force: true })
  }

  if (clearConversations) {
    rmSync(join(root, '.cluskit-control-locks'), { recursive: true, force: true })
    rmSync(join(root, 'cluskit-control-plane.json'), { force: true })
  }

  let clearedSessions = 0
  let clearedProjcache = 0
  if (clearConversations) {
    ({ clearedSessions, clearedProjcache } = clearCluskitSessions(root, sessionIds))
  }

  clearPendingReset(root)
  return { reset: true, scopes, fullReset, clearedSessions, clearedProjcache, clearedCluskit: hasCluskit && fullReset }
}

export function consumePendingReset(home: string, keepOwnerLock = true): ResetPluginResult | null {
  const marker = readPendingReset(home)
  if (!marker) return null
  return executeReset(home, { force: marker.force, sessionIds: marker.sessionIds, keepOwnerLock, ...(marker.scopes ? { scopes: marker.scopes } : {}) }, marker)
}
