import { createHash } from 'node:crypto'
import type { OpsStore } from '@cluskit/plugin-ops-store'

type Tx = Parameters<Parameters<OpsStore['readTx']>[0]>[0]

export interface WorkingContextInput {
  sessionId: string
  taskId?: string
  flowId?: string
  targetRefs?: string[]
  clusterScope?: string
  domain?: string
  limit?: number
  /** Soft token budget for promptBlock; caller may tighten it for constrained models. */
  tokenBudget?: number
  inputWatermark?: unknown
  /** Exclude tool calls emitted by this execution session (already present in its native history). */
  excludeSessionId?: string
}

export interface UModelAssetSummary {
  objectRef: string
  displayName: string
  kind: string
  lifecycleState: string
  clusterScope: string | null
  identity: {
    mainboardSn: string | null
    mainboardUuid: string | null
    primaryMac: string | null
  }
  attributes: Record<string, unknown> | null
  healthState: string
  healthSampledAt: number | null
  physicalLock: {
    holdId: string
    physicalKey: string
    holderKind: string
    holderRef: string
    acquiredAt: number
  } | null
  topologyDistance: number
}

export interface TopologyEdgeSummary {
  relationId: string
  relationCategory: string
  relationType: string
  parentRef: string
  childRef: string
  metadata: Record<string, unknown> | null
}

export interface RecentNodeActivityItem {
  source:
    | 'config_observations'
    | 'ops_operations'
    | 'asset_transitions'
    | 'incidents'
    | 'nhc_observations'
    | 'benchmark_runs'
    | 'physical_holds'
    | 'tasks'
    | 'mcp_connection_calls'
  id: string
  targetRef: string | null
  summary: string
  status: string | null
  timestamp: number
  pairedReceipt?: boolean
}

export interface WorkerArchiveSummary {
  taskId: string | null
  flowId: string | null
  task: {
    id: string
    title: string
    taskKind: string
    status: string
    statusReason: string
    controlIntent: string
    revision: number
    controlRevision: number
    contractRevision: number
    requirementsBytes: number
    requirementsSha256: string
  } | null
  contract: {
    revision: number
    canonicalVersion: number
    contentDigest: string
    scopeLabel: string | null
    materialsCount: number
    objectRefs: string[]
  } | null
  upstreamOutputs: Array<{
    flowId: string
    nodeKey: string
    taskId: string | null
    status: string
    domain: string | null
    sortOrder: number
    outputRef: string | null
  }>
  newInputs: {
    watermark: number | string | null
    currentWatermark: number
    total: number
    newCount: number
    own: number
    context: number
    assigned: number
    delivered: number
    included: number
    handled: number
    latestInputId: string | null
    latestUpdatedAt: number | null
  }
  checkpoints: Array<{ checkpointId: string; createdAt: number; summary: string | null }>
  toolCalls: Array<{
    callId: string
    connectionId: string
    toolName: string
    publicName: string | null
    status: string
    truncated: boolean
    createdAt: number
    targetRef: string | null
    receiptPreview: string | null
  }>
}

export interface DomainCapabilitySummary {
  domain: string
  total: number
  authorized: number
  readOnly: number
  sharedBase: number
  tools: Array<{
    connectionId: string
    connectionName: string
    toolName: string
    domainTag: string
    readOnly: boolean
    authorized: boolean
    sharedBase: boolean
  }>
}

export interface SkillBundleSummary {
  skillId: string
  version: number
  scopeLabel: string
  sourceKind: string
  summary: string
  extendsRef: string | null
  overlayDrifted: boolean | null
}

export interface McpOfficialSkillSummary {
  skillUri: string
  title: string
  description?: string
  connectionId: string
  bytes: number
  digest: string
}

export interface WorkingContextManifest {
  assembledAt: number
  sessionId: string
  taskId: string | null
  flowId: string | null
  clusterScope: string | null
  domain: string | null
  targetRefs: string[]
  counts: {
    assets: number
    observations: number
    operations: number
    transitions: number
    incidents: number
    nhc: number
    benchmarks: number
    holds: number
    tasks: number
    toolCalls: number
    checkpoints: number
    inputs: number
    upstreamOutputs: number
    skills: number
    domainTools: number
  }
  sources: string[]
  tokenBudgetEstimate: number
  tokenBudget: number
  truncated: boolean
  archive: WorkerArchiveSummary | null
  capabilities: DomainCapabilitySummary | null
  skills: {
    bundles: SkillBundleSummary[]
    official: McpOfficialSkillSummary[]
  }
  topology: TopologyEdgeSummary[]
}

export interface AssembledWorkingContext {
  umodelSubgraph: UModelAssetSummary[]
  recentNodeActivity: RecentNodeActivityItem[]
  manifest: WorkingContextManifest
  promptBlock: string
  archive: WorkerArchiveSummary | null
  capabilities: DomainCapabilitySummary | null
  skills: {
    bundles: SkillBundleSummary[]
    official: McpOfficialSkillSummary[]
  }
}

function safeAll(tx: Tx, sql: string, ...params: Array<string | number | null>): Array<Record<string, unknown>> {
  try {
    return tx.prepare(sql).all(...params) as Array<Record<string, unknown>>
  } catch {
    return []
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const numOrNull = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'bigint') return Number(v)
  return null
}
const ph = (n: number) => Array.from({ length: n }, () => '?').join(',')

function redactText(v: string): string {
  return v
    .replace(/-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/g, '[已隐藏凭据]')
    .replace(/("?(?:authorization|proxy-authorization)"?\s*[:=]\s*)(?:"[^"\r\n]*"|[^,}\r\n]+)/gi, '$1[已隐藏凭据]')
    .replace(/("?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|secret|token|password|passphrase)"?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;}]+)/gi, '$1[已隐藏凭据]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [已隐藏凭据]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16})\b/gu, '[已隐藏凭据]')
}

function concise(v: unknown, max = 160): string | null {
  const s = str(v)
  if (!s) return null
  const clean = redactText(s).replace(/\s+/g, ' ').trim()
  if (!clean) return null
  return clean.length > max ? clean.slice(0, Math.max(1, max - 1)) + '…' : clean
}

function extractIdentityLegacy(row: Record<string, unknown>, attrs: Record<string, unknown> | null) {
  return {
    mainboardSn:
      str(row.mainboard_sn) ?? str(row.serial_number) ?? str(attrs?.mainboard_sn) ?? str(attrs?.sn) ?? str(attrs?.serial),
    mainboardUuid:
      str(row.mainboard_uuid) ?? str(row.system_uuid) ?? str(attrs?.mainboard_uuid) ?? str(attrs?.uuid) ?? str(attrs?.system_uuid),
    primaryMac:
      str(row.primary_mac) ?? str(row.mac_address) ?? str(attrs?.primary_mac) ?? str(attrs?.mac) ?? str(attrs?.mac_address),
  }
}

function identityFromPayload(payload: Record<string, unknown> | null) {
  if (!payload) return { sn: null as string | null, uuid: null as string | null, mac: null as string | null }
  const details =
    payload.details && typeof payload.details === 'object' && !Array.isArray(payload.details)
      ? (payload.details as Record<string, unknown>)
      : null
  const pick = (source: Record<string, unknown> | null, keys: string[]) => {
    if (!source) return null
    for (const key of keys) {
      const value = str(source[key])
      if (value) return value
    }
    return null
  }
  const snKeys = ['serial', 'serial_number', 'serialNumber', 'mainboard_sn', 'mainboardSn', 'sn']
  const uuidKeys = ['uuid', 'system_uuid', 'systemUuid', 'mainboard_uuid', 'mainboardUuid', 'redfish_uuid', 'redfishUuid']
  const macKeys = ['primary_mac', 'primaryMac', 'mac', 'mac_address', 'macAddress']
  const sn = pick(payload, snKeys) ?? pick(details, snKeys)
  const uuid = pick(payload, uuidKeys) ?? pick(details, uuidKeys)
  let mac = pick(payload, macKeys) ?? pick(details, macKeys)
  if (!mac) {
    for (const source of [payload, details]) {
      const macs = source?.macs
      if (Array.isArray(macs)) {
        const found = macs.map((entry) => str(entry)).find((entry): entry is string => Boolean(entry))
        if (found) {
          mac = found
          break
        }
      }
    }
  }
  return { sn, uuid, mac }
}

