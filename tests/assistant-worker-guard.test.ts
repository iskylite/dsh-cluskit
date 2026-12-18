import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createServer} from 'node:http'
import {afterEach,expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {RsiEval} from '../packages/plugin-rsi-eval/src/index.ts'
import {ReplayEval} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const from=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url)),dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='worker-guard-fixture',model='readonly',source='worker-source-owner'
const cleanups:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close()})
function gate(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done});return {promise,resolve}}
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-worker-guard-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 const requests:any[]=[]
 const options:{effort?:'off'|'high';prepare?:()=>void;stream?:(o:any)=>AsyncIterable<any>;tools?:string[];capabilityTools?:string[]}={}
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:32768},defaultMaxTokens:128,
   ...options.effort?{reasoning:{defaultEffort:options.effort,efforts:[{id:'off',name:'Off'},{id:'high',name:'High'}]}}:{}}}
  async prepareCall(p:string,id:string,signal:AbortSignal){options.prepare?.();return super.prepareCall(p,id,signal)}
  async *stream(o:any){
   requests.push(o)
   if(options.stream){yield* options.stream(o);return}
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:'verified local task context'}
   yield {type:'block-end',index:0,block:{type:'text',text:'verified local task context'}}
   yield {type:'usage',usage:{inputTokens:20,outputTokens:8}}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Isolated Worker identity and wire acceptance.'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 ctx.llm.registerAdapter([provider],new Adapter())
 ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(source);seedPolicy(tx,{provider,model},Date.now())})
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 const store=ctx.cluskitDb,runtime=store.runtime!,handles:any[]=[]
 const rows=(sql:string,...args:any[])=>store.readTx((tx:any)=>tx.prepare(sql).all(...args))
 const create=(text='Only inspect this task',materialIds:string[]=[])=>{
  const admitted=store.assistantInbox.admit({sessionId:source,clientMessageId:crypto.randomUUID(),content:text,materialIds})
  const result=store.assistantInbox.commit({sessionId:source,requestKey:'decision-'+admitted.inputId,decisions:[{inputId:admitted.inputId,kind:'accept',title:'Scoped Worker task'}]})
  const claim=runtime.claimNext()
  if(!claim)throw Error('Expected a real claimed runtime task: '+JSON.stringify(result))
  return claim as Ops.WorkerClaim
 }
 async function agent(claim:Ops.WorkerClaim,registered=true){
  const at=claim.modelRef!.indexOf('/'),chosen={provider:claim.modelRef!.slice(0,at),model:claim.modelRef!.slice(at+1)}
  const handle=await ctx.agents.create({sessionId:claim.executionSessionId,agentOptions:{...chosen,maxTokens:128},setup:(child:any,subject:any)=>{
   child.tools.restrict({allow:[]})
   for(const name of options.tools??[])child.tools.register({name,description:'Authenticated host tool fixture',
    parameters:{type:'object',properties:{},additionalProperties:false},
    output:{schema:{type:'object',additionalProperties:true},render:()=>[{type:'text',text:'scoped'}]},async execute(){return {scoped:true}}})
   if(registered)child.effect(()=>manifest.registerWorker(subject,claim,{...options.capabilityTools?{capabilityTools:options.capabilityTools}:{},beforeWire:async()=>{
    await ctx.sessions.flush(subject.session)
    for(const delivery of runtime.deliveries(claim)){
     const events=await subject.session.readEvents(),event=events.find((e:any)=>e.type==='user/message'&&e.data.id===delivery.messageId)
     if(event){runtime.markDelivered(claim,delivery.messageId,Number(event.seq));runtime.markIncluded(claim,delivery.messageId,event.data.turn??1)}
    }
   }}))
   return {commit(){runtime.assertCurrent(claim)}}
  }})
  handles.push(handle)
  return handle.agent
 }
 function deliver(subject:any,claim:Ops.WorkerClaim,extra?:string){
  const delivery=runtime.deliveries(claim)[0]!
  subject.followup({id:llm.MessageId(extra?'unadmitted-'+crypto.randomUUID():delivery.messageId),role:'user',source:{kind:'user'},content:[{type:'text',text:extra??delivery.content}]})
  return subject.whenIdle()
 }
 cleanups.push(async()=>{for(const h of handles.reverse())await h.dispose();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})
 return {home,ctx,llm,store,runtime,manifest,requests,options,rows,create,agent,deliver}
}

