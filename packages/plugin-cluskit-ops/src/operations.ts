import {routeRemoteOperationReceipt} from '@cluskit/plugin-ops-store'
import {assertQualityDependencies} from './benchmark-runner.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {SQLOutputValue} from 'node:sqlite'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import type {BenchReceipt as Receipt,CluskitPool} from './cluskit-pool.ts'
import {assertFrozenBenchmarkPreflight,validateBenchmarkTargetArguments,type BenchmarkAdapterCapacity,type FrozenBenchmarkPreflight} from './preflight.ts'
import {acquirePhysicalHolds,releasePhysicalHolds,beginRecoveryLookup,confirmRecoveryLookup} from './physical-holds.ts'
import {enqueueLookup,scheduleNext,settleLookup} from './outbox.ts'
type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Db=Parameters<Parameters<Store['readTx']>[0]>[0]
type Provider=Pick<CluskitPool,'providerId'|'catalogDigest'|'dispatch'|'lookup'>&{readonly requiresActionPermit?:boolean}
export interface DispatchRequest{
 taskId:string;stepId:string;requestKey:string;generation:number;taskRevision:number;controlRevision:number;runRevision:number;stepRevision:number;frozen:FrozenBenchmarkPreflight
}
/** B4 lock granularity: bmc_resetting only fences the out-of-band BMC
 * maintenance window and never blocks same-node in-band read-only work.
 * host_rebooting and benchmark/exclusive holds are whole-machine locks. */
