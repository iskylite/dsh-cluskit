import type {Context} from '@deepseek-ai/cordis'
import type {DeliveryPreview,DeliveryScopeKind,DeliveryState} from '@cluskit/plugin-cluskit-ops'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards'
import {deliveryServiceLabel} from './dock-contract.ts'

export interface DeliveryCardTarget {taskId:string;targetRef:string;scopeKind:DeliveryScopeKind}
export function readDeliveryCard(ctx:Context,q:DeliveryCardTarget,generation:number):{state:DeliveryState;preview:DeliveryPreview;facts:ActionCardFields}{
 const state=ctx.cluskitOps.delivery.read(q)
 const preview=ctx.cluskitOps.delivery.preview({...q,revision:state.revision,expectedGeneration:generation})
 const coverage=ctx.cluskitOps.coverage(q.taskId)
 const names=ctx.cluskitDb.readTx(d=>new Map([q.targetRef,...preview.memberSnapshot.map(member=>member.objectRef)].map(ref=>[ref,String(d.prepare('SELECT display_name FROM ops_assets WHERE object_ref=?').get(ref)?.display_name??'未命名资产') ])))
 return {state,preview,facts:{name:names.get(q.targetRef)??'未命名资产',scope:q.scopeKind==='node'?'单节点':'POD 整组',stage:state.stage,
  serviceAdmission:deliveryServiceLabel(state.stage),members:preview.memberSnapshot.map(member=>({name:names.get(member.objectRef)??'未命名资产',kind:member.kind,objectRef:member.objectRef})),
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
 return '仍有交付条件未满足，请在事项详情核对当前依据。'
}
