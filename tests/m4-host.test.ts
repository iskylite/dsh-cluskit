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
import {mcpBenchmarkActionAdapter} from '../packages/plugin-cluskit-ops/src/mcp-benchmark-action-adapter.ts'
import {mcpServingActionAdapter} from '../packages/plugin-cluskit-ops/src/serving-adapter.ts'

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

async function setup(lazy=false) {
  expect(dsh('./package.json').version).toBe('0.3.0-rc.4')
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
  writeFileSync(state, JSON.stringify({lazy}), { mode: 0o600 })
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

  it('loads only pinned tools in a running Agent and immediately removes revoked schemas', async () => {
    const f = await setup(true)
    const ref = await f.catalog()
    const entered = latch(), unblock = latch()
    class LocalModel extends f.llm.LlmAdapter {
      async *stream() {
        entered.resolve()
        await unblock.promise
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    f.ctx.llm.registerAdapter(['lazy-local'], new LocalModel())
    const agent = await f.create('lazy-owner', {provider:'lazy-local',model:'lazy-local'})
    const other = await f.create('lazy-other')
    f.ctx.opsMcp.bindAssistant(agent.session.id)
    f.reviewer.review(ref,agent.session.id)
    await f.rpc('saveToolScope',{...ref,authorized:true,ordinary:false})
    expect(f.names(other)).toEqual([])
    expect(f.names(agent)).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
    const loader = f.ctx.tools.get('mcp_load_tools',agent)
    const text = loader.guidance.text()
    expect(text).toContain('先加载并调用 skill_list')
    expect(text).not.toContain('inputSchema')
    const name = text.match(/mcp__\S+__read_sample/u)?.[0]
    expect(name).toBeTruthy()
    const signal = new AbortController().signal
    await expect(loader.execute({tools:[name]},{agent:other,signal})).rejects.toThrow('mcp_scope_denied')
    agent.followup(f.llm.createUserMessage({content:[{type:'text',text:'offline'}],source:{kind:'user'}}))
    const timer = setTimeout(()=>entered.reject(Error('model timeout')),4000)
    try {
      await entered.promise
      expect(agent.status).toBe('running')
      await expect(loader.execute({tools:[name,'hidden']},{agent,signal})).rejects.toThrow('tool_not_authorized')
      expect(f.names(agent)).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
      const calls = [{type:'tool-call',id:'load',name:'mcp_load_tools',arguments:JSON.stringify({tools:[name]})}]
      const result = await f.ctx.tools.execute({agent,calls,signal})
      expect(f.names(agent),JSON.stringify(result)).toContain(name)
      expect(f.names(other)).toEqual([])
      await expect(f.rpc('saveToolScope',{...ref,authorized:true,ordinary:true})).rejects.toThrow('session_busy')
      await f.rpc('saveToolScope',{...ref,authorized:false,ordinary:false})
      expect(f.names(agent)).not.toContain(name)
      await expect(loader.execute({tools:[name]},{agent,signal})).rejects.toThrow()
      expect(f.calls()).toEqual([])
    } finally { clearTimeout(timer); unblock.resolve(); await agent.whenIdle() }
  },15000)

  it('limits the ordinary loader to explicit read grants and does not share loaded schemas',async()=>{
    const f=await setup(true), ref=await f.catalog()
    const owner=await f.create('lazy-reviewer')
    f.ctx.opsMcp.bindAssistant(owner.session.id)
    const a=await f.create('ordinary-a'), b=await f.create('ordinary-b')
    const connectionId=ref.connectionId, revision=ref.revision
    await f.rpc('setOrdinaryAccess',{connectionId,revision,enabled:true})
    expect(f.names(a)).toEqual([])
    for(const t of f.ctx.opsMcp.list()[0].tools){
      if(!/^(skill_list|sample_[0-9])$/.test(t.toolName))continue
      const pin={connectionId,revision,toolName:t.toolName,digest:t.digest}
      f.reviewer.review(pin,owner.session.id)
      await f.rpc('saveToolScope',{...pin,authorized:true,ordinary:true,mode:'read_only'})
    }
    expect(f.names(a)).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
    const loader=f.ctx.tools.get('mcp_load_tools',a),text=loader.guidance.text()
    expect(text).not.toMatch(/write_sample|skill_get|read_unproven|需确认/)
    const skill=text.match(/mcp__\S+__skill_list/u)?.[0]
    expect(skill).toBeTruthy()
    await loader.execute({tools:[skill]},{agent:a,signal:new AbortController().signal})
    expect(f.names(a)).toContain(skill)
    expect(f.names(b)).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
    await f.rpc('setOrdinaryAccess',{connectionId,revision,enabled:false})
    expect(f.names(a)).toEqual([])
    expect(f.names(b)).toEqual([])
  },15000)

  if(process.env.CLUSKIT_MCP_ACCEPTANCE_BIN)it('checks installed full gateway through SSH without starting device actions',async()=>{
    const f=await setup(), gateway:OpsMcp.Gateway=f.ctx.opsMcp
    const command=process.env.CLUSKIT_MCP_ACCEPTANCE_BIN!
    if(!/^\/[a-zA-Z0-9_./-]+\/clusmcp$/.test(command))throw Error('invalid acceptance binary')
    const config={transport:'stdio',command:'/usr/bin/ssh',args:['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-p','2222','root@localhost',command],env:[]}
    const preview=await f.rpc('preview',{config})
    const c=await f.rpc('save',{name:'Installed full gateway',config,previewDigest:preview.digest})
    let publicName='',skillRead=false
    const hops:string[][]=[]
    class InstalledModel extends f.llm.LlmAdapter {
      async *stream(o:{tools:{name:string}[];messages:unknown[]}){
        hops.push(o.tools.map(t=>t.name))
        if(hops.length>=3){
          skillRead=JSON.stringify(o.messages).includes('skills')
          yield {type:'finish',reason:{kind:'stop'}};return
        }
        const id='step-'+hops.length,name=hops.length===1?'mcp_load_tools':publicName
        const raw=JSON.stringify(hops.length===1?{tools:[publicName]}:{})
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
    yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
      }
    }
    f.ctx.llm.registerAdapter(['installed-model'],new InstalledModel())
    const agent=await f.create('installed-owner',{provider:'installed-model',model:'installed-model'})
    gateway.bindAssistant(agent.session.id)
    const start=Date.now()
    await f.rpc('handshake',c)
    await f.rpc('syncTools',c)
    expect(Date.now()-start).toBeLessThan(12000)
    const tools=gateway.list()[0]!.tools
    expect(tools).toHaveLength(49)
    expect(tools.filter(t=>t.schemaError).map(t=>[t.toolName,t.schemaError])).toEqual([])
    const skill=tools.find(t=>t.toolName==='skill_list')!
    const ref={...c,toolName:skill.toolName,digest:skill.digest}
    f.reviewer.review(ref,agent.session.id)
    gateway.saveToolScope({...ref,authorized:true,ordinary:false,mode:'read_only'})
    expect(f.names(agent)).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
    publicName=gateway.tools(agent.session.id).find(t=>t.toolName==='skill_list')!.publicName
    agent.followup(f.llm.createUserMessage({content:[{type:'text',text:'List available skills'}],source:{kind:'user'}}))
    await agent.whenIdle()
    expect(hops[0]).toEqual(['mcp_load_tools', 'mcp_read_receipt'])
    expect(hops[1]).toContain(publicName)
    expect(hops).toHaveLength(3)
    expect(skillRead).toBe(true)
    const a=f.reviewer.authority
    const offBench=a.registerBindingAdapter('cluskit2_benchmark',mcpBenchmarkActionAdapter(gateway,a))
    const offServing=a.registerBindingAdapter('cluskit2_serving',mcpServingActionAdapter(gateway,a))
    try{
      for(const toolName of ['bench_run','clusops_online','clusops_offline'] as const){
        const action=toolName==='bench_run'?'benchmark.run':toolName==='clusops_online'?'serving.online':'serving.offline'
        const p=toolName==='bench_run'?await gateway.previewBenchmarkAction({...c,action}):await gateway.previewServingAction({...c,action,toolName})
        expect(p.definition.nativeRoute?.kind).toBe('direct')
        expect(a.reviewBinding({sessionId:agent.session.id,expectedBindingRevision:1,expectedRevision:0,requestKey:'review-'+toolName,definition:p.definition}).bindingId).toBeTruthy()
      }
    }finally{offServing();offBench()}
  },45000)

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
