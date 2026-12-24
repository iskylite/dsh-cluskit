import {displaySessionIn,assertLogicalSourceIn,assertAssistantDisplayIn,assistantObjectScopeSql,sameAssistantIn,stampAssistantObjectIn} from './assistant-identity.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {OpsDatabase,Row,Sql} from './db.ts'
import {assertRuntimeOwner,type RuntimeOwner} from './runtime-owner.ts'
import {AssistantInbox,beginAssistantRouteIn} from './assistant-inbox.ts'
import {RouterContext} from './router-context.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export interface RouterEpochRef {epochId:string;executionSessionId:string;sourceSessionId:string;laneKey:string;generation:number;policyRevision:number;modelRef:string;ownerEpoch:string;fence:number}
export interface RouterBatchRef extends RouterEpochRef {batchId:string;attemptId:string;requestKey:string;messageId:string;content:string}
export interface RouterCheckpoint {checkpointId:string;body:string;sha256:string;messageId:string}
export interface RouterControlScope {sessionId:string;kind:'retry'|'resolve_unknown';batchId?:string;attemptId?:string}
export interface RouterControlPreview extends RouterControlScope {
 items?:{inputId:string;text:string;version:string;blocked:boolean}[];nextCursor?:string;
 previewDigest:string;expectedGeneration:number;expectedBindingRevision:number;expectedPolicyRevision:number;inputIds:string[]}
export interface RouterControlCommand extends RouterControlPreview {requestKey:string;note?:string}
export interface RouterControlReceipt {requestKey:string;kind:RouterControlScope['kind'];state:'queued'|'settled';outcome?:'completed'|'rejected';result?:unknown;error?:string;duplicate:boolean}
const commandKind='cognition_command_v1'
const commandKey=(key:string)=>'router-command:'+key
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const text=(s:unknown,max=1024):string=>{if(typeof s!=='string'||!s.trim()||Buffer.byteLength(s)>max||s.includes('\0'))throw Error('invalid_router_input');return s}
const epochRef=(r:Row):RouterEpochRef=>({epochId:String(r.epoch_id),executionSessionId:String(r.execution_session_id),sourceSessionId:String(r.source_session_id),laneKey:String(r.lane_key??''),generation:Number(r.generation),policyRevision:Number(r.policy_revision),modelRef:String(r.model_ref),ownerEpoch:String(r.owner_epoch),fence:Number(r.fence)})
const batchRef=(ref:RouterEpochRef,r:Row):RouterBatchRef=>({...ref,batchId:String(r.batch_id),attemptId:String(r.attempt_id),requestKey:String(r.request_key),messageId:String(r.message_id),content:String(r.content)})
const state=(d:Sql)=>d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
function unwrapFrozenBatch(raw:unknown):unknown{
 let cur=raw
 for(let i=0;i<16&&cur&&typeof cur==='object'&&'frozenBatch' in cur;i++){
  const next=(cur as {frozenBatch?:unknown}).frozenBatch
  if(!next||typeof next!=='object')break
  cur=next
 }
 return cur
}
function assertSource(d:Sql,sid:string){assertLogicalSourceIn(d,sid)}
function assertPolicy(d:Sql,ref:Pick<RouterEpochRef,'policyRevision'|'modelRef'>){
 const p=d.prepare("SELECT * FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0").get()??d.prepare('SELECT * FROM model_routing_policies WHERE is_active_assistant=1').get()
 if(!p||p.revision!==ref.policyRevision||(p.mode==='single_model'?p.worker_model_ref:p.router_model_ref)!==ref.modelRef)throw Error('model_policy_revision_conflict')
}
const joinedBatch=`SELECT eb.*,b.attempt_id,b.request_key,b.session_id,b.state AS route_state,b.policy_revision,b.generation,b.manifest_json FROM router_epoch_batches eb JOIN assistant_route_batches b ON b.batch_id=eb.batch_id`
const bounds=Object.freeze({inputBytes:65536,summaryBytes:8192,maxSteps:8,maxBatches:8,maxCalls:8})

/** Cognition ownership and durable routing state are independent of the
 * personal display Session. No model-generated text grants execution rights. */
