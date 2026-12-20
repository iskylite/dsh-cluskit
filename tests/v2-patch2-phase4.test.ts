import { describe, expect, it } from 'vitest'
import { taskLabel } from '../packages/plugin-ops-ui/client/model.ts'
import type { TaskItem } from '../packages/plugin-ops-ui/src/contract.ts'
import { taskStatusZh, flowStatusZh } from '../packages/plugin-ops-ui/client/plain-labels.ts'

describe('V2 Patch 2 Phase 4 (AC92-AC93)', () => {
  it('AC92: taskLabel exclusively uses displayState.badgeText with zero secondary 待确认 override', () => {
    const task: TaskItem = {
      id: 't1',
      title: '发现 p[2,6,7]c[0-9]',
      status: 'waiting_user',
      reason: 'discovery_result',
      controlIntent: 'run',
      revision: 1,
      controlRevision: 1,
      anchorTurnId: null,
      updatedAt: 1000,
      children: [],
      displayState: {
        taskId: 't1',
        domain: 'discovery',
        status: 'waiting_admission',
        badgeText: '待纳管确认',
        tone: 'amber',
        summary: '待核对候选',
        pendingAction: { kind: 'admission', batchId: 'b1', idempotencyKey: 'k1', pendingCount: 14, conflictCount: 2, label: '确认纳管' },
        watchdogAlert: null,
        diagnostic: null,
        reconciled: false,
      },
    }
    const label = taskLabel(task)
    expect(label.text).toBe('待纳管确认')
    expect(label.tone).toBe('amber')
    expect(label.secondary).toBeUndefined()
  })

  it('AC92: plain-labels avoid generic 待确认 fallback', () => {
    expect(taskStatusZh('waiting_user', 'input_required').text).toBe('待补充答复')
    expect(taskStatusZh('waiting_user', 'approval_required').text).toBe('待审批确认')
    expect(flowStatusZh('waiting_user').text).toBe('待补充答复')
  })
})
