import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssistantInbox, openRuntimeStore, TaskFlowStore } from '@cluskit/plugin-ops-store'

const dirs: string[] = []
const stores: Array<{ close(): void }> = []
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-v2-s2-tf-'))
  dirs.push(dir)
  const rt = openRuntimeStore(dir, 'embedded')
  stores.push(rt)
  return rt.db
}

afterEach(() => {
  while (stores.length) {
    try { stores.pop()!.close() } catch {}
  }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('V2 Stage 2 — TaskFlowStore DAG orchestration', () => {
  it('supports conditional branching, skipped cascades, and counts a multi-Worker TaskFlow as 1 user work', () => {
    const db = tempDb()
    const store = new TaskFlowStore(db)
    const flow = store.createFlow({
      sessionId: 'sess_1',
      title: 'POD1 巡检与条件排查',
      pattern: 'conditional',
      createdFromInputId: 'in_1',
      nodes: [
        { nodeKey: 'nhc', domain: 'discovery', title: 'NHC 体检', objective: '巡检 p1c1..p1c8' },
        {
          nodeKey: 'branch',
          nodeKind: 'condition_branch',
          domain: 'incident',
          title: '异常分流',
          objective: '判断是否需要排查',
          conditionExpr: { kind: 'anomaly', fromNodeKey: 'nhc' },
        },
        { nodeKey: 'diagnose', domain: 'incident', title: '异常排查', objective: '排查异常节点' },
        { nodeKey: 'report', nodeKind: 'summary', domain: 'general', title: '汇总报告', objective: '输出巡检结论' },
      ],
      edges: [
        { fromNodeKey: 'nhc', toNodeKey: 'branch', edgeKind: 'finish_to_start' },
        { fromNodeKey: 'branch', toNodeKey: 'diagnose', edgeKind: 'on_anomaly' },
        { fromNodeKey: 'branch', toNodeKey: 'report', edgeKind: 'on_healthy' },
        { fromNodeKey: 'diagnose', toNodeKey: 'report', edgeKind: 'finish_to_start' },
      ],
    })

    expect(flow.status).toBe('running')
    expect(flow.nodes.find((n) => n.nodeKey === 'nhc')?.status).toBe('queued')
    expect(store.countActiveUserWorks('sess_1')).toEqual({ total: 1, activeFlows: 1, standaloneTasks: 0 })

    // Healthy completion -> branch evaluates false -> diagnose skipped, report queued
    const afterHealthy = store.recordNodeOutcome(flow.flowId, 'nhc', {
      status: 'completed',
      targetOutcome: { ok: ['p1c1', 'p1c2'] },
      outputRef: { anomaly: false },
    })
    expect(afterHealthy.nodes.find((n) => n.nodeKey === 'branch')?.status).toBe('completed')
    expect(afterHealthy.nodes.find((n) => n.nodeKey === 'diagnose')?.status).toBe('skipped')
    expect(afterHealthy.nodes.find((n) => n.nodeKey === 'report')?.status).toBe('queued')

    const done = store.recordNodeOutcome(flow.flowId, 'report', { status: 'completed' })
    expect(done.status).toBe('completed')
    expect(store.countActiveUserWorks('sess_1').total).toBe(0)
    db.close()
  })

  it('handles 7/8 partial failure via excludeFailedAndContinue and retryNode with attempt++', () => {
    const db = tempDb()
    const store = new TaskFlowStore(db)
    const flow = store.createFlow({
      sessionId: 'sess_2',
      title: '8 节点批量配置',
      pattern: 'serial',
      createdFromInputId: 'in_2',
      nodes: [
        { nodeKey: 'cfg', domain: 'configuration', title: '批量配置', objective: '下发模板', joinPolicy: 'all_completed' },
        { nodeKey: 'verify', domain: 'benchmark', title: '复核压测', objective: '验证性能', joinPolicy: 'all_completed' },
      ],
      edges: [{ fromNodeKey: 'cfg', toNodeKey: 'verify', edgeKind: 'finish_to_start' }],
    })

    const partial = store.recordNodeOutcome(flow.flowId, 'cfg', {
      status: 'partial_completed',
      targetOutcome: { ok: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'], failed: ['n8'] },
    })
    expect(partial.status).toBe('blocked_upstream')
    expect(partial.nodes.find((n) => n.nodeKey === 'verify')?.status).toBe('pending_deps')

    // Retry failed-only bumps attempt
    const retried = store.retryNode(flow.flowId, 'cfg', { failedOnly: true })
    expect(retried.nodes.find((n) => n.nodeKey === 'cfg')?.attempt).toBe(2)
    expect(retried.nodes.find((n) => n.nodeKey === 'cfg')?.status).toBe('queued')

    // Record partial again then exclude n8 and continue
    store.recordNodeOutcome(flow.flowId, 'cfg', {
      status: 'partial_completed',
      targetOutcome: { ok: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'], failed: ['n8'] },
    })
    const continued = store.excludeFailedAndContinue(flow.flowId, 'cfg')
    const cfgNode = continued.nodes.find((n) => n.nodeKey === 'cfg')!
    expect(cfgNode.status).toBe('completed')
    expect(cfgNode.targetOutcome?.skipped).toContain('n8')
    expect(continued.nodes.find((n) => n.nodeKey === 'verify')?.status).toBe('queued')
    db.close()
  })

  it('invalidates approval_digest when scope is revised and rejects stale revision approvals', () => {
    const db = tempDb()
    const store = new TaskFlowStore(db)
    const flow = store.createFlow({
      sessionId: 'sess_3',
      title: '审批门控流',
      pattern: 'approval_gated',
      createdFromInputId: 'in_3',
      nodes: [
        { nodeKey: 'gate', nodeKind: 'approval_gate', domain: 'configuration', title: '审批门', objective: '批准变更' },
        { nodeKey: 'apply', domain: 'configuration', title: '执行变更', objective: '应用配置' },
      ],
      edges: [{ fromNodeKey: 'gate', toNodeKey: 'apply', edgeKind: 'on_approved' }],
    })

    expect(flow.status).toBe('waiting_user')
    const revised = store.reviseFlowScope(flow.flowId, { title: '审批门控流（扩容目标）' })
    expect(revised.flowRevision).toBe(2)
    expect(() =>
      store.approveNode(flow.flowId, 'gate', { expectedRevision: 1, approvalDigest: 'sha256:old' }),
    ).toThrow('task_flow_revision_conflict')

    const approved = store.approveNode(flow.flowId, 'gate', { expectedRevision: 2, approvalDigest: 'sha256:rev2' })
    expect(approved.nodes.find((n) => n.nodeKey === 'apply')?.status).toBe('queued')

    const paused = store.pauseFlow(flow.flowId)
    expect(paused.status).toBe('paused')
    const resumed = store.resumeFlow(flow.flowId)
    expect(resumed.status).toBe('running')
    const cancelled = store.cancelFlow(flow.flowId)
    expect(cancelled.status).toBe('cancelled')
    db.close()
  })

  it('keeps executable conditional accept tasks runnable (never auto-completes condition_branch with bound taskId) and emits one receipt', () => {
    const db = tempDb()
    db.writeTx((tx) => {
      tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
    })
    const inbox = new AssistantInbox(db)
    const flows = new TaskFlowStore(db)
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'cond-flow-1',
      content: '你发现下pod2这个超节点p2c[0-9]和p2s[0-3]，没问题就直接纳管',
    })
    const committed = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'cond-flow-req',
      decisions: [
        {
          inputId: admitted.inputId,
          intents: [
            {
              kind: 'accept',
              quote: '你发现下pod2这个超节点p2c[0-9]和p2s[0-3]',
              title: '发现 pod2 超节点资产',
              reply: '受理',
              nodeKey: 'step0',
              dependsOn: [],
              nodeKind: 'task',
            },
            {
              kind: 'accept',
              quote: '没问题就直接纳管',
              title: '发现无异常后纳管 pod2 资产',
              reply: '受理',
              nodeKey: 'step1',
              dependsOn: ['step0'],
              nodeKind: 'condition_branch',
              conditionExpr: '{"kind":"healthy","fromNodeKey":"step0"}',
            },
          ],
        },
      ],
    })

    const replies = inbox.outbox('assistant').filter((x) => x.kind === 'reply')
    expect(replies).toHaveLength(1)
    expect(replies[0]!.content).toContain('已创建任务流（共 2 步）')

    const step0TaskId = committed.results[0]!.taskId!
    const step1TaskId = committed.results[1]!.taskId!
    const flow = flows.flowForTask(step0TaskId)!.flow
    expect(flow.nodes.find((n) => n.nodeKey === 'step1')?.nodeKind).toBe('task')
    expect(flow.edges[0]?.edgeKind).toBe('on_healthy')

    const afterStep0 = flows.recordNodeOutcome(flow.flowId, 'step0', {
      status: 'completed',
      targetOutcome: { ok: ['p2c0'], failed: [] },
      outputRef: { anomaly: false },
    })
    expect(afterStep0.status).toBe('running')
    expect(afterStep0.nodes.find((n) => n.nodeKey === 'step1')?.status).toBe('queued')

    // Also verify bound condition_branch nodes and recoverFlows rescue swallowed queued tasks
    const legacyFlow = flows.createFlow({
      sessionId: 'assistant',
      title: '历史误标条件节点',
      pattern: 'serial',
      createdFromInputId: 'legacy-in',
      nodes: [
        { nodeKey: 'a', domain: 'discovery', title: '发现', objective: '发现' },
        {
          nodeKey: 'b',
          nodeKind: 'condition_branch',
          domain: 'discovery',
          title: '纳管',
          objective: '纳管',
          conditionExpr: { kind: 'healthy', fromNodeKey: 'a' },
        },
      ],
      edges: [{ fromNodeKey: 'a', toNodeKey: 'b', edgeKind: 'finish_to_start' }],
    })
    flows.bindNodeTask(legacyFlow.flowId, 'b', step1TaskId)
    const afterA = flows.recordNodeOutcome(legacyFlow.flowId, 'a', {
      status: 'completed',
      outputRef: { anomaly: false },
    })
    expect(afterA.nodes.find((n) => n.nodeKey === 'b')?.status).toBe('queued')
    expect(afterA.status).toBe('running')

    // Simulate pre-fix swallowed DB state and verify recoverFlows repairs it
    db.writeTx((tx) => {
      tx.prepare("UPDATE task_flow_nodes SET status='completed', output_ref_json=? WHERE flow_id=? AND node_key='b'").run(
        JSON.stringify({ matched: true, anomaly: false, branch: 'healthy' }),
        legacyFlow.flowId,
      )
      tx.prepare("UPDATE task_flows SET status='completed' WHERE flow_id=?").run(legacyFlow.flowId)
    })
    expect(flows.recoverFlows()).toBeGreaterThanOrEqual(1)
    const rescued = flows.getFlow(legacyFlow.flowId)!
    expect(rescued.status).toBe('running')
    expect(rescued.nodes.find((n) => n.nodeKey === 'b')?.status).toBe('queued')
    db.close()
  })
})
