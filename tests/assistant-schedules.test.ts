import {observationTiming} from '../packages/plugin-ops-store/src/task-observation.ts'
import {beginRouterPolicyIn,stagePolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it,vi} from 'vitest'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantSchedules,startAssistantSchedules} from '../packages/plugin-ops-store/src/assistant-schedules.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {SourceSubscriptions} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'

const clean:(()=>void)[]=[]
afterEach(()=>{for(const fn of clean.splice(0).reverse())fn()})
const t=Date.UTC(2026,11,12,7),step=60_000
const stamp={sessionId:'assistant',scheduleId:'review',requestKey:'publish',expectedRevision:0,expectedGeneration:1,expectedBindingRevision:1}
const cfg={...stamp,firstUtc:t,intervalMs:step,misfire:'catch_up_once' as const,enabled:true}
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'schedule-'))
 clean.push(()=>rmSync(home,{recursive:true,force:true}))
 mkdirSync(join(home,'cluskit'),{mode:0o700})
 const file=join(home,'cluskit','ops.db')
 const db=new OpsDatabase(file,true)
 db.writeTx(d=>d.exec(`INSERT INTO mcp_session_authority VALUES(1,'assistant');
  INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at)
  VALUES('p','p','single_model','test/m','test/m',1,1,1)`))
 expect(db.schemaVersion()).toBe(latestSchemaVersion)
 db.close()
 function open(){
  const store=new OpsDatabase(file,false),owner=acquireRuntimeOwner(home,'daemon')
  let time=t-1000,closed=false
  const clock=()=>time
  function close(){if(!closed){closed=true;owner.close();store.close()}}
  clean.push(close)
  const schedules=new AssistantSchedules(store,owner,clock)
  const inbox=new AssistantInbox(store,clock)
  const sources=new SourceSubscriptions(store,clock)
  const runtime=new TaskRuntime(store,owner,clock)
  const rows=(table:string)=>store.readTx(d=>{
   const order=table==='assistant_schedule_versions'?'source_id,revision':
    table==='assistant_schedule_occurrences'?'source_id,scheduled_at_utc':'rowid'
   return d.prepare('SELECT * FROM '+table+' ORDER BY '+order).all()
  })
  const newTask=()=>{
   const input=inbox.admit({sessionId:'assistant',clientMessageId:'owner',content:'定时整理只读报告'})
   const taskId=inbox.commit({sessionId:'assistant',requestKey:'accept',decisions:[{inputId:input.inputId,kind:'accept',title:'只读报告'}]}).results[0]!.taskId!
    store.writeTx(d=>issueReadPlanWorkMandateIn(d,taskId,input.inputId))
   const mandate=rows('work_mandates')[0]!
   return {taskId,expectedTaskRevision:1,expectedControlRevision:1,mandateId:String(mandate.mandate_id),mandateHash:String(mandate.body_hash)}
  }
  return {store,owner,inbox,schedules,sources,runtime,newTask,rows,close,open,home,at:(n:number)=>{time=n}}
 }
 return open()
}

it('defaults off; rejects stale owner commands, unknown fields, and ticking without the exclusive owner',()=>{
 const f=fixture(),{enabled,...disabled}=cfg
 const p=f.schedules.publish(disabled)
 expect(p).toMatchObject({enabled:false,nextUtc:null,revision:1})
 expect(f.schedules.publish(disabled)).toEqual(p)
 expect(()=>f.schedules.publish(cfg)).toThrow('request_key_conflict')
 expect(()=>f.schedules.publish({...cfg,requestKey:'stale'})).toThrow('schedule_revision_conflict')
 expect(()=>f.schedules.publish({...cfg,expectedBindingRevision:2})).toThrow('assistant_binding_conflict')
 expect(()=>f.schedules.publish({...cfg,intervalMs:500})).toThrow('invalid_schedule')
 const invalid={...cfg,command:'run'}
 expect(()=>f.schedules.publish(invalid)).toThrow('invalid_schedule')
 expect(()=>new AssistantSchedules(f.store).tick()).toThrow('runtime_owner_required')
 expect(()=>acquireRuntimeOwner(f.home,'daemon')).toThrow()
 f.at(t+step)
 expect(f.schedules.tick()).toEqual({observed:0,skipped:0,context:0})
 expect(f.rows('assistant_schedule_occurrences')).toEqual([])
})

