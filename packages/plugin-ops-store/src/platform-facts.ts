import type {Sql} from './db.ts'
import {assertAssistantDisplayIn} from './assistant-identity.ts'

export interface McpToolFact {name:string;description:string;domain:string;domainSource:string;sharedBase:boolean;readonly:boolean;confirmed:boolean;authorized:boolean;valid:boolean;schemaChangedSinceManual:boolean}
export interface McpConnectionFact {name:string;health:string;enabled:boolean;adapterProfile:string;clusterScope:string;lastHandshake:number|null;registered:number;authorized:number;readonly:number;confirmed:number;available:number;verified:'unknown';domains:string[];domainTags:string[];tools:McpToolFact[]}
export interface AssetFact {name:string;kind:string;objectRef:string;lifecycle:string;health:string;inbandIp:string|null;outbandIp:string|null;model:string|null;assetRole:string|null;superpodProduct:string|null;cpu:string|null;memoryKiB:number|null;kernel:string|null;serial:string|null;uuid:string|null;macs:string[];template:string|null;source:string;latestChannel:string|null;sampledAt:number|null;healthSampledAt:number|null}
export interface AssetFactSummary {lifecycle:Record<string,number>;health:Record<string,number>;missingOutband:number}
export interface AssetFactResult {query:string;matched:boolean;ambiguous:boolean;expanded:boolean;rows:AssetFact[];totalCount?:number;summary?:AssetFactSummary}

const connectionHealth=(c:Record<string,unknown>,now:number)=>{
 const enabled=Number(c.enabled)===1,last=typeof c.last_handshake_at==='number'?c.last_handshake_at:null
 return !enabled?'disabled':last===null?'unknown':c.handshake_state!=='healthy'?'degraded':now-last>86400000?'stale':'healthy'
}
export function platformFactsIn(d:Sql,sessionId:string,now=Date.now()){
 assertAssistantDisplayIn(d,sessionId)
 const conns=d.prepare(`SELECT c.id,c.name,c.display_name,c.enabled,c.handshake_state,c.last_handshake_at,c.adapter_profile,c.cluster_scope,
  count(t.tool_name) registered,
  coalesce(sum(CASE WHEN t.valid=1 THEN 1 ELSE 0 END),0) valid_count,
  coalesce(sum(CASE WHEN t.valid=1 AND t.authorized_mode='read_only' THEN 1 ELSE 0 END),0) readonly,
  coalesce(sum(CASE WHEN t.valid=1 AND t.authorized_mode='confirmed' THEN 1 ELSE 0 END),0) confirmed,
  group_concat(CASE WHEN t.valid=1 THEN t.tool_name END) tools
  FROM mcp_connections c LEFT JOIN (SELECT *,authorized=1 AND authorized_digest=definition_digest AND schema_error IS NULL AS valid FROM mcp_connection_tools) t ON c.id=t.connection_id
  GROUP BY c.id ORDER BY coalesce(c.display_name,c.name),c.id`).all()
 const toolRows=d.prepare(`SELECT connection_id,tool_name,description,domain_tag,domain_source,shared_base,read_only_hint,destructive_hint,authorized_mode,
  authorized=1 AND authorized_digest=definition_digest AND schema_error IS NULL AS valid,schema_changed_since_manual
  FROM mcp_connection_tools ORDER BY connection_id,tool_name`).all()
 const byConnection=new Map<string,McpToolFact[]>()
 for(const t of toolRows){
  const id=String(t.connection_id),name=String(t.tool_name)
  const description=String(t.description??'').replace(/[\u0000-\u001f\u007f]+/gu,' ').trim().slice(0,160)
  const fact:McpToolFact={name,description,domain:String(t.domain_tag??'general'),domainSource:String(t.domain_source??'unclassified'),sharedBase:Number(t.shared_base)===1,
   readonly:t.read_only_hint===1&&t.destructive_hint!==1,confirmed:t.authorized_mode==='confirmed',authorized:Number(t.valid)===1,valid:Number(t.valid)===1,schemaChangedSinceManual:Number(t.schema_changed_since_manual)===1}
  const list=byConnection.get(id);if(list)list.push(fact);else byConnection.set(id,[fact])
 }
 const connections:McpConnectionFact[]=conns.map(c=>{
  const id=String(c.id),tools=byConnection.get(id)??[]
  const valid=tools.filter(t=>t.valid)
  const names=valid.map(t=>t.name)
  const legacy=['discover','bench','config','clusops','runc','task','skill'].filter(k=>names.some(t=>t===k||t.startsWith(k+'_')))
  const domainTags=[...new Set(valid.map(t=>t.domain).filter(x=>x!=='general'&&x!=='unclassified'))]
  const health=connectionHealth(c,now),authorized=Number(c.readonly)+Number(c.confirmed)
  return {name:/^[\p{L}\d_. -]{1,64}$/u.test(String(c.display_name??c.name))?String(c.display_name??c.name):'已隐藏名称',health,enabled:Number(c.enabled)===1,
   adapterProfile:String(c.adapter_profile??'generic'),clusterScope:String(c.cluster_scope??'default'),lastHandshake:typeof c.last_handshake_at==='number'?c.last_handshake_at:null,
   registered:Number(c.registered),authorized,readonly:Number(c.readonly),confirmed:Number(c.confirmed),available:health==='healthy'?authorized:0,verified:'unknown' as const,domains:legacy,domainTags,tools}
 })
 const counts=d.prepare(`SELECT (SELECT count(*) FROM ops_assets) assets,(SELECT count(*) FROM discovery_plans WHERE id NOT LIKE 'once:%') plans,(SELECT count(*) FROM discovery_plans WHERE enabled=1) enabledPlans,(SELECT count(*) FROM debug_bundle_templates WHERE status='published') publishedTemplates`).get()!
 return {source:'统一资源台账',version:1,asOf:now,connections,assets:Number(counts.assets),plans:Number(counts.plans),enabledPlans:Number(counts.enabledPlans),publishedTemplates:Number(counts.publishedTemplates)}
}

