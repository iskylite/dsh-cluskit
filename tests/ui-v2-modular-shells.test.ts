import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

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

const req = createRequire(new URL('../packages/plugin-ops-ui/package.json', import.meta.url))
const { createElement } = req('react') as typeof import('react')
const { renderToStaticMarkup } = req('react-dom/server') as { renderToStaticMarkup: (el: unknown) => string }

import { TaskDetailShell } from '../packages/plugin-ops-ui/client/task-detail/TaskDetailShell.tsx'
import { DiscoveryBody } from '../packages/plugin-ops-ui/client/domain-bodies/DiscoveryBody.tsx'
import { ConfigBody } from '../packages/plugin-ops-ui/client/domain-bodies/ConfigBody.tsx'
import { IncidentCausalGraphBody } from '../packages/plugin-ops-ui/client/domain-bodies/IncidentCausalGraphBody.tsx'
import { DeliveryBody } from '../packages/plugin-ops-ui/client/domain-bodies/DeliveryBody.tsx'
import { ComputeBenchBody } from '../packages/plugin-ops-ui/client/bench/ComputeBenchBody.tsx'
import { RcclBody } from '../packages/plugin-ops-ui/client/bench/RcclBody.tsx'
import { NetworkBody } from '../packages/plugin-ops-ui/client/bench/NetworkBody.tsx'
import { RuncBody } from '../packages/plugin-ops-ui/client/bench/RuncBody.tsx'
import { MatrixHeatmapView } from '../packages/plugin-ops-ui/client/bench/MatrixHeatmapView.tsx'
import { EntityDetailShell } from '../packages/plugin-ops-ui/client/entity-detail/EntityDetailShell.tsx'

