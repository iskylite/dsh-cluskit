import {useCallback,useEffect,useRef,useLayoutEffect,useState,useSyncExternalStore,type ComponentType} from 'react'
import {subscribeUiInvalidation} from './ui-invalidation.ts'
import type {AssistantPanel} from './assistant-panel.tsx'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {Context} from '@deepseek-ai/cordis'
import type {PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {Button} from '@deepseek-ai/dsh-client-ui-primitives'
import {CardReviewGate,type CardReviewLocks,type CardRef,type CardReview,type CardReviewCall,type ReviewNavigation} from './card-review.ts'
import type {AssistantStore} from './model.ts'

const kind='cluskit-card-review',title='卡片复核'
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
 interface SidebarRightTabParamsMap {'cluskit-card-review':ReviewNavigation}
}
export type CardReviewProps={source:CardRef;review:CardReview;refresh:(message?:string)=>void}
type ReaderProps={
 gate:CardReviewGate;source:CardRef;navigation:ReviewNavigation;signal:AbortSignal;Content:ComponentType<CardReviewProps>
}
function Reader({gate,source,navigation,signal,Content}:ReaderProps){
 const [review,set]=useState<CardReview|null>(),[version,reload]=useState(0)
 const [notice,feedback]=useState('')
 const refresh=(message='')=>{feedback(message);set(undefined);reload(v=>v+1)}
 useLayoutEffect(()=>{
  const controller=new AbortController()
  const active=AbortSignal.any([signal,controller.signal])
  void gate.read(navigation,active).then(v=>{if(!active.aborted)set(v)})
  return ()=>controller.abort()
 },[gate,navigation.intent,signal,version])
 useEffect(()=>subscribeUiInvalidation(()=>reload(v=>v+1),{sessionId:source.sessionId,domains:['all','discovery','configuration','benchmark','delivery','incident','general']}),[source.sessionId])
 if(review===undefined)return <p role="status">正在核验原卡片…</p>
 if(!review)return <p role="status">无法核对原卡片，请返回原卡片重新查看。</p>
 return <>
  {notice&&!review.uncertain&&<p role="status">{notice}</p>}
  {review.uncertain&&<p role="status">未收到明确结果，不会重复提交。
   <Button type="button" variant="outline" size="sm" onClick={()=>refresh()}>重新查询结果</Button></p>}
  <Content source={source} review={review} refresh={refresh}/>
 </>
}

// Own only the visible native tab, never the document or a portal dialog.
// Native navigation owns all other focus (including missing return points).
type Tab=ReturnType<PropsRuntime<'sidebar.right.pane.tab'>['useTabInfo']>['tab']
// Closing the last native tab aborts its signal and leaves an empty column
// until re-expansion. This alone does not revoke the source binding.
export function restoreDockOrigin(sidebar:Pick<Context['sidebarRight'],'active'|'isExpanded'>,tab:Pick<Tab,'id'|'signal'>,bound:()=>boolean,origin?:WeakRef<HTMLElement>){
 const el=origin?.deref()
 if(!el?.isConnected||document.activeElement!==document.body||sidebar.isExpanded()||!bound())return
 const front=sidebar.active()
 if(front?.id===tab.id||tab.signal.aborted&&front===undefined)el.focus({preventScroll:true})
}
export function useDockFocus(sidebar:Context['sidebarRight'],tab:Tab,bound:()=>boolean,origin?:WeakRef<HTMLElement>){
 const panel=useRef<HTMLElement>(null)
 useLayoutEffect(()=>{
  const root=panel.current
  if(!root||!tab.visible||!bound()||tab.signal.aborted)return
  const assistant=root.closest('[data-cluskit-panel-session]')
  const current=()=>!tab.signal.aborted&&bound()&&(assistant?tab.visible:sidebar.active()?.id===tab.id)
  // A collapsed host unhides its existing pane in a separate commit.
  const focus=()=>{
   const el=document.activeElement
   if(current()&&root.isConnected&&!root.contains(el)&&(el===origin?.deref()||el===document.body||
     sidebar.focusedTarget()?.tabId===tab.id&&el?.hasAttribute('data-dockkit-pane')))root.focus({preventScroll:true})
  }
  focus()
  const frame=requestAnimationFrame(focus)
  const escape=(event:KeyboardEvent)=>{
   if(event.defaultPrevented||event.isComposing||event.repeat||event.key!=='Escape'||!current())return
   const el=document.activeElement
   if(!(el instanceof HTMLElement)||!root.contains(el)||(!assistant&&sidebar.focusedTarget()?.tabId!==tab.id)||
    el.closest('select,[role=menu],[role=listbox],[role=dialog],[aria-haspopup][aria-expanded=true]'))return
   event.preventDefault()
   if(assistant){
    assistant.querySelector<HTMLButtonElement>('[data-sidebar-right-toggle]')?.click()
    origin?.deref()?.focus({preventScroll:true})
   }else sidebar.hide(tab.id)
  }
  root.addEventListener('keydown',escape)
  return ()=>{
   cancelAnimationFrame(frame)
   root.removeEventListener('keydown',escape)
   requestAnimationFrame(()=>{
    // A retained assistant tab is not the workspace's active sidebar tab.
    // Only return focus after native collapse, never during a tab change or
    // when the user has already moved to another control.
    if(!assistant){restoreDockOrigin(sidebar,tab,bound,origin);return}
    const source=origin?.deref()
    if(!source?.isConnected||!assistant.isConnected||!bound()||
       assistant.querySelector('[data-sidebar-right-open]'))return
    const focused=document.activeElement
    if(focused===document.body||focused===assistant.querySelector('[data-sidebar-right-toggle]'))
     source.focus({preventScroll:true})
   })
  }
 },[tab.id,tab.visible,tab.navigation.revision,tab.signal,bound,origin,sidebar])
 return panel
}

