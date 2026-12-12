import {assertAssistantDisplayIn,assertTaskAssistantIn,type FrozenAction} from '@cluskit/plugin-ops-store'
import {requiresLinkedBenchmarkTargets} from './preflight.ts'
import {loadProfile} from './profiles.ts'
import {asRule,maintenanceFenceIn,decode,digestEvidence,record,type CoverageTx} from './coverage.ts'
import {ledgerActionTargets} from './action-targets.ts'
import {podCoverageIn} from './pod-impact.ts'

type Query={sessionId:string;taskId:string;expectedGeneration:number;stepName:string;memberRef:string}
const fail=():never=>{throw Error('benchmark_retest_member_unproved')}

/** Internal, read-only. Resolve a single node cell, not a group or an entire
 * admitted step. Require an original exit, two confirmations, quality release
 * and the signed delivery. None of those grants another operation. */
function cellEvidence(d:CoverageTx,q:Query,now:number){
 const owner=assertAssistantDisplayIn(d,q.sessionId)
 if(assertTaskAssistantIn(d,q.sessionId,q.taskId).task_kind!=='benchmark')return fail()
 const rows=d.prepare(`SELECT b.run_id,b.binding_json,b.admitted_at,b.admitted_digest,b.generation,r.target_ref,r.profile_id,r.profile_version,
  x.acceptance_id,x.revision,x.coverage_digest,x.target_digest,x.accepted_at,p.cell_id,p.mandatory,p.required_rule_json,
  p.step_id,s.params_json,n.physical_key,o.operation_id,o.provider_id,o.request_key,o.remote_job_id,l.frozen_json,
  a.command_id,a.plan_id,rm.reservation_id,m.mandate_id,t.step_execution_id,c.body_hash,c.body_json,m.review_id,u.receipt_id,e.remote_exit_generation,z.topology_revision
  FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id)
  JOIN runtime_state z ON z.singleton=1 AND z.recovery_generation=b.generation AND z.recovery_quarantine=0
  JOIN pod_deliveries y ON y.task_id=r.task_id AND y.pod_ref=r.target_ref AND y.scope_kind='pod'
  JOIN pod_acceptance_bases x ON x.delivery_id=y.delivery_id AND x.generation=b.generation AND x.accepted_at=y.accepted_at
   AND x.target_digest=y.member_snapshot_sha256 AND x.revision=(SELECT max(revision) FROM pod_acceptance_bases WHERE delivery_id=y.delivery_id)
  JOIN benchmark_plan_cells p ON p.run_id=b.run_id AND p.active=1 AND p.scope_kind='node' AND p.target_ref=? AND p.step_name=?
  JOIN ops_assets n ON n.object_ref=p.target_ref AND n.kind='node' AND n.lifecycle_state IN ('debugging','pending_delivery')
  JOIN benchmark_steps s ON s.run_id=b.run_id AND s.step_id=p.step_id AND s.status='completed'
  JOIN benchmark_action_adoptions a ON a.run_id=r.run_id
  JOIN action_owner_commands c ON c.command_id=a.command_id AND c.task_id=r.task_id AND c.generation=b.generation
  JOIN benchmark_action_steps t ON t.step_id=p.step_id AND t.run_id=b.run_id
  JOIN action_operation_links l ON l.step_execution_id=t.step_execution_id AND l.operation_id=s.operation_id
  JOIN action_mandates m ON m.mandate_id=l.action_mandate_id AND m.step_execution_id=l.step_execution_id
  JOIN action_review_decisions v ON v.review_id=m.review_id AND v.decision_id=m.decision_id AND v.decision='approve'
   AND v.owner_session_id=c.owner_session_id AND v.binding_revision=c.binding_revision
  JOIN action_review_confirmations h ON h.review_id=v.review_id AND h.preview_digest=v.preview_digest
   AND h.owner_session_id=v.owner_session_id AND h.binding_revision=v.binding_revision AND h.created_at<=v.created_at
  JOIN benchmark_action_previews i ON i.command_id=a.command_id AND i.review_id=m.review_id
  JOIN ops_operations o ON o.operation_id=l.operation_id AND o.task_id=r.task_id AND o.step_id=p.step_id
   AND o.kind='action' AND o.effect_state='completed' AND o.generation=b.generation
  JOIN ops_waits w ON w.operation_id=o.operation_id AND w.closed_at IS NOT NULL AND w.close_reason='remote_exit_completed'
  JOIN action_hold_usage_settlements u ON u.operation_id=o.operation_id
  JOIN physical_holds ph ON ph.hold_id=u.hold_id AND ph.released_at IS NOT NULL AND ph.object_ref=n.object_ref
   AND ph.physical_key=n.physical_key AND ph.generation=b.generation
  JOIN action_reservation_members rm ON rm.hold_id=u.hold_id
  JOIN action_reservations ar ON ar.reservation_id=rm.reservation_id AND ar.plan_id=a.plan_id AND ar.generation=b.generation
  JOIN action_reservation_releases rr ON rr.reservation_id=rm.reservation_id
   AND json_extract(rr.body_json,'$.kind') IS NULL AND json_extract(rr.body_json,'$.owner')=c.owner_session_id
   AND json_extract(rr.body_json,'$.bindingRevision')=c.binding_revision
  JOIN ops_effect_receipts e ON e.receipt_id=u.receipt_id AND e.operation_id=o.operation_id AND e.generation=b.generation
   AND e.provider_id=o.provider_id AND e.remote_job_id=o.remote_job_id AND e.request_key=o.request_key
   AND e.remote_exit_verified=1 AND e.remote_execution_state='EXITED' AND e.outcome='completed' AND e.recovery_attempt_id IS NULL
  WHERE r.task_id=? AND r.revision=1 AND b.generation=? AND c.owner_session_id=? AND c.assistant_id=? AND c.binding_revision=?
   AND x.accepted_at BETWEEN b.admitted_at AND ? AND rr.created_at BETWEEN e.received_at AND x.accepted_at
   AND EXISTS(SELECT 1 FROM json_each(rr.body_json,'$.evidenceRefs') WHERE value='benchmark-coverage:'||x.coverage_digest)
   AND NOT EXISTS(SELECT 1 FROM action_observation_conflicts WHERE operation_id=o.operation_id)
   AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals WHERE review_id=m.review_id)
  LIMIT 2`).all(q.memberRef,q.stepName,q.taskId,q.expectedGeneration,q.sessionId,owner.assistantId,owner.revision,now)
 const r=rows[0]
 if(!r||rows.length!==1||typeof r.physical_key!=='string'||typeof r.target_ref!=='string')return fail()
 const rule=asRule(decode(r.required_rule_json)),f=JSON.parse(String(r.frozen_json)) as FrozenAction
 const target=f.targetSnapshot.targets.filter(t=>t.objectRef===q.memberRef),cmd=decode(r.body_json)
 const command=record(cmd?.command),current=ledgerActionTargets(()=>now)(d,[q.memberRef])
 const live=record(current.targets[0]?.snapshot),original=record(target[0]?.snapshot)
 if(!/^[a-f0-9]{32}$/u.test(String(r.remote_exit_generation))||f.taskId!==q.taskId||f.planId!==r.plan_id||
    f.reservationId!==r.reservation_id||f.actionMandateId!==r.mandate_id||f.stepExecutionId!==r.step_execution_id||
    !command||command.kind!=='benchmark_work'||command.taskId!==q.taskId||command.runId!==r.run_id||
    command.profileId!==r.profile_id||command.profileVersion!==r.profile_version||
    digestEvidence(command.binding)!==digestEvidence(decode(r.binding_json))||
    current.targets.length!==1||current.targets[0]?.physicalKey!==r.physical_key||
    !live?.identityDigest||live.sourceObjectRef!==q.memberRef||original?.sourceObjectRef!==q.memberRef||
    live.identityDigest!==original.identityDigest||current.topologyRevision!==f.targetSnapshot.topologyRevision||
    !rule||rule.scopeKind!=='node'||rule.memberRefs[0]!==q.memberRef||rule.memberKeys[0]!==r.physical_key||
    requiresLinkedBenchmarkTargets(f.providerId,{benchmark:rule.benchmark})||rule.deviceIds?.length||target.length!==1||target[0]?.physicalKey!==r.physical_key||
    f.operationId!==r.operation_id||f.requestKey!==r.request_key||f.providerId!==r.provider_id||
    f.domain?.kind!=='benchmark'||f.domain.stepId!==r.step_id||f.domain.runId!==r.run_id||
    f.bindingRevision!==owner.revision||f.assistantId!==owner.assistantId||f.generation!==r.generation||
    !cmd||digestEvidence(cmd)!==r.body_hash||!d.prepare(`SELECT 1 FROM action_binding_heads WHERE
     binding_id=? AND version=? AND authorization_epoch=? AND enabled=1`).get(f.actionRef.binding.bindingId,f.actionRef.binding.version,f.bindingAuthorizationEpoch))return fail()
 return {r,owner,f,rule}
}

