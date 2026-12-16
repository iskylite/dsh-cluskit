import {expect,it} from 'vitest'
import {activeTools,catalogDiff,groupTools,toolPurpose,toolSummary} from '../packages/plugin-ops-ui/client/mcp-catalog.ts'
import type {ToolRow} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'

const tool=(toolName:string,digest='a'):ToolRow=>({toolName,digest,description:'',inputSchema:{},
 readOnlyHint:null,destructiveHint:null,schemaError:null,authorized:false,mode:null,ordinary:false})

it('compares definitions independently of ordering and local permissions',()=>{
 const before=[tool('same'),tool('gone'),tool('edited')]
 const after=[tool('edited','b'),tool('new'),{...tool('same'),authorized:true,semanticEffect:'read' as const}]
 expect(catalogDiff(before,after)).toEqual({added:['new'],updated:['edited'],removed:['gone'],unchanged:['same']})
 expect(catalogDiff([],after).added).toEqual(['edited','new','same'])
 expect(catalogDiff(before,[]).removed).toEqual(['same','gone','edited'])
})
it('ignores removal markers but keeps tools with invalid schemas visible',()=>{
 const marker={...tool('gone',''),schemaError:'tool_removed'}
 const invalid={...tool('invalid'),schemaError:'invalid_schema'}
 expect(activeTools([marker,invalid])).toEqual([invalid])
 expect(catalogDiff([tool('gone')],[marker]).removed).toEqual(['gone'])
 expect(catalogDiff([marker],[tool('gone')]).added).toEqual(['gone'])
})
it('groups discovery dependencies once and keeps cancellation and unknown tools separate',()=>{
 const tasks=[tool('task_stream'),tool('task_status')]
 expect(groupTools(tasks)).toEqual([{title:'任务查询',tools:[tasks[1],tasks[0]]}])
 const tools=[...tasks,tool('discover'),tool('task_cancel'),tool('constructor'),tool('skill_get'),tool('clus_search_tools')]
 const groups=groupTools(tools)
 expect(groups.map(g=>[g.title,g.tools.map(t=>t.toolName)])).toEqual([
  ['设备发现',['discover','task_status','task_stream']],['技能查询',['skill_get']],['工具查询',['clus_search_tools']],
  ['任务取消',['task_cancel']],['其他工具',['constructor']],
 ])
 expect(toolPurpose('constructor')).toBe('')
 expect(toolPurpose('task_recover')).toBe('回放任务事件')
})
it('uses only matching presentation data and preserves server fields',()=>{
 const t={...tool('vendor_probe'),description:' First line\nsecond',display:{digest:'a',summary:'查询探针',group:'监控'}}
 expect(toolSummary(t)).toBe('查询探针')
 expect(groupTools([t])[0]?.title).toBe('扩展 · 监控')
 const changed={...t,digest:'b'}
 expect(toolSummary(changed)).toBe('First line')
 expect(groupTools([changed])[0]?.title).toBe('扩展 · vendor 工具')
 expect(toolSummary({...changed,toolName:'cluset'})).toBe('展开、折叠或统计节点集合')
 expect(toolSummary({...changed,description:'甲'.repeat(101)})).toBe('甲'.repeat(99)+'…')
 expect(t).toMatchObject({readOnlyHint:null,destructiveHint:null,digest:'a',description:' First line\nsecond'})
})
it('covers all 52 installed gateway tools without generic grouping',()=>{
 const names='bench_info bench_list bench_run bench_save cluset clusops_ac clusops_offline clusops_online clusops_query clusops_recovery clussoft_channels clussoft_packages clussoft_query clussoft_sync_ledger cluster_deploy config_check config_gather config_node config_update copy discover exec_control exec_query local_probe nhc oob_control ping run runc_asset_manage runc_asset_remove runc_case_register runc_control runc_exec runc_image_query runc_model_query runc_query save setpwd setssh show_baseline show_topo skill_get skill_list skill_read_file system_setup task_artifacts task_cancel task_list task_recover task_status task_stream task_topo'.split(' ')
 expect(names.filter(n=>!toolPurpose(n))).toEqual([])
 const groups=groupTools(names.map(n=>tool(n)))
 expect(groups.flatMap(g=>g.tools.map(t=>t.toolName)).sort()).toEqual(names)
 expect(groups.some(g=>g.title==='其他工具'||g.title.startsWith('扩展'))).toBe(false)
})
