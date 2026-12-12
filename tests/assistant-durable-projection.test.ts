import {mkdtempSync,realpathSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installAssistantAdmission} from '../packages/plugin-ops-ui/src/assistant-admission.ts'
const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const sid='assistant', eventType='plugin:cluskit/assistant-output'
async function fixture(split=false){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'projection-durable-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'No model'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 if(split)writeFileSync(join(home,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 await ctx.plugin(Ops)
 const {appendPluginRecord}=await load('@deepseek-ai/dsh-session-store')
 const session=(await ctx.agents.create({sessionId:sid})).agent.session
 const store=ctx.cluskitDb as Ops.OpsStore,inbox=store.assistantInbox!
 new Ops.AssistantIdentity(store).bind(sid)
 let admission:ReturnType<typeof installAssistantAdmission>|undefined
 const start=()=>admission??=installAssistantAdmission(ctx)
 if(!split)expect(start().router.eligible).toBe(false)
 const {inputId}=inbox.admit({sessionId:sid,clientMessageId:'unique',content:'核对任务进展'})
 inbox.commit({sessionId:sid,requestKey:'fixture-ignore',decisions:[{inputId,kind:'ignore',reply:'只读回执'}]})
 const pending=()=>inbox.outbox(sid),payload=pending().map(({projectionId,messageId,inputId,kind,content})=>({projectionId,messageId,inputId,kind,content}))
 expect(payload).toHaveLength(2)
 const place=async(data:unknown)=>{appendPluginRecord(session,eventType,data);expect(await ctx.sessions.flush(session)).toBeTruthy()}
 return {ctx,store,inbox,session,payload,pending,place,start,project:()=>start().project(sid),
  records:async()=> (await session.readEvents()).filter((e:any)=>e.type===eventType).map((e:any)=>e.data),
  async close(){await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}}
}
it('reuses both exact persisted records after lost ack and concurrent reopen; no extra output',async()=>{
 const f=await fixture()
 try{
  for(const data of f.payload)await f.place(data)
  await Promise.all([f.project(),f.project()])
  expect(f.pending()).toEqual([])
  expect(await f.records()).toEqual(f.payload)
 }finally{await f.close()}
})
it.each(['content','kind','projectionId','inputId','surplus','double'] as const)('does not mark conflicting native record delivered: %s',async reason=>{
 const f=await fixture()
 try{
  const reply=f.payload[1]!
  await f.place(f.payload[0])
  if(reason==='double')await f.place(reply)
  const data=reason==='surplus'?{...reply,usage:1}:reason==='double'?{...reply,content:'不同的副本'}:{...reply,[reason]:reason==='kind'?'input':'不是原文'}
  await f.place(data)
  const before=await f.records()
  const error=await f.project().then(()=>null,e=>String(e))
  const pending=f.pending().map(p=>p.projectionId)
  expect({pending,unchanged:JSON.stringify(await f.records())===JSON.stringify(before)}).toEqual({pending:[reply.projectionId],unchanged:true})
  expect(error).toContain('assistant_projection_conflict')
 }finally{await f.close()}
})

