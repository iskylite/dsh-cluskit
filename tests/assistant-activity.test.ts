import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,it,expect} from 'vitest'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantSchedules} from '../packages/plugin-ops-store/src/assistant-schedules.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {hash} from '../packages/plugin-ops-mcp/src/security.ts'
import {assistantActivity} from '../packages/plugin-ops-ui/src/assistant-activity.ts'

const clean:(()=>void)[]=[]
afterEach(()=>{for(const cleanup of clean.splice(0).reverse())cleanup()})
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-activity-'))
 clean.push(()=>rmSync(home,{recursive:true,force:true}))
 mkdirSync(join(home,'cluskit'))
 const db=new OpsDatabase(join(home,'cluskit','ops.db'),true)
 clean.push(()=>db.close())
 let t=1000
 const clock=()=>t,inbox=new AssistantInbox(db,clock),identity=new AssistantIdentity(db,clock)
 identity.bind('A')
 const owner=acquireRuntimeOwner(home,'daemon')
 clean.push(()=>owner.close())
 const runtime=new TaskRuntime(db,owner,clock),schedules=new AssistantSchedules(db,owner,clock)
 const ask=(content:string)=>inbox.admit({sessionId:'A',clientMessageId:content,content})
 const page=(q:object={})=>assistantActivity(db,{sessionId:'A',...q})
 const task=()=>{
  const input=ask('设备检查')
  const taskId=inbox.commit({sessionId:'A',requestKey:'accept',decisions:[{inputId:input.inputId,kind:'accept',title:'只读检查'}]}).results[0]!.taskId!
  db.writeTx(d=>issueReadPlanWorkMandateIn(d,taskId,input.inputId))
  return {taskId,input}
 }
 return {db,identity,inbox,runtime,schedules,router:new RouterState(db,owner,clock),page,ask,task,at:(n:number)=>{t=n}}
}
it('filters before paging; same-ms rows remain stable across a late arrival and a display replacement',()=>{
 const {ask,at,page,identity}=fixture()
 for(let i=0;i<76;i++)ask('普通消息'+i)
 const first=page()
 expect(first.items).toHaveLength(50)
 expect(first.total).toBe(76)
 expect(first.items.every(x=>!x.taskId&&x.module==='user')).toBe(true)
 const second=page({before:first.before})
 expect(second.items).toHaveLength(26)
 expect(new Set([...first.items,...second.items].map(x=>x.id)).size).toBe(76)
 const early=second.items[0]!
 expect(page({filter:{search:early.summary,from:1000,to:1000,unlinked:true}}).items).toContainEqual(early)
 expect(page({filter:{from:1001}}).items).toEqual([])
 at(999);ask('迟到的消息')
 expect(page({before:first.before}).items).toEqual(second.items)
 const delta=page({after:first.after})
 expect(delta.newCount).toBe(1)
 expect(delta.items.map(x=>x.summary)).toEqual(['迟到的消息'])
 expect(page({after:delta.after}).items).toHaveLength(0)
 expect(()=>page({before:first.after})).toThrow()
 expect(()=>page({after:first.after,filter:{module:'mcp'}})).toThrow()
 expect(()=>page({filter:{search:'x'.repeat(129)}})).toThrow()
 expect(()=>page({assistantId:'other'})).toThrow()
 identity.rebind({sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'next',cutoff:0})
 expect(()=>page()).toThrow()
 expect(()=>page({sessionId:'B',after:first.after})).toThrow()
 expect(page({sessionId:'B'}).total).toBe(77)
})
it('excludes private text before search or selection and never reads a raw model reply',()=>{
 const {page,ask}=fixture()
 ask('系统提示: 不应出现的内容')
 ask('普通问候')
 const result=page()
 expect(JSON.stringify(result)).not.toContain('不应出现')
 expect(page({filter:{search:'不应出现'}}).total).toBe(0)
 expect(page({selectedId:result.items[0]!.id,filter:{module:'worker'}}).selected).toBeUndefined()
 expect(page({selectedId:result.items[0]!.id}).selected).toEqual(result.items[0])
})
it('requires unique admission, trigger and active display interval for the MCP receipt',()=>{
 const {db,identity,task,page,at}=fixture()
 at(1200)
 const {input,taskId}=task()
 const k='assistant-bench-info:'+hash({sessionId:'A',inputId:input.triggerId})
 db.writeTx(d=>{
  d.exec("INSERT INTO mcp_connections(id,name,transport,config_json,created_at,updated_at) VALUES('local','test','stdio','{}',1,1)")
  const stmt=d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,native_call_id,outcome_unknown,preview_text,truncated) VALUES(?,'local','bench_info',?,'{}','ok',1,?,?,0,'SECRET_PREVIEW',1)")
  for(const [key,sid,time,native] of [['old','B',1100,'old'],['prebind','A',900,k],['premature','A',1150,k],['valid','A',1300,k],['late','A',1400,k],['wrong','B',1500,k],['wrong-trigger','A',1300,'other']] as const)
   stmt.run(key,sid,time,native)
 })

 at(1400)
 identity.rebind({sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'next',cutoff:0})
 const result=page({sessionId:'B',filter:{module:'mcp'}})
 expect(result.items.map(e=>[e.at,e.taskId,e.status])).toEqual([[1300,taskId,'partial']])
 expect(JSON.stringify(result)).not.toContain('SECRET_PREVIEW')
})
it('does not upgrade accepted, unknown or unrelated job receipts to verified',()=>{
 const {db,page,task}=fixture(),{taskId}=task()
 db.writeTx(d=>{
  d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at) VALUES('op','benchmark_run',?,1,'provider','which','digest','job','unknown',1200,1250)").run(taskId)
  const row=d.prepare("INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_verified,outcome,received_at) VALUES(?,'op','provider',?,1,?,0,?,?)")
  row.run('accepted','which','job','accepted',1200)
  row.run('bad-key','other','job','accepted',1220)
  row.run('bad-job','which','other','accepted',1230)
  row.run('unverified','which','job','completed',1240)
 })
 const rows=page({filter:{taskId}}).items.filter(r=>r.receiptId)
 expect(rows.map(e=>[e.receiptId,e.status,e.source])).toEqual([['accepted','accepted','unknown'],['unverified','unknown','unknown']])
})
it('tracks two schedule contexts of a user-triggered followup once without changing the trigger',()=>{
 const {db,page,ask,task,runtime,schedules,inbox,at}=fixture()
 db.writeTx(d=>d.exec("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p','p','single_model','test/m','test/m',1,1,1)"))
 const {taskId}=task()
 const mandate=db.readTx(d=>d.prepare('SELECT mandate_id,body_hash FROM work_mandates WHERE task_id=?').get(taskId)!)
 const context={taskId,expectedTaskRevision:1,expectedControlRevision:1,mandateId:String(mandate.mandate_id),mandateHash:String(mandate.body_hash)}
 const scheduleId='report'
 schedules.publish({sessionId:'A',scheduleId,requestKey:'publish',expectedRevision:0,expectedGeneration:1,expectedBindingRevision:1,
  firstUtc:2000,intervalMs:60000,misfire:'catch_up_once',enabled:true,context})
 const initial=runtime.claimNext()!
 for(const msg of runtime.deliveries(initial)){runtime.markDelivered(initial,msg.messageId,2);runtime.markIncluded(initial,msg.messageId,1)}
 for(const time of [2000,62000]){at(time);expect(schedules.tick().context).toBe(1)}
 const supplement=ask('按当前观测整理报告')
 inbox.commit({sessionId:'A',requestKey:'supplement',decisions:[{inputId:supplement.inputId,kind:'attach',taskId,expectedRevision:1,expectedControlRevision:1}]})
 const ready=runtime.storeResult(initial,'ready',{kind:'ready',summary:'首次报告'})
 runtime.applyResult(ready.resultId);runtime.endAssignment(initial)
 const claim=runtime.claimNext()!
 expect(claim.frozenInputs.filter(i=>i.inputMode==='context')).toHaveLength(2)
 const plan=page({filter:{scheduleId}})
 expect(plan.options.batches).toHaveLength(2)
 expect(plan.items.filter(r=>r.module==='worker')).toHaveLength(1)
 for(const batch of plan.options.batches){
  const byBatch=page({filter:{scheduleId,batchId:batch.id}})
  expect(byBatch.items.filter(r=>r.module==='timer')).toHaveLength(1)
  const worker=byBatch.items.find(r=>r.module==='worker')!
  expect(worker.source).toBe('user')
  expect(worker.summary).toContain('上下文')
  expect(worker.batchId).toBeUndefined()
 }
})

