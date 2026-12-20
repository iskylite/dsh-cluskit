import {observationPrefix,taskObservationIn} from './task-observation.ts'
import {createHash,randomUUID} from 'node:crypto'
import {assertAssistantDisplayIn,assertTaskAssistantIn} from './assistant-identity.ts'
import type {OpsDatabase,Sql} from './db.ts'
import {assertRuntimeOwner,type RuntimeOwner} from './runtime-owner.ts'
import {SourceSubscriptions} from './source-subscriptions.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export type ScheduleStamp={
 sessionId:string;requestKey:string;scheduleId:string;expectedRevision:number
 expectedBindingRevision:number;expectedGeneration:number
 origin?:{taskId:string;expectedTaskRevision:number;expectedControlRevision:number}
}
type ContextPin={
 taskId:string;expectedTaskRevision:number;expectedControlRevision:number
 mandateId:string;mandateHash:string
}
export type SchedulePublication=ScheduleStamp&{
 firstUtc:number;intervalMs:number;misfire:'skip'|'catch_up_once'
 enabled?:boolean;context?:ContextPin
}
type Receipt={sourceId:string;revision:number;enabled:boolean;nextUtc:number|null}
const tickLimit=16
const key=(x:unknown)=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x20\x7f]/u.test(x)
const natural=(x:number)=>Number.isSafeInteger(x)&&x>=0
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const only=(x:object,fields:string[])=>Object.keys(x).every(k=>fields.includes(k))

// A retired display or superseded port may leave a due head indefinitely.
// Share the read-only wake predicate, then recheck it under the writer lock.
// Do not require a mandate here: unowned occurrences must still be observed.
const dueScope=`FROM assistant_schedule_heads h
 JOIN assistant_schedule_versions v ON v.source_id=h.source_id AND v.revision=h.revision AND v.enabled=1
 JOIN runtime_state r ON r.singleton=1 AND r.recovery_quarantine=0 AND r.recovery_generation=v.generation
 JOIN assistant_display_bindings b ON b.assistant_id=v.assistant_id AND b.revision=v.binding_revision
 JOIN mcp_session_authority a ON a.singleton=1 AND a.assistant_session_id=b.display_session_id
 JOIN source_ports p ON p.source_id=v.source_id AND p.revision=v.source_revision AND p.enabled=1 AND p.generation=v.generation
 WHERE h.next_utc<=?`

// Source actions and the plan must share the caller's BEGIN IMMEDIATE. This
// synchronous adapter never escapes the transaction or opens another writer.
function sourceIn(d:Sql,now:number){
 return new SourceSubscriptions({readTx:fn=>fn(d),writeTx:fn=>fn(d)},()=>now)
}

/** B6: a schedule delegated to a task inherits that task's explicit asset
 * scope. Only exact object refs present in UModel participate; arbitrary task
 * prose never becomes a target. Unscoped schedules keep their legacy cadence. */
function scheduleTargetsIn(d:Sql,taskId:string|null):string[]{
 if(!taskId)return []
 const found=new Set<string>()
 const add=(v:unknown)=>{if(typeof v==='string'&&v.length>0&&v.length<=250)found.add(v)}
 const walk=(v:unknown,key?:string)=>{
  if(typeof v==='string'){if(key&&/^(?:targetRef|objectRef|objectRefs|targetRefs|scopeObjectRefs|memberRefs|targets)$/iu.test(key))add(v);return}
  if(Array.isArray(v)){for(const x of v)walk(x,key);return}
  if(v&&typeof v==='object'&&!Array.isArray(v))for(const [k,x] of Object.entries(v as Record<string,unknown>))walk(x,k)
 }
 for(const row of d.prepare('SELECT scope_json FROM work_mandates WHERE task_id=? ORDER BY created_at DESC, revision DESC LIMIT 8').all(taskId)){
  try{
   const scope=JSON.parse(String(row.scope_json)) as {objectRefs?:unknown}
   if(Array.isArray(scope.objectRefs))for(const ref of scope.objectRefs)add(ref)
   walk(scope)
  }catch{/* malformed historical scope never becomes a target */}
 }
 for(const row of d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? ORDER BY revision DESC LIMIT 1').all(taskId)){
  try{walk(JSON.parse(String(row.contract_json)))}catch{/* ignore malformed contract */}
 }
 for(const row of d.prepare(`SELECT t.payload_json FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
  WHERE i.task_id=? ORDER BY i.created_at DESC LIMIT 16`).all(taskId)){
  try{
   const payload=JSON.parse(String(row.payload_json)) as {replyTo?:{targetRefs?:unknown}}
   if(Array.isArray(payload.replyTo?.targetRefs))for(const ref of payload.replyTo.targetRefs)add(ref)
  }catch{/* ignore malformed trigger payload */}
 }
 const refs=[...found]
 if(!refs.length)return []
 return d.prepare('SELECT object_ref FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?)) ORDER BY object_ref').all(JSON.stringify(refs)).map(row=>String(row.object_ref))
}