function sourceInput(h:Awaited<ReturnType<typeof fixture>>,claim:Ops.WorkerClaim,mode:'own'|'context'='context',suffix='background'){
 const sources=h.store.sourceSubscriptions!
 sources.registerPublisher('health',(_tx:unknown,_source:unknown,event:unknown)=>{
  if(!event||typeof event!=='object'||!('content' in event)||typeof event.content!=='string')throw Error('invalid_fixture_source')
  return {eventId:suffix,sourceRevision:'fixture revision 1',content:event.content,occurredAt:Date.now(),payload:{observation:event.content}}
 })
 const port=sources.configureOwner({sessionId:source,kind:'health',scope:{objectRef:'fixture-node-'+suffix},mode:'auto',expectedRevision:0,requestKey:'source-'+suffix})
 const task=h.rows('SELECT revision,control_revision FROM tasks WHERE id=?',claim.taskId)[0]
 const subscription=sources.subscribeOwner({sessionId:source,sourceId:port.sourceId,taskId:claim.taskId,mode,expectedRevision:0,
  expectedTaskRevision:task.revision,expectedControlRevision:task.control_revision,requestKey:'subscribe-'+suffix})
 const body='只读现场背景 '+suffix+'；不扩大原合同，不表示允许写入。'
 const receipt=sources.publisher(port.sourceId,port.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:{content:body}}]})
 expect(receipt).toMatchObject({stored:1,queued:1,quarantined:0})
 return {sources,port,subscription,body,inputId:h.rows('SELECT input_id FROM source_events WHERE source_id=?',port.sourceId)[0].input_id}
}

function resumeFrozen(h:Awaited<ReturnType<typeof fixture>>,old:Ops.WorkerClaim){
 h.store.tasks.control(old.taskId,'pause',old.controlRevision,'Freeze a new bounded cognition segment')
 h.runtime.endAssignment(old)
 h.store.tasks.control(old.taskId,'run',old.controlRevision+1,'Explicitly resume with source context')
 const ref=h.runtime.claimNext()
 if(!ref)throw Error('expected_resumed_worker_claim')
 return ref
}

it.each([false,true])('pins Worker default reasoning effort before provider preparation (drift=%s)',async drift=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim)
 h.options.effort='off'
 if(drift)h.options.prepare=()=>{h.options.effort='high'}
 await h.deliver(subject,claim)
 expect(h.requests.map(o=>o.reasoningEffort)).toEqual(drift?[]:['off'])
 expect(h.runtime.budget(claim).calls).toBe(drift?0:1)
})

