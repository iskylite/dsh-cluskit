import {z} from 'zod'
import type {Context} from '@deepseek-ai/cordis'
import type {SQLOutputValue} from 'node:sqlite'
import {assertAssistantDisplayIn,assertTaskAssistantIn,foldNodeset,type ActionPreview,type BenchmarkWorkPreview} from '@cluskit/plugin-ops-store'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'

const id=z.string().min(1).max(250),rev=z.number().int().nonnegative()
export const benchmarkWorkProof=z.strictObject({protocol:z.literal(2),requestKey:id,owner:z.strictObject({sessionId:id,taskId:id,expectedTaskRevision:rev,expectedControlRevision:rev,expectedBindingRevision:rev}),domainRevision:rev,domainControlRevision:rev,planRevision:rev})
export type BenchmarkCardWork=z.infer<typeof benchmarkWorkProof>
const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{}
const array=(v:unknown):Record<string,unknown>[]=>Array.isArray(v)?v.map(obj):[]
const label=(v:unknown)=>String(v??'').replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,180)
export function benchmarkTaskIn(ctx:Context,sessionId:string,taskId:string):Record<string,SQLOutputValue>{return ctx.cluskitDb.readTx(d=>{
 assertAssistantDisplayIn(d,sessionId)
 const row=d.prepare("SELECT * FROM tasks WHERE id=? AND task_kind='benchmark'").get(taskId)
 if(!row)throw Error('domain_task_adoption_required')
 try{assertTaskAssistantIn(d,sessionId,taskId)}catch{if(row.session_id!==sessionId)throw Error('domain_task_adoption_required')}
 return row
})}
export function makeBenchmarkWork(ctx:Context,sessionId:string,taskId:string,digest:string,input:unknown,hash:(value:unknown)=>string):BenchmarkCardWork {
 const task=benchmarkTaskIn(ctx,sessionId,taskId)
 return ctx.cluskitDb.readTx(d=>{
  const binding=assertAssistantDisplayIn(d,sessionId),runs=d.prepare('SELECT revision,control_revision FROM benchmark_runs WHERE task_id=?').all(taskId)
  if(runs.length>1)throw Error('ambiguous_benchmark_run')
  const plan=d.prepare('SELECT head_revision FROM action_plans WHERE task_id=?').get(taskId)
  const owner={sessionId,taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:binding.revision},domainRevision=Number(runs[0]?.revision??0),domainControlRevision=Number(runs[0]?.control_revision??0),planRevision=Number(plan?.head_revision??0)
  return {protocol:2,requestKey:'benchmark-card:'+hash([binding.assistantId,binding.revision,owner,domainRevision,domainControlRevision,planRevision,digest,input]),owner,domainRevision,domainControlRevision,planRevision}
 })
}
export function assetLabels(ctx:Context,refs:readonly string[]){return ctx.cluskitDb.readTx(d=>new Map(refs.map(ref=>[ref,label(d.prepare('SELECT display_name FROM ops_assets WHERE object_ref=?').get(ref)?.display_name)||'未命名资产'])))}
export function effectLabel(value:unknown){
 if(typeof value==='string')return label(value)
 const effect=obj(value)
 if(effect.kind==='execution_completed')return '完成本次执行；质量与交付另行核对。'
 if(effect.kind==='benchmark_measurement')return '采集本次基准测量结果，按原始证据核验指标。'
 return '按本次参数执行指定动作，并独立核对实际变化。'
}
export function actionFacts(ctx:Context,preview:ActionPreview):ActionCardFields[string][] {
 const body=obj(preview.body),edges=array(body.steps),order=new Map(edges.map((edge,index)=>[String(edge.hostStepId),index+1]))
 return array(body.executions).map((raw,index)=>{
  const proposal=obj(raw.proposal),definition=obj(raw.binding),targets=array(obj(raw.targets).targets).map(t=>String(t.objectRef)),names=assetLabels(ctx,targets)
  const displayNames=targets.map(ref=>names.get(ref)??'未命名资产')
  const folded=targets.length>8?foldNodeset(displayNames):undefined
  return {name:label(proposal.action),action:label(proposal.action),targets:folded?[folded]:displayNames,...(folded?{nodeset:folded,targetCount:targets.length}:{}),auditTargets:targets.length>64?targets.slice(0,64):targets,risk:String(definition.risk??'write'),
   expectedEffect:effectLabel(proposal.expectedEffect),auditExpectedEffect:JSON.stringify(proposal.expectedEffect),args:JSON.stringify(raw.args),arguments:JSON.stringify(raw.args),
   dependsOn:Array.isArray(edges[index]?.dependsOn)?(edges[index]!.dependsOn as unknown[]).map(dep=>order.get(String(dep))??0):[],
   verification:'须按原始测量证据核验，作业退出不等于质量通过。',rollback:'当前适配器未接入自动回滚。'}
 })
}
export function benchmarkReceiptFacts(ctx:Context,sessionId:string,receipt:BenchmarkWorkPreview):{view:ReturnType<NonNullable<Context['cluskitDb']['actionAuthority']>['benchmarkWorkView']>;facts:ActionCardFields}{
 const authority=ctx.cluskitDb.actionAuthority
 if(!authority)throw Error('action_authority_unavailable')
 const view=authority.benchmarkWorkView({sessionId,domainPreviewId:receipt.domainPreviewId}),command=obj(view.snapshot.command),rawSteps=array(command.steps),order=new Map(rawSteps.map((step,index)=>[String(step.stepId),index+1])),unsupported=new Map(view.snapshot.unsupportedSteps.map(step=>[step.stepId,step.reason]))
 const steps=rawSteps.map((raw,index)=>{
  const params=obj(raw.params),spec=obj(params.spec),intent=obj(params.intent),refs=array(intent.targets).flatMap(target=>[String(target.objectRef),...Array.isArray(target.deviceRefs)?target.deviceRefs.map(String):[]]),names=assetLabels(ctx,refs)
  const automatic=view.snapshot.steps.find(step=>step.stepId===raw.stepId),reason=unsupported.get(String(raw.stepId))
  return {name:label(spec.id??raw.stepId),targets:refs.map(ref=>names.get(ref)??'未命名资产'),auditTargets:refs,supported:!!automatic,
   ...reason?{reason:reason==='benchmark_manual_only'?'保留为人工或待接入测项，不能计入自动成功。':'当前适配器未接入该对象或测项，不能计入自动成功。'}:{},
   args:JSON.stringify(params.args),risk:'destructive',dependsOn:automatic?.dependsOn.map(dep=>order.get(dep)??0)??[],
   expectedEffect:'采集该测项的真实测量结果。',verification:'须保留原件并核对必需覆盖；未测与缺失项不会补成通过。',mandatory:spec.mandatory===true,position:index+1}
 })
 const actions=actionFacts(ctx,receipt.actionPreview)
 const counts=ctx.cluskitDb.readTx(d=>({required:Number(d.prepare('SELECT count(*) n FROM benchmark_plan_cells WHERE run_id=? AND mandatory=1').get(receipt.runId)!.n),scopeNodes:view.snapshot.scopeObjectRefs.filter(ref=>d.prepare("SELECT 1 FROM ops_assets WHERE object_ref=? AND kind='node'").get(ref)).length}))
 return {view,facts:{protocol:2,domainReady:true,profile:label(command.profileId),version:typeof command.profileVersion==='number'?command.profileVersion:0,
  ...counts,steps,actionSteps:actions,destructive:actions.some(item=>obj(item).risk==='destructive'),confirmationPhase:view.review.confirmationPhase,
  digest:receipt.domainDigest,domainPreviewId:receipt.domainPreviewId,runId:receipt.runId} satisfies ActionCardFields}
}