export class RouterState {
 private readonly db:Store
 private readonly owner:RuntimeOwner|undefined
 private readonly now:()=>number
 private readonly validateSnapshotIn:((d:Sql,scope:{sessionId:string;epochId:string;batchId:string},snapshotId:string)=>unknown)|undefined
 constructor(db:Store,owner?:RuntimeOwner,now=Date.now,
  validateSnapshotIn?:(d:Sql,scope:{sessionId:string;epochId:string;batchId:string},snapshotId:string)=>unknown){
  this.db=db;this.owner=owner;this.now=now;this.validateSnapshotIn=validateSnapshotIn??((d,scope,id)=>new RouterContext(db,now).validateIn(d,scope,id))
 }
 private controlSnapshotIn(d:Sql,q:RouterControlScope&{inputIds?:readonly string[]},listing=false){
  const binding=assertAssistantDisplayIn(d,q.sessionId),runtime=state(d)
  if(runtime.recovery_quarantine!==0)throw Error('recovery_quarantine')
  if(!['retry','resolve_unknown'].includes(q.kind))throw Error('invalid_router_command')
  const policy=d.prepare("SELECT revision FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0").get()??d.prepare('SELECT revision FROM model_routing_policies WHERE is_active_assistant=1').get()
  const selected=q.inputIds??[]
  if(!Array.isArray(selected)||selected.length>16||new Set(selected).size!==selected.length)throw Error('invalid_router_command')
  selected.forEach(id=>text(id,256))
  const targets=q.kind==='retry'?d.prepare(`SELECT f.input_id,f.batch_id,b.attempt_id,f.code,f.created_at FROM router_deferred_inputs f
   JOIN assistant_inputs i ON i.input_id=f.input_id JOIN assistant_route_batches b ON b.batch_id=f.batch_id
   WHERE ${assistantObjectScopeSql('input','i.input_id')} AND f.released_at IS NULL AND i.state='pending_route'
    AND f.input_id IN (SELECT value FROM json_each(?)) ORDER BY f.created_at,f.input_id`).all(q.sessionId,JSON.stringify(selected)):
   d.prepare(`SELECT bi.input_id,b.batch_id,b.attempt_id FROM assistant_route_batches b JOIN assistant_route_batch_inputs bi USING(batch_id)
    WHERE b.batch_id=? AND b.attempt_id=? AND ${assistantObjectScopeSql('input','bi.input_id')} ORDER BY bi.ordinal LIMIT 17`).all(text(q.batchId,256),text(q.attemptId,256),q.sessionId)
  if(q.kind==='retry'&&targets.length!==selected.length)throw Error('router_command_preview_stale')
  if(targets.length>16)throw Error('router_command_scope_budget')
  if(q.kind==='resolve_unknown'){
   const b=d.prepare(joinedBatch+' WHERE eb.batch_id=? AND b.attempt_id=?').get(q.batchId!,q.attemptId!)
   if(!targets.length||!b||b.state!=='unknown'||!['prepared','result_stored'].includes(String(b.route_state))||b.route_state==='result_stored'&&d.prepare('SELECT error FROM assistant_route_batches WHERE batch_id=?').get(q.batchId!)?.error!=='router_dispatch_reconciled')throw Error('router_attempt_not_unknown')
  }
  const inputs=targets.map(r=>({inputId:String(r.input_id),batchId:String(r.batch_id),attemptId:String(r.attempt_id),
   ...q.kind==='retry'?{code:String(r.code),createdAt:Number(r.created_at)}:{}}))
  const tasks:(Row&{inputId:string})[]=inputs.flatMap(i=>d.prepare(`SELECT t.id,t.revision,t.control_revision,t.current_contract_revision,t.control_intent,t.status,o.state,o.release_reason
   FROM assistant_input_ownership o JOIN tasks t ON t.id=o.task_id WHERE o.input_id=? ORDER BY t.id LIMIT 17`).all(i.inputId).map(t=>({...t,inputId:i.inputId})))
  if(!listing&&tasks.some(t=>t.control_intent!=='run'))throw Error('router_command_task_paused')
  // A reference binds task versions but grants no ownership. A paused task
  // can still be queried, while an old preview cannot cross the pause.
  const refs=d.prepare(`SELECT t.id,t.revision,t.control_revision,t.current_contract_revision,t.control_intent,t.status
   FROM assistant_inputs i JOIN assistant_triggers a ON a.trigger_id=i.trigger_id
   JOIN tasks t ON t.id=json_extract(a.payload_json,'$.referenceTaskId')
   WHERE i.input_id=? AND ${assistantObjectScopeSql('task','t.id')}`)
  for(const {inputId} of inputs){
   const ref=refs.get(inputId,q.sessionId)
   if(ref)tasks.push({...ref,inputId,reference:1})
  }
  if(tasks.length>128)throw Error('router_command_scope_budget')
  const scope={sessionId:q.sessionId,kind:q.kind,...q.kind==='resolve_unknown'?{batchId:q.batchId!,attemptId:q.attemptId!}:{}}
  return {...scope,assistantId:binding.assistantId,expectedBindingRevision:binding.revision,expectedGeneration:Number(runtime.recovery_generation),expectedPolicyRevision:Number(policy?.revision??0),inputs,tasks}
 }
 controlPreview(q:RouterControlScope&{after?:string;inputIds?:string[]}):RouterControlPreview{
  return this.db.readTx(d=>{
   assertAssistantDisplayIn(d,q.sessionId)
   const listing=q.kind==='retry'&&q.inputIds===undefined
   if(!listing&&q.after!==undefined||q.kind!=='retry'&&q.inputIds!==undefined)throw Error('invalid_router_command')
   let inputIds=q.inputIds,nextCursor:string|undefined
   if(listing){
    const cursor=q.after===undefined?undefined:d.prepare(`SELECT f.created_at FROM router_deferred_inputs f
     WHERE f.input_id=? AND ${assistantObjectScopeSql('input','f.input_id')} AND f.released_at IS NULL`).get(text(q.after,256),q.sessionId)
    if(q.after!==undefined&&!cursor)throw Error('router_command_preview_stale')
    const rows=d.prepare(`SELECT f.input_id FROM router_deferred_inputs f JOIN assistant_inputs i ON i.input_id=f.input_id
     WHERE ${assistantObjectScopeSql('input','i.input_id')} AND f.released_at IS NULL AND i.state='pending_route'
     AND (? IS NULL OR (f.created_at,f.input_id)>(?,?)) ORDER BY f.created_at,f.input_id LIMIT 17`)
     .all(q.sessionId,q.after??null,cursor?.created_at??0,q.after??'')
    inputIds=rows.slice(0,16).map(r=>String(r.input_id))
    if(rows.length>16)nextCursor=inputIds.at(-1)
   }
   const snapshot=this.controlSnapshotIn(d,{...q,...inputIds?{inputIds}:{}},listing)
   const preview={sessionId:q.sessionId,kind:q.kind,previewDigest:hash(JSON.stringify(snapshot)),expectedGeneration:snapshot.expectedGeneration,
    expectedBindingRevision:snapshot.expectedBindingRevision,expectedPolicyRevision:snapshot.expectedPolicyRevision,inputIds:snapshot.inputs.map(i=>i.inputId)}
   if(q.kind==='resolve_unknown')return {...preview,batchId:q.batchId!,attemptId:q.attemptId!}
   // Preview text is display-only. Persist only the original identities and fences.
   const excerpt=d.prepare(`SELECT substr(coalesce(i.fragment_content,json_extract(t.payload_json,'$.content')),1,160) AS body
    FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id WHERE i.input_id=?`)
   const items=snapshot.inputs.map(input=>{
    const tasks=snapshot.tasks.filter(t=>t.inputId===input.inputId)
    return {inputId:input.inputId,text:String(excerpt.get(input.inputId)!.body),version:hash(JSON.stringify([input,tasks,snapshot.expectedGeneration,snapshot.expectedBindingRevision,snapshot.expectedPolicyRevision])),blocked:tasks.some(t=>!t.reference&&t.control_intent!=='run')}
   })
   return {...preview,items,...nextCursor?{nextCursor}:{}}
  })
 }
 private commandReceipt(row:Row,duplicate:boolean):RouterControlReceipt{
  const saved=JSON.parse(String(row.result_json)) as {request:RouterControlCommand;state:'queued'|'settled';outcome?:'completed'|'rejected';result?:unknown;error?:string}
  return {requestKey:saved.request.requestKey,kind:saved.request.kind,state:saved.state,...saved.outcome?{outcome:saved.outcome}:{},...saved.result===undefined?{}:{result:saved.result},...saved.error?{error:saved.error}:{},duplicate}
 }
 controlReceipt(q:{sessionId:string;requestKey:string}){
  return this.db.readTx(d=>{assertAssistantDisplayIn(d,q.sessionId);const row=d.prepare('SELECT * FROM router_owner_actions WHERE request_key=? AND kind=?').get(commandKey(text(q.requestKey,180)),commandKind)
   if(!row||!sameAssistantIn(d,String(row.source_session_id),q.sessionId))throw Error('router_command_not_found');return this.commandReceipt(row,true)})
 }
 submitControl(q:RouterControlCommand):RouterControlReceipt{
  text(q.requestKey,180)
  if(!Array.isArray(q.inputIds)||q.inputIds.length>16||q.inputIds.some(id=>typeof id!=='string')||new Set(q.inputIds).size!==q.inputIds.length)throw Error('invalid_router_command')
  const request:RouterControlCommand={sessionId:q.sessionId,kind:q.kind,requestKey:q.requestKey,previewDigest:q.previewDigest,expectedGeneration:q.expectedGeneration,expectedBindingRevision:q.expectedBindingRevision,expectedPolicyRevision:q.expectedPolicyRevision,inputIds:[...q.inputIds],...q.kind==='resolve_unknown'?{batchId:text(q.batchId,256),attemptId:text(q.attemptId,256),note:text(q.note,1000)}:{}}
  if(!/^[a-f0-9]{64}$/u.test(q.previewDigest)||![q.expectedGeneration,q.expectedBindingRevision].every(n=>Number.isSafeInteger(n)&&n>0)||!Number.isSafeInteger(q.expectedPolicyRevision)||q.expectedPolicyRevision<0)throw Error('invalid_router_command')
  const digest=hash(JSON.stringify(request)),key=commandKey(request.requestKey)
  return this.db.writeTx(d=>{
   const old=d.prepare('SELECT * FROM router_owner_actions WHERE request_key=?').get(key)
   if(old){assertLogicalSourceIn(d,q.sessionId);if(old.kind!==commandKind||old.source_session_id!==q.sessionId||old.params_digest!==digest)throw Error('request_key_conflict');return this.commandReceipt(old,true)}
   const snapshot=this.controlSnapshotIn(d,request)
   if(hash(JSON.stringify(snapshot))!==request.previewDigest||snapshot.expectedGeneration!==request.expectedGeneration||snapshot.expectedBindingRevision!==request.expectedBindingRevision||snapshot.expectedPolicyRevision!==request.expectedPolicyRevision||JSON.stringify(snapshot.inputs.map(i=>i.inputId))!==JSON.stringify(request.inputIds))throw Error('router_command_preview_stale')
   if(Number(d.prepare("SELECT count(*) n FROM router_owner_actions WHERE kind=? AND json_extract(result_json,'$.state')='queued'").get(commandKind)!.n)>=32)throw Error('router_command_queue_full')
   d.prepare('INSERT INTO router_owner_actions VALUES(?,?,?,?,?,?)').run(key,request.sessionId,commandKind,digest,JSON.stringify({state:'queued',request,snapshot}),this.now())
   return this.commandReceipt(d.prepare('SELECT * FROM router_owner_actions WHERE request_key=?').get(key)!,false)
  })
 }
 /** Only the kernel owner consumes persisted human commands. No model output enters this path. */
 consumeControls(){
  assertRuntimeOwner(this.owner)
  const queued=this.db.readTx(d=>d.prepare("SELECT request_key FROM router_owner_actions WHERE kind=? AND json_extract(result_json,'$.state')='queued' ORDER BY created_at,request_key LIMIT 16").all(commandKind))
  for(const item of queued){
   try{this.db.writeTx(d=>{
    const row=d.prepare("SELECT * FROM router_owner_actions WHERE request_key=? AND kind=? AND json_extract(result_json,'$.state')='queued'").get(item.request_key!,commandKind)
    if(!row)return
    const saved=JSON.parse(String(row.result_json)) as {request:RouterControlCommand;snapshot:ReturnType<RouterState['controlSnapshotIn']>},q=saved.request
    if(hash(JSON.stringify(q))!==row.params_digest)throw Error('router_command_corrupt')
    const original=q.kind==='resolve_unknown'?{sessionId:q.sessionId,batchId:q.batchId!,attemptId:q.attemptId!,requestKey:q.requestKey,note:q.note!}:undefined
    const old=original?d.prepare("SELECT * FROM router_owner_actions WHERE request_key=? AND kind='abandon_unknown'").get(q.requestKey):undefined
    const originalMatches=old&&old.params_digest===hash(JSON.stringify(original))&&old.source_session_id===q.sessionId
    let result:unknown
    if(originalMatches&&JSON.parse(String(old.result_json)).state==='reconciled')result=JSON.parse(String(old.result_json))
    else{
     const snapshot=this.controlSnapshotIn(d,q)
     const sameFence=snapshot.expectedGeneration===q.expectedGeneration&&snapshot.expectedBindingRevision===q.expectedBindingRevision&&snapshot.expectedPolicyRevision===q.expectedPolicyRevision&&JSON.stringify(snapshot.tasks)===JSON.stringify(saved.snapshot.tasks)
     if(!sameFence||!originalMatches&&hash(JSON.stringify(snapshot))!==q.previewDigest)throw Error('router_command_preview_stale')
     if(original){const scoped:Store={readTx:fn=>fn(d),writeTx:fn=>fn(d)};result=new RouterState(scoped,this.owner,this.now).abandonUnknown(original)}
     else{
      for(const inputId of q.inputIds)d.prepare('UPDATE router_deferred_inputs SET released_at=? WHERE input_id=? AND released_at IS NULL').run(this.now(),inputId)
      result={state:'released',inputIds:q.inputIds}
     }
    }
    // Exact effect, original receipt and command settlement commit atomically.
    d.prepare('UPDATE router_owner_actions SET result_json=? WHERE request_key=? AND kind=?').run(JSON.stringify({...saved,state:'settled',outcome:'completed',result}),row.request_key!,commandKind)
   })}catch(e){
    const error=e instanceof Error&&/^[a-z_]{2,96}$/u.test(e.message)?e.message:'router_command_failed'
    this.db.writeTx(d=>{const row=d.prepare("SELECT result_json FROM router_owner_actions WHERE request_key=? AND kind=? AND json_extract(result_json,'$.state')='queued'").get(item.request_key!,commandKind)
     if(row)d.prepare('UPDATE router_owner_actions SET result_json=? WHERE request_key=? AND kind=?').run(JSON.stringify({...JSON.parse(String(row.result_json)),state:'settled',outcome:'rejected',error}),item.request_key!,commandKind)})
   }
  }
  return {processed:queued.length}
 }
 limits(){return bounds}
 identity(executionSessionId:string){return this.db.readTx(d=>{const r=d.prepare('SELECT * FROM router_epochs WHERE execution_session_id=?').get(executionSessionId);return r?epochRef(r):undefined})}
 assertCurrentIn(d:Sql,ref:RouterEpochRef,batchId?:string){
  assertRuntimeOwner(this.owner);assertSource(d,ref.sourceSessionId)
  const row=d.prepare('SELECT * FROM router_epochs WHERE epoch_id=?').get(ref.epochId),s=state(d)
  if(!row||Object.entries(epochRef(row)).some(([k,v])=>v!==ref[k as keyof RouterEpochRef])||row.state!=='active'||row.owner_epoch!==this.owner!.epoch||s.recovery_quarantine!==0||row.generation!==s.recovery_generation)throw Error('stale_router_epoch')
  assertPolicy(d,ref)
  if(batchId){
   const b=d.prepare(joinedBatch+' WHERE eb.epoch_id=? AND eb.batch_id=?').get(ref.epochId,batchId)
   if(!b||!sameAssistantIn(d,String(b.session_id),ref.sourceSessionId)||b.policy_revision!==ref.policyRevision||b.generation!==ref.generation||!['pending','delivered','included'].includes(String(b.state))||b.route_state!=='prepared')throw Error('stale_router_batch')
   if(d.prepare('SELECT 1 FROM router_indeterminate_batches WHERE batch_id=? AND resolved_at IS NULL').get(batchId))throw Error('router_batch_indeterminate')
   for(const s of d.prepare('SELECT snapshot_id FROM router_query_snapshots WHERE epoch_id=? AND batch_id=?').all(ref.epochId,batchId)){
    if(!this.validateSnapshotIn)throw Error('router_query_validation_unavailable')
    try{this.validateSnapshotIn(d,{sessionId:ref.sourceSessionId,epochId:ref.epochId,batchId},String(s.snapshot_id))}
    catch(error){
     // A read-only snapshot drifting with the local ledger no longer kills the
     // whole proposal. AssistantInbox re-pulls that exact query once at commit;
     // scope, generation and forged-reference errors still fail closed here.
     if(!(error instanceof Error)||error.message!=='router_reference_drift')throw error
    }
   }
  }
 }
 assertCurrent(ref:RouterEpochRef,batchId?:string){this.db.readTx(d=>this.assertCurrentIn(d,ref,batchId))}
 assertEpoch(ref:RouterEpochRef){this.assertCurrent(ref)}
 private createIn(d:Sql,q:{sourceSessionId:string;modelRef:string;policyRevision:number;laneKey?:string}):RouterEpochRef{
  assertRuntimeOwner(this.owner);assertSource(d,q.sourceSessionId);assertPolicy(d,q)
  if(state(d).recovery_quarantine!==0)throw Error('recovery_quarantine')
  text(q.modelRef,900)
  const laneKey=q.laneKey??''
  if(laneKey.length>256||/[\u0000-\u001f\u007f]/u.test(laneKey))throw Error('invalid_router_input')
  const id=randomUUID(),sid='cluskit-router-'+randomUUID(),fence=Number(d.prepare('SELECT coalesce(max(fence),0)+1 AS n FROM router_epochs WHERE source_session_id=?').get(q.sourceSessionId)!.n)
  d.prepare("INSERT INTO router_epochs(epoch_id,source_session_id,execution_session_id,owner_epoch,fence,generation,policy_revision,model_ref,state,created_at,lane_key) VALUES(?,?,?,?,?,?,?,?,'active',?,?)").run(id,q.sourceSessionId,sid,this.owner!.epoch,fence,state(d).recovery_generation!,q.policyRevision,q.modelRef,this.now(),laneKey)
  stampAssistantObjectIn(d,'router',id,assertLogicalSourceIn(d,q.sourceSessionId).assistantId)
  return epochRef(d.prepare('SELECT * FROM router_epochs WHERE epoch_id=?').get(id)!)
 }
 ensureEpoch(q:{sourceSessionId:string;modelRef:string;policyRevision:number;laneKey?:string}){
  const laneKey=q.laneKey??''
  return this.db.writeTx(d=>{
   assertRuntimeOwner(this.owner);assertSource(d,q.sourceSessionId);assertPolicy(d,q)
   const old=d.prepare("SELECT * FROM router_epochs WHERE "+assistantObjectScopeSql('router','epoch_id')+" AND lane_key=? AND state='active'").get(q.sourceSessionId,laneKey)
   if(old){
    const ref=epochRef(old)
    try{this.assertCurrentIn(d,ref);if(ref.modelRef===q.modelRef&&ref.policyRevision===q.policyRevision)return ref}catch{/* Keep historical identity, never adopt another owner's Agent. */}
    d.prepare("UPDATE router_epoch_batches SET state='unknown' WHERE epoch_id=? AND state IN ('pending','delivered','included')").run(old.epoch_id!)
    d.prepare("UPDATE router_epochs SET state='interrupted',closed_at=? WHERE epoch_id=?").run(this.now(),old.epoch_id!)
   }
   return this.createIn(d,q)
  })
 }
 beginBatch(ref:RouterEpochRef,q:{inputIds:readonly string[];manifest:unknown},activatePolicy?:(tx:Sql,sessionId:string,revision:number,now:number)=>void){
  return this.db.writeTx(d=>{
   this.assertCurrentIn(d,ref)
   if(d.prepare("SELECT 1 FROM router_epoch_batches WHERE epoch_id=? AND state IN ('pending','delivered','included','result_stored')").get(ref.epochId))throw Error('router_batch_active')
   if(activatePolicy){
    // The epoch retains its original source. Resolve only policy authority to the
    // current display of that same assistant, under this transaction's fences.
    activatePolicy(d,displaySessionIn(d,ref.sourceSessionId),ref.policyRevision,this.now())
    this.assertCurrentIn(d,ref)
   }
   const content=JSON.stringify(q.manifest);text(content,60*1024)
   const b=beginAssistantRouteIn(d,{sessionId:ref.sourceSessionId,inputIds:q.inputIds,routeRef:ref.modelRef,policyRevision:ref.policyRevision,manifest:q.manifest},this.now())
   const messageId=randomUUID()
   d.prepare("INSERT INTO router_epoch_batches(epoch_id,batch_id,message_id,content,content_hash,state,created_at) VALUES(?,?,?,?,?,'pending',?)").run(ref.epochId,b.batchId,messageId,content,hash(content),this.now())
   return {...ref,...b,messageId,content}
  })
 }
 context(ref:RouterEpochRef){return this.db.readTx(d=>{
  this.assertCurrentIn(d,ref)
  const rows=d.prepare(joinedBatch+' WHERE eb.epoch_id=? ORDER BY eb.rowid').all(ref.epochId)
  const batches=rows.map(r=>({batchId:String(r.batch_id),attemptId:String(r.attempt_id),requestKey:String(r.request_key),state:String(r.state),messageId:String(r.message_id),content:String(r.content),sha256:String(r.content_hash),sessionSeq:r.session_seq===null?undefined:Number(r.session_seq),turn:r.turn===null?undefined:Number(r.turn)}))
  const current=batches.find(b=>['pending','delivered','included'].includes(b.state))
  const carriers=d.prepare('SELECT * FROM router_carriers WHERE epoch_id=? ORDER BY rowid').all(ref.epochId).map(r=>{const source=JSON.parse(String(r.source_json)) as {kind:string};return {messageId:String(r.message_id),content:String(r.content),sha256:String(r.content_hash),sourceKind:source.kind,source}})
  for(const r of d.prepare('SELECT * FROM router_snapshot_carriers WHERE epoch_id=? ORDER BY rowid').all(ref.epochId))carriers.push({messageId:String(r.message_id),content:String(r.content),sha256:String(r.content_hash),sourceKind:'user',source:{kind:'user'}})
  const snapshotRefs=current?d.prepare('SELECT snapshot_id FROM router_query_snapshots WHERE epoch_id=? AND batch_id=? ORDER BY rowid').all(ref.epochId,current.batchId).map(r=>String(r.snapshot_id)):[]
  return {modelRef:ref.modelRef,currentBatchId:current?.batchId??null,batches,carriers,snapshotRefs}
 })}
 attachOverview(ref:RouterBatchRef){
  this.assertCurrent(ref,ref.batchId)
  const snapshot=new RouterContext(this.db,this.now).overview({sessionId:ref.sourceSessionId,epochId:ref.epochId,batchId:ref.batchId},{requestKey:'overview:'+ref.epochId})
  return this.db.writeTx(d=>{
   this.assertCurrentIn(d,ref,ref.batchId)
   const existing=d.prepare('SELECT * FROM router_snapshot_carriers WHERE epoch_id=? AND batch_id=? AND snapshot_id=?').get(ref.epochId,ref.batchId,snapshot.snapshotId)
   if(existing)return {snapshotId:snapshot.snapshotId,messageId:String(existing.message_id),content:String(existing.content)}
   const content=JSON.stringify(snapshot);if(Buffer.byteLength(content)>bounds.summaryBytes)throw Error('router_context_response_budget')
   const messageId=randomUUID()
   d.prepare('INSERT INTO router_snapshot_carriers VALUES(?,?,?,?,?,?)').run(ref.epochId,ref.batchId,snapshot.snapshotId,messageId,content,hash(content))
   return {snapshotId:snapshot.snapshotId,messageId,content}
  })
 }
 markDelivered(ref:RouterBatchRef,seq:number){if(!Number.isSafeInteger(seq)||seq<0)throw Error('invalid_router_delivery');this.db.writeTx(d=>{this.assertCurrentIn(d,ref,ref.batchId);d.prepare("UPDATE router_epoch_batches SET state='delivered',session_seq=? WHERE epoch_id=? AND batch_id=? AND state='pending'").run(seq,ref.epochId,ref.batchId)})}
 markIncluded(ref:RouterBatchRef,turn:number){if(!Number.isSafeInteger(turn)||turn<1)throw Error('invalid_router_delivery');this.db.writeTx(d=>{this.assertCurrentIn(d,ref,ref.batchId);const b=d.prepare('SELECT state FROM router_epoch_batches WHERE epoch_id=? AND batch_id=?').get(ref.epochId,ref.batchId);if(b?.state==='pending')throw Error('router_delivery_not_persisted');d.prepare("UPDATE router_epoch_batches SET state='included',turn=? WHERE epoch_id=? AND batch_id=? AND state IN ('delivered','included')").run(turn,ref.epochId,ref.batchId)})}
 storeProposal(ref:RouterBatchRef,raw:string,error?:string){
  if(error===undefined){
   try{if(!Array.isArray(JSON.parse(raw)?.decisions))throw Error()}catch{throw Error('invalid_router_proposal')}
  }else if(raw!=='')throw Error('invalid_router_proposal')
  text(error??'ok',2048);if(typeof raw!=='string'||Buffer.byteLength(raw)>128*1024)throw Error('invalid_router_proposal')
  return this.db.writeTx(d=>{
   assertRuntimeOwner(this.owner)
   const epoch=d.prepare('SELECT * FROM router_epochs WHERE epoch_id=?').get(ref.epochId)
   if(!epoch||Object.entries(epochRef(epoch)).some(([k,v])=>v!==ref[k as keyof RouterEpochRef]))throw Error('stale_router_epoch')
   const b=d.prepare(joinedBatch+' WHERE eb.epoch_id=? AND eb.batch_id=?').get(ref.epochId,ref.batchId)
   if(!b||b.attempt_id!==ref.attemptId)throw Error('stale_router_batch')
   const bodyHash=hash(JSON.stringify([raw,error??null])),prior=d.prepare('SELECT * FROM router_proposals WHERE epoch_id=? AND batch_id=?').get(ref.epochId,ref.batchId)
   if(prior){if(prior.body_hash!==bodyHash)throw Error('assistant_result_conflict');return {proposalId:String(prior.proposal_id),stale:prior.stale_reason!==null}}
   let stale:string|null=null
   try{this.assertCurrentIn(d,ref,ref.batchId)}catch{stale='stale_router_proposal'}
   const proposalId=randomUUID()
   if(!error)d.prepare('INSERT INTO router_proposals VALUES(?,?,?,?,?,?,?,?)').run(proposalId,ref.epochId,ref.batchId,raw,error??null,bodyHash,stale,this.now())
   if(stale)return {proposalId,stale:true}
   const existing=d.prepare('SELECT raw_text,error,state FROM assistant_route_batches WHERE batch_id=?').get(ref.batchId)!
   if(existing.state!=='prepared'){if(existing.raw_text!==raw||existing.error!==(error??null))throw Error('assistant_result_conflict');return}
   this.assertCurrentIn(d,ref,ref.batchId)
   d.prepare("UPDATE assistant_route_batches SET state='result_stored',raw_text=?,error=?,result_at=? WHERE batch_id=?").run(raw,error??null,this.now(),ref.batchId)
   d.prepare("UPDATE router_epoch_batches SET state='result_stored' WHERE epoch_id=? AND batch_id=?").run(ref.epochId,ref.batchId)
   return {proposalId,stale:false}
  })
 }
 markApplied(ref:RouterBatchRef){this.db.writeTx(d=>{
  const row=d.prepare('SELECT state FROM assistant_route_batches WHERE batch_id=? AND attempt_id=?').get(ref.batchId,ref.attemptId)
  if(row?.state!=='committed')throw Error('router_proposal_not_applied')
  d.prepare("UPDATE router_epoch_batches SET state='applied' WHERE epoch_id=? AND batch_id=? AND state='result_stored'").run(ref.epochId,ref.batchId)
 })}
 failBatch(ref:RouterBatchRef,q:{code:string;indeterminate:boolean}){
  text(q.code,256)
  if(!q.indeterminate){
   this.storeProposal(ref,'',q.code)
   this.db.writeTx(d=>this.deferIn(d,ref.batchId,ref.sourceSessionId,q.code))
   return {state:'result_stored'}
  }
  return this.db.writeTx(d=>{
   assertRuntimeOwner(this.owner)
   const e=d.prepare('SELECT * FROM router_epochs WHERE epoch_id=?').get(ref.epochId)
   if(!e||Object.entries(epochRef(e)).some(([k,v])=>v!==ref[k as keyof RouterEpochRef])||e.owner_epoch!==this.owner!.epoch)throw Error('stale_router_epoch')
   const b=d.prepare(joinedBatch+' WHERE eb.epoch_id=? AND eb.batch_id=?').get(ref.epochId,ref.batchId)
   if(!b||b.attempt_id!==ref.attemptId||b.route_state!=='prepared')throw Error('stale_router_batch')
   d.prepare('INSERT INTO router_indeterminate_batches(batch_id,code,created_at) VALUES(?,?,?) ON CONFLICT(batch_id) DO NOTHING').run(ref.batchId,q.code,this.now())
   d.prepare("UPDATE router_epoch_batches SET state='unknown' WHERE epoch_id=? AND batch_id=? AND state IN ('pending','delivered','included')").run(ref.epochId,ref.batchId)
   d.prepare("UPDATE router_model_charges SET state='unknown' WHERE batch_id=? AND state='reserved'").run(ref.batchId)
   d.prepare("UPDATE router_epochs SET state='interrupted',closed_at=? WHERE epoch_id=? AND state='active'").run(this.now(),ref.epochId)
   return {state:'unknown'}
  })
 }
 private deferIn(d:Sql,batchId:string,sourceSessionId:string,code:string){
  const members=d.prepare(`WITH RECURSIVE members(input_id) AS (
   SELECT input_id FROM assistant_route_batch_inputs WHERE batch_id=? UNION
   SELECT i.input_id FROM assistant_inputs i JOIN members p ON i.parent_input_id=p.input_id
  ) SELECT i.input_id FROM assistant_inputs i JOIN members m ON m.input_id=i.input_id WHERE i.state='pending_route' AND ${assistantObjectScopeSql('input','i.input_id')}`).all(batchId,sourceSessionId)
  for(const r of members)d.prepare('INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at) VALUES(?,?,?,?,?) ON CONFLICT(input_id) DO UPDATE SET batch_id=excluded.batch_id,code=excluded.code,created_at=excluded.created_at,released_at=NULL').run(r.input_id!,sourceSessionId,batchId,code,this.now())
 }
 deferBatch(ref:RouterBatchRef,code:string){text(code,256);this.db.writeTx(d=>{assertSource(d,ref.sourceSessionId);this.deferIn(d,ref.batchId,ref.sourceSessionId,code)})}
 deferInputIds(q:{sourceSessionId:string;batchId:string;inputIds:readonly string[];code:string}){
  text(q.code,256);assertRuntimeOwner(this.owner)
  if(!q.inputIds.length||q.inputIds.length>16||new Set(q.inputIds).size!==q.inputIds.length)throw Error('invalid_router_input')
  this.db.writeTx(d=>{
   assertSource(d,q.sourceSessionId)
   const b=d.prepare('SELECT session_id FROM assistant_route_batches WHERE batch_id=?').get(q.batchId)
   if(!b||!sameAssistantIn(d,String(b.session_id),q.sourceSessionId))throw Error('stale_router_batch')
   for(const id of q.inputIds)if(!d.prepare('SELECT 1 FROM assistant_route_batch_inputs WHERE batch_id=? AND input_id=?').get(q.batchId,id))throw Error('router_input_not_bound')
   this.deferIn(d,q.batchId,q.sourceSessionId,q.code)
  })
 }
 deferredInputIds(sourceSessionId:string){return this.db.readTx(d=>{assertSource(d,sourceSessionId);return d.prepare("SELECT f.input_id FROM router_deferred_inputs f JOIN assistant_inputs i ON i.input_id=f.input_id WHERE "+assistantObjectScopeSql('input','i.input_id')+" AND f.released_at IS NULL AND i.state='pending_route' ORDER BY f.created_at,f.input_id").all(sourceSessionId).map(r=>String(r.input_id))})}
 clearDeferred(sourceSessionId:string){assertRuntimeOwner(this.owner);this.db.writeTx(d=>{assertAssistantDisplayIn(d,sourceSessionId);if(state(d).recovery_quarantine!==0)throw Error('recovery_quarantine');d.prepare('UPDATE router_deferred_inputs SET released_at=? WHERE input_id IN (SELECT input_id FROM assistant_input_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?)) AND released_at IS NULL').run(this.now(),sourceSessionId)})}
 shouldRotate(ref:RouterEpochRef){return this.db.readTx(d=>{this.assertCurrentIn(d,ref);const row=d.prepare('SELECT last_request_bytes FROM router_epochs WHERE epoch_id=?').get(ref.epochId)!,count=Number(d.prepare("SELECT count(*) AS n FROM router_epoch_batches WHERE epoch_id=? AND state='applied'").get(ref.epochId)!.n);const historyBytes=Number(row.last_request_bytes);return {needed:count>=bounds.maxBatches||historyBytes>=48*1024,reason:count>=bounds.maxBatches?'batch_limit':'history_limit',historyBytes}})}
 private checkpointIn(d:Sql,ref:RouterEpochRef,q:{reason:string;summary?:string;historyBytes?:number}):RouterCheckpoint{
  this.assertCurrentIn(d,ref);text(q.reason,256)
  if(q.summary!==undefined)text(q.summary,1000)
  // Open questions are projected only for an explicit, revalidated
  // reference on that turn. Do not reintroduce them through compaction.
  const tasks=d.prepare(`SELECT t.id,t.current_contract_revision,t.control_revision,t.status FROM tasks t
   WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status NOT IN ('completed','cancelled')
   AND NOT EXISTS(SELECT 1 FROM run_questions q WHERE q.task_id=t.id AND q.state='pending')
   ORDER BY t.updated_at DESC,t.id LIMIT 17`).all(ref.sourceSessionId)
  const pending=d.prepare("SELECT batch_id,attempt_id,state FROM assistant_route_batches WHERE session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?)) AND state<>'committed' ORDER BY rowid LIMIT 17").all(ref.sourceSessionId)
  const recent=d.prepare('SELECT decision_id,created_at FROM assistant_decisions WHERE session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?)) ORDER BY rowid DESC LIMIT 8').all(ref.sourceSessionId)
  // A reference turn must not receive another task's automatic recovery
  // index. Keep the durable checkpoint and all delivery/charge fences.
  const body=q.reason==='task_reference_boundary'?JSON.stringify({kind:'router_checkpoint',notice:'本轮仅按当前输入核对，不继承其他待办。'}):JSON.stringify({kind:'router_checkpoint',sourceSessionId:ref.sourceSessionId,generation:ref.generation,policyRevision:ref.policyRevision,
   notice:'只读协调索引，恢复后重新查询当前版本；不是待重发的命令或授权。',tasks:tasks.slice(0,16),moreTasks:tasks.length>16,questions:[],moreQuestions:false,pendingBatches:pending.slice(0,16),moreBatches:pending.length>16,recentDecisions:recent,
   deliveredWatermark:d.prepare('SELECT coalesce(max(rowid),0) AS n FROM assistant_projection_outbox WHERE '+assistantObjectScopeSql('projection','projection_id')+' AND projected_at IS NOT NULL').get(ref.sourceSessionId)!.n,
   conflictCount:d.prepare('SELECT count(*) AS n FROM assistant_input_conflicts c JOIN assistant_triggers t ON t.trigger_id=c.trigger_id JOIN assistant_sources s ON s.source_id=t.source_id WHERE '+assistantObjectScopeSql('source','s.source_id')).get(ref.sourceSessionId)!.n,
   ...q.summary?{untrustedSummary:q.summary}:{}})
  if(Buffer.byteLength(body)>bounds.summaryBytes)throw Error('router_checkpoint_budget')
  const checkpointId=randomUUID(),sha256=hash(body),messageId=randomUUID(),historyBytes=q.historyBytes??0
  if(!Number.isSafeInteger(historyBytes)||historyBytes<0)throw Error('invalid_router_checkpoint')
  d.prepare('INSERT INTO router_checkpoints VALUES(?,?,?,?,?,?,?)').run(checkpointId,ref.epochId,q.reason,body,sha256,historyBytes,this.now())
  return {checkpointId,body,sha256,messageId}
 }
 checkpointEpoch(ref:RouterEpochRef,q:{reason:string;summary?:string;historyBytes?:number}){return this.db.writeTx(d=>this.checkpointIn(d,ref,q))}
 authorizeCheckpoint(ref:RouterEpochRef,q:{checkpointId:string;messageId:string;content:string;source:{kind:string}}){return this.db.writeTx(d=>{
  this.assertCurrentIn(d,ref);text(q.content,16*1024);text(q.messageId,256)
  const c=d.prepare('SELECT * FROM router_checkpoints WHERE checkpoint_id=? AND epoch_id=?').get(q.checkpointId,ref.epochId)
  if(!c||!q.content.includes(String(c.body_json))||!['compact-checkpoint','user'].includes(q.source.kind))throw Error('router_checkpoint_not_admitted')
  const old=d.prepare('SELECT * FROM router_carriers WHERE epoch_id=? AND checkpoint_id=?').get(ref.epochId,q.checkpointId),source=JSON.stringify(q.source)
  if(old){if(old.message_id!==q.messageId||old.content!==q.content||old.source_json!==source)throw Error('router_checkpoint_conflict');return}
  d.prepare('INSERT INTO router_carriers VALUES(?,?,?,?,?,?)').run(ref.epochId,q.messageId,q.checkpointId,q.content,hash(q.content),source)
 })}
 rotateEpoch(ref:RouterEpochRef,q:{reason:string;summary?:string;historyBytes?:number}){return this.db.writeTx(d=>{
  this.assertCurrentIn(d,ref)
  const active=d.prepare(joinedBatch+" WHERE eb.epoch_id=? AND eb.state IN ('pending','delivered','included')").get(ref.epochId)
  if(active&&q.reason==='input_history_boundary')throw Error('router_batch_active')
  if(d.prepare("SELECT 1 FROM router_epoch_batches WHERE epoch_id=? AND state='result_stored'").get(ref.epochId))throw Error('router_proposal_not_applied')
  if(d.prepare("SELECT 1 FROM router_model_charges WHERE epoch_id=? AND state='reserved'").get(ref.epochId))throw Error('router_wire_unsettled')
  const checkpoint=this.checkpointIn(d,ref,q)
  if(active)d.prepare("UPDATE router_epoch_batches SET state='retired' WHERE epoch_id=? AND batch_id=?").run(ref.epochId,active.batch_id!)
  d.prepare("UPDATE router_epochs SET state='closed',closed_at=? WHERE epoch_id=?").run(this.now(),ref.epochId)
  const epoch=this.createIn(d,ref)
  d.prepare('INSERT INTO router_carriers VALUES(?,?,?,?,?,?)').run(epoch.epochId,checkpoint.messageId,checkpoint.checkpointId,checkpoint.body,checkpoint.sha256,JSON.stringify({kind:'user'}))
  let batch:RouterBatchRef|undefined
  if(active){
   const content=JSON.stringify({continuation:{checkpointId:checkpoint.checkpointId,inputDisposition:active.state==='included'?'included_context':'unread'},frozenBatch:unwrapFrozenBatch(JSON.parse(String(active.content)))}),messageId=randomUUID()
   if(Buffer.byteLength(content)>60*1024)throw Error('assistant_router_input_budget')
   d.prepare("INSERT INTO router_epoch_batches(epoch_id,batch_id,message_id,content,content_hash,state,created_at) VALUES(?,?,?,?,?,'pending',?)").run(epoch.epochId,active.batch_id!,messageId,content,hash(content),this.now())
   batch={...epoch,batchId:String(active.batch_id),attemptId:String(active.attempt_id),requestKey:String(active.request_key),messageId,content}
  }
  return {epoch,checkpoint,...batch?{batch}:{}}
 })}
 recover(){assertRuntimeOwner(this.owner);return this.db.writeTx(d=>{
  d.prepare("UPDATE router_epoch_batches SET state='applied' WHERE state='result_stored' AND batch_id IN (SELECT batch_id FROM assistant_route_batches WHERE state='committed')").run()
  d.prepare("UPDATE router_model_charges SET state='unknown' WHERE state='reserved' AND epoch_id IN (SELECT epoch_id FROM router_epochs WHERE owner_epoch<>?)").run(this.owner!.epoch)
  d.prepare("UPDATE router_epoch_batches SET state='unknown' WHERE state IN ('pending','delivered','included') AND epoch_id IN (SELECT epoch_id FROM router_epochs WHERE owner_epoch<>?)").run(this.owner!.epoch)
  const closedEpochs=Number(d.prepare("UPDATE router_epochs SET state='interrupted',closed_at=? WHERE state='active' AND owner_epoch<>?").run(this.now(),this.owner!.epoch).changes)
  const unknownBatches=d.prepare(joinedBatch+" WHERE eb.state='unknown' AND b.state='prepared' ORDER BY eb.rowid LIMIT 50").all().map(r=>({epochId:String(r.epoch_id),batchId:String(r.batch_id),attemptId:String(r.attempt_id)}))
  for(const b of unknownBatches)d.prepare("INSERT INTO router_indeterminate_batches(batch_id,code,created_at) VALUES(?,'owner_restarted',?) ON CONFLICT(batch_id) DO NOTHING").run(b.batchId,this.now())
  d.prepare(`INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at)
   SELECT i.input_id,i.session_id,b.batch_id,'previous_unavailable',b.created_at FROM assistant_inputs i
   JOIN assistant_route_batch_inputs bi ON bi.input_id=i.input_id JOIN assistant_route_batches b ON b.batch_id=bi.batch_id
   JOIN assistant_decisions dc ON dc.request_key=b.request_key,json_each(dc.results_json) item
   WHERE i.state='pending_route' AND b.state='committed' AND json_extract(item.value,'$.inputId')=i.input_id
   AND json_extract(item.value,'$.kind')='unavailable' ON CONFLICT(input_id) DO NOTHING`).run()
  return {closedEpochs,unknownBatches}
 })}
 reserveWireIn(d:Sql,ref:RouterEpochRef,batchId:string,wireAttemptId:string,reservedTokens:number){
  this.assertCurrentIn(d,ref,batchId)
  if(!Number.isSafeInteger(reservedTokens)||reservedTokens<1)throw Error('invalid_router_budget')
  const old=d.prepare('SELECT * FROM router_model_charges WHERE wire_attempt_id=?').get(wireAttemptId)
  if(old){if(old.epoch_id!==ref.epochId||old.batch_id!==batchId||old.reserved_tokens!==reservedTokens)throw Error('router_wire_conflict');return}
  const wire=d.prepare('SELECT * FROM rsi_wire_attempts WHERE attempt_id=?').get(wireAttemptId),selection=wire?d.prepare('SELECT * FROM rsi_context_selections WHERE selection_id=?').get(wire.selection_id!):undefined
  const model=(ref.modelRef.startsWith('[')?JSON.parse(ref.modelRef):[ref.modelRef.slice(0,ref.modelRef.indexOf('/')),ref.modelRef.slice(ref.modelRef.indexOf('/')+1)]) as string[]
  if(!wire||wire.state!=='admitted'||selection?.session_id!==ref.executionSessionId||selection.task_id!==null||selection.recovery_generation!==ref.generation||wire.provider!==model[0]||wire.model!==model[1]||reservedTokens<Number(wire.estimated_tokens)+Number(wire.output_reservation??0))throw Error('router_wire_scope_denied')
  // Align with native DSH and Worker (task-runs.ts): do not block requests on
  // upstream model maxTokens/output_reservation against a hardcoded token cap.
  // Context window fit is enforced by router-manifest/compaction; keep maxCalls
  // strictly as a per-batch runaway loop guard, and settle actual usage post-hoc.
  const used=d.prepare('SELECT count(*) AS n FROM router_model_charges WHERE batch_id=?').get(batchId)!
  if(Number(used.n)>=bounds.maxCalls)throw Error('router_budget_exhausted')
  const b=d.prepare('SELECT attempt_id FROM assistant_route_batches WHERE batch_id=?').get(batchId)!
  d.prepare("INSERT INTO router_model_charges VALUES(?,?,?,?,?,'reserved',NULL,NULL,?)").run(wireAttemptId,ref.epochId,batchId,b.attempt_id!,reservedTokens,this.now())
  d.prepare('UPDATE router_epochs SET last_request_bytes=? WHERE epoch_id=?').run(wire.bytes!,ref.epochId)
 }
 settleWire(id:string,q:{state:'known'|'unknown';usage?:object;sessionSeq?:number}){this.db.writeTx(d=>{
  const row=d.prepare('SELECT * FROM router_model_charges WHERE wire_attempt_id=?').get(id);if(!row)throw Error('router_wire_not_found')
  if(row.state==='known'&&q.state==='unknown')return
  const usage=q.usage?JSON.stringify(q.usage):row.usage_json??null
  if(row.state==='known'&&q.usage&&row.usage_json!==usage||row.usage_session_seq!==null&&q.sessionSeq!==undefined&&row.usage_session_seq!==q.sessionSeq)throw Error('router_usage_conflict')
  d.prepare('UPDATE router_model_charges SET state=?,usage_json=?,usage_session_seq=? WHERE wire_attempt_id=?').run(q.state,usage,q.sessionSeq??row.usage_session_seq??null,id)
 })}
 abandonUnknown(q:{sessionId:string;batchId:string;attemptId:string;requestKey:string;note:string}){
  assertRuntimeOwner(this.owner);text(q.note,1000);text(q.requestKey,256)
  const fingerprint=hash(JSON.stringify(q))
  const receipt=this.db.readTx(d=>{assertAssistantDisplayIn(d,q.sessionId);return d.prepare('SELECT * FROM router_owner_actions WHERE request_key=?').get(q.requestKey)})
  if(receipt){if(receipt.source_session_id!==q.sessionId||receipt.params_digest!==fingerprint)throw Error('request_key_conflict');const r=JSON.parse(String(receipt.result_json)) as {batchId:string;state:string};if(r.state==='reconciled')return {...r,duplicate:true}}
  // Reconciliation does not wake cognition or resend the original request.
  this.db.writeTx(d=>{
   assertAssistantDisplayIn(d,q.sessionId);if(state(d).recovery_quarantine!==0)throw Error('recovery_quarantine')
   const b=d.prepare('SELECT * FROM assistant_route_batches WHERE batch_id=? AND attempt_id=? AND session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?))').get(q.batchId,q.attemptId,q.sessionId)
   if(!b||!d.prepare(joinedBatch+" WHERE eb.batch_id=? AND eb.state='unknown'").get(q.batchId)||b.state!=='prepared'&&b.error!=='router_dispatch_reconciled')throw Error('router_attempt_not_unknown')
   if(!receipt)d.prepare('INSERT INTO router_owner_actions VALUES(?,?,?,?,?,?)').run(q.requestKey,q.sessionId,'abandon_unknown',fingerprint,JSON.stringify({batchId:q.batchId,state:'reconciling'}),this.now())
   if(b.state==='prepared')d.prepare("UPDATE assistant_route_batches SET state='result_stored',raw_text='',error='router_dispatch_reconciled',result_at=? WHERE batch_id=?").run(this.now(),q.batchId)
  })
  const inputIds=this.db.readTx(d=>d.prepare('SELECT input_id FROM assistant_route_batch_inputs WHERE batch_id=? ORDER BY ordinal').all(q.batchId).map(r=>String(r.input_id)))
  const batch=this.db.readTx(d=>d.prepare('SELECT state,request_key FROM assistant_route_batches WHERE batch_id=?').get(q.batchId)!)
  // A previous version may already have committed a different display string
  // before the final receipt was flushed. Only complete its reconciliation.
  if(batch.state!=='committed')new AssistantInbox(this.db,this.now).commit({sessionId:q.sessionId,requestKey:String(batch.request_key),decisions:inputIds.map(inputId=>({inputId,kind:'unavailable',reply:'已结束核对，原消息已保存。需要继续时请选择消息重试。'}))})
  const result={batchId:q.batchId,state:'reconciled'}
  this.db.writeTx(d=>{
   this.deferIn(d,q.batchId,q.sessionId,'router_dispatch_reconciled')
   d.prepare('UPDATE router_indeterminate_batches SET resolved_at=? WHERE batch_id=? AND resolved_at IS NULL').run(this.now(),q.batchId)
   d.prepare('UPDATE router_owner_actions SET result_json=? WHERE request_key=?').run(JSON.stringify(result),q.requestKey)
  })
  return {...result,duplicate:false}
 }
}
