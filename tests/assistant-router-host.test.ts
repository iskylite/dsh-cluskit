import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {installPolicySettings} from '../packages/plugin-ops-ui/src/settings-policy.ts'
import {seedPolicy,policyState} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='router-host-fixture'
async function fixture(beforeHost?:(ctx:any)=>void,beforeStore?:(home:string)=>void,fresh=false){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-router-host-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Bounded Router host fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
 beforeStore?.(home)
 await ctx.plugin(Ops)
 ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare("INSERT OR IGNORE INTO mcp_session_authority VALUES(1,'assistant')").run();if(!fresh&&!tx.prepare('SELECT 1 FROM model_routing_policies').get())seedPolicy(tx,{provider,model:'router'},Date.now())})
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 // This suite isolates Router consumption. Its real shared RSI gate remains
 // installed; the separate Worker consumer is deliberately not mounted.
 const {registerWorker:_worker,...routerManifest}=manifest
 ctx.provide('rsiEval',{manifest:routerManifest})
 const sent:any[]=[],created:any[]=[]
 let sequence=0,mode:'accept'|'invalid'|'span-correct'|'query'|'mixed'|'hold'='accept',target='',release:(()=>void)|undefined,entered:(()=>void)|undefined
 class Adapter extends llm.LlmAdapter {
  async listModels(p:string){return Promise.all(['native','manual','worker'].map(id=>this.resolveModel(p,id)))}
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
  async *stream(o:any){
   sent.push(o)
   if(mode==='hold'){entered?.();await new Promise<void>(done=>{release=done});o.signal.throwIfAborted()}
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   let body=JSON.parse(user.content[0].text);body=body.frozenBatch??body
   const history=o.messages.slice(o.messages.indexOf(user)+1)
   const prior=history.filter((m:any)=>m.role==='tool').map((m:any)=>{try{return JSON.parse(m.content[0].text)}catch{return null}}).find((q:any)=>q?.snapshotId)
   let name='assistant_router_propose',args:any
   if((mode==='query'||mode==='mixed')&&!prior){name='assistant_router_search';args={query:target,limit:16}}
   else args={decisions:body.inputs.map((input:any)=>{
    if(mode==='invalid')return {inputId:input.inputId,intents:[{kind:'accept',quote:'不存在于原文的片段',title:'不得创建'}]}
    if(mode==='span-correct'&&sent.length===1)return {inputId:input.inputId,intents:[{kind:'accept',quote:input.content,span:{start:0,end:input.content.length-1},title:'待纠正的提案'}]}
    if(mode==='query')return {inputId:input.inputId,intents:[{kind:'query',quote:input.content,querySnapshotId:prior.snapshotId}]}
    if(mode==='mixed'){
     const parts=input.content.split('；')
     return {inputId:input.inputId,intents:[{kind:'query',quote:parts[0],querySnapshotId:prior.snapshotId},{kind:'control',quote:parts[1],taskId:target,expectedRevision:1,expectedControlRevision:1,controlIntent:'pause'},{kind:'accept',quote:parts[2],title:'新的独立任务'}]}
    }
    return {inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'独立任务 '+input.inputId}]}
   })}
   const id='router-tool-'+(++sequence),raw=JSON.stringify(args)
   yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
   yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 if(fresh)await ctx.plugin((await load('@deepseek-ai/dsh-agent-default-model')).default,{provider,model:'native'})
 const display=(await ctx.agents.create({sessionId:'assistant'})).agent
 beforeHost?.(ctx)
 ctx.on('agent/created',({agent}:any)=>created.push({id:agent.id,header:agent.session.header,inherited:agent.session.inheritedEventCount}))
 for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
 let host!:ReturnType<typeof installOpsUiHost>
 await ctx.plugin({name:'real-router-host-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner)}})
 const admit=(messageId:string,content:string)=>host.admission.admit({sessionId:'assistant',clientMessageId:messageId,content})
 return {ctx,host,home,sent,created,display,admit,setMode:(next:typeof mode)=>{mode=next},setTarget:(id:string)=>{target=id},
  held:()=>new Promise<void>(done=>{entered=done}),release:()=>release?.(),async close(){release?.();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}}
}

it('consumes persisted inputs that had not entered a batch when the cognition host starts',async()=>{
 const h=await fixture(ctx=>ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'before-start',content:'启动前尚未开始判断的委托'}))
 try{
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
 }finally{await h.close()}
})

