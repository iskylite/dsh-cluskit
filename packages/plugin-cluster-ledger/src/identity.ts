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
  /** Original user-specified discovery target (hostname or IP) from the provider row. */
  target?: string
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
  details?: { manufacturer?: string; model?: string; os?: string; kernel?: string; cpu?: string; memoryKiB?: number; reportedHostname?: string; nodeType?: string; superpodProduct?: string; bmcAddress?: string }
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
type PrimaryKind = ProofKind | 'unknown'
type Proof = { kind: ProofKind; value: string; paired: boolean }
type Normalized = {
  channel: DiscoveryChannel; sampledAt: number; kind: 'node' | 'switch'
  hostname: string | null; target?: string; address: string | null; serial: string | null; uuid: string | null; macs: string[]
  correlation: string | null; sourceKey: string | null; health: AssetHealth | null
  details: NonNullable<DiscoverySample['details']>
}
type CandidateEvidence = {
  kind: Normalized['kind']; samples: Normalized[]; observationIds: string[]; proofs: Proof[]
  observedSerial: string[]; observedUuid: string[]; observedMac: string[]; reason: string | null; deferredReason?: string
  /** V2: the admissible identity chosen by the SN -> UUID -> first physical MAC ladder. Absent on legacy rows. */
  primary?: Proof | null
  /** V2: serials that were duplicated across candidates and therefore were not used as identity keys. */
  ambiguousSerials?: string[]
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
const cap = 16_384
const fail = (code: string): never => { throw new Error(code) }
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const unique = <T>(items: T[]) => [...new Set(items)].sort()
/** Preserve the hardware's natural port order; sorting would silently pick another NIC. */
const orderedUnique = <T>(items: T[]) => [...new Set(items)]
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
  const address = text(o.address, 64), h = text(o.hostname, 253), t = text(o.target, 253)
  if (o.permanentMacs !== undefined && (!Array.isArray(o.permanentMacs) || o.permanentMacs.length > 64)) fail('invalid_observation_macs')
  // Allowlisted structured inventory fields only; never persist a credential bag or raw provider response.
  const details: NonNullable<DiscoverySample['details']> = {}
  for (const k of ['manufacturer', 'model', 'os', 'cpu', 'reportedHostname', 'nodeType', 'superpodProduct', 'bmcAddress'] as const) {
    const v = text(o.details?.[k], 256)
    if (v) details[k] = v
  }
  if (o.channel === 'inband_ssh' && kernelRelease(o.details?.kernel)) details.kernel = o.details.kernel
  const memory = o.details?.memoryKiB
  if (typeof memory === 'number' && Number.isSafeInteger(memory) && memory >= 0) details.memoryKiB = memory
  const hostTarget = t && isIP(t) === 0 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(t) ? t : null
  return {
    channel: o.channel, sampledAt: stamp(o.sampledAt), kind: o.kind ?? 'node',
    hostname: h && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(h) ? h : null,
    ...(hostTarget ? { target: hostTarget } : {}),
    address: address && isIP(address) !== 0 ? address.toLowerCase() : null,
    serial: canonicalSerial(o.serial), uuid: canonicalUuid(o.systemUuid),
    macs: orderedUnique([o.permanentMac, ...o.permanentMacs ?? []].map(canonicalPermanentMac).filter((x): x is string => x !== null)),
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
  // V2 keeps the physical port order from the sample: the first valid entry is the third tier identity.
  const observedMac = orderedUnique(samples.flatMap(o => o.macs))
  const proofs: Proof[] = [
    ...observedSerial.map(value => ({ kind: 'serial' as const, value, paired: paired(samples, o => o.serial === value) })),
    ...observedUuid.map(value => ({ kind: 'system_uuid' as const, value, paired: paired(samples, o => o.uuid === value) })),
    ...observedMac.map(value => ({ kind: 'ethernet_mac' as const, value, paired: paired(samples, o => o.macs.includes(value)) })),
  ]
  return { kind: samples[0]!.kind, samples, observationIds, proofs, observedSerial, observedUuid, observedMac,
    reason: observedSerial.length > 1 ? 'serial_conflict' : observedUuid.length > 1 ? 'uuid_conflict' : null }
}
function group(samples: Normalized[], batchId: string): CandidateEvidence[] {
  // V2 Patch 2: O(N) hash-indexed Union-Find (replaces O(N^2) nested loops).
  // Never merges by IP or hostname; a shared serial does not merge devices whose
  // UUID or first physical MAC contradicts it (vendor duplicate SN fallback).
  const parent = samples.map((_, i) => i)
  const root = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]! }
    return i
  }
  const union = (a: number, b: number) => { const ra = root(a), rb = root(b); if (ra !== rb) parent[rb] = ra }
  const byUuid = new Map<string, number>()
  const byMac = new Map<string, number>()
  const bySerial = new Map<string, number[]>()
  const correlated = new Map<string, number>()
  for (let i = 0; i < samples.length; i++) {
    const o = samples[i]!
    if (o.uuid) {
      const k = o.kind + '\0' + o.uuid
      const prev = byUuid.get(k)
      if (prev !== undefined) union(i, prev)
      else byUuid.set(k, i)
    }
    const mac0 = o.macs[0]
    if (mac0) {
      const k = o.kind + '\0' + mac0
      const prev = byMac.get(k)
      if (prev !== undefined) union(i, prev)
      else byMac.set(k, i)
    }
    if (o.serial) {
      const k = o.kind + '\0' + o.serial
      const bucket = bySerial.get(k)
      if (bucket) bucket.push(i)
      else bySerial.set(k, [i])
    }
    if (o.sourceKey && o.correlation) {
      const k = JSON.stringify([o.kind, o.sourceKey, 'paired-provider', o.correlation])
      const prev = correlated.get(k)
      if (prev !== undefined) union(i, prev)
      else correlated.set(k, i)
    }
  }
  // Merge serial buckets only when UUID and first MAC do not conflict across members.
  for (const bucket of bySerial.values()) {
    if (bucket.length < 2) continue
    const uuids = new Set<string>()
    const macs = new Set<string>()
    for (const idx of bucket) {
      const s = samples[idx]!
      if (s.uuid) uuids.add(s.uuid)
      if (s.macs[0]) macs.add(s.macs[0])
    }
    if (uuids.size <= 1 && macs.size <= 1) {
      const first = bucket[0]!
      for (let k = 1; k < bucket.length; k++) union(first, bucket[k]!)
    }
  }
  const groups = new Map<number, { samples: Normalized[]; ids: string[] }>()
  samples.forEach((sample, index) => {
    const i = root(index), g = groups.get(i) ?? { samples: [], ids: [] }
    g.samples.push(sample); g.ids.push(observationId(batchId, sample)); groups.set(i, g)
  })
  return [...groups.values()].map(g => evidence(g.samples, g.ids))
}
const observationId = (batchId: string, o: Normalized) => 'obs:' + hash([batchId, o])
/** The proof that authorizes admission under the V2 SN -> UUID -> first physical MAC ladder. */
function admittedProof(e: CandidateEvidence) { return e.primary ?? undefined }
export interface IdentityEvidence {
  observedSerial?: readonly string[]; observedUuid?: readonly string[]; observedMac?: readonly string[]
  reason?: string | null; primary?: { kind: string; value: string } | null
  proofs?: readonly { kind: string; value: string }[]
}
/** V2: any ONE valid tier (SN, mainboard UUID or first physical permanent MAC) is admissible. */
export function hasAdmissibleIdentity(e: IdentityEvidence | null | undefined): boolean
/** V2: the same rule over already persisted aliases, for pending_identity lifecycle promotion. */
export function hasAdmissibleIdentity(d: Tx, ref: string): boolean
export function hasAdmissibleIdentity(first: IdentityEvidence | Tx | null | undefined, ref?: string): boolean {
  if (typeof ref === 'string') return hasAdmissibleAssetIdentity(first as Tx, ref)
  const e = first as IdentityEvidence | null | undefined
  if (!e || e.reason) return false
  if (e.primary !== undefined) return e.primary !== null
  if ((e.observedSerial?.length ?? 0) + (e.observedUuid?.length ?? 0) + (e.observedMac?.length ?? 0) > 0) return true
  return (e.proofs ?? []).some(p => p.kind === 'serial' || p.kind === 'system_uuid' || p.kind === 'ethernet_mac')
}
export function hasAdmissibleAssetIdentity(d: Tx, ref: string): boolean {
  return !!d.prepare(`SELECT 1 FROM discovery_identity_aliases WHERE object_ref=?
    AND alias_kind IN ('serial','system_uuid','ethernet_mac') AND length(trim(alias_value))>0 LIMIT 1`).get(ref)
}
/** 硬件三元组完备：整机 SN、系统 UUID、永久 MAC 三证齐全（只认规范化后的强身份）。 */
export function triadComplete(e: Pick<CandidateEvidence,'observedSerial'|'observedUuid'|'observedMac'> & {samples?: readonly {channel:string}[]}) {
 const both = !e.samples || (e.samples.some(s => s.channel === 'inband_ssh') && e.samples.some(s => s.channel === 'outband_redfish'))
 return both && e.observedSerial.length > 0 && e.observedUuid.length > 0 && e.observedMac.length > 0
}
function promoteIdentity(tx: Tx, ref: string, now: number) {
 if (!hasAdmissibleAssetIdentity(tx, ref)) return
 const a = tx.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)
 if (!a || a.lifecycle_state !== 'pending_identity') return
 const rev = Number(a.revision) + 1
 if (tx.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',revision=?,updated_at=? WHERE object_ref=? AND revision=? AND lifecycle_state='pending_identity'").run(rev, now, ref, rev - 1).changes !== 1) fail('stale_asset_revision')
 tx.prepare("INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) VALUES(?,?,'pending_debug','unknown',?,?)").run(randomUUID(), ref, now, now)
 tx.prepare("INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at) VALUES(?,?,'pending_identity','pending_debug','identity_replenished',?,NULL,?)").run(randomUUID(), ref, 'identity-replenish:' + randomUUID(), now)
}
function decision(tx: Tx, e: CandidateEvidence) {
  const blocked = (reason: string, ref: string | null = null) => ({ ref, reason })
  if (e.reason) return blocked(e.reason)
  const refs = new Set<string>()
  const alias = tx.prepare('SELECT object_ref FROM discovery_identity_aliases WHERE alias_kind=? AND alias_value=?')
  for (const p of e.proofs) {
    const owner = alias.get(p.kind, p.value)
    if (owner) refs.add(String(owner.object_ref))
  }
  if (refs.size > 1) return blocked('cross_asset_identity_conflict')
  const ref = [...refs][0]
  // Legacy evidence kept one-sided UUIDs out of proofs; they still contradict another owner.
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
  return { ref, reason: null }
}
function link(tx: Tx, ref: string, e: CandidateEvidence, now: number, opts: { macAliases?: boolean } = {}) {
  // V2 trusts each canonical tier on its own: single-channel SN, one-sided UUID and the
  // first physical permanent MAC all become aliases. Legacy manual-MAC review can opt out.
  for (const p of e.proofs) {
    if (p.kind === 'ethernet_mac' && opts.macAliases === false) continue
    const prior = tx.prepare('SELECT object_ref,paired FROM discovery_identity_aliases WHERE alias_kind=? AND alias_value=?').get(p.kind, p.value)
    if (prior && prior.object_ref !== ref) fail('cross_asset_identity_conflict')
    if (!prior) tx.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), ref, p.kind, p.value, 1, now)
    else if (prior.paired !== 1) tx.prepare('UPDATE discovery_identity_aliases SET paired=1 WHERE object_ref=? AND alias_kind=? AND alias_value=?').run(ref, p.kind, p.value)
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
  const latestInband = e.samples.filter(o => o.channel === 'inband_ssh').sort((a, b) => b.sampledAt - a.sampledAt)[0]
  const latestAny = [...e.samples].sort((a, b) => b.sampledAt - a.sampledAt)[0]
  const detailSrc = latestInband?.details ?? latestAny?.details
  if (detailSrc) {
    const existing = tx.prepare('SELECT asset_role,attributes_json FROM ops_assets WHERE object_ref=?').get(ref) as { asset_role?: string | null; attributes_json?: string | null } | undefined
    let attrs: Record<string, unknown> = {}
    try {
      const parsed: unknown = existing?.attributes_json ? JSON.parse(String(existing.attributes_json)) : {}
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) attrs = parsed as Record<string, unknown>
    } catch { attrs = {} }
    let changed = false
    for (const k of ['manufacturer', 'model', 'nodeType', 'superpodProduct', 'bmcAddress'] as const) {
      if (detailSrc[k] && attrs[k] !== detailSrc[k]) { attrs[k] = detailSrc[k]; changed = true }
    }
    if (detailSrc.superpodProduct) {
      if (attrs.isSupernode !== true) { attrs.isSupernode = true; changed = true }
    } else if (attrs.isSupernode === undefined && detailSrc.nodeType) {
      attrs.isSupernode = detailSrc.nodeType.startsWith('superpod_')
      changed = true
    }
    const nextRole = detailSrc.nodeType ?? (typeof existing?.asset_role === 'string' && existing.asset_role ? existing.asset_role : null)
    if (changed || nextRole !== (existing?.asset_role ?? null)) {
      tx.prepare('UPDATE ops_assets SET asset_role=?,attributes_json=?,updated_at=? WHERE object_ref=?')
        .run(nextRole, JSON.stringify(attrs), now, ref)
    }
  }
}
function display(e: CandidateEvidence) {
  const ordered = [...e.samples].sort((a, b) => b.sampledAt - a.sampledAt)
  const isHostnameTarget = (s: Normalized) => !!s.target && isIP(s.target) === 0
  // Hostname vs IP precedence: an explicit user-supplied hostname overrides the node's reported hostname;
  // when the user supplied an IP, the node's own reported hostname takes precedence.
  return ordered.find(o => o.channel === 'inband_ssh' && isHostnameTarget(o))?.target ??
    ordered.find(isHostnameTarget)?.target ??
    ordered.find(o => o.channel === 'inband_ssh' && o.hostname)?.hostname ??
    ordered.find(o => o.hostname)?.hostname ??
    ordered.find(o => o.address)?.address ??
    ordered.find(o => o.target)?.target ??
    admittedProof(e)?.value ?? e.proofs[0]?.value ?? 'Unknown hardware'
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
  const ref = createAsset(tx, e.kind, display(e), 'manual', 'manual-mac:' + hash([key, candidateId]), why, now, candidateId, 'pending_debug')
  insertManualAlias(tx, ref, now)
  link(tx, ref, e, now, { macAliases: false })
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
    primary: { kind: r.primary_identity_kind as PrimaryKind, value: String(r.primary_identity_value) },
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
/**
 * V2 identity ladder over the whole batch. A vendor duplicate SN is not an identity conflict:
 * candidates fall back to a unique mainboard UUID and then to their first physical permanent MAC.
 * Only samples with no valid tier, or with an identity that still collides after the fallback,
 * are deferred/conflict.
 */
function resolveCandidates(candidates: CandidateEvidence[], knownAmbiguous: ReadonlySet<string> = new Set()) {
  const serialOwners = new Map<string, CandidateEvidence[]>()
  const uuidOwners = new Map<string, number>()
  const firstMacOwners = new Map<string, number>()
  for (const c of candidates) {
    for (const s of c.observedSerial) {
      const list = serialOwners.get(s)
      if (list) list.push(c); else serialOwners.set(s, [c])
    }
    for (const u of c.observedUuid) uuidOwners.set(u, (uuidOwners.get(u) ?? 0) + 1)
    const mac = c.observedMac[0]
    if (mac) firstMacOwners.set(mac, (firstMacOwners.get(mac) ?? 0) + 1)
  }
  const newlyAmbiguous = new Set<string>()
  for (const c of candidates) {
    const ambiguous = c.observedSerial.filter(s => (serialOwners.get(s)?.length ?? 0) > 1 || knownAmbiguous.has(s))
    if (ambiguous.length) {
      for (const s of ambiguous) if ((serialOwners.get(s)?.length ?? 0) > 1) newlyAmbiguous.add(s)
      c.ambiguousSerials = ambiguous
      const drop = new Set(ambiguous)
      c.proofs = c.proofs.filter(p => !(p.kind === 'serial' && drop.has(p.value)))
    }
  }
  for (const c of candidates) {
    if (c.reason) { c.primary = null; continue }
    const serial = c.observedSerial.length === 1 && !(c.ambiguousSerials?.length) ? c.observedSerial[0]! : null
    const uuid = c.observedUuid.length === 1 && uuidOwners.get(c.observedUuid[0]!) === 1 ? c.observedUuid[0]! : null
    const mac = c.observedMac[0] && firstMacOwners.get(c.observedMac[0]) === 1 ? c.observedMac[0] : null
    if (serial) c.primary = { kind: 'serial', value: serial, paired: c.proofs.some(p => p.kind === 'serial' && p.value === serial && p.paired) }
    else if (uuid) c.primary = { kind: 'system_uuid', value: uuid, paired: c.proofs.some(p => p.kind === 'system_uuid' && p.value === uuid && p.paired) }
    else if (mac) c.primary = { kind: 'ethernet_mac', value: mac, paired: c.proofs.some(p => p.kind === 'ethernet_mac' && p.value === mac && p.paired) }
    else {
      c.primary = null
      c.reason = c.observedSerial.length || c.observedUuid.length || c.observedMac.length
        ? 'cross_candidate_identity_conflict' : 'identity_unavailable'
    }
  }
  const owners = new Map<string, CandidateEvidence>()
  for (const c of candidates) for (const p of c.proofs) {
    const k = JSON.stringify([p.kind, p.value]), earlier = owners.get(k)
    if (earlier && earlier !== c) {
      earlier.reason ??= 'cross_candidate_identity_conflict'
      c.reason ??= 'cross_candidate_identity_conflict'
    }
    owners.set(k, c)
  }
  for (const c of candidates) if (c.reason) c.primary = null
  return newlyAmbiguous
}
export class AssetIdentity {
  constructor(private readonly store: Store) {}

  recordBatch(input: DiscoveryBatch) { return this.store.writeTx(tx => this.ingestIn(tx, input)) }

  /** Server-only entry used by D-09 to append observations and settle the original lease in one transaction. */
  ingestIn(tx: Tx, input: DiscoveryBatch) {
    const batchId = publicId(input.batchId), now = stamp(input.receivedAt ?? Date.now())
    if (!Array.isArray(input.observations) || input.observations.length > cap) return fail('invalid_discovery_batch')
    const normalized = input.observations.map(normalize)
    // Keep the caller's observation order for hardware port order (first MAC), but hash a
    // canonical order so the same batch may be retried in any order.
    const samples = [...new Map(normalized.map(o => [JSON.stringify(o), o])).values()]
    const canonical = [...samples].sort((a, b) => {
      const x = JSON.stringify(a), y = JSON.stringify(b)
      return x < y ? -1 : x > y ? 1 : 0
    })
    const digest = hash(canonical), prior = tx.prepare('SELECT input_digest FROM discovery_identity_batches WHERE batch_id=?').get(batchId)
    if (prior) {
      if (prior.input_digest !== digest) return fail('discovery_batch_conflict')
      return { batchId, observationCount: samples.length, candidateCount: batchRows(tx, batchId).length }
    }
    tx.prepare('INSERT INTO discovery_identity_batches(batch_id,input_digest,received_at) VALUES(?,?,?)').run(batchId, digest, now)
    for (const o of samples) tx.prepare(`INSERT INTO discovery_observations(observation_id,channel,sampled_at,received_at,health,payload_json)
      VALUES(?,?,?,?,?,?)`).run(observationId(batchId, o), o.channel, o.sampledAt, now, o.health, JSON.stringify(o))
    const candidates = group(samples, batchId)
    const allSerials = [...new Set(candidates.flatMap(c => c.observedSerial))]
    const knownAmbiguous = new Set<string>()
    if (allSerials.length) {
      try {
        for (const r of tx.prepare('SELECT serial_value FROM ambiguous_serials WHERE serial_value IN (SELECT value FROM json_each(?))').all(JSON.stringify(allSerials))) {
          knownAmbiguous.add(String(r.serial_value))
        }
      } catch { /* table created by migration 051 */ }
    }
    const newlyAmbiguous = resolveCandidates(candidates, knownAmbiguous)
    if (newlyAmbiguous.size) {
      try {
        const up = tx.prepare(`INSERT INTO ambiguous_serials(serial_value,first_seen_at,sample_count,reason)
          VALUES(?,?,2,'duplicate_oem_serial')
          ON CONFLICT(serial_value) DO UPDATE SET sample_count=sample_count+1`)
        for (const s of newlyAmbiguous) up.run(s, now)
      } catch { /* optional before migration 051 */ }
    }
    const allowEnrichment = input.allowEnrichment !== false && !quarantined(tx)
    let candidateCount = 0
    for (const c of candidates) {
      const primary: { kind: PrimaryKind; value: string } = c.primary ?? c.proofs[0] ??
        { kind: 'unknown', value: 'unidentified:' + hash(c.observationIds) }
      const match = decision(tx, c)
      c.reason ??= match.reason
      let state: CandidateState = c.reason
        ? (c.reason === 'identity_unavailable' ? 'deferred' : 'conflict')
        : c.primary ? 'ready' : 'deferred'
      let attached: string | null = null
      if (state === 'ready' && match.ref && allowEnrichment) {
        link(tx, match.ref, c, now)
        promoteIdentity(tx, match.ref, now)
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
      const forceEligible = (r: ReturnType<typeof batchRows>[number]) => r.status === 'deferred' && canReviewMac(r.evidence)
      const ready = rows.filter(r => r.status === 'ready'), unselected = rows.filter(r => r.status === 'ready' || r.status === 'conflict')
      const deferred = rows.filter(r => r.status === 'deferred'), force = rows.filter(forceEligible)
      return { batchId: id, receivedAt: Number(batch.received_at), previewDigest: batchDigest(id, rows),
        suitableIds: ready.map(r => r.candidateId),
        forceEligibleIds: force.map(r => r.candidateId),
        unselectedIds: unselected.map(r => r.candidateId),
        deferredIds: deferred.map(r => r.candidateId),
        counts: { total: rows.length, ready: ready.length, conflict: rows.filter(r => r.status === 'conflict').length,
          admitted: rows.filter(r => r.status === 'admitted').length, deferred: deferred.length,
          unselected: unselected.length, forceEligible: force.length },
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
        const e = row.evidence, best = admittedProof(e)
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
        // V2: one valid identity tier is enough; admitted nodes are immediately usable in pending_debug.
        const nodeName = display(e)
        const ref = resolve.ref ?? createAsset(tx, e.kind, nodeName, 'discovered', receiptKey, why, now, row.candidateId, 'pending_debug')
        link(tx, ref, e, now)
        if (resolve.ref) promoteIdentity(tx, ref, now)
        if (e.kind === 'node') {
          const samplePod = e.samples.map(s => (s as { pod?: unknown }).pod).find((p): p is string => typeof p === 'string' && p.trim().length > 0)?.trim()
          const derived = samplePod || ((/^p(\d+)/i.exec(nodeName)) ? `POD${/^p(\d+)/i.exec(nodeName)![1]}` : null)
          if (derived) {
            const podKey = derived.toUpperCase()
            const existingPod = tx.prepare("SELECT object_ref FROM ops_assets WHERE kind='pod' AND upper(display_name)=? LIMIT 1").get(podKey) as { object_ref?: string } | undefined
            const podRef = existingPod?.object_ref ?? createAsset(tx, 'pod', podKey, 'discovered', 'pod-group:' + hash([podKey]), '纳管自动按 POD 分组入库', now, null, 'pending_debug')
            const hasEdge = tx.prepare("SELECT 1 FROM asset_topology_relations WHERE child_ref=? AND relation_category='membership' LIMIT 1").get(ref)
            if (!hasEdge) {
              tx.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES(?,?,?,?,?,'{}',1,?)")
                .run(randomUUID(), 'membership', 'physical_parent', podRef, ref, now)
            }
          }
        }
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
