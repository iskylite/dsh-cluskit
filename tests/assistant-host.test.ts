import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {parseAssistantRoute,runAssistantRouter} from '../packages/plugin-ops-ui/src/assistant-admission.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,via=base)=>import(pathToFileURL(via.resolve(name)).href) as Promise<any>

function currentBatch(o:any){const message=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'));const data=JSON.parse(message.content[0].text);return data.frozenBatch??data}
async function* proposalChunks(decisions:any[]){const raw=JSON.stringify({decisions}),id='proposal-tool';yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name:'assistant_router_propose',argumentsDelta:raw};yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_propose',arguments:raw}};yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}}
async function host(router=false){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-assistant-host-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'assistant admission test'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 if(router){
  const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:['test-router','budget-router','generation-router','provenance-router','rpc-runtime-router']})
  const {registerWorker:_worker,...routerManifest}=manifest
  ctx.provide('rsiEval',{manifest:routerManifest})
 }
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection',createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)))
 const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
 const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
 ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const handle=await ctx.agents.create({sessionId:'assistant'})
 return {ctx,llm,send,guest,session:handle.agent.session,async close(){
  await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }}
}

it('admits through the real owner Typert API without a model, projects durably with fixed ids, and never prompts the native timeline',async()=>{
 const h=await host()
 try{
  const q={sessionId:'assistant',clientMessageId:'message-1',content:'检查 POD2 当前健康情况'}
  await expect(h.send('admitAssistant',q,h.guest)).rejects.toThrow()
  await expect(h.send('admitAssistant',{...q,isOwner:true})).rejects.toThrow()
  const receipt=await h.send('admitAssistant',q)
  expect(receipt).toMatchObject({state:'pending_route',duplicate:false})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(await h.send('admitAssistant',q)).toMatchObject({admissionId:receipt.admissionId,duplicate:true})
  await h.ctx.cluskitUi.admission.whenIdle()
  const timeline=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(timeline.items).toHaveLength(1)
  expect(timeline.items[0]).toMatchObject({kind:'input',content:q.content})
  expect(h.ctx.cluskitDb.assistantInbox.pending('assistant')).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  const events=await h.session.readEvents()
  expect(events.filter((e:any)=>e.type==='plugin:cluskit/assistant-output')).toHaveLength(1)
  expect(events.filter((e:any)=>['turn/start','user/message','assistant/message'].includes(e.type))).toHaveLength(0)
  expect(h.ctx.cluskitDb.assistantInbox.outbox('assistant')).toEqual([])
  await expect(h.send('assistantTimeline',{sessionId:'other'})).rejects.toThrow()
  await expect(h.send('assistantStreams',{sessionId:'assistant'},h.guest)).rejects.toThrow()
  await expect(h.send('assistantStreams',{sessionId:'other'})).rejects.toThrow()
  await expect(h.send('assistantStreams',{sessionId:'assistant',text:'伪造回复'})).rejects.toThrow()
  expect(await h.send('assistantStreams',{sessionId:'assistant'})).toEqual({cursor:expect.any(String),streams:[]})
  for(let i=0;i<45;i++)h.ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'bulk-'+i,content:'离线收件 '+i})
  // More than two outbox pages must drain without another input or model.
  await Promise.all([h.ctx.cluskitUi.admission.project('assistant'),h.ctx.cluskitUi.admission.project('assistant')])
  expect(h.ctx.cluskitDb.assistantInbox.outbox('assistant')).toEqual([])
  const page=await h.send('assistantTimeline',{sessionId:'assistant',limit:20})
  expect(page.items).toHaveLength(20)
  expect(page.items.at(-1).content).toBe('离线收件 44')
  expect((await h.session.readEvents()).filter((e:any)=>e.type==='plugin:cluskit/assistant-output')).toHaveLength(46)
  const unresolved=h.ctx.cluskitDb.assistantInbox.pending('assistant',1)[0]
  const attempt=h.ctx.cluskitDb.assistantInbox.beginRoute('assistant',[unresolved.inputId],'unavailable/model',0,{})
  const status=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(status.pendingCount).toBe(46)
  expect(status.unresolvedAttempts).toMatchObject([{attemptId:attempt.attemptId,state:'dispatch_unknown'}])
 }finally{await h.close()}
})

