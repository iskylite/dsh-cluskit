import {checkedMemberSourceIn,memberOriginIn} from './pod-cell-basis.ts'
import type {AdmissionInput} from './revisions.ts'
import {ledgerActionTargets} from './action-targets.ts'
import {assertAssistantDisplayIn,assertTaskAssistantIn,type FrozenAction} from '@cluskit/plugin-ops-store'
import {coverageReport,maintenanceFenceIn} from './coverage.ts'
import {benchmarkDigest,record,type ProfileTx} from './profiles.ts'

export type RetestSource = {taskId:string;expectedGeneration:number;basisDigest:string;memberStep?:string}
type Retest = {sessionId:string;targetRef:string;profileId?:string;version?:number;retest:RetestSource}

/** This is deliberately a new owner preview, never a retry or a partial POD.
 * Lookup of a missing exit and requalification of a replaced asset have
 * separate owners; do not convert either into an implicit benchmark. */
export function affectedRetestOriginIn(d:ProfileTx,q:Retest,now:number){
 if(q.retest.memberStep!==undefined)return memberOriginIn(d,q,now).origin
 return checkOrigin(d,q,now)
}
function checkOrigin(d:ProfileTx,q:Retest,now:number,ownDraft?:string){
 const {taskId,expectedGeneration,basisDigest}=q.retest
 const task=assertTaskAssistantIn(d,q.sessionId,taskId)
 if(task.task_kind!=='benchmark')throw Error('benchmark_retest_unavailable')
 const rows=d.prepare(`SELECT r.created_at,r.revision,b.binding_json,r.run_id,r.profile_id,r.profile_version,r.target_ref,b.generation,b.admitted_digest,
   a.physical_key,a.lifecycle_state,a.kind,s.recovery_generation,s.recovery_quarantine
  FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id)
   JOIN ops_assets a ON a.object_ref=r.target_ref JOIN runtime_state s ON s.singleton=1 WHERE r.task_id=?`).all(taskId)
 const source=rows[0]
 if(!source||rows.length!==1||source.target_ref!==q.targetRef||source.kind!=='node'||typeof source.physical_key!=='string'||
   source.profile_id!==q.profileId||source.profile_version!==q.version||source.generation!==expectedGeneration||
   source.recovery_generation!==expectedGeneration||source.recovery_quarantine!==0||
   !['debugging','pending_delivery'].includes(String(source.lifecycle_state)))throw Error('benchmark_retest_scope_changed')
 const bound=JSON.parse(String(source.binding_json)) as Record<string,unknown>
 if(source.revision!==1||!record(bound.root)||bound.root.kind!=='node'||bound.root.key!==source.physical_key||
    bound.profileId!==q.profileId||bound.version!==q.version||bound.targetRef!==q.targetRef||bound.generation!==expectedGeneration||
    !Array.isArray(bound.members)||bound.members.length!==1||bound.members[0]!==q.targetRef||
    // Maintenance needs its own new qualification, not the expired-result shortcut.
    maintenanceFenceIn(d,taskId)(String(source.run_id),q.targetRef,source.physical_key)||
    d.prepare('SELECT 1 FROM asset_drift_events WHERE object_ref=? AND (observed_at>=? OR created_at>=?)')
     .get(q.targetRef,source.created_at!,source.created_at!))throw Error('benchmark_retest_scope_changed')
 if(d.prepare('SELECT 1 FROM benchmark_runs WHERE target_ref=? AND profile_id=? AND profile_version=? AND run_id<>? AND created_at>=?')
   .get(q.targetRef,q.profileId!,q.version!,source.run_id!,source.created_at!))throw Error('benchmark_retest_superseded')
 const original=coverageReport(d,{taskId,targetRef:q.targetRef,now})
 if(original.basisDigest!==basisDigest||original.ready||original.required.state!=='available'||original.planned.state!=='available')throw Error('benchmark_retest_unavailable')
 // Never silently expand a partial retest into a repeat of current cells.
 const cells=[...original.required.cells,...original.planned.cells]
 if(!cells.length||cells.some(c=>c.targetRef!==q.targetRef||c.scopeKind!=='node'||
    c.reason!=='stale_evidence'||!c.historical_observations.length))throw Error('benchmark_retest_unavailable')
 const operations=new Set<string>()
 for(const cell of cells)for(const o of cell.historical_observations){
  if(!o.originalSha256||o.binding.memberRefs.length!==1||o.binding.memberRefs[0]!==q.targetRef||
     o.binding.memberKeys.length!==1||o.binding.memberKeys[0]!==source.physical_key||o.binding.deviceIds.length)
    throw Error('benchmark_retest_scope_changed')
  operations.add(o.operationId)
 }
 // Only consider an independent retest after the original lookup settled
 // the exact hold and a separate owner decision released that reservation.
 const results=d.prepare(`SELECT s.operation_id,s.step_id,l.frozen_json,o.request_key,o.provider_id,r.remote_exit_generation,m.reservation_id,b.plan_id
  FROM benchmark_steps s JOIN benchmark_action_steps a USING(step_id,run_id)
  JOIN action_operation_links l ON l.step_execution_id=a.step_execution_id AND l.operation_id=s.operation_id
  JOIN ops_operations o ON o.operation_id=l.operation_id AND o.task_id=? AND o.step_id=s.step_id
  JOIN ops_waits w ON w.operation_id=o.operation_id AND w.closed_at IS NOT NULL AND w.close_reason='remote_exit_completed'
  JOIN action_hold_usage_settlements u ON u.operation_id=o.operation_id
  JOIN physical_holds h ON h.hold_id=u.hold_id AND h.released_at IS NOT NULL AND h.object_ref=? AND h.physical_key=? AND h.generation=o.generation
  JOIN action_reservation_members m ON m.hold_id=u.hold_id JOIN action_reservation_releases x USING(reservation_id)
  JOIN action_reservations b ON b.reservation_id=m.reservation_id AND b.generation=o.generation
  JOIN ops_effect_receipts r ON r.receipt_id=u.receipt_id AND r.operation_id=o.operation_id AND r.request_key=o.request_key
   AND r.generation=o.generation AND r.provider_id=o.provider_id AND r.remote_job_id=o.remote_job_id
  WHERE s.run_id=? AND s.status='completed' AND o.kind='action' AND o.effect_state='completed' AND o.generation=?
    AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND r.outcome='completed' AND r.recovery_attempt_id IS NULL
    AND x.created_at BETWEEN r.received_at AND ? AND json_extract(x.body_json,'$.kind') IS NULL
    AND EXISTS(SELECT 1 FROM json_each(x.body_json,'$.evidenceRefs') e WHERE e.value GLOB 'benchmark-coverage:*')
    AND NOT EXISTS(SELECT 1 FROM action_observation_conflicts c WHERE c.operation_id=o.operation_id)`)
  .all(taskId,q.targetRef,source.physical_key,source.run_id!,expectedGeneration,now)
 const count=d.prepare('SELECT count(*) n FROM benchmark_steps WHERE run_id=?').get(source.run_id!)!.n
 if(!results.length||results.length!==count||operations.size!==count||
   d.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state NOT IN ('completed','failed')").get(taskId)||
   d.prepare('SELECT 1 FROM physical_holds WHERE (object_ref=? OR physical_key=?) AND released_at IS NULL').get(q.targetRef,source.physical_key))
  throw Error('benchmark_retest_original_not_settled')
 const current=ledgerActionTargets(()=>now)(d,[q.targetRef]),live=current.targets[0]?.snapshot
 for(const row of results){
  const f=JSON.parse(String(row.frozen_json)) as FrozenAction
  const old=f.targetSnapshot.targets[0],identity=old?.snapshot
  if(!operations.delete(String(row.operation_id))||!(/^[a-f0-9]{32}$/u.test(String(row.remote_exit_generation)))||
     f.operationId!==row.operation_id||f.taskId!==taskId||f.requestKey!==row.request_key||f.providerId!==row.provider_id||
     f.generation!==expectedGeneration||f.reservationId!==row.reservation_id||f.planId!==row.plan_id||
     f.domain?.kind!=='benchmark'||f.domain.runId!==source.run_id||f.domain.stepId!==row.step_id||
     f.targetSnapshot.targets.length!==1||old?.objectRef!==q.targetRef||old.physicalKey!==source.physical_key||
     current.targets.length!==1||current.targets[0]?.physicalKey!==source.physical_key||
     !record(identity)||!record(live)||live.sourceObjectRef!==q.targetRef||identity.sourceObjectRef!==live.sourceObjectRef||
     !live.identityDigest||identity.identityDigest!==live.identityDigest)
   throw Error('benchmark_retest_scope_changed')
 }
 const origin='owner-benchmark-retest:'+benchmarkDigest([taskId,source.run_id,source.admitted_digest])
 if(d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE origin_call_id=? AND draft_id<>?').get(origin,ownDraft??''))throw Error('benchmark_retest_already_proposed')
 return origin
}

// A preview is not a reservation. Check again inside first admission's
// write transaction, before any new run exists. Never re-select the newest
// qualifying source or honor a replacement source supplied by the caller.
export function assertRetestPreviewIn(d:ProfileTx,q:AdmissionInput,snapshotDigest:string,now:number){
 if(checkedMemberSourceIn(d,q.taskId,now)){
  const stored=d.prepare("SELECT input_json,snapshot_digest FROM benchmark_plan_previews WHERE task_id=?").get(q.taskId)
  if(!stored||snapshotDigest!==stored.snapshot_digest||benchmarkDigest(q)!==benchmarkDigest(JSON.parse(String(stored.input_json))))
   throw Error('benchmark_retest_receipt_changed')
  return
 }
 const p=d.prepare("SELECT * FROM benchmark_plan_previews WHERE task_id=? AND origin_call_id GLOB 'owner-benchmark-retest:*'").get(q.taskId)
 if(!p)return
 const receipts=d.prepare(`SELECT result_json FROM action_owner_receipts WHERE kind='benchmark_draft'
  AND json_extract(result_json,'$.draftId')=? LIMIT 2`).all(p.draft_id!)
 const receipt=receipts.length===1?JSON.parse(String(receipts[0]!.result_json)) as unknown:null
 const sessionId=String(p.session_id)
 if(!q.profileId||!q.version||!record(receipt)||!record(receipt.retest)||typeof receipt.retest.taskId!=='string'||
    typeof receipt.retest.basisDigest!=='string'||typeof receipt.retest.expectedGeneration!=='number'||
    receipt.retest.expectedGeneration!==p.generation||receipt.retest.bindingRevision!==assertAssistantDisplayIn(d,sessionId).revision||
    receipt.taskId!==q.taskId||receipt.targetRef!==q.targetRef||receipt.profileId!==q.profileId||receipt.version!==q.version||
    receipt.snapshotDigest!==snapshotDigest||snapshotDigest!==p.snapshot_digest||benchmarkDigest(q)!==benchmarkDigest(JSON.parse(String(p.input_json))))
  throw Error('benchmark_retest_receipt_changed')
 const {taskId,basisDigest,expectedGeneration}=receipt.retest
 const origin=checkOrigin(d,{sessionId,targetRef:q.targetRef,profileId:q.profileId,version:q.version,
  retest:{taskId,basisDigest,expectedGeneration}},now,String(p.draft_id))
 if(origin!==p.origin_call_id)throw Error('benchmark_retest_scope_changed')
}
