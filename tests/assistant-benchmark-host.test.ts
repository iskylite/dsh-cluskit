import {configurationImpactSourceIn} from '../packages/plugin-cluskit-ops/src/config-change-requalification.ts'
import {mkdtempSync,mkdirSync,readFileSync,existsSync,realpathSync,rmSync,appendFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import * as Mcp from '../packages/plugin-ops-mcp/src/index.ts'
import {CluskitOps} from '../packages/plugin-cluskit-ops/src/index.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {checkCard,sealCard} from '../packages/plugin-ops-ui/src/cards.ts'
import {acceptBenchmarkDraftIn,saveBenchmarkDraftIn} from '../packages/plugin-ops-ui/src/benchmark-draft.ts'
import {cardSnapshot,makeProof} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Topology} from '../packages/plugin-cluster-ledger/src/topology.ts'
import {DeliveryService} from '../packages/plugin-cluskit-ops/src/delivery.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {servingFixture} from './fixtures/serving-domain.ts'
import {provision} from './fixtures/benchmark-witness.ts'
import {createHash} from 'node:crypto'

const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})

/** Real DSH services, public Typert owner calls and native card Session. The
 * local stdio fixture supplies the original qualification; a retest
 * must stop at its own separate, unapproved card. */
async function fixture(review=true,maxNodes=1){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'benchmark-owner-host-'))),previous=process.env.DSH_HOME;process.env.DSH_HOME=home
 let ctx:any,service:CluskitOps|undefined
 cleanup.push(async()=>{try{await service?.close();await ctx?.fiber.dispose()}finally{if(previous===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previous;rmSync(home,{recursive:true,force:true})}})
 const {Context}=await load('@deepseek-ai/cordis');ctx=new Context();const llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Isolated public benchmark owner fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-action-cards')).default)
 await ctx.plugin(Mcp)
 const store:Ops.OpsStore=ctx.cluskitDb,authority=store.actionAuthority!
 ctx.opsMcp.bindAssistant('owner');store.writeTx(d=>seedPolicy(d,{provider:'benchmark-owner-fixture',model:'disabled'},Date.now()))
 let sends=0
 class Offline extends llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:65536},defaultMaxTokens:2048}}
  async *stream(){sends++;throw Error('this owner fixture must not call a model');yield {type:'finish',reason:{kind:'stop'}}}
 }
 ctx.llm.registerAdapter(['benchmark-owner-fixture'],new Offline())
 const cwd=join(home,'workspace');mkdirSync(cwd,{mode:0o700})
 const root=(await ctx.agents.create({sessionId:'owner',meta:{cwd},agentOptions:{provider:'benchmark-owner-fixture',model:'disabled'}})).agent
 ctx.provide('sessionController',{async resolveAgent(id:string){const agent=ctx.agents.get(id);return agent?{agent}:{error:'missing'}}})
 const install=provision(home)
 if(install.source.type!=='stdio')throw Error('fixture requires stdio')
 service=new CluskitOps(store,{benchmark:{cluskit_stdio:{command:install.source.command,env:install.source.env},limits:{revision:1,maxNodes,maxDevices:0,maxConcurrentOperations:maxNodes,maxParallelism:maxNodes}}},ctx.opsMcp)
 ctx.provide('cluskitOps',service)
 // A published profile is fixture configuration, not Task/approval authority.
 const profile=service.profiles.manageProfileDraft({profileId:'host-hpl',name:'隔离节点 HPL',requestKey:'profile-draft',spec:{steps:[{id:'cpu-hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
 const published=service.profiles.publishProfile({draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'profile-publish'})
 service.profiles.setDefault({...published,expectedEpoch:service.profiles.listProfiles().default.epoch,requestKey:'profile-default'})
 const identity=new AssetIdentity(store),batchId=randomUUID(),observation={channel:'inband_ssh' as const,address:'192.0.2.48',serial:'BENCH-HOST-0048',hostname:'基准隔离节点',health:'healthy' as const}
 identity.recordBatch({batchId,observations:[{...observation,sampledAt:Date.now()}]})
 const objectRef=identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'admit-benchmark-node'}).items[0]!.objectRef!
 if(maxNodes===1)for(const targetState of ['debugging'] as const){const revision=Number(store.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(objectRef)!.revision));new Lifecycle(store).apply({objectRef,targetState,reason:'隔离宿主验证对象',requestKey:randomUUID(),expectedRevision:revision,expectedGeneration:1})}
 await new Promise(resolve=>setTimeout(resolve,2));identity.recordBatch({batchId:randomUUID(),observations:[{...observation,sampledAt:Date.now()}]})
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'guest'}})
 const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
 const rows=(table:string)=>store.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
 const starts=()=>existsSync(join(install.tasks,'bench-calls.jsonl'))?readFileSync(join(install.tasks,'bench-calls.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.name==='bench_run'):[]
 const bindingPreview=await send('previewConfiguredBenchmarkAction',{sessionId:'owner',action:'benchmark.execute'})
 if(review)await send('reviewConfiguredBenchmarkAction',{sessionId:'owner',expectedBindingRevision:1,requestKey:'configured-review',action:'benchmark.execute',expectedRevision:bindingPreview.expectedRevision,expectedPreviewDigest:bindingPreview.previewDigest})
 const draftRequest={sessionId:'owner',expectedBindingRevision:1,requestKey:'public-benchmark-draft',name:'本次隔离基准',targetRef:objectRef}
 return {ctx,home,service,store,authority,root,send,guest,rows,starts,install,draftRequest,sends:()=>sends}
}

it('creates a benchmark draft through public owner RPC, then advances one native card through typed preview and two explicit destructive confirmations',async()=>{
 const h=await fixture()
 await expect(h.send('prepareBenchmarkDraft',h.draftRequest,h.guest)).rejects.toThrow('access denied')
 const draft=await h.send('prepareBenchmarkDraft',h.draftRequest)
 expect(h.rows('tasks')).toHaveLength(1)
 expect(h.rows('task_runs')).toEqual([]);expect(h.rows('work_mandates')).toEqual([])
 expect(h.rows('action_owner_commands')).toEqual([]);expect(h.rows('ops_operations')).toEqual([]);expect(h.rows('physical_holds')).toEqual([])
 expect(await h.send('prepareBenchmarkDraft',h.draftRequest)).toEqual({...draft,duplicate:true})
 await expect(h.send('prepareBenchmarkDraft',{...h.draftRequest,name:'同键异参'})).rejects.toThrow('request_key_conflict')
 const offer={sessionId:'owner',action:'cluskit.benchmark.preview',draftId:draft.draftId},card=await h.send('offerCard',offer)
 await h.root.whenIdle()
 const before=await h.send('cardView',{sessionId:'owner',cardId:card.cardId})
 expect(before).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise'],facts:{protocol:2,domainReady:false,profile:'host-hpl'}})
 expect(before.facts.steps).toHaveLength(1)
 expect(await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb:'lock_and_start'})).toMatchObject({status:'refused'})
 expect(h.rows('action_owner_commands')).toEqual([]);expect(h.starts()).toEqual([])
 const authorize={sessionId:'owner',cardId:card.cardId,verb:'authorize_benchmark_work'}
 expect(await h.send('actCard',authorize)).toMatchObject({status:'settled',decision:{phase:'benchmark_previewed'}})
 expect(await h.send('actCard',authorize)).toMatchObject({status:'refused'})
 expect(h.rows('assistant_inputs')).toEqual([]);expect(h.rows('assistant_triggers')).toEqual([])
 expect(h.rows('action_owner_commands')).toMatchObject([{issuer_kind:'typed_command',input_id:null,quote:null,span_start:null,span_end:null}])
 expect(h.rows('action_proposals')).toMatchObject([{assignment_id:null,domain_command_id:expect.any(String)}])
 expect(h.rows('action_owner_commands')).toHaveLength(1);expect(h.rows('benchmark_runs')).toHaveLength(1);expect(h.rows('benchmark_steps')).toHaveLength(1)
 expect(h.rows('task_runs')).toEqual([]);expect(h.rows('ops_operations')).toEqual([]);expect(h.rows('physical_holds')).toEqual([])
 const next=await h.send('cardView',{sessionId:'owner',cardId:card.cardId})
 expect(next).toMatchObject({state:'open',actions:['approve_benchmark_work','reject_benchmark_work'],facts:{domainReady:true,destructive:true,confirmationPhase:0}})
 // The same card now uses the persisted post-materialization CAS, rather than
 // the original Task shell revision or an unspecific latest-state read.
 const previewReceipt=JSON.parse(String(h.rows('action_owner_receipts').find(row=>row.kind==='benchmark_preview')!.result_json))
 expect(previewReceipt.ownerCAS).toMatchObject({sessionId:'owner',taskId:draft.taskId,expectedTaskRevision:h.rows('tasks')[0]!.revision,expectedControlRevision:h.rows('tasks')[0]!.control_revision,expectedBindingRevision:1})
 expect(previewReceipt.domainRevision).toBe(1)
 // Destructive benchmark approval requires the same-card risk checkbox.
 expect(await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb:'approve_benchmark_work'})).toMatchObject({status:'refused'})
 expect(h.authority.ready()).toEqual([]);expect(h.starts()).toEqual([])
 const approve={sessionId:'owner',cardId:card.cardId,verb:'approve_benchmark_work',payload:{riskAcknowledged:true}}
 const accepted=await h.send('actCard',approve)
 expect(accepted).toMatchObject({status:'settled',decision:{phase:'approved'}})
 expect(await h.send('actCard',approve)).toEqual(accepted)
 expect((await h.send('cardView',{sessionId:'owner',cardId:card.cardId})).actions).toEqual([])
 expect(h.authority.ready()).toHaveLength(1);expect(h.rows('action_mandates')).toHaveLength(1)
 expect(h.rows('action_owner_commands')).toHaveLength(1);expect(h.rows('ops_operations')).toEqual([]);expect(h.starts()).toEqual([]);expect(h.sends()).toBe(0)
},15000)

