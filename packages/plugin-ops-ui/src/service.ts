import {discoveryHint} from './dock-discovery.ts'
import {assertAssistantDisplayIn,currentAssistantIn,assertTaskAssistantIn,assertMaterialAssistantIn,assistantObjectScopeSql,deriveTaskDisplayState,type OpsStore} from '@cluskit/plugin-ops-store'
import {assistantId,assertAssistant,assertNotQuarantined,policyState,stagePolicy,type PolicyMode} from './policy.ts'
import {globalUiChangeBus,type UiChangeBus} from './ui-change-bus.ts'
import {fail,type ControlInput,type FollowupInput,type TaskChild,type TaskItem,type UiState} from './contract.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
const opLabels:Record<string,string>={benchmark_run:'基准测试',discovery_scan:'资产发现',nhc_recheck:'健康复检',pod_ticket:'交付校验',publication:'成果发布'}
const bounded=(text:unknown)=>String(text??'').replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,200)
function childrenFor(tx:Tx,taskId:string):TaskChild[]{
 const leases:TaskChild[]=[]
 try{
  const leaseRows=tx.prepare(`SELECT l.lease_id,l.remote_scan_id,l.outcome_unknown,l.scheduled_at_utc,l.submitted_at,l.settled_at,
   o.status AS occ_status,o.finished_at
   FROM discovery_scan_leases l
   LEFT JOIN discovery_occurrences o ON o.lease_id=l.lease_id
   WHERE l.plan_id=?
   ORDER BY l.scheduled_at_utc DESC,l.rowid DESC
   LIMIT 24`).all('once:'+taskId)
  for(const l of leaseRows){
   const settled=l.settled_at!==null&&l.settled_at!==undefined
   const occStatus=typeof l.occ_status==='string'?l.occ_status:''
   const startedRaw=l.submitted_at??l.scheduled_at_utc
   const endedRaw=l.finished_at??l.settled_at
   const startedAt=typeof startedRaw==='number'&&Number.isSafeInteger(startedRaw)&&startedRaw>0?startedRaw:undefined
   const endedAt=typeof endedRaw==='number'&&Number.isSafeInteger(endedRaw)&&endedRaw>0?endedRaw:undefined
   const remoteJobId=typeof l.remote_scan_id==='string'&&l.remote_scan_id?bounded(l.remote_scan_id):undefined
   leases.push({
    id:'discovery_lease:'+String(l.lease_id),
    ...(remoteJobId?{remoteJobId}:{}),
    label:'资产发现',
    kind:'operation',
    status:settled?(occStatus==='completed'?'completed':'failed'):Number(l.outcome_unknown)===1?'awaiting_confirmation':'remote_running',
    ...(startedAt?{startedAt}:{}),
    ...(endedAt?{endedAt}:{}),
   })
  }
 }catch{}
 const seenRemoteIds=new Set(leases.map(l=>l.remoteJobId).filter((x):x is string=>Boolean(x)))
 const ops=tx.prepare(`SELECT o.operation_id,o.kind,o.effect_state,o.remote_job_id,
  EXISTS(SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL) AS awaiting
  FROM ops_operations o WHERE o.task_id=? ORDER BY o.updated_at DESC,o.operation_id LIMIT 48`).all(taskId).map(row=>{
  const state=String(row.effect_state)
  return {id:String(row.operation_id),...(typeof row.remote_job_id==='string'&&row.remote_job_id?{remoteJobId:bounded(row.remote_job_id)}:{}),label:opLabels[String(row.kind)]??'运维步骤',kind:'operation' as const,
   status:state==='dispatched'?(row.remote_job_id?'remote_running':'awaiting_confirmation'):state==='unknown'?'awaiting_confirmation':state}
 }).filter(op=>!op.remoteJobId||!seenRemoteIds.has(op.remoteJobId))
 return [...leases,...ops]
}
// Match taskMessageIn: creation order among this logical assistant's exact
// same-title tasks, not row position on the filtered, mutable activity page.
// Include closed and off-page siblings so reordering never renumbers a task.
function attachTitleOrdinals(tx:Tx,items:TaskItem[],sessionId:string){
 if(!items.length)return
 const tasks=new Map(items.map(t=>[t.id,t]))
 const ranked=tx.prepare(`WITH visible AS (SELECT id,title FROM tasks WHERE id IN (${items.map(()=>'?').join(',')})),
  ranked AS (SELECT t.id,row_number() OVER (PARTITION BY t.title ORDER BY t.rowid) ordinal,
   count(*) OVER (PARTITION BY t.title) siblings FROM tasks t
   WHERE ${assistantObjectScopeSql('task','t.id')} AND t.title IN (SELECT title FROM visible))
  SELECT id,ordinal FROM ranked WHERE siblings>1 AND id IN (SELECT id FROM visible)`).all(...tasks.keys(),sessionId)
 for(const row of ranked)tasks.get(String(row.id))!.titleOrdinal=Number(row.ordinal)
}
// The router can split a single message into several child intents. Only
// the parent input has a visible user row. A re-bound display has its own
// message ID, so do not use a task's latest reply, title or old Session key.
function attachMessageAnchors(tx:Tx,items:TaskItem[],sessionId:string){
 if(!items.length)return
 const tasks=new Map(items.map(item=>[item.id,item]))
 const rows=tx.prepare(`WITH visible AS (SELECT id FROM tasks WHERE id IN (${items.map(()=>'?').join(',')})),
  origin AS (
    SELECT v.id,r.cause_ref AS input_id FROM visible v JOIN task_runs r ON r.task_id=v.id AND r.cause_kind='admission'
    UNION
    SELECT v.id,o.input_id FROM visible v JOIN assistant_input_ownership o ON o.task_id=v.id AND o.mode='own'
     JOIN assistant_intents a ON a.derived_input_id=o.input_id AND a.kind='accept' AND a.state='committed'
      AND json_extract(a.result_json,'$.taskId')=v.id
  )
  SELECT o.id,d.message_id FROM origin o JOIN assistant_inputs i ON i.input_id=o.input_id
  JOIN assistant_inputs root ON root.trigger_id=i.trigger_id AND root.parent_input_id IS NULL
  JOIN assistant_projection_outbox p ON p.input_id=root.input_id AND p.kind='input'
  JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.display_session_id=?
  WHERE ${assistantObjectScopeSql('projection','p.projection_id')} ORDER BY p.rowid`).all(...tasks.keys(),sessionId,sessionId)
 for(const row of rows)tasks.get(String(row.id))!.anchorMessageId??=String(row.message_id)
}
// Only the latest Worker for each visible task. Execution Session IDs, model
// configuration, superseded attempts and unapplied reports stay on the host.
function attachProgress(tx:Tx,items:TaskItem[]){
 if(!items.length)return
 const tasks=new Map(items.map(item=>[item.id,item]))
 // Use the same incident as the overview. Benchmark percentages describe
 // completed test steps, never an estimate of remote runtime.
 const ids=items.map(()=>'?').join(',')
 const progress=tx.prepare(`WITH visible AS (SELECT id FROM tasks WHERE id IN (${ids}))
  SELECT t.id,(SELECT current_step FROM incidents WHERE task_id=t.id ORDER BY updated_at DESC,incident_id LIMIT 1) AS step,
   count(s.step_id) AS total,sum(s.status='completed') AS completed FROM visible t
  LEFT JOIN benchmark_runs b ON b.task_id=t.id LEFT JOIN benchmark_steps s ON s.run_id=b.run_id
  GROUP BY t.id`).all(...tasks.keys())
 for(const row of progress){
  const task=tasks.get(String(row.id))!
  if(row.step!=null)task.progress={kind:'incident',step:Number(row.step)}
  else if(Number(row.total)>0)task.progress={kind:'benchmark',completed:Number(row.completed),total:Number(row.total)}
 }
 const rows=tx.prepare(`WITH current AS (
  SELECT t.id,r.state,(SELECT assignment_id FROM run_assignments a WHERE a.run_id=r.run_id ORDER BY a.fence DESC LIMIT 1) AS assignment
  FROM tasks t JOIN task_runs r ON r.rowid=(SELECT rowid FROM task_runs WHERE task_id=t.id AND contract_revision=t.current_contract_revision
   ORDER BY state IN ('running','result_pending') DESC,created_at DESC,rowid DESC LIMIT 1)
  WHERE t.id IN (${ids})
 ), latest AS (
  SELECT max(rowid) AS result,assignment_id FROM run_results
  WHERE assignment_id IN (SELECT assignment FROM current) AND applied_at IS NOT NULL AND stale_reason IS NULL GROUP BY assignment_id
 )
 SELECT c.id,c.state,json_extract(z.body_json,'$.summary') AS summary FROM current c
 LEFT JOIN latest l ON l.assignment_id=c.assignment LEFT JOIN run_results z ON z.rowid=l.result`).all(...tasks.keys())
 for(const row of rows)tasks.get(String(row.id))!.worker={state:String(row.state),summary:bounded(row.summary)}
}
// Completion is not acceptance. Use the latest decision on this exact
// contract, or a recorded POD acceptance that has not been downgraded.
const projected=`SELECT t.*,tc.task_code AS task_code,
  (COALESCE((SELECT a.decision FROM task_acceptances a WHERE a.task_id=t.id AND a.task_revision=t.current_contract_revision
    ORDER BY a.decided_at DESC,a.rowid DESC LIMIT 1),'')='accepted'
   OR EXISTS(SELECT 1 FROM pod_deliveries p JOIN pod_acceptance_bases b ON b.delivery_id=p.delivery_id
    AND b.accepted_at=p.accepted_at WHERE p.task_id=t.id AND p.stage IN ('accepted','activated'))) AS accepted,
  (t.status='waiting_user' OR (t.status IN ('active','interrupted') AND EXISTS(
    SELECT 1 FROM ops_operations o WHERE o.task_id=t.id AND o.effect_state='unknown'))) AS needs_confirmation,
  (SELECT turn FROM task_turns u WHERE u.task_id=t.id AND u.session_id=t.session_id
    ORDER BY CASE WHEN CAST(u.turn AS TEXT)=t.anchor_turn_id THEN 0 ELSE 1 END,u.turn LIMIT 1) AS anchor
 FROM tasks t LEFT JOIN task_codes tc ON tc.task_id=t.id`
