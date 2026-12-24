import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installAssistantWorkers} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {ActionRuntime} from '../packages/plugin-cluskit-ops/src/action-runtime.ts'
import {validateActionReservation} from '../packages/plugin-cluskit-ops/src/action-targets.ts'
import type {TypedActionAdapter} from '../packages/plugin-cluskit-ops/src/action-adapter.ts'

const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='action-worker-local-fixture',source='action-worker-owner'
const cleanups:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close()})
async function* tool(name:string,args:unknown,id:string){
 const raw=JSON.stringify(args)
 yield {type:'block-start',index:0,blockType:'tool-call'}
 yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
 yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
 yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
 yield {type:'finish',reason:{kind:'tool-calls'}}
}
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-action-worker-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 let ctx:any
 cleanups.push(async()=>{try{await ctx?.fiber.dispose()}finally{if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}})
 const {Context}=await load('@deepseek-ai/cordis');ctx=new Context()
 const llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Authenticated action Worker local adapter test.'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 const store:Ops.OpsStore=ctx.cluskitDb,runtime=store.runtime!
 store.writeTx((tx:any)=>{tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(source);seedPolicy(tx,{provider,model:'bounded'},Date.now())})
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 ctx.provide('rsiEval',{manifest})
 const requests:any[]=[],slots:number[]=[],toolMessages:any[]=[],endings:any[]=[],options:{stream?:(o:any)=>AsyncIterable<any>;prepare?:()=>void}={}
 ctx.on('session/event',(_session:any,event:any)=>{if(event.type==='tool/result')toolMessages.push(event.data.message);if(event.type==='turn/end')endings.push(event.data)})
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:65536},defaultMaxTokens:2048}}
  async prepareCall(p:string,id:string,signal:AbortSignal){options.prepare?.();return super.prepareCall(p,id,signal)}
  async *stream(o:any){requests.push(o);slots.push(manifest.modelSlots().active)
   if(options.stream){yield* options.stream(o);return}
   yield* tool('assistant_worker_report',{requestKey:'readonly-ready',kind:'ready',summary:'只读任务完成，等待人工验收。'},'readonly-report')
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 const rows=(sql:string,...args:any[])=>store.readTx((tx:any)=>tx.prepare(sql).all(...args))
 const admit=(content='只读取获准资料并提交报告。')=>{
  const receipt=store.assistantInbox!.admit({sessionId:source,clientMessageId:crypto.randomUUID(),content})
  const result=store.assistantInbox!.commit({sessionId:source,requestKey:'accept:'+receipt.inputId,decisions:[{inputId:receipt.inputId,kind:'accept',title:'动作 Worker 本地验收'}]})
  return {taskId:result.results[0]!.taskId!,inputId:receipt.inputId,content}
 }
 let workers:ReturnType<typeof installAssistantWorkers>|undefined
 const start=()=>workers??=installAssistantWorkers(ctx)
 return {ctx,llm,store,runtime,home,manifest,requests,slots,toolMessages,endings,options,rows,admit,start}
}

it('keeps an ordinary readonly Task usable without granting action tools or changing its model budget',async()=>{
 const h=await fixture(),task=h.admit()
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'action-test-one-slot',modelSlots:1,maxResident:1,maxCalls:8,maxTokens:131072})
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(1)
 expect(h.requests[0].tools.map((t:any)=>t.name).sort()).toEqual(['assistant_worker_ack','assistant_worker_checkpoint','assistant_worker_context','assistant_worker_handback','assistant_worker_platform','assistant_worker_question','assistant_worker_read_subagent_result','assistant_worker_report','assistant_worker_skill','assistant_worker_spawn_subagent','assistant_worker_stage_artifact','assistant_worker_track_job','assistant_worker_wait_subagent'])
 expect(h.runtime.snapshot(source,task.taskId).reports).toMatchObject([{kind:'ready',staleReason:null}])
 expect(h.rows('SELECT state,reserved_tokens FROM run_model_charges')).toMatchObject([{state:'known',reserved_tokens:expect.any(Number)}])
 expect(h.slots).toEqual([1]);expect(h.manifest.modelSlots().active).toBe(0)
})

