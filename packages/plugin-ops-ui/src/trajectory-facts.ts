import { rejectionSql, rejectionText } from './router-rejection.ts'
import {createHash} from 'node:crypto'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {conversationText} from './assistant-public-reply.ts'
import {redactCredentials} from './stream-sanitizer.ts'
import type {ActivityModule,ActivityStatus,AssistantActivityDetail,AssistantActivityFilter,AssistantActivityEvent as Event,AssistantActivityOptions} from './trajectory-contract.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Link=Omit<Event,'id'|'at'|'module'|'status'|'title'|'summary'>
const ms=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=8640000000000000
const digest=(...keys:unknown[])=>createHash('sha256').update(JSON.stringify(keys)).digest('hex')
const allowedId=(v:unknown):v is string=>typeof v==='string'&&v.length<=250&&/^[\p{Letter}\p{Number}._:@/-]+$/u.test(v)
function visible(body:unknown,fallback:string){
 if(typeof body!=='string')return fallback
 const normalized=body.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim()
 if(!normalized)return fallback
 if(/"kind"\s*:\s*"router_checkpoint"/iu.test(normalized))return '运维助手上下文检查点（已恢复）'
 if(/^(?:系统提示|system\s*prompt)\s*[:：]/iu.test(normalized))return fallback
 const redacted=redactCredentials(normalized).replace(/[\x00-\x1f]/gu,' ').trim()
 if(!redacted)return fallback
 const chars=Array.from(redacted)
 return chars.slice(0,240).join('')+(chars.length>240?'…':'')
}
const intentLabels:Record<string,{short:string;detail:string;outcome:string}>={
 chat:{short:'分派对话',detail:'普通对话（转交并发对话执行器）',outcome:'已入队并发对话执行器，未创建任务'},
 reply:{short:'直接回复',detail:'直接给出简短答复',outcome:'已登记直接回复，未创建任务'},
 clarify:{short:'追问澄清',detail:'信息不足或存在歧义，向用户追问澄清',outcome:'已登记追问提示，等待用户补充'},
 accept:{short:'新建任务',detail:'申请创建独立运维任务',outcome:'已创建新任务并进入运行队列'},
 attach:{short:'补充材料',detail:'向已有任务补充材料',outcome:'已向目标任务附加补充材料'},
 revise:{short:'修订任务',detail:'修订已有任务要求',outcome:'已更新目标任务要求'},
 control:{short:'控制任务',detail:'调整已有任务运行状态',outcome:'已提交任务控制指令'},
 query:{short:'查询回执',detail:'基于已核实快照查询回执',outcome:'已返回核实后的查询回执'},
 answer:{short:'答复问题',detail:'提交待办问题答复',outcome:'已提交待办问题答复'},
 ignore:{short:'忽略请求',detail:'不触发操作',outcome:'已忽略本条输入，未触发操作'},
 unavailable:{short:'未能处理',detail:'暂不可用或未能处理',outcome:'暂未能处理，已保留原输入'},
}
const controlLabels:Record<string,string>={run:'恢复运行',pause:'暂停任务',stop:'取消任务'}
const routerErrorLabels:Record<string,string>={
 router_timeout:'路由等待超时',
 router_truncated:'模型输出达到上限被截断',
 router_invalid_tool_result:'工具调用结果异常',
 router_invalid_tool_arguments:'模型输出的工具参数 JSON 格式有误（已自动重试仍失败）',
 router_no_valid_proposal:'模型未返回有效结构化提案',
 router_budget_exhausted:'路由本批调用已达上限（或历史记录中输入估算 + 输出预留 maxTokens 超过旧版单批上限，发送前被本地拦截）',
 router_model_budget_invalid:'当前路由模型的上下文窗口或最大输出配置无效',
 router_step_limit:'本批路由调用步数已达上限',
 router_context_envelope_invalid:'请求内容或工具配置超出路由安全限制',
 router_physical_proof_invalid:'物理发送校验凭证不匹配',
 router_wire_scope_denied:'物理发送范围校验未通过',
 router_model_unavailable:'当前路由模型不可用或已不在模型列表中（请在「设置 → 模型策略」更换）',
 router_provider_error:'调用路由模型接口失败（请检查模型网关或「设置 → 模型策略」）',
 router_input_budget:'输入与上下文超出模型上限',
 router_tool_result_budget:'路由查询返回数据超出单步上限',
 ops_physical_wire_unavailable:'所选模型尚未配置完成或凭证不可用',
 ops_physical_wire_detached:'模型连接已断开',
 ops_physical_wire_budget_exceeded:'模型调用超出预算限制',
 ops_physical_request_identity_mismatch:'物理请求身份不匹配',
 ops_physical_body_not_observed:'未观测到物理请求体',
 stale_router_proposal:'提案写入时批次已失效',
 router_rotation_needed:'路由上下文达到上限并触发轮转',
 proposal_unavailable:'提案内容未通过宿主核验',
 stored_proposal_unavailable:'恢复的提案未通过宿主核验',
 stored_proposal_validation_failed:'恢复的提案校验失败',
}
const batchStateLabels:Record<string,string>={
 prepared:'等待路由处理',
 result_stored:'已记录提案，待提交',
 committed:'已提交路由决定',
}
function parseJson(raw:unknown):unknown{
 if(typeof raw!=='string'||!raw.trim())return undefined
 try{return JSON.parse(raw)}catch{return undefined}
}
function routeModelLabel(routeRef:unknown){
 if(typeof routeRef!=='string'||!routeRef.trim())return undefined
 if(routeRef.startsWith('[')){
  const parsed=parseJson(routeRef)
  if(Array.isArray(parsed)&&typeof parsed[0]==='string'&&typeof parsed[1]==='string'){
   const base=`${parsed[0]} / ${parsed[1]}`
   return visible(typeof parsed[2]==='string'&&parsed[2]?`${base}（推理：${parsed[2]}）`:base,'')||undefined
  }
 }
 const slash=routeRef.indexOf('/')
 const raw=slash>0?`${routeRef.slice(0,slash)} / ${routeRef.slice(slash+1)}`:routeRef
 return visible(raw,'')||undefined
}
function describeIntent(intent:{kind?:unknown;benchmarkDraft?:unknown;controlIntent?:unknown}){
 const kind=typeof intent.kind==='string'?intent.kind:''
 if(kind==='accept'&&intent.benchmarkDraft===true){
  return {short:'基准草案',detail:'申请基准测试草案（待人工确认）',outcome:'已生成待确认基准草案，尚未执行'}
 }
 if(kind==='control'&&typeof intent.controlIntent==='string'&&controlLabels[intent.controlIntent]){
  const label=controlLabels[intent.controlIntent]!
  return {short:label,detail:`控制已有任务（${label}）`,outcome:`已提交任务控制指令（${label}）`}
 }
 return intentLabels[kind]??{short:'未识别意图',detail:'未识别分拣类型',outcome:'已记录处理结果'}
}
function safeText(value:unknown){
 return visible(value,'')
}
type RouterWireEvidence={
 state?:string|undefined
 reason?:string|undefined
 provider?:string|undefined
 model?:string|undefined
 bytes?:number|undefined
 estimatedTokens?:number|undefined
 outputReservation?:number|undefined
 contextWindow?:number|undefined
 selectionReason?:string|undefined
 inputCount?:number|undefined
 policyRevision?:number|undefined
}
function routerWireDiagnostics(evidence:RouterWireEvidence|undefined,fallbackCode:string){
 const blockedReason=evidence?.state==='blocked'&&typeof evidence.reason==='string'&&evidence.reason.trim()?evidence.reason.trim():undefined
 const selReason=typeof evidence?.selectionReason==='string'&&evidence.selectionReason.trim()?evidence.selectionReason.trim():undefined
 const effectiveCode=blockedReason&&(fallbackCode==='router_no_valid_proposal'||!fallbackCode)
  ?blockedReason
  :selReason&&(fallbackCode==='router_no_valid_proposal'||!fallbackCode)
  ?selReason
  :fallbackCode
 const lines:string[]=[]
 if(evidence?.state){
  lines.push(`wire_attempt: ${evidence.state}${evidence.reason?` (${evidence.reason})`:''}`)
 }else if(selReason){
  lines.push(`selection_rejected: ${selReason}`)
 }
 if(evidence?.provider&&evidence?.model){
  lines.push(`model: ${evidence.provider} / ${evidence.model}`)
 }
 const metrics:string[]=[]
 if(typeof evidence?.bytes==='number')metrics.push(`bytes=${evidence.bytes}`)
 if(typeof evidence?.estimatedTokens==='number')metrics.push(`estimated_tokens=${evidence.estimatedTokens}`)
 if(typeof evidence?.outputReservation==='number')metrics.push(`output_reservation=${evidence.outputReservation}`)
 if(typeof evidence?.estimatedTokens==='number'&&typeof evidence?.outputReservation==='number'){
  metrics.push(`total_reserved=${evidence.estimatedTokens+evidence.outputReservation}`)
 }
 if(typeof evidence?.contextWindow==='number')metrics.push(`context_window=${evidence.contextWindow}`)
 if(metrics.length)lines.push(`envelope: ${metrics.join(', ')}`)
 if(!lines.length&&effectiveCode)lines.push(`error_code: ${effectiveCode}`)
 const inputSummaryObj:Record<string,unknown>={}
 if(typeof evidence?.inputCount==='number')inputSummaryObj.inputCount=evidence.inputCount
 if(typeof evidence?.policyRevision==='number')inputSummaryObj.policyRevision=evidence.policyRevision
 if(evidence?.provider&&evidence?.model)inputSummaryObj.model=`${evidence.provider}/${evidence.model}`
 if(typeof evidence?.estimatedTokens==='number')inputSummaryObj.estimatedTokens=evidence.estimatedTokens
 if(typeof evidence?.outputReservation==='number')inputSummaryObj.outputReservation=evidence.outputReservation
 if(typeof evidence?.contextWindow==='number')inputSummaryObj.contextWindow=evidence.contextWindow
 if(typeof evidence?.bytes==='number')inputSummaryObj.bytes=evidence.bytes
 if(evidence?.state)inputSummaryObj.wireState=evidence.state
 if(evidence?.reason)inputSummaryObj.wireReason=evidence.reason
 const sanitizedInput=Object.keys(inputSummaryObj).length?JSON.stringify(inputSummaryObj,null,2):undefined
 return {effectiveCode,rawDetail:lines.length?lines.join('\n'):undefined,sanitizedInput}
}
function summarizeRouterProposal(rawText:unknown,error:unknown,staleReason:unknown,tasks:Map<string,string>,routeLabel?:string,wire?:RouterWireEvidence){
 const failed=error!==null&&error!==undefined
 const stale=staleReason!==null&&staleReason!==undefined
 const parsed=parseJson(rawText) as {decisions?:unknown[];reply?:unknown}|undefined
 const rawDecisions=Array.isArray(parsed?.decisions)?parsed.decisions:[]
 type RawIntent={kind?:unknown;quote?:unknown;title?:unknown;reply?:unknown;taskId?:unknown;controlIntent?:unknown;querySnapshotId?:unknown;benchmarkDraft?:unknown;materialIds?:unknown}
 const intents:RawIntent[]=[]
 for(const d of rawDecisions){
  if(!d||typeof d!=='object')continue
  const item=d as {intents?:unknown[];kind?:unknown}
  if(Array.isArray(item.intents)){
   for(const sub of item.intents)if(sub&&typeof sub==='object')intents.push(sub as RawIntent)
  }else if(typeof item.kind==='string'){
   intents.push(item as RawIntent)
  }
 }
 const described=intents.map(intent=>({intent,info:describeIntent(intent)}))
 const uniqueShort=[...new Set(described.map(x=>x.info.short))]
 const uniqueDetail=[...new Set(described.map(x=>x.info.detail))]
 const details:AssistantActivityDetail[]=[]
 if(failed){
  const rawCode=typeof error==='string'?error:''
  const diag=routerWireDiagnostics(wire,rawCode)
  const code=diag.effectiveCode
  const reason=routerErrorLabels[code]??routerErrorLabels[rawCode]??'路由模型未产生有效提案'
  details.push({label:'失败原因',value:reason})
  if(code)details.push({label:'错误码',value:code})
  if(rawCode&&code&&rawCode!==code)details.push({label:'上层兜底码',value:rawCode})
  details.push({label:'失败环节',value:'router'})
  if(routeLabel)details.push({label:'路由模型',value:routeLabel})
  if(diag.sanitizedInput)details.push({label:'脱敏入参摘要',value:diag.sanitizedInput})
  if(diag.rawDetail)details.push({label:'原始报错',value:diag.rawDetail})
  details.push({label:'提案结论',value:'未产生有效提案'})
  return {title:'路由提案 · 未产生有效提案',summary:`未产生有效提案（${reason}）。`,details}
 }
 const conclusion=uniqueDetail.length?uniqueDetail.join('；'):'未包含可解析意图'
 details.push({label:'提案结论',value:conclusion})
 if(stale){
  const reason=typeof staleReason==='string'?(routerErrorLabels[staleReason]??'批次状态已变更，提案作废'):'提案已失效'
  details.push({label:'失效说明',value:reason})
 }
 if(intents.length)details.push({label:'意图数量',value:`${intents.length} 项`})
 described.slice(0,4).forEach(({intent,info},idx)=>{
  const prefix=described.length>1?`意图 ${idx+1}`:'分拣意图'
  details.push({label:prefix,value:`${typeof intent.kind==='string'?intent.kind:'unknown'} · ${info.detail}`})
  if(typeof intent.title==='string'&&intent.title.trim())details.push({label:'拟建标题',value:safeText(intent.title)})
  if(typeof intent.taskId==='string'&&tasks.has(intent.taskId))details.push({label:'目标任务',value:tasks.get(intent.taskId)!})
  if(typeof intent.quote==='string'&&intent.quote.trim())details.push({label:'原文片段',value:safeText(intent.quote)})
  if(typeof intent.reply==='string'&&intent.reply.trim())details.push({label:'拟定回复',value:safeText(intent.reply)})
  if(Array.isArray(intent.materialIds)&&intent.materialIds.length)details.push({label:'附带材料',value:`${intent.materialIds.length} 份`})
  if(typeof intent.querySnapshotId==='string'&&intent.querySnapshotId)details.push({label:'查询快照',value:'已关联可信回执快照'})
 })
 if(described.length>4)details.push({label:'其余意图',value:`另有 ${described.length-4} 项未展开`})
 details.push({label:'授权边界',value:stale?'本次提案已失效，未采纳':'已登记提案，不代表最终授权或执行'})
 if(stale){
  const title=uniqueShort.length?`路由提案 · ${uniqueShort.join(' / ')}（已失效）`:'路由提案 · 本次提案已失效'
  const summary=uniqueDetail.length?`提案结论：${conclusion}；本次提案已失效，未予采纳。`:'本次提案已失效。'
  return {title,summary,details}
 }
 const title=uniqueShort.length?`路由提案 · ${uniqueShort.join(' / ')}`:'路由提案'
 const summary=uniqueDetail.length?`提案结论：${conclusion}（共 ${intents.length} 项意图）。已登记提案，不代表授权。`:'已登记提案，不代表授权。'
 return {title,summary,details}
}
function summarizeRouterDecision(resultsJson:unknown,tasks:Map<string,string>,rejection:unknown,batchError?:unknown,routeLabel?:string,wire?:RouterWireEvidence){
 const parsed=parseJson(resultsJson)
 type RawResult={kind?:unknown;taskId?:unknown;revision?:unknown;controlRevision?:unknown}
 const results=Array.isArray(parsed)?parsed.filter((x):x is RawResult=>Boolean(x&&typeof x==='object')):[]
 if(!results.length){
  return {title:'路由决定已提交',summary:'仅表示路由处理完成。',details:[{label:'最终结论',value:'路由处理完成'}]}
 }
 const described=results.map(res=>({res,info:describeIntent({kind:res.kind})}))
 const uniqueShort=[...new Set(described.map(x=>x.info.short))]
 const uniqueOutcome=[...new Set(described.map(x=>x.info.outcome))]
 const details:AssistantActivityDetail[]=[
  {label:'最终结论',value:[...new Set(described.map(x=>x.info.detail))].join('；')},
  {label:'落库结果',value:uniqueOutcome.join('；')},
  {label:'决定数量',value:`${results.length} 项`},
 ]
 for(const {res} of described.slice(0,4)){
  if(typeof res.taskId==='string'&&tasks.has(res.taskId))details.push({label:'关联任务',value:tasks.get(res.taskId)!})
  if(typeof res.revision==='number'||typeof res.controlRevision==='number'){
   details.push({label:'任务版本',value:`内容 v${typeof res.revision==='number'?res.revision:'-'} / 控制 v${typeof res.controlRevision==='number'?res.controlRevision:'-'}`})
  }
 }
 const failures=results.filter(r=>r.kind==='unavailable').length
 if(failures){
  const rawCode=typeof batchError==='string'?batchError:''
  const diag=routerWireDiagnostics(wire,rawCode)
  const effectiveCode=diag.effectiveCode||(typeof rejection==='string'?rejection:'')
  const reason=(rejection&&typeof rejection==='string'?rejectionText(rejection):undefined)
   ??(effectiveCode?rejectionText(effectiveCode):rejectionText(rejection))
  details.push({label:'原因与下一步',value:reason})
  if(effectiveCode)details.push({label:'错误码',value:effectiveCode})
  if(rawCode&&effectiveCode&&rawCode!==effectiveCode)details.push({label:'上层兜底码',value:rawCode})
  details.push({label:'失败环节',value:'router'})
  if(routeLabel)details.push({label:'路由模型',value:routeLabel})
  if(diag.sanitizedInput)details.push({label:'脱敏入参摘要',value:diag.sanitizedInput})
  if(diag.rawDetail)details.push({label:'原始报错',value:diag.rawDetail})
  return {failed:true,title:failures===results.length?'未能处理':'部分消息未能处理',summary:`原文已保存。${reason}`,details}
 }
 return {
  title:`路由决定已提交 · ${uniqueShort.join(' / ')}`,
  summary:`宿主已核验并提交：${uniqueOutcome.join('；')}。仅表示路由处理完成。`,
  details,
 }
}
function summarizeRouterCharge(state:unknown,provider:unknown,model:unknown,reservedTokens:unknown,usageJson:unknown,errorCode?:unknown){
 const details:AssistantActivityDetail[]=[]
 if(typeof provider==='string'&&typeof model==='string'&&provider&&model){
  const modelText=visible(`${provider} / ${model}`,'')
  if(modelText)details.push({label:'调用模型',value:modelText})
 }
 details.push({label:'用量状态',value:state==='known'?'已有实际用量记录':state==='unknown'?'实际用量未确认':'仅登记了预算'})
 if(state==='unknown'&&typeof errorCode==='string'&&errorCode){
  details.push({label:'错误码',value:errorCode})
  details.push({label:'失败环节',value:'router'})
  details.push({label:'失败原因',value:routerErrorLabels[errorCode]??'请求中断，未能确认最终处理结果'})
 }
 if(typeof reservedTokens==='number'&&Number.isSafeInteger(reservedTokens)&&reservedTokens>0){
  details.push({label:'预算预留',value:`${reservedTokens.toLocaleString('en-US')} tokens`})
 }
 const usage=parseJson(usageJson) as {inputTokens?:unknown;outputTokens?:unknown;totalTokens?:unknown;input?:unknown;output?:unknown;total?:unknown}|undefined
 if(usage&&typeof usage==='object'){
  const input=typeof usage.inputTokens==='number'?usage.inputTokens:typeof usage.input==='number'?usage.input:undefined
  const output=typeof usage.outputTokens==='number'?usage.outputTokens:typeof usage.output==='number'?usage.output:undefined
  const total=typeof usage.totalTokens==='number'?usage.totalTokens:typeof usage.total==='number'?usage.total:undefined
  const parts=[
   input!==undefined?`输入 ${input.toLocaleString('en-US')}`:undefined,
   output!==undefined?`输出 ${output.toLocaleString('en-US')}`:undefined,
   total!==undefined?`总计 ${total.toLocaleString('en-US')}`:undefined,
  ].filter(Boolean)
  if(parts.length)details.push({label:'实际用量',value:`${parts.join(' · ')} tokens`})
 }
 return details
}

