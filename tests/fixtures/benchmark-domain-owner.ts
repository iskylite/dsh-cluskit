import {randomUUID} from 'node:crypto'
import {ActionAuthority,AssistantIdentity,TaskControl,acquireRuntimeOwner,type ActionBindingDefinition,type BenchmarkWorkPreview,type BenchmarkWorkRequest,type OpsDatabase} from '../../packages/plugin-ops-store/src/index.ts'
import {ActionRuntime} from '../../packages/plugin-cluskit-ops/src/action-runtime.ts'
import {benchmarkActionAdapter,configuredBenchmarkDefinition} from '../../packages/plugin-cluskit-ops/src/benchmark-action-adapter.ts'
import {benchmarkActionDomain} from '../../packages/plugin-cluskit-ops/src/benchmark-domain.ts'
import {ledgerActionTargets,validateActionReservation} from '../../packages/plugin-cluskit-ops/src/action-targets.ts'
import {BenchmarkRevisions,type AdmissionInput} from '../../packages/plugin-cluskit-ops/src/revisions.ts'
import type {BenchmarkAdapterCapacity} from '../../packages/plugin-cluskit-ops/src/preflight.ts'
import type {CluskitPool} from '../../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import type {PreparedAction} from '../../packages/plugin-cluskit-ops/src/action-adapter.ts'
import {coverageReport} from '../../packages/plugin-cluskit-ops/src/coverage.ts'

/** This fixture simulates an explicit authenticated owner typed command via
 * the real public Store APIs. It does not claim to test a browser click. */
export async function benchmarkDomainOwner(db:OpsDatabase,home:string,pool:CluskitPool,capacity:()=>BenchmarkAdapterCapacity,clock:{now:()=>number}={now:Date.now}){
 const identity=new AssistantIdentity(db),sessionId='owner-session'
 if(!identity.current())identity.bind(sessionId)
 const owner=acquireRuntimeOwner(home,'embedded'),authority=new ActionAuthority(db,owner,()=>clock.now()),effects=new ActionRuntime(authority),
  revisions=new BenchmarkRevisions(db,capacity,{now:()=>clock.now()}),adapter=benchmarkActionAdapter(pool,authority)
 try{
 const hook:{beforeStart?:(prepared:PreparedAction)=>void}={}
 effects.registerAdapter({...adapter,prepare:async(frozen,signal)=>{
  const prepared=await adapter.prepare(frozen,signal)
  return {...prepared,start:permit=>{hook.beforeStart?.(prepared);return prepared.start(permit)}}
 }})
 const offTargets=authority.registerTargetResolver(ledgerActionTargets(()=>clock.now())),offReservation=authority.registerReservationValidator(validateActionReservation),
  offDomain=authority.registerBenchmarkDomain(benchmarkActionDomain(db,revisions,capacity,()=>clock.now()))
 const definition=configuredBenchmarkDefinition(pool,'domain.native_benchmark')
 authority.reviewBinding({sessionId,expectedBindingRevision:1,expectedRevision:0,requestKey:'benchmark-domain-binding',definition})
 const cas=(taskId:string,requestKey=randomUUID())=>{const task=db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId))!;return {sessionId,taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:identity.current()!.revision,requestKey}}
 function preview(input:AdmissionInput){
  const snapshot=revisions.previewAdmission(input)
  return authority.previewBenchmarkWork({...cas(input.taskId),request:{kind:'admission',input:input as unknown as BenchmarkWorkRequest['request'],snapshotDigest:snapshot.snapshotDigest},expectedDomainRevision:0,expectedDomainControlRevision:0,issuer:{kind:'typed_command'},expectedPlanRevision:0})
 }
 function rePreview(taskId:string){
  const run=db.readTx(d=>d.prepare('SELECT run_id,revision,control_revision FROM benchmark_runs WHERE task_id=?').get(taskId))!,plan=db.readTx(d=>d.prepare('SELECT head_revision FROM action_plans WHERE task_id=?').get(taskId))
  return authority.previewBenchmarkWork({...cas(taskId),runId:String(run.run_id),request:{kind:'existing'},expectedDomainRevision:Number(run.revision),expectedDomainControlRevision:Number(run.control_revision),issuer:{kind:'typed_command'},expectedPlanRevision:Number(plan?.head_revision??0)})
 }
 function approve(preview:BenchmarkWorkPreview){
  const request={...cas(preview.ownerCAS.taskId),domainPreviewId:preview.domainPreviewId,domainDigest:preview.domainDigest,actionRefs:preview.actionPreview.actions,decision:'approve' as const}
  const first=authority.approveBenchmarkWork({...request,confirmationPhase:1})
  if(first.decision!=='confirm_required')throw Error('fixture_expected_confirmation')
  return authority.approveBenchmarkWork({...request,requestKey:randomUUID(),confirmationPhase:2})
 }
 const mandateFor=(taskId:string,stepId:string)=>db.readTx(d=>{
  const rows=d.prepare('SELECT m.mandate_id,m.body_json FROM action_mandates m JOIN action_reviews r USING(review_id) WHERE r.task_id=? ORDER BY m.rowid DESC').all(taskId)
  for(const row of rows){const body=JSON.parse(String(row.body_json)) as {actionRef:{stepExecutionId:string};executions:{domain?:{stepId:string};actionRef:{stepExecutionId:string}}[]};if(body.executions.some(e=>e.domain?.stepId===stepId&&e.actionRef.stepExecutionId===body.actionRef.stepExecutionId))return String(row.mandate_id)}
  throw Error('fixture_mandate_missing')
 })
 async function dispatch(taskId:string,stepId:string){return effects.dispatch(mandateFor(taskId,stepId))}
 function verify(taskId:string){
  const run=db.readTx(d=>d.prepare('SELECT target_ref FROM benchmark_runs WHERE task_id=?').get(taskId))!,report=db.readTx(d=>coverageReport(d,{taskId,targetRef:String(run.target_ref),now:clock.now()})),
   root=db.readTx(d=>d.prepare('SELECT reservation_id FROM action_reservations r JOIN action_plans p USING(plan_id) WHERE p.task_id=?').get(taskId))!
  return authority.releaseReservation({...cas(taskId),reservationId:String(root.reservation_id),evidenceRefs:['benchmark-coverage:'+report.basisDigest]})
 }
 function handoff(taskId:string){
  const tasks=new TaskControl(db),t=cas(taskId);tasks.control(taskId,'pause',t.expectedControlRevision,'明确接任本次未完成领域验证责任')
  const root=db.readTx(d=>d.prepare('SELECT reservation_id FROM action_reservations r JOIN action_plans p USING(plan_id) WHERE p.task_id=?').get(taskId))!
  const receipt=authority.handoffReservation({...cas(taskId),reservationId:String(root.reservation_id),reason:'测试 owner 明确接任未完成领域验证责任，不声明指标通过',acceptUnfinishedResponsibility:true})
  tasks.control(taskId,'run',cas(taskId).expectedControlRevision,'继续保留领域质量验收义务')
  return receipt
 }
 return {owner,authority,effects,revisions,clock,hook,cas,preview,rePreview,approve,dispatch,mandateFor,verify,handoff,
  close:async()=>{try{await effects.close()}finally{offDomain();offTargets();offReservation();owner.close()}}}
 }catch(error){try{await effects.close()}finally{owner.close()}throw error}
}
