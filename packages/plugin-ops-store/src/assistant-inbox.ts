import {TaskFlowStore,type ConditionExpr,type TaskFlowNodeKind} from './task-flows.ts'
export interface AssistantQuote {quoteTier:1|2;quoteMessageId?:string;quoteExcerpt?:string;questionId?:string;taskId?:string;connectionId?:string;clusterScope?:string;targetRefs?:string[]}
import {discoveryDraftsIn,discoveryScope,discoveryTurn,draftDescription,resolveDiscoveryScope} from './discovery-drafts.ts'
import {DISCOVERY_MAX_TARGETS} from './limits.ts'
import {businessIntent,domainToTaskKind,type BusinessIntent} from './business-intent.ts'
import {trustedProjectionSql} from './public-history.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {OpsDatabase,Row,Sql} from './db.ts'
import {taskMessageIn,answerRuntimeQuestionIn,enqueueRunIn,retireInputRunsIn,taskCompletionPolicy} from './task-runs.ts'
import {assertAssistantDisplayIn,assertLogicalSourceIn,assertTaskAssistantIn,assertMaterialAssistantIn,assistantObjectScopeSql,sameAssistantIn,currentAssistantIn,stampAssistantObjectIn} from './assistant-identity.ts'
import {issueReadPlanWorkMandateIn} from './action-authority.ts'
import {TaskControl,type Intent} from './control.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export interface AssistantAdmission {
 sessionId:string;clientMessageId:string;content:string;taskId?:string;replyTo?:AssistantQuote;referenceTaskId?:string;threadKey?:string;
 expectedRevision?:number;expectedControlRevision?:number;materialIds?:readonly string[];artifactIds?:readonly string[]
}
export type AdmissionState='pending_route'|'assigned'|'readonly'
export interface AdmissionReceipt {admissionId:string;triggerId:string;inputId:string;state:AdmissionState;taskId?:string;duplicate:boolean}
export interface AssistantInput {
 inputId:string;admissionId:string;triggerId:string;sessionId:string;content:string;
 state:string;taskId?:string;replyTo?:AssistantQuote;referenceTaskId?:string;threadKey?:string;materialIds:string[];artifactIds?:string[];createdAt:number
 priorOwnership:{taskId:string;status:string;controlIntent:string;releaseReason:string|null}[]
 parentInputId?:string;intentId?:string;originSpan?:{start:number;end:number}
}
export type AssistantDecisionKind='answer'|'reply'|'chat'|'accept'|'attach'|'query'|'control'|'revise'|'clarify'|'ignore'|'unavailable'
export interface ChatJob {
 jobId:string;sessionId:string;inputId:string;intentId?:string;messageId:string;
 userContent:string;history:{role:'user'|'assistant';text:string}[];
 modelRef:string;policyRevision:number;generation:number;state:'queued'|'running'|'completed'|'failed'|'cancelled';
 errorCode?:string;replyText?:string;createdAt:number;updatedAt:number;completedAt?:number
}
export interface AssistantIntentDecision {
 kind:AssistantDecisionKind;quote:string;span?:{start:number;end:number};
 business?:BusinessIntent;benchmarkDraft?:true;questionId?:string;expectedVersion?:number;
 title?:string;reply?:string;taskId?:string;expectedRevision?:number;expectedControlRevision?:number;
 materialIds?:readonly string[];targets?:readonly string[];planFirst?:true;intakeKind?:'config_check'|'seed_capture'|'template_bind';benchmarkProfile?:string;readAttachment?:true;clusterScope?:string;querySnapshotId?:string;controlIntent?:Intent;requirements?:string;
 nodeKey?:string;dependsOn?:readonly string[];nodeKind?:'task'|'condition_branch'|'approval_gate';conditionExpr?:string
}
export interface AssistantFragment {proposal:AssistantIntentDecision;start:number;end:number}
export type AssistantDecision=({inputId:string;kind:AssistantDecisionKind;intents?:never}&Omit<AssistantIntentDecision,'quote'|'span'|'kind'>&{quote?:string;span?:{start:number;end:number}})|{inputId:string;intents:readonly AssistantIntentDecision[];kind?:never}
// Identifies the rejected member only after its entire transaction rolls back.
export class AssistantEntryError extends Error {
 readonly inputId:string
 constructor(inputId:string,cause:unknown){
  super(cause instanceof Error?cause.message:'invalid_assistant_decision',{cause})
  this.inputId=inputId
 }
}
export interface AssistantCommit {sessionId:string;requestKey:string;decisions:readonly AssistantDecision[]}
export interface DecisionResult {inputId:string;kind:AssistantDecisionKind;taskId?:string;intentId?:string;parentInputId?:string;revision?:number;controlRevision?:number}
export interface AssistantProjection {
 projectionId:string;sessionId:string;sourceSessionId?:string;messageId:string;content:string;kind:'input'|'reply';inputId:string|null;ownerCommandId?:string;createdAt:number
}
export type AssistantQueryResolverIn=(d:Sql,q:{sessionId:string;requestKey:string;snapshotId:string;referenceTaskId?:string;refresh?:boolean})=>{reply:string}
export type BenchmarkIntakeIn=(d:Sql,q:{sessionId:string;inputId:string;quote:string;targets?:readonly string[];benchmarkProfile?:string})=>string|undefined
// A unique open question may be answered inline only when the owner is plainly
// answering it. A new standalone request must never be hijacked by that wait.
export function isIndependentNewGoal(text:string){
 return /(?:帮我|帮忙|请|麻烦|给我)\s*(?:查|查看|查下|查一下|看|看看|看下|排查|诊断|分析|检查|发现|扫描|纳管|配置|修改|更新|重启|停止|取消|执行|创建|跑|压测|部署|修复|处理)|为什么|怎么回事|什么原因|怎么解决|怎么排查/u.test(text.trim())
}
export function inlineAnswerQuestions<T extends {taskId:string}>(_text:string,questions:readonly T[],referenceTaskId?:string):T[]{
 if(referenceTaskId)return questions.filter(q=>q.taskId===referenceTaskId)
 return questions.length===1?[...questions]:[]
}
const digest=(v:string)=>createHash('sha256').update(v).digest('hex')
const conditionKinds=['anomaly','healthy','has_failures','all_succeeded','field_equals'] as const
type ConditionKind=(typeof conditionKinds)[number]
function parseConditionExpr(raw:string|undefined,fallbackFrom:string):ConditionExpr|null{
 const value=raw?.trim()
 if(!value)return null
 try{
  const parsed=JSON.parse(value) as unknown
  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
   const obj=parsed as Record<string,unknown>
   const kind=String(obj.kind??'')
   if((conditionKinds as readonly string[]).includes(kind)){
    const from=typeof obj.fromNodeKey==='string'&&obj.fromNodeKey.trim()?obj.fromNodeKey.trim():fallbackFrom
    if(kind==='field_equals'){
     const field=typeof obj.field==='string'?obj.field.trim():''
     if(!field)return null
     return {kind:'field_equals',fromNodeKey:from,field,...(obj.equals!==undefined?{equals:obj.equals}:{})}
    }
    return {kind:kind as ConditionKind,fromNodeKey:from}
   }
  }
 }catch{}
 const aliases:Record<string,ConditionKind>={
  anomaly:'anomaly',异常:'anomaly',healthy:'healthy',正常:'healthy',
  has_failures:'has_failures',failed:'has_failures',有失败:'has_failures',
  all_succeeded:'all_succeeded',allsucceeded:'all_succeeded',全部成功:'all_succeeded',
  field_equals:'field_equals',equals:'field_equals',
 }
 const head=value.split(/[:=]/)[0]?.trim()??''
 const kind=aliases[head.toLowerCase()]
 if(!kind)return null
 if(kind==='field_equals'){
  const rest=value.slice(head.length).replace(/^[:=]+/,'').trim()
  const sep=rest.indexOf('=')
  const field=(sep>=0?rest.slice(0,sep):rest.split(':')[0]??'').trim()
  if(!field)return null
  const rawEquals=sep>=0?rest.slice(sep+1):rest.split(':').slice(1).join(':')
  let equals:unknown=rawEquals.trim()
  try{equals=JSON.parse(String(equals))}catch{}
  return {kind:'field_equals',fromNodeKey:fallbackFrom,field,equals}
 }
 const rest=value.slice(head.length).replace(/^[\s:=]+/,'').replace(/^\(/u,'').replace(/\)$/u,'').trim()
 return {kind,fromNodeKey:rest||fallbackFrom}
}
function canonical(value:unknown,depth=0):unknown {
 if(depth>12)throw Error('invalid_assistant_decision')
 if(value===null||typeof value==='string'||typeof value==='boolean')return value
 if(typeof value==='number'){if(!Number.isFinite(value))throw Error('invalid_assistant_decision');return value}
 if(Array.isArray(value))return value.map(v=>canonical(v,depth+1))
 if(value&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value)))return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v,depth+1)]))
 throw Error('invalid_assistant_decision')
}
const key=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=256&&!/[\u0000-\u001f\u007f]/u.test(s)
function requireKey(s:unknown){if(!key(s))throw Error('invalid_assistant_input')}
function bounded(s:unknown,max:number){if(typeof s!=='string'||!s.trim()||Buffer.byteLength(s)>max||s.includes('\u0000'))throw Error('invalid_assistant_input');return s}
/** Pure source validation shared by native Router proposal correction and commit.
 * Offsets are UTF-16 indices into this exact candidate content, never the parent
 * Trigger's offsets. No SQL, version preflight, mutation or acceptance occurs. */
