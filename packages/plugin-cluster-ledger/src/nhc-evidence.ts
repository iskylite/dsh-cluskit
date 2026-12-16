// Read-only selectors shared by incident admission and the asset ledger.
// Keep the dependency one-way: no gateway, network, lifecycle or action here.
import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {physicalLeaves} from './topology.ts'

type Tx=Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
export type Health='healthy'|'unhealthy'|'unknown'
export interface NhcResult{evidenceId:string;targetRef:string;requestKey:string;health:Health;checkedAt:number;expiresAt:number;scopeDigest:string;evidenceCallId:string}
const MAX_AGE=86400_000
const fail=(c:string):never=>{throw Error(c)}
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')

function address(v:unknown){
 if(typeof v!=='string'||v.includes('%'))return null
 if(isIP(v)===4){const first=Number(v.split('.')[0]);return first===0||first===127||first>=224||v.startsWith('169.254.')?null:v}
 if(isIP(v)!==6)return null
 const norm=new URL('http://['+v+']/').hostname.slice(1,-1)
 return /^(?:ff|fe[89ab]|::ffff:)/u.test(norm)||norm==='::'||norm==='::1'?null:norm
}
function inbandScope(d:Tx,ref:string,now:number){
 const root=d.prepare('SELECT kind FROM ops_assets WHERE object_ref=?').get(ref)
 if(!root||!['node','pod'].includes(String(root.kind)))fail('nhc_target_not_supported')
 const leaves=physicalLeaves(d,ref),trusted=d.prepare(`SELECT object_ref,kind,physical_key,lifecycle_state FROM ops_assets WHERE object_ref=?`)
 const aliases=d.prepare(`SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=? AND
   (alias_kind='serial' OR (alias_kind IN ('system_uuid','ethernet_mac') AND paired=1)) ORDER BY alias_kind,alias_value`)
 const rows=d.prepare("SELECT object_ref,payload_json,sampled_at FROM discovery_observations WHERE channel='inband_ssh' AND sampled_at BETWEEN ? AND ? ORDER BY sampled_at DESC,observation_id").all(Math.max(0,now-MAX_AGE),now)
 const parsed=rows.map(({object_ref,sampled_at,payload_json})=>{
  let v:unknown;try{v=JSON.parse(String(payload_json))}catch{return null}
  if(!object(v))return null
  return {ref:object_ref,at:Number(sampled_at),addr:address(v.address),v}
 }).filter(v=>v!==null)
 const byRef=new Map<string,typeof parsed>(),byAddress=new Map<string,typeof parsed>()
 const put=(m:Map<string,typeof parsed>,k:string,r:typeof parsed[number])=>{const a=m.get(k);if(a)a.push(r);else m.set(k,[r])}
 for(const row of parsed){if(typeof row.ref==='string')put(byRef,row.ref,row);if(row.addr)put(byAddress,row.addr,row)}
 const seen=new Set<string>()
 const targets=leaves.flatMap(node=>{
  const a=trusted.get(node)
  if(a?.kind!=='node')return []
  const key=a.physical_key
  if(typeof key!=='string'||!key||['retired','pending_admission','pending_review','pending_identity'].includes(String(a.lifecycle_state)))return fail('nhc_target_identity_unverified')
  const p=aliases.all(node),observed=byRef.get(node)?.[0]
  const latestDrift=d.prepare("SELECT max(max(observed_at,created_at)) AS last FROM asset_drift_events WHERE object_ref=? AND cause='hardware_changed'").get(node)?.last
  if(!observed||!observed.addr||latestDrift!=null&&observed.at<=Number(latestDrift)||!p.length)return fail('nhc_target_identity_unverified')
  const proves=(row:typeof parsed[number])=>{
   const matches=(k:string,v:unknown)=>p.some(a=>a.alias_kind===k&&a.alias_value===v)
   if(row.v.serial&&p.some(a=>a.alias_kind==='serial')&&!matches('serial',row.v.serial)
   ||row.v.uuid&&p.some(a=>a.alias_kind==='system_uuid')&&!matches('system_uuid',row.v.uuid))return false
   return matches('serial',row.v.serial)||matches('system_uuid',row.v.uuid)
     ||Array.isArray(row.v.macs)&&row.v.macs.some(v=>matches('ethernet_mac',v))
  }
  if(!proves(observed)||seen.has(observed.addr)
   ||byRef.get(node)?.some(r=>r.at===observed.at&&(r.addr!==observed.addr||!proves(r)))
   ||byAddress.get(observed.addr)?.some(r=>r.ref!==null&&r.ref!==node||r.at>=observed.at&&!proves(r)))return fail('nhc_target_identity_ambiguous')
  seen.add(observed.addr)
  return [{node,addr:observed.addr,key,identity:hash(p),lastDrift:latestDrift??null}]
 })
 if(!targets.length||targets.length>4096)fail('nhc_scope_unavailable')
 const covered=new Set(targets.map(t=>t.node)),uncovered=leaves.filter(ref=>!covered.has(ref))
 const members=d.prepare("SELECT relation_id,parent_ref,child_ref,revision FROM asset_topology_relations WHERE relation_category='membership' ORDER BY relation_id").all()
  .filter(m=>m.parent_ref===ref||leaves.includes(String(m.parent_ref))||leaves.includes(String(m.child_ref)))
 return {targets,uncovered,digest:hash({ref,targets,uncovered,members})}
}
const bound=(d:Tx):Row|undefined=>d.prepare(`SELECT b.* FROM nhc_source_binding b JOIN mcp_connections c ON c.id=b.connection_id AND c.revision=b.connection_revision
 JOIN mcp_connection_tools t ON t.connection_id=c.id AND t.tool_name=b.tool_name AND t.definition_digest=b.tool_digest
 JOIN runtime_state r ON r.singleton=1 AND r.recovery_generation=b.generation AND r.recovery_quarantine=0
 WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1`).get()
