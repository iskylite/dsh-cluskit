import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as OpsStore from '../../packages/plugin-ops-store/src/index.ts'

const [phase, home] = process.argv.slice(2)
if ((phase !== 'crash' && phase !== 'restart') || !home || process.env.DSH_HOME !== home) {
  throw new Error('Expected a dedicated DSH_HOME for the M2 crash fixture')
}
const sessionId = 'm2-hard-crash'
const dshRequire = createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const baseRequire = createRequire(dshRequire.resolve('@deepseek-ai/dsh-base/package.json'))
const load = async (name, require = baseRequire) => import(pathToFileURL(require.resolve(name)).href)
const pin = dshRequire('./package.json').version
if (pin !== '0.2.3-alpha.4') throw new Error(`Unexpected DSH fixture host: ${pin}`)
const { Context } = await load('@deepseek-ai/cordis', dshRequire)
const llm = await load('@deepseek-ai/dsh-llm')
const ctx = new Context()
const report = (data) => process.stdout.write(`m2-fixture: ${JSON.stringify(data)}\n`)
const readOps = (query, ...params) => ctx.clusclawDb.readTx(db => db.prepare(query).all(...params))
let activeHandle
let requests = 0

// Real pinned DSH services, persistence and AgentLoop; the only fixture is an
// offline deterministic adapter. No HTTP listener, tools, or real credentials.
class CrashAdapter extends llm.LlmAdapter {
  async *stream() {
    requests++
    if (phase === 'restart') throw new Error('restarting the host must not send another request')
    const events = await activeHandle.agent.session.readEvents()
    report({
      pid: process.pid, pin, requests,
      status: activeHandle.agent.status,
      events: events.map(event => event.type),
      task: readOps('SELECT status,status_reason FROM tasks WHERE session_id=?', sessionId),
      turns: readOps('SELECT state,turn,outcome FROM task_turns WHERE session_id=?', sessionId),
    })
    // Stay in an actual live AgentLoop model request until the parent kills us.
    await new Promise(() => setInterval(() => {}, 60_000))
  }
}

try {
  await ctx.plugin(llm.default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default, { personaPrefix: 'M2 process-crash test' })
  await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default, { agents: [] })
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin(OpsStore)
  ctx.llm.registerAdapter(['m2-crash-fixture'], new CrashAdapter())
  const agentOptions = { provider: 'm2-crash-fixture', model: 'm2-crash-fixture' }

  if (phase === 'crash') {
    activeHandle = await ctx.agents.create({ sessionId, agentOptions })
    const tasks = ctx.clusclawDb.tasks
    const taskId = tasks.createTask(sessionId, 'Bound interrupted task')
    tasks.createTask('unrelated-session', 'Unrelated queued task')
    ctx.clusclawDb.writeTx(db => db.prepare(
      "INSERT INTO physical_holds(hold_id,physical_key,object_ref,holder_kind,holder_ref,generation,acquired_at) VALUES('hold','fixture-physical','fixture-node','benchmark',?,1,?)",
    ).run(taskId, Date.now()))
    tasks.bindTurn(taskId, 1, 1)
    activeHandle.agent.followup(llm.createUserMessage({
      content: [{ type: 'text', text: 'Run the local crash fixture' }], source: { kind: 'user' },
    }))
    await activeHandle.agent.whenIdle()
    throw new Error('AgentLoop unexpectedly stopped before being killed')
  }

  activeHandle = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions })
  await activeHandle.agent.whenIdle()
  // Session/created starts async replay. Give that real listener a bounded
  // window to project the persisted end event before reading the joined evidence.
  let facts = []
  for (let attempt = 0; attempt < 100; attempt++) {
    facts = readOps('SELECT seq FROM task_turn_facts WHERE session_id=? AND event_type=?', sessionId, 'turn/end')
    if (facts.length > 0) break
    await sleep(20)
  }
  const log = await activeHandle.agent.session.readEvents()
  report({
    pid: process.pid, pin, requests,
    status: activeHandle.agent.status,
    events: log.map(event => event.type),
    terminal: log.filter(event => event.type === 'turn/end').map(event => event.data),
    tasks: readOps('SELECT session_id,status,status_reason,control_intent,control_revision FROM tasks ORDER BY session_id'),
    turns: readOps('SELECT state,turn,outcome FROM task_turns WHERE session_id=?', sessionId),
    holds: readOps('SELECT hold_id,released_at FROM physical_holds'),
    persistedEndSeqs: facts.map(row => row.seq),
    officialEndSeqs: log.filter(event => event.type === 'turn/end').map(event => event.seq),
  })
} finally {
  await activeHandle?.dispose()
  await ctx.fiber.dispose()
}