interface AssetTelemetry {
  identity: { mainboardSn: string | null; mainboardUuid: string | null; primaryMac: string | null }
  healthState: string
  healthSampledAt: number | null
  lifecycleState: string
  physicalLock: UModelAssetSummary['physicalLock']
}

function inspectAssetTelemetry(
  tx: Tx,
  objectRef: string,
  row: Record<string, unknown>,
  attrs: Record<string, unknown> | null,
): AssetTelemetry {
  const aliases = safeAll(
    tx,
    `SELECT alias_kind, alias_value FROM discovery_identity_aliases
     WHERE object_ref=? AND alias_kind IN ('serial','system_uuid','ethernet_mac')
     ORDER BY paired DESC, created_at, alias_id`,
    objectRef,
  )
  let mainboardSn: string | null = null
  let mainboardUuid: string | null = null
  let primaryMac: string | null = null
  for (const alias of aliases) {
    const value = str(alias.alias_value)
    if (!value) continue
    if (alias.alias_kind === 'serial' && !mainboardSn) mainboardSn = value
    if (alias.alias_kind === 'system_uuid' && !mainboardUuid) mainboardUuid = value
    if (alias.alias_kind === 'ethernet_mac' && !primaryMac) primaryMac = value
  }

  const observations = safeAll(
    tx,
    `SELECT observation_id, channel, sampled_at, received_at, health, payload_json
     FROM discovery_observations WHERE object_ref=?
     ORDER BY sampled_at DESC, received_at DESC, observation_id DESC LIMIT 8`,
    objectRef,
  )
  for (const observation of observations) {
    if (mainboardSn && mainboardUuid && primaryMac) break
    const extracted = identityFromPayload(parseJsonObject(observation.payload_json))
    if (!mainboardSn && extracted.sn) mainboardSn = extracted.sn
    if (!mainboardUuid && extracted.uuid) mainboardUuid = extracted.uuid
    if (!primaryMac && extracted.mac) primaryMac = extracted.mac
  }
  const legacy = extractIdentityLegacy(row, attrs)
  const identity = {
    mainboardSn: mainboardSn ?? legacy.mainboardSn,
    mainboardUuid: mainboardUuid ?? legacy.mainboardUuid,
    primaryMac: primaryMac ?? legacy.primaryMac,
  }

  const transition = safeAll(
    tx,
    `SELECT transition_id, lifecycle_state, health, sampled_at
     FROM asset_transitions WHERE object_ref=?
     ORDER BY sampled_at DESC, transition_id DESC LIMIT 1`,
    objectRef,
  )[0]

  const healthCandidates: Array<{ health: string; at: number }> = []
  const rowHealth = str(row.health_state)
  if (rowHealth) {
    const at = numOrNull(row.health_sampled_at)
    healthCandidates.push({ health: rowHealth, at: at ?? (rowHealth === 'unknown' ? -1 : 0) })
  }
  const latestObsHealth = observations.find((observation) => str(observation.health))
  if (latestObsHealth) {
    healthCandidates.push({
      health: String(latestObsHealth.health),
      at: numOrNull(latestObsHealth.sampled_at) ?? 0,
    })
  }
  const transitionHealth = transition ? str(transition.health) : null
  if (transitionHealth) {
    healthCandidates.push({ health: transitionHealth, at: numOrNull(transition?.sampled_at) ?? 0 })
  }
  healthCandidates.sort((a, b) => b.at - a.at)
  const selectedHealth = healthCandidates[0]
  const healthState = selectedHealth?.health ?? 'unknown'
  const healthSampledAt =
    selectedHealth && selectedHealth.at >= 0
      ? selectedHealth.at
      : numOrNull(row.health_sampled_at) ?? numOrNull(latestObsHealth?.sampled_at) ?? null

  let lifecycleState = String(row.lifecycle_state ?? row.state ?? 'unknown')
  const transitionLifecycle = transition ? str(transition.lifecycle_state) : null
  if (transitionLifecycle) {
    const transitionAt = numOrNull(transition?.sampled_at) ?? 0
    const rowUpdated = numOrNull(row.updated_at) ?? 0
    if (transitionAt > rowUpdated) lifecycleState = transitionLifecycle
  }

  const holdRow = safeAll(
    tx,
    `SELECT hold_id, physical_key, holder_kind, holder_ref, acquired_at
     FROM physical_holds WHERE object_ref=? AND released_at IS NULL
     ORDER BY acquired_at DESC, hold_id DESC LIMIT 1`,
    objectRef,
  )[0]
  const physicalLock = holdRow
    ? {
        holdId: String(holdRow.hold_id ?? ''),
        physicalKey: String(holdRow.physical_key ?? ''),
        holderKind: String(holdRow.holder_kind ?? ''),
        holderRef: String(holdRow.holder_ref ?? ''),
        acquiredAt: numOrNull(holdRow.acquired_at) ?? 0,
      }
    : null

  return { identity, healthState, healthSampledAt, lifecycleState, physicalLock }
}

function collectRefStrings(value: unknown, out: string[], depth = 0) {
  if (depth > 4 || value === null || value === undefined) return
  if (Array.isArray(value)) {
    for (const entry of value) collectRefStrings(entry, out, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  const record = value as Record<string, unknown>
  const refKeys = ['objectRefs', 'object_refs', 'targetRefs', 'target_refs', 'targets', 'targetRef', 'objectRef', 'ok', 'failed', 'excludedTargets', 'retryTargets']
  for (const [key, entry] of Object.entries(record)) {
    if (refKeys.includes(key)) {
      if (typeof entry === 'string' && entry.trim()) {
        if (!out.includes(entry.trim())) out.push(entry.trim())
      } else if (Array.isArray(entry)) {
        for (const item of entry) {
          if (typeof item === 'string' && item.trim() && !out.includes(item.trim())) out.push(item.trim())
        }
      } else if (entry && typeof entry === 'object') {
        collectRefStrings(entry, out, depth + 1)
      }
    } else if (entry && typeof entry === 'object') {
      collectRefStrings(entry, out, depth + 1)
    }
  }
}

function deriveTaskAnchors(tx: Tx, input: WorkingContextInput): string[] {
  const refs: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim() && !refs.includes(value.trim())) refs.push(value.trim())
  }
  if (input.taskId) {
    const task = safeAll(
      tx,
      'SELECT current_contract_revision FROM tasks WHERE id=?',
      input.taskId,
    )[0]
    if (task) {
      const revision = safeAll(
        tx,
        'SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?',
        input.taskId,
        Number(task.current_contract_revision ?? 1),
      )[0]
      const contract = parseJsonObject(revision?.contract_json)
      if (contract) {
        collectRefStrings(contract, refs)
        const actionScope = contract.action_scope
        if (actionScope && typeof actionScope === 'object' && !Array.isArray(actionScope)) {
          collectRefStrings(actionScope, refs)
        }
      }
    }
    for (const row of safeAll(
      tx,
      'SELECT scope_json FROM work_mandates WHERE task_id=? ORDER BY created_at DESC LIMIT 8',
      input.taskId,
    )) {
      const scope = parseJsonObject(row.scope_json)
      const values = scope?.objectRefs
      if (Array.isArray(values)) for (const value of values) add(value)
    }
    for (const row of safeAll(
      tx,
      `SELECT target_ref AS ref FROM benchmark_runs WHERE task_id=?
       UNION SELECT target_ref AS ref FROM incidents WHERE task_id=?
       UNION SELECT pod_ref AS ref FROM pod_deliveries WHERE task_id=?
       UNION SELECT target_ref AS ref FROM serving_plans WHERE task_id=?`,
      input.taskId,
      input.taskId,
      input.taskId,
      input.taskId,
    )) add(row.ref)
    for (const row of safeAll(
      tx,
      `SELECT node.output_ref_json, node.target_outcome_json FROM task_flow_nodes node
       WHERE node.task_id=? ORDER BY node.sort_order, node.node_key LIMIT 32`,
      input.taskId,
    )) {
      const outcome = parseJson(row.target_outcome_json)
      const output = parseJson(row.output_ref_json)
      collectRefStrings(outcome, refs)
      collectRefStrings(output, refs)
    }
    for (const row of safeAll(
      tx,
      `SELECT tr.payload_json FROM assistant_inputs i
       JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id
       LEFT JOIN assistant_input_ownership o ON o.input_id=i.input_id AND o.task_id=?
       WHERE i.task_id=? OR o.task_id=? ORDER BY i.created_at DESC, i.input_id DESC LIMIT 32`,
      input.taskId,
      input.taskId,
      input.taskId,
    )) {
      const payload = parseJsonObject(row.payload_json)
      if (!payload) continue
      const replyTo = payload.replyTo && typeof payload.replyTo === 'object' && !Array.isArray(payload.replyTo)
        ? (payload.replyTo as Record<string, unknown>)
        : null
      const targetRefs = replyTo?.targetRefs ?? payload.targetRefs
      if (Array.isArray(targetRefs)) for (const value of targetRefs) add(value)
    }
  }
  if (input.flowId) {
    for (const row of safeAll(
      tx,
      `SELECT output_ref_json, target_outcome_json FROM task_flow_nodes
       WHERE flow_id=? ORDER BY sort_order, node_key LIMIT 256`,
      input.flowId,
    )) {
      collectRefStrings(parseJson(row.target_outcome_json), refs)
      collectRefStrings(parseJson(row.output_ref_json), refs)
    }
  }
  return refs
}

