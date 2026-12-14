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
async function host(router=false,existing?:string){
 const home=existing??realpathSync(mkdtempSync(join(tmpdir(),'cluskit-assistant-host-'))),prior=process.env.DSH_HOME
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
 new Ops.AssistantIdentity(ctx.cluskitDb).bind('assistant')
 const handle=existing?null:await ctx.agents.create({sessionId:'assistant'})
 return {ctx,llm,send,guest,session:handle?.agent.session,home,async close(keep=false){
  await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  if(!keep)rmSync(home,{recursive:true,force:true})
 }}
}

import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {releaseReviewed} from './fixtures/recovery-owner.ts'
const stop=(taskId:string)=>({sessionId:'assistant',taskId,intent:'stop',expectedRevision:1,expectedBindingRevision:1,expectedGeneration:1,expectedControlRevision:1,reason:'只终止本地推进'})
const state=(db:Ops.OpsStore,taskId:string)=>db.readTx(d=>d.prepare(`SELECT t.id,t.control_revision,t.control_intent,t.status,(SELECT count(*) FROM control_records WHERE task_id=t.id) records,
(SELECT recovery_generation FROM runtime_state) generation,(SELECT revision FROM assistant_display_bindings) binding FROM tasks t WHERE t.id=?`).get(taskId))
it('real Typert: an old display cannot stop a task after the owner switches displays between read and write',async()=>{
 const h=await host(),db:Ops.OpsStore=h.ctx.cluskitDb
 const peer=new OpsDatabase(join(h.home,'cluskit','ops.db'),false)
 try{
  const id=db.tasks.createTask('assistant','待审'),q=stop(id)
  await expect(h.send('control',q,h.guest)).rejects.toThrow('access denied')
  await expect(h.send('control',{...q,expectedControlRevision:2})).rejects.toThrow('stale_control_revision')
  const before=state(db,id),original=Ops.TaskControl.prototype.control
  let moved=false
  const hook=vi.spyOn(Ops.TaskControl.prototype,'control').mockImplementationOnce(function(this:Ops.TaskControl,...args){
   const result=new Ops.AssistantIdentity(peer).rebind({sessionId:'assistant',targetSessionId:'display-b',expectedRevision:1,requestKey:'move',cutoff:0})
   moved=result.revision===2
   return original.apply(this,args)
  })
  const outcome=await h.send('control',q).then(()=> 'applied',(e:Error)=>e.message).finally(()=>hook.mockRestore())
  const after=state(db,id)
  expect(moved).toBe(true)
  await expect(h.send('control',q)).rejects.toThrow('assistant_scope_denied')
  console.log({before,after,outcome})
  expect(outcome).toBe('assistant_scope_denied')
  expect(after).toEqual({...before,binding:2})
  await expect(h.send('control',{...q,sessionId:'display-b'})).rejects.toThrow('assistant_binding_conflict')
  await expect(h.send('control',{...q,sessionId:'display-b',expectedBindingRevision:2})).resolves.toMatchObject({controlIntent:'stop',controlRevision:2})
 }finally{peer.close();await h.close()}
})
it('real Typert: delayed original stop request after actual offline generation cutover must not change task',async()=>{
 const h=await host(),db:Ops.OpsStore=h.ctx.cluskitDb
 const id=db.tasks.createTask('assistant','旧代'),q=stop(id),before=state(db,id)
 await h.close(true)
 const root=mkdtempSync(join(tmpdir(),'stop-archive-')),arc=join(root,'archive')
 backup(h.home,arc)
 const restored=restore(h.home,arc)
 expect(restored).toMatchObject({generation:2,quarantined:true})
 const handle=Ops.openStore(h.home,()=>{})
 try{
  expect(releaseReviewed(handle.db,h.home,restored.generation,'仅隔离测试库，不存在外部作业')).toMatchObject({generation:2})
 }finally{handle.close()}
 const fresh=await host(false,h.home)
 try{
  const current=state(fresh.ctx.cluskitDb,id)
  expect(current).toEqual({...before,generation:2,status:'interrupted'})
  const outcome=await fresh.send('control',q).then(()=> 'applied',(e:Error)=>e.message)
  const after=state(fresh.ctx.cluskitDb,id)
  console.log({before,current,after,outcome})
  expect(outcome).toBe('stale_recovery_generation')
  expect(after).toEqual(current)
  const legal={...q,expectedGeneration:2}
  await expect(fresh.send('control',legal)).resolves.toMatchObject({controlIntent:'stop',controlRevision:2})
  await expect(fresh.send('control',legal)).rejects.toThrow('stale_control_revision')
  expect(state(fresh.ctx.cluskitDb,id)).toMatchObject({status:'cancelled',records:1,control_revision:2})
 }finally{await fresh.close();rmSync(root,{recursive:true,force:true})}
})
for(const bound of [false,true])it('real Typert natural message and isolated Router stop proposal: '+(bound?'only the explicitly referenced task stops':'plain text alone cannot stop a task'),async()=>{
 const h=await host(true),db:Ops.OpsStore=h.ctx.cluskitDb
 try{
  const id=db.tasks.createTask('assistant','只停止 A'),other=db.tasks.createTask('assistant','保留 B')
  const message={sessionId:'assistant',clientMessageId:'stop-local',...bound?{referenceTaskId:id}:{},content:'停止任务 A 的后续推进，不取消远端作业。'}
  let calls=0
  class Local extends h.llm.LlmAdapter{
   async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
   async *stream(o:any){
    calls++
    const input=currentBatch(o).inputs[0]
    expect(input.content).toBe(message.content)
    yield* proposalChunks([{inputId:input.inputId,intents:[{kind:'control',taskId:id,controlIntent:'stop',quote:input.content,expectedRevision:1,expectedControlRevision:1}]}])
   }
  }
  h.ctx.llm.registerAdapter(['test-router'],new Local())
  db.writeTx(tx=>seedPolicy(tx,{provider:'test-router',model:'flash'},Date.now()))
  await h.send('admitAssistant',message)
  await h.ctx.cluskitUi.admission.whenIdle()
  await h.send('admitAssistant',message)
  await h.ctx.cluskitUi.admission.whenIdle()
  expect(calls).toBe(1)
  expect(state(db,id)).toMatchObject(bound?{control_intent:'stop',control_revision:2,status:'cancelled',records:1}:
   {control_intent:'run',control_revision:1,status:'active',records:0})
  expect(state(db,other)).toMatchObject({control_intent:'run',control_revision:1,status:'active',records:0})
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM action_cancel_commands').get()!.n)).toBe(0)
  if(bound)expect(db.readTx(tx=>tx.prepare('SELECT reason FROM control_records WHERE task_id=?').get(id)!.reason)).toBe(message.content)
  else expect(db.readTx(tx=>tx.prepare("SELECT json_extract(results_json,'$[0].kind') kind FROM assistant_decisions").all())).toEqual([{kind:'clarify'}])
 }finally{await h.close()}
})
it('rejects old/missing fences, rolls back on failure and cancels only the bound local turn after commit',async()=>{
 const h=await host(),db:Ops.OpsStore=h.ctx.cluskitDb
 try{
  const id=db.tasks.createTask('assistant','限定控制'),q=stop(id)
  const afterCommit:unknown[]=[]
  db.tasks.bindTurn(id,1,1)
  expect(db.tasks.admit('assistant',1,()=>{afterCommit.push(state(db,id))})).toEqual([])
  const before=state(db,id)
  for(const key of ['expectedBindingRevision','expectedRevision','expectedControlRevision','expectedGeneration']){
   const old:Record<string,unknown>={...q};delete old[key]
   await expect(h.send('control',old)).rejects.toThrow('invalid_ops_ui_request')
   await expect(h.send('control',{...q,[key]:0})).rejects.toThrow('invalid_ops_ui_request')
  }
  await expect(h.send('control',{...q,expectedRevision:2})).rejects.toThrow('stale_task_revision')
  await expect(h.send('control',{...q,expectedGeneration:2})).rejects.toThrow('stale_recovery_generation')
  await expect(h.send('control',{...q,sessionId:'unowned'})).rejects.toThrow('assistant_scope_denied')
  await expect(h.send('control',{...q,intent:'pause'})).rejects.toThrow('invalid_ops_ui_request')
  await expect(h.send('control',q,h.guest)).rejects.toThrow('access denied')
  db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=1"))
  await expect(h.send('control',q)).rejects.toThrow('recovery_quarantine')
  db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=0;CREATE TEMP TRIGGER deny_control AFTER INSERT ON control_records BEGIN SELECT RAISE(ABORT,'injected_failure'); END"))
  await expect(h.send('control',q)).rejects.toThrow('injected_failure')
  expect(afterCommit).toEqual([])
  expect(state(db,id)).toEqual(before)
  db.writeTx(d=>d.exec('DROP TRIGGER deny_control'))
  await expect(h.send('control',q)).resolves.toMatchObject({status:'cancelled',controlIntent:'stop',controlRevision:2})
  expect(afterCommit).toEqual([{...before,control_intent:'stop',status:'cancelled',control_revision:2,records:1}])
  await expect(h.send('control',q)).rejects.toThrow('stale_control_revision')
  await expect(h.send('control',{...q,expectedControlRevision:2})).rejects.toThrow('terminal_task')
  expect(afterCommit).toHaveLength(1)
  const other=db.tasks.createTask('assistant','保留旧协议')
  const control={sessionId:'assistant',taskId:other,reason:'兼容'}
  await expect(h.send('control',{...control,intent:'pause',expectedControlRevision:1})).resolves.toMatchObject({controlRevision:2,controlIntent:'pause'})
  await expect(h.send('control',{...control,intent:'run',expectedControlRevision:2})).resolves.toMatchObject({controlRevision:3,controlIntent:'run'})
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM action_cancel_commands').get()!.n)).toBe(0)
 }finally{await h.close()}
})
