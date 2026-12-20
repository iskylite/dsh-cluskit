import { execFileSync } from 'node:child_process'
import { type ComponentProps, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Button, Checkbox, Menu, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives'
import { expect, it, vi } from 'vitest'
import { AssistantTrajectoryFilters } from './client/assistant-trajectory-filters.tsx'
import {
  activityDay, activityDayLabel, activityTimeLabel, calendarCells, formatActivityDate, formatActivityTime,
  initialActivityRange, parseActivityDate, parseActivityTime, validateActivityRange,
} from './client/assistant-trajectory-time.ts'
import type { AssistantActivityFilter, AssistantActivityOptions } from './src/trajectory-contract.ts'

// Capture the exported client primitives at the same boundary as dsh-select.test.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: vi.fn(() => null), Checkbox: vi.fn(() => null), Menu: vi.fn(() => null), SegmentedTabs: vi.fn(() => null),
  Input: vi.fn(() => null), Modal: vi.fn(() => null), IconSearchOutlineRegular: () => null,
  IconChevronDownOutlineRegular: () => null, IconCheckOutlineRegular: () => null, IconCloseOutlineRegular: () => null,
  IconChevronLeftOutlineRegular: () => null, IconChevronRightOutlineRegular: () => null,
}))

function render(value: AssistantActivityFilter, options?: AssistantActivityOptions) {
  const change = vi.fn()
  vi.clearAllMocks()
  renderToStaticMarkup(<AssistantTrajectoryFilters assistantId="A" panelId="events"
    value={value} options={options} onChange={change}/>)
  const menus = vi.mocked(Menu).mock.calls.map(([menu]) => {
    if (!isValidElement<ComponentProps<typeof Button>>(menu.anchor)) throw Error('missing trigger')
    expect(menu.anchor.type).toBe(Button)
    expect(menu.anchor.props['aria-haspopup']).toBe('menu')
    return menu
  })
  expect(menus).toHaveLength(5)
  return { time: menus[0]!, tasks: menus[1]!, source: menus[2]!, module: menus[3]!, status: menus[4]!, change }
}

it('converts inclusive local second bounds and rejects invalid or reversed civil times', () => {
  const from = new Date(2024, 1, 29, 9, 1, 2).getTime()
  const draft = initialActivityRange({ from, to: from + 999 })
  expect(validateActivityRange(draft).range).toEqual({ from, to: from + 999 })
  expect(activityTimeLabel({ from, to: from + 999 }, new Date(2024, 1, 29, 12).getTime()))
    .toBe('2 月 29 日 09:01:02 至 09:01:02')
  expect(activityTimeLabel({ from, to: from + 999 }, new Date(2025, 0, 1).getTime()))
    .toBe('2024 年 2 月 29 日 09:01:02 至 09:01:02')
  for (const bad of [{ fromDate: '2023/02/29' }, { toDate: '2024/13/01' }, { fromTime: '24:00:00' }, { toTime: '09:01:01' }]) {
    expect(validateActivityRange({ ...draft, ...bad }).range).toBeUndefined()
  }
})

it('formats day labels and builds a Monday-first six-week calendar for the pickers', () => {
  expect(activityDayLabel(new Date(2026, 11, 14, 9).getTime(), new Date(2026, 11, 20).getTime())).toBe('12 月 14 日')
  expect(activityDayLabel(new Date(2025, 11, 14, 9).getTime(), new Date(2026, 11, 20).getTime())).toBe('2025 年 12 月 14 日')
  const cells = calendarCells(2026, 12)
  expect(cells).toHaveLength(42)
  // 2026-12-01 is a Tuesday: one leading Monday (Nov 30) and 31 current days.
  expect(cells[0]).toEqual({ year: 2026, month: 11, day: 30, current: false })
  expect(cells.filter(cell => cell.current)).toHaveLength(31)
  expect(parseActivityDate('2026/12/14')).toEqual({ year: 2026, month: 12, day: 14 })
  expect(parseActivityDate('2026/02/30')).toBeNull()
  expect(parseActivityDate('2026-12-14')).toEqual({ year: 2026, month: 12, day: 14 })
  expect(parseActivityTime('09:31:05')).toEqual({ hour: 9, minute: 31, second: 5 })
  expect(parseActivityTime('24:00:00')).toBeNull()
  expect(formatActivityDate(2026, 12, 14)).toBe('2026/12/14')
  expect(formatActivityTime(9, 31, 5)).toBe('09:31:05')
})

