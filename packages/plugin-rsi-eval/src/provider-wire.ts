import {AsyncLocalStorage} from 'node:async_hooks'
import {createHash} from 'node:crypto'
import type {Context,Fiber,FiberState} from '@deepseek-ai/cordis'
import type {Entry} from '@deepseek-ai/cordis-plugin-loader'
import Registry from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import {apply as applySessionLog} from '@deepseek-ai/dsh-session-log-deepseek'
import {apply as applyPackageInventory} from '@deepseek-ai/dsh-plugin-package-inventory-deepseek'
import {apply as applyOfficialProvider} from '@deepseek-ai/dsh-llm-deepseek-api-key'
import {apply as applyAccountProvider} from '@deepseek-ai/dsh-llm-deepseek-account'
import {apply as applyPiAiProvider} from '@deepseek-ai/dsh-llm-pi-ai'
import {apply as applyPiAiProviderRow} from '@deepseek-ai/dsh-llm-pi-ai/provider'
import NativeDirectoryPicker from '@deepseek-ai/dsh-host-directory-picker-native'
import BrowseDirectoryPicker from '@deepseek-ai/dsh-host-directory-picker-browse'
import type {StreamChunk} from '@deepseek-ai/dsh-llm'
import {contextByteCeiling} from './context-budget.ts'

declare module '@deepseek-ai/dsh-deepseek-llm-api-extensions' {
  interface DeepSeekLlmApiExtensionMap { cluskit_request_guard: null }
  interface DeepSeekLlmApiHeaderMap { 'x-deepseek-harness-cluskit-guard': string }
}

export interface NativeWireProof {
  /** Native: serialized Messages body. Pi-ai: admitted DSH envelope, NOT SDK HTTP bytes. */
  readonly bytes: number
  readonly sha256: string
  readonly estimatedTokens: number
  readonly maxTokens: number
  readonly sequence: number
}

export interface ProviderWireGuard {
  readonly provider: string
  readonly model?: string|undefined
  /** The budgeted DSH envelope already checked by the caller, for pi-ai's headers-only seam. */
  readonly envelopeProof?: Omit<NativeWireProof,'sequence'>
  readonly sessionId?: string|undefined
  readonly purpose?: string|undefined
  readonly signal: AbortSignal
  /** Same per-route bound already applied to the host envelope. */
  readonly byteCeiling?: number
  /** Sync SQLite/domain fence. A proof is supplied at native body finalization or at pi-ai header preparation. */
  check(proof?: NativeWireProof): void
  /** Must synchronously abort the exact signal observed by the native adapter. */
  abort(reason: string): void
}

export interface ProviderWireOptions {
  /**
   * Code-owned deployment assertion, not a client/RPC setting. Native
   * Messages exposes the base body, not unknown contributors' merged fields.
   * Only audited profiles with no remaining field contributions can assert it.
   */
  nativeBodySealed?: (provider:string) => boolean
  /** Internal-only isolated host fixture adapter routes. Never read from a profile or RPC. */
  fixtureRoutes?: readonly string[]
}

type WireRouteKind = 'native'|'pi-ai'|'fixture'
const piRowPackage='@deepseek-ai/dsh-llm-pi-ai/provider'
interface Active {
  readonly guard: ProviderWireGuard
  readonly kind: 'native'|'pi-ai'
  pending?: Omit<NativeWireProof, 'sequence'>
  sequence: number
  error?: string
}

const nativeOwners = {
  'deepseek-official':{entry:'llm-deepseek', apply:applyOfficialProvider},
  'deepseek-account':{entry:'llm-deepseek-account',apply:applyAccountProvider},
} as const
const nativeRoutes = new Set(Object.keys(nativeOwners))
/**
 * Exact row IDs/specifiers from the pinned alpha.4 Base/Web/agent-preset/
 * Desktop patch files and the bundled six Cluskit rows. The first table only
 * compresses spelling; it is not a wildcard for packages in the DSH namespace.
 */
