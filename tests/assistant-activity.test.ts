import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,it,expect} from 'vitest'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantSchedules} from '../packages/plugin-ops-store/src/assistant-schedules.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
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
  return {taskId,input}
 }
 return {db,identity,inbox,runtime,schedules,page,ask,task,at:(n:number)=>{t=n}}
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
 ask('ＡＢＣ   屏幕');ask('系统提示: 不显示');ask('甲'.repeat(161)+'绝不显示')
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
