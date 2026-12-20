import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { OpsStore } from '@cluskit/plugin-ops-store'

type Tx = Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export type BenchmarkVerification = 'auto_verifiable' | 'manual_verifiable' | 'unwired'
export interface BenchmarkPreflightIntent {
  targetRef: string
  scope: 'node' | 'pod'
  targets: { objectRef: string; deviceRefs: string[] }[]
  nodeCount: number
  deviceCount: number
  concurrency: number
  verification: BenchmarkVerification
  parserVersion: string
}
export interface BenchmarkAdapterCapacity {
  providerId: string
  revision: number
  available: boolean
  maxNodes: number
  maxDevices: number
  maxConcurrentOperations: number
  maxParallelism: number
  observationMaxAgeMs?: number
}
export interface PhysicalTarget { objectRef: string; physicalKey: string }
export interface FrozenBenchmarkTarget extends PhysicalTarget {
  address: string
  observationId: string
  sampledAt: number
  devices: (PhysicalTarget & { index: number })[]
}
export interface FrozenBenchmarkPreflight {
  intent: BenchmarkPreflightIntent
  providerId: string
  providerRevision: number
  topologyRevision: number
  inventoryDigest: string
  targets: FrozenBenchmarkTarget[]
}
export interface BenchmarkPlanItem {
  id: string
  dependsOn: readonly string[]
  mandatory: boolean
  verification: BenchmarkVerification
  parserVersion: string
}
export class BenchmarkPreflightError extends Error {
  constructor(public readonly code: string, public readonly objectRef?: string) {
    super(code)
    this.name = 'BenchmarkPreflightError'
  }
}
const fail = (code: string, ref?: string): never => { throw new BenchmarkPreflightError(code, ref) }
const day = 86_400_000
const validIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:@/+\-]{0,249}$/u.test(value)
const validBound = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max
const validVerification = (value: unknown): value is BenchmarkVerification =>
  value === 'auto_verifiable' || value === 'manual_verifiable' || value === 'unwired'
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Stable insertion-order topological expansion; no required, manual, or unwired item is silently discarded. */
export function expandBenchmarkPlan<T extends BenchmarkPlanItem>(specs: readonly T[], parsers?: ReadonlySet<string>): T[] {
  if (!Array.isArray(specs) || specs.length === 0 || specs.length > 4096) fail('invalid_benchmark_plan')
  const indexed = new Map<string, T>()
  const dependents = new Map<string, string[]>()
  const indegree = new Map<string, number>()
  for (const spec of specs) {
    if (!spec || !validIdentifier(spec.id) || indexed.has(spec.id) || typeof spec.mandatory !== 'boolean'
      || !validVerification(spec.verification) || !validIdentifier(spec.parserVersion)
      || !Array.isArray(spec.dependsOn) || spec.dependsOn.length > specs.length) fail('invalid_benchmark_plan')
    if (spec.verification === 'auto_verifiable' && parsers && !parsers.has(spec.parserVersion)) fail('parser_unavailable', spec.id)
    indexed.set(spec.id, spec)
  }
  for (const spec of specs) {
    if (new Set(spec.dependsOn).size !== spec.dependsOn.length) fail('duplicate_benchmark_dependency', spec.id)
    indegree.set(spec.id, spec.dependsOn.length)
    for (const source of spec.dependsOn) {
      if (!indexed.has(source)) fail('missing_benchmark_dependency', spec.id)
      const targets = dependents.get(source) ?? []
      targets.push(spec.id)
      dependents.set(source, targets)
    }
  }
  const ready = specs.filter(s => indegree.get(s.id) === 0).map(s => s.id)
  for (let i = 0; i < ready.length; i++) for (const id of dependents.get(ready[i]!) ?? []) {
    const waiting = indegree.get(id)! - 1
    indegree.set(id, waiting)
    if (waiting === 0) ready.push(id)
  }
  if (ready.length !== specs.length) fail('benchmark_dependency_cycle')
  return ready.map(id => indexed.get(id)!)
}

