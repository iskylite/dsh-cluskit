import {reportMessageId} from '@cluskit/plugin-ops-store'
import { rejectionSql, rejectionText } from './router-rejection.ts'
import {reviewChoices} from './assistant-file-review.ts'
import {randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId} from '@deepseek-ai/dsh-session'
import {appendPluginRecord} from '@deepseek-ai/dsh-session-store'
import type {ProjectionDefinition} from '@deepseek-ai/dsh-session-projection'
import {z} from 'zod'
import {assertAssistant,assertNotQuarantined,seedPolicy,unconfiguredRouterRevision} from './policy.ts'
import {installAssistantRouter} from './assistant-router.ts'
import {installAssistantChatWorkers} from './assistant-chat-workers.ts'
import {displaySessionIn,assistantObjectScopeSql,type AssistantProjection,type RouterControlCommand} from '@cluskit/plugin-ops-store'

const timelineAttachment=z.object({
 attachmentId:z.string().min(1),
 name:z.string().min(1),
 mimeType:z.string().min(1),
 bytes:z.number().int().nonnegative(),
})
type TimelineAttachment=z.infer<typeof timelineAttachment>
const timelineItem=z.object({sourceLabel:z.string().min(1).max(512).optional(),projectionId:z.string(),messageId:z.string(),inputId:z.string().nullable(),ownerCommandId:z.string().optional(),kind:z.enum(['input','reply']),content:z.string(),attachments:z.array(timelineAttachment).max(8).optional()})
type TimelineItem=z.infer<typeof timelineItem>
declare module '@deepseek-ai/dsh-session/types' {interface PluginRecordMap {'plugin:cluskit/assistant-output':TimelineItem}}
declare module '@deepseek-ai/dsh-session-projection/types' {interface SessionProjectionMap {cluskitAssistantTimeline:TimelineItem[]}}
export const assistantTimelineProjection={
 key:'cluskitAssistantTimeline',stateVersion:1,stateSchema:z.array(timelineItem),init:()=>[],
 apply:(state,event)=>{
  if(String(event.type)!=='plugin:cluskit/assistant-output'||event.ignorable!==true)return state
  const parsed=timelineItem.safeParse(event.data)
  if(!parsed.success||state.some(x=>x.messageId===parsed.data.messageId))return state
  return [...state,parsed.data].slice(-100)
 },wire:{viewSchema:z.array(timelineItem),view:state=>state},
} satisfies ProjectionDefinition<'cluskitAssistantTimeline',TimelineItem[]>

// Only the typed payload has a closed shape. Native envelope fields (including
// time, sequence and other host metadata) are not part of business identity.
const durableItem=timelineItem.strict()
function sameOutput(row:AssistantProjection,data:unknown,sourceLabel:string|undefined,expectedAttachments?:readonly TimelineAttachment[]){
 const parsed=durableItem.safeParse(data)
 if(!parsed.success)return false
 const p=parsed.data
 return p.projectionId===row.projectionId&&p.messageId===row.messageId&&p.inputId===row.inputId&&
  (p.sourceLabel===undefined||p.sourceLabel===sourceLabel)&&p.ownerCommandId===row.ownerCommandId&&p.kind===row.kind&&p.content===row.content&&
  JSON.stringify(p.attachments??[])===JSON.stringify(expectedAttachments??[])
}



