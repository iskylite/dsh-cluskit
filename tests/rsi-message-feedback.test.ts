import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssistantIdentity, openRuntimeStore, openStore } from '../packages/plugin-ops-store/src/index.ts'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'
import { listPolicyHistoryIn, seedPolicy, stageDetailedPolicy } from '../packages/plugin-ops-ui/src/policy.ts'
import { listMessageFeedback, recordMessageFeedback } from '../packages/plugin-rsi-eval/src/message-feedback.ts'

const dirs: string[] = []
function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cluskit-rsi-feedback-')))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('local RSI message feedback (migration 040) and embedded-only runtime', () => {
  it('stores local thumbs up/down/correction in ops.db and blocks credentials or quarantine writes', () => {
    const dir = tempDir()
    const store = openStore(dir, () => {})
    const db = store.db
    try {
      expect(db.schemaVersion()).toBe(latestSchemaVersion)
 expect(latestSchemaVersion).toBeGreaterThanOrEqual(47)
      new AssistantIdentity(db).bind('assistant-main')

      let clock = 1000
      const now = () => ++clock

      const up = recordMessageFeedback(db, {
        messageId: 'msg-1',
        rating: 'up',
        excerpt: '已核对 10.0.0.1 网卡链路状态正常',
      }, null, now)
      expect(up).toMatchObject({
        messageId: 'msg-1',
        rating: 'up',
        note: '',
      })

      const down = recordMessageFeedback(db, {
        messageId: 'msg-1',
        rating: 'down',
        note: '先确认 RoCE 端口再建议重启',
        excerpt: '已核对 10.0.0.1 网卡链路状态正常',
      }, null, now)
      expect(down).toMatchObject({
        messageId: 'msg-1',
        rating: 'down',
        note: '先确认 RoCE 端口再建议重启',
      })

      const correction = recordMessageFeedback(db, {
        messageId: 'msg-2',
        rating: 'correction',
        note: '遇到 NCCL timeout 先查 PFC 计数',
        excerpt: '建议直接重启训练任务',
      }, 'cand-1', now)
      expect(correction).toMatchObject({
        messageId: 'msg-2',
        rating: 'correction',
        candidateId: 'cand-1',
      })

      const all = listMessageFeedback(db).items
      expect(all.map(x => [x.messageId, x.rating])).toEqual([
        ['msg-2', 'correction'],
        ['msg-1', 'down'],
      ])

      expect(() => recordMessageFeedback(db, {
        messageId: 'msg-3',
        rating: 'down',
        note: 'Bearer sk-1234567890abcdef1234567890abcdef',
      }, null, now)).toThrow()

      const cleared = recordMessageFeedback(db, {
        messageId: 'msg-1',
        rating: 'clear',
      }, null, now)
      expect(cleared).toEqual({ cleared: true, messageId: 'msg-1' })
      expect(listMessageFeedback(db).items.map(x => x.messageId)).toEqual(['msg-2'])

      db.writeTx(tx => {
        tx.exec('UPDATE runtime_state SET recovery_quarantine=1,recovery_generation=2 WHERE singleton=1')
      })
      expect(() => recordMessageFeedback(db, {
        messageId: 'msg-4',
        rating: 'up',
      }, null, now)).toThrow('quarantine_active')
    } finally {
      store.close()
    }
  })

  it('always opens store in embedded mode even when stale cluskit-control-plane.json exists', () => {
    const home = tempDir()
    writeFileSync(join(home, 'cluskit-control-plane.json'), JSON.stringify({ version: 1, cognition: { profile: 'ops-cognition' } }), { mode: 0o600 })
    const handle = openRuntimeStore(home, 'ui', () => {})
    try {
      expect(handle.controlPlane.role).toBe('embedded')
      expect(handle.controlPlane.cognition).toBeUndefined()
      expect(handle.db.schemaVersion()).toBe(latestSchemaVersion)
    } finally {
      handle.close()
    }
  })

  it('records model policy revisions in ops.db and supports rollback staging', () => {
    const dir = tempDir()
    const store = openStore(dir, () => {})
    try {
      store.db.writeTx(tx => {
        seedPolicy(tx, { provider: 'deepseek', model: 'deepseek-chat' }, 100)
        stageDetailedPolicy(tx, { mode: 'single_model', router: null, worker: 'deepseek/deepseek-reasoner', eval: null }, 1, 200)
        stageDetailedPolicy(tx, { mode: 'staged_routing', router: 'deepseek/deepseek-chat', worker: 'deepseek/deepseek-reasoner', eval: null }, 2, 300)
      })
      const history = store.db.readTx(tx => listPolicyHistoryIn(tx))
      expect(history.map(h => [h.revision, h.profile.mode])).toEqual([
        [3, 'staged_routing'],
        [2, 'single_model'],
        [1, 'staged_routing'],
      ])
    } finally {
      store.close()
    }
  })
})
