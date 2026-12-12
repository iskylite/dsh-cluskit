import {afterEach,expect,it} from 'vitest'
import type {Context} from '@deepseek-ai/cordis'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openStore} from '../packages/plugin-ops-store/src/index.ts'
import {AssetIdentity,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {benchmarkDomainOwner} from './fixtures/benchmark-domain-owner.ts'
import {provision} from './fixtures/benchmark-witness.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions} from '../packages/plugin-cluskit-ops/src/revisions.ts'
import {plannedBenchmarkProviderId} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {acceptBenchmarkDraftIn,loadBenchmarkDraft,saveBenchmarkDraft} from '../packages/plugin-ops-ui/src/benchmark-draft.ts'
import {makeProof,cardSnapshot,actOnCard} from '../packages/plugin-ops-ui/src/cards-domains.ts'

const dbs:OpsDatabase[]=[],cleanup:(()=>Promise<void>)[]=[],hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();for(const db of dbs.splice(0))db.close()})
const route={selection:{connectionId:'approved-peer',toolName:'bench_run',toolDigest:'c'.repeat(64),argsTemplate:{job:{$cluskit:'requestKey'},targets:{$cluskit:'targets'}},
 resultMapping:'cluskit2' as const,statusTool:{toolName:'task_status',toolDigest:'d'.repeat(64),argsTemplate:{job:{$cluskit:'requestKey'}}}},revision:2}
