// Real stdio MCP fixture for V2 adapter/domain classification tests.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [, , controlPath, eventsPath] = process.argv
const record = event => appendFileSync(eventsPath, event + '\n', { mode: 0o600 })
const state = () => JSON.parse(readFileSync(controlPath, 'utf8'))
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
record('started')
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
 const message = JSON.parse(line)
 if (message.id === undefined) continue
 const { id, method, params } = message
 if (method === 'initialize') {
  record('initialize')
  const s = state()
  send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: false }, ...(s.resourceTemplates ? { resources: {} } : {}) }, serverInfo: { name: s.serverName ?? 'vendor-tool-server', version: s.serverVersion ?? '1.0.0' } })
 } else if (method === 'tools/list') {
  record('list')
  const s = state()
  send(id, { tools: (s.tools ?? []).map(name => ({
   name,
   description: (s.descriptions?.[name] ?? ('Tool ' + name)) + (s.suffix ?? ''),
   inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false },
   annotations: s.annotations?.[name] ?? { readOnlyHint: true, destructiveHint: false },
  })) })
 } else if (method === 'resources/templates/list') {
  record('resource_templates')
  const s = state()
  send(id, { resourceTemplates: (s.resourceTemplates ?? []).map(uriTemplate => ({ uriTemplate, name: 'task' })) })
 } else if (method === 'tools/call') {
  record('call:' + params.name)
  const value = { ok: true, tool: params.name, args: params.arguments ?? {} }
  send(id, { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })
 } else if (method === 'ping') send(id, {})
 else send(id, {})
}