it('coalesces or skips downtime without unbounded backfill and denies generation replay after recovery',()=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.schedules.publish({...cfg,requestKey:'skip',scheduleId:'skip',misfire:'skip'})
 expect(()=>f.schedules.tick(17)).toThrow('invalid_schedule_limit')
 f.at(t+100000*step+5)
 f.schedules.tick(1)
 expect(f.rows('assistant_schedule_occurrences')).toHaveLength(1)
 f.schedules.tick()
 expect(f.rows('assistant_schedule_occurrences').map(r=>r.disposition).sort()).toEqual(['observed','skipped'])
 expect(f.rows('source_events')).toHaveLength(1)
 expect(f.rows('assistant_schedule_heads').every(h=>h.next_utc===t+100001*step)).toBe(true)
 expect(f.rows('assistant_schedule_occurrences').every(o=>o.owner_epoch===f.owner.epoch&&o.missed===100000)).toBe(true)
 f.close()
 expect(()=>f.schedules.tick()).toThrow('runtime_owner_required')
 const g=f.open()
 g.at(t+100000*step+5)
 expect(g.schedules.tick()).toEqual({observed:0,skipped:0,context:0})
 g.store.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1'))
 g.at(t+100002*step)
 expect(()=>g.schedules.publish(cfg)).toThrow('recovery_quarantine')
 expect(g.schedules.tick().observed).toBe(0)
 g.store.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0'))
 expect(()=>g.schedules.publish(cfg)).toThrow('stale_recovery_generation')
 expect(g.schedules.tick().observed).toBe(0)
 expect(g.rows('assistant_schedule_occurrences')).toHaveLength(2)
 expect(g.inbox.pendingForRouter('assistant')).toEqual([])
 expect(g.runtime.enqueueSourceInputs().queued).toBe(0)
 for(const table of ['work_mandates','tasks','run_assignments','task_runs','router_model_charges','run_model_charges','ops_operations'])expect(g.rows(table),table).toEqual([])
 const replacement={...cfg,expectedGeneration:2,expectedRevision:1,requestKey:'reviewed',firstUtc:t+100003*step}
 g.schedules.publish(replacement)
 g.at(replacement.firstUtc)
 expect(g.schedules.tick().observed).toBe(1)
})

it('delivers exactly once to the pinned existing read-only context; a revoked mandate invalidates even frozen input',()=>{
 const f=fixture(),context=f.newTask()
 expect(()=>f.schedules.publish({...cfg,context:{...context,mandateHash:'wrong'}})).toThrow('schedule_work_mandate_required')
 expect(f.rows('source_ports')).toEqual([])
 f.schedules.publish({...cfg,context})
 f.at(t)
 expect(f.schedules.tick().context).toBe(1)
 const refs=f.sources.contextCandidates(context.taskId)[0]!.contextRefs
 const key=f.rows('source_deliveries')[0]!.delivery_key
 f.close()
 const g=f.open()
 g.at(t)
 expect(g.schedules.tick().context).toBe(0)
 expect(g.rows('source_deliveries').map(d=>d.delivery_key)).toEqual([key])
 g.store.readTx(d=>g.sources.assertRefsIn(d,context.taskId,refs))
 g.store.writeTx(d=>d.prepare("INSERT INTO work_mandate_revocations VALUES(?,'withdraw','revoked',?)").run(context.mandateId,t+1))
 expect(g.sources.contextCandidates(context.taskId)).toEqual([])
 expect(()=>g.store.readTx(d=>g.sources.assertRefsIn(d,context.taskId,refs))).toThrow('source_subscription_changed')
 g.at(t+step)
 expect(g.schedules.tick().observed).toBe(1)
 expect(g.rows('source_deliveries').map(d=>d.state)).toEqual(['queued','observed'])
 expect(g.rows('task_runs')).toHaveLength(1)
 expect(g.rows('action_mandates')).toEqual([])
 expect(g.rows('ops_operations')).toEqual([])
})

it('never promotes a prior unowned occurrence through new approval, historical replay or replacement ownership',()=>{
 const f=fixture()
 const {sourceId}=f.schedules.publish(cfg)
 f.at(t);expect(f.schedules.tick().observed).toBe(1)
 const context=f.newTask()
 f.schedules.publish({...cfg,firstUtc:t+step,expectedRevision:1,requestKey:'publish-authorized',context})
 const subscribe={sessionId:'assistant',sourceId,taskId:context.taskId,expectedTaskRevision:1,expectedControlRevision:1,fromSequence:0}
 f.sources.subscribeOwner({...subscribe,mode:'context',expectedRevision:1,requestKey:'replay'})
 f.sources.subscribeOwner({...subscribe,mode:'context',expectedRevision:2,requestKey:'stop',enabled:false})
 f.sources.subscribeOwner({...subscribe,mode:'own',expectedRevision:0,requestKey:'takeover'})
 expect(f.rows('source_deliveries').every(d=>d.state==='observed')).toBe(true)
 expect(f.rows('assistant_input_ownership')).toHaveLength(1)
 expect(f.sources.contextCandidates(context.taskId)).toEqual([])
 expect(f.rows('assistant_schedule_occurrences')[0]?.disposition).toBe('observed')
 const off={...stamp,expectedRevision:2,requestKey:'disable'}
 expect(f.schedules.disable(off)).toMatchObject({enabled:false,nextUtc:null})
 expect(f.schedules.disable(off).revision).toBe(3)
 f.at(t+step)
 expect(f.schedules.tick().context).toBe(0)
 expect(f.rows('source_events')).toHaveLength(1)
})

