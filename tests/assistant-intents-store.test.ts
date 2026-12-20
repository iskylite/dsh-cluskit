import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox,validateAssistantFragments,type AssistantDecision,type AssistantIntentDecision} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {RouterContext,querySnapshotReply} from '../packages/plugin-ops-store/src/router-context.ts'
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
describe('pure Router fragment preflight',()=>{
 it('rejects a mismatched 113-character quote with span 0..92 and permits correction without a span',()=>{
  const content='a'.repeat(113)
  expect(()=>validateAssistantFragments(content,[{kind:'accept',quote:content,span:{start:0,end:92},title:'task'}])).toThrow('assistant_intent_span_mismatch')
  expect(validateAssistantFragments(content,[{kind:'accept',quote:content,title:'task'}]).map(({start,end})=>({start,end}))).toEqual([{start:0,end:113}])
 })
 it('sorts returned fragments without mutating frozen proposals and does no Task/version preflight',()=>{
  const first=Object.freeze({kind:'accept' as const,quote:'事项A',taskId:'not-a-real-task',expectedControlRevision:999}),second=Object.freeze({kind:'ignore' as const,quote:'事项B'})
  const proposals=Object.freeze([second,first])
  expect(validateAssistantFragments('事项A；事项B',proposals).map(x=>x.proposal)).toEqual([first,second])
  expect(proposals).toEqual([second,first])
 })
 it('uses UTF-16 offsets and never splits an emoji surrogate pair',()=>{
  expect(validateAssistantFragments('前😀后',[{kind:'accept',quote:'前😀后',span:{start:0,end:4}}])[0]!.end).toBe(4)
  expect(()=>validateAssistantFragments('😀',[{kind:'accept',quote:'\ud83d',span:{start:0,end:1}},{kind:'accept',quote:'\ude00',span:{start:1,end:2}}])).toThrow('assistant_intent_span_mismatch')
 })
 it('retains exact coverage, overlap and ambiguous-quote rejection before any business submission',()=>{
  expect(()=>validateAssistantFragments('A重要B',[{kind:'accept',quote:'A'},{kind:'accept',quote:'B'}])).toThrow('assistant_intent_coverage')
  expect(()=>validateAssistantFragments('ABC',[{kind:'accept',quote:'AB'},{kind:'accept',quote:'BC'}])).toThrow('assistant_intent_coverage')
  expect(()=>validateAssistantFragments('A A',[{kind:'accept',quote:'A'}])).toThrow('assistant_intent_span_mismatch')
  expect(()=>validateAssistantFragments('A',[{kind:'accept',quote:'A',span:{start:0,end:Infinity}}])).toThrow('assistant_intent_span_mismatch')
 })
 it('bounds the fragment count independently from database or model availability',()=>{
  expect(()=>validateAssistantFragments('A',[])).toThrow('assistant_intent_limit')
  expect(()=>validateAssistantFragments('A',Array.from({length:17},()=>({kind:'accept',quote:'A'}) as AssistantIntentDecision))).toThrow('assistant_intent_limit')
 })
})
function setup(){
 const home=mkdtempSync(join(tmpdir(),'assistant-intents-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{});cleanup.push(()=>store.close());const owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close())
 const db=store.db,context=new RouterContext(db),router=new RouterState(db,owner,Date.now,(d,scope,snapshotId)=>context.validateIn(d,scope,snapshotId))
 const inbox=new AssistantInbox(db,Date.now,(d,q)=>{const row=d.prepare('SELECT epoch_id,batch_id FROM router_query_snapshots WHERE snapshot_id=? AND session_id=?').get(q.snapshotId,q.sessionId);if(!row||d.prepare('SELECT request_key FROM assistant_route_batches WHERE batch_id=?').get(row.batch_id!)?.request_key!==q.requestKey)throw Error('router_query_scope_denied');return {reply:querySnapshotReply(context.validateIn(d,{sessionId:q.sessionId,epochId:String(row.epoch_id),batchId:String(row.batch_id)},q.snapshotId))}})
 db.writeTx(d=>{d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()})
 const admit=(content:string,materialIds:string[]=[])=>inbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content,materialIds})
 const commit=(decision:AssistantDecision,key:string=randomUUID())=>inbox.commit({sessionId:'assistant',requestKey:key,decisions:[decision]})
 const create=(content:string)=>{const a=admit(content);return commit({inputId:a.inputId,kind:'accept',title:content}).results[0]!.taskId!}
 const material=(id:string)=>db.writeTx(d=>d.prepare("INSERT INTO materials VALUES(?,'assistant',?,'text/plain',1,'digest',1)").run(id,id+'.txt'))
 return {home,db,inbox,context,router,admit,commit,create,material,runtime:new TaskRuntime(db,owner),tasks:new TaskControl(db)}
}
describe('stable multi-intent admission and atomic mixed decisions',()=>{
 it('partitions one original into immutable child inputs and gives each Task only its own quote and materials',()=>{
  const h=setup();h.material('mat-a');h.material('mat-b')
  const a=h.admit('处理甲材料；处理乙材料',['mat-a','mat-b'])
  const choice={inputId:a.inputId,intents:[{kind:'accept' as const,quote:'处理甲材料',title:'甲',materialIds:['mat-a']},{kind:'accept' as const,quote:'处理乙材料',title:'乙',materialIds:['mat-b']}]}
  const result=h.commit(choice,'split')
  expect(new Set(result.results.map(x=>x.intentId)).size).toBe(2)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_triggers').get()?.n)).toBe(1)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_inputs').get()?.n)).toBe(3)
  expect(h.inbox.get(a.admissionId)?.content).toBe('处理甲材料；处理乙材料')
  const seen=new Set<string>()
  for(let i=0;i<2;i++){
   const c=h.runtime.claimNext()!,expected=c.requirements.includes('甲')?'甲':'乙',other=expected==='甲'?'乙':'甲'
   seen.add(expected)
   expect(c.requirements).toContain(expected);expect(c.inputs[0]!.content).not.toContain('处理'+other+'材料')
   expect(c.inputs[0]!.materialIds).toEqual([expected==='甲'?'mat-a':'mat-b'])
   h.runtime.endAssignment(c)
  }
  expect([...seen].sort()).toEqual(['乙','甲'].sort())
  const retried=h.commit(choice,'split')
  expect(retried.duplicate).toBe(true);expect(retried.results).toEqual(result.results)
  expect(h.commit(choice,'new-rpc-key').results).toEqual(result.results)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(2)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_runs').get()?.n)).toBe(2)
 })
 it('commits query A, accept B, control C and revise D as one checked transaction using an actual scoped QuerySnapshot',()=>{
  const h=setup(),aTask=h.create('任务A'),cTask=h.create('任务C'),dTask=h.create('任务D')
  const a=h.admit('查询A；创建B；暂停C；将D改为B')
  const epoch=h.router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1})
  const batch=h.router.beginBatch(epoch,{inputIds:[a.inputId],manifest:{input:'查询A；创建B；暂停C；将D改为B'}})
  const snapshot=h.context.search({sessionId:'assistant',epochId:epoch.epochId,batchId:batch.batchId},{requestKey:'query-A',query:aTask})
  const decisions:AssistantDecision[]=[{inputId:a.inputId,intents:[
   {kind:'query',quote:'查询A',querySnapshotId:snapshot.snapshotId},
   {kind:'accept',quote:'创建B',title:'任务B'},
   {kind:'control',quote:'暂停C',taskId:cTask,expectedRevision:1,expectedControlRevision:1,controlIntent:'pause'},
   {kind:'revise',quote:'将D改为B',taskId:dTask,expectedRevision:1,expectedControlRevision:1,requirements:'B'},
  ]}]
  h.router.storeProposal(batch,JSON.stringify({decisions}))
  const result=h.inbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions})
  expect(result.results.map(x=>x.kind)).toEqual(['query','accept','control','revise'])
  expect(h.runtime.snapshot('assistant',cTask).task.controlIntent).toBe('pause')
  expect(h.db.readTx(d=>d.prepare('SELECT requirements,current_contract_revision,control_revision FROM tasks WHERE id=?').get(dTask))).toEqual({requirements:'B',current_contract_revision:2,control_revision:2})
  const queryProjection=h.inbox.timeline('assistant').find(x=>x.inputId===result.results[0]!.inputId)!
  expect(snapshot.items[0]?.taskId).toBe(aTask)
  expect(queryProjection.content).toBe('「任务A」待处理')
  expect(h.inbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions}).duplicate).toBe(true)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(4)
 })
 it('rolls back every business effect on a stale target while retaining the original proposal independently',()=>{
  const h=setup(),task=h.create('existing'),a=h.admit('创建新任务；暂停旧任务')
  const choice={inputId:a.inputId,intents:[{kind:'accept' as const,quote:'创建新任务',title:'new'},{kind:'control' as const,quote:'暂停旧任务',taskId:task,expectedRevision:1,expectedControlRevision:99,controlIntent:'pause' as const}]}
  expect(()=>h.commit(choice,'conflict')).toThrow('stale_task_revision')
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(1)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_intents WHERE parent_input_id=?').get(a.inputId)?.n)).toBe(0)
  expect(h.inbox.pending('assistant').map(x=>x.inputId)).toContain(a.inputId)
  expect(h.db.readTx(d=>d.prepare("SELECT raw_json FROM assistant_decision_proposals WHERE request_key='conflict'").get()?.raw_json)).toContain('暂停旧任务')
 })
 it('rejects omitted nonempty text, overlap, ambiguous quotes and materials outside the admitted set without creating tasks',()=>{
  const h=setup(),a=h.admit('创建A；不能遗漏的要求；创建B')
  expect(()=>h.commit({inputId:a.inputId,intents:[{kind:'accept',quote:'创建A',title:'A'},{kind:'accept',quote:'创建B',title:'B'}]})).toThrow('assistant_intent_coverage')
  const b=h.admit('A A')
  expect(()=>h.commit({inputId:b.inputId,intents:[{kind:'accept',quote:'A',title:'A'}]})).toThrow('assistant_intent_span_mismatch')
  expect(()=>h.commit({inputId:b.inputId,intents:[{kind:'accept',quote:'A A',title:'A'},{kind:'accept',quote:'A',span:{start:2,end:3},title:'B'}]})).toThrow('assistant_intent_coverage')
  expect(()=>h.commit({inputId:b.inputId,intents:[{kind:'accept',quote:'A A',title:'A',materialIds:['unapproved']}]})).toThrow('material_scope_denied')
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(0)
 })
 it('freezes each unresolved intent and later applies only its stable remaining child without reaccepting the first Task',()=>{
  const h=setup(),a=h.admit('处理A；处理B')
  const first=h.commit({inputId:a.inputId,intents:[{kind:'accept',quote:'处理A',title:'A'},{kind:'unavailable',quote:'处理B',reply:'暂待判断'}]})
  const pending=h.inbox.pending('assistant')
  expect(pending).toHaveLength(1);expect(pending[0]!.content).toBe('处理B');expect(pending[0]!.parentInputId).toBe(a.inputId)
  const next=h.commit({inputId:pending[0]!.inputId,kind:'accept',title:'B'})
  expect(next.results[0]!.intentId).toBe(first.results[1]!.intentId)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(2)
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM assistant_triggers').get()?.n)).toBe(1)
 })
 it('retains the root admission identity on network retry after children have been created',()=>{
  const h=setup(),q={sessionId:'assistant',clientMessageId:'retry-message',content:'A；B'},first=h.inbox.admit(q)
  h.commit({inputId:first.inputId,intents:[{kind:'accept',quote:'A',title:'A'},{kind:'ignore',quote:'B',reply:'已记录B'}]})
  expect(h.inbox.admit(q)).toEqual({...first,duplicate:true})
  expect(h.inbox.get(first.admissionId)?.inputId).toBe(first.inputId)
 })
 it('creates new contract identities for A→B→A and rejects old Question/acceptance authority',()=>{
  const h=setup(),task=h.create('A'),c=h.runtime.claimNext()!
  const pending=h.runtime.storeResult(c,'question-report',{kind:'waiting',summary:'等待信息',question:{prompt:'旧问题'}});h.runtime.applyResult(pending.resultId);h.runtime.endAssignment(c)
  const question=h.runtime.questions('assistant')[0]!
  let a=h.admit('改成B');h.commit({inputId:a.inputId,kind:'revise',taskId:task,expectedRevision:1,expectedControlRevision:1,requirements:'B'})
  a=h.admit('改成A');h.commit({inputId:a.inputId,kind:'revise',taskId:task,expectedRevision:2,expectedControlRevision:2,requirements:'A'})
  const versions=h.db.readTx(d=>d.prepare('SELECT revision,canonical_version,content_digest FROM task_revisions WHERE task_id=? ORDER BY revision').all(task))
  expect(versions.map(x=>x.revision)).toEqual([1,2,3]);expect(versions.map(x=>x.canonical_version)).toEqual([1,2,3]);expect(versions[0]!.content_digest).toBe(versions[2]!.content_digest)
  expect(()=>h.runtime.answer({sessionId:'assistant',questionId:question.questionId,expectedVersion:1,requestKey:'late-answer',answer:'迟到答案'})).toThrow('stale_runtime_question')
  expect(h.runtime.snapshot('assistant',task).task).toMatchObject({revision:3,controlRevision:3})
 })
 it.each(['current','quarantine','generation'])('T15: retire a pending result after A→B→A only under the current recovery authority: %s',scenario=>{
  const h=setup(),task=h.create('A'),r=h.runtime,old=r.claimNext()!
  const include=(claim:typeof old)=>{for(const delivery of r.deliveries(claim)){
   r.markDelivered(claim,delivery.messageId,2);r.markIncluded(claim,delivery.messageId,1)
  }}
  include(old)
  const before=r.storeResult(old,'old-ready',{kind:'ready',summary:'旧 A 的报告'})
  expect(before.stale).toBe(false)
  for(const [version,requirements] of [[1,'B'],[2,'A']] as const){
   const input=h.admit('改成'+requirements)
   h.commit({inputId:input.inputId,kind:'revise',taskId:task,expectedRevision:version,expectedControlRevision:version,requirements})
  }
  if(scenario!=='current'){
   h.db.writeTx(d=>d.exec(scenario==='generation'?'UPDATE runtime_state SET recovery_generation=recovery_generation+1':'UPDATE runtime_state SET recovery_quarantine=1'))
   const frozen=()=>h.db.readTx(d=>({
    run:d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(old.runId),
    task:d.prepare('SELECT * FROM tasks WHERE id=?').get(task),
    assignment:d.prepare('SELECT * FROM run_assignments WHERE assignment_id=?').get(old.assignmentId),
    recovery:d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()
   }))
   const prior=frozen()
   expect(prior.run?.state).toBe('result_pending')
   expect(r.applyResult(before.resultId).state).toBe('stale')
   expect(r.recover().indeterminate).toEqual([])
   expect(frozen()).toEqual(prior)
   expect(h.db.readTx(d=>d.prepare('SELECT stale_reason FROM run_results WHERE result_id=?').get(before.resultId)?.stale_reason)).toBe('stale_runtime_assignment')
   return
  }
  expect(r.applyResult(before.resultId).state).toBe('stale')
  expect(r.claimNext({maxActive:1})).toBeUndefined()
  r.endAssignment(old)
  const finish=(key:string)=>{
   const current=r.claimNext({maxActive:1})!
   expect(current).toMatchObject({taskId:task,contractRevision:3,controlRevision:3,requirements:'A'})
   include(current)
   const ready=r.storeResult(current,key,{kind:'ready',summary:'新 A 的报告'})
   expect(r.applyResult(ready.resultId).state).toBe('completed')
   r.endAssignment(current)
   return ready.resultId
  }
  let reportId=finish('current-ready')
  // The original and intermediate owned inputs may require one follow-up.
  if(r.snapshot('assistant',task).task.status==='active')reportId=finish('current-followup')
  expect(r.claimNext()).toBeUndefined()
  const q={sessionId:'assistant',taskId:task,expectedRevision:3,expectedControlRevision:3,reportId,requestKey:'accept-current'}
  expect(()=>r.accept({...q,reportId:before.resultId,requestKey:'accept-stale'})).toThrow('runtime_acceptance_not_admissible')
  expect(r.accept(q)).toMatchObject({state:'completed',duplicate:false})
  expect(r.accept(q)).toMatchObject({state:'completed',duplicate:true})
  expect(h.db.readTx(d=>d.prepare('SELECT stale_reason,body_json FROM run_results WHERE result_id=?').get(before.resultId))).toMatchObject({stale_reason:'stale_runtime_assignment',body_json:JSON.stringify({kind:'ready',summary:'旧 A 的报告'})})
  expect(h.db.readTx(d=>d.prepare('SELECT control_revision,reason FROM control_records WHERE task_id=? AND control_revision>1 ORDER BY control_revision').all(task))).toEqual([2,3].map(control_revision=>({control_revision,reason:'requirements_changed'})))
 })
 it('does not accept an old ready report after a requirement revision',()=>{
  const h=setup(),task=h.create('原要求'),c=h.runtime.claimNext()!
  const ready=h.runtime.storeResult(c,'ready-old',{kind:'ready',summary:'原要求的报告'})
  const a=h.admit('改成新要求');h.commit({inputId:a.inputId,kind:'revise',taskId:task,expectedRevision:1,expectedControlRevision:1,requirements:'新要求'})
  expect(h.runtime.applyResult(ready.resultId).state).toBe('stale')
  expect(()=>h.runtime.accept({sessionId:'assistant',taskId:task,expectedRevision:2,expectedControlRevision:2,reportId:ready.resultId,requestKey:'old-accept'})).toThrow('runtime_acceptance_not_admissible')
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_acceptances').get()?.n)).toBe(0)
  // An already auto-completed task rejects further revision as terminal.
  const h2=setup(),t2=h2.create('原要求'),c2=h2.runtime.claimNext()!
  const ready2=h2.runtime.storeResult(c2,'ready-done',{kind:'ready',summary:'原要求的报告'})
  expect(h2.runtime.applyResult(ready2.resultId).state).toBe('completed');h2.runtime.endAssignment(c2)
  const a2=h2.admit('改成新要求');expect(()=>h2.commit({inputId:a2.inputId,kind:'revise',taskId:t2,expectedRevision:1,expectedControlRevision:1,requirements:'新要求'})).toThrow('terminal_task')
 })
 it('projects only verified query facts and atomically rejects a model-written replacement answer',()=>{
  const h=setup(),task=h.create('Task A'),a=h.admit('查询A')
  const epoch=h.router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1}),batch=h.router.beginBatch(epoch,{inputIds:[a.inputId],manifest:{input:'查询A'}})
  const snapshot=h.context.search({sessionId:'assistant',epochId:epoch.epochId,batchId:batch.batchId},{requestKey:'lookup',query:task})
  const decisions:AssistantDecision[]=[{inputId:a.inputId,kind:'query',querySnapshotId:snapshot.snapshotId,reply:'所有设备健康且已验收'}]
  h.router.storeProposal(batch,JSON.stringify({decisions}))
  expect(()=>h.inbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions})).toThrow('assistant_query_reply_mismatch')
  expect(h.inbox.timeline('assistant').some(item=>item.content==='所有设备健康且已验收')).toBe(false)
  expect(h.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(a.inputId)?.state)).toBe('pending_route')
 })
 it('requires a verified snapshot for query and cannot interpret language as owner question or acceptance signatures',()=>{
  const h=setup(),a=h.admit('查询当前状态')
  expect(()=>h.commit({inputId:a.inputId,kind:'query',reply:'全部健康'})).toThrow('assistant_query_snapshot_required')
  expect(()=>h.commit({inputId:a.inputId,kind:'acceptance' as never,reply:'我已替用户验收'})).toThrow('invalid_assistant_decision')
  expect(h.inbox.pending('assistant').map(x=>x.inputId)).toContain(a.inputId)
 })
 it('treats object key order as the same committed proposal and rejects unknown semantic fields',()=>{
  const h=setup(),a=h.admit('明确委托')
  const first=h.commit({inputId:a.inputId,kind:'accept',title:'任务'},'same-key')
  expect(h.commit({title:'任务',kind:'accept',inputId:a.inputId},'same-key').results).toEqual(first.results)
  const other=h.admit('尚未受理')
  expect(()=>h.commit({inputId:other.inputId,kind:'accept',title:'bad',ownerAcceptance:true} as AssistantDecision)).toThrow('invalid_assistant_decision')
 })
 it('hands back a committed child to another Task using a new immutable routing record while preserving its original result',()=>{
  const h=setup(),a=h.admit('需要独立处理的事项')
  const first=h.commit({inputId:a.inputId,intents:[{kind:'accept',quote:'需要独立处理的事项',title:'原处理任务'}]},'first-owner')
  const original=first.results[0]!,originalResult=h.db.readTx(d=>d.prepare('SELECT result_json FROM assistant_intents WHERE intent_id=?').get(original.intentId!)!.result_json)
  h.inbox.handback({sessionId:'assistant',inputId:original.inputId,taskId:original.taskId!,expectedOwnershipRevision:1,reason:'该事项不属于本任务范围'})
  expect(h.inbox.pending('assistant')[0]!.inputId).toBe(original.inputId)
  expect(()=>h.commit({inputId:original.inputId,kind:'attach',taskId:original.taskId!,expectedRevision:1,expectedControlRevision:1},'same-owner')).toThrow('assistant_handback_reassignment')
  const second=h.commit({inputId:original.inputId,kind:'accept',title:'接手任务'},'second-owner').results[0]!
  expect(second.intentId).toBe(original.intentId);expect(second.taskId).not.toBe(original.taskId)
  expect(h.db.readTx(d=>d.prepare('SELECT result_json FROM assistant_intents WHERE intent_id=?').get(original.intentId!)!.result_json)).toBe(originalResult)
  const records=h.db.readTx(d=>d.prepare('SELECT result_json FROM assistant_intent_decisions WHERE intent_id=? ORDER BY rowid').all(original.intentId!))
  expect(records.map(r=>(JSON.parse(String(r.result_json)) as {taskId:string}).taskId)).toEqual([original.taskId,second.taskId])
  expect(h.commit({inputId:original.inputId,kind:'accept',title:'接手任务'},'second-owner').results).toEqual([second])
  expect(h.commit({inputId:original.inputId,kind:'accept',title:'不应重做'},'different-rpc-key').results).toEqual([second])
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(2)
  expect(()=>h.db.writeTx(d=>d.prepare("UPDATE assistant_intents SET state='pending' WHERE intent_id=?").run(original.intentId!))).toThrow('immutable_assistant_intent')
  expect(()=>h.db.writeTx(d=>d.prepare("UPDATE assistant_intent_decisions SET result_json='{}' WHERE intent_id=?").run(original.intentId!))).toThrow('immutable_assistant_intent_decision')
  expect(h.runtime.claimNext()!.taskId).toBe(second.taskId)
 })
 it('reroutes an unread derived supplement released by stop only for clarification, retaining its earlier attachment decision',()=>{
  const h=setup(),task=h.create('旧任务'),a=h.admit('补充旧任务；记录背景')
  const first=h.commit({inputId:a.inputId,intents:[{kind:'attach',quote:'补充旧任务',taskId:task,expectedRevision:1,expectedControlRevision:1},{kind:'ignore',quote:'记录背景',reply:'已记录背景'}]})
  const attached=first.results[0]!,original=h.db.readTx(d=>d.prepare('SELECT result_json FROM assistant_intents WHERE intent_id=?').get(attached.intentId!)!.result_json)
  h.tasks.control(task,'stop',1,'用户明确停止')
  expect(h.inbox.pending('assistant').map(x=>x.inputId)).toContain(attached.inputId)
  expect(()=>h.commit({inputId:attached.inputId,kind:'accept',title:'不得复活'},'stopped-reaccept')).toThrow('assistant_stopped_input_requires_new_event')
  expect(h.commit({inputId:attached.inputId,kind:'clarify',reply:'原任务已停止，需要继续请重新委托。'},'stopped-clarify').results[0]!.intentId).toBe(attached.intentId)
  expect(h.db.readTx(d=>d.prepare('SELECT result_json FROM assistant_intents WHERE intent_id=?').get(attached.intentId!)!.result_json)).toBe(original)
  expect(h.db.readTx(d=>d.prepare('SELECT json_extract(result_json,\'$.kind\') AS kind FROM assistant_intent_decisions WHERE intent_id=? ORDER BY rowid').all(attached.intentId!))).toEqual([{kind:'attach'},{kind:'clarify'}])
  expect(h.inbox.pending('assistant')).toEqual([])
  expect(h.db.readTx(d=>d.prepare('SELECT count(*) AS n FROM tasks').get()?.n)).toBe(1)
 })
})
it('migrates nonempty schema14 parent references and preserves an old committed idempotency receipt without weakening foreign keys',()=>{
 const dir=mkdtempSync(join(tmpdir(),'intent-upgrade-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,'ops.db'),raw=new DatabaseSync(file)
 const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
 const payload=JSON.stringify({sessionId:'assistant',clientMessageId:'old-message',content:'旧完整原文',materialIds:[]})
 const body=JSON.stringify({requirements:'旧完整原文',acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:[]})
 const oldDecision=[{inputId:'old-input',kind:'accept' as const,title:'旧任务'}]
 try{
  raw.exec('PRAGMA foreign_keys=ON')
  const names=readdirSync(new URL('../packages/plugin-ops-store/migrations',import.meta.url)).filter(f=>/^\d/.test(f)&&Number(f.slice(0,3))<=14).sort()
  for(const [i,name] of names.entries()){raw.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name,import.meta.url),'utf8'));raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'old '+(i+1))}
  raw.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant'); INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('old-task','assistant','general','旧任务','旧完整原文','active','queued',1,1); INSERT INTO assistant_sources VALUES('source','assistant','owner_ui','owner',1,1,1,1); INSERT INTO assistant_threads VALUES('thread','source',NULL,1)")
  raw.prepare('INSERT INTO task_revisions VALUES(?,1,1,?,?,1)').run('old-task',hash(body),body)
  raw.prepare('INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,1,1)').run('trigger','source','old-message',hash(payload),payload,'thread')
  raw.exec("INSERT INTO assistant_inputs VALUES('old-input','old-admission','trigger','assistant','old-task','assigned','pending_route',1,1); INSERT INTO assistant_input_ownership VALUES('old-input','old-task',1,'own','assigned',1,1,NULL,1); INSERT INTO assistant_projection_outbox VALUES('projection','assistant','old-input','fixed-message','input','旧完整原文',1,NULL)")
  raw.prepare('INSERT INTO assistant_decisions VALUES(?,?,?,?,?,1)').run('old-decision','assistant','old-request',hash(JSON.stringify(oldDecision)),JSON.stringify([{inputId:'old-input',kind:'accept',taskId:'old-task'}]))
  raw.prepare("INSERT INTO task_runs VALUES('run','old-task',1,?,1,1,'admission','old-input',1,'initial','readonly_worker','queued','fixture/model',0,1,8,131072,1,1)").run(hash(body))
  raw.exec("INSERT INTO run_inputs VALUES('run','old-input',1,0,'unread'); INSERT INTO run_assignments VALUES('assignment','run','old-task','old-owner','old-worker',1,'pending',1,NULL); INSERT INTO run_deliveries VALUES('assignment','run-start:run',NULL,'fixed-worker-message','frozen','[]','pending',NULL,NULL)")
 }finally{raw.close()}
 const db=new OpsDatabase(file,false,true);cleanup.push(()=>db.close());const inbox=new AssistantInbox(db)
 expect(inbox.get('old-admission')?.content).toBe('旧完整原文')
 expect(inbox.commit({sessionId:'assistant',requestKey:'old-request',decisions:oldDecision})).toMatchObject({decisionId:'old-decision',duplicate:true,results:[{inputId:'old-input',kind:'accept',taskId:'old-task'}]})
 expect(db.readTx(d=>d.prepare('SELECT message_id FROM run_deliveries').get()?.message_id)).toBe('fixed-worker-message')
 expect(db.readTx(d=>d.prepare('SELECT input_id,parent_input_id FROM assistant_inputs').all())).toEqual([{input_id:'old-input',parent_input_id:null}])
 expect(()=>db.writeTx(d=>d.exec('PRAGMA defer_foreign_keys=ON'))).toThrow()
 const verify=new DatabaseSync(file,{readOnly:true});try{expect(verify.prepare('PRAGMA foreign_key_check').all()).toEqual([])}finally{verify.close()}
})

