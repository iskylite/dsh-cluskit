import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Gateway, type ExposedTool, type DomainClassifier } from '../packages/plugin-ops-mcp/src/gateway.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'

const fixture = fileURLToPath(new URL('./fixtures/mcp-v2-stdio.mjs', import.meta.url))
const envName = 'CLUSKIT_V2_TEST_CREDENTIAL'
type ToolAnnotations = { readOnlyHint?: boolean; destructiveHint?: boolean }
interface FixtureState { serverName?: string; serverVersion?: string; tools?: string[]; annotations?: Record<string, ToolAnnotations>; descriptions?: Record<string, string>; suffix?: string; resourceTemplates?: string[] }
const cleanup: Array<() => void | Promise<void>> = []

afterEach(async () => {
  const errors: unknown[] = []
  try {
    for (const close of cleanup.splice(0).reverse()) {
      try { await close() } catch (error) { errors.push(error) }
    }
  } finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
  if (errors.length) throw new AggregateError(errors, 'MCP V2 cleanup failed')
})

function setup(initial: FixtureState) {
  const home = mkdtempSync(join(tmpdir(), 'cluskit-mcp-v2-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const handle = openStore(home, () => {})
  cleanup.push(() => handle.close())
  const gateway = new Gateway(handle.db, home)
  cleanup.push(async () => { await gateway.close() })
  const control = join(home, 'control.json')
  const events = join(home, 'events.txt')
  let state: FixtureState = { ...initial }
  const setState = (patch: Partial<FixtureState> = {}) => {
    state = { ...state, ...patch }
    writeFileSync(control, JSON.stringify(state), { mode: 0o600 })
  }
  setState({})
  const secret = 'v2-secret-' + randomUUID()
  vi.stubEnv(envName, secret)
  const config = { transport: 'stdio' as const, command: process.execPath, args: [fixture, control, events], env: [envName] }
  const save = (extra: { name?: string; clusterScope?: string } = {}) => gateway.save({
    name: extra.name ?? 'V2 fixture', config, previewDigest: gateway.preview(config).digest,
    ...(extra.clusterScope === undefined ? {} : { clusterScope: extra.clusterScope }),
  })
  const log = () => existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n').filter(Boolean) : []
  const connection = (id: string) => gateway.list().find(item => item.connectionId === id)!
  const tool = (id: string, name: string) => connection(id).tools.find(item => item.toolName === name)!
  return { home, handle, gateway, setState, secret, config, save, log, connection, tool }
}

describe('MCP V2 adapter handshake detection and builtin routing', () => {
  it('detects cluskit2 from serverInfo.name during handshake and persists cluster scope', async () => {
    const f = setup({ serverName: 'clusmcp', serverVersion: '2.3.1', tools: ['read_a'] })
    const saved = f.save({ clusterScope: '  prod-east  ' })
    expect(f.connection(saved.connectionId)).toMatchObject({ adapterProfile: 'generic', clusterScope: 'prod-east' })
    await f.gateway.handshake(saved)
    const afterHandshake = f.connection(saved.connectionId) as any
    expect(afterHandshake).toMatchObject({ adapterProfile: 'cluskit2', clusterScope: 'prod-east' })
    expect(afterHandshake.adapterEvidence).toMatchObject({ serverName: 'clusmcp', serverVersion: '2.3.1', matchedBy: ['serverInfo.name'] })
    // Editing the display name or cluster scope without changing the config keeps the adapter evidence.
    const renamed = f.gateway.save({ connectionId: saved.connectionId, revision: saved.revision, name: 'Renamed', config: f.config, previewDigest: f.gateway.preview(f.config).digest })
    expect(f.connection(saved.connectionId)).toMatchObject({ clusterScope: 'prod-east' })
    const rescoped = f.gateway.save({ connectionId: saved.connectionId, revision: renamed.revision, name: 'Renamed', config: f.config, previewDigest: f.gateway.preview(f.config).digest, clusterScope: 'staging' })
    expect(f.connection(saved.connectionId)).toMatchObject({ clusterScope: 'staging' })
    expect(() => f.gateway.save({ connectionId: saved.connectionId, revision: rescoped.revision, name: 'Renamed', config: f.config, previewDigest: f.gateway.preview(f.config).digest, clusterScope: '   ' })).toThrow('invalid_cluster_scope')
    await f.gateway.handshake(rescoped)
    expect((f.connection(saved.connectionId) as any).adapterProfile).toBe('cluskit2')
  })

  it.each([
    ['characteristic toolset', { serverName: 'vendor-tools', tools: ['clus_domains', 'discover'] }, 'tools'],
    ['resource template', { serverName: 'vendor-templates', tools: ['prom_query'], resourceTemplates: ['cluskit://tasks/{taskId}'] }, 'resourceTemplates'],
  ] as const)('detects cluskit2 from %s while keeping generic vendors untouched', async (_label, state, signal) => {
    const f = setup(state as unknown as FixtureState)
    const saved = f.save()
    await f.gateway.handshake(saved)
    const handshakeRow = f.connection(saved.connectionId) as any
    expect(handshakeRow.adapterProfile).toBe('cluskit2')
    expect(handshakeRow.adapterEvidence.matchedBy).toContain(signal)
    await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    const row = f.connection(saved.connectionId) as any
    expect(row.adapterProfile).toBe('cluskit2')
    expect(row.adapterEvidence.matchedBy).toContain(signal)
    const other = setup({ serverName: 'vendor-plain', tools: ['prom_query'] })
    const plain = other.save()
    await other.gateway.syncTools(plain, { classifyMode: 'rules_only' })
    expect(other.connection(plain.connectionId)).toMatchObject({ adapterProfile: 'generic' })
    expect((other.connection(plain.connectionId) as any).adapterEvidence).toMatchObject({ matchedBy: [] })
  })
})

describe('MCP V2 builtin domain mapping for Cluskit2', () => {
  it('maps domains with Chinese summaries and marks only the exec shared base allowlist', async () => {
    const f = setup({
      serverName: 'clusmcp',
      tools: ['discover', 'nhc', 'health_check', 'config_update', 'oob_control', 'bench_run', 'runc_exec', 'clusops_query', 'clusops_online', 'clusops_offline', 'clussoft_query', 'serving_status', 'run', 'copy', 'cluset', 'ping', 'pping', 'check', 'star_status', 'star_run', 'tree_query', 'tree_probe', 'setssh', 'setpwd', 'task_status', 'read_sample', 'write_sample', 'destroy_sample'],
      annotations: { run: { readOnlyHint: false, destructiveHint: true }, copy: { readOnlyHint: false }, setssh: { readOnlyHint: false }, setpwd: { readOnlyHint: false }, write_sample: { readOnlyHint: false }, destroy_sample: { readOnlyHint: false, destructiveHint: true } },
    })
    const saved = f.save()
    await f.gateway.handshake(saved)
    const synced = await f.gateway.syncTools(saved)
    expect(synced.classification).toMatchObject({ mode: 'rules_and_ai', state: 'skipped', reason: 'builtin_profile' })
    const connection = f.connection(saved.connectionId) as any
    expect(connection.adapterProfile).toBe('cluskit2')
    expect(connection.clusterScope).toBe('default')
    const expected: Record<string, string> = { discover: 'discovery', nhc: 'incident', health_check: 'incident', config_update: 'configuration', oob_control: 'configuration', bench_run: 'benchmark', runc_exec: 'benchmark', clusops_query: 'general', clusops_online: 'delivery', clusops_offline: 'delivery', clussoft_query: 'general', serving_status: 'delivery', run: 'configuration', copy: 'configuration', cluset: 'configuration', ping: 'configuration', pping: 'configuration', check: 'configuration', star_status: 'configuration', star_run: 'configuration', tree_query: 'configuration', tree_probe: 'configuration', setssh: 'configuration', setpwd: 'configuration' }
    for (const [name, domain] of Object.entries(expected)) {
      expect(f.tool(saved.connectionId, name), name).toMatchObject({ domainTag: domain, domainSource: 'builtin' })
      const summary = f.tool(saved.connectionId, name).aiSummaryZh
      expect(typeof summary, name).toBe('string')
      expect(summary, name).toMatch(/[\u4e00-\u9fff]/u)
      expect(f.tool(saved.connectionId, name).classifiedDigest, name).toBe(f.tool(saved.connectionId, name).digest)
    }
    for (const name of ['run', 'copy', 'cluset', 'ping', 'pping', 'check', 'nhc', 'star_status', 'star_run', 'tree_query', 'tree_probe']) {
      expect(f.tool(saved.connectionId, name), name).toMatchObject({ sharedBase: true, sharedBaseSource: 'builtin' })
    }
    for (const name of ['setssh', 'setpwd', 'discover', 'task_status', 'write_sample', 'destroy_sample']) {
      expect(f.tool(saved.connectionId, name).sharedBase, name).toBe(false)
    }
    // Unclassified-looking tools in a cluskit2 catalogue are still builtin general, never sent to AI.
    expect(f.tool(saved.connectionId, 'write_sample')).toMatchObject({ domainTag: 'general', domainSource: 'builtin' })
    expect(synced.tools?.length).toBe(connection.tools.length)
  })
})

describe('MCP V2 generic classification, AI errors and manual protection', () => {
  const generic: FixtureState = {
    serverName: 'vendor-observability',
    tools: ['config_fetch', 'bench_run', 'nhc_probe', 'serving_health', 'discover_hosts', 'prom_query', 'write_thing'],
    annotations: { write_thing: { readOnlyHint: false } },
  }

  it('routes known prefixes, reports model_unavailable without losing tools, stores redacted AI failures and resolves them on success', async () => {
    const f = setup(generic)
    const saved = f.save()
    await f.gateway.handshake(saved)
    const rules = await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    expect(rules.classification).toMatchObject({ mode: 'rules_only', state: 'skipped', reason: 'rules_only' })
    expect(f.connection(saved.connectionId).tools.length).toBe(7)
    for (const [name, domain] of Object.entries({ config_fetch: 'configuration', bench_run: 'benchmark', nhc_probe: 'incident', serving_health: 'delivery', discover_hosts: 'discovery' })) {
      expect(f.tool(saved.connectionId, name), name).toMatchObject({ domainTag: domain, domainSource: 'heuristic' })
    }
    expect(f.tool(saved.connectionId, 'prom_query')).toMatchObject({ domainTag: 'general', domainSource: 'unclassified' })
    expect(f.tool(saved.connectionId, 'write_thing')).toMatchObject({ domainTag: 'general', domainSource: 'unclassified' })

    // No classifier/no model must not pretend success and must keep the committed tools.
    const noModel = await f.gateway.syncTools(saved, { classifyMode: 'rules_and_ai' })
    expect(noModel.tools?.length).toBe(7)
    expect(noModel.classification).toMatchObject({ mode: 'rules_and_ai', state: 'failed', reason: 'model_unavailable' })
    expect(noModel.classification.errors[0]).toMatchObject({ category: 'model_unavailable', toolCount: 7, suggestion: expect.stringContaining('配置主助手协调模型') })
    expect(f.connection(saved.connectionId).tools.length).toBe(7)
    expect(f.connection(saved.connectionId).classifyErrors[0]!.payload).toMatchObject({ category: 'model_unavailable' })

    // A failing AI batch leaves tools in general/unclassified and stores the complete redacted diagnostic.
    const seen: Array<{ names: string[]; tools: number }> = []
    const failing: DomainClassifier = async (request) => {
      seen.push({ names: request.tools.map(t => t.toolName), tools: request.tools.length })
      throw Object.assign(new Error('HTTP 429 for https://user:hunter2@api.example.com/v1?api_key=zzz Authorization: Bearer abcdef1234567890 raw=' + f.secret), {
        statusCode: 429, provider: 'fixture-provider', model: 'fixture-model',
        endpoint: 'https://user:hunter2@api.example.com/v1?api_key=zzz', requestId: 'req-429-fixture', durationMs: 321,
        rawOutput: '{"bad":"' + f.secret + '"}',
      })
    }
    const listsBefore = f.log().filter(event => event === 'list').length
    const failed = await f.gateway.syncTools(saved, { classifyMode: 'ai_unclassified_only', classifier: failing })
    // ai_unclassified_only never reconnects or re-lists the MCP server.
    expect(f.log().filter(event => event === 'list').length).toBe(listsBefore)
    expect(seen).toEqual([{ names: ['prom_query', 'write_thing'], tools: 2 }])
    expect(failed.classification).toMatchObject({ mode: 'ai_unclassified_only', state: 'failed', classified: 0, failed: 2, toolCount: 2 })
    const error = failed.classification.errors[0]!
    expect(error).toMatchObject({ category: 'rate_limit', statusCode: 429, provider: 'fixture-provider', model: 'fixture-model', endpoint: 'https://api.example.com/v1', requestId: 'req-429-fixture', durationMs: 321, toolCount: 2 })
    expect(error.suggestion).toContain('限流')
    expect(error.rawError).toContain('[REDACTED')
    for (const forbidden of [f.secret, 'hunter2', 'zzz', 'abcdef1234567890']) {
      expect(error.rawError, forbidden).not.toContain(forbidden)
      expect(error.endpoint ?? '', forbidden).not.toContain(forbidden)
    }
    expect(f.tool(saved.connectionId, 'prom_query')).toMatchObject({ domainTag: 'general', domainSource: 'unclassified' })
    const rows = f.handle.db.readTx(d => d.prepare("SELECT connection_revision,classify_mode,payload_json,resolved_at FROM mcp_domain_classify_errors WHERE connection_id=? AND classify_mode='ai_unclassified_only' ORDER BY created_at DESC").all(saved.connectionId) as any[])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ connection_revision: saved.revision, classify_mode: 'ai_unclassified_only', resolved_at: null })
    const stored = JSON.parse(rows[0].payload_json)
    expect(stored).toMatchObject({ category: 'rate_limit', statusCode: 429, provider: 'fixture-provider', model: 'fixture-model', endpoint: 'https://api.example.com/v1', requestId: 'req-429-fixture', durationMs: 321, toolCount: 2 })
    expect(typeof stored.rawError).toBe('string')
    expect(typeof stored.suggestion).toBe('string')
    expect(rows[0].payload_json).not.toContain(f.secret)
    expect(rows[0].payload_json).not.toContain('hunter2')
    expect(rows[0].payload_json).not.toContain('abcdef1234567890')
    expect(f.connection(saved.connectionId).classifyErrors.some((item: any) => item.mode === 'ai_unclassified_only' && item.resolvedAt === null && item.payload.statusCode === 429)).toBe(true)

    // Successful retry writes ai_sync domains; low confidence falls back to general.
    const retrySeen: string[][] = []
    const successful: DomainClassifier = async (request) => {
      retrySeen.push(request.tools.map(t => t.toolName))
      return request.tools.map(t => t.toolName === 'prom_query'
        ? { toolName: t.toolName, suggestedDomain: 'general', summaryZh: '查询监控指标', confidence: 0.92 }
        : { toolName: t.toolName, suggestedDomain: 'incident', summaryZh: '写入测试数据', confidence: 0.5 })
    }
    const retried = await f.gateway.syncTools(saved, { classifyMode: 'ai_unclassified_only', classifier: successful })
    expect(retrySeen).toEqual([['prom_query', 'write_thing']])
    expect(retried.classification).toMatchObject({ state: 'completed', classified: 2, failed: 0 })
    expect(f.tool(saved.connectionId, 'prom_query')).toMatchObject({ domainTag: 'general', domainSource: 'ai_sync', aiSummaryZh: '查询监控指标', aiConfidence: 0.92 })
    expect(f.tool(saved.connectionId, 'prom_query').classifiedDigest).toBe(f.tool(saved.connectionId, 'prom_query').digest)
    expect(f.tool(saved.connectionId, 'write_thing')).toMatchObject({ domainTag: 'general', domainSource: 'ai_sync', aiSummaryZh: '写入测试数据', aiConfidence: 0.5 })
    expect(f.handle.db.readTx(d => d.prepare("SELECT count(*) n FROM mcp_domain_classify_errors WHERE connection_id=? AND resolved_at IS NULL").get(saved.connectionId))).toEqual({ n: 0 })
    expect(f.connection(saved.connectionId).classifyErrors.filter((item: any) => item.resolvedAt === null)).toEqual([])

    // ai_unclassified_only re-runs only low-confidence AI tools, not the confident one.
    const lowSeen: string[][] = []
    const high: DomainClassifier = async (request) => {
      lowSeen.push(request.tools.map(t => t.toolName))
      return request.tools.map(t => ({ toolName: t.toolName, suggestedDomain: 'incident', summaryZh: '故障写入工具', confidence: 0.9 }))
    }
    const lowRetry = await f.gateway.syncTools(saved, { classifyMode: 'ai_unclassified_only', classifier: high })
    expect(lowSeen).toEqual([['write_thing']])
    expect(lowRetry.classification).toMatchObject({ state: 'completed', classified: 1 })
    expect(f.tool(saved.connectionId, 'write_thing')).toMatchObject({ domainTag: 'incident', domainSource: 'ai_sync', aiConfidence: 0.9 })
  })

  it('never overwrites manual domains or shared_base and marks schema drift instead', async () => {
    const f = setup(generic)
    const saved = f.save()
    await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    const ref = { ...saved, toolName: 'prom_query', digest: f.tool(saved.connectionId, 'prom_query').digest }
    const manual = f.gateway.saveToolDomain({ ...ref, domainTag: 'benchmark', summaryZh: '手工标注的指标查询' })
    expect(manual).toMatchObject({ domainTag: 'benchmark', domainSource: 'manual' })
    expect(f.tool(saved.connectionId, 'prom_query')).toMatchObject({ domainTag: 'benchmark', domainSource: 'manual', aiSummaryZh: '手工标注的指标查询', schemaChangedSinceManual: false })
    // A manual shared_base flag for a third-party batch tool is preserved by rules.
    const sharedRef = { ...saved, toolName: 'write_thing', digest: f.tool(saved.connectionId, 'write_thing').digest }
    f.gateway.saveToolScope({ ...sharedRef, authorized: true, ordinary: false, mode: 'confirmed', sharedBase: true })
    expect(f.tool(saved.connectionId, 'write_thing')).toMatchObject({ sharedBase: true, sharedBaseSource: 'manual' })

    const requested: string[][] = []
    const classifier: DomainClassifier = async (request) => {
      requested.push(request.tools.map(t => t.toolName))
      return request.tools.map(t => ({ toolName: t.toolName, suggestedDomain: 'general', summaryZh: '通用自动摘要', confidence: 0.8 }))
    }
    const synced = await f.gateway.syncTools(saved, { classifyMode: 'rules_and_ai', classifier })
    expect(synced.classification.state).toBe('completed')
    expect(requested.flat()).not.toContain('prom_query')
    expect(f.tool(saved.connectionId, 'prom_query')).toMatchObject({ domainTag: 'benchmark', domainSource: 'manual', aiSummaryZh: '手工标注的指标查询' })
    expect(f.tool(saved.connectionId, 'write_thing')).toMatchObject({ sharedBase: true, sharedBaseSource: 'manual' })
    // Rules and AI may classify heuristic tools, but never the manual one.
    expect(f.tool(saved.connectionId, 'config_fetch')).toMatchObject({ domainSource: 'ai_sync' })

    // Schema change of a manual tool keeps its manual domain/summary and raises a review hint.
    f.setState({ suffix: ' changed' })
    const resynced = await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    const changed = f.tool(saved.connectionId, 'prom_query')
    expect(changed).toMatchObject({ domainTag: 'benchmark', domainSource: 'manual', aiSummaryZh: '手工标注的指标查询', schemaChangedSinceManual: true })
    expect(changed.digest).not.toBe(ref.digest)
    expect(resynced.classification.state).toBe('skipped')
    // Explicit manual re-save clears the hint.
    f.gateway.saveToolDomain({ ...saved, toolName: 'prom_query', digest: changed.digest, domainTag: 'benchmark', summaryZh: '手工标注的指标查询' })
    expect(f.tool(saved.connectionId, 'prom_query').schemaChangedSinceManual).toBe(false)
  })

  it('holds a per-connection sync lock so double-click sync cannot overlap', async () => {
    const f = setup(generic)
    const saved = f.save()
    await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const classifier: DomainClassifier = async request => {
      entered()
      await gate
      return request.tools.map(t => ({ toolName: t.toolName, suggestedDomain: 'general', summaryZh: '并发同步测试', confidence: 0.9 }))
    }
    const first = f.gateway.syncTools(saved, { classifyMode: 'rules_and_ai', classifier })
    await started
    await expect(f.gateway.syncTools(saved, { classifyMode: 'rules_only' })).rejects.toThrow('sync_in_flight')
    release()
    expect((await first).classification.state).toBe('completed')
    expect((await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })).classification.state).toBe('skipped')
  })
})

