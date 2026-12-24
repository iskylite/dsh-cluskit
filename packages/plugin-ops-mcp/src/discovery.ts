import {isIP} from 'node:net'
import {DISCOVERY_MAX_BMC_MAP,DISCOVERY_MAX_IPS,DISCOVERY_MAX_RANGES,DISCOVERY_MAX_TARGETS} from '@cluskit/plugin-ops-store'
import {fail,object} from './security.ts'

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
 if(targets!==undefined&&(!Array.isArray(targets)||!targets.length||targets.length>DISCOVERY_MAX_TARGETS||!targets.every(target)||new Set(targets).size!==targets.length))fail('invalid_discovery_targets')
 if(bmc!==undefined&&(protocol!=='both'||ip===undefined||map!==undefined))fail('invalid_bmc_range')
 const ranges:number[][]=[]
 for(const v of [ip,bmc])if(v!==undefined){
   if(!Array.isArray(v)||!v.length||v.length>DISCOVERY_MAX_RANGES||!v.every(x=>typeof x==='string'&&x.length<40))return fail('invalid_discovery_range')
   for(const s of v as string[])ranges.push(countRange(s))
 }
 if(ranges.reduce((n,[a,b])=>n+b!-a!+1,0)>DISCOVERY_MAX_IPS)fail('discovery_scope_too_large')
 ranges.sort((a,b)=>a[0]!-b[0]!)
 if(ranges.some(([a],i)=>i>0&&a!<=ranges[i-1]![1]!))fail('overlapping_discovery_range')
 let mappings:string[]|undefined
 if(map!==undefined){
   if(!object(map)||protocol!=='both'||Object.keys(map).length>DISCOVERY_MAX_BMC_MAP)return fail('invalid_bmc_map')
   mappings=Object.entries(map).map(([name,value])=>{
     if(!target(name)||Array.isArray(targets)&&!targets.includes(name)||typeof value!=='string')return fail('invalid_bmc_map')
     const [host,port,...tail]=value.split(':')
     if(!target(host)||tail.length||port!==undefined&&(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535))return fail('invalid_bmc_map')
     return name+'='+value
   })
 }
 return {protocol,...(targets?{nodes:(targets as string[]).join(',')}:{ip_range:ip}),...(bmc===undefined?{}:{bmc_range:bmc}),...(mappings?.length?{bmc_map:mappings}:{})}
}

export function discoveryAddressInScope(scope:DiscoveryScope,address:string,hostname?:string,target?:string){
 if(scope.targets){
  if(target&&scope.targets.includes(target))return true
  return scope.targets.includes(address)||!!hostname&&scope.targets.includes(hostname)
 }
 if(isIP(address)!==4)return false
 const n=address.split('.').reduce((sum,p)=>sum*256+Number(p),0)
 return [...(scope.ipRange??[]),...(scope.bmcRange??[])].some(r=>{
  const [start,end]=countRange(r);return n>=start!&&n<=end!
 })
}