it('binds actual Worker identity, freezes its manifest, and charges the existing wire attempt before the adapter sees bytes',async()=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim)
 let seen=false
 h.options.stream=async function*(){
  expect(h.rows('SELECT * FROM rsi_wire_attempts')).toMatchObject([{state:'admitted',manifest_id:expect.any(String)}])
  expect(h.rows('SELECT * FROM run_model_charges')).toMatchObject([{run_id:claim.runId,state:'reserved'}])
  seen=true;yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
 }
 await h.deliver(subject,claim)
 expect(seen).toBe(true)
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state FROM rsi_wire_attempts')).toEqual([{state:'complete'}])
 expect(h.runtime.budget(claim)).toMatchObject({calls:1,unknown:0})
 expect(h.rows('SELECT state,usage_json FROM run_model_charges')).toEqual([{state:'known',usage_json:'{"inputTokens":20,"outputTokens":8}'}])
 await h.ctx.sessions.flush(subject.session)
 await new Promise<void>(done=>setImmediate(done))
 expect(h.rows('SELECT usage_session_seq FROM run_model_charges')).toEqual([{usage_session_seq:expect.any(Number)}])
 expect(h.rows('SELECT session_id,task_id,task_revision FROM context_manifests')).toEqual([{session_id:claim.executionSessionId,task_id:claim.taskId,task_revision:1}])
 const section=h.requests[0].messages.flatMap((message:any)=>message.source?.sections??[]).find((row:any)=>row.name==='cluskit-worker-context')
 const index=JSON.parse(section.text)
 expect(index).toMatchObject({run:{runId:claim.runId,assignmentId:claim.assignmentId,fence:claim.fence},frozenInputs:[{
  inputMode:'own',ownershipRevision:1,sha256:expect.any(String),contextRefs:[],
 }]})
 const proof=JSON.parse(h.rows('SELECT message_refs_json FROM context_manifests')[0].message_refs_json)
 expect(proof.workerInputs).toEqual(index.frozenInputs)
 expect(proof.messageRefs).toEqual(expect.arrayContaining([h.runtime.deliveries(claim)[0]!.messageId]))
 expect(JSON.parse(h.rows('SELECT refs_json FROM rsi_context_selections')[0].refs_json).workerInputs).toEqual(index.frozenInputs)
 expect(section.text).not.toContain('Only inspect this task') // Index, not a second private transcript.
 expect(h.requests[0].messages.some((message:any)=>message.role==='user'&&message.source?.kind==='user'&&message.content[0]?.text.includes('Only inspect this task'))).toBe(true)
})

it('exposes authenticated ack and handback through the actual native model tool schema while keeping unrelated tools blocked',async()=>{
 const h=await fixture(),claim=h.create()
 h.options.tools=['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question','assistant_worker_ack','assistant_worker_handback','assistant_worker_platform']
 const subject=await h.agent(claim)
 await h.deliver(subject,claim)
 expect(h.requests).toHaveLength(1)
 expect(h.requests[0].tools.map((tool:any)=>tool.name).sort()).toEqual([...h.options.tools].sort())
 const unsafe=await fixture(),other=unsafe.create();unsafe.options.tools=['assistant_worker_ack','execute_shell']
 await unsafe.deliver(await unsafe.agent(other),other)
 expect(unsafe.requests).toEqual([]);expect(unsafe.runtime.budget(other).calls).toBe(0)
})

it.each([false,true])('rejects a registered execution Session without the actual host binding or with extra native input (%s)',async registered=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim,registered)
 await h.deliver(subject,claim,registered?'Do something outside the frozen delivery':undefined)
 expect(h.requests).toEqual([])
 expect(h.runtime.budget(claim)).toMatchObject({calls:0,unknown:0})
 expect((await subject.session.readEvents()).filter((e:any)=>e.type==='turn/end').at(-1)?.data.reason.kind).toBe('error')
})

it('refuses an actual envelope that omits the native frozen input instead of silently sending only its context index',async()=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim)
 h.ctx.on('llm/stream',(o:any,next:any)=>{
  if(o.sessionId===claim.executionSessionId)o.messages=o.messages.filter((message:any)=>message.role!=='user'||message.source?.kind!=='user')
  return next()
 },{prepend:true})
 await h.deliver(subject,claim)
 expect(h.requests).toEqual([]);expect(h.runtime.budget(claim).calls).toBe(0)
})

it('blocks unrelated private context added beside a valid Worker index in the actual native request',async()=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim)
 h.ctx.on('llm/stream',(o:any,next:any)=>{
  if(o.sessionId===claim.executionSessionId){
   const message=o.messages.find((m:any)=>m.source?.kind==='runtime-context')
   message.source={...message.source,sections:[...message.source.sections,{name:'cluskit-router-context',text:'another task private material'}]}
  }
  return next()
 },{prepend:true})
 await h.deliver(subject,claim)
 expect(h.requests).toEqual([]);expect(h.runtime.budget(claim).calls).toBe(0)
})

