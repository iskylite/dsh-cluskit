import {releaseReviewed} from './fixtures/recovery-owner.ts'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { AssistantIdentity } from '../packages/plugin-ops-store/src/assistant-identity.ts'
import { TaskControl } from '../packages/plugin-ops-store/src/control.ts'
import type { OpsDatabase } from '../packages/plugin-ops-store/src/db.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { backup } from '../packages/plugin-ops-store/src/backup.ts'
import { assertDispatchAllowed, originalLookup, releaseQuarantine, type RecoveryApproval, restore } from '../packages/plugin-ops-store/src/restore.ts'
import { BackupQueue,backupInstanceDigest } from '../packages/plugin-ops-ui/src/settings-backup-queue.ts'
import { performScheduledBackup, performScheduledReset } from '../packages/plugin-ops-ui/src/settings-backup-worker.ts'
import { registerSettingsBackup, SettingsBackup, settingsBackupInvocations } from '../packages/plugin-ops-ui/src/settings-backup.ts'

const store = (db: OpsDatabase, home?:string, env:NodeJS.ProcessEnv={}) => ({
  readTx: db.readTx.bind(db), writeTx: db.writeTx.bind(db), getRuntimeState: db.getRuntimeState.bind(db),
  releaseQuarantine: (g: number, n: string, a?:RecoveryApproval) => releaseQuarantine(db, g, n, a, home, env), tasks: new TaskControl(db),
})
const cleanup = (path: string) => rmSync(path, { force: true, recursive: true })
function testDirs() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-m11-backup-'))
  const home = join(root, 'source'), dest = join(root, 'restored'), arc = join(root, 'original')
  mkdirSync(home, { mode: 0o700 })
  return { root, home, dest, arc }
}
import { ALL_RESET_SCOPES, normalizeResetScopes, parseResetScopesArg, readPendingReset, resetPluginData } from '../packages/plugin-ops-store/src/reset.ts'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
it('refuses pending-reset backup without losing source tasks or creating an archive',async()=>{
  const f=testDirs()
  try{
    prepare(f.home)
    const live=openStore(f.home,()=>{})
    const tasks=(db:OpsDatabase)=>db.readTx(d=>d.prepare('SELECT * FROM tasks ORDER BY id').all())
    const before=tasks(live.db)
    try{await new SettingsBackup(store(live.db),()=>f.home,{},true,undefined,null).prepareReset({expectedGeneration:1,force:true,confirmed:true})}finally{live.close()}
    expect(()=>backup(f.home,f.arc)).toThrow('reset_pending_in_progress')
    expect(existsSync(f.arc)).toBe(false)
    const check=openStore(f.home,()=>{})
    try{expect(before.length).toBeGreaterThan(0);expect(tasks(check.db)).toEqual(before)}finally{check.close()}
  }finally{cleanup(f.root)}
})
it('allows startup and reset cancellation after a new physical hold',async()=>{
  const f=testDirs()
  try{
    const live=openStore(f.home,()=>{})
    try{
      await new SettingsBackup(store(live.db),()=>f.home,{},true,undefined,null).prepareReset({expectedGeneration:1,force:false,confirmed:true})
      live.db.writeTx(d=>d.exec("INSERT INTO physical_holds VALUES('hold-a','physical-a','node-a','benchmark','job-a',1,1,NULL)"))
    }finally{live.close()}
    const next=openRuntimeStore(f.home)
    try{
      const ui=new SettingsBackup(store(next.db),()=>f.home,{},true,undefined,null)
      expect(ui.status().resetSummary!.unsettled).toBeGreaterThan(0)
      expect(ui.cancelReset({})).toEqual({cancelled:true})
    }finally{next.close()}
  }finally{cleanup(f.root)}
})
function prepare(home: string) {
  const handle = openStore(home, () => {})
  try {
    new AssistantIdentity(handle.db).bind('assistant')
    const t = new TaskControl(handle.db).createTask('assistant', '回收旧机器测试记录')
    const ordinary = new TaskControl(handle.db).createTask('ordinary', '非助手标题不得被运维设置取回')
    handle.db.writeTx(sql => {
      const op = sql.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,remote_job_id,params_digest,effect_state,created_at,updated_at) VALUES(?,'benchmark_run',?,1,'saved-provider',?,?, 'sha','unknown',1,1)")
      op.run('job-a', t, 'original-key', 'remote-a')
      op.run('job-b', ordinary, 'other-key', null)
      sql.exec(`INSERT INTO physical_holds VALUES('hold-a','physical-a','node-a','benchmark','job-a',1,1,NULL);
        INSERT INTO ops_waits VALUES('wait-a','job-a','poll','a',1,10,NULL,NULL);
        INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,env_allowlist_json,created_at,updated_at)
          VALUES('relay','本机网关','streamable_http','{"url":"https://provider.test/mcp","bearerRef":"env:BACKUP_FIXTURE_TOKEN"}',X'414141','["BACKUP_FIXTURE_TOKEN"]',1,1),
                ('cold','停用端点','http_sse','{"url":"https://standby.test/mcp","bearerRef":"env:BACKUP_FIXTURE_MISSING"}',NULL,'["BACKUP_FIXTURE_MISSING"]',1,1);
        INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,definition_digest,authorized,authorized_mode,authorized_at_revision)
          VALUES('relay','summary','{}','abc',1,'read_only',1);
        INSERT INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,updated_at)
          VALUES('p','p','mcp_source','{}','* * * * *',1)`)
    })
    return t
  } finally { handle.close() }
}

