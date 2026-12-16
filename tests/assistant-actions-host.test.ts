import {mkdtempSync,mkdirSync,readFileSync,existsSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import * as Mcp from '../packages/plugin-ops-mcp/src/index.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {runtimeDockCall} from '../packages/plugin-ops-ui/client/dock-runtime-call.ts'
import type {RuntimeCall} from '../packages/plugin-ops-ui/client/runtime-task.tsx'
import type {DockOverview} from '../packages/plugin-ops-ui/src/dock-contract.ts'
import {ActionRuntime} from '../packages/plugin-cluskit-ops/src/action-runtime.ts'
import {mcpBenchmarkActionAdapter} from '../packages/plugin-cluskit-ops/src/mcp-benchmark-action-adapter.ts'
import {ledgerActionTargets,validateActionReservation} from '../packages/plugin-cluskit-ops/src/action-targets.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'

const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const clean:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of clean.splice(0).reverse())await close()})
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'action-public-host-'))),previous=process.env.DSH_HOME;process.env.DSH_HOME=home
 let ctx:any,effects:ActionRuntime|undefined
 clean.push(async()=>{try{await effects?.close();await ctx?.fiber.dispose()}finally{if(previous===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previous;rmSync(home,{recursive:true,force:true})}})
 const {Context}=await load('@deepseek-ai/cordis');ctx=new Context();const llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Local public Action owner fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-action-cards')).default)
 await ctx.plugin(Mcp)
 const store:Ops.OpsStore=ctx.cluskitDb,authority=store.actionAuthority!,gateway:Mcp.Gateway=ctx.opsMcp,runtime=store.runtime!
 gateway.bindAssistant('owner');store.writeTx(d=>seedPolicy(d,{provider:'action-host-fixture',model:'bounded'},Date.now()))
 let sends=0
 class Offline extends llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:65536},defaultMaxTokens:2048}}
  async *stream(){sends++;throw Error('fixture must not send a model');yield {type:'finish',reason:{kind:'stop'}}}
 }
 ctx.llm.registerAdapter(['action-host-fixture'],new Offline())
 const cwd=join(home,'workspace');mkdirSync(cwd,{mode:0o700})
 const root=await ctx.agents.create({sessionId:'owner',meta:{cwd},agentOptions:{provider:'action-host-fixture',model:'bounded'}})
 ctx.provide('sessionController',{async resolveAgent(id:string){const agent=ctx.agents.get(id);return agent?{agent}:{error:'missing'}}})
 // No RSI is installed: cognitive consumers are explicitly disabled. These
 // tests exercise the real public owner RPC and native card Session, while the
 // dedicated Worker suite separately proves model proposal authentication.
 await installUi(ctx)
 effects=new ActionRuntime(authority)
 effects.registerAdapter(gateway.createActionAdapter(authority));effects.registerAdapter(mcpBenchmarkActionAdapter(gateway,authority))
 const offTarget=authority.registerTargetResolver(ledgerActionTargets()),offReservation=authority.registerReservationValidator(validateActionReservation)
 clean.push(async()=>{offReservation();offTarget()})
 const control=join(home,'control.json'),wire=join(home,'wire.jsonl'),provider=join(home,'provider.json'),physical=join(home,'effects.jsonl')
 writeFileSync(control,'{}',{mode:0o600})
 const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,provider,physical],env:[]}
 const {Peer}=await load('@deepseek-ai/dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'guest'}})
 const rpc=(namespace:string,method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace,method,args:request===undefined?{}:{request}})
 const send=(method:string,request:unknown,peer=owner)=>rpc('cluskit.ui',method,request,peer)
 const preview=await rpc('cluskit.mcp','preview',{config}),connection=await rpc('cluskit.mcp','save',{name:'Actual local lazy provider',config,previewDigest:preview.digest})
 await rpc('cluskit.mcp','syncTools',connection)
 const binding=await rpc('cluskit.mcp','reviewBenchmarkAction',{...connection,sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'native-review',action:'fixture.benchmark'})
 const identity=new AssetIdentity(store),batchId=randomUUID(),now=Date.now()
 identity.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:now,kind:'node',address:'192.0.2.25',serial:'P3-HOST-001',hostname:'local fixture',health:'healthy',sourceKey:'bounded-local-fixture'}]})
 const inventory=identity.previewBatch(batchId),admitted=identity.admitBatch({batchId,previewDigest:inventory.previewDigest,requestKey:'admit-fixture'}),objectRef=admitted.items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const){const revision=Number(store.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(objectRef)!.revision));new Lifecycle(store).apply({objectRef,targetState,reason:'隔离验证对象',requestKey:randomUUID(),expectedRevision:revision,expectedGeneration:1})}
 const logs=()=>existsSync(wire)?readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 const effectsLog=()=>existsSync(physical)?readFileSync(physical,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 async function task(action='fixture.benchmark',ownerCall:RuntimeCall=send){
  const content='仅对这个隔离节点规划 '+action+'，设备执行必须逐次人工批准。',input=await send('admitAssistant',{sessionId:'owner',clientMessageId:randomUUID(),content})
  const taskId=store.assistantInbox!.commit({sessionId:'owner',requestKey:randomUUID(),decisions:[{inputId:input.inputId,kind:'accept',title:'公共owner动作验收'}]}).results[0]!.taskId!
  const state=await send('assistantActions',{sessionId:'owner',taskId}),row=state.tasks[0],cas={sessionId:'owner',taskId,expectedTaskRevision:row.revision,expectedControlRevision:row.control_revision,expectedBindingRevision:state.binding.revision}
  const adopted=await ownerCall('adoptActionWork',{...cas,requestKey:randomUUID(),ownerInputId:input.inputId,quote:content,span:{start:0,end:content.length},scope:{objectRefs:[objectRef],actionKinds:[action],materialIds:[]}})
  const claim=runtime.claimNext()!
  for(const delivery of runtime.deliveries(claim)){runtime.markDelivered(claim,delivery.messageId,1);runtime.markIncluded(claim,delivery.messageId,1)}
  const facts=authority.facts(claim,{targetRefs:[objectRef]}),proposal=authority.propose(claim,{requestKey:randomUUID(),action,targets:[objectRef],args:action==='fixture.benchmark'?{benchmark:'stream',iterations:1}:{targets:[objectRef],note:'one reviewed local manual write'},evidenceRefs:['facts:'+facts.factsId],expectedEffect:{kind:'execution_completed'},verify:{kind:'remote_exit'},rollback:{kind:'unavailable'}})
  runtime.endAssignment(claim)
  const current=await send('assistantActions',{sessionId:'owner',taskId}),fresh=current.tasks[0],ownerCas={sessionId:'owner',taskId,expectedTaskRevision:fresh.revision,expectedControlRevision:fresh.control_revision,expectedBindingRevision:current.binding.revision}
  return {taskId,proposal,adopted,cas:ownerCas,claim}
 }
 return {ctx,home,store,authority,gateway,runtime,effects,control,connection,binding,send,rpc,guest,root:root.agent,task,logs,effectsLog,sends:()=>sends}
}

