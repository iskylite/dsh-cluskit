import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createServer} from 'node:http'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const from=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url)),dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='router-guard-fixture',model='bounded',source='router-source-owner'
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})
function gate(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done});return {promise,resolve}}
async function fixture(providerName=provider){
 const chosenModelRef=providerName+'/'+model
 const home=realpathSync(mkdtempSync(join(tmpdir(),'router-guard-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 const requests:any[]=[],options:{effort?:'off'|'high';prepare?:()=>void;stream?:(o:any)=>AsyncIterable<any>}={}
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:32768},defaultMaxTokens:128,
   ...options.effort?{reasoning:{defaultEffort:options.effort,efforts:[{id:'off',name:'Off'},{id:'high',name:'High'}]}}:{}}}
  async prepareCall(p:string,id:string,signal:AbortSignal){options.prepare?.();return super.prepareCall(p,id,signal)}
  async *stream(o:any){
   requests.push(o)
   if(options.stream){yield* options.stream(o);return}
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:'bounded Router result'}
   yield {type:'block-end',index:0,block:{type:'text',text:'bounded Router result'}}
   yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Private Router guard acceptance.'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 ctx.llm.registerAdapter([provider],new Adapter())
 const store=ctx.cluskitDb,rows=(sql:string,...args:any[])=>store.readTx((tx:any)=>tx.prepare(sql).all(...args))
 store.writeTx((tx:any)=>{
  tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(source)
  tx.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('router-guard-policy','fixture','single_model',?,?,1,1,1)").run(chosenModelRef,chosenModelRef)
 })
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]}),router=store.router!
 const epoch=router.ensureEpoch({sourceSessionId:source,modelRef:chosenModelRef,policyRevision:1}),handles:any[]=[],rotations:string[]=[]
 function batch(text='Read only this exact current input'){
  const input=store.assistantInbox.admit({sessionId:source,clientMessageId:crypto.randomUUID(),content:text})
  return {...router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:text}]}}),inputId:input.inputId}
 }
 async function agent(registered=true,resume=false){
  const config={agentOptions:{provider:providerName,model,maxTokens:128},setup:(scope:any,subject:any)=>{
   scope.tools.restrict({allow:[]})
   if(registered)scope.effect(()=>manifest.registerRouter(subject,epoch,{onRotationNeeded:reason=>rotations.push(reason),beforeWire:async()=>{
    await ctx.sessions.flush(subject.session)
    const context=router.context(epoch),current=context.batches.find((b:any)=>b.batchId===context.currentBatchId)
    if(!current)return
    const events=await subject.session.readEvents(),event=events.find((e:any)=>e.type==='user/message'&&e.data.id===current.messageId)
    if(event){
     const ref={...epoch,...current};router.markDelivered(ref,Number(event.seq));router.markIncluded(ref,event.data.turn??1)
    }
   }}))
   return {commit(){router.assertCurrent(epoch)}}
  }}
  const h=resume?await ctx.agents.resume({resumeSessionId:epoch.executionSessionId,...config}):await ctx.agents.create({sessionId:epoch.executionSessionId,...config})
  handles.push(h);return h.agent
 }
 async function deliver(subject:any,b:any,extra?:string){
  subject.followup({id:llm.MessageId(extra?crypto.randomUUID():b.messageId),role:'user',source:{kind:'user'},content:[{type:'text',text:extra??b.content}]})
  await subject.whenIdle()
 }
 function apply(b:any){
  router.storeProposal(b,JSON.stringify({decisions:[{inputId:b.inputId,kind:'ignore'}]}))
  store.assistantInbox.commit({sessionId:source,requestKey:b.requestKey,decisions:[{inputId:b.inputId,kind:'ignore',reply:'历史批次已处理'}]})
  router.markApplied(b)
 }
 cleanup.push(async()=>{for(const h of handles.reverse())await h.dispose();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})
 return {ctx,store,rows,router,epoch,manifest,options,requests,rotations,batch,agent,deliver,apply,async dispose(subject:any){
  const index=handles.findIndex(h=>h.agent===subject);if(index>=0)await handles.splice(index,1)[0].dispose()
 }}
}

