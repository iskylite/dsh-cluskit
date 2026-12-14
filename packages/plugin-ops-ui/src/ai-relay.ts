import {randomBytes,randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import type {WebUpgradeRoute} from '@deepseek-ai/dsh-host-webserver'
import {WebSocketServer,WebSocket} from 'ws'

import {registerInstallers} from './relay-download.ts'
import {publicTarget,forwardHeaders} from './relay-http.ts'

type State='off'|'starting'|'on'|'stopping'|'disconnected'
interface Call {
 receive:(frame:Record<string,unknown>)=>void
 finish:(error?:Error)=>void
}
const unavailable=()=>new Error('ops_ai_relay_unavailable')
const maxBody=16*1024*1024

async function requestBytes(request:Request){
 const reader=request.body?.getReader()
 if(!reader)return Buffer.alloc(0)
 const chunks:Uint8Array[]=[]
 let total=0
 try{
  while(true){
   const {done,value}=await reader.read()
   if(done)return Buffer.concat(chunks,total)
   total+=value.byteLength
   if(total>maxBody||request.signal.aborted){
    void reader.cancel().catch(()=>{})
    request.signal.throwIfAborted()
    throw Error('ops_ai_relay_limit')
   }
   chunks.push(value)
  }
 }finally{reader.releaseLock()}
}

/** One owner and one active local process per Web host. */
export class AiRelay {
 private state:State='off'
 private ticket:{value:string;expires:number}|undefined
 private ws:WebSocket|undefined
 private calls=new Map<string,Call>()
 private deadline:NodeJS.Timeout|undefined
 private server=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false})
 constructor(private readonly bundled=false,private readonly resolveHost?:(host:string)=>Promise<string[]>){}
 status(){return {state:this.state,bundled:this.bundled}}
 start(){
  if(this.state!=='off')throw Error('ops_ai_relay_busy')
  this.state='starting'
  this.ticket={value:randomBytes(32).toString('base64url'),expires:Date.now()+60000}
  this.deadline=setTimeout(()=>this.stop(),60000).unref()
  return {...this.status(),ticket:this.ticket.value}
 }
 stop(){
  if(this.state==='stopping')return this.status()
  this.ticket=undefined
  clearTimeout(this.deadline)
  this.state='stopping'
  if(!this.calls.size)this.shutdown()
  else this.deadline=setTimeout(()=>this.shutdown(),30000).unref()
  return this.status()
 }
 private shutdown(){
  clearTimeout(this.deadline)
  const ws=this.ws
  this.ws=undefined
  this.state='off'
  for(const call of this.calls.values())call.finish(unavailable())
  if(ws){
   if(ws.readyState===WebSocket.OPEN)ws.send('{"type":"stop"}')
   ws.close()
  }
 }
 dispose(){
  this.ticket=undefined
  this.shutdown()
  this.server.close()
 }
 readonly upgrade:WebUpgradeRoute['handler']=(request,socket,head)=>{
  if(!this.ticket||this.ticket.expires<=Date.now()||request.headers.origin!==undefined||
    request.headers['x-ops-relay-ticket']!==this.ticket.value){
   socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
   return
  }
  this.ticket=undefined
  this.server.handleUpgrade(request,socket,head,ws=>{
   clearTimeout(this.deadline)
   this.state='on'
   this.ws=ws
   let alive=true
   const heartbeat=setInterval(()=>{
    if(!alive)return ws.terminate()
    alive=false
    ws.ping()
   },25000).unref()
   ws.on('pong',()=>{alive=true})
   ws.on('error',()=>ws.terminate())
   ws.on('close',()=>{
    clearInterval(heartbeat)
    if(this.ws!==ws)return
    this.ws=undefined
    clearTimeout(this.deadline)
    this.state=this.state==='stopping'?'off':'disconnected'
    for(const call of this.calls.values())call.finish(unavailable())
   })
   ws.on('message',(raw,binary)=>{
    if(this.ws!==ws)return
    try{
     const frame=JSON.parse(raw.toString())
     if(binary||typeof frame?.id!=='string')throw unavailable()
     this.calls.get(frame.id)?.receive(frame)
    }catch{ws.terminate()}
   })
  })
 }
 wrap(direct:typeof fetch):typeof fetch{
  return async(input,init)=>{
   if(this.state==='off')return direct(input,init)
   const req=input instanceof Request?input:undefined
   const method=(init?.method??req?.method??'GET').toUpperCase()
   const target=new URL(req?.url??String(input))
   const ws=this.ws
   if(!await publicTarget(target,method,this.resolveHost))return direct(input,init)
   target.hash=''
   const url=target.href
   if(this.state!=='on'||this.ws!==ws||!ws||ws.readyState!==WebSocket.OPEN)throw unavailable()
   const request=new Request(input,init)
   request.signal.throwIfAborted()
   const data=await requestBytes(request)
   if(this.calls.size>=16||ws.bufferedAmount>24*1024*1024)throw Error('ops_ai_relay_limit')
   if(this.ws!==ws||this.state!=='on'||ws.readyState!==WebSocket.OPEN)throw unavailable()
   const headers=forwardHeaders(request.headers)
   const id=randomUUID(),signal=request.signal
   signal.throwIfAborted()
   return new Promise<Response>((resolve,reject)=>{
    let stream:ReadableStreamDefaultController<Uint8Array>|undefined
    const finish=(error?:Error)=>{
     if(!this.calls.delete(id))return
     signal.removeEventListener('abort',cancel)
     clearTimeout(timeout)
     if(error){
      if(stream)stream.error(error)
      else reject(error)
     }else stream?.close()
     if(this.state==='stopping'&&!this.calls.size)this.shutdown()
    }
    const cancel=()=>{
     if(this.calls.has(id)&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'cancel',id}))
     finish(signal.reason??new Error('ops_ai_relay_cancelled'))
    }
    const timeout=setTimeout(cancel,300000).unref()
    signal.addEventListener('abort',cancel,{once:true})
    this.calls.set(id,{finish,receive:frame=>{
     timeout.refresh()
     if(frame.type==='error')return finish(Error('ops_ai_relay_upstream_failed'))
     if(frame.type==='headers'&&!stream){
      const status=frame.status
      if(typeof status!=='number'||!Number.isInteger(status)||status<200||status>599)throw unavailable()
      const headers=forwardHeaders(new Headers(frame.headers as Record<string,string>|undefined))
      if(status>=300&&status<400&&headers.location&&request.redirect==='error')return cancel()
      const body=new ReadableStream<Uint8Array>({start(controller){stream=controller},cancel},
       new ByteLengthQueuingStrategy({highWaterMark:4*1024*1024}))
      resolve(new Response(method==='HEAD'||[204,205,304].includes(status)?null:body,{status,headers}))
      return
     }
     if(!stream)throw unavailable()
     if(frame.type==='end')return finish()
     if(frame.type!=='chunk'||typeof frame.data!=='string')throw unavailable()
     const bytes=Buffer.from(frame.data,'base64')
     if(bytes.length>32768)throw unavailable()
     if((stream.desiredSize??0)<bytes.length)return cancel()
     stream.enqueue(bytes)
    }})
    ws.send(JSON.stringify({type:'request',id,method,url,headers,data:data.toString('base64')}),error=>{if(error)finish(unavailable())})
   })
  }
 }
}

