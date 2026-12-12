import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {afterEach,expect,it} from 'vitest'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantIdentity,assertAssistantDisplayIn,assertTaskAssistantIn,assertMaterialAssistantIn} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {SourceSubscriptions,type SourceEventInput} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'

const clean:(()=>void)[]=[]
afterEach(()=>{for(const off of clean.splice(0).reverse())off()})
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'identity-review-'));clean.push(()=>rmSync(root,{recursive:true,force:true}))
 const home=join(root,'home'),archive=join(root,'archive'),init=openStore(home,()=>{})
 new AssistantIdentity(init.db).bind('A')
 init.db.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run());init.close()
 let owner=acquireRuntimeOwner(home,'embedded');clean.push(()=>owner.close())
 function edit<T>(fn:(h:{db:typeof init.db;identity:AssistantIdentity;inbox:AssistantInbox;tasks:TaskControl;runtime:TaskRuntime;router:RouterState;sources:SourceSubscriptions})=>T){
  const handle=openStore(home,()=>{}),db=handle.db,sources=new SourceSubscriptions(db)
  sources.registerPublisher('health',(_d,_p,event)=>{if(!event||typeof event!=='object'||!('eventId'in event))throw Error('invalid_source_event');return event as SourceEventInput})
  try{return fn({db,identity:new AssistantIdentity(db),inbox:new AssistantInbox(db),tasks:new TaskControl(db),runtime:new TaskRuntime(db,owner),router:new RouterState(db,owner),sources})}finally{handle.close()}
 }
 const rebind=()=>edit(h=>h.identity.rebind({sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'A-to-B',cutoff:10}))
 const restoreCurrent=()=>{
  owner.close()
  try{return restore(home,archive)}finally{
   owner=acquireRuntimeOwner(home,'embedded')
  }
 }
 return {home,archive,edit,rebind,restoreCurrent}
}
const create=(inbox:AssistantInbox,sid='A')=>{const a=inbox.admit({sessionId:sid,clientMessageId:randomUUID(),content:'审核用只读任务'});return inbox.commit({sessionId:sid,requestKey:randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:'审核任务'}]}).results[0]!.taskId!}

it('never promotes pre-membership B Tasks/materials or post-retirement ordinary A objects',()=>{
 const f=fixture(),before=f.edit(({tasks,db})=>{
  const taskId=tasks.createTask('B','旧普通B任务')
  // Historical normal material fixture: no task/result/approval or successful execution is manufactured.
  db.writeTx(d=>d.prepare("INSERT INTO materials VALUES('private-B','B','materials/private.txt','text/plain',4,?,1)").run('0'.repeat(64)))
  return taskId
 })
 f.rebind()
 f.edit(({db,tasks})=>{
  expect(()=>db.readTx(d=>assertTaskAssistantIn(d,'B',before))).toThrow('assistant_task_scope_denied')
  expect(()=>db.readTx(d=>assertMaterialAssistantIn(d,'B','private-B'))).toThrow('material_scope_denied')
  const retired=tasks.createTask('A','退役A普通新任务')
  db.writeTx(d=>d.prepare("INSERT INTO materials VALUES('private-A-after','A','materials/private.txt','text/plain',4,?,2)").run('1'.repeat(64)))
  expect(()=>db.readTx(d=>assertTaskAssistantIn(d,'B',retired))).toThrow('assistant_task_scope_denied')
  expect(()=>db.readTx(d=>assertMaterialAssistantIn(d,'B','private-A-after'))).toThrow('material_scope_denied')
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM assistant_task_owners WHERE task_id=?').get(retired))).toBeUndefined()
  const current=tasks.createTask('B','当前展示明确新任务')
  expect(db.readTx(d=>assertTaskAssistantIn(d,'B',current)).id).toBe(current)
 })
})

