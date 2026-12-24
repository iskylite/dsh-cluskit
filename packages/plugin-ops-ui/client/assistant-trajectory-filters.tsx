import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, Checkbox, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconSearchOutlineRegular, Input, Menu, Modal, SegmentedTabs, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  activityModules, activitySources, activityStatuses,
  type ActivityModule, type ActivitySource, type ActivityStatus,
  type AssistantActivityFilter, type AssistantActivityOptions,
} from '../src/trajectory-contract.ts'
import {
  activityDay, activitySelectedTimeLabel, activityTimeLabel, activityTodayDate, activityZone, calendarCells, clockValues,
  formatActivityDate, formatActivityTime, initialActivityRange, parseActivityDate, parseActivityTime,
  validateActivityRange, type ActivityRangeDraft,
} from './assistant-trajectory-time.ts'
import './dsh-select.css'
import './assistant-trajectory-filters.css'

export { activityTimeLabel, activityZone } from './assistant-trajectory-time.ts'

export const activityModuleLabels: Record<ActivityModule, string> = {
  user: '用户消息', assistant: '主助手 L1', timer: '调度器', external: '外部感知',
  router: '意图路由', runtime: '策略护栏', worker: 'Worker / Subagent', tool: '内置工具', mcp: 'MCP 工具 / MCP 同步',
  watchdog: 'Watchdog 监控', analyst: '报错分析',
  file: '文件附件', parse: '表格解析', stage: '远端投递',
}
/** 轨迹行内紧凑徽章：严格 ≤4 字，配合列宽锁定与省略防重影。 */
export const activityModuleRowLabels: Record<ActivityModule, string> = {
  user: '用户', assistant: '主助手', timer: '定时', external: '感知',
  router: '路由', runtime: '护栏', worker: 'Worker', tool: '工具', mcp: 'MCP',
  watchdog: '监控 WD', analyst: '报错分析',
  file: '文件', parse: '解析', stage: '投递',
}
export const activitySourceLabels: Record<ActivitySource, string> = {
  user: '用户对话', schedule: '定时巡检', external: '外部感知告警', system: '系统事件 / 远端回执', unknown: '未知来源',
}
export const activityStatusLabels: Record<ActivityStatus, string> = {
  registered: '已登记', triggered: '已触发', accepted: '已受理', proposed: '已提案',
  waiting: '等待处理', running: '运行中', dispatched: '已派发', received: '已接收',
  partial: '部分返回', verified: '已核实', unknown: '结果未知', failed: '失败',
  cancelled: '已取消', replied: '已回复', observed: '仅观察', completed: '已完成',
}

const shortId = (id: string) => id.slice(0, 8)
/** Scope context for the trajectory header; names stay presentation only. */
export function activityScopeLabel(value: AssistantActivityFilter, options?: AssistantActivityOptions) {
  if (value.taskId) {
    const code = options?.tasks.find(t => t.id === value.taskId)?.code
    return '指定任务 ' + (code ?? shortId(value.taskId))
  }
  if (value.batchId) return '指定执行批次'
  if (value.scheduleId) return options?.schedules.find(plan => plan.id === value.scheduleId)?.title ?? '指定计划'
  if (value.unlinked) return '未关联任务'
  if (value.source) return '来源 · ' + activitySourceLabels[value.source]
  return ''
}

type Props = {
  assistantId: string
  value: AssistantActivityFilter
  options?: AssistantActivityOptions | undefined
  onChange: (next: AssistantActivityFilter) => void
  panelId: string
}

