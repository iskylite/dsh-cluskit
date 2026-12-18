import {TaskControl} from './control.ts'
import { randomUUID } from 'node:crypto'
import type { OpsDatabase } from './db.ts'

export type TaskFlowPattern = 'serial' | 'parallel' | 'conditional' | 'hybrid' | 'approval_gated'
export type TaskFlowStatus = 'running' | 'waiting_user' | 'paused' | 'blocked_upstream' | 'completed' | 'failed' | 'cancelled'
export type TaskFlowNodeKind = 'task' | 'approval_gate' | 'condition_branch' | 'summary'
export type TaskFlowDomain = 'discovery' | 'configuration' | 'benchmark' | 'incident' | 'delivery' | 'general'
export type TaskFlowJoinPolicy = 'all_completed' | 'all_settled'
export type TaskFlowNodeStatus =
  | 'pending_deps'
  | 'queued'
  | 'running'
  | 'waiting_user'
  | 'completed'
  | 'partial_completed'
  | 'failed'
  | 'skipped'
  | 'cancelled'
export type TaskFlowEdgeKind = 'finish_to_start' | 'on_anomaly' | 'on_healthy' | 'on_approved'

export interface ConditionExpr {
  kind: 'anomaly' | 'healthy' | 'has_failures' | 'all_succeeded' | 'field_equals'
  fromNodeKey: string
  field?: string
  equals?: unknown
}

export interface TargetOutcome {
  ok?: string[]
  failed?: string[]
  skipped?: string[]
  details?: Record<string, unknown>
}

export interface TaskFlowNodeInput {
  nodeKey: string
  nodeKind?: TaskFlowNodeKind
  domain: TaskFlowDomain
  title: string
  objective: string
  joinPolicy?: TaskFlowJoinPolicy
  conditionExpr?: ConditionExpr | null
  sortOrder?: number
}

export interface TaskFlowEdgeInput {
  fromNodeKey: string
  toNodeKey: string
  edgeKind?: TaskFlowEdgeKind
}

export interface CreateTaskFlowInput {
  flowId?: string
  sessionId: string
  title: string
  pattern: TaskFlowPattern
  createdFromInputId: string
  summary?: Record<string, unknown> | null
  nodes: TaskFlowNodeInput[]
  edges?: TaskFlowEdgeInput[]
}

export interface TaskFlowNodeRecord {
  flowId: string
  nodeKey: string
  taskId: string | null
  attempt: number
  nodeKind: TaskFlowNodeKind
  domain: TaskFlowDomain
  title: string
  objective: string
  joinPolicy: TaskFlowJoinPolicy
  conditionExpr: ConditionExpr | null
  skipReason: string | null
  approvalDigest: string | null
  status: TaskFlowNodeStatus
  targetOutcome: TargetOutcome | null
  outputRef: Record<string, unknown> | null
  sortOrder: number
}

export interface TaskFlowEdgeRecord {
  flowId: string
  fromNodeKey: string
  toNodeKey: string
  edgeKind: TaskFlowEdgeKind
}

export interface TaskFlowView {
  flowId: string
  sessionId: string
  title: string
  pattern: TaskFlowPattern
  status: TaskFlowStatus
  flowRevision: number
  createdFromInputId: string
  summary: Record<string, unknown> | null
  createdAt: number
  updatedAt: number
  nodes: TaskFlowNodeRecord[]
  edges: TaskFlowEdgeRecord[]
}

type Tx = Parameters<Parameters<OpsDatabase['writeTx']>[0]>[0]

const ACTIVE_FLOW_STATUSES: ReadonlySet<TaskFlowStatus> = new Set([
  'running',
  'waiting_user',
  'paused',
  'blocked_upstream',
])

const SETTLED_NODE_STATUSES: ReadonlySet<TaskFlowNodeStatus> = new Set([
  'completed',
  'partial_completed',
  'failed',
  'skipped',
  'cancelled',
])

const TERMINAL_TASK_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'closed',
  'archived',
  'done',
])

function parseJson<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function mapNode(row: Record<string, unknown>): TaskFlowNodeRecord {
  return {
    flowId: String(row.flow_id),
    nodeKey: String(row.node_key),
    taskId: typeof row.task_id === 'string' ? row.task_id : null,
    attempt: Number(row.attempt ?? 1),
    nodeKind: String(row.node_kind) as TaskFlowNodeKind,
    domain: String(row.domain) as TaskFlowDomain,
    title: String(row.title),
    objective: String(row.objective),
    joinPolicy: String(row.join_policy ?? 'all_settled') as TaskFlowJoinPolicy,
    conditionExpr: parseJson<ConditionExpr>(row.condition_expr_json),
    skipReason: typeof row.skip_reason === 'string' ? row.skip_reason : null,
    approvalDigest: typeof row.approval_digest === 'string' ? row.approval_digest : null,
    status: String(row.status) as TaskFlowNodeStatus,
    targetOutcome: parseJson<TargetOutcome>(row.target_outcome_json),
    outputRef: parseJson<Record<string, unknown>>(row.output_ref_json),
    sortOrder: Number(row.sort_order ?? 0),
  }
}

function mapEdge(row: Record<string, unknown>): TaskFlowEdgeRecord {
  return {
    flowId: String(row.flow_id),
    fromNodeKey: String(row.from_node_key),
    toNodeKey: String(row.to_node_key),
    edgeKind: String(row.edge_kind ?? 'finish_to_start') as TaskFlowEdgeKind,
  }
}

