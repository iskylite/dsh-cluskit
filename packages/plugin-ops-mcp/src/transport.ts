import { spawn } from 'node:child_process'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { open } from 'node:fs/promises'
import { constants, readFileSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import {fetch as proxyFetch,ProxyAgent} from 'undici'
import {systemProxy,sshTunnel,type SystemProxy} from './system-proxy.ts'
import ssh2 from 'ssh2'
import type { Client as SSH, ClientChannel, ConnectConfig } from 'ssh2'
import { Client, SSEClientTransport, StreamableHTTPClientTransport, ReadBuffer, serializeMessage,
 type JSONRPCMessage, type Transport, type FetchLike } from '@modelcontextprotocol/client'
import { previewConfig, type ConnectionConfig, type SshHost } from './config.ts'

const {version: productVersion} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8')) as {version:string}

const fault=(code:string)=>new Error(code)
type SshHop='target'|'jump'
type WireError=Error&{code:string;detail:string}
const lost=new WeakMap<Client,WireError>()
export const lastTransportFailure=(client:Client):WireError|undefined=>lost.get(client)
const cleanText=(message:string,values:Record<string,string>)=>{
 // The client/peer may include auth material in arbitrary message text. Scrub
 // before clipping; never forward stacks, command lines or stderr.
 for(const secret of Object.values(values).filter(Boolean).sort((a,b)=>b.length-a.length))message=message.split(secret).join('[REDACTED]')
 return message.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[REDACTED]')
  .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi,'$1[REDACTED]@')
  .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [REDACTED]')
  .replace(/\b(password|passphrase|token|api[_-]?key|authorization|secret)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1=[REDACTED]')
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,512)
}
/** Only structured, scrubbed details cross the local connection boundary. */
function sshFailure(prefix:string,hop:SshHop,error:unknown,values:Record<string,string>,endpoint:SshHost):WireError{
 const raw=error instanceof Error?error as NodeJS.ErrnoException&{level?:string}:undefined
 const field=(x:unknown)=>typeof x==='string'&&/^[a-z0-9_-]{1,48}$/i.test(x)&&cleanText(x,values)===x?x:undefined
 const code=field(raw?.code),level=field(raw?.level)
 const reason=code??(level==='client-authentication'?'AUTHENTICATION':level==='client-timeout'?'ETIMEDOUT':level??'SSH_ERROR')
 const key=prefix==='ssh_transport_failed'?prefix+':'+reason:prefix
 const detail=[hop==='jump'?'跳板机 (jump)':'目标机 (target)','host='+cleanText(endpoint.host+':'+endpoint.port,values),code&&'code='+code,level&&'level='+level,raw&&cleanText(raw.message,values)].filter(Boolean).join(' · ')
 return Object.assign(new Error(key+' '+detail),{code:key,detail})
}
const transient=new Set(['CONNECTION_CLOSED','REQUEST_TIMEOUT','ECONNRESET','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT','EPIPE','EAI_AGAIN','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','transport_closed','ssh_transport_closed','transport_not_ready','transport_write_failed'])
/** Preflight only. A transport classification never grants permission to replay a submitted tool call. */
export function isRetryableTransportFailure(error:unknown):boolean{
 if(!(error instanceof Error))return false
 const e=error as Error&{code?:unknown}
 const code=typeof e.code==='string'?e.code:e.message.split(/\s/,1)[0]!
 if(code.startsWith('ssh_transport_failed:'))return transient.has(code.slice('ssh_transport_failed:'.length))||code==='ssh_transport_failed:client-socket'
 if(transient.has(code))return true
 // Fetch uses a generic TypeError with a structured system cause. Never retry
 // application errors just because their free text contains a network word.
 return e instanceof TypeError&&e.cause instanceof Error&&transient.has(String((e.cause as NodeJS.ErrnoException).code))
}
const fingerprint=(key:Buffer)=>'SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,'')
function matchHost(pattern:string,host:string):boolean{
 if(pattern.startsWith('|1|')){
  const parts=pattern.split('|')
  if(parts.length!==4)return false
  const expected=Buffer.from(parts[3]!,'base64'),key=Buffer.from(parts[2]!,'base64')
  const actual=createHmac('sha1',key).update(host).digest()
  return key.length===20&&actual.length===expected.length&&timingSafeEqual(actual,expected)
 }
 const regex=pattern.split('').map(c=>c==='*'?'.*':c==='?'?'.':/[A-Za-z0-9_:-]/.test(c)?c:'\\'+c).join('')
 return new RegExp('^'+regex+'$','i').test(host)
}
export async function verifySshHostKey(host:SshHost):Promise<(raw:Buffer)=>boolean>{
 return verifier(host)
}
async function verifier(host:SshHost):Promise<(raw:Buffer)=>boolean>{
 if(host.fingerprint)return raw=>fingerprint(raw)===host.fingerprint
 // Only an explicit, stored hostKeyCheck:false skips host-key evidence; a missing
 // trust basis still fails closed before any socket or credential is used.
 if(host.hostKeyCheck===false)return ()=>true
 if(!host.knownHosts)throw fault('ssh_host_key_untrusted')
 const file=await open(host.knownHosts,constants.O_RDONLY|constants.O_NONBLOCK)
 let text:string
 try{const stat=await file.stat();if(!stat.isFile()||stat.size>4*1024*1024)throw fault('ssh_host_key_untrusted');text=await file.readFile('utf8')}finally{await file.close()}
 const label=host.port===22?host.host:'['+host.host+']:'+host.port
 const trusted=new Set<string>(),revoked=new Set<string>()
 for(const line of text.split(/\r?\n/)){
  const fields=line.trim().split(/\s+/)
  if(!fields[0]||fields[0].startsWith('#'))continue
  const marker=fields[0].startsWith('@')?fields.shift():''
  if(marker&&marker!=='@revoked')continue // CA records are never raw-key trust anchors.
  const [patterns,algorithm,base64]=fields;if(!patterns||!algorithm||!base64)continue
  const names=patterns.split(',')
  if(names.some(p=>p.startsWith('!')&&matchHost(p.slice(1),label))||!names.some(p=>!p.startsWith('!')&&matchHost(p,label)))continue
  const raw=Buffer.from(base64,'base64')
  if(raw.length<5||raw.readUInt32BE(0)!==Buffer.byteLength(algorithm)||raw.toString('utf8',4,4+algorithm.length)!==algorithm)continue
  ;(marker==='@revoked'?revoked:trusted).add(fingerprint(raw))
 }
 return raw=>{const fp=fingerprint(raw);return !revoked.has(fp)&&trusted.has(fp)}
}
const quote=(s:string)=>"'"+s.replace(/'/g,"'\"'\"'")+"'"
// Diagnostic state contains only local labels and status numbers, never peer output.
export interface CheckProgress {stage:string;httpStatus?:number;exitCode?:number;systemCode?:string}
function recordSystemCode(progress:CheckProgress,error:unknown){
 const code=(error as NodeJS.ErrnoException|undefined)?.code
 if(code&&/^(ENOENT|EACCES|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT)$/.test(code))progress.systemCode=code
}
type Pipe={reader:Readable;writer:Writable}
/** One MCP stream per subprocess or SSH exec; SSH credentials never enter argv, PTY, stderr or agent forwarding. */
class PipeTransport implements Transport {
 onmessage?:Transport['onmessage'];onclose?:()=>void;onerror?:(e:Error)=>void
 private readonly cancels:Array<()=>void>=[]
 private closed=false
 private pipe?:Pipe
 constructor(private readonly config:Extract<ConnectionConfig,{transport:'stdio'|'ssh_stdio'}>,private readonly values:Record<string,string>,private readonly onFailure:(e:WireError)=>void,private readonly progress:CheckProgress,private readonly proxy?:SystemProxy){}
 private alive(){if(this.closed)throw fault('transport_closed')}
 private async dial(h:SshHost,role:'target'|'jump',sock?:Readable):Promise<SSH>{
  const name=role==='jump'?'跳板机':'目标机'
  this.progress.stage=name+(h.hostKeyCheck===false?' SSH 连接准备':' SSH 主机校验准备')
  let verify:(raw:Buffer)=>boolean
  try{verify=await verifier(h)}catch(e){throw sshFailure('ssh_host_key_untrusted',role,e,this.values,h)}
  this.alive()
  this.progress.stage=name+' SSH 客户端初始化'
  let ssh:SSH
  try{ssh=new ssh2.Client()}catch{
   // Constructor errors are local runtime failures; never expose their raw messages.
   throw fault('ssh_client_init_failed')
  }
  this.cancels.push(()=>ssh.destroy())
  this.progress.stage=name+' SSH 凭据准备'
  const auth:ConnectConfig={}
  if(h.auth==='password'){const p=this.values[role+'Password'];if(!p)throw fault('credential_unavailable');auth.password=p}
  else if(h.auth==='private_key'){const k=this.values[role+'PrivateKey'];if(!k)throw fault('credential_unavailable');auth.privateKey=k;const p=this.values[role+'Passphrase'];if(p)auth.passphrase=p}
  else{const sock=process.env.SSH_AUTH_SOCK;if(!sock)throw fault('ssh_agent_unavailable');auth.agent=sock}
  if(!sock&&this.proxy){
   const stop=new AbortController()
   this.cancels.push(()=>stop.abort())
   this.progress.stage='通过系统代理连接'+name
   const tunnel=await sshTunnel(this.proxy.https,h,stop.signal)
   if(this.closed){tunnel.destroy();throw fault('transport_closed')}
   this.cancels.push(()=>tunnel.destroy())
   sock=tunnel
  }
  this.progress.stage=name+' SSH 连接'
  ssh.once('connect',()=>{this.progress.stage=name+' SSH 握手'})
  ssh.once('handshake',()=>{this.progress.stage=name+' SSH 认证'})
   let mismatch=false
   return new Promise((resolve,reject)=>{
    ssh.on('error',err=>{const e=sshFailure(mismatch?'ssh_host_key_untrusted':'ssh_transport_failed',role,err,this.values,h);this.onFailure(e);reject(e);this.onerror?.(e)})
    ssh.once('close',()=>{const e=sshFailure('ssh_transport_closed',role,undefined,this.values,h);if(!this.closed)this.onFailure(e);reject(e);void this.close()})
    ssh.once('ready',()=>resolve(ssh))
    try{
     ssh.connect({...auth,host:h.host,port:h.port,username:h.username,...(sock?{sock}:{}),agentForward:false,readyTimeout:30000,keepaliveInterval:15000,keepaliveCountMax:3,
      hostVerifier:(raw:Buffer)=>{
       const ok=verify(raw)
       if(!ok){mismatch=true;this.progress.stage=name+' SSH 主机校验'}
       return ok
      }})
   }catch(e){
    if(h.auth==='private_key'&&e instanceof Error&&e.message.startsWith('Cannot parse privateKey')){
     this.progress.stage=name+' SSH 凭据准备'
     reject(fault('ssh_private_key_invalid'))
    }else reject(sshFailure('ssh_transport_failed',role,e,this.values,h))
   }
  })
 }
 async start(){
  this.alive()
  const c=this.config
  if(c.transport==='stdio'){
    this.progress.stage='启动本地 MCP 程序'
    const env:NodeJS.ProcessEnv=Object.create(null);env.NODE_V8_COVERAGE=undefined;for(const k of c.env){const v=this.values[k];if(v===undefined)throw fault('credential_unavailable');env[k]=v}
    // Only the explicit proxy option extends the owner's environment allowlist.
    if(this.proxy)Object.assign(env,{HTTP_PROXY:this.proxy.http,http_proxy:this.proxy.http,HTTPS_PROXY:this.proxy.https,https_proxy:this.proxy.https})
    const child=spawn(c.command,c.args,{env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']})
    this.cancels.push(()=>{child.stdin.destroy();child.stdout.destroy();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')})
    child.once('exit',code=>{if(typeof code==='number')this.progress.exitCode=code})
    child.once('close',()=>void this.close());child.on('error',e=>{recordSystemCode(this.progress,e);this.onerror?.(fault('stdio_transport_failed'))})
    this.pipe={reader:child.stdout,writer:child.stdin}
    await new Promise<void>((ok,no)=>{child.once('spawn',ok);child.once('error',()=>no(fault('stdio_start_failed')))})
  }else{
    const dialOnce=async()=>{
      let socket:ClientChannel|undefined
      if(c.jump){
        const jump=await this.dial(c.jump,'jump');this.alive()
        this.progress.stage='SSH 跳板转发'
        socket=await new Promise<ClientChannel>((ok,no)=>jump.forwardOut('127.0.0.1',0,c.target.host,c.target.port,(err,channel)=>err?no(sshFailure('ssh_jump_forward_failed','jump',err,this.values,c.jump!)):ok(channel)))
      }
      const remote=await this.dial(c.target,'target',socket);this.alive()
      return remote
    }
    let remote:SSH
    try{
      remote=await dialOnce()
    }catch(e){
      const retryable=e instanceof Error&&/^ssh_transport_(?:closed|failed:(?:ECONNRESET|EPIPE|client-socket|protocol|handshake))$/.test(e.message)
      if(!retryable||this.closed)throw e
      this.progress.stage='SSH 握手瞬断，正在重连'
      remote=await dialOnce()
    }
    const cmd=[c.command,...c.args].map(quote).join(' ')
    this.progress.stage='启动远端 MCP 程序'
    const channel=await new Promise<ClientChannel>((ok,no)=>remote.exec(cmd,{pty:false},(err,stream)=>err?no(sshFailure('remote_command_failed','target',err,this.values,c.target)):ok(stream)))
    channel.once('exit',code=>{if(typeof code==='number')this.progress.exitCode=code})
    channel.stderr.resume();channel.on('close',()=>void this.close())
    this.pipe={reader:channel,writer:channel}
  }
  this.alive()
  this.progress.stage='MCP 初始化握手'
  const reader=new ReadBuffer({maxBufferSize:128*1024*1024})
  const failed=()=>{this.onerror?.(fault('invalid_mcp_stream'));void this.close()}
  this.pipe.reader.on('error',failed);this.pipe.writer.on('error',failed)
  this.pipe.reader.on('end',()=>void this.close())
  this.pipe.reader.on('data',(chunk:Buffer)=>{try{reader.append(chunk);for(let m=reader.readMessage();m;m=reader.readMessage())this.onmessage?.(m)}catch{failed()}})
 }
 async send(message:JSONRPCMessage){this.alive();const writer=this.pipe?.writer;if(!writer)throw fault('transport_not_ready')
  return new Promise<void>((ok,no)=>writer.write(serializeMessage(message),err=>err?no(fault('transport_write_failed')):ok()))}
 async close(){if(this.closed)return;this.closed=true;for(const fn of this.cancels.splice(0).reverse())fn();this.onclose?.()}
}
function httpTransport(c:Extract<ConnectionConfig,{url:string}>,values:Record<string,string>,progress:CheckProgress,proxy?:SystemProxy):Transport{
 progress.stage=c.transport==='http_sse'?'SSE 连接':'HTTP 连接'
 const url=new URL(c.url),token=c.bearerRef?values[c.bearerRef==='stored'?'bearer':c.bearerRef.slice(4)]:undefined
 if(c.bearerRef&&!token)throw fault('credential_unavailable')
 const dispatcher=proxy?new ProxyAgent({uri:url.protocol==='https:'?proxy.https:proxy.http,proxyTunnel:true}):undefined
 const safeFetch:FetchLike=async(dest,init)=>{
   const next=new URL(dest);if(next.origin!==url.origin||next.username||next.password)throw fault('http_endpoint_changed')
   const headers=new Headers(init?.headers);headers.delete('Authorization');if(token)headers.set('Authorization','Bearer '+token)
   try{
    delete progress.systemCode
    delete progress.httpStatus
    // Keep the dispatcher and fetch on the same undici ABI (Node can bundle an older major).
    // MCP uses JSON text bodies and Web streams; the DOM and undici declarations differ for Blob and Headers iterators.
    const request=dispatcher?proxyFetch as unknown as FetchLike:fetch
    const response=await request(next,{...init,headers,redirect:'error',credentials:'omit',...(dispatcher?{dispatcher}:{})})
    if(response.ok)progress.stage='MCP 初始化握手'
    else progress.httpStatus=response.status
    return response
   }
   catch(e){
    recordSystemCode(progress,e instanceof Error?e.cause:e)
    if(dispatcher&&!init?.signal?.aborted)throw fault('system_proxy_failed')
    throw e
   }
 }
 const transport=c.transport==='http_sse'?new SSEClientTransport(url,{fetch:safeFetch}):
  new StreamableHTTPClientTransport(url,{fetch:safeFetch,onInsufficientScope:'throw',reconnectionOptions:{maxRetries:0,initialReconnectionDelay:0,maxReconnectionDelay:0,reconnectionDelayGrowFactor:1}})
 if(dispatcher){
  const close=transport.close.bind(transport)
  transport.close=async()=>{try{await close()}finally{await dispatcher.destroy()}}
 }
 return transport
}

/** The parent provides the remaining absolute deadline. Aborting handshake tears down partially connected resources. */
export async function openClient(config:ConnectionConfig,secrets:Record<string,string>,signal:AbortSignal,onListChanged:()=>void,progress:CheckProgress={stage:'检查配置'}):Promise<Client>{
 const {config:c}=previewConfig(config)
 signal.throwIfAborted()
 if(c.useSystemProxy)progress.stage='读取系统代理'
 const proxy=c.useSystemProxy?await systemProxy(signal):undefined
 signal.throwIfAborted()
 const client=new Client({name:'cluskit-ops-gateway',version:productVersion},{capabilities:{},versionNegotiation:{mode:'auto'},inputRequired:{autoFulfill:false}})
 client.setNotificationHandler('notifications/tools/list_changed',()=>onListChanged())
 const t=c.transport==='stdio'||c.transport==='ssh_stdio'?new PipeTransport(c,secrets,e=>{if(!lost.has(client))lost.set(client,e)},progress,proxy):httpTransport(c,secrets,progress,proxy)
 let rejectAbort:(e:Error)=>void
 const interrupted=new Promise<never>((_,no)=>{rejectAbort=no})
 const abort=()=>{rejectAbort(fault('connection_aborted'));void t.close().catch(()=>{})}
 signal.addEventListener('abort',abort,{once:true})
 try{await Promise.race([client.connect(t,{timeout:30000,signal}),interrupted]);signal.throwIfAborted();return client}
 catch(e){await t.close().catch(()=>{});throw e}
 finally{signal.removeEventListener('abort',abort)}
}
