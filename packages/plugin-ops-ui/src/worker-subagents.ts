import { randomUUID } from 'node:crypto'

export type ToolAssemblyMode = 'full_inline' | 'deferred_load'

/**
 * V2 §4.3 Tool Assembly Mode:
 * - <= threshold (default 30): inject full tool schemas inline.
 * - > threshold: inject compact tool index + `mcp_load_tools` dynamic on-demand loader.
 */
export function selectToolAssemblyMode(
  toolCount: number,
  threshold = 30,
): { mode: ToolAssemblyMode; inlineLimit: number } {
  return toolCount <= threshold
    ? { mode: 'full_inline', inlineLimit: toolCount }
    : { mode: 'deferred_load', inlineLimit: threshold }
}

export interface SubagentSpawnRequest {
  objective: string
  targetSubset: string[]
  allowedTools: string[]
  timeoutMs?: number
}

export interface SubagentCallRecord {
  tool: string
  targets: string
  duration: string
  result: string
  status?: 'completed' | 'failed' | 'aborted'
  durationMs?: number
  at?: number
}

export interface SubagentRecord {
  subagentId: string
  parentTaskId: string
  childSessionId: string
  /** Alias persisted/exported alongside childSessionId for projection consumers. */
  sessionId?: string
  objective: string
  targetSubset: string[]
  allowedTools: string[]
  status: 'running' | 'completed' | 'failed' | 'aborted'
  summary: string | null
  error: string | null
  calls: SubagentCallRecord[]
  startedAt: number
  finishedAt: number | null
}

export type SubagentExecutorRequest = SubagentSpawnRequest & {
  subagentId: string
  childSessionId: string
  signal: AbortSignal
  recordCall: (call: SubagentCallRecord) => void
}

export type SubagentExecutor = (
  req: SubagentExecutorRequest,
) => Promise<{ summary: string }>

export interface SubagentManagerOptions {
  parentTaskId: string
  parentTargets: readonly string[]
  parentReadOnlyTools: readonly string[]
  maxSubagents?: number
  parentSignal?: AbortSignal
  executor: SubagentExecutor
  now?: () => number
  /** Persistence/projection sink invoked on spawn, tool call and terminal state. */
  onRecord?: (record: SubagentRecord) => void
}

/**
 * V2 §4.4 Controlled Worker Subagent Manager:
 * - Budget capped by runtime concurrency setting (default 8, up to 256 per Worker run).
 * - Strict read-only tool subset (subset of parent's read-only tools; zero write tools).
 * - Strict target subset (subset of parent's authorized targets).
 * - Bound to parent abort signal; disposing or aborting parent cancels all live subagents.
 */