export function validateAssistantFragments(content:string,intents:readonly AssistantIntentDecision[]):AssistantFragment[]{
 bounded(content,48*1024)
 if(!Array.isArray(intents)||!intents.length||intents.length>16)throw Error('assistant_intent_limit')
 const ranges=intents.map(proposal=>{
  bounded(proposal.quote,48*1024)
  const start=proposal.span?.start??content.indexOf(proposal.quote),end=proposal.span?.end??start+proposal.quote.length
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>content.length||content.slice(start,end)!==proposal.quote||!proposal.span&&content.indexOf(proposal.quote,start+1)!==-1)throw Error('assistant_intent_span_mismatch')
  const splitsSurrogate=(at:number)=>at>0&&at<content.length&&content.charCodeAt(at-1)>=0xd800&&content.charCodeAt(at-1)<=0xdbff&&content.charCodeAt(at)>=0xdc00&&content.charCodeAt(at)<=0xdfff
  if(splitsSurrogate(start)||splitsSurrogate(end))throw Error('assistant_intent_span_mismatch')
  return {proposal,start,end}
 }).sort((a,b)=>a.start-b.start)
 let cursor=0
 for(const range of ranges){if(range.start<cursor||!/^[\s，,。.;；:：!?！？、]*$/u.test(content.slice(cursor,range.start)))throw Error('assistant_intent_coverage');cursor=range.end}
 if(!/^[\s，,。.;；:：!?！？、]*$/u.test(content.slice(cursor)))throw Error('assistant_intent_coverage')
 return ranges
}
function session(d:Sql,id:string){assertAssistantDisplayIn(d,id)}
function live(d:Sql){if(d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)throw Error('recovery_quarantine')}
function target(d:Sql,sessionId:string,id:string,revision?:number,control?:number){
 requireKey(id)
 const t=assertTaskAssistantIn(d,sessionId,id)
 if(!t)throw Error('assistant_task_scope_denied')
 if(!Number.isSafeInteger(revision)||!Number.isSafeInteger(control)||t.revision!==revision||t.control_revision!==control)throw Error('stale_task_revision')
 return t
}
// This exact owner reference stops local progression only. Keep model text,
// generic calls in the same session, and other tasks out of the receipt.
function linkedStopReceiptIn(d:Sql,taskId:string){
 const local='仅停止了本地推进，未发送远端取消。'
 const op=d.prepare(`SELECT max(effect_state IN ('prepared','dispatched','unknown')) pending FROM ops_operations WHERE task_id=?`).get(taskId)
 const suffix=op?.pending===1?'该任务仍有待核对的操作，请按原请求核对。':
  op?.pending===0?'该任务有历史操作记录，请在任务详情中核对实际结果。':''
 // The reviewed DCU gateway keys by the original owner trigger (called
 // inputId there), not by the Worker fragment, the latest display or name.
 const source=d.prepare(`SELECT i.trigger_id,i.session_id FROM task_runs r JOIN assistant_inputs i ON i.input_id=r.cause_ref
  WHERE r.task_id=? AND i.task_id=r.task_id AND r.cause_kind='admission'
  AND NOT EXISTS (SELECT 1 FROM assistant_inputs other JOIN task_runs sibling ON sibling.cause_ref=other.input_id
   WHERE other.trigger_id=i.trigger_id AND sibling.task_id<>r.task_id AND sibling.cause_kind='admission') LIMIT 2`).all(taskId)
 let evidence=suffix?'':'未发现该任务的设备查询回执，无法确认是否已发出。'
 if(source.length===1){
  const {trigger_id:inputId,session_id:sessionId}=source[0]!
  const key='assistant-bench-info:'+digest(JSON.stringify(canonical({sessionId,inputId})))
  const calls=d.prepare(`SELECT status,outcome_unknown,truncated,archive_rel_path FROM mcp_connection_calls
   WHERE session_id=? AND native_call_id=? AND tool_name='bench_info' LIMIT 2`).all(sessionId!,key)
  const call=calls[0]
  if(calls.length>1||call?.outcome_unknown===1||call?.status==='timeout')evidence='该任务的 DCU 查询结果未确认，请按原请求核对。'
  else if(call)evidence=call.status==='ok'&&call.truncated===0&&call.archive_rel_path?
   '该任务曾收到 DCU 查询回执。':'该任务的 DCU 查询没有可确认的结果。'
 }
 return local+evidence+suffix
}
function input(r:Row):AssistantInput {
 const p=JSON.parse(String(r.payload_json)) as AssistantAdmission
 return {inputId:String(r.input_id),admissionId:String(r.admission_id),triggerId:String(r.trigger_id),sessionId:String(r.session_id),content:typeof r.fragment_content==='string'?r.fragment_content:p.content,
 ...p.replyTo?{replyTo:p.replyTo}:{},...p.referenceTaskId?{referenceTaskId:p.referenceTaskId}:{},...p.threadKey?{threadKey:p.threadKey}:{},
 state:String(r.state),...(typeof r.task_id==='string'?{taskId:r.task_id}:{}),materialIds:typeof r.fragment_material_ids_json==='string'?JSON.parse(r.fragment_material_ids_json) as string[]:[...(p.materialIds??[])],...(Array.isArray(p.artifactIds)&&p.artifactIds.length>0?{artifactIds:[...p.artifactIds]}:{}),createdAt:Number(r.created_at),priorOwnership:[],
 ...typeof r.parent_input_id==='string'?{parentInputId:r.parent_input_id}: {},
 ...typeof r.intent_id==='string'?{intentId:r.intent_id,originSpan:{start:Number(r.span_start),end:Number(r.span_end)}}:{}}
}
const selectInput='SELECT i.*,t.payload_json,intent.intent_id,intent.span_start,intent.span_end FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id LEFT JOIN assistant_intents intent ON intent.derived_input_id=i.input_id'
function receipt(r:Row,duplicate:boolean):AdmissionReceipt{const original=JSON.parse(String(r.payload_json)) as AssistantAdmission;return {admissionId:String(r.admission_id),triggerId:String(r.trigger_id),inputId:String(r.input_id),state:r.admission_state as AdmissionState,...original.taskId?{taskId:original.taskId}:{},duplicate}}
const projection=(r:Row):AssistantProjection=>({projectionId:String(r.projection_id),sessionId:String(r.session_id),messageId:String(r.message_id),content:String(r.content),kind:r.kind as AssistantProjection['kind'],inputId:typeof r.input_id==='string'?r.input_id:null,...typeof r.owner_command_id==='string'?{ownerCommandId:r.owner_command_id}:{},createdAt:Number(r.created_at)})
function enqueue(d:Sql,sid:string,id:string,kind:'input'|'reply',content:string,now:number,messageId:string=randomUUID()){
 d.prepare('INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at) VALUES(?,?,?,?,?,?,?)')
  .run(randomUUID(),sid,id,messageId,kind,content,now)
}
function own(d:Sql,id:string,t:Row,now:number){
 d.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','assigned',?,?,?)")
  .run(id,t.id!,t.revision!,t.control_revision!,now)
 d.prepare("UPDATE assistant_inputs SET state='assigned',task_id=?,updated_at=? WHERE input_id=?").run(t.id!,now,id)
}
function handedBackTo(d:Sql,inputId:string,taskId:string){
 return Boolean(d.prepare(`WITH RECURSIVE ancestors(input_id,parent_input_id) AS (
  SELECT input_id,parent_input_id FROM assistant_inputs WHERE input_id=?
  UNION ALL SELECT i.input_id,i.parent_input_id FROM assistant_inputs i JOIN ancestors a ON i.input_id=a.parent_input_id)
  SELECT 1 FROM ancestors a JOIN assistant_input_ownership o ON o.input_id=a.input_id
  WHERE o.task_id=? AND o.mode='own' AND o.state IN ('handback','released') LIMIT 1`).get(inputId,taskId))
}
export function beginAssistantRouteIn(d:Sql,q:{sessionId:string;inputIds:readonly string[];routeRef:string;policyRevision:number;manifest:unknown},now:number){
 const {sessionId,inputIds,routeRef,policyRevision,manifest}=q
 if(!Array.isArray(inputIds)||!inputIds.length||inputIds.length>16||new Set(inputIds).size!==inputIds.length||!Number.isSafeInteger(policyRevision)||policyRevision<0)throw Error('invalid_assistant_batch')
 inputIds.forEach(requireKey);bounded(routeRef,900)
 const json=JSON.stringify(manifest);bounded(json,64*1024);assertLogicalSourceIn(d,sessionId);live(d)
 for(const id of inputIds)if(!d.prepare("SELECT 1 FROM assistant_inputs i WHERE i.input_id=? AND "+assistantObjectScopeSql('input','i.input_id')+" AND i.state='pending_route' AND NOT EXISTS(SELECT 1 FROM assistant_route_batch_inputs bi JOIN assistant_route_batches b ON b.batch_id=bi.batch_id WHERE bi.input_id=i.input_id AND b.state<>'committed')").get(id,sessionId))throw Error('assistant_input_not_pending')
 const batchId=randomUUID(),attemptId=randomUUID(),requestKey='router:'+batchId,generation=d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation!
 d.prepare("INSERT INTO assistant_route_batches(batch_id,attempt_id,request_key,session_id,route_ref,policy_revision,generation,manifest_json,state,created_at) VALUES(?,?,?,?,?,?,?,?,'prepared',?)").run(batchId,attemptId,requestKey,sessionId,routeRef,policyRevision,generation,json,now)
 inputIds.forEach((id,i)=>d.prepare('INSERT INTO assistant_route_batch_inputs VALUES(?,?,?)').run(batchId,id,i))
 return {batchId,attemptId,requestKey,generation:Number(generation)}
}