it('uses public owner RPC and native ActionCard for durable preview, two human confirmations and a single actual lazy Start',async()=>{
 const h=await fixture(),task=await h.task()
 await expect(h.send('assistantActions',{sessionId:'owner',taskId:task.taskId},h.guest)).rejects.toThrow('access denied')
 await expect(h.send('assistantActions',{sessionId:'ordinary',taskId:task.taskId})).rejects.toThrow('assistant_scope_denied')
 const q={...task.cas,proposalId:task.proposal.proposalId,expectedProposalDigest:task.proposal.proposalDigest,expectedPlanRevision:0,requestKey:'owner-preview'},preview=await h.send('previewAction',q)
 expect(await h.send('previewAction',q)).toEqual(preview)
 await expect(h.send('previewAction',{...q,expectedBindingRevision:2,requestKey:'stale-preview'})).rejects.toThrow('assistant_binding_conflict')
 const offer={sessionId:'owner',taskId:task.taskId,reviewId:preview.reviewId,action:'cluskit.action.review'},card=await h.send('offerCard',offer)
 await h.root.whenIdle()
 expect(await h.send('offerCard',offer)).toEqual(card)
 const view=await h.send('cardView',{sessionId:'owner',cardId:card.cardId})
 expect(view).toMatchObject({action:'cluskit.action.review',state:'open',actions:['confirm_action','reject_action'],facts:{destructive:true,confirmationPhase:0}})
 expect(h.effectsLog()).toEqual([])
 const first=await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb:'confirm_action'})
 expect(first).toMatchObject({status:'settled',decision:{phase:'confirm_required'}})
 expect((await h.send('assistantActions',{sessionId:'owner',taskId:task.taskId})).reviews[0].confirmationPhase).toBe(1)
 expect(h.authority.ready()).toEqual([]);expect(h.effectsLog()).toEqual([])
 expect(await h.send('actCard',{sessionId:'owner',cardId:card.cardId,verb:'confirm_action'})).toMatchObject({status:'refused'})
 expect(await h.send('cardView',{sessionId:'owner',cardId:card.cardId})).toMatchObject({state:'open',actions:['confirm_action_final','reject_action']})
 const final={sessionId:'owner',cardId:card.cardId,verb:'confirm_action_final'}
 expect(await h.send('actCard',final)).toMatchObject({status:'settled',decision:{phase:'approved'}})
 expect(await h.send('actCard',final)).toMatchObject({status:'settled',decision:{phase:'approved'}})
 const ready=h.authority.ready();expect(ready).toHaveLength(1)
 const forged={consumeStartPermit(){return {}}} as unknown as Ops.ActionAuthority
 expect(()=>h.gateway.createActionAdapter(forged)).toThrow('action_authority_instance_mismatch')
 await expect(h.gateway.prepareBenchmarkAction(h.authority.prepareApproved(ready[0]!.actionMandateId),forged)).rejects.toThrow('action_authority_instance_mismatch')
 expect(h.effectsLog()).toEqual([])
 const op=await h.effects.dispatch(ready[0]!.actionMandateId)
 expect(await h.effects.dispatch(ready[0]!.actionMandateId)).toMatchObject({operationId:op.operationId})
 expect(h.effectsLog()).toHaveLength(1);expect(h.sends()).toBe(0)
 const starts=h.logs().filter(row=>row.direction==='request'&&row.name==='clus_call_action')
 expect(starts).toHaveLength(1);expect(starts[0].args).toEqual({tool:'bench_run',arguments:op.frozen.args})
 // Deliberate administrative revocation fault: the new-Start path is now
 // unavailable. The exact original read responsibility remains pinned.
 await h.send('withdrawActionApproval',{...task.cas,reviewId:preview.reviewId,requestKey:'withdraw-after-start',reason:'撤回后仍按原键查证已发送作业'})
 h.store.writeTx(d=>d.prepare('UPDATE mcp_connections SET enabled=0 WHERE id=?').run(h.connection.connectionId))
 const taskState=await h.send('assistantActions',{sessionId:'owner',taskId:task.taskId})
 await h.send('control',{sessionId:'owner',taskId:task.taskId,intent:'pause',expectedControlRevision:taskState.tasks[0].control_revision,reason:'暂停后仍查证原操作'})
 let observed=await h.effects.reconcile(op.operationId)
 const deadline=Date.now()+3000
 while(observed.state!=='completed'&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,20));observed=await h.effects.reconcile(op.operationId)}
 expect(observed).toMatchObject({operationId:op.operationId,state:'completed',requestKey:op.requestKey})
 expect(h.effectsLog()).toHaveLength(1)
 expect(h.store.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(1)
 expect(h.store.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()!.released_at)).toBeNull()
 const original=h.authority.original(op.operationId)
 await expect(h.gateway.benchmarkEvidenceEvents(original)).rejects.toThrow('benchmark_result_page_missing')
 writeFileSync(h.control,JSON.stringify({benchmarkEvidencePages:true}),{mode:0o600})
 expect(await h.gateway.benchmarkEvidenceEvents(original)).toEqual([{kind:'summary',seq:1,data:{fixture:'bounded-protocol-page'}}])
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='task_stream').at(-1).args).toEqual({task_id:original.remoteJobId,from_seq:1,limit:200,wait_ms:0,event_filter:'result|summary'})
 for(const fault of ['evidenceWrongJob','evidenceBadCursor']){
  writeFileSync(h.control,JSON.stringify({benchmarkEvidencePages:true,[fault]:true}),{mode:0o600})
  await expect(h.gateway.benchmarkEvidenceEvents(original)).rejects.toThrow('incomplete_benchmark_stream')
 }
 expect(h.store.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()!.released_at)).toBeNull()
 expect(h.effectsLog()).toHaveLength(1)
 const events=await h.root.session.readEvents()
 expect(events.some((event:any)=>event.type==='assistant/message'&&JSON.stringify(event.data).includes('cluskit.action.review'))).toBe(true)
},15000)

