import {randomUUID} from 'node:crypto'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {unlockedPhysicalLeaves} from '@cluskit/plugin-cluster-ledger'

type Tx = Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
interface Identity {operationId:string; generation:number}
interface Acquire extends Identity {objectRefs:readonly string[]; expectedTopologyRevision?:number}
interface Release extends Identity {
 providerId:string; requestKey:string; remoteJobId:string
 outcome:'completed'|'failed'|'cancelled'; receiptId:string
}
function fence(d:Tx,input:Identity){
 const current=d.prepare('SELECT recovery_generation,recovery_quarantine,topology_revision FROM runtime_state WHERE singleton=1').get()
 if(!current||current.recovery_quarantine!==0||current.recovery_generation!==input.generation)
  throw Error('stale_or_quarantined_operation')
 const op=d.prepare('SELECT o.* FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id) WHERE o.operation_id=? AND o.generation=?').get(input.operationId,input.generation)
 if(!op)throw Error('original_operation_binding_required')
 return {op,current}
}

/** Called in the admission writeTx. Normalize to ledger identities, not operator host strings.
 * A POD takes its physical leaves. A node hold fences its accelerators via membership;
 * a pre-existing child/POD/alias hold also blocks admission in the opposite direction. */
export function acquirePhysicalHolds(d:Tx,q:Acquire,now:number){
 const {op,current}=fence(d,q)
 if(op.kind!=='benchmark_run'||op.effect_state!=='prepared')throw Error('hold_requires_prepared_benchmark')
 if(q.expectedTopologyRevision!==undefined&&q.expectedTopologyRevision!==current.topology_revision)throw Error('stale_topology_revision')
 if(!Array.isArray(q.objectRefs)||q.objectRefs.length===0||q.objectRefs.length>65536||q.objectRefs.some(x=>typeof x!=='string'||!x.trim()))throw Error('invalid_hold_targets')
 const objects=unlockedPhysicalLeaves(d,new Set(q.objectRefs))
 // A direct card request cannot escape its parent node's maintenance isolation.
 // Resolve the inherited fence in one indexed query for the entire target set.
 if(d.prepare(`WITH RECURSIVE scope(ref) AS (
    SELECT value FROM json_each(?) UNION SELECT r.parent_ref FROM asset_topology_relations r
      JOIN scope s ON r.child_ref=s.ref WHERE r.relation_category='membership')
    SELECT 1 FROM scope s JOIN ops_assets a ON a.object_ref=s.ref WHERE a.lifecycle_state='maintenance' LIMIT 1`)
   .get(JSON.stringify(objects)))throw Error('asset_not_admitted_for_execution')
 const asset=d.prepare('SELECT physical_key,kind,lifecycle_state FROM ops_assets WHERE object_ref=?')
 const refs=objects.map(ref=>{
  const a=asset.get(ref)
  if(!a||!['node','accelerator','switch'].includes(String(a.kind))||typeof a.physical_key!=='string'||!a.physical_key.trim())
   throw Error('stable_physical_key_required')
  if(['retired','pending_admission','pending_review','pending_identity'].includes(String(a.lifecycle_state)))throw Error('asset_not_admitted_for_execution')
  return {objectRef:ref,physicalKey:a.physical_key}
 })
 const hold=d.prepare("INSERT INTO physical_holds(hold_id,physical_key,object_ref,holder_kind,holder_ref,generation,acquired_at) VALUES(?,?,?,'benchmark',?,?,?)")
 const member=d.prepare('INSERT INTO ops_hold_members(hold_id,operation_id,physical_key,object_ref) VALUES(?,?,?,?)')
 for(const target of refs){
  const id=randomUUID()
  hold.run(id,target.physicalKey,target.objectRef,q.operationId,q.generation,now)
  member.run(id,q.operationId,target.physicalKey,target.objectRef)
 }
 return refs
}

/** Uses a sealed status/lookup persisted by the trusted adapter, not caller text,
 * a local terminal state, stdout, a digest, or a successful cancellation request.
 * No operation-level blanket unlock: only original member rows can be released. */
export function releasePhysicalHolds(d:Tx,q:Release,now:number){
 const {op}=fence(d,q)
 if(op.provider_id!==q.providerId||op.request_key!==q.requestKey||op.remote_job_id!==q.remoteJobId||
    !q.remoteJobId||(q.outcome==='completed'?op.effect_state!=='completed':op.effect_state!=='failed'))throw Error('verified_exit_required')
 const proof=d.prepare(`SELECT receipt_id FROM ops_effect_receipts WHERE receipt_id=? AND operation_id=?
  AND generation=? AND provider_id=? AND request_key=? AND remote_job_id=? AND outcome=?
  AND remote_exit_verified=1 AND remote_execution_state='EXITED' AND length(remote_exit_generation)=32 AND remote_exit_generation NOT GLOB '*[^0123456789abcdef]*' AND length(CAST(remote_exit_generation AS BLOB))=32`)
  .get(q.receiptId,q.operationId,q.generation,q.providerId,q.requestKey,q.remoteJobId,q.outcome)
 if(!proof)throw Error('verified_exit_required')
 return releaseMembers(d,q,now)
}
function releaseMembers(d:Tx,q:Pick<Release,'operationId'|'generation'|'receiptId'>,now:number){
 const members=d.prepare(`SELECT m.hold_id,h.released_at FROM ops_hold_members m JOIN physical_holds h USING(hold_id)
 WHERE m.operation_id=? AND h.holder_ref=? AND h.generation=? AND h.physical_key=m.physical_key AND h.object_ref=m.object_ref ORDER BY m.hold_id`).all(q.operationId,q.operationId,q.generation)
 if(!members.length)throw Error('original_hold_members_required')
 const evidence=d.prepare('INSERT INTO ops_hold_releases(hold_id,receipt_id,released_at) VALUES(?,?,?)')
 const release=d.prepare('UPDATE physical_holds SET released_at=? WHERE hold_id=? AND released_at IS NULL')
 let count=0
 for(const m of members){
  if(m.released_at!==null)continue
  evidence.run(m.hold_id!,q.receiptId,now)
  if(release.run(now,m.hold_id!).changes!==1)throw Error('hold_changed')
  count++
 }
 return count
}

