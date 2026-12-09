import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync,lstatSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { disjoint, readManifest, type OpsStore } from '@cluskit/plugin-ops-store'
import { TypertRemoteService, type InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { fail, fields, revision, text } from './contract.ts'
import { BackupQueue,backupInstanceDigest,scheduledId } from './settings-backup-queue.ts'
import { settingsBackupNamespace, type BackupReviewJob, type BackupSettingsMethod, type BackupSettingsStatus, type OfflineBackupHandoff, type ReleaseBackupReceipt, type ScheduledBackupReceipt } from './settings-backup-contract.ts'

type Access = Pick<OpsStore, 'readTx' | 'releaseQuarantine'>
const liveJobs = `o.effect_state IN ('prepared','dispatched','unknown')
 OR EXISTS (SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL)
 OR EXISTS (SELECT 1 FROM physical_holds h WHERE h.holder_ref=o.operation_id AND h.released_at IS NULL)`
const count = (row: { n?: unknown } | undefined) => Number(row?.n ?? 0)
const digestShape = /^[0-9a-f]{64}$/u
const envKey = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u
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
    env:{PATH:process.env.PATH,HOME:process.env.HOME},detached:true,stdio:'ignore',windowsHide:true,
  })
  child.once('error',()=>{try{onError()}catch{/* waiting expires without dispatch */}});child.unref()
}
function archiveTarget(home:string,path:string,action:'backup'|'restore'){
  const info=lstatSync(path,{throwIfNoEntry:false})
  if(action==='backup'&&info) return fail('backup_destination_exists')
  if(action==='restore'&&!info?.isDirectory()) return fail('backup_archive_directory_required')
  const real=disjoint(home,path,action==='restore')
  const digest=action==='restore'?readManifest(real).digest:null
  return {real,digest}
}
export class SettingsBackup {
  constructor(private readonly store: Access, private readonly home: () => string = resolveDshHome,
    private readonly env: NodeJS.ProcessEnv = process.env, private readonly canLock = typeof process.getuid === 'function',
    private readonly launch = (!process.versions.electron && !process.env.INVOCATION_ID && existsSync(workerFile)) ? launchWorker : null) {}

