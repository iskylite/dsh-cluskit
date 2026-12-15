import type {AssistantPanel} from './assistant-panel.tsx'
import {useCallback,useSyncExternalStore,type RefObject} from 'react'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {Context} from '@deepseek-ai/cordis'
import type {PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {useDockFocus} from './card-review-pane.tsx'
import {reviewScope,type ReviewNavigation} from './card-review.ts'
import {AssistantRecoveryRequests,RecoveryDetails,type AssistantRecoveryCall} from './assistant-recovery.tsx'
import type {AssistantStore} from './model.ts'

const kind='cluskit-router-recovery',title='消息处理记录'
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
 interface SidebarRightTabParamsMap {'cluskit-router-recovery':ReviewNavigation}
}

type Target={intent:string;sessionId:string;scope:string;requests:AssistantRecoveryRequests;focusInputId?:string}

// This may be the first input: there need not be any Task yet. The host saves
// only a navigation nonce, never an owner grant, request or invented task ID.
export class RecoveryGate {
 private active:Target|null=null
 private readonly controls=new Map<string,AssistantRecoveryRequests>()
 constructor(private snapshot:AssistantStore['snapshot'],private mounted:()=>string|undefined,private call:AssistantRecoveryCall){}
 private scope(session:string){return reviewScope(this.snapshot(),this.mounted(),session)}
 outstanding=(scope:string)=>!!this.controls.get(scope)?.outstanding
 open(sessionId:string,scope:string,focusInputId?:string){
  if(this.scope(sessionId)!==scope)return null
  const requests=this.requestsFor(sessionId,scope)
  if(!requests)return null
  const intent=crypto.randomUUID()
  this.active={sessionId,scope,intent,requests,...focusInputId?{focusInputId}:{}}
  return {intent}
 }
 requestsFor(sessionId:string,scope:string){
  if(this.scope(sessionId)!==scope)return null
  const existing=this.controls.get(scope)
  if(existing)return existing
  const created=new AssistantRecoveryRequests(sessionId,this.call,preview=>{
   const data=this.snapshot().data
   return this.scope(sessionId)===scope&&(!preview||!!data&&preview.expectedGeneration===data.recovery.generation&&
    preview.expectedBindingRevision===data.bindingRevision&&preview.expectedPolicyRevision===data.policy?.revision)
  })
  this.controls.set(scope,created)
  return created
 }
 invalidate(){if(this.active&&this.scope(this.active.sessionId)!==this.active.scope)this.clear()}
 clear(){this.active=null}
 resolve(params:unknown):Target|null{
  const a=this.active
  return a&&params&&typeof params==='object'&&!Array.isArray(params)&&Object.keys(params).length===1&&
   Object.hasOwn(params,'intent')&&'intent' in params&&params.intent===a.intent&&this.scope(a.sessionId)===a.scope?a:null
 }
}

export function installRecoveryPane(ctx:Context,store:AssistantStore,call:AssistantRecoveryCall,embedded?:AssistantPanel){
 const sidebar=ctx.sidebarRight,tabs=ctx.sidebarRightTabs,slots=ctx.slots
 const mounted=embedded?.mounted??sidebar.mounted
 const gate=new RecoveryGate(store.snapshot,mounted.getSnapshot,call)
 let active=true,invoker:WeakRef<HTMLElement>|undefined
 ctx.effect(()=>tabs.register({id:kind,kind,title:()=>title,keepMounted:false}),'Cluskit: assistant recovery tab')
 ctx.effect(()=>{
  const invalidate=()=>gate.invalidate()
  const unbind=store.subscribe(invalidate),unmount=mounted.subscribe(invalidate)
  return ()=>{active=false;gate.clear();unmount();unbind()}
 },'Cluskit: expire recovery navigation on scope change')
 function Body({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab'>){
  const {tab}=useTabInfo()
  useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  useSyncExternalStore(mounted.subscribe,mounted.getSnapshot,mounted.getSnapshot)
  const params=tab.navigation.params,target=gate.resolve(params)
  const bound=useCallback(()=>active&&!!target&&gate.resolve(params)===target,[target])
  const panel=useDockFocus(sidebar,tab,bound,invoker)
  if(!tab.visible||tab.signal.aborted)return null
  return <Content panel={panel} signal={tab.signal} params={params}/>
 }
 function Content({signal,params,panel}:{signal:AbortSignal;params:unknown;panel?:RefObject<HTMLElement|null>}){
  useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  const target=gate.resolve(params)
  if(!target)return <p className="cluskit-dock-info" role="status">请从当前助手的消息下方重新打开。</p>
  return <section ref={panel} tabIndex={-1} className="cluskit-dock-body" aria-label={title} data-cluskit-dock-tab={kind} data-cluskit-session-ui>
   <RecoveryDetails key={target.intent} store={store} call={call} sessionId={target.sessionId} requests={target.requests}
    {...target.focusInputId?{focusInputId:target.focusInputId}:{}} live={()=>active&&!signal.aborted&&gate.resolve(params)===target}/>
  </section>
 }
 ctx.effect(()=>slots.inject('sidebar.right.pane.tab',()=>slots.register({name:'sidebar.right.pane.tab',key:kind},Body)),'Cluskit: assistant recovery body')
 ctx.effect(()=>slots.inject('sidebar.right.pane.tab.title',()=>slots.register({name:'sidebar.right.pane.tab.title',key:kind},()=><span>{title}</span>)),'Cluskit: assistant recovery title')
 return {mounted,outstanding:gate.outstanding,
  requests:(sessionId:string,scope:string)=>gate.requestsFor(sessionId,scope),
  open:(sessionId:string,scope:string,focusInputId?:string)=>{
   if(!active||tabs.get(kind)?.id!==kind)return false
   const params=gate.open(sessionId,scope,focusInputId)
   if(!params)return false
   invoker=document.activeElement instanceof HTMLElement?new WeakRef(document.activeElement):undefined
   if(embedded){sidebar.openTabIn(sessionId as SessionId,kind,{params});return true}
   try{sidebar.openTab(kind,{params});return true}
   catch{gate.clear();return false}
  }}
}
