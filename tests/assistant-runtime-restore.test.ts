import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {afterEach,expect,it} from 'vitest'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskRuntime,type WorkerClaim} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {RouterContext} from '../packages/plugin-ops-store/src/router-context.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'

const roots:string[]=[]
const owners:ReturnType<typeof acquireRuntimeOwner>[]=[]
afterEach(()=>{for(const owner of owners.splice(0))owner.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'assistant-restore-'));roots.push(root)
 const home=join(root,'home'),archive=join(root,'archive')
 const seed=openStore(home,()=>{})
 seed.db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
 });seed.close()
 let owner=acquireRuntimeOwner(home,'embedded');owners.push(owner)
 function edit<T>(fn:(h:{db:ReturnType<typeof openStore>['db'];inbox:AssistantInbox;runtime:TaskRuntime;create:()=>string})=>T){
  const handle=openStore(home,()=>{}),db=handle.db,inbox=new AssistantInbox(db),runtime=new TaskRuntime(db,owner)
  const create=()=>{
   const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'只读恢复验收'})
   return inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:'恢复验收'}]}).results[0]!.taskId!
  }
  try{return fn({db,inbox,runtime,create})}finally{handle.close()}
 }
 const snapshot=()=>edit(({db})=>db.readTx(d=>({
  generation:d.prepare('SELECT recovery_generation FROM runtime_state').get(),
  inputs:d.prepare('SELECT * FROM assistant_inputs ORDER BY rowid').all(),runs:d.prepare('SELECT * FROM task_runs ORDER BY rowid').all(),
  assignments:d.prepare('SELECT * FROM run_assignments ORDER BY rowid').all(),results:d.prepare('SELECT * FROM run_results ORDER BY rowid').all(),
  waits:d.prepare('SELECT * FROM run_wait_groups ORDER BY rowid').all(),questions:d.prepare('SELECT * FROM run_questions ORDER BY rowid').all(),
  charges:d.prepare('SELECT * FROM run_model_charges ORDER BY rowid').all(),
 })))
 const restoreCurrent=()=>{
  owner.close()
  try{return restore(home,archive)}finally{
   owner=acquireRuntimeOwner(home,'embedded')
   owners.push(owner)
  }
 }
 return {root,home,archive,edit,snapshot,get owner(){return owner},restoreCurrent}
}
function charge(h:Parameters<Parameters<ReturnType<typeof fixture>['edit']>[0]>[0],c:WorkerClaim){
 h.db.writeTx(d=>{
  d.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('selection',c.executionSessionId,1,1,c.taskId,1,1,1,'digest','[]','selected',null,1)
  d.prepare("INSERT INTO rsi_wire_attempts VALUES('wire','selection',1,NULL,'fixture','model','digest',100,10,100,10000,'admitted',NULL,1)").run()
  h.runtime.reserveWireIn(d,c,'wire',200)
 })
 h.runtime.settleWire('wire',{state:'unknown'})
}

it.each(['pending input','queued Run','Assignment','Wait and Question','unapplied Result','unknown charge'] as const)(
 'refuses an actual old archive that would discard a newer %s and leaves target evidence unchanged',kind=>{
 const f=fixture();backup(f.home,f.archive)
 f.edit(h=>{
  if(kind==='pending input'){h.inbox.admit({sessionId:'assistant',clientMessageId:'new-input',content:'不能丢弃的待判断消息'});return}
  h.create();if(kind==='queued Run')return
  const c=h.runtime.claimNext()!
  if(kind==='Assignment')return
  if(kind==='unknown charge'){charge(h,c);return}
  const r=h.runtime.storeResult(c,'result',kind==='Wait and Question'?{kind:'waiting',summary:'待补充',question:{prompt:'确认范围？'}}:{kind:'ready',summary:'已经生成但尚未应用的报告'})
  if(kind==='Wait and Question'){h.runtime.applyResult(r.resultId);h.runtime.endAssignment(c)}
 })
 const before=f.snapshot()
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.snapshot()).toEqual(before)
})

it('preserves a queried legacy Task control revision even when it has no new Inbox ownership or Worker Run',()=>{
 const f=fixture()
 const taskId=f.edit(({db,inbox})=>{
  const taskId=new TaskControl(db).createTask('assistant','历史召回对象'),router=new RouterState(db,f.owner)
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'legacy-query',content:'查询历史召回对象'})
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1})
  const b=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'查询历史召回对象'}]}})
  new RouterContext(db).search({sessionId:'assistant',epochId:epoch.epochId,batchId:b.batchId},{requestKey:'legacy-ref',query:taskId})
  return taskId
 })
 backup(f.home,f.archive)
 f.edit(({db})=>new TaskControl(db).control(taskId,'pause',1,'用户在查询之后明确暂停'))
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence: tasks')
 expect(f.edit(({db})=>db.readTx(d=>d.prepare('SELECT control_intent,control_revision FROM tasks WHERE id=?').get(taskId)))).toEqual({control_intent:'pause',control_revision:2})
})

