import {createHash,randomUUID} from 'node:crypto'
import type {ActionAuthority,ActionBindingDefinition,ActionJson,ActionObservation,ActionOriginalKey,ActionPreparedValidator,ActionStartPermit,ActionTargetSnapshot,FrozenAction} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson,compileMcpSchema} from '@cluskit/plugin-ops-mcp'

import type {TypedActionAdapter} from './action-adapter.ts'
import {verifyNativeExecution} from './action-verification.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
export interface NativeServingGateway {
 previewServingAction?(q:{connectionId:string;revision:number;action:string;toolName:'clusops_online'|'clusops_offline'},signal?:AbortSignal):Promise<{definition:ActionBindingDefinition;previewDigest:string}>
 prepareServingAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal):Promise<{validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>}>
 lookupServingAction(original:ActionOriginalKey,signal?:AbortSignal):Promise<{data:Record<string,unknown>;isError?:boolean}>
 actionConnectionIdentityIn(tx:Tx,ref:{connectionId:string;revision:number}):string
}
const object=(v:unknown):v is Record<string,ActionJson>=>!!v&&typeof v==='object'&&!Array.isArray(v)
const equal=(a:unknown,b:unknown)=>canonicalMcpJson(a)===canonicalMcpJson(b)
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const safeArgs=new Set(['idempotency_key','sync','nodes','bypart','force','override'])
/** Pinned single-member serving admission/drain route. The child and actual outer wire are pinned. */
export function mcpServingActionAdapter(gateway:NativeServingGateway,authority:ActionAuthority):TypedActionAdapter{
 const validateBindingIn=(tx:Tx,definition:ActionBindingDefinition)=>{
  const b=structuredClone(definition),route=b.nativeRoute,cid=b.connectionId,revision=b.connectionRevision
  if(!route||!cid||!Number.isSafeInteger(revision)||b.providerId!=='mcp:'+cid||b.providerRevision!==String(revision)||!['clusops_online','clusops_offline'].includes(b.toolName)||
   b.effect!=='device_write'||b.risk!=='destructive'||!['manual','unavailable'].includes(b.verification)||b.idempotency!=='original_key'||
   !equal(b.argsTemplate,{kind:'identity'})||!equal(b.targetMapping,{kind:'cluskit2_serving_v1'})||!equal(b.effectMapping,{kind:'cluskit2_serving_v1'}))throw Error('invalid_native_mcp_action_binding')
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
  if(route.kind==='clusmcp_proxy'){
   const wrapper=row(route.wrapperToolName,route.wrapperDigest)
   if(route.wrapperToolName!=='clus_call_action'||route.childToolName!==b.toolName||route.childSchemaDigest!==b.toolDigest||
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
   typeof args.nodes!=='string'||args.bypart!==false||args.force!==false||args.override!==false)throw Error('invalid_serving_action_arguments')
  const addresses=targets.targets.map(target=>{
   if(!object(target.snapshot)||target.snapshot.kind!=='node'||!['debugging','pending_delivery','maintenance','in_service'].includes(String(target.snapshot.lifecycleState))||typeof target.snapshot.address!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/u.test(target.snapshot.address)||target.snapshot.sourceObjectRef!==target.objectRef)throw Error('serving_action_scope_unavailable')
   return target.snapshot.address
  })
  if(addresses.length!==1||new Set(addresses).size!==addresses.length||args.nodes!==addresses.join(','))throw Error('serving_action_target_mismatch')
  if(!object(b.inputSchema)||!compileMcpSchema(b.inputSchema)(args))throw Error('invalid_serving_action_arguments')
 }
 const observation=(f:FrozenAction,data:Record<string,unknown>,looking:boolean,known?:string):ActionObservation=>{
  try{return nativeServingObservation(f,data,looking,known)}catch(error){
   if(looking)throw error // Equivocation cannot be converted into a valid result.
   // A new outer wrapper may return an unfamiliar ACK. Keep its original and
   // reconcile by the pinned resident key rather than inventing a job anchor.
   return {eventId:randomUUID(),operationId:f.operationId,providerId:f.providerId,providerRevision:f.providerRevision,
    requestKey:f.requestKey,remoteJobId:null,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,
    raw:JSON.parse(canonicalMcpJson(data)),observedAt:Date.now()}
  }
 }
 return {kind:'cluskit2_serving',validateBindingIn,validateArgumentsIn,validateVerificationIn:verifyNativeExecution,
  async prepare(frozen,signal){
   if(!frozen.wireArgs||frozen.businessArgsHash!==digest(frozen.args)||frozen.wireArgsHash!==digest(frozen.wireArgs)||!equal(frozen.route,frozen.binding.nativeRoute))throw Error('action_wire_arguments_changed')
   const expected=frozen.route?.kind==='clusmcp_proxy'?{tool:frozen.binding.toolName,arguments:frozen.args}:frozen.args
   if(!equal(expected,frozen.wireArgs))throw Error('action_wire_route_changed')
   const ready=await gateway.prepareServingAction(frozen,authority,signal)
   return {frozen,validateIn:ready.validateIn,start:permit=>ready.start(permit).then(result=>{
    if(result.isError)throw Error('serving_outcome_uncertain')
    return observation(frozen,result.data,false)
   })}
  },
  async lookup(original,signal){
   const result=await gateway.lookupServingAction(original,signal)
   if(result.isError)throw Error('serving_outcome_uncertain')
   return observation(original.frozen,result.data,true,original.remoteJobId??undefined)
  }}
}

/** Native task protocol: completion attests execution only, never scheduler/probe success. */
export function nativeServingObservation(f:FrozenAction,raw:Record<string,unknown>,lookup:boolean,known?:string):ActionObservation{
 const base={eventId:randomUUID(),operationId:f.operationId,providerId:f.providerId,providerRevision:f.providerRevision,requestKey:f.requestKey,remoteExitVerified:false,remoteExitGeneration:null,raw:JSON.parse(canonicalMcpJson(raw)),observedAt:Date.now()}
 if(raw.idempotency_key!==f.requestKey||raw.tool!==f.binding.toolName)throw Error('serving_correlation_mismatch')
 if(lookup&&raw.found===false&&raw.state==='NOT_FOUND'&&raw.task_id===undefined)return {...base,state:'not_found',remoteJobId:null}
 if(typeof raw.task_id!=='string'||!raw.task_id.trim()||known!==undefined&&raw.task_id!==known||lookup&&raw.found!==true||!lookup&&raw.mode!=='async')throw Error('serving_receipt_unavailable')
 const states:Record<string,ActionObservation['state']>={ACTIVE:'accepted',QUEUED:'accepted',RUNNING:'running',RRUNNING:'running',COMPLETE:'completed',FAILED:'failed',CANCELED:'cancelled',CANCELLED:'cancelled'},state=states[String(raw.state)]??'unknown'
 const exit=lookup&&['completed','failed','cancelled'].includes(state)&&raw.remote_execution_state==='EXITED'&&raw.remote_exit_verified===true&&typeof raw.remote_exit_generation==='string'&&/^[a-f0-9]{32}$/u.test(raw.remote_exit_generation)
 return {...base,state,remoteJobId:raw.task_id,...exit?{remoteExitVerified:true,remoteExitGeneration:raw.remote_exit_generation as string}:{}}
}
