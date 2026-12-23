import type {Context} from '@deepseek-ai/cordis'
import {TypertRemoteService,type InvocationDescriptor} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import type {Gateway} from '@cluskit/plugin-ops-mcp'
import {AssetIdentity,type ManualAsset} from './identity.ts'
import {DiscoveryService,type DiscoveryPlanInput,type ToolDiscoveryPlanInput,type ScanNowInput} from './discovery.ts'
import {Topology,type TopologyCommit,type TopologyEdit,type InventoryQuery} from './topology.ts'
import {Lifecycle,lifecycleStates,type Change,type Disposition} from './lifecycle.ts'
import {clusterTrends,type TrendRange} from './trends.ts'
import {pendingNodeReviewIn} from './pending-node-review.ts'
export {pendingNodeReviewIn}
export {hasAdmissibleIdentity,hasAdmissibleAssetIdentity} from './identity.ts'
import {observedKernelIn} from './discovery-kernel.ts'

export {assertNoPhysicalHolds,physicalLeaves,unlockedPhysicalLeaves} from './topology.ts'
export {assertConsistentMaintenanceOriginIn,incidentRetestStepIn,type IncidentRetestStep} from './lifecycle.ts'
export {repairObservationPinIn} from './native-receipt.ts'
export {nhcAddress,nhcInbandScope,boundNhcSourceIn,nhcResultIn,verifyNhcEvidence,incidentRecheckFenceIn,currentNhcRecheckIn,type Health as NhcHealth,type NhcResult} from './nhc-evidence.ts'
export type {ToolDiscoveryPlanInput}
export {Lifecycle,lifecycleStates,AssetIdentity,Topology,DiscoveryService,clusterTrends}
export const name='cluskit-cluster-ledger'
export const inject=['cluskitDb','opsMcp','typert']
export const ledgerNamespace='cluskit.ledger'
const serviceKey='cluskitLedgerRemote',packageName='@cluskit/plugin-cluster-ledger'
export class Ledger {
 readonly identity:AssetIdentity;readonly topology:Topology;readonly lifecycle:Lifecycle;readonly discovery:DiscoveryService
 constructor(readonly store:OpsStore,provider:Gateway) {
  this.identity=new AssetIdentity(store);this.topology=new Topology(store);this.lifecycle=new Lifecycle(store)
  this.discovery=new DiscoveryService(store,provider,this.identity)
 }
}
declare module '@deepseek-ai/cordis' {
 interface Context {cluskitLedger:Ledger;cluskitLedgerRemote:LedgerRemote}
}
const methods=['topologySnapshot','saveDiscoveryPlan','saveDiscoveryToolPlan','deleteDiscoveryPlan','listDiscoveryPlans','scanNow','manualRegister','clusterTrends','applyLifecycle','recordDisposition','previewTopologyEdit','commitTopologyEdit','previewDiscoveryBatch','admitDiscoveryBatch','deferDiscoveryBatch','reviewUnpairedMac','assetDetail'] as const
const codec={mode:'src-json'} as const
function descriptor(method:typeof methods[number]):InvocationDescriptor{
 return {id:`${packageName}#${ledgerNamespace}/${method}`,service:serviceKey,namespace:ledgerNamespace,method,invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}
}
function fields<T>(value:unknown,allowed:string[],required:string[]=[]):T{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_ledger_request')
 const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null||Object.keys(value).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(value,k)))throw Error('invalid_ledger_request')
 return value as T
}
function id(value:unknown):string {
 if(typeof value!=='string'||!value.trim()||value.length>250||/[\x00-\x1f\x7f]/.test(value))throw Error('invalid_ledger_id')
 return value
}
function observedFacts(raw:unknown){
 if(typeof raw!=='string')throw Error('invalid_stored_observation')
 const input:unknown=JSON.parse(raw)
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('invalid_stored_observation')
 const row=input as Record<string,unknown>,details=row.details&&typeof row.details==='object'&&!Array.isArray(row.details)?row.details as Record<string,unknown>:{}
 const facts:Record<string,string|number>={}
 for(const key of ['address','hostname','serial','uuid'])if(typeof row[key]==='string')facts[key]=row[key]
 for(const key of ['manufacturer','model','os','cpu','nodeType','superpodProduct','bmcAddress'])if(typeof details[key]==='string')facts[key]=details[key]
 if(typeof details.memoryKiB==='number'&&Number.isSafeInteger(details.memoryKiB)&&details.memoryKiB>=0)facts.memoryKiB=details.memoryKiB
 return facts
}
export class LedgerRemote extends TypertRemoteService {
 static inject=['cluskitLedger','typert']
 constructor(ctx:Context){super(ctx,serviceKey,{namespace:ledgerNamespace});ctx.typert.register({package:packageName,face:'host',schemas:[],model:{services:[],events:[],objects:[]},invocations:methods.map(descriptor)})}
 private owner(){
  if(this.ctx.invocation?.peer.principal.kind!=='owner')throw Error('ledger_owner_required')
  return this.ctx.cluskitLedger
 }
 topologySnapshot(request:unknown):ReturnType<Topology['snapshot']>&{setupStatus:ReturnType<DiscoveryService['setupStatus']>;recoveryGeneration:number}{
  const l=this.owner(),q=fields<InventoryQuery>(request,['filterState','cursor','limit'])
  if(q.filterState!==undefined&&!lifecycleStates.some(s=>s===q.filterState))throw Error('unknown_lifecycle_state')
  return {...l.topology.snapshot(q),setupStatus:l.discovery.setupStatus(),recoveryGeneration:Number(l.store.getRuntimeState().recovery_generation)}
 }
 listDiscoveryPlans(request:unknown){const l=this.owner();fields(request,[]);return l.discovery.listPlans()}
 deleteDiscoveryPlan(request:unknown){const l=this.owner();return l.discovery.deletePlan(fields<{planId:string;revision:number}>(request,['planId','revision'],['planId','revision']))}
 saveDiscoveryPlan(request:unknown){const l=this.owner();return l.discovery.savePlan(fields<DiscoveryPlanInput>(request,['planId','name','sourceKind','connectionId','scope','cronExpr','timezone','misfirePolicy','revision','enabled','review']))}
 saveDiscoveryToolPlan(request:unknown){const l=this.owner();return l.discovery.saveToolPlan(fields<ToolDiscoveryPlanInput>(request,['planId','name','sourceKind','scope','cronExpr','timezone','misfirePolicy','revision','enabled','selection'],['name','sourceKind','scope','cronExpr','timezone','misfirePolicy','selection']))}
 scanNow(request:unknown){const l=this.owner();return l.discovery.scanNow(fields<ScanNowInput>(request,['planId','requestKey','revision'],['planId','requestKey']))}
 manualRegister(request:unknown){
  const l=this.owner(),q=fields<Parameters<AssetIdentity['manualRegister']>[0]>(request,['requestKey','asset','reason'],['requestKey','asset'])
  fields<ManualAsset>(q.asset,['kind','displayName','address','hardware'],['kind','displayName'])
  if(q.asset.hardware!==undefined)fields(q.asset.hardware,['serial','systemUuid','permanentMac'])
  return l.identity.manualRegister(q)
 }
 clusterTrends(request:unknown){const l=this.owner(),q=fields<{range:TrendRange}>(request,['range'],['range']);return clusterTrends(l.store,q.range)}
 applyLifecycle(request:unknown):ReturnType<Lifecycle['apply']>{const l=this.owner();return l.lifecycle.apply(fields<Change>(request,['objectRef','targetState','requestKey','reason','evidenceRef','expectedRevision','expectedGeneration','expectedTopologyRevision']))}
 recordDisposition(request:unknown){const l=this.owner();return l.lifecycle.recordDisposition(fields<Disposition>(request,['objectRef','kind','note','requestKey','expectedRevision','expectedGeneration']))}
 previewTopologyEdit(request:unknown):ReturnType<Topology['preview']>{const l=this.owner();return l.topology.preview(fields<TopologyEdit>(request,['changes','expectedTopologyRevision']))}
 commitTopologyEdit(request:unknown){const l=this.owner();return l.topology.commit(fields<TopologyCommit>(request,['changes','expectedTopologyRevision','previewDigest']))}
 previewDiscoveryBatch(request:unknown){const l=this.owner(),q=fields<{batchId:string}>(request,['batchId'],['batchId']);return l.identity.previewBatch(id(q.batchId))}
 admitDiscoveryBatch(request:unknown){const l=this.owner();return l.identity.admitBatch(fields<Parameters<AssetIdentity['admitBatch']>[0]>(request,['batchId','previewDigest','candidateIds','requestKey','reason','force'],['batchId','previewDigest','requestKey']))}
 deferDiscoveryBatch(request:unknown){const l=this.owner();return l.identity.deferBatch(fields<Parameters<AssetIdentity['deferBatch']>[0]>(request,['batchId','previewDigest','candidateIds','requestKey','reason'],['batchId','previewDigest','candidateIds','requestKey','reason']))}
 reviewUnpairedMac(request:unknown){const l=this.owner();return l.identity.reviewUnpairedMac(fields<Parameters<AssetIdentity['reviewUnpairedMac']>[0]>(request,['batchId','previewDigest','candidateId','requestKey','evidenceNote'],['batchId','previewDigest','candidateId','requestKey','evidenceNote']))}
 assetDetail(request:unknown):{identityReview?:NonNullable<ReturnType<typeof pendingNodeReviewIn>>;asset:Record<string,unknown>;aliases:Record<string,unknown>[];observations:Record<string,unknown>[];history:Record<string,unknown>[]}{
  const l=this.owner(),q=fields<{objectRef:string}>(request,['objectRef'],['objectRef']),ref=id(q.objectRef)
  return l.store.readTx(d=>{
   const asset=d.prepare('SELECT object_ref,kind,display_name,physical_key,lifecycle_state,health_state,health_sampled_at,source_mode,revision FROM ops_assets WHERE object_ref=?').get(ref)
   if(!asset)throw Error('unknown_asset')
   const kernel=observedKernelIn(d,l.store.actionAuthority,ref,Date.now())
   const identityReview=asset.kind==='node'&&asset.lifecycle_state==='pending_review'?pendingNodeReviewIn(d,ref,Date.now()):undefined
   return {...identityReview?{identityReview}:{},asset,aliases:d.prepare('SELECT alias_kind,alias_value,paired FROM discovery_identity_aliases WHERE object_ref=? ORDER BY alias_kind,alias_value').all(ref),
    observations:d.prepare('SELECT observation_id,channel,sampled_at,received_at,health,payload_json FROM discovery_observations WHERE object_ref=? ORDER BY sampled_at DESC,observation_id LIMIT 100').all(ref).map(({payload_json,...record})=>{
     const facts=observedFacts(payload_json)
     if(kernel&&record.observation_id===kernel.observationId)facts.kernel=kernel.kernel
     return {...record,facts}
    }),
    history:d.prepare('SELECT transition_id,lifecycle_state,health,sampled_at,recorded_at FROM asset_transitions WHERE object_ref=? ORDER BY recorded_at DESC,rowid DESC LIMIT 100').all(ref)}
  })
 }
}
export async function apply(ctx:Context){
 const ledger=new Ledger(ctx.cluskitDb,ctx.opsMcp)
 ctx.provide('cluskitLedger',ledger)
 await ctx.plugin(LedgerRemote)
 ctx.effect(()=>{ledger.discovery.start(()=>ctx.logger.warn('资产发现定时核对未完成；下次仍按原扫描凭据核对'));return ()=>ledger.discovery.close()})
}
export {inventoryNodeIn} from './discovery-kernel.ts'