function readRecentSessionTaskConclusions(
  tx: Tx,
  sessionId: string,
  excludeTaskId?: string,
  limit = 5,
): string[] {
  const rows = safeAll(
    tx,
    `SELECT t.id, t.title, t.status, t.updated_at,
            (SELECT z.body_json FROM run_results z
             JOIN run_assignments a ON a.assignment_id = z.assignment_id
             WHERE a.task_id = t.id
               AND z.applied_at IS NOT NULL
               AND z.stale_reason IS NULL
               AND z.kind <> 'progress'
             ORDER BY z.stored_at DESC, z.rowid DESC
             LIMIT 1) AS report_body_json
     FROM tasks t
     WHERE t.session_id = ? AND (? IS NULL OR t.id <> ?)
       AND t.status IN ('completed', 'waiting_user', 'active')
       AND EXISTS (
         SELECT 1 FROM run_results z
         JOIN run_assignments a ON a.assignment_id = z.assignment_id
         WHERE a.task_id = t.id
           AND z.applied_at IS NOT NULL
           AND z.stale_reason IS NULL
           AND z.kind <> 'progress'
       )
     ORDER BY t.updated_at DESC, t.id DESC
     LIMIT ?`,
    sessionId,
    excludeTaskId ?? null,
    excludeTaskId ?? null,
    limit,
  )
  const lines: string[] = []
  for (const row of rows) {
    const body = parseJsonObject(row.report_body_json)
    const summary = typeof body?.summary === 'string' ? concise(body.summary, 420) : null
    if (!summary) continue
    const id = String(row.id ?? '')
    const title = concise(row.title, 80) ?? '未命名'
    const status = String(row.status ?? 'unknown')
    const outcome =
      body?.targetOutcome && typeof body.targetOutcome === 'object' && !Array.isArray(body.targetOutcome)
        ? (body.targetOutcome as Record<string, unknown>)
        : null
    const ok = Array.isArray(outcome?.ok)
      ? outcome.ok.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const failed = Array.isArray(outcome?.failed)
      ? outcome.failed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const outcomeBits = [
      ok.length ? ` [ok=${ok.join(',')}]` : '',
      failed.length ? ` [failed=${failed.join(',')}]` : '',
    ].join('')
    const line = concise(`- ${id} 「${title}」[${status}]: ${summary}${outcomeBits}`, 520)
    if (line) lines.push(line)
  }
  return lines
}