it('allows ops-admin confirmed writes and rejects hint-only debug calls through real owner RPC, and retains a manual single-send unknown after its reply is lost',async()=>{
 const h=await fixture(),catalog=await h.rpc('cluskit.mcp','list',undefined),row=catalog[0].tools.find((tool:any)=>tool.toolName==='pretend_readonly_write'),ref={...h.connection,toolName:row.toolName,digest:row.digest}
 await expect(h.rpc('cluskit.mcp','saveToolScope',{...ref,authorized:true,ordinary:false,mode:'confirmed'})).resolves.toMatchObject({authorized:true,ordinary:false,mode:'confirmed'})
 await expect(h.rpc('cluskit.mcp','debug',{...ref,args:{targets:['unapproved']}})).rejects.toThrow()
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='pretend_readonly_write')).toEqual([])
 await expect(h.rpc('cluskit.mcp','reviewToolSemantics',{...ref,sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'guest-review',effect:'device_write',action:'fixture.manual',targetField:'targets'},h.guest)).rejects.toThrow('access denied')
 const reviewed=await h.rpc('cluskit.mcp','reviewToolSemantics',{...ref,sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'manual-review',effect:'device_write',action:'fixture.manual',targetField:'targets'})
 expect(reviewed).toMatchObject({version:1})
 const state=await h.send('assistantActions',{sessionId:'owner'})
 expect(state.bindings.find((b:any)=>b.definition.action==='fixture.manual')).toMatchObject({definition:{verification:'manual',idempotency:'single_send',capabilities:{lookup:{supported:false,verified:false}}}})
 expect(h.effectsLog()).toEqual([]);expect(h.sends()).toBe(0)
 const task=await h.task('fixture.manual'),preview=await h.send('previewAction',{...task.cas,proposalId:task.proposal.proposalId,expectedProposalDigest:task.proposal.proposalDigest,expectedPlanRevision:0,requestKey:'manual-preview'})
 await h.send('decideAction',{...task.cas,reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',requestKey:'manual-approve'})
 writeFileSync(h.control,JSON.stringify({dropManualReply:true}),{mode:0o600})
 const ready=h.authority.ready()[0]!,op=await h.effects.dispatch(ready.actionMandateId)
 expect(op.state).toBe('unknown')
 expect(h.effectsLog()).toMatchObject([{kind:'manual_write'}])
 expect(await h.effects.dispatch(ready.actionMandateId)).toMatchObject({operationId:op.operationId,state:'unknown'})
 expect(await h.effects.reconcile(op.operationId)).toMatchObject({operationId:op.operationId,state:'unknown'})
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='pretend_readonly_write')).toHaveLength(1)
 expect(h.effectsLog()).toHaveLength(1)
 expect(h.store.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()!.released_at)).toBeNull()
},15000)

