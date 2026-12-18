import {mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {AssetIdentity,Lifecycle,Topology} from '../packages/plugin-cluster-ledger/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore,TaskControl} from '../packages/plugin-ops-store/src/index.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkRunner} from '../packages/plugin-cluskit-ops/src/benchmark-runner.ts'
import {OperationEngine} from '../packages/plugin-cluskit-ops/src/operations.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions} from '../packages/plugin-cluskit-ops/src/revisions.ts'
import {NhcService,verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {PodDelivery} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {Incidents} from '../packages/plugin-cluskit-ops/src/incidents.ts'

import {provision} from './fixtures/benchmark-witness.ts'
import {benchmarkDomainOwner} from './fixtures/benchmark-domain-owner.ts'
type TestInstall=ReturnType<typeof provision>
async function open(home:string,install:TestInstall){
 const handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source)
 const capacity=()=>({providerId:pool.providerId,available:true,revision:1,maxNodes:2,maxDevices:0,maxConcurrentOperations:1,maxParallelism:2})
 const engine=new OperationEngine(db,pool,capacity)
 let domain:Awaited<ReturnType<typeof benchmarkDomainOwner>>|undefined,gateway:Gateway|undefined
 const close=async()=>{try{await domain?.close();await engine.close();await gateway?.close()}finally{try{await pool.close()}finally{handle.close()}}}
 try{
  expect((await pool.start()).canDispatch).toBe(true);domain=await benchmarkDomainOwner(db,home,pool,capacity)
  gateway=new Gateway({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),actionAuthority:domain.authority},home)
  domain.effects.registerAdapter(gateway.createActionAdapter(domain.authority))
  return {db,pool,gateway,engine,domain,close}
 }
 catch(error){await close();throw error}
}
type TestStore=Awaited<ReturnType<typeof open>>
const addresses=['192.0.2.90','192.0.2.91']
const podName='G4 witnessed POD'
const lifecycle=(store:TestStore,ref:string)=>store.db.readTx(d=>d.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)!)
function nodesAndPod(store:TestStore){
 const ledger=new AssetIdentity(store.db),sample=Date.now()
 const batchId='g4-m7-discovery'
 ledger.recordBatch({batchId,observations:addresses.map((address,i)=>({channel:'inband_ssh',sampledAt:sample,address,hostname:'g4node-'+i,serial:'G4SN-000'+i,health:'healthy'}))})
 const admission=ledger.previewBatch(batchId)
 const admitted=ledger.admitBatch({batchId,previewDigest:admission.previewDigest,requestKey:'g4-m7-admit-assets',reason:'核对采集证据后纳管'})
 const nodes=admitted.items.map(x=>{expect(x.status).toBe('admitted');return x.objectRef!})
 const pod=ledger.manualRegister({requestKey:'g4-m7-create-pod',asset:{kind:'pod',displayName:podName},reason:'建立本地隔离验收组'}).objectRef
 const topology=new Topology(store.db),l=new Lifecycle(store.db)
 const change={expectedTopologyRevision:1,changes:nodes.map(childRef=>({op:'upsert' as const,category:'membership' as const,type:'physical_parent' as const,parentRef:pod,childRef}))}
 topology.commit({...change,previewDigest:topology.preview(change).previewDigest})
 // V2 direct admission lands nodes in pending_debug while a manual POD starts
 // in pending_review; align the members before the group transition.
 for(const node of nodes){const asset=lifecycle(store,node);if(asset.lifecycle_state==='pending_debug')l.apply({objectRef:node,targetState:'pending_review',reason:'统一POD成员待复核状态',requestKey:'g4-m7-align-'+node,expectedRevision:Number(asset.revision),expectedGeneration:1})}
 l.apply({objectRef:pod,targetState:'pending_debug',reason:'台账已复核',requestKey:'g4-m7-review',expectedRevision:Number(lifecycle(store,pod).revision),expectedGeneration:1,expectedTopologyRevision:2})
 return {pod,nodes}
}
function publish(p:BenchmarkProfiles,id:string,steps:ProfileStep[]){
 const d=p.manageProfileDraft({profileId:id,name:id,spec:{steps},requestKey:'draft:'+id})
 return p.publishProfile({draftId:d.draftId,expectedRevision:d.revision,requestKey:'publish:'+id})
}
const hpl:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',
 nodeCount:2,deviceCount:0,concurrency:2,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},
 metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}