it.each(['own','context'] as const)('sends trusted Source %s content through a real DSH request with frozen mode, refs and content hashes without revising the contract',async mode=>{
 const h=await fixture(),initial=h.create(),background=sourceInput(h,initial,mode),claim=resumeFrozen(h,initial),subject=await h.agent(claim)
 const before=h.rows('SELECT content_digest FROM task_revisions WHERE task_id=?',claim.taskId)
 await h.deliver(subject,claim)
 expect(h.requests).toHaveLength(1)
 const request=h.requests[0],section=request.messages.flatMap((m:any)=>m.source?.sections??[]).find((s:any)=>s.name==='cluskit-worker-context')
 const index=JSON.parse(section.text),proof=index.frozenInputs.find((input:any)=>input.inputId===background.inputId)
 expect(proof).toMatchObject({inputMode:mode,ownershipRevision:mode==='context'?0:1,sha256:expect.any(String),materialIds:[],contextRefs:[{
  sourceId:background.port.sourceId,subscriptionId:background.subscription.subscriptionId,subscriptionRevision:1,inputMode:mode,
  sourceRevision:'fixture revision 1',generation:claim.generation,contentDigest:proof.sha256,
 }]})
 const raw=request.messages.filter((m:any)=>m.role==='user'&&m.source?.kind==='user').map((m:any)=>m.content[0].text).join('\n')
 expect(raw).toContain(background.body);expect(raw).toContain('Only inspect this task')
 expect(raw).toContain(mode==='context'?'readonly_background':'owned_input')
 expect(h.rows('SELECT content_digest FROM task_revisions WHERE task_id=?',claim.taskId)).toEqual(before)
 expect(h.rows('SELECT mode FROM assistant_input_ownership WHERE input_id=? AND task_id=?',background.inputId,claim.taskId)).toEqual(mode==='context'?[]:[{mode:'own'}])
 const manifest=JSON.parse(h.rows('SELECT message_refs_json FROM context_manifests')[0].message_refs_json)
 expect(manifest.workerInputs).toEqual(index.frozenInputs)
 expect(h.manifest.workerContext(claim).refs).toEqual([])
})

it.each(['subscription','source'] as const)('blocks a frozen context when its %s changes at final adapter preparation, with zero sends and no loss of old owned snapshots',async change=>{
 const h=await fixture(),initial=h.create(),background=sourceInput(h,initial),claim=resumeFrozen(h,initial),subject=await h.agent(claim)
 const ownedBefore=h.rows("SELECT s.snapshot_json FROM run_input_snapshots s JOIN run_inputs i USING(run_id,input_id) WHERE i.run_id=? AND i.input_mode='own'",claim.runId)
 h.options.prepare=()=>{
  delete h.options.prepare
  if(change==='source')background.sources.configureOwner({sessionId:source,sourceId:background.port.sourceId,kind:'health',scope:background.port.scope,
   mode:'off',expectedRevision:background.port.revision,requestKey:'revoke-source'})
  else background.sources.subscribeOwner({sessionId:source,sourceId:background.port.sourceId,taskId:claim.taskId,mode:'context',expectedRevision:background.subscription.revision,
   expectedTaskRevision:1,expectedControlRevision:claim.controlRevision,requestKey:'change-subscription',enabled:false})
 }
 await h.deliver(subject,claim)
 expect(h.requests).toEqual([]);expect(h.runtime.budget(claim).calls).toBe(0)
 expect(h.rows("SELECT s.snapshot_json FROM run_input_snapshots s JOIN run_inputs i USING(run_id,input_id) WHERE i.run_id=? AND i.input_mode='own'",claim.runId)).toEqual(ownedBefore)
 expect(h.rows("SELECT state FROM assistant_input_ownership WHERE task_id=? AND mode='own'",claim.taskId).some((row:any)=>row.state==='handled')).toBe(false)
})