function Choice({ title, caption, items, selectedId, onSelect }: {
  title: string
  caption: string
  items: MenuEntry[]
  selectedId?: string
  onSelect: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className="cluskit-trajectory-choice">
    <Menu className="cluskit-dsh-select cluskit-dsh-select--field" open={open} portal autoFocus minWidthFromAnchor items={items}
      {...(selectedId ? { selectedId } : {})}
      onClose={() => setOpen(false)}
      onSelect={id => {
        // The menu row unmounts when the dialog opens. Preserve its stable
        // trigger for Modal to restore on Apply, Cancel or Escape.
        if (id === 'custom') trigger.current?.focus({ preventScroll: true })
        setOpen(false); onSelect(id)
      }}
      anchor={<Button ref={trigger} size="md" variant="outline" className="cluskit-dsh-select-trigger"
        aria-label={title} aria-haspopup="menu" aria-expanded={open} title={title}
        onClick={() => setOpen(current => !current)}
        onKeyDown={event => {
          if (!open && !event.nativeEvent.isComposing && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setOpen(true) }
        }}>
        <span className="cluskit-dsh-select-value">{caption}</span>
        <span className="cluskit-dsh-select-chevron" aria-hidden="true"><IconChevronDownOutlineRegular /></span>
      </Button>}
    />
  </div>
}

type RangeSide = 'from' | 'to'
type RangeKind = 'date' | 'time'
type OpenRange = { side: RangeSide; kind: RangeKind }

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const two = (value: number) => String(value).padStart(2, '0')

/** Single-month grid. Adjacent days stay visible but are marked as outside the month. */
function DatePanel({ value, onPick, close }: { value: string; onPick: (date: string) => void; close: () => void }) {
  const fallback = new Date()
  const seed = parseActivityDate(value) ?? { year: fallback.getFullYear(), month: fallback.getMonth() + 1, day: fallback.getDate() }
  const [view, setView] = useState({ year: seed.year, month: seed.month })
  const selected = parseActivityDate(value)
  const shift = (delta: number) => setView(current => {
    const next = new Date(current.year, current.month - 1 + delta, 1)
    return { year: next.getFullYear(), month: next.getMonth() + 1 }
  })
  return <div className="cluskit-range-pop" role="group" aria-label="选择日期">
    <div className="cluskit-range-pop-head">
      <Button variant="ghost" size="sm" aria-label="上个月" onClick={() => shift(-1)}><IconChevronLeftOutlineRegular size={14} /></Button>
      <strong>{view.year}年{view.month}月</strong>
      <Button variant="ghost" size="sm" aria-label="下个月" onClick={() => shift(1)}><IconChevronRightOutlineRegular size={14} /></Button>
    </div>
    <div className="cluskit-range-week" aria-hidden="true">{weekdays.map(day => <span key={day}>{day}</span>)}</div>
    <div className="cluskit-range-days">{calendarCells(view.year, view.month).map(cell => {
      const date = formatActivityDate(cell.year, cell.month, cell.day)
      const active = selected?.year === cell.year && selected.month === cell.month && selected.day === cell.day
      return <Button key={date} variant="ghost" size="sm" className="cluskit-range-day" aria-label={date}
        aria-current={active ? 'date' : undefined} data-adjacent={cell.current ? undefined : ''}
        onClick={() => { onPick(date); close() }}>{cell.day}</Button>
    })}</div>
    <div className="cluskit-range-pop-foot">
      <Button size="sm" variant="ghost" onClick={() => {
        const today = parseActivityDate(activityTodayDate())
        if (today) { setView({ year: today.year, month: today.month }); onPick(formatActivityDate(today.year, today.month, today.day)) }
      }}>今天</Button>
      <Button size="sm" variant="outline" onClick={close}>完成</Button>
    </div>
  </div>
}

/** Three fixed columns; a selection updates the draft and keeps the panel open. */
function ClockPanel({ value, onPick, close }: { value: string; onPick: (time: string) => void; close: () => void }) {
  const seed = parseActivityTime(value) ?? { hour: 0, minute: 0, second: 0 }
 const clock = useRef<HTMLDivElement>(null)
 useLayoutEffect(() => {
    for (const node of clock.current?.querySelectorAll<HTMLElement>('[aria-current]') ?? []) {
      const column = node.parentElement
      if (column) column.scrollTop = node.offsetTop - (column.clientHeight - node.offsetHeight) / 2
    }
  }, [])
  const columns = [
    { label: '时', max: 24, current: seed.hour, pick: (hour: number) => onPick(formatActivityTime(hour, seed.minute, seed.second)) },
    { label: '分', max: 60, current: seed.minute, pick: (minute: number) => onPick(formatActivityTime(seed.hour, minute, seed.second)) },
    { label: '秒', max: 60, current: seed.second, pick: (second: number) => onPick(formatActivityTime(seed.hour, seed.minute, second)) },
  ]
  const selected = activitySelectedTimeLabel(value) ?? formatActivityTime(seed.hour, seed.minute, seed.second)
  return <div className="cluskit-range-pop" role="group" aria-label="选择时间">
    <div className="cluskit-range-clock-head" aria-hidden="true"><span>时</span><span>分</span><span>秒</span></div>
    <div className="cluskit-range-clock" ref={clock}>{columns.map(column => <div key={column.label} className="cluskit-range-clock-col" role="group" aria-label={column.label}>
      {clockValues(column.max).map(option => <Button key={option} variant="ghost" size="sm" className="cluskit-range-clock-value"
        aria-label={two(option) + ' ' + column.label} aria-current={option === column.current ? 'time' : undefined}
        onClick={() => column.pick(option)}>{two(option)}</Button>)}
    </div>)}</div>
    <div className="cluskit-range-pop-foot cluskit-range-clock-foot">
      <span className="cluskit-range-clock-selected" aria-live="polite">已选 {selected}</span>
      <Button size="sm" variant="outline" onClick={close}>完成</Button>
    </div>
  </div>
}

function CustomRange({ value, apply, close }: {
  value: AssistantActivityFilter
  apply: (from: number, to: number) => void
  close: () => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(() => initialActivityRange(value))
  const [touched, touch] = useState<Partial<Record<keyof ActivityRangeDraft, boolean>>>({})
  const [open, setOpen] = useState<OpenRange | null>(null)
  const { range, issues, reversed } = validateActivityRange(draft)
  const field = (key: keyof ActivityRangeDraft, label: string) => {
    const isDate = key.endsWith('Date')
    const side: RangeSide = key.startsWith('from') ? 'from' : 'to'
    const kind: RangeKind = isDate ? 'date' : 'time'
    const isOpen = open?.side === side && open.kind === kind
    const problem = touched[key] && issues[key]
    return <div className="cluskit-range-cell" key={key}>
      <div className="cluskit-range-row">
        <Input className="cluskit-range-field" aria-label={label} value={draft[key]} autoComplete="off"
          data-modal-autofocus={key === 'fromDate' ? '' : undefined}
          placeholder={isDate ? 'YYYY/MM/DD' : 'HH:mm:ss'}
          aria-invalid={!!problem} aria-describedby={problem ? id + key : id + 'format'}
          onBlur={() => touch(current => ({
            ...current, [key]: true, ...(reversed ? { toTime: true } : {}),
          }))}
          onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
        <Button variant="ghost" size="sm" className="cluskit-range-open" aria-label={'打开' + label + '选择器'}
          aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : { side, kind })}>
          <IconChevronDownOutlineRegular size={14} />
        </Button>
      </div>
      {problem && <div id={id + key} role="alert" className="cluskit-range-error">{problem}</div>}
    </div>
  }
  const pick = (side: RangeSide, kind: RangeKind, text: string) => {
    const key = (side + (kind === 'date' ? 'Date' : 'Time')) as keyof ActivityRangeDraft
    setDraft(current => ({ ...current, [key]: text }))
  }
  const panel = (side: RangeSide) => open?.side === side && (open.kind === 'date'
    ? <DatePanel value={side === 'from' ? draft.fromDate : draft.toDate} onPick={text => pick(side, 'date', text)} close={() => setOpen(null)} />
    : <ClockPanel value={side === 'from' ? draft.fromTime : draft.toTime} onPick={text => pick(side, 'time', text)} close={() => setOpen(null)} />)
  return <Modal open title="自定义时间段" description={'本地时间 · ' + activityZone()}
    className="cluskit-trajectory-range-dialog" contentClassName="cluskit-trajectory-range-body"
    closeLabel="关闭" onClose={close} footer={<>
      <Button variant="outline" onClick={close}>取消</Button>
      <Button variant="primary" disabled={!range} type="submit" form={id}>应用</Button>
    </>}>
    <form id={id} className="cluskit-trajectory-range" noValidate onSubmit={event => {
      event.preventDefault()
      if (range) apply(range.from, range.to)
      else touch({ fromDate: true, fromTime: true, toDate: true, toTime: true })
    }}>
      <div className="cluskit-range-label">开始</div>
      <div className="cluskit-range-fields">{field('fromDate', '开始日期')}{field('fromTime', '开始时间')}</div>
      {panel('from')}
      <div className="cluskit-range-label">结束</div>
      <div className="cluskit-range-fields">{field('toDate', '结束日期')}{field('toTime', '结束时间')}</div>
      {panel('to')}
      <div id={id + 'format'} className="cluskit-range-hint">YYYY/MM/DD · HH:mm:ss，含起止时间</div>
    </form>
  </Modal>
}