it('drains out-of-order additions larger than a page once, including a selected row off screen',()=>{
 const {page,ask,at}=fixture()
 ask('原始消息')
 const first=page(),selectedId=first.items[0]!.id
 for(let i=0;i<114;i++){at(2000-(i%7));ask('后续消息'+i)}
 const a=page({after:first.after,selectedId}),b=page({after:a.after,selectedId}),c=page({after:b.after,selectedId})
 expect([a,b,c].map(p=>[p.items.length,p.total,p.newCount,p.hasMoreNew])).toEqual([[50,115,114,true],[50,115,64,true],[14,115,14,false]])
 const records=[...a.items,...b.items,...c.items]
 expect(new Set(records.map(e=>e.id)).size).toBe(114)
 expect(records.map(e=>e.at)).toEqual(records.map(e=>e.at).sort((x,y)=>x-y))
 expect(c.selected).toEqual(first.items[0]);expect(page({after:c.after}).items).toEqual([])
})
it('searches normalized and generated display text without exposing private words or clipped suffixes',()=>{
 const {page,ask}=fixture()
 ask('ＡＢＣ   屏幕');ask('系统提示: 不显示');ask('甲'.repeat(241)+'绝不显示')
 const count=(search:string)=>page({filter:{search}}).total
 expect(count('abc 屏幕')).toBe(1)
 expect(count('不显示')).toBe(0)
 expect(count('…')).toBe(1)
 expect(count('内容已隐藏')).toBe(1)
 expect(count('用户消息')).toBe(3)
})
// Opt in to the larger deterministic corpus without a real model or device.
it('seeks older pages and a selective historic match in a retained paired corpus',()=>{
 const {db,page,ask}=fixture(),n=process.env.TEST_ACTIVITY_N==='100000'?100000:process.env.TEST_ACTIVITY_N==='10000'?10000:1000
 ask('历史首条独有')
 db.writeTx(d=>{
 const {source_id,thread_id}=d.prepare('select source_id,thread_id from assistant_triggers limit 1').get()!
 const trg=d.prepare("INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,?,?)")
 const input=d.prepare("INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,state,admission_state,created_at,updated_at) VALUES(?,?,?,'A','handled','readonly',?,?)")
 const stmt=d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at,projected_at) VALUES(?,'A',?,?,?,?,?,?)")
 for(let i=0;i<n/2;i++){
  const text='按计划核对机房资产和定时任务，查询温度异常情况，只有现场原始回执才计入通过统计，按下面的编号跟踪：'+i,at=2000+10*i
  trg.run('trg'+i,source_id!,'owner'+i,'digest',JSON.stringify({content:text}),thread_id!,i+2,at)
  input.run('i'+i,'adm'+i,'trg'+i,at,at)
  stmt.run('p'+i,'i'+i,'m'+i,'input',text,at,at)
  stmt.run('r'+i,'i'+i,'a'+i,'reply','已收到查询请求。'+text,at+1,at+1)
 }
 })

 const fresh=page(),older=page({before:fresh.before}),all=[...older.items,...fresh.items]
 expect(fresh.total).toBe(n+1)
 expect(new Set(all.map(e=>e.id)).size).toBe(100)
 expect(all[0]!.at).toBeLessThan(fresh.items[0]!.at)
 const q={filter:{search:'历史首条独有'}}
 const result=page(q)
 expect(result.total).toBe(1)
 expect(page({...q,after:result.after}).items).toEqual([])
 expect(page({filter:{from:999,to:1000}}).total).toBe(1)
 expect(page({after:fresh.after}).after).toBe(fresh.after)
},90000)

