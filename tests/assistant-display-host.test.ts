import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>,provider='display-host-fixture'
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-display-host-'))),previous=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Stable assistant display fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-action-cards')).default)
 const gateway=new Gateway(ctx.cluskitDb,home);ctx.provide('opsMcp',gateway);gateway.bindAssistant('assistant')
 ctx.cluskitDb.writeTx((d:any)=>seedPolicy(d,{provider,model:'fixture'},Date.now()))
 ctx.provide('rsiEval',{manifest:installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})})
 const cwd=join(home,'cluskit/workspaces/assistant');mkdirSync(cwd,{recursive:true,mode:0o700})
 const workspace={id:'assistant-workspace',path:cwd,title:'运维助手',sessionIds:['assistant'],async attachSession(id:string){if(!this.sessionIds.includes(id))this.sessionIds.push(id)},async setTitle(title:string){this.title=title}}
 ctx.provide('workspaceRegistry',{list:()=>[workspace],resolveByPath:async()=>workspace,create:async()=>workspace})
 const root=await ctx.agents.create({sessionId:'assistant',meta:{cwd},agentOptions:{provider,model:'fixture'}})
 let created=0
 // The public UI RPC runs against real native Agents/Sessions and JSONL.
 // This adapter supplies the public controller's create/resolve capability.
 ctx.provide('sessionController',{async resolveAgent(id:string){const agent=ctx.agents.get(id);return agent?{agent}:{error:'missing'}},async create({sessionId}:{sessionId:string}){
  created++;await ctx.agents.create({sessionId,meta:{cwd},agentOptions:{provider,model:'fixture'}});await workspace.attachSession(sessionId);return {sessionId}
 }})
 const sent:any[]=[],entered:{done?:(()=>void)}={},workerEntered:{done?:(()=>void)}={}
 let serial=0,ready=false,holdRouter=false,release:(()=>void)|undefined,holdWorker=false,releaseWorker:(()=>void)|undefined
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
  async *stream(q:any){
   sent.push(q)
   const router=q.tools.some((t:any)=>t.name==='assistant_router_propose')
   let name:string,args:unknown
   if(router){
    if(holdRouter){holdRouter=false;entered.done?.();await new Promise<void>(done=>{release=done})}
    const raw=[...q.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content[0]?.text.includes('"inputs"'))
    const data=JSON.parse(raw.content[0].text),batch=data.frozenBatch??data
    name='assistant_router_propose';args={decisions:batch.inputs.map((i:any)=>({inputId:i.inputId,intents:[{kind:'accept',quote:i.content,title:'换绑期间新任务'}]}))}
   }else{
    if(holdWorker){holdWorker=false;workerEntered.done?.();await new Promise<void>(done=>{releaseWorker=done})}
    const lastUser=q.messages.findLastIndex((m:any)=>m.role==='user'&&m.source?.kind==='user')
    const turnMessages=lastUser>=0?q.messages.slice(lastUser+1):q.messages
    const read=turnMessages.some((m:any)=>m.role==='tool'&&m.content.some((b:any)=>b.type==='text'&&b.text.includes('nextOffset')))
    name=read?(ready?'assistant_worker_report':'assistant_worker_question'):'assistant_worker_context'
    args=!read?{}:ready?{requestKey:'ready',kind:'ready',summary:'按原任务要求完成的报告'}:{requestKey:'question',prompt:'请确认原任务报告标题'}
   }
   const id='display-call-'+ ++serial,raw=JSON.stringify(args)
   yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}};yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
 const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
 return {ctx,home,send,guest,sent,root:root.agent,created:()=>created,setReady:()=>{ready=true},hold:()=>{holdRouter=true;return new Promise<void>(done=>{entered.done=done})},release:()=>release?.(),holdWorker:()=>{holdWorker=true;return new Promise<void>(done=>{workerEntered.done=done})},releaseWorker:()=>releaseWorker?.(),async close(){release?.();releaseWorker?.();await ctx.fiber.dispose();await gateway.close();if(previous===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previous;rmSync(home,{recursive:true,force:true})}}
}

