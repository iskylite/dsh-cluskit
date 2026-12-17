import type {Sql} from './db.ts'
import {assertAssistantDisplayIn} from './assistant-identity.ts'

export function platformFactsIn(d:Sql,sessionId:string,now=Date.now()){
 assertAssistantDisplayIn(d,sessionId)
 const connections=d.prepare(`SELECT c.name,c.enabled,c.handshake_state,c.last_handshake_at,
 count(t.tool_name) registered,count(iif(t.authorized_mode='read_only' AND t.valid,1,NULL)) readonly,
 count(iif(t.authorized_mode='confirmed' AND t.valid,1,NULL)) confirmed,
 group_concat(CASE WHEN t.valid THEN t.tool_name END) tools
 FROM mcp_connections c LEFT JOIN (SELECT *,authorized=1 AND authorized_digest=definition_digest AND schema_error IS NULL AS valid FROM mcp_connection_tools) t ON c.id=t.connection_id
 GROUP BY c.id ORDER BY c.name,c.id`).all().map(r=>{
  const health=!r.enabled?'disabled':!r.last_handshake_at?'unknown':r.handshake_state!=='healthy'?'degraded':now-Number(r.last_handshake_at)>86400000?'stale':'healthy'
  const tools=String(r.tools??'').split(',')
  const domains=['discover','bench','config','clusops','runc','task','skill'].filter(k=>tools.some(t=>t===k||t.startsWith(k+'_')))
  const authorized=Number(r.readonly)+Number(r.confirmed)
  return {name:/^[\p{L}\d_. -]{1,64}$/u.test(String(r.name))?String(r.name):'已隐藏名称',health,lastHandshake:r.last_handshake_at,registered:Number(r.registered),authorized,readonly:Number(r.readonly),confirmed:Number(r.confirmed),available:health==='healthy'?authorized:0,verified:'unknown',domains}
 })
 const counts=d.prepare(`SELECT (SELECT count(*) FROM ops_assets) assets,(SELECT count(*) FROM discovery_plans WHERE id NOT LIKE 'once:%') plans,(SELECT count(*) FROM discovery_plans WHERE enabled=1) enabledPlans,(SELECT count(*) FROM debug_bundle_templates WHERE status='published') publishedTemplates`).get()!
 return {source:'ops.db',version:1,asOf:now,connections,assets:Number(counts.assets),plans:Number(counts.plans),enabledPlans:Number(counts.enabledPlans),publishedTemplates:Number(counts.publishedTemplates)}
}

export function platformQuestion(text:string){
 return /mcp/i.test(text)&&/接入|连接|授权|工具数量|健康状态/.test(text)&&/什么|啥|多少|哪些|如何|怎样|怎么样|吗|[?？]/.test(text)&&!/派|委托|调查|智能体|任务|worker|执行|修改|删除|取消|发现|纳管|调用|关闭|启用|配置|并且|然后|[；;\n]/i.test(text)
}

export function platformAnswer(f:ReturnType<typeof platformFactsIn>){
 const labels:Record<string,string>={healthy:'健康',disabled:'已禁用',unknown:'未核实',stale:'上次检查已过期',degraded:'连接异常'}
 return [`已登记 ${f.connections.length} 个 MCP 连接。`,...f.connections.map(c=>`${c.name}（${labels[c.health]}）：已授权 ${c.authorized} 个工具，其中 ${c.readonly} 个只读、${c.confirmed} 个需确认。`),`已纳管 ${f.assets} 个资产，现有 ${f.plans} 个发现计划。`].join('\n')
}

