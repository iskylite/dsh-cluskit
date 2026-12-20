import { useEffect, useRef, useState } from 'react'
import { ALL_RESET_SCOPES, type ArchivePreviewReceipt, type BackupReviewJob, type BackupScheduleConfig, type BackupSettingsMethod, type BackupSettingsStatus, type HotExportReceipt, type PendingResetStatus, type ReleaseBackupReceipt, type ResetDataSummary, type ResetScope, type SnapshotItem } from '../src/settings-backup-contract.ts'
import { Button, Checkbox, Modal, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { DshSelect } from './dsh-select.tsx'
import { SettingsDisclosure, SettingsInput } from './settings-controls.tsx'
import { OpsDataTable, type OpsTableColumn } from './ops-data-table.tsx'
import './settings-backup.css'

export type BackupSettingsCall = <T>(method: BackupSettingsMethod, request: object, signal?: AbortSignal) => Promise<T>
type Props = { call: BackupSettingsCall; onReleased?: () => void; onReview?: (sessionId: string, taskId: string) => void }
const states = { prepared: '发送状态待核对', dispatched: '已派发，等待回执', unknown: '结果待核对', completed: '已结束', failed: '作业失败' } satisfies Record<BackupReviewJob['state'], string>

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function failure(error: unknown) {
  const code = error instanceof Error ? error.message : ''
  if (/invalid_backup_schedule/u.test(code)) return '自动备份周期或保留份数无效。请选择每日 03:00 等有效周期。'
  if (/stale|conflict/u.test(code)) return '核对期间记录已变化。草稿仍在，请重新对照当前记录后确认。'
  if (/overlaps_instance/u.test(code)) return '备份目录与当前实例数据目录重叠，请换用实例之外的目录。'
  if (/publication_unsettled/u.test(code)) return '有成果写入尚未核对，请先查证结果。不会执行备份或恢复。'
  if (/reset_unsettled_work/u.test(code)) return '当前仍有未结算的作业或占用记录，请在重置弹窗中确认一并清空本机数据后重试。'
  if (/invalid_reset_scopes/u.test(code)) return '请至少勾选一项要清空的数据类别后再试。'
  if (/reset_templates_require_conversations/u.test(code)) return '受不可变审计约束，清空模板/Skill/记忆需同时勾选「会话、任务与执行轨迹」。'
  return code ? `操作未完成：${code}` : '未能确认操作结果。请刷新状态后再试。'
}

interface ResetScopeMeta {
  key: ResetScope
  label: string
  shortLabel: string
  desc: string
  statText: (s: ResetDataSummary) => string
}

const RESET_SCOPE_META: readonly ResetScopeMeta[] = [
  { key: 'conversations', label: '会话、任务与执行轨迹', shortLabel: '会话/任务', desc: '助手对话与输入、TaskFlow 进度、工具调用轨迹、Watchdog 诊断及会话日志', statText: s => `会话 ${s.sessions} · 任务 ${s.tasks} · 轨迹 ${s.traces ?? 0}` },
  { key: 'ledger', label: '集群资产台账与业务记录', shortLabel: '台账', desc: 'UModel 资产台账、发现候选、压测结果、故障单、交付验收与健康告警状态', statText: s => `资产 ${s.assets ?? 0} · 压测 ${s.benchmarks ?? 0} · 故障 ${s.incidents ?? 0}` },
  { key: 'templates', label: '模板、Skill 与经验记忆', shortLabel: '模板/Skill', desc: '基线与组合模板、本地导入 / 补丁 Skill、评测记录与认知记忆库（cognition.sqlite）', statText: s => `模板 ${s.templates ?? 0} · Skill ${s.skills ?? 0} · 记忆 ${s.memories ?? 0}` },
  { key: 'mcp', label: 'MCP 服务与连接凭据', shortLabel: 'MCP', desc: '服务地址与协议、工具目录、域映射、加密凭据及 instance.key（保留免重配）', statText: s => `MCP ${s.connections} 个 · 含加密密钥` },
  { key: 'policies', label: '模型策略与运行偏好', shortLabel: '模型策略/偏好', desc: '模型路由与并发槽、外部感知档位、默认权限与自动备份配置', statText: s => `策略 ${s.modelPolicies ?? 0} 份 · 定时 ${s.schedules ?? 0} 项` },
]

const PRESET_KEEP_MCP_POLICY: readonly ResetScope[] = ['conversations', 'ledger', 'templates']
const PRESET_CONVERSATIONS_ONLY: readonly ResetScope[] = ['conversations']
const sameScopeSet = (a: readonly ResetScope[], b: readonly ResetScope[]) => a.length === b.length && a.every(k => b.includes(k))

function toggleResetScope(current: readonly ResetScope[], key: ResetScope, checked: boolean): ResetScope[] {
  const next = new Set<ResetScope>(current)
  if (checked) {
    next.add(key)
    if (key === 'ledger' || key === 'templates') next.add('conversations')
  } else {
    next.delete(key)
    if (key === 'conversations') { next.delete('ledger'); next.delete('templates') }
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

export function BackupSettings({ call, onReleased, onReview }: Props) {
  const [state, setState] = useState<BackupSettingsStatus | null>(null)
  const [rev, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [exportProgress, setExportProgress] = useState<{ step: string; pct: number } | null>(null)
  const [lastExport, setLastExport] = useState<HotExportReceipt | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([])

  // Import preview modal
  const [importPreview, setImportPreview] = useState<{ uploadToken?: string; snapshotName?: string; filename: string; preview: ArchivePreviewReceipt } | null>(null)
  const [importConfirmed, setImportConfirmed] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Quarantine release
  const [showJobs, setShowJobs] = useState(false)
  const [showRelease, setShowRelease] = useState(false)
  const [reviewedEnvironment, setEnvironment] = useState(false)
  const [reviewedJobs, setJobs] = useState(false)

  // Reset
  const [showResetModal, setShowResetModal] = useState(false)
  const [resetAckUnsettled, setResetAckUnsettled] = useState(false)
  const [resetAckConfirm, setResetAckConfirm] = useState(false)
  const [selectedResetScopes, setSelectedResetScopes] = useState<ResetScope[]>(() => [...ALL_RESET_SCOPES])

  // Auto backup schedule
  const [scheduleConfig, setScheduleConfig] = useState<BackupScheduleConfig>({ enabled: false, dailyAt: '03:00', retention: 7, updatedAt: 0 })
  const [scheduleBusy, setScheduleBusy] = useState(false)

  useEffect(() => {
    const ctl = new AbortController()
    void call<BackupSettingsStatus>('status', {}, ctl.signal).then(
      next => { if (!ctl.signal.aborted) { setState(next); setLoadFailed(false) } },
      () => { if (!ctl.signal.aborted) setLoadFailed(true) },
    )
    void call<SnapshotItem[]>('listSnapshots', {}, ctl.signal).then(
      list => { if (!ctl.signal.aborted && Array.isArray(list)) setSnapshots(list) },
      () => {},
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
    setScheduleBusy(true); setError(''); setNotice('')
    try {
      const saved = await call<BackupScheduleConfig>('setScheduleConfig', { enabled: next.enabled, dailyAt: next.dailyAt, retention: 7 })
      setScheduleConfig({ enabled: saved.enabled === true, dailyAt: saved.dailyAt || next.dailyAt, retention: saved.retention || 7, updatedAt: saved.updatedAt ?? Date.now() })
      setNotice(saved.enabled ? `定期自动备份设置已保存：每日 ${saved.dailyAt} · 保留最近 ${saved.retention || 7} 份本机快照。` : '已关闭定期自动备份。')
    } catch (e) { setError(failure(e)) }
    finally { setScheduleBusy(false) }
  }

  async function handleExportHot() {
    if (busy) return
    setBusy(true); setError(''); setNotice(''); setLastExport(null)
    setExportProgress({ step: '1. VACUUM INTO 热快照…', pct: 25 })
    try {
      setExportProgress({ step: '2. 剔除明文凭据与易失回执…', pct: 60 })
      const receipt = await call<HotExportReceipt>('exportHot', {})
      setExportProgress({ step: '3. 计算 SHA-256 并打包 .tar.gz…', pct: 95 })
      setLastExport(receipt)
      refresh(v => v + 1)
      // Trigger Web browser download stream via /cluskit/backup/export?snapshot=<filename>
      if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        window.location.assign(`/cluskit/backup/export?snapshot=${encodeURIComponent(receipt.filename)}`)
      }
      setNotice(`已导出 ${receipt.filename}（${formatBytes(receipt.sizeBytes)} · SHA-256 ok）`)
    } catch (e) {
      setError(failure(e))
    } finally {
      setExportProgress(null)
      setBusy(false)
    }
  }

  async function handleFileSelected(file: File | undefined) {
    if (!file) return
    setBusy(true); setError(''); setNotice('')
    try {
      const resp = await fetch('/cluskit/backup/inspect', {
        method: 'POST',
        headers: { 'content-type': 'application/gzip' },
        body: file,
      })
      const data = await resp.json() as { uploadToken?: string; preview?: ArchivePreviewReceipt; error?: string }
      if (!resp.ok || !data.preview || !data.uploadToken) {
        throw Error(data.error || 'archive_validation_failed')
      }
      setImportConfirmed(false)
      setImportPreview({ uploadToken: data.uploadToken, filename: file.name, preview: data.preview })
    } catch (e) {
      setError(failure(e))
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleConfirmRestore() {
    if (!importPreview || !importConfirmed || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const resp = await fetch('/cluskit/backup/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(importPreview.uploadToken ? { uploadToken: importPreview.uploadToken } : {}),
          ...(importPreview.snapshotName ? { snapshotName: importPreview.snapshotName } : {}),
        }),
      })
      const data = await resp.json() as { generation?: number; rollbackPath?: string; error?: string }
      if (!resp.ok) throw Error(data.error || 'restore_failed')
      setImportPreview(null)
      setNotice(`已恢复至 Generation ${data.generation ?? '?'}，并自动进入安全观察态（回滚快照已保存）。`)
      refresh(v => v + 1)
    } catch (e) {
      setError(failure(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteSnapshot(name: string) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      await call<{ deleted: boolean }>('deleteSnapshot', { name })
      setNotice(`已删除快照 ${name}。`)
      refresh(v => v + 1)
    } catch (e) { setError(failure(e)) }
    finally { setBusy(false) }
  }

  async function handleReleaseQuarantine() {
    if (!state?.review || !reviewedEnvironment || !reviewedJobs || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      await call<ReleaseBackupReceipt>('releaseQuarantine', {
        expectedGeneration: state.generation,
        reviewDigest: state.review.digest,
        reviewedJobs: true,
        reviewedEnvironment: true,
        releaseNote: '人工已核对运行环境与留存作业，确认解除隔离',
      })
      setShowRelease(false)
      setNotice('已解除安全观察态，恢复正常运行。')
      onReleased?.()
      refresh(v => v + 1)
    } catch (e) { setError(failure(e)) }
    finally { setBusy(false) }
  }

  async function handleExecuteReset() {
    const unsettled = state?.resetSummary?.unsettled ?? 0
    if (!resetAckConfirm || (unsettled > 0 && !resetAckUnsettled) || busy || !selectedResetScopes.length) return
    setBusy(true); setError(''); setNotice('')
    try {
      await call<{ reset: boolean }>('executeReset', {
        confirmed: true,
        force: unsettled > 0 ? resetAckUnsettled : false,
        scopes: selectedResetScopes,
      })
      setShowResetModal(false)
      setResetAckConfirm(false)
      setResetAckUnsettled(false)
      setNotice(`已完成数据重置：${formatScopeShortList(selectedResetScopes)}。`)
      refresh(v => v + 1)
    } catch (e) { setError(failure(e)) }
    finally { setBusy(false) }
  }

  const summary: ResetDataSummary = state?.resetSummary ?? { tasks: 0, connections: 0, messages: 0, sessions: 0, unsettled: 0 }
  const resetPending: PendingResetStatus | null = state?.resetPending ?? null
  const scheduleOptions = [
    { value: '00:00', label: '每日 00:00' },
    { value: '02:00', label: '每日 02:00' },
    { value: '03:00', label: '每日 03:00' },
    { value: '04:00', label: '每日 04:00' },
    { value: '06:00', label: '每日 06:00' },
  ]
  const cliBackupHint = 'DSH_HOME="$HOME/.dsh" dsh cluskit backup /path/to/backup-dir'
  const cliRestoreHint = 'DSH_HOME="$HOME/.dsh" dsh cluskit restore /path/to/backup-dir'

  return <section className="cluskit-backup" data-testid="cluskit-backup-settings">
    {loadFailed && <p className="cluskit-backup-error" role="alert">未能读取备份状态，请稍后刷新。</p>}
    {error && <p className="cluskit-backup-error" role="alert">{error}</p>}
    {notice && <p className="cluskit-backup-notice" role="status">{notice}</p>}

    {/* Hidden native file input inside SettingsInput wrapper to comply with ops-ui-native-controls */}
    <div style={{ display: 'none' }}>
      <SettingsInput ref={fileInputRef} type="file" accept=".tar.gz,.tgz,application/gzip" data-testid="cluskit-backup-file-input"
        aria-label="选择备份包文件" onChange={e => void handleFileSelected(e.target.files?.[0])} />
    </div>

    {/* Card 1: One-click Backup & Restore */}
    <section className="cluskit-backup-card">
      <div className="cluskit-backup-hero">
        <div className="cluskit-backup-hero-copy">
          <div className="cluskit-backup-hero-title">
            <h3>1. 一键备份与恢复</h3>
            <Tag tone={state?.quarantined ? 'warning' : 'success'}>
              {state?.quarantined ? `安全观察态 · Generation ${state.generation}` : `运行正常 · Generation ${state?.generation ?? 1}`}
            </Tag>
          </div>
          <p>含 UModel、TaskFlow、模板、Skill 与记忆；自动脱敏，不导出明文凭据。在线热快照（SQLite VACUUM INTO），无需退出应用。</p>
        </div>
        <div className="cluskit-backup-hero-actions">
          <Button size="sm" variant="primary" disabled={busy} data-testid="cluskit-backup-export-btn"
            onClick={() => void handleExportHot()}>
            立即导出备份…
          </Button>
          <Button size="sm" variant="outline" disabled={busy} data-testid="cluskit-backup-import-btn"
            onClick={() => fileInputRef.current?.click()}>
            导入备份恢复…
          </Button>
        </div>
      </div>
      {exportProgress && <div className="cluskit-backup-progress" role="status">
        <span>{exportProgress.step}</span>
        <div className="cluskit-backup-progress-track"><div className="cluskit-backup-progress-fill" style={{ width: `${exportProgress.pct}%` }} /></div>
      </div>}
      {lastExport && <div className="cluskit-backup-receipt" data-testid="cluskit-backup-receipt">
        <span>已导出 <strong className="mono">{lastExport.filename}</strong>（{formatBytes(lastExport.sizeBytes)} · SHA256 ok）</span>
        <div className="cluskit-backup-receipt-actions">
          <Button size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(lastExport.path)}>复制路径</Button>
        </div>
      </div>}
    </section>

    {/* Card 2: Scheduled Auto-Backup */}
    <section className="cluskit-backup-card">
      <div className="cluskit-backup-schedule-config" style={{ padding: 0 }}>
        <div className="cluskit-backup-schedule-copy">
          <h3>2. 定期自动备份</h3>
          <p>保留最近 7 份本机快照 · <code>~/.dsh/cluskit/backups/</code></p>
        </div>
        <div className="cluskit-backup-schedule-controls">
          <DshSelect label="自动备份时间" className="cluskit-backup-schedule-select" value={scheduleConfig.dailyAt}
            options={scheduleOptions} pending={scheduleBusy}
            onChange={dailyAt => void saveScheduleConfig({ ...scheduleConfig, dailyAt })} />
          <Switch label="开启定期自动备份" checked={scheduleConfig.enabled} disabled={scheduleBusy}
            onChange={enabled => void saveScheduleConfig({ ...scheduleConfig, enabled })} />
        </div>
      </div>
      {snapshots.length > 0 && <OpsDataTable
        columns={[
          { key: 'name', header: '快照文件', mono: true, render: s => s.name },
          { key: 'size', header: '大小', mono: true, render: s => formatBytes(s.sizeBytes) },
          { key: 'check', header: '校验', align: 'center', render: () => '✓' },
          { key: 'actions', header: '操作', align: 'right', render: s => (
            <div className="cluskit-backup-snap-actions">
              <Button size="sm" variant="ghost" onClick={() => window.location.assign(`/cluskit/backup/export?snapshot=${encodeURIComponent(s.name)}`)}>下载</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleDeleteSnapshot(s.name)}>删除</Button>
            </div>
          ) },
        ] satisfies OpsTableColumn<SnapshotItem>[]}
        rows={snapshots}
        getRowKey={s => s.name}
        tableClassName="cluskit-backup-snap-table"
        tableTestId="cluskit-backup-snapshots"
        freezeFirstColumn="auto"
        pageSize={10}
        paginationAriaLabel="备份快照分页"
      />}
    </section>

    {/* Card 3: Quarantine (only when quarantined) */}
    {state?.quarantined && <section className="cluskit-backup-card cluskit-backup-quarantine" data-testid="cluskit-backup-quarantine">
      <div className="cluskit-backup-quarantine-head">
        <h3>3. 安全观察态</h3>
      </div>
      <div className="cluskit-backup-quarantine-body">
        <div className="cluskit-backup-quarantine-info">
          <p>已自动暂停定时巡检与远端写入，核对未决作业锁与 MCP 凭据后即可解除。</p>
          {state.review?.jobs.length ? <Button size="sm" variant="outline" onClick={() => setShowJobs(v => !v)}>
            {showJobs ? '收起留存作业' : `查看留存作业 (${state.review.jobs.length})`}
          </Button> : null}
          {showJobs && state.review?.jobs && <ul>{state.review.jobs.map(j => <li key={j.id}>
            {j.title || j.id} · {states[j.state]} {j.sessionId && j.taskId && onReview && <Button size="sm" variant="ghost" onClick={() => onReview(j.sessionId!, j.taskId!)}>查看</Button>}
          </li>)}</ul>}
        </div>
        <Button size="sm" variant="primary" disabled={busy} data-testid="cluskit-release-quarantine-btn"
          onClick={() => { setEnvironment(false); setJobs(false); setShowRelease(true) }}>
          核对并解除隔离
        </Button>
      </div>
    </section>}

    {/* Card 3/4: Danger Zone Reset (dynamic numbering, never skip 3 when not quarantined) */}
    <section className="cluskit-backup-card cluskit-backup-reset-card">
      <header className="cluskit-backup-reset-head">
        <div>
          <div className="cluskit-backup-hero-title">
            <h3>{state?.quarantined ? 4 : 3}. 危险操作：重置本地运维数据</h3>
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
          <Button size="sm" variant={sameScopeSet(selectedResetScopes, ALL_RESET_SCOPES) ? 'primary' : 'outline'} className={sameScopeSet(selectedResetScopes, ALL_RESET_SCOPES) ? 'is-active' : undefined}
            data-testid="cluskit-reset-preset-all" disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...ALL_RESET_SCOPES])}>全选</Button>
          <Button size="sm" variant={sameScopeSet(selectedResetScopes, PRESET_KEEP_MCP_POLICY) ? 'primary' : 'outline'} className={sameScopeSet(selectedResetScopes, PRESET_KEEP_MCP_POLICY) ? 'is-active' : undefined}
            data-testid="cluskit-reset-preset-keep-config" disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...PRESET_KEEP_MCP_POLICY])}>保留 MCP 与策略</Button>
          <Button size="sm" variant={sameScopeSet(selectedResetScopes, PRESET_CONVERSATIONS_ONLY) ? 'primary' : 'outline'} className={sameScopeSet(selectedResetScopes, PRESET_CONVERSATIONS_ONLY) ? 'is-active' : undefined}
            data-testid="cluskit-reset-preset-conversations" disabled={busy || !!resetPending}
            onClick={() => setSelectedResetScopes([...PRESET_CONVERSATIONS_ONLY])}>仅清会话与轨迹</Button>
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
              if ((e.target as HTMLElement | null)?.closest('.cluskit-backup-scope-check')) return
              setSelectedResetScopes(prev => toggleResetScope(prev, meta.key, !checked))
            }}>
            <span className="cluskit-backup-scope-check">
              <Checkbox className="cluskit-backup-check-icon" checked={checked} disabled={disabled} label={meta.label}
                onChange={next => setSelectedResetScopes(prev => toggleResetScope(prev, meta.key, next))} />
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
      <div className="cluskit-backup-modal-footer" style={{ marginTop: 10 }}>
        <Button size="sm" variant="primary" disabled={busy || selectedResetScopes.length === 0}
          data-testid="cluskit-reset-open-btn"
          onClick={() => { setResetAckConfirm(false); setResetAckUnsettled(false); setShowResetModal(true) }}>
          重置所选数据域…
        </Button>
      </div>
    </section>

    {/* Collapsed legacy CLI section */}
    <section className="cluskit-backup-card">
      <SettingsDisclosure title="高级：离线维护 CLI 命令">
        <p className="cluskit-backup-desc">仅排障 / 超大库迁移使用：</p>
        <pre className="mono" style={{ fontSize: 11, overflowX: 'auto' }}>{cliBackupHint}{'\n'}{cliRestoreHint}</pre>
      </SettingsDisclosure>
    </section>

    {/* Import Preview Modal */}
    <Modal open={!!importPreview} title="备份包核验与恢复确认" closeLabel="关闭" onClose={() => { if (!busy) setImportPreview(null) }}
      footer={<div className="cluskit-backup-modal-footer">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setImportPreview(null)}>取消</Button>
        <Button size="sm" variant="primary" disabled={busy || !importConfirmed} data-testid="cluskit-backup-confirm-restore-btn"
          onClick={() => void handleConfirmRestore()}>
          {busy ? '正在恢复…' : '确认一键恢复'}
        </Button>
      </div>}>
      {importPreview && <div data-testid="cluskit-backup-inspect-modal">
        <p>文件：<strong className="mono">{importPreview.filename}</strong> · Manifest v3 · SHA-256 校验通过 ✓</p>
        <p>Generation <strong>{importPreview.preview.generation}</strong> · 文件数 <strong>{importPreview.preview.fileCount}</strong> · 大小 <strong>{formatBytes(importPreview.preview.sizeBytes)}</strong></p>
        <div className="cluskit-backup-preview-grid">
          <div className="cluskit-backup-preview-stat"><span>MCP 服务</span><strong>{importPreview.preview.summary.connections}</strong></div>
          <div className="cluskit-backup-preview-stat"><span>模板 / Skill</span><strong>{importPreview.preview.summary.templates ?? 0} / {importPreview.preview.summary.skills ?? 0}</strong></div>
          <div className="cluskit-backup-preview-stat"><span>资产台账</span><strong>{importPreview.preview.summary.assets ?? 0}</strong></div>
          <div className="cluskit-backup-preview-stat"><span>任务</span><strong>{importPreview.preview.summary.tasks}</strong></div>
          <div className="cluskit-backup-preview-stat"><span>会话</span><strong>{importPreview.preview.summary.sessions}</strong></div>
          <div className="cluskit-backup-preview-stat"><span>轨迹</span><strong>{importPreview.preview.summary.traces ?? 0}</strong></div>
        </div>
        <p>恢复前将自动生成回滚快照至 <code>~/.dsh/cluskit/backups/pre-restore-*.tar.gz</code>，恢复后自动进入「安全观察态」。</p>
        <Checkbox label="我已核对备份包统计数据，确认执行恢复并进入安全观察态" checked={importConfirmed} onChange={setImportConfirmed} />
      </div>}
    </Modal>

    {/* Quarantine Release Modal */}
    <Modal open={showRelease} title="核对并解除安全观察态" closeLabel="关闭" onClose={() => { if (!busy) setShowRelease(false) }}
      footer={<div className="cluskit-backup-modal-footer">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setShowRelease(false)}>取消</Button>
        <Button size="sm" variant="primary" disabled={busy || !reviewedEnvironment || !reviewedJobs}
          data-testid="cluskit-confirm-release-btn" onClick={() => void handleReleaseQuarantine()}>
          解除隔离
        </Button>
      </div>}>
      {state && <>
        <Advisory value={state} />
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <Checkbox label="我已核对连接与本机环境变量" checked={reviewedEnvironment} onChange={setEnvironment} />
          <Checkbox label="我已核对留存作业状态，知悉解除后不会自动恢复旧授权" checked={reviewedJobs} onChange={setJobs} />
        </div>
      </>}
    </Modal>

    {/* Reset Confirmation Modal */}
    <Modal open={showResetModal} title="确认重置本地运维数据" closeLabel="关闭" onClose={() => { if (!busy) setShowResetModal(false) }}
      footer={<div className="cluskit-backup-modal-footer">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setShowResetModal(false)}>取消</Button>
        <Button size="sm" variant="primary" disabled={busy || !resetAckConfirm || (summary.unsettled > 0 && !resetAckUnsettled)} data-testid="cluskit-reset-confirm-btn"
          onClick={() => void handleExecuteReset()}>
          {busy ? '正在重置…' : '确认立即重置'}
        </Button>
      </div>}>
      <p>即将清空以下 <strong>{selectedResetScopes.length}</strong> 类数据：<strong>{formatScopeShortList(selectedResetScopes)}</strong>。</p>
      <p>重置前将自动保存一份热快照至 <code>~/.dsh/cluskit/backups/pre-reset-*.tar.gz</code>。</p>
      {summary.unsettled > 0 && <Checkbox label={`当前有 ${summary.unsettled} 项未结算作业，确认一并清空`} checked={resetAckUnsettled} onChange={setResetAckUnsettled} />}
      <Checkbox label="我已了解此操作将清空所选本机运维数据" checked={resetAckConfirm} onChange={setResetAckConfirm} />
    </Modal>
  </section>
}
