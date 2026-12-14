import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {validateNativeReceiptsIn} from '../packages/plugin-ops-store/src/native-discovery-receipt.ts'
import {AssetIdentity,DiscoveryService} from '../packages/plugin-cluster-ledger/src/index.ts'
import {reviewedBatchReceipt} from '../packages/plugin-cluster-ledger/src/discovery-receipt.ts'

const a='192.0.2.8',b='192.0.2.9',foreign='192.0.2.77',targets=[a,b],job='discover-1'
const key='reviewed-plan:'+'c'.repeat(64)
const read=(events:unknown[],scope=targets)=>reviewedBatchReceipt(events,'COMPLETE','source','lease',job,scope)
const item=(target:string,address=target)=>({node:target,state:'succeeded',code:0,data:{asset_discovery:{
 target,status:'succeeded',observed_at:new Date(1300).toISOString(),ssh:{address,node_type:'compute',serial:'TEST-'+target.slice(-1)+'-SERVER'}}}})
const left=item(a),right=item(b)
const counts={total:2,succeeded:2,partial:0,failed:0,canceled:0,skipped:0}
const end={state:'COMPLETE',data:{discovery_outcome:'complete',task_id:job,...counts}}
const mirror=(rows:unknown[])=>({...end,data:{...end.data,command_results:rows}})
const cli={node:'',state:'',code:0,data:{...counts,cli_summary:true,observations:[{address:a,serial:'TEST-8-SERVER'}]}}
const valid=[left,right,cli,mirror([right,left,cli])]
it('binds the exact original IPv4 set, treating the CLI results and their equal command_results mirror as one receipt',()=>{
 for(const events of [valid,[right,left,end],[mirror([right,left])]]){
  const r=read(events)
  expect(r.observations.map(o=>o.address)).toEqual(targets)
  expect(r).toMatchObject({success:true,coverage:1,reason:null})
 }
 const ten=Array.from({length:10},(_,i)=>'192.0.2.'+(i+1))
 expect(read([...ten.map(t=>item(t)),{data:{...end.data,total:10,succeeded:10}}],ten).observations).toHaveLength(10)
})
const fail={node:b,state:'failed',code:1,data:{asset_discovery:{target:b,status:'failed',observed_at:new Date(1300).toISOString(),errors:{ssh:'unavailable'}}}}
const partial={state:'COMPLETE',data:{...end.data,succeeded:1,failed:1,discovery_outcome:'partial',partial_results:true}}
it('keeps only individually verified successes in complete partial coverage, never identity from an unsuccessful member',()=>{
 const incomplete={...fail,data:{asset_discovery:{...right.data.asset_discovery,status:'partial',identity_conflict:true}}}
 for(const events of [[left,fail,partial],[left,incomplete,{data:{...partial.data,partial:1}}]]){
  const r=read(events)
  expect(r.observations.map(o=>o.address)).toEqual([a])
  expect(r).toMatchObject({success:true,coverage:.5,reason:'partial_results'})
 }
 expect(read([fail,{...fail,node:a,data:{asset_discovery:{...fail.data.asset_discovery,target:a}}},{data:{...partial.data,succeeded:0,failed:2}}]).observations).toHaveLength(0)
})
const variants:Record<string,unknown[]>={
 foreign:[left,item(foreign),end],wrongSsh:[item(a,b),right,end],wrongNode:[left,{...right,node:a},end],
 duplicate:[left,left,right,end],extra:[left,right,item(foreign),end],missing:[left,end],missingFailed:[left,partial],
 hiddenShadow:[left,right,mirror([left,item(b,foreign)])],mirrorRepeat:[mirror([left,right,left])],incompleteStream:[left,mirror([left,right])],
 redfish:[{...left,data:{asset_discovery:{...left.data.asset_discovery,redfish:{address:foreign}}}},right,end],
 hiddenObservation:[left,right,{data:{...end.data,observations:[{address:foreign,serial:'X'}]}}],
 otherJob:[{...left,task_id:'foreign'},right,end],staleCounts:[left,right,partial],summaryTwice:[...valid,end],
 conflictingSummary:[left,right,{...end,code:1}],summaryError:[left,right,{data:{...end.data,error:'failed'}}],
 failedMarker:[left,right,{...cli,state:'failed'},end],markerError:[left,right,{...cli,data:{...cli.data,exit_code:1}},end],
 tornEnvelope:[left,right,{...end,partial_results:true}],falsePartial:[left,fail,{data:{...partial.data,partial_results:false}}],
 badSummary:[left,right,{data:{...end.data,total:1}}],badCli:[left,right,{...cli,data:{...cli.data,failed:1}},end],
 mixedOutcomes:[left,fail,end],missingSsh:[left,{...right,data:{asset_discovery:{...right.data.asset_discovery,ssh:undefined}}},end],
 missingNode:[left,{data:right.data},end],wrongFailed:[left,{...fail,node:foreign},partial],
}
for(const [name,events] of Object.entries(variants))it('rejects the entire untrustworthy batch: '+name,()=>{
 expect(()=>read(events)).toThrow('discovery_scope_mismatch')
})
it('rejects duplicated, invalid or oversized grants',()=>{
 for(const scope of [[a,a],[a,'host'],[a],Array.from({length:11},(_,i)=>'192.0.2.'+(i+1))])
   expect(()=>read(valid,scope)).toThrow('discovery_scope_mismatch')
})
it('rejects a bad original result before identity ingestion and reconciles only that existing lease and job on a later read',async()=>{
 const db=new OpsDatabase(':memory:',true),lease='lease'
 let at=1500,events=variants.wrongSsh!
 const seen:string[]=[],review={revision:1,discoverDigest:'a'.repeat(64),statusDigest:'b'.repeat(64),streamDigest:'c'.repeat(64)}
 const scope={targets},binding={...review,connectionId:'read',kind:'inband_ssh',scope,planRevision:3}
 const service=new DiscoveryService(db,{
  async observeDiscoveryLease(id:string,v:number){seen.push(id+':'+v);return {found:true,task_id:job,state:'COMPLETE',results_complete:true,results:events}},
  async dispatchDiscoveryLease(){seen.push('forbidden');throw Error('no dispatch')}
 } as never,new AssetIdentity(db),()=>at)
 try{
  db.writeTx(d=>{
   d.exec("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('read','native','stdio','{}','healthy',1,1)")
   d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,revision,updated_at,enabled) VALUES('plan','two','inband_ssh','read',?,'0 * * * *',3,900,0)").run(JSON.stringify({scope,review}))
   d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,binding_json) VALUES(?,'plan',?,?,1,1,1350,'read',1,1180,1200,?)").run(lease,key,job,JSON.stringify(binding))
   d.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id) VALUES('plan',1180,'running','pending_original_scan',1180,?)").run(lease)
  })
  const get=(table:string)=>db.readTx(d=>d.prepare('SELECT * FROM '+table).all())
  service.reconcilePending(at);await service.drain()
  expect(get('discovery_occurrences')).toMatchObject([{status:'running',reason:'discovery_scope_mismatch',observation_count:0}])
  expect(service.scanNow({planId:'plan',requestKey:key})).toMatchObject({leaseId:lease,outcomeUnknown:true,settledAt:null,remoteScanId:job})
  for(const table of ['discovery_observations','discovery_candidates','discovery_identity_batches','ops_assets'])expect(get(table)).toHaveLength(0)
  at+=31000;events=valid
  service.reconcilePending(at);await service.drain()
  expect(get('discovery_occurrences')).toMatchObject([{status:'completed',reason:null,observation_count:2}])
  expect(get('discovery_candidates')).toHaveLength(2)
  expect(get('ops_assets')).toHaveLength(0)
  expect(get('discovery_native_receipts')).toHaveLength(0)
  db.readTx(validateNativeReceiptsIn)
  expect(seen).toEqual(['lease:2','lease:3'])
 }finally{await service.close();db.close()}
})