it('rolls back both cursors and the occurrence when a source receipt fails, then resumes once',()=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.store.writeTx(d=>d.exec("CREATE TRIGGER interrupted BEFORE INSERT ON source_ingest_batches BEGIN SELECT RAISE(ABORT,'lost_receipt'); END"))
 f.at(t)
 expect(()=>f.schedules.tick()).toThrow('lost_receipt')
 expect(f.rows('source_ports')[0]?.cursor).toBe(0)
 expect(f.rows('assistant_schedule_heads')[0]?.next_utc).toBe(t)
 expect(f.rows('assistant_schedule_occurrences')).toEqual([])
 expect(f.rows('source_events')).toEqual([])
 f.store.writeTx(d=>d.exec('DROP TRIGGER interrupted'))
 expect(f.schedules.tick().observed).toBe(1)
 expect(f.schedules.tick().observed).toBe(0)
})

it('rejects a replacement schedule at an already settled instant without poisoning the next due batch',()=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.at(t)
 f.schedules.tick()
 expect(()=>f.schedules.publish({...cfg,expectedRevision:1,requestKey:'same-time'})).toThrow('schedule_occurrence_already_settled')
 f.at(t+step)
 expect(f.schedules.tick().observed).toBe(1)
 expect(f.rows('assistant_schedule_occurrences')).toHaveLength(2)
})

it('freezes the occurrence in the next real Worker claim and rejects an old claim on owner disable',()=>{
 const f=fixture(),context=f.newTask()
 f.schedules.publish({...cfg,context})
 const initial=f.runtime.claimNext()!
 for(const msg of f.runtime.deliveries(initial)){
  f.runtime.markDelivered(initial,msg.messageId,2)
  f.runtime.markIncluded(initial,msg.messageId,1)
 }
 f.at(t)
 expect(f.schedules.tick().context).toBe(1)
 // The running assignment is frozen. Attach an owner supplement for the
 // existing task; no timer is allowed to force-resume a finished task.
 const supplement=f.inbox.admit({sessionId:'assistant',clientMessageId:'note',content:'按当前观测整理报告'})
 f.inbox.commit({sessionId:'assistant',requestKey:'supplement',decisions:[{inputId:supplement.inputId,kind:'attach',taskId:context.taskId,expectedRevision:1,expectedControlRevision:1}]})
 const ready=f.runtime.storeResult(initial,'ready',{kind:'ready',summary:'首次报告'})
 f.runtime.applyResult(ready.resultId)
 f.runtime.endAssignment(initial)
 const next=f.runtime.claimNext()!
 expect(next.frozenInputs.filter(i=>i.inputMode==='context').map(i=>i.inputId)).toEqual([f.rows('source_events')[0]!.input_id])
 expect(f.rows('work_mandates')).toHaveLength(1)
 f.schedules.disable({...stamp,expectedRevision:1,requestKey:'disabled'})
 expect(()=>f.runtime.assertCurrent(next)).toThrow(/stale_source_delivery|source_subscription_changed/u)
 expect(f.rows('run_model_charges')).toEqual([])
 expect(f.rows('ops_operations')).toEqual([])
})

it('rejects INSERT OR REPLACE drift in a settled observation and its owner-approved plan',()=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.at(t);expect(f.schedules.tick().observed).toBe(1)
 for(const table of ['assistant_schedule_occurrences','assistant_schedule_versions']){
  expect(()=>f.store.writeTx(d=>d.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table))).toThrow(/immutable_schedule_/u)
 }
})

it.each(['assistant_schedule_versions','assistant_schedule_occurrences'])('keeps %s addressable only by approved logical keys',table=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.at(t)
 expect(f.schedules.tick().observed).toBe(1)
 f.schedules.disable({...stamp,expectedRevision:1,requestKey:'disable'})
 expect(f.rows(table)).toHaveLength(table==='assistant_schedule_versions'?2:1)
 for(const alias of ['rowid','_rowid_','oid']){
  expect(()=>f.store.readTx(d=>d.prepare('SELECT '+alias+' FROM '+table).all())).toThrow(/no such column/u)
 }
})

