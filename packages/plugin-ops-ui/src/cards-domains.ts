import {onceResultIn} from './dock-discovery.ts'
import {discoveryPreviewIn} from '@cluskit/plugin-ops-store'
import {providerReviewPin,providerReviewSchema,providerStateIn,publishProvider} from './benchmark-provider-review.ts'
import {loadBenchmarkDraft} from './benchmark-draft.ts'
import {benchmarkWorkProof,makeBenchmarkWork,benchmarkTaskIn,initialBenchmarkFacts,benchmarkReceiptFacts,actionFacts} from './benchmark-cards.ts'
import {deliveryServiceLabel} from './dock-contract.ts'
import {readDeliveryCard} from './delivery-cards.ts'
import {createHash} from 'node:crypto'
import {TaskControl,stampAssistantObjectIn,riskTier,assertTaskAssistantIn,assertLogicalSourceIn,assertAssistantDisplayIn} from '@cluskit/plugin-ops-store'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-cluster-ledger'
import type {} from '@cluskit/plugin-cluskit-ops'
import type {} from '@cluskit/plugin-rsi-eval'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-ops-store'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'
import {z} from 'zod'
import {fields,id,text} from './contract.ts'
import {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard} from './assistant-intake-cards.ts'
export {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard}
import {assertAssistant} from './policy.ts'