// Projection only: never acquire a lease, call a provider or backfill Session.
// Explicit ownership, never time proximity, shared endpoint or same task title.
export function activityFacts(tx:Tx,assistantId:string){
 const contexts=new Map<string,Link[]>(), related=new WeakMap<Event,Link[]>()
 const events:Event[]=[],options:AssistantActivityOptions={tasks:[],schedules:[],batches:[]}
 const event=(key:string,at:unknown,module:ActivityModule,status:ActivityStatus,title:string,summary:string,link:Link,run?:string,details?:AssistantActivityDetail[])=>{
  if(!ms(at))return
  const item={...link,id:key.slice(0,2)+'-'+digest(assistantId,key),at,module,status,title,summary,...details?.length?{details}:{}}
  events.push(item)
  if(run){
   const links=contexts.get(run)??[]
   contexts.set(run,links)
   related.set(item,links)
  }
 }
 const tasks=new Map<string,string>(),taskCodes=new Map<string,string>()
 for(const r of tx.prepare(`SELECT t.id,t.title,tc.task_code AS task_code FROM assistant_task_owners o JOIN tasks t ON t.id=o.task_id
   JOIN assistant_session_members m ON m.session_id=t.session_id AND m.assistant_id=o.assistant_id
   LEFT JOIN task_codes tc ON tc.task_id=t.id
   WHERE o.assistant_id=? ORDER BY t.created_at DESC,t.id`).all(assistantId)){
  if(!allowedId(r.id))continue
  const title=visible(r.title,'任务（标题已隐藏）')
  const code=typeof r.task_code==='string'&&r.task_code?r.task_code:undefined
  if(code)taskCodes.set(r.id,code)
  tasks.set(r.id,title);options.tasks.push({id:r.id,...(code?{code}:{}),title})
 }
 function task(id:unknown){
  const title=typeof id==='string'&&tasks.get(id)
  const code=typeof id==='string'?taskCodes.get(id):undefined
  return title?{taskId:String(id),...(code?{taskCode:code}:{}),taskTitle:title}:{}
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
 const routerWire=new Map<string,RouterWireEvidence>()
 for(const w of tx.prepare(`SELECT e.epoch_id,json_extract(s.refs_json,'$.batchId') AS batch_id,
   w.state,w.reason,w.provider,w.model,w.bytes,w.estimated_tokens,w.output_reservation,w.context_window
  FROM rsi_wire_attempts w
  JOIN rsi_context_selections s ON s.selection_id=w.selection_id AND s.task_id IS NULL
  JOIN router_epochs e ON e.execution_session_id=s.session_id
  JOIN assistant_router_owners o ON o.router_id=e.epoch_id
  WHERE o.assistant_id=? AND json_valid(s.refs_json)
  ORDER BY w.rowid ASC`).all(assistantId)){
  const bid=typeof w.batch_id==='string'?w.batch_id:''
  if(!bid)continue
  const key=JSON.stringify([w.epoch_id,bid])
  const prev=routerWire.get(key)
  routerWire.set(key,{
   ...prev,
   state:typeof w.state==='string'?w.state:undefined,
   reason:typeof w.reason==='string'?w.reason:undefined,
   provider:typeof w.provider==='string'?w.provider:undefined,
   model:typeof w.model==='string'?w.model:undefined,
   bytes:typeof w.bytes==='number'?w.bytes:undefined,
   estimatedTokens:typeof w.estimated_tokens==='number'?w.estimated_tokens:undefined,
   outputReservation:typeof w.output_reservation==='number'?w.output_reservation:undefined,
   contextWindow:typeof w.context_window==='number'?w.context_window:undefined,
  })
 }
 for(const s of tx.prepare(`SELECT e.epoch_id,json_extract(s.refs_json,'$.batchId') AS batch_id,s.reason
  FROM rsi_context_selections s
  JOIN router_epochs e ON e.execution_session_id=s.session_id
  JOIN assistant_router_owners o ON o.router_id=e.epoch_id
  WHERE o.assistant_id=? AND s.task_id IS NULL AND s.state='rejected' AND s.reason IS NOT NULL AND json_valid(s.refs_json)
  ORDER BY s.rowid ASC`).all(assistantId)){
  const bid=typeof s.batch_id==='string'?s.batch_id:''
  if(!bid)continue
  const key=JSON.stringify([s.epoch_id,bid])
  routerWire.set(key,{...routerWire.get(key),selectionReason:String(s.reason)})
 }
 for(const r of tx.prepare(`SELECT eb.epoch_id,eb.batch_id,eb.created_at,b.committed_at,b.result_at,b.error,
   ib.code AS indeterminate_code,ib.created_at AS indeterminate_at,
   EXISTS(SELECT 1 FROM router_proposals rp WHERE rp.batch_id=b.batch_id) AS has_proposal,b.state,b.route_ref,b.policy_revision,d.results_json,
   CASE WHEN d.results_json LIKE '%unavailable%' THEN ${rejectionSql('b.batch_id')} END rejection,
   (SELECT count(*) FROM assistant_route_batch_inputs bi WHERE bi.batch_id=eb.batch_id) AS input_count
  FROM router_epoch_batches eb JOIN assistant_route_batches b ON b.batch_id=eb.batch_id
  JOIN assistant_router_owners o ON o.router_id=eb.epoch_id
  LEFT JOIN router_indeterminate_batches ib ON ib.batch_id=b.batch_id
  LEFT JOIN assistant_decisions d ON d.request_key=b.request_key AND d.session_id=b.session_id
  WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  if(!link)continue
  const count=Number(r.input_count??0)
  const routeLabel=routeModelLabel(r.route_ref)
  const wireKey=JSON.stringify([r.epoch_id,r.batch_id])
  const wireBase=routerWire.get(wireKey)
  const wire:RouterWireEvidence|undefined=wireBase||count||typeof r.policy_revision==='number'
   ?{...wireBase,inputCount:count,...typeof r.policy_revision==='number'?{policyRevision:r.policy_revision}:{}}
   :undefined
  const batchDetails:AssistantActivityDetail[]=[
   {label:'批次输入',value:`${count} 条消息`},
   ...routeLabel?[{label:'路由模型',value:routeLabel}]:[],
   {label:'策略版本',value:`v${String(r.policy_revision??'-')}`},
   {label:'当前状态',value:batchStateLabels[String(r.state)]??'已登记'},
  ]
  event('10'+r.batch_id,r.created_at,'router','registered','请求进入路由',`已登记本批请求（共 ${count} 条输入）。`,link,undefined,batchDetails)
  const batchError=r.error??r.indeterminate_code
  if(batchError&&!r.has_proposal){
   const failure=summarizeRouterProposal('',batchError,null,tasks,routeLabel,wire)
   event('12'+r.batch_id,r.result_at??r.indeterminate_at,'router','failed',failure.title,failure.summary,link,undefined,failure.details)
  }
  const decision=summarizeRouterDecision(r.results_json,tasks,r.rejection,batchError,routeLabel,wire)
  event('13'+r.batch_id,r.committed_at,'router',decision.failed?'failed':'completed',decision.title,decision.summary,link,undefined,decision.details)
 }
 for(const r of tx.prepare(`SELECT p.proposal_id,p.epoch_id,p.batch_id,p.stored_at,p.raw_text,p.error,p.stale_reason
  FROM router_proposals p JOIN assistant_router_owners o ON o.router_id=p.epoch_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  if(!link)continue
  const proposal=summarizeRouterProposal(r.raw_text,r.error,r.stale_reason,tasks)
  event('12'+r.proposal_id,r.stored_at,'router',r.error!==null?'failed':r.stale_reason!==null?'cancelled':'proposed',
   proposal.title,proposal.summary,link,undefined,proposal.details)
 }
 for(const r of tx.prepare(`SELECT c.epoch_id,c.batch_id,c.wire_attempt_id,c.created_at,c.state,c.reserved_tokens,c.usage_json,w.provider,w.model,
   b.error AS batch_error,ib.code AS indeterminate_code
  FROM router_model_charges c
  JOIN assistant_router_owners o ON o.router_id=c.epoch_id
  JOIN router_epochs e ON e.epoch_id=c.epoch_id JOIN rsi_wire_attempts w ON w.attempt_id=c.wire_attempt_id
  JOIN assistant_route_batches b ON b.batch_id=c.batch_id
  LEFT JOIN router_indeterminate_batches ib ON ib.batch_id=c.batch_id
  JOIN rsi_context_selections s ON s.selection_id=w.selection_id AND s.session_id=e.execution_session_id AND s.task_id IS NULL
  WHERE o.assistant_id=?`).all(assistantId)){
  const link=route(r.epoch_id,r.batch_id)
  const chargeError=r.batch_error??r.indeterminate_code
  const chargeSummary=r.state==='unknown'
   ?(typeof chargeError==='string'&&chargeError?`${routerErrorLabels[chargeError]??'请求中断'}（实际用量未确认）。`:'实际用量未确认。')
   :r.state==='known'?'已有用量记录。':'仅登记了预算。'
  if(link)event('11'+r.wire_attempt_id,r.created_at,'router',r.state==='unknown'?'unknown':'registered','路由模型用量登记',
   chargeSummary,link,undefined,
   summarizeRouterCharge(r.state,r.provider,r.model,r.reserved_tokens,r.usage_json,chargeError))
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
 for(const r of tx.prepare(`SELECT p.result_id,p.assignment_id,p.stored_at,p.kind,p.body_json,p.stale_reason IS NOT NULL AS stale
   FROM run_results p JOIN run_assignments a ON a.assignment_id=p.assignment_id
   JOIN assistant_task_owners o ON o.task_id=a.task_id WHERE o.assistant_id=?`).all(assistantId)){
  const link=workers.get(String(r.assignment_id))
  if(!link)continue
  const status=r.stale||r.kind==='dropped'?'cancelled':r.kind==='waiting'||r.kind==='blocked'?'waiting':
   r.kind==='failed'?'failed':r.kind==='progress'?'running':'received'
  const parsed=parseJson(r.body_json)
  const reportSummary=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?visible((parsed as Record<string,unknown>).summary,''):''
  const summaryText=status==='cancelled'?'结果未采用。':
   status==='waiting'?(reportSummary?'等待处理：'+reportSummary:'等待处理。'):
   status==='failed'?(reportSummary?'执行失败：'+reportSummary:'执行单元报告失败。'):
   status==='running'?'收到进度。':
   (reportSummary||'已收到执行结果。')
  event('29'+r.result_id,r.stored_at,'worker',status,'执行单元回报',summaryText,link,assignedRuns.get(String(r.assignment_id)))
 }
 const leaseTasks=new Map<string,string>()
 for(const r of tx.prepare(`SELECT l.lease_id,t.id AS task_id,l.scheduled_at_utc,l.settled_at
   FROM discovery_scan_leases l
   JOIN tasks t ON l.plan_id='once:'||t.id
   JOIN assistant_task_owners o ON o.task_id=t.id
   WHERE o.assistant_id=?`).all(assistantId)){
  const taskId=String(r.task_id),leaseId=String(r.lease_id)
  if(!tasks.has(taskId))continue
  leaseTasks.set(leaseId,taskId)
  const counts=tx.prepare(`SELECT
    count(*) AS total,
    sum(CASE WHEN status='ready' THEN 1 ELSE 0 END) AS ready,
    sum(CASE WHEN status='conflict' THEN 1 ELSE 0 END) AS conflict,
    sum(CASE WHEN status='admitted' THEN 1 ELSE 0 END) AS admitted,
    sum(CASE WHEN status='deferred' THEN 1 ELSE 0 END) AS deferred
   FROM discovery_candidates WHERE batch_id=?`).get(leaseId)
  const total=Number(counts?.total??0),ready=Number(counts?.ready??0),conflict=Number(counts?.conflict??0)
  const admitted=Number(counts?.admitted??0),deferred=Number(counts?.deferred??0)
  const at=Number(r.settled_at??r.scheduled_at_utc??0)
  const isSettled=r.settled_at!==null
  const scanStatus=isSettled?(ready+conflict>0?'waiting':'completed'):'running'
  const scanSummary=isSettled
   ?`扫描完成：共 ${total} 台（${ready} 台就绪待纳管、${conflict} 台冲突、${admitted} 台已纳管、${deferred} 台暂缓）。`
   :'正在执行只读资产发现扫描。'
  event('34'+leaseId,at,'tool',scanStatus,'资产发现扫描',scanSummary,{source:'unknown',...task(taskId)})
 }
 if(leaseTasks.size>0){
  for(const r of tx.prepare(`SELECT request_key,command_kind,result_json,created_at
    FROM asset_identity_commands WHERE command_kind IN ('admit_batch','defer_batch')`).all()){
   const parsed=parseJson(r.result_json)
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))continue
   const body=parsed as Record<string,unknown>
   if(typeof body.batchId!=='string'||!Array.isArray(body.items))continue
   const taskId=leaseTasks.get(body.batchId)
   if(!taskId||!tasks.has(taskId))continue
   const isAdmit=String(r.command_kind)==='admit_batch'
   const count=body.items.filter(item=>item&&typeof item==='object'&&!Array.isArray(item)&&
    String((item as Record<string,unknown>).status)===(isAdmit?'admitted':'deferred')).length
   event('35'+String(r.request_key),Number(r.created_at),'runtime',isAdmit?'accepted':'waiting',
    isAdmit?'确认纳管资产':'暂缓纳管资产',
    isAdmit?`已确认纳管 ${count} 台设备。`:`已暂缓处理 ${count} 台候选设备。`,
    {source:'user',...task(taskId)})
  }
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
   r.intent==='pause'?'登记暂停':r.intent==='stop'?'登记取消':'登记运行','控制意图不是远端回执。',{source:'unknown',...task(r.task_id)})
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
 const seenCalls=new Set<string>()
 for(const r of tx.prepare(`SELECT c.call_id,c.session_id,c.native_call_id,c.created_at,c.status,c.outcome_unknown,c.truncated,c.tool_name,c.args_redacted_json,c.error_code,c.error_detail,c.duration_ms,w.assignment_id
   FROM mcp_connection_calls c
   LEFT JOIN assistant_session_members m ON m.session_id=c.session_id
   LEFT JOIN mcp_retired_assistants retired ON retired.session_id=c.session_id
   LEFT JOIN run_assignments w ON w.execution_session_id=c.session_id
   LEFT JOIN assistant_task_owners t ON t.task_id=w.task_id
   WHERE (m.assistant_id=? AND w.assignment_id IS NULL AND c.created_at>=m.created_at
     AND (retired.changed_at IS NULL OR c.created_at<retired.changed_at))
     OR (m.assistant_id IS NULL AND t.assistant_id=? AND c.created_at>=w.claimed_at AND (w.ended_at IS NULL OR c.created_at<=w.ended_at))`).all(assistantId,assistantId)){
  const callKey=String(r.call_id)
  if(seenCalls.has(callKey))continue
  seenCalls.add(callKey)
  const prefix=r.tool_name==='bench_info'?'assistant-bench-info:':r.tool_name==='clus_domains'?'assistant-domains:':''
  const exact=prefix&&typeof r.native_call_id==='string'&&r.native_call_id.startsWith(prefix)?admitted.get(JSON.stringify([r.session_id,r.native_call_id.slice(prefix.length)])):undefined
  const link=r.assignment_id?workers.get(String(r.assignment_id)):exact&&ms(r.created_at)&&r.created_at>=exact.start?exact.link:undefined
  if(!link)continue
  const status=r.outcome_unknown===1?'unknown':r.status==='ok'?r.truncated===1?'partial':'received':r.status==='error'||r.status==='blocked'||r.status==='failed'?'failed':'unknown'
  const toolName=String(r.tool_name??'tool')
  const argsStr=typeof r.args_redacted_json==='string'?r.args_redacted_json:''
  const isV2BenchNative=/(?:^|__|_)bench_run$|(?:^|__|_)runc_exec$/i.test(toolName)&&!/help_args["']?\s*:\s*true/i.test(argsStr)
  const isV2BenchFallback=/(?:^|__|_)run$/i.test(toolName)&&/\bclusbench\b/i.test(argsStr)
  const benchTierLabel=isV2BenchNative?'L1 MCP 原生基准':isV2BenchFallback?'L2 Skill/CLI 降级基准':undefined
  const errDetail=typeof r.error_detail==='string'&&r.error_detail.trim()?r.error_detail.trim():typeof r.error_code==='string'&&r.error_code.trim()?r.error_code.trim():''
  const mcpDetails:AssistantActivityDetail[]=[
   {label:'工具名称',value:toolName},
   ...(benchTierLabel?[{label:'执行通道',value:benchTierLabel}]:[]),
   ...(typeof r.duration_ms==='number'?[{label:'耗时',value:`${r.duration_ms} ms`}]:[]),
   ...(argsStr.trim()?[{label:'脱敏入参',value:argsStr.slice(0,2000)}]:[]),
   ...(errDetail?[{label:'错误详情',value:errDetail.slice(0,2000)}]:[]),
  ]
  const summary=status==='failed'
   ?(errDetail?`调用失败：${errDetail.slice(0,180)}`:'调用失败或未获允许。')
   :status==='received'?(benchTierLabel?`${benchTierLabel}调用已完成返回。`:'调用记录已有返回，不代表业务完成。'):status==='partial'?'已返回，预览有截断。':'是否生效尚不明确。'
  const title=benchTierLabel?`${isV2BenchNative?'V2 基准调用':'V2 降级基准'} · ${toolName}`:'MCP 调用 · '+toolName
  event('32'+r.call_id,r.created_at,'mcp',status,title,summary,link,assignedRuns.get(String(r.assignment_id)),mcpDetails)
 }
 const hasWatchdog=!!tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='watchdog_events'").get()
 if(hasWatchdog){
  for(const r of tx.prepare(`SELECT w.* FROM watchdog_events w JOIN assistant_task_owners o ON o.task_id=w.task_id
    WHERE o.assistant_id=? ORDER BY w.created_at DESC LIMIT 100`).all(assistantId)){
   const link:Link={source:'system',...task(String(r.task_id))}
   const wStatus:ActivityStatus=r.action_taken==='aborted'?'failed':r.action_taken==='exempted'?'observed':'waiting'
   const wTitle=r.kind==='long_job_heartbeat_ok'?'Watchdog 长作业心跳豁免':r.action_taken==='aborted'?'Watchdog 已中止异常执行':'Watchdog 监控告警'
   const wDetails:AssistantActivityDetail[]=[
    {label:'触发类型',value:String(r.kind)},
    {label:'执行动作',value:String(r.action_taken)},
    ...(typeof r.silent_sec==='number'?[{label:'静默时长',value:`${r.silent_sec} s`}]:[]),
    ...(typeof r.repeat_count==='number'?[{label:'重复次数',value:`${r.repeat_count} 次`}]:[]),
    {label:'判定结论',value:String(r.verdict_reason??'')},
   ]
   event('52'+r.event_id,r.created_at,'watchdog',wStatus,wTitle,String(r.verdict_reason??''),link,typeof r.run_id==='string'?r.run_id:undefined,wDetails)
  }
 }
 const hasDiag=!!tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_run_diagnostics'").get()
 if(hasDiag){
  for(const r of tx.prepare(`SELECT d.* FROM task_run_diagnostics d JOIN assistant_task_owners o ON o.task_id=d.task_id
    WHERE o.assistant_id=? ORDER BY d.created_at DESC LIMIT 100`).all(assistantId)){
   const link:Link={source:'system',...task(String(r.task_id))}
   let evItems:string[]=[]
   try{evItems=JSON.parse(String(r.evidence_items_json??'[]'))}catch{}
   const dDetails:AssistantActivityDetail[]=[
    {label:'退出码 / 原因',value:String(r.exit_reason)},
    {label:'分析来源',value:String(r.generated_by)+(typeof r.model_ref==='string'&&r.model_ref?' · '+r.model_ref:'')},
    {label:'可能根因',value:String(r.likely_cause)},
    ...(evItems.length?[{label:'表面证据',value:evItems.join('；')}]:[]),
    ...(typeof r.suggested_action==='string'&&r.suggested_action?[{label:'建议操作',value:r.suggested_action}]:[]),
   ]
   event('53'+r.diagnostic_id,r.created_at,'analyst','failed','报错分析 · '+String(r.exit_reason),String(r.summary),link,typeof r.run_id==='string'?r.run_id:undefined,dDetails)
  }
 }
  // V2 Stage 1: MCP domain-classification failures are not task-bound; keep them
  // visible in the same read-only trajectory instead of a separate settings-only log.
  for(const r of tx.prepare(`SELECT error_id,classify_mode,payload_json,created_at FROM mcp_domain_classify_errors ORDER BY created_at DESC,error_id DESC LIMIT 100`).all()){
   const p=parseJson(r.payload_json) as Record<string,unknown>|undefined
   const status=typeof p?.statusCode==='number'?'HTTP '+p.statusCode:'—'
   const details:AssistantActivityDetail[]=[
    {label:'错误类别',value:typeof p?.category==='string'?p.category:'classify_failed'},
    {label:'状态码 / Request ID',value:status+' · '+(typeof p?.requestId==='string'?p.requestId:'—')},
    {label:'模型 / 接口',value:(typeof p?.provider==='string'?p.provider:'—')+' / '+(typeof p?.model==='string'?p.model:'—')+' · '+(typeof p?.endpoint==='string'?p.endpoint:'—')},
    {label:'耗时 / 工具数',value:(typeof p?.durationMs==='number'?p.durationMs+' ms':'—')+' · '+(typeof p?.toolCount==='number'?p.toolCount:'—')},
    {label:'脱敏原始报错',value:typeof p?.rawError==='string'?p.rawError:'—'},
   ]
   event('50'+r.error_id,r.created_at,'mcp','failed','MCP 域识别未完成','工具已安全同步；AI 仅做元数据分类，失败不回滚目录。',{source:'system'},undefined,details)
  }
  const hasFileMilestones=!!tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_file_milestones'").get()
  if(hasFileMilestones){
   for(const r of tx.prepare(`SELECT m.* FROM assistant_file_milestones m JOIN assistant_session_members sm ON sm.session_id=m.session_id WHERE sm.assistant_id=? ORDER BY m.created_at DESC LIMIT 200`).all(assistantId)){
    const link:Link={source:r.task_id?'user':'system',...(typeof r.task_id==='string'&&r.task_id?task(r.task_id):{})}
    const mod:ActivityModule=r.module==='parse'?'parse':r.module==='stage'?'stage':'file'
    const kind=String(r.kind)
    const status:ActivityStatus=kind==='failed'?'failed':kind==='cancelled'?'cancelled':kind==='authorized'?'accepted':kind==='registered'?'registered':'verified'
    let metrics:Record<string,unknown>|undefined
    try{if(typeof r.metrics_json==='string')metrics=JSON.parse(r.metrics_json) as Record<string,unknown>}catch{}
    const details:AssistantActivityDetail[]=[
     {label:'里程碑',value:kind},
     ...(typeof r.artifact_id==='string'&&r.artifact_id?[{label:'本地制品',value:r.artifact_id}]:[]),
     ...(typeof r.stage_id==='string'&&r.stage_id?[{label:'投递编号',value:r.stage_id}]:[]),
     ...(metrics?.sha256?[{label:'完整性校验',value:String(metrics.sha256).slice(0,24)}]:[]),
     ...(metrics?.sizeBytes!==undefined?[{label:'文件大小',value:String(metrics.sizeBytes)+' B'}]:[]),
     ...(metrics?.remotePath?[{label:'远端路径',value:String(metrics.remotePath)}]:[]),
     ...(metrics?.requiredBytes!==undefined&&metrics?.freeBytesBefore!==undefined?[{label:'空间预检',value:`余 ${String(metrics.freeBytesBefore)} ≥ 需 ${String(metrics.requiredBytes)}`}]:[]),
    ]
    event('54'+String(r.milestone_id),r.created_at,mod,status,String(r.status)+' · '+kind,String(r.summary),link,undefined,details)
   }
  }
 // In-place task reassignments or title changes can change the result of
 // an existing filter without a new projection. Never cache plaintext.
 const assignmentStamp=digest(options.tasks,Array.from(inputs,([id,v])=>[id,v.taskId]))
 return {events,options,related,positions,position,messages,narrowSearch,assignmentStamp}
}
