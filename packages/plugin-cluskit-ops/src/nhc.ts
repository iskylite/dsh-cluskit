import {createHash,randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import {mcpPlan,renderPlanArgs,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {physicalLeaves} from '@cluskit/plugin-cluster-ledger'
type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Wire=Pick<Gateway,'nhcCatalog'|'callNhc'>
export type Health='healthy'|'unhealthy'|'unknown'
export interface NhcRequest{targetRef:string;requestKey:string;expectedGeneration?:number;expiresWithinMs?:number}
export interface NhcResult{evidenceId:string;targetRef:string;requestKey:string;health:Health;checkedAt:number;expiresAt:number;scopeDigest:string;evidenceCallId:string}
export interface NhcSourceRequest{connectionId:string;revision:number;digest:string;requestKey:string;expectedGeneration:number;selection?:McpPlan}
export interface NhcRevokeRequest{requestKey:string;expectedGeneration:number;sourceRevision:number}
const MAX_AGE=86400_000, TTL=300_000
const fail=(c:string):never=>{throw Error(c)}
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[\w.:/@+-]{1,250}$/u.test(v)
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const runtime=(d:Tx)=>d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
export function checkGeneration(d:Tx,expected?:number){
 const row=runtime(d),generation=Number(row.recovery_generation)
 if(row.recovery_quarantine!==0)fail('recovery_quarantine')
 if(expected!==undefined&&expected!==generation)fail('stale_recovery_generation')
 return generation
}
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
  if(typeof key!=='string'||!key||['retired','pending_admission','pending_review'].includes(String(a.lifecycle_state)))return fail('nhc_target_identity_unverified')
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
const bound=(d:Tx)=>d.prepare(`SELECT b.* FROM nhc_source_binding b JOIN mcp_connections c ON c.id=b.connection_id AND c.revision=b.connection_revision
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
function classify(raw:Record<string,unknown>,addresses:string[],isError:boolean){
 const allowed=new Set(addresses),find=new Map<string,Health>(),conflict=new Set<string>()
 let unexpected=false
 if(Array.isArray(raw.command_results))for(const row of raw.command_results){
  if(!object(row)||!object(row.data)){unexpected=true;continue}
  if(row.node===''&&row.data.cli_summary===true)continue
  const target=address(row.node)
  if(!target||!allowed.has(target)){unexpected=true;continue}
  if(find.has(target)){conflict.add(target);continue}
  const d=row.data
  const ok=d.source==='nhc'&&d.protocol==='ssh'&&d.truncated===false&&Number.isSafeInteger(d.exit_code)
  find.set(target,ok&&d.health==='unhealthy'?'unhealthy':ok&&d.health==='healthy'&&!isError&&d.exit_code===0&&row.code===0?'healthy':'unknown')
 }
 const items=addresses.map(addr=>({address:addr,health:conflict.has(addr)?'unknown' as const:find.get(addr)??'unknown' as const}))
 const complete=raw.mode==='sync'&&raw.state==='COMPLETE'&&raw.terminal===true&&validId(raw.task_id)&&!unexpected&&find.size===addresses.length&&raw.total===addresses.length&&raw.succeeded===addresses.length&&raw.failed===0&&(raw.canceled===0||raw.canceled===undefined)
 const health:Health=items.some(r=>r.health==='unhealthy')?'unhealthy':complete&&items.every(r=>r.health==='healthy')?'healthy':'unknown'
 return {health,items}
}
export class NhcService{
 #active=new Map<string,Promise<NhcResult>>()
 #lifetime=new AbortController()
 constructor(readonly store:Store,readonly gateway:Wire,readonly now=Date.now){}
 source(){return this.store.readTx(d=>{
  const s=bound(d);return s?{connectionId:String(s.connection_id),revision:Number(s.revision),connectionRevision:Number(s.connection_revision),toolDigest:String(s.tool_digest),toolName:String(s.tool_name)}:null
 })}
 bindSource(q:NhcSourceRequest){
  if(!validId(q.connectionId)||!validId(q.requestKey)||!Number.isSafeInteger(q.expectedGeneration)||!Number.isSafeInteger(q.revision)||q.revision<1||!/^[0-9a-f]{64}$/u.test(q.digest))fail('invalid_nhc_binding')
  const selection=q.selection===undefined?undefined:mcpPlan(q.selection)
  if(selection){
   const sample='192.0.2.1'
   const args=renderPlanArgs(selection.argsTemplate,{targets:[sample],targetsCsv:sample,requestKey:'validation-only'})
   if(!JSON.stringify(args).includes(sample)||selection.statusTool)fail('nhc_scope_template_required')
  }
  this.gateway.nhcCatalog({...q,...selection?{selection}:{}})
  return this.#sourceAction(q.requestKey,q.expectedGeneration,{kind:'bind',q},(d,generation,v)=>{
   d.prepare(`INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_digest,generation,revision,updated_at,tool_name,tool_plan_json)
    VALUES(1,?,?,?,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET connection_id=excluded.connection_id,
    connection_revision=excluded.connection_revision,tool_digest=excluded.tool_digest,generation=excluded.generation,revision=excluded.revision,
    updated_at=excluded.updated_at,tool_name=excluded.tool_name,tool_plan_json=excluded.tool_plan_json`)
    .run(q.connectionId,q.revision,q.digest,generation,v,this.now(),selection?.toolName??'nhc',selection?JSON.stringify(selection):null)
   return {bindingRevision:v,connectionId:q.connectionId}
  })
 }
 unbindSource(q:NhcRevokeRequest){
  return this.#sourceAction(q.requestKey,q.expectedGeneration,{kind:'revoke',q},d=>{
   if(d.prepare('DELETE FROM nhc_source_binding WHERE revision=?').run(q.sourceRevision).changes!==1)fail('stale_nhc_binding')
   return {bindingRevision:null,connectionId:null}
  })
 }
 #sourceAction(key:string,g:number,label:unknown,change:(d:Tx,generation:number,version:number)=>{bindingRevision:number|null;connectionId:string|null}){
  if(!validId(key)||!Number.isSafeInteger(g))fail('invalid_nhc_binding')
  return this.store.writeTx(d=>{
   const generation=checkGeneration(d,g),digest=hash(label)
   const old=d.prepare('SELECT * FROM nhc_source_actions WHERE request_key=?').get(key)
   if(old){if(old.action_digest!==digest)fail('nhc_request_key_conflict');return JSON.parse(String(old.receipt_json)) as ReturnType<typeof change>}
   const version=1+Number(d.prepare('SELECT count(*) n FROM nhc_source_actions').get()!.n)
   const receipt=change(d,generation,version)
   d.prepare('INSERT INTO nhc_source_actions VALUES(?,?,?)').run(key,digest,JSON.stringify(receipt));return receipt
  })
 }
 async run(q:NhcRequest):Promise<NhcResult>{
  this.#lifetime.signal.throwIfAborted()
  if(!validId(q.targetRef)||!validId(q.requestKey)||q.expectedGeneration!==undefined&&!Number.isSafeInteger(q.expectedGeneration))fail('invalid_nhc_request')
  q=structuredClone(q)
  const ttl=q.expiresWithinMs??TTL
  if(!Number.isSafeInteger(ttl)||ttl<=0||ttl>TTL)fail('invalid_nhc_ttl')
  const start=this.now(),digest=hash([q.targetRef,q.expectedGeneration??null,ttl])
  const plan=this.store.writeTx(d=>{
   const generation=checkGeneration(d,q.expectedGeneration),prior=d.prepare('SELECT * FROM nhc_checks WHERE request_key=?').get(q.requestKey)
   if(prior){
    if(prior.request_digest!==digest)fail('nhc_request_key_conflict')
    return {replay:true as const,id:String(prior.check_id),evidence:prior.evidence_id===null?null:String(prior.evidence_id)}
   }
   const s=bound(d)??fail('nhc_source_unavailable'),scope=inbandScope(d,q.targetRef,start),id=randomUUID()
   d.prepare(`INSERT INTO nhc_checks(check_id,request_key,target_ref,generation,binding_revision,connection_id,connection_revision,tool_digest,scope_digest,addresses_json,requested_at,request_digest,tool_name)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,q.requestKey,q.targetRef,generation,s.revision!,s.connection_id!,s.connection_revision!,s.tool_digest!,scope.digest,JSON.stringify(scope.uncovered.length?[]:scope.targets.map(t=>t.addr)),start,digest,s.tool_name!)
   return {replay:false as const,id,scope,generation,sourceRevision:Number(s.revision)}
  })
  if(plan.replay){
   if(plan.evidence)return this.store.readTx(d=>result(d,plan.evidence!))
   return this.#active.get(plan.id)??fail('nhc_unconfirmed_previous_attempt')
  }
  const addresses=plan.scope.targets.map(t=>t.addr)
  const fence=(d:Tx)=>{
   if(checkGeneration(d,plan.generation)!==plan.generation||bound(d)?.revision!==plan.sourceRevision||
    inbandScope(d,q.targetRef,this.now()).digest!==plan.scope.digest)fail('nhc_scope_changed')
  }
  const flight=Promise.resolve().then(async()=>{
   let observed:{callId:string;wireDigest:string;structured:Record<string,unknown>;isError:boolean}|undefined
   try{if(!plan.scope.uncovered.length)observed=await this.gateway.callNhc(plan.id,()=>this.store.readTx(fence),this.#lifetime.signal)}catch{/* An unconfirmed read remains unknown, never healthy. */}
   const now=this.now(),outcome=observed?classify(observed.structured,addresses,observed.isError):{health:'unknown' as const,items:[]}
   return this.store.writeTx(d=>{
    try{fence(d)}catch{outcome.health='unknown'}
    if(now<start)outcome.health='unknown'
    const evidenceId=randomUUID(),wireDigest=observed?.wireDigest??hash({callId:plan.id,outcome:'unknown'})
    d.prepare('INSERT INTO nhc_evidences VALUES(?,?,?,?,?,?,?,?)').run(evidenceId,q.targetRef,outcome.health,plan.id,wireDigest,JSON.stringify({items:outcome.items,uncovered:plan.scope.uncovered,remoteTaskId:validId(observed?.structured.task_id)?observed.structured.task_id:null}),now,now+ttl)
    d.prepare('INSERT INTO nhc_evidence_bindings VALUES(?,?,?,?,?)').run(evidenceId,plan.id,plan.generation,plan.scope.digest,wireDigest)
    if(d.prepare('UPDATE nhc_checks SET evidence_id=? WHERE check_id=? AND evidence_id IS NULL').run(evidenceId,plan.id).changes!==1)fail('nhc_evidence_already_bound')
    return result(d,evidenceId)
   })
  }).finally(()=>this.#active.delete(plan.id))
  this.#active.set(plan.id,flight)
  return flight
 }
 async close(){this.#lifetime.abort();await Promise.allSettled(this.#active.values())}
}