function intentShape(value: BenchmarkPreflightIntent): BenchmarkPreflightIntent {
  if (!value || !validIdentifier(value.targetRef) || !['node', 'pod'].includes(value.scope)
    || !validIdentifier(value.parserVersion) || !validVerification(value.verification)
    || !validBound(value.nodeCount, 1, 4096) || !validBound(value.deviceCount, 0, 65_536)
    || !validBound(value.concurrency, 1, value.nodeCount) || !Array.isArray(value.targets)
    || value.targets.length !== value.nodeCount) fail('benchmark_exact_scope_required')
  const selected = new Set<string>()
  let cards = 0
  const targets = value.targets.map(t => {
    if (!t || !validIdentifier(t.objectRef) || selected.has(t.objectRef) || !Array.isArray(t.deviceRefs)
      || t.deviceRefs.length > 4096) fail('benchmark_exact_scope_required')
    selected.add(t.objectRef)
    const deviceRefs = t.deviceRefs.map(ref => {
      if (!validIdentifier(ref) || selected.has(ref)) fail('benchmark_exact_scope_required')
      selected.add(ref)
      return ref
    })
    cards += deviceRefs.length
    return { objectRef: t.objectRef, deviceRefs }
  })
  if (cards !== value.deviceCount || (value.scope === 'node' && (value.nodeCount !== 1 || targets[0]?.objectRef !== value.targetRef))) {
    fail('benchmark_exact_scope_required')
  }
  return {
    targetRef: value.targetRef, scope: value.scope, targets, nodeCount: value.nodeCount, deviceCount: value.deviceCount,
    concurrency: value.concurrency, verification: value.verification, parserVersion: value.parserVersion,
  }
}

function capacity(value: BenchmarkAdapterCapacity) {
  if (!value || value.available !== true || !validIdentifier(value.providerId) || !validBound(value.revision, 1, Number.MAX_SAFE_INTEGER)
    || !validBound(value.maxNodes, 1, 4096) || !validBound(value.maxDevices, 0, 65_536)
    || !validBound(value.maxConcurrentOperations, 1, 4096) || !validBound(value.maxParallelism, 1, 4096)
    || (value.observationMaxAgeMs !== undefined && !validBound(value.observationMaxAgeMs, 1, day))) fail('benchmark_adapter_unavailable')
  return { providerId: value.providerId, revision: value.revision, maxNodes: value.maxNodes, maxDevices: value.maxDevices,
    maxConcurrentOperations: value.maxConcurrentOperations, maxParallelism: value.maxParallelism,
    observationMaxAgeMs: value.observationMaxAgeMs ?? day }
}

