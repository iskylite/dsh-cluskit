import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  computeOverflowTipPosition,
  findClippedOverflowTarget,
  findIconButtonTooltipTarget,
  isCluskitOverflowScope,
} from '../packages/plugin-ops-ui/client/overflow-tooltip.tsx'

type MockElInit = {
  matches?: string[]
  closest?: Record<string, MockEl | true>
  attrs?: Record<string, string>
  scrollWidth?: number
  clientWidth?: number
  clientHeight?: number
  childElementCount?: number
  textContent?: string
  parentElement?: MockEl | null
}

type MockEl = {
  nodeType: 1
  scrollWidth: number
  clientWidth: number
  clientHeight: number
  childElementCount: number
  textContent: string
  parentElement: MockEl | null
  matches: (selector: string) => boolean
  closest: (selector: string) => MockEl | null
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
}

function selectorMatches(selector: string, defined: string[]): boolean {
  const parts = selector.split(',').map(part => part.trim())
  return parts.some(part => defined.includes(part))
}

function makeEl(init: MockElInit = {}): MockEl {
  const attrs = init.attrs ?? {}
  const matched = init.matches ?? []
  const closestMap = init.closest ?? {}
  const el: MockEl = {
    nodeType: 1,
    scrollWidth: init.scrollWidth ?? 100,
    clientWidth: init.clientWidth ?? 100,
    clientHeight: init.clientHeight ?? 20,
    childElementCount: init.childElementCount ?? 0,
    textContent: init.textContent ?? '',
    parentElement: init.parentElement ?? null,
    matches: selector => selectorMatches(selector, matched),
    closest: selector => {
      const parts = selector.split(',').map(part => part.trim())
      for (const part of parts) {
        if (part in closestMap) {
          const hit = closestMap[part]
          return hit === true ? el : hit!
        }
      }
      return null
    },
    getAttribute: name => (name in attrs ? attrs[name]! : null),
    hasAttribute: name => name in attrs,
  }
  return el
}

const ellipsisStyle = () => ({
  textOverflow: 'ellipsis',
  overflowX: 'hidden',
}) as CSSStyleDeclaration

const hiddenStyle = () => ({
  textOverflow: 'clip',
  overflowX: 'hidden',
}) as CSSStyleDeclaration

describe('isCluskitOverflowScope', () => {
  it('allows expanded Cluskit task/flow rows in DSH ActivitySection', () => {
    const expandedTaskRow = makeEl({ attrs: { 'data-activity-row': 'task:t-0001', 'data-expanded': 'true' } })
    const expandedFlowRow = makeEl({ attrs: { 'data-activity-row': 'flow:f-1', 'data-expanded': 'true' } })
    const textInTask = makeEl({
      matches: ['[data-activity-text]'],
      closest: { '[data-activity-row][data-expanded="true"]': expandedTaskRow },
    })
    const textInFlow = makeEl({
      matches: ['[data-activity-text]'],
      closest: { '[data-activity-row][data-expanded="true"]': expandedFlowRow },
    })
    expect(isCluskitOverflowScope(textInTask as unknown as Element)).toBe(true)
    expect(isCluskitOverflowScope(textInFlow as unknown as Element)).toBe(true)
  })

  it('skips collapsed or non-Cluskit ActivitySection rows to avoid duplicating HoverCard', () => {
    const collapsed = makeEl({
      matches: ['[data-activity-text]'],
      closest: { '[data-cluskit-session-ui]': true },
    })
    const otherExpandedRow = makeEl({ attrs: { 'data-activity-row': 'shell:123', 'data-expanded': 'true' } })
    const nonCluskit = makeEl({
      matches: ['[data-activity-text]'],
      closest: { '[data-activity-row][data-expanded="true"]': otherExpandedRow },
    })
    expect(isCluskitOverflowScope(collapsed as unknown as Element)).toBe(false)
    expect(isCluskitOverflowScope(nonCluskit as unknown as Element)).toBe(false)
  })

  it('matches Cluskit plugin surfaces', () => {
    const inside = makeEl({ closest: { '[data-cluskit-task-drawer]': true } })
    const outside = makeEl()
    expect(isCluskitOverflowScope(inside as unknown as Element)).toBe(true)
    expect(isCluskitOverflowScope(outside as unknown as Element)).toBe(false)
  })
})

