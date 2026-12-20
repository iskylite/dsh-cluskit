import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import type {Sql} from './db.ts'
import {assertAssistantDisplayIn,assistantObjectScopeSql} from './assistant-identity.ts'
import {DISCOVERY_MAX_TARGETS} from './limits.ts'
import {foldNodeset,unfoldNodeset} from './nodeset.ts'

// Drafts are not execution scopes. Supports full Cluskit comma/range nodeset syntax
// such as p[2,6,7]c[0-9] and p[1-250]c[0-9] up to DISCOVERY_MAX_TARGETS.
export function discoveryScope(text:string){
 const pods=new Set<string>(Array.from(text.matchAll(/pod\d+/gi),m=>m[0].toUpperCase()))
 const targets=new Set<string>()
 let invalid=false
 // IPv4 literals and last-octet ranges (e.g. 10.0.0.[1-254])
 const tokens=text.match(/(?<![\d.])(?:\d{1,3}\.){3}\[\d+(?:[,-]\d+)*\]|(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\.?\d)|[a-z][a-z0-9._-]*(?:\[[0-9,-]+\][a-z0-9._-]*)+|[a-z][a-z0-9.-]*\d/gi)??[]
 for(const token of tokens){
  if(/^pod\d+$/i.test(token))continue
  if(/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(token)){
   if(isIP(token)!==4){invalid=true;break}
   targets.add(token)
   continue
  }
  const ipRange=/^((?:\d{1,3}\.){3})\[([0-9,-]+)\]$/u.exec(token)
  if(ipRange){
   try{
    const expanded=unfoldNodeset(token,DISCOVERY_MAX_TARGETS)
    for(const ip of expanded){
     if(isIP(ip)!==4){invalid=true;break}
     targets.add(ip)
    }
   }catch{invalid=true}
   if(invalid)break
   continue
  }
  if(token.includes('[')&&token.includes(']')){
   try{
    const expanded=unfoldNodeset(token,DISCOVERY_MAX_TARGETS)
    for(const name of expanded){
     targets.add(name)
     const pm=name.match(/^p(\d+)c\d+$/i)
     if(pm)pods.add('POD'+pm[1])
    }
   }catch{invalid=true}
   if(invalid)break
   continue
  }
  targets.add(token)
 }
 if(targets.size>DISCOVERY_MAX_TARGETS)invalid=true
 if(/[\[\]*]/.test(text.replace(/\[[0-9,-]+\]/g,'')))invalid=true
 return {pods:[...pods],targets:invalid?[]:[...targets],invalid}
}

export function resolveDiscoveryScope(text:string,explicitTargets?:readonly string[]){
 const normalized=Array.isArray(explicitTargets)?explicitTargets.map(t=>typeof t==='string'?t.trim():'').filter(Boolean):[]
 if(!normalized.length)return discoveryScope(text)
 const pods=new Set<string>(Array.from(text.matchAll(/pod\d+/gi),m=>m[0].toUpperCase()))
 const targets=new Set<string>()
 let invalid=false
 for(const token of normalized){
  if(/^pod\d+$/i.test(token)){pods.add(token.toUpperCase());continue}
  if(/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(token)){
   if(isIP(token)!==4){invalid=true;break}
   targets.add(token)
   continue
  }
  if(/^(?:\d{1,3}\.){3}\[[0-9,-]+\]$/u.test(token)){
   try{
    const expanded=unfoldNodeset(token,DISCOVERY_MAX_TARGETS)
    for(const ip of expanded){
     if(isIP(ip)!==4){invalid=true;break}
     targets.add(ip)
    }
   }catch{invalid=true}
   if(invalid)break
   continue
  }
  if(token.includes('[')&&token.includes(']')){
   if(!/^[a-z][a-z0-9._-]*(?:\[[0-9,-]+\][a-z0-9._-]*)+$/iu.test(token)){invalid=true;break}
   try{
    const expanded=unfoldNodeset(token,DISCOVERY_MAX_TARGETS)
    for(const name of expanded){
     targets.add(name)
     const pm=name.match(/^p(\d+)c\d+$/i)
     if(pm)pods.add('POD'+pm[1])
    }
   }catch{invalid=true}
   if(invalid)break
   continue
  }
  if(!/^[a-z][a-z0-9._-]*\d$/iu.test(token)){invalid=true;break}
  targets.add(token)
  const pm=token.match(/^p(\d+)c\d+$/i)
  if(pm)pods.add('POD'+pm[1])
 }
 if(targets.size>DISCOVERY_MAX_TARGETS)invalid=true
 return {pods:[...pods],targets:invalid?[]:[...targets],invalid,explicit:true}
}