async function scope(h:Awaited<ReturnType<typeof fixture>>){
 const authority=h.store.actionAuthority!,task=h.admit('为本地隔离验收对象规划一个经人工批准的测试动作。')
 const asset=new AssetIdentity(h.store).manualRegister({requestKey:crypto.randomUUID(),asset:{kind:'node',displayName:'仅本地夹具对象',address:'127.0.0.1'}})
 const lifecycle=new Lifecycle(h.store)
 for(const targetState of ['pending_debug','debugging'] as const){
  const row=h.rows('SELECT revision FROM ops_assets WHERE object_ref=?',asset.objectRef)[0]!
  lifecycle.apply({objectRef:asset.objectRef,targetState,reason:'隔离验收初始对象',requestKey:crypto.randomUUID(),expectedRevision:row.revision,expectedGeneration:1})
 }
 const resolver:Ops.ActionTargetResolver=(tx,refs)=>({topologyRevision:Number(tx.prepare('SELECT topology_revision FROM runtime_state WHERE singleton=1').get()!.topology_revision),targets:refs.map(objectRef=>{
  const row=tx.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(objectRef)
  if(!row||objectRef!==asset.objectRef)throw Error('fixture_target_unavailable')
  return {objectRef,physicalKey:String(row.physical_key),revision:Number(row.revision),configurationRevision:'fixture-config-1',
   snapshot:{displayName:String(row.display_name),lifecycleState:String(row.lifecycle_state),health:String(row.health_state),address:'127.0.0.1'}}
 })})
 const offResolver=authority.registerTargetResolver(resolver)
 const offReservation=authority.registerReservationValidator(validateActionReservation)
 const cap=(supported:boolean):Ops.ActionCapability=>({supported,verified:supported,evidenceRefs:supported?['local-fixture-contract-v1']:[]})
 const definition:Ops.ActionBindingDefinition={action:'fixture.benchmark',effect:'device_write',transportKind:'cluskit2_benchmark',
  providerId:'isolated-local-adapter',providerRevision:'fixture-catalog-1',toolName:'fixture_run',toolDigest:'a'.repeat(64),
  inputSchema:{type:'object',properties:{mode:{const:'inspect'}},required:['mode'],additionalProperties:false},outputSchema:{type:'object'},
  argsTemplate:{mode:'inspect'},targetMapping:{kind:'exact_object_refs'},effectMapping:{kind:'local_fixture_only'},risk:'write',verification:'manual',
  capabilities:{start:cap(true),lookup:cap(true),status:cap(true),evidence:cap(true),cancel:cap(false),verify:cap(false),compensate:cap(false)},
  idempotency:'original_key',maxTargets:1,timeoutMs:12000}
 const starts:{operationId:string;requestKey:string}[]=[],lookups:string[]=[],prepares:Ops.FrozenAction[]=[]
 const adapter:TypedActionAdapter={kind:'cluskit2_benchmark',
  validateBindingIn(_tx,value){if(!isDeepStrictEqual(value,definition))throw Error('fixture_binding_unreviewed');return structuredClone(definition)},
  validateArgumentsIn(_tx,_definition,args,targets){
   if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).sort().join(',')!=='idempotency_key,mode,nodes,sync'||args.mode!=='inspect'||args.nodes!=='127.0.0.1'||args.sync!==false||
    typeof args.idempotency_key!=='string'||!args.idempotency_key||targets.targets.length!==1||targets.targets[0]?.objectRef!==asset.objectRef)throw Error('fixture_arguments_unreviewed')
  },
  async prepare(frozen){
   prepares.push(frozen)
   return {frozen,validateIn(_tx,current){if(current.providerId!==definition.providerId||current.providerRevision!==definition.providerRevision)throw Error('fixture_binding_changed')},
    start(permit){
     const right=authority.consumeStartPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.bindingDigest})
     starts.push({operationId:right.operationId,requestKey:right.requestKey})
     return Promise.resolve({eventId:'accepted:'+right.operationId,operationId:right.operationId,providerId:right.providerId,providerRevision:definition.providerRevision,
      requestKey:right.requestKey,remoteJobId:'fixture-job:'+right.operationId,state:'accepted' as const,remoteExitVerified:false,remoteExitGeneration:null,
      raw:{kind:'local-fixture-accepted'},observedAt:Date.now()})
    }}
  },
  async lookup(original){
   lookups.push(original.operationId)
   return {eventId:'completed:'+original.operationId,operationId:original.operationId,providerId:original.providerId,providerRevision:original.providerRevision,
    requestKey:original.requestKey,remoteJobId:original.remoteJobId,state:'completed',remoteExitVerified:true,remoteExitGeneration:'b'.repeat(32),
    raw:{kind:'local-fixture-exit'},observedAt:Date.now()}
  }}
 const effects=new ActionRuntime(authority),offAdapter=effects.registerAdapter(adapter)
 cleanups.push(async()=>{await effects.close();offAdapter();offReservation();offResolver()})
 const binding=authority.reviewBinding({sessionId:source,expectedRevision:0,expectedBindingRevision:1,requestKey:'review-local-binding',definition})
 const content='明确委托：仅为此隔离对象规划 fixture.benchmark；设备执行须逐次人工批准。'
 const input=h.store.assistantInbox!.admit({sessionId:source,taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,clientMessageId:'adopt-local-scope',content})
 const adopted=authority.adoptWork({sessionId:source,taskId:task.taskId,expectedTaskRevision:1,expectedControlRevision:1,expectedBindingRevision:1,requestKey:'adopt-local-scope',
  ownerInputId:input.inputId,quote:content,span:{start:0,end:content.length},scope:{objectRefs:[asset.objectRef],actionKinds:[definition.action],materialIds:[]}})
 const owner=(requestKey:string)=>({sessionId:source,taskId:task.taskId,expectedTaskRevision:Number(h.rows('SELECT revision FROM tasks WHERE id=?',task.taskId)[0]!.revision),
  expectedControlRevision:Number(h.rows('SELECT control_revision FROM tasks WHERE id=?',task.taskId)[0]!.control_revision),expectedBindingRevision:h.store.assistantIdentity!.current()!.revision,requestKey})
 return {authority,task,asset,definition,binding,adopted,owner,effects,starts,lookups,prepares,offAdapter}
}

