import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import * as transport from '../packages/plugin-ops-mcp/src/transport.ts'
import { Gateway } from '../packages/plugin-ops-mcp/src/gateway.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'

const fixture = fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs', import.meta.url))
const envName = 'CLUSKIT_G2_TEST_CREDENTIAL'
const cleanup: Array<() => void | Promise<void>> = []
const assistant = 'assistant-g2'
const ordinary = 'ordinary-g2'

afterEach(async () => {
  const errors: unknown[] = []
  try {
    for (const close of cleanup.splice(0).reverse()) {
      try { await close() } catch (error) { errors.push(error) }
    }
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
  if (errors.length) throw new AggregateError(errors, 'G2 cleanup failed')
})

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'cluskit-g2-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const store = openStore(home, () => {})
  cleanup.push(() => store.close())
  const gateway = new Gateway(store.db, home)
  cleanup.push(async () => { await gateway.close() })
  const reviewer=installFixtureReadReviewer(store.db,gateway);cleanup.push(reviewer.close)
  const control = join(home, 'fixture-state.json')
  const events = join(home, 'fixture-events.txt')
  const change = (state: { inputDrift?: boolean; annotationDrift?: boolean; emitSecretMetadata?: boolean; omitSample?: boolean; dropList?: false|'once'|'always'; dropCall?: boolean; writeDrift?:boolean; slowList?: boolean; notifyOnCall?: 'same'|'drift' }) => {
    writeFileSync(control, JSON.stringify(state), { mode: 0o600 })
  }
  change({})
  const secret = 'offline-g2-' + randomUUID()
  vi.stubEnv(envName, secret)
  const config = {
    transport: 'stdio' as const,
    command: process.execPath,
    args: [fixture, control, events],
    env: [envName],
  }
  const save = () => {
    const { digest } = gateway.preview(config)
    return gateway.save({ name: 'G2 fixture', config, previewDigest: digest })
  }
  const log = () => existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n') : []
  const select = (id: string, name: string) => {
    const tool = gateway.list().find(x => x.connectionId === id)?.tools.find(t => t.toolName === name)
    if (!tool) throw new Error('fixture tool not present: ' + name)
    return tool
  }
  const latestCall = (name: string) =>
    store.db.readTx(d => d.prepare('SELECT * FROM mcp_connection_calls WHERE tool_name=? ORDER BY rowid DESC LIMIT 1').get(name))
  const archive = (rel: unknown) => {
    if (typeof rel !== 'string' || !rel) throw new Error('fixture call did not produce an archive')
    // archive_rel_path is relative to the application working directory inside DSH home.
    const candidates = [resolve(home, rel), resolve(home, 'cluskit', rel)]
    for (const candidate of candidates) {
      if (!candidate.startsWith(home + '/')) throw new Error('archive path escaped DSH home')
      if (existsSync(candidate)) return readFileSync(candidate)
    }
    throw new Error('fixture call archive not found: ' + rel)
  }
  const authorityReviewed=()=>reviewer.authority.bindings(assistant)
  const connect = async () => {
    const saved = await save()
    await gateway.handshake(saved)
    await gateway.syncTools(saved)
    gateway.bindAssistant(assistant)
    return {
      ...saved,
      grant: async (name: string, authorized = true, exposeOrdinary = false, mode?: 'read_only' | 'manual_debug_only' | 'confirmed') =>{
        const ref={...saved,toolName:name,digest:select(saved.connectionId,name).digest}
        if(exposeOrdinary)gateway.setOrdinaryAccess({...saved,enabled:true})
        return gateway.saveToolScope({...ref,authorized,ordinary:exposeOrdinary,...mode?{mode}:{}})
      },
      published: (name: string, session = assistant) => {
        const tool = gateway.tools(session).find(t => t.toolName === name && t.connectionId === saved.connectionId)
        if (!tool) throw new Error('fixture tool not published: ' + name)
        return tool
      },
    }
  }
  return { home, store, gateway, reviewer, config, secret, save, change, log, select, latestCall, archive, connect }
}