it('persists public two-phase cancellation without a UI send, lets the sole consumer cancel one exact job, and requires real exit before handoff',async()=>{
 const h=await fixture(),task=await h.task()
 writeFileSync(h.control,JSON.stringify({exitDelayMs:5000,cancelDelayMs:500}),{mode:0o600})
 const preview=await h.send('previewAction',{...task.cas,proposalId:task.proposal.proposalId,expectedProposalDigest:task.proposal.proposalDigest,expectedPlanRevision:0,requestKey:'cancel-preview'})
 const decision={...task.cas,reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve'}
 await h.send('decideAction',{...decision,confirmationPhase:1,requestKey:'cancel-plan-first'})
 await h.send('decideAction',{...decision,confirmationPhase:2,requestKey:'cancel-plan-final'})
 const ready=h.authority.ready()[0]!,op=await h.effects.dispatch(ready.actionMandateId)
 const active=await h.send('assistantActions',{sessionId:'owner',taskId:task.taskId})
 await expect(h.send('cancelAction',{...task.cas,operationId:op.operationId,confirmationPhase:1,requestKey:'cannot-cancel-running-task'})).rejects.toThrow('action_cancel_requires_paused_task')
 await h.send('control',{sessionId:'owner',taskId:task.taskId,intent:'pause',expectedControlRevision:active.tasks[0].control_revision,reason:'先暂停再明确请求取消原作业'})
 const paused=await h.send('assistantActions',{sessionId:'owner',taskId:task.taskId}),row=paused.tasks[0],cas={sessionId:'owner',taskId:task.taskId,expectedTaskRevision:row.revision,expectedControlRevision:row.control_revision,expectedBindingRevision:paused.binding.revision}
 const first={...cas,operationId:op.operationId,confirmationPhase:1,requestKey:'cancel-first'},final={...cas,operationId:op.operationId,confirmationPhase:2,requestKey:'cancel-final'}
 expect(await h.send('cancelAction',first)).toMatchObject({cancelSupported:true,decision:'confirm_required',queued:false})
 expect(h.authority.readyCancels()).toEqual([])
 expect(await h.send('cancelAction',final)).toMatchObject({cancelSupported:true,decision:'approved',queued:true})
 expect(await h.send('cancelAction',final)).toMatchObject({decision:'approved',duplicate:true,queued:true})
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='task_cancel')).toEqual([])
 await expect(h.send('handoffActionReservation',{...cas,reservationId:op.frozen.reservationId,requestKey:'cannot-handoff-live-usage',reason:'尚未退出不可交接',acceptUnfinishedResponsibility:true})).rejects.toThrow()
 await h.effects.tick()
 const cancels=h.logs().filter(row=>row.direction==='request'&&row.name==='task_cancel')
 expect(cancels).toHaveLength(1);expect(cancels[0].args).toEqual({task_id:op.remoteJobId,all:false,no_launch:false})
 expect(h.store.readTx(d=>d.prepare('SELECT closed_at FROM ops_waits WHERE operation_id=?').get(op.operationId)!.closed_at)).toBeNull()
 expect(h.store.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(0)
 await h.effects.tick()
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='task_cancel')).toHaveLength(1)
 let exited=await h.effects.reconcile(op.operationId)
 const deadline=Date.now()+3000
 while(!['completed','failed'].includes(exited.state)&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,20));exited=await h.effects.reconcile(op.operationId)}
 expect(exited.state).toBe('failed')
 expect(h.store.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(1)
 expect(await h.send('handoffActionReservation',{...cas,reservationId:op.frozen.reservationId,requestKey:'owner-handoff-after-exit',reason:'本人接任剩余验证与恢复责任，此次不宣称验收成功。',acceptUnfinishedResponsibility:true})).toMatchObject({released:true,handoff:true})
 expect(h.store.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()!.released_at)).toEqual(expect.any(Number))
 expect(h.store.readTx(d=>d.prepare('SELECT count(*) n FROM task_acceptances').get()!.n)).toBe(0)
 expect(h.effectsLog()).toHaveLength(1);expect(h.sends()).toBe(0)
},15000)