it('keeps an existing frozen own input sendable when a newly arriving, unfrozen context subscription becomes invalid',async()=>{
 const h=await fixture(),claim=h.create(),before=h.runtime.context(claim).frozenInputs,background=sourceInput(h,claim)
 background.sources.subscribeOwner({sessionId:source,sourceId:background.port.sourceId,taskId:claim.taskId,mode:'context',expectedRevision:1,
  expectedTaskRevision:1,expectedControlRevision:claim.controlRevision,requestKey:'revoke-new-context',enabled:false})
 expect(h.runtime.context(claim).frozenInputs).toEqual(before)
 const subject=await h.agent(claim);await h.deliver(subject,claim)
 expect(h.requests).toHaveLength(1)
 const raw=h.requests[0].messages.filter((m:any)=>m.role==='user'&&m.source?.kind==='user').map((m:any)=>m.content[0].text).join('\n')
 expect(raw).toContain('Only inspect this task');expect(raw).not.toContain(background.body)
})

it('rechecks frozen source authority on a native transport retry and keeps the first unknown send charged',async()=>{
 const h=await fixture(),initial=h.create(),background=sourceInput(h,initial),claim=resumeFrozen(h,initial),subject=await h.agent(claim)
 h.options.stream=async function*(){
  background.sources.subscribeOwner({sessionId:source,sourceId:background.port.sourceId,taskId:claim.taskId,mode:'context',expectedRevision:1,
   expectedTaskRevision:1,expectedControlRevision:claim.controlRevision,requestKey:'revoke-before-retry',enabled:false})
  yield {type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'trusted local retry fixture'}}}
 }
 h.ctx.on('agent/request-error',(frame:any,next:any)=>frame.failure.code==='RATE_LIMIT'?{kind:'retry'}:next())
 await h.deliver(subject,claim)
 expect(h.requests).toHaveLength(1)
 expect(h.runtime.budget(claim)).toMatchObject({calls:1,unknown:1})
 expect(h.rows('SELECT state FROM run_model_charges')).toEqual([{state:'unknown'}])
})

it.each(['generation','pause','fence','control','policy','ownership'] as const)('rejects %s changed during adapter preparation at the final send edge',async change=>{
 const h=await fixture(),claim=h.create(),subject=await h.agent(claim)
 h.options.prepare=()=>{
  delete h.options.prepare
  if(change==='pause')h.store.tasks.control(claim.taskId,'pause',1,'guard fault injection')
  else if(change==='generation')h.store.writeTx((tx:any)=>tx.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  else if(change==='fence')h.store.writeTx((tx:any)=>tx.prepare('UPDATE run_assignments SET fence=fence+1 WHERE assignment_id=?').run(claim.assignmentId))
  else if(change==='control')h.store.writeTx((tx:any)=>tx.prepare('UPDATE tasks SET control_revision=control_revision+1 WHERE id=?').run(claim.taskId))
  else if(change==='ownership')h.store.writeTx((tx:any)=>tx.prepare('UPDATE assistant_input_ownership SET revision=revision+1 WHERE task_id=?').run(claim.taskId))
  else h.store.writeTx((tx:any)=>tx.prepare('UPDATE model_routing_policies SET revision=revision+1 WHERE is_active_assistant=1').run())
 }
 await h.deliver(subject,claim)
 expect(h.requests).toEqual([])
 expect(h.runtime.budget(claim)).toMatchObject({calls:0})
})

it('counts retry sends independently, keeps unknown usage charged, and refuses a retry that exceeds the frozen Run call budget',async()=>{
 const h=await fixture()
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'limits',modelSlots:1,maxResident:3,maxCalls:1,maxTokens:131072})
 const claim=h.create(),subject=await h.agent(claim)
 h.options.stream=async function*(){yield {type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'fixture retry'}}}}
 h.ctx.on('agent/request-error',(frame:any,next:any)=>frame.failure.code==='RATE_LIMIT'?{kind:'retry'}:next())
 await h.deliver(subject,claim)
 expect(h.requests).toHaveLength(1)
 expect(h.rows('SELECT state,reason FROM rsi_wire_attempts ORDER BY ordinal')).toEqual([{state:'failed',reason:null},{state:'blocked',reason:'runtime_budget_exhausted'}])
 const before=h.runtime.budget(claim)
 expect(before).toMatchObject({calls:1,unknown:1,callLimit:1})
 h.runtime.recover()
 expect(h.runtime.budget(claim)).toEqual(before)
})

