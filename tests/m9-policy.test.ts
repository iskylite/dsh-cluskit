import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {apply as installOpsUi} from '../packages/plugin-ops-ui/src/index.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {beginPolicyTurn,policyState,seedPolicy,stagePolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
const req=createRequire(import.meta.url)
const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,via=base)=>import(pathToFileURL(via.resolve(name)).href) as Promise<any>

it('durably stages without revising the active M8 policy; owner change applies exactly at next boundary, CAS and quarantine fail closed',()=>{
 const path=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-policy-'))),file=join(path,'ops.db')
 const init=new Ops.OpsDatabase(file,true)
 init.writeTx(d=>{
  d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run('assistant')
  seedPolicy(d,{provider:'official',model:'group/default'},1)
  d.prepare("UPDATE model_routing_policies SET router_model_ref='official/router',worker_model_ref='official/group/worker',eval_model_ref='eval/distinct' WHERE is_active_assistant=1").run()
 })
 expect(init.writeTx(d=>stagePolicy(d,'assistant','single_model',1,2))).toMatchObject({
  active:{mode:'staged_routing',router:'official/router'},effectiveNext:{mode:'single_model'},revision:2})
 expect(()=>init.writeTx(d=>stagePolicy(d,'assistant','staged_routing',1,3))).toThrow('model_policy_revision_conflict')
 expect(()=>init.writeTx(d=>stagePolicy(d,'ordinary','staged_routing',2,3))).toThrow('assistant_scope_denied')
 expect(()=>init.writeTx(d=>stagePolicy(d,'assistant','deterministic_only' as never,2,3))).toThrow('invalid_assistant_policy')
 expect(init.readTx(d=>d.prepare('SELECT revision FROM model_routing_policies WHERE is_active_assistant=1').get()?.revision)).toBe(1)
 init.close()
 const db=new Ops.OpsDatabase(file,false,true)
 try{
  expect(db.writeTx(d=>beginPolicyTurn(d,'assistant',1,undefined,4))).toMatchObject({revision:2,route:{provider:'official',model:'group/worker'}})
  expect(db.readTx(policyState).effectiveNext.eval).toBe('eval/distinct')
  db.writeTx(d=>{stagePolicy(d,'assistant','staged_routing',2,5);d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run()})
  expect(()=>db.writeTx(d=>beginPolicyTurn(d,'assistant',2,undefined,6))).toThrow('recovery_quarantine')
  expect(db.readTx(policyState)).toMatchObject({active:{mode:'single_model'},effectiveNext:{mode:'staged_routing'},revision:3})
 }finally{db.close();rmSync(path,{recursive:true,force:true})}
})

