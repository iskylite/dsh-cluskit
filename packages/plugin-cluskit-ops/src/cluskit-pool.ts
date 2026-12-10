import {createHash} from 'node:crypto'
import {basename,dirname,isAbsolute,join,normalize} from 'node:path'
import {homedir} from 'node:os'
import {InstallationPin} from './pool-installation.ts'
import {nativeOriginals,type OriginalSelector} from './coverage-originals.ts'
import {openClient,previewConfig,canonicalMcpJson,compileMcpSchema,mcpPlan,renderPlanArgs,type McpPlan,type PlanArgs,type Gateway,type ConnectionConfig} from '@cluskit/plugin-ops-mcp'

const paths=['CLUS_ROOT','CLUS_TASK_DIR','CLUSKIT_LOG_DIR','CLUS_CONFIG_FILE'] as const
export type BenchProviderConfig =
 | {type:'stdio';command:string;env:Record<typeof paths[number],string>}
 | {type:'http';url:string;bearerEnv?:string}
 | {type:'directory';selection:McpPlan;revision:number}

type DirectoryGateway=Pick<Gateway,'planCatalog'|'callPlannedBenchmark'|'list'>
type DirectoryPin={selection:McpPlan;revision:number}
const placeholder=(value:unknown,key:string)=>plain(value)&&Object.keys(value).length===1&&value.$cluskit===key
function directoryPin(selection:McpPlan,revision:number):DirectoryPin{
 const plan=mcpPlan(selection)
 if(!Number.isSafeInteger(revision)||revision<1||!plan.statusTool||plan.statusTool.toolName===plan.toolName)
  return fail('benchmark_status_binding_required')
 const a=Object.values(plan.argsTemplate),b=Object.values(plan.statusTool.argsTemplate)
 if(!a.some(v=>placeholder(v,'requestKey'))||!b.some(v=>placeholder(v,'requestKey'))||
    !a.some(v=>['targetsCsv','targets','benchmarkArgs'].some(k=>placeholder(v,k)))||b.some(v=>placeholder(v,'jobId')))
  return fail('benchmark_original_key_binding_required')
 if(plan.resultMapping==='cluskit2'&&(plan.toolName!=='bench_run'||plan.statusTool.toolName!=='task_status'))
  return fail('benchmark_native_contract_unavailable')
 return {selection:plan,revision}
}
export function plannedBenchmarkProviderId(selection:McpPlan,revision:number){
 const pin=directoryPin(selection,revision)
 return (pin.selection.resultMapping==='model'?'mcp-model-benchmark:':'mcp-benchmark:')+hash(pin)
}
export interface BenchReceipt {
 providerId:string;requestKey:string;jobId:string|null;catalogDigest:string
 state:'accepted'|'running'|'completed'|'failed'|'cancelled'|'unknown'|'not_found'
 exitProven:boolean;remoteExitGeneration?:string
}
type Client=Awaited<ReturnType<typeof openClient>>
type ToolName='bench_run'|'task_status'|'task_stream'
type Tool={name:string;inputSchema:Record<string,unknown>;outputSchema?:Record<string,unknown>|undefined;annotations?:Record<string,unknown>|undefined}
type Catalog={digest:string;tools:Map<string,Tool>}
const fail=(s:string):never=>{throw Error(s)}
const plain=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&[null,Object.prototype].includes(Object.getPrototypeOf(x))
const hash=(x:unknown)=>createHash('sha256').update(canonicalMcpJson(x)).digest('hex')
const opaque=(x:unknown):x is string=>typeof x==='string'&&x.trim()===x&&!!x&&Buffer.byteLength(x)<=256&&!/[\x00-\x1f\x7f]/u.test(x)
const job=(x:unknown):x is string=>opaque(x)&&Buffer.byteLength(x)<=128&&!/[+.:/\\\s]/u.test(x)
const has=(x:Record<string,unknown>,ks:readonly string[])=>Object.keys(x).every(k=>ks.includes(k))
function fixedPath(v:unknown):v is string{return opaque(v)&&isAbsolute(v)&&normalize(v)===v&&v!=='/'}
function config(raw:Exclude<BenchProviderConfig,{type:'directory'}>):{transport:ConnectionConfig;values:Record<string,string>} {
 if(!plain(raw))return fail('invalid_benchmark_provider')
 if(raw.type==='stdio'){
  if(!has(raw,['type','command','env'])||!plain(raw.env)||!has(raw.env,paths)||!paths.every(k=>fixedPath(raw.env[k]))||
   !fixedPath(raw.command)||basename(raw.command)!=='clusbench'||raw.command!==join(raw.env.CLUS_ROOT,'bin','clusbench'))return fail('invalid_fixed_benchmark_environment')
  const values={...raw.env,PATH:dirname(raw.command)+':/usr/bin:/bin:/usr/sbin:/sbin',HOME:homedir(),CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING:'yes'}
  return {transport:previewConfig({transport:'stdio',command:raw.command,args:['mcp'],env:Object.keys(values)}).config,values}
 }
 if(raw.type!=='http'||!has(raw,['type','url','bearerEnv']))return fail('invalid_benchmark_provider')
 const bearer=raw.bearerEnv
 if(bearer!==undefined&&(!opaque(bearer)||!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(bearer)))return fail('invalid_benchmark_credentials')
 const transport=previewConfig({transport:'streamable_http',url:raw.url,...(bearer?{bearerRef:'env:'+bearer}:{})}).config
 const token=bearer?process.env[bearer]:undefined
 if(bearer&&(!token||/[\s\x00-\x1f\x7f]/u.test(token)))return fail('benchmark_credentials_unavailable')
 return {transport,values:bearer?{[bearer]:token!}:{}}
}
function requiredProps(t:Tool|undefined,checks:Record<string,string>){
 if(!t||!plain(t.inputSchema.properties))return false
 const props=t.inputSchema.properties
 return Object.entries(checks).every(([k,type])=>plain(props[k])&&props[k].type===type)
}
function usable(t:Tool|undefined,type:ToolName){
 if(!t)return false
 if(type==='task_stream')return t.annotations?.readOnlyHint===true&&t.annotations.destructiveHint!==true&&requiredProps(t,{task_id:'string',from_seq:'integer',limit:'integer',wait_ms:'integer',event_filter:'string'})
 return type==='bench_run'?requiredProps(t,{idempotency_key:'string',sync:'boolean',nodes:'string',benchmark:'string'}):
  t.annotations?.readOnlyHint===true&&t.annotations.destructiveHint!==true&&requiredProps(t,{idempotency_key:'string',tool:'string',include_results:'boolean'})
}
function bounded<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 signal.throwIfAborted()
 return new Promise<T>((yes,no)=>{
  const stop=()=>no(Error('benchmark_provider_timeout'))
  signal.addEventListener('abort',stop,{once:true})
  promise.then(yes,no).finally(()=>signal.removeEventListener('abort',stop))
 })
}
function receipt(providerId:string,requestKey:string,catalogDigest:string,raw:Record<string,unknown>,looking:boolean,known?:string):BenchReceipt{
 const base={providerId,requestKey,catalogDigest,exitProven:false}
 if(raw.idempotency_key!==undefined&&raw.idempotency_key!==requestKey||raw.tool!==undefined&&raw.tool!=='bench_run')return fail('provider_correlation_mismatch')
 if(looking&&raw.found===false&&raw.state==='NOT_FOUND'&&raw.idempotency_key===requestKey&&raw.task_id===undefined)return {...base,state:'not_found',jobId:null}
 if(looking&&raw.found!==true||!job(raw.task_id)||known!==undefined&&raw.task_id!==known||
    raw.task_type!==undefined&&raw.task_type!=='BASE_BENCH'||!looking&&raw.mode!=='async')return fail('invalid_benchmark_receipt')
 const states:Record<string,BenchReceipt['state']>={ACTIVE:'accepted',QUEUED:'accepted',RUNNING:'running',RRUNNING:'running',COMPLETE:'completed',FAILED:'failed',CANCELED:'cancelled',CANCELLED:'cancelled'}
 const state=typeof raw.state==='string'&&Object.hasOwn(states,raw.state)?states[raw.state]!:'unknown'
 const proven=looking&&['completed','failed','cancelled'].includes(state)&&raw.remote_execution_state==='EXITED'&&raw.remote_exit_verified===true&&typeof raw.remote_exit_generation==='string'&&/^[0-9a-f]{32}$/u.test(raw.remote_exit_generation)
 return {...base,state,jobId:raw.task_id,...(proven?{exitProven:true,remoteExitGeneration:raw.remote_exit_generation as string}:{})}
}