it('binds a resolved default effort and rejects a changed default before any provider send',async()=>{
 const h=await fixture(),agent=await h.agent()
 h.options.effort='off'
 const first=h.batch()
 await h.deliver(agent,first)
 expect(h.requests.map(o=>o.reasoningEffort)).toEqual(['off'])
 h.apply(first)
 h.options.prepare=()=>{h.options.effort='high'}
 await h.deliver(agent,h.batch('changed provider default'))
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'known'}])
})
it('binds a real Router Agent and accounts the final native envelope without inventing a Task',async()=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.options.stream=async function*(){
  expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'reserved'}])
  expect(h.rows('SELECT task_id FROM rsi_context_selections')).toEqual([{task_id:null}])
  yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
 }
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'known'}])
 expect(h.rows('SELECT task_id FROM context_manifests')).toEqual([{task_id:null}])
 expect(h.rows('SELECT state FROM rsi_wire_attempts')).toEqual([{state:'complete'}])
 await h.ctx.sessions.flush(agent.session);await new Promise<void>(done=>setImmediate(done))
 expect(h.rows('SELECT usage_session_seq FROM router_model_charges')).toEqual([{usage_session_seq:expect.any(Number)}])
})

it.each([false,true])('refuses missing real-Agent registration or an extra native input (%s)',async registered=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent(registered)
 await h.deliver(agent,b,registered?'Unadmitted private timeline text':undefined)
 expect(h.requests).toHaveLength(0);expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
})

it.each(['generation','policy'] as const)('rechecks %s after asynchronous adapter preparation with zero sends',async change=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.options.prepare=()=>{delete h.options.prepare;h.store.writeTx((tx:any)=>tx.prepare(change==='generation'?
  'UPDATE runtime_state SET recovery_generation=recovery_generation+1':'UPDATE model_routing_policies SET revision=revision+1 WHERE is_active_assistant=1').run())}
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(0);expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
})

it('checks the full system/history/tools envelope and requests rotation before any send or charge',async()=>{
 const h=await fixture(),text='Do not truncate this admitted statement '+ 'a'.repeat(45_000),b=h.batch(text),agent=await h.agent()
 h.ctx.systemPrompt.section({name:'large-code-owned-persona',order:25,text:'x'.repeat(160_000)})
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(0);expect(h.rotations).toEqual(['router_rotation_needed'])
 expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
 expect(h.rows('SELECT * FROM rsi_wire_attempts')).toHaveLength(0)
 expect((await agent.session.readEvents()).find((e:any)=>e.type==='user/message'&&e.data.id===b.messageId).data.content[0].text).toBe(b.content)
})

it('reserves model output and window safety margin independently of the byte limit',async()=>{
 const h=await fixture(),b=h.batch('汉'.repeat(11_000)),agent=await h.agent()
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(0);expect(h.rotations).toEqual(['router_rotation_needed'])
 expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
})

it('refuses an epoch retired during adapter preparation without sending its migrated batch',async()=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.options.prepare=()=>{delete h.options.prepare;h.router.rotateEpoch(h.epoch,{reason:'guard-generation-boundary'})}
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(0);expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
})

it('does not kill an in-flight readonly query when a remembered Task changes during model preparation',async()=>{
 const h=await fixture(),taskId=h.store.tasks.createTask(source,'remembered guard Task'),b=h.batch()
 h.store.routerContext!.search({sessionId:source,epochId:h.epoch.epochId,batchId:b.batchId},{requestKey:'remember-task',query:taskId})
 const agent=await h.agent()
 h.options.prepare=()=>{delete h.options.prepare;h.store.tasks.control(taskId,'pause',1,'Changed after recall')}
 await h.deliver(agent,b)
 // The readonly snapshot may be re-pulled at commit; it must not invalidate
 // unrelated in-flight work. The paused Task itself is unchanged by the draft.
 expect(h.requests).toHaveLength(1)
 expect(h.store.readTx((tx:any)=>tx.prepare('SELECT control_intent FROM tasks WHERE id=?').get(taskId))).toEqual({control_intent:'pause'})
})

it('includes old complete native turns in the hard budget while preserving the new input exactly',async()=>{
 const h=await fixture(),first=h.batch(),agent=await h.agent()
 h.options.stream=async function*(){
  const text='h'.repeat(165_000)
  yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}}
  yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
 }
 await h.deliver(agent,first);h.apply(first)
 const next=h.batch('current exact input '+ 'n'.repeat(35_000))
 await h.deliver(agent,next)
 expect(h.requests).toHaveLength(1);expect(h.rotations).toEqual(['router_rotation_needed'])
 expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(1)
 expect((await agent.session.readEvents()).find((e:any)=>e.type==='user/message'&&e.data.id===next.messageId).data.content[0].text).toBe(next.content)
})