describe('G2: controlled MCP through a real stdio peer', () => {
  it('preview and save are offline, test connection is not authorization, stale config cannot reuse the preview', async () => {
    const f = setup()
    vi.stubEnv(envName, undefined)
    const preview = f.gateway.preview(f.config)
    expect(preview.config).toEqual(f.config)
    expect(preview.digest).toMatch(/^[a-f0-9]{64}$/)
    expect(f.log()).toEqual([])
    await expect(Promise.resolve().then(() => f.gateway.save({
      name: 'changed', config: { ...f.config, args: [...f.config.args, 'different'] }, previewDigest: preview.digest,
    }))).rejects.toThrow(/preview_digest_mismatch/i)
    const saved = await f.save()  // no live credential exists yet
    expect(f.log()).toEqual([])
    expect(f.store.db.readTx(d => d.prepare('SELECT handshake_state FROM mcp_connections WHERE id=?').get(saved.connectionId)))
      .toMatchObject({ handshake_state: 'pending' })
    expect(f.gateway.tools(ordinary)).toEqual([])
    vi.stubEnv(envName, f.secret)
    await f.gateway.handshake(saved)
    expect(f.log()).toContain('initialize')
    expect(f.store.db.readTx(d => d.prepare('SELECT COUNT(*) n FROM mcp_connection_tools').get())).toEqual({ n: 0 })
    await f.gateway.syncTools(saved)
    expect(f.log().filter(line => line === 'started')).toHaveLength(1)
    expect(f.select(saved.connectionId, 'read_sample')).toBeDefined()
    expect(f.gateway.tools(ordinary)).toEqual([])
  })
  it('fails offline without independent target and optional jump SSH trust; requires HTTPS outside loopback', () => {
    const { gateway, log } = setup()
    const ssh = { transport: 'ssh_stdio', command: '/bin/true', args: [],
      target: { host: 'target.invalid', username: 'test', auth: 'agent' } }
    expect(() => gateway.preview(ssh)).toThrow(/ssh_host_key_untrusted/i)
    expect(gateway.preview({ ...ssh, target: { ...ssh.target, hostKeyCheck: false } }).config)
      .toMatchObject({ target: { hostKeyCheck: false } })
    expect(() => gateway.preview({
      ...ssh, target: { ...ssh.target, hostKeyCheck: true },
    })).toThrow(/ssh_host_key_untrusted/i)
    expect(() => gateway.preview({
      ...ssh, target: { ...ssh.target, knownHosts: '/fixture/known_hosts' },
      jump: { host: 'jump.invalid', username: 'test', auth: 'agent' },
    })).toThrow(/ssh_host_key_untrusted/i)
    expect(() => gateway.preview({
      ...ssh, target: { ...ssh.target, fingerprint: 'SHA256:not-a-digest' },
    })).toThrow(/ssh_host_key_untrusted/i)
    expect(() => gateway.preview({ transport: 'streamable_http', url: 'http://test.invalid/mcp' })).toThrow(/untrusted_http_endpoint/i)
    expect(() => gateway.preview({ transport: 'stdio', command: 'node', args: [], env: [] })).toThrow(/absolute_path_required/i)
    expect(log()).toEqual([])
  })
  it('auto-imports valid tools to assistant with risk-appropriate mode, while keeping ordinary sessions isolated until explicitly approved', async () => {
    const f = setup()
    const c = await f.connect()
    expect(f.gateway.tools(assistant).length).toBeGreaterThan(0)
    expect(f.gateway.tools(ordinary)).toEqual([])
    for (const name of ['broken_schema', 'external_schema']) {
      await expect(c.grant(name)).rejects.toThrow()
      expect(f.select(c.connectionId, name).schemaError).toEqual(expect.any(String))
      expect(f.gateway.tools(assistant).some(t => t.toolName === name)).toBe(false)
    }
    const policy = () => f.store.db.readTx(d => d.prepare(
      'SELECT enabled,expose_to_ordinary_sessions FROM mcp_tool_exposure_policies WHERE connection_id=? AND tool_name=?',
    ).get(c.connectionId, 'read_sample'))
    const assistantTool = c.published('read_sample')
    expect(policy()).toEqual({ enabled: 1, expose_to_ordinary_sessions: 0 })
    expect(f.gateway.tools(ordinary)).toEqual([])
    await expect(f.gateway.call(ordinary, assistantTool, { query: 'not authorized' })).rejects.toThrow()
    // Tool-level ordinary flag without service-level approval still keeps ordinary sessions isolated.
    await f.gateway.saveToolScope({ ...c, toolName: 'read_sample', digest: assistantTool.digest, authorized: true, ordinary: true, mode: 'read_only' })
    expect(f.gateway.tools(ordinary)).toEqual([])
    await c.grant('read_sample', true, true)
    const ordinaryTool = c.published('read_sample', ordinary)
    expect(policy()).toEqual({ enabled: 1, expose_to_ordinary_sessions: 1 })
    await expect(f.gateway.call(ordinary, ordinaryTool, { query: 7 })).rejects.toThrow()
    expect(f.log().filter(e => e.startsWith('call:'))).toEqual([])
    const ok = await f.gateway.call(ordinary, ordinaryTool, { query: 'observed' })
    expect(ok.preview).toContain('observed')
    expect(f.log().filter(e => e.startsWith('call:'))).toEqual(['call:read_sample'])
    await c.grant('read_sample', false)
    expect(policy()).toEqual({ enabled: 0, expose_to_ordinary_sessions: 0 })
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    expect(f.gateway.tools(ordinary)).toEqual([])
    await expect(f.gateway.call(ordinary, ordinaryTool, { query: 'revoked' })).rejects.toThrow()
    expect(f.log().filter(e => e.startsWith('call:'))).toEqual(['call:read_sample'])
    await c.grant('read_sample', true, true)
    const regranted = c.published('read_sample', ordinary)
    expect(regranted.digest).toBe(ordinaryTool.digest)
    expect(regranted.epoch).not.toBe(ordinaryTool.epoch)
    await expect(f.gateway.call(ordinary, ordinaryTool, { query: 'old closure, same definition' })).rejects.toThrow()
    expect(f.log().filter(e => e.startsWith('call:'))).toEqual(['call:read_sample'])
    expect((await f.gateway.call(ordinary, regranted, { query: 'new closure' })).preview).toContain('new closure')
  })
  it('uses synced tool annotations and never gates normal calls on an ActionAuthority review',async()=>{
   const f=setup(),c=await f.connect(),old=c.published('read_sample')
   expect(old.risk).toBe('read')
   // Optional action-adoption review is recorded, but V2 never lets it rewrite
   // the synced tool's runtime risk or block ordinary MCP tool calls.
   f.gateway.reviewToolSemantics({...c,toolName:old.toolName,digest:old.digest,sessionId:assistant,expectedBindingRevision:1,requestKey:'review-device',expectedRevision:0,effect:'device_write',action:'device.update',targetField:'query'})
   await f.gateway.syncTools(c)
   expect(c.published('read_sample')).toMatchObject({risk:'read',mode:'read_only',requireConfirmation:false})
   expect((await f.gateway.call(assistant,old,{query:'node'})).preview).toContain('node')
   const write=c.published('write_sample')
   expect(write).toMatchObject({risk:'write',mode:'confirmed',requireConfirmation:true})
   expect((await f.gateway.call(assistant,write,{query:'direct'},undefined,'direct-write',async()=>true)).preview).toContain('direct')
  })
  it('isolates a missing environment credential from healthy tool enumeration',async()=>{
    const f=setup(),bad=await f.connect()
    const config={...f.config,env:[]}
    const good=f.gateway.save({name:'healthy',config,previewDigest:f.gateway.preview(config).digest})
    await f.gateway.syncTools(good)
    vi.stubEnv(envName,undefined)
    expect(new Set(f.gateway.tools(assistant).map(t=>t.connectionId))).toEqual(new Set([good.connectionId]))
    expect(f.gateway.toolDiagnostics.get(bad.connectionId)).toBe('credential_unavailable')
  })
  it('records only actual approval for confirmed reads',async()=>{
    const f=setup(),c=await f.connect()
    await c.grant('read_sample',true,false,'confirmed')
    const t=c.published('read_sample')
    await expect(f.gateway.call(assistant,t,{query:'x'},undefined,'fake')).rejects.toThrow()
    expect(f.latestCall('read_sample')?.send_with_confirmation).toBe(0)
    await f.gateway.call(assistant,t,{query:'x'},undefined,'real',async()=>true)
    expect(f.latestCall('read_sample')?.send_with_confirmation).toBe(1)
    expect(f.log().filter(e=>e.startsWith('call:'))).toEqual(['call:read_sample'])
  })
  it('auto-imports write and destructive tools with confirmation required for assistant and rejects non-read manual debug',async()=>{
    const f=setup(),c=await f.connect(),confirm=vi.fn(async()=>true)
    for(const name of ['write_sample','mutating_sample','clus_call_example']){
      const published=c.published(name,assistant)
      expect(published.mode).toBe('confirmed')
      expect(published.requireConfirmation).toBe(true)
      const t=f.select(c.connectionId,name)
      await expect(f.gateway.debug({...c,toolName:name,digest:t.digest,args:{}})).rejects.toThrow('read_only_hint_required')
      await expect(f.gateway.call(ordinary,{...c,toolName:name,digest:t.digest,epoch:1,semanticKey:'forged',risk:'write',mode:'confirmed',requireConfirmation:true,publicName:'forged',description:'legacy',inputSchema:t.inputSchema},{query:'not exposed'},new AbortController().signal,'old-native-'+name,confirm)).rejects.toThrow()
    }
    expect(f.gateway.tools(ordinary)).toEqual([])
    expect(confirm).not.toHaveBeenCalled()
    expect(f.log().filter(x=>x.startsWith('call:'))).toEqual([])
  })
  it('rejects write read-only downgrades but allows ordinary-session exposure of write and destructive tools',async()=>{
   const f=setup(),c=await f.connect()
   for(const name of ['write_sample','mutating_sample','clus_call_example']){
     await expect(c.grant(name,true,false,'read_only')).rejects.toThrow('invalid_tool_scope')
     expect(c.published(name).requireConfirmation).toBe(true)
   }
   const write=f.select(c.connectionId,'write_sample')
   // Ordinary tool exposure is an independent channel and does not require authorized=1.
   await f.gateway.saveToolScope({...c,toolName:'write_sample',digest:write.digest,authorized:false,ordinary:true,mode:'confirmed'})
   expect(f.gateway.tools(ordinary)).toEqual([])
   await f.gateway.setOrdinaryAccess({...c,enabled:true})
   const exposed=c.published('write_sample',ordinary)
   expect(exposed).toMatchObject({risk:'write',mode:'confirmed',requireConfirmation:true})
   await expect(f.gateway.call(ordinary,exposed,{query:'native approval required'})).rejects.toThrow('mcp_confirmation_unavailable')
   const receipt=await f.gateway.call(ordinary,exposed,{query:'ordinary write'},undefined,'ordinary-write',async()=>true)
   expect(receipt.preview).toContain('ordinary write')
   expect(f.log().filter(x=>x.startsWith('call:'))).toEqual(['call:write_sample'])
  })
  it('cascades removal to the active NHC binding',async()=>{
    const f=setup(),c=await f.connect()
    f.store.db.writeTx(d=>d.prepare('INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_digest,generation,revision,updated_at) VALUES(1,?,?,?,1,1,1)').run(c.connectionId,c.revision,'a'.repeat(64)))
    f.gateway.remove(c)
    expect(f.store.db.readTx(d=>d.prepare('SELECT 1 FROM nhc_source_binding').get())).toBeUndefined()
  })
  it('blocks widening during a busy Turn but revokes stale scope immediately; audited debug does not publish', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample', false)
    f.gateway.setBusy(assistant, true)
    await expect(c.grant('read_sample', true)).rejects.toThrow(/session_busy|revision_conflict/)
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    f.gateway.setBusy(assistant, false)
    await c.grant('read_sample', true, true)
    const tool = c.published('read_sample', ordinary)
    f.gateway.setBusy(ordinary, true)
    await c.grant('read_sample', false)
    await expect(f.gateway.call(ordinary, tool, { query: 'must not invoke revoked registration' })).rejects.toThrow()
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    expect(f.gateway.tools(ordinary)).toEqual([])
    f.gateway.setBusy(ordinary, false)
    await c.grant('read_sample', true, false, 'manual_debug_only')
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    expect(f.gateway.tools(ordinary)).toEqual([])
    const debug = await f.gateway.debug({
      connectionId: c.connectionId, revision: c.revision,
      toolName: 'read_sample', digest: tool.digest, args: { query: 'manual-debug' },
    })
    expect(debug.preview).toContain('manual-debug')
    expect(debug.preview).not.toContain(f.secret)
    expect(f.latestCall('read_sample')).toMatchObject({
      call_id: debug.callId, status: 'ok', outcome_unknown: 0, connection_revision: c.revision,
    })
    expect(f.log().filter(e => e === 'call:read_sample')).toHaveLength(1)
  })
  it.each(['inputDrift', 'annotationDrift'] as const)('detects %s without explicit sync, before a formerly authorized request is sent', async (kind) => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample', true, true)
    const old = c.published('read_sample', ordinary)
    const oldListCount = f.log().filter(e => e === 'list').length
    f.change({ [kind]: true })
    await expect(f.gateway.call(ordinary, old, { query: 'must not cross wire' })).rejects.toThrow()
    expect(f.log().filter(e => e === 'list').length).toBeGreaterThan(oldListCount)
    expect(f.log().filter(e => e === 'call:read_sample')).toEqual([])
    expect(f.gateway.tools(ordinary)).toEqual([])
    const row = f.store.db.readTx(d => d.prepare(
      'SELECT expose_to_normal_session, definition_digest FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?',
    ).get(c.connectionId, 'read_sample'))
    expect(row).toMatchObject({ expose_to_normal_session: 0 })
    expect(row?.definition_digest).not.toBe(old.digest)
    await c.grant('read_sample', true, true)
    await expect(f.gateway.call(ordinary, old, { query: 'stale registration' })).rejects.toThrow()
    expect((await f.gateway.call(ordinary, c.published('read_sample', ordinary), { query: 'fresh' })).preview).toContain('fresh')
  })
  it('connection edits invalidate previously authorized tools and never start a child before explicit connection checks', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample', true, true)
    const old = c.published('read_sample', ordinary)
    await f.gateway.call(ordinary, old, { query: 'before settings edit' })
    const config = { ...f.config, args: [...f.config.args, 'updated'] }
    const preview = f.gateway.preview(config)
    const started = f.log().filter(e => e === 'started').length
    const revised = await f.gateway.save({
      connectionId: c.connectionId, revision: c.revision, config,
      name: 'G2 fixture', previewDigest: preview.digest,
    })
    expect(revised.revision).toBe(c.revision + 1)
    expect(f.log().filter(e => e === 'started')).toHaveLength(started)
    expect(f.gateway.tools(assistant)).toEqual([])
    expect(f.gateway.tools(ordinary)).toEqual([])
    await expect(f.gateway.call(ordinary, old, { query: 'stale configuration' })).rejects.toThrow(/revision_conflict/i)
    expect(f.log().filter(e => e === 'call:read_sample')).toHaveLength(1)
    await f.gateway.handshake(revised)
    await f.gateway.syncTools(revised)
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    expect(f.gateway.tools(ordinary)).toEqual([])
    const latest = f.select(revised.connectionId, 'read_sample')
    f.gateway.setOrdinaryAccess({ ...revised, enabled: true })
    f.gateway.saveToolScope({
      ...revised, toolName: 'read_sample', digest: latest.digest, authorized: true, ordinary: true,
    })
    const regranted = c.published('read_sample', ordinary)
    expect((await f.gateway.call(ordinary, regranted, { query: 'after second approval' })).preview).toContain('after second approval')
  })
  it('does not revive an old registered handle after a tool disappears and returns with the same definition', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample', true, true)
    const stale = c.published('read_sample', ordinary)
    f.change({ omitSample: true })
    await f.gateway.syncTools(c)
    expect(f.gateway.tools(ordinary)).toEqual([])
    await expect(f.gateway.call(ordinary, stale, { query: 'removed' })).rejects.toThrow()
    f.change({})
    await f.gateway.syncTools(c)
    expect(f.gateway.tools(ordinary)).toEqual([])
    await c.grant('read_sample', true, true)
    const replacement = c.published('read_sample', ordinary)
    expect(replacement.digest).toEqual(stale.digest)
    expect(replacement.epoch).not.toEqual(stale.epoch)
    await expect(f.gateway.call(ordinary, stale, { query: 'stale' })).rejects.toThrow()
    expect(f.log().filter(e => e === 'call:read_sample')).toEqual([])
    expect((await f.gateway.call(ordinary, replacement, { query: 'fresh' })).preview).toContain('fresh')
  })
  it.each(['no_structured_result', 'invalid_structured_result'])('records %s as invalid result, not successful tool evidence', async (name) => {
    const f = setup()
    const c = await f.connect()
    await c.grant(name)
    await expect(f.gateway.call(assistant, c.published(name), {})).rejects.toThrow(/MCP_INVALID_RESULT/i)
    expect(f.log()).toContain('call:' + name)
    expect(f.latestCall(name)).toMatchObject({ status: 'error', outcome_unknown: 0, connection_revision: c.revision })
  })
  it('redacts live credentials from result, SQL args/preview and archived JSON; enforces byte ceilings', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample')
    await c.grant('read_large')
    const secret = f.secret
    const label = '[REDACTED:' + envName + ']'
    const small = await f.gateway.call(assistant, c.published('read_sample'), { query: 'search ' + secret })
    expect(small.preview).toContain(label)
    expect(small.preview).not.toContain(secret)
    const receipt = f.latestCall('read_sample')
    expect(receipt).toMatchObject({
      call_id: small.callId, status: 'ok', outcome_unknown: 0, truncated: 0,
      tool_name: 'read_sample', session_id: assistant, connection_revision: c.revision,
    })
    expect(JSON.stringify(receipt)).not.toContain(secret)
    expect(JSON.parse(String(receipt?.args_redacted_json))).toEqual({ query: 'search ' + label })
    const smallArchive = f.archive(receipt?.archive_rel_path).toString('utf8')
    expect(smallArchive).not.toContain(secret)
    expect(JSON.parse(smallArchive)).toEqual(expect.any(Object))
    expect(smallArchive).toContain(label)
    const large = await f.gateway.call(assistant, c.published('read_large'), {})
    expect(large.truncated).toBe(true)
    expect(Buffer.byteLength(large.preview)).toBeLessThanOrEqual(16 * 1024)
    expect(large.preview).toMatch(/\[TRUNCATED: total \d+ bytes\]/)
    expect(large.preview).toContain(label)
    expect(large.preview).not.toContain(secret)
    expect(large.preview).not.toContain('�')
    const largeRow = f.latestCall('read_large')
    expect(largeRow).toMatchObject({ status: 'ok', truncated: 1, outcome_unknown: 0 })
    const archive = f.archive(largeRow?.archive_rel_path)
    expect(archive.length).toBeGreaterThan(16 * 1024)
    expect(archive.length).toBeLessThanOrEqual(1024 * 1024)
    expect(archive.toString('utf8')).toContain('TRUNCATED')
    expect(archive.includes(Buffer.from(secret))).toBe(false)
    for (const file of ['ops.db', 'ops.db-wal']) {
      const path = join(f.home, 'cluskit', file)
      if (existsSync(path)) expect(readFileSync(path).includes(Buffer.from(secret))).toBe(false)
    }
  })
  it('withholds catalogue metadata that echoes an inherited credential', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample', true, true)
    const old = c.published('read_sample', ordinary)
    f.change({ emitSecretMetadata: true })
    await expect(f.gateway.call(ordinary, old, { query: 'call must not be sent' })).rejects.toThrow(/secret_in_tool_catalog/i)
    expect(f.log().filter(e => e === 'call:read_sample')).toEqual([])
    expect(JSON.stringify(f.gateway.list())).not.toContain(f.secret)
    expect(f.gateway.tools(ordinary)).toEqual([])
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    expect(JSON.stringify(f.latestCall('read_sample'))).not.toContain(f.secret)
    const persistent = f.store.db.readTx(d => d.prepare(
      'SELECT * FROM mcp_connection_tools WHERE connection_id = ? AND tool_name = ?',
    ).all(c.connectionId, 'read_sample'))
    expect(JSON.stringify(persistent)).not.toContain(f.secret)
    expect(persistent.some(row => row.authorized === 1)).toBe(false)
    f.change({})
    await f.gateway.syncTools(c)
    expect(f.gateway.tools(ordinary)).toEqual([])
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(false)
    await c.grant('read_sample', true, false)
    expect(f.gateway.tools(assistant).some(t => t.toolName === 'read_sample')).toBe(true)
    await expect(f.gateway.call(ordinary, old, { query: 'still blocked after sync' })).rejects.toThrow()
  })
  it('keeps stale child environment credentials out of the next model result during a live rotation', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_sample')
    const tool = c.published('read_sample')
    const label = '[REDACTED:' + envName + ']'
    expect((await f.gateway.call(assistant, tool, { query: 'before rotation' })).preview).toContain(label)
    const rotated = 'offline-g2-rotate-' + randomUUID()
    vi.stubEnv(envName, rotated)
    await expect(f.gateway.call(assistant, tool, { query: 'stale principal' })).rejects.toThrow()
    f.reviewer.review({connectionId:c.connectionId,revision:c.revision,toolName:tool.toolName,digest:tool.digest},assistant)
    const next = await f.gateway.call(assistant, c.published('read_sample'), { query: 'during rotation' })
    expect(next.preview).toContain(label)
    const row = f.latestCall('read_sample')
    const archive = f.archive(row?.archive_rel_path).toString('utf8')
    for (const secret of [f.secret, rotated]) {
      expect(next.preview).not.toContain(secret)
      expect(JSON.stringify(row)).not.toContain(secret)
      expect(archive).not.toContain(secret)
    }
  })
  it('settles an explicit JSON-RPC error as known and redacts the reported error', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_rpc_error')
    const result = await f.gateway.call(assistant, c.published('read_rpc_error'), {}).then(
      value => ({ value }), error => ({ error }),
    )
    expect(result).toHaveProperty('error')
    if (!('error' in result)) throw new Error('expected real JSON-RPC error')
    expect(String(result.error)).not.toContain(f.secret)
    const row = f.latestCall('read_rpc_error')
    expect(row).toMatchObject({ status: 'error', outcome_unknown: 0, connection_revision: c.revision })
    expect(f.archive(row?.archive_rel_path).toString('utf8')).not.toContain(f.secret)
    expect(f.log().filter(e => e === 'call:read_rpc_error')).toHaveLength(1)
  })
  it('reconnects once on a pre-dispatch ECONNRESET and gives a readable public name to each same-named connection', async () => {
    const f=setup(),a=await f.connect(),b=await f.connect()
    await a.grant('read_health');await b.grant('read_health')
    const first=a.published('read_health'),second=b.published('read_health')
    expect(first.publicName).toMatch(/^mcp__G2[_-]fixture__read_health$/i)
    expect(second.publicName).toBe(first.publicName.replace('__read_health','_2__read_health'))
    const open=vi.spyOn(transport,'openClient').mockRejectedValueOnce(Object.assign(new Error('read ECONNRESET'),{code:'ECONNRESET'}))
    const result=await f.gateway.call(assistant,first,{})
    expect(result.preview).toContain('fixture:ok')
    expect(open).toHaveBeenCalledTimes(2)
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(1)
    expect(f.latestCall('read_health')).toMatchObject({status:'ok',public_name:first.publicName,connection_name:'G2 fixture',authorization_epoch:first.epoch,definition_digest:first.digest})
  })
  it('shares a single replacement pool across three concurrent calls after a preflight disconnect', async()=>{
    const f=setup(),c=await f.connect()
    await c.grant('read_health')
    const tool=c.published('read_health'),before=f.log().filter(e=>e==='started').length
    f.change({dropList:'once'})
    const rs=await Promise.all(Array.from({length:3},()=>f.gateway.call(assistant,tool,{})))
    expect(new Set(rs.map(r=>r.callId)).size).toBe(3)
    expect(f.log().filter(e=>e==='started').length-before).toBe(2)
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(3)
    expect(c.published('read_health').epoch).toBe(tool.epoch)
  })
  it('keeps verified grants after both preflight attempts fail and never issues the tool request',async()=>{
    const f=setup(),c=await f.connect();await c.grant('read_health')
    const tool=c.published('read_health'),before=f.log().filter(e=>e==='started').length
    f.change({dropList:'always'})
    const failure=await f.gateway.call(assistant,tool,{}).catch((e:Error)=>e)
    expect(failure).toBeInstanceOf(Error)
    const row=f.latestCall('read_health')
    expect(row).toMatchObject({status:'error',outcome_unknown:0,connection_name:'G2 fixture',public_name:tool.publicName,error_detail:(failure as Error).message})
    expect((failure as Error).message).toContain('(call '+row?.call_id+')')
    expect((failure as Error).message).not.toContain(f.secret)
    expect(f.log().filter(e=>e==='started').length-before).toBe(2)
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(0)
    expect(c.published('read_health').epoch).toBe(tool.epoch)
    f.change({})
    expect((await f.gateway.call(assistant,tool,{})).preview).toContain('fixture:ok')
  })
  it('retiring a caller cannot abort a concurrent peer catalog check',async()=>{
    const f=setup(),c=await f.connect();await c.grant('read_health')
    const tool=c.published('read_health'),before=f.log().filter(e=>e==='list').length,abort=new AbortController()
    f.change({slowList:true})
    const first=f.gateway.call(assistant,tool,{},abort.signal).catch((e:Error)=>e)
    const second=f.gateway.call(assistant,tool,{})
    await expect.poll(()=>f.log().filter(e=>e==='list').length).toBeGreaterThan(before)
    abort.abort()
    expect(await first).toBeInstanceOf(Error)
    expect((await second).preview).toContain('fixture:ok')
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(1)
  })
  it('treats a directory notification as a hint; only a verified changed tool loses its grant',async()=>{
    const f=setup(),c=await f.connect()
    await c.grant('read_health');await c.grant('read_sample')
    const stable=c.published('read_health'),before=c.published('read_sample')
    f.change({notifyOnCall:'same'})
    await f.gateway.call(assistant,stable,{},undefined,'native-health-1')
    expect(c.published('read_sample').epoch).toBe(before.epoch)
    expect(f.latestCall('read_health')).toMatchObject({native_call_id:'native-health-1'})
    f.change({notifyOnCall:'drift'})
    await f.gateway.call(assistant,stable,{})
    await expect.poll(()=>f.select(c.connectionId,'read_sample').digest).not.toBe(before.digest)
    expect(f.select(c.connectionId,'read_sample').ordinary).toBe(false)
    expect(c.published('read_health').epoch).toBe(stable.epoch)
    await expect(f.gateway.call(assistant,before,{query:'do not send'},undefined,'native-sample-1')).rejects.toThrow('schema_drift_revoked')
    expect(f.latestCall('read_sample')).toMatchObject({native_call_id:'native-sample-1',outcome_unknown:0})
    expect(f.log().filter(e=>e==='call:read_sample')).toHaveLength(0)
  })
  it('does not report successful evidence or lose the call ID when the archive cannot be created',async()=>{
    const f=setup(),c=await f.connect();await c.grant('read_health')
    mkdirSync(join(f.home,'workspace'),{recursive:true,mode:0o700})
    writeFileSync(join(f.home,'workspace','cluskit-mcp-receipts'),'not a directory')
    const failure=await f.gateway.call(assistant,c.published('read_health'),{}).catch((e:Error)=>e)
    expect(failure).toBeInstanceOf(Error)
    expect(f.latestCall('read_health')).toMatchObject({error_code:'receipt_archive_failed',error_detail:(failure as Error).message,status:'error',outcome_unknown:0,archive_rel_path:null})
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(1)
  })
  it('records an immediate remote disconnect after send as unknown without replay', async()=>{
    const f=setup(),c=await f.connect();await c.grant('read_health')
    f.change({dropCall:true})
    await expect(f.gateway.call(assistant,c.published('read_health'),{})).rejects.toThrow('outcome_unknown')
    expect(f.log().filter(e=>e==='call:read_health')).toHaveLength(1)
    expect(f.latestCall('read_health')).toMatchObject({status:'timeout',outcome_unknown:1,error_code:'outcome_unknown'})
  })
  it('records unknown before dispatch, settles the same id after the real 12-second loss, and never replays', async () => {
    const f = setup()
    const c = await f.connect()
    await c.grant('read_slow')
    await c.grant('read_health')
    const before = performance.now()
    const result = f.gateway.call(assistant, c.published('read_slow'), { query: 'wait:' + f.secret }).then(
      value => ({ value }), error => ({ error }),
    )
    await expect.poll(() => f.log().includes('call:read_slow'), { timeout: 4_000, interval: 20 }).toBe(true)
    const inFlight = f.latestCall('read_slow')
    expect(inFlight).toMatchObject({
      call_id: expect.any(String), status: 'timeout', duration_ms: 0, outcome_unknown: 1,
      connection_revision: c.revision, session_id: assistant, archive_rel_path: null,
    })
    expect(JSON.parse(String(inFlight?.args_redacted_json))).toEqual({ query: 'wait:[REDACTED:' + envName + ']' })
    expect(f.store.db.readTx(d => d.prepare("SELECT count(*) n FROM mcp_connection_calls WHERE tool_name='read_slow'").get()))
      .toEqual({ n: 1 })
    await expect(result).resolves.toMatchObject({ error: expect.objectContaining({ message: expect.stringContaining('outcome_unknown') }) })
    const elapsed = performance.now() - before
    expect(elapsed).toBeGreaterThan(11_500)
    // Allow teardown/scheduler overhead; require 12s-class timeout rather than the SDK default.
    expect(elapsed).toBeLessThan(15_000)
    expect(f.latestCall('read_slow')).toMatchObject({ status: 'timeout', outcome_unknown: 1, connection_revision: c.revision })
    const claimed = f.latestCall('read_slow')?.call_id
    expect(claimed).toBe(inFlight?.call_id)
    await f.gateway.handshake(c)
    await f.gateway.syncTools(c)
    await c.grant('read_health')
    expect((await f.gateway.call(assistant, c.published('read_health'), {})).preview).toContain('fixture:ok')
    expect(f.log().filter(e => e === 'started').length).toBeGreaterThanOrEqual(2)
    expect(f.log().filter(e => e === 'call:read_slow')).toHaveLength(1)
    expect(f.latestCall('read_slow')?.call_id).toBe(claimed)
    expect(f.store.db.readTx(d => d.prepare("SELECT count(*) n FROM mcp_connection_calls WHERE tool_name='read_slow'").get()))
      .toEqual({ n: 1 })
  }, 22_000)
})

