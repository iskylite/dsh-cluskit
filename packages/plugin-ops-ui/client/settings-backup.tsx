import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ALL_RESET_SCOPES, type BackupReviewJob, type BackupScheduleConfig, type BackupSettingsMethod, type BackupSettingsStatus, type OfflineBackupHandoff, type PendingResetStatus, type ReleaseBackupReceipt, type ResetDataSummary, type ResetScope, type ScheduledBackupReceipt } from '../src/settings-backup-contract.ts'
import {Button,Checkbox,Modal,Switch,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import './settings-backup.css'

export type BackupSettingsCall = <T>(method: BackupSettingsMethod, request: object, signal?: AbortSignal) => Promise<T>
type Props = { call: BackupSettingsCall; onReleased?: () => void; onReview?: (sessionId: string, taskId: string) => void }
const states = { prepared: '发送状态待核对', dispatched: '已派发，等待回执', unknown: '结果待核对', completed: '已结束', failed: '作业失败' } satisfies Record<BackupReviewJob['state'], string>
const actions = { backup: '立即导出备份', restore: '选择备份目录恢复' }
const scheduleLabels={waiting:'等待实例退出',running:'正在离线校验与处理',completed:'已校验并完成',failed:'离线请求未完成',expired:'等待超时，未执行',cancelled:'已取消，未执行'} as const
const scheduleErrors={instance_changed:'此实例或备份恢复状态已变化，未执行。',archive_changed:'所选备份已变化，原数据未替换。',publication_unsettled:'仍有未结写入，未执行。',maintenance_unavailable:'本机离线程序未能启动。',archive_validation_failed:'离线校验或处理未完成，请核对原目录与实例状态。'} as const
function failure(error: unknown) {
  const code = error instanceof Error ? error.message : ''
  if (/invalid_backup_schedule/u.test(code)) return '自动备份周期或保留份数无效。请选择每日 03:00 等有效周期。'
  if (/stale|conflict/u.test(code)) return '核对期间记录已变化。草稿仍在，请重新对照当前记录后确认。'
  if (/overlaps_instance/u.test(code)) return '备份目录与当前实例数据目录重叠，请换用实例之外的目录。'
  if (/absolute_directory/u.test(code)) return '请填写宿主机上的绝对目录路径。'
  if (/publication_unsettled/u.test(code)) return '有成果写入尚未核对，请先查证结果。不会执行备份或恢复。'
  if (/backup_schedule_in_progress/u.test(code)) return '该实例已有离线请求，请先核对其状态。'
  if (/backup_destination_exists/u.test(code)) return '导出目录已经存在，请选择新的目录。'
  if (/archive_directory_required|v3 manifest|manifest file|ENOENT/u.test(code)) return '找不到可用的备份。请检查目录路径和备份内容。'
  if (/reset_unsettled_work/u.test(code)) return '当前仍有未结算的作业或占用记录，请在重置弹窗中确认一并清空本机数据后重试。'
  if (/reset_pending_in_progress/u.test(code)) return '已登记数据重置并等待退出重启；请先取消重置后再执行备份或恢复。'
  if (/invalid_reset_scopes/u.test(code)) return '请至少勾选一项要清空的数据类别后再试。'
  if (/reset_templates_require_conversations/u.test(code)) return '受不可变审计约束，清空模板/Skill/记忆需同时勾选「会话、任务与执行轨迹」。'
  if (/reset_scope_referenced_by_history/u.test(code)) return '当前保留的会话或历史记录仍引用了要清空的 MCP 服务，请同时勾选「会话、任务与执行轨迹」后再试。'
  return '未能确认操作结果。请刷新状态后再试。'
}

interface ResetScopeMeta {
  key: ResetScope
  label: string
  shortLabel: string
  desc: string
  statText: (s: ResetDataSummary) => string
}

const RESET_SCOPE_META: readonly ResetScopeMeta[] = [
  {
    key: 'conversations',
    label: '会话、任务与执行轨迹',
    shortLabel: '会话/任务',
    desc: '助手对话与输入、TaskFlow 进度、工具调用轨迹、Watchdog 诊断及会话日志',
    statText: s => `会话 ${s.sessions} · 任务 ${s.tasks} · 轨迹 ${s.traces ?? 0}`,
  },
  {
    key: 'ledger',
    label: '集群资产台账与业务记录',
    shortLabel: '台账',
    desc: 'UModel 资产台账、发现候选、压测结果、故障单、交付验收与健康告警状态',
    statText: s => `资产 ${s.assets ?? 0} · 压测 ${s.benchmarks ?? 0} · 故障 ${s.incidents ?? 0}`,
  },
  {
    key: 'templates',
    label: '模板、Skill 与经验记忆',
    shortLabel: '模板/Skill',
    desc: '基线与组合模板、本地导入 / 补丁 Skill、评测记录与认知记忆库（cognition.sqlite）',
    statText: s => `模板 ${s.templates ?? 0} · Skill ${s.skills ?? 0} · 记忆 ${s.memories ?? 0}`,
  },
  {
    key: 'mcp',
    label: 'MCP 服务与连接凭据',
    shortLabel: 'MCP',
    desc: '服务地址与协议、工具目录、域映射、加密凭据及 instance.key（保留免重配）',
    statText: s => `MCP ${s.connections} 个 · 含加密密钥`,
  },
  {
    key: 'policies',
    label: '模型策略与运行偏好',
    shortLabel: '模型策略/偏好',
    desc: '模型路由与并发槽、外部感知档位、默认权限与自动备份配置',
    statText: s => `策略 ${s.modelPolicies ?? 0} 份 · 定时 ${s.schedules ?? 0} 项`,
  },
]

const PRESET_KEEP_MCP_POLICY: readonly ResetScope[] = ['conversations', 'ledger', 'templates']
const PRESET_CONVERSATIONS_ONLY: readonly ResetScope[] = ['conversations']

function sameScopeSet(a: readonly ResetScope[], b: readonly ResetScope[]): boolean {
  return a.length === b.length && a.every(k => b.includes(k))
}

function toggleResetScope(current: readonly ResetScope[], key: ResetScope, checked: boolean): ResetScope[] {
  const next = new Set<ResetScope>(current)
  if (checked) {
    next.add(key)
    if (key === 'ledger' || key === 'templates') next.add('conversations')
  } else {
    next.delete(key)
    if (key === 'conversations') {
      next.delete('ledger')
      next.delete('templates')
    }
  }
  return ALL_RESET_SCOPES.filter(s => next.has(s))
}

function formatScopeShortList(scopes: readonly ResetScope[]): string {
  return RESET_SCOPE_META.filter(m => scopes.includes(m.key)).map(m => m.shortLabel).join(' · ')
}
function Advisory({ value }: { value: BackupSettingsStatus }) {
  const { review, outstanding } = value
  return <>
    <p>原作业仅可按原连接和原请求核对；新派发、定时发现和自动调用仍暂停。</p>
    <p>留存作业 {outstanding.jobs} 项，物理占用 {outstanding.holds} 项，未结束的等待 {outstanding.waits} 项。解除隔离不结束这些记录，也不会恢复旧授权。</p>
    {review?.connections.length ? <SettingsDisclosure title="连接与环境核对">
      <ul>{review.connections.map((c, i) => <li key={i}>{c.name}：{!c.enabled ? '未启用' : c.handshakeRecorded ? '有握手记录' : '未核验连接'}{c.requiresCredentials && '；需要重新提供本机凭据'}</li>)}</ul>
      {review.environment.length > 0 && <ul>{review.environment.map(e => <li key={e.name}><code>{e.name}</code>：{e.present ? '当前主机已设置' : '当前主机未设置'}</li>)}</ul>}
      <p>这里只核对环境变量是否存在，不验证值或远端服务是否可用。未就绪的连接应继续停用；恢复后需重新握手和授权。</p>
    </SettingsDisclosure> : <p>当前没有已登记的受控连接。请确认此实例和计划使用的设备环境无误。</p>}
  </>
}

const DEFAULT_RELEASE_NOTE = '人工已核对运行环境与留存作业，确认解除隔离'

export function BackupSettings({ call, onReleased, onReview }: Props) {
  const commandId = useId()
  const [state, setState] = useState<BackupSettingsStatus | null>(null), [rev, refresh] = useState(0)
  const [busy, setBusy] = useState(false), [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [archiveAction, setArchiveAction] = useState<'backup' | 'restore' | null>(null), [targetDir, setDirectory] = useState('')
  const [handoff, setHandoff] = useState<OfflineBackupHandoff | null>(null)
  const [confirmSchedule,setConfirmSchedule]=useState(false)
  const requested=useRef<string|null>(null)
  const [showJobs, setShowJobs] = useState(false), [showRelease, setShowRelease] = useState(false)
  const [reviewedEnvironment, setEnvironment] = useState(false), [reviewedJobs, setJobs] = useState(false)
  const [showResetModal, setShowResetModal] = useState(false), [resetAckUnsettled, setResetAckUnsettled] = useState(false), [resetAckConfirm, setResetAckConfirm] = useState(false)
  const [selectedResetScopes, setSelectedResetScopes] = useState<ResetScope[]>(() => [...ALL_RESET_SCOPES])
  const [scheduleConfig, setScheduleConfig] = useState<BackupScheduleConfig>({ enabled: false, dailyAt: '03:00', retention: 7, updatedAt: 0 })
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    const ctl = new AbortController()
    void call<BackupSettingsStatus>('status', {}, ctl.signal).then(
      next => { if (!ctl.signal.aborted) { setState(next);setLoadFailed(false) } },
      () => { if (!ctl.signal.aborted) setLoadFailed(true) },
    )
    return () => ctl.abort()
  }, [call, rev])
  useEffect(() => {
    const ctl = new AbortController()
    void call<BackupScheduleConfig>('scheduleConfig', {}, ctl.signal).then(
      next => { if (!ctl.signal.aborted && next) setScheduleConfig({ enabled: next.enabled === true, dailyAt: next.dailyAt || '03:00', retention: next.retention || 7, updatedAt: next.updatedAt ?? 0 }) },
      () => {},
    )
    return () => ctl.abort()
  }, [call])
  async function saveScheduleConfig(next: BackupScheduleConfig) {
    if (scheduleBusy) return
    setScheduleBusy(true);setError('');setNotice('')
    try {
      const saved = await call<BackupScheduleConfig>('setScheduleConfig', { enabled: next.enabled, dailyAt: next.dailyAt, retention: 7 })
      setScheduleConfig({ enabled: saved.enabled === true, dailyAt: saved.dailyAt || next.dailyAt, retention: saved.retention || 7, updatedAt: saved.updatedAt ?? Date.now() })
      setNotice(saved.enabled ? '定期自动备份设置已保存：' + saved.dailyAt + ' · 保留最近 ' + (saved.retention || 7) + ' 份本机快照。' : '已关闭定期自动备份。')
    } catch (e) { if (!(e instanceof Error && e.name === 'AbortError')) setError(failure(e)) }
    finally { setScheduleBusy(false) }
  }
  const scheduled=state?.latestSchedule
  const outstandingSchedule=scheduled?.state==='waiting'||scheduled?.state==='running'
  useEffect(()=>{
    if(!outstandingSchedule)return
    const tick=setTimeout(()=>refresh(r=>r+1),1400)
    return ()=>clearTimeout(tick)
  },[outstandingSchedule,rev,state])
  const reviewDigest = state?.review?.digest
  useEffect(() => { setJobs(false); setEnvironment(false) }, [reviewDigest])

  async function run(fn: (ctl: AbortController) => Promise<void>) {
    if (active.current) return
    const ctl = new AbortController()
    active.current = ctl
    setBusy(true);setError('');setNotice('')
    try { await fn(ctl) }
    catch (e) { if (!ctl.signal.aborted) { setError(failure(e));refresh(r => r + 1) } }
    finally {
      if (active.current === ctl) active.current = null
      if (!ctl.signal.aborted) setBusy(false)
    }
  }
  const openArchive = (verb: 'backup' | 'restore') => {
    requested.current=null;setArchiveAction(verb);setHandoff(null);setConfirmSchedule(false);setError('');setNotice('')
  }
  function schedule(){
    if(!state?.scheduleSupported||!archiveAction||!handoff||!confirmSchedule||outstandingSchedule)return
    const key=requested.current??crypto.randomUUID()
    requested.current=key
    void run(async ctl=>{
      const receipt=await call<ScheduledBackupReceipt>('schedule',{action:archiveAction,targetDir:handoff.path,
        confirmed:true,expectedGeneration:state.generation,requestKey:key},ctl.signal)
      if(ctl.signal.aborted)return
      if(receipt.id!==key||receipt.action!==archiveAction)throw Error('backup_schedule_receipt_invalid')
      setState({...state,latestSchedule:receipt});setArchiveAction(null);setHandoff(null);setConfirmSchedule(false)
      setNotice('离线请求已登记，尚未执行。请自行正常退出正在使用这个数据目录的实例。')
      refresh(r=>r+1)
    })
  }
  function cancel(){
    if(!state||!scheduled||scheduled.state!=='waiting')return
    void run(async ctl=>{
      const receipt=await call<ScheduledBackupReceipt>('cancelScheduled',{requestId:scheduled.id,expectedGeneration:state.generation},ctl.signal)
      if(ctl.signal.aborted)return
      if(receipt.id!==scheduled.id||!['cancelled','expired'].includes(receipt.state))throw Error('backup_schedule_receipt_invalid')
      setState({...state,latestSchedule:receipt});setNotice('等待已结束，未执行离线操作。');refresh(r=>r+1)
    })
  }
  function createHandoff(event: FormEvent) {
    event.preventDefault()
    if (!archiveAction || !targetDir.trim()) return
    void run(async ctl => {
      const result = await call<OfflineBackupHandoff>(archiveAction, { targetDir: targetDir.trim() }, ctl.signal)
      if (result.mode !== 'offline_handoff' || result.action !== archiveAction) throw Error('backup_handoff_missing')
      if (!ctl.signal.aborted) setHandoff(result)
    })
  }
  function release(event: FormEvent) {
    event.preventDefault()
    if (!state?.quarantined || !reviewDigest || !reviewedEnvironment || !reviewedJobs) return
    void run(async ctl => {
      const receipt = await call<ReleaseBackupReceipt>('releaseQuarantine',
        { expectedGeneration: state.generation, reviewDigest, reviewedJobs, reviewedEnvironment, releaseNote: DEFAULT_RELEASE_NOTE }, ctl.signal)
      if (receipt.generation !== state.generation || !Number.isSafeInteger(receipt.releasedAt)) throw Error('backup_release_receipt_missing')
      if (ctl.signal.aborted) return
      setState({ ...state, quarantined: false, review: null })
      setShowRelease(false);setJobs(false);setEnvironment(false)
      setNotice('恢复隔离已解除。原作业、占用与未恢复的授权保持不变。')
      refresh(r => r + 1);onReleased?.()
    })
  }
  function submitReset() {
    if (!state || !resetAckConfirm || selectedResetScopes.length === 0) return
    const clearConversations = selectedResetScopes.includes('conversations')
    const hasUnsettled = (state.resetSummary?.unsettled ?? 0) > 0 || state.outstanding.jobs > 0 || state.outstanding.holds > 0 || state.outstanding.waits > 0 || state.outstanding.publications > 0
    const requireForceAck = clearConversations && hasUnsettled
    if (requireForceAck && !resetAckUnsettled) return
    const isFull = selectedResetScopes.length === ALL_RESET_SCOPES.length
    void run(async ctl => {
      const pending = await call<PendingResetStatus>('prepareReset', {
        expectedGeneration: state.generation,
        force: requireForceAck,
        confirmed: true,
        scopes: selectedResetScopes,
      }, ctl.signal)
      if (ctl.signal.aborted) return
      setState({ ...state, resetPending: pending })
      setShowResetModal(false); setResetAckUnsettled(false); setResetAckConfirm(false)
      setNotice(isFull
        ? '已登记全部数据重置，请完全退出并重新打开 DeepSeek Harness 以完成清空。'
        : `已登记所选 ${selectedResetScopes.length} 类数据重置，请完全退出并重新打开 DeepSeek Harness 以完成清空。`)
      refresh(r => r + 1)
    })
  }
  function cancelReset() {
    if (!state?.resetPending) return
    void run(async ctl => {
      await call<{ cancelled: boolean }>('cancelReset', {}, ctl.signal)
      if (ctl.signal.aborted) return
      setState({ ...state, resetPending: null })
      setNotice('已取消待执行的全部数据重置，原数据保持不变。')
      refresh(r => r + 1)
    })
  }
  if (!state) return <section className="cluskit-backup" data-testid="cluskit-settings-backup">
    <p role="status">{loadFailed ? '未能读取备份与恢复状态。' : '正在读取备份与恢复状态…'}</p>
    {loadFailed && <Button variant="outline" onClick={() => refresh(r => r + 1)}>重试</Button>}
  </section>
  const blocked = state.outstanding.publications > 0
  const summary = state.resetSummary ?? { tasks: 0, connections: 0, messages: 0, sessions: 0, unsettled: 0 }
  const hasUnsettled = summary.unsettled > 0 || state.outstanding.jobs > 0 || state.outstanding.holds > 0 || state.outstanding.waits > 0 || state.outstanding.publications > 0
  const resetPending = state.resetPending ?? null
  const isFullReset = selectedResetScopes.length === ALL_RESET_SCOPES.length
  const clearedScopeMeta = RESET_SCOPE_META.filter(m => selectedResetScopes.includes(m.key))
  const preservedScopeMeta = RESET_SCOPE_META.filter(m => !selectedResetScopes.includes(m.key))
  const requireForceAck = selectedResetScopes.includes('conversations') && hasUnsettled
  const pendingScopes = resetPending?.scopes?.length ? resetPending.scopes : ALL_RESET_SCOPES
  const pendingPreservedScopes = ALL_RESET_SCOPES.filter(s => !pendingScopes.includes(s))
  const pendingIsFull = pendingScopes.length === ALL_RESET_SCOPES.length
  return <section className="cluskit-backup" data-testid="cluskit-settings-backup" aria-label="备份与恢复">
    <header>
      <h3>离线备份与恢复</h3>
      {!state.quarantined && <p>实例未处于恢复隔离</p>}
    </header>
    <p>实例退出并完成校验后才能导出或恢复数据，也可在宿主机终端手动执行。</p>
    {blocked && <p role="alert">仍有保存结果待核对，暂不能创建备份或恢复。</p>}
    {loadFailed && <p role="alert">未能刷新状态，以下为上次记录。 <Button variant="outline" onClick={() => refresh(r => r + 1)}>重新读取</Button></p>}
    {scheduled&&<article data-testid="cluskit-offline-job" aria-label="最近一次离线请求">
      <header><h3>{scheduled.action==='backup'?'离线备份':'离线恢复'}</h3><Tag tone={scheduled.state==='failed'?'danger':scheduled.state==='completed'?'success':'neutral'}>{scheduleLabels[scheduled.state]}</Tag></header>
      <p>宿主目录：<code>{scheduled.path}</code></p>
      {scheduled.state==='waiting'&&<p>请正常退出此实例；不会停止服务或中断任务。等待至 {new Date(scheduled.expiresAt).toLocaleTimeString('zh-CN')}。</p>}
      {scheduled.reason&&<p>{scheduleErrors[scheduled.reason]}</p>}
      {scheduled.result&&<SettingsDisclosure title="查看详情">
        <p>备份校验指纹：<code>{scheduled.result.sha256}</code>{scheduled.result.files!==undefined&&(' · 已核对 '+scheduled.result.files+' 个文件')}</p>
      </SettingsDisclosure>}
      {scheduled.state==='waiting'&&<div className="cluskit-backup-actions"><Button variant="outline" disabled={busy} onClick={cancel}>取消离线安排</Button></div>}
    </article>}
    <article className="cluskit-backup-schedule-config" aria-label="定期自动备份">
      <div className="cluskit-backup-schedule-copy">
        <h3>定期自动备份（保留最近 7 份本机快照 · 每日 03:00）</h3>
        <p>{scheduleConfig.enabled ? '上次成功：等待本机维护窗口执行；快照保留在 ~/.dsh/cluskit/backups/，最多保留最近 ' + scheduleConfig.retention + ' 份。' : '当前未开启定期自动备份；开启后每日 ' + scheduleConfig.dailyAt + ' 保留最近 ' + scheduleConfig.retention + ' 份本机快照。'}</p>
        <p>自动备份遵循与离线备份相同的维护窗口：实例退出且数据目录无人使用时才执行，不导出 SSH 私钥、API 密钥与登录凭据。</p>
      </div>
      <div className="cluskit-backup-schedule-controls">
        <Switch checked={scheduleConfig.enabled} disabled={scheduleBusy}
          label="启用定期自动备份" title="开启或关闭每日自动备份"
          onChange={next => void saveScheduleConfig({ ...scheduleConfig, enabled: next })}/>
        <DshSelect label="自动备份执行周期" value={scheduleConfig.dailyAt} disabled={scheduleBusy}
          options={[{value:'03:00',label:'每日 03:00'},{value:'02:00',label:'每日 02:00'},{value:'04:00',label:'每日 04:00'},{value:'12:00',label:'每日 12:00'}]}
          onChange={value => void saveScheduleConfig({ ...scheduleConfig, dailyAt: value })}/>
      </div>
    </article>
    {state.quarantined && <article className="cluskit-backup-quarantine">
      <header><h3>恢复后复核中（第 {state.generation} 代恢复快照）</h3><Tag tone="warning">暂不自动发起作业</Tag></header>
      <Advisory value={state}/>
      <div className="cluskit-backup-actions">
        <Button variant="outline" aria-expanded={showJobs} onClick={() => setShowJobs(v => !v)}>复核留存未结作业</Button>
        <Button variant="primary" aria-expanded={showRelease} disabled={busy || loadFailed} onClick={() => setShowRelease(v => !v)}>确认无误并解除隔离</Button>
      </div>
      {showJobs && <section aria-label="留存作业">
        {state.review?.jobs.length ? <ul className="cluskit-backup-jobs">{state.review.jobs.map(job => <li key={job.id}>
          <div><strong>{job.title ?? '留存作业'}</strong><span>{job.provider} · {job.remoteJobId ? '远端作业 ' + job.remoteJobId : '本地记录 ' + job.id} · {states[job.state]}</span></div>
          {job.sessionId && job.taskId && onReview && <Button variant="outline" onClick={() => onReview(job.sessionId!, job.taskId!)}>查看详情</Button>}
        </li>)}</ul> : <p>没有留存作业。占用或等待记录以此页计数为准。</p>}
        {state.review && state.outstanding.jobs > state.review.jobs.length && <p>这里只显示前 {state.review.jobs.length} 条；其余可按任务在右侧栏核对。</p>}
        <p>读不到远端结果不是作业已退出的证明。没有明确退出证据，不释放物理占用。</p>
      </section>}
      {showRelease && <form aria-label="解除隔离核对" onSubmit={release}>
        <fieldset disabled={busy || loadFailed}>
          <legend>人工核对</legend>
          <Checkbox checked={reviewedEnvironment} onChange={setEnvironment} label="已核对宿主环境与目标连接；未就绪的连接继续停用。"/>
          <Checkbox checked={reviewedJobs} onChange={setJobs} label="已核对留存作业、等待及占用；无退出证据的记录继续保留。"/>
          <div className="cluskit-backup-actions"><Button variant="outline" onClick={() => setShowRelease(false)}>暂不解除</Button>
            <Button type="submit" variant="primary" disabled={!reviewedEnvironment || !reviewedJobs || !reviewDigest}>确认无误，解除隔离</Button>
          </div>
        </fieldset>
      </form>}
    </article>}
    <article className="cluskit-backup-row">
      <div>
        <h3>导出备份</h3>
        <p>包含运维记录、会话、文件、附件和助手工作目录，不迁移连接凭据或实例密钥。请妥善保管对话和文件原文。</p>
      </div>
      <Button variant="primary" aria-expanded={archiveAction==='backup'} disabled={busy || blocked || loadFailed || !state.offlineSupported} onClick={() => openArchive('backup')}>{actions.backup}</Button>
    </article>
    <article className="cluskit-backup-row">
      <div>
        <h3>从备份恢复</h3>
        <p>恢复会替换当前实例中由助手管理的数据。请选择可信的备份目录（非压缩包），建议先在新实例中验证。</p>
      </div>
      <Button variant="outline" aria-expanded={archiveAction==='restore'} disabled={busy || blocked || loadFailed || !state.offlineSupported} onClick={() => openArchive('restore')}>{actions.restore}</Button>
    </article>
    {archiveAction && <article aria-label={archiveAction === 'backup' ? '离线备份命令' : '离线恢复命令'}>
      <header><h3>{archiveAction === 'backup' ? '离线备份命令' : '离线恢复命令'}</h3></header>
      <p>在运行此实例的主机终端操作。先退出使用同一数据目录的桌面与 Web 进程，不要中断有业务运行的实例。</p>
      <form onSubmit={createHandoff}>
        <label htmlFor={commandId}>宿主机备份目录（绝对路径）</label>
        <SettingsInput id={commandId} value={targetDir} onChange={e => { requested.current=null;setDirectory(e.target.value);setHandoff(null);setConfirmSchedule(false) }} autoComplete="off" spellCheck={false} required maxLength={4096}/>
        <div className="cluskit-backup-actions">
          <Button variant="outline" disabled={busy} onClick={() => {setArchiveAction(null);setHandoff(null)}}>关闭</Button>
          <Button type="submit" variant="outline" disabled={busy || blocked || loadFailed}>核对目录与命令</Button>
        </div>
      </form>
      {handoff && <section>
        {state.scheduleSupported ? <div className="cluskit-backup-schedule">
          <Checkbox checked={confirmSchedule} onChange={setConfirmSchedule}
            label={archiveAction==='backup'?'确认向该目录创建新备份。':'确认此备份来源可信，并允许替换当前实例的受管数据。'}/>
          <p>登记后最多等待 15 分钟，只有实例退出且数据目录无人使用时才执行。等待期间可以取消。</p>
          <div className="cluskit-backup-actions"><Button variant="primary"
            disabled={busy||blocked||loadFailed||outstandingSchedule||!confirmSchedule} onClick={schedule}>
            {archiveAction==='backup'?'安排离线备份':'安排离线恢复'}</Button></div>
        </div> : <p>当前运行方式不能启动独立维护进程，请使用宿主终端。</p>}
        <SettingsDisclosure className="cluskit-backup-command" testId="cluskit-offline-backup-command" title="手动执行命令">
          <label>在宿主终端运行（尚未执行）<SettingsTextarea readOnly value={handoff.command} onFocus={e => e.currentTarget.select()}/></label>
          <Button variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(handoff.command);setNotice('命令已复制，尚未执行。') }
            catch { setNotice('无法使用剪贴板，请选择命令并手动复制。') }
          }}>复制命令</Button>
        </SettingsDisclosure>
      </section>}
    </article>}
    {!state.offlineSupported && <p>当前运行方式不支持离线备份和恢复，无法在此准备命令。</p>}
    {state.lastArchiveFingerprint ? <SettingsDisclosure title="最近一次校验指纹"><code>{state.lastArchiveFingerprint}</code></SettingsDisclosure>
      : <p>此实例尚无备份校验记录。</p>}
    {resetPending && <article className="cluskit-backup-reset-pending" data-testid="cluskit-reset-pending" aria-label="等待重启完成数据重置">
      <header>
        <h3>{pendingIsFull ? '全部数据重置已就绪' : `所选数据重置已就绪（${pendingScopes.length} / ${ALL_RESET_SCOPES.length} 类）`}</h3>
        <Tag tone="warning">等待退出 DSH</Tag>
      </header>
      <p>请完全退出并重新打开 DeepSeek Harness（macOS 可按 Cmd + Q）。{resetPending.workerScheduled ? '退出后后台清理程序将自动执行所选清理；若立即重启，启动阶段也会自动完成。' : '重新启动时将自动完成所选清理。'}</p>
      <div className="cluskit-backup-reset-scope-chips">
        <span className="cluskit-backup-chip-clear">清空：{formatScopeShortList(pendingScopes)}</span>
        {pendingPreservedScopes.length > 0 && <span className="cluskit-backup-chip-keep">保留：{formatScopeShortList(pendingPreservedScopes)}</span>}
      </div>
      <div className="cluskit-backup-actions">
        <Button variant="outline" disabled={busy} onClick={cancelReset}>取消重置</Button>
      </div>
      <SettingsDisclosure className="cluskit-backup-command" title="手动离线重置命令">
        <label>退出后也可在宿主终端运行<SettingsTextarea readOnly value={resetPending.command} onFocus={e => e.currentTarget.select()}/></label>
        <Button variant="outline" onClick={async () => {
          try { await navigator.clipboard.writeText(resetPending.command); setNotice('重置命令已复制。') }
          catch { setNotice('无法使用剪贴板，请选择命令并手动复制。') }
        }}>复制命令</Button>
      </SettingsDisclosure>
    </article>}
    <article className="cluskit-backup-danger-card" data-testid="cluskit-reset-scopes">
      <header className="cluskit-backup-danger-head">
        <div>
          <div className="cluskit-backup-danger-title">
            <h3>危险操作：重置本地运维数据</h3>
            <Tag tone="danger">默认全选 · 可按需保留</Tag>
          </div>
          <p>勾选需要清空的数据类别；不影响 DSH 原生账号、普通会话及远端集群设备。</p>
        </div>
      </header>
      <div className="cluskit-backup-reset-toolbar">
        <div className="cluskit-backup-reset-count">
          <span>选择重置范围</span>
          <Tag tone={selectedResetScopes.length > 0 ? 'danger' : 'neutral'}>已选 {selectedResetScopes.length} / {ALL_RESET_SCOPES.length}</Tag>
        </div>
        <div className="cluskit-backup-reset-presets" role="group" aria-label="快捷选择重置范围">
          <button type="button" data-testid="cluskit-reset-preset-all"
            className={sameScopeSet(selectedResetScopes, ALL_RESET_SCOPES) ? 'is-active' : undefined}
            disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...ALL_RESET_SCOPES])}>全选</button>
          <button type="button" data-testid="cluskit-reset-preset-keep-config"
            className={sameScopeSet(selectedResetScopes, PRESET_KEEP_MCP_POLICY) ? 'is-active' : undefined}
            disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...PRESET_KEEP_MCP_POLICY])}>保留 MCP 与策略</button>
          <button type="button" data-testid="cluskit-reset-preset-conversations"
            className={sameScopeSet(selectedResetScopes, PRESET_CONVERSATIONS_ONLY) ? 'is-active' : undefined}
            disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...PRESET_CONVERSATIONS_ONLY])}>仅清会话与轨迹</button>
        </div>
      </div>
      <div className="cluskit-backup-scope-list" role="group" aria-label="可选择的重置数据范围">
        {RESET_SCOPE_META.map(meta => {
          const checked = selectedResetScopes.includes(meta.key)
          const disabled = busy || !!resetPending
          return <div key={meta.key} data-testid={`cluskit-reset-scope-${meta.key}`}
            className={`cluskit-backup-scope-row ${checked ? 'is-clear' : 'is-keep'}${disabled ? ' is-disabled' : ''}`}
            onClick={e => {
              if (disabled) return
              if ((e.target as HTMLElement).closest('input, label')) return
              setSelectedResetScopes(prev => toggleResetScope(prev, meta.key, !checked))
            }}>
            <span className="cluskit-backup-scope-check">
              <Checkbox className="cluskit-backup-check-icon" checked={checked} disabled={disabled} label={meta.label}
                onChange={next => setSelectedResetScopes(prev => toggleResetScope(prev, meta.key, next))}/>
            </span>
            <span className="cluskit-backup-scope-body">
              <span className="cluskit-backup-scope-top">
                <strong>{meta.label}</strong>
                <Tag tone={checked ? 'danger' : 'success'}>{checked ? '将清空' : '将保留'}</Tag>
                <span className="cluskit-backup-scope-stat">{meta.statText(summary)}</span>
              </span>
              <span className="cluskit-backup-scope-desc">{meta.desc}</span>
            </span>
          </div>
        })}
      </div>
      <p className="cluskit-backup-scope-hint">联动保护：清空「资产台账」或「模板/Skill/记忆」会自动联动「会话、任务与执行轨迹」；保留 MCP 时自动解绑旧引用并保留 <code>instance.key</code>。</p>
      <footer className="cluskit-backup-danger-footer">
        <p>建议先导出离线备份 · 取消全选时右侧按钮自动禁用</p>
        <Button variant="outline" data-testid="cluskit-reset-submit"
          className="cluskit-backup-danger-primary-trigger"
          disabled={busy || loadFailed || !!resetPending || selectedResetScopes.length === 0}
          onClick={() => { setResetAckUnsettled(false); setResetAckConfirm(false); setShowResetModal(true) }}>
          {selectedResetScopes.length === 0
            ? '请选择重置范围'
            : isFullReset
              ? '一键重置全部数据…'
              : `重置已选 ${selectedResetScopes.length} 类数据…`}
        </Button>
      </footer>
    </article>
    <Modal open={showResetModal} closeLabel="关闭对话框" tone="warning"
      title={isFullReset ? '确认重置全部 Cluskit 数据' : `确认重置已选 Cluskit 数据（${selectedResetScopes.length} / ${ALL_RESET_SCOPES.length} 类）`}
      onClose={() => { if (!busy) setShowResetModal(false) }}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={() => setShowResetModal(false)}>取消</Button>
        <Button variant="primary" className="cluskit-backup-danger-primary"
          disabled={busy || selectedResetScopes.length === 0 || !resetAckConfirm || (requireForceAck && !resetAckUnsettled)}
          onClick={submitReset}>
          {busy ? '正在登记…' : isFullReset ? '确认重置全部数据' : `确认重置已选 ${selectedResetScopes.length} 类`}
        </Button>
      </>}>
      <div className="cluskit-backup-reset-modal">
        <div className="cluskit-backup-modal-box is-clear">
          <strong>将被永久清空（{clearedScopeMeta.length} 类）</strong>
          <ul>{clearedScopeMeta.map(meta => <li key={meta.key}>{meta.label}：{meta.statText(summary)}</li>)}</ul>
        </div>
        {preservedScopeMeta.length > 0 && <div className="cluskit-backup-modal-box is-keep">
          <strong>将被完整保留（{preservedScopeMeta.length} 类）</strong>
          <ul>{preservedScopeMeta.map(meta => <li key={meta.key}>{meta.label}：{meta.statText(summary)}</li>)}</ul>
          <p className="cluskit-backup-modal-note">另：DSH 原生账号、普通会话及本地离线备份不受影响。</p>
        </div>}
        {preservedScopeMeta.length === 0 && <p>不影响 DSH 原生账号、普通会话与本地离线备份。</p>}
        {requireForceAck && <div className="cluskit-backup-modal-box is-warn">
          <p role="alert">当前仍有未结记录（作业 {state.outstanding.jobs}、占用 {state.outstanding.holds}、等待 {state.outstanding.waits}、发布 {state.outstanding.publications}）。清空本机数据不会自动停止远端进程。</p>
          <Checkbox checked={resetAckUnsettled} onChange={setResetAckUnsettled} disabled={busy}
            label="我已了解存在未结记录，确认一并清空本机所选数据"/>
        </div>}
        <Checkbox checked={resetAckConfirm} onChange={setResetAckConfirm} disabled={busy}
          label={isFullReset
            ? '确认永久清空本机全部 Cluskit 运维数据，此操作不可撤销'
            : `确认永久清空上述 ${selectedResetScopes.length} 类 Cluskit 数据，此操作不可撤销`}/>
      </div>
    </Modal>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status" aria-live="polite">{notice}</p>}
  </section>
}
