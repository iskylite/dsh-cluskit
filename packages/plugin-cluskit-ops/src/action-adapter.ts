import type {
 ActionBindingAdapter,ActionOriginalKey,ActionPreparedValidator,ActionObservation,
 ActionStartPermit,ActionTransportKind,FrozenAction,
 ActionCancelPermit,ActionCancelValidator,
} from '@cluskit/plugin-ops-store'

/** Only trusted host code registers adapters. No tool/RPC accepts an adapter,
 * validator, permit or provider identity supplied by a model. */
export interface PreparedAction {
 readonly frozen:FrozenAction
 /** Synchronous final database/catalog/credential-identity validation. */
 readonly validateIn:ActionPreparedValidator
 /** This entry point is deliberately not an async function: consume the
  * authority's one-shot permit and invoke the raw request primitive before
  * yielding. Promise handling and receipt validation follow that primitive. */
 start(permit:ActionStartPermit):Promise<ActionObservation>
 close?():void|Promise<void>
}
export interface PreparedActionCancel {
 readonly original:ActionOriginalKey
 readonly validateIn:ActionCancelValidator
 start(permit:ActionCancelPermit):Promise<ActionObservation>
 close?():void|Promise<void>
}

export interface TypedActionAdapter extends ActionBindingAdapter {
 readonly kind:ActionTransportKind
 /** Complete all asynchronous setup here, before commitApproved. */
 prepare(frozen:FrozenAction,signal?:AbortSignal):Promise<PreparedAction>
 /** Historical key and frozen provider pin are authoritative. Missing original
  * capability produces an inconclusive observation, never another Start. */
 lookup(original:ActionOriginalKey,signal?:AbortSignal):Promise<ActionObservation>
 /** Optional cancellation only requests convergence. ACK cannot prove exit. */
 prepareCancel?(original:ActionOriginalKey,signal?:AbortSignal):Promise<PreparedActionCancel>
 close?():void|Promise<void>
}

export class ActionAdapterRegistry {
 readonly #adapters=new Map<ActionTransportKind,TypedActionAdapter>()
 register(adapter:TypedActionAdapter):()=>void {
  if(this.#adapters.has(adapter.kind))throw Error('action_adapter_already_registered')
  this.#adapters.set(adapter.kind,adapter)
  return ()=>{if(this.#adapters.get(adapter.kind)===adapter)this.#adapters.delete(adapter.kind)}
 }
 get(kind:ActionTransportKind){return this.#adapters.get(kind)}
 require(kind:ActionTransportKind){
  const adapter=this.get(kind)
  if(!adapter)throw Error('action_adapter_unavailable')
  return adapter
 }
 async close(){
  const adapters=[...this.#adapters.values()];this.#adapters.clear()
  const results=await Promise.allSettled(adapters.map(adapter=>adapter.close?.()))
  const errors=results.filter((r):r is PromiseRejectedResult=>r.status==='rejected').map(r=>r.reason)
  if(errors.length)throw new AggregateError(errors,'action_adapter_close_failed')
 }
}
