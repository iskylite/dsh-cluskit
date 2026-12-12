import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installOpsCards} from '../packages/plugin-ops-ui/src/cards.ts'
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
 const taskId=store.tasks.createTask(sid,'隔离预演','benchmark'),draftId='pending-test',digest='7'.repeat(64)
 const input={taskId,profileId:'readonly-fixture',version:1,targetRef:'unused',bindings:[]}
 store.writeTx(d=>{
  d.prepare('INSERT INTO benchmark_plan_previews(draft_id,session_id,origin_call_id,generation,task_id,input_json,snapshot_digest,created_at) VALUES(?,?,?,1,?,?,?,1)').run(draftId,sid,'owner-benchmark-draft:case-1',taskId,JSON.stringify(input),digest)
  d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(taskId)
 })
 ctx.provide('sessionController',{async resolveAgent(id:string){
  if(cold&&id===sid){handle=await ctx.agents.resume({resumeSessionId:sid,agentOptions});agent=handle.agent;cold=false}
  return id===sid?{agent}:{error:'missing'}}})
 ctx.provide('cluskitOps',{revisions:{previewAdmission:()=>({binding:{profileId:input.profileId,version:1},required:0,snapshotDigest:digest})},profiles:{profileDetail:()=>({spec:{steps:[]}})}})
 const cards=installOpsCards(ctx)
 const offer=()=>cards.offer({sessionId:sid,action:'cluskit.benchmark.preview',draftId})
 const proposals=()=>Object.keys(ctx.actionCards.view(agent.session).proposals)
 const presented=()=>store.readTx(tx=>tx.prepare('SELECT presented_at FROM benchmark_plan_previews').get()!.presented_at)
 const count=()=>store.readTx(tx=>['action_owner_commands','ops_operations','action_mandates','benchmark_runs','physical_holds'].map(t=>tx.prepare('SELECT count(*) AS n FROM '+t).get()!.n))
 const disk=async()=>{
  const reader=await ctx.sessionPersistence.open(sid,'read')
  try{return (await reader.read()).events.filter((e:any)=>e.type==='assistant/message').map((e:any)=>e.data.message.id)}
  finally{await reader.close()}
 }
 return {get agent(){return agent},cards,ctx,offer,store,presented,proposals,count,reopen,park,disk,taskId,sends:()=>sends,
  async close(){await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}}
}
it('owner preview offer commits one stable card and never authorizes work by reopening',async()=>{
 const f=await fixture()
 try{
  const first=await f.offer()
  await f.agent.whenIdle()
  expect(f.proposals()).toEqual([first.cardId])
  expect(f.presented()).toEqual(expect.any(Number))
  const original=f.presented()
  await f.reopen()
  expect(await f.offer()).toEqual(first)
  expect(f.presented()).toEqual(original)
  expect(await f.disk()).toEqual([first.cardId])
  expect(f.proposals()).toEqual([first.cardId])
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it('a native preview must not be marked presented until an ACK exists; reuse exact receipt on retry',async()=>{
 const f=await fixture()
 try{
  let failed=0
  const remove=f.ctx.on('session/flush',(s:any)=>{if(s===f.agent.session&&f.proposals().length){failed++;throw Error('lost_card_flush_ack')}})
  const submit=()=>f.offer().then(r=>r.cardId,()=>null)
  const one=await submit()
  await f.agent.whenIdle()
  const two=await submit()
  const id=f.proposals()[0]
  expect(id).toBeTruthy()
  remove()
  expect({one,two,presented:f.presented(),ackRequested:failed>0}).toEqual({one:null,two:null,presented:null,ackRequested:true})
  expect(f.proposals()).toHaveLength(1)
  expect(await f.disk()).toEqual([id])
  await f.reopen()
  expect(await f.offer()).toEqual({cardId:id})
  expect(await f.disk()).toEqual([id])
  expect(f.proposals()).toEqual([id])
  expect(f.presented()).toEqual(expect.any(Number))
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it('keeps a draft in flight across the barrier; multi-click and concurrent recovery issue at most one card',async()=>{
 const f=await fixture()
 try{
  let during:Promise<unknown>|undefined
  const stop=f.ctx.on('session/flush',(s:any)=>{
   if(s===f.agent.session&&f.proposals().length&&!during)
    during=f.offer().then(()=>false,err=>err.message==='card_offer_busy')
  })
  const [first,also]=await Promise.all([f.offer(),f.offer().catch(e=>e.message),f.cards.flushPending(f.agent)])
  stop();await f.agent.whenIdle()
  expect(also).toBe('card_offer_busy')
  expect(await during).toBe(true)
  expect(await f.disk()).toEqual([first.cardId])
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it.each(['quarantine','generation','binding','task'] as const)('does not bless a draft on a %s change concurrent with the native flush',async mode=>{
 const f=await fixture()
 try{
  let changed=false
  const stop=f.ctx.on('session/flush',(s:any)=>{
   if(s!==f.agent.session||!f.proposals().length||changed)return
   changed=true
   if(mode==='binding')new Ops.AssistantIdentity(f.store).rebind({sessionId:sid,targetSessionId:'elsewhere',expectedRevision:1,requestKey:'move',cutoff:2})
   else f.store.writeTx(d=>d.exec(mode==='generation'?'UPDATE runtime_state SET recovery_generation=recovery_generation+1':
    mode==='task'?'UPDATE tasks SET revision=revision+1':'UPDATE runtime_state SET recovery_quarantine=1'))
  })
  const result=await f.offer().then(()=>true,()=>false)
  stop()
  expect({changed,result,presented:f.presented()}).toEqual({changed:true,result:false,presented:null})
  expect(await f.disk()).toHaveLength(1)
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it('does not rewrite or infer authorization from an old marker even when the original Session has no such card',async()=>{
 const f=await fixture()
 try{
  f.store.writeTx(d=>d.exec('UPDATE benchmark_plan_previews SET presented_at=1234'))
  await f.cards.flushPending(f.agent)
  expect(f.proposals()).toEqual([])
  const {cardId}=await f.offer()
  await f.reopen()
  expect(await f.offer()).toEqual({cardId})
  expect(f.presented()).toBe(1234)
  expect(await f.disk()).toEqual([cardId])
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it('skips a full page of failed previews without a timer loop, then processes unrelated tied rows',async()=>{
 const f=await fixture()
 try{
  for(let i=0;i<18;i++){
   const draftId='case-'+String(i).padStart(2,'0'),taskId=f.store.tasks.createTask(sid,draftId,'benchmark')
   const input={taskId,profileId:'readonly-fixture',version:1,targetRef:'unused',bindings:[]}
   f.store.writeTx(d=>{
    const origin=i<16?'assistant-input:missing-'+i:'owner-benchmark-draft:'+draftId
    d.prepare('INSERT INTO benchmark_plan_previews(draft_id,session_id,origin_call_id,generation,task_id,input_json,snapshot_digest,created_at) VALUES(?,?,?,1,?,?,?,1)').run(draftId,sid,origin,taskId,JSON.stringify(i<16?{...input,taskId:'unknown'}:input),'7'.repeat(64))
    d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(taskId)
   })
  }
  await f.cards.flushPending(f.agent)
  expect(f.proposals()).toEqual([])
  for(let i=0;i<3;i++){
   await f.cards.flushPending(f.agent)
   await f.agent.whenIdle()
  }
  const done=()=>f.store.readTx(d=>d.prepare('SELECT draft_id FROM benchmark_plan_previews WHERE presented_at IS NOT NULL ORDER BY draft_id').all().map(r=>r.draft_id))
  expect(done()).toEqual(['case-16','case-17','pending-test'])
  await f.reopen()
  await f.cards.flushPending(f.agent)
  expect(done()).toEqual(['case-16','case-17','pending-test'])
  expect(await f.disk()).toHaveLength(3)
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})

it('uses a card loaded by a cold writer without claiming another turn, even after a lost ACK',async()=>{
 const f=await fixture()
 try{
  const stop=f.ctx.on('session/flush',(s:any)=>{if(s===f.agent.session&&f.proposals().length)throw Error('lost_ack')})
  await f.offer().catch(()=>null)
  stop()
  const id=f.proposals()[0]
  expect(id).toBeTruthy()
  await f.park()
  expect(f.ctx.sessions.get(sid)).toBeUndefined()
  expect(await f.offer()).toEqual({cardId:id})
  await f.agent.whenIdle()
  expect(f.presented()).toEqual(expect.any(Number))
  expect(await f.disk()).toEqual([id])
  expect((await f.agent.session.readEvents()).filter((e:any)=>e.type==='turn/start')).toHaveLength(1)
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
it('does not treat a coalesced proposal as a receipt if another message has the same id',async()=>{
 const f=await fixture()
 try{
  const stop=f.ctx.on('session/flush',(s:any)=>{if(s===f.agent.session&&f.proposals().length)throw Error('lost_ack')})
  await f.offer().catch(()=>null)
  stop()
  await f.agent.whenIdle()
  const id=f.proposals()[0]
  expect(id).toBeTruthy()
  const {createUserMessage,createAssistantMessage,freezeMessage}=await load('@deepseek-ai/dsh-llm')
  // Give another genuine native turn a same-id, non-card response. The host's
  // dict still contains ONE signed proposal but it cannot prove unique delivery.
  const cleanup=f.ctx.on('agent/pre-step',async({agent,turn,step}:any)=>{
   const seed=createAssistantMessage({content:[],source:{provider:'card-fixture',model:'disabled'}})
   const message=freezeMessage({...seed,id,content:[{type:'text',text:'另一个测试回执'}]})
   agent.session.append('step/start',{turn,step})
   agent.session.append('assistant/message',{message,stream:[],turn,step},{surfaceOp:'append'})
   agent.session.append('step/end',{turn,step})
   return {kind:'enter',messages:[]}
  },{prepend:true})
  f.agent.followup(createUserMessage({source:{kind:'cluskit-followup-wake'},content:[{type:'text',text:'只读夹具'}]}))
  await f.agent.whenIdle()
  cleanup()
  expect(f.proposals()).toEqual([id])
  await expect(f.offer()).rejects.toThrow('card_origin_unverified')
  expect(f.presented()).toBeNull()
  expect(await f.disk()).toEqual([id,id])
  expect(f.count()).toEqual([0,0,0,0,0]);expect(f.sends()).toBe(0)
 }finally{await f.close()}
})
