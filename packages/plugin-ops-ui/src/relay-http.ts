import {lookup} from 'node:dns/promises'
import {isIP} from 'node:net'
import ipaddr from 'ipaddr.js'

const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'])
const excluded=new Set(['connection','keep-alive','upgrade','te','trailer','transfer-encoding','host',
 'cookie','cookie2','set-cookie','set-cookie2','forwarded','x-real-ip','x-ops-relay-ticket','content-length','accept-encoding','expect'])
export function forwardHeaders(headers:Headers){
 const hop=headers.get('connection')?.toLowerCase().split(',').map(name=>name.trim())
 return Object.fromEntries(Array.from(headers.entries()).filter(([name])=>
  !excluded.has(name)&&!hop?.includes(name)&&!/^(proxy-|x-forwarded-|sec-websocket-)/u.test(name)))
}

const isPublic=(ip:string)=>ipaddr.process(ip).range()==='unicast'
const resolveHost=async(host:string)=>(await lookup(host,{all:true})).map(record=>record.address)

// Internal names and addresses stay on the server. The local process must
// independently validate and pin its own DNS answers before connecting.
export async function publicTarget(url:URL,method:string,resolve=resolveHost){
 if(!methods.has(method)||!['https:','http:'].includes(url.protocol)||url.username||url.password)return false
 const host=url.hostname.replace(/^\[|\]$|\.$/gu,'')
 if(isIP(host))return isPublic(host)
 if(!host.includes('.')||/\.(?:local|localhost|internal|lan|home|corp|localdomain|home\.arpa)$/iu.test(host))return false
 try{
  const addresses=await resolve(host)
  return addresses.every(isPublic)
 }catch{
  // Offline hosts commonly have no DNS route. Only the relay may try public DNS.
  return true
 }
}