it('projects a real sealed restore, requires fresh reviewed generation, and never releases held resources or old grants', () => {
  const f = testDirs()
  try {
    const taskId = prepare(f.home)
    const result = backup(f.home, f.arc)
    expect(restore(f.dest, f.arc)).toEqual({ generation: 2, quarantined: true, sha256: result.sha256 })
    const foreign = openStore(f.dest, () => {})
    try {
      expect(releaseReviewed(foreign.db,f.dest,2,'not this root')).toMatchObject({generation:2})
      assertDispatchAllowed(foreign.db)
    } finally { foreign.close() }
    expect(restore(f.home,f.arc)).toEqual({generation:2,quarantined:true,sha256:result.sha256})
    const app = openStore(f.home, () => {})
    try {
      const env = { BACKUP_FIXTURE_TOKEN: 'credential-never-return-this' }
      const projection = new SettingsBackup(store(app.db,f.home,env), () => f.home, env)
      const overview = projection.status()
      expect(overview).toMatchObject({ quarantined: true, generation: 2, outstanding: { jobs: 2, holds: 1, waits: 1, publications: 0 }, lastArchiveFingerprint: result.sha256 })
      expect(overview.review?.jobs).toEqual([
        { id: 'job-a', title: '回收旧机器测试记录', taskId, sessionId: 'assistant', state: 'unknown', provider: 'saved-provider', remoteJobId: 'remote-a', unsettled: true },
        { id: 'job-b', title: null, taskId: null, sessionId: null, state: 'unknown', provider: 'saved-provider', remoteJobId: null, unsettled: true },
      ])
      expect(overview.review?.connections).toEqual([
        { name: '停用端点', enabled: false, handshakeRecorded: false, requiresCredentials: false },
        { name: '本机网关', enabled: false, handshakeRecorded: false, requiresCredentials: false },
      ])
      expect(overview.review?.environment).toEqual([{ name: 'BACKUP_FIXTURE_MISSING', present: false }, { name: 'BACKUP_FIXTURE_TOKEN', present: true }])
      const white = JSON.stringify(overview.review)
      for (const forbidden of ['credential-never-return-this', 'provider.test', 'original-key', '非助手标题']) expect(white).not.toContain(forbidden)
      const opts = { expectedGeneration: 2, reviewDigest: overview.review!.digest, reviewJobs: true, reviewedJobs: true, reviewedEnvironment: true, releaseNote: '两台设备已按原记录核对，未结占用继续保留' }
      const { reviewJobs: _unsupported, ...input } = opts
      expect(() => projection.release(opts)).toThrow('invalid_ops_ui_request')
      expect(() => projection.release({ ...input, reviewedJobs: false })).toThrow('backup_review_required')
      expect(() => projection.release({ ...input, reviewedEnvironment: 'true' })).toThrow('backup_review_required')
      expect(() => projection.release({ ...input, releaseNote: '  ' })).toThrow('invalid_ops_ui_request')
      expect(() => projection.release({ ...input, expectedGeneration: 1 })).toThrow('stale_recovery_generation')
      app.db.writeTx(sql => sql.prepare("UPDATE ops_waits SET version=2 WHERE wait_id='wait-a'").run())
      expect(() => projection.release(input)).toThrow('stale_recovery_review')
      expect(() => assertDispatchAllowed(app.db)).toThrow('quarantine_active')
      const fresh = { ...input, reviewDigest: projection.status().review!.digest }
      const receipt = projection.release(fresh)
      expect(receipt).toEqual({ generation: 2, releasedAt: expect.any(Number) })
      expect(projection.status()).toMatchObject({ generation: 2, quarantined: false, review: null, outstanding: overview.outstanding })
      expect(originalLookup(app.db, 'saved-provider', 'original-key')).toEqual({ providerId: 'saved-provider', requestKey: 'original-key', remoteJobId: 'remote-a' })
      expect(app.db.readTx(sql => [
        sql.prepare("SELECT version, closed_at FROM ops_waits WHERE wait_id='wait-a'").get(),
        sql.prepare("SELECT released_at FROM physical_holds WHERE hold_id='hold-a'").get(),
        sql.prepare("SELECT authorized FROM mcp_connection_tools WHERE connection_id='relay'").get(),
        sql.prepare("SELECT enabled FROM discovery_plans WHERE id='p'").get(),
      ])).toEqual([{ version: 2, closed_at: null }, { released_at: null }, { authorized: 0 }, { enabled: 0 }])
      expect(JSON.parse(String(app.db.getRuntimeState().quarantine_reason))).toMatchObject({ generation: 2, review: expect.stringContaining(fresh.reviewDigest) })
      expect(projection.release(fresh)).toEqual(receipt)
      expect(() => projection.release({...fresh, releaseNote:'changed'})).toThrow('stale_recovery_generation')
    } finally { app.close() }
  } finally { cleanup(f.root) }
})

