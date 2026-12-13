import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach,expect,it,vi} from 'vitest'
import {AssetIdentity,DiscoveryService,LedgerRemote,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {observedKernelIn} from '../packages/plugin-cluster-ledger/src/discovery-kernel.ts'
import {openStore} from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/index.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

const ip='192.0.2.8',kernel='5.10.0-182.0.0.95.ky10.x86_64'
const clean:(()=>void|Promise<void>)[]=[]
afterEach(async()=>{vi.restoreAllMocks();for(const f of clean.splice(0).reverse())await f();vi.unstubAllEnvs()})

async function fixture(mode:'manual'|'scheduled'|'default'='default'){
 const home=mkdtempSync(join(tmpdir(),'kernel-inventory-'))
 clean.push(()=>rmSync(home,{recursive:true,force:true}))
 const handle=openStore(home,()=>{}),db=handle.db
 clean.push(()=>handle.close())
 const gateway=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gateway)
 clean.push(()=>gateway.close(),reviewer.close)
 gateway.bindAssistant('owner')
 const ctl=join(home,'control.json'),wire=join(home,'wire.jsonl')
 writeFileSync(ctl,'{}',{mode:0o600})
 const env={DSH_G3_CONTROL:ctl,DSH_G3_LOG:wire,DSH_G3_PROVIDER:join(home,'provider.json')}
 for(const [k,v] of Object.entries(env))vi.stubEnv(k,v)
 const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/g3-discovery-stdio.mjs',import.meta.url))],env:Object.keys(env)}
 const conn=gateway.save({name:'Read-only fixture',config,previewDigest:gateway.preview(config).digest})
 const catalog=await gateway.syncTools(conn),digest=(name:string)=>catalog.tools!.find(t=>t.toolName===name)!.digest
 for(const toolName of ['discover','task_status','task_stream'])reviewer.review({...conn,toolName,digest:digest(toolName)},'owner')
 // The local stdio peer models a mixed scan. Inject the single-address SSH
 // result shape, retaining the gateway's actual reviewed dispatch and lookup.
 const lookup=gateway.observeDiscoveryLease.bind(gateway)
 let value:unknown=kernel
 vi.spyOn(gateway,'observeDiscoveryLease').mockImplementation(async(...args)=>{
  const reply=await lookup(...args)
  const row={target:ip,status:'succeeded',observed_at:new Date().toISOString(),
   ssh:{address:ip,node_type:'superpod_compute',serial:'HOST-10',os:'Display Only',kernel:value,secret:'never-expose'}}
  const result={node:ip,state:'succeeded',code:0,data:{asset_discovery:row}}
  return {...reply,results:[result,{state:'COMPLETE',data:{task_id:reply.task_id,discovery_outcome:'complete',total:1,succeeded:1,command_results:[result]}}]}
 })
 // For the scheduler case only, create the plan an hour before the first
 // tick. Use the real producer and its reserved request key, not a fake lease.
 let planning=mode==='scheduled'
 const identity=new AssetIdentity(db),service=new DiscoveryService(db,gateway,identity,()=>Date.now()-(planning?3600000:0))
 clean.push(()=>service.close())
 const plan=service.savePlan({name:'Single CPU host',sourceKind:'inband_ssh',connectionId:conn.connectionId,scope:{targets:[ip]},
  cronExpr:'0 * * * *',timezone:'Asia/Shanghai',misfirePolicy:'catch_up_once',enabled:mode!=='manual',
  review:{revision:conn.revision,discoverDigest:digest('discover'),statusDigest:digest('task_status'),streamDigest:digest('task_stream')}})
 planning=false
 const scan=async(requestKey:string,release:unknown)=>{
  value=release
  const result=service.scanNow({...plan,requestKey})
  await service.drain()
  return result.leaseId
 }
 let batchId:string
 if(mode==='scheduled'){
  service.tick()
  await service.drain()
  const lease=db.readTx(d=>d.prepare('SELECT lease_id,request_key FROM discovery_scan_leases WHERE plan_id=?').get(plan.planId))
  expect(lease?.request_key).toMatch(/^schedule:/)
  batchId=String(lease!.lease_id)
 }else batchId=await scan('initial',kernel)
 const {objectRef}=identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'admit'}).items[0]!
 if(!objectRef)throw Error('missing asset')
 const detail=(kind='owner')=>{
  const api=Object.assign(Object.create(LedgerRemote.prototype),{ctx:{invocation:{peer:{principal:{kind}}},cluskitLedger:{store:db}}}) as LedgerRemote
  return api.assetDetail({objectRef})
 }
 const read=(at=Date.now())=>db.readTx(d=>observedKernelIn(d,reviewer.authority,objectRef,at))
 expect(read()).toBeUndefined()
 new Lifecycle(db).apply({objectRef,targetState:'pending_debug',reason:'Independent identity review',requestKey:'reviewed',expectedRevision:1,expectedGeneration:1})
 return {detail,db,read,objectRef,batchId,scan,wire,gateway,conn,digest,authority:reviewer.authority}
}

