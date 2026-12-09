import {mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {AssetIdentity,Lifecycle,Topology} from '../packages/plugin-cluster-ledger/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore,TaskControl} from '../packages/plugin-ops-store/src/index.ts'
import {CluskitPool,type BenchProviderConfig} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkRunner} from '../packages/plugin-cluskit-ops/src/benchmark-runner.ts'
import {OperationEngine} from '../packages/plugin-cluskit-ops/src/operations.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions} from '../packages/plugin-cluskit-ops/src/revisions.ts'
import {NhcService,verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {PodDelivery} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {Incidents} from '../packages/plugin-cluskit-ops/src/incidents.ts'

const fixture = [
 "import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'",
 "import {createHash} from 'node:crypto'",
 "import {basename,dirname,join} from 'node:path'",
 "import {createInterface} from 'node:readline'",
 "let checks=0;const nhc=basename(process.argv[1])==='clusconf', root=process.env.CLUS_TASK_DIR||join(dirname(dirname(dirname(process.argv[1]))),'tasks')",
 "const calllog=join(root,nhc?'nhc-calls.jsonl':'bench-calls.jsonl'), control=join(root,nhc?'nhc-control.json':'bench-control.json')",
 "const sha=x=>createHash('sha256').update(x).digest('hex'), record=x=>appendFileSync(calllog,JSON.stringify(x)+'\\n')",
 "const schema=(fields,optional=[])=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,{type:v}])),required:Object.keys(fields).filter(k=>!optional.includes(k))})",
 "const readonly={readOnlyHint:true,destructiveHint:false}",
 "const tools=nhc?[{name:'nhc',annotations:readonly,inputSchema:schema({nodes:'string',protocol:'string',sync:'boolean'})}]:[",
 " {name:'bench_run',annotations:{readOnlyHint:false,destructiveHint:true},inputSchema:schema({benchmark:'string',nodes:'string',protocol:'string',device:'string',mode:'string',fanout:'integer',sync:'boolean',idempotency_key:'string',percent:'number',iterations:'integer',group_size:'integer'},['percent','iterations','group_size'])},",
 " {name:'task_status',annotations:readonly,inputSchema:schema({tool:'string',idempotency_key:'string',include_results:'boolean',task_id:'string'},['task_id','include_results'])},",
 " {name:'task_stream',annotations:readonly,inputSchema:schema({task_id:'string',from_seq:'integer',event_filter:'string',limit:'integer',wait_ms:'integer'},['event_filter','limit','wait_ms'])}]",
 "const rawLog=Buffer.from('WR00L2C2 1024 256 1 1 0.12 5.961e+00\\n||Ax-b||_oo = 1.0e-10 ...... PASSED\\n')",
 "createInterface({input:process.stdin}).on('line',line=>{",
 " const {id,method,params}=JSON.parse(line);if(id===undefined)return",
 " const out=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')",
 " const err=(code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\\n')",
 " const content=(structuredContent,isError=false)=>out({resultType:'complete',content:[{type:'text',text:'sealed fixture receipt'}],structuredContent,isError})",
 " if(method==='initialize')return err(-32601,'use modern discovery')",
 " if(params?._meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return err(-32602,'missing modern metadata')",
 " if(method==='server/discover')return out({resultType:'complete',supportedVersions:['2026-07-28'],ttlMs:0,cacheScope:'private',capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:nhc?'clusconf':'clusbench',version:'0.0.0-g4-fixture'}}})",
 " if(method==='tools/list')return out({resultType:'complete',ttlMs:0,cacheScope:'private',tools})",
 " if(method!=='tools/call')return err(-32601,'unknown method')",
 " const {name,arguments:args}=params;record({name,args})",
 " const mode=existsSync(control)?JSON.parse(readFileSync(control)):{}",
 " if(nhc){",
 "  if(name!=='nhc'||args.sync!==true||args.protocol!=='ssh')return err(-32602,'expected independent NHC')",
 "  const addrs=args.nodes.split(','), health=mode.health??'healthy', success=health==='healthy'",
 "  return content({mode:'sync',terminal:true,task_id:'nhc-'+sha(JSON.stringify([process.pid,++checks,args])).slice(0,16),state:success?'COMPLETE':'FAILED',total:addrs.length,succeeded:success?addrs.length:0,failed:success?0:addrs.length,canceled:0,command_results:addrs.map(node=>({node,state:success?'succeeded':'failed',code:success?0:1,data:{health,source:'nhc',protocol:'ssh',exit_code:success?0:1,truncated:false}}))},!success)",
 " }",
 " if(name==='bench_run'){",
 "  if(args.sync!==false||!args.idempotency_key)return err(-32602,'expected asynchronously persisted benchmark')",
 "  const generation=sha(args.idempotency_key).slice(0,32), tid='bench-'+generation, dest=join(root,tid), filepath=join(root,tid+'.json')",
 "  if(existsSync(filepath))return err(-32602,'duplicate benchmark must not occur')",
 "  const nodes=args.nodes.split(','), events=[], sealed={}",
 "  mkdirSync(join(dest,'.state'),{mode:0o700,recursive:true})",
 "  for(let i=0;i<nodes.length;i++){",
 "   const node=nodes[i], seq=i+1, stamp=new Date().toISOString(), path='hpl-'+seq+'.log'",
 "   events.push({event:'result',seq,ts:stamp,task_id:tid,main_id:tid,stage:'benchmark',node,state:'succeeded',data:{result_id:generation+':'+seq,benchmark:'hpl',item_index:0,step:1,metrics:{N:1024,NB:256,P:1,Q:1,Time:0.12,Rmax:0.005961,Residual:1e-10,Unit:'TFLOPS'},row:{benchmark:'hpl',item_index:0,node,device:'cpu',step:1,status:'succeeded',start_time:stamp,end_time:stamp}}})",
 "   sealed[path]={meta:{task_id:tid,generation:tid,protocol:'ssh',benchmark:'hpl',item:0,step:0,nodes:[node]},path,size:rawLog.length,sha256:sha(rawLog)}",
 "   writeFileSync(join(dest,path),rawLog,{mode:0o600})",
 "  }",
 "  writeFileSync(join(dest,'.state','benchmark-logs.json'),JSON.stringify(sealed),{mode:0o600})",
 "  writeFileSync(join(dest,'.state','bench-result-rows.json'),JSON.stringify({version:1,task_id:tid,generation,last_sequence:events.length,delivered_through:events.length}),{mode:0o600})",
 "  writeFileSync(filepath,JSON.stringify({tid,generation,events}),{mode:0o600})",
 "  if(mode.loseReply)process.exit(0)",
 "  return content({task_id:tid,state:'RUNNING',mode:'async'})",
 " }",
 " if(name==='task_status'&&(args.task_id||args.tool!=='bench_run'))return err(-32602,'only original-key lookup permitted')",
 " const rid=args.task_id||'bench-'+sha(args.idempotency_key).slice(0,32), path=join(root,rid+'.json')",
 " if(!existsSync(path))return content({found:false,state:'NOT_FOUND',idempotency_key:args.idempotency_key})",
 " const native=JSON.parse(readFileSync(path)), base={task_id:native.tid,state:'COMPLETE'}, tail=native.events.length+1",
 " if(name==='task_status')return content({...base,found:true,task_type:'BASE_BENCH',remote_exit_verified:true,remote_execution_state:'EXITED',remote_exit_generation:native.generation,results:args.include_results?native.events.slice(0,1):[],results_next_seq:2,results_complete:tail<=2})",
 " if(name==='task_stream'){const events=native.events.filter(e=>e.seq>=args.from_seq);return content({...base,events,count:events.length,next_seq:tail,terminal:true})}",
 " return err(-32602,'unexpected tool')",
 "})",
].join('\n')

function provision(home:string){
 const dirs={root:join(home,'install'),tasks:join(home,'tasks'),logs:join(home,'logs')}
 for(const path of [join(dirs.root,'bin'),dirs.tasks,dirs.logs])mkdirSync(path,{recursive:true,mode:0o700})
 const bench=join(dirs.root,'bin','clusbench'),nhc=join(dirs.root,'bin','clusconf'),cfg=join(home,'cluskit.yaml')
 for(const bin of [bench,nhc])writeFileSync(bin,'#!'+process.execPath+'\n'+fixture,{mode:0o700})
 writeFileSync(cfg,'{}',{mode:0o600})
 const source:BenchProviderConfig={type:'stdio',command:bench,env:{CLUS_ROOT:dirs.root,CLUS_TASK_DIR:dirs.tasks,CLUSKIT_LOG_DIR:dirs.logs,CLUS_CONFIG_FILE:cfg}}
 return {...dirs,source,nhc,mode:(value:object)=>writeFileSync(join(dirs.tasks,'bench-control.json'),JSON.stringify(value),{mode:0o600}),nhcMode:(value:object)=>writeFileSync(join(dirs.tasks,'nhc-control.json'),JSON.stringify(value),{mode:0o600})}
}
type TestInstall=ReturnType<typeof provision>
async function open(home:string,install:TestInstall){
 const handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source),gateway=new Gateway(db,home)
 const capacity=()=>({providerId:pool.providerId,available:true,revision:1,maxNodes:2,maxDevices:0,maxConcurrentOperations:1,maxParallelism:2})
 const engine=new OperationEngine(db,pool,capacity)
 const close=async()=>{try{await engine.close();await gateway.close()}finally{try{await pool.close()}finally{handle.close()}}}
 try{expect((await pool.start()).canDispatch).toBe(true);return {db,pool,gateway,engine,close}}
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
function admittedRun(store:TestStore,pod:string,nodes:string[],p:{profileId:string;version:number},stepNames:string[]){
 const taskId=new TaskControl(store.db).createTask('owner-session','验收 '+p.profileId,'benchmark')
 const revisions=new BenchmarkRevisions(store.db,cap(store))
 const input={taskId,targetRef:pod,...p,bindings:stepNames.map(stepName=>({stepName,targets:nodes.map(objectRef=>({objectRef,deviceRefs:[]}))}))}
 const snapshot=revisions.previewAdmission(input),admit=revisions.admit({...input,snapshotDigest:snapshot.snapshotDigest,requestKey:'admit:'+taskId})
 return {taskId,admit,revisions}
}
const report=(store:TestStore,pod:string,taskId:string)=>store.db.readTx(d=>coverageReport(d,{taskId,targetRef:pod}))
async function runBench(store:TestStore,taskId:string,stepId:string,revisions:BenchmarkRevisions){
 const draft=revisions.getDispatchRequest(taskId,stepId)
 const started=await store.engine.dispatch(draft)
 expect(started).toMatchObject({state:'dispatched',waitClosed:false})
 expect(held(store)).toBe(2)
 const done=await store.engine.reconcileOperation(taskId,started.operationId)
 expect(done).toMatchObject({state:'completed',waitClosed:true})
 expect(held(store)).toBe(0)
 const evidence=new BenchmarkEvidence(store.db,store.pool)
 await evidence.collect(taskId,done.operationId)
 return done
}
async function bindNhc(store:TestStore,install:TestInstall){
 const conf={transport:'stdio' as const,command:install.nhc,args:['mcp'],env:[]}
 const preview=store.gateway.preview(conf)
 const ref=store.gateway.save({name:'Independent NHC',config:conf,previewDigest:preview.digest})
 const list=await store.gateway.syncTools(ref)
 const tool=list.tools?.find(t=>t.toolName==='nhc')
 expect(tool).toMatchObject({readOnlyHint:true,destructiveHint:false,authorized:false})
 const source=new NhcService(store.db,store.gateway)
 source.bindSource({...ref,digest:tool!.digest,requestKey:'bind-g4-nhc',expectedGeneration:1})
 expect(store.gateway.tools('owner-session')).toEqual([])
 // Binding a known adapter is not a public grant; only an explicit scope update can offer it.
 expect(store.gateway.tools('ordinary-ungranted')).toEqual([])
 return source
}
async function replaceAndRecheck(store:TestStore,source:NhcService,node:string,originalOperationId:string,install:TestInstall){
 const ledger=new AssetIdentity(store.db),incidents=new Incidents(store.db, {run:q=>source.run(q),verify:verifyNhcEvidence})
 const latest=store.db.readTx(d=>d.prepare("SELECT payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh'").get(node)!)
 const current=JSON.parse(String(latest.payload_json)) as {address:string;serial:string;hostname:string}
 const record=(batchId:string,sampledAt:number)=>ledger.recordBatch({batchId,observations:[{address:current.address,serial:current.serial,hostname:current.hostname,channel:'inband_ssh',sampledAt,health:'healthy'}]})
 record('before-pod7-component-exchange',Date.now())
 const obs=store.db.readTx(d=>d.prepare("SELECT observation_id FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' ORDER BY rowid").all(node).map(u=>String(u.observation_id)))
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
  const m=admittedRun(store,pod,nodes,mixed,['hpl','mpi-hpl'])
  const mStep=m.admit.steps.find(s=>s.stepName==='hpl')!.stepId, mGroup=m.admit.steps.find(s=>s.stepName==='mpi-hpl')!.stepId
  const stale=m.revisions.getDispatchRequest(m.taskId,mStep)
  m.revisions.dispatchControl({taskId:m.taskId,runId:m.admit.runId,paused:true,expectedControlRevision:1,requestKey:'g4-pause'})
  m.revisions.dispatchControl({taskId:m.taskId,runId:m.admit.runId,paused:false,expectedControlRevision:2,requestKey:'g4-resume'})
  await expect(store.engine.dispatch(stale)).rejects.toThrow('benchmark_step_not_dispatchable')
  await runBench(store,m.taskId,mStep,m.revisions)
  expect(report(store,pod,m.taskId)).toMatchObject({ready:false,required:{total:3,passed:2},planned:{total:3,passed:2}})
  expect(report(store,pod,m.taskId).required.cells.find(c=>c.scopeKind==='group')).toMatchObject({passed:false,historical_observation:null})
  m.revisions.skipStep({taskId:m.taskId,runId:m.admit.runId,stepId:mGroup,expectedRevision:3,reason:'不把未跑组测当通过',requestKey:'g4-skip-mpi'})
  expect(report(store,pod,m.taskId)).toMatchObject({ready:false,required:{total:3,passed:2},planned:{total:2,passed:2}})

  const acceptedRun=admittedRun(store,pod,nodes,single,['hpl'])
  const stepId=acceptedRun.admit.steps[0]!.stepId, original=acceptedRun.revisions.getDispatchRequest(acceptedRun.taskId,stepId)
  install.mode({loseReply:true})
  const lost=await store.engine.dispatch(original)
  expect(lost).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null})
  expect(held(store)).toBe(2)
  await store.close();store=undefined;install.mode({});store=await open(home,install)
  const done=await store.engine.reconcileOperation(acceptedRun.taskId,lost.operationId)
  expect(done).toMatchObject({state:'completed',waitClosed:true,requestKey:original.requestKey})
  expect(held(store)).toBe(0)
  expect(report(store,pod,acceptedRun.taskId).ready).toBe(false)

  const source=await bindNhc(store,install),pods=new PodDelivery(store.db,source)
  const accept={podRef:pod,taskId:acceptedRun.taskId,revision:0,expectedGeneration:1,requestKey:'g4-first-accept'}
  expect(()=>pods.accept({...accept,taskId:m.taskId,requestKey:'g4-accept-no-group'})).toThrow('delivery_coverage_required')
  expect(()=>pods.accept(accept)).toThrow('delivery_coverage_required')
  const evidence=new BenchmarkEvidence(store.db,store.pool)
  const first=await evidence.collect(acceptedRun.taskId,done.operationId)
  expect(first).toMatchObject({ready:true,required:{total:2,passed:2},planned:{total:2,passed:2}})
  expect(first.required.cells.every(c=>c.historical_observation?.remoteJobId===done.remoteJobId&&c.historical_observation.originalSha256)).toBe(true)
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

  const renewed=admittedRun(store,pod,nodes,single,['hpl'])
  await runBench(store,renewed.taskId,renewed.admit.steps[0]!.stepId,renewed.revisions)
  const newer=pods.accept({...accept,taskId:renewed.taskId,requestKey:'g4-reaccept-new-results'})
  expect(newer.stage).toBe('accepted')
  install.nhcMode({health:'unknown'})
  await expect(pods.activate({...accept,taskId:renewed.taskId,revision:newer.revision,requestKey:'g4-activate-nhc-unknown'})).rejects.toThrow('healthy_nhc_evidence_required')
  expect(lifecycle(store,pod).lifecycle_state).toBe('pending_delivery')
  install.nhcMode({health:'healthy'})
  const activation={...accept,taskId:renewed.taskId,revision:newer.revision,requestKey:'g4-activate-current'}
  const result=await pods.activate(activation)
  expect(result).toMatchObject({stage:'activated',nhc:{health:'healthy'}})
  expect(await pods.activate(activation)).toEqual(result)
  expect([pod,...nodes].every(ref=>lifecycle(store!,ref).lifecycle_state==='in_service')).toBe(true)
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
  const plan=admittedRun(f,pod,nodes,profile,['hpl','hpl-followup'])
  const {taskId,revisions,admit}=plan,first=admit.steps[0]!.stepId,child=admit.steps[1]!.stepId
  const evidence=new BenchmarkEvidence(f.db,f.pool)
  let schedulerAt=Date.now()
  const loop=runner=new BenchmarkRunner(f.db,revisions,q=>f.engine.dispatch(q),(t,o)=>evidence.collect(t,o),()=>schedulerAt)
  const wireCalls=()=>wire(install.tasks,'bench')
  const sendCount=()=>wireCalls().filter(c=>c.name==='bench_run').length
  const step=(id:string)=>f.db.readTx(d=>d.prepare('SELECT status,operation_id FROM benchmark_steps WHERE step_id=?').get(id)!)
  const queue=(id:string,kind:'dispatch'|'evidence')=>f.db.readTx(d=>d.prepare('SELECT attempts,outcome,due_at FROM benchmark_progress_queue WHERE step_id=? AND work_kind=?').get(id,kind))
  const control=(paused:boolean,expectedControlRevision:number,requestKey:string)=>revisions.dispatchControl({taskId,runId:admit.runId,paused,expectedControlRevision,requestKey})

  const firstTick=loop.tick()
  expect(loop.tick()).toBe(firstTick)
  await firstTick
  expect(sendCount()).toBe(1)
  expect(step(first)).toMatchObject({status:'running'})
  expect(step(child)).toMatchObject({status:'queued',operation_id:null})
  const operationId=String(step(first).operation_id)
  control(true,1,'runner-pause-unsettled')
  await loop.tick()
  expect(held(f)).toBe(2)
  expect(f.engine.snapshot(taskId,operationId)).toMatchObject({waitClosed:false, state:'dispatched'})
  expect(sendCount()).toBe(1)
  const terminal=await f.engine.reconcileOperation(taskId,operationId)
  expect(terminal).toMatchObject({waitClosed:true,state:'completed'})
  expect(held(f)).toBe(0)

  const original=join(install.tasks,terminal.remoteJobId!,'hpl-2.log')
  renameSync(original,original+'.temporarily-unavailable')
  await loop.tick()
  expect(queue(first,'evidence')).toMatchObject({outcome:'evidence_needs_review',attempts:1})
  expect(report(f,pod,taskId).planned.cells.filter(c=>c.stepName==='hpl'&&c.passed)).toHaveLength(1)
  control(false,2,'runner-resume-unqualified')
  await expect(f.engine.dispatch(revisions.getDispatchRequest(taskId,child))).rejects.toThrow('benchmark_dependency_unqualified')
  expect(step(child)).toMatchObject({status:'queued',operation_id:null})
  await loop.tick()
  const blocked=queue(child,'dispatch')
  expect(blocked?.outcome).toBe('benchmark_dependency_unqualified')
  expect(Number(blocked?.due_at)).toBeGreaterThan(schedulerAt)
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
  expect(step(child)).toMatchObject({status:'running'})
  expect(sendCount()).toBe(2)
  expect(new Set(wireCalls().filter(c=>c.name==='bench_run').map(c=>c.args.idempotency_key)).size).toBe(2)
  expect(await f.engine.reconcileOperation(taskId,String(step(child).operation_id))).toMatchObject({waitClosed:true})
  await loop.tick()
  expect(report(f,pod,taskId)).toMatchObject({ready:true,required:{total:4,passed:4},planned:{total:4,passed:4}})
  await loop.tick()
  expect(sendCount()).toBe(2)
  expect(queue(child,'evidence')).toMatchObject({outcome:'evidence_recorded',attempts:1})
 }finally{
  try{await runner?.close();await store?.close()}finally{rmSync(home,{recursive:true,force:true})}
 }
},45000)

