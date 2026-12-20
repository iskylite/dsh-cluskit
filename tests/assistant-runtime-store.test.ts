import {hash as gatewayHash} from '../packages/plugin-ops-mcp/src/security.ts'
import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {createAssistantRuntime} from '../packages/plugin-ops-store/src/index.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {TaskRuntime,type WorkerClaim,type WorkerReport} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {SourceSubscriptions} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function setup(){
 const home=mkdtempSync(join(tmpdir(),'assistant-runtime-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const handle=openStore(home,()=>{});let closed=false
 const closeStore=()=>{if(!closed){handle.close();closed=true}};cleanup.push(closeStore)
 const owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close())
 const db=handle.db,inbox=new AssistantInbox(db),runtime=new TaskRuntime(db,owner),tasks=new TaskControl(db)
 db.writeTx(d=>{d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()})
 const create=(content='待验收检查')=>{const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content});const r=inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:content}]});return {taskId:r.results[0]!.taskId!,inputId:a.inputId}}
 return {home,handle,db,owner,inbox,runtime,tasks,create,closeStore}
}
function report(runtime:TaskRuntime,claim:WorkerClaim,body:WorkerReport){
 // This fixture supplies the real host's durable native delivery proof.
 for(const delivery of runtime.deliveries(claim)){if(delivery.state==='pending')runtime.markDelivered(claim,delivery.messageId,2);if(delivery.state!=='included')runtime.markIncluded(claim,delivery.messageId,1)}
 const r=runtime.storeResult(claim,crypto.randomUUID(),body);return {...r,...runtime.applyResult(r.resultId)}
}
function included(runtime:TaskRuntime,claim:WorkerClaim){for(const d of runtime.deliveries(claim)){if(d.state==='pending')runtime.markDelivered(claim,d.messageId,2);if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)}}
it('projects only applied Worker progress to the assistant session panel, without execution identities',()=>{
 const {db,tasks,runtime,create}=setup()
 const svc=new OpsUiService({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks,
  releaseQuarantine:()=>{throw Error('unexpected quarantine release')}})
 const {taskId}=create()
 const worker=()=>svc.state('assistant').items?.find(t=>t.id===taskId)?.worker
 expect(worker()).toEqual({state:'queued',summary:''})
 const claim=runtime.claimNext()!
 included(runtime,claim)
 const pending=runtime.storeResult(claim,crypto.randomUUID(),{kind:'progress',summary:'已核对一台'})
 expect(worker()).toEqual({state:'running',summary:''})
 runtime.applyResult(pending.resultId)
 expect(worker()).toEqual({state:'running',summary:'已核对一台'})
 report(runtime,claim,{kind:'ready',summary:'核对完成'})
 expect(worker()).toEqual({state:'completed',summary:'核对完成'})
 expect(svc.state('ordinary').items).toBeUndefined()
 expect(JSON.stringify(svc.state('assistant'))).not.toContain(claim.executionSessionId)
})
function sharedInput(){
 const f=setup(),a=f.create('原始经办委托'),b=f.create('另一任务的原始委托')
 f.db.writeTx(d=>{
  d.prepare('UPDATE tasks SET priority=20 WHERE id=?').run(a.taskId)
  d.prepare('UPDATE tasks SET priority=10 WHERE id=?').run(b.taskId)
  d.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','assigned',1,1,1)").run(a.inputId,b.taskId)
 })
 f.tasks.control(b.taskId,'pause',1,'设置另一个经办者');f.tasks.control(b.taskId,'run',2,'明确恢复后冻结全部当前输入')
 return {...f,a,b}
}
function contextSource(f:ReturnType<typeof setup>,taskId:string,count=1,ownTaskId?:string){
 const source=new SourceSubscriptions(f.db)
 source.registerPublisher('health',(_d,_s,event)=>{const value=event as {id:string;content:string};return {eventId:value.id,sourceRevision:'health snapshot v1',content:value.content,occurredAt:1,payload:{sample:value.content}}})
 const port=source.configureOwner({sessionId:'assistant',kind:'health',scope:{objectRef:'worker-input-test-object'},mode:'auto',expectedRevision:0,requestKey:'source-port'})
 const task=f.runtime.snapshot('assistant',taskId).task
 const sub=source.subscribeOwner({sessionId:'assistant',sourceId:port.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:task.revision,expectedControlRevision:task.controlRevision,requestKey:'context-subscription'})
 if(ownTaskId){const own=f.runtime.snapshot('assistant',ownTaskId).task;source.subscribeOwner({sessionId:'assistant',sourceId:port.sourceId,taskId:ownTaskId,mode:'own',expectedRevision:0,expectedTaskRevision:own.revision,expectedControlRevision:own.controlRevision,requestKey:'own-subscription'})}
 source.publisher(port.sourceId,port.revision).ingest({expectedCursor:0,nextCursor:count,records:Array.from({length:count},(_,i)=>({position:i+1,event:{id:'health-'+i,content:'只读背景样本 '+i}}))})
 return {source,port,sub}
}

it('authenticates explicit input acknowledgements against inclusion, ownership revision and a replayable exact Assignment receipt',()=>{
 const f=setup(),task=f.create(),claim=f.runtime.claimNext()!,q={requestKey:'worker-ack',inputId:task.inputId,expectedOwnershipRevision:1}
 expect(claim.frozenInputs).toMatchObject([{inputId:task.inputId,inputMode:'own',ownershipRevision:1,contextRefs:[]}])
 expect(()=>f.runtime.ackInput(claim,q)).toThrow('runtime_input_not_included')
 f.runtime.markDelivered(claim,claim.inputs[0]!.messageId,2)
 expect(()=>f.runtime.ackInput(claim,q)).toThrow('runtime_input_not_included')
 f.runtime.markIncluded(claim,claim.inputs[0]!.messageId,1)
 expect(()=>f.runtime.ackInput(claim,{...q,expectedOwnershipRevision:2})).toThrow('stale_ownership_revision')
 expect(f.runtime.ackInput(claim,q)).toMatchObject({inputMode:'own',state:'handled',duplicate:false})
 expect(f.runtime.ackInput(claim,q)).toMatchObject({duplicate:true})
 expect(()=>f.runtime.ackInput(claim,{...q,inputId:'not-frozen'})).toThrow('request_key_conflict')
 expect(()=>f.runtime.ackInput({...claim,fence:claim.fence+1},q)).toThrow('stale_runtime_assignment')
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(task.inputId)!.state)).toBe('handled')
 f.db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1 WHERE singleton=1').run())
 expect(()=>f.runtime.ackInput(claim,q)).toThrow('stale_recovery_generation')
})

it('replays a self-interrupting handback receipt without reapplying it or reviving the original delegation',()=>{
 const f=setup(),task=f.create(),claim=f.runtime.claimNext()!,q={requestKey:'worker-return',inputId:task.inputId,expectedOwnershipRevision:1,reason:'无法经办这项原委托'}
 included(f.runtime,claim)
 expect(f.runtime.handbackInput(claim,q)).toMatchObject({state:'handback',duplicate:false})
 const evidence=f.db.readTx(d=>({actions:d.prepare('SELECT * FROM run_worker_input_actions').all(),projections:d.prepare('SELECT * FROM assistant_projection_outbox').all()}))
 expect(f.runtime.handbackInput(claim,q)).toMatchObject({duplicate:true})
 expect(f.db.readTx(d=>({actions:d.prepare('SELECT * FROM run_worker_input_actions').all(),projections:d.prepare('SELECT * FROM assistant_projection_outbox').all()}))).toEqual(evidence)
 expect(()=>f.runtime.handbackInput(claim,{...q,requestKey:'another-key'})).toThrow('stale_runtime_assignment')
 expect(()=>f.runtime.handbackInput(claim,{...q,reason:'改写理由'})).toThrow('request_key_conflict')
 const late=f.runtime.storeResult(claim,'late-after-handback',{kind:'ready',summary:'归还后的迟到结果，只留证'})
 expect(late.stale).toBe(true);expect(f.runtime.applyResult(late.resultId).state).toBe('stale')
 expect(f.runtime.snapshot('assistant',task.taskId).task.status).toBe('interrupted')
 f.runtime.endAssignment(claim)
 expect(f.runtime.handbackInput(claim,q)).toMatchObject({duplicate:true})
 expect(()=>f.tasks.control(task.taskId,'run',1,'不应通过旧合同重做交回的意图')).toThrow('runtime_delegation_handed_back')
 expect(f.runtime.claimNext()).toBeUndefined()
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(task.inputId)!.state)).toBe('pending_route')
})

it('returns a shared input to the Router only after every owner releases it and permits the other task to resume its remaining delegation',()=>{
 const f=sharedInput(),first=f.runtime.claimNext()!
 expect(first.taskId).toBe(f.a.taskId);included(f.runtime,first)
 f.runtime.handbackInput(first,{requestKey:'first-owner-return',inputId:f.a.inputId,expectedOwnershipRevision:1,reason:'经办者一归还'})
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(f.a.inputId)!.state)).toBe('assigned')
 f.runtime.endAssignment(first)
 const second=f.runtime.claimNext()!;expect(second.taskId).toBe(f.b.taskId);included(f.runtime,second)
 f.runtime.handbackInput(second,{requestKey:'second-owner-return',inputId:f.a.inputId,expectedOwnershipRevision:1,reason:'经办者二归还'})
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(f.a.inputId)!.state)).toBe('pending_route')
 f.runtime.endAssignment(second)
 f.tasks.control(f.b.taskId,'run',3,'仅恢复本任务原委托，不再拿回已交回的补充')
 const continued=f.runtime.claimNext()!
 expect(continued.frozenInputs.map(i=>i.inputId)).toEqual([f.b.inputId])
 expect(()=>f.inbox.commit({sessionId:'assistant',requestKey:'attach-same-handed-back',decisions:[{inputId:f.a.inputId,kind:'attach',taskId:f.b.taskId,expectedRevision:1,expectedControlRevision:4}]})).toThrow('assistant_handback_reassignment')
})

