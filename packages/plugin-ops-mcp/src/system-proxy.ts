import {execFile} from 'node:child_process'
import {request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {isIPv6} from 'node:net'
import type {Duplex} from 'node:stream'
import {promisify} from 'node:util'
import type {SshHost} from './config.ts'

const authority=(host:string,port:number)=>`${isIPv6(host)?'['+host+']':host}:${port}`
const unavailable=()=>new Error('system_proxy_unavailable')

export function macProxySettings(text:string){
 const entries=new Map(Array.from(text.matchAll(/^\s*(HTTPS?(?:Enable|Port|Proxy))\s*:\s*(\S+)\s*$/gm),m=>[m[1],m[2]]))
 function endpoint(prefix:string){
  const host=entries.get(prefix+'Proxy'),port=Number(entries.get(prefix+'Port'))
  if(entries.get(prefix+'Enable')!=='1'||!host||!Number.isInteger(port)||port<1||port>65535)return
  // macOS Secure Web Proxy selects HTTPS destinations, using HTTP CONNECT.
  return 'http://'+authority(host,port)
 }
 return {http:endpoint('HTTP'),https:endpoint('HTTPS')}
}

// Resolve on connection, never during configuration preview. Do not forward
// proxy credentials from the host environment to MCP child processes.
export async function systemProxy(signal:AbortSignal){
 const env=process.env
 let http=env.http_proxy||env.HTTP_PROXY,https=env.https_proxy||env.HTTPS_PROXY
 if(!http&&!https&&process.platform==='darwin'){
  try{
   const {stdout}=await promisify(execFile)('/usr/sbin/scutil',['--proxy'],{signal,timeout:2000,env:{}})
   ;({http,https}=macProxySettings(stdout))
  }catch{signal.throwIfAborted();throw unavailable()}
 }
 const fallback=http||https||env.all_proxy||env.ALL_PROXY
 if(!fallback)throw unavailable()
 function parse(value:string){
  const url=URL.parse(value)
  if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href!==url.origin+'/')throw unavailable()
  return url.origin
 }
 return {http:parse(http||fallback),https:parse(https||fallback)}
}
export type SystemProxy=Awaited<ReturnType<typeof systemProxy>>

export function sshTunnel(proxy:string,host:SshHost,signal:AbortSignal):Promise<Duplex>{
 const dest=authority(host.host,host.port)
 const request=proxy.startsWith('https:')?httpsRequest:httpRequest
 return new Promise((resolve,reject)=>{
  const fail=()=>reject(new Error('system_proxy_failed'))
  const req=request(proxy,{method:'CONNECT',path:dest,headers:{Host:dest},signal,agent:false})
  req.once('error',fail)
  req.once('connect',(res,socket,head)=>{
   if(res.statusCode!==200||signal.aborted){socket.destroy();fail();return}
   // A proxy may send the SSH identification in the same TCP packet.
   if(head.length)socket.unshift(head)
   resolve(socket)
  })
  req.end()
 })
}
