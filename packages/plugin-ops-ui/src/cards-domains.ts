import {loadBenchmarkDraft} from './benchmark-draft.ts'
import {riskTier} from '@cluskit/plugin-ops-store'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-cluster-ledger'
import type {} from '@cluskit/plugin-cluskit-ops'
import type {} from '@cluskit/plugin-rsi-eval'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-ops-store'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'
import {z} from 'zod'
import {fields,id,text} from './contract.ts'
import {assertAssistant} from './policy.ts'

export const kinds={
 'cluskit.discovery.review':{title:'发现候选复核',brief:'确认纳管已核验的候选设备，或暂缓处理。',verbs:{admit_selected:{global:true,writes:true},defer:{global:true,writes:true}}},
 'cluskit.benchmark.preview':{title:'基准测试预演',brief:'核对资源、测项和预演摘要后再应用。',verbs:{lock_and_start:{global:true,writes:true},request_revise:{global:true}}},
 'cluskit.pod.delivery_gate':{title:'POD 交付确认',brief:'验收签署与上线分别确认，上线仍需独立复检。',verbs:{accept_only:{global:true,writes:true},activate_in_service:{global:true,writes:true}}},
 'cluskit.mcp.tool_review':{title:'MCP 工具审查',brief:'仅可授权服务端明确证明为只读、且定义未变化的工具。',verbs:{rehandshake:{global:true,writes:true},save_authorized_tools:{global:true,writes:true}}},
 'cluskit.workspace.publish':{title:'工作区成果发布',brief:'核对待写文件、目标路径及已有文件摘要。',verbs:{confirm_publish:{global:true,writes:true},reject:{global:true,writes:true}}},
 'cluskit.chart.metric_view':{title:'运维查询与图表',brief:'读取已授权事项及原始结果的已知状态，不重新派发任务。',verbs:{refresh_snapshot:{global:true}}},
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
const benchInput=z.union([z.strictObject({admission}),z.strictObject({revision}),z.strictObject({draftId:ID})])
export const proof=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('cluskit.discovery.review'),batchId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.benchmark.preview'),input:benchInput,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.pod.delivery_gate'),taskId:ID,podRef:ID,revision:Rev,stage:z.enum(['debugging','accepted','review_required','activated'])}),
 z.strictObject({action:z.literal('cluskit.mcp.tool_review'),connectionId:ID,revision:Rev,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.workspace.publish'),publicationId:ID,digest:SHA}),
 z.strictObject({action:z.literal('cluskit.chart.metric_view'),taskId:ID,operationId:ID.optional()}),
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
  const r=d.prepare(`SELECT t.id,t.status,t.title,t.revision FROM tasks t WHERE t.id=? AND t.session_id=?`).get(taskId,session)
  if(!r)throw Error('card_scope_denied')
  return r
 })
}
function discovery(ctx:Context,id:string,generation:number){
 const lease=ctx.cluskitDb.readTx(d=>d.prepare('SELECT generation,settled_at,outcome_unknown,remote_scan_id FROM discovery_scan_leases WHERE lease_id=?').get(id))
 if(!lease||lease.generation!==generation||typeof lease.settled_at!=='number'||lease.outcome_unknown!==0||!lease.remote_scan_id)throw Error('card_discovery_receipt_required')
 const batch=ctx.cluskitLedger.identity.previewBatch(id)
 const hardware=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT candidate_id,(SELECT a.display_name FROM asset_topology_relations r JOIN ops_assets a ON a.object_ref=r.parent_ref WHERE r.child_ref=c.admitted_asset_ref AND r.relation_category='location' ORDER BY r.relation_id LIMIT 1) location,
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
 FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id WHERE p.id=? AND b.session_id=?`).get(pid,session))
 if(!p)throw Error('card_publication_unavailable')
 scopeTask(ctx,session,String(p.task_id))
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
  const data=tools.map(t=>({name:String(t.tool_name),digest:String(t.definition_digest),allowed:!t.schema_error, risk:riskTier({toolName:String(t.tool_name),readOnlyHint:t.read_only_hint===1,destructiveHint:t.destructive_hint===1}),
   authorized:t.authorized===1&&t.authorized_at_revision===c.revision&&t.authorized_digest===t.definition_digest,epoch:Number(t.authorization_epoch??0)}))
  return {revision:Number(c.revision),name:summary(c.name),state:String(c.handshake_state),tools:data}
 })
}
function catalogFacts(c:ReturnType<typeof catalog>){return {revision:c.revision,state:c.state,tools:c.tools.map(({name,digest,allowed,risk})=>({name,digest,allowed,risk}))}}
function discoveryReason(status:string){
 if(status==='conflict')return '硬件身份有冲突，不能直接纳管。'
 if(status==='deferred')return '尚待复核，或已暂缓处理。'
 return ''
}
const benchTask=(q:Exclude<z.infer<typeof benchInput>,{draftId:string}>)=>'admission'in q?q.admission.taskId:q.revision.taskId
// Only the bounded, approved domain fields are signed; no arbitrary command, URI, credential, or title travels inside a card.
export async function makeProof(ctx:Context,session:string,action:CardAction,request:Record<string,unknown>,hash:(v:unknown)=>string):Promise<Proof>{
 const {generation,quarantined}=checks(ctx,session);if(quarantined)throw Error('recovery_quarantine')
 switch(action){
  case 'cluskit.discovery.review':{
   const q=fields(request,'batchId'),p=discovery(ctx,id(q.batchId),generation)
   return {action,batchId:p.batchId,digest:p.previewDigest}
  }
  case 'cluskit.benchmark.preview':{
   const input=benchInput.parse(request)
   if('draftId'in input){
    const draft=ctx.cluskitDb.readTx(d=>loadBenchmarkDraft(d,session,generation,input.draftId,false))
    // The card reports the confirmed snapshot, never silently rebases it.
    // cardSnapshot marks subsequent inventory/availability drift non-actionable.
    return {action,input,digest:draft.digest}
   }
   const taskId=benchTask(input);scopeTask(ctx,session,taskId)
   const p='admission'in input?await ctx.cluskitOps.previewAdmission(input.admission as Admission):
    ctx.cluskitOps.revisions.previewRevision(input.revision as Revision)
   return {action,input,digest:p.snapshotDigest}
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
 }
}
export async function cardSnapshot(ctx:Context,session:string,p:Proof,expectedGeneration:number,hash:(v:unknown)=>string):Promise<CardView>{
 const {generation,quarantined}=checks(ctx,session)
 const kind=kinds[p.action]
 const out:CardView={action:p.action,title:kind.title,brief:kind.brief,state:'open',actions:Object.keys(kind.verbs),subject:{},facts:{}}
 switch(p.action){
  case 'cluskit.discovery.review':{
   const d=discovery(ctx,p.batchId,generation)
   out.subject={batchId:p.batchId}
   out.facts={candidates:d.items.slice(0,250).map(c=>({id:c.candidateId,label:summary(c.displayName),state:c.status,reason:discoveryReason(c.status),assetRef:c.objectRef,...Object.fromEntries(['serial','uuid','mac','location'].flatMap(k=>{const v=d.hardware.get(c.candidateId)?.[k];return typeof v==='string'?[[k,summary(v)]]:[]}))})),total:d.items.length}
   if(d.items.every(c=>c.status==='admitted'||c.status==='deferred'))out.state='settled'
   else if(d.previewDigest!==p.digest)out.state='expired'
   break
  }
  case 'cluskit.benchmark.preview':{
   const q=p.input
   const draft='draftId'in q?ctx.cluskitDb.readTx(d=>loadBenchmarkDraft(d,session,expectedGeneration,q.draftId,false)):null
   if(draft&&draft.digest!==p.digest)throw Error('stale_benchmark_admission_preview')
   const src='draftId'in q?{admission:draft!.input}:q
   const taskId=benchTask(src),t=scopeTask(ctx,session,taskId)
   out.subject={taskId}
   if('admission'in src){
    const input=src.admission as Admission
    out.subject.assetRef=input.targetRef
    const existing=ctx.cluskitDb.readTx(d=>d.prepare('SELECT run_id FROM benchmark_runs WHERE task_id=?').get(taskId))
    if(existing){out.state='settled';out.facts={runId:String(existing.run_id),status:String(t.status)};break}
    if(draft&&!draft.routeCurrent){out.state='expired';out.facts={reason:'已核验的执行端发生变化，请重新提议。'};break}
    try{
     let fresh:ReturnType<Context['cluskitOps']['revisions']['previewAdmission']>
     try{fresh=ctx.cluskitOps.revisions.previewAdmission(input)}
     catch(e){
      // A reopened desktop may have no warm adapter. Check capabilities, not
      // dispatch, before reporting that the still-valid preview is unavailable.
      if(!draft||!(e instanceof Error)||e.message!=='benchmark_adapter_unavailable')throw e
      fresh=await ctx.cluskitOps.previewAdmission(input)
     }
     out.facts={profile:fresh.binding.profileId,version:fresh.binding.version,required:fresh.required,
      scopeNodes:fresh.binding.members.length,
      nodes:new Set(fresh.steps.flatMap(s=>s.targets.map(n=>n.objectRef))).size,
      devices:new Set(fresh.steps.flatMap(s=>s.targets.flatMap(n=>n.deviceRefs))).size,
      steps:fresh.steps.map(s=>({name:s.stepName,targets:s.targets.length})),digest:fresh.snapshotDigest}
     if(fresh.snapshotDigest!==p.digest)out.state='expired'
    }catch{out.state='unavailable';out.facts={reason:'资源占用、连接或测试条件已变化，请重新预演。'}}
   }else{
    try{
     const fresh=ctx.cluskitOps.revisions.previewRevision(src.revision as Revision)
     out.facts={runId:src.revision.runId,digest:fresh.snapshotDigest,steps:src.revision.stepEdits.map(s=>({name:s.stepId}))}
     if(fresh.snapshotDigest!==p.digest)out.state='expired'
    }catch{out.state='unavailable';out.facts={reason:'当前待修订步骤不可用，请重新预演。'}}
   }
   break
  }
  case 'cluskit.pod.delivery_gate':{
   scopeTask(ctx,session,p.taskId);const d=pod(ctx,p.taskId,p.podRef)
   out.subject={taskId:p.taskId,assetRef:p.podRef}
   const cover=ctx.cluskitOps.coverage(p.taskId)
   out.facts={name:summary(d.asset.display_name),assetState:String(d.asset.lifecycle_state),stage:d.stage,nhc:d.nhcEvidence,
    required:{passed:cover.required.passed,total:cover.required.total},planned:{passed:cover.planned.passed,total:cover.planned.total}}
   if(d.stage==='activated')out.state='settled'
   else if(d.revision!==p.revision||d.stage!==p.stage)out.state='expired'
   else out.actions=d.stage==='accepted'?['activate_in_service']:cover.ready?['accept_only']:[]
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
 }
 if(generation!==expectedGeneration&&out.state==='open')out.state='expired'
 if(quarantined&&out.state==='open')out.state='unavailable'
 if(out.state!=='open')out.actions=[]
 return out
}
export async function actOnCard(ctx:Context,session:string,p:Proof,verb:string,payload:ActionCardFields|undefined,snapshot:CardView,requestKey:string,generation:number){
 if(snapshot.action!==p.action||snapshot.state!=='open'||!snapshot.actions.includes(verb))throw Error('card_action_not_offered')
 switch(p.action){
  case 'cluskit.discovery.review':{
   const q=fields(payload??{},'candidateIds','reason')
   const ids=z.array(ID).min(1).max(250).parse(q.candidateIds)
   if(new Set(ids).size!==ids.length)throw Error('card_selection_required')
   const visible=z.array(z.object({id:ID,state:z.string()})).parse(snapshot.facts.candidates)
   if(ids.some(i=>!visible.some(c=>c.id===i&&(verb==='defer'?c.state!=='admitted':c.state==='ready'))))throw Error('card_scope_denied')
   const reason=q.reason===undefined?(verb==='defer'?'用户暂缓选定候选':'用户确认纳管选定候选'):text(q.reason,500)
   const r={batchId:p.batchId,previewDigest:p.digest,candidateIds:ids,requestKey,reason}
   if(verb==='admit_selected')ctx.cluskitLedger.identity.admitBatch(r)
   else ctx.cluskitLedger.identity.deferBatch(r)
   return 'applied'
  }
  case 'cluskit.benchmark.preview':{
   if(verb==='request_revise'){fields(payload??{});return 'revising'} // the user edits a new draft, no provider from this verb
   fields(payload??{})
   if('draftId'in p.input){
    const draftId=p.input.draftId
    const read=(d:Parameters<typeof loadBenchmarkDraft>[0])=>{
     const row=loadBenchmarkDraft(d,session,generation,draftId)
     if(row.digest!==p.digest)throw Error('stale_benchmark_admission_preview')
     return row
    }
    const draft=ctx.cluskitDb.readTx(read)
    await ctx.cluskitOps.admit({...draft.input,snapshotDigest:p.digest,requestKey:'benchmark-card:'+draftId},d=>{read(d)})
   }else if('admission'in p.input)await ctx.cluskitOps.admit({...p.input.admission as Admission,snapshotDigest:p.digest,requestKey})
   else ctx.cluskitOps.revisions.reviseAccepted({...p.input.revision as Revision,snapshotDigest:p.digest,requestKey})
   return 'applied'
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
   ctx.opsMcp.saveToolScope({connectionId:p.connectionId,revision:p.revision,toolName,digest,authorized:q.authorized,ordinary:false,mode:tool.risk==='read'?'read_only':'confirmed'})
   return 'applied'
  }
  case 'cluskit.workspace.publish':{
   fields(payload??{})
   const v=publication(ctx,session,p.publicationId)
   if(verb==='reject')ctx.rsiEval.workspace.rejectPublication({sessionId:session,publicationId:p.publicationId,previewDigest:p.digest})
   else await ctx.rsiEval.workspace.confirmPublication({sessionId:session,publicationId:p.publicationId,previewDigest:p.digest,expectedOldSha256:v.old})
   return verb==='reject'?'rejected':'applied'
  }
  case 'cluskit.chart.metric_view': fields(payload??{});return 'refreshed'
 }
}