it.each([false,true])('keeps a deterministic resume from blocking other tasks in one slot (dependency=%s)',wait=>{
 const f=fixture(),sessionId='assistant'
 f.runtime.configure({sessionId,expectedRevision:f.runtime.settings().revision,requestKey:'cap',modelSlots:1,maxResident:1,maxCalls:5,maxTokens:8192})
 f.schedules.publish({...cfg,scheduleId:'unowned',requestKey:'unowned'})
 const a=f.newTask().taskId
 f.store.writeTx(d=>TaskControl.controlIn(d,a,'pause',1,'暂停 A',t-1000))
 f.store.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('cluskit-assistant-pending','无模型','staged_routing',NULL,NULL,0,2,?)").run(t-999))
 f.at(t-998)
 f.store.writeTx(d=>TaskControl.controlIn(d,a,'run',2,'仅确定性，不允许模型',t-998))
 const resume=()=>f.rows('task_runs').find(r=>r.cause_kind==='control_resume')
 // No change of policy yet: do not interrupt this otherwise valid zero-model Run.
 for(let n=0;n<3;n++)expect(f.runtime.claimNext()).toBeUndefined()
 expect(resume()).toMatchObject({state:'queued',model_ref:null,policy_revision:2})
 expect(f.rows('run_assignments')).toHaveLength(0)

 f.store.writeTx(d=>{
  const orig=d.prepare('SELECT worker_model_ref FROM model_routing_policies WHERE is_active_assistant=1').get()?.worker_model_ref??null
  stagePolicy(d,sessionId,'single_model',2,t-500)
  d.prepare("UPDATE model_routing_policies SET worker_model_ref=? WHERE policy_id='cluskit-assistant-pending'").run(orig)
 })
 f.store.writeTx(d=>beginRouterPolicyIn(d,sessionId,3,t-400))
 function accept(id:string){
  const input=f.inbox.admit({sessionId,clientMessageId:id,content:id})
  const taskId=f.inbox.commit({sessionId,requestKey:'accept-'+id,decisions:[{inputId:input.inputId,kind:'accept',title:id}]}).results[0]!.taskId!
  f.store.writeTx(d=>issueReadPlanWorkMandateIn(d,taskId,input.inputId))
  return taskId
 }
 f.at(t-1)
 const b=accept('委托 B')
 const m=f.rows('work_mandates').find(x=>x.task_id===b)!
 const context={taskId:b,expectedTaskRevision:1,expectedControlRevision:1,mandateId:String(m.mandate_id),mandateHash:String(m.body_hash)}
 const published=f.schedules.publish({...cfg,context})
 f.at(t)
 expect(f.schedules.tick()).toMatchObject({observed:1,context:1})
 const c=accept('委托 C')
 if(wait)f.runtime.addDependency({sessionId,taskId:a,expectedRevision:1,expectedControlRevision:3,dependsOnTaskId:b,requiredContractRevision:1,requestKey:'wait-b'})
 expect(new Set(f.rows('tasks').map(task=>task.priority)).size).toBe(1)
 expect(f.rows('source_deliveries').map(r=>r.task_id)).toEqual([b])

 // A genuine dependency is excluded by the SQL eligibility filter. Otherwise
 // A must retire under its old policy, without taking B's new route.
 if(!wait)expect(f.runtime.claimNext()).toBeUndefined()
 const first=f.runtime.claimNext()!
 expect(first?.taskId).toBe(b)
 expect(resume()).toMatchObject({state:wait?'queued':'interrupted',model_ref:null,policy_revision:2})
 expect(f.runtime.claimNext()).toBeUndefined()
 for(const msg of f.runtime.deliveries(first)){
  f.runtime.markDelivered(first,msg.messageId,2)
  f.runtime.markIncluded(first,msg.messageId,1)
 }
 // Crash after storing B's result. A new owner applies it without replaying B.
 const body={kind:'ready' as const,summary:'B 的报告'}
 const saved=f.runtime.storeResult(first,'b-ready',body)
 f.close()
 const g=f.open()
 g.at(t+1)
 g.runtime.recover()
 expect(g.runtime.storeResult(first,'b-ready',body)).toEqual(saved)
 g.runtime.recover()
 expect(g.schedules.tick()).toEqual({observed:0,context:0,skipped:0})
 // When wait=true, B auto-completing satisfies A's dependency; the first claimNext() retires stale-policy A.
 const second=wait?(expect(g.runtime.claimNext()).toBeUndefined(),g.runtime.claimNext()!):g.runtime.claimNext()!
 expect(second?.taskId).toBe(c)
 expect(second.frozenInputs.some(x=>x.inputMode==='context')).toBe(false)
 expect(g.runtime.claimNext()).toBeUndefined()
 expect(g.rows('run_assignments').map(x=>x.task_id)).toEqual([b,c])
 expect(g.rows('run_results')).toHaveLength(1)
 expect(g.rows('source_events').filter(x=>x.source_id===published.sourceId)).toHaveLength(1)
 expect(g.rows('source_deliveries').map(x=>x.task_id)).toEqual([b])
 expect(g.rows('run_model_charges')).toHaveLength(0)
 expect(g.rows('ops_operations')).toHaveLength(0)
})

