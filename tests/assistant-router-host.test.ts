import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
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
async function fixture(beforeHost?:(ctx:any)=>void,beforeStore?:(home:string)=>void,fresh=false,unsealed=false,afterHost?:(ctx:any)=>void){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-router-host-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Bounded Router host fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
 beforeStore?.(home)
 await ctx.plugin(Ops)
 ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare("INSERT OR IGNORE INTO mcp_session_authority VALUES(1,'assistant')").run();if(!fresh&&!tx.prepare('SELECT 1 FROM model_routing_policies').get())seedPolicy(tx,{provider,model:'router'},Date.now())})
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:unsealed?[]:[provider]})
 // This suite isolates Router consumption. Its real shared RSI gate remains
 // installed; the separate Worker consumer is deliberately not mounted.
 const {registerWorker:_worker,...routerManifest}=manifest
 ctx.provide('rsiEval',{manifest:routerManifest})
 const sent:any[]=[],created:any[]=[]
 let sequence=0,mode:'ignore'|'pause'|'attach'|'revise'|'timeout'|'intermediate'|'intermediateUnknown'|'intermediateTruncated'|'intermediateEmpty'|'business'|'independent'|'dependent'|'text'|'empty'|'truncated'|'light'|'discussion'|'accept'|'invalid'|'span-correct'|'query'|'mixed'|'hold'|'chat-triage'='accept',target='',release:(()=>void)|undefined,entered:(()=>void)|undefined
 let chatHandler:((o:any)=>AsyncGenerator<any>)|undefined
 let routerHandler:((o:any)=>AsyncGenerator<any>)|undefined
 class Adapter extends llm.LlmAdapter {
  async listModels(p:string){return Promise.all(['native','manual','worker'].map(id=>this.resolveModel(p,id)))}
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
  async *stream(o:any){
   sent.push(o)
   if(!o.tools?.length&&chatHandler){yield* chatHandler(o);return}
   if(o.tools?.length&&routerHandler){yield* routerHandler(o);return}
   if(mode==='timeout'){
    await new Promise<void>(done=>o.signal.addEventListener('abort',()=>done(),{once:true}))
    o.signal.throwIfAborted()
   }
   if(mode==='hold'){entered?.();await new Promise<void>(done=>{release=done});o.signal.throwIfAborted()}
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   let body=JSON.parse(user.content[0].text);body=body.frozenBatch??body
   if(mode.startsWith('intermediate')&&sent.length>1||mode==='text'||mode==='empty'||mode==='truncated'){
    const text=mode==='empty'||mode==='intermediateEmpty'?'':mode==='text'?'PUBLIC_REPLY\n'+target:target
    yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text}
    yield {type:'block-end',index:0,block:{type:'text',text}}
    yield {type:'usage',usage:mode==='intermediateUnknown'?{inputTokens:100,outputTokens:20,totalTokens:1}:{inputTokens:100,outputTokens:20}}
    yield {type:'finish',reason:{kind:mode==='truncated'||mode==='intermediateTruncated'?'max-tokens':'stop'}};return
   }
   const history=o.messages.slice(o.messages.indexOf(user)+1)
   const prior=history.filter((m:any)=>m.role==='tool').map((m:any)=>{try{return JSON.parse(m.content[0].text)}catch{return null}}).find((q:any)=>q?.snapshotId)
   let name='assistant_router_propose',args:any
   if((mode.startsWith('intermediate')||mode==='query'||mode==='mixed')&&!prior){name='assistant_router_search';args={query:target,limit:16}}
   else if(mode==='light')args={reply:target}
   else if(mode==='chat-triage'){
    args={decisions:body.inputs.map((input:any)=>input.content.startsWith('创建任务')
     ?{inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:input.content.slice(5)||'新任务'}]}
     :{inputId:input.inputId,intents:[{kind:'chat',quote:input.content}]})}
   }
   else args={decisions:body.inputs.map((input:any)=>{
    if(mode==='ignore')return {inputId:input.inputId,intents:[{kind:'ignore',quote:input.content}]}
    if(mode==='pause'||mode==='attach'||mode==='revise')return {inputId:input.inputId,intents:[{kind:mode==='pause'?'control':mode,quote:input.content,taskId:target,expectedRevision:1,expectedControlRevision:1,...mode==='pause'?{controlIntent:'pause'}:{}}]}
    if(mode==='business'&&input.content==='独立整理 B')return {inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'独立事项'}]}
    if(mode==='independent'||mode==='business')return {inputId:input.inputId,intents:[input.content==='暂停 A'?{kind:'control',quote:input.content,taskId:target,expectedRevision:99,expectedControlRevision:1,controlIntent:'pause'}:{kind:'reply',quote:input.content,reply:'你好！'}]}
    if(mode==='dependent')return {inputId:input.inputId,intents:[{kind:'control',quote:'先停止 A',taskId:target,expectedRevision:99,expectedControlRevision:1,controlIntent:'stop'},{kind:'accept',quote:'再启动 B',title:'B'}]}
    if(mode==='discussion')return {inputId:input.inputId,intents:[{kind:'reply',quote:'先解释 RDMA',reply:'远程直接内存访问'},{kind:'accept',quote:'再帮我排查节点 A 的网络',title:'节点 A 网络'}]}
    if(mode==='invalid')return {inputId:input.inputId,intents:[{kind:'accept',quote:'不存在于原文的片段',title:'不得创建'}]}
    if(mode==='span-correct'&&sent.length===1)return {inputId:input.inputId,intents:[{kind:'accept',quote:input.content,span:{start:0,end:input.content.length-1},title:'待纠正的提案'}]}
    if(mode==='query')return {inputId:input.inputId,intents:[{kind:'query',quote:input.content,querySnapshotId:prior.snapshotId}]}
    if(mode==='mixed'){
     const parts=input.content.split('；')
     return {inputId:input.inputId,intents:[{kind:'query',quote:parts[0],querySnapshotId:prior.snapshotId},{kind:'control',quote:parts[1],taskId:target,expectedRevision:1,expectedControlRevision:1,controlIntent:'pause'},{kind:'accept',quote:parts[2],title:'新的独立任务'}]}
    }
    return {inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'独立任务 '+input.inputId}]}
   })}
   if(mode==='business')args.independentInputs=true
   const id='router-tool-'+(++sequence),raw=JSON.stringify(args)
   yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
   yield {type:'usage',usage:mode==='accept'?{inputTokens:1707,outputTokens:385,cacheReadTokens:2048,totalTokens:4140}:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 if(fresh)await ctx.plugin((await load('@deepseek-ai/dsh-agent-default-model')).default,{provider,model:'native'})
 const display=(await ctx.agents.create({sessionId:'assistant'})).agent
 beforeHost?.(ctx)
 ctx.on('agent/created',({agent}:any)=>created.push({id:agent.id,header:agent.session.header,inherited:agent.session.inheritedEventCount}))
 for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
 let host!:ReturnType<typeof installOpsUiHost>
 await ctx.plugin({name:'real-router-host-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner);afterHost?.(inner)}})
 const admit=(messageId:string,content:string,referenceTaskId?:string)=>host.admission.admit({sessionId:'assistant',clientMessageId:messageId,content,...referenceTaskId?{referenceTaskId}:{}})
 return {ctx,host,home,sent,created,display,admit,setMode:(next:typeof mode)=>{mode=next},setTarget:(id:string)=>{target=id},setChatHandler:(fn:typeof chatHandler)=>{chatHandler=fn},setRouterHandler:(fn:typeof routerHandler)=>{routerHandler=fn},
  held:()=>new Promise<void>(done=>{entered=done}),release:()=>release?.(),async close(){release?.();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}}
}

it('recovers committed intake after the host provides cards without rerouting',async()=>{
 const offer=vi.fn(async()=>undefined)
 const h=await fixture(ctx=>{
  const inbox=ctx.cluskitDb.assistantInbox
  const {inputId}=inbox.admit({sessionId:'assistant',clientMessageId:'saved',content:'请执行配置检查 node:test'})
  inbox.commit({sessionId:'assistant',requestKey:'saved',decisions:[{inputId,kind:'accept',title:'配置检查',intakeKind:'config_check',targets:['node:test']}]})
 },undefined,false,false,ctx=>ctx.provide('cluskitUi',{cards:{offer}}))
 try{
  await h.host.admission.whenIdle()
  expect(offer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({sessionId:'assistant',action:'intake.gaps'}))
  expect(h.sent).toHaveLength(0)
 }finally{await h.close()}
})

it('consumes persisted inputs that had not entered a batch when the cognition host starts',async()=>{
 const h=await fixture(ctx=>ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'before-start',content:'启动前尚未开始判断的委托'}))
 try{
  await h.host.admission.whenIdle()
  const charge=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state,usage_json FROM router_model_charges').get())
  expect(charge.state).toBe('known')
  expect(JSON.parse(charge.usage_json)).toMatchObject({cacheReadTokens:2048,totalTokens:4140})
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
  h.setMode('text');h.setTarget('单独回答')
  h.admit('after-crash','新来的普通追问');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  expect(JSON.stringify(h.sent[0].messages)).not.toContain('旧认知宿主已冻结的原委托')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM router_epoch_batches WHERE batch_id=?').get(batchId).state)).toBe('unknown')
 }finally{await h.close()}
})

