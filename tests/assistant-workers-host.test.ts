import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {runInNewContext} from 'node:vm'
import {spawn,spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {assistantStreams} from '../packages/plugin-ops-ui/src/assistant-streams.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy,stagePolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='worker-host-fixture'
async function fixture(split=false,existingHome?:string,withRouter=false,report?:(taskId:string,signal:AbortSignal)=>Promise<object>){
 const home=existingHome??realpathSync(mkdtempSync(join(tmpdir(),'cluskit-worker-host-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 if(split)writeFileSync(join(home,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Scoped Worker host fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 if(!existingHome)ctx.cluskitDb.writeTx((tx:any)=>{
  tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  seedPolicy(tx,{provider,model:'worker'},Date.now())
 })
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 const {registerRouter:_router,...workerManifest}=manifest
 ctx.provide('rsiEval',{manifest:withRouter?manifest:workerManifest})
 const sent:any[]=[],created:any[]=[],slots:number[]=[],sentAt:number[]=[]
 let mode:'question'|'ready'|'hold'|'wait'|'ack-context'|'handback'|'direct-text'|'direct-text-preamble'|'direct-empty'='question',holdEntered:(()=>void)|undefined,waits:{kind:'time';targetRef:string;targetVersion:number}[]=[]
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:65536},defaultMaxTokens:4096}}
  async *stream(options:any){
   sent.push(options)
   sentAt.push(performance.now())
   slots.push(manifest.modelSlots().active)
   if(mode==='hold'){
    holdEntered?.()
    await new Promise<void>(done=>{if(options.signal.aborted)done();else options.signal.addEventListener('abort',()=>done(),{once:true})})
    options.signal.throwIfAborted()
   }
   if(options.tools.length===0){
    yield {type:'usage',usage:{inputTokens:10,outputTokens:0}}
    yield {type:'finish',reason:{kind:'stop'}}
    return
   }
   const lastUser=options.messages.findLastIndex((m:any)=>m.role==='user'&&m.source?.kind==='user')
   const turnMessages=lastUser>=0?options.messages.slice(lastUser+1):options.messages
   const read=turnMessages.some((m:any)=>m.role==='tool'&&m.content?.some((b:any)=>b.type==='text'&&b.text.includes('nextOffset')))
   if(read&&mode==='direct-empty'){
    yield {type:'usage',usage:{inputTokens:100,outputTokens:0}}
    yield {type:'finish',reason:{kind:'stop'}}
    return
   }
   if(read&&(mode==='direct-text'||mode==='direct-text-preamble')){
    const part1=mode==='direct-text'?'检查完成：\n\n':'最终结论：'
    const part2=mode==='direct-text'?'| 节点 | BMC |\n|---|---|\n| p2c1 | 2.20 |':'全部节点正常，无需处理。'
    const full=part1+part2
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:part1}
    await new Promise(resolve=>setTimeout(resolve,10))
    yield {type:'text-delta',index:0,text:part2}
    yield {type:'block-end',index:0,block:{type:'text',text:full}}
    yield {type:'usage',usage:{inputTokens:100,outputTokens:30}}
    yield {type:'finish',reason:{kind:'stop'}}
    return
   }
   if(!read&&mode==='direct-text-preamble'){
    const id='worker-tool-'+sent.length
    const preamble='PREAMBLE_BEFORE_TOOL：正在读取上下文…'
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:preamble}
    yield {type:'block-end',index:0,block:{type:'text',text:preamble}}
    yield {type:'block-start',index:1,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:1,id,name:'assistant_worker_context',argumentsDelta:'{}'}
    yield {type:'block-end',index:1,block:{type:'tool-call',id,name:'assistant_worker_context',arguments:'{}'}}
    yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
    return
   }
   let name=read?(mode==='question'?'assistant_worker_question':'assistant_worker_report'):'assistant_worker_context'
   let args:any=read?(mode==='question'?{requestKey:'question-1',prompt:'请确认继续这个任务',options:['继续执行','暂停']}:mode==='wait'?{requestKey:'wait-1',kind:'waiting',summary:'等待两个分别到期的时点',waits}:{requestKey:'ready-1',kind:'ready',summary:'已根据本任务只读资料整理成果，请验收。'}):{}
   if(read&&(mode==='ack-context'||mode==='handback')){
    const result=turnMessages.filter((m:any)=>m.role==='tool').flatMap((m:any)=>m.content).filter((b:any)=>b.type==='text').map((b:any)=>{try{return JSON.parse(b.text)}catch{return null}}).find((q:any)=>q?.nextOffset)
    const context=JSON.parse(result.text)
    const alreadyAcked=turnMessages.some((m:any)=>m.role==='tool'&&m.content.some((b:any)=>b.type==='text'&&b.text.includes('"state":"handled"')))
    if(mode==='handback'){
     const input=context.frozenInputs.find((i:any)=>i.inputMode==='own');name='assistant_worker_handback';args={requestKey:'return-1',inputId:input.inputId,expectedOwnershipRevision:input.ownershipRevision,reason:'本次无法经办，明确交回协调'}
    }else if(!alreadyAcked){
     const input=context.frozenInputs.find((i:any)=>i.inputMode==='context');name='assistant_worker_ack';args={requestKey:'ack-context-1',inputId:input.inputId,expectedOwnershipRevision:0}
    }
   }
   if(options.tools.some((t:any)=>t.name==='assistant_router_propose')){
    const batch=options.messages.filter((m:any)=>m.role==='user'&&m.source?.kind==='user').map((m:any)=>JSON.parse(m.content[0].text)).at(-1)
    const pending=batch.pendingQuestions[0],content=batch.inputs[0].content
    name='assistant_router_propose'
    args={decisions:[{inputId:batch.inputs[0].inputId,intents:pending&&(content==='是'||content==='205')?[{kind:'answer',quote:content,taskId:pending.taskId,expectedRevision:pending.expectedRevision,expectedControlRevision:pending.expectedControlRevision,questionId:pending.questionId,expectedVersion:pending.expectedVersion}]:[{kind:'clarify',quote:content,reply:'请说明你想做什么。'}]}]}
   }
   const id='worker-tool-'+sent.length
   if(report){
    name='assistant_worker_report'
    args=await report(ctx.cluskitDb.runtime.identity(options.sessionId).taskId,options.signal)
   }
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:JSON.stringify(args)}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:JSON.stringify(args)}}
   yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 ctx.on('agent/created',({agent}:any)=>created.push({id:agent.id,header:agent.session.header,inherited:agent.session.inheritedEventCount}))
 // Mount through a real plugin fiber using the production dependency list.
 // Unused UI faces are placeholders; Worker-used faces are all real services.
 // A missing declared dependency must fail here just as in the full Web host.
 for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
 let host!:ReturnType<typeof installOpsUiHost>
 await ctx.plugin({name:'worker-host-scoped-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner)}})
 const admit=(n:number)=>{
  const receipt=ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'task-'+n,content:'独立任务 '+n+'；只读取本任务资料，先提一个问题，答后交付待验收成果。'})
  const committed=ctx.cluskitDb.assistantInbox.commit({sessionId:'assistant',requestKey:'accept-'+n,decisions:[{inputId:receipt.inputId,kind:'accept',title:'独立任务 '+n}]})
  return committed.results[0].taskId
 }
 return {ctx,host,home,sent,sentAt,created,slots,admit,setMode:(next:typeof mode)=>{mode=next},setWaits:(next:typeof waits)=>{waits=next},waitHeld:()=>new Promise<void>(resolve=>{holdEntered=resolve}),async close(){
  await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }}
}