it('returns the first draft receipt before re-resolving a changed default or unavailable configured provider',async()=>{
 const h=await fixture(),draft=await h.send('prepareBenchmarkDraft',h.draftRequest)
 appendFileSync(h.install.source.type==='stdio'?h.install.source.command:'','\n// installation changed after a lost response\n')
 expect(await h.send('prepareBenchmarkDraft',h.draftRequest)).toEqual({...draft,duplicate:true})
 expect(h.rows('tasks')).toHaveLength(1);expect(h.rows('benchmark_plan_previews')).toHaveLength(1)
 expect(h.rows('action_owner_commands')).toEqual([]);expect(h.rows('ops_operations')).toEqual([]);expect(h.starts()).toEqual([])
},15000)

it('retires a reauthorization offer once the original benchmark steps are committed',async()=>{
 const h=await fixture(),draft=await h.send('prepareBenchmarkDraft',h.draftRequest)
 const card=await h.send('offerCard',{sessionId:'owner',action:'cluskit.benchmark.preview',draftId:draft.draftId})
 await h.root.whenIdle()
 for(const verb of ['authorize_benchmark_work','approve_benchmark_work'])expect(await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb,...verb==='approve_benchmark_work'?{payload:{riskAcknowledged:true}}:{}})).toMatchObject({status:'settled'})
 const runId=String(h.rows('benchmark_runs')[0]!.run_id),hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
 const pending=await makeProof(h.ctx,'owner','cluskit.benchmark.preview',{existing:{taskId:draft.taskId,runId}},hash)
 expect(await cardSnapshot(h.ctx,'owner',pending,1,hash)).toMatchObject({state:'open'})
 await h.service!.actions!.dispatch(h.authority.ready()[0]!.actionMandateId)
 expect(await cardSnapshot(h.ctx,'owner',pending,1,hash)).toMatchObject({state:'settled',actions:[]})
 const sources=await h.send('cardSources',{sessionId:'owner',taskId:draft.taskId})
 expect(sources.filter((item:any)=>item.request.action==='cluskit.benchmark.preview'&&item.request.existing)).toEqual([])
 expect(h.starts()).toHaveLength(1);expect(h.sends()).toBe(0)
},15000)

