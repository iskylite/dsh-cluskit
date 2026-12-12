import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { AssetIdentity, Lifecycle, Topology } from '../packages/plugin-cluster-ledger/src/index.ts'
import { DiscoveryService } from '../packages/plugin-cluster-ledger/src/discovery.ts'
import { CluskitPool } from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import { BenchmarkProfiles, type ProfileStep } from '../packages/plugin-cluskit-ops/src/profiles.ts'
import { BenchmarkRevisions } from '../packages/plugin-cluskit-ops/src/revisions.ts'
import { Gateway } from '../packages/plugin-ops-mcp/src/gateway.ts'
import { openStore, TaskControl } from '../packages/plugin-ops-store/src/index.ts'
import {benchmarkDomainOwner} from './fixtures/benchmark-domain-owner.ts'

const project=(path:string)=>fileURLToPath(new URL(path,import.meta.url))
const entry=project('../packages/bundle-cluskit/control-plane.mjs')

it('runs the real daemon CLI through symlinked install paths; importing the same module never starts a service',()=>{
 const home=mkdtempSync(join(tmpdir(),'dsh-daemon-alias-'))
 try{
  const alias=join(home,'daemon-alias.mjs');symlinkSync(entry,alias)
  const opts={cwd:home,env:{HOME:home,DSH_HOME:home,PATH:process.env.PATH},encoding:'utf8' as const,timeout:15_000}
  const help=spawnSync(process.execPath,[alias,'--help'],opts)
  expect(help.status).toBe(0);expect(help.stdout).toContain('Usage: node control-plane.mjs --home')
  const missing=spawnSync(process.execPath,[alias,'--home',home],opts)
  expect(missing.status).toBe(1);expect(missing.stderr).toContain('missing_control_plane_config')
  const library=spawnSync(process.execPath,['--input-type=module','--eval',"const {serve}=await import('./daemon-alias.mjs');console.log(typeof serve)"],opts)
  expect(library.status).toBe(0);expect(library.stdout.trim()).toBe('function')
  expect(existsSync(join(home,'cluskit','ops.db'))).toBe(false)
 }finally{rmSync(home,{recursive:true,force:true})}
})
function installation(home:string) {
 const root=join(home,'install'), tasks=join(home,'tasks'), logs=join(home,'logs'), config=join(home,'cluskit.yml')
 const bench=join(root,'bin','clusbench'), conf=join(root,'bin','clusconf'), scanLog=join(home,'scan.jsonl')
 for(const dir of [join(root,'bin'),tasks,logs])mkdirSync(dir,{recursive:true,mode:0o700})
 writeFileSync(config,'{}',{mode:0o600})
 const discoveryControl=join(home,'discovery.json')
 writeFileSync(discoveryControl,'{}',{mode:0o600})
 const scanEnv={DSH_G3_LOG:scanLog,DSH_G3_CONTROL:discoveryControl,DSH_G3_PROVIDER:join(home,'scan-state.json')}
 // Synthetic stdin/stdout peers only. Absolute Node path, no network, no site installation or inherited credentials.
 const launcher=(script:string,vars:Record<string,string>={})=>'#!'+process.execPath+'\nObject.assign(process.env,'+
   JSON.stringify(vars)+');\n'+readFileSync(script,'utf8').replace(/^#![^\n]*\n/u,'')
 writeFileSync(bench,launcher(project('../scripts/m12-linux-bench-peer.mjs')),{mode:0o700})
 writeFileSync(conf,launcher(project('./fixtures/g3-discovery-stdio.mjs'),scanEnv),{mode:0o700})
 const stdio={command:bench,env:{CLUS_ROOT:root,CLUS_TASK_DIR:tasks,CLUSKIT_LOG_DIR:logs,CLUS_CONFIG_FILE:config}}
 const limits={revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}
 writeFileSync(join(home,'cluskit-control-plane.json'),JSON.stringify({version:1,benchmark:{cluskit_stdio:stdio,limits}}),{mode:0o600})
 return {tasks,conf,scanLog,stdio,limits}
}

async function seed(home:string,p:ReturnType<typeof installation>){
 const handle=openStore(home,()=>{}),db=handle.db,assets=new AssetIdentity(db)
 const pool=new CluskitPool({type:'stdio',...p.stdio})
 expect((await pool.start()).canDispatch).toBe(true)
 const domain=await benchmarkDomainOwner(db,home,pool,()=>({...p.limits,providerId:pool.providerId,available:true}))
 const gateway=new Gateway({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),actionAuthority:domain.authority},home)
 domain.effects.registerAdapter(gateway.createActionAdapter(domain.authority))
 // Yesterday's schedule presents exactly one already-due occurrence; the real daemon decides whether to dispatch it.
 const now=new Date(),savedAt=now.getTime()-86_400_000
 const discovery=new DiscoveryService(db,gateway,assets,()=>savedAt)
 try {
  const preview=gateway.preview({transport:'stdio',command:p.conf,args:['mcp'],env:[]})
  const c=gateway.save({name:'隔离定时发现',config:preview.config,previewDigest:preview.digest})
  const tools=(await gateway.syncTools(c)).tools!,digest=(name:string)=>tools.find(t=>t.toolName===name)!.digest
  for(const name of ['discover','task_status','task_stream'])gateway.reviewToolSemantics({...c,sessionId:'owner-session',toolName:name,digest:digest(name),effect:'read',action:'domain.discovery_'+name,expectedRevision:0,expectedBindingRevision:1,requestKey:'discovery-semantic:'+name})
  const plan=discovery.savePlan({name:'合成台账',sourceKind:'mcp_source',connectionId:c.connectionId,
   scope:{targets:['synthetic']},cronExpr:now.getUTCMinutes()+' '+now.getUTCHours()+' * * *',timezone:'UTC',misfirePolicy:'catch_up_once',
   review:{revision:c.revision,discoverDigest:digest('discover'),statusDigest:digest('task_status'),streamDigest:digest('task_stream')}})
  expect(plan.nextScheduledAt).toBeLessThanOrEqual(now.getTime())
  const id='seed-benchmark-node'
  assets.recordBatch({batchId:id,observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.71',hostname:'test-node',serial:'DAEMON-0071',health:'healthy'}]})
  const node=assets.admitBatch({batchId:id,previewDigest:assets.previewBatch(id).previewDigest,requestKey:'admit-node',reason:'隔离夹具的来源已核对'}).items[0]!.objectRef!
  const pod=assets.manualRegister({requestKey:'make-pod',reason:'隔离夹具',asset:{kind:'pod',displayName:'隔离 POD'}}).objectRef
  const topology=new Topology(db), lifecycle=new Lifecycle(db)
  const change={expectedTopologyRevision:1,changes:[{op:'upsert' as const,category:'membership' as const,type:'physical_parent' as const,parentRef:pod,childRef:node}]}
  topology.commit({...change,previewDigest:topology.preview(change).previewDigest})
  for(const targetState of ['pending_debug','debugging'] as const){
   const rev=db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(pod)!.revision)
   lifecycle.apply({objectRef:pod,targetState,reason:'已核对隔离台账',requestKey:'state:'+targetState,expectedRevision:Number(rev),expectedTopologyRevision:2,expectedGeneration:1})
  }
  const profiles=new BenchmarkProfiles(db)
  const step:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',
   nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},
   metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}
  const draft=profiles.manageProfileDraft({profileId:'background-hpl',name:'后台基准',spec:{steps:[step]},requestKey:'draft'})
  const published=profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'publish'})
  const taskId=new TaskControl(db).createTask('owner-session','后台收集结果','benchmark')
  const input={taskId,targetRef:pod,...published,bindings:[{stepName:'hpl',targets:[{objectRef:node,deviceRefs:[]}]}]}
  // Fresh identity evidence after the public lifecycle transition, followed by
  // an actual typed owner command and both destructive confirmations.
  await delay(2)
  assets.recordBatch({batchId:'post-lifecycle-observation',observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.71',hostname:'test-node',serial:'DAEMON-0071',health:'healthy'}]})
  const domainPreview=domain.preview(input),approved=domain.approve(domainPreview)
  expect(approved.decision).toBe('approve')
  const stepRow=db.readTx(d=>d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=?').get(domainPreview.runId))!
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
  return {plan:plan.planId,taskId,step:String(stepRow.step_id),node}
 }finally{try{await Promise.all([discovery.close(),domain.close(),pool.close(),gateway.close()])}finally{handle.close()}}
}

function launch(home:string){
 const child=spawn(process.execPath,[entry,'--home',home],{env:{HOME:home,PATH:process.env.PATH},stdio:['ignore','pipe','pipe']})
 let output=''
 child.stdout.on('data',b=>{output+=String(b)});child.stderr.on('data',b=>{output+=String(b)})
 const ended=new Promise<void>((resolve,reject)=>{child.once('close',()=>resolve());child.once('error',reject)})
 async function until(label:string,ready:()=>boolean,ms=15_000){
  const end=Date.now()+ms
  while(Date.now()<end){
   if(child.exitCode!==null||child.signalCode!==null)throw Error('daemon stopped before '+label+': '+output)
   if(ready())return
   await delay(50)
  }
  throw Error('timeout: '+label+'\n'+output)
 }
 return {until,async stop(signal:NodeJS.Signals){
  if(child.exitCode===null&&child.signalCode===null)child.kill(signal)
  await ended
 }}
}
type Wire={name:string;args:Record<string,unknown>}
function calls(path:string):Wire[]{return existsSync(path)?readFileSync(path,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s) as Wire):[]}

