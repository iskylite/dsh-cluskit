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