/** B6/B4: whole-machine reboot, benchmark/exclusive locks and maintenance
 * silently defer the scheduled read-only tick. bmc_resetting only fences the
 * out-of-band BMC window and never blocks the node's in-band read-only work. */
function scheduleDeferredIn(d:Sql,taskId:string|null):string|null{
 const refs=scheduleTargetsIn(d,taskId)
 if(!refs.length)return null
 const refsJson=JSON.stringify(refs)
 const maint=d.prepare(`WITH RECURSIVE scope(ref) AS (
   SELECT value FROM json_each(?)
   UNION
   SELECT r.parent_ref FROM asset_topology_relations r JOIN scope s ON r.child_ref=s.ref WHERE r.relation_category='membership'
  )
  SELECT 1 FROM scope s JOIN ops_assets a ON a.object_ref=s.ref WHERE a.lifecycle_state='maintenance' LIMIT 1`).get(refsJson)
 if(maint)return 'maintenance'
 const keys=d.prepare('SELECT physical_key FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?)) AND physical_key IS NOT NULL').all(refsJson).map(r=>String(r.physical_key))
 const keysJson=JSON.stringify(keys)
 const holds=d.prepare(`SELECT h.holder_kind,h.holder_ref FROM physical_holds h WHERE h.released_at IS NULL
  AND (h.object_ref IN (SELECT value FROM json_each(?)) OR h.physical_key IN (SELECT value FROM json_each(?))
   OR EXISTS(SELECT 1 FROM ops_hold_members m WHERE m.hold_id=h.hold_id
    AND (m.object_ref IN (SELECT value FROM json_each(?)) OR m.physical_key IN (SELECT value FROM json_each(?)))))
  ORDER BY h.acquired_at,h.hold_id`).all(refsJson,keysJson,refsJson,keysJson) as {holder_kind?:unknown;holder_ref?:unknown}[]
 for(const hold of holds){
  const kind=String(hold.holder_kind??''),text=(kind+' '+String(hold.holder_ref??'')).toLowerCase()
  if(/bmc[_\- ]?resetting|bmc[_\- ]?reset/.test(text))continue
  if(/host[_\- ]?rebooting|host[_\- ]?reboot/.test(text))return 'host_rebooting'
  if(kind==='benchmark'||/benchmark/.test(text))return 'active_benchmark_hold'
  if(kind==='maintenance')return 'maintenance_hold'
  return kind||'active_hold'
 }
 return null
}

