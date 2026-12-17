import {createHash,randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import {ProtocolError,type Client} from '@modelcontextprotocol/client'
import {assistantRebindReceiptIn,bindAssistantIdentityIn,rebindAssistantIdentityIn,ensureToolComponent,formatOpsError,lookupOpsError,publicToolName,riskTier,saveConnectionIdentity,type McpRisk,type McpToolMode,type OpsStore,type ActionAuthority,type ActionBindingAdapter,type ActionBindingDefinition,type ActionOriginalKey,type ActionPreparedValidator,type ActionObservation,type ActionStartPermit,type FrozenAction,type ActionTargetSnapshot,type ActionCancelPermit,type ActionCancelValidator} from '@cluskit/plugin-ops-store'
import {previewConfig,resolveSecrets,validateStoredSecrets,type ConnectionConfig} from './config.ts'
import {isRetryableTransportFailure,lastTransportFailure,openClient,type CheckProgress} from './transport.ts'
import {archive,canonical,cap,compile,credentialIdentity,fail,hash,object,scrub,seal,unseal} from './security.ts'
import { mcpPlan,renderPlanArgs,type McpPlan,type PlanPurpose,type PlanJson,type PlanArgs } from './plan.ts'
import {discoveryArgs,discoveryTools,type DiscoveryAuthority,type DiscoveryKind,type DiscoveryTool} from './discovery.ts'
export type {DiscoveryAuthority,DiscoveryBinding,DiscoveryKind,DiscoveryScope} from './discovery.ts'
export {discoveryArgs} from './discovery.ts'
type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'>&Pick<OpsStore,'actionAuthority'>
export interface ConnectionRef{connectionId:string;revision:number}
export interface ToolRef extends ConnectionRef{toolName:string;digest:string}
export interface ExposedTool extends ToolRef{risk:McpRisk;mode:'read_only'|'confirmed';requireConfirmation:boolean;epoch:number;semanticKey:string;publicName:string;description:string;inputSchema:Record<string,unknown>}
export interface PreparedBenchmarkMcpAction {readonly validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>}
export interface PreparedCancelMcpAction {readonly original:ActionOriginalKey;readonly validateIn:ActionCancelValidator;start(permit:ActionCancelPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>;close?():Promise<void>}
export interface PreparedMcpAction {readonly frozen:FrozenAction;readonly validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<ActionObservation>}
export interface McpActionAdapter extends ActionBindingAdapter {readonly kind:'manual_sync_mcp';validateArgumentsIn(tx:Parameters<ActionBindingAdapter['validateBindingIn']>[0],definition:ActionBindingDefinition,args:FrozenAction['args'],snapshot:ActionTargetSnapshot):void;prepare(frozen:FrozenAction,signal?:AbortSignal):Promise<PreparedMcpAction>;lookup(original:ActionOriginalKey,signal?:AbortSignal):Promise<ActionObservation>}
export interface SaveConnection{connectionId?:string;revision?:number;name:string;config:unknown;previewDigest:string;secrets?:Record<string,string>}
export interface SemanticReview extends ToolRef {sessionId:string;expectedBindingRevision:number;requestKey:string;bindingId?:string;expectedRevision:number;effect:'read'|'device_write';action:string;targetField?:string;risk?:'write'|'destructive'}
export interface ToolScope extends ToolRef{authorized:boolean;ordinary:boolean;mode?:McpToolMode}
export interface ConfirmationPrompt {risk:McpRisk; connectionName:string; toolName:string; endpoint:string; argumentsJson:string; phase:1|2}
export type ConfirmCall=(prompt:Readonly<ConfirmationPrompt>,signal:AbortSignal)=>Promise<boolean>
export interface Receipt{callId:string;preview:string;truncated:boolean}
type CatalogTool=Awaited<ReturnType<Client['listTools']>>['tools'][number]
type OriginalLogSelector={id:string;generation:string;sequence:number;benchmark:string;item:number;step:number;nodes:string[];group?:number;pair?:string[];deviceIndex?:string}
interface Pool {progress:CheckProgress;identity?:{name:string;version:string};revision:number;stop:AbortController;values:Record<string,string>;client:Promise<Client>;catalogVersion:number;refreshing:boolean}
const resetGrant='authorized=0,authorized_digest=NULL,authorized_mode=NULL,authorized_at_revision=NULL,expose_to_normal_session=0,authorization_epoch=authorization_epoch+1'
const noSession='@owner-debug'
const rowRisk=(name:string,row:{read_only_hint?:unknown;destructive_hint?:unknown})=>
 riskTier({toolName:name,readOnlyHint:row.read_only_hint===1,destructiveHint:row.destructive_hint===1})
const hasDisplayControl=(text:string)=>/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text)
const error=(e:unknown)=>e instanceof Error?e.message:String(e)
function diagnostic(e:unknown,values:Record<string,string>){
 const safe=(text:string)=>cap(String(scrub(text,values))
   .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[REDACTED]')
   .replace(/(\bbearer\s+|\b(?:password|token|api[_-]?key|secret|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[REDACTED]')
   .replace(/[\x00-\x1f\x7f]/g,' '),600).text
 const raw=object(e)&&typeof e.code==='string'?e.code:error(e)
 const code=/^[a-zA-Z][a-zA-Z0-9_]{1,100}(?::[a-zA-Z0-9_-]{1,50})?$/.test(raw)?safe(raw):
   e instanceof ProtocolError?'MCP_PROTOCOL_ERROR':e instanceof Error&&e.name==='TimeoutError'?'transport_timeout':'mcp_call_failed'
 const detail=object(e)&&typeof e.detail==='string'?safe(e.detail):e instanceof ProtocolError?'JSON-RPC '+e.code:undefined
 return {code,detail}
}
function checkFailure(e:unknown,progress:CheckProgress,listing:boolean,timedOut:boolean){
 const stage=listing?'同步工具目录':progress.stage
 if(progress.systemCode){
  const code=progress.systemCode
  const hint=code==='ENOENT'?'找不到可执行文件，请检查绝对路径。':code==='EACCES'?'没有执行权限，请检查文件权限。':
   code==='ENOTFOUND'?'无法解析主机名，请检查域名和 DNS。':code==='ECONNREFUSED'?'连接被拒绝，请检查服务是否在指定端口运行。':
   code.includes('CERT')?'证书验证失败，请检查证书有效期和信任链。':'网络连接失败，请核对地址、端口和网络连接。'
  return stage+'失败。'+hint+' ['+code+']'
 }
 const status=progress.httpStatus
 if(status){
  const hint=status===401||status===403?'请核对访问令牌及服务权限。':status===404?'请核对 MCP 服务路径。':'请检查服务地址及服务端日志。'
  return stage+'失败，服务返回 HTTP '+status+'。'+hint
 }
 if(progress.exitCode!==undefined){
  const code=progress.exitCode
  const hint=code===127?'未找到命令，请核对可执行文件路径。':code===126?'命令无法执行，请检查权限。':'请核对启动参数和服务日志。'
  return stage+'失败，MCP 程序已退出（退出码 '+code+'）。'+hint
 }
 const raw=timedOut?'transport_timeout':diagnostic(e,{}).code
 // Never echo arbitrary codes from an SSH library or a remote endpoint.
 const sshReason=/^ssh_transport_failed:(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_AGAIN|AUTHENTICATION|client-socket|client-ssh|protocol|handshake|SSH_ERROR)$/
 const code=raw.startsWith('ssh_transport_failed:')?(sshReason.test(raw)?raw:'ssh_transport_failed'):
  lookupOpsError(raw)?raw:'mcp_check_failed'
 const {cause,action}=lookupOpsError(code)!
 return stage+'失败。'+cause+' '+action+' ['+code+']'
}
const flag=(v:unknown)=>v===true?1:v===false?0:null
const live=(s:AbortSignal)=>{if(s.aborted)throw s.reason??new Error('cancelled')}
async function bounded<T>(p:Promise<T>,s:AbortSignal){
 live(s);let off:()=>void=()=>{}
 const stop=new Promise<never>((_,reject)=>{const abort=()=>reject(s.reason??new Error('cancelled'));s.addEventListener('abort',abort,{once:true});off=()=>s.removeEventListener('abort',abort)})
 try{return await Promise.race([p,stop])}finally{off()}
}
function validId(id:string){if(typeof id!=='string'||!id.trim()||id.length>250||/[\x00-\x1f]/.test(id))fail('invalid_id')}
// A connection has a single mutable row. The frozen revision remains the
// only route for original-key status (including serving compensation). Check
// in the same writer transaction as the CAS. Never infer exit from a deadline,
// control/hold state, cancellation ACK, a changed head or a recovery epoch.
function guardNativeRevision(d:Parameters<ActionPreparedValidator>[0],id:string,revision:number){
 const active=d.prepare(`SELECT o.rowid AS cursor,o.operation_id,o.provider_id,o.request_key,l.frozen_json,b.input_digest,b.provider_revision
  FROM ops_operations o LEFT JOIN action_operation_links l USING(operation_id)
  LEFT JOIN ops_operation_bindings b USING(operation_id)
  WHERE o.kind='action' AND o.effect_state IN ('prepared','dispatched','unknown') AND o.rowid>?
  ORDER BY o.rowid LIMIT 32`)
 let cursor=Number.MIN_SAFE_INTEGER
 for(;;){
  const rows=active.all(cursor)
  for(const r of rows){
   const raw=r.frozen_json
   if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.input_digest)return fail('action_original_binding_unverified')
   let f:unknown
   try{f=JSON.parse(raw)}catch{return fail('action_original_binding_unverified')}
   if(!object(f)||!object(f.binding)||f.operationId!==r.operation_id||f.requestKey!==r.request_key||
     f.providerId!==r.provider_id||f.providerRevision!==r.provider_revision||
     f.binding.providerId!==f.providerId||f.binding.providerRevision!==f.providerRevision)return fail('action_original_binding_unverified')
   const b=f.binding
   if(b.transportKind==='manual_sync_mcp')continue // This transport has no original lookup.
   if(b.transportKind!=='cluskit2_benchmark'&&b.transportKind!=='cluskit2_serving')return fail('action_original_binding_unverified')
   if(b.connectionId===undefined&&b.connectionRevision===undefined&&b.transportKind==='cluskit2_benchmark'&&
     typeof b.providerId==='string'&&b.providerId.startsWith('clusbench:'))continue // Direct pool.
   if(typeof b.connectionId!=='string'||!b.connectionId||typeof b.connectionRevision!=='number'||
     !Number.isSafeInteger(b.connectionRevision)||b.connectionRevision<1)return fail('action_original_binding_unverified')
   if(b.connectionId===id&&b.connectionRevision===revision)return fail('connection_revision_in_use')
  }
  if(rows.length<32)return
  cursor=Number(rows.at(-1)!.cursor)
 }
}
function guardConnectionDelete(d:Parameters<ActionPreparedValidator>[0],id:string){
 const inFlight=d.prepare(`SELECT o.rowid AS cursor,o.kind,o.provider_id,l.frozen_json
  FROM ops_operations o LEFT JOIN action_operation_links l USING(operation_id)
  WHERE o.effect_state IN ('prepared','dispatched','unknown') AND o.rowid>?
  ORDER BY o.rowid LIMIT 32`)
 let cursor=Number.MIN_SAFE_INTEGER
 for(;;){
  const rows=inFlight.all(cursor)
  for(const r of rows){
   if(r.provider_id==='mcp:'+id)return fail('connection_in_use')
   if(typeof r.frozen_json==='string'){
    try{
     const f=JSON.parse(r.frozen_json) as {binding?:{connectionId?:unknown;providerId?:unknown}}
     if(f.binding?.connectionId===id||f.binding?.providerId==='mcp:'+id)return fail('connection_in_use')
    }catch{/* Corrupt links are left to action validation. */}
   }
  }
  if(rows.length<32)break
  cursor=Number(rows.at(-1)!.cursor)
 }
 if(d.prepare('SELECT 1 FROM discovery_scan_leases l JOIN discovery_plans p ON p.id=l.plan_id WHERE p.connection_id=? AND l.settled_at IS NULL').get(id))return fail('connection_in_use')
 if(d.prepare("SELECT 1 FROM mcp_business_plan_drafts WHERE connection_id=? AND state='awaiting_review'").get(id))return fail('connection_has_pending_drafts')
 if(d.prepare('SELECT 1 FROM benchmark_plan_previews p JOIN mcp_business_plan_drafts m ON m.draft_id=p.mcp_draft_id WHERE m.connection_id=?').get(id))return fail('connection_referenced_by_benchmark_preview')
}

function manualTargetMapping(raw:unknown):{kind:'object_refs'|'node_addresses';field:string}{
 if(!object(raw)||canonical(Object.keys(raw).sort())!==canonical(['field','kind'])||
   (raw.kind!=='object_refs'&&raw.kind!=='node_addresses')||typeof raw.field!=='string'||!raw.field)return fail('invalid_manual_mcp_target_mapping')
 return raw as {kind:'object_refs'|'node_addresses';field:string}
}
function assertManualTargetArgs(mapping:{kind:'object_refs'|'node_addresses';field:string},args:unknown,targets:readonly ActionTargetSnapshot['targets'][number][]){
 if(!object(args))return fail('action_target_arguments_mismatch')
 if(mapping.kind==='node_addresses'){
  if('target'in args||'hostfile'in args||'exclude'in args)return fail('action_target_arguments_mismatch')
  const expected=targets.map(t=>object(t.snapshot)&&typeof t.snapshot.address==='string'&&t.snapshot.address.trim()?t.snapshot.address:fail('action_target_address_required')).join(',')
  if(args[mapping.field]!==expected)return fail('action_target_arguments_mismatch')
  return
 }
 const actual=args[mapping.field]
 if(!Array.isArray(actual)||actual.some(x=>typeof x!=='string')||canonical([...actual].sort())!==canonical(targets.map(t=>t.objectRef).sort()))return fail('action_target_arguments_mismatch')
}
function retryableCheckError(e:unknown,progress:CheckProgress|undefined,aborted:boolean){
 if(aborted||progress?.exitCode!==undefined||progress?.httpStatus)return false
 if(progress?.systemCode&&progress.systemCode!=='ECONNRESET')return false
 const code=diagnostic(e,{}).code
 return code==='transport_closed'||code==='ssh_transport_closed'||/^ssh_transport_failed:(?:ECONNRESET|EPIPE|client-socket|protocol|handshake)$/.test(code)
}

export class Gateway {
 private pools=new Map<string,Pool>()
 private drops=new Map<string,Promise<void>>()
 private checkErrors=new Map<string,string>()
 private owners=new WeakMap<Client,Pool>()
 private catalogs=new WeakMap<Client,Promise<{tainted:Set<string>;version:number}>>()
 private providerIdentities=new Map<string,{revision:number;name:string;version:string}>()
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
 readonly toolDiagnostics=new Map<string,string>()
 private reviewedRiskIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],q:ToolRef,hint:McpRisk):McpRisk{
   // A stale or ambiguous write binding may restrict, never reopen, generic transport.
   const write=d.prepare(`SELECT json_extract(b.definition_json,'$.risk') AS risk FROM action_binding_heads h
     JOIN action_bindings b ON b.binding_id=h.binding_id AND b.version=h.version
     WHERE h.enabled=1 AND json_extract(b.definition_json,'$.effect')='device_write'
     AND json_extract(b.definition_json,'$.connectionId')=? AND json_extract(b.definition_json,'$.connectionRevision')=?
     AND json_extract(b.definition_json,'$.toolName')=? AND json_extract(b.definition_json,'$.toolDigest')=?
     ORDER BY risk LIMIT 1`).get(q.connectionId,q.revision,q.toolName,q.digest)
   if(write)return write.risk==='destructive'?'destructive':'write'
   return this.db.actionAuthority?.semanticForToolIn(d,q)?.effect==='read'?'read':hint
 }
 private row(q:ToolRef){
   const c=this.conn(q.connectionId,q.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('connection_requires_sync')
   const r=this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,q.toolName))??fail('unknown_tool')
   if(r.definition_digest!==q.digest)fail('schema_drift_revoked')
   return r
 }
 private drop(id:string,expected?:Pool,reason='connection_invalidated'){
   const e=this.pools.get(id);if(!e||expected&&e!==expected)return this.drops.get(id)??Promise.resolve()
   this.pools.delete(id);e.stop.abort(new Error(reason))
   const prev=this.drops.get(id)??Promise.resolve()
   const task=prev.catch(()=>{}).then(async()=>{try{await (await e.client).close()}catch{/* An already closed/failed transport has no reusable client. */}})
    .finally(()=>{if(this.drops.get(id)===task)this.drops.delete(id)})
   this.drops.set(id,task)
   return task
 }
 async close(){this.stopped=true;this.observers.clear();await Promise.all([...[...this.pools.keys()].map(id=>this.drop(id)),...this.drops.values()])}
 private valuesIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],q:ConnectionRef){
   const c=d.prepare('SELECT * FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision)??fail('revision_conflict')
   const cfg=previewConfig(JSON.parse(String(c.config_json))).config,stored=unseal(this.home,q.connectionId,c.secrets_ciphertext)
   return {cfg,values:resolveSecrets(cfg,stored)}
 }
 actionConnectionIdentityIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],q:ConnectionRef){const resolved=this.valuesIn(d,q);return credentialIdentity(this.home,q.connectionId,q.revision,resolved.cfg,resolved.values)}
 actionProviderRevision(q:ConnectionRef){const identity=this.providerIdentities.get(q.connectionId);if(!identity||identity.revision!==q.revision)return fail('action_provider_identity_unavailable');return String(q.revision)+':'+hash({name:identity.name,version:identity.version})}
 actionConnectionIdentity(q:ConnectionRef){return this.db.readTx(d=>this.actionConnectionIdentityIn(d,q))}
 private values(q:ConnectionRef){return this.db.readTx(d=>this.valuesIn(d,q))}
 private client(q:ConnectionRef,signal:AbortSignal){
   this.usable();const c=this.conn(q.connectionId,q.revision);if(c.enabled!==1)fail('connection_disabled')
   const {cfg,values}=this.values(q)
   let pool=this.pools.get(q.connectionId)
   if(pool&&(pool.revision!==q.revision||canonical(pool.values)!==canonical(values))){void this.drop(q.connectionId);pool=undefined}
   if(!pool){
     const stop=new AbortController()
     // Pool establishment belongs to the pool, not to whichever caller first acquired it.
     const progress:CheckProgress={stage:'检查配置'}
     const p=openClient(cfg,values,AbortSignal.any([AbortSignal.timeout(12000),stop.signal]),()=>{
       const entry=this.pools.get(q.connectionId)
       if(entry?.stop!==stop)return
       // A notification is not schema evidence. Invalidate in-flight snapshots;
       // calls always read a full fresh directory before crossing the tool boundary.
       entry.catalogVersion++
       if(!entry.refreshing){
         entry.refreshing=true
         void entry.client.then(client=>this.checkedCatalog(q,client,entry.stop.signal,entry.values))
           .catch(()=>{/* A failed refresh is not proof of drift. Each invocation verifies again. */})
           .finally(()=>{entry.refreshing=false})
       }
     },progress)
     const entry:Pool={progress,revision:q.revision,stop,values,client:p,catalogVersion:0,refreshing:false}
     pool=entry;this.pools.set(q.connectionId,entry)
     void p.then(client=>{
       const info=client.getServerVersion();if(info){entry.identity={name:info.name,version:info.version};this.providerIdentities.set(q.connectionId,{revision:q.revision,...entry.identity})}
       this.owners.set(client,entry)
       const prior=client.onclose
       client.onclose=()=>{
         try{prior?.()}finally{
           if(this.pools.get(q.connectionId)===entry){
             this.pools.delete(q.connectionId);stop.abort(new Error('transport_closed'))
           }
         }
       }
     },()=>{if(this.pools.get(q.connectionId)===entry)this.pools.delete(q.connectionId)})

   }
   return {pool,client:pool.client,values:pool.values,signal:AbortSignal.any([signal,pool.stop.signal])}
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
     if(old){
       if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(id,revision-1))return fail('revision_conflict')
       guardNativeRevision(d,id,revision-1)
     }
     const label=saveConnectionIdentity(d,id,input.name)
     if(!old)d.prepare('INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,secrets_ciphertext,env_allowlist_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,label.name,label.displayName,label.slug,config.transport,canonical(config),blob,JSON.stringify(env),now,now)
     else{
       const ch=d.prepare("UPDATE mcp_connections SET name=?,display_name=?,public_slug=?,transport=?,config_json=?,secrets_ciphertext=?,env_allowlist_json=?,enabled=1,handshake_state='pending',last_handshake_at=NULL,expose_to_normal_session=0,revision=?,updated_at=? WHERE id=? AND revision=?").run(label.name,label.displayName,label.slug,config.transport,canonical(config),blob,JSON.stringify(env),revision,now,id,Number(old.revision))
       if(!ch.changes)fail('revision_conflict')
       d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=?').run(id)
     }
   })
   this.checkErrors.delete(id);void this.drop(id);this.changed();return {connectionId:id,revision}
 }
 setEnabled(q:ConnectionRef&{enabled:boolean}){
   this.usable()
   const row=this.conn(q.connectionId,q.revision)
   const want=q.enabled?1:0
   if(Number(row.enabled)===want)return {connectionId:q.connectionId,revision:q.revision,enabled:q.enabled}
   const nextRevision=q.revision+1,now=Date.now()
   this.db.writeTx(d=>{
     if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision))return fail('revision_conflict')
     guardNativeRevision(d,q.connectionId,q.revision)
     const ch=d.prepare(`UPDATE mcp_connections SET enabled=?,handshake_state=CASE WHEN ?=1 THEN 'pending' ELSE 'disabled' END,
       expose_to_normal_session=CASE WHEN ?=1 THEN expose_to_normal_session ELSE 0 END,revision=?,updated_at=? WHERE id=? AND revision=?`)
       .run(want,want,want,nextRevision,now,q.connectionId,q.revision)
     if(!ch.changes)fail('revision_conflict')
   })
   this.checkErrors.delete(q.connectionId);void this.drop(q.connectionId);this.changed()
   return {connectionId:q.connectionId,revision:nextRevision,enabled:q.enabled}
 }
 remove(q:ConnectionRef){
   this.usable()
   this.conn(q.connectionId,q.revision)
   this.db.writeTx(d=>{
     if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision))return fail('revision_conflict')
     guardConnectionDelete(d,q.connectionId)
     const now=Date.now()
     d.prepare('UPDATE discovery_plans SET enabled=0,connection_id=NULL,revision=revision+1,updated_at=? WHERE connection_id=?').run(now,q.connectionId)
     d.prepare('DELETE FROM mcp_business_plan_drafts WHERE connection_id=?').run(q.connectionId)
     const ch=d.prepare('DELETE FROM mcp_connections WHERE id=? AND revision=?').run(q.connectionId,q.revision)
     if(!ch.changes)fail('revision_conflict')
   })
   this.checkErrors.delete(q.connectionId)
   this.providerIdentities.delete(q.connectionId)
   void this.drop(q.connectionId)
   this.changed()
   return {connectionId:q.connectionId,deleted:true as const}
 }
 list(){
   return this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections ORDER BY coalesce(display_name,name),id').all().map(c=>{
     const slots=Object.keys(unseal(this.home,String(c.id),c.secrets_ciphertext))
     const lastCheckError=this.checkErrors.get(String(c.id))
     return {...(lastCheckError?{lastCheckError}:{}),connectionId:String(c.id),name:String(c.display_name??c.name),revision:Number(c.revision),config:JSON.parse(String(c.config_json)) as ConnectionConfig,enabled:c.enabled===1,exposeToNormalSession:c.expose_to_normal_session===1,handshakeState:String(c.handshake_state),
       hasPassword:slots.some(k=>k.endsWith('Password')),hasPrivateKey:slots.some(k=>k.endsWith('PrivateKey')),hasPassphrase:slots.some(k=>k.endsWith('Passphrase')),hasBearer:slots.includes('bearer'),
       tools:d.prepare("SELECT t.*,p.display_summary,p.display_group FROM mcp_connection_tools t LEFT JOIN mcp_tool_display p USING(connection_id,tool_name,definition_digest) WHERE connection_id=? AND schema_error IS NOT 'tool_removed' ORDER BY tool_name").all(c.id!).map(r=>{let semantic:ReturnType<ActionAuthority['semanticForToolIn']>;try{semantic=this.db.actionAuthority?.semanticForToolIn(d,{connectionId:String(c.id),revision:Number(c.revision),toolName:String(r.tool_name),digest:String(r.definition_digest)})}catch{/* Unreviewed legacy definitions remain visible for owner review only. */}return {...(r.display_summary?{display:{digest:String(r.definition_digest),summary:String(r.display_summary),group:String(r.display_group)}}:{}),semanticEffect:semantic?.effect??null,semanticBinding:semantic?.bindingRef??null,toolName:String(r.tool_name),digest:String(r.definition_digest),description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json)),readOnlyHint:r.read_only_hint===null?null:r.read_only_hint===1,destructiveHint:r.destructive_hint===null?null:r.destructive_hint===1,schemaError:r.schema_error,authorized:r.authorized===1,mode:r.authorized_mode,ordinary:r.expose_to_normal_session===1}})}
   }))
 }
 /** An owner reviews the whole tool contract; no caller supplies Schemas or verified capabilities. */
 reviewToolSemantics(q:SemanticReview){
  this.usable();const row=this.row(q),authority=this.db.actionAuthority??fail('action_authority_unavailable')
  if(row.schema_error||!q.action||q.action.length>120||!['read','device_write'].includes(q.effect))fail('invalid_mcp_semantic_review')
  const inputSchema=JSON.parse(String(row.input_schema_json))
  const fieldProp=object(inputSchema)&&object(inputSchema.properties)&&q.targetField?inputSchema.properties[q.targetField]:undefined
  const targetMapping=q.effect==='read'?{kind:'none'}:{kind:object(fieldProp)&&fieldProp.type==='string'?'node_addresses':'object_refs',field:q.targetField??''}
  const capabilities=Object.fromEntries(['start','lookup','status','evidence','cancel','verify','compensate'].map(k=>[k,{supported:k==='start',verified:false,evidenceRefs:[]}])) as unknown as ActionBindingDefinition['capabilities']
  const definition:ActionBindingDefinition={credentialIdentity:this.actionConnectionIdentity(q),action:q.action,effect:q.effect,transportKind:'manual_sync_mcp',providerId:'mcp:'+q.connectionId,providerRevision:this.actionProviderRevision(q),connectionId:q.connectionId,connectionRevision:q.revision,
   toolName:q.toolName,toolDigest:q.digest,inputSchema,outputSchema:row.output_schema_json===null?null:JSON.parse(String(row.output_schema_json)),
   argsTemplate:{kind:'identity'},targetMapping,effectMapping:{kind:'manual_sync'},
   risk:q.effect==='read'?'read':this.providerIdentities.get(q.connectionId)?.name==='clusmcp'&&row.destructive_hint===1?'destructive':q.risk??'write',verification:'manual',capabilities,idempotency:'single_send',maxTargets:16,timeoutMs:12000}
  const result=authority.reviewBinding({sessionId:q.sessionId,...q.bindingId===undefined?{}:{bindingId:q.bindingId},expectedRevision:q.expectedRevision,expectedBindingRevision:q.expectedBindingRevision,requestKey:q.requestKey,definition})
  this.changed();return result
 }
 /** Builds the reviewed native binding from the live lazy catalogue. No
  * client-provided child Schema, raw key, proxy method or verification flag. */
 async previewBenchmarkAction(q:ConnectionRef&{action:string},signal?:AbortSignal){return this.previewNativeTaskAction(q,'bench_run','cluskit2_benchmark',signal)}
 async previewServingAction(q:ConnectionRef&{action:string;toolName:'clusops_online'|'clusops_offline'},signal?:AbortSignal){
  if(!['clusops_online','clusops_offline'].includes(q.toolName))return fail('serving_tool_unavailable')
  return this.previewNativeTaskAction(q,q.toolName,'cluskit2_serving',signal)
 }
 private async previewNativeTaskAction(q:ConnectionRef&{action:string},toolName:'bench_run'|'clusops_online'|'clusops_offline',kind:'cluskit2_benchmark'|'cluskit2_serving',signal?:AbortSignal){
  const directory=this.list().find(c=>c.connectionId===q.connectionId)
  if(!directory||directory.revision!==q.revision)return fail('revision_conflict')
  const schema=directory.tools.find(t=>t.toolName==='clus_tool_schema'),lookup=directory.tools.find(t=>t.toolName==='task_status')
  const direct=directory.tools.find(t=>t.toolName===toolName),wrapper=directory.tools.find(t=>t.toolName==='clus_call_action')
  if(!lookup||lookup.schemaError||lookup.readOnlyHint!==true||lookup.destructiveHint===true||(!direct&&(!schema||!wrapper)))return fail('action_native_metadata_unavailable')
  const inspected=direct?await this.inspectDirect(q,toolName,direct.digest,signal):await this.inspectActionMetadata({...q,schemaToolDigest:schema!.digest,names:[toolName]},signal),child=inspected.tools[0]!
  if(inspected.serverName!=='clusmcp'||!object(child.annotations)||child.annotations.destructiveHint!==true||!object(child.inputSchema))return fail('action_native_child_unverified')
  const route=child.recommended_proxy==='clus_call_action'?'clusmcp_proxy':child.recommended_proxy==='direct'?'direct':fail('action_native_route_unavailable'),childDigest=hash(child)
  const rows=this.db.readTx(d=>({status:d.prepare("SELECT input_schema_json FROM mcp_connection_tools WHERE connection_id=? AND tool_name='task_status' AND definition_digest=?").get(q.connectionId,lookup.digest)}))
  if(!rows.status)return fail('action_native_lookup_unavailable')
  const cancel=kind==='cluskit2_benchmark'?directory.tools.find(t=>t.toolName==='task_cancel'&&!t.schemaError&&t.destructiveHint===true&&compile(t.inputSchema)({task_id:'original-job',all:false,no_launch:false})):undefined
  const evidence=directory.tools.find(t=>t.toolName==='task_stream'&&!t.schemaError&&t.readOnlyHint===true&&t.destructiveHint!==true&&compile(t.inputSchema)({task_id:'original-job',from_seq:1,limit:200,wait_ms:0,event_filter:'result|summary'}))
  const original=kind==='cluskit2_benchmark'?directory.tools.find(t=>t.toolName==='task_artifacts'&&!t.schemaError&&t.readOnlyHint===true&&t.destructiveHint!==true&&compile(t.inputSchema)({task_id:'original-job',kind:'benchmark_original',result_id:'0123456789abcdef0123456789abcdef:1',idempotency_key:'original-key'})):undefined
  if(direct&&kind==='cluskit2_benchmark'&&(!cancel||!evidence||!original))return fail('action_native_lookup_unavailable')
  const base={metadataServerVersion:inspected.serverVersion,schemaToolDigest:direct?hash({method:'tools/list'}):schema!.digest,childSchemaDigest:childDigest,lookupToolName:'task_status',lookupToolDigest:lookup.digest,lookupInputSchema:JSON.parse(String(rows.status.input_schema_json)),
   ...cancel?{cancelToolName:'task_cancel',cancelToolDigest:cancel.digest,cancelInputSchema:cancel.inputSchema}:{},
   ...original?{originalToolDigest:original.digest,originalInputSchema:original.inputSchema}:{},
   ...evidence?{evidenceToolName:'task_stream',evidenceToolDigest:evidence.digest,evidenceInputSchema:evidence.inputSchema}:{}}
  if(!direct&&route!=='clusmcp_proxy')return fail('action_native_route_unavailable')
  const nativeRoute:NonNullable<ActionBindingDefinition['nativeRoute']>=route==='clusmcp_proxy'?{
   kind:'clusmcp_proxy',...base,wrapperToolName:'clus_call_action',wrapperDigest:wrapper?.digest??fail('action_native_wrapper_unavailable'),wrapperInputSchema:wrapper!.inputSchema,
   childToolName:toolName,childInputSchema:child.inputSchema as ActionBindingDefinition['inputSchema'],childSchemaDigest:childDigest}:{kind:'direct',...base}
  const supported=(start:boolean)=>({supported:start,verified:false,evidenceRefs:[]})
  const definition:ActionBindingDefinition={action:q.action,effect:'device_write',transportKind:kind,providerId:'mcp:'+q.connectionId,providerRevision:String(q.revision),
   credentialIdentity:inspected.credentialIdentity,connectionId:q.connectionId,connectionRevision:q.revision,toolName:toolName,toolDigest:route==='clusmcp_proxy'?childDigest:direct?.digest??fail('action_native_route_unavailable'),
   inputSchema:child.inputSchema as ActionBindingDefinition['inputSchema'],outputSchema:null,argsTemplate:{kind:'identity'},targetMapping:{kind:kind+'_v1'},effectMapping:{kind:kind+'_v1'},
   risk:'destructive',verification:'manual',capabilities:{start:supported(true),lookup:supported(true),status:supported(true),evidence:supported(false),cancel:supported(!!cancel),verify:supported(false),compensate:supported(false)},
   idempotency:'original_key',maxTargets:kind==='cluskit2_serving'?1:16,timeoutMs:12000,nativeRoute}
  return {definition,previewDigest:hash(definition)}
 }
 async reviewBenchmarkAction(q:ConnectionRef&{sessionId:string;expectedBindingRevision:number;requestKey:string;bindingId?:string;expectedRevision:number;action:string},signal?:AbortSignal){
  const authority=this.db.actionAuthority??fail('action_authority_unavailable'),preview=await this.previewBenchmarkAction(q,signal)
  const result=authority.reviewBinding({sessionId:q.sessionId,expectedBindingRevision:q.expectedBindingRevision,requestKey:q.requestKey,expectedRevision:q.expectedRevision,...q.bindingId===undefined?{}:{bindingId:q.bindingId},definition:preview.definition})
  this.changed();return result
 }
 private async openCheck(q:ConnectionRef,sync:boolean){
   const signal=AbortSignal.timeout(15000)
   for(let attempt=0;;attempt++){
     let attempted:Pool|undefined,listing=false
     try{
       const pendingDrop=this.drops.get(q.connectionId)
       if(pendingDrop)await bounded(pendingDrop,signal)
       const wire=this.client(q,signal);attempted=wire.pool;const client=await bounded(wire.client,wire.signal);live(wire.signal)
       listing=sync
       if(sync)await this.checkedCatalog(q,client,wire.signal,wire.values)
       else this.db.writeTx(d=>d.prepare("UPDATE mcp_connections SET last_handshake_at=?,handshake_state=CASE WHEN handshake_state='drifted' THEN 'drifted' ELSE 'healthy' END WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision))
       this.checkErrors.delete(q.connectionId)
       return {connectionId:q.connectionId,revision:q.revision,tools:sync?this.list().find(i=>i.connectionId===q.connectionId)!.tools:undefined}
     }catch(e){
       if(attempt===0&&retryableCheckError(e,attempted?.progress,signal.aborted)){
         const current=this.conn(q.connectionId),active=this.pools.get(q.connectionId)
         if(current.revision===q.revision&&(!active||active===attempted)){
           if(attempted)await bounded(this.drop(q.connectionId,attempted),signal).catch(()=>{})
           await bounded(new Promise<void>(r=>setTimeout(r,150)),signal).catch(()=>{})
           if(!signal.aborted)continue
         }
       }
       const reason=checkFailure(e,attempted?.progress??{stage:'检查配置和凭据'},listing,signal.aborted)
       const current=this.conn(q.connectionId)
       const active=this.pools.get(q.connectionId)
       if(current.revision===q.revision&&(!active||active===attempted)){
         if(attempted)void this.drop(q.connectionId,attempted)
         this.checkErrors.set(q.connectionId,reason)
         // A failed probe cannot invalidate a previously verified catalog or its grants.
         this.db.writeTx(d=>d.prepare("UPDATE mcp_connections SET handshake_state='error' WHERE id=? AND revision=? AND handshake_state='pending'").run(q.connectionId,q.revision));this.changed()
       }
       throw new Error(reason)
     }
   }
 }
 handshake(q:ConnectionRef){return this.openCheck(q,false)}
 syncTools(q:ConnectionRef){return this.openCheck(q,true)}
 /** Presentation only: the model receives neither schemas nor authority fields. */
 async organizeDisplay(q:ConnectionRef,known:(name:string)=>boolean,generate:(input:string,signal:AbortSignal)=>Promise<string>){
  const signal=AbortSignal.timeout(12000)
  try{
   this.usable()
   const connection=this.list().find(c=>c.connectionId===q.connectionId&&c.revision===q.revision&&c.enabled)
   if(!connection)return 0
   const {values}=this.values(q)
   const safe=(s:string)=>scrub(s,values)===s&&!/(?:password|passwd|secret|token|bearer|authorization|api[ _-]?key|private[ _-]?key|密钥|密码|口令|凭据|[a-z][a-z0-9+.-]*:\/\/|[a-z0-9+/_=-]{28,}|\p{Cf})/iu.test(s)
   const pending=connection.tools.filter(t=>!t.display&&!t.schemaError&&t.digest&&!known(t.toolName)&&safe(t.toolName)&&safe(t.description)).slice(0,16)
   if(!pending.length)return 0
   const input=JSON.stringify(pending.map((t,id)=>({id,name:t.toolName,description:t.description.slice(0,240)})))
   if(scrub(input,values)!==input)return 0
   const raw=await bounded(generate(input,signal),signal)
   if(raw.length>8192)return 0
   const result:unknown=JSON.parse(raw)
   if(!Array.isArray(result)||result.length>pending.length)return 0
   this.usable();live(signal);this.conn(q.connectionId,q.revision)
   return this.db.writeTx(d=>{
    const insert=d.prepare(`INSERT OR IGNORE INTO mcp_tool_display(connection_id,tool_name,definition_digest,display_summary,display_group,updated_at)
     SELECT connection_id,tool_name,definition_digest,?,?,? FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL`)
    let count=0
    for(const row of result){
     if(!object(row)||Object.keys(row).length!==3||typeof row.id!=='number'||!Number.isInteger(row.id))continue
     const t=pending[row.id],{summary,group}=row
     if(!t||typeof summary!=='string'||typeof group!=='string'||summary.length>100||group.length>24)continue
     if(![summary,group].every(s=>safe(s)&&/\p{Script=Han}/u.test(s)&&!/[\p{C}<>]/u.test(s)))continue
     count+=Number(insert.run(summary.trim(),group.trim(),Date.now(),q.connectionId,t.toolName,t.digest).changes)
    }
    return count
   })
  }catch{return 0} // Optional model failure must not affect catalog sync.
 }
 private async checkedCatalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>,tool?:string){
   const owner=this.owners.get(client)??fail('transport_closed')
   if(owner!==this.pools.get(q.connectionId))fail('transport_closed')
   let inspecting=this.catalogs.get(client)
   if(!inspecting){
     // A caller may cancel its wait, but it must not cancel other callers' catalog inspection.
     const timeout=AbortSignal.any([owner.stop.signal,AbortSignal.timeout(12000)])
     inspecting=this.catalog(q,client,timeout,values,owner);this.catalogs.set(client,inspecting)
     const ended=()=>{if(this.catalogs.get(client)===inspecting)this.catalogs.delete(client)}
     void inspecting.then(ended,ended)
   }
   const {tainted,version}=await bounded(inspecting,signal)
   if(tool===undefined?tainted.size:tainted.has(tool))fail('secret_in_tool_catalog')
   if(version!==owner.catalogVersion)fail('catalog_changed_during_inspection')
   return version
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
 private async catalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>,owner:Pool){
   const version=owner.catalogVersion
   const {all,names}=await this.readWireCatalog(client,signal)
   if(owner.catalogVersion!==version)fail('catalog_changed_during_inspection')
   const rows=all.map(t=>{
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     const tainted=canonical(scrub(def,values))!==canonical(def)
     // Never save a definition (or even a new name) containing a live credential.
     if(tainted)return {raw:t,digest:null,schemaError:'secret_in_tool_catalog'}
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
       const prior=d.prepare('SELECT definition_digest,authorized_digest,authorized_at_revision,authorized_mode,read_only_hint,destructive_hint FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,t.name)
       if(digest===null){
         if(prior&&prior.definition_digest!==''){
           drift=true
           d.prepare("UPDATE mcp_connection_tools SET definition_digest='',schema_error='secret_in_tool_catalog',"+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
         }
         continue
       }
       if(prior?.definition_digest===digest&&prior?.authorized_digest===digest&&prior?.authorized_at_revision===q.revision){
         if(prior.authorized_mode==='read_only'&&this.reviewedRiskIn(d,{...q,toolName:t.name,digest},rowRisk(t.name,prior))!=='read'){
           d.prepare("UPDATE mcp_connection_tools SET authorized_mode='confirmed', expose_to_normal_session=0, authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=?").run(q.connectionId,t.name)
         }
         continue
       }
       if(prior?.definition_digest!==digest)drift=true
       // Only a first discovery may use the assistant default. Drift requires a new grant.
       const autoAllow=!prior&&schemaError===null
       const risk=this.reviewedRiskIn(d,{...q,toolName:t.name,digest},rowRisk(t.name,{read_only_hint:flag(t.annotations?.readOnlyHint),destructive_hint:flag(t.annotations?.destructiveHint)}))
       const defaultMode=autoAllow?(risk==='read'?'read_only':'confirmed'):null
       if(prior&&prior.definition_digest!==digest)d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
       d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,output_schema_json,read_only_hint,destructive_hint,definition_digest,schema_error,authorized,authorized_mode,authorized_at_revision,authorized_digest,expose_to_normal_session) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)
       ON CONFLICT(connection_id,tool_name) DO UPDATE SET description=excluded.description,input_schema_json=excluded.input_schema_json,output_schema_json=excluded.output_schema_json,read_only_hint=excluded.read_only_hint,destructive_hint=excluded.destructive_hint,definition_digest=excluded.definition_digest,schema_error=excluded.schema_error,authorized=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized ELSE excluded.authorized END,authorized_mode=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_mode ELSE excluded.authorized_mode END,authorized_at_revision=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_at_revision ELSE excluded.authorized_at_revision END,authorized_digest=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_digest ELSE excluded.authorized_digest END,expose_to_normal_session=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.expose_to_normal_session ELSE 0 END`)
        .run(q.connectionId,t.name,t.description??'',canonical(t.inputSchema),t.outputSchema?canonical(t.outputSchema):null,flag(t.annotations?.readOnlyHint),flag(t.annotations?.destructiveHint),digest,schemaError,autoAllow?1:0,defaultMode,autoAllow?q.revision:null,autoAllow?digest:null)
       ensureToolComponent(d,q.connectionId,t.name)
     }
     d.prepare("UPDATE mcp_connections SET handshake_state='healthy',last_handshake_at=? WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision)
     return drift
   })
   if(changed)this.changed()
   return {tainted:new Set(rows.filter(r=>r.digest===null).map(r=>r.raw.name)),version}
 }
 /** Plan bindings are independent of normal chat grants. Review freezes the
  * connection revision, exact schema digest and deterministic arguments.
  * Validating a plan never connects to the server or dispatches a call. */
 planCatalog(input:McpPlan,purpose:PlanPurpose,revision?:number){
   this.usable()
   const plan=mcpPlan(input),connection=this.conn(plan.connectionId,revision)
   const ref={connectionId:plan.connectionId,revision:Number(connection.revision),toolName:plan.toolName,digest:plan.toolDigest}
   const row=this.row(ref)
   if(row.schema_error)fail('mcp_plan_tool_unavailable')
   const risk=purpose==='benchmark'?rowRisk(plan.toolName,row):'read'
   if(purpose!=='benchmark')this.readSemantic(ref)
   if((purpose!=='benchmark'&&risk!=='read')||(purpose==='benchmark'&&risk==='destructive'))fail('mcp_plan_tool_risk')
   let status,statusOutputSchema:Record<string,unknown>|undefined
   if(plan.statusTool){
     const tool=plan.statusTool
     status={...ref,toolName:tool.toolName,digest:tool.toolDigest}
     const r=this.row(status)
     if(r.schema_error)fail('mcp_plan_status_unavailable')
     if(purpose!=='benchmark')this.readSemantic(status)
     if(r.output_schema_json)statusOutputSchema=JSON.parse(String(r.output_schema_json)) as Record<string,unknown>
   }
   return {plan,ref,status,statusOutputSchema,risk,inputSchema:JSON.parse(String(row.input_schema_json)) as Record<string,unknown>,name:String(connection.display_name??connection.name)}
 }
 checkPlanPreview(q:ConnectionRef,text:string){
   if(scrub(text,this.values(q).values)!==text)fail('mcp_confirmation_arguments_unsafe')
 }
 /** Private deterministic-domain transport. A caller may only read through
  * this entry point. Side-effecting providers require their Operation engine
  * and separate immutable admission before dispatch. Metadata is never a grant. */
 async readPlannedTool(input:McpPlan,purpose:Exclude<PlanPurpose,'benchmark'>,revision:number,bindings:Readonly<Record<string,PlanJson|undefined>>,
                         claim:()=>void,external?:AbortSignal,lookup=false){
   const selected=this.planCatalog(input,purpose,revision)
   const tool=lookup?selected.plan.statusTool:selected.plan
   if(!tool)throw Error('mcp_plan_status_unavailable')
   return this.plannedTool(input,purpose,revision,renderPlanArgs(tool.argsTemplate,bindings),claim,external,lookup?'status':'run')
 }
 /** Administrative metadata inspection never enables a domain or starts work. */
 private async inspectDirect(q:ConnectionRef,name:string,digest:string,external?:AbortSignal){
  const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
  await this.checkedCatalog(q,client,wire.signal,wire.values,name)
  const info=client.getServerVersion(),row=this.row({...q,toolName:name,digest})
  if(info?.name!=='clusmcp'||row.destructive_hint!==1||row.read_only_hint===1||row.schema_error)return fail('action_native_child_unverified')
  const child:Record<string,unknown>={name,digest,inputSchema:JSON.parse(String(row.input_schema_json)),annotations:{destructiveHint:true},recommended_proxy:'direct'}
  return {serverName:info.name,serverVersion:info.version,tools:[child],credentialIdentity:this.actionConnectionIdentity(q)}
 }
 async inspectActionMetadata(q:ConnectionRef&{schemaToolDigest:string;names:string[]},external?:AbortSignal){
  if(!Array.isArray(q.names)||!q.names.length||q.names.length>10||q.names.some(n=>typeof n!=='string'||!n||n.length>128))return fail('invalid_action_metadata_request')
  const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
  const version=await this.checkedCatalog(q,client,wire.signal,wire.values,'clus_tool_schema'),row=this.row({...q,toolName:'clus_tool_schema',digest:q.schemaToolDigest}),args={names:q.names}
  if(client.getServerVersion()?.name!=='clusmcp'||row.read_only_hint!==1||row.destructive_hint===1)return fail('action_native_metadata_unavailable')
  if(!compile(JSON.parse(String(row.input_schema_json)))(args)||wire.pool.catalogVersion!==version)return fail('action_metadata_schema_changed')
  const result=await bounded(client.request({method:'tools/call',params:{name:'clus_tool_schema',arguments:args}},{signal:wire.signal,timeout:12000}),wire.signal)
  if(result.isError===true)return fail('action_metadata_unavailable')
  const data=this.metadataBody(result),info=client.getServerVersion(),meta=object(result._meta)?result._meta['io.modelcontextprotocol/serverInfo']:undefined
  if(!info||!object(meta)||meta.name!==info.name||meta.version!==info.version||!object(data)||!Array.isArray(data.tools)||data.tools.length!==q.names.length)return fail('action_metadata_unavailable')
  return {serverName:info.name,serverVersion:info.version,tools:data.tools.map(t=>{if(!object(t)||typeof t.name!=='string'||!q.names.includes(t.name)||canonical(scrub(t,wire.values))!==canonical(t))return fail('action_metadata_unavailable');return JSON.parse(canonical(t)) as Record<string,unknown>}),credentialIdentity:this.actionConnectionIdentity(q)}
 }
 private metadataBody(result:unknown):unknown{
  if(!object(result))return fail('MCP_INVALID_RESULT')
  if(object(result.structuredContent))return result.structuredContent
  if(Array.isArray(result.content)&&result.content.length===1&&object(result.content[0])&&result.content[0].type==='text'&&typeof result.content[0].text==='string'){
   try{return JSON.parse(result.content[0].text)}catch{return fail('MCP_INVALID_RESULT')}
  }
  return fail('MCP_INVALID_RESULT')
 }
 /** The native outer adapter owns domain mapping and receipt interpretation. */
 async prepareBenchmarkAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal){return this.prepareNativeTaskAction(frozen,authority,'cluskit2_benchmark',signal)}
 async prepareServingAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal){return this.prepareNativeTaskAction(frozen,authority,'cluskit2_serving',signal)}
 private async prepareNativeTaskAction(frozen:FrozenAction,authority:ActionAuthority,kind:'cluskit2_benchmark'|'cluskit2_serving',external?:AbortSignal):Promise<PreparedBenchmarkMcpAction>{
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  const b=frozen.binding,route=frozen.route??b.nativeRoute
  if(b.transportKind!==kind||!b.connectionId||!b.connectionRevision||!route||!frozen.wireArgsHash||frozen.wireArgs===undefined||
     hash(frozen.args)!==frozen.argsHash||hash(frozen.wireArgs)!==frozen.wireArgsHash||frozen.businessArgsHash!==frozen.argsHash)return fail('action_binding_mismatch')
  const q={connectionId:b.connectionId!,revision:b.connectionRevision!,toolName:route.kind==='clusmcp_proxy'?route.wrapperToolName:b.toolName,digest:route.kind==='clusmcp_proxy'?route.wrapperDigest:b.toolDigest}
  const args=structuredClone(frozen.wireArgs),schema=route.kind==='clusmcp_proxy'?route.wrapperInputSchema:b.inputSchema
  if(route.kind==='clusmcp_proxy'&&(route.wrapperToolName!=='clus_call_action'||route.childToolName!==b.toolName||canonical(args)!==canonical({tool:route.childToolName,arguments:frozen.args})))return fail('action_proxy_route_mismatch')
  const checkDefinitionIn=(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0])=>{
   if(!d.prepare("SELECT 1 FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(q.connectionId,q.revision))return fail('connection_requires_sync')
   const t=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,q.toolName,q.digest)??fail('schema_drift_revoked')
   if(canonical(schema)!==canonical(JSON.parse(String(t.input_schema_json)))||!object(args)||!compile(schema)(args)||b.credentialIdentity!==this.actionConnectionIdentityIn(d,q))return fail('action_binding_schema_changed')
   return t
  }
  this.db.readTx(checkDefinitionIn)
  const deadline=AbortSignal.timeout(b.timeoutMs),signal=external?AbortSignal.any([external,deadline]):deadline
  const metadata=route.kind==='direct'?await this.inspectDirect(q,b.toolName,b.toolDigest,signal):await this.inspectActionMetadata({...q,schemaToolDigest:route.schemaToolDigest,names:[b.toolName]},signal)
  const child=metadata.tools[0]!
  if(metadata.serverVersion!==route.metadataServerVersion||hash(child)!==route.childSchemaDigest||canonical(child.inputSchema)!==canonical(b.inputSchema)||
     route.kind==='clusmcp_proxy'&&(child.recommended_proxy!=='clus_call_action'||canonical(child.inputSchema)!==canonical(route.childInputSchema)))return fail('action_child_schema_changed')
  const wire=this.client(q,signal),client=await bounded(wire.client,wire.signal),version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName),secretPin=canonical(wire.values)
  if(canonical(scrub(args,wire.values))!==canonical(args))return fail('invalid_mcp_plan_arguments')
  const validateIn:ActionPreparedValidator=(d,actual)=>{
   if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
   if(this.stopped||d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return fail('quarantine_active')
   live(wire.signal);checkDefinitionIn(d)
   if(actual.operationId!==frozen.operationId||actual.bindingDigest!==frozen.bindingDigest||actual.argsHash!==frozen.argsHash||hash(actual.args)!==frozen.argsHash||actual.wireArgsHash!==frozen.wireArgsHash||hash(actual.wireArgs)!==frozen.wireArgsHash||actual.targetSnapshotHash!==frozen.targetSnapshotHash||
      wire.pool.catalogVersion!==version||this.pools.get(q.connectionId)!==wire.pool||canonical(this.valuesIn(d,q).values)!==secretPin||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_prepared_binding_changed')
  }
  return {validateIn,start:permit=>{
   this.db.readTx(d=>validateIn(d,frozen))
   authority.consumeStartPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.bindingDigest})
   const sent=client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:b.timeoutMs})
   return bounded(sent,wire.signal).then(result=>{
    const t=this.db.readTx(checkDefinitionIn)
    if(t.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(t.output_schema_json)))(result.structuredContent)))return fail('MCP_INVALID_RESULT')
    const data=this.metadataBody(result)
    if(!object(data))return fail('MCP_INVALID_RESULT')
    return {data:JSON.parse(canonical(scrub(data,wire.values))),isError:result.isError===true}
   })
  }}
 }
 async lookupBenchmarkAction(original:ActionOriginalKey,signal?:AbortSignal){return this.lookupNativeTaskAction(original,'cluskit2_benchmark',signal)}
 async lookupServingAction(original:ActionOriginalKey,signal?:AbortSignal){return this.lookupNativeTaskAction(original,'cluskit2_serving',signal)}
 private async lookupNativeTaskAction(original:ActionOriginalKey,kind:'cluskit2_benchmark'|'cluskit2_serving',external?:AbortSignal):Promise<{data:Record<string,unknown>;isError?:boolean}>{
  if(this.stopped)return fail('gateway_closed')
  const b=original.frozen.binding,route=original.frozen.route??b.nativeRoute
  if(!b.connectionId||!b.connectionRevision||!route||route.lookupToolName!=='task_status'||(kind==='cluskit2_benchmark'?b.toolName!=='bench_run':!['clusops_online','clusops_offline'].includes(b.toolName))||b.transportKind!==kind)return fail('action_original_lookup_unavailable')
  const q={connectionId:b.connectionId!,revision:b.connectionRevision!},resolved=this.values(q)
  if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),client=await openClient(resolved.cfg,resolved.values,signal,()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),lookup=all.find(t=>t.name===route.lookupToolName)??fail('action_original_lookup_unavailable')
   const definition={name:lookup.name,description:lookup.description??'',input:lookup.inputSchema,output:lookup.outputSchema??null,annotations:lookup.annotations??null}
   if(hash(definition)!==route.lookupToolDigest||canonical(lookup.inputSchema)!==canonical(route.lookupInputSchema)||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_lookup_changed')
   const args={idempotency_key:original.requestKey,tool:b.toolName,include_results:true}
   if(!compile(route.lookupInputSchema)(args))return fail('MCP_INVALID_ARGUMENTS')
   signal.throwIfAborted();if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
   const result=await bounded(client.request({method:'tools/call',params:{name:route.lookupToolName,arguments:args}},{signal,timeout:12000}),signal)
   const data=this.metadataBody(result)
   if(!object(data))return fail('MCP_INVALID_RESULT')
   return {data:JSON.parse(canonical(scrub(data,resolved.values))),isError:result.isError===true}
  }finally{await client.close()}
 }
 /** Reviewed read-only serving observation. The final synchronous fence runs
  * after transport/catalog preparation, adjacent to the raw request primitive. */
 servingReadCatalogIn(d:Parameters<ActionPreparedValidator>[0],input:McpPlan,revision:number){
  const plan=mcpPlan(input),q={connectionId:plan.connectionId,revision,toolName:plan.toolName,digest:plan.toolDigest}
  if(!d.prepare("SELECT 1 FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(q.connectionId,revision))return fail('serving_probe_unavailable')
  const row=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,q.toolName,q.digest)??fail('serving_probe_unavailable')
  if(row.read_only_hint!==1||row.destructive_hint===1)return fail('serving_probe_unavailable')
  return {credentialIdentity:this.actionConnectionIdentityIn(d,q),semanticKey:this.readSemanticIn(d,q),inputSchema:JSON.parse(String(row.input_schema_json)),outputSchema:row.output_schema_json===null?null:JSON.parse(String(row.output_schema_json))}
 }
 async readServingTool(input:McpPlan,revision:number,bindings:Readonly<Record<string,PlanJson|undefined>>,fence:()=>void,external?:AbortSignal){
  const plan=mcpPlan(input),deadline=AbortSignal.timeout(12000),signal=external?AbortSignal.any([external,deadline]):deadline
  return this.plannedTool(plan,'nhc',revision,renderPlanArgs(plan.argsTemplate,bindings),fence,signal,'run')
 }
 /** Pinned native result pages only. These events do not attest original log
  * bytes or quality; an unavailable original-byte provider stays review_required. */
 async benchmarkEvidenceEvents(original:ActionOriginalKey,external?:AbortSignal):Promise<unknown[]>{
  if(this.stopped)return fail('gateway_closed')
  const b=original.frozen.binding,route=original.frozen.route??b.nativeRoute,job=original.remoteJobId
  if(!job||!b.connectionId||!b.connectionRevision||!route||route.evidenceToolName!=='task_stream'||!route.evidenceToolDigest||!route.evidenceInputSchema)return fail('benchmark_result_page_missing')
  const status=await this.lookupBenchmarkAction(original,external),raw=status.data
  if(status.isError||raw.task_id!==job||raw.state!=='COMPLETE'||raw.idempotency_key!==undefined&&raw.idempotency_key!==original.requestKey||raw.tool!==undefined&&raw.tool!=='bench_run')return fail('benchmark_not_completed')
  if(!Array.isArray(raw.results)||raw.results.length>1000)return fail('benchmark_result_page_missing')
  const events:unknown[]=[...raw.results];let next:unknown=raw.results_next_seq??1;let complete=raw.results_complete===true
  if(Buffer.byteLength(canonical(events))>4*1024*1024)return fail('benchmark_result_page_too_large')
  if(complete)return events
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),pin=b.credentialIdentity
  if(!pin||pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),client=await openClient(resolved.cfg,resolved.values,signal,()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_stream')??fail('benchmark_result_page_missing')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.evidenceToolDigest||canonical(tool.inputSchema)!==canonical(route.evidenceInputSchema)||tool.annotations?.readOnlyHint!==true||tool.annotations.destructiveHint===true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_evidence_changed')
   for(let page=0;!complete&&page<16;page++){
    if(!Number.isSafeInteger(next)||Number(next)<1)return fail('invalid_benchmark_cursor')
    const args={task_id:job,from_seq:next,limit:200,wait_ms:0,event_filter:'result|summary'}
    if(!compile(route.evidenceInputSchema)(args))return fail('MCP_INVALID_ARGUMENTS')
    signal.throwIfAborted();if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    const response=await bounded(client.request({method:'tools/call',params:{name:'task_stream',arguments:args}},{signal,timeout:12000}),signal),data=this.metadataBody(response)
    if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    if(response.isError||!object(data)||data.task_id!==job||data.state!=='COMPLETE'||!Array.isArray(data.events)||data.events.length>200||!Number.isSafeInteger(data.next_seq)||Number(data.next_seq)<Number(next)||events.length+data.events.length>4096||data.next_seq===next&&(data.terminal!==true||data.events.length>0))return fail('incomplete_benchmark_stream')
    events.push(...JSON.parse(canonical(scrub(data.events,resolved.values))) as unknown[])
    if(Buffer.byteLength(canonical(events))>4*1024*1024)return fail('benchmark_result_page_too_large')
    next=data.next_seq;complete=data.terminal===true
   }
   if(!complete)return fail('incomplete_benchmark_stream')
   return events
  }finally{await client.close()}
 }
 /** Read exact originals only through the frozen, reviewed artifact schema. */
 async benchmarkOriginalLogs(original:ActionOriginalKey,selectors:readonly OriginalLogSelector[],external?:AbortSignal){
  const out=new Map<string,Buffer>(),b=original.frozen.binding,route=original.frozen.route??b.nativeRoute,job=original.remoteJobId
  if(!job||!b.connectionId||!b.connectionRevision||!route?.originalToolDigest||!route.originalInputSchema||!selectors.length)return out
  const status=await this.lookupBenchmarkAction(original,external),data=status.data
  if(status.isError||data.task_id!==job||data.state!=='COMPLETE'||data.remote_exit_verified!==true||data.remote_execution_state!=='EXITED')return out
  const business=original.frozen.args,host=object(business)&&business.device==='cpu'&&business.benchmark==='hpl'&&business.mode==='single'&&typeof business.nodes==='string'?business.nodes:''
  if(!isIP(host))return out
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),pin=b.credentialIdentity
  if(!pin||pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),client=await openClient(resolved.cfg,resolved.values,signal,()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_artifacts')
   if(!tool)return fail('action_original_evidence_changed')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.originalToolDigest||canonical(tool.inputSchema)!==canonical(route.originalInputSchema)||tool.annotations?.readOnlyHint!==true||tool.annotations.destructiveHint===true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_evidence_changed')
   const validate=compile(route.originalInputSchema)
   let total=0
   for(const s of selectors.slice(0,64)){
    if(s.generation!==data.remote_exit_generation||!Number.isSafeInteger(s.sequence)||s.sequence<1||s.nodes.length!==1||s.nodes[0]!==host||
      s.benchmark!=='hpl'||s.group!==undefined||s.pair!==undefined||s.deviceIndex!==undefined)continue
    const args={task_id:job,kind:'benchmark_original',result_id:s.generation+':'+s.sequence,idempotency_key:original.requestKey}
    if(!validate(args))return fail('MCP_INVALID_ARGUMENTS')
    signal.throwIfAborted();if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    const reply=await bounded(client.request({method:'tools/call',params:{name:tool.name,arguments:args}},{signal,timeout:12000}),signal),raw=this.metadataBody(reply)
    if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    if(reply.isError||!object(raw)||raw.task_id!==job||raw.kind!==args.kind||raw.result_id!==args.result_id||raw.benchmark!==s.benchmark||raw.item!==s.item||raw.step!==s.step||
      !Array.isArray(raw.nodes)||raw.nodes.length!==1||![host,host+':22','['+host+']:22'].includes(raw.nodes[0])||
      typeof raw.base64!=='string'||raw.base64.length>349528||typeof raw.bytes!=='number'||!Number.isSafeInteger(raw.bytes)||raw.bytes<1||raw.bytes>262144||total+raw.bytes>4194304||
      typeof raw.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(raw.sha256))continue
    const bytes=Buffer.from(raw.base64,'base64')
    if(bytes.length!==raw.bytes||bytes.toString('base64')!==raw.base64||createHash('sha256').update(bytes).digest('hex')!==raw.sha256||
      Object.values(resolved.values).some(value=>value&&bytes.includes(Buffer.from(value))))continue
    out.set(s.id,bytes);total+=bytes.length
   }
   return out
  }finally{await client.close()}
 }
 /** A separate human cancellation right can only name the original job. It
  * never changes Start identity and its ACK is not an exit observation. */
 async prepareCancelAction(original:ActionOriginalKey,authority:ActionAuthority,external?:AbortSignal):Promise<PreparedCancelMcpAction>{
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  if(this.stopped)return fail('gateway_closed')
  const frozen=structuredClone(original),b=frozen.frozen.binding,route=frozen.frozen.route??b.nativeRoute
  if(!b.connectionId||!b.connectionRevision||!b.capabilities.cancel.supported||!frozen.remoteJobId||!route||route.cancelToolName!=='task_cancel'||!route.cancelToolDigest||!route.cancelInputSchema)return fail('action_cancel_unsupported')
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),secretPin=canonical(resolved.values)
  if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const deadline=AbortSignal.any([AbortSignal.timeout(12000),...(external?[external]:[])]),pool=this.pools.get(q.connectionId)
  const shared=pool?.revision===q.revision&&canonical(pool.values)===secretPin?pool:undefined
  const signal=shared?AbortSignal.any([deadline,shared.stop.signal]):deadline
  const client=shared?await bounded(shared.client,signal):await openClient(resolved.cfg,resolved.values,signal,()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_cancel')??fail('action_original_cancel_unavailable')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.cancelToolDigest||canonical(tool.inputSchema)!==canonical(route.cancelInputSchema)||tool.annotations?.destructiveHint!==true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_cancel_changed')
   const args={task_id:frozen.remoteJobId,all:false,no_launch:false}
   if(!compile(route.cancelInputSchema)(args))return fail('MCP_INVALID_ARGUMENTS')
   const validateIn:ActionCancelValidator=(d,current)=>{
    if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
    if(this.stopped)return fail('gateway_closed')
    live(signal)
    if(current.operationId!==frozen.operationId||current.taskId!==frozen.taskId||current.requestKey!==frozen.requestKey||current.remoteJobId!==frozen.remoteJobId||current.providerId!==frozen.providerId||current.providerRevision!==frozen.providerRevision||current.generation!==frozen.generation||current.frozen.bindingDigest!==frozen.frozen.bindingDigest)return fail('action_original_cancel_changed')
    const actual=this.valuesIn(d,q)
    if(canonical(actual.values)!==secretPin||b.credentialIdentity!==this.actionConnectionIdentityIn(d,q)||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_credential_identity_changed')
    const row=d.prepare('SELECT input_schema_json FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,'task_cancel',route.cancelToolDigest!)
    if(!row||canonical(JSON.parse(String(row.input_schema_json)))!==canonical(route.cancelInputSchema))return fail('action_original_cancel_changed')
   }
   return {original:frozen,validateIn,...shared?{}:{close:()=>client.close()},start:permit=>{
    this.db.readTx(d=>validateIn(d,frozen))
    authority.consumeCancelPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.frozen.bindingDigest})
    const sent=client.request({method:'tools/call',params:{name:'task_cancel',arguments:args}},{signal,timeout:12000})
    return bounded(sent,signal).then(result=>{const data=this.metadataBody(result);if(!object(data))return fail('MCP_INVALID_RESULT');return {data:JSON.parse(canonical(scrub(data,resolved.values))),isError:result.isError===true}})
   }}
  }catch(error){if(!shared)await client.close();throw error}
 }
 /** Code-owned manual adapter. Tool hints are never a semantic review. */
 createActionAdapter(authority:ActionAuthority):McpActionAdapter {
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  const validateBindingIn:ActionBindingAdapter['validateBindingIn']=(d,definition)=>{
   const b=structuredClone(definition),cid=b.connectionId,rev=b.connectionRevision
   // Catalogue eligibility must survive process restart. A cold
   // in-memory connection has no handshake identity yet; every actual
   // wire revalidates after that identity has been obtained from the client.
   const identity=cid?this.providerIdentities.get(cid):undefined
   const providerCurrent=identity?identity.revision===rev&&b.providerRevision===String(rev)+':'+hash({name:identity.name,version:identity.version}):new RegExp('^'+String(rev)+':[0-9a-f]{64}$','u').test(b.providerRevision)
   if(b.transportKind!=='manual_sync_mcp'||!cid||!Number.isSafeInteger(rev)||b.providerId!=='mcp:'+cid||!providerCurrent||
      !['read','device_write'].includes(b.effect)||b.risk==='read'!== (b.effect==='read')||b.idempotency!=='single_send'||
      !['manual','unavailable'].includes(b.verification)||canonical(b.argsTemplate)!==canonical({kind:'identity'})||
      canonical(b.effectMapping)!==canonical({kind:'manual_sync'}))return fail('invalid_manual_mcp_binding')
   const c=d.prepare("SELECT * FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(cid!,rev!)??fail('connection_requires_sync')
   if(b.credentialIdentity!==this.actionConnectionIdentityIn(d,{connectionId:cid!,revision:rev!}))return fail('action_credential_identity_changed')
   const t=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(cid!,b.toolName,b.toolDigest)??fail('schema_drift_revoked')
   if(canonical(b.inputSchema)!==canonical(JSON.parse(String(t.input_schema_json)))||canonical(b.outputSchema)!==canonical(t.output_schema_json===null?null:JSON.parse(String(t.output_schema_json))))return fail('action_binding_schema_changed')
   compile(b.inputSchema);if(b.outputSchema!==null)compile(b.outputSchema)
   for(const name of ['start','lookup','status','evidence','cancel','verify','compensate'] as const){
    const cap=b.capabilities[name]
    if(!cap||cap.verified||cap.supported!==(name==='start'))return fail('manual_mcp_capability_unverified')
   }
   if(b.effect==='read'){
    const schema=b.inputSchema,properties=object(schema)&&schema.properties
    if(object(properties)&&object(properties.tool)&&properties.tool.type==='string'&&properties.tool.const===undefined&&!Array.isArray(properties.tool.enum)&&object(properties.arguments))return fail('mcp_dynamic_read_requires_fixed_child')
    const identity=this.providerIdentities.get(cid!)
    if(identity?.name==='clusmcp'&&t.destructive_hint===1)return fail('mcp_known_destructive_cannot_be_read')
    if(canonical(b.targetMapping)!==canonical({kind:'none'}))return fail('invalid_manual_mcp_target_mapping')
   }else{
    if(this.providerIdentities.get(cid!)?.name==='clusmcp'&&t.destructive_hint===1&&b.risk!=='destructive')return fail('mcp_known_destructive_risk_required')
    const map=manualTargetMapping(b.targetMapping)
    if(!object(b.inputSchema)||b.inputSchema.type!=='object'||b.inputSchema.additionalProperties!==false||!object(b.inputSchema.properties))return fail('invalid_manual_mcp_target_mapping')
    const field=b.inputSchema.properties[map.field]
    if(map.kind==='node_addresses'){
     if(!object(field)||field.type!=='string'||field.const!==undefined||Array.isArray(field.enum))return fail('invalid_manual_mcp_target_mapping')
    }else if(!object(field)||field.type!=='array'||!object(field.items)||field.items.type!=='string')return fail('invalid_manual_mcp_target_mapping')
   }
   return b
  }
  const validateArgumentsIn=(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],definition:ActionBindingDefinition,args:FrozenAction['args'],snapshot:ActionTargetSnapshot)=>{
   const b=validateBindingIn(d,definition)
   if(!object(args)||!compile(b.inputSchema)(args))return fail('MCP_INVALID_ARGUMENTS')
   if(b.effect!=='read'){
    if(snapshot.targets.some(t=>!object(t.snapshot)||t.snapshot.kind!=='node'||!['debugging','pending_delivery'].includes(String(t.snapshot.lifecycleState))))return fail('action_write_target_lifecycle_unavailable')
    assertManualTargetArgs(manualTargetMapping(b.targetMapping),args,snapshot.targets)
   }
  }
  const unknown=(original:ActionOriginalKey,reason:string):ActionObservation=>({eventId:randomUUID(),operationId:original.operationId,providerId:original.providerId,
   providerRevision:original.providerRevision,requestKey:original.requestKey,remoteJobId:original.remoteJobId,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,raw:{reason},observedAt:Date.now()})
  return {kind:'manual_sync_mcp',validateBindingIn,validateArgumentsIn,
   prepare:async(frozen,external)=>{
    if(frozen.binding.effect==='read')return fail('read_binding_is_not_device_action')
    const b=this.db.readTx(d=>{validateArgumentsIn(d,frozen.binding,frozen.args,frozen.targetSnapshot);return validateBindingIn(d,frozen.binding)}),q={connectionId:b.connectionId!,revision:b.connectionRevision!,toolName:b.toolName,digest:b.toolDigest}
    if(frozen.providerId!==b.providerId||frozen.providerRevision!==b.providerRevision||hash(frozen.args)!==frozen.argsHash)return fail('action_binding_mismatch')
    const args=structuredClone(frozen.args),mapping=manualTargetMapping(b.targetMapping)
    if(!object(args)||!compile(b.inputSchema)(args))return fail('action_target_arguments_mismatch')
    assertManualTargetArgs(mapping,args,frozen.targetSnapshot.targets)
    const deadline=AbortSignal.timeout(b.timeoutMs),signal=external?AbortSignal.any([external,deadline]):deadline
    const wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
    const version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName),secretPin=canonical(wire.values)
    if(canonical(scrub(args,wire.values))!==canonical(args))return fail('invalid_mcp_plan_arguments')
    const validateIn:ActionPreparedValidator=(d,actual)=>{
     if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
     live(wire.signal);if(this.stopped||d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return fail('quarantine_active');validateBindingIn(d,actual.binding)
     if(actual.operationId!==frozen.operationId||actual.bindingDigest!==frozen.bindingDigest||actual.argsHash!==frozen.argsHash||hash(actual.args)!==frozen.argsHash||
        actual.targetSnapshotHash!==frozen.targetSnapshotHash||wire.pool.catalogVersion!==version||this.pools.get(q.connectionId)!==wire.pool||canonical(this.valuesIn(d,q).values)!==secretPin)return fail('action_prepared_binding_changed')
    }
    const response=(raw:unknown):ActionObservation=>({eventId:randomUUID(),operationId:frozen.operationId,providerId:frozen.providerId,providerRevision:frozen.providerRevision,
     requestKey:frozen.requestKey,remoteJobId:null,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,raw:JSON.parse(canonical(scrub(raw,wire.values))),observedAt:Date.now()})
    return {frozen,validateIn,start:(permit)=>{
     this.db.readTx(d=>validateIn(d,frozen))
     authority.consumeStartPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.bindingDigest})
     // No await or extensible callback between the one-shot consumption and
     // the raw request primitive. A duplicate permit cannot start again.
     const sent=client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:b.timeoutMs})
     return bounded(sent,wire.signal).then(result=>response(result),error=>response({error:diagnostic(error,wire.values).code}))
    }}
   },
   lookup:async(original)=>unknown(original,'manual_sync_provider_has_no_original_lookup'),
  }
 }
 // Internal deterministic benchmark provider only, not registered with RPC or the model.
 // The dispatcher holds a single committed Operation send right and supplies its final fence.
 async callPlannedBenchmark(input:McpPlan,revision:number,args:PlanArgs,beforeSend:()=>void,phase:'run'|'status'|'stream',
                            external?:AbortSignal,streamDigest?:string){
   if(phase==='run')fail('needs_action_adoption')
   return this.plannedTool(input,'benchmark',revision,args,beforeSend,external,phase,streamDigest)
 }
 private async plannedTool(input:McpPlan,purpose:PlanPurpose,revision:number,args:PlanArgs,claim:()=>void,
                           external:AbortSignal|undefined,phase:'run'|'status'|'stream',streamDigest?:string){
   const selection=this.planCatalog(input,purpose,revision)
   let ref=phase==='status'?selection.status:selection.ref
   if(phase==='stream'){
     if(purpose!=='benchmark'||selection.plan.resultMapping!=='cluskit2')throw Error('benchmark_native_contract_unavailable')
     const t=this.list().find(c=>c.connectionId===selection.ref.connectionId)?.tools.find(x=>x.toolName==='task_stream')
     if(!t||t.digest!==streamDigest||t.schemaError||t.readOnlyHint!==true||t.destructiveHint===true)throw Error('benchmark_native_contract_unavailable')
     ref={...selection.ref,toolName:t.toolName,digest:t.digest}
   }
   if(!ref)throw Error('mcp_plan_status_unavailable')
   const reviewed=this.row(ref)
   if(!compile(JSON.parse(String(reviewed.input_schema_json)))(args))fail('MCP_INVALID_ARGUMENTS')
   const deadline=AbortSignal.timeout(purpose==='nhc'?330000:12000)
   const wire=this.client(ref,external?AbortSignal.any([deadline,external]):deadline)
   const get=AbortSignal.any([wire.signal,AbortSignal.timeout(12000)])
   const client=await bounded(wire.client,get)
   const catalog=await this.checkedCatalog(ref,client,get,wire.values,ref.toolName)
   this.planCatalog(selection.plan,purpose,revision)
   live(wire.signal)
   if(wire.pool.catalogVersion!==catalog)fail('catalog_changed_during_inspection')
   if(canonical(args)!==canonical(scrub(args,wire.values)))fail('invalid_mcp_plan_arguments')
   claim()
   const result=await bounded(client.request({method:'tools/call',params:{name:ref.toolName,arguments:args}},
     {signal:wire.signal,timeout:purpose==='nhc'?330000:12000}),wire.signal)
   if(wire.pool.catalogVersion!==catalog)await this.checkedCatalog(ref,client,get,wire.values,ref.toolName)
   this.planCatalog(selection.plan,purpose,revision)
   if(reviewed.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(reviewed.output_schema_json)))(result.structuredContent)))fail('MCP_INVALID_RESULT')
   const modelData=scrub(result.structuredContent??result.content,wire.values)
   const serialized=canonical(modelData)
   if(Buffer.byteLength(serialized)>(purpose==='benchmark'?4*1024*1024:32*1024))fail('mcp_plan_result_too_large')
   return {data:JSON.parse(serialized) as PlanJson,isError:result.isError===true}
 }
 /** Read-only setup/plan proof. No request or process spawn. Only an owner-reviewed exact native catalogue qualifies. */
 discoveryCatalog(pin:DiscoveryAuthority){
   const c=this.conn(pin.connectionId,pin.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('source_unavailable')
   for(const name of discoveryTools){
     const digest=this.discoveryDigest(pin,name),row=this.row({...pin,toolName:name,digest})
     if(row.schema_error)fail('source_unavailable')
     this.readSemantic({...pin,toolName:name,digest})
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
 /** The owner may bind a reviewed NHC source independently of model tool exposure. */
 nhcCatalog(q:ConnectionRef&{digest:string;selection?:McpPlan}){
   this.usable()
   if(q.selection){
     const t=this.planCatalog(q.selection,'nhc',q.revision)
     if(t.ref.connectionId!==q.connectionId||t.ref.digest!==q.digest||q.selection.statusTool)fail('nhc_binding_changed')
     return
   }
   const t=this.row({...q,toolName:'nhc'})
   if(t.schema_error)fail('nhc_source_unavailable')
   this.readSemantic({...q,toolName:'nhc'})
   const schema=JSON.parse(String(t.input_schema_json))
   if(!object(schema.properties)||!['nodes','sync','protocol'].every(k=>Object.hasOwn(schema.properties,k)))fail('nhc_native_contract_unavailable')
 }
 async callNhc(checkId:string,fence:()=>void,external?:AbortSignal){
   validId(checkId)
   const readBinding=()=>{
    const row=this.db.readTx(d=>d.prepare(`SELECT b.*,n.addresses_json FROM nhc_source_binding b JOIN nhc_checks n
      ON n.connection_id=b.connection_id AND n.connection_revision=b.connection_revision AND n.tool_digest=b.tool_digest
      AND n.binding_revision=b.revision AND n.generation=b.generation AND n.tool_name=b.tool_name JOIN runtime_state s
      ON s.singleton=1 AND s.recovery_generation=b.generation AND s.recovery_quarantine=0
      WHERE n.check_id=? AND n.evidence_id IS NULL`).get(checkId))??fail('nhc_binding_changed')
    return {connectionId:String(row.connection_id),revision:Number(row.connection_revision),digest:String(row.tool_digest),addresses:JSON.parse(String(row.addresses_json)) as unknown,
     toolName:String(row.tool_name),...(row.tool_plan_json===null?{}:{selection:mcpPlan(JSON.parse(String(row.tool_plan_json)))})}
   }
   const q=readBinding(),toolName=q.toolName,addresses=q.addresses
   if(!Array.isArray(addresses)||!addresses.length||addresses.length>4096||new Set(addresses).size!==addresses.length||addresses.some(s=>typeof s!=='string'||!isIP(s)))return fail('invalid_nhc_scope')
   const args=q.selection?renderPlanArgs(q.selection.argsTemplate,{targets:addresses as string[],targetsCsv:addresses.join(','),requestKey:checkId}):
    {nodes:addresses.join(','),protocol:'ssh',sync:true}
   this.nhcCatalog(q)
   // Native NHC permits 300 seconds per site batch (no storage check). Keep handshake bounded,
   // but do not impose a 12-second generic diagnostic deadline on actual independent checks.
   const limit=AbortSignal.timeout(330_000),signal=external?AbortSignal.any([external,limit]):limit
   const connectSignal=AbortSignal.any([signal,AbortSignal.timeout(12_000)])
   const wire=this.client(q,signal),client=await bounded(wire.client,connectSignal),start=Date.now()
   await this.checkedCatalog(q,client,AbortSignal.any([connectSignal,wire.signal]),wire.values,toolName)
   const latest=this.row({...q,toolName})
   if(!compile(JSON.parse(String(latest.input_schema_json)))(args))fail('MCP_INVALID_ARGUMENTS')
   live(wire.signal);this.nhcCatalog(readBinding());fence()
   if(canonical(args)!==canonical(scrub(args,wire.values)))fail('invalid_mcp_plan_arguments')
   this.db.writeTx(d=>d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown) VALUES(?,?,?,?,'@independent-nhc',?,'timeout',0,?,1)")
    .run(checkId,q.connectionId,q.revision,toolName,JSON.stringify(args),start))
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
   }catch(e){if(wire.signal.aborted)void this.drop(q.connectionId,wire.pool);throw new Error(cap(String(scrub(error(e),wire.values)),600).text)}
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
     const changes=this.db.writeTx(d=>{
      if(String(row.request_key).startsWith('once:')){
       const plan=d.prepare(`SELECT p.scope_json FROM discovery_plans p JOIN tasks t ON p.id='once:'||t.id
        JOIN assistant_display_bindings b ON b.display_session_id=json_extract(p.scope_json,'$.session')
        WHERE p.id=? AND t.control_intent='run' AND t.status='active' AND b.revision=json_extract(p.scope_json,'$.bindingRevision')`).get(row.plan_id!)
       if(!plan)return 0
       const epochs=d.prepare("SELECT authorization_epoch FROM mcp_connection_tools WHERE connection_id=? AND tool_name IN ('discover','task_status','task_stream') AND authorized=1 AND authorized_mode='read_only' ORDER BY tool_name").all(pin.connectionId).map(t=>t.authorization_epoch)
       if(epochs.length!==3||JSON.stringify(epochs)!==JSON.stringify(JSON.parse(String(plan.scope_json)).epochs))return 0
      }
      return d.prepare(`UPDATE discovery_scan_leases SET submitted_at=?
       WHERE lease_id=? AND version=? AND settled_at IS NULL AND submitted_at IS NULL AND generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
       AND EXISTS(SELECT 1 FROM discovery_plans p WHERE p.id=discovery_scan_leases.plan_id AND p.connection_id=discovery_scan_leases.provider_id AND p.revision=? AND (?=0 OR p.enabled=1))`).run(Date.now(),leaseId,version,saved.planRevision,String(row.request_key).startsWith('schedule:')?1:0).changes})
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
   try{
     const {all}=await this.readWireCatalog(client,signal)
     const t=all.find(t=>t.name===name)??fail('source_unavailable')
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     if(canonical(scrub(def,values))!==canonical(def)||t.annotations?.readOnlyHint!==true||t.annotations.destructiveHint===true||hash(def)!==this.discoveryDigest(pin,name))fail('schema_drift_revoked')
     const input=compile(t.inputSchema),output=t.outputSchema===undefined?undefined:compile(t.outputSchema)
     if(!input(args))fail('MCP_INVALID_ARGUMENTS')
     live(signal);this.conn(pin.connectionId,pin.revision)
     const info=client.getServerVersion()
     if(!info)return fail('action_provider_identity_unavailable')
     this.providerIdentities.set(pin.connectionId,{revision:pin.revision,name:info.name,version:info.version})
     this.readSemantic({...pin,toolName:name,digest:this.discoveryDigest(pin,name)})
     claim()
     const result=await bounded(client.request({method:'tools/call',params:{name,arguments:args}},{signal,timeout:12000}),signal)
     if(result.isError===true)fail('MCP_DISCOVERY_TOOL_ERROR')
     if(!object(result.structuredContent)||output&&!output(result.structuredContent))fail('MCP_INVALID_RESULT')
     return scrub(result.structuredContent,values) as Record<string,unknown>
   }catch(e){throw new Error(cap(String(scrub(error(e),values)),600).text)}
 }
 setBusy(id:string,v:boolean){if(v)this.busy.add(id);else this.busy.delete(id)}
 bindAssistant(id:string){
   validId(id);this.usable()
   const binding=this.db.writeTx(d=>{
     const existing=d.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()
     if(existing&&existing.assistant_session_id!==id)fail('assistant_already_bound')
     return bindAssistantIdentityIn(d,id)
   });this.changed();return binding
 }
 /** Only the owner UI can supply a new private root and precise idle cutoff. */
 rebindAssistant(previous:string,id:string,cutoff:number,options:{expectedRevision:number;requestKey:string}){
   validId(previous);validId(id)
   if(this.stopped)fail('gateway_closed')
   const request={sessionId:previous,targetSessionId:id,cutoff,expectedRevision:options.expectedRevision,requestKey:options.requestKey}
   const prior=this.db.readTx(d=>assistantRebindReceiptIn(d,request))
   if(prior)return {...prior.binding,duplicate:true}
   this.usable()
   if(previous===id||!Number.isSafeInteger(cutoff)||cutoff<0||this.busy.has(previous)||this.busy.has(id))fail('assistant_rebind_busy')
   const binding=this.db.writeTx(d=>rebindAssistantIdentityIn(d,request))
   this.changed();return binding
 }
 private readSemanticIn(d:Parameters<Store['readTx']>[0] extends (tx:infer T)=>unknown?T:never,q:ToolRef){
   const semantic=this.db.actionAuthority?.semanticForToolIn(d,q)??fail('mcp_semantics_review_required')
   if(semantic.effect!=='read')fail('mcp_semantics_review_required')
   return canonical([semantic.bindingRef,semantic.authorizationEpoch])
 }
 private readSemantic(q:ToolRef){return this.db.readTx(d=>this.readSemanticIn(d,q))}
 private assistant(id:string){return !!this.db.readTx(d=>d.prepare('SELECT 1 FROM mcp_session_authority WHERE singleton=1 AND assistant_session_id=?').get(id))}
 /** Durable private execution identity survives Agent disposal and process restart. */
 managedSession(id:string){return !!this.db.readTx(d=>d.prepare('SELECT 1 FROM run_assignments WHERE execution_session_id=? UNION ALL SELECT 1 FROM router_epochs WHERE execution_session_id=? LIMIT 1').get(id,id))}
 setOrdinaryAccess(q:ConnectionRef&{enabled:boolean}){
   this.usable();const row=this.conn(q.connectionId,q.revision)
   const want=q.enabled?1:0
   if(Number(row.expose_to_normal_session)===want)return {connectionId:q.connectionId,revision:q.revision,exposeToNormalSession:q.enabled}
   if(q.enabled&&[...this.busy].some(id=>!this.assistant(id)))fail('revision_conflict: session_busy')
   const ch=this.db.writeTx(d=>d.prepare('UPDATE mcp_connections SET expose_to_normal_session=?,updated_at=? WHERE id=? AND revision=?').run(want,Date.now(),q.connectionId,q.revision))
   if(!ch.changes)fail('revision_conflict')
   this.changed();return {connectionId:q.connectionId,revision:q.revision,exposeToNormalSession:q.enabled}
 }
 saveToolScope(q:ToolScope){
   this.usable();const r=this.row(q),risk=this.db.readTx(d=>this.reviewedRiskIn(d,q,rowRisk(q.toolName,r))),mode=q.mode??(risk==='read'?'read_only':'confirmed')
   if(typeof q.authorized!=='boolean'||typeof q.ordinary!=='boolean'||!['read_only','manual_debug_only','confirmed'].includes(mode))fail('invalid_tool_scope')
   const allow=q.authorized,ordinary=allow&&q.ordinary&&mode!=='manual_debug_only'
   if(allow&&r.schema_error)fail('invalid_schema')
   if(q.ordinary&&(!allow||mode==='manual_debug_only'))fail('invalid_tool_scope')
   if(allow&&risk!=='read'&&(mode==='read_only'||ordinary))fail('invalid_tool_scope')
   const widening=allow&&(r.authorized!==1||mode!=='manual_debug_only'&&r.authorized_mode!==mode||ordinary&&r.expose_to_normal_session!==1)
   if(widening&&[...this.busy].some(id=>ordinary||this.assistant(id)))fail('revision_conflict: session_busy')
   this.db.writeTx(d=>{const u=d.prepare('UPDATE mcp_connection_tools SET authorized=?,authorized_mode=?,authorized_at_revision=?,authorized_digest=?,expose_to_normal_session=?,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=? AND EXISTS(SELECT 1 FROM mcp_connections WHERE id=? AND revision=?)').run(allow?1:0,allow?mode:null,q.revision,q.digest,ordinary?1:0,q.connectionId,q.toolName,q.digest,q.connectionId,q.revision)
     if(!u.changes)fail('revision_conflict')})
   void this.drop(q.connectionId);this.changed();return {authorized:allow,ordinary,mode:allow?mode:null}
 }
 tools(sessionId:string):ExposedTool[]{
   this.toolDiagnostics.clear()
   if(!sessionId||this.stopped||this.db.getRuntimeState().recovery_quarantine!==0||this.managedSession(sessionId))return []
   const assistant=this.assistant(sessionId)
   return this.db.readTx(d=>d.prepare(`SELECT t.*,c.revision FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
     WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.authorized=1
     AND t.authorized_digest=t.definition_digest AND t.authorized_at_revision=c.revision AND t.schema_error IS NULL
     AND t.authorized_mode IN ('read_only','confirmed')
     AND (?=1 OR (t.read_only_hint=1 AND COALESCE(t.destructive_hint,0)<>1 AND c.expose_to_normal_session=1 AND t.expose_to_normal_session=1)) ORDER BY t.connection_id,t.tool_name`).all(assistant?1:0).map(r=>{
     const cid=String(r.connection_id),raw=String(r.tool_name),digest=String(r.definition_digest)
     const ref={connectionId:cid,revision:Number(r.revision),toolName:raw,digest}
     if(this.toolDiagnostics.has(cid))return null
     let credId:string
     try{credId=this.actionConnectionIdentityIn(d,ref)}catch{
       this.toolDiagnostics.set(cid,'credential_unavailable');return null
     }
     const risk=this.reviewedRiskIn(d,ref,rowRisk(raw,r))
     const mode=risk!=='read'?'confirmed':String(r.authorized_mode) as 'read_only'|'confirmed'
     return {connectionId:cid,revision:Number(r.revision),toolName:raw,digest,epoch:Number(r.authorization_epoch),
       semanticKey:canonical([cid,Number(r.revision),raw,digest,mode,credId]),risk,mode,requireConfirmation:mode==='confirmed',
       publicName:publicToolName(d,cid,raw),description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json))}
   }).filter(tool=>tool!==null).filter(tool=>tool.risk==='read'||assistant&&tool.mode==='confirmed'))
 }
 private guard(q:ToolRef,id:string,epoch:number,manual:boolean,semanticKey?:string){
   this.usable();if(!manual&&this.managedSession(id))fail('managed_generic_mcp_denied')
   const c=this.conn(q.connectionId,q.revision),r=this.row(q)
   if(!r.authorized||r.authorized_digest!==q.digest||r.authorized_at_revision!==q.revision||r.authorization_epoch!==epoch||r.schema_error)fail('tool_not_authorized')
   const risk=this.db.readTx(d=>this.reviewedRiskIn(d,q,rowRisk(q.toolName,r)))
   if(manual){
     if(risk!=='read')fail('read_only_hint_required')
     if(!['read_only','manual_debug_only'].includes(String(r.authorized_mode)))fail('tool_not_authorized')
   }else{
     const mode=String(r.authorized_mode),credId=this.actionConnectionIdentity(q)
     if(mode!=='read_only'&&mode!=='confirmed')fail('tool_not_authorized')
     if(risk!=='read')fail('tool_not_authorized')
     if(semanticKey!==undefined&&canonical([q.connectionId,q.revision,q.toolName,q.digest,mode,credId])!==semanticKey)fail('mcp_semantics_changed')
     if(!this.assistant(id)&&(r.read_only_hint!==1||r.destructive_hint===1||c.expose_to_normal_session!==1||r.expose_to_normal_session!==1))fail('session_not_authorized')
     if(this.db.actionAuthority&&this.providerIdentities.has(q.connectionId)){
       this.db.readTx(d=>{
         const hasBinding=d.prepare("SELECT 1 FROM action_binding_heads h JOIN action_bindings b ON b.binding_id=h.binding_id AND b.version=h.version WHERE h.enabled=1 AND json_extract(b.definition_json,'$.connectionId')=? AND json_extract(b.definition_json,'$.connectionRevision')=? AND json_extract(b.definition_json,'$.toolName')=? AND json_extract(b.definition_json,'$.toolDigest')=?").get(q.connectionId,q.revision,q.toolName,q.digest)
         if(hasBinding&&!this.db.actionAuthority!.semanticForToolIn(d,q))fail('mcp_semantics_changed')
       })
     }
   }
   return r
 }
 call(id:string,q:ExposedTool,args:unknown,signal?:AbortSignal,nativeCallId?:string,confirm?:ConfirmCall){
   return this.execute(id,q,q.epoch,args,false,signal,nativeCallId,confirm)
 }
 debug(q:ToolRef&{args:unknown}){return this.execute(noSession,q,undefined,q.args,true)}
 /** Host-only, one owner input, one fixed metadata read. No tool name,
  * arguments or connection ID come from the model. Freeze before the
  * Worker turn; re-check on both sides of I/O and never switch providers. */
 prepareAssistantDomains(sessionId:string,inputId:string,name:string|undefined,fence:()=>void){
   const select=()=>{
     fence()
     if(!this.assistant(sessionId))return fail('session_not_authorized')
     const visible=this.tools(sessionId).filter(t=>{
       const c=this.conn(t.connectionId,t.revision)
       if(name!==undefined&&String(c.display_name??c.name)!==name)return false
       if(t.toolName==='clus_domains')return true
       const identity=this.providerIdentities.get(t.connectionId)
       return identity?.revision===t.revision&&identity.name==='clusmcp'&&!!identity.version
     })
     if(new Set(visible.map(t=>t.connectionId)).size>1)return fail('assistant_domains_ambiguous')
     const candidates=visible.filter(t=>t.toolName==='clus_domains')
     const first=visible[0]
     if(first&&!candidates.length){
       const directory=this.list().find(c=>c.connectionId===first.connectionId&&c.revision===first.revision)
       if(!directory||directory.tools.some(t=>t.toolName==='clus_domains'&&t.schemaError!=='tool_removed'))return fail('assistant_domains_unavailable')
       const counts=new Map<string,{total:number;readonly:number}>()
       for(const t of visible){
         const row=this.row(t)
         const domain=/^runc_/.test(t.toolName)?'clusbench.runc':/^bench_/.test(t.toolName)?'clusbench.core':/^clusops_/.test(t.toolName)?'clusops':/^clussoft_/.test(t.toolName)?'clussoft':/^(config_|gather_|check_|update_|system_setup$|show_baseline$)/.test(t.toolName)?'clusconf.config':/^(discover|nhc|run|ping|copy|setssh|setpwd)$/.test(t.toolName)?'clusconf.exec':/^task_/.test(t.toolName)?'任务':/^skill_/.test(t.toolName)?'技能':'其他'
         const count=counts.get(domain)??{total:0,readonly:0}
         count.total++;if(row.read_only_hint===1&&row.destructive_hint!==1)count.readonly++
         counts.set(domain,count)
       }
       return {connectionId:first.connectionId,revision:first.revision,local:[...counts],pins:visible.map(t=>t.semanticKey)}
     }
     const q=candidates[0]??fail('assistant_domains_unavailable')
     const row=this.row(q)
     if(row.read_only_hint!==1||row.destructive_hint===1||!compile(q.inputSchema)({}))return fail('assistant_domains_unavailable')
     return q
   }
   const pin=select(),pinnedIdentity=this.providerIdentities.get(pin.connectionId),key='assistant-domains:'+hash({sessionId,inputId})
   if('local' in pin)return async(signal?:AbortSignal)=>{
     signal?.throwIfAborted()
     if(canonical(select())!==canonical(pin))return fail('assistant_domains_changed')
     return {local:pin.local}
   }
   const validate=(client?:Client)=>{
     if(canonical(select())!==canonical(pin))return fail('assistant_domains_changed')
     if(client){
       const server=client.getServerVersion()
       if(!server||server.name!=='clusmcp'||!server.version||(pinnedIdentity&&(pinnedIdentity.revision!==pin.revision||pinnedIdentity.name!==server.name||pinnedIdentity.version!==server.version))||this.actionProviderRevision(pin)!==String(pin.revision)+':'+hash({name:server.name,version:server.version}))return fail('assistant_domains_identity')
     }
   }
   return async(signal?:AbortSignal)=>{
     validate()
     const receipt=await this.execute(sessionId,pin,pin.epoch,{},false,signal,key,undefined,validate)
     validate()
     return receipt
   }
 }
 /** Internal dispatch for the fixed #48 hardware query. Only a reviewed direct
  * bench_info is eligible: no dynamic proxy, raw command or generic fallback.
  * resolve() re-reads the admitted asset and the original owner trigger.
  * Include both the target and the exact read authority in the frozen pin. */
 prepareAssistantDcuInfo(sessionId:string,inputId:string,name:string,
  resolve:(connectionId:string,revision:number)=>{address:string;physicalKey:string;objectRef:string;observationId:string;generation:number}){
  const select=()=>{
   if(!this.assistant(sessionId)||!name.trim())return fail('assistant_inventory_scope')
   const matches=this.tools(sessionId).filter(t=>t.toolName==='bench_info'&&String(this.conn(t.connectionId,t.revision).display_name)===name)
   if(matches.length!==1)return fail('assistant_inventory_unavailable')
   const tool=matches[0]!,row=this.row(tool)
   if(row.read_only_hint!==1||row.destructive_hint!==0||row.output_schema_json!==null||
     tool.digest!=='ffd39cd602d126b8d914b29165a69ba5fe49e36183feb42e57150cdaf6f03432'||
     hash(tool.inputSchema)!=='2952bb858449bf76e7e4a9b8e9f339f9ecba98f3a3efe56c3d2c21910b6796cd')return fail('assistant_inventory_schema')
   const target=resolve(tool.connectionId,tool.revision)
   if(!target?.physicalKey||!target.objectRef||!target.observationId||isIP(target.address)!==4||
     target.generation!==this.db.getRuntimeState().recovery_generation)return fail('assistant_inventory_target')
   const review=this.db.readTx(d=>{
    const grant=this.db.actionAuthority?.semanticForToolIn(d,tool)
    if(grant?.effect!=='read')return fail('assistant_inventory_scope')
    const {bindingId,version,sha256}=grant.bindingRef
    const r=d.prepare(`SELECT b.definition_json FROM action_bindings b JOIN assistant_display_bindings a
     ON a.display_session_id=b.owner_session_id AND a.revision=b.binding_revision
     WHERE b.binding_id=? AND b.version=? AND b.sha256=? AND b.owner_session_id=?`).get(bindingId,version,sha256,sessionId)
    if(!r)return fail('assistant_inventory_scope')
    const binding=JSON.parse(String(r.definition_json))
    if(binding.transportKind!=='manual_sync_mcp'||binding.credentialIdentity!==this.actionConnectionIdentityIn(d,tool))return fail('assistant_inventory_scope')
    return {providerRevision:binding.providerRevision as string,sha256}
   })
   return {tool,target,review}
  }
  const pin=select(),key='assistant-bench-info:'+hash({sessionId,inputId})
  const args={nodes:pin.target.address,protocol:'ssh',device:'dcu',sync:true}
  const validate=(client?:Client)=>{
   if(canonical(pin)!==canonical(select()))return fail('assistant_inventory_changed')
   if(client){
    const server=client.getServerVersion()
    if(!server||server.name!=='clusmcp'||!server.version||this.actionProviderRevision(pin.tool)!==pin.review.providerRevision||
      pin.review.providerRevision!==String(pin.tool.revision)+':'+hash({name:server.name,version:server.version}))return fail('assistant_inventory_identity')
   }
  }
  return async(signal:AbortSignal)=>{
   validate()
   const receipt=await this.execute(sessionId,pin.tool,pin.tool.epoch,args,false,signal,key,undefined,validate)
   try{validate()}catch{throw Object.assign(Error('assistant_inventory_changed'),{callId:receipt.callId})}
   return {...receipt,address:pin.target.address}
  }
 }
 private async execute(id:string,q:ToolRef,initialEpoch:number|undefined,args:unknown,manual:boolean,external?:AbortSignal,nativeCallId?:string,confirm?:ConfirmCall,domains?:(client?:Client)=>void):Promise<Receipt>{
   const start=Date.now(),callId=randomUUID()
   let signal=external??AbortSignal.timeout(12000)
   const c=this.conn(q.connectionId),connectionName=String(c.display_name??c.name)
   // Capture the historical public name from the tool registration when possible (even for a stale closure).
   const currentName=this.db.readTx(d=>publicToolName(d,q.connectionId,q.toolName))
   const publicName=!manual&&'publicName' in q&&typeof q.publicName==='string'?q.publicName:currentName
   let awaitingReply=false,claimed=false,classification='blocked',unknown=false,value:unknown,failed:string|null=null,detail:string|null=null
   let values:Record<string,string>={},attempted:Pool|undefined,connected:Client|undefined,retried=false,epoch=initialEpoch,confirmationGeneration:number|undefined,semanticKey=manual?undefined:('semanticKey' in q&&typeof q.semanticKey==='string'?q.semanticKey:undefined)
   const precise=(e:unknown)=>connected&&!signal.aborted&&isRetryableTransportFailure(e)?lastTransportFailure(connected)??e:e
   try{
     epoch??=Number(this.row(q).authorization_epoch)
     const r=this.guard(q,id,epoch,manual,semanticKey)
     if(publicName!==currentName)fail('tool_not_authorized')
     const connection=this.values(q)
     values=connection.values
     if(!object(args)||!compile(JSON.parse(String(r.input_schema_json)))(args))fail('MCP_INVALID_ARGUMENTS')
     // The generic transport is reviewed-read only. Native confirmation is
     // not a device Action mandate and cannot reopen this path for writes.
     confirmationGeneration=Number(this.db.getRuntimeState().recovery_generation)
     const assertGeneration=()=>{
       if(this.db.getRuntimeState().recovery_generation!==confirmationGeneration)fail('mcp_confirmation_stale')
     }
     let approved=false
     if(!manual&&r.authorized_mode==='confirmed'){
       if(!confirm)return fail('mcp_confirmation_unavailable')
       approved=await bounded(confirm({risk:rowRisk(q.toolName,r),connectionName,toolName:q.toolName,endpoint:q.connectionId,argumentsJson:JSON.stringify(scrub(args,values)),phase:1},signal),signal)
       if(approved!==true)return fail('mcp_confirmation_denied')
     }
     const wireLimit=AbortSignal.timeout(12000)
     signal=external?AbortSignal.any([external,signal,wireLimit]):wireLimit
     const prepare=async()=>{
       live(signal);assertGeneration();this.guard(q,id,epoch!,manual,semanticKey)
       domains?.()
       const wire=this.client(q,signal);attempted=wire.pool;connected=undefined;values=wire.values
       const client=await bounded(wire.client,wire.signal);connected=client
       const version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName)
       const latest=this.guard(q,id,epoch!,manual,semanticKey);live(wire.signal)
       return {wire,client,latest,version}
     }
     let prepared:Awaited<ReturnType<typeof prepare>>
     try{prepared=await prepare()}catch(e){
       if(signal.aborted||!attempted||!isRetryableTransportFailure(precise(e)))throw e
       // Compare and retire exactly the failed lease; another waiter may already have reopened it.
       void this.drop(q.connectionId,attempted,'transport_closed');retried=true
       prepared=await prepare()
     }
     const {wire,client,latest,version}=prepared
     live(wire.signal);assertGeneration();this.guard(q,id,epoch,manual,semanticKey)
     if(wire.pool.catalogVersion!==version)fail('catalog_changed_during_inspection')
     domains?.(client)
     // Persist the original call id before handing bytes to the wire. From here no retry path exists.
     this.db.writeTx(d=>{
       if(domains&&d.prepare('SELECT 1 FROM mcp_connection_calls WHERE session_id=? AND native_call_id=?').get(id,nativeCallId!))fail('assistant_domains_already_attempted')
       d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown,connection_name,public_name,authorization_epoch,definition_digest,native_call_id,send_with_confirmation) VALUES(?,?,?,?,?,?,'timeout',0,?,1,?,?,?,?,?,?)")
        .run(callId,q.connectionId,q.revision,q.toolName,id,JSON.stringify(scrub(args,values)),start,connectionName,publicName,epoch!,q.digest,nativeCallId??null,approved?1:0)
     })
     claimed=true
     if(domains){live(wire.signal);assertGeneration();domains(client)}
     awaitingReply=true
     const result=await bounded(client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:12000}),wire.signal)
     awaitingReply=false
     if(wire.pool.catalogVersion!==version)await this.checkedCatalog(q,client,wire.signal,values,q.toolName)
     this.guard(q,id,epoch,manual,semanticKey)
     if(domains){
       domains(client)
       // Legacy MCP responses omit serverInfo. A supplied identity must agree
       // with the reviewed version obtained from this very client.
       const server=client.getServerVersion(),meta=object(result._meta)?result._meta['io.modelcontextprotocol/serverInfo']:undefined
       if(meta!==undefined&&(!object(meta)||meta.name!==server?.name||meta.version!==server?.version))fail('assistant_domains_identity')
     }
     if(result.isError===true){classification='error';value=scrub(result,values);fail('MCP_TOOL_ERROR')}
     if(latest.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(latest.output_schema_json)))(result.structuredContent))){classification='error';fail('MCP_INVALID_RESULT')}
     value=scrub(result,values);classification='ok'
   }catch(e){
     const specific=precise(e),info=diagnostic(specific,values)
     unknown=awaitingReply&&!(e instanceof ProtocolError)
     classification=unknown?'timeout':awaitingReply||isRetryableTransportFailure(e)?'error':classification
     failed=unknown?'outcome_unknown':info.code
     detail=formatOpsError(failed,{connectionName,toolName:q.toolName,callId,retried,...(info.detail||unknown?{detail:info.detail??info.code}:{})})
     value??={error:failed}
     if(attempted&&!signal.aborted&&isRetryableTransportFailure(specific))void this.drop(q.connectionId,attempted,'transport_closed')
   }
   let text=JSON.stringify(value),preview=cap(text,16*1024),path:string|null=null
   try{path=archive(this.home,callId,text)}catch{
     // A missing archive is never a successful receipt. Keep the real call
     // status (including unknown outcomes), a bounded diagnostic and its ID.
     if(!failed){
       classification='error';failed='receipt_archive_failed'
       detail=formatOpsError(failed,{connectionName,toolName:q.toolName,callId})
       text=JSON.stringify({error:failed});preview=cap(text,16*1024)
     }
   }
   const safeArgs=classification==='blocked'?{blocked:true}:scrub(args,values)
   if(claimed)this.db.writeTx(d=>d.prepare('UPDATE mcp_connection_calls SET preview_text=?,archive_rel_path=?,truncated=?,status=?,duration_ms=?,outcome_unknown=?,error_code=?,error_detail=? WHERE call_id=?').run(preview.text,path,Number(preview.truncated),classification,Date.now()-start,Number(unknown),failed,detail,callId))
   else this.db.writeTx(d=>d.prepare('INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,archive_rel_path,truncated,status,duration_ms,created_at,outcome_unknown,error_code,error_detail,connection_name,public_name,native_call_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(callId,q.connectionId,Number.isSafeInteger(q.revision)?q.revision:Number(c.revision),q.toolName,id,JSON.stringify(safeArgs),preview.text,path,Number(preview.truncated),classification,Date.now()-start,start,Number(unknown),failed,detail,connectionName,publicName,nativeCallId??null))
   if(failed)throw Object.assign(new Error(detail!),{code:failed,callId})
   return {callId,preview:preview.text,truncated:preview.truncated}
 }
}
