import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import type { OpsStore } from '@cluskit/plugin-ops-store'

type Store = Pick<OpsStore, 'readTx' | 'writeTx'>
type Tx = Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export type DiscoveryChannel = 'inband_ssh' | 'outband_redfish'
export type AssetHealth = 'healthy' | 'degraded' | 'unhealthy' | 'unknown'
export type AssetKind = 'cluster' | 'pod' | 'rack' | 'node' | 'accelerator' | 'switch'
export interface PermanentEthernetMac {
  value: string
  permanent: boolean
  physicalEthernet: boolean
  virtual?: boolean
  sriovVf?: boolean
}
export interface DiscoverySample {
  channel: DiscoveryChannel
  sampledAt: number
  kind?: 'node' | 'switch'
  hostname?: string
  address?: string
  serial?: string
  systemUuid?: string
  permanentMac?: PermanentEthernetMac
  permanentMacs?: PermanentEthernetMac[]
  /** Produced only by a trusted adapter's positive pairing of source records, never from endpoint equality. */
  deviceCorrelation?: string
  /** Identity of the authoritative discovery source, not the target IP or its hostname. */
  sourceKey?: string
  health?: AssetHealth
  details?: { manufacturer?: string; model?: string; os?: string; kernel?: string; cpu?: string; memoryKiB?: number }
}
export interface DiscoveryBatch {
  batchId: string
  observations: DiscoverySample[]
  receivedAt?: number
  allowEnrichment?: boolean
}
export interface ManualAsset {
  kind: AssetKind
  displayName: string
  address?: string
  hardware?: { serial?: string; systemUuid?: string; permanentMac?: string }
}
type ProofKind = 'serial' | 'system_uuid' | 'ethernet_mac'
type Proof = { kind: ProofKind; value: string; paired: boolean }
type Normalized = {
  channel: DiscoveryChannel; sampledAt: number; kind: 'node' | 'switch'
  hostname: string | null; address: string | null; serial: string | null; uuid: string | null; macs: string[]
  correlation: string | null; sourceKey: string | null; health: AssetHealth | null
  details: NonNullable<DiscoverySample['details']>
}
type CandidateEvidence = {
  kind: Normalized['kind']; samples: Normalized[]; observationIds: string[]; proofs: Proof[]
  observedSerial: string[]; observedUuid: string[]; observedMac: string[]; reason: string | null; deferredReason?: string
}
type CandidateState = 'ready' | 'conflict' | 'admitted' | 'deferred'
type AdmissionRow = { candidateId: string; status: CandidateState; objectRef: string | null; reason: string | null }
const HEALTH = ['unknown', 'healthy', 'degraded', 'unhealthy'] as const
const KINDS = ['cluster', 'pod', 'rack', 'node', 'accelerator', 'switch'] as const
const SERIAL_PLACEHOLDERS = new Set([
  'UNAVAILABLE', '0123456789', '123456789', 'UNKNOWN', 'N/A', 'NA', 'NONE', 'NULL', 'NOT SPECIFIED',
  'NOT AVAILABLE', 'NOT APPLICABLE', 'NOT SET', 'DEFAULT STRING', 'SYSTEM SERIAL NUMBER',
  'TO BE FILLED BY O.E.M.', 'TO BE FILLED BY OEM', 'SERIAL NUMBER',
])
const cap = 4096
const fail = (code: string): never => { throw new Error(code) }
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const unique = <T>(items: T[]) => [...new Set(items)].sort()
function text(v: unknown, limit: number) {
  if (typeof v !== 'string' || /[\x00-\x1f\x7f]/u.test(v)) return null
  const s = v.trim()
  return s && s.length <= limit ? s : null
}
function stamp(v: unknown) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 8_640_000_000_000_000) return fail('invalid_observation_time')
  return v
}
function publicId(v: unknown) {
  const s = text(v, 250)
  if (!s || !/^[A-Za-z0-9][A-Za-z0-9._:@-]*$/u.test(s)) return fail('invalid_identity_request')
  return s
}
export function canonicalSerial(raw: unknown) {
  const value = text(raw, 128)?.toUpperCase()
  if (!value || SERIAL_PLACEHOLDERS.has(value)) return null
  const compact = value.replace(/[-:\s]/gu, '')
  return !compact || /^0+$|^F+$/u.test(compact) ? null : value
}
export function canonicalUuid(raw: unknown) {
  const value = text(raw, 36)?.toLowerCase()
  if (!value || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(value)) return null
  const compact = value.replaceAll('-', '')
  return /^(.)\1{31}$/u.test(compact) || value === '12345678-1234-1234-1234-123456789abc' ? null : value
}
export function canonicalPermanentMac(e: PermanentEthernetMac | undefined) {
  if (!e || e.permanent !== true || e.physicalEthernet !== true || e.virtual === true || e.sriovVf === true) return null
  if ((e.virtual !== undefined && e.virtual !== false) || (e.sriovVf !== undefined && e.sriovVf !== false)) return null
  const raw = text(e.value, 17)?.toLowerCase()
  if (!raw || !/^(?:[\da-f]{2}(?::[\da-f]{2}){5}|[\da-f]{2}(?:-[\da-f]{2}){5}|[\da-f]{12}|[\da-f]{4}(?:\.[\da-f]{4}){2})$/u.test(raw)) return null
  const h = raw.replace(/[:.\-]/gu, '')
  if (h === '000000000000' || (parseInt(h.slice(0, 2), 16) & 3) !== 0) return null
  return h.match(/../gu)!.join(':')
}
/** A Linux uname -r value, not an arbitrary command result or the OS display name. */
export function kernelRelease(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 64 && /^[0-9]+\.[0-9]+[A-Za-z0-9._+~-]*$/u.test(v)
}
function normalize(o: DiscoverySample): Normalized {
  if (!o || (o.kind !== undefined && o.kind !== 'node' && o.kind !== 'switch') ||
    (o.channel !== 'inband_ssh' && o.channel !== 'outband_redfish') ||
    (o.health !== undefined && !HEALTH.includes(o.health))) return fail('invalid_observation')
  const address = text(o.address, 64), h = text(o.hostname, 253)
  if (o.permanentMacs !== undefined && (!Array.isArray(o.permanentMacs) || o.permanentMacs.length > 64)) fail('invalid_observation_macs')
  // Allowlisted structured inventory fields only; never persist a credential bag or raw provider response.
  const details: NonNullable<DiscoverySample['details']> = {}
  for (const k of ['manufacturer', 'model', 'os', 'cpu'] as const) {
    const v = text(o.details?.[k], 256)
    if (v) details[k] = v
  }
  if (o.channel === 'inband_ssh' && kernelRelease(o.details?.kernel)) details.kernel = o.details.kernel
  const memory = o.details?.memoryKiB
  if (typeof memory === 'number' && Number.isSafeInteger(memory) && memory >= 0) details.memoryKiB = memory
  return {
    channel: o.channel, sampledAt: stamp(o.sampledAt), kind: o.kind ?? 'node',
    hostname: h && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(h) ? h : null,
    address: address && isIP(address) !== 0 ? address.toLowerCase() : null,
    serial: canonicalSerial(o.serial), uuid: canonicalUuid(o.systemUuid),
    macs: unique([o.permanentMac, ...o.permanentMacs ?? []].map(canonicalPermanentMac).filter(x => x !== null)),
    correlation: o.deviceCorrelation === undefined ? null : publicId(o.deviceCorrelation),
    sourceKey: o.sourceKey === undefined ? null : publicId(o.sourceKey),
    health: o.health ?? null, details,
  }
}
function paired(rows: Normalized[], has: (o: Normalized) => boolean) {
  return rows.some(o => o.channel === 'inband_ssh' && has(o)) && rows.some(o => o.channel === 'outband_redfish' && has(o))
}
function evidence(samples: Normalized[], observationIds: string[]): CandidateEvidence {
  const observedSerial = unique(samples.flatMap(o => o.serial ? [o.serial] : []))
  const observedUuid = unique(samples.flatMap(o => o.uuid ? [o.uuid] : []))
  const observedMac = unique(samples.flatMap(o => o.macs))
  const sharedMac = observedMac.filter(value => paired(samples, o => o.macs.includes(value)))
  const macAnchor = sharedMac.length === 1 ? sharedMac[0] : undefined
  const proofs: Proof[] = [
    ...observedSerial.map(value => ({ kind: 'serial' as const, value, paired: paired(samples, o => o.serial === value) })),
    ...observedUuid.filter(value => paired(samples, o => o.uuid === value)).map(value => ({ kind: 'system_uuid' as const, value, paired: true })),
    ...observedMac.map(value => ({ kind: 'ethernet_mac' as const, value, paired: value === macAnchor }))
      .sort((a, b) => Number(b.paired) - Number(a.paired)),
  ]
  return { kind: samples[0]!.kind, samples, observationIds, proofs, observedSerial, observedUuid, observedMac,
    reason: observedSerial.length > 1 ? 'serial_conflict' : observedUuid.length > 1 ? 'uuid_conflict' : null }
}
function group(samples: Normalized[], batchId: string): CandidateEvidence[] {
  // Group only by an observed trustworthy chassis serial OR a trusted provider correlation id.
  const parent = samples.map((_, i) => i)
  const root = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]! }
    return i
  }
  const prior = new Map<string, number>()
  samples.forEach((o, index) => {
    const keys = [o.serial && `${o.kind}:serial:${o.serial}`,
      o.sourceKey && o.correlation && JSON.stringify([o.kind, o.sourceKey, 'paired-provider', o.correlation])]
    for (const k of keys) if (k) {
      const first = prior.get(k)
      if (first !== undefined) parent[root(index)] = root(first)
      else prior.set(k, index)
    }
  })
  const groups = new Map<number, { samples: Normalized[]; ids: string[] }>()
  samples.forEach((sample, index) => {
    const i = root(index), g = groups.get(i) ?? { samples: [], ids: [] }
    g.samples.push(sample); g.ids.push(observationId(batchId, sample)); groups.set(i, g)
  })
  return [...groups.values()].map(g => evidence(g.samples, g.ids))
}
const observationId = (batchId: string, o: Normalized) => 'obs:' + hash([batchId, o])
function selectProof(e: CandidateEvidence) { return e.proofs.find(p => p.kind !== 'ethernet_mac' || p.paired) }
/** 硬件三元组完备：整机 SN、系统 UUID、永久 MAC 三证齐全（只认规范化后的强身份）。 */
export function triadComplete(e: Pick<CandidateEvidence,'observedSerial'|'observedUuid'|'observedMac'> & {samples?: readonly {channel:string}[]}) {
 const both = !e.samples || (e.samples.some(s => s.channel === 'inband_ssh') && e.samples.some(s => s.channel === 'outband_redfish'))
 return both && e.observedSerial.length > 0 && e.observedUuid.length > 0 && e.observedMac.length > 0
}
function promoteIdentity(tx: Tx, ref: string, e: CandidateEvidence, now: number) {
 const kinds = new Set(tx.prepare('SELECT alias_kind FROM discovery_identity_aliases WHERE object_ref=?').all(ref).map(x => String(x.alias_kind)))
 if (!(kinds.has('serial') && kinds.has('system_uuid') && kinds.has('ethernet_mac'))) return
 const a = tx.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)
 if (!a || a.lifecycle_state !== 'pending_identity') return
 const rev = Number(a.revision) + 1
 if (tx.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',revision=?,updated_at=? WHERE object_ref=? AND revision=? AND lifecycle_state='pending_identity'").run(rev, now, ref, rev - 1).changes !== 1) fail('stale_asset_revision')
 tx.prepare("INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) VALUES(?,?,'pending_debug','unknown',?,?)").run(randomUUID(), ref, now, now)
 tx.prepare("INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at) VALUES(?,?,'pending_identity','pending_debug','identity_replenished',?,NULL,?)").run(randomUUID(), ref, 'identity-replenish:' + randomUUID(), now)
}
function agreesAtEndpoint(tx: Tx, ref: string, samples: Normalized[]) {
  // A replaceable NIC can only corroborate an alias at a separately verified unchanged endpoint.
  const known = new Map<string, string | undefined>()
  const find = tx.prepare(`SELECT json_extract(payload_json,'$.address') AS address FROM discovery_observations
    WHERE object_ref=? AND channel=? AND json_extract(payload_json,'$.sourceKey')=?
      AND json_type(payload_json,'$.address')='text' ORDER BY sampled_at DESC,received_at DESC LIMIT 1`)
  let matches = false
  for (const p of samples) if (p.sourceKey && p.address) {
    const key = JSON.stringify([p.sourceKey, p.channel])
    if (!known.has(key)) known.set(key, find.get(ref, p.channel, p.sourceKey)?.address as string | undefined)
    const address = known.get(key)
    if (address !== undefined && address !== p.address) return false
    matches ||= address === p.address
  }
  return matches
}
function decision(tx: Tx, e: CandidateEvidence) {
  const blocked = (reason: string, ref: string | null = null) => ({ ref, reason })
  if (e.reason) return blocked(e.reason)
  const refs = new Set<string>(), provenRefs = new Set<string>()
  const alias = tx.prepare('SELECT object_ref FROM discovery_identity_aliases WHERE alias_kind=? AND alias_value=?')
  for (const p of e.proofs) {
    const owner = alias.get(p.kind, p.value)
    if (owner) {
      refs.add(String(owner.object_ref))
      if (p.kind !== 'ethernet_mac') provenRefs.add(String(owner.object_ref))
    }
  }
  if (refs.size > 1) return blocked('cross_asset_identity_conflict')
  const ref = [...refs][0]
  // A one-sided UUID is not an admission or positive match, but can contradict an
  // already corroborated alias belonging to a different serial/MAC-backed candidate.
  for (const uuid of e.observedUuid) {
    const owner = alias.get('system_uuid', uuid)
    if (owner && owner.object_ref !== ref) return blocked('cross_asset_identity_conflict', String(owner.object_ref))
  }
  if (!ref) return { ref: null, reason: null }
  const asset = tx.prepare('SELECT kind,lifecycle_state,source_mode FROM ops_assets WHERE object_ref=?').get(ref)!
  if (asset.kind !== e.kind) return blocked('asset_kind_conflict', ref)
  if (asset.lifecycle_state === 'retired' || asset.source_mode === 'manual') return blocked('explicit_review_required', ref)
  const aliases = tx.prepare('SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=?').all(ref)
  if (e.observedSerial.length && aliases.some(a => a.alias_kind === 'serial' && !e.observedSerial.includes(String(a.alias_value)))) return blocked('serial_conflict', ref)
  if (e.observedUuid.length && aliases.some(a => a.alias_kind === 'system_uuid' && !e.observedUuid.includes(String(a.alias_value)))) return blocked('uuid_conflict', ref)
  if (!provenRefs.has(ref)) {
    const hasPairedMac = e.proofs.some(p => p.kind === 'ethernet_mac' && p.paired && alias.get(p.kind, p.value)?.object_ref === ref)
    if (!hasPairedMac || !agreesAtEndpoint(tx, ref, e.samples)) return blocked('mac_anchor_review_required', ref)
  }
  return { ref, reason: null }
}
function link(tx: Tx, ref: string, e: CandidateEvidence, now: number) {
  // When both scans separately proved the same chassis serial, an earlier bound reading
  // from the other channel can corroborate an identity observed in the current batch.
  // Keep these optional proofs out of the matcher: historical facts can strengthen an
  // already matched chassis but cannot decide which asset an otherwise unknown device is.
  const proofs = [...e.proofs]
  const serial = e.observedSerial[0]
  if (serial && e.observedUuid.length === 1 && !proofs.some(p => p.kind === 'system_uuid')) {
    const storedSerial = tx.prepare("SELECT 1 FROM discovery_identity_aliases WHERE object_ref=? AND alias_kind='serial' AND alias_value=?").get(ref, serial)
    if (storedSerial) {
      const targetUuid = e.observedUuid[0]!
      const recent = tx.prepare(`SELECT channel,payload_json FROM discovery_observations
        WHERE observation_id IN (
          SELECT observation_id FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' ORDER BY sampled_at DESC,received_at DESC LIMIT 1
        ) OR observation_id IN (
          SELECT observation_id FROM discovery_observations WHERE object_ref=? AND channel='outband_redfish' ORDER BY sampled_at DESC,received_at DESC LIMIT 1
        )`).all(ref, ref)
      if (recent.some(row => {
        const old = JSON.parse(String(row.payload_json)) as Normalized
        return old.serial === serial && old.uuid === targetUuid &&
          e.samples.some(o => o.channel !== row.channel && o.serial === serial && o.uuid === targetUuid)
      })) {
        const owner = tx.prepare("SELECT object_ref FROM discovery_identity_aliases WHERE alias_kind='system_uuid' AND alias_value=?").get(targetUuid)
        // Another chassis owns the offered UUID: never attach it to this chassis.
        if (!owner || owner.object_ref === ref) proofs.push({ kind: 'system_uuid', value: targetUuid, paired: true })
      }
    }
  }
  for (const p of proofs) {
    if (p.kind === 'ethernet_mac' && !p.paired) continue
    const prior = tx.prepare('SELECT object_ref,paired FROM discovery_identity_aliases WHERE alias_kind=? AND alias_value=?').get(p.kind, p.value)
    if (prior && prior.object_ref !== ref) fail('cross_asset_identity_conflict')
    if (!prior) tx.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), ref, p.kind, p.value, Number(p.paired), now)
    else if (p.paired && prior.paired !== 1) tx.prepare('UPDATE discovery_identity_aliases SET paired=1 WHERE object_ref=? AND alias_kind=? AND alias_value=?').run(ref, p.kind, p.value)
  }
  for (const id of e.observationIds) tx.prepare('UPDATE discovery_observations SET object_ref=? WHERE observation_id=? AND object_ref IS NULL').run(ref, id)
  const latest = e.samples.filter(o => o.health !== null).sort((a, b) =>
    b.sampledAt - a.sampledAt || HEALTH.indexOf(b.health!) - HEALTH.indexOf(a.health!))[0]
  if (latest) {
    const asset = tx.prepare('SELECT lifecycle_state,health_state,health_sampled_at FROM ops_assets WHERE object_ref=?').get(ref)!
    if (asset.health_sampled_at === null || latest.sampledAt > Number(asset.health_sampled_at) ||
      (latest.sampledAt === asset.health_sampled_at && HEALTH.indexOf(latest.health!) > HEALTH.indexOf(asset.health_state as AssetHealth))) {
      tx.prepare('UPDATE ops_assets SET health_state=?,health_sampled_at=? WHERE object_ref=?').run(latest.health, latest.sampledAt, ref)
      tx.prepare('INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) VALUES(?,?,?,?,?,?)')
        .run(randomUUID(), ref, asset.lifecycle_state!, latest.health, latest.sampledAt, now)
    }
  }
}
function display(e: CandidateEvidence) {
  const ordered = [...e.samples].sort((a, b) => b.sampledAt - a.sampledAt)
  return ordered.find(o => o.channel === 'inband_ssh' && o.hostname)?.hostname ??
    ordered.find(o => o.hostname)?.hostname ?? ordered.find(o => o.address)?.address ??
    selectProof(e)?.value ?? 'Unknown hardware'
}
function quarantined(tx: Tx) {
  return tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine !== 0
}
function command<T>(tx: Tx, key: string, kind: 'admit_batch' | 'manual_register' | 'defer_batch' | 'review_unpaired_mac', digest: string, now: number, effect: () => T): T {
  const earlier = tx.prepare('SELECT * FROM asset_identity_commands WHERE request_key=?').get(key)
  if (earlier) {
    if (earlier.command_kind !== kind || earlier.request_digest !== digest) return fail('request_key_conflict')
    return JSON.parse(String(earlier.result_json)) as T
  }
  if (quarantined(tx)) fail('quarantine_active')
  const result = effect()
  tx.prepare('INSERT INTO asset_identity_commands(request_key,command_kind,request_digest,result_json,created_at) VALUES(?,?,?,?,?)')
    .run(key, kind, digest, JSON.stringify(result), now)
  return result
}
type LandingState = 'pending_review' | 'pending_debug' | 'pending_identity'
function createAsset(tx: Tx, kind: AssetKind, name: string, source: 'discovered' | 'manual', key: string, reason: string, now: number, evidenceRef: string | null, landing: LandingState = 'pending_review') {
  const ref = kind + ':' + randomUUID()
  tx.prepare(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,source_mode,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(ref, kind, name, ref, landing, source, now, now)
  tx.prepare(`INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at)
    VALUES(?,?,'pending_admission',?,?,?,?,?)`).run(randomUUID(), ref, landing, reason, key, evidenceRef, now)
  tx.prepare(`INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at)
    VALUES(?,?,?,'unknown',?,?)`).run(randomUUID(), ref, landing, now, now)
  return ref
}
function canReviewMac(e: CandidateEvidence) {
  return !e.deferredReason && e.reason === 'mac_review_required' && e.proofs.length > 0 &&
    e.proofs.every(p => p.kind === 'ethernet_mac' && !p.paired)
}
function manualMac(tx: Tx, row: ReturnType<typeof batchRows>[number], key: string, why: string, now: number) {
  const candidateId = row.candidateId
  const e = row.evidence
  if (row.status !== 'deferred' || !canReviewMac(e)) return fail('manual_mac_review_ineligible')
  const match = decision(tx, { ...e, reason: null })
  if (match.ref || match.reason) return fail('manual_mac_review_conflict')
  const ref = createAsset(tx, e.kind, display(e), 'manual', 'manual-mac:' + hash([key, candidateId]), why, now, candidateId)
  insertManualAlias(tx, ref, now)
  link(tx, ref, e, now)
  // Mark the candidate resolved but do not use the reviewed NIC address as a ledger identity.
  const reviewed = { ...e, reason: null }
  delete reviewed.deferredReason
  tx.prepare("UPDATE discovery_candidates SET status='admitted',admitted_asset_ref=?,payload_json=? WHERE candidate_id=?")
    .run(ref, JSON.stringify(reviewed), candidateId)
  return ref
}

function batchRows(tx: Tx, id: string) {
  return tx.prepare('SELECT * FROM discovery_candidates WHERE batch_id=? ORDER BY candidate_id').all(id).map(r => ({
    candidateId: String(r.candidate_id), status: r.status as CandidateState,
    conflictAssetRef: r.conflict_asset_ref as string | null, objectRef: r.admitted_asset_ref as string | null,
    primary: { kind: r.primary_identity_kind as ProofKind, value: String(r.primary_identity_value) },
    evidence: JSON.parse(String(r.payload_json)) as CandidateEvidence,
  }))
}
function batchDigest(id: string, rows: ReturnType<typeof batchRows>) { return hash([id, rows]) }
function selection(tx: Tx, id: string, expected: string, candidateIds?: string[]) {
  if (!tx.prepare('SELECT 1 FROM discovery_identity_batches WHERE batch_id=?').get(id)) fail('unknown_discovery_batch')
  const rows = batchRows(tx, id)
  if (batchDigest(id, rows) !== expected) fail('preview_digest_mismatch')
  if (!candidateIds) return rows
  const indexed = new Map(rows.map(r => [r.candidateId, r]))
  return candidateIds.map(i => indexed.get(i) ?? fail('invalid_candidate_selection'))
}
function normalizeSelection(candidateIds: unknown) {
  if (!Array.isArray(candidateIds) || candidateIds.length < 1 || candidateIds.length > cap) return fail('invalid_candidate_selection')
  const ids = candidateIds.map(publicId).sort()
  if (ids.length !== new Set(ids).size) fail('invalid_candidate_selection')
  return ids
}
function insertManualAlias(tx: Tx, ref: string, now: number) {
  tx.prepare("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,created_at) VALUES(?,?,'manual_id',?,?)")
    .run(randomUUID(), ref, ref, now)
}
export class AssetIdentity {
  constructor(private readonly store: Store) {}

  recordBatch(input: DiscoveryBatch) { return this.store.writeTx(tx => this.ingestIn(tx, input)) }

  /** Server-only entry used by D-09 to append observations and settle the original lease in one transaction. */
  ingestIn(tx: Tx, input: DiscoveryBatch) {
    const batchId = publicId(input.batchId), now = stamp(input.receivedAt ?? Date.now())
    if (!Array.isArray(input.observations) || input.observations.length > cap) return fail('invalid_discovery_batch')
    const normalized = input.observations.map(normalize)
    const samples = [...new Map(normalized.map(o => [JSON.stringify(o), o])).entries()]
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, o]) => o)
    const digest = hash(samples), prior = tx.prepare('SELECT input_digest FROM discovery_identity_batches WHERE batch_id=?').get(batchId)
    if (prior) {
      if (prior.input_digest !== digest) return fail('discovery_batch_conflict')
      return { batchId, observationCount: samples.length, candidateCount: batchRows(tx, batchId).length }
    }
    tx.prepare('INSERT INTO discovery_identity_batches(batch_id,input_digest,received_at) VALUES(?,?,?)').run(batchId, digest, now)
    for (const o of samples) tx.prepare(`INSERT INTO discovery_observations(observation_id,channel,sampled_at,received_at,health,payload_json)
      VALUES(?,?,?,?,?,?)`).run(observationId(batchId, o), o.channel, o.sampledAt, now, o.health, JSON.stringify(o))
    const candidates = group(samples, batchId)
    // Two independent subgroups may carry the same purported alias. Do not merge via a shared NIC or
    // let a later candidate overwrite an earlier one. Duplicate hard proof needs human review.
    const owners = new Map<string, CandidateEvidence>()
    for (const c of candidates) for (const proof of c.proofs) {
      const k = JSON.stringify([proof.kind, proof.value]), earlier = owners.get(k)
      if (earlier && earlier !== c &&
        (proof.kind !== 'ethernet_mac' || (c.observedSerial.length > 0 && earlier.observedSerial.length > 0) || proof.paired)) {
        earlier.reason ??= 'cross_candidate_identity_conflict'
        c.reason ??= 'cross_candidate_identity_conflict'
      }
      owners.set(k, c)
    }
    const allowEnrichment = input.allowEnrichment !== false && !quarantined(tx)
    let candidateCount = 0
    for (const c of candidates) {
      const best = selectProof(c), primary = best ?? c.proofs[0]
      // A MAC satisfying the physical/permanent checks may be reviewed manually, but is not a bound alias.
      if (!primary) continue
      const match = decision(tx, c)
      c.reason ??= match.reason
      if (!best && !c.reason) c.reason = 'mac_review_required'
      let state: CandidateState = best ? (c.reason ? 'conflict' : 'ready') : 'deferred'
      let attached: string | null = null
      if (state === 'ready' && match.ref && allowEnrichment) {
        link(tx, match.ref, c, now)
        promoteIdentity(tx, match.ref, c, now)
        attached = match.ref; state = 'admitted'
      }
      const id = 'candidate:' + hash([batchId, c.kind, primary, c.observationIds])
      tx.prepare(`INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,
        conflict_asset_ref,status,payload_json,created_at,admitted_asset_ref) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(id, batchId, primary.kind, primary.value, c.reason ? match.ref : null, state, JSON.stringify(c), now, attached)
      candidateCount++
    }
    return { batchId, observationCount: samples.length, candidateCount }
  }

  previewBatch(value: string) {
    const id = publicId(value)
    return this.store.readTx(tx => {
      const batch = tx.prepare('SELECT received_at FROM discovery_identity_batches WHERE batch_id=?').get(id) ?? fail('unknown_discovery_batch')
      const rows = batchRows(tx, id)
      return { batchId: id, receivedAt: Number(batch.received_at), previewDigest: batchDigest(id, rows),
        items: rows.map(r => ({
          candidateId: r.candidateId, status: r.status, primary: r.primary, objectRef: r.objectRef,
          conflictAssetRef: r.conflictAssetRef, kind: r.evidence.kind, displayName: display(r.evidence),
          ...(r.status === 'deferred' && canReviewMac(r.evidence) ? { forceEligible: true } : {}),
          reason: r.evidence.deferredReason ?? r.evidence.reason,
        })) }
    })
  }

  admitBatch(input: { batchId: string; previewDigest: string; requestKey: string; candidateIds?: string[]; force?: boolean; reason?: string }) {
    const id = publicId(input.batchId), key = publicId(input.requestKey), now = Date.now()
    const why = input.reason === undefined ? 'Discovery admission confirmed' : text(input.reason, 2000) ?? fail('reason_required')
    const ids = input.candidateIds === undefined ? undefined : normalizeSelection(input.candidateIds)
    if (input.force !== undefined && typeof input.force !== 'boolean') return fail('invalid_force')
    if (input.force && (!ids || input.reason === undefined)) return fail('manual_mac_review_evidence_required')
    const digest = hash([id, input.previewDigest, ids ?? null, why, ...(input.force ? [true] : [])])
    return this.store.writeTx(tx => command(tx, key, 'admit_batch', digest, now, () => {
      const selected = selection(tx, id, input.previewDigest, ids)
      const results: AdmissionRow[] = []
      for (const row of selected) {
        const e = row.evidence, best = selectProof(e)
        if (input.force && row.status !== 'ready') {
          const objectRef = manualMac(tx, row, key, why, now)
          results.push({ candidateId: row.candidateId, status: 'admitted', objectRef, reason: null })
          continue
        }
        if (!best || row.status !== 'ready') {
          results.push({ candidateId: row.candidateId, status: row.status, objectRef: row.objectRef, reason: e.deferredReason ?? e.reason })
          continue
        }
        const resolve = decision(tx, e)
        if (resolve.reason) {
          e.reason = resolve.reason
          tx.prepare("UPDATE discovery_candidates SET status='conflict',conflict_asset_ref=?,payload_json=? WHERE candidate_id=?")
            .run(resolve.ref, JSON.stringify(e), row.candidateId)
          results.push({ candidateId: row.candidateId, status: 'conflict', objectRef: null, reason: resolve.reason })
          continue
        }
        const receiptKey = 'admission:' + hash([key, row.candidateId])
        const landing: LandingState = triadComplete(e) ? 'pending_debug' : (e.samples.length > 0 && e.samples.every(s => s.channel === 'outband_redfish') ? 'pending_identity' : 'pending_review')
        const ref = resolve.ref ?? createAsset(tx, e.kind, display(e), 'discovered', receiptKey, why, now, row.candidateId, landing)
        link(tx, ref, e, now)
        if (resolve.ref) promoteIdentity(tx, ref, e, now)
        tx.prepare("UPDATE discovery_candidates SET status='admitted',admitted_asset_ref=? WHERE candidate_id=?").run(ref, row.candidateId)
        results.push({ candidateId: row.candidateId, status: 'admitted', objectRef: ref, reason: null })
      }
      return { batchId: id, items: results }
    }))
  }

  deferBatch(input: { batchId: string; previewDigest: string; requestKey: string; candidateIds: string[]; reason: string }) {
    const id = publicId(input.batchId), key = publicId(input.requestKey), now = Date.now()
    const ids = normalizeSelection(input.candidateIds), why = text(input.reason, 2000) ?? fail('reason_required')
    const digest = hash([id, input.previewDigest, ids, why])
    return this.store.writeTx(tx => command(tx, key, 'defer_batch', digest, now, () => {
      const rows = selection(tx, id, input.previewDigest, ids)
      const items = rows.map((row): AdmissionRow => {
        const reason = row.evidence.deferredReason ?? row.evidence.reason
        if (row.status === 'admitted') return { candidateId: row.candidateId, status: row.status, objectRef: row.objectRef, reason }
        const evidence = { ...row.evidence, deferredReason: why }
        tx.prepare("UPDATE discovery_candidates SET status='deferred',payload_json=? WHERE candidate_id=?")
          .run(JSON.stringify(evidence), row.candidateId)
        return { candidateId: row.candidateId, status: 'deferred', objectRef: null, reason: why }
      })
      return { batchId: id, items }
    }))
  }

  reviewUnpairedMac(input: { batchId: string; previewDigest: string; requestKey: string; candidateId: string; evidenceNote: string }) {
    const id = publicId(input.batchId), key = publicId(input.requestKey), candidateId = publicId(input.candidateId)
    const why = text(input.evidenceNote, 2000) ?? fail('manual_mac_review_evidence_required')
    const now = Date.now(), digest = hash([id, input.previewDigest, candidateId, why])
    return this.store.writeTx(tx => command(tx, key, 'review_unpaired_mac', digest, now, () => {
      const row = selection(tx, id, input.previewDigest, [candidateId])[0]!
      const ref = manualMac(tx, row, key, why, now)
      const item: AdmissionRow = { candidateId, status: 'admitted', objectRef: ref, reason: null }
      return { batchId: id, item }
    }))
  }

  manualRegister(input: { requestKey: string; asset: ManualAsset; reason?: string }) {
    const key = publicId(input.requestKey), name = text(input.asset?.displayName, 253) ?? fail('asset_name_required')
    const asset = input.asset
    if (!KINDS.includes(asset.kind)) return fail('invalid_asset_kind')
    const addr = asset.address === undefined ? null : text(asset.address, 64)
    if (asset.address !== undefined && (!addr || isIP(addr) === 0)) return fail('invalid_asset_address')
    const why = input.reason === undefined ? 'Manual offline registration confirmed' : text(input.reason, 2000) ?? fail('reason_required')
    const manual = { address: addr, serial: canonicalSerial(asset.hardware?.serial), systemUuid: canonicalUuid(asset.hardware?.systemUuid),
      annotatedMac: text(asset.hardware?.permanentMac, 17) }
    const digest = hash([asset.kind, name, manual, why])
    const now = Date.now()
    return this.store.writeTx(tx => command(tx, key, 'manual_register', digest, now, () => {
      const ref = createAsset(tx, asset.kind, name, 'manual', 'manual:' + hash(key), why, now, null)
      insertManualAlias(tx, ref, now)
      tx.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES(?,?,'manual',?,?,?)")
        .run(randomUUID(), ref, now, now, JSON.stringify(manual))
      return { objectRef: ref, lifecycleState: 'pending_review' as const, sourceMode: 'manual' as const }
    }))
  }
}
