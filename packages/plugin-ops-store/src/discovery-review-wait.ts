import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {currentAssistantIn} from './assistant-identity.ts'
import {discoveryHint,discoveryReference} from './discovery-hint.ts'
import {nativeReceiptIn} from './native-discovery-receipt.ts'
import type {Row,Sql} from './db.ts'

export const discoveryReviewNotice='请在任务详情核对发现计划的来源、版本和目标。发起扫描须另行确认。'
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const digest=(v:unknown)=>hash(JSON.stringify(v))

// A question is never a grant. Only the exact single-node card admission,
// its original full native receipt and the unchanged first owner-bound Wait
// together can make this one prompt obsolete. Never synthesize an answer.
export function reviewedDiscoveryIn(d:Sql,waitId:string,now:number){
 const a=currentAssistantIn(d)
 if(!a)return
 const row=d.prepare(`SELECT r.*,z.body_json,z.body_hash,z.applied_at,h.contract_json,h.content_digest,q.question_id,w.group_id
  FROM run_wait_members w JOIN run_wait_groups g USING(group_id)
  JOIN run_questions q ON q.wait_id=w.wait_id AND q.question_id=w.target_ref AND q.run_id=g.origin_run_id
  JOIN task_runs r ON r.run_id=q.run_id AND r.task_id=q.task_id
  JOIN tasks t ON t.id=r.task_id JOIN assistant_task_owners k ON k.task_id=t.id
  JOIN task_revisions h ON h.task_id=t.id AND h.revision=r.contract_revision
  JOIN run_assignments x ON x.run_id=r.run_id AND x.task_id=t.id
  JOIN run_results z ON z.assignment_id=x.assignment_id AND z.kind='waiting' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL
  WHERE w.wait_id=? AND w.kind='user_input' AND w.state='open' AND w.target_version=1 AND w.deadline_at>?
   AND g.version=1 AND g.closed_at IS NULL AND g.successor_run_id IS NULL AND g.success_stage='resume'
   AND q.version=w.target_version AND q.state='pending' AND q.prompt=? AND q.options_json='[]' AND q.answer IS NULL
   AND q.answer_request_key IS NULL AND q.answered_at IS NULL AND q.answer_digest IS NULL
   AND q.generation=r.generation AND q.contract_revision=r.contract_revision AND q.control_revision=r.control_revision
   AND t.session_id=? AND k.assistant_id=? AND t.task_kind IN ('general','discovery') AND t.status='waiting_user'
   AND t.status_reason='input_required' AND t.control_intent='run' AND r.control_revision=t.control_revision
   AND r.contract_revision=t.current_contract_revision AND r.cause_kind='admission' AND r.stage='initial'
   AND r.state='waiting' AND x.state='ended' AND x.ended_at IS NOT NULL AND x.fence=1
   AND NOT EXISTS(SELECT 1 FROM run_wait_members m WHERE m.group_id=g.group_id AND m.wait_id<>w.wait_id)
   AND NOT EXISTS(SELECT 1 FROM run_wait_receipts u WHERE u.wait_id=w.wait_id)
   AND NOT EXISTS(SELECT 1 FROM task_runs y WHERE y.task_id=t.id AND y.run_id<>r.run_id)
   AND NOT EXISTS(SELECT 1 FROM run_assignments y WHERE y.task_id=t.id AND y.assignment_id<>x.assignment_id)
   AND NOT EXISTS(SELECT 1 FROM run_model_charges y WHERE y.assignment_id=x.assignment_id AND y.state<>'known')
   AND NOT EXISTS(SELECT 1 FROM task_acceptances y WHERE y.task_id=t.id)
   AND NOT EXISTS(SELECT 1 FROM run_dependencies y WHERE y.task_id=t.id)
   AND NOT EXISTS(SELECT 1 FROM action_plans y WHERE y.task_id=t.id)
   AND NOT EXISTS(SELECT 1 FROM ops_operations y WHERE y.task_id=t.id)
   AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership y WHERE y.task_id=t.id AND y.input_id<>r.cause_ref)
   AND NOT EXISTS(SELECT 1 FROM run_inputs y WHERE y.run_id=r.run_id AND y.input_id<>r.cause_ref)`)
   .get(waitId,now,discoveryReviewNotice,a.displaySessionId,a.assistantId)
 if(!row||row.content_digest!==row.contract_hash||hash(String(row.contract_json))!==row.contract_hash||
    hash(String(row.body_json))!==row.body_hash||!isDeepStrictEqual(JSON.parse(String(row.body_json)),{
     kind:'waiting',summary:'等待用户决定：'+discoveryReviewNotice,question:{prompt:discoveryReviewNotice}}))return
 const taskId=String(row.task_id),hint=discoveryHint(d,{sessionId:a.displaySessionId,taskId})
 if(hint?.state!=='settled'||!hint.manualOnly||hint.targets||hint.counts.total!==1||hint.counts.admitted!==1)return
 return receiptIn(d,row,waitId,now,a,hint)
}

