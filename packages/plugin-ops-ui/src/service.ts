import {assertAssistantDisplayIn,currentAssistantIn,assertTaskAssistantIn,assertMaterialAssistantIn,assistantObjectScopeSql,type OpsStore} from '@cluskit/plugin-ops-store'
import {assistantId,assertAssistant,assertNotQuarantined,policyState,stagePolicy,type PolicyMode} from './policy.ts'
import {fail,type ControlInput,type FollowupInput,type TaskChild,type TaskItem,type UiState} from './contract.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
const opLabels:Record<string,string>={benchmark_run:'基准测试',discovery_scan:'资产发现',nhc_recheck:'健康复检',pod_ticket:'交付校验',publication:'成果发布'}
const bounded=(text:unknown)=>String(text??'').replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,200)
function childrenFor(tx:Tx,taskId:string):TaskChild[]{
 return tx.prepare(`SELECT o.operation_id,o.kind,o.effect_state,o.remote_job_id,
  EXISTS(SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL) AS awaiting
  FROM ops_operations o WHERE o.task_id=? ORDER BY o.updated_at DESC,o.operation_id LIMIT 48`).all(taskId).map(row=>{
  const state=String(row.effect_state)
  return {id:String(row.operation_id),...(typeof row.remote_job_id==='string'&&row.remote_job_id?{remoteJobId:bounded(row.remote_job_id)}:{}),label:opLabels[String(row.kind)]??'运维步骤',kind:'operation',
   status:state==='dispatched'?(row.remote_job_id?'remote_running':'awaiting_confirmation'):state==='unknown'?'awaiting_confirmation':state}
 })
}
// Completion is not acceptance. Use the latest decision on this exact
// contract, or a recorded POD acceptance that has not been downgraded.
const projected=`SELECT t.*,
  (COALESCE((SELECT a.decision FROM task_acceptances a WHERE a.task_id=t.id AND a.task_revision=t.current_contract_revision
    ORDER BY a.decided_at DESC,a.rowid DESC LIMIT 1),'')='accepted'
   OR EXISTS(SELECT 1 FROM pod_deliveries p JOIN pod_acceptance_bases b ON b.delivery_id=p.delivery_id
    AND b.accepted_at=p.accepted_at WHERE p.task_id=t.id AND p.stage IN ('accepted','activated'))) AS accepted,
  (t.status='waiting_user' OR (t.status IN ('active','interrupted') AND EXISTS(
    SELECT 1 FROM ops_operations o WHERE o.task_id=t.id AND o.effect_state='unknown'))) AS needs_confirmation,
  (SELECT turn FROM task_turns u WHERE u.task_id=t.id AND u.session_id=t.session_id
    ORDER BY CASE WHEN CAST(u.turn AS TEXT)=t.anchor_turn_id THEN 0 ELSE 1 END,u.turn LIMIT 1) AS anchor
 FROM tasks t`
