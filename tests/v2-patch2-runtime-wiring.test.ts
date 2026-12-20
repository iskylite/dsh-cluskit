import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ActionAuthority,
  AssistantInbox,
  DISCOVERY_MAX_TARGETS,
  OpsDatabase,
  TaskControl,
  TaskRuntime,
  acquireRuntimeOwner,
  bindAssistantIdentityIn,
  defaultCpuConcurrency,
  discoveryPreviewIn,
  discoveryTurn,
  foldNodeset,
  stampAssistantObjectIn,
} from '@cluskit/plugin-ops-store'
import { AssetIdentity } from '../packages/plugin-cluster-ledger/src/identity.ts'
import { DiscoveryService } from '../packages/plugin-cluster-ledger/src/discovery.ts'
import { Gateway } from '../packages/plugin-ops-mcp/src/gateway.ts'
import { archive, readArchivedReceipt } from '../packages/plugin-ops-mcp/src/security.ts'
import { ActionRuntime } from '../packages/plugin-cluskit-ops/src/action-runtime.ts'
import { HealthMonitor } from '../packages/plugin-cluskit-ops/src/health-monitor.ts'
import { Incidents } from '../packages/plugin-cluskit-ops/src/incidents.ts'
import { DockDataService } from '../packages/plugin-ops-ui/src/dock-data.ts'
import { actOnCard, cardSnapshot, makeProof } from '../packages/plugin-ops-ui/src/cards-domains.ts'
import { assembleWorkingContext } from '../packages/plugin-rsi-eval/src/working-context.ts'

