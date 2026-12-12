import {assertRuntimeOwner,type RuntimeOwner} from './runtime-owner.ts'
import {createHash} from 'node:crypto'
import {currentAssistantIn,assertTaskAssistantIn} from './assistant-identity.ts'
import {assertPortableExperience} from './experience-privacy.ts'
import type {Sql,Row} from './db.ts'

const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
export type IncidentCloseRef=Readonly<{sessionId:string;incidentId:string;expectedRevision:number;
  expectedGeneration:number;expectedBindingRevision:number;expectedSourceSha256?:string}>
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_.:@/+\-]{1,250}$/u.test(v)
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)

// Matches Incidents.closeAfterServing's domain separator and exact field order.
// A valid note hash is neither an owner proof nor a permission to sign.
export function reviewableClosure(ref:IncidentCloseRef,key:unknown,note:unknown,plan:unknown,input:unknown):boolean{
  if(!id(key)||!id(plan)||!digest(input)||typeof note!=='string'||!note.length||note.length>2048||
    note.trim()!==note||/[\u0000-\u001f\u007f]/u.test(note))return false
  try{assertPortableExperience(note)}catch{return false}
  const fence={i:ref.incidentId,key,rev:ref.expectedRevision-1,gen:ref.expectedGeneration}
  return sha(JSON.stringify(['verified-serving-close',fence,note,ref.sessionId,plan]))===input
}

/** Read-only proof shared by owner close and historical review. No authority
 * to run, sign, catch up old closes or to infer an owner from visibility. */
