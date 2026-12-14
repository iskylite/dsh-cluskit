import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {afterEach,describe,expect,it} from 'vitest'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {OperationEngine,type DispatchRequest} from '../packages/plugin-cluskit-ops/src/operations.ts'
import {OperationOutbox} from '../packages/plugin-cluskit-ops/src/outbox.ts'
import {freezeBenchmarkPreflight,type BenchmarkPreflightIntent} from '../packages/plugin-cluskit-ops/src/preflight.ts'

const dirs:string[]=[];const dbs=new Set<OpsDatabase>()
afterEach(()=>{for(const d of dbs)d.close();dbs.clear();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true})})
const now=3_000_000
const cap={providerId:'bench:test',revision:1,available:true,maxNodes:4,maxDevices:10,maxConcurrentOperations:2,maxParallelism:4}
const sha='e'.repeat(64)
const intent:BenchmarkPreflightIntent={targetRef:'test-node',scope:'node',targets:[{objectRef:'test-node',deviceRefs:[]}],nodeCount:1,deviceCount:0,concurrency:1,verification:'auto_verifiable',parserVersion:'stream.v1'}
function temp(){const dir=mkdtempSync(join(tmpdir(),'dsh-m6-operations-'));dirs.push(dir);return dir}
function seed(d?:OpsDatabase){
 const dir=temp(),path=join(dir,'ops.db')
 if(!d){d=new OpsDatabase(path,true);dbs.add(d)}
 d.writeTx(x=>{
  x.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t','s','benchmark','STREAM','active','queued',?,?)").run(now,now)
  x.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('test-node','node','n1','physical:test-node','debugging',?,?)").run(now,now)
  x.prepare("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('a','test-node','serial','SERIAL-17',0,?)").run(now)
  x.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('obs','test-node','inband_ssh',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'192.0.2.17',serial:'SERIAL-17'}))
  x.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','t','test-node','stream',1,?,?)").run(now,now)
  x.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES('step','run','STREAM',?,'stream.v1','queued')").run(JSON.stringify({intent,args:{benchmark:'stream',iterations:1}}))
 })
 const frozen=d.readTx(x=>freezeBenchmarkPreflight(x,intent,cap,now))
 const q:DispatchRequest={taskId:'t',stepId:'step',requestKey:'same-key',generation:1,taskRevision:1,stepRevision:1,runRevision:1,controlRevision:1,frozen}
 return {dir,path,db:d,q,wire:join(dir,'provider-submit')}
}
type NativePool=ConstructorParameters<typeof OperationEngine>[1]
type Receipt=Awaited<ReturnType<NativePool['lookup']>>
function accepted(key='same-key'):Receipt{return {providerId:cap.providerId,requestKey:key,catalogDigest:sha,jobId:'job-17',state:'accepted',exitProven:false}}
function terminal():Receipt{return {...accepted(),state:'completed',exitProven:true,remoteExitGeneration:'1e260000000000000000000000000008'}}
function fake(status:()=>Promise<Receipt>|Receipt,submit?:()=>Promise<Receipt>|Receipt){
 const calls:{kind:string,provider:string,key:string,job?:string,digest:string,args?:Record<string,unknown>}[]=[]
 const pool:NativePool={providerId:cap.providerId,catalogDigest:sha,async dispatch(provider,key,args,digest){
  calls.push({kind:'dispatch',provider,key,args,digest});return submit?submit():accepted()
 },async lookup(provider,key,job,digest){calls.push({kind:'lookup',provider,key,...(job?{job}:{}),digest});return status()}}
 return {calls,pool}
}
function counts(d:OpsDatabase){return d.readTx(x=>x.prepare(`SELECT (SELECT count(*) FROM physical_holds WHERE released_at IS NULL) held,
 (SELECT count(*) FROM ops_waits WHERE closed_at IS NULL) waiting,(SELECT count(*) FROM ops_operations) ops,
 (SELECT count(*) FROM ops_outbox WHERE settled_at IS NULL) pending,(SELECT count(*) FROM ops_effect_receipts) receipts`).get()!)}