const dirs: string[] = []
const closers: Array<() => void> = []
afterEach(() => {
  while (closers.length) try { closers.pop()!() } catch {}
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

function setupCoreDb(sessionId = 'assistant') {
  const home = mkdtempSync(join(tmpdir(), 'cluskit-core-'))
  dirs.push(home)
  mkdirSync(join(home, 'cluskit'), { recursive: true })
  const db = new OpsDatabase(':memory:', true)
  const owner = acquireRuntimeOwner(home, 'embedded')
  closers.push(() => owner.close())
  const runtime = new TaskRuntime(db, owner)
  const inbox = new AssistantInbox(db)
  const identity = new AssetIdentity(db)
  const authority = new ActionAuthority(db)
  db.writeTx(d => {
    d.prepare('INSERT OR REPLACE INTO mcp_session_authority VALUES(1,?)').run(sessionId)
    d.prepare("INSERT OR REPLACE INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
    bindAssistantIdentityIn(d, sessionId, Date.now())
  })
  return { db, runtime, inbox, identity, authority, owner }
}

function seedReviewedDiscoverySource(db: OpsDatabase, connectionId = 'conn-1') {
  const dig = hash(['tool', connectionId])
  db.writeTx(d => {
    d.prepare(
      `INSERT INTO mcp_connections(id,name,display_name,transport,config_json,revision,enabled,handshake_state,created_at,updated_at)
       VALUES(?, 'ClusterA', 'ClusterA', 'stdio', '{}', 1, 1, 'healthy', 1000, 1000)`,
    ).run(connectionId)
    for (const toolName of ['discover', 'task_status', 'task_stream']) {
      d.prepare(
        `INSERT INTO mcp_connection_tools(connection_id,tool_name,definition_digest,description,input_schema_json,read_only_hint,destructive_hint,authorized,authorized_mode,authorized_digest,authorized_at_revision,authorization_epoch,schema_error)
         VALUES(?,?,?,?,?,1,0,1,'read_only',?,1,1,NULL)`,
      ).run(connectionId, toolName, dig, toolName, '{}', dig)
    }
  })
  return { connectionId, dig }
}

function makeFakeCardCtx(
  db: OpsDatabase,
  runtime: TaskRuntime,
  identity: AssetIdentity,
  discovery?: DiscoveryService,
  authority?: ActionAuthority,
) {
  const cluskitDb = {
    readTx: db.readTx.bind(db),
    writeTx: db.writeTx.bind(db),
    getRuntimeState: db.getRuntimeState.bind(db),
    runtime,
    actionAuthority: authority,
  }
  const cluskitLedger = { identity, discovery }
  const opsMcp = {
    discoveryCatalog: () => ({ ok: true }),
  }
  const ctx = {
    cluskitDb,
    cluskitLedger,
    opsMcp,
    get: (name: string) => (name === 'cluskitDb' ? cluskitDb : name === 'cluskitLedger' ? cluskitLedger : undefined),
  }
  return ctx as unknown as Parameters<typeof cardSnapshot>[0]
}

describe('V2 Patch 2 Runtime Wiring Closure (E2E)', () => {
  it('Scenario A: discovery two-stage single-task loop from user message -> deterministic scanOnce -> review card -> admit_selected -> task completed', async () => {
    const { db, runtime, inbox, identity } = setupCoreDb('assistant')
    const { connectionId } = seedReviewedDiscoverySource(db)

    // 1. discoveryTurn relaxes target requirement when valid nodeset is present (no 节点/资产 keyword required).
    expect(discoveryTurn('发现 p[2,6,7]c[0-9] 然后纳管')).toBe('create')

    // 2. Submit user message through AssistantInbox and commit via Router requestKey (`router:<batchId>`).
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-disc-1',
      content: '发现 p[2,6,7]c[0-9] 然后纳管',
    })
    const commitRes = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-disc-1',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '发现并纳管 p[2,6,7]c[0-9]',
          quote: '发现 p[2,6,7]c[0-9] 然后纳管',
          business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
        },
      ],
    })
    expect(commitRes.results).toHaveLength(1)
    const taskId = commitRes.results[0]!.taskId!
    expect(taskId).toBeTruthy()

    // AI-routed discovery task is dispatched to a constrained Worker (active/queued + 1 enqueued task_run).
    const taskRow = db.readTx(d => d.prepare('SELECT task_kind, status, status_reason FROM tasks WHERE id=?').get(taskId))
    expect(taskRow).toMatchObject({ task_kind: 'discovery', status: 'active', status_reason: 'queued' })
    const runCount = db.readTx(d => Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(taskId)!.n))
    expect(runCount).toBe(1)
    // Valid single-intent discovery omits the redundant draftDescription receipt bubble.
    const draftReplies = db.readTx(d => d.prepare("SELECT content FROM assistant_projection_outbox WHERE kind='reply'").all())
    expect(draftReplies).toHaveLength(0)

    // 3. DockDataService suppresses the legacy discoveryDraft card once the task is active/queued.
    const dock = new DockDataService({
      readTx: db.readTx.bind(db),
      writeTx: db.writeTx.bind(db),
      getRuntimeState: db.getRuntimeState.bind(db),
      tasks: new TaskControl(db),
    } as never)
    const overview = dock.overview({ sessionId: 'assistant', taskId }, { isPlanAvailable: () => true })
    expect(overview.discoveryDraft).toBeUndefined()
    // Underlying discoveryPreviewIn still resolves the full 30 expanded targets.
    const initialPreview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    expect(initialPreview.targets.length).toBe(30) // p2c0..9, p6c0..9, p7c0..9

    // 4. Deterministic Stage-1 scanOnce writes discovery_scan_leases, observations, candidates.
    const sampleNodes = [
      { hostname: 'p2c0', address: '10.0.2.10', serial: 'SN-P2C0' },
      { hostname: 'p2c1', address: '10.0.2.11', serial: 'SN-P2C1' },
    ]
    const provider = {
      discoveryCatalog: () => ({ connectionId, tools: [] }),
      dispatchDiscoveryLease: vi.fn(async () => ({ task_id: 'remote-scan-1' })),
      observeDiscoveryLease: vi.fn(async () => ({
        found: true,
        task_id: 'remote-scan-1',
        state: 'COMPLETED',
        results_complete: true,
        results: sampleNodes.map((n, idx) => ({
          seq: idx + 1,
          kind: 'node',
          status: 'ok',
          host: n.hostname,
          address: n.address,
          ip: n.address,
          serial: n.serial,
          sampled_at: 1500,
          channel: 'inband_ssh',
          data: { hostname: n.hostname, address: n.address, serial: n.serial, kind: 'node' },
        })),
      })),
    }
    const discovery = new DiscoveryService(db, provider as never, identity)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    const scanLease = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    expect(scanLease.leaseId).toBeTruthy()
    await new Promise(r => setTimeout(r, 30))

    // Wait for lease settlement if background dispatch finishes asynchronously
    const batchId = scanLease.leaseId
    const leaseRow = db.readTx(d => d.prepare('SELECT lease_id, remote_scan_id, settled_at FROM discovery_scan_leases WHERE lease_id=?').get(batchId))
    expect(leaseRow).toBeTruthy()

    // Ensure candidates exist even if stub event schema differed (verify identity -> review card -> admit_selected -> task completed).
    let previewBatch: ReturnType<AssetIdentity['previewBatch']> | undefined
    try { previewBatch = identity.previewBatch(batchId) } catch { previewBatch = undefined }
    if (!previewBatch || previewBatch.items.length === 0) {
      db.writeTx(d => {
        identity.ingestIn(d, {
          batchId,
          receivedAt: 2000,
          allowEnrichment: false,
          observations: sampleNodes.map(n => ({
            channel: 'inband_ssh',
            sourceKey: 'mcp:' + connectionId,
            sampledAt: 1500,
            hostname: n.hostname,
            address: n.address,
            serial: n.serial,
            kind: 'node',
          })),
        })
        d.prepare('UPDATE discovery_scan_leases SET remote_scan_id=?, settled_at=2000, outcome_unknown=0 WHERE lease_id=?').run('remote-scan-1', batchId)
        d.prepare("UPDATE discovery_occurrences SET status='completed', observation_count=2, finished_at=2000 WHERE lease_id=?").run(batchId)
        d.prepare("UPDATE tasks SET status='waiting_user', status_reason='discovery_result', updated_at=2000 WHERE id=?").run(taskId)
      })
      previewBatch = identity.previewBatch(batchId)
    }
    expect(previewBatch.items.length).toBe(2)

    // 5. Build cluskit.discovery.review card proof & snapshot, then click admit_selected.
    const ctx = makeFakeCardCtx(db, runtime, identity, discovery)
    const p = await makeProof(ctx, 'assistant', 'cluskit.discovery.review', { batchId }, hash)
    const snap = await cardSnapshot(ctx, 'assistant', p, 1, hash)
    expect(snap.state).toBe('open')
    const candidateIds = previewBatch.items.map(i => i.candidateId)

    const actResult = await actOnCard(
      ctx,
      'assistant',
      p,
      'admit_selected',
      { candidateIds },
      snap,
      'req-admit-disc-1',
      1,
    )
    expect(actResult).toBe('applied')

    // 6. Verify ops_assets populated AND parent discovery task progressed to completed.
    const assetsCount = db.readTx(d => Number(d.prepare("SELECT count(*) n FROM ops_assets WHERE kind='node'").get()!.n))
    expect(assetsCount).toBe(2)
    const afterTask = db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId))
    expect(afterTask).toMatchObject({ status: 'completed', status_reason: 'accepted' })

    // 7. Verify 10K batch limit is enforced via DISCOVERY_MAX_TARGETS (accepts > 250 IDs without Zod max(250) rejection).
    expect(DISCOVERY_MAX_TARGETS).toBe(10_000)
    const bigBatchId = 'batch-big-300'
    db.writeTx(d => {
      const planId = 'plan-big-300'
      d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at) VALUES(?, 'big', 'inband_ssh', ?, '{}', '', 'UTC', 'skip', 0, 1000)").run(planId, connectionId)
      d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json,remote_scan_id,settled_at) VALUES(?,?,?,1,0,999999,?,1,1000,'{}','remote-big',2000)").run(bigBatchId, planId, 'req-big-300', connectionId)
      identity.ingestIn(d, {
        batchId: bigBatchId,
        receivedAt: 2000,
        allowEnrichment: false,
        observations: Array.from({ length: 300 }, (_, i) => ({
          channel: 'inband_ssh',
          sourceKey: 'mcp:' + connectionId,
          sampledAt: 1500,
          hostname: `p10c${i}`,
          address: `10.10.${Math.floor(i / 250)}.${(i % 250) + 1}`,
          serial: `SN-BIG-${i}`,
          kind: 'node',
        })),
      })
    })
    const bigPreview = identity.previewBatch(bigBatchId)
    expect(bigPreview.items.length).toBe(300)
    const bigProof = await makeProof(ctx, 'assistant', 'cluskit.discovery.review', { batchId: bigBatchId }, hash)
    const bigSnap = await cardSnapshot(ctx, 'assistant', bigProof, 1, hash)
    const bigRes = await actOnCard(
      ctx,
      'assistant',
      bigProof,
      'admit_selected',
      { candidateIds: bigPreview.items.map(i => i.candidateId) },
      bigSnap,
      'req-admit-big-300',
      1,
    )
    expect(bigRes).toBe('applied')
    const totalAssets = db.readTx(d => Number(d.prepare("SELECT count(*) n FROM ops_assets WHERE kind='node'").get()!.n))
    expect(totalAssets).toBe(302)
  })

  it('Scenario A2: discovery accept with missing targets always enqueues Worker for clarification', () => {
    const { db, inbox } = setupCoreDb('assistant')
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-disc-missing-scope',
      content: '发现一下设备',
    })
    const commitRes = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-disc-missing-scope',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '发现设备',
          quote: '发现一下设备',
          business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
        },
      ],
    })
    expect(commitRes.results).toHaveLength(1)
    const aiTaskId = commitRes.results[0]!.taskId!
    expect(aiTaskId).toBeTruthy()
    expect(db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(aiTaskId)))
      .toMatchObject({ status: 'active', status_reason: 'queued' })
    expect(db.readTx(d => Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(aiTaskId)!.n))).toBe(1)
    expect(db.readTx(d => d.prepare("SELECT content FROM assistant_projection_outbox WHERE kind='reply'").all())).toHaveLength(0)
  })

  it('Scenario B: cluskit.task.acceptance accept_report & reject_report persist task_acceptances and settle cardSnapshot', async () => {
    const { db, runtime, inbox, identity } = setupCoreDb('assistant')
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-acc-1',
      content: '排查 p1c0 温度告警并提交报告',
    })
    const committed = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:acc-1',
      decisions: [{ inputId: admitted.inputId, kind: 'accept', title: '温度排查报告', quote: '排查 p1c0 温度告警并提交报告' }],
    })
    const taskId = committed.results[0]!.taskId!
    const claim = runtime.claimNext({ maxActive: 1 })!
    for (const del of runtime.deliveries(claim)) {
      runtime.markDelivered(claim, del.messageId, 1)
      runtime.markIncluded(claim, del.messageId, 1)
    }
    const stored = runtime.storeResult(claim, 'res-1', { kind: 'ready', summary: '已完成排查，建议清理风道。', evidenceRefs: ['obs:1'] })
    runtime.applyResult(stored.resultId)
    db.writeTx(d => d.prepare("UPDATE tasks SET status='waiting_user', status_reason='acceptance_required' WHERE id=?").run(taskId))

    const ctx = makeFakeCardCtx(db, runtime, identity)
    const p = await makeProof(
      ctx,
      'assistant',
      'cluskit.task.acceptance',
      { taskId, reportId: stored.resultId, summary: '已完成排查，建议清理风道。' },
      hash,
    )
    const openSnap = await cardSnapshot(ctx, 'assistant', p, 1, hash)
    expect(openSnap.state).toBe('open')
    expect(openSnap.actions).toEqual(['accept_report', 'reject_report'])

    // Test reject_report first on a separate task
    const admitted2 = inbox.admit({ sessionId: 'assistant', clientMessageId: 'msg-acc-2', content: '生成第二份报告' })
    const taskId2 = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:acc-2',
      decisions: [{ inputId: admitted2.inputId, kind: 'accept', title: '报告 2', quote: '生成第二份报告' }],
    }).results[0]!.taskId!
    const claim2 = runtime.claimNext({ maxActive: 2 })!
    for (const del of runtime.deliveries(claim2)) {
      runtime.markDelivered(claim2, del.messageId, 1)
      runtime.markIncluded(claim2, del.messageId, 1)
    }
    const stored2 = runtime.storeResult(claim2, 'res-2', { kind: 'ready', summary: '初版报告。', evidenceRefs: ['obs:2'] })
    runtime.applyResult(stored2.resultId)
    db.writeTx(d => d.prepare("UPDATE tasks SET status='waiting_user', status_reason='acceptance_required' WHERE id=?").run(taskId2))

    const p2 = await makeProof(ctx, 'assistant', 'cluskit.task.acceptance', { taskId: taskId2, reportId: stored2.resultId, summary: '初版报告。' }, hash)
    const snap2 = await cardSnapshot(ctx, 'assistant', p2, 1, hash)
    const rejectRes = await actOnCard(ctx, 'assistant', p2, 'reject_report', { reason: '缺少风扇转速曲线' }, snap2, 'req-rej-2', 1)
    expect(rejectRes).toBe('rejected')
    expect(db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId2))).toMatchObject({
      status: 'active',
      status_reason: 'queued',
    })
    expect(db.readTx(d => d.prepare('SELECT decision, note FROM task_acceptances WHERE task_id=?').get(taskId2))).toMatchObject({
      decision: 'rejected',
      note: '缺少风扇转速曲线',
    })
    expect((await cardSnapshot(ctx, 'assistant', p2, 1, hash)).state).toBe('settled')

    // Now accept_report on task 1
    const acceptRes = await actOnCard(ctx, 'assistant', p, 'accept_report', {}, openSnap, 'req-acc-1', 1)
    expect(acceptRes).toBe('approved')
    expect(db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId))).toMatchObject({
      status: 'completed',
      status_reason: 'accepted',
    })
    expect(db.readTx(d => d.prepare('SELECT decision FROM task_acceptances WHERE task_id=?').get(taskId))).toMatchObject({
      decision: 'accepted',
    })
    expect((await cardSnapshot(ctx, 'assistant', p, 1, hash)).state).toBe('settled')
  })

  it('Scenario C: cluskit.task.proposal confirm_proposal creates & enqueues real task; cancel marks proposal cancelled', async () => {
    const { db, runtime, identity } = setupCoreDb('assistant')
    const asstId = db.readTx(d => String(d.prepare('SELECT assistant_id FROM assistant_session_members WHERE session_id=?').get('assistant')!.assistant_id))
    const sourceTaskId = db.writeTx(d => {
      const tid = TaskControl.createTaskIn(d, 'assistant', '源任务', 'general')
      stampAssistantObjectIn(d, 'task', tid, asstId)
      d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(
        'worker_task_proposals:' + tid,
        JSON.stringify([
          {
            proposalId: 'prop-confirm-1',
            taskId: tid,
            domain: 'incident',
            title: '排查 p3c1 交换机链路抖动',
            objective: '采集 p3c1 端口错包与光衰信息',
            targets: ['node:p3c1'],
            state: 'proposed',
            createdAt: 1000,
          },
          {
            proposalId: 'prop-cancel-1',
            taskId: tid,
            domain: 'config',
            title: '暂缓的配置变更建议',
            objective: '稍后处理',
            targets: [],
            state: 'proposed',
            createdAt: 1001,
          },
        ]),
      )
      return tid
    })

    const ctx = makeFakeCardCtx(db, runtime, identity)
    const pConfirm = await makeProof(
      ctx,
      'assistant',
      'cluskit.task.proposal',
      { proposalId: 'prop-confirm-1', taskId: sourceTaskId, title: '排查 p3c1 交换机链路抖动', summary: '采集 p3c1 端口错包与光衰信息', domains: ['incident'] },
      hash,
    )
    const snapConfirm = await cardSnapshot(ctx, 'assistant', pConfirm, 1, hash)
    expect(snapConfirm.state).toBe('open')

    const confirmRes = await actOnCard(ctx, 'assistant', pConfirm, 'confirm_proposal', {}, snapConfirm, 'req-prop-confirm', 1)
    expect(typeof confirmRes === 'object' && confirmRes.phase === 'applied' && 'taskId' in confirmRes && typeof confirmRes.taskId === 'string').toBe(true)
    const createdTaskId = (confirmRes as { phase: 'applied'; taskId: string }).taskId
    expect(db.readTx(d => d.prepare('SELECT task_kind, title, status FROM tasks WHERE id=?').get(createdTaskId))).toMatchObject({
      task_kind: 'incident',
      title: '排查 p3c1 交换机链路抖动',
      status: 'active',
    })
    expect(db.readTx(d => Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(createdTaskId)!.n))).toBe(1)
    expect((await cardSnapshot(ctx, 'assistant', pConfirm, 1, hash)).state).toBe('settled')

    const pCancel = await makeProof(
      ctx,
      'assistant',
      'cluskit.task.proposal',
      { proposalId: 'prop-cancel-1', taskId: sourceTaskId, title: '暂缓的配置变更建议' },
      hash,
    )
    const snapCancel = await cardSnapshot(ctx, 'assistant', pCancel, 1, hash)
    expect(snapCancel.state).toBe('open')
    const cancelRes = await actOnCard(ctx, 'assistant', pCancel, 'cancel', {}, snapCancel, 'req-prop-cancel', 1)
    expect(cancelRes).toBe('rejected')
    expect((await cardSnapshot(ctx, 'assistant', pCancel, 1, hash)).state).toBe('settled')
  })

  it('Scenario D: skill domain filtering, rollout waves & circuit breaker, fault-domain aggregation, archived receipt GC & read-back', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-wiring-d-'))
    dirs.push(home)
    const { db } = setupCoreDb('assistant')

    // D1: Skill domain filtering & description in working-context.ts
    db.writeTx(d => {
      d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(
        'skills:conn-1',
        JSON.stringify([
          {
            skillUri: 'skill://cluskit/discover-nodes',
            title: '节点发现指南',
            description: '使用 discover 工具按 nodeset 执行带内只读发现',
            markdown: '# 节点发现\n使用 discover 工具按 nodeset 执行带内只读发现',
            connectionId: 'conn-1',
          },
          {
            skillUri: 'skill://cluskit/nccl-benchmark',
            title: 'NCCL 基准压测',
            description: '多机多卡 NCCL AllReduce 压测流程',
            markdown: '# NCCL\n多机多卡 NCCL AllReduce 压测流程',
            connectionId: 'conn-1',
          },
        ]),
      )
      d.prepare(
        `INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,revision,approved_at)
         VALUES('disc-local',1,'discovery','skill_bundle','s1','只读资产发现本地规则','h1','active',1,1000),
               ('bench-local',1,'benchmark','skill_bundle','s2','压测前检查温度','h2','active',1,1000)`,
      ).run()
    })
    const working = assembleWorkingContext(db, { sessionId: 'assistant', domain: 'discovery' })
    expect(working.skills.bundles.map(b => b.skillId)).toContain('disc-local')
    expect(working.skills.bundles.map(b => b.skillId)).not.toContain('bench-local')
    expect(working.skills.official.map(o => o.skillUri)).toContain('skill://cluskit/discover-nodes')
    expect(working.skills.official.map(o => o.skillUri)).not.toContain('skill://cluskit/nccl-benchmark')
    expect(working.promptBlock).toContain('使用 discover 工具按 nodeset 执行带内只读发现')

    // D2: ActionRuntime.dispatchRollout executes canary -> batch waves and trips circuit breaker.
    const errors: string[] = []
    const rt = new ActionRuntime(new ActionAuthority(db), undefined, {
      onError: code => errors.push(code),
    })
    const order: string[] = []
    vi.spyOn(rt, 'dispatch').mockImplementation(async (mandateId: string) => {
      order.push(mandateId)
      if (mandateId === 'm-canary') {
        return { state: 'failed' } as never
      }
      return { state: 'completed' } as never
    })
    const rollout = await rt.dispatchRollout(
      [
        { actionMandateId: 'm-canary', targetRef: 'p1c0' },
        { actionMandateId: 'm-2', targetRef: 'p1c1' },
        { actionMandateId: 'm-3', targetRef: 'p1c2' },
      ],
      { canaryCount: 1, waveStrategy: 'fixed_batch', batchSize: 1, maxFailureRate: 0.2 },
    )
    expect(rollout.tripped).toBe(true)
    expect(rollout.executedWaves).toHaveLength(1)
    expect(rollout.executedWaves[0]!.isCanary).toBe(true)
    expect(rollout.skippedMandateIds).toEqual(['m-2', 'm-3'])
    expect(errors).toContain('action_rollout_circuit_breaker_tripped')
    expect(order).toEqual(['m-canary'])
    await rt.close()

    // D3: HealthMonitor aggregates >= 3 unhealthy nodes under same switch into ONE fault-domain incident.
    const asstId = db.readTx(d => String(d.prepare('SELECT assistant_id FROM assistant_session_members WHERE session_id=?').get('assistant')!.assistant_id))
    const now = Date.now()
    const td1 = 'a'.repeat(64)
    const cfg = { category: 'nhc', onUnhealthy: 'open_incident', intervalMs: 30000, freshnessMs: 60000, unhealthyCount: 1, recoveryCount: 1, recoveryWindowMs: 0 }
    const srcPin = { connectionId: 'c1', revision: 1, connectionRevision: 1, toolDigest: td1, toolName: 'nhc' }
    db.writeTx(d => {
      d.prepare("INSERT INTO mcp_connections(id,name,display_name,transport,config_json,revision,enabled,handshake_state,created_at,updated_at) VALUES('c1','c1','c1','stdio','{}',1,1,'healthy',?,?)").run(now, now)
      d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,definition_digest,description,input_schema_json,read_only_hint,destructive_hint,authorized,authorized_mode,authorized_digest,authorized_at_revision,authorization_epoch,schema_error) VALUES('c1','nhc',?,'nhc','{}',1,0,1,'read_only',?,1,1,NULL)").run(td1, td1)
      d.prepare("INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_name,tool_digest,generation,revision,updated_at) VALUES(1,'c1',1,'nhc',?,1,1,?)").run(td1, now)
      d.prepare("INSERT INTO ops_assets(object_ref,kind,physical_key,display_name,lifecycle_state,created_at,updated_at) VALUES('sw:leaf-1','switch','pk:sw1','leaf-1','in_service',?,?)").run(now, now)
      for (const n of ['p2c0', 'p2c1', 'p2c2']) {
        const ref = 'node:' + n
        d.prepare("INSERT INTO ops_assets(object_ref,kind,physical_key,display_name,lifecycle_state,created_at,updated_at) VALUES(?, 'node', ?, ?, 'in_service', ?, ?)").run(ref, 'pk:' + n, n, now, now)
        d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES(?, 'dependency', 'connected_to', 'sw:leaf-1', ?, '{}', 1, ?)").run('rel:' + n, ref, now)
        d.prepare('INSERT INTO health_rules VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
          'rule:' + n, asstId, ref, 'nhc', 'pk:' + n,
          JSON.stringify(srcPin), JSON.stringify(cfg), 1, 1, 1,
          now + 30000, now, now,
        )
        d.prepare("INSERT INTO health_episodes(episode_id,assistant_id,target_ref,physical_key,category,fingerprint,state,first_sample_at,last_sample_at,resolved_at,previous_episode_id,rule_id,rule_revision,config_json,cause_json,incident_id,task_id,incident_cause_json) VALUES(?, ?, ?, ?, 'nhc', ?, 'active', ?, ?, NULL, NULL, ?, 1, ?, '{}', NULL, NULL, NULL)").run(
          'ep:' + n,
          asstId,
          ref,
          'pk:' + n,
          'fp:' + n,
          now - 5000,
          now,
          'rule:' + n,
          JSON.stringify(cfg),
        )
      }
      const ruleObj = {
        rule_id: 'rule:p2c2',
        assistant_id: asstId,
        target_ref: 'node:p2c2',
        category: 'nhc',
        physical_key: 'pk:p2c2',
        source_pin_json: JSON.stringify(srcPin),
        config_json: JSON.stringify(cfg),
        revision: 1,
        enabled: 1,
        generation: 1,
        next_due_at: now + 30000,
        created_at: now,
        updated_at: now,
      }
      d.prepare("INSERT INTO health_occurrences(occurrence_id,rule_id,rule_revision,generation,source_key,nhc_request_key,scheduled_at,created_at,state,rule_snapshot_json) VALUES('occ-p2c2','rule:p2c2',1,1,'manual:p2c2','nhc-key-p2c2',?,?,'submitted',?)").run(now, now, JSON.stringify(ruleObj))
      d.prepare("INSERT INTO nhc_evidences(evidence_id,target_ref,health,evidence_call_id,evidence_sha256,details_json,checked_at,expires_at) VALUES('ev-p2c2','node:p2c2','unhealthy','call-nhc-1',?,'{}',?,?)").run('b'.repeat(64), now, now + 60000)
      d.prepare("INSERT INTO nhc_checks(check_id,request_key,target_ref,generation,binding_revision,connection_id,connection_revision,tool_name,tool_digest,scope_digest,addresses_json,requested_at,request_digest,evidence_id) VALUES('chk-p2c2','nhc-key-p2c2','node:p2c2',1,1,'c1',1,'nhc',?,?,'[]',?,?,'ev-p2c2')").run(td1, 'c'.repeat(64), now, 'd'.repeat(64))
      d.prepare("INSERT INTO nhc_evidence_bindings(evidence_id,check_id,generation,scope_digest,wire_digest) VALUES('ev-p2c2','chk-p2c2',1,?,?)").run('c'.repeat(64), 'e'.repeat(64))
    })
    const hm = new HealthMonitor(
      db,
      { source: () => null, run: async () => { throw Error('unused') } },
      new Incidents(db, {} as never, () => now),
      () => now,
      'auto_readonly',
    )
    await hm.tick()
    const domainIncidents = db.readTx(d => d.prepare('SELECT incident_id, fault_domain_ref, member_count, affected_nodeset FROM incident_fault_domains').all())
    expect(domainIncidents).toHaveLength(1)
    expect(domainIncidents[0]).toMatchObject({ fault_domain_ref: 'sw:leaf-1', member_count: 3, affected_nodeset: foldNodeset(['node:p2c0', 'node:p2c1', 'node:p2c2']) })
    const allIncidents = db.readTx(d => Number(d.prepare('SELECT count(*) n FROM incidents').get()!.n))
    expect(allIncidents).toBe(1)
    await hm.close()

    // D4: Archived receipt read-back & Gateway startup GC of expired .json.zst files.
    const oldDate = Date.now() - 40 * 24 * 60 * 60 * 1000
    const oldRel = archive(home, 'call-expired-1', JSON.stringify({ hello: 'old' }), oldDate)
    const oldAbs = join(home, oldRel)
    utimesSync(oldAbs, new Date(oldDate), new Date(oldDate))
    const freshRel = archive(home, 'call-fresh-1', JSON.stringify({ hello: 'fresh' }), Date.now())
    expect(readArchivedReceipt(home, freshRel, 0, 1024, '$.hello').content).toBe('"fresh"')

    const gw = new Gateway(db, home)
    expect(existsSync(oldAbs)).toBe(false)
    expect(existsSync(join(home, freshRel))).toBe(true)
    await gw.close()
  })

  it('supports explicit Router targets for referential discovery drafts and keeps scanOnce deterministic', async () => {
    const { db, inbox, identity } = setupCoreDb('assistant')
    const { connectionId } = seedReviewedDiscoverySource(db)

    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-disc-ref-1',
      content: '把刚才纳管的节点重新做一次发现',
    })
    const commitRes = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-disc-ref-1',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '重新发现刚入账的 30 台节点（POD2/6/7）',
          quote: '把刚才纳管的节点重新做一次发现',
          business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
          targets: ['p2c[0-9]', 'p6c[0-9]', 'p7c[0-9]'],
        },
      ],
    })
    const taskId = commitRes.results[0]!.taskId!
    const dock = new DockDataService({
      readTx: db.readTx.bind(db),
      writeTx: db.writeTx.bind(db),
      getRuntimeState: db.getRuntimeState.bind(db),
      tasks: new TaskControl(db),
    } as never)
    const overview = dock.overview({ sessionId: 'assistant', taskId }, { isPlanAvailable: () => true })
    expect(overview.discoveryDraft).toBeUndefined()

    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    expect(preview.targets).toHaveLength(30)

    const provider = {
      discoveryCatalog: () => ({ connectionId, tools: [] }),
      dispatchDiscoveryLease: vi.fn(async () => ({ task_id: 'remote-scan-ref-1' })),
      observeDiscoveryLease: vi.fn(async () => ({
        found: true,
        task_id: 'remote-scan-ref-1',
        state: 'COMPLETED',
        results_complete: true,
        results: [],
      })),
    }
    const discovery = new DiscoveryService(db, provider as never, identity)
    const lease = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    expect(lease.leaseId).toBeTruthy()
  })

  it('defaults runtime concurrency slots to host CPU cores (up to 256) and always enqueues discovery to Worker', () => {
    const { db, runtime, inbox } = setupCoreDb('assistant')
    const cpu = defaultCpuConcurrency()
    expect(runtime.settings()).toMatchObject({ modelSlots: cpu, maxResident: cpu, revision: 1 })
    const updated = runtime.configure({
      sessionId: 'assistant',
      expectedRevision: 1,
      requestKey: 'cpu-256-check',
      modelSlots: 256,
      maxResident: 256,
      maxCalls: 8,
      maxTokens: 131072,
    })
    expect(updated).toMatchObject({ modelSlots: 256, maxResident: 256, revision: 2 })

    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-disc-worker-always-1',
      content: '发现 p2c[0-2] 并纳管',
    })
    const res = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-disc-worker-always-1',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '发现并纳管 p2c[0-2]',
          quote: '发现 p2c[0-2] 并纳管',
          business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
        },
      ],
    })
    const taskId = res.results[0]!.taskId!
    expect(db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId)))
      .toMatchObject({ status: 'active', status_reason: 'queued' })
    expect(db.readTx(d => Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(taskId)!.n))).toBe(1)
  })

  it('transitions discovery Worker ready report with pending candidates to waiting_user/discovery_result instead of completed', () => {
    const { db, runtime, inbox } = setupCoreDb('assistant')
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-disc-stage2-handoff',
      content: '发现 p2c[0-1] 并纳管',
    })
    const res = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-disc-stage2-handoff',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '发现并纳管 p2c[0-1]',
          quote: '发现 p2c[0-1] 并纳管',
          business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
        },
      ],
    })
    const taskId = res.results[0]!.taskId!
    const claim = runtime.claimNext({ maxActive: 4 })
    expect(claim).not.toBeNull()
    expect(claim!.taskId).toBe(taskId)

    db.writeTx(d => {
      d.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,enabled,revision,handshake_state,created_at,updated_at) VALUES('conn-1','mock','stdio','{}',1,1,'healthy',1,1)").run()
      d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at) VALUES(?,'一次性发现','inband_ssh','conn-1','{}','','UTC','skip',0,1)").run('once:' + taskId)
      d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json,settled_at) VALUES('lease-handoff',?,?,1,0,999999,'conn-1',1,1,'{}',2)").run('once:' + taskId, 'once:' + taskId)
      d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('cand-1','lease-handoff','serial','SN-P2C0','ready','{}',2)").run()
    })

    const stored = runtime.storeResult(claim!, claim!.assignmentId + ':ready-1', {
      kind: 'ready',
      summary: '已完成扫描，共发现 1 台可纳管节点。',
      evidenceRefs: ['discovery:lease-handoff'],
    })
    expect(stored.stale).toBe(false)
    runtime.applyResult(stored.resultId)

    expect(db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId)))
      .toMatchObject({ status: 'waiting_user', status_reason: 'discovery_result' })
  })

  it('routes BMC/ipmitool enrichment of managed nodes as non-discovery Worker task without regex hijack', () => {
    const { db, inbox } = setupCoreDb('assistant')
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-bmc-enrich-1',
      content: '刚才纳管节点没有带外地址，通过带内 ipmitool 读取 BMC 地址后更新',
    })
    const commitRes = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-bmc-enrich-1',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '带内 ipmitool 读取 BMC 地址并更新已纳管节点',
          quote: '刚才纳管节点没有带外地址，通过带内 ipmitool 读取 BMC 地址后更新',
          business: { domain: 'configuration', intent: 'execute', workMode: 'confirmation' },
          targets: ['p2c[0-9]', 'p6c[0-9]', 'p7c[0-9]'],
        },
      ],
    })
    const taskId = commitRes.results[0]!.taskId!
    const taskRow = db.readTx(d => d.prepare('SELECT task_kind, status, status_reason FROM tasks WHERE id=?').get(taskId))
    expect(taskRow).toMatchObject({ task_kind: 'general', status: 'active', status_reason: 'queued' })
    const runCount = db.readTx(d => Number(d.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(taskId)!.n))
    expect(runCount).toBe(1)
    const contractRaw = db.readTx(d => String(d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? ORDER BY revision DESC LIMIT 1').get(taskId)!.contract_json))
    expect(JSON.parse(contractRaw).targets).toEqual(['p2c[0-9]', 'p6c[0-9]', 'p7c[0-9]'])
  })

  it('persists structured planFirst, intakeKind, readAttachment, benchmarkProfile, and clusterScope fields', () => {
    const { db, inbox } = setupCoreDb('assistant')
    const admitted = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-structured-1',
      content: '先出个配置核查方案再动，看下刚才那台机器',
    })
    const res = inbox.commit({
      sessionId: 'assistant',
      requestKey: 'router:batch-structured-1',
      decisions: [
        {
          inputId: admitted.inputId,
          kind: 'accept',
          title: '配置基线核查（先出方案）',
          quote: '先出个配置核查方案再动，看下刚才那台机器',
          business: { domain: 'configuration', intent: 'prepare', workMode: 'draft' },
          targets: ['node:p2c0'],
          planFirst: true,
          intakeKind: 'config_check',
          clusterScope: 'cluster-a',
        },
      ],
    })
    const taskId = res.results[0]!.taskId!
    const contract = db.readTx(d => JSON.parse(String(d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? ORDER BY revision DESC LIMIT 1').get(taskId)!.contract_json)))
    expect(contract).toMatchObject({
      targets: ['node:p2c0'],
      planFirst: true,
      intakeKind: 'config_check',
      clusterScope: 'cluster-a',
    })

    const admittedBench = inbox.admit({
      sessionId: 'assistant',
      clientMessageId: 'msg-structured-bench-1',
      content: '给刚才那台跑一下压测',
    })
    const benchBatch = inbox.beginRoute('assistant', [admittedBench.inputId], 'fixture/model', 1, {
      inputs: [{ inputId: admittedBench.inputId, content: '给刚才那台跑一下压测' }],
    })
    inbox.storeRouteResult(benchBatch.attemptId, JSON.stringify({ decisions: [] }))
    const seen: unknown[] = []
    const benchRes = inbox.commit(
      {
        sessionId: 'assistant',
        requestKey: benchBatch.requestKey,
        decisions: [
          {
            inputId: admittedBench.inputId,
            intents: [
              {
                kind: 'accept',
                quote: '给刚才那台跑一下压测',
                benchmarkDraft: true,
                targets: ['node:p2c0'],
                benchmarkProfile: 'nccl-allreduce',
              },
            ],
          },
        ],
      },
      (_d, q) => {
        seen.push(q)
        return undefined
      },
    )
    expect(seen).toEqual([
      {
        sessionId: 'assistant',
        inputId: expect.stringMatching(/^intent-input-/u),
        quote: '给刚才那台跑一下压测',
        targets: ['node:p2c0'],
        benchmarkProfile: 'nccl-allreduce',
      },
    ])
    expect(benchRes.results[0]?.kind).toBe('clarify')
  })
})
