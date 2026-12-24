import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  OpsDatabase,
  TaskRuntime,
  acquireRuntimeOwner,
  bindAssistantIdentityIn,
  deriveTaskDisplayState,
} from '@cluskit/plugin-ops-store'
import { AssistantStore } from '../packages/plugin-ops-ui/client/model.ts'
import { activityStatusLabels } from '../packages/plugin-ops-ui/client/assistant-trajectory-filters.tsx'

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const temps: string[] = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

function setupDb(taskKind: 'discovery' | 'general' = 'discovery', ownerEpoch = 'epoch-1') {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-wait-fc-'))
  mkdirSync(join(dir, 'cluskit'), { recursive: true, mode: 0o700 })
  temps.push(dir)
  const db = new OpsDatabase(join(dir, 'ops.db'), true)
  const now = 1_700_000_000_000
  const taskId = 'task-fc-1'
  const connId = '22222222-2222-4222-8222-222222222222'
  const contractJson = JSON.stringify({
    requirements: '发现计算节点 s01n[01-04] 并同步带外地址',
    acceptance_criteria: '',
    business: { domain: taskKind, intent: 'prepare', workMode: 'draft' },
  })
  const contractHash = sha256(contractJson)
  db.writeTx(d => {
    bindAssistantIdentityIn(d, 'assistant')
    d.prepare('UPDATE runtime_state SET recovery_quarantine=0, recovery_generation=1 WHERE singleton=1').run()
    d.prepare(`INSERT OR IGNORE INTO model_routing_policies(policy_id,display_name,mode,worker_model_ref,is_active_assistant,revision,updated_at)
      VALUES('cluskit-test-active','测试策略','single_model','test-model',1,1,?)`).run(now)
    d.prepare(`INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,secrets_ciphertext,revision,enabled,handshake_state,last_handshake_at,created_at,updated_at)
      VALUES(?,?,?,?,'ssh_stdio',?,?,1,1,'healthy',?,?,?)`).run(connId, 'cluskit-inband', '内网发现网关', 'inband-gw', '{}', null, now, now, now)
    d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,control_revision,revision,current_contract_revision,completion_policy,created_at,updated_at)
      VALUES(?,?,'${taskKind}',?,?,'active','running','run',1,1,1,'auto_readonly',?,?)`).run(taskId, 'assistant', '发现计算节点 s01n[01-04]', '发现计算节点 s01n[01-04]', now, now)
    d.prepare(`INSERT INTO task_revisions(task_id,revision,canonical_version,contract_json,content_digest,created_at)
      VALUES(?,1,1,?,?,?)`).run(taskId, contractJson, contractHash, now)
    d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
      VALUES('run-1',?,1,?,1,1,'owner_accept','req-1',1,'initial','readonly_worker','running','test-model',1,0,10,10000,?,?)`).run(taskId, contractHash, now, now)
    d.prepare(`INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at)
      VALUES('assign-1','run-1',?,?, 'cluskit-worker-1',1,'running',?,NULL)`).run(taskId, ownerEpoch, now)
    const assistantRow = d.prepare('SELECT assistant_id FROM assistant_task_owners WHERE task_id=?').get(taskId)
      ?? d.prepare('SELECT assistant_id FROM logical_assistants LIMIT 1').get()
    if (assistantRow?.assistant_id) {
      d.prepare(`INSERT INTO action_owner_commands(command_id,assistant_id,task_id,owner_session_id,binding_revision,task_revision,contract_revision,control_revision,generation,issuer_kind,body_json,body_hash,request_key,created_at)
        VALUES('cmd-origin-1',?,?,'assistant',1,1,1,1,1,'typed_command','{}',?,'cmd-origin-1',?)`).run(String(assistantRow.assistant_id), taskId, sha256('{}'), now)
    }
  })
  return { dir, db, now, taskId, connId, contractHash }
}

