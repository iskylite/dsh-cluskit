// The task dock and an explicit owner follow-up share one proof.
export {discoveryHint,discoveryReference,discoveryCounts} from '@cluskit/plugin-ops-store'

// Once-only scans have no worker question. A settled scan alone is not a
// decision: require a card receipt for this batch and no unresolved rows.
export const onceResultSql=`CASE WHEN t.status='waiting_user' AND t.status_reason='discovery_result'
 AND t.control_intent='run' AND NOT EXISTS(SELECT 1 FROM run_questions q WHERE q.task_id=t.id AND q.state='pending') THEN (
 SELECT json_object('total',count(*),'admitted',sum(c.status='admitted'),'deferred',sum(c.status='deferred'))
 FROM discovery_scan_leases l JOIN discovery_occurrences o USING(lease_id)
 JOIN discovery_candidates c ON c.batch_id=l.lease_id
 WHERE l.request_key='once:'||t.id AND l.settled_at IS NOT NULL AND l.outcome_unknown=0
 AND l.remote_scan_id IS NOT NULL AND o.status='completed'
 AND EXISTS(SELECT 1 FROM asset_identity_commands a JOIN json_each(a.result_json,'$.items') i
  JOIN discovery_candidates decided ON decided.batch_id=l.lease_id AND decided.candidate_id=json_extract(i.value,'$.candidateId')
  WHERE a.request_key GLOB 'card:*' AND a.command_kind IN ('admit_batch','defer_batch')
  AND json_extract(a.result_json,'$.batchId')=l.lease_id AND json_extract(i.value,'$.status')=decided.status
  AND decided.status IN ('admitted','deferred'))
 HAVING count(*)>0 AND count(*)=sum(c.status IN ('admitted','deferred'))
 ) END`
export type OnceResult={total:number;admitted:number;deferred:number}
export function onceResultIn(tx:Parameters<Parameters<import('@cluskit/plugin-ops-store').OpsStore['readTx']>[0]>[0],taskId:string):OnceResult|undefined{
 const row=tx.prepare(`SELECT ${onceResultSql} AS result FROM tasks t WHERE t.id=?`).get(taskId)
 return typeof row?.result==='string'?JSON.parse(row.result):undefined
}