function setup(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db)
 db.writeTx(d=>{
  d.exec("INSERT INTO mcp_session_authority VALUES(1,'owner')")
  for(const [ref,kind,title] of [['pod','pod','My POD'],['n1','node','node'],['n2','node','node'],['a','accelerator','A'],['b','accelerator','B']]){
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'pending_debug',1,1)").run(ref!,kind!,title!,'physical:'+ref)
  }
  for(const [a,b,kind,meta] of [['pod','n1','physical_parent','{}'],['pod','n2','physical_parent','{}'],
   ['n1','a','physical_component','{"deviceIndex":1,"deviceIdentity":"serial-a"}'],['n2','b','physical_component','{"deviceIndex":1,"deviceIdentity":"serial-b"}']])
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,updated_at) VALUES(?,'membership',?,?,?,?,1)").run(a+'-'+b,kind!,a!,b!,meta!)
 })
 const profiles=new BenchmarkProfiles(db),revisions=new BenchmarkRevisions(db,()=>({available:true,revision:1,providerId:plannedBenchmarkProviderId(route.selection,2),maxNodes:2,maxDevices:2,maxConcurrentOperations:2,maxParallelism:2}))
 const step:ProfileStep={id:'check',scopeKind:'group',nodeCount:2,deviceCount:2,dependsOn:[],mandatory:true,verification:'manual_verifiable',concurrency:1,
  args:{benchmark:'hpl',mode:'mp'},metrics:{score:{unit:'points',min:1}},parserVersion:'manual',weight:1,acceptanceEvidenceTtlMs:30000}
 const draft=profiles.manageProfileDraft({name:'Owner checked profile',profileId:'published',spec:{steps:[step]},requestKey:'draft'})
 profiles.publishProfile({draftId:draft.draftId,expectedRevision:1,requestKey:'publish'})
 const ops={profiles,revisions,previewAdmission:revisions.previewAdmission.bind(revisions),admit:revisions.admit.bind(revisions)}
 const ctx={cluskitDb:db,cluskitOps:ops} as unknown as Context
 const choice={targetRef:'My POD',profileId:'published',version:1}
 const resolved=()=>db.readTx(d=>revisions.resolveProposal(d,choice))
 const save=(id='draft-1')=>saveBenchmarkDraft(ctx,{id,call:'call-1',session:'owner',generation:1,title:'checked proposal',selection:choice,expected:resolved()})
 return {db,ctx,profiles,revisions,choice,save,resolved,step}
}
it('will not draft on ambiguous, missing or partial owner mentions, even when the Router proposes a benchmark',()=>{
 const {db,revisions,profiles,step}=setup()
 const accept=(quote:string)=>db.writeTx(d=>acceptBenchmarkDraftIn(revisions,d,{sessionId:'owner',inputId:'quoted-input',quote}))
 for(const quote of ['node Owner checked profile','My POD10 Owner checked profile','Other-My POD Owner checked profile','My POD Owner checked profile2','My POD','Owner checked profile']){
  expect(accept(quote)).toBeUndefined()
 }
 const second=profiles.manageProfileDraft({name:'Owner checked profile',profileId:'other',spec:{steps:[step]},requestKey:'other-draft'})
 profiles.publishProfile({draftId:second.draftId,expectedRevision:second.revision,requestKey:'other-publish'})
 expect(accept('My POD Owner checked profile')).toBeUndefined()
 for(const table of ['tasks','benchmark_plan_previews','benchmark_runs','ops_operations','physical_holds'])
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
})
it('resolves only a published pin/default and an exact unique ledger target; aligns DCU indices across nodes',()=>{
 const {db,choice,profiles,revisions,resolved}=setup()
 expect(resolved()).toEqual({targetRef:'pod',profileId:'published',version:1,bindings:[{stepName:'check',targets:[{objectRef:'n1',deviceRefs:['a']},{objectRef:'n2',deviceRefs:['b']}]}]})
 const resolve=(q:Parameters<typeof revisions.resolveProposal>[1],r?:Parameters<typeof revisions.resolveProposal>[2])=>db.readTx(d=>revisions.resolveProposal(d,q,r))
 expect(()=>resolve({...choice,targetRef:'node'})).toThrow('ambiguous_benchmark_target')
 expect(()=>resolve({...choice,version:2})).toThrow('benchmark_profile_not_found')
 expect(()=>resolve({targetRef:'pod'})).toThrow('published_benchmark_profile_required')
 profiles.setDefault({profileId:choice.profileId,version:1,expectedEpoch:1,requestKey:'default'})
 expect(resolve({targetRef:'pod'})).toEqual(resolved())
 expect(resolve(choice,route)).toEqual(resolved())
 expect(()=>resolve(choice,{...route,revision:3})).toThrow('benchmark_plan_provider_mismatch')
 db.writeTx(d=>d.prepare("UPDATE asset_topology_relations SET metadata_json=? WHERE child_ref='b'").run('{"deviceIndex":2,"deviceIdentity":"serial-b"}'))
 expect(()=>resolve(choice)).toThrow('benchmark_device_mask_not_representable')
})
it('makes a replay-safe durable card; refuses admission before card action and rejects changed scope before admission',async()=>{
 const {db,ctx,save,revisions}=setup()
 const result=save()
 expect(()=>save('another')).toThrow()
 expect(db.readTx(d=>d.prepare('SELECT id FROM tasks').all())).toHaveLength(1)
 const read=()=>db.readTx(d=>loadBenchmarkDraft(d,'owner',1,'draft-1'))
 expect(()=>db.readTx(d=>loadBenchmarkDraft(d,'other',1,'draft-1'))).toThrow()
 expect(()=>revisions.admit({...read().input,snapshotDigest:result.snapshotDigest,requestKey:'forged'})).toThrow('benchmark_preview_card_required')
 expect(()=>db.writeTx(d=>d.prepare("UPDATE benchmark_plan_previews SET snapshot_digest=?").run('a'.repeat(64)))).toThrow('immutable benchmark preview')
 expect(()=>db.writeTx(d=>d.exec('DELETE FROM benchmark_plan_previews'))).toThrow('immutable benchmark preview')
 const p=await makeProof(ctx,'owner','cluskit.benchmark.preview',{draftId:'draft-1'},hash)
 const s=await cardSnapshot(ctx,'owner',p,1,hash)
 expect(s).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise'],facts:{protocol:2,domainReady:false,scopeNodes:2,profile:'published',version:1,
  steps:[{supported:false,mandatory:true,auditTargets:['n1','a','n2','b']}]}})
 await expect(actOnCard(ctx,'owner',p,'lock_and_start',{},s,'legacy-card',1)).rejects.toThrow('card_action_not_offered')
 const legacy={action:'cluskit.benchmark.preview' as const,input:{draftId:'draft-1'},digest:result.snapshotDigest}
 expect(await cardSnapshot(ctx,'owner',legacy,1,hash)).toMatchObject({state:'expired',actions:[]})
 await expect(actOnCard(ctx,'owner',legacy,'authorize_benchmark_work',{},s,'old-proof-new-verb',1)).rejects.toThrow('benchmark_action_reauthorization_required')
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(0)
 db.writeTx(d=>d.exec('UPDATE runtime_state SET topology_revision=topology_revision+1'))
 const expired=await cardSnapshot(ctx,'owner',p,1,hash)
 expect(expired).toMatchObject({state:'expired',actions:[]})
 await expect(actOnCard(ctx,'owner',p,'authorize_benchmark_work',{},expired,'old-card',1)).rejects.toThrow('card_action_not_offered')
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(0)
})
it('concurrent duplicate owner decisions cannot dispatch twice; recovery quarantine and changed owner block even a signed snapshot',async()=>{
 const home=mkdtempSync(join(tmpdir(),'benchmark-proposal-card-')),install=provision(home),handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source)
 await pool.start()
 const capacity=()=>({available:true,revision:1,providerId:pool.providerId,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}),domain=await benchmarkDomainOwner(db,home,pool,capacity)
 cleanup.push(async()=>{try{await domain.close();await pool.close()}finally{handle.close();rmSync(home,{recursive:true,force:true})}})
 const identity=new AssetIdentity(db),observation={channel:'inband_ssh' as const,address:'192.0.2.45',serial:'PROPOSAL-CARD-0045',hostname:'proposal-node',health:'healthy' as const}
 identity.recordBatch({batchId:'card-inventory',observations:[{...observation,sampledAt:Date.now()}]})
 const targetRef=identity.admitBatch({batchId:'card-inventory',previewDigest:identity.previewBatch('card-inventory').previewDigest,requestKey:'admit-card-node'}).items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const)new Lifecycle(db).apply({objectRef:targetRef,targetState,expectedRevision:Number(db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(targetRef)!.revision)),expectedGeneration:1,requestKey:'card-'+targetState,reason:'本人确认隔离协议库存用于本地卡片验收'})
 await new Promise(done=>setTimeout(done,2));identity.recordBatch({batchId:'card-fresh-inventory',observations:[{...observation,sampledAt:Date.now()}]})
 const profiles=new BenchmarkProfiles(db),profile=profiles.manageProfileDraft({profileId:'card-hpl',name:'Card HPL',requestKey:'card-profile',spec:{steps:[{id:'hpl',scopeKind:'node',nodeCount:1,deviceCount:0,dependsOn:[],mandatory:true,verification:'auto_verifiable',concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},parserVersion:'cluskit-hpl-v1',weight:1,acceptanceEvidenceTtlMs:300000}]}})
 profiles.publishProfile({draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'card-profile-publish'})
 const ctx={cluskitDb:{readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),actionAuthority:domain.authority},cluskitOps:{profiles,revisions:domain.revisions,previewAdmission:domain.revisions.previewAdmission.bind(domain.revisions),prepareAdmissionPreview:async()=>{await pool.start()}}} as unknown as Context
 const selection={targetRef,profileId:'card-hpl',version:1},saved=saveBenchmarkDraft(ctx,{id:'draft-1',call:'card-proposal-call',session:'owner-session',generation:1,title:'已核对的单节点基准',selection,expected:db.readTx(d=>domain.revisions.resolveProposal(d,selection))})
 const rows=(name:string)=>db.readTx(d=>d.prepare('SELECT * FROM '+name).all())
 const starts=()=>{try{return readFileSync(join(install.tasks,'bench-calls.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.name==='bench_run')}catch{return []}}
 const p=await makeProof(ctx,'owner-session','cluskit.benchmark.preview',{draftId:'draft-1'},hash),s=await cardSnapshot(ctx,'owner-session',p,1,hash)
 const click=()=>actOnCard(ctx,'owner-session',p,'authorize_benchmark_work',{},s,'owner-action',1)
 db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
 await expect(click()).rejects.toThrow('recovery_quarantine')
 db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=0"))
 expect(await Promise.all([click(),click()])).toEqual(['benchmark_previewed','benchmark_previewed'])
 expect(rows('benchmark_runs')).toHaveLength(1);expect(rows('benchmark_steps')).toHaveLength(1);expect(rows('action_owner_commands')).toHaveLength(1)
 expect(rows('action_mandates')).toEqual([]);expect(rows('ops_operations')).toEqual([]);expect(rows('physical_holds')).toEqual([]);expect(starts()).toEqual([])
 const previewed=await cardSnapshot(ctx,'owner-session',p,1,hash)
 expect(previewed).toMatchObject({state:'open',facts:{domainReady:true},actions:['approve_benchmark_work','reject_benchmark_work']})
 const first=()=>actOnCard(ctx,'owner-session',p,'approve_benchmark_work',{},previewed,'owner-first-confirm',1)
 expect(await Promise.all([first(),first()])).toEqual(['confirm_required','confirm_required'])
 expect(rows('action_mandates')).toEqual([]);expect(starts()).toEqual([])
 const confirmed=await cardSnapshot(ctx,'owner-session',p,1,hash),final=()=>actOnCard(ctx,'owner-session',p,'approve_benchmark_work_final',{},confirmed,'owner-final-confirm',1)
 expect(await Promise.all([final(),final()])).toEqual(['approved','approved'])
 const mandates=rows('action_mandates');expect(mandates).toHaveLength(1)
 const [a,b]=await Promise.all([domain.effects.dispatch(String(mandates[0]!.mandate_id)),domain.effects.dispatch(String(mandates[0]!.mandate_id))])
 expect(a.operationId).toBe(b.operationId);expect(rows('ops_operations')).toHaveLength(1);expect(starts()).toHaveLength(1)
 expect(rows('benchmark_steps')[0]!.operation_id).toBe(a.operationId)
 expect(db.readTx(d=>d.prepare('SELECT id,status,status_reason FROM tasks').get())).toEqual({id:saved.taskId,status:'active',status_reason:'queued'})
 new AssistantIdentity(db).rebind({sessionId:'owner-session',targetSessionId:'other',expectedRevision:1,requestKey:'owner-display-move',cutoff:0})
 await expect(click()).rejects.toThrow('assistant_scope_denied')
 expect(starts()).toHaveLength(1)
})
it('binds the confirmed MCP draft to the exact directory revision, body, call and session',()=>{
 const {db,ctx,revisions,choice}=setup(),body=JSON.stringify({selection:route.selection,...choice}),sha=createHash('sha256').update(body).digest('hex')
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,revision,created_at,updated_at) VALUES(?,'Reviewed peer','stdio','{}',2,1,1)").run(route.selection.connectionId)
  d.prepare("INSERT INTO mcp_business_plan_drafts VALUES('mcp-draft','owner','mcp-call',1,'benchmark',?,2,?,?,'awaiting_review',1,NULL)").run(route.selection.connectionId,body,sha)
 })
 const args={id:'mcp-draft',session:'owner',generation:1,call:'mcp-call',title:'MCP admission',selection:choice,directory:route,expected:db.readTx(d=>revisions.resolveProposal(d,choice,route))}
 expect(()=>saveBenchmarkDraft(ctx,args)).toThrow('mcp_confirmation_stale')
 expect(db.readTx(d=>d.prepare('SELECT * FROM tasks').all())).toHaveLength(0)
 const saved=saveBenchmarkDraft(ctx,args,d=>{d.prepare("UPDATE mcp_business_plan_drafts SET state='confirmed' WHERE draft_id='mcp-draft'").run()})
 const read=()=>db.readTx(d=>loadBenchmarkDraft(d,'owner',1,'mcp-draft'))
 expect(read()).toMatchObject({digest:saved.snapshotDigest,input:{taskId:saved.taskId}})
 db.writeTx(d=>d.prepare("UPDATE mcp_business_plan_drafts SET body_json='{}',body_sha256=? WHERE draft_id='mcp-draft'").run(createHash('sha256').update('{}').digest('hex')))
 expect(read).toThrow('benchmark_draft_unavailable')
 db.writeTx(d=>{d.prepare("UPDATE mcp_business_plan_drafts SET body_json=?,body_sha256=? WHERE draft_id='mcp-draft'").run(body,sha)
   d.prepare('UPDATE mcp_connections SET revision=3 WHERE id=?').run(route.selection.connectionId)})
 expect(read).toThrow('benchmark_draft_unavailable')
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(0)
})