function index(request:any){return JSON.parse(request.messages.flatMap((m:any)=>m.source?.sections??[]).findLast((s:any)=>s.name==='cluskit-worker-context').text)}
function results(request:any){return request.messages.filter((m:any)=>m.role==='tool').flatMap((m:any)=>m.content??[]).filter((b:any)=>b.type==='text').flatMap((b:any)=>{try{return [JSON.parse(b.text)]}catch{return []}})}
function runStart(request:any){return JSON.parse(request.messages.findLast((m:any)=>m.role==='user'&&m.source?.kind==='user').content[0].text)}

it('runs a real DSH model tool loop through a stored proposal, human approval, original-key Operation Wait and one successor report',async()=>{
 const h=await fixture(),a=await scope(h)
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'action-one-model-slot',modelSlots:1,maxResident:1,maxCalls:8,maxTokens:131072})
 h.options.stream=async function*(o){
  const proof=index(o).actions
  expect(proof.available).toBe(true)
  expect(proof.workMandate).toMatchObject({workMandateId:a.adopted.workMandateId})
  const delivered=runStart(o)
  if(delivered.cause.kind==='wait_group'&&delivered.waitEvidence.some((w:any)=>w.kind==='external_operation'&&w.state==='satisfied')){
   const completed=proof.operations.find((op:any)=>op.state==='completed')
   expect(completed).toMatchObject({operationId:expect.any(String),originalKeySha256:expect.any(String)})
   const receipt=completed.receipts.find((r:any)=>r.outcome==='completed'&&r.exitVerified)
   expect(receipt).toBeDefined()
   yield* tool('assistant_worker_report',{requestKey:'after-operation',kind:'ready',summary:'隔离适配器已退出；仅提交人工核验报告，不声明实际设备或验收成功。',evidenceRefs:[receipt.evidenceRef]},'report-after-operation');return
  }
  const prior=results(o),facts=prior.find((x:any)=>x.factsId)
  if(facts){yield* tool('assistant_worker_propose_action',{requestKey:'one-action',action:a.definition.action,targets:[a.asset.objectRef],args:{mode:'inspect'},evidence:[facts.evidenceRef],
   expected_effect:{kind:'local_fixture_only'},verify:{kind:'manual'},rollback:{kind:'unavailable'}},'propose-action');return}
  if(prior.some((x:any)=>Array.isArray(x.capabilities))){yield* tool('assistant_worker_facts',{targets:[a.asset.objectRef]},'read-exact-facts');return}
  yield* tool('assistant_worker_capabilities',{},'read-capabilities')
 }
 await h.start().whenIdle()
 expect(h.requests,JSON.stringify(h.endings)).toHaveLength(3);expect(h.start().live()).toEqual([])
 expect(a.starts).toEqual([]);expect(h.rows('SELECT * FROM ops_operations')).toEqual([])
 const proposal=h.toolMessages.flatMap(m=>m.content??[]).flatMap(b=>{try{return [JSON.parse(b.text)]}catch{return []}}).find(q=>q.terminal&&q.proposalId)
 expect(proposal).toMatchObject({proposalDigest:expect.any(String),reviewRequired:true,terminal:true})
 expect(h.rows('SELECT state FROM run_assignments').every((x:any)=>x.state==='ended')).toBe(true)
 expect(h.rows("SELECT kind,state FROM run_wait_members WHERE kind='approval'")).toMatchObject([{kind:'approval',state:'open'}])
 const beforeApprove=h.requests.length
 const preview=a.authority.preview({...a.owner('publish-preview'),proposalId:proposal.proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:0})
 const decision=a.authority.decide({...a.owner('approve-exact-action'),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,
  decision:'approve',expectedBindingRevision:preview.bindingRevision})
 expect(decision.actionMandateId).toEqual(expect.any(String))
 h.runtime.advanceWaits();await h.start().whenIdle();expect(h.requests).toHaveLength(beforeApprove)
 const committed=await a.effects.dispatch(decision.actionMandateId!)
 expect(a.starts).toHaveLength(1);expect(committed.state).not.toBe('completed')
 expect(h.rows('SELECT closed_at FROM ops_waits')).toMatchObject([{closed_at:null}])
 h.runtime.advanceWaits();await h.start().whenIdle();expect(h.requests).toHaveLength(beforeApprove)
 await a.effects.reconcile(committed.operationId)
 h.runtime.advanceWaits();await h.start().whenIdle()
 expect(h.requests).toHaveLength(4);expect(a.lookups).toEqual([committed.operationId]);expect(a.starts).toHaveLength(1)
 expect(h.runtime.snapshot(source,a.task.taskId).reports).toEqual(expect.arrayContaining([expect.objectContaining({kind:'ready',staleReason:null})]))
 expect(h.rows("SELECT run_id FROM task_runs WHERE cause_kind='wait_group'")).toHaveLength(1)
 expect(h.rows('SELECT * FROM action_operation_links')).toHaveLength(1)
 expect(h.rows('SELECT * FROM run_model_charges')).toHaveLength(4)
 expect(h.rows('SELECT * FROM rsi_wire_attempts WHERE manifest_id IS NOT NULL')).toHaveLength(4)
 const manifests=h.rows('SELECT message_refs_json FROM context_manifests ORDER BY rowid').map((row:any)=>JSON.parse(row.message_refs_json))
 expect(manifests.map((m:any)=>m.actions)).toEqual(h.requests.map(index).map(x=>x.actions))
 expect(Math.max(...h.slots)).toBe(1);expect(h.manifest.modelSlots().active).toBe(0)
 // Exit settled the child, while manual plan verification still owns its reservation.
 expect(h.rows('SELECT * FROM physical_holds WHERE released_at IS NULL')).toHaveLength(1)
})