function explicitTargetsFromContract(contractJson:unknown):string[]|undefined{
 if(typeof contractJson!=='string'||!contractJson)return undefined
 try{
  const parsed=JSON.parse(contractJson) as {targets?:unknown}
  if(!Array.isArray(parsed.targets))return undefined
  const items=parsed.targets.filter((x):x is string=>typeof x==='string'&&x.trim().length>0).map(x=>x.trim())
  return items.length?items:undefined
 }catch{return undefined}
}

export function discoveryDraftsIn(d:Sql,sessionId:string){
 assertAssistantDisplayIn(d,sessionId)
 return d.prepare(`SELECT t.id,t.requirements,t.revision,t.control_revision,c.contract_json FROM tasks t
 JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
 WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status='waiting_user' AND t.status_reason='input_required'
 AND t.control_intent='run' AND json_extract(c.contract_json,'$.oneTimeDraft')=1
 AND NOT EXISTS(SELECT 1 FROM task_runs r WHERE r.task_id=t.id)
 ORDER BY t.updated_at DESC,t.id`).all(sessionId).map(r=>{
  const requirements=String(r.requirements)
  const explicitTargets=explicitTargetsFromContract(r.contract_json)
  return {id:String(r.id),requirements,revision:Number(r.revision),controlRevision:Number(r.control_revision),...resolveDiscoveryScope(requirements,explicitTargets),...(explicitTargets?{explicitTargets}:{})}
 })
}

export function discoveryTurn(text:string){
 if(text.length>512||/不要|不必|先别|暂不|别再|不想|无需|假如|如果|示例|解释|如何|怎么|计划|定时|[\n;；]|排除|除了|但不|跳过/.test(text))return
 if(/^(?:请|帮我)?取消(?:刚才的?|这个|该)?(?:POD\d+\s*)?(?:资产)?(?:发现|事项|任务|草案)?[吧。！!]?$/i.test(text.trim()))return 'cancel'
 if(/^(?:请|那你)?(?:继续(?:刚才的?|上次的?|这个)?(?:POD\d+\s*)?(?:资产)?(?:发现|事项|任务|那个)?|派发任务不就行了吗|你现在派发一个子智能体去调用MCP发现这些资产)[吧。？?!！]?$/i.test(text.trim()))return 'resume'
 if(/^(?:请)?(?:POD\d+\s*)?(?:发现范围|目标范围|范围|目标)?(?:调整为|改为|改成|目标是|目标为)/i.test(text)&&/\d/.test(text))return 'revise'
 // A statement that something is down/alarming is a fault report, never a request to discover.
 if(/(?:掉线|离线|失联|宕机|故障|异常|报错|失败|告警|重启|断开|不可用|坏了|挂了|不健康|高温|压测|排查|诊断|为什么|为何|怎么回事)/i.test(text))return
 if(/是什么|支持|能否|可以吗|怎么样|怎样|如何|进展|结果|情况|哪些|哪几台/.test(text))return
 if(!/这些|上述|刚才|刚刚|之前/.test(text)&&/发现|探查/.test(text)){
  const scope=discoveryScope(text)
  if(/节点|资产|设备|主机|pod\d+|纳管/i.test(text)||(!scope.invalid&&(scope.targets.length>0||scope.pods.length>0)))return 'create'
 }
}

export function draftDescription(text:string,explicitTargets?:readonly string[]){
 const {pods,targets,invalid}=resolveDiscoveryScope(text,explicitTargets)
 const label=pods.join('、')||'一次性资产发现'
 if(invalid||!targets.length)return `${label}：请补充明确的主机名或数字范围，例如 p1c[0-9]。尚未扫描或纳管。`
 const targetText=targets.length>32?foldNodeset(targets):targets.join('、')
 return `${label}：${targets.length} 个待核对目标：${targetText}。仅筹备一次性只读发现，尚未扫描或纳管。`
}