function buildWorkerArchive(
  tx: Tx,
  input: WorkingContextInput,
  resolvedRefs: string[],
  sources: string[],
): WorkerArchiveSummary | null {
  if (!input.taskId && !input.flowId) return null
  const addSource = (name: string) => {
    if (!sources.includes(name)) sources.push(name)
  }

  let task: WorkerArchiveSummary['task'] = null
  let contract: WorkerArchiveSummary['contract'] = null
  if (input.taskId) {
    const row = safeAll(
      tx,
      `SELECT id, title, task_kind, status, status_reason, control_intent, revision, control_revision,
              current_contract_revision, requirements, updated_at, created_at
       FROM tasks WHERE id=?`,
      input.taskId,
    )[0]
    if (row) {
      addSource('tasks')
      const requirements = typeof row.requirements === 'string' ? row.requirements : ''
      task = {
        id: String(row.id),
        title: concise(row.title, 200) ?? '',
        taskKind: String(row.task_kind ?? 'general'),
        status: String(row.status ?? 'unknown'),
        statusReason: String(row.status_reason ?? ''),
        controlIntent: String(row.control_intent ?? 'run'),
        revision: Number(row.revision ?? 0),
        controlRevision: Number(row.control_revision ?? 0),
        contractRevision: Number(row.current_contract_revision ?? 0),
        requirementsBytes: Buffer.byteLength(requirements),
        requirementsSha256: createHash('sha256').update(requirements).digest('hex'),
      }
    }
    const revision = safeAll(
      tx,
      `SELECT revision, canonical_version, content_digest, contract_json, created_at
       FROM task_revisions WHERE task_id=? ORDER BY revision DESC LIMIT 1`,
      input.taskId,
    )[0]
    if (revision) {
      addSource('task_revisions')
      const body = parseJsonObject(revision.contract_json)
      const objectRefs: string[] = []
      if (body) collectRefStrings(body, objectRefs)
      contract = {
        revision: Number(revision.revision ?? 0),
        canonicalVersion: Number(revision.canonical_version ?? 0),
        contentDigest: String(revision.content_digest ?? ''),
        scopeLabel: str(body?.scope_label) ?? str(body?.scopeLabel),
        materialsCount: Array.isArray(body?.materials) ? body.materials.length : 0,
        objectRefs: objectRefs.slice(0, 24),
      }
    }
  }

  let flowId = input.flowId ?? null
  if (!flowId && input.taskId) {
    const node = safeAll(
      tx,
      'SELECT flow_id FROM task_flow_nodes WHERE task_id=? ORDER BY sort_order, node_key LIMIT 1',
      input.taskId,
    )[0]
    if (node?.flow_id) flowId = String(node.flow_id)
  }
  const nodes = flowId
    ? safeAll(
        tx,
        `SELECT flow_id, node_key, task_id, status, domain, sort_order, output_ref_json, title
         FROM task_flow_nodes WHERE flow_id=? ORDER BY sort_order, node_key LIMIT 256`,
        flowId,
      )
    : input.taskId
      ? safeAll(
          tx,
          `SELECT flow_id, node_key, task_id, status, domain, sort_order, output_ref_json, title
           FROM task_flow_nodes WHERE task_id=? ORDER BY sort_order, node_key LIMIT 256`,
          input.taskId,
        )
      : []
  const upstreamOutputs: WorkerArchiveSummary['upstreamOutputs'] = []
  if (nodes.length) {
    addSource('task_flow_nodes')
    for (const node of nodes) {
      const outputRef = concise(node.output_ref_json, 240)
      if (!outputRef) continue
      upstreamOutputs.push({
        flowId: String(node.flow_id ?? flowId ?? ''),
        nodeKey: String(node.node_key ?? ''),
        taskId: node.task_id == null ? null : String(node.task_id),
        status: String(node.status ?? 'unknown'),
        domain: node.domain == null ? null : String(node.domain),
        sortOrder: Number(node.sort_order ?? 0),
        outputRef,
      })
    }
  }

  const newInputs: WorkerArchiveSummary['newInputs'] = {
    watermark:
      typeof input.inputWatermark === 'number'
        ? input.inputWatermark
        : typeof input.inputWatermark === 'string'
          ? input.inputWatermark
          : null,
    currentWatermark: 0,
    total: 0,
    newCount: 0,
    own: 0,
    context: 0,
    assigned: 0,
    delivered: 0,
    included: 0,
    handled: 0,
    latestInputId: null,
    latestUpdatedAt: null,
  }
  const sessionRow = safeAll(
    tx,
    'SELECT coalesce(max(rowid),0) AS max_rowid, count(*) AS n FROM assistant_inputs WHERE session_id=?',
    input.sessionId,
  )[0]
  newInputs.currentWatermark = Number(sessionRow?.max_rowid ?? 0)
  newInputs.total = Number(sessionRow?.n ?? 0)
  const watermarkNumber = typeof input.inputWatermark === 'number' && Number.isFinite(input.inputWatermark)
    ? input.inputWatermark
    : null
  if (watermarkNumber !== null && newInputs.currentWatermark > watermarkNumber) {
    newInputs.newCount = Math.max(0, newInputs.currentWatermark - watermarkNumber)
  }

  const inputRows = input.taskId
    ? safeAll(
        tx,
        `SELECT i.input_id, i.state, i.admission_state, i.created_at, i.updated_at,
                o.mode, o.state AS ownership_state, o.revision
         FROM assistant_inputs i
         LEFT JOIN assistant_input_ownership o ON o.input_id=i.input_id AND o.task_id=?
         WHERE i.task_id=? OR o.task_id=?
         ORDER BY i.created_at DESC, i.input_id DESC LIMIT 64`,
        input.taskId,
        input.taskId,
        input.taskId,
      )
    : []
  if (inputRows.length) {
    addSource('assistant_inputs')
    if (newInputs.total === 0) newInputs.total = inputRows.length
    for (const row of inputRows) {
      if (row.mode === 'own') newInputs.own += 1
      else if (row.mode === 'context') newInputs.context += 1
      const state = String(row.ownership_state ?? row.state ?? '')
      if (state === 'assigned') newInputs.assigned += 1
      else if (state === 'delivered') newInputs.delivered += 1
      else if (state === 'included') newInputs.included += 1
      else if (state === 'handled') newInputs.handled += 1
      if (newInputs.latestInputId === null) newInputs.latestInputId = String(row.input_id ?? '')
      const updatedAt = numOrNull(row.updated_at)
      if (updatedAt !== null && (newInputs.latestUpdatedAt === null || updatedAt > newInputs.latestUpdatedAt)) {
        newInputs.latestUpdatedAt = updatedAt
      }
    }
  }

  const checkpoints: WorkerArchiveSummary['checkpoints'] = []
  if (input.taskId) {
    const checkpointRows = safeAll(
      tx,
      `SELECT c.checkpoint_id, c.body_json, c.created_at
       FROM run_checkpoints c JOIN run_assignments a ON a.assignment_id=c.assignment_id
       WHERE a.task_id=? ORDER BY c.created_at DESC, c.checkpoint_id DESC LIMIT 8`,
      input.taskId,
    )
    if (checkpointRows.length) {
      addSource('run_checkpoints')
      for (const row of checkpointRows) {
        const parsed = parseJson(row.body_json)
        let summary: string | null = null
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>
          summary =
            concise(record.summary, 160) ??
            concise(record.body, 160) ??
            concise(record.progress, 160) ??
            concise(record.note, 160) ??
            concise(JSON.stringify(record), 160)
        } else {
          summary = concise(parsed, 160)
        }
        checkpoints.push({
          checkpointId: String(row.checkpoint_id ?? ''),
          createdAt: numOrNull(row.created_at) ?? 0,
          summary,
        })
      }
    }
  }

  const toolCalls: WorkerArchiveSummary['toolCalls'] = []
  const excludeSid = input.excludeSessionId ?? null
  const callRows = safeAll(
    tx,
    `SELECT c.call_id, c.connection_id, c.tool_name, c.public_name, c.status, c.truncated,
            c.created_at, c.preview_text, c.args_redacted_json, c.outcome_unknown
     FROM mcp_connection_calls c
     WHERE (c.session_id=? OR (? IS NOT NULL AND c.session_id IN (
       SELECT a.execution_session_id FROM run_assignments a WHERE a.task_id=?
     )))
       AND (? IS NULL OR c.session_id <> ?)
     ORDER BY c.created_at DESC, c.call_id DESC LIMIT 50`,
    input.sessionId,
    input.taskId ?? null,
    input.taskId ?? '',
    excludeSid,
    excludeSid,
  )
  if (callRows.length) {
    addSource('mcp_connection_calls')
    const refSet = new Set(resolvedRefs)
    for (const row of callRows) {
      let targetRef: string | null = null
      const args = parseJson(row.args_redacted_json)
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        const values = Object.values(args as Record<string, unknown>)
        for (const value of values) {
          const candidate = str(value)
          if (candidate && refSet.has(candidate)) {
            targetRef = candidate
            break
          }
          if (Array.isArray(value)) {
            const found = value.find((entry) => typeof entry === 'string' && refSet.has(entry))
            if (typeof found === 'string') {
              targetRef = found
              break
            }
          }
        }
      }
      toolCalls.push({
        callId: String(row.call_id ?? ''),
        connectionId: String(row.connection_id ?? ''),
        toolName: String(row.tool_name ?? ''),
        publicName: str(row.public_name),
        status: String(row.status ?? 'unknown'),
        truncated: Number(row.truncated ?? 0) !== 0,
        createdAt: numOrNull(row.created_at) ?? 0,
        targetRef,
        receiptPreview: concise(row.preview_text, 140),
      })
    }
  }

  return {
    taskId: input.taskId ?? null,
    flowId,
    task,
    contract,
    upstreamOutputs,
    newInputs,
    checkpoints,
    toolCalls,
  }
}

function buildCapabilities(tx: Tx, domain: string, sources: string[]): DomainCapabilitySummary {
  const rows = safeAll(
    tx,
    `SELECT c.id AS connection_id,
            coalesce(nullif(c.display_name, ''), c.name) AS connection_name,
            c.revision AS connection_revision,
            t.tool_name, t.domain_tag, t.shared_base, t.read_only_hint, t.destructive_hint,
            t.authorized, t.authorized_mode, t.authorized_at_revision, t.authorized_digest,
            t.definition_digest, t.schema_error
     FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
     WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL
       AND (?='general' OR t.domain_tag=? OR t.shared_base=1)
     ORDER BY t.tool_name, t.connection_id LIMIT 200`,
    domain,
    domain,
  )
  if (rows.length) {
    if (!sources.includes('mcp_connection_tools')) sources.push('mcp_connection_tools')
    if (!sources.includes('mcp_connections')) sources.push('mcp_connections')
  }
  const tools = rows.map((row) => {
    const authorized =
      Number(row.authorized ?? 0) === 1 &&
      Number(row.authorized_at_revision) === Number(row.connection_revision) &&
      String(row.authorized_digest ?? '') === String(row.definition_digest ?? '') &&
      row.schema_error == null
    const readOnly =
      authorized &&
      Number(row.read_only_hint ?? 0) === 1 &&
      Number(row.destructive_hint ?? 0) !== 1 &&
      (row.authorized_mode == null || ['read_only', 'manual_debug_only'].includes(String(row.authorized_mode)))
    return {
      connectionId: String(row.connection_id ?? ''),
      connectionName: String(row.connection_name ?? row.connection_id ?? ''),
      toolName: String(row.tool_name ?? ''),
      domainTag: String(row.domain_tag ?? 'general'),
      readOnly,
      authorized,
      sharedBase: Number(row.shared_base ?? 0) === 1,
    }
  })
  return {
    domain,
    total: tools.length,
    authorized: tools.filter((tool) => tool.authorized).length,
    readOnly: tools.filter((tool) => tool.readOnly).length,
    sharedBase: tools.filter((tool) => tool.sharedBase).length,
    tools: tools.slice(0, 24),
  }
}

const SKILL_DOMAIN_MATCHERS: Record<string, RegExp> = {
  discovery: /discover|scan|admit|asset|inventory|nodeset|发现|探查|纳管|资产/i,
  benchmark: /bench|nccl|hpl|gemm|stream|stress|clusbench|基准|压测/i,
  config: /config|configuration|baseline|template|bios|bmc|firmware|fw|ntp|snmp|配置|基线|模板|固件/i,
  configuration: /config|configuration|baseline|template|bios|bmc|firmware|fw|ntp|snmp|配置|基线|模板|固件/i,
  incident: /incident|fault|nhc|health|alarm|diag|triage|故障|告警|排查|诊断/i,
  delivery: /deliver|serving|accept|gate|交付|上线|验收/i,
  platform: /mcp|platform|catalog|plugin|gateway|平台|目录|网关/i,
}

