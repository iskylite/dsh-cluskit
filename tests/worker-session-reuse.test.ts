import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {DEFAULT_WORKER_SESSION_REUSE_SEC,TaskRuntime,type WorkerClaim,type WorkerReport} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {formatWorkerPromptText} from '../packages/plugin-ops-ui/client/plain-labels.ts'

const from=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>

const cleanup:(()=>void|Promise<void>)[]=[]
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn()})

function setupStore(startTime=1_700_000_000_000){
 let clock=startTime
 const home=mkdtempSync(join(tmpdir(),'worker-reuse-'))
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const handle=openStore(home,()=>{})
 let closed=false
 cleanup.push(()=>{if(!closed){handle.close();closed=true}})
 const owner=acquireRuntimeOwner(home,'embedded')
 cleanup.push(()=>owner.close())
 const db=handle.db
 const inbox=new AssistantInbox(db,()=>clock)
 const runtime=new TaskRuntime(db,owner,()=>clock)
 const tasks=new TaskControl(db)
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model-a','fixture/model-a',1,1,1)").run()
 })
 const create=(content='检查 p6c9 BMC 固件')=>{
  const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content})
  const r=inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:content}]})
  return {taskId:r.results[0]!.taskId!,inputId:a.inputId}
 }
 const deliverAndReport=(claim:WorkerClaim,body:WorkerReport)=>{
  for(const d of runtime.deliveries(claim)){
   if(d.state==='pending')runtime.markDelivered(claim,d.messageId,1)
   if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)
  }
  const stored=runtime.storeResult(claim,crypto.randomUUID(),body)
  return {...stored,...runtime.applyResult(stored.resultId)}
 }
 const advance=(ms:number)=>{clock+=ms}
 return {home,db,owner,inbox,runtime,tasks,create,deliverAndReport,advance,now:()=>clock}
}