// After the first scan the task leaves the draft state (active/running, interrupted/run_failed).
// The persisted once plan still pins the exact same targets, so a failed attempt can be retried
// and its card can be re-read without inventing a new scope.
function discoveryDraftIn(d:Sql,session:string,taskId:string){
 const listed=discoveryDraftsIn(d,session).find(t=>t.id===taskId)
 if(listed)return listed
 const row=d.prepare(`SELECT t.id,t.requirements,t.revision,t.control_revision,c.contract_json FROM tasks t
  JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
  WHERE ${assistantObjectScopeSql('task','t.id')} AND t.id=? AND t.control_intent='run'
   AND t.status IN ('active','waiting_user','interrupted')
   AND json_extract(c.contract_json,'$.oneTimeDraft') IN (1,true)`).get(session,taskId)
 if(!row)return
 const requirements=String(row.requirements)
 const explicitTargets=explicitTargetsFromContract(row.contract_json)
 return {id:String(row.id),requirements,revision:Number(row.revision),controlRevision:Number(row.control_revision),...resolveDiscoveryScope(requirements,explicitTargets),...(explicitTargets?{explicitTargets}:{})}
}

export function discoveryPreviewIn(d:Sql,session:string,taskId:string,connectionId?:string,overrideTargets?:readonly string[]){
 const binding=assertAssistantDisplayIn(d,session)
 const baseDraft=discoveryDraftIn(d,session,taskId)
 const draft=baseDraft&&overrideTargets?.length?{...baseDraft,...resolveDiscoveryScope(baseDraft.requirements,overrideTargets),explicitTargets:[...overrideTargets]}:baseDraft
 if(!draft||draft.invalid||!draft.targets.length||(!draft.explicitTargets?.length&&/[\\*]/i.test(draft.requirements))||
   draft.targets.some(t=>isIP(t)!==4&&!/^[a-z][a-z0-9-]{0,61}\d$/i.test(t)))throw Error('discovery_scope_required')
 const rows=d.prepare(`SELECT c.id,c.name,c.display_name,c.public_slug,c.revision FROM mcp_connections c JOIN mcp_connection_tools t ON c.id=t.connection_id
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
  const displayName=typeof source.display_name==='string'&&source.display_name.trim()?source.display_name.trim():null
  const publicSlug=typeof source.public_slug==='string'&&source.public_slug.trim()?source.public_slug.trim():null
  return [{connectionId:String(source.id),name:String(source.name),displayName,publicSlug,revision:Number(source.revision),review,epochs:tools.map(t=>Number(t.authorization_epoch)),digest}]
 })
 if(!sources.length)throw Error('discovery_source_required')
 const rawSelector=typeof connectionId==='string'?connectionId.trim():undefined
 const normSelector=rawSelector?.toLowerCase()
 const source=rawSelector===undefined||!rawSelector?sources[0]:sources.find(s=>
  s.connectionId===rawSelector||s.name===rawSelector||s.displayName===rawSelector||s.publicSlug===rawSelector||
  s.connectionId.toLowerCase()===normSelector||s.name.toLowerCase()===normSelector||
  (s.displayName!==null&&s.displayName.toLowerCase()===normSelector)||
  (s.publicSlug!==null&&s.publicSlug.toLowerCase()===normSelector))
 if(!source)throw Error('discovery_source_required')
 return {digest:source.digest,review:source.review,epochs:source.epochs,bindingRevision:binding.revision,
  connectionId:source.connectionId,name:source.name,targets:draft.targets,pods:draft.pods,revision:draft.revision,sources}
}

/** Recompute the exact preview pinned by a card digest, whichever reviewed source it selected. */
export function discoveryPreviewByDigestIn(d:Sql,session:string,taskId:string,digest:string,overrideTargets?:readonly string[]){
 const base=discoveryPreviewIn(d,session,taskId,undefined,overrideTargets)
 if(base.digest===digest)return base
 for(const source of base.sources){
  if(source.digest===digest)return discoveryPreviewIn(d,session,taskId,source.connectionId,overrideTargets)
 }
 throw Error('discovery_preview_stale')
}
