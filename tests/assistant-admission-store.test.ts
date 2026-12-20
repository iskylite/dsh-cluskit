import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function setup(file=':memory:',fresh=true){
 const db=new OpsDatabase(file,fresh,!fresh);cleanup.push(()=>db.close())
 db.writeTx(d=>d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant') ON CONFLICT(singleton) DO NOTHING").run())
 return {db,inbox:new AssistantInbox(db,()=>1000),tasks:new TaskControl(db)}
}
const q={sessionId:'assistant',clientMessageId:'m1',content:'检查 POD2 节点状态'}
const count=(db:OpsDatabase,table:string)=>db.readTx(d=>d.prepare('SELECT count(*) AS n FROM '+table).get()!.n)
describe('assistant durable non-model admission',()=>{
 it('commits once before a model exists and quarantines same-key different input without losing either original',()=>{
  const {db,inbox}=setup(),first=inbox.admit(q)
  expect(first.state).toBe('pending_route');expect(inbox.pending('assistant')).toHaveLength(1)
  expect(inbox.admit(q)).toEqual({...first,duplicate:true})
  expect(()=>inbox.admit({...q,content:'删除所有节点'})).toThrow('assistant_event_conflict')
  expect(count(db,'assistant_triggers')).toBe(1);expect(count(db,'assistant_input_conflicts')).toBe(1)
  expect(inbox.pending('assistant')[0]!.content).toBe(q.content)
  expect(db.readTx(d=>d.prepare('SELECT cursor FROM assistant_sources').get()?.cursor)).toBe(1)
  expect(count(db,'tasks')).toBe(0);expect(count(db,'ops_operations')).toBe(0)
 })
 it('does not broadcast the personal timeline; explicit task input has exactly one own assignment and no legacy followup',()=>{
  const {db,inbox,tasks}=setup(),ids=Array.from({length:3},(_,i)=>tasks.createTask('assistant','task '+i))
  inbox.admit(q)
  const direct=inbox.admit({...q,clientMessageId:'m2',taskId:ids[1]!,expectedRevision:1,expectedControlRevision:1})
  expect(direct.state).toBe('assigned')
  expect(db.readTx(d=>d.prepare('SELECT task_id,mode,state FROM assistant_input_ownership').all())).toEqual([{task_id:ids[1],mode:'own',state:'assigned'}])
  expect(inbox.pending('assistant').map(x=>x.inputId)).not.toContain(direct.inputId)
  expect(count(db,'task_followups')).toBe(0)
 })
 it('saves terminal task followups as readonly and preserves task state and permissions',()=>{
  const {db,inbox,tasks}=setup(),task=tasks.createTask('assistant','task')
  tasks.control(task,'stop',1,'用户停止')
  const r=inbox.admit({...q,taskId:task,expectedRevision:1,expectedControlRevision:2})
  expect(r.state).toBe('readonly');expect(count(db,'assistant_input_ownership')).toBe(0)
  expect(db.readTx(d=>d.prepare('SELECT status,control_revision FROM tasks').get())).toEqual({status:'cancelled',control_revision:2})
  expect(inbox.timeline('assistant')).toHaveLength(2)
 })
 it('enforces session/task/material scope and exact target revisions atomically',()=>{
  const {db,inbox,tasks}=setup(),task=tasks.createTask('other','private')
  expect(()=>inbox.admit({...q,sessionId:'other'})).toThrow('assistant_scope_denied')
  expect(()=>inbox.admit({...q,taskId:task,expectedRevision:1,expectedControlRevision:1})).toThrow('assistant_task_scope_denied')
  expect(()=>inbox.admit({...q,materialIds:['missing']})).toThrow('material_scope_denied')
  const own=tasks.createTask('assistant','owned')
  expect(()=>inbox.admit({...q,taskId:own,expectedRevision:1,expectedControlRevision:2})).toThrow('stale_task_revision')
  expect(count(db,'assistant_triggers')).toBe(0)
 })
 it('creates the task and original contract once from a committed decision and retains original admission receipt',()=>{
  const {db,inbox}=setup(),r=inbox.admit(q)
  const decision={sessionId:'assistant',requestKey:'decision-1',decisions:[{inputId:r.inputId,kind:'accept' as const,title:'POD2 状态检查',reply:'已受理状态检查任务。'}]}
  const result=inbox.commit(decision),id=result.results[0]!.taskId!
  expect(inbox.commit(decision)).toEqual({...result,duplicate:true})
  expect(count(db,'tasks')).toBe(1)
  expect(db.readTx(d=>d.prepare('SELECT requirements FROM tasks WHERE id=?').get(id)?.requirements)).toBe(q.content)
  expect(JSON.parse(String(db.readTx(d=>d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=?').get(id)?.contract_json))).requirements).toBe(q.content)
  expect(inbox.admit(q)).toEqual({...r,duplicate:true})
  expect(()=>inbox.commit({...decision,decisions:[{...decision.decisions[0]!,title:'其他'}]})).toThrow('request_key_conflict')
  expect(count(db,'ops_operations')).toBe(0)
 })
 it('rejects an invalid multi-input decision transaction without partial tasks or projections',()=>{
  const {db,inbox}=setup(),r=inbox.admit(q)
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:'d1',decisions:[{inputId:r.inputId,kind:'accept',title:'check'},{inputId:'missing',kind:'ignore',reply:'ignored'}]})).toThrow('assistant_input_not_pending')
  expect(count(db,'tasks')).toBe(0);expect(count(db,'assistant_decisions')).toBe(0);expect(inbox.pending('assistant')).toHaveLength(1)
 })
 it('bounds admission/batch/timeline sizes and prevents immutable raw-event replacement',()=>{
  const {db,inbox}=setup()
  expect(()=>inbox.admit({...q,content:'a'.repeat(49*1024)})).toThrow('invalid_assistant_input')
  const r=inbox.admit(q)
  expect(()=>inbox.pending('assistant',17)).toThrow('invalid_assistant_page')
  expect(()=>inbox.timeline('assistant',51)).toThrow('invalid_assistant_page')
  expect(()=>db.writeTx(d=>d.prepare('UPDATE assistant_triggers SET payload_json=? WHERE trigger_id=?').run('{}',r.triggerId))).toThrow('immutable_assistant_trigger')
  expect(()=>db.writeTx(d=>d.prepare('INSERT OR REPLACE INTO assistant_triggers SELECT * FROM assistant_triggers').run())).toThrow('immutable_assistant_trigger')
 })
 it('keeps input and projection IDs after reopen and acknowledges only the frozen message ID',()=>{
  const dir=mkdtempSync(join(tmpdir(),'assistant-inbox-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'ops.db'),first=setup(file),r=first.inbox.admit(q),out=first.inbox.outbox('assistant')[0]!
  cleanup.pop()!()
  const {inbox}=setup(file,false)
  expect(inbox.admit(q)).toEqual({...r,duplicate:true});expect(inbox.outbox('assistant')[0]).toEqual(out)
  expect(()=>inbox.markProjected(out.projectionId,'another-message')).toThrow('assistant_projection_conflict')
  inbox.markProjected(out.projectionId,out.messageId);inbox.markProjected(out.projectionId,out.messageId)
  expect(inbox.outbox('assistant')).toHaveLength(0);expect(inbox.timeline('assistant')[0]!.messageId).toBe(out.messageId)
 })
})
describe('assistant bounded routing commit/recovery',()=>{
 it('freezes ordered batch, stores raw result before business commit, and replays without a second model send',()=>{
  const {db,inbox}=setup(),a=inbox.admit(q),b=inbox.admit({...q,clientMessageId:'m2',content:'补充说明'})
  const attempt=inbox.beginRoute('assistant',[a.inputId,b.inputId],'provider/group-model',0,{messages:[q.content]})
  expect(inbox.pending('assistant')).toEqual([])
  expect(()=>inbox.beginRoute('assistant',[a.inputId],'provider/flash',0,{})).toThrow('assistant_input_not_pending')
  const raw=JSON.stringify({decisions:[{inputId:a.inputId,kind:'accept',title:'check'},{inputId:b.inputId,kind:'clarify',reply:'检查哪些节点？'}]})
  inbox.storeRouteResult(attempt.attemptId,raw)
  expect(inbox.routeResults('assistant')[0]).toMatchObject({...attempt,rawText:raw,error:null,inputIds:[a.inputId,b.inputId]})
  const command={sessionId:'assistant',requestKey:attempt.requestKey,decisions:JSON.parse(raw).decisions}
  const result=inbox.commit(command);expect(inbox.routeResults('assistant')).toEqual([])
  expect(inbox.commit(command)).toEqual({...result,duplicate:true});expect(count(db,'tasks')).toBe(1)
  expect(()=>inbox.storeRouteResult(attempt.attemptId,'different')).toThrow('assistant_result_conflict')
 })
 it('records failure without any task and only makes input available after the failed result is committed',()=>{
  const {db,inbox}=setup(),r=inbox.admit(q),a=inbox.beginRoute('assistant',[r.inputId],'provider/flash',0,{})
  expect(inbox.routeResults('assistant')).toEqual([]);expect(inbox.pending('assistant')).toEqual([])
  inbox.storeRouteResult(a.attemptId,'','assistant_router_unavailable')
  inbox.commit({sessionId:'assistant',requestKey:a.requestKey,decisions:[{inputId:r.inputId,kind:'unavailable',reply:'暂不可用，原文已保存。'}]})
  expect(count(db,'tasks')).toBe(0);expect(inbox.pending('assistant')[0]!.inputId).toBe(r.inputId)
  expect(inbox.beginRoute('assistant',[r.inputId],'provider/group',0,{}).attemptId).not.toBe(a.attemptId)
 })
 it('retains received input under recovery quarantine but blocks new cognition/task commitments',()=>{
  const {db,inbox}=setup()
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  const r=inbox.admit(q)
  expect(()=>inbox.beginRoute('assistant',[r.inputId],'provider/group',0,{})).toThrow('recovery_quarantine')
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:'d1',decisions:[{inputId:r.inputId,kind:'accept',title:'x'}]})).toThrow('recovery_quarantine')
  expect(inbox.get(r.admissionId)?.content).toBe(q.content)
 })
})
describe('assistant ownership lifecycle',()=>{
 it('settles the stopped task original delegation and only hands back unread supplements with stop provenance',()=>{
  const {db,inbox,tasks}=setup(),original=inbox.admit(q)
  const taskId=inbox.commit({sessionId:'assistant',requestKey:'accept-original',decisions:[{inputId:original.inputId,kind:'accept',title:'检查任务'}]}).results[0]!.taskId!
  const extra=inbox.admit({...q,clientMessageId:'supplement',content:'补充检查网络',taskId,expectedRevision:1,expectedControlRevision:1})
  tasks.control(taskId,'stop',1,'用户停止整个任务')
  expect(inbox.get(original.admissionId)?.state).toBe('handled')
  expect(inbox.pending('assistant').map(x=>x.inputId)).toEqual([extra.inputId])
  expect(inbox.pending('assistant')[0]!.priorOwnership).toEqual([{taskId,status:'cancelled',controlIntent:'stop',releaseReason:'task_ended'}])
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:'revive',decisions:[{inputId:extra.inputId,kind:'accept',title:'重建停止任务'}]})).toThrow('assistant_stopped_input_requires_new_event')
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:'reattach-stopped',decisions:[{inputId:extra.inputId,kind:'attach',taskId,expectedRevision:1,expectedControlRevision:2}]})).toThrow('assistant_stopped_input_requires_new_event')
  expect(count(db,'tasks')).toBe(1)
  inbox.commit({sessionId:'assistant',requestKey:'clarify-stopped',decisions:[{inputId:extra.inputId,kind:'clarify',reply:'原任务已停止；需要继续请重新委托。'}]})
  expect(inbox.pending('assistant')).toEqual([])
  const fresh=inbox.admit({...q,clientMessageId:'new-user-event',content:'重新委托检查网络'})
  expect(inbox.commit({sessionId:'assistant',requestKey:'explicit-new-task',decisions:[{inputId:fresh.inputId,kind:'accept',title:'新的检查任务'}]}).results[0]!.taskId).not.toBe(taskId)
 })
 it('distinguishes delivered, included and handled without silently acknowledging unread input',()=>{
  const {db,inbox,tasks}=setup(),taskId=tasks.createTask('assistant','check'),r=inbox.admit({...q,taskId,expectedRevision:1,expectedControlRevision:1})
  const owner={sessionId:'assistant',inputId:r.inputId,taskId,expectedOwnershipRevision:1}
  expect(()=>inbox.advanceOwnership({...owner,state:'handled'})).toThrow('assistant_ownership_transition')
  inbox.advanceOwnership({...owner,state:'delivered'})
  expect(db.readTx(d=>d.prepare('SELECT state FROM assistant_input_ownership').get()?.state)).toBe('delivered')
  inbox.advanceOwnership({...owner,state:'included'});inbox.advanceOwnership({...owner,state:'handled'})
  expect(inbox.get(r.admissionId)?.state).toBe('handled')
  tasks.control(taskId,'stop',1,'结束')
  expect(inbox.pending('assistant')).toHaveLength(0)
 })
 it('returns unread ownership once and rejects reattaching the same handed-back input to the same task',()=>{
  const {db,inbox,tasks}=setup(),taskId=tasks.createTask('assistant','check'),r=inbox.admit({...q,taskId,expectedRevision:1,expectedControlRevision:1})
  const owner={sessionId:'assistant',inputId:r.inputId,taskId,expectedOwnershipRevision:1,reason:'超出本任务范围'}
  inbox.handback(owner);inbox.handback(owner)
  expect(inbox.pending('assistant').map(x=>x.inputId)).toEqual([r.inputId])
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:'reattach',decisions:[{inputId:r.inputId,kind:'attach',taskId,expectedRevision:1,expectedControlRevision:1}]})).toThrow('assistant_handback_reassignment')
  expect(count(db,'assistant_decisions')).toBe(0)
  expect(inbox.commit({sessionId:'assistant',requestKey:'newtask',decisions:[{inputId:r.inputId,kind:'accept',title:'独立工作'}]}).results[0]!.taskId).not.toBe(taskId)
 })
 it('releases unread task inputs on stop but pause retains the original assignment',()=>{
  const {db,inbox,tasks}=setup(),taskId=tasks.createTask('assistant','check'),r=inbox.admit({...q,taskId,expectedRevision:1,expectedControlRevision:1})
  tasks.control(taskId,'pause',1,'等待维护窗口')
  expect(inbox.pending('assistant')).toHaveLength(0)
  tasks.control(taskId,'stop',2,'用户停止')
  expect(inbox.pending('assistant').map(x=>x.inputId)).toEqual([r.inputId])
  expect(db.readTx(d=>d.prepare('SELECT state,release_reason FROM assistant_input_ownership').get())).toEqual({state:'released',release_reason:'task_ended'})
  expect(inbox.admit({...q,taskId,expectedRevision:1,expectedControlRevision:1})).toEqual({...r,duplicate:true})
 })
 it('rejects an old generation result while allowing a failure receipt that releases the candidate',()=>{
  const {db,inbox}=setup(),r=inbox.admit(q),a=inbox.beginRoute('assistant',[r.inputId],'p/m',0,{})
  inbox.storeRouteResult(a.attemptId,'{}')
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
  expect(()=>inbox.commit({sessionId:'assistant',requestKey:a.requestKey,decisions:[{inputId:r.inputId,kind:'accept',title:'old'}]})).toThrow('stale_recovery_generation')
  inbox.commit({sessionId:'assistant',requestKey:a.requestKey,decisions:[{inputId:r.inputId,kind:'unavailable',reply:'恢复后需要重新判断'}]})
  expect(inbox.pending('assistant')).toHaveLength(1);expect(count(db,'tasks')).toBe(0)
 })
})
describe('assistant rebinding retains unresolved business authority',()=>{
 const rebind=(db:OpsDatabase)=>db.writeTx(d=>d.prepare("UPDATE mcp_session_authority SET assistant_session_id='replacement' WHERE singleton=1").run())
 const settleProjection=(inbox:AssistantInbox)=>{for(const p of inbox.outbox('assistant'))inbox.markProjected(p.projectionId,p.messageId)}
 it('requires the identity transaction for rebinding and retains original input/task provenance',()=>{
  const {db,inbox,tasks}=setup(),r=inbox.admit(q)
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow()
  expect(()=>rebind(db)).toThrow('assistant_identity_rebind_required')
  const taskId=inbox.commit({sessionId:'assistant',requestKey:'accept-before-rebind',decisions:[{inputId:r.inputId,kind:'accept',title:'check'}]}).results[0]!.taskId!
  settleProjection(inbox)
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow()
  expect(()=>rebind(db)).toThrow('assistant_identity_rebind_required')
  tasks.control(taskId,'stop',1,'停止后换绑')
  inbox.assertCanRebind('assistant');new AssistantIdentity(db).rebind({sessionId:'assistant',targetSessionId:'replacement',expectedRevision:1,requestKey:'identity-rebind',cutoff:0})
  expect(db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(taskId)?.session_id)).toBe('assistant')
  expect(count(db,'assistant_triggers')).toBe(1)
 })
 it('retains prepared and stored route results while direct legacy authority updates are rejected',()=>{
  const {db,inbox}=setup(),r=inbox.admit(q),attempt=inbox.beginRoute('assistant',[r.inputId],'p/m',0,{})
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow();expect(()=>rebind(db)).toThrow('assistant_identity_rebind_required')
  inbox.storeRouteResult(attempt.attemptId,'{}')
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow();expect(()=>rebind(db)).toThrow('assistant_identity_rebind_required')
  expect(inbox.routeResults('assistant')).toHaveLength(1)
  inbox.commit({sessionId:'assistant',requestKey:attempt.requestKey,decisions:[{inputId:r.inputId,kind:'clarify',reply:'需要补充范围'}]})
  expect(()=>inbox.assertCanRebind('assistant')).not.toThrow()
  settleProjection(inbox);inbox.assertCanRebind('assistant');new AssistantIdentity(db).rebind({sessionId:'assistant',targetSessionId:'replacement',expectedRevision:1,requestKey:'identity-rebind',cutoff:0})
 })
 it('checks atomically at the authority update even if admission occurs after a successful preflight',()=>{
  const {db,inbox}=setup()
  inbox.assertCanRebind('assistant')
  inbox.admit(q)
  expect(()=>rebind(db)).toThrow('assistant_identity_rebind_required')
  expect(inbox.pending('assistant')).toHaveLength(1)
 })
})
it('migrates a nonempty schema12 database without manufacturing historical assistant input or authorization',()=>{
 const dir=mkdtempSync(join(tmpdir(),'assistant-upgrade-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'ops.db'),old=new DatabaseSync(file)
 try{
  const names=['001_init','002_controlled_mcp','003_cluster_ledger','004_operations','005_benchmark_delivery','006_context_rsi','007_chart_receipts','008_mcp_usability','009_mcp_risk','010_mcp_business_plans','011_assistant_rebind','012_benchmark_proposals']
  for(const [i,name] of names.entries()){
   old.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name+'.sql',import.meta.url),'utf8'))
   old.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'legacy schema '+(i+1))
  }
  old.exec("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES('old-task','old-session','general','historical','original requirement','interrupted','process_interrupted',1,1)")
 }finally{old.close()}
 const {db,inbox}=setup(file,false)
 expect(db.schemaVersion()).toBe(latestSchemaVersion)
 expect(db.readTx(d=>d.prepare('SELECT id,session_id,requirements,status FROM tasks').all())).toEqual([{id:'old-task',session_id:'old-session',requirements:'original requirement',status:'interrupted'}])
 expect(count(db,'assistant_sources')).toBe(0);expect(count(db,'assistant_inputs')).toBe(0);expect(count(db,'assistant_input_ownership')).toBe(0)
 expect(inbox.admit(q).state).toBe('pending_route')
})

