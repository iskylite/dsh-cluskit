import type {OpsStore} from '@cluskit/plugin-ops-store'
import {currentAssistantIn} from '@cluskit/plugin-ops-store'
import {sha} from './skill-publish.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type ProjectionPointer={
  sessionId:string;messageId:string;projectionId:string;taskId:string;
  generation:number;bindingRevision:number;controlRevision:number;contractRevision:number
}
function validPointer(q:ProjectionPointer){
  if(!q||![q.taskId,q.messageId,q.projectionId,q.sessionId].every(v=>typeof v==='string'&&v.length>0)||
    ![q.bindingRevision,q.generation,q.contractRevision,q.controlRevision].every(Number.isSafeInteger))return false
  return true
}

/** Input for this read-only verifier is a local non-inherited record from the
 * owner's SessionQuery, never the caller's copy of the assistant's text.
 * Returned evidence is not a capability, an approval, or permission to sign.
 */
export function projectionCorrectionIn(tx:Tx,q:ProjectionPointer,snapshot:unknown,principalKind:unknown){
  // principalKind and snapshot must come from invocation/sessionQuery respectively,
  // not the request. Require an unambiguous local physical record after the fork.
  if(principalKind!=='owner'||!validPointer(q))return null
  const src=snapshot as {session?:{id?:string};events?:unknown[];inheritedEventCount?:number}|null
  if(!src||src.session?.id!==q.sessionId||!Array.isArray(src.events)||typeof src.inheritedEventCount!=='number'||
    !Number.isSafeInteger(src.inheritedEventCount)||src.inheritedEventCount<0||src.inheritedEventCount>=src.events.length)return null
  // SessionLogSnapshot is contiguous, with seq starting at zero. Never accept
  // a clone of an inherited record just because it occurs again at the tail.
  const matches=src.events.filter(item=>{
    const r=item as {type?:string;data?:Record<string,unknown>}|null
    return r?.type==='plugin:cluskit/assistant-output'&&(r.data?.messageId===q.messageId||r.data?.projectionId===q.projectionId)
  })
  if(matches.length!==1)return null
  const event:unknown=matches[0]
  const record=event as {type?:string;ignorable?:boolean;seq?:number;data?:Record<string,unknown>}|null
  const data=record?.data
  if(!record||record.type!=='plugin:cluskit/assistant-output'||record.ignorable!==true||
     typeof record.seq!=='number'||!Number.isSafeInteger(record.seq)||record.seq<src.inheritedEventCount||src.events[record.seq]!==record||
     !data||data.kind!=='reply'||data.messageId!==q.messageId||data.projectionId!==q.projectionId||
     typeof data.content!=='string'||!data.content.trim())return null
  const receipt=projectionLedgerIn(tx,q,record.seq)
  return receipt&&receipt.contentSha256===sha(data.content)&&receipt.inputId===data.inputId&&
    receipt.ownerCommandId===(data.ownerCommandId??null)?receipt:null
}

export type ProjectionReceipt=NonNullable<ReturnType<typeof projectionLedgerIn>>
/** Only after an owner-bound SessionQuery proof has been committed. A daemon
 * has no Session and cannot manufacture a turn or reconstruct one from text. */
export function projectionCurrentIn(tx:Tx,receipt:ProjectionReceipt):boolean{
  if(!validPointer(receipt)||!Number.isSafeInteger(receipt.seq)||receipt.seq<0)return false
  const current=projectionLedgerIn(tx,receipt,receipt.seq)
  return !!current&&JSON.stringify(current)===JSON.stringify(receipt)
}