function isAnomalyNode(node: TaskFlowNodeRecord): boolean {
  if (node.status === 'failed' || node.status === 'partial_completed') return true
  if (node.targetOutcome?.failed && node.targetOutcome.failed.length > 0) return true
  const out = node.outputRef
  if (!out) return false
  if (out.anomaly === true || out.hasAnomaly === true) return true
  if (typeof out.branch === 'string' && out.branch === 'anomaly') return true
  return false
}

function evaluateCondition(expr: ConditionExpr, sourceNode: TaskFlowNodeRecord | undefined): boolean {
  if (!sourceNode) return false
  if (expr.kind === 'anomaly') return isAnomalyNode(sourceNode)
  if (expr.kind === 'healthy') return sourceNode.status === 'completed' && !isAnomalyNode(sourceNode)
  if (expr.kind === 'has_failures') {
    return (
      sourceNode.status === 'failed' ||
      sourceNode.status === 'partial_completed' ||
      (sourceNode.targetOutcome?.failed?.length ?? 0) > 0
    )
  }
  if (expr.kind === 'all_succeeded') {
    return sourceNode.status === 'completed' && (sourceNode.targetOutcome?.failed?.length ?? 0) === 0
  }
  if (expr.kind === 'field_equals' && expr.field) {
    return sourceNode.outputRef?.[expr.field] === expr.equals
  }
  return false
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined
}

/**
 * Reads the latest real Worker result for a task and turns it into the durable
 * TaskFlow output reference consumed by downstream nodes (summary, target
 * lists, anomaly/branch, failure reason and subagent metadata).
 */
function extractTaskOutputIn(
  tx: import('./db.ts').Sql,
  taskId: string,
): { targetOutcome: TargetOutcome | null; outputRef: Record<string, unknown> | null } {
  let row: Record<string, unknown> | undefined
  try {
    row = tx
      .prepare(
        `SELECT z.result_id, z.kind, z.body_json
         FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id
         WHERE a.task_id=? AND z.kind<>'progress'
         ORDER BY (z.applied_at IS NOT NULL) DESC, z.rowid DESC LIMIT 1`,
      )
      .get(taskId) as Record<string, unknown> | undefined
  } catch {
    return { targetOutcome: null, outputRef: null }
  }
  if (!row) return { targetOutcome: null, outputRef: null }
  const body = parseJson<Record<string, unknown>>(row.body_json)
  if (!body) return { targetOutcome: null, outputRef: null }
  const rawTarget =
    body.targetOutcome && typeof body.targetOutcome === 'object'
      ? (body.targetOutcome as Record<string, unknown>)
      : body.target_outcome && typeof body.target_outcome === 'object'
        ? (body.target_outcome as Record<string, unknown>)
        : undefined
  const ok = stringList(rawTarget?.ok)
  const failed = stringList(rawTarget?.failed)
  const skipped = stringList(rawTarget?.skipped)
  let targetOutcome: TargetOutcome | null = null
  if (ok || failed || skipped) {
    targetOutcome = {
      ...(ok ? { ok } : {}),
      ...(failed ? { failed } : {}),
      ...(skipped ? { skipped } : {}),
      ...(rawTarget?.details && typeof rawTarget.details === 'object'
        ? { details: rawTarget.details as Record<string, unknown> }
        : {}),
    }
  }
  const explicit =
    body.outputRef && typeof body.outputRef === 'object' && !Array.isArray(body.outputRef)
      ? (body.outputRef as Record<string, unknown>)
      : body.output_ref && typeof body.output_ref === 'object' && !Array.isArray(body.output_ref)
        ? (body.output_ref as Record<string, unknown>)
        : {}
  const outputRef: Record<string, unknown> = { ...explicit }
  const reserved = new Set([
    'kind', 'publicStage', 'summary', 'evidenceRefs', 'partialFailure',
    'targetOutcome', 'target_outcome', 'question', 'waits', 'outputRef', 'output_ref',
  ])
  for (const [key, value] of Object.entries(body)) {
    if (reserved.has(key) || outputRef[key] !== undefined) continue
    if (typeof value === 'string') outputRef[key] = value.slice(0, 1000)
    else if (typeof value === 'boolean' || typeof value === 'number') outputRef[key] = value
    else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
      outputRef[key] = value.slice(0, 64)
    }
  }
  if (typeof body.summary === 'string' && body.summary.trim()) outputRef.summary = body.summary.slice(0, 4000)
  if (ok) {
    outputRef.targets = ok
    outputRef.ok = ok
  }
  if (failed) {
    outputRef.failedTargets = failed
    outputRef.failed = failed
  }
  if (skipped) outputRef.skippedTargets = skipped
  if (Array.isArray(body.evidenceRefs)) outputRef.evidenceRefs = body.evidenceRefs.slice(0, 32)
  const anomaly =
    outputRef.anomaly === true ||
    outputRef.hasAnomaly === true ||
    body.partialFailure === true ||
    row.kind === 'failed' ||
    row.kind === 'blocked' ||
    (failed?.length ?? 0) > 0
  outputRef.anomaly = anomaly
  if (typeof outputRef.branch !== 'string') outputRef.branch = anomaly ? 'anomaly' : 'healthy'
  if (body.partialFailure === true) outputRef.partialFailure = true
  if (typeof body.failureReason === 'string' && body.failureReason.trim()) {
    outputRef.failureReason = body.failureReason.slice(0, 1000)
  } else if (typeof body.error === 'string' && body.error.trim()) {
    outputRef.failureReason = body.error.slice(0, 1000)
  }
  if (Array.isArray(body.subagents)) {
    outputRef.subagents = body.subagents.slice(0, 8).map((item) => {
      if (typeof item === 'string') return item.slice(0, 160)
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        return {
          ...(typeof obj.label === 'string' ? { label: obj.label.slice(0, 80) } : {}),
          ...(typeof obj.subagentId === 'string' ? { subagentId: obj.subagentId.slice(0, 120) } : {}),
          ...(typeof obj.status === 'string' ? { status: obj.status.slice(0, 40) } : {}),
        }
      }
      return null
    }).filter(Boolean)
  }
  if (typeof row.result_id === 'string') outputRef.sourceResultId = row.result_id
  return { targetOutcome, outputRef }
}