const dshIdPkgPairs = new Map<string,string>(`
action-cards agent agent-default-model agent-instructions agent-loop agent-preset-registry agent-team
api-remotes attachment-local authorization bash-sandbox cli-account client-hmr client-ui-action-cards
client-ui-creation-recommendations client-ui-plugin-recommendations command-compact command-feedback
command-goal commands compaction-basic config-editor cordis-client-runner cordis-host-runner
creation-recommendations deepseek-account deepseek-auth deepseek-llm-api-extensions
deliverable-file-references file-reference-local fs-observation-policy fs-sandbox goal goal-round-driver
harness-dev-context hmr llm llm-deepseek-account llm-pi-ai llm-retry mcp-account mcp-resources
message-feedback message-quotes office-kit otel persona plan-mode plugin-manager
plugin-package-inventory-deepseek plugin-recommendations pwsh-sandbox remote-config repeat-tool-reminder
sandbox-policy schedule session-checkpoint-policy session-data-persisted session-log-deepseek
session-persistence-jsonl session-projection session-projection-cache session-query-sqlite session-reference
session-stats session-telemetry-otel session-title session-turn-outline settings shared-texture shell-env
skill skill-filesystem skill-office spill-local spill-policy storage storage-domain storage-json subagent
subagent-fork-in-process subagent-spawn-in-process system-prompt terminal-bash time-context token-meter
tool-agent-team tool-ask-user tool-bash tool-cordis tool-document tool-fs tool-fs-search tool-goal tool-jobs
tool-pwsh tool-registry-native tool-registry-ptc tool-schedule tool-session-control tool-skill tool-subagent
tool-subagent-control tool-todo tool-web tool-workflow tools typert-loader upstream-skills user-questions web
web-deepseek-api web-fetch-http web-search-deepseek workflow-ptc working-directory workspace workspace-changes
`.trim().split(/\s+/u).map(id=>[id,'@deepseek-ai/dsh-'+id]))
for (const line of `
approval @deepseek-ai/dsh-user-approval
authentication-token @deepseek-ai/dsh-host-authentication-token
cluskit-ledger @cluskit/plugin-cluster-ledger
cluskit-ops-engine @cluskit/plugin-cluskit-ops
cluskit-ops-store @cluskit/plugin-ops-store
cluskit-ops-ui @cluskit/plugin-ops-ui
cluskit-rsi-eval @cluskit/plugin-rsi-eval
compaction cordis:group
connection @deepseek-ai/dsh-client-connection
credentials @deepseek-ai/dsh-credentials-local
delegation cordis:group
desktop-product-telemetry @deepseek-ai/dsh-host-product-telemetry-otel
directory-picker @deepseek-ai/dsh-host-directory-picker-auto
entry-customization @deepseek-ai/dsh-client-ui-entry-customization
file-upload @deepseek-ai/dsh-client-file-upload
image-offload @deepseek-ai/dsh-compaction-image-offload
include cordis:include
job-controller @deepseek-ai/dsh-api-job-controller
jobs @deepseek-ai/dsh-jobs-local
llm-deepseek @deepseek-ai/dsh-llm-deepseek-api-key
locale @deepseek-ai/dsh-client-locale
mcp-manager @cluskit/plugin-ops-mcp
modules @deepseek-ai/dsh-client-modules
open-in-app @deepseek-ai/dsh-host-open-in-app
permission @deepseek-ai/dsh-permission-presets
persistent-bash @deepseek-ai/dsh-tool-bash-persistent
persistent-pwsh @deepseek-ai/dsh-tool-pwsh-persistent
persistent-shell cordis:group
planning cordis:group
plugin-inventory @deepseek-ai/dsh-host-plugin-inventory
present @deepseek-ai/dsh-tool-present
preset-cordis @deepseek-ai/dsh-agent-preset
preset-minimal @deepseek-ai/dsh-agent-preset
preset-ptc @deepseek-ai/dsh-agent-preset
preset-standard @deepseek-ai/dsh-agent-preset
product-analytics @deepseek-ai/dsh-client-product-analytics
ptc-runtime @deepseek-ai/dsh-ptc-runtime-node
pty @deepseek-ai/dsh-terminal
remote-access @deepseek-ai/dsh-api-remote-access
remote-connection @deepseek-ai/dsh-client-remote-connection
resources @deepseek-ai/dsh-client-resources
sandbox @deepseek-ai/dsh-sandbox-local
script-realm @deepseek-ai/dsh-client-script-realm
script-realm-iframe @deepseek-ai/dsh-client-script-realm-iframe
session @deepseek-ai/dsh-session-store
session-controller @deepseek-ai/dsh-api-session-controller
session-log-download @deepseek-ai/dsh-session-log-export
session-title-llm @deepseek-ai/dsh-session-title-first-prompt-llm
settings-controller @deepseek-ai/dsh-api-settings-controller
shortcuts @deepseek-ai/dsh-client-shortcuts
subagent-model-selection-settings @deepseek-ai/dsh-tool-subagent/model-selection-settings
subprocess @deepseek-ai/dsh-subprocess-local
terminal-controller @deepseek-ai/dsh-api-terminal-controller
terminal-pwsh @deepseek-ai/dsh-terminal-bash
timeout-policy @deepseek-ai/dsh-tool-call-timeout-policy
timer @deepseek-ai/cordis-plugin-timer
tool-plugin-manager @deepseek-ai/dsh-plugin-manager/tools
tool-plugin-market @deepseek-ai/dsh-plugin-market/tools
tool-result-pruner @deepseek-ai/dsh-compaction-tool-result-pruner
tool-subagent-fork @deepseek-ai/dsh-tool-subagent
typert @deepseek-ai/dsh-typert-registry
typert-gateway @deepseek-ai/dsh-api-gateway
ui-account-notifications @deepseek-ai/dsh-client-ui-account-notifications
ui-agent-preset @deepseek-ai/dsh-client-ui-agent-preset
ui-agent-team @deepseek-ai/dsh-client-ui-agent-team
ui-approval @deepseek-ai/dsh-client-ui-approval
ui-attachment @deepseek-ai/dsh-client-ui-attachment
ui-brand-official @deepseek-ai/dsh-client-ui-brand-official
ui-chat @deepseek-ai/dsh-client-ui-chat
ui-commands @deepseek-ai/dsh-client-ui-commands
ui-connector-account @deepseek-ai/dsh-client-ui-connector-account
ui-context-menu @deepseek-ai/dsh-client-ui-context-menu
ui-conversation @deepseek-ai/dsh-client-ui-conversation
ui-cordis @deepseek-ai/dsh-client-ui-cordis
ui-deliverables @deepseek-ai/dsh-client-ui-deliverables
ui-directory-picker-browse @deepseek-ai/dsh-client-ui-directory-picker-browse
ui-directory-picker-native @deepseek-ai/dsh-client-ui-directory-picker-native
ui-dockkit @deepseek-ai/dsh-client-ui-dockkit
ui-file-actions @deepseek-ai/dsh-client-ui-file-actions
ui-file-drag @deepseek-ai/dsh-client-ui-file-drag
ui-goal @deepseek-ai/dsh-client-ui-goal
ui-input-trigger @deepseek-ai/dsh-client-ui-input-trigger
ui-jobs @deepseek-ai/dsh-client-ui-jobs
ui-layout @deepseek-ai/dsh-client-ui-layout
ui-message-feedback @deepseek-ai/dsh-client-ui-message-feedback
ui-model-selection @deepseek-ai/dsh-client-ui-model-selection
ui-open-in-app @deepseek-ai/dsh-client-ui-open-in-app
ui-permission @deepseek-ai/dsh-client-ui-permission-presets
ui-plan @deepseek-ai/dsh-client-ui-plan
ui-plugin-manager @deepseek-ai/dsh-client-ui-plugin-manager
ui-primitives @deepseek-ai/dsh-client-ui-primitives
ui-react @deepseek-ai/dsh-client-ui-react
ui-reference @deepseek-ai/dsh-client-ui-reference
ui-renderer @deepseek-ai/dsh-client-ui-renderer
ui-responsive @deepseek-ai/dsh-client-ui-responsive
ui-schedule @deepseek-ai/dsh-client-ui-schedule
ui-secret-mask @deepseek-ai/dsh-client-ui-secret-mask
ui-session @deepseek-ai/dsh-client-ui-session
ui-session-panel @deepseek-ai/dsh-client-ui-session-panel
ui-session-status @deepseek-ai/dsh-client-ui-session-status
ui-settings @deepseek-ai/dsh-client-ui-settings
ui-settings-account @deepseek-ai/dsh-client-ui-settings-account
ui-settings-agent-loop @deepseek-ai/dsh-client-ui-settings-agent-loop
ui-settings-general @deepseek-ai/dsh-client-ui-settings-general
ui-settings-models @deepseek-ai/dsh-client-ui-settings-models
ui-settings-session-log @deepseek-ai/dsh-client-ui-settings-session-log
ui-settings-shell @deepseek-ai/dsh-client-ui-settings-shell
ui-settings-subagent @deepseek-ai/dsh-client-ui-settings-subagent
ui-settings-web-search @deepseek-ai/dsh-client-ui-settings-web-search
ui-shortcuts @deepseek-ai/dsh-client-ui-shortcuts
ui-sidebar @deepseek-ai/dsh-client-ui-sidebar
ui-sidebar-browser @deepseek-ai/dsh-client-ui-sidebar-browser
ui-sidebar-documentpreview @deepseek-ai/dsh-client-ui-sidebar-documentpreview
ui-sidebar-files @deepseek-ai/dsh-client-ui-sidebar-files
ui-sidebar-right @deepseek-ai/dsh-client-ui-sidebar-right
ui-sidebar-terminal @deepseek-ai/dsh-client-ui-sidebar-terminal
ui-skill @deepseek-ai/dsh-client-ui-skill
ui-slots @deepseek-ai/dsh-client-ui-slots
ui-subagent @deepseek-ai/dsh-client-ui-subagent
ui-theme @deepseek-ai/dsh-client-ui-theme
ui-tool @deepseek-ai/dsh-client-ui-tool
ui-trajectory @deepseek-ai/dsh-client-ui-trajectory
ui-user-questions @deepseek-ai/dsh-client-ui-user-questions
ui-workflow-run @deepseek-ai/dsh-client-ui-workflow-run
ui-workspace @deepseek-ai/dsh-client-ui-workspace
web-runtime @deepseek-ai/dsh-web-app
web-startup @deepseek-ai/dsh-web-app/startup
webserver @deepseek-ai/dsh-host-webserver
workspace-controller @deepseek-ai/dsh-api-workspace-controller
workspace-dependencies @deepseek-ai/dsh-tool-workspace-dependencies
workspace-files @deepseek-ai/dsh-api-workspace-files
`.trim().split('\n')) {
  const [id,specifier]=line.split(' ')
  dshIdPkgPairs.set(id!,specifier!)
}