/** Full domain cells before authorization, including cells that this adapter
 * cannot execute. This is a read-only preview, not a Work/Action mandate. */
export function initialBenchmarkFacts(ctx:Context,sessionId:string,taskId:string,input:Record<string,unknown>):ActionCardFields {
 benchmarkTaskIn(ctx,sessionId,taskId)
 const rows=ctx.cluskitDb.readTx(d=>({run:d.prepare('SELECT * FROM benchmark_runs WHERE task_id=?').get(taskId),steps:d.prepare('SELECT s.* FROM benchmark_steps s JOIN benchmark_runs r USING(run_id) WHERE r.task_id=? ORDER BY s.rowid LIMIT 256').all(taskId)}))
 let profile='',version=0,required=0,specs:Record<string,unknown>[]=[],bindings:Record<string,unknown>[]=[],edits:Record<string,unknown>[]=[]
 if(rows.run){
  profile=String(rows.run.profile_id);version=Number(rows.run.profile_version)
  required=ctx.cluskitDb.readTx(d=>Number(d.prepare('SELECT count(*) n FROM benchmark_plan_cells WHERE run_id=? AND mandatory=1').get(String(rows.run!.run_id))!.n))
  specs=rows.steps.map(row=>({...obj(obj(JSON.parse(String(row.params_json))).spec),stepId:String(row.step_id),params:JSON.parse(String(row.params_json))}))
  edits=array(obj(input.revision).stepEdits)
 }else{
  const admission=obj(input.admission),fresh=ctx.cluskitOps.revisions.previewAdmission(admission as unknown as Parameters<Context['cluskitOps']['revisions']['previewAdmission']>[0])
  profile=fresh.binding.profileId;version=fresh.binding.version;required=fresh.required
  const detail=ctx.cluskitOps.profiles.profileDetail({profileId:profile,version})
  specs=detail.spec.steps as unknown as Record<string,unknown>[];bindings=array(admission.bindings)
 }
 const positions=new Map(specs.flatMap((spec,index)=>[[String(spec.id),index+1],[String(spec.stepId??spec.id),index+1]] as [string,number][]))
 const steps=specs.map(spec=>{
  const params=obj(spec.params),intent=obj(params.intent),bound=bindings.find(binding=>binding.stepName===spec.id),targets=array(bound?.targets??intent.targets),refs=targets.flatMap(target=>[String(target.objectRef),...Array.isArray(target.deviceRefs)?target.deviceRefs.map(String):[]]),names=assetLabels(ctx,refs)
  const edit=edits.find(edit=>edit.stepId===spec.stepId),args={...obj(params.args??spec.args),...obj(edit?.args)},supported=spec.scopeKind==='node'&&spec.verification==='auto_verifiable'&&targets.every(target=>!Array.isArray(target.deviceRefs)||target.deviceRefs.length===0)
  return {name:label(spec.id??spec.stepId),targets:refs.map(ref=>names.get(ref)??'未命名资产'),auditTargets:refs,args:JSON.stringify(args),risk:'destructive',supported,
   ...supported?{}:{reason:'保留为人工或待接入测项，不会计入自动执行成功。'},dependsOn:Array.isArray(spec.dependsOn)?spec.dependsOn.map(dep=>positions.get(String(dep))??0):[],
   expectedEffect:'采集该测项的真实测量结果。',verification:'须按原始测量证据核验，作业退出不等于质量通过。',mandatory:spec.mandatory===true}
 })
 const refs=[...new Set(steps.flatMap(step=>step.auditTargets))],scopeNodes=ctx.cluskitDb.readTx(d=>refs.filter(ref=>d.prepare("SELECT 1 FROM ops_assets WHERE object_ref=? AND kind='node'").get(ref)).length)
 return {protocol:2,domainReady:false,profile,version,required,scopeNodes,steps,destructive:true,confirmationPhase:0}
}