interface Asset {
  objectRef: string
  kind: string
  physicalKey: string | null
  lifecycle: string
  revision: number
}
interface Member {
  relationId: string
  parentRef: string
  childRef: string
  type: string
  revision: number
  updatedAt: number
  metadata: Record<string, unknown> | null
}
interface Observation {
  id: string
  objectRef: string | null
  sampledAt: number
  address: string | null
  serial: string | null
  uuid: string | null
  macs: string[]
  health: string | null
}
const unavailable = new Set(['pending_admission', 'pending_review', 'pending_identity', 'maintenance', 'retired'])
const toToken = (v: unknown) => typeof v === 'string' ? v : null
const mapOf = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
const parse = (v: unknown) => { try { return mapOf(JSON.parse(String(v))) } catch { return null } }
function endpoint(v: unknown) {
  if (typeof v !== 'string' || v.includes('%')) return null
  if (isIP(v) === 4) {
    const first = Number(v.split('.')[0])
    return first === 0 || first === 127 || first >= 224 || v.startsWith('169.254.') ? null : v
  }
  if (isIP(v) !== 6) return null
  const addr = new URL('http://['+v+']/').hostname.slice(1, -1)
  // A provider receives bare literal addresses. Exclude unscoped link-local,
  // IPv4-mapped, localhost, multicast and wildcard; these are not stable targets.
  return /^(?:ff|fe[89ab]|::ffff:)/u.test(addr) || addr === '::' || addr === '::1' ? null : addr
}
const pushIndex = <K, V>(index: Map<K, V[]>, key: K, value: V) => {
  const values = index.get(key)
  if (values) values.push(value)
  else index.set(key, [value])
}
function getAssets(tx: Tx) {
  return new Map(tx.prepare('SELECT object_ref, kind, physical_key, lifecycle_state, revision FROM ops_assets').all().map(r => {
    const objectRef = String(r.object_ref)
    const a: Asset = { objectRef, kind: String(r.kind), physicalKey: toToken(r.physical_key),
      lifecycle: String(r.lifecycle_state), revision: Number(r.revision) }
    return [objectRef, a]
  }))
}
function membershipGraph(tx: Tx, assets: Map<string, Asset>) {
  const parents = new Map<string, Member[]>(), children = new Map<string, Member[]>()
  const cardIdentities = new Map<string, string[]>()
  for (const row of tx.prepare("SELECT * FROM asset_topology_relations WHERE relation_category='membership' ORDER BY relation_id").all()) {
    const relation: Member = { relationId: String(row.relation_id), parentRef: String(row.parent_ref), childRef: String(row.child_ref),
      type: String(row.relation_type), revision: Number(row.revision), updatedAt: Number(row.updated_at), metadata: parse(row.metadata_json) }
    pushIndex(parents, relation.childRef, relation)
    pushIndex(children, relation.parentRef, relation)
    const cardIdentity = relation.metadata?.deviceIdentity
    if (assets.get(relation.childRef)?.kind === 'accelerator' && typeof cardIdentity === 'string') {
      pushIndex(cardIdentities, cardIdentity, relation.childRef)
    }
  }
  function chain(ref: string): Member[] {
    const visited = new Set<string>(), edges: Member[] = []
    let part: string = ref
    for (;;) {
      if (visited.has(part) || (parents.get(part)?.length ?? 0) > 1) fail('benchmark_topology_unknown', ref)
      visited.add(part)
      const edge = parents.get(part)?.[0]
      if (!edge) return edges
      const parent = assets.get(edge.parentRef), child = assets.get(edge.childRef)
      const valid = parent && child && (
        parent.kind === 'cluster' && edge.type === 'physical_parent' && ['cluster', 'pod', 'node', 'switch'].includes(child.kind)
        || parent.kind === 'pod' && ['physical_parent', 'physical_component'].includes(edge.type) && ['node', 'switch'].includes(child.kind)
        || parent.kind === 'node' && child.kind === 'accelerator' && edge.type === 'physical_component'
      )
      if (!valid) fail('benchmark_topology_unknown', ref)
      edges.push(edge)
      part = edge.parentRef
    }
  }
  return { chain, children, cardIdentities }
}
function observations(tx: Tx, notBefore: number, now: number) {
  const byRef = new Map<string, Observation[]>(), byAddress = new Map<string, Observation[]>()
  for (const row of tx.prepare(`SELECT observation_id,object_ref,sampled_at,payload_json,health FROM discovery_observations
    WHERE channel='inband_ssh' AND sampled_at>=? AND sampled_at<=? ORDER BY sampled_at DESC,observation_id`).all(notBefore, now)) {
    const body = parse(row.payload_json)
    const sampledAt = Number(row.sampled_at)
    const o: Observation = { id: String(row.observation_id), objectRef: toToken(row.object_ref), sampledAt, address: endpoint(body?.address),
      serial: toToken(body?.serial), uuid: toToken(body?.uuid), health: toToken(row.health),
      macs: Array.isArray(body?.macs) ? body.macs.filter((v): v is string => typeof v === 'string') : [] }
    if (o.objectRef) pushIndex(byRef, o.objectRef, o)
    if (o.address) pushIndex(byAddress, o.address, o)
  }
  return { byRef, byAddress }
}
function freshNode(tx: Tx, objectRef: string, obs: ReturnType<typeof observations>, drift: number,allowUnhealthy=false) {
  const aliases = tx.prepare(`SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=? AND
    (alias_kind='serial' OR (alias_kind IN ('system_uuid','ethernet_mac') AND paired=1)) ORDER BY alias_kind,alias_value`).all(objectRef)
  if (aliases.length === 0) fail('benchmark_identity_unverified', objectRef)
  const serials = new Set(aliases.filter(a => a.alias_kind === 'serial').map(a => a.alias_value))
  const uuids = new Set(aliases.filter(a => a.alias_kind === 'system_uuid').map(a => a.alias_value))
  const macs = new Set(aliases.filter(a => a.alias_kind === 'ethernet_mac').map(a => a.alias_value))
  const proves = (o: Observation) => {
    if (o.serial && serials.size && !serials.has(o.serial) || o.uuid && uuids.size && !uuids.has(o.uuid)) return false
    return (o.serial !== null && serials.has(o.serial)) || (o.uuid !== null && uuids.has(o.uuid))
      || o.macs.some(value => macs.has(value))
  }
  const latest = obs.byRef.get(objectRef)?.[0]
  if (!latest || latest.sampledAt <= drift || !latest.address) return fail('benchmark_management_endpoint_unverified', objectRef)
  if (!proves(latest)) fail('benchmark_identity_unverified', objectRef)
  if (latest.health === 'unhealthy'&&!allowUnhealthy) fail('benchmark_target_unavailable', objectRef)
  const ambiguous = obs.byRef.get(objectRef)?.some(o => o.sampledAt === latest.sampledAt && (o.address !== latest.address || !proves(o)))
    || obs.byAddress.get(latest.address)?.some(o => (o.objectRef !== null && o.objectRef !== objectRef)
      || (o.sampledAt >= latest.sampledAt && (!proves(o) || o.health === 'unhealthy'&&!allowUnhealthy)))
  if (ambiguous) fail('benchmark_management_endpoint_conflict', objectRef)
  return { observation: {...latest, address:latest.address}, identityDigest: digest(aliases) }
}

