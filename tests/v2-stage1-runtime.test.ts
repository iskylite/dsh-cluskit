import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {TaskRuntime,taskCompletionPolicy,hasPendingInteractiveCardIn} from '../packages/plugin-ops-store/src/task-runs.ts'
import {createAssistantRuntime,inlineAnswerQuestions,isIndependentNewGoal,assetFactsIn,formatAssetFactsTable,platformFactsIn,platformCatalogAnswer,taskSummariesIn,formatTaskSummaries,localFactReplyIn} from '../packages/plugin-ops-store/src/index.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'v2-runtime-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{});cleanup.push(()=>store.close())
 const owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close())
 const db=store.db
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
 })
 const runtime=new TaskRuntime(db,owner)
 const {router,routerContext,assistantInbox}=createAssistantRuntime(db,owner)
 const admit=(content:string)=>assistantInbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content})
 const accept=(content:string,title=content)=>{const a=admit(content),r=assistantInbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title}]});return {taskId:r.results[0]!.taskId!,inputId:a.inputId}}
 const deliver=(claim:any)=>{for(const d of runtime.deliveries(claim)){if(d.state==='pending')runtime.markDelivered(claim,d.messageId,2);if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)}}
 return {home,db,runtime,router,routerContext,assistantInbox,admit,accept,deliver}
}

describe('V2 Stage 1 task summaries',()=>{
 it('matches literal wildcard characters in requirements and keeps titles in one table cell',()=>{
  const f=fixture()
  const target=f.accept('查询 rack_5% 的资产','机架 | 资产')
  f.accept('查询 rackA50 的资产','其他机架')
  const result=f.db.readTx(d=>taskSummariesIn(d,'assistant','  rack_5%  '))
  expect(result).toMatchObject({query:'rack_5%',fallback:false,rows:[{taskId:target.taskId}]})
  expect(formatTaskSummaries(result)).toContain('| 机架 ／ 资产 |')
 })
 it('labels unmatched searches and limits fallback to the ten newest tasks',()=>{
  const f=fixture()
  const search=()=>f.db.readTx(d=>taskSummariesIn(d,'assistant','不存在的机架'))
  expect(formatTaskSummaries(search())).toBe('当前还没有助手任务记录。')
  const ids=Array.from({length:11},(_,i)=>f.accept('查询机架 '+i+' 的资产').taskId)
  const result=search()
  expect(result.fallback).toBe(true)
  expect(result.rows.map(row=>row.taskId)).toEqual(ids.slice(1).reverse())
  expect(formatTaskSummaries(result)).toContain('没有找到与「不存在的机架」直接匹配的任务')
 })
})