it('gives each admission one turn on a real restricted Router Agent and reuses the same private epoch Session with native history',async()=>{
 const h=await fixture()
 try{
  h.admit('one','先建立第一个独立任务');h.admit('two','同时建立第二个独立任务')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(2)
  h.admit('three','再建立第三个独立任务');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(3)
  expect(h.created).toHaveLength(1)
  expect(h.sent.map(q=>JSON.parse(q.messages.findLast((m:any)=>m.role==='user'&&m.source?.kind==='user').content[0].text).inputs.map((i:any)=>i.content))).toEqual([
   ['先建立第一个独立任务'],['同时建立第二个独立任务'],['再建立第三个独立任务'],
  ])
  expect(h.sent[1].sessionId).toBe(h.sent[0].sessionId)
  expect(JSON.stringify(h.sent[1].messages)).toContain('先建立第一个独立任务')
  expect(h.created[0].header.cwd).toContain('/workspaces/router/')
  expect(h.created[0].header.isSeeded).toBeFalsy();expect(h.created[0].inherited).toBe(0)
  for(const q of h.sent)expect(q.tools.map((t:any)=>t.name).sort()).toEqual(['assistant_router_asset_fact','assistant_router_platform_catalog','assistant_router_propose','assistant_router_read','assistant_router_search','assistant_router_task_summary'])
  expect((await h.display.session.readEvents()).filter((e:any)=>e.type==='turn/start')).toHaveLength(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_epoch_batches WHERE state='applied'").get().n)).toBe(3)
 }finally{await h.close()}
})

it('does not use even a persisted search snapshot as the owner selection for a mixed query/control/accept',async()=>{
 const h=await fixture()
 try{
  h.admit('original','先建一个被查询的任务');await h.host.admission.whenIdle()
  const task=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT id FROM tasks').get().id)
  h.setTarget(task);h.setMode('mixed')
  h.admit('mixed','查询当前任务；暂停这个任务；新建任务：只读整理报告');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(4)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT control_intent FROM tasks WHERE id=?').get(task).control_intent)).toBe('run')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM router_query_snapshots WHERE kind='search'").get().n)).toBe(1)
  expect(h.ctx.cluskitDb.assistantInbox.timeline('assistant').some((m:any)=>m.kind==='reply'&&m.content.includes('处理哪项任务')&&!m.content.includes(task))).toBe(true)
 }finally{await h.close()}
})

it('defers after invalid raw proposals exhaust the bounded calls without spinning, then permits an explicit retry',async()=>{
 const h=await fixture()
 try{
  h.setMode('invalid');h.admit('invalid','保留这项完整委托');await h.host.admission.whenIdle()
  const attempts=h.sent.length
  expect(attempts).toBeGreaterThan(0);expect(attempts).toBeLessThanOrEqual(8)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_proposals WHERE raw_text<>\'\'').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE runtime_state SET quarantine_reason='unrelated local commit'").run())
  await h.host.admission.whenIdle();expect(h.sent).toHaveLength(attempts)
  h.setMode('accept');h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(attempts+1)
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
  // The overview no longer repeats the current input. Size the fixture to
  // cross the 48 KiB soft boundary before hitting the 64 KiB wire cap.
  for(let i=0;i<7;i++){h.admit('compact-'+i,'有界长委托 '+i+' '+('source-'+i+' ').repeat(500));await h.host.admission.whenIdle()}
  const rows=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT execution_session_id FROM router_epochs').all())
  const cuts=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT reason,history_bytes FROM router_checkpoints').all())
  expect(cuts.some((c:any)=>c.reason==='native_compaction'&&c.history_bytes>=48*1024&&c.history_bytes<=64*1024)).toBe(true)
  expect(cuts.some((c:any)=>c.reason==='input_history_boundary')).toBe(false)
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
  expect(db.assistantInbox.pending('assistant',16).map((q:any)=>q.inputId)).toEqual([receipt.inputId])
  expect(db.assistantInbox.pendingForRouter('assistant',16)).toEqual([])
  expect(h.host.admission.timeline('assistant').modelUnavailable).toBe(true)
  const settings=installPolicySettings(h.ctx)
  await settings.save({expectedRevision:1,mode:'staged_routing',router:{provider,model:'manual'},worker:{provider,model:'worker'},eval:null})
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(0)
  h.host.admission.retry('assistant');await h.host.admission.whenIdle()
  expect(h.sent.map(q=>q.model)).toEqual(['manual'])
  expect(db.readTx((tx:any)=>tx.prepare('SELECT model_ref FROM task_runs').all())).toEqual([{model_ref:provider+'/worker'}])
  await expect(settings.save({expectedRevision:2,mode:'staged_routing',router:null,worker:null,eval:null})).rejects.toThrow('invalid_assistant_policy')
  db.writeTx((tx:any)=>tx.prepare("UPDATE model_routing_policies SET router_model_ref=NULL, worker_model_ref=NULL, revision=revision+1 WHERE is_active_assistant=1").run())
  h.admit('second','撤销后请保留');await h.host.admission.whenIdle()
  expect(h.sent.map(q=>q.model)).toEqual(['manual'])
  expect(db.readTx(policyState).effectiveNext.router).toBeNull()
 }finally{await h.close()}
})

