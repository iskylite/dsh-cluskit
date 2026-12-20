import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AssistantIdentity,
  discoveryScope,
  openRuntimeStore,
  deriveTaskDisplayState,
} from '@cluskit/plugin-ops-store'
import { createAssistantRuntime } from '../packages/plugin-ops-store/src/index.ts'
import { businessIntent, domainToTaskKind } from '../packages/plugin-ops-store/src/business-intent.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('V2 Patch 2 Phase 3 (AC91)', () => {
  it('supports incident/delivery/serving domains and domainToTaskKind mapping', () => {
    expect(businessIntent({ domain: 'incident', intent: 'investigate', workMode: 'investigation' })?.domain).toBe('incident')
    expect(businessIntent({ domain: 'delivery', intent: 'prepare', workMode: 'confirmation' })?.domain).toBe('delivery')
    expect(businessIntent({ domain: 'serving', intent: 'execute', workMode: 'confirmation' })?.domain).toBe('serving')
    expect(domainToTaskKind('discovery')).toBe('discovery')
    expect(domainToTaskKind('benchmark')).toBe('benchmark')
    expect(domainToTaskKind('incident')).toBe('incident')
    expect(domainToTaskKind('delivery')).toBe('pod_delivery')
    expect(domainToTaskKind('configuration')).toBe('general')
  })

  it('discoveryScope parses multi-POD comma and range nodeset expressions', () => {
    const s1 = discoveryScope('发现 p[2,6,7]c[0-9] 然后纳管')
    expect(s1.invalid).toBe(false)
    expect(s1.targets).toHaveLength(30)
    expect(s1.pods.sort()).toEqual(['POD2', 'POD6', 'POD7'])

    const s2 = discoveryScope('扫描 p[1-250]c[0-9]')
    expect(s2.invalid).toBe(false)
    expect(s2.targets).toHaveLength(2500)
  })

  it('creates task_kind=discovery single-task two-stage loop and reuses unexpired batch on follow-up admission', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p3-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      const id = new AssistantIdentity(db)
      const sessionId = (id.current() ?? id.bind('s-p3')).displaySessionId
      const { assistantInbox } = createAssistantRuntime(db)

      const a1 = assistantInbox.admit({
        sessionId,
        clientMessageId: 'm1',
        content: '发现 p[2,6,7]c[0-9] 然后纳管',
      })
      const c1 = assistantInbox.commit({
        sessionId,
        requestKey: 'rk1',
        decisions: [
          {
            inputId: a1.inputId,
            kind: 'accept',
            title: '发现并纳管 p[2,6,7]c[0-9]',
            quote: '发现 p[2,6,7]c[0-9] 然后纳管',
            business: { domain: 'discovery', intent: 'prepare', workMode: 'draft' },
          },
        ],
      })
      const taskId = c1.results[0]!.taskId!
      const row = db.readTx(d => d.prepare('SELECT task_kind FROM tasks WHERE id=?').get(taskId))
      expect(row?.task_kind).toBe('discovery')

      // Simulate settled discovery batch with pending ready candidates -> stage 2 waiting_admission
      const now = Date.now()
      db.writeTx(d => {
        d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,enabled,handshake_state,revision,created_at,updated_at) VALUES('conn1','c','stdio','{}',1,'healthy',1,?,?)").run(now, now)
        d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,enabled,revision,updated_at) VALUES(?,'once','inband_ssh','conn1','{}','0 0 * * *',1,1,?)").run('once:' + taskId, now)
        d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,settled_at,provider_id,binding_json,version) VALUES('batch-1',?,?,1,0,?,?,'conn1','{}',1)").run('once:' + taskId, 'once:' + taskId, now + 60_000, now)
        d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('cand-1','batch-1','serial','SN-1','ready','{}',?)").run(now)
        d.prepare("UPDATE tasks SET status='waiting_user',status_reason='discovery_result' WHERE id=?").run(taskId)
      })
      const display = db.readTx(d => deriveTaskDisplayState(d, taskId))
      expect(display?.status).toBe('waiting_admission')

      // Follow-up admission request must reuse the exact same discovery task without creating a duplicate task
      const a2 = assistantInbox.admit({
        sessionId,
        clientMessageId: 'm2',
        content: '继续纳管这批设备',
      })
      const c2 = assistantInbox.commit({
        sessionId,
        requestKey: 'rk2',
        decisions: [
          {
            inputId: a2.inputId,
            kind: 'accept',
            title: '继续纳管',
            quote: '继续纳管这批设备',
            business: { domain: 'discovery', intent: 'execute', workMode: 'confirmation' },
          },
        ],
      })
      expect(c2.results[0]!.taskId).toBe(taskId)
      const count = db.readTx(d => Number((d.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n))
      expect(count).toBe(1)
    } finally {
      close()
    }
  })
})
