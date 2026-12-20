import { mkdtempSync, rmSync, existsSync } from 'node:fs'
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

        // 3. Reset all scopes online — must preserve static schema metadata (task_reason_specs) so reopen passes verifySchema
        executeOnlineReset(db, home, ['conversations', 'ledger', 'templates', 'mcp', 'policies'], true)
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
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