it('does not wake a writer for a due schedule pinned to a retired display, but observes a new one',()=>{
 const f=fixture()
 const stale=f.schedules.publish(cfg)
 new AssistantIdentity(f.store,()=>t).rebind({sessionId:'assistant',targetSessionId:'new-display',expectedRevision:1,requestKey:'new-display',cutoff:0})
 vi.useFakeTimers({toFake:['Date','setInterval','clearInterval']})
 vi.setSystemTime(t)
 const writes=vi.spyOn(f.store,'writeTx'),warn=vi.fn()
 const pump=startAssistantSchedules(f.store,f.owner,warn)
 try{
  vi.advanceTimersByTime(3000)
  expect(writes).not.toHaveBeenCalled()
  expect(f.rows('assistant_schedule_heads')).toMatchObject([{source_id:stale.sourceId,next_utc:t}])
  f.at(Date.now())
  const current=f.schedules.publish({...cfg,firstUtc:Date.now(),sessionId:'new-display',expectedBindingRevision:2,requestKey:'current',scheduleId:'current'})
  writes.mockClear()
  vi.advanceTimersByTime(3000)
  expect(writes).toHaveBeenCalledTimes(1)
  expect(f.rows('assistant_schedule_occurrences')).toMatchObject([{source_id:current.sourceId,disposition:'observed'}])
  expect(f.rows('source_deliveries')).toHaveLength(0)
  expect(f.rows('tasks')).toHaveLength(0)
  expect(warn).not.toHaveBeenCalled()
 }finally{pump.close();writes.mockRestore();vi.useRealTimers()}
})

it('isolates a failed source receipt from unrelated due schedules and retries only its own slot',()=>{
 const f=fixture()
 const bad=f.schedules.publish(cfg)
 const good=f.schedules.publish({...cfg,firstUtc:t+1,requestKey:'ok',scheduleId:'ok'})
 f.store.writeTx(d=>d.exec(`CREATE TRIGGER interrupted BEFORE INSERT ON source_ingest_batches WHEN NEW.source_id='${bad.sourceId}' BEGIN SELECT RAISE(ABORT,'lost_receipt'); END`))
 f.at(t+1)
 expect(()=>f.schedules.tick()).toThrow('lost_receipt')
 expect(f.rows('assistant_schedule_occurrences')).toMatchObject([{source_id:good.sourceId,scheduled_at_utc:t+1}])
 expect(f.rows('source_ports').find(p=>p.source_id===bad.sourceId)?.cursor).toBe(0)
 f.store.writeTx(d=>d.exec('DROP TRIGGER interrupted'))
 expect(f.schedules.tick().observed).toBe(1)
 expect(f.schedules.tick().observed).toBe(0)
 expect(f.rows('assistant_schedule_occurrences')).toHaveLength(2)
})

it('rotates past a full page of broken schedules without losing or replaying a slot',()=>{
 const f=fixture()
 for(let n=0;n<16;n++)f.schedules.publish({...cfg,requestKey:'bad-'+n,scheduleId:'bad-'+n})
 const good=f.schedules.publish({...cfg,firstUtc:t+1,requestKey:'ok',scheduleId:'ok'})
 f.store.writeTx(d=>d.exec(`CREATE TRIGGER interrupted BEFORE INSERT ON source_ingest_batches WHEN NEW.source_id<>'${good.sourceId}' BEGIN SELECT RAISE(ABORT,'lost_receipt'); END`))
 f.at(t+1)
 expect(()=>f.schedules.tick()).toThrow('lost_receipt')
 expect(f.rows('assistant_schedule_occurrences')).toHaveLength(0)
 expect(()=>f.schedules.tick()).toThrow('lost_receipt')
 expect(f.rows('assistant_schedule_occurrences')).toMatchObject([{source_id:good.sourceId,scheduled_at_utc:t+1}])
 f.store.writeTx(d=>d.exec('DROP TRIGGER interrupted'))
 expect(f.schedules.tick().observed).toBe(16)
 expect(f.schedules.tick().observed).toBe(0)
 expect(f.rows('source_events')).toHaveLength(17)
 expect(f.rows('assistant_schedule_occurrences')).toHaveLength(17)
 expect(f.rows('source_ports').every(p=>p.cursor===1)).toBe(true)
})