it('does not reroute a shared input that another owner already handled when the last outstanding owner hands it back',()=>{
 const f=sharedInput(),first=f.runtime.claimNext()!;included(f.runtime,first)
 f.runtime.ackInput(first,{requestKey:'first-owner-ack',inputId:f.a.inputId,expectedOwnershipRevision:1})
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(f.a.inputId)!.state)).toBe('assigned')
 report(f.runtime,first,{kind:'ready',summary:'首个经办者已完成自己的输入'});f.runtime.endAssignment(first)
 const second=f.runtime.claimNext()!;included(f.runtime,second)
 f.runtime.handbackInput(second,{requestKey:'other-owner-return',inputId:f.a.inputId,expectedOwnershipRevision:1,reason:'另一个经办者无法继续'})
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(f.a.inputId)!.state)).toBe('handled')
 expect(f.inbox.pendingForRouter('assistant')).toEqual([])
})

it('authenticates context acknowledgement without owning, handing back or globally settling another task input',()=>{
 const f=setup(),a=f.create('任务A原委托'),b=f.create('任务B原委托')
 f.db.writeTx(d=>d.prepare('UPDATE tasks SET priority=20 WHERE id=?').run(a.taskId));f.tasks.control(a.taskId,'pause',1,'先配置背景')
 const {source}=contextSource(f,a.taskId,1,b.taskId)
 f.tasks.control(a.taskId,'run',2,'明确恢复任务A')
 const claim=f.runtime.claimNext()!,context=claim.frozenInputs.find(i=>i.inputMode==='context')!
 expect(claim.taskId).toBe(a.taskId);expect(context.ownershipRevision).toBe(0);expect(context.contextRefs).toHaveLength(1)
 expect(f.db.readTx(d=>d.prepare('SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(context.inputId,a.taskId))).toBeUndefined()
 included(f.runtime,claim)
 expect(()=>f.runtime.handbackInput(claim,{requestKey:'context-cannot-return',inputId:context.inputId,expectedOwnershipRevision:0,reason:'背景没有经办权'})).toThrow('runtime_context_handback_denied')
 expect(f.runtime.ackInput(claim,{requestKey:'read-context',inputId:context.inputId,expectedOwnershipRevision:0})).toMatchObject({inputMode:'context',state:'handled'})
 expect(source.subscriptions('assistant',a.taskId)[0]).toMatchObject({ackSequence:1})
 expect(source.subscriptions('assistant',b.taskId)[0]).toMatchObject({ackSequence:0})
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(context.inputId)!.state)).toBe('assigned')
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(context.inputId,b.taskId)!.state)).toBe('assigned')
 const ready=report(f.runtime,claim,{kind:'ready',summary:'只完成任务A的原委托，背景不代表额外工作'})
 f.runtime.endAssignment(claim)
 expect(f.runtime.accept({sessionId:'assistant',taskId:a.taskId,reportId:ready.resultId,expectedRevision:1,expectedControlRevision:3,requestKey:'accept-only-task-a'})).toMatchObject({state:'completed'})
})

it('freezes a total of sixteen own plus context inputs and retains later background candidates without changing the contract',()=>{
 const f=setup(),task=f.create('保留原任务合同');f.tasks.control(task.taskId,'pause',1,'配置背景批次')
 const digest=f.db.readTx(d=>d.prepare('SELECT content_digest FROM task_revisions WHERE task_id=?').get(task.taskId)!.content_digest)
 const {source}=contextSource(f,task.taskId,20)
 f.tasks.control(task.taskId,'run',2,'明确恢复')
 const claim=f.runtime.claimNext()!
 expect(claim.frozenInputs).toHaveLength(16)
 expect(claim.frozenInputs.filter(i=>i.inputMode==='own')).toHaveLength(1)
 expect(claim.frozenInputs.filter(i=>i.inputMode==='context')).toHaveLength(15)
 expect(source.contextCandidates(task.taskId)).toHaveLength(5)
 expect(f.db.readTx(d=>d.prepare('SELECT content_digest FROM task_revisions WHERE task_id=?').get(task.taskId)!.content_digest)).toBe(digest)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_input_ownership WHERE task_id=?').get(task.taskId)!.n)).toBe(1)
})

it('retains frozen own inputs when a background subscription changes and applies no stale result',()=>{
 const f=setup(),task=f.create('旧own必须保留');f.tasks.control(task.taskId,'pause',1,'配置背景')
 const {source,port,sub}=contextSource(f,task.taskId)
 f.tasks.control(task.taskId,'run',2,'明确恢复')
 const claim=f.runtime.claimNext()!;included(f.runtime,claim)
 const snapshots=f.db.readTx(d=>d.prepare('SELECT * FROM run_input_snapshots WHERE run_id=?').all(claim.runId))
 source.subscribeOwner({sessionId:'assistant',sourceId:port.sourceId,taskId:task.taskId,mode:'context',expectedRevision:sub.revision,expectedTaskRevision:1,expectedControlRevision:3,requestKey:'disable-context',enabled:false})
 expect(()=>f.runtime.context(claim)).toThrow(/source_subscription_changed|stale_source_delivery/u)
 const late=f.runtime.storeResult(claim,'context-became-invalid',{kind:'blocked',summary:'背景权限已变化，不应用该结果'})
 expect(late.stale).toBe(true);expect(f.runtime.applyResult(late.resultId).state).toBe('stale')
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_input_ownership WHERE task_id=? AND input_id=?').get(task.taskId,task.inputId)!.state)).toBe('included')
 expect(f.db.readTx(d=>d.prepare('SELECT * FROM run_input_snapshots WHERE run_id=?').all(claim.runId))).toEqual(snapshots)
 f.runtime.endAssignment(claim);f.tasks.control(task.taskId,'run',3,'去掉已停用背景后明确恢复')
 const next=f.runtime.claimNext()!
 expect(next.frozenInputs.map(i=>i.inputId)).toEqual([task.inputId])
 expect(next.frozenInputs[0]!.content).toBe('旧own必须保留')
})

it('keeps an unrelated pending question when the owner returns a later unread supplement',()=>{
 const f=setup(),task=f.create(),claim=f.runtime.claimNext()!
 report(f.runtime,claim,{kind:'waiting',summary:'等原问题答复',question:{prompt:'原报告标题？'}});f.runtime.endAssignment(claim)
 const extra=f.inbox.admit({sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,clientMessageId:'unread-supplement',content:'尚未处理的新补充'})
 f.inbox.returnInput({sessionId:'assistant',taskId:task.taskId,inputId:extra.inputId,expectedRevision:1,expectedControlRevision:1,expectedOwnershipRevision:1,requestKey:'return-unread',reason:'将这条补充交回，原问题继续等待'})
 expect(f.runtime.snapshot('assistant',task.taskId).task.status).toBe('waiting_user')
 const question=f.runtime.questions('assistant',task.taskId)[0]!
 expect(question.state).toBe('pending')
 f.runtime.answer({sessionId:'assistant',questionId:question.questionId,expectedVersion:1,expectedRevision:1,expectedControlRevision:1,requestKey:'answer-original',answer:'原始报告标题'})
 const successor=f.runtime.claimNext()!
 expect(successor.frozenInputs.map(i=>i.inputId)).not.toContain(extra.inputId)
})

it('keeps the sixteen-own boundary valid without asking the source API for a zero-sized background page',()=>{
 const f=setup(),task=f.create('十六条经办输入');f.tasks.control(task.taskId,'pause',1,'先收齐补充')
 for(let i=0;i<15;i++)f.inbox.admit({sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:2,clientMessageId:'own-'+i,content:'经办补充 '+i})
 const {source}=contextSource(f,task.taskId)
 f.tasks.control(task.taskId,'run',2,'明确继续全部经办输入')
 const claim=f.runtime.claimNext()!
 expect(claim.frozenInputs).toHaveLength(16)
 expect(claim.frozenInputs.every(i=>i.inputMode==='own')).toBe(true)
 expect(source.contextCandidates(task.taskId)).toHaveLength(1)
})

