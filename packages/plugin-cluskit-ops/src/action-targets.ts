import {createHash} from 'node:crypto'
import {physicalLeaves} from '@cluskit/plugin-cluster-ledger'
import {CLUSTER_MAX_TARGETS,type ActionTargetResolver} from '@cluskit/plugin-ops-store'
import {actionTargetEvidence} from './preflight.ts'

/** Uses only authoritative Ledger rows and correlated observations. A missing
 * physical key never falls back to an objectRef, hostname or IP. */
export function ledgerActionTargets(now:()=>number=Date.now):ActionTargetResolver{
 return (tx,requested)=>{
  if(!Array.isArray(requested)||!requested.length||requested.length>CLUSTER_MAX_TARGETS||new Set(requested).size!==requested.length)throw Error('invalid_action_target_scope')
  const leaves=new Set<string>()
  for(const ref of requested)for(const leaf of physicalLeaves(tx,ref)){leaves.add(leaf);if(leaves.size>CLUSTER_MAX_TARGETS)throw Error('action_target_scope_too_large')}
  if(!leaves.size)throw Error('action_physical_members_required')
  const sampledAt=now(),targets=[...leaves].sort().map(objectRef=>{
   const proof=actionTargetEvidence(tx,objectRef,sampledAt)
   return {objectRef,physicalKey:proof.asset.physicalKey!,revision:proof.asset.revision,
    configurationRevision:ledgerConfigurationRevisionIn(tx,objectRef,proof.sourceObjectRef),
    snapshot:{kind:proof.asset.kind,lifecycleState:proof.asset.lifecycle,sourceObjectRef:proof.sourceObjectRef,
     identityDigest:proof.identityDigest,address:proof.address,observationId:proof.observationId,sampledAt:proof.sampledAt,
     membership:proof.membership,drift:proof.drift}}
  })
  return {topologyRevision:Number(tx.prepare('SELECT topology_revision FROM runtime_state WHERE singleton=1').get()!.topology_revision),targets}
 }
}

type Tx=Parameters<ActionTargetResolver>[0]
/** Authoritative projection; keep the SQL ordering and JSON key order stable.
 * Exclusion is internal to single-transition comparison, never used to
 * construct an Action target snapshot. */
export function ledgerConfigurationRevisionIn(tx:Tx,objectRef:string,sourceObjectRef:string,exceptInvalidationId?:string){
 const parts=tx.prepare(`SELECT invalidation_id,cause,observed_at FROM pod_delivery_invalidations
  WHERE target_ref IN (?,?) AND (? IS NULL OR invalidation_id<>?)
  ORDER BY observed_at DESC,invalidation_id LIMIT 64`).all(objectRef,sourceObjectRef,exceptInvalidationId??null,exceptInvalidationId??null)
 return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export interface ActionReservationCheck {reservationId:string;planId:string;targets:ReturnType<ActionTargetResolver>;heldIds:readonly string[]}
/** The same membership/alias conflict boundary as Ledger, with an exact owned
 * reservation discount. This is not a Task-wide ignoreBusy switch. */
export function validateActionReservation(tx:Tx,q:ActionReservationCheck){
 const owned=tx.prepare(`SELECT m.*,h.holder_ref,h.holder_kind,h.generation,h.released_at,h.object_ref AS actual_ref,h.physical_key AS actual_key,
  r.plan_id,r.generation AS reservation_generation FROM action_reservation_members m JOIN action_reservations r USING(reservation_id)
  JOIN physical_holds h USING(hold_id) WHERE m.reservation_id=? ORDER BY m.hold_id`).all(q.reservationId)
 const exact=new Set(q.heldIds)
 if(exact.size!==q.heldIds.length||owned.length!==exact.size)throw Error('action_reservation_members_changed')
 for(const row of owned)if(!exact.has(String(row.hold_id))||row.plan_id!==q.planId||row.holder_ref!==q.planId||row.holder_kind!=='maintenance'||
  row.generation!==row.reservation_generation||row.released_at!==null||row.object_ref!==row.actual_ref||row.physical_key!==row.actual_key)throw Error('action_reservation_members_changed')
 const targetRefs=q.targets.targets.map(t=>t.objectRef)
 const targetJson=JSON.stringify(targetRefs)
 const relRows=targetRefs.length?tx.prepare(`WITH RECURSIVE
  up(ref) AS (
   SELECT value FROM json_each(?)
   UNION
   SELECT r.parent_ref FROM asset_topology_relations r JOIN up u ON r.child_ref=u.ref WHERE r.relation_category='membership'
  ),
  down(ref) AS (
   SELECT value FROM json_each(?)
   UNION
   SELECT r.child_ref FROM asset_topology_relations r JOIN down d ON r.parent_ref=d.ref WHERE r.relation_category='membership'
  )
  SELECT ref FROM up UNION SELECT ref FROM down`).all(targetJson,targetJson):[]
 const related=new Set<string>(relRows.map(r=>String(r.ref)))
 if(related.size>131_072)throw Error('action_resource_scope_too_large')
 const assets=new Map<string,unknown>()
 if(related.size){
  for(const row of tx.prepare('SELECT object_ref,physical_key FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?))').all(JSON.stringify([...related]))){
   assets.set(String(row.object_ref),row.physical_key)
  }
 }
 const keys=new Set([...related].map(ref=>assets.get(ref)).filter(value=>typeof value==='string'))
 for(const hold of tx.prepare('SELECT hold_id,object_ref,physical_key FROM physical_holds WHERE released_at IS NULL').all()){
  if(exact.has(String(hold.hold_id)))continue
  if(related.has(String(hold.object_ref))||keys.has(String(hold.physical_key)))throw Error('hold_conflict')
 }
}