it('keeps the last failed connection stage on the service, never raw details, and clears it on recovery',async()=>{
 const f=setup(),q=f.save()
 const open=vi.spyOn(transport,'openClient')
 open.mockImplementationOnce(async(_config,_values,_signal,_change,progress)=>{
  progress!.stage='目标机 SSH 握手'
  throw Object.assign(new Error('transport_timeout'),{detail:f.secret})
 })
 await expect(f.gateway.handshake(q)).rejects.toThrow(/目标机 SSH 握手.*12 秒.*transport_timeout/)
 expect(f.gateway.list()[0]?.lastCheckError).toContain('目标机 SSH 握手')
 expect(JSON.stringify(f.gateway.list())).not.toContain(f.secret)
 await f.gateway.handshake(q)
 expect(f.gateway.list()[0]?.lastCheckError).toBeUndefined()
})

it('reports SSH client initialization without blaming skipped host verification or a disabled proxy',async()=>{
 const f=setup()
 const req=createRequire(new URL('../packages/plugin-ops-mcp/package.json',import.meta.url))
 const ssh2=req('ssh2') as {Client:new()=>object}
 const init=vi.spyOn(ssh2,'Client').mockImplementationOnce(class {
  constructor(){throw Error('password='+f.secret+' '+f.home)}
 })
 const target={host:'127.0.0.1',username:'test',auth:'password',hostKeyCheck:false}
 const config={transport:'ssh_stdio',command:'/mcp',target,useSystemProxy:false}
 const q=f.gateway.save({name:'SSH init',config,previewDigest:f.gateway.preview(config).digest,secrets:{targetPassword:f.secret}})
 await expect(f.gateway.handshake(q)).rejects.toThrow(/目标机 SSH 客户端初始化.*ssh_client_init_failed/)
 expect(init).toHaveBeenCalledOnce()
 const reason=f.gateway.list()[0]?.lastCheckError
 expect(reason).toMatch(/目标机 SSH 客户端初始化.*ssh_client_init_failed/)
 expect(reason).not.toMatch(/主机校验|代理|mcp_check_failed/)
 expect(reason).not.toContain(f.secret)
 expect(reason).not.toContain(f.home)
})

