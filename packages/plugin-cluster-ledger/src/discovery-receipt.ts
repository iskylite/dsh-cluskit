import {isDeepStrictEqual} from 'node:util'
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
 const targetIsIp=isIP(target)!==0
 function sample(channel:DiscoverySample['channel'], o:Record<string,unknown>, kind:'node'|'switch', address:unknown, rel?:string, trust=true):DiscoverySample{
   const macs=trust&&Array.isArray(o.permanent_ethernet_macs)?o.permanent_ethernet_macs.flatMap(value=>typeof value==='string'?[{value,permanent:true,physicalEthernet:true}]:[]):[]
   const memory=channel==='inband_ssh'?num(o.memory_bytes):num(o.memory_gib)
   const ip=typeof address==='string'&&isIP(address)>0?address:undefined
   const health=typeof o.health==='string'?o.health.toUpperCase():''
   const reported=str(o.hostname)
   // Hostname vs IP precedence:
   // - If user target is a hostname, in-band hostname uses target and preserves differing reported hostname in details.
   // - If user target is an IP, keep the node's own reported hostname.
   // - Out-of-band BMC records keep target for scope ownership without overwriting the node's primary name.
   const effectiveHostname=channel==='inband_ssh'&&!targetIsIp?target:reported
   const reportedDetail=channel==='inband_ssh'&&!targetIsIp&&reported&&reported!==target?{reportedHostname:reported}:{}
   const nodeType=channel==='inband_ssh'?str(o.node_type):undefined
   const superpodProduct=channel==='inband_ssh'?str(o.superpod_product):undefined
   const bmcAddress=channel==='inband_ssh'&&typeof o.bmc_address==='string'&&isIP(o.bmc_address)>0?o.bmc_address:undefined
   return {channel,sampledAt,kind,sourceKey:'mcp:'+provider,...optionalText('target',target),...optionalText('hostname',effectiveHostname),...optionalText('address',ip),
     ...(trust?{...optionalText('serial',o.serial),...(kind==='node'?optionalText('systemUuid',o.uuid):{}),permanentMacs:macs}:{}),
     ...optionalText('deviceCorrelation',rel),...(health==='OK'?{health:'healthy'}:health==='WARNING'?{health:'degraded'}:health==='CRITICAL'?{health:'unhealthy'}:{}),
     details:{...optionalText('manufacturer',o.manufacturer),...optionalText('model',o.model),...optionalText('os',o.os),...reportedDetail,
      ...(nodeType?{nodeType}:{}),...(superpodProduct?{superpodProduct}:{}),...(bmcAddress?{bmcAddress}:{}),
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

// Only a reviewed, finite in-band batch. Do not coerce hostnames, expand ranges,
// trust the last row for a target or turn a multi-host receipt into a single-host
// kernel/maintenance proof. The grant is the original lease, not today's plan.
export function reviewedBatchReceipt(events:unknown[],state:string,provider:string,lease:string,job:string,targets:string[]){
 type Row=Record<string,unknown>
 const reject=():never=>fail('discovery_scope_mismatch')
 const allowed=new Set(targets)
 if(allowed.size!==targets.length||targets.length<2||targets.length>10||
    targets.some(t=>typeof t!=='string'||isIP(t)!==4))return reject()
 const ok=(v:unknown)=>v===undefined||v===0
 const valid=(v:Row)=>[v.task_id,v.main_id].every(id=>id===undefined||id===job)&&
  !v.truncated&&!v.summary_omitted&&!v.manifest_error
 const stream=new Map<string,Row>(),mirror=new Map<string,Row>(),markers:Row[]=[]
 let summary:Row|undefined
 function collect(items:unknown[],nested:boolean){
  const rows=nested?mirror:stream
  let marker=false
  for(const e of items){
   if(!record(e)||!record(e.data)||!valid(e)||!valid(e.data))return reject()
   const d=e.data
   // A completed transport may report members that failed, but not a failed
   // summary or contradictory coverage. Never consume rows from that case.
   if(state==='COMPLETE'&&(Object.hasOwn(d,'discovery_outcome')||d.cli_summary===true)&&
      [e,d].some(v=>v.error||!ok(v.code)||!ok(v.exit_code)||
       v.partial_results!==undefined&&v.partial_results!==(d.discovery_outcome==='partial')))return reject()
   if(Object.hasOwn(d,'discovery_outcome')){
    if(nested||summary||e.node||e.event!==undefined&&e.event!=='summary'||d.asset_discovery!==undefined||d.cli_summary!==undefined||
       [e.state,d.state].some(s=>s!==undefined&&taskState(s)!==state))return reject()
    summary=d
    continue
   }
   if(e.event!==undefined&&e.event!=='result'||d.command_results!==undefined)return reject()
   if(d.cli_summary===true){
    if(marker||e.node||d.asset_discovery!==undefined||
       e.state!==undefined&&e.state!==''&&e.state!=='succeeded')return reject()
    marker=true;markers.push(d)
    continue
   }
   const r=d.asset_discovery
   if(!record(r)||typeof r.target!=='string'||!allowed.has(r.target)||e.node!==r.target||rows.has(r.target)||
      r.redfish!==undefined||r.management_endpoint!==undefined||d.observations!==undefined||
      !valid(r)||typeof r.observed_at!=='string'||!Number.isSafeInteger(Date.parse(r.observed_at))||Date.parse(r.observed_at)<0)return reject()
   const ssh=record(r.ssh)?r.ssh:undefined
   if(r.ssh!==undefined&&(!ssh||ssh.address!==r.target||!valid(ssh)))return reject()
   if(r.status==='succeeded'){
    if(!ssh||r.errors||r.failure_kinds||r.identity_conflict||e.state!==undefined&&e.state!=='succeeded'||
       [e,d,r,ssh].some(v=>v.error||v.partial_results||!ok(v.code)||!ok(v.exit_code)))return reject()
    if(r.observation!==undefined&&(!record(r.observation)||r.observation.address!==r.target||
       typeof ssh.serial!=='string'||r.observation.serial!==ssh.serial))return reject()
   }else if(typeof r.status!=='string'||!['failed','partial','canceled'].includes(r.status)||r.observation!==undefined||
      e.state!==undefined&&e.state!==(r.status==='canceled'?'canceled':'failed'))return reject()
   rows.set(r.target,d)
  }
 }
 collect(events,false)
 if(!summary)return reject()
 if(summary.command_results!==undefined){
  if(!Array.isArray(summary.command_results))return reject()
  collect(summary.command_results,true)
  if(mirror.size!==allowed.size)return reject()
 }
 if(stream.size&&stream.size!==allowed.size)return reject()
 const rows=stream.size?stream:mirror
 const observations:DiscoverySample[]=[],success=new Map<string,unknown>()
 let partial=0,canceled=0
 for(const ip of targets){
  const data=rows.get(ip)
  if(!data||!record(data.asset_discovery)||stream.size&&mirror.size&&!isDeepStrictEqual(data,mirror.get(ip)))return reject()
  const r=data.asset_discovery
  if(r.status==='partial')partial++
  if(r.status==='canceled')canceled++
  if(r.status!=='succeeded')continue
  const [sample]=rowSample(provider,lease,r)
  if(!sample||sample.channel!=='inband_ssh'||sample.address!==ip)return reject()
  success.set(ip,sample.serial)
  observations.push(sample)
 }
 const failed=targets.length-success.size-canceled
 for(const s of [summary,...markers]){
  if(s.total!==targets.length||s.succeeded!==success.size||!ok(s.skipped)||!ok(s.cancelled)||
     (s.failed??0)!==failed||(s.partial??0)!==partial||(s.canceled??0)!==canceled)return reject()
  if(s.observations!==undefined){
   if(!Array.isArray(s.observations))return reject()
   const seen=new Set<string>()
   for(const o of s.observations){
    if(!record(o)||typeof o.address!=='string'||typeof o.serial!=='string'||seen.has(o.address)||success.get(o.address)!==o.serial)return reject()
    seen.add(o.address)
   }
  }
 }
 if(!terminalState(state))return reject()
 if(state!=='COMPLETE'){
  if(summary.discovery_outcome!==(state==='FAILED'?'failed':'canceled'))return reject()
  return {observations:[],success:false,coverage:null,reason:'remote_discovery_failed'}
 }
 if(canceled||summary.discovery_outcome!==(failed?'partial':'complete')||!failed&&summary.partial_results)return reject()
 return {observations,success:true,coverage:success.size/targets.length,reason:failed?'partial_results':null}
}
