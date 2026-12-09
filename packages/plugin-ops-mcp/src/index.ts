import type { Context } from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-ops-store'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  TypertRemoteService,
  type InvocationDescriptor,
} from '@deepseek-ai/dsh-typert-protocol'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { Gateway, type ConnectionRef, type ExposedTool, type SaveConnection, type ToolRef, type ToolScope } from './gateway.ts'

export {openClient} from './transport.ts'
export {previewConfig,type ConnectionConfig} from './config.ts'
export { Gateway, discoveryArgs } from './gateway.ts'
export type {DiscoveryAuthority,DiscoveryBinding,DiscoveryKind,DiscoveryScope} from './gateway.ts'
export const name = 'cluskit-ops-mcp'
export const inject = ['cluskitDb', 'tools', 'agents', 'typert']
export const mcpRemoteNamespace = 'cluskit.mcp'
const serviceKey = 'cluskitMcpRemote'
const packageName = '@cluskit/plugin-ops-mcp'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Server-only MCP gateway. Assistant binding is deliberately not a Remote method. */
    opsMcp: Gateway
    cluskitMcpRemote: OpsMcpRemote
  }
}

function invalid(): never { throw new Error('invalid_mcp_request') }
function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid()
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) invalid()
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid()
  return value as Record<string, unknown>
}
function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > limit || /[\x00-\x1f\x7f]/u.test(value)) invalid()
  return value
}
function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalid()
  return value
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) invalid()
  return value
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid()
  return value
}
function connection(q: Record<string, unknown>): ConnectionRef {
  return { connectionId: text(q.connectionId, 250), revision: revision(q.revision) }
}
function toolRef(q: Record<string, unknown>): ToolRef {
  return { ...connection(q), toolName: text(q.toolName, 128), digest: digest(q.digest) }
}
const connectionFields = ['connectionId', 'revision'] as const
const toolFields = [...connectionFields, 'toolName', 'digest'] as const
const secretFields = ['bearer', 'targetPassword', 'targetPrivateKey', 'targetPassphrase', 'jumpPassword', 'jumpPrivateKey', 'jumpPassphrase'] as const
const codec = { mode: 'src-json' } as const
const methods = ['preview', 'save', 'handshake', 'syncTools', 'saveToolScope', 'debug', 'list'] as const

function descriptor(method: typeof methods[number]): InvocationDescriptor {
  return {
    id: `${packageName}#${mcpRemoteNamespace}/${method}`,
    service: serviceKey,
    namespace: mcpRemoteNamespace,
    method,
    invocation: { kind: 'direct' },
    parameters: method === 'list' ? [] : [{ name: 'request', wire: 'request', source: 'json', codec }],
    result: codec,
  }
}

export class OpsMcpRemote extends TypertRemoteService {
  static inject = ['opsMcp', 'typert']

  constructor(ctx: Context) {
    super(ctx, serviceKey, { namespace: mcpRemoteNamespace })
    const contribution: TypertContribution = {
      package: packageName,
      face: 'host',
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: methods.map(descriptor),
    }
    ctx.typert.register(contribution)
  }

  private owner(): Gateway {
    // An in-process call without a real Remote invocation is not an owner call.
    // Never let request fields nominate a principal or assistant Session.
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('mcp_owner_required')
    return this.ctx.opsMcp
  }

  preview(request: unknown) {
    const gateway = this.owner()
    return gateway.preview(fields(request, ['config']).config)
  }

  save(request: unknown) {
    const gateway = this.owner()
    const q = fields(request, ['connectionId', 'revision', 'name', 'config', 'previewDigest', 'secrets'])
    const input: SaveConnection = {
      name: text(q.name, 120),
      config: q.config,
      previewDigest: digest(q.previewDigest),
    }
    if (q.connectionId !== undefined) Object.assign(input, connection(q))
    else if (q.revision !== undefined) invalid()
    if (q.secrets !== undefined) {
      const submitted = fields(q.secrets, secretFields)
      const safe: Record<string, string> = {}
      for (const key of secretFields) {
        const v = submitted[key]
        // PEM keys may contain newlines. Never reflect rejected content.
        if (v === undefined) continue
        if (typeof v !== 'string' || v.length === 0 || Buffer.byteLength(v) > 1024 * 1024 || v.includes('\0')) invalid()
        safe[key] = v
      }
      input.secrets = safe
    }
    return gateway.save(input)
  }

  async handshake(request: unknown) {
    const gateway = this.owner()
    const q = connection(fields(request, connectionFields))
    const result = await gateway.handshake(q)
    return { connectionId: result.connectionId, revision: result.revision }
  }

  async syncTools(request: unknown) {
    const gateway = this.owner()
    const result = await gateway.syncTools(connection(fields(request, connectionFields)))
    return { connectionId: result.connectionId, revision: result.revision, tools: result.tools ?? [] }
  }

  saveToolScope(request: unknown) {
    const gateway = this.owner()
    const q = fields(request, [...toolFields, 'authorized', 'ordinary', 'mode'])
    const scope: ToolScope = { ...toolRef(q), authorized: boolean(q.authorized), ordinary: boolean(q.ordinary) }
    if (q.mode !== undefined) {
      if (q.mode !== 'read_only' && q.mode !== 'manual_debug_only') invalid()
      scope.mode = q.mode
    }
    return gateway.saveToolScope(scope)
  }