it('rechecks an owner disable between two due slots at the writer boundary',()=>{
 const f=fixture()
 const first=f.schedules.publish(cfg)
 f.schedules.publish({...cfg,firstUtc:t+1,requestKey:'second',scheduleId:'second'})
 const peer=new OpsDatabase(join(f.home,'cluskit','ops.db'),false)
 const ui=new AssistantSchedules(peer,undefined,()=>t+1)
 const stop=f.store.onWriteCommit(()=>{
  stop()
  ui.disable({...stamp,scheduleId:'second',expectedRevision:1,requestKey:'disable-second'})
 })
 try{
  f.at(t+1)
  expect(f.schedules.tick().observed).toBe(1)
  expect(f.rows('assistant_schedule_occurrences')).toMatchObject([{source_id:first.sourceId}])
  expect(f.rows('assistant_schedule_heads').find(p=>p.source_id!==first.sourceId)?.next_utc).toBeNull()
 }finally{stop();peer.close()}
})

it('does not retry a failed writer acquisition across all due plans',()=>{
 const f=fixture()
 f.schedules.publish(cfg)
 f.schedules.publish({...cfg,requestKey:'second',scheduleId:'second'})
 f.at(t)
 const writer=vi.spyOn(f.store,'writeTx').mockImplementationOnce(()=>{throw Error('store unavailable')})
 try{
  expect(()=>f.schedules.tick()).toThrow('store unavailable')
  expect(writer).toHaveBeenCalledTimes(1)
  expect(f.rows('assistant_schedule_occurrences')).toEqual([])
 }finally{writer.mockRestore()}
})

it('stops when the daemon owner closes after one commit; the next owner settles only the remainder',()=>{
 const f=fixture()
 const first=f.schedules.publish(cfg)
 f.schedules.publish({...cfg,firstUtc:t+1,requestKey:'second',scheduleId:'second'})
 f.at(t+1)
 const stop=f.store.onWriteCommit(()=>{f.owner.close()})
 try{
  expect(()=>f.schedules.tick()).toThrow('runtime_owner_required')
  expect(f.rows('assistant_schedule_occurrences')).toMatchObject([{source_id:first.sourceId}])
 }finally{stop();f.close()}
 const g=f.open()
 g.at(t+1)
 expect(g.schedules.tick().observed).toBe(1)
 expect(g.schedules.tick().observed).toBe(0)
 expect(g.rows('source_events')).toHaveLength(2)
})

it('rechecks a closed and reopened due head at the same UTC slot; old context cannot cross revisions or restart',()=>{
 const f=fixture(),context=f.newTask()
 const authorized={...cfg,context}
 const old=f.schedules.publish(authorized)
 f.at(t)
 expect(f.schedules.tick().context).toBe(1)
 const refs=f.sources.contextCandidates(context.taskId)[0]!.contextRefs
 const next=t+step
 const first=f.schedules.publish({...cfg,scheduleId:'earlier',requestKey:'earlier',firstUtc:next-1})
 // Separate UI connection replaces the second head after the daemon has
 // scanned both due slots. Only the revision changes, not the UTC key.
 const peer=new OpsDatabase(join(f.home,'cluskit','ops.db'),false)
 const ui=new AssistantSchedules(peer,undefined,()=>next)
 const off={...stamp,expectedRevision:1,requestKey:'off'}
 const reopen={...cfg,expectedRevision:2,requestKey:'reopen',firstUtc:next}
 const stop=f.store.onWriteCommit(()=>{
  stop()
  ui.disable(off)
  ui.publish(reopen)
 })
 try{
  f.at(next)
  expect(f.schedules.tick()).toEqual({observed:1,context:0,skipped:0})
  expect(f.rows('assistant_schedule_heads').find(h=>h.source_id===old.sourceId)).toMatchObject({revision:3,next_utc:next})
  expect(f.rows('assistant_schedule_occurrences').find(o=>o.source_id===first.sourceId)?.scheduled_at_utc).toBe(next-1)
  expect(f.rows('source_deliveries').map(d=>d.state)).toEqual(['inactive'])
  expect(()=>f.store.readTx(d=>f.sources.assertRefsIn(d,context.taskId,refs))).toThrow('stale_source_delivery')
 }finally{stop();peer.close();f.close()}
 const g=f.open()
 g.at(next)
 // Lost replies may be read again, but cannot recover the old delegation.
 expect(g.schedules.publish(authorized)).toEqual(old)
 expect(g.schedules.disable(off)).toMatchObject({revision:2,enabled:false})
 expect(g.schedules.publish(reopen)).toMatchObject({revision:3,enabled:true,sourceId:old.sourceId})
 expect(g.schedules.tick()).toEqual({observed:1,context:0,skipped:0})
 expect(g.schedules.tick()).toEqual({observed:0,context:0,skipped:0})
 expect(g.rows('assistant_schedule_occurrences').filter(o=>o.source_id===old.sourceId)).toMatchObject([
  {scheduled_at_utc:t,revision:1,disposition:'context',owner_epoch:f.owner.epoch},
  {scheduled_at_utc:next,revision:3,disposition:'observed',owner_epoch:g.owner.epoch},
 ])
 expect(g.rows('source_ports').find(p=>p.source_id===old.sourceId)).toMatchObject({cursor:2,mode:'observe'})
 expect(g.store.readTx(d=>d.prepare(`SELECT e.sequence,i.state,i.admission_state,i.task_id FROM source_events e
  JOIN assistant_inputs i ON i.input_id=e.input_id WHERE e.source_id=? AND e.source_revision='3'`).all(old.sourceId)))
  .toEqual([{sequence:2,state:'handled',admission_state:'readonly',task_id:null}])
 expect(g.sources.contextCandidates(context.taskId)).toEqual([])
 expect(g.rows('source_deliveries').map(d=>d.state)).toEqual(['inactive'])
 expect(g.inbox.pendingForRouter('assistant')).toEqual([])
 expect(g.rows('work_mandates')).toHaveLength(1)
 expect(g.rows('task_runs')).toHaveLength(1)
 for(const table of ['run_assignments','action_mandates','ops_operations','router_model_charges','run_model_charges'])expect(g.rows(table),table).toEqual([])
})