it('closes only local wait/question causes when an unread delegation is returned and cannot enqueue its old successor',()=>{
 const f=setup(),task=f.create(),claim=f.runtime.claimNext()!
 const stored=f.runtime.storeResult(claim,'waiting-before-inclusion',{kind:'waiting',summary:'尚未纳入上下文的认知段等待',question:{prompt:'旧问题不得继续这条已归还输入'}})
 f.runtime.applyResult(stored.resultId);f.runtime.endAssignment(claim)
 const question=f.runtime.questions('assistant',task.taskId)[0]!
 f.inbox.returnInput({sessionId:'assistant',taskId:task.taskId,inputId:task.inputId,expectedRevision:1,expectedControlRevision:1,expectedOwnershipRevision:1,requestKey:'return-waiting-delegation',reason:'不再让这个任务经办'})
 expect(f.runtime.questions('assistant',task.taskId)[0]!.state).toBe('superseded')
 expect(()=>f.runtime.answer({sessionId:'assistant',questionId:question.questionId,expectedVersion:1,requestKey:'late-answer',answer:'迟到答复'})).toThrow('stale_runtime_question')
 expect(f.runtime.snapshot('assistant',task.taskId).waits.every(w=>w.state!=='open')).toBe(true)
 f.runtime.advanceWaits();expect(f.runtime.claimNext()).toBeUndefined()
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_runs').get()!.n)).toBe(1)
})
describe('persistent owned readonly Worker runtime',()=>{
 it('accepts one original contract and Run atomically, claims isolated Session and stable flushed delivery, and ready requires owner acceptance',()=>{
  const {runtime,create,db}=setup(),task=create('待验收只读状态'),c=runtime.claimNext()!
  expect(c.taskId).toBe(task.taskId);expect(c.sourceSessionId).toBe('assistant');expect(c.executionSessionId).not.toBe('assistant')
  expect(runtime.claimNext()).toBeUndefined();expect(runtime.context(c).inputs).toEqual(c.inputs)
  const delivery=runtime.deliveries(c)[0]!
  expect(runtime.deliveries(c)[0]!.messageId).toBe(delivery.messageId)
  expect(()=>runtime.markIncluded(c,delivery.messageId,1)).toThrow('runtime_delivery_not_delivered')
  runtime.markDelivered(c,delivery.messageId,2);runtime.markIncluded(c,delivery.messageId,1)
  const done=report(runtime,c,{kind:'ready',summary:'只读检查报告'})
  expect(runtime.snapshot('assistant',task.taskId).task.status).toBe('completed')
  expect(()=>runtime.assertCurrent(c)).toThrow('stale_runtime_assignment')
  runtime.endAssignment(c)
  const q={sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,reportId:done.resultId,requestKey:'accept-1'}
  expect(runtime.accept(q)).toMatchObject({state:'completed',duplicate:false});expect(runtime.accept(q)).toMatchObject({duplicate:true})
  expect(db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(task.taskId)?.session_id)).toBe('assistant')
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_acceptances').get()?.n)).toBe(1)
 })
 it('accepts only the latest reworked report after a clock rollback and preserves the original',()=>{
  const {db,owner,inbox,create}=setup(),task=create('待验收核对全部节点')
  let clock=Date.now()
  const runtime=new TaskRuntime(db,owner,()=>clock),first=runtime.claimNext()!
  const supplement=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'补充逐节点原件'})
  inbox.commit({sessionId:'assistant',requestKey:'attach-evidence',decisions:[{inputId:supplement.inputId,kind:'attach',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1}]})
  const old=report(runtime,first,{kind:'ready',summary:'同名报告',evidenceRefs:['original']})
  runtime.endAssignment(first)
  clock-=60000
  const next=runtime.claimNext()!,content={kind:'ready' as const,summary:'同名报告',evidenceRefs:['updated']}
  const latest=report(runtime,next,content)
  runtime.endAssignment(next)
  const q={sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,reportId:old.resultId,requestKey:'obsolete'}
  expect(()=>runtime.accept(q)).toThrow('runtime_report_superseded')
  expect(runtime.snapshot('assistant',task.taskId).reports.map(r=>r.reportId)).toEqual([latest.resultId,old.resultId])
  const reviewed={...q,reportId:latest.resultId,requestKey:'latest'}
  expect(runtime.accept(reviewed)).toMatchObject({state:'completed',duplicate:false})
  expect(runtime.accept(reviewed)).toMatchObject({duplicate:true})
  expect(db.readTx(d=>d.prepare('SELECT verified_output_sha256 FROM task_acceptances WHERE task_id=?').all(task.taskId)))
   .toEqual([{verified_output_sha256:createHash('sha256').update(JSON.stringify(content)).digest('hex')}])
 })
 it('keeps the latest report through replay and a vacuumed archive after rework, with no acceptance across generations',()=>{
  const {db,owner,inbox,create,home,closeStore}=setup(),task=create()
  let clock=1000
  const runtime=new TaskRuntime(db,owner,()=>clock)
  const append=(content:string)=>{
   const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content})
   inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'attach',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1}]})
  }
  const first=runtime.claimNext()!,initial={kind:'ready' as const,summary:'第一稿'}
  append('补充证明');included(runtime,first)
  const old=runtime.storeResult(first,'original-key',initial)
  runtime.applyResult(old.resultId);runtime.endAssignment(first)
  clock=900
  const second=runtime.claimNext()!
  append('再次复核')
  const revised=report(runtime,second,{kind:'ready',summary:'第二稿'})
  runtime.endAssignment(second)
  expect(runtime.storeResult(first,'original-key',initial).resultId).toBe(old.resultId)
  runtime.applyResult(old.resultId)
  const last=runtime.claimNext()!
  expect(JSON.parse(last.inputs[0]!.content).previousReport.reportId).toBe(revised.resultId)
  const final=report(runtime,last,{kind:'ready',summary:'最终稿'})
  runtime.endAssignment(last)
  const ids=[final.resultId,revised.resultId,old.resultId]
  expect(runtime.snapshot('assistant',task.taskId).reports.map(r=>r.reportId)).toEqual(ids)
  owner.close();closeStore()
  const root=mkdtempSync(join(tmpdir(),'assistant-review-')),archive=join(root,'snapshot')
  cleanup.push(()=>rmSync(root,{recursive:true,force:true}))
  backup(home,archive)
  expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true})
  const restored=openStore(home,()=>{});cleanup.push(()=>restored.close())
  const next=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>next.close())
  expect(next.epoch).not.toBe(owner.epoch)
  const after=new TaskRuntime(restored.db,next)
  expect(after.snapshot('assistant',task.taskId).reports.map(r=>r.reportId)).toEqual(ids)
  expect(()=>after.accept({sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,reportId:final.resultId,requestKey:'old-generation'})).toThrow('runtime_acceptance_not_admissible')
 })
 it('rejects a changed acceptance contract between the ready report and owner review without saving a receipt',()=>{
  const {db,runtime,create}=setup(),task=create(),claim=runtime.claimNext()!
  const ready=report(runtime,claim,{kind:'ready',summary:'按原条件核验'})
  runtime.endAssignment(claim)
  const changed=JSON.stringify({requirements:'替换验收条件'})
  db.writeTx(d=>d.prepare('UPDATE task_revisions SET contract_json=?,content_digest=? WHERE task_id=? AND revision=1').run(changed,createHash('sha256').update(changed).digest('hex'),task.taskId))
  expect(()=>runtime.accept({sessionId:'assistant',taskId:task.taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.resultId,requestKey:'drift'})).toThrow('runtime_contract_changed')
  expect(runtime.snapshot('assistant',task.taskId).task.status).toBe('completed')
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM task_acceptances WHERE task_id=?').get(task.taskId))).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM run_owner_actions WHERE request_key=?').get('drift'))).toBeUndefined()
 })
 it('commits one immutable rework command atomically with its rejection, outbox and resumable read-only Run',()=>{
  const {runtime,create,db,home,owner,closeStore}=setup(),task=create(),first=runtime.claimNext()!
  const ready=report(runtime,first,{kind:'ready',summary:'第一版原文'})
  db.writeTx(d=>d.prepare("UPDATE tasks SET status='waiting_user',status_reason='acceptance_required' WHERE id=?").run(task.taskId))
  runtime.endAssignment(first)
  const view=runtime.snapshot('assistant',task.taskId),q={sessionId:'assistant',taskId:task.taskId,reportId:ready.resultId,
   expectedBindingRevision:1,expectedRevision:1,expectedControlRevision:1,expectedGeneration:1,expectedReportSha256:view.reports[0]!.sha256,
   requestKey:'reject-first',reason:'补充所有节点的原件'}
  const counts=()=>db.readTx(d=>d.prepare(`SELECT (SELECT count(*) FROM task_acceptances) decisions,
   (SELECT count(*) FROM task_runs) runs,(SELECT count(*) FROM assistant_projection_outbox) projections,
   (SELECT count(*) FROM run_owner_actions) commands,(SELECT count(*) FROM action_owner_receipts) receipts,
   (SELECT count(*) FROM work_mandates) grants`).get())
  const before=counts()!
  db.writeTx(d=>d.exec("CREATE TEMP TRIGGER reject_outbox BEFORE INSERT ON assistant_projection_outbox BEGIN SELECT RAISE(ABORT,'fixture_outbox_failed'); END"))
  expect(()=>runtime.rejectReport(q)).toThrow('fixture_outbox_failed')
  expect(counts()).toEqual(before)
  expect(runtime.snapshot('assistant',task.taskId).task.status).toBe('waiting_user')
  db.writeTx(d=>d.exec('DROP TRIGGER reject_outbox'))
  expect(()=>runtime.rejectReport({...q,expectedControlRevision:2})).toThrow('runtime_acceptance_not_admissible')
  expect(()=>runtime.rejectReport({...q,expectedRevision:2})).toThrow('runtime_acceptance_not_admissible')
  expect(()=>runtime.rejectReport({...q,reason:'x'.repeat(2049)})).toThrow('invalid_runtime_input')
  const result=runtime.rejectReport(q)
  expect(counts()).toEqual({decisions:1,runs:2,projections:Number(before.projections)+1,commands:1,receipts:1,grants:before.grants})
  expect(()=>runtime.accept({...q,requestKey:'old-review'})).toThrow('runtime_acceptance_not_admissible')
  expect(()=>runtime.accept(q)).toThrow('request_key_conflict')
  const receipt=db.readTx(d=>d.prepare('SELECT result_json FROM action_owner_receipts WHERE request_key=?').get(q.requestKey))!
  expect(JSON.parse(String(receipt.result_json))).toMatchObject({taskId:q.taskId,reportId:q.reportId,runId:first.runId,
   reportSha256:q.expectedReportSha256,reason:q.reason,successorRunId:result.successorRunId,contractRevision:1,generation:1,controlRevision:1})
  for(const sql of ["UPDATE action_owner_receipts SET result_json='{}' WHERE request_key=?","DELETE FROM action_owner_receipts WHERE request_key=?",
   "INSERT OR REPLACE INTO action_owner_receipts SELECT * FROM action_owner_receipts WHERE request_key=?"]){
   expect(()=>db.writeTx(d=>d.prepare(sql).run(q.requestKey))).toThrow(/(immutable|retained)_action_evidence/)
  }
  owner.close();closeStore()
  const reopened=openStore(home,()=>{});cleanup.push(()=>reopened.close())
  const secondOwner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>secondOwner.close())
  const resumed=new TaskRuntime(reopened.db,secondOwner)
  resumed.recover()
  expect(resumed.rejectReport(q)).toEqual({...result,duplicate:true})
  const successor=resumed.claimNext()!
  expect(successor).toMatchObject({taskId:task.taskId,runId:result.successorRunId,contractRevision:1,generation:1})
  expect(JSON.parse(successor.inputs[0]!.content).ownerRework).toEqual({reason:q.reason,reportId:q.reportId,reportSha256:q.expectedReportSha256})
  expect(resumed.claimNext()).toBeUndefined()
 })
 it('retains progress then one terminal outcome and never repeats a result application or task',()=>{
  const {runtime,create,db}=setup();create();const c=runtime.claimNext()!
  report(runtime,c,{kind:'progress',summary:'正在核对已授权上下文'})
  runtime.assertCurrent(c)
  report(runtime,c,{kind:'progress',summary:'已读取上下文'})
  const r=runtime.storeResult(c,'final-report',{kind:'ready',summary:'完整报告'})
  expect(runtime.storeResult(c,'final-report',{kind:'ready',summary:'完整报告'})).toEqual(r)
  runtime.applyResult(r.resultId);const projections=db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_projection_outbox').get()!.n)
  runtime.applyResult(r.resultId)
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_projection_outbox').get()!.n)).toBe(projections)
 })
 it('shares one resident across three tasks and releases it only after real endAssignment, including waiting reports',()=>{
  const {runtime,create}=setup();create('task1');create('task2');create('task3')
  for(let i=0;i<3;i++){
   const c=runtime.claimNext({maxActive:1})!
   expect(c).toBeDefined();report(runtime,c,{kind:'waiting',summary:'需要补充',question:{prompt:'请给出对象'}})
   expect(runtime.claimNext({maxActive:1})).toBeUndefined();runtime.endAssignment(c)
  }
  expect(runtime.questions('assistant')).toHaveLength(3);expect(runtime.claimNext({maxActive:1})).toBeUndefined()
 })
 it('stores owner answers and supplements during pause without creating a Run, and resume promotes exactly one frozen successor',()=>{
  const {runtime,inbox,tasks,create,db}=setup(),t=create(),c=runtime.claimNext()!
  report(runtime,c,{kind:'waiting',summary:'待补充',question:{prompt:'节点范围？'}});runtime.endAssignment(c)
  tasks.control(t.taskId,'pause',1,'暂停')
  const supplement=inbox.admit({sessionId:'assistant',clientMessageId:'paused-extra',content:'只检查节点一',taskId:t.taskId,expectedRevision:1,expectedControlRevision:2})
  const question=runtime.questions('assistant')[0]!,answer={sessionId:'assistant',questionId:question.questionId,expectedVersion:1,requestKey:'answer-1',answer:'节点一'}
  expect(runtime.answer(answer).successorRunId).toBeNull();expect(runtime.answer(answer).duplicate).toBe(true)
  expect(runtime.claimNext()).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_runs').get()?.n)).toBe(1)
  tasks.control(t.taskId,'run',2,'恢复');tasks.control(t.taskId,'run',3,'再次点击恢复')
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_runs').get()?.n)).toBe(2)
  const successor=runtime.claimNext()!
  expect(successor.inputs[0]!.content).toContain('节点一')
  expect(db.readTx(d=>d.prepare('SELECT input_id FROM run_inputs WHERE run_id=?').all(successor.runId))).toEqual([{input_id:supplement.inputId}])
 })
 it('saves stale reports as evidence after stop without resurrecting work, and preserves unknown old resident capacity',()=>{
  const {runtime,tasks,create,owner,db}=setup(),t=create(),c=runtime.claimNext()!
  tasks.control(t.taskId,'stop',1,'停止')
  const late=runtime.storeResult(c,'late',{kind:'ready',summary:'迟到结果'})
  expect(late.stale).toBe(true);expect(runtime.applyResult(late.resultId).state).toBe('stale')
  expect(runtime.snapshot('assistant',t.taskId).task.status).toBe('cancelled')
  expect(runtime.lookupSession(c.executionSessionId)?.current).toBe(false)
  expect(new TaskRuntime(db).identity(c.executionSessionId)?.assignmentId).toBe(c.assignmentId)
  expect(()=>new TaskRuntime(db).claimNext()).toThrow('runtime_owner_required')
  owner.close();expect(()=>runtime.claimNext()).toThrow('runtime_owner_required')
 })
 it('applies a persisted pending result after owner restart without creating another Assignment or model attempt',()=>{
  const {runtime,create,owner,home,db,tasks}=setup();create();const c=runtime.claimNext()!
  const stored=runtime.storeResult(c,'pending',{kind:'ready',summary:'结果已保存'})
  owner.close();const freshOwner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>freshOwner.close())
  const next=new TaskRuntime(db,freshOwner),recovered=next.recover()
  expect(recovered).toEqual({applied:1,indeterminate:[]})
  expect(next.snapshot('assistant',c.taskId).reports[0]!.reportId).toBe(stored.resultId)
  expect(next.claimNext()).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM run_assignments').get()?.n)).toBe(1)
 })
 it('does not reclaim a prepared delivery or an unknown executing assignment after owner restart or a heartbeat delay',()=>{
  const {runtime,create,owner,home,db,tasks}=setup();create();const c=runtime.claimNext()!
  expect(()=>acquireRuntimeOwner(home,'embedded')).toThrow()
  expect(()=>acquireRuntimeOwner(home,'ui')).toThrow('runtime_owner_required')
  owner.close();const nextOwner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>nextOwner.close())
  const next=new TaskRuntime(db,nextOwner)
  expect(next.recover().indeterminate.map(x=>x.assignmentId)).toEqual([c.assignmentId]);expect(next.claimNext()).toBeUndefined()
  expect(()=>next.assertCurrent(c)).toThrow('stale_runtime_assignment')
  expect(next.snapshot('assistant',c.taskId).task.status).toBe('interrupted')
  expect(db.readTx(d=>d.prepare('SELECT state FROM run_assignments WHERE assignment_id=?').get(c.assignmentId)?.state)).toBe('ended')
  tasks.control(c.taskId,'run',1,'核对旧执行后明确继续')
  const resumed=next.claimNext()!
  expect(resumed.executionSessionId).not.toBe(c.executionSessionId);expect(resumed.controlRevision).toBe(2)
 })
 it('enforces dependency direction and cycle rejection using accepted contract versions',()=>{
  const {runtime,create}=setup(),a=create('parent'),b=create('child')
  runtime.addDependency({sessionId:'assistant',taskId:a.taskId,dependsOnTaskId:b.taskId,requiredContractRevision:1,requestKey:'dep1',expectedRevision:1,expectedControlRevision:1})
  expect(()=>runtime.addDependency({sessionId:'assistant',taskId:b.taskId,dependsOnTaskId:a.taskId,requiredContractRevision:1,requestKey:'dep2',expectedRevision:1,expectedControlRevision:1})).toThrow('runtime_dependency_cycle')
  expect(runtime.claimNext()!.taskId).toBe(b.taskId)
 })
 it('updates model capacity through revisioned idempotent owner settings while retaining frozen Run budgets',()=>{
  const {runtime,create,db}=setup(),old=runtime.settings()
  const q={sessionId:'assistant',expectedRevision:old.revision,requestKey:'settings',modelSlots:1,maxResident:1,maxCalls:2,maxTokens:2048}
  expect(runtime.configure(q)).toMatchObject({modelSlots:1,maxCalls:2});expect(runtime.configure(q).revision).toBe(old.revision+1)
  expect(runtime.modelSlotLimit).toBe(1);create()
  expect(db.readTx(d=>d.prepare('SELECT call_limit,token_limit FROM task_runs').get())).toEqual({call_limit:2,token_limit:2048})
 })
 it('only advances an all-wait join after every time event and creates one successor containing evidence',()=>{
  const h=setup();let clock=1000;const rt=new TaskRuntime(h.db,h.owner,()=>clock);h.create();const c=rt.claimNext()!
  report(rt,c,{kind:'waiting',summary:'等待两个时点',waits:[{kind:'time',targetRef:'2000',targetVersion:1},{kind:'time',targetRef:'3000',targetVersion:1}]});rt.endAssignment(c)
  clock=2500;expect(rt.advanceWaits().advanced).toBe(1)
  expect(rt.claimNext()).toBeUndefined();expect(rt.snapshot('assistant',c.taskId).runs).toHaveLength(1)
  clock=3500;expect(rt.advanceWaits().advanced).toBe(1);expect(rt.advanceWaits().advanced).toBe(0)
  const next=rt.claimNext()!;expect(next.inputs[0]!.content).toContain('waitEvidence');expect(next.inputs[0]!.content).toContain('satisfied')
  expect(rt.snapshot('assistant',c.taskId).runs).toHaveLength(2)
 })
 it('expires waits to a blocked state without manufacturing success or starting a successor',()=>{
  const h=setup();let clock=1000;const rt=new TaskRuntime(h.db,h.owner,()=>clock);h.create();const c=rt.claimNext()!
  report(rt,c,{kind:'waiting',summary:'有限时点等待',waits:[{kind:'time',targetRef:'4000',targetVersion:1,deadlineAt:3000}]});rt.endAssignment(c)
  clock=3500;rt.advanceWaits()
  expect(rt.snapshot('assistant',c.taskId).task.status).toBe('interrupted');expect(rt.claimNext()).toBeUndefined()
  expect(rt.snapshot('assistant',c.taskId).waits[0]!.state).toBe('expired')
 })
 it('rejects invalid resource and question proposals before consuming the only terminal report slot',()=>{
  const {runtime,create}=setup();create();const c=runtime.claimNext()!
  expect(()=>runtime.storeResult(c,'invalid-resource',{kind:'waiting',summary:'申请资源',waits:[{kind:'resource',targetRef:'anything',targetVersion:1}]})).toThrow('runtime_resource_checker_unavailable')
  expect(()=>runtime.storeResult(c,'invalid-question',{kind:'waiting',summary:'超长问题',question:{prompt:'a'.repeat(4097)}})).toThrow('invalid_runtime_question')
  runtime.assertCurrent(c)
  expect(report(runtime,c,{kind:'blocked',summary:'未接通所需资源检查器'}).state).toBe('interrupted')
 })
 it('freezes approved material references per Run and does not include a later supplement in a current claim',()=>{
  const {runtime,create,inbox,db}=setup(),t=create(),c=runtime.claimNext()!
  db.writeTx(d=>d.prepare("INSERT INTO materials(material_id,session_id,rel_path,mime_type,size_bytes,sha256,created_at) VALUES('supplement-material','assistant','m.txt','text/plain',1,'digest',1)").run())
  const followup=inbox.admit({sessionId:'assistant',clientMessageId:'with-material',content:'附件中的明确范围',taskId:t.taskId,expectedRevision:1,expectedControlRevision:1,materialIds:['supplement-material']})
  expect(runtime.context(c).inputs.flatMap(x=>x.materialIds)).not.toContain('supplement-material')
  report(runtime,c,{kind:'ready',summary:'已处理本段冻结输入'});runtime.endAssignment(c)
  const next=runtime.claimNext()!
  expect(runtime.context(next).inputs.flatMap(x=>x.materialIds)).toEqual(['supplement-material'])
  expect(db.readTx(d=>d.prepare('SELECT input_id FROM run_inputs WHERE run_id=?').all(next.runId))).toEqual([{input_id:followup.inputId}])
 })
 it('links each real wire attempt once, keeps unknown reservations after restart, and never refunds known actual usage',()=>{
  const h=setup();h.create();const c=h.runtime.claimNext()!
  const selection=crypto.randomUUID()
  h.db.writeTx(d=>d.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(selection,c.executionSessionId,1,1,c.taskId,1,1,1,'digest','[]','selected',null,1))
  const wire=(id:string)=>h.db.writeTx(d=>{const ordinal=Number(d.prepare('SELECT count(*) AS n FROM rsi_wire_attempts').get()!.n)+1;d.prepare("INSERT INTO rsi_wire_attempts VALUES(?,?,?,NULL,'fixture','model','digest',100,10,100,10000,'admitted',NULL,1)").run(id,selection,ordinal);h.runtime.reserveWireIn(d,c,id,200)})
  wire('wire1');h.runtime.reserveWire(c,'wire1',200)
  expect(h.runtime.budget(c)).toMatchObject({calls:1,reservedTokens:200})
  expect(()=>h.runtime.reserveWire(c,'wire1',201)).toThrow('runtime_wire_conflict')
  h.runtime.settleWire('wire1',{state:'known',usage:{tokens:7}});h.runtime.settleWire('wire1',{state:'known',usage:{tokens:7},sessionSeq:10})
  expect(h.runtime.budget(c).reservedTokens).toBe(200)
  wire('wire2');h.owner.close();const nextOwner=acquireRuntimeOwner(h.home,'embedded');cleanup.push(()=>nextOwner.close())
  const next=new TaskRuntime(h.db,nextOwner);next.recover()
  expect(next.budget(c)).toMatchObject({calls:2,reservedTokens:400,unknown:1})
  expect(()=>h.db.writeTx(d=>d.prepare("DELETE FROM run_model_charges WHERE wire_attempt_id='wire2'").run())).toThrow('retained_run_charge')
 })
 it('interrupts queued runs on model policy drift before creating any Assignment and requires an explicit resume',()=>{
  const {db,runtime,tasks,create}=setup(),t=create()
  db.writeTx(d=>d.exec("UPDATE model_routing_policies SET revision=2,worker_model_ref='fixture/other' WHERE is_active_assistant=1"))
  expect(runtime.claimNext()).toBeUndefined()
  expect(runtime.snapshot('assistant',t.taskId).task.status).toBe('interrupted')
  expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM run_assignments').get()?.n)).toBe(0)
  tasks.control(t.taskId,'run',1,'确认新模型后恢复')
  expect(runtime.claimNext()!.modelRef).toBe('fixture/other')
 })
 it('retains an unread supplement already frozen in a queued Run when pause invalidates it before claim',()=>{
  const {db,runtime,tasks,inbox,create}=setup(),t=create()
  const extra=inbox.admit({sessionId:'assistant',clientMessageId:'queued-supplement',taskId:t.taskId,expectedRevision:1,expectedControlRevision:1,content:'必须核对这个尚未读取的标记'})
  tasks.control(t.taskId,'pause',1,'领取前暂停');tasks.control(t.taskId,'run',2,'明确恢复')
  const resumed=runtime.claimNext()!
  expect(resumed.inputs[0]!.content).toContain('必须核对这个尚未读取的标记')
  expect(db.readTx(d=>d.prepare('SELECT input_id FROM run_inputs WHERE run_id=?').all(resumed.runId)).some(x=>x.input_id===extra.inputId)).toBe(true)
 })
 it('does not detach ready reports awaiting acceptance after all original inputs and projections are settled',()=>{
  const {db,runtime,inbox,create}=setup(),t=create(),c=runtime.claimNext()!,ready=report(runtime,c,{kind:'ready',summary:'待用户验收的报告'})
  runtime.endAssignment(c)
  for(const p of inbox.outbox('assistant'))inbox.markProjected(p.projectionId,p.messageId)
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow()
  expect(()=>db.writeTx(d=>d.exec("UPDATE mcp_session_authority SET assistant_session_id='replacement'"))).toThrow('assistant_identity_rebind_required')
  runtime.accept({sessionId:'assistant',taskId:t.taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.resultId,requestKey:'final-accept'})
  for(const p of inbox.outbox('assistant'))inbox.markProjected(p.projectionId,p.messageId)
  inbox.assertCanRebind('assistant')
 })
 it('carries included but unhandled supplement context and its exact material into an explicitly resumed Run',()=>{
  const {db,runtime,tasks,inbox,create}=setup(),t=create()
  db.writeTx(d=>d.prepare("INSERT INTO materials VALUES('included-material','assistant','included.txt','text/plain',1,'digest',1)").run())
  const c=runtime.claimNext()!;report(runtime,c,{kind:'progress',summary:'处理初始段'});runtime.endAssignment(c)
  tasks.control(t.taskId,'pause',1,'等待补充');inbox.admit({sessionId:'assistant',clientMessageId:'included-followup',taskId:t.taskId,expectedRevision:1,expectedControlRevision:2,content:'已经读过但尚未处置的补充标记',materialIds:['included-material']})
  tasks.control(t.taskId,'run',2,'处理补充');const active=runtime.claimNext()!,delivery=runtime.deliveries(active)[0]!
  runtime.markDelivered(active,delivery.messageId,5);runtime.markIncluded(active,delivery.messageId,1)
  tasks.control(t.taskId,'pause',3,'读过输入后暂停');runtime.endAssignment(active);tasks.control(t.taskId,'run',4,'恢复未完成认知')
  const resumed=runtime.claimNext()!,body=JSON.parse(resumed.inputs[0]!.content) as {inputs:{inputDisposition:string;content:string}[]}
  expect(body.inputs).toEqual(expect.arrayContaining([expect.objectContaining({inputDisposition:'included_context',content:'已经读过但尚未处置的补充标记'})]))
  expect(resumed.inputs[0]!.materialIds).toContain('included-material')
  expect(db.readTx(d=>d.prepare('SELECT DISTINCT context_mode FROM run_inputs WHERE run_id=?').all(resumed.runId))).toEqual([{context_mode:'included_context'}])
 })
 it('fairly scans a due wait after fifty pending user questions without making a cursor write busy loop',()=>{
  const h=setup();let clock=1000;const rt=new TaskRuntime(h.db,h.owner,()=>clock)
  for(let i=0;i<51;i++){h.create('question '+i);const c=rt.claimNext()!;report(rt,c,{kind:'waiting',summary:'等待用户',question:{prompt:'尚未回答的问题 '+i}});rt.endAssignment(c)}
  const timed=h.create('timed wait'),c=rt.claimNext()!;report(rt,c,{kind:'waiting',summary:'等待时点',waits:[{kind:'time',targetRef:'2000',targetVersion:1}]});rt.endAssignment(c)
  clock=2500
  expect(rt.advanceWaits().advanced).toBe(0)
  expect(rt.advanceWaits().advanced).toBe(1)
  expect(rt.claimNext()!.taskId).toBe(timed.taskId)
 })
})
it('upgrades a nonempty schema13 inbox without reinterpreting legacy tasks or dispatching their work',()=>{
 const home=mkdtempSync(join(tmpdir(),'runtime-upgrade-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));const file=join(home,'ops.db')
 const raw=new DatabaseSync(file)
 try{
  const names=['001_init','002_controlled_mcp','003_cluster_ledger','004_operations','005_benchmark_delivery','006_context_rsi','007_chart_receipts','008_mcp_usability','009_mcp_risk','010_mcp_business_plans','011_assistant_rebind','012_benchmark_proposals','013_assistant_inbox']
  for(const [i,name] of names.entries()){raw.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name+'.sql',import.meta.url),'utf8'));raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'legacy '+(i+1))}
  raw.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant'); INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('legacy-task','assistant','general','历史任务','旧委托','active','queued',1,1)")
 }finally{raw.close()}
 const original={admissionId:'old-admission',inputId:'old-input'}
 const old=new DatabaseSync(file)
 try{old.exec("INSERT INTO assistant_sources(source_id,session_id,kind,actor,created_at) VALUES('assistant:assistant','assistant','owner_ui','owner',1);INSERT INTO assistant_threads VALUES('timeline:assistant','assistant:assistant',NULL,1)")
 const payload=JSON.stringify({sessionId:'assistant',clientMessageId:'before-upgrade',content:'升级前已持久的新委托',materialIds:[]})
 old.prepare('INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,?,?)').run('old-trigger','assistant:assistant','before-upgrade',createHash('sha256').update(payload).digest('hex'),payload,'timeline:assistant',1,1)
 old.prepare("INSERT INTO assistant_inputs VALUES(?,?,?,'assistant',NULL,'pending_route','pending_route',1,1)").run(original.inputId,original.admissionId,'old-trigger')
 }finally{old.close()}
 const db=new OpsDatabase(file,false,true);cleanup.push(()=>db.close());const inbox=new AssistantInbox(db)
 expect(db.schemaVersion()).toBe(latestSchemaVersion);expect(inbox.get(original.admissionId)?.content).toBe('升级前已持久的新委托')
 expect(db.readTx(d=>d.prepare('SELECT id,requirements,status FROM tasks').all())).toEqual([{id:'legacy-task',requirements:'旧委托',status:'active'}])
 expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_runs').get()?.n)).toBe(0)
 const result=inbox.commit({sessionId:'assistant',requestKey:'after-upgrade',decisions:[{inputId:original.inputId,kind:'accept',title:'新的受管任务'}]})
 expect(db.readTx(d=>d.prepare('SELECT task_id FROM task_runs').all())).toEqual([{task_id:result.results[0]!.taskId}])
})