it('rejects a nonexistent DST wall time, yet accepts the same clock reading in UTC+8', () => {
  const helper = new URL('./client/assistant-trajectory-time.ts', import.meta.url).href
  const sample = { fromDate: '2026/03/08', fromTime: '02:30:00', toDate: '2026/03/08', toTime: '03:30:00' }
  // A subprocess keeps each TZ isolated from Vitest and unrelated cases.
  const read = (TZ: string) => JSON.parse(execFileSync(process.execPath, [
    '--input-type=module', '-e', 'import {validateActivityRange} from ' + JSON.stringify(helper)
      + ';console.log(JSON.stringify(validateActivityRange(' + JSON.stringify(sample) + ')))',
  ], { encoding: 'utf8', env: { ...process.env, TZ } }))
  expect(read('America/New_York').issues.fromTime).toContain('不存在')
  expect(read('Asia/Shanghai').range).toEqual({ from: Date.UTC(2026, 2, 7, 18, 30), to: Date.UTC(2026, 2, 7, 19, 30, 0, 999) })
})

it('uses native tabs and menus and keeps the search literal across scope and time changes', () => {
  const search = '%_a[7].*'
  const { time, source, module, status, change } = render({ search, from: 1, to: 999 })
  const tabs = vi.mocked(SegmentedTabs).mock.calls[0]![0]
  expect(tabs.items.map(item => item.panelId)).toEqual(['events', 'events', 'events'])
  tabs.onChange('pending')
  expect(change).toHaveBeenLastCalledWith({ search, from: 1, to: 999, view: 'pending' })
  time.onSelect!('custom')
  expect(change).toHaveBeenCalledOnce()
  const now = vi.spyOn(Date, 'now').mockReturnValue(20 * activityDay)
  try {
    time.onSelect!('week')
    expect(change).toHaveBeenLastCalledWith({ search, from: 13 * activityDay })
    time.onSelect!('day')
    expect(change).toHaveBeenLastCalledWith({ search, from: 19 * activityDay })
  } finally { now.mockRestore() }
  time.onSelect!('all')
  expect(change).toHaveBeenLastCalledWith({ search })
  for (const [menu, key, value] of [[module, 'module', 'mcp'], [source, 'source', 'schedule'], [status, 'status', 'unknown']] as const) {
    menu.onSelect!(key + ':' + value)
    expect(change).toHaveBeenLastCalledWith({ search, from: 1, to: 999, [key]: value })
  }
  change.mockClear()
  source.onSelect!('source:unknown-typed')
  expect(change).not.toHaveBeenCalled()
})

it('keeps duplicate titles and occurrence ids tied to their actual owner; no fabricated IDs', () => {
  const options = {
    tasks: [{ id: 'T1', title: '巡检' }, { id: 'T2', title: '巡检' }],
    schedules: [{ id: 'a:x', title: '巡检' }, { id: 'b:x', title: '巡检' }],
    batches: [{ id: 'N', scheduleId: 'a:x', at: 1000 }, { id: 'N', scheduleId: 'b:x', at: 1000 }],
  }
  const { tasks, change } = render({ taskId: 'T1', source: 'schedule' }, options)
  tasks.onSelect!('task:T2')
  expect(change).toHaveBeenLastCalledWith({ taskId: 'T2', source: 'schedule' })
  tasks.onSelect!('plan:a:x')
  expect(change).toHaveBeenLastCalledWith({ scheduleId: 'a:x', source: 'schedule' })
  tasks.onSelect!('batch:' + JSON.stringify(['b:x', 'N']))
  expect(change).toHaveBeenLastCalledWith({ scheduleId: 'b:x', batchId: 'N', source: 'schedule' })
  tasks.onSelect!('unlinked')
  expect(change).toHaveBeenLastCalledWith({ unlinked: true, source: 'schedule' })
  tasks.onSelect!('task:unknown')
  tasks.onSelect!('batch:' + JSON.stringify(['b:x', 'M']))
  expect(change).toHaveBeenCalledTimes(4)
  const empty = render({ scheduleId: 'A', batchId: 'B', view: 'exception' })
  empty.tasks.onSelect!('all')
  expect(empty.change).toHaveBeenLastCalledWith({ view: 'exception' })
  empty.tasks.onSelect!('task:T2')
  expect(empty.change).toHaveBeenCalledOnce()
})

it('toggles hideModelUsage explicitly between true and false and shows reset when false', () => {
  const checked = render({ hideModelUsage: true })
  const onBox = vi.mocked(Checkbox).mock.calls[0]![0]
  expect(onBox.checked).toBe(true)
  onBox.onChange!(false)
  expect(checked.change).toHaveBeenLastCalledWith({ hideModelUsage: false })
  expect(vi.mocked(Button).mock.calls.some(([props]) => props.children === '重置筛选')).toBe(false)

  const unchecked = render({ hideModelUsage: false })
  const offBox = vi.mocked(Checkbox).mock.calls[0]![0]
  expect(offBox.checked).toBe(false)
  offBox.onChange!(true)
  expect(unchecked.change).toHaveBeenLastCalledWith({ hideModelUsage: true })
  const reset = vi.mocked(Button).mock.calls.find(([props]) => props.children === '重置筛选')?.[0]
  expect(reset).toBeDefined()
})
