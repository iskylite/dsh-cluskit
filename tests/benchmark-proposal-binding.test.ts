import {afterEach,expect,it} from 'vitest'
import type {Context} from '@deepseek-ai/cordis'
import {createHash} from 'node:crypto'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions} from '../packages/plugin-cluskit-ops/src/revisions.ts'
import {plannedBenchmarkProviderId} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {loadBenchmarkDraft,saveBenchmarkDraft} from '../packages/plugin-ops-ui/src/benchmark-draft.ts'
import {makeProof,cardSnapshot,actOnCard} from '../packages/plugin-ops-ui/src/cards-domains.ts'

const dbs:OpsDatabase[]=[],hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
afterEach(()=>{for(const db of dbs.splice(0))db.close()})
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
 expect(s).toMatchObject({state:'open',facts:{nodes:2,scopeNodes:2,devices:2,profile:'published',version:1}})
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(0)
 db.writeTx(d=>d.exec('UPDATE runtime_state SET topology_revision=topology_revision+1'))
 expect(await cardSnapshot(ctx,'owner',p,1,hash)).toMatchObject({state:'expired',actions:[]})
 await expect(actOnCard(ctx,'owner',p,'lock_and_start',{},s,'old-card',1)).rejects.toThrow('stale_benchmark_admission_preview')
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(0)
})
it('concurrent duplicate owner decisions cannot dispatch twice; recovery quarantine and changed owner block even a signed snapshot',async()=>{
 const {db,ctx,save}=setup();save()
 const p=await makeProof(ctx,'owner','cluskit.benchmark.preview',{draftId:'draft-1'},hash),s=await cardSnapshot(ctx,'owner',p,1,hash)
 const click=()=>actOnCard(ctx,'owner',p,'lock_and_start',{},s,'owner-action',1)
 db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
 await expect(click()).rejects.toThrow('recovery_quarantine')
 db.writeTx(d=>{d.exec("UPDATE runtime_state SET recovery_quarantine=0");d.exec("UPDATE mcp_session_authority SET assistant_session_id='other'")})
 await expect(click()).rejects.toThrow('assistant_scope_denied')
 db.writeTx(d=>d.exec("UPDATE mcp_session_authority SET assistant_session_id='owner'"))
 await Promise.all([click(),click()])
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_runs').all())).toHaveLength(1)
 expect(db.readTx(d=>d.prepare('SELECT * FROM benchmark_steps').all())).toHaveLength(1)
 expect(db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks').get())).toEqual({status:'active',status_reason:'queued'})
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