function pendingChildWait(){
 const f=setup(),{taskId}=f.create('汇总明确指定的子任务成果'),r=f.runtime,claim=r.claimNext()!
 const [questionId]=report(r,claim,{kind:'waiting',summary:'请确认依赖关系',question:{prompt:'等哪一项？'}}).questionIds
 const {taskId:dependsOnTaskId}=f.create('子项')
 const run=f.db.readTx(d=>d.prepare('SELECT * FROM task_runs WHERE task_id=?').get(dependsOnTaskId)!)
 const request={sessionId:'assistant',requestKey:'wait-for-result',questionId:questionId!,expectedVersion:1,answer:'需该项先验收',taskId,dependsOnTaskId,
  expectedRevision:1,expectedControlRevision:1,expectedGeneration:claim.generation,expectedBindingRevision:1,expectedRunId:claim.runId,expectedFence:claim.fence,
  requiredContractRevision:1,requiredContractHash:String(run.contract_hash),expectedChildControlRevision:1,expectedChildRunId:String(run.run_id)}
 return {...f,claim,request}
}
it('T11: only an explicit fenced owner answer may extend one yielded question, never an ordinary addDependency or an expired assignment',()=>{
 const {runtime:r,db,request:q,claim}=pendingChildWait()
 expect(()=>r.answerWaitingForChild(q)).toThrow('runtime_child_wait_stale')
 r.endAssignment(claim)
 for(const changes of [{expectedVersion:2},{sessionId:'foreign'},{expectedRevision:2},{expectedControlRevision:2},{expectedGeneration:2},{expectedBindingRevision:2},
   {expectedRunId:q.expectedChildRunId},{expectedFence:2},{requiredContractRevision:2},{requiredContractHash:'0'.repeat(64)},{expectedChildRunId:claim.runId},{expectedChildControlRevision:2}]){
  expect(()=>r.answerWaitingForChild({...q,...changes})).toThrow()
 }
 expect(db.readTx(d=>d.prepare('SELECT * FROM run_dependencies').all())).toEqual([])
 expect(r.questions('assistant',claim.taskId)).toMatchObject([{state:'pending'}])
 expect(r.answerWaitingForChild(q)).toMatchObject({duplicate:false,successorRunId:null})
 expect(()=>r.answerWaitingForChild({...q,requiredContractRevision:2})).toThrow('request_key_conflict')
 expect(()=>r.answerWaitingForChild({...q,requestKey:'different'})).toThrow('stale_runtime_question')
 expect(()=>r.answer(q)).toThrow('request_key_conflict')
 expect(()=>r.addDependency({...q,requestKey:'reverse',taskId:q.dependsOnTaskId,dependsOnTaskId:q.taskId})).toThrow('runtime_dependency_cycle')
})
it.each(['success','quarantine','generation','parent-stop','child-stop','child-rework','wrong-hash','wrong-version','wrong-owner-receipt'])(
 'T11: observes only the owner-accepted child report for the promised run, even after recovery: %s',scenario=>{
 const {runtime:r,db,owner,tasks,request:q,claim}=pendingChildWait()
 r.endAssignment(claim)
 const parked=r.answerWaitingForChild(q)
 const wait=r.snapshot('assistant',q.taskId).waits.find(w=>w.kind==='dependency')!
 const signal={source:'evidence',eventId:'child-1',waitId:wait.waitId,targetVersion:1,evidenceRef:'not-proof'}
 expect(()=>r.observeWait(signal)).toThrow('runtime_wait_evidence_required')
 if(scenario==='child-stop')tasks.control(q.dependsOnTaskId,'stop',1,'停止子任务')
 else{
  const c=r.claimNext()!
  expect(c.taskId).toBe(q.dependsOnTaskId)
  const ready=report(r,c,{kind:'ready',summary:'该子项的完整结果'})
  r.endAssignment(c)
  expect(()=>r.observeWait(signal)).toThrow('runtime_wait_evidence_required')
  const ref={sessionId:'assistant',taskId:c.taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.resultId,requestKey:'accept-result'}
  if(scenario==='child-rework'){
   db.writeTx(d=>d.prepare("UPDATE tasks SET status='waiting_user',status_reason='acceptance_required' WHERE id=?").run(c.taskId))
   const result=r.snapshot('assistant',c.taskId).reports[0]!
   r.rejectReport({...ref,expectedBindingRevision:1,expectedGeneration:1,expectedReportSha256:result.sha256,reason:'需要另一份成果'})
   const next=r.claimNext()!,replacement=report(r,next,{kind:'ready',summary:'该子项的完整结果'})
   r.endAssignment(next)
   // Deliberately identical bytes under the same contract, but a different run.
   r.accept({...ref,requestKey:'accept-reworked',reportId:replacement.resultId})
  }else r.accept(ref)
  if(scenario==='parent-stop')tasks.control(q.taskId,'stop',1,'不再等待')
  if(scenario==='generation')db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  if(scenario==='quarantine')db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
  if(scenario==='wrong-hash')db.writeTx(d=>d.prepare("UPDATE task_acceptances SET verified_output_sha256=?").run('0'.repeat(64)))
  if(scenario==='wrong-version')db.writeTx(d=>d.prepare('UPDATE task_acceptances SET task_revision=task_revision+1').run())
  if(scenario==='wrong-owner-receipt')db.writeTx(d=>d.prepare("UPDATE run_owner_actions SET receipt_json=json_set(receipt_json,'$.reportId','other') WHERE kind='accept'").run())
 }
 const resumed=new TaskRuntime(db,owner)
 resumed.recover()
 const parentRuns=()=>r.snapshot('assistant',q.taskId).runs
 if(scenario!=='success'){
  expect(()=>resumed.observeWait(signal)).toThrow('runtime_wait_evidence_required')
  resumed.advanceWaits()
  expect(parentRuns()).toHaveLength(1)
  expect(db.readTx(d=>d.prepare('SELECT * FROM run_wait_receipts').all())).toEqual([])
  expect(db.readTx(d=>d.prepare('SELECT * FROM run_dependencies').get())).toMatchObject({required_report_id:null})
  return
 }
 expect(()=>resumed.observeWait({...signal,outcome:'failed'})).toThrow('runtime_wait_evidence_required')
 const first=resumed.observeWait(signal)
 expect(first).toMatchObject({successorRunId:expect.any(String),duplicate:false})
 expect(resumed.observeWait(signal)).toEqual({...first,duplicate:true})
 expect(resumed.answerWaitingForChild(q)).toEqual({...parked,duplicate:true})
 expect(()=>resumed.observeWait({...signal,evidenceRef:'a different event'})).toThrow('runtime_wait_event_conflict')
 const accepted=r.snapshot('assistant',q.dependsOnTaskId).reports[0]!
 expect(db.readTx(d=>d.prepare('SELECT * FROM run_wait_receipts').all())).toMatchObject([{evidence_ref:'accepted-report:'+accepted.reportId+':sha256:'+accepted.sha256}])
 expect(parentRuns()).toHaveLength(2)
 const run=resumed.claimNext()!
 expect(run.taskId).toBe(q.taskId)
 expect(resumed.deliveries(run)[0]!.content).toContain('accepted-report:'+accepted.reportId+':sha256:'+accepted.sha256)
})