it('retains unknown Router usage after all inputs, projections and batch decisions have settled',()=>{
 const f=fixture();backup(f.home,f.archive)
 f.edit(({db,inbox})=>{
  const router=new RouterState(db,f.owner),input=inbox.admit({sessionId:'assistant',clientMessageId:'router-only',content:'只记录这条闲聊，不建任务。'})
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1}),b=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'只记录这条闲聊，不建任务。'}]}})
  db.writeTx(d=>{
   d.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('router-selection',epoch.executionSessionId,1,1,null,null,null,1,'digest','[]','selected',null,1)
   d.prepare("INSERT INTO rsi_wire_attempts VALUES('router-wire','router-selection',1,NULL,'fixture','model','digest',100,10,100,10000,'admitted',NULL,1)").run()
   router.reserveWireIn(d,epoch,b.batchId,'router-wire',200)
  })
  router.settleWire('router-wire',{state:'unknown'})
  const decisions=[{inputId:input.inputId,kind:'ignore' as const,reply:'已记录。'}]
  router.storeProposal(b,JSON.stringify({decisions}));inbox.commit({sessionId:'assistant',requestKey:b.requestKey,decisions});router.markApplied(b)
  for(const p of inbox.outbox('assistant'))inbox.markProjected(p.projectionId,p.messageId)
  expect(db.readTx(d=>d.prepare("SELECT 1 FROM assistant_inputs WHERE state IN ('pending_route','assigned')").get())).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM task_runs').get())).toBeUndefined()
 })
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.edit(({db})=>db.readTx(d=>d.prepare('SELECT state,reserved_tokens FROM router_model_charges').all()))).toEqual([{state:'unknown',reserved_tokens:200}])
})

it('restores an unchanged nonempty schema14 cognition archive while migrating additive intent fields',()=>{
 const root=mkdtempSync(join(tmpdir(),'assistant-restore-v14-'));roots.push(root)
 const home=join(root,'home'),dir=join(home,'cluskit'),archive=join(root,'archive')
 mkdirSync(dir,{recursive:true,mode:0o700});writeFileSync(join(dir,'instance.key'),randomBytes(32),{mode:0o600})
 const file=join(dir,'ops.db'),old=new DatabaseSync(file)
 try{
  const names=['001_init','002_controlled_mcp','003_cluster_ledger','004_operations','005_benchmark_delivery','006_context_rsi','007_chart_receipts','008_mcp_usability','009_mcp_risk','010_mcp_business_plans','011_assistant_rebind','012_benchmark_proposals','013_assistant_inbox','014_task_runs']
  for(const [i,name] of names.entries()){
   old.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name+'.sql',import.meta.url),'utf8'))
   old.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'historical '+name)
  }
  old.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant'); INSERT INTO assistant_sources VALUES('source','assistant','owner_ui','owner',1,1,1,1); INSERT INTO assistant_threads VALUES('thread','source',NULL,1); INSERT INTO assistant_triggers VALUES('trigger','source','event','digest','{\"content\":\"既有未处理原话\"}','thread',1,1); INSERT INTO assistant_inputs VALUES('input','admission','trigger','assistant',NULL,'pending_route','pending_route',1,1)")
 }finally{old.close();chmodSync(file,0o600)}
 backup(home,archive)
 expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true})
 const current=openStore(home,()=>{})
 try{
  expect(current.db.schemaVersion()).toBe(latestSchemaVersion)
  expect(current.db.readTx(d=>d.prepare('SELECT input_id,state,parent_input_id,fragment_content FROM assistant_inputs').all())).toEqual([{input_id:'input',state:'pending_route',parent_input_id:null,fragment_content:null}])
 }finally{current.close()}
})

