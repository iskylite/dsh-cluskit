import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetIdentity, DiscoveryService } from '@cluskit/plugin-cluster-ledger'
import {
  OpsDatabase,
  TaskRuntime,
  acquireRuntimeOwner,
  bindAssistantIdentityIn,
  discoveryPreviewIn,
} from '@cluskit/plugin-ops-store'
import { validateWaitsIn } from '../packages/plugin-ops-store/src/run-waits.ts'

const temps: string[] = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

function setupEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-adm-e2e-'))
  mkdirSync(join(dir, 'cluskit'), { recursive: true, mode: 0o700 })
  temps.push(dir)
  const db = new OpsDatabase(join(dir, 'ops.db'), true)
  const connId = '22222222-2222-4222-8222-222222222222'
  const taskId = 'task-e2e-1'
  const now = 1_700_000_000_000
  const digest = 'c'.repeat(64)
  db.writeTx(d => {
    bindAssistantIdentityIn(d, 'assistant')
    d.prepare('UPDATE runtime_state SET recovery_quarantine=0, recovery_generation=1 WHERE singleton=1').run()
    d.prepare(`INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,secrets_ciphertext,revision,enabled,handshake_state,last_handshake_at,created_at,updated_at)
      VALUES(?,?,?,?,'ssh_stdio',?,?,1,1,'healthy',?,?,?)`).run(connId, 'cluskit-inband', '内网发现网关', 'inband-gw', '{}', null, now, now, now)
    for (const tool of ['discover', 'task_status', 'task_stream']) {
      d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_digest,authorization_epoch)
        VALUES(?,?,?,?,1,0,?,1,'read_only',?,1)`).run(connId, tool, tool, '{}', digest, digest)
    }
    d.prepare(`INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,control_revision,revision,current_contract_revision,created_at,updated_at)
      VALUES(?,?,'discovery',?,?,'active','running','run',1,1,1,?,?)`).run(taskId, 'assistant', '发现并纳管 p1c0,p1c1', '发现并纳管 p1c0,p1c1', now, now)
    d.prepare(`INSERT INTO task_revisions(task_id,revision,canonical_version,contract_json,content_digest,created_at)
      VALUES(?,1,1,?,?,?)`).run(taskId, JSON.stringify({ oneTimeDraft: true, requirements: '发现并纳管 p1c0,p1c1', targets: ['p1c0', 'p1c1'] }), 'd'.repeat(64), now)
    d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at)
      VALUES('run-1',?,1,?,1,1,'owner_accept','req-1',1,'discovery','readonly_worker','running','test-model',1,0,10,10000,?,?)`).run(taskId, 'd'.repeat(64), now, now)
  })
  return { dir, db, connId, taskId, now }
}