it.each(['success','pause-again','stopped','wrong-receipt','wrong-answer','quarantine','new-generation'])(
 'T11: reconfirms only a live resumed parent against the original child and fresh control version: %s',scenario=>{
 const {runtime:r,db,owner,tasks,request:q,claim}=pendingChildWait()
 r.endAssignment(claim);r.answerWaitingForChild(q)
 tasks.control(q.taskId,'pause',1,'暂停父任务')
 const c=r.claimNext()!,ready=report(r,c,{kind:'ready',summary:'暂停期间得到成果'})
 r.endAssignment(c)
 expect(r.childReconfirmation('assistant',q.taskId)).toBeNull()
 r.accept({sessionId:'assistant',taskId:c.taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.resultId,requestKey:'accept-child'})
 expect(r.childReconfirmation('assistant',q.taskId)).toBeNull()
 tasks.control(q.taskId,'run',2,'恢复后需要重新决定')
 const recovered=new TaskRuntime(db,owner);recovered.recover();recovered.advanceWaits()
 expect(recovered.answerWaitingForChild(q)).toMatchObject({duplicate:true,successorRunId:null})
 expect(recovered.claimNext()).toBeUndefined()
 const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
 const before=changes(),candidate=recovered.childReconfirmation('assistant',q.taskId)!
 expect(changes()).toBe(before)
 expect(candidate).toMatchObject({reportId:ready.resultId,expectedControlRevision:3,dependsOnTaskId:q.dependsOnTaskId})
 const request={...candidate,requestKey:'new-approval'}
 for(const delta of [{sessionId:'unrelated'},{expectedControlRevision:1},{waitId:'other'},{reportId:'other'},
   {expectedReportSha256:'0'.repeat(64)},{answerDigest:'bad'},{dependsOnTaskId:q.taskId},{expectedGeneration:77},{expectedBindingRevision:77}]){
  expect(()=>recovered.reconfirmChildWait({...request,...delta})).toThrow()
 }
 if(scenario==='pause-again'){tasks.control(q.taskId,'pause',3,'暂停');tasks.control(q.taskId,'run',4,'重新恢复')}
 if(scenario==='stopped')tasks.control(q.taskId,'stop',3,'终止')
 if(scenario==='wrong-answer')db.writeTx(d=>d.prepare("UPDATE run_questions SET answer='另一项' WHERE question_id=?").run(q.questionId))
 if(scenario==='wrong-receipt')db.writeTx(d=>d.prepare("UPDATE task_acceptances SET verified_output_sha256='bad'").run())
 if(scenario==='quarantine')db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
 if(scenario==='new-generation')db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=2').run())
 if(scenario!=='success'){
  expect(()=>recovered.reconfirmChildWait(request)).toThrow()
  recovered.advanceWaits()
  expect(db.readTx(d=>d.prepare('SELECT required_report_id FROM run_dependencies').get()!.required_report_id)).toBeNull()
  expect(recovered.snapshot('assistant',q.taskId).runs).toHaveLength(1)
  expect(db.readTx(d=>d.prepare('SELECT * FROM run_wait_receipts').all())).toEqual([])
  if(scenario==='pause-again')expect(recovered.childReconfirmation('assistant',q.taskId)).toMatchObject({expectedControlRevision:5})
  else expect(recovered.childReconfirmation('assistant',q.taskId)).toBeNull()
  return
 }
 const first=recovered.reconfirmChildWait(request)
 expect(first).toMatchObject({duplicate:false,successorRunId:expect.any(String)})
 expect(recovered.reconfirmChildWait(request)).toEqual({...first,duplicate:true})
 expect(()=>recovered.reconfirmChildWait({...request,reportId:'different'})).toThrow('request_key_conflict')
 expect(()=>recovered.reconfirmChildWait({...request,requestKey:'late'})).toThrow()
 expect(recovered.childReconfirmation('assistant',q.taskId)).toBeNull()
 recovered.advanceWaits()
 const next=recovered.claimNext()!
 expect(next).toMatchObject({taskId:q.taskId,controlRevision:3,runId:first.successorRunId})
 expect(recovered.deliveries(next)[0]!.content).toContain('accepted-report:'+ready.resultId+':sha256:'+candidate.expectedReportSha256)
 expect(recovered.snapshot('assistant',q.taskId).runs).toHaveLength(2)
})

