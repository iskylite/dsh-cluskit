import {nhcInbandScope} from './nhc-evidence.ts'
import {isDeepStrictEqual} from 'node:util'
import {currentAssistantIn,nativeReceiptIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {record} from './discovery-receipt.ts'
import {canonicalSerial,kernelRelease} from './identity.ts'
import {exactNativeObservationIn} from './native-receipt.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]

// Asset-detail inventory only. Never a configuration assessment, a version
// probe for a change, or a reason to run another discovery. No best-of-history
// fallback if the newest sample is missing, ambiguous or no longer trusted.
export function observedKernelIn(d:Tx,authority:OpsStore['actionAuthority'],ref:string,now:number){
 if(!authority)return
 try{
  const [o,second]=d.prepare(`SELECT o.observation_id,o.sampled_at,o.payload_json,a.physical_key,r.recovery_generation
    FROM discovery_observations o JOIN ops_assets a USING(object_ref) JOIN runtime_state r ON r.singleton=1
    WHERE o.object_ref=? AND o.channel='inband_ssh' AND a.kind='node' AND a.source_mode='discovered'
     AND a.physical_key=a.object_ref AND r.recovery_quarantine=0
    ORDER BY o.sampled_at DESC,o.observation_id LIMIT 2`).all(ref)
  if(!o||o.sampled_at===second?.sampled_at||typeof o.sampled_at!=='number'||o.sampled_at>now)return
  const sample:unknown=JSON.parse(String(o.payload_json))
  if(!record(sample)||sample.kind!=='node'||sample.channel!=='inband_ssh'||sample.sampledAt!==o.sampled_at||
    !record(sample.details)||!kernelRelease(sample.details.kernel)||typeof sample.address!=='string'||
    !canonicalSerial(sample.serial)||typeof sample.serial!=='string')return
  const serials=d.prepare("SELECT alias_value FROM discovery_identity_aliases WHERE object_ref=? AND alias_kind='serial' LIMIT 2").all(ref)
  if(serials.length!==1||serials[0]!.alias_value!==sample.serial)return
  const links=d.prepare(`SELECT batch_id FROM discovery_candidates WHERE admitted_asset_ref=? AND status='admitted'
    AND json_array_length(payload_json,'$.observationIds')=1 AND json_extract(payload_json,'$.observationIds[0]')=? LIMIT 2`).all(ref,o.observation_id!)
  if(links.length!==1)return
  const leaseId=String(links[0]!.batch_id),pin=nativeReceiptIn(d,leaseId)
  if(!pin)return
  const r=pin.source,connectionId=String(r.provider_id),revision=Number(r.provider_revision)
  if(sample.sourceKey!=='mcp:'+connectionId||pin.ip!==sample.address||typeof r.request_key!=='string'||!r.request_key)return
  const plan=d.prepare(`SELECT p.scope_json,p.enabled FROM discovery_plans p JOIN discovery_native_review n ON n.plan_id=p.id
    JOIN mcp_connections m ON m.id=p.connection_id WHERE p.id=? AND p.revision=?
    AND p.source_kind='inband_ssh' AND n.review_state='ready' AND m.id=? AND m.revision=? AND m.enabled=1
    AND m.handshake_state='healthy' AND NOT EXISTS(SELECT 1 FROM discovery_mcp_plans WHERE plan_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM discovery_occurrences x WHERE x.plan_id=p.id AND x.scheduled_at_utc>?
     AND x.status<>'skipped')`).get(r.plan_id!,pin.planRevision,connectionId,revision,r.scheduled_at_utc!)
  // Only the cron producer can claim a schedule: key. Disabling the timer
  // does not revoke an explicitly requested scanNow at this reviewed revision.
  if(!plan||r.request_key.startsWith('schedule:')&&plan.enabled!==1)return
  const {scope,review}=JSON.parse(String(plan.scope_json))
  if(!isDeepStrictEqual(JSON.parse(String(r.binding_json)),{...review,connectionId,kind:'inband_ssh',scope,
    planRevision:pin.planRevision,originGeneration:pin.originGeneration}))return
  // Same 24-hour upper bound as the in-band identity scope. A later hardware,
  // topology or configuration change always invalidates an older observation.
  const last=d.prepare(`SELECT max(t) AS at FROM (
   SELECT max(observed_at,created_at) AS t FROM asset_drift_events WHERE object_ref=?
   UNION ALL SELECT observed_at FROM pod_delivery_invalidations WHERE target_ref=?)`).get(ref,ref)
  const observationId=String(o.observation_id)
  if(!exactNativeObservationIn(d,{leaseId,requestKey:String(r.request_key),job:String(r.remote_scan_id),
   provider:connectionId,providerRevision:revision,planId:String(r.plan_id),planRevision:pin.planRevision,
   objectRef:ref,physicalKey:String(o.physical_key),observationId,address:sample.address,generation:Number(o.recovery_generation),
   after:Math.max(0,now-86400000,Number(last?.at??0)),checkedBy:now}))return
  const owner=currentAssistantIn(d)
  if(!owner)return
  // Use the current adapter's exact catalog and principal validation, without
  // returning any connection data, provider receipt, or binding to the UI.
  for(const [toolName,digest] of [['discover',review.discoverDigest],['task_status',review.statusDigest],['task_stream',review.streamDigest]] as const){
   const grant=authority.semanticForToolIn(d,{connectionId,revision,toolName,digest})
   if(grant?.effect!=='read')return
   const {bindingId,version,sha256}=grant.bindingRef
   if(!d.prepare(`SELECT 1 FROM action_bindings b JOIN mcp_connection_tools t ON t.connection_id=? AND t.tool_name=?
    WHERE t.definition_digest=? AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1 AND t.schema_error IS NULL
    AND b.binding_id=? AND b.version=? AND b.sha256=? AND b.owner_session_id=? AND b.binding_revision=? AND b.created_at<=?`)
    .get(connectionId,toolName,digest,bindingId,version,sha256,owner.displaySessionId,owner.revision,r.started_at!))return
  }
  return {observationId,kernel:sample.details.kernel}
 }catch{return} // Unverifiable inventory never hides the rest of assetDetail.
}

// Single-node inventory has a stronger precondition than a readable asset card:
// both the unique owner-facing name and the original native SSH sample must
// designate this exact physical machine on this reviewed connection.
export function inventoryNodeIn(d:Tx,authority:OpsStore['actionAuthority'],name:string,connectionId:string,revision:number,now:number){
 if(!/^p[0-7]c[0-9]$/u.test(name))return
 const [a,other]=d.prepare("SELECT object_ref,physical_key,revision FROM ops_assets WHERE lower(display_name)=? AND kind='node' LIMIT 2").all(name)
 if(!a||other)return
 const node=String(a.object_ref),kernel=observedKernelIn(d,authority,node,now)
 if(!kernel)return
 const scope=nhcInbandScope(d,node,now)
 const target=scope.targets[0]
 if(!target||target.node!==node||target.key!==a.physical_key||scope.targets.length!==1||scope.uncovered.length)return
 const row=d.prepare(`SELECT o.payload_json,o.sampled_at,l.provider_id,l.provider_revision,l.generation
  FROM discovery_observations o JOIN discovery_candidates c ON c.admitted_asset_ref=o.object_ref
    AND c.status='admitted' AND json_extract(c.payload_json,'$.observationIds[0]')=o.observation_id
  JOIN discovery_scan_leases l ON l.lease_id=c.batch_id
  WHERE o.observation_id=? AND o.object_ref=? AND o.channel='inband_ssh'`).get(kernel.observationId,node)
 if(!row||row.provider_id!==connectionId||row.provider_revision!==revision)return
 const sample=JSON.parse(String(row.payload_json))
 if(sample.hostname!==name||sample.address!==target.addr||sample.sourceKey!=='mcp:'+connectionId)return
 return {objectRef:node,physicalKey:target.key,address:target.addr,revision:Number(a.revision),
  identity:scope.digest,generation:Number(row.generation),observationId:kernel.observationId,sampledAt:Number(row.sampled_at)}
}
