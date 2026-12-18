import type {ToolRow} from './settings-mcp-model.ts'

export function activeTools(tools:ToolRow[]){
 return tools.filter(t=>t.schemaError!=='tool_removed')
}

export function catalogDiff(before:ToolRow[],after:ToolRow[]){
 const previous=new Map(activeTools(before).map(t=>[t.toolName,t.digest]))
 const added:string[]=[],updated:string[]=[],unchanged:string[]=[]
 for(const {toolName,digest} of activeTools(after)){
  if(!previous.has(toolName))added.push(toolName)
  else if(previous.get(toolName)!==digest)updated.push(toolName)
  else unchanged.push(toolName)
  previous.delete(toolName)
 }
 return {added,updated,removed:[...previous.keys()],unchanged}
}

import {toolPurpose} from '../src/mcp-purposes.ts'
export {toolPurpose}

function display(t:ToolRow){return t.digest&&t.display?.digest===t.digest?t.display:undefined}
export function toolSummary(t:ToolRow){
 const text=t.aiSummaryZh||display(t)?.summary||toolPurpose(t.toolName)||t.description||''
 const line=text.trim().split(/[\r\n]/u,1)[0]??''
 const chars=Array.from(line)
 return chars.length>100?chars.slice(0,99).join('')+'…':line
}

export function groupTools(tools:ToolRow[]){
 const remaining=new Map(activeTools(tools).map(t=>[t.toolName,t]))
 const groups:{title:string;tools:ToolRow[]}[]=[]
 function add(title:string,...names:string[]){
  const members:ToolRow[]=[]
  for(const name of names){
   const t=remaining.get(name)
   if(t){members.push(t);remaining.delete(name)}
  }
  if(members.length)groups.push({title,tools:members})
 }
 if(remaining.has('discover'))add('设备发现','discover','task_status','task_stream')
 add('任务查询','task_list','task_status','task_stream','task_artifacts','task_recover','task_topo')
 add('技能查询','skill_list','skill_get','skill_read_file')
 add('工具查询','clus_domains','clus_search_tools','clus_tool_schema')
 add('工具调用','clus_call_readonly','clus_call_action','clus_enable_domain')
 add('任务取消','task_cancel')
 add('节点集合','cluset')
 add('集群配置','config_gather','config_check','config_node','config_update','system_setup','show_baseline')
 add('基准测试','bench_list','bench_run','bench_info','bench_save','local_probe')
 add('节点服务','clusops_online','clusops_offline','clusops_query','clusops_recovery','clusops_ac')
 add('节点执行','copy','run','ping','setssh','setpwd','exec_control','exec_query')
 add('带外管理与部署','oob_control','save','show_topo','cluster_deploy')
 add('容器与模型','runc_query','runc_exec','runc_control','runc_case_register','runc_image_query','runc_model_query','runc_asset_manage','runc_asset_remove')
 add('软件管理','clussoft_query','clussoft_packages','clussoft_channels','clussoft_sync_ledger')
 add('健康检查','nhc')
 const extra=new Map<string,ToolRow[]>()
 for(const t of remaining.values()) {
  const prefix=/^([a-zA-Z0-9]+)[_.:-]/u.exec(t.toolName)?.[1]
  const title=display(t)?.group?.trim()||(prefix?prefix+' 工具':'其他工具')
  const members=extra.get(title)??[]
  members.push(t);extra.set(title,members)
 }
 // Keep server-generated categories separate from trusted built-in groups.
 for(const [title,members] of extra)groups.push({title:title==='其他工具'?title:'扩展 · '+title,tools:members})
 return groups
}