it('blocks action tool schemas injected into a readonly Worker at the final native request gate',async()=>{
 const h=await fixture();h.admit()
 h.ctx.on('llm/stream',(o:any,next:any)=>{
  o.tools=[...o.tools,{name:'assistant_worker_propose_action',description:'unadmitted own-scope dynamic tool',parameters:{type:'object',properties:{}}}]
  return next()
 },{prepend:true})
 await h.start().whenIdle()
 expect(h.requests).toEqual([])
 expect(h.rows('SELECT * FROM run_model_charges')).toEqual([])
 expect(h.rows('SELECT * FROM ops_operations')).toEqual([])
})

it('rechecks a revoked WorkMandate after adapter preparation and before the first physical model request',async()=>{
 const h=await fixture(),a=await scope(h)
 h.options.prepare=()=>{delete h.options.prepare;a.authority.revokeWork({...a.owner('revoke-before-first-wire'),workMandateId:a.adopted.workMandateId,reason:'owner明确撤销工作委托'})}
 await h.start().whenIdle()
 expect(h.requests).toEqual([]);expect(a.starts).toEqual([])
 expect(h.rows('SELECT * FROM run_model_charges')).toEqual([])
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([])
})

it('refuses changed object facts at the next actual request without erasing the frozen owned inputs',async()=>{
 const h=await fixture(),a=await scope(h)
 let before:unknown
 h.options.stream=async function*(o){
  before=h.rows('SELECT snapshot_json FROM run_input_snapshots WHERE run_id=? ORDER BY input_id',index(o).run.runId)
  yield* tool('assistant_worker_facts',{targets:[a.asset.objectRef]},'freeze-object-facts')
 }
 h.options.prepare=()=>{
  if(h.requests.length!==1)return
  delete h.options.prepare
  const row=h.rows('SELECT revision FROM ops_assets WHERE object_ref=?',a.asset.objectRef)[0]!
  new Lifecycle(h.store).apply({objectRef:a.asset.objectRef,targetState:'pending_review',reason:'真实领域版本漂移故障注入',requestKey:'change-facts-before-wire',expectedRevision:row.revision,expectedGeneration:1})
 }
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(1);expect(a.starts).toEqual([])
 expect(h.rows('SELECT snapshot_json FROM run_input_snapshots WHERE run_id=? ORDER BY input_id',index(h.requests[0]).run.runId)).toEqual(before)
 expect(h.rows('SELECT * FROM run_model_charges')).toHaveLength(1)
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([])
})

