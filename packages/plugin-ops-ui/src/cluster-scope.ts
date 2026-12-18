export interface ReplyToTarget {
  quoteMessageId?: string
  quoteExcerpt?: string
  quoteTier: 1 | 2
  questionId?: string
  taskId?: string
  clusterScope?: string
  connectionId?: string
  targetRefs?: string[]
}

export interface ClusterConnectionScope {
  connectionId: string
  displayName: string
  clusterScope: string
  adapterProfile: string
  enabled: boolean
  healthy: boolean
}

export interface ClusterScopeResolution {
  status: 'resolved' | 'ambiguous' | 'none'
  clusterScope: string | null
  connectionId: string | null
  candidates: ClusterConnectionScope[]
  clarifyPrompt: string | null
}

/**
 * V2 §5.10 Multi-cluster `cluster_scope` disambiguation:
 * 1. Explicit `replyTo.clusterScope` / `replyTo.connectionId` takes precedence.
 * 2. Explicit mention of connection displayName or clusterScope in user text resolves uniquely.
 * 3. If only 1 healthy cluster connection exists, auto-selects it.
 * 4. If multiple distinct cluster_scopes exist and none is specified, returns `ambiguous` with a concise clarify prompt.
 */
export function resolveClusterScope(
  userText: string,
  connections: readonly ClusterConnectionScope[],
  replyTo?: Pick<ReplyToTarget, 'clusterScope' | 'connectionId'>,
): ClusterScopeResolution {
  const active = connections.filter((c) => c.enabled && c.healthy)
  if (!active.length) {
    return { status: 'none', clusterScope: null, connectionId: null, candidates: [], clarifyPrompt: null }
  }

  // 1. Inherited from structured replyTo
  if (replyTo?.connectionId) {
    const hit = active.find((c) => c.connectionId === replyTo.connectionId)
    if (hit) {
      return {
        status: 'resolved',
        clusterScope: hit.clusterScope,
        connectionId: hit.connectionId,
        candidates: [hit],
        clarifyPrompt: null,
      }
    }
  }
  if (replyTo?.clusterScope) {
    const hits = active.filter((c) => c.clusterScope === replyTo.clusterScope)
    if (hits.length === 1) {
      return {
        status: 'resolved',
        clusterScope: hits[0]!.clusterScope,
        connectionId: hits[0]!.connectionId,
        candidates: hits,
        clarifyPrompt: null,
      }
    }
    if (hits.length > 1) {
      return {
        status: 'resolved',
        clusterScope: replyTo.clusterScope,
        connectionId: hits[0]!.connectionId,
        candidates: hits,
        clarifyPrompt: null,
      }
    }
  }

  // 2. Explicit mention in user text
  const lower = userText.toLowerCase()
  const mentioned = active.filter(
    (c) =>
      (c.displayName && lower.includes(c.displayName.toLowerCase())) ||
      (c.clusterScope && c.clusterScope !== 'default' && lower.includes(c.clusterScope.toLowerCase())),
  )
  const mentionedScopes = [...new Set(mentioned.map((c) => c.clusterScope))]
  if (mentionedScopes.length === 1 && mentioned[0]) {
    return {
      status: 'resolved',
      clusterScope: mentioned[0].clusterScope,
      connectionId: mentioned[0].connectionId,
      candidates: mentioned,
      clarifyPrompt: null,
    }
  }

  // 3. Single cluster scope across all active connections
  const distinctScopes = [...new Set(active.map((c) => c.clusterScope))]
  if (distinctScopes.length === 1 && active[0]) {
    return {
      status: 'resolved',
      clusterScope: active[0].clusterScope,
      connectionId: active[0].connectionId,
      candidates: active,
      clarifyPrompt: null,
    }
  }

  // 4. Ambiguous across multiple cluster scopes
  const labelList = active.map((c) => `${c.displayName}（${c.clusterScope}）`).join('、')
  return {
    status: 'ambiguous',
    clusterScope: null,
    connectionId: null,
    candidates: active,
    clarifyPrompt: `当前已接入多个集群作用域（${labelList}），请指定本次要操作的集群或连接。`,
  }
}

/**
 * Resolves quote-reply tier:
 * - Tier 1: quoting an assistant bubble that corresponds to an OPEN pending question -> direct deterministic answer.
 * - Auto-degrades to Tier 2 if that question has already been answered/closed.
 * - Tier 2: quoting any general assistant bubble -> carries structured `{ clusterScope, connectionId, targetRefs }`.
 */
export function resolveQuoteReplyTier(
  quote: ReplyToTarget,
  openQuestionIds: ReadonlySet<string>,
): { effectiveTier: 1 | 2; degradedFromTier1: boolean } {
  if (quote.quoteTier === 1 && quote.questionId) {
    if (openQuestionIds.has(quote.questionId)) {
      return { effectiveTier: 1, degradedFromTier1: false }
    }
    return { effectiveTier: 2, degradedFromTier1: true }
  }
  return { effectiveTier: 2, degradedFromTier1: false }
}
