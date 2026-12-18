import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssetIdentity, canonicalPermanentMac, canonicalSerial, canonicalUuid, type DiscoverySample } from '../packages/plugin-cluster-ledger/src/identity.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'

const UUID = '4c40af0e-5739-4d5d-b9f1-bc3152a6b495'
const OTHER_UUID = '5d97af8a-6c62-4002-b77d-a42a14423038'
const MAC = '00:11:22:33:44:56'
const sample = (o: Partial<DiscoverySample> = {}): DiscoverySample => ({
  channel: 'inband_ssh', sampledAt: 1000, sourceKey: 'lab-provider', ...o,
})
const nic = (value = MAC) => ({ value, permanent: true, physicalEthernet: true })
const errors: Array<() => void> = []
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-g3-id-'))
  const store = openStore(dir, () => {})
  errors.push(() => { try { store.close() } finally { rmSync(dir, { recursive: true, force: true }) } })
  const service = new AssetIdentity(store.db)
  const stage = (batchId: string, observations: DiscoverySample[]) => {
    service.recordBatch({ batchId, observations, receivedAt: 1700 })
    return service.previewBatch(batchId)
  }
  const admit = (batchId: string, observations: DiscoverySample[]) => {
    const { previewDigest } = stage(batchId, observations)
    return service.admitBatch({ batchId, previewDigest, requestKey: 'admit-' + batchId })
  }
  return { service, db: store.db, stage, admit }
}
afterEach(() => { for (const clean of errors.splice(0).reverse()) clean() })