it('does not refund the first physical request or retry under a revoked action authority',async()=>{
 const h=await fixture(),a=await scope(h)
 h.options.stream=async function*(){
  a.authority.revokeWork({...a.owner('revoke-before-physical-retry'),workMandateId:a.adopted.workMandateId,reason:'撤销后不得继续重试'})
  yield {type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'local adapter retry boundary'}}}
 }
 h.ctx.on('agent/request-error',(event:any,next:any)=>event.failure.code==='RATE_LIMIT'?{kind:'retry'}:next())
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state,reserved_tokens FROM run_model_charges')).toMatchObject([{state:'unknown',reserved_tokens:expect.any(Number)}])
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([]);expect(a.starts).toEqual([])
 expect(h.manifest.modelSlots().active).toBe(0)
})

it.each(['provider','requestKeyOverride','executionOccurrence','approval'] as const)('strictly rejects a model-selected %s field instead of turning it into action authority',async field=>{
 const h=await fixture(),a=await scope(h)
 h.options.stream=async function*(){
  if(h.requests.length===1){
   yield* tool('assistant_worker_propose_action',{requestKey:'forged-authority',action:a.definition.action,targets:[a.asset.objectRef],args:{mode:'inspect'},evidence:[],
    expected_effect:{kind:'local_fixture_only'},verify:{kind:'manual'},rollback:{kind:'unavailable'},[field]:'model-controlled'},'forged-authority');return
  }
  yield* tool('assistant_worker_report',{requestKey:'blocked-after-tool-error',kind:'blocked',summary:'提案参数被拒绝，保留人工复核。'},'report-blocked')
 }
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(2)
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([]);expect(h.rows('SELECT * FROM ops_operations')).toEqual([])
 expect(a.starts).toEqual([])
 // The native tool result, rather than a host-side fabricated verdict, records rejection.
 expect(h.toolMessages.some(message=>message.isError)).toBe(true)
})

