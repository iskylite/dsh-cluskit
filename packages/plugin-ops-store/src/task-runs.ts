import {TaskFlowStore} from './task-flows.ts'
import {businessIntent,type BusinessIntent} from './business-intent.ts'
import {taskObservationIn} from './task-observation.ts'
import {reviewedDiscoveryIn,discoveryReviewNotice} from './discovery-review-wait.ts'
import {assertAssistantDisplayIn,assertLogicalSourceIn,assertTaskAssistantIn,assistantObjectScopeSql} from './assistant-identity.ts'
import {createHash,randomUUID} from 'node:crypto'
import {availableParallelism,cpus} from 'node:os'
import type {OpsDatabase,Row,Sql} from './db.ts'
import {assertRuntimeOwner,type RuntimeOwner} from './runtime-owner.ts'
import {stoppedLocalWaitsIn,childSuccessorCurrentIn,previewChildIn,type ChildWaitSelection,parkChildIn,childEvidenceIn,childConfirmationIn,bindChildIn,type ChildConfirmation,type ChildWaitRequest,createWaitsIn,validateWaitsIn,satisfyGroupIn,type RuntimeWaitSpec} from './run-waits.ts'
import {SourceSubscriptions,type SourceInputRef} from './source-subscriptions.ts'
import {MCP_JOB_REF_PREFIX,mcpJobWaitOutcomeIn} from './mcp-jobs.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export interface RunRef {runId:string;assignmentId:string;taskId:string;executionSessionId:string;fence:number;generation:number;contractRevision:number;controlRevision:number;ownerEpoch:string}
export interface WorkerInput {inputId:string;messageId:string;content:string;materialIds:string[]}
export interface WorkerFrozenInput {replyTo?:import("./assistant-inbox.ts").AssistantQuote;inputId:string;inputMode:'own'|'context';ownershipRevision:number;content:string;materialIds:string[];contextRefs:SourceInputRef[]}
export interface FlowClaimContext {
 flowId:string;nodeKey:string;nodeKind:string;attempt:number;dependsOn:string[];
 upstreamOutputs:Record<string,Record<string,unknown>>;excludedTargets:string[]
}
export interface VersionPins {
 templates:{objectRef:string;templateId:string;templateVersion:number}[];
 skills:{skillId:string;version:number;skillRevision:number}[]
}
export interface WorkerClaim extends RunRef {business?:BusinessIntent;sourceSessionId:string;modelRef:string|null;policyRevision:number;requirements:string;acceptanceCriteria:string;inputWatermark:number;inputs:WorkerInput[];frozenInputs:WorkerFrozenInput[];flowContext?:FlowClaimContext;upstreamOutputs?:Record<string,Record<string,unknown>>;excludedTargets?:string[];versionPins?:VersionPins}
const publicStages={review:'正在核对任务要求。',compare:'正在比对已有资料。',summarize:'正在整理报告。'}
type PublicStage=keyof typeof publicStages
export interface WorkerReport {publicStage?:PublicStage;kind:'progress'|'waiting'|'ready'|'blocked'|'failed'|'dropped';summary:string;evidenceRefs?:string[];question?:{prompt:string;options?:string[]};waits?:RuntimeWaitSpec[];partialFailure?:boolean;targetOutcome?:{ok:string[];failed:string[]}}
export interface RuntimeQuestion {questionId:string;taskId:string;runId:string;version:number;contractRevision:number;controlRevision:number;generation:number;prompt:string;options:string[];state:'pending'|'answered'|'superseded';answer:string|null}
export interface RuntimeRunView {runId:string;state:string;stage:string;createdAt:number;updatedAt:number;assignmentId:string|null;executionSessionId:string|null;fence:number|null}
interface OwnerReportRef {sessionId:string;taskId:string;expectedRevision:number;expectedControlRevision:number;reportId:string;requestKey:string}
interface ReworkRequest extends OwnerReportRef {expectedBindingRevision:number;expectedGeneration:number;expectedReportSha256:string;reason:string}
const rejectionKind='runtime_report_reject_v1'
export type CompletionPolicy='auto_readonly'|'manual_acceptance'
/** Tasks complete automatically once a Worker produces a valid ready report.
 * Returns 'auto_readonly' to satisfy existing schema CHECK constraints without
 * a destructive migration. */
