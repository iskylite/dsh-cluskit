import {afterEach,describe,expect,it} from 'vitest'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {RouterContext,querySnapshotReply,type RouterContextScope,type RouterReadRef} from '../packages/plugin-ops-store/src/router-context.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'

const closes:(()=>void)[]=[]
afterEach(()=>{for(const close of closes.splice(0).reverse())close()})
const hash=(text:string)=>createHash('sha256').update(text).digest('hex')
function setup(history=0){
 const db=new OpsDatabase(':memory:',true);closes.push(()=>db.close())
 db.writeTx(d=>d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const inbox=new AssistantInbox(db),tasks=new TaskControl(db),context=new RouterContext(db)
 for(let index=0;index<history;index++){
  const item=inbox.admit({sessionId:'assistant',clientMessageId:'recent-'+index,content:'交流'+index+'：'+('🙂长原文'.repeat(800))})
  inbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:item.inputId,kind:'reply',reply:'已答 '+index}]})
 }
 const admitted=inbox.admit({sessionId:'assistant',clientMessageId:'batch-original',content:'完整原文；不可用协调摘要替代：'+('原🙂'.repeat(1000))})
 const attempt=inbox.beginRoute('assistant',[admitted.inputId],'fixture/router',0,{inputId:admitted.inputId,content:'完整冻结的批次输入'})
 const scope:RouterContextScope={sessionId:'assistant',epochId:'epoch-'+randomUUID(),batchId:attempt.batchId}
 db.writeTx(d=>{
  d.prepare("INSERT INTO router_epochs(epoch_id,source_session_id,execution_session_id,owner_epoch,fence,generation,policy_revision,model_ref,state,created_at) VALUES(?,'assistant',?,'test-owner',1,1,0,'fixture/router','active',1)").run(scope.epochId,'router-'+randomUUID())
  const content=JSON.stringify({original:admitted.inputId,content:'完整冻结的批次输入'})
  d.prepare("INSERT INTO router_epoch_batches(epoch_id,batch_id,message_id,content,content_hash,state,created_at) VALUES(?,?,?,?,?,'pending',1)").run(scope.epochId,scope.batchId,randomUUID(),content,hash(content))
 })
 const create=(title:string,requirements=title)=>{
  const receipt=inbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content:requirements})
  const committed=inbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:receipt.inputId,kind:'accept',title}]})
  return {taskId:committed.results[0]!.taskId!,receipt}
 }
 return {db,inbox,tasks,context,scope,create,admitted}
}
function fixtureEvidence(db:OpsDatabase,taskId:string){
 const reportId='report-'+randomUUID(),questionId='question-'+randomUUID(),objectId='object-'+randomUUID(),operationId='op-'+randomUUID()
 db.writeTx(d=>{
  const run=d.prepare('SELECT run_id FROM task_runs WHERE task_id=? LIMIT 1').get(taskId)!,assignment='assignment-'+randomUUID(),group='group-'+randomUUID(),wait='wait-'+randomUUID()
  d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES(?,?,?,'fixture',?,1,'ended',1,2)").run(assignment,run.run_id!,taskId,'worker-'+randomUUID())
  const report=JSON.stringify({kind:'ready',summary:'源内真实落库的报告摘要',evidenceRefs:['local:observation-1']})
  d.prepare("INSERT INTO run_results(result_id,assignment_id,request_key,kind,body_json,body_hash,input_watermark,stored_at,applied_at,stale_reason) VALUES(?,?,?,'ready',?,?,1,2,2,NULL)").run(reportId,assignment,randomUUID(),report,hash(report))
  d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,join_mode,success_stage,failure_stage,timeout_stage) VALUES(?,?,'all','resume','blocked','blocked')").run(group,run.run_id!)
  d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,state) VALUES(?,?,'user_input',?,1,'open')").run(wait,group,questionId)
  d.prepare("INSERT INTO run_questions(question_id,run_id,wait_id,task_id,contract_revision,control_revision,generation,prompt,options_json,state) VALUES(?,?,?,?,1,1,1,'选择报告格式','[\"表格\",\"文本\"]','pending')").run(questionId,run.run_id!,wait,taskId)
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES(?,'node','获准节点','pending_review',1,1)").run(objectId)
  d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES(?,?,?,'fixture',1,1,1)").run(randomUUID(),taskId,objectId)
  d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES(?,'publication',?,1,'provider-ref',?,'digest','completed',1,1)").run(operationId,taskId,randomUUID())
 })
 return {reportId,questionId,objectId,operationId}
}