it('keeps A Task provenance and a current Worker while removing A owner-input authority',()=>{
 const f=fixture(),claim=f.edit(({inbox,runtime})=>{create(inbox);return runtime.claimNext()!}),oldAssistant=f.edit(({identity})=>identity.current()!.assistantId)
 const bound=f.rebind()
 expect(bound.assistantId).toBe(oldAssistant)
 f.edit(({db,runtime,inbox})=>{
  expect(db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(claim.taskId)?.session_id)).toBe('A')
  expect(()=>runtime.assertCurrent(claim)).not.toThrow()
  expect(db.readTx(d=>assertTaskAssistantIn(d,'B',claim.taskId)).id).toBe(claim.taskId)
  expect(()=>db.readTx(d=>assertAssistantDisplayIn(d,'A'))).toThrow('assistant_scope_denied')
  expect(()=>inbox.admit({sessionId:'A',clientMessageId:'retired-owner',content:'旧展示不能签新命令'})).toThrow('assistant_scope_denied')
  expect(inbox.admit({sessionId:'B',clientMessageId:'new-owner',content:'当前展示的新消息'}).state).toBe('pending_route')
 })
})

it('continues a pinned owned Source after rebinding without making its event a new owner mandate',()=>{
 const f=fixture(),port=f.edit(({sources})=>sources.configureOwner({sessionId:'A',kind:'health',scope:{objectRef:'node'},mode:'auto',expectedRevision:0,requestKey:'source'}))
 const assistant=f.rebind().assistantId
 f.edit(({sources,db,inbox})=>{
  const receipt=sources.publisher(port.sourceId,port.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:{eventId:'health-event',sourceRevision:'1',occurredAt:1,content:'旧Source新只读事实',payload:{temperature:60}}}]})
  expect(receipt.stored).toBe(1)
  const event=db.readTx(d=>d.prepare('SELECT * FROM source_events WHERE source_id=?').get(port.sourceId))!
  expect(db.readTx(d=>d.prepare('SELECT assistant_id FROM assistant_input_owners WHERE input_id=?').get(event.input_id!)?.assistant_id)).toBe(assistant)
  expect(db.readTx(d=>d.prepare('SELECT session_id FROM assistant_inputs WHERE input_id=?').get(event.input_id!)?.session_id)).toBe('A')
  expect(inbox.pending('B')).toEqual([])
 })
})

it('keeps a Router epoch across display change and creates B input decisions with B provenance',()=>{
 const f=fixture(),epoch=f.edit(({router})=>router.ensureEpoch({sourceSessionId:'A',modelRef:'fixture/model',policyRevision:1}))
 f.rebind()
 f.edit(({inbox,router,db})=>{
  router.assertCurrent(epoch)
  const input=inbox.admit({sessionId:'B',clientMessageId:'B-origin',content:'B来源的新任务'}),b=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'B来源的新任务'}]}})
  const decisions=[{inputId:input.inputId,kind:'accept' as const,title:'B新任务'}]
  router.storeProposal(b,JSON.stringify({decisions}));const result=inbox.commit({sessionId:'A',requestKey:b.requestKey,decisions});router.markApplied(b)
  expect(db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(result.results[0]!.taskId!)?.session_id)).toBe('B')
  expect(inbox.outbox('B').some(p=>p.inputId===input.inputId)).toBe(true)
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM router_epochs').get()?.n)).toBe(1)
 })
})

it('ties receipt replay to exact cutoff and CAS parameters, and refuses A to B to A identity reuse',()=>{
 const f=fixture(),request={sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'A-to-B',cutoff:10},first=f.rebind()
 f.edit(({identity,db})=>{
  expect(identity.rebind(request)).toEqual({...first,duplicate:true})
  expect(()=>identity.rebind({...request,cutoff:11})).toThrow('request_key_conflict')
  expect(()=>identity.rebind({sessionId:'B',targetSessionId:'C',expectedRevision:1,requestKey:'stale',cutoff:20})).toThrow('assistant_binding_conflict')
  expect(()=>identity.rebind({sessionId:'B',targetSessionId:'A',expectedRevision:2,requestKey:'cycle',cutoff:20})).toThrow('assistant_target_scope_denied')
  expect(identity.current()).toMatchObject({displaySessionId:'B',revision:2})
  expect(db.readTx(d=>d.prepare('SELECT cutoff_seq FROM mcp_retired_assistants WHERE session_id=?').get('A')?.cutoff_seq)).toBe(10)
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_binding_receipts').get()?.n)).toBe(1)
 })
})