/** Private to the native card source. No guide, resource claim, URL or event
 * bridge; restoring sidebar layout alone cannot create a new review. */
export function installCardReviewPane(ctx:Context,store:AssistantStore,call:CardReviewCall,Content:ComponentType<CardReviewProps>,assistant?:AssistantPanel,
 options?:{locks:CardReviewLocks;visible?:(ref:CardRef)=>()=>void}){
 const sidebar=ctx.sidebarRight,tabs=ctx.sidebarRightTabs,slots=ctx.slots
 const mounted=assistant?.mounted??sidebar.mounted
 const gate=new CardReviewGate(store.snapshot,mounted.getSnapshot,call,options?.locks)
 let active=true,invoker:WeakRef<HTMLElement>|undefined
 ctx.effect(()=>tabs.register({id:kind,kind,title:()=>title,keepMounted:false}),'Cluskit: native card review')
 ctx.effect(()=>{
  const invalidate=()=>gate.invalidate()
  const unbind=store.subscribe(invalidate),unmount=mounted.subscribe(invalidate)
  return ()=>{active=false;gate.clear();unmount();unbind()}
 },'Cluskit: expire card navigation on scope change')
 function Body({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab'>){
  const {tab}=useTabInfo()
  useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  useSyncExternalStore(mounted.subscribe,mounted.getSnapshot,mounted.getSnapshot)
  const params=tab.navigation.params,target=gate.resolve(params)
  const bound=useCallback(()=>active&&!!target&&gate.resolve(params)===target,[target])
  const panel=useDockFocus(sidebar,tab,bound,invoker)
  useLayoutEffect(()=>{
   if(target&&tab.visible&&!tab.signal.aborted)return options?.visible?.(target)
  },[target,tab.visible,tab.signal])
  if(!tab.visible||tab.signal.aborted)return null
  if(!target)return <p className="cluskit-dock-info">请从原卡片重新打开。</p>
  const {sessionId,cardId,action,intent}=target
  return <section ref={panel} tabIndex={-1} className="cluskit-dock-body" aria-label={title} data-cluskit-dock-tab={kind} data-cluskit-session-ui data-review-card={cardId}>
   <Reader key={intent} source={{sessionId,cardId,action}} navigation={{intent}} gate={gate} signal={tab.signal} Content={Content}/>
  </section>
 }
 ctx.effect(()=>slots.inject('sidebar.right.pane.tab',()=>slots.register({name:'sidebar.right.pane.tab',key:kind},Body)),'Cluskit: card review body')
 ctx.effect(()=>slots.inject('sidebar.right.pane.tab.title',()=>slots.register({name:'sidebar.right.pane.tab.title',key:kind},()=><span>{title}</span>)),'Cluskit: card review title')
 return (ref:CardRef)=>{
  if(!active||tabs.get(kind)?.id!==kind)return false
  const params=gate.open(ref)
  if(!params)return false
  const el=typeof document==='undefined'?null:document.activeElement
  invoker=el&&el instanceof HTMLElement&&el.closest('[data-action-card]')?.getAttribute('data-action-card')===ref.cardId?new WeakRef(el):undefined
  try{
   if(assistant)sidebar.openTabIn(ref.sessionId as SessionId,kind,{params})
   else sidebar.openTab(kind,{params})
   return true
  }
  catch{gate.clear();return false}
 }
}