it('prepares exact offline argv on an online store without file access, refuses overlaps and unsettled publications', () => {
  const f = testDirs()
  try {
    const task = prepare(f.home)
    const app = openStore(f.home, () => {})
    try {
      const ui = new SettingsBackup(store(app.db), () => f.home)
      expect(() => ui.handoff('backup', { targetDir: './relative' })).toThrow('backup_absolute_directory_required')
      expect(() => ui.handoff('restore', { targetDir: '/bad\nline' })).toThrow('backup_absolute_directory_required')
      expect(() => ui.handoff('backup', { targetDir: join(f.home, 'new') })).toThrow('backup_directory_overlaps_instance')
      expect(() => ui.handoff('restore', { targetDir: f.root })).toThrow('backup_directory_overlaps_instance')
      expect(() => new SettingsBackup(store(app.db), () => f.home, {}, false).handoff('restore', { targetDir: f.arc })).toThrow('backup_offline_host_unsupported')
      const shellPath = join(f.root, "归档 ' $name")
      const handoff = ui.handoff('backup', { targetDir: shellPath })
      expect(handoff).toMatchObject({ mode: 'offline_handoff', action: 'backup', path: shellPath })
      const shim = 'dsh(){ printf "%s\\n" "$DSH_HOME" "$@"; }; '
      const decoded = spawnSync('/bin/sh', ['-c', shim + handoff.command], { env: { name: 'must-not-expand' }, encoding: 'utf8' })
      expect(decoded.status).toBe(0)
      expect(decoded.stdout.trimEnd().split('\n')).toEqual([f.home, 'cluskit', 'backup', shellPath])
      expect(ui.handoff('restore', { targetDir: f.arc })).toMatchObject({ mode: 'offline_handoff', action: 'restore', path: f.arc })
      expect(existsSync(shellPath)).toBe(false)
      expect(existsSync(f.arc)).toBe(false)
      expect(() => backup(f.home, shellPath)).toThrow(/lock|busy/i)
      app.db.writeTx(sql => sql.prepare('INSERT INTO publications VALUES(?,?,1,?,?,?,NULL,?,1,1,1)').run('pub', task, 'p', 'outputs/check', 'abc', 'unknown'))
      expect(ui.status().outstanding.publications).toBe(1)
      expect(() => ui.handoff('backup', { targetDir: f.arc })).toThrow('backup_publication_unsettled')
      expect(() => ui.handoff('restore', { targetDir: f.arc })).toThrow('backup_publication_unsettled')
      expect(existsSync(f.arc)).toBe(false)
      expect(app.db.getRuntimeState().last_backup_sha256).toBeNull()
    } finally { app.close() }
  } finally { cleanup(f.root) }
})