const presets = [
  { id: 'all', label: '全部时间' },
  { id: 'day', label: '近 24 小时' },
  { id: 'week', label: '近 7 天' },
  { id: 'custom', label: '自定义时间段' },
]

function optional<T extends keyof AssistantActivityFilter>(value: AssistantActivityFilter, key: T, part: AssistantActivityFilter[T]) {
  const next = { ...value }
  if (part === undefined) delete next[key]
  else next[key] = part
  return next
}

function choices<T extends string>(key: string, title: string, values: readonly T[], labels: Record<T, string>, selected?: T): MenuEntry[] {
  return [
    { id: key + ':all', label: '全部' + title, icon: !selected && <IconCheckOutlineRegular/> },
    ...values.map(v => ({ id: key + ':' + v, label: labels[v], icon: v === selected && <IconCheckOutlineRegular/> })),
  ]
}

// Names are presentation only. Select the retained, owner-scoped ID, never a
// parsed title, browser-visible row, untrusted menu text or guessed binding.
function taskChoices(options: AssistantActivityOptions | undefined, value: AssistantActivityFilter) {
  const { tasks = [], schedules = [], batches = [] } = options ?? {}
  const { taskId, unlinked, scheduleId, batchId, ...base } = value
  const changes = new Map<string, AssistantActivityFilter>([['all', base], ['unlinked', { ...base, unlinked: true }]])
  let title = taskId ? '指定任务' : scheduleId ? (batchId ? '指定执行批次' : '指定计划') : unlinked ? '未关联任务' : '全部任务'
  const selected = taskId ? 'tasks' : scheduleId ? 'schedules' : unlinked ? 'unlinked' : 'all'
  const row = (id: string, name: string, binding: AssistantActivityFilter, current: boolean) => {
    changes.set(id, { ...base, ...binding })
    if (current) title = name
    return { id, label: <span title={name} className="cluskit-dsh-select-option">{name}</span>, icon: current && <IconCheckOutlineRegular/> }
  }
  const named = (list: {id: string; title: string}[]) => {
    const seen = new Set<string>(), repeats = new Set<string>()
    for (const { title } of list) { if (seen.has(title)) repeats.add(title); seen.add(title) }
    return ({ id, title }: {id: string; title: string}) => repeats.has(title) ? title + ' · ' + id : title || id
  }
  const taskName = named(tasks), planName = named(schedules)
  // A task ID is a UUID here; keep only a short, stable prefix so the menu row
  // still tells two same-titled tasks apart without hiding the title.
  const taskItems = tasks.map(t => {
    const name = taskName(t)
    const prefix = t.code ?? shortId(t.id)
    return row('task:' + t.id, name === t.id ? prefix : prefix + ' · ' + name, { taskId: t.id }, t.id === taskId)
  })
  const plans: MenuEntry[] = []
  const byPlan = new Map<string, AssistantActivityOptions['batches']>()
  for (const b of batches) {
    const group = byPlan.get(b.scheduleId) ?? []
    group.push(b); byPlan.set(b.scheduleId, group)
  }
  for (const plan of schedules) {
    const matches = scheduleId === plan.id, name = planName(plan)
    plans.push(row('plan:' + plan.id, name, { scheduleId: plan.id }, matches && !batchId))
    for (const b of byPlan.get(plan.id) ?? []) {
      const stamp = new Date(b.at).toLocaleString('zh-CN', { hour12: false })
      plans.push(row('batch:' + JSON.stringify([plan.id, b.id]), name + ' · ' + stamp,
        { scheduleId: plan.id, batchId: b.id }, matches && b.id === batchId))
    }
  }
  const items: MenuEntry[] = [
    { id: 'all', label: '全部任务' },
    { id: 'tasks', label: '指定任务', disabled: !taskItems.length, submenu: taskItems },
    { id: 'schedules', label: '定时计划与执行批次', disabled: !plans.length, submenu: plans },
    { id: 'unlinked', label: '未关联任务' },
  ]
  return { items, changes, selected, title }
}

