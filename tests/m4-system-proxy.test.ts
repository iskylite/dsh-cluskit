import {afterEach,expect,it,vi} from 'vitest'
import {createServer,type ServerResponse} from 'node:http'
import {createConnection} from 'node:net'
import {createRequire} from 'node:module'
import {openClient} from '../packages/plugin-ops-mcp/src/transport.ts'

const cleanup:Array<()=>unknown>=[]
afterEach(async()=>{
 vi.unstubAllEnvs()
 for(const close of cleanup.splice(0).reverse())await close()
})
async function proxy(forwardPort?:number){
 const requests:string[]=[]
 const direct:string[]=[]
 const server=createServer((req,res)=>{direct.push(req.url!);res.writeHead(502).end()})
 server.on('connect',(req,client)=>{
  requests.push(req.url!)
  if(!forwardPort||req.url!=='127.0.0.1:'+forwardPort){
   client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return
  }
  const peer=createConnection(forwardPort,'127.0.0.1',()=>{
   client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
   client.pipe(peer).pipe(client)
  })
  client.on('close',()=>peer.destroy()).on('error',()=>client.destroy())
  peer.on('close',()=>client.destroy()).on('error',()=>peer.destroy())
  cleanup.push(()=>{peer.destroy();client.destroy()})
 })
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done))
 cleanup.push(()=>{server.closeAllConnections();server.close()})
 const addr=server.address()
 if(!addr||typeof addr==='string')throw Error('missing port')
 const url='http://127.0.0.1:'+addr.port
 for(const key of ['HTTP_PROXY','http_proxy','HTTPS_PROXY','https_proxy'])vi.stubEnv(key,url)
 for(const key of ['NO_PROXY','no_proxy'])vi.stubEnv(key,'')
 return {requests,url,direct}
}

it.each(['streamable_http','http_sse'] as const)('%s uses CONNECT and does not send the MCP request directly if denied',async transport=>{
 const {requests,url,direct}=await proxy()
 const config={transport,url:url+'/mcp',useSystemProxy:true}
 await expect(openClient(config,{},AbortSignal.timeout(2000),()=>{})).rejects.toThrow()
 expect(requests).toContain(new URL(url).host)
 expect(direct).toEqual([])
})

it.each(['streamable_http','http_sse'] as const)('%s completes initialize and tools/list through a loopback CONNECT tunnel',async transport=>{
 const legacy=transport==='http_sse',calls:string[]=[]
 let stream:ServerResponse|undefined
 const endpoint=createServer(async(req,res)=>{
  if(legacy&&req.method==='GET'&&req.url==='/sse'){
   stream=res;res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('event: endpoint\ndata: /message\n\n');return
  }
  if(req.method!=='POST'){res.writeHead(405).end();return}
  let text='';for await(const chunk of req)text+=chunk
  const rpc=JSON.parse(text);calls.push(rpc.method)
  if(rpc.id===undefined){res.writeHead(202).end();return}
  const result=rpc.method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'loopback',version:'1'}}:{tools:[]}
  const body=JSON.stringify({jsonrpc:'2.0',id:rpc.id,result})
  if(legacy){res.writeHead(202).end();stream?.write('event: message\ndata: '+body+'\n\n')}
  else res.writeHead(200,{'content-type':'application/json'}).end(body)
 })
 await new Promise<void>(done=>endpoint.listen(0,'127.0.0.1',done))
 cleanup.push(()=>{stream?.end();endpoint.closeAllConnections();endpoint.close()})
 const addr=endpoint.address()
 if(!addr||typeof addr==='string')throw Error('missing port')
 const target='127.0.0.1:'+addr.port,{requests,direct}=await proxy(addr.port)
 const client=await openClient({transport,url:'http://'+target+(legacy?'/sse':'/mcp'),useSystemProxy:true},{},new AbortController().signal,()=>{})
 cleanup.push(()=>client.close())
 expect((await client.listTools()).tools).toEqual([])
 expect(calls).toContain('initialize')
 expect(calls).toContain('tools/list')
 expect(requests).toContain(target)
 expect(direct).toEqual([])
})

it('tunnels only the first SSH hop, retaining both host checks and the MCP handshake',async()=>{
 const {utils}=createRequire(new URL('../packages/plugin-ops-mcp/package.json',import.meta.url))('ssh2')
 const {fixture}=await import(new URL('./fixtures/m4-transport-ssh.mjs',import.meta.url).href)
 async function endpoint(port?:number){
  const p=await fixture(utils.generateKeyPairSync('ed25519').private,Buffer.alloc(0),port)
  cleanup.push(p.close)
  return {host:'127.0.0.1',port:p.port,username:'tester',auth:'password' as const,fingerprint:p.fingerprint}
 }
 const target=await endpoint(),jump=await endpoint(target.port),{requests}=await proxy(jump.port)
 const config={transport:'ssh_stdio' as const,useSystemProxy:true,command:'/mcp',args:[],target,jump}
 const client=await openClient(config,{targetPassword:'disposable',jumpPassword:'disposable'},AbortSignal.timeout(3000),()=>{})
 cleanup.push(()=>client.close())
 expect((await client.listTools()).tools).toEqual([])
 expect(requests).toEqual(['127.0.0.1:'+jump.port])
})

it.each([true,false])('stdio passes proxy settings only when enabled (%s)',async enabled=>{
 const {url}=await proxy()
 const peer=new URL('./fixtures/m4-transport-peer.mjs',import.meta.url)
 const script=`for(const key of ['HTTP_PROXY','HTTPS_PROXY'])if(process.env[key]!==${enabled?JSON.stringify(url):'undefined'})process.exit(1);import(${JSON.stringify(peer.href)})`
 const config={transport:'stdio' as const,command:process.execPath,args:['-e',script],env:[],useSystemProxy:enabled}
 const client=await openClient(config,{},AbortSignal.timeout(3000),()=>{})
 cleanup.push(()=>client.close())
 expect(client.getServerVersion()?.name).toBe('loopback-fixture')
})