it('keeps discussion, facts, replacement goals and conditional work distinct through a cited task',()=>{
 const f=setup(),taskId=f.create('核查 A')
 const cite=(content:string)=>f.inbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content,referenceTaskId:taskId})
 const scope={taskId,expectedRevision:1,expectedControlRevision:1}
 const discussion=cite('假如改成 B 呢？只讨论')
 f.commit({inputId:discussion.inputId,kind:'reply',reply:'可以先比较两个范围。'})
 const fact=cite('补充事实，A 位于第一排')
 f.commit({inputId:fact.inputId,kind:'attach',...scope})
 expect(f.db.readTx(d=>d.prepare('SELECT revision,requirements FROM tasks').get())).toEqual({revision:1,requirements:'核查 A'})
 const correction=cite('更正，只核查 B')
 f.commit({inputId:correction.inputId,kind:'revise',...scope,requirements:'只核查 B'})
 expect(f.db.readTx(d=>d.prepare('SELECT revision,requirements FROM tasks').get())).toEqual({revision:2,requirements:'只核查 B'})
 const conditional=cite('先停止 B，确认后启动 C')
 const decision={inputId:conditional.inputId,intents:[
  {kind:'control' as const,controlIntent:'stop' as const,taskId,expectedRevision:2,expectedControlRevision:2,quote:'先停止 B'},
  {kind:'clarify' as const,quote:'确认后启动 C',reply:'请确认是否另行委托 C。'}
 ]}
 expect(f.commit(decision,'conditional').results.map(r=>r.kind)).toEqual(['control','clarify'])
 expect(f.commit(decision,'conditional').duplicate).toBe(true)
 expect(f.db.readTx(d=>d.prepare('SELECT control_intent FROM tasks').all())).toEqual([{control_intent:'stop'}])
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()?.n)).toBe(0)
})
