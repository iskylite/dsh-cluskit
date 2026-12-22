import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {basename,posix} from 'node:path'
import ssh2 from 'ssh2'
import type {Client as SSH, ConnectConfig, SFTPWrapper} from 'ssh2'
import type {ConnectionConfig, SshHost} from './config.ts'
import {verifySshHostKey} from './transport.ts'

export const DEFAULT_STAGING_ROOT='/var/tmp/cluskit-staging'
export const PROGRESS_THROTTLE_MS=200

export interface StageProgressFrame{
 stageId:string
 artifactId?:string
 connectionId:string
 step:'local_hash'|'uploading'|'remote_verify'|'ready'|'dedup_hit'|'failed'|'cancelled'
 transferredBytes:number
 totalBytes:number
 percent:number
 speedBps:number
 etaSec:number|null
 at:number
}

export interface StageLocalFileMeta{
 stageId:string
 artifactId?:string
 connectionId:string
 filename?:string
 stagingRoot?:string
 expectedSha256?:string
 ttlSeconds?:number
}

export interface StageLocalFileResult{
 ok:boolean
 status:'ready'|'dedup_hit'|'failed'|'cancelled'
 remotePath?:string
 stagingRoot:string
 sha256:string
 sizeBytes:number
 dedupHit:boolean
 freeBytesBefore?:number
 requiredBytes?:number
 durationMs:number
 errorCode?:string
 errorDetail?:string
}

/** Injectable adapter so SFTP staging logic is 100% unit-testable without a live SSH daemon. */
export interface SftpStageAdapter{
 checkExistingSha256(remotePath:string):Promise<string|null>
 freeBytes(dir:string):Promise<number|null>
 mkdirP(dir:string):Promise<void>
 uploadFile(localPath:string,partPath:string,sizeBytes:number,signal:AbortSignal|undefined,onBytes:(transferred:number)=>void):Promise<void>
 sha256Remote(remotePath:string):Promise<string|null>
 rename(fromPath:string,toPath:string):Promise<void>
 unlink(path:string):Promise<void>
 close():Promise<void>
}

export function sanitizeStagingFilename(raw:string):string{
 const base=basename(raw.replace(/\\/g,'/')).replace(/[\u0000-\u001f\u007f]+/g,'').replace(/[^A-Za-z0-9._-]/g,'_')
 return base&&base!=='.'&&base!=='..'?base.slice(0,180):'artifact.bin'
}

export async function computeLocalFileSha256(localPath:string,signal?:AbortSignal):Promise<{sha256:string;sizeBytes:number}>{
 const info=await stat(localPath)
 if(!info.isFile())throw Object.assign(new Error('assistant_attachment_invalid_path'),{code:'assistant_attachment_invalid_path'})
 const hasher=createHash('sha256')
 const stream=createReadStream(localPath)
 let sizeBytes=0
 for await(const chunk of stream){
  signal?.throwIfAborted()
  const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
  sizeBytes+=buf.byteLength
  hasher.update(buf)
 }
 return {sha256:hasher.digest('hex'),sizeBytes}
}

const shQuote=(s:string)=>"'"+s.replace(/'/g,"'\"'\"'")+"'"

function execRemoteText(ssh:SSH,command:string,signal?:AbortSignal):Promise<{code:number;stdout:string}>{
 return new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(signal.reason??new Error('aborted'))
  const onAbort=()=>{try{ssh.end()}catch{};reject(signal?.reason??new Error('aborted'))}
  signal?.addEventListener('abort',onAbort,{once:true})
  ssh.exec(command,{pty:false},(err,channel)=>{
   if(err){signal?.removeEventListener('abort',onAbort);return reject(err)}
   let stdout=''
   channel.on('data',(d:Buffer)=>{stdout+=d.toString('utf8')})
   channel.stderr.resume()
   channel.on('close',(code:number|null)=>{
    signal?.removeEventListener('abort',onAbort)
    resolve({code:code??-1,stdout:stdout.trim()})
   })
  })
 })
}