it('reports SSH host verification when the configured known_hosts file is missing',async()=>{
 const f=setup()
 const target={host:'127.0.0.1',username:'test',auth:'agent',knownHosts:join(f.home,'missing_known_hosts')}
 const config={transport:'ssh_stdio',command:'/mcp',target}
 const q=f.gateway.save({name:'SSH trust',config,previewDigest:f.gateway.preview(config).digest})
 await expect(f.gateway.handshake(q)).rejects.toThrow(/目标机 SSH 主机校验.*ssh_host_key_untrusted/)
 const reason=f.gateway.list()[0]?.lastCheckError
 expect(reason).toMatch(/目标机 SSH 主机校验.*ssh_host_key_untrusted/)
 expect(reason).not.toContain(f.home)
})

it('shows HTTP status on the failed service without exposing the response body',async()=>{
 const f=setup()
 const {createServer}=await import('node:http')
 const server=createServer((_req,res)=>res.writeHead(401).end(f.secret))
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done))
 cleanup.push(()=>{server.closeAllConnections();server.close()})
 const addr=server.address()
 if(!addr||typeof addr==='string')throw Error('test server unavailable')
 const config={transport:'streamable_http',url:'http://127.0.0.1:'+addr.port+'/mcp'}
 const q=f.gateway.save({name:'HTTP test',config,previewDigest:f.gateway.preview(config).digest})
 await expect(f.gateway.handshake(q)).rejects.toThrow(/HTTP 401/)
 expect(f.gateway.list()[0]?.lastCheckError).toContain('令牌')
 expect(JSON.stringify(f.gateway.list())).not.toContain(f.secret)
})

