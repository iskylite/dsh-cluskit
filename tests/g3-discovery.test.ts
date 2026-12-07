import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,existsSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {afterEach,expect,it,vi} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {previewConfig} from '../packages/plugin-ops-mcp/src/config.ts'
import {verifyDiscoveryProvider} from '../packages/plugin-ops-mcp/src/discovery.ts'
import {DiscoveryService,type DiscoveryPlanInput} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {discoveryReceipt} from '../packages/plugin-cluster-ledger/src/discovery-receipt.ts'

const clean:(()=>void|Promise<void>)[]=[]
const fixture=fileURLToPath(new URL('./fixtures/g3-discovery-stdio.mjs',import.meta.url))
function temporary(){
 const home=mkdtempSync(join(tmpdir(),'dsh-d09-'));clean.push(()=>rmSync(home,{recursive:true,force:true}));return home
}
afterEach(async()=>{for(const f of clean.splice(0).reverse())await f();vi.unstubAllEnvs()})
async function setup(options:Record<string,unknown>={}){
 const home=temporary(),control=join(home,'peer-options.json'),log=join(home,'wire-log.jsonl'),provider=join(home,'peer-ledger.json')
 const settings=(cfg:Record<string,unknown>)=>writeFileSync(control,JSON.stringify(cfg))
 settings(options)
 for(const [k,v] of Object.entries({DSH_G3_CONTROL:control,DSH_G3_LOG:log,DSH_G3_PROVIDER:provider}))vi.stubEnv(k,v)
 const command=join(home,'bin','clusconf')
 mkdirSync(dirname(command),{mode:0o700})
 // Disposable loopback MCP fixture, never the installed site utility.
 writeFileSync(command,'#!/bin/sh\nexec '+JSON.stringify(process.execPath)+' '+JSON.stringify(fixture)+'\n',{mode:0o700})
 const store=openStore(home,()=>{});clean.push(()=>store.close())
 const gateway=new Gateway(store.db,home);clean.push(()=>gateway.close())
 const identity=new AssetIdentity(store.db)
 let now=Date.parse('2026-12-07T01:00:23Z')
 const service=new DiscoveryService(store.db,gateway,identity,()=>now);clean.push(()=>service.close())
 const preview=gateway.preview({transport:'stdio',command,args:['mcp'],env:['DSH_G3_CONTROL','DSH_G3_LOG','DSH_G3_PROVIDER']})
 const c=gateway.save({name:'g3 local fixture',config:preview.config,previewDigest:preview.digest})
 const received=await gateway.syncTools(c),d=(name:string)=>received.tools!.find(t=>t.toolName===name)!.digest
 const input:DiscoveryPlanInput={name:'read-only synthetic inventory',sourceKind:'mcp_source',connectionId:c.connectionId,
   scope:{targets:['synthetic']},cronExpr:'0 * * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',
   review:{revision:c.revision,discoverDigest:d('discover'),statusDigest:d('task_status'),streamDigest:d('task_stream')}}
 return {home,c,gateway,identity,service,store,input,settings,time:()=>now,at:(t:number)=>{now=t},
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
it('quarantine skips new scheduled and manual work, but exact original job MAY settle without management changes',async()=>{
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
 expect(f.store.db.readTx(d=>d.prepare('SELECT settled_at FROM discovery_scan_leases').get())?.settled_at).toBe(f.time())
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
it('rejects untrusted SSH delegation, invalid or oversized scopes before dispatch',async()=>{
 const f=await setup()
 for(const scope of [{ipRange:['192.0.2.0/22']},{targets:['a','a']},{targets:['a:22']},{targets:['a'],bmcRange:['198.51.100.1/32']},{ipRange:['192.0.2.0/24'],bmcRange:['192.0.2.3/32']}])
  expect(()=>f.service.savePlan({...f.input,scope})).toThrow()
 const p=f.gateway.preview({transport:'stdio',command:'/usr/local/bin/clusconf',args:['mcp'],env:['CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING']})
 vi.stubEnv('CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING','0')
 expect(()=>verifyDiscoveryProvider(p.config)).toThrow('ssh_discovery_policy_unverified')
 expect(()=>verifyDiscoveryProvider(previewConfig({transport:'streamable_http',url:'http://127.0.0.1'}).config)).toThrow('ssh_discovery_policy_unverified')
 vi.stubEnv('CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING','yes')
 expect(()=>verifyDiscoveryProvider(p.config)).not.toThrow()
 const target={host:'127.0.0.1',username:'test',auth:'agent',knownHosts:'/fixture/m4/known_hosts'}
 const remote=(command:string,args:string[])=>previewConfig({transport:'ssh_stdio',command,args,target}).config
 expect(()=>verifyDiscoveryProvider(remote('/opt/cluskit/bin/clusconf',['mcp']))).toThrow('ssh_discovery_policy_unverified')
 expect(()=>verifyDiscoveryProvider(remote('/usr/bin/env',['CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING=yes','/opt/cluskit/bin/clusconf','mcp']))).not.toThrow()
 expect(f.wire()).toEqual([])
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