it('rejects non-owner access and forged review fields at the actual Typert gateway', async () => {
  const f = testDirs()
  const req = createRequire(import.meta.url), dsh = createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
  const base = createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
  const load = (name: string, source = base) => import(pathToFileURL(source.resolve(name)).href) as Promise<any>
  const { Context } = await load('@deepseek-ai/cordis', dsh), host = new Context()
  const conn = openStore(f.home, () => {})
  try {
    for (const name of ['typert-registry', 'api-remote-access', 'api-gateway']) await host.plugin((await load('@deepseek-ai/dsh-' + name)).default)
    host.provide('cluskitDb', store(conn.db))
    host.typert.register({ package: '@cluskit/plugin-ops-ui', face: 'host', schemas: [],
      model: { objects: [], services: [], events: [] }, invocations: settingsBackupInvocations })
    await registerSettingsBackup(host)
    const { Peer } = await load('@deepseek-ai/dsh-client-connection', createRequire(new URL('../packages/plugin-ops-ui/package.json', import.meta.url)))
    const owner = new Peer(host, { principal: { kind: 'owner' } }), guest = new Peer(host, { principal: { kind: 'non-owner' } })
    const call = (peer: typeof owner, method: string, request: object) => host.typertGateway
      .invoke({ peer, namespace: 'cluskit.store', method, args: { request } })
    const reads = () => [call(guest, 'status', { isOwner: true }), call(guest, 'backup', { targetDir: f.arc }),
      call(guest, 'restore', { targetDir: f.arc }), call(guest, 'releaseQuarantine', {})]
    await Promise.all(reads().map(p => expect(p).rejects.toMatchObject({ code: 'remote-access/denied' })))
    // Even a too-permissive future host policy cannot turn a guest into a
    // backup owner. This grant exists only in the disposable test Context.
    const drop = host.remoteAccess.registerPolicy('non-owner', { bindings: () => [{
      resource: { kind: 'global' },
      role: { name: 'fixture-backup', resource: 'global', actions: settingsBackupInvocations.map(i => i.namespace + '/' + i.method) },
    }] })
    try { await Promise.all(reads().map(p => expect(p).rejects.toThrow('backup_owner_required'))) }
    finally { drop() }
    await expect(call(owner, 'releaseQuarantine', { expectedGeneration: 1, holdsReleased: true })).rejects.toThrow('invalid_ops_ui_request')
    await expect(call(owner, 'status', {})).resolves.toMatchObject({ generation: 1, quarantined: false, review: null })
    expect(existsSync(f.arc)).toBe(false)
  } finally { await host.fiber.dispose();conn.close();cleanup(f.root) }
})

it('waits for the real online lock; only the guarded helper completes an actual backup and valid same-instance restore',async()=>{
  const f=testDirs()
  try{
    prepare(f.home)
    const live=openStore(f.home,()=>{}),queue=new BackupQueue(f.home)
    let worker:Promise<void>|undefined
    const start=(home:string,id:string)=>{worker=performScheduledBackup(home,id,20)}
    const ui=new SettingsBackup(store(live.db),()=>f.home,{},true,start)
    const create={action:'backup',targetDir:f.arc,expectedGeneration:1,requestKey:randomUUID(),confirmed:true}
    const request=ui.schedule(create)
    try{
      expect(request.state).toBe('waiting')
      expect(ui.schedule(create).id).toBe(request.id)
      expect(()=>ui.schedule({...create,requestKey:randomUUID()})).toThrow('backup_schedule_in_progress')
      await delay(160)
      expect(ui.status().latestSchedule?.state).toBe('waiting')
      expect(existsSync(f.arc)).toBe(false)
    }finally{live.close()}
    await worker
    const done=queue.get(request.id)!
    expect(done).toMatchObject({id:request.id,state:'completed',result:{generation:1,sha256:expect.stringMatching(/^[a-f0-9]{64}$/)}})
    expect(existsSync(join(f.arc,'manifest.json'))).toBe(true)

    const next=openStore(f.home,()=>{})
    const restored=new SettingsBackup(store(next.db),()=>f.home,{},true,start)
    let receipt
    try{
      expect(restored.status().latestSchedule).toMatchObject({state:'completed'})
      receipt=restored.schedule({action:'restore',targetDir:f.arc,expectedGeneration:1,requestKey:randomUUID(),confirmed:true})
      await delay(120)
      expect(queue.get(receipt.id)?.state).toBe('waiting')
      expect(next.db.getRuntimeState().recovery_generation).toBe(1)
    }finally{next.close()}
    await worker
    expect(queue.get(receipt!.id)).toMatchObject({state:'completed',result:{generation:2,sha256:done.result!.sha256}})
    const final=openStore(f.home,()=>{})
    try{
      expect(final.db.getRuntimeState()).toMatchObject({recovery_generation:2,recovery_quarantine:1,last_backup_sha256:done.result!.sha256})
      expect(originalLookup(final.db,'saved-provider','original-key').remoteJobId).toBe('remote-a')
      expect(final.db.readTx(sql=>sql.prepare("SELECT released_at FROM physical_holds WHERE hold_id='hold-a'").get()?.released_at)).toBe(null)
      expect(releaseReviewed(final.db,f.home,2,'核对后放行').generation).toBe(2)
    }finally{final.close()}
  }finally{cleanup(f.root)}
})

