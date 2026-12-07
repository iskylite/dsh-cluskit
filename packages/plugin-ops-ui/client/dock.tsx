import {useCallback,useLayoutEffect,useSyncExternalStore} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {DockTarget} from '../src/dock-contract.ts'
import type {AssistantStore} from './model.ts'
import {assistantOnly,UiCallError,waitForProjection} from './model.ts'
import {DockChartPage,DockMatterPage,DockRevisionPage,DockTopologyPage,dockKinds,safeOutputPath,type DockBase,type DockCall,type DockKind} from './dock-pages.tsx'
import './dock.css'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
 interface SidebarRightTabParamsMap {
  'cluskit-matter-detail':DockTarget
  'cluskit-asset-topology':DockTarget
  'cluskit-perf-chart':DockTarget
  'cluskit-bench-revise':DockTarget
 }
}
const detailEvent='cluskit-ui:task-detail', openEvent='cluskit-ui:dock-open'
const referenceEvent='cluskit-ui:task-reference', locateEvent='cluskit-ui:task-locate'
const kinds=Object.keys(dockKinds) as DockKind[]
function portion(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=250&&!/[\u0000-\u001f\u007f]/u.test(value)}
function targetOf(params:unknown):DockTarget|null {
 if(!params||typeof params!=='object'||!('sessionId' in params)||!('taskId' in params)||!portion(params.sessionId)||!portion(params.taskId))return null
 return {sessionId:params.sessionId,taskId:params.taskId}
}
export function installDock(ctx:Context,store:AssistantStore) {
 const sidebar=ctx.sidebarRight
 const registry=ctx.sidebarRightTabs,slots=ctx.slots
 const call:DockCall=async<T,>(route:Parameters<DockCall>[0],request:object,signal?:AbortSignal):Promise<T>=>{
  const rpc=(ctx.get('connection') as unknown as ConnectionHandle).rpc
  const r=await rpc.call('/api',route,{args:{request}},signal)
  if(!r.ok)throw new UiCallError(typeof r.error.code==='string'?r.error.code:'dock_unavailable')
  return r.value as T
 }
 const valid=(target:DockTarget)=>{
  const snapshot=store.snapshot()
  return assistantOnly(snapshot)&&target.sessionId===snapshot.current&&sidebar.mounted.getSnapshot()===target.sessionId
 }
 // A single timeline source return point, not one per internal tab switch.
 let invoker:{sessionId:string;element:WeakRef<HTMLElement>}|null=null
 const remember=(target:DockTarget)=>{
  const focused=document.activeElement
  if(focused instanceof HTMLElement&&!focused.closest('.cluskit-dock-body'))invoker={sessionId:target.sessionId,element:new WeakRef(focused)}
 }
 const focusBack=(target:DockTarget)=>{
  const el=invoker?.sessionId===target.sessionId?invoker.element.deref():undefined
  if(el?.isConnected)requestAnimationFrame(()=>{if(el.isConnected&&valid(target))el.focus({preventScroll:true})})
 }
 const open=(target:DockTarget,kind:DockKind)=>{
  if(!valid(target))return false
  // The controller is the pinned host's actual session-aware navigation API.
  sidebar.openTabIn(target.sessionId as SessionId,kind,{params:target})
  return true
 }
 const bridge=(event:Event)=>{
  if(!(event instanceof CustomEvent))return
  const target=targetOf(event.detail)
  const kind=event.type===detailEvent?'cluskit-matter-detail':event.detail?.kind
  if(!target||typeof kind!=='string'||!Object.hasOwn(dockKinds,kind)||!valid(target))return
  remember(target)
  if(open(target,kind as DockKind))event.preventDefault()
 }
 ctx.effect(()=>{
  window.addEventListener(detailEvent,bridge);window.addEventListener(openEvent,bridge)
  return ()=>{window.removeEventListener(detailEvent,bridge);window.removeEventListener(openEvent,bridge);invoker=null}
 },'Cluskit: native DockKit navigation')
 for(const kind of kinds){
  ctx.effect(()=>registry.register({id:kind,kind,title:()=>dockKinds[kind],keepMounted:false}),'Cluskit: right-side tab definition')
  function Body({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab'>){
   const {tab}=useTabInfo(),pending=targetOf(tab.navigation.params)
   const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const session=useSyncExternalStore(sidebar.mounted.subscribe,sidebar.mounted.getSnapshot,sidebar.mounted.getSnapshot)
   const authorized=!!pending&&assistantOnly(snapshot)&&pending.sessionId===snapshot.current&&session===pending.sessionId
   const visible=authorized&&tab.visible&&!tab.signal.aborted
   const onEscape=useCallback((e:KeyboardEvent)=>{
    if(e.defaultPrevented||e.key!=='Escape'||e.isComposing||!visible||!pending)return
    const el=document.activeElement
    if(!(el instanceof HTMLElement)||!el.closest('[data-cluskit-dock-tab="'+kind+'"]')||el.closest('select,[role=listbox],[role=dialog]'))return
    e.preventDefault()
    sidebar.hide(tab.id);focusBack(pending)
   },[visible,pending?.sessionId,pending?.taskId,tab.id])
   useLayoutEffect(()=>{
    if(!visible||!pending)return
    document.addEventListener('keydown',onEscape)
    return ()=>{
     document.removeEventListener('keydown',onEscape)
     // Native Collapse may unmount the body before its next visibility render.
     // Do not interfere with ordinary session/action navigation or another tab.
     queueMicrotask(()=>{if(valid(pending)&&!sidebar.isExpanded())focusBack(pending)})
    }
   },[visible,onEscape,pending?.sessionId,pending?.taskId])
   // Untrusted, stale or restored tool params never authorize a detail request.
   if(!pending)return tab.visible&&assistantOnly(snapshot)&&session===snapshot.current?
    <p className="cluskit-dock-info">请从会话中重新打开事项。</p>:null
   if(!visible)return null
   const change=(name:string)=>{
    if(!valid(pending))return
    window.dispatchEvent(new CustomEvent(name,{detail:pending,cancelable:true}))
   }
   const b:DockBase={target:pending,call,signal:tab.signal,visible,quarantined:snapshot.data!.recovery.quarantined,
    open:targetKind=>{if(valid(pending))tab.actions.openTab(targetKind,{params:pending})},
    openFiles:path=>{
     if(!valid(pending))return
     // Pinned workspace-path's format scopes the resource to the Session.
     // This link starts from a validated relative outputs path, never a URL.
     if(safeOutputPath(path)){
      const resource='dsh-resource://file/session/'+[pending.sessionId,...path.split('/')].map(encodeURIComponent).join('/')
      try{tab.actions.openResource(resource);return}catch{/* Unsupported type: open the native file browser. */}
     }
     tab.actions.openTab('files')
    },
    reference:()=>change(referenceEvent),locate:()=>change(locateEvent),
    refreshScope:async signal=>{
     if(!valid(pending))return
     const before=store.snapshot()
     const applied=waitForProjection([store],()=>{
      const after=store.snapshot()
      return after!==before&&after.current===pending.sessionId&&after.phase==='ready'&&assistantOnly(after)
     },signal,3000,'assistant_projection_unavailable')
     store.refresh()
     await applied
    }}
   const key=pending.sessionId+'\u001f'+pending.taskId
   const Page=kind==='cluskit-matter-detail'?DockMatterPage:kind==='cluskit-asset-topology'?DockTopologyPage:kind==='cluskit-perf-chart'?DockChartPage:DockRevisionPage
   return <section aria-label={dockKinds[kind]} className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-dock-task={pending.taskId} data-cluskit-session-ui>
    {kind!=='cluskit-matter-detail'&&<header className="cluskit-dock-heading"><h2>{dockKinds[kind]}</h2><small>事项 #{pending.taskId}</small></header>}
    <Page key={key} b={b}/>
   </section>
  }
  function Title({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab.title'>){
   const {tab}=useTabInfo(),target=targetOf(tab.navigation.params)
   const title=dockKinds[kind]
   return <span title={target?title+' · '+target.taskId:title}>{title}</span>
  }
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab',()=>slots.register({name:'sidebar.right.pane.tab',key:kind},Body)),'Cluskit: right-side tab body')
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab.title',()=>slots.register({name:'sidebar.right.pane.tab.title',key:kind},Title)),'Cluskit: right-side tab title')
 }
}