interface Reviewed {operationId:string; currentGeneration:number}
function reviewedRuntime(d:Tx,q:Reviewed){
 const runtime=d.prepare('SELECT recovery_generation,recovery_quarantine,quarantine_reason FROM runtime_state WHERE singleton=1').get()
 if(runtime?.recovery_generation!==q.currentGeneration||runtime.recovery_quarantine!==0||typeof runtime.quarantine_reason!=='string')return null
 let record:unknown;try{record=JSON.parse(runtime.quarantine_reason)}catch{return null}
 if(!record||typeof record!=='object'||!('generation' in record)||record.generation!==q.currentGeneration||
  !('releasedAt' in record)||!Number.isSafeInteger(record.releasedAt)||
  !('review' in record)||typeof record.review!=='string'||!record.review.trim())return null
 return runtime.quarantine_reason
}
/** Explicit owner action only, before fresh original-key I/O (not a send permission).
 * A claimed lookup can create only one receipt, including an inconclusive one. */
export function beginRecoveryLookup(d:Tx,q:Reviewed,now:number):string{
 const review=reviewedRuntime(d,q)
 if(!review)throw Error('fresh_recovery_review_required')
 const origin=d.prepare(`SELECT o.*,w.wait_id,w.version FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id)
 JOIN ops_waits w ON w.wait_id='bench-wait:'||o.operation_id AND w.operation_id=o.operation_id
 WHERE o.operation_id=? AND o.kind='benchmark_run' AND o.generation<? AND w.closed_at IS NULL
 AND EXISTS(SELECT 1 FROM ops_hold_members m JOIN physical_holds h USING(hold_id)
 WHERE m.operation_id=o.operation_id AND h.released_at IS NULL)`).get(q.operationId,q.currentGeneration)
 if(!origin)throw Error('unresolved_restored_operation_required')
 const attempt=randomUUID()
 d.prepare(`INSERT INTO ops_recovery_lookups(attempt_id,operation_id,original_generation,reviewed_generation,wait_id,wait_version,provider_id,request_key,remote_job_id,review_record,started_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(attempt,q.operationId,origin.generation!,q.currentGeneration,origin.wait_id!,origin.version!,origin.provider_id!,origin.request_key!,origin.remote_job_id??null,review,now)
 return attempt
}
/** Settle only the Wait that was read before this I/O, using its original holds.
 * No stale-generation callback can present a post-review lookup receipt. */
export function confirmRecoveryLookup(d:Tx,q:Reviewed&{attemptId:string; receiptId:string},now:number):boolean{
 const review=reviewedRuntime(d,q)
 if(!review)return false
 const found=d.prepare(`SELECT o.generation,w.wait_id,w.version,r.remote_job_id,r.outcome FROM ops_recovery_lookups a
 JOIN ops_effect_receipts r ON r.recovery_attempt_id=a.attempt_id AND r.operation_id=a.operation_id
 JOIN ops_operations o ON o.operation_id=a.operation_id JOIN ops_waits w ON w.wait_id=a.wait_id AND w.operation_id=o.operation_id
 WHERE a.attempt_id=? AND o.operation_id=? AND r.receipt_id=? AND a.reviewed_generation=? AND a.review_record=?
 AND a.original_generation=o.generation AND r.generation=o.generation AND r.provider_id=a.provider_id AND r.request_key=a.request_key
 AND o.request_key=a.request_key AND o.provider_id=a.provider_id AND w.version=a.wait_version AND w.closed_at IS NULL
 AND (a.remote_job_id IS NULL OR a.remote_job_id=r.remote_job_id) AND (o.remote_job_id IS NULL OR o.remote_job_id=r.remote_job_id)
 AND length(trim(r.remote_job_id))>0 AND a.started_at<=r.received_at AND r.outcome IN ('completed','failed','cancelled')
 AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND length(r.remote_exit_generation)=32
 AND r.remote_exit_generation NOT GLOB '*[^0123456789abcdef]*' AND length(CAST(r.remote_exit_generation AS BLOB))=32`)
 .get(q.attemptId,q.operationId,q.receiptId,q.currentGeneration,review)
 if(!found)return false
 const status=found.outcome==='completed'?'completed':'failed'
 d.prepare('UPDATE ops_operations SET effect_state=?,remote_job_id=?,last_poll_at=?,last_poll_error=NULL,updated_at=? WHERE operation_id=?').run(status,found.remote_job_id!,now,now,q.operationId)
 releaseMembers(d,{operationId:q.operationId,generation:Number(found.generation),receiptId:q.receiptId},now)
 if(d.prepare('UPDATE ops_waits SET closed_at=?,close_reason=?,version=version+1 WHERE wait_id=? AND version=? AND closed_at IS NULL').run(now,'remote_exit_'+String(found.outcome),found.wait_id!,found.version!).changes!==1)throw Error('restored_wait_changed')
 return true
}
