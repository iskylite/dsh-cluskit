import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const fixture = fileURLToPath(new URL('./fixtures/m2-agent-crash.mjs', import.meta.url))
const prefix = 'm2-fixture: '
const limitMs = 12_000

async function invoke(home: string, phase: 'crash' | 'restart') {
  const child = spawn(process.execPath, [fixture, phase, home], {
    cwd: home,
    env: {
      HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'),
      DSH_TELEMETRY_DISABLED: '1', NO_COLOR: '1',
      ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  const rows: Record<string, unknown>[] = []
  child.stderr.setEncoding('utf8').on('data', (value: string) => { stderr = (stderr + value).slice(-8_000) })
  const lines = createInterface({ input: child.stdout })
  let intentionallyKilled = false
  let invalidReport: unknown
  lines.on('line', line => {
    if (!line.startsWith(prefix)) return
    try {
      rows.push(JSON.parse(line.slice(prefix.length)) as Record<string, unknown>)
      if (phase === 'crash' && rows.length === 1) intentionallyKilled = child.kill('SIGKILL')
    } catch (error: unknown) {
      invalidReport = error
      child.kill('SIGKILL')
    }
  })
  const timeout = setTimeout(() => { child.kill('SIGKILL') }, limitMs)
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => { resolve({ code, signal }) })
    })
    if (invalidReport !== undefined) throw new Error('Malformed crash fixture handshake', { cause: invalidReport })
    expect(rows, `DSH ${phase} produced no complete evidence: ${JSON.stringify(exit)}; ${stderr}`).toHaveLength(1)
    expect(exit, stderr).toEqual(phase === 'crash' ? { code: null, signal: 'SIGKILL' } : { code: 0, signal: null })
    expect(intentionallyKilled).toEqual(phase === 'crash')
    return rows[0]!
  } finally {
    clearTimeout(timeout)
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
const hostVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
it('survives SIGKILL during a real pinned DSH AgentLoop request and recovers without making another Run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cluskit-m2-agent-crash-'))
  try {
    const before = await invoke(root, 'crash')
    expect(before).toMatchObject({
      pin: hostVersion, requests: 1, status: 'running',
      task: [{ status: 'active', status_reason: 'running' }],
      turns: [{ state: 'running', turn: 1, outcome: null }],
    })
    expect(before.events).toEqual(expect.arrayContaining(['turn/start', 'step/start', 'request/header']))
    expect(before.events).not.toContain('turn/end')

    const after = await invoke(root, 'restart')
    expect(after.pid).not.toBe(before.pid)
    expect(after).toMatchObject({
      pin: hostVersion, requests: 0, status: 'idle',
      terminal: [{ turn: 1, reason: { kind: 'interrupted' } }],
      tasks: [
        { session_id: 'm2-hard-crash', status: 'interrupted', status_reason: 'process_interrupted', control_intent: 'run', control_revision: 1 },
        { session_id: 'unrelated-session', status: 'active', status_reason: 'queued', control_intent: 'run', control_revision: 1 },
      ],
      turns: [{ state: 'interrupted', turn: 1, outcome: 'interrupted' }],
      holds: [{ hold_id: 'hold', released_at: null }],
    })
    expect(after.officialEndSeqs).toEqual(after.persistedEndSeqs)
    expect((after.events as string[]).filter(event => event === 'turn/start')).toEqual(['turn/start'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
