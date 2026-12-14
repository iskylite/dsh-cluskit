import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openClient, isRetryableTransportFailure } from '../packages/plugin-ops-mcp/src/transport.ts'
import { previewConfig,resolveSecrets,validateStoredSecrets } from '../packages/plugin-ops-mcp/src/config.ts'
const peer=fileURLToPath(new URL('./fixtures/m4-transport-peer.mjs',import.meta.url))
const ends:Array<()=>unknown>=[]
afterEach(async()=>{for(const end of ends.splice(0).reverse())await end()})
async function connect(config:unknown,secrets={},ttl=3000){
 const c=previewConfig(config).config
 const cl=await openClient(c,resolveSecrets(c,secrets),AbortSignal.timeout(ttl),()=>{})
 ends.push(()=>cl.close());return cl
}
function key(dir:string,label:string){
 const path=join(dir,label)
 const r=spawnSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path],{encoding:'utf8'})
 if(r.status!==0)throw Error(r.stderr)
 return {key:readFileSync(path,'utf8'),pub:readFileSync(path+'.pub','utf8').split(' ')[1]!}
}
type Peer={port:number;fingerprint:string;stats:{accepted:number;passwords:number;execs:string[];forwarded:number};close:()=>Promise<void>}
async function ssh(){
 const dir=mkdtempSync(join(tmpdir(),'m4-local-ssh-'));ends.push(()=>rmSync(dir,{recursive:true,force:true}))
 const [targetKey,jumpKey,user]=['target','jump','user'].map(l=>key(dir,l)) as [ReturnType<typeof key>,ReturnType<typeof key>,ReturnType<typeof key>]
 const {fixture}=await import(new URL('./fixtures/m4-transport-ssh.mjs',import.meta.url).href) as {fixture:(k:string,p:Buffer,forwardPort?:number)=>Promise<Peer>}
 const a=await fixture(targetKey.key,Buffer.from(user.pub,'base64'));ends.push(a.close)
 const b=await fixture(jumpKey.key,Buffer.from(user.pub,'base64'),a.port);ends.push(b.close)
 const endpoint=(p:Peer)=>({host:'127.0.0.1',port:p.port,username:'tester',auth:'password',fingerprint:p.fingerprint})
 return {dir,a,b,user,targetKey,config:{transport:'ssh_stdio',command:'/demo/system inspect',args:["a'b",'literal arg'],target:endpoint(a),jump:endpoint(b)},secrets:{targetPassword:'disposable',jumpPassword:'disposable'}}
}
describe('M4 offline / isolated transports',()=>{
 it('normalizes only metadata at preview; rejects an untrusted jump, relative path, inline credentials, non-loopback HTTP, credentials in URL and nonselected secret slots',()=>{
  expect(previewConfig({transport:'stdio',command:'/path/does-not-exist',env:['ZZZ_MISSING']}).config).toMatchObject({args:[]})
  expect(()=>previewConfig({transport:'ssh_stdio',command:'/mcp',target:{host:'localhost',auth:'agent',username:'tester',knownHosts:'/not/read'},jump:{host:'jump',username:'tester',auth:'agent'}})).toThrow('ssh_host_key_untrusted')
  for(const bad of [{transport:'stdio',command:'echo'},{transport:'stdio',command:'/abs',env:{TOKEN:'secret'}},{transport:'stdio',command:'/abs',args:['--token=secret']},{transport:'streamable_http',url:'http://example.com/'},{transport:'http_sse',url:'https://host/?token=hidden'},{transport:'http_sse',url:'https://alice@host'}])expect(()=>previewConfig(bad)).toThrow()
  expect(()=>validateStoredSecrets(previewConfig({transport:'streamable_http',url:'https://example.org',bearerRef:'env:TEST'}).config,{bearer:'unused'})).toThrow()
  expect(previewConfig({transport:'ssh_stdio',command:'/mcp',target:{host:'node.example',username:'tester',auth:'agent',hostKeyCheck:false}}).config)
   .toMatchObject({target:{hostKeyCheck:false}})
  expect(()=>previewConfig({transport:'ssh_stdio',command:'/mcp',target:{host:'node.example',username:'tester',auth:'agent',hostKeyCheck:true}})).toThrow('ssh_host_key_untrusted')
 })
 it('dials an explicitly unchecked endpoint without host-key evidence, and only when that opt-out is stored',async()=>{
  const x=await ssh(),{fingerprint:_,...target}=x.config.target
  const cl=await connect({...x.config,target:{...target,hostKeyCheck:false}},x.secrets)
  expect((await cl.listTools()).tools).toEqual([])
  expect(x.a.stats.passwords).toBe(1);expect(x.a.stats.execs).toHaveLength(1)
 })
 it('identifies an invalid private key before dialing an unchecked SSH endpoint',async()=>{
  const target={host:'127.0.0.1',username:'tester',auth:'private_key',hostKeyCheck:false}
  const config=previewConfig({transport:'ssh_stdio',command:'/mcp',target}).config
  const progress={stage:''}
  const result=openClient(config,{targetPrivateKey:'invalid-fixture-only'},AbortSignal.timeout(3000),()=>{},progress)
  await expect(result).rejects.toThrow(/^ssh_private_key_invalid$/)
  expect(progress.stage).toBe('目标机 SSH 凭据准备')
 })
 it('stdio completes initialize / list / call on subprocess with exact argument & environment allowlists',async()=>{
  const c=previewConfig({transport:'stdio',command:process.execPath,args:[peer,'a b','literal;test'],env:['APP_TOKEN']}).config
  const cl=await openClient(c,resolveSecrets(c,{}, {APP_TOKEN:'fixture-only',NOT_ALLOWED:'no'}),AbortSignal.timeout(3000),()=>{});ends.push(()=>cl.close())
  expect((await cl.listTools()).tools[0]?.annotations?.readOnlyHint).toBe(true)
  const result=await cl.callTool({name:'inspect',arguments:{}})
  // macOS CoreFoundation adds its encoding marker even under env -i. Derive runtime-generated keys independently.
  const empty=spawnSync('/usr/bin/env',['-i',process.execPath,'-p','JSON.stringify(Object.keys(process.env))'],{encoding:'utf8'})
  expect(empty.status).toBe(0)
  expect(result.content).toEqual([{type:'text',text:JSON.stringify({argv:['a b','literal;test'],env:['APP_TOKEN',...JSON.parse(empty.stdout)].sort()})}])
 })
 it('verified SSH jump and separately pinned target authenticate and run one quoted command with no PTY',async()=>{
  const x=await ssh(),cl=await connect(x.config,x.secrets)
  expect((await cl.listTools()).tools).toEqual([])
  expect(x.b.stats.forwarded).toBe(1);expect(x.a.stats.passwords).toBe(1)
  expect(x.a.stats.execs).toEqual([`'/demo/system inspect' 'a'"'"'b' 'literal arg'`]);expect(x.b.stats.execs).toEqual([])
 })
 it('bad jump key opens no tunnel; bad target key sends no target credentials or exec',async()=>{
  const x=await ssh()
  await expect(connect({...x.config,jump:{...x.config.jump,fingerprint:x.a.fingerprint}},x.secrets)).rejects.toThrow('ssh_host_key_untrusted')
  expect(x.b.stats.accepted).toBe(0);expect(x.a.stats.accepted).toBe(0);expect(x.b.stats.forwarded).toBe(0)
  const progress={stage:''}
  const config=previewConfig({...x.config,target:{...x.config.target,fingerprint:x.b.fingerprint}}).config
  await expect(openClient(config,x.secrets,AbortSignal.timeout(3000),()=>{},progress)).rejects.toThrow('ssh_host_key_untrusted')
  expect(progress.stage).toBe('目标机 SSH 主机校验')
  expect(x.b.stats.forwarded).toBe(1);expect(x.a.stats.accepted).toBe(0);expect(x.a.stats.execs).toEqual([])
 })
 it('reports the failing SSH hop and level for actual authentication failures; neither password is exposed',async()=>{
  const x=await ssh()
  for(const role of ['jump','target'] as const){
   const e=await connect(x.config,{...x.secrets,[role+'Password']:'wrong-test-credential'}).then(()=>null,e=>e)
   expect(e).toMatchObject({code:'ssh_transport_failed:AUTHENTICATION',detail:expect.stringContaining(role)})
   expect(e.detail).toContain('level=client-authentication');expect(e.detail).toContain('authentication')
   expect(e.message).not.toContain('wrong-test-credential');expect(isRetryableTransportFailure(e)).toBe(false)
  }
 })
 it('configures both real SSH clients with bounded keepalives without changing host verification',async()=>{
  const req=createRequire(new URL('../packages/plugin-ops-mcp/package.json',import.meta.url))
  const proto=req('ssh2').Client.prototype as {connect(options:{keepaliveInterval?:number;keepaliveCountMax?:number;hostVerifier?:unknown}):unknown}
  const inspect=vi.spyOn(proto,'connect')
  try{
   const x=await ssh(),c=await connect(x.config,x.secrets);expect((await c.listTools()).tools).toEqual([])
   expect(inspect.mock.calls).toHaveLength(2)
   for(const [opts] of inspect.mock.calls)expect(opts).toMatchObject({keepaliveInterval:15000,keepaliveCountMax:3,hostVerifier:expect.any(Function)})
  }finally{inspect.mockRestore()}
 })
 it('returns structured reset details without including stored or inline secrets, control sequences or private keys',async()=>{
  const req=createRequire(new URL('../packages/plugin-ops-mcp/package.json',import.meta.url))
  const proto=req('ssh2').Client.prototype as EventEmitter&{connect():unknown}
  const inspect=vi.spyOn(proto,'connect').mockImplementationOnce(function(this:EventEmitter){
   const msg='read ECONNRESET; password=unseen-token; Bearer other-token; configured-secret; -----BEGIN PRIVATE KEY-----LEAK-----END PRIVATE KEY-----'
   queueMicrotask(()=>this.emit('error',Object.assign(Error(msg),{code:'ECONNRESET',level:'client-socket'})))
   return this
  })
  try{
   const target={host:'localhost',port:22,auth:'password',username:'tester',hostKeyCheck:false}
   const e=await connect({transport:'ssh_stdio',target,command:'/example'},{targetPassword:'configured-secret'}).then(()=>null,e=>e)
   expect(e).toMatchObject({code:'ssh_transport_failed:ECONNRESET',detail:expect.stringContaining('read ECONNRESET')})
   expect(e.detail).toContain('target');expect(e.detail).toContain('level=client-socket')
   expect(e.message).not.toMatch(/unseen-token|other-token|configured-secret|LEAK/);expect(isRetryableTransportFailure(e)).toBe(true)
   expect(isRetryableTransportFailure(Error('business error mentions ECONNRESET'))).toBe(false)
  }finally{inspect.mockRestore()}
 })
 it('strict known_hosts accepts hashed endpoint and private key; wrong port or revoked key fails closed',async()=>{
  const x=await ssh(),path=join(x.dir,'known_hosts'),salt=Buffer.alloc(20,0xa5)
  const trust=(port:number)=>'|1|'+salt.toString('base64')+'|'+createHmac('sha1',salt).update('[127.0.0.1]:'+port).digest('base64')+' ssh-ed25519 '+x.targetKey.pub+'\n'
  const {fingerprint:_,...target}=x.config.target
  const config={transport:'ssh_stdio',command:'/mcp',target:{...target,auth:'private_key',knownHosts:path}},secrets={targetPrivateKey:x.user.key}
  writeFileSync(path,trust(x.a.port+1));await expect(connect(config,secrets)).rejects.toThrow('ssh_host_key_untrusted')
  writeFileSync(path,trust(x.a.port)+'@revoked '+trust(x.a.port));await expect(connect(config,secrets)).rejects.toThrow('ssh_host_key_untrusted')
  writeFileSync(path,trust(x.a.port));expect((await (await connect(config,secrets)).listTools()).tools).toEqual([])
 })
})
async function httpServer(legacy:boolean,badEndpoint?:string){
 let stream:ServerResponse|undefined
 const seen:Array<{method:string;auth?:string;rpc?:string}>=[]
 const s=createServer(async(req,res)=>{
  const item={method:req.method!,...(req.headers.authorization?{auth:req.headers.authorization}:{})}
  if(req.url==='/redirect'){seen.push(item);res.writeHead(307,{location:badEndpoint!}).end();return}
  if(req.method==='GET'&&legacy&&req.url==='/sse'){
   seen.push(item);stream=res;res.writeHead(200,{'content-type':'text/event-stream',connection:'keep-alive'})
   res.write('event: endpoint\ndata: '+(badEndpoint??'/message')+'\n\n');return
  }
  if(req.method!=='POST'){res.writeHead(405).end();return}
  let text='';for await(const chunk of req)text+=chunk
  const rpc=JSON.parse(text);seen.push({...item,rpc:rpc.method})
  if(rpc.id===undefined){res.writeHead(202).end();return}
  const result=rpc.method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[{name:'inspect',inputSchema:{type:'object'}}]}
  const body=JSON.stringify({jsonrpc:'2.0',id:rpc.id,result})
  if(legacy){res.writeHead(202).end();stream?.write('event: message\ndata: '+body+'\n\n')}
  else res.writeHead(200,{'content-type':'application/json'}).end(body)
 })
 await new Promise<void>(ok=>s.listen(0,'127.0.0.1',ok))
 const addr=s.address();if(!addr||typeof addr==='string')throw Error('missing port')
 ends.push(()=>{stream?.end();s.closeAllConnections();return new Promise(ok=>s.close(ok))})
 return {url:'http://127.0.0.1:'+addr.port,seen}
}
describe('M4 HTTP protocol transport and credential boundaries',()=>{
 it.each(['streamable_http','http_sse'] as const)('%s initializes, lists and authenticates against an actual loopback server',async transport=>{
  const h=await httpServer(transport==='http_sse'),cl=await connect({transport,url:h.url+(transport==='http_sse'?'/sse':'/mcp'),bearerRef:'stored'},{bearer:'disposable'})
  expect((await cl.listTools()).tools[0]?.name).toBe('inspect')
  expect(h.seen.filter(r=>r.rpc==='initialize')).toHaveLength(1)
  expect(h.seen.filter(r=>r.rpc==='tools/list')).toHaveLength(1)
  expect(h.seen.every(r=>r.auth==='Bearer disposable')).toBe(true)
 })
 it('neither HTTP redirect nor cross-origin legacy SSE endpoint can receive credentials',async()=>{
  const remote=await httpServer(false),host=await httpServer(true,remote.url+'/mcp')
  for(const [transport,path] of [['streamable_http','/redirect'],['http_sse','/sse']]){
   await expect(connect({transport,url:host.url+path,bearerRef:'stored'},{bearer:'disposable'})).rejects.toThrow()
  }
  expect(remote.seen).toEqual([])
 })
 it('aborted handshake tears down an unanswered loopback stream and never retries POST',async()=>{
  let posts=0;let closed=false
  const s=createServer((req,res)=>{posts++;res.on('close',()=>{closed=true});req.resume()});await new Promise<void>(ok=>s.listen(0,'127.0.0.1',ok))
  const addr=s.address();if(!addr||typeof addr==='string')throw Error('missing port')
  ends.push(()=>{s.closeAllConnections();s.close()})
  await expect(connect({transport:'streamable_http',url:'http://127.0.0.1:'+addr.port}, {},200)).rejects.toThrow()
  await new Promise(ok=>setTimeout(ok,100));expect(posts).toBe(1);expect(closed).toBe(true)
 })
})