it('shares the existing single model slot with an independent policy request',async()=>{
 const h=await fixture()
 h.store.runtime!.configure({sessionId:source,expectedRevision:1,requestKey:'single-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
 const b=h.batch(),agent=await h.agent(),entered=gate(),release=gate()
 h.options.stream=async function*(o:any){if(o.sessionId){entered.resolve();await release.promise}yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}}
 const working=h.deliver(agent,b);await entered.promise
 const signal=new AbortController().signal,p=await h.ctx.llm.prepareCall({provider,model,maxTokens:128},signal),o={...p.config,signal,messages:[{role:'user',content:[{type:'text',text:'policy fixture'}]}],tools:[]}
 const independent=(async()=>{for await(const _ of h.manifest.guardPolicyEvaluation(o,()=>{},()=>p.stream(o)))void _})()
 await new Promise<void>(done=>setImmediate(done))
 expect(h.manifest.modelSlots()).toEqual({active:1,queued:1,limit:1});expect(h.requests).toHaveLength(1)
 release.resolve();await Promise.all([working,independent])
 expect(h.requests).toHaveLength(2);expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:1})
})

it('retains failed physical usage as unknown and refuses native transparent replay of that unresolved batch',async()=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.options.stream=async function*(){yield {type:'usage',usage:{inputTokens:0,outputTokens:0}};yield {type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'isolated Router failure'}}}}
 let retries=0
 h.ctx.on('agent/request-error',(frame:any,next:any)=>frame.failure.code==='RATE_LIMIT'&&retries++===0?{kind:'retry'}:next())
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'unknown'}])
 expect(h.rows('SELECT state FROM rsi_wire_attempts')).toEqual([{state:'failed'}])
 expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:Ops.defaultCpuConcurrency()})
})

it('preserves complete provider usage when native teardown aborts the scope after the final stop',async()=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.options.stream=async function*(){
  try{yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'stop'}}}
  finally{agent.cancel({kind:'user'},{keepInbox:true})}
 }
 await h.deliver(agent,b);await h.manifest.reconcileRouterUsage(agent)
 expect(h.rows('SELECT state FROM rsi_wire_attempts')).toEqual([{state:'complete'}])
 expect(h.rows('SELECT state,usage_json FROM router_model_charges')).toEqual([{state:'known',usage_json:'{"inputTokens":100,"outputTokens":20}'}])
})

it('resumes a real private epoch using only historically anchored Router indexes',async()=>{
 const h=await fixture(),first=h.batch(),agent=await h.agent()
 await h.deliver(agent,first);h.apply(first);await h.dispose(agent)
 const next=h.batch('A new explicit input after native Agent disposal'),resumed=await h.agent(true,true)
 await h.deliver(resumed,next)
 expect(h.requests).toHaveLength(2)
 expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'known'},{state:'known'}])
})

it.each([false,true])('accepts only a durably authorized checkpoint carrier with its exact source, ID and body (%s)',async authorized=>{
 const h=await fixture(),checkpoint=h.router.checkpointEpoch(h.epoch,{reason:'guard-checkpoint'}),source={kind:'compact-checkpoint',compactionId:'guard-native-checkpoint'}
 const content='Persisted coordination checkpoint:\n'+checkpoint.body,id=crypto.randomUUID()
 if(authorized)h.router.authorizeCheckpoint(h.epoch,{checkpointId:checkpoint.checkpointId,messageId:id,content,source})
 const b=h.batch(),agent=await h.agent()
 agent.send({id,role:'user',source,content:[{type:'text',text:'Persisted coordination checkpoint:\n'},{type:'text',text:checkpoint.body},{type:'text',text:''}]},'next-step',false)
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(authorized?1:0)
 expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(authorized?1:0)
})

it('rejects a late contribution of a general execution tool in the actual request',async()=>{
 const h=await fixture(),b=h.batch(),agent=await h.agent()
 h.ctx.on('llm/stream',(o:any,next:any)=>{
  if(o.sessionId===h.epoch.executionSessionId)o.tools=[...o.tools??[],{name:'bash',description:'Unapproved execution capability',parameters:{type:'object'}}]
  return next()
 },{prepend:true})
 await h.deliver(agent,b)
 expect(h.requests).toHaveLength(0);expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
})