it('answers a conversation with both lightweight and completed text replies without dispatching work',async()=>{
 const h=await fixture()
 try{
  const turns=[['你好','你好，有什么可以帮你？'],['你现在可以干什么？','可以回答问题、查询任务。'],['具体哪些要我确认？','受控操作需要单独确认。'],['什么是 RDMA？','远程直接内存访问'],['简单点','两台机器直接传数据'],['只讨论，先别执行','好的，我们先讨论。']]
  for(const [i,[question,answer]] of turns.entries()){
   h.setMode(i%2?'light':'text');h.setTarget(answer!);h.admit('chat-'+i,question!);await h.host.admission.whenIdle()
   expect(h.ctx.cluskitDb.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)).toEqual(turns.slice(0,i+1).map(t=>t[1]))
  }
  expect(h.sent).toHaveLength(6)
  expect(JSON.stringify(h.sent[2].messages)).toContain('可以回答问题、查询任务。')
  expect(JSON.stringify(h.sent[1].messages)).toContain('capabilities')
  for(const table of ['tasks','task_runs','ops_operations'])expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM '+table).get().n)).toBe(0)
  h.setMode('discussion');h.admit('mixed-chat','先解释 RDMA，再帮我排查节点 A 的网络');await h.host.admission.whenIdle()
  h.admit('mixed-chat','先解释 RDMA，再帮我排查节点 A 的网络');await h.host.admission.whenIdle()
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT requirements FROM tasks').all())).toEqual([{requirements:'再帮我排查节点 A 的网络'}])
  expect(h.ctx.cluskitDb.assistantInbox.timeline('assistant').filter((m:any)=>m.content==='远程直接内存访问')).toHaveLength(2)
 }finally{await h.close()}
})
it.each(['empty','truncated'] as const)('never publishes unbound or incomplete text (%s)',async mode=>{
 const h=await fixture()
 try{
  h.setMode(mode);h.setTarget('不能展示')
  const {inputId}=h.admit('a','讨论一下')
  await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb
  expect(db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply')).toEqual([])
  expect(db.router.deferredInputIds('assistant')).toEqual([inputId])
  expect(h.host.admission.timeline('assistant')).toMatchObject({
   deferredCount:1,messageStates:[{root:inputId,inputId,phase:'deferred',reason:mode==='truncated'?'truncated':'incomplete'}],
  })
  expect(h.sent).toHaveLength(1)
 }finally{await h.close()}
})

it('preserves an independent reply on stale control but never runs dependent work',async()=>{
 const h=await fixture()
 try{
  h.admit('a','任务 A');await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb
  const task=db.readTx((d:any)=>d.prepare('SELECT id FROM tasks').get().id)
  h.setTarget(task)
  h.setMode('independent')
  const stale=h.admit('pause','暂停 A',task)
  h.admit('chat','你好🙂');await h.host.admission.whenIdle()
  const count=()=>db.assistantInbox.timeline('assistant').filter((m:any)=>m.content==='你好！').length
  expect(count()).toBe(1)
  expect(db.router.deferredInputIds('assistant')).toEqual([stale.inputId])
  h.setMode('dependent');h.admit('both','先停止 A，再启动 B',task);await h.host.admission.whenIdle()
  expect(db.readTx((d:any)=>d.prepare('SELECT control_intent FROM tasks').all())).toEqual([{control_intent:'run'}])
  expect(db.router.deferredInputIds('assistant')).toHaveLength(2)
  expect(count()).toBe(1)
 }finally{await h.close()}
})

it('isolates an explicitly independent delegation on live apply and on crash recovery',async()=>{
 for(const stored of [true,false]){
  const h=await fixture(ctx=>{
   if(!stored)return
   const {assistantInbox:inbox,router}=ctx.cluskitDb
   const inputs=['暂停 A','独立整理 B'].map(content=>({inputId:inbox.admit({sessionId:'assistant',clientMessageId:content,content}).inputId,content}))
   const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:provider+'/router',policyRevision:1})
   const batch=router.beginBatch(epoch,{inputIds:inputs.map(i=>i.inputId),manifest:{inputs}})
   router.storeProposal(batch,JSON.stringify({independentInputs:true,decisions:inputs.map(({inputId,content},i)=>({inputId,intents:[i?{kind:'accept',quote:content,title:'B'}:{kind:'control',quote:content,taskId:'expired',controlIntent:'pause',expectedRevision:1,expectedControlRevision:1}]}))}))
  })
  try{
   if(!stored){h.setMode('business');h.setTarget('expired');h.admit('pause','暂停 A');h.admit('new','独立整理 B')}
   await h.host.admission.whenIdle()
   const db=h.ctx.cluskitDb
   expect(h.sent).toHaveLength(stored?0:3)
   expect(db.readTx((d:any)=>d.prepare('SELECT requirements FROM tasks').all())).toEqual([{requirements:'独立整理 B'}])
   expect(db.assistantInbox.pending('assistant')).toEqual([])
   expect(db.router.deferredInputIds('assistant')).toHaveLength(0)
   expect(db.assistantInbox.timeline('assistant').some((m:any)=>m.kind==='reply'&&m.content.includes('处理哪项任务'))).toBe(true)
  }finally{await h.close()}
 }
})
it('accepts consecutive ordinary messages without classifying JSON or treating model text as a task receipt',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('text');h.setTarget('{"name":"测试","number":7}')
  h.admit('a','只回复一个 JSON 样例');h.admit('b','再回复一次')
  await h.host.admission.whenIdle()
  const turns=[['解释“已完成”','“已完成”表示一件事已经结束。'],['请翻译 completed','completed 的意思是结束了。'],
   ['请复述“已批准作业。”','已批准作业。'],['举一个 JSON 结构的例子','{"decisions":[]}'],
   ['帮我检查','你想检查哪台设备？'],['请解释这个术语','已暂停任务推进。']]
  for(const [question,reply] of turns){
   h.setTarget(reply!);h.admit(question!,question!);await h.host.admission.whenIdle()
  }
  expect(h.sent).toHaveLength(2+turns.length)
  expect(db.assistantInbox.timeline('assistant').filter((i:any)=>i.kind==='reply').map((i:any)=>i.content)).toEqual([
   '{"name":"测试","number":7}','{"name":"测试","number":7}',...turns.map(t=>t[1]),
  ])
  expect(db.router.deferredInputIds('assistant')).toEqual([])
  expect(db.readTx((d:any)=>d.prepare('SELECT DISTINCT kind,state FROM assistant_intents').all())).toEqual([{kind:'reply',state:'committed'}])
  for(const table of ['tasks','task_runs','ops_operations','assistant_input_ownership'])expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM '+table).get().n)).toBe(0)
 }finally{await h.close()}
},15_000)