describe('M4 transport lifetime and SSH agent',()=>{
 it('MCP list_changed delivered as invalidation on wire, not as unsolicited tool exposure',async()=>{
  const c=previewConfig({transport:'stdio',command:process.execPath,args:[peer,'catalog-event']}).config
  let changed!:()=>void;const event=new Promise<void>(ok=>{changed=ok})
  const cl=await openClient(c,{},AbortSignal.timeout(2000),changed);ends.push(()=>cl.close())
  await cl.listTools();await event
 })
 it('authenticates using only a disposable agent socket, never the owner’s login agent',async()=>{
  const x=await ssh(),socket=join(x.dir,'a.sock')
  const child=spawn('/usr/bin/ssh-agent',['-D','-a',socket],{stdio:'ignore',env:{}})
  const exited=new Promise<void>((ok,no)=>{child.once('close',()=>ok());child.once('error',no)})
  ends.push(async()=>{child.kill();await exited})
  const {existsSync}=await import('node:fs')
  for(let i=0;i<100&&!existsSync(socket);i++)await new Promise(ok=>setTimeout(ok,10))
  expect(existsSync(socket)).toBe(true)
  const add=spawnSync('/usr/bin/ssh-add',[join(x.dir,'user')],{env:{SSH_AUTH_SOCK:socket},encoding:'utf8'})
  expect(add.status,add.stderr).toBe(0)
  const previous=process.env.SSH_AUTH_SOCK
  try{
   process.env.SSH_AUTH_SOCK=socket
   const cl=await connect({transport:'ssh_stdio',target:{...x.config.target,auth:'agent'},command:'/example'})
   expect((await cl.listTools()).tools).toEqual([]);expect(x.a.stats.passwords).toBe(0);expect(x.a.stats.execs).toHaveLength(1)
  }finally{if(previous===undefined)delete process.env.SSH_AUTH_SOCK;else process.env.SSH_AUTH_SOCK=previous}
 })
})

