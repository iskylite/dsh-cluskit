import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {afterEach,expect,it} from 'vitest'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {SourceSubscriptions,type SourceEventInput} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {TaskRuntime,type WorkerClaim} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const off of cleanup.splice(0).reverse())off()})
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'source-restore-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}))
 const home=join(root,'home'),archive=join(root,'archive'),init=openStore(home,()=>{})
 init.db.writeTx(d=>{d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()});init.close()
 let owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close())
 function edit<T>(fn:(h:{db:OpsDatabase;inbox:AssistantInbox;runtime:TaskRuntime;sources:SourceSubscriptions;tasks:TaskControl})=>T){
  const h=openStore(home,()=>{}),db=h.db,sources=new SourceSubscriptions(db)
  sources.registerPublisher('health',(_d,_p,raw)=>{if(!raw||typeof raw!=='object'||!('eventId'in raw))throw Error('invalid_source_event');return raw as SourceEventInput})
  try{return fn({db,sources,inbox:new AssistantInbox(db),runtime:new TaskRuntime(db,owner),tasks:new TaskControl(db)})}finally{h.close()}
 }
 const snapshot=()=>edit(({db})=>db.readTx(d=>Object.fromEntries(['assistant_sources','assistant_threads','assistant_triggers','assistant_inputs','assistant_input_ownership','assistant_input_owner_actions','source_ports','source_events','source_input_origins','source_subscriptions','source_deliveries','source_quarantine','source_ingest_batches','source_owner_actions','task_runs','run_inputs','run_input_snapshots','run_worker_input_actions'].map(table=>[table,d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]))))
 const restoreCurrent=()=>{
  owner.close()
  try{return restore(home,archive)}finally{owner=acquireRuntimeOwner(home,'embedded')}
 }
 return {root,home,archive,edit,snapshot,restoreCurrent,get epoch(){return owner.epoch}}
}
function configure(sources:SourceSubscriptions){return sources.configureOwner({sessionId:'assistant',kind:'health',scope:{objectRef:'node-1'},mode:'auto',expectedRevision:0,requestKey:'configure'})}
function event(id='health-1'):SourceEventInput{return {eventId:id,sourceRevision:'1',content:'可信只读温度回执',occurredAt:10,payload:{temperature:60}}}
function create(inbox:AssistantInbox){const a=inbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content:'来源输入登记任务'});const taskId=inbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:'来源登记'}]}).results[0]!.taskId!;return {taskId,inputId:a.inputId}}
function include(runtime:TaskRuntime,c:WorkerClaim){for(const delivery of runtime.deliveries(c)){runtime.markDelivered(c,delivery.messageId,2);runtime.markIncluded(c,delivery.messageId,1)}}

it('protects an enabled Source configuration and cursor without any Inbox, ownership or Run obligation',()=>{
 const f=fixture();backup(f.home,f.archive)
 f.edit(({sources,db})=>{configure(sources);expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_inputs').get()?.n)).toBe(0)})
 const before=f.snapshot();expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:')
 expect(f.snapshot()).toEqual(before)
})

it('protects unacknowledged context delivery independently of own input and managed Tasks',()=>{
 const f=fixture();backup(f.home,f.archive)
 f.edit(({db,sources,tasks})=>{
  const taskId=tasks.createTask('assistant','仅订阅背景的历史任务'),p=configure(sources)
  sources.subscribeOwner({sessionId:'assistant',sourceId:p.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,fromSequence:0,requestKey:'context'})
  sources.publisher(p.sourceId,p.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:event()}]})
  expect(db.readTx(d=>d.prepare("SELECT 1 FROM assistant_inputs WHERE state IN ('pending_route','assigned')").get())).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM assistant_input_ownership').get())).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM task_runs').get())).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT input_mode,state FROM source_deliveries').get())).toEqual({input_mode:'context',state:'queued'})
 })
 const before=f.snapshot();expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:');expect(f.snapshot()).toEqual(before)
})

it('retains Source subscription Task contracts even if the Task has never entered the Inbox or runtime',()=>{
 const f=fixture(),taskId=f.edit(({sources,tasks})=>{const id=tasks.createTask('assistant','背景订阅对象'),p=configure(sources);sources.subscribeOwner({sessionId:'assistant',sourceId:p.sourceId,taskId:id,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'context'});return id})
 backup(f.home,f.archive);f.edit(({tasks})=>tasks.control(taskId,'pause',1,'备份后明确暂停'))
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence: tasks')
})

