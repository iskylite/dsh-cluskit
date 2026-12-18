import {trustedProjectionSql} from './public-history.ts'
import {assertLogicalSourceIn,assertTaskAssistantIn,assistantObjectScopeSql,sameAssistantIn} from './assistant-identity.ts'
import {createHash,randomUUID} from 'node:crypto'
import type {OpsDatabase,Row,Sql} from './db.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export interface RouterContextScope {sessionId:string;epochId:string;batchId:string}
export type RouterReferenceKind='task'|'contract'|'report'|'question'|'trigger'|'thread'|'operation'|'object'|'projection'|'checkpoint'
export interface RouterReadRef {kind:RouterReferenceKind;id:string;taskId?:string;depth?:number;viaSnapshotId?:string}
export interface RouterContextReference extends RouterReadRef {depth:number;sha256:string;bytes:number;progress?:string;contractRevision?:number;controlRevision?:number;revision?:number}
type TaskFilter='all'|'waiting_user'|'acceptance_required'
export interface RouterSearchItem {taskId:string;title:string;status:string;contractRevision:number;controlRevision:number;ref:RouterContextReference}
export interface RouterSearchResult {snapshotId:string;items:RouterSearchItem[];matchedBy:'id'|'title'|'filter';continuation?:boolean;nextCursor?:string}
export interface RouterLink {relation:string;summary:string;ref:RouterContextReference}
export interface RouterReadResult {snapshotId:string;ref:RouterContextReference;text:string;totalBytes:number;sha256:string;offset:number;nextOffset:number;complete:boolean;links:RouterLink[];linksTruncated:boolean}
export interface RouterQuerySnapshot {snapshotId:string;kind:'search'|'read'|'overview';result:Record<string,unknown>;refs:RouterContextReference[];generation:number}
export interface RouterOverviewResult {snapshotId:string;coordinationSummary:string;summaryTruncated:boolean;summaryRef?:RouterContextReference;recent:{kind:string;text:string;truncated:boolean;ref:RouterContextReference}[]}
type Resolved={ref:RouterContextReference;text:string;title:string;links:RouterReadRef[];linksTruncated:boolean}
// A split intent and its parent share one durable admission. Pending includes
// deferred and indeterminate inputs; never surface their siblings' raw turn.
// Native Router history contains the original model text even when the host
// rejects an ungrounded answer. File turns stay within their own receipt scope.
const resolvedTurn=`(coalesce(json_array_length(t.payload_json,'$.materialIds'),0)=0 AND EXISTS (SELECT 1 FROM assistant_inputs root
 WHERE root.trigger_id=t.trigger_id AND root.parent_input_id IS NULL AND root.state<>'pending_route'
 AND NOT EXISTS (SELECT 1 FROM assistant_inputs child WHERE child.parent_input_id=root.input_id AND child.state='pending_route')))`
