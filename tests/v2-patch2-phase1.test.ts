import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoveryArgs } from '../packages/plugin-ops-mcp/src/discovery.ts'
import { archive, compile, readArchivedReceipt } from '../packages/plugin-ops-mcp/src/security.ts'
import { conversationText, redactCredentials } from '../packages/plugin-ops-ui/src/stream-sanitizer.ts'
import { policyState } from '../packages/plugin-ops-ui/src/policy.ts'
import { openRuntimeStore } from '@cluskit/plugin-ops-store'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('V2 Patch 2 Phase 1 (AC81-AC85, AC97-AC98)', () => {
  it('AC81: accepts 10,000+ IP discovery scope and 5,000 targets', () => {
    const targets = Array.from({ length: 5000 }, (_, i) => `p${Math.floor(i / 20) + 1}c${i % 20}`)
    const argsTargets = discoveryArgs('inband_ssh', { targets })
    expect(argsTargets.protocol).toBe('ssh')
    expect(String(argsTargets.nodes).split(',')).toHaveLength(5000)

    const argsRange = discoveryArgs('mcp_source', {
      ipRange: ['10.0.0.0/19'], // 8,190 usable IPs
      bmcRange: ['172.16.0.0/19'], // 8,190 usable IPs (total 16,380 <= 20,000)
    })
    expect(argsRange.protocol).toBe('both')
    expect(argsRange.ip_range).toEqual(['10.0.0.0/19'])
    expect(argsRange.bmc_range).toEqual(['172.16.0.0/19'])
  })

  it('AC82: archives >1MB output as un-truncated .json.zst and reads back by offset/jsonPath', () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p1-'))
    dirs.push(home)
    const nodes = Array.from({ length: 2500 }, (_, i) => ({
      name: `p${Math.floor(i / 10) + 1}c${i % 10}`,
      uuid: '123e4567-e89b-12d3-a456-426614174000',
      padding: 'x'.repeat(500),
    }))
    const raw = JSON.stringify({ total: nodes.length, nodes })
    expect(Buffer.byteLength(raw)).toBeGreaterThan(1024 * 1024)

    const relPath = archive(home, 'call-big-1', raw, Date.UTC(2026, 11, 19))
    expect(relPath).toMatch(/^workspace\/cluskit-mcp-receipts\/2026-12\/19\/call-big-1\.json\.zst$/)

    const totalPage = readArchivedReceipt(home, relPath, 0, 1024, '$.total')
    expect(totalPage.content).toBe('2500')
    expect(totalPage.compressedBytes).toBeLessThan(Buffer.byteLength(raw) / 5)

    const nodePage = readArchivedReceipt(home, relPath, 0, 1024, '$.nodes[2499].name')
    expect(JSON.parse(nodePage.content)).toBe('p250c9')

    const chunk1 = readArchivedReceipt(home, relPath, 0, 1024)
    expect(chunk1.hasMore).toBe(true)
    expect(chunk1.totalBytes).toBe(Buffer.byteLength(raw))
  })

  it('AC83/AC94: Ajv validator reports exact unknown argument field name', () => {
    const validate = compile({
      type: 'object',
      additionalProperties: false,
      properties: { nodes: { type: 'string' } },
    })
    expect(validate({ nodes: 'p1c0', timeout: 30 })).toBe(false)
    expect(validate.lastError).toContain('arguments.timeout')
  })

  it('AC96: stream sanitizer allows UUIDs and replies up to 256KB, redacting credentials inline', () => {
    const uuidText = '节点 p1c0 主板 UUID 为 123e4567-e89b-12d3-a456-426614174000，状态正常。'
    expect(conversationText(uuidText)).toBe(true)
    const large = uuidText.repeat(2000)
    expect(Buffer.byteLength(large)).toBeGreaterThan(100 * 1024)
    expect(conversationText(large)).toBe(true)

    const redacted = redactCredentials('Authorization: Bearer secret-token-12345 password=myPass123!')
    expect(redacted).not.toContain('secret-token-12345')
    expect(redacted).not.toContain('myPass123!')
    expect(redacted).toContain('[REDACTED]')
  })

  it('AC97: default Watchdog action is alert_only', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cluskit-p1-pol-'))
    dirs.push(home)
    const { db, close } = await openRuntimeStore(home)
    try {
      const state = db.readTx(tx => policyState(tx))
      expect(state.active.watchdogAction).toBe('alert_only')
    } finally {
      close()
    }
  })
})
