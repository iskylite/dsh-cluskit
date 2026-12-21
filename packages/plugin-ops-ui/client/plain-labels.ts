/** V2 标准人话状态与文案词典（对齐 SVG 20 / 22）：禁止在主界面暴露内部枚举与原始 UUID。 */

const DOMAIN_ZH: Record<string, string> = {
  discovery: '资产发现域',
  configuration: '配置与固件域',
  benchmark: '基准压测域',
  incident: '故障排查域',
  delivery: '交付上线域',
  pod_delivery: '交付上线域',
  general: '通用探索域',
  platform: '平台能力域',
}

const PATTERN_ZH: Record<string, string> = {
  serial: '串行编排',
  parallel: '并行编排',
  conditional: '条件分支',
  approval_gated: '审批门控',
  hybrid: '串并行混合',
}

const LIFECYCLE_ZH: Record<string, string> = {
  pending_admission: '待纳管',
  pending_review: '待复核',
  pending_identity: '待识别',
  pending_debug: '待调测',
  debugging: '调测中',
  pending_delivery: '待交付',
  in_service: '在役',
  maintenance: '维护中',
  retired: '已退役',
  unknown: '未知',
}

const HEALTH_ZH: Record<string, string> = {
  healthy: '健康',
  degraded: '降级',
  unhealthy: '异常',
  unknown: '未知',
}

const SERVING_ZH: Record<string, string> = {
  online: '在线服务',
  degraded: '服务降级',
  offline: '已下线',
  unknown: '服务状态未知',
}

export function domainZh(domain?: string | null): string {
  if (!domain) return '通用探索域'
  return DOMAIN_ZH[domain] ?? '通用探索域'
}

export function patternZh(pattern?: string | null): string {
  if (!pattern) return '动态编排'
  return PATTERN_ZH[pattern] ?? '动态编排'
}

export function lifecycleZh(state?: string | null): string {
  if (!state) return '未知'
  return LIFECYCLE_ZH[state] ?? '未知'
}

export function healthZh(state?: string | null): string {
  if (!state) return '未知'
  return HEALTH_ZH[state] ?? '未知'
}

export function servingZh(state?: string | null): string {
  if (!state) return '服务状态未知'
  return SERVING_ZH[state] ?? '服务状态未知'
}

export function taskStatusZh(status?: string | null, reason?: string | null, controlIntent?: string | null): {
  text: string
  tone: 'green' | 'amber' | 'red' | 'blue' | 'gray'
} {
  if (controlIntent === 'pause' && status !== 'completed' && status !== 'cancelled') {
    return { text: '已暂停', tone: 'amber' }
  }
  switch (status) {
    case 'completed':
    case 'succeeded':
    case 'accepted':
      return { text: '已完成', tone: 'green' }
    case 'partial_completed':
      return { text: '部分完成', tone: 'amber' }
    case 'waiting_user':
      if (reason === 'approval_required') return { text: '待审批确认', tone: 'amber' }
      if (reason === 'delivery_required') return { text: '待交付验收', tone: 'amber' }
      return { text: '待补充答复', tone: 'amber' }
    case 'active':
    case 'running':
    case 'in_progress':
      return { text: reason === 'queued' ? '排队中' : '进行中', tone: 'blue' }
    case 'queued':
    case 'pending':
      return { text: '排队中', tone: 'gray' }
    case 'pending_deps':
    case 'blocked_upstream':
      return { text: '等待上游', tone: 'amber' }
    case 'paused':
      return { text: '已暂停', tone: 'amber' }
    case 'interrupted':
      if (reason === 'waiting_dependencies') return { text: '执行受阻', tone: 'red' }
      if (reason === 'input_required') return { text: '待补充答复', tone: 'amber' }
      if (reason === 'run_failed' || reason === 'budget_exhausted') return { text: '执行失败', tone: 'red' }
      if (reason === 'reconciliation_required') return { text: '待核对状态', tone: 'amber' }
      return { text: '已中断', tone: 'red' }
    case 'failed':
    case 'error':
      return { text: '执行失败', tone: 'red' }
    case 'cancelled':
    case 'skipped':
      return { text: status === 'skipped' ? '已跳过' : '已取消', tone: 'gray' }
    default:
      return { text: '处理中', tone: 'gray' }
  }
}