it('uses a real bounded Router Session, retains invalid replies for explicit retry, and applies stored results without another model send',async()=>{
 const h=await host(true),sent:any[]=[]
 let invalid=true
 class Adapter extends h.llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async *stream(o:any){
   sent.push(o)
   const data=currentBatch(o)
   if(!invalid){yield* proposalChunks(data.inputs.map((i:any)=>({inputId:i.inputId,intents:[{kind:'accept',quote:i.content,title:'POD2 健康检查',reply:'已创建待执行任务。'}]})));return}
   // Completed text now legitimately answers a single input. Interrupt
   // the response to exercise the same explicit recovery path.
   const raw='还没有说完'
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:raw}
   yield {type:'block-end',index:0,block:{type:'text',text:raw}};yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'max-tokens'}}
  }
 }
 try{
  h.ctx.llm.registerAdapter(['test-router'],new Adapter())
  h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'test-router',model:'flash'},Date.now()))
  await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'invalid-1',content:'检查POD2健康'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.assistantInbox.pending('assistant')).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  expect(sent[0].tools.map((t:any)=>t.name)).toEqual(expect.arrayContaining(['assistant_router_search','assistant_router_read','assistant_router_propose']))
  expect(currentBatch(sent[0]).inputs).toHaveLength(1)
  expect(sent[0].sessionId).toMatch(/^cluskit-router-/u)
  await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'invalid-1',content:'检查POD2健康'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(1) // receipt retry does not retry a failed cognitive batch
  const held=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(held.items.map((row:any)=>row.kind)).toEqual(['input'])
  expect(held.messageStates).toMatchObject([{root:held.items[0].inputId,phase:'deferred',reason:'truncated'}])
  // A previous build wrote this same decision as a synthetic reply. Restore
  // only that fixture in the test store. A later answer must not be hidden.
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare(`INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at)
   SELECT 'historical-status',session_id,?,'old-message','reply','任意旧提示，不得依赖字面值',created_at FROM assistant_decisions`).run(held.items[0].inputId))
  await h.ctx.cluskitUi.admission.project('assistant')
  const historical=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(historical.origins).toEqual([{root:held.items[0].inputId,source:'status',messageId:'old-message'}])
  expect(historical.items).toHaveLength(2)
  expect(sent).toHaveLength(1)
  invalid=false
  await h.send('retryAssistant',{sessionId:'assistant'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(2)
  const tasks=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT id,requirements,title FROM tasks').all())
  expect(tasks).toMatchObject([{requirements:'检查POD2健康',title:'POD2 健康检查'}])
  const recovered=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(recovered.messageStates).toEqual([])
  expect(recovered.origins).toHaveLength(2)
  expect(recovered.origins).toEqual(expect.arrayContaining([...historical.origins,expect.objectContaining({root:held.items[0].inputId,source:'receipt'})]))
  await h.send('retryAssistant',{sessionId:'assistant'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(2)
  const targeted=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'targeted',content:'只补充这个任务',taskId:tasks[0].id,expectedRevision:1,expectedControlRevision:1})
  expect(targeted.state).toBe('assigned')
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(2)
  // Simulate the precise crash point after the model result was saved and before commit.
  const stored=h.ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'stored',content:'另建一个检查任务'})
  const attempt=h.ctx.cluskitDb.assistantInbox.beginRoute('assistant',[stored.inputId],'test-router/flash',1,{})
  h.ctx.cluskitDb.assistantInbox.storeRouteResult(attempt.attemptId,JSON.stringify({decisions:[{inputId:stored.inputId,kind:'accept',title:'已存结果恢复'}]}))
  await h.send('retryAssistant',{sessionId:'assistant'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(2)
  // A stale client that still submits the retired native composer cannot
  // open a second untracked Router/model path alongside the new RPC.
  const assistant=h.ctx.agents.get('assistant')
  assistant.followup(h.llm.createUserMessage({content:[{type:'text',text:'旧入口不得重复判断'}],source:{kind:'user'}}))
  await assistant.whenIdle()
  expect(sent).toHaveLength(2)
  expect((await assistant.session.readEvents()).filter((e:any)=>e.type==='turn/end').at(-1)).toMatchObject({data:{reason:{kind:'blocked'}}})
 }finally{await h.close()}
})