describe('bounded, source-scoped Router recall and immutable QuerySnapshots',()=>{
 it('presents verified names, pending questions and page boundaries without internal references',()=>{
  const {context,scope,create,db,tasks}=setup()
  const reply=(id:string)=>querySnapshotReply(context.validate(scope,id))
  const first=create('跨日巡检'),second=create('跨日巡检')
  tasks.control(first.taskId,'pause',1,'pause')
  fixtureEvidence(db,second.taskId)
  db.writeTx(d=>d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required' WHERE id=?").run(second.taskId))
  const list=context.search(scope,{requestKey:'list',query:'巡检'})
  expect(reply(list.snapshotId)).toBe('1. 「跨日巡检」已暂停\n2. 「跨日巡检」等待答复，选择报告格式')
  const page=context.search(scope,{requestKey:'paged',query:'巡检',limit:1})
  expect(reply(page.snapshotId)).toContain('还有更多匹配任务')
  const last=context.search(scope,{requestKey:'paged2',query:'巡检',limit:1,cursor:page.nextCursor!})
  expect(reply(last.snapshotId)).toContain('本页')
  expect(reply(context.search(scope,{requestKey:'none',query:'无关'}).snapshotId)).toBe('没有找到匹配的任务。')
  const root=context.read(scope,{requestKey:'task',ref:{kind:'task',id:second.taskId}})
  expect(reply(root.snapshotId)).toBe('「跨日巡检」等待答复，选择报告格式')
  const report=context.read(scope,{requestKey:'report',ref:root.links.find(link=>link.relation==='report')!.ref})
  expect(reply(report.snapshotId)).toBe('历史报告摘要：源内真实落库的报告摘要')
  db.writeTx(d=>d.prepare("UPDATE tasks SET status_reason='acceptance_required' WHERE id=?").run(second.taskId))
  expect(()=>reply(list.snapshotId)).toThrow('router_reference_drift')
  expect(()=>reply(root.snapshotId)).toThrow('router_reference_drift')
  expect(reply(context.search(scope,{requestKey:'fresh',query:second.taskId}).snapshotId)).toBe('「跨日巡检」待验收')
 })

 it('lists cross-day tasks and status subsets without relying on titles or dropping same-name pages',()=>{
  const {db,context,scope,tasks}=setup()
  const ids=Array.from({length:22},()=>tasks.createTask('assistant','同名'))
  const other=tasks.createTask('private','同名')
  db.writeTx(d=>{
   d.prepare("UPDATE tasks SET created_at=1,updated_at=1 WHERE id=?").run(ids[0]!)
   for(const id of [ids[0]!,ids[21]!,other])d.prepare("UPDATE tasks SET status='waiting_user',status_reason='acceptance_required' WHERE id=?").run(id)
   d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(ids[16]!)
  })
  const first=context.search(scope,{requestKey:'all',filter:'all'})
  expect(first.matchedBy).toBe('filter')
  const second=context.search(scope,{requestKey:'more',filter:'all',cursor:first.nextCursor!})
  expect([...first.items,...second.items].map(item=>item.taskId)).toEqual(ids)
  expect(()=>context.search(scope,{requestKey:'wrong-filter',filter:'waiting_user',cursor:first.nextCursor!})).toThrow('invalid_router_context_cursor')
  const waiting=context.search(scope,{requestKey:'waiting',filter:'waiting_user'})
  expect(waiting.items.map(item=>item.taskId)).toEqual([ids[0],ids[16],ids[21]])
  const acceptance=context.search(scope,{requestKey:'acceptance',filter:'acceptance_required'})
  expect(acceptance.items.map(item=>item.taskId)).toEqual([ids[0],ids[21]])
  expect(querySnapshotReply(context.validate(scope,acceptance.snapshotId))).toBe('1. 「同名」待验收\n2. 「同名」待验收')
  const excluded=context.search(scope,{requestKey:'active-id',filter:'waiting_user',query:ids[1]!})
  expect(excluded.items).toEqual([])
  db.writeTx(d=>d.prepare("UPDATE tasks SET status='waiting_user',status_reason='acceptance_required' WHERE id=?").run(ids[1]!))
  expect(()=>context.validate(scope,acceptance.snapshotId)).toThrow('router_reference_drift')
  expect(()=>context.validate(scope,excluded.snapshotId)).toThrow('router_reference_drift')
 })

 it('finds an explicit old Task ID first, paginates title search up to 16, and never includes another source',()=>{
  const {tasks,context,scope}=setup(),ids=Array.from({length:35},(_,index)=>tasks.createTask('assistant','history '+index))
  const privateTask=tasks.createTask('private-source','history private credential marker')
  const exact=context.search(scope,{requestKey:'explicit',query:ids[0]!})
  expect(exact.matchedBy).toBe('id');expect(exact.items.map(item=>item.taskId)).toEqual([ids[0]])
  const first=context.search(scope,{requestKey:'page1',query:'history',limit:16})
  const second=context.search(scope,{requestKey:'page2',query:'history',cursor:first.nextCursor!,limit:16})
  const third=context.search(scope,{requestKey:'page3',query:'history',cursor:second.nextCursor!,limit:16})
  expect([first.items.length,second.items.length,third.items.length]).toEqual([16,16,3])
  expect(new Set([...first.items,...second.items,...third.items].map(item=>item.taskId))).toEqual(new Set(ids))
  expect(context.search(scope,{requestKey:'private-id',query:privateTask}).items).toEqual([])
  expect(()=>context.read(scope,{requestKey:'private-read',ref:{kind:'task',id:privateTask}})).toThrow('router_context_not_available')
  expect(()=>context.search(scope,{requestKey:'bad-cursor',query:'different',cursor:first.nextCursor!})).toThrow('invalid_router_context_cursor')
  expect(()=>context.search(scope,{requestKey:'too-many',query:'history',limit:17})).toThrow('invalid_router_context_request')
 })

 it('persists idempotent snapshots, rejects changed parameters and SQLite mutation/replacement, and deterministically projects only saved results',()=>{
  const {db,context,scope,tasks}=setup();tasks.createTask('assistant','owned task')
  const result=context.search(scope,{requestKey:'stable',query:'owned'})
  expect(context.search(scope,{requestKey:'stable',query:'owned'})).toEqual(result)
  expect(()=>context.search(scope,{requestKey:'stable',query:'other'})).toThrow('request_key_conflict')
  const snapshot=context.validate(scope,result.snapshotId)
  expect(snapshot.result).toEqual(result)
  expect(querySnapshotReply(snapshot)).toBe('「owned task」待处理')
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM router_query_snapshots').get()!.n)).toBe(1)
  expect(()=>db.writeTx(d=>d.prepare("UPDATE router_query_snapshots SET result_json='{}' WHERE snapshot_id=?").run(result.snapshotId))).toThrow('immutable_router_query')
  expect(()=>db.writeTx(d=>d.prepare('DELETE FROM router_query_snapshots WHERE snapshot_id=?').run(result.snapshotId))).toThrow('retained_router_query')
  expect(()=>db.writeTx(d=>d.prepare('INSERT OR REPLACE INTO router_query_snapshots SELECT * FROM router_query_snapshots WHERE snapshot_id=?').run(result.snapshotId))).toThrow('immutable_router_query')
  expect(db.readTx(d=>context.validateIn(d,scope,result.snapshotId))).toEqual(snapshot)
 })

 it('uses actual epoch/batch/source/generation bindings instead of trusting a caller supplied scope',()=>{
  const {db,context,scope,tasks}=setup();tasks.createTask('assistant','owned task')
  const result=context.search(scope,{requestKey:'valid',query:'owned'})
  expect(()=>context.search({...scope,sessionId:'other'},{requestKey:'bad-source',query:'owned'})).toThrow('assistant_scope_denied')
  expect(()=>context.validate({...scope,batchId:'invented-batch'},result.snapshotId)).toThrow('router_context_scope_denied')
  expect(()=>context.validate({...scope,epochId:'invented-epoch'},result.snapshotId)).toThrow('router_context_scope_denied')
  db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1 WHERE singleton=1').run())
  expect(()=>context.validate(scope,result.snapshotId)).toThrow('router_context_generation_changed')
 })

 it('pages complete Unicode text at UTF-8 boundaries with a stable original hash and length',()=>{
  const {context,scope,create}=setup(),content='汉🙂\n'.repeat(1200),task=create('Unicode contract',content)
  let page=context.read(scope,{requestKey:'read-0',ref:{kind:'task',id:task.taskId},limit:8192}),text=page.text,index=1
  const sha=page.sha256,total=page.totalBytes
  expect(page.complete).toBe(false)
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192)
  while(!page.complete){
   page=context.read(scope,{requestKey:'read-'+index++,ref:page.ref,offset:page.nextOffset,limit:8192})
   expect(page.sha256).toBe(sha);expect(page.totalBytes).toBe(total);expect(page.text).not.toContain('�')
   expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192)
   text+=page.text
  }
  expect(Buffer.byteLength(text)).toBe(total);expect(hash(text)).toBe(sha)
  expect((JSON.parse(text) as {requirements:string}).requirements).toBe(content)
  const inside=Buffer.from(text).indexOf(Buffer.from('汉'))+1
  expect(()=>context.read(scope,{requestKey:'bad-byte-offset',ref:page.ref,offset:inside})).toThrow('invalid_router_context_offset')
 })

 it('returns TaskContract, latest Report/Question, original Trigger/Thread and scoped Object/Operation next hops',()=>{
  const {db,context,scope,create}=setup(),task=create('逐跳证据'),evidence=fixtureEvidence(db,task.taskId)
  const root=context.read(scope,{requestKey:'task',ref:{kind:'task',id:task.taskId}})
  expect(root.links.map(link=>link.relation)).toEqual(expect.arrayContaining(['contract','report','question','trigger','operation','object']))
  const contract=context.read(scope,{requestKey:'contract',ref:root.links.find(link=>link.relation==='contract')!.ref})
  expect(contract.sha256).toBe(db.readTx(d=>d.prepare('SELECT content_digest FROM task_revisions WHERE task_id=? AND revision=1').get(task.taskId)!.content_digest))
  const report=context.read(scope,{requestKey:'report',ref:root.links.find(link=>link.relation==='report')!.ref})
  expect(report.text).toContain('源内真实落库的报告摘要')
  expect(report.sha256).toBe(db.readTx(d=>d.prepare('SELECT body_hash FROM run_results WHERE result_id=?').get(evidence.reportId)!.body_hash))
  const question=context.read(scope,{requestKey:'question',ref:root.links.find(link=>link.relation==='question')!.ref})
  expect(question.text).toContain('选择报告格式')
  const original=context.read(scope,{requestKey:'trigger',ref:root.links.find(link=>link.relation==='trigger')!.ref})
  expect(original.text).toContain('逐跳证据');expect(original.links[0]!.ref.kind).toBe('thread')
  const operation=context.read(scope,{requestKey:'operation',ref:root.links.find(link=>link.relation==='operation')!.ref})
  expect(operation.text).toContain(evidence.operationId);expect(operation.text).not.toContain('params_json')
  const object=context.read(scope,{requestKey:'object',ref:operation.links.find(link=>link.relation==='object')!.ref})
  expect(object.text).toContain('获准节点')
  expect(()=>context.read(scope,{requestKey:'bare-object',ref:{kind:'object',id:evidence.objectId,taskId:task.taskId}})).toThrow('router_context_scope_denied')
 })

 it('requires durable parent references and refuses forged hop depths or expansion beyond four',()=>{
  const {context,scope,create}=setup(),task=create('图深度')
  const root=context.read(scope,{requestKey:'root',ref:{kind:'task',id:task.taskId}})
  let ref=root.links.find(link=>link.relation==='trigger')!.ref
  let last=root
  for(let depth=1;depth<=4;depth++){
   last=context.read(scope,{requestKey:'depth-'+depth,ref})
   expect(last.ref.depth).toBe(depth)
   if(depth<4)ref=last.links.find(link=>link.ref.kind===(depth%2?'thread':'trigger'))!.ref
  }
  expect(last.links).toEqual([]);expect(last.linksTruncated).toBe(true)
  expect(()=>context.read(scope,{requestKey:'forged-depth',ref:{...last.ref,depth:0}})).toThrow('router_context_depth_changed')
  expect(()=>context.read(scope,{requestKey:'invented-parent',ref:{kind:'question',id:'foreign',viaSnapshotId:root.snapshotId,depth:1}})).toThrow('router_context_scope_denied')
 })

 it('rejects task control/contract drift and object version drift before a saved query can be committed',()=>{
  const first=setup(),task=first.create('控制版本')
  const query=first.context.search(first.scope,{requestKey:'before-pause',query:task.taskId})
  first.tasks.control(task.taskId,'pause',1,'owner pause')
  expect(()=>first.context.validate(first.scope,query.snapshotId)).toThrow('router_reference_drift')
  const second=setup(),target=second.create('对象版本'),evidence=fixtureEvidence(second.db,target.taskId)
  const object=second.context.read(second.scope,{requestKey:'linked',ref:{kind:'task',id:target.taskId}})
  second.db.writeTx(d=>d.prepare('UPDATE ops_assets SET revision=revision+1 WHERE object_ref=?').run(evidence.objectId))
  expect(()=>second.context.validate(second.scope,object.snapshotId)).toThrow('router_reference_drift')
 })

 it('rejects a previously empty search after the public TaskControl API creates a matching task',()=>{
  const {tasks,context,scope}=setup(),result=context.search(scope,{requestKey:'empty-before-create',query:'newly created target'})
  expect(result.items).toEqual([])
  tasks.createTask('assistant','newly created target')
  expect(()=>context.validate(scope,result.snapshotId)).toThrow('router_reference_drift')
  expect(()=>context.search(scope,{requestKey:'empty-before-create',query:'newly created target'})).toThrow('router_reference_drift')
 })

 it('rejects added search members before the first continuation boundary',()=>{
  const {tasks,context,scope}=setup();tasks.createTask('assistant','membership first')
  const result=context.search(scope,{requestKey:'single-before-create',query:'membership',limit:2})
  expect(result.items).toHaveLength(1);expect(result.nextCursor).toBeUndefined()
  tasks.createTask('assistant','membership second')
  expect(()=>context.validate(scope,result.snapshotId)).toThrow('router_reference_drift')
 })

 it.each(['renamed away','renamed into the query'] as const)('rejects a continuation member %s even when that member was outside the returned refs',change=>{
  const {db,tasks,context,scope}=setup(),first=tasks.createTask('assistant','page-members first')
  const continuation=tasks.createTask('assistant',change==='renamed into the query'?'unrelated title':'page-members continuation')
  const result=context.search(scope,{requestKey:'before-member-change',query:'page-members',limit:1})
  expect(result.items.map(item=>item.taskId)).toEqual([first])
  expect(result.nextCursor!==undefined).toBe(change!=='renamed into the query')
  // Fault injection changes only an unreturned match, whose bytes were never
  // pinned in result.refs. Validation must recheck the bounded query page.
  db.writeTx(d=>{
   d.prepare('UPDATE tasks SET title=? WHERE id=?').run(change==='renamed away'?'unrelated renamed title':'page-members newly matching',continuation)
  })
  expect(()=>context.validate(scope,result.snapshotId)).toThrow('router_reference_drift')
 })

 it('retains an owned continuation and its immutable ownership without corrupting the saved query',()=>{
  const {db,tasks,context,scope}=setup(),first=tasks.createTask('assistant','retained-member first'),continuation=tasks.createTask('assistant','retained-member continuation')
  const result=context.search(scope,{requestKey:'retained-page',query:'retained-member',limit:1})
  expect(result.items.map(item=>item.taskId)).toEqual([first]);expect(result.nextCursor).toBeDefined()
  expect(()=>db.writeTx(d=>d.prepare('DELETE FROM tasks WHERE id=?').run(continuation))).toThrow('FOREIGN KEY constraint failed')
  expect(()=>db.writeTx(d=>d.prepare('DELETE FROM assistant_task_owners WHERE task_id=?').run(continuation))).toThrow('retained_assistant_object_owner')
  expect(context.validate(scope,result.snapshotId).result).toEqual(result)
 })

 it('validates a stable first page but refuses a later page whose membership grew after capture',()=>{
  const {tasks,context,scope}=setup();tasks.createTask('assistant','cursor-members first');tasks.createTask('assistant','cursor-members second')
  const first=context.search(scope,{requestKey:'cursor-first',query:'cursor-members',limit:1})
  const second=context.search(scope,{requestKey:'cursor-second',query:'cursor-members',limit:1,cursor:first.nextCursor!})
  expect(second.nextCursor).toBeUndefined()
  tasks.createTask('assistant','cursor-members third')
  expect(context.validate(scope,first.snapshotId).result).toEqual(first)
  expect(()=>context.validate(scope,second.snapshotId)).toThrow('router_reference_drift')
 })

 it('does not invalidate a search for unrelated task changes or matching titles in another source',()=>{
  const {tasks,context,scope}=setup(),target=tasks.createTask('assistant','stable-members target'),other=tasks.createTask('assistant','another unrelated Task')
  const result=context.search(scope,{requestKey:'stable-members',query:'stable-members'})
  tasks.control(other,'pause',1,'unrelated public control')
  tasks.createTask('assistant','another unrelated addition');tasks.createTask('private-source','stable-members private title')
  expect(context.validate(scope,result.snapshotId).result).toEqual(result)
  expect(context.search(scope,{requestKey:'stable-members',query:'stable-members'}).items.map(item=>item.taskId)).toEqual([target])
 })

 it('persists an eight-call batch ceiling across service recreation without charging an idempotent retry twice',()=>{
  const {db,context,scope}=setup()
  for(let index=0;index<8;index++)context.search(scope,{requestKey:'call-'+index,query:'no matching task '+index})
  const restarted=new RouterContext({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)})
  expect(restarted.search(scope,{requestKey:'call-0',query:'no matching task 0'}).items).toEqual([])
  expect(()=>restarted.search(scope,{requestKey:'call-9',query:'another'})).toThrow('router_context_budget_exhausted')
  expect(db.readTx(d=>d.prepare('SELECT count(*) n,sum(result_bytes) bytes FROM router_query_snapshots').get())).toMatchObject({n:8})
  expect(Number(db.readTx(d=>d.prepare('SELECT sum(result_bytes) n FROM router_query_snapshots').get()!.n))).toBeLessThanOrEqual(65536)
 })

 it('bounds recent conversation and checkpoint summary, gives explicit continuation references, and never replaces the frozen batch original',()=>{
  const {db,inbox,context,scope}=setup(8)
  const late=inbox.admit({sessionId:'assistant',clientMessageId:'late',content:'后来先处理的输入'})
  inbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:late.inputId,kind:'reply',reply:'后来先给出的回复'}]})
  const summary='协调摘要🙂'.repeat(300),body=JSON.stringify({summary,unresolvedQuestions:['question-ref']})
  db.writeTx(d=>d.prepare("INSERT INTO router_checkpoints VALUES(?,?,'rotation',?,?,100,100)").run('checkpoint-1',scope.epochId,body,hash(body)))
  const before=db.readTx(d=>d.prepare('SELECT content,content_hash FROM router_epoch_batches WHERE batch_id=?').get(scope.batchId))
  const view=context.overview(scope,{requestKey:'overview',summary})
  expect(view.recent.map(item=>item.text.slice(0,4))).toEqual(['交流5：','已答 5','交流6：','已答 6','交流7：','已答 7'])
  expect(view.recent).toHaveLength(6);expect(view.recent.some(item=>item.truncated)).toBe(true)
  expect(view.recent.every(item=>Array.from(item.text).length<=1200)).toBe(true)
  expect(Buffer.byteLength(view.coordinationSummary)).toBeLessThanOrEqual(8192)
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(8192)
  expect(view.summaryRef?.kind).toBe('checkpoint')
  const continuation=context.read(scope,{requestKey:'recent-full',ref:view.recent[0]!.ref,limit:256})
  expect(continuation.totalBytes).toBeGreaterThan(Buffer.byteLength(view.recent[0]!.text))
  expect(()=>context.overview(scope,{requestKey:'invented-summary',summary:'模型自由编写的未落库事实'})).toThrow('router_context_summary_not_bound')
  expect(db.readTx(d=>d.prepare('SELECT content,content_hash FROM router_epoch_batches WHERE batch_id=?').get(scope.batchId))).toEqual(before)
 })

 it('cannot read material files, credential tables or arbitrary reference kinds',()=>{
  const {db,tasks,context,scope}=setup(),privateTask=tasks.createTask('private-source','do not disclose private title')
  db.writeTx(d=>d.prepare("INSERT INTO materials VALUES('private-material','private-source','/private/credential-file','text/plain',100,?,1)").run('f'.repeat(64)))
  expect(context.search(scope,{requestKey:'private-title',query:'do not disclose'}).items).toEqual([])
  expect(()=>context.read(scope,{requestKey:'material',ref:{kind:'material',id:'private-material'} as unknown as RouterReadRef})).toThrow('invalid_router_context_reference')
  expect(()=>context.read(scope,{requestKey:'file',ref:{kind:'file',id:'/private/credential-file'} as unknown as RouterReadRef})).toThrow('invalid_router_context_reference')
  expect(()=>context.read(scope,{requestKey:'private-contract',ref:{kind:'contract',id:privateTask+'@1',taskId:privateTask}})).toThrow('router_context_scope_denied')
  expect(JSON.stringify(context.overview(scope,{requestKey:'safe-overview'}))).not.toContain('/private/credential-file')
 })

 it('validates and applies a stored query after real cognition-owner handoff without reopening the historical epoch or producing another query',()=>{
  const {db,inbox,tasks,context}=setup(),taskId=tasks.createTask('assistant','历史查询对象')
  db.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','staged_routing','fixture/router','fixture/worker',1,1,1)").run())
  const home=mkdtempSync(join(tmpdir(),'router-query-owner-'));mkdirSync(join(home,'cluskit'),{mode:0o700})
  closes.push(()=>rmSync(home,{recursive:true,force:true}))
  const firstOwner=acquireRuntimeOwner(home,'embedded');closes.push(()=>firstOwner.close())
  const first=new RouterState(db,firstOwner,Date.now,(d,scope,id)=>context.validateIn(d,scope,id))
  const epoch=first.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/router',policyRevision:1})
  const admitted=inbox.admit({sessionId:'assistant',clientMessageId:'recover-query',content:'查询历史任务状态'})
  const batch=first.beginBatch(epoch,{inputIds:[admitted.inputId],manifest:{inputId:admitted.inputId,original:'查询历史任务状态'}})
  const scope={sessionId:'assistant',epochId:epoch.epochId,batchId:batch.batchId}
  const query=context.search(scope,{requestKey:'query-once',query:taskId})
  const command={sessionId:'assistant',requestKey:batch.requestKey,decisions:[{inputId:admitted.inputId,kind:'query' as const,querySnapshotId:query.snapshotId}]}
  expect(first.storeProposal(batch,JSON.stringify(command))).toMatchObject({stale:false})
  firstOwner.close()
  const nextOwner=acquireRuntimeOwner(home,'embedded');closes.push(()=>nextOwner.close())
  const next=new RouterState(db,nextOwner,Date.now,(d,scope,id)=>context.validateIn(d,scope,id))
  next.recover()
  expect(db.readTx(d=>d.prepare('SELECT state FROM router_epochs WHERE epoch_id=?').get(epoch.epochId)?.state)).toBe('interrupted')
  const restored=context.validate(scope,query.snapshotId)
  expect(restored.result).toEqual(query)
  expect(()=>context.search(scope,{requestKey:'cannot-revive',query:taskId})).toThrow('router_context_scope_denied')
  const consumer=new AssistantInbox(db,Date.now,(d,{snapshotId})=>({reply:querySnapshotReply(context.validateIn(d,scope,snapshotId))}))
  const receipt=consumer.commit(command)
  expect(receipt.results).toEqual([expect.objectContaining({inputId:admitted.inputId,kind:'query'})])
  expect(consumer.commit(command)).toMatchObject({duplicate:true})
  expect(consumer.timeline('assistant').some(item=>item.kind==='reply'&&item.content===querySnapshotReply(restored))).toBe(true)
  expect(db.readTx(d=>({snapshots:d.prepare('SELECT count(*) n FROM router_query_snapshots').get()!.n,wires:d.prepare('SELECT count(*) n FROM rsi_wire_attempts').get()!.n}))).toEqual({snapshots:1,wires:0})
  expect(db.readTx(d=>d.prepare('SELECT state FROM router_epochs WHERE epoch_id=?').get(epoch.epochId)?.state)).toBe('interrupted')
 })
})