async function dialSshHost(h:SshHost,role:'target'|'jump',secrets:Record<string,string>,sock?:NodeJS.ReadableStream):Promise<SSH>{
 const verify=await verifySshHostKey(h)
 const ssh=new ssh2.Client()
 const auth:ConnectConfig={}
 if(h.auth==='password'){
  const p=secrets[role+'Password']
  if(!p)throw Object.assign(new Error('credential_unavailable'),{code:'credential_unavailable'})
  auth.password=p
 }else if(h.auth==='private_key'){
  const k=secrets[role+'PrivateKey']
  if(!k)throw Object.assign(new Error('credential_unavailable'),{code:'credential_unavailable'})
  auth.privateKey=k
  const pass=secrets[role+'Passphrase']
  if(pass)auth.passphrase=pass
 }else{
  const agent=process.env.SSH_AUTH_SOCK
  if(!agent)throw Object.assign(new Error('ssh_agent_unavailable'),{code:'ssh_agent_unavailable'})
  auth.agent=agent
 }
 return new Promise((resolve,reject)=>{
  let mismatch=false
  ssh.once('error',err=>reject(Object.assign(new Error(mismatch?'ssh_host_key_untrusted':'ssh_transport_failed'),{code:mismatch?'ssh_host_key_untrusted':'ssh_transport_failed',cause:err})))
  ssh.once('ready',()=>resolve(ssh))
  ssh.connect({
   ...auth,
   host:h.host,
   port:h.port,
   username:h.username,
   ...(sock?{sock:sock as never}:{}),
   agentForward:false,
   readyTimeout:30_000,
   hostVerifier:(raw:Buffer)=>{
    const ok=verify(raw)
    if(!ok)mismatch=true
    return ok
   },
  })
 })
}

async function openRealSftpAdapter(config:Extract<ConnectionConfig,{transport:'ssh_stdio'}>,secrets:Record<string,string>,signal?:AbortSignal):Promise<SftpStageAdapter>{
 let jump:SSH|undefined
 let target:SSH
 if(config.jump){
  jump=await dialSshHost(config.jump,'jump',secrets)
  const forwarded=await new Promise<NodeJS.ReadableStream>((resolve,reject)=>{
   jump!.forwardOut('127.0.0.1',0,config.target.host,config.target.port,(err,stream)=>{
    if(err)reject(Object.assign(new Error('ssh_jump_forward_failed'),{code:'ssh_jump_forward_failed',cause:err}))
    else resolve(stream)
   })
  })
  target=await dialSshHost(config.target,'target',secrets,forwarded)
 }else{
  target=await dialSshHost(config.target,'target',secrets)
 }
 const sftp=await new Promise<SFTPWrapper>((resolve,reject)=>{
  target.sftp((err,s)=>{if(err)reject(err);else resolve(s)})
 })
 const parseSha=(text:string)=>{
  const m=text.match(/^([a-f0-9]{64})\b/i)
  return m?m[1]!.toLowerCase():null
 }
 return {
  async checkExistingSha256(remotePath){
   const r=await execRemoteText(target,`test -f ${shQuote(remotePath)} && sha256sum ${shQuote(remotePath)} || true`,signal)
   return r.code===0?parseSha(r.stdout):null
  },
  async freeBytes(dir){
   // Resolve nearest existing ancestor so df works before first mkdirP.
   const r=await execRemoteText(target,`d=${shQuote(dir)}; while [ ! -d "$d" ] && [ "$d" != "/" ]; do d=$(dirname "$d"); done; df -Pk "$d" | awk 'NR==2{print $4}'`,signal)
   if(r.code!==0)return null
   const kb=Number(r.stdout.trim())
   return Number.isFinite(kb)&&kb>=0?kb*1024:null
  },
  async mkdirP(dir){
   const r=await execRemoteText(target,`mkdir -p ${shQuote(dir)}`,signal)
   if(r.code!==0)throw Object.assign(new Error('sftp_mkdir_failed'),{code:'sftp_mkdir_failed'})
  },
  async uploadFile(localPath,partPath,_sizeBytes,sig,onBytes){
   await new Promise<void>((resolve,reject)=>{
    const rs=createReadStream(localPath)
    const ws=sftp.createWriteStream(partPath,{mode:0o600})
    let transferred=0
    let done=false
    const finish=(err?:unknown)=>{
     if(done)return
     done=true
     sig?.removeEventListener('abort',onAbort)
     if(err){try{rs.destroy()}catch{};try{ws.destroy()}catch{};reject(err)}
     else resolve()
    }
    const onAbort=()=>finish(sig?.reason??new Error('aborted'))
    if(sig?.aborted)return onAbort()
    sig?.addEventListener('abort',onAbort,{once:true})
    rs.on('data',(chunk:Buffer|string)=>{
     const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
     transferred+=b.byteLength
     onBytes(transferred)
    })
    rs.on('error',finish)
    ws.on('error',finish)
    ws.on('close',()=>finish())
    rs.pipe(ws)
   })
  },
  async sha256Remote(remotePath){
   const r=await execRemoteText(target,`sha256sum ${shQuote(remotePath)}`,signal)
   return r.code===0?parseSha(r.stdout):null
  },
  async rename(fromPath,toPath){
   await new Promise<void>((resolve,reject)=>sftp.rename(fromPath,toPath,err=>err?reject(err):resolve()))
  },
  async unlink(path){
   await new Promise<void>(resolve=>sftp.unlink(path,()=>resolve()))
  },
  async close(){
   try{target.end()}catch{}
   try{jump?.end()}catch{}
  },
 }
}

