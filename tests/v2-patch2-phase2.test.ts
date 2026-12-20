import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  foldNodeset,
  unfoldNodeset,
  toTargetSelector,
  openRuntimeStore,
  planRolloutWaves,
  shouldTripCircuitBreaker,
} from '@cluskit/plugin-ops-store'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'
import { AssetIdentity, unlockedPhysicalLeaves } from '@cluskit/plugin-cluster-ledger'
import { aggregateFaultDomainIn } from '@cluskit/plugin-cluskit-ops'
import { archive, gcArchivedReceipts } from '../packages/plugin-ops-mcp/src/security.ts'
import { ExternalSensingService } from '../packages/plugin-ops-ui/src/external-sensing.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('V2 Patch 2 Phase 2 (AC86-AC90)', () => {
  it('AC86: schema 51 creates all 10 composite indexes, UModel columns, ambiguous_serials, and runs scoped WITH RECURSIVE leaf query', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p2-idx-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      expect(latestSchemaVersion).toBeGreaterThanOrEqual(51)
      expect(db.schemaVersion()).toBe(latestSchemaVersion)
      const indexes = new Set(
        db.readTx(d =>
          d.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => String(r.name)),
        ),
      )
      for (const idx of [
        'idx_ops_assets_kind_state',
        'idx_mcp_calls_session_created',
        'idx_mcp_calls_conn_created',
        'idx_mcp_calls_created',
        'idx_physical_holds_active_ref',
        'idx_ops_hold_members_ref',
        'idx_ops_hold_members_op',
        'idx_discovery_candidates_status_created',
        'idx_discovery_observations_received',
        'idx_config_observations_recorded',
      ]) {
        expect(indexes.has(idx)).toBe(true)
      }

      // Seed 200 nodes across 2 PODs and verify scoped leaf resolution works cleanly.
      db.writeTx(d => {
        const now = Date.now()
        const insAsset = d.prepare(
          "INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,source_mode,revision,created_at,updated_at,asset_role,fabric_plane) VALUES(?,?,?,?,'in_service','healthy','manual',1,?,?,?,?)",
        )
        const insRel = d.prepare(
          "INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES(?,'membership','physical_parent',?,?,'{}',1,?)",
        )
        insAsset.run('pod:1', 'pod', 'POD1', null, now, now, null, 'ib')
        insAsset.run('pod:2', 'pod', 'POD2', null, now, now, null, 'ib')
        for (let i = 0; i < 100; i++) {
          insAsset.run(`node:p1c${i}`, 'node', `p1c${i}`, `pk:p1c${i}`, now, now, 'compute_gpu', 'ib')
          insRel.run(`r1:${i}`, 'pod:1', `node:p1c${i}`, now)
          insAsset.run(`node:p2c${i}`, 'node', `p2c${i}`, `pk:p2c${i}`, now, now, 'compute_gpu', 'ib')
          insRel.run(`r2:${i}`, 'pod:2', `node:p2c${i}`, now)
        }
      })
      const pod1Leaves = db.readTx(d => unlockedPhysicalLeaves(d, ['pod:1']))
      expect(pod1Leaves).toHaveLength(100)
      expect(pod1Leaves[0]).toBe('node:p1c0')
    } finally {
      close()
    }
  })

  it('AC87: TargetSelector nodeset fold/unfold + canary/POD rolling wave planning + circuit breaker', () => {
    const names = unfoldNodeset('p[1-250]c[0-9]')
    expect(names).toHaveLength(2500)
    expect(foldNodeset(names)).toBe('p[1-250]c[0-9]')

    const sel = toTargetSelector(unfoldNodeset('p[2,6,7]c[0-9]'))
    expect(sel.kind).toBe('nodeset')
    expect(sel.memberCount).toBe(30)
    if (sel.kind === 'nodeset') expect(sel.expr).toBe('p[2,6,7]c[0-9]')

    const waves = planRolloutWaves(
      names,
      { canaryCount: 2, waveStrategy: 'pod', maxFailureRate: 0.1 },
      ref => ref.match(/^(p\d+)/)?.[1] ?? 'default',
    )
    expect(waves[0]?.isCanary).toBe(true)
    expect(waves[0]?.refs).toHaveLength(2)
    expect(waves.reduce((sum, w) => sum + w.refs.length, 0)).toBe(2500)
    expect(shouldTripCircuitBreaker(8, 2, { maxFailureRate: 0.15 })).toBe(true)
    expect(shouldTripCircuitBreaker(9, 1, { maxFailureRate: 0.15 })).toBe(false)
  })

  it('AC88: fault-domain aggregation collapses 200 switch-affected nodes into 1 parent incident + sensing storm guard', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p2-inc-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      const now = Date.now()
      db.writeTx(d => {
        d.prepare(
          "INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('sw:leaf-1','switch','leaf-1','pk:sw1','in_service','healthy','manual',1,?,?)",
        ).run(now, now)
      })
      const affected = unfoldNodeset('p[1-20]c[0-9]')
      const first = db.writeTx(d =>
        aggregateFaultDomainIn(d, { faultDomainRef: 'sw:leaf-1', affectedRefs: affected.slice(0, 100), now }),
      )
      const second = db.writeTx(d =>
        aggregateFaultDomainIn(d, { faultDomainRef: 'sw:leaf-1', affectedRefs: affected, now: now + 10_000 }),
      )
      expect(first?.incidentId).toBe(second?.incidentId)
      expect(second?.memberCount).toBe(200)
      expect(second?.affectedNodeset).toBe('p[1-20]c[0-9]')
      const count = db.readTx(d => Number((d.prepare('SELECT COUNT(*) AS n FROM incidents').get() as { n: number }).n))
      expect(count).toBe(1)

      let fakeNow = 1000
      const sensing = new ExternalSensingService(() => fakeNow, undefined, { windowMs: 60_000, maxAutoDispatch: 3 })
      sensing.set('auto_readonly')
      expect(sensing.decide({ sourceKind: 'alert', actionKind: 'read', summary: 'a1' }).mode).toBe('dispatch_readonly')
      expect(sensing.decide({ sourceKind: 'alert', actionKind: 'read', summary: 'a2' }).mode).toBe('dispatch_readonly')
      expect(sensing.decide({ sourceKind: 'alert', actionKind: 'read', summary: 'a3' }).mode).toBe('dispatch_readonly')
      expect(sensing.decide({ sourceKind: 'alert', actionKind: 'read', summary: 'a4' }).mode).toBe('storm_degraded')
    } finally {
      close()
    }
  })

  it('AC89: O(N) identity dedup registers cross-batch ambiguous_serials and downgrades to UUID', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p2-id-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      const identity = new AssetIdentity(db)
      const r1 = identity.recordBatch({
        batchId: 'b1',
        receivedAt: 1000,
        allowEnrichment: false,
        observations: [
          { channel: 'inband_ssh', sourceKey: 's1', sampledAt: 1000, address: '10.0.0.1', kind: 'node', serial: 'DUP-OEM-SN', systemUuid: '11111111-1111-4111-8111-111111111111' },
          { channel: 'inband_ssh', sourceKey: 's1', sampledAt: 1000, address: '10.0.0.2', kind: 'node', serial: 'DUP-OEM-SN', systemUuid: '22222222-2222-4222-8222-222222222222' },
        ],
      })
      expect(r1.candidateCount).toBe(2)
      const amb = db.readTx(d => d.prepare("SELECT serial_value FROM ambiguous_serials WHERE serial_value='DUP-OEM-SN'").get())
      expect(amb?.serial_value).toBe('DUP-OEM-SN')

      // Next batch with only one node carrying the same ambiguous OEM SN must automatically downgrade to system_uuid.
      identity.recordBatch({
        batchId: 'b2',
        receivedAt: 2000,
        allowEnrichment: false,
        observations: [
          { channel: 'inband_ssh', sourceKey: 's1', sampledAt: 2000, address: '10.0.0.3', kind: 'node', serial: 'DUP-OEM-SN', systemUuid: '33333333-3333-4333-8333-333333333333' },
        ],
      })
      const c2 = db.readTx(d => d.prepare("SELECT primary_identity_kind,status FROM discovery_candidates WHERE batch_id='b2'").get())
      expect(c2?.status).toBe('ready')
      expect(c2?.primary_identity_kind).toBe('system_uuid')
    } finally {
      close()
    }
  })

  it('AC90: archive GC prunes expired unreferenced receipts and nulls archive_rel_path', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p2-gc-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      const oldRel = archive(home, 'call-old', JSON.stringify({ ok: true }), Date.UTC(2025, 0, 1))
      const now = Date.now()
      db.writeTx(d => {
        d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,enabled,handshake_state,revision,created_at,updated_at) VALUES('c1','conn1','stdio','{}',1,'healthy',1,?,?)").run(now, now)
        d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,archive_rel_path,truncated,status,duration_ms,created_at) VALUES('call-old','c1','discover','s1','{}',?,0,'ok',10,?)").run(oldRel, now - 40 * 86400_000)
      })
      const gc = gcArchivedReceipts(db, home, { ttlDays: 30, now: now + 40 * 86400_000 })
      expect(gc.removedPaths).toContain(oldRel)
      const cleared = db.readTx(d => d.prepare("SELECT archive_rel_path FROM mcp_connection_calls WHERE call_id='call-old'").get())
      expect(cleared?.archive_rel_path).toBeNull()
    } finally {
      close()
    }
  })
})