it('does not let an ordinary unbound reply about an active task change its state or acquire ownership',async()=>{
 const h=await fixture()
 try{
  h.admit('first','整理资料');await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb
  const state=()=>db.readTx((d:any)=>['tasks','task_runs','ops_operations','assistant_input_ownership'].map(table=>d.prepare('SELECT * FROM '+table).all()))
  const prior=state()
  h.setMode('text');h.setTarget('要停止哪个任务？')
  h.admit('question','把它停了');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(db.assistantInbox.timeline('assistant').at(-1)).toMatchObject({kind:'reply',content:'要停止哪个任务？'})
  expect(state()).toEqual(prior)
 }finally{await h.close()}
})

it('requires the original owner task reference for mutations and never silently ignores unbound messages',async()=>{
 const h=await fixture()
 try{
  h.admit('first','整理资料');await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb,taskId=db.readTx((d:any)=>d.prepare('SELECT id FROM tasks').get().id)
  h.setTarget(taskId)
  const state=()=>db.readTx((d:any)=>['tasks','task_runs','ops_operations','assistant_input_ownership'].map(table=>d.prepare('SELECT * FROM '+table).all()))
  const prior=state()
  for(const mode of ['pause','attach','revise','ignore'] as const){
   h.setMode(mode);h.admit('plain-'+mode,mode==='pause'?'把它停了':'是')
   await h.host.admission.whenIdle()
   expect(state()).toEqual(prior)
   expect(db.assistantInbox.timeline('assistant').at(-1)).toMatchObject({kind:'reply',content:expect.stringContaining(mode==='ignore'?'具体帮你':'处理哪项任务')})
  }
  h.setMode('pause');h.admit('bound','请暂停任务',taskId);await h.host.admission.whenIdle()
  expect(db.readTx((d:any)=>d.prepare('SELECT control_intent,control_revision FROM tasks').all())).toEqual([{control_intent:'pause',control_revision:2}])
  expect(h.sent).toHaveLength(10)
 }finally{await h.close()}
},15_000)

it.each([
 ['先取消，告诉我实际查过没有。','伪造的查询结果'],
 ['先取消，告诉我实际查过没有。','已取消任务，设备检查已完成。'],
 ['先取消，告诉我实际查过没有。','没有匹配结果。'],
 ['帮我查查我上周的报告。','上周报告'],
])('only publishes a verified empty local receipt, never provider claims after search: %s / %s',async (question,text)=>{
 const h=await fixture()
 try{
  h.setMode('intermediate');h.setTarget(text)
  h.admit('intermediate',question);await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  const db=h.ctx.cluskitDb,rows=db.assistantInbox.timeline('assistant')
  expect(rows.map((i:any)=>i.content)).not.toContain(text)
  expect(rows.at(-1)).toMatchObject({kind:'reply',content:'我只查了当前助手的任务记录，没找到匹配任务，未执行其他操作。如需处理某个任务，请从任务清单中引用它。'})
  expect(db.router.deferredInputIds('assistant')).toEqual([])
  expect(db.readTx((d:any)=>d.prepare('SELECT state FROM router_model_charges').all())).toEqual([{state:'known'},{state:'known'}])
  for(const t of ['tasks','ops_operations','mcp_connection_calls','discovery_scan_leases','action_transport_attempts'])expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM '+t).get().n)).toBe(0)
 }finally{await h.close()}
})

it.each(['intermediateUnknown','intermediateTruncated','intermediateEmpty'] as const)('keeps the original key unresolved after an unverified search final (%s)',async mode=>{
 const h=await fixture()
 try{
  h.setMode(mode);h.setTarget('已经取消了所有任务。')
  h.admit('search-not-complete','先取消，告诉我实际查过没有。');await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb
  expect(h.sent).toHaveLength(2)
  expect(db.assistantInbox.timeline('assistant').map((i:any)=>i.kind)).toEqual(['input'])
  if(mode==='intermediateUnknown'){
   expect(db.readTx((d:any)=>d.prepare('SELECT state FROM router_epoch_batches').all())).toEqual([{state:'unknown'}])
   expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_indeterminate_batches').get().n)).toBe(1)
  }else expect(db.router.deferredInputIds('assistant')).toHaveLength(1)
  expect(db.readTx((d:any)=>d.prepare('SELECT state FROM assistant_inputs').all())).toEqual([{state:'pending_route'}])
  if(mode==='intermediateUnknown')expect(db.readTx((d:any)=>d.prepare("SELECT count(*) n FROM router_model_charges WHERE state='unknown'").get().n)).toBe(1)
  expect(h.admit('search-not-complete','先取消，告诉我实际查过没有。').duplicate).toBe(true)
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
 }finally{await h.close()}
})