it('identifies a missing local program without copying the command into diagnostics',async()=>{
 const f=setup(),config={...f.config,command:join(f.home,'missing-command')}
 const q=f.gateway.save({name:'Missing',config,previewDigest:f.gateway.preview(config).digest})
 await expect(f.gateway.handshake(q)).rejects.toThrow(/启动本地.*找不到可执行文件.*ENOENT/)
 expect(f.gateway.list()[0]?.lastCheckError).not.toContain(f.home)
})

it('disables and re-enables a connection via setEnabled with CAS, clearing exposure while disabled',async()=>{
 const f=setup(),c=await f.connect()
 await c.grant('read_sample',true,true)
 expect(f.gateway.tools(assistant).length).toBeGreaterThan(1)
 expect(f.gateway.tools(ordinary)).toHaveLength(1)
 await expect(()=>f.gateway.setEnabled({connectionId:c.connectionId,revision:c.revision+99,enabled:false})).toThrow('revision_conflict')
 const disabled=f.gateway.setEnabled({connectionId:c.connectionId,revision:c.revision,enabled:false})
 expect(disabled).toEqual({connectionId:c.connectionId,revision:c.revision+1,enabled:false})
 expect(f.gateway.list()[0]).toMatchObject({enabled:false,handshakeState:'disabled',revision:disabled.revision})
 expect(f.gateway.tools(assistant)).toEqual([])
 expect(f.gateway.tools(ordinary)).toEqual([])
 const reenabled=f.gateway.setEnabled({connectionId:c.connectionId,revision:disabled.revision,enabled:true})
 expect(reenabled).toEqual({connectionId:c.connectionId,revision:disabled.revision+1,enabled:true})
 expect(f.gateway.list()[0]).toMatchObject({enabled:true,handshakeState:'pending',revision:reenabled.revision})
})