describe('per-service system proxy',()=>{
 it('keeps existing digests when off and includes the opt-in in offline preview',()=>{
  const config={transport:'stdio',command:'/mcp'}
  const old=previewConfig(config)
  expect(previewConfig({...config,useSystemProxy:false})).toEqual(old)
  expect(previewConfig({...config,useSystemProxy:true}).digest).not.toBe(old.digest)
  expect(()=>previewConfig({...config,useSystemProxy:'false'})).toThrow('invalid_config')
 })
 it('reads enabled macOS web proxies and ignores disabled endpoints',async()=>{
  const {macProxySettings}=await import('../packages/plugin-ops-mcp/src/system-proxy.ts')
  expect(macProxySettings(`<dictionary> {
    HTTPEnable : 0
    HTTPProxy : localhost
    HTTPPort : 1234
    HTTPSEnable : 1
    HTTPSProxy : 127.0.0.1
    HTTPSPort : 11888
  }`)).toEqual({http:undefined,https:'http://127.0.0.1:11888'})
 })
 it('never forwards credentials from a proxy URL or starts a direct fallback',async()=>{
  try{
   for(const key of ['http_proxy','https_proxy'])vi.stubEnv(key,'http://user:private@localhost:9000')
   await expect(connect({transport:'stdio',command:'/not-started',useSystemProxy:true})).rejects.toThrow('system_proxy_unavailable')
  }finally{vi.unstubAllEnvs()}
 })
})