  debug(request: unknown) {
    const gateway = this.owner()
    const q = fields(request, [...toolFields, 'args'])
    return gateway.debug({ ...toolRef(q), args: q.args })
  }

  list() { return this.owner().list() }
}

interface Registration {
  item: ExposedTool
  dispose: () => void
}
const sameGrant = (a: ExposedTool, b: ExposedTool): boolean =>
  a.connectionId === b.connectionId && a.toolName === b.toolName &&
  a.revision === b.revision && a.digest === b.digest && a.epoch === b.epoch

function definitionFor(gateway: Gateway, agent: Agent, item: ExposedTool): ToolDefinition {
  return {
    name: item.publicName,
    description: item.description,
    parameters: item.inputSchema,
    timeoutMs: 12_000,
    output: {
      schema: {
        type: 'object', additionalProperties: false, required: ['callId', 'preview', 'truncated'],
        properties: { callId: { type: 'string' }, preview: { type: 'string' }, truncated: { type: 'boolean' } },
      },
      render(_args, value) {
        if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof value.preview !== 'string') {
          throw new Error('invalid_mcp_receipt')
        }
        return [{ type: 'text', text: value.preview }]
      },
      presentationMeta(_args, value) {
        if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof value.callId !== 'string') {
          throw new Error('invalid_mcp_receipt')
        }
        // The native session log links this tool-only receipt pointer to
        // tool/call; presentation metadata is never sent to the model.
        return { kind: 'cluskit-mcp-receipt', callId: value.callId, connectionRevision: item.revision,
          authorizationEpoch: item.epoch, definitionDigest: item.digest }
      },
    },
    async execute(args, exec) {
      // The native scope removes stale entries; this check also covers calls
      // captured before withdrawal and nested paths that carry a definition.
      if (exec.agent !== agent || exec.agent.session.id !== agent.session.id) throw new Error('mcp_scope_denied')
      return gateway.call(agent.session.id, item, args, exec.signal, exec.callId)
    },
  }
}

export async function apply(ctx: Context): Promise<void> {
  const gateway = new Gateway(ctx.cluskitDb, resolveDshHome())
  ctx.provide('opsMcp', gateway)
  const bindings = new Map<Agent, Map<string, Registration>>()

  function refresh(agent: Agent): void {
    const registered = bindings.get(agent)
    if (registered === undefined) return
    const desired = new Map<string, ExposedTool>()
    const collisions = new Set<string>()
    for (const item of gateway.tools(agent.session.id)) {
      if (desired.has(item.publicName)) collisions.add(item.publicName)
      desired.set(item.publicName, item)
    }
    for (const name of collisions) desired.delete(name)

    for (const [name, old] of registered) {
      const next = desired.get(name)
      if (next !== undefined && sameGrant(old.item, next)) continue
      old.dispose()
      registered.delete(name)
    }
    // Narrowings are immediate. Newly visible definitions never widen an
    // active Turn (including when the plugin itself is hot-mounted).
    if (agent.status !== 'idle') return
    for (const [name, item] of desired) {
      if (registered.has(name)) continue
      try {
        const dispose = agent.ctx.tools.register(definitionFor(gateway, agent, item))
        registered.set(name, { item, dispose })
      } catch {
        // A host tool owns the same name, or the agent is already disposing.
        // Do not replace it and do not report the new MCP definition as active.
        ctx.logger.warn('cluskit-ops-mcp: scoped tool registration refused')
      }
    }
  }

  const attach = (agent: Agent): undefined => {
    if (bindings.has(agent)) return undefined
    bindings.set(agent, new Map())
    gateway.setBusy(agent.session.id, agent.status === 'running')
    refresh(agent)
    return undefined
  }
  const detach = (agent: Agent): void => {
    const registered = bindings.get(agent)
    if (registered === undefined) return
    bindings.delete(agent)
    for (const entry of registered.values()) entry.dispose()
    if (![...bindings.keys()].some(other => other.session.id === agent.session.id && other.status === 'running')) {
      gateway.setBusy(agent.session.id, false)
    }
  }

  ctx.on('agent/created', ({ agent }) => attach(agent))
  ctx.on('agent/disposed', ({ agent }) => detach(agent))
  ctx.on('agent/status', ({ agent, status }) => {
    if (!bindings.has(agent)) return
    gateway.setBusy(agent.session.id, status === 'running' ||
      [...bindings.keys()].some(other => other !== agent && other.session.id === agent.session.id && other.status === 'running'))
    if (status === 'idle') refresh(agent)
  })
  const stopWatching = gateway.onChanged(() => {
    for (const agent of bindings.keys()) refresh(agent)
  })
  ctx.effect(() => async () => {
    stopWatching()
    for (const agent of bindings.keys()) detach(agent)
    await gateway.close()
  })

  for (const agent of ctx.agents.list()) attach(agent)
  await ctx.plugin(OpsMcpRemote)
}

export {compile as compileMcpSchema,canonical as canonicalMcpJson} from './security.ts'
