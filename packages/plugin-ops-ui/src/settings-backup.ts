import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { clearPendingReset, collectCluskitSessionIdsIn, deleteSnapshot, disjoint, executeOnlineReset, exportHotArchive, importAndRestore, inspectArchive, isFullResetScopes, listSnapshots, normalizeResetScopes, readPendingReset, readResetSummaryIn, recoveryReviewIn, readManifest, resolveSnapshotPath, writePendingReset, type OpsDatabase, type OpsStore, type PendingResetMarker, type ResetScope } from '@cluskit/plugin-ops-store'
import { TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { fail, fields, revision, text } from './contract.ts'
import { BackupQueue,backupInstanceDigest,scheduledId } from './settings-backup-queue.ts'
import { settingsBackupNamespace, type BackupScheduleConfig, type BackupSettingsMethod, type BackupSettingsStatus, type OfflineBackupHandoff, type PendingResetStatus, type ReleaseBackupReceipt, type ScheduledBackupReceipt } from './settings-backup-contract.ts'

type Access = Pick<OpsStore, 'readTx' | 'releaseQuarantine'> & { writeTx?: OpsStore['writeTx']; rawDb?: OpsStore['rawDb'] }
const digestShape = /^[0-9a-f]{64}$/u
const pathText = (v: unknown): string => {
  if (typeof v !== 'string' || !isAbsolute(v) || Buffer.byteLength(v, 'utf8') > 4096 || /[\x00-\x1f\x7f]/u.test(v))
    return fail('backup_absolute_directory_required')
  return resolve(v)
}
const contains = (folder: string, path: string) => {
  const part = relative(folder, path)
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep))
}
const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"

const workerFile=fileURLToPath(new URL('./settings-backup-worker.js',import.meta.url))
function launchWorker(home:string,id:string,onError:()=>void){
  // The child is independent of the server's process lifetime and stdio, not
  // an arbitrary shell command. Do not forward credential/loader environment.
  const child=spawn(process.execPath,[workerFile,home,id],{
    env:{PATH:process.env.PATH,HOME:process.env.HOME,...(process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{})},detached:true,stdio:'ignore',windowsHide:true,
  })
  child.once('error',()=>{try{onError()}catch{/* waiting expires without dispatch */}});child.unref()
}
function resetCommand(home:string,force:boolean,scopes:readonly ResetScope[]){
  const scopeArg=isFullResetScopes(scopes)?'':` --scopes=${scopes.join(',')}`
  return `DSH_HOME=${quote(home)} dsh cluskit reset${force?' --force':''}${scopeArg}`
}
function toPendingResetStatus(home:string,marker:PendingResetMarker,workerScheduled:boolean):PendingResetStatus{
  const scopes=normalizeResetScopes(marker.scopes)
  return {requestedAt:marker.requestedAt,force:marker.force,scopes,counts:marker.counts,command:resetCommand(home,marker.force,scopes),workerScheduled}
}
function archiveTarget(home:string,path:string,action:'backup'|'restore'){
  const info=lstatSync(path,{throwIfNoEntry:false})
  if(action==='backup'&&info) return fail('backup_destination_exists')
  if(action==='restore'&&!info?.isDirectory()) return fail('backup_archive_directory_required')
  const real=disjoint(home,path,action==='restore')
  const digest=action==='restore'?readManifest(real).digest:null
  return {real,digest}
}
export interface AutoBackupTickResult {
  triggered: boolean
  exportedPath?: string
  pruned: number
  reason?: string
}

