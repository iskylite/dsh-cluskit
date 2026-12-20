import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const clientDir = join(process.cwd(), 'packages/plugin-ops-ui/client')
const clientFiles = readdirSync(clientDir).filter(f => /\.(ts|tsx|css)$/.test(f))

describe('V2 Patch 2 Phase 5 (AC94-AC96, AC99)', () => {
  it('AC99: eliminates invalid CSS tokens, legacy --dsh-color- tokens, and tone="quiet" tags', () => {
    const violations: string[] = []
    for (const file of clientFiles) {
      const content = readFileSync(join(clientDir, file), 'utf8')
      if (/--dsw-alias-state-warning-primary/.test(content)) violations.push(`${file}: --dsw-alias-state-warning-primary`)
      if (/--dsw-alias-state-success(?![-a-z])/.test(content)) violations.push(`${file}: --dsw-alias-state-success`)
      if (/--dsh-color-/.test(content)) violations.push(`${file}: --dsh-color-`)
      if (/tone="quiet"/.test(content)) violations.push(`${file}: tone="quiet"`)
    }
    expect(violations).toEqual([])
  })

  it('AC99: eliminates bare Unicode action/status glyphs in client UI files', () => {
    const glyphRe = /[▾✎⏸▶🗑◉↳⏭⚠]|>[×✓]<|✓ /
    const violations: string[] = []
    for (const file of clientFiles) {
      const content = readFileSync(join(clientDir, file), 'utf8')
      if (glyphRe.test(content)) violations.push(file)
    }
    expect(violations).toEqual([])
  })

  it('AC94-AC96: wires callId trace navigation, OpsMarkdown, AdaptiveA2uiTable pagination, and chart percentiles', () => {
    const dock = readFileSync(join(clientDir, 'dock.tsx'), 'utf8')
    const trace = readFileSync(join(clientDir, 'trace-detail-tab.tsx'), 'utf8')
    const cards = readFileSync(join(clientDir, 'biz-cards.tsx'), 'utf8')
    const ledger = readFileSync(join(clientDir, 'resource-ledger-tab.tsx'), 'utf8')
    const chartPlot = readFileSync(join(clientDir, 'chart-plot.tsx'), 'utf8')
    const dockPages = readFileSync(join(clientDir, 'dock-pages.tsx'), 'utf8')
    const dockCss = readFileSync(join(clientDir, 'dock.css'), 'utf8')

    expect(dock).toContain('callIds')
    expect(dock).toContain('callId={activeCallId}')
    expect(trace).toContain('callId?:string|undefined')
    expect(trace).toContain('cluskit.mcp/readReceipt')
    expect(dockPages).toContain('callId:c.callId')
    expect(dockPages).toContain('<OpsMarkdown')
    expect(cards).not.toContain('cluskit.task.acceptance')
    expect(cards).toContain('cluskit.task.proposal')
    expect(cards).toContain('onClick={()=>setFullscreen(true)}')
    expect(cards).not.toContain('title="全屏浮窗查看与操作" onClick={()=>fail(!open())}')
    expect(cards).toContain('翻页保留已勾选')
    expect(ledger).toContain('catalogByInstance')
    expect(ledger).toContain('ledgerPageSize=50')
    expect(ledger).not.toContain('catalogRows.slice(0,30)')
    expect(chartPlot).toContain('percentileBand')
    expect(chartPlot).toContain('P95')
    expect(dockCss).not.toContain('.cluskit-flow-icon-btn')
    expect(dockCss).not.toContain('.cluskit-ledger-table{')
  })
})