export type PhysicalHoldScope='outband_only'|'whole_machine'
export function physicalHoldScope(holderKind:string,holderRef=''):PhysicalHoldScope{
 const text=(holderKind+' '+holderRef).toLowerCase()
 return /bmc[_\- ]?resetting|bmc[_\- ]?reset/.test(text)||holderKind==='bmc_resetting'?'outband_only':'whole_machine'
}
export function wholeMachineHoldKind(holderKind:string,holderRef=''){return physicalHoldScope(holderKind,holderRef)==='whole_machine'}
function assertNoHostRebootHoldIn(d:Db,refs:readonly string[]){
 for(const ref of refs){
  const holds=d.prepare(`SELECT h.holder_kind,h.holder_ref FROM physical_holds h WHERE h.released_at IS NULL
   AND (h.object_ref=? OR h.physical_key=(SELECT physical_key FROM ops_assets WHERE object_ref=?)
    OR EXISTS(SELECT 1 FROM ops_hold_members m WHERE m.hold_id=h.hold_id AND m.object_ref=?))`).all(ref,ref,ref)
  for(const hold of holds){
   const kind=String(hold.holder_kind??''),text=(kind+' '+String(hold.holder_ref??'')).toLowerCase()
   if(kind==='host_rebooting'||/host[_\- ]?rebooting|host[_\- ]?reboot/.test(text))
    throw Error('host_rebooting: 正在重启等待复检，禁止新的写入或压测')
  }
 }
}
const fail=(reason:string):never=>{throw Error(reason)}
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[null,Object.prototype].includes(Object.getPrototypeOf(v))
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical)
 if(plain(v))return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
 if(v===null||typeof v==='boolean'||typeof v==='string'||typeof v==='number'&&Number.isFinite(v))return v
 return fail('invalid_benchmark_contract')
}
function hash(v:unknown){return createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex')}
const id=(s:unknown)=>typeof s==='string'&&s.length<=250&&/^[a-zA-Z0-9_.:@/+-]+$/u.test(s)
const positive=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
function savedArgs(frozen:FrozenBenchmarkPreflight,params:unknown){
 if(!plain(params)||!plain(params.args)||hash(params.intent)!==hash(frozen.intent))return fail('benchmark_contract_mismatch')
 const a=params.args
 const allowed=new Set(['benchmark','device','mode','protocol','timeout','iterations','group_size','percent','trace','dcu','nodes','fanout','numa','alg','ibperf_hcas','ibperf_runtime'])
 if(Object.keys(a).some(k=>!allowed.has(k))||typeof a.benchmark!=='string'||!/^[A-Za-z0-9][\w:-]{0,95}$/u.test(a.benchmark)
 ||a.protocol!==undefined&&!['ssh','tree'].includes(String(a.protocol))||a.mode!==undefined&&!['single','mp','separate','osu'].includes(String(a.mode))
 ||['iterations','group_size','ibperf_runtime'].some(k=>a[k]!==undefined&&!positive(a[k]))
 ||a.timeout!==undefined&&!(positive(a.timeout)||typeof a.timeout==='string'&&/^\d{1,8}(ms|s|m|h)$/u.test(a.timeout))
 ||a.trace!==undefined&&typeof a.trace!=='boolean'||a.numa!==undefined&&!(typeof a.numa==='string'&&/^\d+([-]\d+)?(,\d+([-]\d+)?)*$/u.test(a.numa))
 ||a.alg!==undefined&&!id(a.alg)||a.ibperf_hcas!==undefined&&!(Array.isArray(a.ibperf_hcas)&&a.ibperf_hcas.length>0&&a.ibperf_hcas.every(id)))return fail('unsupported_benchmark_parameters')
 return validateBenchmarkTargetArguments(frozen,a)
}
function find(d:Db,taskId:string,opId:string):Record<string,SQLOutputValue>{
 const r=d.prepare(`SELECT o.*,b.provider_revision AS catalog_digest,b.input_digest,w.wait_id,w.version AS wait_version,w.deadline_at,w.closed_at FROM ops_operations o
 LEFT JOIN ops_operation_bindings b USING(operation_id) LEFT JOIN ops_waits w ON w.wait_id='bench-wait:'||o.operation_id AND w.operation_id=o.operation_id
 WHERE o.task_id=? AND o.operation_id=? AND o.kind='benchmark_run'`).get(taskId,opId)
 if(!r)return fail('benchmark_operation_not_found')
 return r
}
type Row=ReturnType<typeof find>
const project=(r:Row)=>({operationId:String(r.operation_id),taskId:String(r.task_id),stepId:r.step_id===null?null:String(r.step_id),generation:Number(r.generation),
 providerId:String(r.provider_id),requestKey:String(r.request_key),remoteJobId:r.remote_job_id===null?null:String(r.remote_job_id),
 state:String(r.effect_state),reason:r.last_poll_error===null?null:String(r.last_poll_error),waitClosed:r.closed_at!=null,lastPollAt:r.last_poll_at===null?null:Number(r.last_poll_at)})
export type OperationView=ReturnType<typeof project>
export function operationSnapshot(store:Store,taskId:string,operationId:string){return store.readTx(d=>project(find(d,taskId,operationId)))}
/** Internal trusted Track A only. No raw command or evidence mutator is exported to RPC. */
export class OperationEngine{
 #flight=new Map<string,Promise<OperationView>>()
 #closed=false
 constructor(readonly store:Store,readonly pool:Provider,readonly capacity:()=>BenchmarkAdapterCapacity,readonly now=Date.now){}
 snapshot(taskId:string,operationId:string){return operationSnapshot(this.store,taskId,operationId)}
 listActive():Record<string,SQLOutputValue>[]{return this.store.readTx(d=>d.prepare("SELECT operation_id,task_id,generation,effect_state FROM ops_operations WHERE kind='benchmark_run' AND effect_state IN ('prepared','dispatched','unknown') ORDER BY created_at,operation_id").all())}
 async close(){this.#closed=true;await Promise.allSettled([...this.#flight.values()])}
 async dispatch(q:DispatchRequest):Promise<OperationView>{
  if(this.#closed)throw Error('benchmark_engine_closed')
  if(!q||![q.taskId,q.stepId,q.requestKey].every(id)||![q.generation,q.taskRevision,q.controlRevision,q.runRevision,q.stepRevision].every(positive))throw Error('invalid_benchmark_request')
  q=structuredClone(q) // Caller cannot mutate generation, scope or IDs during a peer handshake.
  const cap=this.capacity(), provider=this.pool.providerId, digest=this.pool.catalogDigest
  if(!digest||!provider||provider!==cap.providerId)throw Error('benchmark_adapter_unavailable')
  const signature=hash(q)
  const claim=this.store.writeTx(d=>{
   const old=d.prepare('SELECT o.operation_id,o.task_id,o.step_id,b.input_digest FROM ops_operations o LEFT JOIN ops_operation_bindings b USING(operation_id) WHERE o.provider_id=? AND o.request_key=?').get(provider,q.requestKey)
   if(old){if(old.task_id!==q.taskId||old.step_id!==q.stepId||old.input_digest!==signature)throw Error('benchmark_original_key_conflict')
    return {fresh:false as const,opId:String(old.operation_id)}}
   if(this.pool.requiresActionPermit)throw Error('needs_action_adoption')
   const t=d.prepare("SELECT * FROM tasks WHERE id=? AND task_kind='benchmark'").get(q.taskId)
   const s=d.prepare('SELECT s.*,r.target_ref,r.task_id,r.revision AS run_revision,r.dispatch_paused FROM benchmark_steps s JOIN benchmark_runs r USING(run_id) WHERE s.step_id=? AND r.task_id=?').get(q.stepId,q.taskId)
   const runtime=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
   if(runtime.recovery_generation!==q.generation||runtime.recovery_quarantine!==0)throw Error('benchmark_recovery_fence')
   if(!t||t.revision!==q.taskRevision||t.control_revision!==q.controlRevision||t.status!=='active'||t.control_intent!=='run')throw Error('benchmark_task_not_dispatchable')
   if(d.prepare("SELECT 1 FROM ops_operations WHERE kind='benchmark_run' AND task_id=? AND step_id=? LIMIT 1").get(q.taskId,q.stepId))throw Error('benchmark_step_not_dispatchable')
   if(!s||s.status!=='queued'||s.dispatch_paused!==0||s.operation_id!==null||s.revision!==q.stepRevision||s.run_revision!==q.runRevision)throw Error('benchmark_step_not_dispatchable')
   if(s.target_ref!==q.frozen.intent.targetRef||s.parser_version!==q.frozen.intent.parserVersion||q.frozen.intent.verification!=='auto_verifiable')throw Error('benchmark_contract_mismatch')
   const deps:unknown=JSON.parse(String(s.depends_on_json))
   if(!Array.isArray(deps)||deps.some(k=>!id(k)||d.prepare('SELECT status FROM benchmark_steps WHERE run_id=? AND step_id=?').get(s.run_id!,k)?.status!=='completed'))throw Error('benchmark_dependency_unsatisfied')
   const now=this.now();assertQualityDependencies(d,q.taskId,q.stepId,now)
   assertNoHostRebootHoldIn(d,q.frozen.intent.targets.map(t=>t.objectRef))
   const targets=assertFrozenBenchmarkPreflight(d,q.frozen,cap,now)
   const args=savedArgs(q.frozen,JSON.parse(String(s.params_json))),opId=randomUUID()
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES(?,'benchmark_run',?,?,?,?,?,?,'prepared',?,?)`).run(opId,q.taskId,q.stepId,q.generation,provider,q.requestKey,hash(args),now,now)
   d.prepare('INSERT INTO ops_operation_bindings(operation_id,provider_revision,input_digest,target_snapshot_json) VALUES(?,?,?,?)').run(opId,digest,signature,JSON.stringify(q.frozen))
   acquirePhysicalHolds(d,{operationId:opId,generation:q.generation,objectRefs:targets.map(t=>t.objectRef)},now)
   d.prepare("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES(?,?,'benchmark_remote',?,?)").run('bench-wait:'+opId,opId,q.frozen.intent.targetRef,now+24*3600_000)
   enqueueLookup(d,opId,now)
   d.prepare("UPDATE benchmark_steps SET status='dispatched',operation_id=? WHERE step_id=?").run(opId,q.stepId)
   return {fresh:true as const,opId,args}
  })
  if(!claim.fresh)return this.reconcileOperation(q.taskId,claim.opId)
  // Only this in-memory claim, created by the transaction above, possesses the initial send right.
  // A process restart never reconstructs that right even if the row still says 'prepared'.
  return this.#single(claim.opId,async()=>{
   const row=this.store.readTx(d=>find(d,q.taskId,claim.opId))
   let receipt:Receipt
   try{receipt=await this.pool.dispatch(provider,q.requestKey,claim.args,digest,()=>this.store.readTx(d=>{
    const op=find(d,q.taskId,claim.opId)
    const runtime=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
    const t=d.prepare('SELECT status,control_intent,control_revision,revision FROM tasks WHERE id=?').get(q.taskId)
    const s=d.prepare('SELECT s.status,s.operation_id,s.revision,r.dispatch_paused,r.revision AS run_revision FROM benchmark_steps s JOIN benchmark_runs r USING(run_id) WHERE s.step_id=? AND r.task_id=?').get(q.stepId,q.taskId)
    if(this.#closed||op.effect_state!=='prepared'||op.input_digest!==signature||op.generation!==q.generation||op.request_key!==q.requestKey||op.catalog_digest!==digest||
       runtime.recovery_quarantine!==0||runtime.recovery_generation!==q.generation||runtime.topology_revision!==q.frozen.topologyRevision||
       t?.status!=='active'||t.control_intent!=='run'||t.control_revision!==q.controlRevision||t.revision!==q.taskRevision||
       s?.status!=='dispatched'||s.operation_id!==claim.opId||s.revision!==q.stepRevision||s.dispatch_paused!==0||s.run_revision!==q.runRevision)throw Error('benchmark_pre_send_fence')
    // Observe current endpoint/identity/topology/capacity again, discounting only this verified committed hold set.
    assertQualityDependencies(d,q.taskId,q.stepId,this.now())
    assertFrozenBenchmarkPreflight(d,q.frozen,this.capacity(),this.now(),claim.opId)
   }))}
   catch{return this.#record(q.taskId,claim.opId,null,'submit_outcome_unknown',row)}
   // Submission acknowledgements are never exit attestations. Only original-key status can close a Wait.
   return this.#record(q.taskId,claim.opId,{...receipt,exitProven:false},null,row)
  })
 }
 reconcileOperation(taskId:string,operationId:string):Promise<OperationView>{
  if(this.#closed)return Promise.reject(Error('benchmark_engine_closed'))
  const row=this.store.readTx(d=>find(d,taskId,operationId))
  if(row.effect_state==='failed'||row.effect_state==='completed')return Promise.resolve(project(row))
  return this.#single(operationId,async()=>{
   if(!row.catalog_digest||!row.wait_id)return this.#record(taskId,operationId,null,'original_binding_unavailable',row)
   if(this.pool.providerId!==row.provider_id||this.pool.catalogDigest!==row.catalog_digest)return this.#record(taskId,operationId,null,'original_provider_changed',row)
   let receipt:Receipt
   try {receipt=await this.pool.lookup(String(row.provider_id),String(row.request_key),row.remote_job_id===null?undefined:String(row.remote_job_id),String(row.catalog_digest))}
   catch{return this.#record(taskId,operationId,null,'original_lookup_unavailable',row)}
   return this.#record(taskId,operationId,receipt,null,row)
  })
 }
 /** Owner-reviewed recovery is a distinct, fresh original-key query. It never coalesces
  * onto an ordinary/in-flight lookup or reconstructs an initial dispatch right. */
 async settleRestoredOperation(taskId:string,operationId:string,expectedRecoveryGeneration:number):Promise<OperationView>{
  if(this.#closed)throw Error('benchmark_engine_closed')
  if(!id(taskId)||!id(operationId)||!positive(expectedRecoveryGeneration))throw Error('invalid_benchmark_recovery_request')
  if(this.#flight.has(operationId))throw Error('benchmark_recovery_lookup_busy')
  const {row,attemptId}=this.store.writeTx(d=>{
   const row=find(d,taskId,operationId)
   if(!row.catalog_digest||this.pool.providerId!==row.provider_id||this.pool.catalogDigest!==row.catalog_digest)throw Error('original_provider_changed')
   return {row,attemptId:beginRecoveryLookup(d,{operationId,currentGeneration:expectedRecoveryGeneration},this.now())}
  })
  return this.#single(operationId,async()=>{
   const recovery={attemptId,currentGeneration:expectedRecoveryGeneration}
   let receipt:Receipt
   try {receipt=await this.pool.lookup(String(row.provider_id),String(row.request_key),row.remote_job_id===null?undefined:String(row.remote_job_id),String(row.catalog_digest))}
   catch{return this.#record(taskId,operationId,null,'original_lookup_unavailable',row,recovery)}
   return this.#record(taskId,operationId,receipt,null,row,recovery)
  })
 }
 #single(id:string,work:()=>Promise<OperationView>):Promise<OperationView>{
  const old=this.#flight.get(id);if(old)return old
  const next=work().finally(()=>this.#flight.delete(id));this.#flight.set(id,next);return next
 }
 #record(taskId:string,operationId:string,receipt:Receipt|null,error:string|null,original:Row,recovery?:{attemptId:string;currentGeneration:number}):OperationView{
  const now=this.now()
  return this.store.writeTx(d=>{
   const r=find(d,taskId,operationId)
   if(r.effect_state==='completed'||r.effect_state==='failed')return project(r)
   const runtime=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
   const stale=runtime.recovery_generation!==r.generation||runtime.recovery_quarantine!==0||!original.wait_id||
    original.wait_id!==r.wait_id||original.generation!==r.generation||original.wait_version!==r.wait_version||
    original.closed_at!==null||r.closed_at!==null
   let state=receipt?.state??'unknown',remoteJob=r.remote_job_id===null?null:String(r.remote_job_id)
   if(receipt&&(receipt.providerId!==r.provider_id||receipt.requestKey!==r.request_key||receipt.catalogDigest!==r.catalog_digest||
      original?.generation!==r.generation||receipt.jobId!==null&&!id(receipt.jobId)||remoteJob!==null&&receipt.jobId!==remoteJob||
      (!['not_found','unknown'].includes(state)&&!receipt.jobId))){
    error='provider_receipt_identity_mismatch';receipt=null;state='unknown'
   }
   // A known job anchor is append-only. Never replace it with a conflicting one.
   remoteJob=remoteJob??receipt?.jobId??null
   const terminal=state==='completed'||state==='cancelled'||state==='failed'
   const exitEvidence=terminal&&receipt?.exitProven===true&&typeof receipt.remoteExitGeneration==='string'&&/^[a-f0-9]{32}$/u.test(receipt.remoteExitGeneration)
   const reason=error??(state==='not_found'?'original_key_not_found':state==='unknown'?'provider_outcome_unknown':terminal&&!exitEvidence?'remote_exit_unproven':null)
   const members=d.prepare('SELECT hold_id,object_ref FROM ops_hold_members WHERE operation_id=?').all(operationId)
   const route=routeRemoteOperationReceipt({operationId,holdIds:members.map(x=>String(x.hold_id)),targetRefs:members.map(x=>String(x.object_ref)),
    state:exitEvidence?state==='completed'?'succeeded':'failed':/timeout/i.test(error??'')?'timeout':/lost/i.test(error??'')?'lost':'unknown'})
   const receiptId=randomUUID()
   d.prepare(`INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_generation,remote_execution_state,remote_exit_verified,outcome,received_at,recovery_attempt_id)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(receiptId,operationId,r.provider_id!,r.request_key!,r.generation!,remoteJob,exitEvidence?receipt!.remoteExitGeneration!:null,exitEvidence?'EXITED':null,exitEvidence?1:0,state,now,recovery?.attemptId??null)
   if(recovery){
    // The adoption helper independently checks the claim current generation, release review,
    // Wait version, exact frozen old hold set and fresh sealed receipt inside this transaction.
    if(confirmRecoveryLookup(d,{operationId,attemptId:recovery.attemptId,receiptId,currentGeneration:recovery.currentGeneration},now)){
     settleLookup(d,operationId,now)
     d.prepare("UPDATE benchmark_steps SET status=? WHERE operation_id=? AND status IN ('dispatched','running')").run(state==='completed'?'completed':'failed',operationId)
     return project(find(d,taskId,operationId))
    }
    return project(r)
   }
   // After restore, a late message is historical evidence only. Never close even an old wait from a previous generation.
   if(stale)return project(r)
   const overdue=Number(r.deadline_at??0)<=now
   const status=exitEvidence?(state==='completed'?'completed':'failed'):reason?'unknown':'dispatched'
   d.prepare('UPDATE ops_operations SET effect_state=?,remote_job_id=?,last_poll_error=?,last_poll_at=?,updated_at=? WHERE operation_id=?')
    .run(status,remoteJob,reason,now,now,operationId)
   if(route.autoReleaseHold&&exitEvidence&&remoteJob){
    releasePhysicalHolds(d,{operationId,generation:Number(r.generation),providerId:String(r.provider_id),requestKey:String(r.request_key),remoteJobId:remoteJob,outcome:state as 'completed'|'cancelled'|'failed',receiptId},now)
    d.prepare("UPDATE ops_waits SET closed_at=?,close_reason=?,version=version+1 WHERE wait_id=? AND version=? AND closed_at IS NULL").run(now,'remote_exit_'+state,original.wait_id!,original.wait_version!)
    settleLookup(d,operationId,now)
    // Step 'completed' is an execution receipt; it is never a metric verdict or eligibility to accept/activate.
    d.prepare('UPDATE benchmark_steps SET status=? WHERE operation_id=? AND status IN (\'dispatched\',\'running\')').run(status,operationId)
   }else{
    if(reason||overdue)d.prepare("UPDATE tasks SET status_reason='reconciliation_required',updated_at=? WHERE id=? AND status='active' AND control_intent='run'").run(now,taskId)
    else if(state==='running')d.prepare("UPDATE benchmark_steps SET status='running' WHERE operation_id=? AND status='dispatched'").run(operationId)
    scheduleNext(d,operationId,now,!!reason,overdue)
   }
   return project(find(d,taskId,operationId))
  })
 }
}
