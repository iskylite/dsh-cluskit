import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OpsDatabase } from '../packages/plugin-ops-store/src/db.ts'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function legacyBrokenAt46() {
  const root = mkdtempSync(join(tmpdir(), 'cluskit-v2-stage1-migration-'))
  roots.push(root)
  const file = join(root, 'ops.db')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys=ON')
  const dir = 'packages/plugin-ops-store/migrations'
  const names = readdirSync(dir).filter(n => /^\d{3}_.*\.sql$/u.test(n) && Number(n.slice(0, 3)) <= 46).sort()
  expect(names.length).toBe(46)
  for (const name of names) {
    db.exec(readFileSync(join(dir, name), 'utf8'))
    db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(Number(name.slice(0, 3)), 1, name)
  }
  db.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,source_mode,created_at,updated_at) VALUES('node:legacy','node','p1c9','node:legacy','pending_debug','discovered',1,1)").run()
  db.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,created_at,updated_at) VALUES('legacy-mcp','legacy MCP','stdio','{}',1,1)").run()
  db.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,definition_digest) VALUES('legacy-mcp','legacy_tool','legacy','{}','')").run()
  db.close()
  return file
}

describe('V2 Stage 1 047 migration', () => {
  it('upgrades a populated 046 database to 047 without losing existing rows', () => {
    expect(latestSchemaVersion).toBeGreaterThanOrEqual(47)
    const file = legacyBrokenAt46()
    const before = new DatabaseSync(file)
    const beforeCounts = ['ops_assets', 'mcp_connections', 'mcp_connection_tools', 'tasks', 'task_revisions', 'assistant_projection_outbox'].map(t => Number((before.prepare('SELECT count(*) n FROM ' + t).get() as {n:number}).n))
    before.close()
    const db = new OpsDatabase(file, false, true)
    try {
      expect(db.schemaVersion()).toBe(latestSchemaVersion)
      const after = db.readTx(d => ({
        counts: ['ops_assets', 'mcp_connections', 'mcp_connection_tools', 'tasks', 'task_revisions', 'assistant_projection_outbox'].map(t => Number((d.prepare('SELECT count(*) n FROM ' + t).get() as {n:number}).n)),
        asset: d.prepare("SELECT display_name,lifecycle_state FROM ops_assets WHERE object_ref='node:legacy'").get(),
        adapter: d.prepare("SELECT adapter_profile,cluster_scope FROM mcp_connections WHERE id='legacy-mcp'").get(),
        tool: d.prepare("SELECT domain_tag,domain_source,shared_base FROM mcp_connection_tools WHERE connection_id='legacy-mcp' AND tool_name='legacy_tool'").get(),
        taskFlowTables: ['task_flows','task_flow_nodes','task_flow_edges'].map(t => Boolean(d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t))),
      }))
      expect(after.counts).toEqual(beforeCounts)
      expect(after.asset).toEqual({ display_name: 'p1c9', lifecycle_state: 'pending_debug' })
      expect(after.adapter).toEqual({ adapter_profile: 'generic', cluster_scope: 'default' })
      expect(after.tool).toEqual({ domain_tag: 'general', domain_source: 'unclassified', shared_base: 0 })
      expect(after.taskFlowTables).toEqual([true, true, true])
    } finally { db.close() }
  })
  it('supports the new completion policy and TaskFlow fields on a fresh schema', () => {
    const root = mkdtempSync(join(tmpdir(), 'cluskit-v2-stage1-fresh-'))
    roots.push(root)
    const db = new OpsDatabase(join(root, 'ops.db'), true)
    try {
      expect(db.schemaVersion()).toBe(latestSchemaVersion)
      db.writeTx(d => d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t1','s1','general','只读查询','active','queued',1,1)").run())
      expect(db.readTx(d => d.prepare("SELECT completion_policy,completed_by FROM tasks WHERE id='t1'").get())).toEqual({ completion_policy: 'manual_acceptance', completed_by: null })
      expect(() => db.writeTx(d => d.prepare("UPDATE tasks SET completion_policy='bogus' WHERE id='t1'").run())).toThrow()
    } finally { db.close() }
  })
})