it('does not touch payloads on cancel, expiry, changed generation or replaced restore manifest',async()=>{
  const f=testDirs()
  try{
    prepare(f.home);const initial=backup(f.home,f.arc)
    const cancelledPath=join(f.root,'cancelled'),expiredPath=join(f.root,'expired'),stalePath=join(f.root,'stale')
    const live=openStore(f.home,()=>{}),ui=new SettingsBackup(store(live.db),()=>f.home,{},true,()=>{})
    const request=(targetDir:string,action='backup')=>({action,targetDir,expectedGeneration:1,requestKey:randomUUID(),confirmed:true})
    let cancelled:string,expired:string,stale:string,source:string
    try{
      const requests=new BackupQueue(f.home,()=>Date.now()-16*60_000)
      const longer=new BackupQueue(f.home)
      expect(()=>ui.schedule({...request(stalePath),expectedGeneration:2})).toThrow('stale_recovery_generation')
      expect(()=>ui.schedule({...request(stalePath),confirmed:false})).toThrow('backup_schedule_confirmation_required')
      expect(()=>ui.schedule(request(join(f.root,'absent'),'restore'))).toThrow('backup_archive_directory_required')
      cancelled=ui.schedule(request(cancelledPath)).id
      expect(ui.cancelSchedule({requestId:cancelled,expectedGeneration:1})).toMatchObject({state:'cancelled'})
      expired=randomUUID()
      requests.request({id:expired,action:'backup',path:expiredPath,expectedGeneration:1,instanceDigest:backupInstanceDigest(f.home),archiveDigest:null})
      longer.settleExpiry()
      stale=ui.schedule(request(stalePath)).id
      live.db.writeTx(sql=>sql.prepare('UPDATE runtime_state SET recovery_generation=2 WHERE singleton=1').run())
    }finally{live.close()}
    for(const id of [cancelled!,expired!,stale!])await performScheduledBackup(f.home,id,15)
    const queue=new BackupQueue(f.home)
    expect([queue.get(cancelled!)?.state,queue.get(expired!)?.state,queue.get(stale!)?.state]).toEqual(['cancelled','expired','failed'])
    expect(queue.get(stale!)?.reason).toBe('instance_changed')
    for(const p of [cancelledPath,expiredPath,stalePath])expect(existsSync(p)).toBe(false)
    const next=openStore(f.home,()=>{})
    try{
      const current=new SettingsBackup(store(next.db),()=>f.home,{},true,()=>{})
      source=current.schedule({...request(f.arc,'restore'),expectedGeneration:2}).id
    }finally{next.close()}
    // Whitespace is valid JSON, but names a different immutable input receipt.
    const {appendFileSync}=await import('node:fs');appendFileSync(join(f.arc,'manifest.json'),'\n')
    await performScheduledBackup(f.home,source!,15)
    expect(queue.get(source!)).toMatchObject({state:'failed',reason:'archive_changed'})
    const verify=openStore(f.home,()=>{})
    try{expect(verify.db.getRuntimeState()).toMatchObject({recovery_generation:2,recovery_quarantine:0,last_backup_sha256:initial.sha256})}
    finally{verify.close()}
  }finally{cleanup(f.root)}
})