const original='请创建通用计划「只读清单复核」，从 2026-12-12T15:00:00+08:00 开始每 60 秒核对清单 [1,2,3] 的和，只读、不操作设备，错过就跳过。先保存为停用，等我在任务详情核准后再启用。'
it('requires one exact explicit timezone, valid wall time, disabled first and a supported interval for a timing preview',()=>{
 expect(observationTiming(original)).toMatchObject({firstUtc:t,intervalMs:step,misfire:'skip',name:'只读清单复核'})
 expect(observationTiming(original.replace('15:00:00+08:00','07:00:00.000Z').replace('60 秒','1 分钟').replace('跳过','补一次')))
  .toMatchObject({firstUtc:t,intervalMs:step,misfire:'catch_up_once'})
 for(const invalid of ['','+15:00','-00:00','+05:66',' CST'])
  expect(observationTiming(original.replace('+08:00',invalid))).toBeUndefined()
 for(const invalid of [original.replace('12-12','02-30'),original.replace('60 秒','59 秒'),original.replace('60 秒','999999 小时'),
  original.replace('先保存为停用','自动启动'),original+original,original+'重启全部节点','例子：'+original])expect(observationTiming(invalid)).toBeUndefined()
})

it('pins the parent scope and exact time twice; an observed tick is not work or authority and cannot replay after restart',()=>{
 const f=fixture()
 const input=f.inbox.admit({sessionId:stamp.sessionId,clientMessageId:'preview',content:original})
 const taskId=f.inbox.commit({sessionId:stamp.sessionId,requestKey:'accept-preview',decisions:[{inputId:input.inputId,kind:'accept',title:'通用计划核对'}]}).results[0]!.taskId!
 const view=f.runtime.snapshot(stamp.sessionId,taskId),snapshot=view.observation!
 expect(snapshot).toMatchObject({revision:0,enabled:false,canPublish:true,firstUtc:t})
 const origin={taskId,expectedTaskRevision:view.task.revision,expectedControlRevision:view.task.controlRevision}
 const request={...cfg,origin,scheduleId:snapshot.scheduleId,misfire:'skip' as const,enabled:false}
 const baseRuns=f.rows('task_runs'),baseMandates=f.rows('work_mandates')
 expect(()=>f.schedules.publish({...request,enabled:true})).toThrow('observation_review_changed')
 const {origin:_omitted,...withoutOrigin}=request
 expect(()=>f.schedules.publish(withoutOrigin)).toThrow('invalid_schedule')
 expect(()=>f.schedules.publish({...request,origin:{...origin,taskId:'other'}})).toThrow('invalid_schedule')
 expect(()=>f.schedules.publish({...request,origin:{...origin,expectedControlRevision:99}})).toThrow('stale_task_revision')
 expect(()=>f.schedules.publish({...request,intervalMs:2*step})).toThrow('observation_review_changed')
 expect(()=>f.schedules.publish({...request,firstUtc:t+1})).toThrow('observation_review_changed')
 expect(()=>f.schedules.publish({...request,misfire:'catch_up_once'})).toThrow('observation_review_changed')
 expect(f.rows('assistant_schedule_heads')).toEqual([])
 const saved=f.schedules.publish(request)
 expect(saved).toMatchObject({enabled:false,revision:1,nextUtc:null})
 expect(f.schedules.publish(request)).toEqual(saved)
 const enable={...request,requestKey:'observe',enabled:true,expectedRevision:1}
 expect(()=>f.schedules.publish({...enable,context:{...origin,mandateId:'invalid',mandateHash:'invalid'}})).toThrow('invalid_schedule')
 const receipt=f.schedules.publish(enable)
 expect(receipt).toMatchObject({enabled:true,revision:2,nextUtc:t})
 expect(f.schedules.publish(enable)).toEqual(receipt)
 f.at(t)
 expect(f.schedules.tick()).toEqual({observed:1,context:0,skipped:0})
 f.close()
 const g=f.open()
 g.at(t)
 expect(g.schedules.tick()).toEqual({observed:0,context:0,skipped:0})
 expect(g.runtime.snapshot(stamp.sessionId,taskId).observation).toMatchObject({revision:2,enabled:true,nextUtc:t+step,last:{revision:2,disposition:'observed',at:t}})
 const stop={...stamp,origin,scheduleId:request.scheduleId,requestKey:'disable',expectedRevision:2}
 expect(g.schedules.disable(stop)).toMatchObject({enabled:false,revision:3,nextUtc:null})
 g.at(t+step)
 expect(g.schedules.tick()).toEqual({observed:0,context:0,skipped:0})
 expect(g.rows('task_runs')).toEqual(baseRuns)
 expect(g.rows('work_mandates')).toEqual(baseMandates)
 expect(g.rows('assistant_schedule_occurrences')).toHaveLength(1)
 expect(g.rows('source_events')).toHaveLength(1)
 for(const table of ['source_deliveries','source_subscriptions','action_mandates','ops_operations'])expect(g.rows(table),table).toEqual([])
})