describe('V2 Stage 1 auto completion policy',()=>{
 it('always returns auto_readonly without task-level manual acceptance',()=>{
  expect(taskCompletionPolicy({title:'查询 p1c9 资产信息',requirements:'只读查询 p1c9 的资产信息'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({business:{domain:'platform',intent:'investigate',workMode:'investigation'},title:'调查已接入的 MCP 能力',requirements:'看下目前接入的 MCP'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({title:'更新配置',requirements:'更新 p1c9 的配置'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({title:'一次性资产发现 POD1',requirements:'发现 POD1 节点'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({title:'交付报告',requirements:'交付本次压测报告'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({title:'未知',requirements:'处理一下'})).toBe('auto_readonly')
  expect(taskCompletionPolicy({title:'查询资产',requirements:'查询 p1c9 并修改配置'})).toBe('auto_readonly')
 })
 it('auto-completes a valid ready report without acceptance rows or work mandates',()=>{
  const f=fixture(),{taskId}=f.accept('只读查询 p1c9 的资产信息','查询 p1c9 资产信息')
  expect(f.db.readTx(d=>d.prepare('SELECT completion_policy FROM tasks WHERE id=?').get(taskId))).toEqual({completion_policy:'auto_readonly'})
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM work_mandates WHERE task_id=?').get(taskId)!.n)).toBe(0)
  const claim=f.runtime.claimNext()!;f.deliver(claim)
  const stored=f.runtime.storeResult(claim,randomUUID(),{kind:'ready',summary:'p1c9 只读资产信息如下'})
  expect(f.runtime.applyResult(stored.resultId).state).toBe('completed')
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason,completed_by FROM tasks WHERE id=?').get(taskId))).toEqual({status:'completed',status_reason:'accepted',completed_by:'policy:auto_complete'})
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_acceptances WHERE task_id=?').get(taskId)!.n)).toBe(0)
  expect(f.runtime.snapshot('assistant',taskId).task.status).toBe('completed')
  const summaries=f.db.readTx(d=>taskSummariesIn(d,'assistant','p1c9'))
  expect(summaries.rows[0]).toMatchObject({taskId,status:'completed',completedBy:'policy:auto_complete'})
  expect(formatTaskSummaries(summaries)).toContain('自动完成')
 })
 it('completes write tasks and partial failure directly without blocking on manual acceptance',()=>{
  const f=fixture(),manual=f.accept('更新 p1c9 的配置','更新配置')
  expect(f.db.readTx(d=>d.prepare('SELECT completion_policy FROM tasks WHERE id=?').get(manual.taskId))).toEqual({completion_policy:'auto_readonly'})
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM work_mandates WHERE task_id=?').get(manual.taskId)!.n)).toBe(0)
  const claim=f.runtime.claimNext()!,ready=(claim:any)=>{f.deliver(claim);return f.runtime.storeResult(claim,randomUUID(),{kind:'ready',summary:'变更已完成'})}
  const stored=ready(claim);f.runtime.applyResult(stored.resultId)
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(manual.taskId))).toEqual({status:'completed',status_reason:'accepted'})
  const f2=fixture(),readonly=f2.accept('只读查询 p1c9 的资产信息','查询 p1c9 资产信息')
  const c2=f2.runtime.claimNext()!;f2.deliver(c2)
  const partial=f2.runtime.storeResult(c2,randomUUID(),{kind:'ready',summary:'部分失败',partialFailure:true})
  f2.runtime.applyResult(partial.resultId)
  expect(f2.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(readonly.taskId))).toEqual({status:'completed',status_reason:'accepted'})
 })
 it('blocks auto-complete while an operation is unsettled and satisfies ordinary dependencies on auto-complete',()=>{
  const f=fixture(),{taskId}=f.accept('执行受控操作','受控操作')
  const claim=f.runtime.claimNext()!;f.deliver(claim)
  f.db.writeTx(d=>d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,last_poll_at,created_at,updated_at) VALUES('op-open','benchmark_run',?,1,'fixture','req-open','digest','job-open','dispatched',1,1,1)").run(taskId))
  const stored=f.runtime.storeResult(claim,randomUUID(),{kind:'ready',summary:'操作仍在执行中'})
  f.runtime.applyResult(stored.resultId)
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(taskId))).toEqual({status:'waiting_user',status_reason:'reconciliation_required'})
  const f2=fixture(),parent=f2.accept('前置任务','前置'),child=f2.accept('依赖任务','依赖')
  f2.runtime.addDependency({sessionId:'assistant',taskId:child.taskId,dependsOnTaskId:parent.taskId,requiredContractRevision:1,expectedRevision:1,expectedControlRevision:1,requestKey:'dep-auto'})
  const pClaim=f2.runtime.claimNext()!;expect(pClaim?.taskId).toBe(parent.taskId);f2.deliver(pClaim)
  const pReady=f2.runtime.storeResult(pClaim,randomUUID(),{kind:'ready',summary:'前置已完成'})
  expect(f2.runtime.applyResult(pReady.resultId).state).toBe('completed');f2.runtime.endAssignment(pClaim)
  expect(f2.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_acceptances WHERE task_id=?').get(parent.taskId)!.n)).toBe(0)
  const cClaim=f2.runtime.claimNext()!;expect(cClaim?.taskId).toBe(child.taskId)
  f2.runtime.endAssignment(cClaim)
 })
 it('suppresses duplicate reply projection when a ready report has a pending interactive card, but keeps failures and card-free reports',()=>{
  const replyCount=(f:ReturnType<typeof fixture>,taskId:string)=>f.db.readTx(d=>
   d.prepare("SELECT count(*) n FROM assistant_projection_outbox WHERE kind='reply' AND input_id IN (SELECT input_id FROM assistant_input_ownership WHERE task_id=?)").get(taskId)!.n)

  // 1. Discovery task with pending candidates suppresses duplicate reply bubble
  const fDisc=fixture()
  const discInput=fDisc.admit('发现 p2c0 并纳管')
  const discTask=fDisc.assistantInbox.commit({sessionId:'assistant',requestKey:'disc-single-primary',decisions:[{inputId:discInput.inputId,kind:'accept',title:'发现 p2c0',quote:'发现 p2c0 并纳管',business:{domain:'discovery',intent:'prepare',workMode:'draft'}}]}).results[0]!.taskId!
  const discClaim=fDisc.runtime.claimNext()!;fDisc.deliver(discClaim)
  fDisc.db.writeTx(d=>{
   const now=Date.now()
   const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
   d.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,enabled,revision,handshake_state,created_at,updated_at) VALUES('conn-1','mock','stdio','{}',1,1,'healthy',1,1)").run()
   d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at) VALUES(?,'一次性发现','inband_ssh','conn-1','{}','','UTC','skip',0,?)").run('once:'+discTask,now)
   d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json,settled_at) VALUES('lease-disc',?,?,?,0,?,'conn-1',1,1,'{}',?)").run('once:'+discTask,'once:'+discTask,gen,now+60_000,now)
   d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('cand-1','lease-disc','serial','sn-1','ready','{}',?)").run(now)
  })
  const discStored=fDisc.runtime.storeResult(discClaim,randomUUID(),{kind:'ready',summary:'已完成扫描'})
  expect(fDisc.db.readTx(d=>hasPendingInteractiveCardIn(d,discTask,Date.now()))).toBe(true)
  expect(fDisc.runtime.applyResult(discStored.resultId).projectionSuppressed).toBe(true)
  expect(fDisc.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(discTask))).toEqual({status:'waiting_user',status_reason:'discovery_result'})
  expect(replyCount(fDisc,discTask)).toBe(0)
  expect(fDisc.db.readTx(d=>d.prepare('SELECT count(*) n FROM run_results WHERE result_id=? AND applied_at IS NOT NULL').get(discStored.resultId)!.n)).toBe(1)

  // 2. Pending task proposal suppresses ready reply bubble, while failed report still projects
  const fProp=fixture(),propTask=fProp.accept('跨领域检查','提案测试')
  const propClaim=fProp.runtime.claimNext()!;fProp.deliver(propClaim)
  fProp.db.writeTx(d=>d.prepare('INSERT INTO assistant_settings(key,value) VALUES(?,?)').run(
   'worker_task_proposals:'+propTask.taskId,
   JSON.stringify([{proposalId:'prop-1',title:'追加压测任务',state:'proposed'}]),
  ))
  const propStored=fProp.runtime.storeResult(propClaim,randomUUID(),{kind:'ready',summary:'已生成跨领域提案'})
  fProp.runtime.applyResult(propStored.resultId)
  expect(replyCount(fProp,propTask.taskId)).toBe(0)

  const fFail=fixture(),failTask=fFail.accept('失败任务','失败测试')
  const failClaim=fFail.runtime.claimNext()!;fFail.deliver(failClaim)
  fFail.db.writeTx(d=>d.prepare('INSERT INTO assistant_settings(key,value) VALUES(?,?)').run(
   'worker_task_proposals:'+failTask.taskId,
   JSON.stringify([{proposalId:'prop-2',title:'追加任务',state:'proposed'}]),
  ))
  const failStored=fFail.runtime.storeResult(failClaim,randomUUID(),{kind:'failed',summary:'连接远端失败'})
  fFail.runtime.applyResult(failStored.resultId)
  expect(replyCount(fFail,failTask.taskId)).toBe(1)

  // 3. Pending unexpired action review suppresses ready reply bubble
  const fRev=fixture(),revTask=fRev.accept('动作预演','审批测试')
  const revClaim=fRev.runtime.claimNext()!;fRev.deliver(revClaim)
  fRev.db.writeTx(d=>{
   const now=Date.now()
   const task=d.prepare('SELECT * FROM tasks WHERE id=?').get(revTask.taskId)!
   const assistant=d.prepare('SELECT assistant_id FROM logical_assistants LIMIT 1').get()!
   d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('grp-rev',?,1,'all','action_verify','blocked','blocked')").run(revClaim.runId)
   d.prepare('INSERT INTO action_bindings VALUES(?,?,?,?,?,?,?)').run('bind-1',1,'{}','bind-sha','assistant',now,now)
   d.prepare('INSERT INTO action_reviews(review_id,task_id,created_at) VALUES(?,?,?)').run('rev-1',revTask.taskId,now)
   d.prepare('INSERT INTO action_plans(plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at) VALUES(?,?,?,?,?,?,?)').run('plan-1',revTask.taskId,1,assistant.assistant_id!,0,'grp-rev',now)
   d.prepare('INSERT INTO action_plan_versions VALUES(?,?,?,?,?,?,?)').run('plan-1',1,'{}','plan-hash','assistant',now,now)
   d.prepare('INSERT INTO work_mandates VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'mandate-1',revTask.taskId,assistant.assistant_id!,1,'c-hash',1,revTask.inputId,'动作预演',0,4,'{}','m-hash',task.control_revision!,1,1,now,null,
   )
   d.prepare('INSERT INTO action_proposals VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'prop-1',revTask.taskId,revClaim.assignmentId,'{}','mandate-1',1,task.control_revision!,1,'prop-key','p-hash','{}','bind-1',1,'bind-sha','{}','t-hash','rev-1',now,null,
   )
   d.prepare('INSERT INTO action_step_executions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
    'step-1','plan-1',1,'host-step','occ-1','occ-key','s-hash','prop-1','{}',now,
   )
   d.prepare('INSERT INTO action_previews(preview_digest,review_id,proposal_id,plan_id,plan_version,step_execution_id,body_json,binding_revision,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('a'.repeat(64),'rev-1','prop-1','plan-1',1,'step-1','{}',1,now+60_000,now)
  })
  const revStored=fRev.runtime.storeResult(revClaim,randomUUID(),{kind:'ready',summary:'已准备动作预演'})
  fRev.runtime.applyResult(revStored.resultId)
  expect(replyCount(fRev,revTask.taskId)).toBe(0)

  // 4. Card-free ready report still projects normally
  const fPlain=fixture(),plainTask=fPlain.accept('纯查询 p2c0 状态','纯查询')
  const plainClaim=fPlain.runtime.claimNext()!;fPlain.deliver(plainClaim)
  const plainStored=fPlain.runtime.storeResult(plainClaim,randomUUID(),{kind:'ready',summary:'p2c0 状态正常'})
  expect(fPlain.db.readTx(d=>hasPendingInteractiveCardIn(d,plainTask.taskId,Date.now()))).toBe(false)
  expect(fPlain.runtime.applyResult(plainStored.resultId).projectionSuppressed).toBe(false)
  expect(replyCount(fPlain,plainTask.taskId)).toBe(1)
 })
})

describe('V2 Stage 1 router resilience and inline answers',()=>{
 it('refreshes one stale readonly query snapshot at commit without weakening scope checks',()=>{
  const f=fixture(),task=f.accept('原始任务名称','交付任务')
  const input=f.admit('查一下这个任务'),epoch=f.router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1})
  const batch=f.router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'查一下这个任务'}]}})
  const scope={sessionId:'assistant',epochId:epoch.epochId,batchId:batch.batchId}
  const snapshot=f.routerContext.search(scope,{requestKey:'lookup',query:task.taskId})
  f.db.writeTx(d=>d.prepare('UPDATE tasks SET title=? WHERE id=?').run('更新后的任务名',task.taskId))
  expect(()=>f.routerContext.validate(scope,snapshot.snapshotId)).toThrow('router_reference_drift')
  const decision={inputId:input.inputId,kind:'query' as const,quote:'查一下这个任务',querySnapshotId:snapshot.snapshotId}
  expect(f.router.storeProposal(batch,JSON.stringify({decisions:[decision]}))).toMatchObject({stale:false})
  const result=f.assistantInbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions:[decision]})
  expect(result.results[0]).toMatchObject({kind:'query'})
  const reply=f.db.readTx(d=>d.prepare("SELECT content FROM assistant_projection_outbox WHERE session_id='assistant' AND kind='reply' ORDER BY rowid DESC LIMIT 1").get())!
  expect(String(reply.content)).toContain('更新后的任务名')
  expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM router_query_snapshots WHERE batch_id=? AND request_key LIKE 'refresh:%'").get(batch.batchId)!.n)).toBe(1)
 })
 it('ignores a harmless extra chat title while keeping unknown semantic fields rejected',()=>{
  const f=fixture(),input=f.admit('你好')
  const result=f.assistantInbox.commit({sessionId:'assistant',requestKey:'chat-title',decisions:[{inputId:input.inputId,kind:'chat',quote:'你好',title:'无害多余标题'}]})
  expect(result.results[0]).toMatchObject({kind:'chat'})
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_chat_jobs').get()!.n)).toBe(1)
  const other=f.admit('明确委托')
  expect(()=>f.assistantInbox.commit({sessionId:'assistant',requestKey:'bad-extra',decisions:[{inputId:other.inputId,kind:'accept',title:'任务',ownerAcceptance:true} as any]})).toThrow('invalid_assistant_decision')
 })
 it('routes a clear unique answer inline and never hijacks an unrelated new goal',()=>{
  const question={taskId:'task-1',questionId:'q-1'}
  expect(isIndependentNewGoal('帮我查 p1c9 为什么掉线')).toBe(true)
  expect(isIndependentNewGoal('继续执行')).toBe(false)
  expect(inlineAnswerQuestions('继续执行',[question])).toEqual([question])
  expect(inlineAnswerQuestions('帮我查 p1c9 为什么掉线',[question])).toEqual([question])
  expect(inlineAnswerQuestions('继续执行',[question,{taskId:'task-2',questionId:'q-2'}])).toEqual([])
  expect(inlineAnswerQuestions('继续执行',[question,{taskId:'task-2',questionId:'q-2'}],'task-1')).toEqual([question])
  const f=fixture(),task=f.accept('交付任务','交付任务'),claim=f.runtime.claimNext()!
  f.deliver(claim)
  const waiting=f.runtime.storeResult(claim,randomUUID(),{kind:'waiting',summary:'请确认继续这个任务',question:{prompt:'请确认继续这个任务',options:['继续执行','暂停']}})
  f.runtime.applyResult(waiting.resultId);f.runtime.endAssignment(claim)
  const questionRow=f.runtime.questions('assistant',task.taskId)[0]!
  const input=f.admit('继续执行'),epoch=f.router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1})
  const bindingRevision=Number(f.db.readTx(d=>d.prepare("SELECT revision FROM assistant_display_bindings WHERE display_session_id='assistant'").get())!.revision)
  const batch=f.router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{bindingRevision,pendingQuestions:[{questionId:questionRow.questionId,taskId:task.taskId,expectedVersion:questionRow.version,expectedRevision:1,expectedControlRevision:1}]}})
  const decision={inputId:input.inputId,kind:'answer' as const,quote:'继续执行',taskId:task.taskId,questionId:questionRow.questionId,expectedVersion:questionRow.version,expectedRevision:1,expectedControlRevision:1}
  f.router.storeProposal(batch,JSON.stringify({decisions:[decision]}))
  expect(f.assistantInbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions:[decision]}).results[0]).toMatchObject({kind:'answer'})
  expect(f.runtime.questions('assistant',task.taskId)).toMatchObject([{state:'answered',answer:'继续执行'}])
  expect(f.runtime.snapshot('assistant',task.taskId).runs).toHaveLength(2)
 })
})