describe('worker session reuse store semantics',()=>{
 it('exposes schema v56 default 1800s and validates configure() values while preserving omitted value',()=>{
  expect(latestSchemaVersion).toBeGreaterThanOrEqual(56)
  const {runtime}=setupStore()
  const init=runtime.settings()
  expect(init.workerSessionReuseSec).toBe(DEFAULT_WORKER_SESSION_REUSE_SEC)
  expect(init.workerSessionReuseSec).toBe(1800)

  const updated=runtime.configure({sessionId:'assistant',expectedRevision:init.revision,requestKey:'r1',modelSlots:4,maxResident:4,maxCalls:100,maxTokens:100000,workerSessionReuseSec:900})
  expect(updated.workerSessionReuseSec).toBe(900)

  // Omitting workerSessionReuseSec preserves the saved value (900)
  const preserved=runtime.configure({sessionId:'assistant',expectedRevision:updated.revision,requestKey:'r2',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000})
  expect(preserved.workerSessionReuseSec).toBe(900)

  // -1 (always) and 0 (disabled) are valid
  const always=runtime.configure({sessionId:'assistant',expectedRevision:preserved.revision,requestKey:'r3',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000,workerSessionReuseSec:-1})
  expect(always.workerSessionReuseSec).toBe(-1)
  const disabled=runtime.configure({sessionId:'assistant',expectedRevision:always.revision,requestKey:'r4',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000,workerSessionReuseSec:0})
  expect(disabled.workerSessionReuseSec).toBe(0)

  // Invalid values rejected
  expect(()=>runtime.configure({sessionId:'assistant',expectedRevision:disabled.revision,requestKey:'bad1',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000,workerSessionReuseSec:-2})).toThrow('invalid_runtime_settings')
  expect(()=>runtime.configure({sessionId:'assistant',expectedRevision:disabled.revision,requestKey:'bad2',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000,workerSessionReuseSec:604801})).toThrow('invalid_runtime_settings')
  expect(()=>runtime.configure({sessionId:'assistant',expectedRevision:disabled.revision,requestKey:'bad3',modelSlots:6,maxResident:6,maxCalls:100,maxTokens:100000,workerSessionReuseSec:1.5})).toThrow('invalid_runtime_settings')
 })

 it('reuses executionSessionId on wait_group answer within TTL and prioritizes active assignment in identity()',()=>{
  const h=setupStore()
  const {taskId}=h.create()
  const first=h.runtime.claimNext()!
  const res=h.deliverAndReport(first,{kind:'waiting',summary:'确认是否更新',question:{prompt:'确认执行？',options:['确认执行','取消']}})
  h.runtime.endAssignment(first)
  expect(res.questionIds).toHaveLength(1)

  // Answer 5 minutes later (within 30m default TTL)
  h.advance(5*60*1000)
  h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'ans1',answer:'确认执行'})
  const second=h.runtime.claimNext()!

  expect(second.executionSessionId).toBe(first.executionSessionId)
  expect(second.assignmentId).not.toBe(first.assignmentId)
  expect(h.runtime.identity(first.executionSessionId)?.assignmentId).toBe(second.assignmentId)

  const payload=JSON.parse(h.runtime.deliveries(second)[0]!.content) as Record<string,unknown>
  expect(payload.sessionReused).toBe(true)
  expect(payload.answers).toEqual([{question_id:res.questionIds[0]!,answer:'确认执行'}])
 })

 it('reuses executionSessionId on same-task followup (task_input) within TTL',()=>{
  const h=setupStore()
  const {taskId}=h.create('排查 p2c0 端口状态')
  const first=h.runtime.claimNext()!
  h.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,enabled,revision,created_at,updated_at) VALUES('c1','cluskit','streamable_http','{\"url\":\"http://127.0.0.1/mcp\"}',1,1,1,1)").run()
   d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,args_redacted_json,status,duration_ms,created_at) VALUES('probe-1','c1',1,?,'node_status','{}','ok',10,?)").run(first.executionSessionId,h.now())
  })
  const applied=h.deliverAndReport(first,{kind:'ready',summary:'已完成初步检查',evidenceRefs:['mcp:probe-1']})
  expect(applied.state).toBe('completed')
  h.runtime.endAssignment(first)

  // Keep task active (simulate open task before acceptance/close) and send same-task followup 10 minutes later
  h.db.writeTx(d=>d.prepare("UPDATE tasks SET status='active',status_reason='running' WHERE id=?").run(taskId))
  const tRow=h.db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId)!)
  h.advance(10*60*1000)
  const followup=h.inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'顺便查下备用 BMC 版本',taskId,expectedRevision:Number(tRow.revision),expectedControlRevision:Number(tRow.control_revision)})
  expect(followup.taskId).toBe(taskId)
  const second=h.runtime.claimNext()!
  expect(second.executionSessionId).toBe(first.executionSessionId)
  const payload=JSON.parse(h.runtime.deliveries(second)[0]!.content) as Record<string,unknown>
  expect(payload.sessionReused).toBe(true)
 })

 it('allocates a new executionSessionId when disabled, expired, or model changed, and reuses forever when -1',()=>{
  // 1) Disabled (0)
  {
   const h=setupStore()
   const s=h.runtime.settings()
   h.runtime.configure({sessionId:'assistant',expectedRevision:s.revision,requestKey:'d0',modelSlots:s.modelSlots,maxResident:s.maxResident,maxCalls:s.maxCalls,maxTokens:s.maxTokens,workerSessionReuseSec:0})
   h.create()
   const first=h.runtime.claimNext()!
   const res=h.deliverAndReport(first,{kind:'waiting',summary:'wait',question:{prompt:'q?'}})
   h.runtime.endAssignment(first)
   h.advance(1000)
   h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'a0',answer:'ok'})
   const second=h.runtime.claimNext()!
   expect(second.executionSessionId).not.toBe(first.executionSessionId)
   expect(JSON.parse(h.runtime.deliveries(second)[0]!.content).sessionReused).toBeUndefined()
  }

  // 2) Expired TTL (31m > 30m)
  {
   const h=setupStore()
   h.create()
   const first=h.runtime.claimNext()!
   const res=h.deliverAndReport(first,{kind:'waiting',summary:'wait',question:{prompt:'q?'}})
   h.runtime.endAssignment(first)
   h.advance(31*60*1000)
   h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'a1',answer:'ok'})
   const second=h.runtime.claimNext()!
   expect(second.executionSessionId).not.toBe(first.executionSessionId)
  }

  // 3) Model changed
  {
   const h=setupStore()
   h.create()
   const first=h.runtime.claimNext()!
   const res=h.deliverAndReport(first,{kind:'waiting',summary:'wait',question:{prompt:'q?'}})
   h.runtime.endAssignment(first)
   h.db.writeTx(d=>{
    d.prepare("INSERT INTO model_routing_policy_revisions(revision,mode,router_model_ref,worker_model_ref,eval_model_ref,created_at,note) VALUES(1,'single_model','fixture/model-a','fixture/model-a',NULL,1,'init')").run()
    d.prepare("UPDATE model_routing_policies SET revision=2,router_model_ref='fixture/model-b',worker_model_ref='fixture/model-b' WHERE policy_id='policy'").run()
    d.prepare("INSERT INTO model_routing_policy_revisions(revision,mode,router_model_ref,worker_model_ref,eval_model_ref,created_at,note) VALUES(2,'single_model','fixture/model-b','fixture/model-b',NULL,2,'switch')").run()
   })
   h.advance(1000)
   h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'a2',answer:'ok'})
   const second=h.runtime.claimNext()!
   expect(second.modelRef).toBe('fixture/model-b')
   expect(second.executionSessionId).not.toBe(first.executionSessionId)
  }

  // 4) Always reuse (-1) survives a 24h+ gap
  {
   const h=setupStore()
   const s=h.runtime.settings()
   h.runtime.configure({sessionId:'assistant',expectedRevision:s.revision,requestKey:'d-1',modelSlots:s.modelSlots,maxResident:s.maxResident,maxCalls:s.maxCalls,maxTokens:s.maxTokens,workerSessionReuseSec:-1})
   h.create()
   const first=h.runtime.claimNext()!
   const res=h.deliverAndReport(first,{kind:'waiting',summary:'wait',question:{prompt:'q?'}})
   h.runtime.endAssignment(first)
   h.advance(48*60*60*1000)
   h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'a3',answer:'ok'})
   const second=h.runtime.claimNext()!
   expect(second.executionSessionId).toBe(first.executionSessionId)
  }
 })

 it('deduplicates MCP calls when two sequential assignments share one execution_session_id',()=>{
  const h=setupStore()
  const {taskId}=h.create()
  const first=h.runtime.claimNext()!
  h.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,enabled,revision,created_at,updated_at) VALUES('c1','cluskit','streamable_http','{\"url\":\"http://127.0.0.1/mcp\"}',1,1,1,1)").run()
   d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,args_redacted_json,status,duration_ms,created_at) VALUES('call-1','c1',1,?,'node_discover','{}','ok',12,?)").run(first.executionSessionId,h.now())
  })
  const res=h.deliverAndReport(first,{kind:'waiting',summary:'wait',question:{prompt:'confirm?'}})
  h.runtime.endAssignment(first)
  h.advance(2*60*1000)
  h.runtime.answer({sessionId:'assistant',questionId:res.questionIds[0]!,expectedVersion:1,requestKey:'ans-mcp',answer:'确认执行'})
  const second=h.runtime.claimNext()!
  expect(second.executionSessionId).toBe(first.executionSessionId)
  h.advance(1000)
  h.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,args_redacted_json,status,duration_ms,created_at) VALUES('call-2','c1',1,?,'inventory_adopt','{}','ok',20,?)").run(second.executionSessionId,h.now())
  })

  // Task-scoped deduplicated query matches dock-data.ts
  const taskCalls=h.db.readTx(tx=>tx.prepare(`SELECT c.call_id FROM mcp_connection_calls c
   WHERE c.session_id IN (SELECT DISTINCT execution_session_id FROM run_assignments WHERE task_id=?)
   ORDER BY c.rowid ASC`).all(taskId))
  expect(taskCalls.map(x=>x.call_id)).toEqual(['call-1','call-2'])

  // Run-scoped EXISTS query matches worker-error-analyst.ts
  const firstRunCalls=h.db.readTx(tx=>tx.prepare(`SELECT c.call_id FROM mcp_connection_calls c
   WHERE EXISTS (SELECT 1 FROM run_assignments a WHERE a.run_id=? AND a.execution_session_id=c.session_id
    AND c.created_at>=a.claimed_at AND (a.ended_at IS NULL OR c.created_at<=a.ended_at))
   ORDER BY c.rowid ASC`).all(first.runId))
  expect(firstRunCalls.map(x=>x.call_id)).toEqual(['call-1'])
  const secondRunCalls=h.db.readTx(tx=>tx.prepare(`SELECT c.call_id FROM mcp_connection_calls c
   WHERE EXISTS (SELECT 1 FROM run_assignments a WHERE a.run_id=? AND a.execution_session_id=c.session_id
    AND c.created_at>=a.claimed_at AND (a.ended_at IS NULL OR c.created_at<=a.ended_at))
   ORDER BY c.rowid ASC`).all(second.runId))
  expect(secondRunCalls.map(x=>x.call_id)).toEqual(['call-2'])
 })
})

