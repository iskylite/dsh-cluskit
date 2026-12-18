import {assertAssistantDisplayIn,assertTaskAssistantIn} from '@cluskit/plugin-ops-store'
import {coverageReport,decode,digestEvidence,record,type CoverageTx,type Denominator} from './coverage.ts'

type ReadTarget={sessionId:string;taskId:string}
type CellRef={stepName:string;targetRef:string}

/** Read one owner's signed POD baseline and both live denominators in the same
 * snapshot. This is not a benchmark draft: no child, permission or scheduling
 * key is inferred from a previously approved parent or another node's result. */
export function podCoverageIn(d:CoverageTx,q:ReadTarget,now:number,own?:{taskId:string;planId:string;memberRef:string}){
 const owner=assertAssistantDisplayIn(d,q.sessionId)
 if(assertTaskAssistantIn(d,q.sessionId,q.taskId).task_kind!=='benchmark')return
 const row=d.prepare(`SELECT r.target_ref,r.run_id,r.profile_id,r.profile_version,b.generation,b.binding_json,
  x.coverage_digest,x.basis_json,x.accepted_at
  FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id)
  JOIN benchmark_action_adoptions a USING(run_id)
  JOIN action_plans p ON p.plan_id=a.plan_id AND p.benchmark_run_id=r.run_id AND p.task_id=r.task_id
  JOIN action_owner_commands c ON c.command_id=a.command_id AND c.task_id=p.task_id AND c.generation=b.generation
  JOIN runtime_state s ON s.singleton=1 AND s.recovery_generation=b.generation AND s.recovery_quarantine=0
  JOIN pod_deliveries y ON y.task_id=r.task_id AND y.pod_ref=r.target_ref AND y.scope_kind='pod'
  JOIN pod_acceptance_bases x ON x.delivery_id=y.delivery_id AND x.generation=b.generation
   AND x.accepted_at=y.accepted_at AND x.target_digest=y.member_snapshot_sha256
   AND x.revision=(SELECT max(revision) FROM pod_acceptance_bases WHERE delivery_id=y.delivery_id)
  WHERE r.task_id=? AND c.assistant_id=? AND c.owner_session_id=? AND c.binding_revision=?
   AND x.accepted_at BETWEEN b.admitted_at AND ?`).get(q.taskId,owner.assistantId,q.sessionId,owner.revision,now)
 if(!row||typeof row.target_ref!=='string')return
 const targetRef=row.target_ref,report=coverageReport(d,{taskId:q.taskId,targetRef,now})
 if(report.ready)return {report}
 const base=decode(row.basis_json),binding=decode(row.binding_json)
 if(base?.scopeKind!=='pod'||base.targetRef!==targetRef||!Array.isArray(base.members)||
    binding?.targetRef!==targetRef||binding.generation!==row.generation||binding.profileId!==row.profile_id||
    binding.version!==row.profile_version||!Array.isArray(binding.members)||record(binding.root)?.kind!=='pod')return {report}
 const keys=new Map<string,string>()
 for(const item of base.members){
  const m=record(item)
  if(m?.kind!=='node')continue
  if(typeof m.object_ref!=='string'||typeof m.physical_key!=='string'||keys.has(m.object_ref))return {report}
  keys.set(m.object_ref,m.physical_key)
 }
 if(!keys.size||digestEvidence([...keys.keys()].sort())!==digestEvidence(binding.members))return {report}
 // Do not confuse an unresolved parent or live maintenance/serving reservation
 // with a settled set of original measurements requiring owner review.
 if(d.prepare(`SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state NOT IN ('completed','failed')`).get(q.taskId)||
    d.prepare(`SELECT 1 FROM physical_holds h JOIN json_each(?,'$.members') m
     ON h.object_ref=json_extract(m.value,'$.object_ref') OR h.physical_key=json_extract(m.value,'$.physical_key')
     WHERE h.released_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM action_reservation_members rm JOIN action_reservations r USING(reservation_id)
      JOIN benchmark_action_adoptions ba ON ba.plan_id=r.plan_id JOIN benchmark_runs br ON br.run_id=ba.run_id
      WHERE rm.hold_id=h.hold_id AND h.holder_ref=r.plan_id AND h.holder_kind='maintenance'
       AND h.generation=r.generation AND h.object_ref=? AND r.plan_id=? AND br.task_id=? AND br.target_ref=h.object_ref)
     LIMIT 1`).get(row.basis_json!,own?.memberRef??null,own?.planId??null,own?.taskId??null))return {report}

 // The signed cells include every round, not just the latest observation.
 // Only review a same-cell transition from passed to stale; an unknown,
 // missing, group-scoped or substituted original is not a precise subset.
 function axis(old:unknown,live:Denominator){
  if(live.state!=='available'||!Array.isArray(old)||!old.length||
     old.length!==live.cells.length)return
  const cells:CellRef[]=[]
  for(const [i,c] of live.cells.entries()){
   const prior=record(old[i])
   if(c.scopeKind!=='node'||prior?.scopeKind!=='node'||prior.targetRef!==c.targetRef||prior.stepName!==c.stepName||
      prior.passed!==true||!keys.has(c.targetRef)||!Array.isArray(prior.historical_observations)||!c.historical_observations.length||
      digestEvidence(prior.historical_observations)!==digestEvidence(c.historical_observations)||
      !c.historical_observations.every(o=>o.originalSha256&&o.binding.memberRefs.length===1&&o.binding.memberRefs[0]===c.targetRef&&
       o.binding.memberKeys.length===1&&o.binding.memberKeys[0]===keys.get(c.targetRef)))return
   if(c.passed)continue
   if(c.reason!=='stale_evidence')return
   cells.push({stepName:c.stepName,targetRef:c.targetRef})
  }
  return {signed:{state:'available',total:old.length,passed:old.length,cells:old},
   review:{total:old.length,passed:live.cells.filter(c=>c.passed).length,cells}}
 }
 const required=axis(base.required,report.required),planned=axis(base.planned,report.planned)
 if(!required||!planned||!required.review.cells.length&&!planned.review.cells.length||
    digestEvidence({taskId:q.taskId,targetRef,required:required.signed,planned:planned.signed})!==row.coverage_digest)return {report}
 return {report,podImpact:{required:required.review,planned:planned.review,executable:false as const}}
}