/**
 * Slim summary view for Worker context injection: omits full per-tool definitions/descriptions
 * unless explicitly requested (or narrowed by connectionName / domain).
 */
export function platformFactsSummaryIn(
 d:Sql,
 sessionId:string,
 opts:{includeTools?:boolean;connectionName?:string;domain?:string;now?:number}={},
){
 const full=platformFactsIn(d,sessionId,opts.now??Date.now())
 const connFilter=opts.connectionName?.trim().toLowerCase()
 const domainFilter=opts.domain?.trim().toLowerCase()
 const expandDetails=opts.includeTools===true||Boolean(connFilter)||Boolean(domainFilter)
 const connections=full.connections
  .filter(c=>!connFilter||c.name.toLowerCase().includes(connFilter))
  .map(c=>{
   const matchingTools=domainFilter?c.tools.filter(t=>t.domain.toLowerCase()===domainFilter||t.name.toLowerCase()===domainFilter||t.name.toLowerCase().startsWith(domainFilter+'_')):c.tools
   const base={
    name:c.name,health:c.health,enabled:c.enabled,adapterProfile:c.adapterProfile,clusterScope:c.clusterScope,
    lastHandshake:c.lastHandshake,registered:c.registered,authorized:c.authorized,readonly:c.readonly,
    confirmed:c.confirmed,available:c.available,verified:c.verified,domains:c.domains,domainTags:c.domainTags,
    toolNames:matchingTools.filter(t=>t.valid).map(t=>t.name),
   }
   return expandDetails?{...base,tools:matchingTools}:base
  })
 return {
  source:full.source,version:full.version,asOf:full.asOf,connections,
  assets:full.assets,plans:full.plans,enabledPlans:full.enabledPlans,publishedTemplates:full.publishedTemplates,
  detailed:expandDetails,
 }
}

export function platformQuestion(text:string){
 if(!/mcp|能力域|工具目录|工具清单/i.test(text))return false
 if(!/接入|连接|授权|工具|能力域|目录|清单|健康状态|数量|服务/.test(text))return false
 if(!/什么|啥|多少|哪些|如何|怎样|怎么样|吗|[?？]|查一下|查看|看下|看看|列出|情况|清单|目录/.test(text))return false
 return !/派|委托|调查|智能体|任务|worker|执行|修改|删除|取消|发现|纳管|调用|关闭|启用|配置|并且|然后|[；;\n]/i.test(text)
}

