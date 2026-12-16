import {createHash,randomUUID} from 'node:crypto'
import type {ActionAuthority,ActionBindingDefinition,ActionCancelPermit,ActionCancelValidator,ActionJson,ActionObservation,ActionOriginalKey,ActionPreparedValidator,ActionStartPermit,ActionTargetSnapshot,FrozenAction} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson,compileMcpSchema} from '@cluskit/plugin-ops-mcp'
import {nativeBenchmarkObservation} from './cluskit-pool.ts'
import type {TypedActionAdapter} from './action-adapter.ts'
import {verifyNativeExecution} from './action-verification.ts'
import type {OriginalSelector} from './coverage-originals.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
export interface NativeBenchmarkGateway {
 previewBenchmarkAction?(q:{connectionId:string;revision:number;action:string},signal?:AbortSignal):Promise<{definition:ActionBindingDefinition;previewDigest:string}>
 prepareBenchmarkAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal):Promise<{validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>}>
 lookupBenchmarkAction(original:ActionOriginalKey,signal?:AbortSignal):Promise<{data:Record<string,unknown>;isError?:boolean}>
 benchmarkEvidenceEvents?(original:ActionOriginalKey,signal?:AbortSignal):Promise<unknown[]>
 benchmarkOriginalLogs?(original:ActionOriginalKey,selectors:readonly OriginalSelector[],signal?:AbortSignal):Promise<Map<string,Buffer>>
 actionConnectionIdentityIn(tx:Tx,ref:{connectionId:string;revision:number}):string
 prepareCancelAction?(original:ActionOriginalKey,authority:ActionAuthority,signal?:AbortSignal):Promise<{original:ActionOriginalKey;validateIn:ActionCancelValidator;start(permit:ActionCancelPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>;close?():void|Promise<void>}>
}
const object=(v:unknown):v is Record<string,ActionJson>=>!!v&&typeof v==='object'&&!Array.isArray(v)
const equal=(a:unknown,b:unknown)=>canonicalMcpJson(a)===canonicalMcpJson(b)
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const safeArgs=new Set(['idempotency_key','sync','nodes','benchmark','device','mode','protocol','timeout','iterations','group_size','percent','trace','dcu','fanout','numa','alg','ibperf_hcas','ibperf_runtime'])
/** Progressive clusmcp native benchmark route, independent of the legacy
 * runner/provider configuration. The child and actual outer wire are pinned. */