it('shares one model slot between a real Worker request and an independent Router request',async()=>{
 const h=await fixture()
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'single-model-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
 const claim=h.create(),subject=await h.agent(claim),entered=gate(),release=gate()
 h.options.stream=async function*(o:any){
  if(o.sessionId){entered.resolve();await release.promise}
  yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
 }
 const worker=h.deliver(subject,claim)
 await entered.promise
 const signal=new AbortController().signal,prepared=await h.ctx.llm.prepareCall({provider,model,maxTokens:128},signal)
 const options={...prepared.config,signal,messages:[{role:'user',content:[{type:'text',text:'Router coordination fixture'}]}],tools:[]}
 const router=(async()=>{for await(const _ of h.manifest.guardPolicyEvaluation(options,()=>{},()=>prepared.stream(options)))void _})()
 await new Promise<void>(done=>setImmediate(done))
 expect(h.manifest.modelSlots()).toEqual({active:1,queued:1,limit:1})
 expect(h.requests).toHaveLength(1)
 release.resolve();await Promise.all([worker,router])
 expect(h.requests).toHaveLength(2)
 expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:1})
})

it('reads only materials included in the frozen task, redacts before chunking, and preserves UTF-8 continuation boundaries',async()=>{
 const h=await fixture(),workspace=join(h.home,'workspace')
 mkdirSync(workspace,{mode:0o700});mkdirSync(join(workspace,'materials'),{mode:0o700})
 const io=new WorkspaceIO(h.store,workspace),secret='sk-abcdefghijklmnopqrstuv',body='资料\npassword='+secret+'\n'+'后'.repeat(5000)
 writeFileSync(join(workspace,'materials','own.txt'),body,{mode:0o600})
 writeFileSync(join(workspace,'materials','foreign.txt'),'another task private data',{mode:0o600})
 const own=await io.admitMaterial({sessionId:source,relPath:'own.txt',requestKey:'own-material'})
 const other=await io.admitMaterial({sessionId:source,relPath:'foreign.txt',requestKey:'foreign-material'})
 const claim=h.create('Review only the attached material',[own.materialId]);await h.agent(claim)
 const replay=new ReplayEval(h.store,async()=>{throw Error('unused isolated replay')},join(h.home,'skills-private'))
 const rsi=new RsiEval(h.store,replay,async()=>null,h.manifest,()=>io)
 await expect(rsi.readWorkerMaterial(claim,{materialId:other.materialId})).rejects.toThrow('worker_material_scope_denied')
 let text='',offset=0
 for(let i=0;i<4;i++){
  const chunk=await rsi.readWorkerMaterial(claim,{materialId:own.materialId,offset,limit:8192})
  const bytes=Buffer.from(chunk.contentBase64,'base64')
  expect(bytes.length).toBeLessThanOrEqual(8192)
  text+=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if(chunk.eof)break
  offset=chunk.nextOffset
 }
 expect(text).not.toContain(secret)
 expect(text).toContain('[已隐藏凭据]')
 expect(text.endsWith('后'.repeat(50))).toBe(true)
 await expect(rsi.readWorkerMaterial({...claim,fence:claim.fence+1},{materialId:own.materialId})).rejects.toThrow('worker_identity_not_registered')
 replay.close()
})

