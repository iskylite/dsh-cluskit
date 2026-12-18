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
import {taskName,failedTask, AssistantStore, UiCallError, assistantOnly, watchDisplayRetirement, retryAssistantOpen, taskLabel, waitForProjection } from './model.ts'
import {installNewSessionNavigation} from './session-navigation.tsx'
import {installAssistantMenu} from './assistant-menu.ts'
import {installSettings} from './settings.tsx'
import {PolicyPicker} from './policy-picker.tsx'
import {HomeSuggestions,referenceTask,registerAssistantAssetTrigger,registerAssistantTaskTrigger,type AssistantDraft,type TaskTriggerRegistrar} from './assistant-composer.tsx'
import {toolEligibility,type ConnectionRow} from './settings-mcp-model.ts'
import {mountAssistantFrame,assistantTitle,type AssistantComposerEntry} from './assistant-frame.tsx'
import {AssistantPanel,AssistantRightbar} from './assistant-panel.tsx'
import {TaskCaption,TaskActivities} from './assistant-activities.tsx'
import {installDock} from './dock.tsx'
import {Button,IconFlatListOutlineRegular,IconChevronUpOutlineRegular,IconChevronDownOutlineRegular,IconAgentPresetOutlineRegular,IconChecklistOutlineRegular,IconChevronRightOutlineRegular,IconWarningTriangleOutlineRegular,StateDot,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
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
type Method=RelayMethod|'benchmarkDraftOptions'|'prepareBenchmarkDraft'|'previewConfiguredBenchmarkAction'|'reviewConfiguredBenchmarkAction'|'cancelAction'|'handoffActionReservation'|'assistantActions'|'adoptActionWork'|'previewAction'|'revokeActionWork'|'withdrawActionApproval'|'releaseActionReservation'|'state'|'openAssistant'|'stagePolicy'|'control'|'submitFollowup'|'admitAssistant'|'admitAssistantAttachments'|'retryAssistant'|'assistantTimeline'|'assistantStreams'|'assistantActivity'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt'|'handbackAssistantInput'|'runtimeTask'|'answerRuntimeQuestion'|'acceptRuntimeReport'|'rejectRuntimeReport'|'wakeRuntime'|'admitMaterial'|'recordFeedback'|'listFeedback'|'offerCard'|'cardView'|'dockChart'|'cardSources'|'actCard'|'ledgerNodes'|'listTaskFlows'|'pauseTaskFlow'|'resumeTaskFlow'|'cancelTaskFlow'|'activeUserWorksCount'|'getPermissionMode'|'setPermissionMode'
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
 const configured=policy&&(policy.mode==='deterministic_only'||(policy.mode==='single_model'?policy.worker:policy.router))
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
// The host TodoDock reads session.todos and hides empty lists. Reuse its UI
// primitives without duplicating the persisted task projection in the session.
const taskDots={green:'done',amber:'warning',blue:'ongoing',red:'error',gray:'idle'} as const
function TaskDock({store,locator}:Shared){
 const s=useData(store),[expand,setExpand]=useState(false),[message,setMessage]=useState<string|null>(null)
 const dock=useRef<HTMLElement>(null)
 const items=s.data?.items??[]
 const rows=items.filter(task=>!failedTask(task)&&!task.onceResult&&!(task.status==='completed'&&(task.accepted||task.reason==='accepted'))).map(task=>({task,badge:taskLabel(task)}))
 const done=rows.filter(row=>row.badge.tone==='green'&&!row.task.accepted).length
 const active=rows.filter(row=>row.badge.tone==='blue').length
 const pending=rows.filter(row=>row.badge.tone==='gray'&&row.task.status!=='cancelled'&&row.task.controlIntent!=='stop').length
 const progress=[done&&`${done} 已完成`,active&&`${active} 进行中`,pending&&`${pending} 待处理`]
 const extra=new Map<string,number>()
 for(const {task,badge} of rows){
  if(badge.tone==='amber'||badge.tone==='red'||(badge.tone==='gray'&&(task.status==='cancelled'||task.controlIntent==='stop'))){
   const label=badge.secondary??badge.text
   extra.set(label,(extra.get(label)??0)+1)
  }
 }
 const summaryText=[...progress,...Array.from(extra,([label,n])=>`${n} ${label}`)].filter(Boolean).join(' · ')
 useEffect(()=>{
  const locate=(event:Event)=>{
   const e=event as CustomEvent<{sessionId?:string;taskId?:string}>
   if(!assistantOnly(s)||e.detail?.sessionId!==s.current)return
   const task=items.find(t=>t.id===e.detail.taskId)
   if(!task)return
   setMessage(locator.locate(task,null)?null:'原始消息未在当前视图中。')
   event.preventDefault()
  }
  window.addEventListener('cluskit-ui:task-locate',locate)
  return ()=>window.removeEventListener('cluskit-ui:task-locate',locate)
 },[s,items,locator])
 if(!assistantOnly(s)||!rows.length||!s.current)return null
 const sessionId=s.current
 const details=(task:TaskItem)=>setMessage(openTaskDetail(task,sessionId)?null:'暂时无法打开右栏详情。')
 return <section ref={dock} aria-label="任务" className="cluskit-todo" data-expanded={expand} data-testid="cluskit-todo-panel" data-cluskit-session-ui>
  <Button size="sm" className="cluskit-todo-toggle" aria-expanded={expand} onClick={()=>setExpand(v=>!v)}>
   <span className="cluskit-todo-glyph" aria-hidden><IconChecklistOutlineRegular/></span>
   <span className="cluskit-todo-title">任务</span>
   <span className="cluskit-todo-progress">{summaryText}</span>
   <span className="cluskit-todo-glyph" aria-hidden>{expand?<IconChevronDownOutlineRegular/>:<IconChevronUpOutlineRegular/>}</span>
  </Button>
  {expand&&<ul className="cluskit-task-list">{rows.map(({task,badge})=>
   <li key={task.id} className="cluskit-task-row">
    <span className="cluskit-todo-glyph" role="img" aria-label={badge.text}><StateDot state={taskDots[badge.tone]}/></span>
    <Button size="sm" className="cluskit-task-name" title={taskName(task)} aria-label={'查看详情：'+taskName(task)} onClick={()=>details(task)}><TaskCaption task={task}/></Button>
    {badge.secondary&&<Tag tone="warning">{badge.secondary}</Tag>}
    <Button size="sm" className="cluskit-task-link" aria-label="引用续办" disabled={s.phase!=='ready'||s.data?.recovery.quarantined}
     onClick={()=>setMessage(referenceTask(sessionId,task.id)?null:'输入区暂不可用。')}>@ 续办</Button>
    <Button size="sm" className="cluskit-task-link" aria-label="定位原消息"
     onClick={()=>setMessage(locator.locate(task,dock.current)?null:'原始消息未在当前视图中。')}>定位</Button>
    <Button size="sm" className="cluskit-task-link cluskit-task-detail"
     onClick={()=>details(task)}>查看详情 ›</Button>
   </li>
  )}</ul>}
  {message&&<p role="status" className="cluskit-feedback">{message}</p>}
 </section>
}
function AssistantActivitiesSection({sessionId,store,call,dismissOverlay}:{sessionId:string;store:AssistantStore;call:Call;dismissOverlay:()=>void}){
 const s=useData(store)
 const [flows,setFlows]=useState<TaskFlowView[]>([])
 const loadFlows=useCallback(()=>{
  if(!sessionId)return
  void call<TaskFlowView[]>('listTaskFlows',{sessionId}).then(list=>{
   setFlows(Array.isArray(list)?list:[])
  }).catch(()=>{})
 },[call,sessionId])
 useEffect(()=>{
  if(store.snapshot().current===sessionId)store.refresh()
  loadFlows()
 },[sessionId,store,loadFlows])
 if(!assistantOnly(s)||s.current!==sessionId)return null
 const items=s.data?.items??[]
 if(!items.length&&!flows.length)return null
 return <TaskActivities items={items} flows={flows} sessionId={sessionId} open={task=>{
  if(!openTaskDetail(task,sessionId))return false
  dismissOverlay()
  return true
 }} openProjection={taskId=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId,taskId},cancelable:true}))
  dismissOverlay()
 }} onFlowAction={async(action,flowId)=>{
  const rpcMethod=action==='pause'?'pauseTaskFlow':action==='resume'?'resumeTaskFlow':'cancelTaskFlow'
  await call(rpcMethod,{flowId})
  loadFlows()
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
     <TaskDock {...shared}/>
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
  ({size}:PropsRuntime<'sidebar.panellist'>)=><span data-testid="cluskit-assistant-entry" className="cluskit-side-glyph"><IconAgentPresetOutlineRegular size={size}/></span>))
 slots.inject('sidebar.panellist.trailing',()=>slots.register({name:'sidebar.panellist.trailing',id:PANEL},
  ({wide}:PropsRuntime<'sidebar.panellist.trailing'>)=>{const count=useData(store).data?.pendingCount??0
   return count>0?<span className="cluskit-pending" data-wide={wide} aria-label={`${count} 项待确认`}>{wide?count:null}</span>:null}))
 slots.inject('main',()=>slots.register({name:'main',key:PANEL,
  children:{'cluskit.conversation':{kind:'single',scope:'session'},'cluskit.rightbar':{kind:'single',scope:'session'}},
 },(props:PropsRuntime<'main'>&PropsRenderSlots<'cluskit.conversation'|'cluskit.rightbar'>)=><Opening {...props} open={open} progress={{...recovery,store,call,configure:()=>goSettings('policy')}}/>))
 // The native toggle owns the activity lifecycle, glow, tooltip and accessible
 // name. Report a single uncounted signal; the section below owns the rows.
 const idle:readonly SessionPanelActivityItem[]=[]
 let cachedKey=''
 let cachedItems:readonly SessionPanelActivityItem[]=idle
 const activeItemsFor=(runningCount:number,pendingCount:number):readonly SessionPanelActivityItem[]=>{
  const totalRunning=Math.max(0,runningCount),totalPending=Math.max(0,pendingCount)
  if(totalRunning+totalPending===0)return idle
  const key=totalRunning+':'+totalPending
  if(key===cachedKey)return cachedItems
  const list:SessionPanelActivityItem[]=[]
  for(let i=0;i<totalRunning;i++)list.push({id:'task-run-'+i,text:'进行中',status:'running'})
  for(let i=0;i<totalPending;i++)list.push({id:'task-wait-'+i,text:'待确认',status:'attention'})
  cachedKey=key;cachedItems=list
  return list
 }
 ctx.effect(()=>ctx.sessionPanelActivities.register({
  id:'cluskit-activities',title:()=> '任务',order:20,
  observe:sessionId=>({subscribe:store.subscribe,getSnapshot:()=>{
   const s=store.snapshot()
   if(s.current!==sessionId||!assistantOnly(s))return idle
   const counts=s.data?.counts
   return activeItemsFor(counts?.running??0,counts?.pending??0)
  }}),
 }),'cluskit: assistant task indicator')
 slots.inject('cluskit.conversation.session.panel.activity.icon',()=>slots.register({
  name:'cluskit.conversation.session.panel.activity.icon',key:'cluskit-activities',
 },()=> <span className="cluskit-task-glyph"><IconFlatListOutlineRegular size={16}/><span className="cluskit-task-dot"/></span>))

 slots.inject('conversation.session.panel.section',()=>slots.register({
  name:'conversation.session.panel.section',id:'cluskit-activities',label:'任务',order:20,
 },({sessionId,dismissOverlay})=><AssistantActivitiesSection sessionId={sessionId} store={store} call={call} dismissOverlay={dismissOverlay}/>))
 slots.inject('conversation.session.panel.section.actions',()=>slots.register({
  name:'conversation.session.panel.section.actions',key:'cluskit-activities',
 },({sessionId})=>{
  const s=useData(store)
  if(!assistantOnly(s)||s.current!==sessionId||!s.data?.counts)return null
  const {running,pending}=s.data.counts
  return <span className="cluskit-activity-counts">{[running&&running+' 进行中',pending&&pending+' 待确认'].filter(Boolean).join(' · ')}</span>
 }))
}
export default {inject,apply}