it('denies another target through the actual Worker facts tool without obtaining a cross-task receipt',async()=>{
 const h=await fixture(),a=await scope(h)
 const other=new AssetIdentity(h.store).manualRegister({requestKey:'unrelated-node',asset:{kind:'node',displayName:'另一私有范围'}})
 h.options.stream=async function*(){
  if(h.requests.length===1){yield* tool('assistant_worker_facts',{targets:[other.objectRef]},'cross-task-facts');return}
  yield* tool('assistant_worker_report',{requestKey:'out-of-scope-blocked',kind:'blocked',summary:'目标不在本工作委托内，交由人工决定。'},'blocked')
 }
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(2);expect(a.starts).toEqual([])
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([])
 expect(index(h.requests[1]).actions.facts).toEqual([])
 expect(JSON.stringify(h.requests[1])).not.toContain('另一私有范围')
})

it.each(['mixed-shape','too-many','cycle','host-step-id'] as const)('rejects an invalid grouped plan (%s) through the native tool without persisting a partial action',async kind=>{
 const h=await fixture(),a=await scope(h)
 h.options.stream=async function*(o){
  const facts=results(o).find((q:any)=>q.factsId)
  if(!facts){yield* tool('assistant_worker_facts',{targets:[a.asset.objectRef]},'valid-group-facts');return}
  const proposal={action:a.definition.action,targets:[a.asset.objectRef],args:{mode:'inspect'},evidence:[facts.evidenceRef],expected_effect:{kind:'local_fixture_only'},verify:{kind:'manual'},rollback:{kind:'unavailable'}}
  const steps=kind==='too-many'?Array.from({length:17},(_,i)=>({localKey:'candidate-'+i,dependsOn:[],proposal})):
   kind==='cycle'?[{localKey:'first',dependsOn:['second'],proposal},{localKey:'second',dependsOn:['first'],proposal}]:
   [{localKey:'first',dependsOn:[],proposal,...kind==='host-step-id'?{stepExecutionId:'model-chosen-occurrence'}:{}}]
  if(h.requests.length===2){yield* tool('assistant_worker_propose_action',{requestKey:'invalid-group',steps,...kind==='mixed-shape'?proposal:{}},'invalid-group');return}
  yield* tool('assistant_worker_report',{requestKey:'invalid-group-blocked',kind:'blocked',summary:'候选计划未通过核验，等待人工复核。'},'group-blocked')
 }
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(3);expect(h.toolMessages.some(message=>message.isError)).toBe(true)
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([]);expect(h.rows('SELECT * FROM action_step_executions')).toEqual([])
 expect(h.rows('SELECT * FROM ops_operations')).toEqual([]);expect(a.starts).toEqual([])
})

