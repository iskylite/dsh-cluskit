import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync,mkdirSync,readdirSync,statSync,copyFileSync,renameSync} from 'node:fs'
import {join,relative} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {expect} from 'vitest'
import {openStore,TaskControl,AssistantIdentity,releaseQuarantine,type OpsStore} from '../../packages/plugin-ops-store/src/index.ts'
import {AssetIdentity,Lifecycle,Topology} from '../../packages/plugin-cluster-ledger/src/index.ts'
import {CluskitPool} from '../../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkProfiles,type ProfileStep} from '../../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkEvidence} from '../../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {DeliveryService} from '../../packages/plugin-cluskit-ops/src/delivery.ts'
import {ServingService} from '../../packages/plugin-cluskit-ops/src/serving-service.ts'
import {NhcService} from '../../packages/plugin-cluskit-ops/src/nhc.ts'
import {mcpServingActionAdapter} from '../../packages/plugin-cluskit-ops/src/serving-adapter.ts'
import type {ServingProfileInput} from '../../packages/plugin-cluskit-ops/src/serving-contract.ts'
import {Gateway} from '../../packages/plugin-ops-mcp/src/gateway.ts'
import {installFixtureReadReviewer} from '../helpers/reviewed-mcp.ts'
import {benchmarkDomainOwner} from './benchmark-domain-owner.ts'
import {provision} from './benchmark-witness.ts'

