import { describe, expect, it } from 'vitest'
import {
  AssistantPermissionService,
  deliveryActionSpec,
  detectPlanFirstIntent,
  evaluateAssistantPolicy,
  evaluateExternalSensing,
  ExternalSensingService,
  routeRemoteOperationReceipt,
} from '@cluskit/plugin-ops-ui'

describe('V2 Stage 2 — Permission Matrix, External Sensing & Delivery Sign-off', () => {
  it('enforces §5.5 4-tier permission matrix and hard redlines', () => {
    // full-access allows pending_debug batch
    expect(
      evaluateAssistantPolicy({ mode: 'full-access', actionKind: 'pending_debug_batch' }).decision,
    ).toBe('allow')

    // Plan A: full-access allows in_service_disruptive unless user requested plan-first
    expect(
      evaluateAssistantPolicy({ mode: 'full-access', actionKind: 'in_service_disruptive' }),
    ).toMatchObject({ decision: 'allow', hardRedline: false })

    expect(
      evaluateAssistantPolicy({ mode: 'auto-review', actionKind: 'in_service_disruptive' }),
    ).toMatchObject({ decision: 'confirm', hardRedline: true })

    expect(
      evaluateAssistantPolicy({ mode: 'full-access', actionKind: 'destructive' }),
    ).toMatchObject({ decision: 'confirm', hardRedline: true, requiresRiskCheckbox: true })

    // Plan A: full-access allows delivery_signoff unless user requested plan-first
    expect(
      evaluateAssistantPolicy({ mode: 'full-access', actionKind: 'delivery_signoff' }),
    ).toMatchObject({ decision: 'allow', hardRedline: false })

    expect(
      evaluateAssistantPolicy({ mode: 'auto-review', actionKind: 'delivery_signoff' }),
    ).toMatchObject({ decision: 'confirm', hardRedline: true })

    // B7 guard: explicit plan-first overrides full-access
    expect(detectPlanFirstIntent('先给我方案，等我确认后再执行')).toBe(true)
    expect(
      evaluateAssistantPolicy({
        mode: 'full-access',
        actionKind: 'pending_debug_batch',
        userRequestedPlanFirst: true,
      }),
    ).toMatchObject({ decision: 'confirm', hardRedline: true })

    // read-only denies writes and destructive commands
    expect(evaluateAssistantPolicy({ mode: 'read-only', actionKind: 'workspace_write' }).decision).toBe('deny')
    expect(evaluateAssistantPolicy({ mode: 'workspace-write', actionKind: 'workspace_write' }).decision).toBe('allow')
    expect(evaluateAssistantPolicy({ mode: 'auto-review', actionKind: 'write_mcp' }).decision).toBe('confirm')

    // AssistantPermissionService requires explicit confirmation for full-access
    const svc = new AssistantPermissionService()
    expect(svc.mode('s1')).toBe('auto-review')
    expect(() => svc.set('s1', 'full-access')).toThrow('full_access_confirmation_required')
    expect(svc.set('s1', 'full-access', { confirmedFullAccess: true }).mode).toBe('full-access')
  })

  it('enforces §5.7 3-tier external sensing + B6 permanent read-only + §5.8 lock retention', () => {
    const sensing = new ExternalSensingService()
    expect(sensing.get().level).toBe('observe')

    const autoPolicy = sensing.set('auto_readonly')
    expect(
      evaluateExternalSensing(autoPolicy, { sourceKind: 'alert', actionKind: 'read', summary: '高负载告警' }),
    ).toMatchObject({ allowed: true, mode: 'dispatch_readonly' })

    // B6 guard: external sensing NEVER allows write/reboot/config/benchmark
    for (const actionKind of ['write', 'reboot', 'config', 'benchmark'] as const) {
      expect(
        evaluateExternalSensing(autoPolicy, { sourceKind: 'alert', actionKind, summary: '自动重启' }),
      ).toMatchObject({ allowed: false, mode: 'denied_write' })
    }

    // §5.8 lost/unknown/timeout retains physical holds
    expect(
      routeRemoteOperationReceipt({
        operationId: 'op_1',
        targetRefs: ['node:p1c9'],
        state: 'lost',
        holdIds: ['hold_1'],
      }),
    ).toMatchObject({ reconcileRequired: true, retainHold: true, autoReleaseHold: false })

    expect(
      routeRemoteOperationReceipt({
        operationId: 'op_2',
        targetRefs: ['node:p1c9'],
        state: 'succeeded',
        holdIds: ['hold_2'],
      }),
    ).toMatchObject({ reconcileRequired: false, retainHold: false, autoReleaseHold: true })
  })

  it('distinguishes delivery sign-off vs service online (§5.6)', () => {
    expect(deliveryActionSpec({ hasServingMcp: false })).toMatchObject({
      buttonLabel: '签署交付验收',
      serviceAdmission: '实际服务状态：未知',
      serviceState: 'unknown',
      servingAvailable: false,
    })

    expect(deliveryActionSpec({ hasServingMcp: true, userSelectedServing: false })).toMatchObject({
      buttonLabel: '签署交付验收',
      servingAvailable: true,
      allowOnlineToggle: true,
    })

    expect(
      deliveryActionSpec({ hasServingMcp: true, userSelectedServing: true, remoteServiceState: 'online' }),
    ).toMatchObject({
      buttonLabel: '签署交付并上线',
      serviceState: 'online',
    })
  })
})