it('shows the observed kernel to the owner with no new read, assessment, change or access grant',async()=>{
 const f=await fixture(),before=readFileSync(f.wire,'utf8')
 const changes=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() AS n').get())
 const count=changes(),detail=f.detail(),o=detail.observations[0]!
 expect(o.facts).toEqual({address:ip,serial:'HOST-10',os:'Display Only',kernel})
 expect(f.read()).toEqual({observationId:o.observation_id,kernel})
 expect(JSON.stringify(detail)).not.toMatch(/never-expose|credential|catalogDigest|compliant|payload_json|binding_json/)
 for(const actor of ['guest','worker','model','non-owner'])expect(()=>f.detail(actor)).toThrow('ledger_owner_required')
 expect(f.detail()).toEqual(detail)
 expect(changes()).toEqual(count)
 const selection={connectionId:f.conn.connectionId,toolName:'discover',toolDigest:f.digest('discover'),argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'cluskit2' as const}
 expect(()=>new ConfigurationAudit(f.db,f.gateway).pin(selection,f.conn.revision)).toThrow('configuration_read_contract_unavailable')
 expect(f.db.readTx(d=>d.prepare(`SELECT (SELECT count(*) FROM configuration_assessments) audits,
   (SELECT count(*) FROM ops_operations) actions,(SELECT count(*) FROM physical_holds) holds`).get())).toEqual({audits:0,actions:0,holds:0})
 expect(await f.scan('initial',kernel)).toBe(f.batchId)
 expect(readFileSync(f.wire,'utf8')).toBe(before)
 expect(f.read(Number(o.sampled_at)+86400001)).toBeUndefined()
 expect(f.read(Number(o.sampled_at)-1)).toBeUndefined()
})

it('permits a reviewed manual scan with cron off but never a disabled scheduler receipt',async()=>{
 const manual=await fixture('manual')
 expect(manual.detail().observations[0]!.facts).toMatchObject({kernel})
 manual.db.writeTx(d=>d.exec("UPDATE discovery_native_review SET review_state='needs_review'"))
 expect(manual.read()).toBeUndefined()
 const scheduled=await fixture('scheduled')
 expect(scheduled.read()?.kernel).toBe(kernel)
 scheduled.db.writeTx(d=>d.exec('UPDATE discovery_plans SET enabled=0'))
 expect(scheduled.read()).toBeUndefined()
})

it('never falls back to a prior kernel after a missing or malformed observation',async()=>{
 const f=await fixture()
 expect(f.read()?.kernel).toBe(kernel)
 for(const [i,bad] of [undefined,'5.10\nprivate','5.10; secret',42,'5.'+'1'.repeat(65)].entries()){
  await f.scan('new-'+i,bad)
  expect(f.read()).toBeUndefined()
  expect(JSON.stringify(f.detail())).not.toContain('kernel')
  const latest=f.db.readTx(d=>d.prepare("SELECT payload_json FROM discovery_observations ORDER BY received_at DESC,rowid DESC LIMIT 1").get())
  expect(JSON.parse(String(latest?.payload_json)).details).toEqual({os:'Display Only'})
 }
})

it('withdraws inventory on identity, plan, receipt, generation, review or configuration drift',async()=>{
 const f=await fixture()
 expect(f.read()?.kernel).toBe(kernel)
 expect(()=>f.db.writeTx(d=>d.exec("UPDATE discovery_scan_leases SET remote_scan_id='other-job'"))).toThrow('immutable_discovery_lease_binding')
 expect(()=>f.db.writeTx(d=>d.exec("DELETE FROM discovery_native_receipts"))).toThrow('native_receipt_immutable')
 expect(()=>f.db.writeTx(d=>d.exec("UPDATE action_binding_heads SET enabled=0"))).toThrow('immutable_action_binding_head')
 for(const sql of [
  "UPDATE discovery_identity_aliases SET alias_value='HOST-11'",
  "UPDATE ops_assets SET physical_key='other-machine'",
  "UPDATE discovery_plans SET revision=revision+1",
  "UPDATE discovery_native_review SET review_state='needs_review'",
  "UPDATE runtime_state SET recovery_generation=recovery_generation+1",
  "UPDATE discovery_scan_leases SET generation=generation+1",
  "UPDATE mcp_connections SET enabled=0",
  "UPDATE mcp_connection_tools SET read_only_hint=0 WHERE tool_name='task_stream'",
  "UPDATE discovery_observations SET payload_json=json_set(payload_json,'$.details.kernel','6.8.2')",
 ]){
  const rollback=Error('revert fixture')
  expect(()=>f.db.writeTx(d=>{
   d.exec(sql)
   expect(observedKernelIn(d,f.authority,f.objectRef,Date.now()),sql).toBeUndefined()
   throw rollback
  })).toThrow(rollback)
 }
 expect(f.read()?.kernel).toBe(kernel)
 f.db.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('change',?,'configuration_changed',?)").run(f.objectRef,Date.now()))
 expect(f.read()).toBeUndefined()
})