/** A review pin only. Explicitly binds the invalidation epoch even when a
 * second drift produces exactly the same 1/2 coverage and observed bytes. */
function podCellBasisIn(d:CoverageTx,q:Query,now:number,own?:{taskId:string;planId?:string;memberRef:string}){
 if(!Number.isSafeInteger(now)||now<1||!Number.isSafeInteger(q.expectedGeneration)||
    Object.keys(q).some(k=>!['sessionId','taskId','expectedGeneration','stepName','memberRef'].includes(k)))return fail()
 const view=podCoverageIn(d,q,now,own?.planId?{taskId:own.taskId,planId:own.planId,memberRef:q.memberRef}:undefined)
 if(!view?.podImpact)return fail()
 const {r,owner,f,rule}=cellEvidence(d,q,now)
 const axes=(['required','planned'] as const).filter(axis=>view.podImpact[axis].cells.some(c=>c.targetRef===q.memberRef&&c.stepName===q.stepName))
 if(!axes.includes('planned')||axes.includes('required')!==(r.mandatory===1))return fail()
 const rounds=axes.map(axis=>{
  const cells=view.report[axis].cells.filter(c=>c.targetRef===q.memberRef&&c.stepName===q.stepName)
  const obs=cells[0]?.historical_observations
  if(cells.length!==1||!obs?.length||obs.some(o=>o.operationId!==r.operation_id||o.providerId!==r.provider_id||
    o.remoteJobId!==r.remote_job_id||!o.originalSha256||o.binding.deviceIds.length))return fail()
  return digestEvidence(obs)
 })
 if(new Set(rounds).size!==1)return fail()
 if(maintenanceFenceIn(d,q.taskId)(String(r.run_id),q.memberRef,String(r.physical_key))||
    d.prepare('SELECT 1 FROM asset_drift_events WHERE object_ref=? AND (observed_at>=? OR created_at>=?)').get(q.memberRef,r.admitted_at!,r.admitted_at!)||
    d.prepare(`WITH RECURSIVE ancestors(ref) AS (SELECT parent_ref FROM asset_topology_relations WHERE child_ref=? AND relation_category='membership'
     UNION SELECT parent_ref FROM asset_topology_relations e JOIN ancestors a ON e.child_ref=a.ref WHERE e.relation_category='membership')
     SELECT 1 FROM pod_delivery_invalidations i JOIN ancestors a ON a.ref=i.target_ref WHERE i.observed_at>=?`).get(q.memberRef,r.admitted_at!)||
    d.prepare('SELECT 1 FROM benchmark_runs WHERE target_ref IN (?,?) AND run_id<>? AND task_id<>? AND created_at>=?')
     .get(r.target_ref!,q.memberRef,r.run_id!,own?.taskId??'',r.admitted_at!))return fail()
 const invalidations=d.prepare(`SELECT invalidation_id,cause,observed_at FROM pod_delivery_invalidations
  WHERE target_ref=? AND observed_at>=? ORDER BY observed_at,invalidation_id LIMIT 257`).all(q.memberRef,r.accepted_at!)
 if(!invalidations.length||invalidations.length>256||invalidations.some(v=>Number(v.observed_at)>now||v.cause!=='configuration_changed'))return fail()
 const basis={latestInvalidation:Math.max(...invalidations.map(v=>Number(v.observed_at))),taskId:q.taskId,assistantId:owner.assistantId,bindingRevision:owner.revision,generation:q.expectedGeneration,
  acceptanceId:r.acceptance_id,revision:r.revision,coverageDigest:r.coverage_digest,targetDigest:r.target_digest,
  runId:r.run_id,admittedDigest:r.admitted_digest,profileId:r.profile_id,profileVersion:r.profile_version,
  cellId:r.cell_id,stepId:r.step_id,stepName:q.stepName,memberRef:q.memberRef,physicalKey:r.physical_key,
  topologyRevision:r.topology_revision,authorizationEpoch:f.bindingAuthorizationEpoch,originalOperation:r.operation_id,
  originalReceipt:r.receipt_id,exitGeneration:r.remote_exit_generation,commandId:r.command_id,reviewId:r.review_id,
  originalDigest:rounds[0]!,axes,ruleDigest:digestEvidence(rule),liveDigest:view.report.basisDigest,
  invalidationDigest:digestEvidence(invalidations)}
 return {basis,pin:digestEvidence(basis),step:record(decode(r.params_json)?.spec)}
}
/** Explicit owner selection. This source is not a plan or a permission. */
export function memberSourceIn(d:CoverageTx,q:Query,now:number){
 const {pin,basis,step}=podCellBasisIn(d,q,now)
 // Only disclose bounded, independently published matches. A damaged or
 // unrelated profile is not a reason to select the global default.
 const expected=memberStepDigest(step,basis.axes,q.stepName)
 const proposed=!!d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE origin_call_id=?').get(memberKey(basis))
 const rows=expected&&!proposed?d.prepare(`SELECT profile_id,version FROM benchmark_profiles
  WHERE CASE WHEN json_valid(spec_json) THEN json_array_length(spec_json,'$.steps')=1
   AND json_extract(spec_json,'$.steps[0].id')=? ELSE 0 END
  ORDER BY published_at DESC,profile_id,version DESC LIMIT 129`).all(q.stepName):[]
 const versions=rows.slice(0,128).flatMap(row=>{
  try{
   const {profileId,version,name,spec}=loadProfile(d,String(row.profile_id),Number(row.version))
   return spec.steps.length===1&&digestEvidence(spec.steps[0])===expected?[{profileId,version,name}]:[]
  }catch{return []}
 })
 return {targetRef:q.memberRef,expectedBindingRevision:basis.bindingRevision,
  retest:{taskId:q.taskId,expectedGeneration:q.expectedGeneration,memberStep:q.stepName,basisDigest:pin},
  parentCredit:false as const,approvalRequired:true as const,versions,limited:rows.length>128,proposed}
}
function memberStepDigest(step:Record<string,unknown>|null|undefined,axes:readonly string[],memberStep:string){
 if(!step||!axes.includes('required')||step.id!==memberStep||
    step.verification!=='auto_verifiable'||step.deviceCount!==0||step.scopeKind!=='node'||
    !Array.isArray(step.dependsOn)||step.dependsOn.length||record(step.args)?.mode!=='single')return
 return digestEvidence({...step,nodeCount:1,concurrency:1})
}
type Selection={sessionId:string;targetRef:string;profileId?:string;version?:number;
 retest:{taskId:string;expectedGeneration:number;memberStep?:string;basisDigest:string}}