it('accounts for each real pi-ai HTTP attempt and host retry without a second request counter',async()=>{
 const h=await fixture(),posts:{model:string;bytes:number}[]=[],pi='worker-pi-http'
 const server=createServer(async(request,response)=>{
  const chunks:Buffer[]=[]
  for await(const chunk of request)chunks.push(Buffer.from(chunk))
  const body=Buffer.concat(chunks),payload=JSON.parse(body.toString())
  posts.push({model:payload.model,bytes:body.length})
  if(posts.length===1){response.writeHead(429,{'content-type':'application/json','retry-after':'0'});response.end(JSON.stringify({error:{message:'isolated retry fixture',type:'rate_limit_error'}}));return}
  response.writeHead(200,{'content-type':'text/event-stream'})
  const common={id:'chatcmpl-worker-guard',object:'chat.completion.chunk',created:1,model}
  response.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{role:'assistant',content:'read-only checked'},finish_reason:null}]})+'\n\n')
  response.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:20,completion_tokens:8,total_tokens:28}})+'\n\n')
  response.end('data: [DONE]\n\n')
 })
 await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))})
 const address=server.address();if(!address||typeof address==='string')throw Error('Expected local server')
 const {default:Loader}=await load('@deepseek-ai/cordis-plugin-loader')
 await h.ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(base.resolve('./package.json'))).href+'/'})
 await h.ctx.loader.create({id:'deepseek-llm-api-extensions',name:'@deepseek-ai/dsh-deepseek-llm-api-extensions'})
 await h.ctx.loader.create({id:'session-log-deepseek',name:'@deepseek-ai/dsh-session-log-deepseek',config:{enabled:true}})
 await h.ctx.loader.create({id:'plugin-package-inventory-deepseek',name:'@deepseek-ai/dsh-plugin-package-inventory-deepseek',config:{enabled:false}})
 const priorKey=process.env.ASSISTANT_GUARD_PI_FIXTURE_KEY
 process.env.ASSISTANT_GUARD_PI_FIXTURE_KEY='isolated-loopback-placeholder'
 cleanups.push(async()=>{if(priorKey===undefined)delete process.env.ASSISTANT_GUARD_PI_FIXTURE_KEY;else process.env.ASSISTANT_GUARD_PI_FIXTURE_KEY=priorKey})
 await h.ctx.loader.create({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{[pi]:{api:'openai-completions',
  baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'ASSISTANT_GUARD_PI_FIXTURE_KEY',models:[{id:model,contextWindow:32768,input:['text']}]}}}})
 await h.ctx.loader.await()
 expect(h.manifest.policyRouteKind(pi)).toBe('pi-ai')
 h.store.writeTx((tx:any)=>tx.prepare('UPDATE model_routing_policies SET router_model_ref=?,worker_model_ref=? WHERE is_active_assistant=1').run(pi+'/'+model,pi+'/'+model))
 const claim=h.create(),subject=await h.agent(claim)
 let retries=0
 h.ctx.on('agent/request-error',(_frame:any,next:any)=>retries++===0?{kind:'retry'}:next())
 await h.deliver(subject,claim)
 expect(posts).toHaveLength(2)
 expect(h.rows('SELECT ordinal,state FROM rsi_wire_attempts ORDER BY ordinal')).toEqual([{ordinal:1,state:'failed'},{ordinal:2,state:'complete'}])
 expect(h.rows('SELECT state FROM run_model_charges ORDER BY rowid')).toEqual([{state:'unknown'},{state:'known'}])
 expect(h.runtime.budget(claim)).toMatchObject({calls:2,unknown:1})
 expect(h.rows('SELECT decision,sequence FROM rsi_transport_proofs')).toEqual([{decision:'armed',sequence:1},{decision:'armed',sequence:1}])
},15000)