const kinds=new Set<RouterReferenceKind>(['task','contract','report','question','trigger','thread','operation','object','projection','checkpoint'])
const byteLimit=8192,callLimit=8,batchByteLimit=65536,maxDepth=4
const hash=(text:string)=>createHash('sha256').update(text).digest('hex')
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value))
function fail(code:string):never {throw Error(code)}
const key=(value:unknown)=>{if(typeof value!=='string'||!value.length||value.length>250||/[\x00-\x1f\x7f]/u.test(value))fail('invalid_router_context_request');return value as string}
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value))
const cut=(text:string,limit:number)=>Array.from(text).slice(0,limit).join('')
function canonical(value:unknown):unknown {
 if(Array.isArray(value))return value.map(canonical)
 if(plain(value))return Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,canonical(value[key])]))
 return value
}
function positive(value:number,min:number,max:number){if(!Number.isSafeInteger(value)||value<min||value>max)fail('invalid_router_context_request');return value}
function currentTask(d:Sql,sessionId:string,id:string){return d.prepare('SELECT * FROM tasks WHERE id=? AND '+assistantObjectScopeSql('task','id')).get(id,sessionId)??fail('router_context_not_available')}
function authority(d:Sql,scope:RouterContextScope,mode:'produce'|'validate'|'refresh'='produce'){
 key(scope.sessionId);key(scope.epochId);key(scope.batchId)
 assertLogicalSourceIn(d,scope.sessionId)
 const runtime=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
 const epoch=d.prepare('SELECT * FROM router_epochs WHERE epoch_id=?').get(scope.epochId)
 const link=d.prepare('SELECT * FROM router_epoch_batches WHERE epoch_id=? AND batch_id=?').get(scope.epochId,scope.batchId)
 const batch=d.prepare('SELECT * FROM assistant_route_batches WHERE batch_id=?').get(scope.batchId)
 if(!epoch||!sameAssistantIn(d,String(epoch.source_session_id),scope.sessionId)||!link||!batch||!sameAssistantIn(d,String(batch.session_id),scope.sessionId))fail('router_context_scope_denied')
  const active=epoch.state==='active'&&batch.state==='prepared'&&['pending','delivered','included'].includes(String(link.state))
  // A new owner may apply an already stored model result using its original
  // snapshots. This grants no new query or model authority to the old epoch.
  const stored=mode==='validate'&&['active','closed','interrupted'].includes(String(epoch.state))&&batch.state==='result_stored'&&link.state==='result_stored'
  // A stale read-only snapshot may be re-pulled once while the same active
  // epoch's stored proposal is being committed. This never widens scope.
  const refresh=mode==='refresh'&&epoch.state==='active'&&batch.state==='result_stored'&&link.state==='result_stored'
  if(!active&&!stored&&!refresh)fail('router_context_scope_denied')
 if(runtime.recovery_quarantine!==0||runtime.recovery_generation!==epoch.generation||runtime.recovery_generation!==batch.generation)fail('router_context_generation_changed')
 return Number(runtime.recovery_generation)
}
function taskPins(task:Row){return {taskId:String(task.id),contractRevision:Number(task.current_contract_revision),controlRevision:Number(task.control_revision)}}
function rootObjects(d:Sql,taskId:string){
 return d.prepare(`SELECT target_ref AS id FROM benchmark_runs WHERE task_id=? UNION SELECT pod_ref FROM pod_deliveries WHERE task_id=?
 UNION SELECT target_ref FROM incidents WHERE task_id=? UNION SELECT m.object_ref FROM ops_hold_members m JOIN ops_operations o ON o.operation_id=m.operation_id WHERE o.task_id=? LIMIT 16`).all(taskId,taskId,taskId,taskId).map(row=>String(row.id))
}
function ownsObject(d:Sql,taskId:string,id:string){return rootObjects(d,taskId).includes(id)}
// The task status can change without a contract or control revision. Pin the
// displayed progress separately so pre-existing task hashes remain readable.
function taskProgress(d:Sql,task:Row){
 if(task.status==='completed')return '已完成'
 if(task.status==='cancelled')return '已停止'
 if(task.control_intent==='pause')return '已暂停'
 if(task.status_reason==='queued')return '待处理'
 if(task.status_reason==='acceptance_required')return '待验收'
 if(task.status_reason==='approval_required')return '待审批'
 if(task.status_reason==='input_required'){
  const pending=d.prepare(`SELECT q.prompt FROM run_questions q JOIN run_wait_members w ON w.wait_id=q.wait_id JOIN run_wait_groups g ON g.group_id=w.group_id
   WHERE q.task_id=? AND q.state='pending' AND w.state='open' AND g.closed_at IS NULL AND q.contract_revision=? AND q.control_revision=?
   AND q.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1) ORDER BY q.rowid LIMIT 2`).all(task.id!,task.current_contract_revision!,task.control_revision!)
  if(pending.length){
   const prompt=String(pending[0]!.prompt),short=cut(prompt,120)
   return '等待答复，'+short+(short===prompt?'':'…')+(pending.length>1?'（还有其他问题）':'')
  }
  return task.status==='interrupted'?'已中断，等待补充信息':'等待条件满足'
 }
 return String(d.prepare('SELECT description FROM task_reason_specs WHERE code=?').get(task.status_reason!)?.description??'状态待核实')
}
function resolve(d:Sql,scope:RouterContextScope,ref:RouterReadRef,depth:number):Resolved {
 if(!kinds.has(ref.kind))fail('invalid_router_context_reference')
 key(ref.id);positive(depth,0,maxDepth)
 let body:unknown,originalText:string|undefined,title=ref.id,revision:number|undefined,task:Row|undefined,links:RouterReadRef[]=[],linksTruncated=false
 if(ref.taskId)task=currentTask(d,scope.sessionId,key(ref.taskId))
 if(ref.kind==='task'){
  task=currentTask(d,scope.sessionId,ref.id);title=String(task.title)
  body={taskId:task.id,title:task.title,status:task.status,controlIntent:task.control_intent,revision:task.revision,
   contractRevision:task.current_contract_revision,controlRevision:task.control_revision,requirements:task.requirements,acceptanceCriteria:task.acceptance_criteria}
  revision=Number(task.revision)
  const taskId=String(task.id)
  links=[{kind:'contract',id:taskId+'@'+task.current_contract_revision,taskId}]
  const add=(rows:Row[],kind:RouterReferenceKind,column:string)=>{if(rows.length>2)linksTruncated=true;for(const row of rows.slice(0,2))links.push({kind,id:String(row[column]),taskId})}
  add(d.prepare('SELECT result_id FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? ORDER BY z.stored_at DESC,z.result_id LIMIT 3').all(taskId),'report','result_id')
  add(d.prepare('SELECT question_id FROM run_questions WHERE task_id=? ORDER BY rowid DESC LIMIT 3').all(taskId),'question','question_id')
  add(d.prepare('SELECT DISTINCT t.trigger_id FROM assistant_triggers t JOIN assistant_inputs i ON i.trigger_id=t.trigger_id LEFT JOIN assistant_input_ownership o ON o.input_id=i.input_id WHERE '+assistantObjectScopeSql('input','i.input_id')+' AND (i.task_id=? OR o.task_id=?) ORDER BY t.sequence DESC LIMIT 3').all(scope.sessionId,taskId,taskId),'trigger','trigger_id')
  const thread=d.prepare('SELECT thread_id FROM assistant_threads WHERE task_id=? AND '+assistantObjectScopeSql('source','source_id')+' ORDER BY thread_id LIMIT 1').get(taskId,scope.sessionId)
  if(thread)links.push({kind:'thread',id:String(thread.thread_id),taskId})
  add(d.prepare('SELECT operation_id FROM ops_operations WHERE task_id=? ORDER BY updated_at DESC,operation_id LIMIT 3').all(taskId),'operation','operation_id')
  for(const id of rootObjects(d,taskId).slice(0,2))links.push({kind:'object',id,taskId})
 }else if(ref.kind==='contract'){
  if(!task||ref.id!==String(task.id)+'@'+task.current_contract_revision)fail('router_context_not_available')
  const row=d.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision=?').get(task.id!,task.current_contract_revision!)??fail('router_context_not_available')
  if(hash(String(row.contract_json))!==row.content_digest)fail('router_reference_drift')
  originalText=String(row.contract_json);title='TaskContract '+task.id;revision=Number(row.revision)
 }else if(ref.kind==='report'){
  const row=d.prepare('SELECT z.*,a.task_id FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id JOIN tasks t ON t.id=a.task_id WHERE z.result_id=? AND '+assistantObjectScopeSql('task','t.id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(task&&row.task_id!==task.id)fail('router_context_scope_denied')
  task=currentTask(d,scope.sessionId,String(row.task_id));const report=JSON.parse(String(row.body_json)) as Record<string,unknown>
  if(hash(String(row.body_json))!==row.body_hash)fail('router_reference_drift')
  originalText=String(row.body_json);title=String(report.kind)+' report'
 }else if(ref.kind==='question'){
  const row=d.prepare('SELECT q.* FROM run_questions q JOIN tasks t ON t.id=q.task_id WHERE q.question_id=? AND '+assistantObjectScopeSql('task','t.id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(task&&row.task_id!==task.id)fail('router_context_scope_denied')
  task=currentTask(d,scope.sessionId,String(row.task_id));revision=Number(row.version)
  body={questionId:row.question_id,taskId:row.task_id,version:row.version,state:row.state,prompt:row.prompt,options:JSON.parse(String(row.options_json)),answer:row.answer};title=String(row.prompt)
 }else if(ref.kind==='trigger'){
  const row=d.prepare('SELECT t.* FROM assistant_triggers t JOIN assistant_sources s ON s.source_id=t.source_id WHERE t.trigger_id=? AND '+assistantObjectScopeSql('source','s.source_id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(task&&!d.prepare('SELECT 1 FROM assistant_inputs i LEFT JOIN assistant_input_ownership o ON o.input_id=i.input_id WHERE i.trigger_id=? AND (i.task_id=? OR o.task_id=?) LIMIT 1').get(ref.id,task.id!,task.id!))fail('router_context_scope_denied')
  if(hash(String(row.payload_json))!==row.payload_digest)fail('router_reference_drift')
  originalText=String(row.payload_json);revision=Number(row.sequence);title='Trigger '+row.event_id
  links=[{kind:'thread',id:String(row.thread_id),...task?{taskId:String(task.id)}:{}}]
 }else if(ref.kind==='thread'){
  const row=d.prepare('SELECT t.* FROM assistant_threads t JOIN assistant_sources s ON s.source_id=t.source_id WHERE t.thread_id=? AND '+assistantObjectScopeSql('source','s.source_id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(task&&row.task_id!==task.id&&ref.id!=='timeline:'+scope.sessionId)fail('router_context_scope_denied')
  const events=d.prepare('SELECT trigger_id,event_id,sequence,received_at FROM assistant_triggers WHERE thread_id=? ORDER BY sequence DESC LIMIT 16').all(ref.id)
  body={threadId:row.thread_id,sequence:row.sequence,taskId:row.task_id,events};revision=Number(row.sequence);title='Thread '+row.thread_id
  links=events.slice(0,8).map(event=>({kind:'trigger',id:String(event.trigger_id)}));linksTruncated=events.length>8
  if(row.task_id){const t=currentTask(d,scope.sessionId,String(row.task_id));links.unshift({kind:'task',id:String(t.id)})}
 }else if(ref.kind==='operation'){
  const row=d.prepare('SELECT o.* FROM ops_operations o JOIN tasks t ON t.id=o.task_id WHERE o.operation_id=? AND '+assistantObjectScopeSql('task','t.id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(task&&row.task_id!==task.id)fail('router_context_scope_denied')
  task=currentTask(d,scope.sessionId,String(row.task_id))
  body={operationId:row.operation_id,taskId:row.task_id,kind:row.kind,providerId:row.provider_id,requestKey:row.request_key,remoteJobId:row.remote_job_id,
   generation:row.generation,effectState:row.effect_state,updatedAt:row.updated_at};title=String(row.kind)+' '+row.effect_state
  links=rootObjects(d,String(task.id)).slice(0,4).map(id=>({kind:'object',id,taskId:String(task!.id)}))
 }else if(ref.kind==='object'){
  if(!task||!ownsObject(d,String(task.id),ref.id))fail('router_context_scope_denied')
  const row=d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref.id)??fail('router_context_not_available')
  body={objectRef:row.object_ref,kind:row.kind,displayName:row.display_name,lifecycleState:row.lifecycle_state,healthState:row.health_state,healthSampledAt:row.health_sampled_at,revision:row.revision};revision=Number(row.revision);title=String(row.display_name)
  links=d.prepare('SELECT DISTINCT o.operation_id FROM ops_operations o JOIN ops_hold_members m ON m.operation_id=o.operation_id WHERE o.task_id=? AND m.object_ref=? ORDER BY o.operation_id LIMIT 4').all(task.id!,ref.id).map(row=>({kind:'operation',id:String(row.operation_id),taskId:String(task!.id)}))
 }else if(ref.kind==='projection'){
  const row=d.prepare(`SELECT p.* FROM assistant_projection_outbox p WHERE p.projection_id=? AND ${trustedProjectionSql} AND `+assistantObjectScopeSql('projection','projection_id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  body={projectionId:row.projection_id,inputId:row.input_id,kind:row.kind,content:row.content,createdAt:row.created_at};title=String(row.kind)
  const trigger=d.prepare('SELECT trigger_id FROM assistant_inputs WHERE input_id=? AND '+assistantObjectScopeSql('input','input_id')).get(row.input_id!,scope.sessionId)
  if(trigger)links.push({kind:'trigger',id:String(trigger.trigger_id)})
 }else{
  const row=d.prepare('SELECT c.* FROM router_checkpoints c JOIN router_epochs e ON e.epoch_id=c.epoch_id WHERE c.checkpoint_id=? AND '+assistantObjectScopeSql('router','e.epoch_id')).get(ref.id,scope.sessionId)??fail('router_context_not_available')
  if(hash(String(row.body_json))!==row.body_hash)fail('router_reference_drift')
  originalText=String(row.body_json);title='RouterCheckpoint'
 }
 const text=originalText??JSON.stringify(body),pin:RouterContextReference={kind:ref.kind,id:ref.id,depth,sha256:hash(text),bytes:Buffer.byteLength(text),...task?taskPins(task):{},...task&&ref.kind==='task'?{progress:taskProgress(d,task)}:{},...revision===undefined?{}:{revision}}
 return {ref:pin,text,title:cut(title,120),links,linksTruncated}
}
function published(ref:RouterContextReference,snapshotId:string):RouterContextReference{return {...ref,viaSnapshotId:snapshotId}}
function utf8End(buffer:Buffer,end:number){while(end>0&&end<buffer.length&&(buffer[end]!&0xc0)===0x80)end--;return end}
/** The same bounded page is used for capture and final validation. Unrelated
 * source writes do not invalidate a query; changed membership or a changed
 * continuation boundary does, including a previously empty result. */
function searchPage(d:Sql,scope:RouterContextScope,query:string,after:number,limit:number,filter?:TaskFilter){
 const condition=filter==='acceptance_required'?" AND status='waiting_user' AND status_reason='acceptance_required'":
  filter==='waiting_user'?" AND status='waiting_user'":''
 const scoped='SELECT rowid AS cursor_rowid,* FROM tasks WHERE '+assistantObjectScopeSql('task','id')
 const exact=query&&after===0?d.prepare(scoped+' AND id=?').get(scope.sessionId,query):undefined
 if(exact){
  const matched=filter==='acceptance_required'?exact.status==='waiting_user'&&exact.status_reason==='acceptance_required':filter!=='waiting_user'||exact.status==='waiting_user'
  return {rows:matched?[exact]:[],matchedBy:'id' as const}
 }
 const escaped=query.replace(/[\\%_]/gu,character=>'\\'+character)
 const rows=d.prepare(scoped+condition+" AND rowid>? AND title LIKE ? ESCAPE '\\' ORDER BY rowid LIMIT ?").all(scope.sessionId,after,'%'+escaped+'%',limit+1)
 return {rows,matchedBy:query?'title' as const:'filter' as const}
}
function taskLine(title:string,status:string,ref:RouterContextReference){
 const fallback:Record<string,string>={active:'进行中',waiting_user:'等待处理',interrupted:'已中断',completed:'已完成',cancelled:'已停止'}
 return '「'+title+'」'+(ref.progress??fallback[status]??'状态待核实')
}
export function querySnapshotReply(snapshot:RouterQuerySnapshot){
 const result=snapshot.result
 if(snapshot.kind==='search'){
  const items=result.items as RouterSearchItem[]
  if(!items.length)return '没有找到匹配的任务。'
  const lines=items.map((item,i)=>(items.length>1?(i+1)+'. ':'')+taskLine(item.title,item.status,item.ref))
  if(result.continuation||result.nextCursor)lines.push('本页显示 '+items.length+' 项'+(result.nextCursor?'，还有更多匹配任务。':'。'))
  return lines.join('\n')
 }
 // Never interpolate raw slices, internal links, identifiers or checkpoint data.
 if(snapshot.kind==='read'&&plain(result.ref)){
  if(result.offset!==0||!result.complete||typeof result.text!=='string')return '只读取了部分内容，请在任务详情中查看完整记录。'
  const body:unknown=JSON.parse(result.text)
  if(plain(body))switch(result.ref.kind){
   case 'task':return taskLine(String(body.title),String(body.status),snapshot.refs[0]!)
   case 'report':if(typeof body.summary==='string')return '历史报告摘要：'+body.summary
    break
   case 'question':return (body.state==='answered'?'已答复':body.state==='pending'?'等待答复':'已失效')+'的问题：'+body.prompt
   case 'contract':if(typeof body.requirements==='string')return '任务要求：'+body.requirements
    break
   case 'operation':{
    const states:Record<string,string>={prepared:'已准备',dispatched:'已提交',completed:'已完成',failed:'失败',unknown:'结果待核对'}
    return '操作状态：'+(states[String(body.effectState)]??'待核实')
   }
   case 'object':{
    const health:Record<string,string>={healthy:'正常',degraded:'性能下降',unhealthy:'异常'}
    return '「'+body.displayName+'」最近记录的健康状态：'+(health[String(body.healthState)]??'未知')
   }
  }
 }
 return '这条记录没有可直接展示的任务状态，请按任务名称查询。'
}

/** No filesystem or transport access. Every result is a source-scoped,
 * immutable snapshot with bounded references to actual SQLite originals. */
export class RouterContext {
 private readonly store:Store
 private readonly now:()=>number
 constructor(store:Store,now=Date.now){this.store=store;this.now=now}
 validateIn(d:Sql,scope:RouterContextScope,snapshotId:string):RouterQuerySnapshot {
  const generation=authority(d,scope,'validate'),row=d.prepare('SELECT * FROM router_query_snapshots WHERE snapshot_id=?').get(key(snapshotId))
  if(!row||!sameAssistantIn(d,String(row.session_id),scope.sessionId)||row.epoch_id!==scope.epochId||row.batch_id!==scope.batchId)fail('router_context_scope_denied')
  if(row.generation!==generation)fail('router_context_generation_changed')
  const json=String(row.result_json)
  if(hash(json)!==row.result_sha256||Buffer.byteLength(json)!==row.result_bytes||Number(row.result_bytes)>byteLimit)fail('router_reference_drift')
  const refs=JSON.parse(String(row.refs_json)) as RouterContextReference[]
  for(const ref of refs){
   let actual:Resolved
   try{actual=resolve(d,scope,ref,ref.depth)}catch{fail('router_reference_drift')}
   if(actual.ref.sha256!==ref.sha256||actual.ref.bytes!==ref.bytes||actual.ref.contractRevision!==ref.contractRevision||actual.ref.controlRevision!==ref.controlRevision||actual.ref.revision!==ref.revision||ref.progress!==undefined&&actual.ref.progress!==ref.progress)fail('router_reference_drift')
  }
  const result=JSON.parse(json) as Record<string,unknown>
  if(row.kind==='search')this.validateSearchIn(d,scope,row,result)
  return {snapshotId:String(row.snapshot_id),kind:row.kind as RouterQuerySnapshot['kind'],result,refs,generation}
 }
 private searchAfterIn(d:Sql,scope:RouterContextScope,query:string,cursor:string|undefined|null,filter?:TaskFilter){
  if(!cursor)return 0
  const prior=this.validateIn(d,scope,key(cursor)),saved=d.prepare('SELECT query_json FROM router_query_snapshots WHERE snapshot_id=?').get(cursor)!
  const original=JSON.parse(String(saved.query_json)) as {query:string;filter?:TaskFilter}
  if(prior.kind!=='search'||original.query!==query||original.filter!==filter||typeof prior.result.nextRowid!=='number')fail('invalid_router_context_cursor')
  return prior.result.nextRowid
 }
 private validateSearchIn(d:Sql,scope:RouterContextScope,row:Row,result:Record<string,unknown>){
  const q=JSON.parse(String(row.query_json)) as {query:string;cursor:string|null;limit:number;filter?:TaskFilter}
  const after=this.searchAfterIn(d,scope,q.query,q.cursor,q.filter),page=searchPage(d,scope,q.query,after,q.limit,q.filter)
  if(!Array.isArray(result.items)||result.items.some(item=>!plain(item)||typeof item.taskId!=='string'))fail('router_reference_drift')
  const ids=result.items.map(item=>String((item as {taskId:string}).taskId))
  if(ids.length>q.limit||page.rows.length<ids.length||page.rows.length>0&&ids.length===0||
   ids.some((id,index)=>page.rows[index]?.id!==id)||result.matchedBy!==page.matchedBy)fail('router_reference_drift')
  const more=page.rows.length>ids.length
  if((result.nextCursor!==undefined)!==more||more&&(result.nextCursor!==row.snapshot_id||result.nextRowid!==Number(page.rows[ids.length-1]!.cursor_rowid)))fail('router_reference_drift')
 }
 validate(scope:RouterContextScope,id:string){return this.store.readTx(d=>this.validateIn(d,scope,id))}
 private query<T extends object>(scope:RouterContextScope,requestKey:string,kind:RouterQuerySnapshot['kind'],query:unknown,make:(d:Sql,id:string)=>{result:T;refs:RouterContextReference[]},mode:'produce'|'refresh'='produce'):T {
  return this.store.writeTx(d=>({value:this.queryWith(d,scope,requestKey,kind,query,make,mode)})).value
 }
 private queryWith<T extends object>(d:Sql,scope:RouterContextScope,requestKey:string,kind:RouterQuerySnapshot['kind'],query:unknown,make:(d:Sql,id:string)=>{result:T;refs:RouterContextReference[]},mode:'produce'|'refresh'='produce'):T {
  key(requestKey);const queryJson=JSON.stringify(canonical(query))
  const generation=authority(d,scope,mode),old=d.prepare('SELECT * FROM router_query_snapshots WHERE batch_id=? AND request_key=?').get(scope.batchId,requestKey)
  if(old){if(old.kind!==kind||old.query_json!==queryJson)fail('request_key_conflict');return this.validateIn(d,scope,String(old.snapshot_id)).result as T}
  const budget=d.prepare('SELECT count(*) n,coalesce(sum(result_bytes),0) bytes FROM router_query_snapshots WHERE batch_id=?').get(scope.batchId)!
  if(mode==='produce'&&Number(budget.n)>=callLimit)fail('router_context_budget_exhausted')
  const id=randomUUID(),made=make(d,id),resultJson=JSON.stringify(made.result),size=Buffer.byteLength(resultJson)
  if(size>byteLimit||mode==='produce'&&Number(budget.bytes)+size>batchByteLimit)fail('router_context_budget_exhausted')
  d.prepare('INSERT INTO router_query_snapshots VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,scope.sessionId,scope.epochId,scope.batchId,generation,requestKey,kind,queryJson,resultJson,JSON.stringify(made.refs),hash(resultJson),size,this.now())
  return made.result
 }
 search(scope:RouterContextScope,q:{requestKey:string;query?:string;filter?:TaskFilter;cursor?:string;limit?:number}):RouterSearchResult {
  return this.searchIn(scope,q,'produce')
 }
 private searchIn(scope:RouterContextScope,q:{requestKey:string;query?:string;filter?:TaskFilter;cursor?:string;limit?:number},mode:'produce'|'refresh',inTx?:Sql):RouterSearchResult {
  if(q.filter!==undefined&&!['all','waiting_user','acceptance_required'].includes(q.filter))fail('invalid_router_context_request')
  if(q.query===undefined?!q.filter:typeof q.query!=='string'||!q.query.trim()||Buffer.byteLength(q.query)>512)fail('invalid_router_context_request')
  const limit=positive(q.limit??16,1,16),query=q.query?.trim()??''
  const make=(d:Sql,id:string)=>{
   const after=this.searchAfterIn(d,scope,query,q.cursor,q.filter),{rows,matchedBy}=searchPage(d,scope,query,after,limit,q.filter)
   const items:RouterSearchItem[]=[],refs:RouterContextReference[]=[]
   let nextRowid=after
   for(const row of rows.slice(0,limit)){
    const resolved=resolve(d,scope,{kind:'task',id:String(row.id)},0),item={taskId:String(row.id),title:cut(String(row.title),200),status:String(row.status),contractRevision:Number(row.current_contract_revision),controlRevision:Number(row.control_revision),ref:published(resolved.ref,id)}
    const candidate={snapshotId:id,...after?{continuation:true}:{},items:[...items,item],matchedBy,nextCursor:id,nextRowid:Number(row.cursor_rowid)}
    if(bytes(candidate)>byteLimit)break
    items.push(item);refs.push(resolved.ref);nextRowid=Number(row.cursor_rowid)
   }
   const more=rows.length>items.length
   if(rows.length&&!items.length)fail('router_context_budget_exhausted')
   const result={snapshotId:id,...after?{continuation:true}:{},items,matchedBy,...more?{nextCursor:id,nextRowid}:{}}
   return {result,refs}
  }
  return inTx?this.queryWith(inTx,scope,q.requestKey,'search',{query,filter:q.filter,cursor:q.cursor??null,limit},make,mode):this.query(scope,q.requestKey,'search',{query,filter:q.filter,cursor:q.cursor??null,limit},make,mode)
 }
 read(scope:RouterContextScope,q:{requestKey:string;ref:RouterReadRef;offset?:number;limit?:number}):RouterReadResult {
  return this.readIn(scope,q,'produce')
 }
 private readIn(scope:RouterContextScope,q:{requestKey:string;ref:RouterReadRef;offset?:number;limit?:number},mode:'produce'|'refresh',inTx?:Sql):RouterReadResult {
  if(!plain(q.ref)||!kinds.has(q.ref.kind)||typeof q.ref.id!=='string')fail('invalid_router_context_reference')
  const offset=positive(q.offset??0,0,Number.MAX_SAFE_INTEGER),limit=positive(q.limit??4096,1,byteLimit)
  const make=(d:Sql,id:string)=>{
   let depth=0,canonical:RouterReadRef=q.ref
   if(q.ref.viaSnapshotId){
    const parent=this.validateIn(d,scope,q.ref.viaSnapshotId),found=parent.refs.find(ref=>ref.kind===q.ref.kind&&ref.id===q.ref.id&&(q.ref.taskId===undefined||ref.taskId===q.ref.taskId))
    if(!found)fail('router_context_scope_denied');canonical=found;depth=found.depth
    if(q.ref.depth!==undefined&&q.ref.depth!==depth)fail('router_context_depth_changed')
   }else if(q.ref.kind!=='task'||q.ref.depth!==undefined&&q.ref.depth!==0)fail('router_context_scope_denied')
   const resolved=resolve(d,scope,canonical,depth),buffer=Buffer.from(resolved.text),refs=[resolved.ref],links:RouterLink[]=[]
   if(offset>buffer.length||offset<buffer.length&&(buffer[offset]!&0xc0)===0x80)fail('invalid_router_context_offset')
   if(depth<maxDepth)for(const link of resolved.links.slice(0,16)){
    const next=resolve(d,scope,link,depth+1);refs.push(next.ref);links.push({relation:link.kind,summary:next.title,ref:published(next.ref,id)})
   }
   let end=utf8End(buffer,Math.min(buffer.length,offset+limit)),linksTruncated=resolved.linksTruncated||depth===maxDepth&&resolved.links.length>0
   const result=():RouterReadResult=>({snapshotId:id,ref:published(resolved.ref,id),text:buffer.subarray(offset,end).toString('utf8'),totalBytes:buffer.length,sha256:resolved.ref.sha256,offset,nextOffset:end,complete:end===buffer.length,links,linksTruncated})
   while(bytes({...result(),text:''})>byteLimit&&links.length){links.pop();refs.pop();linksTruncated=true}
   while(bytes(result())>byteLimit&&end>offset)end=utf8End(buffer,offset+Math.floor((end-offset)/2))
   if(bytes(result())>byteLimit||end===offset&&offset<buffer.length)fail('router_context_budget_exhausted')
   return {result:result(),refs}
  }
  return inTx?this.queryWith(inTx,scope,q.requestKey,'read',{ref:q.ref,offset,limit},make,mode):this.query(scope,q.requestKey,'read',{ref:q.ref,offset,limit},make,mode)
 }
  /** Re-read the exact bounded query of one stored read-only snapshot against
   * current local facts. Called at most once per commit by AssistantInbox.
   * Cursor/parent references are refreshed recursively within the same batch. */
  refreshIn(d:Sql,scope:RouterContextScope,snapshotId:string,depth=0):RouterQuerySnapshot {
   key(snapshotId)
   if(depth>4)fail('router_context_refresh_depth')
   const row=d.prepare('SELECT * FROM router_query_snapshots WHERE snapshot_id=?').get(snapshotId)
   if(!row||!sameAssistantIn(d,String(row.session_id),scope.sessionId)||row.epoch_id!==scope.epochId||row.batch_id!==scope.batchId)fail('router_context_scope_denied')
   const kind=String(row.kind) as RouterQuerySnapshot['kind']
   if(kind!=='search'&&kind!=='read')fail('router_context_refresh_unsupported')
   const original=JSON.parse(String(row.query_json)) as Record<string,unknown>
   let query:Record<string,unknown>=original
   const refreshRef=(id:string)=>{try{this.validateIn(d,scope,id);return id}catch(error){if(!(error instanceof Error)||error.message!=='router_reference_drift')throw error;return this.refreshIn(d,scope,id,depth+1).snapshotId}}
   if(kind==='search'&&typeof original.cursor==='string'&&original.cursor)query={...original,cursor:refreshRef(original.cursor)}
   if(kind==='read'&&plain(original.ref)&&typeof original.ref.viaSnapshotId==='string')query={...original,ref:{...original.ref,viaSnapshotId:refreshRef(original.ref.viaSnapshotId)}}
   const attempt=Number(d.prepare('SELECT count(*) n FROM router_query_snapshots WHERE batch_id=? AND request_key LIKE ?').get(scope.batchId,'refresh:'+snapshotId+':%')!.n)+1
   const requestKey='refresh:'+snapshotId+':'+attempt
   if(kind==='search'){
    const q=query as {query:string;filter?:TaskFilter;cursor?:string|null;limit:number}
    const result=this.searchIn(scope,{requestKey,query:q.query,...q.filter!==undefined?{filter:q.filter}:{},...q.cursor?{cursor:q.cursor}:{},limit:q.limit},'refresh',d)
    return this.validateIn(d,scope,result.snapshotId)
   }
   const q=query as {ref:RouterReadRef;offset:number;limit:number}
   const result=this.readIn(scope,{requestKey,ref:q.ref,offset:q.offset,limit:q.limit},'refresh',d)
   return this.validateIn(d,scope,result.snapshotId)
  }
  refresh(scope:RouterContextScope,snapshotId:string){return this.store.writeTx(d=>this.refreshIn(d,scope,snapshotId))}
 // Filtering the overview alone cannot retract content from an existing
 // native Agent. Rotate before a retry goes backwards, an unresolved turn
 // would reappear in history, or a legacy overview contains such a turn.
 needsHistoryBoundary(epochId:string,inputId:string){
  return this.store.readTx(d=>Boolean(
   // Old active native transcripts can retain a Wait index outside their
   // latest turn, including in a checkpoint or its automatic overview.
   d.prepare(`WITH carried(checkpoint_id) AS (
    SELECT checkpoint_id FROM router_carriers WHERE epoch_id=?
    UNION SELECT json_extract(content,'$.summaryRef.id') FROM router_snapshot_carriers WHERE epoch_id=?
   ) SELECT 1 FROM carried JOIN router_checkpoints USING(checkpoint_id) WHERE json_array_length(body_json,'$.questions')>0
    UNION ALL SELECT 1 FROM router_epoch_batches WHERE epoch_id=? AND
     (json_array_length(content,'$.pendingQuestions')>0 OR json_array_length(content,'$.frozenBatch.pendingQuestions')>0) LIMIT 1`)
   .get(epochId,epochId,epochId)||d.prepare(`WITH history(input_id) AS (
    SELECT bi.input_id FROM router_epoch_batches e JOIN assistant_route_batch_inputs bi ON bi.batch_id=e.batch_id WHERE e.epoch_id=?
    UNION SELECT p.input_id FROM router_snapshot_carriers c JOIN json_each(c.content,'$.recent') j
     JOIN assistant_projection_outbox p ON p.projection_id=json_extract(j.value,'$.ref.id') WHERE c.epoch_id=?
   ) SELECT 1 FROM history h JOIN assistant_inputs i ON i.input_id=h.input_id JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
   WHERE t.rowid>=(SELECT a.rowid FROM assistant_triggers a JOIN assistant_inputs q ON q.trigger_id=a.trigger_id WHERE q.input_id=?)
    OR NOT ${resolvedTurn} LIMIT 1`).get(epochId,epochId,inputId)))
 }
 overview(scope:RouterContextScope,q:{requestKey:string;summary?:string}):RouterOverviewResult {
  if(q.summary!==undefined&&(typeof q.summary!=='string'||Buffer.byteLength(q.summary)>8192))fail('invalid_router_context_summary')
  return this.query(scope,q.requestKey,'overview',{summary:q.summary??null},(d,id)=>{
   // Trigger insertion order survives equal timestamps, retries and derived
   // child inputs. The earliest original is the cutoff for old grouped turns.
   const recent=d.prepare(`SELECT p.* FROM assistant_projection_outbox p
    JOIN assistant_inputs i ON i.input_id=p.input_id JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
    WHERE ${assistantObjectScopeSql('projection','p.projection_id')} AND ${assistantObjectScopeSql('input','i.input_id')}
     AND t.rowid<(SELECT min(a.rowid) FROM assistant_route_batch_inputs b JOIN assistant_inputs q ON q.input_id=b.input_id
      JOIN assistant_triggers a ON a.trigger_id=q.trigger_id WHERE b.batch_id=?)
     AND ${trustedProjectionSql} AND ${resolvedTurn} ORDER BY p.rowid DESC LIMIT 6`).all(scope.sessionId,scope.sessionId,scope.batchId).reverse()
   const latest=d.prepare('SELECT c.* FROM router_checkpoints c JOIN router_epochs e ON e.epoch_id=c.epoch_id WHERE '+assistantObjectScopeSql('router','e.epoch_id')+' ORDER BY c.created_at DESC,c.checkpoint_id LIMIT 1').get(scope.sessionId)
   // A legacy index is immutable. Do not redact and re-sign it or fall
   // back to an earlier unrelated checkpoint. Keep ordinary recent turns.
   const checkpoint=latest&&JSON.parse(String(latest.body_json))?.questions?.length?undefined:latest
   const refs:RouterContextReference[]=[],checkpointBody=checkpoint?JSON.parse(String(checkpoint.body_json)) as unknown:null
   const savedSummary=plain(checkpointBody)&&typeof checkpointBody.summary==='string'?checkpointBody.summary:plain(checkpointBody)&&typeof checkpointBody.notice==='string'?checkpointBody.notice:checkpoint?'运维助手上下文检查点（已恢复）':''
   if(q.summary!==undefined&&q.summary!==savedSummary)fail('router_context_summary_not_bound')
   let coordinationSummary=cut(savedSummary,2048),summaryRef:RouterContextReference|undefined
   if(checkpoint){const resolved=resolve(d,scope,{kind:'checkpoint',id:String(checkpoint.checkpoint_id)},0);refs.push(resolved.ref);summaryRef=published(resolved.ref,id)}
   const items=recent.map(row=>{const resolved=resolve(d,scope,{kind:'projection',id:String(row.projection_id)},0);refs.push(resolved.ref);return {kind:String(row.kind),text:cut(String(row.content),1200),truncated:cut(String(row.content),1200)!==row.content,ref:published(resolved.ref,id)}})
   const result=():RouterOverviewResult=>({snapshotId:id,coordinationSummary,summaryTruncated:coordinationSummary!==savedSummary,...summaryRef?{summaryRef}:{},recent:items})
   while(bytes(result())>byteLimit){
    const candidate=[...items].sort((a,b)=>b.text.length-a.text.length)[0]
    if(candidate?.text.length){candidate.text=cut(candidate.text,Math.floor(Array.from(candidate.text).length/2));candidate.truncated=true}
    else if(coordinationSummary.length)coordinationSummary=cut(coordinationSummary,Math.floor(Array.from(coordinationSummary).length/2))
    else fail('router_context_budget_exhausted')
   }
   return {result:result(),refs}
  })
 }
}