it('recognizes a genuine production-signed legacy benchmark proof as expired without upgrading its authorization',async()=>{
 const h=await fixture(),draft=await h.send('prepareBenchmarkDraft',h.draftRequest),card=await h.send('offerCard',{sessionId:'owner',action:'cluskit.benchmark.preview',draftId:draft.draftId})
 await h.root.whenIdle()
 const proposal=h.ctx.actionCards.view(h.root.session).proposals[card.cardId],key=readFileSync(join(h.home,'cluskit','instance.key')),issued=checkCard(key,'owner',proposal)
 if(issued.proof.action!=='cluskit.benchmark.preview')throw Error('fixture benchmark proof required')
 const {work:_,...legacyProof}=issued.proof
 // Use the actual production signer and instance key, not a synthetic HMAC.
 const legacy={...proposal,details:sealCard(key,{...issued,proof:legacyProof})}
 const verified=checkCard(key,'owner',legacy),hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
 expect(await cardSnapshot(h.ctx,'owner',verified.proof,verified.generation,hash)).toMatchObject({state:'expired',actions:[]})
 // Model a previously closed native card history using the same public native
 // Session/receipt APIs as production. This is an archived UI decision only;
 // no Work/Action mandate, Operation or business success is manufactured.
 const llm=await load('@deepseek-ai/dsh-llm'),cardId='legacy-closed-'+randomUUID(),turn=proposal.turn+1
 const oldDetails=sealCard(key,{...issued,cardId,turn,proof:legacyProof})
 const content={action:'cluskit.benchmark.preview',title:'历史基准预演',brief:'旧版已关闭回执',details:oldDetails}
 const message=llm.freezeMessage({...llm.createAssistantMessage({content:[],source:{provider:'legacy-card-fixture',model:'historical-record'}}),id:llm.MessageId(cardId),content:[{type:'text',text:'\n```action-card\n'+JSON.stringify(content)+'\n```\n'}]})
 h.root.session.append('step/start',{turn,step:1})
 h.root.session.append('assistant/message',{message,stream:[],turn,step:1},{surfaceOp:'append'})
 h.root.session.append('step/end',{turn,step:1})
 const historical={cardId,action:'cluskit.benchmark.preview',phase:'applied',data:{historical:true}}
 h.ctx.actionCards.record(h.root,historical)
 const replay=await h.send('actCard',{sessionId:'owner',cardId,verb:'authorize_benchmark_work'})
 expect(replay).toEqual({status:'settled',decision:historical})
 expect(await h.send('actCard',{sessionId:'owner',cardId,verb:'approve_benchmark_work_final'})).toEqual(replay)
 expect(h.rows('action_owner_commands')).toEqual([]);expect(h.rows('action_mandates')).toEqual([]);expect(h.rows('ops_operations')).toEqual([]);expect(h.starts()).toEqual([])
},15000)