it.each([1,2])('T11 slot contention: the next bounded turn admits Router and drains queued Workers (slots=%i)',async slots=>{
 const h=await fixture()
 h.runtime.configure({sessionId:source,expectedRevision:1,requestKey:'slots',modelSlots:slots,maxResident:3,maxCalls:8,maxTokens:131072})
 const claims=[h.create('first'),h.create('second'),h.create('third')]
 const workers=await Promise.all(claims.map(c=>h.agent(c)))
 const epoch=h.store.router.ensureEpoch({sourceSessionId:source,modelRef:claims[0]!.modelRef,policyRevision:1})
 const content='Please check my new interactive request'
 const input=h.store.assistantInbox.admit({sessionId:source,clientMessageId:'question',content})
 const batch=h.store.router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}})
 const router=await h.ctx.agents.create({sessionId:epoch.executionSessionId,agentOptions:{provider,model,maxTokens:128},setup:(scope:any,subject:any)=>{
  scope.tools.restrict({allow:[]})
  scope.effect(()=>h.manifest.registerRouter(subject,epoch,{beforeWire:async()=>{
   await h.ctx.sessions.flush(subject.session)
   const message=(await subject.session.readEvents()).find((e:any)=>e.type==='user/message'&&e.data.id===batch.messageId)
   if(message){
    h.store.router.markDelivered({...epoch,...batch},Number(message.seq))
    h.store.router.markIncluded({...epoch,...batch},message.data.turn??1)
   }
  }}))
  return {commit(){h.store.router.assertCurrent(epoch)}}
 }})
 const first=gate(),others=gate(),busy:number[]=[]
 h.options.stream=async function*(o:any){
  busy.push(h.manifest.modelSlots().active)
  if(o.sessionId===claims[0]!.executionSessionId)await first.promise
  else if(o.sessionId!==epoch.executionSessionId)await others.promise
  yield {type:'usage',usage:{inputTokens:20,outputTokens:8}}
  yield {type:'finish',reason:{kind:'stop'}}
 }
 const jobs:Promise<unknown>[]=[]
 try{
  for(const [i,claim] of claims.entries()){
   jobs.push(h.deliver(workers[i],claim))
   if(i<slots)await vi.waitFor(()=>expect(h.requests).toHaveLength(i+1))
   await vi.waitFor(()=>expect(h.manifest.modelSlots()).toEqual({active:Math.min(i+1,slots),queued:Math.max(i+1-slots,0),limit:slots}))
  }
  router.agent.followup({id:h.llm.MessageId(batch.messageId),role:'user',source:{kind:'user'},content:[{type:'text',text:batch.content}]})
  jobs.push(router.agent.whenIdle())
  await vi.waitFor(()=>expect(h.manifest.modelSlots()).toEqual({active:slots,queued:4-slots,limit:slots}))
  await vi.waitFor(()=>expect(h.requests).toHaveLength(slots))
  expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(0)
  expect(h.rows('SELECT * FROM run_model_charges')).toHaveLength(slots)
  first.resolve()
  await vi.waitFor(()=>expect(h.requests.length).toBeGreaterThan(slots))
  expect(h.requests[slots].sessionId).toBe(epoch.executionSessionId)
  others.resolve();await Promise.all(jobs)
  expect(h.requests.filter(r=>r.sessionId!==epoch.executionSessionId).map(r=>r.sessionId)).toEqual(claims.map(c=>c.executionSessionId))
  expect(Math.max(...busy)).toBe(slots)
  expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:slots})
  expect(h.rows('SELECT * FROM router_model_charges')).toHaveLength(1)
  expect(h.rows('SELECT * FROM run_model_charges')).toHaveLength(3)
 }finally{
  first.resolve();others.resolve();await Promise.allSettled(jobs);await router.dispose()
 }
})

it('admits host-approved capability tools at the wire and rejects registered tools outside that list',async()=>{
 const h=await fixture(),claim=h.create()
 h.options.tools=['assistant_worker_context','assistant_worker_report','bash']
 h.options.capabilityTools=['bash']
 await h.deliver(await h.agent(claim),claim)
 expect(h.requests.length).toBeGreaterThan(0)
 expect(h.requests[0].tools.map((tool:any)=>tool.name).sort()).toEqual(['assistant_worker_context','assistant_worker_report','bash'].sort())
 const blocked=await fixture(),other=blocked.create()
 blocked.options.tools=['assistant_worker_context','assistant_worker_report','bash']
 blocked.options.capabilityTools=['read']
 await blocked.deliver(await blocked.agent(other),other)
 expect(blocked.requests).toEqual([])
 expect(blocked.runtime.budget(other).calls).toBe(0)
})