it('rejects truncated/tool/unknown-input proposals and does not silently drop or invent batch inputs',async()=>{
 expect(()=>parseAssistantRoute('{"decisions":[]}', ['a'])).toThrow()
 expect(()=>parseAssistantRoute('{"decisions":[{"inputId":"other","kind":"accept","title":"x"}]}',['a'])).toThrow('assistant_router_input_mismatch')
 expect(()=>parseAssistantRoute('{"decisions":[{"inputId":"a","kind":"accept","title":"x","approved":true}]}',['a'])).toThrow()
 const llm:any={prepareCall:async()=>({config:{provider:'p',model:'m',maxTokens:4096},stream:async function*(){yield {type:'finish',reason:{kind:'max-tokens'}}}})}
 await expect(runAssistantRouter(llm,{provider:'p',model:'m'},'{}',new AbortController().signal,()=>{})).rejects.toThrow('assistant_router_incomplete')
})

it('exposes runtime limits and task records only to the owner, keeps followups on the new inbox, and rejects an unproved acceptance',async()=>{
 const h=await host(true)
 class Router extends h.llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async *stream(options:any){
   const input=currentBatch(options)
   yield* proposalChunks(input.inputs.map((item:any)=>({inputId:item.inputId,intents:[{kind:'accept',quote:item.content,title:'RPC执行记录核验'}]})))
  }
 }
 try{
  await expect(h.send('runtimeSettings',{sessionId:'assistant'},h.guest)).rejects.toThrow()
  await expect(h.send('runtimeSettings',{sessionId:'ordinary'})).rejects.toThrow('assistant_scope_denied')
  const initial=await h.send('runtimeSettings',{sessionId:'assistant'})
  const limits={sessionId:'assistant',expectedRevision:initial.revision,requestKey:'rpc-runtime-limits',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072}
  await expect(h.send('configureRuntime',limits,h.guest)).rejects.toThrow()
  const configured=await h.send('configureRuntime',limits)
  expect(configured).toMatchObject({modelSlots:1,maxResident:3,revision:initial.revision+1})
  expect(await h.send('configureRuntime',limits)).toEqual(configured)
  await expect(h.send('configureRuntime',{...limits,maxCalls:9})).rejects.toThrow('request_key_conflict')
  await expect(h.send('configureRuntime',{...limits,requestKey:'rpc-runtime-stale'})).rejects.toThrow('runtime_settings_conflict')
  await expect(h.send('configureRuntime',{...limits,requestKey:'rpc-runtime-extra',isOwner:true})).rejects.toThrow()
  h.ctx.llm.registerAdapter(['rpc-runtime-router'],new Router())
  h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'rpc-runtime-router',model:'flash'},Date.now()))
  const admission=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'rpc-runtime-task',content:'分析我提供的资料，生成一份只读报告。'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(h.ctx.cluskitDb.assistantInbox.get(admission.admissionId).state).toBe('handled')
  const taskId=(await h.send('state',{sessionId:'assistant'})).items[0].id
  expect(taskId).toBeTypeOf('string')
  const view=await h.send('runtimeTask',{sessionId:'assistant',taskId})
  expect(view.task).toMatchObject({taskId,status:'active',revision:1,controlRevision:1})
  expect(view.runs).toHaveLength(1)
  expect(view.runs[0]).toMatchObject({state:'queued',executionSessionId:null})
  await expect(h.send('runtimeTask',{sessionId:'assistant',taskId},h.guest)).rejects.toThrow()
  await expect(h.send('runtimeTask',{sessionId:'ordinary',taskId})).rejects.toThrow('assistant_scope_denied')
  const followup={sessionId:'assistant',taskId,requestKey:'rpc-runtime-followup',expectedRevision:1,expectedControlRevision:1,content:'报告保留分析边界。',materialIds:[]}
  expect(await h.send('submitFollowup',followup)).toMatchObject({state:'queued'})
  const counts=h.ctx.cluskitDb.readTx((tx:any)=>({
   inputs:tx.prepare('SELECT count(*) n FROM assistant_inputs WHERE task_id=?').get(taskId).n,
   oldFollowups:tx.prepare('SELECT count(*) n FROM task_followups WHERE task_id=?').get(taskId).n,
   turns:tx.prepare('SELECT count(*) n FROM task_turns WHERE task_id=?').get(taskId).n,
  }))
  expect(counts).toEqual({inputs:2,oldFollowups:0,turns:0})
  await expect(h.send('acceptRuntimeReport',{sessionId:'assistant',taskId,expectedRevision:1,expectedControlRevision:1,reportId:'invented-ready',requestKey:'rpc-no-proof'},h.guest)).rejects.toThrow()
  await expect(h.send('acceptRuntimeReport',{sessionId:'assistant',taskId,expectedRevision:1,expectedControlRevision:1,reportId:'invented-ready',requestKey:'rpc-no-proof'})).rejects.toThrow('runtime_acceptance_not_admissible')
  expect((await h.send('runtimeTask',{sessionId:'assistant',taskId})).task.status).toBe('active')
 }finally{await h.close()}
})

