import {onceResultIn} from './dock-discovery.ts'
import {discoveryPreviewIn,discoveryPreviewByDigestIn} from '@cluskit/plugin-ops-store'
import {providerReviewPin,providerReviewSchema,providerStateIn,publishProvider} from './benchmark-provider-review.ts'
import {loadBenchmarkDraft} from './benchmark-draft.ts'
import {benchmarkWorkProof,makeBenchmarkWork,benchmarkTaskIn,initialBenchmarkFacts,benchmarkReceiptFacts,actionFacts} from './benchmark-cards.ts'
import {deliveryActionSpec,readDeliveryCard} from './delivery-cards.ts'
import {createHash} from 'node:crypto'
import {TaskControl,DISCOVERY_MAX_TARGETS,domainToTaskKind,enqueueRunIn,foldNodeset,planRolloutWaves,projectRunIn,stampAssistantObjectIn,riskTier,assertTaskAssistantIn,assertLogicalSourceIn,assertAssistantDisplayIn,type RolloutWavePolicy} from '@cluskit/plugin-ops-store'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-cluster-ledger'
import type {} from '@cluskit/plugin-cluskit-ops'
import type {} from '@cluskit/plugin-rsi-eval'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-ops-store'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'
import {z} from 'zod'
import {fields,id,text} from './contract.ts'
import {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard,templateDiffCard,ledgerFieldDiffCard} from './assistant-intake-cards.ts'
export {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard,templateDiffCard,ledgerFieldDiffCard}
import {normalizeTemplateDiffRequest,normalizeLedgerFieldDiffRequest,buildLedgerFieldDiffRows,applyLedgerFieldPatchIn} from './assistant-intake.ts'
import {configInstanceDef} from '@cluskit/plugin-cluskit-ops'
import {assertAssistant} from './policy.ts'

const baseKinds={
 'cluskit.action.review':{title:'动作预演与批准',brief:'核对整组动作、目标和风险后一次确认；破坏性动作须在同一张卡内勾选确认风险。',verbs:{confirm_action:{global:true,writes:true},confirm_action_final:{global:true,writes:true},reject_action:{global:true,writes:true}}},
 'cluskit.discovery.once':{title:'一次性资产发现确认',brief:'仅通过 SSH 只读发现列出的节点，不修改设备。纳管须另行确认。',verbs:{scan_once:{global:true,writes:true}}},
 'cluskit.discovery.review':{title:'发现设备纳管确认',brief:'确认纳管已核验的候选设备，或暂缓处理。',verbs:{admit_selected:{global:true,writes:true},defer:{global:true,writes:true}}},
 'cluskit.benchmark.preview':{title:'基准测试预演',brief:'核对资源、测项和预演摘要后一次确认；破坏性动作须在同一张卡内勾选确认风险。',verbs:{publish_benchmark_provider:{global:true,writes:true},authorize_benchmark_work:{global:true,writes:true},approve_benchmark_work:{global:true,writes:true},approve_benchmark_work_final:{global:true,writes:true},reject_benchmark_work:{global:true,writes:true},request_revise:{global:true}}},
 'cluskit.pod.delivery_gate':{title:'POD 交付确认',brief:'核对交付依据后签署交付验收；未接入真实上线 MCP 时实际服务状态为未知，不冒充业务上线。',verbs:{accept_only:{global:true,writes:true},activate_in_service:{global:true,writes:true}}},
 'cluskit.delivery.gate':{title:'交付确认',brief:'核对对象和实测依据后签署交付验收；实际服务状态：未知。',verbs:{accept_only:{global:true,writes:true},activate_in_service:{global:true,writes:true}}},
 'cluskit.mcp.tool_review':{title:'MCP 工具审查',brief:'仅可授权已完成语义审核、且定义未变化的只读工具。',verbs:{rehandshake:{global:true,writes:true},save_authorized_tools:{global:true,writes:true}}},
 'cluskit.workspace.publish':{title:'工作区成果发布',brief:'核对待写文件、目标路径及已有文件摘要。',verbs:{confirm_publish:{global:true,writes:true},reject:{global:true,writes:true}}},
 'cluskit.chart.metric_view':{title:'运维查询与图表',brief:'读取已授权事项及原始结果的已知状态，不重新派发任务。',verbs:{refresh_snapshot:{global:true}}},
 'intake.gaps':{title:'立项前缺漏检查',brief:'缺 Cluskit2-MCP/只读授权或未绑模板，先补齐再立项。',verbs:{open_mcp_settings:{global:true},open_template_settings:{global:true},start_seed_flow:{global:true}}},
 'intake.template':{title:'模板选单',brief:'选择已有组合模板，或从标杆节点采集创建模板。',verbs:{choose_template:{global:true},edit_template:{global:true},seed_template:{global:true}}},
 'intake.batch_precheck':{title:'批量目标与 D-17 预检',brief:'逐台勾选剔除被物理锁占用的机器后立项。',verbs:{confirm_selection:{global:true,writes:true}}},
 'intake.seed_confirm':{title:'标杆采集确认',brief:'确认推荐健康节点与采集域/裕度后发起只读采集。',verbs:{confirm_seed:{global:true,writes:true}}},
 'intake.seed_review':{title:'回填草案审校与发布',brief:'异常/空值默认取消勾选；确认后生成基线与组合模板 v1。',verbs:{publish_seed:{global:true,writes:true},save_seed_draft:{global:true,writes:true}}},
 'intake.diff_actions':{title:'配置检查差异与下一步',brief:'只读差异可显式豁免并写审计；可更项先做只读预演与人工外部执行后复核门禁（BMC 固件仅复位 BMC、主机不重启；BIOS/驱动需重启主机；不自动写设备）。',verbs:{waive_diff:{global:true,writes:true},preview_update:{global:true,writes:true},incident_ticket:{global:true,writes:true}}},
 'intake.dual_sync':{title:'历史卡已同步',brief:'长时任务完成：底端追加新结论，历史卡片已锁定。',verbs:{}},
} as const
const extendedKinds={
 'intake.template_diff':{title:'创建 / 更新运维模板确认',brief:'所有字段已通过 Cluskit2-MCP 固定枚举校验；确认发布后才生成新版本并按需绑定目标，不写节点。',verbs:{save_draft:{global:true,writes:true},cancel:{global:true},publish_and_bind:{global:true,writes:true}}},
 'intake.ledger_field_diff':{title:'资产台账字段变更确认',brief:'仅更新本机资源台账并记审计日志，不修改远端设备；若后续实测冲突将标黄提示。',verbs:{confirm_apply:{global:true,writes:true},cancel:{global:true}}},
 'cluskit.task.acceptance':{title:'任务结论验收确认',brief:'核对任务最终结论与实测证据后确认验收或驳回返工。',verbs:{accept_report:{global:true,writes:true},reject_report:{global:true,writes:true}}},
 'cluskit.task.proposal':{title:'跨领域联动任务提案',brief:'仅跨领域联动流程通过提案卡发起多节点 TaskFlow，用户确认后创建。',verbs:{confirm_proposal:{global:true,writes:true},cancel:{global:true}}},
} as const
// Keep the historical enumerable key surface stable while still exposing the two
// V2 intake actions; index.ts enables enumeration before registering native cards.
export const kinds=(()=>{
 const out={...baseKinds} as Record<string,unknown>
 for(const [key,value] of Object.entries(extendedKinds))Object.defineProperty(out,key,{value,enumerable:false,configurable:true})
 return out as typeof baseKinds&typeof extendedKinds
})()
export function enableExtendedKinds(){
 for(const [key,value] of Object.entries(extendedKinds))Object.defineProperty(kinds,key,{value,enumerable:true,configurable:true})
}
export type CardAction=keyof typeof kinds
const ID=z.string().min(1).max(250).regex(/^[^\x00-\x20\x7f]+$/u),SHA=z.string().regex(/^[a-f0-9]{64}$/u)
const Rev=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const admission=z.strictObject({taskId:ID,targetRef:ID,profileId:ID.optional(),version:Rev.optional(),
 bindings:z.array(z.strictObject({stepName:ID,targets:z.array(z.strictObject({objectRef:ID,deviceRefs:z.array(ID).max(128)})).max(512)})).max(128)})
const revision=z.strictObject({taskId:ID,runId:ID,stepEdits:z.array(z.strictObject({stepId:ID,args:z.record(z.string(),z.json()).optional(),
 metrics:z.record(z.string(),z.strictObject({unit:z.string(),min:z.number().optional(),max:z.number().optional()})).optional()})).max(128),
 syncCurrentValues:z.boolean().optional(),originalInstruction:z.string().max(2000).optional()})
type Admission=Parameters<Context['cluskitOps']['previewAdmission']>[0]
type Revision=Parameters<Context['cluskitOps']['revisions']['previewRevision']>[0]
const benchInput=z.union([z.strictObject({admission}),z.strictObject({revision}),z.strictObject({draftId:ID}),z.strictObject({existing:z.strictObject({taskId:ID,runId:ID})})])
export const proof=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('cluskit.action.review'),taskId:ID,reviewId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.discovery.once'),taskId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.discovery.review'),batchId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.benchmark.preview'),input:benchInput,digest:SHA,work:benchmarkWorkProof.optional(),providerReview:providerReviewSchema.optional()}),
 z.strictObject({action:z.literal('cluskit.pod.delivery_gate'),taskId:ID,podRef:ID,revision:Rev,stage:z.enum(['debugging','accepted','review_required','activated'])}),
 z.strictObject({action:z.literal('cluskit.delivery.gate'),taskId:ID,targetRef:ID,scopeKind:z.enum(['node','pod']),revision:Rev,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.mcp.tool_review'),connectionId:ID,revision:Rev,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.workspace.publish'),publicationId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.chart.metric_view'),taskId:ID,operationId:ID.optional()}),
 z.strictObject({action:z.literal('intake.gaps'),gaps:z.array(z.json()).max(20)}),
 z.strictObject({action:z.literal('intake.template'),templates:z.array(z.json()).max(50),objectRef:ID.optional()}),
 z.strictObject({action:z.literal('intake.batch_precheck'),targets:z.array(z.json()).max(100)}),
 z.strictObject({action:z.literal('intake.seed_confirm'),objectRef:ID,requestKey:ID}),
 z.strictObject({action:z.literal('intake.seed_review'),objectRef:ID,observationId:ID}),
 z.strictObject({action:z.literal('intake.diff_actions'),objectRef:ID,digest:SHA}),
 z.strictObject({action:z.literal('intake.dual_sync'),historyCardId:ID,conclusion:z.string().max(4096)}),
 z.strictObject({action:z.literal('intake.template_diff'),name:z.string().min(1).max(240),description:z.string().max(2000).optional(),templateId:ID.optional(),baseVersion:Rev.optional(),objectRef:ID.optional(),
  rows:z.array(z.object({kind:z.enum(['config','perf']),instance:ID,field:z.string().max(120).optional(),label:z.string().max(240),oldValue:z.string().max(1000),newValue:z.string().max(1000),
   impact:z.string().max(120),capability:z.string().max(120).optional(),postaction:z.string().max(60).optional(),domain:z.string().max(60).optional(),group:z.string().max(120).optional(),want:z.json().optional()})).min(1).max(200),
  performanceBaseline:z.record(z.string(),z.json()).optional(),digest:SHA}),
 z.strictObject({action:z.literal('intake.ledger_field_diff'),objectRef:ID,displayName:z.string().max(253),
  rows:z.array(z.strictObject({field:ID,label:z.string().max(120),oldValue:z.string().max(4096),newValue:z.string().max(4096)})).min(1).max(50),reason:z.string().max(500).optional(),digest:SHA}),
 z.strictObject({action:z.literal('cluskit.task.acceptance'),taskId:ID,reportId:ID,summary:z.string().max(256*1024).optional(),digest:SHA}),
 z.strictObject({action:z.literal('cluskit.task.proposal'),proposalId:ID,taskId:ID.optional(),title:z.string().max(512),summary:z.string().max(16*1024).optional(),domains:z.array(z.string().max(64)).max(16).optional(),digest:SHA}),
])
export type Proof=z.infer<typeof proof>
export type CardState='open'|'settled'|'expired'|'unavailable'
export interface CardView {action:CardAction;title:string;brief:string;state:CardState;actions:string[];subject:Record<string,string>;facts:ActionCardFields}