function deferredDetail(code:string|null|undefined,selectionReason:string|null|undefined):string|undefined{
 const raw=typeof selectionReason==='string'&&selectionReason?selectionReason:code??''
 if(!raw)return undefined
 if(raw.startsWith('ops_physical_wire_unavailable:unverified_loader_row')||raw.startsWith('ops_physical_wire_unavailable:inventory_')||raw.startsWith('ops_physical_wire_unavailable:registry_or_log_'))
  return '原因：由旧版本校验规则拦截；升级后点击下方重试即可直接发送'
 if(raw.startsWith('ops_physical_wire_unavailable:provider_not_registered'))return '原因：所选模型提供方尚未在 DSH「设置 → 模型」中启用或注册'
 if(raw.startsWith('ops_physical_wire_unavailable:provider_not_configured'))return '原因：所选模型提供方缺少接口地址或 API 密钥，请在「设置 → 模型」检查'
 if(raw.startsWith('ops_physical_wire_unavailable:registry_unavailable'))return '原因：DeepSeek 官方模型扩展尚未就绪，请检查账号或稍候重试'
 if(raw.startsWith('ops_physical_wire_unavailable:host_services_unavailable'))return '原因：DSH 模型服务尚未就绪，请稍候或重启 DSH'
 if(raw.startsWith('ops_physical_wire_unavailable'))return '原因：所选模型暂不可用，请打开「模型策略」查看具体原因'
 if(raw==='ops_physical_wire_detached')return '原因：发送期间模型配置发生变更，请直接重试'
 if(raw==='router_budget_exhausted'||raw==='ops_physical_wire_budget_exceeded')return '原因：路由单批调用次数达到上限（或历史记录受旧版 maxTokens 预留上限拦截），请求在发送前被中止'
 if(raw==='router_context_envelope_invalid')return '原因：请求内容或工具配置超出安全限制'
 if(raw==='router_tool_result_budget')return '原因：路由查询返回的数据量超出单步上下文上限，请缩小查询范围或发起后台任务查询'
 if(raw==='router_model_not_selected')return '原因：尚未在「模型策略」选择可用路由模型'
 if(raw==='router_model_unavailable')return '原因：当前配置的路由模型不可用或已不在模型列表中，请前往「设置 → 模型策略」更换可用模型后重试'
 if(raw==='router_provider_error')return '原因：调用路由模型接口失败，请检查模型服务或前往「设置 → 模型策略」核对路由模型后重试'
 if(raw==='router_invalid_tool_arguments')return '原因：路由模型输出的工具参数 JSON 格式有误（已自动重试仍失败），请点击重试或精简拆分指令后重发'
 if(raw==='ops_model_policy_not_enabled')return '原因：尚未配置启用协调/执行模型'
 if(raw==='router_no_valid_proposal')return '原因：模型未按预期返回有效结果，请重试'
 return undefined
}
export function installAssistantAdmission(ctx:Context){
 const db=ctx.cluskitDb,inbox=db.assistantInbox
 let closed=false
 const projections=new Map<string,Promise<void>>()
 const authority=(sessionId:string)=>db.readTx(tx=>{assertAssistant(tx,sessionId);assertNotQuarantined(tx)})
 function timeline(sessionId:string,limit=50,before?:string){
  db.readTx(tx=>assertAssistant(tx,sessionId))
  const items=inbox?.timeline(sessionId,limit,before)??[]
  const pendingCount=db.readTx(tx=>Number(tx.prepare("SELECT count(*) AS n FROM assistant_inputs WHERE "+assistantObjectScopeSql('input','input_id')+" AND state='pending_route'").get(sessionId)?.n??0))
  const deferredCount=db.readTx(tx=>Number(tx.prepare(`SELECT count(*) n FROM router_deferred_inputs f
   JOIN assistant_inputs i ON i.input_id=f.input_id WHERE ${assistantObjectScopeSql('input','i.input_id')}
   AND i.state='pending_route' AND f.released_at IS NULL`).get(sessionId)?.n??0))
  const unresolvedAttempts=db.readTx(tx=>tx.prepare("SELECT attempt_id,batch_id,created_at FROM assistant_route_batches b WHERE EXISTS(SELECT 1 FROM assistant_route_batch_inputs bi WHERE bi.batch_id=b.batch_id AND "+assistantObjectScopeSql('input','bi.input_id')+") AND ((state='prepared' AND NOT EXISTS(SELECT 1 FROM router_epoch_batches eb WHERE eb.batch_id=b.batch_id AND eb.state IN ('pending','delivered','included'))) OR (state='result_stored' AND error='router_dispatch_reconciled')) ORDER BY created_at,attempt_id LIMIT 50").all(sessionId)
   .filter(row=>String(row.attempt_id)!==cognitive.state().attemptId).map(row=>({attemptId:String(row.attempt_id),batchId:String(row.batch_id),createdAt:Number(row.created_at),state:'dispatch_unknown' as const})))
  const modelUnavailable=db.readTx(unconfiguredRouterRevision)!==undefined
  // Project status onto the original user bubble, including unresolved children.
  // No user text, internal error codes or session history are sent to the UI.
  const messageStates=db.readTx(tx=>tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root,i.input_id inputId,
   CASE WHEN u.batch_id IS NOT NULL THEN 'unknown' WHEN f.input_id IS NOT NULL THEN 'deferred'
    WHEN b.batch_id IS NOT NULL OR cj.job_id IS NOT NULL THEN 'responding' ELSE 'saved' END phase,
   CASE WHEN f.code IN ('router_input_budget','router_budget_exhausted','ops_physical_wire_budget_exceeded') THEN 'budget'
    WHEN f.code IN ('ops_physical_wire_unavailable','ops_physical_wire_detached','router_model_unavailable','router_provider_error') THEN 'wire'
    WHEN f.code='router_no_valid_proposal' AND EXISTS(
     SELECT 1 FROM assistant_route_batches r JOIN router_epoch_batches e ON e.batch_id=r.batch_id
      JOIN router_epochs a ON a.epoch_id=e.epoch_id JOIN rsi_context_selections s ON s.session_id=a.execution_session_id
     WHERE r.batch_id=f.batch_id AND s.recovery_generation=r.generation AND s.state='rejected'
      AND s.reason GLOB 'ops_physical_wire_unavailable*' AND json_valid(s.refs_json)
      AND json_extract(s.refs_json,'$.batchId')=r.batch_id AND json_extract(s.refs_json,'$.attemptId')=r.attempt_id
      AND json_extract(s.refs_json,'$.epochId')=e.epoch_id
      AND NOT EXISTS(SELECT 1 FROM rsi_wire_attempts w WHERE w.selection_id=s.selection_id AND w.state<>'blocked')
    ) THEN 'wire'
    WHEN f.code IN ('ops_physical_request_identity_mismatch','ops_physical_body_not_observed') THEN 'unverified'
    WHEN f.code='router_timeout' THEN 'timeout'
    WHEN f.code='router_truncated' THEN 'truncated'
    WHEN f.code IN ('router_no_valid_proposal','router_invalid_tool_result','router_invalid_tool_arguments') THEN 'incomplete'
    WHEN f.code IN ('proposal_unavailable','stored_proposal_unavailable','router_tool_result_budget') THEN 'unavailable' END reason,
   f.code failureCode,
   CASE WHEN f.code IN ('proposal_unavailable','stored_proposal_unavailable') THEN ${rejectionSql('f.batch_id')} END rejection,
   (SELECT s.reason FROM assistant_route_batches r JOIN router_epoch_batches e ON e.batch_id=r.batch_id
     JOIN router_epochs a ON a.epoch_id=e.epoch_id JOIN rsi_context_selections s ON s.session_id=a.execution_session_id
    WHERE r.batch_id=f.batch_id AND s.recovery_generation=r.generation AND s.state='rejected'
     AND json_valid(s.refs_json) AND json_extract(s.refs_json,'$.batchId')=r.batch_id
     AND json_extract(s.refs_json,'$.attemptId')=r.attempt_id AND json_extract(s.refs_json,'$.epochId')=e.epoch_id
    ORDER BY s.rowid DESC LIMIT 1) selectionReason
   FROM assistant_inputs i LEFT JOIN router_deferred_inputs f ON f.input_id=i.input_id AND f.released_at IS NULL
   LEFT JOIN assistant_route_batches b ON b.batch_id=(SELECT bi.batch_id FROM assistant_route_batch_inputs bi
    JOIN assistant_route_batches r ON r.batch_id=bi.batch_id WHERE bi.input_id=i.input_id AND r.state<>'committed' LIMIT 1)
   LEFT JOIN router_indeterminate_batches u ON u.batch_id=b.batch_id AND u.resolved_at IS NULL
   LEFT JOIN assistant_chat_jobs cj ON cj.input_id=i.input_id AND cj.state IN ('queued','running')
   WHERE ${assistantObjectScopeSql('input','i.input_id')} AND (i.state='pending_route' OR cj.job_id IS NOT NULL) ORDER BY i.rowid DESC LIMIT 100`).all(sessionId).map(row=>{
    const detail=row.failureCode==='router_tool_result_budget'?deferredDetail(String(row.failureCode),null):row.reason==='unavailable'?rejectionText(row.rejection):row.phase==='deferred'?deferredDetail(typeof row.failureCode==='string'?row.failureCode:null,typeof row.selectionReason==='string'?row.selectionReason:null):undefined
    return {root:String(row.root),inputId:String(row.inputId),phase:String(row.phase),...row.reason?{reason:String(row.reason)}:{},...detail?{detail}:{}}
   }))
  // A serialized input can exceed the envelope before a batch even exists.
  // This is a local, non-retryable status, never a synthetic model reply.
  const splitRoots=db.readTx(tx=>tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root
   FROM assistant_decisions d JOIN assistant_inputs i ON i.input_id=json_extract(d.results_json,'$[0].inputId')
   JOIN assistant_session_members m ON m.session_id=d.session_id
   WHERE d.request_key GLOB 'router-input-budget:*' AND d.request_key='router-input-budget:'||i.input_id
    AND json_extract(d.results_json,'$[0].kind')='clarify' AND ${assistantObjectScopeSql('input','i.input_id')}
    AND m.assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?)`).all(sessionId,sessionId).map(row=>String(row.root)))
  // Match historic typed decisions to their own reply delivery, never to a
  // prefix or a later answer for the same input. Preserve ambiguous records.
  // Worker and owner-command records have a durable outbox identity but do
  // not claim a Router decision. Neither those nor an unknown kind can grant
  // a receipt badge. A missing/ambiguous identity stays unverified.
  const origins=db.readTx(tx=>tx.prepare(`WITH owned AS (
   SELECT x.message_id,x.assistant_id,p.input_id,p.created_at,coalesce(i.parent_input_id,i.input_id) root,i.parent_input_id
   FROM assistant_projection_deliveries x JOIN assistant_projection_outbox p ON p.projection_id=x.projection_id
   LEFT JOIN assistant_inputs i ON i.input_id=p.input_id
   WHERE x.display_session_id=? AND p.kind='reply' AND ${assistantObjectScopeSql('projection','p.projection_id')}
    AND (p.owner_command_id IS NOT NULL OR ${assistantObjectScopeSql('input','i.input_id')})
  ), decisions AS (
   SELECT x.message_id,CASE WHEN json_extract(j.value,'$.kind')='unavailable' THEN 'status'
     WHEN json_extract(j.value,'$.kind')='clarify' AND (d.request_key='router-input-budget:'||x.input_id OR b.error='router_input_budget') THEN 'budget'
     WHEN json_extract(j.value,'$.kind')='clarify' AND x.parent_input_id IS NULL AND b.batch_id IS NOT NULL THEN 'prompt'
     WHEN json_extract(j.value,'$.kind') IN ('reply','chat','clarify','ignore') THEN 'model'
     WHEN json_extract(j.value,'$.kind')='query' OR (json_extract(j.value,'$.kind') IN ('accept','attach','revise','answer','control')
      AND EXISTS(SELECT 1 FROM assistant_task_owners o WHERE o.task_id=json_extract(j.value,'$.taskId') AND o.assistant_id=x.assistant_id))
      THEN 'receipt' ELSE 'assistant' END source
   FROM owned x JOIN assistant_decisions d ON d.created_at=x.created_at
   JOIN assistant_session_members m ON m.session_id=d.session_id AND m.assistant_id=x.assistant_id
   JOIN json_each(d.results_json) j ON json_extract(j.value,'$.inputId')=x.input_id
   LEFT JOIN assistant_route_batches b ON b.request_key=d.request_key
  ), chat_origins AS (
   SELECT x.message_id,CASE WHEN j.state='failed' THEN 'status' ELSE 'model' END source
   FROM owned x JOIN assistant_chat_jobs j ON j.message_id=x.message_id
  ) SELECT x.message_id,x.root,coalesce(c.source,d.source,'assistant') source
   FROM owned x LEFT JOIN chat_origins c ON c.message_id=x.message_id LEFT JOIN decisions d ON d.message_id=x.message_id
   GROUP BY x.message_id HAVING count(*)=1`).all(sessionId,sessionId,sessionId)
   .map(row=>({messageId:String(row.message_id),root:row.root===null?null:String(row.root),source:String(row.source)})))
  // A waiting run is not necessarily waiting on the operator. Only expose
  // an actionable question from the still-open group of the current contract.
  const waiting=db.readTx(tx=>tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root,
    CASE WHEN t.status_reason='approval_required' THEN 'approval'
     ELSE coalesce((SELECT CASE w.kind WHEN 'user_input' THEN 'question' ELSE w.kind END
      FROM task_runs r JOIN run_wait_groups g ON g.origin_run_id=r.run_id
      JOIN run_wait_members w ON w.group_id=g.group_id JOIN runtime_state s ON s.singleton=1
      WHERE r.task_id=t.id AND r.state='waiting' AND r.contract_revision=t.current_contract_revision
       AND r.generation=s.recovery_generation AND s.recovery_quarantine=0 AND g.closed_at IS NULL
       AND w.state='open' AND (w.deadline_at IS NULL OR w.deadline_at>?)
       AND (w.kind<>'user_input' OR EXISTS(SELECT 1 FROM run_questions q WHERE q.task_id=t.id AND q.run_id=r.run_id
        AND q.wait_id=w.wait_id AND q.question_id=w.target_ref AND q.version=w.target_version AND q.state='pending'
        AND q.contract_revision=t.current_contract_revision AND q.generation=s.recovery_generation))
      ORDER BY (w.kind='user_input') DESC,w.rowid LIMIT 1),'pending') END reason
   FROM tasks t JOIN assistant_inputs i ON i.task_id=t.id
   WHERE t.status='waiting_user' AND t.control_intent='run' AND ${assistantObjectScopeSql('task','t.id')}
    AND ${assistantObjectScopeSql('input','i.input_id')}
    AND i.rowid=(SELECT max(rowid) FROM assistant_inputs WHERE task_id=t.id)
   ORDER BY i.rowid DESC LIMIT 100`).all(Date.now(),sessionId,sessionId).map(row=>({root:String(row.root),reason:String(row.reason)})))
  const undelivered=projections.has(sessionId)?[]:db.readTx(tx=>tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root
   FROM assistant_projection_outbox p LEFT JOIN assistant_inputs i ON i.input_id=p.input_id
   WHERE p.kind='reply' AND ${assistantObjectScopeSql('projection','p.projection_id')} AND NOT EXISTS
   (SELECT 1 FROM assistant_projection_deliveries x WHERE x.projection_id=p.projection_id AND x.display_session_id=? AND x.projected_at IS NOT NULL) ORDER BY p.rowid DESC LIMIT 100`).all(sessionId,sessionId))
  const reviewFiles=db.readTx(tx=>[...new Set(origins.flatMap(o=>(o.source==='prompt'||o.source==='model')&&o.root?[o.root]:[]))].flatMap(root=>reviewChoices(tx,sessionId,root)))
  const deliveries=db.readTx(tx=>{
   const mapDelivery=(row:Record<string,unknown>)=>{
    const inherited=row.inherited?JSON.parse(String(row.inherited)):{}
    const quoteRefs=Array.isArray(inherited.targetRefs)?(inherited.targetRefs as unknown[]).filter((x):x is string=>typeof x==='string'):[]
    let targetRefs=row.targets!=='[]'?JSON.parse(String(row.targets)) as string[]:[]
    // Direct answers, configuration and read-only tasks have no remote operation
    // rows; inherit their asset targets from the anchored task/input text so a
    // follow-up quote keeps the same structured target set.
    if(!targetRefs.length){
     const anchor=String(row.requirements??row.inputContent??'').slice(0,4000)
     if(anchor)targetRefs=tx.prepare(`SELECT object_ref FROM ops_assets WHERE kind IN ('node','pod','switch','accelerator') AND (instr(?,display_name)>0 OR instr(?,object_ref)>0) ORDER BY display_name,object_ref LIMIT 40`).all(anchor,anchor).map(x=>String(x.object_ref))
    }
    targetRefs=[...new Set([...quoteRefs,...targetRefs])]
    const {requirements:_requirements,inputContent:_inputContent,taskCode,...rest}=row
    return {...rest,...(typeof taskCode==='string'&&taskCode?{taskCode}:{}),sessionId,questionMessageId:row.assignmentId?reportMessageId(String(row.assignmentId)):undefined,
     inherited:{...inherited,...row.connectionId?{connectionId:row.connectionId,clusterScope:row.clusterScope}:{},...targetRefs.length?{targetRefs}:{}}}
   }
   const decided=tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root,json_extract(j.value,'$.kind') kind,t.id taskId,tc.task_code taskCode,t.requirements requirements,
    t.status taskStatus,t.status_reason taskStatusReason,t.control_intent taskControlIntent,
    coalesce(i.fragment_content,json_extract(tr.payload_json,'$.content'),'') inputContent,
    (SELECT q.question_id FROM run_questions q WHERE q.task_id=t.id AND q.state='pending' ORDER BY rowid DESC LIMIT 1) questionId,
    (SELECT a.assignment_id FROM run_questions q JOIN run_assignments a ON a.run_id=q.run_id WHERE q.task_id=t.id AND q.state='pending' ORDER BY q.rowid DESC,a.rowid DESC LIMIT 1) assignmentId,
    (SELECT json_group_array(DISTINCT m.object_ref) FROM ops_operations op JOIN ops_hold_members m ON op.operation_id=m.operation_id WHERE op.task_id=t.id) targets,
    (SELECT c.id FROM ops_operations op JOIN mcp_connections c ON c.id=op.provider_id WHERE op.task_id=t.id ORDER BY op.updated_at DESC LIMIT 1) connectionId,
    (SELECT c.cluster_scope FROM ops_operations op JOIN mcp_connections c ON c.id=op.provider_id WHERE op.task_id=t.id ORDER BY op.updated_at DESC LIMIT 1) clusterScope,
    json_extract(tr.payload_json,'$.replyTo') inherited
    FROM assistant_decisions d JOIN json_each(d.results_json) j JOIN assistant_inputs i ON i.input_id=json_extract(j.value,'$.inputId')
    JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id
    LEFT JOIN tasks t ON t.id=json_extract(j.value,'$.taskId')
    LEFT JOIN task_codes tc ON tc.task_id=t.id
    WHERE ${assistantObjectScopeSql('input','i.input_id')} ORDER BY d.created_at DESC LIMIT 500`).all(sessionId).map(mapDelivery)
   const direct=tx.prepare(`SELECT coalesce(i.parent_input_id,i.input_id) root, 'followup' kind, t.id taskId, tc.task_code taskCode,
    t.requirements requirements, t.status taskStatus, t.status_reason taskStatusReason, t.control_intent taskControlIntent,
    coalesce(i.fragment_content,json_extract(tr.payload_json,'$.content'),'') inputContent,
    (SELECT q.question_id FROM run_questions q WHERE q.task_id=t.id AND q.state='pending' ORDER BY rowid DESC LIMIT 1) questionId,
    (SELECT a.assignment_id FROM run_questions q JOIN run_assignments a ON a.run_id=q.run_id WHERE q.task_id=t.id AND q.state='pending' ORDER BY q.rowid DESC,a.rowid DESC LIMIT 1) assignmentId,
    (SELECT json_group_array(DISTINCT m.object_ref) FROM ops_operations op JOIN ops_hold_members m ON op.operation_id=m.operation_id WHERE op.task_id=t.id) targets,
    (SELECT c.id FROM ops_operations op JOIN mcp_connections c ON c.id=op.provider_id WHERE op.task_id=t.id ORDER BY op.updated_at DESC LIMIT 1) connectionId,
    (SELECT c.cluster_scope FROM ops_operations op JOIN mcp_connections c ON c.id=op.provider_id WHERE op.task_id=t.id ORDER BY op.updated_at DESC LIMIT 1) clusterScope,
    json_extract(tr.payload_json,'$.replyTo') inherited
    FROM assistant_inputs i
    JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id
    JOIN tasks t ON t.id=i.task_id
    LEFT JOIN task_codes tc ON tc.task_id=t.id
    WHERE ${assistantObjectScopeSql('input','i.input_id')}
     AND i.admission_state='assigned' AND i.task_id IS NOT NULL
     AND NOT EXISTS (
      SELECT 1 FROM assistant_decisions d JOIN json_each(d.results_json) j
      WHERE json_extract(j.value,'$.inputId')=i.input_id
     )
    ORDER BY i.created_at DESC LIMIT 200`).all(sessionId).map(mapDelivery)
   return [...decided,...direct]
  })
  return {items,pendingCount,deferredCount,unresolvedAttempts,modelUnavailable,messageStates,deliveries,origins,waiting,splitRoots,...reviewFiles.length?{reviewFiles}:{},
   deliveryPending:undelivered.length>0,deliveryRoots:undelivered.flatMap(row=>typeof row.root==="string"?[row.root]:[]),...items.length===limit?{nextCursor:items[0]!.projectionId}:{}}
 }
 async function projectBatch(sessionId:string,items:AssistantProjection[],generation:number){
  if(!inbox||closed)return false
  authority(sessionId)
  let session=ctx.sessions.get(SessionId(sessionId))
  if(!session){
   const resolved=await ctx.sessionController.resolveAgent(SessionId(sessionId))
   if('error' in resolved)throw Error('assistant_projection_writer_unavailable')
   session=resolved.agent.session
  }
  if(session.id!==sessionId||session.inheritedEventCount!==0)throw Error('assistant_projection_writer_unavailable')
  const writer=session,byId=new Map(items.map(p=>[p.messageId,p])),byProjection=new Map(items.map(p=>[p.projectionId,p]))
  // Only a committed snapshot query can promote its frozen title to a
  // heading. A quoted string in a conversational reply stays Markdown.
  const {labels,attachmentsByMsg}=db.readTx(tx=>{
   const query=tx.prepare("SELECT 1 FROM assistant_intents WHERE derived_input_id=? AND kind='query' AND state='committed'")
   const hasAttachmentsTable=Boolean(tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get())
   const triggerStmt=tx.prepare('SELECT t.payload_json FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id WHERE i.input_id=?')
   const result=new Map<string,string>()
   const attResult=new Map<string,TimelineAttachment[]>()
   for(const item of items){
    const label=item.kind==='reply'&&item.inputId&&/^「([^「」\r\n]{1,512})」(?=\S)/u.exec(item.content)?.[1]
    if(label&&query.get(item.inputId))result.set(item.messageId,label)
    if(hasAttachmentsTable&&item.kind==='input'&&item.inputId){
     const row=triggerStmt.get(item.inputId) as {payload_json?:unknown}|undefined
     if(typeof row?.payload_json==='string'){
      try{
       const payload=JSON.parse(row.payload_json) as {artifactIds?:unknown}
       const ids=Array.isArray(payload.artifactIds)?payload.artifactIds.filter((x):x is string=>typeof x==='string'&&x.length>0):[]
       if(ids.length>0){
        const found=tx.prepare(`SELECT artifact_id,native_attachment_id,filename,mime_type,size_bytes FROM assistant_attachments WHERE artifact_id IN (${ids.map(()=>'?').join(',')}) AND status!='deleted'`).all(...ids) as Array<Record<string,unknown>>
        const byArtifact=new Map(found.map(r=>[String(r.artifact_id),{
         attachmentId:String(r.native_attachment_id),
         name:String(r.filename),
         mimeType:String(r.mime_type||'application/octet-stream'),
         bytes:Number(r.size_bytes),
        }]))
        const ordered=ids.map(aid=>byArtifact.get(aid)).filter((x):x is TimelineAttachment=>Boolean(x))
        if(ordered.length>0)attResult.set(item.messageId,ordered)
       }
      }catch{/* ignore malformed payload_json */}
     }
    }
   }
   return {labels:result,attachmentsByMsg:attResult}
  })
  const seen=new Set<AssistantProjection>(),conflicts=new Set<AssistantProjection>()
  let edge:typeof writer.seq|undefined
  // Look up both raw keys even for a malformed record. A renderer can ignore
  // that record, but appending a second one would make the source ambiguous.
  const scan=async(rechecks=3):Promise<void>=>{
   const end=writer.seq
   if(end===edge)return
   for(const e of await writer.readEvents(edge,end)){
    if(String(e.type)!=='plugin:cluskit/assistant-output'||!e.data||typeof e.data!=='object')continue
    const raw=e.data as {messageId?:unknown;projectionId?:unknown}
    const m=typeof raw.messageId==='string'?byId.get(raw.messageId):undefined
    const p=typeof raw.projectionId==='string'?byProjection.get(raw.projectionId):undefined
    if(m&&m===p&&!seen.has(m)&&e.ignorable===true&&sameOutput(m,e.data,labels.get(m.messageId),attachmentsByMsg.get(m.messageId)))seen.add(m)
    else{if(m)conflicts.add(m);if(p)conflicts.add(p)}
   }
   edge=end
   // A confirmation card may have appended to this same embedded writer
   // during readEvents. Scan each new range for both collision keys before
   // live() rechecks the exact edge. No second writer or delivery attempt.
   if(db.controlPlane?.role==='embedded'&&rechecks>0&&writer.seq!==edge){
    authority(sessionId)
    if(closed||ctx.sessions.get(SessionId(sessionId))!==writer||db.getRuntimeState().recovery_generation!==generation)
     throw Error('assistant_projection_writer_unavailable')
    return scan(rechecks-1)
   }
  }
  const live=()=>{
   authority(sessionId)
   if(closed||writer.seq!==edge||ctx.sessions.get(SessionId(sessionId))!==writer||db.getRuntimeState().recovery_generation!==generation)
    throw Error('assistant_projection_writer_unavailable')
  }
  await scan()
  for(const item of items){
   live()
   if(conflicts.has(item))continue
   const itemAttachments=attachmentsByMsg.get(item.messageId)
   const data:TimelineItem={...labels.has(item.messageId)?{sourceLabel:labels.get(item.messageId)}:{},projectionId:item.projectionId,messageId:item.messageId,inputId:item.inputId,...item.ownerCommandId===undefined?{}:{ownerCommandId:item.ownerCommandId},kind:item.kind,content:item.content,...itemAttachments?.length?{attachments:itemAttachments}:{}}
   if(!seen.has(item))appendPluginRecord(writer,'plugin:cluskit/assistant-output',data)
   if(!await ctx.sessions.flush(writer))throw Error('assistant_projection_not_persisted')
   await scan()
   live()
   if(conflicts.has(item))continue
   if(!seen.has(item))throw Error('assistant_projection_not_persisted')
   inbox.markProjected(item.projectionId,item.messageId,{sessionId,generation})
  }
  return conflicts.size>0
 }
 function project(sourceSessionId:string):Promise<void>{
  // Trusted workers keep their original source Session after a display move.
  // Only the current display receives new native presentation records.
  const sessionId=db.readTx(tx=>displaySessionIn(tx,sourceSessionId))
  const previous=projections.get(sessionId)
  if(previous)return previous
  const work=(async()=>{
   // Keep projection ownership separate from Router ownership. A cold-open
   // and an admitted input can request the same replay concurrently.
   if(!inbox||closed)return
   authority(sessionId)
   const generation=Number(db.getRuntimeState().recovery_generation)
   let from=0,conflict=false
   while(!closed){
    const through=db.readTx(tx=>Number(tx.prepare('SELECT coalesce(max(rowid),0) n FROM assistant_projection_outbox WHERE '+assistantObjectScopeSql('projection','projection_id')).get(sessionId)!.n))
    if(through<=from)break
    const page:{from:number;through:number;after?:string}={from,through}
    while(!closed){
     const items=inbox.outbox(sessionId,20,page)
     if(!items.length)break
     if(await projectBatch(sessionId,items,generation))conflict=true
     page.after=items.at(-1)!.projectionId
     if(items.length<20)break
    }
    // A concurrent admission may have an earlier wall-clock timestamp. Its
    // rowid is new; never retry a conflicting row within this drain.
    from=through
   }
   if(conflict)throw Error('assistant_projection_conflict')
  })().finally(()=>{projections.delete(sessionId)})
  projections.set(sessionId,work)
  return work
 }
 const chatWorkers=installAssistantChatWorkers(ctx,{onOutput:sessionId=>{void project(sessionId).catch(()=>{})}})
 const cognitive=installAssistantRouter(ctx,{project,onChatQueued:sessionId=>chatWorkers.wake(sessionId)})
 const wake=(sessionId:string)=>{cognitive.wake(sessionId);chatWorkers.wake(sessionId)}
 function admit(q:Parameters<NonNullable<typeof inbox>['admit']>[0]){
  if(!inbox)throw Error('assistant_admission_unavailable')
  authority(q.sessionId)
  // Persist the input first. A native conversation default is not an assistant role selection.
  const receipt=inbox.admit(q,unconfiguredRouterRevision)
  try{db.writeTx(tx=>seedPolicy(tx,undefined,Date.now()))}
  catch{ctx.logger.warn('Cluskit input is saved; model policy could not be initialized')}
  void project(q.sessionId).catch(()=>{})
  if(!receipt.duplicate)wake(q.sessionId)
  return receipt
 }
 ctx.effect(()=>()=>{closed=true})
 function retry(input:string|RouterControlCommand){
  const sessionId=typeof input==='string'?input:input.sessionId
  authority(sessionId)
  if(typeof input!=='string'){
   const receipt=db.router!.submitControl(input)
   cognitive.wake(sessionId,{immediate:true})
   return receipt
  }
  // The legacy embedded action is unambiguous only for a single failure.
  // Queue that exact preview so arrivals before the pump cannot be swept in.
  const preview=db.router?.controlPreview({sessionId,kind:'retry'})
  if(preview&&preview.inputIds.length>1)throw Error('router_command_preview_required')
  if(preview?.inputIds.length)db.router!.submitControl({...preview,requestKey:randomUUID()})
  cognitive.wake(sessionId,{immediate:true})
  return {state:cognitive.eligible?'queued':'unavailable'}
 }
 return {admit,timeline,wake,project,router:cognitive,chatWorkers,retry,async whenIdle(){await Promise.allSettled([...projections.values()]);await cognitive.whenIdle();await chatWorkers.whenIdle();await Promise.allSettled([...projections.values()])}}
}