const group:ProfileStep={...hpl,id:'mpi-hpl',scopeKind:'group',verification:'manual_verifiable',args:{benchmark:'hpl',protocol:'ssh',mode:'mp',percent:0.01},dependsOn:['hpl']}

const rows=(store:TestStore,pod:string)=>store.db.readTx(d=>d.prepare('SELECT revision,stage FROM pod_deliveries WHERE pod_ref=? ORDER BY accepted_at,delivery_id').all(pod))
const wire=(dir:string,name:string)=>readFileSync(join(dir,name+'-calls.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line) as {name:string;args:Record<string,unknown>})
const held=(store:TestStore)=>Number(store.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM physical_holds WHERE released_at IS NULL').get()!.n))
const cap=(store:TestStore)=>()=>({providerId:store.pool.providerId,available:true,revision:1,maxNodes:2,maxDevices:0,maxConcurrentOperations:1,maxParallelism:2})
const opView=(store:TestStore,id:string)=>({...store.domain.authority.original(id),...store.db.readTx(d=>{
 const row=d.prepare('SELECT w.closed_at,o.last_poll_error FROM ops_operations o JOIN ops_waits w USING(operation_id) WHERE o.operation_id=?').get(id)!
 return {waitClosed:row.closed_at!==null,reason:row.last_poll_error}
})})
async function admittedRun(store:TestStore,pod:string,nodes:string[],p:{profileId:string;version:number},stepNames:string[]){
 const taskId=new TaskControl(store.db).createTask('owner-session','验收 '+p.profileId,'benchmark')
 // Trusted fixture publisher re-observes the same physical identities after
 // lifecycle/topology changes; approval cannot rely on an older endpoint fact.
 await new Promise(done=>setTimeout(done,2))
 new AssetIdentity(store.db).recordBatch({batchId:'work-observation:'+taskId,observations:nodes.map(objectRef=>{
  const row=store.db.readTx(d=>d.prepare("SELECT payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' ORDER BY sampled_at DESC,rowid DESC LIMIT 1").get(objectRef))!
  const observed=JSON.parse(String(row.payload_json)) as {address:string;serial:string;hostname:string}
  return {address:observed.address,serial:observed.serial,hostname:observed.hostname,channel:'inband_ssh' as const,sampledAt:Date.now(),health:'healthy' as const}
 })})
 const revisions=store.domain.revisions
 const input={taskId,targetRef:pod,...p,bindings:stepNames.map(stepName=>({stepName,targets:nodes.map(objectRef=>({objectRef,deviceRefs:[]}))}))}
 const preview=store.domain.preview(input);store.domain.approve(preview)
 const admit={runId:preview.runId,revision:preview.domainRevision,controlRevision:preview.domainControlRevision,
  steps:store.db.readTx(d=>d.prepare('SELECT step_id,step_name FROM benchmark_steps WHERE run_id=? ORDER BY rowid').all(preview.runId)).map(row=>({stepId:String(row.step_id),stepName:String(row.step_name)}))}
 return {taskId,admit,revisions}
}
const report=(store:TestStore,pod:string,taskId:string)=>store.db.readTx(d=>coverageReport(d,{taskId,targetRef:pod}))
async function runBench(store:TestStore,taskId:string,stepId:string,revisions:BenchmarkRevisions){
 const started=await store.domain.dispatch(taskId,stepId)
 expect(started).toMatchObject({state:'dispatched'})
 expect(held(store)).toBe(2)
 const done=await store.domain.effects.reconcile(started.operationId)
 expect(done).toMatchObject({state:'completed'})
 expect(held(store)).toBe(2) // Remote exit settles usage, not the plan reservation.
 const evidence=new BenchmarkEvidence(store.db,store.pool)
 await evidence.collect(taskId,done.operationId)
 const target=store.db.readTx(d=>d.prepare('SELECT target_ref FROM benchmark_runs WHERE task_id=?').get(taskId))!
 if(report(store,String(target.target_ref),taskId).ready){store.domain.verify(taskId);expect(held(store)).toBe(0)}
 return done
}
async function bindNhc(store:TestStore,install:TestInstall){
 const conf={transport:'stdio' as const,command:install.nhc,args:['mcp'],env:[]}
 const preview=store.gateway.preview(conf)
 const ref=store.gateway.save({name:'Independent NHC',config:conf,previewDigest:preview.digest})
 const list=await store.gateway.syncTools(ref)
 const tool=list.tools?.find(t=>t.toolName==='nhc')
 expect(tool).toMatchObject({readOnlyHint:true,destructiveHint:false,authorized:true})
 store.gateway.reviewToolSemantics({...ref,sessionId:'owner-session',toolName:'nhc',digest:tool!.digest,effect:'read',action:'domain.nhc_read',expectedRevision:0,expectedBindingRevision:1,requestKey:'review-g4-nhc'})
 const source=new NhcService(store.db,store.gateway)
 source.bindSource({...ref,digest:tool!.digest,requestKey:'bind-g4-nhc',expectedGeneration:1})
 // Binding a known adapter is not an ordinary session grant; only an explicit scope update can offer it.
 expect(store.gateway.tools('ordinary-ungranted')).toEqual([])
 return source
}
async function replaceAndRecheck(store:TestStore,source:NhcService,node:string,originalOperationId:string,install:TestInstall){
 const ledger=new AssetIdentity(store.db),incidents=new Incidents(store.db, {run:q=>source.run(q),verify:verifyNhcEvidence})
 const latest=store.db.readTx(d=>d.prepare("SELECT payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh'").get(node)!)
 const current=JSON.parse(String(latest.payload_json)) as {address:string;serial:string;hostname:string}
 const record=(batchId:string,sampledAt:number)=>ledger.recordBatch({batchId,observations:[{address:current.address,serial:current.serial,hostname:current.hostname,channel:'inband_ssh',sampledAt,health:'healthy'}]})
 record('before-pod7-component-exchange',Date.now())
 const obs=store.db.readTx(d=>d.prepare("SELECT observation_id FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' ORDER BY rowid DESC LIMIT 2").all(node).map(u=>String(u.observation_id)).reverse())
 expect(obs).toHaveLength(2)
 const ticket=incidents.create({targetRef:node,requestKey:'incident-g4-open',expectedGeneration:1,originalOperationId})
 const input=(revision:number,requestKey:string)=>({incidentId:ticket.incidentId,expectedRevision:revision,expectedGeneration:1,requestKey})
 const investigating=incidents.advance({...input(ticket.revision,'incident-g4-observe'),stepNo:2,observationIds:obs,note:'保存现场独立采集信息'})
 const hypothesis=incidents.addHypothesis({...input(investigating.revision,'incident-g4-hyp'),summary:'硬件变更排查假设',supportingObservationIds:[obs[0]!],counterObservationIds:[obs[1]!]},'model')
 expect(hypothesis).toMatchObject({observeOnly:true,stepNo:2})
 expect(()=>incidents.advance({...input(hypothesis.revision,'incident-g4-false-close'),stepNo:5,note:'模型口头称已修复'})).toThrow()
 const maintenance=incidents.advance({...input(hypothesis.revision,'incident-g4-maintain'),stepNo:3,confirmedHypothesisId:hypothesis.hypotheses[0]!.hypothesisId,note:'人工确认执行隔离处置，不采纳未经证实的根因'})
 const replaced=incidents.recordReplacement({...input(maintenance.revision,'incident-g4-replace'),note:'现场更换部件，旧测量不再证明当前验收'})
 expect(replaced).toMatchObject({partsReplaced:true,stepNo:3,status:'maintenance'})
 await expect(incidents.recheck({...input(replaced.revision,'incident-g4-no-new-observation'),note:'没有换件后身份实测不能复检'})).rejects.toThrow('replacement_awaiting_identity_review')
 await new Promise(ok=>setTimeout(ok,5))
 record('after-pod7-component-exchange',Date.now())
 install.nhcMode({health:'unhealthy'})
 const failed=await incidents.recheck({...input(replaced.revision,'incident-g4-recheck-unhealthy'),note:'运行实际隔离 NHC 模拟器，返回告警'})
 expect(failed.rechecks.at(-1)?.outcome).toBe('unhealthy')
 expect(lifecycle(store,node).lifecycle_state).toBe('maintenance')
 install.nhcMode({health:'healthy'})
 const checked=await incidents.recheck({...input(failed.revision,'incident-g4-recheck-healthy'),note:'同一个故障单再次独立复检'})
 expect(checked).toMatchObject({stepNo:5})
 const closed=incidents.advance({...input(checked.revision,'incident-g4-close'),stepNo:5,note:'人工签收；重新复核并回到基准验收'})
 expect(closed).toMatchObject({status:'closed',finalLifecycle:'pending_review'})
 const l=new Lifecycle(store.db)
 const change=(targetState:'pending_debug'|'debugging',key:string)=>l.apply({objectRef:node,targetState,reason:'完成换件台账复核',requestKey:key,expectedRevision:Number(lifecycle(store,node).revision),expectedGeneration:1})
 change('pending_debug','review-replaced-asset');change('debugging','debug-replaced-asset')
}

it('G4 tracks actual persisted discovery, lost acknowledgement, original evidence, and replacement-qualified POD acceptance',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-cluskit-g4-full-')))
 const install=provision(home);let store:TestStore|undefined
 try{
  store=await open(home,install)
  const {pod,nodes}=nodesAndPod(store)
  const l=new Lifecycle(store.db)
  const start={objectRef:pod,targetState:'debugging' as const,reason:'启动整组调试',requestKey:'g4-start-debug',expectedRevision:Number(lifecycle(store,pod).revision),expectedTopologyRevision:2,expectedGeneration:1}
  // An already occupied member is a fixture precondition, not a forged result.
  store.db.writeTx(d=>d.prepare("INSERT INTO physical_holds SELECT 'preexisting',physical_key,object_ref,'maintenance','maintenance-operator',1,?,NULL FROM ops_assets WHERE object_ref=?").run(Date.now(),nodes[1]!))
  expect(()=>l.apply(start)).toThrow('hold_conflict')
  expect([pod,...nodes].map(ref=>lifecycle(store!,ref).lifecycle_state)).toEqual(['pending_debug','pending_debug','pending_debug'])
  store.db.writeTx(d=>d.prepare("UPDATE physical_holds SET released_at=? WHERE hold_id='preexisting'").run(Date.now()))
  expect(l.apply(start).changed).toHaveLength(3)

  const profiles=new BenchmarkProfiles(store.db)
  const mixed=publish(profiles,'both-scopes',[hpl,group]), single=publish(profiles,'single-node-hpl',[hpl])
  profiles.setDefault({...mixed,expectedEpoch:1,requestKey:'g4-default-first'})
  const m=await admittedRun(store,pod,nodes,mixed,['hpl','mpi-hpl'])
  const mStep=m.admit.steps.find(s=>s.stepName==='hpl')!.stepId, mGroup=m.admit.steps.find(s=>s.stepName==='mpi-hpl')!.stepId
  const stale=store.domain.mandateFor(m.taskId,mStep)
  m.revisions.dispatchControl({taskId:m.taskId,runId:m.admit.runId,paused:true,expectedControlRevision:1,requestKey:'g4-pause'})
  m.revisions.dispatchControl({taskId:m.taskId,runId:m.admit.runId,paused:false,expectedControlRevision:2,requestKey:'g4-resume'})
  await expect(store.domain.effects.dispatch(stale)).rejects.toThrow('benchmark_step_not_dispatchable')
  store.domain.approve(store.domain.rePreview(m.taskId))
  await runBench(store,m.taskId,mStep,m.revisions)
  expect(report(store,pod,m.taskId)).toMatchObject({ready:false,required:{total:3,passed:2},planned:{total:3,passed:2}})
  expect(report(store,pod,m.taskId).required.cells.find(c=>c.scopeKind==='group')).toMatchObject({passed:false,historical_observation:null})
  m.revisions.skipStep({taskId:m.taskId,runId:m.admit.runId,stepId:mGroup,expectedRevision:3,reason:'不把未跑组测当通过',requestKey:'g4-skip-mpi'})
  expect(report(store,pod,m.taskId)).toMatchObject({ready:false,required:{total:3,passed:2},planned:{total:2,passed:2}})
  store.domain.handoff(m.taskId)
  expect(held(store)).toBe(0)
  const initialSource=await bindNhc(store,install),initialPods=new PodDelivery(store.db,initialSource)
  expect(()=>initialPods.accept({podRef:pod,taskId:m.taskId,revision:0,expectedGeneration:1,requestKey:'g4-accept-no-group'})).toThrow('delivery_coverage_required')

  const acceptedRun=await admittedRun(store,pod,nodes,single,['hpl'])
  const stepId=acceptedRun.admit.steps[0]!.stepId, original=store.domain.authority.prepareApproved(store.domain.mandateFor(acceptedRun.taskId,stepId))
  install.mode({loseReply:true})
  const lost=await store.domain.dispatch(acceptedRun.taskId,stepId)
  expect(opView(store,lost.operationId)).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null})
  expect(held(store)).toBe(2)
  await store.close();store=undefined;install.mode({});store=await open(home,install)
  await store.domain.effects.reconcile(lost.operationId)
  const done=opView(store,lost.operationId)
  expect(done).toMatchObject({state:'completed',waitClosed:true,requestKey:original.requestKey})
  expect(held(store)).toBe(2)
  expect(report(store,pod,acceptedRun.taskId).ready).toBe(false)

  const source=new NhcService(store.db,store.gateway),pods=new PodDelivery(store.db,source)
  const nhcBinding=store.db.readTx(d=>d.prepare('SELECT connection_id,connection_revision,tool_digest FROM nhc_source_binding').get())!
  store.gateway.nhcCatalog({connectionId:String(nhcBinding.connection_id),revision:Number(nhcBinding.connection_revision),digest:String(nhcBinding.tool_digest)})
  const accept={podRef:pod,taskId:acceptedRun.taskId,revision:0,expectedGeneration:1,requestKey:'g4-first-accept'}
  expect(()=>pods.accept(accept)).toThrow('hold_conflict')
  expect(report(store,pod,acceptedRun.taskId).ready).toBe(false)
  const evidence=new BenchmarkEvidence(store.db,store.pool)
  const first=await evidence.collect(acceptedRun.taskId,done.operationId)
  expect(first).toMatchObject({ready:true,required:{total:2,passed:2},planned:{total:2,passed:2}})
  expect(first.required.cells.every(c=>c.historical_observation?.remoteJobId===done.remoteJobId&&c.historical_observation.originalSha256)).toBe(true)
  store.domain.verify(acceptedRun.taskId)
  expect(held(store)).toBe(0)
  const accepted=pods.accept(accept)
  expect(accepted.stage).toBe('accepted')
  expect([pod,...nodes].every(ref=>lifecycle(store!,ref).lifecycle_state==='pending_delivery')).toBe(true)

  await replaceAndRecheck(store,source,nodes[0]!,done.operationId,install)
  const review=report(store,pod,acceptedRun.taskId)
  expect(review).toMatchObject({ready:false,current_applicability:'review_required',required:{total:2}})
  expect(review.required.cells.find(v=>v.targetRef===nodes[0])).toMatchObject({passed:false,historical_observation:{remoteJobId:done.remoteJobId}})
  expect(rows(store,pod)).toEqual([{revision:accepted.revision+1,stage:'review_required'}])
  await expect(pods.activate({...accept,revision:accepted.revision,requestKey:'g4-activate-old-acceptance'})).rejects.toThrow('delivery_requires_current_acceptance')
  expect(lifecycle(store,pod).lifecycle_state).toBe('pending_delivery')

  const renewed=await admittedRun(store,pod,nodes,single,['hpl'])
  await runBench(store,renewed.taskId,renewed.admit.steps[0]!.stepId,renewed.revisions)
  const newer=pods.accept({...accept,taskId:renewed.taskId,requestKey:'g4-reaccept-new-results'})
  expect(newer.stage).toBe('accepted')
  install.nhcMode({health:'unknown'})
  await expect(pods.activate({...accept,taskId:renewed.taskId,revision:newer.revision,requestKey:'g4-activate-nhc-unknown'})).rejects.toThrow('healthy_nhc_evidence_required')
  expect(lifecycle(store,pod).lifecycle_state).toBe('pending_delivery')
  install.nhcMode({health:'healthy'})
  const activation={...accept,taskId:renewed.taskId,revision:newer.revision,requestKey:'g4-activate-current'}
  await expect(pods.activate(activation)).rejects.toThrow('delivery_serving_adapter_unavailable')
  expect(rows(store,pod).find(row=>row.revision===newer.revision)).toMatchObject({stage:'accepted'})
  expect([pod,...nodes].every(ref=>lifecycle(store!,ref).lifecycle_state==='pending_delivery')).toBe(true)
  expect(store.db.readTx(d=>d.prepare('SELECT health FROM nhc_evidences ORDER BY rowid DESC LIMIT 1').get()!.health)).toBe('healthy')
  expect(store.db.readTx(d=>d.prepare('SELECT count(*) n FROM pod_delivery_actions WHERE request_key=?').get(activation.requestKey)!.n)).toBe(0)
  const bench=wire(install.tasks,'bench')
  expect(bench.filter(x=>x.name==='bench_run')).toHaveLength(3)
  expect(bench.filter(x=>x.name==='bench_run'&&x.args.idempotency_key===original.requestKey)).toHaveLength(1)
  const replay=bench.filter(x=>x.name==='task_status'&&x.args.idempotency_key===original.requestKey)
  expect(replay).toHaveLength(2)
  expect(replay.every(x=>x.args.task_id===undefined&&x.args.tool==='bench_run')).toBe(true)
  expect(bench.filter(x=>x.name==='task_stream').length).toBeGreaterThanOrEqual(3)
  const nhc=wire(install.tasks,'nhc')
  expect(nhc.map(x=>x.name)).toEqual(['nhc','nhc','nhc','nhc'])
  expect(String(nhc.at(-1)!.args.nodes).split(',').sort()).toEqual(addresses)
 }finally{try{await store?.close()}finally{rmSync(home,{recursive:true,force:true})}}
},45000)