const summary=(b:unknown)=>String(b??'').replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,160)
const checks=(ctx:Context,session:string)=>ctx.cluskitDb.readTx(d=>{
 assertAssistant(d,session)
 const r=d.prepare('SELECT recovery_quarantine,recovery_generation FROM runtime_state WHERE singleton=1').get()!
 return {quarantined:r.recovery_quarantine!==0,generation:Number(r.recovery_generation)}
})
export {checks as cardAuthority}
function deliveryProfile(ctx:Context){
 const ops=typeof ctx.get==='function'?ctx.get('cluskitOps'):(ctx as unknown as {cluskitOps?:Context['cluskitOps']}).cluskitOps
 const profiles=ops?.serving?.options().profiles.filter(p=>p.ready)??[]
 return profiles.length===1?profiles[0]:undefined
}
function prepareServing(ctx:Context,session:string,taskId:string,targetRef:string,scopeKind:'node'|'pod',receipt:{deliveryId:string;revision:number},generation:number,requestKey:string,profileId:string){
 const binding=ctx.cluskitDb.readTx(tx=>assertAssistantDisplayIn(tx,session))
 ctx.cluskitOps.serving.prepare({sessionId:session,benchmarkTaskId:taskId,targetRef,scopeKind,deliveryId:receipt.deliveryId,deliveryRevision:receipt.revision,expectedGeneration:generation,expectedBindingRevision:binding.revision,profileId,requestKey:'serving:'+requestKey})
}
function scopeTask(ctx:Context,session:string,taskId:string){
 return ctx.cluskitDb.readTx(d=>{
  assertAssistant(d,session)
  try{return assertTaskAssistantIn(d,session,taskId)}catch{throw Error('card_scope_denied')}
 })
}
function discovery(ctx:Context,id:string,generation:number){
 const lease=ctx.cluskitDb.readTx(d=>d.prepare('SELECT generation,settled_at,outcome_unknown,remote_scan_id FROM discovery_scan_leases WHERE lease_id=?').get(id))
 if(!lease||lease.generation!==generation||typeof lease.settled_at!=='number'||lease.outcome_unknown!==0||!lease.remote_scan_id)throw Error('card_discovery_receipt_required')
 const batch=ctx.cluskitLedger.identity.previewBatch(id)
 const hardware=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT candidate_id,(SELECT a.display_name FROM asset_topology_relations r JOIN ops_assets a ON a.object_ref=r.parent_ref WHERE r.child_ref=c.admitted_asset_ref AND r.relation_category='location' ORDER BY r.relation_id LIMIT 1) location,
  (SELECT CASE WHEN COUNT(DISTINCT json_extract(sample.value,'$.address'))=1 THEN MIN(json_extract(sample.value,'$.address')) END
   FROM json_each(c.payload_json,'$.samples') sample WHERE json_extract(sample.value,'$.channel')='inband_ssh') address,
  json_extract(payload_json,'$.observedSerial[0]') serial,
  json_extract(payload_json,'$.observedUuid[0]') uuid,
  json_extract(payload_json,'$.observedMac[0]') mac
  FROM discovery_candidates c WHERE batch_id=? ORDER BY candidate_id LIMIT 250`).all(id))
 return {...batch,hardware:new Map(hardware.map(r=>[r.candidate_id,r]))}
}
function pod(ctx:Context,taskId:string,podRef:string){
 return ctx.cluskitDb.readTx(d=>{
  const bound=d.prepare("SELECT 1 FROM benchmark_runs WHERE task_id=? AND target_ref=?").get(taskId,podRef)
  const asset=d.prepare("SELECT object_ref,display_name,lifecycle_state FROM ops_assets WHERE object_ref=? AND kind='pod'").get(podRef)
  if(!bound||!asset)throw Error('card_scope_denied')
  const delivery=d.prepare('SELECT stage,revision,nhc_evidence_id FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(podRef,taskId)
  return {asset,stage:(delivery?.stage??'debugging') as Extract<Proof,{action:'cluskit.pod.delivery_gate'}>['stage'],
   revision:Number(delivery?.revision??0),nhcEvidence:delivery?.nhc_evidence_id===null||delivery?.nhc_evidence_id===undefined?'尚未完成独立复检':'已有独立复检记录'}
 })
}
function publication(ctx:Context,session:string,pid:string){
 const p=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT p.*,b.session_id,b.generation,b.preview_digest,b.diff_json
 FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id WHERE p.id=?`).get(pid))
 if(!p)throw Error('card_publication_unavailable')
 scopeTask(ctx,session,String(p.task_id))
 ctx.cluskitDb.readTx(d=>assertLogicalSourceIn(d,String(p.session_id)))
 return {...p,generation:Number(p.generation),id:String(p.id),taskId:String(p.task_id),digest:SHA.parse(p.preview_digest),old:p.expected_old_sha256 as string|null,
    status:String(p.status),expiry:Number(p.expires_at),relative:String(p.target_rel_path),sha:String(p.target_sha256),
    diff:z.json().parse(JSON.parse(String(p.diff_json)))}
}
function catalog(ctx:Context,cid:string){
 return ctx.cluskitDb.readTx(d=>{
  const c=d.prepare('SELECT revision,coalesce(display_name,name) AS name,handshake_state,enabled FROM mcp_connections WHERE id=?').get(cid)
  if(!c||c.enabled!==1)throw Error('card_mcp_unavailable')
  const tools=d.prepare(`SELECT tool_name,definition_digest,read_only_hint,destructive_hint,authorized,authorization_epoch,
   authorized_digest,authorized_at_revision,schema_error FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NOT 'tool_removed' ORDER BY tool_name LIMIT 501`).all(cid)
  if(tools.length>500)throw Error('card_mcp_catalog_too_large')
  const data=tools.map(t=>{
   const semantic=ctx.cluskitDb.actionAuthority?.semanticForToolIn(d,{connectionId:cid,revision:Number(c.revision),toolName:String(t.tool_name),digest:String(t.definition_digest)})
   return {name:String(t.tool_name),digest:String(t.definition_digest),allowed:!t.schema_error&&semantic?.effect==='read',risk:semantic?.effect==='read'?'read':riskTier({toolName:String(t.tool_name),readOnlyHint:t.read_only_hint===1,destructiveHint:t.destructive_hint===1}),
    authorized:t.authorized===1&&t.authorized_at_revision===c.revision&&t.authorized_digest===t.definition_digest&&semantic?.effect==='read',epoch:Number(t.authorization_epoch??0)}
  })
  return {revision:Number(c.revision),name:summary(c.name),state:String(c.handshake_state),tools:data}
 })
}
function catalogFacts(c:ReturnType<typeof catalog>){return {revision:c.revision,state:c.state,tools:c.tools.map(({name,digest,allowed,risk})=>({name,digest,allowed,risk}))}}
function discoveryReason(status:string){
 if(status==='conflict')return '硬件身份有冲突，不能直接纳管。'
 if(status==='deferred')return '尚待复核，或已暂缓处理。'
 return ''
}
const benchTask=(q:Exclude<z.infer<typeof benchInput>,{draftId:string}>)=>'admission'in q?q.admission.taskId:'revision'in q?q.revision.taskId:q.existing.taskId
/** once:<taskId> (attempt 1) / once:<taskId>:<attempt> → attempt number. */
const onceAttempt=(key:unknown)=>{const m=/:([1-9][0-9]*)$/u.exec(String(key??''));return m?Number(m[1]):1}
// Only the bounded, approved domain fields are signed; no arbitrary command, URI, credential, or title travels inside a card.
export async function makeProof(ctx:Context,session:string,action:CardAction,request:Record<string,unknown>,hash:(v:unknown)=>string):Promise<Proof>{
 const {generation,quarantined}=checks(ctx,session);if(quarantined)throw Error('recovery_quarantine')
 switch(action){
  case 'cluskit.action.review':{
   const q=fields(request,'taskId','reviewId'),taskId=id(q.taskId),reviewId=id(q.reviewId)
   scopeTask(ctx,session,taskId)
   const review=ctx.cluskitDb.actionAuthority?.review(session,reviewId)
   if(!review?.preview||review.taskId!==taskId)throw Error('action_preview_not_found')
   return {action,taskId,reviewId,digest:review.preview.previewDigest}
  }
  case 'cluskit.discovery.once':{
   const q=fields(request,'taskId','connectionId'),taskId=id(q.taskId),connectionId=q.connectionId===undefined?undefined:id(q.connectionId)
   const {digest}=ctx.cluskitDb.readTx(d=>discoveryPreviewIn(d,session,taskId,connectionId))
   return {action,taskId,digest}
  }
  case 'cluskit.discovery.review':{
   const q=fields(request,'batchId'),p=discovery(ctx,id(q.batchId),generation)
   return {action,batchId:p.batchId,digest:p.previewDigest}
  }
  case 'cluskit.benchmark.preview':{
   const input=benchInput.parse(request)
   let taskId:string,digest:string,providerReview:Awaited<ReturnType<typeof providerReviewPin>>
   if('draftId'in input){const draft=ctx.cluskitDb.readTx(d=>loadBenchmarkDraft(d,session,generation,input.draftId,false));taskId=draft.input.taskId;digest=draft.digest;providerReview=await providerReviewPin(ctx,draft)}
   else{
    taskId=benchTask(input);benchmarkTaskIn(ctx,session,taskId)
    if('existing'in input){
     const row=ctx.cluskitDb.readTx(d=>d.prepare('SELECT revision,control_revision FROM benchmark_runs WHERE task_id=? AND run_id=?').get(taskId,input.existing.runId))
     if(!row)throw Error('admitted_benchmark_run_missing')
     digest=hash({existing:input.existing,revision:row.revision,controlRevision:row.control_revision})
    }else{const fresh='admission'in input?await ctx.cluskitOps.previewAdmission(input.admission as Admission):ctx.cluskitOps.revisions.previewRevision(input.revision as Revision);digest=fresh.snapshotDigest}
   }
   return {action,input,digest,work:makeBenchmarkWork(ctx,session,taskId,digest,input,hash),...providerReview?{providerReview}:{}}
  }
  case 'cluskit.delivery.gate':{
   const q=fields(request,'taskId','targetRef','scopeKind'),taskId=id(q.taskId),targetRef=id(q.targetRef),scopeKind=z.enum(['node','pod']).parse(q.scopeKind)
   scopeTask(ctx,session,taskId)
   const current=readDeliveryCard(ctx,{taskId,targetRef,scopeKind},generation)
   return {action,taskId,targetRef,scopeKind,revision:current.state.revision,digest:current.preview.previewDigest}
  }
  case 'cluskit.pod.delivery_gate':{
   const q=fields(request,'taskId','podRef'),taskId=id(q.taskId),podRef=id(q.podRef)
   scopeTask(ctx,session,taskId);const p=pod(ctx,taskId,podRef)
   return {action,taskId,podRef,revision:p.revision,stage:p.stage}
  }
  case 'cluskit.mcp.tool_review':{
   const q=fields(request,'connectionId'),connectionId=id(q.connectionId),c=catalog(ctx,connectionId)
   return {action,connectionId,revision:c.revision,digest:hash(catalogFacts(c))}
  }
  case 'cluskit.workspace.publish':{
   const q=fields(request,'publicationId'),publicationId=id(q.publicationId),p=publication(ctx,session,publicationId)
   return {action,publicationId,digest:p.digest}
  }
  case 'cluskit.chart.metric_view':{
   const q=fields(request,'taskId','operationId')
   return {action,taskId:id(q.taskId),...(q.operationId===undefined?{}:{operationId:id(q.operationId)})}
  }
  case 'intake.gaps':{const q=fields(request,'gaps');return {action,gaps:z.array(z.json()).max(20).parse(q.gaps??[])}}
  case 'intake.template':{const q=fields(request,'templates','objectRef');return {action,templates:z.array(z.json()).max(50).parse(q.templates??[]),...(q.objectRef===undefined?{}:{objectRef:id(q.objectRef)})}}
  case 'intake.batch_precheck':{const q=fields(request,'targets');return {action,targets:z.array(z.json()).max(100).parse(q.targets??[])}}
  case 'intake.seed_review':{
   const q=fields(request,'objectRef','observationId'),objectRef=id(q.objectRef)
   const obs=ctx.cluskitOps.configTemplates.latestObservation(objectRef)
   if(!obs||obs.source!=='mcp_live'||obs.state!=='ok'||obs.observationId!==q.observationId)throw Error('seed_observation_stale')
   return {action,objectRef,observationId:obs.observationId}
  }
  case 'intake.seed_confirm':{const q=fields(request,'objectRef','requestKey');return {action,objectRef:id(q.objectRef),requestKey:id(q.requestKey)}}
  case 'intake.diff_actions':{
   const objectRef=id(fields(request,'objectRef').objectRef),v=ctx.cluskitOps.configTemplates.configView(objectRef)
   return {action,objectRef,digest:hash([v.observation?.observationId,v.baseline?.specId,v.baseline?.version,v.rows])}
  }
  case 'intake.dual_sync':{const q=fields(request,'historyCardId','conclusion');return {action,historyCardId:id(q.historyCardId),conclusion:z.string().max(4096).parse(q.conclusion)}}
  case 'intake.template_diff':{
   const plan=normalizeTemplateDiffRequest(request)
   const proofValue={action,name:plan.name,...(plan.description!==undefined?{description:plan.description}:{}),...(plan.templateId?{templateId:plan.templateId}:{}),...(plan.baseVersion!==undefined?{baseVersion:plan.baseVersion}:{}),...(plan.objectRef?{objectRef:plan.objectRef}:{}),rows:plan.changes,...(plan.performanceBaseline?{performanceBaseline:plan.performanceBaseline}:{})} as const
   return {...proofValue,rows:plan.changes as never,digest:hash([action,plan])} as unknown as Proof
  }
  case 'intake.ledger_field_diff':{
   const q=normalizeLedgerFieldDiffRequest(request)
   const built=ctx.cluskitDb.readTx(tx=>{assertAssistant(tx,session);return buildLedgerFieldDiffRows(tx,q.objectRef,q.patch)})
   if(!built.exists)throw Error('unknown_asset')
   return {action,objectRef:q.objectRef,displayName:built.displayName,rows:built.rows,...(q.reason?{reason:q.reason}:{}),digest:hash([action,q.objectRef,built.rows,q.reason??null])}
  }
  case 'cluskit.task.acceptance':{
   fields(request,'taskId','reportId','summary')
   const taskId=ID.parse(request.taskId),reportId=ID.parse(request.reportId)
   const summary=typeof request.summary==='string'?request.summary.slice(0,256*1024):undefined
   return {action,taskId,reportId,...(summary!==undefined?{summary}:{}),digest:hash([action,taskId,reportId,summary??null])}
  }
  case 'cluskit.task.proposal':{
   fields(request,'proposalId','taskId','title','summary','domains')
   const proposalId=ID.parse(request.proposalId),title=String(request.title??'').slice(0,512)
   if(!title.trim())throw Error('invalid_ops_ui_request')
   const taskId=request.taskId===undefined?undefined:ID.parse(request.taskId)
   const summary=typeof request.summary==='string'?request.summary.slice(0,16*1024):undefined
   const domains=Array.isArray(request.domains)?request.domains.filter((x):x is string=>typeof x==='string').slice(0,16):undefined
   return {action,proposalId,...(taskId?{taskId}:{}),title,...(summary!==undefined?{summary}:{}),...(domains!==undefined?{domains}:{}),digest:hash([action,proposalId,taskId??null,title,summary??null,domains??null])}
  }
 }
}
export async function cardSnapshot(ctx:Context,session:string,p:Proof,expectedGeneration:number,hash:(v:unknown)=>string):Promise<CardView>{
 const {generation,quarantined}=checks(ctx,session)
 const kind=kinds[p.action]
 const out:CardView={action:p.action,title:kind.title,brief:kind.brief,state:'open',actions:Object.keys(kind.verbs),subject:{},facts:{}}
 switch(p.action){
  case 'cluskit.action.review':{
   const task=scopeTask(ctx,session,p.taskId),review=ctx.cluskitDb.actionAuthority?.review(session,p.reviewId),preview=review?.preview
   if(!review||review.taskId!==p.taskId||!preview)throw Error('action_preview_not_found')
   const body=z.record(z.string(),z.json()).parse(preview.body),executions=z.array(z.record(z.string(),z.json())).parse(body.executions)
   const binding=ctx.cluskitDb.readTx(d=>assertAssistantDisplayIn(d,session))
   out.subject={taskId:p.taskId,reviewId:p.reviewId}
   const destructive=executions.some(raw=>z.record(z.string(),z.json()).parse(raw.binding).risk==='destructive')
   const allTargetRefs=[...new Set(executions.flatMap(raw=>{
    const targets=z.record(z.string(),z.json()).parse(raw.targets)
    const list=Array.isArray(targets.targets)?targets.targets:[]
    return list.flatMap(item=>{const rec=cardRecord(item);return rec&&typeof item.objectRef==='string'?[item.objectRef]:[]})
   }))]
   const rolloutPolicy:RolloutWavePolicy={
    canaryCount:allTargetRefs.length>1?1:0,
    waveStrategy:'fixed_batch',
    batchSize:50,
    maxUnavailable:50,
    ...(cardRecord(body.rolloutPolicy)?(body.rolloutPolicy as RolloutWavePolicy):{}),
   }
   const nodeset=allTargetRefs.length>0?foldNodeset(allTargetRefs):(typeof body.nodeset==='string'?body.nodeset:undefined)
   const waves=allTargetRefs.length>0?planRolloutWaves(allTargetRefs,rolloutPolicy):[]
   out.facts={steps:actionFacts(ctx,preview),expiresAt:preview.expiresAt,destructive,riskRequired:destructive,confirmationPhase:review.confirmationPhase,
    ...(nodeset?{nodeset}:{}),
    ...(waves.length?{waves:waves.map(w=>({index:w.index,label:w.label,isCanary:w.isCanary,nodeset:w.nodeset,targets:w.refs})),waveCount:waves.length,maxUnavailable:rolloutPolicy.maxUnavailable??rolloutPolicy.batchSize??50}:{})}
   if(['approve','reject','withdrawn'].includes(review.state))out.state='settled'
   else if(review.state==='stopped'||review.state==='expired'||preview.previewDigest!==p.digest||preview.expiresAt<=Date.now()||body.contractRevision!==task.current_contract_revision||body.controlRevision!==task.control_revision||body.bindingRevision!==binding?.revision)out.state='expired'
   else out.actions=task.control_intent==='run'?['confirm_action','reject_action']:['reject_action']
   break
  }
  case 'cluskit.discovery.once':{
   scopeTask(ctx,session,p.taskId)
   out.subject={taskId:p.taskId}
   // Attempts share plan_id=once:<taskId>; request_key keeps the legacy
   // once:<taskId> for attempt 1 and once:<taskId>:<attempt> afterwards.
   const lease=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT l.settled_at,l.outcome_unknown,l.request_key,o.status,o.observation_count FROM discovery_scan_leases l JOIN discovery_occurrences o USING(lease_id) WHERE l.plan_id=? AND l.generation=? ORDER BY l.scheduled_at_utc DESC,l.lease_id DESC LIMIT 1`).get('once:'+p.taskId,generation))
   if(lease){
    const failed=lease.settled_at!==null&&lease.outcome_unknown===0&&lease.status==='failed'
    if(failed){
     try{ctx.cluskitDb.readTx(d=>discoveryPreviewByDigestIn(d,session,p.taskId,p.digest))}catch{out.state='expired';break}
     out.facts={summary:'上一次发现未成功，可原位重新扫描（保留原任务与已核验来源）；未确认的结果不会盲目重发。',attempt:onceAttempt(lease.request_key)+1}
     break
    }
    out.state='settled'
    const result=ctx.cluskitDb.readTx(d=>onceResultIn(d,p.taskId))
    out.facts={summary:result?`发现已处理：候选 ${result.total} 台，已纳管 ${result.admitted} 台，暂缓 ${result.deferred} 台。`:lease.outcome_unknown||!lease.settled_at?'已登记扫描请求，尚无确定结果，请勿重复发送。':lease.status==='completed'?`发现回执：${lease.observation_count} 条观察记录，纳管须另行确认。`:'发现未成功，请核对调用回执。'}
    break
   }
   try{
    const pin=ctx.cluskitDb.readTx(d=>discoveryPreviewByDigestIn(d,session,p.taskId,p.digest))
    try{ctx.opsMcp.discoveryCatalog({connectionId:pin.connectionId,...pin.review})}
    catch(error){
     out.state='unavailable'
     out.facts={summary:error instanceof Error&&error.message.includes('mcp_semantics_review_required')?
      '尚未扫描。请在 MCP 设置中审核 discover、task_status、task_stream 的只读语义，再回到消息区继续刚才的发现。':
      '尚未扫描。无法核验发现来源，请检查 MCP 连接和工具授权后继续刚才的发现。'}
     break
    }
    out.facts={summary:`${pin.name} · discover · SSH 带内只读。${pin.pods.join('、')} 共 ${pin.targets.length} 个目标：${pin.targets.join('、')}。不修改设备，纳管须另行确认。`}
   }catch{out.state='expired'}
   break
  }
  case 'cluskit.discovery.review':{
   const d=discovery(ctx,p.batchId,generation)
   out.subject={batchId:p.batchId}
   let nextStep:string|undefined
   let autoConfigCheck:ActionCardFields|undefined
   if(!quarantined&&generation===expectedGeneration&&d.items.some(c=>c.status==='admitted')){
    const savedAuto=ctx.cluskitDb.readTx(tx=>tx.prepare("SELECT result_json FROM action_owner_receipts WHERE request_key=? AND kind='discovery_auto_config_check_v1'").get('auto-config-check:'+p.batchId+':'+generation))
    if(savedAuto){
     try{
      const parsed=JSON.parse(String(savedAuto.result_json)) as ActionCardFields
      if(parsed&&parsed.triggered===true){
       autoConfigCheck=parsed
       if(typeof parsed.summary==='string'&&parsed.summary)nextStep=parsed.summary
      }
     }catch{/* ignore malformed receipt */}
    }
    if(!autoConfigCheck){
     const next=ctx.cluskitOps?.configurationAudit?.admissionNextStep(p.batchId,generation)
     if(next)nextStep='首次纳管未自动发起配置核对。'+({
      review:!ctx.cluskitOps.configurationAudit.profiles.length&&!ctx.cluskitOps.configTemplates?.hasReadOnlyConfigSource?.()?'当前暂无可用的已连通只读配置核对来源，可在 MCP 连通并同步后随时发起配置核对。':
       '可在信息补齐后随时发起只读配置核对。',
      source:'当前暂无可用的已连通只读配置核对来源（请检查 MCP 连接状态并同步），连通后可随时发起配置核对。',baseline:'请先发布配置基线。',
      identity:'请先复核目标身份和带内地址。',split:'每次最多选择 16 个目标，分批核对。',select:'核对配置须另行确认来源、基线版本和目标。此卡片不发起读取。',
     })[next]
    }
   }
   if(nextStep)out.brief+=' '+nextStep
   const naturalCompare=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}).compare
   const sortedItems=[...d.items].sort((a,b)=>naturalCompare(a.displayName,b.displayName)||a.candidateId.localeCompare(b.candidateId))
   out.facts={...nextStep?{nextStep}:{},...autoConfigCheck?{autoConfigCheck}:{},candidates:sortedItems.slice(0,250).map(c=>({id:c.candidateId,...(c.forceEligible?{forceEligible:true}:c.reason==='mac_review_required'?{macBlocked:true}:{}),label:summary(c.displayName),state:c.status,reason:discoveryReason(c.status),assetRef:c.objectRef,primaryKind:c.primary.kind,primaryValue:summary(c.primary.value),...(c.conflictAssetRef?{conflictAssetRef:c.conflictAssetRef}:{}),...(c.reason?{rawReason:c.reason}:{}),...Object.fromEntries(['serial','uuid','mac','location','address'].flatMap(k=>{const v=d.hardware.get(c.candidateId)?.[k];return typeof v==='string'?[[k,summary(v)]]:[]}))})),total:sortedItems.length}
   if(d.items.every(c=>c.status==='admitted'||(c.status==='deferred'&&!c.forceEligible&&c.reason!=='identity_unavailable')))out.state='settled'
   else if(d.previewDigest!==p.digest)out.state='expired'
   break
  }
  case 'cluskit.benchmark.preview':{
   if(!p.work){out.state='expired';out.facts={reason:'旧预演尚未获得本次动作授权，请重新打开预演。'};break}
   const work=p.work,receipt=ctx.cluskitDb.actionAuthority?.benchmarkWorkReceipt({sessionId:session,requestKey:work.requestKey})
   out.subject={taskId:work.owner.taskId}
   if(receipt){
    const viewed=benchmarkReceiptFacts(ctx,session,receipt)
    out.facts=viewed.facts
    if(['approve','reject','withdrawn'].includes(viewed.view.review.state))out.state='settled'
    else if(!viewed.view.current)out.state='expired'
    else out.actions=['approve_benchmark_work','reject_benchmark_work']
    break
   }
   const existingRunId='existing'in p.input?p.input.existing.runId:undefined
   if(existingRunId&&!ctx.cluskitDb.readTx(d=>d.prepare("SELECT 1 FROM benchmark_steps WHERE run_id=? AND status='queued' AND operation_id IS NULL LIMIT 1").get(existingRunId))){
    out.state='settled';out.facts={protocol:2,reason:'本次步骤已承诺或完成，请查看原作业。'};break
   }
   const task=benchmarkTaskIn(ctx,session,work.owner.taskId),binding=ctx.cluskitDb.readTx(d=>assertAssistantDisplayIn(d,session))
   const draftId='draftId'in p.input?p.input.draftId:undefined
   const draft=draftId?ctx.cluskitDb.readTx(d=>loadBenchmarkDraft(d,session,generation,draftId,false)):null
   const input=draft?{admission:draft.input}:p.input
   try{out.facts=initialBenchmarkFacts(ctx,session,work.owner.taskId,input)}catch{out.state='unavailable';out.facts={protocol:2,reason:'当前方案、对象或执行端暂不可用，请重新核对。'}}
   const current=makeBenchmarkWork(ctx,session,work.owner.taskId,p.digest,p.input,hash)
   let currentDigest=p.digest
   try{
    if(draft)currentDigest=ctx.cluskitOps.revisions.previewAdmission(draft.input).snapshotDigest
    if(!draft&&'admission'in p.input)currentDigest=ctx.cluskitOps.revisions.previewAdmission(p.input.admission as Admission).snapshotDigest
   }catch(error){
    if(!(error instanceof Error)||!error.message.startsWith('benchmark_retest_'))throw error
    out.state='expired';out.facts={protocol:2,reason:'重测依据已失效，请重新核对原任务。'};break
   }
   if(!draft&&'revision'in p.input)currentDigest=ctx.cluskitOps.revisions.previewRevision(p.input.revision as Revision).snapshotDigest
   if(task.revision!==work.owner.expectedTaskRevision||task.control_revision!==work.owner.expectedControlRevision||binding.revision!==work.owner.expectedBindingRevision||current.requestKey!==work.requestKey||currentDigest!==p.digest||draft&&(!draft.routeCurrent||draft.digest!==p.digest))out.state='expired'
   out.actions=['authorize_benchmark_work','request_revise']
   if(out.state==='open'&&(p.providerReview||draft?.issuer.kind==='input'&&ctx.cluskitOps.revisions.capacity().providerId.startsWith('clusbench:'))){
    try{
     if(ctx.cluskitDb.readTx(d=>providerStateIn(ctx,d,session,p,generation))==='missing'){
      const {providerId,providerRevision,toolName,toolDigest,previewDigest}=p.providerReview!
      out.facts={...out.facts,providerReview:{providerId,providerRevision,toolName,toolDigest,previewDigest}}
      out.actions=['publish_benchmark_provider']
     }
    }catch{out.state='expired';out.facts={protocol:2,reason:'当前能力或来源已变化，请重新核对。'}}
   }
   break
  }
  case 'cluskit.delivery.gate':{
   scopeTask(ctx,session,p.taskId)
   const profile=deliveryProfile(ctx)
   const current=readDeliveryCard(ctx,{taskId:p.taskId,targetRef:p.targetRef,scopeKind:p.scopeKind},generation,{hasServingMcp:!!profile})
   out.subject={taskId:p.taskId,assetRef:p.targetRef}
   out.facts={...current.facts,...profile?{profileId:profile.profileId,profileName:profile.name}:{}}
   if(current.state.stage==='accepted'||current.state.stage==='activated')out.state='settled'
   else if(current.state.revision!==p.revision||current.preview.previewDigest!==p.digest)out.state='expired'
   else out.actions=current.preview.ready?profile?['accept_only','activate_in_service']:['accept_only']:[]
   break
  }
  case 'cluskit.pod.delivery_gate':{
   scopeTask(ctx,session,p.taskId);const d=pod(ctx,p.taskId,p.podRef)
   out.subject={taskId:p.taskId,assetRef:p.podRef}
   const cover=ctx.cluskitOps.coverage(p.taskId),profile=deliveryProfile(ctx),serving=!!profile,accepted=d.stage==='accepted'||d.stage==='activated'
   out.facts={name:summary(d.asset.display_name),assetState:String(d.asset.lifecycle_state),stage:d.stage,nhc:d.nhcEvidence,
    ...deliveryActionSpec({hasServingMcp:serving}),...profile?{profileId:profile.profileId,profileName:profile.name}:{},
    ...accepted?{receiptNote:'已完成资产交付验收；实际服务状态：未知。'}:{},
    required:{passed:cover.required.passed,total:cover.required.total},planned:{passed:cover.planned.passed,total:cover.planned.total}}
   if(d.stage==='activated')out.state='settled'
   else if(d.revision!==p.revision||d.stage!==p.stage)out.state='expired'
   else if(d.stage==='accepted')out.state='settled'
   else out.actions=cover.ready?serving?['accept_only','activate_in_service']:['accept_only']:[]
   break
  }
  case 'cluskit.mcp.tool_review':{
   const c=catalog(ctx,p.connectionId)
   out.subject={connectionId:p.connectionId}
   out.facts={name:c.name,state:c.state,tools:c.tools.map(({epoch,...t})=>t)}
   if(c.revision!==p.revision||hash(catalogFacts(c))!==p.digest)out.state='expired'
   break
  }
  case 'cluskit.workspace.publish':{
   const v=publication(ctx,session,p.publicationId)
   out.subject={taskId:v.taskId,publicationId:v.id}
   out.facts={path:v.relative,digest:v.sha,oldSha256:v.old,diff:v.diff,expiresAt:v.expiry,status:v.status}
   if(v.status==='applied'||v.status==='rejected')out.state='settled'
   else if(v.expiry<=Date.now()||v.digest!==p.digest||v.generation!==generation)out.state='expired'
   else if(v.status!=='pending')out.state='unavailable'
   break
  }
  case 'cluskit.chart.metric_view':{
   const t=scopeTask(ctx,session,p.taskId)
   const target=ctx.cluskitDb.readTx(d=>{
    const filter=p.operationId?d.prepare('SELECT operation_id,effect_state,generation FROM ops_operations WHERE task_id=? AND operation_id=?').get(p.taskId,p.operationId):
     d.prepare('SELECT operation_id,effect_state,generation FROM ops_operations WHERE task_id=? ORDER BY updated_at DESC,operation_id LIMIT 1').get(p.taskId)
    if(p.operationId&&!filter)throw Error('card_scope_denied')
    return filter
   })
   out.subject={taskId:p.taskId,...(target?{operationId:String(target.operation_id)}:{})}
   out.facts={title:summary(t.title),status:String(t.status),operationState:target?String(target.effect_state):null}
   if(target&&target.generation!==generation)out.state='unavailable'
   break
  }
  case 'intake.gaps':{out.facts={gaps:p.gaps} as unknown as ActionCardFields;out.actions=['open_mcp_settings','open_template_settings','start_seed_flow'];break}
  case 'intake.template':{out.facts={templates:p.templates,...(p.objectRef?{objectRef:p.objectRef}:{})} as unknown as ActionCardFields;out.actions=['choose_template','edit_template','seed_template'];break}
  case 'intake.batch_precheck':{out.facts={targets:p.targets} as unknown as ActionCardFields;out.actions=['confirm_selection'];break}
  case 'intake.seed_confirm':out.facts={objectRef:p.objectRef};out.actions=['confirm_seed'];break
  case 'intake.seed_review':{
   const obs=ctx.cluskitOps.configTemplates.latestObservation(p.objectRef)
   if(!obs||obs.observationId!==p.observationId||obs.source!=='mcp_live'||obs.state!=='ok'){out.state='expired';break}
   try{const d=ctx.cluskitOps.configTemplates.seedingDraftFromObservation(p.objectRef);out.facts={objectRef:p.objectRef,sampledAt:d.sampledAt,source:d.source,candidates:d.candidates,anomalies:d.anomalies??[],diffs:d.diffs??[]} as unknown as ActionCardFields;
    out.actions=['publish_seed','save_seed_draft']}
   catch{out.state='unavailable';out.facts={reason:'尚无实测 observation，请先只读采集。'}}
   break
  }
  case 'intake.diff_actions':{
   try{const v=ctx.cluskitOps.configTemplates.configView(p.objectRef);
    if(hash([v.observation?.observationId,v.baseline?.specId,v.baseline?.version,v.rows])!==p.digest){out.state='expired';break}
    out.facts={summary:v.summary,rows:v.rows.filter(r=>r.status==='different'||r.status==='missing').map(r=>({instance:r.instance,capability:r.capability,postaction:r.postaction,status:r.status,expected:r.expected,observed:r.observed})),observation:v.observation?{sampledAt:v.observation.sampledAt,source:v.observation.source}:null} as unknown as ActionCardFields;
    const dif=v.rows.filter(r=>r.status==='different');out.actions=[...(dif.length>0&&dif.every(r=>r.capability==='check_only')?['waive_diff']:[]),...(dif.some(r=>r.capability==='updatable')?['preview_update']:[]),'incident_ticket']}
   catch{out.state='unavailable'}
   break
  }
  case 'intake.dual_sync':{out.state='settled';out.facts={historyCardId:p.historyCardId,conclusion:p.conclusion} as unknown as ActionCardFields;out.actions=[];break}
  case 'intake.template_diff':{
   out.subject={...(p.templateId?{templateId:p.templateId}:{}),...(p.objectRef?{objectRef:p.objectRef}:{})}
   const requiresReboot=p.rows.some(r=>r.kind==='config'&&r.postaction==='REBOOT')
   const resetsBmc=p.rows.some(r=>r.kind==='config'&&r.postaction==='RESET')
   out.facts={name:p.name,description:p.description??'',rows:p.rows,objectRef:p.objectRef??null,requiresReboot,resetsBmc,
    baseLabel:p.baseVersion?`v${p.baseVersion}`:'当前版本',nextLabel:p.templateId?'新版本':'新建草稿',
    bindingPreview:p.objectRef?(p.templateId?'保留旧版本，新建版本后绑定 '+p.objectRef:'新建版本并绑定 '+p.objectRef):'仅改模板不写节点',
    valid:true,card:templateDiffCard({name:p.name,rows:p.rows as never,baseLabel:p.baseVersion?`v${p.baseVersion}`:'当前版本',nextLabel:'新版本',objectRef:p.objectRef??null,withBinding:!!p.objectRef})} as unknown as ActionCardFields
   out.actions=['save_draft','cancel','publish_and_bind']
   break
  }
  case 'intake.ledger_field_diff':{
   out.subject={objectRef:p.objectRef}
   try{
    const patch=Object.fromEntries(p.rows.map(r=>[r.field,r.newValue])) as Record<string,string>
    const current=ctx.cluskitDb.readTx(tx=>{assertAssistant(tx,session);return buildLedgerFieldDiffRows(tx,p.objectRef,patch as never)})
    if(!current.exists){out.state='unavailable';out.facts={reason:'资产台账中未找到该节点。'};break}
    const same=current.rows.length===p.rows.length&&current.rows.every((row,i)=>row.field===p.rows[i]?.field&&row.label===p.rows[i]?.label&&row.oldValue===p.rows[i]?.oldValue&&row.newValue===p.rows[i]?.newValue)
    out.facts={objectRef:p.objectRef,displayName:p.displayName,rows:p.rows,currentRows:current.rows,
     conflicts:current.state.conflicts,manualFields:Object.keys(current.state.manual),
     card:ledgerFieldDiffCard({objectRef:p.objectRef,displayName:p.displayName,rows:p.rows as never})} as unknown as ActionCardFields
    if(!same)out.state='expired'
    else out.actions=['confirm_apply','cancel']
   }catch{out.state='unavailable'}
   break
  }
  case 'cluskit.task.acceptance':{
   const task=scopeTask(ctx,session,p.taskId)
   const {decision,reportHash}=ctx.cluskitDb.readTx(d=>{
    const rep=d.prepare('SELECT body_hash FROM run_results WHERE result_id=?').get(p.reportId)
    const hashVal=typeof rep?.body_hash==='string'?rep.body_hash:null
    const dec=d.prepare(`SELECT decision FROM task_acceptances WHERE task_id=? AND task_revision=? AND (note=? OR (? IS NOT NULL AND verified_output_sha256=?)) ORDER BY rowid DESC LIMIT 1`).get(p.taskId,task.current_contract_revision!,'runtime report '+p.reportId,hashVal,hashVal)
    return {decision:typeof dec?.decision==='string'?dec.decision:null,reportHash:hashVal}
   })
   out.subject={taskId:p.taskId,reportId:p.reportId}
   out.facts={taskId:p.taskId,reportId:p.reportId,summary:p.summary??'',...(decision?{decision}:{}),...(reportHash?{reportSha256:reportHash}:{})}
   if(task.status==='completed'||decision==='accepted'||decision==='rejected'){out.state='settled';out.actions=[]}
   else if(task.status!=='waiting_user'||task.status_reason!=='acceptance_required'){out.state='expired';out.actions=[]}
   else out.actions=['accept_report','reject_report']
   break
  }
  case 'cluskit.task.proposal':{
   const found=ctx.cluskitDb.readTx(d=>findTaskProposalIn(d,p.proposalId))
   out.subject={proposalId:p.proposalId,...(p.taskId?{taskId:p.taskId}:found?.entry.taskId?{taskId:String(found.entry.taskId)}:{})}
   out.facts={proposalId:p.proposalId,title:p.title,summary:p.summary??'',domains:p.domains??[],...(found?.entry.createdTaskId?{createdTaskId:String(found.entry.createdTaskId)}:{})}
   if(!found){out.state='unavailable';out.actions=[]}
   else if(['confirmed','cancelled','dismissed'].includes(String(found.entry.state??''))){out.state='settled';out.actions=[]}
   else out.actions=['confirm_proposal','cancel']
   break
  }
 }
 if(generation!==expectedGeneration&&out.state==='open')out.state='expired'
 if(quarantined&&out.state==='open')out.state='unavailable'
 if(out.state!=='open')out.actions=[]
 return out
}
export async function actOnCard(ctx:Context,session:string,p:Proof,verb:string,payload:ActionCardFields|undefined,snapshot:CardView,requestKey:string,generation:number){
 if(p.action==='intake.template_diff'){
  if(['save_template_draft','save-draft','draft','save_draft_settings'].includes(verb))verb='save_draft'
  else if(['confirm_publish','publish','publish_and_bind_version','publish_bind','confirm_publish_bind','confirm_publish_and_bind'].includes(verb))verb='publish_and_bind'
  else if(['reject','dismiss','cancel_diff'].includes(verb))verb='cancel'
 }else if(p.action==='intake.ledger_field_diff'){
  if(['confirm','apply','save','confirm_modify','confirm_update','apply_fields','save_fields'].includes(verb))verb='confirm_apply'
  else if(['reject','dismiss','cancel_diff'].includes(verb))verb='cancel'
 }
 if(snapshot.action!==p.action||snapshot.state!=='open'||!snapshot.actions.includes(verb))throw Error('card_action_not_offered')
 switch(p.action){
  case 'cluskit.action.review':{
   fields(payload??{},'riskAcknowledged')
   if(payload?.riskAcknowledged!==undefined&&typeof payload.riskAcknowledged!=='boolean')throw Error('invalid_ops_ui_request')
   const approve=verb!=='reject_action'
   if(approve&&snapshot.facts.destructive===true&&payload?.riskAcknowledged!==true)throw Error('risk_acknowledgement_required')
   const authority=ctx.cluskitDb.actionAuthority,task=scopeTask(ctx,session,p.taskId),review=authority?.review(session,p.reviewId),preview=review?.preview
   if(!authority||!preview||review.taskId!==p.taskId||preview.previewDigest!==p.digest)throw Error('action_preview_stale')
   const result=authority.decide({sessionId:session,taskId:p.taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:preview.bindingRevision,requestKey,
    reviewId:p.reviewId,previewDigest:p.digest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:approve?'approve':'reject',
    ...approve?{confirmationPhase:1 as const}:{}})
   return result.decision==='approve'?'approved':result.decision==='reject'?'rejected':'confirm_required'
  }
  case 'cluskit.discovery.once':{
   fields(payload??{})
   if(verb!=='scan_once')throw Error('card_action_not_offered')
   const attempt=ctx.cluskitDb.readTx(d=>{
    const lease=d.prepare(`SELECT l.request_key,l.settled_at,l.outcome_unknown,o.status FROM discovery_scan_leases l JOIN discovery_occurrences o USING(lease_id) WHERE l.plan_id=? ORDER BY l.scheduled_at_utc DESC,l.lease_id DESC LIMIT 1`).get('once:'+p.taskId)
    return lease&&lease.settled_at!==null&&lease.outcome_unknown===0&&lease.status==='failed'?onceAttempt(lease.request_key)+1:1
   })
   ctx.cluskitLedger.discovery.scanOnce(session,p.taskId,p.digest,generation,attempt)
   return 'applied'
  }
  case 'cluskit.discovery.review':{
   const q=fields(payload??{},'candidateIds','reason','force')
   const force=z.boolean().optional().parse(q.force)
   if(force&&(verb!=='admit_selected'||q.reason===undefined))throw Error('card_scope_denied')
   const ids=z.array(ID).min(1).max(DISCOVERY_MAX_TARGETS).parse(q.candidateIds)
   if(new Set(ids).size!==ids.length)throw Error('card_selection_required')
   const fullBatch=ctx.cluskitLedger.identity.previewBatch(p.batchId)
   const allCandidates=fullBatch.items
   if(ids.some(i=>!allCandidates.some(c=>c.candidateId===i&&(verb==='defer'?c.status!=='admitted':c.status==='ready'||(force&&c.forceEligible)))))throw Error('card_scope_denied')
   const reason=q.reason===undefined?(verb==='defer'?'用户暂缓选定候选':'用户确认纳管选定候选'):text(q.reason,500)
   const r={batchId:p.batchId,previewDigest:p.digest,candidateIds:ids,requestKey,reason}
   if(verb==='admit_selected'){
    const admitted=ctx.cluskitLedger.identity.admitBatch(force?{...r,force}:r)
    const admittedRefs=admitted.items.filter(item=>item.status==='admitted'&&typeof item.objectRef==='string').map(item=>item.objectRef!)
    const ct=(typeof ctx.get==='function'?ctx.get('cluskitOps'):(ctx as unknown as {cluskitOps?:Context['cluskitOps']}).cluskitOps)?.configTemplates
    if(admittedRefs.length>0&&ct){
     const hasReadSource=ctx.cluskitDb.readTx(d=>!!d.prepare(`SELECT 1 FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
      WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND t.read_only_hint=1 AND (t.destructive_hint IS NOT 1)
       AND t.authorized=1 AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest
       AND (t.authorized_mode IS NULL OR t.authorized_mode IN ('read_only','manual_debug_only'))
       AND (t.tool_name IN ('gather_node','check_node','gather_bmc','gather_fw','gather_snmptrap','gather_ntpservice','gather_esw','gather_shca')
            OR t.tool_name LIKE 'gather_%' OR t.tool_name LIKE 'check_%')
      LIMIT 1`).get())
     const boundItems=admittedRefs.flatMap(ref=>{
      try{
       const basis=ct.bindingBasis(ref)
       if(basis.baseline&&basis.source!==null&&basis.source!=='latest_published')return [{ref,templateName:basis.template?.name??basis.baseline.name}]
      }catch{/* ignore */}
      return []
     })
     if(hasReadSource&&boundItems.length>0){
      let checked=0,matched=0,different=0,missing=0,failed=0
      for(const item of boundItems.slice(0,32)){
       try{
        await ct.gatherLive(item.ref)
        const view=ct.configView(item.ref)
        checked++
        if(view.summary){
         matched+=view.summary.matched??0
         different+=view.summary.different??0
         missing+=view.summary.missing??0
        }
       }catch{failed++}
      }
      const templateName=boundItems[0]!.templateName
      const autoSummary=checked>0
       ?`已自动启动纯只读配置基线核查（${checked} 台 · 模板：${templateName} · 一致 ${matched} 项 · 差异 ${different} 项${missing?` · 缺测 ${missing} 项`:''}，零写入、不重启）`
       :`已尝试纯只读配置基线核查（通道暂不可用，${failed} 台未采回；零写入、不重启）`
      const autoCheck={triggered:true,readOnly:true,zeroWrite:true,noReboot:true,templateName,targetCount:boundItems.length,checkedCount:checked,failedCount:failed,matched,different,missing,checkedAt:Date.now(),summary:autoSummary}
      ctx.cluskitDb.writeTx(d=>d.prepare("INSERT OR REPLACE INTO action_owner_receipts(request_key,kind,params_digest,result_json,created_at) VALUES(?,?,?,?,?)").run('auto-config-check:'+p.batchId+':'+generation,'discovery_auto_config_check_v1',p.batchId,JSON.stringify(autoCheck),Date.now()))
     }
    }
    // V2 Patch 2 (AC91): Advance parent once-discovery task to completed when candidates are settled.
    try{
     const after=ctx.cluskitLedger.identity.previewBatch(p.batchId)
     const hasRemainingReady=after.items.some(c=>c.status==='ready')
     const hasRemainingConflict=after.items.some(c=>c.status==='conflict')
     const hasAdmitted=after.items.some(c=>c.status==='admitted')
     if(!hasRemainingReady&&(!hasRemainingConflict||hasAdmitted)){
      const now=Date.now()
      ctx.cluskitDb.writeTx(d=>{
       const lease=d.prepare("SELECT plan_id FROM discovery_scan_leases WHERE lease_id=? AND plan_id LIKE 'once:%'").get(p.batchId)
       if(!lease||typeof lease.plan_id!=='string')return
       const taskId=lease.plan_id.slice(5)
       const changed=d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=? AND task_kind='discovery' AND status IN ('waiting_user','active')").run(now,taskId)
       if(changed.changes)projectRunIn(d,taskId,`已完成发现设备纳管确认（已纳管 ${after.items.filter(c=>c.status==='admitted').length} 台）。`,now)
      })
     }
    }catch{/* best-effort task progression */}
   }else ctx.cluskitLedger.identity.deferBatch(r)
   return 'applied'
  }
  case 'cluskit.benchmark.preview':{
   if(verb==='publish_benchmark_provider'){await publishProvider(ctx,session,p,generation,requestKey,payload);return 'refreshed'}
   fields(payload??{},'riskAcknowledged')
   if(payload?.riskAcknowledged!==undefined&&typeof payload.riskAcknowledged!=='boolean')throw Error('invalid_ops_ui_request')
   if(!p.work)throw Error('benchmark_action_reauthorization_required')
   if(verb==='request_revise')return 'revising'
   const authority=ctx.cluskitDb.actionAuthority
   if(!authority)throw Error('action_authority_unavailable')
   const work=p.work
   if(verb==='authorize_benchmark_work'){
    const existing=authority.benchmarkWorkReceipt({sessionId:session,requestKey:work.requestKey})
    if(!existing){
     await ctx.cluskitOps.prepareAdmissionPreview()
     const draftId='draftId'in p.input?p.input.draftId:undefined
     const draft=draftId?ctx.cluskitDb.readTx(d=>loadBenchmarkDraft(d,session,generation,draftId)):null
     const input=draft?{admission:draft.input}:p.input
     const request='admission'in input?{kind:'admission' as const,input:input.admission,snapshotDigest:p.digest}:'revision'in input?{kind:'revision' as const,input:input.revision,snapshotDigest:p.digest}:{kind:'existing' as const}
     const runId='revision'in input?input.revision.runId:'existing'in input?input.existing.runId:undefined
     authority.previewBenchmarkWork({...work.owner,requestKey:work.requestKey,issuer:draft?.issuer??{kind:'typed_command'},...runId?{runId}:{},request:z.json().parse(JSON.parse(JSON.stringify(request))),expectedDomainRevision:work.domainRevision,expectedDomainControlRevision:work.domainControlRevision,expectedPlanRevision:work.planRevision})
    }
    return 'benchmark_previewed'
   }
   const receipt=authority.benchmarkWorkReceipt({sessionId:session,requestKey:work.requestKey})
   if(!receipt)throw Error('benchmark_action_preview_required')
   const approve=verb!=='reject_benchmark_work'
   if(approve&&snapshot.facts.destructive===true&&payload?.riskAcknowledged!==true)throw Error('risk_acknowledgement_required')
   const result=authority.approveBenchmarkWork({...receipt.ownerCAS,requestKey,domainPreviewId:receipt.domainPreviewId,domainDigest:receipt.domainDigest,actionRefs:receipt.actionPreview.actions,
    decision:approve?'approve':'reject',...approve?{confirmationPhase:1 as const}:{}})
   return result.decision==='approve'?'approved':result.decision==='reject'?'rejected':'confirm_required'
  }
  case 'cluskit.delivery.gate':{
   fields(payload??{})
   const result=ctx.cluskitOps.delivery.accept({targetRef:p.targetRef,scopeKind:p.scopeKind,taskId:p.taskId,revision:p.revision,requestKey,previewDigest:p.digest,expectedGeneration:generation})
   if(verb==='activate_in_service')prepareServing(ctx,session,p.taskId,p.targetRef,p.scopeKind,result,generation,requestKey,id(snapshot.facts.profileId))
   return result.stage==='accepted'?'applied':'requires_review'
  }
  case 'cluskit.pod.delivery_gate':{
   fields(payload??{})
   const q={podRef:p.podRef,taskId:p.taskId,revision:p.revision,requestKey,expectedGeneration:generation}
   const result=ctx.cluskitOps.pod.accept(q)
   if(verb==='activate_in_service'&&result.stage==='accepted')prepareServing(ctx,session,p.taskId,p.podRef,'pod',result,generation,requestKey,id(snapshot.facts.profileId))
   return result.stage==='accepted'?'applied':'requires_review'
  }
  case 'cluskit.mcp.tool_review':{
   if(verb==='rehandshake'){fields(payload??{});await ctx.opsMcp.syncTools({connectionId:p.connectionId,revision:p.revision});return 'refreshed'}
   const q=fields(payload??{},'toolName','digest','authorized'),toolName=id(q.toolName),digest=SHA.parse(q.digest)
   if(typeof q.authorized!=='boolean')throw Error('invalid_ops_card_request')
   const tool=catalog(ctx,p.connectionId).tools.find(t=>t.name===toolName&&t.digest===digest)
   if(!tool||(q.authorized&&!tool.allowed))throw Error('card_scope_denied')
   ctx.opsMcp.saveToolScope({connectionId:p.connectionId,revision:p.revision,toolName,digest,authorized:q.authorized,ordinary:false,mode:'read_only'})
   return 'applied'
  }
  case 'cluskit.workspace.publish':{
   fields(payload??{})
   const v=publication(ctx,session,p.publicationId)
   const workspace=await ctx.rsiEval.workspaceForPublication(p.publicationId)
   if(verb==='reject')workspace.rejectPublication({sessionId:session,publicationId:p.publicationId,previewDigest:p.digest})
   else await workspace.confirmPublication({sessionId:session,publicationId:p.publicationId,previewDigest:p.digest,expectedOldSha256:v.old})
   return verb==='reject'?'rejected':'applied'
  }
  case 'cluskit.chart.metric_view': fields(payload??{});return 'refreshed'
  case 'intake.gaps':fields(payload??{});return 'refreshed'
  case 'intake.template':{
   if(verb==='seed_template'||verb==='edit_template'){fields(payload??{});return 'refreshed'}
   const q=fields(payload??{},'templateId','templateVersion','objectRef')
   const templateId=id(q.templateId),v=Number(q.templateVersion)
   if(!Number.isSafeInteger(v)||v<1)throw Error('card_selection_required')
   const objectRef=p.objectRef??(q.objectRef===undefined?undefined:id(q.objectRef))
   if(!objectRef)throw Error('card_scope_denied')
   const templates=Array.isArray(snapshot.facts.templates)?snapshot.facts.templates:[]
   if(!templates.some((t:any)=>t&&String(t.templateId??t.template_id)===templateId&&Number(t.version??t.template_version)===v))throw Error('card_scope_denied')
   ctx.cluskitOps.configTemplates.chooseTemplateForAsset(objectRef,templateId,v)
   return 'applied'
  }
  case 'intake.batch_precheck':{
   const q=fields(payload??{},'objectRefs')
   if(!Array.isArray(q.objectRefs)||q.objectRefs.length===0||q.objectRefs.length>100||q.objectRefs.some(x=>typeof x!=='string'))throw Error('card_selection_required')
   const refs=q.objectRefs.map(x=>id(x))
   const visible=Array.isArray(snapshot.facts.targets)?snapshot.facts.targets:[]
   if(refs.some(ref=>!visible.some((t:any)=>t&&t.objectRef===ref&&t.usable===true)))throw Error('card_scope_denied')
   if(new Set(refs).size!==refs.length)throw Error('card_scope_denied')
   return ctx.cluskitDb.writeTx(d=>{
    const owner=assertAssistantDisplayIn(d,session)
    if(!d.prepare('SELECT 1 FROM runtime_state WHERE recovery_generation=? AND recovery_quarantine=0').get(generation))throw Error('card_scope_denied')
    const digest=createHash('sha256').update(JSON.stringify([session,generation,refs])).digest('hex')
    const prior=d.prepare('SELECT * FROM action_owner_receipts WHERE request_key=?').get(requestKey)
    if(prior){
     if(prior.kind!=='config_intake'||prior.params_digest!==digest)throw Error('request_key_conflict')
     return {phase:'applied' as const,taskId:String(JSON.parse(String(prior.result_json)).taskId)}
    }
    for(const ref of refs){
     const ready=d.prepare(`SELECT 1 FROM ops_assets a WHERE a.object_ref=?
      AND a.lifecycle_state IN ('pending_debug','pending_delivery','pending_review','in_service','debugging')
      AND NOT EXISTS(SELECT 1 FROM physical_holds h LEFT JOIN ops_hold_members m USING(hold_id)
        WHERE h.released_at IS NULL AND (h.object_ref=a.object_ref OR h.physical_key=a.physical_key OR m.object_ref=a.object_ref))
      AND (
        EXISTS(SELECT 1 FROM asset_debug_bindings b WHERE b.object_ref=a.object_ref)
        OR EXISTS(SELECT 1 FROM config_asset_template_choices ch WHERE ch.object_ref=a.object_ref)
        OR EXISTS(WITH RECURSIVE anc(ref,depth) AS (
            SELECT parent_ref,1 FROM asset_topology_relations WHERE child_ref=a.object_ref AND relation_category='membership'
            UNION
            SELECT e.parent_ref,anc.depth+1 FROM asset_topology_relations e JOIN anc ON e.child_ref=anc.ref WHERE e.relation_category='membership' AND anc.depth<16
          ) SELECT 1 FROM anc JOIN asset_debug_bindings b ON b.object_ref=anc.ref)
        OR EXISTS(SELECT 1 FROM config_baseline_specs WHERE status='published' AND is_default=1)
        OR EXISTS(SELECT 1 FROM debug_bundle_templates WHERE status='published' AND is_default=1)
      )
      AND EXISTS(SELECT 1 FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
        WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.authorized=1 AND t.authorized_at_revision=c.revision
        AND t.authorized_digest=t.definition_digest AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1
        AND t.schema_error IS NULL AND t.authorized_mode IN ('read_only','manual_debug_only'))`).get(ref)
     if(!ready)throw Error('intake_target_unavailable')
    }
    const taskId=TaskControl.createTaskIn(d,session,'配置检查：'+refs.join('、'),'general')
    const rev=d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=1').get(taskId)
    if(rev){
     const body={...JSON.parse(String(rev.contract_json)),business:{domain:'configuration',intent:'inspect',workMode:'run'}}
     const rawBody=JSON.stringify(body)
     d.prepare('UPDATE task_revisions SET contract_json=?,content_digest=? WHERE task_id=? AND revision=1').run(rawBody,createHash('sha256').update(rawBody).digest('hex'),taskId)
    }
    stampAssistantObjectIn(d,'task',taskId,owner.assistantId)
    d.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run(requestKey,'config_intake',digest,JSON.stringify({taskId,objectRefs:refs}),Date.now())
    return {phase:'applied' as const,taskId}
   })
  }
  case 'intake.seed_confirm':{
   fields(payload??{})
   const obs=await ctx.cluskitOps.configTemplates.gatherLive(p.objectRef)
   if(!ctx.cluskitUi.cards)throw Error('ops_cards_unavailable')
   await ctx.cluskitUi.cards.offer({sessionId:session,action:'intake.seed_review',objectRef:p.objectRef,observationId:obs.observationId})
   return 'applied'
  }
  case 'intake.seed_review':{
   const obs=ctx.cluskitOps.configTemplates.latestObservation(p.objectRef)
   if(!obs||obs.observationId!==p.observationId||obs.source!=='mcp_live'||obs.state!=='ok')throw Error('seed_observation_stale')
   const q=fields(payload??{},'selectedInstances','instances')
   const raw=q.selectedInstances??q.instances
   if(!Array.isArray(raw)||raw.length===0||raw.length>200||raw.some(x=>typeof x!=='string'))throw Error('card_selection_required')
   const names=new Set(raw as string[]),d=ctx.cluskitOps.configTemplates.seedingDraftFromObservation(p.objectRef),chosen=d.candidates.filter(c=>names.has(c.instance))
   if(chosen.length!==names.size)throw Error('card_scope_denied')
   const out=ctx.cluskitOps.configTemplates.commitSeeding({name:'标杆采集基线',objectRef:p.objectRef,candidates:chosen.map(c=>({...c,selected:true})),publish:verb==='publish_seed'})
   return {phase:'applied' as const,draftSpecId:out.baseline.specId,draftVersion:out.baseline.version}
  }
  case 'intake.diff_actions':{
   if(verb==='waive_diff'){fields(payload??{});const v=ctx.cluskitOps.configTemplates.configView(p.objectRef);const instances=v.rows.filter(r=>r.status==='different'&&r.capability==='check_only').map(r=>r.instance);ctx.cluskitOps.configTemplates.waiveCheckOnlyDiff({objectRef:p.objectRef,instances,note:'卡片显式豁免只读差异'});return 'applied'}
   if(verb==='preview_update'){fields(payload??{},'riskAcknowledged');ctx.cluskitOps.configTemplates.createUpdateGate({objectRef:p.objectRef,requestKey});return 'applied'}
   if(verb==='incident_ticket'){fields(payload??{});ctx.cluskitOps.incidents.create({targetRef:p.objectRef,requestKey,expectedGeneration:generation});return 'applied'}
   throw Error('card_action_not_offered')
  }
  case 'intake.dual_sync':fields(payload??{});return 'refreshed'
  case 'intake.template_diff':{
   fields(payload??{})
   if(verb==='cancel')return 'rejected'
   if(verb==='save_draft'){
    const result=applyTemplateDiff(ctx,p,false)
    return {phase:'applied' as const,draftSpecId:result.baseline.specId,draftVersion:result.baseline.version,draftTemplateId:result.template.templateId,draftTemplateVersion:result.template.version}
   }
   if(verb==='publish_and_bind'){
    const result=applyTemplateDiff(ctx,p,true)
    return {phase:'applied' as const,draftSpecId:result.baseline.specId,draftVersion:result.baseline.version,draftTemplateId:result.template.templateId,draftTemplateVersion:result.template.version}
   }
   throw Error('card_action_not_offered')
  }
  case 'intake.ledger_field_diff':{
   fields(payload??{})
   if(verb==='cancel')return 'rejected'
   if(verb!=='confirm_apply')throw Error('card_action_not_offered')
   const patch=Object.fromEntries(p.rows.map(r=>[r.field,r.newValue])) as Record<string,string>
   const result=ctx.cluskitDb.writeTx(tx=>{assertAssistant(tx,session);return applyLedgerFieldPatchIn(tx,p.objectRef,patch,{reason:p.reason??'对话内确认修改资产台账字段',source:'conversation_card'})})
   if(!result.saved)throw Error('ledger_save_failed')
   return 'applied'
  }
  case 'cluskit.task.acceptance':{
   const q=fields(payload??{},'reason')
   const task=scopeTask(ctx,session,p.taskId)
   const runtime=ctx.cluskitDb.runtime
   if(!runtime)throw Error('task_runtime_unavailable')
   if(verb==='accept_report'){
    runtime.accept({sessionId:session,taskId:p.taskId,expectedRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),reportId:p.reportId,requestKey})
    return 'approved'
   }
   if(verb==='reject_report'){
    const binding=ctx.cluskitDb.readTx(d=>assertAssistantDisplayIn(d,session))
    const report=ctx.cluskitDb.readTx(d=>d.prepare('SELECT body_hash FROM run_results WHERE result_id=?').get(p.reportId))
    const reason=typeof q.reason==='string'&&q.reason.trim()?text(q.reason,2048):'用户驳回并要求返工'
    runtime.rejectReport({sessionId:session,taskId:p.taskId,reportId:p.reportId,requestKey,expectedRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedGeneration:generation,expectedBindingRevision:binding.revision,expectedReportSha256:String(report?.body_hash??''),reason})
    return 'rejected'
   }
   throw Error('card_action_not_offered')
  }
  case 'cluskit.task.proposal':{
   fields(payload??{})
   if(verb!=='cancel'&&verb!=='confirm_proposal')throw Error('card_action_not_offered')
   return ctx.cluskitDb.writeTx(d=>{
    const owner=assertAssistantDisplayIn(d,session)
    const found=findTaskProposalIn(d,p.proposalId)
    if(!found)throw Error('proposal_not_found')
    const now=Date.now()
    if(verb==='cancel'){
     found.entry.state='cancelled'
     found.entry.cancelledAt=now
     found.list[found.index]=found.entry
     d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(found.key,JSON.stringify(found.list))
     return 'rejected' as const
    }
    if(found.entry.state==='confirmed'&&typeof found.entry.createdTaskId==='string'&&found.entry.createdTaskId){
     return {phase:'applied' as const,taskId:found.entry.createdTaskId}
    }
    const rawDomain=typeof found.entry.domain==='string'?found.entry.domain:undefined
    const taskKind=domainToTaskKind(rawDomain as Parameters<typeof domainToTaskKind>[0])
    const title=String(found.entry.title??p.title).slice(0,512)
    const newTaskId=TaskControl.createTaskIn(d,session,title,taskKind)
    const rev=d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=1').get(newTaskId)
    if(rev){
     const prev=JSON.parse(String(rev.contract_json)) as Record<string,unknown>
     const next={...prev,business:{domain:rawDomain??'general',intent:'execute',workMode:'run'},requirements:String(found.entry.objective??p.summary??title),targets:Array.isArray(found.entry.targets)?found.entry.targets:[],sourceProposalId:p.proposalId,sourceTaskId:found.entry.taskId??null}
     const rawBody=JSON.stringify(next)
     d.prepare('UPDATE task_revisions SET contract_json=?,content_digest=? WHERE task_id=? AND revision=1').run(rawBody,createHash('sha256').update(rawBody).digest('hex'),newTaskId)
    }
    stampAssistantObjectIn(d,'task',newTaskId,owner.assistantId)
    enqueueRunIn(d,{taskId:newTaskId,causeKind:'admission',causeRef:p.proposalId,causeVersion:1,stage:'initial',inputIds:[]},now)
    found.entry.state='confirmed'
    found.entry.createdTaskId=newTaskId
    found.entry.confirmedAt=now
    found.list[found.index]=found.entry
    d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(found.key,JSON.stringify(found.list))
    return {phase:'applied' as const,taskId:newTaskId}
   })
  }
 }
}
const cardRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
function findTaskProposalIn(d:{prepare:(sql:string)=>{all:()=>unknown[]}},proposalId:string):{key:string;list:Record<string,unknown>[];index:number;entry:Record<string,unknown>}|undefined{
 const rows=d.prepare("SELECT key,value FROM assistant_settings WHERE key LIKE 'worker_task_proposals:%'").all() as Array<{key:unknown;value:unknown}>
 for(const row of rows){
  if(typeof row.key!=='string'||typeof row.value!=='string')continue
  try{
   const parsed=JSON.parse(row.value)
   if(!Array.isArray(parsed))continue
   const idx=parsed.findIndex(item=>cardRecord(item)&&item.proposalId===proposalId)
   if(idx>=0)return {key:row.key,list:parsed as Record<string,unknown>[],index:idx,entry:parsed[idx] as Record<string,unknown>}
  }catch{/* ignore malformed setting */}
 }
 return undefined
}
function applyTemplateDiff(ctx:Context,p:Extract<Proof,{action:'intake.template_diff'}>,publish:boolean){
 const templates=ctx.cluskitOps?.configTemplates
 if(!templates?.management)throw Error('config_templates_unavailable')
 const m=templates.management
 let baseTemplate:ReturnType<typeof m.getDebugBundleTemplate>|undefined
 if(p.templateId){
  try{baseTemplate=m.getDebugBundleTemplate(p.templateId,p.baseVersion)}catch{
   if(p.baseVersion===undefined){try{baseTemplate=m.getDebugBundleTemplate(p.templateId)}catch{/* new template */}}
  }
 }
 let baseBaseline:ReturnType<typeof m.getConfigBaselineSpec>|undefined
 if(baseTemplate){try{baseBaseline=m.getConfigBaselineSpec(baseTemplate.configBaselineSpecId,baseTemplate.configBaselineVersion)}catch{/* missing baseline */}}
 const entryMap=new Map<string,{domain:string;group:string;instance:string;capability:string;postaction:string;want:unknown}>()
 for(const entry of baseBaseline?.definition.entries??[])entryMap.set(entry.instance,{...entry})
 for(const row of p.rows){
  if(row.kind!=='config')continue
  const def=configInstanceDef(row.instance)
  const prev=entryMap.get(row.instance)
  const want=cardRecord(prev?.want)&&cardRecord(row.want)?{...prev!.want as Record<string,unknown>,...row.want as Record<string,unknown>}:row.want
  entryMap.set(row.instance,{domain:row.domain??prev?.domain??def?.domain??'inband',group:row.group??prev?.group??def?.group??'unknown',instance:row.instance,
   capability:row.capability??prev?.capability??def?.capability??'check_only',postaction:row.postaction??prev?.postaction??def?.postaction??'NONE',want})
 }
 const baseline=m.createConfigBaselineDraft({...(baseBaseline?{specId:baseBaseline.specId,baseVersion:baseBaseline.version}:{}),name:p.name,
  description:p.description??baseTemplate?.description??'对话内创建/更新运维组合模板',
  definition:{schema:'cluskit2-config-baseline/v1',entries:[...entryMap.values()]},
  source:{kind:'conversation_template_diff',...(baseTemplate?{baseTemplateId:baseTemplate.templateId,baseTemplateVersion:baseTemplate.version}:{}),...(p.objectRef?{objectRef:p.objectRef}:{})}})
 const basePerf=cardRecord(baseTemplate?.performanceBaseline)?{...baseTemplate.performanceBaseline}:{}
 const perfItems=Array.isArray(basePerf.items)?[...basePerf.items]:[]
 for(const row of p.rows){
  if(row.kind!=='perf')continue
  const want=cardRecord(row.want)?row.want:{}
  const threshold=Object.hasOwn(want,'threshold')?want.threshold:row.newValue
  const unit=typeof want.unit==='string'&&want.unit?want.unit:undefined
  const idx=perfItems.findIndex(item=>cardRecord(item)&&typeof item.metric==='string'&&item.metric.toUpperCase()===row.instance.toUpperCase())
  const item={metric:row.instance,label:row.label,threshold,baseline:threshold,...unit?{unit}:{},source:'conversation_template_diff'}
  if(idx>=0)perfItems[idx]={...perfItems[idx],...item}
  else perfItems.push(item)
 }
 const performanceBaseline={...basePerf,...(p.performanceBaseline?p.performanceBaseline:{}),...(perfItems.length?{items:perfItems}:{})}
 const defaultSwitches=typeof templates.defaultStageSwitches==='function'?templates.defaultStageSwitches():{outband:true,inband:true,benchmark:true}
 const switches=cardRecord(baseTemplate?.switches)&&Object.keys(baseTemplate.switches).length?baseTemplate.switches:{outband:defaultSwitches.outband,inband:defaultSwitches.inband,benchmark:defaultSwitches.benchmark}
 const template=m.createDebugBundleTemplateDraft({...(baseTemplate?{templateId:baseTemplate.templateId}:p.templateId?{templateId:p.templateId}:{}),name:p.name,
  description:p.description??baseTemplate?.description??'对话内创建/更新运维组合模板',configBaselineSpecId:baseline.specId,configBaselineVersion:baseline.version,performanceBaseline,switches})
 const savedBaseline=m.getConfigBaselineSpec(baseline.specId,baseline.version),savedTemplate=m.getDebugBundleTemplate(template.templateId,template.version)
 if(publish){
  const publishedBaseline=m.publishConfigBaselineDraft(savedBaseline.specId,savedBaseline.version)
  const publishedTemplate=m.publishDebugBundleTemplate(savedTemplate.templateId,savedTemplate.version)
  if(p.objectRef)m.bindAssetDebugTemplate({objectRef:p.objectRef,templateId:publishedTemplate.templateId,templateVersion:publishedTemplate.version})
  return {baseline:publishedBaseline,template:publishedTemplate}
 }
 return {baseline:savedBaseline,template:savedTemplate}
}
