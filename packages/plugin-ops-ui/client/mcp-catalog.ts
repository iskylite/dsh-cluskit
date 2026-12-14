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

// Names describe common Cluskit2 uses only. They never determine risk or authorization.
const purposes=new Map([
 ['discover','发现设备并读取资产信息'],
 ['task_status','查询任务状态'],
 ['task_stream','查看任务实时输出'],
 ['task_list','列出任务'],
 ['task_artifacts','读取任务产物'],
 ['task_recover','回放任务事件'],
 ['task_topo','查看任务拓扑'],
 ['task_cancel','取消任务'],
 ['skill_list','列出技能'],
 ['skill_get','查看技能详情'],
 ['skill_read_file','读取技能文件'],
 ['clus_domains','列出工具域'],
 ['clus_search_tools','搜索工具'],
 ['clus_tool_schema','查看工具参数定义'],
 ['clus_enable_domain','启用工具域'],
 ['clus_call_readonly','调用只读工具'],
 ['clus_call_action','执行工具操作'],
])
export function toolPurpose(name:string){return purposes.get(name)??''}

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
 if(remaining.size)groups.push({title:'其他工具',tools:[...remaining.values()]})
 return groups
}
