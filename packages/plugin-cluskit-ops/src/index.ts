import {ConfigurationDrainQueue} from './config-change-drain-queue.ts'
import {ConfigurationChangePreflight,changePreflightProfiles,type ChangePreflightProfile} from './config-change-preflight.ts'
import {ServingReadSources} from './serving-probe.ts'
import {ConfigurationAudit} from './config-audit.ts'
import {ConfigurationAuditControl,auditProfiles,type ConfigurationAuditProfile} from './config-audit-control.ts'
import type {SQLOutputValue} from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import {BenchActions,PodRemote,DeliveryRemote,HealthRemote,ServingRemote,IncidentRemote,ConfigurationAuditRemote,registerQualificationRoutes} from './qualification-remote.ts'
import {BenchmarkRunner} from './benchmark-runner.ts'
import {BenchmarkProfiles} from './profiles.ts'
import {BenchmarkRevisions,type AdmissionInput,type AdmissionApply} from './revisions.ts'
import {BenchmarkEvidence,autoVerifiableEvidence} from './result-evidence.ts'
import {coverageReport} from './coverage.ts'
import {compareBenchResults,readBenchOriginal} from './coverage-history.ts'
import {IncidentManualRepair} from './incident-manual-repair.ts'
import {Incidents,aggregateFaultDomainIn} from './incidents.ts'
export {aggregateFaultDomainIn}
import {NhcService,verifyNhcEvidence} from './nhc.ts'
import {PodDelivery} from './pod-delivery.ts'
import {DeliveryService} from './delivery.ts'
import {ServingService} from './serving-service.ts'
import {mcpServingActionAdapter,type NativeServingGateway} from './serving-adapter.ts'
import type {ServingProfileInput} from './serving-contract.ts'
export {ServingService} from './serving-service.ts'
export {mcpServingActionAdapter} from './serving-adapter.ts'
export {ServingReadSources} from './serving-probe.ts'
export type {ServingProfileInput,ServingPrepareRequest,ServingMutation} from './serving-contract.ts'
import {HealthMonitor} from './health-monitor.ts'
import {ConfigTemplateRuntime,type ConfigMgtGateway} from './config-template-runtime.ts'
export {HealthMonitor,type HealthRuleInput,type HealthRuleConfig,type HealthRuleView,type HealthRulePreview,type HealthEpisodeView,type HealthSampleReceipt,type HealthSourcePin} from './health-monitor.ts'
export {DeliveryService,type DeliveryScopeKind,type DeliveryPreviewRequest,type DeliveryAcceptRequest,type DeliveryReadRequest,type DeliveryPreview,type DeliveryReceipt,type DeliveryState} from './delivery.ts'
import {canonicalMcpJson,mcpPlan,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
import {createHash} from 'node:crypto'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type { OpsStore } from '@cluskit/plugin-ops-store'
import { CluskitPool, type BenchProviderConfig } from './cluskit-pool.ts'
import { OperationEngine, operationSnapshot, type DispatchRequest } from './operations.ts'
import {queueOwnerLookup,runOwnerLookups} from './owner-lookup.ts'
import { OperationOutbox, pollDelay } from './outbox.ts'
import { freezeBenchmarkPreflight, type BenchmarkPreflightIntent, type BenchmarkAdapterCapacity } from './preflight.ts'
import {ActionRuntime} from './action-runtime.ts'
import {ledgerActionTargets,validateActionReservation} from './action-targets.ts'
import {benchmarkActionAdapter,configuredBenchmarkDefinition} from './benchmark-action-adapter.ts'
import {mcpBenchmarkActionAdapter,type NativeBenchmarkGateway} from './mcp-benchmark-action-adapter.ts'
import {benchmarkActionDomain} from './benchmark-domain.ts'
export {benchmarkActionDomain} from './benchmark-domain.ts'
export {collectConfigurationPostcheck,recordConfigurationPostcheck} from './config-change-postcheck.ts'
export {evaluateConfigurationProgress,evaluateConfigurationCompensation,collectConfigurationDrain,collectConfigurationProbe,readConfigurationOriginalIn} from './config-change-progress.ts'
export {BenchmarkEvidence,type BenchmarkEvidenceProvider} from './result-evidence.ts'
export {ActionRuntime,type ActionRuntimeOptions,type ActionCancelRequest,type ActionCancelResult} from './action-runtime.ts'
export {ActionAdapterRegistry,type TypedActionAdapter,type PreparedAction,type PreparedActionCancel} from './action-adapter.ts'
export {ledgerActionTargets} from './action-targets.ts'
export {benchmarkActionAdapter,configuredBenchmarkDefinition} from './benchmark-action-adapter.ts'
export * from './config-template-catalog.ts'
export * from './config-template-engine.ts'
export {mcpBenchmarkActionAdapter,type NativeBenchmarkGateway} from './mcp-benchmark-action-adapter.ts'

export {CluskitPool, OperationEngine, OperationOutbox}
export {ConfigTemplateRuntime,CONFIG_UPDATE_GATE_MODE,CONFIG_UPDATE_DISPATCH_MODE,CONFIG_UPDATE_GATE_BOUNDARY_NOTICE,type ConfigMgtGateway,type ConfigUpdateGateMode} from './config-template-runtime.ts'
export {expandBenchmarkPlan, freezeBenchmarkPreflight} from './preflight.ts'
export const name='cluskit-ops-engine'
export const inject=['cluskitDb','typert']

type Limits=Omit<BenchmarkAdapterCapacity,'providerId'|'available'>
export interface Config {
  serving?:{profiles:ServingProfileInput[]}
  configurationAudit?:ConfigurationAuditProfile[]
  configurationChange?:ChangePreflightProfile[]
  benchmark?: {
    cluskit_stdio?: Omit<Extract<BenchProviderConfig,{type:'stdio'}>,'type'>
    fixed_http?: Omit<Extract<BenchProviderConfig,{type:'http'}>,'type'>
    mcp_directory?: {selection:McpPlan;revision:number}
    clusmcp?: {connectionId:string;revision:number}
    limits?: Limits
  }
}
function record(value:unknown,keys:readonly string[],code='invalid_benchmark_configuration'):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Object.keys(value).some(k=>!keys.includes(k)))throw Error(code)
 return value as Record<string,unknown>
}
const validId=(s:unknown):s is string=>typeof s==='string'&&s.length<=250&&/^[a-zA-Z0-9_.:@/+-]+$/u.test(s)
export function configuration(input:Config):{provider:BenchProviderConfig|null;limits:Limits|null}{
 record(input,['benchmark','serving','configurationAudit','configurationChange'])
 if(input.serving!==undefined){record(input.serving,['profiles']);if(!Array.isArray(input.serving.profiles))throw Error('invalid_serving_configuration')}
 if(input.benchmark===undefined)return {provider:null,limits:null}
 const b=input.benchmark;record(b,['cluskit_stdio','fixed_http','mcp_directory','clusmcp','limits'])
 if([b.cluskit_stdio,b.fixed_http,b.mcp_directory,b.clusmcp].filter(x=>x!==undefined).length!==1)throw Error('exactly_one_benchmark_provider_required')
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
 }else if(b.clusmcp!==undefined){
  const p=record(b.clusmcp,['connectionId','revision'])
  if(!validId(p.connectionId)||typeof p.revision!=='number'||!Number.isSafeInteger(p.revision)||p.revision<1)throw Error('invalid_benchmark_configuration')
  provider={type:'clusmcp',connectionId:p.connectionId,revision:p.revision}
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
 readonly delivery:DeliveryService
 readonly incidents:Incidents
 readonly manualRepair:IncidentManualRepair
 readonly health:HealthMonitor
 readonly serving:ServingService
 readonly configTemplates:ConfigTemplateRuntime
 readonly #offConfigurationVerdict:(()=>void)|undefined
 readonly configurationAudit:ConfigurationAuditControl
 readonly configurationChange:ConfigurationChangePreflight
 readonly configurationDrain:ConfigurationDrainQueue
 readonly #offServingDomain:(()=>void)|undefined
 #healthTimer:ReturnType<typeof setInterval>|undefined
 readonly #runner:BenchmarkRunner|null
 readonly #evidence:BenchmarkEvidence|null
 readonly actions:ActionRuntime|null
 readonly #offActionTargets:(()=>void)|undefined
 readonly #offActionReservation:(()=>void)|undefined
 readonly #offBenchmarkDomain:(()=>void)|undefined
 constructor(store:OpsStore,config:Config={},gateway?:Pick<Gateway,'nhcCatalog'|'callNhc'|'planCatalog'|'callPlannedBenchmark'|'list'>&Partial<NativeBenchmarkGateway&NativeServingGateway&Pick<Gateway,'createActionAdapter'|'servingReadCatalogIn'|'readServingTool'|'previewServingAction'>>){
  this.#store=store
  if(store.controlPlane&&store.controlPlane.role!=='embedded'){
   const shared:Config={...store.controlPlane.benchmark===undefined?{}:{benchmark:store.controlPlane.benchmark as NonNullable<Config['benchmark']>},...store.controlPlane.serving===undefined?{}:{serving:store.controlPlane.serving as NonNullable<Config['serving']>},...store.controlPlane.configurationAudit===undefined?{}:{configurationAudit:auditProfiles(store.controlPlane.configurationAudit)},...store.controlPlane.configurationChange===undefined?{}:{configurationChange:changePreflightProfiles(store.controlPlane.configurationChange)}}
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
  this.delivery=new DeliveryService(store)
  this.incidents=new Incidents(store,{run:(q,fence)=>this.nhc.run(q,fence),verify:verifyNhcEvidence})
  this.health=new HealthMonitor(store,this.nhc,this.incidents)
  this.configTemplates=new ConfigTemplateRuntime(store,(gateway as unknown as ConfigMgtGateway|undefined)?.debug?gateway as unknown as ConfigMgtGateway:undefined)
  const servingGateway=gateway?.servingReadCatalogIn&&gateway.readServingTool&&gateway.previewServingAction?gateway as Pick<Gateway,'servingReadCatalogIn'|'readServingTool'|'previewServingAction'>:undefined
  this.serving=new ServingService(store,this.nhc,servingGateway,config.serving?.profiles??[])
  this.manualRepair=new IncidentManualRepair(store,this.incidents,this.serving)
  const auditReader=gateway?.servingReadCatalogIn&&gateway.readServingTool?gateway as Pick<Gateway,'servingReadCatalogIn'|'readServingTool'>:undefined
  this.configurationAudit=new ConfigurationAuditControl(store,auditReader?new ConfigurationAudit(store,auditReader):undefined,auditProfiles(config.configurationAudit??[]))
  const changeReader=auditReader?new ServingReadSources(store,auditReader):undefined
  this.configurationChange=new ConfigurationChangePreflight(changePreflightProfiles(config.configurationChange??[]),store.actionAuthority,changeReader)
  this.configurationDrain=new ConfigurationDrainQueue(store,this.configurationChange,this.configurationAudit,changeReader)
  const evidencePool=this.#pool
  this.#evidence=evidencePool?new BenchmarkEvidence(store,{
   evidenceEvents:(...args)=>evidencePool.evidenceEvents(...args),originalLogs:(...args)=>evidencePool.originalLogs(...args),
   actionEvidenceEvents:original=>original.providerId===evidencePool.providerId?evidencePool.actionEvidenceEvents(original):
    gateway?.benchmarkEvidenceEvents?.(original)??Promise.reject(Error('benchmark_action_evidence_unavailable')),
   actionOriginalLogs:(original,selectors)=>original.providerId===evidencePool.providerId?evidencePool.actionOriginalLogs(original,selectors):gateway?.benchmarkOriginalLogs?.(original,selectors)??Promise.resolve(new Map()),
   chartEvents:(...args:Parameters<CluskitPool['chartEvents']>)=>evidencePool.chartEvents(...args),
  }):null
  this.#runner=this.#pool&&limits?new BenchmarkRunner(store,this.revisions,q=>this.dispatchAccepted(q),(t,o)=>this.collectEvidence(t,o)):null
  this.#engine=this.#pool?new OperationEngine(store,this.#pool,()=>this.capacity()):null
  this.#outbox=this.#engine?new OperationOutbox(store,(taskId,id)=>this.reconcileOperation(taskId,id),Date.now,store.controlPlane?.role!=='ui'?()=>runOwnerLookups(store,(op,restored)=>this.reconcileUnknown(op,restored)):undefined):null
  const authority=store.actionAuthority
  this.actions=authority?new ActionRuntime(authority,undefined,{consumer:store.controlPlane?.role!=='ui'}):null
  if(authority&&this.actions){
   this.#offServingDomain=authority.registerServingDomain(this.serving.domain)
   if(gateway?.prepareServingAction&&gateway.lookupServingAction)this.actions.registerAdapter(mcpServingActionAdapter(gateway as NativeServingGateway,authority))
   this.#offBenchmarkDomain=authority.registerBenchmarkDomain(benchmarkActionDomain(store,this.revisions,()=>this.capacity()))
   this.#offActionTargets=authority.registerTargetResolver(ledgerActionTargets())
   this.#offActionReservation=authority.registerReservationValidator(validateActionReservation)
   if(gateway?.createActionAdapter)this.actions.registerAdapter(gateway.createActionAdapter(authority))
   if(gateway?.prepareBenchmarkAction&&gateway.lookupBenchmarkAction&&gateway.actionConnectionIdentityIn){
    const native=mcpBenchmarkActionAdapter(gateway as NativeBenchmarkGateway,authority),pool=this.#pool
    if(pool){
     const direct=benchmarkActionAdapter(pool,authority)
     const adapterFor=(providerId:string)=>pool.progressive||providerId!==pool.providerId?native:direct
     this.actions.registerAdapter({kind:'cluskit2_benchmark',
      validateBindingIn:(d,b)=>adapterFor(b.providerId).validateBindingIn(d,b),
      validateArgumentsIn:(d,b,a,t)=>adapterFor(b.providerId).validateArgumentsIn(d,b,a,t),
      validateVerificationIn:(d,f,e)=>{const checker=adapterFor(f.providerId).validateVerificationIn;if(!checker)throw Error('action_verification_unavailable');checker(d,f,e)},
      prepare:(f,s)=>adapterFor(f.providerId).prepare(f,s),
      prepareCancel:(o,s)=>{const adapter=adapterFor(o.providerId);if(!adapter.prepareCancel)throw Error('action_cancel_adapter_unavailable');return adapter.prepareCancel(o,s)},
      lookup:(o,s)=>adapterFor(o.providerId).lookup(o,s)})
    }else this.actions.registerAdapter(native)
   }else if(this.#pool)this.actions.registerAdapter(benchmarkActionAdapter(this.#pool,authority))
  }
  // A receipt query is local only. Never probe a gateway or open credentials
  // to diagnose a missing reader. A configured source is not itself approval.
  this.#offConfigurationVerdict=store.bindConfigurationVerdict?.((tx,q)=>this.configurationAudit.profiles.length
   ?this.configurationAudit.admission.verdictIn(tx,q):'source_unconfigured')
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
  if(this.#store.controlPlane?.role==='ui')return
  if(!this.#healthTimer){const tick=()=>{void Promise.allSettled([this.health.tick(),this.manualRepair.tick(),this.serving.tick(),this.configurationAudit.tick(),this.configurationDrain.tick(),this.configTemplates.sweepAwaitingReboot()]).then(results=>{if(results.some(r=>r.status==='rejected'))warn('健康、配置或服务观察未完成；保留原信号与维护责任')})};this.#healthTimer=setInterval(tick,1000);this.#healthTimer.unref();tick()}
  this.actions?.start(code=>warn('动作推进未完成：'+code))
  if(!this.#pool)return
  if(!this.#store.getRuntimeState().recovery_quarantine)
    void this.activate().catch(()=>warn('基准提供方尚未就绪；没有下发作业'))
  this.#runner?.start(()=>warn('基准推进未完成；请查看该任务的派发或证据状态'))
  this.#outbox!.start(()=>warn('基准后台对账未完成；保留占用并按原请求核对'))
 }
 async prepareAdmissionPreview(){if(this.#pool)await this.activate()}
 async previewConfiguredBenchmarkAction(action:string){
  if(!this.#pool)throw Error('benchmark_provider_unconfigured')
  await this.activate()
  const definition=configuredBenchmarkDefinition(this.#pool,action),previewDigest=createHash('sha256').update(canonicalMcpJson(definition)).digest('hex')
  return {definition,previewDigest}
 }
 async reviewConfiguredBenchmarkAction(q:{sessionId:string;expectedBindingRevision:number;requestKey:string;bindingId?:string;expectedRevision:number;action:string;expectedPreviewDigest:string}){
  const authority=this.#store.actionAuthority
  if(!authority||!this.#pool)throw Error('benchmark_action_domain_unavailable')
  const {expectedPreviewDigest,action,...request}=q
  const receipt=authority.bindingReviewReceipt({...request,definitionDigest:expectedPreviewDigest,action})
  if(receipt)return receipt
  const preview=await this.previewConfiguredBenchmarkAction(q.action)
  if(q.expectedPreviewDigest!==preview.previewDigest)throw Error('benchmark_action_binding_preview_stale')
  return authority.reviewBinding({...request,definition:preview.definition})
 }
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
  this.#offConfigurationVerdict?.()
  clearInterval(this.#healthTimer)
  try{
   const all=await Promise.allSettled([this.actions?.close(),this.configurationAudit.close(),this.configurationDrain.close(),this.#runner?.close(),this.pod.close(),this.health.close(),this.manualRepair.close(),this.serving.close(),this.nhc.close(),this.#outbox?.close()])
   const err=all.find(r=>r.status==='rejected');if(err)throw err.reason
  }finally{
   try{await this.#engine?.close();await this.#handshake?.catch(()=>{})}finally{try{this.#offServingDomain?.();this.#offBenchmarkDomain?.();this.#offActionTargets?.();this.#offActionReservation?.()}finally{await this.#pool?.close()}}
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
 await ctx.plugin(DeliveryRemote)
 await ctx.plugin(HealthRemote)
 await ctx.plugin(ServingRemote)
 await ctx.plugin(IncidentRemote)
 await ctx.plugin(ConfigurationAuditRemote)
 ctx.effect(()=>{service.start(message=>ctx.logger.warn(message));return ()=>service.close()})
}