it.each(['current','superseded','legacy','rebound'] as const)('builds a separate owner retest preview only for an exited, invalidated exact node qualification: %s',async scenario=>{
 const h=await fixture(),draft=await h.send('prepareBenchmarkDraft',h.draftRequest)
 const card=await h.send('offerCard',{sessionId:'owner',action:'cluskit.benchmark.preview',draftId:draft.draftId})
 await h.root.whenIdle()
 for(const verb of ['authorize_benchmark_work','approve_benchmark_work'])expect(await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb,...verb==='approve_benchmark_work'?{payload:{riskAcknowledged:true}}:{}})).toMatchObject({status:'settled'})
 const started=await h.service!.actions!.dispatch(h.authority.ready()[0]!.actionMandateId)
 expect((await h.service!.actions!.reconcile(started.operationId)).state).toBe('completed')
 const quality=await h.service!.collectEvidence(draft.taskId,started.operationId)
 expect(quality.ready).toBe(true)
 const t=h.rows('tasks')[0]!
 const release={sessionId:'owner',taskId:draft.taskId,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:1,requestKey:'verify-benchmark',
  reservationId:String(h.rows('action_reservations')[0]!.reservation_id),evidenceRefs:['benchmark-coverage:'+quality.basisDigest]}
 expect(h.authority.releaseReservation(release)).toEqual({released:true})
 const {basisDigest}=h.service!.coverage(draft.taskId)
 const retest={taskId:draft.taskId,expectedGeneration:1,basisDigest}
 const request={...h.draftRequest,name:'配置变化后重新预演',requestKey:'owner-retest',profileId:draft.profileId,version:draft.version,retest}
 const effects=()=>['work_mandates','action_owner_commands','ops_operations','physical_holds','benchmark_runs','benchmark_steps','benchmark_coverage_baselines','benchmark_results','benchmark_result_sources','pod_deliveries'].map(name=>h.rows(name))
 const original=effects()
 const scope={sessionId:'owner',taskId:draft.taskId}
 expect(await h.send('dockCoverage',scope)).not.toHaveProperty('retestPreview')
 await expect(h.send('prepareBenchmarkDraft',request)).rejects.toThrow('benchmark_retest_unavailable')
 h.store.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('config-change',?,'configuration_changed',?)").run(request.targetRef,Date.now()))
 const stale=h.service!.coverage(draft.taskId)
 expect(stale.required.cells[0]).toMatchObject({status:'review_required',reason:'stale_evidence'})
 const again={...request,retest:{...retest,basisDigest:stale.basisDigest}}
 await expect(h.send('dockCoverage',scope,h.guest)).rejects.toThrow('access denied')
 await expect(h.send('dockCoverage',{...scope,taskId:'another'})).rejects.toThrow('assistant_task_scope_denied')
 const beforeRead=h.rows('action_owner_receipts')
 const preview={sessionId:'owner',expectedBindingRevision:1,targetRef:again.targetRef,profileId:draft.profileId,version:draft.version,retest:again.retest}
 expect((await h.send('dockCoverage',scope)).retestPreview).toEqual(preview)
 expect(h.rows('action_owner_receipts')).toEqual(beforeRead)
 expect(h.rows('benchmark_plan_previews')).toHaveLength(1)
 expect(effects()).toEqual(original)
 if(scenario==='rebound'){
  h.store.assistantIdentity!.rebind({sessionId:'owner',targetSessionId:'after',expectedRevision:1,requestKey:'rebind',cutoff:1})
  await expect(h.send('dockCoverage',scope)).rejects.toThrow('assistant_scope_denied')
  const report=await h.send('dockCoverage',{...scope,sessionId:'after'})
  expect(report.coverage.basisDigest).toBe(stale.basisDigest)
  expect(report).not.toHaveProperty('retestPreview')
  expect(effects()).toEqual(original)
  return
 }
 await expect(h.send('prepareBenchmarkDraft',again,h.guest)).rejects.toThrow('access denied')
 await expect(h.send('prepareBenchmarkDraft',request)).rejects.toThrow('benchmark_retest_unavailable')
 await expect(h.send('prepareBenchmarkDraft',{...again,retest:{...again.retest,expectedGeneration:2}})).rejects.toThrow('benchmark_retest_scope_changed')
 await expect(h.send('prepareBenchmarkDraft',{...again,retest:{...again.retest,taskId:'another'}})).rejects.toThrow('assistant_task_scope_denied')
 await expect(h.send('prepareBenchmarkDraft',{...again,retest:{...again.retest,bindings:[]}})).rejects.toThrow()
 await expect(h.send('prepareBenchmarkDraft',{...h.draftRequest,requestKey:again.requestKey,retest:again.retest})).rejects.toThrow('invalid_benchmark_draft')
 await expect(h.send('prepareBenchmarkDraft',{...again,targetRef:'another'})).rejects.toThrow('benchmark_retest_scope_changed')
 await expect(h.send('prepareBenchmarkDraft',{...again,version:999})).rejects.toThrow('benchmark_retest_scope_changed')
 // Each isolated write rolls back with the rejection; no synthetic state
 // contributes to the owner RPC positive case below.
 const rejectMutation=(sql:string,code:string,...args:number[])=>{
  expect(()=>h.store.writeTx(d=>{
   d.prepare(sql).run(...args)
   h.service!.revisions.retestOriginIn(d,again)
   throw Error('unexpectedly permitted')
  })).toThrow(code)
 }
 rejectMutation("UPDATE ops_assets SET physical_key='other-hardware' WHERE kind='node'",'benchmark_retest_scope_changed')
 const observedAt=Date.now()
 rejectMutation("INSERT INTO asset_drift_events SELECT 'drift',object_ref,'hardware_changed','changed',?,? FROM ops_assets WHERE kind='node'",'benchmark_retest_scope_changed',observedAt,observedAt)
 rejectMutation("UPDATE ops_operations SET effect_state='unknown'",'benchmark_retest_original_not_settled')
 rejectMutation("INSERT INTO physical_holds SELECT 'occupied',physical_key,object_ref,'maintenance','other',1,1,NULL FROM ops_assets WHERE kind='node'",'benchmark_retest_original_not_settled')
 if(scenario==='legacy'){
  // Reproduce the pre-guard preview shape without patching or deleting
  // immutable evidence. A hash alone cannot recover the precise source.
  const id=randomUUID()
  const legacy=h.store.writeTx(d=>{
   const ops=h.service!,selection={targetRef:again.targetRef,profileId:again.profileId,version:again.version}
   return saveBenchmarkDraftIn({cluskitOps:ops},d,{id,session:'owner',generation:1,call:ops.revisions.retestOriginIn(d,again),
    title:again.name,selection,expected:ops.revisions.resolveProposal(d,selection)})
  })
  const row=h.rows('benchmark_plan_previews').find(p=>p.task_id===legacy.taskId)!
  expect(()=>h.service!.revisions.previewAdmission(JSON.parse(String(row.input_json)))).toThrow('benchmark_retest_receipt_changed')
  expect(effects()).toEqual(original)
  return
 }
 const second=await h.send('prepareBenchmarkDraft',{...preview,name:again.name,requestKey:again.requestKey})
 expect(await h.send('dockCoverage',scope)).not.toHaveProperty('retestPreview')
 expect(second.taskId).not.toBe(draft.taskId)
 // Same measurement inputs can have the same preflight digest. Identity
 // comes from the fresh Task/preview and the new owner request, not random hashes.
 expect(second.draftId).not.toBe(draft.draftId)
 expect(second.snapshotDigest).toMatch(/^[a-f0-9]{64}$/u)
 expect(h.rows('benchmark_plan_previews')[1]!.origin_call_id).toMatch(/^owner-benchmark-retest:/u)
 const offered=await h.send('offerCard',{sessionId:'owner',action:'cluskit.benchmark.preview',draftId:second.draftId})
 await h.root.whenIdle()
 expect(await h.send('cardView',{sessionId:'owner',cardId:offered.cardId})).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise']})
 expect(second).toMatchObject({targetRef:request.targetRef,profileId:draft.profileId,version:draft.version,duplicate:false})
 expect(await h.send('prepareBenchmarkDraft',again)).toEqual({...second,duplicate:true})
 await expect(h.send('prepareBenchmarkDraft',{...again,requestKey:'new-key'})).rejects.toThrow('benchmark_retest_already_proposed')
 expect(effects()).toEqual(original)
 expect(h.service!.coverage(draft.taskId)).toEqual(stale)
 const task=h.rows('tasks').find(row=>row.id===second.taskId)!
 const input=JSON.parse(String(h.rows('benchmark_plan_previews')[1]!.input_json))
 const authorize={taskId:second.taskId,sessionId:'owner',requestKey:'authorize-retest',expectedBindingRevision:1,
  expectedTaskRevision:task.revision,expectedControlRevision:task.control_revision,expectedDomainRevision:0,expectedDomainControlRevision:0,
  expectedPlanRevision:0,issuer:{kind:'typed_command'},request:{kind:'admission',input,snapshotDigest:second.snapshotDigest}}
 const other=await h.send('prepareBenchmarkDraft',{...h.draftRequest,requestKey:'other',profileId:draft.profileId,version:draft.version})
 const otherCard=await h.send('offerCard',{sessionId:'owner',action:'cluskit.benchmark.preview',draftId:other.draftId})
 await h.root.whenIdle()
 const independent=async()=>expect(await h.send('actCard',{sessionId:'owner',cardId:otherCard.cardId,verb:'authorize_benchmark_work'}))
   .toMatchObject({status:'settled',decision:{phase:'benchmark_previewed'}})
 if(scenario==='superseded'){
  await independent()
  const before=effects()
  expect(h.rows('benchmark_runs')).toHaveLength(2)
  await expect(h.send('prepareBenchmarkDraft',{...again,requestKey:'superseded'})).rejects.toThrow('benchmark_retest_superseded')
  await expect(h.send('previewBenchmarkWork',authorize)).rejects.toThrow('benchmark_retest_superseded')
  expect(await h.send('cardView',{sessionId:'owner',cardId:offered.cardId})).toMatchObject({state:'expired',actions:[]})
  expect(await h.send('actCard',{sessionId:'owner',cardId:offered.cardId,verb:'authorize_benchmark_work'})).toMatchObject({status:'settled',decision:{phase:'expired'}})
  expect(effects()).toEqual(before)
  expect(h.rows('tasks').find(row=>row.id===second.taskId)).toEqual(task)
 }else{
  // A competing draft alone is not a run. A saved command must still replay
  // its initial receipt after a later independent authorization.
  const saved=await h.send('previewBenchmarkWork',authorize)
  expect(saved).toMatchObject({duplicate:false})
  expect(h.rows('benchmark_runs')).toHaveLength(2)
  await independent()
  const before=effects()
  expect(await h.send('previewBenchmarkWork',authorize)).toEqual({...saved,duplicate:true})
  expect(effects()).toEqual(before)
 }
 expect(h.starts()).toHaveLength(1);expect(h.sends()).toBe(0)
},15000)