describe('G3 discovery identities and admission', () => {
  it('does not merge two devices reusing the same IP and hostname; each obtains its own physical key', () => {
    const { db, admit } = fixture()
    const other = { hostname: 'compute17', address: '192.0.2.11' }
    const first = admit('first', [sample({ ...other, serial: ' S-1 ' })]).items[0]
    const second = admit('second', [sample({ ...other, serial: 'S-2' })]).items[0]
    expect(first).toMatchObject({ status: 'admitted', objectRef: expect.stringMatching(/^node:/) })
    expect(second).toMatchObject({ status: 'admitted', objectRef: expect.stringMatching(/^node:/) })
    expect(first?.objectRef).not.toEqual(second?.objectRef)
    const rows = db.readTx(tx => tx.prepare('SELECT object_ref,physical_key,display_name,lifecycle_state FROM ops_assets ORDER BY object_ref').all())
    expect(rows).toHaveLength(2)
    expect(rows.every(r => r.object_ref === r.physical_key && r.display_name === 'compute17' && r.lifecycle_state === 'pending_debug')).toBe(true)
  })

  it('rejects placeholders, uniform or fixed UUIDs and virtual or unsupported MAC sources', () => {
    for (const serial of ['To be filled by O.E.M.', 'Default string', '000-000', 'FFFF', 'None', 'Not Specified']) {
      expect(canonicalSerial(serial)).toBeNull()
    }
    expect(canonicalSerial(' sr-42 ')).toBe('SR-42')
    for (const uuid of ['00000000-0000-0000-0000-000000000000', 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '12345678-1234-1234-1234-123456789abc']) expect(canonicalUuid(uuid)).toBeNull()
    expect(canonicalUuid(UUID.toUpperCase())).toBe(UUID)
    for (const e of [nic('00:00:00:00:00:00'), nic('02:00:00:00:00:07'), nic('01:11:22:33:44:52'),
      nic('00:11:22:33:44:55:66:77'), { ...nic(), virtual: true }, { ...nic(), sriovVf: true },
      { ...nic(), physicalEthernet: false }, { ...nic(), permanent: false }]) expect(canonicalPermanentMac(e)).toBeNull()
    expect(canonicalPermanentMac(nic('00-11-22-33-44-56'))).toBe(MAC)
  })

  it('accepts a one-sided UUID as a valid identity and never merges unrelated devices by IP/name', () => {
    const { db, stage, admit } = fixture()
    const inband = sample({ hostname: 'host', address: '192.0.2.8', systemUuid: UUID })
    const redfish = sample({ ...inband, channel: 'outband_redfish' })
    expect(stage('unpaired', [inband, redfish]).items).toMatchObject([{ status: 'ready', primary: { kind: 'system_uuid', value: UUID } }])
    const trusted = { deviceCorrelation: 'provider-peer-proof' }
    const result = admit('paired', [{ ...inband, ...trusted }, { ...redfish, ...trusted }]).items[0]
    expect(result).toMatchObject({ status: 'admitted' })
    expect(db.readTx(tx => tx.prepare('SELECT alias_kind,alias_value,paired,object_ref FROM discovery_identity_aliases').all())).toEqual([
      { alias_kind: 'system_uuid', alias_value: UUID, paired: 1, object_ref: result?.objectRef },
    ])
    const distinct = stage('same-address', [
      sample({ hostname: 'same', address: '192.0.2.50', systemUuid: OTHER_UUID }),
      sample({ hostname: 'same', address: '192.0.2.50', serial: 'OTHER-SERIAL' }),
    ])
    expect(distinct.items).toHaveLength(2)
    expect(distinct.items.every(i => i.status === 'ready')).toBe(true)
  })

  it('admits a whole pure-MAC batch directly with no force flag or manual note', () => {
    const { db, stage, service } = fixture()
    const firstMacs = Array.from({ length: 13 }, (_, i) => `00:11:22:33:40:${String(10 + i)}`)
    const batch = stage('all-mac', Array.from({ length: 13 }, (_, i) => sample({ permanentMacs: [nic(firstMacs[i]!), nic(`00:11:22:33:41:${String(10 + i)}`)], address: `192.0.2.${i+1}` })))
    expect(batch.items.every(item => item.status === 'ready')).toBe(true)
    expect(batch.suitableIds).toHaveLength(13)
    expect(batch.counts).toMatchObject({ ready: 13, deferred: 0, forceEligible: 0 })
    expect(batch.items.map(item => item.primary.value).sort()).toEqual(firstMacs)
    const result = service.admitBatch({ batchId: batch.batchId, previewDigest: batch.previewDigest, requestKey: 'all-mac-direct' })
    expect(result.items.filter(item => item.status === 'admitted')).toHaveLength(13)
    expect(db.readTx(tx => tx.prepare("SELECT count(*) AS n FROM ops_assets WHERE lifecycle_state='pending_debug'").get())).toEqual({ n: 13 })
  })

  it('admits a lone permanent MAC and keeps matching the same asset when it appears at a new address', () => {
    const { db, stage, service } = fixture()
    const o = sample({ permanentMac: nic(), address: '192.0.2.8' })
    const alone = stage('mac-absent-peer', [o])
    expect(alone.items).toMatchObject([{ status: 'ready', primary: { kind: 'ethernet_mac', value: MAC } }])
    const accepted = service.admitBatch({ ...alone, requestKey: 'unpaired-mac' }).items[0]
    expect(accepted?.status).toBe('admitted')
    expect(db.readTx(tx => tx.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(accepted!.objectRef!))).toEqual({ lifecycle_state: 'pending_debug' })
    expect(db.readTx(tx => tx.prepare('SELECT alias_kind,paired FROM discovery_identity_aliases').all())).toEqual([{ alias_kind: 'ethernet_mac', paired: 1 }])
    const moved = stage('nic-moved', [
      sample({ permanentMac: nic(), address: '192.0.2.121' }),
    ])
    expect(moved.items).toMatchObject([{ status: 'admitted', objectRef: accepted?.objectRef }])
  })

  it('chooses the first physical MAC in input order when several permanent NIC addresses are present', () => {
    const { db, stage, service } = fixture()
    const first = '00:11:22:33:44:57', second = '00:11:22:33:44:56'
    const identity = { address: '192.0.2.8', deviceCorrelation: 'two-physical-cards',
      permanentMacs: [nic(first), nic(second)] }
    const batch = stage('multiple-cards', [
      sample(identity), sample({ ...identity, channel: 'outband_redfish', address: '192.0.2.9' }),
    ])
    expect(batch.items).toMatchObject([{ status: 'ready', primary: { kind: 'ethernet_mac', value: first } }])
    const accepted = service.admitBatch({ ...batch, requestKey: 'multi-mac' }).items[0]
    expect(accepted?.status).toBe('admitted')
    expect(db.readTx(tx => tx.prepare('SELECT alias_value FROM discovery_identity_aliases WHERE alias_kind=\'ethernet_mac\' ORDER BY alias_value').all()))
      .toEqual([{ alias_value: second }, { alias_value: first }])
  })

  it('enriches an OOB-only asset with validated SSH facts while leaving physical key, lifecycle and late health intact', () => {
    const { admit, stage, db, service } = fixture()
    const oob = sample({ channel: 'outband_redfish', serial: 'srv-42', systemUuid: UUID, health: 'degraded', sampledAt: 1400 })
    const ref = admit('oob-only', [oob]).items[0]?.objectRef
    expect(ref).toBeTruthy()
    const before = db.readTx(tx => tx.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref!))
    expect(before).toMatchObject({ health_state: 'degraded', health_sampled_at: 1400, lifecycle_state: 'pending_debug' })
    const repaired = stage('with-inband', [
      sample({ serial: 'srv-42', systemUuid: UUID, hostname: 'new-name', address: '192.0.2.12', details: { os: 'Kylin', cpu: 'CPU fixture', memoryKiB: 4096 }, health: 'healthy', sampledAt: 1000 }),
    ])
    expect(repaired.items).toMatchObject([{ status: 'admitted', objectRef: ref }])
    const after = db.readTx(tx => tx.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref!))
    expect(after).toEqual(before)
    expect(db.readTx(tx => tx.prepare('SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=? ORDER BY alias_kind').all(ref!))).toEqual([
      { alias_kind: 'serial', alias_value: 'SRV-42' }, { alias_kind: 'system_uuid', alias_value: UUID },
    ])
    expect(db.readTx(tx => tx.prepare("SELECT sampled_at,received_at,payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh'").get(ref!)))
      .toMatchObject({ sampled_at: 1000, received_at: 1700, payload_json: expect.stringContaining('Kylin') })
    service.recordBatch({ batchId: 'fresh', receivedAt: 1900, observations: [sample({ serial: 'SRV-42', health: 'unhealthy', sampledAt: 1800 })] })
    expect(db.readTx(tx => tx.prepare('SELECT health_state,health_sampled_at FROM ops_assets WHERE object_ref=?').get(ref!))).toEqual({ health_state: 'unhealthy', health_sampled_at: 1800 })
  })

  it('does not downgrade stronger contradictions or merge through a shared NIC', () => {
    const { admit, stage } = fixture()
    const first = [sample({ serial: 'A-42', systemUuid: UUID, permanentMac: nic(), address: '192.0.2.1' }),
      sample({ channel: 'outband_redfish', serial: 'A-42', systemUuid: UUID, permanentMac: nic(), address: '192.0.2.2' })]
    const ref = admit('strong', first).items[0]?.objectRef
    expect(stage('changed-uuid', [sample({ serial: 'A-42', systemUuid: OTHER_UUID })]).items)
      .toMatchObject([{ status: 'conflict', reason: 'uuid_conflict', conflictAssetRef: ref }])
    const second = admit('other', [sample({ serial: 'B-42' })]).items[0]
    expect(second?.status).toBe('admitted')
    expect(stage('shared-nic', [sample({ serial: 'B-42', permanentMac: nic() })]).items)
      .toMatchObject([{ status: 'conflict', reason: 'cross_asset_identity_conflict' }])
  })

  it('checks the entire immutable batch on submit, persists individual outcomes, and returns the original result for idempotent retries', () => {
    const { db, service, stage, admit } = fixture()
    admit('existing', [
      sample({ serial: 'OLD', systemUuid: UUID }),
      sample({ serial: 'OLD', systemUuid: UUID, channel: 'outband_redfish' }),
    ])
    const target = [
      ...Array.from({ length: 34 }, (_, n) => sample({ serial: 'batch-' + n })),
      sample({ serial: 'OLD', systemUuid: OTHER_UUID }),
      sample({ permanentMac: nic() }),
    ]
    const preview = stage('batch', target)
    // Same input in a different order may be delivered after a retry.
    expect(service.recordBatch({ batchId: 'batch', observations: [...target].reverse() }).observationCount).toBe(36)
    expect(() => service.recordBatch({ batchId: 'batch', observations: target.slice(1) })).toThrow('discovery_batch_conflict')
    const input = { batchId: 'batch', previewDigest: preview.previewDigest, requestKey: 'commit-once' }
    const result = service.admitBatch(input)
    expect(result.items.filter(x => x.status === 'admitted')).toHaveLength(35)
    expect(result.items.filter(x => x.status === 'conflict')).toMatchObject([{ reason: 'uuid_conflict' }])
    expect(result.items.filter(x => x.status === 'deferred')).toEqual([])
    expect(service.admitBatch(input)).toEqual(result)
    expect(() => service.admitBatch({ ...input, reason: 'different' })).toThrow('request_key_conflict')
    expect(() => service.admitBatch({ ...input, requestKey: 'other-commit' })).toThrow('preview_digest_mismatch')
    expect(db.readTx(tx => tx.prepare('SELECT count(*) n FROM asset_lifecycle_receipts').get())).toEqual({ n: 36 })
  })

  it('rechecks aliases in the commit transaction and isolates a conflict that appears after preview', () => {
    const { service, stage, admit } = fixture()
    const observations = (uuid: string) => [
      sample({ serial: 'SAME-CHASSIS', systemUuid: uuid }),
      sample({ channel: 'outband_redfish', serial: 'SAME-CHASSIS', systemUuid: uuid }),
    ]
    const preview = stage('first-preview', [...observations(UUID), sample({ serial: 'UNRELATED-HARDWARE' })])
    expect(preview.items.every(x => x.status === 'ready')).toBe(true)
    const intervening = admit('newer-approved', observations(OTHER_UUID)).items[0]
    const outcome = service.admitBatch({ ...preview, requestKey: 'confirm-original' })
    expect(outcome.items.filter(x => x.status === 'admitted')).toHaveLength(1)
    expect(outcome.items.filter(x => x.status === 'conflict')).toMatchObject([{ reason: 'uuid_conflict' }])
    expect(service.previewBatch('first-preview').items.filter(x => x.status === 'conflict'))
      .toMatchObject([{ conflictAssetRef: intervening?.objectRef }])
  })

  it('defers selected entries with a durable receipt and cannot admit them via an old or all-items preview', () => {
    const { service, stage } = fixture()
    const preview = stage('defer-one', [sample({ serial: 'defer-first' }), sample({ serial: 'defer-second' })])
    const one = preview.items.find(i => i.primary.value === 'DEFER-FIRST')!
    const args = { batchId: preview.batchId, previewDigest: preview.previewDigest, requestKey: 'defer-receipt',
      candidateIds: [one.candidateId], reason: 'Wait for a second hardware check' }
    const deferred = service.deferBatch(args)
    expect(deferred.items).toEqual([{ candidateId: one.candidateId, status: 'deferred', objectRef: null, reason: args.reason }])
    expect(service.deferBatch(args)).toEqual(deferred)
    expect(() => service.deferBatch({ ...args, reason: 'different' })).toThrow('request_key_conflict')
    expect(() => service.admitBatch({ ...preview, requestKey: 'prior-preview' })).toThrow('preview_digest_mismatch')
    const newPreview = service.previewBatch(preview.batchId)
    const result = service.admitBatch({ ...newPreview, requestKey: 'admit-remaining' })
    expect(result.items.filter(row => row.status === 'admitted')).toHaveLength(1)
    expect(result.items).toContainEqual(deferred.items[0])
  })

  it('admits a valid MAC as a first-class identity instead of requiring manual review', () => {
    const { db, service, stage } = fixture()
    const preview = stage('manual-mac', [sample({ permanentMac: nic() }), sample({ serial: 'VERIFIED-SN' })])
    const mac = preview.items.find(i => i.primary.kind === 'ethernet_mac')!
    const serial = preview.items.find(i => i.primary.kind === 'serial')!
    expect(mac.status).toBe('ready')
    expect(serial.status).toBe('ready')
    const result = service.admitBatch({ batchId: preview.batchId, previewDigest: preview.previewDigest, requestKey: 'mac-direct', candidateIds: [mac.candidateId] }).items[0]!
    expect(result).toMatchObject({ candidateId: mac.candidateId, status: 'admitted', objectRef: expect.stringMatching(/^node:/), reason: null })
    expect(db.readTx(tx => tx.prepare('SELECT alias_kind,alias_value,paired FROM discovery_identity_aliases WHERE object_ref=?').all(result.objectRef)))
      .toEqual([{ alias_kind: 'ethernet_mac', alias_value: MAC, paired: 1 }])
    expect(db.readTx(tx => tx.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(result.objectRef))).toEqual({ lifecycle_state: 'pending_debug' })
  })

  it('retains observations without admission while quarantined and does not automatically merge an offline manual asset', () => {
    const { db, service, stage, admit } = fixture()
    const input = { requestKey: 'manual-once', asset: { kind: 'node' as const, displayName: 'Lab target', address: '192.0.2.5', hardware: { serial: 'OFFLINE-42' } } }
    const manual = service.manualRegister(input)
    expect(service.manualRegister(input)).toEqual(manual)
    expect(() => service.manualRegister({ ...input, asset: { ...input.asset, displayName: 'Lab target changed' } })).toThrow('request_key_conflict')
    expect(db.readTx(tx => tx.prepare('SELECT alias_kind FROM discovery_identity_aliases WHERE object_ref=?').all(manual.objectRef))).toEqual([{ alias_kind: 'manual_id' }])
    const scanned = admit('actual-device', [sample({ serial: 'OFFLINE-42', address: input.asset.address })]).items[0]
    expect(scanned?.objectRef).not.toBe(manual.objectRef)
    db.writeTx(tx => { tx.exec('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1') })
    const current = stage('quarantined-observation', [sample({ serial: 'OFFLINE-42', health: 'unhealthy', sampledAt: 4000 })])
    expect(current.items).toMatchObject([{ status: 'ready', objectRef: null }])
    expect(() => service.admitBatch({ ...current, requestKey: 'blocked' })).toThrow('quarantine_active')
    expect(() => service.manualRegister({ ...input, requestKey: 'new-manual' })).toThrow('quarantine_active')
    expect(db.readTx(tx => tx.prepare('SELECT health_state FROM ops_assets WHERE object_ref=?').get(scanned!.objectRef!))).toEqual({ health_state: 'unknown' })
    expect(db.readTx(tx => tx.prepare('SELECT object_ref FROM discovery_observations WHERE sampled_at=4000').get())).toEqual({ object_ref: null })
  })
})