it('retries once on a transient SSH handshake/protocol drop during openCheck without retrying auth failures',async()=>{
 const f=setup(),q=f.save()
 const open=vi.spyOn(transport,'openClient')
 open.mockImplementationOnce(async()=>{throw Object.assign(new Error('ssh_transport_failed:protocol'),{code:'ssh_transport_failed:protocol'})})
 await f.gateway.handshake(q)
 expect(open).toHaveBeenCalledTimes(2)
 expect(f.gateway.list()[0]).toMatchObject({handshakeState:'healthy'})
 expect(f.gateway.list()[0]?.lastCheckError).toBeUndefined()

 const q2=f.save()
 open.mockClear()
 open.mockImplementationOnce(async()=>{throw Object.assign(new Error('ssh_transport_failed:AUTHENTICATION'),{code:'ssh_transport_failed:AUTHENTICATION'})})
 await expect(f.gateway.syncTools(q2)).rejects.toThrow(/ssh_transport_failed:AUTHENTICATION/)
 expect(open).toHaveBeenCalledTimes(1)
})

it('reviews and strictly binds string node_addresses target fields without allowing target bypass arguments',async()=>{
 const f=setup()
 const serverPath=join(f.home,'nodes-tool-server.mjs')
 writeFileSync(serverPath,[
  "import {createInterface} from 'node:readline'",
  "const rl=createInterface({input:process.stdin,crlfDelay:Infinity})",
  "const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+String.fromCharCode(10))",
  "rl.on('line',line=>{",
  " if(!line.trim())return",
  " const msg=JSON.parse(line)",
  " if(msg.id===undefined)return",
  " if(msg.method==='initialize')return send(msg.id,{protocolVersion:msg.params?.protocolVersion??'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'clusmcp',version:'2.0'}})",
  " if(msg.method==='tools/list')return send(msg.id,{tools:[",
  "  {name:'run',annotations:{readOnlyHint:false,destructiveHint:true},inputSchema:{type:'object',additionalProperties:false,properties:{nodes:{type:'string'},target:{type:'string'},hostfile:{type:'string'},exclude:{type:'string'},command:{type:'string'}},required:['command']}},",
  "  {name:'open_write',annotations:{readOnlyHint:false,destructiveHint:false},inputSchema:{type:'object',properties:{nodes:{type:'string'},command:{type:'string'}}}}",
  " ]})",
  " if(msg.method==='ping')return send(msg.id,{})",
  " if(msg.method==='tools/call')return send(msg.id,{content:[{type:'text',text:'ok'}],structuredContent:{ok:true}})",
  " send(msg.id,{})",
  "})",
 ].join('\n'))
 const cfg={transport:'stdio' as const,command:process.execPath,args:[serverPath],env:[]}
 const saved=f.gateway.save({name:'Node string mapping',config:cfg,previewDigest:f.gateway.preview(cfg).digest})
 await f.gateway.syncTools(saved)
 f.gateway.bindAssistant(assistant)
 const tools=f.gateway.list().find(x=>x.connectionId===saved.connectionId)!.tools
 const runTool=tools.find(t=>t.toolName==='run')!
 const openTool=tools.find(t=>t.toolName==='open_write')!
 expect(()=>f.gateway.reviewToolSemantics({...saved,toolName:'open_write',digest:openTool.digest,sessionId:assistant,expectedBindingRevision:1,expectedRevision:0,requestKey:'rev-open',effect:'device_write',action:'ops.open',targetField:'nodes',risk:'write'})).toThrow('invalid_manual_mcp_target_mapping')
 const reviewed=f.gateway.reviewToolSemantics({...saved,toolName:'run',digest:runTool.digest,sessionId:assistant,expectedBindingRevision:1,expectedRevision:0,requestKey:'rev-run',effect:'device_write',action:'ops.run',targetField:'nodes',risk:'write'})
 const stored=f.reviewer.authority.bindings(assistant).find(b=>b.bindingRef.bindingId===reviewed.bindingId)!
 expect(stored.definition.risk).toBe('destructive')
 expect(stored.definition.targetMapping).toEqual({kind:'node_addresses',field:'nodes'})
 const adapter=f.gateway.createActionAdapter(f.reviewer.authority)
 expect(()=>f.store.db.readTx(d=>adapter.validateBindingIn(d,{...stored.definition,risk:'write'}))).toThrow('mcp_known_destructive_risk_required')
 const snap={topologyRevision:1,targets:[{objectRef:'node-p2c0',physicalKey:'phys-1',revision:1,configurationRevision:'cfg:1',snapshot:{kind:'node',lifecycleState:'debugging',address:'10.2.209.10'}}]}
 expect(()=>f.store.db.readTx(d=>adapter.validateArgumentsIn(d,stored.definition,{command:'hostname',nodes:'10.2.209.10'},snap))).not.toThrow()
 expect(()=>f.store.db.readTx(d=>adapter.validateArgumentsIn(d,stored.definition,{command:'hostname',nodes:'10.2.209.99'},snap))).toThrow('action_target_arguments_mismatch')
 expect(()=>f.store.db.readTx(d=>adapter.validateArgumentsIn(d,stored.definition,{command:'hostname',nodes:'10.2.209.10',target:'other'},snap))).toThrow('action_target_arguments_mismatch')
 expect(()=>f.store.db.readTx(d=>adapter.validateArgumentsIn(d,stored.definition,{command:'hostname',nodes:'10.2.209.10',hostfile:'/tmp/h'},snap))).toThrow('action_target_arguments_mismatch')
})