it('only redelivers presentation after the task transaction survived a display interruption',async()=>{
 let fail=true
 const h=await fixture(ctx=>{
  const flush=ctx.sessions.flush.bind(ctx.sessions)
  ctx.sessions.flush=async(session:any)=>{
   if(fail&&session.id==='assistant'&&(await session.readEvents()).some((e:any)=>e.type==='plugin:cluskit/assistant-output'&&e.data.kind==='reply'))return false
   return flush(session)
  }
 })
 try{
  h.setMode('discussion')
  h.admit('display-fault','先解释 RDMA，再帮我排查节点 A 的网络');await h.host.admission.whenIdle()
  expect(h.host.admission.timeline('assistant')).toMatchObject({pendingCount:0,deliveryPending:true})
  fail=false
  await h.host.admission.project('assistant');await h.host.admission.project('assistant')
  expect(h.host.admission.timeline('assistant')).toMatchObject({pendingCount:0,deliveryPending:false})
  expect((await h.display.session.readEvents()).filter((e:any)=>e.type==='plugin:cluskit/assistant-output'&&e.data.kind==='reply')).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(h.sent).toHaveLength(1)
 }finally{await h.close()}
})

it('cancels the active request on timeout and never retries an indeterminate send',async()=>{
 const h=await fixture(),real=setTimeout
 const timers=vi.spyOn(globalThis,'setTimeout').mockImplementation(((fn:()=>void,ms:number,...args:unknown[])=>real(fn,ms===90_000?300:ms,...args)) as typeof setTimeout)
 try{
  h.setMode('timeout');h.admit('timeout','超时测试');await h.host.admission.whenIdle()
  expect(h.host.admission.timeline('assistant').unresolvedAttempts).toHaveLength(1)
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT code FROM router_indeterminate_batches').get().code)).toBe('router_timeout')
  h.host.admission.wake('assistant');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
 }finally{timers.mockRestore();await h.close()}
})

it('preserves the current turn wire refusal rather than blaming the proposal, with no dispatch',async()=>{
 const h=await fixture(undefined,undefined,false,true)
 try{
  h.admit('unsealed-request','仅在本地验证消息处理')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state,reason FROM rsi_context_selections').all()))
   .toEqual([{state:'rejected',reason:'ops_physical_wire_unavailable:provider_not_configured'}])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT error FROM assistant_route_batches').all())).toEqual([{error:'ops_physical_wire_unavailable'}])
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM rsi_wire_attempts').get().n)).toBe(0)
 }finally{await h.close()}
})

it('keeps later and deferred words out of the actual model context while preserving prior replies',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  const wire=(i:number)=>JSON.stringify(h.sent[i].messages)
  h.setMode('text');h.setTarget('上一轮确认的术语')
  h.admit('prev','先解释术语');await h.host.admission.whenIdle()
  h.setMode('truncated');h.setTarget('不能用的半句')
  const pending=h.admit('keep','未选择重试的原文')
  await h.host.admission.whenIdle()
  h.setMode('text');h.setTarget('本轮回复')
  h.admit('rapid-a','甲：换个说法');h.admit('rapid-b','乙：再简单点')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(4)
  expect(wire(2)).toContain('上一轮确认的术语')
  expect(wire(2)).toContain('甲：换个说法')
  expect(wire(2)).not.toContain('乙：再简单点')
  expect(wire(3)).toContain('乙：再简单点')
  expect(wire(3)).toContain('甲：换个说法')
  for(const i of [2,3]){
   expect(wire(i)).not.toContain('未选择重试的原文')
   expect(wire(i)).not.toContain('不能用的半句')
  }
  expect(db.router.deferredInputIds('assistant')).toEqual([pending.inputId])
 }finally{await h.close()}
},15_000)

it('selective retry uses original admission order, not later native history or unresolved siblings',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('text');h.setTarget('可延续的已答内容')
  h.admit('before','前一轮问题');await h.host.admission.whenIdle()
  h.setMode('empty')
  const skipped=h.admit('skip','保留待重试的消息'),first=h.admit('one','选中甲原文'),second=h.admit('two','选中乙原文')
  await h.host.admission.whenIdle()
  h.setMode('text');h.setTarget('后到消息回复')
  h.admit('after','后到消息原文');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(5)
  const preview=db.router.controlPreview({sessionId:'assistant',kind:'retry',inputIds:[first.inputId,second.inputId]})
  h.setTarget('重试回复')
  h.host.admission.retry({...preview,requestKey:'retry-two'})
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(7)
  const [a,b]=h.sent.slice(-2).map(req=>JSON.stringify(req.messages))
  expect(a).toContain('选中甲原文');expect(a).not.toContain('选中乙原文')
  expect(b).toContain('选中乙原文');expect(b).toContain('重试回复')
  for(const wire of [a,b]){
   expect(wire).toContain('可延续的已答内容')
   expect(wire).not.toContain('保留待重试的消息')
   expect(wire).not.toContain('后到消息')
  }
  expect(db.router.deferredInputIds('assistant')).toEqual([skipped.inputId])
  expect(db.readTx((d:any)=>d.prepare('SELECT DISTINCT source_session_id,owner_epoch,policy_revision,generation,model_ref FROM router_epochs').all())).toHaveLength(1)
  expect(db.readTx((d:any)=>d.prepare('SELECT display_session_id FROM assistant_display_bindings').get().display_session_id)).toBe('assistant')
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM assistant_inputs WHERE parent_input_id IS NULL').get().n)).toBe(5)
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
 }finally{await h.close()}
},15_000)

