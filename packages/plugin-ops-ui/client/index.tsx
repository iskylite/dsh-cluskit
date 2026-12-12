import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { TaskItem, UiState } from '../src/contract.ts'
import type { PolicyMode, PolicyState } from '../src/policy.ts'
import { AssistantStore, UiCallError, assistantOnly, childLabel, counts, islandStatus, retryAssistantOpen, taskLabel, waitForProjection } from './model.ts'
import {installSettings,installUnavailableSettings} from './settings.tsx'
import {PolicyPicker} from './policy-picker.tsx'
import {mountOpsTurnError} from './ops-error-view.tsx'
import {mountOpsPressure} from './context-pressure.tsx'
import {assistantHeroRules,installNewSessionNavigation,type WorkspaceList} from './session-navigation.tsx'
import {installNextWordmark} from './next-wordmark.tsx'
import {installDock} from './dock.tsx'
import {Button,DisclosureRow,IconAgentPresetOutlineRegular,IconChecklistOutlineRegular,IconChevronRightOutlineRegular,IconWarningTriangleOutlineRegular,StateDot,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {installBusinessCards} from './biz-cards.tsx'
import './style.css'
import {installNativeAssistantTimeline} from './assistant-timeline.ts'
import {installNativeAssistantComposer,supportsNativeSubmission} from './native-assistant-composer.tsx'
import {AssistantRecovery} from './assistant-recovery.tsx'
import {installRecoveryPane} from './assistant-recovery-pane.tsx'

export const inject=['slots','connection','sessions','uiConversation','conversation','uiWorkspace','layout','sessionActivities','actionCards','sidebarRight','sidebarRightTabs']
const PANEL='cluskit-assistant'
const DETAIL='cluskit-ui:task-detail'
const SETTINGS='cluskit-ui:settings'
type Open={sessionId:string;workspaceId?:string}
function workspaceReady(list:WorkspaceList|undefined,id:string,sessionId:string,signal:AbortSignal):Promise<void>{
 if(!list)return Promise.reject(new Error('assistant_workspace_unavailable'))
 return waitForProjection([list],()=>list.getSnapshot().items.some(x=>x.workspaceId===id&&x.sessionIds.includes(sessionId)),
  signal,10_000,'assistant_workspace_unavailable')
}
type Method='benchmarkDraftOptions'|'prepareBenchmarkDraft'|'previewConfiguredBenchmarkAction'|'reviewConfiguredBenchmarkAction'|'cancelAction'|'handoffActionReservation'|'assistantActions'|'adoptActionWork'|'previewAction'|'revokeActionWork'|'withdrawActionApproval'|'releaseActionReservation'|'state'|'openAssistant'|'stagePolicy'|'control'|'submitFollowup'|'admitAssistant'|'admitAssistantAttachments'|'retryAssistant'|'assistantTimeline'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt'|'handbackAssistantInput'|'runtimeTask'|'answerRuntimeQuestion'|'acceptRuntimeReport'|'rejectRuntimeReport'|'wakeRuntime'|'admitMaterial'|'offerCard'|'cardView'|'dockChart'|'cardSources'|'actCard'
type OpenSection='policy'|'recovery'
type Call=<T>(method:Method,request:object,signal?:AbortSignal)=>Promise<T>
const none:readonly SessionActivity[]=[]
function callThrough(ctx:Context):Call{
 return async<T,>(method:Method,request:object,signal?:AbortSignal):Promise<T>=>{
  const connection=ctx.get('connection') as unknown as ConnectionHandle
  const namespace=method==='admitMaterial'?'cluskit.rsi':'cluskit.ui'
  const res=await connection.rpc.call('/api',namespace+'/'+method,{args:{request}},signal)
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
 const locate=(t:TaskItem):boolean=>{
  if(!t.anchorTurnId||!/^\d+$/.test(t.anchorTurnId))return false
  const native=document.querySelector<HTMLElement>(`[data-chat-turn="${t.anchorTurnId}"]`)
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
const statusTone={green:'success',amber:'warning',blue:'info',red:'danger',gray:'neutral'} as const
function StatusTag({text,tone,secondary}:ReturnType<typeof taskLabel>){
 return <><Tag tone={statusTone[tone]}>{text}</Tag>{secondary&&<Tag tone="warning">{secondary}</Tag>}</>
}
function useData(store:AssistantStore){return useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)}
type Shared={store:AssistantStore;call:Call;locator:ReturnType<typeof createLocator>}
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
  error={error} onSelect={mode=>{void select(mode)}} onConfigure={()=>goSettings('policy')}/>
}
function TaskFacts({task}:{task:TaskItem}){
 const badge=taskLabel(task)
 return <div className="cluskit-task-facts">
  <div className="cluskit-task-facts-title"><strong>{task.title}</strong><StatusTag {...badge}/></div>
  <div className="cluskit-quiet">#{task.id}</div>
  {task.children.length>0&&<ul className="cluskit-children">{task.children.map(c=><li key={`${c.kind}:${c.id}`}>
   <span title={c.label}>{c.kind==='operation'?(c.remoteJobId?`远端作业 ${c.remoteJobId}`:'远端作业'):`子智能体：${c.label}`}</span><StatusTag {...childLabel(c)}/>
  </li>)}</ul>}
 </div>
}
// The host TodoDock reads session.todos and hides empty lists. Reuse its UI
// primitives without duplicating the ops.db task projection in the session.
const taskDots={green:'done',amber:'warning',blue:'ongoing',red:'error',gray:'idle'} as const
function TaskDock({store,locator}:Shared){
 const s=useData(store),[expand,setExpand]=useState(false),[message,setMessage]=useState<string|null>(null)
 const items=s.data?.items??[],totals=s.data?.counts??counts(items)
 const summaryParts=[totals.running>0?`${totals.running} 进行中`:'',totals.pending>0?`${totals.pending} 待确认`:'',totals.accepted>0?`${totals.accepted} 已验收`:''].filter(Boolean)
 const summaryText=summaryParts.length>0?summaryParts.join(' · '):`${items.length} 项`
 useEffect(()=>{
  const locate=(event:Event)=>{
   const e=event as CustomEvent<{sessionId?:string;taskId?:string}>
   if(!assistantOnly(s)||e.detail?.sessionId!==s.current)return
   const task=items.find(t=>t.id===e.detail.taskId)
   if(!task)return
   setMessage(locator.locate(task)?null:'原始消息未在当前视图中。')
   event.preventDefault()
  }
  window.addEventListener('cluskit-ui:task-locate',locate)
  return ()=>window.removeEventListener('cluskit-ui:task-locate',locate)
 },[s,items,locator])
 if(!assistantOnly(s)||!s.data?.items||!s.current)return null
 const details=(task:TaskItem)=>setMessage(openTaskDetail(task,s.current)?null:'暂时无法打开右栏详情。')
 return <section aria-label="任务清单" className="cluskit-todo" data-expanded={expand} data-testid="cluskit-todo-panel" data-cluskit-session-ui>
  <DisclosureRow title="任务清单" icon={<IconChecklistOutlineRegular/>} rowClassName="cluskit-todo-toggle"
   open={expand} expandable expandOnRowClick keepContentWhenOpen collapsedContent={<span> · {summaryText}</span>}
   onToggle={()=>setExpand(v=>!v)}>
   <div className="cluskit-todo-body">
    {items.length===0&&<p className="cluskit-empty">暂无运维任务</p>}
    <ul className="cluskit-task-list">{items.map(task=>{
     const badge=taskLabel(task)
     return <li key={task.id} className="cluskit-task-row">
      <span role="img" aria-label={badge.text}><StateDot state={taskDots[badge.tone]}/></span>
      <div className="cluskit-task-name">
       <Button size="sm" title={task.title} aria-label={'查看详情：'+task.title} onClick={()=>details(task)}><span>{task.title}</span></Button>
       <small>{badge.text} · #{task.id}</small>
      </div>
      {badge.secondary&&<Tag tone="warning">{badge.secondary}</Tag>}
     </li>
    })}</ul>
   </div>
  </DisclosureRow>
  {message&&<p role="status" className="cluskit-feedback">{message}</p>}
 </section>
}
function ActivityTree({store}:Shared){
 const s=useData(store),[message,setMessage]=useState<string|null>(null)
 if(!assistantOnly(s)||!s.data?.items)return null
 return <div className="cluskit-activity-tree" data-testid="cluskit-activity-tree" data-cluskit-session-ui>
  {s.data.items.length===0?<p className="cluskit-empty">暂无运维任务</p>:<ul>{s.data.items.map(task=>
   <li key={task.id} data-testid="cluskit-activity-task">
    <TaskFacts task={task}/>
    <div className="cluskit-activity-actions">
     <Button size="sm" className="cluskit-link" onClick={()=>{
      setMessage(openTaskDetail(task,s.current)?null:'暂时无法打开右栏详情。')
     }}>查看详情<IconChevronRightOutlineRegular size={12}/></Button>
    </div>
   </li>)}</ul>}
  {message&&<p className="cluskit-feedback" role="status">{message}</p>}
 </div>
}
function HeroNotices(props:Shared){
 const scope=useData(props.store)
 if(!assistantOnly(scope)||!scope.data?.recovery.quarantined)return null
 return <div className="cluskit-hero-notices" data-cluskit-hero-notice>
  <Recovery {...props}/>
 </div>
}
function Opening({open}:{open:(signal:AbortSignal,progress:(phase:'connect'|'opening')=>void)=>Promise<void>}){
 const [error,setError]=useState<string|null>(null),[attempt,setAttempt]=useState(0),[phase,setPhase]=useState<'connect'|'opening'>('connect')
 useEffect(()=>{
  const control=new AbortController()
  setError(null);setPhase('connect')
  void open(control.signal,p=>{if(!control.signal.aborted)setPhase(p)}).catch((e:unknown)=>{
   if(control.signal.aborted)return
   const reason=e instanceof Error?e.message:'unknown'
   setError(reason==='assistant_workspace_unavailable'?'工作区尚未同步。':reason==='assistant_connection_unavailable'?'连接尚未就绪。':'请检查连接或设置。')
  })
  return ()=>control.abort()
 },[open,attempt])
 return <div className="cluskit-opening" role="status">{error?
  <><p>未能打开运维助手：{error}</p><Button size="sm" onClick={()=>setAttempt(a=>a+1)}>重试</Button></>:
  phase==='connect'?'正在连接运维助手…':'正在打开运维助手…'}</div>
}
export function apply(ctx:Context){
 const slots=ctx.get('slots') as unknown as SlotRegistry
 installNextWordmark(slots)
 // Stock hosts without a submission adapter can only explain the missing capability.
 // Do not mount any assistant state, input handlers, or active settings on that path.
 const conversation=ctx.get('conversation') as unknown as {input:object}
 if(!supportsNativeSubmission(conversation.input)){
  installUnavailableSettings(slots)
  return
 }
 const sessions=ctx.get('sessions') as unknown as ISessions
 const call=callThrough(ctx),store=new AssistantStore((session,signal)=>call<UiState>('state',session?{sessionId:session}:{},signal))
 // Persisted presentation records belong to their native Session, including
 // retired displays. Rendering them grants no assistant control capability.
 ctx.effect(()=>installNativeAssistantTimeline(ctx),'cluskit: native assistant record renderer')
 const disposeComposer=installNativeAssistantComposer(ctx,{store,call,resolveMaterials:async request=>
  (await call<{materialIds:string[]}>('admitAssistantAttachments',{sessionId:request.sessionId,requestKey:request.clientMessageId+':materials',attachments:request.serialized},request.signal)).materialIds})
 ctx.effect(()=>disposeComposer)
 installSettings(ctx,store)
 installDock(ctx,store,call)
 const recovery=installRecoveryPane(ctx,store,call)
 installBusinessCards(ctx,store,call)
 const locator=createLocator(),shared={store,call,locator}
 const mountSession=()=>{
  const releases=[
   mountOpsTurnError(slots),
   mountOpsPressure(slots,store),
   slots.inject('conversation.input.dock',()=>slots.register({name:'conversation.input.dock',id:'cluskit-task-dock',order:80},()=> <TaskDock {...shared}/>)),
   slots.inject('conversation.input.dock',()=>slots.register({name:'conversation.input.dock',id:'cluskit-input-recovery',order:70},()=> <AssistantRecovery {...recovery} sessionId={store.snapshot().current!} store={store} call={call}/>)),
   slots.inject('conversation.input.model',()=>slots.register({name:'conversation.input.model',priority:-10},
    ()=> <Policy {...shared}/>)),
   // A bound hero also renders the input dock. Keep its single task list there;
   // only the native Session panel should render the activity tree.
   slots.inject('conversation.hero.options',()=>slots.register({name:'conversation.hero.options',id:'cluskit-assistant-hero',order:90},
    ()=> <HeroNotices {...shared}/>)),
   slots.inject('conversation.hero.options',()=>slots.register({name:'conversation.hero.options',id:'cluskit-input-recovery',order:80},()=> <AssistantRecovery {...recovery} sessionId={store.snapshot().current!} store={store} call={call}/>)),
   slots.inject('conversation.session.header.actions',()=>slots.register({name:'conversation.session.header.actions',id:'cluskit-recovery',order:0},()=> <Recovery {...shared}/>)),
   slots.inject('conversation.session.panel.section',()=>slots.register({name:'conversation.session.panel.section',id:'cluskit-activities',order:20,label:'运维任务'},()=> <ActivityTree {...shared}/>)),
   slots.inject('conversation.session.panel.activity.icon',()=>slots.register({name:'conversation.session.panel.activity.icon',key:'cluskit-activities'},()=> <IconChecklistOutlineRegular size={16}/>)),
  ]
  return ()=>{for(const release of releases.reverse())release()}
 }
 let mounted:(()=>void)|undefined
 const reconcile=()=>{
  if(assistantOnly(store.snapshot()))mounted??=mountSession()
  else {mounted?.();mounted=undefined;locator.clear()}
 }
 const onSelection=()=>{
  const id=ctx.layout.panelInfo.getSnapshot().activePanelId===null
    ?Object.values(sessions.list.getSnapshot().byId).find(s=>(s.retainedBy.mainView??0)>0)?.id
    :undefined
  store.select(id??null)
 }
 const open=async(signal:AbortSignal,progress:(phase:'connect'|'opening')=>void)=>{
  const connection=ctx.get('connection') as unknown as ConnectionHandle
  const panel=new AbortController(),guard=AbortSignal.any([signal,panel.signal])
  // Delivery from the native application's own startup may claim its internal
  // layout navigation sequence while preserving this panel. Only an actual
  // user departure from this panel (or its disposal) supersedes this request.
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
   const {sessionId,workspaceId}=await retryAssistantOpen({waitReady,currentGeneration:()=>connection.generation.getSnapshot()?.id,
    signal:guard,operation:()=>{progress('opening');return call<Open>('openAssistant',{},guard)}})
   guard.throwIfAborted()
   const workspace=(ctx.get('workspaces') as unknown as {list:WorkspaceList}|undefined)?.list
   // An acknowledged open is never reissued because a read projection lags.
   await Promise.all([sessions.refresh(),workspaceId===undefined?Promise.resolve():workspaceReady(workspace,workspaceId,sessionId,guard)])
   guard.throwIfAborted()
   store.opened(sessionId)
   ctx.uiWorkspace.openSession(sessionId as SessionId)
  }finally{unwatch()}
 }
 ctx.effect(()=>store.subscribe(reconcile),'cluskit: scope-owned conversation mounts')
 ctx.effect(()=>sessions.list.subscribe(onSelection),'cluskit: native session selection')
 ctx.effect(()=>ctx.layout.panelInfo.subscribe(onSelection),'cluskit: native panel selection')
 ctx.effect(()=>ctx.on('connection/reset',store.refresh),'cluskit: host session reset')
 ctx.effect(()=>()=>{mounted?.();locator.clear();store.close()},'cluskit: release conversation data')
 // Workspace/sidebar updates only affect local visibility. They do not invalidate
 // assistant state and must never issue a fresh snapshot RPC.
 let workspaceList:WorkspaceList|undefined
 installNewSessionNavigation(ctx,slots,sessions,store,()=>
  (ctx.get('workspaces') as unknown as {list:WorkspaceList}|undefined)?.list)
 const style=document.createElement('style')
 style.setAttribute('data-cluskit-hidden-workspace','')
 const sync=()=>{
   const rules:string[]=[]
   for(const item of workspaceList?.getSnapshot().items??[]){
    if(item.path.replaceAll('\\','/').endsWith('/cluskit/workspaces/assistant')){
     const id=CSS.escape(item.workspaceId)
     rules.push(`div:has(> [role="treeitem"][data-row-key="workspace:${id}"], > span > [role="treeitem"][data-row-key="workspace:${id}"]){display:none!important}`)
    }
   }
   const sid=store.snapshot().data?.assistantSessionId
   if(sid){
    const escaped=CSS.escape(sid)
    rules.push(...assistantHeroRules(sid))
    rules.push(`span:has(> [role="treeitem"][data-row-key="session:${escaped}"]),[role="treeitem"][data-row-key="session:${escaped}"]{display:none!important}`)
   }
   const next=rules.join('\n')
   if(next!==style.textContent)style.textContent=next
 }
 ctx.effect(()=>{
  document.head.appendChild(style)
  const off=store.subscribe(sync)
  sync()
  return ()=>{off();style.remove()}
 },'cluskit: scope-owned assistant Workspace and Hero')
 ctx.inject(['workspaces' as never],scope=>{
  const list=(scope.get('workspaces' as never) as unknown as {list:WorkspaceList}|undefined)?.list
  if(!list)return
  scope.effect(()=>{
   workspaceList=list
   const off=list.subscribe(sync)
   sync()
   return ()=>{off();if(workspaceList===list){workspaceList=undefined;sync()}}
  },'cluskit: watch workspaces for hidden group')
 })
 onSelection()
 slots.inject('sidebar.panellist',()=>slots.register({name:'sidebar.panellist',id:PANEL,order:-100,label:'运维助手'},
  ({size}:PropsRuntime<'sidebar.panellist'>)=><span data-testid="cluskit-assistant-entry" className="cluskit-side-glyph"><IconAgentPresetOutlineRegular size={size}/></span>))
 slots.inject('sidebar.panellist.trailing',()=>slots.register({name:'sidebar.panellist.trailing',id:PANEL},
  ({wide}:PropsRuntime<'sidebar.panellist.trailing'>)=>{const count=useData(store).data?.pendingCount??0
   return count>0?<span className="cluskit-pending" data-wide={wide} aria-label={`${count} 项待确认`}>{wide?count:null}</span>:null}))
 slots.inject('main',()=>slots.register({name:'main',key:PANEL},()=> <Opening open={open}/>))
 ctx.effect(()=>ctx.sessionActivities.registerSource({id:'cluskit-activities',title:()=> '运维任务',observe:session=>{
  let last=none,observed:UiState|null=null,selected:string|null=null
  return {subscribe:store.subscribe,getSnapshot:()=>{
   const s=store.snapshot(),allowed=assistantOnly(s)&&s.current===session
   if(s.data===observed&&s.current===selected)return last
   observed=s.data;selected=s.current
   last=allowed?(s.data?.items??[]).map(t=>({id:t.id,status:islandStatus(t)})):none
   return last
  }}
 }}),'cluskit: native task activities')
}
export default {inject,apply}
