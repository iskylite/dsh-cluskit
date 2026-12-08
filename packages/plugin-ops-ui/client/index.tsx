import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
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
import { AssistantStore, UiCallError, assistantOnly, childLabel, counts, islandStatus, policyLabels, retryAssistantOpen, taskLabel, waitForProjection } from './model.ts'
import {installProductIdentity} from './product-identity.tsx'
import {installSettings} from './settings.tsx'
import {displayPolicyRef} from './settings-policy.tsx'
import {installDock} from './dock.tsx'
import {installBusinessCards,CardSources} from './biz-cards.tsx'
import './style.css'

export const inject=['slots','connection','sessions','uiWorkspace','layout','sessionActivities','actionCards','sidebarRight','sidebarRightTabs']
const PANEL='cluskit-assistant'
const DETAIL='cluskit-ui:task-detail'
const SETTINGS='cluskit-ui:settings'
type Open={sessionId:string;workspaceId?:string}
type WorkspaceList={getSnapshot():{items:readonly {workspaceId:string;path:string;sessionIds:readonly string[]}[]};subscribe(read:()=>void):()=>void}
function workspaceReady(list:WorkspaceList|undefined,id:string,sessionId:string,signal:AbortSignal):Promise<void>{
 if(!list)return Promise.reject(new Error('assistant_workspace_unavailable'))
 return waitForProjection([list],()=>list.getSnapshot().items.some(x=>x.workspaceId===id&&x.sessionIds.includes(sessionId)),
  signal,10_000,'assistant_workspace_unavailable')
}
type Method='state'|'openAssistant'|'stagePolicy'|'control'|'submitFollowup'|'admitMaterial'|'offerCard'|'cardView'|'dockChart'|'cardSources'|'actCard'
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
function Icon({kind='assistant',size=16}:{kind?:'assistant'|'tasks'|'chevron'|'alert'|'settings';size?:number}){
 const paths={assistant:'M4 5.5h12v8H9l-3 2v-2H4z M7 8.5h6 M7 10.5h3',tasks:'M7 5h9M7 10h9M7 15h9M3.5 5h.01M3.5 10h.01M3.5 15h.01',
  chevron:'m5 8 5 5 5-5',alert:'M10 3 2.5 16h15L10 3zM10 8v3m0 2.6h.01',settings:'M3.5 5h13m-13 5h13m-13 5h13M7 3v4m6 1v4m-4 1v4'}
 return <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind]}/></svg>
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
function Badge({text,tone}:{text:string;tone:string}){
 return <span className="cluskit-tag" data-tone={tone}>{text}</span>
}
function useData(store:AssistantStore){return useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)}
type Shared={store:AssistantStore;call:Call;locator:ReturnType<typeof createLocator>}
function Recovery({store}:Shared){
 const view=useData(store)
 if(!assistantOnly(view)||!view.data?.recovery.quarantined)return null
 return <div role="status" className="cluskit-recovery" data-testid="cluskit-recovery-banner" data-cluskit-session-ui>
   <Icon kind="alert"/><span>恢复隔离中：仅可查看历史记录，已暂停新任务与定时巡检</span>
   <button type="button" className="cluskit-link" onClick={()=>goSettings('recovery')}>解除隔离 ›</button>
 </div>
}
function Policy({store,call,part}:Shared&{part:'select'|'summary'}){
 const s=useData(store),[inflight,setInflight]=useState(false),[error,setError]=useState<string|null>(null)
 const active=assistantOnly(s)?s.data?.policy:undefined
 if(!active||s.current===null)return null
 const select=async(mode:PolicyMode)=>{
  if(inflight||mode===active.effectiveNext.mode)return
  setInflight(true);setError(null)
  try{
   await call<PolicyState>('stagePolicy',{sessionId:s.current,mode,expectedRevision:active.revision})
   store.refresh()
  }catch(e){setError(feedback(e));store.refresh()}finally{setInflight(false)}
 }
 const next=active.effectiveNext,changed=JSON.stringify(active.active)!==JSON.stringify(next)
 if(part==='select')return <div className="cluskit-policy" data-testid="cluskit-policy" data-cluskit-session-ui>
  <label className="cluskit-policy-select">
   <span className="cluskit-sr">模型策略</span>
   <select aria-label="模型策略" value={next.mode} onChange={e=>{void select(e.target.value as PolicyMode)}} disabled={inflight||s.phase==='disconnected'||s.data?.recovery.quarantined}>
    {Object.entries(policyLabels).map(([v,label])=><option key={v} value={v}>{label}</option>)}
   </select>
  </label>
  {error&&<span role="alert" className="cluskit-error">{error}</span>}
 </div>
 return <div className="cluskit-policy-summary" data-testid="cluskit-policy-summary" data-cluskit-session-ui>
   <Icon kind="settings" size={14}/>
   <span>{next.mode==='deterministic_only'?'不调用模型':`路由 ${displayPolicyRef(next.router)} · 执行 ${displayPolicyRef(next.worker)} · 评测 ${displayPolicyRef(next.eval)}`}</span>
   {changed&&<span role="status">当前：{policyLabels[active.active.mode]}，下回合生效</span>}
   <button type="button" className="cluskit-link" onClick={()=>goSettings('policy')}>配置 ›</button>
 </div>
}
function TaskFacts({task}:{task:TaskItem}){
 const badge=taskLabel(task)
 return <div className="cluskit-task-facts">
  <div className="cluskit-task-facts-title"><strong>{task.title}</strong><Badge {...badge}/></div>
  <div className="cluskit-quiet">#{task.id}</div>
  {task.children.length>0&&<ul className="cluskit-children">{task.children.map(c=><li key={`${c.kind}:${c.id}`}>
   <span title={c.label}>{c.kind==='operation'?(c.remoteJobId?`远端作业 ${c.remoteJobId}`:'远端作业'):`子智能体：${c.label}`}</span><Badge {...childLabel(c)}/>
  </li>)}</ul>}
 </div>
}
function TaskDock({store,call,locator}:Shared){
 const s=useData(store),[expand,setExpand]=useState(false),[picked,setPicked]=useState<string|null>(null),
  [target,setTarget]=useState<string|null>(null),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),
  [message,setMessage]=useState<string|null>(null)
 const input=useRef<HTMLTextAreaElement>(null),list=useId()
 const [material,setMaterial]=useState(''),[attaching,setAttaching]=useState(false)
 const [materials,setMaterials]=useState<{materialId:string;path:string}[]>([])
 const targetDrafts=useRef(new Map<string,{text:string;files:typeof materials}>())
 const requestTarget=useRef<string|null>(null)
 const replayKey=useRef<{content:string;id:string}|null>(null)
 useEffect(()=>{if(target!==null)input.current?.focus()},[target])
 const items=s.data?.items??[],totals=s.data?.counts??counts(items),selected=items.find(t=>t.id===picked),follow=items.find(t=>t.id===target)
 const summaryParts=[totals.running>0?`${totals.running} 进行中`:'',totals.pending>0?`${totals.pending} 待确认`:'',totals.accepted>0?`${totals.accepted} 已验收`:''].filter(Boolean)
 const summaryText=summaryParts.length>0?summaryParts.join(' · '):`${items.length} 项`
 const unavailable=s.phase==='disconnected'||s.data?.recovery.quarantined===true
 const start=(task:TaskItem)=>{
  if(target===task.id){input.current?.focus();return}
  if(target)targetDrafts.current.set(target,{text:draft,files:materials})
  const previous=targetDrafts.current.get(task.id)
  requestTarget.current=task.id;setTarget(task.id);setDraft(previous?.text??'');setMaterials(previous?.files??[]);setMaterial('')
  setExpand(true);setMessage(null);replayKey.current=null
 }
 useEffect(()=>{
  const onTarget=(evt:Event)=>{const e=evt as CustomEvent<{sessionId?:string;taskId?:string}>;if(!assistantOnly(s)||e.detail?.sessionId!==s.current)return
   const t=items.find(t=>t.id===e.detail.taskId);if(!t)return
   if(evt.type==='cluskit-ui:task-reference'){if(unavailable||['completed','cancelled'].includes(t.status))return;start(t)}
   else if(!locator.locate(t)){setMessage('原始消息未在当前视图中。')}
   e.preventDefault()
  }
  window.addEventListener('cluskit-ui:task-reference',onTarget);window.addEventListener('cluskit-ui:task-locate',onTarget)
  return ()=>{window.removeEventListener('cluskit-ui:task-reference',onTarget);window.removeEventListener('cluskit-ui:task-locate',onTarget)}
 })
 // 只有确实存在任务项时才占用 Composer 上方的槽位；空清单保持原生空白。
 if(!assistantOnly(s)||!s.data?.items||s.data.items.length===0||!s.current)return null
 const details=(task:TaskItem)=>{if(!openTaskDetail(task,s.current))setPicked(picked===task.id?null:task.id)}
 const resetDraft=()=>{
  if(target)targetDrafts.current.delete(target)
  requestTarget.current=null;setTarget(null);setDraft('');setMaterials([]);setMaterial('');replayKey.current=null
 }
 const attach=async()=>{
  if(!follow||!material.trim()||attaching||unavailable||materials.length>=4)return
  const path=material.trim(),id=follow.id
  setAttaching(true);setMessage(null)
  try{
   const selected=await call<{materialId:string}>('admitMaterial',{relPath:path,requestKey:globalThis.crypto.randomUUID()})
   if(requestTarget.current!==id)return
   setMaterials(rows=>rows.some(r=>r.materialId===selected.materialId)?rows:[...rows,{materialId:selected.materialId,path}])
   setMaterial('')
  }catch(e){if(requestTarget.current===id)setMessage(feedback(e))}finally{setAttaching(false)}
 }
 const submit=async()=>{
  if(!follow||!draft.trim()||busy||attaching||unavailable)return
  const text=draft.trim(),materialIds=materials.map(m=>m.materialId),fingerprint=JSON.stringify([follow.id,text,materialIds])
  const key=replayKey.current?.content===fingerprint?replayKey.current.id:globalThis.crypto.randomUUID()
  replayKey.current={content:fingerprint,id:key};setBusy(true);setMessage(null)
  try{
   await call('submitFollowup',{sessionId:s.current,taskId:follow.id,requestKey:key,expectedRevision:follow.revision,expectedControlRevision:follow.controlRevision,content:text,materialIds})
   if(requestTarget.current===follow.id)resetDraft()
   setMessage('补充说明已提交。');store.refresh()
  }catch(e){setMessage(feedback(e));store.refresh()}finally{setBusy(false)}
 }
 return <section aria-label="任务清单" className="cluskit-todo" data-expanded={expand} data-testid="cluskit-todo-panel" data-cluskit-session-ui>
  <button aria-expanded={expand} aria-controls={list} className="cluskit-todo-toggle" onClick={()=>setExpand(v=>!v)} type="button">
   <Icon kind="tasks"/><strong>任务</strong><span>{summaryText}</span><i><Icon kind="chevron"/></i>
  </button>
  {expand&&<div className="cluskit-todo-body" id={list}>
   <ul className="cluskit-task-list">{items.map(task=>{
    const badge=taskLabel(task)
    return <li key={task.id} className="cluskit-task-row">
     <span className="cluskit-state-dot" data-tone={badge.tone} aria-label={badge.text}/>
     <div className="cluskit-task-name"><span title={task.title}>{task.title}</span><small>#{task.id}</small></div>
     <div className="cluskit-row-actions"><button type="button" className="cluskit-link cluskit-muted" disabled={unavailable||['completed','cancelled'].includes(task.status)} onClick={()=>start(task)}>补充</button>
      <button type="button" className="cluskit-link cluskit-muted" disabled={!task.anchorTurnId} onMouseDown={e=>e.preventDefault()} onClick={()=>{if(!locator.locate(task))setMessage('这条任务的原始消息未在当前视图中。')}}>定位</button>
      <button type="button" className="cluskit-link" aria-expanded={picked===task.id} onClick={()=>details(task)}>查看详情 <span aria-hidden="true">›</span></button>
     </div>
    </li>
   })}</ul>
   <CardSources key={s.current} sessionId={s.current} tasks={items} call={call}/>
   {selected&&<section className="cluskit-detail" aria-label="事项详情"><TaskFacts task={selected}/>
    {['active','waiting_user','interrupted'].includes(selected.status)&&selected.controlIntent!=='stop'&&
     <button type="button" disabled={unavailable||busy} className="cluskit-link" onClick={async()=>{
      setBusy(true)
      try{const intent=selected.controlIntent==='pause'?'run':'pause';await call('control',{sessionId:s.current,taskId:selected.id,intent,expectedControlRevision:selected.controlRevision,reason:intent==='run'?'用户继续任务':'用户暂停任务'});store.refresh()}
      catch(e){setMessage(feedback(e))}finally{setBusy(false)}
     }}>{selected.controlIntent==='pause'?'继续执行':'暂停'}</button>}
   </section>}
  </div>}
  {follow&&<form className="cluskit-followup" onSubmit={e=>{e.preventDefault();void submit()}}>
   <div><span className="cluskit-target" title={follow.title}>补充至 @{follow.id}</span>
    <button className="cluskit-link cluskit-muted" aria-label="取消补充" type="button" onClick={resetDraft}>×</button></div>
   <label className="cluskit-sr" htmlFor={list+'-draft'}>补充要求</label>
   <textarea ref={input} id={list+'-draft'} value={draft} onChange={e=>setDraft(e.target.value)} placeholder="补充说明或下一步指令…" rows={2} maxLength={10000}/>
   <button type="submit" className="cluskit-send" disabled={unavailable||busy||attaching||!draft.trim()}>提交补充</button>
   <details className="cluskit-followup-materials"><summary>添加工作区材料{materials.length?`（${materials.length}）`:''}</summary>
    <div><label htmlFor={list+'-material'} className="cluskit-sr">材料文件路径</label>
     <input type="text" id={list+'-material'} value={material} onChange={e=>setMaterial(e.target.value)} placeholder="materials/记录.md" disabled={unavailable||attaching||materials.length>=4}/>
     <button type="button" className="cluskit-link" disabled={unavailable||attaching||!material.trim()||materials.length>=4} onClick={()=>{void attach()}}>添加</button>
    </div>
    {materials.length>0&&<ul>{materials.map(item=><li key={item.materialId}><span>{item.path}</span>
     <button type="button" className="cluskit-link" aria-label={`移除 ${item.path}`} onClick={()=>setMaterials(rows=>rows.filter(x=>x.materialId!==item.materialId))}>×</button></li>)}</ul>}
   </details>
  </form>}
  {message&&<p role="status" className="cluskit-feedback">{message}</p>}
 </section>
}
function ActivityTree({store,locator}:Shared){
 const s=useData(store),[selected,setSelected]=useState<string|null>(null),[message,setMessage]=useState<string|null>(null)
 if(!assistantOnly(s)||!s.data?.items)return null
 return <div className="cluskit-activity-tree" data-testid="cluskit-activity-tree" data-cluskit-session-ui>
  {s.data.items.length===0?<p className="cluskit-empty">暂无运维任务</p>:<ul>{s.data.items.map(task=>
   <li key={task.id} data-testid="cluskit-activity-task">
    <TaskFacts task={task}/>
    <div className="cluskit-activity-actions">
     <button type="button" className="cluskit-link" aria-expanded={selected===task.id} onClick={()=>{
      if(!openTaskDetail(task,s.current))setSelected(selected===task.id?null:task.id)
     }}>查看详情 <span aria-hidden="true">›</span></button>
    </div>
    {selected===task.id&&<div className="cluskit-activity-detail" aria-label="事项详情">
     <span>任务编号：#{task.id}</span>
     <span>最近更新：{new Date(task.updatedAt).toLocaleString()}</span>
     <button type="button" disabled={!task.anchorTurnId} className="cluskit-link" onClick={()=>{
      setMessage(locator.locate(task)?null:'这条任务的原始消息未在当前视图中。')
     }}>定位</button>
    </div>}
   </li>)}</ul>}
  {message&&<p className="cluskit-feedback" role="status">{message}</p>}
 </div>
}
function HeroNotices(props:Shared){
 const scope=useData(props.store)
 if(!assistantOnly(scope))return null
 return <div className="cluskit-hero-notices">
  <Recovery {...props}/>
  <Policy {...props} part="summary"/>
  {Boolean(scope.data?.items?.length)&&<details className="cluskit-hero-activity">
   <summary><Icon kind="tasks" size={14}/> 运维任务</summary><ActivityTree {...props}/>
  </details>}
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
  <><p>未能打开运维助手：{error}</p><button type="button" onClick={()=>setAttempt(a=>a+1)}>重试</button></>:
  phase==='connect'?'正在连接运维助手…':'正在打开运维助手…'}</div>
}
export function apply(ctx:Context){
 const slots=ctx.get('slots') as unknown as SlotRegistry
 installProductIdentity(ctx,slots)
 const sessions=ctx.get('sessions') as unknown as ISessions
 const call=callThrough(ctx),store=new AssistantStore((session,signal)=>call<UiState>('state',session?{sessionId:session}:{},signal))
 installSettings(ctx,store)
 installDock(ctx,store)
 installBusinessCards(ctx,store,call)
 const locator=createLocator(),shared={store,call,locator}
 const mountSession=()=>{
  const releases=[
   slots.inject('conversation.input.dock',()=>slots.register({name:'conversation.input.dock',id:'cluskit-task-dock',order:80},()=> <TaskDock {...shared}/>)),
   slots.inject('conversation.input.model',()=>slots.register({name:'conversation.input.model',priority:-10},
    ()=> <Policy {...shared} part="select"/>)),
   slots.inject('conversation.composer.dock',()=>slots.register({name:'conversation.composer.dock',id:'activity',order:0,priority:-10},()=> <Policy {...shared} part="summary"/>)),
   slots.inject('conversation.composer.dock',()=>slots.register({name:'conversation.composer.dock',id:'usage',order:1,priority:-10},()=>null)),
   // Pinned InputBar mounts its below-card dock only for a non-hero session.
   // The native options seat is its mutually exclusive blank-session outlet.
   slots.inject('conversation.hero.options',()=>slots.register({name:'conversation.hero.options',id:'cluskit-assistant-hero',order:90},
    ()=> <HeroNotices {...shared}/>)),
   slots.inject('conversation.session.header.actions',()=>slots.register({name:'conversation.session.header.actions',id:'cluskit-recovery',order:0},()=> <Recovery {...shared}/>)),
   slots.inject('conversation.session.panel.section',()=>slots.register({name:'conversation.session.panel.section',id:'cluskit-activities',order:20,label:'运维任务'},()=> <ActivityTree {...shared}/>)),
   slots.inject('conversation.session.panel.activity.icon',()=>slots.register({name:'conversation.session.panel.activity.icon',key:'cluskit-activities'},()=> <Icon kind="tasks"/>)),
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
 },'cluskit: hide assistant workspace group')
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
  ({size}:PropsRuntime<'sidebar.panellist'>)=><span data-testid="cluskit-assistant-entry" className="cluskit-side-glyph"><Icon size={size}/></span>))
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