it('does not reinterpret one affected member of a POD as a standalone retest or reduce either denominator',async()=>{
 const f=await servingFixture('pod')
 cleanup.push(f.close)
 const ref=f.nodes[0]!,taskId=f.benchmarkTaskId
 const read=()=>f.db.readTx(d=>coverageReport(d,{taskId,targetRef:f.targetRef,now:f.clock.now()}))
 expect(read().ready).toBe(true)
 f.db.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('member-change',?,'configuration_changed',?)").run(ref,f.clock.now()))
 const changed=read()
 expect(changed.required).toMatchObject({total:2,passed:1})
 expect(changed.planned).toMatchObject({total:2,passed:1})
 // A real POD result with a stale member is not a configuration Operation.
 // Even the original measured operation plus a hand-written change label
 // cannot confer requalification, shrink the plan, or add an owner draft.
 const prior=f.db.readTx(d=>d.prepare('SELECT count(*) n FROM benchmark_plan_previews').get()!.n)
 const measurement=changed.required.cells.find(cell=>cell.targetRef===ref)!.historical_observation!
 expect(measurement.originalSha256).toMatch(/^[0-9a-f]{64}$/u)
 expect(()=>f.db.readTx(d=>configurationImpactSourceIn(d,f.domain.authority,{
  sessionId:'owner-session',operationId:measurement.operationId,objectRef:ref,invalidationId:'member-change'
 },null,f.clock.now()))).toThrow('configuration_impact_source_unproved')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM benchmark_plan_previews').get()!.n)).toBe(prior)
 const retest={taskId,expectedGeneration:1,basisDigest:changed.basisDigest}
 for(const targetRef of [f.targetRef,ref])expect(()=>f.db.readTx(d=>f.domain.revisions.retestOriginIn(d,{
   sessionId:'owner-session',profileId:'serving-qualified',version:1,targetRef,retest
 }))).toThrow('benchmark_retest_scope_changed')
 expect(read()).toEqual(changed)
})