it('preserves a legal input that exceeds the serialized envelope budget, clarifies it visibly, and routes later inputs without starvation',async()=>{
 const h=await host(true),sent:any[]=[]
 class Adapter extends h.llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async *stream(o:any){
   const data=currentBatch(o);sent.push(data)
   yield* proposalChunks(data.inputs.map((x:any)=>({inputId:x.inputId,intents:[{kind:'accept',quote:x.content,title:'后续正常任务'}]})))
  }
 }
 try{
  h.ctx.llm.registerAdapter(['budget-router'],new Adapter())
  h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'budget-router',model:'flash'},Date.now()))
  const content='\u0001'.repeat(16*1024)+'保留完整原文'
  expect(Buffer.byteLength(content)).toBeLessThan(48*1024)
  const large=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'large-escaped',content})
  // The second admission can arrive while the first projection is flushing.
  const small=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'after-large',content:'继续受理正常任务'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(1)
  expect(sent[0].inputs.map((x:any)=>x.inputId)).toEqual([small.inputId])
  expect(h.ctx.cluskitDb.assistantInbox.get(large.admissionId).content).toBe(content)
  expect(h.ctx.cluskitDb.assistantInbox.get(large.admissionId).state).toBe('handled')
  const timeline=await h.send('assistantTimeline',{sessionId:'assistant'})
  expect(timeline.splitRoots).toEqual([large.inputId])
  expect(timeline.items.filter((row:any)=>row.inputId===large.inputId)).toMatchObject([{kind:'input',content}])
  expect(timeline.pendingCount).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  await h.send('retryAssistant',{sessionId:'assistant'});await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(1)
 }finally{await h.close()}
})

it('blocks the final wire when recovery generation changes during real adapter preparation, even if policy is unchanged',async()=>{
 const h=await host(true);let requests=0
 class Adapter extends h.llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async prepareCall(provider:string,model:string,signal:AbortSignal){
   h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1 WHERE singleton=1').run())
   return super.prepareCall(provider,model,signal)
  }
  async *stream(){requests++;yield {type:'finish',reason:{kind:'stop'}}}
 }
 try{
  h.ctx.llm.registerAdapter(['generation-router'],new Adapter())
  h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'generation-router',model:'flash'},Date.now()))
  const receipt=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'generation-change',content:'检查只读状态'})
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(requests).toBe(0)
  expect(h.ctx.cluskitDb.assistantInbox.get(receipt.admissionId).state).toBe('pending_route')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT generation,state FROM assistant_route_batches').all())).toMatchObject([{generation:1,state:'prepared'}])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_indeterminate_batches').get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
 }finally{await h.close()}
})