function receiptIn(d:Sql,row:Row,waitId:string,now:number,a:NonNullable<ReturnType<typeof currentAssistantIn>>,
 hint:{requestKey:string;revision:number;target:string;connectionId:string;connectionRevision:number;planId:string}){
 const taskId=String(row.task_id)
 const l=d.prepare('SELECT lease_id FROM discovery_scan_leases WHERE request_key=?').get(hint.requestKey)
 if(!l)return
 const batchId=String(l.lease_id),pin=nativeReceiptIn(d,batchId)
 if(!pin)return
 const {proof:p,source:r}=pin
 if(pin.originGeneration!==row.generation||r.generation!==row.generation||pin.planRevision!==hint.revision||
    pin.ip!==hint.target||r.provider_id!==hint.connectionId||r.provider_revision!==hint.connectionRevision||
    r.request_key!==hint.requestKey||r.plan_id!==hint.planId||!r.remote_scan_id||
    p.complete!==true||p.target!==pin.ip||p.outcome!=='complete'||p.total!==1||p.succeeded!==1||
    ![p.failed,p.partial,p.canceled,p.skipped].every(x=>x===null||x===0)||
    ![p.streamCount,p.mirrorCount].every(x=>x===0||x===1)||p.streamCount!==1&&p.mirrorCount!==1||
    r.status!=='completed'||r.reason!==null||r.coverage!==100||r.observation_count!==1||
    typeof row.applied_at!=='number'||typeof r.started_at!=='number'||typeof r.submitted_at!=='number'||
    typeof p.sampledAt!=='number'||typeof r.received_at!=='number'||!(row.applied_at<=r.started_at&&
      r.started_at<=r.submitted_at&&r.submitted_at<=p.sampledAt&&p.sampledAt<=r.received_at&&r.received_at<=now))return
 const plan=d.prepare(`SELECT scope_json FROM discovery_plans JOIN discovery_native_review ON plan_id=id
   WHERE id=? AND revision=? AND review_state='ready'`).get(hint.planId,hint.revision)
 if(!plan)return
 const {review,scope}=JSON.parse(String(plan.scope_json))
 if(!isDeepStrictEqual(JSON.parse(String(r.binding_json)),{...review,connectionId:hint.connectionId,kind:'inband_ssh',
    scope,planRevision:hint.revision,originGeneration:row.generation}))return
 const c=d.prepare(`SELECT c.*,o.observation_id,o.payload_json AS sample FROM discovery_candidates c
   JOIN discovery_observations o ON o.object_ref=c.admitted_asset_ref AND o.observation_id=json_extract(c.payload_json,'$.observationIds[0]')
   JOIN discovery_identity_aliases s ON s.object_ref=o.object_ref AND s.alias_kind='serial' AND s.alias_value=c.primary_identity_value
   WHERE c.batch_id=? AND c.status='admitted' AND c.conflict_asset_ref IS NULL AND c.primary_identity_kind='serial'
    AND json_array_length(c.payload_json,'$.observationIds')=1 AND o.channel='inband_ssh' AND o.sampled_at=? AND o.received_at=?`)
   .get(batchId,p.sampledAt,r.received_at)
 if(!c||typeof c.admitted_asset_ref!=='string'||d.prepare('SELECT 1 FROM discovery_candidates WHERE batch_id=? AND candidate_id<>?').get(batchId,c.candidate_id!))return
 const evidence=JSON.parse(String(c.payload_json)),sample=JSON.parse(String(c.sample)),candidateId=String(c.candidate_id)
 if(sample.address!==pin.ip||sample.sourceKey!=='mcp:'+hint.connectionId||sample.serial!==c.primary_identity_value||
    !isDeepStrictEqual(evidence.samples,[sample])||digest([sample])!==r.input_digest||
    'obs:'+digest([batchId,sample])!==c.observation_id)return
 // Recompute the exact pre-admission, single-ready-row snapshot and card key.
 // A manual asset import, another selection, display, or revision cannot match.
 const preview=digest([batchId,[{candidateId,status:'ready',conflictAssetRef:null,objectRef:null,
   primary:{kind:c.primary_identity_kind,value:c.primary_identity_value},evidence}]])
 const card='cluskit-card-'+digest([a.assistantId,a.displaySessionId,a.revision,{action:'cluskit.discovery.review',batchId,digest:preview}])
 const key='card:'+digest([a.displaySessionId,card,'admit_selected'])
 const admission=d.prepare(`SELECT result_json FROM asset_identity_commands WHERE request_key=? AND command_kind='admit_batch'
    AND request_digest=? AND created_at>=? AND created_at<=?`).get(key,digest([batchId,preview,[candidateId],'用户确认纳管选定候选']),r.received_at,now)
 if(!admission||!isDeepStrictEqual(JSON.parse(String(admission.result_json)),{batchId,items:[
   {candidateId,status:'admitted',objectRef:c.admitted_asset_ref,reason:null}]}))return
 return {taskId,batchId,objectRef:c.admitted_asset_ref,groupId:String(row.group_id),questionId:String(row.question_id),origin:String(row.run_id),
  receipt:pin.digest,proof:digest([row.run_id,waitId,pin.digest,key,admission.result_json])}
}