// Alpha.3 ships the public FiberState as a declaration-only const enum.
const pinnedRow=(options:{id?:string;name?:string})=>typeof options.id==='string'&&typeof options.name==='string'&&
 (dshIdPkgPairs.get(options.id)===options.name||options.id==='compaction-basic'&&options.name==='@cluskit/plugin-rsi-eval/native-compaction')
const fiberState={active:2 as FiberState.ACTIVE,failed:3 as FiberState.FAILED,disposed:4 as FiberState.DISPOSED}
const valueAt=(value:unknown,key:string):unknown=>
  (value!==null&&(typeof value==='object'||typeof value==='function'))?Reflect.get(value,key):undefined
function auditedRuntimePicker(entry:Entry):boolean {
  const {id,name}=entry.options
  const expected=name==='@deepseek-ai/dsh-host-directory-picker-native'?NativeDirectoryPicker:
    name==='@deepseek-ai/dsh-host-directory-picker-browse'?BrowseDirectoryPicker:null
  // Pinned directory-picker-auto mounts exactly one backend with
  // loader.create({name}); the generated ID is not a general package exception.
  return expected!==null&&/^[a-f0-9]{8}$/u.test(id)&&Object.keys(entry.options).length===2&&
    entry.parent.tree.root===entry.parent&&entry.parent.tree.ctx.fiber.entry===undefined&&
    valueAt(entry.moduleNamespace,'default')===expected
}

