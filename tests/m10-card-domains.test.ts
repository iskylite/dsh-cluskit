import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import type {Context} from '@deepseek-ai/cordis'
import {expect,it} from 'vitest'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import {actOnCard,cardSnapshot,makeProof} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {BenchmarkProfiles} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions} from '../packages/plugin-cluskit-ops/src/revisions.ts'
import {PodDelivery} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'

const sid='cards-owner',hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const testContext=(db:OpsDatabase,rest:object={})=>({cluskitDb:db,...rest}) as unknown as Context
function directory(){return realpathSync(mkdtempSync(join(tmpdir(),'m10-card-domains-')))}
function bind(db:OpsDatabase){db.writeTx(d=>d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sid))}
function node(db:OpsDatabase,now:number,pod=false){
 db.writeTx(d=>{
  if(pod)d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('pod','pod','POD','physical:pod','debugging',?,?)").run(now,now)
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('n','node','node','physical:n','debugging',?,?)").run(now,now)
  d.prepare("INSERT INTO discovery_identity_aliases VALUES('alias','n','serial','SERIAL-N',0,?)").run(now)
  d.prepare("INSERT INTO discovery_observations VALUES('discovery','n','inband_ssh',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'192.0.2.17',serial:'SERIAL-N'}))
  if(pod){
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('n2','node','node 2','physical:n2','debugging',?,?)").run(now,now)
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('member','membership','physical_parent','pod','n',?),('member2','membership','physical_parent','pod','n2',?)").run(now,now)
  }
 })
}
it('review syncs a real local MCP catalog, requires applicable risk scopes, and expires old definitions after resync',async()=>{
 const home=directory(),storage=openStore(home,()=>{}),gateway=new Gateway(storage.db,home),db=storage.db,reviewer=installFixtureReadReviewer(db,gateway)
 try{
  gateway.bindAssistant(sid)
  const state=join(home,'peer-state.json'),wire=join(home,'peer-wire.txt')
  writeFileSync(state,'{}',{mode:0o600})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs',import.meta.url)),state,wire],env:[]}
  const saved=gateway.save({name:'Local read-only test',config,previewDigest:gateway.preview(config).digest})
  const ctx=testContext(db,{opsMcp:gateway}),action='cluskit.mcp.tool_review'
  const empty=await makeProof(ctx,sid,action,{connectionId:saved.connectionId},hash)
  const initial=await cardSnapshot(ctx,sid,empty,1,hash)
  expect(initial).toMatchObject({state:'open',facts:{tools:[]}})
  expect(existsSync(wire)).toBe(false)
  await expect(actOnCard(ctx,sid,empty,'rehandshake',undefined,initial,'sync-card',1)).resolves.toBe('refreshed')
  expect((await cardSnapshot(ctx,sid,empty,1,hash)).state).toBe('expired')
  const unreviewed=await makeProof(ctx,sid,action,{connectionId:saved.connectionId},hash),initialTools=await cardSnapshot(ctx,sid,unreviewed,1,hash)
  const tools=initialTools.facts.tools as unknown as Array<{name:string;digest:string;allowed:boolean;risk:string}>
  expect(tools.every(tool=>!tool.allowed)).toBe(true) // Hints and legacy grants are not semantic review.
  for(const toolName of ['mutating_sample','read_unproven','bench_run','broken_schema']){
   const tool=tools.find(t=>t.name===toolName)!
   await expect(actOnCard(ctx,sid,unreviewed,'save_authorized_tools',{toolName,digest:tool.digest,authorized:true},initialTools,'deny-'+toolName,1)).rejects.toThrow('card_scope_denied')
  }
  const tool=tools.find(t=>t.name==='read_sample')!
  reviewer.review({...saved,toolName:tool.name,digest:tool.digest},sid)
  const proof=await makeProof(ctx,sid,action,{connectionId:saved.connectionId},hash),card=await cardSnapshot(ctx,sid,proof,1,hash)
  expect((card.facts.tools as typeof tools).find(t=>t.name===tool.name)?.allowed).toBe(true)
  await expect(actOnCard(ctx,sid,proof,'save_authorized_tools',{toolName:tool.name,digest:tool.digest,authorized:true},card,'grant',1)).resolves.toBe('applied')
  expect(gateway.tools(sid).some(t=>t.toolName==='read_sample'&&t.digest===tool.digest)).toBe(true);expect(gateway.tools('ordinary')).toEqual([])
  expect((await cardSnapshot(ctx,sid,proof,1,hash)).state).toBe('open')
  writeFileSync(state,JSON.stringify({inputDrift:true}))
  await gateway.syncTools(saved)
  expect((await cardSnapshot(ctx,sid,proof,1,hash)).state).toBe('expired')
  expect(gateway.tools(sid).some(t=>t.toolName==='read_sample'&&t.digest===tool.digest)).toBe(false)
  expect(gateway.tools('ordinary')).toEqual([])
  expect(readFileSync(wire,'utf8')).not.toContain('tools/call')
 }finally{reviewer.close();await gateway.close();storage.close();rmSync(home,{recursive:true,force:true})}
},15000)

it('publication compares actual workspace bytes before the native write and renders rejections/expiry without pretending success',async()=>{
 const home=directory(),db=new OpsDatabase(join(home,'ops.db'),true),base=join(home,'workspace')
 mkdirSync(base,{mode:0o700});mkdirSync(join(base,'outputs'),{mode:0o700})
 try{
  bind(db)
  const taskId=new TaskControl(db).createTask(sid,'Publish own artifact'),io=new WorkspaceIO(db,base)
  const ctx=testContext(db,{rsiEval:{workspace:io,workspaceForPublication:async()=>io}}),action='cluskit.workspace.publish'
  const create=async(path:string,value:string)=>{
   const common={sessionId:sid,taskId,expectedRevision:1}
   const artifact=io.stageArtifact({...common,filename:'report.md',text:value,requestKey:'stage-'+path})
   const v=await io.previewPublication({...common,artifactId:artifact.artifactId,targetRelPath:'outputs/'+path,requestKey:'preview-'+path})
   return {v,p:await makeProof(ctx,sid,action,{publicationId:v.publicationId},hash)}
  }
  const {v,p}=await create('report.md','Verified local output\n'),snapshot=await cardSnapshot(ctx,sid,p,1,hash)
  const output=join(base,'outputs','report.md')
  expect(snapshot).toMatchObject({state:'open',actions:['confirm_publish','reject'],subject:{taskId,publicationId:v.publicationId}})
  expect(existsSync(output)).toBe(false)
  await expect(actOnCard(ctx,sid,p,'confirm_publish',undefined,snapshot,'publish-first',1)).resolves.toBe('applied')
  expect(readFileSync(output,'utf8')).toBe('Verified local output\n')
  expect((await cardSnapshot(ctx,sid,p,1,hash)).state).toBe('settled')
  const stale=await create('stale.md','Never overwrite the user\n')
  writeFileSync(join(base,'outputs','stale.md'),'Externally created after approval')
  const old=await cardSnapshot(ctx,sid,stale.p,1,hash)
  await expect(actOnCard(ctx,sid,stale.p,'confirm_publish',undefined,old,'stale-write',1)).rejects.toThrow('target_changed')
  expect(readFileSync(join(base,'outputs','stale.md'),'utf8')).toBe('Externally created after approval')
  await expect(actOnCard(ctx,sid,stale.p,'reject',undefined,old,'safe-reject',1)).resolves.toBe('rejected')
  expect((await cardSnapshot(ctx,sid,stale.p,1,hash)).state).toBe('settled')
 }finally{db.close();rmSync(home,{recursive:true,force:true})}
})

it('benchmark protocol 2 rechecks the profile/default epoch and preserves exact bindings before granting any work',async()=>{
 const db=new OpsDatabase(':memory:',true),now=Date.now(),clock=()=>now
 try{
  bind(db);node(db,now)
  const taskId=new TaskControl(db).createTask(sid,'CPU benchmark','benchmark')
  const parsers=new Set(['stream.v1'])
  const profiles=new BenchmarkProfiles(db,parsers,clock)
  const revisions=new BenchmarkRevisions(db,()=>({providerId:'local-only',revision:1,available:true,maxNodes:2,maxDevices:1,maxConcurrentOperations:2,maxParallelism:2}),{parsers,now:clock})
  for(const [profileId,iterations] of [['fast',1],['second',2]] as const){
   const candidate=profiles.manageProfileDraft({profileId,name:profileId,requestKey:'draft-'+profileId,spec:{steps:[
    {id:'stream',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'stream.v1',scopeKind:'node',nodeCount:1,deviceCount:0,
     concurrency:1,metrics:{bw:{unit:'GB/s',min:20}},weight:1,args:{benchmark:'stream',iterations},acceptanceEvidenceTtlMs:60000}
   ]}})
   profiles.publishProfile({draftId:candidate.draftId,expectedRevision:candidate.revision,requestKey:'publish-'+profileId})
  }
  const currentDefault=profiles.setDefault({profileId:'fast',version:1,expectedEpoch:1,requestKey:'initial-default'})
  const ctx=testContext(db,{cluskitOps:{profiles,revisions,previewAdmission:revisions.previewAdmission.bind(revisions),admit:revisions.admit.bind(revisions)}})
  const action='cluskit.benchmark.preview',request={admission:{taskId,targetRef:'n',bindings:[{stepName:'stream',targets:[{objectRef:'n',deviceRefs:[]}]}]}}
  const initial=await makeProof(ctx,sid,action,request,hash),old=await cardSnapshot(ctx,sid,initial,1,hash)
  expect(old).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise'],facts:{protocol:2,domainReady:false,profile:'fast'}})
  expect(old.facts.steps).toMatchObject([{name:'stream',auditTargets:['n'],args:JSON.stringify({benchmark:'stream',iterations:1})}])
  expect(initial.action==='cluskit.benchmark.preview'&&initial.input).toEqual(request)
  await expect(actOnCard(ctx,sid,initial,'lock_and_start',undefined,old,'old-verb',1)).rejects.toThrow('card_action_not_offered')
  profiles.setDefault({profileId:'second',version:1,expectedEpoch:currentDefault.epoch,requestKey:'move-default'})
  expect((await cardSnapshot(ctx,sid,initial,1,hash)).state).toBe('expired')
  await expect(actOnCard(ctx,sid,initial,'authorize_benchmark_work',undefined,await cardSnapshot(ctx,sid,initial,1,hash),'stale-admit',1)).rejects.toThrow('card_action_not_offered')
  expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toEqual([])
  const current=await makeProof(ctx,sid,action,request,hash),v=await cardSnapshot(ctx,sid,current,1,hash)
  expect(v).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise'],facts:{protocol:2,domainReady:false,profile:'second'}})
  expect(v.facts.steps).toMatchObject([{name:'stream',auditTargets:['n'],args:JSON.stringify({benchmark:'stream',iterations:2})}])
  expect(current.action==='cluskit.benchmark.preview'&&current.input).toEqual(request)
  expect(current.action==='cluskit.benchmark.preview'&&current.digest).not.toBe(initial.action==='cluskit.benchmark.preview'&&initial.digest)
  // This read-only fixture cannot adopt/approve work. The separate real DSH
  // public owner/card suite proves the full typed-command and two-phase path.
  for(const table of ['benchmark_runs','action_owner_commands','work_mandates','action_mandates','ops_operations','physical_holds'])expect(db.readTx(d=>d.prepare('SELECT * FROM '+table).all())).toEqual([])
 }finally{db.close()}
})

it('POD card signs the ledger but never offers activation without actual service admission; changed coverage is still rechecked',async()=>{
 const db=new OpsDatabase(':memory:',true),now=Date.now()
 try{
  bind(db);node(db,now-20,true)
  const taskId=new TaskControl(db).createTask(sid,'POD delivery','benchmark'),args='a'.repeat(64)
  const raw=Buffer.from('verified test report bytes'),sha=createHash('sha256').update(raw).digest('hex')
  const scope={scopeKind:'group',benchmark:'hpl',parserVersion:'native.v1',memberRefs:['n','n2'],memberKeys:['physical:n','physical:n2'],argumentDigest:args,sampleScale:2,deviceIds:[]}
  const rule={...scope,acceptanceEvidenceTtlMs:60000,metrics:{rmax:{unit:'TFLOPS',min:1}}}
  db.writeTx(d=>{
   d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run',?,'pod','hpl',1,?,?)").run(taskId,now,now)
   d.prepare("INSERT INTO benchmark_run_bindings VALUES('run',1,NULL,'run-proof','{}',?)").run(now)
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
    VALUES('op','benchmark_run',?,'step',1,'bench','rkey',?,'remote','completed',?,?)`).run(taskId,args,now-2,now)
   d.exec("INSERT INTO ops_operation_bindings VALUES('op','catalog','admission','{}'); INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id) VALUES('step','run','HPL','{}','native.v1','completed','op')")
   d.prepare("INSERT INTO benchmark_plan_cells VALUES('cell','run','step','HPL','group','pod',1,?,1)").run(JSON.stringify(rule))
   d.prepare("INSERT INTO benchmark_coverage_baselines VALUES(?,'HPL','pod',?,?)").run(taskId,JSON.stringify(rule),now)
   d.prepare("INSERT INTO benchmark_results VALUES('result','step','op','pod',?,'cluskit://tasks/remote/log','native.v1','current',?)").run(JSON.stringify({rmax:{value:1.1,unit:'TFLOPS'}}),now-1)
   d.prepare(`INSERT INTO benchmark_result_sources(result_id,provider_id,request_key,provider_revision,remote_job_id,native_result_id,remote_fingerprint,
    original_sha256,original_bytes,rule_binding_json,observed_at) VALUES('result','bench','rkey','catalog','remote','point','native-unique',?,?,?,?)`)
    .run(sha,raw,JSON.stringify({...scope,actualConfig:{},measured:true}),now-1)
  })
  let nhcCalls=0
  const pod=new PodDelivery(db,{async run(){nhcCalls++;throw Error('NHC must not contact the node when evidence changed')}},()=>now)
  const ctx=testContext(db,{cluskitOps:{pod,coverage:()=>db.readTx(d=>coverageReport(d,{taskId,targetRef:'pod',now}))}})
  const action='cluskit.pod.delivery_gate',request={taskId,podRef:'pod'}
  const signing=await makeProof(ctx,sid,action,request,hash),sign=await cardSnapshot(ctx,sid,signing,1,hash)
  expect(sign).toMatchObject({actions:['accept_only'],facts:{stage:'debugging',required:{passed:1,total:1},planned:{passed:1,total:1}}})
  await expect(actOnCard(ctx,sid,signing,'activate_in_service',undefined,sign,'out-of-order',1)).rejects.toThrow('card_action_not_offered')
  await expect(actOnCard(ctx,sid,signing,'accept_only',undefined,sign,'accept-only',1)).resolves.toBe('applied')
  expect(nhcCalls).toBe(0)
  expect((await cardSnapshot(ctx,sid,signing,1,hash)).state).toBe('expired')
  const activation=await makeProof(ctx,sid,action,request,hash),activate=await cardSnapshot(ctx,sid,activation,1,hash)
  expect(activate).toMatchObject({actions:[],facts:{stage:'accepted',assetState:'pending_delivery',serviceAdmission:'实际服务状态：未知',receiptNote:'已完成资产交付验收；实际服务状态：未知。'}})
  await expect(actOnCard(ctx,sid,activation,'activate_in_service',undefined,activate,'unconnected-service',1)).rejects.toThrow('card_action_not_offered')
  db.writeTx(d=>d.prepare("UPDATE asset_topology_relations SET revision=2,updated_at=? WHERE relation_id='member'").run(now))
  expect(await pod.activate({podRef:'pod',taskId,revision:1,requestKey:'now-stale',expectedGeneration:1})).toMatchObject({stage:'review_required'})
  expect(db.readTx(d=>d.prepare("SELECT stage FROM pod_deliveries WHERE task_id=?").get(taskId)?.stage)).toBe('review_required')
  expect(db.readTx(d=>d.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref='pod'").get()?.lifecycle_state)).not.toBe('in_service')
  expect(nhcCalls).toBe(0)
 }finally{db.close()}
})