it('T11: reads only the explicit question/child pair without writes and requires original unknown usage reconciliation',()=>{
 const {runtime:r,db,request,claim}=pendingChildWait()
 const {sessionId,taskId,questionId,dependsOnTaskId,expectedChildRunId}=request
 const select={sessionId,taskId,questionId,dependsOnTaskId,expectedChildRunId}
 const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n)
 expect(()=>r.previewChildWait(select)).toThrow()
 r.endAssignment(claim)
 const before=changes(),seed=r.previewChildWait(select)
 expect({...seed,answer:request.answer,requestKey:request.requestKey}).toEqual(request)
 expect(changes()).toBe(before)
 const child=r.claimNext()!,selection=crypto.randomUUID(),wire=crypto.randomUUID()
 expect(child.runId).toBe(expectedChildRunId)
 db.writeTx(d=>{
  d.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(selection,child.executionSessionId,1,1,child.taskId,1,1,1,'digest','[]','selected',null,1)
  d.prepare("INSERT INTO rsi_wire_attempts VALUES(?,?,1,NULL,'fixture','model','digest',100,10,100,10000,'admitted',NULL,1)").run(wire,selection)
  r.reserveWireIn(d,child,wire,200)
 })
 r.settleWire(wire,{state:'unknown'})
 expect(()=>r.previewChildWait(select)).toThrow('runtime_child_wait_stale')
 expect(()=>r.answerWaitingForChild(request)).toThrow('runtime_child_wait_stale')
 expect(r.questions(sessionId,taskId)[0]?.state).toBe('pending')
 r.settleWire(wire,{state:'known',usage:{tokens:11}})
 expect(r.answerWaitingForChild(request)).toMatchObject({duplicate:false,successorRunId:null})
})