describe('Router conversation and task receipts',()=>{
 it('stores one bounded reply per decision without any task, run, ownership or operation',()=>{
  const {db,inbox}=setup(),{inputId}=inbox.admit({...q,content:'你好'})
  const request={sessionId:'assistant',requestKey:'hello',decisions:[{inputId,kind:'reply' as const,reply:'你好！'}]}
  for(const fields of [{reply:' '},{reply:'😀'.repeat(65537)},{taskId:'other'},{controlIntent:'stop' as const},{benchmarkDraft:true as const}]){
   expect(()=>inbox.commit({...request,decisions:[{...request.decisions[0]!,...fields}]})).toThrow('invalid_assistant')
  }
  expect(inbox.commit(request).results).toMatchObject([{inputId,kind:'reply'}])
  expect(inbox.commit(request).duplicate).toBe(true)
  expect(inbox.pending('assistant')).toEqual([])
  expect(inbox.outbox('assistant').map(x=>x.content)).toEqual(['你好','你好！'])
  for(const table of ['tasks','task_runs','assistant_input_ownership','ops_operations'])expect(count(db,table)).toBe(0)
 })
 it('commits a mixed explanation and assignment once, using runtime receipts for business intents',()=>{
  const {db,inbox}=setup(),{inputId}=inbox.admit({...q,content:'先解释 RDMA，再帮我排查节点 A 的网络'})
  const request={sessionId:'assistant',requestKey:'mixed',decisions:[{inputId,intents:[
   {kind:'reply' as const,quote:'先解释 RDMA',reply:'RDMA 指远程直接内存访问。'},
   {kind:'accept' as const,quote:'再帮我排查节点 A 的网络',title:'节点 A 网络排查',reply:'已完成排查。'}
  ]}]}
  const taskId=inbox.commit(request).results[1]!.taskId!
  expect(inbox.commit(request).duplicate).toBe(true)
  const extra=inbox.admit({...q,clientMessageId:'extra',content:'补充材料'})
  inbox.commit({sessionId:'assistant',requestKey:'extra',decisions:[{inputId:extra.inputId,kind:'attach',taskId,expectedRevision:1,expectedControlRevision:1,reply:'已批准作业。'}]})
  expect(inbox.outbox('assistant').filter(x=>x.kind==='reply').map(x=>x.content)).toEqual(['RDMA 指远程直接内存访问。','已创建任务，等待处理。','已保存补充材料。'])
  expect(db.readTx(d=>d.prepare('SELECT requirements FROM tasks').all())).toEqual([{requirements:'再帮我排查节点 A 的网络'}])
  expect(count(db,'ops_operations')).toBe(0)
 })
})