function item(row:Row,children:TaskChild[],displaySessionId:string):TaskItem{
 const intent=String(row.control_intent)
 if(intent!=='run'&&intent!=='pause'&&intent!=='stop')return fail('invalid_task_intent')
 return {id:String(row.id),...(typeof row.task_code==='string'&&row.task_code?{code:row.task_code}:{}),title:bounded(row.title),status:String(row.status),accepted:row.accepted===1,reason:String(row.status_reason),controlIntent:intent,
  controlRevision:Number(row.control_revision),revision:Number(row.revision),anchorTurnId:row.session_id===displaySessionId&&typeof row.anchor==='number'&&Number.isSafeInteger(row.anchor)&&row.anchor>0?String(row.anchor):null,
  updatedAt:Number(row.updated_at),children}
}
export class OpsUiService{
 constructor(private readonly db:OpsStore,private readonly subagents:(taskId:string)=>TaskChild[]=()=>[],private readonly now=Date.now,private readonly changeBus:UiChangeBus=globalUiChangeBus){}
 state(sessionId?:string):UiState{
  return this.db.readTx(tx=>{
   const assistantSessionId=assistantId(tx),state=tx.prepare('SELECT recovery_quarantine,recovery_generation FROM runtime_state WHERE singleton=1').get()
   if(!state)throw Error('runtime_state_unavailable')
   const binding=currentAssistantIn(tx)
   const result:UiState={assistantSessionId,...binding?{assistantId:binding.assistantId,bindingRevision:binding.revision}:{},recovery:{quarantined:state.recovery_quarantine!==0,generation:Number(state.recovery_generation)},pendingCount:0,uiChangeSeq:this.changeBus.seq()}
   if(!assistantSessionId)return result
   if(sessionId!==assistantSessionId){
    result.pendingCount=Number(tx.prepare(`SELECT count(*) AS n FROM tasks t WHERE ${assistantObjectScopeSql('task','t.id')} AND
     (t.status='waiting_user' OR (t.status IN ('active','interrupted') AND EXISTS(
      SELECT 1 FROM ops_operations o WHERE o.task_id=t.id AND o.effect_state='unknown')))`).get(assistantSessionId)?.n??0)
    return result
   }
   const hasFlows=!!tx.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='task_flows'").get()
   const activeFlowClause=hasFlows
    ?`WHERE NOT EXISTS(SELECT 1 FROM task_flow_nodes n JOIN task_flows f ON f.flow_id=n.flow_id WHERE n.task_id=s.id AND f.status IN ('running','waiting_user','paused','blocked_upstream'))`
    :''
   const totals=tx.prepare(`WITH s AS (${projected} WHERE ${assistantObjectScopeSql('task','t.id')}),
    standalone AS (SELECT * FROM s ${activeFlowClause})
    SELECT
    (SELECT coalesce(sum(accepted),0) FROM s) AS accepted,
    (SELECT coalesce(sum(status='active' AND needs_confirmation=0 AND accepted=0),0) FROM standalone) AS running,
    (SELECT coalesce(sum(needs_confirmation),0) FROM standalone) AS pending`).get(sessionId)!
   const flowRunning=hasFlows?Number(tx.prepare(`SELECT count(*) AS n FROM task_flows WHERE session_id=? AND status IN ('running','paused','blocked_upstream')`).get(sessionId)?.n??0):0
   const flowPending=hasFlows?Number(tx.prepare(`SELECT count(*) AS n FROM task_flows WHERE session_id=? AND status='waiting_user'`).get(sessionId)?.n??0):0
   result.counts={accepted:Number(totals.accepted),running:flowRunning+Number(totals.running),pending:flowPending+Number(totals.pending)}
   result.pendingCount=result.counts.pending
   const order=` WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status `,p=` ORDER BY t.priority DESC,t.updated_at DESC,t.id LIMIT 80`
   const active=tx.prepare(projected+order+"IN ('active','waiting_user','interrupted')"+p).all(sessionId)
   const recent=tx.prepare(projected+order+"IN ('completed','cancelled') ORDER BY t.updated_at DESC,t.id LIMIT 20").all(sessionId)
   result.items=[...active,...recent].map(row=>item(row,[...childrenFor(tx,String(row.id)),...this.subagents(String(row.id))],sessionId))
   attachTitleOrdinals(tx,result.items,sessionId)
   attachMessageAnchors(tx,result.items,sessionId)
   attachProgress(tx,result.items)
   for(const task of result.items){
    const derived=deriveTaskDisplayState(tx,task.id)
    if(derived)task.displayState=derived
    if(task.status==='waiting_user'&&task.reason==='input_required'){
     const hint=discoveryHint(tx,{sessionId,taskId:task.id})
     if(hint&&hint.state!=='blocked')task.discoveryStage=hint.state
    }
    task.executionMode='worker'
   }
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
