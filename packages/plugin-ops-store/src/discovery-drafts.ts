import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import type {Sql} from './db.ts'
import {assertAssistantDisplayIn,assistantObjectScopeSql} from './assistant-identity.ts'

// Drafts are not execution scopes. Never expand a model-supplied target list.
export function discoveryScope(text:string){
 const pods=[...new Set(Array.from(text.matchAll(/pod\d+/gi),m=>m[0].toUpperCase()))]
 const targets=new Set<string>()
 // IPv4 literals and last-octet ranges are explicit targets, not guessed ranges.
 const tokens=text.match(/(?<![\d.])(?:\d{1,3}\.){3}\[\d+-\d+\]|(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\.?\d)|[a-z][a-z0-9.-]*\[\d+-\d+\]|[a-z][a-z0-9.-]*\d/gi)??[]
 for(const token of tokens){
  if(/^pod\d+$/i.test(token))continue
  const ipRange=/^((?:\d{1,3}\.){3})\[(\d+)-(\d+)\]$/u.exec(token)
  if(ipRange){
   const low=Number(ipRange[2]),high=Number(ipRange[3]),prefix=ipRange[1]!
   if(high<low||high>255||high-low>=64)return {pods,targets:[],invalid:true}
   const base=prefix
   for(let i=low;i<=high;i++){
    const candidate=base+String(i)
    if(isIP(candidate)!==4)return {pods,targets:[],invalid:true}
    targets.add(candidate)
   }
   continue
  }
  if(/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(token)&&isIP(token)!==4)return {pods,targets:[],invalid:true}
  const range=/^([a-z][a-z0-9.-]*)\[(\d+)-(\d+)\]$/i.exec(token)
  if(!range)targets.add(token)
  else{
   const low=Number(range[2]),high=Number(range[3])
   if(high<low||high>9999||high-low>=64)return {pods,targets:[],invalid:true}
   for(let i=low;i<=high;i++)targets.add(range[1]+String(i).padStart(range[2]!.length,'0'))
  }
 }
 const invalid=targets.size>64||pods.length>1||/[\[\]*]/.test(text.replace(/\[\d+-\d+\]/g,''))
 return {pods,targets:invalid?[]:[...targets],invalid}
}

export function discoveryDraftsIn(d:Sql,sessionId:string){
 assertAssistantDisplayIn(d,sessionId)
 return d.prepare(`SELECT t.id,t.requirements,t.revision,t.control_revision FROM tasks t
 JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
 WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status='waiting_user' AND t.status_reason='input_required'
 AND t.control_intent='run' AND json_extract(c.contract_json,'$.oneTimeDraft')=1
 AND NOT EXISTS(SELECT 1 FROM task_runs r WHERE r.task_id=t.id)
 ORDER BY t.updated_at DESC,t.id`).all(sessionId).map(r=>({id:String(r.id),requirements:String(r.requirements),revision:Number(r.revision),controlRevision:Number(r.control_revision),...discoveryScope(String(r.requirements))}))
}

export function discoveryTurn(text:string){
 if(text.length>512||/不要|不必|先别|暂不|别再|不想|无需|假如|如果|示例|解释|如何|怎么|计划|定时|[\n;；]|排除|除了|但不|跳过/.test(text))return
 if(/^(?:请|帮我)?取消(?:刚才的?|这个|该)?(?:POD\d+\s*)?(?:资产)?(?:发现|事项|任务|草案)?[吧。！!]?$/i.test(text.trim()))return 'cancel'
 if(/^(?:请|那你)?(?:继续(?:刚才的?|上次的?|这个)?(?:POD\d+\s*)?(?:资产)?(?:发现|事项|任务|那个)?|派发任务不就行了吗|你现在派发一个子智能体去调用MCP发现这些资产)[吧。？?!！]?$/i.test(text.trim()))return 'resume'
 if(/^(?:请)?(?:POD\d+\s*)?(?:发现范围|目标范围|范围|目标)?(?:调整为|改为|改成|目标是|目标为)/i.test(text)&&/\d/.test(text))return 'revise'
 // A statement that something is down/alarming is a fault report, never a request to discover.
 if(/(?:掉线|离线|失联|宕机|故障|异常|报错|失败|告警|重启|断开|不可用|坏了|挂了|不健康|高温|压测|排查|诊断|为什么|为何|怎么回事)/i.test(text))return
 if(/是什么|支持|能否|可以吗|怎么样|怎样|如何|进展|结果|情况|哪些|哪几台/.test(text))return
 if(!/这些|上述|刚才|刚刚|之前/.test(text)&&/发现|探查/.test(text)&&/节点|资产|设备|主机|pod\d+/i.test(text))return 'create'
}

