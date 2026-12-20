import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OpsDatabase, exportHotArchive, inspectArchive, importAndRestore, listSnapshots, deleteSnapshot, executeOnlineReset, openStore } from '../packages/plugin-ops-store/src/index.ts'
import { verifySchema } from '../packages/plugin-ops-store/src/migrations.ts'

describe('hot-backup .tar.gz online export, inspect, restore, and reset', () => {
  it('exports a sanitized .tar.gz archive, inspects manifest v3 & SHA-256, restores into quarantine, and resets cleanly', () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-hot-backup-'))
    const outDir = mkdtempSync(join(tmpdir(), 'cluskit-hot-out-'))
    try {
      const store = openStore(home, () => {})
      const db: OpsDatabase = store.db
      try {
        // Seed a minimal connection + schedule setting
        db.writeTx(d => {
          d.prepare("INSERT INTO mcp_connections (id, name, transport, config_json, env_allowlist_json, secrets_ciphertext, enabled, handshake_state, expose_to_normal_session, created_at, updated_at) VALUES ('c1','Cluskit2','streamable_http','{\"url\":\"https://example.com/mcp\"}','[]',X'010203',1,'healthy',0,1,1)").run()
          d.prepare("INSERT OR REPLACE INTO assistant_settings VALUES ('backup_schedule', ?)").run(JSON.stringify({ enabled: true, dailyAt: '03:00', retention: 7, updatedAt: 1 }))
        })

        // 1. Export hot archive
        const archivePath = join(outDir, 'test-export.tar.gz')
        const exported = exportHotArchive(db, home, archivePath)
        expect(existsSync(exported.path)).toBe(true)
        expect(exported.sizeBytes).toBeGreaterThan(0)
        expect(exported.sha256).toMatch(/^[0-9a-f]{64}$/)

        // 2. Inspect read-only
        const preview = inspectArchive(exported.path)
        expect(preview.verified).toBe(true)
        expect(preview.format).toBe('tar.gz')
        expect(preview.summary.connections).toBe(1)
        expect(preview.dependencies[0]?.connection).toBe('c1')

        // 3. Reset all scopes online — must preserve static schema metadata (task_reason_specs) so reopen passes verifySchema,
        // rotate instance.key, and save a pre-reset snapshot.
        const keyBefore = readFileSync(join(home, 'cluskit', 'instance.key'))
        executeOnlineReset(db, home, ['conversations', 'ledger', 'templates', 'mcp', 'policies'], true)
        const keyAfter = readFileSync(join(home, 'cluskit', 'instance.key'))
        expect(keyAfter.length).toBe(32)
        expect(keyAfter.equals(keyBefore)).toBe(false)
        expect(listSnapshots(home).some(s => s.name.startsWith('pre-reset-'))).toBe(true)
        const afterReset = db.readTx(d => Number(d.prepare('SELECT count(*) n FROM mcp_connections').get()?.n ?? 0))
        expect(afterReset).toBe(0)
        expect(db.readTx(d => verifySchema(d))).toBeGreaterThanOrEqual(52)

        // 4. Restore from archive -> automatically enters quarantine & strips credentials
        const restored = importAndRestore(db, home, exported.path)
        expect(restored.quarantined).toBe(true)
        expect(existsSync(restored.rollbackPath)).toBe(true)
        expect(db.getRuntimeState().recovery_quarantine).toBe(1)
        const conn = db.readTx(d => d.prepare('SELECT id, enabled, secrets_ciphertext FROM mcp_connections WHERE id=?').get('c1'))
        expect(conn?.id).toBe('c1')
        expect(conn?.enabled).toBe(0)
        expect(conn?.secrets_ciphertext).toBeNull()

        // 5. Snapshots list and delete
        const snaps = listSnapshots(home)
        expect(snaps.length).toBeGreaterThanOrEqual(1)
        const first = snaps[0]!
        expect(deleteSnapshot(home, first.name)).toBe(true)
        expect(listSnapshots(home).some(s => s.name === first.name)).toBe(false)
      } finally {
        store.close()
      }
      // Verify clean restart after full/restore cycle
      const reopened = openStore(home, () => {})
      try {
        expect(reopened.db.readTx(d => verifySchema(d))).toBeGreaterThanOrEqual(52)
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('partial online reset clears immutable-triggered conversations/tasks/traces and DSH session files while preserving MCP & policies across restart', () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-hot-partial-reset-'))
    try {
      const store = openStore(home, () => {})
      const db: OpsDatabase = store.db
      const cluskitSid = 'session-cluskit-test'
      const ordinarySid = 'ordinary-session'
      const cluskitSessionDir = join(home, 'sessions', 'ws', cluskitSid)
      const ordinarySessionDir = join(home, 'sessions', 'ws', ordinarySid)
      const projcacheFile = join(home, 'storages', 'session_projcache', 'sessions', `${cluskitSid}.json`)

      try {
        db.writeTx(d => {
          d.prepare("INSERT INTO mcp_connections (id, name, transport, config_json, env_allowlist_json, secrets_ciphertext, enabled, handshake_state, expose_to_normal_session, created_at, updated_at) VALUES ('c1','Cluskit2','streamable_http','{\"url\":\"https://example.com/mcp\"}','[]',X'010203',1,'healthy',0,1,1)").run()
          d.prepare("INSERT OR REPLACE INTO assistant_settings VALUES ('backup_schedule', ?)").run(JSON.stringify({ enabled: true, dailyAt: '03:00', retention: 7, updatedAt: 1 }))
          // Triggers creation of assistant_display_bindings & assistant_session_members (with BEFORE DELETE immutable triggers)
          d.prepare('INSERT INTO mcp_session_authority (singleton, assistant_session_id) VALUES (1, ?)').run(cluskitSid)
          d.prepare("INSERT INTO tasks (id, session_id, task_kind, title, status, status_reason, created_at, updated_at) VALUES ('t1', ?, 'general', 'Test Task', 'completed', 'queued', 1, 1)").run(cluskitSid)
          d.prepare("INSERT INTO assistant_sources (source_id, session_id, kind, actor, created_at) VALUES ('src1', ?, 'owner_ui', 'owner', 1)").run(cluskitSid)
          d.prepare("INSERT INTO assistant_threads (thread_id, source_id, task_id, sequence) VALUES ('thr1', 'src1', 't1', 0)").run()
          d.prepare("INSERT INTO assistant_triggers (trigger_id, source_id, event_id, payload_digest, payload_json, thread_id, sequence, received_at) VALUES ('trg1', 'src1', 'ev1', 'dig1', '{}', 'thr1', 1, 1)").run()
          d.prepare("INSERT INTO assistant_inputs (input_id, admission_id, trigger_id, session_id, task_id, state, admission_state, created_at, updated_at) VALUES ('in1', 'adm1', 'trg1', ?, 't1', 'assigned', 'assigned', 1, 1)").run(cluskitSid)
          d.prepare("INSERT INTO watchdog_events (event_id, task_id, session_id, kind, action_taken, evidence_json, verdict_reason, created_at) VALUES ('wd1', 't1', ?, 'stalled', 'alert_only', '{}', 'test', 1)").run(cluskitSid)
        })

        // Seed on-disk DSH session directories and projcache
        mkdirSync(cluskitSessionDir, { recursive: true })
        writeFileSync(join(cluskitSessionDir, 'header.json'), JSON.stringify({ id: cluskitSid }) + '\n')
        mkdirSync(ordinarySessionDir, { recursive: true })
        writeFileSync(join(ordinarySessionDir, 'header.json'), JSON.stringify({ id: ordinarySid }) + '\n')
        mkdirSync(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true })
        writeFileSync(projcacheFile, '{}')

        const keyBefore = readFileSync(join(home, 'cluskit', 'instance.key'))
        const summary = executeOnlineReset(db, home, ['conversations', 'ledger', 'templates'], true)

        expect(summary.tasks).toBe(0)
        expect(summary.sessions).toBe(0)
        expect(summary.messages).toBe(0)
        expect(summary.traces).toBe(0)
        expect(summary.connections).toBe(1)

        // instance.key must NOT be rotated when mcp is preserved
        expect(readFileSync(join(home, 'cluskit', 'instance.key')).equals(keyBefore)).toBe(true)

        // On-disk session cleanup: Cluskit session & projcache removed, ordinary session preserved
        expect(existsSync(cluskitSessionDir)).toBe(false)
        expect(existsSync(projcacheFile)).toBe(false)
        expect(existsSync(ordinarySessionDir)).toBe(true)
        expect(listSnapshots(home).some(s => s.name.startsWith('pre-reset-'))).toBe(true)

        // Verify all immutable-triggered tables are empty while MCP & policies are preserved
        const counts = db.readTx(d => ({
          tasks: Number(d.prepare('SELECT count(*) n FROM tasks').get()?.n ?? 0),
          members: Number(d.prepare('SELECT count(*) n FROM assistant_session_members').get()?.n ?? 0),
          bindings: Number(d.prepare('SELECT count(*) n FROM assistant_display_bindings').get()?.n ?? 0),
          authority: Number(d.prepare('SELECT count(*) n FROM mcp_session_authority').get()?.n ?? 0),
          inputs: Number(d.prepare('SELECT count(*) n FROM assistant_inputs').get()?.n ?? 0),
          watchdog: Number(d.prepare('SELECT count(*) n FROM watchdog_events').get()?.n ?? 0),
          connections: Number(d.prepare('SELECT count(*) n FROM mcp_connections').get()?.n ?? 0),
          schedule: d.prepare("SELECT value FROM assistant_settings WHERE key='backup_schedule'").get()?.value,
        }))
        expect(counts.tasks).toBe(0)
        expect(counts.members).toBe(0)
        expect(counts.bindings).toBe(0)
        expect(counts.authority).toBe(0)
        expect(counts.inputs).toBe(0)
        expect(counts.watchdog).toBe(0)
        expect(counts.connections).toBe(1)
        expect(typeof counts.schedule).toBe('string')
      } finally {
        store.close()
      }

      // Close and reopen via openStore to verify restart succeeds and cleared state persists
      const restarted = openStore(home, () => {})
      try {
        expect(restarted.db.readTx(d => verifySchema(d))).toBeGreaterThanOrEqual(52)
        const afterRestart = restarted.db.readTx(d => ({
          tasks: Number(d.prepare('SELECT count(*) n FROM tasks').get()?.n ?? 0),
          members: Number(d.prepare('SELECT count(*) n FROM assistant_session_members').get()?.n ?? 0),
          connections: Number(d.prepare('SELECT count(*) n FROM mcp_connections').get()?.n ?? 0),
        }))
        expect(afterRestart).toEqual({ tasks: 0, members: 0, connections: 1 })
      } finally {
        restarted.close()
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