export function readIncidentReviewSourceIn(db:Sql,ref:IncidentCloseRef,principalKind:unknown){
  return principalKind==='owner'?reviewSource(db,ref,false):null
}
function reviewSource(db:Sql,ref:IncidentCloseRef,recheck:boolean){
  if(!ref||!id(ref.sessionId)||!id(ref.incidentId)||
     ![ref.expectedGeneration,ref.expectedRevision,ref.expectedBindingRevision].every(v=>Number.isSafeInteger(v)&&v>0)||
     (ref.expectedSourceSha256!==undefined&&!digest(ref.expectedSourceSha256)))return null
  const owner=currentAssistantIn(db)
  if(!owner||owner.displaySessionId!==ref.sessionId||owner.revision!==ref.expectedBindingRevision||
     !db.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?')
       .get(ref.expectedGeneration))return null

  const [fact,duplicate]=db.prepare(`SELECT i.task_id,c.request_key,c.input_digest,json_extract(c.detail_json,'$.note') AS note,
    p.serving_plan_id,p.basis_digest,p.target_ref,json_extract(p.plan_json,'$.profile.revision') AS profile_revision,
    json_extract(p.plan_json,'$.profile.digest') AS profile_digest,v.verification_id,v.evidence_digest,
    l.receipt_id,e.receipt_id AS exit_id,s.operation_id,r.attempt_id,r.evidence_id,a.physical_key,a.revision AS asset_revision,
    t.control_revision,t.current_contract_revision,tr.content_digest,tr.contract_json,
    rq.rowid AS verified_pos,rq.created_at AS verified_request,rq.request_key AS verified_key,rs.created_at AS verified_at
    FROM incidents i JOIN incident_qualification q USING(incident_id)
    JOIN incident_commands c ON c.incident_id=i.incident_id AND c.action='close' AND c.revision=i.revision
    JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident' AND t.session_id=? AND t.control_intent='run' AND t.status<>'cancelled'
    JOIN task_revisions tr ON tr.task_id=t.id AND tr.revision=t.current_contract_revision
    JOIN assistant_task_owners n ON n.task_id=t.id AND n.assistant_id=?
    JOIN incident_rechecks r ON r.attempt_id=q.recheck_attempt_id AND r.incident_id=i.incident_id
      AND r.generation=c.generation AND r.outcome='healthy' AND r.evidence_id=i.nhc_evidence_id
    JOIN ops_assets a ON a.object_ref=i.target_ref AND a.kind='node' AND a.lifecycle_state='in_service'
    JOIN serving_plans p ON p.serving_plan_id=json_extract(c.detail_json,'$.recovery.servingPlanId')
      AND p.scope_kind='node' AND p.target_ref=i.target_ref AND p.state='activated' AND p.generation=c.generation
      AND json_extract(p.plan_json,'$.sourceSessionId')=t.session_id AND json_extract(p.plan_json,'$.bindingRevision')=?
      AND json_extract(p.plan_json,'$.incidentRecovery.proof.physicalKey')=a.physical_key
      AND json_extract(p.plan_json,'$.incidentRecovery.proof.incidentId')=i.incident_id
      AND json_extract(p.plan_json,'$.incidentRecovery.proof.incidentTaskId')=t.id
    JOIN serving_owner_receipts h ON h.kind='incident_requalification_handoff' AND h.request_key=json_extract(p.plan_json,'$.incidentRecovery.handoffKey')
      AND json_extract(h.result_json,'$.incidentId')=i.incident_id AND json_extract(h.result_json,'$.incidentRevision')=i.revision-1
      AND json_extract(h.result_json,'$.recheckAttemptId')=r.attempt_id AND json_extract(h.result_json,'$.physicalKey')=a.physical_key
    JOIN asset_lifecycle_receipts l ON l.receipt_id=json_extract(c.detail_json,'$.recovery.lifecycleReceiptId')
      AND l.evidence_ref='serving-plan:'||p.serving_plan_id AND l.object_ref=i.target_ref AND l.to_state='in_service'
    JOIN serving_steps s ON s.serving_plan_id=p.serving_plan_id AND s.object_ref=i.target_ref AND s.kind='online' AND s.state='completed'
    JOIN ops_effect_receipts e ON e.operation_id=s.operation_id AND e.generation=c.generation
      AND e.remote_exit_verified=1 AND e.remote_execution_state='EXITED' AND e.outcome='completed'
    JOIN serving_verifications v ON v.step_id=s.step_id AND v.serving_plan_id=p.serving_plan_id AND v.object_ref=i.target_ref
    JOIN serving_owner_receipts rs ON rs.kind='incident_recovery_probe_result' AND json_extract(rs.result_json,'$.state')='verified'
      AND json_extract(rs.result_json,'$.verificationId')=v.verification_id
    JOIN serving_owner_receipts rq ON rq.request_key=json_extract(rs.result_json,'$.requestKey') AND rq.kind='incident_recovery_probe_request'
      AND rs.request_key='probe-result:'||rq.request_key AND json_extract(rq.result_json,'$.sessionId')=t.session_id
      AND json_extract(rq.result_json,'$.incidentId')=i.incident_id AND json_extract(rq.result_json,'$.servingPlanId')=p.serving_plan_id
    WHERE i.incident_id=? AND i.revision=? AND c.generation=? AND i.status='closed' AND i.current_step=5
      AND q.closed_at=c.saved_at AND i.updated_at=c.saved_at AND q.previous_state='in_service'
      AND json_extract(c.detail_json,'$.recovery.incidentId')=i.incident_id AND json_extract(c.detail_json,'$.recovery.targetRef')=p.target_ref
      AND json_extract(c.detail_json,'$.lifecycle')='in_service' AND json_extract(c.detail_json,'$.recovery.generation')=c.generation
      AND EXISTS(SELECT 1 FROM json_each(c.detail_json,'$.recovery.evidenceRefs') WHERE value='serving-verification:'||v.verification_id)
      AND EXISTS(SELECT 1 FROM json_each(c.detail_json,'$.recovery.evidenceRefs') WHERE value='ops-effect-receipt:'||e.receipt_id)
      AND v.window_started_at>=rq.created_at AND v.recorded_at<=rs.created_at AND rs.created_at<=c.saved_at
    LIMIT 2`).all(ref.sessionId,owner.assistantId,owner.revision,ref.incidentId,ref.expectedRevision,ref.expectedGeneration)
  if(!fact||duplicate||!reviewableClosure(ref,fact.request_key,fact.note,fact.serving_plan_id,fact.input_digest)||
     !digest(fact.evidence_digest)||!digest(fact.profile_digest)||typeof fact.profile_revision!=='number'||
     !Number.isSafeInteger(fact.profile_revision)||fact.profile_revision<1)return null

  const failed=db.prepare(`SELECT o.observation_id,o.digest
    FROM serving_owner_receipts rq JOIN serving_owner_receipts rs ON rs.request_key='probe-result:'||rq.request_key
      AND rs.kind='incident_recovery_probe_result' AND json_extract(rs.result_json,'$.state')='failed'
      AND json_extract(rs.result_json,'$.requestKey')=rq.request_key
    JOIN serving_observations o ON o.serving_plan_id=? AND o.object_ref=? AND json_extract(o.source_json,'$.refreshKey')=rq.request_key
      AND o.kind='probe' AND o.outcome='unhealthy' AND json_type(o.source_json,'$.result.raw.healthy')='false'
      AND json_extract(o.source_json,'$.result.raw.objectRef')=o.object_ref
      AND json_extract(o.source_json,'$.result.raw.physicalKey')=?
      AND json_extract(o.source_json,'$.result.sourceDigest')=o.digest
    WHERE rq.kind='incident_recovery_probe_request' AND json_extract(rq.result_json,'$.servingPlanId')=o.serving_plan_id
      AND json_extract(rq.result_json,'$.incidentId')=? AND json_extract(rq.result_json,'$.sessionId')=?
      AND rq.rowid<? AND o.observed_at>=rq.created_at AND o.recorded_at<=rs.created_at AND rs.created_at<=?
    ORDER BY rq.rowid DESC,o.rowid DESC LIMIT 1`).get(fact.serving_plan_id!,fact.target_ref!,fact.physical_key!,ref.incidentId,ref.sessionId,
      fact.verified_pos!,fact.verified_request!)
  if(!failed||!digest(failed.digest)||!id(failed.observation_id)||!digest(fact.input_digest)||
    typeof fact.physical_key!=='string'||!fact.physical_key||typeof fact.contract_json!=='string'||
    sha(fact.contract_json)!==fact.content_digest)return null
  if(recheck&&!verifyOriginals(db,fact,failed))return null
  const source=sha(JSON.stringify(['incident-recovery-review-v1',owner.assistantId,owner.revision,ref.expectedGeneration,
   ref.incidentId,ref.expectedRevision,fact.task_id,fact.input_digest,fact.serving_plan_id,fact.profile_revision,fact.profile_digest,fact.basis_digest,
   fact.physical_key,fact.attempt_id,fact.evidence_id,fact.operation_id,fact.exit_id,fact.receipt_id,
   failed.observation_id,failed.digest,fact.verification_id,fact.evidence_digest]))
  if(ref.expectedSourceSha256!==undefined&&ref.expectedSourceSha256!==source)return null
  return Object.freeze({sourceSha256:source,profileRevision:fact.profile_revision,closeDigest:fact.input_digest,
    assistantSha256:sha(JSON.stringify(['assistant',owner.assistantId])),physicalKeySha256:sha(JSON.stringify(['physical',fact.physical_key])),
    assetRevision:Number(fact.asset_revision),contractRevision:Number(fact.current_contract_revision),contractSha256:fact.content_digest,
    controlRevision:Number(fact.control_revision),failedObservationId:failed.observation_id,failedDigest:failed.digest})
}