export function taskCompletionPolicy(_input:{business?:BusinessIntent|null;title?:string;requirements?:string;taskKind?:string}):CompletionPolicy{
 return 'auto_readonly'
}
const NON_EXECUTION_REPORT_RE=/(?:未调用远端|无法读取|未执行(?:远端|任何|工具)|未实际调用|无法直接读取|未进行远端探测|无法连接|尚未调用|没有可用.{0,12}(?:工具|MCP)|未能(?:获取|读取|查询)远端|not\s+executed|tool(?:s)?\s+unavailable)/iu
const REMOTE_VERIFICATION_INTENT_RE=/(?:远端|实时|磁盘|内存|CPU|GPU|DCU|IB|InfiniBand|NCCL|NHC|巡检|体检|进程|负载|健康|日志|容器|节点状态|在线|连通|ping|ssh|mcp|挂载|带宽|延迟|端口|服务状态|运行状态|指标)/iu
const LOCAL_ONLY_FACTS_RE=/^(?:只读)?(?:查询|核对|查看|总结|整理).{0,24}(?:本地台账|已接入.{0,8}MCP|Skill|模型策略|权限策略|任务摘要|资产信息)$/u
export interface ExternalWaitOutcome {
 settled:boolean
 outcome:'succeeded'|'failed'|'unknown'
 reason?:string
 summary?:Record<string,unknown>
}
function resolveExternalWaitOutcomeIn(d:Sql,targetRef:string,targetVersion:number):ExternalWaitOutcome|null{
 if(targetRef.startsWith(MCP_JOB_REF_PREFIX))return mcpJobWaitOutcomeIn(d,targetRef,targetVersion)
 const leaseId=targetRef.startsWith('discovery_lease:')?targetRef.slice('discovery_lease:'.length):targetRef
 const lease=d.prepare('SELECT lease_id,settled_at,outcome_unknown,coverage FROM discovery_scan_leases WHERE lease_id=?').get(leaseId)
 if(lease){
  if(lease.settled_at===null)return {settled:false,outcome:'unknown'}
  const occ=d.prepare('SELECT status,reason,observation_count FROM discovery_occurrences WHERE lease_id=? ORDER BY rowid DESC LIMIT 1').get(leaseId)
  const outcomeUnknown=Number(lease.outcome_unknown)
  if(outcomeUnknown!==0||occ?.status==='failed'){
   return {
    settled:true,
    outcome:outcomeUnknown!==0?'unknown':'failed',
    reason:String(occ?.reason??'outcome_unknown'),
    summary:{
     leaseId,
     occurrenceStatus:occ?.status??null,
     reason:occ?.reason??null,
     observationCount:Number(occ?.observation_count??0),
     outcomeUnknown,
    },
   }
  }
  return {
   settled:true,
   outcome:'succeeded',
   reason:String(occ?.reason??'completed'),
   summary:{
    leaseId,
    occurrenceStatus:occ?.status??'completed',
    reason:occ?.reason??null,
    observationCount:Number(occ?.observation_count??0),
    coverage:lease.coverage??null,
   },
  }
 }
 const proof=d.prepare(`SELECT o.effect_state,r.outcome,w.close_reason FROM ops_waits w JOIN ops_operations o ON o.operation_id=w.operation_id
  JOIN ops_operation_bindings b ON b.operation_id=o.operation_id JOIN ops_effect_receipts r ON r.operation_id=o.operation_id
  WHERE w.wait_id=? AND w.closed_at IS NOT NULL AND w.version=?+1
  AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.remote_job_id=o.remote_job_id AND r.generation=o.generation
  AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND length(r.remote_exit_generation)=32
  AND ((o.effect_state='completed' AND r.outcome='completed' AND w.close_reason='remote_exit_completed')
    OR (o.effect_state='failed' AND r.outcome IN ('failed','cancelled') AND w.close_reason IN ('remote_exit_failed','remote_exit_cancelled')))
  ORDER BY r.received_at DESC LIMIT 1`).get(targetRef,targetVersion)
 if(!proof)return {settled:false,outcome:'unknown'}
 return {
  settled:true,
  outcome:proof.outcome==='completed'?'succeeded':'failed',
  reason:String(proof.close_reason??proof.outcome),
  summary:{effectState:proof.effect_state,outcome:proof.outcome},
 }
}
function hasRealExecutionEvidenceIn(d:Sql,taskId:string,runId:string,startedAt:unknown,now:number,report:WorkerReport){
 if(Array.isArray(report.evidenceRefs)&&report.evidenceRefs.length>0){
  const hasValidRef=report.evidenceRefs.some(ref=>{
   if(typeof ref!=='string'||!ref.trim())return false
   if(ref.startsWith('discovery:')||ref.startsWith('discovery_lease:')){
    const leaseId=ref.startsWith('discovery_lease:')?ref.slice('discovery_lease:'.length):ref.slice('discovery:'.length)
    const lease=d.prepare('SELECT settled_at,outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(leaseId)
    if(!lease||lease.settled_at===null||Number(lease.outcome_unknown)!==0)return false
    const occ=d.prepare('SELECT status FROM discovery_occurrences WHERE lease_id=? ORDER BY rowid DESC LIMIT 1').get(leaseId)
    return occ?String(occ.status)!=='failed':true
   }
   return true
  })
  if(hasValidRef)return true
 }
 const since=typeof startedAt==='number'&&Number.isFinite(startedAt)?startedAt:0
 const callRow=d.prepare(`SELECT 1 FROM mcp_connection_calls c
  JOIN run_assignments a ON a.execution_session_id=c.session_id
  WHERE a.run_id=? AND c.created_at>=? AND c.created_at<=?
   AND c.status='ok' AND c.outcome_unknown=0 LIMIT 1`).get(runId,since,now)
 if(callRow)return true
 const discoveryLease=d.prepare(`SELECT 1 FROM discovery_scan_leases
  WHERE plan_id=? AND settled_at IS NOT NULL AND outcome_unknown=0
   AND NOT EXISTS(SELECT 1 FROM discovery_occurrences o WHERE o.lease_id=discovery_scan_leases.lease_id AND o.status='failed')
   AND (EXISTS(SELECT 1 FROM discovery_occurrences o WHERE o.lease_id=discovery_scan_leases.lease_id AND o.status='completed')
     OR EXISTS(SELECT 1 FROM discovery_candidates c WHERE c.batch_id=discovery_scan_leases.lease_id))
  LIMIT 1`).get('once:'+taskId)
 if(discoveryLease)return true
 const execEvent=d.prepare("SELECT 1 FROM ops_operations o WHERE o.task_id=? AND o.effect_state='completed' LIMIT 1").get(taskId)
 return !!execEvent
}
function unverifiedReadonlyReasonIn(d:Sql,t:Row,runId:string,startedAt:unknown,now:number,report:WorkerReport):string|undefined{
 const evidenced=hasRealExecutionEvidenceIn(d,String(t.id),runId,startedAt,now,report)
 if(evidenced)return undefined
 if(NON_EXECUTION_REPORT_RE.test(report.summary))return '报告表明未执行远端或工具探测'
 if(t.completion_policy!=='auto_readonly')return undefined
 const text=String(t.title??'')+' '+String(t.requirements??'')
 if(LOCAL_ONLY_FACTS_RE.test(String(t.title??'').trim()))return undefined
 const hasEnabledMcp=!!d.prepare('SELECT 1 FROM mcp_connections WHERE enabled=1 LIMIT 1').get()
 const needsRemote=REMOTE_VERIFICATION_INTENT_RE.test(text)||hasEnabledMcp
 if(!needsRemote)return undefined
 return hasEnabledMcp?'未检测到任何真实工具或 MCP 调用回执':'未提供真实远端或工具核查证据'
}
function autoCompleteBlockReasonIn(d:Sql,taskId:string,runId:string):'reconciliation_required'|'input_required'|'running'|null{
 if(d.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state IN ('prepared','dispatched','unknown')").get(taskId))return 'reconciliation_required'
 if(d.prepare('SELECT 1 FROM ops_waits w JOIN ops_operations o ON o.operation_id=w.operation_id WHERE o.task_id=? AND w.closed_at IS NULL').get(taskId))return 'reconciliation_required'
 if(d.prepare('SELECT 1 FROM action_reservations r JOIN action_plans p ON p.plan_id=r.plan_id WHERE p.task_id=? AND NOT EXISTS(SELECT 1 FROM action_reservation_releases x WHERE x.reservation_id=r.reservation_id)').get(taskId))return 'reconciliation_required'
 if(d.prepare("SELECT 1 FROM action_plans p JOIN action_plan_steps z ON z.plan_id=p.plan_id AND z.version=p.head_revision LEFT JOIN action_operation_links l ON l.step_execution_id=z.step_execution_id LEFT JOIN ops_operations o ON o.operation_id=l.operation_id WHERE p.task_id=? AND (o.operation_id IS NULL OR o.effect_state<>'completed') AND NOT EXISTS(SELECT 1 FROM action_reservations a JOIN action_reservation_releases r ON r.reservation_id=a.reservation_id WHERE a.plan_id=p.plan_id AND json_extract(r.body_json,'$.kind')='owner_handoff')").get(taskId))return 'reconciliation_required'
 if(d.prepare("SELECT 1 FROM run_questions WHERE task_id=? AND state='pending'").get(taskId))return 'input_required'
 if(d.prepare("SELECT 1 FROM task_runs WHERE task_id=? AND run_id<>? AND state IN ('queued','running','result_pending','waiting') LIMIT 1").get(taskId,runId))return 'running'
 if(d.prepare('SELECT 1 FROM run_wait_groups g JOIN task_runs z ON z.run_id=g.origin_run_id WHERE z.task_id=? AND g.closed_at IS NULL').get(taskId))return 'running'
 const latestLease=d.prepare("SELECT lease_id,settled_at,outcome_unknown FROM discovery_scan_leases WHERE plan_id=? ORDER BY rowid DESC LIMIT 1").get('once:'+taskId)
 if(latestLease){
  if(latestLease.settled_at===null)return 'running'
  if(Number(latestLease.outcome_unknown)!==0)return 'reconciliation_required'
  const occ=d.prepare('SELECT status FROM discovery_occurrences WHERE lease_id=? ORDER BY rowid DESC LIMIT 1').get(String(latestLease.lease_id))
  if(occ&&String(occ.status)==='failed')return 'reconciliation_required'
 }
 const failedWait=d.prepare(`SELECT 1 FROM run_wait_members w
  JOIN run_wait_groups g ON g.group_id=w.group_id
  JOIN task_runs r ON r.run_id=g.origin_run_id
  JOIN tasks t ON t.id=r.task_id
  WHERE r.task_id=? AND r.contract_revision=t.current_contract_revision
   AND w.state IN ('failed','expired')
   AND NOT EXISTS(
    SELECT 1 FROM run_wait_members w2
    JOIN run_wait_groups g2 ON g2.group_id=w2.group_id
    JOIN task_runs r2 ON r2.run_id=g2.origin_run_id
    WHERE r2.task_id=r.task_id AND r2.contract_revision=r.contract_revision
     AND w2.kind=w.kind AND w2.target_ref=w.target_ref
     AND w2.state='satisfied' AND w2.rowid>w.rowid
   )
  LIMIT 1`).get(taskId)
 if(failedWait)return 'reconciliation_required'
 return null
}
export function hasPendingInteractiveCardIn(d:Sql,taskId:string,now=Date.now()):boolean{
 // 1. Pending discovery review card (cluskit.discovery.review) matching applyIn / assistant-router.ts
 const t=d.prepare('SELECT task_kind FROM tasks WHERE id=?').get(taskId)
 if(t&&String(t.task_kind)==='discovery'){
  const lease=d.prepare('SELECT lease_id,settled_at FROM discovery_scan_leases WHERE plan_id=? ORDER BY rowid DESC LIMIT 1').get('once:'+taskId)
  if(lease&&(lease.settled_at===null||Boolean(d.prepare("SELECT 1 FROM discovery_candidates WHERE batch_id=? AND status IN ('ready','conflict') LIMIT 1").get(String(lease.lease_id)))))return true
 }
 // 2. Unsettled action review card (cluskit.action.review) matching assistant-router.ts
 if(d.prepare(`SELECT 1 FROM action_reviews r
  JOIN action_previews p ON p.review_id=r.review_id
  WHERE r.task_id=? AND p.expires_at>?
   AND NOT EXISTS(SELECT 1 FROM action_review_decisions x WHERE x.review_id=r.review_id AND x.preview_digest=p.preview_digest)
   AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals w WHERE w.review_id=r.review_id)
   AND p.rowid=(SELECT max(q.rowid) FROM action_previews q WHERE q.review_id=r.review_id)
  LIMIT 1`).get(taskId,now))return true
 // 3. Pending cross-domain task proposal card (cluskit.task.proposal) matching assistant-router.ts
 if(!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_settings'").get())return false
 const propRow=d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('worker_task_proposals:'+taskId)
 if(typeof propRow?.value==='string'){
  try{
   const parsed=JSON.parse(propRow.value)
   if(Array.isArray(parsed)&&parsed.some(item=>item&&typeof item==='object'&&!Array.isArray(item)&&
    (item as Record<string,unknown>).state==='proposed'&&
    typeof (item as Record<string,unknown>).proposalId==='string'&&
    typeof (item as Record<string,unknown>).title==='string'))return true
  }catch{/* ignore malformed proposal JSON */}
 }
 return false
}
export interface RuntimeReportView {reportId:string;sha256:string;runId:string;kind:WorkerReport['kind'];summary:string;storedAt:number;appliedAt:number|null;staleReason:string|null}
export interface RuntimeWaitView {waitId:string;groupId:string;kind:string;targetRef:string;targetVersion:number;state:string;deadlineAt:number|null}
export interface RuntimeInputView {inputId:string;mode:'own'|'context';state:'assigned'|'delivered'|'included'|'handled'|'released'|'handback';ownershipRevision:number;content:string}
export interface RuntimeTaskView {observation?:NonNullable<ReturnType<typeof taskObservationIn>>;task:{taskId:string;title:string;status:string;controlIntent:string;revision:number;controlRevision:number};runs:RuntimeRunView[];questions:RuntimeQuestion[];reports:RuntimeReportView[];waits:RuntimeWaitView[];inputs:RuntimeInputView[];budget:{calls:number;reservedTokens:number;unknown:number}}
export interface RuntimeSettings {revision:number;modelSlots:number;maxResident:number;maxCalls:number;maxTokens:number;workerSessionReuseSec:number}
export const MAX_RUNTIME_CONCURRENCY=256
export const DEFAULT_WORKER_SESSION_REUSE_SEC=1800
export const MAX_WORKER_SESSION_REUSE_SEC=604800
export function defaultCpuConcurrency():number{
 const raw=typeof availableParallelism==='function'?availableParallelism():cpus().length
 return Math.max(1,Math.min(MAX_RUNTIME_CONCURRENCY,Number.isFinite(raw)&&raw>0?Math.floor(raw):4))
}
export const runtimeHash=(s:string)=>createHash('sha256').update(s).digest('hex')
import {TEXT_OUTPUT_MAX_BYTES,CLUSTER_MAX_TARGETS} from './limits.ts'
export function runtimeText(s:unknown,max=TEXT_OUTPUT_MAX_BYTES):string {if(typeof s!=='string'||!s.trim()||s.includes('\0')||Buffer.byteLength(s)>max)throw Error('invalid_runtime_input');return s}
const page=(n:number)=>{if(!Number.isSafeInteger(n)||n<1||n>50)throw Error('invalid_runtime_page');return n}
export function ownerSessionIn(d:Sql,sid:string){assertAssistantDisplayIn(d,sid)}
function currentTask(d:Sql,id:string){const t=d.prepare('SELECT * FROM tasks WHERE id=?').get(id);if(!t)throw Error('task_not_found');return t}
const runtimeState=(d:Sql)=>d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
const settingsIn=(d:Sql):RuntimeSettings=>{const r=d.prepare('SELECT * FROM runtime_limits WHERE singleton=1').get()!;return {revision:Number(r.revision),modelSlots:Number(r.model_slots),maxResident:Number(r.max_resident),maxCalls:Number(r.max_calls),maxTokens:Number(r.max_tokens),workerSessionReuseSec:Number(r.worker_session_reuse_sec??DEFAULT_WORKER_SESSION_REUSE_SEC)}}
const activePolicyIn=(d:Sql)=>d.prepare("SELECT * FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0").get()??d.prepare('SELECT * FROM model_routing_policies WHERE is_active_assistant=1 ORDER BY policy_id LIMIT 1').get()
/**
 * Resolve the effective model policy for a Run. Switching between the two
 * usable modes (staged_routing <-> single_model) adopts the new model/revision
 * at claim time; missing models keep the strict fence.
 * Older databases without revision history keep the original interruption.
 */
function resolveRunPolicyIn(d:Sql,r:Row):{ok:boolean;modelRef:string|null;policyRevision:number;adopted:boolean}{
 const policy=activePolicyIn(d) as Row|undefined
 const currentRevision=Number(policy?.revision??0)
 const mode=typeof policy?.mode==='string'?policy.mode:''
 const modelRef=typeof policy?.worker_model_ref==='string'&&policy.worker_model_ref?policy.worker_model_ref:null
 const runRevision=Number(r.policy_revision??0),runModel=typeof r.model_ref==='string'?r.model_ref:null
 if(runRevision===currentRevision)return {ok:true,modelRef:runModel,policyRevision:currentRevision,adopted:false}
 if(!modelRef||!runModel)return {ok:false,modelRef:runModel,policyRevision:currentRevision,adopted:false}
 let previous:Row|undefined
 try{previous=d.prepare('SELECT mode FROM model_routing_policy_revisions WHERE revision=?').get(runRevision) as Row|undefined}catch{}
 const previousMode=previous?String(previous.mode):''
 const hasStagedPolicy=Boolean(d.prepare("SELECT 1 FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0 AND is_active_assistant=0").get())
 if(['staged_routing','single_model'].includes(previousMode)&&['staged_routing','single_model'].includes(mode))
  return {ok:true,modelRef,policyRevision:currentRevision,adopted:true}
 // Supported staged policy saves write a pending row; unchanged worker routes
 // across a mode switch also prove the two usable modes can adopt in place.
 if(hasStagedPolicy||runModel===modelRef)return {ok:true,modelRef,policyRevision:currentRevision,adopted:true}
 return {ok:false,modelRef:runModel,policyRevision:currentRevision,adopted:false}
}
function compactOutputRef(ref:Record<string,unknown>):Record<string,unknown>{
 const out:Record<string,unknown>={}
 for(const [key,value] of Object.entries(ref)){
  if(typeof value==='string')out[key]=value.slice(0,16_384)
  else if(typeof value==='number'||typeof value==='boolean'||value===null)out[key]=value
  else if(key==='subagents'&&Array.isArray(value))out[key]=value.slice(0,64)
  else if(Array.isArray(value))out[key]=value.filter(x=>typeof x==='string').map(x=>x.slice(0,256)).slice(0,CLUSTER_MAX_TARGETS)
 }
 return out
}
function versionPinsIn(d:Sql,sessionId:string):VersionPins{
 const templates:{objectRef:string;templateId:string;templateVersion:number}[]=[]
 const skills:{skillId:string;version:number;skillRevision:number}[]=[]
 try{
  for(const row of d.prepare(`SELECT b.object_ref,b.template_id,b.template_version
   FROM asset_debug_bindings b JOIN debug_bundle_templates t ON t.template_id=b.template_id AND t.version=b.template_version
   ORDER BY b.object_ref,b.template_id LIMIT 512`).all() as Row[])
   templates.push({objectRef:String(row.object_ref),templateId:String(row.template_id),templateVersion:Number(row.template_version)})
 }catch{}
 try{
  for(const row of d.prepare(`SELECT s.skill_id,s.version,s.skill_revision
   FROM rsi_session_skills s JOIN assistant_session_members m ON m.session_id=s.session_id
   JOIN skill_bundles b ON b.skill_id=s.skill_id AND b.version=s.version
   JOIN assistant_display_bindings db ON db.assistant_id=m.assistant_id
   WHERE db.display_session_id=? AND b.review_state='active'
   ORDER BY s.skill_id,s.version LIMIT 32`).all(sessionId) as Row[])
   skills.push({skillId:String(row.skill_id),version:Number(row.version),skillRevision:Number(row.skill_revision)})
 }catch{}
 return {templates,skills}
}
function inputPayload(row:Row){const p=JSON.parse(String(row.payload_json)) as Record<string,unknown>;return {...p,...typeof row.fragment_content==='string'?{content:row.fragment_content}:{},...typeof row.fragment_material_ids_json==='string'?{materialIds:JSON.parse(row.fragment_material_ids_json) as string[]}:{}}}
function unboundOwnIn(d:Sql,taskId:string,limit=16){return d.prepare(`SELECT o.input_id,o.revision FROM assistant_input_ownership o WHERE o.task_id=? AND o.mode='own' AND o.state IN ('assigned','delivered','included')
 AND NOT EXISTS(SELECT 1 FROM run_inputs i JOIN task_runs r ON r.run_id=i.run_id JOIN tasks current ON current.id=r.task_id
  WHERE r.task_id=o.task_id AND i.input_id=o.input_id AND i.input_mode='own' AND i.ownership_revision=o.revision
  AND r.control_revision=current.control_revision AND r.contract_revision=current.current_contract_revision
  AND r.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1) AND r.state NOT IN ('interrupted','cancelled','failed'))
 ORDER BY o.updated_at,o.input_id LIMIT ?`).all(taskId,limit)}
function freezeInputIn(d:Sql,runId:string,taskId:string,inputId:string,inputMode:'own'|'context',ownershipRevision:number,source:SourceSubscriptions){
 const row=d.prepare('SELECT i.fragment_content,i.fragment_material_ids_json,t.payload_json FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id WHERE i.input_id=?').get(inputId)
 if(!row)throw Error('runtime_input_not_found')
 const payload=inputPayload(row) as {replyTo?:import('./assistant-inbox.ts').AssistantQuote;content?:string;materialIds?:string[]}
 const frozen:WorkerFrozenInput={...payload.replyTo?{replyTo:payload.replyTo}:{},inputId,inputMode,ownershipRevision,content:payload.content??'',materialIds:payload.materialIds??[],contextRefs:source.refsForInputIn(d,taskId,inputId,inputMode)}
 if(!frozen.contextRefs.length&&d.prepare('SELECT 1 FROM source_input_origins WHERE input_id=?').get(inputId))throw Error('runtime_source_authority_changed')
 if(inputMode==='context'&&(!frozen.contextRefs.length||ownershipRevision!==0))throw Error('runtime_context_scope_denied')
 source.assertRefsIn(d,taskId,frozen.contextRefs)
 const json=JSON.stringify(frozen)
 d.prepare('INSERT INTO run_input_snapshots VALUES(?,?,?,?)').run(runId,inputId,json,runtimeHash(json))
 return frozen
}
/** Withdraw local cognition only. Remote Operations and resource holds retain
 * their own lifecycle; closing a wait group never claims its operation exited. */
export function retireInputRunsIn(d:Sql,q:{taskId:string;inputId:string},now=Date.now()){
 const affected=d.prepare("SELECT r.run_id FROM task_runs r JOIN run_inputs i ON i.run_id=r.run_id WHERE r.task_id=? AND i.input_id=? AND i.input_mode='own' AND r.state IN ('queued','running','result_pending','waiting')").all(q.taskId,q.inputId)
 for(const run of affected){
  d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(now,run.run_id!)
  d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE origin_run_id=? AND closed_at IS NULL').run(now,run.run_id!)
  d.prepare("UPDATE run_questions SET state='superseded' WHERE run_id=? AND state='pending'").run(run.run_id!)
 }
 if(affected.length)d.prepare("UPDATE tasks SET status='interrupted',status_reason='input_required',updated_at=? WHERE id=? AND status NOT IN ('completed','cancelled')").run(now,q.taskId)
 return affected.length
}
function refIn(d:Sql,a:Row):RunRef {const r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(a.run_id!)!;return {runId:String(r.run_id),assignmentId:String(a.assignment_id),taskId:String(r.task_id),executionSessionId:String(a.execution_session_id),fence:Number(a.fence),generation:Number(r.generation),contractRevision:Number(r.contract_revision),controlRevision:Number(r.control_revision),ownerEpoch:String(a.owner_epoch)}}
export function taskMessageIn(d:Sql,taskId:string,content:string){
 const t=currentTask(d,taskId)
 // Freeze the source at publication, even if a later handback changes ownership.
 if(d.prepare('SELECT 1 FROM tasks WHERE id<>? AND '+assistantObjectScopeSql('task','id')+' LIMIT 1').get(taskId,t.session_id!)){
  const same=d.prepare('SELECT id FROM tasks WHERE title=? AND '+assistantObjectScopeSql('task','id')+' ORDER BY rowid').all(t.title!,t.session_id!)
  const suffix=same.length>1?' · '+(same.findIndex(row=>row.id===taskId)+1):''
  content='「'+t.title+suffix+'」'+content
 }
 return content
}
// run_result_one_terminal permits exactly one terminal result per assignment.
// Keep that row's public identity independent of the private execution identifiers.
export function reportMessageId(assignmentId:string){
 const h=runtimeHash('assistant-worker-report:'+assignmentId)
 return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20,32)].join('-')
}
export function projectRunIn(d:Sql,taskId:string,content:string,now:number,messageId:string=randomUUID()){
 const t=currentTask(d,taskId),i=d.prepare('SELECT input_id FROM assistant_input_ownership WHERE task_id=? ORDER BY updated_at,input_id LIMIT 1').get(taskId)
 content=taskMessageIn(d,taskId,content)
 if(!i){const command=d.prepare('SELECT command_id FROM action_owner_commands WHERE task_id=? ORDER BY created_at,command_id LIMIT 1').get(taskId);if(!command)throw Error('runtime_input_origin_missing');d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at,owner_command_id) VALUES(?,?,NULL,?,'reply',?,?,?)").run(randomUUID(),t.session_id!,messageId,content,now,command.command_id!);return}
 d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at) VALUES(?,?,?,?,'reply',?,?)").run(randomUUID(),t.session_id!,i.input_id!,messageId,content,now)
}
export function enqueueRunIn(d:Sql,q:{taskId:string;causeKind:string;causeRef:string;causeVersion:number;stage:string;inputIds?:readonly string[]},now=Date.now()):string {
 const t=currentTask(d,q.taskId),s=runtimeState(d)
 assertTaskAssistantIn(d,String(t.session_id),q.taskId)
 if(s.recovery_quarantine!==0)throw Error('recovery_quarantine')
 if(t.status==='completed'||t.status==='cancelled'||t.control_intent!=='run')throw Error('runtime_task_not_runnable')
 const old=d.prepare('SELECT run_id FROM task_runs WHERE task_id=? AND cause_kind=? AND cause_ref=? AND cause_version=? AND stage=? AND contract_revision=?').get(q.taskId,q.causeKind,q.causeRef,q.causeVersion,q.stage,t.current_contract_revision!)
 if(old)return String(old.run_id)
 const contract=d.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,t.current_contract_revision!)
 if(!contract)throw Error('runtime_contract_missing')
 const policy=d.prepare("SELECT * FROM model_routing_policies WHERE policy_id='cluskit-assistant-pending' AND is_active_assistant=0").get()??d.prepare('SELECT * FROM model_routing_policies WHERE is_active_assistant=1').get()
 const inputs=q.inputIds??unboundOwnIn(d,q.taskId).map(i=>String(i.input_id))
 if(inputs.length>16||new Set(inputs).size!==inputs.length)throw Error('invalid_runtime_inputs')
 if(!inputs.length&&d.prepare(`SELECT 1 FROM assistant_input_ownership o WHERE o.task_id=? AND o.mode='own' AND o.task_revision=? AND o.state IN ('handback','released')
  AND EXISTS(SELECT 1 FROM assistant_decisions decision,json_each(decision.results_json) result
   WHERE json_extract(result.value,'$.kind')='accept' AND json_extract(result.value,'$.taskId')=o.task_id AND json_extract(result.value,'$.inputId')=o.input_id)`).get(q.taskId,t.current_contract_revision!))throw Error('runtime_delegation_handed_back')
 const id=randomUUID(),limits=settingsIn(d),watermark=Number(d.prepare('SELECT coalesce(max(rowid),0) AS n FROM assistant_inputs WHERE '+assistantObjectScopeSql('input','input_id')).get(t.session_id!)!.n)
 d.prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,?,?,?,?,?, 'readonly_worker','queued',?,?,?,?,?,?,?)").run(id,q.taskId,t.current_contract_revision!,contract.content_digest!,t.control_revision!,s.recovery_generation!,q.causeKind,q.causeRef,q.causeVersion,q.stage,policy?.worker_model_ref??null,policy?.revision??0,watermark,limits.maxCalls,limits.maxTokens,now,now)
 const source=new SourceSubscriptions({readTx:fn=>fn(d),writeTx:fn=>fn(d)},()=>now)
 inputs.forEach((inputId,ordinal)=>{
  const o=d.prepare("SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=? AND mode='own' AND state IN ('assigned','delivered','included')").get(inputId,q.taskId)
  if(!o)throw Error('runtime_input_scope_denied')
  d.prepare('INSERT INTO run_inputs(run_id,input_id,ownership_revision,ordinal,context_mode,input_mode) VALUES(?,?,?,?,?,?)').run(id,inputId,o.revision!,ordinal,o.state==='included'?'included_context':'unread','own')
  freezeInputIn(d,id,q.taskId,inputId,'own',Number(o.revision),source)
 })
 for(const candidate of inputs.length<16?source.contextCandidatesIn(d,q.taskId,16-inputs.length):[]){
  if(inputs.includes(candidate.inputId))continue
  const ordinal=Number(d.prepare('SELECT count(*) n FROM run_inputs WHERE run_id=?').get(id)!.n)
  if(ordinal>=16)break
  d.prepare("INSERT INTO run_inputs(run_id,input_id,ownership_revision,ordinal,context_mode,input_mode) VALUES(?,?,?,?,?,'context')").run(id,candidate.inputId,0,ordinal,'unread')
  freezeInputIn(d,id,q.taskId,candidate.inputId,'context',0,source)
 }
 return id
}
export function resumeManagedTaskIn(d:Sql,taskId:string,now=Date.now()){
 if(!d.prepare('SELECT 1 FROM task_runs WHERE task_id=? LIMIT 1').get(taskId))return
 const t=currentTask(d,taskId)
 const groups=d.prepare('SELECT g.* FROM run_wait_groups g JOIN task_runs r ON r.run_id=g.origin_run_id WHERE r.task_id=? AND g.closed_at IS NULL').all(taskId)
 if(groups.length){
  let successor:string|null=null
  for(const g of groups)successor=satisfyGroupIn(d,String(g.group_id),now,enqueueRunIn)??successor
  if(!successor)d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required',updated_at=? WHERE id=?").run(now,taskId)
  return
 }
 enqueueRunIn(d,{taskId,causeKind:'control_resume',causeRef:taskId,causeVersion:Number(t.control_revision),stage:'resume'},now)
}
function receiptIn<T>(d:Sql,key:string,kind:string,hash:string):T|undefined {const row=d.prepare('SELECT * FROM run_owner_actions WHERE request_key=?').get(key);if(!row)return;if(row.kind!==kind||row.payload_hash!==hash)throw Error('request_key_conflict');return JSON.parse(String(row.receipt_json)) as T}
function saveReceipt(d:Sql,key:string,kind:string,hash:string,result:unknown,now:number){d.prepare('INSERT INTO run_owner_actions VALUES(?,?,?,?,?)').run(key,kind,hash,JSON.stringify(result),now)}
interface OwnerAnswer {sessionId:string;questionId:string;expectedVersion:number;requestKey:string;answer:string;expectedRevision?:number;expectedControlRevision?:number}
/** Same transaction for detail and Inbox answers. Inbox projects its own receipt
 * because the original user message is already on the timeline. */