const healthLabels:Record<string,string>={healthy:'健康',disabled:'已禁用',unknown:'未核实',stale:'上次检查已过期',degraded:'连接异常'}
export function platformAnswer(f:ReturnType<typeof platformFactsIn>){
 return [`已登记 ${f.connections.length} 个 MCP 连接。`,...f.connections.map(c=>{
  const names=c.tools.filter(t=>t.valid).map(t=>t.name)
  const domains=c.domainTags.length?c.domainTags:c.domains
  return `${c.name}（${healthLabels[c.health]??c.health}）：已授权 ${c.authorized} 个工具，其中 ${c.readonly} 个只读、${c.confirmed} 个需确认。`+(domains.length?`能力域：${domains.join('、')}。`:'')+(names.length?`工具：${names.slice(0,24).join('、')}${names.length>24?' 等 '+names.length+' 个':''}。`:'')
 }),`已纳管 ${f.assets} 个资产，现有 ${f.plans} 个发现计划。`].join('\n')
}

const MAX_CATALOG_ROWS=40
export function platformCatalogAnswer(f:ReturnType<typeof platformFactsIn>,query=''){
 const q=query.trim().toLowerCase()
 const rows=f.connections.flatMap(c=>c.tools.filter(t=>t.valid).filter(t=>!q||c.name.toLowerCase().includes(q)||t.name.toLowerCase().includes(q)||t.domain.toLowerCase().includes(q)||t.description.toLowerCase().includes(q)).map(t=>({connection:c.name,health:c.health,tool:t.name,domain:t.domain,mode:t.confirmed?'需确认':t.readonly?'只读':'已授权',shared:t.sharedBase?'是':'—',description:t.description})))
 const lines=[`已登记 ${f.connections.length} 个 MCP 连接：${f.connections.map(c=>`${c.name}（${healthLabels[c.health]??c.health}）`).join('、')||'无'}。`]
 if(!rows.length)lines.push(q?`未找到与「${query.trim()}」匹配的已授权工具。`:'当前没有已授权的 MCP 工具。')
 else{
  if(rows.length>MAX_CATALOG_ROWS){
   const byDomain:Record<string,number>={}
   for(const r of rows)byDomain[r.domain]=(byDomain[r.domain]??0)+1
   const domainSummary=Object.entries(byDomain).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k} ${v}`).join('、')
   lines.push(`共匹配 ${rows.length} 个已授权工具（按域：${domainSummary}），以下仅展示前 ${MAX_CATALOG_ROWS} 个；可传入连接名或域关键词缩小范围。`)
  }
  const shown=rows.slice(0,MAX_CATALOG_ROWS)
  lines.push('| 连接 | 工具 | 域 | 模式 | 全域标配 | 说明 |','| --- | --- | --- | --- | --- | --- |',...shown.map(r=>`| ${r.connection.replace(/\|/gu,'／')} | ${r.tool} | ${r.domain} | ${r.mode} | ${r.shared} | ${(r.description||'—').replace(/\|/gu,'／').replace(/\n/gu,' ')} |`))
  if(rows.length>MAX_CATALOG_ROWS)lines.push(`（其余 ${rows.length-MAX_CATALOG_ROWS} 个工具已省略，请按连接名、工具名或能力域过滤后查看。）`)
 }
 lines.push(`已纳管 ${f.assets} 个资产，现有 ${f.plans} 个发现计划。以上均为本地目录，未调用远端。`)
 return lines.join('\n')
}

// A rack/node identifier is not a reference to a historical task.
export function assetQuestion(text:string,previous=''){
 const ids=(s:string)=>[...new Set(s.toLowerCase().match(/(?<![a-z0-9_])p\d+[cs]\d+(?![a-z0-9_])/g))]
 const correction=/我问|我只是|我说的是|不是问|只想知道|只问|答非所问|搞错|问的是|不是让你/.test(text)
 const clean=text.replace(/(?:不是让你|不要|不用|别)(?:再)?(?:执行|创建|启动|继续|重启|扫描|纳管|跑)(?:任务)?/g,'').replace(/不是问(?:历史)?任务/g,'')
 if(/执行|创建|启动|暂停|停止|取消|继续|重启|扫描|(?:请|帮我|开始|执行)纳管|下发|变更|修改|删除|压测|跑一下|配置到|确认执行/.test(clean)||(!correction&&/任务|工单|进度/.test(text)))return
 if(!correction&&text.replace(/目前|当前|现在|请|帮我|麻烦|一下|查看|查询|查|看|了解|告诉我|给我|台账|里|中|的|资产|设备|节点|服务器|机柜|基本|硬件|系统|健康|在线|离线|状态|详情|信息|资料|概况|情况|介绍|都有|有|什么|哪些|如何|怎样|怎么样|吗|呢|p\d+[cs]\d+|[\s，,。?？]/gi,''))return
 if(/连接|DCU|GPU|固件|BIOS|BMC|带外|实时|登录|升级|重装|关机|开机|发现|告警|日志|性能|巡检|修复|授权|部署|调试|绑定|迁移|下线|上线/i.test(clean))return
 const keys=ids(text)
 if(!keys.length&&correction&&/资产|设备|节点|服务器|机柜|状态|信息/.test(text))keys.push(...ids(previous))
 if(keys.length!==1||!(correction||/查|看|了解|告诉|给我|资产|什么|哪|吗|呢|如何|怎样|怎么样|状态|详情|信息|介绍|是否|有没有|[?？]/.test(text)))return
 return keys[0]
}

function payloadOf(raw:unknown):Record<string,unknown>{
 if(typeof raw!=='string')return {}
 try{const value=JSON.parse(raw);return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{} }catch{return {}}
}
const textOf=(value:unknown,max=120)=>{const s=typeof value==='string'?value.trim().replace(/[\u0000-\u001f\u007f]+/gu,' '):'';return s?s.slice(0,max):null}
const listOf=(value:unknown)=>Array.isArray(value)?value.filter((x):x is string=>typeof x==='string'):[]
function latestObservation(d:Sql,objectRef:string,channel:'inband_ssh'|'outband_redfish'){
 return d.prepare(`SELECT observation_id,channel,sampled_at,received_at,payload_json FROM discovery_observations WHERE object_ref=? AND channel=? AND json_valid(payload_json) ORDER BY sampled_at DESC,rowid DESC LIMIT 1`).get(objectRef,channel)
}
function assetFactIn(d:Sql,row:Record<string,unknown>):AssetFact{
 const ref=String(row.object_ref)
 const inband=latestObservation(d,ref,'inband_ssh'),outband=latestObservation(d,ref,'outband_redfish')
 const pi=payloadOf(inband?.payload_json),po=payloadOf(outband?.payload_json)
 const di=(pi.details&&typeof pi.details==='object'?pi.details:{}) as Record<string,unknown>
 const dout=(po.details&&typeof po.details==='object'?po.details:{}) as Record<string,unknown>
 const attrs=payloadOf(row.attributes_json)
 const inbandIp=textOf(pi.address,64),outbandIp=textOf(po.address,64)??textOf(di.bmcAddress,64)??textOf(attrs.bmcAddress,64)
 const model=textOf(di.model)??textOf(dout.model)??textOf(attrs.model)
 const assetRole=textOf(row.asset_role,64)??textOf(di.nodeType,64)??textOf(attrs.nodeType,64)
 const superpodProduct=textOf(di.superpodProduct,64)??textOf(attrs.superpodProduct,64)
 const memory=(typeof di.memoryKiB==='number'&&Number.isFinite(di.memoryKiB)?di.memoryKiB:typeof dout.memoryKiB==='number'&&Number.isFinite(dout.memoryKiB)?dout.memoryKiB:null)
 const macs=[...new Set([...listOf(pi.macs),...listOf(po.macs)].filter(x=>/^[0-9a-f:]{17}$/iu.test(x)))].slice(0,8)
 const templateRow=d.prepare('SELECT t.name,t.version FROM asset_debug_bindings b JOIN debug_bundle_templates t ON t.template_id=b.template_id AND t.version=b.template_version WHERE b.object_ref=?').get(ref)
 const sampled=[inband,outband].filter(Boolean).map(x=>Number(x!.sampled_at)).filter(n=>Number.isFinite(n)&&n>0)
 const latestChannel=inband&&(!outband||Number(inband.sampled_at)>=Number(outband.sampled_at))?'inband_ssh':outband?'outband_redfish':null
 const mode=String(row.source_mode??'discovered')==='manual'?'手工登记':'发现'
 const channelLabel=latestChannel==='inband_ssh'?'带内采集':latestChannel==='outband_redfish'?'带外采集':''
 return {name:String(row.display_name??row.object_ref??''),kind:String(row.kind??'node'),objectRef:ref,lifecycle:String(row.lifecycle_state??'unknown'),health:String(row.health_state??'unknown'),
  inbandIp,outbandIp,model,assetRole,superpodProduct,cpu:textOf(di.cpu)??textOf(dout.cpu),memoryKiB:memory,kernel:textOf(di.kernel)??textOf(dout.kernel)??textOf(pi.kernel)??textOf(po.kernel),serial:textOf(pi.serial)??textOf(po.serial),uuid:textOf(pi.uuid)??textOf(po.uuid),macs,
  template:templateRow?`${String(templateRow.name)} v${String(templateRow.version)}`:null,source:mode+(channelLabel?' · '+channelLabel:''),latestChannel,
  sampledAt:sampled.length?Math.max(...sampled):null,healthSampledAt:typeof row.health_sampled_at==='number'?row.health_sampled_at:null}
}
const escapeCell=(v:unknown)=>String(v??'—').replace(/\|/gu,'／').replace(/[\r\n]+/gu,' ').slice(0,200)||'—'
const kindLabels:Record<string,string>={cluster:'集群',pod:'机舱',rack:'机柜',node:'节点',accelerator:'加速器',switch:'交换机'}
const lifecycleLabels:Record<string,string>={pending_admission:'待纳管',pending_review:'待审核',pending_identity:'待识别',pending_debug:'待调试',debugging:'调试中',pending_delivery:'待交付',in_service:'在役',maintenance:'维护中',retired:'已退役'}
const healthStateLabels:Record<string,string>={healthy:'健康',degraded:'降级',unhealthy:'异常',unknown:'未知'}
const GENERIC_ASSET_LIST_RE=/^(?:(?:全部|所有|当前|已纳管|纳管){1,2}(?:节点|资产|主机|设备|台账|列表)?|节点列表|资产列表|节点|资产|all|nodes|assets|\*)$/iu
const ASSET_TABLE_AGGREGATE_THRESHOLD=20
const ASSET_TABLE_PREVIEW_ROWS=10
const hasOutbandSql=`(
 (json_valid(o.attributes_json) AND length(trim(coalesce(json_extract(o.attributes_json,'$.bmcAddress'),'')))>0)
 OR EXISTS(SELECT 1 FROM discovery_observations ob WHERE ob.object_ref=o.object_ref AND ob.channel='outband_redfish' AND json_valid(ob.payload_json) AND length(trim(coalesce(json_extract(ob.payload_json,'$.address'),'')))>0)
 OR EXISTS(SELECT 1 FROM discovery_observations ob WHERE ob.object_ref=o.object_ref AND ob.channel='inband_ssh' AND json_valid(ob.payload_json) AND length(trim(coalesce(json_extract(ob.payload_json,'$.details.bmcAddress'),'')))>0)
)`
function summarizeAssets(d:Sql,whereSql:string,params:readonly (string|number|null)[]=[],cteSql=''):{totalCount:number;summary:AssetFactSummary}{
 const lifecycle:Record<string,number>={},health:Record<string,number>={}
 let totalCount=0,missingOutband=0
 const lcRows=d.prepare(`${cteSql}SELECT coalesce(o.lifecycle_state,'unknown') k,count(*) n FROM ${whereSql} GROUP BY coalesce(o.lifecycle_state,'unknown')`).all(...params)
 for(const r of lcRows){const n=Number(r.n);lifecycle[String(r.k)]=n;totalCount+=n}
 const hRows=d.prepare(`${cteSql}SELECT coalesce(o.health_state,'unknown') k,count(*) n FROM ${whereSql} GROUP BY coalesce(o.health_state,'unknown')`).all(...params)
 for(const r of hRows){health[String(r.k)]=Number(r.n)}
 const missRow=d.prepare(`${cteSql}SELECT count(*) n FROM ${whereSql} AND NOT ${hasOutbandSql}`).get(...params)
 missingOutband=Number(missRow?.n??0)
 return {totalCount,summary:{lifecycle,health,missingOutband}}
}
export function assetFactsIn(d:Sql,sessionId:string,query:string):AssetFactResult{
 assertAssistantDisplayIn(d,sessionId)
 const q=query.trim().slice(0,200)
 if(!q||GENERIC_ASSET_LIST_RE.test(q)){
  const {totalCount,summary}=summarizeAssets(d,`ops_assets o WHERE o.kind IN ('node','cluster','pod','rack','switch','accelerator')`)
  const allRows=d.prepare(`SELECT o.* FROM ops_assets o WHERE o.kind IN ('node','cluster','pod','rack','switch','accelerator') ORDER BY CASE o.kind WHEN 'node' THEN 0 WHEN 'pod' THEN 1 WHEN 'rack' THEN 2 WHEN 'cluster' THEN 3 ELSE 4 END, o.display_name, o.object_ref LIMIT 100`).all()
  return {query:q||'全部',matched:totalCount>0,ambiguous:false,expanded:true,rows:allRows.map(r=>assetFactIn(d,r)),totalCount,summary}
 }
 const lower=q.toLowerCase()
 let matches=d.prepare(`SELECT DISTINCT o.* FROM ops_assets o WHERE lower(o.display_name)=? OR lower(o.object_ref)=? OR lower(coalesce(o.physical_key,''))=? ORDER BY o.object_ref LIMIT 6`).all(lower,lower,lower)
 if(!matches.length)matches=d.prepare(`SELECT DISTINCT o.* FROM ops_assets o JOIN discovery_identity_aliases a ON a.object_ref=o.object_ref WHERE lower(a.alias_value)=? ORDER BY o.object_ref LIMIT 6`).all(lower)
 if(!matches.length)matches=d.prepare(`SELECT DISTINCT o.* FROM ops_assets o JOIN discovery_observations ob ON ob.object_ref=o.object_ref WHERE json_valid(ob.payload_json) AND (lower(json_extract(ob.payload_json,'$.address'))=? OR lower(json_extract(ob.payload_json,'$.hostname'))=?) ORDER BY o.object_ref LIMIT 6`).all(lower,lower)
 if(!matches.length)return {query:q,matched:false,ambiguous:false,expanded:false,rows:[],totalCount:0}
 if(matches.length>1)return {query:q,matched:true,ambiguous:true,expanded:false,rows:matches.slice(0,6).map(r=>assetFactIn(d,r)),totalCount:matches.length}
 const root=matches[0]!
 const isNode=String(root.kind)==='node'
 const cteSql=`WITH RECURSIVE members(ref) AS (SELECT child_ref FROM asset_topology_relations WHERE parent_ref=? AND relation_category='membership' UNION SELECT e.child_ref FROM asset_topology_relations e JOIN members m ON e.parent_ref=m.ref WHERE e.relation_category='membership') `
 const children=isNode?[]:d.prepare(`${cteSql}SELECT o.* FROM ops_assets o JOIN members m ON m.ref=o.object_ref WHERE o.kind IN ('node','switch','accelerator') ORDER BY o.display_name,o.object_ref LIMIT 100`).all(String(root.object_ref))
 if(children.length){
  const {totalCount,summary}=summarizeAssets(d,`ops_assets o JOIN members m ON m.ref=o.object_ref WHERE o.kind IN ('node','switch','accelerator')`,[String(root.object_ref)],cteSql)
  return {query:q,matched:true,ambiguous:false,expanded:true,rows:children.map(r=>assetFactIn(d,r)),totalCount,summary}
 }
 return {query:q,matched:true,ambiguous:false,expanded:false,rows:[assetFactIn(d,root)],totalCount:1}
}
function formatBreakdown(counts:Record<string,number>,labels:Record<string,string>){
 return Object.entries(counts).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${labels[k]??k} ${v}`).join('、')||'—'
}
export function formatAssetFactsTable(result:AssetFactResult){
 if(!result.rows.length)return ''
 const total=result.totalCount??result.rows.length
 const fmtTime=(n:number|null)=>n?new Date(n).toISOString():'—'
 const fmtMemory=(n:number|null)=>n&&n>0?`${(n/1048576).toFixed(1)} GiB`:'—'
 const fmtUuid=(s:string|null)=>s?s.replace(/-/gu,''):'—'
 const fmtMac=(m:string[])=>m.length?m.slice(0,4).join('、')+(m.length>4?` 等 ${m.length} 个`:''):'—'
 if(result.rows.length===1&&total===1){
  const r=result.rows[0]!
  const pairs:[string,string][]=[['名称',r.name],['类型',kindLabels[r.kind]??r.kind],['角色',r.assetRole??'—'],['型号',r.model??'—'],['超节点产品',r.superpodProduct??'—'],['生命周期',lifecycleLabels[r.lifecycle]??r.lifecycle],['健康',healthStateLabels[r.health]??r.health],['带内IP',r.inbandIp??'—'],['带外IP',r.outbandIp??'—'],['CPU',r.cpu??'—'],['内存',fmtMemory(r.memoryKiB)],['系统内核',r.kernel??'—'],['SN',r.serial??'—'],['UUID',fmtUuid(r.uuid)],['MAC',fmtMac(r.macs)],['绑定模板',r.template??'未绑定'],['来源',r.source],['最近采集时间',fmtTime(r.sampledAt)]]
  return ['| 字段 | 值 |','| --- | --- |',...pairs.map(([k,v])=>`| ${k} | ${escapeCell(v)} |`)].join('\n')
 }
 const header='| 节点 | 生命周期 | 健康 | 带内 IP | 带外 IP | CPU | 内存 | 系统内核 | 操作 |'
 const latest=result.rows.reduce((max,r)=>Math.max(max,r.sampledAt??0),0)
 const renderRow=(r:AssetFact)=>{
  const lifecycle=lifecycleLabels[r.lifecycle]??r.lifecycle
  const health=healthStateLabels[r.health]??r.health
  const inband=r.inbandIp??'—'
  const outband=r.outbandIp??'缺带外'
  const cpu=r.cpu??'—'
  const memory=fmtMemory(r.memoryKiB)
  const kernel=r.kernel??'—'
  const chip=`@${r.name}`
  return `| ${[chip,lifecycle,health,inband,outband,cpu,memory,kernel,'查看'].map(escapeCell).join(' | ')} |`
 }
 if(total>ASSET_TABLE_AGGREGATE_THRESHOLD){
  const summaryLines=[`共匹配 ${total} 个资产（本地统一资源台账，非实时）。`]
  if(result.summary){
   summaryLines.push(`- 生命周期：${formatBreakdown(result.summary.lifecycle,lifecycleLabels)}`)
   summaryLines.push(`- 健康状态：${formatBreakdown(result.summary.health,healthStateLabels)}`)
   summaryLines.push(`- 缺带外 IP：${result.summary.missingOutband} 台`)
  }
  const preview=result.rows.slice(0,ASSET_TABLE_PREVIEW_ROWS)
  summaryLines.push('',`以下预览前 ${preview.length} 条：`,header,'| --- | --- | --- | --- | --- | --- | --- | --- | --- |',...preview.map(renderRow),'',`共 ${total} 条（已聚合折叠展示前 ${preview.length} 条）· 来源：统一资源台账 · 最近采集：${fmtTime(latest||null)}`,'如需查看指定 POD/机柜/节点，请指定名称缩小范围；如需完整列表或批量核对，请直接发起任务交由后台执行。')
  return summaryLines.join('\n')
 }
 return [header,'| --- | --- | --- | --- | --- | --- | --- | --- | --- |',...result.rows.map(renderRow),'',`共 ${result.rows.length} 台 · 来源：统一资源台账 · 最近采集：${fmtTime(latest||null)}`].join('\n')
}
export function assetAnswerIn(d:Sql,sessionId:string,key:string){
 const result=assetFactsIn(d,sessionId,key)
 if(!result.matched||!result.rows.length)return `当前资产台账中未找到名称或编号为 ${key} 的资产。未进行远端探测。`
 if(result.ambiguous)return `资产台账中有多个 ${key} 匹配项，无法唯一定位。`
 const first=result.rows[0]!
 const summary=result.rows.length===1
  ? `资产台账：${key} 是${kindLabels[first.kind]??'资产'}，生命周期：${lifecycleLabels[first.lifecycle]??'未知'}，健康状态：${healthStateLabels[first.health]??'未知'}。`
  : `资产台账：${key} 下共 ${result.rows.length} 个节点。`
 return [summary,formatAssetFactsTable(result),'以上为统一资源台账（本地只读，非实时），未进行远端探测。'].join('\n')
}
export function assetStatusAnswerIn(d:Sql,sessionId:string,key:string){
 const result=assetFactsIn(d,sessionId,key)
 if(!result.matched||!result.rows.length)return `当前资产台账中未找到名称或编号为 ${key} 的资产。未进行远端探测。`
 if(result.ambiguous)return `资产台账中有多个 ${key} 匹配项，无法唯一定位是否在线。`
 const r=result.rows[0]!
 const at=r.sampledAt?new Date(r.sampledAt).toISOString():'—'
 return `本地台账没有 ${key} 的实时在线心跳：健康状态「${healthStateLabels[r.health]??'未知'}」，生命周期「${lifecycleLabels[r.lifecycle]??'未知'}」，最近采集时间 ${at}，因此无法确认现在是否在线（未进行远端探测）。`
}