describe('UI V2 modular shells (P3/P4/P5)', () => {
  it('renders TaskDetailShell with header, focus slot, executor DAG, dual prompt, and audit disclosure', () => {
    const html = renderToStaticMarkup(createElement(TaskDetailShell, {
      header: { title: '发现并纳管 POD2 节点', domainLabel: '发现与纳管', statusLabel: '待补充答复', statusTone: 'warning', taskId: 'T-0001' },
      focus: { state: 'waiting_answer', title: '确认发现范围', summary: '请补充待扫描网段', onSubmitReply: () => {} },
      executor: { mode: 'dag', workers: [{ id: 'w1', label: 'Worker-Discovery', role: 'worker', status: 'waiting', subagents: [{ id: 'sa1', label: 'Sub-Redfish', status: 'completed' }] }] },
      dualPrompt: { userPrompt: '扫描 POD2', workerPrompt: 'Execute discovery scan' },
      audit: { entries: [{ id: 'a1', time: '12:00', actor: 'Worker', message: '完成只读探活' }] },
    }))
    expect(html).toContain('task-detail-shell')
    expect(html).toContain('task-header-bar')
    expect(html).toContain('task-focus-slot')
    expect(html).toContain('task-executor-card')
    expect(html).toContain('Sub-Redfish')
    expect(html).toContain('dual-prompt-card')
    expect(html).toContain('task-audit-disclosure')
  })

  it('renders all 4 domain bodies (Discovery, Config, IncidentCausalGraph, Delivery)', () => {
    const disc = renderToStaticMarkup(createElement(DiscoveryBody, {
      candidates: [
        { id: 'n1', name: 'p2c0', ip: '172.20.2.131', sn: 'SN1', mac: 'e8:61:1a:b7:70:01', pod: 'POD2', status: 'ready' },
        { id: 'n2', name: 'p2c8', ip: '172.20.2.139', sn: 'SN-C', mac: 'e8:61:1a:b7:75:7f', status: 'conflict' },
      ],
    }))
    expect(disc).toContain('discovery-body')
    expect(disc).toContain('POD2')

    const cfg = renderToStaticMarkup(createElement(ConfigBody, {
      items: [{ id: 'c1', node: 'p2c0', item: 'BMC 固件', channel: 'outband', group: 'bmc', actual: '2.1', target: '2.3', status: 'drift', resetAction: 'bmc_reset' }],
    }))
    expect(cfg).toContain('config-body')
    expect(cfg).toContain('仅复位 BMC')

    const inc = renderToStaticMarkup(createElement(IncidentCausalGraphBody, {
      totalDuration: '4m 12s',
      steps: [{ step: '1', label: '症状收集', duration: '20s', status: 'done' }],
      causalChain: [{ id: 'r1', label: '光模块衰减', kind: 'root', detail: 'Rx -11 dBm', evidenceLabel: '查看日志' }],
      locks: [{ id: 'l1', target: 'p2c0', holder: 'T-0005', active: true }],
    }))
    expect(inc).toContain('incident-causal-body')
    expect(inc).toContain('光模块衰减')

    const deliv = renderToStaticMarkup(createElement(DeliveryBody, {
      nodes: [{ id: 'd1', node: 'p2c0', pod: 'POD2', status: 'passed', configCoverage: '100%', benchCoverage: '100%' }],
      artifacts: [{ id: 'ar1', name: 'report.md', path: 'outputs/report.md' }],
      toolCalls: [{ id: 'tc1', tool: 'bench_status', target: 'p2c0', status: 'ok', duration: '120ms' }],
    }))
    expect(deliv).toContain('delivery-body')
    expect(deliv).toContain('report.md')
  })

  it('renders bench bodies + HSL/ROCm MatrixHeatmapView + EntityDetailShell', () => {
    const compute = renderToStaticMarkup(createElement(ComputeBenchBody, {
      hplSingle: { finalGflops: 12345, unit: 'Gflop/s', cardArg: '-S', rounds: [
        { round: 1, node: 'p2c0', gflops: 12345, residualText: '1.23e-16', passed: true },
        { round: 2, node: 'p2c0', gflops: 12340, residualText: '1.23e-16', passed: true },
      ] },
    }))
    expect(compute).toContain('残差文本严格相等')
    expect(compute).not.toContain('MMP')

    const rccl = renderToStaticMarkup(createElement(RcclBody, {
      sweepRows: [{ size: '1G', algBw: 150, busBw: 182.4 }],
      scalingRows: [{ scale: '10N40C', nodes: 10, cards: 40, op: 'all_reduce', peakBusBw: 170.2, status: 'ok' }],
    }))
    expect(rccl).toContain('rccl-body')

    const hm = renderToStaticMarkup(createElement(MatrixHeatmapView, {
      mode: 'hsl',
      title: 'HSL 联机',
      anchorOptions: ['p2c0', 'p2c1'],
      hslSummary: { d2rd: 42.1, rd2d: 41.8, h2rd: 22.0, rd2h: 21.5 },
      matrices: [{ id: 'bi', label: '双向 8x8', unit: 'GB/s', headers: ['D0', 'D1'], values: [[0, 42.1], [41.9, 0]] }],
    }))
    expect(hm).toContain('hsl-summary-metrics')
    expect(hm).toContain('D2RD')

    const net = renderToStaticMarkup(createElement(NetworkBody, {
      rocmMatrices: [{ id: 'uni-d2d', label: 'Uni D2D', unit: 'GB/s', headers: ['D0'], values: [[500]] }],
    }))
    expect(net).toContain('network-body')

    const runc = renderToStaticMarkup(createElement(RuncBody, {
      deepEpRows: [{ mode: 'ALL', nodes: 10, dispatchGBs: 88.2, combineGBs: 85.1, status: 'ok' }],
    }))
    expect(runc).toContain('runc-body')

    const entity = renderToStaticMarkup(createElement(EntityDetailShell, {
      kind: 'node',
      name: 'p2c0',
      refId: 'node:p2c0',
      statusLabel: '在役',
      statusTone: 'success',
      sshCommand: 'ssh root@172.20.2.131',
      onOpenSshTerminal: () => {},
      tabs: [{ id: 'overview', label: '概览', content: createElement('div', null, '硬件详情') }],
    }))
    expect(entity).toContain('entity-detail-shell')
    expect(entity).toContain('entity-open-ssh')
  })
})