const engine=(d:OpsDatabase,p:NativePool,clock=()=>now)=>new OperationEngine(d,p,()=>cap,clock)
// Node 24 runs the fixture with the transform flag; Node 26 removed it, so the
// test-only hook transpiles the same current source in place.
const transformTypes=spawnSync(process.execPath,['--experimental-transform-types','-e','0'],{timeout:5000}).status===0
const loader=transformTypes?['--experimental-transform-types']:['--import',new URL('./fixtures/ts-transform-hooks.mjs',import.meta.url).href]
describe('G4 durable operation and Wait',()=>{
 for(const phase of ['before-wire','lost-reply'] as const)it('SIGKILL '+phase+' followed by original-key lookup only on reopen',async()=>{
  const f=seed();f.db.close();dbs.delete(f.db)
  const code=`
    import {appendFileSync} from 'node:fs';
    import {OpsDatabase} from ${JSON.stringify(new URL('../packages/plugin-ops-store/src/db.ts',import.meta.url).href)};
    import {OperationEngine} from ${JSON.stringify(new URL('../packages/plugin-cluskit-ops/src/operations.ts',import.meta.url).href)};
    const [path,wire,phase,q]=process.argv.slice(1),db=new OpsDatabase(path,false);
    const pool={providerId:'bench:test',catalogDigest:${JSON.stringify(sha)},dispatch:async(p,k,args,digest)=>{
      if(phase==='lost-reply')appendFileSync(wire,JSON.stringify({p,k,args,digest})+'\\n',{flush:true});
      process.kill(process.pid,'SIGKILL');await new Promise(()=>{});
    }};
    await new OperationEngine(db,pool,()=>(${JSON.stringify(cap)}),()=>${now}).dispatch(JSON.parse(q));`
  const r=spawnSync(process.execPath,[...loader,'--input-type=module','-e',code,f.path,f.wire,phase,JSON.stringify(f.q)],{timeout:15000,encoding:'utf8'})
  expect(r.signal,r.stderr).toBe('SIGKILL')
  const db=new OpsDatabase(f.path,false);dbs.add(db);expect(counts(db)).toMatchObject({held:1,waiting:1,ops:1,pending:1,receipts:0})
  const hasWire=existsSync(f.wire);expect(hasWire).toBe(phase==='lost-reply')
  if(hasWire)expect(JSON.parse(readFileSync(f.wire,'utf8'))).toMatchObject({p:cap.providerId,k:'same-key',args:{nodes:'192.0.2.17',device:'cpu',fanout:1,benchmark:'stream'},digest:sha})
  const peer=fake(()=>hasWire?terminal():{...accepted(),state:'not_found',jobId:null})
  const e=engine(db,peer.pool),out=new OperationOutbox(db,(t,id)=>e.reconcileOperation(t,id),()=>now+1)
  out.recover();await out.tick();await out.close()
  expect(peer.calls).toEqual([{kind:'lookup',provider:cap.providerId,key:'same-key',digest:sha}])
  expect(counts(db)).toMatchObject({held:hasWire?0:1,waiting:hasWire?0:1,pending:hasWire?0:1})
  const duplicate=await e.dispatch(f.q);expect(duplicate).toMatchObject({state:hasWire?'completed':'unknown'})
  expect(peer.calls.filter(c=>c.kind==='dispatch')).toHaveLength(0)
 })
 it('does not release on missing/ambiguous lookup, unproven terminal or equivocation even after timeout',async()=>{
  const {db,q}=seed();let poll:Receipt=accepted(),clock=now
  const f=fake(()=>poll),e=engine(db,f.pool,()=>clock),op=await e.dispatch(q)
  for(const receipt of [{...accepted(),state:'completed'},{...accepted(),state:'cancelled',exitProven:true},{...terminal(),jobId:'different-id'},
   {...terminal(),requestKey:'other'},{...terminal(),catalogDigest:'drifted'},{...terminal(),providerId:'other'},
   {...accepted(),state:'not_found',jobId:null}] as Receipt[]){
   poll=receipt;clock+=86401_000
   expect((await e.reconcileOperation(q.taskId,op.operationId)).state).toBe('unknown')
   expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1})
  }
  expect(db.readTx(d=>d.prepare('SELECT status_reason FROM tasks').get()?.status_reason)).toBe('reconciliation_required')
  poll={...terminal(),state:'cancelled'};expect(await e.reconcileOperation(q.taskId,op.operationId)).toMatchObject({state:'failed',waitClosed:true,remoteJobId:'job-17'})
  expect(counts(db)).toMatchObject({held:0,waiting:0,pending:0})
  expect(f.calls.filter(c=>c.kind==='dispatch')).toHaveLength(1)
 })
 it('pins duplicates to one local commitment and rejects a new key, unrelated task, or changed payload',async()=>{
  const {db,q}=seed();const f=fake(()=>terminal()),e=engine(db,f.pool)
  const [a,b]=await Promise.all([e.dispatch(q),e.dispatch(q)])
  expect(a.operationId).toBe(b.operationId);expect(f.calls.filter(c=>c.kind==='dispatch')).toHaveLength(1)
  await expect(e.dispatch({...q,requestKey:'replacement-key'})).rejects.toThrow('step_not_dispatchable')
  await expect(e.dispatch({...q,stepRevision:2})).rejects.toThrow('key_conflict')
  expect(()=>e.reconcileOperation('unrelated',a.operationId)).toThrow('operation_not_found')
  expect(counts(db).held).toBe(1)
 })
 it('fences a late same-job response across recovery/restore, retaining historical evidence',async()=>{
  const {db,q}=seed();let resolve!:(r:Receipt)=>void;const f=fake(()=>new Promise(r=>resolve=r)),e=engine(db,f.pool)
  const op=await e.dispatch(q);const first=e.reconcileOperation(q.taskId,op.operationId),second=e.reconcileOperation(q.taskId,op.operationId)
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1'))
  resolve(terminal());expect(await first).toEqual(await second)
  expect(f.calls.filter(c=>c.kind==='lookup')).toHaveLength(1)
  expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1,receipts:2})
  expect(db.readTx(d=>d.prepare("SELECT generation,remote_exit_generation,remote_exit_verified FROM ops_effect_receipts WHERE outcome='completed'").get())).toEqual({generation:1,remote_exit_generation:'1e260000000000000000000000000008',remote_exit_verified:1})
 })
 it('rolls back all commitment on paused, stale, unverified, dependency or invalid native fields, before any send',async()=>{
  const {db,q}=seed();const f=fake(()=>terminal()),e=engine(db,f.pool)
  for(const changed of [{generation:2},{controlRevision:2},{runRevision:2},{stepRevision:3},{frozen:{...q.frozen,inventoryDigest:'forged'}}]){
   await expect(e.dispatch({...q,...changed})).rejects.toThrow()
  }
  db.writeTx(d=>d.exec('UPDATE benchmark_runs SET dispatch_paused=1'));await expect(e.dispatch(q)).rejects.toThrow('not_dispatchable')
  db.writeTx(d=>d.exec(`UPDATE benchmark_runs SET dispatch_paused=0; UPDATE benchmark_steps SET depends_on_json='["missing"]'`))
  await expect(e.dispatch(q)).rejects.toThrow('dependency_unsatisfied')
  db.writeTx(d=>d.prepare(`UPDATE benchmark_steps SET params_json=?,depends_on_json='[]'`).run(JSON.stringify({intent,args:{benchmark:'stream',hostfile:'/elsewhere'}})))
  await expect(e.dispatch(q)).rejects.toThrow('unsupported_benchmark_parameters')
  expect(f.calls).toEqual([]);expect(counts(db)).toMatchObject({held:0,waiting:0,ops:0,pending:0,receipts:0})
 })
})
describe('G4 lookup evidence and immutable binding',()=>{
 it('has no unlock path for a terminal-looking submit ack; failed remote execution needs a separate sealed status',async()=>{
  const {db,q}=seed();const peer=fake(()=>({...terminal(),state:'failed'}),()=>terminal()),e=engine(db,peer.pool)
  const op=await e.dispatch(q)
  expect(op).toMatchObject({state:'unknown',reason:'remote_exit_unproven'})
  expect(counts(db)).toMatchObject({held:1,waiting:1})
  expect(await e.reconcileOperation(q.taskId,op.operationId)).toMatchObject({state:'failed',waitClosed:true})
  expect(counts(db)).toMatchObject({held:0,waiting:0})
 })
 it('does not contact another provider or a changed catalog to look up a predecessor',async()=>{
  const {db,q}=seed();const peer=fake(()=>terminal()),op=await engine(db,peer.pool).dispatch(q)
  for(const delta of [{providerId:'replacement'},{catalogDigest:'b'.repeat(64)}]){
   const e=engine(db,{...peer.pool,...delta})
   expect(await e.reconcileOperation(q.taskId,op.operationId)).toMatchObject({state:'unknown',reason:'original_provider_changed'})
  }
  expect(peer.calls.map(c=>c.kind)).toEqual(['dispatch'])
  expect(counts(db)).toMatchObject({held:1,pending:1})
 })
 it('keeps provider faults separate from local execution failure and resumes due reads without user action',async()=>{
  const {db,q}=seed();let clock=now,reachable=false
  const peer=fake(()=>{if(!reachable)throw Error('unavailable');return terminal()},()=>{throw Error('lost reply')})
  const e=engine(db,peer.pool,()=>clock)
  const op=await e.dispatch(q);expect(op).toMatchObject({state:'unknown',reason:'submit_outcome_unknown'})
  const out=new OperationOutbox(db,(t,id)=>e.reconcileOperation(t,id),()=>clock)
  clock+=6000;await out.tick();expect(e.snapshot(q.taskId,op.operationId)).toMatchObject({state:'unknown',reason:'original_lookup_unavailable'})
  reachable=true;await out.tick();expect(peer.calls.filter(c=>c.kind==='lookup')).toHaveLength(1)
  clock+=11000;await out.tick();expect(e.snapshot(q.taskId,op.operationId)).toMatchObject({state:'completed',waitClosed:true})
  await out.close();expect(peer.calls.map(c=>c.kind)).toEqual(['dispatch','lookup','lookup'])
 })
})
it('aborts at the socket send boundary if owner paused during the provider handshake',async()=>{
 const {db,q}=seed();let onWire=0
 const peer=fake(()=>accepted())
 const pool:NativePool={...peer.pool,async dispatch(_p,_k,_a,_s,beforeSend){
  await Promise.resolve()
  db.writeTx(d=>d.exec('UPDATE benchmark_runs SET dispatch_paused=1'))
  beforeSend!();onWire++;return accepted()
 }}
 const op=await engine(db,pool).dispatch(q)
 expect(onWire).toBe(0);expect(op).toMatchObject({state:'unknown',reason:'submit_outcome_unknown'})
 expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1})
})
it('keeps a late receipt historical when the open Wait was revised in the same recovery generation',async()=>{
 const {db,q}=seed();let resolve!:(r:Receipt)=>void
 const peer=fake(()=>new Promise(r=>resolve=r)),e=engine(db,peer.pool)
 const op=await e.dispatch(q),late=e.reconcileOperation(q.taskId,op.operationId)
 db.writeTx(d=>d.prepare('UPDATE ops_waits SET version=version+1 WHERE operation_id=?').run(op.operationId))
 resolve(terminal());expect(await late).toMatchObject({state:'dispatched',waitClosed:false})
 expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1,receipts:2})
})
it('distinguishes new in-band endpoint evidence during handshake from this operation’s own holds',async()=>{
 for(const changed of [false,true]){
  const {db,q}=seed();let sends=0,now1=now
  const peer=fake(()=>accepted())
  const pool:NativePool={...peer.pool,async dispatch(_p,_k,args,_s,beforeSend){
   await Promise.resolve();now1++
   if(changed)db.writeTx(d=>d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('moved','test-node','inband_ssh',?,?,'healthy',?)")
    .run(now1,now1,JSON.stringify({address:'192.0.2.29',serial:'SERIAL-17'})))
   beforeSend!();expect(args.nodes).toBe('192.0.2.17');sends++;return accepted()
  }}
  const op=await engine(db,pool,()=>now1).dispatch(q)
  expect(sends).toBe(changed?0:1);expect(op.state).toBe(changed?'unknown':'dispatched')
  expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1})
 }
})
describe('G4 explicit reviewed-generation reconciliation after offline restore',()=>{
 const restoredHandles:(()=>void)[]=[]
 afterEach(()=>{for(const close of restoredHandles.splice(0))close()})
 async function restored(p:NativePool,fromUnbound=false){
  const root=temp(),home=join(root,'live'),archive=join(root,'archive')
  mkdirSync(home);const original=openStore(home,()=>{})
  let q!:DispatchRequest,opId!:string
  try{
   q=seed(original.db).q
   const source=fromUnbound?{...p,dispatch:async()=>{throw Error('submit_reply_lost')}}:p
   const op=await engine(original.db,source,()=>now).dispatch(q);opId=op.operationId
  }finally{original.close()}
  const snapshot=backup(home,archive)
  expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true,sha256:snapshot.sha256})
  let current=openStore(home,()=>{})
  restoredHandles.push(()=>current.close())
  // Deliver the original in-flight completion through the current handle.
  // No generation edits or synthetic restore receipts.
  const e=new OperationEngine({readTx:fn=>current.db.readTx(fn),writeTx:fn=>current.db.writeTx(fn)},p,()=>cap,()=>now+5000)
  function advance(){
   current.close()
   const next=join(root,'next')
   backup(home,next)
   expect(restore(home,next)).toMatchObject({generation:3,quarantined:true})
   current=openStore(home,()=>{})
   return current.db
  }
  return {q,opId,db:current.db,e,home,advance}
 }
 it('ordinary lookups only audit; explicit lookup after review releases independently proved old original holds and no newer holds',async()=>{
  const peer=fake(()=>terminal()),{db,q,opId,e,home}=await restored(peer.pool,true)
  await expect(e.settleRestoredOperation(q.taskId,opId,2)).rejects.toThrow()
  expect(peer.calls).toEqual([])
  expect((await e.reconcileOperation(q.taskId,opId)).waitClosed).toBe(false)
  expect(counts(db)).toMatchObject({held:1,waiting:1,pending:1})
  releaseReviewed(db,home,2,'已逐项核对备份后的资产与提供方')
  db.writeTx(d=>d.exec("INSERT INTO physical_holds VALUES('new-hold','other-fixture','other-ref','maintenance','new-maintenance',2,3000001,NULL)"))
  await expect(e.settleRestoredOperation(q.taskId,opId,1)).rejects.toThrow()
  expect((await e.reconcileOperation(q.taskId,opId)).waitClosed).toBe(false)
  expect(counts(db).held).toBe(2)
  expect(await e.settleRestoredOperation(q.taskId,opId,2)).toMatchObject({state:'completed',waitClosed:true,remoteJobId:'job-17',generation:1})
  expect(counts(db)).toMatchObject({held:1,waiting:0,pending:0})
  expect(db.readTx(x=>x.prepare("SELECT hold_id FROM physical_holds WHERE released_at IS NULL").all())).toEqual([{hold_id:'new-hold'}])
  expect(db.readTx(x=>x.prepare('SELECT status,status_reason FROM tasks').get())).toEqual({status:'interrupted',status_reason:'restored'})
  await expect(e.settleRestoredOperation(q.taskId,opId,2)).rejects.toThrow()
  expect(peer.calls).toEqual(Array.from({length:3},()=>({kind:'lookup',provider:cap.providerId,key:'same-key',digest:sha})))
 })
 it('records fresh negative and missing proof as ineligible; reuses no older success on a later generation shift',async()=>{
  let poll:()=>Receipt|Promise<Receipt>=()=>terminal()
  const peer=fake(()=>poll()),{db:second,q,opId,e,advance,home}=await restored(peer.pool)
  let db=second
  releaseReviewed(db,home,2,'已核对备份与现场独立凭据')
  await e.reconcileOperation(q.taskId,opId) // Recorded sealed old proof lacks a fresh recovery claim.
  for(const bad of [()=>{throw Error('network_timeout')},()=>({...terminal(),jobId:'different-job'}),
   ()=>({...terminal(),remoteExitGeneration:'bad'}),()=>({...accepted(),state:'not_found' as const,jobId:null})]){
    poll=bad;expect((await e.settleRestoredOperation(q.taskId,opId,2)).waitClosed).toBe(false)
    expect(counts(db)).toMatchObject({held:1,waiting:1})
  }
  let finish!:(r:Receipt)=>void;poll=()=>new Promise(r=>finish=r)
  const settle=e.settleRestoredOperation(q.taskId,opId,2)
  await expect(e.settleRestoredOperation(q.taskId,opId,2)).rejects.toThrow('recovery_lookup_busy')
  db=advance()
  finish(terminal());expect((await settle).waitClosed).toBe(false)
  expect(counts(db)).toMatchObject({held:1,waiting:1})
  await expect(e.settleRestoredOperation(q.taskId,opId,2)).rejects.toThrow()
  releaseReviewed(db,home,3,'第三代记录独立核过');poll=()=>terminal()
  expect((await e.settleRestoredOperation(q.taskId,opId,3)).waitClosed).toBe(true)
  expect(peer.calls.filter(c=>c.kind==='dispatch')).toHaveLength(1) // from the source instance only
  expect(peer.calls.filter(c=>c.kind==='lookup').every(c=>c.key==='same-key'&&c.provider===cap.providerId&&c.job==='job-17')).toBe(true)
 })
})