/** Identity evidence for human-reviewed maintenance Actions. Unhealthy is a
 * fact to repair, not permission to weaken identity or endpoint correlation. */
export function actionTargetEvidence(tx:Tx,objectRef:string,now:number,maxAge=day){
 const rows=tx.prepare('SELECT object_ref,kind,physical_key,lifecycle_state,revision FROM ops_assets ORDER BY object_ref').all()
 const assets=new Map(rows.map(row=>[String(row.object_ref),{objectRef:String(row.object_ref),kind:String(row.kind),
  physicalKey:toToken(row.physical_key),lifecycle:String(row.lifecycle_state),revision:Number(row.revision)}]))
 const asset=assets.get(objectRef)
 if(!asset||!['node','switch','accelerator'].includes(asset.kind)||!asset.physicalKey||['pending_admission','pending_review','pending_identity','retired'].includes(asset.lifecycle))return fail('action_target_not_admitted',objectRef)
 const graph=membershipGraph(tx,assets),chain=graph.chain(objectRef)
 let source=objectRef
 if(asset.kind==='accelerator'){
  const edge=chain[0],identity=edge?.metadata?.deviceIdentity
  if(!edge||assets.get(edge.parentRef)?.kind!=='node'||typeof identity!=='string'||!identity||graph.cardIdentities.get(identity)?.length!==1)return fail('action_device_identity_unverified',objectRef)
  source=edge.parentRef
 }
 const drift=Number(tx.prepare('SELECT max(observed_at) at FROM asset_drift_events WHERE object_ref IN (?,?)').get(objectRef,source)?.at??-1)
 const proof=freshNode(tx,source,observations(tx,now-maxAge,now),drift,true)
 return {asset,sourceObjectRef:source,identityDigest:proof.identityDigest,address:proof.observation.address,
  observationId:proof.observation.id,sampledAt:proof.observation.sampledAt,
  membership:chain.map(edge=>({relationId:edge.relationId,parentRef:edge.parentRef,childRef:edge.childRef,revision:edge.revision})),drift}
}

function verifiedOwnHolds(tx: Tx, operationId: string, expected: FrozenBenchmarkPreflight, generation: number) {
  if (!validIdentifier(operationId)) return fail('benchmark_pre_send_hold_binding')
  const op = tx.prepare(`SELECT o.provider_id,o.generation,o.kind,o.effect_state,o.remote_job_id,b.target_snapshot_json
    FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id) WHERE o.operation_id=?`).get(operationId)
  if (!op || op.kind !== 'benchmark_run' || op.effect_state !== 'prepared' || op.generation !== generation
    || op.provider_id !== expected.providerId || op.remote_job_id !== null
    || digest(parse(op.target_snapshot_json)) !== digest(expected)) return fail('benchmark_pre_send_hold_binding')
  const targets = physicalTargets(expected)
  const expectedByKey = new Map(targets.map(t => [t.physicalKey, t.objectRef]))
  const members = tx.prepare(`SELECT m.hold_id,m.physical_key,m.object_ref,
    h.holder_ref,h.holder_kind,h.generation,h.released_at,h.physical_key AS held_key,h.object_ref AS held_ref
    FROM ops_hold_members m LEFT JOIN physical_holds h USING(hold_id) WHERE m.operation_id=?`).all(operationId)
  if (expectedByKey.size === 0 || expectedByKey.size !== targets.length || members.length !== targets.length) {
    return fail('benchmark_pre_send_hold_binding')
  }
  const ids = new Set<string>()
  for (const m of members) {
    if (typeof m.hold_id !== 'string' || typeof m.physical_key !== 'string'
      || expectedByKey.get(m.physical_key) !== m.object_ref || m.physical_key !== m.held_key || m.object_ref !== m.held_ref
      || m.generation !== generation || m.holder_ref !== operationId || m.holder_kind !== 'benchmark' || m.released_at !== null) {
      return fail('benchmark_pre_send_hold_binding')
    }
    ids.add(m.hold_id)
    expectedByKey.delete(m.physical_key)
  }
  if (expectedByKey.size) return fail('benchmark_pre_send_hold_binding')
  return ids
}

