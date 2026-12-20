import {checkedMemberSourceIn} from './pod-cell-basis.ts'
import type {ActionJson,BenchmarkActionDomainPort,BenchmarkActionSnapshot,FrozenAction} from '@cluskit/plugin-ops-store'
import {benchmarkDigest,record,type ProfileStore,type ProfileTx} from './profiles.ts'
import {BenchmarkRevisions,type AdmissionInput,type RevisionInput} from './revisions.ts'
import {requiresLinkedBenchmarkTargets,assertFrozenBenchmarkPreflight,freezeBenchmarkPreflight,validateBenchmarkTargetArguments,validateBenchmarkBusinessArguments,type BenchmarkAdapterCapacity,type BenchmarkReservationDiscount,type FrozenBenchmarkPreflight} from './preflight.ts'
import {assertQualityDependencies} from './benchmark-runner.ts'
import {coverageReport} from './coverage.ts'

type Tx=Parameters<BenchmarkActionDomainPort['materializeIn']>[0]
function rootDiscount(d:Tx,planId:string):BenchmarkReservationDiscount|undefined{
 const rows=d.prepare(`SELECT m.hold_id FROM action_reservations r JOIN action_reservation_members m USING(reservation_id)
  WHERE r.plan_id=? ORDER BY m.hold_id`).all(planId)
 return rows.length?{planId,holdIds:rows.map(row=>String(row.hold_id))}:undefined
}
function domainRun(d:Tx,taskId:string,runId:string){
 const row=d.prepare(`SELECT r.*,b.generation,b.admitted_digest AS snapshot_digest,b.binding_json,t.status AS task_status,t.control_intent,
  g.recovery_generation,g.recovery_quarantine FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id)
  JOIN tasks t ON t.id=r.task_id JOIN runtime_state g ON g.singleton=1 WHERE r.task_id=? AND r.run_id=? AND t.task_kind='benchmark'`).get(taskId,runId)
 if(!row)throw Error('admitted_benchmark_run_missing')
 if(row.recovery_quarantine!==0||row.generation!==row.recovery_generation)throw Error('benchmark_recovery_fence')
 if(['completed','cancelled'].includes(String(row.task_status)))throw Error('benchmark_task_not_open')
 return row
}
function stepBody(d:Tx,runId:string,stepId:string){
 const row=d.prepare('SELECT * FROM benchmark_steps WHERE run_id=? AND step_id=?').get(runId,stepId)
 if(!row)throw Error('benchmark_step_not_found')
 const body=JSON.parse(String(row.params_json)) as {frozen:FrozenBenchmarkPreflight|null;args:Record<string,unknown>;spec:Record<string,unknown>}
 return {row,body}
}
function checkScope(d:Tx,taskId:string,snapshot:BenchmarkActionSnapshot){
 const run=domainRun(d,taskId,snapshot.runId)
 if(run.revision!==snapshot.runRevision||run.control_revision!==snapshot.runControlRevision||run.dispatch_paused!==0||run.control_intent!=='run')throw Error('benchmark_step_not_dispatchable')
 return run
}

/** Trusted Benchmark producer. It materializes only the domain planning graph;
 * the Store owns issuer/approval/occurrence/Operation/permit authority. */