it.each(['missing-acceptance','stale-approval','drift-before-wire'])('T11: refuses stale successor authority at the claim or final fence: %s',scenario=>{
 const {runtime:r,db,tasks,request:q,claim}=pendingChildWait()
 r.endAssignment(claim);r.answerWaitingForChild(q);tasks.control(q.taskId,'pause',1,'暂停父任务')
 const c=r.claimNext()!,ready=report(r,c,{kind:'ready',summary:'暂停期间得到成果'})
 r.endAssignment(c);r.accept({sessionId:'assistant',taskId:c.taskId,expectedRevision:1,expectedControlRevision:1,reportId:ready.resultId,requestKey:'accept-child'})
 tasks.control(q.taskId,'run',2,'恢复后需要重新决定')
 const proof=r.childReconfirmation('assistant',q.taskId)!
 const result=r.reconfirmChildWait({...proof,requestKey:'new-approval'})
 if(scenario==='drift-before-wire'){
  const fresh=r.claimNext()!
  expect(fresh.runId).toBe(result.successorRunId)
  db.writeTx(d=>d.prepare("UPDATE task_acceptances SET verified_output_sha256='bad'").run())
  expect(()=>r.reserveWire(fresh,'must-not-send',200)).toThrow('runtime_child_wait_stale')
  expect(r.budget(fresh).calls).toBe(0)
  return
 }
 if(scenario==='missing-acceptance')db.writeTx(d=>d.prepare("DELETE FROM task_acceptances WHERE task_id=?").run(c.taskId))
 else db.writeTx(d=>d.prepare("UPDATE run_owner_actions SET receipt_json='{}' WHERE kind='reconfirm_child'").run())
 expect(r.claimNext()).toBeUndefined()
 expect(r.snapshot('assistant',q.taskId).runs.find(s=>s.runId===result.successorRunId)?.state).toBe('interrupted')
 expect(db.readTx(d=>d.prepare("SELECT status_reason FROM tasks WHERE id=?").get(q.taskId)?.status_reason)).toBe('reconciliation_required')
})

