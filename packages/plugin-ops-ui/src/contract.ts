import type {PolicyState} from './policy.ts'
import type {TaskDisplayState} from '@cluskit/plugin-ops-store'
export const uiNamespace='cluskit.ui'
export interface TaskChild {
 id:string
 label:string
 status:string
 kind:'operation'|'subagent'
 remoteJobId?:string
 startedAt?:number
 endedAt?:number
}
export interface TaskItem {
 id:string
 code?:string
 title:string
 titleOrdinal?:number
 status:string
 accepted?:boolean
 reason:string
 controlIntent:'run'|'pause'|'stop'
 controlRevision:number
 revision:number
 anchorTurnId:string|null
 anchorMessageId?:string
 updatedAt:number
 progress?:{kind:'incident';step:number}|{kind:'benchmark';completed:number;total:number}
 onceResult?:import('./dock-discovery.ts').OnceResult
 discoveryStage?:'review'|'waiting'|'ready'|'settled'
 worker?:{state:string;summary:string}
 executionMode?:'worker'|'deterministic'
 displayState?:TaskDisplayState
 children:TaskChild[]
}
export interface UiState {
 assistantSessionId:string|null
 assistantId?:string
 bindingRevision?:number
 recovery:{quarantined:boolean;generation:number}
 pendingCount:number
 counts?:{accepted:number;running:number;pending:number}
 items?:TaskItem[]
 policy?:PolicyState
}
export interface FollowupInput {
 sessionId:string
 taskId:string
 requestKey:string
 expectedRevision:number
 expectedControlRevision:number
 content:string
 materialIds:string[]
}
export type ControlInput = {
 sessionId:string
 taskId:string
 expectedControlRevision:number
 reason:string
} & ({intent:'run'|'pause'} | {intent:'stop';expectedRevision:number;expectedBindingRevision:number;expectedGeneration:number})
export const fail=(name:string):never=>{throw Error(name)}
export function fields(value:unknown,...keys:string[]):Record<string,unknown>{
 if(typeof value!=='object'||value===null||Array.isArray(value)||![null,Object.prototype].includes(Object.getPrototypeOf(value))
  ||Object.keys(value).some(key=>!keys.includes(key)))return fail('invalid_ops_ui_request')
 return value as Record<string,unknown>
}
export function id(value:unknown):string{
 if(typeof value!=='string'||value.length<1||value.length>250||/[\x00-\x20\x7f]/u.test(value))return fail('invalid_ops_ui_request')
 return value
}
export function revision(value:unknown,min=1):number{
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min)return fail('invalid_ops_ui_request')
 return value
}
export function text(value:unknown,limit=10*1024):string{
 if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value,'utf8')>limit||value.includes('\0'))return fail('invalid_ops_ui_request')
 return value
}
