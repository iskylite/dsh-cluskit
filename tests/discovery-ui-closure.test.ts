import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js', async () => {
  const { createRequire: cr } = await import('node:module')
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const r = cr(new URL('../packages/plugin-ops-ui/package.json', import.meta.url))
  type Face = { chunk?: string; factory: (resolve: (id: string) => unknown) => Record<string, unknown> }
  const modules = new Map<string, Face>()
  runInNewContext(readFileSync(r.resolve('@deepseek-ai/dsh-client-ui-primitives/client'), 'utf8'), {
    TextEncoder, TextDecoder, URL, AbortController, queueMicrotask, setTimeout, clearTimeout,
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    document: { createElement: () => ({}) },
    window: { addEventListener() {}, setTimeout, clearTimeout, __ModuleLoader__: { load: (row: Face) => modules.set(row.chunk ? './' + row.chunk : 'main', row) } },
  })
  const resolve = (id: string): Record<string, unknown> => modules.get(id)?.factory(resolve) ?? (id === '@deepseek-ai/dsh-client-store' ? {} : r(id))
  return resolve('main')
})

import { OpsDatabase, bindAssistantIdentityIn, platformFactsIn, platformFactsSummaryIn } from '@cluskit/plugin-ops-store'
import { TaskActivityContent, TaskActivityItemActions, buildSessionActivityItems } from '../packages/plugin-ops-ui/client/assistant-activities.tsx'
import { taskLabel } from '../packages/plugin-ops-ui/client/model.ts'
import { taskStatusZh } from '../packages/plugin-ops-ui/client/plain-labels.ts'
import { DualPromptCard } from '../packages/plugin-ops-ui/client/task-detail/DualPromptCard.tsx'
import { WorkerHistoryReplay } from '../packages/plugin-ops-ui/client/worker-projection-tab.tsx'
import { DockDataService } from '../packages/plugin-ops-ui/src/dock-data.ts'
import { OpsUiService } from '../packages/plugin-ops-ui/src/service.ts'
import type { TaskItem } from '../packages/plugin-ops-ui/src/contract.ts'

const req = createRequire(new URL('../packages/plugin-ops-ui/package.json', import.meta.url))
const { createElement } = req('react') as typeof import('react')
const { renderToStaticMarkup } = req('react-dom/server') as { renderToStaticMarkup: (el: unknown) => string }

const temps: string[] = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 'task-single-1',
    code: 'T-01',
    title: '发现 p1c0',
    status: 'active',
    reason: 'running',
    controlIntent: 'run',
    revision: 1,
    controlRevision: 1,
    anchorTurnId: null,
    updatedAt: 1_700_000_000_000,
    worker: { state: 'running', summary: '扫描中' },
    children: [
      { kind: 'subagent', id: 'sub-1', label: 'Sub-1', status: 'running' },
    ],
    ...overrides,
  }
}

