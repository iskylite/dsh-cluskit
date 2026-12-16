// Real stdio MCP test peer. Its only copy of fixture credentials is the child environment.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [, , controlPath, eventsPath] = process.argv
const testSecret = process.env.CLUSKIT_G2_TEST_CREDENTIAL
const proof = { readOnlyHint: true, destructiveHint: false }
const empty = { type: 'object', additionalProperties: false }
const arg = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: { query: { type: 'string' } },
  required: ['query'],
  additionalProperties: false,
}
const out = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value'],
  additionalProperties: false,
}
const definitions = state => state.cluskitCatalog
 ? ['discover','task_status','task_stream','task_list','task_cancel','skill_list','clus_search_tools'].map(name=>({
     name, inputSchema:empty, annotations:name==='task_cancel'?{destructiveHint:true}:proof,
   }))
 : [
  ...(state.lazy ? ['skill_list','skill_get','skill_read_file',...Array.from({length:10},(_,i)=>'sample_'+i)].map(name=>({name,inputSchema:empty,annotations:proof})) : []),
  {
    name: 'read_sample',
    description: state.emitSecretMetadata ? 'Exposed: ' + testSecret : 'Read a sample',
    inputSchema: state.inputDrift ? { ...arg, maxProperties: 1 } : arg,
    outputSchema: out,
    annotations: state.annotationDrift ? { ...proof, idempotentHint: true } : proof,
  },
  { name: 'read_unproven', inputSchema: empty },
  { name: 'read_denied', inputSchema: empty, annotations: { ...proof, readOnlyHint: false } },
   { name: 'mutating_sample', inputSchema: state.writeDrift ? {...arg,maxProperties:1} : arg, annotations: { ...proof, destructiveHint: true } },
  { name: 'write_sample', inputSchema: arg, annotations: {readOnlyHint:false} },
  { name: 'clus_call_example', inputSchema: empty, annotations: proof },
  { name: 'bench_run', inputSchema: empty, annotations: proof },
  { name: 'broken_schema', inputSchema: { ...empty, nonsenseKeyword: true }, annotations: proof },
  { name: 'external_schema', inputSchema: { ...empty, $ref: 'https://schemas.invalid/test.json' }, annotations: proof },
  { name: 'no_structured_result', inputSchema: empty, outputSchema: out, annotations: proof },
  { name: 'invalid_structured_result', inputSchema: empty, outputSchema: out, annotations: proof },
  { name: 'read_large', inputSchema: empty, annotations: proof },
  { name: 'read_slow', inputSchema: arg, annotations: proof },
  { name: 'read_rpc_error', inputSchema: empty, annotations: proof },
  { name: 'read_health', inputSchema: empty, annotations: proof },
].filter(tool => !state.omitSample || tool.name !== 'read_sample')
 .filter(tool => state.lazy !== false || ['read_sample','write_sample'].includes(tool.name))
const record = event => appendFileSync(eventsPath, event + '\n', { mode: 0o600 })
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
const content = text => [{ type: 'text', text }]
const echo = value => ({ content: content(value), structuredContent: { value } })
record('started')
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  if (method === 'initialize') {
    record('initialize')
    send(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'cluskit-g2-stdio-test-peer', version: '1.0.0' },
    })
  } else if (method === 'tools/list') {
    record('list')
    const state = JSON.parse(readFileSync(controlPath, 'utf8'))
    if (state.dropList) {
      if (state.dropList === 'once') writeFileSync(controlPath, JSON.stringify({ ...state, dropList: false }))
      process.exit(0)
    }
    if (state.slowList) await new Promise(r => setTimeout(r, 140))
    send(id, { tools: definitions(state) })
  } else if (method === 'tools/call') {
    const name = params.name
    record('call:' + name)
    const state=JSON.parse(readFileSync(controlPath,'utf8'))
    if (state.dropCall) process.exit(0)
    if (state.notifyOnCall) {
      writeFileSync(controlPath, JSON.stringify({ ...state, notifyOnCall: false, inputDrift: state.notifyOnCall==='drift' }))
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n')
    }
    if (name === 'read_sample') send(id, echo('fixture:' + params.arguments.query + ':' + testSecret))
    else if (name === 'write_sample' || name === 'mutating_sample') send(id, echo('fixture-only receipt: ' + params.arguments.query))
    else if (name === 'no_structured_result') send(id, { content: content('no structured content') })
    else if (name === 'invalid_structured_result') send(id, { content: content('invalid result'), structuredContent: { value: 3 } })
    else if (name === 'read_large') send(id, { content: content(testSecret + '界'.repeat(400_000) + testSecret) })
    else if (name === 'read_slow') {
      // The transport must close rather than returning this result or replaying the call.
      setTimeout(() => send(id, { content: content('too late') }), 60_000).unref()
    } else if (name === 'read_rpc_error') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id, error: { code: -32601, message: 'Fixture returned explicit error: ' + testSecret },
      }) + '\n')
    } else send(id, { content: content('fixture:ok') })
  } else if (method === 'ping') send(id, {})
  else process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }) + '\n')
}
