import {ExternalSensingService,evaluateExternalSensing,routeRemoteOperationReceipt,type ExternalSensingLevel,type ExternalSensingPolicy} from './external-sensing.ts'
import type {Context} from '@deepseek-ai/cordis'
import {assertTaskAssistantIn,assistantObjectScopeSql,type SchedulePublication,type ScheduleStamp,type SourcePortView,type SourceSubscriptions} from '@cluskit/plugin-ops-store'
import {assertAssistant,assertNotQuarantined} from './policy.ts'

type Sql=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Sql['prepare']>['get']>>
type SourceKind=SourcePortView['kind']
export type AssistantSourcePage=ReturnType<ReturnType<typeof installAssistantSources>['state']>
export interface AssistantScheduleHead {
 sourceId:string;revision:number;nextUtc:number|null;firstUtc:number;intervalMs:number
 misfire:string;taskId:string|null;generation:number;bindingRevision:number
}
const supported=new Set<SourceKind>(['operation_receipt','health','internal_result'])
const identifier=(value:unknown):string=>{
 if(typeof value!=='string'||!value.length||value.length>250||/[\x00-\x20\x7f]/u.test(value))throw Error('invalid_source_record')
 return value
}
function recordIdentity(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||!('id' in value)||!('position' in value)
  ||!Number.isSafeInteger(value.position)||Number(value.position)<1)throw Error('invalid_source_record')
 return {id:identifier(value.id),position:Number(value.position)}
}
function receiptIn(tx:Sql,source:SourcePortView,event:unknown){
 const record=recordIdentity(event),operationId=identifier((source.scope as {operationId?:unknown}).operationId)
 const row=tx.prepare(`SELECT e.rowid AS position,e.*,o.task_id FROM ops_effect_receipts e JOIN ops_operations o ON o.operation_id=e.operation_id
  JOIN tasks t ON t.id=o.task_id WHERE e.receipt_id=? AND e.rowid=? AND e.operation_id=? AND ${assistantObjectScopeSql('task','t.id')}`).get(record.id,record.position,operationId,source.sessionId)
 if(!row)throw Error('source_record_scope_denied')
 const state=String(row.remote_execution_state).toLowerCase()
 const members=tx.prepare('SELECT hold_id,object_ref FROM ops_hold_members WHERE operation_id=?').all(operationId)
 const route=routeRemoteOperationReceipt({operationId,targetRefs:members.map(x=>String(x.object_ref)),holdIds:members.map(x=>String(x.hold_id)),state:state==='timeout'||state==='lost'?state:row.remote_exit_verified===1&&state==='exited'&&(row.outcome==='failed'||row.outcome==='cancelled')?'failed':row.remote_exit_verified===1&&state==='exited'&&row.outcome==='completed'?'succeeded':'unknown'})
 const payload={reconcileRequired:route.reconcileRequired,retainHold:route.retainHold,holdIds:route.holdIds,receiptId:row.receipt_id,operationId:row.operation_id,taskId:row.task_id,providerId:row.provider_id,requestKey:row.request_key,
  generation:row.generation,remoteJobId:row.remote_job_id,remoteExecutionState:row.remote_execution_state,
  remoteExitVerified:row.remote_exit_verified===1,outcome:row.outcome,receivedAt:row.received_at}
 return {eventId:record.id,sourceRevision:'1',occurredAt:Number(row.received_at),payload,
  content:`Operation 回执（只读事实，不是新的操作授权）：${JSON.stringify(payload)}`}
}
function validSensing(value:unknown):ExternalSensingPolicy|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null
 const v=value as {level?:unknown;updatedAt?:unknown},level=v.level
 if(level!=='off'&&level!=='observe'&&level!=='auto_readonly')return null
 return {level:level as ExternalSensingLevel,updatedAt:typeof v.updatedAt==='number'?v.updatedAt:0}
}
function resolveSensing(tx:Sql,sensing:ExternalSensingService):ExternalSensingPolicy{
 const current=sensing.get()
 if(sensing.hasPersistence()||current.updatedAt!==0)return current
 try{
  const raw=tx.prepare("SELECT value FROM assistant_settings WHERE key='sensing'").get()?.value
  if(typeof raw==='string')return validSensing(JSON.parse(raw))??current
 }catch{/* older archives without settings keep the in-memory default */}
 return current
}
function driftIn(tx:Sql,source:SourcePortView,event:unknown,sensing?:ExternalSensingService){
 const record=recordIdentity(event),objectRef=identifier((source.scope as {objectRef?:unknown}).objectRef)
 const row=tx.prepare('SELECT rowid AS position,* FROM asset_drift_events WHERE event_id=? AND rowid=? AND object_ref=?').get(record.id,record.position,objectRef)
 if(!row)throw Error('source_record_scope_denied')
 const policy=sensing?resolveSensing(tx,sensing):{level:'observe' as const,updatedAt:0}
 const decision=evaluateExternalSensing(policy,{sourceKind:'alert',actionKind:'read',summary:objectRef})
 // External sensing never grants write/reboot/self-heal authority. The
 // structured marker is advisory provenance only; every ingestion stays readonly.
 const payload={eventId:row.event_id,objectRef:row.object_ref,cause:row.cause,evidenceRef:row.evidence_ref,observedAt:row.observed_at,
  authoritative:false,workMode:'readonly' as const,sensing:{level:policy.level,mode:decision.mode}}
 const prefix=decision.mode==='record_only'
  ?'外部感知温和提醒（仅记录，不打断当前对话，不自动派发写任务）：'
  :decision.mode==='dispatch_readonly'
   ?'外部感知自动只读排查（workMode: readonly，永久禁止写操作与自愈隔离）：'
   :''
 return {eventId:record.id,sourceRevision:'1',occurredAt:Number(row.observed_at),payload,
  content:`${prefix}资产漂移观测（只读背景，不表示已修复或允许变更）：${JSON.stringify(payload)}`}
}
function resultIn(tx:Sql,source:SourcePortView,event:unknown){
 const record=recordIdentity(event),runId=identifier((source.scope as {runId?:unknown}).runId)
 const row=tx.prepare(`SELECT z.rowid AS position,z.*,a.run_id,a.task_id FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id
  JOIN tasks t ON t.id=a.task_id WHERE z.result_id=? AND z.rowid=? AND a.run_id=? AND ${assistantObjectScopeSql('task','t.id')}
  AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL`).get(record.id,record.position,runId,source.sessionId)
 if(!row)throw Error('source_record_scope_denied')
 const report=JSON.parse(String(row.body_json)) as {kind?:unknown;summary?:unknown;evidenceRefs?:unknown}
 if(typeof report.summary!=='string'||Buffer.byteLength(report.summary)>8192)throw Error('invalid_source_record')
 const payload={resultId:row.result_id,runId:row.run_id,taskId:row.task_id,kind:row.kind,report,appliedAt:row.applied_at}
 return {eventId:record.id,sourceRevision:'1',occurredAt:Number(row.applied_at),payload,
  content:`内部任务报告（来源任务的报告，不是接收任务的合同或人工批准）：${report.summary}`}
}
function recordsIn(tx:Sql,source:SourcePortView):Row[]{
 if(source.kind==='operation_receipt')return tx.prepare(`SELECT e.rowid AS position,e.receipt_id AS id FROM ops_effect_receipts e JOIN ops_operations o ON o.operation_id=e.operation_id
  JOIN tasks t ON t.id=o.task_id WHERE e.operation_id=? AND ${assistantObjectScopeSql('task','t.id')} AND e.rowid>? ORDER BY e.rowid LIMIT 16`).all((source.scope as {operationId:string}).operationId,source.sessionId,source.cursor)
 if(source.kind==='health')return tx.prepare('SELECT rowid AS position,event_id AS id FROM asset_drift_events WHERE object_ref=? AND rowid>? ORDER BY rowid LIMIT 16').all((source.scope as {objectRef:string}).objectRef,source.cursor)
 if(source.kind==='internal_result'){
  const rows=tx.prepare(`SELECT z.rowid AS position,z.result_id AS id,z.applied_at FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id JOIN tasks t ON t.id=a.task_id
   WHERE a.run_id=? AND ${assistantObjectScopeSql('task','t.id')} AND z.rowid>? ORDER BY z.rowid LIMIT 16`).all((source.scope as {runId:string}).runId,source.sessionId,source.cursor)
  // Never move beyond an earlier result whose application is still pending.
  // A rejected, settled result is quarantined by the validator; an unapplied
  // result may become valid later and must not disappear behind the cursor.
  const pending=rows.findIndex(row=>row.applied_at===null)
  return pending<0?rows:rows.slice(0,pending)
 }
 return []
}

