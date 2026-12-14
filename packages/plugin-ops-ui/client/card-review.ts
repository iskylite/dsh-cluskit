import type {ActionCardFields,ActionCardResult} from '@deepseek-ai/dsh-action-cards/types'
import type {CardAction,CardView} from '../src/cards-domains.ts'
import {assistantOnly,type Snapshot} from './model.ts'

export type CardReviewCall=<T>(method:'cardView'|'actCard',request:object,signal?:AbortSignal)=>Promise<T>
export type CardRef={sessionId:string;cardId:string;action:CardAction}
export type ReviewNavigation={intent:string}
export type CardReview={
 view:CardView
 uncertain:boolean
 act:(verb:string,payload?:ActionCardFields)=>Promise<ActionCardResult>
}
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=250&&!/[\x00-\x20\x7f]/u.test(v)
const refused:ActionCardResult={status:'refused',reason:'unavailable'}
const unknown:ActionCardResult={status:'unconfirmed',reason:'check_original_receipt'}

// A navigation hint, never a grant. A restored tab must be reopened from its
// native source. Owner checks and the signed proof stay on cardView/actCard.
export function reviewScope(snapshot:Snapshot,mounted:string|undefined,session:string){
 const data=snapshot.data
 if(!id(session)||mounted!==session||snapshot.current!==session||snapshot.phase!=='ready'||!assistantOnly(snapshot)||
  !data||!id(data.assistantId)||typeof data.bindingRevision!=='number'||!Number.isSafeInteger(data.bindingRevision)||data.bindingRevision<1||
  data.recovery.quarantined!==false||!Number.isSafeInteger(data.recovery.generation)||data.recovery.generation<0)return null
 return JSON.stringify([session,data.assistantId,data.bindingRevision,data.recovery.generation])
}

type Intent=CardRef&ReviewNavigation&{scope:string;key:string}
export class CardReviewLocks {
 readonly busy=new Set<string>()
 readonly uncertain=new Set<string>()
}
export class CardReviewGate {
 private current:Intent|null=null
 constructor(private snapshot:()=>Snapshot,private mounted:()=>string|undefined,private call:CardReviewCall,private locks=new CardReviewLocks()){}
 private scope(session:string){return reviewScope(this.snapshot(),this.mounted(),session)}
 open({sessionId,cardId,action}:CardRef):ReviewNavigation|null{
  const scope=this.scope(sessionId)
  if(!scope||!id(cardId)||!id(action))return null
  const intent=crypto.getRandomValues(new Uint32Array(4)).join('-')
  this.current={sessionId,cardId,action,intent,scope,key:JSON.stringify([scope,cardId])}
  return {intent}
 }
 clear(){this.current=null}
 invalidate(){if(this.current&&this.current.scope!==this.scope(this.current.sessionId))this.clear()}
 resolve(params:unknown):Readonly<Intent>|null{
  const ref=this.current
  if(!ref||!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).length!==1||
   !Object.hasOwn(params,'intent')||!('intent'in params)||params.intent!==ref.intent||this.scope(ref.sessionId)!==ref.scope)return null
  return ref
 }
 async read(params:unknown,signal:AbortSignal):Promise<CardReview|null>{
  const ref=this.resolve(params)
  if(!ref||signal.aborted)return null
  const {sessionId,cardId,action,key}=ref
  const live=()=>!signal.aborted&&this.resolve(params)===ref
  const read=async()=>{
   try{
    const view=await this.call<CardView|null>('cardView',{sessionId,cardId},signal)
    return live()&&view?.action===action&&Array.isArray(view.actions)?view:null
   }catch{return null}
  }
  const view=await read()
  if(!view)return null
  if(view.state==='settled'||view.state==='expired')this.locks.uncertain.delete(key)
  const uncertain=this.locks.uncertain.has(key)
  // Never derive permissions from display strings or the proposal's Markdown.
  const offered=view.state==='open'&&!uncertain&&!this.locks.busy.has(key)?
    view.actions.filter(verb=>!['dismiss','lock_and_start','activate_in_service'].includes(verb)):[]
  const reviewed=JSON.stringify(view)
  let consumed=false
  return {view:{...view,actions:[...offered]},uncertain,act:async(verb,payload)=>{
   if(consumed||!live()||!offered.includes(verb)||this.locks.busy.has(key)||this.locks.uncertain.has(key))return refused
   consumed=true
   this.locks.busy.add(key)
   try{
    const request={sessionId,cardId,verb,...payload?{payload:structuredClone(payload)}:{}}
    // Abort before sending on a changed phase, digest, targets, or tab. Do not
    // cancel an already submitted RPC on unmount or substitute another key.
    const fresh=await read()
    if(!live()||!fresh||!fresh.actions.includes(verb)||JSON.stringify(fresh)!==reviewed)return refused
    try{
     const result=await this.call<ActionCardResult>('actCard',request)
     if(result?.status==='refused'||result?.status==='accepted')return result
     if(result?.status==='settled'&&result.decision?.cardId===cardId&&result.decision.action===action)return result
    }catch{/* The owner may have committed before the reply was lost. */}
    this.locks.uncertain.add(key)
    return unknown
   }finally{this.locks.busy.delete(key)}
  }}
 }
}
