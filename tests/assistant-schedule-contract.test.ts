import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {SourceSubscriptions} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'

// Store contract only: the deterministic occurrence stands in for a reviewed
// schedule ledger row. No producer is installed on the product by this test.
const due = Date.UTC(2026,11,12,6)
const occurrence = {id:'plan-1:'+due,scheduledAtUtc:due}
const batch = {expectedCursor:0,nextCursor:1,records:[{position:1,event:occurrence}]}
function open(home:string,fresh:boolean){
 const db=new OpsDatabase(join(home,'cluskit','ops.db'),fresh,!fresh)
 const owner=acquireRuntimeOwner(home,'daemon')
 const sources=new SourceSubscriptions(db,()=>due+1)
 const runtime=new TaskRuntime(db,owner,()=>due+1)
 const inbox=new AssistantInbox(db,()=>due+1)
 if(fresh)db.writeTx(d=>d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const register=()=>sources.registerPublisher('schedule',(_tx,port,row)=>{
  if(port.scope.scheduleId!=='plan-1'||JSON.stringify(row)!==JSON.stringify(occurrence))throw Error('source_record_scope_denied')
  return {eventId:occurrence.id,sourceRevision:'1',occurredAt:due,content:'仅记录计划到期',payload:occurrence}
 })
 const assertNoWork=()=>{
  expect(sources.advance(16).queued).toBe(0)
  expect(runtime.enqueueSourceInputs(16).queued).toBe(0)
  expect(inbox.pendingForRouter('assistant')).toEqual([])
  expect(runtime.claimNext()).toBeUndefined()
  db.readTx(d=>{
   expect(d.prepare('SELECT state,admission_state,task_id FROM assistant_inputs').all()).toEqual([{state:'handled',admission_state:'readonly',task_id:null}])
   for(const table of ['work_mandates','source_deliveries','assistant_input_ownership','tasks','task_runs','run_assignments','action_proposals','ops_operations','router_model_charges','run_model_charges']){
    expect(d.prepare('SELECT count(*) n FROM '+table).get()!.n,table).toBe(0)
   }
  })
 }
 return {db,sources,inbox,register,assertNoWork,close(){owner.close();db.close()}}
}

it('keeps an unowned auto schedule occurrence observation-only across repeated ticks and a daemon restart',()=>{
 const home=mkdtempSync(join(tmpdir(),'schedule-contract-'))
 mkdirSync(join(home,'cluskit'),{mode:0o700})
 try{
  const f=open(home,true)
  const cfg={kind:'schedule' as const,mode:'auto' as const,scope:{scheduleId:'plan-1'},sessionId:'assistant',expectedRevision:0,requestKey:'test-plan'}
  let port:ReturnType<SourceSubscriptions['configureOwner']>
  try{
   port=f.sources.configureOwner(cfg)
   expect(()=>f.sources.publisher(port.sourceId,port.revision)).toThrow('source_publisher_unavailable')
   f.register()
   const pub=f.sources.publisher(port.sourceId,port.revision)
   const receipt=pub.ingest(batch)
   expect(receipt).toMatchObject({stored:1,queued:0,cursor:1})
   expect(pub.ingest(batch)).toEqual(receipt)
   f.assertNoWork()
  }finally{f.close()}
  const g=open(home,false)
  try{
   g.register()
   const pub=g.sources.publisher(port.sourceId,port.revision)
   expect(pub.ingest(batch)).toMatchObject({stored:1,queued:0,cursor:1})
   expect(pub.ingest({expectedCursor:1,nextCursor:2,records:[{position:2,event:occurrence}]})).toMatchObject({duplicates:1,stored:0,queued:0})
   expect(g.db.readTx(d=>d.prepare('SELECT external_event_id,source_revision FROM source_events').all())).toEqual([{external_event_id:occurrence.id,source_revision:'1'}])
   g.assertNoWork()
   g.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
   expect(()=>pub.ingest(batch)).toThrow('source_revision_conflict')
   expect(g.sources.ports('assistant')[0]?.cursor).toBe(2)
  }finally{g.close()}
 }finally{rmSync(home,{recursive:true,force:true})}
})

it('never delivers an unpublished schedule into an existing task, even with an explicit subscription',()=>{
 const home=mkdtempSync(join(tmpdir(),'schedule-context-'))
 mkdirSync(join(home,'cluskit'),{mode:0o700})
 try{
  const f=open(home,true)
  let pinned:{sourceId:string;revision:number;key:string;taskId:string}
  try{
   f.db.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p','p','single_model','test/m','test/m',1,1,1)").run())
   const input=f.inbox.admit({sessionId:'assistant',clientMessageId:'owner',content:'把计划到期情况列入只读报告'})
   const taskId=f.inbox.commit({sessionId:'assistant',requestKey:'accept',decisions:[{inputId:input.inputId,kind:'accept',title:'只读报告'}]}).results[0]!.taskId!
   f.db.writeTx(d=>issueReadPlanWorkMandateIn(d,taskId,input.inputId))
   const {sourceId,revision}=f.sources.configureOwner({kind:'schedule',mode:'auto',scope:{scheduleId:'plan-1'},sessionId:'assistant',expectedRevision:0,requestKey:'test-plan'})
   const sub=f.sources.subscribeOwner({sessionId:'assistant',sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'context'})
   f.register()
   const pub=f.sources.publisher(sourceId,revision)
   expect(pub.ingest(batch)).toMatchObject({stored:1,queued:0,observed:1})
   const eventId=f.db.readTx(d=>d.prepare('SELECT event_id FROM source_events').get()!.event_id)
   pinned={sourceId,revision,taskId,key:sub.subscriptionId+':'+sub.revision+':'+eventId}
  }finally{f.close()}
  const g=open(home,false)
  try{
   g.register()
   const pub=g.sources.publisher(pinned.sourceId,pinned.revision)
   pub.ingest(batch)
   expect(g.sources.advance(16).queued).toBe(0)
   expect(g.sources.contextCandidates(pinned.taskId)).toHaveLength(0)
   g.db.readTx(d=>{
    expect(d.prepare('SELECT delivery_key,input_mode,task_id,state FROM source_deliveries').all())
     .toEqual([{delivery_key:pinned.key,input_mode:'context',task_id:pinned.taskId,state:'observed'}])
    expect(d.prepare('SELECT task_id FROM work_mandates').all()).toEqual([{task_id:pinned.taskId}])
    expect(d.prepare('SELECT task_id FROM task_runs').all()).toEqual([{task_id:pinned.taskId}])
    expect(d.prepare('SELECT 1 FROM assistant_input_ownership JOIN source_events USING(input_id)').all()).toEqual([])
    expect(d.prepare('SELECT 1 FROM action_mandates').all()).toEqual([])
   })
  }finally{g.close()}
 }finally{rmSync(home,{recursive:true,force:true})}
})
