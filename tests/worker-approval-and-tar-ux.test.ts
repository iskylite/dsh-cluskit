import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {describe,expect,it} from 'vitest'
import {classifyShellCommand} from '../packages/plugin-ops-ui/src/policy.ts'

describe('tar -xOf read-only classification',()=>{
 it('treats tar extraction to stdout as read-only',()=>{
  expect(classifyShellCommand('tar -xOf /opt/hpc/fw.tar MANIFEST').risk).toBe('read')
  expect(classifyShellCommand('tar -x -O -f /opt/hpc/fw.tar MANIFEST').risk).toBe('read')
  expect(classifyShellCommand('tar --extract --to-stdout -f /opt/hpc/fw.tar MANIFEST').risk).toBe('read')
  expect(classifyShellCommand('tar xOf /opt/hpc/fw.tar MANIFEST').risk).toBe('read')
 })

 it('keeps real tar extraction, creation, and stdout redirection classified as write',()=>{
  expect(classifyShellCommand('tar -xf /opt/hpc/fw.tar').risk).toBe('write')
  expect(classifyShellCommand('tar --extract -f /opt/hpc/fw.tar').risk).toBe('write')
  expect(classifyShellCommand('tar -cf out.tar /opt/hpc').risk).toBe('write')
  expect(classifyShellCommand('tar -xOf /opt/hpc/fw.tar MANIFEST > /tmp/manifest').risk).toBe('write')
 })
})

describe('worker destructive approval passthrough & prompt hygiene',()=>{
 it('allows destructive MCP writes after affirmative answer while keeping delivery_signoff blocked',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/assistant-workers.ts'),'utf8')
  expect(src).toContain("if(capability.mode!=='read-only'&&!external&&kindForAsk!=='delivery_signoff'&&hasAnsweredQuestionApproval(store,claim.taskId,claim.contractRevision))return undefined")
  expect(src).not.toContain("kindForAsk!=='destructive'&&hasAnsweredQuestionApproval")
  expect(src).toContain('该操作不可通过后台 Worker 的 assistant_worker_question 放行')
  expect(src).toContain('后台 Worker 写/压测操作需在主对话区确认，请先调用 assistant_worker_question')
  expect(src).toContain('actions.available=false / work_mandate_unavailable 仅控制语义动作提案工具')
  expect(src).toContain('仅接受 inputs 中的用户输入 inputId（不接受 run-start: 等触发器 ID）')
 })
})

describe('mcp_load_tools short-name resolution',()=>{
 it('supports unique short-name fallback and reports clear guidance for ambiguous or unknown names',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-mcp/src/index.ts'),'utf8')
  expect(src).toContain('grants.values()].filter(t => t.toolName === name)')
  expect(src).toContain('tool_name_ambiguous: 请改用完整公共名:')
  expect(src).toContain('不在当前会话授权目录中，请使用完整公共名')
 })
})

describe('router configuration domain & chat active-task/skill context',()=>{
 it('routes firmware/BMC/BIOS version checks to configuration domain',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/assistant-router.ts'),'utf8')
  expect(src).toContain('固件/BMC/BIOS/驱动/配置版本检查与基线比对统一归类为 domain="configuration"')
 })

 it('injects active task summary and relevant skill reference into chat worker messages',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/assistant-chat-workers.ts'),'utf8')
  expect(src).toContain('function activeTaskContext(')
  expect(src).toContain('function relevantSkillContext(')
  expect(src).toContain('activeTasks:extra.activeTasks')
  expect(src).toContain('skillReference:extra.skillReference')
 })
})