function item(row:Row,children:TaskChild[],displaySessionId:string):TaskItem{
 const intent=String(row.control_intent)
 if(intent!=='run'&&intent!=='pause'&&intent!=='stop')return fail('invalid_task_intent')
 return {id:String(row.id),title:bounded(row.title),status:String(row.status),accepted:row.accepted===1,reason:String(row.status_reason),controlIntent:intent,
  controlRevision:Number(row.control_revision),revision:Number(row.revision),anchorTurnId:row.session_id===displaySessionId&&typeof row.anchor==='number'&&Number.isSafeInteger(row.anchor)&&row.anchor>0?String(row.anchor):null,
  updatedAt:Number(row.updated_at),children}
}
export class OpsUiService{
 constructor(private readonly db:OpsStore,private readonly subagents:(taskId:string)=>TaskChild[]=()=>[],private readonly now=Date.now){}
 state(sessionId?:string):UiState{
  return this.db.readTx(tx=>{
   const assistantSessionId=assistantId(tx),state=tx.prepare('SELECT recovery_quarantine,recovery_generation FROM runtime_state WHERE singleton=1').get()
   if(!state)throw Error('runtime_state_unavailable')
   const binding=currentAssistantIn(tx)
   const result:UiState={assistantSessionId,...binding?{assistantId:binding.assistantId,bindingRevision:binding.revision}:{},recovery:{quarantined:state.recovery_quarantine!==0,generation:Number(state.recovery_generation)},pendingCount:0}
   if(!assistantSessionId)return result
   if(sessionId!==assistantSessionId){
    result.pendingCount=Number(tx.prepare(`SELECT count(*) AS n FROM tasks t WHERE ${assistantObjectScopeSql('task','t.id')} AND
     (t.status='waiting_user' OR (t.status IN ('active','interrupted') AND EXISTS(
      SELECT 1 FROM ops_operations o WHERE o.task_id=t.id AND o.effect_state='unknown')))`).get(assistantSessionId)?.n??0)
    return result
   }
   const totals=tx.prepare(`WITH s AS (${projected} WHERE ${assistantObjectScopeSql('task','t.id')}) SELECT
    coalesce(sum(accepted),0) AS accepted,coalesce(sum(status='active' AND needs_confirmation=0 AND accepted=0),0) AS running,
    coalesce(sum(needs_confirmation),0) AS pending FROM s`).get(sessionId)!
   result.counts={accepted:Number(totals.accepted),running:Number(totals.running),pending:Number(totals.pending)}
   result.pendingCount=result.counts.pending
   const order=` WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status `,p=` ORDER BY t.priority DESC,t.updated_at DESC,t.id LIMIT 80`
   const active=tx.prepare(projected+order+"IN ('active','waiting_user','interrupted')"+p).all(sessionId)
   const recent=tx.prepare(projected+order+"IN ('completed','cancelled') ORDER BY t.updated_at DESC,t.id LIMIT 20").all(sessionId)
   result.items=[...active,...recent].map(row=>item(row,[...childrenFor(tx,String(row.id)),...this.subagents(String(row.id))],sessionId))
   result.policy=policyState(tx)
   return result
  })
 }
 stage(session:string,mode:PolicyMode,revision:number){
  return this.db.writeTx(tx=>stagePolicy(tx,session,mode,revision,this.now()))
 }
 private guard(session:string,task:string,materials:readonly string[]=[],permitIsolated=false){
  this.db.readTx(tx=>{
   assertAssistant(tx,session)
   if(!permitIsolated)assertNotQuarantined(tx)
   assertTaskAssistantIn(tx,session,task)
   for(const m of materials)assertMaterialAssistantIn(tx,session,m)
  })
 }
 control(q:ControlInput,owner?:()=>true){
  if(q.intent==='stop'){
   this.db.tasks.control(q.taskId,q.intent,q.expectedControlRevision,q.reason,tx=>{
    if(owner?.()!==true)return fail('ops_ui_owner_required')
    if(assertAssistantDisplayIn(tx,q.sessionId).revision!==q.expectedBindingRevision)return fail('assistant_binding_conflict')
    assertNotQuarantined(tx)
    if(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation!==q.expectedGeneration)
     return fail('stale_recovery_generation')
    if(assertTaskAssistantIn(tx,q.sessionId,q.taskId).revision!==q.expectedRevision)return fail('stale_task_revision')
    return true
   })
  }else{
   this.guard(q.sessionId,q.taskId,[])
   this.db.tasks.control(q.taskId,q.intent,q.expectedControlRevision,q.reason)
  }
  return this.db.readTx(tx=>item(tx.prepare(projected+' WHERE t.id=?').get(q.taskId)!,childrenFor(tx,q.taskId),q.sessionId))
 }
 submitFollowup(q:FollowupInput){
  this.guard(q.sessionId,q.taskId,q.materialIds)
  if(this.db.runtime?.isManagedTask(q.taskId)){
   const receipt=this.db.assistantInbox?.admit({sessionId:q.sessionId,taskId:q.taskId,clientMessageId:'followup:'+q.requestKey,
    expectedRevision:q.expectedRevision,expectedControlRevision:q.expectedControlRevision,content:q.content,materialIds:q.materialIds})??fail('assistant_admission_unavailable')
   // Keep the queued API for assigned work; a terminal follow-up is only a saved question.
   return {id:receipt.inputId,state:receipt.state==='assigned'?'queued':receipt.state,admissionState:receipt.state,duplicate:receipt.duplicate}
  }
  const {sessionId:_,...f}=q
  const r=this.db.tasks.followup(f)
  return {id:String(r.id),state:String(r.state)}
 }
}