export function answerRuntimeQuestionIn(d:Sql,q:OwnerAnswer,now:number,{child,fromInbox}:{child?:ChildWaitRequest;fromInbox?:boolean}={}){
 const kind=child?'answer_child':'answer'
 runtimeText(q.answer,8192);const hash=runtimeHash(JSON.stringify(q))
 ownerSessionIn(d,q.sessionId);const old=receiptIn<{questionId:string;successorRunId:string|null}>(d,q.requestKey,kind,hash);if(old)return {questionId:old.questionId,successorRunId:old.successorRunId,duplicate:true}
 const question=d.prepare('SELECT * FROM run_questions WHERE question_id=?').get(q.questionId);if(!question)throw Error('runtime_question_not_found')
 const t=currentTask(d,String(question.task_id)),s=runtimeState(d)
 const memberState=d.prepare('SELECT * FROM run_wait_members WHERE wait_id=?').get(question.wait_id!)!
 if(!d.prepare('SELECT 1 FROM assistant_task_owners WHERE task_id=? AND assistant_id=?').get(t.id!,assertAssistantDisplayIn(d,q.sessionId).assistantId)||question.version!==q.expectedVersion||question.state!=='pending'||memberState.state!=='open'||memberState.deadline_at!==null&&Number(memberState.deadline_at)<=now||question.contract_revision!==t.current_contract_revision||t.control_intent==='stop'||t.status==='cancelled'||t.status==='completed'||s.recovery_quarantine!==0||s.recovery_generation!==question.generation||(q.expectedRevision!==undefined&&q.expectedRevision!==t.revision)||(q.expectedControlRevision!==undefined&&q.expectedControlRevision!==t.control_revision))throw Error('stale_runtime_question')
 const parked=child?parkChildIn(d,child,String(memberState.group_id)):undefined
 d.prepare("UPDATE run_questions SET state='answered',answer=?,answer_request_key=?,answer_digest=?,answered_at=? WHERE question_id=?").run(q.answer,q.requestKey,hash,now,q.questionId)
 d.prepare("UPDATE run_wait_members SET state='satisfied',satisfied_at=? WHERE wait_id=? AND state='open'").run(now,question.wait_id!)
 const successorRunId=satisfyGroupIn(d,String(memberState.group_id),now,enqueueRunIn)
 if(!fromInbox)projectRunIn(d,String(t.id),'补充信息：'+q.answer,now)
 const result={questionId:q.questionId,successorRunId};saveReceipt(d,q.requestKey,kind,hash,{...result,...parked},now);return {...result,duplicate:false}
}
function inputIncludedIn(d:Sql,ref:RunRef,inputId:string){
 return !!d.prepare("SELECT 1 FROM run_deliveries WHERE assignment_id=? AND (input_id=? OR source_ref=?) AND state='included' AND session_seq IS NOT NULL AND turn>0").get(ref.assignmentId,inputId,'run-start:'+ref.runId)
}
function acknowledgeInputIn(d:Sql,ref:RunRef,input:WorkerFrozenInput,source:SourceSubscriptions,now:number){
 if(!inputIncludedIn(d,ref,input.inputId))throw Error('runtime_input_not_included')
 if(input.inputMode==='own'){
  const changed=d.prepare("UPDATE assistant_input_ownership SET state='handled',updated_at=? WHERE task_id=? AND input_id=? AND mode='own' AND revision=? AND state='included'").run(now,ref.taskId,input.inputId,input.ownershipRevision).changes
  const current=d.prepare('SELECT state FROM assistant_input_ownership WHERE task_id=? AND input_id=?').get(ref.taskId,input.inputId)
  if(!changed&&current?.state!=='handled')throw Error('runtime_input_not_included')
  d.prepare("UPDATE assistant_inputs SET state='handled',updated_at=? WHERE input_id=? AND state='assigned' AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('handled','released','handback'))").run(now,input.inputId)
 }
 source.acknowledgeIn(d,ref.taskId,input.contextRefs)
}

