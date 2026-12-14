import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,existsSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {afterEach,expect,it,vi} from 'vitest'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import {DiscoveryService,type DiscoveryPlanInput} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {discoveryReceipt} from '../packages/plugin-cluster-ledger/src/discovery-receipt.ts'

const clean:(()=>void|Promise<void>)[]=[]
const fixture=fileURLToPath(new URL('./fixtures/g3-discovery-stdio.mjs',import.meta.url))
function temporary(){
 const home=mkdtempSync(join(tmpdir(),'dsh-d09-'));clean.push(()=>rmSync(home,{recursive:true,force:true}));return home
}
afterEach(async()=>{for(const f of clean.splice(0).reverse())await f();vi.unstubAllEnvs()})
async function setup(options:Record<string,unknown>={},split=false){
 const home=temporary(),control=join(home,'peer-options.json'),log=join(home,'wire-log.jsonl'),provider=join(home,'peer-ledger.json')
 const settings=(cfg:Record<string,unknown>)=>writeFileSync(control,JSON.stringify(cfg))
 settings(options)
 for(const [k,v] of Object.entries({DSH_G3_CONTROL:control,DSH_G3_LOG:log,DSH_G3_PROVIDER:provider}))vi.stubEnv(k,v)
 const command=join(home,'bin','clusconf')
 mkdirSync(dirname(command),{mode:0o700})
 // Disposable loopback MCP fixture, never the installed site utility.
 writeFileSync(command,'#!/bin/sh\nexec '+JSON.stringify(process.execPath)+' '+JSON.stringify(fixture)+'\n',{mode:0o700})
 if(split)writeFileSync(join(home,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 const store=split?openRuntimeStore(home,'ui',()=>{}):openStore(home,()=>{});clean.push(()=>store.close())
 if('controlPlane' in store)Object.assign(store.db,{controlPlane:store.controlPlane})
 const gateway=new Gateway(store.db,home);clean.push(()=>gateway.close());gateway.bindAssistant('fixture-assistant')
 const reviewer=installFixtureReadReviewer(store.db,gateway);clean.push(reviewer.close)
 const identity=new AssetIdentity(store.db)
 let now=Date.parse('2026-12-07T01:00:23Z')
 const service=new DiscoveryService(store.db,gateway,identity,()=>now);clean.push(()=>service.close())
 const preview=gateway.preview({transport:'stdio',command,args:['mcp'],env:['DSH_G3_CONTROL','DSH_G3_LOG','DSH_G3_PROVIDER']})
 const c=gateway.save({name:'g3 local fixture',config:preview.config,previewDigest:preview.digest})
 const received=await gateway.syncTools(c),d=(name:string)=>received.tools!.find(t=>t.toolName===name)!.digest
 for(const name of ['discover','task_status','task_stream','scan_hosts'])reviewer.review({...c,toolName:name,digest:d(name)},'fixture-assistant')
 const input:DiscoveryPlanInput={name:'read-only synthetic inventory',sourceKind:'mcp_source',connectionId:c.connectionId,
   scope:{targets:['synthetic']},cronExpr:'0 * * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',
   review:{revision:c.revision,discoverDigest:d('discover'),statusDigest:d('task_status'),streamDigest:d('task_stream')}}
 return {home,c,gateway,identity,service,store,input,settings,d,reviewer,time:()=>now,at:(t:number)=>{now=t},
   wire:()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l) as {name:string;args:Record<string,unknown>}):[]}
}
it('projects source, plan and running without probe; job anchor is stored before polling pages',async()=>{
 const f=await setup({multi:true,partial:true})
 expect(f.service.setupStatus().status).toBe('no_active_plan')
 expect(f.wire()).toEqual([])
 const p=f.service.savePlan(f.input)
 expect(f.service.setupStatus(p.planId).status).toBe('waiting_for_result')
 const receipt=f.service.scanNow({...p,requestKey:'g3-first'})
 expect(receipt.state).toBe('pending_original_scan')
 await f.service.drain()
 expect(f.wire()).toEqual([
  {name:'discover',args:{protocol:'both',nodes:'synthetic',idempotency_key:'g3-first',sync:false}},
  {name:'task_status',args:{task_id:'discover-g3-abc',include_results:true}},
  {name:'task_stream',args:{task_id:'discover-g3-abc',from_seq:5,limit:200,wait_ms:0,event_filter:'result|summary'}},
  {name:'task_stream',args:{task_id:'discover-g3-abc',from_seq:8,limit:200,wait_ms:0,event_filter:'result|summary'}}
 ])
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'observations_available',reason:'partial_results',observationCount:2,coverage:0})
 const replay=f.service.scanNow({...p,requestKey:'g3-first'})
 expect(replay.leaseId).toBe(receipt.leaseId);expect(replay.remoteScanId).toBe('discover-g3-abc')
 expect(replay.settledAt).not.toBeNull()
 expect(f.gateway.tools('ordinary')).toEqual([])
})
it('pre-wire durable original lease, lost acceptance and restart reconcile only by original key',async()=>{
 const f=await setup({loseAccept:true,unknown:true})
 const p=f.service.savePlan(f.input)
 const first=f.service.scanNow({...p,requestKey:'g3-original'})
 expect(f.store.db.readTx(d=>d.prepare('SELECT request_key,submitted_at,outcome_unknown FROM discovery_scan_leases').get())).toEqual({request_key:'g3-original',submitted_at:null,outcome_unknown:1})
 await f.service.drain()
 expect(f.wire().map(x=>x.name)).toEqual(['discover'])
 expect(()=>f.service.scanNow({...p,requestKey:'g3-new'})).toThrow('pending_original_scan')
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'waiting_for_result',outcomeUnknown:true,coverage:null})
 await f.service.close()
 const next=new DiscoveryService(f.store.db,f.gateway,f.identity,f.time);clean.push(()=>next.close())
 f.at(f.time()+31_000);next.reconcilePending(f.time());await next.drain()
 expect(f.wire().at(-1)).toEqual({name:'task_status',args:{idempotency_key:'g3-original',tool:'discover',include_results:true}})
 expect(next.setupStatus(p.planId)).toMatchObject({status:'waiting_for_result',outcomeUnknown:true,coverage:null})
 f.settings({multi:true})
 f.at(f.time()+31_000);next.reconcilePending(f.time());await next.drain()
 expect(next.setupStatus(p.planId)).toMatchObject({status:'observations_available',outcomeUnknown:false,coverage:100})
 expect(f.wire().filter(x=>x.name==='discover')).toHaveLength(1)
 expect(f.store.db.readTx(d=>d.prepare('SELECT version,remote_scan_id,settled_at FROM discovery_scan_leases WHERE lease_id=?').get(first.leaseId))).toMatchObject({version:3,remote_scan_id:'discover-g3-abc',settled_at:f.time()})
})
it('quarantine retains an unpinned legacy discovery lease as unknown and never silently backfills a reviewed principal',async()=>{
 const f=await setup({running:true})
 const p=f.service.savePlan(f.input)
 f.service.scanNow({...p,requestKey:'g3-restored'})
 await f.service.drain()
 f.store.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1;UPDATE mcp_connections SET enabled=0,handshake_state=\'pending\';'))
 expect(()=>f.service.scanNow({...p,requestKey:'g3-no-active'})).toThrow('quarantine_active')
 f.settings({})
 f.at(p.nextScheduledAt)
 f.service.tick(f.time());await f.service.drain()
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'run_skipped',reason:'recovery_quarantine'})
 expect(f.store.db.readTx(d=>d.prepare('SELECT settled_at,outcome_unknown FROM discovery_scan_leases').get())).toEqual({settled_at:null,outcome_unknown:1})
 // The pre-Action discovery lease has no frozen semantic/principal pin.
 // It stays unresolved rather than manufacturing a reviewed provider identity.
 expect(f.wire().filter(x=>x.name==='task_status')).toHaveLength(1)
 expect(f.store.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_assets').get())?.n).toBe(0)
 expect(f.wire().filter(x=>x.name==='discover')).toHaveLength(1)
 expect(f.wire().at(-1)?.args).toEqual({task_id:'discover-g3-abc',include_results:true})
})
it('uses saved IANA clock, logs skips/catch-up once, and does not redispatch scheduled time across edits',async()=>{
 const f=await setup({})
 const p=f.service.savePlan({...f.input,cronExpr:'0 10-13 * * *',misfirePolicy:'catch_up_once'})
 expect(new Date(p.nextScheduledAt).toISOString()).toBe('2026-12-07T02:00:00.000Z')
 f.at(Date.parse('2026-12-07T04:31:00Z'))
 f.service.tick(f.time());await f.service.drain()
 expect(f.wire().filter(x=>x.name==='discover')).toHaveLength(1)
 expect(f.store.db.readTx(d=>d.prepare('SELECT scheduled_at_utc,status,reason FROM discovery_occurrences ORDER BY scheduled_at_utc').all())).toEqual([
  {scheduled_at_utc:Date.parse('2026-12-07T02:00:00Z'),status:'skipped',reason:'misfire'},
  {scheduled_at_utc:Date.parse('2026-12-07T03:00:00Z'),status:'skipped',reason:'misfire'},
  {scheduled_at_utc:Date.parse('2026-12-07T04:00:00Z'),status:'completed',reason:null}
 ])
 f.service.savePlan({...f.input,planId:p.planId,revision:p.revision,cronExpr:'0 10-13 * * *',misfirePolicy:'catch_up_once'})
 f.service.tick(f.time());await f.service.drain()
 expect(f.wire().filter(x=>x.name==='discover')).toHaveLength(1)
})
it('distinguishes no observations, a sealed failure, stale review and an unavailable provider',async()=>{
 const f=await setup({observations:0})
 const p=f.service.savePlan(f.input)
 f.service.scanNow({...p,requestKey:'g3-empty'});await f.service.drain()
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'no_observations',observationCount:0})
 f.settings({fail:true});f.service.scanNow({...p,requestKey:'g3-failed'});await f.service.drain()
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'run_failed',coverage:null})
 expect(()=>f.service.savePlan({...f.input,planId:p.planId,revision:p.revision+1})).toThrow('revision_conflict')
 f.settings({drift:'discover'});await f.gateway.syncTools(f.c)
 expect(f.service.setupStatus(p.planId).status).toBe('source_unavailable')
 expect(()=>f.service.scanNow({...p,requestKey:'g3-stale-review'})).toThrow('schema_drift_revoked')
 expect(f.wire().filter(x=>x.name==='discover')).toHaveLength(2)
})
it('rejects invalid or oversized scopes without dispatch and recognizes the native catalogue independently of the command spelling',async()=>{
 const f=await setup()
 for(const scope of [{ipRange:['192.0.2.0/22']},{targets:['a','a']},{targets:['a:22']},{targets:['a'],bmcRange:['198.51.100.1/32']},{ipRange:['192.0.2.0/24'],bmcRange:['192.0.2.3/32']}])
  expect(()=>f.service.savePlan({...f.input,scope})).toThrow()
 const config={transport:'stdio',command:process.execPath,args:[fixture],env:['DSH_G3_CONTROL','DSH_G3_LOG','DSH_G3_PROVIDER']}
 const checked=f.gateway.preview(config),ref=f.gateway.save({name:'same tools, different command',config,previewDigest:checked.digest})
 const directory=await f.gateway.syncTools(ref),digest=(n:string)=>directory.tools!.find(t=>t.toolName===n)!.digest
 for(const toolName of ['discover','task_status','task_stream'])f.reviewer.review({...ref,toolName,digest:digest(toolName)},'fixture-assistant')
 expect(()=>f.gateway.discoveryCatalog({...ref,discoverDigest:digest('discover'),statusDigest:digest('task_status'),streamDigest:digest('task_stream')})).not.toThrow()
 expect(f.wire()).toEqual([])
})
it('executes an explicitly reviewed third-party read plan, then maps only same-row observations into review candidates',async()=>{
 const f=await setup()
 const selection={connectionId:f.c.connectionId,toolName:'scan_hosts',toolDigest:f.d('scan_hosts'),
  argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model' as const}
 const plan=f.service.saveToolPlan({...f.input,selection,enabled:true})
 expect(f.wire()).toEqual([]) // a saved/approved plan is not an immediate dispatch
 const r=f.service.scanNow({...plan,requestKey:'third-party-original'})
 await f.service.drain()
 expect(f.wire()).toEqual([{name:'scan_hosts',args:{targets:['synthetic']}}])
 const evidence=f.service.mappingSource(r.leaseId)
 expect(evidence.data).toMatchObject({inventory:[{host:'synthetic',ip:'192.0.2.8',sn:'THIRD-PARTY-01'},{host:'other',ip:'192.0.2.9',sn:'THIRD-PARTY-02'}]})
 expect(()=>f.service.mapCandidates(r.leaseId,evidence.sha256,[{kind:'node',address:'192.0.2.8',hostname:'synthetic',serial:'THIRD-PARTY-02'}])).toThrow('mcp_mapping_not_in_evidence')
 expect(()=>f.service.mapCandidates(r.leaseId,evidence.sha256,[{kind:'node',address:'192.0.2.9',hostname:'other',serial:'THIRD-PARTY-02'}])).toThrow('mcp_mapping_outside_scope')
 expect(f.service.mapCandidates(r.leaseId,evidence.sha256,[{kind:'node',address:'192.0.2.8',hostname:'synthetic',serial:'THIRD-PARTY-01'}])).toMatchObject({observationCount:1})
 expect(f.identity.previewBatch(r.leaseId).items.filter(x=>x.status==='ready').length).toBe(1)
 expect(()=>f.service.mappingSource(r.leaseId)).toThrow('mcp_mapping_unavailable')
 expect(f.store.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM ops_assets').get()?.n)).toBe(0)
})
it('parks a scheduled third-party plan after two explicit failures with a durable assistant notice',async()=>{
 const f=await setup({fail:true})
 f.gateway.bindAssistant('fixture-assistant')
 const selection={connectionId:f.c.connectionId,toolName:'scan_hosts',toolDigest:f.d('scan_hosts'),
  argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model' as const}
 const p=f.service.saveToolPlan({...f.input,selection,enabled:true,cronExpr:'* * * * *'})
 f.at(p.nextScheduledAt);f.service.tick();await f.service.drain()
 expect(f.service.listPlans()[0]).toMatchObject({reviewState:'ready'})
 f.at(p.nextScheduledAt+60000);f.service.tick();await f.service.drain()
 expect(f.service.listPlans()[0]).toMatchObject({reviewState:'needs_review',reviewReason:'mcp_plan_provider_failed'})
 f.at(p.nextScheduledAt+120000);f.service.tick();await f.service.drain()
 expect(f.wire().map(w=>w.name)).toEqual(['scan_hosts','scan_hosts'])
 expect(f.store.db.readTx(d=>d.prepare('SELECT session_id,kind,reason FROM mcp_business_notices').all())).toEqual([
  {session_id:'fixture-assistant',kind:'needs_review',reason:'mcp_plan_provider_failed'}
 ])
})
it('positive UUID/MAC correlation needs observed peers; never turns manager UUID into hardware proof',()=>{
 const uuid='fae84fc0-895c-4ca2-b93b-b84f3868722e', mac='08:11:22:33:44:55'
 const ssh={uuid,address:'192.0.2.2',permanent_ethernet_macs:[mac]}
 const system={kind:'server',resource:'/redfish/v1/Systems/2',uuid,permanent_ethernet_macs:[mac]}
 const r={target:'synthetic',management_endpoint:'198.51.100.2',observed_at:'2026-12-07T01:00:00Z',ssh,redfish:{address:'198.51.100.2',assets:[system]}}
 function run(x:unknown){return discoveryReceipt([{data:{asset_discovery:x}},{data:{discovery_outcome:'complete',total:1,succeeded:1}}],'COMPLETE','provider','lease').observations}
 expect(run(r).map(o=>o.deviceCorrelation)).toEqual([expect.stringMatching(/^pair:/),expect.stringMatching(/^pair:/)])
 expect(new Set(run(r).map(o=>o.deviceCorrelation)).size).toBe(1)
 expect(run({...r,redfish:{...r.redfish,assets:[{kind:'manager',uuid}]}})).toMatchObject([{channel:'inband_ssh'}])
 expect(run({...r,management_endpoint:undefined}).map(o=>o.deviceCorrelation)).toEqual([undefined,undefined])
 expect(run({...r,ssh:{...ssh,uuid:undefined},redfish:{...r.redfish,assets:[{...system,uuid:undefined}]}}).every(o=>!!o.deviceCorrelation)).toBe(true)
})

it('cannot dispatch a reserved lease after a concurrent plan revision supersedes its review',async()=>{
 const f=await setup()
 const p=f.service.savePlan(f.input),initial=f.service.scanNow({...p,requestKey:'g3-revision-race'})
 f.service.savePlan({...f.input,...p,name:'new owner review'})
 await f.service.drain()
 expect(f.wire().filter(x=>x.name==='discover')).toEqual([])
 const row=f.store.db.readTx(d=>d.prepare('SELECT submitted_at,settled_at,outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(initial.leaseId))
 expect(row).toEqual({submitted_at:null,settled_at:expect.any(Number),outcome_unknown:0})
 expect(f.service.setupStatus(p.planId)).toMatchObject({status:'run_skipped',reason:'review_superseded'})
 const next=f.service.scanNow({planId:p.planId,requestKey:'g3-explicit-new-review'})
 expect(next.leaseId).not.toBe(initial.leaseId)
 await f.service.drain()
 expect(f.wire().filter(x=>x.name==='discover').map(x=>x.args.idempotency_key)).toEqual(['g3-explicit-new-review'])
})

async function splitDiscovery(){
 const f=await setup({},true)
 const daemon=openRuntimeStore(f.home,'daemon',()=>{});clean.push(()=>daemon.close())
 const db=Object.assign(daemon.db,{controlPlane:daemon.controlPlane})
 const gateway=new Gateway(db,f.home);clean.push(()=>gateway.close())
 const reviewer=installFixtureReadReviewer(db,gateway);clean.push(reviewer.close)
 const service=new DiscoveryService(db,gateway,new AssetIdentity(db),f.time);clean.push(()=>service.close())
 const selection={connectionId:f.c.connectionId,toolName:'scan_hosts',toolDigest:f.d('scan_hosts'),
  argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model' as const}
 return {...f,daemon:service,plan:{...f.input,selection,enabled:true,cronExpr:'* * * * *',misfirePolicy:'catch_up_once' as const}}
}
it('B02 owner rename must not drop due third-party discovery slots across split UI and daemon',async()=>{
 const f=await splitDiscovery()
 const first=f.service.saveToolPlan(f.plan)
 f.at(first.nextScheduledAt+65_000)
 const edited=f.service.saveToolPlan({...f.plan,planId:first.planId,revision:first.revision,name:'renamed'})
 f.service.tick();await f.service.drain()
 expect(f.wire()).toEqual([])
 f.daemon.tick();f.daemon.tick();await f.daemon.drain()
 const occurrences=f.store.db.readTx(d=>d.prepare('SELECT scheduled_at_utc,status,reason FROM discovery_occurrences ORDER BY scheduled_at_utc').all())
 expect({cursor:edited.nextScheduledAt,occurrences,wire:f.wire()}).toEqual({
  cursor:first.nextScheduledAt,occurrences:[
    {scheduled_at_utc:first.nextScheduledAt,status:'skipped',reason:'misfire'},
    {scheduled_at_utc:first.nextScheduledAt+60_000,status:'completed',reason:'mcp_mapping_required'}],
  wire:[{name:'scan_hosts',args:{targets:['synthetic']}}]})
})

function renewScanHead(f:Awaited<ReturnType<typeof splitDiscovery>>){
   const original=f.reviewer.authority.bindings('fixture-assistant').find(b=>b.definition.toolName==='scan_hosts')!
   for(const [i,action] of ['fixture.alt',original.definition.action].entries()){
    f.gateway.reviewToolSemantics({...f.c,sessionId:'fixture-assistant',toolName:'scan_hosts',digest:f.d('scan_hosts'),
      bindingId:original.bindingRef.bindingId,expectedRevision:original.revision+i,expectedBindingRevision:1,
      effect:'read',action,requestKey:'b02.review.'+i})
   }
   const renewed=f.reviewer.authority.bindings('fixture-assistant').find(b=>b.definition.toolName==='scan_hosts')!
   expect(renewed.bindingRef.sha256).toBe(original.bindingRef.sha256)
   expect(renewed.authorizationEpoch).toBeGreaterThan(original.authorizationEpoch)
}
it.each(['scope','zone','schedule','pause','policy','generation','review','legacy'] as const)('B02 must not carry old due slots across %s',async change=>{
 const f=await splitDiscovery()
 const p=f.service.saveToolPlan(f.plan)
 f.at(p.nextScheduledAt+65_000)
 if(change==='generation')f.store.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
 if(change==='review')renewScanHead(f)
 if(change==='legacy'){
   f.store.db.writeTx(d=>d.prepare('UPDATE discovery_plans SET scope_json=? WHERE id=?').run(JSON.stringify({scope:f.plan.scope}),p.planId))
   expect(f.service.listPlans()[0]?.scope).toEqual(f.plan.scope)
 }
 const edited=f.service.saveToolPlan({...f.plan,planId:p.planId,revision:p.revision,name:'renamed',
   ...change==='scope'?{scope:{targets:['other']}}:change==='zone'?{timezone:'UTC'}:change==='schedule'?{cronExpr:'*/2 * * * *'}:
     change==='pause'?{enabled:false}:change==='policy'?{misfirePolicy:'skip'}:{}})
 expect(edited.nextScheduledAt).toBeGreaterThan(f.time())
 if(change==='pause'){
  const resumed=f.service.saveToolPlan({...f.plan,planId:p.planId,revision:edited.revision,name:'resumed'})
  expect(resumed.nextScheduledAt).toBeGreaterThan(f.time())
 }
 f.daemon.tick();await f.daemon.drain()
 expect(f.wire()).toEqual([])
 expect(f.store.db.readTx(d=>d.prepare('SELECT * FROM discovery_occurrences').all())).toEqual([])
})
it('B02 keeps a queued scan on its own reviewed revision, hides cursor proof from plans, leases and calls',async()=>{
 const f=await splitDiscovery()
 const p=f.service.saveToolPlan(f.plan)
 const old=f.service.scanNow({...p,requestKey:'b02-queued'})
 expect(()=>f.service.saveToolPlan({...f.plan,...p,name:'cannot steal'})).toThrow('pending_original_scan')
 expect(()=>f.service.scanNow({...p,requestKey:'b02-duplicate'})).toThrow('pending_original_scan')
 const proof=f.store.db.readTx(d=>JSON.parse(String(d.prepare('SELECT scope_json FROM discovery_plans').get()!.scope_json)).cursorReview as string)
 expect(proof).toMatch(/^[0-9a-f]{64}$/u)
 const shown=f.service.listPlans(),lease=f.store.db.readTx(d=>d.prepare('SELECT * FROM discovery_scan_leases').get())
 expect(shown[0]).toMatchObject({scope:f.plan.scope,selection:f.plan.selection})
 expect(JSON.stringify({shown,lease})).not.toMatch(new RegExp('cursorReview|'+proof))
 f.service.tick();await f.service.drain();expect(f.wire()).toEqual([])
 f.daemon.tick();f.daemon.tick();await f.daemon.drain()
 expect(f.service.scanNow({...p,requestKey:'b02-queued'})).toMatchObject({leaseId:old.leaseId,state:'settled'})
 expect(f.wire()).toEqual([{name:'scan_hosts',args:{targets:['synthetic']}}])
})
it('B02 lost native acceptance is reconciled only against its original key, never converted to another producer',async()=>{
 const f=await splitDiscovery();f.settings({loseAccept:true})
 const p=f.service.savePlan(f.input)
 const r=f.service.scanNow({...p,requestKey:'b02-original'})
 f.daemon.tick();await f.daemon.drain()
 expect(()=>f.service.saveToolPlan({...f.plan,...p})).toThrow('pending_original_scan')
 f.settings({});f.at(f.time()+31_000)
 f.daemon.tick();f.daemon.tick();await f.daemon.drain()
 expect(f.wire()).toEqual([
  {name:'discover',args:{nodes:'synthetic',protocol:'both',idempotency_key:'b02-original',sync:false}},
  {name:'task_status',args:{idempotency_key:'b02-original',tool:'discover',include_results:true}}])
 expect(f.service.scanNow({...p,requestKey:'b02-original'})).toMatchObject({leaseId:r.leaseId,state:'settled'})
})
it('B02 malformed internal proof or one smuggled into scope cannot become a read request',async()=>{
 const f=await splitDiscovery()
 const p=f.service.saveToolPlan(f.plan)
 for(const e of [{scope:f.plan.scope,cursorReview:'invalid'},{scope:{...f.plan.scope,cursorReview:'0'.repeat(64)}}]){
  f.store.db.writeTx(d=>d.prepare('UPDATE discovery_plans SET scope_json=? WHERE id=?').run(JSON.stringify(e),p.planId))
  expect(()=>f.service.listPlans()).toThrow('invalid_discovery_scope')
  expect(()=>f.service.scanNow({...p,requestKey:'b02-bad'})).toThrow('invalid_discovery_scope')
 }
 expect(f.wire()).toEqual([])
})
it('B02 rechecks inherited historical slots before dispatch, without reinterpreting them under a replacement review',async()=>{
 const f=await splitDiscovery()
 const p=f.service.saveToolPlan(f.plan)
 f.at(p.nextScheduledAt+65_000)
 const changed=f.service.saveToolPlan({...f.plan,...p,name:'renamed'})
 expect(changed.nextScheduledAt).toBe(p.nextScheduledAt)
 f.daemon.tick()
 renewScanHead(f)
 await f.daemon.drain()
 expect(f.wire()).toEqual([])
 expect(f.store.db.readTx(d=>d.prepare('SELECT submitted_at,settled_at FROM discovery_scan_leases').get()))
   .toEqual({submitted_at:null,settled_at:expect.any(Number)})
})
it('B02 rename does not erase a read failure and re-review cannot catch up an old parked slot',async()=>{
 const f=await splitDiscovery()
 f.settings({fail:true})
 const p=f.service.saveToolPlan(f.plan)
 f.at(p.nextScheduledAt);f.daemon.tick();await f.daemon.drain()
 const renamed=f.service.saveToolPlan({...f.plan,...p,name:'renamed'})
 f.at(renamed.nextScheduledAt);f.daemon.tick();await f.daemon.drain()
 expect(f.service.listPlans()[0]).toMatchObject({reviewState:'needs_review'})
 f.at(renamed.nextScheduledAt+65_000)
 const edited=f.service.saveToolPlan({...f.plan,...renamed,name:'new review'})
 expect(edited.nextScheduledAt).toBeGreaterThan(f.time())
 f.daemon.tick();await f.daemon.drain()
 expect(f.wire().map(x=>x.name)).toEqual(['scan_hosts','scan_hosts'])
})
it('B02 old records lacking cursor proof still run normally via their original read path',async()=>{
 const f=await splitDiscovery()
 const p=f.service.saveToolPlan(f.plan)
 f.store.db.writeTx(d=>d.prepare('UPDATE discovery_plans SET scope_json=? WHERE id=?').run(JSON.stringify({scope:f.plan.scope}),p.planId))
 f.at(p.nextScheduledAt);f.daemon.tick();await f.daemon.drain()
 expect(f.wire()).toEqual([{name:'scan_hosts',args:{targets:['synthetic']}}])
})
it('B02 malformed stored review cannot prevent an independent due plan from advancing',async()=>{
 const f=await splitDiscovery()
 const bad=f.service.saveToolPlan(f.plan),ok=f.service.saveToolPlan({...f.plan,name:'other',scope:{targets:['other']}})
 f.store.db.writeTx(d=>d.prepare('UPDATE discovery_plans SET scope_json=? WHERE id=?').run(JSON.stringify({scope:f.plan.scope,cursorReview:false}),bad.planId))
 f.at(ok.nextScheduledAt);f.daemon.tick();await f.daemon.drain()
 expect(f.wire()).toEqual([{name:'scan_hosts',args:{targets:['other']}}])
 expect(f.store.db.readTx(d=>d.prepare('SELECT status,reason FROM discovery_occurrences WHERE plan_id=?').get(bad.planId)))
   .toEqual({status:'skipped',reason:'source_unavailable'})
})

it('keeps paired discovery evidence distinct from a dispatchable management endpoint',async()=>{
 const f=await setup()
 const p=f.service.savePlan({...f.input,scope:{targets:['192.0.2.8'],bmcMap:{'192.0.2.8':'198.51.100.8'}}})
 const batchId=f.service.scanNow({...p,requestKey:'paired-asset-only'}).leaseId
 await f.service.drain()
 expect(f.wire()[0]).toMatchObject({name:'discover',args:{nodes:'192.0.2.8',protocol:'both',bmc_map:['192.0.2.8=198.51.100.8']}})
 const preview=f.identity.previewBatch(batchId)
 const {items}=f.identity.admitBatch({batchId,previewDigest:preview.previewDigest,requestKey:'admit-pair'})
 expect(items).toEqual([expect.objectContaining({status:'admitted',objectRef:expect.any(String)})])
 const ref=items[0]!.objectRef!
 f.store.db.readTx(d=>{
  expect(d.prepare("SELECT channel,json_extract(payload_json,'$.address') AS address FROM discovery_observations WHERE object_ref=? ORDER BY channel").all(ref))
    .toEqual([{channel:'inband_ssh',address:'192.0.2.8'},{channel:'outband_redfish',address:'198.51.100.8'}])
  // A separately reviewed read and a dedicated paired receipt must precede
  // management access. Do not synthesize the single-IP SSH receipt.
  expect(d.prepare('SELECT lease_id FROM discovery_native_receipts WHERE lease_id=?').get(batchId)).toBeUndefined()
 })
 expect(f.wire().map(q=>q.name)).toEqual(['discover','task_status'])
})

it('never correlates a BMC by name, similar IPs, or conflicting serials',()=>{
 const row={target:'p4c5',status:'succeeded',observed_at:'2026-12-07T01:00:00Z',management_endpoint:'198.51.100.8',
  ssh:{hostname:'p4c5',address:'192.0.2.8',serial:'TEST-NODE-01'},
  redfish:{address:'198.51.100.8',assets:[{kind:'server',hostname:'p4c5m',serial:'TEST-NODE-01'}]}}
 function pairs(r:unknown){
  return discoveryReceipt([{data:{asset_discovery:r}},{data:{discovery_outcome:'complete',total:1,succeeded:1}}],
   'COMPLETE','provider','lease').observations.map(o=>o.deviceCorrelation)
 }
 expect(pairs(row)).toEqual([expect.stringMatching(/^pair:/),expect.stringMatching(/^pair:/)])
 for(const serial of [undefined,'To Be Filled By O.E.M.','TEST-NODE-02']){
  expect(pairs({...row,redfish:{...row.redfish,assets:[{...row.redfish.assets[0],serial}]}})).toEqual([undefined,undefined])
 }
 expect(pairs({...row,identity_conflict:true})).toEqual([undefined,undefined])
 expect(pairs({...row,redfish:{...row.redfish,identity_incomplete:true}})).toEqual([undefined,undefined])
})