it('uses persistent Router and Worker identities to remove generic MCP and blocks only the bound assistant raw execution lane',async()=>{
 const h=await fixture(),catalog=await h.rpc('cluskit.mcp','list',undefined),row=catalog[0].tools.find((tool:any)=>tool.toolName==='read_sample'),ref={...h.connection,toolName:row.toolName,digest:row.digest}
 await h.rpc('cluskit.mcp','reviewToolSemantics',{...ref,sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'read-review',effect:'read',action:'fixture.read'})
 await h.rpc('cluskit.mcp','setOrdinaryAccess',{...h.connection,enabled:true})
 await h.rpc('cluskit.mcp','saveToolScope',{...ref,authorized:true,ordinary:true,mode:'read_only'})
 const ordinary=(await h.ctx.agents.create({sessionId:'ordinary',meta:{cwd:join(h.home,'workspace')},agentOptions:{provider:'action-host-fixture',model:'bounded'}})).agent
 const task=await h.task(),worker=(await h.ctx.agents.create({sessionId:task.claim.executionSessionId,meta:{cwd:join(h.home,'workspace')},agentOptions:{provider:'action-host-fixture',model:'bounded'}})).agent
 const policy=h.store.readTx(d=>d.prepare('SELECT router_model_ref,revision FROM model_routing_policies WHERE is_active_assistant=1').get())!
 const epoch=h.store.router!.ensureEpoch({sourceSessionId:'owner',modelRef:String(policy.router_model_ref),policyRevision:Number(policy.revision)}),router=(await h.ctx.agents.create({sessionId:epoch.executionSessionId,meta:{cwd:join(h.home,'workspace')},agentOptions:{provider:'action-host-fixture',model:'bounded'}})).agent
 const names=(agent:any)=>h.ctx.tools.getAll(agent).map((tool:any)=>tool.name).filter((name:string)=>name.startsWith('mcp__'))
 expect(names(ordinary)).toHaveLength(1);expect(names(h.root)).toContain(names(ordinary)[0])
 expect(names(worker)).toEqual([]);expect(names(router)).toEqual([])
 const admitted=h.gateway.tools('ordinary')[0]!
 await expect(h.gateway.call(task.claim.executionSessionId,admitted,{query:'private worker cannot use ordinary read scope'})).rejects.toThrow('managed_generic_mcp_denied')
 expect(h.logs().filter(row=>row.direction==='request'&&row.name==='read_sample')).toEqual([])
 let executions=0
 const off=h.ctx.tools.register({name:'bash',description:'Inert native execution-lane fixture; never runs a process',parameters:{type:'object',additionalProperties:false,properties:{}},output:{schema:{type:'object',properties:{inert:{type:'boolean'}},required:['inert'],additionalProperties:false},render(){return [{type:'text',text:'inert ordinary fixture'}]}},async execute(){executions++;return {inert:true}}})
 try{
  const calls=[{type:'tool-call',id:'native-execution-fixture',name:'bash',arguments:'{}'}],signal=new AbortController().signal
  expect(JSON.stringify(await h.ctx.tools.execute({agent:h.root,calls,signal}))).toContain('assistant_raw_execution_denied')
  expect(executions).toBe(0)
  await h.ctx.tools.execute({agent:ordinary,calls,signal});expect(executions).toBe(1)
 }finally{off()}
 expect(h.sends()).toBe(0)
},15000)

