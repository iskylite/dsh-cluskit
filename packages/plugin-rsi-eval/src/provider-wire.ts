import {AsyncLocalStorage} from 'node:async_hooks'
import {createHash} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import type {} from '@deepseek-ai/dsh-session-log-deepseek'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import type {StreamChunk} from '@deepseek-ai/dsh-llm'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {contextByteCeiling,minByteCeiling} from './context-budget.ts'

declare module '@deepseek-ai/dsh-deepseek-llm-api-extensions' {
  interface DeepSeekLlmApiExtensionMap { cluskit_request_guard: null }
  interface DeepSeekLlmApiHeaderMap { 'x-deepseek-harness-cluskit-guard': string }
}

export interface NativeWireProof {
  /** Measurements precede DSH extensions or SDK serialization. */
  readonly scope?: 'native-base'|'dsh-envelope'
  readonly bytes: number
  readonly sha256: string
  readonly estimatedTokens: number
  readonly maxTokens: number
  readonly sequence: number
}

type Tx=Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export function recordRequestProof(tx:Tx,id:string,proof:NativeWireProof,decision:'armed'|'blocked',reason:string|null,now:number,kind:WireRouteKind|null){
  const scope=proof.scope??(kind==='pi-ai'?'dsh-envelope':'native-body')
  tx.prepare(`INSERT INTO rsi_transport_proofs
    (attempt_id,sequence,payload_sha,body_bytes,estimated_tokens,output_tokens,decision,reason,created_at,measurement_scope)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,proof.sequence,proof.sha256,proof.bytes,proof.estimatedTokens,proof.maxTokens,decision,reason,now,scope)
}

// DSH owns the final JSON. Leave headroom in context-sized byte budgets,
// without charging the estimate as measured bytes or as prompt tokens.
// Smaller limits (Router, probes) apply to business content only.
const extensionReserve=32*1024
export function budgetedBytes(proof:NativeWireProof){
  return proof.bytes+(proof.scope==='native-base'?extensionReserve:0)
}
function nativeLimit(guard:ProviderWireGuard){
  const limit=guard.byteCeiling??defaultWireCeiling
  return limit>=minByteCeiling?limit-extensionReserve:limit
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
  /** Sync SQLite/domain fence. A proof is supplied at native header preparation or at pi-ai header preparation. */
  check(proof?: NativeWireProof): void
  /** Must synchronously abort the exact signal observed by the native adapter. */
  abort(reason: string): void
}

export interface ProviderWireOptions {
  /** Internal-only isolated host fixture adapter routes. Never read from a profile or RPC. */
  fixtureRoutes?: readonly string[]
}

type WireRouteKind = 'native'|'pi-ai'|'fixture'
interface Active {
  readonly guard: ProviderWireGuard
  readonly kind: 'native'|'pi-ai'
  pending?: Omit<NativeWireProof, 'sequence'>
  sequence: number
  error?: string
}

const nativeRoutes = new Set(['deepseek-official','deepseek-account'])
export const isNativeRoute=(provider:string)=>nativeRoutes.has(provider)
type WireReject=(reason:string,detail?:string)=>void

export function formatWireReason(code:string,detail?:string):string{
 if(detail)return detail
 switch(code){
  case 'host_services_unavailable':return 'DSH 模型服务尚未就绪，请稍候或重启 DSH'
  case 'provider_not_registered':return '所选模型提供方尚未在 DSH「模型」设置中启用或注册'
  case 'provider_not_configured':return '所选模型提供方缺少接口地址或 API 密钥，请在「设置 → 模型」检查配置'
  case 'registry_unavailable':return 'DeepSeek 官方模型扩展尚未就绪，请检查账号或稍候重试'
  case 'profile_inspection_failed':return '读取模型配置时出现异常，请点击「刷新模型目录」重试'
  default:return code?'所选模型当前不可用（'+code+'），请在「设置 → 模型」检查配置':'所选模型当前不可用，请检查配置'
 }
}

/** Check that the requested LLM provider exists and is configured on the host. */
export function isProviderRouteReady(ctx: Context, provider?:string, report?:WireReject): boolean {
  const reject=(reason:string,detail?:string)=>{report?.(reason,detail);return false}
  try{
    const llm=ctx.get('llm')
    if(!llm)return reject('host_services_unavailable')
    const configured=llm.listConfigurableProviders(), registered=llm.listProviders()
    const usable=(route:string)=>registered.some(row=>row.id===route)&&
      configured.some(row=>row.provider===route&&!row.error)
    if(provider===undefined)return registered.some(row=>usable(row.id))
    if(!registered.some(row=>row.id===provider))return reject('provider_not_registered')
    if(!configured.some(row=>row.provider===provider&&!row.error))return reject('provider_not_configured')
    return true
  }catch{return reject('profile_inspection_failed')}
}
const defaultWireCeiling = contextByteCeiling(128*1024)
const errorCode = (error: unknown) => error instanceof Error && /^[a-z_]{2,96}$/u.test(error.message)
  ? error.message : 'ops_physical_wire_blocked'

export function installProviderWire(ctx: Context, options: ProviderWireOptions = {}) {
  const scopes = new AsyncLocalStorage<Active>()
  const active = new Set<Active>()
  let registryReady=false
  const testRoutes = new Set(options.fixtureRoutes ?? [])
  if ([...testRoutes].some(name => nativeRoutes.has(name))) throw Error('fixture_cannot_replace_native_route')

  const nativeReady = (provider:string,report?:WireReject) => {
    if(!registryReady || ctx.get('deepseekLlmApiExtensions') === undefined){report?.('registry_unavailable');return false}
    return isProviderRouteReady(ctx,provider,report)
  }
  const routeKind = (provider: string,report?:WireReject): WireRouteKind|null => {
    if(testRoutes.has(provider)) return 'fixture'
    if(nativeRoutes.has(provider)) return nativeReady(provider,report)?'native':null
    return isProviderRouteReady(ctx,provider,report)?'pi-ai':null
  }
  // Admission can fail before there is a wire attempt. Record the cause
  // against the exact selection, not a synthetic charge or transport proof.
  function requireRoute(provider:string,store:OpsStore,selectionId:string):WireRouteKind{
    let reason='native_guard_unavailable'
    const kind=routeKind(provider,value=>{reason=value})
    if(kind)return kind
    store.writeTx(tx=>tx.prepare("UPDATE rsi_context_selections SET state='rejected',reason=? WHERE selection_id=? AND state='selected'")
      .run('ops_physical_wire_unavailable:'+reason,selectionId))
    throw Error('ops_physical_wire_unavailable')
  }
  const routeDiagnostic = (provider: string): string | undefined => {
    let reason = 'native_guard_unavailable', detail: string | undefined
    const kind = routeKind(provider, (code, message) => { reason = code; detail = message })
    if (kind !== null) return undefined
    return formatWireReason(reason, detail)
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

  ctx.on('llm/adapters-updated',withdraw)

  ctx.inject(['sessionLogDeepSeek'], child => {
    child.sessionLogDeepSeek.registerExclusion(request => {
      const frame = scopes.getStore()
      return frame !== undefined && sameIdentity(frame.guard, request.sessionId, request.purpose)
    })
    child.effect(() => () => withdraw())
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
      guard.check(Object.freeze({...proof,scope:'dsh-envelope' as const,sequence:++frame.sequence}))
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
          if (!nativeReady(frame.guard.provider)) throw Error('ops_physical_wire_unavailable')
          if (frame.pending) throw Error('ops_physical_body_not_consumed')
          const raw = JSON.stringify({...request.body})
          const bytes = Buffer.byteLength(raw)
          const maxTokens = request.body.max_tokens
          if (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens < 1) throw Error('unknown_output_reservation')
          // Conservative UTF-8 upper estimate as in the request-envelope guard;
          // one byte per non-ASCII byte, one token per three ASCII characters.
          const ascii = raw.replace(/[^\x00-\x7f]/gu, '').length
          const estimatedTokens = Math.ceil(ascii/3) + bytes - ascii
          const proof={scope:'native-base' as const,bytes,maxTokens,estimatedTokens,sha256:createHash('sha256').update(raw).digest('hex')}
          if(bytes>nativeLimit(frame.guard)){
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
          if (!nativeReady(frame.guard.provider)) throw Error('ops_physical_wire_unavailable')
          if (frame.error) throw Error(frame.error)
          const proof = frame.pending
          delete frame.pending
          if (!proof) throw Error('ops_physical_body_not_observed')
          frame.guard.signal.throwIfAborted()
          frame.guard.check(Object.freeze({...proof,sequence:++frame.sequence}))
          if(proof.bytes>nativeLimit(frame.guard))throw Error('ops_physical_wire_budget_exceeded')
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

  return { supports, routeKind, routeDiagnostic, requireRoute, stream }
}