it('restores exact Source events, quarantine, ingest and owner receipts while fencing the old publisher generation',()=>{
 const f=fixture(),port=f.edit(({sources,tasks})=>{
  const taskId=tasks.createTask('assistant','背景订阅对象'),p=configure(sources)
  sources.subscribeOwner({sessionId:'assistant',sourceId:p.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'context'})
  sources.publisher(p.sourceId,p.revision).ingest({expectedCursor:0,nextCursor:2,records:[{position:1,event:event()},{position:2,event:null}]});return p
 })
 const before=f.snapshot();backup(f.home,f.archive);expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true});expect(f.snapshot()).toEqual(before)
 f.edit(({db,sources,runtime})=>{
  expect(()=>sources.publisher(port.sourceId,port.revision)).toThrow('recovery_quarantine')
  expect(runtime.claimNext()).toBeUndefined();releaseReviewed(db,f.home,2,'reviewed exact Source history')
  expect(()=>sources.publisher(port.sourceId,port.revision).ingest({expectedCursor:2,nextCursor:3,records:[{position:3,event:event('next')}]})).toThrow('source_revision_conflict')
 })
 expect(f.snapshot()).toEqual(before)
})

it('seals real context-mode frozen provenance and revision-zero acknowledgement without manufacturing ownership',()=>{
 const f=fixture(),claim=f.edit(({inbox,runtime,sources,db})=>{
  const task=create(inbox),first=runtime.claimNext()!;include(runtime,first)
  const waiting=runtime.storeResult(first,'wait',{kind:'waiting',summary:'待明确补充',question:{prompt:'是否读取下一份背景？'}})
  runtime.applyResult(waiting.resultId);runtime.endAssignment(first)
  const port=configure(sources)
  sources.subscribeOwner({sessionId:'assistant',sourceId:port.sourceId,taskId:task.taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'context'})
  sources.publisher(port.sourceId,port.revision).ingest({expectedCursor:0,nextCursor:1,records:[{position:1,event:event()}]})
  const question=runtime.questions('assistant')[0]!
  runtime.answer({sessionId:'assistant',questionId:question.questionId,expectedVersion:question.version,requestKey:'answer',answer:'读取已订阅的只读背景'})
  const next=runtime.claimNext()!,context=next.frozenInputs.find(input=>input.inputMode==='context')!
  expect(context).toBeDefined();expect(context.ownershipRevision).toBe(0);expect(context.contextRefs).toHaveLength(1)
  include(runtime,next);runtime.ackInput(next,{requestKey:'ack-context',inputId:context.inputId,expectedOwnershipRevision:0})
  expect(db.readTx(d=>d.prepare('SELECT 1 FROM assistant_input_ownership WHERE input_id=?').get(context.inputId))).toBeUndefined()
  expect(db.readTx(d=>d.prepare('SELECT state FROM source_deliveries WHERE input_id=?').get(context.inputId)?.state)).toBe('acknowledged')
  return next
 })
 const before=f.snapshot();backup(f.home,f.archive);expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true});expect(f.snapshot()).toEqual(before)
 f.edit(({runtime,db})=>{
  expect(f.epoch).not.toBe(claim.ownerEpoch)
  expect(claim.generation).toBe(1)
  expect(db.getRuntimeState().recovery_generation).toBe(2)
  expect(runtime.claimNext()).toBeUndefined();
  const writes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
  const beforeAttempt=writes()
  expect(()=>runtime.ackInput(claim,{requestKey:'ack-context',inputId:claim.frozenInputs.find(i=>i.inputMode==='context')!.inputId,expectedOwnershipRevision:0})).toThrow('stale_runtime_assignment')
  expect(writes()).toBe(beforeAttempt)
 })
})

it.each(['ack','handback'] as const)('preserves a newer authenticated Worker %s receipt against an old archive',kind=>{
 const f=fixture(),claim=f.edit(({inbox,runtime})=>{create(inbox);const c=runtime.claimNext()!;include(runtime,c);return c})
 backup(f.home,f.archive)
 f.edit(({runtime})=>{const input=claim.frozenInputs[0]!,q={requestKey:'worker-action',inputId:input.inputId,expectedOwnershipRevision:input.ownershipRevision};if(kind==='ack')runtime.ackInput(claim,q);else runtime.handbackInput(claim,{...q,reason:'明确归还本次原话'})})
 const before=f.snapshot();expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:');expect(f.snapshot()).toEqual(before)
})