// Inject only the local Router decision, not a task, capability, receipt or
// approval. The production owner inbox, snapshot and native Session issue it.
async function ownerInputCard(){
 const h=await fixture(false),inbox=h.store.assistantInbox!,sessionId='owner',quote='请在 '+h.rows('ops_assets').find(row=>row.object_ref===h.draftRequest.targetRef)!.display_name+' 上预演 隔离节点 HPL。'
 const {inputId}=inbox.admit({sessionId,clientMessageId:randomUUID(),content:quote})
 const batch=inbox.beginRoute(sessionId,[inputId],'benchmark-owner-fixture/disabled',1,{inputs:[{inputId,content:quote}]})
 const decisions=[{inputId,intents:[{kind:'accept' as const,quote,benchmarkDraft:true as const}]}]
 inbox.storeRouteResult(batch.attemptId,JSON.stringify({decisions}))
 inbox.commit({sessionId,requestKey:batch.requestKey,decisions},(d,q)=>acceptBenchmarkDraftIn(h.service!.revisions,d,q))
 const draftId=h.rows('benchmark_plan_previews')[0]!.draft_id
 const offer={sessionId,action:'cluskit.benchmark.preview',draftId}
 const {cardId}=await h.send('offerCard',offer);await h.root.whenIdle()
 const card={sessionId,cardId},view=()=>h.send('cardView',card)
 const review={...card,verb:'publish_benchmark_provider',payload:{previewDigest:(await view()).facts.providerReview?.previewDigest}}
 return {...h,card,view,review,offer,quote}
}
it('publishes the missing provider from the owner input card only, without approving its work',async()=>{
 const h=await ownerInputCard()
 expect(await h.view()).toMatchObject({state:'open',actions:['publish_benchmark_provider'],facts:{providerReview:{previewDigest:expect.stringMatching(/^[a-f0-9]{64}$/u)}}})
 await expect(h.send('actCard',h.review,h.guest)).rejects.toThrow('access denied')
 for(const bad of [{...h.card,verb:'authorize_benchmark_work'},{...h.review,cardId:'foreign'},{...h.review,payload:{}},{...h.review,payload:{previewDigest:'0'.repeat(64)}}])
  expect(await h.send('actCard',bad)).toMatchObject({status:'refused'})
 expect(h.rows('action_binding_heads')).toEqual([])
 expect(await h.send('actCard',h.review)).toMatchObject({status:'settled',decision:{phase:'refreshed'}})
 expect(await h.view()).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise']})
 expect((await h.send('offerCard',h.offer)).cardId).toBe(h.card.cardId)
 expect(await h.send('actCard',h.review)).toMatchObject({status:'refused'})
 expect(h.rows('action_binding_heads')).toHaveLength(1);expect(h.rows('action_bindings')).toHaveLength(1)
 expect(h.rows('action_owner_receipts').filter(r=>r.kind==='binding_review')).toHaveLength(1)
 for(const t of ['action_owner_commands','work_mandates','benchmark_runs','ops_operations','physical_holds'])expect(h.rows(t)).toEqual([])
 expect(h.starts()).toEqual([])
 expect(await h.send('actCard',{...h.card,verb:'authorize_benchmark_work'})).toMatchObject({status:'settled',decision:{phase:'benchmark_previewed'}})
 expect(h.rows('action_owner_commands')).toMatchObject([{issuer_kind:'input',quote:h.quote}])
 expect((await h.view()).actions).toEqual(['approve_benchmark_work','reject_benchmark_work'])
 expect(h.rows('ops_operations')).toEqual([]);expect(h.starts()).toEqual([])
})