export class TaskFlowStore {
  static inTransaction(tx:import('./db.ts').Sql){
    return new TaskFlowStore({readTx:fn=>fn(tx),writeTx:fn=>fn(tx)})
  }
  syncTasks(tx:import('./db.ts').Sql){
    if(!tx.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='task_flow_nodes'").get())return
    const flows=TaskFlowStore.inTransaction(tx)
    for(const row of tx.prepare(`SELECT n.flow_id,n.node_key,n.status AS node_status,n.skip_reason,n.task_id,t.status,t.status_reason FROM task_flow_nodes n JOIN tasks t ON n.task_id=t.id JOIN task_flows f ON f.flow_id=n.flow_id
      WHERE (f.status IN ('running','waiting_user','blocked_upstream','paused') AND n.status IN ('queued','running','waiting_user','failed'))
         OR (n.status='skipped' AND t.status='active')`).all()){
     const ts=String(row.status),reason=String(row.status_reason??''),ns=String(row.node_status)
     if(ns==='skipped'&&ts==='active'&&row.task_id){
      tx.prepare("UPDATE tasks SET status='interrupted',status_reason='waiting_dependencies',updated_at=? WHERE id=? AND status='active'").run(this.now(),row.task_id)
      tx.prepare("UPDATE task_runs SET state='cancelled',updated_at=? WHERE task_id=? AND state='queued'").run(this.now(),row.task_id)
      continue
     }
     if(ts==='completed'&&ns!=='completed'){
      const extracted=extractTaskOutputIn(tx,String(row.task_id))
      flows.recordNodeOutcome(String(row.flow_id),String(row.node_key),{status:'completed',...(extracted.targetOutcome?{targetOutcome:extracted.targetOutcome}:{}),...(extracted.outputRef?{outputRef:extracted.outputRef}:{})})
     }else if(ts==='cancelled'&&ns!=='cancelled'){
      flows.recordNodeOutcome(String(row.flow_id),String(row.node_key),{status:'cancelled'})
     }else if(ts==='interrupted'){
      // Restart recovery marks unfinished tasks reconciliation_required before the
      // TaskFlow recovery pass requeues the flow. Never turn that transient state
      // into a terminal node/flow failure here.
      if(reason==='reconciliation_required')continue
      const mapped=reason==='input_required'?'waiting_user':'failed'
      if(ns!==mapped)flows.recordNodeOutcome(String(row.flow_id),String(row.node_key),{status:mapped})
     }else if(ts==='waiting_user'&&ns!=='waiting_user'){
      tx.prepare('UPDATE task_flow_nodes SET status=? WHERE flow_id=? AND node_key=?').run('waiting_user',row.flow_id!,row.node_key!)
      flows.recomputeFlowStatusIn(tx,String(row.flow_id))
     }else if(ts==='active'&&reason==='running'&&ns==='queued'){
      tx.prepare('UPDATE task_flow_nodes SET status=? WHERE flow_id=? AND node_key=?').run('running',row.flow_id!,row.node_key!)
      flows.recomputeFlowStatusIn(tx,String(row.flow_id))
     }
    }
  }
  private readonly db: Pick<OpsDatabase,'readTx'|'writeTx'>
  private readonly now: () => number
  constructor(
    db: Pick<OpsDatabase,'readTx'|'writeTx'>,
    now: () => number = () => Date.now(),
  ) {
    this.db = db
    this.now = now
  }

  createFlow(input: CreateTaskFlowInput): TaskFlowView {
    if (!input.nodes.length) throw new Error('task_flow_empty_nodes')
    const flowId = input.flowId ?? `flow_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const edges = input.edges ?? []
    const nodeKeys = new Set(input.nodes.map((n) => n.nodeKey))
    if (nodeKeys.size !== input.nodes.length) throw new Error('task_flow_duplicate_node_key')
    for (const e of edges) {
      if (!nodeKeys.has(e.fromNodeKey) || !nodeKeys.has(e.toNodeKey)) {
        throw new Error('task_flow_edge_unknown_node')
      }
      if (e.fromNodeKey === e.toNodeKey) throw new Error('task_flow_self_edge')
    }
    const incoming = new Set(edges.map((e) => e.toNodeKey))
    const ts = this.now()
    return this.db.writeTx((tx) => {
      tx.prepare(
        `INSERT INTO task_flows(flow_id,session_id,title,pattern,status,flow_revision,created_from_input_id,summary_json,created_at,updated_at)
         VALUES(?,?,?,?,?,1,?,?,?,?)`,
      ).run(
        flowId,
        input.sessionId,
        input.title,
        input.pattern,
        'running',
        input.createdFromInputId,
        input.summary ? JSON.stringify(input.summary) : null,
        ts,
        ts,
      )
      for (let i = 0; i < input.nodes.length; i++) {
        const n = input.nodes[i]!
        const kind: TaskFlowNodeKind = n.nodeKind ?? 'task'
        const hasDeps = incoming.has(n.nodeKey)
        const initialStatus: TaskFlowNodeStatus = hasDeps
          ? 'pending_deps'
          : kind === 'approval_gate'
            ? 'waiting_user'
            : 'queued'
        tx.prepare(
          `INSERT INTO task_flow_nodes(
            flow_id,node_key,task_id,attempt,node_kind,domain,title,objective,join_policy,
            condition_expr_json,skip_reason,approval_digest,status,target_outcome_json,output_ref_json,sort_order
          ) VALUES(?,?,NULL,1,?,?,?,?,?,?,NULL,NULL,?,NULL,NULL,?)`,
        ).run(
          flowId,
          n.nodeKey,
          kind,
          n.domain,
          n.title,
          n.objective,
          n.joinPolicy ?? 'all_settled',
          n.conditionExpr ? JSON.stringify(n.conditionExpr) : null,
          initialStatus,
          n.sortOrder ?? i + 1,
        )
      }
      for (const e of edges) {
        tx.prepare(
          `INSERT INTO task_flow_edges(flow_id,from_node_key,to_node_key,edge_kind) VALUES(?,?,?,?)`,
        ).run(flowId, e.fromNodeKey, e.toNodeKey, e.edgeKind ?? 'finish_to_start')
      }
      this.recomputeFlowStatusIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  getFlow(flowId: string): TaskFlowView | null {
    return this.db.readTx((tx) => this.getFlowIn(tx, flowId))
  }

  listFlows(sessionId: string, opts: { activeOnly?: boolean; limit?: number } = {}): TaskFlowView[] {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 50))
    return this.db.readTx((tx) => {
      const rows = tx
        .prepare(
          opts.activeOnly
            ? `SELECT flow_id FROM task_flows WHERE session_id=? AND status IN ('running','waiting_user','paused','blocked_upstream') ORDER BY updated_at DESC LIMIT ?`
            : `SELECT flow_id FROM task_flows WHERE session_id=? ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(sessionId, limit) as Array<{ flow_id: string }>
      return rows.map((r) => this.getFlowIn(tx, String(r.flow_id))!).filter(Boolean)
    })
  }

  flowForTask(taskId: string): { flow: TaskFlowView; node: TaskFlowNodeRecord } | null {
    return this.db.readTx((tx) => {
      if(!tx.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='task_flow_nodes'").get())return null
      const hit = tx
        .prepare(`SELECT flow_id, node_key FROM task_flow_nodes WHERE task_id=? LIMIT 1`)
        .get(taskId) as { flow_id?: string; node_key?: string } | undefined
      if (!hit?.flow_id || !hit.node_key) return null
      const flow = this.getFlowIn(tx, String(hit.flow_id))
      if (!flow) return null
      const node = flow.nodes.find((n) => n.nodeKey === hit.node_key)
      return node ? { flow, node } : null
    })
  }

  /**
   * User-level active work count for the topbar dynamic island `任务 N`:
   * - Each active TaskFlow counts as 1 (regardless of how many Worker nodes it spawns).
   * - Each active standalone Task not belonging to any TaskFlow counts as 1.
   */
  countActiveUserWorks(sessionId: string): { total: number; activeFlows: number; standaloneTasks: number } {
    return this.db.readTx((tx) => {
      const flowRow = tx
        .prepare(
          `SELECT COUNT(*) AS c FROM task_flows WHERE session_id=? AND status IN ('running','waiting_user','paused','blocked_upstream')`,
        )
        .get(sessionId) as { c?: number } | undefined
      const activeFlows = Number(flowRow?.c ?? 0)
      let standaloneTasks = 0
      try {
        const taskRows = tx
          .prepare(
            `SELECT t.id, t.status FROM tasks t
             WHERE t.session_id=?
               AND NOT EXISTS (SELECT 1 FROM task_flow_nodes n WHERE n.task_id=t.id)`,
          )
          .all(sessionId) as Array<{ id: string; status?: string }>
        for (const row of taskRows) {
          const st = String(row.status ?? '').toLowerCase()
          if (st && !TERMINAL_TASK_STATUSES.has(st)) standaloneTasks++
        }
      } catch {
        // Standalone tasks table may not be populated in isolated unit fixtures.
      }
      return { total: activeFlows + standaloneTasks, activeFlows, standaloneTasks }
    })
  }

  bindNodeTask(flowId: string, nodeKey: string, taskId: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      const res = tx
        .prepare(`UPDATE task_flow_nodes SET task_id=? WHERE flow_id=? AND node_key=?`)
        .run(taskId, flowId, nodeKey)
      if (!res.changes) throw new Error('task_flow_node_not_found')
      tx.prepare(`UPDATE task_flows SET updated_at=? WHERE flow_id=?`).run(this.now(), flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  markNodeRunning(flowId: string, nodeKey: string, taskId?: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      if (flow.status === 'cancelled' || flow.status === 'paused') throw new Error('task_flow_not_runnable')
      const res = taskId
        ? tx
            .prepare(`UPDATE task_flow_nodes SET status='running', task_id=? WHERE flow_id=? AND node_key=?`)
            .run(taskId, flowId, nodeKey)
        : tx
            .prepare(`UPDATE task_flow_nodes SET status='running' WHERE flow_id=? AND node_key=?`)
            .run(flowId, nodeKey)
      if (!res.changes) throw new Error('task_flow_node_not_found')
      this.recomputeFlowStatusIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  recordNodeOutcome(
    flowId: string,
    nodeKey: string,
    outcome: {
      status: TaskFlowNodeStatus
      targetOutcome?: TargetOutcome | null
      outputRef?: Record<string, unknown> | null
      skipReason?: string | null
    },
  ): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      const node = flow.nodes.find((n) => n.nodeKey === nodeKey)
      if (!node) throw new Error('task_flow_node_not_found')
      let nextOutput: Record<string, unknown> | null
      if (outcome.outputRef === null) nextOutput = null
      else if (outcome.outputRef !== undefined) nextOutput = { ...(node.outputRef ?? {}), ...outcome.outputRef }
      else nextOutput = node.outputRef
      if (outcome.status === 'completed' && node.nodeKind === 'condition_branch' && node.conditionExpr) {
        const source = flow.nodes.find((n) => n.nodeKey === node.conditionExpr!.fromNodeKey)
        const matched = evaluateCondition(node.conditionExpr, source)
        nextOutput = {
          ...(nextOutput ?? {}),
          matched,
          anomaly: node.conditionExpr.kind === 'anomaly' ? matched : !matched,
          branch: matched ? node.conditionExpr.kind : 'else',
        }
      }
      tx.prepare(
        `UPDATE task_flow_nodes
         SET status=?, target_outcome_json=?, output_ref_json=?, skip_reason=?
         WHERE flow_id=? AND node_key=?`,
      ).run(
        outcome.status,
        outcome.targetOutcome !== undefined
          ? outcome.targetOutcome
            ? JSON.stringify(outcome.targetOutcome)
            : null
          : node.targetOutcome
            ? JSON.stringify(node.targetOutcome)
            : null,
        nextOutput ? JSON.stringify(nextOutput) : null,
        outcome.skipReason !== undefined ? outcome.skipReason : node.skipReason,
        flowId,
        nodeKey,
      )
      this.advanceFlowIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  advanceFlow(flowId: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      this.advanceFlowIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  /**
   * Revises flow scope/objectives, bumps `flow_revision`, and invalidates any pending
   * `approval_gate` digest so stale approvals can never be replayed on revised scope.
   */
  reviseFlowScope(
    flowId: string,
    patch: {
      title?: string
      objectiveUpdates?: Record<string, string>
      cancelNodeKeys?: string[]
      summary?: Record<string, unknown> | null
    },
  ): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      const nextRev = flow.flowRevision + 1
      tx.prepare(
        `UPDATE task_flows SET title=?, flow_revision=?, summary_json=?, updated_at=? WHERE flow_id=?`,
      ).run(
        patch.title ?? flow.title,
        nextRev,
        patch.summary !== undefined
          ? patch.summary
            ? JSON.stringify(patch.summary)
            : null
          : flow.summary
            ? JSON.stringify(flow.summary)
            : null,
        this.now(),
        flowId,
      )
      if (patch.objectiveUpdates) {
        for (const [k, obj] of Object.entries(patch.objectiveUpdates)) {
          tx.prepare(`UPDATE task_flow_nodes SET objective=? WHERE flow_id=? AND node_key=?`).run(obj, flowId, k)
        }
      }
      if (patch.cancelNodeKeys?.length) {
        for (const k of patch.cancelNodeKeys) {
          tx.prepare(
            `UPDATE task_flow_nodes SET status='cancelled' WHERE flow_id=? AND node_key=? AND status NOT IN ('completed','skipped')`,
          ).run(flowId, k)
        }
      }
      // Invalidate approval_digest on any approval gates that have not yet executed downstream.
      tx.prepare(
        `UPDATE task_flow_nodes SET approval_digest=NULL, status=CASE WHEN status='completed' THEN 'waiting_user' ELSE status END
         WHERE flow_id=? AND node_kind='approval_gate' AND status IN ('pending_deps','queued','waiting_user','completed')`,
      ).run(flowId)
      this.advanceFlowIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  approveNode(
    flowId: string,
    nodeKey: string,
    opts: { expectedRevision: number; approvalDigest: string },
  ): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      if (flow.flowRevision !== opts.expectedRevision) throw new Error('task_flow_revision_conflict')
      const node = flow.nodes.find((n) => n.nodeKey === nodeKey)
      if (!node) throw new Error('task_flow_node_not_found')
      if (node.nodeKind !== 'approval_gate') throw new Error('task_flow_node_not_approval_gate')
      if (node.status !== 'waiting_user' && node.status !== 'queued') {
        throw new Error('task_flow_approval_not_ready')
      }
      tx.prepare(
        `UPDATE task_flow_nodes SET approval_digest=?, status='completed' WHERE flow_id=? AND node_key=?`,
      ).run(opts.approvalDigest, flowId, nodeKey)
      this.advanceFlowIn(tx, flowId)
      // Downstream tasks are created together with the flow but stay outside the
      // runnable set until the gate is approved. Re-activate any bound task that
      // was parked as waiting for dependencies so the next claim picks it up.
      const advanced = this.getFlowIn(tx, flowId)!
      for (const downstream of advanced.nodes) {
        if (downstream.status !== 'queued' || !downstream.taskId) continue
        const boundTask = tx
          .prepare('SELECT status, status_reason, control_intent FROM tasks WHERE id=?')
          .get(downstream.taskId) as Record<string, unknown> | undefined
        if (
          boundTask &&
          String(boundTask.status) === 'interrupted' &&
          String(boundTask.status_reason) === 'waiting_dependencies' &&
          String(boundTask.control_intent) === 'run'
        ) {
          tx.prepare("UPDATE tasks SET status='active', status_reason='queued', updated_at=? WHERE id=?").run(
            this.now(),
            downstream.taskId,
          )
        }
      }
      return this.getFlowIn(tx, flowId)!
    })
  }

  retryNode(flowId: string, nodeKey: string, opts: { failedOnly?: boolean } = {}): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      const node = flow.nodes.find((n) => n.nodeKey === nodeKey)
      if (!node) throw new Error('task_flow_node_not_found')
      if(node.taskId){
        const task=tx.prepare('SELECT status,control_revision FROM tasks WHERE id=?').get(node.taskId)
        if(task){
          if(node.status!=='failed'&&node.status!=='partial_completed')throw Error('task_flow_not_failed')
          let revision=Number(task.control_revision)
          if(task.status==='waiting_user'){
            TaskControl.controlIn(tx,node.taskId,'pause',revision,'重试部分失败目标')
            revision++
          }
          TaskControl.controlIn(tx,node.taskId,'run',revision,'重试流程节点')
        }
      }
      const prevOutput = node.outputRef ?? {}
      const retryMeta = {
        ...prevOutput,
        previousAttempt: node.attempt,
        retryFailedOnly: Boolean(opts.failedOnly),
        retryTargets: opts.failedOnly ? (node.targetOutcome?.failed ?? []) : undefined,
      }
      tx.prepare(
        `UPDATE task_flow_nodes
         SET attempt=attempt+1, status='queued', output_ref_json=?
         WHERE flow_id=? AND node_key=?`,
      ).run(JSON.stringify(retryMeta), flowId, nodeKey)
      tx.prepare(
        `UPDATE task_flow_nodes
         SET status='pending_deps', skip_reason=NULL
         WHERE flow_id=? AND status='skipped' AND skip_reason IN ('upstream_failed','upstream_skipped')`,
      ).run(flowId)
      if (flow.status === 'failed' || flow.status === 'blocked_upstream' || flow.status === 'paused') {
        tx.prepare(`UPDATE task_flows SET status='running', updated_at=? WHERE flow_id=?`).run(this.now(), flowId)
      }
      this.recomputeFlowStatusIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  /**
   * For partial failure (e.g. 7/8 nodes succeeded, 1 failed): exclude failed targets and continue
   * downstream nodes (such as summary or subsequent phases) cleanly.
   */
  excludeFailedAndContinue(
    flowId: string,
    nodeKey: string,
    opts: { excludedTargets?: string[] } = {},
  ): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      const node = flow.nodes.find((n) => n.nodeKey === nodeKey)
      if (!node) throw new Error('task_flow_node_not_found')
      const failedList = node.targetOutcome?.failed ?? []
      const toExclude = new Set(opts.excludedTargets?.length ? opts.excludedTargets : failedList)
      const nextOutcome: TargetOutcome = {
        ok: [...(node.targetOutcome?.ok ?? [])],
        failed: failedList.filter((t) => !toExclude.has(t)),
        skipped: [...new Set([...(node.targetOutcome?.skipped ?? []), ...toExclude])],
        ...(node.targetOutcome?.details ? { details: node.targetOutcome.details } : {}),
      }
      const nextOutput: Record<string, unknown> = {
        ...(node.outputRef ?? {}),
        excludedTargets: [...toExclude],
        partialContinue: true,
      }
      tx.prepare(
        `UPDATE task_flow_nodes
         SET status='completed', target_outcome_json=?, output_ref_json=?
         WHERE flow_id=? AND node_key=?`,
      ).run(JSON.stringify(nextOutcome), JSON.stringify(nextOutput), flowId, nodeKey)
      this.advanceFlowIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  pauseFlow(flowId: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      if (!ACTIVE_FLOW_STATUSES.has(flow.status)) return flow
      tx.prepare(`UPDATE task_flows SET status='paused', updated_at=? WHERE flow_id=?`).run(this.now(), flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  resumeFlow(flowId: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      if (flow.status !== 'paused') return flow
      tx.prepare(`UPDATE task_flows SET status='running', updated_at=? WHERE flow_id=?`).run(this.now(), flowId)
      this.advanceFlowIn(tx, flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  cancelFlow(flowId: string): TaskFlowView {
    return this.db.writeTx((tx) => {
      const flow = this.getFlowIn(tx, flowId)
      if (!flow) throw new Error('task_flow_not_found')
      for(const node of flow.nodes){
       if(!node.taskId)continue
       const row=tx.prepare("SELECT control_revision FROM tasks WHERE id=? AND status NOT IN ('completed','cancelled')").get(node.taskId)
       if(row)TaskControl.controlIn(tx,node.taskId,'stop',Number(row.control_revision),'取消任务流')
      }
      tx.prepare(
        `UPDATE task_flow_nodes SET status='cancelled'
         WHERE flow_id=? AND status IN ('pending_deps','queued','running','waiting_user')`,
      ).run(flowId)
      tx.prepare(`UPDATE task_flows SET status='cancelled', updated_at=? WHERE flow_id=?`).run(this.now(), flowId)
      return this.getFlowIn(tx, flowId)!
    })
  }

  /** Recover interrupted running nodes after process restart. */
  recoverFlows(): number {
    return this.db.writeTx((tx) => {
      const res = tx
        .prepare(`UPDATE task_flow_nodes SET status='queued' WHERE status='running'`)
        .run()
      // Runtime recovery marks the old assignment's task reconciliation_required.
      // For active TaskFlows, requeue the interrupted Run and reactivate the node's
      // task so the flow can continue from its durable node outputs instead of
      // being falsely failed by syncTasks.
      const recoverable = tx
        .prepare(
          `SELECT n.flow_id, n.node_key, n.task_id FROM task_flow_nodes n
           JOIN task_flows f ON f.flow_id=n.flow_id
           JOIN tasks t ON t.id=n.task_id
           WHERE f.status IN ('running','waiting_user','blocked_upstream')
             AND n.status IN ('queued','running')
             AND t.status='interrupted' AND t.status_reason='reconciliation_required'
             AND t.control_intent='run'`,
        )
        .all() as Array<{ flow_id: string; node_key: string; task_id: string }>
      for (const row of recoverable) {
        const now = this.now()
        tx.prepare("UPDATE tasks SET status='active', status_reason='queued', updated_at=? WHERE id=?").run(
          now,
          row.task_id,
        )
        tx.prepare("UPDATE task_runs SET state='queued', updated_at=? WHERE task_id=? AND state='interrupted'").run(
          now,
          row.task_id,
        )
      }
      // Repair historical executable tasks bound to condition_branch nodes that were
      // prematurely marked completed before ever being dispatched to a Worker.
      const swallowed = tx
        .prepare(
          `SELECT n.flow_id, n.node_key, n.task_id, n.output_ref_json FROM task_flow_nodes n
           JOIN tasks t ON t.id=n.task_id
           WHERE n.node_kind='condition_branch' AND n.status='completed'
             AND t.status='active' AND t.status_reason='queued'
             AND NOT EXISTS (SELECT 1 FROM run_assignments a WHERE a.task_id=t.id)`,
        )
        .all() as Array<{ flow_id: string; node_key: string; task_id: string; output_ref_json: string | null }>
      for (const row of swallowed) {
        const out = parseJson<{ matched?: boolean }>(row.output_ref_json)
        if (out?.matched === false) {
          tx.prepare("UPDATE task_flow_nodes SET status='skipped', skip_reason='condition_not_met' WHERE flow_id=? AND node_key=?").run(
            row.flow_id,
            row.node_key,
          )
          tx.prepare("UPDATE tasks SET status='interrupted', status_reason='waiting_dependencies', updated_at=? WHERE id=? AND status='active'").run(
            this.now(),
            row.task_id,
          )
          tx.prepare("UPDATE task_runs SET state='cancelled', updated_at=? WHERE task_id=? AND state='queued'").run(
            this.now(),
            row.task_id,
          )
        } else {
          tx.prepare("UPDATE task_flow_nodes SET node_kind='task', status='queued' WHERE flow_id=? AND node_key=?").run(
            row.flow_id,
            row.node_key,
          )
          tx.prepare("UPDATE task_flows SET status='running', updated_at=? WHERE flow_id=? AND status='completed'").run(
            this.now(),
            row.flow_id,
          )
        }
        this.advanceFlowIn(tx, row.flow_id)
      }
      const flows = tx
        .prepare(`SELECT flow_id FROM task_flows WHERE status IN ('running','waiting_user','blocked_upstream')`)
        .all() as Array<{ flow_id: string }>
      for (const f of flows) this.recomputeFlowStatusIn(tx, String(f.flow_id))
      return Number(res.changes ?? 0) + swallowed.length
    })
  }

  private advanceFlowIn(tx: Tx, flowId: string): void {
    const flow = this.getFlowIn(tx, flowId)
    if (!flow || flow.status === 'cancelled' || flow.status === 'paused') return

    // Iterate to fixed point so condition_branch and skipped cascades settle in one transaction.
    for (let pass = 0; pass < flow.nodes.length + 2; pass++) {
      const current = this.getFlowIn(tx, flowId)!
      const byKey = new Map(current.nodes.map((n) => [n.nodeKey, n]))
      let changed = false

      for (const node of current.nodes) {
        if (node.status !== 'pending_deps') continue
        const inEdges = current.edges.filter((e) => e.toNodeKey === node.nodeKey)
        if (!inEdges.length) {
          const nextSt: TaskFlowNodeStatus = node.nodeKind === 'approval_gate' ? 'waiting_user' : 'queued'
          tx.prepare(`UPDATE task_flow_nodes SET status=? WHERE flow_id=? AND node_key=?`).run(nextSt, flowId, node.nodeKey)
          changed = true
          continue
        }

        const parents = inEdges.map((e) => ({ edge: e, parent: byKey.get(e.fromNodeKey)! }))
        if (parents.some(({parent})=>parent.status==='partial_completed'))continue
        if (!parents.every((p) => SETTLED_NODE_STATUSES.has(p.parent.status))) continue

        // Evaluate conditional edges & join policy
        let anyActive = false
        let blockedByFailure = false
        let skipReason: string | null = null

        for (const { edge, parent } of parents) {
          if (parent.status === 'skipped' || parent.status === 'cancelled') {
            skipReason = skipReason ?? 'upstream_skipped'
            continue
          }
          if (edge.edgeKind === 'on_anomaly') {
            if (isAnomalyNode(parent)) anyActive = true
            else skipReason = skipReason ?? 'upstream_healthy'
          } else if (edge.edgeKind === 'on_healthy') {
            if (parent.status === 'completed' && !isAnomalyNode(parent)) anyActive = true
            else skipReason = skipReason ?? 'upstream_anomaly'
          } else if (edge.edgeKind === 'on_approved') {
            if (parent.status === 'completed' && parent.approvalDigest) anyActive = true
            else blockedByFailure = true
          } else {
            // finish_to_start
            if (node.joinPolicy === 'all_completed' && (parent.status === 'failed' || parent.status === 'partial_completed')) {
              blockedByFailure = true
            } else {
              anyActive = true
            }
          }
        }

        if (blockedByFailure) {
          // Terminal upstream failure (partial_completed was already gated above) cascades
          // downstream pending_deps nodes to skipped(upstream_failed) and stops their bound tasks.
          tx.prepare(`UPDATE task_flow_nodes SET status='skipped', skip_reason='upstream_failed' WHERE flow_id=? AND node_key=?`).run(
            flowId,
            node.nodeKey,
          )
          if (node.taskId) {
            tx.prepare("UPDATE tasks SET status='interrupted', status_reason='waiting_dependencies', updated_at=? WHERE id=? AND status='active'").run(
              this.now(),
              node.taskId,
            )
            tx.prepare("UPDATE task_runs SET state='cancelled', updated_at=? WHERE task_id=? AND state='queued'").run(
              this.now(),
              node.taskId,
            )
          }
          changed = true
          continue
        }

        if (!anyActive) {
          const finalReason = skipReason ?? 'condition_not_met'
          tx.prepare(`UPDATE task_flow_nodes SET status='skipped', skip_reason=? WHERE flow_id=? AND node_key=?`).run(
            finalReason,
            flowId,
            node.nodeKey,
          )
          if (node.taskId) {
            tx.prepare("UPDATE tasks SET status='interrupted', status_reason='waiting_dependencies', updated_at=? WHERE id=? AND status='active'").run(
              this.now(),
              node.taskId,
            )
            tx.prepare("UPDATE task_runs SET state='cancelled', updated_at=? WHERE task_id=? AND state='queued'").run(
              this.now(),
              node.taskId,
            )
          }
          changed = true
          continue
        }

        if (node.nodeKind === 'condition_branch' && node.conditionExpr) {
          const src = byKey.get(node.conditionExpr.fromNodeKey)
          const matched = evaluateCondition(node.conditionExpr, src)
          const out = {
            ...(node.outputRef ?? {}),
            matched,
            anomaly: node.conditionExpr.kind === 'anomaly' ? matched : !matched,
            branch: matched ? node.conditionExpr.kind : 'else',
          }
          if (!node.taskId) {
            tx.prepare(`UPDATE task_flow_nodes SET status='completed', output_ref_json=? WHERE flow_id=? AND node_key=?`).run(
              JSON.stringify(out),
              flowId,
              node.nodeKey,
            )
            changed = true
            continue
          }
          if (!matched) {
            tx.prepare(
              `UPDATE task_flow_nodes SET status='skipped', skip_reason='condition_not_met', output_ref_json=? WHERE flow_id=? AND node_key=?`,
            ).run(JSON.stringify(out), flowId, node.nodeKey)
            tx.prepare("UPDATE tasks SET status='interrupted', status_reason='waiting_dependencies', updated_at=? WHERE id=? AND status='active'").run(
              this.now(),
              node.taskId,
            )
            tx.prepare("UPDATE task_runs SET state='cancelled', updated_at=? WHERE task_id=? AND state='queued'").run(
              this.now(),
              node.taskId,
            )
            changed = true
            continue
          }
          tx.prepare(`UPDATE task_flow_nodes SET status='queued', output_ref_json=? WHERE flow_id=? AND node_key=?`).run(
            JSON.stringify(out),
            flowId,
            node.nodeKey,
          )
          changed = true
          continue
        }

        const nextSt: TaskFlowNodeStatus = node.nodeKind === 'approval_gate' ? 'waiting_user' : 'queued'
        tx.prepare(`UPDATE task_flow_nodes SET status=? WHERE flow_id=? AND node_key=?`).run(nextSt, flowId, node.nodeKey)
        changed = true
      }
      if (!changed) break
    }

    this.recomputeFlowStatusIn(tx, flowId)
  }

  private recomputeFlowStatusIn(tx: Tx, flowId: string): void {
    const flow = this.getFlowIn(tx, flowId)
    if (!flow || flow.status === 'cancelled' || flow.status === 'paused') return
    const statuses = flow.nodes.map((n) => n.status)
    let next: TaskFlowStatus
    if (statuses.some((s) => s === 'waiting_user')) {
      next = 'waiting_user'
    } else if (statuses.some((s) => s === 'running' || s === 'queued')) {
      next = 'running'
    } else if (statuses.includes('failed')) {
      next = 'failed'
    } else if (statuses.some((s) => s === 'pending_deps')) {
      next = 'blocked_upstream'
    } else if (statuses.includes('partial_completed')) {
      next = 'waiting_user'
    } else if (statuses.every((s) => s === 'cancelled')) {
      next = 'cancelled'
    } else {
      next = 'completed'
    }
    tx.prepare(`UPDATE task_flows SET status=?, updated_at=? WHERE flow_id=?`).run(next, this.now(), flowId)
  }

  private getFlowIn(tx: Tx, flowId: string): TaskFlowView | null {
    const row = tx.prepare(`SELECT * FROM task_flows WHERE flow_id=?`).get(flowId) as Record<string, unknown> | undefined
    if (!row) return null
    const nodes = (
      tx
        .prepare(`SELECT * FROM task_flow_nodes WHERE flow_id=? ORDER BY sort_order ASC, node_key ASC`)
        .all(flowId) as Array<Record<string, unknown>>
    ).map(mapNode)
    const edges = (
      tx
        .prepare(`SELECT * FROM task_flow_edges WHERE flow_id=? ORDER BY from_node_key ASC, to_node_key ASC`)
        .all(flowId) as Array<Record<string, unknown>>
    ).map(mapEdge)
    return {
      flowId: String(row.flow_id),
      sessionId: String(row.session_id),
      title: String(row.title),
      pattern: String(row.pattern) as TaskFlowPattern,
      status: String(row.status) as TaskFlowStatus,
      flowRevision: Number(row.flow_revision ?? 1),
      createdFromInputId: String(row.created_from_input_id),
      summary: parseJson<Record<string, unknown>>(row.summary_json),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      nodes,
      edges,
    }
  }
}