describe('MCP V2 ordinary-session and managed-worker exposure', () => {
  it('exposes read, write and destructive tools to ordinary sessions via independent flags and native approval', async () => {
    const f = setup({ serverName: 'vendor-ordinary', tools: ['read_ok', 'write_ok', 'destroy_ok'], annotations: { read_ok: { readOnlyHint: true }, write_ok: { readOnlyHint: false }, destroy_ok: { readOnlyHint: false, destructiveHint: true } } })
    const saved = f.save()
    await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    expect(f.gateway.tools('ordinary')).toEqual([])
    f.gateway.setOrdinaryAccess({ ...saved, enabled: true })
    // No assistant binding exists at all in this test.
    expect(f.gateway.tools('assistant')).toEqual([])
    f.gateway.saveToolScope({ ...saved, toolName: 'read_ok', digest: f.tool(saved.connectionId, 'read_ok').digest, authorized: false, ordinary: true, mode: 'read_only' })
    f.gateway.saveToolScope({ ...saved, toolName: 'write_ok', digest: f.tool(saved.connectionId, 'write_ok').digest, authorized: false, ordinary: true, mode: 'confirmed' })
    f.gateway.saveToolScope({ ...saved, toolName: 'destroy_ok', digest: f.tool(saved.connectionId, 'destroy_ok').digest, authorized: true, ordinary: true, mode: 'confirmed' })
    const ordinaryTools = f.gateway.tools('ordinary')
    expect(ordinaryTools.map(t => t.toolName).sort()).toEqual(['destroy_ok', 'read_ok', 'write_ok'])
    const read = ordinaryTools.find(t => t.toolName === 'read_ok') as ExposedTool
    const write = ordinaryTools.find(t => t.toolName === 'write_ok') as ExposedTool
    const destroy = ordinaryTools.find(t => t.toolName === 'destroy_ok') as ExposedTool
    expect(read).toMatchObject({ risk: 'read', mode: 'read_only', requireConfirmation: false, domainTag: 'general', domainSource: 'unclassified', sharedBase: false })
    expect(write).toMatchObject({ risk: 'write', mode: 'confirmed', requireConfirmation: true, readOnlyHint: false, destructiveHint: null })
    expect(destroy).toMatchObject({ risk: 'destructive', mode: 'confirmed', requireConfirmation: true })
    // Ordinary read goes straight through; ordinary writes use DSH-native approval through the confirm callback.
    expect((await f.gateway.call('ordinary', read, { query: 'r' })).preview).toContain('read_ok')
    await expect(f.gateway.call('ordinary', write, { query: 'w' })).rejects.toThrow('mcp_confirmation_unavailable')
    const confirm = vi.fn(async () => true)
    expect((await f.gateway.call('ordinary', write, { query: 'w' }, undefined, undefined, confirm)).preview).toContain('write_ok')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect((await f.gateway.call('ordinary', destroy, { query: 'd' }, undefined, undefined, async () => true)).preview).toContain('destroy_ok')
    // No operations-assistant task or assistant session authority was created by ordinary calls.
    expect(f.handle.db.readTx(d => d.prepare('SELECT count(*) n FROM tasks').get())).toEqual({ n: 0 })
    expect(f.handle.db.readTx(d => d.prepare('SELECT count(*) n FROM mcp_session_authority').get())).toEqual({ n: 0 })
    expect(f.gateway.managedSession('ordinary')).toBe(false)
    f.gateway.setOrdinaryAccess({ ...saved, enabled: false })
    expect(f.gateway.tools('ordinary')).toEqual([])
    await expect(f.gateway.call('ordinary', write, { query: 'w2' })).rejects.toThrow()
  })

  it('serves only allowlisted tools to managed worker sessions, by raw or public name, without gateway confirmation', async () => {
    const f = setup({ serverName: 'vendor-worker', tools: ['read_ok', 'write_ok'], annotations: { read_ok: { readOnlyHint: true }, write_ok: { readOnlyHint: false, destructiveHint: true } } })
    const saved = f.save()
    await f.gateway.syncTools(saved, { classifyMode: 'rules_only' })
    f.gateway.bindAssistant('assistant-src')
    f.handle.db.writeTx(d => d.prepare('INSERT INTO router_epochs(epoch_id,source_session_id,execution_session_id,owner_epoch,fence,generation,policy_revision,model_ref,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('worker-epoch', 'assistant-src', 'worker-session', 'epoch', 1, 1, 1, 'fixture', 'active', Date.now()))
    expect(f.gateway.managedSession('worker-session')).toBe(true)
    expect(f.gateway.tools('worker-session')).toEqual([])
    await expect(f.gateway.call('worker-session', f.gateway.tools('assistant-src').find(t => t.toolName === 'read_ok') as ExposedTool, { query: 'no scope' })).rejects.toThrow()
    // Raw names are accepted and the worker sees all risk tiers and domain metadata.
    f.gateway.setManagedToolScope('worker-session', ['write_ok'])
    const workerTools = f.gateway.tools('worker-session')
    expect(workerTools.map(t => t.toolName)).toEqual(['write_ok'])
    expect(workerTools[0]).toMatchObject({ risk: 'destructive', mode: 'confirmed', requireConfirmation: true, readOnlyHint: false, destructiveHint: true, domainTag: 'general', domainSource: 'unclassified', sharedBase: false })
    const confirm = vi.fn(async () => true)
    expect((await f.gateway.call('worker-session', workerTools[0]!, { query: 'w' }, undefined, undefined, confirm)).preview).toContain('write_ok')
    expect(confirm).not.toHaveBeenCalled()
    // Public names also work and scope is exact: tools outside it are absent.
    const assistantRead = f.gateway.tools('assistant-src').find(t => t.toolName === 'read_ok') as ExposedTool
    f.gateway.setManagedToolScope('worker-session', [assistantRead.publicName])
    expect(f.gateway.tools('worker-session').map(t => t.toolName)).toEqual(['read_ok'])
    expect(f.gateway.getManagedToolScope('worker-session')).toEqual([assistantRead.publicName])
    // A stale closure for a tool outside the new scope is denied.
    await expect(f.gateway.call('worker-session', workerTools[0]!, { query: 'stale scope' })).rejects.toThrow()
    f.gateway.setManagedToolScope('worker-session', null)
    expect(f.gateway.tools('worker-session')).toEqual([])
  })
})