function externalExitSchema(schema:Record<string,unknown>|undefined){
 if(!plain(schema?.properties))return false
 const props=schema.properties
 if(!Object.entries({requestKey:'string',jobId:'string',state:'string',executionState:'string',exitVerified:'boolean',exitGeneration:'string'})
  .every(([key,type])=>plain(props[key])&&props[key].type===type))return false
 return Array.isArray(schema.required)&&['requestKey','state'].every(key=>(schema.required as unknown[]).includes(key))
}

/** The model only projects human-reviewable data. This original-key typed
 * receipt comes directly from the explicitly configured provider; model content
 * does not enter Operation/Wait or provide an exit attestation. */
function directoryReceipt(providerId:string,requestKey:string,catalogDigest:string,raw:Record<string,unknown>,known:string|undefined,looking:boolean):BenchReceipt{
 const base={providerId,requestKey,catalogDigest,exitProven:false}
 if(raw.requestKey!==requestKey||known!==undefined&&raw.jobId!==known)return fail('provider_correlation_mismatch')
 if(looking&&raw.state==='not_found'&&raw.jobId===undefined)return {...base,state:'not_found',jobId:null}
 if(!job(raw.jobId))return fail('invalid_benchmark_receipt')
 const normalized=raw.state
 const state=normalized==='accepted'||normalized==='running'||normalized==='completed'||normalized==='failed'||normalized==='cancelled'?normalized:'unknown'
 const terminal=state==='completed'||state==='cancelled'||state==='failed'
 const exitProven=looking&&terminal&&raw.executionState==='EXITED'&&raw.exitVerified===true&&
  typeof raw.exitGeneration==='string'&&/^[0-9a-f]{32}$/u.test(raw.exitGeneration)
 return {...base,state,jobId:raw.jobId,...exitProven?{exitProven:true,remoteExitGeneration:raw.exitGeneration as string}:{}}
}