it('keeps a prepared batch from a retired owner frozen on startup without sending its input again',async()=>{
 let batchId=''
 const h=await fixture(undefined,home=>{
  const handle=openStore(home,()=>{}),owner=acquireRuntimeOwner(home,'embedded'),db=handle.db
  try{
   db.writeTx(tx=>{tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();seedPolicy(tx,{provider,model:'router'},Date.now())})
   const inbox=new Ops.AssistantInbox(db),router=new Ops.RouterState(db,owner)
   const input=inbox.admit({sessionId:'assistant',clientMessageId:'before-crash',content:'旧认知宿主已冻结的原委托'})
   const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:provider+'/router',policyRevision:1})
   batchId=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'旧认知宿主已冻结的原委托'}]}}).batchId
  }finally{owner.close();handle.close()}
 })
 try{
  await h.host.admission.whenIdle()
  expect(h.sent).toEqual([])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM assistant_route_batches WHERE batch_id=?').get(batchId).state)).toBe('prepared')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM router_epoch_batches WHERE batch_id=?').get(batchId).state)).toBe('unknown')
  expect(h.ctx.cluskitDb.assistantInbox.pendingForRouter('assistant',16)).toEqual([])
 }finally{await h.close()}
})

it('batches admissions on a real restricted Router Agent and reuses the same private epoch Session with native history',async()=>{
 const h=await fixture()
 try{
  h.admit('one','先建立第一个独立任务');h.admit('two','同时建立第二个独立任务')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(2)
  h.admit('three','再建立第三个独立任务');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(h.created).toHaveLength(1)
  expect(h.sent[1].sessionId).toBe(h.sent[0].sessionId)
  expect(JSON.stringify(h.sent[1].messages)).toContain('先建立第一个独立任务')
  expect(h.created[0].header.cwd).toContain('/workspaces/router/')
  expect(h.created[0].header.isSeeded).toBeFalsy();expect(h.created[0].inherited).toBe(0)
  for(const q of h.sent)expect(q.tools.map((t:any)=>t.name).sort()).toEqual(['assistant_router_propose','assistant_router_read','assistant_router_search'])
  expect((await h.display.session.readEvents()).filter((e:any)=>e.type==='turn/start')).toHaveLength(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_epoch_batches WHERE state='applied'").get().n)).toBe(2)
 }finally{await h.close()}
})

it('uses a persisted local query snapshot for mixed query/control/accept without inventing facts or broadcasting inputs',async()=>{
 const h=await fixture()
 try{
  h.admit('original','先建一个被查询的任务');await h.host.admission.whenIdle()
  const task=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT id FROM tasks').get().id)
  h.setTarget(task);h.setMode('mixed')
  h.admit('mixed','查询当前任务；暂停这个任务；新建任务：只读整理报告');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(3)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT control_intent FROM tasks WHERE id=?').get(task).control_intent)).toBe('pause')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_query_snapshots WHERE kind='search'").get().n)).toBe(1)
  expect(h.ctx.cluskitDb.assistantInbox.timeline('assistant').some((m:any)=>m.kind==='reply'&&m.content.includes(task))).toBe(true)
 }finally{await h.close()}
})

it('defers after invalid raw proposals exhaust the bounded calls without spinning, then permits an explicit retry',async()=>{
 const h=await fixture()
 try{
  h.setMode('invalid');h.admit('invalid','保留这项完整委托');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(8)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_proposals WHERE raw_text<>\'\'').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE runtime_state SET quarantine_reason='unrelated local commit'").run())
  await h.host.admission.whenIdle();expect(h.sent).toHaveLength(8)
  h.setMode('accept');h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(9)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
 }finally{await h.close()}
})

it('keeps an incorrect raw span in native JSONL and charges both model attempts when the model corrects it',async()=>{
 const h=await fixture()
 try{
  h.setMode('span-correct');h.admit('wrong-span','完整保留这段包含中文和表情😀的原委托');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_model_charges').get().n)).toBe(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM rsi_wire_attempts').get().n)).toBe(2)
  const read=await h.ctx.sessionPersistence.open(h.sent[0].sessionId,'read')
  let events:any[]
  try{events=(await read.read()).events}finally{await read.close()}
  const calls=events.filter(e=>e.type==='tool/call'&&e.data.name==='assistant_router_propose')
  expect(calls).toHaveLength(2)
  const bad=JSON.parse(calls[0].data.arguments).decisions[0].intents[0]
  expect(bad.span.end).toBe(bad.quote.length-1)
  expect(events.some(e=>e.type==='tool/result'&&e.data.message.toolCallId===calls[0].data.callId&&e.data.message.isError&&JSON.stringify(e.data).includes('assistant_intent_span_mismatch'))).toBe(true)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_proposals').get().n)).toBe(1)
 }finally{await h.close()}
})

