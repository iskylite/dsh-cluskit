import {createHash} from 'node:crypto'
import type {ActionBindingRef,ActionJson,OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson,type McpPlan} from '@cluskit/plugin-ops-mcp'
import type {ServingReadPin,ServingReadParser} from './serving-probe.ts'
import type {acceptedServingBasisIn} from './pod-delivery.ts'
import type {IncidentRequalificationHandoff} from './incidents.ts'
export type ServingQualification=ReturnType<typeof acceptedServingBasisIn>
export interface ServingProfileInput {
 profileId:string;name:string;revision:number;onlineBinding:ActionBindingRef;offlineBinding?:ActionBindingRef;
 scheduler:{selection:McpPlan;revision:number;parser:'cluskit_serving_scheduler_v1'};
 probe:{selection:McpPlan;revision:number;parser:'cluskit_serving_probe_v1'};
 stabilityWindowMs:number;sampleIntervalMs:number;maxSampleAgeMs:number;compensation:'none'|'explicit_offline'
}
export interface ServingProfile extends Omit<ServingProfileInput,'scheduler'|'probe'> {scheduler:ServingReadPin;probe:ServingReadPin;digest:string}
export interface ServingPlanBody {version:1;qualification:ServingQualification;profile:ServingProfile;sourceSessionId:string;bindingRevision:number;nhcSource:unknown;incidentRecovery?:{handoffKey:string;proof:IncidentRequalificationHandoff};members:{objectRef:string;physicalKey:string;address:string}[]}
export interface ServingPrepareRequest {sessionId:string;scopeKind:'node'|'pod';targetRef:string;benchmarkTaskId:string;deliveryId:string;deliveryRevision:number;profileId:string;expectedBindingRevision:number;expectedGeneration:number;requestKey:string;incidentHandoffKey?:string}
export interface ServingMutation {sessionId:string;servingPlanId:string;expectedRevision:number;expectedControlRevision:number;expectedGeneration:number;requestKey:string}
export type ServingTx=Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export const servingJson=(value:unknown)=>canonicalMcpJson(value)
export const servingDigest=(value:unknown)=>createHash('sha256').update(servingJson(value)).digest('hex')
export function servingId(value:unknown):string {if(typeof value!=='string'||!/^[\w.:/@+-]{1,250}$/u.test(value))throw Error('invalid_serving_request');return value}
export function servingBody(row:Record<string,unknown>):ServingPlanBody{return JSON.parse(String(row.plan_json)) as ServingPlanBody}
export const asActionJson=(value:unknown)=>JSON.parse(JSON.stringify(value)) as ActionJson