// A rack/node identifier is not a reference to a historical task.
export function assetQuestion(text:string,previous=''){
 const ids=(s:string)=>[...new Set(s.toLowerCase().match(/(?<![a-z0-9_])p\d+[cs]\d+(?![a-z0-9_])/g))]
 const correction=/我问|我只是|我说的是|不是问|只想知道|只问|答非所问|搞错|问的是|不是让你/.test(text)
 const clean=text.replace(/(?:不是让你|不要|不用|别)(?:再)?(?:执行|创建|启动|继续|重启|扫描|纳管|跑)(?:任务)?/g,'').replace(/不是问(?:历史)?任务/g,'')
 if(/执行|创建|启动|暂停|停止|取消|继续|重启|扫描|(?:请|帮我|开始|执行)纳管|下发|变更|修改|删除|压测|跑一下|配置到|确认执行/.test(clean)||(!correction&&/任务|工单|进度/.test(text)))return
 // Only answer a local overview. Leave specialist, compound and live requests to their own routes.
 if(!correction&&text.replace(/目前|当前|现在|请|帮我|麻烦|一下|查看|查询|查|看|了解|告诉我|给我|台账|里|中|的|资产|设备|节点|服务器|机柜|基本|硬件|系统|健康|状态|详情|信息|资料|概况|情况|介绍|都有|有|什么|哪些|如何|怎样|怎么样|吗|呢|p\d+[cs]\d+|[\s，,。?？]/gi,''))return
 if(/连接|DCU|GPU|固件|BIOS|BMC|带外|实时|登录|升级|重装|关机|开机|发现|告警|日志|性能|巡检|修复|授权|部署|调试|绑定|迁移|下线|上线/i.test(clean))return
 const keys=ids(text)
 if(!keys.length&&correction&&/资产|设备|节点|服务器|机柜|状态|信息/.test(text))keys.push(...ids(previous))
 if(keys.length!==1||!(correction||/查|看|了解|告诉|给我|资产|什么|哪|吗|呢|如何|怎样|怎么样|状态|详情|信息|介绍|是否|有没有|[?？]/.test(text)))return
 return keys[0]
}

export function assetAnswerIn(d:Sql,sessionId:string,key:string){
 assertAssistantDisplayIn(d,sessionId)
 const rows=d.prepare(`SELECT object_ref,display_name,kind,lifecycle_state,health_state,health_sampled_at FROM ops_assets
  WHERE display_name=? COLLATE NOCASE OR object_ref=? COLLATE NOCASE LIMIT 2`).all(key,key)
 if(!rows.length)return `当前资产台账中未找到名称或编号为 ${key} 的资产。未进行远端探测。`
 if(rows.length>1)return `资产台账中有多个 ${key} 匹配项，无法唯一定位。`
 const a=rows[0]!
 const kinds:Record<string,string>={cluster:'集群',pod:'机舱',rack:'机柜',node:'节点',accelerator:'加速器',switch:'交换机'}
 const health:Record<string,string>={healthy:'健康',degraded:'降级',unhealthy:'异常',unknown:'未知'}
 const states:Record<string,string>={pending_admission:'待纳管',pending_review:'待审核',pending_identity:'待识别',pending_debug:'待调试',debugging:'调试中',pending_delivery:'待交付',in_service:'在役',maintenance:'维护中',retired:'已退役'}
 const summary=`资产台账：${key} 是${kinds[String(a.kind)]??'资产'}，生命周期：${states[String(a.lifecycle_state)]??'未知'}，健康状态：${health[String(a.health_state)]??'未知'}。`
 const o=d.prepare(`SELECT sampled_at,json_extract(payload_json,'$.address') address,json_extract(payload_json,'$.details.os') os,
  json_extract(payload_json,'$.details.cpu') cpu,json_extract(payload_json,'$.details.memoryKiB') memory,
  json_array_length(payload_json,'$.macs') macs FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh'
  AND json_valid(payload_json) ORDER BY sampled_at DESC,observation_id DESC LIMIT 1`).get(String(a.object_ref))
 if(!o)return summary+'暂无带内采集记录。'
 const fields=[]
 for(const [label,value] of [['管理地址',o.address],['系统',o.os],['CPU',o.cpu]]){
  if(typeof value==='string'&&/^[\p{L}\d ._():/@+,-]{1,120}$/u.test(value))fields.push(`${label}：${value}`)
 }
 if(typeof o.memory==='number'&&o.memory>0)fields.push(`内存：${(o.memory/1048576).toFixed(1)} GiB`)
 if(o.macs)fields.push(`MAC 地址：${o.macs} 个`)
 return [summary,`带内采集记录（${new Date(Number(o.sampled_at)).toISOString()}，非实时）：`,...fields].join('\n')
}
