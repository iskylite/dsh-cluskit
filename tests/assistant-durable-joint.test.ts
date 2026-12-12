import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {parseRouterProposal} from '../packages/plugin-ops-ui/src/assistant-router.ts'
import {acceptBenchmarkDraftIn,type BenchmarkDraftPort} from '../packages/plugin-ops-ui/src/benchmark-draft.ts'
const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const sid='assistant'
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'card-durable-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'No model'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-action-cards')).default)
 let sends=0
 class Offline extends llm.LlmAdapter{
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:65536},defaultMaxTokens:2048}}
  async *stream(){sends++;throw Error('no model');yield {type:'finish',reason:{kind:'stop'}}}
 }
 ctx.llm.registerAdapter(['card-fixture'],new Offline())
 const agentOptions={provider:'card-fixture',model:'disabled'}
 let handle=await ctx.agents.create({sessionId:sid,agentOptions}),agent=handle.agent
 let cold=false
 const park=async()=>{await agent.whenIdle();await handle.dispose();cold=true}
 const reopen=async()=>{
  await agent.whenIdle()
  await handle.dispose()
  handle=await ctx.agents.resume({resumeSessionId:sid,agentOptions})
  agent=handle.agent
 }
 const store=ctx.cluskitDb as Ops.OpsStore
 new Ops.AssistantIdentity(store).bind(sid)
 const digest='7'.repeat(64)
 store.writeTx(d=>{
  seedPolicy(d,agentOptions,Date.now())
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node-01','node','TEST01','test-fake-01','debugging',1,1)").run()
  d.prepare("INSERT INTO benchmark_profiles(profile_id,version,name,spec_json,parser_version,published_at) VALUES('offline',1,'测试方案','{}','fixture',1)").run()
 })
 ctx.provide('sessionController',{async resolveAgent(id:string){
  if(cold&&id===sid){handle=await ctx.agents.resume({resumeSessionId:sid,agentOptions});agent=handle.agent;cold=false}
  return id===sid?{agent}:{error:'missing'}}})
 // No provider/transport or model. The selection/preview port alone is synthetic.
 const revisions:BenchmarkDraftPort={
  resolveProposal(_d,q){
   if(q.targetRef!=='node-01'||q.profileId!=='offline'||q.version!==1)throw Error('fixture_selection_mismatch')
   return {targetRef:q.targetRef,profileId:q.profileId,version:q.version,bindings:[]}
  },previewProposalIn(){return digest},
 }
 const providerId='clusbench:'+'a'.repeat(64)
 ctx.provide('cluskitOps',{previewConfiguredBenchmarkAction:async()=>({definition:{providerId,providerRevision:'b'.repeat(64),toolName:'bench_run',toolDigest:'c'.repeat(64)},previewDigest:'d'.repeat(64)}),
  revisions:{...revisions,capacity:()=>({providerId,available:true}),previewAdmissionIn:()=>({snapshotDigest:digest}),previewAdmission:()=>({binding:{profileId:'offline',version:1},required:0,snapshotDigest:digest})},profiles:{profileDetail:()=>({spec:{steps:[]}})}})
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection')
 const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'guest'}})
 const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
 const {admission,cards}=ctx.cluskitUi
 expect(admission.router.eligible).toBe(false)
 const inbox=store.assistantInbox!,router=store.router!
 const quote='给 TEST01 预演 测试方案',request={sessionId:sid,clientMessageId:'user-1',content:quote}
 const project=()=>admission.project(sid)
 const accept=async()=>{
  await expect(send('admitAssistant',request,guest)).rejects.toThrow()
  const {inputId}=await send('admitAssistant',request)
  await project()
  const epoch=router.ensureEpoch({sourceSessionId:sid,modelRef:'card-fixture/disabled',policyRevision:1})
  const batch=router.beginBatch(epoch,{inputIds:[inputId],manifest:{inputs:[{inputId,content:quote}]}})
  const raw=JSON.stringify({decisions:[{inputId,intents:[{kind:'accept',quote,benchmarkDraft:true,title:'隔离试验'}]}]})
  router.storeProposal(batch,raw)
  const result=inbox.commit({sessionId:sid,requestKey:batch.requestKey,decisions:parseRouterProposal(raw,[inputId])},(d,q)=>acceptBenchmarkDraftIn(revisions,d,q))
  router.markApplied(batch)
  const taskId=result.results[0]!.taskId
  expect(taskId).toBeTruthy()
  const row=store.readTx(d=>d.prepare("SELECT draft_id,task_id,origin_call_id FROM benchmark_plan_previews").get()!)
  expect(row.task_id).toBe(taskId);expect(row.origin_call_id).toBe('assistant-benchmark-input:'+result.results[0]!.inputId)
  expect(store.readTx(d=>d.prepare("SELECT kind,actor,enabled FROM assistant_sources WHERE session_id=?").all(sid))).toEqual([{kind:'owner_ui',actor:'owner',enabled:1}])
  const offer={sessionId:sid,action:'cluskit.benchmark.preview',draftId:String(row.draft_id)}
  await expect(send('offerCard',offer,guest)).rejects.toThrow()
  return {offer,inputId}
 }
 const proposals=()=>Object.keys(ctx.actionCards.view(agent.session).proposals)
 const presented=()=>store.readTx(tx=>tx.prepare('SELECT presented_at FROM benchmark_plan_previews').get()!.presented_at)
 const count=()=>store.readTx(tx=>['action_owner_commands','ops_operations','action_mandates','benchmark_runs','physical_holds'].map(t=>tx.prepare('SELECT count(*) AS n FROM '+t).get()!.n))
 const events=async()=>{
  const reader=await ctx.sessionPersistence.open(sid,'read')
  try{return (await reader.read()).events}
  finally{await reader.close()}
 }
 const disk=async()=> (await events()).filter((e:any)=>e.type==='assistant/message').map((e:any)=>e.data.message.id)
 const outputs=async()=> (await events()).filter((e:any)=>e.type==='plugin:cluskit/assistant-output').map((e:any)=>e.data)
 return {get agent(){return agent},cards,ctx,send,inbox,project,request,accept,store,presented,proposals,count,reopen,park,disk,outputs,events,sends:()=>sends,
  async close(){await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}}
}