it('applies no proposal when the raw native tool call cannot be flushed',async()=>{
 let failed=false
 const h=await fixture(ctx=>{
  const flush=ctx.sessions.flush.bind(ctx.sessions)
  ctx.sessions.flush=async(session:any)=>{
   if((await session.readEvents()).some((e:any)=>e.type==='tool/call'&&e.data.name==='assistant_router_propose')){failed=true;return false}
   return flush(session)
  }
 })
 try{
  h.admit('flush-failed','原生调用写盘失败时不得创建任务');await h.host.admission.whenIdle()
  expect(failed).toBe(true)
  expect(h.sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_proposals WHERE raw_text<>\'\'').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM assistant_route_batches WHERE state='prepared'").get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_epoch_batches WHERE state='unknown'").get().n)).toBe(1)
 }finally{await h.close()}
})

it('rotates the actual Router epoch after bounded batches while preserving indexed state and not replaying committed inputs',async()=>{
 const h=await fixture()
 try{
  for(let i=0;i<10;i++){h.admit('epoch-'+i,'独立的小委托 '+i);await h.host.admission.whenIdle()}
  expect(h.sent).toHaveLength(10)
  expect(new Set(h.sent.map(q=>q.sessionId)).size).toBeGreaterThan(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(10)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_checkpoints').get().n)).toBeGreaterThan(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_epoch_batches WHERE state='applied'").get().n)).toBe(10)
  expect(h.sent.every(q=>Buffer.byteLength(JSON.stringify({...q,signal:undefined}))<=65536)).toBe(true)
 }finally{await h.close()}
},15_000)

it('uses real public DSH compaction transactions to reduce closed history before hard rotation',async()=>{
 const h=await fixture()
 try{
  for(let i=0;i<7;i++){h.admit('compact-'+i,'有界长委托 '+i+' '+('source-'+i+' ').repeat(420));await h.host.admission.whenIdle()}
  const rows=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT execution_session_id FROM router_epochs').all())
  const events:any[]=[]
  for(const row of rows){const read=await h.ctx.sessionPersistence.open(row.execution_session_id,'read');try{events.push(...(await read.read()).events)}finally{await read.close()}}
  expect(events.some(e=>e.type==='compaction/start')).toBe(true)
  expect(events.some(e=>e.type==='compaction/end')).toBe(true)
  expect(events.some(e=>e.type==='user/message'&&e.data.source.kind==='compact-checkpoint')).toBe(true)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_carriers WHERE json_extract(source_json,'$.kind')='compact-checkpoint'").get().n)).toBeGreaterThan(0)
  const diagnostics=h.ctx.cluskitDb.readTx((tx:any)=>({batches:tx.prepare('SELECT state,error FROM assistant_route_batches').all(),epochs:tx.prepare('SELECT state FROM router_epochs').all(),proposals:tx.prepare('SELECT stale_reason FROM router_proposals').all()}))
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n),JSON.stringify({sent:h.sent.length,...diagnostics})).toBe(7)
  expect(h.sent).toHaveLength(7)
 }finally{await h.close()}
},15_000)

