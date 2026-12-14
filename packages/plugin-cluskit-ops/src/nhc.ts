import {createHash,randomUUID} from 'node:crypto'
import {mcpPlan,renderPlanArgs,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {nhcAddress as address,nhcInbandScope as inbandScope,boundNhcSourceIn as bound,
 nhcResultIn as result,type NhcHealth as Health,type NhcResult} from '@cluskit/plugin-cluster-ledger'
export {verifyNhcEvidence,type NhcHealth as Health,type NhcResult} from '@cluskit/plugin-cluster-ledger'
type Store=Pick<OpsStore,'readTx'|'writeTx'> & Partial<Pick<OpsStore,'actionAuthority'>>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Wire=Pick<Gateway,'nhcCatalog'|'callNhc'>
export interface NhcRequest{targetRef:string;requestKey:string;expectedGeneration?:number;expiresWithinMs?:number}
export interface NhcSourceRequest{connectionId:string;revision:number;digest:string;requestKey:string;expectedGeneration:number;selection?:McpPlan;previewDigest?:string}
type NativeSource=Pick<NhcSourceRequest,'connectionId'|'revision'|'digest'>
export interface NhcRevokeRequest{requestKey:string;expectedGeneration:number;sourceRevision:number}
const TTL=300_000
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
// Local, read-only evidence for an investigation proposal. An NHC negative
// may arrive with status=error; it is never a healthy/service/exit receipt.
export function currentNegativeNhcIn(d:Tx,q:{targetRef:string;requestKey:string;evidenceId:string;generation:number;now:number}){
 const s=bound(d)
 if(!s||s.generation!==q.generation)return false
 let scope:string
 try{scope=inbandScope(d,q.targetRef,q.now).digest}catch{return false}
 return !!d.prepare(`SELECT 1 FROM nhc_checks n JOIN nhc_evidence_bindings b ON b.check_id=n.check_id AND b.evidence_id=n.evidence_id
   JOIN nhc_evidences e ON e.evidence_id=b.evidence_id AND e.evidence_call_id=n.check_id AND e.evidence_sha256=b.wire_digest
   JOIN mcp_connection_calls c ON c.call_id=n.check_id AND c.connection_id=n.connection_id AND c.connection_revision=n.connection_revision
   WHERE n.request_key=? AND n.target_ref=? AND n.evidence_id=? AND n.generation=? AND b.generation=n.generation
   AND n.binding_revision=? AND n.connection_id=? AND n.connection_revision=? AND n.tool_digest=? AND n.tool_name=?
   AND n.scope_digest=? AND b.scope_digest=n.scope_digest AND e.target_ref=n.target_ref AND e.health='unhealthy'
   AND e.checked_at<=? AND e.expires_at>? AND c.tool_name=n.tool_name AND c.session_id='@independent-nhc'
   AND c.status IN ('ok','error') AND c.outcome_unknown=0`)
   .get(q.requestKey,q.targetRef,q.evidenceId,q.generation,s.revision!,s.connection_id!,s.connection_revision!,s.tool_digest!,s.tool_name!,scope,q.now,q.now)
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
 sourceIn(d:Tx){const s=bound(d);return s?{connectionId:String(s.connection_id),revision:Number(s.revision),connectionRevision:Number(s.connection_revision),toolDigest:String(s.tool_digest),toolName:String(s.tool_name)}:null}
 source(){return this.store.readTx(d=>this.sourceIn(d))}
 // The Settings path can only establish a first, independent native source.
 // Even a stale or revoked source must not silently be replaced. This receipt
 // grants neither a node nor tool access. Only run() resolves a target.
 private firstSourceIn(d:Tx,q:NativeSource){
  const expectedGeneration=checkGeneration(d)
  if(d.prepare('SELECT 1 FROM nhc_source_binding UNION ALL SELECT 1 FROM nhc_source_actions LIMIT 1').get())
   return {initial:false as const,source:this.sourceIn(d)}
  const tool={connectionId:q.connectionId,revision:q.revision,toolName:'nhc',digest:q.digest}
  const reviewed=this.store.actionAuthority?.semanticForToolIn(d,tool)
  if(!reviewed||reviewed.effect!=='read'||!d.prepare(`SELECT 1 FROM mcp_connections c JOIN mcp_connection_tools t ON t.connection_id=c.id
   WHERE c.id=? AND c.revision=? AND c.enabled=1 AND c.handshake_state='healthy' AND t.tool_name='nhc' AND t.definition_digest=?
     AND t.schema_error IS NULL AND t.read_only_hint=1 AND t.destructive_hint=0`).get(q.connectionId,q.revision,q.digest))
   throw Error('nhc_binding_changed')
  return {initial:true as const,expectedGeneration,binding:reviewed.bindingRef,
   previewDigest:hash(['first_native_nhc_v1',expectedGeneration,tool,reviewed.bindingRef,reviewed.authorizationEpoch])}
 }
 previewSource(q:NativeSource){
  if(!validId(q.connectionId)||!Number.isSafeInteger(q.revision)||q.revision<1||!/^[0-9a-f]{64}$/u.test(q.digest))throw Error('invalid_nhc_binding')
  this.gateway.nhcCatalog({connectionId:q.connectionId,revision:q.revision,digest:q.digest})
  return this.store.readTx(d=>this.firstSourceIn(d,q))
 }
 bindSource(q:NhcSourceRequest){
  if(q.previewDigest!==undefined&&(q.selection!==undefined||typeof q.previewDigest!=='string'||!/^[0-9a-f]{64}$/u.test(q.previewDigest)))throw Error('invalid_nhc_binding')
  if(!validId(q.connectionId)||!validId(q.requestKey)||!Number.isSafeInteger(q.expectedGeneration)||!Number.isSafeInteger(q.revision)||q.revision<1||!/^[0-9a-f]{64}$/u.test(q.digest))fail('invalid_nhc_binding')
  const selection=q.selection===undefined?undefined:mcpPlan(q.selection)
  if(selection){
   const sample='192.0.2.1'
   const args=renderPlanArgs(selection.argsTemplate,{targets:[sample],targetsCsv:sample,requestKey:'validation-only'})
   if(!JSON.stringify(args).includes(sample)||selection.statusTool)fail('nhc_scope_template_required')
  }
  this.gateway.nhcCatalog({...q,...selection?{selection}:{}})
  return this.#sourceAction(q.requestKey,q.expectedGeneration,{kind:'bind',q},(d,generation,v)=>{
   if(q.previewDigest!==undefined){
    const check=this.firstSourceIn(d,q)
    if(!check.initial||check.previewDigest!==q.previewDigest)throw Error('nhc_binding_changed')
   }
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
 async run(q:NhcRequest,trustedFence?:(tx:Tx)=>void):Promise<NhcResult>{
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
   trustedFence?.(d)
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
   trustedFence?.(d)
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