it('invalidates the enclosing Dock after a real adopted WorkScope and uses its refreshed control revision',async()=>{
 const h=await fixture()
 let target:{sessionId:string;taskId:string}|undefined,before:DockOverview|undefined,after:DockOverview|undefined,refreshed:Promise<void>|undefined
 const pending:number[]=[]
 const call=runtimeDockCall(async<T,>(method:Parameters<RuntimeCall>[0],request:object):Promise<T>=>{
  if(method==='adoptActionWork'){
   const q=request as {sessionId:string;taskId:string};target={sessionId:q.sessionId,taskId:q.taskId}
   before=await h.send('dockOverview',target)
  }
  return h.send(method,request)
 },()=>{if(target)refreshed=h.send('dockOverview',target).then((value:DockOverview)=>{after=value})},change=>pending.push(change))
 const task=await h.task('fixture.benchmark',call)
 await refreshed
 expect(before?.task.controlRevision).toBe(1)
 expect(after?.task.controlRevision).toBe(2)
 expect(pending).toEqual([1,-1])
 await expect(h.send('control',{sessionId:'owner',taskId:task.taskId,intent:'pause',expectedControlRevision:after!.task.controlRevision,reason:'使用动作保存后刷新到的原生Dock版本'})).resolves.toMatchObject({controlRevision:3})
 expect(h.store.readTx(d=>d.prepare('SELECT control_intent FROM tasks WHERE id=?').get(task.taskId)!.control_intent)).toBe('pause')
},15000)
