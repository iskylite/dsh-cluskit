import {useCallback,useSyncExternalStore} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {DockTarget} from '../src/dock-contract.ts'
import type {AssistantStore} from './model.ts'
import {assistantOnly,UiCallError,waitForProjection} from './model.ts'
import {DockChartPage,DockMatterPage,DockRevisionPage,DockTopologyPage,dockKinds,safeOutputPath,type DockBase,type DockCall,type DockKind} from './dock-pages.tsx'
import {canFollow,createFollowups,followupKey,type FollowupCall} from './dock-followup.tsx'
import {useDockFocus} from './card-review-pane.tsx'
import './dock.css'

type DockNavigation={intent:string}
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
 interface SidebarRightTabParamsMap {
  'cluskit-matter-detail':DockNavigation
  'cluskit-asset-topology':DockNavigation
  'cluskit-perf-chart':DockNavigation
  'cluskit-bench-revise':DockNavigation
 }
}
const detailEvent='cluskit-ui:task-detail', openEvent='cluskit-ui:dock-open'
const locateEvent='cluskit-ui:task-locate'
const kinds=Object.keys(dockKinds) as DockKind[]
function portion(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=250&&!/[\u0000-\u001f\u007f]/u.test(value)}
function targetOf(params:unknown):DockTarget|null {
 if(!params||typeof params!=='object'||!('sessionId' in params)||!('taskId' in params)||!portion(params.sessionId)||!portion(params.taskId))return null
 return {sessionId:params.sessionId,taskId:params.taskId}
}
export function installDock(ctx:Context,store:AssistantStore,followupCall:FollowupCall) {
 const followups=createFollowups(store,followupCall)
 const sidebar=ctx.sidebarRight
 const registry=ctx.sidebarRightTabs,slots=ctx.slots
 const call:DockCall=async<T,>(route:Parameters<DockCall>[0],request:object,signal?:AbortSignal):Promise<T>=>{
  const rpc=(ctx.get('connection') as unknown as ConnectionHandle).rpc
  const r=await rpc.call('/api',route,{args:{request}},signal)
  if(!r.ok)throw new UiCallError(typeof r.error.code==='string'?r.error.code:'dock_unavailable')
  return r.value as T
 }
 // Saved sidebar state is not a permission to rebind a historical pane.
 // Pin only a navigation hint. The owner's normal checks still apply, and
 // recovery quarantine permits fresh, restricted reconciliation views.
 const identity=()=>{
  const s=store.snapshot(),d=s.data
  if(s.phase!=='ready'||!assistantOnly(s)||s.current!==sidebar.mounted.getSnapshot()||
   !d||!portion(d.assistantId)||typeof d.bindingRevision!=='number'||!Number.isSafeInteger(d.bindingRevision)||d.bindingRevision<1||
   !Number.isSafeInteger(d.recovery.generation)||d.recovery.generation<0||typeof d.recovery.quarantined!=='boolean')return null
  return JSON.stringify([s.current,d.assistantId,d.bindingRevision,d.recovery.generation,d.recovery.quarantined])
 }
 let scope=identity()
 const targets=new Map<string,DockTarget>()
 const resolve=(params:unknown)=>{
  if(scope===null||scope!==identity()||!params||typeof params!=='object'||Array.isArray(params)||
   Object.keys(params).length!==1||!Object.hasOwn(params,'intent')||!('intent' in params)||typeof params.intent!=='string')return null
  return targets.get(params.intent)??null
 }
 ctx.effect(()=>{
  const invalidate=()=>{
   const current=identity()
   if(current!==scope){targets.clear();scope=current;invoker=null}
  }
  const unbind=store.subscribe(invalidate),unmount=sidebar.mounted.subscribe(invalidate)
  return ()=>{unbind();unmount();targets.clear();scope=null}
 },'Cluskit: expire task navigation on scope change')
 const valid=(target:DockTarget)=>scope!==null&&identity()===scope&&target.sessionId===store.snapshot().current
 // A single timeline source return point, not one per internal tab switch.
 let invoker:{sessionId:string;element:WeakRef<HTMLElement>}|null=null
 const remember=(target:DockTarget)=>{
  const focused=document.activeElement
  if(focused instanceof HTMLElement&&!focused.closest('.cluskit-dock-body'))invoker={sessionId:target.sessionId,element:new WeakRef(focused)}
 }
 const open=(target:DockTarget,kind:DockKind)=>{
  if(!valid(target))return false
  // The controller is the pinned host's actual session-aware navigation API.
  let intent:string|undefined
  for(const [id,item] of targets)if(item.taskId===target.taskId){intent=id;break}
  if(!intent){intent=crypto.randomUUID();targets.set(intent,target)}
  sidebar.openTabIn(target.sessionId as SessionId,kind,{params:{intent}})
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
   const {tab}=useTabInfo(),params=tab.navigation.params
   const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const session=useSyncExternalStore(sidebar.mounted.subscribe,sidebar.mounted.getSnapshot,sidebar.mounted.getSnapshot)
   const pending=resolve(params)
   const live=useCallback(()=>!!pending&&!tab.signal.aborted&&resolve(params)===pending,[pending,tab.signal])
   const scopedCall=useCallback<DockCall>(async<T,>(route:Parameters<DockCall>[0],request:object,signal?:AbortSignal)=>{
    if(!live()||signal?.aborted)throw new UiCallError('dock_scope_changed')
    const value=await call<T>(route,request,signal)
    if(!live()||signal?.aborted)throw new UiCallError('dock_scope_changed')
    return value
   },[live])
   const authorized=!!pending&&assistantOnly(snapshot)&&pending.sessionId===snapshot.current&&session===pending.sessionId
   const visible=authorized&&tab.visible&&!tab.signal.aborted
   const source=invoker?.sessionId===pending?.sessionId?invoker?.element:undefined
   const bound=useCallback(()=>!!pending&&resolve(params)===pending&&invoker?.element===source,[pending,source])
   const panel=useDockFocus(sidebar,tab,bound,source)
   // Untrusted, stale or restored tool params never authorize a detail request.
   if(!pending)return tab.visible&&!tab.signal.aborted&&assistantOnly(snapshot)&&session===snapshot.current?
    <p className="cluskit-dock-info" role="status">原详情已失效，请从当前任务重新打开。</p>:null
   if(!visible)return null
   const change=(name:string)=>{
    if(!live())return
    window.dispatchEvent(new CustomEvent(name,{detail:pending,cancelable:true}))
   }
   const task=snapshot.data?.items?.find(item=>item.id===pending.taskId)
   const scope=followupKey(snapshot,pending),canReference=canFollow(snapshot,task)
   const b:DockBase={fileActions:ctx.get('fileActions' as never) as unknown as DockBase['fileActions'],
    target:pending,call:scopedCall,assistantStore:store,signal:tab.signal,visible,quarantined:snapshot.data!.recovery.quarantined,
    open:targetKind=>{if(live())tab.actions.openTab(targetKind,{params})},
    openFiles:path=>{
     if(!live())return
     // Pinned workspace-path's format scopes the resource to the Session.
     // This link starts from a validated relative outputs path, never a URL.
     if(safeOutputPath(path)){
      const resource='dsh-resource://file/session/'+[pending.sessionId,...path.split('/')].map(encodeURIComponent).join('/')
      try{tab.actions.openResource(resource);return}catch{/* Unsupported type: open the native file browser. */}
     }
     tab.actions.openTab('files')
    },
    canReference,reference:()=>{if(live()&&canReference)followups.open(scope)},locate:()=>change(locateEvent),
    refreshScope:async signal=>{
     if(!live())return
     const before=store.snapshot()
     const applied=waitForProjection([store],()=>{
      const after=store.snapshot()
      return after!==before&&live()
     },signal,3000,'assistant_projection_unavailable')
     store.refresh()
     await applied
    }}
   const key=params?.intent
   const Page=kind==='cluskit-matter-detail'?DockMatterPage:kind==='cluskit-asset-topology'?DockTopologyPage:kind==='cluskit-perf-chart'?DockChartPage:DockRevisionPage
   return <section ref={panel} tabIndex={-1} aria-label={dockKinds[kind]} className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-dock-task={pending.taskId} data-cluskit-session-ui>
    {kind!=='cluskit-matter-detail'&&<header className="cluskit-dock-heading"><h2>{dockKinds[kind]}</h2><small>事项 #{pending.taskId}</small></header>}
    {task&&canReference&&<followups.Editor key={scope} scope={scope} target={pending} task={task} valid={live}/>}
    <Page key={key} b={b}/>
   </section>
  }
  function Title({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab.title'>){
   const {tab}=useTabInfo(),target=resolve(tab.navigation.params)
   const title=dockKinds[kind]
   return <span title={target?title+' · '+target.taskId:title}>{title}</span>
  }
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab',()=>slots.register({name:'sidebar.right.pane.tab',key:kind},Body)),'Cluskit: right-side tab body')
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab.title',()=>slots.register({name:'sidebar.right.pane.tab.title',key:kind},Title)),'Cluskit: right-side tab title')
 }
}
