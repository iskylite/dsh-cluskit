import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { runtimeHealth } from '../packages/plugin-ops-store/src/runtime-health.ts'
import { acquireRuntimeOwner } from '../packages/plugin-ops-store/src/runtime-owner.ts'
import { Gateway } from '../packages/plugin-ops-mcp/src/gateway.ts'
import { installOpsUiHost } from '../packages/plugin-ops-ui/src/host.ts'
import { inject as uiInject } from '../packages/plugin-ops-ui/src/index.ts'
import { seedPolicy } from '../packages/plugin-ops-ui/src/policy.ts'
import { installManifest } from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import { assembleWorkingContext } from '../packages/plugin-rsi-eval/src/working-context.ts'
import { installFixtureReadReviewer } from './helpers/reviewed-mcp.ts'

const req = createRequire(import.meta.url)
const dsh = createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
const base = createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load = (name: string) => import(pathToFileURL(base.resolve(name)).href) as Promise<any>

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const fn of cleanup.splice(0).reverse()) {
    await fn()
  }
})

function makeDbFixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cluskit-systemic-')))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const store = openStore(home, () => {})
  cleanup.push(() => store.close())
  const owner = acquireRuntimeOwner(home, 'embedded')
  cleanup.push(() => owner.close())
  store.db.writeTx((d) => {
    d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
    d.prepare(
      "INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)",
    ).run()
  })
  return { home, db: store.db, owner }
}

function insertMcpCall(
  db: Pick<Ops.OpsStore, 'writeTx'>,
  opts: { callId: string; sessionId: string; toolName: string; createdAt: number },
) {
  db.writeTx((d) => {
    d.prepare(
      `INSERT OR IGNORE INTO mcp_connections(id,name,display_name,transport,config_json,handshake_state,enabled,revision,last_handshake_at,created_at,updated_at)
       VALUES('conn-1','test-mcp','Test MCP','stdio','{"transport":"stdio","command":"/bin/true","args":[],"env":[]}','healthy',1,1,100,100,100)`,
    ).run()
    d.prepare(
      `INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,truncated,status,duration_ms,created_at)
       VALUES(?,'conn-1',1,?,?,'{"nodes":"p7c2"}','{"ok":true}',0,'ok',12,?)`,
    ).run(opts.callId, opts.toolName, opts.sessionId, opts.createdAt)
  })
}