/** Business input is durable independently of DSH Session writers and LLM availability. */
export class AssistantInbox {
 private readonly db:Store
 private readonly now:()=>number
 private readonly queryResolver:AssistantQueryResolverIn|undefined
 constructor(db:Store,now=Date.now,queryResolver?:AssistantQueryResolverIn){this.db=db;this.now=now;this.queryResolver=queryResolver}
 // An unavailable role is recorded under the same write lock as admission.
 // No provider attempt or charge is made. Changing policy cannot release it.
 private holdIn(d:Sql,sessionId:string,inputIds:string[],revision:number,now:number){
  const code='router_model_not_selected'
  const batch=beginAssistantRouteIn(d,{sessionId,inputIds,routeRef:'local:unconfigured',policyRevision:revision,manifest:{inputIds}},now)
  d.prepare("UPDATE assistant_route_batches SET state='result_stored',error=?,result_at=? WHERE batch_id=?").run(code,now,batch.batchId)
  d.prepare("UPDATE assistant_route_batches SET state='committed',committed_at=? WHERE batch_id=?").run(now,batch.batchId)
  for(const id of inputIds)d.prepare(`INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at) VALUES(?,?,?,?,?)
   ON CONFLICT(input_id) DO UPDATE SET batch_id=excluded.batch_id,code=excluded.code,created_at=excluded.created_at,released_at=NULL`).run(id,sessionId,batch.batchId,code,now)
 }
 holdUnconfigured(sessionId:string,inputIds:string[],policy:(d:Sql)=>number|undefined){
  this.db.writeTx(d=>{const revision=policy(d);if(revision!==undefined)this.holdIn(d,sessionId,inputIds,revision,this.now())})
 }
 admit(q:AssistantAdmission,unconfigured?:(d:Sql)=>number|undefined,beforeNew?:(d:Sql)=>void):AdmissionReceipt {
  requireKey(q.sessionId);requireKey(q.clientMessageId);bounded(q.content,48*1024)
  const ids=q.materialIds??[]
  if(!Array.isArray(ids)||ids.length>4||new Set(ids).size!==ids.length)throw Error('invalid_assistant_input')
  ids.forEach(requireKey)
  const artifactIds=q.artifactIds??[]
  if(!Array.isArray(artifactIds)||artifactIds.length>8||new Set(artifactIds).size!==artifactIds.length)throw Error('invalid_assistant_input')
  artifactIds.forEach(requireKey)
  if(q.taskId===undefined&&(q.expectedRevision!==undefined||q.expectedControlRevision!==undefined))throw Error('invalid_assistant_input')
  if(q.referenceTaskId!==undefined){requireKey(q.referenceTaskId);if(q.taskId!==undefined)throw Error('invalid_assistant_input')}
  if(q.threadKey!==undefined){requireKey(q.threadKey);if(q.taskId!==undefined||q.referenceTaskId!==undefined||q.threadKey.length>128)throw Error('invalid_assistant_input')}
  const canonical=JSON.stringify({sessionId:q.sessionId,clientMessageId:q.clientMessageId,content:q.content,...q.replyTo?{replyTo:q.replyTo}:{},...q.referenceTaskId?{referenceTaskId:q.referenceTaskId}:{},...q.threadKey?{threadKey:q.threadKey}:{},...q.taskId===undefined?{}:{taskId:q.taskId,expectedRevision:q.expectedRevision,expectedControlRevision:q.expectedControlRevision},materialIds:ids,...(artifactIds.length?{artifactIds}:{})})
  const hash=digest(canonical),now=this.now()
  const result=this.db.writeTx(d=>{
   session(d,q.sessionId)
   const sid='assistant:'+q.sessionId
   const hasIntents=String(d.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='assistant_inputs'").get()?.sql).includes('parent_input_id')
   const previous=d.prepare('SELECT t.*,i.* FROM assistant_triggers t JOIN assistant_inputs i ON i.trigger_id=t.trigger_id WHERE t.source_id=? AND t.event_id=?'+(hasIntents?' AND i.parent_input_id IS NULL':'')).get(sid,q.clientMessageId)
   if(previous){
    if(previous.payload_digest===hash)return {receipt:receipt(previous,true)}
    d.prepare('INSERT INTO assistant_input_conflicts VALUES(?,?,?,?,?) ON CONFLICT(trigger_id,payload_digest) DO NOTHING').run(randomUUID(),previous.trigger_id!,hash,canonical,now)
    return {conflict:true}
   }
   // A lost ACK must still resolve to the existing receipt while the daemon is down.
   beforeNew?.(d)
   for(const id of ids)assertMaterialAssistantIn(d,q.sessionId,id)
   const replyTask=q.replyTo?.taskId?assertTaskAssistantIn(d,q.sessionId,q.replyTo.taskId):undefined
   const referenceTask=q.referenceTaskId?assertTaskAssistantIn(d,q.sessionId,q.referenceTaskId):undefined
   const referencedTerminal=Boolean((replyTask&&(replyTask.status==='completed'||replyTask.status==='cancelled'))||(referenceTask&&(referenceTask.status==='completed'||referenceTask.status==='cancelled')))
   const t=q.taskId===undefined?undefined:target(d,q.sessionId,q.taskId,q.expectedRevision,q.expectedControlRevision)
   // Follow-ups against a finished referenced/quoted task degrade to the main
   // assistant instead of being rejected as a read-only dead end. Only an
   // explicit taskId ownership pointer keeps the legacy readonly carriage.
   const terminalTask=!!t&&(t.status==='completed'||t.status==='cancelled')
   // Any anchored follow-up (quote/thread/reference) to a finished task degrades
   // to a Tier 2 contextual continuation instead of a read-only dead end.
   const anchored=Boolean(q.replyTo||q.referenceTaskId||q.threadKey)
   const degradedFinished=terminalTask&&(referencedTerminal||anchored)
   const readonly=terminalTask&&!degradedFinished
   const state:AdmissionState=t?readonly?'readonly':degradedFinished?'pending_route':'assigned':'pending_route'
   d.prepare("INSERT INTO assistant_sources(source_id,session_id,kind,actor,created_at) VALUES(?,?,'owner_ui','owner',?) ON CONFLICT(source_id) DO NOTHING").run(sid,q.sessionId,now)
   if(d.prepare('SELECT enabled FROM assistant_sources WHERE source_id=?').get(sid)?.enabled!==1)throw Error('assistant_source_disabled')
   const ownerTask=degradedFinished?undefined:t
   const thread=ownerTask?'task:'+ownerTask.id:q.threadKey?'chat:'+q.threadKey:'timeline:'+q.sessionId
   d.prepare('INSERT INTO assistant_threads(thread_id,source_id,task_id) VALUES(?,?,?) ON CONFLICT(thread_id) DO NOTHING').run(thread,sid,ownerTask?.id??null)
   d.prepare('UPDATE assistant_threads SET sequence=sequence+1 WHERE thread_id=?').run(thread)
   const sequence=d.prepare('SELECT sequence FROM assistant_threads WHERE thread_id=?').get(thread)!.sequence!
   const trigger=randomUUID(),id=randomUUID(),admission=randomUUID()
   d.prepare('INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,?,?)').run(trigger,sid,q.clientMessageId,hash,canonical,thread,sequence,now)
   d.prepare('INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,task_id,state,admission_state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,admission,trigger,q.sessionId,ownerTask?.id??null,state,state,now,now)
   const revision=ownerTask?undefined:unconfigured?.(d)
   if(revision!==undefined)this.holdIn(d,q.sessionId,[id],revision,now)
   if(ownerTask&&!readonly)own(d,id,ownerTask,now)
   if(ownerTask&&!readonly&&ownerTask.control_intent==='run'&&ownerTask.status==='active'&&d.prepare('SELECT 1 FROM task_runs WHERE task_id=? LIMIT 1').get(ownerTask.id!))enqueueRunIn(d,{taskId:String(ownerTask.id),causeKind:'task_input',causeRef:id,causeVersion:1,stage:'followup',inputIds:[id]},now)
   enqueue(d,q.sessionId,id,'input',q.content,now)
   if(readonly)enqueue(d,q.sessionId,id,'reply','该任务已结束，本条消息已保存为只读追问；新的工作需要重新委托。',now)
   d.prepare('UPDATE assistant_sources SET cursor=cursor+1 WHERE source_id=?').run(sid)
   return {receipt:{admissionId:admission,triggerId:trigger,inputId:id,state,...ownerTask?{taskId:String(ownerTask.id)}:{},duplicate:false}}
  })
  if(result.conflict)throw Error('assistant_event_conflict')
  return result.receipt!
 }
 get(admissionId:string):AssistantInput|undefined {requireKey(admissionId);return this.db.readTx(d=>{const r=d.prepare(selectInput+' WHERE i.admission_id=? AND i.parent_input_id IS NULL').get(admissionId);return r?input(r):undefined})}
 assertCanRebind(sessionId:string){this.db.readTx(d=>{session(d,sessionId);live(d)})}
 pending(sessionId:string,limit=16):AssistantInput[] {
  return this.pendingInputs(sessionId,limit,false)
 }
 pendingForRouter(sessionId:string,limit=16):AssistantInput[] {
  return this.pendingInputs(sessionId,limit,true)
 }
 private pendingInputs(sessionId:string,limit:number,excludeDeferred:boolean):AssistantInput[] {
  if(!Number.isSafeInteger(limit)||limit<1||limit>16)throw Error('invalid_assistant_page')
  return this.db.readTx(d=>{(excludeDeferred?assertLogicalSourceIn:assertAssistantDisplayIn)(d,sessionId);return d.prepare(selectInput+" WHERE "+assistantObjectScopeSql('input','i.input_id')+" AND i.state='pending_route' AND NOT EXISTS(SELECT 1 FROM assistant_route_batch_inputs bi JOIN assistant_route_batches b ON b.batch_id=bi.batch_id WHERE bi.input_id=i.input_id AND b.state<>'committed')"+(excludeDeferred?" AND NOT EXISTS(SELECT 1 FROM router_deferred_inputs defer WHERE defer.input_id=i.input_id AND defer.released_at IS NULL)":"")+" ORDER BY i.created_at,i.rowid LIMIT ?").all(sessionId,limit).map(r=>({...input(r),priorOwnership:d.prepare(`SELECT o.task_id,t.status,t.control_intent,o.release_reason FROM assistant_input_ownership o JOIN tasks t ON t.id=o.task_id
    WHERE o.input_id=? ORDER BY o.updated_at DESC,o.task_id LIMIT 8`).all(r.input_id!).map(o=>({taskId:String(o.task_id),status:String(o.status),controlIntent:String(o.control_intent),releaseReason:typeof o.release_reason==='string'?o.release_reason:null}))}))})
 }
 beginRoute(sessionId:string,inputIds:readonly string[],routeRef:string,policyRevision:number,manifest:unknown){
  return this.db.writeTx(d=>beginAssistantRouteIn(d,{sessionId,inputIds,routeRef,policyRevision,manifest},this.now()))
 }
 storeRouteResult(attemptId:string,rawText:string,error?:string){
  requireKey(attemptId)
  if(typeof rawText!=='string'||Buffer.byteLength(rawText)>128*1024||error!==undefined&&(typeof error!=='string'||Buffer.byteLength(error)>2048))throw Error('invalid_assistant_result')
  return this.db.writeTx(d=>{
   const row=d.prepare('SELECT * FROM assistant_route_batches WHERE attempt_id=?').get(attemptId)
   if(!row)throw Error('assistant_attempt_not_found')
   if(row.state!=='prepared'){if(row.raw_text!==rawText||row.error!==(error??null))throw Error('assistant_result_conflict');return}
   d.prepare("UPDATE assistant_route_batches SET state='result_stored',raw_text=?,error=?,result_at=? WHERE attempt_id=? AND state='prepared'").run(rawText,error??null,this.now(),attemptId)
  })
 }
 routeResults(sessionId:string){return this.db.readTx(d=>{
  assertLogicalSourceIn(d,sessionId)
  return d.prepare("SELECT * FROM assistant_route_batches WHERE session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?)) AND state='result_stored' ORDER BY created_at,batch_id LIMIT 16").all(sessionId).map(r=>({batchId:String(r.batch_id),attemptId:String(r.attempt_id),requestKey:String(r.request_key),generation:Number(r.generation),rawText:String(r.raw_text),error:typeof r.error==='string'?r.error:null,
   inputIds:d.prepare('SELECT input_id FROM assistant_route_batch_inputs WHERE batch_id=? ORDER BY ordinal').all(r.batch_id!).map(x=>String(x.input_id))}))
 })}
 // request_key identifies one immutable decision, including after a crash
 // between storing the Router result and committing it. A compound decision
 // still allocates a separate ID for every independent output.
 replyMessageId(requestKey:string){
  const hex=digest('assistant:reply:'+requestKey)
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-')
 }
 commit(q:AssistantCommit,benchmarkIntake?:BenchmarkIntakeIn){
  requireKey(q.requestKey)
  if(!Array.isArray(q.decisions)||!q.decisions.length||q.decisions.length>16||new Set(q.decisions.map(x=>x.inputId)).size!==q.decisions.length)throw Error('invalid_assistant_decision')
  const hash=digest(JSON.stringify(canonical(q.decisions))),legacyHash=digest(JSON.stringify(q.decisions)),now=this.now()
  // Proposals survive validation/application failure. A rejected proposal and
  // its unavailable fallback remain separate immutable observations.
  const raw=JSON.stringify(q);bounded(raw,128*1024)
  this.db.writeTx(d=>{assertLogicalSourceIn(d,q.sessionId);if(!d.prepare('SELECT 1 FROM assistant_decision_proposals WHERE session_id=? AND request_key=? AND params_digest=?').get(q.sessionId,q.requestKey,hash))d.prepare('INSERT INTO assistant_decision_proposals VALUES(?,?,?,?,?,?)').run(randomUUID(),q.sessionId,q.requestKey,hash,raw,now)})
  return this.db.writeTx(d=>{
   assertLogicalSourceIn(d,q.sessionId)
   const prior=d.prepare('SELECT * FROM assistant_decisions WHERE request_key=?').get(q.requestKey)
   if(prior){if(prior.params_digest!==hash&&prior.params_digest!==legacyHash||!sameAssistantIn(d,String(prior.session_id),q.sessionId))throw Error('request_key_conflict');return {decisionId:String(prior.decision_id),results:JSON.parse(String(prior.results_json)) as DecisionResult[],duplicate:true}}
   live(d)
   const batch=d.prepare('SELECT * FROM assistant_route_batches WHERE request_key=?').get(q.requestKey)
   if(batch){
    const ids=d.prepare('SELECT input_id FROM assistant_route_batch_inputs WHERE batch_id=? ORDER BY ordinal').all(batch.batch_id!).map(r=>String(r.input_id))
    if(!sameAssistantIn(d,String(batch.session_id),q.sessionId)||batch.state!=='result_stored'||ids.length!==q.decisions.length||ids.some(id=>!q.decisions.some(x=>x.inputId===id)))throw Error('assistant_batch_conflict')
    const revision=d.prepare('SELECT revision FROM model_routing_policies WHERE is_active_assistant=0 AND policy_id=?').get('cluskit-assistant-pending')?.revision??d.prepare('SELECT revision FROM model_routing_policies WHERE is_active_assistant=1').get()?.revision??0
    const unavailableOnly=q.decisions.every(x=>x.intents?x.intents.every(i=>i.kind==='unavailable'):x.kind==='unavailable')
    if(batch.policy_revision!==revision&&!unavailableOnly)throw Error('model_policy_revision_conflict')
    if(batch.generation!==d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation&&!unavailableOnly)throw Error('stale_recovery_generation')
   }
   const results:DecisionResult[]=[],decisionId=randomUUID(),acceptedChoices=new Map<string,AssistantIntentDecision>()
   const replies:{sid:string;inputId:string;taskId:string|undefined;content:string;messageId:string|undefined}[]=[]
   const chatJobs:{jobId:string;sid:string;inputId:string;intentId:string|undefined;messageId:string;userContent:string;historyJson:string;modelRef:string;policyRevision:number;generation:number}[]=[]
   let expanded=0
   for(const entry of q.decisions){
    try{
    requireKey(entry.inputId)
    const r=d.prepare(selectInput+' WHERE i.input_id=? AND '+assistantObjectScopeSql('input','i.input_id')).get(entry.inputId,q.sessionId)
    if(!r)throw Error('assistant_input_not_pending')
    const frozen=d.prepare("SELECT b.request_key FROM assistant_route_batch_inputs i JOIN assistant_route_batches b ON b.batch_id=i.batch_id WHERE i.input_id=? AND b.state<>'committed'").get(entry.inputId)
    if(frozen&&frozen.request_key!==q.requestKey)throw Error('assistant_batch_conflict')
    const original=input(r),legacy=!entry.intents
    const terminalReference=Boolean(original.referenceTaskId&&(()=>{const row=d.prepare('SELECT status FROM tasks WHERE id=? AND '+assistantObjectScopeSql('task','id')).get(original.referenceTaskId,String(r.session_id));return row&&(row.status==='completed'||row.status==='cancelled')})())
    const allowed=new Set(['inputId','intents','kind','quote','span','title','reply','taskId','expectedRevision','expectedControlRevision','materialIds','targets','planFirst','intakeKind','benchmarkProfile','readAttachment','clusterScope','querySnapshotId','controlIntent','requirements','business','benchmarkDraft','questionId','expectedVersion','nodeKey','dependsOn','nodeKind','conditionExpr'])
    if(Object.keys(entry).some(k=>!allowed.has(k)))throw Error('invalid_assistant_decision')
    if(entry.intents&&Object.keys(entry).some(k=>k!=='inputId'&&k!=='intents'))throw Error('invalid_assistant_decision')
    const proposals:readonly AssistantIntentDecision[]=entry.intents??[{...entry,quote:original.content}]
    if(!proposals.length||proposals.length>16||(expanded+=proposals.length)>32)throw Error('assistant_intent_limit')
    if(r.parent_input_id!==null&&r.parent_input_id!==undefined&&proposals.length!==1)throw Error('assistant_intent_split_conflict')
    for(const proposal of proposals){
     if(Object.keys(proposal).some(k=>!allowed.has(k))||Object.hasOwn(proposal,'intents'))throw Error('invalid_assistant_decision')
     if(entry.intents&&Object.hasOwn(proposal,'inputId')||proposal.span&&Object.keys(proposal.span).some(k=>k!=='start'&&k!=='end'))throw Error('invalid_assistant_decision')
    }
    const ranges=validateAssistantFragments(original.content,proposals)
    if(r.parent_input_id===null||r.parent_input_id===undefined){
     const existing=d.prepare('SELECT span_start,span_end FROM assistant_intents WHERE parent_input_id=? ORDER BY span_start').all(entry.inputId)
     if(existing.length&&(existing.length!==ranges.length||existing.some((e,i)=>e.span_start!==ranges[i]!.start||e.span_end!==ranges[i]!.end)))throw Error('assistant_intent_split_conflict')
    }
     for(const range of ranges){
     let choice=range.proposal
     // Presentation-only leftovers (old models attach `title` to chat/reply)
     // are ignored instead of rejecting an otherwise valid intent.
     if(choice.kind!=='accept'&&choice.title!==undefined){const {title:_ignored,...rest}=choice;choice=rest as AssistantIntentDecision}
     const business=businessIntent(choice.business)
    if(business&&choice.kind!=='accept')throw Error('invalid_business_intent')
    if(!['answer','reply','chat','accept','attach','query','control','revise','clarify','ignore','unavailable'].includes(choice.kind))throw Error('invalid_assistant_decision')
    if(choice.kind!=='answer'&&(choice.questionId!==undefined||choice.expectedVersion!==undefined))throw Error('invalid_assistant_decision')
    if(original.referenceTaskId&&(choice.kind==='accept'||choice.taskId!==undefined&&choice.taskId!==original.referenceTaskId)&&!terminalReference)throw Error('assistant_reference_mismatch')
    if(choice.kind==='reply'){
     if(Object.keys(choice).some(k=>!['inputId','kind','quote','span','reply'].includes(k)))throw Error('invalid_assistant_decision')
     bounded(choice.reply,256*1024)
    }
    if(choice.kind==='chat'){
     if(Object.keys(choice).some(k=>!['inputId','kind','quote','span'].includes(k)))throw Error('invalid_assistant_decision')
     if((original.referenceTaskId&&!terminalReference)||original.materialIds.length)throw Error('invalid_assistant_decision')
    }
    if(choice.nodeKey!==undefined||choice.dependsOn!==undefined||choice.nodeKind!==undefined||choice.conditionExpr!==undefined){
     if(choice.kind!=='accept')throw Error('invalid_assistant_decision')
     if(choice.nodeKey!==undefined)requireKey(choice.nodeKey)
     if(choice.dependsOn!==undefined){
      if(!Array.isArray(choice.dependsOn)||choice.dependsOn.length>16||new Set(choice.dependsOn).size!==choice.dependsOn.length)throw Error('invalid_assistant_decision')
      for(const dep of choice.dependsOn)requireKey(dep)
     }
     if(choice.nodeKind!==undefined&&!['task','condition_branch','approval_gate'].includes(choice.nodeKind))throw Error('invalid_assistant_decision')
     if(choice.conditionExpr!==undefined&&(typeof choice.conditionExpr!=='string'||!choice.conditionExpr.trim()||Buffer.byteLength(choice.conditionExpr)>4096))throw Error('invalid_assistant_decision')
    }
    const materialIds=[...(choice.materialIds??(legacy||typeof r.parent_input_id==='string'||proposals.length===1?original.materialIds:[]))]
    if(new Set(materialIds).size!==materialIds.length||materialIds.some(id=>!original.materialIds.includes(id)))throw Error('material_scope_denied')
    let actualId=entry.inputId,intentId:string|undefined,intent:Row|undefined
    if(typeof r.parent_input_id==='string'){
     intent=d.prepare('SELECT * FROM assistant_intents WHERE derived_input_id=?').get(entry.inputId)
     if(!intent||range.start!==0||range.end!==original.content.length||intent.quote!==choice.quote||intent.material_ids_json!==JSON.stringify(materialIds))throw Error('assistant_intent_split_conflict')
     intentId=String(intent.intent_id)
    }else if(!(legacy&&choice.kind==='unavailable')){
     intentId='intent-'+digest(entry.inputId+':'+range.start+':'+range.end)
     actualId=legacy?entry.inputId:'intent-input-'+digest(intentId)
     intent=d.prepare('SELECT * FROM assistant_intents WHERE intent_id=?').get(intentId)
     if(intent&&(intent.quote!==choice.quote||intent.material_ids_json!==JSON.stringify(materialIds)||intent.derived_input_id!==actualId))throw Error('assistant_intent_split_conflict')
     if(!intent){
      if(r.state!=='pending_route')throw Error('assistant_input_not_pending')
      if(!legacy)d.prepare("INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,state,admission_state,created_at,updated_at,parent_input_id,fragment_content,fragment_material_ids_json) VALUES(?,?,?,?,'pending_route','pending_route',?,?,?,?,?)").run(actualId,'intent-admission-'+digest(intentId),r.trigger_id!,r.session_id!,now,now,entry.inputId,choice.quote,JSON.stringify(materialIds))
      d.prepare("INSERT INTO assistant_intents VALUES(?,?,?,?,?,?,?,?,'pending',NULL,?,NULL)").run(intentId,entry.inputId,actualId,range.start,range.end,choice.quote,JSON.stringify(materialIds),choice.kind,now)
     }
    }
    const current=d.prepare(selectInput+' WHERE i.input_id=?').get(actualId)!
    if(intent?.state==='committed'&&current.state!=='pending_route'){
     const latest=d.prepare("SELECT result_json FROM assistant_intent_decisions WHERE intent_id=? AND disposition='committed' ORDER BY rowid DESC LIMIT 1").get(intentId!)
     results.push(JSON.parse(String(latest?.result_json??intent.result_json)) as DecisionResult);continue
    }
    if(current.state!=='pending_route')throw Error('assistant_input_not_pending')
    if(intent?.state==='committed'){
     const owners=d.prepare("SELECT state FROM assistant_input_ownership WHERE input_id=? AND mode='own'").all(actualId)
     if(!owners.length||owners.some(o=>o.state!=='released'&&o.state!=='handback'))throw Error('assistant_intent_not_handed_back')
    }
    if(['answer','accept','attach','control','revise'].includes(choice.kind)&&d.prepare(`WITH RECURSIVE ancestors(input_id,parent_input_id) AS (SELECT input_id,parent_input_id FROM assistant_inputs WHERE input_id=? UNION ALL SELECT i.input_id,i.parent_input_id FROM assistant_inputs i JOIN ancestors a ON i.input_id=a.parent_input_id) SELECT 1 FROM ancestors a JOIN source_input_origins o ON o.input_id=a.input_id LIMIT 1`).get(actualId))throw Error('source_observation_not_mandate')
    if(choice.reply!==undefined)bounded(choice.reply,256*1024)
    if((choice.kind==='accept'||choice.kind==='attach')&&d.prepare(`WITH RECURSIVE ancestors(input_id,parent_input_id) AS (
     SELECT input_id,parent_input_id FROM assistant_inputs WHERE input_id=? UNION ALL SELECT i.input_id,i.parent_input_id FROM assistant_inputs i JOIN ancestors a ON i.input_id=a.parent_input_id)
     SELECT 1 FROM ancestors a JOIN assistant_input_ownership o ON o.input_id=a.input_id JOIN tasks t ON t.id=o.task_id
     WHERE o.state='released' AND o.release_reason='task_ended' AND t.status='cancelled' AND t.control_intent='stop' LIMIT 1`).get(actualId))throw Error('assistant_stopped_input_requires_new_event')
    let taskId:string|undefined
    let reply=choice.reply,revision:number|undefined,controlRevision:number|undefined
    const discoveryDraftEligible=!batch&&legacy&&q.requestKey==='discovery-draft:'+actualId&&choice.kind==='reply'
    const turn=discoveryDraftEligible&&
     !original.parentInputId&&!original.referenceTaskId&&!original.taskId&&!materialIds.length&&
     d.prepare(`SELECT 1 FROM assistant_triggers tr JOIN assistant_sources s USING(source_id)
      WHERE tr.trigger_id=? AND s.source_id=? AND s.enabled=1 AND s.kind='owner_ui' AND s.actor='owner'`).get(original.triggerId,'assistant:'+q.sessionId)?discoveryTurn(original.content):undefined
    if(turn){
     const drafts=discoveryDraftsIn(d,q.sessionId),scope=discoveryScope(original.content)
     const matches=drafts.filter(t=>!scope.pods.length||scope.pods.length===1&&t.pods.includes(scope.pods[0]!))
     const otherOpen=!scope.pods.length&&!/发现/.test(original.content)&&d.prepare(`SELECT 1 FROM tasks t WHERE ${assistantObjectScopeSql('task','t.id')}
      AND t.status NOT IN ('completed','cancelled') AND t.id<>? LIMIT 1`).get(q.sessionId,drafts[0]?.id??'')
     const selected=matches.length===1&&!otherOpen?matches[0]:undefined
     if(turn==='create'){
      const reusableDiscovery=d.prepare(`SELECT t.id,t.revision,t.control_revision FROM tasks t
       JOIN discovery_scan_leases l ON (l.plan_id='once:'||t.id OR instr(l.request_key,t.id)>0)
       JOIN discovery_candidates c ON c.batch_id=l.lease_id AND c.status IN ('ready','conflict')
       WHERE ${assistantObjectScopeSql('task','t.id')} AND t.task_kind='discovery' AND t.status IN ('waiting_user','active')
       GROUP BY t.id ORDER BY l.settled_at DESC,t.updated_at DESC LIMIT 1`).get(r.session_id!)
      if(reusableDiscovery){
       taskId=String(reusableDiscovery.id)
       d.prepare("UPDATE tasks SET status='waiting_user',status_reason='discovery_result',updated_at=? WHERE id=?").run(now,taskId)
       own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
       choice={kind:'accept',quote:original.content}
       reply=reply??'已复用现有发现批次，请核对纳管确认卡完成入库。'
      }else{
       const body=JSON.stringify({oneTimeDraft:true,business:{domain:'discovery',intent:'prepare',workMode:'draft'},requirements:original.content,acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:[]})
       taskId=randomUUID()
       d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at)
        VALUES(?,?,'discovery',?,?,'waiting_user','input_required',?,?)`).run(taskId,q.sessionId,'一次性资产发现 '+scope.pods.join('、'),original.content,now,now)
       stampAssistantObjectIn(d,'task',taskId,assertAssistantDisplayIn(d,q.sessionId).assistantId)
       d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(taskId,1,1,digest(body),body,now)
       own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
       choice={kind:'accept',quote:original.content}
       reply=draftDescription(original.content)
      }
     }else if(!selected){
      reply='请指定要处理的发现事项：'+drafts.slice(0,8).map(t=>draftDescription(t.requirements)).join('；')
     }else{
      taskId=selected.id
      if(turn==='cancel'){
       TaskControl.controlIn(d,taskId,'stop',selected.controlRevision,original.content,now)
       reply='已取消这份发现草案，没有发起扫描。'
      }else if(turn==='revise'){
       const requirements=[...selected.pods,original.content].join(' ')
       if(scope.invalid||!scope.targets.length)reply='目标范围不明确，原草案未修改。'
       else{
        TaskControl.reviseIn(d,taskId,{expectedRevision:selected.revision,expectedControlRevision:selected.controlRevision,requirements},now)
        d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required' WHERE id=?").run(taskId)
        reply=draftDescription(requirements)
       }
      }else reply=draftDescription(selected.requirements)
     }
    }else if(choice.kind==='accept'&&d.prepare(`WITH RECURSIVE ancestors(input_id,parent_input_id) AS (
     SELECT input_id,parent_input_id FROM assistant_inputs WHERE input_id=? UNION ALL SELECT i.input_id,i.parent_input_id FROM assistant_inputs i JOIN ancestors a ON i.input_id=a.parent_input_id)
     SELECT 1 FROM ancestors a JOIN assistant_input_ownership o ON o.input_id=a.input_id
     WHERE o.mode='own' AND o.state='handback' GROUP BY o.task_id LIMIT 1 OFFSET 1`).get(actualId)){
     choice={kind:'clarify',quote:choice.quote}
     reply='这条消息已被多个任务退回。请指定接收任务，或重新说明要做的事。'
    }else if(choice.benchmarkDraft!==undefined){
     if(!batch||legacy||choice.kind!=='accept'||choice.benchmarkDraft!==true||materialIds.length||!benchmarkIntake)throw Error('invalid_benchmark_intake')
     const source=d.prepare("SELECT s.kind,s.actor FROM assistant_sources s JOIN assistant_triggers t ON t.source_id=s.source_id WHERE t.trigger_id=?").get(r.trigger_id!)
     if(source?.kind!=='owner_ui'||source.actor!=='owner')throw Error('action_owner_input_required')
     const sessionId=assertLogicalSourceIn(d,q.sessionId).displaySessionId
     const bTargets=Array.isArray(choice.targets)?choice.targets.map(t=>String(t).trim()).filter(Boolean):undefined
     const bProfile=typeof choice.benchmarkProfile==='string'&&choice.benchmarkProfile.trim()?choice.benchmarkProfile.trim():undefined
     taskId=benchmarkIntake(d,{sessionId,inputId:actualId,quote:choice.quote,...(bTargets?.length?{targets:bTargets}:{}),...(bProfile?{benchmarkProfile:bProfile}:{})})
     if(taskId){
      const task=d.prepare("SELECT * FROM tasks WHERE id=? AND session_id=? AND task_kind='benchmark' AND status='waiting_user'").get(taskId,sessionId)
      if(!task)throw Error('invalid_benchmark_intake')
      stampAssistantObjectIn(d,'task',taskId,assertAssistantDisplayIn(d,sessionId).assistantId)
      own(d,actualId,task,now)
      reply='已生成基准草案，尚未执行。请核对预演卡并确认。'
     }else{
      // V3 rule: Single/multi-item ad-hoc benchmarks do NOT require a published benchmark_profiles entry.
      // Fall through to a normal accept task in domain='benchmark' so the Worker runs directly (L1 MCP → L2 Skill → L3 AI confirm).
      const title=bounded(choice.title??(bProfile?`即席测试 · ${bProfile}`:'即席基准测试'),512)
      const resolvedKind='benchmark'
      const targets=bTargets
      const contractMeta={
       ...(targets?.length?{targets}:{}),
       ...(choice.planFirst===true?{planFirst:true}:{}),
       ...(bProfile?{benchmarkProfile:bProfile}:{}),
       adHocBenchmark:true,
      }
      const adHocBusiness=business??{domain:'benchmark' as const,intent:'execute' as const,workMode:'instant' as const}
      const body=JSON.stringify({oneTimeDraft:false,business:adHocBusiness,requirements:choice.quote,...contractMeta,acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:materialIds})
      taskId=randomUUID()
      const completionPolicy=taskCompletionPolicy({business:adHocBusiness,title,requirements:choice.quote,taskKind:resolvedKind})
      const hasCompletionPolicy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completion_policy')
      if(hasCompletionPolicy)d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,completion_policy,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,completionPolicy,now,now)
      else d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,now,now)
      stampAssistantObjectIn(d,'task',taskId,assertLogicalSourceIn(d,String(r.session_id)).assistantId)
      d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(taskId,1,1,digest(body),body,now)
      own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
      if(Array.isArray(original.artifactIds)&&original.artifactIds.length>0&&d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()){
       const bind=d.prepare('UPDATE assistant_attachments SET task_id=COALESCE(task_id,?) WHERE artifact_id=?')
       for(const aid of original.artifactIds)if(typeof aid==='string'&&aid.length>0)bind.run(taskId,aid)
      }
      enqueueRunIn(d,{taskId,causeKind:'admission',causeRef:actualId,causeVersion:1,stage:'initial',inputIds:[actualId]},now)
      reply='未匹配已发布基准方案，已按无基线即席测试建任务并派发执行（结果标注「无基线标准 · 仅实测」）。'
     }
    }else if(choice.kind==='accept'){
     const title=bounded(choice.title,512)
     const resolvedKind=domainToTaskKind(business?.domain)
     const targets=Array.isArray(choice.targets)?choice.targets.map(t=>String(t).trim()).filter(Boolean):undefined
     if(targets&&targets.length>DISCOVERY_MAX_TARGETS)throw Error('invalid_assistant_decision')
     const contractMeta={
      ...(targets?.length?{targets}:{}),
      ...(choice.planFirst===true?{planFirst:true}:{}),
      ...(choice.intakeKind!==undefined?{intakeKind:choice.intakeKind}:{}),
      ...(choice.readAttachment===true?{readAttachment:true}:{}),
      ...(typeof choice.clusterScope==='string'&&choice.clusterScope.trim()?{clusterScope:choice.clusterScope.trim()}:{}),
      ...(typeof choice.benchmarkProfile==='string'&&choice.benchmarkProfile.trim()?{benchmarkProfile:choice.benchmarkProfile.trim()}:{}),
     }
     // V2 Patch 2 (AC91): Reuse existing unexpired discovery task with pending candidates (single-task 2-stage loop, zero rescan).
     const reusableDiscovery=resolvedKind==='discovery'?d.prepare(`SELECT t.id,t.revision,t.control_revision FROM tasks t
      JOIN discovery_scan_leases l ON (l.plan_id='once:'||t.id OR instr(l.request_key,t.id)>0)
      JOIN discovery_candidates c ON c.batch_id=l.lease_id AND c.status IN ('ready','conflict')
      WHERE ${assistantObjectScopeSql('task','t.id')} AND t.task_kind='discovery' AND t.status IN ('waiting_user','active')
      GROUP BY t.id ORDER BY l.settled_at DESC,t.updated_at DESC LIMIT 1`).get(r.session_id!):undefined
     if(reusableDiscovery){
      taskId=String(reusableDiscovery.id)
      d.prepare("UPDATE tasks SET status='waiting_user',status_reason='discovery_result',updated_at=? WHERE id=?").run(now,taskId)
      own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
      if(Array.isArray(original.artifactIds)&&original.artifactIds.length>0&&d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()){
       const bind=d.prepare('UPDATE assistant_attachments SET task_id=COALESCE(task_id,?) WHERE artifact_id=?')
       for(const aid of original.artifactIds)if(typeof aid==='string'&&aid.length>0)bind.run(taskId,aid)
      }
      reply=reply??'已复用现有发现批次，请核对纳管确认卡完成入库。'
     }else if(resolvedKind==='discovery'){
      const body=JSON.stringify({oneTimeDraft:true,business:business??{domain:'discovery',intent:'prepare',workMode:'draft'},requirements:choice.quote,...contractMeta,acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:materialIds})
      taskId=randomUUID()
      const completionPolicy=taskCompletionPolicy({business:business??null,title,requirements:choice.quote,taskKind:resolvedKind})
      const hasCompletionPolicy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completion_policy')
      if(hasCompletionPolicy)d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,completion_policy,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,completionPolicy,now,now)
      else d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,now,now)
      stampAssistantObjectIn(d,'task',taskId,assertLogicalSourceIn(d,String(r.session_id)).assistantId)
      d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(taskId,1,1,digest(body),body,now)
      own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
      if(Array.isArray(original.artifactIds)&&original.artifactIds.length>0&&d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()){
       const bind=d.prepare('UPDATE assistant_attachments SET task_id=COALESCE(task_id,?) WHERE artifact_id=?')
       for(const aid of original.artifactIds)if(typeof aid==='string'&&aid.length>0)bind.run(taskId,aid)
      }
      enqueueRunIn(d,{taskId,causeKind:'admission',causeRef:actualId,causeVersion:1,stage:'initial',inputIds:[actualId]},now)
      if(choice.reply!==undefined||(batch&&q.decisions.length>1)||batch&&ranges.length>1)reply='已创建任务，等待处理。'
     }else{
      const body=JSON.stringify({oneTimeDraft:false,business,requirements:choice.quote,...contractMeta,acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:materialIds})
      taskId=randomUUID()
      const completionPolicy=taskCompletionPolicy({business:business??null,title,requirements:choice.quote,taskKind:resolvedKind})
      const hasCompletionPolicy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completion_policy')
      if(hasCompletionPolicy)d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,completion_policy,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,completionPolicy,now,now)
      else d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES(?,?,?,?,?,'active','queued',?,?)").run(taskId,r.session_id!,resolvedKind,title,choice.quote,now,now)
      stampAssistantObjectIn(d,'task',taskId,assertLogicalSourceIn(d,String(r.session_id)).assistantId)
      d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(taskId,1,1,digest(body),body,now)
      own(d,actualId,d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!,now)
      if(Array.isArray(original.artifactIds)&&original.artifactIds.length>0&&d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()){
       const bind=d.prepare('UPDATE assistant_attachments SET task_id=COALESCE(task_id,?) WHERE artifact_id=?')
       for(const aid of original.artifactIds)if(typeof aid==='string'&&aid.length>0)bind.run(taskId,aid)
      }
      enqueueRunIn(d,{taskId,causeKind:'admission',causeRef:actualId,causeVersion:1,stage:'initial',inputIds:[actualId]},now)
      if(choice.reply!==undefined||(batch&&q.decisions.length>1)||batch&&ranges.length>1)reply='已创建任务，等待处理。'
     }
    }else if(choice.kind==='attach'){
     const t=target(d,q.sessionId,choice.taskId!,choice.expectedRevision,choice.expectedControlRevision)
     if(t.status==='completed'||t.status==='cancelled')throw Error('terminal_task')
     if(handedBackTo(d,actualId,String(t.id)))throw Error('assistant_handback_reassignment')
     taskId=String(t.id);own(d,actualId,t,now)
     if(Array.isArray(original.artifactIds)&&original.artifactIds.length>0&&d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()){
      const bind=d.prepare('UPDATE assistant_attachments SET task_id=COALESCE(task_id,?) WHERE artifact_id=?')
      for(const aid of original.artifactIds)if(typeof aid==='string'&&aid.length>0)bind.run(taskId,aid)
     }
     if(t.control_intent==='run'&&t.status==='active'&&d.prepare('SELECT 1 FROM task_runs WHERE task_id=? LIMIT 1').get(taskId))enqueueRunIn(d,{taskId,causeKind:'task_input',causeRef:actualId,causeVersion:1,stage:'followup',inputIds:[actualId]},now)
     if(batch||choice.reply!==undefined)reply='已保存补充材料。'
    }else if(choice.kind==='control'){
     const t=target(d,q.sessionId,choice.taskId!,choice.expectedRevision,choice.expectedControlRevision)
     if(!choice.controlIntent||!['run','pause','stop'].includes(choice.controlIntent))throw Error('invalid_task_intent')
     const changed=TaskControl.controlIn(d,String(t.id),choice.controlIntent,Number(t.control_revision),choice.quote,now)
     taskId=String(t.id);revision=Number(changed.revision);controlRevision=Number(changed.control_revision)
     reply=choice.controlIntent==='stop'&&original.referenceTaskId===taskId?linkedStopReceiptIn(d,taskId):
      ({run:'已恢复任务推进。',pause:'已暂停任务推进。',stop:'已停止任务推进。'} as const)[choice.controlIntent]
    }else if(choice.kind==='revise'){
     const flows=TaskFlowStore.inTransaction(d),bound=flows.flowForTask(choice.taskId!)
     if(bound)flows.reviseFlowScope(bound.flow.flowId,{objectiveUpdates:{[bound.node.nodeKey]:choice.requirements??choice.quote}})
     const t=target(d,q.sessionId,choice.taskId!,choice.expectedRevision,choice.expectedControlRevision),requirements=bounded(choice.requirements??choice.quote,48*1024)
     if(handedBackTo(d,actualId,String(t.id)))throw Error('assistant_handback_reassignment')
     if(!choice.quote.includes(requirements))throw Error('assistant_revision_not_quoted')
     const changed=TaskControl.reviseIn(d,String(t.id),{expectedRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),requirements,materialIds},now)
     taskId=String(t.id);revision=Number(changed.revision);controlRevision=Number(changed.control_revision)
     own(d,actualId,changed,now)
     if(changed.control_intent==='run'&&d.prepare('SELECT 1 FROM task_runs WHERE task_id=? LIMIT 1').get(taskId))enqueueRunIn(d,{taskId,causeKind:'revision',causeRef:actualId,causeVersion:Number(changed.current_contract_revision),stage:'revise',inputIds:[actualId]},now)
     issueReadPlanWorkMandateIn(d,taskId!,actualId,now)
     reply='已更新任务要求，版本 '+revision+'。'
    }else if(choice.kind==='answer'){
     if(Object.keys(choice).some(k=>!['inputId','kind','quote','span','taskId','questionId','expectedVersion','expectedRevision','expectedControlRevision'].includes(k)))throw Error('invalid_assistant_decision')
     const binding=assertLogicalSourceIn(d,q.sessionId)
     const sessionId=binding.displaySessionId
     if(batch){
      const manifest=JSON.parse(String(batch.manifest_json)) as {bindingRevision?:number;pendingQuestions?:{questionId:string;taskId:string;expectedVersion:number}[]}
      if(manifest.bindingRevision!==binding.revision||!manifest.pendingQuestions?.some(row=>row.questionId===choice.questionId&&row.taskId===choice.taskId&&row.expectedVersion===choice.expectedVersion))throw Error('stale_runtime_question')
     }else assertAssistantDisplayIn(d,q.sessionId)
     const source=d.prepare('SELECT s.kind,s.actor,s.enabled FROM assistant_sources s JOIN assistant_triggers t ON t.source_id=s.source_id WHERE t.trigger_id=?').get(r.trigger_id!)
     if(source?.kind!=='owner_ui'||source.actor!=='owner'||source.enabled!==1)throw Error('action_owner_input_required')
     const t=target(d,sessionId,choice.taskId!,choice.expectedRevision,choice.expectedControlRevision)
     if(!key(choice.questionId)||!Number.isSafeInteger(choice.expectedVersion))throw Error('invalid_assistant_decision')
     // Count current candidates across the logical assistant, even beyond the
     // overview's page. A model-selected task alone cannot resolve ambiguity.
     const quotedId=original.replyTo?.quoteTier===1&&original.replyTo.taskId===choice.taskId?original.replyTo.questionId??null:null
     const candidates=d.prepare(`SELECT q.question_id,q.task_id,q.version FROM run_questions q
      JOIN tasks t ON t.id=q.task_id JOIN run_wait_members w ON w.wait_id=q.wait_id JOIN run_wait_groups g ON g.group_id=w.group_id
      WHERE ${assistantObjectScopeSql('task','t.id')} AND (? IS NULL OR t.id=?) AND q.state='pending' AND w.state='open'
      AND g.closed_at IS NULL AND (w.deadline_at IS NULL OR w.deadline_at>?) AND t.control_intent<>'stop'
      AND t.status NOT IN ('cancelled','completed') AND q.contract_revision=t.current_contract_revision
      AND q.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1) AND (? IS NULL OR q.question_id=?) LIMIT 2`).all(sessionId,original.referenceTaskId??null,original.referenceTaskId??null,now,quotedId,quotedId)
     if(candidates.length>1){
      choice={kind:'clarify',quote:choice.quote}
      reply='有多个问题等待答复，请在任务详情中选择要回答的问题。'
     }else{
      const candidate=candidates[0]
      if(!candidate||candidate.question_id!==choice.questionId||candidate.task_id!==t.id||candidate.version!==choice.expectedVersion)throw Error('stale_runtime_question')
      taskId=String(t.id)
      const result=answerRuntimeQuestionIn(d,{sessionId,questionId:choice.questionId,expectedVersion:choice.expectedVersion!,answer:choice.quote,
       requestKey:'router-answer:'+actualId,expectedRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision)},now,{fromInbox:true})
      reply=t.control_intent==='pause'?'答复已保存，任务仍处于暂停状态。':result.successorRunId?'答复已保存，任务将继续处理。':'答复已保存，正在等待其他条件。'
     }
    }else if(choice.kind==='chat'){
     const policy=d.prepare("SELECT mode,router_model_ref,worker_model_ref,revision FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0").get()
      ??d.prepare('SELECT mode,router_model_ref,worker_model_ref,revision FROM model_routing_policies WHERE is_active_assistant=1').get()
     const modelRef=policy?.mode==='single_model'?policy.worker_model_ref:(policy?.worker_model_ref??policy?.router_model_ref)
     if(typeof modelRef!=='string'||!modelRef)throw Error('ops_model_policy_not_enabled')
     const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
     const cutoff=d.prepare('SELECT rowid FROM assistant_triggers WHERE trigger_id=?').get(r.trigger_id!)?.rowid??Number.MAX_SAFE_INTEGER
     const recent=d.prepare(`SELECT p.kind,p.content FROM assistant_projection_outbox p
      LEFT JOIN assistant_inputs pi ON pi.input_id=p.input_id
      LEFT JOIN assistant_triggers pt ON pt.trigger_id=pi.trigger_id
      WHERE ${assistantObjectScopeSql('projection','p.projection_id')}
       AND ${trustedProjectionSql} AND p.kind IN ('input','reply') AND coalesce(pt.rowid,0)<?
      ORDER BY p.rowid DESC LIMIT 12`).all(String(r.session_id),cutoff).reverse()
     const history:{role:'user'|'assistant';text:string}[]=[]
     let historyBytes=2
     for(const row of recent){
      const text=typeof row.content==='string'?row.content:''
      if(!text.trim()||Buffer.byteLength(text)>4096)continue
      const entry={role:(row.kind==='input'?'user':'assistant') as 'user'|'assistant',text}
      const nextBytes=Buffer.byteLength(JSON.stringify(entry))+1
      if(historyBytes+nextBytes>12*1024)break
      history.push(entry);historyBytes+=nextBytes
     }
     const single=q.decisions.length===1&&ranges.length===1
     chatJobs.push({
      jobId:'chat-'+digest(actualId+':'+q.requestKey),
      sid:String(r.session_id),
      inputId:actualId,
      intentId,
      messageId:single?this.replyMessageId(q.requestKey):this.replyMessageId(q.requestKey+':'+actualId),
      userContent:choice.quote,
      historyJson:JSON.stringify(history),
      modelRef,
      policyRevision:Number(policy!.revision),
      generation:gen,
     })
    }else if(choice.kind==='query'){
     if(!choice.querySnapshotId||!this.queryResolver)throw Error('assistant_query_snapshot_required')
     let snapshot
     try{snapshot=this.queryResolver(d,{sessionId:q.sessionId,requestKey:q.requestKey,snapshotId:choice.querySnapshotId,...original.referenceTaskId?{referenceTaskId:original.referenceTaskId}:{}})}
     catch(error){
      // A read-only snapshot may drift only because the local ledger moved on.
      // Re-read once from current facts; scope/forgery errors still hard fail.
      if(!(error instanceof Error)||error.message!=='router_reference_drift')throw error
      snapshot=this.queryResolver(d,{sessionId:q.sessionId,requestKey:q.requestKey,snapshotId:choice.querySnapshotId,refresh:true,...original.referenceTaskId?{referenceTaskId:original.referenceTaskId}:{}})
     }
     if(choice.reply!==undefined&&choice.reply!==snapshot.reply)throw Error('assistant_query_reply_mismatch')
     reply=bounded(snapshot.reply,256*1024)
    }
    if(!['accept','attach','revise','unavailable'].includes(choice.kind))d.prepare("UPDATE assistant_inputs SET state='handled',updated_at=? WHERE input_id=?").run(now,actualId)
    // An unavailable decision only records deferral. Neither an error nor a
    // retry hint is a response from the model. Retain the original user row.
    const overLimit=choice.kind==='clarify'&&q.requestKey==='router-input-budget:'+actualId
    if(reply!==undefined&&choice.kind!=='unavailable'&&!overLimit){
     const single=(choice.kind==='reply'||choice.kind==='clarify')&&q.decisions.length===1&&ranges.length===1
     replies.push({sid:String(r.session_id),inputId:actualId,taskId,content:reply,messageId:single?this.replyMessageId(q.requestKey):undefined})
    }
    const result:DecisionResult={inputId:actualId,kind:choice.kind,...taskId?{taskId}:{},...intentId?{intentId}:{},...actualId!==entry.inputId?{parentInputId:entry.inputId}:{},...revision===undefined?{}:{revision},...controlRevision===undefined?{}:{controlRevision}}
    if(intentId){
     const encoded=JSON.stringify(result)
     if(intent?.state!=='committed')d.prepare('UPDATE assistant_intents SET kind=?,state=?,result_json=?,committed_at=? WHERE intent_id=?').run(choice.kind,choice.kind==='unavailable'?'pending':'committed',choice.kind==='unavailable'?null:encoded,choice.kind==='unavailable'?null:now,intentId)
     d.prepare('INSERT INTO assistant_intent_decisions VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),intentId,decisionId,q.requestKey,digest(JSON.stringify(canonical(choice))),encoded,choice.kind==='unavailable'?'pending':'committed',now)
    }
    if(choice.kind==='accept'&&taskId)acceptedChoices.set(taskId,{...choice})
    results.push(result)
    }
    const accepted=results.filter(x=>x.kind==='accept'&&x.taskId&&(x.parentInputId??x.inputId)===entry.inputId)
    const singleDiscovery=accepted.length===1&&acceptedChoices.get(accepted[0]!.taskId!)?.business?.domain==='discovery'
    const planFirst=!singleDiscovery&&/先.{0,8}(?:方案|计划).*确认|等我确认.*执行/u.test(original.content)
    if(accepted.length>1||accepted.length===1&&planFirst){
     const flows=TaskFlowStore.inTransaction(d)
     const validDomains=new Set(['discovery','configuration','benchmark','incident','delivery','general'])
     type Declaration={x:DecisionResult;task:Row;choice:AssistantIntentDecision|undefined;nodeKey:string;domain:'discovery'|'configuration'|'benchmark'|'incident'|'delivery'|'general';isSummary:boolean;nodeKind:TaskFlowNodeKind;title:string;objective:string;condition:ConditionExpr|null}
     const declarations:Declaration[]=accepted.map((x,i)=>{
      const task=d.prepare('SELECT title,requirements FROM tasks WHERE id=?').get(x.taskId!) as Row
      const matchedChoice=acceptedChoices.get(x.taskId!)??(ranges.find(r=>r.proposal.kind==='accept'&&r.proposal.title===String(task.title))?.proposal as AssistantIntentDecision|undefined)
      const dTag=matchedChoice?.business?.domain&&validDomains.has(matchedChoice.business.domain)?matchedChoice.business.domain:'general'
      const req=String(task.requirements??'')
      const isSummary=/汇总|总结|整理成/.test(req)&&i>0
      const rawKind=matchedChoice?.nodeKind
      const nodeKind:TaskFlowNodeKind=rawKind&&rawKind!=='condition_branch'?rawKind:(isSummary?'summary':'task')
      return {x,task,choice:matchedChoice,nodeKey:matchedChoice?.nodeKey??'step'+i,domain:dTag as Declaration['domain'],isSummary,nodeKind,title:String(task.title),objective:req,condition:null}
     })
     const seenNodeKeys=new Set<string>()
     for(const declaration of declarations){
      if(seenNodeKeys.has(declaration.nodeKey))throw Error('invalid_assistant_decision')
      seenNodeKeys.add(declaration.nodeKey)
     }
     for(let i=0;i<declarations.length;i++){
      const declaration=declarations[i]!
      if(!declaration.choice?.conditionExpr)continue
      const fallbackFrom=declaration.choice.dependsOn?.[0]??declarations[i-1]?.nodeKey??declarations[0]?.nodeKey??''
      declaration.condition=parseConditionExpr(declaration.choice.conditionExpr,fallbackFrom)
     }
     const nodes:import('./task-flows.ts').TaskFlowNodeInput[]=declarations.map(d=>({
      nodeKey:d.nodeKey,domain:d.domain,nodeKind:d.nodeKind,title:d.title,objective:d.objective,
      joinPolicy:d.isSummary?'all_settled':'all_completed',...(d.condition?{conditionExpr:d.condition}:{}),
     }))
     const edges:import('./task-flows.ts').TaskFlowEdgeInput[]=[]
     const edgeSeen=new Set<string>()
     const addEdge=(fromNodeKey:string,toNodeKey:string,edgeKind:import('./task-flows.ts').TaskFlowEdgeKind='finish_to_start')=>{
      const key=fromNodeKey+':'+toNodeKey+':'+edgeKind
      if(edgeSeen.has(key))return
      edgeSeen.add(key);edges.push({fromNodeKey,toNodeKey,edgeKind})
     }
     const declarationByKey=new Map(declarations.map(d=>[d.nodeKey,d]))
     const resolveDep=(dep:string):string|undefined=>{
      if(declarationByKey.has(dep))return dep
      const stepMatch=/^(?:step)?(\d+)$/u.exec(dep)
      if(stepMatch){const n=Number(stepMatch[1]);if(n>=1&&n<=declarations.length)return declarations[n-1]!.nodeKey;if(n===0)return declarations[0]?.nodeKey}
      return declarations.find(d=>d.title===dep)?.nodeKey
     }
     const inferEdgeKind=(from:Declaration|undefined,to:Declaration):import('./task-flows.ts').TaskFlowEdgeKind=>{
      if(from?.nodeKind==='approval_gate')return 'on_approved'
      const kind=to.condition?.kind
      if(kind==='anomaly'||kind==='has_failures')return 'on_anomaly'
      if(kind==='healthy'||kind==='all_succeeded')return 'on_healthy'
      if(to.nodeKind==='condition_branch')return 'finish_to_start'
      return 'finish_to_start'
     }
     for(let i=1;i<declarations.length;i++){
      const toDecl=declarations[i]!
      const structuredDeps=Array.isArray(toDecl.choice?.dependsOn)?toDecl.choice!.dependsOn!:undefined
      if(structuredDeps){
       for(const dep of structuredDeps){
        const fromKey=resolveDep(dep)
        if(!fromKey||fromKey===toDecl.nodeKey)throw Error('invalid_assistant_decision')
        addEdge(fromKey,toDecl.nodeKey,inferEdgeKind(declarationByKey.get(fromKey),toDecl))
       }
       continue
      }
      const node=nodes[i]!
      if(node.joinPolicy==='all_settled'){
       for(const previous of declarations.slice(0,i))addEdge(previous.nodeKey,toDecl.nodeKey,'finish_to_start')
       continue
      }
      const edgeKind=/(?:如果|若|如有).*异常|异常则/.test(node.objective)?'on_anomaly':/(?:若|如果).*正常|正常则/.test(node.objective)?'on_healthy':inferEdgeKind(declarations[i-1],toDecl)
      const isParallel=/^(?:同时|并|以及|另外)/u.test(node.objective.trim())
      if(edgeKind!=='finish_to_start'||(!isParallel&&(/^(?:然后|接着|再|完成后|之后|依次|随后)/u.test(node.objective.trim())||/然后|完成后|再执行|之后|依次|随后/.test(node.objective)||/依次/.test(original.content)||planFirst)))
       addEdge(declarations[i-1]!.nodeKey,toDecl.nodeKey,edgeKind)
     }
     const flowTitle=nodes.length>1?`${nodes[0]!.title}（共 ${nodes.length} 步）`:nodes[0]!.title
     const pattern:import('./task-flows.ts').TaskFlowPattern=planFirst||nodes.some(n=>n.nodeKind==='approval_gate')?'approval_gated':edges.some(e=>e.edgeKind!=='finish_to_start')?'conditional':!edges.length?'parallel':edges.length===nodes.length-1?'serial':'hybrid'
     const flow=flows.createFlow({sessionId:q.sessionId,createdFromInputId:entry.inputId,title:flowTitle,pattern,nodes,edges})
     accepted.forEach((x,i)=>flows.bindNodeTask(flow.flowId,declarations[i]!.nodeKey,x.taskId!))
     if(accepted.length>1&&edges.length>0){
      const flowInputIds=new Set(accepted.map(x=>x.inputId))
      const firstIdx=replies.findIndex(rp=>flowInputIds.has(rp.inputId))
      if(firstIdx>=0){
       const first=replies[firstIdx]!
       for(let ri=replies.length-1;ri>=0;ri--){
        if(ri!==firstIdx&&flowInputIds.has(replies[ri]!.inputId))replies.splice(ri,1)
       }
       first.content=`已创建任务流（共 ${nodes.length} 步），按依赖顺序自动推进。`
      }
     }
    }
    if(entry.intents&&r.parent_input_id===null)d.prepare("UPDATE assistant_inputs SET state='handled',updated_at=? WHERE input_id=?").run(now,entry.inputId)
    }catch(error){
     if(batch&&q.decisions.length>1)throw new AssistantEntryError(entry.inputId,error)
     throw error
    }
   }
   // Resolve titles after the entire batch so the first of two new tasks
   // also gets a source, including the stable suffix for identical names.
   for(const {sid,inputId,taskId,content,messageId} of replies){
    enqueue(d,sid,inputId,'reply',taskId?taskMessageIn(d,taskId,content):content,now,messageId)
   }
   for(const job of chatJobs){
    d.prepare(`INSERT INTO assistant_chat_jobs(job_id,session_id,input_id,intent_id,message_id,user_content,history_json,model_ref,policy_revision,generation,state,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT(input_id) DO NOTHING`)
     .run(job.jobId,job.sid,job.inputId,job.intentId??null,job.messageId,job.userContent,job.historyJson,job.modelRef,job.policyRevision,job.generation,now,now)
   }
   // Deferral and the decision share one commit. A crash before marking
   // the epoch applied cannot silently requeue an unresolved fragment.
   if(batch)for(const result of results)if(result.kind==='unavailable'){
    d.prepare(`INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at) VALUES(?,?,?,?,?)
     ON CONFLICT(input_id) DO UPDATE SET batch_id=excluded.batch_id,code=excluded.code,created_at=excluded.created_at,released_at=NULL
     WHERE router_deferred_inputs.released_at IS NOT NULL`).run(result.inputId,q.sessionId,batch.batch_id!,batch.error??'proposal_unavailable',now)
   }
   d.prepare('INSERT INTO assistant_decisions VALUES(?,?,?,?,?,?)').run(decisionId,q.sessionId,q.requestKey,hash,JSON.stringify(results),now)
   if(batch)d.prepare("UPDATE assistant_route_batches SET state='committed',committed_at=? WHERE batch_id=? AND state='result_stored'").run(now,batch.batch_id!)
   return {decisionId,results,duplicate:false}
  })
 }
 /** Internal delivery acknowledgments. The execution adapter must authenticate its Assignment before calling. */
 advanceOwnership(q:{sessionId:string;inputId:string;taskId:string;expectedOwnershipRevision:number;state:'delivered'|'included'|'handled'}){
  return this.db.writeTx(d=>{
   assertLogicalSourceIn(d,q.sessionId)
   const t=assertTaskAssistantIn(d,q.sessionId,q.taskId)
   const o=d.prepare("SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=? AND mode='own'").get(q.inputId,q.taskId)
   if(!t||!o)throw Error('assistant_ownership_not_found')
   if(o.revision!==q.expectedOwnershipRevision)throw Error('stale_ownership_revision')
   const order=['assigned','delivered','included','handled'],from=order.indexOf(String(o.state)),to=order.indexOf(q.state)
   if(from<0||to<1)throw Error('assistant_ownership_released')
   if(to<from)return {state:String(o.state),revision:Number(o.revision)}
   if(to>from+1)throw Error('assistant_ownership_transition')
   if(to>from)d.prepare('UPDATE assistant_input_ownership SET state=?,updated_at=? WHERE input_id=? AND task_id=?').run(q.state,this.now(),q.inputId,q.taskId)
   if(q.state==='handled')d.prepare("UPDATE assistant_inputs SET state='handled',updated_at=? WHERE input_id=? AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('handled','released','handback'))").run(this.now(),q.inputId)
   return {state:q.state,revision:Number(o.revision)}
  })
 }
 handback(q:{sessionId:string;inputId:string;taskId:string;expectedOwnershipRevision:number;reason:string}){
  bounded(q.reason,2048)
  return this.db.writeTx(d=>{
   assertLogicalSourceIn(d,q.sessionId)
   const o=d.prepare("SELECT o.* FROM assistant_input_ownership o JOIN tasks t ON t.id=o.task_id WHERE o.input_id=? AND o.task_id=? AND "+assistantObjectScopeSql('task','t.id')+" AND o.mode='own'").get(q.inputId,q.taskId,q.sessionId)
   if(!o)throw Error('assistant_ownership_not_found')
   if(o.revision!==q.expectedOwnershipRevision)throw Error('stale_ownership_revision')
   if(o.state==='handled'||o.state==='released')throw Error('assistant_ownership_released')
   if(o.state!=='handback')d.prepare("UPDATE assistant_input_ownership SET state='handback',release_reason=?,updated_at=? WHERE input_id=? AND task_id=?").run(q.reason,this.now(),q.inputId,q.taskId)
   retireInputRunsIn(d,{taskId:q.taskId,inputId:q.inputId},this.now())
   d.prepare("UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=? WHERE input_id=? AND state='assigned' AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('released','handback'))").run(this.now(),q.inputId)
   return {state:'handback' as const,revision:Number(o.revision)}
  })
 }
 returnInput(q:{sessionId:string;taskId:string;inputId:string;expectedRevision:number;expectedControlRevision:number;expectedOwnershipRevision:number;requestKey:string;reason:string}){
  requireKey(q.requestKey);bounded(q.reason,2048);const hash=digest(JSON.stringify(canonical(q))),now=this.now()
  return this.db.writeTx(d=>{
   session(d,q.sessionId);live(d)
   const prior=d.prepare('SELECT * FROM assistant_input_owner_actions WHERE request_key=?').get(q.requestKey)
   if(prior){if(!sameAssistantIn(d,String(prior.session_id),q.sessionId)||prior.params_digest!==hash)throw Error('request_key_conflict');return JSON.parse(String(prior.receipt_json)) as {state:'handback';revision:number}}
   const t=target(d,q.sessionId,q.taskId,q.expectedRevision,q.expectedControlRevision)
   if(t.status==='completed'||t.status==='cancelled'||t.control_intent==='stop')throw Error('terminal_task')
   const o=d.prepare("SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=? AND mode='own'").get(q.inputId,q.taskId)
   if(!o)throw Error('assistant_ownership_not_found')
   if(o.revision!==q.expectedOwnershipRevision)throw Error('stale_ownership_revision')
   if(!['assigned','delivered','included'].includes(String(o.state)))throw Error('assistant_ownership_released')
   d.prepare("UPDATE assistant_input_ownership SET state='handback',release_reason=?,updated_at=? WHERE input_id=? AND task_id=?").run(q.reason,now,q.inputId,q.taskId)
   retireInputRunsIn(d,{taskId:q.taskId,inputId:q.inputId},now)
   d.prepare("UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=? WHERE input_id=? AND state='assigned' AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('released','handback'))").run(now,q.inputId)
   const result={state:'handback' as const,revision:Number(o.revision)}
   d.prepare('INSERT INTO assistant_input_owner_actions VALUES(?,?,?,?,?)').run(q.requestKey,q.sessionId,hash,JSON.stringify(result),now)
   return result
  })
 }
 private displayProjectionIn(d:Sql,sessionId:string,row:Row):AssistantProjection {
  const logical=assertAssistantDisplayIn(d,sessionId),id=String(row.projection_id),existing=d.prepare('SELECT * FROM assistant_projection_deliveries WHERE projection_id=? AND display_session_id=?').get(id,sessionId)
  const hex=digest(id+':'+sessionId).slice(0,32),messageId=existing?String(existing.message_id):row.session_id===sessionId?String(row.message_id):hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20)
  if(!existing)d.prepare('INSERT INTO assistant_projection_deliveries VALUES(?,?,?,?,?,NULL)').run(id,sessionId,logical.assistantId,messageId,this.now())
  return {...projection(row),sessionId,sourceSessionId:String(row.session_id),messageId}
 }
 // A drain walks a fixed rowid range in the original (created_at,rowid)
 // order. Receipts shrink the pending set, so a page offset would skip rows.
 outbox(sessionId:string,limit=20,page?:{from:number;through:number;after?:string}):AssistantProjection[]{
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_assistant_page')
  if(page&&(!Number.isSafeInteger(page.from)||!Number.isSafeInteger(page.through)||page.from<0||page.through<page.from))throw Error('invalid_assistant_page')
  return this.db.writeTx(d=>{
   session(d,sessionId)
   const scope=assistantObjectScopeSql('projection','p.projection_id')
   const anchor=page?.after===undefined?undefined:d.prepare('SELECT p.created_at,p.rowid FROM assistant_projection_outbox p WHERE p.projection_id=? AND '+scope).get(page.after,sessionId)
   if(page?.after!==undefined&&!anchor)throw Error('invalid_assistant_cursor')
   return d.prepare(`SELECT p.* FROM assistant_projection_outbox p WHERE ${scope}
    AND NOT EXISTS(SELECT 1 FROM assistant_projection_deliveries x WHERE x.projection_id=p.projection_id AND x.display_session_id=? AND x.projected_at IS NOT NULL)
    ${page?'AND p.rowid>? AND p.rowid<=?':''} ${anchor?'AND (p.created_at,p.rowid)>(?,?)':''}
    ORDER BY p.created_at,p.rowid LIMIT ?`)
    .all(sessionId,sessionId,...page?[page.from,page.through]:[],...anchor?[anchor.created_at!,anchor.rowid!]:[],limit)
    .map(r=>this.displayProjectionIn(d,sessionId,r))
  })
 }
 timeline(sessionId:string,limit=50,before?:string):AssistantProjection[]{
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_assistant_page');if(before!==undefined)requireKey(before)
  return this.db.writeTx(d=>{session(d,sessionId);const boundary=before===undefined?undefined:d.prepare('SELECT rowid FROM assistant_projection_outbox WHERE projection_id=? AND '+assistantObjectScopeSql('projection','projection_id')).get(before,sessionId);if(before!==undefined&&!boundary)throw Error('invalid_assistant_cursor');return d.prepare('SELECT * FROM assistant_projection_outbox WHERE '+assistantObjectScopeSql('projection','projection_id')+' AND rowid<? ORDER BY rowid DESC LIMIT ?').all(sessionId,boundary?.rowid??Number.MAX_SAFE_INTEGER,limit).map(r=>this.displayProjectionIn(d,sessionId,r)).reverse()})
 }
 markProjected(projectionId:string,messageId:string,expected?:{sessionId:string;generation:number}){requireKey(projectionId);requireKey(messageId);this.db.writeTx(d=>{
  let delivery=d.prepare('SELECT * FROM assistant_projection_deliveries WHERE projection_id=? AND message_id=?').get(projectionId,messageId)
  if(expected){
   // Session flush yields. Recheck ownership at the actual SQLite commit,
   // not just before appending a presentation-only event.
   const current=assertAssistantDisplayIn(d,expected.sessionId)
   live(d)
   if(delivery?.display_session_id!==expected.sessionId||delivery.assistant_id!==current.assistantId||
     d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation!==expected.generation)
    throw Error('assistant_projection_conflict')
  }
  if(!delivery){const original=d.prepare('SELECT * FROM assistant_projection_outbox WHERE projection_id=?').get(projectionId);if(!original||original.message_id!==messageId)throw Error('assistant_projection_conflict');const owner=d.prepare('SELECT assistant_id FROM assistant_projection_owners WHERE projection_id=?').get(projectionId);if(!owner)throw Error('assistant_projection_conflict');d.prepare('INSERT INTO assistant_projection_deliveries VALUES(?,?,?,?,?,NULL)').run(projectionId,original.session_id!,owner.assistant_id!,messageId,original.created_at!);delivery=d.prepare('SELECT * FROM assistant_projection_deliveries WHERE projection_id=? AND message_id=?').get(projectionId,messageId)!}
  d.prepare('UPDATE assistant_projection_deliveries SET projected_at=? WHERE projection_id=? AND display_session_id=? AND projected_at IS NULL').run(this.now(),projectionId,delivery.display_session_id!)
  d.prepare('UPDATE assistant_projection_outbox SET projected_at=? WHERE projection_id=? AND session_id=? AND message_id=? AND projected_at IS NULL').run(this.now(),projectionId,delivery.display_session_id!,messageId)
 })}
 private chatJobRow(d:Sql,r:Row):ChatJob {
  const history=JSON.parse(String(r.history_json)) as ChatJob['history']
  const allowed=d.prepare(`SELECT 1 FROM assistant_projection_outbox p WHERE p.kind='reply' AND p.content=? AND ${trustedProjectionSql} AND ${assistantObjectScopeSql('projection','p.projection_id')} LIMIT 1`)
  return {
   jobId:String(r.job_id),sessionId:String(r.session_id),inputId:String(r.input_id),
   ...typeof r.intent_id==='string'?{intentId:r.intent_id}:{},
   messageId:String(r.message_id),userContent:String(r.user_content),
   history:history.filter(entry=>entry.role==='user'||entry.role==='assistant'&&allowed.get(entry.text,r.session_id!)),
   modelRef:String(r.model_ref),policyRevision:Number(r.policy_revision),generation:Number(r.generation),
   state:r.state as ChatJob['state'],
   ...typeof r.error_code==='string'?{errorCode:r.error_code}:{},
   ...typeof r.reply_text==='string'?{replyText:r.reply_text}:{},
   createdAt:Number(r.created_at),updatedAt:Number(r.updated_at),
   ...typeof r.completed_at==='number'?{completedAt:r.completed_at}:{},
  }
 }
 pendingChatJobs(sessionId:string,limit=8):ChatJob[]{
  if(!Number.isSafeInteger(limit)||limit<1||limit>16)throw Error('invalid_assistant_page')
  return this.db.readTx(d=>{
   assertLogicalSourceIn(d,sessionId)
   const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
   return d.prepare(`SELECT j.* FROM assistant_chat_jobs j WHERE ${assistantObjectScopeSql('input','j.input_id')}
    AND j.state='queued' AND j.generation=? ORDER BY j.created_at,j.job_id LIMIT ?`).all(sessionId,gen,limit).map(r=>this.chatJobRow(d,r))
  })
 }
 claimChatJob(jobId:string,generation:number):ChatJob|undefined{
  requireKey(jobId)
  return this.db.writeTx(d=>{
   live(d)
   const now=this.now()
   const updated=d.prepare("UPDATE assistant_chat_jobs SET state='running',updated_at=? WHERE job_id=? AND state='queued' AND generation=?").run(now,jobId,generation)
   if(updated.changes!==1)return undefined
   const row=d.prepare('SELECT * FROM assistant_chat_jobs WHERE job_id=?').get(jobId)
   return row?this.chatJobRow(d,row):undefined
  })
 }
 completeChatJob(jobId:string,generation:number,replyText:string):boolean{
  requireKey(jobId);bounded(replyText,256*1024)
  return this.db.writeTx(d=>{
   live(d)
   const row=d.prepare("SELECT * FROM assistant_chat_jobs WHERE job_id=? AND state='running' AND generation=?").get(jobId,generation)
   if(!row)return false
   const now=this.now()
   d.prepare("UPDATE assistant_chat_jobs SET state='completed',reply_text=?,updated_at=?,completed_at=? WHERE job_id=?").run(replyText,now,now,jobId)
   enqueue(d,String(row.session_id),String(row.input_id),'reply',replyText,now,String(row.message_id))
   return true
  })
 }
 failChatJob(jobId:string,generation:number,errorCode:string,fallbackReply?:string):boolean{
  requireKey(jobId)
  const code=/^[a-z_]{2,96}$/u.test(errorCode)?errorCode:'chat_worker_failed'
  return this.db.writeTx(d=>{
   const row=d.prepare("SELECT * FROM assistant_chat_jobs WHERE job_id=? AND state IN ('queued','running')").get(jobId)
   if(!row)return false
   const now=this.now()
   d.prepare("UPDATE assistant_chat_jobs SET state='failed',error_code=?,updated_at=?,completed_at=? WHERE job_id=?").run(code,now,now,jobId)
   if(fallbackReply&&Number(row.generation)===generation){
    bounded(fallbackReply,4096)
    enqueue(d,String(row.session_id),String(row.input_id),'reply',fallbackReply,now,String(row.message_id))
   }
   return true
  })
 }
 recoverChatJobs():number{
  return this.db.writeTx(d=>{
   const now=this.now()
   const rows=d.prepare("SELECT job_id,session_id,input_id,message_id,generation FROM assistant_chat_jobs WHERE state='running'").all()
   for(const r of rows){
    d.prepare("UPDATE assistant_chat_jobs SET state='failed',error_code='owner_restarted',updated_at=?,completed_at=? WHERE job_id=?").run(now,now,r.job_id!)
    enqueue(d,String(r.session_id),String(r.input_id),'reply','回复生成因重启中断，请重新发送或重试。',now,String(r.message_id))
   }
   return rows.length
  })
 }
}