it('retires an old checkpoint with pending references without erasing its evidence or ordinary projection',()=>{
 const {db,inbox,context,scope}=setup(1)
 const id=randomUUID(),legacy=JSON.stringify({kind:'router_checkpoint',questions:[{question_id:'parked-old-id',task_id:'old-task',version:1}]})
 db.writeTx(d=>d.prepare("INSERT INTO router_checkpoints VALUES(?,?,'batch_limit',?,?,100,100)").run(id,scope.epochId,legacy,hash(legacy)))
 const view=context.overview(scope,{requestKey:'safe-overview'})
 expect(view.coordinationSummary).toBe('')
 expect(view.summaryRef).toBeUndefined()
 expect(JSON.stringify(view)).not.toContain('parked-old-id')
 expect(view.recent.map(i=>i.text.slice(0,4))).toEqual(['交流0：','已答 0'])
 const next=inbox.admit({sessionId:'assistant',clientMessageId:'next-input',content:'下一条独立消息'})
 const newEpoch='fresh-'+randomUUID()
 db.writeTx(d=>{
  d.prepare("INSERT INTO router_epochs(epoch_id,source_session_id,execution_session_id,owner_epoch,fence,generation,policy_revision,model_ref,state,created_at) VALUES(?,'assistant',?,'test-owner',2,1,0,'fixture/router','closed',2)").run(newEpoch,'router-'+randomUUID())
 })
 expect(context.needsHistoryBoundary(newEpoch,next.inputId)).toBe(false)
 db.writeTx(d=>d.prepare('INSERT INTO router_carriers VALUES(?,?,?,?,?,?)').run(newEpoch,randomUUID(),id,legacy,hash(legacy),JSON.stringify({kind:'user'})))
 expect(context.needsHistoryBoundary(newEpoch,next.inputId)).toBe(true)
 expect(db.readTx(d=>d.prepare('SELECT body_json,body_hash FROM router_checkpoints WHERE checkpoint_id=?').get(id))).toEqual({body_json:legacy,body_hash:hash(legacy)})
})