it('prepares and executes full plugin data reset on exit or startup while preserving native DSH data',async()=>{
  const f=testDirs()
  try{
    prepare(f.home)
    mkdirSync(join(f.home,'sessions','--home-cluskit-workspaces-assistant--','ordinary-user'),{recursive:true})
    writeFileSync(join(f.home,'sessions','--home-cluskit-workspaces-assistant--','ordinary-user','events.jsonl'),JSON.stringify({id:'ordinary-user'})+'\n')
    mkdirSync(join(f.home,'sessions','--ordinary-user-session--','cluskit-worker-42'),{recursive:true})
    writeFileSync(join(f.home,'sessions','--ordinary-user-session--','cluskit-worker-42','1.jsonl'),JSON.stringify({id:'cluskit-worker-42'})+'\n')
    mkdirSync(join(f.home,'storages','session_projcache','sessions'),{recursive:true})
    writeFileSync(join(f.home,'storages','session_projcache','sessions','session-cluskit-1.json'),'{}')
    writeFileSync(join(f.home,'storages','session_projcache','sessions','cluskit-router-1.json'),'{}')
    writeFileSync(join(f.home,'storages','session_projcache','sessions','ordinary-user.json'),'{}')
    writeFileSync(join(f.home,'settings.yaml'),'theme: light\n')

    const workspace=join(f.home,'sessions','--home-cluskit-workspaces-assistant--','ordinary-user','events.jsonl')
    let resetWorker:Promise<void>|undefined
    const live=openStore(f.home,()=>{})
    try{
      const ui=new SettingsBackup(store(live.db),()=>f.home,{},true,undefined,home=>{resetWorker=performScheduledReset(home,15)})
      const status=ui.status()
      expect(status.resetSummary).toMatchObject({connections:2,sessions:1})
      expect(status.resetSummary!.unsettled).toBeGreaterThan(0)
      await expect(ui.prepareReset({expectedGeneration:1,force:false,confirmed:true})).rejects.toThrow('reset_unsettled_work')
      const pending=await ui.prepareReset({expectedGeneration:1,force:true,confirmed:true})
      expect(pending.workerScheduled).toBe(true)
      expect(pending.counts.connections).toBe(2)
      expect(existsSync(workspace)).toBe(true)
      expect(()=>ui.handoff('backup',{targetDir:f.arc})).toThrow('reset_pending_in_progress')
      expect(ui.cancelReset({})).toEqual({cancelled:true})
      await resetWorker
      expect(existsSync(workspace)).toBe(true)
      expect(ui.status().resetPending).toBeNull()
      await ui.prepareReset({expectedGeneration:1,force:true,confirmed:true})
      await delay(80)
      expect(existsSync(join(f.home,'cluskit','ops.db'))).toBe(true)
    }finally{live.close()}
    await resetWorker
    expect(existsSync(join(f.home,'cluskit'))).toBe(false)
    expect(existsSync(join(f.home,'cluskit-reset-pending.json'))).toBe(false)
    expect(readFileSync(workspace,'utf8')).toBe(JSON.stringify({id:'ordinary-user'})+'\n')
    expect(existsSync(join(f.home,'storages','session_projcache','sessions','session-cluskit-1.json'))).toBe(false)
    expect(existsSync(join(f.home,'storages','session_projcache','sessions','cluskit-router-1.json'))).toBe(false)
    expect(existsSync(join(f.home,'sessions','--ordinary-user-session--','cluskit-worker-42'))).toBe(false)
    expect(existsSync(join(f.home,'storages','session_projcache','sessions','ordinary-user.json'))).toBe(true)
    expect(existsSync(join(f.home,'settings.yaml'))).toBe(true)

    // Also verify startup-marker consumption if the worker did not run before reopen
    prepare(f.home)
    const reopened=openStore(f.home,()=>{})
    try{
      const ui=new SettingsBackup(store(reopened.db),()=>f.home,{},true,undefined,null)
      const pending=await ui.prepareReset({expectedGeneration:1,force:true,confirmed:true})
      expect(pending.workerScheduled).toBe(false)
    }finally{reopened.close()}
    const fresh=openRuntimeStore(f.home)
    try{
      expect(fresh.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM mcp_connections').get())).toEqual({n:0})
      expect(fresh.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get())).toEqual({n:0})
      expect(existsSync(join(f.home,'cluskit-reset-pending.json'))).toBe(false)
    }finally{fresh.close()}
  }finally{cleanup(f.root)}
})

