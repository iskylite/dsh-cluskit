import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OpsDatabase, TaskRuntime, acquireRuntimeOwner, bindAssistantIdentityIn,
  inferAsyncContract, matchAsyncStart, businessPayload, blockingArgs, createMcpJobIn, recordMcpJobPollIn, mcpJobWaitOutcomeIn,
  runningMcpJobsIn, normalizeContract, matchNativeTask, deriveTaskDisplayState,
} from '@cluskit/plugin-ops-store'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'
import { McpJobTracker, findHandlePath } from '../packages/plugin-ops-mcp/src/async-jobs.ts'

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const temps: string[] = []
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }) })

const schema = (props: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties: props, required })
const clusTools = [
  { toolName: 'config_update', readOnly: false, inputSchema: schema({ nodes: { type: 'string' }, select: { type: 'array' }, sync: { type: 'boolean' } }) },
  { toolName: 'task_status', readOnly: true, inputSchema: schema({ task_id: { type: 'string' }, include_results: { type: 'boolean' } }) },
  { toolName: 'task_stream', readOnly: true, inputSchema: schema({ task_id: { type: 'string' }, from_seq: { type: 'integer' }, wait_ms: { type: 'integer' } }, ['task_id']) },
  { toolName: 'task_list', readOnly: true, inputSchema: schema({ limit: { type: 'integer' } }) },
]
const genericTools = [
  { toolName: 'deploy_service', readOnly: false, inputSchema: schema({ name: { type: 'string' } }, ['name']) },
  { toolName: 'get_job_status', readOnly: true, inputSchema: schema({ jobId: { type: 'string' } }, ['jobId']) },
  { toolName: 'list_services', readOnly: true, inputSchema: schema({}) },
]

