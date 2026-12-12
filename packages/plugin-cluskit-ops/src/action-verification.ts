import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {ActionBindingAdapter} from '@cluskit/plugin-ops-store'

/** A deliberately narrow checker: execution completion, not quality coverage,
 * configuration correctness, drain or restoration of serving traffic. */
export const verifyNativeExecution:NonNullable<ActionBindingAdapter['validateVerificationIn']>=(tx,frozen,evidenceRefs)=>{
 if(canonicalMcpJson(frozen.verify)!==canonicalMcpJson({kind:'remote_exit'})||
  canonicalMcpJson(frozen.expectedEffect)!==canonicalMcpJson({kind:'execution_completed'}))throw Error('action_verification_unavailable')
 const receiptIds=evidenceRefs.filter(ref=>ref.startsWith('ops-effect-receipt:')).map(ref=>ref.slice('ops-effect-receipt:'.length))
 if(!receiptIds.length||receiptIds.length>32)throw Error('action_verification_evidence_required')
 const proof=tx.prepare(`SELECT r.receipt_id FROM ops_effect_receipts r JOIN ops_operations o USING(operation_id)
  JOIN ops_operation_bindings b USING(operation_id) JOIN ops_waits w ON w.operation_id=o.operation_id
  WHERE r.receipt_id=? AND o.operation_id=? AND o.provider_id=? AND o.request_key=? AND b.provider_revision=? AND o.generation=?
  AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.generation=o.generation AND r.remote_job_id=o.remote_job_id
  AND length(trim(r.remote_job_id))>0 AND o.effect_state='completed' AND r.outcome='completed'
  AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND length(r.remote_exit_generation)=32
  AND r.remote_exit_generation NOT GLOB '*[^0123456789abcdef]*' AND length(CAST(r.remote_exit_generation AS BLOB))=32
  AND w.closed_at IS NOT NULL AND w.close_reason='remote_exit_completed'`)
 if(!receiptIds.some(receiptId=>proof.get(receiptId,frozen.operationId,frozen.providerId,frozen.requestKey,frozen.providerRevision,frozen.generation)))throw Error('action_verification_evidence_required')
}