it('does not promise the next observation after the display or recovery identity changes; owner can still disable',()=>{
 for(const rebound of [true,false]){
  const f=fixture()
  const input=f.inbox.admit({sessionId:'assistant',clientMessageId:'schedule',content:original})
  const taskId=f.inbox.commit({sessionId:'assistant',requestKey:'accepted',decisions:[{inputId:input.inputId,kind:'accept',title:'观测'}]}).results[0]!.taskId!
  const view=f.runtime.snapshot('assistant',taskId),scheduleId=view.observation!.scheduleId
  const origin={taskId,expectedTaskRevision:view.task.revision,expectedControlRevision:view.task.controlRevision}
  const request={...cfg,origin,scheduleId,misfire:'skip' as const}
  f.schedules.publish({...request,enabled:false})
  f.schedules.publish({...request,expectedRevision:1,requestKey:'enable'})
  const sessionId=rebound?'new-display':'assistant'
  if(rebound)new AssistantIdentity(f.store,()=>t).rebind({sessionId:'assistant',targetSessionId:sessionId,expectedRevision:1,requestKey:'new-display',cutoff:0})
  else f.store.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2'))
  f.at(t)
  expect(f.schedules.tick()).toEqual({observed:0,context:0,skipped:0})
  const changed=f.runtime.snapshot(sessionId,taskId)
  expect(changed.observation).toMatchObject({enabled:true,stale:true,nextUtc:null,canPublish:false})
  const disabled=f.schedules.disable({...stamp,sessionId,scheduleId,requestKey:'stop',origin,expectedRevision:2,
    expectedGeneration:rebound?1:2,expectedBindingRevision:rebound?2:1})
  expect(disabled).toMatchObject({enabled:false,revision:3,nextUtc:null})
  expect(f.rows('source_events')).toEqual([])
  f.close()
 }
})

it('supports reordered explicit schedule fields without guessing or combining multiple appointments',()=>{
 const base='帮我新建一个通用计划“每小时记录”；暂不启用；漏跑则补一次；每隔 1 小时；首次时间：2026-12-12T15:00:00+08:00。'
 expect(observationTiming(base)).toEqual({name:'每小时记录',stamp:'2026-12-12T15:00:00+08:00',firstUtc:t,intervalMs:3600000,misfire:'catch_up_once'})
 for(const bad of [base.replace('首次','每20分钟，首次'),base.replace('首次','从2026-12-14T00:00:00Z开始，首次'),
  base.replace('每隔','错过跳过，每隔'),base.replace('每隔','立即启用，每隔'),base.replace('每隔','暂不启用，每隔'),
  base.replace('首次','\u202e首次'),base.replace('“','「')])
  expect(observationTiming(bad)).toBeUndefined()
})