// Match the serving wire's lexical (not locale-dependent) key order, on
// bounded ledger JSON only. Never import a provider or invoke a live probe.
function evidenceHash(value:unknown):string{
  function canonical(x:unknown,depth:number):string{
    if(depth>32)throw Error('invalid_review_json')
    if(Array.isArray(x))return '['+x.map(v=>canonical(v,depth+1)).join(',')+']'
    if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+
      canonical((x as Record<string,unknown>)[k],depth+1)).join(',')+'}'
    if(x===undefined||typeof x==='number'&&!Number.isFinite(x))throw Error('invalid_review_json')
    return JSON.stringify(x)
  }
  return sha(canonical(value,0))
}
function verifyOriginals(db:Sql,fact:Row,failed:Row):boolean{
  if(!digest(fact.evidence_digest)||!digest(failed.digest)||!id(failed.observation_id))return false
  const verified=db.prepare(`SELECT v.evidence_json,v.window_started_at,v.window_completed_at,v.step_id,p.plan_json
    FROM serving_verifications v JOIN serving_plans p USING(serving_plan_id) WHERE v.verification_id=?
    AND length(CAST(v.evidence_json AS BLOB))<=2097152 AND length(CAST(p.plan_json AS BLOB))<=2097152`).get(fact.verification_id!)
  if(!verified)return false
  const observation=db.prepare(`SELECT source_json,kind,observed_at,digest,outcome FROM serving_observations
    WHERE observation_id=? AND serving_plan_id=? AND object_ref=? AND length(CAST(source_json AS BLOB))<=1048576`)
  const read=(key:string)=>observation.get(key,fact.serving_plan_id!,fact.target_ref!)
  try{
    const plan=JSON.parse(String(verified.plan_json)),{digest:profileDigest,...profile}=plan.profile
    if(evidenceHash(profile)!==profileDigest||plan.qualification.basisDigest!==fact.basis_digest||
      plan.members.length!==1||plan.members[0].objectRef!==fact.target_ref||plan.members[0].physicalKey!==fact.physical_key||
      !Number.isSafeInteger(profile.stabilityWindowMs)||
      Number(verified.window_completed_at)-Number(verified.window_started_at)<profile.stabilityWindowMs)return false
    const original=read(failed.observation_id)
    if(!original||evidenceHash(JSON.parse(String(original.source_json)).result.raw)!==failed.digest)return false
    const items=JSON.parse(String(verified.evidence_json))
    if(!Array.isArray(items)||items.length<2||items.length>10000||evidenceHash(items)!==fact.evidence_digest)return false
    const channels=new Set<string>()
    let remaining=8*1024*1024
    for(const item of items){
      if(!id(item?.observationId)||!digest(item.digest)||!Number.isSafeInteger(item.observedAt))return false
      const row=read(item.observationId)
      if(!row||row.digest!==item.digest||row.observed_at!==item.observedAt||
         item.observedAt<Number(fact.verified_request)||item.observedAt>Number(fact.verified_at)||
         (remaining-=Buffer.byteLength(String(row.source_json)))<0)return false
      const payload=JSON.parse(String(row.source_json)),raw=payload.result.raw
      if(payload.stepId!==verified.step_id||payload.refreshKey!==fact.verified_key||
         payload.result.sourceDigest!==item.digest||evidenceHash(raw)!==item.digest||
         raw.objectRef!==fact.target_ref||raw.physicalKey!==fact.physical_key||
         (row.kind==='scheduler'?raw.serving!==true||row.outcome!=='serving':
          row.kind==='probe'?raw.healthy!==true||row.outcome!=='healthy':true))return false
      channels.add(String(row.kind))
    }
    return channels.size===2
  }catch(error){
    if(error instanceof Error&&'errcode' in error)throw error
    return false
  }
}

