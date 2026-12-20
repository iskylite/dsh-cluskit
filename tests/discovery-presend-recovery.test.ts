import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetIdentity, DiscoveryService } from '@cluskit/plugin-cluster-ledger'
import { OpsDatabase, bindAssistantIdentityIn, discoveryPreviewIn } from '@cluskit/plugin-ops-store'

const temps: string[] = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-presend-'))
  temps.push(dir)
  const db = new OpsDatabase(join(dir, 'ops.db'), true)
  const connId = '11111111-1111-4111-8111-111111111111'
  const taskId = 'task-presend-1'
  const now = 1_700_000_000_000
  const digest = 'a'.repeat(64)
  db.writeTx(d => {
    bindAssistantIdentityIn(d, 'assistant')
    d.prepare('UPDATE runtime_state SET recovery_quarantine=0, recovery_generation=1 WHERE singleton=1').run()
    d.prepare(`INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,secrets_ciphertext,revision,enabled,handshake_state,last_handshake_at,created_at,updated_at)
      VALUES(?,?,?,?,'ssh_stdio',?,?,1,1,'healthy',?,?,?)`).run(connId, 'cluster-ssh', '集群带内 MCP', 'cluster-ssh-slug', '{}', null, now, now, now)
    for (const tool of ['discover', 'task_status', 'task_stream']) {
      d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_digest,authorization_epoch)
        VALUES(?,?,?,?,1,0,?,1,'read_only',?,1)`).run(connId, tool, tool + ' desc', '{}', digest, digest)
    }
    d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,control_revision,revision,current_contract_revision,created_at,updated_at)
      VALUES(?,?,'discovery',?,?,'waiting_user','input_required','run',1,1,1,?,?)`).run(taskId, 'assistant', '发现 p1c0', '发现 p1c0', now, now)
    d.prepare(`INSERT INTO task_revisions(task_id,revision,canonical_version,contract_json,content_digest,created_at)
      VALUES(?,1,1,?,?,?)`).run(taskId, JSON.stringify({ oneTimeDraft: true, requirements: '发现 p1c0', targets: ['p1c0'] }), 'b'.repeat(64), now)
    d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
      VALUES('run-presend-1',?,1,?,1,1,'owner_accept','req-presend-1',1,'discovery','readonly_worker','running','test-model',1,0,10,10000,?,?)`).run(taskId, 'b'.repeat(64), now, now)
  })
  return { db, connId, taskId, now }
}

describe('discovery pre-send failure recovery & terminal cancellation', () => {
  it('never enters outcome_unknown=1 when dispatch fails before claim() writes submitted_at, and retries to success', async () => {
    const { db, taskId, now } = setupDb()
    let clock = now
    let dispatchCalls = 0
    const provider = {
      discoveryCatalog: () => ({}),
      discoveryCatalogAvailable: () => true,
      planCatalog: () => { throw new Error('unused') },
      readPlannedTool: async () => { throw new Error('unused') },
      dispatchDiscoveryLease: vi.fn(async (leaseId: string) => {
        dispatchCalls++
        if (dispatchCalls === 1) {
          throw new Error('transport_open_failed: cold start timeout')
        }
        db.writeTx(d => d.prepare('UPDATE discovery_scan_leases SET submitted_at=? WHERE lease_id=?').run(clock, leaseId))
        return { task_id: 'remote-ok-1' }
      }),
      observeDiscoveryLease: vi.fn(async () => ({
        found: true,
        task_id: 'remote-ok-1',
        state: 'COMPLETE',
        results_complete: true,
        results: [
          {
            data: {
              asset_discovery: {
                target: 'p1c0',
                observed_at: new Date(clock).toISOString(),
                status: 'succeeded',
                ssh: { hostname: 'p1c0', address: '10.0.1.10', serial: 'SN-P1C0', node_type: 'server' },
              },
            },
          },
          {
            data: {
              discovery_outcome: 'complete',
              total: 1,
              succeeded: 1,
            },
          },
        ],
      })),
    }
    const discovery = new DiscoveryService(db, provider as never, new AssetIdentity(db), () => clock)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    const started = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    await discovery.drain()

    const afterFirstFail = db.readTx(d => ({
      lease: d.prepare('SELECT submitted_at, settled_at, outcome_unknown, version FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!,
      occ: d.prepare('SELECT status, reason FROM discovery_occurrences WHERE lease_id=?').get(started.leaseId)!,
    }))
    expect(dispatchCalls).toBe(1)
    expect(afterFirstFail.lease.submitted_at).toBeNull()
    expect(afterFirstFail.lease.settled_at).toBeNull()
    expect(afterFirstFail.occ.status).toBe('queued')
    expect(String(afterFirstFail.occ.reason)).toContain('transport_open_failed')

    // Before backoff elapses, tick does not re-dispatch immediately.
    clock += 500
    discovery.tick(clock)
    await discovery.drain()
    expect(dispatchCalls).toBe(1)

    // After backoff elapses, tick retries and succeeds cleanly.
    clock += 2_000
    discovery.tick(clock)
    await discovery.drain()

    const afterRetry = db.readTx(d => ({
      lease: d.prepare('SELECT submitted_at, settled_at, outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!,
      occ: d.prepare('SELECT status, reason, observation_count FROM discovery_occurrences WHERE lease_id=?').get(started.leaseId)!,
    }))
    expect(dispatchCalls).toBe(2)
    expect(afterRetry.lease.submitted_at).not.toBeNull()
    expect(afterRetry.occ).toEqual({ status: 'completed', reason: null, observation_count: 1 })
    expect(afterRetry.lease.settled_at).not.toBeNull()
    expect(afterRetry.lease.outcome_unknown).toBe(0)
    expect(afterRetry.occ.status).toBe('completed')
    expect(afterRetry.occ.observation_count).toBe(1)
    await discovery.close()
    db.close()
  })

  it('settles pre-send failures as failed (outcome_unknown=0) after exhausting retries', async () => {
    const { db, taskId, now } = setupDb()
    let clock = now
    const provider = {
      discoveryCatalog: () => ({}),
      discoveryCatalogAvailable: () => true,
      planCatalog: () => { throw new Error('unused') },
      readPlannedTool: async () => { throw new Error('unused') },
      dispatchDiscoveryLease: vi.fn(async () => {
        throw new Error('ssh_handshake_timeout')
      }),
      observeDiscoveryLease: vi.fn(async () => ({ found: false })),
    }
    const discovery = new DiscoveryService(db, provider as never, new AssetIdentity(db), () => clock)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    const started = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    await discovery.drain()

    // Retry 1
    clock += 2_000
    discovery.tick(clock)
    await discovery.drain()
    // Retry 2 (final)
    clock += 4_000
    discovery.tick(clock)
    await discovery.drain()

    const final = db.readTx(d => ({
      lease: d.prepare('SELECT submitted_at, settled_at, outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!,
      occ: d.prepare('SELECT status, reason FROM discovery_occurrences WHERE lease_id=?').get(started.leaseId)!,
    }))
    expect(provider.dispatchDiscoveryLease).toHaveBeenCalledTimes(3)
    expect(provider.observeDiscoveryLease).not.toHaveBeenCalled()
    expect(final.lease.submitted_at).toBeNull()
    expect(final.lease.settled_at).not.toBeNull()
    expect(final.lease.outcome_unknown).toBe(0)
    expect(final.occ.status).toBe('failed')
    expect(final.occ.reason).toBe('ssh_handshake_timeout')
    await discovery.close()
    db.close()
  })

  it('stops polling and settles leases when the owning once:<taskId> task is cancelled', async () => {
    const { db, taskId, now } = setupDb()
    let clock = now
    const observe = vi.fn(async () => ({ found: false }))
    const provider = {
      discoveryCatalog: () => ({}),
      discoveryCatalogAvailable: () => true,
      planCatalog: () => { throw new Error('unused') },
      readPlannedTool: async () => { throw new Error('unused') },
      dispatchDiscoveryLease: vi.fn(async (leaseId: string) => {
        db.writeTx(d => d.prepare('UPDATE discovery_scan_leases SET submitted_at=? WHERE lease_id=?').run(clock, leaseId))
        throw new Error('network_lost_after_send')
      }),
      observeDiscoveryLease: observe,
    }
    const discovery = new DiscoveryService(db, provider as never, new AssetIdentity(db), () => clock)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    const started = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    await discovery.drain()

    const beforeCancel = db.readTx(d => d.prepare('SELECT version, settled_at, outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!)
    expect(beforeCancel.outcome_unknown).toBe(1)
    expect(beforeCancel.settled_at).toBeNull()

    // Cancel task and advance clock past lease expiration.
    db.writeTx(d => d.prepare("UPDATE tasks SET status='cancelled', status_reason='stopped', control_intent='stop' WHERE id=?").run(taskId))
    clock += 60_000
    discovery.reconcilePending(clock)
    await discovery.drain()

    const afterCancel = db.readTx(d => ({
      lease: d.prepare('SELECT version, settled_at FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!,
      occ: d.prepare('SELECT status, reason FROM discovery_occurrences WHERE lease_id=?').get(started.leaseId)!,
    }))
    expect(observe).not.toHaveBeenCalled()
    expect(afterCancel.lease.version).toBe(beforeCancel.version)
    expect(afterCancel.lease.settled_at).not.toBeNull()
    expect(afterCancel.occ.status).toBe('skipped')
    expect(afterCancel.occ.reason).toBe('task_terminal')
    await discovery.close()
    db.close()
  })

  it('caps reconcilePending retries so stale unknown leases cannot loop forever', async () => {
    const { db, taskId, now } = setupDb()
    let clock = now
    const observe = vi.fn(async () => ({ found: false }))
    const provider = {
      discoveryCatalog: () => ({}),
      discoveryCatalogAvailable: () => true,
      planCatalog: () => { throw new Error('unused') },
      readPlannedTool: async () => { throw new Error('unused') },
      dispatchDiscoveryLease: vi.fn(async (leaseId: string) => {
        db.writeTx(d => d.prepare('UPDATE discovery_scan_leases SET submitted_at=? WHERE lease_id=?').run(clock, leaseId))
        throw new Error('network_lost_after_send')
      }),
      observeDiscoveryLease: observe,
    }
    const discovery = new DiscoveryService(db, provider as never, new AssetIdentity(db), () => clock)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId))
    const started = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)
    await discovery.drain()

    for (let i = 0; i < 20; i++) {
      clock += 35_000
      discovery.reconcilePending(clock)
      await discovery.drain()
    }
    const final = db.readTx(d => ({
      lease: d.prepare('SELECT version, settled_at FROM discovery_scan_leases WHERE lease_id=?').get(started.leaseId)!,
      occ: d.prepare('SELECT status, reason FROM discovery_occurrences WHERE lease_id=?').get(started.leaseId)!,
    }))
    expect(Number(final.lease.version)).toBeLessThanOrEqual(12)
    expect(final.lease.settled_at).not.toBeNull()
    expect(final.occ.status).toBe('failed')
    expect(final.occ.reason).toBe('reconcile_timeout')
    await discovery.close()
    db.close()
  })
})