function skillDomainKey(domain: string | undefined): string | undefined {
  if (!domain) return undefined
  const norm = domain.trim().toLowerCase()
  if (!norm || norm === 'general' || norm === 'all' || norm === 'global') return undefined
  return norm
}

function extractSkillDescription(record: Record<string, unknown>, markdown: string): string {
  const direct = concise(record.description ?? record.summary, 120)
  if (direct) return direct
  const cleaned = markdown.replace(/^---[\s\S]*?---\s*/, '')
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#') && !line.startsWith('```') && !line.startsWith('---'))
  return concise(firstLine ?? '', 120) ?? ''
}

function matchesAnyOtherDomain(text: string, currentDomain: string): boolean {
  for (const [key, pattern] of Object.entries(SKILL_DOMAIN_MATCHERS)) {
    if (key === currentDomain) continue
    if (key === 'config' && currentDomain === 'configuration') continue
    if (key === 'configuration' && currentDomain === 'config') continue
    if (pattern.test(text)) return true
  }
  return false
}

function buildSkills(tx: Tx, sources: string[], domain?: string): { bundles: SkillBundleSummary[]; official: McpOfficialSkillSummary[] } {
  const official: McpOfficialSkillSummary[] = []
  const officialMap = new Map<string, McpOfficialSkillSummary>()
  const settingRows = safeAll(tx, "SELECT key, value FROM assistant_settings WHERE key LIKE 'skills:%' ORDER BY key")
  if (settingRows.length) sources.push('assistant_settings')
  for (const row of settingRows) {
    const parsed = parseJson(row.value)
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const record = item as Record<string, unknown>
      const skillUri = str(record.skillUri)
      if (!skillUri || !skillUri.startsWith('skill://')) continue
      const markdown = typeof record.markdown === 'string' ? record.markdown : ''
      const digest = str(record.digest) ?? createHash('sha256').update(markdown).digest('hex')
      const description = extractSkillDescription(record, markdown)
      const entry: McpOfficialSkillSummary = {
        skillUri,
        title: concise(record.title, 120) ?? skillUri,
        ...(description ? { description } : {}),
        connectionId: str(record.connectionId) ?? String(row.key ?? '').replace(/^skills:/, ''),
        bytes: Buffer.byteLength(markdown),
        digest,
      }
      official.push(entry)
      officialMap.set('mcp:' + skillUri, entry)
    }
  }

  const bundles: SkillBundleSummary[] = []
  const seen = new Set<string>()
  const bundleRows = safeAll(
    tx,
    `SELECT skill_id, version, scope_label, source_kind, instructions, body_sha256, revision
     FROM skill_bundles WHERE review_state='active'
     ORDER BY scope_label, skill_id, version DESC LIMIT 64`,
  )
  if (bundleRows.length) sources.push('skill_bundles')
  for (const row of bundleRows) {
    const skillId = String(row.skill_id ?? '')
    if (!skillId || seen.has(skillId)) continue
    seen.add(skillId)
    const instructions = typeof row.instructions === 'string' ? row.instructions : ''
    const extendsMatch = /^extends:\s*(mcp:skill:\/\/\S+)/m.exec(instructions)
    const extendsRef = extendsMatch ? extendsMatch[1]! : null
    const upstreamDigest = /^upstream_digest:\s*(\w+)/m.exec(instructions)?.[1] ?? null
    let overlayDrifted: boolean | null = null
    if (extendsRef) {
      const upstream = officialMap.get(extendsRef)
      if (!upstream) overlayDrifted = true
      else if (upstreamDigest) overlayDrifted = upstreamDigest !== upstream.digest
      else overlayDrifted = false
    }
    const firstLine = instructions.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('extends:') && !line.startsWith('upstream_digest:'))
    bundles.push({
      skillId,
      version: Number(row.version ?? 0),
      scopeLabel: String(row.scope_label ?? 'global'),
      sourceKind: String(row.source_kind ?? ''),
      summary: concise(firstLine ?? instructions, 120) ?? '',
      extendsRef,
      overlayDrifted,
    })
  }

  const activeDomain = skillDomainKey(domain)
  if (!activeDomain) return { bundles, official }
  const matcher = SKILL_DOMAIN_MATCHERS[activeDomain]

  const rankBundle = (b: SkillBundleSummary): number => {
    const scope = b.scopeLabel.toLowerCase()
    if (scope === activeDomain || (activeDomain === 'configuration' && scope === 'config') || (activeDomain === 'config' && scope === 'configuration')) return 3
    const text = `${b.skillId} ${b.summary}`
    if (matcher?.test(text)) return 2
    if (scope === 'global' && !matchesAnyOtherDomain(text, activeDomain)) return 1
    return 0
  }
  const filteredBundles = bundles
    .map((b) => ({ b, score: rankBundle(b) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.b.skillId.localeCompare(b.b.skillId))
    .map(({ b }) => b)

  const rankOfficial = (o: McpOfficialSkillSummary): number => {
    const text = `${o.skillUri} ${o.title} ${o.description ?? ''}`
    if (matcher?.test(text)) return 3
    if (!matchesAnyOtherDomain(text, activeDomain)) return 1
    return 0
  }
  const filteredOfficial = official
    .map((o) => ({ o, score: rankOfficial(o) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.o.skillUri.localeCompare(b.o.skillUri))
    .map(({ o }) => o)

  return { bundles: filteredBundles, official: filteredOfficial }
}

/**
 * V2 §4 Unified WorkingContext assembly:
 * A) persistent Worker archive, B) live 1–2 hop UModel subgraph,
 * C) Domain capability inventory, D) active Skills / MCP official overlays.
 * Token-budgeted promptBlock + auditable ContextManifest.
 */
export function assembleWorkingContext(
  store: Pick<OpsStore, 'readTx'>,
  input: WorkingContextInput,
  now: () => number = () => Date.now(),
): AssembledWorkingContext {
  const limit = Math.max(1, Math.min(40, input.limit ?? 12))
  const explicitRefs = [...new Set((input.targetRefs ?? []).map((r) => r.trim()).filter(Boolean))]
  const tokenBudget = Math.max(
    128,
    Math.min(8000, Number.isFinite(input.tokenBudget) ? Math.floor(input.tokenBudget!) : 1500),
  )

  return store.readTx((tx) => {
    const sources: string[] = []
    const addSource = (name: string) => {
      if (!sources.includes(name)) sources.push(name)
    }
    let truncated = false

    const derivedRefs = explicitRefs.length ? [] : deriveTaskAnchors(tx, input)
    const requestedRefs = explicitRefs.length ? explicitRefs : derivedRefs

    // Resolve explicit nickname/serial object references against the alias table.
    const aliasResolvedRefs = requestedRefs.length
      ? safeAll(
          tx,
          `SELECT DISTINCT object_ref FROM discovery_identity_aliases WHERE alias_value IN (${ph(requestedRefs.length)})`,
          ...requestedRefs,
        )
          .map((row) => String(row.object_ref ?? ''))
          .filter(Boolean)
      : []
    const seedLookup = [...new Set([...requestedRefs, ...aliasResolvedRefs])]

    // 1. Initial anchored assets, then 1–2 hop topology expansion.
    let initialRows: Array<Record<string, unknown>> = []
    if (seedLookup.length) {
      initialRows = safeAll(
        tx,
        `SELECT * FROM ops_assets WHERE object_ref IN (${ph(seedLookup.length)}) OR display_name IN (${ph(seedLookup.length)})
         ORDER BY updated_at DESC, object_ref LIMIT ?`,
        ...seedLookup,
        ...seedLookup,
        limit,
      )
    } else {
      initialRows = safeAll(tx, 'SELECT * FROM ops_assets ORDER BY updated_at DESC LIMIT ?', limit)
    }
    // Keep anchored object_ref order stable and prioritized.
    const seedOrder = new Map<string, number>()
    ;[...seedLookup, ...requestedRefs].forEach((ref, index) => {
      if (ref && !seedOrder.has(ref)) seedOrder.set(ref, index)
    })
    initialRows.sort((a, b) => {
      const ar = String(a.object_ref ?? '')
      const br = String(b.object_ref ?? '')
      const as = seedOrder.get(ar) ?? seedOrder.get(String(a.display_name ?? '')) ?? 999
      const bs = seedOrder.get(br) ?? seedOrder.get(String(b.display_name ?? '')) ?? 999
      if (as !== bs) return as - bs
      return Number(b.updated_at ?? 0) - Number(a.updated_at ?? 0)
    })

    const assetByRef = new Map<string, Record<string, unknown>>()
    const orderedRefs: string[] = []
    const distance = new Map<string, number>()
    const addAsset = (ref: string, row: Record<string, unknown>, dist: number) => {
      if (!ref || assetByRef.has(ref) || orderedRefs.length >= limit) return false
      assetByRef.set(ref, row)
      orderedRefs.push(ref)
      distance.set(ref, dist)
      return true
    }
    for (const row of initialRows) {
      const ref = String(row.object_ref ?? '')
      if (ref) addAsset(ref, row, 0)
    }

    const traversedRelations: TopologyEdgeSummary[] = []
    const seenRelations = new Set<string>()
    for (let hop = 0; hop < 2 && orderedRefs.length < limit; hop++) {
      const frontier = orderedRefs.filter((ref) => distance.get(ref) === hop)
      if (!frontier.length) break
      const relationRows = safeAll(
        tx,
        `SELECT relation_id, relation_category, relation_type, parent_ref, child_ref, metadata_json, revision, updated_at
         FROM asset_topology_relations
         WHERE parent_ref IN (${ph(frontier.length)}) OR child_ref IN (${ph(frontier.length)})
         ORDER BY CASE relation_type
           WHEN 'physical_parent' THEN 0 WHEN 'physical_component' THEN 1
           WHEN 'located_in' THEN 2 WHEN 'connected_to' THEN 3 ELSE 4 END,
           relation_id
         LIMIT ?`,
        ...frontier,
        ...frontier,
        Math.max(64, limit * 8),
      )
      if (relationRows.length) addSource('asset_topology_relations')
      for (const relation of relationRows) {
        const relationId = String(relation.relation_id ?? '')
        if (relationId && !seenRelations.has(relationId)) {
          seenRelations.add(relationId)
          traversedRelations.push({
            relationId,
            relationCategory: String(relation.relation_category ?? ''),
            relationType: String(relation.relation_type ?? ''),
            parentRef: String(relation.parent_ref ?? ''),
            childRef: String(relation.child_ref ?? ''),
            metadata: parseJsonObject(relation.metadata_json),
          })
        }
        for (const neighbor of [String(relation.parent_ref ?? ''), String(relation.child_ref ?? '')]) {
          if (!neighbor || distance.has(neighbor)) continue
          if (orderedRefs.length >= limit) {
            truncated = true
            continue
          }
          const row = safeAll(tx, 'SELECT * FROM ops_assets WHERE object_ref=?', neighbor)[0]
          if (row) addAsset(neighbor, row, hop + 1)
        }
      }
    }

    const umodelSubgraph: UModelAssetSummary[] = []
    for (const ref of orderedRefs) {
      const row = assetByRef.get(ref)!
      const attrs = parseJsonObject(row.attributes_json ?? row.metadata_json)
      const telemetry = inspectAssetTelemetry(tx, ref, row, attrs)
      if (telemetry.identity.mainboardSn || telemetry.identity.mainboardUuid || telemetry.identity.primaryMac) {
        const aliasExists = safeAll(tx, 'SELECT 1 AS found FROM discovery_identity_aliases WHERE object_ref=? LIMIT 1', ref)
        if (aliasExists.length) addSource('discovery_identity_aliases')
      }
      const hasObservation = safeAll(tx, 'SELECT 1 AS found FROM discovery_observations WHERE object_ref=? LIMIT 1', ref)
      if (hasObservation.length) addSource('discovery_observations')
      umodelSubgraph.push({
        objectRef: ref,
        displayName: String(row.display_name ?? ref ?? '未命名资产'),
        kind: String(row.kind ?? 'node'),
        lifecycleState: telemetry.lifecycleState,
        clusterScope:
          typeof row.cluster_scope === 'string'
            ? row.cluster_scope
            : typeof attrs?.cluster_scope === 'string'
              ? attrs.cluster_scope
              : null,
        identity: telemetry.identity,
        attributes: attrs,
        healthState: telemetry.healthState,
        healthSampledAt: telemetry.healthSampledAt,
        physicalLock: telemetry.physicalLock,
        topologyDistance: distance.get(ref) ?? 0,
      })
    }
    if (umodelSubgraph.length) addSource('ops_assets')
    const includedRefSet = new Set(orderedRefs)
    const topology = traversedRelations.filter(
      (edge) => includedRefSet.has(edge.parentRef) || includedRefSet.has(edge.childRef),
    )

    const aliasValues = orderedRefs.length
      ? safeAll(
          tx,
          `SELECT DISTINCT alias_value AS v FROM discovery_identity_aliases
           WHERE object_ref IN (${ph(orderedRefs.length)}) AND alias_kind IN ('serial','system_uuid','ethernet_mac')`,
          ...orderedRefs,
        )
          .map((row) => String(row.v ?? ''))
          .filter(Boolean)
      : []
    const resolvedRefs = [
      ...new Set([
        ...requestedRefs,
        ...umodelSubgraph.map((a) => a.objectRef).filter(Boolean),
        ...umodelSubgraph.map((a) => a.displayName).filter(Boolean),
        ...umodelSubgraph.flatMap((a) =>
          [a.identity.mainboardSn, a.identity.mainboardUuid, a.identity.primaryMac].filter(
            (x): x is string => Boolean(x),
          ),
        ),
        ...aliasValues,
      ]),
    ]
    const filterRefs = requestedRefs.length ? resolvedRefs : []

    // 2. Recent activity across local ops tables.
    const activity: RecentNodeActivityItem[] = []
    let opsCount = 0
    let transCount = 0
    let incCount = 0
    let nhcCount = 0
    let benchCount = 0
    let holdCount = 0
    let taskCount = 0

    const links =
      'SELECT o.task_id, m.object_ref AS target_ref FROM ops_operations o JOIN ops_hold_members m ON m.operation_id=o.operation_id UNION SELECT task_id, target_ref FROM benchmark_runs UNION SELECT task_id, target_ref FROM incidents UNION SELECT task_id, pod_ref FROM pod_deliveries UNION SELECT task_id, target_ref FROM serving_plans'
    function recent(source: RecentNodeActivityItem['source'], query: string, ...args: string[]) {
      const filter = filterRefs.length ? ` WHERE ref IN (${ph(filterRefs.length)})` : ''
      const rows = safeAll(
        tx,
        `SELECT * FROM (${query})${filter} ORDER BY stamp DESC LIMIT ?`,
        ...args,
        ...(filterRefs.length ? filterRefs : []),
        limit,
      )
      if (rows.length) addSource(source)
      for (const row of rows) {
        activity.push({
          source,
          id: String(row.id),
          targetRef: row.ref == null ? null : String(row.ref),
          summary: concise(row.summary, 240) ?? String(row.summary ?? ''),
          status: row.state == null ? null : String(row.state),
          timestamp: Number(row.stamp ?? 0),
        })
      }
      return rows
    }
    const observations = recent(
      'config_observations',
      'SELECT observation_id AS id, object_ref AS ref, source AS summary, state, sampled_at AS stamp FROM config_observations',
    )
    opsCount = recent(
      'ops_operations',
      `SELECT DISTINCT o.operation_id AS id, coalesce(m.object_ref, l.target_ref) AS ref, kind AS summary,
              effect_state AS state, updated_at AS stamp
       FROM ops_operations o
       LEFT JOIN ops_hold_members m ON m.operation_id=o.operation_id
       LEFT JOIN (${links}) l ON o.task_id=l.task_id`,
    ).length
    transCount = recent(
      'asset_transitions',
      'SELECT transition_id AS id, object_ref AS ref, lifecycle_state AS summary, health AS state, sampled_at AS stamp FROM asset_transitions',
    ).length
    incCount = recent(
      'incidents',
      "SELECT incident_id AS id, target_ref AS ref, '故障单' AS summary, status AS state, updated_at AS stamp FROM incidents",
    ).length
    nhcCount = recent(
      'nhc_observations',
      "SELECT evidence_id AS id, target_ref AS ref, 'NHC' AS summary, health AS state, checked_at AS stamp FROM nhc_evidences",
    ).length
    benchCount = recent(
      'benchmark_runs',
      'SELECT run_id AS id, target_ref AS ref, profile_id AS summary, NULL AS state, updated_at AS stamp FROM benchmark_runs',
    ).length
    holdCount = recent(
      'physical_holds',
      `SELECT hold_id AS id, object_ref AS ref, holder_kind AS summary,
              CASE WHEN released_at IS NULL THEN 'active' ELSE 'released' END AS state,
              coalesce(released_at, acquired_at) AS stamp
       FROM physical_holds`,
    ).length
    const textMatchers = [
      ...new Set([
        ...requestedRefs,
        ...umodelSubgraph.map((a) => a.objectRef).filter(Boolean),
        ...umodelSubgraph.map((a) => a.displayName).filter(Boolean),
      ]),
    ].filter((s) => s.length >= 2)
    const taskQuery =
      `SELECT DISTINCT t.id, coalesce(l.target_ref, ?) AS ref, t.title AS summary, t.status AS state, t.updated_at AS stamp
       FROM tasks t LEFT JOIN (${links}) l ON t.id=l.task_id
       WHERE t.session_id=?` +
      (textMatchers.length
        ? ` AND (l.target_ref IN (${ph(resolvedRefs.length)}) OR ${textMatchers
            .map(
              () =>
                "(instr(lower(coalesce(t.title,'')||' '||coalesce(t.requirements,'')), lower(?))>0 OR EXISTS(SELECT 1 FROM task_flow_nodes fn WHERE fn.task_id=t.id AND instr(lower(coalesce(fn.title,'')||' '||coalesce(fn.objective,'')||' '||coalesce(fn.target_outcome_json,'')), lower(?))>0))",
            )
            .join(' OR ')})`
        : '')
    const taskArgs: string[] = [
      umodelSubgraph[0]?.objectRef ?? requestedRefs[0] ?? '',
      input.sessionId,
      ...(textMatchers.length ? [...resolvedRefs, ...textMatchers.flatMap((m) => [m, m])] : []),
    ]
    const taskRows = safeAll(tx, taskQuery + ' ORDER BY stamp DESC LIMIT ?', ...taskArgs, limit)
    if (taskRows.length) addSource('tasks')
    for (const row of taskRows) {
      activity.push({
        source: 'tasks',
        id: String(row.id),
        targetRef: row.ref == null || row.ref === '' ? null : String(row.ref),
        summary: concise(row.summary, 240) ?? String(row.summary ?? ''),
        status: row.state == null ? null : String(row.state),
        timestamp: Number(row.stamp ?? 0),
      })
    }
    taskCount = taskRows.length

    // 3. Material A: persistent Worker archive (tasks/revisions/flow/outputs/inputs/checkpoints/calls).
    const archive = buildWorkerArchive(tx, input, resolvedRefs, sources)
    if (archive?.toolCalls.length) {
      for (const call of archive.toolCalls) {
        activity.push({
          source: 'mcp_connection_calls',
          id: call.callId,
          targetRef: call.targetRef,
          summary: concise(
            `tool=${call.publicName ?? call.toolName} status=${call.status}${call.receiptPreview ? ` 回执=${call.receiptPreview}` : ''}`,
            260,
          ) ?? '',
          status: call.status,
          timestamp: call.createdAt,
          pairedReceipt: call.status === 'ok' || call.status === 'succeeded',
        })
      }
    }

    // 4. Material C: Domain capability inventory.
    const capabilities = input.domain ? buildCapabilities(tx, input.domain, sources) : null

    // 5. Material D: active Skill bundles + MCP official read-only skills (domain-filtered).
    const skills = buildSkills(tx, sources, input.domain)

    activity.sort((a, b) => b.timestamp - a.timestamp)
    const activityCap = limit * 2
    if (activity.length > activityCap) truncated = true
    const activityCandidates = activity.slice(0, activityCap)

    // 6. Budgeted promptBlock assembly. Target assets and paired tool receipts have priority.
    const budgetChars = Math.max(240, tokenBudget * 3)
    const lines: string[] = []
    let used = 0

    function appendSection(header: string, bodyLines: string[], mandatoryFirst = false): string[] {
      if (!bodyLines.length) return []
      const accepted: string[] = []
      let headerAdded = false
      for (const line of bodyLines) {
        const need = (headerAdded ? 0 : header.length + 1) + line.length + 1
        if (used + need <= budgetChars) {
          if (!headerAdded) {
            lines.push(header)
            used += header.length + 1
            headerAdded = true
          }
          lines.push(line)
          used += line.length + 1
          accepted.push(line)
        } else {
          truncated = true
          if (mandatoryFirst && accepted.length === 0 && lines.length === 0 && budgetChars > 16) {
            const headerCost = header.length + 1
            const room = Math.max(0, budgetChars - headerCost - 1)
            if (room >= 8) {
              lines.push(header)
              used += headerCost
              const cut = line.slice(0, room)
              lines.push(cut)
              used += cut.length + 1
              accepted.push(cut)
            } else {
              const cut = line.slice(0, Math.max(0, budgetChars - 1))
              if (cut) {
                lines.push(cut)
                used += cut.length + 1
                accepted.push(cut)
              }
            }
          }
          break
        }
      }
      return accepted
    }

    const recentConclusions = readRecentSessionTaskConclusions(tx, input.sessionId, input.taskId, 5)
    if (recentConclusions.length) addSource('run_results')
    const isFallbackAssets = seedLookup.length === 0
    const assetSectionHeader = isFallbackAssets
      ? '【本地资产子图（未指定目标时的近期台账参考，非显式目标范围）】'
      : '【本地资产子图】'
    const conclusionSectionHeader = '【同会话近期任务结论（只读背景）】'

    const assetLines = umodelSubgraph.map((a) => {
      const idBits = [
        a.identity.mainboardSn && `SN=${a.identity.mainboardSn}`,
        a.identity.mainboardUuid && `UUID=${a.identity.mainboardUuid}`,
        a.identity.primaryMac && `MAC=${a.identity.primaryMac}`,
      ]
        .filter(Boolean)
        .join(', ')
      const health = `健康=${a.healthState}${a.healthSampledAt != null ? `@${a.healthSampledAt}` : ''}`
      const lock = a.physicalLock
        ? `物理锁=${a.physicalLock.holderKind}:${a.physicalLock.holdId}`
        : '物理锁=无'
      const dist = a.topologyDistance > 0 ? ` 距离=${a.topologyDistance}` : ''
      return concise(
        `- ${a.displayName} (${a.objectRef}) [${a.kind}/${a.lifecycleState}]${a.clusterScope ? ` 集群=${a.clusterScope}` : ''}${idBits ? ` {${idBits}}` : ''} ${health} ${lock}${dist}`,
        420,
      )!
    })
    if (isFallbackAssets) {
      const totalRow = safeAll(tx, "SELECT kind, count(*) AS cnt FROM ops_assets WHERE kind IN ('node','pod','switch','accelerator') GROUP BY kind")
      const totalNodes = Number(totalRow.find((r) => String(r.kind) === 'node')?.cnt ?? 0)
      const podRows = safeAll(
        tx,
        `SELECT p.display_name AS pod, count(*) AS cnt FROM asset_topology_relations r
         JOIN ops_assets p ON p.object_ref=r.parent_ref AND p.kind='pod'
         JOIN ops_assets n ON n.object_ref=r.child_ref AND n.kind='node'
         WHERE r.relation_category='membership' GROUP BY p.display_name ORDER BY p.display_name`,
      )
      const podText = podRows.length ? `（${podRows.map((r) => `${String(r.pod)}: ${Number(r.cnt)}`).join('、')}）` : ''
      const summaryLine = totalNodes > assetLines.length
        ? [`- 台账总计：节点 ${totalNodes} 台${podText}，以下仅展示最近 ${assetLines.length} 条采样（如需全量请查平台工具/台账）。`]
        : totalNodes > 0 && podRows.length
          ? [`- 台账总计：节点 ${totalNodes} 台${podText}。`]
          : []
      if (recentConclusions.length) appendSection(conclusionSectionHeader, recentConclusions, true)
      appendSection(assetSectionHeader, [...summaryLine, ...assetLines], !recentConclusions.length)
    } else {
      appendSection(assetSectionHeader, assetLines, true)
    }

    const topologyLines = topology.slice(0, limit * 2).map((edge) =>
      concise(`- ${edge.parentRef} -[${edge.relationCategory}/${edge.relationType}]-> ${edge.childRef}`, 260)!,
    )
    appendSection('【资产拓扑 1–2 跳】', topologyLines)

    if (archive) {
      const archiveLines: string[] = []
      if (archive.task) {
        archiveLines.push(
          concise(
            `- 任务 ${archive.task.id} 标题=${archive.task.title || '未命名'} 类型=${archive.task.taskKind} 状态=${archive.task.status}/${archive.task.statusReason} 控制=${archive.task.controlIntent} 修订=${archive.task.revision}/${archive.task.controlRevision} 合同修订=${archive.task.contractRevision} 要求bytes=${archive.task.requirementsBytes} 要求sha256=${archive.task.requirementsSha256.slice(0, 16)}…`,
            420,
          )!,
        )
      }
      if (archive.contract) {
        archiveLines.push(
          concise(
            `- 合同 revision=${archive.contract.revision} canonical=${archive.contract.canonicalVersion} digest=${archive.contract.contentDigest.slice(0, 16)}… 范围=${archive.contract.scopeLabel ?? 'global'} 材料数=${archive.contract.materialsCount}${archive.contract.objectRefs.length ? ` 对象=${archive.contract.objectRefs.join(',')}` : ''}`,
            420,
          )!,
        )
      }
      if (archive.flowId) archiveLines.push(concise(`- TaskFlow flowId=${archive.flowId}`, 220)!)
      for (const node of archive.upstreamOutputs.slice(0, 12)) {
        archiveLines.push(
          concise(
            `- 上游节点 ${node.nodeKey} task=${node.taskId ?? '无'} 状态=${node.status} 域=${node.domain ?? '未知'} 产出=${node.outputRef}`,
            360,
          )!,
        )
      }
      archiveLines.push(
        concise(
          `- 新输入水位 watermark=${String(archive.newInputs.watermark ?? '无')} 当前=${archive.newInputs.currentWatermark} 总数=${archive.newInputs.total} 新增=${archive.newInputs.newCount} own=${archive.newInputs.own} context=${archive.newInputs.context}${archive.newInputs.latestInputId ? ` 最新=${archive.newInputs.latestInputId}` : ''}`,
          360,
        )!,
      )
      for (const call of archive.toolCalls.slice(0, 8)) {
        archiveLines.push(
          concise(
            `- 工具回执 call=${call.callId} tool=${call.publicName ?? call.toolName} 状态=${call.status}${call.truncated ? ' 已截断' : ''}${call.targetRef ? ` 目标=${call.targetRef}` : ''}${call.receiptPreview ? ` 回执=${call.receiptPreview}` : ''}`,
            360,
          )!,
        )
      }
      for (const checkpoint of archive.checkpoints.slice(0, 6)) {
        archiveLines.push(
          concise(
            `- 检查点 ${checkpoint.checkpointId} 时间=${checkpoint.createdAt}${checkpoint.summary ? ` 摘要=${checkpoint.summary}` : ''}`,
            300,
          )!,
        )
      }
      appendSection('【Worker 持久档案袋】', archiveLines)
    }
    if (!isFallbackAssets && recentConclusions.length) {
      appendSection(conclusionSectionHeader, recentConclusions)
    }

    if (capabilities) {
      const capabilityLines = [
        concise(
          `- 域=${capabilities.domain} 可用工具=${capabilities.total} 已授权=${capabilities.authorized} 只读=${capabilities.readOnly} shared_base=${capabilities.sharedBase}`,
          280,
        )!,
        ...capabilities.tools.slice(0, 16).map((tool) =>
          concise(
            `- ${tool.connectionName}:${tool.toolName} [${tool.readOnly ? '只读' : tool.authorized ? '已授权' : '未授权'}${tool.sharedBase ? '/shared_base' : ''}/${tool.domainTag}]`,
            240,
          )!,
        ),
      ]
      appendSection('【Domain 能力工具清单】', capabilityLines)
    }

    if (skills.bundles.length || skills.official.length) {
      const skillLines = [
        ...skills.bundles.slice(0, 12).map((bundle) =>
          concise(
            `- 本地 Skill ${bundle.skillId}@${bundle.version} [${bundle.scopeLabel}/${bundle.sourceKind}]${bundle.extendsRef ? ` extends=${bundle.extendsRef}${bundle.overlayDrifted === true ? ' 上游已漂移' : ''}` : ''}${bundle.summary ? ` — ${bundle.summary}` : ''}`,
            320,
          )!,
        ),
        ...skills.official.slice(0, 12).map((official) =>
          concise(
            `- MCP 官方只读 Skill ${official.skillUri} 标题=${official.title}${official.description ? ` — ${official.description}` : ''} 连接=${official.connectionId} bytes=${official.bytes} digest=${official.digest.slice(0, 12)}…`,
            320,
          )!,
        ),
      ]
      appendSection('【生效 Skill / Overlay】', skillLines)
    }

    // Activity selection: keep target assets' activity + paired receipts first, trim oldest turns.
    const targetPriorityRefs = new Set([
      ...requestedRefs,
      ...umodelSubgraph.filter((asset) => asset.topologyDistance === 0).map((asset) => asset.objectRef),
    ])
    const activityHeader = '【近期节点活动】'
    const activityLine = (item: RecentNodeActivityItem) =>
      concise(
        `- [${item.source}] ${item.summary}${item.targetRef ? ` (${item.targetRef})` : ''}${item.status ? ` => ${item.status}` : ''}`,
        280,
      )!
    const priorityScore = (item: RecentNodeActivityItem) => {
      if (item.source === 'mcp_connection_calls' || item.pairedReceipt) return 3
      if (item.targetRef && targetPriorityRefs.has(item.targetRef)) return 2
      if (item.targetRef && resolvedRefs.includes(item.targetRef)) return 1
      return 0
    }
    const selectedActivity: RecentNodeActivityItem[] = []
    if (activityCandidates.length) {
      const headerCost = activityHeader.length + 1
      const ranked = [...activityCandidates].sort(
        (a, b) => priorityScore(b) - priorityScore(a) || b.timestamp - a.timestamp,
      )
      let activityUsed = 0
      for (const item of ranked) {
        const line = activityLine(item)
        const cost = line.length + 1
        const extraHeader = selectedActivity.length === 0 ? headerCost : 0
        if (used + activityUsed + extraHeader + cost <= budgetChars) {
          selectedActivity.push(item)
          activityUsed += cost
        } else {
          truncated = true
        }
      }
      if (selectedActivity.length) {
        selectedActivity.sort((a, b) => b.timestamp - a.timestamp)
        lines.push(activityHeader)
        used += headerCost
        for (const item of selectedActivity) {
          const line = activityLine(item)
          lines.push(line)
          used += line.length + 1
        }
      }
    }
    const recentNodeActivity = selectedActivity

    const promptBlock = lines.join('\n')

    const manifest: WorkingContextManifest = {
      assembledAt: now(),
      sessionId: input.sessionId,
      taskId: input.taskId ?? null,
      flowId: archive?.flowId ?? input.flowId ?? null,
      clusterScope: input.clusterScope ?? null,
      domain: input.domain ?? null,
      targetRefs: resolvedRefs,
      counts: {
        assets: umodelSubgraph.length,
        observations: observations.length,
        operations: opsCount,
        transitions: transCount,
        incidents: incCount,
        nhc: nhcCount,
        benchmarks: benchCount,
        holds: holdCount,
        tasks: taskCount,
        toolCalls: archive?.toolCalls.length ?? 0,
        checkpoints: archive?.checkpoints.length ?? 0,
        inputs: archive?.newInputs.total ?? 0,
        upstreamOutputs: archive?.upstreamOutputs.length ?? 0,
        skills: skills.bundles.length + skills.official.length,
        domainTools: capabilities?.total ?? 0,
      },
      sources,
      tokenBudgetEstimate: Math.ceil(promptBlock.length / 3),
      tokenBudget,
      truncated,
      archive,
      capabilities,
      skills,
      topology,
    }

    return {
      umodelSubgraph,
      recentNodeActivity,
      manifest,
      promptBlock,
      archive,
      capabilities,
      skills,
    }
  })
}
