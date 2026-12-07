import {isIP} from 'node:net'
import {posix} from 'node:path'
import type {ConnectionConfig} from './config.ts'
import {fail,object} from './security.ts'

export const strictDiscoveryEnv='CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING'
export type DiscoveryKind='inband_ssh'|'outband_redfish'|'mcp_source'
export interface DiscoveryScope {
 targets?:string[]
 ipRange?:string[]
 bmcRange?:string[]
 bmcMap?:Record<string,string>
}
export interface DiscoveryBinding {
 revision:number; discoverDigest:string; statusDigest:string; streamDigest:string
}
export interface DiscoveryAuthority extends DiscoveryBinding {connectionId:string}
const known=['discover','task_status','task_stream'] as const
export type DiscoveryTool=(typeof known)[number]
export const discoveryTools=known
export const validDiscoveryDigest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
function countRange(s:string){
 const toNum=(v:string)=>v.split('.').reduce((n,b)=>n*256+Number(b),0)
 const cidr=s.split('/'), span=s.split('-')
 if(cidr.length===2&&isIP(cidr[0]!)===4&&/^\d{1,2}$/.test(cidr[1]!)&&Number(cidr[1])<=32){
    const n=2**(32-Number(cidr[1])),start=Math.floor(toNum(cidr[0]!)/n)*n
    return [start+(n>2?1:0),start+n-(n>2?2:1)]
 }
 if(span.length===2&&span.every(x=>isIP(x)===4)&&toNum(span[0]!)<=toNum(span[1]!))return span.map(toNum)
 return fail('invalid_discovery_range')
}
function target(v:unknown):v is string{
 return typeof v==='string'&&(isIP(v)===4||v.length<=253&&v.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)))
}
export function discoveryArgs(kind:DiscoveryKind,value:unknown):Record<string,unknown>{
 if(!object(value)||Object.keys(value).some(k=>!['targets','ipRange','bmcRange','bmcMap'].includes(k)))return fail('invalid_discovery_scope')
 const targets=value.targets,ip=value.ipRange,bmc=value.bmcRange,map=value.bmcMap
 const protocol=kind==='inband_ssh'?'ssh':kind==='outband_redfish'?'redfish':kind==='mcp_source'?'both':fail('invalid_discovery_source')
 if((ip===undefined)===(targets===undefined))fail('exactly_one_discovery_scope')
 if(targets!==undefined&&(!Array.isArray(targets)||!targets.length||targets.length>256||!targets.every(target)||new Set(targets).size!==targets.length))fail('invalid_discovery_targets')
 if(bmc!==undefined&&(protocol!=='both'||ip===undefined||map!==undefined))fail('invalid_bmc_range')
 const ranges:number[][]=[]
 for(const v of [ip,bmc])if(v!==undefined){
   if(!Array.isArray(v)||!v.length||v.length>32||!v.every(x=>typeof x==='string'&&x.length<40))return fail('invalid_discovery_range')
   for(const s of v as string[])ranges.push(countRange(s))
 }
 if(ranges.reduce((n,[a,b])=>n+b!-a!+1,0)>256)fail('discovery_scope_too_large')
 ranges.sort((a,b)=>a[0]!-b[0]!)
 if(ranges.some(([a],i)=>i>0&&a!<=ranges[i-1]![1]!))fail('overlapping_discovery_range')
 let mappings:string[]|undefined
 if(map!==undefined){
   if(!object(map)||protocol!=='both'||Object.keys(map).length>256)return fail('invalid_bmc_map')
   mappings=Object.entries(map).map(([name,value])=>{
     if(!target(name)||Array.isArray(targets)&&!targets.includes(name)||typeof value!=='string')return fail('invalid_bmc_map')
     const [host,port,...tail]=value.split(':')
     if(!target(host)||tail.length||port!==undefined&&(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535))return fail('invalid_bmc_map')
     return name+'='+value
   })
 }
 return {protocol,...(targets?{nodes:(targets as string[]).join(',')}:{ip_range:ip}),...(bmc===undefined?{}:{bmc_range:bmc}),...(mappings?.length?{bmc_map:mappings}:{})}
}

/** The MCP peer's host pin is not a substitute for verifying the managed hosts it dials. */
export function verifyDiscoveryProvider(c:ConnectionConfig){
 const trustedPath=(path:string)=>posix.isAbsolute(path)&&posix.basename(path)==='clusconf'
 if(c.transport==='stdio'&&trustedPath(c.command)&&c.args.length===1&&c.args[0]==='mcp'){
   if(c.env.includes(strictDiscoveryEnv)&&!['yes','true','1','on'].includes(process.env[strictDiscoveryEnv]?.trim().toLowerCase()??''))fail('ssh_discovery_policy_unverified')
   return
 }
 if(c.transport==='ssh_stdio'&&c.command==='/usr/bin/env'&&c.args.length===3&&c.args[0]===strictDiscoveryEnv+'=yes'&&trustedPath(c.args[1]!)&&c.args[2]==='mcp')return
 fail('ssh_discovery_policy_unverified')
}
