export type RemoteOperationState = 'succeeded' | 'failed' | 'timeout' | 'lost' | 'unknown'

export interface RemoteOperationReceiptInput {
  operationId: string
  targetRefs: string[]
  state: RemoteOperationState
  holdIds: string[]
  detail?: string
}

export interface RemoteOperationRouteResult {
  operationId: string
  state: RemoteOperationState
  reconcileRequired: boolean
  retainHold: boolean
  autoReleaseHold: boolean
  userNotice: string
  holdIds: string[]
}

/**
 * V2 §5.8 Remote operation receipt routing:
 * When remote receipt is `timeout` / `lost` / `unknown`, physical holds MUST be retained
 * until explicit reconciliation or manual release, preventing split-brain concurrent writes.
 */
export function routeRemoteOperationReceipt(input: RemoteOperationReceiptInput): RemoteOperationRouteResult {
  const uncertain = input.state === 'lost' || input.state === 'unknown' || input.state === 'timeout'
  if (uncertain) {
    return {
      operationId: input.operationId,
      state: input.state,
      reconcileRequired: true,
      retainHold: true,
      autoReleaseHold: false,
      holdIds: [...input.holdIds],
      userNotice:
        input.detail ||
        `远端执行回执状态为 ${input.state}，系统已保留相关节点占用锁，请核对远端实际状态后再手动释放。`,
    }
  }
  return {
    operationId: input.operationId,
    state: input.state,
    reconcileRequired: false,
    retainHold: false,
    autoReleaseHold: true,
    holdIds: [...input.holdIds],
    userNotice:
      input.detail ||
      (input.state === 'succeeded' ? '远端执行已完成并收到终态回执，可释放节点占用锁。' : '远端执行已明确失败并收到终态回执，可释放节点占用锁。'),
  }
}