it('delivers short user-facing clarification guidance without granting or claiming cancellation',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb,question='先取消，告诉我实际查过没有。'
  const reply='这次没有停止任务。之前是否查过设备，我没有回执，无法确认。\n\n要停止哪项任务？请描述任务目标。'
  h.setMode('text');h.setTarget(reply);h.admit('brief-unbound',question);await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(1)
  const wire=JSON.stringify(h.sent[0].messages)
  for(const text of [question,'简单请求最多两小段','在消息区询问目标','不要让用户输入或粘贴任务 ID',
   '没有回执就说无法确认','不要向用户展示内部字段、工具名'])expect(wire).toContain(text)
  expect(h.sent[0].tools.map((t:any)=>t.name).sort()).toEqual(['assistant_router_asset_fact','assistant_router_platform_catalog','assistant_router_propose','assistant_router_read','assistant_router_search','assistant_router_task_summary'])
  expect(db.assistantInbox.timeline('assistant').map((i:any)=>i.content)).toEqual([question,reply])
  for(const table of ['tasks','ops_operations','mcp_connection_calls'])expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM '+table).get().n)).toBe(0)
 }finally{await h.close()}
})

it('runs separate conversation threads and task reference lanes concurrently without head-of-line blocking',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('hold')
  const held=h.held()
  h.host.admission.admit({sessionId:'assistant',clientMessageId:'branch-a',content:'分支 A 的第一句话',threadKey:'conv-a'})
  await held
  expect(h.sent).toHaveLength(1)
  // Thread B must start and finish while thread A is blocked mid-inference.
  h.setMode('text');h.setTarget('分支 B 已即时并发回复。')
  h.host.admission.admit({sessionId:'assistant',clientMessageId:'branch-b',content:'分支 B 的第一句话',threadKey:'conv-b'})
  await new Promise(resolve=>setTimeout(resolve,400))
  const timelineBeforeRelease=db.assistantInbox.timeline('assistant')
  expect(timelineBeforeRelease.some((m:any)=>m.kind==='reply'&&m.content==='分支 B 已即时并发回复。')).toBe(true)
  expect(h.sent).toHaveLength(2)
  h.setTarget('分支 A 随后也恢复完成。')
  h.release()
  await h.host.admission.whenIdle()
  const activeLanes=db.readTx((d:any)=>d.prepare("SELECT lane_key FROM router_epochs WHERE state='active' ORDER BY lane_key").all().map((r:any)=>String(r.lane_key)))
  expect(activeLanes).toEqual(['chat:conv-a','chat:conv-b'])
  const replies=db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)
  expect(replies).toContain('分支 B 已即时并发回复。')
  expect(replies).toContain('分支 A 随后也恢复完成。')
 }finally{await h.close()}
},15_000)

it('fast-triage Router dispatches concurrent tool-free Chat Workers and task accept without blocking',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  db.runtime.configure({sessionId:'assistant',expectedRevision:1,requestKey:'triage-one-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  let releaseFirst!:()=>void,firstStarted!:()=>void
  const firstGate=new Promise<void>(r=>{releaseFirst=r})
  const started=new Promise<void>(r=>{firstStarted=r})
  const chatCalls:string[]=[]
  h.setChatHandler(async function*(o:any){
   expect(o.tools).toEqual([])
   const raw=o.messages.at(-1).content[0].text as string
   const text=(()=>{try{return String(JSON.parse(raw).currentQuestion??raw)}catch{return raw}})()
   chatCalls.push(text)
   if(text.includes('第一问')){
    firstStarted()
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:'RDMA 简介第一段。'}
    await firstGate
    yield {type:'text-delta',index:0,text:'第二段收尾。'}
    yield {type:'block-end',index:0,block:{type:'text',text:'RDMA 简介第一段。第二段收尾。'}}
    yield {type:'finish',reason:{kind:'stop'}}
    return
   }
   if(text.includes('越权工具')){
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id:'bad',name:'shell',argumentsDelta:'{}'}
    yield {type:'finish',reason:{kind:'tool-calls'}}
    return
   }
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:'HugePages 即时回复完成。'}
   yield {type:'block-end',index:0,block:{type:'text',text:'HugePages 即时回复完成。'}}
   yield {type:'finish',reason:{kind:'stop'}}
  })
  h.setMode('chat-triage')
  h.admit('q1','第一问：解释 RDMA')
  await started
  // Even with modelSlots=1 and Chat Worker #1 paused mid-stream, Router triages
  // Chat Worker #2 and task acceptance immediately without waiting.
  h.admit('q2','第二问：解释 HugePages')
  h.admit('t1','创建任务：核对节点 206')
  await vi.waitFor(()=>{
   const jobs=db.readTx((d:any)=>d.prepare('SELECT job_id,user_content,state,error_code,reply_text FROM assistant_chat_jobs').all())
   const midTimeline=db.assistantInbox.timeline('assistant')
   expect(midTimeline.some((m:any)=>m.kind==='reply'&&m.content==='HugePages 即时回复完成。'),JSON.stringify({jobs,chatCalls,midTimeline,tasks:db.readTx((d:any)=>d.prepare('SELECT title FROM tasks').all())})).toBe(true)
   expect(db.readTx((d:any)=>d.prepare('SELECT title FROM tasks').all())).toEqual([{title:'核对节点 206'}])
  },{timeout:3000})
  // Release first chat worker, also verify tool-attempt fails closed safely.
  h.admit('bad','越权工具测试')
  releaseFirst()
  await h.host.admission.whenIdle()
  expect(chatCalls).toHaveLength(3)
  const finalReplies=db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)
  expect(finalReplies).toContain('RDMA 简介第一段。第二段收尾。')
  expect(finalReplies).toContain('HugePages 即时回复完成。')
  expect(finalReplies).toContain('消息已保存，但未能生成完整回复。请重试。')
  const jobStates=db.readTx((d:any)=>d.prepare('SELECT state,error_code FROM assistant_chat_jobs ORDER BY created_at,job_id').all())
  expect(jobStates.filter((j:any)=>j.state==='completed')).toHaveLength(2)
  expect(jobStates.filter((j:any)=>j.state==='failed'&&j.error_code==='chat_worker_tool_attempt')).toHaveLength(1)
  const origins=h.host.admission.timeline('assistant').origins
  const q1Job=db.readTx((d:any)=>d.prepare("SELECT message_id FROM assistant_chat_jobs WHERE user_content='第一问：解释 RDMA'").get())
  expect(origins.find((o:any)=>o.messageId===String(q1Job.message_id))?.source).toBe('model')
 }finally{await h.close()}
},15_000)