it('freezes a running batch and handles a message arriving mid-inference only in the next native turn',async()=>{
 const h=await fixture()
 try{
  h.setMode('hold');const entered=h.held()
  const first=h.admit('during-first','第一批的确定委托')
  await entered
  const second=h.admit('during-second','推理中途到达的新委托')
  h.setMode('accept');h.release();await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  const inputs=(q:any)=>{const user=[...q.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'));return JSON.parse(user.content[0].text).inputs.map((x:any)=>x.inputId)}
  expect(inputs(h.sent[0])).toEqual([first.inputId])
  expect(inputs(h.sent[1])).toEqual([second.inputId])
  expect(h.sent[0].sessionId).toBe(h.sent[1].sessionId)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(2)
 }finally{await h.close()}
})

it('routes a seventeenth fresh input when sixteen earlier failures are durably deferred',async()=>{
 const h=await fixture()
 try{
  const inbox=h.ctx.cluskitDb.assistantInbox,router=h.ctx.cluskitDb.router
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:provider+'/router',policyRevision:1})
  for(let i=0;i<16;i++){
   const input=inbox.admit({sessionId:'assistant',clientMessageId:'deferred-'+i,content:'旧失败 '+i})
   const batch=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'旧失败 '+i}]}})
   router.failBatch(batch,{code:'known_local_failure',indeterminate:false})
   inbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions:[{inputId:input.inputId,kind:'unavailable',reply:'保留待明确重试'}]})
   router.markApplied(batch)
  }
  h.admit('fresh-after-sixteen','第十七条正常委托')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(router.deferredInputIds('assistant')).toHaveLength(16)
 }finally{await h.close()}
})

it('applies an already persisted proposal through the runtime without sending the model again',async()=>{
 const h=await fixture()
 try{
  const inbox=h.ctx.cluskitDb.assistantInbox,router=h.ctx.cluskitDb.router
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'saved-result',content:'已有持久提案的委托'})
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:provider+'/router',policyRevision:1})
  const batch=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'已有持久提案的委托'}]}})
  router.storeProposal(batch,JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'accept',quote:'已有持久提案的委托',title:'从持久结果恢复'}]}]}))
  h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent).toEqual([])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM router_epoch_batches WHERE batch_id=?').get(batch.batchId).state)).toBe('applied')
 }finally{await h.close()}
})

for(const mode of ['invalid','unavailable','legacy-invalid'] as const)it('defers a stored '+mode+' result until an explicit owner retry',async()=>{
 const h=await fixture(ctx=>{
  const inbox=ctx.cluskitDb.assistantInbox,router=ctx.cluskitDb.router,content='保存结果后尚未应用的原委托'
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'stored-'+mode,content})
  const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[mode==='unavailable'?{kind:'unavailable',quote:content,reply:'模型缺少必要信息，保留原委托'}:{kind:'accept',quote:'不是用户原文',title:'不得自动创建'}]}]})
  if(mode==='legacy-invalid'){
   const batch=inbox.beginRoute('assistant',[input.inputId],provider+'/router',1,{inputs:[{inputId:input.inputId,content}]})
   inbox.storeRouteResult(batch.attemptId,raw)
  }else{
   const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:provider+'/router',policyRevision:1})
   const batch=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}})
   router.storeProposal(batch,raw)
  }
 })
 try{
  await h.host.admission.whenIdle()
  expect(h.sent).toEqual([])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.router.deferredInputIds('assistant')).toHaveLength(1)
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE runtime_state SET quarantine_reason='unrelated commit after recovery'").run())
  await h.host.admission.whenIdle();expect(h.sent).toEqual([])
  h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
 }finally{await h.close()}
})

it('keeps new assistant inputs durable without inheriting the native default and uses only explicitly saved roles',async()=>{
 const h=await fixture(undefined,undefined,true)
 try{
  const db=h.ctx.cluskitDb
  expect(h.ctx.agentDefaultModel.currentSelection()).toEqual({provider,model:'native'})
  const receipt=h.admit('first','请保留我的原始委托');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(0)
  expect(db.readTx(policyState)).toMatchObject({revision:1,active:{router:null,worker:null}})
  expect(db.assistantInbox.pendingForRouter('assistant',16).map((q:any)=>q.inputId)).toEqual([receipt.inputId])
  const settings=installPolicySettings(h.ctx)
  await settings.save({expectedRevision:1,mode:'staged_routing',router:{provider,model:'manual'},worker:{provider,model:'worker'},eval:null})
  expect(h.sent).toHaveLength(0)
  h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent.map(q=>q.model)).toEqual(['manual'])
  expect(db.readTx((tx:any)=>tx.prepare('SELECT model_ref FROM task_runs').all())).toEqual([{model_ref:provider+'/worker'}])
  await settings.save({expectedRevision:2,mode:'staged_routing',router:null,worker:null,eval:null})
  h.admit('second','撤销后请保留');await h.host.admission.whenIdle()
  expect(h.sent.map(q=>q.model)).toEqual(['manual'])
  expect(db.readTx(policyState).effectiveNext.mode).toBe('deterministic_only')
 }finally{await h.close()}
})