it('G4 background runner sends one step at a time and requires verified prerequisite evidence, even after a sealed exit',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-cluskit-g4-runner-'))),install=provision(home)
 let store:TestStore|undefined,runner:BenchmarkRunner|undefined
 try{
  const f=store=await open(home,install),{pod,nodes}=nodesAndPod(f)
  new Lifecycle(f.db).apply({objectRef:pod,targetState:'debugging',reason:'启动整组调试',requestKey:'runner-start-debug',expectedRevision:Number(lifecycle(f,pod).revision),expectedTopologyRevision:2,expectedGeneration:1})
  const profiles=new BenchmarkProfiles(f.db),profile=publish(profiles,'runner-gate',[hpl,{...hpl,id:'hpl-followup',dependsOn:['hpl']}])
  profiles.setDefault({...profile,expectedEpoch:1,requestKey:'runner-default'})
  const plan=await admittedRun(f,pod,nodes,profile,['hpl','hpl-followup'])
  const {taskId,revisions,admit}=plan,first=admit.steps[0]!.stepId,child=admit.steps[1]!.stepId
  const evidence=new BenchmarkEvidence(f.db,f.pool)
  let schedulerAt=Date.now()
  const loop=runner=new BenchmarkRunner(f.db,revisions,q=>f.engine.dispatch(q),(t,o)=>evidence.collect(t,o),()=>schedulerAt)
  const wireCalls=()=>wire(install.tasks,'bench')
  const sendCount=()=>wireCalls().filter(c=>c.name==='bench_run').length
  const step=(id:string)=>f.db.readTx(d=>d.prepare('SELECT status,operation_id FROM benchmark_steps WHERE step_id=?').get(id)!)
  const queue=(id:string,kind:'dispatch'|'evidence')=>f.db.readTx(d=>d.prepare('SELECT attempts,outcome,due_at FROM benchmark_progress_queue WHERE step_id=? AND work_kind=?').get(id,kind))
  const control=(paused:boolean,expectedControlRevision:number,requestKey:string)=>revisions.dispatchControl({taskId,runId:admit.runId,paused,expectedControlRevision,requestKey})

  const firstTick=f.domain.effects.tick()
  expect(f.domain.effects.tick()).toBe(firstTick)
  await firstTick
  expect(sendCount()).toBe(1)
  expect(step(first)).toMatchObject({status:'dispatched'})
  expect(step(child)).toMatchObject({status:'queued',operation_id:null})
  const operationId=String(step(first).operation_id)
  control(true,1,'runner-pause-unsettled')
  await loop.tick()
  expect(held(f)).toBe(2)
  expect(opView(f,operationId)).toMatchObject({waitClosed:false, state:'dispatched'})
  expect(sendCount()).toBe(1)
  await f.domain.effects.reconcile(operationId)
  const terminal=opView(f,operationId)
  expect(terminal).toMatchObject({waitClosed:true,state:'completed'})
  expect(held(f)).toBe(2)

  const original=join(install.tasks,terminal.remoteJobId!,'hpl-2.log')
  renameSync(original,original+'.temporarily-unavailable')
  await loop.tick()
  expect(queue(first,'evidence')).toMatchObject({outcome:'evidence_needs_review',attempts:1})
  expect(report(f,pod,taskId).planned.cells.filter(c=>c.stepName==='hpl'&&c.passed)).toHaveLength(1)
  control(false,2,'runner-resume-unqualified')
  f.domain.approve(f.domain.rePreview(taskId))
  await expect(f.domain.dispatch(taskId,child)).rejects.toThrow('benchmark_dependency_unqualified')
  expect(step(child)).toMatchObject({status:'queued',operation_id:null})
  await loop.tick()
  const blocked=queue(child,'dispatch')
  expect(blocked).toBeUndefined() // Adopted steps never enter the legacy dispatch producer.
  await f.domain.effects.tick()
  expect(sendCount()).toBe(1)
  const i=wireCalls().length
  await loop.tick()
  expect(queue(child,'dispatch')).toEqual(blocked)
  expect(wireCalls()).toHaveLength(i)

  renameSync(original+'.temporarily-unavailable',original)
  schedulerAt+=60000
  const retry=loop.tick()
  expect(loop.tick()).toBe(retry)
  await retry
  expect(report(f,pod,taskId).planned.cells.filter(c=>c.stepName==='hpl'&&c.passed)).toHaveLength(2)
  expect(queue(first,'evidence')).toMatchObject({outcome:'evidence_recorded'})
  await f.domain.effects.tick()
  expect(step(child)).toMatchObject({status:'dispatched'})
  expect(sendCount()).toBe(2)
  expect(new Set(wireCalls().filter(c=>c.name==='bench_run').map(c=>c.args.idempotency_key)).size).toBe(2)
  await f.domain.effects.reconcile(String(step(child).operation_id))
  expect(opView(f,String(step(child).operation_id))).toMatchObject({waitClosed:true})
  await loop.tick()
  expect(report(f,pod,taskId)).toMatchObject({ready:true,required:{total:4,passed:4},planned:{total:4,passed:4}})
  expect(held(f)).toBe(2)
  f.domain.verify(taskId)
  expect(held(f)).toBe(0)
  await loop.tick()
  expect(sendCount()).toBe(2)
  expect(queue(child,'evidence')).toMatchObject({outcome:'evidence_recorded',attempts:1})
 }finally{
  try{await runner?.close();await store?.close()}finally{rmSync(home,{recursive:true,force:true})}
 }
},45000)

