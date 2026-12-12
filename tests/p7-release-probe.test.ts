import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {it,expect,vi,afterEach} from 'vitest'
import {rmSync,copyFileSync,renameSync,readFileSync,mkdtempSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openStore,acquireStoreOwner} from '../packages/plugin-ops-store/src/inspect.ts'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
import {backup,readManifest} from '../packages/plugin-ops-store/src/backup.ts'
import {restore,releaseQuarantine,type RecoveryApproval} from '../packages/plugin-ops-store/src/restore.ts'
import {SettingsBackup} from '../packages/plugin-ops-ui/src/settings-backup.ts'

const hooks=vi.hoisted(()=>({rename:undefined as undefined|((from:string,to:string)=>void)}))
vi.mock('node:fs',async original=>{
 const fs=await original<typeof import('node:fs')>()
 return {...fs,renameSync:(from:string,to:string)=>{
  hooks.rename?.(String(from),String(to))
  return fs.renameSync(from,to)
 }}
})
const roots:string[]=[]
function scratch(prefix:string){const root=mkdtempSync(join(tmpdir(),prefix));roots.push(root);return root}
afterEach(()=>{hooks.rename=undefined;for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true})})
function setup(same:boolean,mode='normal'){
 const dir=scratch('p7-local-'), home=join(dir,'source'), target=same?home:join(dir,'restored'), arc=join(dir,'sealed')
 mkdirSync(home,{mode:0o700})
 const src=openStore(home,()=>{})
 try{src.db.writeTx(d=>d.exec("INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,remote_job_id,params_digest,effect_state,created_at,updated_at) VALUES('test-op','benchmark_run',1,'local-provider','orig-key','job1','sha','unknown',1,1); INSERT INTO physical_holds VALUES('test-hold','physical-z','node-z','benchmark','test-op',1,1,NULL); INSERT INTO ops_waits VALUES('test-wait','test-op','poll','a',1,10,NULL,NULL)"))}finally{src.close()}
 const saved=backup(home,arc)
 const {manifest}=readManifest(arc)
 expect(manifest.sourceFence).toEqual({version:1,authenticator:expect.stringMatching(/^[a-f0-9]{64}$/u)})
 const key=readFileSync(join(home,'cluskit','instance.key'))
 expect(readFileSync(join(arc,'manifest.json')).includes(key)).toBe(false)
 expect(readFileSync(join(arc,'cluskit','ops.db')).includes(key)).toBe(false)
 if(mode==='legacy'||mode==='unsourced'){
   if(mode==='legacy')delete manifest.sourceFence
   else manifest.sourceFence={version:1,authenticator:'0'.repeat(64)}
   writeFileSync(join(arc,'manifest.json'),JSON.stringify(manifest))
 }
 const switchInode=(leaf:string)=>{
  const p=join(home,'cluskit',leaf)
  copyFileSync(p,p+'.new')
  renameSync(p+'.new',p)
 }
 if(mode==='changed-db')switchInode('ops.db')
 if(mode==='changed-lock')switchInode('owner.sqlite')
 if(mode==='busy'){
  const live=openStore(home,()=>{})
  try{
   expect(()=>restore(home,arc)).toThrow(/locked|busy/i)
   expect(live.db.getRuntimeState().recovery_generation).toBe(1)
  }finally{live.close()}
 }
 const original=same?undefined:openStore(home,()=>{})
 const result=restore(target,arc)
 if(mode!=='legacy'&&mode!=='unsourced')expect(result.sha256).toEqual(saved.sha256)
 if(mode==='after')switchInode('ops.db')
 writeFileSync(join(target,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 const daemon=openRuntimeStore(target,'daemon',()=>{}),ui=openRuntimeStore(target,'ui',()=>{})
 const db=ui.db
 let race=false
 const store={readTx:db.readTx.bind(db),releaseQuarantine:(g:number,n:string,a?:RecoveryApproval)=>{
   if(race)daemon.db.writeTx(d=>d.exec("UPDATE ops_waits SET version=2 WHERE wait_id='test-wait'"))
   return releaseQuarantine(db,g,n,a,target,{})
 }}
 const service=new SettingsBackup(store,()=>target,{},true,null)
 const input={expectedGeneration:2,reviewDigest:service.status().review!.digest,reviewedJobs:true,reviewedEnvironment:true,releaseNote:'operator note only'}
 return {dir,target,fingerprint:result.sha256,service,original,db,input,interleave(){race=true},close(){ui.close();daemon.close();original?.close()}}
}
it('refuses a second home while the actual original writer is still open',()=>{
 const f=setup(false)
 try{
  f.original!.db.writeTx(d=>d.exec("UPDATE ops_waits SET version=3 WHERE wait_id='test-wait'"))
  expect(()=>f.service.release(f.input)).toThrow(/source|fence|writer/)
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(1)
 }finally{f.close()}
})
it('refuses a stale owner review when a split peer updates a Wait after the read before BEGIN IMMEDIATE',()=>{
 const f=setup(true)
 try{
  f.interleave()
  expect(()=>f.service.release(f.input)).toThrow('stale_recovery_review')
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(1)
 }finally{f.close()}
})

it('releases only a sealed in-place replacement; losing the ack is read-only, with no Wait/Hold settlement',()=>{
 const f=setup(true)
 try{
  expect(()=>releaseQuarantine(f.db,2,'operator only')).toThrow('backup_review_required')
  const receipt=f.service.release(f.input)
  expect(receipt.generation).toBe(2)
  const total=()=>Number(f.db.readTx(d=>d.prepare('SELECT total_changes() as n').get()!.n))
  const n=total()
  expect(f.service.release(f.input)).toEqual(receipt)
  expect(()=>f.service.release({...f.input,releaseNote:'changed'})).toThrow('stale_recovery_generation')
  expect(total()).toBe(n)
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(0)
  expect(f.db.readTx(d=>d.prepare("SELECT effect_state,request_key FROM ops_operations WHERE operation_id='test-op'").get())).toEqual({effect_state:'unknown',request_key:'orig-key'})
  expect(f.db.readTx(d=>d.prepare("SELECT closed_at FROM ops_waits WHERE wait_id='test-wait'").get()!.closed_at)).toBeNull()
  expect(f.db.readTx(d=>d.prepare("SELECT released_at FROM physical_holds WHERE hold_id='test-hold'").get()!.released_at)).toBeNull()
 }finally{f.close()}
})
it('rechecks the original owner identity after restart before replaying a lost release ACK',()=>{
 const f=setup(true)
 let receipt:ReturnType<SettingsBackup['release']>
 try{receipt=f.service.release(f.input)}finally{f.close()}
 const replay=(replaced:boolean)=>{
  const ui=openRuntimeStore(f.target,'ui',()=>{}),db=ui.db
  try{
   const service=new SettingsBackup({
    readTx:db.readTx.bind(db),
    releaseQuarantine:(generation,note,approval)=>releaseQuarantine(db,generation,note,approval,f.target,{}),
   },()=>f.target,{},true,null)
   const state=db.getRuntimeState()
   expect(state).toMatchObject({recovery_generation:2,recovery_quarantine:0})
   const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
   const before=changes()
   if(replaced)expect(()=>service.release(f.input)).toThrow('recovery_source_fence_required')
   else expect(service.release(f.input)).toEqual(receipt)
   expect(changes()).toBe(before)
   expect(db.getRuntimeState()).toEqual(state)
   expect(db.readTx(d=>d.prepare('SELECT provider_id,request_key,remote_job_id,effect_state,closed_at,released_at FROM ops_operations,ops_waits,physical_holds').get()))
    .toEqual({provider_id:'local-provider',request_key:'orig-key',remote_job_id:'job1',effect_state:'unknown',closed_at:null,released_at:null})
  }finally{ui.close()}
 }
 replay(false)
 // No owner is live. Simulate an offline replacement with byte-identical
 // lock contents. A previously successful release cannot stand in for proof.
 const path=join(f.target,'cluskit','owner.sqlite')
 copyFileSync(path,path+'.replacement')
 renameSync(path+'.replacement',path)
 replay(true)
})

it('rolls back a failed release write with no authorization consumed',()=>{
 const f=setup(true)
 try{
  const original=f.db.getRuntimeState()
  f.db.writeTx(d=>d.exec("CREATE TEMP TRIGGER stop_release AFTER UPDATE OF recovery_quarantine ON runtime_state WHEN NEW.recovery_quarantine=0 BEGIN SELECT RAISE(ABORT,'fixture_rollback'); END"))
  expect(()=>f.service.release(f.input)).toThrow('fixture_rollback')
  expect(f.db.getRuntimeState()).toEqual(original)
  f.db.writeTx(d=>d.exec("DROP TRIGGER stop_release"))
  expect(f.service.release(f.input).generation).toBe(2)
 }finally{f.close()}
})
it.each(['legacy','changed-db','changed-lock','unsourced'] as const)('restores %s only in quarantine, preserves original records and cannot mint a fence through rebackup',mode=>{
 const f=setup(true,mode)
 try{
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(1)
  expect(f.db.readTx(d=>d.prepare("SELECT request_key FROM ops_operations").get()?.request_key)).toBe('orig-key')
  expect(()=>f.service.release(f.input)).toThrow('recovery_source_fence_required')
 }finally{f.close()}
 const copy=join(f.dir,'quarantined-copy')
 backup(f.target,copy)
 expect(readManifest(copy).manifest.sourceFence).toBeUndefined()
 const check=openStore(f.target,()=>{})
 try{
  expect(check.db.getRuntimeState().recovery_quarantine).toBe(1)
  expect(check.db.getRuntimeState().last_backup_sha256).toBe(f.fingerprint)
 }finally{check.close()}
})
it('requires the original writer to exit before the same-home transition, even with an authentic archive',()=>{
 const f=setup(true,'busy')
 try{expect(f.service.release(f.input).generation).toBe(2)}finally{f.close()}
})
it('does not inherit an installed proof after moving the restored bytes into a different inode',()=>{
 const f=setup(true,'after')
 try{
  expect(()=>f.service.release(f.input)).toThrow('recovery_source_fence_required')
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(1)
 }finally{f.close()}
})
it('rejects a modified proof even after the operator refreshes the review',()=>{
 const f=setup(true)
 try{
  f.db.writeTx(d=>d.exec("UPDATE runtime_state SET quarantine_reason=json_set(quarantine_reason,'$.installedSeal',lower(hex(zeroblob(32))))"))
  expect(()=>f.service.release(f.input)).toThrow('stale_recovery_review')
  expect(()=>f.service.release({...f.input,reviewDigest:f.service.status().review!.digest})).toThrow('recovery_source_fence_required')
  expect(f.db.getRuntimeState().recovery_quarantine).toBe(1)
 }finally{f.close()}
})
it('also refuses authority when the owner store closed but the original runtime token remains active',()=>{
 const dir=scratch('p7-oldruntime-'),home=join(dir,'source'),arc=join(dir,'archive')
 const s=openStore(home,()=>{});s.close()
 backup(home,arc)
 const old=acquireRuntimeOwner(home,'embedded')
 try{
   old.assertActive()
   expect(()=>restore(home,arc)).toThrow(/locked|busy|writer|fence/i)
 }finally{old.close()}
 expect(restore(home,arc)).toMatchObject({generation:2,quarantined:true})
})



it('holds both persistent locks through install and rollback; a failed swap restores the original Wait and Hold and frees the maintenance locks',()=>{
 const dir=scratch('p7-swap-'),home=join(dir,'source'),arc=join(dir,'archive')
 const s=openStore(home,()=>{})
 try{
  s.db.writeTx(d=>d.exec("INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,remote_job_id,params_digest,effect_state,created_at,updated_at) VALUES('op','benchmark_run',1,'provider','orig-key','job1','sha','unknown',1,1); INSERT INTO physical_holds VALUES('hold','ref','node','benchmark','op',1,1,NULL); INSERT INTO ops_waits VALUES('wait','op','poll','a',1,10,NULL,NULL)"))
 }finally{s.close()}
 backup(home,arc)
 const phases:string[]=[]
 hooks.rename=(from,to)=>{
  if(to!==join(home,'cluskit','ops.db'))return
  expect(()=>acquireStoreOwner(home)).toThrow(/locked|busy/i)
  expect(()=>acquireRuntimeOwner(home,'daemon')).toThrow(/locked|busy/i)
  if(from.includes('.restore-stage-')){
   phases.push('install')
   throw Error('interrupt_db_install')
  }
  phases.push('rollback')
 }
 try {expect(()=>restore(home,arc)).toThrow('interrupt_db_install')}finally{hooks.rename=undefined}
 expect(phases).toEqual(['install','rollback'])
 const live=openStore(home,()=>{})
 try{
  const owner=acquireRuntimeOwner(home,'embedded')
  try{
   owner.assertActive()
   expect(live.db.getRuntimeState()).toMatchObject({recovery_generation:1,recovery_quarantine:0})
   expect(live.db.readTx(d=>d.prepare("SELECT request_key,effect_state,closed_at,released_at FROM ops_operations,ops_waits,physical_holds").get())).toEqual({request_key:'orig-key',effect_state:'unknown',closed_at:null,released_at:null})
  }finally{owner.close()}
 }finally{live.close()}
 expect(restore(home,arc)).toMatchObject({generation:2,quarantined:true})
})
