import {currentAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {currentNegativeNhcIn} from './nhc.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]

/** An investigation may recommend inspection, never authorize it. A user
 * recording prior maintenance is not an authenticated drain or an Operation.
 * This proposal cannot create even a manual wait. That separate, local-only
 * path requires owner review and a fresh scheduler read; it grants no Operation. */
export function repairBasisIn(d:Tx,incidentId:string,now:number,phase:'investigation'|'maintained'='investigation'){
 const assistant=currentAssistantIn(d)
 if(!assistant)return
 const row=d.prepare(`SELECT i.target_ref,i.task_id,q.original_operation_id,a.physical_key,a.revision AS asset_revision,
    t.control_revision,t.current_contract_revision,e.episode_id,o.rule_id,o.rule_revision,o.generation,o.nhc_request_key,o.evidence_id
  FROM incidents i JOIN incident_qualification q USING(incident_id)
  JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident'
  JOIN assistant_task_owners w ON w.task_id=t.id AND w.assistant_id=?
  JOIN ops_assets a ON a.object_ref=i.target_ref AND a.kind='node'
  JOIN health_episodes e ON e.incident_id=i.incident_id AND e.task_id=t.id AND e.assistant_id=w.assistant_id
    AND e.state='active' AND e.target_ref=i.target_ref AND e.physical_key=a.physical_key AND e.category='nhc'
  JOIN health_states s ON s.active_episode_id=e.episode_id AND s.target_ref=e.target_ref
    AND s.physical_key=e.physical_key AND s.category=e.category AND s.last_sample_at=e.last_sample_at
  JOIN health_occurrences o ON o.episode_id=e.episode_id AND o.sampled_at=e.last_sample_at
  JOIN health_rules r ON r.rule_id=o.rule_id AND r.revision=o.rule_revision AND r.generation=o.generation
    AND r.assistant_id=w.assistant_id AND r.target_ref=i.target_ref AND r.physical_key=a.physical_key
  WHERE i.incident_id=? AND i.current_step=? AND i.status=?
    AND t.control_intent='run' AND t.status IN ('active','waiting_user')
    AND r.enabled=1 AND json_extract(r.config_json,'$.onUnhealthy')='open_incident'
    -- An open investigation survives a replacement rule and brief recovery,
    -- but neither may carry an earlier unhealthy streak into a new proposal.
    AND s.last_rule_revision=r.revision AND s.bad_count>=json_extract(r.config_json,'$.unhealthyCount')
    AND o.state='complete' AND o.reason IS NULL AND o.health='unhealthy'`).get(assistant.assistantId,incidentId,phase==='maintained'?3:2,phase==='maintained'?'maintenance':'open')
 if(!row)return
 const targetRef=String(row.target_ref), generation=Number(row.generation), evidenceId=String(row.evidence_id)
 if(!currentNegativeNhcIn(d,{targetRef,generation,evidenceId,requestKey:String(row.nhc_request_key),now}))return
 return {incidentId,taskId:String(row.task_id),assistantId:assistant.assistantId,
  controlRevision:Number(row.control_revision),contractRevision:Number(row.current_contract_revision),
  targetRef,physicalKey:String(row.physical_key),assetRevision:Number(row.asset_revision),generation,
  episodeId:String(row.episode_id),ruleId:String(row.rule_id),ruleRevision:Number(row.rule_revision),
  originalOperationId:row.original_operation_id as string|null,evidenceId}
}
export function manualRepairProposal(basis:NonNullable<ReturnType<typeof repairBasisIn>>,hypothesis:{
 hypothesisId:string;source:'operator'|'model';supportingObservationIds:string[];counterObservationIds:string[]
}){
 return {...basis,...hypothesis,kind:'manual_repair_v1',state:'proposal_only',executable:false,authorized:false,
  action:'manual_inspection',risk:'service_interruption',expectedEffect:'identify_or_repair_fault',
  requires:['specific_owner_confirmation','original_operation_exit','exclusive_reservation'],
  drain:{required:true,proof:null},
  verification:['rediscover_identity','independent_nhc','affected_requalification','fresh_serving_recovery'],
  onUnknown:'reconcile_original_key_only',onFailure:'remain_in_maintenance_for_manual_review'} as const
}
export type RepairProposal=ReturnType<typeof manualRepairProposal>
