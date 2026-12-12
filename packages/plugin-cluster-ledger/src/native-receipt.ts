import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {nativeReceiptIn,nativeSourceIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {record,taskState} from './discovery-receipt.ts'
import {nhcInbandScope} from './nhc-evidence.ts'
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Row=Record<string,unknown>
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null
const zero=(v:unknown)=>v===undefined||v===0
const clean=(r:Row)=>r.truncated!==true&&r.partial_results!==true&&!r.error&&zero(r.code)&&zero(r.exit_code)
const validObservation=(v:unknown,ip:string,serial:unknown)=>record(v)&&v.address===ip&&typeof serial==='string'&&v.serial===serial
const counters=(r:Row)=>r.total===1&&r.succeeded===1&&[r.failed,r.partial,r.skipped,r.canceled,r.cancelled].every(zero)&&clean(r)

// Independent of discoveryReceipt's last-row-wins collection semantics. One
// streamed row and its exact command_results mirror are one result. Additional
// rows in either channel, even if later normalized away, cannot prove scope.
export function nativeSummary(events:unknown[],state:string,job:string,ip:string){
 let summary:Row|undefined,stream:Row|undefined,mirror:Row|undefined,valid=taskState(state)==='COMPLETE'
 let cli=false,cliMirror=false,streamCount=0,mirrorCount=0
 const projections:unknown[]=[]
 function inspect(e:unknown,nested:boolean){
  if(!record(e)||!record(e.data)){valid=false;return}
  const data=e.data
  if(!clean(e)||!clean(data)||e.task_id!==undefined&&e.task_id!==job||e.main_id!==undefined&&e.main_id!==job)valid=false
  if(data.observations!==undefined)projections.push(data.observations)
  if(Object.hasOwn(data,'discovery_outcome')){
   if(nested||summary||e.event!==undefined&&e.event!=='summary'||data.asset_discovery!==undefined||data.cli_summary!==undefined||e.node||
     e.state!==undefined&&taskState(e.state)!=='COMPLETE'||data.state!==undefined&&taskState(data.state)!=='COMPLETE'||
     data.task_id!==undefined&&data.task_id!==job||data.summary_omitted===true||data.manifest_error)valid=false
   summary=data;return
  }
  if(e.event!==undefined&&e.event!=='result'||data.command_results!==undefined||data.task_id!==undefined&&data.task_id!==job)valid=false
  if(data.cli_summary===true){
   if(e.node||e.state!==undefined&&e.state!==''&&e.state!=='succeeded'||data.asset_discovery!==undefined||!counters(data)||(nested?cliMirror:cli))valid=false
   if(nested)cliMirror=true;else cli=true
   return
  }
  if(e.node!==ip||e.state!==undefined&&e.state!=='succeeded'||!record(data.asset_discovery)||(nested?mirror:stream))valid=false
  if(nested){mirror=data;mirrorCount++}else{stream=data;streamCount++}
 }
 for(const e of events)inspect(e,false)
 const s:Row=summary??{}
 if(s.command_results!==undefined){
  if(!Array.isArray(s.command_results)||s.command_results.length>2)valid=false
  else for(const e of s.command_results)inspect(e,true)
  if(!mirror)valid=false
 }
 if(stream&&mirror){try{if(!isDeepStrictEqual(stream,mirror))valid=false}catch{valid=false}}
 const asset=(stream??mirror) as Row|undefined
 const row:Row=asset&&record(asset.asset_discovery)?asset.asset_discovery:{}
 const ssh:Row=record(row.ssh)?row.ssh:{}
 const sampledAt=typeof row.observed_at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(row.observed_at)?count(Date.parse(row.observed_at)):null
 const outcome=typeof s.discovery_outcome==='string'&&['complete','partial','failed','canceled'].includes(s.discovery_outcome)?s.discovery_outcome:null
 const target=row.target===ip?ip:null
 if(row.observation!==undefined&&!validObservation(row.observation,ip,ssh.serial))valid=false
 for(const list of projections)if(!Array.isArray(list)||list.length>1||list.length===1&&!validObservation(list[0],ip,ssh.serial))valid=false
 const complete=valid&&outcome==='complete'&&counters(s)&&sampledAt!==null&&target!==null&&
   row.status==='succeeded'&&clean(row)&&ssh.address===ip&&clean(ssh)&&
   typeof ssh.node_type==='string'&&['compute','superpod_compute'].includes(ssh.node_type)&&
   row.identity_conflict!==true&&!row.redfish&&!row.management_endpoint&&!row.errors&&!row.failure_kinds
 return {complete,target,streamCount,mirrorCount,sampledAt,outcome,total:count(s.total),succeeded:count(s.succeeded),
   failed:count(s.failed),partial:count(s.partial),canceled:count(s.canceled),skipped:count(s.skipped)}
}

export function retainNativeReceiptIn(d:Tx,id:string,events:unknown[],state:string){
 const pin=nativeSourceIn(d,id)
 if(!pin)return
 const {source,ip,sourceSha}=pin
 const summary=nativeSummary(events,state,String(source.remote_scan_id),ip)
 const text=JSON.stringify({version:1,sourceSha,requested:ip,...summary})
 d.prepare('INSERT INTO discovery_native_receipts VALUES(?,?,?)').run(id,text,digest(text))
}

// No own discovery, receipt replay, ticket mutation or release. The caller
// must independently prove a current Wait and its exact authorized lease.
export type DiscoveryExpectation={
 leaseId:string;requestKey:string;job:string;provider:string;providerRevision:number;planId:string;planRevision:number;
 objectRef:string;physicalKey:string;observationId:string;address:string;generation:number;after:number;checkedBy:number
}
export function exactNativeObservationIn(d:Tx,q:DiscoveryExpectation){
 const pin=nativeReceiptIn(d,q.leaseId)
 if(!pin)return null
 const {source:r,proof:p,originGeneration,ip,planRevision}=pin
 if(p.complete!==true||p.streamCount!==0&&p.streamCount!==1||p.mirrorCount!==0&&p.mirrorCount!==1||
   p.streamCount!==1&&p.mirrorCount!==1||![p.failed,p.partial,p.canceled,p.skipped].every(v=>v===0||v===null)||
   p.target!==ip||p.total!==1||p.succeeded!==1||p.outcome!=='complete'||
   r.status!=='completed'||r.reason!==null||r.observation_count!==1||r.coverage!==100||
   r.request_key!==q.requestKey||r.remote_scan_id!==q.job||r.provider_id!==q.provider||r.provider_revision!==q.providerRevision||
   r.plan_id!==q.planId||planRevision!==q.planRevision||ip!==q.address||r.generation!==q.generation||originGeneration!==q.generation||
   !Number.isSafeInteger(q.after)||q.after<0||!Number.isSafeInteger(q.checkedBy)||
   typeof r.started_at!=='number'||typeof r.submitted_at!=='number'||typeof r.received_at!=='number'||typeof p.sampledAt!=='number'||
   !(q.after<r.started_at&&r.started_at<=r.submitted_at&&r.submitted_at<=p.sampledAt&&p.sampledAt<=r.received_at&&r.received_at<=q.checkedBy)||
   !d.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_generation=? AND recovery_quarantine=0').get(q.generation))return null
 const o=d.prepare(`SELECT observation_id,payload_json,sampled_at,received_at FROM discovery_observations
    WHERE channel='inband_ssh' AND object_ref=? AND sampled_at<=? ORDER BY sampled_at DESC,observation_id LIMIT 1`).get(q.objectRef,q.checkedBy)
 if(!o||o.observation_id!==q.observationId||o.sampled_at!==p.sampledAt||o.received_at!==r.received_at||
   digest('['+String(o.payload_json)+']')!==r.input_digest||
   'obs:'+digest(JSON.stringify([q.leaseId,JSON.parse(String(o.payload_json))]))!==q.observationId)return null
 const c=d.prepare(`SELECT 1 FROM discovery_candidates WHERE batch_id=? AND status='admitted' AND admitted_asset_ref=?
  AND json_array_length(payload_json,'$.observationIds')=1 AND json_extract(payload_json,'$.observationIds[0]')=?`).get(q.leaseId,q.objectRef,q.observationId)
 if(!c)return null
 const scope=nhcInbandScope(d,q.objectRef,q.checkedBy),t=scope.targets[0]
 return scope.targets.length===1&&!scope.uncovered.length&&t?.node===q.objectRef&&t.key===q.physicalKey&&t.addr===ip?
   {observationId:q.observationId,receiptSha:pin.digest}:null
}

type IncidentObservation=Pick<DiscoveryExpectation,'objectRef'|'physicalKey'|'observationId'|'address'|'generation'|'after'|'checkedBy'>
// A marked receipt can disqualify a sample, never authorize a recheck. A
// legacy/manual row (null) must not become an exact lease by IP/time matching.
// Check the independent batch digest too: removing the candidate must not
// silently downgrade a native observation to an unmarked legacy observation.
export function repairObservationPinIn(d:Tx,q:IncidentObservation){
 if(!q.observationId.startsWith('obs:'))return null
 const reject=():never=>{throw Error('incident_repair_rediscovery_required')}
 const links=d.prepare(`SELECT c.batch_id,n.lease_id,CASE WHEN json_valid(l.binding_json)
  THEN json_type(l.binding_json,'$.originGeneration') END AS marked
  FROM discovery_candidates c LEFT JOIN discovery_scan_leases l ON l.lease_id=c.batch_id
  LEFT JOIN discovery_native_receipts n ON n.lease_id=c.batch_id
  WHERE instr(c.payload_json,?)>0 AND EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(c.payload_json)
   THEN c.payload_json END,'$.observationIds') x WHERE x.value=?)`).all(q.observationId,q.observationId)
 if(!links.some(x=>x.lease_id!==null||x.marked!==null)){
  const o=d.prepare('SELECT payload_json FROM discovery_observations WHERE observation_id=?').get(q.observationId)
  if(!o)return reject()
  const payload=String(o.payload_json)
  for(const row of d.prepare(`SELECT b.batch_id FROM discovery_identity_batches b
    JOIN discovery_scan_leases l ON l.lease_id=b.batch_id LEFT JOIN discovery_native_receipts n ON n.lease_id=b.batch_id
    WHERE b.input_digest=? AND (n.lease_id IS NOT NULL OR CASE WHEN json_valid(l.binding_json)
      THEN json_type(l.binding_json,'$.originGeneration') END IS NOT NULL)`).all(digest('['+payload+']'))){
   if('obs:'+digest(JSON.stringify([row.batch_id,JSON.parse(payload)]))===q.observationId)return reject()
  }
  return null
 }
 if(links.length!==1||!links[0]?.lease_id)return reject()
 const leaseId=String(links[0].lease_id)
 const source=nativeReceiptIn(d,leaseId)??reject(),r=source.source
 const proof=exactNativeObservationIn(d,{...q,leaseId,requestKey:String(r.request_key),job:String(r.remote_scan_id),
  provider:String(r.provider_id),providerRevision:Number(r.provider_revision),planId:String(r.plan_id),planRevision:source.planRevision})
 return proof?{leaseId,...proof}:reject()
}