it('reprojects fixed business IDs with stable per-display message IDs without copying native history',()=>{
 const f=fixture(),original=f.edit(({inbox})=>{const input=inbox.admit({sessionId:'A',clientMessageId:'fixed-projection',content:'只记录这条原话'});inbox.commit({sessionId:'A',requestKey:'ignore',decisions:[{inputId:input.inputId,kind:'ignore',reply:'已记录。'}]});const rows=inbox.outbox('A');for(const row of rows)inbox.markProjected(row.projectionId,row.messageId);return rows})
 f.rebind()
 f.edit(({inbox,db})=>{
  const first=inbox.outbox('B'),again=inbox.outbox('B')
  expect(first.map(row=>row.projectionId)).toEqual(original.map(row=>row.projectionId));expect(again).toEqual(first)
  for(const row of first){expect(row.sessionId).toBe('B');expect(row.sourceSessionId).toBe('A');expect(row.messageId).not.toBe(original.find(old=>old.projectionId===row.projectionId)!.messageId);inbox.markProjected(row.projectionId,row.messageId)}
  expect(inbox.outbox('B')).toEqual([])
  expect(()=>inbox.outbox('A')).toThrow('assistant_scope_denied')
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_projection_outbox').get()?.n)).toBe(original.length)
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_projection_deliveries').get()?.n)).toBe(original.length*2)
 })
})

it('does not replay an old binding archive over a current binding with unsettled logical work',()=>{
 const f=fixture();f.edit(({inbox})=>create(inbox));backup(f.home,f.archive);f.rebind()
 const before=f.edit(({identity})=>identity.current())
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.edit(({identity})=>identity.current())).toEqual(before)
})

it('retains a newer display binding, cutoff and receipt even when there is no pending business work',()=>{
 const f=fixture();backup(f.home,f.archive);f.rebind()
 const before=f.edit(({db})=>db.readTx(d=>({binding:d.prepare('SELECT * FROM assistant_display_bindings').all(),members:d.prepare('SELECT * FROM assistant_session_members').all(),receipts:d.prepare('SELECT * FROM assistant_binding_receipts').all(),retired:d.prepare('SELECT * FROM mcp_retired_assistants').all()})))
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.edit(({db})=>db.readTx(d=>({binding:d.prepare('SELECT * FROM assistant_display_bindings').all(),members:d.prepare('SELECT * FROM assistant_session_members').all(),receipts:d.prepare('SELECT * FROM assistant_binding_receipts').all(),retired:d.prepare('SELECT * FROM mcp_retired_assistants').all()})))).toEqual(before)
})

it('upgrades an actual schema19 target/archive pair but refuses that old archive after a new binding is established',()=>{
 const root=mkdtempSync(join(tmpdir(),'identity-legacy-review-'));clean.push(()=>rmSync(root,{recursive:true,force:true}))
 const home=join(root,'home'),archive=join(root,'archive'),dir=join(home,'cluskit');mkdirSync(dir,{recursive:true,mode:0o700});writeFileSync(join(dir,'instance.key'),randomBytes(32),{mode:0o600})
 const file=join(dir,'ops.db'),raw=new DatabaseSync(file),migrations=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 try{for(const name of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/u.test(name)).sort().slice(0,19)){raw.exec(readFileSync(new URL(name,migrations),'utf8'));raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}raw.exec("INSERT INTO mcp_session_authority VALUES(1,'A')")}finally{raw.close();chmodSync(file,0o600)}
 const old=new OpsDatabase(file,false);let taskId:string
 try{taskId=new TaskControl(old).createTask('A','历史未执行事项')}finally{old.close()}
 backup(home,archive);expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true})
 const current=openStore(home,()=>{});try{expect(current.db.schemaVersion()).toBe(latestSchemaVersion);expect(new AssistantIdentity(current.db).current()).toMatchObject({displaySessionId:'A',revision:1});expect(current.db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(taskId)?.session_id)).toBe('A')}finally{current.close()}
 // A newly established logical identity is itself protected; an old archive cannot erase it under migration.
 expect(()=>restore(home,archive)).toThrow('identity requires archive schema 20')
})