  status(): BackupSettingsStatus {
    const home=this.home(),scheduleSupported=this.canLock && this.launch!==null
    // Keep optional maintenance metadata separate from the short ops read.
    const latestSchedule=this.canLock && existsSync(resolve(home,'cluskit','offline-backup.sqlite'))?new BackupQueue(home).latestCurrent():null
    return this.store.readTx(sql => {
      const s = sql.prepare('SELECT recovery_generation, recovery_quarantine, last_backup_sha256 FROM runtime_state WHERE singleton=1').get()
      if (!s) return fail('backup_state_unavailable')
      const generation = Number(s.recovery_generation), quarantined = s.recovery_quarantine === 1
      const outstanding = {
        jobs: count(sql.prepare('SELECT COUNT(*) AS n FROM ops_operations o WHERE ' + liveJobs).get()),
        holds: count(sql.prepare('SELECT COUNT(*) AS n FROM physical_holds WHERE released_at IS NULL').get()),
        waits: count(sql.prepare('SELECT COUNT(*) AS n FROM ops_waits WHERE closed_at IS NULL').get()),
        publications: count(sql.prepare("SELECT COUNT(*) AS n FROM publications WHERE status IN ('unknown','dispatched')").get()),
      }
      const last = s.last_backup_sha256
      const base = { generation, quarantined, offlineSupported: this.canLock, scheduleSupported, latestSchedule, outstanding,
        lastArchiveFingerprint: typeof last === 'string' && digestShape.test(last) ? last : null }
      if (!quarantined) return { ...base, review: null }

      // Only owner-safe fields leave the server. Do not read secrets_ciphertext or any raw tool reply.
      const connectionRows = sql.prepare(`SELECT id,coalesce(display_name,name) AS name,revision,enabled,handshake_state,last_handshake_at,env_allowlist_json,config_json
        FROM mcp_connections ORDER BY id`).all()
      const names = new Set<string>()
      const connections = connectionRows.map(row => {
        try {
          const list: unknown = JSON.parse(String(row.env_allowlist_json))
          if (!Array.isArray(list) || list.some(k => typeof k !== 'string' || !envKey.test(k))) return fail('backup_review_environment_invalid')
          for (const k of list) names.add(k)
          const c = JSON.parse(String(row.config_json))
          const requiresCredentials = c.bearerRef === 'stored' || [c.target, c.jump].some(h => h?.auth === 'private_key' || h?.auth === 'password')
          return { name: String(row.name), enabled: row.enabled === 1, handshakeRecorded: row.handshake_state === 'healthy' && row.last_handshake_at !== null, requiresCredentials }
        } catch { return fail('backup_review_environment_invalid') }
      })
      const environment = [...names].sort().map(name => ({ name, present: typeof this.env[name] === 'string' && this.env[name]!.length > 0 && Object.hasOwn(this.env,name) }))
      const rows = sql.prepare(`SELECT o.operation_id,o.provider_id,o.request_key,o.remote_job_id,o.effect_state,o.updated_at,o.generation,
        CASE WHEN a.assistant_session_id IS NOT NULL THEN t.title END AS title,
        CASE WHEN a.assistant_session_id IS NOT NULL THEN t.id END AS task,
        a.assistant_session_id AS session,
        o.effect_state IN ('prepared','dispatched','unknown') AS unsettled
        FROM ops_operations o LEFT JOIN tasks t ON o.task_id=t.id
        LEFT JOIN mcp_session_authority a ON t.session_id=a.assistant_session_id
        WHERE ` + liveJobs + ' ORDER BY o.operation_id').all()
      const jobs: BackupReviewJob[] = rows.slice(0, 100).map(row => ({
        id: String(row.operation_id), provider: String(row.provider_id), title: row.title === null ? null : String(row.title),
        taskId: row.task === null ? null : String(row.task), sessionId: row.session === null ? null : String(row.session),
        remoteJobId: row.remote_job_id === null ? null : String(row.remote_job_id),
        state: row.effect_state as BackupReviewJob['state'], unsettled: row.unsettled === 1,
      }))
      const holds = sql.prepare('SELECT hold_id,generation,holder_ref,physical_key FROM physical_holds WHERE released_at IS NULL ORDER BY hold_id').all()
      const waits = sql.prepare('SELECT wait_id,operation_id,version FROM ops_waits WHERE closed_at IS NULL ORDER BY wait_id').all()
      const publications = sql.prepare("SELECT id,status,updated_at FROM publications WHERE status IN ('unknown','dispatched') ORDER BY id").all()
      const digest = createHash('sha256').update(JSON.stringify({ generation, last, rows, holds, waits, publications, connectionRows, environment })).digest('hex')
      return { ...base, review: { digest, jobs, connections, environment } }
    })
  }

  handoff(action: 'backup' | 'restore', request: unknown): OfflineBackupHandoff {
    const { targetDir } = fields(request, 'targetDir')
    if (!this.canLock) return fail('backup_offline_host_unsupported')
    const path = pathText(targetDir), home = pathText(this.home())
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
    const current = this.status()
    if (!current.quarantined || !current.review || current.generation !== generation) return fail('stale_recovery_generation')
    if (current.review.digest !== q.reviewDigest) return fail('stale_recovery_review')
    // No await between the read and the CAS write in the same exclusive instance.
    // The canonical M3 release opens no connection, settles no Wait, and releases no hold/grant.
    const receipt = this.store.releaseQuarantine(generation, note + '\n核对记录 SHA-256: ' + current.review.digest)
    return { generation: receipt.generation, releasedAt: receipt.releasedAt }
  }
}

const serviceKey = 'cluskitBackupRemote', pkg = '@cluskit/plugin-ops-ui', codec = { mode: 'src-json' } as const
const methods = ['status', 'backup', 'restore', 'releaseQuarantine','schedule','cancelScheduled'] satisfies BackupSettingsMethod[]
declare module '@deepseek-ai/cordis' { interface Context { cluskitBackupRemote: SettingsBackupRemote } }
export class SettingsBackupRemote extends TypertRemoteService {
  static inject = ['cluskitDb', 'typert']
  private readonly backupStore: SettingsBackup
  constructor(ctx: Context) {
    super(ctx, serviceKey, { namespace: settingsBackupNamespace })
    this.backupStore = new SettingsBackup(ctx.cluskitDb)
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
}
// Typert permits exactly one host contribution per package. The Ops UI entry
// includes these descriptors in its existing contribution before loading the service.
export const settingsBackupInvocations: readonly InvocationDescriptor[] = methods.map(method => ({
  id: pkg + '#' + settingsBackupNamespace + '/' + method, service: serviceKey, namespace: settingsBackupNamespace, method,
  invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec }], result: codec,
}))
export async function registerSettingsBackup(ctx: Context) { await ctx.plugin(SettingsBackupRemote) }
