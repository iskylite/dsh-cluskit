import {expect,it} from 'vitest'
import {activeTools,catalogDiff,groupTools,toolPurpose} from '../packages/plugin-ops-ui/client/mcp-catalog.ts'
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