it('leaves timed-out resets for startup and rejects stale or damaged markers',async()=>{
  const f=testDirs()
  try {
    prepare(f.home)
    const file=join(f.home,'cluskit-reset-pending.json')
    const live=openStore(f.home,()=>{})
    try {
      const ui=new SettingsBackup(store(live.db),()=>f.home,{},true,undefined,null)
      await ui.prepareReset({expectedGeneration:1,force:true,confirmed:true})
      await performScheduledReset(f.home,5,25)
      const marker=JSON.parse(readFileSync(file,'utf8'))
      writeFileSync(file,'{')
      expect(ui.status().resetPending).toBeNull()
      writeFileSync(file,JSON.stringify({...marker,instanceDigest:'0'.repeat(64)}))
    } finally { live.close() }
    await performScheduledReset(f.home,5,100)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(join(f.home,'cluskit','ops.db'))).toBe(true)
  } finally {cleanup(f.root)}
})

it('preserves MCP credentials, instance.key, and model policies during selective reset',async()=>{
  const f=testDirs()
  try {
    prepare(f.home)
    const keyPath=join(f.home,'cluskit','instance.key')
    const keyBefore=readFileSync(keyPath)
    const cogPath=join(f.home,'cluskit','cognition.sqlite')
    writeFileSync(cogPath,'',{mode:0o600})
    const projcacheDir=join(f.home,'storages','session_projcache','sessions')
    mkdirSync(projcacheDir,{recursive:true})
    writeFileSync(join(projcacheDir,'session-cluskit-1.json'),'{}')
    writeFileSync(join(projcacheDir,'ordinary-user.json'),'{}')
    const live=openStore(f.home,()=>{})
    let mcpBefore:unknown, toolsBefore:unknown, policiesBefore:unknown
    try {
      live.db.writeTx(d=>{
        d.prepare("INSERT OR REPLACE INTO model_routing_policies (policy_id, display_name, mode, router_model_ref, worker_model_ref, eval_model_ref, is_active_assistant, revision, updated_at) VALUES ('default', 'Default', 'staged_routing', 'm-router', 'm-worker', 'm-eval', 1, 1, 1000)").run()
        d.prepare("INSERT OR REPLACE INTO assistant_settings (key, value) VALUES ('sensing', '{\"level\":\"auto_readonly\"}')").run()
        d.prepare("INSERT OR REPLACE INTO assistant_settings (key, value) VALUES ('backup_schedule', '{\"enabled\":true,\"dailyAt\":\"03:00\",\"retention\":7,\"updatedAt\":1000}')").run()
        d.prepare("INSERT OR REPLACE INTO assistant_settings (key, value) VALUES ('skills:mcp-1', '[{\"name\":\"official-skill\"}]')").run()
        d.prepare("INSERT OR REPLACE INTO assistant_settings (key, value) VALUES ('permission:session-cluskit-1', '\"auto\"')").run()
        d.prepare("INSERT OR REPLACE INTO ops_assets (object_ref, kind, display_name, lifecycle_state, created_at, updated_at) VALUES ('node-1', 'node', 'p1c1', 'in_service', 1000, 1000)").run()
        d.prepare("INSERT OR REPLACE INTO memories (memory_id, scope_kind, scope_value, title, content, source_conversation_id, source_message_seq, created_at, updated_at) VALUES ('mem-1', 'global_preference', 'global', 't', 'c', 'session-cluskit-1', 1, 1000, 1000)").run()
      })
      mcpBefore=live.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections ORDER BY id').all())
      toolsBefore=live.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools ORDER BY connection_id, tool_name').all())
      policiesBefore=live.db.readTx(d=>d.prepare('SELECT * FROM model_routing_policies ORDER BY policy_id').all())

      const ui=new SettingsBackup(store(live.db),()=>f.home,{},true,undefined,null)
      const status=ui.status()
      expect(status.resetSummary?.assets).toBe(1)
      expect(status.resetSummary?.memories).toBe(1)
      expect(status.resetSummary?.modelPolicies).toBe(1)

      await expect(ui.prepareReset({expectedGeneration:1,force:true,confirmed:true,scopes:[]})).rejects.toThrow('invalid_reset_scopes')
      await expect(ui.prepareReset({expectedGeneration:1,force:true,confirmed:true,scopes:['templates']})).rejects.toThrow('reset_templates_require_conversations')

      const pending=await ui.prepareReset({expectedGeneration:1,force:true,confirmed:true,scopes:['conversations','ledger','templates']})
      expect(pending.scopes).toEqual(['conversations','ledger','templates'])
      expect(pending.command).toContain('--scopes=conversations,ledger,templates')
    } finally { live.close() }

    const fresh=openRuntimeStore(f.home)
    try {
      expect(existsSync(keyPath)).toBe(true)
      expect(readFileSync(keyPath).equals(keyBefore)).toBe(true)
      expect(existsSync(cogPath)).toBe(false)
      expect(existsSync(join(f.home,'cluskit-reset-pending.json'))).toBe(false)

      expect(fresh.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections ORDER BY id').all())).toEqual(mcpBefore)
      expect(fresh.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools ORDER BY connection_id, tool_name').all())).toEqual(toolsBefore)
      expect(fresh.db.readTx(d=>d.prepare('SELECT * FROM model_routing_policies ORDER BY policy_id').all())).toEqual(policiesBefore)

      const keptSettings=fresh.db.readTx(d=>d.prepare('SELECT key FROM assistant_settings ORDER BY key').all().map(r=>r.key))
      expect(keptSettings).toEqual(['backup_schedule','sensing','skills:mcp-1'])

      expect(fresh.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get())).toEqual({n:0})
      expect(fresh.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM ops_assets').get())).toEqual({n:0})
      expect(fresh.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM memories').get())).toEqual({n:0})
      expect(existsSync(join(f.home,'storages','session_projcache','sessions','session-cluskit-1.json'))).toBe(false)
      expect(existsSync(join(f.home,'storages','session_projcache','sessions','ordinary-user.json'))).toBe(true)
    } finally { fresh.close() }
  } finally { cleanup(f.root) }
})

it('preserves static assets when resetting only conversations and normalizes dependent scopes',()=>{
  expect(normalizeResetScopes(['ledger'])).toEqual(['conversations','ledger'])
  expect(parseResetScopesArg('conversations,ledger,templates')).toEqual(['conversations','ledger','templates'])
  expect(()=>parseResetScopesArg('unknown')).toThrow('invalid_reset_scopes')
  expect(ALL_RESET_SCOPES).toHaveLength(5)

  const f=testDirs()
  try {
    prepare(f.home)
    const live=openStore(f.home,()=>{})
    try {
      live.db.writeTx(d=>{
        d.prepare("INSERT OR REPLACE INTO ops_assets (object_ref, kind, display_name, lifecycle_state, created_at, updated_at) VALUES ('node-2', 'node', 'p2c1', 'in_service', 1000, 1000)").run()
        d.prepare("INSERT OR REPLACE INTO memories (memory_id, scope_kind, scope_value, title, content, source_conversation_id, source_message_seq, created_at, updated_at) VALUES ('mem-2', 'global_preference', 'global', 't', 'c', 'session-cluskit-1', 1, 1000, 1000)").run()
      })
    } finally { live.close() }

    const res=resetPluginData(f.home,{force:true,scopes:['conversations']})
    expect(res.fullReset).toBe(false)
    expect(res.scopes).toEqual(['conversations'])

    const after=openStore(f.home,()=>{})
    try {
      expect(after.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get())).toEqual({n:0})
      expect(after.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM ops_assets').get())).toEqual({n:1})
      expect(after.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM memories').get())).toEqual({n:1})
      expect(after.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM mcp_connections').get())).toEqual({n:2})
    } finally { after.close() }

    const markerFile=join(f.home,'cluskit-reset-pending.json')
    writeFileSync(markerFile,JSON.stringify({version:1,requestedAt:Date.now(),force:true,instanceDigest:null,sessionIds:[],counts:{tasks:0,connections:0,messages:0,sessions:0,unsettled:0},scopes:['bad']}),{mode:0o600})
    expect(()=>readPendingReset(f.home)).toThrow('invalid_reset_marker')
  } finally { cleanup(f.root) }
})