it('consumes new accepted tasks in isolated real DSH Worker Sessions, waits without residency, and advances answers without Router replay',async()=>{
 const h=await fixture()
 try{
  const runtime=h.ctx.cluskitDb.runtime
  runtime.configure({sessionId:'assistant',expectedRevision:1,requestKey:'one-model-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const taskIds=[h.admit(1),h.admit(2),h.admit(3)]
  await h.host.workers.whenIdle()
  expect(h.host.workers.live()).toEqual([])
  expect(h.created).toHaveLength(3)
  expect(h.created.every(x=>x.id!=='assistant'&&!x.header.parentSession&&!x.header.isSeeded&&x.inherited===0)).toBe(true)
  expect(new Set(h.created.map(x=>x.header.cwd)).size).toBe(3)
  expect(h.sent).toHaveLength(6)
  for(const request of h.sent)expect(request.tools.map((t:any)=>t.name).sort()).toEqual(['assistant_worker_ack','assistant_worker_checkpoint','assistant_worker_context','assistant_worker_handback','assistant_worker_platform','assistant_worker_question','assistant_worker_read_subagent_result','assistant_worker_report','assistant_worker_skill','assistant_worker_spawn_subagent','assistant_worker_stage_artifact','assistant_worker_track_job','assistant_worker_wait_subagent'])
  const rows=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT id,session_id,status FROM tasks ORDER BY created_at,id').all())
  expect(rows).toHaveLength(3)
  expect(rows.every((t:any)=>t.session_id==='assistant'&&t.status==='waiting_user')).toBe(true)
  expect(taskIds.every(id=>rows.some((t:any)=>t.id===id))).toBe(true)
  expect(Math.max(...h.slots)).toBe(1)
  const questions=runtime.questions('assistant')
  expect(questions).toHaveLength(3)
  const outputs=h.ctx.cluskitDb.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply')
  for(const n of [1,2,3])expect(outputs.filter((m:any)=>m.content.includes('独立任务 '+n)&&m.content.includes('请确认继续'))).toHaveLength(1)
  h.setMode('ready')
  for(const q of questions){
   const answer={sessionId:'assistant',questionId:q.questionId,expectedVersion:q.version,requestKey:'answer-'+q.questionId,answer:'继续执行',expectedRevision:1,expectedControlRevision:1}
   expect(runtime.answer(answer)).toMatchObject({successorRunId:expect.any(String),duplicate:false})
   expect(runtime.answer(answer)).toMatchObject({successorRunId:expect.any(String),duplicate:true})
  }
  await h.host.workers.whenIdle()
  expect(h.host.workers.live()).toEqual([])
  expect(h.created).toHaveLength(6)
  expect(h.sent).toHaveLength(12)
  expect(Math.max(...h.slots)).toBe(1)
  for(const taskId of taskIds){
   const snapshot=runtime.snapshot('assistant',taskId)
   expect(snapshot.task.status).toBe('completed')
   expect(snapshot.runs).toHaveLength(2)
   expect(snapshot.runs.every((r:any)=>r.state==='completed')).toBe(true)
   const ready=snapshot.reports.find((r:any)=>r.kind==='ready')
   expect(ready).toBeDefined()
   expect(runtime.accept({sessionId:'assistant',taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.reportId,requestKey:'accept-report-'+taskId})).toMatchObject({state:'completed'})
  }
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM assistant_route_batches').get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n)).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM run_deliveries WHERE state='included'").get().n)).toBe(6)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM run_model_charges').get().n)).toBe(12)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM rsi_wire_attempts').get().n)).toBe(12)
 }finally{await h.close()}
})

it('authenticates a real Worker handback and ends its model loop while retaining one replayable receipt',async()=>{
 const h=await fixture()
 try{
  h.setMode('handback');const taskId=h.admit(41)
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(h.host.workers.live()).toEqual([])
  const view=h.ctx.cluskitDb.runtime.snapshot('assistant',taskId)
  expect(view.task.status).toBe('interrupted');expect(view.inputs[0]).toMatchObject({mode:'own',state:'handback',ownershipRevision:1})
  const records=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT * FROM run_worker_input_actions').all())
  expect(records).toHaveLength(1);expect(records[0].kind).toBe('handback')
  const ref=h.ctx.cluskitDb.runtime.identity(h.created[0].id),inputId=view.inputs[0].inputId
  expect(h.ctx.cluskitDb.runtime.handbackInput(ref,{requestKey:records[0].request_key,inputId,expectedOwnershipRevision:1,reason:'本次无法经办，明确交回协调'})).toMatchObject({state:'handback',duplicate:true})
  expect(()=>h.ctx.cluskitDb.runtime.assertCurrent(ref)).toThrow('stale_runtime_assignment')
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE runtime_state SET quarantine_reason='unrelated commit after handback'").run())
  await h.host.workers.whenIdle();expect(h.sent).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(inputId).state)).toBe('pending_route')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM run_model_charges').get().n)).toBe(2)
 }finally{await h.close()}
})