it('upgrades nonempty v37 intents with their replay keys, immutable receipts and foreign keys',()=>{
 const dir=mkdtempSync(join(tmpdir(),'assistant-v37-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'ops.db'),raw=new DatabaseSync(file)
 try{
  const migrations=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
  for(const name of readdirSync(migrations).filter(f=>/^\d{3}_/.test(f)&&Number(f.slice(0,3))<=37).sort()){
   raw.exec(readFileSync(new URL(name,migrations),'utf8'))
   raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
  }
  raw.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant')")
 }finally{raw.close()}
 const old=new OpsDatabase(file,false),inbox=new AssistantInbox(old)
 const {inputId}=inbox.admit(q)
 const request={sessionId:'assistant',requestKey:'old',decisions:[{inputId,intents:[{kind:'clarify' as const,quote:q.content,reply:'哪个节点？'}]}]}
 const receipt=inbox.commit(request),timeline=inbox.timeline('assistant')
 old.close()
 const upgraded=setup(file,false)
 expect(upgraded.db.schemaVersion()).toBe(latestSchemaVersion)
 expect(upgraded.inbox.commit(request)).toEqual({...receipt,duplicate:true})
 expect(upgraded.inbox.timeline('assistant')).toEqual(timeline)
 expect(()=>upgraded.db.writeTx(d=>d.exec("UPDATE assistant_intents SET kind='reply'"))).toThrow('immutable_assistant_intent')
 expect(()=>upgraded.db.writeTx(d=>d.exec("DELETE FROM assistant_intents"))).toThrow('retained_assistant_intent')
 expect(()=>upgraded.db.writeTx(d=>d.exec("INSERT OR REPLACE INTO assistant_intents SELECT * FROM assistant_intents"))).toThrow('immutable_assistant_intent')
 const next=upgraded.inbox.admit({...q,content:'你好',clientMessageId:'new'})
 upgraded.inbox.commit({sessionId:'assistant',requestKey:'new',decisions:[{inputId:next.inputId,kind:'reply',reply:'你好！'}]})
 const verify=new DatabaseSync(file,{readOnly:true})
 try{expect(verify.prepare('PRAGMA foreign_key_check').all()).toEqual([])}finally{verify.close()}
})