export function draftDescription(text:string){
 const {pods,targets,invalid}=discoveryScope(text)
 const label=pods.join('、')||'一次性资产发现'
 if(invalid||!targets.length)return `${label}：请补充明确的主机名或数字范围，例如 p1c[0-9]。尚未扫描或纳管。`
 return `${label}：${targets.length} 个待核对目标：${targets.join('、')}。仅筹备一次性只读发现，尚未扫描或纳管。`
}

// After the first scan the task leaves the draft state (active/running, interrupted/run_failed).
// The persisted once plan still pins the exact same targets, so a failed attempt can be retried
// and its card can be re-read without inventing a new scope.
function discoveryDraftIn(d:Sql,session:string,taskId:string){
 const listed=discoveryDraftsIn(d,session).find(t=>t.id===taskId)
 if(listed)return listed
 const row=d.prepare(`SELECT t.id,t.requirements,t.revision,t.control_revision FROM tasks t
  JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
  WHERE ${assistantObjectScopeSql('task','t.id')} AND t.id=? AND t.control_intent='run'
   AND t.status IN ('active','waiting_user','interrupted')
   AND json_extract(c.contract_json,'$.oneTimeDraft')=1
   AND EXISTS(SELECT 1 FROM discovery_plans p JOIN discovery_scan_leases l ON l.plan_id=p.id
    WHERE p.id='once:'||t.id AND l.request_key LIKE 'once:%')`).get(session,taskId)
 if(!row)return
 return {id:String(row.id),requirements:String(row.requirements),revision:Number(row.revision),controlRevision:Number(row.control_revision),...discoveryScope(String(row.requirements))}
}

export function discoveryPreviewIn(d:Sql,session:string,taskId:string,connectionId?:string){
 const binding=assertAssistantDisplayIn(d,session)
 const draft=discoveryDraftIn(d,session,taskId)
 if(!draft||draft.invalid||!draft.targets.length||/带外|redfish|bmc|[\/\\:*@]/i.test(draft.requirements)||
   draft.targets.some(t=>isIP(t)!==4&&!/^[a-z][a-z0-9-]{0,61}\d$/i.test(t)))throw Error('discovery_scope_required')
 const rows=d.prepare(`SELECT c.id,c.name,c.revision FROM mcp_connections c JOIN mcp_connection_tools t ON c.id=t.connection_id
   WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.tool_name IN ('discover','task_status','task_stream')
  AND t.authorized=1 AND t.authorized_mode='read_only' AND t.authorized_digest=t.definition_digest AND t.schema_error IS NULL
  GROUP BY c.id HAVING count(*)=3 ORDER BY c.name,c.id`).all()
 // Multiple reviewed in-band connections are selectable; the first is the backward compatible default.
 const sources=rows.flatMap(source=>{
  if(!/^[-\p{L}\d_. ]{1,64}$/u.test(String(source.name)))return []
  const tools=d.prepare(`SELECT tool_name,definition_digest,authorization_epoch FROM mcp_connection_tools WHERE connection_id=? AND tool_name IN ('discover','task_status','task_stream') ORDER BY tool_name`).all(source.id!)
  if(tools.length!==3)return []
  const review={revision:Number(source.revision),discoverDigest:String(tools[0]!.definition_digest),statusDigest:String(tools[1]!.definition_digest),streamDigest:String(tools[2]!.definition_digest)}
  const digest=createHash('sha256').update(JSON.stringify([binding,draft,{id:source.id,name:source.name,revision:source.revision},tools,'inband_ssh'])).digest('hex')
  return [{connectionId:String(source.id),name:String(source.name),revision:Number(source.revision),review,epochs:tools.map(t=>Number(t.authorization_epoch)),digest}]
 })
 if(!sources.length)throw Error('discovery_source_required')
 const source=connectionId===undefined?sources[0]:sources.find(s=>s.connectionId===connectionId)
 if(!source)throw Error('discovery_source_required')
 return {digest:source.digest,review:source.review,epochs:source.epochs,bindingRevision:binding.revision,
  connectionId:source.connectionId,name:source.name,targets:draft.targets,pods:draft.pods,revision:draft.revision,sources}
}

/** Recompute the exact preview pinned by a card digest, whichever reviewed source it selected. */
export function discoveryPreviewByDigestIn(d:Sql,session:string,taskId:string,digest:string){
 const base=discoveryPreviewIn(d,session,taskId)
 if(base.digest===digest)return base
 for(const source of base.sources){
  if(source.digest===digest)return discoveryPreviewIn(d,session,taskId,source.connectionId)
 }
 throw Error('discovery_preview_stale')
}