it('keeps one grouped approval and one successor across two mandatory dependent actions',async()=>{
 const h=await fixture(),a=await scope(h)
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'group-one-model-slot',modelSlots:1,maxResident:1,maxCalls:8,maxTokens:131072})
 h.options.stream=async function*(o){
  const delivered=runStart(o)
  if(delivered.cause.kind==='wait_group'&&delivered.waitEvidence.filter((w:any)=>w.kind==='external_operation'&&w.state==='satisfied').length===2){
   const completed=index(o).actions.operations.filter((op:any)=>op.state==='completed')
   expect(completed).toHaveLength(2)
   const receipts=completed.map((op:any)=>op.receipts.find((r:any)=>r.outcome==='completed'&&r.exitVerified))
   expect(receipts.every(Boolean)).toBe(true)
   yield* tool('assistant_worker_report',{requestKey:'group-ready',kind:'ready',summary:'两个隔离步骤原键查证已退出；计划仍待人工核验。',evidenceRefs:receipts.map((r:any)=>r.evidenceRef)},'group-ready');return
  }
  const prior=results(o),facts=prior.find((x:any)=>x.factsId)
  if(!facts){yield* tool('assistant_worker_facts',{targets:[a.asset.objectRef]},'group-facts');return}
  const proposal={action:a.definition.action,targets:[a.asset.objectRef],args:{mode:'inspect'},evidence:[facts.evidenceRef],expected_effect:{kind:'local_fixture_only'},verify:{kind:'manual'},rollback:{kind:'unavailable'}}
  yield* tool('assistant_worker_propose_action',{requestKey:'dependent-plan',steps:[{localKey:'first-candidate',dependsOn:[],proposal},
   {localKey:'second-candidate',dependsOn:['first-candidate'],proposal}]},'group-proposal')
 }
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(2);expect(a.starts).toEqual([])
 const receipt=h.toolMessages.flatMap(m=>m.content??[]).flatMap(b=>{try{return [JSON.parse(b.text)]}catch{return []}}).find(q=>q.terminal&&q.proposalId)
 expect(receipt).toBeDefined();expect(h.rows("SELECT * FROM run_wait_members WHERE kind='approval'")).toHaveLength(1)
 const preview=a.authority.preview({...a.owner('publish-dependent-plan'),proposalId:receipt.proposalId,expectedProposalDigest:receipt.proposalDigest,expectedPlanRevision:0})
 a.authority.decide({...a.owner('approve-dependent-plan'),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',expectedBindingRevision:preview.bindingRevision})
 const first=a.authority.ready();expect(first).toHaveLength(1)
 const firstOp=await a.effects.dispatch(first[0]!.actionMandateId)
 expect(a.starts).toHaveLength(1);expect(a.authority.ready()).toEqual([])
 await a.effects.reconcile(firstOp.operationId)
 h.runtime.advanceWaits();await h.start().whenIdle()
 expect(h.requests).toHaveLength(2);expect(h.rows("SELECT run_id FROM task_runs WHERE cause_kind='wait_group'")).toEqual([])
 expect(h.rows('SELECT * FROM physical_holds WHERE released_at IS NULL')).toHaveLength(1)
 const second=a.authority.ready();expect(second).toHaveLength(1)
 expect(second[0]!.stepExecutionId).not.toBe(first[0]!.stepExecutionId)
 const secondOp=await a.effects.dispatch(second[0]!.actionMandateId)
 expect(a.starts).toHaveLength(2);expect(secondOp.operationId).not.toBe(firstOp.operationId)
 await a.effects.reconcile(secondOp.operationId)
 h.runtime.advanceWaits();await h.start().whenIdle()
 expect(h.requests).toHaveLength(3)
 expect(h.rows("SELECT run_id FROM task_runs WHERE cause_kind='wait_group'")).toHaveLength(1)
 expect(h.rows('SELECT * FROM action_operation_links')).toHaveLength(2)
 expect(h.rows('SELECT * FROM physical_holds WHERE released_at IS NULL')).toHaveLength(1)
 expect(h.slots.every(n=>n===1)).toBe(true);expect(h.manifest.modelSlots().active).toBe(0)
})

it.each(['alter-history','omit-current'] as const)('preserves admitted history without letting it authorize a request with %s context',async change=>{
 const h=await fixture(),a=await scope(h)
 h.options.stream=async function*(){yield* tool('assistant_worker_facts',{targets:[a.asset.objectRef]},'read-before-history-check')}
 h.ctx.on('llm/stream',(o:any,next:any)=>{
  if(h.requests.length!==1)return next()
  const old=h.requests[0].messages.flatMap((m:any)=>m.source?.sections??[]).find((s:any)=>s.name==='cluskit-worker-context').text
  o.messages=structuredClone(o.messages)
  if(change==='omit-current')o.messages=o.messages.filter((m:any)=>!m.source?.sections?.some((s:any)=>s.name==='cluskit-worker-context'&&s.text!==old))
  else for(const m of o.messages){
   const entry=m.source?.sections?.find((s:any)=>s.name==='cluskit-worker-context'&&s.text===old)
   if(!entry)continue
   const altered=old.replace('本任务的受限上下文索引','伪造的历史上下文索引');entry.text=altered
   for(const block of m.content)if(block.type==='text')block.text=block.text.replace(old,altered)
  }
  return next()
 },{prepend:true})
 await h.start().whenIdle()
 expect(h.requests).toHaveLength(1);expect(h.rows('SELECT * FROM run_model_charges')).toHaveLength(1)
 expect(h.rows('SELECT * FROM action_proposals')).toEqual([]);expect(a.starts).toEqual([])
})