export function flowStatusZh(status?: string | null): {
  text: string
  tone: 'green' | 'amber' | 'red' | 'blue' | 'gray'
} {
  switch (status) {
    case 'completed':
      return { text: '已完成', tone: 'green' }
    case 'running':
      return { text: '进行中', tone: 'blue' }
    case 'waiting_user':
      return { text: '待补充答复', tone: 'amber' }
    case 'blocked_upstream':
      return { text: '上游受阻', tone: 'amber' }
    case 'paused':
      return { text: '已暂停', tone: 'amber' }
    case 'failed':
      return { text: '执行失败', tone: 'red' }
    case 'cancelled':
      return { text: '已取消', tone: 'gray' }
    default:
      return { text: '进行中', tone: 'gray' }
  }
}

export function nodeStatusZh(status?: string | null) {
  return taskStatusZh(status)
}

export function formatShortTime(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function compactRef(id?: string | null): string {
  if (!id) return ''
  return id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id
}

/** 将 Worker 派发 JSON 信封（purpose=readonly_worker）格式化为人类可读的任务指令文本。 */
export function formatWorkerPromptText(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{') || !trimmed.includes('"readonly_worker"')) return raw
  let parsed: Record<string, unknown>
  try {
    const value = JSON.parse(trimmed)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return raw
    parsed = value as Record<string, unknown>
  } catch {
    return raw
  }
  if (parsed.purpose !== 'readonly_worker') return raw

  const lines: string[] = []
  const sessionReused = parsed.sessionReused === true
  const req = typeof parsed.requirements === 'string' ? parsed.requirements.trim() : ''
  if (!sessionReused) {
    if (req) {
      lines.push(req)
    } else if (Array.isArray(parsed.inputs)) {
      const ownText = parsed.inputs
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter(x => x.inputMode !== 'context' && typeof x.content === 'string' && x.content.trim())
        .map(x => String(x.content).trim())
        .join('\n')
      if (ownText) lines.push(ownText)
    }

    const criteria = typeof parsed.acceptanceCriteria === 'string' ? parsed.acceptanceCriteria.trim() : ''
    if (criteria && criteria !== req) lines.push(`验收标准：${criteria}`)
  }

  let hasDelta = false
  if (Array.isArray(parsed.answers) && parsed.answers.length > 0) {
    const ans = parsed.answers
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map(a => (typeof a.answer === 'string' ? a.answer.trim() : ''))
      .filter(Boolean)
    if (ans.length > 0) {
      lines.push(`补充回答：${ans.join('；')}`)
      hasDelta = true
    }
  }

  if (parsed.ownerRework && typeof parsed.ownerRework === 'object') {
    const reason = (parsed.ownerRework as Record<string, unknown>).reason
    if (typeof reason === 'string' && reason.trim()) {
      lines.push(`返工说明：${reason.trim()}`)
      hasDelta = true
    }
  }

  if (sessionReused && !hasDelta && Array.isArray(parsed.inputs)) {
    const ownText = parsed.inputs
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .filter(x => x.inputMode !== 'context' && typeof x.content === 'string' && x.content.trim())
      .map(x => String(x.content).trim())
      .join('\n')
    if (ownText) {
      lines.push(ownText)
      hasDelta = true
    }
  }

  if (Array.isArray(parsed.excludedTargets) && parsed.excludedTargets.length > 0) {
    const excluded = parsed.excludedTargets.map(String).filter(Boolean)
    if (excluded.length > 0) lines.push(`已剔除目标：${excluded.join('、')}`)
  }

  if (sessionReused && lines.length === 0) return '继续执行当前任务'
  return lines.length > 0 ? lines.join('\n') : raw
}