it('includes released ownership provenance and asks for a new explicit event instead of reviving a stopped task',async()=>{
 const h=await host(true),sent:any[]=[]
 class Adapter extends h.llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async *stream(o:any){
   const data=currentBatch(o);sent.push({data,system:o.system??o.messages.filter((m:any)=>m.role==='system').map((m:any)=>m.content.map((b:any)=>b.text).join('')).join('')})
   yield* proposalChunks(data.inputs.map((x:any)=>({inputId:x.inputId,intents:[{kind:'clarify',quote:x.content,reply:'原任务已停止，请用新消息明确重新委托。'}]})))
  }
 }
 try{
  const inbox=h.ctx.cluskitDb.assistantInbox
  const initial=inbox.admit({sessionId:'assistant',clientMessageId:'original-task',content:'原任务'})
  const accepted=inbox.commit({sessionId:'assistant',requestKey:'initial-accept',decisions:[{inputId:initial.inputId,kind:'accept',title:'稍后停止'}]})
  const taskId=accepted.results[0].taskId
  const followup=inbox.admit({sessionId:'assistant',clientMessageId:'unread-followup',content:'尚未处理的旧补充',taskId,expectedRevision:1,expectedControlRevision:1})
  h.ctx.cluskitDb.tasks.control(taskId,'stop',1,'测试明确停止')
  h.ctx.llm.registerAdapter(['provenance-router'],new Adapter())
  h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'provenance-router',model:'flash'},Date.now()))
  await h.send('retryAssistant',{sessionId:'assistant'});await h.ctx.cluskitUi.admission.whenIdle()
  expect(sent).toHaveLength(1)
  expect(sent[0].data.inputs).toMatchObject([{inputId:followup.inputId,priorOwnership:[{taskId,status:'cancelled',controlIntent:'stop',releaseReason:'task_ended'}]}])
  expect(sent[0].system).toContain('只能 clarify')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT status FROM tasks WHERE id=?').get(taskId))).toMatchObject({status:'cancelled'})
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  const reply=(await h.send('assistantTimeline',{sessionId:'assistant'})).items.find((m:any)=>m.kind==='reply'&&m.content.includes('重新委托'))
  expect(reply).toBeDefined()
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT parent_input_id FROM assistant_intents WHERE derived_input_id=?').get(reply.inputId).parent_input_id)).toBe(followup.inputId)
 }finally{await h.close()}
})