describe('systemic runtime fixes', () => {
  it('1) assembleWorkingContext excludeSessionId drops own session mcp_connection_calls while keeping others', () => {
    const f = makeDbFixture()
    const ownSid = 'cluskit-worker-own'
    const otherSid = 'cluskit-worker-other'
    insertMcpCall(f.db, { callId: 'call-own-1', sessionId: ownSid, toolName: 'own_tool', createdAt: 1000 })
    insertMcpCall(f.db, { callId: 'call-other-1', sessionId: otherSid, toolName: 'other_tool', createdAt: 1001 })
    insertMcpCall(f.db, { callId: 'call-assistant-1', sessionId: 'assistant', toolName: 'assistant_tool', createdAt: 1002 })

    f.db.writeTx((d) => {
      d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,acceptance_criteria,status,status_reason,control_intent,control_revision,revision,current_contract_revision,priority,created_at,updated_at) VALUES('task-1','assistant','general','T1','req','','active','running','run',1,1,1,0,1,1)").run()
      d.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES('task-1',1,1,'d1','{\"requirements\":\"req\"}',1)").run()
      d.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at) VALUES('run-1','task-1',1,'d1',1,1,'admission','ref',1,'initial','readonly_worker','running','fixture/model',1,0,8,131072,1,1)").run()
      d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,execution_session_id,owner_epoch,fence,state,claimed_at) VALUES('asg-1','run-1','task-1',?,?,1,'running',1)").run(ownSid, f.owner.epoch)
      d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,execution_session_id,owner_epoch,fence,state,claimed_at) VALUES('asg-2','run-1','task-1',?,?,2,'ended',1)").run(otherSid, f.owner.epoch)
    })

    const withOwn = assembleWorkingContext(f.db, { sessionId: 'assistant', taskId: 'task-1' })
    const withoutOwn = assembleWorkingContext(f.db, { sessionId: 'assistant', taskId: 'task-1', excludeSessionId: ownSid })

    expect(withOwn.archive?.toolCalls.map((c) => c.callId)).toContain('call-own-1')
    expect(withOwn.archive?.toolCalls.map((c) => c.callId)).toContain('call-other-1')
    expect(withoutOwn.archive?.toolCalls.map((c) => c.callId)).not.toContain('call-own-1')
    expect(withoutOwn.archive?.toolCalls.map((c) => c.callId)).toContain('call-other-1')
    expect(withoutOwn.archive?.toolCalls.map((c) => c.callId)).toContain('call-assistant-1')
  })

  it('2) worker-manifest freezes workingContext per turn even when mcp_connection_calls changes mid-turn, and refreshes on next turn', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'cluskit-worker-freeze-')))
    const prior = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const { Context } = await load('@deepseek-ai/cordis')
    const ctx = new Context()
    const llm = await load('@deepseek-ai/dsh-llm')
    const provider = 'worker-freeze-fixture'
    cleanup.push(async () => {
      await ctx.fiber.dispose()
      if (prior === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prior
      rmSync(home, { recursive: true, force: true })
    })

    await ctx.plugin(llm.default)
    for (const x of ['session-store', 'session-projection', 'tools', 'agent']) {
      await ctx.plugin((await load('@deepseek-ai/dsh-' + x)).default)
    }
    await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(home, 'sessions'), compression: 'none' })
    await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
    await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: 'Worker freeze fixture' })
    await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
    await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
    await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
    await ctx.plugin(Ops)

    ctx.cluskitDb.writeTx((tx: any) => {
      tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
      seedPolicy(tx, { provider, model: 'worker' }, Date.now())
    })
    const manifest = installManifest(ctx, join(home, 'materials'), { fixtureRoutes: [provider] })
    const { registerRouter: _r, ...workerManifest } = manifest
    ctx.provide('rsiEval', { manifest: workerManifest })

    const workerBodies: string[] = []
    let turnStep = 0
    let insertedMidTurn = false
    let phase: 'turn1' | 'turn2' = 'turn1'
    class Adapter extends llm.LlmAdapter {
      async resolveModel(p: string, id: string) {
        return { provider: p, id, name: id, context: { contextWindow: 65536 }, defaultMaxTokens: 4096 }
      }
      async *stream(o: any) {
        const ctxMsg = [...o.messages]
          .reverse()
          .find((m: any) => m.role === 'user' && m.source?.kind === 'runtime-context')
        const sec = ctxMsg?.source?.sections?.find((s: any) => s.name === 'cluskit-worker-context')
        if (sec) workerBodies.push(sec.text)

        if (phase === 'turn1') {
          turnStep++
          if (turnStep === 1) {
            // Insert a new mcp_connection_calls row on the *assistant* session mid-turn.
            // Without turn-scoped caching, step 2 would rebuild workingContext and change frame.body.
            if (!insertedMidTurn) {
              insertedMidTurn = true
              insertMcpCall(ctx.cluskitDb, {
                callId: 'mid-turn-call',
                sessionId: 'assistant',
                toolName: 'mid_turn_tool',
                createdAt: Date.now(),
              })
            }
            const id = 'wc-t1-s1'
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id, name: 'assistant_worker_context', argumentsDelta: '{}' }
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'assistant_worker_context', arguments: '{}' } }
            yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          const id = 'wc-t1-q1'
          const args = JSON.stringify({ requestKey: 'q-freeze-1', prompt: '确认继续？', options: ['继续'] })
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id, name: 'assistant_worker_question', argumentsDelta: args }
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'assistant_worker_question', arguments: args } }
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }

        const id = 'wc-t2-r1'
        const args = JSON.stringify({ requestKey: 'r-freeze-2', kind: 'ready', summary: 'done' })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name: 'assistant_worker_report', argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'assistant_worker_report', arguments: args } }
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      }
    }
    ctx.llm.registerAdapter([provider], new Adapter())
    await ctx.agents.create({ sessionId: 'assistant' })
    for (const name of uiInject) if (!ctx.get(name)) ctx.provide(name, {})
    let host!: ReturnType<typeof installOpsUiHost>
    await ctx.plugin({ name: 'worker-freeze-host-fixture', inject: uiInject, apply(inner: any) { host = installOpsUiHost(inner) } })

    const db = ctx.cluskitDb
    const admitted = db.assistantInbox.admit({ sessionId: 'assistant', clientMessageId: 'freeze-msg-1', content: '执行冻结测试任务' })
    const res = db.assistantInbox.commit({
      sessionId: 'assistant',
      requestKey: 'freeze-req-1',
      decisions: [{ inputId: admitted.inputId, kind: 'accept', title: '冻结测试任务' }],
    })
    const taskId = res.results[0]!.taskId!
    await host.workers.whenIdle()
    expect(workerBodies.length).toBe(2)
    // Turn 1 step 1 and step 2 must have byte-for-byte identical workingContext body
    expect(workerBodies[1]).toBe(workerBodies[0])
    expect(workerBodies[1]).not.toContain('mid-turn-call')

    // Answer the question to trigger turn 2 on the reused worker session
    phase = 'turn2'
    const q = db.readTx((d: any) => d.prepare('SELECT question_id, version FROM run_questions WHERE task_id=?').get(taskId))
    const t = db.readTx((d: any) => d.prepare('SELECT revision, control_revision FROM tasks WHERE id=?').get(taskId))
    db.runtime.answer({
      sessionId: 'assistant',
      taskId,
      questionId: String(q.question_id),
      expectedVersion: Number(q.version),
      expectedRevision: Number(t.revision),
      expectedControlRevision: Number(t.control_revision),
      answer: '继续',
      requestKey: 'freeze-ans-1',
    })
    await host.workers.whenIdle()
    expect(workerBodies.length).toBeGreaterThanOrEqual(3)
    // On turn 2, cache was invalidated at turn/end so mid-turn-call is now visible
    expect(workerBodies[2]).not.toBe(workerBodies[0])
    expect(workerBodies[2]).toContain('mid-turn-call')
  })

  it('3) runtimeHealth excludes parked router_deferred_inputs while keeping un-deferred pending_route inputs', () => {
    const f = makeDbFixture()
    const { assistantInbox } = Ops.createAssistantRuntime(f.db, f.owner)
    const deferred = assistantInbox.admit({ sessionId: 'assistant', clientMessageId: randomUUID(), content: 'deferred msg' })
    const livePending = assistantInbox.admit({ sessionId: 'assistant', clientMessageId: randomUUID(), content: 'live msg' })
    const releasedPending = assistantInbox.admit({ sessionId: 'assistant', clientMessageId: randomUUID(), content: 'released msg' })

    f.db.writeTx((d) => {
      d.prepare("INSERT INTO assistant_route_batches(batch_id,attempt_id,request_key,session_id,route_ref,policy_revision,generation,manifest_json,state,created_at) VALUES('b1','a1','rk1','assistant','fixture/model',1,1,'{}','committed',1000)").run()
      d.prepare("INSERT INTO assistant_route_batches(batch_id,attempt_id,request_key,session_id,route_ref,policy_revision,generation,manifest_json,state,created_at) VALUES('b2','a2','rk2','assistant','fixture/model',1,1,'{}','committed',2000)").run()
      d.prepare("INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at,released_at) VALUES(?,'assistant','b1','router_input_budget',1000,NULL)").run(deferred.inputId)
      d.prepare("INSERT INTO router_deferred_inputs(input_id,source_session_id,batch_id,code,created_at,released_at) VALUES(?,'assistant','b2','router_input_budget',2000,3000)").run(releasedPending.inputId)
      d.prepare("UPDATE assistant_inputs SET created_at=1000 WHERE input_id=?").run(deferred.inputId)
      d.prepare("UPDATE assistant_inputs SET created_at=5000 WHERE input_id=?").run(livePending.inputId)
      d.prepare("UPDATE assistant_inputs SET created_at=6000 WHERE input_id=?").run(releasedPending.inputId)
    })

    const h = runtimeHealth(f.db, f.owner, 10000)
    expect(h.queues.routing.count).toBe(2)
    expect(h.queues.routing.oldestAt).toBe(5000)
  })

  it('4) Router defaults maxTokens to 4096 even when adapter defaultMaxTokens is 256000, and router_input_budget fallback projects reply', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'cluskit-router-fix-')))
    const prior = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const { Context } = await load('@deepseek-ai/cordis')
    const ctx = new Context()
    const llm = await load('@deepseek-ai/dsh-llm')
    const provider = 'router-max-tokens-fixture'
    cleanup.push(async () => {
      await ctx.fiber.dispose()
      if (prior === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prior
      rmSync(home, { recursive: true, force: true })
    })

    await ctx.plugin(llm.default)
    for (const x of ['session-store', 'session-projection', 'tools', 'agent']) {
      await ctx.plugin((await load('@deepseek-ai/dsh-' + x)).default)
    }
    await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(home, 'sessions'), compression: 'none' })
    await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
    await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: 'Router fix fixture' })
    await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
    await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
    await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
    await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
    await ctx.plugin(Ops)
    ctx.cluskitDb.writeTx((tx: any) => {
      tx.prepare("INSERT OR IGNORE INTO mcp_session_authority VALUES(1,'assistant')").run()
      seedPolicy(tx, { provider, model: 'router' }, Date.now())
    })
    const manifest = installManifest(ctx, join(home, 'materials'), { fixtureRoutes: [provider] })
    const { registerWorker: _w, ...routerManifest } = manifest
    ctx.provide('rsiEval', { manifest: routerManifest })

    const sent: any[] = []
    let mode: 'normal' | 'huge' = 'normal'
    class Adapter extends llm.LlmAdapter {
      async listModels(p: string) {
        return [await this.resolveModel(p, 'router')]
      }
      async resolveModel(p: string, id: string) {
        return { provider: p, id, name: id, context: { contextWindow: 1048576 }, defaultMaxTokens: 256000 }
      }
      async *stream(o: any) {
        sent.push(o)
        const user = [...o.messages]
          .reverse()
          .find((m: any) => m.role === 'user' && m.source?.kind === 'user' && m.content?.[0]?.text.includes('"inputs"'))
        const parsed = JSON.parse(user.content[0].text)
        const input = (parsed.frozenBatch ?? parsed).inputs[0]
        const raw = JSON.stringify({
          decisions: [{ inputId: input.inputId, intents: [{ kind: 'reply', quote: input.content, reply: '收到' }] }],
        })
        const id = 'rt-' + sent.length
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name: 'assistant_router_propose', argumentsDelta: raw }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'assistant_router_propose', arguments: raw } }
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        void mode
      }
    }
    ctx.llm.registerAdapter([provider], new Adapter())
    await ctx.agents.create({ sessionId: 'assistant' })
    for (const name of uiInject) if (!ctx.get(name)) ctx.provide(name, {})
    let host!: ReturnType<typeof installOpsUiHost>
    await ctx.plugin({ name: 'router-fix-host-fixture', inject: uiInject, apply(inner: any) { host = installOpsUiHost(inner) } })

    // 4a) Normal message verifies maxTokens is capped at 4096 rather than adapter's 256000
    host.admission.admit({ sessionId: 'assistant', clientMessageId: 'rt-max-1', content: '你好' })
    await host.admission.whenIdle()
    expect(sent.length).toBeGreaterThanOrEqual(1)
    expect(sent[0].maxTokens).toBe(4096)
    const charge = ctx.cluskitDb.readTx((d: any) =>
      d.prepare('SELECT reserved_tokens FROM router_model_charges ORDER BY rowid DESC LIMIT 1').get(),
    )
    expect(Number(charge.reserved_tokens)).toBeLessThan(64000)

    // 4b) Oversized prompt forces fallback path: deferred row is recorded, UI timeline reflects it, and runtimeHealth routing queue excludes parked deferred input
    const beforeBatchCount = Number(ctx.cluskitDb.readTx((d: any) => d.prepare("SELECT count(*) n FROM assistant_route_batches").get())?.n ?? 0)
    ctx.systemPrompt.section({ name: 'cluskit-test-router-huge', order: 99, text: 'x'.repeat(195_000) })
    host.admission.admit({ sessionId: 'assistant', clientMessageId: 'rt-budget-1', content: 'x'.repeat(200) })
    await host.admission.whenIdle()
    const batches = ctx.cluskitDb.readTx((d: any) => d.prepare('SELECT state, error FROM assistant_route_batches ORDER BY rowid').all())
    expect(batches.length).toBeGreaterThan(beforeBatchCount)
    expect(batches.at(-1)?.error).toBe('router_tool_result_budget')
    const deferred = ctx.cluskitDb.readTx((d: any) =>
      d.prepare('SELECT code, released_at FROM router_deferred_inputs ORDER BY rowid DESC LIMIT 1').get(),
    )
    expect(deferred?.code).toBe('router_tool_result_budget')
    expect(deferred?.released_at).toBeNull()
    const status = host.admission.timeline('assistant')
    const failedMsg = status.messageStates?.find((m: any) => m.root && m.phase === 'deferred')
    expect(failedMsg).toBeTruthy()
    expect(failedMsg?.reason).toBe('unavailable')
    expect(String(failedMsg?.detail ?? '')).toContain('单步上下文上限')
    // runtimeHealth must NOT treat the parked deferred input as stuck routing queue backlog
    const rh = ctx.cluskitDb.readTx((d: any) =>
      d.prepare("SELECT count(*) n FROM assistant_inputs WHERE state='pending_route' AND NOT EXISTS(SELECT 1 FROM router_deferred_inputs f WHERE f.input_id=assistant_inputs.input_id AND f.released_at IS NULL)").get(),
    )
    expect(Number(rh?.n)).toBe(0)
  })

  it('5) Gateway.execute surfaces scrubbed remote error text in MCP_TOOL_ERROR', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'cluskit-mcp-err-')))
    cleanup.push(() => rmSync(home, { recursive: true, force: true }))
    const handle = openStore(home, () => {})
    cleanup.push(() => handle.close())
    const gateway = new Gateway(handle.db, home)
    cleanup.push(async () => { await gateway.close() })
    const reviewer = installFixtureReadReviewer(handle.db, gateway)
    cleanup.push(() => reviewer.close())
    gateway.bindAssistant('owner')

    const secret = 'super-secret-token-' + randomUUID()
    const envName = 'CLUSKIT_ERR_TEST_SECRET'
    vi.stubEnv(envName, secret)

    const serverScript = join(home, 'err-mcp.mjs')
    writeFileSync(
      serverScript,
      `
import readline from 'node:readline'
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  const msg = JSON.parse(line)
  if (msg.id === undefined) continue
  const { id, method, params } = msg
  if (method === 'initialize') {
    send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'err-fixture', version: '1.0.0' } })
  } else if (method === 'tools/list') {
    send(id, { tools: [{ name: 'gather_fw', description: 'Gather fw', inputSchema: { type: 'object', properties: { nodes: { type: 'string' } } }, annotations: { readOnlyHint: true } }] })
  } else if (method === 'tools/call') {
    send(id, { isError: true, content: [{ type: 'text', text: 'BMC credentials in site.yaml are incomplete (token=' + process.env.${envName} + ')' }] })
  } else {
    send(id, {})
  }
}
`,
      { mode: 0o600 },
    )

    const config = { transport: 'stdio' as const, command: process.execPath, args: [serverScript], env: [envName] }
    const saved = gateway.save({ name: 'Err Fixture', config, previewDigest: gateway.preview(config).digest })
    await gateway.syncTools(saved)
    const tool = gateway.list()[0]!.tools.find((t) => t.toolName === 'gather_fw')!
    reviewer.review({ ...saved, toolName: tool.toolName, digest: tool.digest }, 'owner')

    let thrown: unknown
    try {
      await (gateway as unknown as { execute: (...args: unknown[]) => Promise<unknown> }).execute('owner', { ...saved, toolName: tool.toolName, digest: tool.digest }, undefined, { nodes: 'p7c2' }, true, new AbortController().signal)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(Error)
    const msg = (thrown as Error).message
    expect(msg).toContain('MCP_TOOL_ERROR')
    expect(msg).toContain('BMC credentials in site.yaml are incomplete')
    expect(msg).not.toContain(secret)
    const row = handle.db.readTx((d: any) =>
      d.prepare('SELECT status, error_code, error_detail FROM mcp_connection_calls ORDER BY rowid DESC LIMIT 1').get(),
    )
    expect(row.status).toBe('error')
    expect(row.error_code).toBe('MCP_TOOL_ERROR')
    expect(String(row.error_detail)).toContain('BMC credentials in site.yaml are incomplete')
    expect(String(row.error_detail)).not.toContain(secret)
  })
})