it('delivers authenticated context in the actual native request and acknowledges only that background consumer',async()=>{
 const h=await fixture()
 try{
  h.setMode('ack-context');const taskId=h.admit(42)
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('sensing',?)").run(JSON.stringify({level:'auto_readonly'})))
  h.ctx.cluskitDb.tasks.control(taskId,'pause',1,'先冻结背景订阅')
  const sources=new Ops.SourceSubscriptions(h.ctx.cluskitDb)
  sources.registerPublisher('health',(_d:any,_s:any,event:any)=>({eventId:event.id,sourceRevision:'fixture-v1',content:event.content,occurredAt:1,payload:{observation:event.content}}))
  const source=sources.configureOwner({sessionId:'assistant',kind:'health',scope:{objectRef:'fixture-object'},mode:'auto',expectedRevision:0,requestKey:'source-context'})
  sources.subscribeOwner({sessionId:'assistant',sourceId:source.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:2,requestKey:'subscribe-context'})
  sources.publisher(source.sourceId,source.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:{id:'event-one',content:'只读背景：温度样本为42，不代表额外委托'}}]})
  h.ctx.cluskitDb.tasks.control(taskId,'run',2,'明确恢复原任务')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(3)
  const first=h.sent[0],native=first.messages.filter((m:any)=>m.role==='user').flatMap((m:any)=>m.content).find((b:any)=>b.type==='text'&&b.text.includes('readonly_background'))
  expect(native.text).toContain('只读背景：温度样本为42，不代表额外委托')
  expect(native.text).toContain('"inputMode":"context"')
  const context=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT * FROM run_worker_input_actions WHERE kind='ack'").get())
  expect(context.ownership_revision).toBe(0)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM assistant_input_ownership WHERE input_id=?').get(context.input_id).n)).toBe(0)
  expect(sources.subscriptions('assistant',taskId)[0]).toMatchObject({deliveredSequence:1,ackSequence:1})
  const view=h.ctx.cluskitDb.runtime.snapshot('assistant',taskId)
  expect(view.task).toMatchObject({status:'completed',revision:1,controlRevision:3})
  expect(view.inputs.some((i:any)=>i.mode==='context'&&i.state==='handled'&&i.ownershipRevision===0)).toBe(true)
  const ready=view.reports.find((r:any)=>r.kind==='ready')
  expect(h.ctx.cluskitDb.runtime.accept({sessionId:'assistant',taskId,reportId:ready.reportId,expectedRevision:1,expectedControlRevision:3,requestKey:'accept-context-report'})).toMatchObject({state:'completed'})
 }finally{await h.close()}
})

it('delivers an auto-source own input through the real successor and withdraws its consumer cursor on Worker handback',async()=>{
 const h=await fixture()
 try{
  const taskId=h.admit(43);await h.host.workers.whenIdle()
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('sensing',?)").run(JSON.stringify({level:'auto_readonly'})))
  expect(h.sent).toHaveLength(2)
  const sources=new Ops.SourceSubscriptions(h.ctx.cluskitDb)
  sources.registerPublisher('health',(_d:any,_s:any,event:any)=>({eventId:event.id,sourceRevision:'own-source-v1',content:event.content,occurredAt:1,payload:{observation:event.content}}))
  const source=sources.configureOwner({sessionId:'assistant',kind:'health',scope:{objectRef:'own-fixture-object'},mode:'auto',expectedRevision:0,requestKey:'source-own'})
  sources.subscribeOwner({sessionId:'assistant',sourceId:source.sourceId,taskId,mode:'own',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'subscribe-own'})
  sources.publisher(source.sourceId,source.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:{id:'own-event-one',content:'自动来源经办补充：只核对这条新观察'}}]})
  await h.host.workers.whenIdle();expect(h.sent).toHaveLength(2)
  h.setMode('handback')
  const question=h.ctx.cluskitDb.runtime.questions('assistant',taskId)[0]
  h.ctx.cluskitDb.runtime.answer({sessionId:'assistant',questionId:question.questionId,expectedVersion:question.version,expectedRevision:1,expectedControlRevision:1,requestKey:'owner-answer-source',answer:'明确继续原委托并读取获准补充'})
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(4)
  expect(JSON.stringify(h.sent[2].messages)).toContain('自动来源经办补充：只核对这条新观察')
  expect(JSON.stringify(h.sent[2].messages)).toContain('own-source-v1')
  expect(sources.subscriptions('assistant',taskId)[0]).toMatchObject({deliveredSequence:1,ackSequence:1})
  const action=h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT * FROM run_worker_input_actions WHERE kind='handback'").get())
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM source_deliveries WHERE input_id=?').get(action.input_id).state)).toBe('inactive')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT state FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(action.input_id,taskId).state)).toBe('handback')
  expect(h.host.workers.live()).toEqual([])
 }finally{await h.close()}
})

it('reconciles three occupied claims after real process death without sending, and only explicit owner resume starts one fresh Run',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-worker-crash-')))
 const entry=new URL('./assistant-workers-host-crash.ts',import.meta.url)
 // The process fixture imports current source without rebuilding shared dist.
 // Its transitive RSI source contains parameter properties, so Node's native
 // transform mode is required rather than strip-only mode for this fixture.
 // Node 24 runs the fixture with the transform flag; Node 26 removed it, so the
 // test-only hook transpiles the same current source in place.
 const transformTypes=spawnSync(process.execPath,['--experimental-transform-types','-e','0'],{timeout:5000}).status===0
 const loader=transformTypes?['--experimental-transform-types']:['--import',new URL('./fixtures/ts-transform-hooks.mjs',import.meta.url).href]
 const child=spawn(process.execPath,[...loader,entry.pathname,home],{env:{...process.env,DSH_HOME:home},stdio:['ignore','pipe','pipe']})
 const ended=once(child,'exit'),lines=createInterface({input:child.stdout})
 let stderr='',snapshot:any
 child.stderr.setEncoding('utf8').on('data',s=>{stderr+=String(s)})
 lines.on('line',line=>{if(line.startsWith('worker-crash: '))snapshot=JSON.parse(line.slice('worker-crash: '.length))})
 let h:Awaited<ReturnType<typeof fixture>>|undefined
 try{
  await expect.poll(()=>snapshot??(child.exitCode!==null?{error:stderr,exit:child.exitCode}:undefined),{timeout:8000,interval:20}).toBeDefined()
  if(!snapshot)throw Error(stderr)
  expect(snapshot.assignments).toHaveLength(3)
  expect(snapshot.charges).toHaveLength(3)
  expect(snapshot.charges.every((c:any)=>c.state==='reserved')).toBe(true)
  expect(snapshot.deliveries.every((d:any)=>d.state==='included')).toBe(true)
  child.kill('SIGKILL');await ended
  h=await fixture(false,home)
  await h.host.workers.whenIdle()
  expect(h.sent).toEqual([])
  expect(h.created).toEqual([])
  const recovered=h.ctx.cluskitDb.readTx((tx:any)=>({assignments:tx.prepare('SELECT * FROM run_assignments').all(),charges:tx.prepare('SELECT * FROM run_model_charges').all(),deliveries:tx.prepare('SELECT * FROM run_deliveries').all(),tasks:tx.prepare('SELECT id,status FROM tasks').all()}))
  expect(recovered.assignments.every((a:any)=>a.state==='ended')).toBe(true)
  expect(recovered.tasks.every((t:any)=>t.status==='interrupted')).toBe(true)
  expect(recovered.charges).toHaveLength(3)
  expect(recovered.charges.every((c:any)=>c.state==='unknown'&&c.reserved_tokens>0)).toBe(true)
  expect(recovered.deliveries.map((d:any)=>d.message_id).sort()).toEqual(snapshot.deliveries.map((d:any)=>d.message_id).sort())
  const taskId=snapshot.assignments[0].task_id
  h.ctx.cluskitDb.tasks.control(taskId,'run',1,'已核对中断状态，明确继续此只读任务')
  h.ctx.cluskitDb.tasks.control(taskId,'run',2,'重复继续')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(h.created).toHaveLength(1)
  expect(snapshot.assignments.some((a:any)=>a.execution_session_id===h!.created[0].id)).toBe(false)
  expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).runs).toHaveLength(2)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM run_model_charges WHERE state='unknown'").get().n)).toBe(3)
 }finally{
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await ended}
  lines.close()
  if(h)await h.close();else rmSync(home,{recursive:true,force:true})
 }
},15_000)

