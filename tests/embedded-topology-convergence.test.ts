import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach,expect,it} from 'vitest'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {DiscoveryService} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {CluskitOps} from '../packages/plugin-cluskit-ops/src/index.ts'
import {queueOwnerLookup} from '../packages/plugin-cluskit-ops/src/owner-lookup.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {acquireRuntimeOwner,openStore,readRuntimeHealth,reproveIncidentReviewIn,startRuntimeHealth} from '../packages/plugin-ops-store/src/index.ts'
import {consumeIncidentReviewsIn} from '../packages/plugin-rsi-eval/src/incident-retrospective.ts'
import {bindExperienceOwner,startExperienceConsumer} from '../packages/plugin-rsi-eval/src/replay-host.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

const cleanups:(()=>Promise<void>|void)[]=[]
afterEach(async()=>{
 while(cleanups.length)await cleanups.pop()!()
})

it('Phase 1: embedded mode runs AdmissionAudit consume loop and allows embedded review',async()=>{
 const home=mkdtempSync(join(tmpdir(),'embedded-phase1-audit-'))
 cleanups.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{}),db=store.db
 cleanups.push(()=>store.close())
 const gateway=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gateway),now=Date.now()
 cleanups.push(async()=>{reviewer.close();await gateway.close()})
 const wire=join(home,'wire.jsonl'),control=join(home,'control.json')
 gateway.bindAssistant('owner')
 const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/config-audit-stdio.mjs',import.meta.url)),control,wire],env:[]}
 const conn=gateway.save({name:'Embedded audit',config,previewDigest:gateway.preview(config).digest})
 await gateway.syncTools(conn)
 const tool=gateway.list()[0]!
 const selection={connectionId:conn.connectionId,toolName:tool.tools[0]!.toolName,toolDigest:tool.tools[0]!.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
 const profile={profileId:'versions',selection,revision:conn.revision,maxAgeMs:10000}
 reviewer.review({...conn,toolName:selection.toolName,digest:selection.toolDigest},'owner')
 const identity=new AssetIdentity(db),life=new Lifecycle(db),audit=new ConfigurationAudit(db,gateway)
 const embeddedControl=new ConfigurationAuditControl({controlPlane:{role:'embedded'},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)},audit,[profile])
 cleanups.push(()=>embeddedControl.close())
 db.writeTx(tx=>{
  tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
   VALUES('batch-1','key:batch-1','scan:batch-1',1,0,?,?)`).run(now,now)
  identity.ingestIn(tx,{batchId:'batch-1',receivedAt:now,observations:[
   {channel:'inband_ssh',address:'192.0.2.1',sampledAt:now,serial:'emb-001',sourceKey:'local-fixture'},
  ]})
 })
 const objectRef=identity.admitBatch({batchId:'batch-1',previewDigest:identity.previewBatch('batch-1').previewDigest,requestKey:'confirm:batch-1'}).items[0]!.objectRef!
 writeFileSync(control,JSON.stringify({receipt:{contract:'cluskit_configuration_versions_v1',objectRef,physicalKey:objectRef,observedAt:now,versions:{'dtk.version':'26.10'}}}),{mode:0o600})
 embeddedControl.publish('owner',{id:'dtk',version:1,expected:{'dtk.version':'26.10'}})
 const pub=embeddedControl.admission.publish({sessionId:'owner',expectedBindingRevision:1,expectedGeneration:1,batchId:'batch-1',objectRef,profileId:profile.profileId,expectedProfileRevision:profile.revision,baselineRef:{id:'dtk',version:1}})
 expect(pub?.state).toBe('waiting_review')
 life.apply({objectRef,targetState:'pending_debug',reason:'embedded review',requestKey:'life-emb',expectedRevision:1,expectedGeneration:1})
 await embeddedControl.tick()
 expect(embeddedControl.admission.status(pub!.requestKey)).toMatchObject({state:'settled',current:true,compliant:true})
})

it('Phase 1: embedded RuntimeOwner enables experience binding/consumer, incident review consumption, and runtimeHealth webCognitionReady',()=>{
 const home=mkdtempSync(join(tmpdir(),'embedded-phase1-owner-'))
 cleanups.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{}),db=store.db
 cleanups.push(()=>store.close())
 const owner=acquireRuntimeOwner(home,'embedded')
 cleanups.push(()=>owner.close())
 expect(owner.role).toBe('embedded')
 expect(db.readTx(tx=>reproveIncidentReviewIn(tx,'a'.repeat(64),owner))).toBeNull()
 expect(db.writeTx(tx=>consumeIncidentReviewsIn(tx,owner,Date.now))).toBe(0)
 expect(()=>bindExperienceOwner({controlPlane:{role:'ui'}} as never,owner)).toThrow('experience_consumer_not_available')
 expect(()=>bindExperienceOwner({controlPlane:{role:'embedded'}} as never,owner)).not.toThrow()
 const consumer=startExperienceConsumer(db,owner,()=>{})
 cleanups.push(()=>consumer.close())
 const health=startRuntimeHealth(home,db,owner,()=>{},60_000,true)
 cleanups.push(()=>health.close())
 expect(readRuntimeHealth(home)).toMatchObject({role:'embedded',webCognitionReady:true,lifecycle:'running'})
})

it('Phase 1: embedded DiscoveryService dispatches queued unsubmitted leases in tick() without premature reconcilePending lookup',async()=>{
 const home=mkdtempSync(join(tmpdir(),'embedded-phase1-discovery-'))
 cleanups.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{}),db=store.db
 cleanups.push(()=>store.close())
 const dispatched:string[]=[],observed:string[]=[]
 const now=1_700_000_000_000
 const provider={
  discoveryCatalog:()=>({discover:{name:'discover',digest:'a'.repeat(64)},status:{name:'task_status',digest:'b'.repeat(64)},stream:{name:'task_stream',digest:'c'.repeat(64)}}),
  discoveryCatalogAvailable:()=>true,
  dispatchDiscoveryLease:async(leaseId:string)=>{dispatched.push(leaseId);return {task_id:'remote-1'}},
  observeDiscoveryLease:async(leaseId:string)=>{observed.push(leaseId);return {found:true,task_id:'remote-1',state:'ACTIVE'}},
  planCatalog:()=>{throw Error('unused')},
  readPlannedTool:()=>{throw Error('unused')},
 }
 const embeddedStore={controlPlane:{role:'embedded' as const},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db)}
 const svc=new DiscoveryService(embeddedStore,provider as never,new AssetIdentity(db),()=>now)
 cleanups.push(()=>svc.close())
 db.writeTx(tx=>{
  tx.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,enabled,revision,created_at,updated_at) VALUES('conn1','Conn 1','stdio','{}',1,1,?,?)").run(now,now)
  tx.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,revision,updated_at) VALUES('p1','Plan 1','inband_ssh','conn1',?,'0 0 * * *','UTC','skip',0,1,?)").run(
   JSON.stringify({scope:{targets:['192.0.2.1']},review:{revision:1,discoverDigest:'a'.repeat(64),statusDigest:'b'.repeat(64),streamDigest:'c'.repeat(64)}}),now)
  tx.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json) VALUES('lease-1','p1','req-1',1,1,?,'conn1',1,?,?)").run(
   now-1000,now-2000,JSON.stringify({connectionId:'conn1',revision:1,kind:'inband_ssh',scope:{targets:['192.0.2.1']},planRevision:1}))
  tx.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id) VALUES('p1',?,'queued','pending_original_scan',?,'lease-1')").run(now-2000,now-2000)
 })
 svc.tick(now)
 await svc.drain()
 expect(dispatched).toEqual(['lease-1'])
 expect(observed).toEqual(['lease-1'])
})

it('Phase 1: embedded CluskitOps wires OperationOutbox owner-lookup reconciliation',async()=>{
 const home=mkdtempSync(join(tmpdir(),'embedded-phase1-outbox-'))
 cleanups.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{}),db=store.db
 cleanups.push(()=>store.close())
 const clusRoot=join(home,'clus') 
 const embeddedStore={controlPlane:{role:'embedded' as const},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:()=>{throw Error('not_applicable')}}
 const ops=new CluskitOps(embeddedStore as never,{benchmark:{cluskit_stdio:{command:join(clusRoot,'bin','clusbench'),env:{CLUS_ROOT:clusRoot,CLUS_TASK_DIR:join(home,'tasks'),CLUSKIT_LOG_DIR:join(home,'logs'),CLUS_CONFIG_FILE:join(home,'clus.conf')}}}})
 cleanups.push(()=>ops.close())
 queueOwnerLookup(db,'missing-op-1',1,false)
 ops.start(()=>{})
 await new Promise(r=>setTimeout(r,200))
 const unsettled=db.readTx(d=>d.prepare("SELECT count(*) n FROM ops_outbox WHERE kind='owner_lookup' AND settled_at IS NULL").get() as {n:number}).n
 // runOwnerLookups ran in embedded mode and settled the missing-op lookup (benchmark_operation_not_found).
 expect(unsettled).toBe(0)
})
