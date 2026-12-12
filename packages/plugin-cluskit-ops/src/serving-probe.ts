import {createHash} from 'node:crypto'
import type {ActionPreparedValidator,OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson,mcpPlan,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
type Tx=Parameters<ActionPreparedValidator>[0]
export type ServingReadGateway=Pick<Gateway,'servingReadCatalogIn'|'readServingTool'>
export type ServingReadParser='cluskit_serving_probe_v1'|'cluskit_serving_scheduler_v1'
export interface ServingReadPin {selection:McpPlan;revision:number;parser:ServingReadParser;catalogDigest:string;credentialIdentity:string}
export interface ServingReadScope {objectRef:string;physicalKey:string;address:string;requestKey:string;notBefore:number;maxAgeMs:number}
export interface ServingProbeResult {objectRef:string;physicalKey:string;observedAt:number;healthy:boolean;sourceDigest:string;source:ServingReadPin;raw:Record<string,unknown>}
export interface ServingSchedulerResult {objectRef:string;physicalKey:string;observedAt:number;serving:boolean;drained:boolean;state:string;sourceDigest:string;source:ServingReadPin;raw:Record<string,unknown>}
const hash=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const object=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
/** The wire error belongs to the fenced request, not to any observation
 * carried inside its payload. Only inspect identity to reject a reply that
 * explicitly refers to another contract or physical target. */
export function scopedReadError(result:{isError?:boolean;data?:unknown},contract:string,target:{objectRef:string;physicalKey:string}){
 if(result.isError!==true)return false
 const data=result.data
 return !object(data)||(
  (!Object.hasOwn(data,'contract')||data.contract===contract)&&
  (!Object.hasOwn(data,'objectRef')||data.objectRef===target.objectRef)&&
  (!Object.hasOwn(data,'physicalKey')||data.physicalKey===target.physicalKey))
}
/** Only an explicitly reviewed read tool with this exact typed output qualifies.
 * The formal 205 clusops_state output has not declared this contract. */
export class ServingReadSources {
 constructor(readonly store:Pick<OpsStore,'readTx'>,readonly gateway:ServingReadGateway,readonly now:()=>number=Date.now){}
 preview(q:{selection:McpPlan;revision:number;parser:ServingReadParser}):ServingReadPin{
  return this.store.readTx(tx=>this.previewIn(tx,q))
 }
 previewIn(tx:Tx,q:{selection:McpPlan;revision:number;parser:ServingReadParser}):ServingReadPin{
  const pin={selection:mcpPlan(q.selection),revision:q.revision,parser:q.parser}
  const catalog=this.gateway.servingReadCatalogIn(tx,pin.selection,pin.revision)
  this.schema(pin.parser,catalog.outputSchema)
  if(pin.selection.statusTool||Object.keys(pin.selection.argsTemplate).some(k=>!['nodes','sync','idempotency_key'].includes(k))||pin.selection.argsTemplate.idempotency_key!==undefined&&canonicalMcpJson(pin.selection.argsTemplate.idempotency_key)!==canonicalMcpJson({$cluskit:'requestKey'})||canonicalMcpJson(pin.selection.argsTemplate.nodes)!==canonicalMcpJson({$cluskit:'targetsCsv'})||pin.selection.argsTemplate.sync!==true)throw Error('serving_probe_scope_unavailable')
  return {...pin,catalogDigest:hash(catalog),credentialIdentity:catalog.credentialIdentity}
 }
 private schema(parser:ServingReadParser,schema:unknown){
  if(!['cluskit_serving_probe_v1','cluskit_serving_scheduler_v1'].includes(parser)||!object(schema)||schema.type!=='object'||schema.additionalProperties!==false||!object(schema.properties)||!Array.isArray(schema.required))throw Error('serving_probe_unavailable')
  const fields={contract:'string',objectRef:'string',physicalKey:'string',observedAt:'integer',...parser==='cluskit_serving_probe_v1'?{healthy:'boolean'}:{serving:'boolean',drained:'boolean',state:'string'}}
  if(schema.properties.contract?.const!==parser||Object.entries(fields).some(([k,type])=>schema.properties[k]?.type!==type||!schema.required.includes(k)))throw Error('serving_probe_unavailable')
 }
 assertIn(tx:Tx,pin:ServingReadPin){
  const catalog=this.gateway.servingReadCatalogIn(tx,pin.selection,pin.revision)
  this.schema(pin.parser,catalog.outputSchema)
  if(hash(catalog)!==pin.catalogDigest||catalog.credentialIdentity!==pin.credentialIdentity)throw Error('serving_probe_binding_changed')
 }
 async read(pin:ServingReadPin,scope:ServingReadScope,fence:()=>void,signal?:AbortSignal,onUnavailable?:()=>void):Promise<ServingProbeResult|ServingSchedulerResult>{
  if(!Number.isSafeInteger(scope.notBefore)||scope.notBefore<1||typeof scope.requestKey!=='string'||!scope.requestKey||scope.requestKey.length>250||!scope.address||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/u.test(scope.address)||!scope.objectRef||!scope.physicalKey||!Number.isSafeInteger(scope.maxAgeMs)||scope.maxAgeMs<1||scope.maxAgeMs>300000)throw Error('serving_probe_scope_unavailable')
  const check=()=>{this.store.readTx(tx=>this.assertIn(tx,pin));fence()}
  check()
  let result
  try{result=await this.gateway.readServingTool(pin.selection,pin.revision,{targets:[scope.address],targetsCsv:scope.address,requestKey:scope.requestKey},check,signal)}
  catch(e){
   // A lost reply is not a failed probe. Only report the uncertainty if
   // the caller still owns this exact reviewed read.
   if(onUnavailable){signal?.throwIfAborted();check();onUnavailable()}
   throw e
  }
  check()
  if(onUnavailable&&scopedReadError(result,pin.parser,scope))onUnavailable()
  const data:Record<string,any>|null=object(result.data as unknown)?result.data as Record<string,any>:null,now=this.now()
  if(result.isError||!object(data)||data.contract!==pin.parser||data.objectRef!==scope.objectRef||data.physicalKey!==scope.physicalKey||!Number.isSafeInteger(data.observedAt)||data.observedAt<scope.notBefore||data.observedAt>now||now-data.observedAt>scope.maxAgeMs)throw Error('serving_probe_result_unavailable')
  const base={objectRef:scope.objectRef,physicalKey:scope.physicalKey,observedAt:data.observedAt,sourceDigest:hash(data),source:structuredClone(pin),raw:data}
  if(pin.parser==='cluskit_serving_probe_v1'){if(typeof data.healthy!=='boolean')throw Error('serving_probe_result_unavailable');return {...base,healthy:data.healthy}}
  if(typeof data.serving!=='boolean'||typeof data.drained!=='boolean'||typeof data.state!=='string'||!data.state.trim())throw Error('serving_probe_result_unavailable')
  // Reviewed booleans carry the contract; the raw state never proves readiness.
  // Reject known Slurm contradictions rather than releasing a physical hold or
  // starting a stability window from an internally inconsistent receipt.
  const state=data.state.trim().toUpperCase()
  const flags=new Set(state.split(/[+|,\s]+/u))
  if(data.serving&&data.drained||
    data.drained&&(flags.has('DRAIN')||flags.has('DRAINING'))||
    data.serving&&(state.includes('*')||flags.has('NO_RESPOND')||flags.has('NOT_RESPONDING')||flags.has('NOT_REGISTERED')||flags.has('DRAIN')||flags.has('DRAINING')||flags.has('DRAINED')))throw Error('serving_probe_result_unavailable')
  return {...base,serving:data.serving,drained:data.drained,state:data.state}
 }
}
export async function readServingProbe(sources:ServingReadSources,pin:ServingReadPin,scope:ServingReadScope,fence:()=>void,signal?:AbortSignal,onUnavailable?:()=>void){
 if(pin.parser!=='cluskit_serving_probe_v1')throw Error('serving_probe_unavailable')
 return sources.read(pin,scope,fence,signal,onUnavailable) as Promise<ServingProbeResult>
}