it.each(['ack','handback'] as const)('restores exact frozen inputs and %s receipts without reviving old Run authority',kind=>{
 const f=fixture(),claim=f.edit(({inbox,runtime})=>{create(inbox);const c=runtime.claimNext()!;include(runtime,c);const input=c.frozenInputs[0]!,q={requestKey:'worker-action',inputId:input.inputId,expectedOwnershipRevision:input.ownershipRevision};if(kind==='ack')runtime.ackInput(c,q);else runtime.handbackInput(c,{...q,reason:'明确归还本次原话'});return c})
 const before=f.snapshot();backup(f.home,f.archive);expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true});expect(f.snapshot()).toEqual(before)
 f.edit(({runtime,db})=>{
  expect(f.epoch).not.toBe(claim.ownerEpoch)
  expect(claim.generation).toBe(1)
  expect(db.getRuntimeState().recovery_generation).toBe(2)
  expect(runtime.claimNext()).toBeUndefined();releaseReviewed(db,f.home,2,'reviewed old Worker evidence');
  const writes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
  const beforeAttempt=writes()
  expect(()=>runtime.ackInput(claim,{requestKey:'worker-action',inputId:claim.frozenInputs[0]!.inputId,expectedOwnershipRevision:claim.frozenInputs[0]!.ownershipRevision})).toThrow('stale_runtime_assignment')
  expect(writes()).toBe(beforeAttempt)
 })
 expect(f.snapshot()).toEqual(before)
})

it('refuses an old active archive after the current Task and ownership were actually acknowledged and accepted',()=>{
 const f=fixture(),claim=f.edit(({inbox,runtime})=>{create(inbox);const c=runtime.claimNext()!;include(runtime,c);return c})
 backup(f.home,f.archive)
 f.edit(({runtime,inbox,db})=>{
  const input=claim.frozenInputs[0]!;runtime.ackInput(claim,{requestKey:'ack',inputId:input.inputId,expectedOwnershipRevision:input.ownershipRevision})
  const result=runtime.storeResult(claim,'ready',{kind:'ready',summary:'实际只读报告'});runtime.applyResult(result.resultId);runtime.endAssignment(claim)
  runtime.accept({sessionId:'assistant',taskId:claim.taskId,expectedRevision:1,expectedControlRevision:1,reportId:result.resultId,requestKey:'accept'})
  for(const p of inbox.outbox('assistant'))inbox.markProjected(p.projectionId,p.messageId)
  expect(db.readTx(d=>d.prepare("SELECT 1 FROM tasks WHERE status NOT IN ('completed','cancelled')").get())).toBeUndefined()
  expect(db.readTx(d=>d.prepare("SELECT 1 FROM assistant_inputs WHERE state IN ('pending_route','assigned')").get())).toBeUndefined()
 })
 const before=f.snapshot();expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence:');expect(f.snapshot()).toEqual(before)
})

function historical(root:string,version:number){
 const home=join(root,'historical-'+version),dir=join(home,'cluskit');mkdirSync(dir,{recursive:true,mode:0o700});writeFileSync(join(dir,'instance.key'),randomBytes(32),{mode:0o600})
 const file=join(dir,'ops.db'),db=new DatabaseSync(file),migrationDir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 try{for(const name of readdirSync(migrationDir).filter(name=>/^\d{3}_.*\.sql$/u.test(name)).sort().slice(0,version)){db.exec(readFileSync(new URL(name,migrationDir),'utf8'));db.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}}finally{db.close();chmodSync(file,0o600)}
 return home
}

it.each([17,18])('does not let migration of a schema%s archive manufacture absent new Source/Worker facts',version=>{
 const f=fixture(),old=historical(f.root,version);backup(old,f.archive)
 f.edit(({sources,inbox,runtime})=>{if(version===17)configure(sources);else{create(inbox);const c=runtime.claimNext()!;include(runtime,c);runtime.ackInput(c,{requestKey:'ack',inputId:c.frozenInputs[0]!.inputId,expectedOwnershipRevision:c.frozenInputs[0]!.ownershipRevision})}})
 const before=f.snapshot();expect(()=>f.restoreCurrent()).toThrow('identity requires archive schema 20');expect(f.snapshot()).toEqual(before)
})