it.each(['bound-again','generation','quarantine','capacity','task','source','equipment','provider-drift','ambiguous','late','proofless'])(
 'refuses provider review on %s without a fallback, job, mandate or additional binding',async scenario=>{
  const h=await ownerInputCard()
  const publish=()=>h.send('actCard',h.review)
  expect((await h.view()).actions).toEqual(['publish_benchmark_provider'])
  let late=false
  if(scenario==='bound-again')h.store.assistantIdentity!.rebind({sessionId:'owner',targetSessionId:'after',expectedRevision:1,requestKey:'rebind',cutoff:1})
  if(scenario==='generation')h.store.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  if(scenario==='quarantine')h.store.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
  if(scenario==='source')h.store.writeTx(d=>d.prepare("UPDATE assistant_sources SET enabled=0 WHERE kind='owner_ui'").run())
  if(scenario==='task')h.store.writeTx(d=>d.prepare("UPDATE tasks SET revision=revision+1").run())
  if(scenario==='equipment')h.store.writeTx(d=>d.prepare("UPDATE ops_assets SET revision=revision+1").run())
  if(scenario==='capacity'){
   const cap=h.service!.revisions.capacity()
   Object.defineProperty(h.service!.revisions,'capacity',{value:()=>({...cap,maxNodes:0})})
  }
  if(scenario==='ambiguous'){
   const {definition}=await h.service!.previewConfiguredBenchmarkAction('benchmark.execute')
   const bind=(bindingId:string)=>h.authority.reviewBinding({sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,bindingId,requestKey:'existing-'+bindingId,definition})
   bind('other-one')
   bind('other-two')
  }
  if(scenario==='provider-drift'){
   const service=h.service!,original=service.previewConfiguredBenchmarkAction.bind(service)
   service.previewConfiguredBenchmarkAction=async action=>({...await original(action),previewDigest:'f'.repeat(64)})
  }
  if(scenario==='late'){
   // Interleave after action projection and the async provider read, before
   // the owner transaction. No new capability may sneak across this boundary.
   const service=h.service!,original=service.previewConfiguredBenchmarkAction.bind(service)
   service.previewConfiguredBenchmarkAction=async action=>{
    const current=await original(action)
    h.store.writeTx(d=>d.prepare('UPDATE tasks SET control_revision=control_revision+1').run())
    late=true;return current
   }
  }
  if(scenario==='proofless'){
   const proposal=h.ctx.actionCards.view(h.root.session).proposals[h.card.cardId],key=readFileSync(join(h.home,'cluskit','instance.key')),issued=checkCard(key,'owner',proposal)
   if(issued.proof.action!=='cluskit.benchmark.preview')throw Error('benchmark proof required')
   const {providerReview:_,...withoutReview}=issued.proof
   const legacy={...proposal,details:sealCard(key,{...issued,proof:withoutReview})}
   const verified=checkCard(key,'owner',legacy),hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
   expect(await cardSnapshot(h.ctx,'owner',verified.proof,verified.generation,hash)).toMatchObject({state:'expired',actions:[]})
   return
  }
  const before=h.rows('action_binding_heads')
  const ack=await publish().catch(()=>null)
  expect(!ack||ack.status==='refused'||ack.decision?.phase==='expired').toBe(true)
  expect(late).toBe(scenario==='late')
  expect(h.rows('action_binding_heads')).toEqual(before)
  expect(h.rows('action_owner_receipts').filter(r=>String(r.request_key).startsWith('benchmark-first:'))).toEqual([])
  for(const t of ['action_owner_commands','work_mandates','benchmark_runs','ops_operations','physical_holds'])expect(h.rows(t)).toEqual([])
  expect(h.starts()).toEqual([]);expect(h.sends()).toBe(0)
 })