/** Consume only existing domain receipts. No RPC accepts a claimed actor, raw event, or cursor. */
export function installAssistantSources(ctx:Context,sensing=new ExternalSensingService()){
 const db=ctx.cluskitDb,sources=db.sourceSubscriptions
 const embedded=db.controlPlane?.role==='embedded'
 let closed=false,scheduled=false,flight:Promise<void>|undefined
 let afterSource:string|undefined
 const failures=new Map<string,string>()
 const registered=sources?[sources.registerPublisher('operation_receipt',receiptIn),sources.registerPublisher('health',(tx,source,event)=>driftIn(tx,source,event,sensing)),sources.registerPublisher('internal_result',resultIn)]:[]
 async function consume(){
  if(!sources||!embedded||closed||db.getRuntimeState().recovery_quarantine!==0)return
  const sessionId=db.readTx(tx=>tx.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id)
  if(typeof sessionId!=='string')return
  sources.advance(50)
  db.runtime?.enqueueSourceInputs(16)
  let ports=sources.ports(sessionId,{limit:16,enabledOnly:true,...afterSource?{after:afterSource}:{}})
  if(!ports.length&&afterSource){afterSource=undefined;ports=sources.ports(sessionId,{limit:16,enabledOnly:true})}
  if(!ports.length){afterSource=undefined;return}
  for(const port of ports){
   afterSource=port.sourceId
   if(closed)break
   if(!port.enabled||port.mode==='off'||!supported.has(port.kind))continue
   try{
    const rows=db.readTx(tx=>recordsIn(tx,port))
    if(!rows.length){failures.delete(port.sourceId);continue}
    if(port.kind==='health'){
     const policy=db.readTx(tx=>resolveSensing(tx,sensing))
     // An explicitly configured in-memory service (for example a standalone
     // test/host adapter) is mirrored so downstream dispatch honors the same
     // policy without changing anything for the persisted production service.
     if(!sensing.hasPersistence()&&policy.updatedAt>0){
      try{
       db.writeTx(tx=>{
        const raw=tx.prepare("SELECT value FROM assistant_settings WHERE key='sensing'").get()?.value
        const stored=typeof raw==='string'?validSensing(JSON.parse(raw)):null
        if(stored?.level!==policy.level||stored.updatedAt!==policy.updatedAt)
         tx.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('sensing',?)").run(JSON.stringify(policy))
       })
      }catch{/* archives without settings still keep the in-memory policy */}
     }
     const decision=evaluateExternalSensing(policy,{sourceKind:'alert',actionKind:'read',summary:String(port.scope.objectRef??port.sourceId)})
     if(decision.mode==='dropped'){
      // Off still advances the domain cursor so re-enabling does not replay old alerts.
      db.writeTx(tx=>tx.prepare("UPDATE source_ports SET cursor=?,updated_at=? WHERE source_id=? AND cursor=? AND revision=?").run(Number(rows.at(-1)!.position),Date.now(),port.sourceId,port.cursor,port.revision))
      continue
     }
    }
    sources.publisher(port.sourceId,port.revision).ingest({expectedCursor:port.cursor,nextCursor:Number(rows.at(-1)!.position),
     records:rows.map(row=>({position:Number(row.position),event:{id:String(row.id),position:Number(row.position)}}))})
    db.runtime?.enqueueSourceInputs(16)
    failures.delete(port.sourceId)
   }catch(error){failures.set(port.sourceId,error instanceof Error&&/^[a-z_]{1,96}$/u.test(error.message)?error.message:'source_consumer_failed')}
  }
 }
 function wake(){
  if(closed||!embedded||scheduled)return
  scheduled=true
  queueMicrotask(()=>{scheduled=false;if(closed)return;if(flight)return
   const run=consume().finally(()=>{if(flight===run)flight=undefined});flight=run
   void run.catch(()=>{})
  })
 }
 if(embedded&&db.onWriteCommit)ctx.effect(()=>db.onWriteCommit!(()=>{wake();return undefined}))
 const clock=embedded?setInterval(wake,1000):undefined;clock?.unref()
 ctx.effect(()=>()=>{closed=true;clearInterval(clock);for(const off of registered)if(typeof off==='function')off()})
 const check=(sessionId:string)=>{if(closed)throw Error('source_consumer_closed');return db.readTx(tx=>{assertAssistant(tx,sessionId);assertNotQuarantined(tx)})}
 return {
  state(sessionId:string,taskId?:string,q:{sourceCursor?:string;subscriptionCursor?:string;limit?:number}={}){
   db.readTx(tx=>assertAssistant(tx,sessionId))
   const limit=q.limit??16
   if(!Number.isSafeInteger(limit)||limit<1||limit>40)throw Error('invalid_source_page')
   const ports=sources?.ports(sessionId,{limit:limit+1,...q.sourceCursor?{after:q.sourceCursor}:{}})??[]
   const subscriptions=sources?.subscriptions(sessionId,taskId,{limit:limit+1,...q.subscriptionCursor?{after:q.subscriptionCursor}:{}})??[]
   const visible=ports.slice(0,limit),ids=new Set(visible.map(port=>port.sourceId))
   // Source-port revision is not the plan CAS. Report the exact approved head
   // on this owner-scoped page, never infer it from cursor or wall time.
   const schedules:AssistantScheduleHead[]=db.assistantSchedules?db.readTx(tx=>{
    assertAssistant(tx,sessionId)
    const head=tx.prepare(`SELECT h.source_id AS sourceId,h.revision,h.next_utc AS nextUtc,v.first_utc AS firstUtc,
     v.interval_ms AS intervalMs,v.misfire,v.task_id AS taskId,v.generation,v.binding_revision AS bindingRevision
     FROM assistant_schedule_heads h JOIN assistant_schedule_versions v ON v.source_id=h.source_id AND v.revision=h.revision
     WHERE h.source_id=? AND ${assistantObjectScopeSql('source','h.source_id')}`)
    return visible.filter(p=>p.kind==='schedule').flatMap(p=>head.all(p.sourceId,sessionId)).map(row=>({
     sourceId:String(row.sourceId),revision:Number(row.revision),nextUtc:row.nextUtc===null?null:Number(row.nextUtc),
     firstUtc:Number(row.firstUtc),intervalMs:Number(row.intervalMs),misfire:String(row.misfire),
     taskId:row.taskId===null?null:String(row.taskId),generation:Number(row.generation),bindingRevision:Number(row.bindingRevision),
    }))
   }):[]
   return {ports:visible,schedules,subscriptions:subscriptions.slice(0,limit),
    ...ports.length>limit?{nextSourceCursor:visible.at(-1)!.sourceId}:{},...subscriptions.length>limit?{nextSubscriptionCursor:subscriptions[limit-1]!.subscriptionId}:{},
   consumers:[{kind:'operation_receipt',available:embedded,producer:'ops_effect_receipts'},{kind:'health',available:embedded,producer:'asset_drift_events'},
    {kind:'internal_result',available:embedded,producer:'run_results'},{kind:'schedule',available:Boolean(db.assistantSchedules),producer:db.assistantSchedules?'assistant_schedule_occurrences':null}],failures:[...failures].filter(([sourceId])=>ids.has(sourceId)).map(([sourceId,code])=>({sourceId,code}))}
  },
  publishSchedule(q:SchedulePublication){
   check(q.sessionId);if(!db.assistantSchedules)throw Error('source_consumer_unavailable')
   return db.assistantSchedules.publish(q)
  },
  disableSchedule(q:ScheduleStamp){
   check(q.sessionId);if(!db.assistantSchedules)throw Error('source_consumer_unavailable')
   return db.assistantSchedules.disable(q)
  },
  configure(q:Parameters<SourceSubscriptions['configureOwner']>[0]){
   check(q.sessionId);if(!sources||!embedded||!supported.has(q.kind))throw Error('source_consumer_unavailable')
   db.readTx(tx=>{
    const scope=q.scope
    if(q.kind==='operation_receipt'){
     const operation=tx.prepare('SELECT task_id FROM ops_operations WHERE operation_id=?').get(identifier(scope?.operationId))
     if(!operation)throw Error('source_record_scope_denied');assertTaskAssistantIn(tx,q.sessionId,String(operation.task_id))
    }
    if(q.kind==='internal_result'){
     const run=tx.prepare('SELECT task_id FROM task_runs WHERE run_id=?').get(identifier(scope?.runId))
     if(!run)throw Error('source_record_scope_denied');assertTaskAssistantIn(tx,q.sessionId,String(run.task_id))
    }
    if(q.kind==='health'&&!tx.prepare('SELECT 1 FROM ops_assets WHERE object_ref=?').get(identifier(scope?.objectRef)))throw Error('source_record_scope_denied')
   })
   const result=sources.configureOwner(q);wake();return result
  },
  subscribe(q:Parameters<SourceSubscriptions['subscribeOwner']>[0]){
   check(q.sessionId);if(!sources||!embedded)throw Error('source_consumer_unavailable')
   if(db.readTx(tx=>tx.prepare("SELECT 1 FROM source_ports WHERE source_id=? AND kind='schedule'").get(q.sourceId)))throw Error('schedule_publication_required')
   const result=sources.subscribeOwner(q);wake();return result},
  async pump(){if(flight)await flight;await consume()},
 }
}
