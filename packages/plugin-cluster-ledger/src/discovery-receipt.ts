import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import {canonicalPermanentMac,canonicalSerial,canonicalUuid,type DiscoverySample} from './identity.ts'
export const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const str=(v:unknown)=>typeof v==='string'&&v.length<=256&&v.length>0&&!/[\x00-\x1f\x7f]/.test(v)?v:undefined
const num=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:undefined
const fail=(code:string):never=>{throw new Error(code)}
const identityHash=(...v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const isTerminal=new Set(['COMPLETE','FAILED','CANCELED','CANCELLED'])
export function taskState(v:unknown){return typeof v==='string'?v.trim().toUpperCase():''}
export const terminalState=(v:unknown)=>isTerminal.has(taskState(v))
export function remoteDiscoveryId(v:unknown){
 const id=str(v)
 return id&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,149}$/.test(id)?id:undefined
}
function optionalText<K extends string>(key:K,v:unknown):Partial<Record<K,string>>{
 const value=str(v);return value===undefined?{}:{[key]:value} as Record<K,string>
}
function rowSample(provider:string,lease:string,row:Record<string,unknown>):DiscoverySample[]{
 const target=str(row.target),sampledAt=typeof row.observed_at==='string'?Date.parse(row.observed_at):NaN
 if(!target||!Number.isSafeInteger(sampledAt)||sampledAt<0)return []
 const s=record(row.ssh)?row.ssh:undefined,r=record(row.redfish)?row.redfish:undefined
 const inspect=Array.isArray(r?.assets)?r.assets.filter(record).filter(v=>v.kind==='server'||v.kind==='switch'):[]
 const conflict=row.identity_conflict===true
 const sshKind=s?.node_type==='switch'?'switch':'server'
 const limited=inspect.length===1?inspect[0]:undefined
 const sshAddress=typeof s?.address==='string'&&isIP(s.address)>0
 const redfishAddress=typeof r?.address==='string'&&isIP(r.address)>0
 const channels=record(row.errors)?row.errors:{}
 const clean=sshAddress&&redfishAddress&&str(row.management_endpoint)&&!channels.ssh&&!channels.redfish&&!conflict&&r?.identity_incomplete!==true
 const serial=canonicalSerial(s?.serial),peerSerial=canonicalSerial(limited?.serial),uuid=canonicalUuid(s?.uuid),peerUuid=canonicalUuid(limited?.uuid)
 const mac=(value:unknown)=>new Set(Array.isArray(value)?value.flatMap(e=>{const m=typeof e==='string'?canonicalPermanentMac({value:e,permanent:true,physicalEthernet:true}):null;return m?[m]:[]}):[])
 const sshMac=mac(s?.permanent_ethernet_macs),redfishMac=mac(limited?.permanent_ethernet_macs)
 const shared=[...sshMac].filter(m=>redfishMac.has(m))
 const strongConflict=!!(serial&&peerSerial&&serial!==peerSerial||uuid&&peerUuid&&uuid!==peerUuid)
 const computerSystem=limited?.kind==='server'&&typeof limited.resource==='string'&&/^\/redfish\/v1\/Systems\/[^\/?#%]+$/.test(limited.resource)
 const paired=clean&&limited?.kind===sshKind&&!strongConflict&&
   (serial&&serial===peerSerial||computerSystem&&uuid&&uuid===peerUuid||shared.length===1)?limited:undefined
 const correlation=paired?'pair:'+identityHash(lease,target,serial??uuid??shared[0]):undefined
 const result:DiscoverySample[]=[]
 function sample(channel:DiscoverySample['channel'], o:Record<string,unknown>, kind:'node'|'switch', address:unknown, rel?:string, trust=true):DiscoverySample{
   const macs=trust&&Array.isArray(o.permanent_ethernet_macs)?o.permanent_ethernet_macs.flatMap(value=>typeof value==='string'?[{value,permanent:true,physicalEthernet:true}]:[]):[]
   const memory=channel==='inband_ssh'?num(o.memory_bytes):num(o.memory_gib)
   const ip=typeof address==='string'&&isIP(address)>0?address:undefined
   const health=typeof o.health==='string'?o.health.toUpperCase():''
   return {channel,sampledAt,kind,sourceKey:'mcp:'+provider,...optionalText('hostname',o.hostname),...optionalText('address',ip),
     ...(trust?{...optionalText('serial',o.serial),...(kind==='node'?optionalText('systemUuid',o.uuid):{}),permanentMacs:macs}:{}),
     ...optionalText('deviceCorrelation',rel),...(health==='OK'?{health:'healthy'}:health==='WARNING'?{health:'degraded'}:health==='CRITICAL'?{health:'unhealthy'}:{}),
     details:{...optionalText('manufacturer',o.manufacturer),...optionalText('model',o.model),...optionalText('os',o.os),
      ...(trust&&channel==='inband_ssh'&&row.status==='succeeded'&&!channels.ssh?optionalText('kernel',o.kernel):{}),
      ...optionalText('cpu',o.cpu??o.processor_model),...(memory===undefined?{}:{memoryKiB:channel==='inband_ssh'?Math.floor(memory/1024):memory*1024*1024})}}
 }
 if(s)result.push(sample('inband_ssh',s,s.node_type==='switch'?'switch':'node',s.address,correlation,!conflict&&!strongConflict))
 for(const rAsset of inspect)result.push(sample('outband_redfish',rAsset,rAsset.kind==='switch'?'switch':'node',r!.address,rAsset===paired?correlation:undefined,!conflict&&!strongConflict&&r?.identity_incomplete!==true))
 return result
}
export function discoveryReceipt(events:unknown[],state:unknown,provider:string,lease:string){
 const slots=new Map<string,Record<string,unknown>>();let summary:Record<string,unknown>|undefined
 function examine(event:unknown){
   if(!record(event))return
   if(!record(event.data))return
   const data=event.data
   if(typeof data.discovery_outcome==='string')summary=data
   const row=data.asset_discovery
   if(record(row)&&typeof row.target==='string')slots.set(row.target,row)
 }
 for(const e of events)examine(e)
 if(summary&&Array.isArray(summary.command_results))summary.command_results.forEach(examine)
 const outcome=summary?.discovery_outcome
 const total=num(summary?.total),successful=num(summary?.succeeded)
 if(!terminalState(state)||typeof outcome!=='string'||!['complete','partial','failed','canceled'].includes(outcome))fail('incomplete_discovery_receipt')
 const successfulOutcome=taskState(state)==='COMPLETE'&&(outcome==='complete'||outcome==='partial')
 if(successfulOutcome&&(total===undefined||successful===undefined||total!==slots.size||successful>total))fail('incomplete_discovery_coverage')
 const observations=[...slots.values()].flatMap(row=>rowSample(provider,lease,row))
 return {observations,success:successfulOutcome,coverage:successfulOutcome&&total?successful!/total:null,reason:successfulOutcome?(outcome==='partial'?'partial_results':null):'remote_discovery_failed'}
}
