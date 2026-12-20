import {randomUUID} from 'node:crypto'
import {types} from 'node:util'
import {planRolloutWaves,shouldTripCircuitBreaker,type ActionAuthority,type ActionOriginalKey,type ActionObservation,type OwnerActionCAS,type ActionCancelCommand,type PlannedWave,type RolloutWavePolicy} from '@cluskit/plugin-ops-store'
import {ActionAdapterRegistry,type PreparedAction,type TypedActionAdapter} from './action-adapter.ts'

export interface ActionRuntimeOptions {now?:()=>number;onError?:(code:string)=>void;roundLimit?:number;consumer?:boolean;rolloutPolicy?:RolloutWavePolicy}
export interface RolloutMandateTarget {actionMandateId:string;targetRef:string;group?:string}
export interface RolloutDispatchResult {tripped:boolean;completed:number;failed:number;executedWaves:PlannedWave[];skippedMandateIds:string[]}
export type ActionCancelRequest=OwnerActionCAS&{operationId:string;confirmationPhase?:1|2}
export type ActionCancelResult={operation:ActionOriginalKey;cancelSupported:false}|{operation:ActionOriginalKey;cancelSupported:true;decision:'confirm_required'|'approved';duplicate:boolean;queued:boolean}
const code=(error:unknown)=>types.isNativeError(error)&&/^[a-z][a-z0-9_]{2,100}$/u.test(error.message)?error.message:'action_consumer_unavailable'
/** Sole consumer of kind=action. Domain benchmark dispatch and evidence remain
 * with their existing producer; no remote state or attempts are held here. */