describe('V2 Patch 3 §7.3 · generic async contract (pure)', () => {
  it('infers a cluskit-like contract without any server/tool whitelist', () => {
    const c = inferAsyncContract(clusTools, 'config_update')!
    expect(c.poll).toEqual({ tool: 'task_status', args: { task_id: '{handle}' } })
    expect(c.handle.paths[0]).toBe('$.task_id')
  })
  it('infers a contract for an unrelated MCP (camelCase jobId, get_job_status)', () => {
    const c = inferAsyncContract(genericTools, 'deploy_service')!
    expect(c.poll).toEqual({ tool: 'get_job_status', args: { jobId: '{handle}' } })
    expect(c.handle.paths).toContain('$.jobId')
  })
  it('returns null when no same-connection read status tool exists', () => {
    expect(inferAsyncContract([genericTools[0]!, genericTools[2]!], 'deploy_service')).toBeNull()
  })
  it('matches only running start receipts, never sync completions or queries of an existing handle', () => {
    const c = inferAsyncContract(clusTools, 'config_update')!
    const started = { structuredContent: { mode: 'async', state: 'RUNNING', task_id: 'update_fw-1' } }
    expect(matchAsyncStart(c, businessPayload(started), { nodes: 'p7c2', sync: false })).toEqual({ handle: 'update_fw-1', remoteState: 'RUNNING' })
    expect(matchAsyncStart(c, businessPayload({ structuredContent: { state: 'COMPLETE', task_id: 'gather-1' } }), {})).toBeNull()
    expect(matchAsyncStart(c, businessPayload(started), { task_id: 'update_fw-1' })).toBeNull()
    const g = inferAsyncContract(genericTools, 'deploy_service')!
    expect(matchAsyncStart(g, businessPayload({ content: [{ type: 'text', text: '{"jobId":"j-9","status":"queued"}' }] }), { name: 'web' }))
      .toEqual({ handle: 'j-9', remoteState: 'queued' })
  })
  it('recognises MCP native Tasks, blocking args and handle paths', () => {
    expect(matchNativeTask({ task: { taskId: 't-1', status: 'working' } })).toEqual({ handle: 't-1', remoteState: 'working' })
    expect(matchNativeTask({ task: { taskId: 't-1', status: 'completed' } })).toBeNull()
    expect(blockingArgs({ task_id: 'x', wait_ms: 60000 })).toBe(true)
    expect(blockingArgs({ task_id: 'x', wait_ms: 0 })).toBe(false)
    expect(findHandlePath({ data: { job: { ref: 'abc' } } }, 'abc')).toBe('$.data.job.ref')
    expect(() => normalizeContract({ handle: { paths: ['$.id'] }, poll: { tool: 'x', args: { id: 'literal' } } })).toThrow('invalid_async_contract')
  })
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-mcp-job-'))
  mkdirSync(join(dir, 'cluskit'), { recursive: true, mode: 0o700 })
  temps.push(dir)
  const db = new OpsDatabase(join(dir, 'ops.db'), true)
  const now = Date.now()
  const taskId = 'task-fw', conn = '33333333-3333-4333-8333-333333333333'
  const contractJson = JSON.stringify({ requirements: '更新 p7c2 的 BMC 固件到 1.80', acceptance_criteria: '', business: { domain: 'configuration', intent: 'prepare', workMode: 'draft' } })
  db.writeTx(d => {
    bindAssistantIdentityIn(d, 'assistant')
    d.prepare('UPDATE runtime_state SET recovery_quarantine=0, recovery_generation=1 WHERE singleton=1').run()
    d.prepare(`INSERT OR IGNORE INTO model_routing_policies(policy_id,display_name,mode,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p','p','single_model','m',1,1,?)`).run(now)
    d.prepare(`INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES(?,?,'stdio','{}','healthy',1,1,?,?)`).run(conn, 'any-mcp', now, now)
    for (const t of genericTools) {
      const digest = sha256(t.toolName)
      d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error)
        VALUES(?,?,'',?,?,?,?,1,?,1,?,NULL)`).run(conn, t.toolName, JSON.stringify(t.inputSchema), t.readOnly ? 1 : 0, t.readOnly ? 0 : 1, digest, t.readOnly ? 'read_only' : 'confirmed', digest)
    }
    d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,control_revision,revision,current_contract_revision,completion_policy,created_at,updated_at)
      VALUES(?,?,'general','更新固件','更新固件','active','running','run',1,1,1,'auto_readonly',?,?)`).run(taskId, 'assistant', now, now)
    d.prepare('INSERT INTO task_revisions(task_id,revision,canonical_version,contract_json,content_digest,created_at) VALUES(?,1,1,?,?,?)').run(taskId, contractJson, sha256(contractJson), now)
    d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
      VALUES('run-1',?,1,?,1,1,'owner_accept','req-1',1,'initial','readonly_worker','running','m',1,0,8,10000,?,?)`).run(taskId, sha256(contractJson), now, now)
    d.prepare(`INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('a-1','run-1',?,'e','cluskit-worker-fw',1,'running',?,NULL)`).run(taskId, now)
    const assistantRow = d.prepare('SELECT assistant_id FROM assistant_task_owners WHERE task_id=?').get(taskId) ?? d.prepare('SELECT assistant_id FROM logical_assistants LIMIT 1').get()
    if (assistantRow?.assistant_id) {
      d.prepare(`INSERT INTO action_owner_commands(command_id,assistant_id,task_id,owner_session_id,binding_revision,task_revision,contract_revision,control_revision,generation,issuer_kind,body_json,body_hash,request_key,created_at)
        VALUES('cmd-origin-fw',?,?,'assistant',1,1,1,1,1,'typed_command','{}',?,'cmd-origin-fw',?)`).run(String(assistantRow.assistant_id), taskId, sha256('{}'), now)
    }
  })
  return { dir, db, now, taskId, conn }
}

describe('V2 Patch 3 §7.3 · runtime takeover end-to-end', () => {
  it('migrates to the latest schema with the new tables', () => {
    const { db } = setup()
    expect(db.schemaVersion()).toBe(latestSchemaVersion)
    expect(latestSchemaVersion).toBeGreaterThanOrEqual(60)
    db.close()
  })

  it('detects a job from any MCP, guards in-turn polling, polls to terminal and resumes the Worker', async () => {
    const { dir, db, taskId, conn } = setup()
    let remote = 'running'
    const polls: Array<Record<string, unknown>> = []
    const tracker = new McpJobTracker(db, {
      timeoutMs: 5000,
      poll: async (_c, tool, args) => { polls.push({ tool, ...args }); return { callId: 'poll-' + polls.length, value: { structuredContent: { jobId: 'j-42', status: remote, message: remote === 'succeeded' ? 'deployed web v2' : 'rolling' } } } },
      nativeGet: async () => ({ status: 'working' }),
    })
    const ref = { connectionId: conn, revision: 1, toolName: 'deploy_service', digest: sha256('deploy_service') }
    // Sync-looking completion is not a job.
    expect(tracker.detect('cluskit-worker-fw', ref, { name: 'web' }, { structuredContent: { jobId: 'j-0', status: 'succeeded' } }, 'call-0')).toBeUndefined()
    // Not a Worker session → never tracked.
    expect(tracker.detect('ordinary-session', ref, { name: 'web' }, { structuredContent: { jobId: 'j-1', status: 'queued' } }, 'call-1')).toBeUndefined()
    const job = tracker.detect('cluskit-worker-fw', ref, { name: 'web' }, { structuredContent: { jobId: 'j-42', status: 'queued' } }, 'call-2')!
    expect(job).toMatchObject({ handle: 'j-42', pollTool: 'get_job_status', tracker: 'contract' })
    expect(job.jobRef.startsWith('mcp_job:')).toBe(true)
    expect(job.hint).toContain('assistant_worker_report')
    const contractRow = db.readTx(d => d.prepare("SELECT source,state,hit_count FROM mcp_tool_async_contracts WHERE tool_name='deploy_service'").get())
    expect(contractRow).toEqual({ source: 'heuristic', state: 'suggested', hit_count: 1 })

    // Guard: blocking query denied; two non-blocking peeks allowed, third denied.
    expect(tracker.guard('cluskit-worker-fw', conn, { jobId: 'j-42', wait_ms: 60000 })).toContain('mcp_job_tracked')
    expect(tracker.guard('cluskit-worker-fw', conn, { jobId: 'j-42' })).toBeNull()
    expect(tracker.guard('cluskit-worker-fw', conn, { jobId: 'j-42' })).toBeNull()
    expect(tracker.guard('cluskit-worker-fw', conn, { jobId: 'j-42' })).toContain('mcp_job_tracked')
    expect(tracker.guard('cluskit-worker-fw', conn, { jobId: 'other' })).toBeNull()

    // Worker suspends on the job.
    const owner = acquireRuntimeOwner(dir, 'embedded')
    const runtime = new TaskRuntime(db, owner, () => Date.now())
    db.writeTx(d => {
      d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id='a-1'").run(Date.now())
      d.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('a-2','run-1',?,?,'cluskit-worker-fw',2,'running',?,NULL)").run(taskId, owner.epoch, Date.now())
    })
    const runRef = db.readTx(d => { const r = d.prepare("SELECT * FROM task_runs WHERE run_id='run-1'").get()!; return { runId: 'run-1', assignmentId: 'a-2', taskId, executionSessionId: 'cluskit-worker-fw', fence: 2, generation: Number(r.generation), contractRevision: 1, controlRevision: 1, ownerEpoch: owner.epoch } })
    const stored = runtime.storeResult(runRef, 'wait-j42', { kind: 'waiting', summary: '已发起部署', waits: [{ kind: 'external_operation', targetRef: job.jobRef, targetVersion: 1 }] })
    expect(runtime.applyResult(stored.resultId).state).toBe('waiting')
    expect(db.readTx(d => d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(taskId))).toEqual({ status: 'waiting_user', status_reason: 'external_operation_running' })
    expect(db.readTx(d => deriveTaskDisplayState(d, taskId))).toMatchObject({ badgeText: '后台作业执行中' })
    db.writeTx(d => d.prepare("UPDATE run_assignments SET state='ended',ended_at=? WHERE assignment_id='a-2'").run(Date.now()))

    // Still running → no successor.
    db.writeTx(d => d.prepare('UPDATE mcp_jobs SET next_poll_at=0').run())
    await tracker.pollDue()
    expect(polls.at(-1)).toEqual({ tool: 'get_job_status', jobId: 'j-42' })
    runtime.advanceWaits()
    expect(db.readTx(d => d.prepare("SELECT count(*) AS n FROM task_runs WHERE task_id=?").get(taskId))!.n).toBe(1)

    // Remote reaches terminal → wait satisfied → successor Run carries the outcome.
    remote = 'succeeded'
    db.writeTx(d => d.prepare('UPDATE mcp_jobs SET next_poll_at=0').run())
    await tracker.pollDue()
    expect(db.readTx(d => d.prepare('SELECT state,remote_state,last_poll_call_id FROM mcp_jobs').get())).toEqual({ state: 'completed', remote_state: 'succeeded', last_poll_call_id: 'poll-2' })
    runtime.advanceWaits()
    const claim = runtime.claimNext()
    expect(claim).toBeTruthy()
    const delivery = db.readTx(d => d.prepare('SELECT content FROM run_deliveries WHERE assignment_id=?').get(claim!.assignmentId))
    const payload = JSON.parse(String(delivery!.content)) as { waitEvidence: Array<{ state: string; outcomeSummary?: { summary?: Record<string, unknown> } }>; resumeHint?: string }
    expect(payload.waitEvidence[0]!.state).toBe('satisfied')
    expect(payload.waitEvidence[0]!.outcomeSummary?.summary).toMatchObject({ handle: 'j-42', state: 'completed', remoteState: 'succeeded' })
    expect(payload.resumeHint).toContain('MCP 后台作业')
    tracker.stop(); owner.close(); db.close()
  })

  it('resumes (not fails) the Worker when the remote job fails, and times out to unknown', () => {
    const { db, taskId, conn } = setup()
    const c = inferAsyncContract(genericTools, 'deploy_service')!
    const now = Date.now()
    const job = db.writeTx(d => createMcpJobIn(d, { taskId, runId: 'run-1', sessionId: 's', connectionId: conn, connectionRevision: 1, originCallId: 'c', originTool: 'deploy_service', handle: 'j-7', tracker: 'contract', contract: c, remoteState: 'queued', summary: '' }, now))
    expect(db.readTx(d => runningMcpJobsIn(d, taskId))).toHaveLength(1)
    db.writeTx(d => recordMcpJobPollIn(d, job.jobId, { state: 'failed', remoteState: 'FAILED', summary: 'Redfish HTTP 500', callId: 'p1' }, now + 1))
    expect(db.readTx(d => mcpJobWaitOutcomeIn(d, 'mcp_job:' + job.jobId, 1))).toMatchObject({ settled: true, outcome: 'failed' })
    const t2 = db.writeTx(d => createMcpJobIn(d, { taskId, runId: 'run-1', sessionId: 's', connectionId: conn, connectionRevision: 1, originCallId: 'c2', originTool: 'deploy_service', handle: 'j-8', tracker: 'contract', contract: c, remoteState: 'queued', summary: '' }, now))
    for (let i = 0; i < 5; i++) db.writeTx(d => recordMcpJobPollIn(d, t2.jobId, { state: null, error: 'transport_closed' }, now + 10 + i))
    expect(db.readTx(d => d.prepare('SELECT state,last_poll_error FROM mcp_jobs WHERE job_id=?').get(t2.jobId))).toEqual({ state: 'unknown', last_poll_error: 'transport_closed' })
    db.close()
  })

  it('L2: verifies a Worker declaration against the real receipt and same-connection read tool', async () => {
    const { db, conn } = setup()
    const tracker = new McpJobTracker(db, {
      timeoutMs: 5000,
      poll: async () => ({ callId: 'probe', value: { structuredContent: { result: { phase: 'Running' } } } }),
      nativeGet: async () => ({}),
    })
    const now = Date.now()
    db.writeTx(d => d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at,outcome_unknown,definition_digest)
      VALUES('call-x',?,1,'deploy_service','cluskit-worker-fw','{}',?, 'ok',10,?,0,?)`).run(conn, JSON.stringify({ structuredContent: { data: { ref: 'op-77' } } }), now, sha256('deploy_service')))
    const read = () => ({ value: { structuredContent: { data: { ref: 'op-77' } } }, text: '{"data":{"ref":"op-77"}}' })
    await expect(tracker.declare('cluskit-worker-fw', { callId: 'call-x', handle: 'nope', pollTool: 'get_job_status', pollArgs: { jobId: '{handle}' } }, read)).rejects.toThrow('mcp_job_handle_not_in_receipt')
    await expect(tracker.declare('cluskit-worker-fw', { callId: 'call-x', handle: 'op-77', pollTool: 'list_services', pollArgs: { x: '{handle}' } }, read)).rejects.toThrow('mcp_job_state_unrecognized')
    await expect(tracker.declare('cluskit-worker-fw', { callId: 'call-x', handle: 'op-77', pollTool: 'deploy_service', pollArgs: { jobId: '{handle}' } }, read)).rejects.toThrow('mcp_job_poll_tool_is_origin')
    const out = await tracker.declare('cluskit-worker-fw', { callId: 'call-x', handle: 'op-77', pollTool: 'get_job_status', pollArgs: { jobId: 'op-77' }, statePaths: ['$.result.phase'] }, read)
    expect(out).toMatchObject({ state: 'running', remoteState: 'Running', created: true })
    expect(out.hint).toContain(out.jobRef)
    const contract = db.readTx(d => d.prepare("SELECT source,state,contract_json FROM mcp_tool_async_contracts WHERE tool_name='deploy_service'").get())!
    expect(contract).toMatchObject({ source: 'declared', state: 'suggested' })
    expect(JSON.parse(String(contract.contract_json))).toMatchObject({ handle: { paths: ['$.data.ref'] }, poll: { tool: 'get_job_status', args: { jobId: '{handle}' } } })
    tracker.stop(); db.close()
  })
})
