import {createHash} from 'node:crypto'
import type {Sql} from './db.ts'
import {assertAssistantDisplayIn,assistantObjectScopeSql} from './assistant-identity.ts'

// Drafts are not execution scopes. Never expand a model-supplied target list.
export function discoveryScope(text:string){
 const pods=[...new Set(Array.from(text.matchAll(/pod\d+/gi),m=>m[0].toUpperCase()))]
 const targets=new Set<string>()
 const tokens=text.match(/[a-z][a-z0-9.-]*\[\d+-\d+\]|[a-z][a-z0-9.-]*\d/gi)??[]
 for(const token of tokens){
  if(/^pod\d+$/i.test(token))continue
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
 if(!/这些|上述|刚才|刚刚|之前/.test(text)&&/发现|探查/.test(text)&&/节点|资产|设备|主机|pod\d+/i.test(text)&&!/是什么|支持|能否|可以吗/.test(text))return 'create'
}

export function draftDescription(text:string){
 const {pods,targets,invalid}=discoveryScope(text)
 const label=pods.join('、')||'一次性资产发现'
 if(invalid||!targets.length)return `${label}：请补充明确的主机名或数字范围，例如 p1c[0-9]。尚未扫描或纳管。`
 return `${label}：${targets.length} 个待核对目标：${targets.join('、')}。仅筹备一次性只读发现，尚未扫描或纳管。`
}

export function discoveryPreviewIn(d:Sql,session:string,taskId:string){
 const binding=assertAssistantDisplayIn(d,session)
 const draft=discoveryDraftsIn(d,session).find(t=>t.id===taskId)
 if(!draft||draft.invalid||!draft.targets.length||/带外|redfish|bmc|[\/\:*@]|\d+\.\d+\./i.test(draft.requirements)||draft.targets.some(t=>!/^[a-z][a-z0-9-]{0,61}\d$/i.test(t)))throw Error('discovery_scope_required')
 const sources=d.prepare(`SELECT c.id,c.name,c.revision FROM mcp_connections c JOIN mcp_connection_tools t ON c.id=t.connection_id
  WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.tool_name IN ('discover','task_status','task_stream')
  AND t.authorized=1 AND t.authorized_mode='read_only' AND t.authorized_digest=t.definition_digest AND t.schema_error IS NULL
  GROUP BY c.id HAVING count(*)=3`).all()
 const source=sources[0]
 if(!source||sources.length!==1||!/^[-\p{L}\d_. ]{1,64}$/u.test(String(source.name)))throw Error('discovery_source_required')
 const tools=d.prepare(`SELECT tool_name,definition_digest,authorization_epoch FROM mcp_connection_tools WHERE connection_id=? AND tool_name IN ('discover','task_status','task_stream') ORDER BY tool_name`).all(source.id!)
 const review={revision:Number(source.revision),discoverDigest:String(tools[0]!.definition_digest),statusDigest:String(tools[1]!.definition_digest),streamDigest:String(tools[2]!.definition_digest)}
 const digest=createHash('sha256').update(JSON.stringify([binding,draft,source,tools,'inband_ssh'])).digest('hex')
 return {digest,review,epochs:tools.map(t=>Number(t.authorization_epoch)),bindingRevision:binding.revision,connectionId:String(source.id),name:String(source.name),targets:draft.targets,pods:draft.pods,revision:draft.revision}
}