it('keeps task inputs scoped and reports read-only receipts without waking a Worker for a replay or a stopped task',async()=>{
 const h=await host()
 try{
  const sessionId='assistant',db=h.ctx.cluskitDb,inbox=db.assistantInbox
  const initial=inbox.admit({sessionId,clientMessageId:'task-origin',content:'待核验事项'})
  const taskId=inbox.commit({sessionId,requestKey:'accept-origin',decisions:[{inputId:initial.inputId,kind:'accept',title:'核验事项'}]}).results[0].taskId
  const fresh=await h.send('admitAssistant',{sessionId,clientMessageId:'unscoped',content:'另一项委托'})
  expect(fresh).toMatchObject({state:'pending_route',duplicate:false})
  expect(fresh).not.toHaveProperty('taskId')
  const wake=vi.spyOn(h.ctx.cluskitUi.workers,'wake'),legacyWake=vi.spyOn(h.ctx.cluskitUi,'wakeFollowup')
  const q={sessionId,taskId,requestKey:'supplement',expectedRevision:1,expectedControlRevision:1,content:'追加核验范围。',materialIds:[]}
  await expect(h.send('submitFollowup',{...q,expectedRevision:2})).rejects.toThrow('stale_task_revision')
  await expect(h.send('submitFollowup',{...q,expectedControlRevision:2})).rejects.toThrow('stale_task_revision')
  expect(wake).not.toHaveBeenCalled()
  const added=await h.send('submitFollowup',q)
  expect(added).toMatchObject({state:'queued'})
  expect(wake).toHaveBeenCalledTimes(1)
  expect(await h.send('submitFollowup',q)).toMatchObject({id:added.id,state:'queued'})
  await expect(h.send('submitFollowup',{...q,content:'另一份内容'})).rejects.toThrow('assistant_event_conflict')
  await h.send('control',{sessionId,taskId,intent:'stop',expectedRevision:1,expectedBindingRevision:1,expectedGeneration:1,expectedControlRevision:1,reason:'停止待核验事项'})
  const runs=()=>db.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(taskId).n)
  const before=runs()
  expect(await h.send('submitFollowup',q)).toMatchObject({id:added.id,state:'queued'})
  const afterStop={...q,requestKey:'readonly',expectedControlRevision:2,content:'只读追问。'}
  const saved=await h.send('submitFollowup',afterStop)
  expect(saved.state).toBe('readonly')
  expect(saved).toMatchObject({admissionState:'readonly',duplicate:false})
  expect(added).toMatchObject({admissionState:'assigned',duplicate:false})
  expect(await h.send('submitFollowup',q)).toMatchObject({...added,duplicate:true})
  expect(saved.id).not.toBe(added.id)
  expect(await h.send('submitFollowup',afterStop)).toMatchObject({...saved,duplicate:true})
  expect(wake).toHaveBeenCalledTimes(1)
  expect(legacyWake).not.toHaveBeenCalled()
  expect(runs()).toBe(before)
  expect(db.readTx((tx:any)=>tx.prepare('SELECT state,task_id FROM assistant_inputs WHERE input_id=?').get(saved.id))).toEqual({state:'readonly',task_id:taskId})
  expect(db.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM assistant_input_ownership WHERE input_id=?').get(saved.id).n)).toBe(0)
  expect(db.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM task_followups WHERE task_id=?').get(taskId).n)).toBe(0)
  await h.ctx.cluskitUi.admission.whenIdle()
 }finally{await h.close()}
})

it('distinguishes a bound conversation from an explicit versioned supplement at the owner RPC',async()=>{
 const h=await host()
 try{
  const inbox=h.ctx.cluskitDb.assistantInbox,sessionId='assistant'
  const {inputId}=inbox.admit({sessionId,content:'独立测试',clientMessageId:'create'})
  const [{taskId}]=inbox.commit({sessionId,requestKey:'create',decisions:[{inputId,kind:'accept',title:'独立任务'}]}).results
  const q={sessionId,clientMessageId:'question',content:'现在到哪了？',referenceTaskId:taskId}
  await expect(h.send('admitAssistant',q,h.guest)).rejects.toThrow()
  await expect(h.send('admitAssistant',{...q,taskId,expectedRevision:1,expectedControlRevision:1})).rejects.toThrow()
  await expect(h.send('admitAssistant',{...q,expectedRevision:1})).rejects.toThrow()
  const ref=await h.send('admitAssistant',q)
  expect(ref.state).toBe('pending_route')
  expect(inbox.pending(sessionId)).toMatchObject([{referenceTaskId:taskId,inputId:ref.inputId}])
  await expect(h.send('admitAssistant',{...q,referenceTaskId:undefined})).rejects.toThrow()
  const direct={sessionId,clientMessageId:'supplement',content:'只补充材料',taskId,expectedRevision:1,expectedControlRevision:1}
  await expect(h.send('admitAssistant',{...direct,expectedControlRevision:2})).rejects.toThrow()
  const receipt=await h.send('admitAssistant',direct)
  expect(receipt.state).toBe('assigned')
  expect(await h.send('admitAssistant',direct)).toMatchObject({inputId:receipt.inputId,duplicate:true})
  expect(inbox.pending(sessionId)).toHaveLength(1)
 }finally{await h.close()}
})

it('only asks for a response to a live question; other waits never imply operator action',async()=>{
 const h=await host(),db=h.ctx.cluskitDb,inbox=db.assistantInbox,sessionId='assistant'
 try{
  const {inputId}=inbox.admit({sessionId,clientMessageId:'waiting',content:'核对等待状态'})
  const [{taskId}]=inbox.commit({sessionId,requestKey:'start-wait',decisions:[{inputId,kind:'accept',title:'核对状态'}]}).results
  const change=(sql:string)=>db.writeTx((tx:any)=>tx.prepare(sql).run())
  const reason=async(kind:string)=>expect((await h.send('assistantTimeline',{sessionId})).waiting).toEqual([{root:inputId,reason:kind}])
  db.writeTx((tx:any)=>{
   tx.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required' WHERE id=?").run(taskId)
   tx.prepare("UPDATE task_runs SET state='waiting' WHERE task_id=?").run(taskId)
   tx.prepare("INSERT INTO run_wait_groups SELECT 'group1',run_id,1,'all','resume','blocked','blocked',NULL,NULL FROM task_runs WHERE task_id=?").run(taskId)
   tx.prepare("INSERT INTO run_wait_members VALUES('condition','group1','time','timer',1,NULL,'open',NULL)").run()
  })
  for(const kind of ['time','dependency','external_operation','resource']){
   db.writeTx((tx:any)=>tx.prepare("UPDATE run_wait_members SET kind=? WHERE wait_id='condition'").run(kind))
   await reason(kind)
  }
  change("INSERT INTO run_wait_members VALUES('question','group1','user_input','ask',1,NULL,'open',NULL)")
  await reason('resource')
  change(`INSERT INTO run_questions(question_id,run_id,wait_id,task_id,contract_revision,control_revision,generation,prompt,options_json,state)
   SELECT 'ask',run_id,'question',task_id,contract_revision,control_revision,generation,'需要哪个范围？','[]','pending' FROM task_runs`)
  await reason('question')
  change("UPDATE run_wait_members SET state='satisfied' WHERE wait_id='condition'")
  change("UPDATE run_questions SET state='answered'")
  await reason('pending')
  change("UPDATE run_questions SET state='pending',generation=generation+1")
  await reason('pending')
  change("UPDATE run_questions SET generation=generation-1")
  change("UPDATE run_wait_members SET deadline_at=1 WHERE wait_id='question'")
  await reason('pending')
  change("UPDATE run_wait_members SET deadline_at=NULL WHERE wait_id='question'")
  change("UPDATE run_wait_groups SET closed_at=1")
  await reason('pending')
 }finally{await h.close()}
})

it('binds a same-title ordinal to the original task, not its position or a filtered list',async()=>{
 const h=await host()
 try{
  const {taskName,taskOption}=await import('../packages/plugin-ops-ui/client/model.ts')
  const sessionId='assistant',db=h.ctx.cluskitDb,inbox=db.assistantInbox
  const title='整理用于验收测试的同名资料并核对全部参数细节'
  const admit=(key:string,name=title)=>{
   const {inputId}=inbox.admit({sessionId,clientMessageId:key,content:key})
   return inbox.commit({sessionId,requestKey:'accept-'+key,decisions:[{inputId,kind:'accept',title:name}]}).results[0].taskId
  }
  const items=async()=> (await h.send('state',{sessionId})).items
  const a=admit('甲')
  expect(taskName((await items())[0])).toBe(title)
  const b=admit('乙')
  const order=async()=> (await items()).map((t:any)=>[t.id,t.titleOrdinal])
  const prioritize=(id:string)=>db.writeTx((tx:any)=>tx.prepare('UPDATE tasks SET priority=CASE WHEN id=? THEN 1 ELSE 0 END').run(id))
  prioritize(a)
  expect(await order()).toEqual([[a,1],[b,2]])
  prioritize(b)
  expect(await order()).toEqual([[b,2],[a,1]])
  const selected=(await items())[0]
  expect(selected.title).toBe(title)
  expect(taskName(selected)).toBe(title+' · 2')
  expect(taskOption(selected)).toEqual({label:[...title].slice(0,13).join('')+'… · 2',title:title+' · 2 · #'+b})
  db.writeTx((tx:any)=>tx.prepare("UPDATE tasks SET status='cancelled' WHERE id=?").run(a))
  const c=admit('丙')
  expect(await order()).toEqual([[b,2],[c,3],[a,1]])
  expect((await items())[0]).toMatchObject({id:b,revision:selected.revision,controlRevision:selected.controlRevision})
  await expect(h.send('submitFollowup',{sessionId,taskId:b,requestKey:'stale',expectedRevision:selected.revision+1,expectedControlRevision:selected.controlRevision,content:'追加资料',materialIds:[]})).rejects.toThrow('stale_task_revision')
 }finally{await h.close()}
})