it.each(['checkpoint','Task contract closure','wire proof','native JSONL','material bytes'] as const)(
 'refuses changed %s even when the original open Run exists in both databases',kind=>{
 const f=fixture(),claim=f.edit(h=>{h.create();const c=h.runtime.claimNext()!;charge(h,c);return c})
 mkdirSync(join(f.home,'sessions'),{recursive:true});mkdirSync(join(f.home,'workspace','materials'),{recursive:true})
 const log=join(f.home,'sessions',claim.executionSessionId+'.jsonl'),material=join(f.home,'workspace','materials','scope.txt')
 writeFileSync(log,'durable admitted user message\n');writeFileSync(material,'original approved scope')
 backup(f.home,f.archive)
 if(kind==='native JSONL')writeFileSync(log,'durable admitted user message\nnew assistant usage evidence\n')
 else if(kind==='material bytes')writeFileSync(material,'newer approved source bytes')
 else f.edit(h=>{
  if(kind==='checkpoint')h.runtime.checkpoint(claim,'new-checkpoint',{observed:'must survive'})
  else if(kind==='Task contract closure')h.db.writeTx(d=>d.prepare('UPDATE tasks SET title=? WHERE id=?').run('新任务标题',claim.taskId))
  else h.db.writeTx(d=>d.prepare("INSERT INTO rsi_transport_proofs VALUES('wire',1,?,100,10,100,'armed',NULL,2,'legacy')").run('a'.repeat(64)))
 })
 const before=f.snapshot(),bytes=readFileSync(log),materialBytes=readFileSync(material)
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.snapshot()).toEqual(before);expect(readFileSync(log)).toEqual(bytes);expect(readFileSync(material)).toEqual(materialBytes)
})

it('restores an exact sealed cognition snapshot under quarantine and retains unknown charges, Waits and fixed deliveries',()=>{
 const f=fixture(),claim=f.edit(h=>{
  h.create();const c=h.runtime.claimNext()!;charge(h,c)
  const r=h.runtime.storeResult(c,'waiting',{kind:'waiting',summary:'等待用户决定',question:{prompt:'是否继续？'}})
  h.runtime.applyResult(r.resultId);h.runtime.endAssignment(c);return c
 })
 const before=f.snapshot();backup(f.home,f.archive)
 expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true})
 f.edit(h=>{
  expect(h.runtime.claimNext()).toBeUndefined()
  expect(h.runtime.budget(claim)).toMatchObject({calls:1,reservedTokens:200,unknown:1})
  expect(h.runtime.questions('assistant')).toHaveLength(1)
  expect(h.db.readTx(d=>d.prepare('SELECT message_id FROM run_deliveries').get()?.message_id)).toBe(claim.inputs[0]!.messageId)
 })
 const after=f.snapshot()
 expect(after.charges).toEqual(before.charges);expect(after.waits).toEqual(before.waits);expect(after.questions).toEqual(before.questions)
 expect(after.results).toEqual(before.results)
})

it('explicitly refuses a schema13 archive for a target with new Run evidence before empty migrated tables can mask it',()=>{
 const f=fixture(),legacy=join(f.root,'legacy');mkdirSync(join(legacy,'cluskit'),{recursive:true,mode:0o700})
 writeFileSync(join(legacy,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 const file=join(legacy,'cluskit','ops.db'),raw=new DatabaseSync(file)
 try{
  const names=['001_init','002_controlled_mcp','003_cluster_ledger','004_operations','005_benchmark_delivery','006_context_rsi','007_chart_receipts','008_mcp_usability','009_mcp_risk','010_mcp_business_plans','011_assistant_rebind','012_benchmark_proposals','013_assistant_inbox']
  for(const [index,name] of names.entries()){
   raw.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name+'.sql',import.meta.url),'utf8'))
   raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(index+1,name)
  }
 }finally{raw.close()}
 chmodSync(file,0o600);backup(legacy,f.archive);f.edit(h=>h.create())
 const before=f.snapshot()
 expect(()=>f.restoreCurrent()).toThrow('identity requires archive schema 20')
 expect(f.snapshot()).toEqual(before)
})

it('allows a reviewed rollback once cognition is fully settled and its historical model usage is known',()=>{
 const f=fixture();backup(f.home,f.archive)
 f.edit(h=>{
  h.create();const c=h.runtime.claimNext()!;charge(h,c)
  h.runtime.settleWire('wire',{state:'known',usage:{inputTokens:20,outputTokens:8}})
  for(const delivery of h.runtime.deliveries(c)){h.runtime.markDelivered(c,delivery.messageId,2);h.runtime.markIncluded(c,delivery.messageId,1)}
  for(const input of c.frozenInputs)h.runtime.ackInput(c,{requestKey:'ack:'+input.inputId,inputId:input.inputId,expectedOwnershipRevision:input.ownershipRevision})
  const r=h.runtime.storeResult(c,'ready',{kind:'ready',summary:'已知用量且已经验收的只读报告'})
  h.runtime.applyResult(r.resultId);h.runtime.endAssignment(c)
  h.runtime.accept({sessionId:'assistant',taskId:c.taskId,expectedRevision:1,expectedControlRevision:1,reportId:r.resultId,requestKey:'accept'})
  for(const p of h.inbox.outbox('assistant'))h.inbox.markProjected(p.projectionId,p.messageId)
 })
 expect(f.snapshot().charges).toMatchObject([{state:'known'}])
 expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true})
 expect(f.snapshot().charges).toEqual([])
})