it('upgrades an actual nonempty schema17 own Run without inventing context provenance or Worker receipts',()=>{
 const f=fixture(),old=historical(f.root,17),db=new OpsDatabase(join(old,'cluskit','ops.db'),false)
 try{
  db.writeTx(d=>d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
  const input={inputId:'legacy-input'},taskId=new TaskControl(db).createTask('assistant','历史未发出的任务')
  db.writeTx(d=>{const payload=JSON.stringify({sessionId:'assistant',clientMessageId:'legacy-own',content:'旧原话仍待处理',materialIds:[]});d.prepare("INSERT INTO assistant_sources(source_id,session_id,kind,actor,created_at) VALUES('assistant:assistant','assistant','owner_ui','owner',1)").run();d.prepare("INSERT INTO assistant_threads VALUES('legacy-thread','assistant:assistant',NULL,1)").run();d.prepare('INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,1,1)').run('legacy-trigger','assistant:assistant','legacy-own',createHash('sha256').update(payload).digest('hex'),payload,'legacy-thread');d.prepare("INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,state,admission_state,created_at,updated_at) VALUES('legacy-input','legacy-admission','legacy-trigger','assistant','pending_route','pending_route',1,1)").run()})
  // Authoritative historical initialization: queued, never claimed, no model or success is fabricated.
  db.writeTx(d=>{const contract=d.prepare('SELECT content_digest FROM task_revisions WHERE task_id=?').get(taskId)!
   d.prepare("INSERT INTO task_runs VALUES('legacy-run',?,1,?,1,1,'admission',?,1,'initial','readonly_worker','queued',NULL,0,1,8,131072,1,1)").run(taskId,contract.content_digest!,input.inputId)
   d.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','assigned',1,1,1)").run(input.inputId,taskId)
   d.prepare("UPDATE assistant_inputs SET state='assigned',task_id=? WHERE input_id=?").run(taskId,input.inputId)
   d.prepare("INSERT INTO run_inputs VALUES('legacy-run',?,1,0,'unread')").run(input.inputId)
  })
 }finally{db.close()}
 const archive=join(f.root,'legacy-archive');backup(old,archive);expect(restore(old,archive)).toMatchObject({generation:2,quarantined:true})
 const restored=openStore(old,()=>{});try{expect(restored.db.schemaVersion()).toBe(latestSchemaVersion);expect(restored.db.readTx(d=>d.prepare('SELECT input_id,input_mode FROM run_inputs').all())).toEqual([{input_id:restored.db.readTx(d=>d.prepare('SELECT input_id FROM assistant_inputs').get()!.input_id),input_mode:'own'}]);expect(restored.db.readTx(d=>d.prepare('SELECT count(*) n FROM run_input_snapshots').get()?.n)).toBe(0);expect(restored.db.readTx(d=>d.prepare('SELECT count(*) n FROM run_worker_input_actions').get()?.n)).toBe(0)}finally{restored.close()}
})

it.each(['late','bad','exact','empty'] as const)('checks retired Source history with no pending work: %s',kind=>{
 const f=fixture()
 const q={sessionId:'assistant',kind:'health' as const,scope:{objectRef:'node-1'},mode:'observe' as const}
 const off=f.edit(({sources})=>sources.configureOwner({...q,enabled:false,expectedRevision:0,requestKey:'off'}))
 const retired=f.snapshot()
 if(kind!=='exact')backup(f.home,f.archive)
 f.edit(({sources,db})=>{
  const p=sources.configureOwner({...q,enabled:true,expectedRevision:off.revision,requestKey:'on'})
  const events=kind==='empty'?[]:kind==='bad'?[null]:[event('late'),null]
  const records=events.map((item,i)=>({position:i+1,event:item}))
  const batch=sources.publisher(p.sourceId,p.revision).ingest({expectedCursor:0,nextCursor:records.length,records})
  expect(batch).toMatchObject({stored:records.length===2?1:0,quarantined:records.length?1:0,queued:0,cursor:records.length})
  sources.configureOwner({...q,enabled:false,expectedRevision:p.revision,requestKey:'off-again'})
  expect(db.readTx(d=>d.prepare('SELECT state,admission_state,task_id FROM assistant_inputs').all()))
   .toEqual(records.length===2?[{state:'handled',admission_state:'readonly',task_id:null}]:[])
 })
 const before=f.snapshot()
 if(kind==='exact')backup(f.home,f.archive)
 if(kind==='late'||kind==='bad'){
  expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence: '+(kind==='bad'?'source_quarantine':'source_events'))
  expect(f.snapshot()).toEqual(before)
 }else{
  expect(f.restoreCurrent()).toMatchObject({generation:2,quarantined:true})
  expect(f.snapshot()).toEqual(kind==='empty'?retired:before)
 }
})

it.each(['original','batch','owner receipt'] as const)('rejects a closed Source fork with the same cursor but another %s',kind=>{
 const f=fixture()
 const p=f.edit(({sources})=>configure(sources))
 const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
 // Reconstruct these fixed, sorted wire objects independently of the publisher.
 const original=(temperature:number)=>({content:'可信只读温度回执',eventId:'late',occurredAt:10,payload:{temperature},sourceRevision:'1'})
 if(kind!=='original')f.edit(({sources})=>sources.publisher(p.sourceId,p.revision).ingest({
  expectedCursor:0,nextCursor:1,records:[{position:1,event:original(60)}],
 }))
 // Both branches start with the same owner, generation and Source identity.
 // Only use this independent empty-site fixture; never edit a backup or its seal.
 const seed=join(f.root,'seed'),other=join(f.root,'other')
 backup(f.home,seed)
 mkdirSync(join(other,'cluskit'),{recursive:true,mode:0o700})
 writeFileSync(join(other,'cluskit','ops.db'),readFileSync(join(seed,'cluskit','ops.db')),{mode:0o600})
 writeFileSync(join(other,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 function retire(db:OpsDatabase,side:'A'|'B'){
  const sources=new SourceSubscriptions(db,()=>1000)
  sources.registerPublisher('health',(_d,_port,row)=>row as SourceEventInput)
  const item=original(kind==='original'&&side==='B'?61:60),raw=JSON.stringify(item)
  const expectedCursor=kind==='original'?0:1
  const positions=kind==='original'?[1]:[kind==='batch'&&side==='B'?3:2,4]
  const batch={expectedCursor,nextCursor:positions.at(-1)!,records:positions.map(position=>({event:item,position}))}
  const result=sources.publisher(p.sourceId,p.revision).ingest(batch)
  const key=kind==='owner receipt'?'off-'+side:'off'
  const closed=sources.configureOwner({sessionId:'assistant',kind:'health',scope:{objectRef:'node-1'},mode:'auto',enabled:false,expectedRevision:p.revision,requestKey:key})
  return db.readTx(d=>{
   const e=d.prepare('SELECT raw_json,event_digest FROM source_events').get()!
   expect(e).toEqual({raw_json:raw,event_digest:sha(JSON.stringify({event:item,raw}))})
   const ingested=d.prepare('SELECT params_digest,receipt_json FROM source_ingest_batches WHERE expected_cursor=?').get(expectedCursor)!
   expect(ingested).toEqual({params_digest:sha(JSON.stringify(batch)),receipt_json:JSON.stringify(result)})
   const owner=d.prepare("SELECT request_key,receipt_json FROM source_owner_actions WHERE kind='configure' AND request_key=?").get(key)!
   expect(owner).toEqual({request_key:key,receipt_json:JSON.stringify(closed)})
   return {original:e,ingested,owner,closed}
  })
 }
 const a=f.edit(({db})=>retire(db,'A'))
 const alternate=openStore(other,()=>{})
 try{
  const b=retire(alternate.db,'B')
  expect(b.closed).toEqual(a.closed)
  expect(b.ingested.receipt_json).toBe(a.ingested.receipt_json)
  if(kind==='original')expect(b.original).not.toEqual(a.original)
  else expect(b.original).toEqual(a.original)
  if(kind==='owner receipt'){expect(b.ingested).toEqual(a.ingested);expect(b.owner).not.toEqual(a.owner)}
  else expect(b.ingested.params_digest).not.toBe(a.ingested.params_digest)
 }finally{alternate.close()}
 backup(other,f.archive)
 const before=f.snapshot()
 const table={original:'source_events',batch:'source_ingest_batches','owner receipt':'source_owner_actions'}[kind]
 expect(()=>f.restoreCurrent()).toThrow('target has unrepresented live evidence: '+table)
 expect(f.snapshot()).toEqual(before)
})