const prefix='owner-benchmark-member:'
const memberKey=(basis:ReturnType<typeof podCellBasisIn>['basis'])=>prefix+digestEvidence([basis.acceptanceId,basis.cellId,basis.invalidationDigest])

/** The owner must publish and select a separate one-node, one-step profile.
 * Only fanout may differ. No arbitrary dependencies, device masks, changed
 * limits, or weaker metrics. No POD, parallel or group credit is inferred. */
export function memberOriginIn(d:CoverageTx,q:Selection,now:number,own?:{taskId:string;planId?:string}){
 const {taskId,expectedGeneration,memberStep,basisDigest}=q.retest,memberRef=q.targetRef
 if(!memberStep||!q.profileId||!q.version)return fail()
 const {pin,basis,step}=podCellBasisIn(d,{taskId,expectedGeneration,stepName:memberStep,memberRef,sessionId:q.sessionId},now,
  own?{...own,memberRef}:undefined)
 const expected=memberStepDigest(step,basis.axes,memberStep)
 if(!expected||pin!==basisDigest)return fail()
 const {spec}=loadProfile(d,q.profileId,q.version)
 if(spec.steps.length!==1||digestEvidence(spec.steps[0])!==expected)return fail()
 // New profile versions or alternate keys may not multiply the same request.
 const origin=memberKey(basis)
 if(d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE origin_call_id=? AND task_id<>?').get(origin,own?.taskId??''))
  throw Error('benchmark_retest_already_proposed')
 return {origin,source:{taskId,stepName:memberStep,memberRef,pin,parentCredit:false as const}}
}

/** Re-read immutable draft and receipt at admission, approval, operation
 * commit and final permit consumption. A stale source is never rebound. */
export function checkedMemberSourceIn(d:CoverageTx,childTaskId:string,now:number,planId?:string){
 const p=d.prepare("SELECT * FROM benchmark_plan_previews WHERE task_id=? AND origin_call_id GLOB 'owner-benchmark-member:*'").get(childTaskId)
 if(!p)return
 const rows=d.prepare(`SELECT result_json FROM action_owner_receipts WHERE kind='benchmark_draft'
  AND json_extract(result_json,'$.draftId')=? LIMIT 2`).all(p.draft_id!)
 const receipt=rows.length===1?decode(rows[0]!.result_json):null,r=record(receipt?.retest),input=decode(p.input_json)
 if(!r||!receipt||!input||typeof p.session_id!=='string'||r.bindingRevision!==assertAssistantDisplayIn(d,p.session_id).revision||
    !Number.isSafeInteger(r.expectedGeneration)||r.expectedGeneration!==p.generation||typeof r.expectedGeneration!=='number'||
    typeof r.taskId!=='string'||typeof r.memberStep!=='string'||typeof r.basisDigest!=='string'||
    receipt.taskId!==childTaskId||receipt.snapshotDigest!==p.snapshot_digest||input.taskId!==childTaskId||
    receipt.targetRef!==input.targetRef||receipt.profileId!==input.profileId||receipt.version!==input.version||
    typeof input.targetRef!=='string'||typeof input.profileId!=='string'||typeof input.version!=='number'||
    digestEvidence(input.bindings)!==digestEvidence([{stepName:r.memberStep,targets:[{objectRef:input.targetRef,deviceRefs:[]}]}]))return fail()
 const run=d.prepare(`SELECT b.admitted_digest,r.revision,r.target_ref FROM benchmark_runs r
    JOIN benchmark_run_bindings b USING(run_id) WHERE r.task_id=?`).get(childTaskId)
 if(run&&(run.admitted_digest!==p.snapshot_digest||run.revision!==1||run.target_ref!==input.targetRef))return fail()
 const {origin,source}=memberOriginIn(d,{sessionId:p.session_id,targetRef:input.targetRef,profileId:input.profileId,version:input.version,
  retest:{taskId:r.taskId,expectedGeneration:r.expectedGeneration,memberStep:r.memberStep,basisDigest:r.basisDigest}},now,{taskId:childTaskId,...planId?{planId}:{}})
 if(origin!==p.origin_call_id)return fail()
 return source
}
