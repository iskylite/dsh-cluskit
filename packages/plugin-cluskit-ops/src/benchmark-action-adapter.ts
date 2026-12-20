import type {ActionAuthority,ActionBindingDefinition,ActionJson,ActionTargetSnapshot} from '@cluskit/plugin-ops-store'
import {compileMcpSchema} from '@cluskit/plugin-ops-mcp'
import type {TypedActionAdapter} from './action-adapter.ts'
import type {CluskitPool} from './cluskit-pool.ts'
import {verifyNativeExecution} from './action-verification.ts'

const object=(value:unknown):value is Record<string,ActionJson>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const allowed=new Set(['idempotency_key','sync','nodes','benchmark','device','mode','protocol','timeout','iterations','group_size','percent','trace','dcu','fanout','numa','alg','ibperf_hcas','ibperf_runtime'])
/** Host-derived configured provider contract. The owner supplies an action
 * label and CAS, never catalogue digests, schema or provider identity. */
export function configuredBenchmarkDefinition(pool:CluskitPool,action:string):ActionBindingDefinition{
 const progressive=pool.progressiveActionDefinition(action)
 if(progressive)return progressive
 const catalog=pool.nativeActionCatalog(),cap=(supported:boolean)=>({supported,verified:false,evidenceRefs:[]})
 if(!catalog.inputSchema||!catalog.nativeRoute)throw Error('benchmark_native_contract_unavailable')
 return {action,effect:'device_write',transportKind:'cluskit2_benchmark',providerId:catalog.providerId,providerRevision:catalog.providerRevision,toolName:catalog.toolName,toolDigest:catalog.toolDigest,
  inputSchema:catalog.inputSchema as ActionBindingDefinition['inputSchema'],outputSchema:catalog.outputSchema as ActionBindingDefinition['outputSchema'],nativeRoute:catalog.nativeRoute as NonNullable<ActionBindingDefinition['nativeRoute']>,
  argsTemplate:{kind:'identity'},targetMapping:{kind:'cluskit2_benchmark_v1'},effectMapping:{kind:'cluskit2_benchmark_v1'},risk:'destructive',verification:'manual',idempotency:'original_key',maxTargets:16_384,timeoutMs:86_400_000,
  capabilities:{start:cap(true),lookup:cap(true),status:cap(true),evidence:cap(false),cancel:cap(false),verify:cap(false),compensate:cap(false)}}
}
/** First native adapter: the already configured, pinned Cluskit2 protocol.
 * Lazy wrappers with a different child schema are deliberately unavailable
 * until an exact native binding/argument mapper has been implemented. */
export function benchmarkActionAdapter(pool:CluskitPool,authority:ActionAuthority):TypedActionAdapter{
 const validateArgumentsIn=(_tx:Parameters<TypedActionAdapter['validateBindingIn']>[0],binding:ActionBindingDefinition,args:ActionJson,targets:ActionTargetSnapshot)=>{
  pool.validateActionBinding(binding)
  if(!object(args)||Object.keys(args).some(key=>!allowed.has(key))||typeof args.idempotency_key!=='string'||!args.idempotency_key||args.sync!==false||
   typeof args.nodes!=='string'||typeof args.benchmark!=='string'||!/^[A-Za-z0-9][\w:-]{0,95}$/u.test(args.benchmark))throw Error('invalid_benchmark_action_arguments')
  const addresses=targets.targets.map(target=>{
   if(!object(target.snapshot)||target.snapshot.kind!=='node'||!['debugging','pending_delivery'].includes(String(target.snapshot.lifecycleState))||typeof target.snapshot.address!=='string'||target.snapshot.sourceObjectRef!==target.objectRef)throw Error('benchmark_action_scope_unavailable')
   return target.snapshot.address
  })
  if(new Set(addresses).size!==addresses.length||args.nodes!==addresses.join(','))throw Error('benchmark_action_target_mismatch')
  if(args.protocol!==undefined&&!['ssh','tree'].includes(String(args.protocol))||args.mode!==undefined&&!['single','mp','separate','osu'].includes(String(args.mode)))throw Error('invalid_benchmark_action_arguments')
  if(!object(binding.inputSchema)||!compileMcpSchema(binding.inputSchema)(args))throw Error('invalid_benchmark_action_arguments')
 }
 return {kind:'cluskit2_benchmark',validateBindingIn:(_tx,definition)=>pool.validateActionBinding(definition),validateArgumentsIn,validateVerificationIn:verifyNativeExecution,
  prepare:(frozen,signal)=>pool.prepareAction(frozen,authority,signal),lookup:(original,signal)=>pool.lookupAction(original,signal)}
}
