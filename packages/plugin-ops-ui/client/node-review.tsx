import {ConfirmAction} from './ops-content-controls.tsx'
import type {DockAsset} from '../src/dock-contract.ts'

export interface NodeReviewProof {
 objectRef:string;displayName:string;expectedRevision:number;expectedTopologyRevision:number;expectedGeneration:number
 observationId:string;sampledAt:number;address:string;serial:string;evidenceRef:string
}
export function NodeReview({asset,proof,revision,topology,disabled,submit}:{
 asset:DockAsset;proof:NodeReviewProof|undefined;revision:number;topology:number;disabled:boolean;submit:(q:object)=>void
}){
 if(!proof||proof.objectRef!==asset.ref||proof.displayName!==asset.name||proof.expectedRevision!==revision||
    proof.expectedTopologyRevision!==topology||!/^node-review:[a-f0-9]{64}$/u.test(proof.evidenceRef))
  return <p className="cluskit-dock-info">当前不能复核。请核对单节点带内发现记录、资产占用和待处理故障，再重新打开详情。</p>
 const {objectRef,displayName,expectedRevision,expectedGeneration,expectedTopologyRevision,evidenceRef,address,serial,sampledAt}=proof
 const request={objectRef,targetState:'pending_debug',expectedRevision,expectedGeneration,expectedTopologyRevision,evidenceRef,
  reason:'本人核对单节点带内发现记录与整机身份，仅将台账转为待调试。'}
 return <ConfirmAction size="sm" variant="outline" disabled={disabled} confirmation={{
  key:JSON.stringify(request),title:'复核节点身份',confirmLabel:'确认转为待调试',
  description:displayName+' · '+address+' · 整机序列号 '+serial+'。带内观测：'+new Date(sampledAt).toLocaleString('zh-CN',{hour12:false})+
   '。请核对这是目标计算节点。此操作仅更新台账，不授予工具权限，也不启动巡检、调试或上线。若此前已单独授权首次配置核对，后台可在复核后按原授权读取版本。'
 }} onConfirm={()=>submit(request)}>复核节点身份</ConfirmAction>
}
