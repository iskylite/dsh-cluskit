import {describe,expect,it} from 'vitest'
import {readFileSync,readdirSync} from 'node:fs'

const read=(path:string)=>readFileSync(path,'utf8')
const client=(name:string)=>read('packages/plugin-ops-ui/client/'+name)

describe('V2 Batch 4 & 5 alignment regressions',()=>{
 it('keeps the frontend free of forbidden V1 jargon and raw internal codes',()=>{
  const names=readdirSync('packages/plugin-ops-ui/client',{recursive:true,encoding:'utf8'}).filter(name=>/\.(?:tsx?|css)$/u.test(name))
  const forbidden=/交回协调|确认工作范围|接任后续核对|撤销工作范围|本地 RSI|RSI 候补|ops\.db|二次确认|双确认|mac_review_required|hpc\.efficiency\.yaml|网卡 MAC 未交叉验证/u
  for(const name of names){
   const source=client(name)
   const hit=source.match(forbidden)
   expect(hit?.[0]??null,name).toBeNull()
  }
 })

 it('aligns settings MCP, policy, templates and backup with SVG 08/14/15/17/23',()=>{
  const mcp=client('settings-mcp.tsx')
  expect(mcp).toContain('永不覆盖人工指定')
  expect(mcp).toContain('saveToolDomain')
  expect(mcp).toContain('同步并 AI 识别域')
  expect(mcp).toContain('内部台账查询工具（向普通会话开放）')
  expect(mcp).toContain('模型配置 ›')
  expect(mcp).toContain('已在「轨迹」留痕 ›')
  const mcpHost=read('packages/plugin-ops-mcp/src/index.ts')
  for(const tool of ['cluskit_ledger_query_assets','cluskit_ledger_query_config','cluskit_ledger_query_topology','cluskit_ops_list_recent_tasks'])expect(mcpHost).toContain(tool)
  expect(mcpHost+read('packages/plugin-ops-mcp/src/gateway.ts')).toContain('clus_domains')
  const policy=client('settings-policy.tsx')
  for(const text of ['1. 主助手协调模型','2. 任务执行模型','3. 评测与提炼模型','4. Watchdog 监控 Agent','5. AI Worker 报错分析 Agent','并发与会话复用'])expect(policy).toContain(text)
  const tpl=client('settings-templates.tsx')
  for(const text of ['runc_case_list','runc_exec(dry_run=true)','performanceBaseline','配置与固件基线','性能基准与 runc 容器算例'])expect(tpl).toContain(text)
  const backup=client('settings-backup.tsx')
  for(const text of ['定期自动备份','保留最近 7 份本机快照','每日 03:00','scheduleConfig'])expect(backup).toContain(text)
 })

 it('aligns unified resource ledger, in-conversation template and ledger diff cards',()=>{
  const ledger=client('resource-ledger-tab.tsx')
  for(const text of ['手工录入','发现新设备','发给运维助手','批量绑模板','批量重采','导出 CSV','切维护','概览与基线','操作与变更','故障与压测','任务与轨迹','实时只读检查','免调试入在役','标杆建基线 ›','在轨迹中筛选','slot_conflict','冲突提示','cluster_scope'])expect(ledger).toContain(text)
  const intake=read('packages/plugin-ops-ui/src/assistant-intake-cards.ts')
  expect(intake).toContain('intake.template_diff')
  expect(intake).toContain('intake.ledger_field_diff')
  const cards=client('biz-cards.tsx')
  expect(cards).toContain('intake.template_diff')
  expect(cards).toContain('intake.ledger_field_diff')
  expect(cards).toContain('存草稿去设置精修')
 })

 it('aligns main conversation quote loop, header convergence, empty home and rightbar tabs',()=>{
  const bubbles=client('assistant-bubbles.tsx')
  for(const text of ['回复「','已引用','未能处理','Turn 1','TaskFlow'])expect(bubbles).toContain(text)
  const composer=client('assistant-composer.tsx')
  expect(composer).toContain('发消息或创建任务，/ 调用指令，@ 文件、资产或任务')
  expect(composer).toContain('直投该问题')
  expect(composer).toContain('上下文锚点')
  expect(composer).toContain('registerAssistantAssetTrigger')
  const index=client('index.tsx')
  for(const text of ['已接入','打开资源台账','MCP 设置','任务'])expect(index).toContain(text)
  const menu=client('assistant-menu.ts')
  for(const text of ['全部历史运维任务','打开统一资源台账','运维扩展'])expect(menu).toContain(text)
  expect(menu).not.toContain('核对当前受控 MCP 授权摘要')
 })

 it('aligns chart SVG 10, trajectory SVG 20/21 and step detail',()=>{
  const chart=client('chart-view.tsx')
  for(const text of ['曲线图','明细表','返回任务详情','验收基线'])expect(chart).toContain(text)
  const plot=client('chart-plot.tsx')
  expect(plot).toContain('ReferenceLine')
  expect(plot).toContain('#15803D')
  const filters=client('assistant-trajectory-filters.tsx')
  for(const text of ['时间：','任务：','来源：','模块：','状态：','清除时间筛选','今天','完成','已选'])expect(filters).toContain(text)
  const trace=client('trace-detail-tab.tsx')
  for(const text of ['cluskit-trace-stderr','重试任务','在对话中继续排查','终端排查 SOL','检查连接设置'])expect(trace).toContain(text)
 })

 it('synchronizes the design doc backup spec, AC range and inline threshold',()=>{
  const doc=read('docs/个人运维助手-V2架构与交互重构设计.md')
  expect(doc).toContain('9.5 备份与隔离规范')
  expect(doc).toContain('恢复安全观察态')
  expect(doc).toContain('隔离核对 2 项')
  expect(doc).not.toContain('AC01–AC58')
  expect(doc).toContain('AC01–AC65')
  expect(doc).toContain('DEFAULT_INLINE_THRESHOLD = 12')
  const svgs=readdirSync('docs/UI_V2').filter(name=>/^\d{2}-.*\.svg$/u.test(name))
  expect(svgs.length).toBeGreaterThanOrEqual(30)
 })
})