// Both Desktop and Web hosts can have a webServer service. Match the
// explicit DSH launch profile used by start-web.ts and the Linux launcher.
export function isRelayWebHost(argv:string[],desktop:string|undefined){
 if(desktop==='1')return false
 const profiles:string[]=[]
 for(const [i,arg] of argv.entries()){
  if(arg==='--')break
  if(arg==='--profile')profiles.push(argv[i+1]??'')
  if(arg.startsWith('--profile='))profiles.push(arg.slice('--profile='.length))
 }
 return profiles.length===1&&profiles[0]==='cluskit-web'
}

export function installAiRelay(ctx:Context){
 const control:{current?:AiRelay}={}
 if(isRelayWebHost(process.argv.slice(2),process.env.CLUSKIT_DESKTOP_SHELL))ctx.inject(['webServer'],scope=>{
  scope.effect(()=>{
   const removeDownloads=registerInstallers(scope)
   const relay=new AiRelay(!!removeDownloads)
   const unregister=scope.webServer.registerUpgrade({path:'/ops-ai-relay/v1',auth:'anonymous',handler:relay.upgrade})
   const direct=globalThis.fetch,wrapped=relay.wrap(direct)
   globalThis.fetch=wrapped
   control.current=relay
   return ()=>{
    delete control.current
    if(globalThis.fetch===wrapped)globalThis.fetch=direct
    unregister()
    removeDownloads?.()
    relay.dispose()
   }
  })
 })
 return control
}