describe('discovery -> worker -> admission E2E (real SQLite ops.db)', () => {
  it('resolves discovery source by UUID, name, display_name, and public_slug', () => {
    const { db, connId, taskId } = setupEnv()
    for (const selector of [connId, 'cluskit-inband', '内网发现网关', 'inband-gw']) {
      const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId, selector))
      expect(preview.connectionId).toBe(connId)
    }
    db.close()
  })

  it('does not overwrite tasks.status when an active Worker Run exists, supports discovery_lease wait, and admits with valid POD topology edge', async () => {
    const { dir, db, taskId, now } = setupEnv()
    const identity = new AssetIdentity(db)
    const provider = {
      discoveryCatalog: () => ({}),
      discoveryCatalogAvailable: () => true,
      planCatalog: () => { throw new Error('unused') },
      readPlannedTool: async () => { throw new Error('unused') },
      dispatchDiscoveryLease: vi.fn(async (leaseId: string) => {
        db.writeTx(d => d.prepare('UPDATE discovery_scan_leases SET submitted_at=? WHERE lease_id=?').run(now, leaseId))
        return { task_id: 'remote-e2e-1' }
      }),
      observeDiscoveryLease: vi.fn(async () => ({
        found: true,
        task_id: 'remote-e2e-1',
        state: 'COMPLETE',
        results_complete: true,
        results: [
          {
            data: {
              asset_discovery: {
                target: 'p1c0',
                observed_at: new Date(now).toISOString(),
                status: 'succeeded',
                ssh: { hostname: 'p1c0', address: '10.0.1.10', serial: 'SN-E2E-P1C0', node_type: 'server' },
              },
            },
          },
          {
            data: {
              asset_discovery: {
                target: 'p1c1',
                observed_at: new Date(now).toISOString(),
                status: 'succeeded',
                ssh: { hostname: 'p1c1', address: '10.0.1.11', serial: 'SN-E2E-P1C1', node_type: 'server' },
              },
            },
          },
          {
            data: {
              discovery_outcome: 'complete',
              total: 2,
              succeeded: 2,
            },
          },
        ],
      })),
    }
    const discovery = new DiscoveryService(db, provider as never, identity, () => now)
    const preview = db.readTx(d => discoveryPreviewIn(d, 'assistant', taskId, '内网发现网关'))
    const started = discovery.scanOnce('assistant', taskId, preview.digest, 1, 1)

    // Verify run-waits.ts accepts external_operation bound to this task's discovery lease.
    expect(() => db.readTx(d => {
      const run = d.prepare('SELECT * FROM task_runs WHERE run_id=?').get('run-1')!
      validateWaitsIn(d, run, {
        kind: 'waiting',
        summary: '等待发现扫描完成',
        evidenceRefs: [],
        waits: [{ kind: 'external_operation', targetRef: 'discovery_lease:' + started.leaseId, targetVersion: 1 }],
      } as never, now)
    })).not.toThrow()

    await discovery.drain()

    // Worker Run is still active -> discovery.ts must NOT mutate tasks.status to waiting_user.
    const taskAfterObserve = db.readTx(d => d.prepare('SELECT status, status_reason FROM tasks WHERE id=?').get(taskId)!)
    expect(taskAfterObserve).toEqual({ status: 'active', status_reason: 'running' })

    // Left-pane A2UI card / previewBatch -> admitBatch for p1c0
    const batch1 = identity.previewBatch(started.leaseId)
    expect(batch1.counts.ready).toBe(2)
    const p1c0 = batch1.items.find(i => i.displayName === 'p1c0')!
    const adm1 = identity.admitBatch({
      batchId: started.leaseId,
      previewDigest: batch1.previewDigest,
      requestKey: 'card-admit-p1c0',
      candidateIds: [p1c0.candidateId],
      reason: '左侧卡片批量纳管',
    })
    expect(adm1.items[0]?.status).toBe('admitted')

    // Right-dock admitDiscoveryBatch exact field contract (item.status & item.candidateId)
    const batch2 = identity.previewBatch(started.leaseId)
    const remainingIds = batch2.items
      .filter(item => item.status === 'ready')
      .map(item => item.candidateId)
    expect(remainingIds).toHaveLength(1)
    const adm2 = identity.admitBatch({
      batchId: started.leaseId,
      previewDigest: batch2.previewDigest,
      requestKey: 'dock-admit-remaining',
      candidateIds: remainingIds,
      reason: '右侧栏确认纳管剩余设备',
    })
    expect(adm2.items[0]?.status).toBe('admitted')

    // Verify ops_assets and asset_topology_relations persisted properly with valid schema & CHECK enum.
    const assets = db.readTx(d => d.prepare('SELECT kind, display_name, lifecycle_state FROM ops_assets ORDER BY kind, display_name').all())
    expect(assets).toEqual([
      { kind: 'node', display_name: 'p1c0', lifecycle_state: 'pending_debug' },
      { kind: 'node', display_name: 'p1c1', lifecycle_state: 'pending_debug' },
      { kind: 'pod', display_name: 'POD1', lifecycle_state: 'pending_debug' },
    ])
    const edges = db.readTx(d => d.prepare('SELECT relation_category, relation_type, parent_ref, child_ref FROM asset_topology_relations').all())
    expect(edges).toHaveLength(2)
    for (const edge of edges) {
      expect(edge.relation_category).toBe('membership')
      expect(edge.relation_type).toBe('physical_parent')
      expect(String(edge.parent_ref).startsWith('pod:')).toBe(true)
      expect(String(edge.child_ref).startsWith('node:')).toBe(true)
    }

    // Verify TaskRuntime.observeWait accepts settled discovery lease evidence.
    db.writeTx(d => {
      d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('grp-disc','run-1',1,'all','resume','blocked','blocked')").run()
      d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES('wait-disc','grp-disc','external_operation',?,1,NULL,'open',NULL)").run('discovery_lease:' + started.leaseId)
      d.prepare("UPDATE task_runs SET state='waiting' WHERE run_id='run-1'").run()
    })
    const owner = acquireRuntimeOwner(dir, 'embedded')
    const runtime = new TaskRuntime(db, owner, () => now + 1000)
    const waitResult = runtime.observeWait({
      source: 'runtime:external_operation',
      eventId: 'ev-disc-1',
      waitId: 'wait-disc',
      targetVersion: 1,
      evidenceRef: 'discovery_lease:' + started.leaseId,
    })
    expect(waitResult.successorRunId).toBeTruthy()
    owner.close()
    await discovery.close()
    db.close()
  })
})