it('projects actual task → remote job without leaking task or policy to an ordinary session; followups stay queued when paused',()=>{
 const path=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-service-'))),db=new Ops.OpsDatabase(join(path,'ops.db'),true)
 try{
  new Ops.AssistantIdentity(db).bind('assistant')
  const tasks=new Ops.TaskControl(db),privateTask=tasks.createTask('assistant','POD 测试','benchmark'),other=tasks.createTask('ordinary','不应泄漏')
  db.writeTx(d=>{
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
    VALUES('operation','benchmark_run',?,1,'provider','key','digest','cb_job_04912','dispatched',1,1)`).run(privateTask)
  })
  const svc=new OpsUiService({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks,releaseQuarantine:()=>{throw Error('no release for test')}})
  expect(svc.state('ordinary')).not.toHaveProperty('items')
  expect(svc.state('ordinary')).not.toHaveProperty('policy')
  expect(svc.state('assistant').items).toMatchObject([{id:privateTask,children:[{id:'operation',kind:'operation',remoteJobId:'cb_job_04912',status:'remote_running'}]}])
  expect(()=>svc.control({sessionId:'assistant',taskId:other,intent:'pause',expectedControlRevision:1,reason:'test'})).toThrow('assistant_task_scope_denied')
  svc.control({sessionId:'assistant',taskId:privateTask,intent:'pause',expectedControlRevision:1,reason:'test'})
  const q={sessionId:'assistant',taskId:privateTask,requestKey:'one',expectedControlRevision:2,expectedRevision:1,content:'请复查',materialIds:[]}
  expect(svc.submitFollowup(q)).toMatchObject({state:'queued',id:expect.any(String)})
  expect(svc.submitFollowup(q)).toEqual(svc.submitFollowup(q))
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM task_turns').get()?.n)).toBe(0)
 }finally{db.close();rmSync(path,{recursive:true,force:true})}
})

it('keeps an in-flight bound Worker AgentLoop model streaming; applies zero-model on next bound turn but leaves ordinary native turns alone',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-native-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh)
 const ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 const provider='offline-m9-test',route='router',worker='worker'
 const received:Array<{model:string;aborted:boolean}>=[]
 const latch=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r});return {promise,resolve}}
 const enter=latch(),release=latch()
 class Adapter extends llm.LlmAdapter {
  async resolveModel(p:string,model:string){return {provider:p,id:model,name:model,context:{contextWindow:8192},defaultMaxTokens:128}}
  async *stream(o:{model:string;signal?:AbortSignal}){
   const rec={model:o.model,aborted:false};received.push(rec)
   if(received.length===1){enter.resolve();await release.promise;rec.aborted=o.signal?.aborted===true}
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text:'真实锁定宿主离线测试'}
   yield {type:'block-end',index:0,block:{type:'text',text:'真实锁定宿主离线测试'}}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 try{
  await ctx.plugin(llm.default)
  for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'M9 fixture'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin(Ops)
  ctx.llm.registerAdapter([provider],new Adapter())
  for(const x of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
  await installOpsUi(ctx)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)))
  const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
  const service=ctx.cluskitUi.service
  ctx.cluskitDb.writeTx((tx:any)=>{
   tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run('assistant')
   seedPolicy(tx,{provider,model:route},1)
   tx.prepare('UPDATE model_routing_policies SET worker_model_ref=? WHERE is_active_assistant=1').run(provider+'/'+worker)
  })
  const assistant=(await ctx.agents.create({sessionId:'assistant',agentOptions:{provider,model:'wrong',maxTokens:128}})).agent
  const task=ctx.cluskitDb.tasks.createTask('assistant','已授权的旧Worker任务')
  ctx.cluskitDb.tasks.bindTurn(task,1,1)
  const message=(s:string)=>llm.createUserMessage({content:[{type:'text',text:s}],source:{kind:'user'}})
  assistant.followup(message('first'))
  const entered=await Promise.race([enter.promise.then(()=>true),assistant.whenIdle().then(()=>false)])
  if(!entered)throw Error(JSON.stringify((await assistant.session.readEvents()).filter((x:any)=>['turn/start','turn/end','model/selection'].includes(x.type))))
  await expect(send('state',{sessionId:'assistant'},guest)).rejects.toThrow()
  await expect(send('stagePolicy',{sessionId:'assistant',mode:'single_model',expectedRevision:1},guest)).rejects.toThrow()
  await expect(send('stagePolicy',{sessionId:'ordinary',mode:'single_model',expectedRevision:1})).rejects.toThrow()
  await expect(send('stagePolicy',{sessionId:'assistant',mode:'single_model',expectedRevision:1,isOwner:true})).rejects.toThrow()
  await expect(send('stagePolicy',{sessionId:'assistant',mode:'deterministic_only',expectedRevision:1})).rejects.toThrow()
  expect(await send('state',{sessionId:'ordinary'})).not.toHaveProperty('policy')
  expect(await send('stagePolicy',{sessionId:'assistant',mode:'single_model',expectedRevision:1})).toMatchObject({active:{mode:'staged_routing'},effectiveNext:{mode:'single_model'}})
  ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare("UPDATE model_routing_policies SET worker_model_ref=NULL WHERE policy_id='cluskit-assistant-pending'").run()})
  release.resolve()
  await assistant.whenIdle()
  expect(received).toEqual([{model:worker,aborted:false}])
  ctx.cluskitDb.tasks.bindTurn(task,2,1)
  assistant.followup(message('second'))
  await assistant.whenIdle()
  expect(received).toHaveLength(1)
  expect(service.state('assistant').policy?.active.mode).toBe('single_model')
  const ordinary=(await ctx.agents.create({sessionId:'ordinary',agentOptions:{provider,model:'native',maxTokens:128}})).agent
  ordinary.followup(message('ordinary'))
  await ordinary.whenIdle()
  expect(received.at(-1)).toEqual({model:'native',aborted:false})
  ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare('UPDATE runtime_state SET recovery_quarantine=1').run()})
  const before=assistant.session.seq
  expect(await send('openAssistant',{})).toEqual({sessionId:'assistant'})
  expect(assistant.session.seq).toBe(before)
  expect(service.state('assistant').recovery.quarantined).toBe(true)
  expect(()=>service.stage('assistant','staged_routing',2)).toThrow('recovery_quarantine')

 }finally{
  release.resolve()
  await ctx.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})

it('counts signed acceptances independently of bounded recent history and locates only authentic same-task turns',()=>{
 const path=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-counts-'))),db=new Ops.OpsDatabase(join(path,'ops.db'),true)
 try{
  new Ops.AssistantIdentity(db).bind('assistant')
  const tasks=new Ops.TaskControl(db)
  const running=tasks.createTask('assistant','实际定位'),foreign=tasks.createTask('ordinary','普通会话定位'),
   oldAccepted=tasks.createTask('assistant','已验收但不在列表窗口'),newAccepted=tasks.createTask('assistant','最近已验收'),
   onlyCompleted=tasks.createTask('assistant','完成但未验收'),rejected=tasks.createTask('assistant','验收后来被拒绝')
  tasks.bindTurn(running,4,1);tasks.bindTurn(running,7,1);tasks.bindTurn(foreign,99,1)
  const filler=Array.from({length:22},(_,i)=>tasks.createTask('assistant','旧的完成事项 '+i))
  db.writeTx(d=>{
   const done=d.prepare("UPDATE tasks SET status='completed',status_reason='benchmark_result',updated_at=? WHERE id=?")
   const record=d.prepare("INSERT INTO task_acceptances VALUES(?,?,1,?,?,'',?)")
   for(const [index,task] of [oldAccepted,...filler,onlyCompleted,newAccepted,rejected].entries())done.run(index+1,task)
   for(const task of [oldAccepted,newAccepted,rejected])record.run(task,task,'a'.repeat(64),'accepted',1)
   record.run('latest-rejection',rejected,null,'rejected',2)
   d.prepare("UPDATE tasks SET anchor_turn_id='99' WHERE id=?").run(running)
  })
  const svc=new OpsUiService({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks,releaseQuarantine:()=>{throw Error('not needed')}})
  const got=svc.state('assistant')
  expect(got.counts).toEqual({accepted:2,running:1,pending:0})
  expect(got.items).toHaveLength(21)
  expect(got.items?.[0]).toMatchObject({id:running,anchorTurnId:'4'})
  expect(got.items?.find(t=>t.id===onlyCompleted)).toMatchObject({status:'completed',accepted:false})
  expect(got.items?.find(t=>t.id===rejected)?.accepted).toBe(false)
  expect(got.items?.find(t=>t.id===newAccepted)?.accepted).toBe(true)
  expect(got.items?.some(t=>t.id===oldAccepted)).toBe(false)
  expect(svc.state('ordinary')).not.toHaveProperty('counts')
  db.writeTx(d=>{d.prepare("UPDATE tasks SET anchor_turn_id='7' WHERE id=?").run(running)})
  expect(svc.state('assistant').items?.[0]?.anchorTurnId).toBe('7')
 }finally{db.close();rmSync(path,{recursive:true,force:true})}
})

it.each([false,true])('opens the exact durable assistant without claiming its writer or changing its registered group title (quarantined=%s)', async(quarantined)=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-writer-held-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh),writer=new Context(),reader=new Context()
 const jsonl=await load('@deepseek-ai/dsh-session-persistence-jsonl')
 const sessionId='session-cluskit-real-writer-test',cwd=join(home,'actual-workspace'),root=join(home,'sessions')
 let held:any
 try{
  mkdirSync(cwd)
  await writer.plugin(jsonl,{root,compression:'none'})
  const {buildSessionHeader}=await load('@deepseek-ai/dsh-session')
  held=await writer.sessionPersistence.create(buildSessionHeader(sessionId,{cwd}))
  await held.append([{type:'turn/start',seq:0,time:Date.now(),data:{turn:1}}])
  await reader.plugin(jsonl,{root,compression:'none'})
  await reader.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-storage')).default)
  await reader.plugin(await load('@deepseek-ai/dsh-storage-json'),{root:join(home,'storages')})
  await reader.plugin(await load('@deepseek-ai/dsh-storage-domain'),{backend:'json'})
  await reader.plugin((await load('@deepseek-ai/dsh-workspace')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:join(home,'fixture-search.db')})
  await reader.plugin(Ops)
  reader.cluskitDb.writeTx((tx:any)=>tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sessionId))
  // The host may discover cwd via the persisted header before create() runs.
  const workspace=await reader.workspaceRegistry.create(cwd)
  await workspace.attachSession(sessionId)
  await workspace.setTitle('个人运维助手')
  expect(workspace.title).toBe('个人运维助手')
  const setTitle=vi.spyOn(workspace,'setTitle')
  if(quarantined)reader.cluskitDb.writeTx((tx:any)=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1').run())
  const host=installOpsUiHost(reader)
  await expect(reader.sessionPersistence.open(sessionId,'write')).rejects.toMatchObject({name:'SessionAlreadyOwnedError'})
  expect(await host.openAssistant()).toEqual({sessionId,workspaceId:workspace.id})
  expect(setTitle).not.toHaveBeenCalled()
  expect(workspace.title).toBe('个人运维助手')
  expect(reader.sessions.get(sessionId)).toBeUndefined() // navigation did not resume the Agent
  expect((await held.read()).events.map((e:any)=>e.type)).toEqual(['turn/start']) // no recovery writes
  await expect(reader.sessionPersistence.open(sessionId,'write')).rejects.toMatchObject({name:'SessionAlreadyOwnedError'})
 }finally{
  await held?.close();await reader.fiber.dispose();await writer.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})

it('does not attach an ungrouped assistant to an existing workspace sharing its cwd',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-m9-retitle-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh),writer=new Context(),reader=new Context()
 const jsonl=await load('@deepseek-ai/dsh-session-persistence-jsonl')
 const sessionId='session-cluskit-real-retitle-test',root=join(home,'sessions'),
  cwd=join(home,'cluskit','workspaces','assistant')
 let held:any
 try{
  await writer.plugin(jsonl,{root,compression:'none'})
  const {buildSessionHeader}=await load('@deepseek-ai/dsh-session')
  held=await writer.sessionPersistence.create(buildSessionHeader(sessionId,{cwd}))
  await held.append([{type:'turn/start',seq:0,time:Date.now(),data:{turn:1}}])
  await reader.plugin(jsonl,{root,compression:'none'})
  await reader.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-storage')).default)
  await reader.plugin(await load('@deepseek-ai/dsh-storage-json'),{root:join(home,'storages')})
  await reader.plugin(await load('@deepseek-ai/dsh-storage-domain'),{backend:'json'})
  await reader.plugin((await load('@deepseek-ai/dsh-workspace')).default)
  await reader.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:join(home,'fixture-search.db')})
  await reader.plugin(Ops)
  reader.cluskitDb.writeTx((tx:any)=>tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sessionId))
  // 助手目录必须排在 Ops 之后创建：~/.dsh-cluskit/cluskit 里出现没有 ops.db 的子目录会被判为损坏实例。
  // 目录与插件私有目录同规则：0700。
  mkdirSync(cwd,{recursive:true,mode:0o700})
  // 旧版本遗留：助手目录上已有工作区，标题仍是「运维工作区」。
  const stale=await reader.workspaceRegistry.create(cwd,'运维工作区')
  const host=installOpsUiHost(reader)
  expect(await host.openAssistant()).toEqual({sessionId})
  expect(await host.openAssistant()).toEqual({sessionId})
  expect(stale.sessionIds).toEqual([])
  expect(reader.workspaceRegistry.list().map((w:any)=>[w.path,w.title])).toEqual([[cwd,'运维工作区']])
 }finally{
  await held?.close();await reader.fiber.dispose();await writer.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})