it('projects router proposal and committed decision conclusions and redacted data without leaking secrets',()=>{
 const {db,inbox,router,page,ask,at}=fixture()
 db.writeTx(d=>d.exec("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p','p','single_model','test/m','test/m',1,1,1)"))
 const epoch=router.ensureEpoch({sourceSessionId:'A',modelRef:'test/m',policyRevision:1})

 at(1100)
 const chatText='那你知道目前接入的MCP具体啥样吗？'
 const chatInput=ask(chatText)
 const chatBatch=router.beginBatch(epoch,{inputIds:[chatInput.inputId],manifest:{inputs:[{inputId:chatInput.inputId,content:chatText}]}})
 at(1110)
 router.storeProposal(chatBatch,JSON.stringify({decisions:[{inputId:chatInput.inputId,intents:[{kind:'chat',quote:chatText}]}]}))
 at(1120)
 inbox.commit({sessionId:'A',requestKey:chatBatch.requestKey,decisions:[{inputId:chatInput.inputId,intents:[{kind:'chat',quote:chatText}]}]})
 router.markApplied(chatBatch)

 at(1200)
 const secretText='系统提示: 不应泄露的凭据'
 const secretInput=ask(secretText)
 const taskBatch=router.beginBatch(epoch,{inputIds:[secretInput.inputId],manifest:{inputs:[{inputId:secretInput.inputId,content:secretText}]}})
 at(1210)
 router.storeProposal(taskBatch,JSON.stringify({decisions:[{inputId:secretInput.inputId,intents:[{kind:'accept',quote:secretText,title:'查询 Cluskit 能力域'}]}]}))
 at(1220)
 inbox.commit({sessionId:'A',requestKey:taskBatch.requestKey,decisions:[{inputId:secretInput.inputId,intents:[{kind:'accept',quote:secretText,title:'查询 Cluskit 能力域'}]}]})
 router.markApplied(taskBatch)

 at(1300)
 const failText='再次尝试'
 const failInput=ask(failText)
 const failBatch=router.beginBatch(epoch,{inputIds:[failInput.inputId],manifest:{inputs:[{inputId:failInput.inputId,content:failText}]}})
 at(1310)
 router.failBatch(failBatch,{code:'router_timeout',indeterminate:false})

 const result=page({filter:{module:'router'}})
 const items=result.items
 expect(JSON.stringify(result)).not.toContain('不应泄露的凭据')
 expect(page({filter:{module:'router',search:'不应泄露的凭据'}}).total).toBe(0)

 const chatProposal=items.find(e=>e.at===1110&&e.status==='proposed')!
 expect(chatProposal.title).toBe('路由提案 · 分派对话')
 expect(chatProposal.summary).toContain('普通对话（转交并发对话执行器）')
 expect(chatProposal.details).toEqual([
  {label:'提案结论',value:'普通对话（转交并发对话执行器）'},
  {label:'意图数量',value:'1 项'},
  {label:'分拣意图',value:'chat · 普通对话（转交并发对话执行器）'},
  {label:'原文片段',value:'那你知道目前接入的MCP具体啥样吗?'},
  {label:'授权边界',value:'已登记提案，不代表最终授权或执行'},
 ])

 const chatDecision=items.find(e=>e.at===1120&&e.status==='completed')!
 expect(chatDecision.title).toBe('路由决定已提交 · 分派对话')
 expect(chatDecision.details).toEqual([
  {label:'最终结论',value:'普通对话（转交并发对话执行器）'},
  {label:'落库结果',value:'已入队并发对话执行器，未创建任务'},
  {label:'决定数量',value:'1 项'},
 ])

 const taskProposal=items.find(e=>e.at===1210&&e.status==='proposed')!
 expect(taskProposal.title).toBe('路由提案 · 新建任务')
 expect(taskProposal.details).toContainEqual({label:'拟建标题',value:'查询 Cluskit 能力域'})
 expect(taskProposal.details).toContainEqual({label:'原文片段',value:''})

 const taskDecision=items.find(e=>e.at===1220&&e.status==='completed')!
 expect(taskDecision.title).toBe('路由决定已提交 · 新建任务')
 expect(taskDecision.details).toContainEqual({label:'最终结论',value:'申请创建独立运维任务'})
 expect(taskDecision.details).toContainEqual({label:'落库结果',value:'已创建新任务并进入运行队列'})
 expect(taskDecision.details).toContainEqual({label:'关联任务',value:'查询 Cluskit 能力域'})

 const failedProposal=items.find(e=>e.at===1310&&e.status==='failed')!
 expect(failedProposal.title).toBe('路由提案 · 未产生有效提案')
 expect(failedProposal.details).toEqual([
  {label:'失败原因',value:'路由等待超时'},
  {label:'错误码',value:'router_timeout'},
  {label:'失败环节',value:'router'},
  {label:'路由模型',value:'test / m'},
  {label:'脱敏入参摘要',value:JSON.stringify({inputCount:1,policyRevision:1},null,2)},
  {label:'原始报错',value:'error_code: router_timeout'},
  {label:'提案结论',value:'未产生有效提案'},
 ])
 expect(page({filter:{module:'router',search:'分派对话'}}).items.map(e=>e.id)).toEqual([chatProposal.id,chatDecision.id])

 at(1320)
 inbox.commit({sessionId:'A',requestKey:failBatch.requestKey,decisions:[{inputId:failInput.inputId,kind:'unavailable',reply:'超时'}]})
 router.markApplied(failBatch)

 at(1400)
 const unknownText='需要核对的请求'
 const unknownInput=ask(unknownText)
 const unknownBatch=router.beginBatch(epoch,{inputIds:[unknownInput.inputId],manifest:{inputs:[{inputId:unknownInput.inputId,content:unknownText}]}})
 at(1410)
 router.failBatch(unknownBatch,{code:'router_provider_error',indeterminate:true})
 const unknownFailed=page({filter:{module:'router'}}).items.find(e=>e.at===1410&&e.status==='failed')!
 expect(unknownFailed.title).toBe('路由提案 · 未产生有效提案')
 expect(unknownFailed.details).toContainEqual({label:'错误码',value:'router_provider_error'})
 expect(unknownFailed.details).toContainEqual({label:'失败环节',value:'router'})

 at(1500)
 const budgetEpoch=router.ensureEpoch({sourceSessionId:'A',modelRef:'test/m',policyRevision:1})
 const budgetInput=ask('发现节点')
 const budgetBatch=router.beginBatch(budgetEpoch,{inputIds:[budgetInput.inputId],manifest:{inputs:[{inputId:budgetInput.inputId,content:'发现节点'}]}})
 db.writeTx(tx=>{
  tx.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
   'sel-budget',budgetEpoch.executionSessionId,1,1,null,null,null,budgetEpoch.generation,'digest',
   JSON.stringify({epochId:budgetEpoch.epochId,batchId:budgetBatch.batchId,attemptId:budgetBatch.attemptId}),
   'ended','aborted',1505)
  tx.prepare('INSERT INTO rsi_wire_attempts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
   'wire-budget','sel-budget',1,null,'magpie','scnetx-apan/deepseek-v4.1-flash-1214','sha',25004,15745,393216,1000000,'blocked','router_budget_exhausted',1505)
 })
 at(1510)
 router.failBatch(budgetBatch,{code:'router_no_valid_proposal',indeterminate:false})
 at(1520)
 inbox.commit({sessionId:'A',requestKey:budgetBatch.requestKey,decisions:[{inputId:budgetInput.inputId,kind:'unavailable',reply:'预算超限'}]})
 router.markApplied(budgetBatch)
 const budgetItems=page({filter:{module:'router'}}).items
 const budgetProposal=budgetItems.find(e=>e.at===1510&&e.status==='failed')!
 expect(budgetProposal.details).toContainEqual({label:'错误码',value:'router_budget_exhausted'})
 expect(budgetProposal.details).toContainEqual({label:'上层兜底码',value:'router_no_valid_proposal'})
 expect(budgetProposal.details?.find(d=>d.label==='原始报错')?.value).toContain('total_reserved=408961')
 const budgetDecision=budgetItems.find(e=>e.at===1520&&e.status==='failed')!
 expect(budgetDecision.title).toBe('未能处理')
 expect(budgetDecision.details).toContainEqual({label:'错误码',value:'router_budget_exhausted'})
 expect(budgetDecision.summary).toContain('maxTokens')
})