it('owner selects a signed POD member via Typert and authorizes a separate native single-node card',async()=>{
 const h=await fixture(true,2),sessionId='owner',identity=new AssetIdentity(h.store)
 const observation={channel:'inband_ssh' as const,address:'192.0.2.49',serial:'BENCH-HOST-0049',hostname:'第二节点',health:'healthy' as const}
 const batchId=randomUUID()
 identity.recordBatch({batchId,observations:[{...observation,sampledAt:Date.now()}]})
 const other=identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'admit-second'}).items[0]!.objectRef!
 const memberRef=h.draftRequest.targetRef
 const targetRef=identity.manualRegister({requestKey:'register-pod',asset:{kind:'pod',displayName:'本地 POD'},reason:'独立资格测试'}).objectRef
 const topology=new Topology(h.store),change={expectedTopologyRevision:1,changes:[memberRef,other].map(childRef=>({op:'upsert' as const,category:'membership' as const,type:'physical_parent' as const,parentRef:targetRef,childRef}))}
 topology.commit({...change,previewDigest:topology.preview(change).previewDigest})
 // V2 direct admission leaves members pending_debug while the manual POD is
 // pending_review; align members so the group transition sees one from-state.
 for(const ref of [memberRef,other]){
  const asset=h.rows('ops_assets').find(t=>t.object_ref===ref)!
  if(asset.lifecycle_state==='pending_debug')new Lifecycle(h.store).apply({objectRef:ref,targetState:'pending_review',requestKey:randomUUID(),reason:'统一POD成员待复核状态',expectedRevision:Number(asset.revision),expectedGeneration:1})
 }
 for(const objectRef of [targetRef,memberRef,other])for(const targetState of ['pending_debug','debugging'] as const){
  const asset=h.rows('ops_assets').find(t=>t.object_ref===objectRef)!
  if(asset.lifecycle_state===targetState||asset.lifecycle_state==='debugging')continue
  new Lifecycle(h.store).apply({objectRef,targetState,requestKey:randomUUID(),reason:'准备本地测试',expectedRevision:Number(asset.revision),expectedGeneration:1,expectedTopologyRevision:2})
 }
 await new Promise(resolve=>setTimeout(resolve,3))
 identity.recordBatch({batchId:randomUUID(),observations:[{...observation,sampledAt:Date.now()},{...observation,address:'192.0.2.48',serial:'BENCH-HOST-0048',hostname:'基准隔离节点',sampledAt:Date.now()}]})
 const profiles=h.service!.profiles
 const profile=profiles.manageProfileDraft({profileId:'dual-node',name:'双节点单机测项',requestKey:'draft-dual',spec:{steps:[{id:'cpu-hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:2,deviceCount:0,concurrency:2,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
 const published=profiles.publishProfile({draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'publish-dual'})
 async function authorize(draftId:string){
  const {cardId}=await h.send('offerCard',{sessionId,action:'cluskit.benchmark.preview',draftId})
  await h.root.whenIdle()
  for(const [verb,phase] of [['authorize_benchmark_work','benchmark_previewed'],['approve_benchmark_work','approved']] as const){
   expect(h.authority.ready()).toHaveLength(0)
   expect(await h.send('actCard',{sessionId,cardId,verb,...verb==='approve_benchmark_work'?{payload:{riskAcknowledged:true}}:{}})).toMatchObject({status:'settled',decision:{phase}})
  }
  expect(h.authority.ready()).toHaveLength(1)
 }
 const parent=await h.send('prepareBenchmarkDraft',{...h.draftRequest,targetRef,...published})
 await authorize(parent.draftId)
 const service=h.service!,runtime=service.actions!
 const started=await runtime.dispatch(h.authority.ready()[0]!.actionMandateId)
 expect((await runtime.reconcile(started.operationId)).state).toBe('completed')
 const quality=await service.collectEvidence(parent.taskId,started.operationId)
 expect(quality.ready).toBe(true)
 const t=h.rows('tasks')[0]!
 h.authority.releaseReservation({sessionId,taskId:parent.taskId,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:1,requestKey:'verify-parent',reservationId:String(h.rows('action_reservations')[0]!.reservation_id),evidenceRefs:['benchmark-coverage:'+quality.basisDigest]})
 const delivery=new DeliveryService(h.store),pod={targetRef,scopeKind:'pod' as const,taskId:parent.taskId,revision:0,expectedGeneration:1}
 delivery.accept({...pod,requestKey:'sign-parent',previewDigest:delivery.preview(pod).previewDigest})
 h.store.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('config-change',?,'configuration_changed',?)").run(memberRef,Date.now()))
 const cell={sessionId,podCell:{taskId:parent.taskId,memberRef,stepName:'cpu-hpl',expectedGeneration:1}}
 await expect(h.send('benchmarkDraftOptions',cell,h.guest)).rejects.toThrow('access denied')
 const {memberSource,profiles:choices,targets}=await h.send('benchmarkDraftOptions',cell)
 expect(choices).toEqual({defaultProfileId:null,defaultVersion:null,versions:[{profileId:'host-hpl',name:'隔离节点 HPL',version:1}]})
 expect(targets).toEqual([])
 expect(memberSource.limited).toBe(false)
 expect(h.starts()).toHaveLength(1)
 expect(memberSource).toMatchObject({targetRef:memberRef,parentCredit:false,approvalRequired:true})
 const draft=await h.send('prepareBenchmarkDraft',{...h.draftRequest,requestKey:'member-retest',retest:memberSource.retest,profileId:'host-hpl',version:1})
 expect(await h.send('benchmarkDraftOptions',cell)).toMatchObject({memberSource:{proposed:true},profiles:{versions:[]}})
 await authorize(draft.draftId)
 expect(h.starts()).toHaveLength(1)
 const child=await runtime.dispatch(h.authority.ready()[0]!.actionMandateId)
 expect((await runtime.reconcile(child.operationId)).state).toBe('completed')
 expect((await service.collectEvidence(draft.taskId,child.operationId)).ready).toBe(true)
 expect(h.starts()).toHaveLength(2)
 expect(service.coverage(parent.taskId)).toMatchObject({ready:false,required:{total:2,passed:1},planned:{total:2,passed:1}})
 expect(h.sends()).toBe(0)
})