export const kinds={
 'cluskit.action.review':{title:'动作预演与批准',brief:'核对整组动作、目标和风险后逐次批准。',verbs:{confirm_action:{global:true,writes:true},confirm_action_final:{global:true,writes:true},reject_action:{global:true,writes:true}}},
 'cluskit.discovery.once':{title:'一次性资产发现确认',brief:'仅通过 SSH 只读发现列出的节点，不修改设备。纳管须另行确认。',verbs:{scan_once:{global:true,writes:true}}},
 'cluskit.discovery.review':{title:'发现设备纳管确认',brief:'确认纳管已核验的候选设备，或暂缓处理。',verbs:{admit_selected:{global:true,writes:true},defer:{global:true,writes:true}}},
 'cluskit.benchmark.preview':{title:'基准测试预演',brief:'核对资源、测项和预演摘要后再应用。',verbs:{publish_benchmark_provider:{global:true,writes:true},authorize_benchmark_work:{global:true,writes:true},approve_benchmark_work:{global:true,writes:true},approve_benchmark_work_final:{global:true,writes:true},reject_benchmark_work:{global:true,writes:true},request_revise:{global:true}}},
 'cluskit.pod.delivery_gate':{title:'POD 交付确认',brief:'签署资产台账验收；实际服务准入需另行核实。',verbs:{accept_only:{global:true,writes:true},activate_in_service:{global:true,writes:true}}},
 'cluskit.delivery.gate':{title:'交付确认',brief:'核对对象和实测依据后签署台账验收；实际服务准入需另行核实。',verbs:{accept_only:{global:true,writes:true}}},
 'cluskit.mcp.tool_review':{title:'MCP 工具审查',brief:'仅可授权已完成语义审核、且定义未变化的只读工具。',verbs:{rehandshake:{global:true,writes:true},save_authorized_tools:{global:true,writes:true}}},
 'cluskit.workspace.publish':{title:'工作区成果发布',brief:'核对待写文件、目标路径及已有文件摘要。',verbs:{confirm_publish:{global:true,writes:true},reject:{global:true,writes:true}}},
 'cluskit.chart.metric_view':{title:'运维查询与图表',brief:'读取已授权事项及原始结果的已知状态，不重新派发任务。',verbs:{refresh_snapshot:{global:true}}},
 'intake.gaps':{title:'立项前缺漏检查',brief:'缺 Cluskit2-MCP/只读授权或未绑模板，先补齐再立项。',verbs:{open_mcp_settings:{global:true},open_template_settings:{global:true},start_seed_flow:{global:true}}},
 'intake.template':{title:'模板选单',brief:'选择已有组合模板，或从标杆节点采集创建模板。',verbs:{choose_template:{global:true},edit_template:{global:true},seed_template:{global:true}}},
 'intake.batch_precheck':{title:'批量目标与 D-17 预检',brief:'逐台勾选剔除被物理锁占用的机器后立项。',verbs:{confirm_selection:{global:true,writes:true}}},
 'intake.seed_confirm':{title:'标杆采集确认',brief:'确认推荐健康节点与采集域/裕度后发起只读采集。',verbs:{confirm_seed:{global:true,writes:true}}},
 'intake.seed_review':{title:'回填草案审校与发布',brief:'异常/空值默认取消勾选；确认后生成基线与组合模板 v1。',verbs:{publish_seed:{global:true,writes:true},save_seed_draft:{global:true,writes:true}}},
 'intake.diff_actions':{title:'配置检查差异与下一步',brief:'只读差异可显式豁免并写审计；可更项先做只读预演与人工外部执行后复核门禁（含 REBOOT 门禁，不自动写设备）。',verbs:{waive_diff:{global:true,writes:true},preview_update:{global:true,writes:true},incident_ticket:{global:true,writes:true}}},
 'intake.dual_sync':{title:'历史卡已同步',brief:'长时任务完成：底端追加新结论，历史卡片已锁定。',verbs:{}},
} as const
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
   const taskId=id(fields(request,'taskId').taskId)
   const {digest}=ctx.cluskitDb.readTx(d=>discoveryPreviewIn(d,session,taskId))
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
   out.facts={steps:actionFacts(ctx,preview),expiresAt:preview.expiresAt,destructive:executions.some(raw=>z.record(z.string(),z.json()).parse(raw.binding).risk==='destructive'),confirmationPhase:review.confirmationPhase}
   if(['approve','reject','withdrawn'].includes(review.state))out.state='settled'
   else if(review.state==='stopped'||review.state==='expired'||preview.previewDigest!==p.digest||preview.expiresAt<=Date.now()||body.contractRevision!==task.current_contract_revision||body.controlRevision!==task.control_revision||body.bindingRevision!==binding?.revision)out.state='expired'
   else out.actions=task.control_intent==='run'?[review.confirmationPhase===1?'confirm_action_final':'confirm_action','reject_action']:['reject_action']
   break
  }
  case 'cluskit.discovery.once':{
   scopeTask(ctx,session,p.taskId)
   out.subject={taskId:p.taskId}
   const lease=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT l.settled_at,l.outcome_unknown,o.status,o.observation_count FROM discovery_scan_leases l JOIN discovery_occurrences o USING(lease_id) WHERE l.request_key=? AND l.generation=?`).get('once:'+p.taskId,generation))
   if(lease){
    out.state='settled'
    const result=ctx.cluskitDb.readTx(d=>onceResultIn(d,p.taskId))
    out.facts={summary:result?`发现已处理：候选 ${result.total} 台，已纳管 ${result.admitted} 台，暂缓 ${result.deferred} 台。`:lease.outcome_unknown||!lease.settled_at?'已登记扫描请求，尚无确定结果，请勿重复发送。':lease.status==='completed'?`发现回执：${lease.observation_count} 条观察记录，纳管须另行确认。`:'发现未成功，请核对调用回执。'}
    break
   }
   try{
    const pin=ctx.cluskitDb.readTx(d=>discoveryPreviewIn(d,session,p.taskId))
    if(pin.digest!==p.digest){out.state='expired';break}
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
   if(!quarantined&&generation===expectedGeneration&&d.items.some(c=>c.status==='admitted')){
    const next=ctx.cluskitOps.configurationAudit.admissionNextStep(p.batchId,generation)
    if(next)nextStep='首次纳管未自动发起配置核对。'+({
     review:!ctx.cluskitOps.configurationAudit.profiles.length?'当前没有配置只读版本来源。请先接入并审核来源。':
      '如需在身份复核后自动核对配置，须在复核前单独授权只读来源和基线。此卡片不授予读取权限。',
     source:'当前没有可用的已审核只读版本来源。请先核对来源配置和审核状态。',baseline:'请先发布配置基线。',
     identity:'请先复核目标身份和带内地址。',split:'每次最多选择 16 个目标，分批核对。',select:'核对配置须另行确认来源、基线版本和目标。此卡片不发起读取。',
    })[next]
   }
   if(nextStep)out.brief+=' '+nextStep
   out.facts={...nextStep?{nextStep}:{},candidates:d.items.slice(0,250).map(c=>({id:c.candidateId,...(c.forceEligible?{forceEligible:true}:c.reason==='mac_review_required'?{macBlocked:true}:{}),label:summary(c.displayName),state:c.status,reason:discoveryReason(c.status),assetRef:c.objectRef,...Object.fromEntries(['serial','uuid','mac','location','address'].flatMap(k=>{const v=d.hardware.get(c.candidateId)?.[k];return typeof v==='string'?[[k,summary(v)]]:[]}))})),total:d.items.length}
   if(d.items.every(c=>c.status==='admitted'||(c.status==='deferred'&&!c.forceEligible)))out.state='settled'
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
    else out.actions=[viewed.view.review.confirmationPhase===1?'approve_benchmark_work_final':'approve_benchmark_work','reject_benchmark_work']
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
   const current=readDeliveryCard(ctx,{taskId:p.taskId,targetRef:p.targetRef,scopeKind:p.scopeKind},generation)
   out.subject={taskId:p.taskId,assetRef:p.targetRef}
   out.facts=current.facts
   if(current.state.stage==='accepted'||current.state.stage==='activated')out.state='settled'
   else if(current.state.revision!==p.revision||current.preview.previewDigest!==p.digest)out.state='expired'
   else out.actions=current.preview.ready?['accept_only']:[]
   break
  }
  case 'cluskit.pod.delivery_gate':{
   scopeTask(ctx,session,p.taskId);const d=pod(ctx,p.taskId,p.podRef)
   out.subject={taskId:p.taskId,assetRef:p.podRef}
   const cover=ctx.cluskitOps.coverage(p.taskId)
   out.facts={name:summary(d.asset.display_name),assetState:String(d.asset.lifecycle_state),stage:d.stage,nhc:d.nhcEvidence,serviceAdmission:deliveryServiceLabel(d.stage),
    required:{passed:cover.required.passed,total:cover.required.total},planned:{passed:cover.planned.passed,total:cover.planned.total}}
   if(d.stage==='activated')out.state='settled'
   else if(d.revision!==p.revision||d.stage!==p.stage)out.state='expired'
   else out.actions=d.stage==='accepted'?[]:cover.ready?['accept_only']:[]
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
   try{const d=ctx.cluskitOps.configTemplates.seedingDraftFromObservation(p.objectRef);out.facts={objectRef:p.objectRef,sampledAt:d.sampledAt,source:d.source,candidates:d.candidates,anomalies:d.anomalies??[]} as unknown as ActionCardFields;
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
 }
 if(generation!==expectedGeneration&&out.state==='open')out.state='expired'
 if(quarantined&&out.state==='open')out.state='unavailable'
 if(out.state!=='open')out.actions=[]
 return out
}
export async function actOnCard(ctx:Context,session:string,p:Proof,verb:string,payload:ActionCardFields|undefined,snapshot:CardView,requestKey:string,generation:number){
 if(snapshot.action!==p.action||snapshot.state!=='open'||!snapshot.actions.includes(verb))throw Error('card_action_not_offered')
 switch(p.action){
  case 'cluskit.action.review':{
   fields(payload??{})
   const authority=ctx.cluskitDb.actionAuthority,task=scopeTask(ctx,session,p.taskId),review=authority?.review(session,p.reviewId),preview=review?.preview
   if(!authority||!preview||review.taskId!==p.taskId||preview.previewDigest!==p.digest)throw Error('action_preview_stale')
   const result=authority.decide({sessionId:session,taskId:p.taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:preview.bindingRevision,requestKey,
    reviewId:p.reviewId,previewDigest:p.digest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:verb==='reject_action'?'reject':'approve',
    ...verb==='reject_action'?{}:{confirmationPhase:verb==='confirm_action_final'?2 as const:1 as const}})
   return result.decision==='confirm_required'?'confirm_required':result.decision==='approve'?'approved':'rejected'
  }
  case 'cluskit.discovery.once':{
   fields(payload??{})
   if(verb!=='scan_once')throw Error('card_action_not_offered')
   ctx.cluskitLedger.discovery.scanOnce(session,p.taskId,p.digest,generation)
   return 'applied'
  }
  case 'cluskit.discovery.review':{
   const q=fields(payload??{},'candidateIds','reason','force')
   const force=z.boolean().optional().parse(q.force)
   if(force&&(verb!=='admit_selected'||q.reason===undefined))throw Error('card_scope_denied')
   const ids=z.array(ID).min(1).max(250).parse(q.candidateIds)
   if(new Set(ids).size!==ids.length)throw Error('card_selection_required')
   const visible=z.array(z.object({id:ID,state:z.string(),forceEligible:z.boolean().optional()})).parse(snapshot.facts.candidates)
   if(ids.some(i=>!visible.some(c=>c.id===i&&(verb==='defer'?c.state!=='admitted':c.state==='ready'||(force&&c.forceEligible)))))throw Error('card_scope_denied')
   const reason=q.reason===undefined?(verb==='defer'?'用户暂缓选定候选':'用户确认纳管选定候选'):text(q.reason,500)
   const r={batchId:p.batchId,previewDigest:p.digest,candidateIds:ids,requestKey,reason}
   if(verb==='admit_selected')ctx.cluskitLedger.identity.admitBatch(force?{...r,force}:r)
   else ctx.cluskitLedger.identity.deferBatch(r)
   return 'applied'
  }
  case 'cluskit.benchmark.preview':{
   if(verb==='publish_benchmark_provider'){await publishProvider(ctx,session,p,generation,requestKey,payload);return 'refreshed'}
   fields(payload??{})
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
   const result=authority.approveBenchmarkWork({...receipt.ownerCAS,requestKey,domainPreviewId:receipt.domainPreviewId,domainDigest:receipt.domainDigest,actionRefs:receipt.actionPreview.actions,
    decision:verb==='reject_benchmark_work'?'reject':'approve',...verb==='reject_benchmark_work'?{}:{confirmationPhase:verb==='approve_benchmark_work_final'?2 as const:1 as const}})
   return result.decision==='confirm_required'?'confirm_required':result.decision==='approve'?'approved':'rejected'
  }
  case 'cluskit.delivery.gate':{
   fields(payload??{})
   const result=ctx.cluskitOps.delivery.accept({targetRef:p.targetRef,scopeKind:p.scopeKind,taskId:p.taskId,revision:p.revision,requestKey,previewDigest:p.digest,expectedGeneration:generation})
   return result.stage==='accepted'?'applied':'requires_review'
  }
  case 'cluskit.pod.delivery_gate':{
   fields(payload??{})
   const q={podRef:p.podRef,taskId:p.taskId,revision:p.revision,requestKey,expectedGeneration:generation}
   if(verb==='accept_only'){
    const result=ctx.cluskitOps.pod.accept(q)
    return result.stage==='accepted'?'applied':'requires_review'
   }
   const result=await ctx.cluskitOps.pod.activate(q)
   return result.stage==='activated'?'applied':'requires_review'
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
   if(verb==='preview_update'){fields(payload??{});ctx.cluskitOps.configTemplates.createUpdateGate({objectRef:p.objectRef,requestKey});return 'applied'}
   if(verb==='incident_ticket'){fields(payload??{});ctx.cluskitOps.incidents.create({targetRef:p.objectRef,requestKey,expectedGeneration:generation});return 'applied'}
   throw Error('card_action_not_offered')
  }
  case 'intake.dual_sync':fields(payload??{});return 'refreshed'
 }
}
