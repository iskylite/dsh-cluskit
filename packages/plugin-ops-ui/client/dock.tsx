import type {AssistantActivityEvent} from '../src/trajectory-contract.ts'
import {EventSummary} from './assistant-trajectory.tsx'
import {TaskActivities} from './assistant-activities.tsx'
import type {AssistantPanel} from './assistant-panel.tsx'
import {useCallback,useSyncExternalStore,type ReactNode,type RefObject} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {PropsRenderFactories,PropsRenderSlots,PropsRuntime,SessionProviderComponent} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {ISessions} from '@deepseek-ai/dsh-api-session-controller/client'
import type {ConversationViewsProps,WorkspaceSelectedHandler} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {DockTarget} from '../src/dock-contract.ts'
import type {AssistantStore} from './model.ts'
import {assistantOnly,UiCallError,waitForProjection} from './model.ts'
import {DockChartPage,DockMatterPage,DockRevisionPage,DockTopologyPage,dockKinds,safeOutputPath,type DockBase,type DockCall,type DockKind} from './dock-pages.tsx'
import {DockTraceDetailPage} from './trace-detail-tab.tsx'
import {DockResourceLedgerPage,type LedgerFocusRequest} from './resource-ledger-tab.tsx'
import {DockWorkerProjectionPage} from './worker-projection-tab.tsx'
import {DockSkillEvalPage} from './skill-eval-tab.tsx'
import {DockFilesStagingPage} from './files-staging-tab.tsx'
import {referenceTask} from './assistant-composer.tsx'
import {canFollow,createFollowups,followupKey,type FollowupCall} from './dock-followup.tsx'
import {useDockFocus} from './card-review-pane.tsx'
import {formatWorkerPromptText} from './plain-labels.ts'
import './dock.css'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
 interface SessionReferenceSourceMap { cluskitWorker:unknown }
}
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
 interface SlotMap {
  'cluskit.worker.conversation':{kind:'single';scope:'session';inject:{openWorkspace:WorkspaceSelectedHandler}}
 }
}
function FixedWorkerChatView(props:ConversationViewsProps){
 return <>{props.renderSlot('conversation.session',{view:'chat'})}</>
}
function WorkerConversationPanel({renderFactorySlot,openWorkspace}:PropsRuntime<'cluskit.worker.conversation'>&PropsRenderFactories){
 return renderFactorySlot('conversation.content',{variant:'embedded',phase:'active',hero:false,onWorkspaceSelected:openWorkspace},{slots:{views:FixedWorkerChatView}})
}
type DockNavigation={intent:string}
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
 interface SidebarRightTabParamsMap {
  'cluskit-matter-detail':DockNavigation
  'cluskit-asset-topology':DockNavigation
  'cluskit-perf-chart':DockNavigation
  'cluskit-bench-revise':DockNavigation
  'cluskit-trace-detail':DockNavigation
  'cluskit-resource-ledger':DockNavigation
  'cluskit-worker-projection':DockNavigation
  'cluskit-skill-eval':DockNavigation
  'cluskit-files':DockNavigation
 }
}
const detailEvent='cluskit-ui:task-detail', openEvent='cluskit-ui:dock-open'
const locateEvent='cluskit-ui:task-locate'
const locateActivityEvent='cluskit-ui:trajectory-locate'
const ledgerFocusEvent='cluskit-ui:ledger-focus'
const kinds=Object.keys(dockKinds) as DockKind[]
const allTabTitles:Record<DockKind,string>={
 ...dockKinds,
 'cluskit-perf-chart':'性能图表',
 'cluskit-asset-topology':'资产拓扑',
 'cluskit-bench-revise':'基准修订',
}
const allKinds=Object.keys(allTabTitles) as DockKind[]
function portion(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=250&&!/[\u0000-\u001f\u007f]/u.test(value)}
function targetOf(params:unknown):DockTarget|null {
 if(!params||typeof params!=='object'||!('sessionId' in params)||!('taskId' in params)||!portion(params.sessionId)||!portion(params.taskId))return null
 return {sessionId:params.sessionId,taskId:params.taskId}
}
export function installDock(ctx:Context,store:AssistantStore,followupCall:FollowupCall,embedded?:AssistantPanel) {
 const followups=createFollowups(store,followupCall)
 const sidebar=ctx.sidebarRight,mounted=embedded?.mounted??sidebar.mounted
 const registry=ctx.sidebarRightTabs,slots=ctx.slots
 const sessions=ctx.get('sessions' as never) as unknown as ISessions|undefined
 const uiWorkspace=ctx.get('uiWorkspace' as never) as unknown as {openWorkspace?:WorkspaceSelectedHandler}|undefined
 const isWorkerProjectionSession=(id?:string)=>Boolean(id&&(id.startsWith('cluskit-worker-')||id.startsWith('subagent-')))
 ctx.effect(()=>slots.inject('cluskit.worker.conversation',()=>slots.register({name:'cluskit.worker.conversation'},WorkerConversationPanel)),'Cluskit: native Worker conversation panel')
 ctx.effect(()=>slots.inject('conversation.composer',()=>slots.register({
  name:'conversation.composer',
  priority:-5,
  select:owner=>isWorkerProjectionSession(owner.sessionId)&&owner.pendingInteraction?.kind!=='approval'?{sessionId:owner.sessionId}:null,
 },()=>null)),'Cluskit: suppress editable composer in Worker live projection')
 ctx.inject(['uiConversation'],scope=>{
  scope.effect(()=>scope.uiConversation.userText.register({
   id:'text.cluskit-worker-envelope',
   order:0,
   match(text,from){
    if(from!==0||!text.startsWith('{')||!text.includes('"readonly_worker"'))return undefined
    const display=formatWorkerPromptText(text)
    if(!display||display===text)return undefined
    return {id:'text',start:0,end:text.length,data:{text,display}}
   },
  }),'Cluskit: format Worker run JSON envelope in projection user bubble')
 })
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
  if(s.phase!=='ready'||!assistantOnly(s)||s.current!==mounted.getSnapshot()||
   !d||!portion(d.assistantId)||typeof d.bindingRevision!=='number'||!Number.isSafeInteger(d.bindingRevision)||d.bindingRevision<1||
   !Number.isSafeInteger(d.recovery.generation)||d.recovery.generation<0||typeof d.recovery.quarantined!=='boolean')return null
  return JSON.stringify([s.current,d.assistantId,d.bindingRevision,d.recovery.generation,d.recovery.quarantined])
 }
 let scope=identity()
 const targets=new Map<string,DockTarget>()
 const callIds=new Map<string,string>()
 // Activity selection is panel-local. Only the opaque navigation token is
 // persisted. A restored tab cannot reconstruct a task or an observation.
 type Choice={intent:string;event:AssistantActivityEvent|null}
 let choice:Choice|null=null
 const currentChoice=()=>scope!==null&&scope===identity()?choice:null
 let ledgerFocus:LedgerFocusRequest|null=null
 let ledgerFocusSeq=0
 const ledgerFocusObservers=new Set<()=>void>()
 const watchLedgerFocus=(fn:()=>void)=>{ledgerFocusObservers.add(fn);return ()=>{ledgerFocusObservers.delete(fn)}}
 const currentLedgerFocus=()=>ledgerFocus
 const publishLedgerFocus=(req:{objectRef?:string;query?:string})=>{
  const objectRef=typeof req.objectRef==='string'&&req.objectRef.trim()?req.objectRef.trim():undefined
  const query=typeof req.query==='string'&&req.query.trim()?req.query.trim():undefined
  if(!objectRef&&!query)return
  ledgerFocus={...(objectRef?{objectRef}:{}),...(query?{query}:{}),seq:++ledgerFocusSeq}
  for(const fn of ledgerFocusObservers)fn()
 }
 const observers=new Set<()=>void>()
 const watch=(fn:()=>void)=>{observers.add(fn);return ()=>{observers.delete(fn)}}
 const publish=(next:Choice|null)=>{
  if(choice)targets.delete(choice.intent)
  choice=next
  for(const fn of observers)fn()
 }
 const resolve=(params:unknown)=>{
  if(scope===null||scope!==identity()||!params||typeof params!=='object'||Array.isArray(params)||
   Object.keys(params).length!==1||!Object.hasOwn(params,'intent')||!('intent' in params)||typeof params.intent!=='string')return null
  return targets.get(params.intent)??null
 }
 ctx.effect(()=>{
  const invalidate=()=>{
   const current=identity()
   if(current!==scope){targets.clear();callIds.clear();scope=current;invoker=null;publish(null)}
  }
  const unbind=store.subscribe(invalidate),unmount=mounted.subscribe(invalidate)
  return ()=>{unbind();unmount();targets.clear();callIds.clear();scope=null}
 },'Cluskit: expire task navigation on scope change')
 const valid=(target:DockTarget)=>scope!==null&&identity()===scope&&target.sessionId===store.snapshot().current
 // A single timeline source return point, not one per internal tab switch.
 let invoker:{sessionId:string;element:WeakRef<HTMLElement>}|null=null
 const remember=(target:DockTarget)=>{
  const focused=document.activeElement
  if(focused instanceof HTMLElement&&!focused.closest('.cluskit-dock-body'))invoker={sessionId:target.sessionId,element:new WeakRef(focused)}
 }
 const open=(target:DockTarget,kind:DockKind,callId?:string)=>{
  if(!valid(target))return false
  // The controller is the pinned host's actual session-aware navigation API.
  let intent:string|undefined
  for(const [id,item] of targets)if(id!==choice?.intent&&item.taskId===target.taskId){intent=id;break}
  if(!intent){intent=crypto.randomUUID();targets.set(intent,target)}
  if(callId)callIds.set(intent,callId)
  else callIds.delete(intent)
  const params={intent}
  sidebar.openTabIn(target.sessionId as SessionId,kind,{params})
  return true
 }
 const bridge=(event:Event)=>{
  if(!(event instanceof CustomEvent))return
  const session=store.snapshot().current
  if(event.type===openEvent&&session&&identity()&&['cluskit-resource-ledger','cluskit-worker-projection','cluskit-skill-eval','cluskit-files'].includes(event.detail?.kind)&&!event.detail?.taskId){
   if(event.detail.kind==='cluskit-resource-ledger'&&typeof event.detail?.objectRef==='string'&&event.detail.objectRef.trim()){
    publishLedgerFocus({objectRef:event.detail.objectRef})
   }
   sidebar.openTabIn(session as SessionId,event.detail.kind)
   event.preventDefault()
   return
  }
  const kind=event.type===detailEvent?'cluskit-matter-detail':event.detail?.kind
  const rawDetail=event.detail&&typeof event.detail==='object'?{...event.detail,...(!event.detail.sessionId&&session?{sessionId:session}:{})}:event.detail
  const target=targetOf(rawDetail)
  if(!target||typeof kind!=='string'||!Object.hasOwn(allTabTitles,kind)||!valid(target))return
  remember(target)
  const callId=kind==='cluskit-trace-detail'&&typeof rawDetail?.callId==='string'&&portion(rawDetail.callId)?rawDetail.callId:undefined
  if(open(target,kind as DockKind,callId))event.preventDefault()
 }
 ctx.effect(()=>{
  const onLedgerFocus=(event:Event)=>{
   if(!(event instanceof CustomEvent)||!event.detail||typeof event.detail!=='object')return
   const d=event.detail as {sessionId?:string;objectRef?:string;query?:string}
   const session=store.snapshot().current
   if(d.sessionId&&session&&d.sessionId!==session)return
   publishLedgerFocus(d)
  }
  window.addEventListener(detailEvent,bridge);window.addEventListener(openEvent,bridge);window.addEventListener(ledgerFocusEvent,onLedgerFocus)
  return ()=>{window.removeEventListener(detailEvent,bridge);window.removeEventListener(openEvent,bridge);window.removeEventListener(ledgerFocusEvent,onLedgerFocus);invoker=null}
 },'Cluskit: native DockKit navigation')
 for(const kind of allKinds){
  ctx.effect(()=>registry.register({id:kind,kind,title:()=>allTabTitles[kind],keepMounted:false}),'Cluskit: right-side tab definition')
  function Body({useTabInfo,SessionProvider,renderSlot}:PropsRuntime<'sidebar.right.pane.tab'>&Partial<PropsRenderSlots<'cluskit.worker.conversation'>>){
   const {tab}=useTabInfo(),params=tab.navigation.params
   const source=invoker?.element
   const bound=useCallback(()=>!!resolve(params)&&invoker?.element===source,[params,source])
   const panel=useDockFocus(sidebar,tab,bound,source)
   const renderSidebarChat=renderSlot?()=>renderSlot('cluskit.worker.conversation',{}):undefined
   return <Content params={params} tab={tab} panel={panel} {...(SessionProvider?{SessionProvider}:{})} {...(renderSidebarChat?{renderSidebarChat}:{})}/>
  }
  type Tab=ReturnType<PropsRuntime<'sidebar.right.pane.tab'>['useTabInfo']>['tab']
  function Content({params,tab,panel,SessionProvider,renderSidebarChat}:{params:Tab['navigation']['params'];tab:Pick<Tab,'signal'|'visible'>&Partial<Pick<Tab,'actions'>>;panel?:RefObject<HTMLElement|null>;SessionProvider?:SessionProviderComponent|undefined;renderSidebarChat?:(()=>ReactNode)|undefined}){
   const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const session=useSyncExternalStore(mounted.subscribe,mounted.getSnapshot,mounted.getSnapshot)
   const selected=useSyncExternalStore(watch,currentChoice,currentChoice)
   const focusRequest=useSyncExternalStore(watchLedgerFocus,currentLedgerFocus,currentLedgerFocus)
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
   if(kind==='cluskit-matter-detail'&&params===undefined&&tab.visible&&assistantOnly(snapshot)&&session&&session===snapshot.current){
    const items=snapshot.data?.items??[]
    return <section className="cluskit-dock-body" aria-label="任务详情" data-cluskit-session-ui>
     {items.length?<TaskActivities items={items} sessionId={session} open={task=>open({sessionId:session,taskId:task.id},kind)} openProjection={taskId=>open({sessionId:session,taskId},'cluskit-worker-projection')}/>:<p role="status">暂无运维任务</p>}
    </section>
   }
   if(kind==='cluskit-trace-detail'&&assistantOnly(snapshot)&&session&&session===snapshot.current){
    if(!tab.visible||tab.signal.aborted)return null
    const activeEvent=selected&&(!params?.intent||params.intent===selected.intent)?selected.event:null
    const activeCallId=typeof params?.intent==='string'?callIds.get(params.intent):undefined
    return <section ref={panel} tabIndex={-1} aria-label="步骤详情" className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-session-ui>
     <DockTraceDetailPage
      event={activeEvent}
      sessionId={session}
      taskId={pending?.taskId??activeEvent?.taskId}
      callId={activeCallId}
      call={call}
      signal={tab.signal}
      onOpenTab={(targetKind,taskId)=>{
       const tid=taskId??pending?.taskId??activeEvent?.taskId
       if(tid)open({sessionId:session,taskId:tid},targetKind)
      }}
      onLocateTrajectory={(taskId,eventId)=>{
       window.dispatchEvent(new CustomEvent(locateActivityEvent,{detail:{sessionId:session,taskId,...eventId?{eventId}:{}}}))
      }}
     />
    </section>
   }
   const nativeChat=kind==='cluskit-worker-projection'&&SessionProvider&&renderSidebarChat&&sessions?{sessions,SessionProvider,renderConversation:renderSidebarChat}:undefined
   if(kind==='cluskit-worker-projection'&&!pending&&assistantOnly(snapshot)&&session&&session===snapshot.current&&tab.visible&&!tab.signal.aborted)
    return <section className="cluskit-dock-body is-worker-projection" data-cluskit-dock-tab={kind} data-cluskit-session-ui><DockWorkerProjectionPage b={{call,signal:tab.signal,target:{sessionId:session},quarantined:!!snapshot.data?.recovery.quarantined,openTask:(taskId,targetKind)=>open({sessionId:session,taskId},targetKind),resume:()=>!window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:session})),nativeChat}}/></section>
   if(kind==='cluskit-resource-ledger'&&assistantOnly(snapshot)&&session&&session===snapshot.current){
    if(!tab.visible||tab.signal.aborted)return null
    return <section ref={panel} tabIndex={-1} aria-label="资源台账" className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-session-ui>
     <DockResourceLedgerPage b={{call,signal:tab.signal,sessionId:session}} focusRequest={focusRequest} navigate={(taskId,page)=>open({sessionId:session,taskId},page)}/>
    </section>
   }
   if(kind==='cluskit-files'&&assistantOnly(snapshot)&&session&&session===snapshot.current){
    if(!tab.visible||tab.signal.aborted)return null
    return <section ref={panel} tabIndex={-1} aria-label="文件与暂存" className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-session-ui>
     <DockFilesStagingPage sessionId={session} call={call as never} onOpenTask={taskId=>open({sessionId:session,taskId},'cluskit-matter-detail')}/>
    </section>
   }
   if(kind==='cluskit-skill-eval'&&assistantOnly(snapshot)&&session&&session===snapshot.current){
    if(!tab.visible||tab.signal.aborted)return null
    return <section ref={panel} tabIndex={-1} aria-label="Skill 评测" className="cluskit-dock-body" data-cluskit-dock-tab={kind} data-cluskit-session-ui>
     <DockSkillEvalPage call={call} signal={tab.signal} sessionId={session} onOpenSettings={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'skills'},cancelable:true}))}/>
    </section>
   }
   if(kind==='cluskit-matter-detail'&&selected&&params?.intent===selected.intent&&
    assistantOnly(snapshot)&&session===snapshot.current&&!pending){
    if(!tab.visible||tab.signal.aborted)return null
    return <section ref={panel} tabIndex={-1} aria-label="事件详情" className="cluskit-dock-body" data-cluskit-session-ui>
     {selected.event?<EventSummary item={selected.event}/>:<p role="status">请选择结果</p>}
    </section>
   }
   // Untrusted, stale or restored tool params never authorize a detail request.
   if(!pending)return tab.visible&&!tab.signal.aborted&&assistantOnly(snapshot)&&session===snapshot.current?
    <p className="cluskit-dock-info" role="status">原详情已失效，请从当前任务重新打开。</p>:null
   if(!visible)return null
   const returnToConversation=(action:()=>boolean)=>{
    if(!live()||!action())return false
    if(embedded)window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:pending.sessionId}))
    return true
   }
   const task=snapshot.data?.items?.find(item=>item.id===pending.taskId)
   const scope=followupKey(snapshot,pending),canReference=canFollow(snapshot,task)
   const b:DockBase={fileActions:ctx.get('fileActions' as never) as unknown as DockBase['fileActions'],
    target:pending,call:scopedCall,assistantStore:store,signal:tab.signal,visible,quarantined:snapshot.data!.recovery.quarantined,
    open:targetKind=>{if(live()){if(tab.actions)tab.actions.openTab(targetKind,{params});else open(pending,targetKind)}},
    openTask:(taskId,targetKind)=>{if(live())open({sessionId:pending.sessionId,taskId},targetKind)},
    openFiles:tab.actions?path=>{
     if(!live()||!tab.actions)return
     // Pinned workspace-path's format scopes the resource to the Session.
     // This link starts from a validated relative outputs path, never a URL.
     if(safeOutputPath(path)){
      const resource='dsh-resource://file/session/'+[pending.sessionId,...path.split('/')].map(encodeURIComponent).join('/')
      try{tab.actions.openResource(resource);return}catch{/* Unsupported type: open the native file browser. */}
     }
     tab.actions.openTab('files')
    }:undefined,
    resume:task&&!snapshot.data!.recovery.quarantined?()=>returnToConversation(()=>referenceTask(pending.sessionId,pending.taskId)):undefined,
    canReference,reference:()=>{if(live()&&canReference)followups.open(scope)},locate:()=>returnToConversation(()=>!window.dispatchEvent(new CustomEvent(locateEvent,{detail:pending,cancelable:true}))),
    // Only the record this pane is actually showing may be located; a restored
    // tab carries no event, so the trajectory falls back to the task's last row.
    locateActivity:()=>{
     if(!live())return
     const event=selected&&params?.intent===selected.intent?selected.event:null
     window.dispatchEvent(new CustomEvent(locateActivityEvent,{detail:{sessionId:pending.sessionId,taskId:pending.taskId,...event?{eventId:event.id}:{}}}))
    },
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
   const baseProps=kind==='cluskit-worker-projection'?{...b,nativeChat}:b
   const Page=kind==='cluskit-matter-detail'?DockMatterPage:kind==='cluskit-asset-topology'?DockTopologyPage:kind==='cluskit-perf-chart'?DockChartPage:kind==='cluskit-worker-projection'?DockWorkerProjectionPage:DockRevisionPage
   return <section ref={panel} tabIndex={-1} aria-label={allTabTitles[kind]} className={`cluskit-dock-body${kind==='cluskit-worker-projection'?' is-worker-projection':''}`} data-cluskit-dock-tab={kind} data-cluskit-dock-task={pending.taskId} data-cluskit-session-ui>
    {kind!=='cluskit-matter-detail'&&kind!=='cluskit-worker-projection'&&<header className="cluskit-dock-heading"><h2>{allTabTitles[kind]}</h2><small>任务 {task?.code??('#'+pending.taskId.slice(-6))}</small></header>}
    {task&&canReference&&<followups.Editor key={scope} scope={scope} target={pending} task={task} valid={live}/>}
    <Page key={key} b={baseProps}/>
   </section>
  }
  function Title({useTabInfo}:PropsRuntime<'sidebar.right.pane.tab.title'>){
   const {tab}=useTabInfo(),target=resolve(tab.navigation.params)
   const selected=useSyncExternalStore(watch,currentChoice,currentChoice)
   const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const taskItem=target?snapshot.data?.items?.find(x=>x.id===target.taskId):undefined
   // An unlinked record opens the event pane, not a task detail. The label is
   // presentation only and still follows the resolved navigation token.
   const event=!target&&selected&&tab.navigation.params?.intent===selected.intent?selected.event:null
   const isGlobalTab=kind==='cluskit-resource-ledger'||kind==='cluskit-skill-eval'||kind==='cluskit-files'
   const title=kind==='cluskit-trace-detail'?'步骤详情':event?'步骤详情':allTabTitles[kind]
   const shortId=isGlobalTab?'':(taskItem?.code??(target?.taskId?target.taskId.slice(-6):''))
   const compactPrefix=kind==='cluskit-matter-detail'?'任务':kind==='cluskit-trace-detail'?'步骤':kind==='cluskit-worker-projection'?'投影':title
   const label=shortId?`${compactPrefix} ${shortId}`:title
   return <span title={!isGlobalTab&&target?title+' · '+(taskItem?.code?taskItem.code+' · ':'')+target.taskId:title}>{label}</span>
  }
  const workerTabChildren={'cluskit.worker.conversation':{kind:'single' as const,scope:'session' as const,inject:{openWorkspace:uiWorkspace?.openWorkspace??(async()=>{})}}}
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab',()=>slots.register({name:'sidebar.right.pane.tab',key:kind,...(kind==='cluskit-worker-projection'?{children:workerTabChildren}:{})},Body as any)),'Cluskit: right-side tab body')
  ctx.effect(()=>slots.inject('sidebar.right.pane.tab.title',()=>slots.register({name:'sidebar.right.pane.tab.title',key:kind},Title)),'Cluskit: right-side tab title')
 }
 return {
  show(sessionId:string,event:AssistantActivityEvent){
   if(scope===null||identity()!==scope||sessionId!==store.snapshot().current)return false
   const intent=crypto.randomUUID()
   const active=document.activeElement
   if(active instanceof HTMLElement)invoker={sessionId,element:new WeakRef(active)}
   if(event.taskId)targets.set(intent,{sessionId,taskId:event.taskId})
   publish({intent,event})
   sidebar.openTabIn(sessionId as SessionId,'cluskit-trace-detail',{params:{intent}})
   return true
  },
  clear(sessionId:string,id:string){
   if(choice&&id===choice.event?.id&&sessionId===store.snapshot().current)publish({intent:choice.intent,event:null})
  },
 }
}