/** Original event plus current evidence only. This is not an owner invocation:
 * no caller can supply a task, session, generation, note or replacement proof. */
export function reproveIncidentReviewIn(db:Sql,eventKey:string,owner:RuntimeOwner){
  assertRuntimeOwner(owner)
  if(owner.role!=='daemon'||!digest(eventKey))return null
  return eventProofIn(db,eventKey)
}
export type IncidentPreviewRef=Readonly<Omit<IncidentCloseRef,'expectedSourceSha256'>&{
  taskId:string;expectedControlRevision:number;expectedPreviewSha256?:string}>

/** Locate only this current owner-task's exact immutable close. Never infer
 * authority from a displayed task, an event identifier, or a scope label. */
export function incidentPreviewEvidenceIn(db:Sql,q:IncidentPreviewRef,principalKind:unknown){
  if(principalKind!=='owner'||!q||!id(q.taskId)||!id(q.sessionId)||!id(q.incidentId)||
    ![q.expectedRevision,q.expectedControlRevision,q.expectedGeneration,q.expectedBindingRevision]
      .every(v=>Number.isSafeInteger(v)&&v>0)||
    (q.expectedPreviewSha256!==undefined&&!digest(q.expectedPreviewSha256)))return null
  const owner=currentAssistantIn(db)
  if(!owner||owner.displaySessionId!==q.sessionId||owner.revision!==q.expectedBindingRevision)return null
  const task=assertTaskAssistantIn(db,q.sessionId,q.taskId)
  if(task.session_id!==q.sessionId||task.task_kind!=='incident'||task.control_revision!==q.expectedControlRevision)return null
  const [row,duplicate]=db.prepare(`SELECT e.event_key,e.trigger_sha256,json_extract(c.detail_json,'$.recovery.servingPlanId') AS plan_id
    FROM incidents i JOIN incident_commands c ON c.incident_id=i.incident_id AND c.action='close' AND c.revision=i.revision
    JOIN incident_recovery_review_events e ON e.close_digest=c.input_digest AND e.generation=c.generation AND e.created_at=c.saved_at
    WHERE i.task_id=? AND i.incident_id=? AND i.revision=? AND e.generation=? AND e.binding_revision=?
       AND e.control_revision=? LIMIT 2`).all(q.taskId,q.incidentId,q.expectedRevision,q.expectedGeneration,
         q.expectedBindingRevision,q.expectedControlRevision)
  if(!row||duplicate||!digest(row.event_key)||!digest(row.trigger_sha256)||!id(row.plan_id))return null
  const proof=eventProofIn(db,row.event_key)
  if(!proof||proof.taskId!==q.taskId||proof.generation!==q.expectedGeneration)return null
  return Object.freeze({...proof,eventKey:row.event_key,triggerSha256:row.trigger_sha256,planId:row.plan_id})
}