export function mcpBenchmarkActionAdapter(gateway:NativeBenchmarkGateway,authority:ActionAuthority):TypedActionAdapter{
 const validateBindingIn=(tx:Tx,definition:ActionBindingDefinition)=>{
  const b=structuredClone(definition),route=b.nativeRoute,cid=b.connectionId,revision=b.connectionRevision
  if(!route||!cid||!Number.isSafeInteger(revision)||b.providerId!=='mcp:'+cid||b.providerRevision!==String(revision)||b.toolName!=='bench_run'||
   b.effect!=='device_write'||b.risk!=='destructive'||!['manual','unavailable'].includes(b.verification)||b.idempotency!=='original_key'||
   !equal(b.argsTemplate,{kind:'identity'})||!equal(b.targetMapping,{kind:'cluskit2_benchmark_v1'})||!equal(b.effectMapping,{kind:'cluskit2_benchmark_v1'}))throw Error('invalid_native_mcp_action_binding')
  const credential=(b as ActionBindingDefinition&{credentialIdentity?:string}).credentialIdentity
  if(!credential||credential!==gateway.actionConnectionIdentityIn(tx,{connectionId:cid,revision:revision!}))throw Error('action_credential_identity_changed')
  const row=(name:string,pin:string)=>{
   const r=tx.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(cid,name,pin)
   if(!r)throw Error('action_binding_schema_changed')
   return r
  }
  const status=row(route.lookupToolName,route.lookupToolDigest),metadata=route.kind==='clusmcp_proxy'?row('clus_tool_schema',route.schemaToolDigest):undefined
  if(route.lookupToolName!=='task_status'||status.read_only_hint!==1||status.destructive_hint===1||(metadata&&(metadata.read_only_hint!==1||metadata.destructive_hint===1))||
   !equal(JSON.parse(String(status.input_schema_json)),route.lookupInputSchema))throw Error('action_native_lookup_unverified')
  if(route.cancelToolName){
   if(route.cancelToolName!=='task_cancel'||!route.cancelToolDigest||!object(route.cancelInputSchema))throw Error('action_native_cancel_unavailable')
   const cancel=row(route.cancelToolName,route.cancelToolDigest)
   if(cancel.destructive_hint!==1||!equal(JSON.parse(String(cancel.input_schema_json)),route.cancelInputSchema))throw Error('action_native_cancel_changed')
   compileMcpSchema(route.cancelInputSchema)
  }
  if(route.evidenceToolName){
   if(route.evidenceToolName!=='task_stream'||!route.evidenceToolDigest||!object(route.evidenceInputSchema))throw Error('action_native_evidence_unavailable')
   const evidence=row(route.evidenceToolName,route.evidenceToolDigest)
   if(evidence.read_only_hint!==1||evidence.destructive_hint===1||!equal(JSON.parse(String(evidence.input_schema_json)),route.evidenceInputSchema))throw Error('action_native_evidence_changed')
   compileMcpSchema(route.evidenceInputSchema)
  }
  if(route.originalToolDigest!==undefined||route.originalInputSchema!==undefined){
   if(!route.originalToolDigest||!object(route.originalInputSchema))throw Error('action_native_evidence_unavailable')
   const original=row('task_artifacts',route.originalToolDigest)
   if(original.read_only_hint!==1||original.destructive_hint===1||!equal(JSON.parse(String(original.input_schema_json)),route.originalInputSchema))throw Error('action_native_evidence_changed')
   compileMcpSchema(route.originalInputSchema)
  }
  if(route.kind==='clusmcp_proxy'){
   const wrapper=row(route.wrapperToolName,route.wrapperDigest)
   if(route.wrapperToolName!=='clus_call_action'||route.childToolName!=='bench_run'||route.childSchemaDigest!==b.toolDigest||
    !equal(route.childInputSchema,b.inputSchema)||!equal(JSON.parse(String(wrapper.input_schema_json)),route.wrapperInputSchema)||wrapper.destructive_hint!==1)throw Error('action_native_wrapper_changed')
  }else{
   const direct=row(b.toolName,b.toolDigest)
   if(direct.destructive_hint!==1||direct.read_only_hint===1||!equal(JSON.parse(String(direct.input_schema_json)),b.inputSchema))throw Error('action_native_child_changed')
  }
  if(!object(b.inputSchema)||b.inputSchema.type!=='object'||b.inputSchema.additionalProperties!==false||!object(b.inputSchema.properties)||
   !object(b.inputSchema.properties.idempotency_key)||b.inputSchema.properties.idempotency_key.type!=='string'||
   !object(b.inputSchema.properties.sync)||b.inputSchema.properties.sync.type!=='boolean')throw Error('action_native_key_contract_required')
  for(const name of ['start','lookup','status','evidence','cancel','verify','compensate'] as const){
   const expected=['start','lookup','status'].includes(name)||name==='cancel'&&route.cancelToolName==='task_cancel',cap=b.capabilities[name]
   if(cap.supported!==expected||cap.verified)throw Error('action_native_capability_not_verified')
  }
  compileMcpSchema(b.inputSchema)
  return b
 }
 const validateArgumentsIn=(tx:Tx,b:ActionBindingDefinition,args:ActionJson,targets:ActionTargetSnapshot)=>{
  validateBindingIn(tx,b)
  if(!object(args)||Object.keys(args).some(key=>!safeArgs.has(key))||typeof args.idempotency_key!=='string'||!args.idempotency_key||args.sync!==false||
   typeof args.nodes!=='string'||typeof args.benchmark!=='string'||!/^[A-Za-z0-9][\w:-]{0,95}$/u.test(args.benchmark))throw Error('invalid_benchmark_action_arguments')
  const addresses=targets.targets.map(target=>{
   if(!object(target.snapshot)||target.snapshot.kind!=='node'||!['debugging','pending_delivery'].includes(String(target.snapshot.lifecycleState))||typeof target.snapshot.address!=='string'||target.snapshot.sourceObjectRef!==target.objectRef)throw Error('benchmark_action_scope_unavailable')
   return target.snapshot.address
  })
  if(!addresses.length||new Set(addresses).size!==addresses.length||args.nodes!==addresses.join(','))throw Error('benchmark_action_target_mismatch')
  if(args.protocol!==undefined&&!['ssh','tree'].includes(String(args.protocol))||args.mode!==undefined&&!['single','mp','separate','osu'].includes(String(args.mode)))throw Error('invalid_benchmark_action_arguments')
  if(!object(b.inputSchema)||!compileMcpSchema(b.inputSchema)(args))throw Error('invalid_benchmark_action_arguments')
 }
 const observation=(f:FrozenAction,data:Record<string,unknown>,looking:boolean,known?:string):ActionObservation=>{
  try{return nativeBenchmarkObservation(f,data,looking,known)}catch(error){
   if(looking)throw error // Equivocation cannot be converted into a valid result.
   // A new outer wrapper may return an unfamiliar ACK. Keep its original and
   // reconcile by the pinned resident key rather than inventing a job anchor.
   return {eventId:randomUUID(),operationId:f.operationId,providerId:f.providerId,providerRevision:f.providerRevision,
    requestKey:f.requestKey,remoteJobId:null,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,
    raw:JSON.parse(canonicalMcpJson(data)),observedAt:Date.now()}
  }
 }
 return {kind:'cluskit2_benchmark',validateBindingIn,validateArgumentsIn,validateVerificationIn:verifyNativeExecution,
  async prepare(frozen,signal){
   if(!frozen.wireArgs||frozen.businessArgsHash!==digest(frozen.args)||frozen.wireArgsHash!==digest(frozen.wireArgs)||!equal(frozen.route,frozen.binding.nativeRoute))throw Error('action_wire_arguments_changed')
   const expected=frozen.route?.kind==='clusmcp_proxy'?{tool:'bench_run',arguments:frozen.args}:frozen.args
   if(!equal(expected,frozen.wireArgs))throw Error('action_wire_route_changed')
   const ready=await gateway.prepareBenchmarkAction(frozen,authority,signal)
   return {frozen,validateIn:ready.validateIn,start:permit=>ready.start(permit).then(result=>{
    if(result.isError)throw Error('benchmark_outcome_uncertain')
    return observation(frozen,result.data,false)
   })}
  },
  async lookup(original,signal){
   const result=await gateway.lookupBenchmarkAction(original,signal)
   if(result.isError)throw Error('benchmark_outcome_uncertain')
   return observation(original.frozen,result.data,true,original.remoteJobId??undefined)
  },...gateway.prepareCancelAction?{async prepareCancel(original:ActionOriginalKey,signal?:AbortSignal){
   const ready=await gateway.prepareCancelAction!(original,authority,signal)
   return {original:ready.original,validateIn:ready.validateIn,...ready.close?{close:ready.close}:{},start:(permit:ActionCancelPermit)=>ready.start(permit).then(result=>{
    if(result.isError)throw Error('action_cancel_unconfirmed')
    return {eventId:randomUUID(),operationId:original.operationId,providerId:original.providerId,providerRevision:original.providerRevision,
     requestKey:original.requestKey,remoteJobId:original.remoteJobId,state:'unknown' as const,remoteExitVerified:false,remoteExitGeneration:null,
     raw:{kind:'cancel_ack',data:JSON.parse(canonicalMcpJson(result.data))},observedAt:Date.now()}
   })}
  }}:{}}
}