export class TaskRuntime {
 private readonly db:Store
 private readonly owner:RuntimeOwner|undefined
 private readonly now:()=>number
 private waitScanAfter=0
 constructor(db:Store,owner?:RuntimeOwner,now=Date.now){this.db=db;this.owner=owner;this.now=now}
 get modelSlotLimit(){return this.settings().modelSlots}
 settings(){return this.db.readTx(settingsIn)}
 configure(q:{sessionId:string;expectedRevision:number;requestKey:string;modelSlots:number;maxResident:number;maxCalls:number;maxTokens:number;workerSessionReuseSec?:number}):RuntimeSettings {
  const hash=runtimeHash(JSON.stringify(q));return this.db.writeTx(d=>{ownerSessionIn(d,q.sessionId);const old=receiptIn<RuntimeSettings>(d,q.requestKey,'configure',hash);if(old)return old
   const current=settingsIn(d)
   if(current.revision!==q.expectedRevision)throw Error('runtime_settings_conflict')
   const reuseSec=q.workerSessionReuseSec===undefined?current.workerSessionReuseSec:q.workerSessionReuseSec
   if(![q.modelSlots,q.maxResident,q.maxCalls,q.maxTokens].every(Number.isSafeInteger)||q.modelSlots<1||q.modelSlots>MAX_RUNTIME_CONCURRENCY||q.maxResident<1||q.maxResident>MAX_RUNTIME_CONCURRENCY||q.maxCalls<1||q.maxCalls>10000||q.maxTokens<1024||q.maxTokens>1000000000||!Number.isSafeInteger(reuseSec)||(reuseSec!==-1&&(reuseSec<0||reuseSec>MAX_WORKER_SESSION_REUSE_SEC)))throw Error('invalid_runtime_settings')
   d.prepare('UPDATE runtime_limits SET revision=revision+1,model_slots=?,max_resident=?,max_calls=?,max_tokens=?,worker_session_reuse_sec=? WHERE singleton=1').run(q.modelSlots,q.maxResident,q.maxCalls,q.maxTokens,reuseSec)
   const result=settingsIn(d);saveReceipt(d,q.requestKey,'configure',hash,result,this.now());return result
  })
 }
 isManagedTask(taskId:string){return this.db.readTx(d=>!!d.prepare('SELECT 1 FROM task_runs WHERE task_id=? LIMIT 1').get(taskId))}
 identity(sessionId:string):RunRef|null {return this.db.readTx(d=>{const a=d.prepare("SELECT * FROM run_assignments WHERE execution_session_id=? ORDER BY (state<>'ended') DESC, claimed_at DESC, rowid DESC LIMIT 1").get(sessionId);return a?refIn(d,a):null})}
 lookupSession(sessionId:string){const ref=this.identity(sessionId);if(!ref)return null;let current=true;try{this.assertCurrent(ref)}catch{current=false}return {ref,current}}
 assertCurrentIn(d:Sql,ref:RunRef){
  assertRuntimeOwner(this.owner)
  const a=d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(ref.assignmentId),r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(ref.runId),t=currentTask(d,ref.taskId),s=runtimeState(d)
  assertTaskAssistantIn(d,String(t.session_id),ref.taskId)
  if(!a||!r||a.run_id!==ref.runId||r.task_id!==ref.taskId||a.execution_session_id!==ref.executionSessionId||a.fence!==ref.fence||a.owner_epoch!==ref.ownerEpoch||a.owner_epoch!==this.owner!.epoch||a.state==='ended'||r.state!=='running')throw Error('stale_runtime_assignment')
  if(s.recovery_quarantine!==0||s.recovery_generation!==ref.generation||r.generation!==ref.generation)throw Error('stale_recovery_generation')
  if(t.current_contract_revision!==ref.contractRevision||t.control_revision!==ref.controlRevision||r.contract_revision!==ref.contractRevision||r.control_revision!==ref.controlRevision||t.control_intent!=='run'||t.status!=='active')throw Error('runtime_control_changed')
  const contract=d.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision=?').get(ref.taskId,ref.contractRevision)
  if(!contract||contract.content_digest!==r.contract_hash||runtimeHash(String(contract.contract_json))!==r.contract_hash)throw Error('runtime_contract_changed')
  if(!resolveRunPolicyIn(d,r).ok)throw Error('model_policy_revision_conflict')
  if(!childSuccessorCurrentIn(d,r))throw Error('runtime_child_wait_stale')
  this.frozenInputsIn(d,ref)
 }
 assertCurrent(ref:RunRef){this.db.readTx(d=>this.assertCurrentIn(d,ref))}
 private ensureInputSnapshotsIn(d:Sql,runId:string,taskId:string){
  const source=new SourceSubscriptions(this.db,this.now)
  for(const input of d.prepare('SELECT i.* FROM run_inputs i WHERE i.run_id=? AND NOT EXISTS(SELECT 1 FROM run_input_snapshots s WHERE s.run_id=i.run_id AND s.input_id=i.input_id)').all(runId))freezeInputIn(d,runId,taskId,String(input.input_id),input.input_mode as 'own'|'context',Number(input.ownership_revision),source)
 }
 private frozenInputsIn(d:Sql,ref:Pick<RunRef,'runId'|'taskId'>):WorkerFrozenInput[]{
  const source=new SourceSubscriptions(this.db,this.now)
  return d.prepare('SELECT i.*,s.snapshot_json,s.snapshot_hash FROM run_inputs i LEFT JOIN run_input_snapshots s ON s.run_id=i.run_id AND s.input_id=i.input_id WHERE i.run_id=? ORDER BY i.ordinal').all(ref.runId).map(row=>{
   if(typeof row.snapshot_json!=='string'||runtimeHash(row.snapshot_json)!==row.snapshot_hash)throw Error('runtime_input_snapshot_missing')
   const input=JSON.parse(row.snapshot_json) as WorkerFrozenInput
   if(input.inputId!==row.input_id||input.inputMode!==row.input_mode||input.ownershipRevision!==row.ownership_revision)throw Error('runtime_input_snapshot_changed')
   if(input.inputMode==='own'){
    const o=d.prepare("SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=? AND mode='own'").get(input.inputId,ref.taskId)
    if(!o||o.revision!==input.ownershipRevision||o.state==='released'||o.state==='handback')throw Error('stale_runtime_input_ownership')
   }else if(input.inputMode!=='context'||input.ownershipRevision!==0||!input.contextRefs.length)throw Error('runtime_context_scope_denied')
   source.assertRefsIn(d,ref.taskId,input.contextRefs)
   return input
  })
 }
 enqueueSourceInputs(limit=16){return this.advanceInputs(limit)}
 advanceInputs(limit=16){
  assertRuntimeOwner(this.owner)
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_runtime_page')
  const plans=this.db.readTx(d=>{
   const source=new SourceSubscriptions(this.db,this.now),s=runtimeState(d)
   if(s.recovery_quarantine!==0)return []
   const candidates:{taskId:string;causeKind:string;causeRef:string;causeVersion:number;stage:string}[]=[]
   for(const t of d.prepare(`SELECT t.id FROM tasks t WHERE t.id IN (SELECT task_id FROM assistant_task_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1))) AND t.status='active' AND t.control_intent='run' AND EXISTS(SELECT 1 FROM task_runs r WHERE r.task_id=t.id)
    AND NOT EXISTS(SELECT 1 FROM run_assignments a WHERE a.task_id=t.id AND a.state<>'ended')
    AND NOT EXISTS(SELECT 1 FROM task_runs r WHERE r.task_id=t.id AND r.state IN ('queued','running','result_pending','waiting') AND r.generation=? AND r.control_revision=t.control_revision AND r.contract_revision=t.current_contract_revision)
    ORDER BY t.priority DESC,t.updated_at,t.id LIMIT ?`).all(s.recovery_generation!,limit)){
    const own=unboundOwnIn(d,String(t.id),1)[0]
    const context=own?undefined:source.contextCandidatesIn(d,String(t.id),1)[0]
    if(!own&&!context)continue
    const sourceRef=own?source.refsForInputIn(d,String(t.id),String(own.input_id),'own')[0]:context!.contextRefs[0]
    const causeRef=sourceRef?.deliveryId??String(own?.input_id??context!.inputId),causeVersion=sourceRef?.subscriptionRevision??Number(own?.revision??1)
    candidates.push({taskId:String(t.id),causeKind:sourceRef?'source_input':'pending_inputs',causeRef,causeVersion,stage:'followup'})
   }
   return candidates
  })
  let queued=0
  for(const plan of plans)try{queued+=this.db.writeTx(d=>{
    const before=Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(plan.taskId)!.n)
    enqueueRunIn(d,plan,this.now())
    return Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(plan.taskId)!.n)>before?1:0
   })}catch(error){if(!(error instanceof Error)||!/^(?:stale_source_|source_subscription_changed|runtime_(?:source_authority_changed|delegation_handed_back))/u.test(error.message))throw error}
  return {queued}
 }
 claimNext(q:{maxActive?:number}={}):WorkerClaim|undefined {
  assertRuntimeOwner(this.owner)
  const ref=this.db.writeTx(d=>{
   const s=runtimeState(d);if(s.recovery_quarantine!==0)return
   TaskFlowStore.inTransaction(d).syncTasks(d)
   d.prepare(`UPDATE task_runs SET state='interrupted',updated_at=? WHERE state='queued' AND (
    generation<>? OR EXISTS(SELECT 1 FROM tasks t WHERE t.id=task_runs.task_id AND (t.control_revision<>task_runs.control_revision OR t.current_contract_revision<>task_runs.contract_revision OR t.status IN ('completed','cancelled'))))`).run(this.now(),s.recovery_generation!)
   // Stored outcomes have priority over dispatch. Never recompute a result just
   // because the process stopped between the two durable commit points.
   for(const pending of d.prepare('SELECT result_id FROM run_results WHERE applied_at IS NULL ORDER BY stored_at,result_id LIMIT 16').all())this.applyIn(d,String(pending.result_id))
   if(d.prepare('SELECT 1 FROM run_results WHERE applied_at IS NULL LIMIT 1').get())return
   const max=Math.min(q.maxActive??settingsIn(d).maxResident,settingsIn(d).maxResident)
   if(Number(d.prepare("SELECT count(*) AS n FROM run_assignments WHERE state<>'ended'").get()!.n)>=max)return
   const hasFlows=!!d.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='task_flow_nodes'").get()
   const flowGuard=hasFlows?"AND NOT EXISTS(SELECT 1 FROM task_flow_nodes n JOIN task_flows f ON n.flow_id=f.flow_id WHERE n.task_id=t.id AND (n.status NOT IN ('queued','running') OR f.status IN ('paused','cancelled'))) ":""
   const r=d.prepare(`SELECT r.* FROM task_runs r JOIN tasks t ON t.id=r.task_id
    WHERE r.state='queued' AND r.generation=? ${flowGuard}AND t.id IN (SELECT task_id FROM assistant_task_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1))) AND t.status='active' AND t.control_intent='run'
    AND r.control_revision=t.control_revision AND r.contract_revision=t.current_contract_revision
    AND NOT EXISTS(SELECT 1 FROM run_assignments a WHERE a.task_id=r.task_id AND a.state<>'ended')
    AND NOT EXISTS(SELECT 1 FROM run_wait_groups g JOIN task_runs p ON p.run_id=g.origin_run_id JOIN run_wait_members w ON w.group_id=g.group_id
     WHERE p.task_id=t.id AND g.closed_at IS NULL AND w.wait_id LIKE 'child-result:%')
    AND NOT EXISTS(SELECT 1 FROM run_dependencies dep WHERE dep.task_id=t.id AND NOT EXISTS(
     SELECT 1 FROM task_acceptances a WHERE a.task_id=dep.depends_on_task_id AND a.task_revision=dep.required_contract_revision AND a.decision='accepted')
     AND NOT EXISTS(
      SELECT 1 FROM tasks dt WHERE dt.id=dep.depends_on_task_id AND dt.current_contract_revision=dep.required_contract_revision AND dt.status='completed' AND dt.status_reason='accepted')
     -- A closed child-result with missing acceptance must reach the stronger
     -- proof check below and be interrupted, not wait forever as an ordinary edge.
     AND NOT EXISTS(SELECT 1 FROM run_wait_members m JOIN run_wait_groups g ON g.group_id=m.group_id
      WHERE r.cause_kind='wait_group' AND g.group_id=r.cause_ref AND g.successor_run_id=r.run_id AND g.closed_at IS NOT NULL
       AND m.wait_id LIKE 'child-result:%' AND m.target_ref=dep.depends_on_task_id AND m.target_version=dep.required_contract_revision))
    ORDER BY t.priority DESC,r.created_at,r.run_id LIMIT 1`).get(s.recovery_generation!)
   if(!r)return
   const flows=TaskFlowStore.inTransaction(d)
   const bound=flows.flowForTask(String(r.task_id))
   if(bound)flows.markNodeRunning(bound.flow.flowId,bound.node.nodeKey)
   const upstreamOutputs:Record<string,Record<string,unknown>>={}
   const excludedSet=new Set<string>()
   const dependsOn=bound?bound.flow.edges.filter(e=>e.toNodeKey===bound.node.nodeKey).map(e=>e.fromNodeKey):[]
   for(const key of dependsOn){
    const parent=bound!.flow.nodes.find(n=>n.nodeKey===key)
    if(!parent?.outputRef)continue
    upstreamOutputs[key]=compactOutputRef(parent.outputRef)
    const excluded=parent.outputRef.excludedTargets
    if(Array.isArray(excluded))for(const target of excluded)if(typeof target==='string')excludedSet.add(target)
   }
   const flowContext=bound?{flowId:bound.flow.flowId,nodeKey:bound.node.nodeKey,nodeKind:bound.node.nodeKind,attempt:bound.node.attempt,dependsOn,upstreamOutputs,excludedTargets:[...excludedSet]}:undefined
   if(!childSuccessorCurrentIn(d,r)){
    d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='reconciliation_required',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
    projectRunIn(d,String(r.task_id),'子任务原件或授权已变化，未继续执行；需核对原验收记录。',this.now())
    return
   }
   const resolvedPolicy=resolveRunPolicyIn(d,r)
   if(!resolvedPolicy.ok){
    d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='input_required',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
    projectRunIn(d,String(r.task_id),'模型策略已变化，本次未发送模型请求；确认当前设置后可恢复任务。',this.now());return
   }
   // A current deterministic Run stays queued. An obsolete one must hit
   // the policy fence above, not block every later Run or inherit a new model.
   if(!resolvedPolicy.modelRef)return
   try{this.ensureInputSnapshotsIn(d,String(r.run_id),String(r.task_id));this.frozenInputsIn(d,{runId:String(r.run_id),taskId:String(r.task_id)})}
   catch(error){
    if(!(error instanceof Error)||!/^(?:stale_source_|source_subscription_changed|stale_runtime_input_|runtime_(?:source_authority_changed|context_scope_denied|input_snapshot_))/u.test(error.message))throw error
    d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='input_required',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
    projectRunIn(d,String(r.task_id),'输入来源或经办权限已变化，本次未发送模型请求；原输入仍保留，请核对后恢复。',this.now());return
   }
   const rawLimits=d.prepare('SELECT * FROM runtime_limits WHERE singleton=1').get()
   const reuseSec=rawLimits&&Object.hasOwn(rawLimits,'worker_session_reuse_sec')?Number(rawLimits.worker_session_reuse_sec):0
   const reuseEligibleCauses=new Set(['wait_group','task_input','pending_inputs','source_input','control_resume','owner_rework'])
   let reusedSid:string|undefined
   if(reuseSec!==0&&reuseEligibleCauses.has(String(r.cause_kind))){
    const prev=d.prepare(`SELECT a.execution_session_id,a.ended_at,pr.state AS prev_run_state,pr.contract_revision,pr.generation,pr.model_ref
     FROM run_assignments a JOIN task_runs pr ON pr.run_id=a.run_id
     WHERE a.task_id=? AND a.state='ended' AND a.ended_at IS NOT NULL
     ORDER BY a.ended_at DESC,a.rowid DESC LIMIT 1`).get(r.task_id!)
    const prevSid=typeof prev?.execution_session_id==='string'?prev.execution_session_id:''
    const withinWindow=Boolean(prev)&&(reuseSec===-1||(this.now()-Number(prev!.ended_at))<=reuseSec*1000)
    if(prev&&prevSid&&!prevSid.startsWith('host:')&&withinWindow
     &&(prev.prev_run_state==='completed'||prev.prev_run_state==='waiting')
     &&Number(prev.contract_revision)===Number(r.contract_revision)
     &&Number(prev.generation)===Number(r.generation)
     &&String(prev.model_ref??'')===String(resolvedPolicy.modelRef??'')
     &&!d.prepare("SELECT 1 FROM run_assignments WHERE execution_session_id=? AND state<>'ended' LIMIT 1").get(prevSid)){
     reusedSid=prevSid
    }
   }
   const sessionReused=Boolean(reusedSid)
   const id=randomUUID(),sid=reusedSid??('cluskit-worker-'+randomUUID()),fence=Number(d.prepare('SELECT coalesce(max(fence),0)+1 AS n FROM run_assignments WHERE run_id=?').get(r.run_id!)!.n)
   d.prepare("INSERT INTO run_assignments VALUES(?,?,?,?,?,?,'pending',?,NULL)").run(id,r.run_id!,r.task_id!,this.owner!.epoch,sid,fence,this.now())
   d.prepare("UPDATE task_runs SET state='running',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
   const t=currentTask(d,String(r.task_id)),contract=d.prepare('SELECT contract_json,content_digest FROM task_revisions WHERE task_id=? AND revision=?').get(r.task_id!,r.contract_revision!)!
   if(contract.content_digest!==r.contract_hash||runtimeHash(String(contract.contract_json))!==r.contract_hash)throw Error('runtime_contract_changed')
   const frozen=JSON.parse(String(contract.contract_json)) as {business?:BusinessIntent;requirements?:string;acceptance_criteria?:string}
   this.ensureInputSnapshotsIn(d,String(r.run_id),String(r.task_id))
   const frozenRef=refIn(d,d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(id)!),fresh=this.frozenInputsIn(d,frozenRef)
   const disposition=new Map(d.prepare('SELECT input_id,context_mode FROM run_inputs WHERE run_id=?').all(r.run_id!).map(x=>[String(x.input_id),String(x.context_mode)]))
   const answers=r.cause_kind==='wait_group'?d.prepare("SELECT q.question_id,q.answer FROM run_questions q JOIN run_wait_groups g ON g.origin_run_id=q.run_id WHERE g.group_id=? AND q.state='answered' ORDER BY q.answered_at,q.question_id LIMIT 8").all(r.cause_ref!):[]
   let rawWaitEvidence=r.cause_kind==='wait_group'?d.prepare('SELECT w.wait_id,w.kind,w.target_ref,w.target_version,w.state,(SELECT evidence_ref FROM run_wait_receipts e WHERE e.wait_id=w.wait_id ORDER BY received_at DESC LIMIT 1) AS evidence_ref FROM run_wait_members w WHERE w.group_id=? ORDER BY w.rowid LIMIT 9').all(r.cause_ref!):[]
   if(r.cause_kind==='control_resume'&&!rawWaitEvidence.length){
    const failedGroup=d.prepare(`SELECT g.group_id FROM run_wait_groups g
     JOIN task_runs prev ON prev.run_id=g.origin_run_id
     WHERE prev.task_id=? AND g.closed_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM run_wait_members m WHERE m.group_id=g.group_id AND m.state IN ('failed','expired'))
     ORDER BY g.closed_at DESC, g.rowid DESC LIMIT 1`).get(r.task_id!)
    if(failedGroup?.group_id){
     rawWaitEvidence=d.prepare('SELECT w.wait_id,w.kind,w.target_ref,w.target_version,w.state,(SELECT evidence_ref FROM run_wait_receipts e WHERE e.wait_id=w.wait_id ORDER BY received_at DESC LIMIT 1) AS evidence_ref FROM run_wait_members w WHERE w.group_id=? ORDER BY w.rowid LIMIT 9').all(String(failedGroup.group_id))
    }
   }
   const waitEvidence:Record<string,unknown>[]=rawWaitEvidence.map((w):Record<string,unknown>=>{
    const kind=String(w.kind),targetRef=String(w.target_ref),targetVersion=Number(w.target_version)
    let outcomeSummary:Record<string,unknown>|undefined
    if(kind==='external_operation'){
     const resolved=resolveExternalWaitOutcomeIn(d,targetRef,targetVersion)
     if(resolved)outcomeSummary={...resolved}
    }else if(kind==='dependency'){
     const dep=d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(targetRef)
     if(dep)outcomeSummary={status:String(dep.status),statusReason:String(dep.status_reason)}
    }
    return outcomeSummary?{...w,outcomeSummary}:w
   })
   const previousReport=d.prepare("SELECT z.result_id,z.body_json FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL AND z.kind<>'progress' ORDER BY z.rowid DESC LIMIT 1").get(r.task_id!)
   let ownerRework:{reportId:string;reportSha256:string;reason:string}|undefined
   if(r.cause_kind==='owner_rework'){
    const saved=d.prepare('SELECT result_json FROM action_owner_receipts WHERE request_key=? AND kind=?').get(r.cause_ref!,rejectionKind)
    const review=saved&&JSON.parse(String(saved.result_json))
    if(!review||review.successorRunId!==r.run_id||review.taskId!==r.task_id||review.contractRevision!==r.contract_revision||review.contractHash!==r.contract_hash||
     review.generation!==r.generation||review.controlRevision!==r.control_revision||!previousReport||review.reportId!==previousReport.result_id||
     review.reportSha256!==runtimeHash(String(previousReport.body_json))){
     // A stale rework must not roll back the claim forever and starve unrelated tasks.
     d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
     d.prepare("UPDATE tasks SET status='interrupted',status_reason='input_required',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
     d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id=?").run(this.now(),id)
     projectRunIn(d,String(r.task_id),'返工依据已变化，未发送模型请求，请核对最新报告。',this.now());return
    }
    ownerRework={reportId:review.reportId,reportSha256:review.reportSha256,reason:review.reason}
   }
   const checkpointRows=d.prepare('SELECT c.body_json FROM run_checkpoints c JOIN run_assignments a ON a.assignment_id=c.assignment_id WHERE a.task_id=? ORDER BY c.created_at ASC,c.rowid ASC LIMIT 20').all(r.task_id!)
   const allCheckpoints=checkpointRows.map(row=>{try{return JSON.parse(String(row.body_json))}catch{return String(row.body_json)}})
   const checkpoint=allCheckpoints.length?allCheckpoints.at(-1):null
   const taskSession=String(d.prepare('SELECT session_id FROM tasks WHERE id=?').get(r.task_id!)?.session_id??'')
   let effectivePermissionMode:string|null=null
   try{
    const permRow=d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('permission:'+taskSession)
    if(typeof permRow?.value==='string'){
     const parsed=JSON.parse(permRow.value) as {mode?:unknown}
     if(typeof parsed.mode==='string'&&parsed.mode)effectivePermissionMode=parsed.mode
    }
   }catch{/* permission lookup is advisory metadata */}
   const hasApprovedAnswer=answers.length>0
   const versionPins=versionPinsIn(d,taskSession)
   const hasExternalOrDepWait=waitEvidence.some(w=>w.kind==='external_operation'||w.kind==='dependency')
   const hasFailedWait=waitEvidence.some(w=>w.state==='failed'||w.state==='expired')
   const resumeHint=r.cause_kind==='control_resume'&&hasFailedWait
    ?'本次为中断后恢复执行，waitEvidence 中附带了上一轮失败或超时的异步作业回执。请先核对真实失败原因（如 remoteJobId / reason / outcomeSummary），不要盲目重复等待已结束的旧租约或忽视根因。'
    :r.cause_kind==='wait_group'&&waitEvidence.some(w=>String(w.target_ref??'').startsWith(MCP_JOB_REF_PREFIX))
    ?'运行时托管的 MCP 后台作业已到终态。请先核对 waitEvidence[].outcomeSummary（summary.state / remoteState / lastSummary / lastPollCallId）：成功则按需以非阻塞方式（不带 wait_ms/timeout）读取一次结果明细后汇报；失败或 unknown 则据此诊断根因，需要重试写操作时必须先经 assistant_worker_question 取得用户确认，严禁静默重复发起。'
    :r.cause_kind==='wait_group'&&hasExternalOrDepWait&&answers.length===0
    ?'外部异步操作或依赖等待已返回回执。请先核对 waitEvidence 中的真实结果、状态与计数后再汇报；严禁在缺少真实数据时假设或编造已完成结论。'
    :sessionReused
     ?'已复用原 Worker 会话（保留前序完整对话与工具输出上下文），请直接基于用户最新答复/追问/恢复指令继续推进，严禁重复扫描已完成目标。'
     :r.stage==='resume'&&(checkpoint!==null||previousReport)
      ?'已有阶段发现结果与检查点，请直接基于已有 checkpoints / previousReport 和用户答复继续推进，不要从头重复扫描已完成目标。'
      :undefined
   const buildContent=(checkpoints:unknown[])=>JSON.stringify({runId:r.run_id,purpose:'readonly_worker',...(sessionReused?{sessionReused:true}:{}),...(effectivePermissionMode?{effectivePermissionMode}:{}),...(hasApprovedAnswer?{hasApprovedAnswer}:{}),business:businessIntent(frozen.business),requirements:frozen.requirements??'',acceptanceCriteria:frozen.acceptance_criteria??'',cause:{kind:r.cause_kind,ref:ownerRework?.reportId??r.cause_ref,stage:r.stage},ownerRework,inputs:fresh.map(x=>({...x,inputDisposition:disposition.get(x.inputId),authority:x.inputMode==='context'?'readonly_background':'owned_input'})),answers,waitEvidence,previousReport:previousReport?{reportId:previousReport.result_id,report:JSON.parse(String(previousReport.body_json))}:null,checkpoint,...(checkpoints.length>1?{checkpoints}:{}),...(resumeHint?{resumeHint}:{}),modelRef:resolvedPolicy.modelRef,policyRevision:resolvedPolicy.policyRevision,...(flowContext?{flowContext,upstreamOutputs:flowContext.upstreamOutputs,excludedTargets:flowContext.excludedTargets}:{}),versionPins})
   let keptCheckpoints=allCheckpoints
   let content=buildContent(keptCheckpoints)
   while(Buffer.byteLength(content)>56*1024&&keptCheckpoints.length>1){
    keptCheckpoints=keptCheckpoints.slice(1)
    content=buildContent(keptCheckpoints)
   }
   if(Buffer.byteLength(content)>64*1024){
    d.prepare("UPDATE task_runs SET state='failed',updated_at=? WHERE run_id=?").run(this.now(),r.run_id!)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='budget_exhausted',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
    d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id=?").run(this.now(),id)
    projectRunIn(d,String(r.task_id),'本次执行上下文超过读取上限，原始要求与补充已完整保存。请拆分范围后恢复任务。',this.now())
    return
   }
   const materialIds=[...new Set(fresh.flatMap(x=>x.materialIds))]
   d.prepare("INSERT INTO run_deliveries(assignment_id,source_ref,input_id,message_id,content,material_ids_json,state) VALUES(?,?,NULL,?,?,?,'pending')").run(id,'run-start:'+r.run_id,randomUUID(),content,JSON.stringify(materialIds))
   d.prepare("UPDATE tasks SET status_reason='running',updated_at=? WHERE id=?").run(this.now(),r.task_id!)
   TaskFlowStore.inTransaction(d).syncTasks(d)
   return refIn(d,d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(id)!)
  })
  return ref?this.context(ref):undefined
 }
 context(ref:RunRef):WorkerClaim {return this.db.readTx(d=>{
  this.assertCurrentIn(d,ref);const r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(ref.runId)!,t=currentTask(d,ref.taskId),contract=JSON.parse(String(d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(ref.taskId,ref.contractRevision)!.contract_json)) as {business?:BusinessIntent;requirements?:string;acceptance_criteria?:string}
  const resolvedPolicy=resolveRunPolicyIn(d,r)
  const deliveryRows=d.prepare('SELECT content FROM run_deliveries WHERE assignment_id=? ORDER BY rowid').all(ref.assignmentId)
  let meta:Record<string,unknown>={}
  try{meta=JSON.parse(String(deliveryRows[0]?.content??'{}')) as Record<string,unknown>}catch{}
  let flowContext=meta.flowContext as FlowClaimContext|undefined
  if(!flowContext){
   const bound=TaskFlowStore.inTransaction(d).flowForTask(ref.taskId)
   if(bound){
    const upstreamOutputs:Record<string,Record<string,unknown>>={}
    const excludedSet=new Set<string>()
    const dependsOn=bound.flow.edges.filter(e=>e.toNodeKey===bound.node.nodeKey).map(e=>e.fromNodeKey)
    for(const key of dependsOn){
     const parent=bound.flow.nodes.find(n=>n.nodeKey===key)
     if(!parent?.outputRef)continue
     upstreamOutputs[key]=compactOutputRef(parent.outputRef)
     const excluded=parent.outputRef.excludedTargets
     if(Array.isArray(excluded))for(const target of excluded)if(typeof target==='string')excludedSet.add(target)
    }
    flowContext={flowId:bound.flow.flowId,nodeKey:bound.node.nodeKey,nodeKind:bound.node.nodeKind,attempt:bound.node.attempt,dependsOn,upstreamOutputs,excludedTargets:[...excludedSet]}
   }
  }
  return {...ref,...contract.business?{business:businessIntent(contract.business)!}:{},sourceSessionId:String(t.session_id),modelRef:resolvedPolicy.ok?resolvedPolicy.modelRef:typeof r.model_ref==='string'?r.model_ref:null,policyRevision:resolvedPolicy.policyRevision,requirements:contract.requirements??'',acceptanceCriteria:contract.acceptance_criteria??'',inputWatermark:Number(r.input_watermark),frozenInputs:this.frozenInputsIn(d,ref),inputs:d.prepare('SELECT * FROM run_deliveries WHERE assignment_id=? ORDER BY rowid').all(ref.assignmentId).map(x=>({inputId:String(x.input_id??x.source_ref),messageId:String(x.message_id),content:String(x.content),materialIds:JSON.parse(String(x.material_ids_json)) as string[]})),...(flowContext?{flowContext,upstreamOutputs:flowContext.upstreamOutputs,excludedTargets:flowContext.excludedTargets}:{}),...(meta.versionPins?{versionPins:meta.versionPins as VersionPins}:{})}
 })}
 deliveries(ref:RunRef){return this.db.readTx(d=>{this.assertCurrentIn(d,ref);return d.prepare('SELECT * FROM run_deliveries WHERE assignment_id=? ORDER BY rowid').all(ref.assignmentId).map(x=>({inputId:String(x.input_id??x.source_ref),messageId:String(x.message_id),content:String(x.content),materialIds:JSON.parse(String(x.material_ids_json)) as string[],state:x.state as 'pending'|'delivered'|'included',sessionSeq:x.session_seq===null?undefined:Number(x.session_seq)}))})}
 markDelivered(ref:RunRef,messageId:string,sessionSeq:number){this.db.writeTx(d=>{
  this.assertCurrentIn(d,ref)
  if(!Number.isSafeInteger(sessionSeq)||sessionSeq<0)throw Error('invalid_runtime_delivery')
  if(!d.prepare('SELECT 1 FROM run_deliveries WHERE assignment_id=? AND message_id=?').get(ref.assignmentId,messageId))throw Error('runtime_delivery_not_found')
  const inputs=this.frozenInputsIn(d,ref),source=new SourceSubscriptions(this.db,this.now)
  d.prepare("UPDATE run_deliveries SET state='delivered',session_seq=? WHERE assignment_id=? AND message_id=? AND state='pending'").run(sessionSeq,ref.assignmentId,messageId)
  d.prepare("UPDATE run_assignments SET state='running' WHERE assignment_id=? AND state='pending'").run(ref.assignmentId)
  for(const input of inputs){
   if(input.inputMode==='own')d.prepare("UPDATE assistant_input_ownership SET state='delivered',updated_at=? WHERE task_id=? AND input_id=? AND mode='own' AND revision=? AND state='assigned'").run(this.now(),ref.taskId,input.inputId,input.ownershipRevision)
   source.markDeliveredIn(d,ref.taskId,input.contextRefs)
  }
 })}
 markIncluded(ref:RunRef,messageId:string,turn:number){this.db.writeTx(d=>{
  this.assertCurrentIn(d,ref)
  if(!Number.isSafeInteger(turn)||turn<1)throw Error('invalid_runtime_delivery')
  const x=d.prepare('SELECT * FROM run_deliveries WHERE assignment_id=? AND message_id=?').get(ref.assignmentId,messageId)
  if(!x||x.state==='pending')throw Error('runtime_delivery_not_delivered')
  const inputs=this.frozenInputsIn(d,ref)
  d.prepare("UPDATE run_deliveries SET state='included',turn=? WHERE assignment_id=? AND message_id=?").run(turn,ref.assignmentId,messageId)
  for(const input of inputs)if(input.inputMode==='own')d.prepare("UPDATE assistant_input_ownership SET state='included',updated_at=? WHERE task_id=? AND input_id=? AND mode='own' AND revision=? AND state='delivered'").run(this.now(),ref.taskId,input.inputId,input.ownershipRevision)
 })}
 /** Receipt reads require the exact historical Assignment under the same live
  * kernel owner and recovery/control generation. They never resume its Run. */
 private assertInputActionIdentityIn(d:Sql,ref:RunRef){
  assertRuntimeOwner(this.owner)
  const a=d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(ref.assignmentId),bound=a?refIn(d,a):undefined,s=runtimeState(d)
  if(!a||!bound||Object.entries(bound).some(([k,v])=>ref[k as keyof RunRef]!==v)||a.owner_epoch!==this.owner!.epoch)throw Error('stale_runtime_assignment')
  const t=currentTask(d,ref.taskId)
  if(s.recovery_quarantine!==0||s.recovery_generation!==ref.generation)throw Error('stale_recovery_generation')
  if(t.current_contract_revision!==ref.contractRevision||t.control_revision!==ref.controlRevision)throw Error('runtime_control_changed')
  return bound
 }
 ackInput(ref:RunRef,q:{requestKey:string;inputId:string;expectedOwnershipRevision:number}){return this.inputAction(ref,'ack',q)}
 handbackInput(ref:RunRef,q:{requestKey:string;inputId:string;expectedOwnershipRevision:number;reason:string}){return this.inputAction(ref,'handback',q)}
 private inputAction(ref:RunRef,kind:'ack'|'handback',q:{requestKey:string;inputId:string;expectedOwnershipRevision:number;reason?:string}){
  runtimeText(q.requestKey,256);runtimeText(q.inputId,250)
  if(!Number.isSafeInteger(q.expectedOwnershipRevision)||q.expectedOwnershipRevision<0)throw Error('invalid_runtime_input')
  if(kind==='handback')runtimeText(q.reason,2048)
  return this.db.writeTx(d=>{
   const bound=this.assertInputActionIdentityIn(d,ref),hash=runtimeHash(JSON.stringify({ref:bound,kind,inputId:q.inputId,ownershipRevision:q.expectedOwnershipRevision,reason:q.reason??null}))
   const old=d.prepare('SELECT * FROM run_worker_input_actions WHERE request_key=?').get(q.requestKey)
   if(old){if(old.assignment_id!==ref.assignmentId||old.payload_hash!==hash||old.kind!==kind)throw Error('request_key_conflict');return {...JSON.parse(String(old.receipt_json)) as {inputId:string;inputMode:'own'|'context';state:'handled'|'handback';ownershipRevision:number},duplicate:true}}
   this.assertCurrentIn(d,ref)
   const input=this.frozenInputsIn(d,ref).find(i=>i.inputId===q.inputId)
   if(!input)throw Error('runtime_input_scope_denied')
   if(input.ownershipRevision!==q.expectedOwnershipRevision)throw Error('stale_ownership_revision')
   if(!inputIncludedIn(d,ref,q.inputId))throw Error('runtime_input_not_included')
   const now=this.now(),source=new SourceSubscriptions(this.db,this.now)
   if(kind==='ack'){
    if(d.prepare("SELECT 1 FROM run_worker_input_actions WHERE assignment_id=? AND input_id=? AND kind='ack'").get(ref.assignmentId,input.inputId))throw Error('runtime_input_already_handled')
    acknowledgeInputIn(d,ref,input,source,now)
   }else{
    if(input.inputMode!=='own')throw Error('runtime_context_handback_denied')
    const o=d.prepare("SELECT state FROM assistant_input_ownership WHERE task_id=? AND input_id=? AND mode='own' AND revision=?").get(ref.taskId,input.inputId,input.ownershipRevision)
    if(o?.state!=='included')throw Error('assistant_ownership_released')
    source.withdrawIn(d,ref.taskId,input.contextRefs)
    d.prepare("UPDATE assistant_input_ownership SET state='handback',release_reason=?,updated_at=? WHERE task_id=? AND input_id=? AND mode='own' AND revision=?").run(q.reason!,now,ref.taskId,input.inputId,input.ownershipRevision)
    retireInputRunsIn(d,{taskId:ref.taskId,inputId:input.inputId},now)
    // Context subscribers and other tasks do not vote on global ownership.
    // A handled owner keeps the event handled; only all-released owners make
    // it a fresh Router candidate again.
    d.prepare("UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=? WHERE input_id=? AND state='assigned' AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('released','handback'))").run(now,input.inputId)
    d.prepare("UPDATE assistant_inputs SET state='handled',updated_at=? WHERE input_id=? AND state='assigned' AND EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state='handled') AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('handled','released','handback'))").run(now,input.inputId)
    projectRunIn(d,ref.taskId,'已归还本次输入：'+q.reason,now)
   }
   const result={inputId:input.inputId,inputMode:input.inputMode,state:kind==='ack'?'handled' as const:'handback' as const,ownershipRevision:input.ownershipRevision}
   d.prepare('INSERT INTO run_worker_input_actions VALUES(?,?,?,?,?,?,?,?)').run(q.requestKey,ref.assignmentId,input.inputId,kind,input.ownershipRevision,hash,JSON.stringify(result),now)
   return {...result,duplicate:false}
  })
 }
 checkpoint(ref:RunRef,requestKey:string,body:unknown){const json=JSON.stringify(body);runtimeText(json,TEXT_OUTPUT_MAX_BYTES);return this.db.writeTx(d=>{this.assertCurrentIn(d,ref);const old=d.prepare('SELECT * FROM run_checkpoints WHERE request_key=?').get(requestKey);if(old){if(old.assignment_id!==ref.assignmentId||old.body_hash!==runtimeHash(json))throw Error('request_key_conflict');return String(old.checkpoint_id)}const id=randomUUID();d.prepare('INSERT INTO run_checkpoints VALUES(?,?,?,?,?,?)').run(id,ref.assignmentId,requestKey,json,runtimeHash(json),this.now());return id})}
 /** Trusted ActionAuthority handoff. No model text can create an approval member. */
 sealActionReviewIn(d:Sql,ref:RunRef,q:{reviewId:string;summary:string}){
  this.assertCurrentIn(d,ref)
  if(!d.prepare("SELECT 1 FROM run_deliveries WHERE assignment_id=? AND state='included' AND session_seq IS NOT NULL AND turn>0").get(ref.assignmentId))throw Error('runtime_input_not_included')
  const resultId=randomUUID(),groupId=randomUUID(),waitId=randomUUID(),now=this.now(),run=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(ref.runId)!,report=JSON.stringify({kind:'waiting',summary:q.summary,approvalReviewId:q.reviewId})
  d.prepare('INSERT INTO run_results VALUES(?,?,?,?,?,?,?,?,NULL,NULL)').run(resultId,ref.assignmentId,'action-review:'+q.reviewId,'waiting',report,runtimeHash(report),run.input_watermark!,now)
  for(const input of this.frozenInputsIn(d,ref))if(inputIncludedIn(d,ref,input.inputId))acknowledgeInputIn(d,ref,input,new SourceSubscriptions(this.db,this.now),now)
  d.prepare("INSERT INTO run_wait_groups VALUES(?,?,1,'all','action_verify','blocked','blocked',NULL,NULL)").run(groupId,ref.runId)
  d.prepare("INSERT INTO run_wait_members VALUES(?,?,'approval',?,1,?,'open',NULL)").run(waitId,groupId,q.reviewId,now+86400000)
  d.prepare('INSERT INTO action_wait_chains VALUES(?,?,NULL)').run(groupId,q.reviewId)
  d.prepare("UPDATE task_runs SET state='waiting',updated_at=? WHERE run_id=?").run(now,ref.runId)
  d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required',updated_at=? WHERE id=?").run(now,ref.taskId)
  d.prepare('UPDATE run_results SET applied_at=? WHERE result_id=?').run(now,resultId)
  projectRunIn(d,ref.taskId,q.summary,now)
  return {resultId,groupId}
 }
 stageReport(publicStage:PublicStage):WorkerReport{
  if(!Object.hasOwn(publicStages,publicStage))throw Error('invalid_runtime_report')
  return {kind:'progress',publicStage,summary:publicStages[publicStage]}
 }
  storeResult(ref:RunRef,requestKey:string,report:WorkerReport){
   if(report.publicStage!==undefined&&(report.kind!=='progress'||this.stageReport(report.publicStage).summary!==report.summary))throw Error('invalid_runtime_report')
   runtimeText(requestKey,256);runtimeText(report.summary);if(!['progress','waiting','ready','blocked','failed','dropped'].includes(report.kind))throw Error('invalid_runtime_report')
   if(report.partialFailure!==undefined&&typeof report.partialFailure!=='boolean')throw Error('invalid_runtime_report')
  if(report.evidenceRefs&&(!Array.isArray(report.evidenceRefs)||report.evidenceRefs.length>256||report.evidenceRefs.some(x=>typeof x!=='string'||x.length>256)))throw Error('invalid_runtime_report')
  if(report.kind==='blocked'&&report.question)report={...report,kind:'waiting'}
  if(report.kind==='waiting'&&!report.question&&!report.waits?.length)throw Error('runtime_wait_required')
  const json=JSON.stringify(report);runtimeText(json,TEXT_OUTPUT_MAX_BYTES*2)
  return this.db.writeTx(d=>{
   const a=d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(ref.assignmentId)
   const bound=a?refIn(d,a):undefined
   if(!a||!bound||Object.entries(bound).some(([key,value])=>value!==ref[key as keyof RunRef]))throw Error('runtime_assignment_not_found')
   const old=d.prepare('SELECT * FROM run_results WHERE request_key=?').get(requestKey)
   if(old){if(old.assignment_id!==ref.assignmentId||old.request_key!==requestKey||old.body_hash!==runtimeHash(json))throw Error('request_key_conflict');return {resultId:String(old.result_id),stale:old.stale_reason!==null}}
   let stale=false;try{this.assertCurrentIn(d,ref)}catch{stale=true}
   const id=randomUUID(),r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(ref.runId)!
   if(!stale&&report.kind==='waiting')validateWaitsIn(d,r,report,this.now())
   d.prepare('INSERT INTO run_results VALUES(?,?,?,?,?,?,?,?,NULL,?)').run(id,ref.assignmentId,requestKey,report.kind,json,runtimeHash(json),r.input_watermark!,this.now(),stale?'stale_runtime_assignment':null)
   if(!stale&&report.kind!=='progress')d.prepare("UPDATE task_runs SET state='result_pending',updated_at=? WHERE run_id=?").run(this.now(),ref.runId)
   return {resultId:id,stale}
  })
 }
 applyResult(resultId:string){assertRuntimeOwner(this.owner);return this.db.writeTx(d=>this.applyIn(d,resultId))}
 private applyIn(d:Sql,resultId:string):{state:string;questionIds:string[];projectionSuppressed?:boolean;progress?:{messageId:string;label:string;text:string}}{
  const result=d.prepare('SELECT * FROM run_results WHERE result_id=?').get(resultId);if(!result)throw Error('runtime_result_not_found')
  const a=d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(result.assignment_id!)!,r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(a.run_id!)!,t=currentTask(d,String(r.task_id)),s=runtimeState(d)
  const questionIds=()=>d.prepare('SELECT question_id FROM run_questions WHERE run_id=?').all(r.run_id!).map(x=>String(x.question_id))
  if(result.applied_at!==null)return {state:result.stale_reason?'stale':String(r.state),questionIds:questionIds()}
  const contract=d.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision=?').get(r.task_id!,r.contract_revision!)
  let staleInputs=false
  try{this.ensureInputSnapshotsIn(d,String(r.run_id),String(r.task_id));this.frozenInputsIn(d,refIn(d,a))}catch{staleInputs=true}
  const stale=result.stale_reason||staleInputs||!['running','result_pending'].includes(String(r.state))||!contract||contract.content_digest!==r.contract_hash||runtimeHash(String(contract.contract_json))!==r.contract_hash||s.recovery_quarantine!==0||s.recovery_generation!==r.generation||t.current_contract_revision!==r.contract_revision||t.control_revision!==r.control_revision||t.control_intent!=='run'||t.status==='cancelled'||t.status==='completed'||a.fence!==d.prepare('SELECT max(fence) AS n FROM run_assignments WHERE run_id=?').get(r.run_id!)?.n
  if(stale){
   const now=this.now()
   d.prepare('UPDATE run_results SET applied_at=?,stale_reason=? WHERE result_id=?').run(now,'stale_runtime_assignment',resultId)
   // A control change between store and apply leaves the old Run result_pending.
   // Retire only its own terminal result, never a progress callback, newer fence,
   // live assignment slot or outstanding Operation. Otherwise review stays blocked.
   if(s.recovery_quarantine===0&&s.recovery_generation===r.generation&&r.state==='result_pending'&&result.kind!=='progress'
      &&(r.contract_revision!==t.current_contract_revision||r.control_revision!==t.control_revision)){
    d.prepare('UPDATE task_runs SET state=?,updated_at=? WHERE run_id=? AND ?=(SELECT max(fence) FROM run_assignments WHERE run_id=?)')
     .run(t.control_intent==='stop'?'cancelled':'interrupted',now,r.run_id!,a.fence!,r.run_id!)
   }
   return {state:'stale',questionIds:[]}
  }
  const report=JSON.parse(String(result.body_json)) as WorkerReport,now=this.now()
  if(report.kind==='progress'){
   // Stage updates are transient. Only applied, forward-moving stages may
   // append fixed public copy. Ordinary findings retain their own projection.
   const stages=Object.keys(publicStages)
   let progress
   if(report.publicStage!==undefined){
    const stage=report.publicStage
    const prior=d.prepare(`SELECT json_extract(body_json,'$.publicStage') stage FROM run_results
     WHERE assignment_id=? AND kind='progress' AND applied_at IS NOT NULL AND stale_reason IS NULL`).all(a.assignment_id!)
    if(r.state==='running'&&prior.every(p=>stages.indexOf(String(p.stage))<stages.indexOf(stage))){
     const prefix=taskMessageIn(d,String(r.task_id),'')
     progress={messageId:reportMessageId(String(a.assignment_id)),label:prefix?prefix.slice(1,-1):String(t.title),text:publicStages[stage]}
    }
   }else if(!/^\s*(?:心跳|heartbeat|ping|正在处理|处理中|进行中)[。！.!…\s]*$/iu.test(report.summary)){
    projectRunIn(d,String(r.task_id),report.summary,now)
   }
   d.prepare('UPDATE run_results SET applied_at=? WHERE result_id=?').run(now,resultId)
   return {state:String(r.state),questionIds:[],...progress?{progress}:{}}
  }
  // Compatibility: a terminal report still acknowledges inputs that the
  // native Session actually included. It never marks unobserved inputs, a
  // different owner's work, or a context consumer's global event handled.
  const runRef=refIn(d,a),source=new SourceSubscriptions(this.db,this.now)
  for(const input of this.frozenInputsIn(d,runRef))if(inputIncludedIn(d,runRef,input.inputId))acknowledgeInputIn(d,runRef,input,source,now)
  let state='completed',suppressProjection=false
  if(report.kind==='waiting'){
   createWaitsIn(d,r,report,Number(result.stored_at))
   state='waiting'
   const waits=report.waits??[]
   const waitReason=report.question?'input_required':waits.some(w=>w.kind==='external_operation')?'external_operation_running':waits.some(w=>w.kind==='dependency')?'waiting_dependencies':waits.some(w=>w.kind==='time')?'waiting_time':'input_required'
   d.prepare("UPDATE tasks SET status='waiting_user',status_reason=?,updated_at=? WHERE id=?").run(waitReason,now,r.task_id!)
  }
  else if(report.kind==='ready'){
   const unverified=unverifiedReadonlyReasonIn(d,t,String(r.run_id),r.created_at,now,report)
   if(unverified){
    state='interrupted'
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='waiting_dependencies',updated_at=? WHERE id=?").run(now,r.task_id!)
   }else{
    const unbound=unboundOwnIn(d,String(r.task_id))
    if(unbound.length)enqueueRunIn(d,{taskId:String(r.task_id),causeKind:'pending_inputs',causeRef:String(unbound[0]!.input_id),causeVersion:1,stage:'followup',inputIds:unbound.map(x=>String(x.input_id))},now)
    const more=d.prepare("SELECT 1 FROM task_runs WHERE task_id=? AND state='queued' AND control_revision=? AND contract_revision=? LIMIT 1").get(r.task_id!,t.control_revision!,t.current_contract_revision!)
    const discoveryPending=!more&&String(t.task_kind)==='discovery'&&(()=>{
     const lease=d.prepare("SELECT lease_id,settled_at FROM discovery_scan_leases WHERE plan_id=? ORDER BY rowid DESC LIMIT 1").get('once:'+String(r.task_id))
     if(!lease)return false
     if(lease.settled_at===null)return true
     return Boolean(d.prepare("SELECT 1 FROM discovery_candidates WHERE batch_id=? AND status IN ('ready','conflict') LIMIT 1").get(String(lease.lease_id)))
    })()
    suppressProjection=discoveryPending||hasPendingInteractiveCardIn(d,String(r.task_id),now)
    if(discoveryPending){
     d.prepare("UPDATE tasks SET status='waiting_user',status_reason='discovery_result',updated_at=? WHERE id=?").run(now,r.task_id!)
    }else if(more){
     d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,r.task_id!)
    }else{
     const blockReason=autoCompleteBlockReasonIn(d,String(r.task_id),String(r.run_id))
     if(blockReason==='reconciliation_required'||blockReason==='input_required'){
      d.prepare("UPDATE tasks SET status='waiting_user',status_reason=?,updated_at=? WHERE id=?").run(blockReason,now,r.task_id!)
     }else if(blockReason==='running'){
      d.prepare("UPDATE tasks SET status='active',status_reason='running',updated_at=? WHERE id=?").run(now,r.task_id!)
     }else{
      const hasCompletedBy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completed_by')
      if(hasCompletedBy)d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',completed_by='policy:auto_complete',updated_at=? WHERE id=?").run(now,r.task_id!)
      else d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,r.task_id!)
     }
    }
   }
  }
  else if(report.kind==='blocked'){state='interrupted';d.prepare("UPDATE tasks SET status='interrupted',status_reason='waiting_dependencies',updated_at=? WHERE id=?").run(now,r.task_id!)}
  else if(report.kind==='failed'||report.kind==='dropped'){state='failed';d.prepare("UPDATE tasks SET status='interrupted',status_reason='run_failed',updated_at=? WHERE id=?").run(now,r.task_id!)}
  else d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required',updated_at=? WHERE id=?").run(now,r.task_id!)
  d.prepare('UPDATE task_runs SET state=?,updated_at=? WHERE run_id=?').run(state,now,r.run_id!)
  const flows=TaskFlowStore.inTransaction(d),binding=flows.flowForTask(String(r.task_id))
  if(binding&&report.partialFailure&&report.kind==='ready')flows.recordNodeOutcome(binding.flow.flowId,binding.node.nodeKey,{status:'partial_completed',targetOutcome:report.targetOutcome??null})
  else if(binding)flows.syncTasks(d)
  const currentTaskRow=currentTask(d,String(r.task_id))
  const label=report.kind==='blocked'?'处理受阻：':state==='interrupted'?'执行受阻（缺少真实工具或远端证据）：':state==='failed'?'执行失败：':''
  if(!suppressProjection)projectRunIn(d,String(r.task_id),label+report.summary,now,reportMessageId(String(a.assignment_id)))
  d.prepare('UPDATE run_results SET applied_at=? WHERE result_id=?').run(now,resultId)
  return {state,questionIds:questionIds(),projectionSuppressed:suppressProjection}
 }
 endAssignment(ref:RunRef){assertRuntimeOwner(this.owner);this.db.writeTx(d=>{const a=d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(ref.assignmentId);if(!a||a.fence!==ref.fence||a.owner_epoch!==ref.ownerEpoch)throw Error('stale_runtime_assignment');d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id=? AND state<>'ended'").run(this.now(),ref.assignmentId);const r=d.prepare('SELECT state FROM task_runs WHERE run_id=?').get(ref.runId);if(r?.state==='running'){d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=?").run(this.now(),ref.runId);d.prepare("UPDATE tasks SET status='interrupted',status_reason='stream_stopped',updated_at=? WHERE id=? AND control_intent='run' AND status='active'").run(this.now(),ref.taskId)}})}
 recover(){assertRuntimeOwner(this.owner);return this.db.writeTx(d=>{
  let applied=0;for(const r of d.prepare('SELECT result_id FROM run_results WHERE applied_at IS NULL ORDER BY stored_at,result_id').all()){this.applyIn(d,String(r.result_id));applied++}
  d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE owner_epoch<>? AND state<>'ended' AND EXISTS(SELECT 1 FROM run_results r WHERE r.assignment_id=run_assignments.assignment_id AND r.kind<>'progress' AND r.applied_at IS NOT NULL)").run(this.now(),this.owner!.epoch)
  d.prepare("UPDATE run_model_charges SET state='unknown' WHERE state='reserved' AND assignment_id IN (SELECT assignment_id FROM run_assignments WHERE owner_epoch<>?)").run(this.owner!.epoch)
  const indeterminate=d.prepare("SELECT a.* FROM run_assignments a WHERE a.owner_epoch<>? AND a.state<>'ended'").all(this.owner!.epoch).map(a=>refIn(d,a))
  // Owning the new kernel lock proves that the previous local consumer no
  // longer owns execution. Retire local residency without claiming a remote
  // effect exited, refunding an unknown wire, or automatically rerunning it.
  for(const ref of indeterminate){
   d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id=? AND state<>'ended'").run(this.now(),ref.assignmentId)
   d.prepare("UPDATE task_runs SET state='interrupted',updated_at=? WHERE run_id=? AND state IN ('running','result_pending')").run(this.now(),ref.runId)
   d.prepare("UPDATE tasks SET status='interrupted',status_reason='reconciliation_required',updated_at=? WHERE id=? AND status='active' AND control_intent='run' AND control_revision=? AND current_contract_revision=?").run(this.now(),ref.taskId,ref.controlRevision,ref.contractRevision)
  }
  // Active TaskFlows whose tasks were just marked reconciliation_required are
  // requeued as part of the same recovery transaction.
  TaskFlowStore.inTransaction(d).recoverFlows()
  return {applied,indeterminate}
 })}
 reserveWireIn(d:Sql,ref:RunRef,wireAttemptId:string,reservedTokens:number){
  this.assertCurrentIn(d,ref);if(!Number.isSafeInteger(reservedTokens)||reservedTokens<1)throw Error('invalid_runtime_budget')
  const old=d.prepare('SELECT * FROM run_model_charges WHERE wire_attempt_id=?').get(wireAttemptId)
  if(old){if(old.assignment_id!==ref.assignmentId||old.fence!==ref.fence||old.reserved_tokens!==reservedTokens)throw Error('runtime_wire_conflict');return}
  const wire=d.prepare('SELECT * FROM rsi_wire_attempts WHERE attempt_id=?').get(wireAttemptId)
  if(!wire||wire.state!=='admitted')throw Error('runtime_wire_not_admitted')
  const selection=d.prepare('SELECT * FROM rsi_context_selections WHERE selection_id=?').get(wire.selection_id!)
  const run=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(ref.runId)!
  const resolvedRunPolicy=resolveRunPolicyIn(d,run)
  const route=String(resolvedRunPolicy.modelRef??run.model_ref??'')
  if(!route)throw Error('runtime_wire_scope_denied')
  const parts:unknown[]=route.startsWith('[')?JSON.parse(route) as unknown[]:[route.slice(0,route.indexOf('/')),route.slice(route.indexOf('/')+1)]
  if(!selection||selection.session_id!==ref.executionSessionId||selection.task_id!==ref.taskId||selection.task_revision!==ref.contractRevision||selection.control_revision!==ref.controlRevision||selection.recovery_generation!==ref.generation||wire.provider!==parts[0]||wire.model!==parts[1]||reservedTokens<Number(wire.estimated_tokens)+Number(wire.output_reservation??0))throw Error('runtime_wire_scope_denied')
  d.prepare("INSERT INTO run_model_charges VALUES(?,?,?,?,?,'reserved',NULL,NULL,?)").run(wireAttemptId,ref.assignmentId,ref.runId,ref.fence,reservedTokens,this.now())
 }
 reserveWire(ref:RunRef,id:string,tokens:number){this.db.writeTx(d=>this.reserveWireIn(d,ref,id,tokens))}
 settleWire(id:string,q:{state:'known'|'unknown';usage?:object;sessionSeq?:number}){this.db.writeTx(d=>{const row=d.prepare('SELECT * FROM run_model_charges WHERE wire_attempt_id=?').get(id);if(!row)throw Error('runtime_wire_not_found');if(row.state==='known'&&q.state==='unknown')return;const usage=q.usage?JSON.stringify(q.usage):row.usage_json??null;if(row.state==='known'&&q.usage&&row.usage_json!==usage)throw Error('runtime_usage_conflict');if(row.usage_session_seq!==null&&q.sessionSeq!==undefined&&row.usage_session_seq!==q.sessionSeq)throw Error('runtime_usage_conflict');d.prepare('UPDATE run_model_charges SET state=?,usage_json=?,usage_session_seq=? WHERE wire_attempt_id=?').run(q.state,usage,q.sessionSeq??row.usage_session_seq??null,id)})}
 budget(ref:RunRef){return this.db.readTx(d=>{const r=d.prepare('SELECT call_limit,token_limit FROM task_runs WHERE task_id=? ORDER BY created_at,rowid LIMIT 1').get(ref.taskId);if(!r)throw Error('runtime_run_not_found');const c=d.prepare("SELECT count(*) AS calls,coalesce(sum(c.reserved_tokens),0) AS tokens,coalesce(sum(c.state='unknown'),0) AS unknown FROM run_model_charges c JOIN task_runs r ON r.run_id=c.run_id WHERE r.task_id=?").get(ref.taskId)!;return {calls:Number(c.calls),reservedTokens:Number(c.tokens),unknown:Number(c.unknown),callLimit:Number(r.call_limit),tokenLimit:Number(r.token_limit)}})}
 private questionsIn(d:Sql,sessionId:string,taskId:string|undefined,stopped:ReadonlySet<string>):RuntimeQuestion[]{
  // This is a read projection. Keep the legacy question and its stop proof intact.
  return d.prepare(`SELECT q.*,w.group_id FROM run_questions q JOIN tasks t ON t.id=q.task_id
   LEFT JOIN run_wait_members w ON w.wait_id=q.wait_id WHERE ${assistantObjectScopeSql('task','t.id')}
   AND (? IS NULL OR q.task_id=?) ORDER BY q.rowid DESC LIMIT 50`).all(sessionId,taskId??null,taskId??null)
   .map(q=>({questionId:String(q.question_id),taskId:String(q.task_id),runId:String(q.run_id),version:Number(q.version),
    contractRevision:Number(q.contract_revision),controlRevision:Number(q.control_revision),generation:Number(q.generation),
    prompt:String(q.prompt),options:JSON.parse(String(q.options_json)) as string[],
    state:q.state==='pending'&&stopped.has(String(q.group_id))?'superseded':q.state as RuntimeQuestion['state'],
    answer:typeof q.answer==='string'?q.answer:null}))
 }
 questions(sessionId:string,taskId?:string):RuntimeQuestion[]{
  return this.db.readTx(d=>{
   ownerSessionIn(d,sessionId)
   return this.questionsIn(d,sessionId,taskId,stoppedLocalWaitsIn(d,taskId))
  })
 }
 answer(q:OwnerAnswer){
  return this.db.writeTx(d=>answerRuntimeQuestionIn(d,q,this.now()))
 }
 previewChildWait(q:ChildWaitSelection){
  return this.db.readTx(d=>previewChildIn(d,q,this.now()))
 }
 answerWaitingForChild(q:ChildWaitRequest){
  runtimeText(q.requestKey,250)
  return this.db.writeTx(d=>answerRuntimeQuestionIn(d,q,this.now(),{child:q}))
 }
 childReconfirmation(sessionId:string,taskId:string){
  return this.db.readTx(d=>{ownerSessionIn(d,sessionId);return childConfirmationIn(d,sessionId,taskId)})
 }
 reconfirmChildWait(q:ChildConfirmation&{requestKey:string}){
  runtimeText(q.requestKey,250)
  const hash=runtimeHash(JSON.stringify(q)),kind='reconfirm_child'
  return this.db.writeTx(d=>{
   ownerSessionIn(d,q.sessionId)
   const prior=receiptIn<{successorRunId:string}>(d,q.requestKey,kind,hash)
   if(prior)return {successorRunId:prior.successorRunId,duplicate:true}
   const proof=childConfirmationIn(d,q.sessionId,q.taskId)
   if(!proof||Object.entries(proof).some(([key,value])=>q[key as keyof ChildConfirmation]!==value))throw Error('runtime_child_wait_stale')
   const evidence=bindChildIn(d,proof),now=this.now()
   const wait=d.prepare("UPDATE run_wait_members SET state='satisfied',satisfied_at=? WHERE wait_id=? AND state='open' RETURNING group_id").get(now,q.waitId)
   if(!wait)throw Error('runtime_child_wait_stale')
   d.prepare('INSERT INTO run_wait_receipts VALUES(?,?,?,?,?,?,?)').run('owner:reconfirm_child',q.requestKey,q.waitId,q.requiredContractRevision,hash,evidence,now)
   const successorRunId=satisfyGroupIn(d,String(wait.group_id),now,enqueueRunIn)
   if(!successorRunId)throw Error('runtime_child_wait_stale')
   saveReceipt(d,q.requestKey,kind,hash,{successorRunId,proof},now)
   return {successorRunId,duplicate:false}
  })
 }
 observeWait(q:{source:string;eventId:string;waitId:string;targetVersion:number;evidenceRef:string;outcome?:'satisfied'|'failed'}){assertRuntimeOwner(this.owner);return this.db.writeTx(d=>{
  runtimeText(q.evidenceRef,512);const hash=runtimeHash(JSON.stringify(q)),old=d.prepare('SELECT * FROM run_wait_receipts WHERE source=? AND event_id=?').get(q.source,q.eventId)
  if(old){if(old.payload_hash!==hash)throw Error('runtime_wait_event_conflict');const member=d.prepare('SELECT group_id FROM run_wait_members WHERE wait_id=?').get(q.waitId);return {successorRunId:member?satisfyGroupIn(d,String(member.group_id),this.now(),enqueueRunIn):null,duplicate:true}}
  const w=d.prepare('SELECT * FROM run_wait_members WHERE wait_id=?').get(q.waitId);if(!w||w.target_version!==q.targetVersion)throw Error('stale_runtime_wait')
  if(w.kind==='approval')throw Error('runtime_owner_approval_required')
   if(w.kind==='user_input')throw Error('runtime_owner_answer_required')
  if(w.kind==='resource')throw Error('runtime_resource_checker_unavailable')
  let state=q.outcome??'satisfied'
  if(w.kind==='external_operation'){
   const resolved=resolveExternalWaitOutcomeIn(d,String(w.target_ref),q.targetVersion)
   if(!resolved||!resolved.settled)throw Error('runtime_wait_evidence_required')
   // MCP jobs: any terminal state resumes the Worker with its outcome summary
   // (retry / diagnosis is a cognitive decision, not a runtime failure).
   state=String(w.target_ref).startsWith(MCP_JOB_REF_PREFIX)||resolved.outcome==='succeeded'?'satisfied':'failed'
  }
  let evidence=q.evidenceRef
  if(w.kind==='dependency'&&q.waitId.startsWith('child-result:')){
   if(state!=='satisfied')throw Error('runtime_wait_evidence_required')
   evidence=childEvidenceIn(d,w)
  }else if(w.kind==='dependency'&&!d.prepare("SELECT 1 FROM task_acceptances WHERE task_id=? AND task_revision=? AND decision='accepted' ORDER BY decided_at DESC LIMIT 1").get(w.target_ref!,w.target_version!)&&!d.prepare("SELECT 1 FROM tasks WHERE id=? AND current_contract_revision=? AND status='completed' AND status_reason='accepted' LIMIT 1").get(w.target_ref!,w.target_version!))throw Error('runtime_wait_evidence_required')
  if(w.kind==='time'&&this.now()<Number(w.target_ref))throw Error('runtime_wait_not_due')
  d.prepare('INSERT INTO run_wait_receipts VALUES(?,?,?,?,?,?,?)').run(q.source,q.eventId,q.waitId,q.targetVersion,hash,evidence,this.now())
  d.prepare("UPDATE run_wait_members SET state=?,satisfied_at=? WHERE wait_id=? AND state='open'").run(state,this.now(),q.waitId)
  return {successorRunId:satisfyGroupIn(d,String(w.group_id),this.now(),enqueueRunIn),duplicate:false}
 })}
 // Run only under the owning runtime lock. No user answer, second model
 // call, device request, identity transition or task acceptance is generated.
 private reconcileDiscovery(waitId:string){
  const verify=(d:Sql)=>{try{return reviewedDiscoveryIn(d,waitId,this.now())}catch{return}}
  if(!this.db.readTx(verify))return false
  assertRuntimeOwner(this.owner)
  const epoch=this.owner!.epoch
  return this.db.writeTx(d=>{
   const pin=verify(d)
   if(!pin)return false
   const now=this.now(),task=pin.taskId,evidence='native-discovery:'+pin.receipt
   d.prepare("UPDATE run_questions SET state='superseded' WHERE question_id=? AND state='pending'").run(pin.questionId)
   d.prepare("UPDATE run_wait_members SET state='satisfied',satisfied_at=? WHERE wait_id=? AND state='open'").run(now,waitId)
   d.prepare("INSERT INTO run_wait_receipts VALUES('ledger:discovery_admission',?,?,1,?,?,?)").run(pin.proof,waitId,pin.proof,evidence,now)
   // The original assignment already owns its immutable waiting report.
   // Its only successor is an atomic, local, non-model receipt projection;
   // never enqueue a dispatchable Run or register a native agent session.
   const runId=satisfyGroupIn(d,pin.groupId,now,(_tx,q)=>{
    const id=randomUUID()
    d.prepare(`INSERT INTO task_runs SELECT ?,task_id,contract_revision,contract_hash,control_revision,generation,
      'wait_group',?,?,'discovery_receipt','readonly_worker','result_pending',NULL,policy_revision,
      input_watermark,call_limit,token_limit,?,? FROM task_runs WHERE run_id=? AND task_id=?`)
      .run(id,q.causeRef,q.causeVersion,now,now,pin.origin,task)
    return id
   })
   if(!runId)throw Error('discovery_wait_not_current')
   const assignment=randomUUID(),result=randomUUID(),report=JSON.stringify({kind:'ready',
    summary:'已核对 1 个目标，确认纳管 1 台。',evidenceRefs:[evidence,'admission-receipt:'+pin.proof]})
   d.prepare("INSERT INTO run_assignments VALUES(?,?,?,?,?,1,'ended',?,?)").run(assignment,runId,task,epoch,'host:discovery:'+runId,now,now)
   d.prepare(`INSERT INTO run_results SELECT ?,?,?,'ready',?,?,input_watermark,?,NULL,NULL FROM task_runs WHERE run_id=?`)
    .run(result,assignment,'host:discovery:'+pin.proof,report,runtimeHash(report),now,runId)
   const resultState=this.applyIn(d,result).state,source=currentTask(d,task)
   if(resultState!=='completed'||source.status!=='completed'||source.status_reason!=='accepted')throw Error('discovery_wait_not_current')
   return String(source.session_id)
  })
 }
 advanceWaits(onReceipt?:(sourceSessionId:string)=>void){
  assertRuntimeOwner(this.owner)
  const waits=this.db.readTx(d=>{
   const sql="SELECT w.rowid AS scan_rowid,w.*,q.prompt FROM run_wait_members w JOIN run_wait_groups g ON g.group_id=w.group_id LEFT JOIN run_questions q ON q.wait_id=w.wait_id WHERE w.state='open' AND g.closed_at IS NULL AND w.rowid>? ORDER BY w.rowid LIMIT 50"
   let rows=d.prepare(sql).all(this.waitScanAfter)
   if(!rows.length&&this.waitScanAfter)rows=d.prepare(sql).all(0)
   return rows
  })
  // An in-memory cursor needs no write/notification, so waiting user questions
  // neither starve later sources nor turn the post-commit pump into a busy loop.
  this.waitScanAfter=Number(waits.at(-1)?.scan_rowid??0)
  let advanced=0
  for(const w of waits){
   if(w.deadline_at!==null&&Number(w.deadline_at)<=this.now()){
    const expiredSession=this.db.writeTx(d=>{
     d.prepare("UPDATE run_wait_members SET state='expired',satisfied_at=? WHERE wait_id=? AND state='open'").run(this.now(),w.wait_id!)
     const g=d.prepare('SELECT origin_run_id FROM run_wait_groups WHERE group_id=?').get(String(w.group_id))
     satisfyGroupIn(d,String(w.group_id),this.now(),enqueueRunIn)
     const run=g?d.prepare('SELECT task_id FROM task_runs WHERE run_id=?').get(String(g.origin_run_id)):undefined
     const task=run?d.prepare('SELECT session_id FROM tasks WHERE id=?').get(String(run.task_id)):undefined
     return task?String(task.session_id):undefined
    })
    advanced++
    if(expiredSession)onReceipt?.(expiredSession)
    continue
   }
   if(w.kind==='user_input'&&w.prompt===discoveryReviewNotice){
    const source=this.reconcileDiscovery(String(w.wait_id))
    // Project after COMMIT only, never from inside the receipt transaction.
    if(source){advanced++;onReceipt?.(source)}
   }
   if(w.kind==='user_input'||w.kind==='resource'||w.kind==='approval')continue
   try{
    const observed=this.observeWait({source:'runtime:'+w.kind,eventId:String(w.wait_id)+':'+w.target_version,waitId:String(w.wait_id),targetVersion:Number(w.target_version),evidenceRef:String(w.target_ref)})
    advanced++
    if(observed.successorRunId===null){
     const failedSession=this.db.readTx(d=>{
      const g=d.prepare('SELECT origin_run_id,closed_at FROM run_wait_groups WHERE group_id=(SELECT group_id FROM run_wait_members WHERE wait_id=?)').get(String(w.wait_id))
      if(!g||g.closed_at===null)return undefined
      const run=d.prepare('SELECT task_id FROM task_runs WHERE run_id=?').get(String(g.origin_run_id))
      const task=run?d.prepare('SELECT session_id FROM tasks WHERE id=?').get(String(run.task_id)):undefined
      return task?String(task.session_id):undefined
     })
     if(failedSession)onReceipt?.(failedSession)
    }
   }
   catch(e){if(!(e instanceof Error)||!['runtime_wait_evidence_required','runtime_wait_not_due'].includes(e.message))throw e}
  }
  return {advanced}
 }
 addDependency(q:{sessionId:string;taskId:string;dependsOnTaskId:string;requiredContractRevision:number;requestKey:string;expectedRevision:number;expectedControlRevision:number}){return this.db.writeTx(d=>{
  ownerSessionIn(d,q.sessionId);for(const id of [q.taskId,q.dependsOnTaskId])assertTaskAssistantIn(d,q.sessionId,id)
  const hash=runtimeHash(JSON.stringify(q)),prior=receiptIn<{taskId:string;dependsOnTaskId:string}>(d,q.requestKey,'dependency',hash)
  if(prior)return {...prior,duplicate:true}
  const task=currentTask(d,q.taskId),dependency=currentTask(d,q.dependsOnTaskId)
  if(task.revision!==q.expectedRevision||task.control_revision!==q.expectedControlRevision||task.status!=='active'||task.control_intent!=='run'||dependency.current_contract_revision!==q.requiredContractRevision||d.prepare("SELECT 1 FROM run_assignments WHERE task_id=? AND state<>'ended'").get(q.taskId))throw Error('runtime_dependency_not_admissible')
  if(q.taskId===q.dependsOnTaskId||d.prepare('WITH RECURSIVE ancestors(id) AS (SELECT depends_on_task_id FROM run_dependencies WHERE task_id=? UNION SELECT dep.depends_on_task_id FROM run_dependencies dep JOIN ancestors a ON dep.task_id=a.id) SELECT 1 FROM ancestors WHERE id=?').get(q.dependsOnTaskId,q.taskId))throw Error('runtime_dependency_cycle')
  d.prepare('INSERT INTO run_dependencies VALUES(?,?,?,NULL)').run(q.taskId,q.dependsOnTaskId,q.requiredContractRevision)
  const result={taskId:q.taskId,dependsOnTaskId:q.dependsOnTaskId};saveReceipt(d,q.requestKey,'dependency',hash,result,this.now());return {...result,duplicate:false}
 })}
 private reviewableIn(d:Sql,q:OwnerReportRef){
   const t=currentTask(d,q.taskId),s=runtimeState(d),r=d.prepare('SELECT z.*,a.run_id,r.contract_revision,r.contract_hash,r.control_revision,r.generation FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id JOIN task_runs r ON r.run_id=a.run_id WHERE z.result_id=? AND r.task_id=?').get(q.reportId,q.taskId)
   const statusOk=(t.status==='waiting_user'&&t.status_reason==='acceptance_required')||(t.status==='completed'&&t.status_reason==='accepted')
   if(!d.prepare('SELECT 1 FROM assistant_task_owners WHERE task_id=? AND assistant_id=?').get(t.id!,assertAssistantDisplayIn(d,q.sessionId).assistantId)||t.revision!==q.expectedRevision||t.control_revision!==q.expectedControlRevision||t.control_intent!=='run'||!statusOk||!r||r.applied_at===null||r.stale_reason!==null||r.contract_revision!==t.current_contract_revision||r.control_revision!==t.control_revision||r.generation!==s.recovery_generation||s.recovery_quarantine!==0||(JSON.parse(String(r.body_json)) as WorkerReport).kind!=='ready')throw Error('runtime_acceptance_not_admissible')
   // Recheck the exact bytes and the frozen contract at owner sign-off, not
   // just when the Worker finished: revision numbers alone do not prove either.
   const contract=d.prepare('SELECT content_digest,contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,r.contract_revision!)
   if(!contract||contract.content_digest!==r.contract_hash||runtimeHash(String(contract.contract_json))!==r.contract_hash)throw Error('runtime_contract_changed')
   if(runtimeHash(String(r.body_json))!==r.body_hash)throw Error('runtime_report_changed')
   if(d.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state IN ('prepared','dispatched','unknown')").get(q.taskId)||d.prepare('SELECT 1 FROM ops_waits w JOIN ops_operations o ON o.operation_id=w.operation_id WHERE o.task_id=? AND w.closed_at IS NULL').get(q.taskId))throw Error('runtime_operation_unsettled')
   if(d.prepare('SELECT 1 FROM action_reservations r JOIN action_plans p ON p.plan_id=r.plan_id WHERE p.task_id=? AND NOT EXISTS(SELECT 1 FROM action_reservation_releases x WHERE x.reservation_id=r.reservation_id)').get(q.taskId))throw Error('runtime_action_reservation_unsettled')
   if(d.prepare("SELECT 1 FROM action_plans p JOIN action_plan_steps z ON z.plan_id=p.plan_id AND z.version=p.head_revision LEFT JOIN action_operation_links l ON l.step_execution_id=z.step_execution_id LEFT JOIN ops_operations o ON o.operation_id=l.operation_id WHERE p.task_id=? AND (o.operation_id IS NULL OR o.effect_state<>'completed') AND NOT EXISTS(SELECT 1 FROM action_reservations a JOIN action_reservation_releases r ON r.reservation_id=a.reservation_id WHERE a.plan_id=p.plan_id AND json_extract(r.body_json,'$.kind')='owner_handoff')").get(q.taskId))throw Error('runtime_action_plan_unsettled')
   if(d.prepare("SELECT 1 FROM task_runs WHERE task_id=? AND state IN ('queued','running','result_pending','waiting') LIMIT 1").get(q.taskId)||d.prepare("SELECT 1 FROM run_questions WHERE task_id=? AND state='pending'").get(q.taskId)||d.prepare('SELECT 1 FROM run_wait_groups g JOIN task_runs z ON z.run_id=g.origin_run_id WHERE z.task_id=? AND g.closed_at IS NULL').get(q.taskId))throw Error('runtime_wait_unsettled')
   if(d.prepare("SELECT 1 FROM assistant_input_ownership WHERE task_id=? AND mode='own' AND state NOT IN ('handled','released','handback')").get(q.taskId))throw Error('runtime_inputs_unhandled')
   // run_results is append-only under the single writer. Use insertion order,
   // never wall time or random UUID order, to distinguish same-contract reports.
   const latest=d.prepare("SELECT z.result_id FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL ORDER BY z.rowid DESC LIMIT 1").get(q.taskId)
   if(latest?.result_id!==q.reportId)throw Error('runtime_report_superseded')
   if(d.prepare("SELECT 1 FROM run_dependencies dep WHERE dep.task_id=? AND NOT EXISTS(SELECT 1 FROM task_acceptances a WHERE a.task_id=dep.depends_on_task_id AND a.task_revision=dep.required_contract_revision AND a.decision='accepted')").get(q.taskId))throw Error('runtime_dependency_unsatisfied')
   return {t,r}
 }
 accept(q:OwnerReportRef){
  const hash=runtimeHash(JSON.stringify(q));return this.db.writeTx(d=>{
   ownerSessionIn(d,q.sessionId);const old=receiptIn<{taskId:string;reportId:string;state:'completed'}>(d,q.requestKey,'accept',hash);if(old)return {...old,duplicate:true}
   const {t,r}=this.reviewableIn(d,q)
   d.prepare("INSERT INTO task_acceptances VALUES(?,?,?,?,'accepted',?,?)").run(randomUUID(),q.taskId,t.current_contract_revision!,r.body_hash!,'runtime report '+q.reportId,this.now())
   d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(this.now(),q.taskId)
   projectRunIn(d,q.taskId,'已验收该任务报告。',this.now())
   const result={taskId:q.taskId,reportId:q.reportId,state:'completed' as const};saveReceipt(d,q.requestKey,'accept',hash,result,this.now());return {...result,duplicate:false}
  })
 }
 rejectReport(q:ReworkRequest){
  runtimeText(q.requestKey,250);runtimeText(q.reason,2048)
  const hash=runtimeHash(JSON.stringify(q))
  return this.db.writeTx(d=>{
   const owner=assertAssistantDisplayIn(d,q.sessionId),state=runtimeState(d)
   if(owner.revision!==q.expectedBindingRevision)throw Error('assistant_scope_denied')
   assertTaskAssistantIn(d,q.sessionId,q.taskId)
   if(state.recovery_quarantine!==0||state.recovery_generation!==q.expectedGeneration)throw Error('stale_recovery_generation')
   const old=receiptIn<{taskId:string;reportId:string;successorRunId:string;state:'rework_queued'}>(d,q.requestKey,rejectionKind,hash)
   const prior=d.prepare('SELECT * FROM action_owner_receipts WHERE request_key=?').get(q.requestKey)
   if(old||prior){
    if(!old||prior?.kind!==rejectionKind||prior.params_digest!==hash)throw Error('request_key_conflict')
    const verified=JSON.parse(String(prior.result_json))
    if(verified.assistantId!==owner.assistantId||verified.successorRunId!==old.successorRunId||verified.reportId!==q.reportId||verified.taskId!==q.taskId)throw Error('request_key_conflict')
    return {taskId:q.taskId,reportId:q.reportId,successorRunId:old.successorRunId,state:'rework_queued' as const,duplicate:true}
   }
   const {t,r}=this.reviewableIn(d,q)
   if(r.body_hash!==q.expectedReportSha256)throw Error('runtime_report_changed')
   if(t.status_reason!=='acceptance_required'||d.prepare("SELECT 1 FROM task_acceptances WHERE task_id=? AND task_revision=? AND decision='accepted'").get(q.taskId,t.current_contract_revision!))throw Error('runtime_acceptance_not_admissible')
   const now=this.now(),decisionId=randomUUID()
   // One owner command, one follow-up under the same frozen contract, never
   // a new WorkMandate, delivery or authority to carry out a proposed action.
   const successorRunId=enqueueRunIn(d,{taskId:q.taskId,causeKind:'owner_rework',causeRef:q.requestKey,causeVersion:1,stage:'rework',inputIds:[]},now)
   const result={taskId:q.taskId,reportId:q.reportId,successorRunId,state:'rework_queued' as const}
   const receipt={...result,decisionId,reason:q.reason,assistantId:owner.assistantId,sessionId:q.sessionId,bindingRevision:owner.revision,
    runId:r.run_id,reportSha256:r.body_hash,contractRevision:r.contract_revision,contractHash:r.contract_hash,controlRevision:r.control_revision,generation:r.generation}
   d.prepare("INSERT INTO task_acceptances VALUES(?,?,?,?,'rejected',?,?)").run(decisionId,q.taskId,t.current_contract_revision!,r.body_hash!,q.reason,now)
   // The immutable evidence is here; run_owner_actions also reserves the
   // request key against a conflicting replay through another runtime command.
   d.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run(q.requestKey,rejectionKind,hash,JSON.stringify(receipt),now)
   saveReceipt(d,q.requestKey,rejectionKind,hash,result,now)
   d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,q.taskId)
   projectRunIn(d,q.taskId,'已驳回报告并安排返工：'+q.reason,now)
   return {...result,duplicate:false}
  })
 }
 snapshot(sessionId:string,taskId:string,limit=20):RuntimeTaskView {
  page(limit)
  return this.db.readTx(d=>{ownerSessionIn(d,sessionId);const t=currentTask(d,taskId);assertTaskAssistantIn(d,sessionId,taskId)
   const stopped=stoppedLocalWaitsIn(d,taskId),questions=this.questionsIn(d,sessionId,taskId,stopped)
   const runs=d.prepare('SELECT r.*,(SELECT assignment_id FROM run_assignments a WHERE a.run_id=r.run_id ORDER BY fence DESC LIMIT 1) AS assignment_id FROM task_runs r WHERE task_id=? ORDER BY created_at DESC,r.rowid DESC LIMIT ?').all(taskId,limit).map(r=>{const a=r.assignment_id?d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(r.assignment_id):undefined;return {runId:String(r.run_id),state:String(r.state),stage:String(r.stage),createdAt:Number(r.created_at),updatedAt:Number(r.updated_at),assignmentId:a?String(a.assignment_id):null,executionSessionId:a?String(a.execution_session_id):null,fence:a?Number(a.fence):null}})
   const reports=d.prepare('SELECT z.*,a.run_id FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? ORDER BY z.rowid DESC LIMIT ?').all(taskId,limit).map(z=>{const b=JSON.parse(String(z.body_json)) as WorkerReport;return {reportId:String(z.result_id),sha256:String(z.body_hash),runId:String(z.run_id),kind:b.kind,summary:b.summary,storedAt:Number(z.stored_at),appliedAt:z.applied_at===null?null:Number(z.applied_at),staleReason:typeof z.stale_reason==='string'?z.stale_reason:null}})
   const waits=d.prepare('SELECT w.*,g.closed_at FROM run_wait_members w JOIN run_wait_groups g ON g.group_id=w.group_id JOIN task_runs r ON r.run_id=g.origin_run_id WHERE r.task_id=? ORDER BY w.rowid DESC LIMIT ?').all(taskId,limit).map(w=>({waitId:String(w.wait_id),groupId:String(w.group_id),kind:String(w.kind),targetRef:String(w.target_ref),targetVersion:Number(w.target_version),state:(w.closed_at!==null||stopped.has(String(w.group_id)))&&w.state==='open'?'closed':String(w.state),deadlineAt:w.deadline_at===null?null:Number(w.deadline_at)}))
   const b=d.prepare("SELECT count(*) AS calls,coalesce(sum(c.reserved_tokens),0) AS tokens,coalesce(sum(c.state='unknown'),0) AS unknown FROM run_model_charges c JOIN task_runs r ON r.run_id=c.run_id WHERE r.task_id=?").get(taskId)!
   const inputs:RuntimeInputView[]=d.prepare('SELECT o.*,i.fragment_content,i.fragment_material_ids_json,tr.payload_json FROM assistant_input_ownership o JOIN assistant_inputs i ON i.input_id=o.input_id JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id WHERE o.task_id=? ORDER BY o.updated_at DESC,o.input_id LIMIT 16').all(taskId).map(i=>({inputId:String(i.input_id),mode:i.mode as 'own'|'context',state:i.state as RuntimeInputView['state'],ownershipRevision:Number(i.revision),content:String((inputPayload(i) as {content?:string}).content??'').slice(0,1200)}))
   const known=new Set(inputs.map(i=>i.inputId))
   const backgrounds=d.prepare(`SELECT i.input_id,s.snapshot_json,coalesce((SELECT delivery.state FROM source_deliveries delivery WHERE delivery.input_id=i.input_id AND delivery.task_id=r.task_id AND delivery.input_mode='context' ORDER BY delivery.rowid DESC LIMIT 1),'inactive') AS source_state,
    (SELECT delivery.state FROM run_deliveries delivery JOIN run_assignments a ON a.assignment_id=delivery.assignment_id WHERE a.run_id=r.run_id ORDER BY delivery.rowid DESC LIMIT 1) AS native_state
    FROM run_inputs i JOIN task_runs r ON r.run_id=i.run_id JOIN run_input_snapshots s ON s.run_id=i.run_id AND s.input_id=i.input_id WHERE r.task_id=? AND i.input_mode='context' ORDER BY r.created_at DESC,i.ordinal LIMIT 16`).all(taskId)
   for(const row of backgrounds){if(known.has(String(row.input_id))||inputs.length>=16)continue;const input=JSON.parse(String(row.snapshot_json)) as WorkerFrozenInput;inputs.push({inputId:input.inputId,mode:'context',state:row.source_state==='acknowledged'?'handled':row.source_state==='inactive'?'released':row.native_state==='included'?'included':row.source_state==='delivered'?'delivered':'assigned',ownershipRevision:0,content:input.content.slice(0,1200)});known.add(input.inputId)}
   const observation=taskObservationIn(d,sessionId,t)
   return {...observation?{observation}:{},task:{taskId,title:String(t.title),status:String(t.status),controlIntent:String(t.control_intent),revision:Number(t.revision),controlRevision:Number(t.control_revision)},runs,questions:questions.slice(0,limit),reports,waits,inputs,budget:{calls:Number(b.calls),reservedTokens:Number(b.tokens),unknown:Number(b.unknown)}}
  })
 }
}
