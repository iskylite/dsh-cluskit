import type {Context} from '@deepseek-ai/cordis'
import type {DeliveryPreview,DeliveryScopeKind,DeliveryState} from '@cluskit/plugin-cluskit-ops'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'

export interface DeliveryCardTarget {taskId:string;targetRef:string;scopeKind:DeliveryScopeKind}
export type DeliveryServingState='unknown'|'online'|'offline'
export interface DeliveryActionSpec {
  buttonLabel:'签署交付验收'|'签署交付并上线'
  serviceAdmission:string
  serviceState:'unknown'|'pending_online'|'online'|'online_failed'
  serving_state:DeliveryServingState
  servingAvailable:boolean
  allowOnlineToggle:boolean
}
function servingStateOf(serviceState:DeliveryActionSpec['serviceState']):DeliveryServingState{
  return serviceState==='online'?'online':serviceState==='online_failed'?'offline':'unknown'
}
/** V2 §5.6: 交付签收 ≠ 在役监控 ≠ 实际服务上线。未接入上线 MCP 时绝不伪装上线成功。 */
export function deliveryActionSpec(opts:{hasServingMcp?:boolean;userSelectedServing?:boolean;remoteServiceState?:'unknown'|'online'|'online_failed'}={}):DeliveryActionSpec{
  const servingAvailable=Boolean(opts.hasServingMcp)
  const useServing=servingAvailable&&Boolean(opts.userSelectedServing)
  if(!servingAvailable){
    return {buttonLabel:'签署交付验收',serviceAdmission:'实际服务状态：未知',serviceState:'unknown',serving_state:'unknown',servingAvailable:false,allowOnlineToggle:false}
  }
  if(!useServing){
    const st=opts.remoteServiceState??'unknown'
    return {buttonLabel:'签署交付验收',serviceAdmission:'实际服务状态：未执行上线（仅资产交付验收）',serviceState:st,serving_state:servingStateOf(st),servingAvailable:true,allowOnlineToggle:true}
  }
  const st=opts.remoteServiceState??'pending_online'
  const admission=st==='online'?'实际服务状态：已上线（远端验证通过）':st==='online_failed'?'实际服务状态：上线失败（资产已保留验收）':'实际服务状态：待远端上线验证'
  return {buttonLabel:'签署交付并上线',serviceAdmission:admission,serviceState:st,serving_state:servingStateOf(st),servingAvailable:true,allowOnlineToggle:true}
}
export function readDeliveryCard(ctx:Context,q:DeliveryCardTarget,generation:number,opts:{hasServingMcp?:boolean;userSelectedServing?:boolean;remoteServiceState?:'unknown'|'online'|'online_failed'}={}):{state:DeliveryState;preview:DeliveryPreview;facts:ActionCardFields}{
 const state=ctx.cluskitOps.delivery.read(q)
 const preview=ctx.cluskitOps.delivery.preview({...q,revision:state.revision,expectedGeneration:generation})
 const coverage=ctx.cluskitOps.coverage(q.taskId)
 const assets=ctx.cluskitDb.readTx(d=>new Map([q.targetRef,...preview.memberSnapshot.map(member=>member.objectRef)].map(ref=>[ref,d.prepare('SELECT display_name,lifecycle_state FROM ops_assets WHERE object_ref=?').get(ref)])))
 const names=new Map([...assets].map(([ref,row])=>[ref,String(row?.display_name??'未命名资产')]))
 const accepted=state.stage==='accepted'||state.stage==='activated'
 const plan=accepted&&state.deliveryId?ctx.cluskitDb.readTx(tx=>tx.prepare('SELECT state FROM serving_plans WHERE delivery_id=? AND target_ref=? ORDER BY updated_at DESC LIMIT 1').get(state.deliveryId!,q.targetRef)):undefined
 // An explicit hasServingMcp:false means no real serving adapter is attached;
 // never let a stale plan row masquerade as business online.
 const usePlan=plan&&opts.hasServingMcp!==false
 const spec=deliveryActionSpec(usePlan?{hasServingMcp:true,userSelectedServing:true,...plan!.state==='activated'?{remoteServiceState:'online' as const}:plan!.state==='review_required'?{remoteServiceState:'unknown' as const}:{}}:opts)
 const storedAssetState=String(assets.get(q.targetRef)?.lifecycle_state??'pending_delivery')
 // Without an attached serving adapter, a signed delivery enters normal
 // in-service asset monitoring while real serving_state remains unknown.
 const assetState=opts.hasServingMcp===false&&accepted&&storedAssetState==='pending_delivery'?'in_service':storedAssetState
 const serving_state:DeliveryServingState=opts.hasServingMcp===false?'unknown':spec.serving_state
 return {state,preview,facts:{name:names.get(q.targetRef)??'未命名资产',scope:q.scopeKind==='node'?'单节点':'POD 整组',stage:state.stage,assetState,
  // Signing is only an asset-ledger acceptance. Without a real serving MCP
  // probe the actual business service state stays unknown and is never faked.
  buttonLabel:spec.buttonLabel,serviceAdmission:spec.serviceAdmission,serviceState:spec.serviceState,serving_state,servingAvailable:spec.servingAvailable,allowOnlineToggle:spec.allowOnlineToggle,
  ...accepted?{receiptNote:spec.serviceState==='online'?'已完成资产交付验收并验证业务上线。':'已完成资产交付验收；'+spec.serviceAdmission+'。'}:{},
  members:preview.memberSnapshot.map(member=>({name:names.get(member.objectRef)??'未命名资产',kind:member.kind,objectRef:member.objectRef})),
  required:{passed:coverage.required.passed,total:coverage.required.total},planned:{passed:coverage.planned.passed,total:coverage.planned.total},
  blockers:preview.reasons.map(deliveryReason),validUntil:preview.validUntil??null}}
}
function deliveryReason(reason:string){
 if(/device.*coverage/u.test(reason))return '设备仍有必测覆盖缺项，不能用 CPU 测试替代。'
 if(/coverage|measurement|quality/u.test(reason))return '原受理范围或当前计划的实测依据仍未满足，请核对双覆盖与原件。'
 if(/hold|lock/u.test(reason))return '对象仍有未释放的执行或维护占用。'
 if(/expir|ttl/u.test(reason))return '验收证据已过有效期，需要重新取证。'
 if(/identity|physical|member|scope|topology/u.test(reason))return '对象身份、成员或拓扑需要重新核对。'
 if(/state|lifecycle/u.test(reason))return '对象尚未处于可签署交付的状态。'
 return '仍有交付条件未满足，请在任务详情核对当前依据。'
}
