import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openRuntimeStore } from '@cluskit/plugin-ops-store'
import { assembleWorkingContext } from '@cluskit/plugin-rsi-eval'
import { createSubagentManager, selectToolAssemblyMode } from '@cluskit/plugin-ops-ui'

const dirs: string[] = []
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'cluskit-v2-s2-ctx-'))
  dirs.push(dir)
  return openRuntimeStore(dir, 'embedded')
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('V2 Stage 2 — WorkingContext & Controlled Subagents', () => {
  it('assembles UModel subgraph, recentNodeActivity, and ContextManifest', () => {
    const rt = tempDb()
    const db = rt.db
    db.writeTx((tx) => {
      tx.prepare(
        `INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,physical_key,created_at,updated_at)
         VALUES('node:p1c9','node','p1c9','pending_debug','sn:ABC123',1000,2000)`,
      ).run()
    })

    const ctx = assembleWorkingContext(
      { readTx: db.readTx.bind(db) },
      { sessionId: 'sess_ctx', targetRefs: ['node:p1c9'], clusterScope: 'pod1', domain: 'configuration' },
    )
    expect(ctx.umodelSubgraph).toHaveLength(1)
    expect(ctx.umodelSubgraph[0]?.displayName).toBe('p1c9')
    expect(ctx.manifest.counts.assets).toBe(1)
    expect(ctx.manifest.sources).toContain('ops_assets')
    expect(ctx.promptBlock).toContain('p1c9')
    rt.close()
  })

  it('includes recent same-session task conclusions and labels fallback asset subgraph', () => {
    const rt = tempDb()
    const db = rt.db
    db.writeTx((tx) => {
      tx.prepare(
        `INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,physical_key,created_at,updated_at)
         VALUES('node:p2c3','node','p2c3','in_service','sn:P2C3',1000,3000)`,
      ).run()

      const seedTask = (
        id: string,
        sessionId: string,
        title: string,
        status: string,
        reason: string,
        updatedAt: number,
        reports: Array<{ id: string; kind: string; body: Record<string, unknown>; appliedAt: number | null; staleReason: string | null; storedAt: number }>,
      ) => {
        tx.prepare(
          `INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at)
           VALUES(?,?,'general',?,'req',?,?,?,?)`,
        ).run(id, sessionId, title, status, reason, updatedAt - 100, updatedAt)
        const runId = `run_${id}`
        const assignmentId = `asg_${id}`
        tx.prepare(
          `INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at)
           VALUES(?,?,1,'hash',1,1,'manual',?,1,'initial','readonly_worker','completed',1,0,?,?)`,
        ).run(runId, id, `cause_${id}`, updatedAt - 100, updatedAt)
        tx.prepare(
          `INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at)
           VALUES(?,?,?,'epoch_1',?,1,'ended',?,?)`,
        ).run(assignmentId, runId, id, `exec_${id}`, updatedAt - 90, updatedAt)
        for (const r of reports) {
          tx.prepare(
            `INSERT INTO run_results(result_id,assignment_id,request_key,kind,body_json,body_hash,input_watermark,stored_at,applied_at,stale_reason)
             VALUES(?,?,?,?,?,?,?,?,?,?)`,
          ).run(r.id, assignmentId, `rk_${r.id}`, r.kind, JSON.stringify(r.body), `bh_${r.id}`, 0, r.storedAt, r.appliedAt, r.staleReason)
        }
      }

      // Same-session task with committed ready report + ignored newer progress report
      seedTask('T-0002', 'sess_a', '检查 POD2 空闲节点', 'waiting_user', 'acceptance_required', 2000, [
        {
          id: 'res_0002_ready',
          kind: 'ready',
          body: { summary: '空闲节点共 4 台：p2c0、p2c2、p2c5、p2c6', targetOutcome: { ok: ['p2c0', 'p2c2', 'p2c5', 'p2c6'], failed: [] } },
          appliedAt: 2000,
          staleReason: null,
          storedAt: 1990,
        },
        {
          id: 'res_0002_prog',
          kind: 'progress',
          body: { summary: 'PROGRESS_SHOULD_NOT_APPEAR' },
          appliedAt: 2010,
          staleReason: null,
          storedAt: 2010,
        },
      ])

      // Same-session task with stale report only (must be excluded)
      seedTask('T-0001', 'sess_a', '过期任务', 'completed', 'completed', 1500, [
        {
          id: 'res_0001_stale',
          kind: 'ready',
          body: { summary: 'STALE_SHOULD_NOT_APPEAR' },
          appliedAt: 1500,
          staleReason: 'superseded',
          storedAt: 1490,
        },
      ])

      // Different session task (must be isolated)
      seedTask('T-OTHER', 'sess_b', '其他会话任务', 'completed', 'completed', 2500, [
        {
          id: 'res_other',
          kind: 'ready',
          body: { summary: 'OTHER_SESSION_SHOULD_NOT_APPEAR' },
          appliedAt: 2500,
          staleReason: null,
          storedAt: 2490,
        },
      ])

      // Current follow-up task (own report must be excluded)
      seedTask('T-0003', 'sess_a', '检查空闲节点带外固件版本', 'active', 'running', 3000, [
        {
          id: 'res_0003_self',
          kind: 'ready',
          body: { summary: 'SELF_REPORT_SHOULD_NOT_APPEAR' },
          appliedAt: 3000,
          staleReason: null,
          storedAt: 2990,
        },
      ])
    })

    const ctx = assembleWorkingContext(
      { readTx: db.readTx.bind(db) },
      { sessionId: 'sess_a', taskId: 'T-0003', domain: 'configuration' },
    )

    expect(ctx.manifest.sources).toContain('run_results')
    expect(ctx.promptBlock).toContain('【同会话近期任务结论（只读背景）】')
    expect(ctx.promptBlock).toContain('T-0002')
    expect(ctx.promptBlock).toContain('空闲节点共 4 台：p2c0、p2c2、p2c5、p2c6')
    expect(ctx.promptBlock).toContain('[ok=p2c0,p2c2,p2c5,p2c6]')
    expect(ctx.promptBlock).toContain('【本地资产子图（未指定目标时的近期台账参考，非显式目标范围）】')
    expect(ctx.promptBlock.indexOf('【同会话近期任务结论（只读背景）】')).toBeLessThan(
      ctx.promptBlock.indexOf('【本地资产子图（未指定目标时的近期台账参考，非显式目标范围）】'),
    )
    expect(ctx.promptBlock).not.toContain('PROGRESS_SHOULD_NOT_APPEAR')
    expect(ctx.promptBlock).not.toContain('STALE_SHOULD_NOT_APPEAR')
    expect(ctx.promptBlock).not.toContain('OTHER_SESSION_SHOULD_NOT_APPEAR')
    expect(ctx.promptBlock).not.toContain('SELF_REPORT_SHOULD_NOT_APPEAR')
    rt.close()
  })

  it('enforces Subagent budget <= 3, read-only tool subset, target subset, and parent abort', async () => {
    const parentCtrl = new AbortController()
    const mgr = createSubagentManager({
      parentTaskId: 'task_1',
      parentTargets: ['p1c1', 'p1c2', 'p1c3'],
      parentReadOnlyTools: ['cluset', 'pping', 'nhc'],
      maxSubagents: 3,
      parentSignal: parentCtrl.signal,
      executor: async ({ objective, signal }) => {
        if (objective === 'slow') {
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 5000)
            signal.addEventListener('abort', () => {
              clearTimeout(t)
              reject(new Error('aborted'))
            })
          })
        }
        return { summary: `done:${objective}` }
      },
    })

    expect(() =>
      mgr.spawn({ objective: 'bad-tool', targetSubset: ['p1c1'], allowedTools: ['run'] }),
    ).toThrow('subagent_tool_must_be_readonly_subset')

    expect(() =>
      mgr.spawn({ objective: 'bad-target', targetSubset: ['p1c99'], allowedTools: ['nhc'] }),
    ).toThrow('subagent_target_scope_exceeded')

    const s1 = mgr.spawn({ objective: 'check-1', targetSubset: ['p1c1'], allowedTools: ['nhc'] })
    const s2 = mgr.spawn({ objective: 'check-2', targetSubset: ['p1c2'], allowedTools: ['pping'] })
    const s3 = mgr.spawn({ objective: 'slow', targetSubset: ['p1c3'], allowedTools: ['cluset'] })
    expect(() =>
      mgr.spawn({ objective: 'overflow', targetSubset: ['p1c1'], allowedTools: ['nhc'] }),
    ).toThrow('subagent_budget_exceeded')

    await mgr.wait([s1.subagentId, s2.subagentId])
    expect(mgr.readResult(s1.subagentId).status).toBe('completed')
    expect(mgr.readResult(s2.subagentId).summary).toBe('done:check-2')

    parentCtrl.abort('parent_cancelled')
    await mgr.wait([s3.subagentId])
    expect(mgr.readResult(s3.subagentId).status).toBe('aborted')
  })

  it('switches tool assembly mode at threshold 30', () => {
    expect(selectToolAssemblyMode(20).mode).toBe('full_inline')
    expect(selectToolAssemblyMode(30).mode).toBe('full_inline')
    expect(selectToolAssemblyMode(31).mode).toBe('deferred_load')
  })
})
