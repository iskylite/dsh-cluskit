import {createHash} from 'node:crypto'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {conversationText} from './assistant-public-reply.ts'
import type {ActivityModule,ActivityStatus,AssistantActivityFilter,AssistantActivityEvent as Event,AssistantActivityOptions} from './trajectory-contract.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Link=Omit<Event,'id'|'at'|'module'|'status'|'title'|'summary'>
const ms=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=8640000000000000
const digest=(...keys:unknown[])=>createHash('sha256').update(JSON.stringify(keys)).digest('hex')
const allowedId=(v:unknown):v is string=>typeof v==='string'&&v.length<=250&&/^[\p{Letter}\p{Number}._:@/-]+$/u.test(v)
function visible(body:unknown,fallback:string){
 if(typeof body!=='string'||!conversationText(body))return fallback
 const s=body.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim()
 if(!s||/password|token|secret|bearer|authorization|cookie|api.?key|private.?key|凭据|口令|密码|密钥|令牌|系统提示|system.?prompt|developer.?message|reasoning|<\/?think|tool.?args|payload|ssh:\/\/|:\/\/\S+@|[\x00-\x1f]/iu.test(s))return fallback
 return Array.from(s).slice(0,160).join('')+(Array.from(s).length>160?'…':'')
}

// Projection only: never acquire a lease, call a provider or backfill Session.
// Explicit ownership, never time proximity, shared endpoint or same task title.
export function activityFacts(tx:Tx,assistantId:string){
 const contexts=new Map<string,Link[]>(), related=new WeakMap<Event,Link[]>()
 const events:Event[]=[],options:AssistantActivityOptions={tasks:[],schedules:[],batches:[]}
 const event=(key:string,at:unknown,module:ActivityModule,status:ActivityStatus,title:string,summary:string,link:Link,run?:string)=>{
  if(!ms(at))return
  const item={...link,id:key.slice(0,2)+'-'+digest(assistantId,key),at,module,status,title,summary}
  events.push(item)
  if(run){
   const links=contexts.get(run)??[]
   contexts.set(run,links)
   related.set(item,links)
  }
 }
 const tasks=new Map<string,string>()
 for(const r of tx.prepare(`SELECT t.id,t.title FROM assistant_task_owners o JOIN tasks t ON t.id=o.task_id
   JOIN assistant_session_members m ON m.session_id=t.session_id AND m.assistant_id=o.assistant_id
   WHERE o.assistant_id=? ORDER BY t.created_at DESC,t.id`).all(assistantId)){
  if(!allowedId(r.id))continue
  const title=visible(r.title,'任务（标题已隐藏）')
  tasks.set(r.id,title);options.tasks.push({id:r.id,title})
 }
 function task(id:unknown){
  const title=typeof id==='string'&&tasks.get(id)
  return title?{taskId:String(id),taskTitle:title}:{}
 }
 const schedules=new Map<string,string>(),batches=new Map<string,Link>()
 for(const r of tx.prepare(`SELECT p.source_id,p.scope_json FROM source_ports p
   JOIN assistant_source_owners o ON o.source_id=p.source_id
   JOIN assistant_session_members m ON m.session_id=p.session_id AND m.assistant_id=o.assistant_id
   WHERE o.assistant_id=? AND p.kind='schedule' ORDER BY p.created_at DESC,p.source_id`).all(assistantId)){
  let name:unknown
  try{name=JSON.parse(String(r.scope_json))?.scheduleId}catch{continue}
  if(typeof name!=='string')continue
  const taskTitle=name.startsWith('task-observation:')?tasks.get(name.slice('task-observation:'.length)):undefined
  const plain=allowedId(name)&&visible(name,'')===name
  const id=plain?name:'schedule-'+digest(assistantId,r.source_id)
  schedules.set(String(r.source_id),id)
  options.schedules.push({id,title:taskTitle?'定时观察 · '+taskTitle:plain?name:'定时计划（名称已隐藏）'})
 }
 for(const r of tx.prepare(`SELECT a.source_id,a.scheduled_at_utc,a.received_at,a.event_key,a.disposition,v.task_id,
    e.event_id,e.input_id FROM assistant_schedule_occurrences a
   JOIN assistant_schedule_versions v ON v.source_id=a.source_id AND v.revision=a.revision AND v.generation=a.generation
   LEFT JOIN source_events e ON e.source_id=a.source_id AND e.external_event_id=a.event_key
    AND e.source_revision=CAST(a.revision AS TEXT) AND e.generation=a.generation AND e.occurred_at=a.scheduled_at_utc
   WHERE v.assistant_id=? ORDER BY a.received_at DESC,a.event_key`).all(assistantId)){
  const scheduleId=schedules.get(String(r.source_id))
  if(!scheduleId||!ms(r.scheduled_at_utc)||!ms(r.received_at)||r.task_id&&!tasks.has(String(r.task_id)))continue
  const batchId=digest(assistantId,r.source_id,r.event_key)
  const link:Link={source:'schedule',scheduleId,batchId,...task(r.task_id)}
  if(r.event_id)batches.set(String(r.event_id),link)
  options.batches.push({id:batchId,scheduleId,at:r.scheduled_at_utc})
  const skipped=r.disposition==='skipped',context=r.disposition==='context'
  event('01'+batchId,r.received_at,'timer',skipped?'cancelled':context?'triggered':'observed',
   skipped?'已跳过本次计划':context?'定时计划触发':'计划仅作观察',
   (options.schedules.find(item=>item.id===scheduleId)?.title??'定时计划')+' · '+(skipped?'未派发':context?'触发不等于任务完成':'没有触发执行'),{...link,occurredAt:r.scheduled_at_utc})
 }
 const admitted=new Map<string,{link:Link;start:number}|null>()
 const inputs=new Map<string,Link>(),deliveries=new Map<string,Link>()
 for(const r of tx.prepare(`SELECT i.input_id,i.task_id,s.kind FROM assistant_inputs i
   JOIN assistant_input_owners o ON o.input_id=i.input_id
   JOIN assistant_session_members m ON m.session_id=i.session_id AND m.assistant_id=o.assistant_id
   JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
   JOIN assistant_sources s ON s.source_id=t.source_id
   JOIN assistant_source_owners so ON so.source_id=s.source_id AND so.assistant_id=o.assistant_id
   WHERE o.assistant_id=? AND (i.task_id IS NOT NULL OR i.input_id IN (SELECT input_id FROM assistant_route_batch_inputs)) AND s.kind='owner_ui' AND s.actor='owner'`).all(assistantId)){
  if(!allowedId(r.input_id)||r.task_id&&!tasks.has(String(r.task_id)))continue
  inputs.set(r.input_id,{source:'user',inputId:r.input_id,...task(r.task_id)})
 }
 const sources=new Map<string,Link>()
 for(const r of tx.prepare(`SELECT e.event_id,e.input_id,e.received_at,e.occurred_at,e.content,p.kind FROM source_events e
   JOIN source_ports p ON p.source_id=e.source_id
   JOIN assistant_source_owners o ON o.source_id=e.source_id
   JOIN assistant_session_members m ON m.session_id=p.session_id AND m.assistant_id=o.assistant_id
   JOIN assistant_input_owners io ON io.input_id=e.input_id AND io.assistant_id=o.assistant_id
   JOIN assistant_inputs i ON i.input_id=e.input_id AND i.trigger_id=e.trigger_id
   JOIN assistant_triggers t ON t.trigger_id=e.trigger_id AND t.source_id=e.source_id
   WHERE o.assistant_id=?`).all(assistantId)){
  const link=batches.get(String(r.event_id))??(r.kind!=='schedule'?{source:'external' as const}:undefined)
  if(!link||!allowedId(r.input_id))continue
  const origin={...link,inputId:r.input_id}
  sources.set(String(r.event_id),origin);inputs.set(r.input_id,origin)
  // The recorded alert text is the event title; visible() redacts private
  // material and falls back, so no raw body is ever echoed.
  if(link.source==='external')event('02'+r.event_id,r.received_at,'external','observed',visible(r.content,'收到外部观测'),
   '已记录来源事件，不代表已派发。',{...origin,...ms(r.occurred_at)?{occurredAt:r.occurred_at}:{}})
 }
 for(const r of tx.prepare(`SELECT d.delivery_id,d.event_id,d.task_id,d.created_at,d.delivered_at,d.subscription_revision
   FROM source_deliveries d JOIN source_events e ON e.event_id=d.event_id AND e.source_id=d.source_id
    AND e.input_id=d.input_id AND e.generation=d.generation
   JOIN assistant_task_owners o ON o.task_id=d.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const origin=sources.get(String(r.event_id))
  if(!origin||!tasks.has(String(r.task_id))||origin.taskId&&origin.taskId!==r.task_id)continue
  const link={...origin,...task(r.task_id)}
  deliveries.set(JSON.stringify([r.delivery_id,r.subscription_revision]),link)
  event('03'+r.delivery_id,r.created_at,'runtime','registered','来源投递已登记','等待任务接收。',link)
  event('04'+r.delivery_id,r.delivered_at,'runtime','received','任务已接收投递','已收到来源事件，不代表执行完成。',link)
 }
 // Index only permitted projection positions. Outbox rows and their ownership
 // are immutable and retained (migrations 020,022). Never cache message bodies.
 // Same-time ordering is row position within kind; neither a connection nor
 // a shared timestamp establishes authorization.
 function positions(low:number,from:number,to:number,filter:AssistantActivityFilter){
  // All entries in this outbox are owner messages/replies, not
  // observations. Source deliveries are projected from their own ledger.
  if(filter.source&&filter.source!=='user')return new Float64Array()
  if(filter.status&&!['registered','received','replied'].includes(filter.status))return new Float64Array()
  const kind=filter.module==='user'?'input':filter.module==='assistant'?'reply':null
  // No content in this metadata pass. Check both projection ownership
  // and its original input/command before it may affect totals or cursors.
  const join=`LEFT JOIN assistant_input_owners io ON io.input_id=p.input_id AND io.assistant_id=o.assistant_id
    LEFT JOIN assistant_inputs i ON i.input_id=io.input_id
    LEFT JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
    LEFT JOIN assistant_source_owners so ON so.source_id=t.source_id AND so.assistant_id=o.assistant_id
    LEFT JOIN assistant_sources s ON s.source_id=so.source_id
    LEFT JOIN action_owner_commands c ON c.command_id=p.owner_command_id AND c.assistant_id=o.assistant_id`
  const where=filter.taskId?'AND coalesce(i.task_id,c.task_id)=?':filter.unlinked?'AND coalesce(i.task_id,c.task_id) IS NULL':''
  const row=tx.prepare(`SELECT json_group_array(seq) AS ids FROM (
    SELECT p.rowid AS seq FROM assistant_projection_outbox p
    JOIN assistant_projection_owners o ON o.projection_id=p.projection_id
    JOIN assistant_session_members m ON m.session_id=p.session_id AND m.assistant_id=o.assistant_id
    ${join}
    WHERE p.rowid>? AND o.assistant_id=? AND p.created_at BETWEEN ? AND ?
      AND ((s.kind='owner_ui' AND s.actor='owner' AND (i.session_id=p.session_id OR EXISTS(SELECT 1 FROM assistant_session_members im WHERE im.session_id=i.session_id AND im.assistant_id=o.assistant_id)))
       OR c.task_id IS NOT NULL)
      AND (coalesce(i.task_id,c.task_id) IS NULL OR EXISTS
        (SELECT 1 FROM assistant_task_owners a JOIN tasks b ON b.id=a.task_id
          JOIN assistant_session_members sm ON sm.session_id=b.session_id AND sm.assistant_id=a.assistant_id WHERE a.assistant_id=o.assistant_id AND a.task_id=coalesce(i.task_id,c.task_id)))
      ${where}
      AND (? IS NULL OR p.kind=?)
    ORDER BY p.created_at,p.kind,p.rowid)`).get(low,assistantId,from,to,...filter.taskId?[filter.taskId]:[],kind,kind)!
  return Float64Array.from(JSON.parse(String(row.ids)) as number[])
 }
 const prefix=BigInt('0x'+digest(assistantId,'order').slice(0,15))
 // Only a necessary condition. Generated captions, task titles, masked
 // snippets and ellipses must also match, so disable pruning in these cases.
 // Raw candidates are never returned: final comparison is on visible text.
 function narrowSearch(keys:Float64Array,needle:string){
  if(needle.includes('…')||['内容已隐藏','用户消息','助手回复','回复已登记'].some(x=>x.includes(needle))||
   options.tasks.some(t=>t.title.toLowerCase().includes(needle)||t.id.toLowerCase().includes(needle)))return keys
  const selected:number[]=[]
  const read=tx.prepare(`SELECT p.rowid AS seq,p.content FROM assistant_projection_outbox p
   JOIN assistant_projection_owners o ON o.projection_id=p.projection_id
   WHERE p.rowid IN (SELECT value FROM json_each(?)) AND o.assistant_id=? ORDER BY p.created_at,p.kind,p.rowid`)
  for(let i=0;i<keys.length;i+=512){
   const rows=read.all(JSON.stringify(Array.from(keys.subarray(i,i+512))),assistantId)
   for(const r of rows){
    const text=String(r.content).normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim()
    // Match the same visible prefix before case folding (final sigma,
    // normalized whitespace and combining marks can change at the cutoff).
    if(Array.from(text).slice(0,160).join('').toLowerCase().includes(needle))selected.push(Number(r.seq))
   }
  }
  return Float64Array.from(selected)
 }
 function position(id:string){
  if(!/^(?:05|90)-[a-f0-9]{16}-[a-f0-9]{64}$/u.test(id))return
  const value=Number(BigInt('0x'+id.slice(3,19))-prefix)
  if(Number.isSafeInteger(value)&&value>0)return value
 }
 function messages(keys:Float64Array) {
  if(!keys.length)return []
  const rows:Event[]=[]
  for(const r of tx.prepare(`SELECT p.rowid AS seq,p.projection_id,p.input_id,p.kind,p.content,p.created_at,p.projected_at,
    d.message_id,d.projected_at AS displayed,coalesce(i.task_id,c.task_id) AS task_id,s.kind AS origin,s.actor
   FROM assistant_projection_outbox p
   JOIN assistant_projection_owners o ON o.projection_id=p.projection_id
   JOIN assistant_session_members m ON m.session_id=p.session_id AND m.assistant_id=o.assistant_id
   JOIN assistant_display_bindings b ON b.assistant_id=o.assistant_id
   LEFT JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.assistant_id=o.assistant_id AND d.display_session_id=b.display_session_id
   LEFT JOIN action_owner_commands c ON c.command_id=p.owner_command_id AND c.assistant_id=o.assistant_id
   LEFT JOIN assistant_input_owners io ON io.input_id=p.input_id AND io.assistant_id=o.assistant_id
   LEFT JOIN assistant_inputs i ON i.input_id=io.input_id
   LEFT JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
   LEFT JOIN assistant_source_owners so ON so.source_id=t.source_id AND so.assistant_id=o.assistant_id
   LEFT JOIN assistant_sources s ON s.source_id=so.source_id
   WHERE p.rowid IN (SELECT value FROM json_each(?)) AND o.assistant_id=? ORDER BY p.created_at,p.kind,p.rowid`)
   .all(JSON.stringify(Array.from(keys)),assistantId)){
   const link=r.input_id? r.origin==='owner_ui'&&r.actor==='owner'&&allowedId(r.input_id)?
     {source:'user' as const,inputId:r.input_id,...task(r.task_id)}:inputs.get(String(r.input_id)):
     tasks.has(String(r.task_id))?{source:'user' as const,...task(r.task_id)}:undefined
   if(!link||!ms(r.created_at)||r.task_id&&!tasks.has(String(r.task_id)))continue
   const user=r.kind==='input',sent=ms(r.displayed)||ms(r.projected_at)
   const order=(prefix+BigInt(Number(r.seq))).toString(16).padStart(16,'0')
    rows.push({id:(user?'05-':'90-')+order+'-'+digest(assistantId,r.projection_id),at:r.created_at,
     module:user?'user':'assistant',status:user?'registered':sent?'replied':'registered',
    title:user?'用户消息':sent?'助手回复':'回复已登记',summary:visible(r.content,'内容已隐藏'),
    ...link,...ms(r.displayed)&&allowedId(r.message_id)?{messageId:r.message_id}:{}})
  }
  return rows
 }

 // One routing batch may contain multiple unrelated requests. Do not pick
 // the first task, or report a model call from a queued batch alone.
 const router=new Map<string,Link[]>()
 for(const r of tx.prepare(`SELECT i.input_id,i.batch_id,e.epoch_id,b.created_at FROM assistant_route_batch_inputs i
   JOIN assistant_route_batches b ON b.batch_id=i.batch_id
   JOIN router_epoch_batches eb ON eb.batch_id=i.batch_id
   JOIN router_epochs e ON e.epoch_id=eb.epoch_id
   JOIN assistant_router_owners o ON o.router_id=e.epoch_id
   JOIN assistant_session_members m ON m.session_id=e.source_session_id AND m.assistant_id=o.assistant_id
   JOIN assistant_session_members mb ON mb.session_id=b.session_id AND mb.assistant_id=o.assistant_id
   WHERE o.assistant_id=?`).all(assistantId)){
  const k=JSON.stringify([r.epoch_id,r.batch_id])
  const links=router.get(k)??[]
  links.push(inputs.get(String(r.input_id))??{source:'unknown'});router.set(k,links)
 }
 function route(epoch:unknown,batch:unknown):Link|undefined{
  const group=router.get(JSON.stringify([epoch,batch])),first=group?.[0]
  if(!first||!group||group.some(x=>x.source==='unknown'))return
  if(group.length===1)return first
  return {source:group.every(x=>x.source===first.source)?first.source:'unknown',
   ...group.every(x=>x.taskId===first.taskId)?task(first.taskId):{}}
 }
 for(const r of tx.prepare(`SELECT eb.epoch_id,eb.batch_id,eb.created_at,b.committed_at
  FROM router_epoch_batches eb JOIN assistant_route_batches b ON b.batch_id=eb.batch_id
  JOIN assistant_router_owners o ON o.router_id=eb.epoch_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  if(!link)continue
  event('10'+r.batch_id,r.created_at,'router','registered','请求进入路由','已登记本批请求。',link)
  event('13'+r.batch_id,r.committed_at,'router','completed','路由决定已提交','仅表示路由处理完成。',link)
 }
 for(const r of tx.prepare(`SELECT p.proposal_id,p.epoch_id,p.batch_id,p.stored_at,p.error IS NOT NULL AS failed,p.stale_reason IS NOT NULL AS stale
  FROM router_proposals p JOIN assistant_router_owners o ON o.router_id=p.epoch_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  if(link)event('12'+r.proposal_id,r.stored_at,'router',r.failed?'failed':r.stale?'cancelled':'proposed',
   '路由提案',r.failed?'未产生有效提案。':r.stale?'本次提案已失效。':'已登记提案，不代表授权。',link)
 }
 for(const r of tx.prepare(`SELECT c.epoch_id,c.batch_id,c.wire_attempt_id,c.created_at,c.state FROM router_model_charges c
  JOIN assistant_router_owners o ON o.router_id=c.epoch_id
  JOIN router_epochs e ON e.epoch_id=c.epoch_id JOIN rsi_wire_attempts w ON w.attempt_id=c.wire_attempt_id
  JOIN rsi_context_selections s ON s.selection_id=w.selection_id AND s.session_id=e.execution_session_id AND s.task_id IS NULL
  WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  if(link)event('11'+r.wire_attempt_id,r.created_at,'router',r.state==='unknown'?'unknown':'registered','路由模型用量登记',
   r.state==='unknown'?'实际用量未确认。':r.state==='known'?'已有用量记录。':'仅登记了预算。',link)
 }
 const assignedRuns=new Map<string,string>(),operationRuns=new Map<string,string>()
 const runs=new Map<string,Link>(),workers=new Map<string,Link>()
 for(const r of tx.prepare(`SELECT r.run_id,r.task_id,r.cause_kind,r.cause_ref,r.cause_version,r.created_at
   FROM task_runs r JOIN assistant_task_owners o ON o.task_id=r.task_id WHERE o.assistant_id=?`).all(assistantId)){
  if(!tasks.has(String(r.task_id)))continue
  const cause=r.cause_kind==='source_input'?deliveries.get(JSON.stringify([r.cause_ref,r.cause_version])):
   ['pending_inputs','admission','revision','task_input'].includes(String(r.cause_kind))?inputs.get(String(r.cause_ref)):undefined
  const link:Link={...cause&&cause.taskId===r.task_id?cause:{source:'unknown'},...task(r.task_id)}
  runs.set(String(r.run_id),link)
  event('20'+r.run_id,r.created_at,'runtime','registered','任务运行已登记','已有运行记录，不代表执行完成。',link,String(r.run_id))
 }
 for(const r of tx.prepare(`SELECT DISTINCT i.run_id,i.input_id,r.task_id,r.created_at FROM run_inputs i
   JOIN task_runs r ON r.run_id=i.run_id JOIN assistant_task_owners o ON o.task_id=r.task_id
   JOIN source_deliveries d ON d.input_id=i.input_id AND d.task_id=r.task_id AND d.generation=r.generation
   WHERE o.assistant_id=? AND i.input_mode='context'`).all(assistantId)){
  const link=inputs.get(String(r.input_id)),run=runs.get(String(r.run_id))
  if(!run||!link||link.taskId&&link.taskId!==r.task_id||run.inputId===r.input_id)continue
  contexts.get(String(r.run_id))?.push(link)
  event('21'+digest(r.run_id,r.input_id),r.created_at,'runtime','received','运行包含来源事件','作为上下文，不代表由此事件触发。',{...link,...task(r.task_id)})
 }
 for(const r of tx.prepare(`SELECT a.assignment_id,a.run_id,a.claimed_at FROM run_assignments a
   JOIN task_runs r ON r.run_id=a.run_id AND r.task_id=a.task_id JOIN assistant_task_owners o ON o.task_id=a.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=runs.get(String(r.run_id))
  if(!link)continue
  workers.set(String(r.assignment_id),link);assignedRuns.set(String(r.assignment_id),String(r.run_id))
  event('22'+r.assignment_id,r.claimed_at,'worker','accepted','执行单元已认领','已取得本次运行。',link,String(r.run_id))
 }
 for(const r of tx.prepare(`SELECT c.assignment_id,c.wire_attempt_id,c.created_at,c.state FROM run_model_charges c
  JOIN run_assignments a ON a.assignment_id=c.assignment_id AND a.run_id=c.run_id AND a.fence=c.fence
  JOIN assistant_task_owners o ON o.task_id=a.task_id JOIN rsi_wire_attempts w ON w.attempt_id=c.wire_attempt_id
  JOIN rsi_context_selections s ON s.selection_id=w.selection_id AND s.session_id=a.execution_session_id AND s.task_id=a.task_id
  WHERE o.assistant_id=?`).all(assistantId)){
  const link=workers.get(String(r.assignment_id))
  if(link)event('23'+r.wire_attempt_id,r.created_at,'worker',r.state==='unknown'?'unknown':'registered','执行模型用量登记',
   r.state==='unknown'?'实际用量未确认。':r.state==='known'?'已有用量记录。':'仅登记了预算。',link,assignedRuns.get(String(r.assignment_id)))
 }
 for(const r of tx.prepare(`SELECT p.result_id,p.assignment_id,p.stored_at,p.kind,p.stale_reason IS NOT NULL AS stale
   FROM run_results p JOIN run_assignments a ON a.assignment_id=p.assignment_id
   JOIN assistant_task_owners o ON o.task_id=a.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=workers.get(String(r.assignment_id))
  if(!link)continue
  const status=r.stale||r.kind==='dropped'?'cancelled':r.kind==='waiting'||r.kind==='blocked'?'waiting':
   r.kind==='failed'?'failed':r.kind==='progress'?'running':'received'
  event('29'+r.result_id,r.stored_at,'worker',status,'执行单元回报',
   status==='cancelled'?'结果未采用。':status==='waiting'?'等待处理。':status==='failed'?'执行单元报告失败。':status==='running'?'收到进度。':'已收到执行结果，尚不代表验收通过。',link,assignedRuns.get(String(r.assignment_id)))
 }
 for(const r of tx.prepare(`SELECT p.proposal_id,p.assignment_id,p.task_id,p.created_at FROM action_proposals p
   JOIN assistant_task_owners o ON o.task_id=p.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=workers.get(String(r.assignment_id))
  if(link&&link.taskId===r.task_id)event('25'+r.proposal_id,r.created_at,'worker','proposed','执行单元提出操作','提案不是批准，尚无执行结论。',link,assignedRuns.get(String(r.assignment_id)))
 }
 for(const r of tx.prepare(`SELECT d.decision_id,d.decision,d.created_at,r.task_id FROM action_review_decisions d
   JOIN action_reviews r ON r.review_id=d.review_id JOIN assistant_task_owners o ON o.task_id=r.task_id
   JOIN assistant_session_members m ON m.session_id=d.owner_session_id AND m.assistant_id=o.assistant_id
   WHERE o.assistant_id=?`).all(assistantId)){
  if(tasks.has(String(r.task_id)))event('26'+r.decision_id,r.created_at,'runtime',r.decision==='approve'?'accepted':'cancelled',
   r.decision==='approve'?'操作已批准':'操作已拒绝','仅记录审核决定。',{source:'user',...task(r.task_id)})
 }
 for(const r of tx.prepare(`SELECT c.id,c.task_id,c.intent,c.created_at FROM control_records c
   JOIN assistant_task_owners o ON o.task_id=c.task_id WHERE o.assistant_id=?`).all(assistantId)){
  if(tasks.has(String(r.task_id)))event('27'+r.id,r.created_at,'runtime','registered',
   r.intent==='pause'?'登记暂停':r.intent==='stop'?'登记停止':'登记运行','控制意图不是远端回执。',{source:'unknown',...task(r.task_id)})
 }
 for(const r of tx.prepare(`SELECT q.question_id,q.run_id,q.answered_at FROM run_questions q JOIN task_runs t ON t.run_id=q.run_id AND t.task_id=q.task_id
   JOIN assistant_task_owners o ON o.task_id=q.task_id WHERE o.assistant_id=? AND q.answered_at IS NOT NULL`).all(assistantId)){
  const link=runs.get(String(r.run_id))
  if(link)event('28'+r.question_id,r.answered_at,'runtime','received','已收到问题答复','答复已登记，未展示答复正文。',{source:'user',...task(link.taskId)})
 }
 const operations=new Map<string,Link>()
 for(const r of tx.prepare(`SELECT op.operation_id,op.task_id,op.created_at,p.assignment_id FROM ops_operations op
    JOIN assistant_task_owners o ON o.task_id=op.task_id
    LEFT JOIN action_operation_links l ON l.operation_id=op.operation_id
    LEFT JOIN action_step_executions s ON s.step_execution_id=l.step_execution_id
    LEFT JOIN action_proposals p ON p.proposal_id=s.proposal_id AND p.task_id=op.task_id AND p.generation=op.generation
    WHERE o.assistant_id=?`).all(assistantId)){
  if(!tasks.has(String(r.task_id))||!allowedId(r.operation_id))continue
  const worker=workers.get(String(r.assignment_id))
  const link:Link={...worker&&worker.taskId===r.task_id?worker:{source:'unknown'},...task(r.task_id),operationId:r.operation_id}
  operations.set(r.operation_id,link)
  const run=assignedRuns.get(String(r.assignment_id))
  if(run&&worker&&worker.taskId===r.task_id)operationRuns.set(r.operation_id,run)
  event('30'+r.operation_id,r.created_at,'runtime','registered','操作已登记','尚不能据此确认远端执行。',link,operationRuns.get(r.operation_id))
 }
 for(const r of tx.prepare(`SELECT a.operation_id,a.attempt_id,a.wire_at,a.phase FROM action_transport_attempts a
   JOIN ops_operations op ON op.operation_id=a.operation_id JOIN assistant_task_owners o ON o.task_id=op.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=operations.get(String(r.operation_id))
  if(link)event('31'+r.attempt_id,r.wire_at,'tool','accepted',r.phase==='start'?'工具请求进入发送环节':r.phase==='cancel'?'取消请求进入发送环节':'查询进入发送环节','仅确认发送许可已使用，尚无返回结论。',link,operationRuns.get(String(r.operation_id)))
 }
 for(const r of tx.prepare(`SELECT e.receipt_id,e.operation_id,e.received_at,e.outcome,e.remote_job_id,e.remote_exit_verified,e.remote_execution_state,e.remote_exit_generation
   FROM ops_effect_receipts e JOIN ops_operations op ON op.operation_id=e.operation_id AND op.generation=e.generation
    AND op.provider_id=e.provider_id AND op.request_key=e.request_key AND (e.remote_job_id IS NULL OR e.remote_job_id=op.remote_job_id)
   JOIN assistant_task_owners o ON o.task_id=op.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=operations.get(String(r.operation_id))
  if(!link||!allowedId(r.receipt_id))continue
  const exit=typeof r.remote_job_id==='string'&&!!r.remote_job_id&&r.remote_exit_verified===1&&r.remote_execution_state==='EXITED'&&/^[a-f0-9]{32}$/u.test(String(r.remote_exit_generation))
  const status:ActivityStatus=r.outcome==='accepted'?'accepted':r.outcome==='running'?'running':r.outcome==='partial'?'partial':
   !exit?'unknown':r.outcome==='completed'?'verified':r.outcome==='cancelled'?'cancelled':r.outcome==='failed'?'failed':'unknown'
  event('40'+r.receipt_id,r.received_at,'runtime',status,'操作回执',
   status==='unknown'?'效果尚未确认。':status==='verified'?'已核实远端退出及完成回执，不代表业务验收。':
   status==='accepted'?'仅确认已受理。':status==='running'?'远端报告运行中。':status==='partial'?'仅收到部分结果。':
   status==='failed'?'远端报告失败并退出。':'远端已取消并退出。',{...link,receiptId:r.receipt_id},operationRuns.get(String(r.operation_id)))
 }
 // The two reviewed queries use the original trigger, not the input's UUID.
 // A shared trigger across sibling tasks cannot prove which task made the call.
 for(const r of tx.prepare(`SELECT i.session_id,i.input_id,i.trigger_id,t.created_at FROM task_runs t
   JOIN assistant_inputs i ON i.input_id=t.cause_ref AND i.task_id=t.task_id
   JOIN assistant_task_owners o ON o.task_id=t.task_id WHERE o.assistant_id=? AND t.cause_kind='admission'`).all(assistantId)){
  const link=inputs.get(String(r.input_id))
  if(!link||!link.taskId)continue
  const hash=createHash('sha256').update(JSON.stringify({inputId:r.trigger_id,sessionId:r.session_id})).digest('hex')
  const key=JSON.stringify([r.session_id,hash])
  admitted.set(key,admitted.has(key)?null:{link,start:Number(r.created_at)})
 }
 for(const r of tx.prepare(`SELECT c.call_id,c.session_id,c.native_call_id,c.created_at,c.status,c.outcome_unknown,c.truncated,c.tool_name,w.assignment_id
   FROM mcp_connection_calls c
   LEFT JOIN assistant_session_members m ON m.session_id=c.session_id
   LEFT JOIN mcp_retired_assistants retired ON retired.session_id=c.session_id
   LEFT JOIN run_assignments w ON w.execution_session_id=c.session_id
   LEFT JOIN assistant_task_owners t ON t.task_id=w.task_id
   WHERE (m.assistant_id=? AND w.assignment_id IS NULL AND c.created_at>=m.created_at
     AND (retired.changed_at IS NULL OR c.created_at<retired.changed_at))
     OR (m.assistant_id IS NULL AND t.assistant_id=? AND c.created_at>=w.claimed_at AND (w.ended_at IS NULL OR c.created_at<=w.ended_at))`).all(assistantId,assistantId)){
  const prefix=r.tool_name==='bench_info'?'assistant-bench-info:':r.tool_name==='clus_domains'?'assistant-domains:':''
  const exact=prefix&&typeof r.native_call_id==='string'&&r.native_call_id.startsWith(prefix)?admitted.get(JSON.stringify([r.session_id,r.native_call_id.slice(prefix.length)])):undefined
  const link=r.assignment_id?workers.get(String(r.assignment_id)):exact&&ms(r.created_at)&&r.created_at>=exact.start?exact.link:undefined
  if(!link)continue
  const status=r.outcome_unknown===1?'unknown':r.status==='ok'?r.truncated===1?'partial':'received':r.status==='error'||r.status==='blocked'?'failed':'unknown'
  const name=['bench_info','clus_domains','clus_discover','clus_info','check_nhc','gather_fw'].includes(String(r.tool_name))?' · '+r.tool_name:''
  event('32'+r.call_id,r.created_at,'mcp',status,'MCP 调用'+name,status==='received'?'调用记录已有返回，不代表业务完成。':status==='partial'?'已返回，预览有截断。':status==='failed'?'调用失败或未获允许。':'是否生效尚不明确。',link,assignedRuns.get(String(r.assignment_id)))
 }
 // In-place task reassignments or title changes can change the result of
 // an existing filter without a new projection. Never cache plaintext.
 const assignmentStamp=digest(options.tasks,Array.from(inputs,([id,v])=>[id,v.taskId]))
 return {events,options,related,positions,position,messages,narrowSearch,assignmentStamp}
}
