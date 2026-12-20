import {
  classifyShellCommand,
  commandPolicy,
  defaultPermissionMode,
  isPermissionMode,
  type PermissionMode,
} from './policy.ts'

export type AssistantActionKind =
  | 'read_mcp'
  | 'workspace_read'
  | 'workspace_write'
  | 'write_mcp'
  | 'pending_debug_batch'
  | 'in_service_disruptive'
  | 'destructive'
  | 'delivery_signoff'
  | 'external_sensing_write'
  | 'shell_command'

export interface AssistantPolicyInput {
  mode: PermissionMode
  actionKind: AssistantActionKind
  command?: string
  inService?: boolean
  userRequestedPlanFirst?: boolean
  reasonHint?: string
}

export interface AssistantPolicyDecision {
  decision: 'allow' | 'confirm' | 'deny'
  hardRedline: boolean
  requiresRiskCheckbox: boolean
  reason: string
}

const PLAN_FIRST_PATTERNS = [
  /先给(?:我)?方案/u,
  /先(?:出|看|列)(?:个)?(?:计划|方案|建议).*?(?:确认|同意|再执行|别执行|不要动|先不动)/u,
  /等我确认(?:后)?再(?:执行|动|做|改)/u,
  /先评估.*?(?:别|不要|先不)(?:动|改|执行)/u,
  /只给方案.*?(?:不|别)执行/u,
  /\bplan\s+first\b/iu,
  /\bwait\s+for\s+(?:my\s+)?confirm/iu,
]

/** B7 guard: detects explicit user intent to review a plan before executing changes. */
export function detectPlanFirstIntent(text: string): boolean {
  const s = text.trim()
  if (!s) return false
  return PLAN_FIRST_PATTERNS.some((re) => re.test(s))
}

/**
 * V2 §5.5 Single Authoritative Permission Matrix (Assistant-only; never affects ordinary sessions).
 * Four tiers: read-only | workspace-write | auto-review (default) | full-access.
 */
export function evaluateAssistantPolicy(input: AssistantPolicyInput): AssistantPolicyDecision {
  const mode = input.mode

  // Permanent hard redline: external sensing is strictly read-only in ALL modes.
  if (input.actionKind === 'external_sensing_write') {
    return {
      decision: 'deny',
      hardRedline: true,
      requiresRiskCheckbox: false,
      reason: '外部事件感知永久仅允许只读诊断，禁止自动写操作或重启。',
    }
  }

  // Read-only actions are always allowed.
  if (input.actionKind === 'read_mcp' || input.actionKind === 'workspace_read') {
    return {
      decision: 'allow',
      hardRedline: false,
      requiresRiskCheckbox: false,
      reason: '只读观测直接放行。',
    }
  }

  // Shell command evaluation
  if (input.actionKind === 'shell_command') {
    const cmd = input.command ?? ''
    const classified = classifyShellCommand(cmd)
    if (classified.risk === 'read') {
      return { decision: 'allow', hardRedline: false, requiresRiskCheckbox: false, reason: '只读诊断命令直接放行。' }
    }
    if (input.userRequestedPlanFirst) {
      return {
        decision: 'confirm',
        hardRedline: true,
        requiresRiskCheckbox: classified.risk === 'destructive',
        reason: '用户要求先给方案确认后再执行：' + (classified.reason || '变更命令'),
      }
    }
    const res = commandPolicy(cmd, { mode, ...(input.inService !== undefined ? { inService: input.inService } : {}) })
    const isHard = classified.risk === 'destructive' || (classified.risk === 'restart' && (input.inService ?? true))
    return {
      decision: res.decision,
      hardRedline: isHard,
      requiresRiskCheckbox: classified.risk === 'destructive',
      reason: res.reason,
    }
  }

  // Workspace file writes
  if (input.actionKind === 'workspace_write') {
    if (mode === 'read-only') {
      return {
        decision: 'deny',
        hardRedline: false,
        requiresRiskCheckbox: false,
        reason: '当前为「仅可查看」模式，禁止修改工作区文件。',
      }
    }
    if (input.userRequestedPlanFirst) {
      return {
        decision: 'confirm',
        hardRedline: true,
        requiresRiskCheckbox: false,
        reason: '用户要求先给方案确认后再执行工作区写入。',
      }
    }
    return { decision: 'allow', hardRedline: false, requiresRiskCheckbox: false, reason: '工作区内写入放行。' }
  }

  // Delivery sign-off: always requires explicit user confirmation (never auto-signed even in full-access).
  if (input.actionKind === 'delivery_signoff') {
    if (mode === 'read-only') {
      return {
        decision: 'deny',
        hardRedline: true,
        requiresRiskCheckbox: false,
        reason: '仅可查看模式禁止签署交付验收。',
      }
    }
    return {
      decision: 'confirm',
      hardRedline: true,
      requiresRiskCheckbox: false,
      reason: '正式交付签收必须由用户显式确认。',
    }
  }

  // Irreversible destruction: always single-card confirmation with risk checkbox (never double cards).
  if (input.actionKind === 'destructive') {
    if (mode === 'read-only') {
      return {
        decision: 'deny',
        hardRedline: true,
        requiresRiskCheckbox: false,
        reason: '仅可查看模式禁止不可逆销毁操作。',
      }
    }
    return {
      decision: 'confirm',
      hardRedline: true,
      requiresRiskCheckbox: true,
      reason: input.reasonHint || '该操作属于高风险变更，请核对目标与影响范围后再决定是否允许执行。',
    }
  }

  // In-service node drain / reboot / exclusive benchmark: always hard redline confirmation.
  if (input.actionKind === 'in_service_disruptive') {
    if (mode === 'read-only') {
      return {
        decision: 'deny',
        hardRedline: true,
        requiresRiskCheckbox: false,
        reason: '仅可查看模式禁止在役节点隔离、重启或独占压测。',
      }
    }
    return {
      decision: 'confirm',
      hardRedline: true,
      requiresRiskCheckbox: false,
      reason: input.reasonHint || '在役生产节点隔离/重启/独占压测必须经用户单卡确认。',
    }
  }

  // B7 guard: explicit user plan-first request overrides full-access for any write/batch action.
  if (input.userRequestedPlanFirst) {
    return {
      decision: 'confirm',
      hardRedline: true,
      requiresRiskCheckbox: false,
      reason: '用户已明确要求先给方案并等待确认后再执行。',
    }
  }

  // Pending-debug batch config / reboot / exclusive benchmark OR standard write_mcp
  if (mode === 'read-only') {
    return {
      decision: 'deny',
      hardRedline: false,
      requiresRiskCheckbox: false,
      reason: '当前为「仅可查看」模式，禁止远端写变更。',
    }
  }
  if (mode === 'full-access') {
    return {
      decision: 'allow',
      hardRedline: false,
      requiresRiskCheckbox: false,
      reason:
        input.actionKind === 'pending_debug_batch'
          ? '完全权限模式放行待调测节点批量配置/重启/独占压测。'
          : '完全权限模式放行常规远端写变更。',
    }
  }
  return {
    decision: 'confirm',
    hardRedline: false,
    requiresRiskCheckbox: false,
    reason: input.reasonHint || '当前权限模式要求远端写变更经用户确认后执行。',
  }
}