/**
 * Control-plane / Data-plane separated local file staging for remote MCPs.
 * - `ssh_stdio`: reuses ssh2 + jump host forwardOut + hostVerifier + SFTP:
 *   1. Local SHA256
 *   2. Remote same-hash instant dedup hit
 *   3. `df` preflight >= 2 * sizeBytes
 *   4. Stream write to `.part` with 200ms throttled progress frames
 *   5. Remote `sha256sum` verify + atomic `rename`
 * - `stdio`: validates path and returns controlled read-only local path
 * - `streamable_http` / `http_sse`: returns `mcp_staging_unsupported` unless companion upload configured
 */
export async function stageLocalFile(input:{
 config:ConnectionConfig
 secrets?:Record<string,string>
 localFilePath:string
 meta:StageLocalFileMeta
 signal?:AbortSignal
 onProgress?:(frame:StageProgressFrame)=>void
 adapterOverride?:SftpStageAdapter
 companionUpload?:(localPath:string,meta:StageLocalFileMeta,signal?:AbortSignal,onProgress?:(frame:StageProgressFrame)=>void)=>Promise<StageLocalFileResult>
}):Promise<StageLocalFileResult>{
 const startedAt=Date.now()
 const stagingRoot=(input.meta.stagingRoot||DEFAULT_STAGING_ROOT).replace(/\/+$/,'')||DEFAULT_STAGING_ROOT
 const safeName=sanitizeStagingFilename(input.meta.filename||input.localFilePath)

 const emit=(step:StageProgressFrame['step'],transferred:number,total:number,speedBps=0,etaSec:number|null=null)=>{
  if(!input.onProgress)return
  const percent=total>0?Math.min(100,Math.round((transferred/total)*100)):step==='ready'||step==='dedup_hit'?100:0
  input.onProgress({
   stageId:input.meta.stageId,
   ...(input.meta.artifactId?{artifactId:input.meta.artifactId}:{}),
   connectionId:input.meta.connectionId,
   step,
   transferredBytes:transferred,
   totalBytes:total,
   percent,
   speedBps,
   etaSec,
   at:Date.now(),
  })
 }

 // Step 1: Local validation & SHA256
 emit('local_hash',0,0)
 let sha256:string,sizeBytes:number
 try{
  const computed=await computeLocalFileSha256(input.localFilePath,input.signal)
  sha256=computed.sha256
  sizeBytes=computed.sizeBytes
  if(input.meta.expectedSha256&&input.meta.expectedSha256.toLowerCase()!==sha256){
   return {ok:false,status:'failed',stagingRoot,sha256,sizeBytes,dedupHit:false,durationMs:Date.now()-startedAt,errorCode:'sftp_checksum_mismatch',errorDetail:'本地文件 SHA256 与登记值不一致'}
  }
 }catch(err){
  if(input.signal?.aborted){
   emit('cancelled',0,0)
   return {ok:false,status:'cancelled',stagingRoot,sha256:'',sizeBytes:0,dedupHit:false,durationMs:Date.now()-startedAt,errorCode:'cancelled'}
  }
  const code=(err as {code?:string})?.code||'assistant_attachment_invalid_path'
  return {ok:false,status:'failed',stagingRoot,sha256:'',sizeBytes:0,dedupHit:false,durationMs:Date.now()-startedAt,errorCode:code,errorDetail:err instanceof Error?err.message:String(err)}
 }

 // Local stdio MCP: return controlled local path directly
 if(input.config.transport==='stdio'){
  emit('ready',sizeBytes,sizeBytes)
  return {ok:true,status:'ready',remotePath:input.localFilePath,stagingRoot,sha256,sizeBytes,dedupHit:false,durationMs:Date.now()-startedAt}
 }

 // HTTP transports: companion upload hook or clear guidance
 if(input.config.transport==='streamable_http'||input.config.transport==='http_sse'){
  if(input.companionUpload)return input.companionUpload(input.localFilePath,input.meta,input.signal,input.onProgress)
  return {
   ok:false,
   status:'failed',
   stagingRoot,
   sha256,
   sizeBytes,
   dedupHit:false,
   durationMs:Date.now()-startedAt,
   errorCode:'mcp_staging_unsupported',
   errorDetail:'当前 HTTP/SSE MCP 未配置伴生上传端点或制品库 URL，请改用 SSH MCP 或手动提供远端路径/制品库 URL。',
  }
 }

 // ssh_stdio primary path
 const targetDir=posix.join(stagingRoot,sha256)
 const remotePath=posix.join(targetDir,safeName)
 const partPath=`${remotePath}.part`
 let adapter:SftpStageAdapter|undefined
 let partCreated=false
 try{
  const sshConfig=input.config as Extract<ConnectionConfig,{transport:'ssh_stdio'}>
  adapter=input.adapterOverride??await openRealSftpAdapter(sshConfig,input.secrets??{},input.signal)
  // Dedup check: same hash already verified on remote -> instant hit!
  const existingSha=await adapter.checkExistingSha256(remotePath)
  if(existingSha&&existingSha.toLowerCase()===sha256){
   emit('dedup_hit',sizeBytes,sizeBytes)
   return {ok:true,status:'dedup_hit',remotePath,stagingRoot,sha256,sizeBytes,dedupHit:true,durationMs:Date.now()-startedAt}
  }
  // Disk space preflight: require >= 2 * sizeBytes
  const requiredBytes=sizeBytes*2
  const availBytes=await adapter.freeBytes(stagingRoot)
  if(availBytes!==null&&availBytes<requiredBytes){
   emit('failed',0,sizeBytes)
   return {
    ok:false,
    status:'failed',
    stagingRoot,
    sha256,
    sizeBytes,
    dedupHit:false,
    freeBytesBefore:availBytes,
    requiredBytes,
    durationMs:Date.now()-startedAt,
    errorCode:'sftp_space_insufficient',
    errorDetail:`需 ${requiredBytes} B，${stagingRoot} 仅剩 ${availBytes} B`,
   }
  }

  await adapter.mkdirP(targetDir)
  partCreated=true
  let lastEmitAt=0
  let uploadStartedAt=Date.now()
  emit('uploading',0,sizeBytes,0,null)
  await adapter.uploadFile(input.localFilePath,partPath,sizeBytes,input.signal,transferred=>{
   const now=Date.now()
   if(now-lastEmitAt<PROGRESS_THROTTLE_MS&&transferred<sizeBytes)return
   lastEmitAt=now
   const elapsedSec=Math.max(0.05,(now-uploadStartedAt)/1000)
   const speedBps=Math.round(transferred/elapsedSec)
   const remaining=Math.max(0,sizeBytes-transferred)
   const etaSec=speedBps>0?Math.ceil(remaining/speedBps):null
   emit('uploading',transferred,sizeBytes,speedBps,etaSec)
  })

  // Step 3: Verify remote SHA256 on `.part`, then atomic rename
  emit('remote_verify',sizeBytes,sizeBytes)
  const remoteSha=await adapter.sha256Remote(partPath)
  if(!remoteSha||remoteSha.toLowerCase()!==sha256){
   await adapter.unlink(partPath)
   partCreated=false
   emit('failed',sizeBytes,sizeBytes)
   return {
    ok:false,
    status:'failed',
    stagingRoot,
    sha256,
    sizeBytes,
    dedupHit:false,
    durationMs:Date.now()-startedAt,
    errorCode:'sftp_checksum_mismatch',
    errorDetail:`远端校验失败：期望 ${sha256.slice(0,12)}，实际 ${(remoteSha??'null').slice(0,12)}`,
   }
  }
  await adapter.rename(partPath,remotePath)
  partCreated=false
  emit('ready',sizeBytes,sizeBytes)
  return {
   ok:true,
   status:'ready',
   remotePath,
   stagingRoot,
   sha256,
   sizeBytes,
   dedupHit:false,
   ...(availBytes!==null?{freeBytesBefore:availBytes}:{}),
   requiredBytes,
   durationMs:Date.now()-startedAt,
  }
 }catch(err){
  if(partCreated&&adapter){await adapter.unlink(partPath).catch(()=>{})}
  if(input.signal?.aborted){
   emit('cancelled',0,sizeBytes)
   return {ok:false,status:'cancelled',stagingRoot,sha256,sizeBytes,dedupHit:false,durationMs:Date.now()-startedAt,errorCode:'cancelled'}
  }
  const code=(err as {code?:string})?.code||'ssh_transport_failed'
  emit('failed',0,sizeBytes)
  return {ok:false,status:'failed',stagingRoot,sha256,sizeBytes,dedupHit:false,durationMs:Date.now()-startedAt,errorCode:code,errorDetail:err instanceof Error?err.message:String(err)}
 }finally{
  await adapter?.close().catch(()=>{})
 }
}