function insertLease(db: OpsDatabase, taskId: string, leaseId: string, opts: {
  settledAt: number | null
  outcomeUnknown: 0 | 1
  occStatus: 'queued' | 'running' | 'completed' | 'failed'
  occReason?: string
  observationCount?: number
  now: number
}) {
  const planId = 'once:' + taskId
  db.writeTx(d => {
    d.prepare(`INSERT OR IGNORE INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,revision,updated_at)
      VALUES(?,'一次性发现','inband_ssh','22222222-2222-4222-8222-222222222222','{}','','UTC','skip',0,1,?)`).run(planId, opts.now)
    d.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,version,coverage,binding_json)
      VALUES(?,?,?,?,1,?,?,?,?,1,?,?,3,NULL,'{}')`).run(
      leaseId, planId, 'once:' + leaseId, 'scan-' + leaseId,
      opts.outcomeUnknown, opts.now + 60_000, opts.settledAt,
      '22222222-2222-4222-8222-222222222222', opts.now, opts.now,
    )
    d.prepare(`INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,observation_count,started_at,finished_at,lease_id)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      planId, opts.now, opts.occStatus, opts.occReason ?? null,
      opts.observationCount ?? 0, opts.now, opts.settledAt, leaseId,
    )
  })
}

describe('runtime wait fail-closed contract', () => {
  it('fails the wait member and sets interrupted/reconciliation_required on reconcile_timeout discovery lease (no resume run)', () => {
    const { dir, db, now, taskId } = setupDb('discovery')
    const leaseId = 'lease-timeout-1'
    insertLease(db, taskId, leaseId, {
      settledAt: now + 390_000,
      outcomeUnknown: 1,
      occStatus: 'failed',
      occReason: 'reconcile_timeout',
      observationCount: 0,
      now,
    })
    db.writeTx(d => {
      d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('grp-1','run-1',1,'all','resume','blocked','blocked')").run()
      d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES('wait-1','grp-1','external_operation',?,3,NULL,'open',NULL)").run('discovery_lease:' + leaseId)
      d.prepare("UPDATE task_runs SET state='waiting' WHERE run_id='run-1'").run()
    })

    const owner = acquireRuntimeOwner(dir, 'embedded')
    const runtime = new TaskRuntime(db, owner, () => now + 391_000)
    const res = runtime.observeWait({
      source: 'runtime:external_operation',
      eventId: 'wait-1:3',
      waitId: 'wait-1',
      targetVersion: 3,
      evidenceRef: 'discovery_lease:' + leaseId,
    })

    expect(res.successorRunId).toBeNull()
    const member = db.readTx(d => d.prepare('SELECT state FROM run_wait_members WHERE wait_id=?').get('wait-1'))
    expect(member?.state).toBe('failed')
    const run = db.readTx(d => d.prepare('SELECT state FROM task_runs WHERE run_id=?').get('run-1'))
    expect(run?.state).toBe('failed')
    const task = db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId))
    expect(task).toEqual({ status: 'interrupted', status_reason: 'reconciliation_required' })
    const runs = db.readTx(d => d.prepare('SELECT run_id, stage FROM task_runs WHERE task_id=?').all(taskId))
    expect(runs).toEqual([{ run_id: 'run-1', stage: 'initial' }])

    owner.close()
    db.close()
  })

  it('satisfies succeeded discovery lease and injects structured outcomeSummary + external wait resumeHint on claim()', () => {
    const { dir, db, now, taskId } = setupDb('discovery')
    const leaseId = 'lease-ok-1'
    insertLease(db, taskId, leaseId, {
      settledAt: now + 30_000,
      outcomeUnknown: 0,
      occStatus: 'completed',
      occReason: 'completed',
      observationCount: 4,
      now,
    })
    db.writeTx(d => {
      d.prepare("UPDATE run_assignments SET state='ended', ended_at=? WHERE assignment_id='assign-1'").run(now)
      d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('grp-ok','run-1',1,'all','resume','blocked','blocked')").run()
      d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES('wait-ok','grp-ok','external_operation',?,3,NULL,'open',NULL)").run('discovery_lease:' + leaseId)
      d.prepare("UPDATE task_runs SET state='waiting' WHERE run_id='run-1'").run()
    })

    const owner = acquireRuntimeOwner(dir, 'embedded')
    const runtime = new TaskRuntime(db, owner, () => now + 31_000)
    const res = runtime.observeWait({
      source: 'runtime:external_operation',
      eventId: 'wait-ok:3',
      waitId: 'wait-ok',
      targetVersion: 3,
      evidenceRef: 'discovery_lease:' + leaseId,
    })
    expect(res.successorRunId).toBeTruthy()

    const claim = runtime.claimNext()
    expect(claim?.runId).toBe(res.successorRunId)
    const delivery = db.readTx(d => d.prepare('SELECT content FROM run_deliveries WHERE assignment_id=?').get(claim!.assignmentId))
    const payload = JSON.parse(String(delivery!.content)) as {
      waitEvidence: Array<{ kind: string; state: string; outcomeSummary?: Record<string, unknown> }>
      resumeHint?: string
    }
    expect(payload.waitEvidence).toHaveLength(1)
    expect(payload.waitEvidence[0]!.state).toBe('satisfied')
    expect(payload.waitEvidence[0]!.outcomeSummary).toMatchObject({
      settled: true,
      outcome: 'succeeded',
      summary: { leaseId, occurrenceStatus: 'completed', observationCount: 4 },
    })
    expect(payload.resumeHint).toContain('waitEvidence')
    expect(payload.resumeHint).not.toContain('严禁重复扫描已完成目标')

    owner.close()
    db.close()
  })

  it('rejects failed MCP calls and failed discovery refs in evidence gate, and blocks auto-complete on failed lease or wait member', () => {
    const { dir, db, now, taskId, connId } = setupDb('discovery')
    const leaseId = 'lease-fail-gate'
    insertLease(db, taskId, leaseId, {
      settledAt: now + 60_000,
      outcomeUnknown: 1,
      occStatus: 'failed',
      occReason: 'reconcile_timeout',
      observationCount: 0,
      now,
    })
    db.writeTx(d => {
      d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown)
        VALUES('call-fail',?,'discover','cluskit-worker-1','{}','error',500,?,0)`).run(connId, now + 1000)
    })

    const owner = acquireRuntimeOwner(dir, 'embedded')
    db.writeTx(d => {
      d.prepare("UPDATE run_assignments SET state='ended', ended_at=? WHERE assignment_id='assign-1'").run(now + 500)
      d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('assign-1b','run-1',?,?, 'cluskit-worker-1',2,'running',?,NULL)").run(taskId, owner.epoch, now + 600)
    })
    const runtime = new TaskRuntime(db, owner, () => now + 61_000)
    const ref = db.readTx(d => {
      const a = d.prepare("SELECT * FROM run_assignments WHERE assignment_id='assign-1b'").get()!
      const r = d.prepare("SELECT * FROM task_runs WHERE run_id='run-1'").get()!
      return {
        runId: String(r.run_id),
        assignmentId: String(a.assignment_id),
        taskId: String(r.task_id),
        executionSessionId: String(a.execution_session_id),
        fence: Number(a.fence),
        generation: Number(r.generation),
        contractRevision: Number(r.contract_revision),
        controlRevision: Number(r.control_revision),
        ownerEpoch: String(a.owner_epoch),
      }
    })

    const stored1 = runtime.storeResult(ref, 'ready-fail-1', {
      kind: 'ready',
      summary: '已发现并完成',
      evidenceRefs: ['discovery:' + leaseId],
    })
    const res = runtime.applyResult(stored1.resultId)
    // Evidence gate must reject the failed discovery ref & failed MCP call -> interrupted, not completed.
    expect(res.state).toBe('interrupted')
    const taskAfterGate = db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId))
    expect(taskAfterGate).toEqual({ status: 'interrupted', status_reason: 'waiting_dependencies' })

    // Even if a non-discovery evidenceRef passes the evidence gate, autoCompleteBlockReasonIn must block auto-complete.
    const { dir: dir2, db: db2, now: now2, taskId: taskId2 } = setupDb('general')
    db2.writeTx(d => {
      d.prepare("UPDATE task_runs SET state='failed' WHERE run_id='run-1'").run()
      d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage,closed_at) VALUES('grp-fail','run-1',1,'all','resume','blocked','blocked',?)").run(now2 + 1000)
      d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES('w-fail','grp-fail','external_operation','op-1',1,NULL,'failed',?)").run(now2 + 1000)
      d.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at) SELECT 'run-2',task_id,contract_revision,contract_hash,control_revision,generation,'followup','f-1',1,'followup','readonly_worker','running',model_ref,policy_revision,0,10,10000,?,? FROM task_runs WHERE run_id='run-1'").run(now2 + 2000, now2 + 2000)
    })
    const owner2 = acquireRuntimeOwner(dir2, 'embedded')
    db2.writeTx(d => {
      d.prepare("UPDATE run_assignments SET state='ended', ended_at=? WHERE assignment_id='assign-1'").run(now2 + 1500)
      d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('assign-2','run-2',?,?, 'cluskit-worker-2',1,'running',?,NULL)").run(taskId2, owner2.epoch, now2 + 2000)
    })
    const runtime2 = new TaskRuntime(db2, owner2, () => now2 + 3000)
    const ref2 = db2.readTx(d => {
      const r = d.prepare("SELECT * FROM task_runs WHERE run_id='run-2'").get()!
      return {
        runId: 'run-2',
        assignmentId: 'assign-2',
        taskId: taskId2,
        executionSessionId: 'cluskit-worker-2',
        fence: 1,
        generation: Number(r.generation),
        contractRevision: Number(r.contract_revision),
        controlRevision: Number(r.control_revision),
        ownerEpoch: owner2.epoch,
      }
    })
    const stored2 = runtime2.storeResult(ref2, 'ready-blocked-by-wait', {
      kind: 'ready',
      summary: '尝试直接完成',
      evidenceRefs: ['artifact:ok-1'],
    })
    runtime2.applyResult(stored2.resultId)
    const task2 = db2.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId2))
    expect(task2).toEqual({ status: 'waiting_user', status_reason: 'reconciliation_required' })

    owner.close()
    owner2.close()
    db.close()
    db2.close()
  })

  it('derives accurate universal display states for external/dependency/time waits and reconciliation_required', () => {
    const { db, now, taskId } = setupDb('general')
    db.writeTx(d => {
      d.prepare("UPDATE tasks SET status='waiting_user', status_reason='reconciliation_required' WHERE id=?").run(taskId)
    })
    expect(db.readTx(d => deriveTaskDisplayState(d, taskId))).toMatchObject({
      status: 'interrupted',
      badgeText: '待确认远端状态',
      tone: 'red',
      pendingAction: { kind: 'reconcile' },
    })

    for (const [kind, expectedBadge] of [
      ['external_operation', '后台作业执行中'],
      ['dependency', '等待依赖任务'],
      ['time', '等待预定时间'],
    ] as const) {
      const gid = 'grp-' + kind
      const rid = 'run-' + kind
      db.writeTx(d => {
        d.prepare("UPDATE tasks SET status='waiting_user', status_reason='input_required' WHERE id=?").run(taskId)
        d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE closed_at IS NULL').run(now)
        d.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at) SELECT ?,task_id,contract_revision,contract_hash,control_revision,generation,'followup',?,1,'followup','readonly_worker','waiting',model_ref,policy_revision,0,10,10000,?,? FROM task_runs WHERE run_id='run-1'").run(rid, rid, now, now)
        d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES(?,?,1,'all','resume','blocked','blocked')").run(gid, rid)
        d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES(?,?,?,'ref-1',1,NULL,'open',NULL)").run('w-' + kind, gid, kind)
      })
      const ds = db.readTx(d => deriveTaskDisplayState(d, taskId))
      expect(ds).toMatchObject({
        status: 'running',
        badgeText: expectedBadge,
        tone: 'blue',
        pendingAction: null,
      })
    }
    db.close()
  })
})

const req = createRequire(import.meta.url)
async function setupUi() {
  const dsh = createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
  const web = createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
  const win = createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
  for (const [k, v] of Object.entries({ window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} })) vi.stubGlobal(k, v)
  const react = '../packages/plugin-ops-ui/node_modules/react/index.js', dom = '../packages/plugin-ops-ui/node_modules/react-dom/client.js'
  const { createElement, act } = await import(react), { createRoot } = await import(dom)
  const factory = new Map(), host = createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
  win.__ModuleLoader__ = { load: (q: any) => factory.set(q.chunk ? './' + q.chunk : q.id, q.factory) }
  const primPath = '../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
  await import(primPath)
  const modules = new Map()
  const load = (k: string): any => { if (!modules.has(k)) modules.set(k, factory.has(k) ? factory.get(k)(load) : host(k)); return modules.get(k) }
  vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'), () => load('@deepseek-ai/dsh-client-ui-primitives'))
  const { DockMatterPage } = await import('../packages/plugin-ops-ui/client/dock-pages.tsx')
  const { DockTraceDetailPage } = await import('../packages/plugin-ops-ui/client/trace-detail-tab.tsx')
  return { win, act, createRoot, createElement, DockMatterPage, DockTraceDetailPage }
}

describe('UI status labels and discovery stage truth', () => {
  let ui: Awaited<ReturnType<typeof setupUi>>
  beforeAll(async () => { ui = await setupUi() })
  afterAll(() => { vi.unstubAllGlobals() })

  it('uses 等待处理 for trajectory waiting status and trace detail tab', async () => {
    expect(activityStatusLabels.waiting).toBe('等待处理')

    const { win, act, createRoot, createElement, DockTraceDetailPage } = ui
    const root = createRoot(win.document.getElementById('root'))
    try {
      await act(async () => root.render(createElement(DockTraceDetailPage, {
        event: {
          id: 'ev-wait-1',
          at: 1_700_000_000_000,
          module: 'worker',
          source: 'user',
          status: 'waiting',
          title: '执行单元回报',
          summary: '等待处理：已发起发现扫描',
          taskId: 't-disc-empty',
        },
        sessionId: 's',
        onOpenTab: () => {},
      })))
      expect(win.document.body.textContent).toContain('等待处理')
      expect(win.document.body.textContent).not.toContain('执行正常')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('does not mark discovery Stage 1/2 as 已完成 when task is completed without candidates or settled state', async () => {
    const { win, act, createRoot, createElement, DockMatterPage } = ui
    const task = {
      id: 't-disc-empty', kind: 'discovery', title: '发现节点 s01n[01-64]', status: 'completed', reason: 'accepted', accepted: true,
      revision: 1, controlRevision: 1, controlIntent: 'run', scope: 'global', createdAt: 1_700_000_000_000,
    }
    const store = new AssistantStore(async () => structuredClone({
      assistantSessionId: 's', assistantId: 'owner', bindingRevision: 1, recovery: { generation: 1, quarantined: false },
      items: [{ ...task, children: [] }], pendingCount: 0, policy: {},
    } as never))
    store.select('s'); await Promise.resolve()
    const b = {
      target: { sessionId: 's', taskId: 't-disc-empty' }, assistantStore: store, visible: true, quarantined: false,
      signal: new AbortController().signal, reference: vi.fn(), locate: vi.fn(), resume: vi.fn(() => true),
      open: vi.fn(), openFiles: vi.fn(), refreshScope: async () => {},
      call: async (route: string) => {
        if (route === 'cluskit.ui/dockOverview') return {
          task,
          execution: { trigger: 'user' as const, triggerLabel: '对话委托', basisLabel: '任务约定 · 第 1 版', scopeLabel: '全局' },
          recoveryGeneration: 1,
          displayState: {
            taskId: 't-disc-empty', domain: 'discovery', status: 'completed', badgeText: '已完成', tone: 'green',
            summary: '', pendingAction: null, watchdogAlert: null, diagnostic: null, reconciled: false,
          },
        }
        if (route === 'cluskit.ui/dockReceipts') return { assets: [], receipts: [] }
        if (route === 'cluskit.ui/runtimeTask') return {
          task: { taskId: 't-disc-empty', status: 'completed', revision: 1, controlRevision: 1, controlIntent: 'run' },
          inputs: [], runs: [], questions: [], reports: [], waits: [], budget: { unknown: 0 },
        }
        if (route === 'cluskit.ui/workerProjection') return null
        throw Error(route)
      },
    }
    const root = createRoot(win.document.getElementById('root'))
    try {
      await act(async () => root.render(createElement(DockMatterPage, { b })))
      const stages = Array.from(win.document.querySelectorAll('.cluskit-discovery-stages li')).map((n: any) => n.textContent.trim())
      expect(stages).toHaveLength(2)
      expect(stages[0]).not.toContain('已完成')
      expect(stages[1]).not.toContain('已完成')
    } finally {
      await act(async () => root.unmount())
    }
  })
})