it('releases dependent cognition automatically once the required report auto-completes without manual acceptance',async()=>{
 const h=await fixture()
 try{
  h.setMode('ready')
  const parent=h.admit(10),child=h.admit(11),runtime=h.ctx.cluskitDb.runtime
  runtime.addDependency({sessionId:'assistant',taskId:child,dependsOnTaskId:parent,requiredContractRevision:1,requestKey:'child-dependency',expectedRevision:1,expectedControlRevision:1})
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(4)
  expect(runtime.snapshot('assistant',parent).task.status).toBe('completed')
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT count(*) n FROM task_acceptances WHERE task_id=?').get(parent).n)).toBe(0)
  expect(runtime.snapshot('assistant',child).reports).toMatchObject([{kind:'ready'}])
 }finally{await h.close()}
})

it('refuses model dispatch if native delivery has not been durably flushed',async()=>{
 const h=await fixture()
 try{
  h.setMode('ready')
  const flush=vi.spyOn(h.ctx.sessions,'flush').mockResolvedValue(false)
  try{
   const taskId=h.admit(13)
   await h.host.workers.whenIdle()
   expect(h.sent).toEqual([])
   expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM run_deliveries WHERE state='included'").get().n)).toBe(0)
   expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).task.status).toBe('interrupted')
   expect(h.host.workers.live()).toEqual([])
  }finally{flush.mockRestore()}
 }finally{await h.close()}
})

it('keeps a queued Run with a withdrawn model policy out of the wire and exposes its interruption',async()=>{
 const h=await fixture()
 try{
  const taskId=h.admit(14)
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE model_routing_policies SET worker_model_ref=NULL, revision=revision+1 WHERE is_active_assistant=1").run())
  await h.host.workers.whenIdle()
  expect(h.sent).toEqual([])
  expect(h.created).toEqual([])
  const view=h.ctx.cluskitDb.runtime.snapshot('assistant',taskId)
  expect(view.task.status).toBe('interrupted')
  expect(view.runs).toMatchObject([{state:'interrupted',assignmentId:null}])
  expect(h.ctx.cluskitDb.assistantInbox.timeline('assistant').some((m:any)=>m.kind==='reply'&&m.content.includes('模型策略已变化'))).toBe(true)
 }finally{await h.close()}
})

it('uses the actual clock consumer to satisfy an all-join once, without replaying old inputs or routing again',async()=>{
 const h=await fixture()
 try{
  h.setMode('wait')
  h.setWaits([{kind:'time',targetRef:String(Date.now()+1000),targetVersion:1},{kind:'time',targetRef:String(Date.now()+4000),targetVersion:1}])
  const taskId=h.admit(8)
  await h.host.workers.whenIdle()
  expect(h.host.workers.live()).toEqual([])
  expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).waits).toHaveLength(2)
  h.setMode('ready')
  await expect.poll(()=>h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).waits.filter((w:any)=>w.state==='satisfied').length,{timeout:3200,interval:20}).toBe(1)
  expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).runs).toHaveLength(1)
  expect(h.sent).toHaveLength(2)
  await expect.poll(()=>h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).reports.some((r:any)=>r.kind==='ready'),{timeout:5000,interval:20}).toBe(true)
  await h.host.workers.whenIdle()
  const view=h.ctx.cluskitDb.runtime.snapshot('assistant',taskId)
  expect(view.runs).toHaveLength(2)
  expect(view.waits.every((w:any)=>w.state==='satisfied')).toBe(true)
  expect(h.sent).toHaveLength(4)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM run_inputs').get().n)).toBe(1)
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM assistant_route_batches').get().n)).toBe(0)
 }finally{await h.close()}
},10_000)

it('recognizes managed persistence not-found errors across the real loader realm before creating an isolated Worker',async()=>{
 const h=await fixture()
 try{
  h.setMode('ready')
  const crossRealm=runInNewContext('Object.assign(new Error("do-not-print-sensitive-message"),{name:"SessionPersistenceNotFoundError"})')
  expect(crossRealm instanceof Error).toBe(false)
  const spy=vi.spyOn(h.ctx.sessionPersistence,'open').mockRejectedValueOnce(crossRealm)
  try{
   const taskId=h.admit(9)
   await h.host.workers.whenIdle()
   expect(h.created).toHaveLength(1)
   expect(h.sent).toHaveLength(2)
   expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).reports).toMatchObject([{kind:'ready'}])
   const read=await h.ctx.sessionPersistence.open(h.created[0].id,'read')
   let events:any[]
   try{events=(await read.read()).events}finally{await read.close()}
   const turnEnd=events.findLast((e:any)=>e.type==='turn/end')
   expect(turnEnd?.data?.reason).toEqual({kind:'blocked'})
  }finally{spy.mockRestore()}
 }finally{await h.close()}
})