function result(d:Tx,evidenceId:string):NhcResult{
 const r=d.prepare(`SELECT e.*,b.scope_digest,n.request_key FROM nhc_evidences e JOIN nhc_evidence_bindings b USING(evidence_id)
  JOIN nhc_checks n ON n.check_id=b.check_id WHERE e.evidence_id=?`).get(evidenceId)??fail('nhc_evidence_not_found')
 return {evidenceId,targetRef:String(r.target_ref),requestKey:String(r.request_key),health:r.health as Health,checkedAt:Number(r.checked_at),expiresAt:Number(r.expires_at),
  scopeDigest:String(r.scope_digest),evidenceCallId:String(r.evidence_call_id)}
}
/** No caller-controlled health or digest. A healthy decision requires a current M4 audit receipt. */
export function verifyNhcEvidence(d:Tx,q:{evidenceId:string;targetRef:string;requestKey?:string;notBefore:number;now:number}):NhcResult{
 const r=result(d,q.evidenceId),s=bound(d)
 if(!s||r.targetRef!==q.targetRef||r.health!=='healthy'||q.requestKey!==undefined&&r.requestKey!==q.requestKey||
  r.checkedAt<q.notBefore||r.checkedAt>q.now||r.expiresAt<=q.now||
  r.scopeDigest!==inbandScope(d,q.targetRef,q.now).digest)fail('healthy_nhc_evidence_required')
 const audited=d.prepare(`SELECT 1 FROM nhc_evidence_bindings b JOIN nhc_checks n ON n.check_id=b.check_id JOIN mcp_connection_calls c ON c.call_id=n.check_id
   JOIN nhc_evidences e ON e.evidence_id=b.evidence_id WHERE e.evidence_id=? AND e.evidence_sha256=b.wire_digest
   AND b.generation=? AND n.generation=b.generation AND n.evidence_id=e.evidence_id AND n.binding_revision=? AND n.connection_id=? AND n.connection_revision=? AND n.tool_digest=? AND n.tool_name=c.tool_name
   AND c.connection_id=n.connection_id AND c.connection_revision=n.connection_revision AND c.status='ok' AND c.outcome_unknown=0 AND c.tool_name=? AND c.session_id='@independent-nhc'
   AND e.evidence_call_id=c.call_id AND length(e.evidence_sha256)=64`).get(q.evidenceId,s!.generation!,s!.revision!,s!.connection_id!,s!.connection_revision!,s!.tool_digest!,s!.tool_name!)
 if(!audited)fail('healthy_nhc_evidence_required')
 return r
}

// Freeze only the identity and control basis for *new* recovery decisions.
// Replaying the original receipt and reconciling or compensating a committed
// operation must not depend on this gate. A pause/resume is a new revision.
export function incidentRecheckFenceIn(d:Tx,incidentId:string){
 const r=d.prepare(`SELECT i.incident_id,i.task_id,t.control_revision,t.current_contract_revision,
     i.target_ref,a.physical_key,s.recovery_generation,q.original_operation_id,
     o.generation AS original_generation,o.provider_id,o.request_key,o.remote_job_id,o.effect_state
   FROM incidents i JOIN incident_qualification q USING(incident_id)
   JOIN ops_assets a ON a.object_ref=i.target_ref
   JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0
   LEFT JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident'
   LEFT JOIN ops_operations o ON o.operation_id=q.original_operation_id
   WHERE i.incident_id=? AND (i.task_id IS NULL OR
     (t.control_intent='run' AND t.status IN ('active','waiting_user')))
     AND (q.original_operation_id IS NULL OR o.effect_state IN ('completed','failed'))`).get(incidentId)
 return r?hash(['incident-recheck-v1',r]):null
}

// A confirmed relapse invalidates earlier checks, even if the monitor later
// resolves its episode. Ignore rejected/out-of-order samples and do not treat
// isolated sub-threshold readings as confirmed episodes. A historical receipt
// stays immutable; only a new independent check can prove recovery again.
function currentRecheck(d:Tx,attempt:Row,t:string){
 const fence=incidentRecheckFenceIn(d,String(attempt.incident_id))
 // Older receipts without a captured fence remain history, not proof for
 // a new handoff, maintenance exit or service admission.
 return !!fence&&!!d.prepare(`SELECT 1 FROM incident_commands WHERE request_key=? AND incident_id=?
    AND action='recheck' AND generation=? AND json_extract(detail_json,'$.attemptId')=?
    AND json_extract(detail_json,'$.recheckFence')=?`)
    .get(attempt.request_key!,attempt.incident_id!,attempt.generation!,attempt.attempt_id!,fence)
   &&!!d.prepare(`SELECT 1 FROM nhc_checks WHERE request_key=? AND generation=? AND target_ref=? AND requested_at>=?`)
    .get(attempt.request_key!,attempt.generation!,t,attempt.started_at!)
   &&!d.prepare(`SELECT 1 FROM health_episodes e JOIN health_occurrences o USING(episode_id)
    JOIN ops_assets a ON a.object_ref=e.target_ref AND a.physical_key=e.physical_key
    WHERE e.target_ref=? AND e.category='nhc' AND o.generation=? AND o.state='complete'
     AND o.reason IS NULL AND o.health='unhealthy' AND o.sampled_at>=? LIMIT 1`)
    .get(t,attempt.generation!,attempt.started_at!)
}

export {address as nhcAddress,inbandScope as nhcInbandScope,bound as boundNhcSourceIn,
 result as nhcResultIn,currentRecheck as currentNhcRecheckIn}