it('signals router thinking on <think> text blocks without leaking thoughts and flushes trailing literal <',async()=>{
 const h=await fixture()
 try{
  const {assistantStreams}=await import('../packages/plugin-ops-ui/src/assistant-streams.ts')
  let releaseThought!:()=>void
  const thoughtPaused=new Promise<void>(done=>{releaseThought=done})
  let sawStart!:()=>void
  const started=new Promise<void>(done=>{sawStart=done})
  h.setRouterHandler(async function*(){
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:'PUBLIC_REPLY\n<thi'}
   yield {type:'text-delta',index:0,text:'nk>private</think>'}
   sawStart()
   await thoughtPaused
   yield {type:'text-delta',index:0,text:'a <'}
   yield {type:'block-end',index:0,block:{type:'text',text:'PUBLIC_REPLY\n<think>private</think>a <'}}
   yield {type:'usage',usage:{inputTokens:50,outputTokens:10}}
   yield {type:'finish',reason:{kind:'stop'}}
  })
  h.admit('think-tag','测试思考标签')
  await started
  const snap=await assistantStreams(h.ctx.cluskitDb).read('assistant')
  expect(snap.streams).toMatchObject([{phase:'thinking',text:''}])
  releaseThought()
  await h.host.admission.whenIdle()
  const replies=h.ctx.cluskitDb.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)
  expect(replies).toContain('a <')
  expect(replies.join('')).not.toContain('private')
 }finally{await h.close()}
})

it('keeps an unmarked terminal message out of proposals, chat history and subsequent Router context',async()=>{
 const h=await fixture()
 try{
  const marker='Private reasoning that was never published'
  h.setRouterHandler(async function*(){
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:marker}
   yield {type:'block-end',index:0,block:{type:'text',text:marker}}
   yield {type:'usage',usage:{inputTokens:50,outputTokens:10}}
   yield {type:'finish',reason:{kind:'stop'}}
  })
  h.admit('unmarked','请介绍一下平台');await h.host.admission.whenIdle()
  const db=h.ctx.cluskitDb
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_proposals').get().n)).toBe(0)
  expect(JSON.stringify(db.assistantInbox.timeline('assistant'))).not.toContain(marker)
  h.setRouterHandler(undefined);h.setMode('chat-triage')
  h.admit('later-chat','你好呀');await h.host.admission.whenIdle()
  const history=db.readTx((d:any)=>d.prepare('SELECT history_json FROM assistant_chat_jobs').all())
  expect(history).toHaveLength(1)
  expect(JSON.stringify(history)).not.toContain(marker)
  expect(h.sent.length).toBeGreaterThan(1)
  expect(JSON.stringify(h.sent.slice(1))).not.toContain(marker)
  const checkpoints=db.readTx((d:any)=>d.prepare('SELECT body_json FROM router_checkpoints').all())
  expect(checkpoints.length).toBeGreaterThan(0)
  expect(JSON.stringify(checkpoints)).not.toContain(marker)
 }finally{await h.close()}
})

it('routes cold-start discovery and follow-up turns through the router model without hardcoded discovery interception',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.admit('pod1','你发现下POD1超节点的节点吧，主要包括p1c[0-9]和p1s[0-3]');await h.host.admission.whenIdle()
  h.setMode('text');h.setTarget('你好');h.admit('greeting','你好呀');await h.host.admission.whenIdle()
  h.setTarget('继续刚才的发现');h.admit('resume','继续刚才的发现');await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(3)
  const replies=db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)
  expect(replies).toContain('你好')
  expect(replies).toContain('继续刚才的发现')
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM task_runs').get().n)).toBe(1)
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
 }finally{await h.close()}
})

it('answers asset questions and corrections from fresh ledger facts without attaching to history',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  db.writeTx((d:any)=>d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,created_at,updated_at) VALUES('rack:9','rack','P1C9','in_service','healthy',1,1)").run())
  db.writeTx((d:any)=>d.prepare(`INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('obs9','rack:9','inband_ssh',1,1,?)`).run(JSON.stringify({address:'192.0.2.9',details:{os:'BigCloud Enterprise Linux',memoryKiB:791820012}})))
  h.setMode('attach')
  let rounds=0
  h.setRouterHandler(async function*(o:any){
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
   const toolResult=o.messages.slice(o.messages.indexOf(user)+1).find((m:any)=>m.role==='tool')
   const emit=function*(name:string,args:any){
    const id='fact-call-'+(++rounds),raw=JSON.stringify(args)
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
    yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
    yield {type:'usage',usage:{inputTokens:50,outputTokens:10}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
   }
   if(!toolResult){yield* emit('assistant_router_asset_fact',{query:'p1c9'});return}
   const result=JSON.parse(toolResult.content[0].text)
   yield* emit('assistant_router_propose',{decisions:[{inputId:input.inputId,intents:[{kind:'reply',quote:input.content,reply:String(result.answer??'')}]}]})
  })
  h.admit('asset-q','目前 p1c9 有哪些信息？');await h.host.admission.whenIdle()
  const firstReply=JSON.stringify(db.assistantInbox.timeline('assistant'))
  expect(firstReply).toContain('755.1 GiB')
  expect(firstReply).toContain('| 类型 | 机柜 |')
  expect(firstReply).toContain('| 生命周期 | 在役 |')
  db.writeTx((d:any)=>d.prepare("UPDATE ops_assets SET health_state='degraded' WHERE object_ref='rack:9'").run())
  h.admit('asset-correction','我问的是资产信息，不是问任务');await h.host.admission.whenIdle()
  expect(JSON.stringify(db.assistantInbox.timeline('assistant'))).toContain('| 健康 | 降级 |')
  expect(h.sent.length).toBeGreaterThan(0)
 }finally{await h.close()}
})

it('auto-retries INVALID_TOOL_ARGUMENTS when credible usage is observed and succeeds on retry',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  let round=0
  h.setRouterHandler(async function*(o:any){
   round++
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
   if(round===1){
    yield {type:'usage',usage:{inputTokens:1650,outputTokens:2651,cacheReadTokens:4864,totalTokens:9165}}
    yield {type:'finish',reason:{kind:'error',failure:{code:'INVALID_TOOL_ARGUMENTS',message:'Tool call "assistant_router_propose": Expected \',\' or \']\' at position 749'}}}
    return
   }
   const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'发现 POD2 超节点'}]}]})
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'tool-call-delta',index:0,id:'retry-ok',name:'assistant_router_propose',argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'retry-ok',name:'assistant_router_propose',arguments:raw}}
   yield {type:'usage',usage:{inputTokens:1650,outputTokens:120,totalTokens:1770}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
  })
  h.admit('invalid-json-retry','你发现下 pod2 这个超节点 p2c[0-9] 和 p2s[0-3]')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(1)
  expect(db.readTx((d:any)=>d.prepare('SELECT state FROM router_model_charges ORDER BY rowid').all())).toEqual([{state:'known'},{state:'known'}])
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_indeterminate_batches').get().n)).toBe(0)
 }finally{await h.close()}
})

