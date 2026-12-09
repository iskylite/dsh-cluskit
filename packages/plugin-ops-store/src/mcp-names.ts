import { createHash } from 'node:crypto'
import type { Sql } from './db.ts'

type Tx = Pick<Sql, 'prepare'>
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const MAX_SLUG = 16
// mcp__ (5) + slug (16) + __ (2) + raw tool component (41) <= 64.
const MAX_TOOL = 41

function component(raw: string, limit: number, isSlug: boolean) {
  let value = raw.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-zA-Z0-9_-]+/gu, '_')
  // No delimiters or trailing underscores in a slug: parsing the qualified
  // name must never conflate two connection/tool pairs.
  if (isSlug) value = value.toLowerCase().replace(/_+/gu, '_').replace(/^[_-]+|[_-]+$/gu, '')
  if (!value || !/[a-zA-Z0-9]/u.test(value)) value = (isSlug ? 'mcp' : 'tool') + '_' + digest(raw).slice(0, 4)
  if (value.length > limit) value = value.slice(0, limit - 5).replace(/_+$/u, '') + '_' + digest(raw).slice(0, 4)
  return value
}

function available(base: string, limit: number, occupied: (v: string) => boolean) {
  let value = base
  for (let i = 2; occupied(value); i++) {
    const suffix = '_' + i
    value = base.slice(0, limit - suffix.length).replace(/_+$/u, '') + suffix
  }
  return value
}

/** Must be followed by the connection INSERT/UPDATE in the same writeTx. */
export function saveConnectionIdentity(tx: Tx, id: string, displayName: string) {
  // Re-saving an unchanged label must keep its alias, even if a conflicting
  // older connection has since been removed. Never put a credential or an ID
  // into a wire name.
  const row = tx.prepare('SELECT name,coalesce(display_name,name) AS label,public_slug FROM mcp_connections WHERE id=?').get(id)
  const base = component(displayName, MAX_SLUG, true)
  const slug = row?.label === displayName && typeof row.public_slug === 'string'
    ? row.public_slug
    : available(base, MAX_SLUG, s => !!tx.prepare('SELECT 1 FROM mcp_connections WHERE public_slug=? AND id<>?').get(s, id))
  const name = typeof row?.name === 'string' ? row.name :
    available(displayName, 160, s => !!tx.prepare('SELECT 1 FROM mcp_connections WHERE name=?').get(s))
  return { name, slug, displayName }
}

/** Allocate once when a validated catalog is saved; stale names stay reserved
 * so removing a tool never hands its public identity to a different tool. */
export function ensureToolComponent(tx: Tx, cid: string, raw: string) {
  const row = tx.prepare('SELECT component FROM mcp_tool_components WHERE connection_id=? AND tool_name=?').get(cid, raw)
  if (row) return String(row.component)
  const value = available(component(raw, MAX_TOOL, false), MAX_TOOL,
    s => !!tx.prepare('SELECT 1 FROM mcp_tool_components WHERE connection_id=? AND component=?').get(cid, s))
  tx.prepare('INSERT INTO mcp_tool_components(connection_id,tool_name,component) VALUES(?,?,?)').run(cid, raw, value)
  return value
}

/** Read-only lookup shared by the publisher and the two receipt consumers. */
export function publicToolName(tx: Tx, cid: string, raw: string) {
  const row = tx.prepare(`SELECT coalesce(c.display_name,c.name) AS label,c.public_slug,n.component
    FROM mcp_connections c LEFT JOIN mcp_tool_components n ON n.connection_id=c.id AND n.tool_name=?
    WHERE c.id=?`).get(raw, cid)
  if (!row) throw Error('unknown_connection')
  return 'mcp__' + (row.public_slug ?? component(String(row.label), MAX_SLUG, true)) + '__' +
    (row.component ?? component(raw, MAX_TOOL, false))
}

/** One-time data migration for v7 receipts. Only the old authoritative
 * algorithm can bind old model-visible names across a display-name change. */
export function migrateMcpNames(tx: Tx) {
  const connections = tx.prepare('SELECT id,name FROM mcp_connections ORDER BY created_at,rowid').all()
  for (const row of connections) {
    const cid = String(row.id), label = String(row.name)
    const { slug } = saveConnectionIdentity(tx, cid, label)
    tx.prepare('UPDATE mcp_connections SET display_name=?,public_slug=? WHERE id=?').run(label, slug, cid)
    for (const tool of tx.prepare('SELECT tool_name FROM mcp_connection_tools WHERE connection_id=? ORDER BY tool_name').all(cid)) {
      ensureToolComponent(tx, cid, String(tool.tool_name))
    }
  }
  const legacy = tx.prepare('UPDATE mcp_connection_calls SET public_name=? WHERE connection_id=? AND tool_name=?')
  for (const r of tx.prepare('SELECT DISTINCT connection_id,tool_name FROM mcp_connection_calls').all()) {
    const cid = String(r.connection_id), raw = String(r.tool_name)
    legacy.run('mcp__' + digest(JSON.stringify([cid, raw])).slice(0, 12) + '__' + raw.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 43), cid, raw)
  }
}