export interface BenchmarkReservationDiscount {planId:string;holdIds:readonly string[]}
/** A plan may discount only its exact current root members. The remaining
 * preflight still checks every ancestor/installed card and competing alias. */
function verifiedReservationHolds(tx:Tx,q:BenchmarkReservationDiscount,generation:number){
 if(!validIdentifier(q.planId)||!Array.isArray(q.holdIds)||!q.holdIds.length||q.holdIds.length>16_384||new Set(q.holdIds).size!==q.holdIds.length)fail('benchmark_pre_send_hold_binding')
 const rows=tx.prepare(`SELECT m.hold_id,m.object_ref,m.physical_key,h.object_ref AS actual_ref,h.physical_key AS actual_key,
  h.holder_ref,h.holder_kind,h.generation,h.released_at,r.generation AS root_generation
  FROM action_reservations r JOIN action_reservation_members m USING(reservation_id)
  JOIN physical_holds h USING(hold_id) WHERE r.plan_id=? ORDER BY m.hold_id`).all(q.planId)
 const ids=new Set(q.holdIds)
 if(rows.length!==ids.size)fail('benchmark_pre_send_hold_binding')
 for(const row of rows)if(!ids.has(String(row.hold_id))||row.holder_ref!==q.planId||row.holder_kind!=='maintenance'||
  row.generation!==generation||row.root_generation!==generation||row.released_at!==null||row.object_ref!==row.actual_ref||row.physical_key!==row.actual_key)fail('benchmark_pre_send_hold_binding')
 return ids
}

