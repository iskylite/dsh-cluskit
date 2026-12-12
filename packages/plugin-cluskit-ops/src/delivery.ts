import type {OpsStore} from '@cluskit/plugin-ops-store'
import {acceptScopedDelivery,previewScopedDelivery,readScopedDelivery} from './pod-delivery.ts'

export type DeliveryScopeKind='node'|'pod'
export interface DeliveryPreviewRequest{targetRef:string;scopeKind:DeliveryScopeKind;taskId:string;revision:number;expectedGeneration?:number}
export interface DeliveryAcceptRequest extends DeliveryPreviewRequest{requestKey:string;previewDigest:string}
export interface DeliveryReadRequest{targetRef:string;scopeKind:DeliveryScopeKind;taskId:string}
export interface DeliveryMember{objectRef:string;kind:string;physicalKey:string|null}
export interface DeliveryPreview{
 targetRef:string;scopeKind:DeliveryScopeKind;taskId:string;revision:number;generation:number;
 memberSnapshot:DeliveryMember[];targetDigest:string;basisDigest:string;validUntil:number|null;
 ready:boolean;reasons:string[];previewDigest:string;serving:'unknown'
}
export interface DeliveryReceipt{
 deliveryId:string;targetRef:string;scopeKind:DeliveryScopeKind;taskId:string;stage:'accepted';
 revision:number;acceptanceId:string;validUntil:number;serving:'unknown'
}
export interface DeliveryState{
 targetRef:string;scopeKind:DeliveryScopeKind;taskId:string;revision:number;
 stage:'not_accepted'|'accepted'|'activated'|'review_required';
 deliveryId?:string;acceptanceId?:string;validUntil?:number;serving:'unknown'
}
/** Owner signs the current asset delivery basis. This service cannot activate
 * scheduling or traffic and does not create a second execution consumer. */
export class DeliveryService{
 constructor(readonly store:Pick<OpsStore,'readTx'|'writeTx'>,readonly now=Date.now){}
 preview(q:DeliveryPreviewRequest):DeliveryPreview{return previewScopedDelivery(this.store,q,this.now())}
 accept(q:DeliveryAcceptRequest):DeliveryReceipt{return acceptScopedDelivery(this.store,q,this.now())}
 read(q:DeliveryReadRequest):DeliveryState{return readScopedDelivery(this.store,q)}
}
