import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRuntime, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {SessionPanelActivityItem} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { TaskFlowView } from '@cluskit/plugin-ops-store'
import type { TaskItem, UiState } from '../src/contract.ts'
import type { PolicyMode, PolicyState } from '../src/policy.ts'
import {AssistantStore, UiCallError, assistantOnly, watchDisplayRetirement, retryAssistantOpen, waitForProjection } from './model.ts'
import {installNewSessionNavigation} from './session-navigation.tsx'
import {installAssistantMenu} from './assistant-menu.ts'
import {installSettings} from './settings.tsx'
import {PolicyPicker} from './policy-picker.tsx'
import {HomeSuggestions,registerAssistantAssetTrigger,registerAssistantTaskTrigger,type AssistantDraft,type TaskTriggerRegistrar} from './assistant-composer.tsx'
import {toolEligibility,type ConnectionRow} from './settings-mcp-model.ts'
import {mountAssistantFrame,assistantTitle,type AssistantComposerEntry} from './assistant-frame.tsx'
import {AssistantPanel,AssistantRightbar,bridgeAssistantSidebarRight} from './assistant-panel.tsx'
import {buildSessionActivityItems,TaskActivityContent,TaskActivityItemActions} from './assistant-activities.tsx'
import {OverflowTooltipHost} from './overflow-tooltip.tsx'
import {installDock} from './dock.tsx'
import {Button,IconFlatListOutlineRegular,IconAgentPresetOutlineRegular,IconChevronRightOutlineRegular,IconWarningTriangleOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {installBusinessCards} from './biz-cards.tsx'
import {RelayControl,relayLink,type RelayMethod} from './relay.ts'
import {RelaySwitch} from './relay-switch.tsx'
import './style.css'
import {assistantRowKey,installNativeAssistantTimeline} from './assistant-timeline.ts'
import type {ConversationController,ComposerChainProps} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {MessageProgress,MessageProgressProvider} from './assistant-recovery.tsx'
import {installRecoveryPane} from './assistant-recovery-pane.tsx'
import {mountOpsPressure} from './context-pressure.tsx'

export const inject=['uiWorkspace','contextMenus','slots','connection','sessions','uiConversation','conversation','layout','sessionPanelActivities','actionCards','sidebarRight','sidebarRightTabs']
const PANEL='cluskit-assistant'
const DETAIL='cluskit-ui:task-detail'
const SETTINGS='cluskit-ui:settings'
type Open={sessionId:string}
type Method=RelayMethod|'benchmarkDraftOptions'|'prepareBenchmarkDraft'|'previewConfiguredBenchmarkAction'|'reviewConfiguredBenchmarkAction'|'cancelAction'|'handoffActionReservation'|'assistantActions'|'adoptActionWork'|'previewAction'|'revokeActionWork'|'withdrawActionApproval'|'releaseActionReservation'|'state'|'openAssistant'|'stagePolicy'|'control'|'submitFollowup'|'admitAssistant'|'admitAssistantAttachments'|'retryAssistant'|'assistantTimeline'|'assistantStreams'|'assistantActivity'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt'|'handbackAssistantInput'|'runtimeTask'|'runtimeQuestions'|'answerRuntimeQuestion'|'wakeRuntime'|'admitMaterial'|'recordFeedback'|'listFeedback'|'offerCard'|'cardView'|'dockChart'|'dockOverview'|'cardSources'|'actCard'|'ledgerNodes'|'listTaskFlows'|'pauseTaskFlow'|'resumeTaskFlow'|'cancelTaskFlow'|'activeUserWorksCount'|'getPermissionMode'|'setPermissionMode'
type OpenSection='policy'|'recovery'|'mcp'|'templates'|'skills'
type Call=<T>(method:Method,request:object,signal?:AbortSignal)=>Promise<T>
function callThrough(ctx:Context):Call{
 return async<T,>(method:Method,request:object,signal?:AbortSignal):Promise<T>=>{
  const connection=ctx.get('connection') as unknown as ConnectionHandle
  const namespace=method==='admitMaterial'||method==='recordFeedback'||method==='listFeedback'?'cluskit.rsi':'cluskit.ui'
  const res=await connection.rpc.call('/api',namespace+'/'+method,{args:{request}},signal)
  // The native RPC gateway wraps a rejected cursor as gateway/internal.
  // Restore only this known code on this read. Never expose arbitrary messages.
  if(!res.ok&&method==='assistantActivity'&&res.error.code==='gateway/internal'&&
    res.error.message==='assistant_activity_cursor_expired')throw new UiCallError('assistant_activity_cursor_expired')
  if(!res.ok)throw new UiCallError(typeof res.error.code==='string'?res.error.code:'workspace_unavailable')
  return res.value as T
 }
}
function feedback(value:unknown):string{
 const code=value instanceof Error?value.message:''
 if(/conflict|stale/.test(code))return '状态已更新，请核对后重试。'
 if(code.includes('quarantine'))return '当前处于恢复隔离期，暂不能执行这项操作。'
 return '目前无法完成此操作，请检查连接后重试。'
}
function goSettings(section:OpenSection){
 const jump=new CustomEvent(SETTINGS,{detail:{section},cancelable:true})
 if(!window.dispatchEvent(jump))return
 // A native-settings event is handled by M11 when that section is present.
 // Before that, activate the real settings launcher, including the native
 // account menu variant. Never fabricate another Settings shell.
 const labels=new Set(['Settings','设置','設定','Configuración','Paramètres','Einstellungen','Настройки','Configurações'])
 const direct=Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')).find(b=>labels.has(b.getAttribute('aria-label')??''))
 if(direct){direct.click();return}
 const menuLabels=new Set(['Account menu','账号菜单','アカウントメニュー','Menú de cuenta','Menu du compte','Kontomenü','Меню аккаунта','Menu da conta'])
 const trigger=Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')).find(b=>menuLabels.has(b.getAttribute('aria-label')??''))
 if(!trigger)return
 const activate=()=>{
  if(trigger.getAttribute('aria-expanded')!=='true')return
  const option=Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(b=>
   labels.has(b.getAttribute('aria-label')??'')||Array.from(b.querySelectorAll('span')).some(label=>labels.has(label.textContent?.trim()??'')))
  if(option){observer.disconnect();clearTimeout(timeout);option.click()}
 }
 const observer=new MutationObserver(activate),timeout=setTimeout(()=>observer.disconnect(),800)
 observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-expanded']})
 if(trigger.getAttribute('aria-expanded')!=='true')trigger.click()
 activate()
}
function createLocator(){
 let active:HTMLElement|null=null
 let timer:ReturnType<typeof setTimeout>|undefined
 const clear=()=>{
  if(timer!==undefined)clearTimeout(timer)
  active?.removeAttribute('data-cluskit-focus-turn')
  active=null;timer=undefined
 }
 const locate=(t:TaskItem,dock:HTMLElement|null):boolean=>{
  const host=dock?.closest('.cluskit-panel')??document.querySelector('.cluskit-panel')
  const panel=host?.querySelector('.cluskit-conversation')
  if(!panel)return false
  // A task points back to a message in the current assistant. Locating it
  // scrolls the host view; it does not switch sessions or reassign the task.
  // Session-level plugin rows have no turn. Use DSH's rendered node identity,
  // not a text search (duplicate content) or another panel's turn number.
  const native=t.anchorMessageId
   ?panel.querySelector<HTMLElement>(`[data-chat-flow-kind="user"][data-chat-node-key="${CSS.escape(assistantRowKey(t.anchorMessageId))}"]`)
   :t.anchorTurnId&&/^\d+$/.test(t.anchorTurnId)?panel.querySelector<HTMLElement>(`[data-chat-turn="${t.anchorTurnId}"]`):null
  if(!native)return false
  clear()
  active=native
  active.setAttribute('data-cluskit-focus-turn','')
  active.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  timer=setTimeout(clear,1400)
  return true
 }
 return {locate,clear}
}
function openTaskDetail(task:TaskItem,sessionId:string|null):boolean {
 return !window.dispatchEvent(new CustomEvent(DETAIL,{detail:{taskId:task.id,sessionId},cancelable:true}))
}
function useData(store:AssistantStore){return useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)}
type Shared={store:AssistantStore;call:Call;locator:ReturnType<typeof createLocator>}
function HomeHints({store,connection}:{store:AssistantStore;connection:ConnectionHandle}){
 const s=useData(store),[mcpCount,setMcpCount]=useState<number|null>(null),[assetCount,setAssetCount]=useState<number|null>(null)
 const policy=s.data?.policy?.effectiveNext
 const configured=policy&&(policy.mode==='single_model'?policy.worker:policy.router)
 useEffect(()=>{
  if(!assistantOnly(s)||s.phase!=='ready'||s.data?.recovery.quarantined)return
  let pending:AbortController|undefined
  const refresh=()=>{
   pending?.abort()
   const {signal}=pending=new AbortController()
   void connection.rpc.call('/api','cluskit.mcp/list',{args:{}},signal).then(result=>{
    if(signal.aborted)return
    const rows=result.ok?result.value as ConnectionRow[]:[]
    const usable=rows.filter(row=>row.tools.some(t=>t.authorized&&t.mode!=='manual_debug_only'&&toolEligibility(row,t).allowed))
    setMcpCount(usable.length)
   }).catch(()=>{if(!signal.aborted)setMcpCount(0)})
   if(s.current){
    void connection.rpc.call('/api','cluskit.ui/ledgerNodes',{args:{request:{sessionId:s.current}}},signal).then(result=>{
     if(signal.aborted)return
     const nodes=((result.ok?(result.value as {nodes?:{kind?:string}[]})?.nodes:undefined)??[]).filter(n=>n.kind==='node')
     setAssetCount(nodes.length)
    }).catch(()=>{if(!signal.aborted)setAssetCount(0)})
   }
  }
  refresh()
  window.addEventListener('cluskit-ui:settings-closed',refresh)
  return ()=>{pending?.abort();window.removeEventListener('cluskit-ui:settings-closed',refresh)}
 },[connection,s.current,s.phase,s.data?.recovery.quarantined])
 if(!assistantOnly(s)||s.data?.recovery.quarantined)return null
 const connected=mcpCount!==null&&mcpCount>0
 const openLedger=()=>{if(s.current)window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-resource-ledger',sessionId:s.current},cancelable:true}))}
 return <div className="cluskit-home-hints">
  {policy&&mcpCount!==null&&(configured&&connected?
   <>
    <span>已接入 {mcpCount} 个 MCP · {assetCount??0} 台资产</span>
    <span aria-hidden>|</span>
    <Button size="sm" variant="ghost" onClick={openLedger}>打开资源台账</Button>
    <span aria-hidden>|</span>
    <Button size="sm" variant="ghost" onClick={()=>goSettings('mcp')}>MCP 设置</Button>
   </>:
   <><span>首次使用？</span>
    {!configured&&<Button size="sm" variant="ghost" onClick={()=>goSettings('policy')}>配置模型策略</Button>}
    {!connected&&<Button size="sm" variant="ghost" onClick={()=>goSettings('mcp')}>MCP 设置</Button>}
    <span aria-hidden>|</span>
    <Button size="sm" variant="ghost" onClick={openLedger}>打开资源台账</Button>
   </>)}
 </div>
}
function Recovery({store}:Shared){
 const view=useData(store)
 if(!assistantOnly(view)||!view.data?.recovery.quarantined)return null
 return <div role="status" className="cluskit-recovery" data-testid="cluskit-recovery-banner" data-cluskit-session-ui>
   <IconWarningTriangleOutlineRegular size={16}/><span>恢复隔离中：仅可查看历史记录，已暂停新任务与定时巡检</span>
   <Button size="sm" className="cluskit-link" onClick={()=>goSettings('recovery')}>解除隔离<IconChevronRightOutlineRegular size={12}/></Button>
 </div>
}
function Policy({store,call}:Shared){
 const s=useData(store),[inflight,setInflight]=useState(false),[error,setError]=useState<string|null>(null)
 const writing=useRef(false)
 const active=assistantOnly(s)?s.data?.policy:undefined
 if(!active||s.current===null)return null
 const disabled=s.phase==='disconnected'||s.data?.recovery.quarantined===true
 const select=async(mode:PolicyMode)=>{
  if(disabled||writing.current||mode===active.effectiveNext.mode)return
  // Gate duplicate selections synchronously, before the pending state renders.
  writing.current=true;setInflight(true);setError(null)
  try{
   const receipt=await call<PolicyState>('stagePolicy',{sessionId:s.current,mode,expectedRevision:active.revision})
   store.policyReceipt(s,mode,receipt)
   store.refresh()
  }catch(e){setError(feedback(e));store.refresh()}finally{writing.current=false;setInflight(false)}
 }
 return <PolicyPicker state={active} disabled={disabled} pending={inflight}
  error={error} onDismissError={()=>setError(null)} onSelect={mode=>{void select(mode)}} onConfigure={()=>goSettings('policy')}/>
}
// Headless locate bridge without rendering a redundant TodoPanel above the composer.
function TaskLocateListener({store,locator}:Shared){
 const s=useData(store)
 const items=s.data?.items??[]
 useEffect(()=>{
  const locate=(event:Event)=>{
   const e=event as CustomEvent<{sessionId?:string;taskId?:string}>
   if(!assistantOnly(s)||e.detail?.sessionId!==s.current)return
   const task=items.find(t=>t.id===e.detail.taskId)
   if(!task)return
   locator.locate(task,null)
   event.preventDefault()
  }
  window.addEventListener('cluskit-ui:task-locate',locate)
  return ()=>window.removeEventListener('cluskit-ui:task-locate',locate)
 },[s,items,locator])
 return null
}
const EMPTY_FLOWS:TaskFlowView[]=[]
class FlowFeed {
 private flowsBySession=new Map<string,TaskFlowView[]>()
 private inflight=new Set<string>()
 private readonly listeners=new Set<()=>void>()
 constructor(private readonly call:Call){}
 snapshot=(sessionId:string):TaskFlowView[]=>this.flowsBySession.get(sessionId)??EMPTY_FLOWS
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener)}}
 refresh(sessionId:string){
  if(!sessionId||this.inflight.has(sessionId))return
  this.inflight.add(sessionId)
  void this.call<TaskFlowView[]>('listTaskFlows',{sessionId}).then(list=>{
   const next=Array.isArray(list)?list:[]
   const prev=this.flowsBySession.get(sessionId)
   if(prev&&JSON.stringify(prev)===JSON.stringify(next))return
   this.flowsBySession.set(sessionId,next)
   for(const listener of this.listeners)listener()
  }).catch(()=>{}).finally(()=>{this.inflight.delete(sessionId)})
 }
}
function useFlows(feed:FlowFeed,sessionId:string){
 const snap=useCallback(()=>feed.snapshot(sessionId),[feed,sessionId])
 return useSyncExternalStore(feed.subscribe,snap,snap)
}
function AssistantActivitySectionActions({sessionId,store}:{sessionId:string;store:AssistantStore}){
 const s=useData(store)
 const spanRef=useRef<HTMLSpanElement>(null)
 const didAutoExpandRef=useRef(false)
 const runningCount=s.current===sessionId&&assistantOnly(s)?(s.data?.counts?.running??0):0
 useEffect(()=>{
  if(didAutoExpandRef.current)return
  const section=spanRef.current?.closest('[data-session-panel-section="cluskit-activities"]')
  if(!section)return
  if(section.querySelector('[data-activity-row][data-expanded="true"]')){
   didAutoExpandRef.current=true
   return
  }
  const btn=section.querySelector<HTMLButtonElement>('[data-activity-row][data-activity-status="running"][data-expanded="false"] button[aria-expanded="false"]')
  if(btn){
   didAutoExpandRef.current=true
   btn.click()
  }
 },[sessionId,runningCount])
 if(!assistantOnly(s)||s.current!==sessionId||!s.data?.counts)return <span ref={spanRef} className="cluskit-activity-counts" hidden/>
 const {running,pending}=s.data.counts
 const text=[running&&running+' 进行中',pending&&pending+' 待处理'].filter(Boolean).join(' · ')
 return <span ref={spanRef} className="cluskit-activity-counts" hidden={!text}>{text}</span>
}
function AssistantActivitySlotScope({sessionId,itemId,store,feed,call,dismissOverlay,mode}:{
 sessionId:string;itemId:string;store:AssistantStore;feed:FlowFeed;call:Call;dismissOverlay?:()=>void;mode:'content'|'actions'
}){
 const s=useData(store)
 const flows=useFlows(feed,sessionId)
 if(!assistantOnly(s)||s.current!==sessionId)return null
 const items=s.data?.items??[]
 const openTask=(task:TaskItem)=>openTaskDetail(task,sessionId)
 const openProjection=(taskId:string)=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId,taskId},cancelable:true}))
 }
 if(mode==='actions'){
  return <TaskActivityItemActions itemId={itemId} items={items} flows={flows} openTask={openTask}
   openProjection={openProjection} dismissOverlay={dismissOverlay??(()=>{})}/>
 }
 return <TaskActivityContent itemId={itemId} items={items} flows={flows} openTask={openTask}
  openProjection={openProjection}
  onFlowAction={async(action,flowId)=>{
   const rpcMethod=action==='pause'?'pauseTaskFlow':action==='resume'?'resumeTaskFlow':'cancelTaskFlow'
   await call(rpcMethod,{flowId})
   feed.refresh(sessionId)
   store.refresh()
  }}
  onTaskAction={async(action,task)=>{
   const intent=action==='pause'?'pause':action==='resume'?'run':'stop'
   const reason=action==='pause'?'用户在活动面板暂停任务':action==='resume'?'用户在活动面板恢复任务':'用户在活动面板取消任务'
   await call('control',{sessionId,taskId:task.id,intent,expectedControlRevision:task.controlRevision,reason})
   feed.refresh(sessionId)
   store.refresh()
  }}/>
}
declare module '@deepseek-ai/dsh-api-session-controller/client' {
 interface SessionReferenceSourceMap { cluskitPanel:unknown }
}
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
 interface SlotMap {
  'cluskit.conversation':{kind:'single';scope:'session'}
  'cluskit.conversation.composer.bar':SlotMap['conversation.composer.bar']
  'cluskit.rightbar':SlotMap['rightbar.session']
  'cluskit.conversation.session.panel.activity.icon':SlotMap['conversation.session.panel.activity.icon']
  'cluskit.conversation.session.panel.section.actions':SlotMap['conversation.session.panel.section.actions']
  'cluskit.conversation.session.panel.activity.item.content':SlotMap['conversation.session.panel.activity.item.content']
  'cluskit.conversation.session.panel.activity.item.actions':SlotMap['conversation.session.panel.activity.item.actions']
  'cluskit.conversation.session.header.actions':SlotMap['conversation.session.header.actions']
 }
}
type OpeningProps=PropsRenderSlots<'cluskit.conversation'|'cluskit.rightbar'>&{
 useDocumentViewport:PropsRuntime<'main'>['useDocumentViewport']
 progress:Omit<Parameters<typeof MessageProgressProvider>[0],'sessionId'|'children'>
 open:(signal:AbortSignal,progress:(phase:'connect'|'opening')=>void)=>Promise<SessionReference>
}
function Opening({open,SessionProvider,renderSlot,useDocumentViewport,progress}:OpeningProps){
 const viewport=useDocumentViewport()
 const [reference,setReference]=useState<SessionReference>()
 const [error,setError]=useState<string|null>(null),[attempt,setAttempt]=useState(0),[phase,setPhase]=useState<'connect'|'opening'>('connect')
 useEffect(()=>{
  const control=new AbortController()
  setError(null);setPhase('connect');setReference(undefined)
  void open(control.signal,p=>{if(!control.signal.aborted)setPhase(p)}).then(ref=>{if(!control.signal.aborted)setReference(ref)}).catch((e:unknown)=>{
   if(control.signal.aborted)return
   const reason=e instanceof Error?e.message:'unknown'
   setError(reason==='assistant_connection_unavailable'?'后台连接尚未就绪，请稍候重试。':
    reason.includes('quarantine')?'当前处于恢复隔离期，请在「设置 → Cluskit 运维 → 备份与恢复」查看状态。':
    reason.includes('timeline')?'历史助手会话结构不匹配，请检查数据状态或重启 DSH。':
    '请检查模型与连接设置，或重启 DSH 后重试。')
  })
  return ()=>control.abort()
 },[open,attempt])
 if(reference)return <div className="cluskit-panel" data-testid="cluskit-panel">
  <SessionProvider session={reference}><MessageProgressProvider key={reference.sessionId} sessionId={reference.sessionId} {...progress}>
   <div className="cluskit-conversation">{renderSlot('cluskit.conversation',{})}</div>
   <AssistantRightbar reference={reference} renderSlot={renderSlot} viewportWidth={viewport.width}/>
  </MessageProgressProvider></SessionProvider>
 </div>
 return <div className="cluskit-opening" role="status">{error?
  <><p>未能打开运维助手：{error}</p><Button size="sm" onClick={()=>setAttempt(a=>a+1)}>重试</Button></>:
  phase==='connect'?'正在连接运维助手…':'正在打开运维助手…'}</div>
}
export function apply(ctx:Context){
 const slots=ctx.get('slots') as unknown as SlotRegistry
 const conversation=ctx.get('conversation') as unknown as ConversationController
 const drafts=new Map<SessionId,AssistantDraft>()
 const sessions=ctx.get('sessions') as unknown as ISessions
 const call=callThrough(ctx),store=new AssistantStore((session,signal)=>call<UiState>('state',session?{sessionId:session}:{},signal))
 const relay=new RelayControl(call,ticket=>window.location.assign(relayLink(window.location.origin,ticket)))
 // Persisted presentation records belong to their native Session, including
 // retired displays. Rendering them grants no assistant control capability.
 ctx.effect(()=>installNativeAssistantTimeline(ctx),'cluskit: native assistant record renderer')
 installSettings(ctx,store)
 installAssistantMenu(ctx,store,goSettings,call)
 installNewSessionNavigation(ctx,slots,sessions,store,()=>ctx.get('workspaces')?.list,PANEL)
 const details=new AssistantPanel()
 ctx.effect(()=>bridgeAssistantSidebarRight(
  ctx.sidebarRight,
  ()=>ctx.layout.panelInfo.getSnapshot().activePanelId===PANEL?details.mounted.getSnapshot():undefined,
 ),'cluskit: route sidebarRight actions to assistant panel')
 const activityDock=installDock(ctx,store,call,details)
 const recovery=installRecoveryPane(ctx,store,call,details)
 installBusinessCards(ctx,store,call,details)
 ctx.effect(()=>slots.inject('conversation.chat.user.before',()=>slots.register({
  name:'conversation.chat.user.before',priority:100,
  select:({source})=>source&&typeof source==='object'&&'kind' in source&&source.kind==='plugin:cluskit/assistant-output'&&
   'inputId' in source&&typeof source.inputId==='string'?source.inputId:null,
 },({matched})=><MessageProgress inputId={matched}/>)),'cluskit: progress below each assistant input')
 const locator=createLocator(),shared={store,call,locator}
 const assistantComposer:AssistantComposerEntry={
  select:({sessionId,pendingInteraction}:ComposerChainProps)=>
   !pendingInteraction&&sessionId&&ctx.layout.panelInfo.getSnapshot().activePanelId===PANEL&&
   store.snapshot().current===sessionId?sessionId:null,
  component:(({matched:sessionId,session,useConversation,renderSlot}:PropsRuntime<'conversation.composer'>&{matched:string}&PropsRenderSlots<'cluskit.conversation.composer.bar'>)=>{
   const active=useConversation(c=>c.activeTargets.size>0)
   const hero=Boolean(session?.blank&&!active&&!session.promptAttempted&&!session.running)
   return <HomeSuggestions.Provider value={hero?()=><HomeHints key={sessionId} store={store} connection={ctx.get('connection') as unknown as ConnectionHandle}/>:null}>
    <div className="cluskit-composer-stack" data-cluskit-session-ui>
     {hero&&<div className="cluskit-composer-heading"><IconAgentPresetOutlineRegular size={28}/>{assistantTitle}</div>}
     <Recovery {...shared}/>
     <TaskLocateListener {...shared}/>
     {renderSlot('cluskit.conversation.composer.bar',{variant:hero?'hero':'composer',occurrence:'main'})}
    </div>
   </HomeSuggestions.Provider>
  }) as AssistantComposerEntry['component'],
 }
 const reconcile=()=>{
  if(!assistantOnly(store.snapshot()))locator.clear()
 }
 const open=async(signal:AbortSignal,progress:(phase:'connect'|'opening')=>void)=>{
  const connection=ctx.get('connection') as unknown as ConnectionHandle
  const panel=new AbortController(),guard=AbortSignal.any([signal,panel.signal])
  // A late open must not reclaim the UI after the user has left this panel.
  const checkPanel=()=>{if(ctx.layout.panelInfo.getSnapshot().activePanelId!==PANEL)panel.abort()}
  const unwatch=ctx.layout.panelInfo.subscribe(checkPanel)
  checkPanel()
  const waitReady=async()=>{
   progress('connect')
   await waitForProjection([connection.generation,connection.state],
    ()=>connection.generation.getSnapshot()!==undefined&&connection.state.getSnapshot()==='connected',
    guard,12_000,'assistant_connection_unavailable')
   guard.throwIfAborted()
   return connection.generation.getSnapshot()!.id
  }
  try{
   const {sessionId}=await retryAssistantOpen({waitReady,currentGeneration:()=>connection.generation.getSnapshot()?.id,
    signal:guard,operation:()=>{progress('opening');return call<Open>('openAssistant',{},guard)}})
   guard.throwIfAborted()
   // The owner RPC can finish before the initial session catalog arrives
   // after a reload. DSH can retain only an identity it already knows.
   const id=sessionId as SessionId
   await waitForProjection([sessions.list],()=>sessions.list.getSnapshot().byId[id]!==undefined||!!sessions.binding(id),
    guard,12_000,'assistant_connection_unavailable')
   guard.throwIfAborted()
   // Retain a panel-local view. Opening a main Session would change DSH's
   // startup selection and the workspace used by its New Session action.
   const ref=sessions.retain(id,{source:'cluskitPanel',facets:{conversation:true},signal})
   let unbind:(()=>void)|undefined
   const release=()=>{
    unbind?.()
    if(store.snapshot().current===sessionId)store.select(null)
    ref.release()
   }
   signal.addEventListener('abort',release,{once:true})
   try{
    await ref.ready
    guard.throwIfAborted()
    const releaseFrame=mountAssistantFrame(slots,ctx.sidebarRight,call,store,activityDock,
     {drafts,store,conversation,call,policy:<Policy {...shared}/>,relay:<RelaySwitch control={relay}/>},
     assistantComposer)
    const releaseDetails=details.bind(ref)
    // A verified rebind retires only this display. Reveal its original
    // history in DSH's ordinary workspace, never another assistant's draft.
    const binding=ref.binding
    const stop=watchDisplayRetirement(store,id,()=>!guard.aborted&&
     ctx.layout.panelInfo.getSnapshot().activePanelId===PANEL&&details.mounted.getSnapshot()===id&&
     sessions.binding(id)===binding&&connection.state.getSnapshot()==='connected',
     ()=>ctx.uiWorkspace.openSession(id))
    unbind=()=>{stop();releaseDetails();releaseFrame()}
    store.opened(sessionId)
    store.select(sessionId)
    return ref
   }catch(e){
    if(!signal.aborted){signal.removeEventListener('abort',release);release()}
    throw e
   }
  }finally{unwatch()}
 }
 ctx.effect(()=>mountOpsPressure(slots,store),'cluskit: ops context pressure meter')
 ctx.effect(()=>store.subscribe(reconcile),'cluskit: scope-owned conversation mounts')
 ctx.inject(['inputTriggers' as never],scope=>{
  const triggers=(scope as unknown as {inputTriggers?:TaskTriggerRegistrar}).inputTriggers
  if(!triggers)return
  const offTask=registerAssistantTaskTrigger(triggers,store)
  const offAsset=registerAssistantAssetTrigger(triggers,store,call)
  return ()=>{offTask?.();offAsset?.()}
 })
 ctx.effect(()=>ctx.on('connection/reset',store.refresh),'cluskit: host session reset')
 ctx.effect(()=>()=>{
  locator.clear();store.close()
  drafts.clear()
 },'cluskit: release conversation data')
 store.select(null)
 slots.inject('sidebar.panellist',()=>slots.register({name:'sidebar.panellist',id:PANEL,order:-100,label:assistantTitle},
  ({size}:PropsRuntime<'sidebar.panellist'>)=><span data-testid="cluskit-assistant-entry" className="cluskit-side-glyph"><IconAgentPresetOutlineRegular size={size}/><OverflowTooltipHost/></span>))
 slots.inject('sidebar.panellist.trailing',()=>slots.register({name:'sidebar.panellist.trailing',id:PANEL},
  ({wide}:PropsRuntime<'sidebar.panellist.trailing'>)=>{const count=useData(store).data?.pendingCount??0
   return count>0?<span className="cluskit-pending" data-wide={wide} aria-label={`${count} 项待处理`}>{wide?count:null}</span>:null}))
 slots.inject('sidebar.panellist.actions',()=>slots.register({name:'sidebar.panellist.actions',id:'cluskit-pin-guard'},
  function CluskitPinGuard({entries,onPinnedChange}:PropsRuntime<'sidebar.panellist.actions'>){
   const unpinned=entries?.some(e=>e.id===PANEL&&!e.pinned)??false
   useEffect(()=>{
    if(unpinned)onPinnedChange?.(PANEL,true)
   },[unpinned,onPinnedChange])
   return null
  }))
 slots.inject('main',()=>slots.register({name:'main',key:PANEL,
  children:{'cluskit.conversation':{kind:'single',scope:'session'},'cluskit.rightbar':{kind:'single',scope:'session'}},
 },(props:PropsRuntime<'main'>&PropsRenderSlots<'cluskit.conversation'|'cluskit.rightbar'>)=><><Opening {...props} open={open} progress={{...recovery,store,call,configure:()=>goSettings('policy')}}/><OverflowTooltipHost/></>))
 // Reuse DSH native SessionPanel ActivitySection + SessionPanelToggle island.
 const idle:readonly SessionPanelActivityItem[]=[]
 const flowFeed=new FlowFeed(call)
 const onCancelFlow=async(sessionId:string,flowId:string):Promise<boolean>=>{
  try{
   await call('cancelTaskFlow',{flowId})
   flowFeed.refresh(sessionId)
   store.refresh()
   return true
  }catch{
   return false
  }
 }
 ctx.effect(()=>ctx.sessionPanelActivities.register({
  id:'cluskit-activities',title:()=>'任务',order:20,
  observe:sessionId=>{
   let lastData:UiState|null|undefined
   let lastFlows:TaskFlowView[]|undefined
   let cached:readonly SessionPanelActivityItem[]=idle
   const refreshIfNeeded=()=>{
    const s=store.snapshot()
    if(s.current===sessionId&&assistantOnly(s))flowFeed.refresh(sessionId)
   }
   return {
    getSnapshot:()=>{
     const s=store.snapshot()
     if(s.current!==sessionId||!assistantOnly(s))return idle
     const flows=flowFeed.snapshot(sessionId)
     if(s.data!==lastData||flows!==lastFlows){
      lastData=s.data
      lastFlows=flows
      cached=buildSessionActivityItems(s.data?.items??[],flows,{
       openTask:task=>{openTaskDetail(task,sessionId)},
       onCancelFlow:flowId=>onCancelFlow(sessionId,flowId),
      })
     }
     return cached
    },
    subscribe:listener=>{
     refreshIfNeeded()
     const offStore=store.subscribe(()=>{refreshIfNeeded();listener()})
     const offFlows=flowFeed.subscribe(listener)
     return ()=>{offStore();offFlows()}
    },
   }
  },
 }),'cluskit: native session-panel activities')
 slots.inject('cluskit.conversation.session.panel.activity.icon',()=>slots.register({
  name:'cluskit.conversation.session.panel.activity.icon',key:'cluskit-activities',
 },()=> <span className="cluskit-task-glyph"><IconFlatListOutlineRegular size={16}/><span className="cluskit-task-dot"/></span>))
 slots.inject('cluskit.conversation.session.panel.section.actions',()=>slots.register({
  name:'cluskit.conversation.session.panel.section.actions',key:'cluskit-activities',
 },({sessionId})=><AssistantActivitySectionActions sessionId={sessionId} store={store}/>))
 slots.inject('cluskit.conversation.session.panel.activity.item.content',()=>slots.register({
  name:'cluskit.conversation.session.panel.activity.item.content',key:'cluskit-activities',
 },({sessionId,itemId})=><AssistantActivitySlotScope sessionId={sessionId} itemId={itemId} store={store} feed={flowFeed} call={call} mode="content"/>))
 slots.inject('cluskit.conversation.session.panel.activity.item.actions',()=>slots.register({
  name:'cluskit.conversation.session.panel.activity.item.actions',key:'cluskit-activities',
 },({sessionId,itemId,dismissOverlay})=><AssistantActivitySlotScope sessionId={sessionId} itemId={itemId} store={store} feed={flowFeed} call={call} dismissOverlay={dismissOverlay} mode="actions"/>))
}
export default {inject,apply}
