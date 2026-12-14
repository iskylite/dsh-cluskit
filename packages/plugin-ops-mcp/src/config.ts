import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { isAbsolute, posix } from 'node:path'

export interface SshHost {
  host:string; port:number; username:string; auth:'password'|'private_key'|'agent'
  fingerprint?:string; knownHosts?:string
  /** Owner explicitly unchecked this endpoint's host key. Recorded, never implied by omission. */
  hostKeyCheck?:false
}
export type ConnectionConfig = {useSystemProxy?:boolean} & (
 | {transport:'stdio'; command:string; args:string[]; env:string[]}
 | {transport:'ssh_stdio'; command:string; args:string[]; target:SshHost; jump?:SshHost}
 | {transport:'streamable_http'|'http_sse'; url:string; bearerRef?:string})

const fail=(code:string):never=>{throw new Error(code)}
const own=(o:object,k:string)=>Object.hasOwn(o,k)
const nameRE=/^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const goodName=(v:string)=>nameRE.test(v)&&!['__proto__','prototype','constructor'].includes(v)
function object(raw:unknown,keys:string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||(Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null)
    ||Object.keys(raw).some(k=>!keys.includes(k)))fail('invalid_config')
  return raw as Record<string,unknown>
}
function str(v:unknown,max=4096):string{
  if(typeof v!=='string'||!v.length||v.length>max||/[\0\r\n]/.test(v))return fail('invalid_config')
  return v
}
function command(v:unknown, remote=false):string{
  const s=str(v)
  if(!(remote?posix.isAbsolute(s):isAbsolute(s)))return fail('absolute_path_required')
  return s
}
function list(v:unknown,names=false):string[]{
  if(v===undefined)return []
  if(!Array.isArray(v)||v.length>128) return fail('invalid_config')
  const a=v.map(x=>{if(x===''&&!names)return '';return str(x)})
  if(names&&!a.every(goodName))return fail('invalid_env_name')
  if(!names&&a.some(x=>/^--?(?:password|passphrase|token|api[-_]key|authorization|bearer|secret)(?:[=\s]|$)/i.test(x)||x.includes('PRIVATE KEY-----')))return fail('credentials_must_use_secret_slot')
  return names?[...new Set(a)].sort():a
}
function endpoint(v:unknown):SshHost{
 const o=object(v,['host','port','username','auth','fingerprint','knownHosts','hostKeyCheck']),host=str(o.host,253).toLowerCase(),username=str(o.username,128)
 if(!isIP(host)&&!host.split('.').every(label=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)))return fail('invalid_ssh_endpoint')
 const port=o.port===undefined?22:o.port
 if(typeof port!=='number'||!Number.isInteger(port)||port<1||port>65535||!/^[-A-Za-z0-9_.@]+$/.test(username))return fail('invalid_ssh_endpoint')
 const auth=o.auth;if(auth!=='agent'&&auth!=='private_key'&&auth!=='password')return fail('invalid_ssh_auth')
 // Exactly one trust basis: a pinned fingerprint, a strict known_hosts file, or an
 // explicit hostKeyCheck:false. Silently accepting a key is never the default.
 const pinned=own(o,'fingerprint'),strict=own(o,'knownHosts'),skip=own(o,'hostKeyCheck')
 if(Number(pinned)+Number(strict)+Number(skip)!==1)return fail('ssh_host_key_untrusted')
 if(skip){
  if(o.hostKeyCheck!==false)return fail('ssh_host_key_untrusted')
  return {host,port,username,auth,hostKeyCheck:false}
 }
 if(pinned){
  const fingerprint=str(o.fingerprint,60)
  if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)||Buffer.from(fingerprint.slice(7),'base64').toString('base64').replace(/=+$/,'')!==fingerprint.slice(7))return fail('ssh_host_key_untrusted')
  return {host,port,username,auth,fingerprint}
 }
 return {host,port,username,auth,knownHosts:command(o.knownHosts)}
}
/** Deterministic offline normalization only. No stat, env lookup, DNS or process creation. */
export function previewConfig(raw:unknown):{config:ConnectionConfig;digest:string}{
 if(raw===null||typeof raw!=='object')return fail('invalid_config')
 const transport=(raw as {transport?:unknown}).transport
 let config:ConnectionConfig
 if(transport==='stdio'){
   const o=object(raw,['transport','useSystemProxy','command','args','env'])
   config={transport,command:command(o.command),args:list(o.args),env:list(o.env,true)}
 }else if(transport==='ssh_stdio'){
   const o=object(raw,['transport','useSystemProxy','command','args','target','jump'])
   config={transport,command:command(o.command,true),args:list(o.args),target:endpoint(o.target),...(o.jump===undefined?{}:{jump:endpoint(o.jump)})}
 }else if(transport==='http_sse'||transport==='streamable_http'){
   const o=object(raw,['transport','useSystemProxy','url','bearerRef'])
   const u=new URL(str(o.url))
   if((u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))||u.username||u.password||u.search||u.hash||u.href.includes('?')||u.href.includes('#'))return fail('untrusted_http_endpoint')
   const b=o.bearerRef
   if(b!==undefined&&(typeof b!=='string'||(b!=='stored'&&!(b.startsWith('env:')&&goodName(b.slice(4))))))return fail('invalid_bearer_reference')
   config={transport,url:u.href,...(typeof b==='string'?{bearerRef:b}:{})}
 }else return fail('invalid_transport')
 const proxy=own(raw,'useSystemProxy')?(raw as {useSystemProxy?:unknown}).useSystemProxy:undefined
 if(proxy!==undefined&&typeof proxy!=='boolean')return fail('invalid_config')
 if(proxy===true)config.useSystemProxy=true
 return {config,digest:createHash('sha256').update(JSON.stringify(config)).digest('hex')}
}
function slots(config:ConnectionConfig){
 const s:string[]=[]
 if(config.transport==='ssh_stdio'){
   for(const [scope,e] of [['target',config.target],['jump',config.jump]] as const){
     if(e?.auth==='password')s.push(scope+'Password')
     if(e?.auth==='private_key')s.push(scope+'PrivateKey',scope+'Passphrase')
   }
 }else if('bearerRef' in config && config.bearerRef==='stored')s.push('bearer')
 return s
}
export function validateStoredSecrets(config:ConnectionConfig,secrets:unknown={}):Record<string,string>{
 const o=object(secrets,slots(config)),out:Record<string,string>=Object.create(null)
 for(const [k,v] of Object.entries(o)){
   if(typeof v!=='string'||!v.length||Buffer.byteLength(v)>1024*1024||v.includes('\0')||k==='bearer'&&/[\s\x00-\x1F\x7F]/.test(v))return fail('invalid_secret_value')
   out[k]=v
 }
 return out
}
export function resolveSecrets(config:ConnectionConfig,stored:unknown={},environment:NodeJS.ProcessEnv=process.env):Record<string,string>{
 const out=validateStoredSecrets(config,stored)
 for(const key of slots(config))if(!key.endsWith('Passphrase')&&!out[key])return fail('credential_unavailable')
 const names=config.transport==='stdio'?config.env:'bearerRef' in config&&config.bearerRef?.startsWith('env:')?[config.bearerRef.slice(4)]:[]
 for(const key of names){const v=environment[key];if(!v)return fail('credential_unavailable');out[key]=v}
 return out
}
