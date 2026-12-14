import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { BackupReviewJob, BackupSettingsMethod, BackupSettingsStatus, OfflineBackupHandoff, ReleaseBackupReceipt, ScheduledBackupReceipt } from '../src/settings-backup-contract.ts'
import {Button,Checkbox,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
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
  if (/stale|conflict/u.test(code)) return '核对期间记录已变化。草稿仍在，请重新对照当前记录后确认。'
  if (/overlaps_instance/u.test(code)) return '备份目录与当前实例数据目录重叠，请换用实例之外的目录。'
  if (/absolute_directory/u.test(code)) return '请填写宿主机上的绝对目录路径。'
  if (/publication_unsettled/u.test(code)) return '有成果写入尚未核对，请先查证结果。不会执行备份或恢复。'
  if (/backup_schedule_in_progress/u.test(code)) return '该实例已有离线请求，请先核对其状态。'
  if (/backup_destination_exists/u.test(code)) return '导出目录已经存在，请选择新的目录。'
  if (/archive_directory_required|v3 manifest|manifest file|ENOENT/u.test(code)) return '找不到可用的备份。请检查目录路径和备份内容。'
  return '未能确认操作结果。请刷新状态后再试。'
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
  const commandId = useId(), noteId = useId()
  const [state, setState] = useState<BackupSettingsStatus | null>(null), [rev, refresh] = useState(0)
  const [busy, setBusy] = useState(false), [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [archiveAction, setArchiveAction] = useState<'backup' | 'restore' | null>(null), [targetDir, setDirectory] = useState('')
  const [handoff, setHandoff] = useState<OfflineBackupHandoff | null>(null)
  const [confirmSchedule,setConfirmSchedule]=useState(false)
  const requested=useRef<string|null>(null)
  const [showJobs, setShowJobs] = useState(false), [showRelease, setShowRelease] = useState(false)
  const [note, setNote] = useState(''), [reviewedEnvironment, setEnvironment] = useState(false), [reviewedJobs, setJobs] = useState(false)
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
    if (!state?.quarantined || !reviewDigest || !reviewedEnvironment || !reviewedJobs || !note.trim()) return
    void run(async ctl => {
      const receipt = await call<ReleaseBackupReceipt>('releaseQuarantine',
        { expectedGeneration: state.generation, reviewDigest, reviewedJobs, reviewedEnvironment, releaseNote: note }, ctl.signal)
      if (receipt.generation !== state.generation || !Number.isSafeInteger(receipt.releasedAt)) throw Error('backup_release_receipt_missing')
      if (ctl.signal.aborted) return
      setState({ ...state, quarantined: false, review: null })
      setShowRelease(false);setNote('');setJobs(false);setEnvironment(false)
      setNotice('恢复隔离已解除。原作业、占用与未恢复的授权保持不变。')
      refresh(r => r + 1);onReleased?.()
    })
  }
  if (!state) return <section className="cluskit-backup" data-testid="cluskit-settings-backup">
    <p role="status">{loadFailed ? '未能读取备份与恢复状态。' : '正在读取备份与恢复状态…'}</p>
    {loadFailed && <Button variant="outline" onClick={() => refresh(r => r + 1)}>重试</Button>}
  </section>
  const blocked = state.outstanding.publications > 0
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
          <label htmlFor={noteId}>核对说明</label>
          <SettingsTextarea id={noteId} required maxLength={400} placeholder="说明核对了什么，不要填写口令、令牌或私钥。" value={note} onChange={e => setNote(e.target.value)}/>
          <div className="cluskit-backup-actions"><Button variant="outline" onClick={() => setShowRelease(false)}>暂不解除</Button>
            <Button type="submit" variant="primary" disabled={!note.trim() || !reviewedEnvironment || !reviewedJobs || !reviewDigest}>解除恢复隔离</Button>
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
    {state.lastArchiveFingerprint ? <SettingsDisclosure title="最近一次校验指纹"><p>这是最近一次备份或恢复记录的校验指纹，不代表备份目前仍在原位置。</p><code>{state.lastArchiveFingerprint}</code></SettingsDisclosure>
      : <p>此实例尚无备份校验记录。</p>}
    <SettingsDisclosure title="定期备份"><p>在宿主机的维护窗口安排计划任务，使用每次不同的备份目录。在线实例仍持有排他锁时，离线命令会拒绝备份，不自动停止服务。此页面不会创建或启用计划任务。</p></SettingsDisclosure>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status" aria-live="polite">{notice}</p>}
  </section>
}
