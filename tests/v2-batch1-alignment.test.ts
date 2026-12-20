import {describe,expect,it} from 'vitest'
import {readFileSync} from 'node:fs'

const readClient=(name:string)=>readFileSync('packages/plugin-ops-ui/client/'+name,'utf8')

describe('Batch 1 alignment regressions',()=>{
 it('1) preserves blank home header/tabs, mounts conversation.input.dock & composer.dock, and uses native primitives in permission-picker',()=>{
  const css=readClient('style.css')
  expect(css).not.toContain('header:has([data-conversation-header-leading])')
  expect(css).toContain('[data-composer-dock]')
  expect(css).toContain('display: none !important')
  const frame=readClient('assistant-frame.tsx')
  expect(frame).toContain("'conversation.input.dock'")
  expect(frame).not.toContain("'conversation.composer.dock'")
  const perm=readClient('permission-picker.tsx')
  expect(perm).toContain('RiskConfirmation')
  expect(perm).toContain('Menu')
  expect(perm).toContain("['read-only','workspace-write','full-access','auto-review']")
  expect(perm).not.toContain('#1e1f22')
 })

 it('2) passes taskId lock & resume to DockWorkerProjectionPage and recognizes ok/succeeded MCP call statuses',()=>{
  const dock=readClient('dock.tsx')
  expect(dock).toContain("kind==='cluskit-worker-projection'&&!pending")
  const wp=readClient('worker-projection-tab.tsx')
  expect(wp).toContain("c.status==='ok'||c.status==='succeeded'")
  expect(wp).toContain('cluskit-subagent-projection')
  expect(wp).toContain('cluskit-wp-approval-card')
 })

 it('3) fixes trajectory locate without taskId, trace-detail auto-resolve, and settings tabs order with skills deep link',()=>{
  const rec=readClient('assistant-recovery.tsx')
  expect(rec).toContain('openTraceDetail:true')
  const frame=readClient('assistant-frame.tsx')
  expect(frame).toContain('inputId')
  const trace=readClient('trace-detail-tab.tsx')
  expect(trace).toContain('cluskit.ui/assistantActivity')
  const settings=readClient('settings.tsx')
  expect(settings).toContain("mcp:'MCP 与能力开放'")
  expect(settings).toContain("policy:'模型与并发策略'")
  expect(settings).toContain("e.detail?.section==='skills'")
 })

 it('4) distinguishes BMC RESET from REBOOT/NONE and places ExternalSensingAndDefaults with cronExpr in Tab 1',()=>{
  const tpl=readClient('settings-templates.tsx')
  expect(tpl).toContain("e.postaction==='RESET'?'仅复位 BMC（主机不重启）'")
  const dp=readClient('dock-pages.tsx')
  expect(dp).toContain("r.postaction==='RESET'?'BMC 仅复位 BMC'")
  const disc=readClient('settings-discovery.tsx')
  expect(disc).toContain('ExternalSensingAndDefaults')
  expect(disc).toContain('p.cronExpr')
  expect(disc).toContain('Switch')
  expect(disc).not.toContain('逐项审核 discover、task_status 和 task_stream 的只读语义')
 })

 it('5) compares Arm B vs Arm C in skill-eval-tab with case navigation and drift controls',()=>{
  const evalTab=readClient('skill-eval-tab.tsx')
  expect(evalTab).toContain('c.arms.B?.passed')
  expect(evalTab).toContain('c.arms.C?.passed')
  expect(evalTab).toContain('上一条')
  expect(evalTab).toContain('下一条')
  expect(evalTab).toContain('带此用例回对话修订')
  expect(evalTab).toContain('批准并启用补丁')
  expect(evalTab).toContain('确认无冲突沿用')
  expect(evalTab).toContain('停用此补丁')
 })
})