describe('findClippedOverflowTarget', () => {
  it('returns label for horizontally clipped Cluskit ellipsis text', () => {
    const el = makeEl({
      closest: { '[class*="cluskit-"]': true },
      scrollWidth: 260,
      clientWidth: 140,
      textContent: '  T-0001 · 分析已规划清单并导入台账纳管  ',
    })
    const hit = findClippedOverflowTarget(el as unknown as EventTarget, ellipsisStyle)
    expect(hit).toEqual({
      el,
      label: 'T-0001 · 分析已规划清单并导入台账纳管',
    })
  })

  it('prefers data-overflow-label, stashed title, then title over textContent', () => {
    const withData = makeEl({
      closest: { '[class*="ck-"]': true },
      scrollWidth: 200,
      clientWidth: 100,
      attrs: { 'data-overflow-label': '显式全文', title: '原生title' },
      textContent: '短文',
    })
    expect(findClippedOverflowTarget(withData as unknown as EventTarget, ellipsisStyle)?.label).toBe('显式全文')

    const withStashed = makeEl({
      closest: { '[class*="ck-"]': true },
      scrollWidth: 200,
      clientWidth: 100,
      attrs: { 'data-cluskit-stashed-title': '暂存全文', title: '原生title' },
      textContent: '短文',
    })
    expect(findClippedOverflowTarget(withStashed as unknown as EventTarget, ellipsisStyle)?.label).toBe('暂存全文')
  })

  it('skips unclipped text, managed wrappers, inputs, and aria-describedby anchors', () => {
    const unclipped = makeEl({ closest: { '[class*="cluskit-"]': true }, scrollWidth: 100, clientWidth: 100, textContent: '完整' })
    const managed = makeEl({ closest: { '[data-cluskit-overflow-managed]': true, '[class*="cluskit-"]': true }, scrollWidth: 200, clientWidth: 100, textContent: '受管' })
    const input = makeEl({ closest: { 'input': true, '[class*="cluskit-"]': true }, scrollWidth: 200, clientWidth: 100, textContent: '输入' })
    const described = makeEl({ closest: { '[class*="cluskit-"]': true }, attrs: { 'aria-describedby': 'tip-1' }, scrollWidth: 200, clientWidth: 100, textContent: '已有提示' })

    expect(findClippedOverflowTarget(unclipped as unknown as EventTarget, ellipsisStyle)).toBeNull()
    expect(findClippedOverflowTarget(managed as unknown as EventTarget, ellipsisStyle)).toBeNull()
    expect(findClippedOverflowTarget(input as unknown as EventTarget, ellipsisStyle)).toBeNull()
    expect(findClippedOverflowTarget(described as unknown as EventTarget, ellipsisStyle)).toBeNull()
  })

  it('avoids false positives on tall multi-line overflow:hidden containers', () => {
    const card = makeEl({
      closest: { '[class*="cluskit-"]': true },
      scrollWidth: 300,
      clientWidth: 200,
      clientHeight: 160,
      childElementCount: 8,
      textContent: '大卡片',
    })
    expect(findClippedOverflowTarget(card as unknown as EventTarget, hiddenStyle)).toBeNull()
  })

  it('walks up to parent clipped label', () => {
    const parent = makeEl({
      closest: { '[class*="cluskit-"]': true },
      scrollWidth: 240,
      clientWidth: 120,
      textContent: '父级截断标签',
    })
    const child = makeEl({
      scrollWidth: 50,
      clientWidth: 50,
      parentElement: parent,
    })
    expect(findClippedOverflowTarget(child as unknown as EventTarget, ellipsisStyle)?.el).toBe(parent)
  })
})