function build(tx: Tx, raw: BenchmarkPreflightIntent, current: BenchmarkAdapterCapacity, now: number, expected?: FrozenBenchmarkPreflight, ownOperationId?: string, ownReservation?:BenchmarkReservationDiscount) {
  const intent = intentShape(raw), cap = capacity(current)
  const state = tx.prepare('SELECT topology_revision,recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
  if (!state || state.recovery_quarantine !== 0) return fail('quarantine_active')
  if (!validBound(now, 0, 8_640_000_000_000_000)) fail('invalid_benchmark_clock')
  if (intent.verification !== 'auto_verifiable') fail(intent.verification === 'unwired' ? 'benchmark_unwired' : 'benchmark_manual_only')
  if (expected && (expected.providerId !== cap.providerId || expected.providerRevision !== cap.revision)) fail('benchmark_provider_changed')
  if (intent.nodeCount > cap.maxNodes || intent.deviceCount > cap.maxDevices || intent.concurrency > cap.maxParallelism) {
    fail('benchmark_insufficient_capacity')
  }

  const assets = getAssets(tx), graph = membershipGraph(tx, assets)
  const selectedRoot = assets.get(intent.targetRef)
  if (!selectedRoot || selectedRoot.kind !== intent.scope || unavailable.has(selectedRoot.lifecycle)) {
    return fail('benchmark_target_unavailable', intent.targetRef)
  }
  const obs = observations(tx, Math.max(0, now - cap.observationMaxAgeMs), now)
  const driftRows = tx.prepare("SELECT object_ref,MAX(MAX(observed_at,created_at)) AS at FROM asset_drift_events WHERE cause='hardware_changed' GROUP BY object_ref").all()
  const drifts = new Map(driftRows.map(r => [String(r.object_ref), Number(r.at)]))
  const fingerprints: unknown[] = []
  const addresses = new Set<string>(), deviceIdentities = new Set<string>()
  const ownHolds = ownReservation ? verifiedReservationHolds(tx,ownReservation,Number(state.recovery_generation)) : ownOperationId === undefined ? new Set<string>()
    : verifiedOwnHolds(tx, ownOperationId, expected ?? fail('benchmark_frozen_plan_invalid'), Number(state.recovery_generation))
  const held = new Set<string>()
  for (const a of tx.prepare("SELECT hold_id, object_ref, physical_key FROM physical_holds WHERE released_at IS NULL").all()) {
    if (typeof a.hold_id === 'string' && ownHolds.has(a.hold_id)) continue
    for (const id of [a.object_ref, a.physical_key]) if (typeof id === 'string') held.add(id)
  }
  const isHeld = (a: Asset | undefined) => a && (held.has(a.objectRef) || (a.physicalKey && held.has(a.physicalKey)))
  function assertAsset(ref: string, kind: string) {
    const asset = assets.get(ref)
    if (!asset || asset.kind !== kind || unavailable.has(asset.lifecycle) || !asset.physicalKey) return fail('benchmark_target_unavailable', ref)
    if (isHeld(asset)) fail('hold_conflict', ref)
    return {...asset, physicalKey:asset.physicalKey}
  }
  const targets: FrozenBenchmarkTarget[] = intent.targets.map(t => {
    const node = assertAsset(t.objectRef, 'node'), path = graph.chain(node.objectRef)
    if (intent.scope === 'pod' && path[0]?.parentRef !== selectedRoot.objectRef) fail('benchmark_pod_membership_mismatch', node.objectRef)
    for (const edge of path) {
      const parent = assets.get(edge.parentRef)
      if (parent?.lifecycle === 'maintenance') fail('benchmark_target_unavailable', edge.parentRef)
      if (isHeld(parent)) fail('hold_conflict', edge.parentRef)
    }
    // A whole-node reservation overlaps every installed card, even if a step
    // selects just a subset or is CPU-only; never bypass an existing narrower hold.
    const installed = graph.children.get(node.objectRef) ?? []
    for (const edge of installed) {
      if (graph.chain(edge.childRef)[0]?.relationId !== edge.relationId) fail('benchmark_topology_unknown', edge.childRef)
      if (isHeld(assets.get(edge.childRef))) fail('hold_conflict', edge.childRef)
    }
    const drift = drifts.get(node.objectRef) ?? -1
    const { observation, identityDigest } = freshNode(tx, node.objectRef, obs, drift)
    if (addresses.has(observation.address)) fail('benchmark_management_endpoint_conflict', node.objectRef)
    addresses.add(observation.address)
    const indices = new Set<number>()
    const devices = t.deviceRefs.map(ref => {
      const card = assertAsset(ref, 'accelerator'), edge = graph.chain(ref)[0]
      if (!edge || edge.parentRef !== node.objectRef) return fail('benchmark_device_membership_mismatch', ref)
      const i = edge.metadata?.deviceIndex, identity = edge.metadata?.deviceIdentity
      if (!validBound(i, 0, 4095) || !validIdentifier(identity) || indices.has(i)
        || deviceIdentities.has(identity) || graph.cardIdentities.get(identity)?.length !== 1 || edge.updatedAt <= Math.max(drift, drifts.get(ref) ?? -1)) {
        return fail('benchmark_device_unverified', ref)
      }
      const competing = installed.find(other => other.childRef !== ref && other.metadata?.deviceIndex === i)
      if (competing) fail('benchmark_device_unverified', ref)
      indices.add(i)
      deviceIdentities.add(identity)
      fingerprints.push([card.objectRef, card.physicalKey, card.revision, edge.relationId, edge.revision, i, identity, drifts.get(ref) ?? -1])
      return { objectRef: ref, physicalKey: card.physicalKey, index: i }
    })
    fingerprints.push([node.objectRef, node.physicalKey, node.revision, observation.address, identityDigest, drift,
      path.map(edge => [edge.relationId, edge.revision, edge.parentRef, assets.get(edge.parentRef)?.revision]),
      installed.map(edge => [edge.relationId,edge.revision])])
    return { objectRef: node.objectRef, physicalKey: node.physicalKey, address: observation.address,
      observationId: observation.id, sampledAt: observation.sampledAt, devices }
  })
  const busy = tx.prepare(`SELECT COUNT(*) AS n FROM ops_operations op WHERE op.provider_id=? AND op.kind IN ('benchmark_run','action') AND (? IS NULL OR op.operation_id<>?) AND (
    op.effect_state IN ('prepared','dispatched','unknown') OR EXISTS (
      SELECT 1 FROM physical_holds h WHERE h.holder_kind='benchmark' AND h.holder_ref=op.operation_id AND h.released_at IS NULL
    ) OR EXISTS (
      SELECT 1 FROM action_hold_usages u LEFT JOIN action_hold_usage_settlements s
       ON s.operation_id=u.operation_id AND s.hold_id=u.hold_id WHERE u.operation_id=op.operation_id AND s.operation_id IS NULL
    ))`).get(cap.providerId, ownOperationId ?? null, ownOperationId ?? null)
  // Editing an already reserved plan is not a new execution admission. The
  // commit and final-send assertion always have an expected frozen snapshot
  // and must enforce the real current provider capacity again.
  if ((expected!==undefined||ownReservation===undefined)&&Number(busy?.n) >= cap.maxConcurrentOperations) fail('benchmark_provider_capacity_busy')
  const result: FrozenBenchmarkPreflight = { intent, providerId: cap.providerId, providerRevision: cap.revision,
    topologyRevision: Number(state.topology_revision), inventoryDigest: digest([intent, cap, state.recovery_generation,
      selectedRoot.physicalKey, selectedRoot.revision, fingerprints]), targets }
  benchmarkTargetArguments(result) // Ensure the exact selection is representable in the native wire contract.
  return result
}

/** Uses only the authority available in SQLite plus the provider's pinned local settings; never probe under writeTx. */
export function freezeBenchmarkPreflight(tx: Tx, intent: BenchmarkPreflightIntent, adapter: BenchmarkAdapterCapacity, now = Date.now(), ownReservation?:BenchmarkReservationDiscount) {
  return build(tx, intent, adapter, now,undefined,undefined,ownReservation)
}

/**
 * Re-run inside the transaction that claims the Operation and acquires holds.
 * After the asynchronous handshake, the one-shot send fence may supply its
 * persisted prepared op to recheck in a read transaction. Only its immutable,
 * exact hold members and capacity slot are then excluded.
 */
export function assertFrozenBenchmarkPreflight(tx: Tx, frozen: FrozenBenchmarkPreflight, adapter: BenchmarkAdapterCapacity,
  now = Date.now(), ownOperationId?: string, ownReservation?:BenchmarkReservationDiscount): PhysicalTarget[] {
  if (!frozen || !Array.isArray(frozen.targets)) return fail('benchmark_frozen_plan_invalid')
  const checked = build(tx, frozen.intent, adapter, now, frozen, ownOperationId,ownReservation)
  if (checked.inventoryDigest !== frozen.inventoryDigest || digest(benchmarkTargetArguments(checked)) !== digest(benchmarkTargetArguments(frozen))
    || digest(physicalTargets(checked)) !== digest(physicalTargets(frozen))) fail('benchmark_inventory_changed')
  return physicalTargets(checked)
}
function physicalTargets(frozen: FrozenBenchmarkPreflight): PhysicalTarget[] {
  return frozen.targets.flatMap(target => [target, ...target.devices].map(d => ({ objectRef: d.objectRef, physicalKey: d.physicalKey })))
}

/** Native Cluskit2 bench_run accepts a single DCU selector shared by every named node. */
export function benchmarkTargetArguments(frozen: FrozenBenchmarkPreflight): { nodes: string; fanout: number; dcu?: string } {
  const cardMasks = frozen.targets.map(t => t.devices.map(d => d.index).join(','))
  if (new Set(cardMasks).size !== 1) fail('benchmark_device_mask_not_representable')
  const dcu = cardMasks[0]
  return { nodes: frozen.targets.map(t => t.address).join(','), fanout: frozen.intent.concurrency, ...(dcu ? {dcu} : {}) }
}

// The pinned native CLI auto-pairs even when mode is omitted or "single".
// Reuse its launch classification for ordering, admission and member retests.
function nativeBenchmarkRoute(raw: Record<string, unknown>) {
  const bench = typeof raw.benchmark === 'string' ? raw.benchmark.trim().toLowerCase() : 'hpl'
  const osuName = bench.startsWith('osu:') ? bench.slice(4).replace(/^osu_/u, '') : bench
  const p2p = ['bw','bibw','latency','mbw_mr'].includes(osuName)
  return { bench, p2p, autoGroup: bench === 'alltoall' && raw.mode !== 'mp' }
}

export function requiresLinkedBenchmarkTargets(providerId: string, raw: Record<string, unknown>) {
  if (['mp','osu'].includes(String(raw.mode))) return true
  // External templates own their names; don't infer native aliases for them.
  if (providerId.startsWith('mcp-model-benchmark:')) return false
  const { p2p, autoGroup } = nativeBenchmarkRoute(raw)
  return p2p || autoGroup
}

/** Accept one immutable published run; paths, suites and skip switches must not override the frozen intent. */
export function validateBenchmarkTargetArguments(frozen: FrozenBenchmarkPreflight, raw: Record<string, unknown>) {
  for (const unsafe of ['hostfile', 'exclude', 'bench_configs', 'suite', 'enable_nhc', 'prepare_only', 'help_args', 'template']) {
    if (Object.hasOwn(raw, unsafe)) fail('benchmark_scope_override')
  }
  const target = benchmarkTargetArguments(frozen)
  for (const key of ['nodes', 'dcu', 'fanout'] as const) {
    if (Object.hasOwn(raw, key) && raw[key] !== target[key]) fail('benchmark_scope_override')
  }
  if (raw.device !== undefined && raw.device !== (target.dcu ? 'dcu' : 'cpu')) fail('benchmark_scope_override')
  if (frozen.providerId.startsWith('mcp-model-benchmark:')) {
    // Physical allocation and concurrency stay common; tool-specific modes in
    // an owner-approved external template are checked by that peer's schema.
    return { ...raw, ...target, device: target.dcu ? 'dcu' : 'cpu' }
  }
  const { bench, p2p, autoGroup } = nativeBenchmarkRoute(raw)
  const fixedDCU = bench.startsWith('rccl:') || bench === 'rocm-bandwidth-test'
  if (fixedDCU && !target.dcu || raw.mode === 'separate' && !target.dcu) fail('benchmark_device_unverified')
  if (raw.mode === 'mp' && frozen.intent.nodeCount < 2 || raw.mode === 'osu' && frozen.intent.nodeCount < 2
    || raw.group_size !== undefined && (raw.mode !== 'mp' || raw.group_size !== frozen.intent.nodeCount)) fail('benchmark_scale_mismatch')
  // In the pinned clusbench adapter mode='osu' is not an alias for --multi.
  // The legacy bw/bibw/latency route auto-pairs and alltoall is an auto-group,
  // while an explicit osu:<collective> becomes MPI only under mode='mp'.
  if (p2p && (frozen.intent.nodeCount !== 2 || raw.mode === 'separate'
    || raw.alg !== undefined && !['random','bin:1'].includes(String(raw.alg)))) fail('benchmark_scale_mismatch')
  if (autoGroup &&
    (raw.mode === 'separate' || frozen.intent.nodeCount < 2 || frozen.intent.nodeCount % 2 !== 0
    || raw.alg !== undefined && !['bin','bin:1'].includes(String(raw.alg)))) fail('benchmark_scale_mismatch')
  if (bench.startsWith('osu:') && !p2p && raw.mode !== 'mp') fail('benchmark_scale_mismatch')
  const group = raw.mode === 'mp' ? { group_size: frozen.intent.nodeCount } : {}
  if (raw.percent !== undefined && (typeof raw.percent !== 'number' || !Number.isFinite(raw.percent) || raw.percent <= 0 || raw.percent > 100)) {
    fail('benchmark_invalid_hpl_percent')
  }
  return { ...raw, ...target, ...group, device: target.dcu ? 'dcu' : 'cpu' }
}

/** Node-scoped independent CPU measurements are insensitive to the ordering
 * of the exact same physical endpoints. Action's canonical target snapshot may
 * order them differently from the immutable legacy domain preflight. */
export function validateBenchmarkBusinessArguments(frozen:FrozenBenchmarkPreflight,raw:Record<string,unknown>,actual:Record<string,unknown>){
 const expected=validateBenchmarkTargetArguments(frozen,raw),comparison={...expected}
 if(frozen.intent.deviceCount===0&&!requiresLinkedBenchmarkTargets(frozen.providerId,raw)&&typeof actual.nodes==='string'){
  const actualNodes=actual.nodes.split(','),expectedNodes=expected.nodes.split(',')
  if(new Set(actualNodes).size!==actualNodes.length||actualNodes.length!==expectedNodes.length||actualNodes.slice().sort().join(',')!==expectedNodes.slice().sort().join(','))fail('benchmark_contract_mismatch')
  comparison.nodes=actual.nodes
 }
 const sorted=(value:Record<string,unknown>)=>Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
 if(digest(sorted(actual))!==digest(sorted(comparison)))fail('benchmark_contract_mismatch')
 return expected
}