it('accepts normal host metadata and unordered payload keys, not arbitrary extra keys in the payload',async()=>{
 const f=await fixture()
 try{
  for(const p of f.payload)await f.place({content:p.content,kind:p.kind,inputId:p.inputId,messageId:p.messageId,projectionId:p.projectionId})
  const events=(await f.session.readEvents()).filter((e:any)=>e.type===eventType)
  expect(events).toHaveLength(2)
  expect(events[0]).toMatchObject({time:expect.any(Number),seq:expect.any(Number),ignorable:true})
  await f.project()
  expect(f.pending()).toEqual([])
  expect(await f.records()).toEqual(f.payload)
 }finally{await f.close()}
})
it.each(['messageId','unparseable','two-exact'] as const)('refuses %s collisions but acknowledges a separate item in the same batch',async variant=>{
 const f=await fixture()
 try{
  const p=f.payload[0]!
  if(variant==='two-exact'){await f.place(p);await f.place(p)}
  else await f.place(variant==='messageId'?{...p,messageId:'other-key'}:{projectionId:p.projectionId})
  const before=await f.records()
  await expect(f.project()).rejects.toThrow('assistant_projection_conflict')
  expect(f.pending().map(x=>x.messageId)).toEqual([p.messageId])
  expect(await f.records()).toEqual([...before,f.payload[1]])
  await expect(f.project()).rejects.toThrow('assistant_projection_conflict')
  expect(await f.records()).toEqual([...before,f.payload[1]])
 }finally{await f.close()}
})
it.each(['solid','mixed'] as const)('drains later rows with tied timestamps across %s first page conflicts, even on reopen',async pattern=>{
 const f=await fixture()
 try{
  const origin=f.inbox
  const now=Date.now()+5000, fixed=new Ops.AssistantInbox(f.store,()=>now)
  for(let n=0;n<43;n++)fixed.admit({sessionId:sid,clientMessageId:'more-'+n,content:'追加'+n})
  const items=origin.outbox(sid,50)
  expect(items).toHaveLength(45)
  expect(new Set(items.slice(2).map(p=>p.createdAt)).size).toBe(1)
  const bad=items.filter((_,i)=>pattern==='solid'?i<20:i%3===0)
  for(const {projectionId,messageId,inputId,kind} of bad)await f.place({projectionId,messageId,inputId,kind,content:'错误'})
  const expected=items.filter(p=>!bad.includes(p)).map(p=>p.messageId)
  for(let n=0;n<2;n++){
   await expect(f.project()).rejects.toThrow('assistant_projection_conflict')
   expect(origin.outbox(sid,50).map(p=>p.messageId)).toEqual(bad.map(p=>p.messageId))
   expect((await f.records()).slice(bad.length).map((p:any)=>p.messageId)).toEqual(expected)
  }
  for(const table of ['action_owner_commands','benchmark_runs','ops_operations','work_mandates','task_runs','tasks'])
   expect(f.store.readTx(d=>d.prepare('SELECT count(*) AS n FROM '+table).get()!.n)).toBe(0)
 }finally{await f.close()}
})
it('does not acknowledge a native output that became ambiguous during flush',async()=>{
 const f=await fixture()
 try{
  const p=f.payload[0]!
  const {appendPluginRecord}=await load('@deepseek-ai/dsh-session-store')
  let duplicate=true
  f.ctx.on('session/flush',(session:any)=>{
   if(session===f.session&&duplicate){duplicate=false;appendPluginRecord(session,eventType,{...p,content:'另一个版本'})}
  })
  await expect(f.project()).rejects.toThrow('assistant_projection_conflict')
  expect(f.pending().map(x=>x.messageId)).toEqual([p.messageId])
  expect(await f.records()).toEqual([p,{...p,content:'另一个版本'},f.payload[1]])
 }finally{await f.close()}
})
it.each(['quarantine','rebind','lost_ack'] as const)('does not mark a missing or revoked ACK: %s',async mode=>{
 const f=await fixture()
 try{
  let once=true
  const stop=f.ctx.on('session/flush',(session:any)=>{
   if(session!==f.session||!once)return
   once=false
   if(mode==='lost_ack')throw Error('lost_ack')
   if(mode==='quarantine')f.store.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
   else new Ops.AssistantIdentity(f.store).rebind({sessionId:sid,targetSessionId:'elsewhere',expectedRevision:1,requestKey:'new-display',cutoff:2})
  })
  await expect(f.project()).rejects.toThrow()
  stop()
  expect(f.store.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_projection_deliveries WHERE projected_at IS NOT NULL').get()!.n)).toBe(0)
  expect(await f.records()).toEqual([f.payload[0]])
  if(mode==='lost_ack'){
   await f.project()
   expect(await f.records()).toEqual(f.payload)
   expect(f.pending()).toEqual([])
  }
 }finally{await f.close()}
})

it('a flush that races a newly admitted earlier timestamp finishes both passes without retrying a conflicting row',async()=>{
 const f=await fixture()
 try{
  const first=f.payload[0]!
  await f.place({...first,content:'冲突'})
  let newer:string|undefined
  f.ctx.on('session/flush',(session:any)=>{
   if(session!==f.session||newer)return
   newer=new Ops.AssistantInbox(f.store,()=>1000).admit({sessionId:sid,clientMessageId:'later',content:'时钟回退后新增'}).inputId
  })
  await expect(f.project()).rejects.toThrow('assistant_projection_conflict')
  expect(newer).toBeTruthy()
  expect((await f.records()).map((p:any)=>p.content)).toEqual(['冲突',f.payload[1]!.content,'时钟回退后新增'])
  expect(f.pending().map(x=>x.projectionId)).toEqual([first.projectionId])
 }finally{await f.close()}
})
it('split UI post-commit: conflicting row remains pending, no self-queued replay or automatic retry',async()=>{
 const f=await fixture(true)
 try{
  expect(f.store.controlPlane?.role).toBe('ui')
  const first=f.payload[0]!
  await f.place({...first,content:'冲突'})
  const admission=f.start()
  const reads=vi.spyOn(f.inbox,'outbox')
  const changes=()=>f.store.readTx(tx=>tx.prepare('SELECT total_changes() AS n').get()!.n)
  f.inbox.admit({sessionId:sid,clientMessageId:'post-commit',content:'触发投影'})
  await new Promise<void>(resolve=>setImmediate(resolve))
  await admission.whenIdle()
  expect((await f.records()).map((p:any)=>p.content)).toEqual(['冲突',f.payload[1]!.content,'触发投影'])
  expect(reads).toHaveBeenCalledTimes(1)
  const count=changes()
  for(let i=0;i<4;i++)await new Promise<void>(resolve=>setImmediate(resolve))
  expect(reads).toHaveBeenCalledTimes(1)
  expect(changes()).toBe(count)
  reads.mockRestore()
  expect(f.pending().map(p=>p.messageId)).toEqual([first.messageId])
 }finally{await f.close()}
})
it('the actual mark transaction rejects a stale generation even if the flush had a correct receipt',async()=>{
 const f=await fixture()
 try{
  const p=f.payload[0]!
  await f.place(p)
  f.store.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
  expect(()=>f.inbox.markProjected(p.projectionId,p.messageId,{sessionId:sid,generation:1})).toThrow('assistant_projection_conflict')
  expect(f.pending()).toHaveLength(2)
  expect(await f.records()).toEqual([p])
 }finally{await f.close()}
})
