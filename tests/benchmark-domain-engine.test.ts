import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,rmSync,appendFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {openStore,TaskControl,AssistantIdentity,ActionAuthority,acquireRuntimeOwner,type BenchmarkWorkRequest} from '../packages/plugin-ops-store/src/index.ts'
import {releaseQuarantine} from '../packages/plugin-ops-store/src/restore.ts'
import {CluskitOps} from '../packages/plugin-cluskit-ops/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {fileURLToPath} from 'node:url'
import {AssetIdentity,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRunner} from '../packages/plugin-cluskit-ops/src/benchmark-runner.ts'
import {OperationEngine} from '../packages/plugin-cluskit-ops/src/operations.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {readBenchOriginal,compareBenchResults} from '../packages/plugin-cluskit-ops/src/coverage-history.ts'
import {benchmarkDomainOwner} from './fixtures/benchmark-domain-owner.ts'
import {provision} from './fixtures/benchmark-witness.ts'

const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const off of cleanup.splice(0).reverse())await off()})
async function fixture(count=1,min=0.005){
 const home=mkdtempSync(join(tmpdir(),'benchmark-domain-')),install=provision(home),handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source)
 await pool.start()
 const capacity=()=>({providerId:pool.providerId,available:true,revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}),domain=await benchmarkDomainOwner(db,home,pool,capacity)
 cleanup.push(async()=>{try{await domain.close();await pool.close()}finally{handle.close();rmSync(home,{recursive:true,force:true})}})
 const assets=new AssetIdentity(db),observation={channel:'inband_ssh' as const,address:'192.0.2.37',serial:'P4-DOMAIN-0037',hostname:'domain-fixture',health:'healthy' as const}
 assets.recordBatch({batchId:'domain-identity',observations:[{...observation,sampledAt:Date.now()}]})
 const node=assets.admitBatch({batchId:'domain-identity',previewDigest:assets.previewBatch('domain-identity').previewDigest,requestKey:'admit-domain-node'}).items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const){const asset=db.readTx(d=>d.prepare('SELECT revision,lifecycle_state FROM ops_assets WHERE object_ref=?').get(node)!) as {revision:unknown;lifecycle_state?:string};if(asset.lifecycle_state===targetState||asset.lifecycle_state==='debugging')continue;new Lifecycle(db).apply({objectRef:node,targetState,expectedRevision:Number(asset.revision),expectedGeneration:1,requestKey:randomUUID(),reason:'本地夹具台账已复核'})}
 await new Promise(done=>setTimeout(done,2));assets.recordBatch({batchId:'domain-fresh-identity',observations:[{...observation,sampledAt:Date.now()}]})
 const step:ProfileStep={id:'hpl-1',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min}},weight:1,acceptanceEvidenceTtlMs:300000}
 const profiles=new BenchmarkProfiles(db),draft=profiles.manageProfileDraft({profileId:'domain-hpl',name:'Domain HPL',requestKey:'profile-draft',spec:{steps:Array.from({length:count},(_,i)=>({...step,id:'hpl-'+(i+1),dependsOn:i?['hpl-'+i]:[]}))}}),published=profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'profile-publish'}),
  taskId=new TaskControl(db).createTask('owner-session','显式 owner 基准动作','benchmark'),input={taskId,targetRef:node,...published,bindings:Array.from({length:count},(_,i)=>({stepName:'hpl-'+(i+1),targets:[{objectRef:node,deviceRefs:[]}]}))},snapshot=domain.revisions.previewAdmission(input),preview=domain.preview(input)
 const rows=(table:string)=>db.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()),wire=()=>{try{return readFileSync(join(install.tasks,'bench-calls.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as {name:string;args:Record<string,unknown>})}catch{return []}},
  starts=()=>wire().filter(c=>c.name==='bench_run'),held=()=>rows('physical_holds').filter(h=>h.released_at===null),evidence=new BenchmarkEvidence(db,pool)
 return {home,db,pool,domain,capacity,taskId,input,snapshot,preview,rows,wire,starts,held,node,evidence}
}

it('materializes one pending graph, excludes its legacy producer and replays an identical owner command without new authority or effects',async()=>{
 const h=await fixture(),engine=new OperationEngine(h.db,h.pool,h.capacity),runner=new BenchmarkRunner(h.db,h.domain.revisions,q=>engine.dispatch(q),(t,o)=>h.evidence.collect(t,o))
 cleanup.push(async()=>{await runner.close();await engine.close()})
 const taskBefore=h.rows('tasks')[0],before=h.rows('benchmark_steps').map(s=>s.step_id)
 await Promise.all([runner.tick(),h.domain.effects.tick()])
 expect(h.rows('tasks')[0]).toEqual(taskBefore)
 expect(h.rows('benchmark_progress_queue')).toEqual([])
 expect(h.rows('ops_operations')).toEqual([]);expect(h.held()).toEqual([]);expect(h.starts()).toEqual([])
 const repeat=h.domain.authority.previewBenchmarkWork({...h.domain.cas(h.taskId),runId:h.preview.runId,
  request:{kind:'admission',input:h.input as unknown as BenchmarkWorkRequest['request'],snapshotDigest:h.snapshot.snapshotDigest},issuer:{kind:'typed_command'},expectedDomainRevision:1,expectedDomainControlRevision:1,expectedPlanRevision:1})
 expect(repeat).toMatchObject({domainPreviewId:h.preview.domainPreviewId,duplicate:true})
 expect(h.rows('benchmark_steps').map(s=>s.step_id)).toEqual(before)
 expect(h.rows('action_owner_commands')).toHaveLength(1)
 expect(h.rows('action_mandates')).toEqual([])
 h.domain.approve(h.preview)
 const step=String(before[0]),[a,b]=await Promise.all([h.domain.dispatch(h.taskId,step),h.domain.dispatch(h.taskId,step)])
 expect(a.operationId).toBe(b.operationId);expect(h.starts()).toHaveLength(1)
 expect(h.rows('ops_operations')).toHaveLength(1);expect(h.rows('ops_operations')[0]).toMatchObject({kind:'action',step_id:step})
 expect(h.rows('benchmark_steps')[0]!.operation_id).toBe(a.operationId)
})

it('revises only an uncommitted child A→B→A under the same root and occurrence; old approval cannot send and original evidence remains bound',async()=>{
 const h=await fixture(2),approved=h.domain.approve(h.preview),steps=h.rows('benchmark_steps'),first=String(steps[0]!.step_id),child=String(steps[1]!.step_id),childExecution=h.preview.actionPreview.actions[1]!.stepExecutionId,
  started=await h.domain.dispatch(h.taskId,first)
 const revise=(percent:number)=>{
  const run=h.rows('benchmark_runs')[0]!,input={taskId:h.taskId,runId:String(run.run_id),stepEdits:[{stepId:child,args:{percent}}]},snapshot=h.domain.revisions.previewRevision(input)
  return h.domain.authority.previewBenchmarkWork({...h.domain.cas(h.taskId),runId:String(run.run_id),request:{kind:'revision',input:input as unknown as BenchmarkWorkRequest['request'],snapshotDigest:snapshot.snapshotDigest},
   expectedDomainRevision:Number(run.revision),expectedDomainControlRevision:Number(run.control_revision),issuer:{kind:'typed_command'},expectedPlanRevision:Number(h.rows('action_plans')[0]!.head_revision)})
 }
 const b=revise(0.02);h.domain.approve(b)
 expect(b.actionPreview.actions[1]!.stepExecutionId).toBe(childExecution)
 const a=revise(0.01);h.domain.approve(a)
 expect(a.actionPreview.actions[1]!.stepExecutionId).toBe(childExecution)
 expect(h.rows('action_step_executions')).toHaveLength(2)
 expect(h.rows('ops_operations')).toHaveLength(1);expect(h.starts()).toHaveLength(1);expect(h.held()).toHaveLength(1)
 await expect(h.domain.effects.dispatch(approved.actionMandateIds![1]!)).rejects.toThrow('action_plan_changed')
 await h.domain.effects.reconcile(started.operationId);await h.evidence.collect(h.taskId,started.operationId)
 const final=await h.domain.dispatch(h.taskId,child)
 expect(h.starts()).toHaveLength(2);expect(h.starts()[1]!.args.percent).toBe(0.01)
 expect(h.rows('benchmark_steps')[1]).toMatchObject({revision:3,operation_id:final.operationId})
 await h.domain.effects.reconcile(final.operationId);await h.evidence.collect(h.taskId,final.operationId)
 expect(h.db.readTx(d=>coverageReport(d,{taskId:h.taskId,targetRef:h.node})).ready).toBe(true)
 const originals=h.rows('benchmark_results').map(row=>String(row.result_id))
 expect(originals).toHaveLength(2)
 const raw=h.db.readTx(d=>readBenchOriginal(d,originals[0]!))
 expect(raw).toMatchObject({operationId:started.operationId,sha256:expect.stringMatching(/^[a-f0-9]{64}$/u),text:expect.stringContaining('PASSED')})
 expect(h.db.readTx(d=>compareBenchResults(d,originals[0]!,originals[1]!))).toMatchObject({mode:'quantitative',reason:'matched'})
 expect(h.held()).toHaveLength(1);expect(h.domain.verify(h.taskId)).toEqual({released:true});expect(h.held()).toEqual([])
 // Editing the committed domain child cannot mint another execution.
 expect(()=>revise(0.03)).toThrow('benchmark_step_committed')
 expect(h.rows('ops_operations')).toHaveLength(2);expect(h.starts()).toHaveLength(2)
})

it('keeps failed metric quality and root responsibility after a proven exit, with explicit owner handoff that does not report success',async()=>{
 const h=await fixture(1,1);h.domain.approve(h.preview)
 const op=await h.domain.dispatch(h.taskId,String(h.rows('benchmark_steps')[0]!.step_id))
 expect((await h.domain.effects.reconcile(op.operationId)).state).toBe('completed')
 const coverage=await h.evidence.collect(h.taskId,op.operationId)
 expect(coverage).toMatchObject({ready:false,required:{passed:0,total:1}})
 expect(coverage.required.cells[0]).toMatchObject({status:'current',reason:'threshold_not_met'})
 expect(h.rows('action_hold_usage_settlements')).toHaveLength(1);expect(h.held()).toHaveLength(1)
 expect(()=>h.domain.verify(h.taskId)).toThrow('benchmark_quality_verification_required')
 h.domain.handoff(h.taskId)
 expect(h.held()).toEqual([]);expect(h.rows('tasks')[0]!.status).not.toBe('completed')
 expect(h.db.readTx(d=>coverageReport(d,{taskId:h.taskId,targetRef:h.node})).ready).toBe(false)
 expect(h.starts()).toHaveLength(1)
})

it('publishes only a host-derived configured provider preview, and returns a lost review receipt before a changed installation can hide it',async()=>{
 const home=mkdtempSync(join(tmpdir(),'benchmark-binding-preview-')),install=provision(home),handle=openStore(home,()=>{}),db=handle.db,owner=acquireRuntimeOwner(home,'embedded'),authority=new ActionAuthority(db,owner)
 new AssistantIdentity(db).bind('owner-session')
 if(install.source.type!=='stdio')throw Error('fixture_stdio_required')
 const service=new CluskitOps({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db),actionAuthority:authority,releaseQuarantine:(g,n)=>releaseQuarantine(db,g,n)},
  {benchmark:{cluskit_stdio:{command:install.source.command,env:install.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}})
 cleanup.push(async()=>{try{await service.close()}finally{owner.close();handle.close();rmSync(home,{recursive:true,force:true})}})
 const preview=await service.previewConfiguredBenchmarkAction('domain.configured_benchmark'),request={sessionId:'owner-session',expectedBindingRevision:1,expectedRevision:0,requestKey:'configured-binding-owner-review',action:'domain.configured_benchmark',expectedPreviewDigest:preview.previewDigest}
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM action_bindings').get()!.n)).toBe(0)
 await expect(service.reviewConfiguredBenchmarkAction({...request,expectedPreviewDigest:'0'.repeat(64)})).rejects.toThrow('benchmark_action_binding_preview_stale')
 const ref=await service.reviewConfiguredBenchmarkAction(request)
 expect(ref.sha256).toBe(preview.previewDigest)
 appendFileSync(install.source.command,'\n// installation changed after the approved response was lost\n')
 expect(await service.reviewConfiguredBenchmarkAction(request)).toEqual(ref)
 await expect(service.reviewConfiguredBenchmarkAction({...request,action:'different.public_action'})).rejects.toThrow('request_key_conflict')
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
})

it('accepts only the reviewed, exact Clusmcp original; summary pages, wrong targets and wrong digests cannot qualify',async()=>{
 const home=mkdtempSync(join(tmpdir(),'benchmark-domain-wrapper-')),handle=openStore(home,()=>{}),db=handle.db,owner=acquireRuntimeOwner(home,'embedded'),authority=new ActionAuthority(db,owner),tasks=new TaskControl(db)
 new AssistantIdentity(db).bind('owner-session')
 const store={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks,actionAuthority:authority,releaseQuarantine:(g:number,n:string)=>releaseQuarantine(db,g,n)},gateway=new Gateway(store,home),
  control=join(home,'control.json'),wire=join(home,'wire.jsonl'),state=join(home,'provider.json'),effects=join(home,'effects.jsonl')
 writeFileSync(control,JSON.stringify({benchmarkEvidencePages:true,benchmarkOriginal:true}),{mode:0o600})
 const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,state,effects],env:[]},
  connection=gateway.save({name:'P4 isolated progressive wrapper',config,previewDigest:gateway.preview(config).digest})
 await gateway.syncTools(connection)
 const service=new CluskitOps(store,{benchmark:{clusmcp:connection,limits:{revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}},gateway)
 cleanup.push(async()=>{try{await service.close();await gateway.close()}finally{owner.close();handle.close();rmSync(home,{recursive:true,force:true})}})
 const binding=await service.previewConfiguredBenchmarkAction('domain.configured_wrapper')
 expect(binding.definition).toMatchObject({providerId:'mcp:'+connection.connectionId,providerRevision:String(connection.revision),nativeRoute:{kind:'clusmcp_proxy',childToolName:'bench_run',wrapperToolName:'clus_call_action'}})
 await service.reviewConfiguredBenchmarkAction({sessionId:'owner-session',expectedBindingRevision:1,expectedRevision:0,requestKey:randomUUID(),action:'domain.configured_wrapper',expectedPreviewDigest:binding.previewDigest})
 const assets=new AssetIdentity(db),observation={channel:'inband_ssh' as const,address:'192.0.2.25',serial:'P4-WRAPPER-0025',hostname:'wrapper-node',health:'healthy' as const}
 assets.recordBatch({batchId:'wrapper-discovery',observations:[{...observation,sampledAt:Date.now()}]})
 const node=assets.admitBatch({batchId:'wrapper-discovery',previewDigest:assets.previewBatch('wrapper-discovery').previewDigest,requestKey:'wrapper-node-admit'}).items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const){const asset=db.readTx(d=>d.prepare('SELECT revision,lifecycle_state FROM ops_assets WHERE object_ref=?').get(node)!) as {revision:unknown;lifecycle_state?:string};if(asset.lifecycle_state===targetState||asset.lifecycle_state==='debugging')continue;new Lifecycle(db).apply({objectRef:node,targetState,expectedRevision:Number(asset.revision),expectedGeneration:1,requestKey:randomUUID(),reason:'隔离wrapper夹具准入'})}
 await new Promise(done=>setTimeout(done,2));assets.recordBatch({batchId:'wrapper-fresh-identity',observations:[{...observation,sampledAt:Date.now()}]})
 const spec:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',device:'cpu',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000},
  draft=service.profiles.manageProfileDraft({profileId:'wrapper-hpl',name:'Wrapper HPL',spec:{steps:[spec]},requestKey:'wrapper-profile'}),profile=service.profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'wrapper-publish'}),taskId=tasks.createTask('owner-session','正式wrapper形状本地基准链','benchmark'),
  input={taskId,targetRef:node,...profile,bindings:[{stepName:'hpl',targets:[{objectRef:node,deviceRefs:[]}]}]},snapshot=await service.previewAdmission(input),
  cas=(requestKey=randomUUID())=>{const t=db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId))!;return {sessionId:'owner-session',taskId,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:1,requestKey}},
  preview=authority.previewBenchmarkWork({...cas(),issuer:{kind:'typed_command'},request:{kind:'admission',input:input as unknown as BenchmarkWorkRequest['request'],snapshotDigest:snapshot.snapshotDigest},expectedDomainRevision:0,expectedDomainControlRevision:0,expectedPlanRevision:0}),
  decision={...cas(),domainPreviewId:preview.domainPreviewId,domainDigest:preview.domainDigest,actionRefs:preview.actionPreview.actions,decision:'approve' as const}
 const approved=authority.approveBenchmarkWork({...decision,confirmationPhase:1}),started=await service.actions!.dispatch(approved.actionMandateId!)
 const end=Date.now()+5000
 while((await service.actions!.reconcile(started.operationId)).state!=='completed'){if(Date.now()>end)throw Error('wrapper_fixture_exit_unobserved');await new Promise(done=>setTimeout(done,15))}
 const coverage=await service.collectEvidence(taskId,started.operationId)
 expect(coverage).toMatchObject({ready:false,required:{passed:0,total:1}})
 // The same real completed child now exposes its native result projection.
 // Structured metrics still cannot replace a missing original byte archive.
 writeFileSync(control,JSON.stringify({benchmarkEvidenceHpl:true,benchmarkOriginal:true,originalWrongDigest:true}),{mode:0o600})
 const measured=await service.collectEvidence(taskId,started.operationId)
 expect(measured).toMatchObject({ready:false,required:{passed:0,total:1}})
 expect(measured.required.cells[0]).toMatchObject({status:'review_required',historical_observation:{operationId:started.operationId,remoteJobId:authority.original(started.operationId).remoteJobId,
  originalSha256:null,metrics:{Rmax:{value:0.005961,unit:'TFLOPS'}}}})
 expect(authority.state('owner-session',{taskId}).reservations[0]).toMatchObject({released:false,verification:{available:true,ready:false,evidenceRefs:[]}})
 writeFileSync(control,JSON.stringify({benchmarkEvidenceHpl:true,benchmarkOriginal:true,originalWrongTarget:true}),{mode:0o600})
 expect(await service.collectEvidence(taskId,started.operationId)).toMatchObject({ready:false,required:{passed:0,total:1}})
 writeFileSync(control,JSON.stringify({benchmarkEvidenceHpl:true,benchmarkOriginal:true}),{mode:0o600})
 expect(await service.collectEvidence(taskId,started.operationId)).toMatchObject({ready:true,required:{passed:1,total:1}})
 const requests=readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.direction==='request'&&row.method==='tools/call'),starts=requests.filter(row=>row.name==='clus_call_action')
 expect(starts).toHaveLength(1);expect(starts[0].args).toEqual({tool:'bench_run',arguments:authority.original(started.operationId).frozen.args})
 expect(requests.filter(row=>row.name==='task_status').every(row=>row.args.idempotency_key===started.requestKey&&!Object.hasOwn(row.args,'task_id'))).toBe(true)
 expect(existsSync(effects)&&readFileSync(effects,'utf8').trim().split('\n').length).toBe(1)
 expect(db.readTx(d=>d.prepare('SELECT kind,step_id FROM ops_operations WHERE operation_id=?').get(started.operationId))).toMatchObject({kind:'action',step_id:db.readTx(d=>d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=?').get(preview.runId)!.step_id)})
 expect((await service.actions!.dispatch(approved.actionMandateId!)).operationId).toBe(started.operationId)
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(1)
})