export function benchmarkActionDomain(store:ProfileStore,revisions:BenchmarkRevisions,capacity:()=>BenchmarkAdapterCapacity,now:()=>number=Date.now):BenchmarkActionDomainPort{
 const validate=(d:Tx,f:FrozenAction)=>{
  const ref=f.domain
  if(!ref||ref.kind!=='benchmark')throw Error('benchmark_action_binding_missing')
  const run=domainRun(d,f.taskId,ref.runId),{row,body}=stepBody(d,ref.runId,ref.stepId)
  if(run.revision!==ref.runRevision||run.control_revision!==ref.runControlRevision||run.dispatch_paused!==0||run.task_status!=='active'||run.control_intent!=='run'||
   row.revision!==ref.stepRevision||!['queued','dispatched'].includes(String(row.status))||row.operation_id!==null&&row.operation_id!==f.operationId)throw Error('benchmark_step_not_dispatchable')
  const frozen=body.frozen
  if(!frozen||benchmarkDigest(frozen)!==ref.preflightHash||frozen.providerId!==f.providerId)throw Error('benchmark_action_binding_changed')
  if(frozen.intent.targets.some(target=>target.deviceRefs.length)||body.spec.scopeKind!=='node'||requiresLinkedBenchmarkTargets(frozen.providerId,body.args))throw Error('benchmark_action_scope_unavailable')
  const {idempotency_key:ignoredKey,sync:ignoredSync,...business}=f.args as Record<string,ActionJson>
  validateBenchmarkBusinessArguments(frozen,body.args,business)
  const source=checkedMemberSourceIn(d,f.taskId,now(),f.planId)
  if(source){
   const c=d.prepare(`SELECT c.body_json FROM benchmark_action_adoptions a JOIN action_owner_commands c USING(command_id)
    WHERE a.plan_id=? AND a.run_id=? AND c.task_id=?`).get(f.planId,ref.runId,f.taskId)
   if(!c||benchmarkDigest(JSON.parse(String(c.body_json)).command.memberRetest)!==benchmarkDigest(source))
    throw Error('benchmark_retest_receipt_changed')
  }
  const discount=rootDiscount(d,f.planId)
  assertFrozenBenchmarkPreflight(d,frozen,capacity(),now(),discount?f.operationId:undefined,discount)
  assertQualityDependencies(d,f.taskId,ref.stepId,now())
 }
 return {
  verificationIn(d,q){
   const rows=d.prepare(`SELECT r.task_id,r.target_ref FROM benchmark_runs r JOIN benchmark_action_adoptions a USING(run_id) WHERE a.plan_id=?`).all(q.planId)
   if(rows.length!==1)return {available:false,ready:false,evidenceRefs:[],reason:'benchmark_action_binding_missing'}
   const row=rows[0]!,coverage=coverageReport(d,{taskId:String(row.task_id),targetRef:String(row.target_ref),now:now()})
   return {available:true,ready:coverage.ready,evidenceRefs:coverage.ready?['benchmark-coverage:'+coverage.basisDigest]:[],...coverage.ready?{}:{reason:'benchmark_quality_verification_required'}}
  },
  materializeIn(d,q){
   if(!record(q.request))throw Error('invalid_benchmark_domain_request')
   const request=q.request as Record<string,ActionJson>
   let runId=q.runId
   const existing=d.prepare('SELECT run_id FROM benchmark_runs WHERE task_id=?').all(q.taskId)
   if(existing.length>1)throw Error('ambiguous_benchmark_run')
   if(request.kind==='admission'){
    if(Object.keys(request).some(key=>!['kind','input','snapshotDigest'].includes(key))||!record(request.input)||typeof request.snapshotDigest!=='string')throw Error('invalid_benchmark_domain_request')
    const input=request.input as unknown as AdmissionInput
    if(input.taskId!==q.taskId)throw Error('benchmark_task_scope_denied')
    if(existing.length){
     runId=String(existing[0]!.run_id)
     if(q.runId!==undefined&&q.runId!==runId)throw Error('benchmark_run_scope_denied')
     const prior=domainRun(d,q.taskId,runId)
     if(prior.snapshot_digest!==request.snapshotDigest)throw Error('benchmark_retest_requires_new_step')
    }else{
     if(q.runId!==undefined||q.expectedDomainRevision!==0||q.expectedDomainControlRevision!==0)throw Error('stale_benchmark_domain_revision')
     const result=revisions.admitIn(d,{...input,snapshotDigest:request.snapshotDigest,requestKey:'benchmark-domain:'+q.commandId},()=>{})
     runId=result.runId
    }
   }else if(request.kind==='revision'){
    if(!runId||Object.keys(request).some(key=>!['kind','input','snapshotDigest'].includes(key))||!record(request.input)||typeof request.snapshotDigest!=='string')throw Error('invalid_benchmark_domain_request')
    const input=request.input as unknown as RevisionInput
    if(input.taskId!==q.taskId||input.runId!==runId)throw Error('benchmark_task_scope_denied')
    const prior=domainRun(d,q.taskId,runId)
    if(prior.revision!==q.expectedDomainRevision||prior.control_revision!==q.expectedDomainControlRevision)throw Error('stale_benchmark_domain_revision')
    revisions.reviseIn(d,{...input,snapshotDigest:request.snapshotDigest,requestKey:'benchmark-domain:'+q.commandId})
   }else if(request.kind!=='existing'||Object.keys(request).some(key=>key!=='kind')||!runId)throw Error('invalid_benchmark_domain_request')
   if(!runId)throw Error('admitted_benchmark_run_missing')
   const run=domainRun(d,q.taskId,runId),newRun=existing.length===0
   if(!newRun&&(run.revision!==q.expectedDomainRevision+(request.kind==='revision'?1:0)||run.control_revision!==q.expectedDomainControlRevision))throw Error('stale_benchmark_domain_revision')
   if(run.dispatch_paused!==0||run.control_intent!=='run')throw Error('benchmark_step_not_dispatchable')
   const definitions=d.prepare(`SELECT b.definition_json FROM action_bindings b JOIN action_binding_heads h ON h.binding_id=b.binding_id AND h.version=b.version WHERE h.enabled=1`).all()
    .map(row=>JSON.parse(String(row.definition_json)) as {transportKind:string;providerId:string;action:string})
    .filter(def=>def.transportKind==='cluskit2_benchmark'&&def.providerId===capacity().providerId)
   if(definitions.length!==1)throw Error(definitions.length?'benchmark_action_binding_ambiguous':'benchmark_action_binding_unavailable')
   const action=definitions[0]!.action,rows=d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=? ORDER BY rowid').all(runId)
   const selected:BenchmarkActionSnapshot['steps']=[],unsupported:BenchmarkActionSnapshot['unsupportedSteps']=[],all:ActionJson[]=[]
   for(const item of rows){
    const id=String(item.step_id),{row,body}=stepBody(d,runId,id),frozen=body.frozen
    all.push({stepId:id,revision:Number(row.revision),status:String(row.status),params:JSON.parse(String(row.params_json)) as ActionJson})
    if(!frozen||body.spec.scopeKind!=='node'||requiresLinkedBenchmarkTargets(frozen.providerId,body.args)||frozen.intent.verification!=='auto_verifiable'||frozen.intent.targets.some(t=>t.deviceRefs.length)){
     unsupported.push({stepId:id,reason:!frozen?'benchmark_manual_only':'benchmark_action_scope_unavailable',mandatory:row.mandatory===1});continue
    }
    if(frozen.targets.length>16_384)throw Error('benchmark_action_scope_too_large')
    for(const reserved of ['nodes','idempotency_key','sync'])if(Object.hasOwn(body.args,reserved))throw Error('benchmark_scope_override')
    const {nodes:ignoredNodes,...args}=validateBenchmarkTargetArguments(frozen,body.args)
    selected.push({stepId:id,stepRevision:Number(row.revision),action,targets:frozen.intent.targets.map(t=>t.objectRef),args:args as ActionJson,
     dependsOn:JSON.parse(String(row.depends_on_json)) as string[],preflight:frozen as unknown as ActionJson,preflightHash:benchmarkDigest(frozen),
     expectedEffect:{kind:'benchmark_measurement'},verify:{kind:'benchmark_coverage'},rollback:{kind:'unavailable'}})
   }
   if(!selected.length||selected.length>16_384)throw Error('benchmark_automatic_plan_unavailable')
   const automatic=new Set(selected.map(step=>step.stepId))
   for(const step of selected)if(step.dependsOn.some(id=>!automatic.has(id)))throw Error('benchmark_manual_dependency_unavailable')
   const binding=JSON.parse(String(run.binding_json)) as ActionJson
   // This graph is awaiting an actual Action decision, never legacy dispatch.
   d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required',updated_at=? WHERE id=? AND control_intent='run'").run(now(),q.taskId)
   const memberRetest=checkedMemberSourceIn(d,q.taskId,now())
   return {runId,runRevision:Number(run.revision),runControlRevision:Number(run.control_revision),scopeObjectRefs:[...new Set(selected.flatMap(s=>s.targets))].sort(),steps:selected,unsupportedSteps:unsupported,
    command:{kind:'benchmark_work',...memberRetest?{memberRetest}:{},taskId:q.taskId,runId,profileId:String(run.profile_id),profileVersion:Number(run.profile_version),binding,steps:all,unsupportedSteps:unsupported as unknown as ActionJson}}
  },
  validateApprovalIn(d,q){
   checkScope(d,q.taskId,q.snapshot)
   const source=checkedMemberSourceIn(d,q.taskId,now())
   if(source&&(!record(q.snapshot.command)||benchmarkDigest(q.snapshot.command.memberRetest)!==benchmarkDigest(source)))
    throw Error('benchmark_retest_receipt_changed')
   const plan=d.prepare('SELECT plan_id FROM action_plans WHERE task_id=?').get(q.taskId),discount=plan?rootDiscount(d,String(plan.plan_id)):undefined
   for(const step of q.snapshot.steps){
    const {row,body}=stepBody(d,q.snapshot.runId,step.stepId)
    if(row.revision!==step.stepRevision||!body.frozen||benchmarkDigest(body.frozen)!==step.preflightHash)throw Error('benchmark_action_binding_changed')
    if(requiresLinkedBenchmarkTargets(body.frozen.providerId,body.args))throw Error('benchmark_action_scope_unavailable')
    if(row.operation_id===null){
     const fresh=freezeBenchmarkPreflight(d,body.frozen.intent,capacity(),now(),discount)
     if(fresh.inventoryDigest!==body.frozen.inventoryDigest||fresh.providerId!==body.frozen.providerId||fresh.providerRevision!==body.frozen.providerRevision)throw Error('benchmark_inventory_changed')
    }
   }
  },
  validateCommitIn:validate,
  committedIn(d,f,operationId){
   const ref=f.domain;if(!ref||ref.kind!=='benchmark'||operationId!==f.operationId)throw Error('benchmark_action_binding_missing')
   const changed=d.prepare("UPDATE benchmark_steps SET operation_id=?,status='dispatched' WHERE run_id=? AND step_id=? AND status='queued' AND operation_id IS NULL AND revision=?")
    .run(operationId,ref.runId,ref.stepId,ref.stepRevision)
   if(changed.changes!==1)throw Error('benchmark_step_committed')
  },
  observedIn(d,original,receiptId){
   const ref=original.frozen.domain;if(!ref||ref.kind!=='benchmark')return
   const receipt=d.prepare(`SELECT r.* FROM ops_effect_receipts r JOIN ops_operations o USING(operation_id)
    WHERE r.receipt_id=? AND r.operation_id=? AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.remote_job_id=o.remote_job_id
    AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND o.effect_state IN ('completed','failed')`).get(receiptId,original.operationId)
   if(!receipt)return
   d.prepare("UPDATE benchmark_steps SET status=? WHERE run_id=? AND step_id=? AND operation_id=? AND status='dispatched'")
    .run(receipt.outcome==='completed'?'completed':'failed',ref.runId,ref.stepId,original.operationId)
  },
  verifyPlanIn(d,q){
   const rows=d.prepare(`SELECT r.task_id,r.target_ref FROM benchmark_runs r JOIN benchmark_action_adoptions a USING(run_id) WHERE a.plan_id=?`).all(q.planId)
   if(rows.length!==1)throw Error('benchmark_action_binding_missing')
   const row=rows[0]!,coverage=coverageReport(d,{taskId:String(row.task_id),targetRef:String(row.target_ref),now:now()})
   if(!coverage.ready)throw Error('benchmark_quality_verification_required')
   // A typed quality checker consumes persisted parser/original facts; the
   // owner's evidenceRefs are references, never a substitute for those facts.
   if(!q.evidenceRefs.includes('benchmark-coverage:'+coverage.basisDigest))throw Error('benchmark_quality_evidence_required')
  },
 }
}
