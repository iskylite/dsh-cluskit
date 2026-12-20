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
    expect(contentHtml).toContain('打开任务详情')
    expect(contentHtml).toContain('暂停任务')
    expect(contentHtml).toContain('取消任务')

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

  it('unifies cancelled status wording to 已取消 everywhere', () => {
    const cancelled = makeTask({ status: 'cancelled', reason: 'stopped', controlIntent: 'stop' })
    expect(taskLabel(cancelled).text).toBe('已取消')
    expect(taskStatusZh(cancelled.status, cancelled.reason, cancelled.controlIntent).text).toBe('已取消')
    expect(taskLabel(cancelled).text).not.toBe('本地已停止')
  })

  it('labels DualPromptCard second section truthfully as 执行上下文 / 下发摘要 inside unified 原始委托 card', () => {
    const html = renderToStaticMarkup(
      createElement(DualPromptCard, {
        userPrompt: '发现 p1c0',
        workerPrompt: 'domain=discovery · targets=p1c0',
        defaultOpen: true,
        headerRight: createElement('button', { type: 'button' }, '重新分派此委托'),
      }),
    )
    expect(html).toContain('原始委托')
    expect(html).toContain('重新分派此委托')
    expect(html).toContain('用户原始提示词')
    expect(html).toContain('ck-td-prompt-block is-user')
    expect(html).toContain('ck-td-prompt-block is-worker')
    expect(html).toContain('执行上下文 / 下发摘要')
    expect(html).not.toContain('实际下发 Worker 提示词')
    expect(html).not.toContain('原始提示词与执行摘要')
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
})