export class ActionRuntime {
 readonly #flight=new Map<string,Promise<ActionOriginalKey>>()
 readonly #sending=new Set<string>()
 readonly #recovering=new Set<string>()
 readonly #cancels=new Map<string,Promise<ActionCancelResult>>()
 readonly #registrations=new Set<()=>void>()
 readonly #now:()=>number
 readonly #limit:number
 #round:Promise<void>|undefined
 #timer:ReturnType<typeof setInterval>|undefined
 #closed=false
 constructor(readonly authority:ActionAuthority,readonly adapters=new ActionAdapterRegistry(),readonly options:ActionRuntimeOptions={}){
  this.#now=options.now??Date.now;this.#limit=options.roundLimit??64
  if(!Number.isSafeInteger(this.#limit)||this.#limit<1||this.#limit>256)throw Error('invalid_action_round_limit')
 }
 registerAdapter(adapter:TypedActionAdapter){
  if(this.#closed)throw Error('action_runtime_closed')
  const offRegistry=this.adapters.register(adapter)
  let offBinding:()=>void=()=>{},offConsumer:()=>void=()=>{}
  try{offBinding=this.authority.registerBindingAdapter(adapter.kind,adapter);if(this.options.consumer!==false)offConsumer=this.authority.registerConsumer(adapter.kind)}
  catch(error){offBinding();offRegistry();throw error}
  const off=()=>{offConsumer();offBinding();offRegistry();this.#registrations.delete(off)}
  this.#registrations.add(off);return off
 }
 #single(key:string,work:()=>Promise<ActionOriginalKey>){
  if(this.#closed)return Promise.reject(Error('action_runtime_closed'))
  const existing=this.#flight.get(key);if(existing)return existing
  const pending=Promise.resolve().then(work).finally(()=>{if(this.#flight.get(key)===pending)this.#flight.delete(key)})
  this.#flight.set(key,pending);return pending
 }
 dispatch(actionMandateId:string):Promise<ActionOriginalKey>{
  if(this.options.consumer===false)return Promise.reject(Error('control_plane_daemon_required'))
  return this.#single('mandate:'+actionMandateId,async()=>{
   const existing=this.authority.committed(actionMandateId)
   if(existing)return existing
   const frozen=this.authority.prepareApproved(actionMandateId),adapter=this.adapters.require(frozen.binding.transportKind)
   let prepared:PreparedAction|undefined
   try{
    prepared=await adapter.prepare(structuredClone(frozen))
    if(this.#closed)throw Error('action_runtime_closed')
    if(types.isAsyncFunction(prepared.start))throw Error('action_async_start_unavailable')
    const p=prepared.frozen
    if(p.operationId!==frozen.operationId||p.stepExecutionId!==frozen.stepExecutionId||p.bindingDigest!==frozen.bindingDigest||
     p.argsHash!==frozen.argsHash||p.targetSnapshotHash!==frozen.targetSnapshotHash||p.providerId!==frozen.providerId||
     p.providerRevision!==frozen.providerRevision||p.requestKey!==frozen.requestKey||p.businessArgsHash!==frozen.businessArgsHash||
     p.wireArgsHash!==frozen.wireArgsHash)throw Error('action_prepared_identity_changed')
    // All asynchronous setup is complete. There is no await between commit and
    // start; start must consume the private authority permit adjacent to send.
    const committed=this.authority.commitApproved({actionMandateId,stepExecutionId:frozen.stepExecutionId},prepared.validateIn)
    if(!committed.fresh)return this.authority.original(committed.operationId)
    if(!committed.permit)throw Error('action_initial_permit_missing')
    this.#sending.add(committed.operationId)
    try{
     const pending=prepared.start(committed.permit)
     const observation=await pending
     // Even a terminal-looking Start result is an ACK. Exit belongs to a
     // separate original-key observation, never this submission response.
     this.authority.recordObservation(this.authority.sealObservation(adapter,{...observation,remoteExitVerified:false,remoteExitGeneration:null},'start'),{expectedWaitVersion:committed.waitVersion})
    }catch(error){
     this.authority.markUnknown(committed.operationId,'action_start_unconfirmed')
     this.options.onError?.(code(error))
    }finally{this.#sending.delete(committed.operationId)}
    return this.authority.original(committed.operationId)
   }finally{await prepared?.close?.()}
  })
 }
 reconcile(operationId:string):Promise<ActionOriginalKey>{return this.#lookup(operationId)}
 #lookup(operationId:string,recoveryGeneration?:number):Promise<ActionOriginalKey>{
  if(recoveryGeneration!==undefined){
   if(this.#sending.has(operationId)||this.#recovering.has(operationId)||this.#flight.has('operation:'+operationId))return Promise.reject(Error('action_recovery_lookup_busy'))
   this.#recovering.add(operationId)
  }else if(this.#recovering.has(operationId))return Promise.resolve(this.authority.original(operationId))
  const pending=this.#single((recoveryGeneration===undefined?'operation:':'recovery:')+operationId,async()=>{
   if(this.#sending.has(operationId))return this.authority.original(operationId)
   const recovery=recoveryGeneration===undefined?undefined:this.authority.beginRecovery(operationId,recoveryGeneration)
   const original=recovery?.original??this.authority.original(operationId)
   if(original.state==='completed'||original.state==='failed')return original
   const adapter=this.adapters.get(original.frozen.binding.transportKind)
   if(!adapter){this.authority.markUnknown(operationId,'action_original_adapter_unavailable');return this.authority.original(operationId)}
   let observation:ActionObservation,phase:'lookup'|'host_unknown'='lookup'
   try{observation=await adapter.lookup(structuredClone(original))}
   catch{observation=this.#unknown(original,'action_original_lookup_unavailable');phase='host_unknown'}
   this.authority.recordObservation(this.authority.sealObservation(adapter,{...observation,...recovery?{recoveryAttemptId:recovery.attemptId}:{}},phase),{expectedWaitVersion:original.waitVersion})
   return this.authority.original(operationId)
  })
  return recoveryGeneration===undefined?pending:pending.finally(()=>this.#recovering.delete(operationId))
 }
 reconcileRestored(operationId:string,expectedGeneration:number){return this.#lookup(operationId,expectedGeneration)}
 /** Owner-only convergence. Cancellation uses its own durable attempt and
  * one-shot permit, never a new occurrence or a borrowed Start permission. */
 cancel(input:string|ActionCancelRequest,ownerRequest?:OwnerActionCAS&{confirmationPhase?:1|2}):Promise<ActionCancelResult>{
  if(this.#closed)return Promise.reject(Error('action_runtime_closed'))
  const operationId=typeof input==='string'?input:input.operationId,request=typeof input==='string'?ownerRequest:input,
   original=this.authority.original(operationId),adapter=this.adapters.get(original.frozen.binding.transportKind)
  if(!adapter?.prepareCancel||!original.frozen.binding.capabilities.cancel.supported)return Promise.resolve({operation:original,cancelSupported:false})
  if(!request)return Promise.reject(Error('action_owner_cancel_required'))
  const queued=this.authority.queueCancel({...request,operationId})
  if(this.options.consumer===false||!queued.queued||!queued.cancelCommandId)return Promise.resolve({operation:this.authority.original(operationId),cancelSupported:true,
   decision:queued.decision,duplicate:queued.duplicate,queued:queued.queued===true})
  return this.#cancelCommand({commandId:queued.cancelCommandId,operationId,ownerCAS:request})
 }
 #cancelCommand(command:ActionCancelCommand):Promise<ActionCancelResult>{
  const {operationId,commandId}=command,original=this.authority.original(operationId),adapter=this.adapters.require(original.frozen.binding.transportKind)
  if(!adapter.prepareCancel)return Promise.reject(Error('action_cancel_adapter_unavailable'))
  const key=commandId,old=this.#cancels.get(key);if(old)return old
  const pending=Promise.resolve().then(async():Promise<ActionCancelResult>=>{
   const prepared=await adapter.prepareCancel!(structuredClone(original))
   try{
    if(this.#closed)throw Error('action_runtime_closed')
    if(types.isAsyncFunction(prepared.start))throw Error('action_async_cancel_unavailable')
    const receipt=this.authority.commitQueuedCancel(commandId,prepared.validateIn)
    if(receipt.fresh){
     if(!receipt.permit)throw Error('action_cancel_permit_missing')
     let observation:ActionObservation
     try{observation=await prepared.start(receipt.permit)}
     catch(error){observation=this.#unknown(receipt.original,'action_cancel_unconfirmed');this.options.onError?.(code(error))}
     this.authority.recordObservation(this.authority.sealObservation(adapter,{...observation,remoteExitVerified:false,remoteExitGeneration:null},'cancel'),{expectedWaitVersion:receipt.original.waitVersion})
    }
    return {operation:this.authority.original(operationId),cancelSupported:true,decision:receipt.decision,duplicate:receipt.duplicate,queued:false}
   }finally{await prepared.close?.()}
  }).finally(()=>{if(this.#cancels.get(key)===pending)this.#cancels.delete(key)})
  this.#cancels.set(key,pending);return pending
 }
 #unknown(original:ActionOriginalKey,reason:string):ActionObservation{
  return {eventId:randomUUID(),operationId:original.operationId,providerId:original.providerId,providerRevision:original.providerRevision,
   requestKey:original.requestKey,remoteJobId:original.remoteJobId,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,
   raw:{reason},observedAt:this.#now()}
 }
 async dispatchRollout(mandates:readonly RolloutMandateTarget[],policy:RolloutWavePolicy=this.options.rolloutPolicy??{}):Promise<RolloutDispatchResult>{
  if(this.#closed||this.options.consumer===false)return {tripped:false,completed:0,failed:0,executedWaves:[],skippedMandateIds:mandates.map(m=>m.actionMandateId)}
  const byTarget=new Map<string,RolloutMandateTarget>()
  const groups=new Map<string,string>()
  for(const m of mandates){
   byTarget.set(m.targetRef,m)
   if(m.group)groups.set(m.targetRef,m.group)
  }
  const waves=planRolloutWaves([...byTarget.keys()],policy,groups.size?ref=>groups.get(ref)??'default':undefined)
  let completed=0,failed=0,tripped=false
  const executedWaves:PlannedWave[]=[]
  const executedIds=new Set<string>()
  for(const wave of waves){
   if(this.#closed||tripped)break
   executedWaves.push(wave)
   const results=await Promise.allSettled(wave.refs.map(ref=>{
    const m=byTarget.get(ref)!
    executedIds.add(m.actionMandateId)
    return this.dispatch(m.actionMandateId)
   }))
   for(const res of results){
    if(res.status==='fulfilled'&&res.value.state!=='failed')completed++
    else{
     failed++
     if(res.status==='rejected')this.options.onError?.(code(res.reason))
    }
   }
   if(shouldTripCircuitBreaker(completed,failed,policy)){
    tripped=true
    this.options.onError?.('action_rollout_circuit_breaker_tripped')
    break
   }
  }
  const skippedMandateIds=mandates.filter(m=>!executedIds.has(m.actionMandateId)).map(m=>m.actionMandateId)
  return {tripped,completed,failed,executedWaves,skippedMandateIds}
 }
 tick():Promise<void>{
  if(this.#closed||this.options.consumer===false)return Promise.resolve()
  if(this.#round)return this.#round
  this.#round=Promise.resolve().then(async()=>{
   const runBounded=async<T>(items:T[],concurrency:number,fn:(item:T)=>Promise<unknown>)=>{
    let next=0
    const workers=Array.from({length:Math.min(concurrency,items.length)},async()=>{
     while(!this.#closed&&next<items.length){
      const item=items[next++]!
      try{await fn(item)}catch(error){this.options.onError?.(code(error))}
     }
    })
    await Promise.allSettled(workers)
   }
   await runBounded(this.authority.readyCancels(this.#limit),8,c=>this.#cancelCommand(c))
   // Old external responsibility is serviced before making fresh commitments.
   await runBounded(this.authority.dueLookups(this.#limit),16,o=>this.reconcile(o.operationId))
   if(this.#closed)return
   const ready=this.authority.ready(this.#limit)
   if(ready.length>1&&this.options.rolloutPolicy){
    await this.dispatchRollout(ready.map(c=>({actionMandateId:c.actionMandateId,targetRef:c.actionMandateId})),this.options.rolloutPolicy)
   }else{
    await runBounded(ready,16,c=>this.dispatch(c.actionMandateId))
   }
  }).finally(()=>{this.#round=undefined})
  return this.#round
 }
 start(onError?:(code:string)=>void){
  if(this.#closed||this.#timer)return
  if(onError)this.options.onError=onError
  const tick=()=>{void this.tick().catch(error=>this.options.onError?.(code(error)))}
  this.#timer=setInterval(tick,1000);this.#timer.unref();tick()
 }
 async close(){
  this.#closed=true;clearInterval(this.#timer);this.#timer=undefined
  await this.#round
  await Promise.allSettled([...this.#flight.values()])
  await Promise.allSettled([...this.#cancels.values()])
  try{await this.adapters.close()}finally{for(const off of [...this.#registrations])off()}
 }
}