export function createSubagentManager(opts: SubagentManagerOptions) {
  const maxSubagents = Math.max(1, Math.min(256, opts.maxSubagents ?? 8))
  const parentTargets = new Set(opts.parentTargets)
  const parentReadOnly = new Set(opts.parentReadOnlyTools)
  const now = opts.now ?? (() => Date.now())

  const records = new Map<string, SubagentRecord>()
  const controllers = new Map<string, AbortController>()
  const promises = new Map<string, Promise<SubagentRecord>>()

  const clone = (record: SubagentRecord): SubagentRecord => ({
    ...record,
    targetSubset: [...record.targetSubset],
    allowedTools: [...record.allowedTools],
    calls: record.calls.map((call) => ({ ...call })),
  })
  const emit = (record: SubagentRecord) => {
    try {
      opts.onRecord?.(clone(record))
    } catch {
      /* persistence/display failures must not invalidate a bounded subagent */
    }
  }

  const abortAll = (reason = 'parent_aborted') => {
    for (const [id, ctrl] of controllers) {
      if (!ctrl.signal.aborted) ctrl.abort(reason)
      const rec = records.get(id)
      if (rec && rec.status === 'running') {
        rec.status = 'aborted'
        rec.error = reason
        rec.finishedAt = now()
        emit(rec)
      }
    }
  }

  if (opts.parentSignal) {
    if (opts.parentSignal.aborted) abortAll('parent_already_aborted')
    else opts.parentSignal.addEventListener('abort', () => abortAll('parent_aborted'), { once: true })
  }

  function spawn(req: SubagentSpawnRequest): { subagentId: string; status: 'running' } {
    if (opts.parentSignal?.aborted) throw new Error('subagent_parent_aborted')
    if (records.size >= maxSubagents) throw new Error('subagent_budget_exceeded')
    if (!req.objective.trim()) throw new Error('subagent_objective_required')
    if (!Array.isArray(req.targetSubset) || req.targetSubset.some((t) => !parentTargets.has(t))) {
      throw new Error('subagent_target_scope_exceeded')
    }
    if (!Array.isArray(req.allowedTools) || req.allowedTools.some((tool) => !parentReadOnly.has(tool))) {
      throw new Error('subagent_tool_must_be_readonly_subset')
    }

    const subagentId = `sub_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    const childSessionId = `subagent-${subagentId}`
    const ctrl = new AbortController()
    controllers.set(subagentId, ctrl)

    const rec: SubagentRecord = {
      subagentId,
      parentTaskId: opts.parentTaskId,
      childSessionId,
      objective: req.objective.trim(),
      targetSubset: [...req.targetSubset],
      allowedTools: [...req.allowedTools],
      status: 'running',
      summary: null,
      error: null,
      calls: [],
      startedAt: now(),
      finishedAt: null,
    }
    records.set(subagentId, rec)
    emit(rec)

    const recordCall = (call: SubagentCallRecord) => {
      rec.calls.push({ ...call })
      emit(rec)
    }

    const timer =
      req.timeoutMs && req.timeoutMs > 0
        ? setTimeout(() => {
            if (!ctrl.signal.aborted) ctrl.abort('subagent_timeout')
          }, req.timeoutMs)
        : undefined
    timer?.unref?.()

    const run = Promise.resolve()
      .then(() =>
        opts.executor({
          ...req,
          targetSubset: [...req.targetSubset],
          allowedTools: [...req.allowedTools],
          subagentId,
          childSessionId,
          signal: ctrl.signal,
          recordCall,
        }),
      )
      .then((out) => {
        if (ctrl.signal.aborted) {
          rec.status = 'aborted'
          rec.error = String(ctrl.signal.reason ?? 'subagent_aborted')
        } else {
          rec.status = 'completed'
          rec.summary = out.summary
        }
        rec.finishedAt = now()
        emit(rec)
        return rec
      })
      .catch((err: unknown) => {
        rec.status = ctrl.signal.aborted ? 'aborted' : 'failed'
        rec.error = err instanceof Error ? err.message : String(err)
        rec.finishedAt = now()
        emit(rec)
        return rec
      })
      .finally(() => {
        if (timer) clearTimeout(timer)
        controllers.delete(subagentId)
      })

    promises.set(subagentId, run)
    return { subagentId, status: 'running' }
  }

  async function wait(subagentIds?: string[]): Promise<SubagentRecord[]> {
    const ids = subagentIds?.length ? subagentIds : [...records.keys()]
    const pending = ids.map((id) => promises.get(id)).filter((p): p is Promise<SubagentRecord> => Boolean(p))
    await Promise.allSettled(pending)
    return ids.map((id) => records.get(id)).filter((r): r is SubagentRecord => Boolean(r)).map(clone)
  }

  function readResult(subagentId: string): SubagentRecord {
    const rec = records.get(subagentId)
    if (!rec) throw new Error('subagent_not_found')
    return clone(rec)
  }

  function list(): SubagentRecord[] {
    return [...records.values()].map(clone)
  }

  return {
    spawn,
    wait,
    readResult,
    list,
    abortAll,
    remainingBudget: () => Math.max(0, maxSubagents - records.size),
  }
}

/** Durable subagent invocation records live beside other assistant preferences.
 * Persistence is intentionally best-effort: a failed write never cancels the
 * bounded read-only child, while every successful transition is replayable by
 * the Worker projection after refresh/restart. */
export const subagentSettingsKey = (taskId: string) => `subagents:${taskId}`

type SettingsStore = {
  readTx?: (fn: (d: any) => any) => any
  writeTx?: (fn: (d: any) => any) => any
}

export function readPersistedSubagents(store: SettingsStore, taskId: string): SubagentRecord[] {
  if (!store?.readTx) return []
  try {
    const raw = store.readTx((d: any) =>
      d.prepare('SELECT value FROM assistant_settings WHERE key=?').get(subagentSettingsKey(taskId))?.value,
    )
    if (typeof raw !== 'string') return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((row) => row && typeof row === 'object' && typeof row.subagentId === 'string')
      .map((row: any) => ({
        subagentId: String(row.subagentId),
        parentTaskId: String(row.parentTaskId ?? taskId),
        childSessionId: String(row.childSessionId ?? row.sessionId ?? `subagent-${String(row.subagentId)}`),
        sessionId: String(row.childSessionId ?? row.sessionId ?? `subagent-${String(row.subagentId)}`),
        objective: String(row.objective ?? ''),
        targetSubset: Array.isArray(row.targetSubset) ? row.targetSubset.map(String) : [],
        allowedTools: Array.isArray(row.allowedTools) ? row.allowedTools.map(String) : [],
        status: ['running', 'completed', 'failed', 'aborted'].includes(row.status) ? row.status : 'completed',
        summary: typeof row.summary === 'string' ? row.summary : null,
        error: typeof row.error === 'string' ? row.error : null,
        calls: Array.isArray(row.calls)
          ? row.calls
              .filter((call: any) => call && typeof call === 'object')
              .map((call: any) => ({
                tool: String(call.tool ?? ''),
                targets: String(call.targets ?? ''),
                duration: String(call.duration ?? ''),
                result: String(call.result ?? ''),
                ...(typeof call.status === 'string' ? { status: call.status } : {}),
                ...(typeof call.durationMs === 'number' ? { durationMs: call.durationMs } : {}),
                ...(typeof call.at === 'number' ? { at: call.at } : {}),
              }))
          : [],
        startedAt: Number(row.startedAt ?? 0),
        finishedAt: row.finishedAt === null || row.finishedAt === undefined ? null : Number(row.finishedAt),
      }))
  } catch {
    return []
  }
}

export function persistSubagentRecord(store: SettingsStore, record: SubagentRecord): void {
  if (!store?.readTx || !store?.writeTx) return
  try {
    store.writeTx((d: any) => {
      const existing = readPersistedSubagents(
        { readTx: (fn) => fn(d) },
        record.parentTaskId,
      )
      const next = existing.filter((row) => row.subagentId !== record.subagentId)
      next.push({
        ...record,
        sessionId: record.childSessionId,
        targetSubset: [...record.targetSubset],
        allowedTools: [...record.allowedTools],
        calls: record.calls.map((call) => ({ ...call })),
      })
      next.sort((a, b) => a.startedAt - b.startedAt || a.subagentId.localeCompare(b.subagentId))
      const kept = next.slice(-24)
      d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run(
        subagentSettingsKey(record.parentTaskId),
        JSON.stringify(kept),
      )
    })
  } catch {
    /* the live subagent manager still owns the in-memory record */
  }
}