function Filters({ value, options, onChange, panelId }: Props) {
  const [modal, setModal] = useState(false)
  const [preset, setPreset] = useState<{ id: string; from: number }>()
  const [search, setSearch] = useState(value.search ?? '')
  const [composing, setComposing] = useState(false)
  const tasks = taskChoices(options, value)
  const active = value.to !== undefined ? 'custom' : value.from === undefined ? 'all' :
    preset && preset.from === value.from ? preset.id : 'custom'
  const time = active === 'custom' ? activityTimeLabel(value) : presets.find(p => p.id === active)?.label
  const { source, module, status } = value
  const chooseSource = (id: string) => {
    if (id === 'source:all') { onChange(optional(value, 'source', undefined)); return }
    const next = activitySources.find(item => id === 'source:' + item)
    if (next) onChange(optional(value, 'source', next))
  }
  const chooseModule = (id: string) => {
    if (id === 'module:all') { onChange(optional(value, 'module', undefined)); return }
    const next = activityModules.find(item => id === 'module:' + item)
    if (next) onChange(optional(value, 'module', next))
  }
  const chooseStatus = (id: string) => {
    if (id === 'status:all') { onChange(optional(value, 'status', undefined)); return }
    const next = activityStatuses.find(item => id === 'status:' + item)
    if (next) onChange(optional(value, 'status', next))
  }
  const clearTime = () => {
    const { from: _from, to: _to, ...base } = value
    setPreset(undefined); onChange(base)
  }
  const term = search.trim()
  useEffect(() => setSearch(value.search ?? ''), [value.search])
  useEffect(() => {
    if (composing || term === (value.search ?? '')) return
    const timer = setTimeout(() => onChange(optional(value, 'search', term || undefined)), 300)
    return () => clearTimeout(timer)
  }, [term, composing, value, onChange])
  return <div className="cluskit-trajectory-filters">
    <SegmentedTabs<NonNullable<AssistantActivityFilter['view']>> size="sm" label="轨迹视图"
      className="cluskit-trajectory-views" items={[
        { id: panelId + '-all', panelId, value: 'all', label: '全部' },
        { id: panelId + '-pending', panelId, value: 'pending', label: '待处理' },
        { id: panelId + '-exception', panelId, value: 'exception', label: '异常' },
      ]} value={value.view ?? 'all'} onChange={v => onChange(optional(value, 'view', v === 'all' ? undefined : v))}/>
    <Choice caption={active === 'custom' ? '自定义时间段' : time ?? '全部时间'} title={'时间：' + (time ?? '全部时间')} items={presets} selectedId={active} onSelect={id => {
      if (id === 'custom') return setModal(true)
      const { from: _from, to: _to, ...base } = value
      if (id === 'all') { setPreset(undefined); onChange(base) }
      if (id === 'day' || id === 'week') {
        const from = Date.now() - (id === 'day' ? 1 : 7) * activityDay
        setPreset({ id, from }); onChange({ ...base, from })
      }
    }}/>
    {active !== 'all' && time && <span className="cluskit-trajectory-time-chip" data-testid="cluskit-trajectory-time-chip">
      <span className="cluskit-trajectory-time-chip-label">{time}</span>
      <Button variant="ghost" size="sm" className="cluskit-trajectory-time-clear" aria-label="清除时间筛选" title="清除时间筛选" onClick={clearTime}><IconCloseOutlineRegular size={12} aria-hidden/></Button>
    </span>}
    <Choice caption={tasks.title} title={'任务：' + tasks.title + '（任务/节点）'} items={tasks.items} selectedId={tasks.selected}
      onSelect={id => { const next = tasks.changes.get(id); if (next) onChange(next) }}/>
    <Choice caption={source ? activitySourceLabels[source] : '全部来源'} title={'来源：' + (source ? activitySourceLabels[source] : '全部')}
      items={choices('source', '来源', activitySources, activitySourceLabels, source)} selectedId={source ? 'source:' + source : 'source:all'} onSelect={chooseSource}/>
    <Choice caption={module ? activityModuleLabels[module] : '全部模块'} title={'模块：' + (module ? activityModuleLabels[module] : '全部')}
      items={choices('module', '模块', activityModules, activityModuleLabels, module)} selectedId={module ? 'module:' + module : 'module:all'} onSelect={chooseModule}/>
    <Choice caption={status ? activityStatusLabels[status] : '全部状态'} title={'状态：' + (status ? activityStatusLabels[status] : '全部')}
      items={choices('status', '状态', activityStatuses, activityStatusLabels, status)} selectedId={status ? 'status:' + status : 'status:all'} onSelect={chooseStatus}/>
    <Input icon={<IconSearchOutlineRegular/>} className="cluskit-trajectory-text"
      aria-label="搜索全部匹配记录" placeholder="搜索全部匹配记录" value={search} maxLength={128}
      onChange={event => setSearch(event.target.value)}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || composing) return
        event.preventDefault()
        if (term !== (value.search ?? '')) onChange(optional(value, 'search', term || undefined))
      }}/>
    <Checkbox label="隐藏用量流水" checked={value.hideModelUsage !== false}
      onChange={checked => onChange(optional(value, 'hideModelUsage', checked))}/>
    {(Object.keys(value).some(k => k !== 'hideModelUsage') || value.hideModelUsage === false || search) && <Button variant="ghost" size="sm" onClick={() => {
      setSearch(''); setPreset(undefined); onChange({ hideModelUsage: true })
    }}>重置筛选</Button>}
    {modal && <CustomRange value={value} close={() => setModal(false)} apply={(from, to) => {
      setModal(false); setPreset(undefined); onChange({ ...value, from, to })
    }}/>}
  </div>
}

export function AssistantTrajectoryFilters(props: Props) {
  return <Filters key={props.assistantId} {...props}/>
}