describe('owner replies from the main timeline',()=>{
 function ask(f:ReturnType<typeof setup>,title:string,until?:number){
  const {taskId}=f.create(title),claim=f.runtime.claimNext()!
  const {questionIds}=report(f.runtime,claim,{kind:'waiting',summary:'等待范围',question:{prompt:'哪个节点？'},
   ...until?{waits:[{kind:'time' as const,targetRef:String(until),targetVersion:1}]}:{}})
  f.runtime.endAssignment(claim)
  return {taskId,questionId:questionIds[0]!,expectedVersion:1,expectedRevision:1,expectedControlRevision:1,kind:'answer' as const,quote:'205'}
 }
 function answer(f:ReturnType<typeof setup>,intent:ReturnType<typeof ask>,referenceTaskId?:string){
  const {inputId}=f.inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'205',...referenceTaskId?{referenceTaskId}:{}})
  return {sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId,intents:[intent]}]}
 }
 it('persists one owner answer and resumes the same task only after all waits, including across restart',()=>{
  const f=setup(),until=Date.now()+60000,intent=ask(f,'检查网络',until),q=answer(f,intent)
  expect(f.inbox.commit(q).results).toMatchObject([{kind:'answer',taskId:intent.taskId}])
  expect(f.inbox.commit(q).duplicate).toBe(true)
  expect(f.runtime.questions('assistant')).toMatchObject([{state:'answered',answer:'205'}])
  expect(f.runtime.claimNext()).toBeUndefined()
  f.closeStore()
  const handle=openStore(f.home,()=>{});cleanup.push(()=>handle.close())
  expect(new AssistantInbox(handle.db).commit(q).duplicate).toBe(true)
  const runtime=new TaskRuntime(handle.db,f.owner,()=>until+1)
  runtime.recover()
  runtime.advanceWaits();runtime.advanceWaits()
  expect(runtime.snapshot('assistant',intent.taskId).runs).toHaveLength(2)
  const successor=runtime.claimNext()!
  expect(successor.taskId).toBe(intent.taskId)
  expect(JSON.parse(successor.inputs[0]!.content).answers).toEqual([{question_id:intent.questionId,answer:'205'}])
  expect(handle.db.readTx(d=>d.prepare("SELECT count(*) AS n FROM run_owner_actions WHERE kind='answer'").get()?.n)).toBe(1)
 })
 it('clarifies ambiguous answers, respects a cited task and keeps its answer parked while paused',()=>{
  const f=setup(),a=ask(f,'A'),b=ask(f,'B')
  expect(f.inbox.commit(answer(f,a)).results).toMatchObject([{kind:'clarify'}])
  expect(f.runtime.questions('assistant').map(x=>x.state)).toEqual(['pending','pending'])
  f.tasks.control(a.taskId,'pause',1,'暂停')
  expect(()=>f.inbox.commit(answer(f,a,a.taskId))).toThrow('stale_task_revision')
  expect(()=>f.inbox.commit(answer(f,{...a,expectedControlRevision:2,questionId:b.questionId},a.taskId))).toThrow('stale_runtime_question')
  f.inbox.commit(answer(f,{...a,expectedControlRevision:2},a.taskId))
  expect(f.runtime.claimNext()).toBeUndefined()
  expect(f.runtime.questions('assistant',b.taskId)[0]!.state).toBe('pending')
  f.tasks.control(a.taskId,'run',2,'恢复')
  expect(f.runtime.claimNext()?.taskId).toBe(a.taskId)
 })
 it('rejects stale questions, fabricated answers and machine observations without waking a task',()=>{
  const f=setup(),a=ask(f,'A')
  expect(()=>f.inbox.commit(answer(f,{...a,expectedVersion:2}))).toThrow('stale_runtime_question')
  expect(()=>f.inbox.commit(answer(f,{...a,quote:'206'}))).toThrow('assistant_intent_span_mismatch')
  const expired=new AssistantInbox(f.db,()=>Date.now()+8*86400000)
  expect(()=>expired.commit(answer(f,a))).toThrow('stale_runtime_question')
  contextSource(f,a.taskId)
  const inputId=f.db.writeTx(d=>String(d.prepare("UPDATE assistant_inputs SET state='pending_route' WHERE input_id IN (SELECT input_id FROM source_input_origins) RETURNING input_id").get()!.input_id))
  const quote=f.inbox.pending('assistant').find(x=>x.inputId===inputId)!.content
  expect(()=>f.inbox.commit({sessionId:'assistant',requestKey:'machine',decisions:[{inputId,intents:[{...a,quote}]}]})).toThrow('source_observation_not_mandate')
  expect(f.runtime.questions('assistant')[0]!.state).toBe('pending')
  expect(f.runtime.claimNext()).toBeUndefined()
 })
})

it('binds a reference without assigning input and enforces its target for queries and changes',()=>{
 const f=setup(),a=f.create('任务 A'),b=f.create('任务 B')
 const {assistantInbox:inbox,router,routerContext}=createAssistantRuntime(f.db,f.owner)
 const sessionId='assistant',q={sessionId,clientMessageId:'reference-a',content:'进度如何？',referenceTaskId:a.taskId}
 expect(()=>inbox.admit({...q,taskId:b.taskId,expectedRevision:1,expectedControlRevision:1})).toThrow('invalid_assistant_input')
 expect(()=>inbox.admit({...q,referenceTaskId:'missing'})).toThrow('assistant_task_scope_denied')
 const {inputId,admissionId}=inbox.admit(q)
 expect(inbox.get(admissionId)).toMatchObject({inputId,referenceTaskId:a.taskId,state:'pending_route'})
 expect(inbox.pendingForRouter(sessionId)).toMatchObject([{inputId,referenceTaskId:a.taskId}])
 expect(()=>inbox.admit({...q,referenceTaskId:b.taskId})).toThrow('assistant_event_conflict')
 expect(()=>inbox.commit({sessionId,requestKey:'create',decisions:[{inputId,kind:'accept',title:'错误新建'}]})).toThrow('assistant_reference_mismatch')
 expect(()=>inbox.commit({sessionId,requestKey:'move',decisions:[{inputId,kind:'attach',taskId:b.taskId,expectedRevision:1,expectedControlRevision:1}]})).toThrow('assistant_reference_mismatch')
 const epoch=router.ensureEpoch({sourceSessionId:sessionId,modelRef:'fixture/model',policyRevision:1})
 const batch=router.beginBatch(epoch,{inputIds:[inputId],manifest:{inputs:[inbox.get(admissionId)]}})
 const lookup=(id:string)=>routerContext.search({sessionId,epochId:epoch.epochId,batchId:batch.batchId},{requestKey:'search-'+id,query:id}).snapshotId
 const right=lookup(a.taskId),wrong=lookup(b.taskId)
 const decision=(querySnapshotId:string)=>({sessionId,requestKey:batch.requestKey,decisions:[{inputId,kind:'query' as const,querySnapshotId}]})
 router.storeProposal(batch,JSON.stringify(decision(right)))
 expect(()=>inbox.commit(decision(wrong))).toThrow('assistant_reference_mismatch')
 expect(inbox.commit(decision(right)).results[0]!.kind).toBe('query')
 expect(inbox.timeline(sessionId).at(-1)!.content).toContain('任务 A')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_runs').get()?.n)).toBe(2)
 expect(f.db.readTx(d=>d.prepare('SELECT * FROM assistant_input_ownership WHERE input_id=?').get(inputId))).toBeUndefined()
})

describe('linked stop receipts',()=>{
 function stop(f:ReturnType<typeof setup>,taskId:string){
  const source=f.inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'先取消，告诉我实际查过没有',referenceTaskId:taskId})
  const q={sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:source.inputId,kind:'control' as const,taskId,controlIntent:'stop' as const,expectedRevision:1,expectedControlRevision:1}]}
  expect(f.inbox.commit(q).duplicate).toBe(false)
  expect(f.inbox.commit(q).duplicate).toBe(true)
  const replies=f.inbox.timeline('assistant').filter(x=>x.kind==='reply'&&x.inputId===source.inputId)
  expect(replies).toHaveLength(1)
  expect(replies[0]!.content).toContain('仅停止了本地推进，未发送远端取消。')
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_transport_attempts').get()?.n)).toBe(0)
  return replies[0]!.content
 }
 function recorded(f:ReturnType<typeof setup>,inputId:string,status:string,unknown:number){
  f.db.writeTx(d=>{
   d.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,created_at,updated_at) VALUES('local','fixture','stdio','{}',1,1)").run()
   const trigger=d.prepare('SELECT trigger_id FROM assistant_inputs WHERE input_id=?').get(inputId)!.trigger_id
   const key='assistant-bench-info:'+gatewayHash({sessionId:'assistant',inputId:trigger})
   d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,native_call_id,outcome_unknown,archive_rel_path)
    VALUES(?,'local','bench_info','assistant','{}',?,1,1,?,?,'test-receipt')`).run(crypto.randomUUID(),status,key,unknown)
  })
 }
 it('does not infer never sent or borrow a sibling query receipt',()=>{
  const f=setup(),other=f.create(),mine=f.create()
  recorded(f,other.inputId,'ok',0)
  expect(stop(f,mine.taskId)).toContain('未发现该任务的设备查询回执，无法确认是否已发出。')
 })
 it.each([['ok',0,'该任务曾收到 DCU 查询回执。'],['timeout',1,'该任务的 DCU 查询结果未确认'],['error',0,'该任务的 DCU 查询没有可确认的结果']] as const)('distinguishes %s DCU records', (state,unknown,label)=>{
  const f=setup(),t=f.create()
  recorded(f,t.inputId,state,unknown)
  expect(stop(f,t.taskId)).toContain(label)
 })
 it('does not treat a shared trigger as authority to name either sibling as the reader',()=>{
  const f=setup(),content='核对主机；核对设备',sessionId='assistant'
  const a=f.inbox.admit({sessionId,clientMessageId:crypto.randomUUID(),content})
  const r=f.inbox.commit({sessionId,requestKey:'two',decisions:[{inputId:a.inputId,intents:
   content.split('；').map(quote=>({kind:'accept' as const,quote,title:quote}))}]})
  recorded(f,a.inputId,'ok',0)
  expect(stop(f,r.results[1]!.taskId!)).toContain('未发现该任务的设备查询回执')
 })
 it('does not conflate a previous unknown operation with a remote cancellation',()=>{
  const f=setup(),t=f.create()
  f.db.writeTx(d=>d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
   VALUES('op','benchmark_run',?,1,'fixture','orig','local','unknown',1,1)`).run(t.taskId))
  expect(stop(f,t.taskId)).toContain('该任务仍有待核对的操作，请按原请求核对。')
  expect(f.db.readTx(d=>d.prepare('SELECT request_key,effect_state FROM ops_operations').all())).toEqual([{request_key:'orig',effect_state:'unknown'}])
 })
})

it('distinguishes a missing prerequisite from an actionable question and an execution failure',()=>{
 for(const kind of ['blocked','question','failed'] as const){
  const {runtime,create}=setup()
  create()
  const claim=runtime.claimNext()!
  expect(()=>runtime.storeResult(claim,'empty-wait',{kind:'waiting',summary:'等待'})).toThrow('runtime_wait_required')
  const result=report(runtime,claim,kind==='question'?{kind:'blocked',summary:'缺少目标',question:{prompt:'目标是什么？'}}:{kind,summary:'无法继续'})
  expect(result.state).toBe(kind==='question'?'waiting':kind==='blocked'?'interrupted':'failed')
  expect(result.questionIds).toHaveLength(kind==='question'?1:0)
  const view=runtime.snapshot('assistant',claim.taskId)
  expect(view.reports[0]).toMatchObject({runId:claim.runId,kind:kind==='question'?'waiting':kind,staleReason:null})
  expect(view.task.status).toBe(kind==='question'?'waiting_user':'interrupted')
 }
})