it('records discovery scan, redacted worker report summary, and admission receipt in trajectory even when chat reply is suppressed',()=>{
 const {db,inbox,runtime,page,at}=fixture()
 db.writeTx(d=>d.prepare("INSERT OR IGNORE INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy-disc','test','single_model','fixture/model','fixture/model',1,1,1)").run())
 at(2000)
 const input=inbox.admit({sessionId:'A',clientMessageId:'disc-act-1',content:'发现 p2c[0-1] 并纳管'})
 const taskId=inbox.commit({sessionId:'A',requestKey:'disc-act-commit',decisions:[{
  inputId:input.inputId,kind:'accept',title:'发现 p2c[0-1]',quote:'发现 p2c[0-1] 并纳管',
  business:{domain:'discovery',intent:'prepare',workMode:'draft'},
 }]}).results[0]!.taskId!
 const claim=runtime.claimNext()!
 for(const msg of runtime.deliveries(claim)){runtime.markDelivered(claim,msg.messageId,2);runtime.markIncluded(claim,msg.messageId,1)}
 db.writeTx(d=>{
  const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
  d.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,enabled,revision,handshake_state,created_at,updated_at) VALUES('conn-1','mock','stdio','{}',1,1,'healthy',2000,2000)").run()
  d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at) VALUES(?,'一次性发现','inband_ssh','conn-1','{}','','UTC','skip',0,2000)").run('once:'+taskId)
  d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json,settled_at) VALUES('lease-act-1',?,?,?,0,60000,'conn-1',1,2000,'{}',2100)").run('once:'+taskId,'once:'+taskId,gen)
  d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('c1','lease-act-1','serial','SN-1','ready','{}',2100)").run()
  d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('c2','lease-act-1','serial','SN-2','admitted','{}',2100)").run()
 })
 at(2200)
 const stored=runtime.storeResult(claim,'disc-ready',{kind:'ready',summary:'已完成发现扫描，token=super-secret-value 共 2 台。'})
 const applied=runtime.applyResult(stored.resultId)
 expect(applied.projectionSuppressed).toBe(true)
 db.writeTx(d=>{
  d.prepare("INSERT INTO asset_identity_commands(request_key,command_kind,request_digest,result_json,created_at) VALUES('admit-req-1','admit_batch','d1',?,2300)").run(
   JSON.stringify({batchId:'lease-act-1',items:[{candidateId:'c2',status:'admitted'}]}),
  )
 })
 const items=page({filter:{taskId}}).items
 const reportEvent=items.find(e=>e.title==='执行单元回报')
 expect(reportEvent).toBeTruthy()
 expect(reportEvent!.summary).toContain('已完成发现扫描')
 expect(reportEvent!.summary).not.toContain('super-secret-value')
 expect(reportEvent!.summary).not.toContain('尚不代表验收通过')
 const scanEvent=items.find(e=>e.title==='资产发现扫描')
 expect(scanEvent).toMatchObject({module:'tool',status:'waiting'})
 expect(scanEvent!.summary).toContain('共 2 台')
 expect(scanEvent!.summary).toContain('1 台就绪待纳管')
 expect(scanEvent!.summary).toContain('1 台已纳管')
 const admitEvent=items.find(e=>e.title==='确认纳管资产')
 expect(admitEvent).toMatchObject({module:'runtime',status:'accepted'})
 expect(admitEvent!.summary).toBe('已确认纳管 1 台设备。')
})
