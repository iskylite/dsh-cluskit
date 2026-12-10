import type {SQLOutputValue} from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import {BenchActions,PodRemote,IncidentRemote,registerQualificationRoutes} from './qualification-remote.ts'
import {BenchmarkRunner} from './benchmark-runner.ts'
import {BenchmarkProfiles} from './profiles.ts'
import {BenchmarkRevisions,type AdmissionInput,type AdmissionApply} from './revisions.ts'
import {BenchmarkEvidence,autoVerifiableEvidence} from './result-evidence.ts'
import {coverageReport} from './coverage.ts'
import {compareBenchResults,readBenchOriginal} from './coverage-history.ts'
import {Incidents} from './incidents.ts'
import {NhcService,verifyNhcEvidence} from './nhc.ts'
import {PodDelivery} from './pod-delivery.ts'
import {canonicalMcpJson,mcpPlan,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type { OpsStore } from '@cluskit/plugin-ops-store'
import { CluskitPool, type BenchProviderConfig } from './cluskit-pool.ts'
import { OperationEngine, operationSnapshot, type DispatchRequest } from './operations.ts'
import {queueOwnerLookup,runOwnerLookups} from './owner-lookup.ts'
import { OperationOutbox, pollDelay } from './outbox.ts'
import { freezeBenchmarkPreflight, type BenchmarkPreflightIntent, type BenchmarkAdapterCapacity } from './preflight.ts'

export {CluskitPool, OperationEngine, OperationOutbox}
export {expandBenchmarkPlan, freezeBenchmarkPreflight} from './preflight.ts'
export const name='cluskit-ops-engine'
export const inject=['cluskitDb','typert']

type Limits=Omit<BenchmarkAdapterCapacity,'providerId'|'available'>
export interface Config {
  benchmark?: {
    cluskit_stdio?: Omit<Extract<BenchProviderConfig,{type:'stdio'}>,'type'>
    fixed_http?: Omit<Extract<BenchProviderConfig,{type:'http'}>,'type'>
    mcp_directory?: {selection:McpPlan;revision:number}
    limits?: Limits
  }
}
function record(value:unknown,keys:readonly string[],code='invalid_benchmark_configuration'):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Object.keys(value).some(k=>!keys.includes(k)))throw Error(code)
 return value as Record<string,unknown>
}
const validId=(s:unknown):s is string=>typeof s==='string'&&s.length<=250&&/^[a-zA-Z0-9_.:@/+-]+$/u.test(s)
export function configuration(input:Config):{provider:BenchProviderConfig|null;limits:Limits|null}{
 record(input,['benchmark'])
 if(input.benchmark===undefined)return {provider:null,limits:null}
 const b=input.benchmark;record(b,['cluskit_stdio','fixed_http','mcp_directory','limits'])
 if([b.cluskit_stdio,b.fixed_http,b.mcp_directory].filter(x=>x!==undefined).length!==1)throw Error('exactly_one_benchmark_provider_required')
 const limits=b.limits
 if(limits!==undefined){
  record(limits,['revision','maxNodes','maxDevices','maxConcurrentOperations','maxParallelism','observationMaxAgeMs'])
  for(const [key,min,max] of [['revision',1,Number.MAX_SAFE_INTEGER],['maxNodes',1,4096],['maxDevices',0,65536],['maxConcurrentOperations',1,4096],['maxParallelism',1,4096],['observationMaxAgeMs',1,86400000]] as const){
    const n=limits[key];if(key==='observationMaxAgeMs'&&n===undefined)continue
    if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_benchmark_limits')
  }
 }
 let provider:BenchProviderConfig
 if(b.cluskit_stdio!==undefined){
  record(b.cluskit_stdio,['command','env']);provider={...b.cluskit_stdio,type:'stdio'}
 }else if(b.mcp_directory!==undefined){
  const d=record(b.mcp_directory,['selection','revision'])
  if(typeof d.revision!=='number'||!Number.isSafeInteger(d.revision)||d.revision<1)throw Error('invalid_benchmark_configuration')
  provider={type:'directory',selection:mcpPlan(d.selection),revision:d.revision}
 }else{
  record(b.fixed_http,['url','bearerEnv']);provider={...b.fixed_http!,type:'http'}
 }
 return {provider,limits:limits?Object.freeze({...limits}):null}
}
export class CluskitOps {
 readonly #pool:CluskitPool|null
 readonly #engine:OperationEngine|null
 readonly #outbox:OperationOutbox|null
 readonly #store:OpsStore
 readonly #limits:Limits|null
 #handshake:Promise<void>|undefined
 #ready=false
 #closed=false
 readonly profiles:BenchmarkProfiles
 readonly revisions:BenchmarkRevisions
 readonly nhc:NhcService
 readonly pod:PodDelivery
 readonly incidents:Incidents
 readonly #runner:BenchmarkRunner|null
 readonly #evidence:BenchmarkEvidence|null
 constructor(store:OpsStore,config:Config={},gateway?:Pick<Gateway,'nhcCatalog'|'callNhc'|'planCatalog'|'callPlannedBenchmark'|'list'>){
  this.#store=store
  if(store.controlPlane&&store.controlPlane.role!=='embedded'){
   const shared:Config=store.controlPlane.benchmark===undefined?{}:{benchmark:store.controlPlane.benchmark as NonNullable<Config['benchmark']>}
   // A profile override may repeat the canonical deployment config, but must never point the UI at another provider.
   if(Object.keys(config).length&&canonicalMcpJson(config)!==canonicalMcpJson(shared))throw Error('control_plane_provider_config_mismatch')
   config=shared
  }
  const {provider,limits}=configuration(config)
  this.#pool=provider?new CluskitPool(provider,gateway):null
  this.#limits=limits
  const canVerify=(benchmark:string,parser:string,cards:number)=>cards===0&&autoVerifiableEvidence(benchmark,parser)
  this.profiles=new BenchmarkProfiles(store,undefined,Date.now,canVerify)
  this.revisions=new BenchmarkRevisions(store,()=>this.capacity(),{canVerify})
  const noHealthProvider=():never=>{throw Error('independent_nhc_gateway_unavailable')}
  this.nhc=new NhcService(store,gateway??{nhcCatalog:noHealthProvider,callNhc:noHealthProvider})
  this.pod=new PodDelivery(store,this.nhc)
  this.incidents=new Incidents(store,{run:q=>this.nhc.run(q),verify:verifyNhcEvidence})
  this.#evidence=this.#pool?new BenchmarkEvidence(store,this.#pool):null
  this.#runner=this.#pool&&limits?new BenchmarkRunner(store,this.revisions,q=>this.dispatchAccepted(q),(t,o)=>this.collectEvidence(t,o)):null
  this.#engine=this.#pool?new OperationEngine(store,this.#pool,()=>this.capacity()):null
  this.#outbox=this.#engine?new OperationOutbox(store,(taskId,id)=>this.reconcileOperation(taskId,id),Date.now,store.controlPlane?.role==='daemon'?()=>runOwnerLookups(store,(op,restored)=>this.reconcileUnknown(op,restored)):undefined):null
 }
 private capacity():BenchmarkAdapterCapacity{
  if(!this.#pool||!this.#limits)throw Error('operator_capacity_required')
  return {...this.#limits,providerId:this.#pool.providerId,available:this.#ready}
 }
 private activate(readOnly=false){
  if(this.#closed)return Promise.reject(Error('benchmark_engine_closed'))
  if(!this.#pool)return Promise.reject(Error('benchmark_provider_unconfigured'))
  if(!readOnly&&this.#store.getRuntimeState().recovery_quarantine!==0)return Promise.reject(Error('recovery_quarantine'))
  if(!this.#handshake)this.#handshake=this.#pool.start().then(result=>{
    this.#ready=result.canDispatch
  }).finally(()=>{this.#handshake=undefined})
  return this.#handshake
 }
 start(warn:(message:string)=>void){
  if(!this.#pool||this.#store.controlPlane?.role==='ui')return
  if(!this.#store.getRuntimeState().recovery_quarantine)
    void this.activate().catch(()=>warn('基准提供方尚未就绪；没有下发作业'))
  this.#runner?.start(()=>warn('基准推进未完成；请查看该任务的派发或证据状态'))
  this.#outbox!.start(()=>warn('基准后台对账未完成；保留占用并按原请求核对'))
 }
 async prepareAdmissionPreview(){if(this.#pool)await this.activate()}
 async previewAdmission(q:AdmissionInput){
  await this.prepareAdmissionPreview()
  return this.revisions.previewAdmission(q)
 }
 async admit(q:AdmissionApply,guard?:Parameters<BenchmarkRevisions['admit']>[1]){
  if(this.#pool)await this.activate()
  return this.revisions.admit(q,guard)
 }
 async collectEvidence(taskId:string,operationId:string){
  if(this.#store.controlPlane?.role==='ui')throw Error('control_plane_daemon_required')
  if(!this.#evidence)throw Error('benchmark_provider_unconfigured')
  await this.activate(true)
  return this.#evidence.collect(taskId,operationId)
 }
 async chartProgress(taskId:string,operationId:string,signal?:AbortSignal){
  if(this.#store.controlPlane?.role==='ui'||!this.#evidence||this.#store.getRuntimeState().recovery_quarantine!==0)return
  await this.activate(true)
  signal?.throwIfAborted()
  return this.#evidence.chartProgress(taskId,operationId,signal)
 }
 compareResults(leftResultId:string,rightResultId:string){return this.#store.readTx(d=>compareBenchResults(d,leftResultId,rightResultId))}
 readOriginal(resultId:string){return this.#store.readTx(d=>readBenchOriginal(d,resultId))}
 coverage(taskId:string){return this.#store.readTx(d=>{
  const r=d.prepare('SELECT target_ref FROM benchmark_runs WHERE task_id=?').all(taskId)
  if(r.length>1)throw Error('ambiguous_benchmark_run')
  return coverageReport(d,{taskId,targetRef:String(r[0]?.target_ref??'')})
 })}
 runDetail(taskId:string):{run:Record<string,SQLOutputValue>;steps:Record<string,SQLOutputValue>[]} {return this.#store.readTx(d=>{
  const r=d.prepare('SELECT * FROM benchmark_runs WHERE task_id=?').all(taskId)
  if(r.length!==1)throw Error('admitted_benchmark_run_missing')
  return {run:r[0]!,steps:d.prepare(`SELECT s.step_id,s.step_name,s.status,s.mandatory,s.revision,s.operation_id,s.depends_on_json,
    dispatch.outcome AS dispatch_reason,evidence.outcome AS evidence_state FROM benchmark_steps s
    LEFT JOIN benchmark_progress_queue dispatch ON dispatch.step_id=s.step_id AND dispatch.work_kind='dispatch'
    LEFT JOIN benchmark_progress_queue evidence ON evidence.step_id=s.step_id AND evidence.work_kind='evidence'
    WHERE s.run_id=? ORDER BY s.rowid`).all(r[0]!.run_id!)}
 })}
 async preparePreflight(intent:BenchmarkPreflightIntent){
  await this.activate()
  return this.#store.readTx(d=>freezeBenchmarkPreflight(d,intent,this.capacity()))
 }
 /** Internal service for the accepted, owner-approved run path; never Typert or a model Tool. */
 async dispatchAccepted(request:DispatchRequest){
  if(this.#store.controlPlane?.role==='ui')throw Error('control_plane_daemon_required')
  await this.activate()
  return this.#engine!.dispatch(request)
 }
 async reconcileOperation(taskId:string,operationId:string,manual=false){
  const head=operationSnapshot(this.#store,taskId,operationId)
  if(this.#store.controlPlane?.role==='ui')return head
  if(head.waitClosed||!this.#engine||!this.#pool||(!manual&&this.#store.getRuntimeState().recovery_quarantine))return head
  // Validate the local binding before connecting to any endpoint. Lookup never dispatches.
  if(head.providerId===this.#pool.providerId)await this.activate(true).catch(()=>{this.#ready=false})
  return this.#engine.reconcileOperation(taskId,operationId)
 }
 pollOperation(taskId:string,operationId:string){
  const row=operationSnapshot(this.#store,taskId,operationId)
  if(this.#store.controlPlane?.role==='ui')return Promise.resolve(row)
  if(!row.waitClosed&&(row.lastPollAt===null||Date.now()-row.lastPollAt>=pollDelay))return this.reconcileOperation(taskId,operationId)
  return Promise.resolve(row)
 }
 async reconcileUnknown(operationId:string,restoredGeneration?:number){
  const row=this.#store.readTx(d=>d.prepare("SELECT task_id FROM ops_operations WHERE operation_id=? AND kind='benchmark_run'").get(operationId))
  if(!row||typeof row.task_id!=='string')throw Error('benchmark_operation_not_found')
  const state=this.#store.getRuntimeState(),head=operationSnapshot(this.#store,row.task_id,operationId)
  if(restoredGeneration===undefined){
   if(this.#store.controlPlane?.role!=='ui')return this.reconcileOperation(row.task_id,operationId,true)
   if(!head.waitClosed)queueOwnerLookup(this.#store,operationId,Number(state.recovery_generation),false)
   return head
  }
  if(state.recovery_quarantine!==0||state.recovery_generation!==restoredGeneration||head.generation>=restoredGeneration)throw Error('restored_settlement_not_authorized')
  if(!this.#engine||!this.#pool||this.#pool.providerId!==head.providerId)throw Error('original_provider_unavailable')
  if(this.#store.controlPlane?.role==='ui'){
   queueOwnerLookup(this.#store,operationId,restoredGeneration,true)
   return head
  }
  await this.activate(true)
  return this.#engine.settleRestoredOperation(row.task_id,operationId,restoredGeneration)
 }
 async close(){
  this.#closed=true
  try{
   const all=await Promise.allSettled([this.#runner?.close(),this.pod.close(),this.nhc.close(),this.#outbox?.close()])
   const err=all.find(r=>r.status==='rejected');if(err)throw err.reason
  }finally{
   try{await this.#engine?.close();await this.#handshake?.catch(()=>{})}finally{await this.#pool?.close()}
  }
 }
}
declare module '@deepseek-ai/cordis' {
 interface Context {cluskitOps:CluskitOps;cluskitBenchRemote:BenchRemote}
}
export class BenchRemote extends BenchActions{
 private owner(){
  if(this.ctx.invocation?.peer.principal.kind!=='owner')throw Error('benchmark_owner_required')
  return this.ctx.cluskitOps
 }
 pollOperation(raw:unknown){
  const service=this.owner(),q=record(raw,['taskId','operationId'],'invalid_benchmark_request')
  if(!validId(q.taskId)||!validId(q.operationId))throw Error('invalid_benchmark_request')
  return service.pollOperation(q.taskId,q.operationId)
 }
 reconcileUnknown(raw:unknown){
  const service=this.owner(),q=record(raw,['operationId','confirmRestoredSettlement','expectedRecoveryGeneration'],'invalid_benchmark_request')
  if(!validId(q.operationId))throw Error('invalid_benchmark_request')
  if(q.confirmRestoredSettlement===undefined&&q.expectedRecoveryGeneration===undefined)return service.reconcileUnknown(q.operationId)
  if(q.confirmRestoredSettlement!==true||typeof q.expectedRecoveryGeneration!=='number'||!Number.isSafeInteger(q.expectedRecoveryGeneration)||q.expectedRecoveryGeneration<2)throw Error('invalid_restored_settlement_request')
  return service.reconcileUnknown(q.operationId,q.expectedRecoveryGeneration)
 }
}
export async function apply(ctx:Context,config:Config={}){
 const service=new CluskitOps(ctx.cluskitDb,config,ctx.get('opsMcp'))
 ctx.provide('cluskitOps',service)
 registerQualificationRoutes(ctx)
 await ctx.plugin(BenchRemote)
 await ctx.plugin(PodRemote)
 await ctx.plugin(IncidentRemote)
 ctx.effect(()=>{service.start(message=>ctx.logger.warn(message));return ()=>service.close()})
}
