import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { OpsDatabase, AssistantIdentity, discoveryPreviewIn, discoveryPreviewByDigestIn } from '../packages/plugin-ops-store/src/index.ts'

describe('discovery_scan immutable_run_binding regression', () => {
  it('supports overrideTargets with nodeset p[2,6,7]c[0-9] without mutating task_runs.contract_hash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cluskit-disc-immut-'))
    const db = new OpsDatabase(join(dir, 'ops.db'), true)
    try {
      const now = Date.now()
      const identity = new AssistantIdentity(db, () => now)
      const sessionId = 'session-cluskit-test'
      identity.bind(sessionId)
      const taskId = 'task-disc-1'
      const runId = 'run-disc-1'
      const reqText = '发现 p[2,6,7]c[0-9]，按照POD分好，然后纳管'
      const contractJson = JSON.stringify({ oneTimeDraft: true, targets: ['p[2,6,7]c[0-9]'] })
      const contractDigest = createHash('sha256').update(contractJson).digest('hex')

      db.writeTx(d => {
        d.prepare("INSERT INTO tasks (id, session_id, title, requirements, status, status_reason, control_intent, revision, control_revision, current_contract_revision, task_kind, created_at, updated_at) VALUES (?, ?, '发现 p[2,6,7]c[0-9]', ?, 'active', 'running', 'run', 1, 1, 1, 'discovery', ?, ?)").run(taskId, sessionId, reqText, now, now)
        d.prepare("INSERT INTO task_revisions (task_id, revision, canonical_version, contract_json, content_digest, created_at) VALUES (?, 1, 1, ?, ?, ?)").run(taskId, contractJson, contractDigest, now)
        d.prepare("INSERT INTO task_runs (run_id, task_id, contract_revision, contract_hash, control_revision, generation, cause_kind, cause_ref, cause_version, stage, purpose, model_ref, policy_revision, input_watermark, call_limit, token_limit, state, created_at, updated_at) VALUES (?, ?, 1, ?, 1, 1, 'user', 'in-1', 1, 'execute', 'readonly_worker', 'm', 1, 0, 50, 100000, 'running', ?, ?)").run(runId, taskId, contractDigest, now, now)

        d.prepare("INSERT INTO mcp_connections (id, name, transport, config_json, env_allowlist_json, enabled, handshake_state, revision, expose_to_normal_session, created_at, updated_at) VALUES ('conn-1', 'Cluskit2-MCP', 'ssh_stdio', '{\"host\":\"10.2.209.201\"}', '[]', 1, 'healthy', 1, 0, ?, ?)").run(now, now)
        for (const tool of ['discover', 'task_status', 'task_stream']) {
          const dig = createHash('sha256').update(tool).digest('hex')
          d.prepare("INSERT INTO mcp_connection_tools (connection_id, tool_name, input_schema_json, definition_digest, authorized, authorized_mode, authorized_digest, authorization_epoch, schema_error, expose_to_normal_session) VALUES ('conn-1', ?, '{}', ?, 1, 'read_only', ?, 1, NULL, 0)").run(tool, dig, dig)
        }
      })

      const preview = db.readTx(d => discoveryPreviewIn(d, sessionId, taskId, undefined, ['p[2,6,7]c[0-9]']))
      expect(preview.targets).toHaveLength(30)
      expect(preview.pods.sort()).toEqual(['POD2', 'POD6', 'POD7'])
      expect(preview.connectionId).toBe('conn-1')

      // Verify excludeTargets works cleanly via overrideTargets AND digest pin recomputes cleanly for scanOnce
      const excludedTargets = preview.targets.filter(t => t !== 'p2c0')
      const excluded = db.readTx(d => discoveryPreviewIn(d, sessionId, taskId, undefined, excludedTargets))
      expect(excluded.targets).toHaveLength(29)
      const pinned = db.readTx(d => discoveryPreviewByDigestIn(d, sessionId, taskId, excluded.digest, excludedTargets))
      expect(pinned.digest).toBe(excluded.digest)
      expect(pinned.targets).toHaveLength(29)
      expect(() => db.readTx(d => discoveryPreviewByDigestIn(d, sessionId, taskId, excluded.digest))).toThrow('discovery_preview_stale')

      const hashAfter = db.readTx(d => String(d.prepare('SELECT contract_hash FROM task_runs WHERE run_id=?').get(runId)?.contract_hash))
      expect(hashAfter).toBe(contractDigest)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
