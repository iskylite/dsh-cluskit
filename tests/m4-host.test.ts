import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import * as OpsMcp from '../packages/plugin-ops-mcp/src/index.ts'
import * as Store from '../packages/plugin-ops-store/src/index.ts'

// Only the fixture's observations are typed here; every implementation under
// test is the published pinned DSH runtime loaded from its official Base roster.
interface Agent {
  ctx: unknown
  session: { id: string }
  status: 'running' | 'idle'
  followup(message: unknown): void
  whenIdle(): Promise<void>
}
interface ToolDefinition {
  name: string
  execute(args: unknown, exec: { agent: Agent; signal: AbortSignal }): Promise<unknown>
}
function latch() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const dsh = createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base = createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load = (name: string, resolve = base) => import(pathToFileURL(resolve.resolve(name)).href)
const fixture = fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs', import.meta.url))
const cleanup: Array<() => void | Promise<void>> = []

afterEach(async () => {
  const problems: unknown[] = []
  for (const dispose of cleanup.splice(0).reverse()) {
    try { await dispose() } catch (error: unknown) { problems.push(error) }
  }
  vi.unstubAllEnvs()
  if (problems.length) throw new AggregateError(problems, 'M4 host teardown failed')
})

async function setup() {
  expect(dsh('./package.json').version).toBe('0.3.0-rc.2')
  const home = mkdtempSync(join(tmpdir(), 'cluskit-m4-host-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_AGENTS_HOME', join(home, 'agents'))
  const secret = 'm4-local-test-' + randomUUID()
  const envKey = 'CLUSKIT_G2_TEST_CREDENTIAL'
  vi.stubEnv(envKey, secret)

  // The real pinned Cordis host, registries, persisted AgentLoop and Peer. The
  // only external seam is a real subprocess speaking MCP over local pipes.
  const { Context } = await load('@deepseek-ai/cordis', dsh)
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin((await load('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-remote-access')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-gateway')).default)
  const llm = await load('@deepseek-ai/dsh-llm')
  await ctx.plugin(llm.default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: 'M4 local host test' })
  await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  await ctx.plugin(Store)
  await ctx.plugin(OpsMcp)
  const reviewer=installFixtureReadReviewer(ctx.cluskitDb,ctx.opsMcp)
  cleanup.push(reviewer.close)

  const { Peer } = await load('@deepseek-ai/dsh-client-connection', dsh)
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  // No ambient owner credential may be inferred from the RPC request body.
  const nonOwner = new Peer(ctx, { principal: { kind: 'fixture-visitor' } })
  const rpc = (method: string, request?: unknown, peer = owner) =>
    ctx.typertGateway.invoke({
      peer, namespace: OpsMcp.mcpRemoteNamespace, method, args: request === undefined ? {} : { request },
    })
  const state = join(home, 'fixture-state.json')
  const events = join(home, 'fixture-events.txt')
  writeFileSync(state, '{}', { mode: 0o600 })
  const config = { transport: 'stdio', command: process.execPath, args: [fixture, state, events], env: [envKey] }
  const launched = () => existsSync(events)
  const calls = () => launched()
    ? readFileSync(events, 'utf8').split('\n').filter(line => line.startsWith('call:')) : []
  const create = async (sessionId: string, agentOptions?: { provider: string; model: string }): Promise<Agent> => {
    const handle = await ctx.agents.create({ sessionId, ...(agentOptions === undefined ? {} : { agentOptions }) })
    cleanup.push(() => handle.dispose())
    return handle.agent as Agent
  }
  const names = (agent?: Agent) => (ctx.tools.getAll(agent) as ToolDefinition[]).map(tool => tool.name)
  const catalog = async () => {
    const { digest } = await rpc('preview', { config })
    const saved = await rpc('save', { config, name: 'Fixture peer', previewDigest: digest })
    expect(launched()).toBe(false)
    expect(await rpc('handshake', saved)).toEqual(saved)
    const synced = await rpc('syncTools', saved)
    const tool = synced.tools.find((entry: { toolName: string }) => entry.toolName === 'read_sample')
    expect(tool).toBeDefined()
    return { ...saved, toolName: tool.toolName, digest: tool.digest }
  }

  return { ctx, llm, rpc, reviewer, config, secret, launched, nonOwner, create, names, catalog, calls }
}

describe('M4 controlled MCP on the pinned DSH Host', () => {
  it('admits owner Remote only; preview/save stay offline and callers cannot nominate an identity', async () => {
    const f = await setup()
    await expect(f.rpc('preview', { config: f.config }, f.nonOwner)).rejects.toThrow()
    await expect(f.rpc('list', undefined, f.nonOwner)).rejects.toThrow()
    await expect(f.rpc('preview', { config: f.config, isOwner: true })).rejects.toThrow('invalid_mcp_request')
    await expect(f.rpc('bindAssistant', { sessionId: 'visitor' })).rejects.toThrow()
    expect(() => f.ctx.cluskitMcpRemote.list()).toThrow('mcp_owner_required')
    expect(f.launched()).toBe(false)
    const ref = await f.catalog()
    await expect(f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: true }, f.nonOwner)).rejects.toThrow()
    expect(f.calls()).toEqual([])
  }, 15_000)

  it('scopes real registrations, checks execution ownership, and withholds stale definitions immediately', async () => {
    const f = await setup()
    const ref = await f.catalog()
    const ordinary = await f.create('m4-ordinary')
    const assistant = await f.create('m4-assistant')
    expect(f.names()).toEqual([])
    expect(f.names(ordinary)).toEqual([])
    expect(f.names(assistant)).toEqual([])
    f.ctx.opsMcp.bindAssistant(assistant.session.id)
    f.reviewer.review(ref,assistant.session.id)
    await f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: false })
    const published = f.names(assistant).find(name => name.endsWith('__read_sample'))
    expect(published).toMatch(/^mcp__/u)
    if (published === undefined) throw new Error('missing assistant registration')
    expect(f.names(ordinary)).toEqual([])
    const captured = f.ctx.tools.get(published, assistant) as ToolDefinition
    const signal = new AbortController().signal

    // A real native registry lookup refuses the same name from another scope.
    const calls = [{ type: 'tool-call', id: 'm4-host-call', name: published, arguments: '{"query":"host"}' }]
    const denied = await f.ctx.tools.execute({ agent: ordinary, calls, signal })
    expect(JSON.stringify(denied)).toContain('UNKNOWN_TOOL')
    await expect(captured.execute({ query: 'host' }, { agent: ordinary, signal } as Parameters<ToolDefinition['execute']>[1]))
      .rejects.toThrow('mcp_scope_denied')
    expect(f.calls()).toEqual([])

    const accepted = await f.ctx.tools.execute({ agent: assistant, calls, signal })
    expect(f.calls()).toEqual(['call:read_sample'])
    expect(JSON.stringify(accepted)).toContain('[REDACTED:CLUSKIT_G2_TEST_CREDENTIAL]')
    expect(JSON.stringify(accepted)).not.toContain(f.secret)

    await f.rpc('setOrdinaryAccess', { connectionId: ref.connectionId, revision: ref.revision, enabled: true })
    await f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: true })
    expect(f.names(ordinary)).toEqual([published])
    const late = await f.create('m4-new-ordinary')
    expect(f.names(late)).toEqual([published])
    const frozen = f.ctx.tools.get(published, late) as ToolDefinition

    await f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: false })
    expect(f.names(ordinary)).toEqual([])
    expect(f.names(late)).toEqual([])
    expect(f.names(assistant)).toContain(published)
    await expect(frozen.execute({ query: 'stale' }, { agent: late, signal } as Parameters<ToolDefinition['execute']>[1]))
      .rejects.toThrow()
    expect(f.calls()).toEqual(['call:read_sample'])

    await f.rpc('saveToolScope', { ...ref, authorized: false, ordinary: false })
    expect(f.names(assistant)).not.toContain(published)
    expect(f.names(ordinary)).toEqual([])
  }, 15_000)

  it('blocks widening a busy real Turn and keeps nested ordinary PTC bindings empty until opt-in', async () => {
    const f = await setup()
    const ref = await f.catalog()
    const entered = latch()
    const unblock = latch()
    class LocalModel extends f.llm.LlmAdapter {
      async *stream() {
        entered.resolve()
        await unblock.promise
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    f.ctx.llm.registerAdapter(['m4-busy-fixture'], new LocalModel())
    const assistant = await f.create('m4-busy-assistant', { provider: 'm4-busy-fixture', model: 'm4-busy-fixture' })
    const ordinary = await f.create('m4-ptc-ordinary')
    const { PtcToolRegistry } = await load('@deepseek-ai/dsh-tool-registry-ptc')
    const ptc = new PtcToolRegistry(ordinary.ctx, { name: 'run_code' })
    const unmount = ptc.mountRoot()
    cleanup.push(unmount)
    f.ctx.opsMcp.bindAssistant(assistant.session.id)
    f.reviewer.review(ref,assistant.session.id)
    await f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: false })
    const published = f.names(assistant).find(name => name.endsWith('__read_sample'))
    expect(published).toMatch(/^mcp__/u)
    if (published === undefined) throw new Error('missing assistant registration')
    expect(f.names(ordinary)).toEqual(['run_code'])
    expect(ptc.bindings(ordinary)).toEqual([])

    assistant.followup(f.llm.createUserMessage({
      content: [{ type: 'text', text: 'Wait in this offline fixture' }], source: { kind: 'user' },
    }))
    const timer = setTimeout(() => entered.reject(new Error('real AgentLoop never called model fixture')), 4_000)
    try {
      await entered.promise
      expect(assistant.status).toBe('running')
      await expect(f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: true })).rejects.toThrow('session_busy')
      expect(ptc.bindings(ordinary)).toEqual([])
      // Revocation is a narrowing and is immediate even while the Turn runs.
      await f.rpc('saveToolScope', { ...ref, authorized: false, ordinary: false })
      expect(f.names(assistant)).not.toContain(published)
    } finally {
      clearTimeout(timer)
      unblock.resolve()
      await assistant.whenIdle()
    }
    await f.rpc('setOrdinaryAccess', { connectionId: ref.connectionId, revision: ref.revision, enabled: true })
    await f.rpc('saveToolScope', { ...ref, authorized: true, ordinary: true })
    expect(ptc.bindings(ordinary).map((tool: ToolDefinition) => tool.name)).toEqual([published])
    expect(f.names(ordinary)).toEqual(['run_code'])
    expect(f.calls()).toEqual([])
  }, 15_000)

})