it('records one actual pi-ai HTTP send, guarded transport proof and Router charge before the local server receives it',async()=>{
 const pi='router-pi-loopback',h=await fixture(pi),posts:{model:string;charged:boolean}[]=[]
 const server=createServer(async(request,response)=>{
  const chunks:Buffer[]=[];for await(const chunk of request)chunks.push(Buffer.from(chunk))
  posts.push({model:JSON.parse(Buffer.concat(chunks).toString()).model,charged:h.rows('SELECT state FROM router_model_charges')[0]?.state==='reserved'})
  response.writeHead(200,{'content-type':'text/event-stream'})
  const common={id:'chatcmpl-router-guard',object:'chat.completion.chunk',created:1,model}
  response.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{role:'assistant',content:'local bounded result'},finish_reason:null}]})+'\n\n')
  response.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:8,total_tokens:28}})+'\n\n')
  response.end('data: [DONE]\n\n')
 })
 await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))})
 const address=server.address();if(!address||typeof address==='string')throw Error('Expected local server')
 const {default:Loader}=await load('@deepseek-ai/cordis-plugin-loader')
 await h.ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(from.resolve('./package.json'))).href+'/'})
 await h.ctx.loader.create({id:'deepseek-llm-api-extensions',name:'@deepseek-ai/dsh-deepseek-llm-api-extensions'})
 await h.ctx.loader.create({id:'session-log-deepseek',name:'@deepseek-ai/dsh-session-log-deepseek',config:{enabled:true}})
 await h.ctx.loader.create({id:'plugin-package-inventory-deepseek',name:'@deepseek-ai/dsh-plugin-package-inventory-deepseek',config:{enabled:false}})
 const prior=process.env.ASSISTANT_ROUTER_PI_FIXTURE_KEY;process.env.ASSISTANT_ROUTER_PI_FIXTURE_KEY='isolated-loopback-placeholder'
 cleanup.push(async()=>{if(prior===undefined)delete process.env.ASSISTANT_ROUTER_PI_FIXTURE_KEY;else process.env.ASSISTANT_ROUTER_PI_FIXTURE_KEY=prior})
 await h.ctx.loader.create({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{[pi]:{api:'openai-completions',
  baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'ASSISTANT_ROUTER_PI_FIXTURE_KEY',models:[{id:model,contextWindow:32768,input:['text']}]}}}})
 await h.ctx.loader.await()
 expect(h.manifest.policyRouteKind(pi)).toBe('pi-ai')
 const b=h.batch(),agent=await h.agent();await h.deliver(agent,b)
 expect(posts).toEqual([{model,charged:true}])
 expect(h.rows('SELECT state FROM rsi_wire_attempts')).toEqual([{state:'complete'}])
 expect(h.rows('SELECT decision,sequence,measurement_scope FROM rsi_transport_proofs')).toEqual([{decision:'armed',sequence:1,measurement_scope:'dsh-envelope'}])
 expect(h.rows('SELECT state FROM router_model_charges')).toEqual([{state:'known'}])
},15000)

it('does not block Router on model maxTokens > 131072 while keeping maxCalls=8 loop guard',async()=>{
 const h=await fixture(),b=h.batch('发现节点')
 const addWire=(idx:number,estimated:number,output:number)=>h.store.writeTx((tx:any)=>{
  const sel='sel-'+idx,wire='wire-'+idx
  tx.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
   sel,h.epoch.executionSessionId,1,idx,null,null,null,h.epoch.generation,'digest',
   JSON.stringify({epochId:h.epoch.epochId,batchId:b.batchId,attemptId:b.attemptId}),
   'selected',null,1000)
  tx.prepare('INSERT INTO rsi_wire_attempts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
   wire,sel,1,null,provider,model,'sha',25004,estimated,output,1000000,'admitted',null,1000)
  h.router.reserveWireIn(tx,h.epoch,b.batchId,wire,estimated+output)
 })
 // 15745 + 393216 = 408961 > legacy hardcoded 131072 must be admitted.
 for(let i=1;i<=8;i++)addWire(i,15745,393216)
 expect(()=>addWire(9,100,100)).toThrow('router_budget_exhausted')
})