it('rebinds an active task, question and Source through owner RPC without redispatch, reconstructs cards, and projects each business record once',async()=>{
 const h=await fixture()
 try{
  const admitted=await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'original',content:'保留原任务、来源与材料，先问报告标题'})
  const accepted=h.ctx.cluskitDb.assistantInbox.commit({sessionId:'assistant',requestKey:'accept-original',decisions:[{inputId:admitted.inputId,kind:'accept',title:'稳定业务任务'}]})
  const taskId=accepted.results[0].taskId
  await h.ctx.cluskitUi.workers.whenIdle();await h.ctx.cluskitUi.admission.whenIdle()
  expect(h.sent).toHaveLength(2)
  h.ctx.cluskitDb.writeTx((d:any)=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node','node','节点','physical:node','debugging',1,1)").run()
   d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('display-chart',?,'node','fixture',1,1,1)").run(taskId)
   d.prepare("INSERT INTO task_turns VALUES('assistant',1,?,1,'ended',NULL)").run(taskId)
  })
  const source=await h.send('configureAssistantSource',{sessionId:'assistant',kind:'health',scope:{objectRef:'node'},mode:'observe',expectedRevision:0,requestKey:'source-original'})
  await h.send('subscribeAssistantSource',{sessionId:'assistant',sourceId:source.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'subscribe-original'})
  const oldCard=await h.send('offerCard',{sessionId:'assistant',action:'cluskit.chart.metric_view',taskId})
  const before=await h.send('state',{sessionId:'assistant'}),page=await h.send('assistantTimeline',{sessionId:'assistant'})
  const original=page.items.find((i:any)=>i.kind==='input'&&i.inputId===admitted.inputId)
  expect(original?.messageId).toBeTruthy()
  expect(before.items.find((i:any)=>i.id===taskId)).toMatchObject({anchorTurnId:'1',anchorMessageId:original.messageId})
  const request={expectedSessionId:'assistant',expectedBindingRevision:before.bindingRevision,requestKey:'move-active-display'}
  await expect(h.send('rebindAssistant',request,h.guest)).rejects.toThrow('access denied')
  const rebuild=h.ctx.cluskitUi.cards.rebuild
  let projectionAttempts=0
  h.ctx.cluskitUi.cards.rebuild=async(sid:string)=>{if(++projectionAttempts===1)throw Error('fixture projection unavailable');return rebuild(sid)}
  const moved=await h.send('rebindAssistant',request),current=moved.sessionId
  expect(moved).toMatchObject({assistantId:before.assistantId,bindingRevision:2,previousSessionId:'assistant',duplicate:false})
  expect(h.sent).toHaveLength(2);expect(h.created()).toBe(1)
  const snapshot=await h.send('state',{sessionId:current})
  expect(snapshot.items.find((i:any)=>i.id===taskId)).toMatchObject({anchorTurnId:null})
  expect((await h.send('runtimeTask',{sessionId:current,taskId})).task.status).toBe('waiting_user')
  const questions=await h.send('runtimeQuestions',{sessionId:current,taskId});expect(questions).toHaveLength(1)
  expect((await h.send('assistantSources',{sessionId:current,taskId})).ports).toMatchObject([{sourceId:source.sourceId,sessionId:'assistant'}])
  const newPage=await h.send('assistantTimeline',{sessionId:current})
  expect(newPage.items.map((i:any)=>i.projectionId)).toEqual(page.items.map((i:any)=>i.projectionId))
  expect(newPage.items.every((i:any)=>i.sessionId===current&&i.sourceSessionId==='assistant')).toBe(true)
  const display=h.ctx.sessions.get(current),records=async()=> (await display.readEvents()).filter((e:any)=>e.type==='plugin:cluskit/assistant-output')
  const projected=await records()
  expect(projected).toHaveLength(newPage.items.length)
  const rebound=projected.find((event:any)=>event.data.inputId===admitted.inputId&&event.data.kind==='input')
  expect(rebound.data.messageId).not.toBe(original.messageId)
  expect(snapshot.items.find((i:any)=>i.id===taskId).anchorMessageId).toBe(rebound.data.messageId)
  expect(await h.send('rebindAssistant',request)).toMatchObject({...moved,duplicate:true});expect(h.created()).toBe(1)
  expect(projectionAttempts).toBe(2)
  await expect(rebuild('assistant')).rejects.toThrow('assistant_scope_denied')
  await h.ctx.cluskitUi.admission.project('assistant');expect(await records()).toEqual(projected)
  const newCards=Object.values(h.ctx.actionCards.view(display).proposals) as any[]
  expect(newCards).toHaveLength(1);expect(newCards[0].cardId).not.toBe(oldCard.cardId)
  expect(await h.send('cardView',{sessionId:current,cardId:newCards[0].cardId})).toMatchObject({subject:{taskId}})
  await expect(h.send('runtimeTask',{sessionId:'assistant',taskId})).rejects.toThrow('assistant_scope_denied')
  await expect(h.send('configureAssistantSource',{sessionId:'assistant',sourceId:source.sourceId,kind:'health',scope:{objectRef:'node'},mode:'auto',expectedRevision:1,requestKey:'old-source-control'})).rejects.toThrow('assistant_scope_denied')
  await expect(h.send('control',{sessionId:'assistant',taskId,intent:'pause',expectedControlRevision:1,reason:'旧入口不能控制'})).rejects.toThrow('assistant_scope_denied')
  await expect(h.send('answerRuntimeQuestion',{sessionId:'assistant',questionId:questions[0].questionId,expectedVersion:1,expectedRevision:1,expectedControlRevision:1,requestKey:'old-answer',answer:'不得生效'})).rejects.toThrow('assistant_scope_denied')
  h.setReady();await h.send('answerRuntimeQuestion',{sessionId:current,questionId:questions[0].questionId,expectedVersion:1,expectedRevision:1,expectedControlRevision:1,requestKey:'new-answer',answer:'原任务报告标题'})
  await h.ctx.cluskitUi.workers.whenIdle();await h.ctx.cluskitUi.admission.whenIdle()
  const completed=await h.send('runtimeTask',{sessionId:current,taskId}),ready=completed.reports.find((r:any)=>r.kind==='ready')
  expect(ready).toBeTruthy()
  expect(completed.task.status).toBe('completed')
  await expect(h.send('acceptRuntimeReport',{sessionId:current,taskId,reportId:ready.reportId,expectedRevision:1,expectedControlRevision:1,requestKey:'new-accept'})).rejects.toThrow('no active Remote method exports this endpoint')
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT session_id,status FROM tasks WHERE id=?').get(taskId))).toEqual({session_id:'assistant',status:'completed'})
  expect(h.sent).toHaveLength(4)
 }finally{await h.close()}
},15_000)

