import {randomUUID} from 'node:crypto'
import {Client as SshClient} from 'ssh2'
import type {OpsDatabase} from '@cluskit/plugin-ops-store'
import {sealCredential,unsealCredential} from './security.ts'

export type CredentialChannel='inband_ssh'|'outband_bmc'
export type CredentialAuthType='keyless'|'password'|'private_key'
export type CredentialStatus='ok'|'auth_failed'

export interface CredentialScope{
 kind:'cluster'|'pod'|'rack'|'nodeset'
 refs:string[]
 label?:string
}

/** Public view of a credential — NEVER contains plaintext secret or ciphertext blob. */
export interface CredentialMetadata{
 credId:string
 name:string
 channel:CredentialChannel
 authType:CredentialAuthType
 username:string
 scope:CredentialScope
 status:CredentialStatus
 failureCount:number
 lastErrorCode:string|null
 lastVerifiedAt:number|null
 hasSecret:boolean
 revision:number
 createdAt:number
 updatedAt:number
}

export interface SaveCredentialInput{
 credId?:string
 name:string
 channel:CredentialChannel
 authType:CredentialAuthType
 username:string
 secret?:string
 passphrase?:string
 scope:CredentialScope
}

export interface ResolvedAssetAuth{
 channel:CredentialChannel
 state:'resolved'|'auth_failed'|'unconfigured'
 inherited:boolean
 sourceRef?:string
 sourceKind?:'node'|'rack'|'pod'|'cluster'
 cred?:CredentialMetadata
}

export interface EphemeralCredentialSlot{
 slotId:string
 taskId:string
 channel:CredentialChannel
 username:string
 secret:string
 passphrase?:string
 targetRefs:readonly string[]
 expiresAt:number
}

const AUTH_FAILURE_RE=/(?:permission\s+denied|auth(?:entication)?\s*fail(?:ed|ure)?|\b401\b|unauthorized|invalid\s+(?:password|credentials?)|ssh_transport_failed:authentication)/iu

export function isAuthFailureMessage(text:string):boolean{
 return AUTH_FAILURE_RE.test(text)
}

function parseScope(raw:unknown):CredentialScope{
 try{
  const p=JSON.parse(String(raw??'{}')) as Partial<CredentialScope>
  if(p&&(p.kind==='cluster'||p.kind==='pod'||p.kind==='rack'||p.kind==='nodeset')&&Array.isArray(p.refs)){
   return {kind:p.kind,refs:p.refs.map(String),...(typeof p.label==='string'?{label:p.label}:{})}
  }
 }catch{}
 return {kind:'nodeset',refs:[]}
}

function rowToMeta(r:Record<string,unknown>):CredentialMetadata{
 return {
  credId:String(r.cred_id),
  name:String(r.name),
  channel:String(r.channel) as CredentialChannel,
  authType:String(r.auth_type) as CredentialAuthType,
  username:String(r.username),
  scope:parseScope(r.scope_json),
  status:String(r.status) as CredentialStatus,
  failureCount:Number(r.failure_count??0),
  lastErrorCode:r.last_error_code?String(r.last_error_code):null,
  lastVerifiedAt:r.last_verified_at!==null&&r.last_verified_at!==undefined?Number(r.last_verified_at):null,
  hasSecret:r.secret_ciphertext!==null&&r.secret_ciphertext!==undefined,
  revision:Number(r.revision??1),
  createdAt:Number(r.created_at),
  updatedAt:Number(r.updated_at),
 }
}

/**
 * Local encrypted credential vault backed by `ops_credentials` & `ops_asset_credential_bindings`.
 * Uses `<DSH_HOME>/cluskit/instance.key` + AES-256-GCM (AAD: `'cred:' + cred_id`).
 * Strictly NEVER returns plaintext or ciphertext from list/get/save APIs.
 */
export class CredentialVault{
 private readonly ephemeralSlots=new Map<string,EphemeralCredentialSlot>()

 constructor(
  private readonly db:Pick<OpsDatabase,'readTx'|'writeTx'>,
  private readonly home:string,
  private readonly now:()=>number=()=>Date.now(),
 ){}

