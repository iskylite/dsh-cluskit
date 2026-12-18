import { describe, expect, it } from 'vitest'
import { resolveClusterScope, resolveQuoteReplyTier, type ClusterConnectionScope } from '@cluskit/plugin-ops-ui'

const multiCluster: ClusterConnectionScope[] = [
  { connectionId: 'conn_a', displayName: '集群A-Cluskit', clusterScope: 'cluster-a', adapterProfile: 'cluskit2', enabled: true, healthy: true },
  { connectionId: 'conn_b', displayName: '集群B-Cluskit', clusterScope: 'cluster-b', adapterProfile: 'cluskit2', enabled: true, healthy: true },
]

describe('V2 Stage 2 — Multi-cluster cluster_scope & Quote-Reply tiering', () => {
  it('disambiguates multi-cluster scope via replyTo, explicit mention, or clarify', () => {
    // Ambiguous when neither mentioned nor quoted
    const amb = resolveClusterScope('查一下 p1c9 状态', multiCluster)
    expect(amb.status).toBe('ambiguous')
    expect(amb.clarifyPrompt).toContain('cluster-a')
    expect(amb.clarifyPrompt).toContain('cluster-b')

    // Resolved by explicit mention
    const byText = resolveClusterScope('查一下 cluster-b 的 p1c9 状态', multiCluster)
    expect(byText.status).toBe('resolved')
    expect(byText.clusterScope).toBe('cluster-b')

    // Resolved by structured replyTo inheritance
    const byQuote = resolveClusterScope('继续查这个节点', multiCluster, {
      clusterScope: 'cluster-a',
      connectionId: 'conn_a',
    })
    expect(byQuote.status).toBe('resolved')
    expect(byQuote.connectionId).toBe('conn_a')
  })

  it('resolves Tier 1 open pending question and auto-degrades to Tier 2 when closed', () => {
    const openSet = new Set(['q_open'])
    expect(
      resolveQuoteReplyTier({ quoteTier: 1, questionId: 'q_open', quoteExcerpt: '请选择节点' }, openSet),
    ).toEqual({ effectiveTier: 1, degradedFromTier1: false })

    expect(
      resolveQuoteReplyTier({ quoteTier: 1, questionId: 'q_closed', quoteExcerpt: '请选择节点' }, openSet),
    ).toEqual({ effectiveTier: 2, degradedFromTier1: true })

    expect(
      resolveQuoteReplyTier({ quoteTier: 2, clusterScope: 'cluster-a', targetRefs: ['node:p1c9'] }, openSet),
    ).toEqual({ effectiveTier: 2, degradedFromTier1: false })
  })
})