it('keeps an in-flight Router epoch and its frozen batch while the owner changes display and admits the next input',async()=>{
 const h=await fixture()
 try{
  const entered=h.hold()
  await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'routing-before',content:'换绑前已冻结的原委托'})
  await entered
  const before=await h.send('state',{sessionId:'assistant'}),ref=h.ctx.cluskitUi.admission.router.state()
  const moved=await h.send('rebindAssistant',{expectedSessionId:'assistant',expectedBindingRevision:before.bindingRevision,requestKey:'move-running-router'})
  expect(h.ctx.cluskitUi.admission.router.state().epochId).toBe(ref.epochId)
  await h.send('admitAssistant',{sessionId:moved.sessionId,clientMessageId:'routing-after',content:'新显示上另一个独立委托'})
  h.release();await h.ctx.cluskitUi.admission.whenIdle();await h.ctx.cluskitUi.workers.whenIdle()
  const routes=h.sent.filter(q=>q.tools.some((t:any)=>t.name==='assistant_router_propose'))
  expect(routes).toHaveLength(2);expect(new Set(routes.map(q=>q.sessionId)).size).toBe(1)
  const tasks=h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT session_id FROM tasks ORDER BY created_at,rowid').all())
  expect(tasks).toEqual([{session_id:'assistant'},{session_id:moved.sessionId}])
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_epochs').get().n)).toBe(1)
 }finally{await h.close()}
},15_000)

