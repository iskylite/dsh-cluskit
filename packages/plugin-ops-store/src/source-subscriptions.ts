import {assertAssistantDisplayIn,assertLogicalSourceIn,assertTaskAssistantIn,assistantObjectScopeSql,sameAssistantIn} from './assistant-identity.ts'
import {createHash,randomUUID} from 'node:crypto'
import {types} from 'node:util'
import type {OpsDatabase,Row,Sql} from './db.ts'
import {retireInputRunsIn} from './task-runs.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export type SourceKind='operation_receipt'|'health'|'schedule'|'internal_result'
export type SourceMode='off'|'observe'|'auto'
export type SubscriptionMode='own'|'context'
export interface SourcePortView {sourceId:string;sessionId:string;kind:SourceKind;scope:Record<string,string>;threadId:string;threadRef:string;mode:SourceMode;enabled:boolean;revision:number;cursor:number;generation:number}
export interface SourceSubscriptionView {subscriptionId:string;sourceId:string;taskId:string;mode:SubscriptionMode;enabled:boolean;revision:number;generation:number;startSequence:number;cursorSequence:number;deliveredSequence:number;ackSequence:number}
export interface SourceInputRef {deliveryId:string;sourceId:string;eventId:string;subscriptionId:string;subscriptionRevision:number;sourceRevision:string;sequence:number;inputMode:SubscriptionMode;contentDigest:string;generation:number}
export interface SourceContextCandidate {inputId:string;content:string;materialIds:string[];inputMode:'context';contextRefs:SourceInputRef[]}
export interface SourceEventInput {eventId:string;sourceRevision:string;content:string;occurredAt:number;payload:unknown;supersedesSourceRevision?:string}
export interface SourceIngestBatch {expectedCursor:number;nextCursor:number;records:readonly {position:number;event:unknown}[]}
export interface SourceIngestReceipt {sourceId:string;cursor:number;stored:number;duplicates:number;quarantined:number;queued:number;observed:number}
export type SourcePublisherValidator=(tx:Sql,source:SourcePortView,event:unknown)=>SourceEventInput
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
const key=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=250&&!/[\x00-\x1f\x7f]/u.test(v)
const requireKey=(v:unknown)=>{if(!key(v))throw Error('invalid_source_request')}
function canonical(v:unknown,depth=0):unknown {
 if(depth>16)throw Error('invalid_source_event')
 if(v===null||typeof v==='string'||typeof v==='boolean')return v
 if(typeof v==='number'){if(!Number.isFinite(v))throw Error('invalid_source_event');return v}
 if(Array.isArray(v))return v.map(x=>canonical(x,depth+1))
 if(v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v)))return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x,depth+1)]))
 throw Error('invalid_source_event')
}
const json=(v:unknown)=>JSON.stringify(canonical(v))
function rawEvidence(v:unknown){try{const raw=json(v);return Buffer.byteLength(raw)<=256*1024?raw:JSON.stringify({truncated:true,sha256:hash(raw),bytes:Buffer.byteLength(raw),excerpt:raw.slice(0,16384)})}catch{return JSON.stringify({unserializable:true,type:typeof v})}}
const port=(r:Row):SourcePortView=>({sourceId:String(r.source_id),sessionId:String(r.session_id),kind:r.kind as SourceKind,scope:JSON.parse(String(r.scope_json)) as Record<string,string>,threadId:String(r.thread_id),threadRef:String(r.thread_ref),mode:r.mode as SourceMode,enabled:r.enabled===1,revision:Number(r.revision),cursor:Number(r.cursor),generation:Number(r.generation)})
const subscription=(r:Row):SourceSubscriptionView=>({subscriptionId:String(r.subscription_id),sourceId:String(r.source_id),taskId:String(r.task_id),mode:r.mode as SubscriptionMode,enabled:r.enabled===1,revision:Number(r.revision),generation:Number(r.generation),startSequence:Number(r.start_sequence),cursorSequence:Number(r.cursor_sequence),deliveredSequence:Number(r.delivered_sequence),ackSequence:Number(r.ack_sequence)})
function authority(d:Sql,sessionId:string,write=true,logical=false){(logical?assertLogicalSourceIn:assertAssistantDisplayIn)(d,sessionId);const state=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!;if(write&&state.recovery_quarantine!==0)throw Error('recovery_quarantine');return Number(state.recovery_generation)}
function target(d:Sql,sessionId:string,taskId:string,revision:number,control:number){const t=assertTaskAssistantIn(d,sessionId,taskId);if(!t)throw Error('assistant_task_scope_denied');if(t.revision!==revision||t.control_revision!==control)throw Error('stale_task_revision');if(t.status==='completed'||t.status==='cancelled'||t.control_intent==='stop')throw Error('terminal_task');return t}
function receipt<T>(d:Sql,requestKey:string,kind:string,digest:string):T|undefined {requireKey(requestKey);const old=d.prepare('SELECT * FROM source_owner_actions WHERE request_key=?').get(requestKey);if(!old)return;if(old.kind!==kind||old.params_digest!==digest)throw Error('request_key_conflict');return JSON.parse(String(old.receipt_json)) as T}
function save(d:Sql,requestKey:string,kind:string,digest:string,result:unknown,now:number){d.prepare('INSERT INTO source_owner_actions VALUES(?,?,?,?,?)').run(requestKey,kind,digest,JSON.stringify(result),now)}
function ref(row:Row):SourceInputRef{return {deliveryId:String(row.delivery_id),sourceId:String(row.source_id),eventId:String(row.event_id),subscriptionId:String(row.subscription_id),subscriptionRevision:Number(row.subscription_revision),sourceRevision:String(row.source_revision),sequence:Number(row.sequence),inputMode:row.input_mode as SubscriptionMode,contentDigest:String(row.content_digest),generation:Number(row.generation)}}
const deliverySelect=`SELECT d.*,e.source_revision,e.content_digest,e.content FROM source_deliveries d JOIN source_events e ON e.event_id=d.event_id`