describe('discovery & worker UI closure', () => {
  it('makes standalone AI tasks with worker/children expandable and renders Worker-1 tree & actions', () => {
    const task = makeTask()
    const items = buildSessionActivityItems([task], [], {
      openTask: () => {},
    })
    expect(items).toHaveLength(1)
    expect(items[0]!.action?.kind).toBe('expand')

    const contentHtml = renderToStaticMarkup(
      createElement(TaskActivityContent, {
        itemId: 'task:' + task.id,
        items: [task],
        flows: [],
        openTask: () => true,
        openProjection: () => {},
        onFlowAction: () => {},
        onTaskAction: () => {},
      }),
    )
    expect(contentHtml).toContain('Worker-1')
    expect(contentHtml).toContain('Sub-1')
    expect(contentHtml).toContain('运行中')
    expect(contentHtml).not.toContain('打开任务详情')
    expect(contentHtml).not.toContain('暂停任务')
    expect(contentHtml).not.toContain('取消任务')
    expect(contentHtml).not.toContain('cluskit-flow-drawer-foot')

    const actionsHtml = renderToStaticMarkup(
      createElement(TaskActivityItemActions, {
        itemId: 'task:' + task.id,
        items: [task],
        flows: [],
        openTask: () => true,
        dismissOverlay: () => {},
      }),
    )
    expect(actionsHtml).toContain('打开任务详情')
  })

  it('shows worker execution state rather than task-level 待纳管确认 inside Worker-1 row', () => {
    const task = makeTask({
      status: 'waiting_user',
      reason: 'awaiting_confirmation',
      discoveryStage: 'ready',
      worker: { state: 'completed', summary: '已发现 30 台设备' },
      children: [],
    })
    expect(taskLabel(task).text).toBe('待纳管确认')

    const contentHtml = renderToStaticMarkup(
      createElement(TaskActivityContent, {
        itemId: 'task:' + task.id,
        items: [task],
        flows: [],
        openTask: () => true,
        openProjection: () => {},
      }),
    )
    expect(contentHtml).toContain('Worker-1')
    expect(contentHtml).toContain('data-tone="green"')
    expect(contentHtml).toContain('已完成')
    expect(contentHtml).not.toContain('待纳管确认')
  })

  it('unifies cancelled status wording to 已取消 everywhere', () => {
    const cancelled = makeTask({ status: 'cancelled', reason: 'stopped', controlIntent: 'stop' })
    expect(taskLabel(cancelled).text).toBe('已取消')
    expect(taskStatusZh(cancelled.status, cancelled.reason, cancelled.controlIntent).text).toBe('已取消')
    expect(taskLabel(cancelled).text).not.toBe('本地已停止')
  })

  it('labels DualPromptCard second section truthfully as 实际下发 Worker 提示词 inside unified 原始委托 card', () => {
    const html = renderToStaticMarkup(
      createElement(DualPromptCard, {
        userPrompt: '发现 p1c0',
        workerPrompt: '=== System Prompt ===\n你是独立运维任务 Worker',
        defaultOpen: true,
        headerRight: createElement('button', { type: 'button' }, '重新分派此委托'),
      }),
    )
    expect(html).toContain('原始委托')
    expect(html).toContain('重新分派此委托')
    expect(html).toContain('用户原始提示词')
    expect(html).toContain('ck-td-prompt-block is-user')
    expect(html).toContain('ck-td-prompt-block is-worker')
    expect(html).toContain('实际下发 Worker 提示词')
    expect(html).not.toContain('执行上下文 / 下发摘要')
    expect(html).not.toContain('原始提示词与执行摘要')
  })

  it('returns verbatim raw worker prompt from run_prompt_snapshots, falls back to run_deliveries, or undefined', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cluskit-raw-prompt-'))
    temps.push(dir)
    const db = new OpsDatabase(join(dir, 'ops.db'), true)
    const now = 1_700_000_000_000
    const digest = 'd'.repeat(64)
    db.writeTx(d => {
      bindAssistantIdentityIn(d, 'assistant')
      d.prepare('UPDATE runtime_state SET recovery_quarantine=0, recovery_generation=1 WHERE singleton=1').run()
      const seedTask = (taskId: string) => {
        d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,control_revision,revision,current_contract_revision,created_at,updated_at)
          VALUES(?,?,'incident',?,?,'active','running','run',1,1,1,?,?)`).run(taskId, 'assistant', '排查节点', '排查节点', now, now)
        d.prepare(`INSERT INTO task_revisions(task_id,revision,canonical_version,contract_json,content_digest,created_at)
          VALUES(?,1,1,?,?,?)`).run(taskId, JSON.stringify({ business: { domain: 'incident', intent: 'investigate', workMode: 'instant' }, requirements: '排查节点' }), digest, now)
      }
      seedTask('task-snap')
      d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
        VALUES('run-snap','task-snap',1,?,1,1,'owner_accept','req-snap',1,'initial','readonly_worker','running','test-model',1,0,10,10000,?,?)`).run(digest, now, now)
      d.prepare(`INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at)
        VALUES('asg-snap','run-snap','task-snap','epoch-1','sess-snap',1,'running',?,NULL)`).run(now)
      d.prepare(`INSERT INTO run_deliveries(assignment_id,source_ref,input_id,message_id,content,material_ids_json,state)
        VALUES('asg-snap','run-start:run-snap',NULL,'msg-snap','{"fallback":"should-not-win"}','[]','delivered')`).run()
      d.prepare(`INSERT INTO run_prompt_snapshots(assignment_id,run_id,task_id,system_prompt,runtime_context,user_prompt,created_at)
        VALUES('asg-snap','run-snap','task-snap',?,?,?,?)`).run('你是独立运维任务 Worker', '实时上下文块', '{"purpose":"readonly_worker","requirements":"排查节点"}', now)

      seedTask('task-deliv')
      d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
        VALUES('run-deliv','task-deliv',1,?,1,1,'owner_accept','req-deliv',1,'initial','readonly_worker','running','test-model',1,0,10,10000,?,?)`).run(digest, now, now)
      d.prepare(`INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at)
        VALUES('asg-deliv','run-deliv','task-deliv','epoch-1','sess-deliv',1,'running',?,NULL)`).run(now)
      d.prepare(`INSERT INTO run_deliveries(assignment_id,source_ref,input_id,message_id,content,material_ids_json,state)
        VALUES('asg-deliv','run-start:run-deliv',NULL,'msg-deliv','{"raw":"delivery-json"}','[]','delivered')`).run()

      seedTask('task-empty')
    })

    const dock = new DockDataService(db)
    const snapOverview = dock.overview({ sessionId: 'assistant', taskId: 'task-snap' })
    expect(snapOverview.dispatchedPrompt).toBe(
      '=== System Prompt ===\n你是独立运维任务 Worker\n\n=== Runtime Context ===\n实时上下文块\n\n=== User Prompt ===\n{"purpose":"readonly_worker","requirements":"排查节点"}',
    )
    expect(snapOverview.dispatchedPrompt).not.toContain('domain=incident · intent=investigate')

    const delivOverview = dock.overview({ sessionId: 'assistant', taskId: 'task-deliv' })
    expect(delivOverview.dispatchedPrompt).toBe('{"raw":"delivery-json"}')

    const emptyOverview = dock.overview({ sessionId: 'assistant', taskId: 'task-empty' })
    expect(emptyOverview.dispatchedPrompt).toBeUndefined()
    db.close()
  })

  it('renders structured collapsible tool call replay instead of raw JSON <li> walls', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerHistoryReplay, {
        events: [
          { kind: 'tool_call', callId: 'c1', title: 'assistant_worker_discovery_scan', detail: '{"targets":["p1c0"]}', at: 1_700_000_000_000 },
          { kind: 'tool_result', callId: 'c1', title: 'assistant_worker_discovery_scan', status: 'completed', detail: '{"ok":true,"total":1,"ready":1}', at: 1_700_000_001_000 },
          { kind: 'thinking', title: '推理与规划摘要', detail: '准备调用扫描工具', at: 1_700_000_000_500 },
        ],
        toolCalls: [],
        reports: [{ resultId: 'r1', kind: 'ready', summary: '发现 1 台节点', storedAt: 1_700_000_002_000, appliedAt: 1_700_000_002_000 }],
      }),
    )
    expect(html).toContain('data-testid="cluskit-wp-replay-tool"')
    expect(html).toContain('data-testid="cluskit-wp-replay-thinking"')
    expect(html).toContain('assistant_worker_discovery_scan')
    expect(html).toContain('成功')
    expect(html).not.toContain('<ul class="cluskit-dock-log">')
  })

  it('slims assistant_worker_platform summary payload unless detailed tools are requested', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cluskit-platform-slim-'))
    temps.push(dir)
    const db = new OpsDatabase(join(dir, 'ops.db'), true)
    const now = 1_700_000_000_000
    const digest = 'e'.repeat(64)
    db.writeTx(d => {
      bindAssistantIdentityIn(d, 'assistant')
      d.prepare(`INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,revision,enabled,handshake_state,last_handshake_at,created_at,updated_at)
        VALUES('conn-1','demo-mcp','ssh_stdio','{}',NULL,1,1,'healthy',?,?,?)`).run(now, now, now)
      for (let i = 0; i < 20; i++) {
        d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_digest,authorization_epoch)
          VALUES('conn-1',?,?, '{}',1,0,?,1,'read_only',?,1)`).run(`tool_${i}`, '详细说明'.repeat(30), digest, digest)
      }
    })
    const full = db.readTx(d => platformFactsIn(d, 'assistant', now))
    const slim = db.readTx(d => platformFactsSummaryIn(d, 'assistant', { now }))
    const filtered = db.readTx(d => platformFactsSummaryIn(d, 'assistant', { domain: 'general', now }))
    expect(JSON.stringify(slim).length).toBeLessThan(JSON.stringify(full).length / 2)
    expect('tools' in slim.connections[0]!).toBe(false)
    expect(slim.connections[0]!.toolNames).toHaveLength(20)
    expect(filtered.detailed).toBe(true)
    expect('tools' in filtered.connections[0]!).toBe(true)
    db.close()
  })

  it('renders Background-1 under Worker-1 for standalone task and flow items with operation children', () => {
    const opChild = {
      kind: 'operation' as const,
      id: 'discovery_lease:lease-1',
      remoteJobId: 'discover-20261223T050349-1108558-1',
      label: '资产发现',
      status: 'completed',
    }
    const task = makeTask({
      code: 'T-0001',
      worker: { state: 'completed', summary: '已发现 30 台' },
      children: [opChild],
    })
    const taskHtml = renderToStaticMarkup(
      createElement(TaskActivityContent, {
        itemId: 'task:' + task.id,
        items: [task],
        flows: [],
        openTask: () => true,
        openProjection: () => {},
      }),
    )
    expect(taskHtml).toContain('Worker-1 · 发现 p1c0')
    expect(taskHtml).not.toContain('Worker-1 · T-0001')
    expect(taskHtml).toContain('Background-1 · 资产发现')
    expect(taskHtml).toContain('discover-20261223T050349-1108558-1')

    const flow = {
      flowId: 'flow-1',
      sessionId: 'assistant',
      title: '发现流程',
      pattern: 'sequential' as const,
      status: 'running' as const,
      revision: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      nodes: [{
        nodeKey: 'n1',
        flowId: 'flow-1',
        title: '发现 p2c0',
        kind: 'worker' as const,
        status: 'running' as const,
        taskId: task.id,
        orderIndex: 0,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      }],
      edges: [],
    }
    const flowHtml = renderToStaticMarkup(
      createElement(TaskActivityContent, {
        itemId: 'flow:' + flow.flowId,
        items: [task],
        flows: [flow as never],
        openTask: () => true,
        openProjection: () => {},
      }),
    )
    expect(flowHtml).toContain('Worker-1')
    expect(flowHtml).toContain('Background-1 · 资产发现')
  })

  it('includes discovery_scan_leases as operation children in OpsUiService.state() and deduplicates remoteJobId', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cluskit-ui-children-'))
    temps.push(dir)
    const db = new OpsDatabase(join(dir, 'ops.db'), true)
    const now = 1_700_000_000_000
    const remoteScanId = 'discover-20261223T050349-1108558-1'
    db.writeTx(d => {
      bindAssistantIdentityIn(d, 'assistant')
      d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,control_intent,control_revision,revision,current_contract_revision,priority,created_at,updated_at)
        VALUES('task-disc-1','assistant','discovery','发现 p2c0','active','external_operation_running','run',1,1,1,1,?,?)`).run(now, now)
      d.prepare(`INSERT INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,timezone,enabled,revision,updated_at)
        VALUES('once:task-disc-1','once','inband_ssh','{"targets":["p2c0"]}','0 0 * * *','UTC',0,1,?)`).run(now)
      d.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,settled_at,remote_scan_id,binding_json)
        VALUES('lease-1','once:task-disc-1','req-lease-1',1,0,?,'cluskit-mcp',1,?,?,NULL,?,'{}')`).run(now + 60_000, now, now + 100, remoteScanId)
      d.prepare(`INSERT INTO ops_operations(operation_id,task_id,kind,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
        VALUES('op-dup','task-disc-1','discovery_scan',1,'cluskit-mcp','req-op-dup','digest-dup',?,'dispatched',?,?)`).run(remoteScanId, now, now)
    })
    const ui = new OpsUiService(db as never)
    const state = ui.state('assistant')
    const task = state.items?.find(t => t.id === 'task-disc-1')
    expect(task).toBeDefined()
    expect(task!.children).toHaveLength(1)
    expect(task!.children[0]).toMatchObject({
      id: 'discovery_lease:lease-1',
      kind: 'operation',
      label: '资产发现',
      remoteJobId: remoteScanId,
      status: 'remote_running',
    })
    db.close()
  })
})
