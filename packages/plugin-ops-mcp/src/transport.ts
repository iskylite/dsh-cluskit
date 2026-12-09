import { spawn } from 'node:child_process'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { open } from 'node:fs/promises'
import { constants, readFileSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import ssh2 from 'ssh2'
import type { Client as SSH, ClientChannel, ConnectConfig } from 'ssh2'
import { Client, SSEClientTransport, StreamableHTTPClientTransport, ReadBuffer, serializeMessage,
 type JSONRPCMessage, type Transport, type FetchLike } from '@modelcontextprotocol/client'
import { previewConfig, type ConnectionConfig, type SshHost } from './config.ts'

const {version: productVersion} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8')) as {version:string}

const fault=(code:string)=>new Error(code)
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
type Pipe={reader:Readable;writer:Writable}
/** One MCP stream per subprocess or SSH exec; SSH credentials never enter argv, PTY, stderr or agent forwarding. */
class PipeTransport implements Transport {
 onmessage?:Transport['onmessage'];onclose?:()=>void;onerror?:(e:Error)=>void
 private readonly cancels:Array<()=>void>=[]
 private closed=false
 private pipe?:Pipe
 constructor(private readonly config:Extract<ConnectionConfig,{transport:'stdio'|'ssh_stdio'}>,private readonly values:Record<string,string>){}
 private alive(){if(this.closed)throw fault('transport_closed')}
 private async dial(h:SshHost,role:'target'|'jump',sock?:ClientChannel):Promise<SSH>{
  const verify=await verifier(h);this.alive()
  const ssh=new ssh2.Client();this.cancels.push(()=>ssh.destroy())
  const auth:ConnectConfig={}
  if(h.auth==='password'){const p=this.values[role+'Password'];if(!p)throw fault('credential_unavailable');auth.password=p}
  else if(h.auth==='private_key'){const k=this.values[role+'PrivateKey'];if(!k)throw fault('credential_unavailable');auth.privateKey=k;const p=this.values[role+'Passphrase'];if(p)auth.passphrase=p}
  else{const sock=process.env.SSH_AUTH_SOCK;if(!sock)throw fault('credential_unavailable');auth.agent=sock}
  let mismatch=false
  return new Promise((resolve,reject)=>{
   ssh.on('error',()=>{const e=fault(mismatch?'ssh_host_key_untrusted':'ssh_transport_failed');reject(e);this.onerror?.(e)})
   ssh.once('close',()=>{reject(fault('ssh_transport_closed'));void this.close()})
   ssh.once('ready',()=>resolve(ssh))
   ssh.connect({...auth,host:h.host,port:h.port,username:h.username,...(sock?{sock}:{}),agentForward:false,readyTimeout:12000,
    hostVerifier:(raw:Buffer)=>{const ok=verify(raw);if(!ok)mismatch=true;return ok}})
  })
 }
 async start(){
  this.alive()
  const c=this.config
  if(c.transport==='stdio'){
    const env:NodeJS.ProcessEnv=Object.create(null);env.NODE_V8_COVERAGE=undefined;for(const k of c.env){const v=this.values[k];if(v===undefined)throw fault('credential_unavailable');env[k]=v}
    // SDK stdio would silently inherit HOME, USER, PATH, etc. Here the owner's allowlist is exact.
    const child=spawn(c.command,c.args,{env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']})
    this.cancels.push(()=>{child.stdin.destroy();child.stdout.destroy();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')})
    child.once('close',()=>void this.close());child.on('error',()=>this.onerror?.(fault('stdio_transport_failed')))
    this.pipe={reader:child.stdout,writer:child.stdin}
    await new Promise<void>((ok,no)=>{child.once('spawn',ok);child.once('error',()=>no(fault('stdio_start_failed')))})
  }else{
    let socket:ClientChannel|undefined
    if(c.jump){
      const jump=await this.dial(c.jump,'jump');this.alive()
      socket=await new Promise<ClientChannel>((ok,no)=>jump.forwardOut('127.0.0.1',0,c.target.host,c.target.port,(err,channel)=>err?no(fault('ssh_jump_forward_failed')):ok(channel)))
    }
    const remote=await this.dial(c.target,'target',socket);this.alive()
    const cmd=[c.command,...c.args].map(quote).join(' ')
    const channel=await new Promise<ClientChannel>((ok,no)=>remote.exec(cmd,{pty:false},(err,stream)=>err?no(fault('remote_command_failed')):ok(stream)))
    channel.stderr.resume();channel.on('close',()=>void this.close())
    this.pipe={reader:channel,writer:channel}
  }
  this.alive()
  const reader=new ReadBuffer({maxBufferSize:4*1024*1024})
  const failed=()=>{this.onerror?.(fault('invalid_mcp_stream'));void this.close()}
  this.pipe.reader.on('error',failed);this.pipe.writer.on('error',failed)
  this.pipe.reader.on('end',()=>void this.close())
  this.pipe.reader.on('data',(chunk:Buffer)=>{try{reader.append(chunk);for(let m=reader.readMessage();m;m=reader.readMessage())this.onmessage?.(m)}catch{failed()}})
 }
 async send(message:JSONRPCMessage){this.alive();const writer=this.pipe?.writer;if(!writer)throw fault('transport_not_ready')
  return new Promise<void>((ok,no)=>writer.write(serializeMessage(message),err=>err?no(fault('transport_write_failed')):ok()))}
 async close(){if(this.closed)return;this.closed=true;for(const fn of this.cancels.splice(0).reverse())fn();this.onclose?.()}
}
function httpTransport(c:Extract<ConnectionConfig,{url:string}>,values:Record<string,string>):Transport{
 const url=new URL(c.url),token=c.bearerRef?values[c.bearerRef==='stored'?'bearer':c.bearerRef.slice(4)]:undefined
 if(c.bearerRef&&!token)throw fault('credential_unavailable')
 const safeFetch:FetchLike=async(dest,init)=>{
   const next=new URL(dest);if(next.origin!==url.origin||next.username||next.password)throw fault('http_endpoint_changed')
   const headers=new Headers(init?.headers);headers.delete('Authorization');if(token)headers.set('Authorization','Bearer '+token)
   return fetch(next,{...init,headers,redirect:'error',credentials:'omit'})
 }
 return c.transport==='http_sse'?new SSEClientTransport(url,{fetch:safeFetch}):
  new StreamableHTTPClientTransport(url,{fetch:safeFetch,onInsufficientScope:'throw',reconnectionOptions:{maxRetries:0,initialReconnectionDelay:0,maxReconnectionDelay:0,reconnectionDelayGrowFactor:1}})
}

/** The parent provides the remaining absolute deadline. Aborting handshake tears down partially connected resources. */
export async function openClient(config:ConnectionConfig,secrets:Record<string,string>,signal:AbortSignal,onListChanged:()=>void):Promise<Client>{
 const {config:c}=previewConfig(config)
 signal.throwIfAborted()
 const client=new Client({name:'cluskit-ops-gateway',version:productVersion},{capabilities:{},versionNegotiation:{mode:'auto'},inputRequired:{autoFulfill:false}})
 client.setNotificationHandler('notifications/tools/list_changed',()=>onListChanged())
 const t=c.transport==='stdio'||c.transport==='ssh_stdio'?new PipeTransport(c,secrets):httpTransport(c,secrets)
 let rejectAbort:(e:Error)=>void
 const interrupted=new Promise<never>((_,no)=>{rejectAbort=no})
 const abort=()=>{rejectAbort(fault('connection_aborted'));void t.close().catch(()=>{})}
 signal.addEventListener('abort',abort,{once:true})
 try{await Promise.race([client.connect(t,{timeout:12000,signal}),interrupted]);signal.throwIfAborted();return client}
 catch(e){await t.close().catch(()=>{});throw e}
 finally{signal.removeEventListener('abort',abort)}
}