describe('V2 Stage 1 local readonly facts',()=>{
 it('answers UModel asset fields, MCP catalog and task summaries from local SQLite only',()=>{
  const f=fixture()
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,created_at,updated_at) VALUES('node:p1c9','node','p1c9','in_service','degraded','discovered',1,1)").run()
   d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('obs-in','node:p1c9','inband_ssh',100,100,?)").run(JSON.stringify({address:'192.0.2.9',hostname:'p1c9',serial:'SN-1',uuid:'11111111-2222-3333-4444-555555555555',macs:['aa:bb:cc:dd:ee:ff'],details:{cpu:'Xeon 8558',memoryKiB:1048576}}))
   d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('obs-out','node:p1c9','outband_redfish',90,90,?)").run(JSON.stringify({address:'10.0.0.9'}))
   d.prepare("INSERT INTO config_baseline_specs(spec_id,version,name,status,definition_json,created_at,updated_at) VALUES('base',1,'基线','published','{}',1,1)").run()
   d.prepare("INSERT INTO debug_bundle_templates(template_id,version,name,status,config_baseline_spec_id,config_baseline_version,created_at,updated_at) VALUES('tpl',1,'标准模板','published','base',1,1,1)").run()
   d.prepare("INSERT INTO asset_debug_bindings(object_ref,template_id,template_version,bound_at,updated_at) VALUES('node:p1c9','tpl',1,1,1)").run()
   d.prepare("INSERT INTO mcp_connections(id,name,display_name,transport,config_json,handshake_state,enabled,last_handshake_at,created_at,updated_at) VALUES('conn','alpha','集群 A','stdio','{}','healthy',1,?,1,1)").run(Date.now())
   d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,read_only_hint,domain_tag,domain_source) VALUES('conn','bench_info','查询基准测试信息','{}','dg',1,'read_only',1,'dg',1,'benchmark','builtin')").run()
  })
  const facts=f.db.readTx(d=>assetFactsIn(d,'assistant','p1c9'))
  expect(facts).toMatchObject({matched:true,ambiguous:false,expanded:false})
  expect(facts.rows[0]).toMatchObject({name:'p1c9',lifecycle:'in_service',health:'degraded',inbandIp:'192.0.2.9',outbandIp:'10.0.0.9',cpu:'Xeon 8558',memoryKiB:1048576,serial:'SN-1',uuid:'11111111-2222-3333-4444-555555555555',macs:['aa:bb:cc:dd:ee:ff'],template:'标准模板 v1'})
  const table=formatAssetFactsTable(facts)
  for(const label of ['名称','生命周期','健康','带内IP','带外IP','CPU','内存','SN','UUID','MAC','绑定模板','来源','最近采集时间'])expect(table).toContain(label)
  expect(table).toContain('1.0 GiB')
  const platform=f.db.readTx(d=>platformFactsIn(d,'assistant'))
  expect(platform.connections[0]).toMatchObject({name:'集群 A',health:'healthy',adapterProfile:'generic',clusterScope:'default'})
  expect(platform.connections[0]!.tools[0]).toMatchObject({name:'bench_info',domain:'benchmark',domainSource:'builtin',readonly:true,authorized:true})
  expect(platformCatalogAnswer(platform)).toContain('bench_info')
  const local=f.db.readTx(d=>localFactReplyIn(d,'assistant','目前 p1c9 有哪些信息？'))!
  expect(local.kind).toBe('asset')
  expect(local.reply).toContain('192.0.2.9')
  expect(local.reply).toContain('绑定模板')
  expect(f.db.readTx(d=>localFactReplyIn(d,'assistant','接入了哪些 MCP？'))!.reply).toContain('集群 A')
  const online=f.db.readTx(d=>localFactReplyIn(d,'assistant','p1c9 现在在线吗？'))!
  expect(online.kind).toBe('asset')
  expect(online.reply.split('\n')).toHaveLength(1)
  expect(online.reply).toContain('无法确认现在是否在线')
  expect(online.reply).not.toContain('| 字段 |')
 })
})