// Read-only projection for a bound task query. No card, mutable target, grant,
// or scan request is returned. Keep discoveryHint restricted to open Waits.
export function reviewedDiscoveryHistoryIn(d:Sql,sessionId:string,taskId:string,generation:number){
 const a=currentAssistantIn(d)
 if(!a||a.displaySessionId!==sessionId)return
 const [row,other]=d.prepare(`SELECT r.task_id,r.run_id,r.generation,z.applied_at,w.wait_id,u.event_id,u.payload_hash,u.evidence_ref,
    i.trigger_id,j.quote,f.body_json,f.body_hash,p.id AS plan_id,p.name,p.revision,p.connection_id,m.revision AS connection_revision
   FROM tasks t JOIN assistant_task_owners k ON k.task_id=t.id JOIN task_runs r ON r.task_id=t.id
   JOIN runtime_state b ON b.singleton=1 AND b.recovery_quarantine=0 AND b.recovery_generation=r.generation
   JOIN assistant_inputs i ON i.input_id=r.cause_ref AND i.session_id=t.session_id
   JOIN assistant_intents j ON j.derived_input_id=i.input_id AND j.kind='accept' AND j.state='committed'
   JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id AND json_extract(tr.payload_json,'$.content')=j.quote
   JOIN run_assignments x ON x.run_id=r.run_id AND x.state='ended'
   JOIN run_results z ON z.assignment_id=x.assignment_id AND z.kind='waiting' AND z.stale_reason IS NULL
   JOIN run_wait_groups g ON g.origin_run_id=r.run_id AND g.closed_at IS NOT NULL
   JOIN run_wait_members w ON w.group_id=g.group_id AND w.kind='user_input' AND w.state='satisfied'
   JOIN run_questions q ON q.wait_id=w.wait_id AND q.state='superseded' AND q.answer IS NULL AND q.prompt=?
   JOIN run_wait_receipts u ON u.wait_id=w.wait_id AND u.source='ledger:discovery_admission'
   JOIN task_runs y ON y.run_id=g.successor_run_id AND y.cause_kind='wait_group' AND y.cause_ref=g.group_id
    AND y.task_id=t.id AND y.generation=r.generation AND y.contract_revision=r.contract_revision AND y.control_revision=r.control_revision
    AND y.stage='discovery_receipt' AND y.state='completed' AND y.model_ref IS NULL
   JOIN run_assignments v ON v.run_id=y.run_id AND v.state='ended' AND v.execution_session_id='host:discovery:'||y.run_id
   JOIN run_results f ON f.assignment_id=v.assignment_id AND f.kind='ready' AND f.request_key='host:discovery:'||u.event_id
    AND f.applied_at IS NOT NULL AND f.stale_reason IS NULL
   JOIN discovery_native_receipts n ON u.evidence_ref='native-discovery:'||n.receipt_sha256
   JOIN discovery_scan_leases l ON l.lease_id=n.lease_id JOIN discovery_plans p ON p.id=l.plan_id
   JOIN mcp_connections m ON m.id=p.connection_id AND m.enabled=1 AND m.handshake_state='healthy'
   WHERE t.id=? AND t.session_id=? AND t.control_intent='run' AND k.assistant_id=? AND r.generation=?
    AND t.current_contract_revision=r.contract_revision AND t.control_revision=r.control_revision
    AND r.cause_kind='admission' AND r.state='completed' AND r.stage='initial'
    AND ((t.status='waiting_user' AND t.status_reason='acceptance_required') OR
     (t.status='completed' AND t.status_reason='accepted' AND EXISTS(SELECT 1 FROM task_acceptances ac
       WHERE ac.task_id=t.id AND ac.decision='accepted' AND ac.task_revision=r.contract_revision AND ac.verified_output_sha256=f.body_hash)))
    AND NOT EXISTS(SELECT 1 FROM task_runs x WHERE x.task_id=t.id AND x.run_id NOT IN (r.run_id,y.run_id))
    AND p.enabled=0 AND p.source_kind='inband_ssh' AND p.updated_at<=tr.received_at
    AND NOT EXISTS(SELECT 1 FROM discovery_mcp_plans m WHERE m.plan_id=p.id)
    LIMIT 2`).all(discoveryReviewNotice,taskId,sessionId,a.assistantId,generation)
 if(!row||other||typeof row.quote!=='string'||row.body_hash!==hash(String(row.body_json)))return
 const request=discoveryReference(row.quote)
 if(!request?.manualOnly||request.targets||request.name!==row.name||request.revision!==row.revision)return
 const requestKey='reviewed-plan:'+digest([a.assistantId,a.revision,taskId,row.trigger_id])
 const pin=receiptIn(d,row,String(row.wait_id),Date.now(),a,{...request,requestKey,planId:String(row.plan_id),
   connectionId:String(row.connection_id),connectionRevision:Number(row.connection_revision)})
 if(!pin||pin.proof!==row.event_id||pin.proof!==row.payload_hash||row.evidence_ref!=='native-discovery:'+pin.receipt||
    !isDeepStrictEqual(JSON.parse(String(row.body_json)).evidenceRefs,[row.evidence_ref,'admission-receipt:'+pin.proof]))return
 return {lease_id:pin.batchId,admitted_asset_ref:pin.objectRef}
}