it('G4 rechecks prerequisite TTL immediately before the first native send, and retains the admitted hold on an interrupted dispatch',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-cluskit-g4-ttl-'))),install=provision(home)
 let store:TestStore|undefined
 try{
  const f=store=await open(home,install),{pod,nodes}=nodesAndPod(f)
  new Lifecycle(f.db).apply({objectRef:pod,targetState:'debugging',reason:'启动整组调试',requestKey:'ttl-start-debug',expectedRevision:Number(lifecycle(f,pod).revision),expectedTopologyRevision:2,expectedGeneration:1})
  const profiles=new BenchmarkProfiles(f.db),profile=publish(profiles,'ttl-gate',[hpl,{...hpl,id:'hpl-queued',dependsOn:['hpl']}])
  profiles.setDefault({...profile,expectedEpoch:1,requestKey:'ttl-default'})
  const {taskId,revisions,admit}=await admittedRun(f,pod,nodes,profile,['hpl','hpl-queued'])
  await runBench(f,taskId,admit.steps[0]!.stepId,revisions)

  const child=f.domain.authority.prepareApproved(f.domain.mandateFor(taskId,admit.steps[1]!.stepId))
  let now=Date.now(),fenceReached=false
  f.domain.clock.now=()=>now
  f.domain.hook.beforeStart=()=>{
   fenceReached=true
   // Advance after the real asynchronous transport preparation and durable
   // Operation commitment, immediately before consumeStartPermit's final fence.
   now+=hpl.acceptanceEvidenceTtlMs+1
  }
  const attempt=await f.domain.effects.dispatch(child.actionMandateId)
  expect(fenceReached).toBe(true)
  expect(opView(f,attempt.operationId)).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null})
  expect(f.db.readTx(d=>d.prepare("SELECT wire_at FROM action_transport_attempts WHERE operation_id=? AND phase='start'").get(attempt.operationId))).toEqual({wire_at:null})
  expect(held(f)).toBe(2)
  const sends=wire(install.tasks,'bench').filter(x=>x.name==='bench_run')
  expect(sends).toHaveLength(1)
  expect(sends[0]!.args.idempotency_key).not.toBe(child.requestKey)
  await f.close();store=undefined;store=await open(home,install)
  await store.domain.effects.reconcile(attempt.operationId)
  const proof=opView(store,attempt.operationId)
  expect(proof).toMatchObject({state:'unknown',waitClosed:false,requestKey:child.requestKey})
  expect(held(store)).toBe(2)
  expect(wire(install.tasks,'bench').at(-1)).toMatchObject({name:'task_status',args:{tool:'bench_run',idempotency_key:child.requestKey}})
 }finally{
  try{await store?.close()}finally{rmSync(home,{recursive:true,force:true})}
 }
},45000)
