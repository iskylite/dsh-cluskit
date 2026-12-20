export type ExternalSensingLevel = 'off' | 'observe' | 'auto_readonly'

export interface ExternalSensingPolicy {
  level: ExternalSensingLevel
  updatedAt: number
}

export interface ExternalSensingEventInput {
  sourceKind: 'webhook' | 'alert' | 'schedule' | 'subscription'
  actionKind: 'read' | 'write' | 'reboot' | 'config' | 'benchmark'
  summary: string
}

export interface ExternalSensingDecision {
  allowed: boolean
  mode: 'dropped' | 'record_only' | 'dispatch_readonly' | 'denied_write' | 'storm_degraded'
  reason: string
}

export interface StormGuardOptions {
  windowMs?: number
  maxAutoDispatch?: number
}

/**
 * V2 §5.7 External Sensing 3-tier policy + B6 hard guard:
 * External sensing is permanently read-only; even under `auto_readonly`, write/reboot/config/benchmark
 * actions are strictly denied and can never auto-execute.
 */
export function evaluateExternalSensing(
  policy: ExternalSensingPolicy,
  event: ExternalSensingEventInput,
): ExternalSensingDecision {
  if (event.actionKind !== 'read') {
    return {
      allowed: false,
      mode: 'denied_write',
      reason: '外部感知永久只读：禁止由外部事件自动触发写变更、重启或独占压测。',
    }
  }
  if (policy.level === 'off') {
    return {
      allowed: false,
      mode: 'dropped',
      reason: '外部感知已关闭（off）。',
    }
  }
  if (policy.level === 'observe') {
    return {
      allowed: true,
      mode: 'record_only',
      reason: '外部感知处于仅记录模式（observe），仅入账待人工查看。',
    }
  }
  return {
    allowed: true,
    mode: 'dispatch_readonly',
    reason: '外部感知处于自动只读诊断模式（auto_readonly），允许发起只读诊断任务。',
  }
}

export class ExternalSensingService {
  private policy: ExternalSensingPolicy = { level: 'observe', updatedAt: 0 }
  private dispatchTimestamps: number[] = []
  private readonly windowMs: number
  private readonly maxAutoDispatch: number
  constructor(
    private readonly now: () => number = () => Date.now(),
    private settings?: import('./assistant-settings.ts').AssistantSettings,
    storm?: StormGuardOptions,
  ) {
    this.windowMs = storm?.windowMs ?? 60_000
    this.maxAutoDispatch = storm?.maxAutoDispatch ?? 5
  }

  /** True when policy updates are backed by the persistent assistant settings. */
  hasPersistence(): boolean {
    return this.settings !== undefined
  }

  get(): ExternalSensingPolicy {
    const stored = this.settings?.read<ExternalSensingPolicy>('sensing')
    if (stored && (stored.level === 'off' || stored.level === 'observe' || stored.level === 'auto_readonly')) {
      return { level: stored.level, updatedAt: typeof stored.updatedAt === 'number' ? stored.updatedAt : 0 }
    }
    return { ...this.policy }
  }

  /** Evaluate one external event against the current live policy with storm circuit-breaking. */
  decide(event: ExternalSensingEventInput): ExternalSensingDecision {
    const base = evaluateExternalSensing(this.get(), event)
    if (base.mode !== 'dispatch_readonly') return base
    const ts = this.now()
    this.dispatchTimestamps = this.dispatchTimestamps.filter(t => ts - t < this.windowMs)
    if (this.dispatchTimestamps.length >= this.maxAutoDispatch) {
      return {
        allowed: true,
        mode: 'storm_degraded',
        reason: `触发外部感知风暴熔断（${Math.round(this.windowMs / 1000)}s 内自动派发已达 ${this.maxAutoDispatch} 次），已自动降级为 observe 并汇总告警。`,
      }
    }
    this.dispatchTimestamps.push(ts)
    return base
  }

  set(level: ExternalSensingLevel): ExternalSensingPolicy {
    if (level !== 'off' && level !== 'observe' && level !== 'auto_readonly') {
      throw new Error('invalid_external_sensing_level')
    }
    const next = { level, updatedAt: this.now() }
    this.settings?.save('sensing',next)
    this.policy=next
    return this.get()
  }
}

export {routeRemoteOperationReceipt,type RemoteOperationState,type RemoteOperationReceiptInput,type RemoteOperationRouteResult} from '@cluskit/plugin-ops-store'