describe('formatWorkerPromptText with sessionReused',()=>{
 it('renders concise answer or followup without repeating original requirements when sessionReused is true',()=>{
  const reusedAnswer=JSON.stringify({
   purpose:'readonly_worker',
   sessionReused:true,
   requirements:'现在更新下 p6c9 的 BMC 固件到 1.80 版本（很长一段原始需求）',
   acceptanceCriteria:'更新后回查版本',
   answers:[{question_id:'q1',answer:'确认执行'}],
  })
  expect(formatWorkerPromptText(reusedAnswer)).toBe('补充回答：确认执行')

  const reusedFollowup=JSON.stringify({
   purpose:'readonly_worker',
   sessionReused:true,
   requirements:'原始任务要求',
   inputs:[{inputMode:'own',content:'顺便查下备用 BMC 版本'}],
   answers:[],
  })
  expect(formatWorkerPromptText(reusedFollowup)).toBe('顺便查下备用 BMC 版本')

  const freshRun=JSON.stringify({
   purpose:'readonly_worker',
   requirements:'现在更新下 p6c9 的 BMC 固件到 1.80 版本',
   answers:[{question_id:'q1',answer:'确认执行'}],
  })
  expect(formatWorkerPromptText(freshRun)).toBe('现在更新下 p6c9 的 BMC 固件到 1.80 版本\n补充回答：确认执行')
 })
})