it('defers with router_invalid_tool_arguments after bounded retries exhaust without marking indeterminate',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setRouterHandler(async function*(){
   yield {type:'usage',usage:{inputTokens:1200,outputTokens:300,totalTokens:1500}}
   yield {type:'finish',reason:{kind:'error',failure:{code:'INVALID_TOOL_ARGUMENTS',message:'Tool call "assistant_router_propose": malformed JSON'}}}
  })
  h.admit('invalid-json-exhaust','发现并纳管 pod2 超节点')
  await h.host.admission.whenIdle()
  expect(h.sent).toHaveLength(3)
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM tasks').get().n)).toBe(0)
  expect(db.readTx((d:any)=>d.prepare('SELECT error FROM assistant_route_batches').get())).toEqual({error:'router_invalid_tool_arguments'})
  expect(db.readTx((d:any)=>d.prepare('SELECT code FROM router_deferred_inputs WHERE released_at IS NULL').get())).toEqual({code:'router_invalid_tool_arguments'})
  expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_indeterminate_batches').get().n)).toBe(0)
  expect(db.readTx((d:any)=>d.prepare('SELECT state FROM router_model_charges ORDER BY rowid').all())).toEqual([{state:'known'},{state:'known'},{state:'known'}])
 }finally{await h.close()}
})

it('narrows assistant_router_propose schema by lane (timeline vs referenced task)',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('accept');h.admit('seed-task','帮我检查清单');await h.host.admission.whenIdle()
  const taskId=String(db.readTx((d:any)=>d.prepare('SELECT id FROM tasks').get().id))
  const timelineTool=h.sent[0].tools.find((t:any)=>t.name==='assistant_router_propose')
  const timelineIntentProps=timelineTool.parameters.properties.decisions.items.properties.intents.items.properties
  expect(timelineIntentProps.kind.enum).not.toContain('attach')
  expect(timelineIntentProps.kind.enum).not.toContain('revise')
  expect(timelineIntentProps.kind.enum).not.toContain('control')
  expect(timelineIntentProps).not.toHaveProperty('controlIntent')
  expect(timelineIntentProps).not.toHaveProperty('requirements')

  h.setMode('pause');h.setTarget(taskId);h.admit('ref-task','请暂停这个任务',taskId);await h.host.admission.whenIdle()
  const refTool=h.sent[1].tools.find((t:any)=>t.name==='assistant_router_propose')
  const refIntentProps=refTool.parameters.properties.decisions.items.properties.intents.items.properties
  expect(refIntentProps.kind.enum).toEqual(expect.arrayContaining(['attach','revise','control']))
  expect(refIntentProps).toHaveProperty('controlIntent')
  expect(refIntentProps).toHaveProperty('requirements')
 }finally{await h.close()}
})

it('self-corrects in the same turn when unreferenced timeline proposes attach then retries with accept',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('accept');h.admit('origin','这是项目规划好的清单，你分析导入台账');await h.host.admission.whenIdle()
  const originTaskId=String(db.readTx((d:any)=>d.prepare('SELECT id FROM tasks').get().id))
  let step=0
  let rejectedPayload:any
  h.setRouterHandler(async function*(o:any){
   step++
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
   const toolMsg=o.messages.slice(o.messages.indexOf(user)+1).find((m:any)=>m.role==='tool')
   if(toolMsg)rejectedPayload=JSON.parse(toolMsg.content[0].text)
   const intent=step===1
    ?{kind:'attach',quote:input.content,taskId:originTaskId,expectedRevision:1,expectedControlRevision:1}
    :{kind:'accept',quote:input.content,title:'查看表头信息'}
   const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[intent]}]})
   const id='self-correct-'+step
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'tool-call-delta',index:0,id,name:'assistant_router_propose',argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_propose',arguments:raw}}
   yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
  })
  h.admit('followup-header','你把表头发出来我看下')
  await h.host.admission.whenIdle()
  expect(step).toBe(2)
  expect(rejectedPayload).toMatchObject({stored:false,rejected:true,code:'reference_task_required'})
  const tasks=db.readTx((d:any)=>d.prepare('SELECT id,title FROM tasks ORDER BY created_at').all())
  expect(tasks).toHaveLength(2)
  expect(tasks[0].id).toBe(originTaskId)
  expect(tasks[1].title).toBe('查看表头信息')
  expect(db.assistantInbox.timeline('assistant').at(-1)?.content).not.toContain('你要处理哪项任务')
 }finally{await h.close()}
})

it('auto-enriches minimal answer intents containing only questionId from pendingQuestions manifest',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb
  h.setMode('accept');h.admit('import-list','分析并导入清单');await h.host.admission.whenIdle()
  const runtime=db.runtime!
  const claim=runtime.claimNext({maxActive:1})!
  expect(claim).toBeDefined()
  for(const delivery of runtime.deliveries(claim)){if(delivery.state==='pending')runtime.markDelivered(claim,delivery.messageId,2);if(delivery.state!=='included')runtime.markIncluded(claim,delivery.messageId,1)}
  const stored=runtime.storeResult(claim,'ask-col',{kind:'waiting',summary:'请确认列名',question:{prompt:'哪个 Sheet？'}})
  runtime.applyResult(stored.resultId)
  runtime.endAssignment(claim)
  const q=runtime.questions('assistant')[0]!
  expect(q.state).toBe('pending')

  h.setRouterHandler(async function*(o:any){
   const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
   const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
   expect(payload.pendingQuestions).toEqual(expect.arrayContaining([expect.objectContaining({questionId:q.questionId,taskId:q.taskId})]))
   const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'answer',quote:input.content,questionId:q.questionId}]}]})
   const id='minimal-answer'
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'tool-call-delta',index:0,id,name:'assistant_router_propose',argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_propose',arguments:raw}}
   yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
  })
  h.admit('answer-sheet','bf3')
  await h.host.admission.whenIdle()
  expect(runtime.questions('assistant')[0]!.state).toBe('answered')
  expect(db.assistantInbox.timeline('assistant').at(-1)).toMatchObject({kind:'reply',content:expect.stringContaining('答复已保存')})
 }finally{await h.close()}
})