export interface PermissionModeRecord {
  sessionId: string
  mode: PermissionMode
  updatedAt: number
  confirmedFullAccess: boolean
}

/**
 * Independent assistant-only permission state service.
 * Bound onto Cordis context as `assistantPermission` so `policy.ts:permissionModeFor` reads it seamlessly.
 */
export class AssistantPermissionService {
  private readonly modes = new Map<string, PermissionModeRecord>()

  constructor(private readonly now: () => number = () => Date.now(), private settings?:import('./assistant-settings.ts').AssistantSettings) {}

  mode(sessionId: string): PermissionMode {
    return this.get(sessionId).mode
  }

  get(sessionId: string): PermissionModeRecord {
    const saved = this.settings?.read<PermissionModeRecord>('permission:' + sessionId)
    if (saved) return saved
    const local = this.modes.get(sessionId)
    if (local) return local
    // A brand-new assistant session inherits the owner's configured default.
    // Only the independent per-session record can override it afterwards.
    const preferences = this.settings?.read<{ defaultPermissionMode?: unknown }>('assistant_preferences')
    const preferenceMode = isPermissionMode(preferences?.defaultPermissionMode)
      ? preferences.defaultPermissionMode
      : undefined
    const legacy = preferenceMode
      ? undefined
      : this.settings?.read<{ mode?: unknown }>('default_permission_mode')
    const mode = preferenceMode ?? (isPermissionMode(legacy?.mode) ? legacy.mode : defaultPermissionMode)
    return {
      sessionId,
      mode,
      updatedAt: 0,
      confirmedFullAccess: false,
    }
  }

  set(sessionId: string, nextMode: PermissionMode, opts: { confirmedFullAccess?: boolean } = {}): PermissionModeRecord {
    if (!isPermissionMode(nextMode)) throw new Error('invalid_permission_mode')
    if (nextMode === 'full-access' && !opts.confirmedFullAccess) {
      throw new Error('full_access_confirmation_required')
    }
    const record: PermissionModeRecord = {
      sessionId,
      mode: nextMode,
      updatedAt: this.now(),
      confirmedFullAccess: nextMode === 'full-access' ? true : Boolean(this.get(sessionId).confirmedFullAccess),
    }
    this.settings?.save('permission:'+sessionId,record)
    this.modes.set(sessionId, record)
    return record
  }
}
