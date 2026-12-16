import {describe,expect,it} from 'vitest'
import {readFileSync} from 'node:fs'
import {canWaiveCheckOnlyDiff,dualSync,intakeGaps,precheckBatchTargets,rebootGateView,recordReadonlyWaiver,requiresRebootGate,selectedTargets} from '../packages/plugin-ops-ui/src/assistant-intake.ts'

describe('message-area intake closure helpers (patch 10)',()=>{
 it('reports MCP and template gaps with their setting destinations',()=>{
  const gaps=intakeGaps({mcpReady:false,readAuth:false,templateBound:false})
  expect(gaps.map(g=>g.kind)).toEqual(['mcp_missing','template_missing'])
  expect(gaps[0]?.action.target).toBe('settings.mcp');expect(gaps[1]?.action.label).toContain('从节点采集建模板')
  expect(intakeGaps({mcpReady:true,readAuth:true,templateBound:true})).toEqual([])
 })
 it('prechecks mixed D-17 locked targets row by row and excludes locked from selection',()=>{
  const rows=precheckBatchTargets([{objectRef:'n0',label:'mock-p2c0'},{objectRef:'n1',label:'mock-p2c1'},{objectRef:'n2',label:'mock-p2c2'},{objectRef:'n3',label:'mock-p2c3',locked:true}])
  expect(rows[3]).toMatchObject({locked:true,usable:false,selected:false})
  expect(rows.slice(0,3).every(r=>r.usable&&r.selected)).toBe(true)
  expect(selectedTargets(rows)).toEqual(['n0','n1','n2'])
 })
 it('only check_only differences are waivable and every waiver is an audit record',()=>{
  const rows=[{instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,status:'different' as const}]
  expect(canWaiveCheckOnlyDiff(rows)).toBe(true)
  expect(recordReadonlyWaiver(rows,123)).toMatchObject({kind:'readonly_diff_waiver',recordedAt:123})
  expect(canWaiveCheckOnlyDiff([{...rows[0]!,capability:'updatable'}])).toBe(false)
 })
 it('requires the REBOOT gate for reboot-postaction updates and holds the D-09 lock',()=>{
  expect(requiresRebootGate([{instance:'selinux_status',capability:'updatable',postaction:'REBOOT',status:'different'}])).toBe(true)
  expect(rebootGateView('awaiting_reboot')).toMatchObject({d09LockHeld:true,canDispatchAgain:false})
  expect(rebootGateView('verified').d09LockHeld).toBe(false)
 })
 it('dual sync appends one bottom conclusion without redispatch and locks the historic card',()=>{
  const seen=new Set<string>()
  expect(dualSync('card-1','结论',seen)).toEqual({historyCardLocked:true,bottomConclusionAppended:true,redispatched:false})
  expect(dualSync('card-1','结论',seen)).toEqual({historyCardLocked:true,bottomConclusionAppended:false,redispatched:false})
 })
})
it('removes the 直接补充材料 checkbox and auto-attributes @task attachments to taskId',()=>{
 const composer=readFileSync(new URL('../packages/plugin-ops-ui/client/assistant-composer.tsx',import.meta.url),'utf8')
 expect(composer).not.toContain('直接补充材料')
 expect(composer).toContain('attachmentIds.length===0')
 expect(composer).toContain('expectedControlRevision:t.controlRevision')
 const settings=readFileSync(new URL('../packages/plugin-ops-ui/client/settings.tsx',import.meta.url),'utf8')
 expect(settings).toContain("templates:'基线与组合模板'")
 expect(settings.indexOf("tab('templates')")).toBeLessThan(settings.indexOf("tab('policy')"))
})