it('T15: returns the final stale flag in the native report receipt if control changes after durable storage',async()=>{
 const h=await fixture()
 try{
  h.setMode('ready')
  const db=h.ctx.cluskitDb,r=db.runtime,apply=r.applyResult.bind(r)
  let reportId=''
  const taskId=h.admit(15)
  const spy=vi.spyOn(r,'applyResult').mockImplementationOnce((...args:unknown[])=>{
   reportId=String(args[0])
   db.tasks.control(taskId,'pause',1,'报告已保存，应用前暂停')
   return apply(reportId)
  })
  try{await h.host.workers.whenIdle()}finally{spy.mockRestore()}
  expect(h.sent).toHaveLength(2)
  expect(reportId).not.toBe('')
  expect(db.readTx((tx:any)=>tx.prepare('SELECT stale_reason FROM run_results WHERE result_id=?').get(reportId))).toMatchObject({stale_reason:'stale_runtime_assignment'})
  const read=await h.ctx.sessionPersistence.open(h.sent[0].sessionId,'read')
  let events:any[]
  try{events=(await read.read()).events}finally{await read.close()}
  const call=events.find(e=>e.type==='tool/call'&&e.data.name==='assistant_worker_report')
  const receipt=events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===call.data.callId)
  expect(JSON.parse(receipt.data.message.content[0].text)).toMatchObject({resultId:reportId,stale:true,state:'stale'})
  expect(r.snapshot('assistant',taskId).task).toMatchObject({status:'interrupted',controlRevision:2})
 }finally{await h.close()}
})

it('cancels an in-flight Worker on pause, admits paused supplements without sending, and resumes exactly one fresh Run',async()=>{
 const h=await fixture()
 try{
  h.setMode('hold')
  const held=h.waitHeld(),taskId=h.admit(4)
  await held
  expect(h.sent).toHaveLength(1)
  const oldRef=h.ctx.cluskitDb.runtime.identity(h.sent[0].sessionId)
  h.ctx.cluskitDb.tasks.control(taskId,'pause',1,'验收暂停在途请求')
  await h.host.workers.whenIdle()
  expect(h.host.workers.live()).toEqual([])
  expect(h.sent).toHaveLength(1)
  const supplementary=h.ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'paused-extra',taskId,expectedRevision:1,expectedControlRevision:2,content:'暂停期间只保存补充，恢复后处理。'})
  expect(supplementary.state).toBe('assigned')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(1)
  h.setMode('question')
  h.ctx.cluskitDb.tasks.control(taskId,'run',2,'明确恢复')
  h.ctx.cluskitDb.tasks.control(taskId,'run',3,'重复恢复不应重派')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(3)
  const snapshot=h.ctx.cluskitDb.runtime.snapshot('assistant',taskId)
  expect(snapshot.runs).toHaveLength(2)
  expect(snapshot.questions).toHaveLength(1)
  expect(snapshot.task).toMatchObject({status:'waiting_user',controlRevision:3})
  expect(h.ctx.cluskitDb.assistantInbox.get(supplementary.admissionId).state).toBe('handled')
  const stale=h.ctx.cluskitDb.runtime.storeResult(oldRef,'late-progress-'+oldRef.assignmentId,{kind:'progress',summary:'旧 Worker 迟到，只能留证'})
  expect(stale.stale).toBe(true)
  expect(h.ctx.cluskitDb.runtime.applyResult(stale.resultId)).toMatchObject({state:'stale'})
  expect(h.ctx.cluskitDb.runtime.snapshot('assistant',taskId).task.status).toBe('waiting_user')
  expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare("SELECT count(*) n FROM run_model_charges WHERE state='unknown'").get().n)).toBe(1)
 }finally{await h.close()}
})
it.each([false,true])('T11: parks an ended parent before the child runs; one slot remains free for a third task, pause: %s',async pause=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb,runtime=db.runtime,sessionId='assistant'
  const table=(sql:string,...args:unknown[])=>db.readTx((tx:any)=>tx.prepare(sql).all(...args))
  runtime.configure({sessionId,expectedRevision:1,requestKey:'t11-one-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const parent=h.admit(101)
  await h.host.workers.whenIdle()
  const [question]=runtime.questions(sessionId,parent)
  expect(question).toMatchObject({state:'pending',version:1})
  expect(h.host.workers.live()).toEqual([])
  const [assignment]=table('SELECT * FROM run_assignments WHERE run_id=?',question.runId)
  expect(assignment.state).toBe('ended')
  h.setMode('ready')
  const child=h.admit(102)
  const [contract]=table('SELECT * FROM task_revisions WHERE task_id=? AND revision=1',child)
  expect(table('SELECT * FROM run_assignments WHERE task_id=?',child)).toHaveLength(0)
  const dep={sessionId,taskId:parent,dependsOnTaskId:child,requiredContractRevision:1,requestKey:'t11-defer',expectedRevision:1,expectedControlRevision:1}
  expect(()=>runtime.addDependency(dep)).toThrow('runtime_dependency_not_admissible')
  const q={...dep,questionId:question.questionId,expectedVersion:question.version,expectedGeneration:question.generation,expectedBindingRevision:1,
   expectedRunId:question.runId,expectedFence:assignment.fence,expectedChildRunId:runtime.snapshot(sessionId,child).runs[0].runId,requiredContractHash:contract.content_digest,expectedChildControlRevision:1,answer:'等待指定子任务的已验收成果'}
  expect(runtime.answerWaitingForChild).toBeTypeOf('function')
  expect(runtime.answerWaitingForChild(q)).toMatchObject({duplicate:false,successorRunId:null})
  expect(runtime.answerWaitingForChild(q)).toMatchObject({duplicate:true,successorRunId:null})
  expect(table('SELECT * FROM run_dependencies WHERE task_id=?',parent)).toMatchObject([{required_report_id:null,required_contract_revision:1}])
  const third=h.admit(103)
  await h.host.workers.whenIdle()
  expect(h.host.workers.live()).toEqual([])
  expect(h.sent).toHaveLength(6)
  expect(Math.max(...h.slots)).toBe(1)
  const snap=(id:string)=>runtime.snapshot(sessionId,id)
  expect(snap(parent).runs).toMatchObject([{state:'waiting'}])
  expect(snap(third).reports).toMatchObject([{kind:'ready'}])
  const [report]=snap(child).reports
  expect(report.kind).toBe('ready')
  expect(table("SELECT * FROM task_runs WHERE task_id=? AND cause_kind='wait_group'",parent)).toEqual([])
  if(pause)db.tasks.control(parent,'pause',1,'先暂停父任务')
  const accept={sessionId,taskId:child,expectedRevision:1,expectedControlRevision:1,reportId:report.reportId,requestKey:'accept-version'}
  expect(runtime.accept(accept)).toMatchObject({state:'completed',duplicate:false})
  expect(runtime.accept(accept)).toMatchObject({state:'completed',duplicate:true})
  await h.host.workers.whenIdle()
  if(pause){
   db.tasks.control(parent,'run',2,'只恢复控制，不等于同意继续')
   runtime.advanceWaits();await h.host.workers.whenIdle()
   expect(h.sent).toHaveLength(6)
   expect(snap(parent).runs).toHaveLength(1)
   const confirmation=runtime.childReconfirmation(sessionId,parent)
   expect(confirmation).toMatchObject({expectedControlRevision:3,reportId:report.reportId,expectedReportSha256:report.sha256})
   const request={...confirmation,requestKey:'confirm-current-version'}
   expect(runtime.reconfirmChildWait(request)).toMatchObject({duplicate:false,successorRunId:expect.any(String)})
   expect(runtime.reconfirmChildWait(request)).toMatchObject({duplicate:true})
  }
  runtime.advanceWaits();await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(8)
  expect(Math.max(...h.slots)).toBe(1)
  expect(table('SELECT * FROM run_dependencies WHERE task_id=?',parent)).toMatchObject([{required_report_id:report.reportId}])
  expect(table("SELECT * FROM task_runs WHERE task_id=? AND cause_kind='wait_group'",parent)).toMatchObject([{state:'completed'}])
  expect(snap(parent).runs).toHaveLength(2)
  expect(h.host.workers.live()).toEqual([])
 }finally{await h.close()}
})