/** Genuine local benchmark Action + original bytes + quality release precede accept. */
export async function servingFixture(scopeKind:'node'|'pod'='node',configuration:{compensation?:boolean;stabilityWindowMs?:number}={}){
 const root=mkdtempSync(join(tmpdir(),'serving-domain-')),home=join(root,'home'),install=provision(home),handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source)
 let offset=0
 const clock={now:()=>Date.now()+offset},advance=(ms:number)=>{offset+=ms}
 await pool.start()
 const count=scopeKind==='pod'?2:1,capacity=()=>({providerId:pool.providerId,available:true,revision:1,maxNodes:count,maxDevices:0,maxConcurrentOperations:count,maxParallelism:count})
 const domain=await benchmarkDomainOwner(db,home,pool,capacity,clock)
 const store:OpsStore={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),onWriteCommit:db.onWriteCommit.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db),assistantIdentity:new AssistantIdentity(db),actionAuthority:domain.authority,releaseQuarantine:(g,n)=>releaseQuarantine(db,g,n),controlPlane:{role:'embedded'}}
 const gateway=new Gateway(store,home),reviewer=installFixtureReadReviewer(store,gateway)
 const readFailures:{tool:string;message:string}[]=[]
 if(process.env.B06_SERVING_EVIDENCE_ROOT){
  const actual= gateway.callNhc.bind(gateway)
  gateway.callNhc=async(...args)=>{try{return await actual(...args)}catch(error){readFailures.push({tool:'nhc',message:error instanceof Error?error.message:String(error)});throw error}}
  const servingRead=gateway.readServingTool.bind(gateway)
  gateway.readServingTool=async(...args)=>{try{return await servingRead(...args)}catch(error){readFailures.push({tool:args[0].toolName,message:error instanceof Error?error.message:String(error)});throw error}}
 }

 let capture=()=>{}
 let nhcService:NhcService|undefined,service:ServingService|undefined,offDomain:undefined|(()=>void),closed=false
 const close=async()=>{if(closed)return;closed=true;try{await Promise.allSettled([service?.close(),nhcService?.close()]);capture();offDomain?.();reviewer.close();await gateway.close();await domain.close();await pool.close()}finally{handle.close();rmSync(root,{recursive:true,force:true})}}
 try{
  const identity=new AssetIdentity(db),observations=Array.from({length:count},(_,i)=>({channel:'inband_ssh' as const,address:'192.0.2.'+(164+i),serial:'B06-SERIAL-'+i,hostname:'b06-node-'+i,health:'healthy' as const}))
  identity.recordBatch({batchId:'discovered',observations:observations.map(o=>({...o,sampledAt:Date.now()}))})
  const nodes=identity.admitBatch({batchId:'discovered',previewDigest:identity.previewBatch('discovered').previewDigest,requestKey:'admit'}).items.map(i=>i.objectRef!)
  const aligned=nodes.map(ref=>{const payload=JSON.parse(String(db.readTx(d=>d.prepare("SELECT payload_json FROM discovery_observations WHERE object_ref=? ORDER BY sampled_at DESC,rowid DESC LIMIT 1").get(ref)!.payload_json)));return observations.find(o=>o.serial===payload.serial)!});observations.splice(0,observations.length,...aligned)
  const targetRef=scopeKind==='pod'?identity.manualRegister({requestKey:'register-pod',asset:{kind:'pod',displayName:'B06 local POD'},reason:'明确测试整个服务范围'}).objectRef:nodes[0]!
  if(scopeKind==='pod'){
   const topology=new Topology(db),change={expectedTopologyRevision:1,changes:nodes.map(childRef=>({op:'upsert' as const,category:'membership' as const,type:'physical_parent' as const,parentRef:targetRef,childRef}))}
   topology.commit({...change,previewDigest:topology.preview(change).previewDigest})
  }
  const lifecycle=new Lifecycle(db)
  // V2 direct admission lands nodes in pending_debug while a manual POD starts
  // in pending_review. Align members before the group transition.
  if(scopeKind==='pod')for(const ref of nodes){
   const asset=db.readTx(d=>d.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)!) as {lifecycle_state:string;revision:unknown}
   if(asset.lifecycle_state==='pending_debug')lifecycle.apply({objectRef:ref,targetState:'pending_review',requestKey:randomUUID(),reason:'统一POD成员待复核状态',expectedRevision:Number(asset.revision),expectedGeneration:1})
  }
  for(const ref of [...new Set([targetRef,...nodes])])for(const targetState of ['pending_debug','debugging'] as const){
   const asset=db.readTx(d=>d.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)!)
   if(asset.lifecycle_state===targetState||asset.lifecycle_state==='debugging')continue
   lifecycle.apply({objectRef:ref,targetState,requestKey:randomUUID(),reason:'核对本地服务验收资格',expectedRevision:Number(asset.revision),expectedGeneration:1,...scopeKind==='pod'?{expectedTopologyRevision:2}:{}})
  }
  await new Promise(done=>setTimeout(done,3));identity.recordBatch({batchId:'fresh',observations:observations.map(o=>({...o,sampledAt:Date.now()}))})
  const step:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:count,deviceCount:0,concurrency:count,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:.01},metrics:{Rmax:{unit:'TFLOPS',min:.005}},weight:1,acceptanceEvidenceTtlMs:300000}
  const profiles=new BenchmarkProfiles(db),draft=profiles.manageProfileDraft({profileId:'serving-qualified',name:'B06 qualification originals',spec:{steps:[step]},requestKey:'draft'}),published=profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'publish'})
  const qualifyAgain=async()=>{
  const benchmarkTaskId=new TaskControl(db).createTask('owner-session','实际服务准入前的资格测试','benchmark')
  const benchmark=domain.preview({taskId:benchmarkTaskId,targetRef,...published,bindings:[{stepName:'hpl',targets:nodes.map(objectRef=>({objectRef,deviceRefs:[]}))}]});domain.approve(benchmark)
  const stepId=String(db.readTx(d=>d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=?').get(benchmark.runId)!.step_id)),started=await domain.dispatch(benchmarkTaskId,stepId)
  expect((await domain.effects.reconcile(started.operationId)).state).toBe('completed')
  const quality=await new BenchmarkEvidence(db,pool).collect(benchmarkTaskId,started.operationId)
  expect(quality.ready,JSON.stringify(quality)).toBe(true);expect(quality.required.cells.every(c=>c.historical_observation?.originalSha256?.match(/^[a-f0-9]{64}$/u))).toBe(true)
  expect(domain.verify(benchmarkTaskId)).toEqual({released:true})
  const delivery=new DeliveryService(db,clock.now),preview=delivery.preview({targetRef,scopeKind,taskId:benchmarkTaskId,revision:0,expectedGeneration:1})
  expect(preview.ready).toBe(true)
  const accepted=delivery.accept({targetRef,scopeKind,taskId:benchmarkTaskId,revision:0,expectedGeneration:1,requestKey:'delivery-accept:'+benchmarkTaskId,previewDigest:preview.previewDigest})
  return {benchmarkTaskId,accepted,quality}
  }
  const {benchmarkTaskId,accepted,quality}=await qualifyAgain()
  const control=join(home,'serving-control.json'),log=join(home,'serving-wire.jsonl'),jobs=join(home,'serving-jobs.json')
  let mode:Record<string,unknown>={nodes:Object.fromEntries(nodes.map((ref,i)=>[observations[i]!.address,{objectRef:ref,physicalKey:db.readTx(d=>String(d.prepare('SELECT physical_key FROM ops_assets WHERE object_ref=?').get(ref)!.physical_key))}]))}
  // The MCP peer reads this snapshot concurrently; never publish a truncated JSON file.
 const setMode=(next:Record<string,unknown>)=>{
  mode={...mode,...next,now:clock.now()}
  const staging=control+'.next'
  writeFileSync(staging,JSON.stringify(mode),{mode:0o600})
  renameSync(staging,control)
 }
 setMode({})
  const cfg={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./serving-domain-native.mjs',import.meta.url)),control,log,jobs],env:[]}
  const conn=gateway.save({name:'B06 local serving external protocol',config:cfg,previewDigest:gateway.preview(cfg).digest});await gateway.syncTools(conn)
  const tools=gateway.list().find(c=>c.connectionId===conn.connectionId)!.tools
  for(const name of ['nhc','business_probe','scheduler_probe']){const tool=tools.find(t=>t.toolName===name)!;reviewer.review({...conn,toolName:name,digest:tool.digest},'owner-session')}
  const nhc=nhcService=new NhcService(store,gateway,clock.now),nhcTool=tools.find(t=>t.toolName==='nhc')!;nhc.bindSource({...conn,digest:nhcTool.digest,requestKey:'bind-nhc',expectedGeneration:1})
  domain.effects.registerAdapter(mcpServingActionAdapter(gateway,domain.authority))
  const binding=async(kind:'online'|'offline')=>{const p=await gateway.previewServingAction({...conn,action:'serving.'+kind,toolName:kind==='online'?'clusops_online':'clusops_offline'});return domain.authority.reviewBinding({sessionId:'owner-session',expectedBindingRevision:1,expectedRevision:0,requestKey:'review-'+kind,definition:p.definition})}
  const onlineBinding=await binding('online'),offlineBinding=configuration.compensation?await binding('offline'):undefined
  const source=(name:'business_probe'|'scheduler_probe')=>({selection:{connectionId:conn.connectionId,toolName:name,toolDigest:tools.find(t=>t.toolName===name)!.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const},revision:conn.revision})
  const profile:ServingProfileInput={profileId:'serving-local',name:'Explicit local serving profile',revision:1,onlineBinding,...offlineBinding?{offlineBinding}:{},scheduler:{...source('scheduler_probe'),parser:'cluskit_serving_scheduler_v1'},probe:{...source('business_probe'),parser:'cluskit_serving_probe_v1'},stabilityWindowMs:configuration.stabilityWindowMs??1000,sampleIntervalMs:100,maxSampleAgeMs:10000,compensation:configuration.compensation?'explicit_offline':'none'}
  service=new ServingService(store,nhc,gateway,[profile],clock.now);offDomain=domain.authority.registerServingDomain(service.domain)
  const calls=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x) as {name:string;args:Record<string,unknown>;at:number}):[]
  if(process.env.B06_SERVING_EVIDENCE_ROOT){
   capture=()=>{
    const test=expect.getState().currentTestName??'serving-domain',key=createHash('sha256').update(test).digest('hex').slice(0,12),destination=join(process.env.B06_SERVING_EVIDENCE_ROOT!,key)
    mkdirSync(destination,{recursive:true})
    for(const file of [log,log+'.responses.jsonl',jobs])if(existsSync(file))copyFileSync(file,join(destination,file===log?'requests.jsonl':file===jobs?'jobs.json':'responses.jsonl'))
    const tables=['serving_plans','serving_steps','serving_observations','serving_verifications','serving_nhc_attempts','serving_owner_receipts','action_transport_attempts','action_operation_links','ops_operations','ops_effect_receipts','action_reservation_releases','physical_holds','pod_deliveries','tasks','task_runs','run_assignments','assistant_inputs','work_mandates','action_owner_commands','benchmark_runs','ops_assets','asset_topology_relations']
    const projections=Object.fromEntries(tables.map(table=>[table,db.readTx(d=>d.prepare('SELECT * FROM '+table).all())]))
    const originals:{path:string;sha256:string;bytes:number}[]=[]
    const walk=(path:string)=>{for(const name of readdirSync(path)){const full=join(path,name);if(statSync(full).isDirectory())walk(full);else if(name.endsWith('.log')){const bytes=readFileSync(full),rel=relative(install.tasks,full);mkdirSync(join(destination,'originals',rel,'..'),{recursive:true});writeFileSync(join(destination,'originals',rel),bytes);originals.push({path:rel,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length})}}}
    walk(install.tasks)
    writeFileSync(join(destination,'state.json'),JSON.stringify({test,scopeKind,qualification:{accepted,coverage:quality,originals},readFailures,projections},null,2)+'\n')
   }
  }
  const prepare=()=>service!.prepare({sessionId:'owner-session',scopeKind,targetRef,benchmarkTaskId,deliveryId:accepted.deliveryId,deliveryRevision:accepted.revision,profileId:profile.profileId,expectedBindingRevision:1,expectedGeneration:1,requestKey:'prepare-serving'})
  const status=(id:string)=>service!.status({sessionId:'owner-session',servingPlanId:id})
  const tick=async()=>{setMode({});await service!.tick()}
  const restartService=async()=>{await service!.close();offDomain?.();service=new ServingService(store,nhc,gateway,[profile],clock.now);offDomain=domain.authority.registerServingDomain(service.domain)}
  return {root,home,db,store,pool,domain,gateway,nhc,get service(){return service!},profile,conn,nodes,observations,identity,clock,qualifyAgain,getAssetLifecycle:()=>new Lifecycle(db,clock.now),targetRef,benchmarkTaskId,accepted,prepare,status,tick,advance,setMode,calls,restartService,close}
 }catch(error){await close();throw error}
}
