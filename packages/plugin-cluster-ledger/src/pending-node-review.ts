import {createHash} from 'node:crypto'
import {nativeReceiptIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {assertNoPhysicalHolds} from './topology.ts'
import {kernelRelease} from './identity.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]

// A private ledger preview, not an observation permit or an inventory resolver.
// The actual transition must revalidate this pin AND the native on-ledger proof.
export function pendingNodeReviewIn(d:Tx,ref:string,now:number){
 try{
  const a=d.prepare(`SELECT a.display_name,a.revision,r.topology_revision,r.recovery_generation
   FROM ops_assets a JOIN runtime_state r ON r.singleton=1
   WHERE a.object_ref=? AND a.physical_key=a.object_ref AND a.kind='node' AND a.source_mode='discovered'
    AND a.lifecycle_state='pending_review' AND a.revision=1 AND r.recovery_quarantine=0
    -- Group receipts belong to the parent; transitions are per physical member.
    AND NOT EXISTS(SELECT 1 FROM asset_transitions t WHERE t.object_ref=a.object_ref AND t.lifecycle_state<>'pending_review')
    AND EXISTS(SELECT 1 FROM asset_lifecycle_receipts l WHERE l.object_ref=a.object_ref
      AND l.from_state='pending_admission' AND l.to_state='pending_review')
    AND NOT EXISTS(SELECT 1 FROM asset_lifecycle_receipts l WHERE l.object_ref=a.object_ref AND l.from_state<>'pending_admission')
    AND NOT EXISTS(SELECT 1 FROM incidents i WHERE i.target_ref=a.object_ref AND i.status<>'closed')`).get(ref)
  if(!a)return
  assertNoPhysicalHolds(d,ref)
  const [o,next]=d.prepare(`SELECT observation_id,sampled_at,payload_json FROM discovery_observations
   WHERE object_ref=? AND channel='inband_ssh' ORDER BY sampled_at DESC,observation_id LIMIT 2`).all(ref)
  if(!o||o.sampled_at===next?.sampled_at||typeof o.sampled_at!=='number'||o.sampled_at>now||now-o.sampled_at>=86400000)return
  const {serial,address,details}=JSON.parse(String(o.payload_json))
  if(typeof serial!=='string'||!serial||!kernelRelease(details?.kernel)||
     !d.prepare("SELECT 1 FROM discovery_identity_aliases WHERE object_ref=? AND alias_kind='serial' AND alias_value=?").get(ref,serial))return
  const [c,other]=d.prepare(`SELECT batch_id FROM discovery_candidates WHERE admitted_asset_ref=? AND status='admitted'
   AND json_array_length(payload_json,'$.observationIds')=1 AND json_extract(payload_json,'$.observationIds[0]')=? LIMIT 2`).all(ref,o.observation_id!)
  if(!c||other)return
  const pin=nativeReceiptIn(d,String(c.batch_id))
  if(!pin||pin.ip!==address||pin.proof.complete!==true||pin.originGeneration!==a.recovery_generation||
     pin.source.generation!==a.recovery_generation||pin.proof.sampledAt!==o.sampled_at)return
  const review={objectRef:ref,displayName:String(a.display_name),expectedRevision:Number(a.revision),
   expectedTopologyRevision:Number(a.topology_revision),expectedGeneration:Number(a.recovery_generation),
   observationId:String(o.observation_id),sampledAt:o.sampled_at,address:pin.ip,serial}
  return {...review,evidenceRef:'node-review:'+createHash('sha256').update(JSON.stringify([review,pin.digest])).digest('hex')}
 }catch{return} // Keep the historical record visible; never offer a stale or held node.
}