it('G4 rechecks prerequisite TTL immediately before the first native send, and retains the admitted hold on an interrupted dispatch',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-cluskit-g4-ttl-'))),install=provision(home)
 let store:TestStore|undefined,fenced:OperationEngine|undefined
 try{
  const f=store=await open(home,install),{pod,nodes}=nodesAndPod(f)
  new Lifecycle(f.db).apply({objectRef:pod,targetState:'debugging',reason:'启动整组调试',requestKey:'ttl-start-debug',expectedRevision:Number(lifecycle(f,pod).revision),expectedTopologyRevision:2,expectedGeneration:1})
  const profiles=new BenchmarkProfiles(f.db),profile=publish(profiles,'ttl-gate',[hpl,{...hpl,id:'hpl-queued',dependsOn:['hpl']}])
  profiles.setDefault({...profile,expectedEpoch:1,requestKey:'ttl-default'})
  const {taskId,revisions,admit}=admittedRun(f,pod,nodes,profile,['hpl','hpl-queued'])
  await runBench(f,taskId,admit.steps[0]!.stepId,revisions)

  const child=revisions.getDispatchRequest(taskId,admit.steps[1]!.stepId)
  let now=Date.now(),fenceReached=false
  const provider={
   providerId:f.pool.providerId,catalogDigest:f.pool.catalogDigest,lookup:f.pool.lookup.bind(f.pool),
   dispatch:(...args:Parameters<CluskitPool['dispatch']>)=>{
    const [id,key,parameters,catalogDigest,preSend]=args
    return f.pool.dispatch(id,key,parameters,catalogDigest,()=>{
     fenceReached=true
     // Advance after local admission and after the real transport's catalogue
     // handshake, before the provider can receive this child bench_run.
     now+=hpl.acceptanceEvidenceTtlMs+1
     preSend?.()
    })
   },
  }
  const engine=fenced=new OperationEngine(f.db,provider,cap(f),()=>now)
  const attempt=await engine.dispatch(child)
  expect(fenceReached).toBe(true)
  expect(attempt).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null,reason:'submit_outcome_unknown'})
  expect(held(f)).toBe(2)
  const sends=wire(install.tasks,'bench').filter(x=>x.name==='bench_run')
  expect(sends).toHaveLength(1)
  expect(sends[0]!.args.idempotency_key).not.toBe(child.requestKey)
  const proof=await engine.reconcileOperation(taskId,attempt.operationId)
  expect(proof).toMatchObject({state:'unknown',reason:'original_key_not_found',waitClosed:false,requestKey:child.requestKey})
  expect(held(f)).toBe(2)
  expect(wire(install.tasks,'bench').at(-1)).toMatchObject({name:'task_status',args:{tool:'bench_run',idempotency_key:child.requestKey}})
 }finally{
  try{await fenced?.close();await store?.close()}finally{rmSync(home,{recursive:true,force:true})}
 }
},45000)
