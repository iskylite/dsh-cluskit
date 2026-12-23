import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MCP_RECEIPT_READ_MAX_LIMIT } from '../packages/plugin-ops-store/src/limits.ts'
import { MCP_RECEIPT_TOOL_MAX_LIMIT, summarizeToolSchema } from '../packages/plugin-ops-mcp/src/index.ts'
import { compile } from '../packages/plugin-ops-mcp/src/security.ts'

describe('Worker standard preset tools, MCP schema summary, and receipt cap', () => {
  it('summarizes oneOf and flat MCP tool schemas concisely', () => {
    const oneOfSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['operation', 'arguments'],
      properties: {
        operation: { type: 'string', enum: ['gather_fw', 'gather_bmc'] },
        arguments: { type: 'object' },
      },
      oneOf: [
        {
          properties: {
            operation: { const: 'gather_fw' },
            arguments: {
              type: 'object',
              additionalProperties: false,
              required: ['nodes'],
              properties: { nodes: { type: 'string' }, batch: { type: 'boolean' }, sync: { type: 'boolean' } },
            },
          },
        },
        {
          properties: {
            operation: { const: 'gather_bmc' },
            arguments: {
              type: 'object',
              additionalProperties: false,
              required: ['nodes'],
              properties: { nodes: { type: 'string' }, list: { type: 'boolean' } },
            },
          },
        },
      ],
    }
    expect(summarizeToolSchema(oneOfSchema)).toBe('gather_fw(nodes*, sync, batch) | gather_bmc(nodes*, list)')

    const flatSchema = {
      type: 'object',
      required: ['nodes'],
      properties: { nodes: { type: 'string' }, action: { type: 'string' } },
    }
    expect(summarizeToolSchema(flatSchema)).toBe('(nodes*, action)')
  })

  it('formats AJV errors without redundant arguments prefix and deduplicates oneOf repeats', () => {
    const oneOfSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['operation', 'arguments'],
      properties: {
        operation: { type: 'string', enum: ['gather_fw', 'gather_bmc'] },
        arguments: { type: 'object' },
      },
      oneOf: [
        {
          properties: {
            operation: { const: 'gather_fw' },
            arguments: { type: 'object', additionalProperties: false, properties: { nodes: { type: 'string' } } },
          },
        },
        {
          properties: {
            operation: { const: 'gather_bmc' },
            arguments: { type: 'object', additionalProperties: false, properties: { nodes: { type: 'string' } } },
          },
        },
      ],
    }
    const validate = compile(oneOfSchema)
    expect(validate({ operation: 'gather_fw', nodes: 'p2c0' })).toBe(false)
    expect(validate.lastError).toContain('缺少必填参数: arguments')
    expect(validate.lastError).not.toContain('arguments.arguments')

    expect(validate({ arguments: { operation: 'gather_fw' } })).toBe(false)
    const unknownMatches = (validate.lastError ?? '').match(/未知参数: arguments\.operation/g) ?? []
    expect(unknownMatches.length).toBeLessThanOrEqual(1)
  })

  it('caps mcp_read_receipt LLM tool limit to 32KB without lowering global RPC limit', () => {
    expect(MCP_RECEIPT_TOOL_MAX_LIMIT).toBe(32 * 1024)
    expect(MCP_RECEIPT_TOOL_MAX_LIMIT).toBeLessThan(MCP_RECEIPT_READ_MAX_LIMIT)
    const indexSrc = readFileSync('packages/plugin-ops-mcp/src/index.ts', 'utf8')
    expect(indexSrc).toContain('maximum: MCP_RECEIPT_TOOL_MAX_LIMIT')
    expect(indexSrc).toContain('Math.min(q.limit, MCP_RECEIPT_TOOL_MAX_LIMIT)')
    expect(indexSrc).toContain('32KB')
  })

  it('mounts standard preset, allows session spill dir, and fixes mcp_load_tools prompt arg name', () => {
    const workersSrc = readFileSync('packages/plugin-ops-ui/src/assistant-workers.ts', 'utf8')
    expect(workersSrc).toContain('async function mountStandardPreset(')
    expect(workersSrc).toContain('function sessionSpillDir(')
    expect(workersSrc).toContain("capability.domain==='general'")
    expect(workersSrc).toContain('mcp_load_tools({tools:[...]})')
    expect(workersSrc).not.toContain('mcp_load_tools({names:[...]})')
  })
})