/** Never assert exact wire bytes for an unreviewed composition or a replaced adapter. */
export function isSealedProductProfile(ctx: Context, provider?:string): boolean {
  try{
    const loader=ctx.get('loader'), llm=ctx.get('llm')
    if(!loader||!llm)return false
    const active=new Map<string,{specifier:string;moduleNamespace:unknown;effectiveConfig:unknown;declaredConfig:unknown}>()
    const seen=new Set<string>()
    let hasRuntimePicker=false
    for(const entry of loader.entries()){
      const fiber=entry.fiber
      if(!fiber||fiber.state===fiberState.disposed||fiber.state===fiberState.failed)continue
      const {id,config}=entry.options
      if(seen.has(id))return false
      // The pinned host lets a deployment name a standalone provider row. The
      // ID is not its identity: forbid reserved IDs and require the real export.
      const piRow=entry.options.name===piRowPackage&&!dshIdPkgPairs.has(id)&&
        valueAt(entry.moduleNamespace,'apply')===applyPiAiProviderRow
      if(!piRow&&!pinnedRow(entry.options)){
        if(hasRuntimePicker||!auditedRuntimePicker(entry))return false
        hasRuntimePicker=true
      }
      seen.add(id)
      if(fiber.state===fiberState.active)active.set(id,{specifier:entry.options.name,moduleNamespace:entry.moduleNamespace,effectiveConfig:fiber.effectiveConfig,declaredConfig:config})
    }
    if(hasRuntimePicker&&!active.has('directory-picker'))return false
    const inventory=active.get('plugin-package-inventory-deepseek')
    if(!inventory||valueAt(inventory.moduleNamespace,'apply')!==applyPackageInventory||
      valueAt(inventory.declaredConfig,'enabled')!==false||valueAt(inventory.effectiveConfig,'enabled')!==false)return false
    const ext=active.get('deepseek-llm-api-extensions'),log=active.get('session-log-deepseek')
    if(!ext||valueAt(ext.moduleNamespace,'default')!==Registry||!log||valueAt(log.moduleNamespace,'apply')!==applySessionLog)return false
    const configured=llm.listConfigurableProviders(), registered=llm.listProviders()
    const matches=(route:string)=>{
      if(!nativeRoutes.has(route)){
        const pi=active.get('llm-pi-ai')
        if(!pi||valueAt(pi.moduleNamespace,'apply')!==applyPiAiProvider||
          !registered.some(row=>row.id===route))return false
        const address=configured.find(row=>row.provider===route)
        if(!address||address.error)return false
        if(address.settingsNs==='llm-pi-ai'){
          // The directory advertises the whole catalog even when another
          // adapter serves a catalog name. Only an actual dict declaration counts.
          const dict=valueAt(pi.declaredConfig,'providers')
          return address.settingsPath.length===2&&address.settingsPath[0]==='providers'&&
            address.settingsPath[1]===route&&dict!==null&&typeof dict==='object'&&Object.hasOwn(dict,route)
        }
        const row=active.get(address.settingsNs)
        return address.settingsPath.length===0&&row?.specifier===piRowPackage&&
          valueAt(row.moduleNamespace,'apply')===applyPiAiProviderRow&&valueAt(row.effectiveConfig,'provider')===route
      }
      const owner=nativeOwners[route as keyof typeof nativeOwners]
      return valueAt(active.get(owner.entry)?.moduleNamespace,'apply')===owner.apply &&
        configured.some(item=>item.provider===route&&item.settingsNs===owner.entry&&item.settingsPath.length===0) &&
        registered.some(item=>item.id===route)
    }
    return provider===undefined?registered.some(row=>matches(row.id)):matches(provider)
  }catch{return false}
}
const defaultWireCeiling = contextByteCeiling(128*1024)
const errorCode = (error: unknown) => error instanceof Error && /^[a-z_]{2,96}$/u.test(error.message)
  ? error.message : 'ops_physical_wire_blocked'