// Only schema 32 has an owner-published schedule. A late subscription
// cannot turn an earlier unowned/observed occurrence into delegated work.
const scheduleLedger=(d:Sql)=>Boolean(d.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='assistant_schedule_context'").get())
function allowedSchedule(d:Sql,eventId:string,sub:Row){
 return scheduleLedger(d)&&Boolean(d.prepare('SELECT 1 FROM assistant_schedule_context WHERE event_id=? AND subscription_id=? AND subscription_revision=? AND task_id=?')
  .get(eventId,sub.subscription_id!,sub.revision!,sub.task_id!))
}

/** Sources are configured by owner commands; only trusted registered code can
 * obtain an ingest closure. Event payload fields never impersonate that owner. */
export class SourceSubscriptions {
 private readonly db:Store
 private readonly now:()=>number
 private readonly publishers=new Map<SourceKind,{validator:SourcePublisherValidator}>()
 constructor(db:Store,now=Date.now){this.db=db;this.now=now}
 registerPublisher(kind:SourceKind,validator:SourcePublisherValidator){
  if(!['operation_receipt','health','schedule','internal_result'].includes(kind)||typeof validator!=='function'||types.isAsyncFunction(validator))throw Error('invalid_source_publisher')
  const old=this.publishers.get(kind);if(old)throw Error('source_publisher_already_registered')
  const registration={validator};this.publishers.set(kind,registration)
  return ()=>{if(this.publishers.get(kind)===registration)this.publishers.delete(kind)}
 }
 configureOwner(q:{sessionId:string;sourceId?:string;kind:SourceKind;scope:Record<string,string>;mode?:SourceMode;expectedRevision:number;requestKey:string;enabled?:boolean}):SourcePortView {
  if(q.sourceId!==undefined)requireKey(q.sourceId)
  if(q.enabled!==undefined&&typeof q.enabled!=='boolean')throw Error('invalid_source_request')
  const scopeKey=({operation_receipt:'operationId',health:'objectRef',schedule:'scheduleId',internal_result:'runId'} as const)[q.kind]
  if(!scopeKey||!q.scope||Object.keys(q.scope).length!==1||!key(q.scope[scopeKey])||!Number.isSafeInteger(q.expectedRevision)||q.expectedRevision<0)throw Error('invalid_source_scope')
  const mode=q.mode??'observe';if(!['off','observe','auto'].includes(mode))throw Error('invalid_source_mode')
  const scope=json(q.scope),digest=hash(json({...q,mode,enabled:q.enabled??true,sourceId:q.sourceId??null})),now=this.now()
  return this.db.writeTx(d=>{
   const generation=authority(d,q.sessionId),prior=receipt<SourcePortView>(d,q.requestKey,'configure',digest);if(prior)return prior
   const id=q.sourceId??String(d.prepare('SELECT source_id FROM source_ports WHERE kind=? AND scope_json=? AND '+assistantObjectScopeSql('source','source_id')).get(q.kind,scope,q.sessionId)?.source_id??'source-'+hash(assertAssistantDisplayIn(d,q.sessionId).assistantId+':'+q.kind+':'+scope)),old=d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(id)
   if(old&&(!sameAssistantIn(d,String(old.session_id),q.sessionId)||old.kind!==q.kind||old.scope_json!==scope))throw Error('source_binding_changed')
   if((old?.revision??0)!==q.expectedRevision)throw Error('source_revision_conflict')
   const enabled=q.enabled??true
   if(old){if(old.mode!==mode||old.enabled!==(enabled?1:0)||old.generation!==generation){
    this.closeDeliveriesIn(d,'source_id',id,'source_reconfigured')
    d.prepare('UPDATE source_ports SET mode=?,enabled=?,revision=revision+1,generation=?,updated_at=? WHERE source_id=?').run(mode,enabled?1:0,generation,now,id)
    d.prepare('UPDATE assistant_sources SET enabled=?,config_revision=config_revision+1 WHERE source_id=?').run(enabled?1:0,id)
   }}
   else{
    const sid=id,threadRef=scopeKey.replace(/Id$/u,'')+':'+q.scope[scopeKey],threadId='source-thread:'+hash(id)
    d.prepare("INSERT INTO assistant_sources(source_id,session_id,kind,actor,created_at) VALUES(?,?,?,'internal',?)").run(sid,q.sessionId,q.kind,now)
    d.prepare('INSERT INTO assistant_threads(thread_id,source_id,task_id) VALUES(?,?,NULL)').run(threadId,sid)
    d.prepare('INSERT INTO source_ports VALUES(?,?,?,?,?,?,?,?,1,?,0,?,?)').run(id,q.sessionId,q.kind,scope,threadId,threadRef,mode,enabled?1:0,generation,now,now)
   }
   const result=port(d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(id)!);save(d,q.requestKey,'configure',digest,result,now);return result
  })
 }
 subscribeOwner(q:{sessionId:string;sourceId:string;taskId:string;mode:SubscriptionMode;expectedRevision:number;expectedTaskRevision:number;expectedControlRevision:number;requestKey:string;enabled?:boolean;fromSequence?:number}):SourceSubscriptionView {
  if(q.enabled!==undefined&&typeof q.enabled!=='boolean')throw Error('invalid_source_request')
  if(!['own','context'].includes(q.mode)||!Number.isSafeInteger(q.expectedRevision)||q.expectedRevision<0||q.fromSequence!==undefined&&(!Number.isSafeInteger(q.fromSequence)||q.fromSequence<0))throw Error('invalid_source_subscription')
  const digest=hash(json({...q,enabled:q.enabled??true,fromSequence:q.fromSequence??null})),now=this.now()
  return this.db.writeTx(d=>{
   const generation=authority(d,q.sessionId),prior=receipt<SourceSubscriptionView>(d,q.requestKey,'subscribe',digest);if(prior)return prior
   target(d,q.sessionId,q.taskId,q.expectedTaskRevision,q.expectedControlRevision)
   const source=d.prepare('SELECT * FROM source_ports WHERE source_id=? AND '+assistantObjectScopeSql('source','source_id')).get(q.sourceId,q.sessionId);if(!source)throw Error('source_not_found')
   const old=d.prepare('SELECT * FROM source_subscriptions WHERE source_id=? AND task_id=? AND mode=?').get(q.sourceId,q.taskId,q.mode)
   if((old?.revision??0)!==q.expectedRevision)throw Error('source_subscription_conflict')
   const enabled=q.enabled??true
   if(enabled&&d.prepare('SELECT 1 FROM source_subscriptions WHERE source_id=? AND task_id=? AND mode<>? AND enabled=1').get(q.sourceId,q.taskId,q.mode))throw Error('source_subscription_mode_conflict')
   const id=old?String(old.subscription_id):randomUUID(),from=q.fromSequence??Number(d.prepare('SELECT sequence FROM assistant_threads WHERE thread_id=?').get(source.thread_id!)!.sequence)
   if(from>Number(d.prepare('SELECT sequence FROM assistant_threads WHERE thread_id=?').get(source.thread_id!)!.sequence))throw Error('invalid_source_cursor')
   if(old){
    this.closeDeliveriesIn(d,'subscription_id',id,'subscription_reconfigured')
    d.prepare('UPDATE source_subscriptions SET enabled=?,revision=revision+1,generation=?,start_sequence=?,cursor_sequence=?,delivered_sequence=?,ack_sequence=?,updated_at=? WHERE subscription_id=?').run(enabled?1:0,generation,from,from,from,from,now,id)
   }else d.prepare('INSERT INTO source_subscriptions VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?)').run(id,q.sourceId,q.taskId,q.mode,enabled?1:0,generation,from,from,from,from,now,now)
   this.dispatchIn(d,id,50)
   const result=subscription(d.prepare('SELECT * FROM source_subscriptions WHERE subscription_id=?').get(id)!);save(d,q.requestKey,'subscribe',digest,result,now);return result
  })
 }
 ports(sessionId:string,q:{after?:string;limit?:number;enabledOnly?:boolean}={}):SourcePortView[]{const limit=q.limit??50;if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_source_page');return this.db.readTx(d=>{authority(d,sessionId,false);return d.prepare('SELECT * FROM source_ports WHERE '+assistantObjectScopeSql('source','source_id')+' AND source_id>? AND (?=0 OR enabled=1) ORDER BY source_id LIMIT ?').all(sessionId,q.after??'',q.enabledOnly?1:0,limit).map(port)})}
 subscriptions(sessionId:string,taskId?:string,q:{after?:string;limit?:number;enabledOnly?:boolean}={}):SourceSubscriptionView[]{const limit=q.limit??50;if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_source_page');return this.db.readTx(d=>{authority(d,sessionId,false);return d.prepare('SELECT s.* FROM source_subscriptions s JOIN source_ports p ON p.source_id=s.source_id WHERE '+assistantObjectScopeSql('source','p.source_id')+' AND (? IS NULL OR s.task_id=?) AND s.subscription_id>? AND (?=0 OR s.enabled=1) ORDER BY s.subscription_id LIMIT ?').all(sessionId,taskId??null,taskId??null,q.after??'',q.enabledOnly?1:0,limit).map(subscription)})}
 publisher(sourceId:string,expectedRevision:number){
  const source=this.db.readTx(d=>{const row=d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(sourceId);if(!row)throw Error('source_not_found');authority(d,String(row.session_id),true,true);return port(row)})
  const registration=this.publishers.get(source.kind);if(!registration)throw Error('source_publisher_unavailable')
  if(source.revision!==expectedRevision||!source.enabled||source.mode==='off')throw Error('source_revision_conflict')
  return Object.freeze({ingest:(batch:SourceIngestBatch)=>this.ingest(source,registration,batch)})
 }
 private ingest(pin:SourcePortView,registration:{validator:SourcePublisherValidator},batch:SourceIngestBatch):SourceIngestReceipt {
  if(!Number.isSafeInteger(batch.expectedCursor)||batch.expectedCursor<0||!Number.isSafeInteger(batch.nextCursor)||batch.nextCursor<batch.expectedCursor||!Array.isArray(batch.records)||batch.records.length>50)throw Error('invalid_source_cursor')
  let previous=batch.expectedCursor
  for(const record of batch.records){if(!Number.isSafeInteger(record.position)||record.position<=previous)throw Error('invalid_source_cursor');previous=record.position}
  if(previous!==batch.nextCursor)throw Error('source_cursor_uncovered')
  if(this.publishers.get(pin.kind)!==registration)throw Error('source_publisher_unavailable')
  const batchDigest=hash(rawEvidence(batch)),now=this.now()
  const result=this.db.writeTx(d=>{
   const generation=authority(d,pin.sessionId,true,true),row=d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(pin.sourceId)!
   if(!row||row.revision!==pin.revision||row.generation!==pin.generation||generation!==pin.generation||row.enabled!==1||row.mode==='off')throw Error('source_revision_conflict')
   const prior=d.prepare('SELECT * FROM source_ingest_batches WHERE source_id=? AND config_revision=? AND generation=? AND expected_cursor=? AND next_cursor=?').get(pin.sourceId,pin.revision,pin.generation,batch.expectedCursor,batch.nextCursor)
   if(prior){if(prior.params_digest!==batchDigest)throw Error('source_cursor_conflict');return JSON.parse(String(prior.receipt_json)) as SourceIngestReceipt}
   if(row.cursor!==batch.expectedCursor)throw Error('source_cursor_conflict')
   const receipt:SourceIngestReceipt={sourceId:pin.sourceId,cursor:batch.nextCursor,stored:0,duplicates:0,quarantined:0,queued:0,observed:0}
   for(const record of batch.records){
    const raw=rawEvidence(record.event);let event:SourceEventInput,payload:string,digest:string
    try{
     event=registration.validator(d,port(row),record.event)
     if(event&&typeof (event as unknown as {then?:unknown}).then==='function')throw Error('source_publisher_async')
     requireKey(event.eventId);requireKey(event.sourceRevision)
     if(typeof event.content!=='string'||!event.content.trim()||Buffer.byteLength(event.content)>48*1024||event.content.includes('\0')||!Number.isSafeInteger(event.occurredAt)||event.occurredAt<0)throw Error('invalid_source_event')
     payload=json(event.payload);if(Buffer.byteLength(payload)>64*1024)throw Error('source_event_size_limit')
     digest=hash(json({event,raw}))
    }catch(error){
     if(error instanceof Error&&error.message==='source_publisher_async')throw error
     const reason=error instanceof Error&&/^[a-z_]{2,96}$/u.test(error.message)?error.message:'invalid_source_event'
     this.quarantineIn(d,pin.sourceId,record.position,'bad_record',reason,raw,now);receipt.quarantined++;continue
    }
    const existing=d.prepare('SELECT * FROM source_events WHERE source_id=? AND external_event_id=? AND source_revision=?').get(pin.sourceId,event.eventId,event.sourceRevision)
    if(existing){
     if(existing.event_digest!==digest){this.quarantineIn(d,pin.sourceId,record.position,'event_conflict','source_event_conflict',raw,now);receipt.quarantined++}
     else receipt.duplicates++
     continue
    }
    let supersedes:string|null=null
    if(event.supersedesSourceRevision!==undefined){
     if(!key(event.supersedesSourceRevision)){this.quarantineIn(d,pin.sourceId,record.position,'bad_record','invalid_source_event',raw,now);receipt.quarantined++;continue}
     const predecessor=d.prepare('SELECT event_id FROM source_events WHERE source_id=? AND external_event_id=? AND source_revision=?').get(pin.sourceId,event.eventId,event.supersedesSourceRevision)
     if(!predecessor){this.quarantineIn(d,pin.sourceId,record.position,'bad_record','source_predecessor_not_found',raw,now);receipt.quarantined++;continue}
     supersedes=String(predecessor.event_id)
    }
    const id=randomUUID(),triggerId=randomUUID(),inputId=randomUUID(),source=pin.sourceId
    d.prepare('UPDATE assistant_threads SET sequence=sequence+1 WHERE thread_id=?').run(pin.threadId)
    const sequence=Number(d.prepare('SELECT sequence FROM assistant_threads WHERE thread_id=?').get(pin.threadId)!.sequence)
    const eventKey='source-event:'+hash(pin.sourceId+':'+event.eventId+':'+event.sourceRevision)
    const content=JSON.stringify({sessionId:pin.sessionId,clientMessageId:eventKey,content:event.content,materialIds:[],sourceEventId:id,sourceId:pin.sourceId,sourceKind:pin.kind,sourceRevision:event.sourceRevision,authority:'observation'})
    d.prepare('INSERT INTO assistant_triggers VALUES(?,?,?,?,?,?,?,?)').run(triggerId,source,eventKey,hash(content),content,pin.threadId,sequence,now)
    d.prepare("INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,state,admission_state,created_at,updated_at) VALUES(?,?,?,?,'handled','readonly',?,?)").run(inputId,'source-admission:'+id,triggerId,pin.sessionId,now,now)
    d.prepare('INSERT INTO source_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,pin.sourceId,event.eventId,event.sourceRevision,sequence,record.position,event.content,hash(event.content),raw,digest,payload!,event.occurredAt,now,generation,triggerId,inputId,supersedes)
    d.prepare("INSERT INTO source_input_origins VALUES(?,?,'observation')").run(inputId,id)
    d.prepare('UPDATE assistant_sources SET cursor=cursor+1 WHERE source_id=?').run(source)
    receipt.stored++
   }
   for(const sub of d.prepare('SELECT subscription_id FROM source_subscriptions s WHERE source_id=? AND enabled=1 AND EXISTS(SELECT 1 FROM source_events e WHERE e.source_id=s.source_id AND e.sequence>s.cursor_sequence) ORDER BY updated_at,subscription_id LIMIT 16').all(pin.sourceId)){
    const changed=this.dispatchIn(d,String(sub.subscription_id),50);receipt.queued+=changed.queued;receipt.observed+=changed.observed
   }
   d.prepare('UPDATE source_ports SET cursor=?,updated_at=? WHERE source_id=? AND cursor=?').run(batch.nextCursor,now,pin.sourceId,batch.expectedCursor)
   d.prepare('INSERT INTO source_ingest_batches VALUES(?,?,?,?,?,?,?,?)').run(pin.sourceId,pin.revision,pin.generation,batch.expectedCursor,batch.nextCursor,batchDigest,JSON.stringify(receipt),now)
   return receipt
  })
  return result
 }
 private quarantineIn(d:Sql,sourceId:string,position:number,kind:string,reason:string,raw:string,now:number){
  d.prepare('INSERT INTO source_quarantine VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source_id,position,kind,raw_digest) DO NOTHING').run(randomUUID(),sourceId,position,kind,reason,raw,hash(raw),now)
 }
 private closeDeliveriesIn(d:Sql,column:'source_id'|'subscription_id',id:string,reason:string){
  const rows=d.prepare("SELECT * FROM source_deliveries WHERE "+column+"=? AND state IN ('queued','delivered')").all(id)
  const subscriptions=new Set<string>()
  for(const delivery of rows){
   subscriptions.add(String(delivery.subscription_id))
   if(delivery.input_mode==='own'){
    const changed=d.prepare("UPDATE assistant_input_ownership SET state='released',release_reason=?,updated_at=? WHERE input_id=? AND task_id=? AND mode='own' AND state IN ('assigned','delivered','included')").run(reason,this.now(),delivery.input_id!,delivery.task_id!)
    if(changed.changes){retireInputRunsIn(d,{taskId:String(delivery.task_id),inputId:String(delivery.input_id)},this.now());d.prepare("UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=? WHERE input_id=? AND state='assigned' AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('handled','released','handback'))").run(this.now(),delivery.input_id!)}
   }
   d.prepare("UPDATE source_deliveries SET state='inactive' WHERE delivery_id=? AND state IN ('queued','delivered')").run(delivery.delivery_id!)
  }
  for(const id of subscriptions)this.watermarksIn(d,id)
 }
 private dispatchIn(d:Sql,subscriptionId:string,limit:number){
  const sub=d.prepare('SELECT * FROM source_subscriptions WHERE subscription_id=?').get(subscriptionId)!,source=d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(sub.source_id!)!,task=d.prepare('SELECT * FROM tasks WHERE id=?').get(sub.task_id!)!,generation=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
  authority(d,String(source.session_id),true,true)
  if(sub.enabled!==1||sub.generation!==generation||source.generation!==generation||source.enabled!==1||source.mode==='off')return {queued:0,observed:0}
  let queued=0,observed=0
  for(const event of d.prepare('SELECT * FROM source_events WHERE source_id=? AND sequence>? ORDER BY sequence LIMIT ?').all(sub.source_id!,sub.cursor_sequence!,limit)){
   let state='queued'
   if(task.status==='completed'||task.status==='cancelled'||task.control_intent==='stop'||!sameAssistantIn(d,String(task.session_id),String(source.session_id)))state='inactive'
   else if((()=>{if(source.kind==='health'){const row=d.prepare("SELECT json_extract(value,'$.level') level FROM assistant_settings WHERE key='sensing'").get();if(row&&row.level!=='auto_readonly')return true}return source.mode!=='auto'||source.kind==='schedule'&&!allowedSchedule(d,String(event.event_id),sub)})())state='observed'
   const key=String(sub.subscription_id)+':'+sub.revision+':'+event.event_id
   const old=d.prepare('SELECT 1 FROM source_deliveries WHERE delivery_key=?').get(key)
   if(!old){
    d.prepare('INSERT INTO source_deliveries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)').run(randomUUID(),sub.subscription_id!,sub.revision!,sub.source_id!,source.revision!,event.event_id!,event.input_id!,sub.task_id!,sub.mode!,event.sequence!,generation,state,key,this.now())
    if(state==='queued'&&sub.mode==='own'){
     const own=d.prepare('SELECT * FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(event.input_id!,sub.task_id!)
     if(!own)d.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','assigned',?,?,?)").run(event.input_id!,sub.task_id!,task.revision!,task.control_revision!,this.now())
     else if(own.state==='handled'||own.state==='handback'||own.state==='released'){
      d.prepare("UPDATE source_deliveries SET state='inactive' WHERE delivery_key=?").run(key);state='inactive'
     }
     if(state==='queued')d.prepare("UPDATE assistant_inputs SET state='assigned',task_id=?,updated_at=? WHERE input_id=?").run(sub.task_id!,this.now(),event.input_id!)
    }
    if(state==='queued')queued++;else observed++
   }
   d.prepare('UPDATE source_subscriptions SET cursor_sequence=?,updated_at=? WHERE subscription_id=?').run(event.sequence!,this.now(),sub.subscription_id!)
  }
  this.watermarksIn(d,subscriptionId)
  return {queued,observed}
 }
 advance(limit=50){if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('invalid_source_page');return this.db.writeTx(d=>{
  let remaining=limit,queued=0,observed=0
  const generation=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
  for(const sub of d.prepare(`SELECT s.subscription_id FROM source_subscriptions s JOIN source_ports p ON p.source_id=s.source_id
   WHERE s.enabled=1 AND p.enabled=1 AND p.mode<>'off' AND p.source_id IN (SELECT source_id FROM assistant_source_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1))) AND (SELECT recovery_quarantine FROM runtime_state WHERE singleton=1)=0 AND s.generation=? AND p.generation=? AND EXISTS(SELECT 1 FROM source_events e WHERE e.source_id=s.source_id AND e.sequence>s.cursor_sequence)
   ORDER BY s.updated_at,s.subscription_id LIMIT ?`).all(generation,generation,limit)){
   const result=this.dispatchIn(d,String(sub.subscription_id),remaining);queued+=result.queued;observed+=result.observed;remaining-=result.queued+result.observed;if(remaining<=0)break
  }
  return {queued,observed}
 })}
 contextCandidates(taskId:string,limit=16){return this.db.readTx(d=>this.contextCandidatesIn(d,taskId,limit))}
 contextCandidatesIn(d:Sql,taskId:string,limit=16):SourceContextCandidate[]{
  if(!Number.isSafeInteger(limit)||limit<1||limit>16)throw Error('invalid_source_page')
  return d.prepare(deliverySelect+` JOIN source_subscriptions s ON s.subscription_id=d.subscription_id JOIN source_ports p ON p.source_id=d.source_id
   JOIN tasks t ON t.id=d.task_id JOIN runtime_state rt ON rt.singleton=1
   WHERE d.task_id=? AND d.input_mode='context' AND d.state IN ('queued','delivered') AND s.enabled=1 AND s.revision=d.subscription_revision AND s.generation=rt.recovery_generation
   AND p.enabled=1 AND p.mode='auto' AND p.revision=d.source_config_revision AND p.generation=rt.recovery_generation AND d.generation=rt.recovery_generation
   AND rt.recovery_quarantine=0 AND p.source_id IN (SELECT source_id FROM assistant_source_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1))) AND EXISTS(SELECT 1 FROM assistant_task_owners ot JOIN assistant_source_owners os ON os.assistant_id=ot.assistant_id WHERE ot.task_id=t.id AND os.source_id=p.source_id) AND t.status NOT IN ('completed','cancelled') AND t.control_intent<>'stop'
   ${scheduleLedger(d)?"AND (p.kind<>'schedule' OR EXISTS(SELECT 1 FROM assistant_schedule_context v WHERE v.event_id=d.event_id AND v.subscription_id=d.subscription_id AND v.subscription_revision=d.subscription_revision AND v.task_id=d.task_id))":"AND p.kind<>'schedule'"}
   AND NOT EXISTS(SELECT 1 FROM run_inputs i JOIN task_runs r ON r.run_id=i.run_id WHERE i.input_id=d.input_id AND i.input_mode='context' AND r.task_id=d.task_id AND r.state NOT IN ('interrupted','cancelled','failed'))
   ORDER BY d.sequence,d.delivery_id LIMIT ?`).all(taskId,limit).map(row=>({inputId:String(row.input_id),content:String(row.content),materialIds:[],inputMode:'context' as const,contextRefs:[ref(row)]}))
 }
 refsForInputIn(d:Sql,taskId:string,inputId:string,mode:SubscriptionMode):SourceInputRef[]{return d.prepare(deliverySelect+` JOIN source_subscriptions s ON s.subscription_id=d.subscription_id JOIN source_ports p ON p.source_id=d.source_id JOIN runtime_state rt ON rt.singleton=1
 WHERE d.task_id=? AND d.input_id=? AND d.input_mode=? AND d.state IN ('queued','delivered','acknowledged') AND s.enabled=1 AND s.revision=d.subscription_revision AND s.generation=rt.recovery_generation AND p.enabled=1 AND p.mode='auto' AND p.revision=d.source_config_revision AND p.generation=rt.recovery_generation AND d.generation=rt.recovery_generation ORDER BY d.created_at DESC,d.delivery_id`).all(taskId,inputId,mode).map(ref)}
 assertRefsIn(d:Sql,taskId:string,refs:readonly SourceInputRef[]){
  if(refs.length>16)throw Error('invalid_source_refs')
  for(const pin of refs){
   const delivery=d.prepare(deliverySelect+' WHERE d.delivery_id=? AND d.task_id=?').get(pin.deliveryId,taskId)
   if(!delivery||hash(String(delivery.content))!==pin.contentDigest||json(ref(delivery))!==json(pin)||!['queued','delivered','acknowledged'].includes(String(delivery.state)))throw Error('stale_source_delivery')
   const origin=d.prepare('SELECT i.trigger_id,t.source_id,t.payload_digest,t.payload_json FROM source_input_origins o JOIN assistant_inputs i ON i.input_id=o.input_id JOIN assistant_triggers t ON t.trigger_id=i.trigger_id WHERE o.input_id=? AND o.event_id=?').get(delivery.input_id!,pin.eventId)
   if(!origin||origin.source_id!==pin.sourceId||hash(String(origin.payload_json))!==origin.payload_digest)throw Error('stale_source_delivery')
   const payload=JSON.parse(String(origin.payload_json)) as {content?:unknown;materialIds?:unknown;authority?:unknown}
   if(payload.content!==delivery.content||payload.authority!=='observation'||JSON.stringify(payload.materialIds)!=='[]')throw Error('stale_source_delivery')
   const sub=d.prepare('SELECT * FROM source_subscriptions WHERE subscription_id=?').get(pin.subscriptionId)!,source=d.prepare('SELECT * FROM source_ports WHERE source_id=?').get(pin.sourceId)!,task=d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!
   const generation=authority(d,String(source.session_id),true,true)
   if(source.kind==='schedule'&&!allowedSchedule(d,pin.eventId,sub))throw Error('source_subscription_changed')
   if(sub.enabled!==1||sub.revision!==pin.subscriptionRevision||sub.mode!==pin.inputMode||sub.generation!==generation||source.enabled!==1||source.mode!=='auto'||source.revision!==delivery.source_config_revision||source.generation!==generation||pin.generation!==generation||!sameAssistantIn(d,String(task.session_id),String(source.session_id))||task.status==='completed'||task.status==='cancelled'||task.control_intent==='stop')throw Error('source_subscription_changed')
  }
 }
 markDeliveredIn(d:Sql,taskId:string,refs:readonly SourceInputRef[]){this.assertRefsIn(d,taskId,refs);for(const pin of refs){d.prepare("UPDATE source_deliveries SET state='delivered',delivered_at=? WHERE delivery_id=? AND state='queued'").run(this.now(),pin.deliveryId);this.watermarksIn(d,pin.subscriptionId)}}
 acknowledgeIn(d:Sql,taskId:string,refs:readonly SourceInputRef[]){this.assertRefsIn(d,taskId,refs);for(const pin of refs){const row=d.prepare('SELECT state FROM source_deliveries WHERE delivery_id=?').get(pin.deliveryId)!;if(row.state==='queued')throw Error('source_delivery_not_delivered');d.prepare("UPDATE source_deliveries SET state='acknowledged',acknowledged_at=? WHERE delivery_id=? AND state='delivered'").run(this.now(),pin.deliveryId);this.watermarksIn(d,pin.subscriptionId)}}
 withdrawIn(d:Sql,taskId:string,refs:readonly SourceInputRef[]){for(const pin of refs){const row=d.prepare(deliverySelect+' WHERE d.delivery_id=? AND d.task_id=?').get(pin.deliveryId,taskId);if(!row||json(ref(row))!==json(pin)||pin.inputMode!=='own')throw Error('stale_source_delivery');d.prepare("UPDATE source_deliveries SET state='inactive' WHERE delivery_id=? AND state IN ('queued','delivered')").run(pin.deliveryId);this.watermarksIn(d,pin.subscriptionId)}}
 private watermarksIn(d:Sql,subscriptionId:string){
  const sub=d.prepare('SELECT * FROM source_subscriptions WHERE subscription_id=?').get(subscriptionId)!
  for(const [column,blocked]of [['delivered_sequence',"state='queued'"],['ack_sequence',"state IN ('queued','delivered')"]] as const){
   const first=d.prepare('SELECT min(sequence) AS n FROM source_deliveries WHERE subscription_id=? AND subscription_revision=? AND '+blocked).get(subscriptionId,sub.revision!)?.n
   const sequence=first===null||first===undefined?Number(sub.cursor_sequence):Math.max(Number(sub.start_sequence),Number(first)-1)
   d.prepare('UPDATE source_subscriptions SET '+column+'=? WHERE subscription_id=? AND '+column+'<>?').run(sequence,subscriptionId,sequence)
  }
 }
}