function eventProofIn(db:Sql,eventKey:string){
  const [row,duplicate]=db.prepare(`SELECT e.*,c.request_key,c.incident_id,c.revision,t.id AS task_id,t.session_id
    FROM incident_recovery_review_events e JOIN incident_commands c ON c.input_digest=e.close_digest
     AND c.action='close' AND c.generation=e.generation AND c.saved_at=e.created_at
    JOIN incidents i ON i.incident_id=c.incident_id AND i.revision=c.revision
    JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident'
    WHERE e.event_key=? AND NOT EXISTS(SELECT 1 FROM asset_drift_events a WHERE a.object_ref=i.target_ref
     AND (a.observed_at>e.created_at OR a.created_at>e.created_at))
    AND NOT EXISTS(SELECT 1 FROM incidents later WHERE later.target_ref=i.target_ref AND later.incident_id<>i.incident_id
     AND later.created_at>=e.created_at) LIMIT 2`).all(eventKey)
  if(!row||duplicate||!id(row.task_id)||!id(row.session_id)||!id(row.incident_id)||!digest(row.source_sha256)||
    row.kind!=='incident_recovery_review'||row.version!==1||!Number.isSafeInteger(row.created_at)||
    sha(JSON.stringify(['incident-recovery-event-v1',row.request_key]))!==eventKey)return null
  const generation=Number(row.generation),binding=Number(row.binding_revision)
  const source=reviewSource(db,{sessionId:row.session_id,incidentId:row.incident_id,expectedRevision:Number(row.revision),
    expectedGeneration:generation,expectedBindingRevision:binding,expectedSourceSha256:row.source_sha256},true)
  if(!source||source.closeDigest!==row.close_digest||source.assistantSha256!==row.assistant_sha256||
     source.physicalKeySha256!==row.physical_key_sha256||source.assetRevision!==row.asset_revision||
     source.contractRevision!==row.contract_revision||source.contractSha256!==row.contract_sha256||
     source.controlRevision!==row.control_revision)return null
  const trigger=sha(JSON.stringify(['incident-review-trigger-v1',eventKey,row.kind,row.version,source.closeDigest,
    generation,binding,source.assistantSha256,source.physicalKeySha256,source.assetRevision,source.contractRevision,
    source.contractSha256,source.controlRevision,source.sourceSha256,row.created_at]))
  return trigger===row.trigger_sha256?Object.freeze({taskId:row.task_id,generation,sourceSha256:source.sourceSha256,
    profileRevision:source.profileRevision}):null
}