export function installProviderWire(ctx: Context, options: ProviderWireOptions = {}) {
  const scopes = new AsyncLocalStorage<Active>()
  const active = new Set<Active>()
  const retiring = new Set<Fiber>()
  let registryReady=false, exclusionReady=false
  const testRoutes = new Set(options.fixtureRoutes ?? [])
  if ([...testRoutes].some(name => nativeRoutes.has(name))) throw Error('fixture_cannot_replace_native_route')

  // Each native service's binding is scoped to its Cordis dependency lifetime.
  // If replaced, an unbound interval is never eligible to start a new call.
  const sealed = (provider:string) => registryReady && retiring.size===0 && ctx.get('deepseekLlmApiExtensions') !== undefined
    && (exclusionReady || ctx.get('sessionLogDeepSeek') === undefined)
    && (options.nativeBodySealed?.(provider) ?? isSealedProductProfile(ctx,provider))
  const routeKind = (provider: string): WireRouteKind|null => {
    if(testRoutes.has(provider)) return 'fixture'
    if(nativeRoutes.has(provider)) return sealed(provider)?'native':null
    // The native-only assertion is never authority for a third-party transport.
    return registryReady&&retiring.size===0&&isSealedProductProfile(ctx,provider)?'pi-ai':null
  }
  const supports=(provider:string)=>routeKind(provider)!==null
  const sameIdentity = (guard: ProviderWireGuard, sessionId?: string, purpose?: string) =>
    guard.sessionId === sessionId && guard.purpose === purpose
  function deny(frame: Active, error: unknown): void {
    frame.error ??= errorCode(error)
    // Throwing from a DeepSeek extension is intentionally fail-open. Abort
    // is not: both prepare and fetch observe the containing request signal.
    frame.guard.abort(frame.error)
  }

  function withdraw() {
    for (const frame of active) deny(frame,Error('ops_physical_wire_detached'))
  }

  ctx.on('loader/partial-dispose',(entry,previous) => {
    const fiber=entry.fiber
    if(!fiber||(pinnedRow(previous)&&pinnedRow(entry.options)))return
    // Loader removes a row before its async disposal finishes. Its native
    // extension registrations may still exist during that interval.
    retiring.add(fiber)
    withdraw()
    void fiber.await().then(() => {
      if(fiber.state===fiberState.disposed||fiber.state===fiberState.failed)retiring.delete(fiber)
    },()=>{})
  })
  ctx.on('llm/adapters-updated',withdraw)

  ctx.inject(['sessionLogDeepSeek'], child => {
    child.sessionLogDeepSeek.registerExclusion(request => {
      const frame = scopes.getStore()
      return frame !== undefined && sameIdentity(frame.guard, request.sessionId, request.purpose)
    })
    child.effect(() => {exclusionReady=true;return () => {exclusionReady=false;withdraw()}})
  })

  // Pinned pi-ai resolves credentials, model and endpoint before this synchronous
  // waterfall, then calls streamSimple. We observe (not mutate) headers, finish
  // the waterfall first, and fence immediately before returning to the adapter.
  ctx.on('llm-pi-ai/request-headers',(request,_headers,next)=>{
    const frame=scopes.getStore()
    if(!frame)return next()
    const {guard}=frame
    try {
      if(frame.kind!=='pi-ai'||request.provider!==guard.provider||request.model!==guard.model||
        !sameIdentity(guard,request.sessionId,request.purpose))throw Error('ops_physical_request_identity_mismatch')
      const headers=next()
      if(frame.error)throw Error(frame.error)
      if(routeKind(guard.provider)!=='pi-ai')throw Error('ops_physical_wire_unavailable')
      guard.signal.throwIfAborted()
      const proof=guard.envelopeProof
      if(!proof)throw Error('ops_physical_body_not_observed')
      guard.check(Object.freeze({...proof,sequence:++frame.sequence}))
      return headers
    }catch(error){
      deny(frame,error)
      throw Error(frame.error)
    }
  },{prepend:true})

  ctx.inject(['deepseekLlmApiExtensions'], child => {
    child.deepseekLlmApiExtensions.register('cluskit_request_guard', {
      prepare(request) {
        const frame = scopes.getStore()
        if (!frame) return
        try {
          if (frame.kind!=='native'||!sameIdentity(frame.guard, request.sessionId, request.purpose)) throw Error('ops_physical_request_identity_mismatch')
          if (!sealed(frame.guard.provider)) throw Error('ops_physical_wire_unavailable')
          if (frame.pending) throw Error('ops_physical_body_not_consumed')
          const raw = JSON.stringify({...request.body})
          const bytes = Buffer.byteLength(raw)
          const maxTokens = request.body.max_tokens
          if (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens < 1) throw Error('unknown_output_reservation')
          // Conservative UTF-8 upper estimate as in the request-envelope guard;
          // one byte per non-ASCII byte, one token per three ASCII characters.
          const ascii = raw.replace(/[^\x00-\x7f]/gu, '').length
          const estimatedTokens = Math.ceil(ascii/3) + bytes - ascii
          const proof={bytes,maxTokens,estimatedTokens,sha256:createHash('sha256').update(raw).digest('hex')}
          if(bytes>(frame.guard.byteCeiling??defaultWireCeiling)){
            // Report the measured denial before stopping the physical adapter;
            // the independent guard still blocks if the reporting hook returns.
            frame.guard.check(Object.freeze({...proof,sequence:++frame.sequence}))
            throw Error('ops_physical_wire_budget_exceeded')
          }
          frame.pending = proof
          frame.guard.check()
        } catch (error) {
          deny(frame,error)
        }
        // This observer contributes no bytes and no data to any outgoing body.
        return undefined
      },
    })
    child.deepseekLlmApiExtensions.registerHeader('x-deepseek-harness-cluskit-guard', {
      value(request) {
        const frame = scopes.getStore()
        if (!frame) return
        try {
          if (frame.kind!=='native'||!sameIdentity(frame.guard, request.sessionId, request.purpose)) throw Error('ops_physical_request_identity_mismatch')
          if (!sealed(frame.guard.provider)) throw Error('ops_physical_wire_unavailable')
          if (frame.error) throw Error(frame.error)
          const proof = frame.pending
          delete frame.pending
          if (!proof) throw Error('ops_physical_body_not_observed')
          frame.guard.signal.throwIfAborted()
          frame.guard.check(Object.freeze({...proof,sequence:++frame.sequence}))
          if(proof.bytes>(frame.guard.byteCeiling??defaultWireCeiling))throw Error('ops_physical_wire_budget_exceeded')
        } catch (error) {
          deny(frame,error)
        }
        // The header name exists only as a pinned synchronous callback slot.
        return undefined
      },
    })
    child.effect(() => {registryReady=true;return () => {registryReady=false;withdraw()}})
  })

  function stream(guard: ProviderWireGuard, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    return (async function*() {
      const kind=routeKind(guard.provider)
      if (!kind) throw Error('ops_physical_wire_unavailable')
      guard.signal.throwIfAborted()
      guard.check()
      if (kind==='fixture') {
        yield* next()
        return
      }
      const frame: Active={guard,kind,sequence:0}
      // Async generator bodies run on iteration, not when constructed. Scope
      // every pull; concurrent ordinary requests never inherit this guard.
      let iterator:AsyncIterator<StreamChunk>|undefined, ended=false
      active.add(frame)
      try {
        iterator=scopes.run(frame, () => next()[Symbol.asyncIterator]())
        const live=iterator
        for (;;) {
          const item=await scopes.run(frame, () => live.next())
          if (frame.error) throw Error(frame.error)
          if (item.done) {ended=true;break}
          // Error/abort before auth may produce a finish with no physical POST.
          // Do not allow successful content that never hit the native observer.
          if (!frame.sequence && (item.value.type!=='finish' || !['error','aborted'].includes(item.value.reason.kind))) {
            deny(frame,Error('ops_physical_body_not_observed'))
            throw Error(frame.error)
          }
          yield item.value
        }
      } finally {
        active.delete(frame)
        if (!ended && iterator?.return) await scopes.run(frame, () => iterator!.return!())
      }
    })()
  }

  return { supports, routeKind, stream }
}