 list(channel?:CredentialChannel):CredentialMetadata[]{
  return this.db.readTx(tx=>{
   if(!tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ops_credentials'").get())return []
   const rows=channel
    ?tx.prepare('SELECT * FROM ops_credentials WHERE channel=? ORDER BY updated_at DESC').all(channel)
    :tx.prepare('SELECT * FROM ops_credentials ORDER BY updated_at DESC').all()
   return (rows as Record<string,unknown>[]).map(rowToMeta)
  })
 }

 get(credId:string):CredentialMetadata|undefined{
  return this.db.readTx(tx=>{
   const row=tx.prepare('SELECT * FROM ops_credentials WHERE cred_id=?').get(credId) as Record<string,unknown>|undefined
   return row?rowToMeta(row):undefined
  })
 }

 save(input:SaveCredentialInput):CredentialMetadata{
  if(input.channel==='outband_bmc'&&input.authType!=='password'){
   throw new Error('bmc_requires_password_auth')
  }
  const now=this.now()
  const credId=input.credId||'cred_'+randomUUID().replace(/-/g,'').slice(0,12)
  const payload:{secret?:string;passphrase?:string}={}
  if(input.authType!=='keyless'){
   if(input.secret)payload.secret=input.secret
   if(input.passphrase)payload.passphrase=input.passphrase
  }
  const sealed=Object.keys(payload).length>0?sealCredential(this.home,credId,payload):null
  this.db.writeTx(tx=>{
   const existing=tx.prepare('SELECT cred_id,secret_ciphertext,revision FROM ops_credentials WHERE cred_id=?').get(credId) as {cred_id:string;secret_ciphertext:Uint8Array|null;revision:number}|undefined
   if(existing){
    const nextBlob=input.authType==='keyless'?null:(sealed??existing.secret_ciphertext)
    tx.prepare(`UPDATE ops_credentials
     SET name=?,channel=?,auth_type=?,username=?,secret_ciphertext=?,scope_json=?,revision=revision+1,updated_at=?
     WHERE cred_id=?`).run(input.name,input.channel,input.authType,input.username,nextBlob,JSON.stringify(input.scope),now,credId)
   }else{
    tx.prepare(`INSERT INTO ops_credentials
     (cred_id,name,channel,auth_type,username,secret_ciphertext,scope_json,status,failure_count,last_error_code,last_verified_at,revision,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,'ok',0,NULL,NULL,1,?,?)`).run(
     credId,input.name,input.channel,input.authType,input.username,sealed,JSON.stringify(input.scope),now,now,
    )
   }
  })
  return this.get(credId)!
 }

 remove(credId:string):boolean{
  return this.db.writeTx(tx=>{
   const res=tx.prepare('DELETE FROM ops_credentials WHERE cred_id=?').run(credId)
   return Number(res.changes??0)>0
  })
 }

 bindAsset(objectRef:string,channel:CredentialChannel,credId:string):void{
  const now=this.now()
  this.db.writeTx(tx=>{
   tx.prepare(`INSERT INTO ops_asset_credential_bindings (object_ref,channel,cred_id,updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(object_ref,channel) DO UPDATE SET cred_id=excluded.cred_id,updated_at=excluded.updated_at`).run(objectRef,channel,credId,now)
  })
 }

 unbindAsset(objectRef:string,channel:CredentialChannel):void{
  this.db.writeTx(tx=>{
   tx.prepare('DELETE FROM ops_asset_credential_bindings WHERE object_ref=? AND channel=?').run(objectRef,channel)
  })
 }

 batchBindAssets(objectRefs:readonly string[],channel:CredentialChannel,credId:string):number{
  const now=this.now()
  return this.db.writeTx(tx=>{
   const stmt=tx.prepare(`INSERT INTO ops_asset_credential_bindings (object_ref,channel,cred_id,updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(object_ref,channel) DO UPDATE SET cred_id=excluded.cred_id,updated_at=excluded.updated_at`)
   let count=0
   for(const ref of objectRefs){stmt.run(ref,channel,credId,now);count++}
   return count
  })
 }

 /** Internal Gateway-only helper to unseal a secret in memory for last-hop wire injection. */
 unsealForGateway(credId:string):{cred:CredentialMetadata;secret?:string;passphrase?:string}|undefined{
  const row=this.db.readTx(tx=>tx.prepare('SELECT * FROM ops_credentials WHERE cred_id=?').get(credId) as Record<string,unknown>|undefined)
  if(!row)return undefined
  const cred=rowToMeta(row)
  if(cred.authType==='keyless'||!row.secret_ciphertext)return {cred}
  const plain=unsealCredential(this.home,credId,row.secret_ciphertext)
  return {cred,...(plain.secret?{secret:plain.secret}:{}),...(plain.passphrase?{passphrase:plain.passphrase}:{})}
 }

 /**
  * 4-level hierarchical inheritance lookup (closest override wins):
  * Node explicit binding -> Rack -> Pod -> Cluster default root -> unconfigured.
  */
 resolveForAsset(objectRef:string,channel:CredentialChannel):ResolvedAssetAuth{
  return this.db.readTx(tx=>{
   const asset=tx.prepare('SELECT object_ref,kind FROM ops_assets WHERE object_ref=?').get(objectRef) as {object_ref:string;kind:string}|undefined
   if(!asset)return {channel,state:'unconfigured',inherited:false}

   // Traverse membership and location relations upward using BFS ordered by proximity.
   const rank=(kind:string)=>kind==='node'?0:kind==='rack'?1:kind==='pod'?2:kind==='cluster'?3:4
   const visited=new Set<string>([objectRef])
   const queue:Array<{ref:string;kind:string;depth:number}>=[{ref:objectRef,kind:asset.kind,depth:0}]
   const candidates:Array<{ref:string;kind:string;depth:number}>=[]

   while(queue.length>0){
    const cur=queue.shift()!
    candidates.push(cur)
    const parents=tx.prepare(`
     SELECT r.parent_ref, a.kind
     FROM asset_topology_relations r
     JOIN ops_assets a ON a.object_ref=r.parent_ref
     WHERE r.child_ref=? AND r.relation_category IN ('location','membership')
    `).all(cur.ref) as {parent_ref:string;kind:string}[]
    for(const p of parents){
     if(!visited.has(p.parent_ref)){
      visited.add(p.parent_ref)
      queue.push({ref:p.parent_ref,kind:p.kind,depth:cur.depth+1})
     }
    }
   }

   candidates.sort((a,b)=>rank(a.kind)-rank(b.kind)||a.depth-b.depth)
   for(const cand of candidates){
    const hit=tx.prepare(`SELECT c.* FROM ops_asset_credential_bindings b
     JOIN ops_credentials c ON c.cred_id=b.cred_id
     WHERE b.object_ref=? AND b.channel=?`).get(cand.ref,channel) as Record<string,unknown>|undefined
    if(hit){
     const cred=rowToMeta(hit)
     return {
      channel,
      state:cred.status==='auth_failed'?'auth_failed':'resolved',
      inherited:cand.ref!==objectRef,
      sourceRef:cand.ref,
      ...(cand.kind==='node'||cand.kind==='rack'||cand.kind==='pod'||cand.kind==='cluster'?{sourceKind:cand.kind}:{}),
      cred,
     }
    }
   }
   return {channel,state:'unconfigured',inherited:false}
  })
 }

 /**
  * Strict scope check (prevent sending host A/Rack A password to unknown host B).
  * Matches explicit refs OR any descendant node under cluster/pod/rack via topology.
  */
 isTargetInScope(credId:string,targetRef:string):boolean{
  return this.db.readTx(tx=>{
   const row=tx.prepare('SELECT scope_json FROM ops_credentials WHERE cred_id=?').get(credId) as {scope_json:string}|undefined
   if(!row)return false
   const scope=parseScope(row.scope_json)
   if(scope.refs.includes(targetRef))return true
   if(scope.refs.length===0)return false

   // Also allow if targetRef explicitly binds this credId in ops_asset_credential_bindings.
   const directBind=tx.prepare('SELECT 1 FROM ops_asset_credential_bindings WHERE object_ref=? AND cred_id=?').get(targetRef,credId)
   if(directBind)return true

   // Walk upward from targetRef through location & membership ancestors to see if any ancestor is in scope.refs.
   const visited=new Set<string>([targetRef])
   const queue:string[]=[targetRef]
   while(queue.length>0){
    const cur=queue.shift()!
    const parents=tx.prepare(`SELECT parent_ref FROM asset_topology_relations WHERE child_ref=? AND relation_category IN ('location','membership')`).all(cur) as {parent_ref:string}[]
    for(const p of parents){
     if(scope.refs.includes(p.parent_ref))return true
     if(!visited.has(p.parent_ref)){visited.add(p.parent_ref);queue.push(p.parent_ref)}
    }
   }
   return false
  })
 }

 /**
  * Circuit breaker (Patch 3 §4.4):
  * Default threshold = 1, hard cap = 3 (forbids "never trip").
  * Once tripped, marks credential `auth_failed` and pauses all dependent schedules.
  */
 recordAuthFailure(credId:string,errorCode:string,threshold=1):{tripped:boolean;status:CredentialStatus;pausedSchedules:number}{
  const cappedThreshold=Math.min(3,Math.max(1,Math.floor(threshold)))
  const now=this.now()
  return this.db.writeTx(tx=>{
   const row=tx.prepare('SELECT failure_count,status FROM ops_credentials WHERE cred_id=?').get(credId) as {failure_count:number;status:string}|undefined
   if(!row)return {tripped:false,status:'ok' as CredentialStatus,pausedSchedules:0}
   const nextCount=Number(row.failure_count)+1
   if(nextCount>=cappedThreshold||row.status==='auth_failed'){
    tx.prepare(`UPDATE ops_credentials SET status='auth_failed',failure_count=?,last_error_code=?,updated_at=? WHERE cred_id=?`).run(nextCount,errorCode,now,credId)
    let pausedSchedules=0
    if(tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scheduled_task_configs'").get()){
     const res=tx.prepare(`UPDATE scheduled_task_configs SET enabled=0,paused_reason='auth_failed',paused_detail=?,updated_at=? WHERE cred_id=? AND enabled=1`).run(`凭据 ${credId} 认证失败已熔断 (${errorCode})`,now,credId)
     pausedSchedules=Number(res.changes??0)
    }
    return {tripped:true,status:'auth_failed' as CredentialStatus,pausedSchedules}
   }
   tx.prepare('UPDATE ops_credentials SET failure_count=?,last_error_code=?,updated_at=? WHERE cred_id=?').run(nextCount,errorCode,now,credId)
   return {tripped:false,status:'ok' as CredentialStatus,pausedSchedules:0}
  })
 }

 /**
  * Update credential secret and run single-node verification before clearing circuit breaker.
  */
 async recoverCredential(credId:string,newSecret:string,verifyFn:()=>Promise<boolean>):Promise<{ok:boolean;resumedSchedules:number}>{
  const now=this.now()
  const sealed=sealCredential(this.home,credId,{secret:newSecret})
  this.db.writeTx(tx=>{
   tx.prepare('UPDATE ops_credentials SET secret_ciphertext=?,revision=revision+1,updated_at=? WHERE cred_id=?').run(sealed,now,credId)
  })
  const verified=await verifyFn()
  if(!verified){
   this.db.writeTx(tx=>{
    tx.prepare("UPDATE ops_credentials SET status='auth_failed',last_error_code='verify_failed',updated_at=? WHERE cred_id=?").run(this.now(),credId)
   })
   return {ok:false,resumedSchedules:0}
  }
  const resumedSchedules=this.db.writeTx(tx=>{
   tx.prepare("UPDATE ops_credentials SET status='ok',failure_count=0,last_error_code=NULL,last_verified_at=?,updated_at=? WHERE cred_id=?").run(this.now(),this.now(),credId)
   if(tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scheduled_task_configs'").get()){
    const res=tx.prepare("UPDATE scheduled_task_configs SET enabled=1,paused_reason=NULL,paused_detail=NULL,updated_at=? WHERE cred_id=? AND paused_reason='auth_failed'").run(this.now(),credId)
    return Number(res.changes??0)
   }
   return 0
  })
  return {ok:true,resumedSchedules}
 }

 /** Ephemeral one-time credential slot (SVG 33 "仅本次使用") — lives ONLY in memory, burned on use. */
 storeOnceSecret(input:{taskId:string;channel:CredentialChannel;username:string;secret:string;passphrase?:string;targetRefs:readonly string[];ttlMs?:number}):string{
  const slotId='once_'+randomUUID().replace(/-/g,'').slice(0,12)
  this.ephemeralSlots.set(slotId,{
   slotId,
   taskId:input.taskId,
   channel:input.channel,
   username:input.username,
   secret:input.secret,
   ...(input.passphrase?{passphrase:input.passphrase}:{}),
   targetRefs:[...input.targetRefs],
   expiresAt:this.now()+(input.ttlMs??10*60*1000),
  })
  return slotId
 }

 consumeOnceSecret(slotId:string,targetRef?:string):EphemeralCredentialSlot|undefined{
  const slot=this.ephemeralSlots.get(slotId)
  if(!slot)return undefined
  // Always burn on read or expiry.
  this.ephemeralSlots.delete(slotId)
  if(slot.expiresAt<this.now())return undefined
  if(targetRef&&slot.targetRefs.length>0&&!slot.targetRefs.includes(targetRef)){
   throw new Error('credential_scope_violation')
  }
  return slot
 }

 hasOnceSecret(slotId:string):boolean{
  const slot=this.ephemeralSlots.get(slotId)
  if(!slot)return false
  if(slot.expiresAt<this.now()){this.ephemeralSlots.delete(slotId);return false}
  return true
 }

 /** Drop all in-memory one-time credential slots (e.g., after online DB restore). */
 clearOnceSecrets():void{
  this.ephemeralSlots.clear()
 }
}

/**
 * Single-node SSH authentication check used when recovering a circuit-broken credential
 * (Patch 3 §4.4). Connects with a short timeout and disconnects immediately on success.
 */
export function verifySshCredential(opts:{
 host:string;port?:number;username:string;password?:string;privateKey?:string;passphrase?:string;timeoutMs?:number
}):Promise<boolean>{
 return new Promise(resolve=>{
  const client=new SshClient()
  let settled=false
  const done=(ok:boolean)=>{
   if(settled)return
   settled=true
   try{client.end()}catch{}
   try{client.destroy()}catch{}
   resolve(ok)
  }
  const timer=setTimeout(()=>done(false),opts.timeoutMs??8000)
  client.once('ready',()=>{clearTimeout(timer);done(true)})
  client.once('error',()=>{clearTimeout(timer);done(false)})
  try{
   client.connect({
    host:opts.host,
    port:opts.port??22,
    username:opts.username,
    ...(opts.password?{password:opts.password}:{}),
    ...(opts.privateKey?{privateKey:opts.privateKey}:{}),
    ...(opts.passphrase?{passphrase:opts.passphrase}:{}),
    readyTimeout:opts.timeoutMs??8000,
    tryKeyboard:false,
   })
  }catch{clearTimeout(timer);done(false)}
 })
}

/**
 * Idempotently appends an SSH public key to the remote user's `~/.ssh/authorized_keys`
 * so a password-authenticated node can smoothly transition to keyless SSH.
 */
export function distributeSshPublicKey(opts:{
 host:string;port?:number;username:string;password:string;passphrase?:string;publicKey:string;timeoutMs?:number
}):Promise<{ok:boolean;error?:string}>{
 const pub=opts.publicKey.trim()
 if(!pub||/[\r\n\0]/.test(pub)||!/^(?:ssh-|ecdsa-|sk-)/i.test(pub)){
  return Promise.resolve({ok:false,error:'invalid_ssh_public_key'})
 }
 const b64=Buffer.from(pub+'\n','utf8').toString('base64')
 const cmd=`umask 077 && mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && KEY="$(printf '%s' '${b64}' | base64 -d)" && (grep -qxF "$KEY" ~/.ssh/authorized_keys || printf '%s\\n' "$KEY" >> ~/.ssh/authorized_keys)`
 return new Promise(resolve=>{
  const client=new SshClient()
  let settled=false
  const done=(res:{ok:boolean;error?:string})=>{
   if(settled)return
   settled=true
   try{client.end()}catch{}
   try{client.destroy()}catch{}
   resolve(res)
  }
  const timer=setTimeout(()=>done({ok:false,error:'ssh_timeout'}),opts.timeoutMs??12000)
  client.once('ready',()=>{
   client.exec(cmd,(err,stream)=>{
    if(err){clearTimeout(timer);done({ok:false,error:err.message});return}
    stream.resume()
    stream.on('close',(code:number|null)=>{
     clearTimeout(timer)
     done(code===0?{ok:true}:{ok:false,error:`exit_${code??'unknown'}`})
    })
   })
  })
  client.once('error',err=>{clearTimeout(timer);done({ok:false,error:err.message})})
  try{
   client.connect({
    host:opts.host,
    port:opts.port??22,
    username:opts.username,
    password:opts.password,
    ...(opts.passphrase?{passphrase:opts.passphrase}:{}),
    readyTimeout:opts.timeoutMs??12000,
    tryKeyboard:false,
   })
  }catch(e){clearTimeout(timer);done({ok:false,error:e instanceof Error?e.message:'connect_failed'})}
 })
}