it('T11 resize: admits a queued Worker on capacity growth before another call finishes, never evicts on shrink',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb,pool=()=>h.ctx.rsiEval.manifest.modelSlots()
  const set=(expectedRevision:number,modelSlots:number)=>db.runtime.configure({sessionId:'assistant',expectedRevision,
   requestKey:'limits-'+expectedRevision,modelSlots,maxResident:3,maxCalls:8,maxTokens:131072})
  set(1,1)
  h.setMode('hold')
  const first=h.waitHeld()
  const tasks=[h.admit(60),h.admit(61),h.admit(62)]
  await first
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:2,limit:1}))
  expect(h.sent).toHaveLength(1)
  const held=h.sent[0].signal
  set(2,2)
  await vi.waitFor(()=>expect(pool()).toEqual({active:2,queued:1,limit:2}))
  await vi.waitFor(()=>expect(h.sent).toHaveLength(2))
  expect(held.aborted).toBe(false)
  set(3,1)
  expect(set(2,2).modelSlots).toBe(2) // retry returns the old receipt, not a grant
  expect(pool()).toEqual({active:2,queued:1,limit:1})
  const running=h.sent.map(o=>db.runtime.identity(o.sessionId).taskId)
  expect(new Set(running).size).toBe(2)
  db.tasks.control(running[0],'pause',1,'结束第一项')
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:1,limit:1}))
  expect(h.sent).toHaveLength(2);expect(h.sent[1].signal.aborted).toBe(false)
  db.tasks.control(running[1],'pause',1,'结束第二项')
  await vi.waitFor(()=>expect(h.sent).toHaveLength(3))
  const last=db.runtime.identity(h.sent[2].sessionId).taskId
  expect(tasks.filter(t=>!running.includes(t))).toEqual([last])
  db.tasks.control(last,'pause',1,'结束第三项')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(3)
  expect(pool()).toEqual({active:0,queued:0,limit:1})
 }finally{await h.close()}
})

it('T11 resize: an aborted waiter never revives on growth or a duplicate settings receipt',async()=>{
 const h=await fixture()
 try{
  const db=h.ctx.cluskitDb,pool=()=>h.ctx.rsiEval.manifest.modelSlots()
  const set=(expectedRevision:number,modelSlots:number)=>db.runtime.configure({sessionId:'assistant',expectedRevision,
   requestKey:'limits-'+expectedRevision,modelSlots,maxResident:3,maxCalls:8,maxTokens:131072})
  set(1,1)
  h.setMode('hold')
  const first=h.waitHeld()
  const tasks=[h.admit(63),h.admit(64),h.admit(65)]
  await first
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:2,limit:1}))
  expect(h.sent).toHaveLength(1)
  const active=db.runtime.identity(h.sent[0].sessionId).taskId
  const cancelled=tasks.find(t=>t!==active)!
  db.tasks.control(cancelled,'pause',1,'撤回排队中的任务')
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:1,limit:1}))
  set(2,3);set(2,3)
  await vi.waitFor(()=>expect(h.sent).toHaveLength(2))
  expect(pool()).toEqual({active:2,queued:0,limit:3})
  expect(h.sent.map(o=>db.runtime.identity(o.sessionId).taskId)).not.toContain(cancelled)
  for(const task of tasks)if(task!==cancelled)db.tasks.control(task,'pause',1,'结束测试')
  await h.host.workers.whenIdle()
  expect(h.sent).toHaveLength(2)
  expect(pool()).toEqual({active:0,queued:0,limit:3})
 }finally{await h.close()}
})