export class AssistantSchedules {
 private readonly db:Store
 private readonly owner:RuntimeOwner|undefined
 private readonly clock:()=>number
 // Fairness hint only. No durable cursor or authority advances on failure.
 private retryAfter?:{at:number;id:string}
 constructor(db:Store,owner?:RuntimeOwner,clock=Date.now){this.db=db;this.owner=owner;this.clock=clock}
 publish(q:SchedulePublication){return this.change(q,q)}
 disable(q:ScheduleStamp){return this.change(q)}
 private change(q:ScheduleStamp,p?:SchedulePublication):Receipt {
  const c=p?.context,o=q.origin
  if(!key(q.scheduleId)||!key(q.requestKey)||!natural(q.expectedRevision)||!natural(q.expectedGeneration)||!natural(q.expectedBindingRevision)
   ||q.scheduleId.startsWith(observationPrefix)!==(o!==undefined)||
   o!==undefined&&(!o||!only(o,['taskId','expectedTaskRevision','expectedControlRevision'])||!key(o.taskId)||q.scheduleId!==observationPrefix+o.taskId||
    !natural(o.expectedTaskRevision)||!natural(o.expectedControlRevision)||c!==undefined)
   ||!only(q,['origin','sessionId','requestKey','scheduleId','expectedRevision','expectedGeneration','expectedBindingRevision',...p?['firstUtc','intervalMs','misfire','enabled','context']:[]])
   ||p&&(!natural(p.firstUtc)||p.firstUtc>8640000000000000||!natural(p.intervalMs)||p.intervalMs<60000||p.intervalMs>31536000000||
    !['skip','catch_up_once'].includes(p.misfire)||p.enabled!==undefined&&typeof p.enabled!=='boolean'||
    c!==undefined&&(!c||!p.enabled||!key(c.taskId)||!key(c.mandateId)||!key(c.mandateHash)||!natural(c.expectedTaskRevision)||!natural(c.expectedControlRevision)
     ||!only(c,['taskId','mandateId','mandateHash','expectedTaskRevision','expectedControlRevision']))))throw Error('invalid_schedule')
  const enabled=p?.enabled===true,now=this.clock()
  const hash=digest(JSON.stringify([q.sessionId,q.scheduleId,q.expectedRevision,q.expectedBindingRevision,q.expectedGeneration,
   p?[enabled,p.firstUtc,p.intervalMs,p.misfire,c?[c.taskId,c.expectedTaskRevision,c.expectedControlRevision,c.mandateId,c.mandateHash]:null]:null,...o?[o.taskId,o.expectedTaskRevision,o.expectedControlRevision]:[]]))
  return this.db.writeTx(d=>{
   const owner=assertAssistantDisplayIn(d,q.sessionId)
   if(owner.revision!==q.expectedBindingRevision)throw Error('assistant_binding_conflict')
   const rt=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
   if(rt.recovery_quarantine!==0)throw Error('recovery_quarantine')
   if(rt.recovery_generation!==q.expectedGeneration)throw Error('stale_recovery_generation')
   const prior=d.prepare('SELECT * FROM source_owner_actions WHERE request_key=?').get(q.requestKey)
   if(prior){
    if(prior.kind!=='schedule'||prior.params_digest!==hash)throw Error('request_key_conflict')
    return JSON.parse(String(prior.receipt_json)) as Receipt
   }
   if(o){
    const task=assertTaskAssistantIn(d,q.sessionId,o.taskId)
    if(task.revision!==o.expectedTaskRevision||task.control_revision!==o.expectedControlRevision)throw Error('stale_task_revision')
    const x=taskObservationIn(d,q.sessionId,task)
    // Review scope is provenance only. Never bind a context subscription or
    // infer permission to publish from the text of the user or Worker answer.
    if(!x||x.revision!==q.expectedRevision||x.enabled!==(p===undefined)||p&&(!x.canPublish||enabled!==(x.revision>0)||
     x.firstUtc!==p.firstUtc||x.intervalMs!==p.intervalMs||x.misfire!==p.misfire))throw Error('observation_review_changed')
   }
   const scope={scheduleId:q.scheduleId}
   const existing=d.prepare(`SELECT p.source_id,p.revision AS port_revision,v.*
    FROM source_ports p JOIN assistant_source_owners o ON o.source_id=p.source_id
    LEFT JOIN assistant_schedule_heads h ON h.source_id=p.source_id
    LEFT JOIN assistant_schedule_versions v ON v.source_id=h.source_id AND v.revision=h.revision
    WHERE p.kind='schedule' AND p.scope_json=? AND o.assistant_id=?`).get(JSON.stringify(scope),owner.assistantId)
   if((existing?.revision??0)!==q.expectedRevision||(!p&&!existing?.revision)||existing&&!existing.revision)throw Error('schedule_revision_conflict')
   if(p&&enabled&&p.firstUtc<now)throw Error('schedule_first_due_in_past')
   if(p&&enabled&&existing&&d.prepare('SELECT 1 FROM assistant_schedule_occurrences WHERE source_id=? AND scheduled_at_utc>=? LIMIT 1')
    .get(existing.source_id!,p.firstUtc))throw Error('schedule_occurrence_already_settled')
   const src=sourceIn(d,now)
   const port=src.configureOwner({sessionId:q.sessionId,kind:'schedule',scope,enabled,mode:c?'auto':'observe',
    expectedRevision:Number(existing?.port_revision??0),requestKey:randomUUID()})
   const revision=q.expectedRevision+1
   // Retarget/disable closes the previous context without needing to mutate
   // a finished Task. The immutable old version retains its exact subscription.
   if(existing?.subscription_id && existing.task_id!==c?.taskId){
    d.prepare("UPDATE source_deliveries SET state='inactive' WHERE subscription_id=? AND state IN ('queued','delivered')")
     .run(existing.subscription_id)
    d.prepare('UPDATE source_subscriptions SET enabled=0,revision=revision+1,updated_at=? WHERE subscription_id=? AND enabled=1')
     .run(now,existing.subscription_id)
   }
   let sub
   if(c){
    assertTaskAssistantIn(d,q.sessionId,c.taskId)
    const old=d.prepare("SELECT revision FROM source_subscriptions WHERE source_id=? AND task_id=? AND mode='context'").get(port.sourceId,c.taskId)
    sub=src.subscribeOwner({sessionId:q.sessionId,sourceId:port.sourceId,taskId:c.taskId,mode:'context',enabled:true,
     expectedTaskRevision:c.expectedTaskRevision,expectedControlRevision:c.expectedControlRevision,expectedRevision:Number(old?.revision??0),requestKey:randomUUID()})
   }
   const result={sourceId:port.sourceId,revision,enabled,nextUtc:enabled?p!.firstUtc:null}
   d.prepare("INSERT INTO source_owner_actions VALUES(?,'schedule',?,?,?)").run(q.requestKey,hash,JSON.stringify(result),now)
   d.prepare(`INSERT INTO assistant_schedule_versions(source_id,revision,assistant_id,binding_revision,generation,source_revision,
    enabled,first_utc,interval_ms,misfire,task_id,mandate_id,mandate_hash,subscription_id,subscription_revision,request_key)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(port.sourceId,revision,owner.assistantId,owner.revision,q.expectedGeneration,port.revision,
    enabled?1:0,p?.firstUtc??existing!.first_utc!,p?.intervalMs??existing!.interval_ms!,p?.misfire??existing!.misfire!,
    c?.taskId??null,c?.mandateId??null,c?.mandateHash??null,sub?.subscriptionId??null,sub?.revision??null,q.requestKey)
   d.prepare(`INSERT INTO assistant_schedule_heads VALUES(?,?,?) ON CONFLICT(source_id)
    DO UPDATE SET revision=excluded.revision,next_utc=excluded.next_utc`).run(port.sourceId,revision,result.nextUtc)
   if(c&&!d.prepare('SELECT 1 FROM assistant_schedule_authorized WHERE source_id=? AND revision=?').get(port.sourceId,revision))throw Error('schedule_work_mandate_required')
   return result
  })
 }
 /** One stable UTC occurrence at most per plan per pass. A miss of one full
  * interval or more skips the elapsed range or coalesces to its last due slot.
  * No timer or remote effect here; the unique owner supplies the wake. */
 tick(limit=tickLimit){
  const owner=this.owner
  assertRuntimeOwner(owner)
  if(!natural(limit)||limit<1||limit>tickLimit)throw Error('invalid_schedule_limit')
  const now=this.clock()
  if(!natural(now)||now>8640000000000000)throw Error('invalid_schedule_clock')
  const totals={skipped:0,observed:0,context:0}
  // An invalid binding must not wake a writer. After a failed page, rotate
  // past its last candidate so even tickLimit broken heads cannot starve #17.
  const after=this.retryAfter
  const due=this.db.readTx(d=>{
   const scan=`SELECT h.next_utc,h.source_id,h.revision ${dueScope}`
   const order='ORDER BY h.next_utc,h.source_id LIMIT ?'
   if(!after)return d.prepare(`${scan} ${order}`).all(now,limit)
   // Two disjoint ranges preserve the due index and cap the whole pass.
   const page=d.prepare(`${scan} AND (h.next_utc,h.source_id)>(?,?) ${order}`).all(now,after.at,after.id,limit)
   if(page.length<limit)page.push(...d.prepare(`${scan} AND (h.next_utc,h.source_id)<=(?,?) ${order}`).all(now,after.at,after.id,limit-page.length))
   return page
  })
  let firstFailure:Error|undefined
  for(const head of due){
   assertRuntimeOwner(owner)
   let settling=false
   try{
    this.db.writeTx(d=>{
     assertRuntimeOwner(owner)
     // A UI command may have retired the display, port or plan after the
     // scan. The authoritative read and settlement share one per-plan lock.
     const v=d.prepare(`SELECT h.next_utc,v.*,p.cursor ${dueScope}
      AND h.source_id=? AND h.revision=? AND h.next_utc=?`).get(now,head.source_id!,head.revision!,head.next_utc!)
     if(!v)return
     settling=true
     const id=String(v.source_id),revision=Number(v.revision),cursor=Number(v.cursor)
     const first=Number(v.next_utc),step=Number(v.interval_ms),missed=Math.floor((now-first)/step),at=first+missed*step
     const deferred=scheduleDeferredIn(d,v.task_id===null||v.task_id===undefined?null:String(v.task_id))
     const disposition=deferred?'skipped':missed&&v.misfire==='skip'?'skipped':
      d.prepare('SELECT 1 FROM assistant_schedule_authorized WHERE source_id=? AND revision=?').get(id,revision)?'context':'observed'
     const eventKey=id+':'+at
     // All ledger writes, source event, delivery and both cursors commit together.
     d.prepare('INSERT INTO assistant_schedule_occurrences VALUES(?,?,?,?,?,?,?,?,?)').run(id,at,revision,eventKey,owner!.epoch,v.generation!,now,disposition,missed)
     if(disposition!=='skipped'){
      const src=sourceIn(d,now)
      src.registerPublisher('schedule',(_tx,port,record)=>{
       if(port.sourceId!==id||record!==eventKey)throw Error('source_record_scope_denied')
       return {eventId:eventKey,sourceRevision:String(revision),occurredAt:at,
        content:'计划到期（只读观测，非操作授权）：'+new Date(at).toISOString(),
        payload:{scheduleId:port.scope.scheduleId,scheduledAtUtc:at,revision,missed,disposition}}
      })
      const receipt=src.publisher(id,Number(v.source_revision)).ingest({expectedCursor:cursor,nextCursor:cursor+1,records:[{position:cursor+1,event:eventKey}]})
      if(receipt.stored!==1||receipt.queued!==(disposition==='context'?1:0))throw Error('schedule_delivery_incomplete')
     }
     if(d.prepare('UPDATE assistant_schedule_heads SET next_utc=? WHERE source_id=? AND revision=? AND next_utc=?')
      .run(at+step,id,revision,first).changes!==1)throw Error('schedule_revision_conflict')
     totals[disposition]++
     settling=false
    })
   }catch(error){
    // Never loop on lock, commit, recovery or storage errors. Only a
    // plan-local rejection (including SQLite CONSTRAINT, primary code 19)
    // can be isolated. The poller must still report the original error.
    if(!settling||!(error instanceof Error)||error instanceof AggregateError||
     'errcode' in error&&(Number(error.errcode)&255)!==19)throw error
    firstFailure??=error
   }
  }
  if(firstFailure){
   const last=due[due.length-1]!
   this.retryAfter={at:Number(last.next_utc),id:String(last.source_id)}
   throw firstFailure
  }
  delete this.retryAfter
  return totals
 }
}

/** Only the same kernel-lock owner that drives Runs advances the wall clock.
 * The poller owns no work outside the synchronous pass. Closing it
 * before releasing the role prevents a callback surviving owner shutdown.
 */
export function startAssistantSchedules(db:Store,owner:RuntimeOwner,warn:()=>void){
 assertRuntimeOwner(owner)
 const schedules=new AssistantSchedules(db,owner)
 let closed=false
 const poll=()=>{
  if(closed)return
  try{
   schedules.tick()
  }catch{warn()}
 }
 const timer=setInterval(poll,1000)
 timer.unref()
 poll()
 return {close(){closed=true;clearInterval(timer)}}
}