/** One owner-configured provider connection for the host lifetime. Never registered as chat tools.
 * Original-key lookup always uses the native task_status argument form: including task_id would bypass its key check.
 */
export class CluskitPool {
 readonly providerId:string
 #transport:ConnectionConfig|null=null;#values:Record<string,string>={};#pin:string|null=null;#opening:Promise<Client>|null=null
 #directory:DirectoryPin|null=null;#gateway:DirectoryGateway|null=null;#streamDigest:string|undefined
 #lifetime=new AbortController();#epoch=0
 #installation=new InstallationPin();#installationPin:string|null=null
 get catalogDigest(){return this.#pin}
 constructor(source:BenchProviderConfig,gateway?:DirectoryGateway){
  if(source.type==='directory'){
   const pin=directoryPin(source.selection,source.revision)
   if(!gateway)throw Error('benchmark_directory_unavailable')
   this.#directory=pin;this.#gateway=gateway
   this.providerId=plannedBenchmarkProviderId(pin.selection,pin.revision)
   return
  }
  const {transport,values}=config(source);this.#transport=transport;this.#values=values
  // Changing endpoint, paths or configured credential identity must not route old operation keys to another provider.
  this.providerId='clusbench:'+hash({transport,binding:hash(values)})
 }
 async #checkInstallation(){
  if(this.#transport?.transport!=='stdio')return null
  const pin=await this.#installation.check(this.#transport.command,this.#values)
  if(this.#installationPin!==null&&pin!==this.#installationPin)throw Error('benchmark_installation_changed')
  this.#installationPin=pin;return pin
 }
 async #client(){
  await this.#checkInstallation()
  this.#lifetime.signal.throwIfAborted()
  if(!this.#opening){
   const signal=AbortSignal.any([this.#lifetime.signal,AbortSignal.timeout(12_000)])
   if(!this.#transport)throw Error('benchmark_directory_unavailable')
   const pending=openClient(this.#transport,this.#values,signal,()=>{this.#epoch++}).then(client=>{
    client.onclose=()=>{if(this.#opening===pending){this.#opening=null;this.#epoch++}}
    return client
   })
   this.#opening=pending;void pending.catch(()=>{if(this.#opening===pending)this.#opening=null})
  }
  return this.#opening
 }
 async #catalog(client:Client,signal:AbortSignal):Promise<Catalog>{
  const tools=new Map<string,Tool>(),seen=new Set<string>();let cursor:string|undefined
  do{
   const p=await bounded(client.request({method:'tools/list',params:cursor?{cursor}:{}},{signal,timeout:12_000}),signal)
   for(const t of p.tools){
    if(!t.name||tools.has(t.name)||tools.size>=4096||t.name.length>128)return fail('invalid_benchmark_catalog')
    tools.set(t.name,t)
   }
   cursor=p.nextCursor;if(cursor!==undefined){if(!cursor||seen.has(cursor)||seen.size>=256)return fail('invalid_benchmark_pagination');seen.add(cursor)}
  }while(cursor)
  const digest=hash({installation:this.#installationPin,tools:[...tools.keys()].sort().map(k=>tools.get(k)!)})
  return {digest,tools}
 }
 async start():Promise<{providerId:string;catalogDigest:string;canDispatch:boolean}>{
  if(this.#directory){
   const {selection,revision}=this.#directory,gateway=this.#gateway!
   this.#lifetime.signal.throwIfAborted()
   const checked=gateway.planCatalog(selection,'benchmark',revision)
   if(selection.resultMapping==='model'&&!externalExitSchema(checked.statusOutputSchema))return fail('benchmark_external_status_contract_required')
   const stream=selection.resultMapping==='cluskit2'?gateway.list().find(x=>x.connectionId===selection.connectionId)?.tools.find(x=>
    x.toolName==='task_stream'&&!x.schemaError&&x.readOnlyHint===true&&x.destructiveHint!==true):undefined
   const digest=hash({selection,revision,streamDigest:stream?.digest??null})
   if(this.#pin&&this.#pin!==digest)return fail('benchmark_catalog_changed')
   this.#pin=digest;this.#streamDigest=stream?.digest
   return {providerId:this.providerId,catalogDigest:digest,canDispatch:true}
  }
  const client=await this.#client(),signal=AbortSignal.any([this.#lifetime.signal,AbortSignal.timeout(12_000)]),epoch=this.#epoch
  const {digest,tools}=await this.#catalog(client,signal)
  if(epoch!==this.#epoch||this.#pin&&this.#pin!==digest)return fail('benchmark_catalog_changed')
  this.#pin=digest
  const canDispatch=usable(tools.get('bench_run'),'bench_run')&&usable(tools.get('task_status'),'task_status')
  return {providerId:this.providerId,catalogDigest:digest,canDispatch}
 }
 async #wire(providerId:string,requestKey:string,expected:string,name:ToolName,args:Record<string,unknown>,known?:string,beforeSend?:()=>void,callerSignal?:AbortSignal){
  if(providerId!==this.providerId||!opaque(requestKey)||known!==undefined&&!job(known)||!this.#pin||expected!==this.#pin)return fail('benchmark_binding_mismatch')
  const signal=AbortSignal.any([this.#lifetime.signal,AbortSignal.timeout(12_000),...callerSignal?[callerSignal]:[]])
  if(this.#directory){
   const {selection,revision}=this.#directory,mode=name==='bench_run'?'run':name==='task_status'?'status':'stream'
   if(mode==='run'&&!beforeSend)return fail('benchmark_pre_send_fence')
   if(mode==='stream'&&!this.#streamDigest)return fail('benchmark_native_contract_unavailable')
   const {data,isError}=await this.#gateway!.callPlannedBenchmark(selection,revision,args as PlanArgs,beforeSend??(()=>{}),mode,signal,this.#streamDigest)
   if(isError||!plain(data))return fail('benchmark_outcome_uncertain')
   return {digest:expected,raw:data as Record<string,unknown>}
  }
  const client=await bounded(this.#client(),signal),epoch=this.#epoch
  const {digest,tools}=await this.#catalog(client,signal)
  if(epoch!==this.#epoch||expected!==digest)return fail('benchmark_catalog_changed')
  const t=tools.get(name)
  if(!t||!usable(t,name)||!usable(tools.get('task_status'),'task_status'))return fail('benchmark_native_contract_unavailable')
  if(!compileMcpSchema(t.inputSchema)(args))return fail('invalid_benchmark_arguments')
  const validate=t.outputSchema?compileMcpSchema(t.outputSchema):null
  await this.#checkInstallation();if(epoch!==this.#epoch)return fail('benchmark_catalog_changed')
  signal.throwIfAborted();beforeSend?.()
  const r=await bounded(client.request({method:'tools/call',params:{name,arguments:args}},{timeout:12_000,signal}),signal)
  if(epoch!==this.#epoch||r.isError===true||!plain(r.structuredContent)||validate&&!validate(r.structuredContent))return fail('benchmark_outcome_uncertain')
  return {digest,raw:r.structuredContent}
 }
 async dispatch(providerId:string,key:string,args:Record<string,unknown>,expectedDigest:string,beforeSend?:()=>void){
  if(!plain(args)||['idempotency_key','task_id','sync','help_args','prepare_only','hostfile','bench_configs','suite','template','exclude'].some(k=>Object.hasOwn(args,k)))return Promise.reject(Error('untrusted_benchmark_control'))
  const native={...structuredClone(args),idempotency_key:key,sync:false}
  const selected=this.#directory?.selection
  let params:Record<string,unknown>=native
  if(selected){
   const targets=typeof args.nodes==='string'?args.nodes.split(','):undefined
   const mapped=renderPlanArgs(selected.argsTemplate,{requestKey:key,targetsCsv:typeof args.nodes==='string'?args.nodes:undefined,
    targets,benchmarkArgs:args as PlanArgs})
   if(selected.resultMapping==='cluskit2'){
    // The native adapter is defined by the original deterministic admission.
    // Template bindings may supply its exact request key and targets, not override accepted CLI semantics.
    if(mapped.idempotency_key!==key||mapped.nodes!==args.nodes||Object.entries(mapped).some(([k,v])=>!Object.hasOwn(native,k)||canonicalMcpJson(v)!==canonicalMcpJson(native[k as keyof typeof native])))
     return fail('benchmark_native_template_mismatch')
   }else params=mapped
  }
  const {digest,raw}=await this.#wire(providerId,key,expectedDigest,'bench_run',params,undefined,beforeSend)
  return selected?.resultMapping==='model'?directoryReceipt(providerId,key,digest,raw,undefined,false):receipt(providerId,key,digest,raw,false)
 }
 async lookup(providerId:string,key:string,known:string|undefined,expectedDigest:string){
  const native={idempotency_key:key,tool:'bench_run',include_results:true}
  const selected=this.#directory?.selection
  let params:Record<string,unknown>=native
  if(selected){
   const mapped=renderPlanArgs(selected.statusTool!.argsTemplate,{requestKey:key})
   if(selected.resultMapping==='cluskit2'){
    if(mapped.idempotency_key!==key||Object.entries(mapped).some(([k,v])=>!Object.hasOwn(native,k)||canonicalMcpJson(v)!==canonicalMcpJson(native[k as keyof typeof native])))return fail('benchmark_native_template_mismatch')
   }else params=mapped
  }
  const {digest,raw}=await this.#wire(providerId,key,expectedDigest,'task_status',params,known)
  return selected?.resultMapping==='model'?directoryReceipt(providerId,key,digest,raw,known,true):receipt(providerId,key,digest,raw,true,known)
 }
 /** Read-only chart samples use a proved original-key lookup before a bounded native cursor read. */
 async chartEvents(providerId:string,key:string,jobId:string,expectedDigest:string,fromSeq:number,signal?:AbortSignal){
  if(this.#directory?.selection.resultMapping==='model')return fail('benchmark_chart_source_unavailable')
  const {digest,raw}=await this.#wire(providerId,key,expectedDigest,'task_status',{idempotency_key:key,tool:'bench_run',include_results:false},jobId,undefined,signal)
  const status=receipt(providerId,key,digest,raw,true,jobId)
  if(status.jobId!==jobId||!['accepted','running','completed','failed','cancelled'].includes(status.state))return fail('benchmark_chart_source_unavailable')
  const {raw:p}=await this.#wire(providerId,key,expectedDigest,'task_stream',
    {task_id:jobId,from_seq:fromSeq,limit:128,wait_ms:0,event_filter:'stage_progress'},jobId,undefined,signal)
  const next=p.next_seq
  if(p.task_id!==jobId||!Array.isArray(p.events)||p.events.length>128||typeof next!=='number'||!Number.isSafeInteger(next)||
    next<fromSeq||typeof p.terminal!=='boolean')return fail('invalid_benchmark_chart_cursor')
  let prior=fromSeq-1
  for(const value of p.events){
   if(!plain(value)||typeof value.seq!=='number'||!Number.isSafeInteger(value.seq)||value.seq<=prior||value.seq>=next||
    value.task_id!==jobId||value.main_id!==jobId||value.event!=='stage_progress')return fail('invalid_benchmark_chart_event')
   prior=value.seq
  }
  return {events:p.events as unknown[],next,terminal:p.terminal}
 }
 /** Private business API, no agent/RPC accepts a remote job ID without its stored original key. */
 async evidenceEvents(providerId:string,key:string,jobId:string,expectedDigest:string){
  if(this.#directory?.selection.resultMapping==='model')return fail('benchmark_result_page_missing')
  const {digest,raw}=await this.#wire(providerId,key,expectedDigest,'task_status',{idempotency_key:key,tool:'bench_run',include_results:true},jobId)
  const status=receipt(providerId,key,digest,raw,true,jobId)
  if(status.jobId!==jobId||status.state!=='completed')return fail('benchmark_not_completed')
  if(!Array.isArray(raw.results)||raw.results.length>1000)return fail('benchmark_result_page_missing')
  const events=[...raw.results]
  let next=raw.results_next_seq??1,complete=raw.results_complete===true
  for(let page=0;!complete&&page<16;page++){
   if(typeof next!=='number'||!Number.isSafeInteger(next)||next<1)return fail('invalid_benchmark_cursor')
   const {raw:p}=await this.#wire(providerId,key,expectedDigest,'task_stream',{task_id:jobId,from_seq:next,limit:200,wait_ms:0,event_filter:'result|summary'},jobId)
   if(p.task_id!==jobId||p.state!=='COMPLETE'||!Array.isArray(p.events)||p.events.length>200||
      typeof p.next_seq!=='number'||!Number.isSafeInteger(p.next_seq)||p.next_seq<next||events.length+p.events.length>4096||
      p.next_seq===next&&(p.terminal!==true||p.events.length>0))return fail('incomplete_benchmark_stream')
   events.push(...p.events);next=p.next_seq;complete=p.terminal===true
  }
  if(!complete)return fail('incomplete_benchmark_stream')
  return events
 }
 async originalLogs(jobId:string,digest:string,selectors:readonly OriginalSelector[]){
  if(!job(jobId)||digest!==this.#pin)return fail('benchmark_binding_mismatch')
  if(this.#transport?.transport!=='stdio')return new Map<string,Buffer>()
  await this.#checkInstallation();const logs=await nativeOriginals(this.#values.CLUS_TASK_DIR!,jobId,selectors)
  await this.#checkInstallation()
  return logs
 }
 async close(){this.#lifetime.abort();const p=this.#opening;if(p){const c=await p.catch(()=>null);await c?.close()}this.#opening=null}
}