it('headless process runs scheduled discovery and dispatch; after an ungraceful restart collects evidence using only the original key',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-daemon-accept-')))
 let db:DatabaseSync|undefined,daemon:ReturnType<typeof launch>|undefined
 try{
  // The native stdio provider identity includes the operator HOME. Both processes model the same local account.
  vi.stubEnv('HOME',home)
  const p=installation(home), q=await seed(home,p), benchLog=join(p.tasks,'calls.jsonl')
  expect(calls(benchLog)).toEqual([]);expect(calls(p.scanLog)).toEqual([])
  // From here on the test only observes the durable ledger or toggles the fixture's remote completion marker.
  db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true})
  db.exec('PRAGMA busy_timeout=5000')
  const ledger=db
  daemon=launch(home)
  await daemon.until('daemon owns discovery and benchmark',()=>ledger.prepare('SELECT status FROM discovery_occurrences WHERE plan_id=?').get(q.plan)?.status==='completed'&&
   !!ledger.prepare("SELECT 1 FROM ops_operations WHERE effect_state='dispatched'").get())
  const op=ledger.prepare('SELECT operation_id,request_key,provider_id FROM ops_operations WHERE step_id=?').get(q.step)!
  expect(calls(p.scanLog).filter(x=>x.name==='discover')).toHaveLength(1)
  expect(ledger.prepare('SELECT observation_count FROM discovery_occurrences WHERE plan_id=?').get(q.plan)!.observation_count).toBeGreaterThan(0)
  expect(calls(benchLog).filter(x=>x.name==='bench_run').map(x=>x.args.idempotency_key)).toEqual([op.request_key])
  const held=()=>ledger.prepare('SELECT COUNT(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n
  expect(held()).toBe(1)
  await daemon.stop('SIGKILL');daemon=undefined
  expect(held()).toBe(1)
  const before=calls(benchLog).length
  writeFileSync(join(p.tasks,'finish-after-browser-close'),'done',{mode:0o600})
  daemon=launch(home)
  await daemon.until('outbox settled; runner collected original evidence',()=>ledger.prepare(
   "SELECT outcome FROM benchmark_progress_queue WHERE step_id=? AND work_kind='evidence'").get(q.step)?.outcome==='evidence_recorded')
  expect(ledger.prepare('SELECT effect_state,provider_id,request_key FROM ops_operations WHERE step_id=?').all(q.step)).toEqual([{
   effect_state:'completed',provider_id:op.provider_id,request_key:op.request_key}])
  expect(ledger.prepare('SELECT remote_exit_verified FROM ops_effect_receipts WHERE operation_id=? AND remote_exit_verified=1').all(op.operation_id!)).toHaveLength(1)
  expect(ledger.prepare('SELECT closed_at FROM ops_waits WHERE operation_id=?').get(op.operation_id!)!.closed_at).toBeTypeOf('number')
  expect(ledger.prepare('SELECT settled_at FROM ops_outbox WHERE id=?').get('action-lookup:'+op.operation_id)!.settled_at).toBeTypeOf('number')
  expect(held()).toBe(1) // Exit and actual metrics do not impersonate owner release.
  const result=ledger.prepare('SELECT object_ref,evidence_uri,parser_version FROM benchmark_results WHERE step_id=? AND operation_id=?').all(q.step,op.operation_id!)
  expect(result).toHaveLength(1);expect(result[0]).toMatchObject({object_ref:q.node,parser_version:'cluskit-hpl-v1',evidence_uri:expect.any(String)})
  const wire=calls(benchLog)
  expect(wire.filter(x=>x.name==='bench_run')).toHaveLength(1)
  const lookups=wire.slice(before).filter(x=>x.name==='task_status')
  expect(lookups.length).toBeGreaterThan(0)
  for(const l of lookups){expect(l.args).toMatchObject({tool:'bench_run',idempotency_key:op.request_key});expect(l.args).not.toHaveProperty('task_id')}
  expect(calls(p.scanLog).filter(x=>x.name==='discover')).toHaveLength(1)
  await daemon.stop('SIGTERM');daemon=undefined
  const ownerHandle=openStore(home,()=>{}),ownerPool=new CluskitPool({type:'stdio',...p.stdio})
  try{
   await ownerPool.start()
   const owner=await benchmarkDomainOwner(ownerHandle.db,home,ownerPool,()=>({...p.limits,providerId:ownerPool.providerId,available:true}))
   try{expect(owner.verify(q.taskId)).toEqual({released:true})}finally{await owner.close()}
  }finally{await ownerPool.close();ownerHandle.close()}
  expect(held()).toBe(0)
  expect(calls(benchLog).filter(x=>x.name==='bench_run')).toHaveLength(1)
 }finally{try{await daemon?.stop('SIGKILL')}finally{db?.close();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}}
},60_000)