it('answers a unique pending question inline and resumes only through its versioned answer',async()=>{
 const h=await fixture(false,undefined,true)
 try{
  const taskId=h.admit(1),db=h.ctx.cluskitDb
  await h.host.workers.whenIdle()
  expect(db.runtime.questions('assistant',taskId)).toHaveLength(1)
  h.setMode('ready')
  const answer={sessionId:'assistant',clientMessageId:'main-answer',content:'是'}
  h.host.admission.admit(answer)
  await h.host.admission.whenIdle()
  await h.host.workers.whenIdle()
  expect(h.host.admission.admit(answer).duplicate).toBe(true)
  const [question]=db.runtime.questions('assistant',taskId)
  expect(question).toMatchObject({state:'answered',version:1,answer:'是'})
  expect(db.runtime.snapshot('assistant',taskId).runs).toHaveLength(2)
  expect(db.readTx((tx:any)=>tx.prepare('SELECT id FROM tasks').all())).toEqual([{id:taskId}])
  expect(db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').length).toBeGreaterThanOrEqual(1)
 }finally{await h.close()}
})

it('A19: pause bypasses a saturated slot, then Router and queued Worker both progress',async()=>{
 const h=await fixture(false,undefined,true)
 try{
  const db=h.ctx.cluskitDb,sessionId='assistant',pool=()=>h.ctx.rsiEval.manifest.modelSlots()
  db.runtime.configure({sessionId,expectedRevision:1,requestKey:'a19-one-slot',modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const waiting=h.admit(70)
  await h.host.workers.whenIdle()
  expect(db.runtime.questions(sessionId,waiting)).toMatchObject([{state:'pending'}])
  h.setMode('hold')
  const entered=h.waitHeld(),slow=h.admit(71)
  await entered
  const held=h.sent.at(-1),next=h.sent.length
  const workerStart=performance.now(),queued=h.admit(72)
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:1,limit:1}))
  const inputStart=performance.now()
  h.host.admission.admit({sessionId,clientMessageId:'a19-answer',content:'205'})
  await vi.waitFor(()=>expect(pool()).toEqual({active:1,queued:2,limit:1}),{timeout:3000})
  expect(h.sent).toHaveLength(next)
  expect(db.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM router_model_charges').get().n)).toBe(0)
  h.setMode('ready')
  const pauseStart=performance.now()
  db.tasks.control(slow,'pause',1,'暂停在途任务')
  const pauseMs=performance.now()-pauseStart
  expect(db.runtime.snapshot(sessionId,slow).task.controlRevision).toBe(2)
  await h.host.admission.whenIdle()
  await h.host.workers.whenIdle()
  expect(held.signal.aborted).toBe(true)
  expect(h.sent[next].tools.map((t:any)=>t.name)).toContain('assistant_router_propose')
  expect(db.runtime.identity(h.sent[next+1].sessionId).taskId).toBe(queued)
  const [question]=db.runtime.questions(sessionId,waiting)
  expect(question).toMatchObject({state:'answered',version:1,answer:'205'})
  await h.host.workers.whenIdle()
  for(const taskId of [waiting,queued])expect(db.runtime.snapshot(sessionId,taskId).reports.filter((r:any)=>r.kind==='ready')).toHaveLength(1)
  expect(db.runtime.snapshot(sessionId,slow).reports).toHaveLength(0)
  expect(pool()).toEqual({active:0,queued:0,limit:1})
  expect(Math.max(...h.slots)).toBe(1)
  console.info('A19 elapsed ms', {pauseMs,admissionToRouter:h.sentAt[next]!-inputStart,queuedWorkerToWire:h.sentAt[next+1]!-workerStart,
   pauseToRouter:h.sentAt[next]!-pauseStart,slowWorkerHeld:pauseStart-h.sentAt[next-1]!})
 }finally{await h.close()}
})


it('streams independent applied Worker stages and settles only the corresponding report',async()=>{
 const gates=new Map<string,(result:object)=>void>()
 const h=await fixture(false,undefined,false,(task,signal)=>new Promise((resolve,reject)=>{
  gates.set(task,resolve)
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
 }))
 try{
  const db=h.ctx.cluskitDb,sessionId='assistant'
  db.runtime.configure({sessionId,expectedRevision:1,requestKey:'stage-limits',modelSlots:2,maxResident:2,maxCalls:8,maxTokens:131072})
  const a=h.admit(81),b=h.admit(82)
  const streams=async()=>(await assistantStreams(db).read(sessionId)).streams.filter((s:any)=>s.label!=='新结论（配置模板）')
  const send=async(task:string,body:object)=>{
   await vi.waitFor(()=>expect(gates.has(task)).toBe(true))
   const resume=gates.get(task)!
   gates.delete(task)
   resume(body)
  }
  const stage=(task:string,publicStage:string,key=publicStage)=>send(task,{requestKey:key,kind:'progress',publicStage})
  await stage(a,'review')
  await vi.waitFor(async()=>expect(await streams()).toMatchObject([{label:'独立任务 81',text:'正在核对任务要求。'}]))
  await stage(b,'review')
  await stage(a,'compare')
  await stage(b,'compare')
  await stage(a,'review','old')
  await stage(b,'compare','repeat')
  await vi.waitFor(()=>expect(gates.size).toBe(2))
  const both=await streams()
  expect(both).toMatchObject([81,82].map(n=>({label:'独立任务 '+n,text:'正在核对任务要求。\n\n正在比对已有资料。',seq:2,status:'streaming'})))
  expect(both[0]!.messageId).not.toBe(both[1]!.messageId)
  expect(JSON.stringify(both)).not.toMatch(/cluskit-worker|requestKey|publicStage/)
  await send(b,{requestKey:'ready',kind:'ready',summary:'比对报告'})
  await vi.waitFor(async()=>expect(await streams()).toMatchObject([
   both[0],{messageId:both[1]!.messageId,status:'settled',text:'「独立任务 82」比对报告'}]))
  expect((await assistantStreams(db).read(sessionId)).streams.some((s:any)=>s.label==='新结论（配置模板）')).toBe(false)
  await send(a,{requestKey:'pulse',kind:'progress',summary:'heartbeat'})
  await stage(a,'summarize')
  await vi.waitFor(async()=>expect((await streams())[0]).toMatchObject({messageId:both[0]!.messageId,status:'streaming',seq:3}))
  await send(a,{requestKey:'failed',kind:'failed',summary:'缺少所需资料'})
  await h.host.workers.whenIdle()
  const replies=db.assistantInbox.timeline(sessionId).filter((m:any)=>m.kind==='reply')
  expect(replies).toMatchObject([
   {messageId:both[1]!.messageId,content:'「独立任务 82」比对报告'},
   {messageId:both[0]!.messageId,content:'「独立任务 81」执行失败：缺少所需资料'}])
  expect((await streams())[0]).toMatchObject({status:'settled',text:replies[1].content})
  const c=h.admit(83)
  await stage(c,'review')
  await vi.waitFor(async()=>expect(await streams()).toHaveLength(3))
  db.tasks.control(c,'pause',1,'暂停测试任务')
  await h.host.workers.whenIdle()
  expect(await streams()).toHaveLength(2)
 }finally{await h.close()}
})

it('limits active question context to one explicit reference across native Router turns',async()=>{
 const h=await fixture(false,undefined,true)
 try{
  const a=h.admit(1011),b=h.admit(1022),db=h.ctx.cluskitDb
  await h.host.workers.whenIdle()
  const qa=db.runtime.questions('assistant',a)[0],qb=db.runtime.questions('assistant',b)[0]
  h.setMode('ready')
  for(const [n,task,question,other] of [[1,a,qa,qb],[2,b,qb,qa],[3,null,null,qa]] as const){
   const start=h.sent.length
   h.host.admission.admit({sessionId:'assistant',clientMessageId:'focus-'+n,content:'只看两台，别修改',...task?{referenceTaskId:task}:{}})
   await h.host.admission.whenIdle()
   const calls=h.sent.slice(start).filter(o=>o.tools.some((t:any)=>t.name==='assistant_router_propose'))
   expect(calls).toHaveLength(1)
   const messages=calls[0].messages,wire=JSON.stringify(messages)
   const batch=messages.filter((m:any)=>m.role==='user'&&m.source?.kind==='user').map((m:any)=>JSON.parse(m.content[0].text)).at(-1)
   expect(wire).not.toContain(other.questionId)
   if(task){
    expect(wire).not.toContain(task===a?b:a)
    expect(batch.pendingQuestions).toMatchObject([{taskId:task,questionId:question.questionId,expectedVersion:1,purpose:expect.stringContaining(task===a?'独立任务 1011':'独立任务 1022')}])
   }else{
    expect(wire).not.toContain(qb.questionId)
    expect(batch.pendingQuestions).toEqual([])
    const ref=db.router.identity(calls[0].sessionId),cp=db.router.checkpointEpoch(ref,{reason:'native_compaction'})
    for(const parked of [a,b,qa.questionId,qb.questionId])expect(cp.body).not.toContain(parked)
   }
  }
  for(const id of [a,b])expect(db.runtime.questions('assistant',id)).toMatchObject([{state:'pending',version:1}])
 }finally{await h.close()}
})

it('streams concurrent per-task worker report summaries via assistantStreams and settles to projection',async()=>{
 const h=await fixture(false,undefined,false,async(taskId)=>{
  await new Promise(resolve=>setTimeout(resolve,taskId.endsWith('a')?10:20))
  return {requestKey:'rep-'+taskId,kind:'ready',summary:`任务 ${taskId.slice(0,6)} 的流式总结第一段。补充第二段详细结论。`}
 })
 try{
  const db=h.ctx.cluskitDb,bus=assistantStreams(db)
  const a=h.admit(301),b=h.admit(302)
  const seen=new Map<string,string[]>()
  const stopWait=new AbortController()
  const collector=(async()=>{
   let cursor:string|undefined
   while(!stopWait.signal.aborted){
    try{
     const page=await bus.read('assistant',cursor,stopWait.signal)
     cursor=page.cursor
     for(const s of page.streams){
      if(s.streamKind==='task'&&s.taskId){
       const list=seen.get(s.taskId)??[]
       list.push(`${s.status}:${s.text}`)
       seen.set(s.taskId,list)
      }
     }
    }catch{break}
   }
  })()
  await h.host.workers.whenIdle()
  stopWait.abort()
  await collector
  expect(seen.has(a)).toBe(true)
  expect(seen.has(b)).toBe(true)
  expect(seen.get(a)!.some(x=>x.startsWith('streaming:')&&x.includes('流式总结'))).toBe(true)
  expect(seen.get(b)!.some(x=>x.startsWith('streaming:')&&x.includes('流式总结'))).toBe(true)
  const timeline=db.assistantInbox.timeline('assistant').filter((m:any)=>m.kind==='reply').map((m:any)=>m.content)
  expect(timeline.some((c:string)=>c.includes(a.slice(0,6)))).toBe(true)
  expect(timeline.some((c:string)=>c.includes(b.slice(0,6)))).toBe(true)
  bus.close()
 }finally{await h.close()}
},15_000)

it('adopts direct plain-text conclusion as ready report with completed turn/end and live streaming',async()=>{
 const h=await fixture()
 try{
  h.setMode('direct-text')
  const db=h.ctx.cluskitDb,bus=assistantStreams(db)
  const taskId=h.admit(401)
  const seen:string[]=[]
  const stopWait=new AbortController()
  const collector=(async()=>{
   let cursor:string|undefined
   while(!stopWait.signal.aborted){
    try{
     const page=await bus.read('assistant',cursor,stopWait.signal)
     cursor=page.cursor
     for(const s of page.streams){
      if(s.streamKind==='task'&&s.taskId===taskId)seen.push(`${s.status}:${s.text}`)
     }
    }catch{break}
   }
  })()
  await h.host.workers.whenIdle()
  stopWait.abort()
  await collector
  bus.close()
  const snap=db.runtime.snapshot('assistant',taskId)
  expect(snap.reports).toMatchObject([{kind:'ready',summary:'检查完成：\n\n| 节点 | BMC |\n|---|---|\n| p2c1 | 2.20 |'}])
  expect(seen.some(x=>x.startsWith('streaming:')&&x.includes('检查完成'))).toBe(true)
  const read=await h.ctx.sessionPersistence.open(h.created[0].id,'read')
  let events:any[]
  try{events=(await read.read()).events}finally{await read.close()}
  const turnEnd=events.findLast((e:any)=>e.type==='turn/end')
  expect(turnEnd?.data?.reason).toEqual({kind:'completed'})
  const lastAssistant=events.findLast((e:any)=>e.type==='assistant/message')
  expect(JSON.stringify(lastAssistant?.data?.message?.content??[])).toContain('p2c1')
  expect(events.some((e:any)=>e.type==='tool/call'&&e.data.name==='assistant_worker_report')).toBe(false)
 }finally{await h.close()}
},15_000)

it('discards preamble text before tool calls and only adopts the tool-free final conclusion',async()=>{
 const h=await fixture()
 try{
  h.setMode('direct-text-preamble')
  const db=h.ctx.cluskitDb,bus=assistantStreams(db)
  const taskId=h.admit(402)
  const seen:string[]=[]
  const stopWait=new AbortController()
  const collector=(async()=>{
   let cursor:string|undefined
   while(!stopWait.signal.aborted){
    try{
     const page=await bus.read('assistant',cursor,stopWait.signal)
     cursor=page.cursor
     for(const s of page.streams){
      if(s.streamKind==='task'&&s.taskId===taskId)seen.push(`${s.status}:${s.text}`)
     }
    }catch{break}
   }
  })()
  await h.host.workers.whenIdle()
  stopWait.abort()
  await collector
  bus.close()
  const snap=db.runtime.snapshot('assistant',taskId)
  expect(snap.reports).toMatchObject([{kind:'ready',summary:'最终结论：全部节点正常，无需处理。'}])
  expect(snap.reports[0].summary).not.toContain('PREAMBLE_BEFORE_TOOL')
  expect(seen.filter(x=>x.startsWith('settled:')).every(x=>!x.includes('PREAMBLE_BEFORE_TOOL'))).toBe(true)
  expect(seen.some(x=>x.includes('全部节点正常'))).toBe(true)
 }finally{await h.close()}
},15_000)

it('falls back to diagnoseWorkerFailure when a normal worker stops without report and without final text',async()=>{
 const h=await fixture()
 try{
  h.setMode('direct-empty')
  const db=h.ctx.cluskitDb
  const taskId=h.admit(403)
  await h.host.workers.whenIdle()
  const snap=db.runtime.snapshot('assistant',taskId)
  expect(snap.reports).toMatchObject([{kind:'failed'}])
  expect(snap.reports[0].summary).toContain('未调用')
 }finally{await h.close()}
},15_000)