function projectionLedgerIn(tx:Tx,q:ProjectionPointer,seq:number){
  const owner=currentAssistantIn(tx)
  if(!owner||owner.displaySessionId!==q.sessionId||owner.revision!==q.bindingRevision)return null
  const rt=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
  if(rt?.recovery_quarantine!==0||rt.recovery_generation!==q.generation)return null
  const row=tx.prepare(`SELECT p.input_id,p.owner_command_id,p.content,p.created_at,
      t.scope_label,c.content_digest,c.contract_json,
      m.mandate_id,m.body_hash,m.scope_json
    FROM assistant_projection_outbox p JOIN assistant_projection_owners o USING(projection_id)
    JOIN assistant_projection_deliveries d USING(projection_id,assistant_id)
    JOIN assistant_task_owners a ON a.assistant_id=o.assistant_id
    JOIN tasks t ON t.id=a.task_id
    JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
    JOIN work_mandates m ON m.task_id=t.id AND m.assistant_id=a.assistant_id AND m.contract_revision=c.revision
      AND m.contract_hash=c.content_digest AND m.issued_control=t.control_revision
      AND m.issuer_input_id IS p.input_id AND m.issuer_command_id IS p.owner_command_id
    WHERE m.binding_revision=? AND m.generation=? AND m.created_at<=p.created_at
      AND NOT EXISTS(SELECT 1 FROM work_mandate_revocations r WHERE r.mandate_id=m.mandate_id)
      AND NOT EXISTS(SELECT 1 FROM work_mandates other WHERE other.task_id=t.id
        AND other.contract_revision=c.revision AND other.mandate_id<>m.mandate_id)
      AND p.session_id=d.display_session_id AND p.message_id=d.message_id AND p.projected_at IS NOT NULL
      AND p.session_id=t.session_id AND t.control_intent='run' AND t.status<>'cancelled'
      AND p.projection_id=? AND p.kind='reply' AND d.projected_at IS NOT NULL
      AND d.message_id=? AND d.display_session_id=? AND o.assistant_id=?
      AND t.id=? AND t.control_revision=? AND t.current_contract_revision=?`)
    .get(q.bindingRevision,q.generation,q.projectionId,q.messageId,q.sessionId,owner.assistantId,q.taskId,q.controlRevision,q.contractRevision)
  if(!row||typeof row.content!=='string'||!row.content.trim()||
    typeof row.scope_label!=='string'||!row.scope_label.trim())return null
  if(typeof row.contract_json!=='string'||sha(row.contract_json)!==row.content_digest)return null
  try{
    if(JSON.parse(row.contract_json)?.scope_label!==row.scope_label)return null
    // WorkMandate v1 stores canonical JSON. Rebind neither an old reply to a
    // newer mandate nor a pre-existing owner command to a different scope.
    const scope=JSON.parse(String(row.scope_json)),contract=row.content_digest
    const digestInput=row.input_id===null?{commandId:row.owner_command_id,contract,scope}:{contract,scope,source:row.input_id}
    if(sha(JSON.stringify(digestInput))!==row.body_hash)return null
  }catch{return null}

  // projectRunIn can pick the first historical input/command; neither chronology
  // nor a current task_id proves attribution after a handback or source change.
  if(typeof row.input_id==='string'){
    const origin=tx.prepare(`SELECT h.result_json,h.intent_id,i.parent_input_id
      FROM assistant_inputs i JOIN assistant_input_owners io USING(input_id)
      JOIN assistant_input_ownership w USING(input_id)
      JOIN assistant_triggers trig USING(trigger_id)
      JOIN assistant_sources s USING(source_id)
      JOIN assistant_source_owners so ON so.source_id=s.source_id AND so.assistant_id=io.assistant_id
      JOIN assistant_intents it ON it.derived_input_id=i.input_id
      JOIN assistant_intent_decisions h ON h.intent_id=it.intent_id
      WHERE io.assistant_id=? AND i.input_id=? AND i.task_id=? AND i.session_id=? AND s.session_id=i.session_id
        AND i.state IN ('assigned','handled') AND s.enabled=1 AND s.kind='owner_ui' AND s.actor='owner'
        AND it.parent_input_id=coalesce(i.parent_input_id,i.input_id) AND it.kind='accept'
        AND it.state='committed' AND it.result_json=h.result_json AND h.disposition='committed'
        AND h.created_at<=? AND w.task_id=i.task_id AND w.mode='own' AND w.revision=1
        AND w.state IN ('assigned','delivered','included','handled') AND w.release_reason IS NULL
        AND w.control_revision=? AND w.task_revision=?
        AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership x WHERE x.input_id=i.input_id AND x.task_id<>i.task_id)
        AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership x WHERE x.input_id=i.parent_input_id)
        AND NOT EXISTS(SELECT 1 FROM assistant_intent_decisions x WHERE x.intent_id=it.intent_id
          AND x.disposition='committed' AND x.routing_decision_id<>h.routing_decision_id)`)
      .get(owner.assistantId,row.input_id,q.taskId,q.sessionId,row.created_at!,q.controlRevision,q.contractRevision)
    if(!origin)return null
    const result=JSON.parse(String(origin.result_json))
    if(result?.kind!=='accept'||result.taskId!==q.taskId||result.inputId!==row.input_id||
      result.intentId!==origin.intent_id||(result.parentInputId??null)!==origin.parent_input_id)return null
  }else if(typeof row.owner_command_id==='string'){
    const cmd=tx.prepare(`SELECT c.body_json,c.body_hash FROM action_owner_commands c
      WHERE c.issuer_kind='typed_command' AND c.input_id IS NULL AND c.command_id=? AND c.task_id=?
        AND c.assistant_id=? AND c.owner_session_id=? AND c.binding_revision=? AND c.generation=?
        AND c.contract_revision=? AND c.control_revision=? AND c.created_at<=?
        AND NOT EXISTS(SELECT 1 FROM action_owner_commands x WHERE x.task_id=c.task_id AND x.command_id<>c.command_id)
        AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership x WHERE x.task_id=c.task_id)`)
      .get(row.owner_command_id,q.taskId,owner.assistantId,q.sessionId,q.bindingRevision,q.generation,
        q.contractRevision,q.controlRevision,row.created_at!)
    if(!cmd||typeof cmd.body_json!=='string'||sha(cmd.body_json)!==cmd.body_hash)return null
    const body=JSON.parse(cmd.body_json)
    if(body?.issuer?.kind!=='typed_command'||body.taskId!==q.taskId||body.contractRevision!==q.contractRevision||
      body.controlRevision!==q.controlRevision||body.generation!==q.generation||body.bindingRevision!==q.bindingRevision)return null
  }else return null

  // Return identifiers and digests only; never echo extra request fields or text.
  return {assistantId:owner.assistantId,sessionId:q.sessionId,bindingRevision:q.bindingRevision,generation:q.generation,
    taskId:q.taskId,contractRevision:q.contractRevision,controlRevision:q.controlRevision,
    projectionId:q.projectionId,messageId:q.messageId,seq,contentSha256:sha(row.content),
    inputId:row.input_id,ownerCommandId:row.owner_command_id,mandateId:row.mandate_id,mandateDigest:row.body_hash}
}