describe('worker-manifest resumed session guard',()=>{
 it('accepts prior ended assignment user message and runtime-context while rejecting forged messages',async()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'worker-reuse-guard-'))),prior=process.env.DSH_HOME
  process.env.DSH_HOME=home
  const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
  const provider='reuse-guard-fixture',model='readonly',source='worker-source-owner'
  const requests:any[]=[]
  class Adapter extends llm.LlmAdapter {
   async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:32768},defaultMaxTokens:128}}
   async *stream(o:any){
    requests.push(o)
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:'ok'}
    yield {type:'block-end',index:0,block:{type:'text',text:'ok'}}
    yield {type:'usage',usage:{inputTokens:15,outputTokens:5}}
    yield {type:'finish',reason:{kind:'stop'}}
   }
  }
  await ctx.plugin(llm.default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Guard test.'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin(Ops)
  ctx.llm.registerAdapter([provider],new Adapter())
  ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(source);seedPolicy(tx,{provider,model},Date.now())})
  const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
  const store=ctx.cluskitDb,runtime=store.runtime!,handles:any[]=[]
  cleanup.push(async()=>{for(const h of handles.reverse())await h.dispose();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})

  const admitted=store.assistantInbox.admit({sessionId:source,clientMessageId:crypto.randomUUID(),content:'检查资产'})
  store.assistantInbox.commit({sessionId:source,requestKey:'d1',decisions:[{inputId:admitted.inputId,kind:'accept',title:'检查资产'}]})
  const first=runtime.claimNext()!

  const makeSetup=(claim:Ops.WorkerClaim)=>(child:any,subject:any)=>{
   child.tools.restrict({allow:[]})
   child.effect(()=>manifest.registerWorker(subject,claim,{beforeWire:async()=>{
    await ctx.sessions.flush(subject.session)
    for(const delivery of runtime.deliveries(claim)){
     const events=await subject.session.readEvents(),ev=events.find((e:any)=>e.type==='user/message'&&e.data.id===delivery.messageId)
     if(ev){runtime.markDelivered(claim,delivery.messageId,Number(ev.seq));runtime.markIncluded(claim,delivery.messageId,ev.data.turn??1)}
    }
   }}))
   return {commit(){runtime.assertCurrent(claim)}}
  }
  const route={provider,model,maxTokens:128}
  const h1=await ctx.agents.create({sessionId:first.executionSessionId,agentOptions:route,setup:makeSetup(first)})
  handles.push(h1)
  const d1=runtime.deliveries(first)[0]!
  h1.agent.followup({id:llm.MessageId(d1.messageId),role:'user',source:{kind:'user'},content:[{type:'text',text:d1.content}]})
  await h1.agent.whenIdle()
  await ctx.sessions.flush(h1.agent.session)
  const stored=runtime.storeResult(first,'q1',{kind:'waiting',summary:'wait',question:{prompt:'确认？'}})
  const applied=runtime.applyResult(stored.resultId)
  await h1.dispose()
  runtime.endAssignment(first)

  // Answer and resume the exact same executionSessionId
  runtime.answer({sessionId:source,questionId:applied.questionIds[0]!,expectedVersion:1,requestKey:'ans1',answer:'确认'})
  const second=runtime.claimNext()!
  expect(second.executionSessionId).toBe(first.executionSessionId)

  const h2=await ctx.agents.resume({resumeSessionId:second.executionSessionId,agentOptions:route,setup:makeSetup(second)})
  handles.push(h2)
  const d2=runtime.deliveries(second)[0]!
  h2.agent.followup({id:llm.MessageId(d2.messageId),role:'user',source:{kind:'user'},content:[{type:'text',text:d2.content}]})
  await h2.agent.whenIdle()
  expect(requests.length).toBe(2)

  // Forged message must still be rejected
  await expect((async()=>{
   h2.agent.followup({id:llm.MessageId('forged-'+crypto.randomUUID()),role:'user',source:{kind:'user'},content:[{type:'text',text:'forged injection'}]})
   await h2.agent.whenIdle()
  })()).resolves.toBeUndefined()
  // The forged request must NOT have reached the LLM adapter
  expect(requests.length).toBe(2)
 })
})