it.each(['normal','conflicting'] as const)('couples owner input and native draft with a %s reply across ACK loss, reopen and a new owner input',async mode=>{
 const f=await fixture()
 try{
  const {offer,inputId}=await f.accept()
  const reply=f.inbox.outbox(sid)[0]!
  expect(reply.kind).toBe('reply')
  const conflict=mode==='conflicting'
  if(conflict){
   const {appendPluginRecord}=await load('@deepseek-ai/dsh-session-store')
   const {inputId,kind,projectionId,messageId}=reply
   appendPluginRecord(f.agent.session,'plugin:cluskit/assistant-output',{inputId,kind,projectionId,messageId,content:'冲突原件'})
   expect(await f.ctx.sessions.flush(f.agent.session)).toBe(true)
  }
  const pump=async()=>{if(conflict)await expect(f.project()).rejects.toThrow('assistant_projection_conflict');else await f.project()}
  await pump()
  expect(f.inbox.outbox(sid)).toEqual(conflict?[reply]:[])
  const original=await f.outputs()
  expect(original.map((p:any)=>p.content)).toEqual([f.request.content,conflict?'冲突原件':reply.content])
  let barriers=0
  const remove=f.ctx.on('session/flush',(s:any)=>{if(s===f.agent.session&&f.proposals().length){barriers++;throw Error('lost_card_ack')}})
  const first=await f.send('offerCard',offer).then(()=>true,(e:any)=>{if(!barriers)throw e;return false})
  remove();await f.agent.whenIdle()
  expect(first).toBe(false)
  expect(barriers).toBeGreaterThan(0)
  const id=f.proposals()[0]
  expect(id).toBeTruthy()
  expect(await f.disk()).toEqual([id])
  expect(f.presented()).toBeNull()
  await f.reopen()
  await Promise.all([pump(),f.cards.flushPending(f.agent)])
  expect(f.presented()).toEqual(expect.any(Number))
  expect(await f.send('offerCard',offer)).toEqual({cardId:id})
  expect(await f.send('cardView',{sessionId:sid,cardId:id})).toMatchObject({state:'open',actions:['publish_benchmark_provider']})
  expect(await f.send('admitAssistant',f.request)).toMatchObject({duplicate:true,inputId})
  await pump()
  const after={sessionId:sid,clientMessageId:'user-2',content:'还有什么需要我复核？'}
  const next=await f.send('admitAssistant',after)
  await pump()
  f.inbox.commit({sessionId:sid,requestKey:'no-change',decisions:[{inputId:next.inputId,kind:'ignore',reply:'等待复核'}]})
  await pump()
  await f.reopen()
  await pump()
  expect(await f.disk()).toEqual([id]);expect(f.proposals()).toEqual([id])
  expect((await f.events()).filter((e:any)=>e.type==='turn/start')).toHaveLength(1)
  expect(await f.outputs()).toEqual([...original,expect.objectContaining({inputId:next.inputId,content:after.content}),expect.objectContaining({content:'等待复核'})])
  expect(f.inbox.outbox(sid)).toEqual(conflict?[reply]:[])
  expect(f.store.readTx(d=>d.prepare("SELECT status,status_reason FROM tasks").all())).toEqual([{status:'waiting_user',status_reason:'approval_required'}])
  expect(f.store.readTx(d=>['work_mandates','task_runs','action_proposals','action_review_decisions'].map(t=>d.prepare('SELECT count(*) n FROM '+t).get()!.n))).toEqual([0,0,0,0])
  expect(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM action_binding_heads').get()!.n)).toBe(0)
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})

it('keeps unrelated owner input when its projection races the failed card barrier and both reopen paths',async()=>{
 const f=await fixture()
 try{
  const {offer}=await f.accept()
  await f.project()
  const pending={sessionId:sid,clientMessageId:'concurrent-owner',content:'新问题，请不要执行'}
  let overlapping:Promise<{inputId:string}>|undefined
  const off=f.ctx.on('session/flush',(s:any)=>{
   if(s!==f.agent.session||!f.proposals().length||overlapping)return
   overlapping=f.send('admitAssistant',pending)
   throw Error('lost_card_receipt')
  })
  await expect(f.send('offerCard',offer)).rejects.toThrow()
  off()
  const next=await overlapping
  expect(next?.inputId).toBeTruthy()
  await f.agent.whenIdle()
  await f.ctx.cluskitUi.admission.whenIdle()
  const id=f.proposals()[0]
  expect(id).toBeTruthy()
  expect(f.presented()).toBeNull()
  expect(await f.disk()).toEqual([id])
  await f.reopen()
  await Promise.all([f.cards.rebuild(sid),f.project()])
  await f.agent.whenIdle()
  await f.project()
  expect(await f.disk()).toEqual([id])
  expect(f.presented()).toEqual(expect.any(Number))
  expect(f.inbox.outbox(sid)).toEqual([])
  expect((await f.outputs()).map((p:any)=>p.content)).toEqual([f.request.content,expect.stringMatching(/已生成基准草案/),pending.content])
  expect((await f.events()).filter((e:any)=>e.type==='turn/start')).toHaveLength(1)
  expect(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM action_binding_heads').get()!.n)).toBe(0)
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
