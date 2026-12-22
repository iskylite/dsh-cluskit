import {describe,it,expect,vi} from 'vitest'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {isTriggerDue} from '../packages/plugin-ops-store/src/index.ts'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {CredentialVault,injectSecretsForWire} from '../packages/plugin-ops-mcp/src/index.ts'
import {DualModeScheduleStore,DualModeScheduleRunner} from '../packages/plugin-ops-ui/src/dual-mode-schedules.ts'

function makeEnv(){
 const dir=mkdtempSync(join(tmpdir(),'patch3-closure-'))
 const cluskitDir=join(dir,'cluskit')
 mkdirSync(cluskitDir,{recursive:true,mode:0o700})
 writeFileSync(join(cluskitDir,'instance.key'),randomBytes(32),{mode:0o600})
 const raw=new DatabaseSync(':memory:')
 migrate(raw as any,true,latestSchemaVersion)
 const db={
  readTx:<T>(fn:(d:any)=>T)=>fn(raw),
  writeTx:<T>(fn:(d:any)=>T)=>fn(raw),
 }
 const vault=new CredentialVault(db as any,dir)
 const store=new DualModeScheduleStore(db as any)
 return {dir,db,vault,store,cleanup:()=>{raw.close();rmSync(dir,{recursive:true,force:true})}}
}

describe('Patch 3 closure fixes',()=>{
 it('shares ephemeral once_* slots on a singleton CredentialVault and burns on use',()=>{
  const env=makeEnv()
  try{
   const handle=env.vault.storeOnceSecret({
    taskId:'t_1',channel:'inband_ssh',username:'root',secret:'TempPass!99',targetRefs:['p1c0'],
   })
   const inj=injectSecretsForWire({targets:['p1c0'],password:`{{$secret:${handle}}}`},env.vault)
   expect((inj.wireArgs as {password:string}).password).toBe('TempPass!99')
   // Second attempt must fail because slot was burned on first read.
   expect(()=>injectSecretsForWire({targets:['p1c0'],password:`{{$secret:${handle}}}`},env.vault)).toThrow(/credential_unavailable/)
  }finally{env.cleanup()}
 })

 it('evaluates interval, calendar, and 5-field cron due predicates accurately',()=>{
  const base=Date.UTC(2026,11,22,1,0,0) // 2026-12-22 09:00 Asia/Shanghai
  expect(isTriggerDue({kind:'interval',every:60,unit:'seconds',timezone:'UTC',misfire:'skip'},base-60_000,base-120_000,base)).toBe(true)
  expect(isTriggerDue({kind:'interval',every:60,unit:'seconds',timezone:'UTC',misfire:'skip'},base-30_000,base-120_000,base)).toBe(false)
  expect(isTriggerDue({kind:'calendar',frequency:'daily',time:'09:00',timezone:'Asia/Shanghai',misfire:'skip'},base-86_400_000,base-86_400_000,base)).toBe(true)
  // Already ran this minute -> false
  expect(isTriggerDue({kind:'calendar',frequency:'daily',time:'09:00',timezone:'Asia/Shanghai',misfire:'skip'},base,base-86_400_000,base)).toBe(false)
  expect(isTriggerDue({kind:'cron',cron:'0 9 * * *',timezone:'Asia/Shanghai',misfire:'skip'},base-86_400_000,base-86_400_000,base)).toBe(true)
  expect(isTriggerDue({kind:'cron',cron:'0 10 * * *',timezone:'Asia/Shanghai',misfire:'skip'},base-86_400_000,base-86_400_000,base)).toBe(false)
 })

 it('executes Mode B via DualModeScheduleRunner, pauses on schema drift, and skips during maintenance',async()=>{
  const env=makeEnv()
  try{
   // Insert node in maintenance state
   env.db.writeTx(tx=>{
    tx.prepare(`INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,created_at,updated_at)
     VALUES('node:p1c0','node','p1c0','maintenance','unknown','manual',1000,1000)`).run()
   })
   const s=env.store.save({
    name:'NHC 维护避让测试',
    executionMode:'deterministic',
    toolConnectionId:'conn_1',
    toolName:'nhc',
    toolArgs:{targets:['p1c0']},
    frozenToolDigest:'digest_v1',
    triggerSpec:{kind:'interval',every:60,unit:'seconds',timezone:'UTC',misfire:'skip'},
    enabled:true,
   })
   const invokeTool=vi.fn(async()=>({ok:true}))
   let liveDigest='digest_v1'
   const runner=new DualModeScheduleRunner({
    db:env.db,
    store:env.store,
    isConnectionHealthy:()=>true,
    getToolDigest:()=>liveDigest,
    invokeTool,
   })
   // Scheduled tick during maintenance skips silently without calling tool.
   const skipRes=await runner.executeOnce(s.scheduleId,{dryRun:false})
   expect(skipRes.skipped).toBe(true)
   expect(skipRes.status).toBe('skipped:maintenance')
   expect(invokeTool).not.toHaveBeenCalled()

   // Drift triggers auto-pause and blocks execution.
   liveDigest='digest_v2'
   const driftRes=await runner.executeOnce(s.scheduleId,{dryRun:true})
   expect(driftRes.ok).toBe(false)
   expect(driftRes.status).toBe('schema_drift')
   expect(env.store.get(s.scheduleId)?.enabled).toBe(false)
   expect(env.store.get(s.scheduleId)?.pausedReason).toBe('schema_drift')

   // After aligning digest and running dryRun, marks dry_run_ok.
   env.store.save({
    scheduleId:s.scheduleId,
    name:s.name,
    executionMode:'deterministic',
    toolConnectionId:'conn_1',
    toolName:'nhc',
    toolArgs:{targets:['p1c0']},
    frozenToolDigest:'digest_v2',
    triggerSpec:s.triggerSpec,
    enabled:true,
   })
   const okRes=await runner.executeOnce(s.scheduleId,{dryRun:true})
   expect(okRes.ok).toBe(true)
   expect(invokeTool).toHaveBeenCalledTimes(1)
   expect(env.store.get(s.scheduleId)?.lastDryRunOk).toBe(true)
  }finally{env.cleanup()}
 })

 it('mounts all 3 previously orphan cards and fixes specific_cred badge wording',()=>{
  const bizCards=readFileSync('packages/plugin-ops-ui/client/biz-cards.tsx','utf8')
  const runtimeTask=readFileSync('packages/plugin-ops-ui/client/runtime-task.tsx','utf8')
  const panel=readFileSync('packages/plugin-ops-ui/client/dual-mode-schedule-panel.tsx','utf8')
  const ledger=readFileSync('packages/plugin-ops-ui/client/resource-ledger-tab.tsx','utf8')
  expect(bizCards).toContain('<StageArtifactCard')
  expect(bizCards).toContain('<RuntimeAuthCardWrapper')
  expect(runtimeTask).toContain('<TaskFilesCard')
  expect(panel).toContain('指定凭据 · 正常')
  expect(panel).not.toContain('SSH 免密 · 正常')
  expect(ledger).toContain('resolveAssetAuth')
  expect(ledger).toContain('bindAssetCredential')
 })
})