function seedChartPair(h:Awaited<ReturnType<typeof fixture>>){
  const db=h.ctx.cluskitDb,sessionId='assistant'
  const tasks=['a','b'].map(name=>db.tasks.createTask(sessionId,name))
  db.writeTx((d:any)=>tasks.forEach((taskId,i)=>{
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,last_poll_at,created_at,updated_at)
    VALUES(?,'benchmark_run',?,1,'fixture',?,'digest',?,'dispatched',1,1,1)`).run('op-'+i,taskId,'request-'+i,'job-'+i)
  }))
  return {tasks,sessionId}
}

it('rebuilds both task charts in one display recovery, without retry, redispatch or duplicates',async()=>{
 const h=await fixture()
 try{
  const {tasks,sessionId}=seedChartPair(h)
  // An outer native middleware yields once after the card was appended,
  // before the driver can finish the turn. No changes to Agent status or queues.
  h.ctx.on('agent/pre-step',async(_:unknown,next:()=>Promise<unknown>)=>{
   const result=await next()
   await new Promise<void>(resolve=>setImmediate(resolve))
   return result
  },{prepend:true})
  const inserted:string[]=[]
  h.ctx.on('agent/inbox/inserted',({message}:any)=>inserted.push(message.id))
  const cards=h.ctx.cluskitUi.cards
  const proposals=()=>Object.keys(h.ctx.actionCards.view(h.root.session).proposals).sort()
  await cards.rebuild(sessionId)
  await h.root.whenIdle()
  const ids=proposals()
  expect(ids).toHaveLength(2)
  const views=await Promise.all(ids.map(cardId=>h.send('cardView',{sessionId,cardId})))
  expect(views.map(v=>v.subject)).toEqual(expect.arrayContaining(tasks.map((taskId,i)=>({taskId,operationId:'op-'+i}))))
  await cards.rebuild(sessionId)
  expect(proposals()).toEqual(ids)
  expect(inserted).toHaveLength(2)
  expect(new Set(inserted).size).toBe(2)
  expect(h.sent).toEqual([])
 }finally{await h.close()}
})

it.each(['stop','pending input'])('stops a recovery batch after %s without replaying the first card',async reason=>{
 const h=await fixture()
 try{
  const {sessionId,tasks}=seedChartPair(h),llm=await load('@deepseek-ai/dsh-llm')
  const input=llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'保留人工输入'}]})
  h.ctx.on('agent/pre-step',async(_:unknown,next:()=>Promise<unknown>)=>{
   const result=await next()
   if(reason==='stop')h.root.cancel({kind:'user'})
   else h.root.inject(input)
   return result
  },{prepend:true})
  await h.ctx.cluskitUi.cards.rebuild(sessionId)
  await h.root.whenIdle()
  const ids=Object.keys(h.ctx.actionCards.view(h.root.session).proposals)
  expect(ids).toHaveLength(1)
  if(reason==='pending input'){
   await expect(h.send('offerCard',{sessionId,action:'cluskit.chart.metric_view',taskId:tasks[0],operationId:'op-0'})).rejects.toThrow('assistant_turn_busy')
   expect(h.root.inbox.nextStep.map((m:any)=>m.id)).toEqual([input.id])
  }
  expect(h.sent).toEqual([])
 }finally{await h.close()}
})

it('auto-completes a ready report and no longer exports legacy accept/reject RPCs',async()=>{
 const h=await fixture()
 try{
  h.setReady()
  const sessionId='assistant',admitted=await h.send('admitAssistant',{sessionId,clientMessageId:'review-me',content:'核对清单并提交报告'})
  const taskId=h.ctx.cluskitDb.assistantInbox.commit({sessionId,requestKey:'accept-review-task',decisions:[{inputId:admitted.inputId,kind:'accept',title:'报告复核'}]}).results[0].taskId
  const idle=async()=>{await h.ctx.cluskitUi.workers.whenIdle();await h.ctx.cluskitUi.admission.whenIdle()}
  await idle()
  const state=await h.send('state',{sessionId}),view=await h.send('runtimeTask',{sessionId,taskId}),ready=view.reports[0]
  expect(ready.kind).toBe('ready')
  expect(view.task.status).toBe('completed')
  const q={sessionId,taskId,reportId:ready.reportId,expectedReportSha256:ready.sha256,expectedRevision:view.task.revision,
   expectedControlRevision:view.task.controlRevision,expectedBindingRevision:state.bindingRevision,expectedGeneration:state.recovery.generation,
   requestKey:'owner-reject',reason:'补齐每个节点的原件引用'}
  await expect(h.send('rejectRuntimeReport',q,h.guest)).rejects.toThrow('no active Remote method exports this endpoint')
  await expect(h.send('rejectRuntimeReport',q)).rejects.toThrow('no active Remote method exports this endpoint')
  const acceptance={sessionId,taskId,reportId:ready.reportId,expectedRevision:1,expectedControlRevision:1,requestKey:'sign-report'}
  await expect(h.send('acceptRuntimeReport',acceptance)).rejects.toThrow('no active Remote method exports this endpoint')
  expect(h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT (SELECT count(*) FROM publications) outbound,(SELECT count(*) FROM ops_operations) effects,(SELECT count(*) FROM task_runs) runs').get())).toEqual({outbound:0,effects:0,runs:1})
  expect(h.sent).toHaveLength(2)
 }finally{await h.close()}
})

it('publishes and disables a UTC schedule through owner RPC; a clock alone cannot create work',async()=>{
 const h=await fixture()
 try{
  const stamp={sessionId:'assistant',scheduleId:'observe',expectedRevision:0,expectedBindingRevision:1,expectedGeneration:1,requestKey:'publish'}
  const q={...stamp,firstUtc:Date.now()+250,intervalMs:60000,misfire:'catch_up_once',enabled:true}
  await expect(h.send('publishAssistantSchedule',q,h.guest)).rejects.toThrow('access denied')
  const published=await h.send('publishAssistantSchedule',q)
  expect(published).toMatchObject({revision:1,enabled:true,nextUtc:q.firstUtc})
  expect(await h.send('publishAssistantSchedule',q)).toEqual(published)
  await expect(h.send('subscribeAssistantSource',{sessionId:'assistant',sourceId:published.sourceId,taskId:'untrusted',mode:'own'})).rejects.toThrow('schedule_publication_required')
  const rows=(table:string)=>h.ctx.cluskitDb.readTx((d:any)=>d.prepare('SELECT * FROM '+table).all())
  await expect.poll(()=>rows('assistant_schedule_occurrences')).toMatchObject([{disposition:'observed'}])
  const state=await h.send('assistantSources',{sessionId:'assistant'})
  expect(state.schedules).toMatchObject([{revision:1,nextUtc:q.firstUtc+60000,sourceId:published.sourceId}])
  expect(state.consumers).toContainEqual({kind:'schedule',available:true,producer:'assistant_schedule_occurrences'})
  const off={...stamp,expectedRevision:1,requestKey:'off'}
  await expect(h.send('disableAssistantSchedule',off,h.guest)).rejects.toThrow('access denied')
  expect(await h.send('disableAssistantSchedule',off)).toMatchObject({enabled:false,revision:2,nextUtc:null})
  expect(rows('source_events')).toHaveLength(1)
  for(const t of ['tasks','run_model_charges','action_mandates','ops_operations'])expect(rows(t)).toEqual([])
  expect(h.sent).toEqual([])
 }finally{await h.close()}
})

it('projects runtime question answer immediately before the resumed worker finishes',async()=>{
 const h=await fixture()
 try{
  const sessionId='assistant'
  const admitted=await h.send('admitAssistant',{sessionId,clientMessageId:'immediate-q',content:'需要确认后继续的任务'})
  const taskId=h.ctx.cluskitDb.assistantInbox.commit({sessionId,requestKey:'accept-immediate-q',decisions:[{inputId:admitted.inputId,kind:'accept',title:'待确认任务'}]}).results[0].taskId
  await h.ctx.cluskitUi.workers.whenIdle();await h.ctx.cluskitUi.admission.whenIdle()
  const questions=await h.send('runtimeQuestions',{sessionId,taskId})
  expect(questions).toHaveLength(1)
  h.setReady()
  const workerStarted=h.holdWorker()
  await h.send('answerRuntimeQuestion',{sessionId,questionId:questions[0].questionId,expectedVersion:1,expectedRevision:1,expectedControlRevision:1,requestKey:'immediate-answer',answer:'确认执行'})
  await workerStarted
  await h.ctx.cluskitUi.admission.whenIdle()
  const outputs=async()=>(await h.root.session.readEvents()).filter((e:any)=>e.type==='plugin:cluskit/assistant-output').map((e:any)=>e.data)
  const beforeFinish=await outputs()
  expect(beforeFinish.some((d:any)=>d.kind==='reply'&&d.content.includes('补充信息：确认执行'))).toBe(true)
  expect(beforeFinish.some((d:any)=>d.kind==='reply'&&d.content.includes('按原任务要求完成的报告'))).toBe(false)
  h.releaseWorker()
  await h.ctx.cluskitUi.workers.whenIdle();await h.ctx.cluskitUi.admission.whenIdle()
  const completed=await h.send('runtimeTask',{sessionId,taskId})
  expect(completed.task.status).toBe('completed')
  expect((await outputs()).some((d:any)=>d.kind==='reply'&&d.content.includes('按原任务要求完成的报告'))).toBe(true)
 }finally{await h.close()}
},15_000)