const formatLocalDate = (ms: number): string => {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
const formatLocalTime = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * Scheduled hot-backup tick consuming `assistant_settings.backup_schedule`.
 * Triggers at most once per local calendar day at/after `dailyAt`, writes an
 * `auto` hot archive, and prunes older `auto` snapshots beyond `retention`.
 */
export function runAutoBackupTick(db: OpsDatabase, home: string, now = Date.now()): AutoBackupTickResult {
  const row = db.readTx(d => d.prepare("SELECT value FROM assistant_settings WHERE key='backup_schedule'").get() as { value?: unknown } | undefined)
  if (typeof row?.value !== 'string') return { triggered: false, pruned: 0, reason: 'disabled' }
  let cfg: Partial<BackupScheduleConfig> | null = null
  try { cfg = JSON.parse(row.value) as Partial<BackupScheduleConfig> } catch { return { triggered: false, pruned: 0, reason: 'invalid_config' } }
  if (!cfg || cfg.enabled !== true) return { triggered: false, pruned: 0, reason: 'disabled' }
  if (typeof cfg.dailyAt !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(cfg.dailyAt)) {
    return { triggered: false, pruned: 0, reason: 'invalid_config' }
  }
  const retention = typeof cfg.retention === 'number' && Number.isSafeInteger(cfg.retention) && cfg.retention >= 1 && cfg.retention <= 30 ? cfg.retention : 7
  if (db.getRuntimeState().recovery_quarantine !== 0) return { triggered: false, pruned: 0, reason: 'quarantined' }
  const today = formatLocalDate(now)
  const hhmm = formatLocalTime(now)
  if (hhmm < cfg.dailyAt) return { triggered: false, pruned: 0, reason: 'before_schedule_time' }
  const lastRow = db.readTx(d => d.prepare("SELECT value FROM assistant_settings WHERE key='backup_schedule_last_run'").get() as { value?: unknown } | undefined)
  if (lastRow?.value === today) return { triggered: false, pruned: 0, reason: 'already_ran_today' }
  const exported = exportHotArchive(db, home, undefined, 'auto')
  db.writeTx(d => d.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('backup_schedule_last_run',?)").run(today))
  let pruned = 0
  const autoSnaps = listSnapshots(home).filter(s => s.name.startsWith('auto-'))
  for (const stale of autoSnaps.slice(retention)) {
    try { if (deleteSnapshot(home, stale.name)) pruned++ } catch { /* ignore concurrent delete */ }
  }
  return { triggered: true, exportedPath: exported.path, pruned }
}

export class SettingsBackup {
  constructor(private readonly store: Access, private readonly home: () => string = resolveDshHome,
    private readonly env: NodeJS.ProcessEnv = process.env, private readonly canLock = typeof process.getuid === 'function',
    private readonly launch = (!process.versions.electron && !process.env.INVOCATION_ID && existsSync(workerFile)) ? launchWorker : null,
    private readonly launchReset = (!process.env.INVOCATION_ID && existsSync(workerFile)) ? launchWorker : null,
    private readonly onAfterRestore?: () => void | Promise<void>) {}

  status(): BackupSettingsStatus {
    const home=this.home(),scheduleSupported=this.canLock && this.launch!==null
    // Keep optional maintenance metadata separate from the short ops read.
    const latestSchedule=this.canLock && existsSync(resolve(home,'cluskit','offline-backup.sqlite'))?new BackupQueue(home).latestCurrent():null
    let pendingMarker: PendingResetMarker | null = null
    try { pendingMarker = readPendingReset(home) } catch { /* A damaged marker must not hide backup status. */ }
    return this.store.readTx(sql => ({
      ...recoveryReviewIn(sql,this.env),
      offlineSupported:this.canLock,
      scheduleSupported,
      latestSchedule,
      resetSummary:readResetSummaryIn(sql),
      resetPending:pendingMarker?toPendingResetStatus(home,pendingMarker,this.canLock && this.launchReset!==null):null,
    }))
  }

  private readScheduleConfig(): BackupScheduleConfig {
    const fallback: BackupScheduleConfig = { enabled: false, dailyAt: '03:00', retention: 7, updatedAt: 0 }
    try {
      return this.store.readTx(d => {
        const row = d.prepare("SELECT value FROM assistant_settings WHERE key='backup_schedule'").get() as { value?: unknown } | undefined
        if (typeof row?.value !== 'string') return fallback
        const parsed = JSON.parse(row.value) as Partial<BackupScheduleConfig> | null
        if (!parsed || typeof parsed !== 'object' || typeof parsed.enabled !== 'boolean' ||
          typeof parsed.dailyAt !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(parsed.dailyAt) ||
          typeof parsed.retention !== 'number' || !Number.isSafeInteger(parsed.retention) || parsed.retention < 1 || parsed.retention > 30) return fallback
        return { enabled: parsed.enabled, dailyAt: parsed.dailyAt, retention: parsed.retention, updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0 }
      })
    } catch { return fallback }
  }

  scheduleConfig(request: unknown): BackupScheduleConfig {
    fields(request)
    return this.readScheduleConfig()
  }

  setScheduleConfig(request: unknown): BackupScheduleConfig {
    const q = fields(request, 'enabled', 'dailyAt', 'retention')
    if (typeof q.enabled !== 'boolean') return fail('invalid_backup_schedule')
    if (typeof q.dailyAt !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(q.dailyAt)) return fail('invalid_backup_schedule')
    const retention = q.retention === undefined ? 7 : q.retention
    if (typeof retention !== 'number' || !Number.isSafeInteger(retention) || retention < 1 || retention > 30) return fail('invalid_backup_schedule')
    const next: BackupScheduleConfig = { enabled: q.enabled, dailyAt: q.dailyAt, retention, updatedAt: Date.now() }
    const writeTx = this.store.writeTx
    if (!writeTx) return fail('backup_schedule_unavailable')
    writeTx(d => d.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('backup_schedule',?)").run(JSON.stringify(next)))
    return next
  }

  handoff(action: 'backup' | 'restore', request: unknown): OfflineBackupHandoff {
    const { targetDir } = fields(request, 'targetDir')
    if (!this.canLock) return fail('backup_offline_host_unsupported')
    const path = pathText(targetDir), home = pathText(this.home())
    if (readPendingReset(home)) return fail('reset_pending_in_progress')
    if (contains(home, path) || contains(path, home)) return fail('backup_directory_overlaps_instance')
    const uncertain = this.store.readTx(d => d.prepare("SELECT 1 FROM publications WHERE status IN ('unknown','dispatched') LIMIT 1").get())
    if (uncertain) return fail('backup_publication_unsettled')
    // A command preview is all an online owner can obtain. Do not probe the path,
    // acquire the offline lock, copy files, spawn a shell, or stop the host.
    return { mode: 'offline_handoff', action, path, command: `DSH_HOME=${quote(home)} dsh cluskit ${action} ${quote(path)}` }
  }

  schedule(request:unknown):ScheduledBackupReceipt {
    const q=fields(request,'action','targetDir','expectedGeneration','requestKey','confirmed')
    const {action}=q
    if ((action!=='backup'&&action!=='restore')||q.confirmed!==true||typeof q.requestKey!=='string'||!scheduledId.test(q.requestKey))
      return fail('backup_schedule_confirmation_required')
    if (!this.launch||!this.canLock) return fail('backup_schedule_unavailable')
    const expectedGeneration=revision(q.expectedGeneration)
    // The regular handoff checks intent path, instance overlap and uncertain publishing.
    const handoff=this.handoff(action,{targetDir:q.targetDir})
    const current=this.store.readTx(d=>d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get())
    if(current?.recovery_generation!==expectedGeneration)return fail('stale_recovery_generation')
    const home=pathText(this.home())
    const {real,digest}=archiveTarget(home,handoff.path,action)
    const queue=new BackupQueue(home)
    const {job,start}=queue.request({id:q.requestKey,action,path:real,expectedGeneration,archiveDigest:digest,instanceDigest:backupInstanceDigest(home)})
    if(start) {
      try{this.launch(home,job.id,()=>queue.fail(job.id,'maintenance_unavailable','waiting'))}
      catch{queue.fail(job.id,'maintenance_unavailable','waiting');return fail('backup_schedule_unavailable')}
    }
    return job
  }
  cancelSchedule(request:unknown):ScheduledBackupReceipt {
    const q=fields(request,'requestId','expectedGeneration')
    if(typeof q.requestId!=='string'||!scheduledId.test(q.requestId))return fail('invalid_ops_ui_request')
    const generation=revision(q.expectedGeneration),home=this.home(),queue=new BackupQueue(home)
    return queue.cancel(q.requestId,generation,backupInstanceDigest(home))??fail('backup_request_conflict')
  }

  release(request: unknown): ReleaseBackupReceipt {
    const q = fields(request, 'expectedGeneration', 'reviewDigest', 'reviewedJobs', 'reviewedEnvironment', 'releaseNote')
    const generation = revision(q.expectedGeneration), note = text(q.releaseNote, 1200).trim()
    if (q.reviewedJobs !== true || q.reviewedEnvironment !== true || typeof q.reviewDigest !== 'string' || !digestShape.test(q.reviewDigest))
      return fail('backup_review_required')
    const receipt=this.store.releaseQuarantine(generation,note,{reviewDigest:q.reviewDigest,reviewedJobs:true,reviewedEnvironment:true})
    return { generation: receipt.generation, releasedAt: receipt.releasedAt }
  }

  async prepareReset(request: unknown): Promise<PendingResetStatus> {
    const q = fields(request, 'expectedGeneration', 'force', 'confirmed', 'scopes')
    if (q.confirmed !== true || typeof q.force !== 'boolean') return fail('reset_confirmation_required')
    let scopes: ResetScope[]
    try {
      scopes = normalizeResetScopes(q.scopes as readonly string[] | undefined)
    } catch {
      return fail('invalid_reset_scopes')
    }
    if (scopes.includes('templates') && !scopes.includes('conversations')) {
      return fail('reset_templates_require_conversations')
    }
    const expectedGeneration = revision(q.expectedGeneration)
    const home = pathText(this.home())
    const { generation, summary, sessionIds } = this.store.readTx(sql => ({
      generation: Number(sql.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation ?? 0),
      summary: readResetSummaryIn(sql),
      sessionIds: collectCluskitSessionIdsIn(sql),
    }))
    if (generation !== expectedGeneration) return fail('stale_recovery_generation')
    if (!q.force && scopes.includes('conversations') && summary.unsettled > 0) return fail('reset_unsettled_work')
    const marker = writePendingReset(home, { version: 1, requestedAt: Date.now(), force: q.force, scopes, sessionIds, counts: summary })
    let workerScheduled = false
    if (this.canLock && this.launchReset) {
      try {
        this.launchReset(home, '--reset', () => {})
        workerScheduled = true
      } catch { workerScheduled = false }
    }
    return toPendingResetStatus(home, marker, workerScheduled)
  }

  cancelReset(request: unknown): { cancelled: boolean } {
    fields(request)
    const home = pathText(this.home())
    return { cancelled: clearPendingReset(home) }
  }

  exportHot(request: unknown) {
    const q = fields(request, 'targetPath')
    if (!this.store.rawDb) return fail('hot_backup_unavailable')
    const outPath = typeof q.targetPath === 'string' && q.targetPath.trim() ? pathText(q.targetPath) : undefined
    return exportHotArchive(this.store.rawDb, pathText(this.home()), outPath)
  }

  inspectArchive(request: unknown) {
    const { archivePath } = fields(request, 'archivePath')
    return inspectArchive(pathText(archivePath))
  }

  async importAndRestore(request: unknown) {
    const { archivePath } = fields(request, 'archivePath')
    if (!this.store.rawDb) return fail('hot_restore_unavailable')
    const result = importAndRestore(this.store.rawDb, pathText(this.home()), pathText(archivePath))
    try { await this.onAfterRestore?.() } catch { /* post-restore pool invalidation is best-effort */ }
    return result
  }

  listSnapshots(request: unknown) {
    fields(request)
    return listSnapshots(pathText(this.home()))
  }

  deleteSnapshot(request: unknown) {
    const { name } = fields(request, 'name')
    if (typeof name !== 'string' || !name.trim()) return fail('invalid_snapshot_name')
    return { deleted: deleteSnapshot(pathText(this.home()), name) }
  }

  executeReset(request: unknown) {
    const q = fields(request, 'confirmed', 'force', 'scopes')
    if (q.confirmed !== true) return fail('reset_confirmation_required')
    if (!this.store.rawDb) return fail('online_reset_unavailable')
    const scopes = normalizeResetScopes(q.scopes as readonly string[] | undefined)
    if (scopes.includes('templates') && !scopes.includes('conversations')) {
      return fail('reset_templates_require_conversations')
    }
    const summary = executeOnlineReset(this.store.rawDb, pathText(this.home()), scopes, q.force !== false)
    return { reset: true, scopes, summary }
  }
}

const serviceKey = 'cluskitBackupRemote', pkg = '@cluskit/plugin-ops-ui', codec = { mode: 'src-json' } as const
const methods = ['status', 'backup', 'restore', 'releaseQuarantine','schedule','cancelScheduled','prepareReset','cancelReset','scheduleConfig','setScheduleConfig','exportHot','inspectArchive','importAndRestore','listSnapshots','deleteSnapshot','executeReset'] satisfies BackupSettingsMethod[]
declare module '@deepseek-ai/cordis' { interface Context { cluskitBackupRemote: SettingsBackupRemote } }
export class SettingsBackupRemote extends TypertRemoteService {
  static inject = ['cluskitDb', 'typert']
  private readonly backupStore: SettingsBackup
  constructor(ctx: Context) {
    super(ctx, serviceKey, { namespace: settingsBackupNamespace })
    this.backupStore = new SettingsBackup(
      ctx.cluskitDb,
      resolveDshHome,
      process.env,
      typeof process.getuid === 'function',
      undefined,
      undefined,
      async () => { await ctx.get('opsMcp')?.resetRuntimePools?.('restore_invalidated') },
    )
  }
  private owner() {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') return fail('backup_owner_required')
    return this.backupStore
  }
  status(request: unknown) { const store = this.owner(); fields(request); return store.status() }
  backup(request: unknown) { return this.owner().handoff('backup', request) }
  restore(request: unknown) { return this.owner().handoff('restore', request) }
  releaseQuarantine(request: unknown) { return this.owner().release(request) }
  schedule(request:unknown){ return this.owner().schedule(request) }
  cancelScheduled(request:unknown){ return this.owner().cancelSchedule(request) }
  prepareReset(request: unknown) { return this.owner().prepareReset(request) }
  cancelReset(request: unknown) { return this.owner().cancelReset(request) }
  scheduleConfig(request: unknown) { return this.owner().scheduleConfig(request) }
  setScheduleConfig(request: unknown) { return this.owner().setScheduleConfig(request) }
  exportHot(request: unknown) { return this.owner().exportHot(request) }
  inspectArchive(request: unknown) { return this.owner().inspectArchive(request) }
  importAndRestore(request: unknown) { return this.owner().importAndRestore(request) }
  listSnapshots(request: unknown) { return this.owner().listSnapshots(request) }
  deleteSnapshot(request: unknown) { return this.owner().deleteSnapshot(request) }
  executeReset(request: unknown) { return this.owner().executeReset(request) }
}
// Typert permits exactly one host contribution per package. The Ops UI entry
// includes these descriptors in its existing contribution before loading the service.
export const settingsBackupInvocations: readonly InvocationDescriptor[] = methods.map(method => ({
  id: pkg + '#' + settingsBackupNamespace + '/' + method, service: serviceKey, namespace: settingsBackupNamespace, method,
  invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec }], result: codec,
}))

const uploadedArchives = new Map<string, { path: string; dir: string; expiresAt: number }>()
function cleanupUploads() {
  const now = Date.now()
  for (const [k, v] of uploadedArchives) {
    if (v.expiresAt < now) {
      rmSync(v.dir, { recursive: true, force: true })
      uploadedArchives.delete(k)
    }
  }
}
async function readBodyBuffer(req: import('node:http').IncomingMessage, maxBytes = 256 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += b.length
    if (total > maxBytes) throw Error('upload_too_large')
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}
function registerBackupHttpRoutes(ctx: Context) {
  const web = ctx.get('webServer')
  if (!web) return
  const disposers = [
    web.register({
      kind: 'exact', auth: 'required', path: '/cluskit/backup/export',
      async handler(req, res, peer) {
        if (peer?.principal.kind !== 'owner') { res.writeHead(403).end(); return }
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
        const db = ctx.cluskitDb.rawDb
        if (!db) { res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'hot_backup_unavailable' })); return }
        try {
          const home = resolveDshHome()
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          const snapName = url.searchParams.get('snapshot')
          let filePath: string, filename: string, sha256 = '', generation = 0, sizeBytes = 0
          if (snapName) {
            filePath = resolveSnapshotPath(home, snapName)
            filename = snapName
            sizeBytes = statSync(filePath).size
          } else {
            const exported = exportHotArchive(db, home)
            filePath = exported.path; filename = exported.filename; sha256 = exported.sha256; generation = exported.generation; sizeBytes = exported.sizeBytes
          }
          res.writeHead(200, {
            'content-type': 'application/gzip',
            'content-length': sizeBytes,
            'content-disposition': `attachment; filename="${filename}"`,
            'x-cluskit-sha256': sha256,
            'x-cluskit-generation': String(generation),
            'x-cluskit-filename': filename,
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
          })
          if (req.method === 'HEAD') { res.end(); return }
          await pipeline(createReadStream(filePath), res)
        } catch (err) {
          res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: err instanceof Error ? err.message : 'export_failed' }))
        }
      },
    }),
    web.register({
      kind: 'exact', auth: 'required', path: '/cluskit/backup/inspect',
      async handler(req, res, peer) {
        if (peer?.principal.kind !== 'owner') { res.writeHead(403).end(); return }
        if (req.method !== 'POST') { res.writeHead(405).end(); return }
        cleanupUploads()
        const dir = mkdtempSync(join(tmpdir(), 'cluskit-upload-'))
        try {
          const buf = await readBodyBuffer(req)
          if (!buf.length) throw Error('empty_upload')
          const archivePath = join(dir, 'upload.tar.gz')
          writeFileSync(archivePath, buf, { mode: 0o600 })
          const preview = inspectArchive(archivePath)
          const uploadToken = randomUUID()
          uploadedArchives.set(uploadToken, { path: archivePath, dir, expiresAt: Date.now() + 15 * 60_000 })
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' })
            .end(JSON.stringify({ uploadToken, preview }))
        } catch (err) {
          rmSync(dir, { recursive: true, force: true })
          res.writeHead(400, { 'content-type': 'application/json' })
            .end(JSON.stringify({ error: err instanceof Error ? err.message : 'inspect_failed' }))
        }
      },
    }),
    web.register({
      kind: 'exact', auth: 'required', path: '/cluskit/backup/restore',
      async handler(req, res, peer) {
        if (peer?.principal.kind !== 'owner') { res.writeHead(403).end(); return }
        if (req.method !== 'POST') { res.writeHead(405).end(); return }
        cleanupUploads()
        const db = ctx.cluskitDb.rawDb
        if (!db) { res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'hot_restore_unavailable' })); return }
        try {
          const body = JSON.parse((await readBodyBuffer(req, 64 * 1024)).toString('utf8')) as { uploadToken?: string; snapshotName?: string }
          const home = resolveDshHome()
          let archivePath: string
          let cleanupToken: string | undefined
          if (body.uploadToken && uploadedArchives.has(body.uploadToken)) {
            archivePath = uploadedArchives.get(body.uploadToken)!.path
            cleanupToken = body.uploadToken
          } else if (body.snapshotName) {
            archivePath = resolveSnapshotPath(home, body.snapshotName)
          } else {
            throw Error('missing_restore_source')
          }
          const result = importAndRestore(db, home, archivePath)
          try { await ctx.get('opsMcp')?.resetRuntimePools?.('restore_invalidated') } catch { /* best-effort */ }
          if (cleanupToken) {
            const u = uploadedArchives.get(cleanupToken)
            if (u) rmSync(u.dir, { recursive: true, force: true })
            uploadedArchives.delete(cleanupToken)
          }
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }).end(JSON.stringify(result))
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: err instanceof Error ? err.message : 'restore_failed' }))
        }
      },
    }),
  ]
  ctx.effect(() => () => disposers.forEach(d => d()))
}
export async function registerSettingsBackup(ctx: Context) {
  await ctx.plugin(SettingsBackupRemote)
  registerBackupHttpRoutes(ctx)
  const rawDb = ctx.cluskitDb.rawDb
  if (rawDb && ctx.cluskitDb.controlPlane?.role !== 'ui') {
    const timer = setInterval(() => {
      try { runAutoBackupTick(rawDb, resolveDshHome()) } catch { /* keep timer alive */ }
    }, 60_000)
    timer.unref?.()
    ctx.effect(() => () => clearInterval(timer), 'Cluskit: close auto hot-backup timer')
  }
}