describe('computeOverflowTipPosition', () => {
  it('places centered above anchor when there is space', () => {
    const pos = computeOverflowTipPosition(
      { left: 200, right: 320, top: 120, bottom: 144, width: 120 },
      { width: 200, height: 28 },
      { width: 1280, height: 800 },
    )
    expect(pos).toEqual({ left: 160, top: 84, side: 'top' })
  })

  it('flips below anchor when top would clip past viewport margin', () => {
    const pos = computeOverflowTipPosition(
      { left: 200, right: 320, top: 20, bottom: 44, width: 120 },
      { width: 200, height: 28 },
      { width: 1280, height: 800 },
    )
    expect(pos).toEqual({ left: 160, top: 52, side: 'bottom' })
  })

  it('clamps horizontally inside viewport margins', () => {
    const leftEdge = computeOverflowTipPosition(
      { left: 4, right: 44, top: 200, bottom: 224, width: 40 },
      { width: 200, height: 28 },
      { width: 1280, height: 800 },
    )
    expect(leftEdge.left).toBe(12)

    const rightEdge = computeOverflowTipPosition(
      { left: 1230, right: 1270, top: 200, bottom: 224, width: 40 },
      { width: 200, height: 28 },
      { width: 1280, height: 800 },
    )
    expect(rightEdge.left).toBe(1068)
  })
})

describe('assistant-activities drawer integration', () => {
  it('wraps drawer labels in OverflowTooltip with inner ellipsis span and no redundant title', () => {
    const path = fileURLToPath(new URL('../packages/plugin-ops-ui/client/assistant-activities.tsx', import.meta.url))
    const src = readFileSync(path, 'utf8')
    expect(src).toContain("import {OverflowTooltip} from './overflow-tooltip.tsx'")
    expect(src).toContain('<OverflowTooltip label={rowTitle}>')
    expect(src).toContain('className="cluskit-flow-node-label-text"')
    expect(src).not.toMatch(/className="cluskit-flow-node-label"[^>]*title=\{rowTitle\}/u)
    expect(src).not.toMatch(/className="cluskit-flow-node-label"[^>]*title=\{subTitle\}/u)
  })
})

describe('findIconButtonTooltipTarget', () => {
  it('matches icon-only Cluskit buttons using priority data-overflow-label > stashed > title > aria-label', () => {
    const withAll = makeEl({
      childElementCount: 1,
      textContent: '  ',
      closest: { button: true, '[class*="cluskit-"]': true },
      attrs: { 'data-overflow-label': '显式标签', 'data-cluskit-stashed-title': '暂存标签', title: '原生title', 'aria-label': '无障碍标签' },
    })
    expect(findIconButtonTooltipTarget(withAll as unknown as EventTarget)).toEqual({ el: withAll, label: '显式标签' })

    const withTitle = makeEl({
      childElementCount: 1,
      textContent: '',
      closest: { button: true, '[class*="cluskit-"]': true },
      attrs: { title: '查看资产详情', 'aria-label': '查看详情' },
    })
    expect(findIconButtonTooltipTarget(withTitle as unknown as EventTarget)).toEqual({ el: withTitle, label: '查看资产详情' })

    const withAriaOnly = makeEl({
      childElementCount: 1,
      textContent: '',
      closest: { button: true, '[class*="ck-"]': true },
      attrs: { 'aria-label': '刷新列表' },
    })
    expect(findIconButtonTooltipTarget(withAriaOnly as unknown as EventTarget)).toEqual({ el: withAriaOnly, label: '刷新列表' })
  })

  it('skips buttons with visible text, managed wrappers, aria-describedby, or outside Cluskit scope', () => {
    const withText = makeEl({
      childElementCount: 1,
      textContent: '刷新',
      closest: { button: true, '[class*="cluskit-"]': true },
      attrs: { title: '刷新数据' },
    })
    const managed = makeEl({
      childElementCount: 1,
      textContent: '',
      closest: { button: true, '[data-cluskit-overflow-managed]': true, '[class*="cluskit-"]': true },
      attrs: { title: '已托管按钮' },
    })
    const described = makeEl({
      childElementCount: 1,
      textContent: '',
      closest: { button: true, '[class*="cluskit-"]': true },
      attrs: { 'aria-describedby': 'tip-1', title: '已有提示' },
    })
    const outside = makeEl({
      childElementCount: 1,
      textContent: '',
      closest: { button: true },
      attrs: { title: '宿主按钮' },
    })

    expect(findIconButtonTooltipTarget(withText as unknown as EventTarget)).toBeNull()
    expect(findIconButtonTooltipTarget(managed as unknown as EventTarget)).toBeNull()
    expect(findIconButtonTooltipTarget(described as unknown as EventTarget)).toBeNull()
    expect(findIconButtonTooltipTarget(outside as unknown as EventTarget)).toBeNull()
  })
})
