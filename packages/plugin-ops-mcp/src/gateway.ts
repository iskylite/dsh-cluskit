import {randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import {ProtocolError,type Client} from '@modelcontextprotocol/client'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import {previewConfig,resolveSecrets,validateStoredSecrets,type ConnectionConfig} from './config.ts'
import {openClient} from './transport.ts'
import {archive,canonical,cap,compile,fail,hash,object,reserved,scrub,seal,unseal} from './security.ts'
import {discoveryArgs,discoveryTools,verifyDiscoveryProvider,type DiscoveryAuthority,type DiscoveryKind,type DiscoveryTool} from './discovery.ts'
export type {DiscoveryAuthority,DiscoveryBinding,DiscoveryKind,DiscoveryScope} from './discovery.ts'
export {discoveryArgs} from './discovery.ts'
type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'>
export interface ConnectionRef{connectionId:string;revision:number}
export interface ToolRef extends ConnectionRef{toolName:string;digest:string}
export interface ExposedTool extends ToolRef{epoch:number;publicName:string;description:string;inputSchema:Record<string,unknown>}
export interface SaveConnection{connectionId?:string;revision?:number;name:string;config:unknown;previewDigest:string;secrets?:Record<string,string>}
export interface ToolScope extends ToolRef{authorized:boolean;ordinary:boolean;mode?:'read_only'|'manual_debug_only'}
export interface Receipt{callId:string;preview:string;truncated:boolean}
type CatalogTool=Awaited<ReturnType<Client['listTools']>>['tools'][number]
const resetGrant='authorized=0,authorized_digest=NULL,authorized_mode=NULL,authorized_at_revision=NULL,expose_to_normal_session=0,authorization_epoch=authorization_epoch+1'
const noSession='@owner-debug'
const error=(e:unknown)=>e instanceof Error?e.message:String(e)
const flag=(v:unknown)=>v===true?1:v===false?0:null
const live=(s:AbortSignal)=>{if(s.aborted)throw s.reason??new Error('cancelled')}
async function bounded<T>(p:Promise<T>,s:AbortSignal){
 live(s);let off:()=>void=()=>{}
 const stop=new Promise<never>((_,reject)=>{const abort=()=>reject(s.reason??new Error('cancelled'));s.addEventListener('abort',abort,{once:true});off=()=>s.removeEventListener('abort',abort)})
 try{return await Promise.race([p,stop])}finally{off()}
}
function validId(id:string){if(typeof id!=='string'||!id.trim()||id.length>250||/[\x00-\x1f]/.test(id))fail('invalid_id')}
export class Gateway {
 private pools=new Map<string,{revision:number;stop:AbortController;values:Record<string,string>;client:Promise<Client>}>()
 private owners=new WeakMap<Client,AbortController>()
 private catalogs=new WeakMap<Client,Promise<void>>()
 private observers=new Set<()=>void>()
 private busy=new Set<string>()
 private stopped=false
 constructor(private db:Store,private home:string){}
 onChanged(cb:()=>void){this.observers.add(cb);return ()=>{this.observers.delete(cb)}}
 private changed(){for(const f of this.observers)f()}
 private usable(){if(this.stopped)fail('gateway_closed');if(this.db.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')}
 private conn(id:string,revision?:number){
   const row=this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections WHERE id=?').get(id))??fail('unknown_connection')
   if(revision!==undefined&&row.revision!==revision)fail('revision_conflict')
   return row
 }
 private row(q:ToolRef){
   const c=this.conn(q.connectionId,q.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('connection_requires_sync')
   const r=this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,q.toolName))??fail('unknown_tool')
   if(r.definition_digest!==q.digest)fail('schema_drift_revoked')
   return r
 }
 private async drop(id:string){
   const e=this.pools.get(id);if(!e)return
   this.pools.delete(id);e.stop.abort(new Error('connection_invalidated'))
   try{await (await e.client).close()}catch{/* An already closed/failed transport has no reusable client. */}
 }
 async close(){this.stopped=true;this.observers.clear();await Promise.all([...this.pools.keys()].map(id=>this.drop(id)))}
 private values(q:ConnectionRef){
   const c=this.conn(q.connectionId,q.revision),cfg=previewConfig(JSON.parse(String(c.config_json))).config
   const stored=unseal(this.home,q.connectionId,c.secrets_ciphertext)
   return {cfg,values:resolveSecrets(cfg,stored)}
 }
 private client(q:ConnectionRef,signal:AbortSignal){
   this.usable();const c=this.conn(q.connectionId,q.revision);if(c.enabled!==1)fail('connection_disabled')
   const {cfg,values}=this.values(q)
   let pool=this.pools.get(q.connectionId)
   if(pool&&(pool.revision!==q.revision||canonical(pool.values)!==canonical(values))){void this.drop(q.connectionId);pool=undefined}
   if(!pool){
     const stop=new AbortController()
     const p=openClient(cfg,values,AbortSignal.any([signal,stop.signal]),()=>{
       if(this.pools.get(q.connectionId)?.stop!==stop)return
       this.db.writeTx(d=>{
         d.prepare("UPDATE mcp_connections SET handshake_state='drifted' WHERE id=? AND revision=?").run(q.connectionId,q.revision)
         d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=?').run(q.connectionId)
       })
       void this.drop(q.connectionId);this.changed()
     })
     void p.then(client=>{
       this.owners.set(client,stop)
       const prior=client.onclose
       client.onclose=()=>{
         try{prior?.()}finally{
           if(this.pools.get(q.connectionId)?.stop===stop){
             this.pools.delete(q.connectionId);stop.abort(new Error('transport_closed'))
           }
         }
       }
     },()=>{})
     pool={revision:q.revision,stop,values,client:p};this.pools.set(q.connectionId,pool)
     void p.catch(()=>{if(this.pools.get(q.connectionId)?.stop===stop)this.pools.delete(q.connectionId)})
   }
   return {client:pool.client,values:pool.values,signal:AbortSignal.any([signal,pool.stop.signal])}
 }
 preview(config:unknown){return previewConfig(config)}
 save(input:SaveConnection){
   this.usable()
   const {config,digest}=previewConfig(input.config)
   if(digest!==input.previewDigest)fail('preview_digest_mismatch')
   if(typeof input.name!=='string'||!input.name.trim()||input.name.length>120)fail('invalid_name')
   const id=input.connectionId??randomUUID(),now=Date.now();validId(id)
   const old=input.connectionId?this.conn(id,input.revision):undefined
   if(old&&!Number.isSafeInteger(input.revision))fail('revision_conflict')
   // Preserve local credential values only when editing that exact endpoint/config. Never carry a password to a newly targeted host.
   const same=old&&canonical(JSON.parse(String(old.config_json)))===canonical(config)
   const secret=validateStoredSecrets(config,{...(same?unseal(this.home,id,old.secrets_ciphertext):{}),...input.secrets})
   const blob=seal(this.home,id,secret),revision=old?Number(old.revision)+1:1
   const cfg=config as ConnectionConfig&{env?:string[];bearerRef?:string}
   const env=[...cfg.env??[],...(cfg.bearerRef?.startsWith('env:')?[cfg.bearerRef.slice(4)]:[])]
   if(Object.values(secret).some(s=>s&&canonical([input.name,config]).includes(s)))fail('credential_in_public_config')
   this.db.writeTx(d=>{
     if(!old)d.prepare('INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,env_allowlist_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,input.name,config.transport,canonical(config),blob,JSON.stringify(env),now,now)
     else{
       const ch=d.prepare("UPDATE mcp_connections SET name=?,transport=?,config_json=?,secrets_ciphertext=?,env_allowlist_json=?,enabled=1,handshake_state='pending',last_handshake_at=NULL,expose_to_normal_session=0,revision=?,updated_at=? WHERE id=? AND revision=?").run(input.name,config.transport,canonical(config),blob,JSON.stringify(env),revision,now,id,Number(old.revision))
       if(!ch.changes)fail('revision_conflict')
       d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=?').run(id)
     }
   })
   void this.drop(id);this.changed();return {connectionId:id,revision}
 }
 list(){
   return this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections ORDER BY name').all().map(c=>{
     const slots=Object.keys(unseal(this.home,String(c.id),c.secrets_ciphertext))
     return {connectionId:String(c.id),name:String(c.name),revision:Number(c.revision),config:JSON.parse(String(c.config_json)) as ConnectionConfig,enabled:c.enabled===1,handshakeState:String(c.handshake_state),
       hasPassword:slots.some(k=>k.endsWith('Password')),hasPrivateKey:slots.some(k=>k.endsWith('PrivateKey')),hasPassphrase:slots.some(k=>k.endsWith('Passphrase')),hasBearer:slots.includes('bearer'),
       tools:d.prepare("SELECT * FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NOT 'tool_removed' ORDER BY tool_name").all(c.id!).map(r=>({toolName:String(r.tool_name),digest:String(r.definition_digest),description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json)),readOnlyHint:r.read_only_hint===null?null:r.read_only_hint===1,destructiveHint:r.destructive_hint===null?null:r.destructive_hint===1,schemaError:r.schema_error,authorized:r.authorized===1,mode:r.authorized_mode,ordinary:r.expose_to_normal_session===1}))}
   }))
 }
 private async openCheck(q:ConnectionRef,sync:boolean){
   const signal=AbortSignal.timeout(12000)
   let attempted:Promise<Client>|undefined
   try{
     const wire=this.client(q,signal);attempted=wire.client;const client=await bounded(wire.client,wire.signal);live(wire.signal)
     if(sync)await this.checkedCatalog(q,client,wire.signal,wire.values)
     else this.db.writeTx(d=>d.prepare("UPDATE mcp_connections SET last_handshake_at=?,handshake_state=CASE WHEN handshake_state='drifted' THEN 'drifted' ELSE 'healthy' END WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision))
     return {connectionId:q.connectionId,revision:q.revision,tools:sync?this.list().find(i=>i.connectionId===q.connectionId)!.tools:undefined}
   }catch(e){
     const current=this.conn(q.connectionId)
     const active=this.pools.get(q.connectionId)
     if(current.revision===q.revision&&(!active||active.client===attempted)){
       void this.drop(q.connectionId);this.db.writeTx(d=>d.prepare("UPDATE mcp_connections SET handshake_state='error' WHERE id=? AND revision=?").run(q.connectionId,q.revision));this.changed()
     }
     throw new Error(this.safeError(q,e))
   }
 }
 private safeError(q:ConnectionRef,e:unknown){
   let values:Record<string,string>
   try{values=this.values(q).values}catch{return 'connection_preflight_failed'}
   return cap(String(scrub(error(e),values)),2000).text
 }
 handshake(q:ConnectionRef){return this.openCheck(q,false)}
 syncTools(q:ConnectionRef){return this.openCheck(q,true)}
 private async checkedCatalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>){
   let inspecting=this.catalogs.get(client)
   if(!inspecting){
     inspecting=this.catalog(q,client,signal,values);this.catalogs.set(client,inspecting)
     const ended=()=>{if(this.catalogs.get(client)===inspecting)this.catalogs.delete(client)}
     void inspecting.then(ended,ended)
   }
   try{return await bounded(inspecting,signal)}catch(e){
     // Abort/error from an old revoked pool cannot invalidate a newer revision or a replacement connection.
     if(this.owners.get(client)===this.pools.get(q.connectionId)?.stop&&this.pools.has(q.connectionId)&&this.conn(q.connectionId).revision===q.revision){
       this.db.writeTx(d=>{
         d.prepare("UPDATE mcp_connections SET handshake_state='drifted',expose_to_normal_session=0 WHERE id=? AND revision=?").run(q.connectionId,q.revision)
         d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=?').run(q.connectionId)
       })
       void this.drop(q.connectionId);this.changed()
     }
     throw e
   }
 }
 private async readWireCatalog(client:Client,signal:AbortSignal){
   // Request explicit pages. listTools() may return a cached catalogue; callTool() may itself retry. Neither is authoritative for these gates.
   const all:CatalogTool[]=[],seen=new Set<string>(),names=new Set<string>();let cursor:string|undefined
   do{
     const page=await bounded(client.request({method:'tools/list',params:cursor?{cursor}:{}},{signal,timeout:12000}),signal)
     for(const t of page.tools){
       if(names.has(t.name)||names.size>=4096||!t.name||t.name.length>128)fail('invalid_tool_catalog')
       names.add(t.name);all.push(t)
     }
     cursor=page.nextCursor
     if(cursor!==undefined){if(!cursor||seen.has(cursor)||seen.size>=256)fail('invalid_catalog_pagination');seen.add(cursor)}
   }while(cursor!==undefined)
   return {all,names}
 }
 private async catalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>){
   const {all,names}=await this.readWireCatalog(client,signal)
   const rows=all.map(t=>{
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     if(canonical(scrub(def,values))!==canonical(def))fail('secret_in_tool_catalog')
     let schemaError:string|null=null
     try{compile(t.inputSchema);if(t.outputSchema!==undefined)compile(t.outputSchema)}catch(e){schemaError=cap(error(e),400).text}
     return {raw:t,digest:hash(def),schemaError}
   })
   live(signal);this.usable();this.conn(q.connectionId,q.revision)
   const changed=this.db.writeTx(d=>{
     let drift=false
     const prev=d.prepare("SELECT tool_name FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NOT 'tool_removed'").all(q.connectionId)
     for(const r of prev)if(!names.has(String(r.tool_name))){drift=true;d.prepare("UPDATE mcp_connection_tools SET schema_error='tool_removed',definition_digest='',"+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,r.tool_name!)}
     for(const {raw:t,digest,schemaError} of rows){
       const prior=d.prepare('SELECT definition_digest FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,t.name)
       if(prior?.definition_digest===digest)continue
       drift=true
       if(prior)d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
       d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,output_schema_json,read_only_hint,destructive_hint,definition_digest,schema_error) VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(connection_id,tool_name) DO UPDATE SET description=excluded.description,input_schema_json=excluded.input_schema_json,output_schema_json=excluded.output_schema_json,read_only_hint=excluded.read_only_hint,destructive_hint=excluded.destructive_hint,definition_digest=excluded.definition_digest,schema_error=excluded.schema_error`).run(q.connectionId,t.name,t.description??'',canonical(t.inputSchema),t.outputSchema?canonical(t.outputSchema):null,flag(t.annotations?.readOnlyHint),flag(t.annotations?.destructiveHint),digest,schemaError)
     }
     d.prepare("UPDATE mcp_connections SET expose_to_normal_session=EXISTS(SELECT 1 FROM mcp_connection_tools WHERE connection_id=mcp_connections.id AND expose_to_normal_session=1),handshake_state='healthy',last_handshake_at=? WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision)
     return drift
   })
   if(changed)this.changed()
 }
 /** Read-only setup/plan proof. No request or process spawn. Only an owner-reviewed exact native catalogue qualifies. */
 discoveryCatalog(pin:DiscoveryAuthority){
   const c=this.conn(pin.connectionId,pin.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('source_unavailable')
   verifyDiscoveryProvider(previewConfig(JSON.parse(String(c.config_json))).config)
   for(const name of discoveryTools){
     const digest=this.discoveryDigest(pin,name),row=this.row({...pin,toolName:name,digest})
     if(row.schema_error||row.read_only_hint!==1||row.destructive_hint===1)fail('source_unavailable')
   }
 }
 discoveryCatalogAvailable(){
   return this.list().some(c=>{
     const find=(name:DiscoveryTool)=>c.tools.find(t=>t.toolName===name)?.digest??''
     try{this.discoveryCatalog({connectionId:c.connectionId,revision:c.revision,discoverDigest:find('discover'),statusDigest:find('task_status'),streamDigest:find('task_stream')});return true}catch{return false}
   })
 }
 private discoveryDigest(pin:DiscoveryAuthority,name:DiscoveryTool){
   return name==='discover'?pin.discoverDigest:name==='task_status'?pin.statusDigest:pin.streamDigest
 }
 private originalDiscovery(leaseId:string,expectedVersion:number){
   const row=this.db.readTx(d=>d.prepare("SELECT * FROM discovery_scan_leases WHERE lease_id=? AND version=? AND settled_at IS NULL").get(leaseId,expectedVersion))??fail('stale_discovery_lease')
   const pin=JSON.parse(String(row.binding_json)) as DiscoveryAuthority
   if(pin.connectionId!==row.provider_id||pin.revision!==row.provider_revision)fail('provider_binding_mismatch')
   return {row,pin}
 }
 /** NHC is reserved: owner may bind a reviewed source to this one deterministic read-only use. */
 nhcCatalog(q:ConnectionRef&{digest:string}){
   this.usable()
   const c=this.conn(q.connectionId,q.revision),t=this.row({...q,toolName:'nhc'})
   verifyDiscoveryProvider(previewConfig(JSON.parse(String(c.config_json))).config)
   if(t.schema_error||t.read_only_hint!==1||t.destructive_hint===1)fail('nhc_source_unavailable')
   const schema=JSON.parse(String(t.input_schema_json))
   if(!object(schema.properties)||!['nodes','sync','protocol'].every(k=>Object.hasOwn(schema.properties,k)))fail('nhc_native_contract_unavailable')
 }
 async callNhc(checkId:string,fence:()=>void,external?:AbortSignal){
   validId(checkId)
   const readBinding=()=>{
    const row=this.db.readTx(d=>d.prepare(`SELECT b.*,n.addresses_json FROM nhc_source_binding b JOIN nhc_checks n
      ON n.connection_id=b.connection_id AND n.connection_revision=b.connection_revision AND n.tool_digest=b.tool_digest
      AND n.binding_revision=b.revision AND n.generation=b.generation JOIN runtime_state s
      ON s.singleton=1 AND s.recovery_generation=b.generation AND s.recovery_quarantine=0
      WHERE n.check_id=? AND n.evidence_id IS NULL`).get(checkId))??fail('nhc_binding_changed')
    return {connectionId:String(row.connection_id),revision:Number(row.connection_revision),digest:String(row.tool_digest),addresses:JSON.parse(String(row.addresses_json)) as unknown}
   }
   const q=readBinding(),toolName='nhc',addresses=q.addresses
   if(!Array.isArray(addresses)||!addresses.length||addresses.length>4096||new Set(addresses).size!==addresses.length||addresses.some(s=>typeof s!=='string'||!isIP(s)))return fail('invalid_nhc_scope')
   const args={nodes:addresses.join(','),protocol:'ssh',sync:true}
   this.nhcCatalog(q)
   // Native NHC permits 300 seconds per site batch (no storage check). Keep handshake bounded,
   // but do not impose a 12-second generic diagnostic deadline on actual independent checks.
   const limit=AbortSignal.timeout(330_000),signal=external?AbortSignal.any([external,limit]):limit
   const connectSignal=AbortSignal.any([signal,AbortSignal.timeout(12_000)])
   const wire=this.client(q,signal),client=await bounded(wire.client,connectSignal),start=Date.now()
   await this.checkedCatalog(q,client,AbortSignal.any([connectSignal,wire.signal]),wire.values)
   const latest=this.row({...q,toolName})
   if(!compile(JSON.parse(String(latest.input_schema_json)))(args))fail('MCP_INVALID_ARGUMENTS')
   live(wire.signal);this.nhcCatalog(readBinding());fence()
   this.db.writeTx(d=>d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown) VALUES(?,?,?,'nhc','@independent-nhc',?,'timeout',0,?,1)")
    .run(checkId,q.connectionId,q.revision,JSON.stringify(args),start))
   try{
    const result=await bounded(client.request({method:'tools/call',params:{name:toolName,arguments:args}},{signal:wire.signal,timeout:330_000}),wire.signal)
    live(wire.signal);this.nhcCatalog(readBinding());fence()
    if(!object(result.structuredContent)||latest.output_schema_json&&!compile(JSON.parse(String(latest.output_schema_json)))(result.structuredContent))fail('MCP_INVALID_RESULT')
    // Native NHC flags real alarms as an error with structured receipts; no such
    // response can ever be interpreted as healthy, but preserve its negative evidence.
    const value=scrub(result.structuredContent,wire.values) as Record<string,unknown>,isError=result.isError===true
    const text=JSON.stringify(value),preview=cap(text,16384)
    const path=archive(this.home,checkId,text)
    this.db.writeTx(d=>d.prepare('UPDATE mcp_connection_calls SET preview_text=?,archive_rel_path=?,truncated=?,status=?,duration_ms=?,outcome_unknown=0 WHERE call_id=?')
     .run(preview.text,path,Number(preview.truncated),isError?'error':'ok',Date.now()-start,checkId))
    return {callId:checkId,structured:value,isError,wireDigest:hash(value)}
   }catch(e){if(wire.signal.aborted)void this.drop(q.connectionId);throw new Error(cap(String(scrub(error(e),wire.values)),600).text)}
 }
 /** Only the immutable lease can form a discovery request. Never exposes a generic domain call to the model/RPC. */
 async dispatchDiscoveryLease(leaseId:string,version:number,external?:AbortSignal){
   this.usable()
   const {row,pin}=this.originalDiscovery(leaseId,version)
   const saved=JSON.parse(String(row.binding_json)) as {kind:DiscoveryKind;scope:unknown;planRevision:number}
   const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])])
   this.discoveryCatalog(pin)
   const wire=this.client(pin,signal),client=await bounded(wire.client,wire.signal)
   const args={...discoveryArgs(saved.kind,saved.scope),idempotency_key:String(row.request_key),sync:false}
   return this.discoveryWire(pin,client,wire.values,wire.signal,'discover',args,()=>{
     this.usable();this.discoveryCatalog(pin)
     // Bind the one-shot claim to the unchanged owner-reviewed plan, exact connection
     // and runtime generation after all waiting and immediately before network send.
     const changes=this.db.writeTx(d=>d.prepare(`UPDATE discovery_scan_leases SET submitted_at=?
       WHERE lease_id=? AND version=? AND settled_at IS NULL AND submitted_at IS NULL AND generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
       AND EXISTS(SELECT 1 FROM discovery_plans p WHERE p.id=discovery_scan_leases.plan_id AND p.connection_id=discovery_scan_leases.provider_id AND p.revision=? AND (?=0 OR p.enabled=1))`).run(Date.now(),leaseId,version,saved.planRevision,String(row.request_key).startsWith('schedule:')?1:0).changes)
     if(!changes)fail('discovery_claim_not_current')
   })
 }
 async observeDiscoveryLease(leaseId:string,version:number,fromSeq?:number,external?:AbortSignal){
   if(this.stopped)fail('gateway_closed')
   const {row,pin}=this.originalDiscovery(leaseId,version)
   const id=row.remote_scan_id
   const name=fromSeq===undefined?'task_status':'task_stream'
   if(fromSeq!==undefined&&(typeof id!=='string'||!Number.isSafeInteger(fromSeq)||fromSeq<1))fail('invalid_discovery_cursor')
   const args=fromSeq!==undefined?{task_id:id,from_seq:fromSeq,limit:200,wait_ms:0,event_filter:'result|summary'}:id?{task_id:id,include_results:true}:{idempotency_key:String(row.request_key),tool:'discover',include_results:true}
   const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])])
   // Recovery is intentionally a separate *read-only* path. Scope, provider
   // revision, original request key and accepted task id come only from the lease.
   if(this.db.getRuntimeState().recovery_quarantine===0&&this.conn(pin.connectionId,pin.revision).enabled===1){
     const wire=this.client(pin,signal),client=await bounded(wire.client,wire.signal)
     return this.discoveryWire(pin,client,wire.values,wire.signal,name,args,()=>{this.originalDiscovery(leaseId,version)})
   }
   const {cfg,values}=this.values(pin)
   const client=await openClient(cfg,values,signal,()=>{})
   try{return await this.discoveryWire(pin,client,values,signal,name,args,()=>{this.originalDiscovery(leaseId,version)})}
   finally{await client.close()}
 }
 private async discoveryWire(pin:DiscoveryAuthority,client:Client,values:Record<string,string>,signal:AbortSignal,name:DiscoveryTool,args:Record<string,unknown>,claim:()=>void){
   const cfg=previewConfig(JSON.parse(String(this.conn(pin.connectionId,pin.revision).config_json))).config
   verifyDiscoveryProvider(cfg)
   try{
     const {all}=await this.readWireCatalog(client,signal)
     const t=all.find(t=>t.name===name)??fail('source_unavailable')
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     if(canonical(scrub(def,values))!==canonical(def)||t.annotations?.readOnlyHint!==true||t.annotations.destructiveHint===true||hash(def)!==this.discoveryDigest(pin,name))fail('schema_drift_revoked')
     const input=compile(t.inputSchema),output=t.outputSchema===undefined?undefined:compile(t.outputSchema)
     if(!input(args))fail('MCP_INVALID_ARGUMENTS')
     live(signal);this.conn(pin.connectionId,pin.revision);claim()
     const result=await bounded(client.request({method:'tools/call',params:{name,arguments:args}},{signal,timeout:12000}),signal)
     if(result.isError===true)fail('MCP_DISCOVERY_TOOL_ERROR')
     if(!object(result.structuredContent)||output&&!output(result.structuredContent))fail('MCP_INVALID_RESULT')
     return scrub(result.structuredContent,values) as Record<string,unknown>
   }catch(e){throw new Error(cap(String(scrub(error(e),values)),600).text)}
 }
 setBusy(id:string,v:boolean){if(v)this.busy.add(id);else this.busy.delete(id)}
 bindAssistant(id:string){
   validId(id);this.usable()
   this.db.writeTx(d=>{
     const existing=d.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()
     if(existing&&existing.assistant_session_id!==id)fail('assistant_already_bound')
     if(!existing)d.prepare('INSERT INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,?)').run(id)
   });this.changed()
 }
 private assistant(id:string){return !!this.db.readTx(d=>d.prepare('SELECT 1 FROM mcp_session_authority WHERE singleton=1 AND assistant_session_id=?').get(id))}
 saveToolScope(q:ToolScope){
   this.usable();const r=this.row(q),mode=q.mode??'read_only'
   if(typeof q.authorized!=='boolean'||typeof q.ordinary!=='boolean'||!['read_only','manual_debug_only'].includes(mode))fail('invalid_tool_scope')
   const allow=q.authorized,ordinary=allow&&q.ordinary
   if(allow&&(r.schema_error||reserved.has(q.toolName)||q.toolName.startsWith('clus_call')))fail(r.schema_error?'invalid_schema':'reserved_tool')
   if(allow&&(r.read_only_hint!==1||r.destructive_hint===1))fail('read_only_hint_missing')
   if(ordinary&&mode!=='read_only')fail('invalid_tool_scope')
   const widening=allow&&(r.authorized!==1||mode==='read_only'&&r.authorized_mode!=='read_only'||ordinary&&r.expose_to_normal_session!==1)
   if(widening&&[...this.busy].some(id=>ordinary||this.assistant(id)))fail('revision_conflict: session_busy')
   this.db.writeTx(d=>{const u=d.prepare('UPDATE mcp_connection_tools SET authorized=?,authorized_mode=?,authorized_at_revision=?,authorized_digest=?,expose_to_normal_session=?,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=? AND EXISTS(SELECT 1 FROM mcp_connections WHERE id=? AND revision=?)').run(allow?1:0,allow?mode:null,allow?q.revision:null,allow?q.digest:null,ordinary?1:0,q.connectionId,q.toolName,q.digest,q.connectionId,q.revision)
     if(!u.changes)fail('revision_conflict')
     d.prepare('UPDATE mcp_connections SET expose_to_normal_session=EXISTS(SELECT 1 FROM mcp_connection_tools WHERE connection_id=? AND expose_to_normal_session=1) WHERE id=?').run(q.connectionId,q.connectionId)})
   void this.drop(q.connectionId);this.changed();return {authorized:allow,ordinary}
 }
 tools(sessionId:string):ExposedTool[]{
   if(!sessionId||this.stopped||this.db.getRuntimeState().recovery_quarantine!==0)return []
   const assistant=this.assistant(sessionId)
   return this.db.readTx(d=>d.prepare(`SELECT t.*,c.revision FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.authorized=1 AND t.authorized_mode='read_only' AND t.authorized_digest=t.definition_digest AND t.authorized_at_revision=c.revision AND t.schema_error IS NULL AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1 AND (?=1 OR t.expose_to_normal_session=1) ORDER BY t.connection_id,t.tool_name`).all(assistant?1:0)).filter(r=>!reserved.has(String(r.tool_name))&&!String(r.tool_name).startsWith('clus_call')).map(r=>{
     const cid=String(r.connection_id),raw=String(r.tool_name)
     return {connectionId:cid,revision:Number(r.revision),toolName:raw,digest:String(r.definition_digest),epoch:Number(r.authorization_epoch),publicName:'mcp__'+hash([cid,raw]).slice(0,12)+'__'+raw.replace(/[^A-Za-z0-9_-]/gu,'_').slice(0,43),description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json))}
   })
 }
 private guard(q:ToolRef,id:string,epoch:number,manual:boolean){
   this.usable();const r=this.row(q)
   if(!r.authorized||r.authorized_digest!==q.digest||r.authorized_at_revision!==q.revision||r.authorization_epoch!==epoch||r.read_only_hint!==1||r.destructive_hint===1||r.schema_error||reserved.has(q.toolName)||q.toolName.startsWith('clus_call'))fail('tool_not_authorized')
   if(!manual&&(r.authorized_mode!=='read_only'||(!this.assistant(id)&&r.expose_to_normal_session!==1)))fail('session_not_authorized')
   return r
 }
 call(id:string,q:ExposedTool,args:unknown,signal?:AbortSignal){return this.execute(id,q,q.epoch,args,false,signal)}
 debug(q:ToolRef&{args:unknown}){const r=this.row(q);return this.execute(noSession,q,Number(r.authorization_epoch),q.args,true)}
 private async execute(id:string,q:ToolRef,epoch:number,args:unknown,manual:boolean,external?:AbortSignal):Promise<Receipt>{
   const start=Date.now(),callId=randomUUID(),limit=AbortSignal.timeout(12000),signal=external?AbortSignal.any([limit,external]):limit
   const c=this.conn(q.connectionId)
   let sent=false,claimed=false,classification='blocked',unknown=false,value:unknown,failed:string|undefined,values:Record<string,string>={}
   try{
     const r=this.guard(q,id,epoch,manual)
     values=this.values(q).values
     if(!object(args)||!compile(JSON.parse(String(r.input_schema_json)))(args))fail('MCP_INVALID_ARGUMENTS')
     const wire=this.client(q,signal);values=wire.values
     const client=await bounded(wire.client,wire.signal)
     await this.checkedCatalog(q,client,wire.signal,wire.values)
     const latest=this.guard(q,id,epoch,manual);live(wire.signal)
     // Persist the original call id before handing bytes to the wire. A crash at either side
     // of send leaves one conservative unknown receipt, never an invitation to dispatch again.
     this.db.writeTx(d=>d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown) VALUES(?,?,?,?,?,?,'timeout',0,?,1)").run(callId,q.connectionId,q.revision,q.toolName,id,JSON.stringify(scrub(args,values)),start))
     claimed=true;sent=true
     const result=await bounded(client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:12000}),wire.signal)
     sent=false
     this.guard(q,id,epoch,manual)
     if(result.isError===true){classification='error';value=scrub(result,values);fail('MCP_TOOL_ERROR')}
     if(latest.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(latest.output_schema_json)))(result.structuredContent))){classification='error';fail('MCP_INVALID_RESULT')}
     value=scrub(result,values);classification='ok'
   }catch(e){
     unknown=sent&&!(e instanceof ProtocolError)
     classification=unknown?'timeout':sent?'error':classification
     // A returned protocol error is not a new dispatch request; never repeat a tools/call.
     failed=unknown?'outcome_unknown':String(scrub(error(e),values))
     value??={error:failed}
     if(unknown)void this.drop(q.connectionId)
   }
   const text=JSON.stringify(value),preview=cap(text,16*1024)
   const path=archive(this.home,callId,text)
   const safeArgs=classification==='blocked'?{blocked:true}:scrub(args,values)
   if(claimed)this.db.writeTx(d=>d.prepare('UPDATE mcp_connection_calls SET preview_text=?,archive_rel_path=?,truncated=?,status=?,duration_ms=?,outcome_unknown=? WHERE call_id=?').run(preview.text,path,Number(preview.truncated),classification,Date.now()-start,Number(unknown),callId))
   else this.db.writeTx(d=>d.prepare('INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,archive_rel_path,truncated,status,duration_ms,created_at,outcome_unknown) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(callId,q.connectionId,Number.isSafeInteger(q.revision)?q.revision:Number(c.revision),q.toolName,id,JSON.stringify(safeArgs),preview.text,path,Number(preview.truncated),classification,Date.now()-start,start,Number(unknown)))
   if(failed)throw new Error(failed+' (call '+callId+')')
   return {callId,preview:preview.text,truncated:preview.truncated}
 }
}
