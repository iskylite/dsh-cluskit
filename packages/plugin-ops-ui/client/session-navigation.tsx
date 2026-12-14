import {useSyncExternalStore,type MouseEvent,type ReactNode} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {ISessions} from '@deepseek-ai/dsh-api-session-controller/client'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import {waitForProjection,type AssistantStore} from './model.ts'

type WorkspaceId=Parameters<Context['uiWorkspace']['connectWorkspace']>[0]
type PanelId=NonNullable<ReturnType<Context['layout']['panelInfo']['getSnapshot']>['activePanelId']>
export interface WorkspaceRow {
 readonly workspaceId:WorkspaceId
 readonly path:string
 readonly createdAt:string
 readonly sessionIds:readonly string[]
}
export interface WorkspaceList {
 getSnapshot():{phase:string;items:readonly WorkspaceRow[]}
 subscribe(read:()=>void):()=>void
}
type OrdinarySession={readonly id:string;readonly cwd?:string;readonly updatedAt:number}
const NEW_SESSION='cluskit-new-session' as PanelId
const sidebarAction='sidebar.session.action'
const isAssistantDirectory=(path:string|undefined)=>path?.replaceAll('\\','/').replace(/\/+$/u,'').endsWith('/cluskit/workspaces/assistant')===true

const isAssistantWorkspace=(row:WorkspaceRow,assistantId:string|null)=>
 isAssistantDirectory(row.path)||row.sessionIds.some(id=>id===assistantId||id.startsWith('session-cluskit-'))

/** Workspace rows are evidence of an existing usable target. Never infer safety from their mutable title. */
export function pickOrdinaryWorkspace(
 rows:readonly WorkspaceRow[],sessions:Readonly<Partial<Record<string,OrdinarySession>>>,
 current:OrdinarySession|undefined,assistantId:string|null,
):WorkspaceId|undefined{
 const candidates=rows.filter(row=>!isAssistantWorkspace(row,assistantId))
 const active=current===undefined?undefined:candidates.find(row=>row.sessionIds.includes(current.id))
 if(active)return active.workspaceId
 let best:WorkspaceId|undefined,time=-Infinity
 for(const row of candidates){
  let latest=-Infinity
  for(const id of row.sessionIds){
   const value=sessions[id]?.updatedAt
   if(value!==undefined&&Number.isFinite(value))latest=Math.max(latest,value)
  }
  if(latest===-Infinity)latest=Date.parse(row.createdAt)
  if(best===undefined||latest>time){best=row.workspaceId;time=Number.isFinite(latest)?latest:-Infinity}
 }
 return best
}

/**
 * New Session belongs to ordinary DSH chat. Leaving the assistant here
 * neither creates a second assistant history nor cancels its tasks.
 * Intercept only the actual native action seat when its implicit current
 * workspace can be the assistant or while its panel is open. The
 * ordinary click otherwise retains the host's own button and behavior.
 */
export function installNewSessionNavigation(
 ctx:Context, slots:SlotRegistry, sessions:ISessions, store:AssistantStore,
 workspaceList:()=>WorkspaceList|undefined, assistantPanel:string,
):void{
 const lifetime=new AbortController()
 type Status='opening'|'failed'
 let status:Status='opening'
 let creatingUngrouped:ReturnType<ISessions['create']>|undefined
 const createUngrouped=()=>creatingUngrouped??=sessions.create().finally(()=>{creatingUngrouped=undefined})
 const listeners=new Set<()=>void>()
 const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}}
 const snapshot=()=>status
 const setStatus=(next:Status)=>{
  if(status===next)return
  status=next
  for(const fn of listeners)fn()
 }
 ctx.effect(()=>()=>{lifetime.abort();listeners.clear()},'cluskit: ordinary session navigation')
 const retained=()=>Object.values(sessions.list.getSnapshot().byId).find(s=>(s.retainedBy.mainView??0)>0)
 const auth=()=>store.snapshot().data?.assistantSessionId??null
 const assistant=(session:OrdinarySession|undefined)=>
  session!==undefined&&(session.id===auth()||session.id.startsWith('session-cluskit-')||isAssistantDirectory(session.cwd))
 const start=(current:OrdinarySession|undefined)=>{
  if(ctx.layout.panelInfo.getSnapshot().activePanelId===NEW_SESSION&&status==='opening')return
  // selectPanel invalidates earlier operations. Acquire a fresh token only
  // after switching; old assistant open callbacks must not reclaim the UI.
  ctx.layout.selectPanel(NEW_SESSION)
  const signal=AbortSignal.any([lifetime.signal,ctx.layout.beginNavigation()])
  setStatus('opening')
  void (async()=>{
   const list=workspaceList()
   if(list&&list.getSnapshot().phase!=='ready'){
    await waitForProjection([list],()=>list.getSnapshot().phase==='ready',signal,10_000,'workspace_unavailable')
   }
   signal.throwIfAborted()
   const target=pickOrdinaryWorkspace(list?.getSnapshot().items??[],sessions.list.getSnapshot().byId,current,auth())
   // A no-workspace host still has the native ordinary creation path. Never
   // name a Session to reuse in that case, and never manufacture a directory.
   const id=await (target===undefined?createUngrouped():ctx.uiWorkspace.connectWorkspace(target))
   signal.throwIfAborted()
   if(id===auth()||id.startsWith('session-cluskit-'))throw Error('ordinary_session_required')
   ctx.uiWorkspace.openSession(id)
  })().catch(()=>{
   if(!signal.aborted&&ctx.layout.panelInfo.getSnapshot().activePanelId===NEW_SESSION)setStatus('failed')
  })
 }
 slots.inject('main',()=>slots.register({name:'main',key:NEW_SESSION},function NewSessionNavigation(){
  const phase=useSyncExternalStore(subscribe,snapshot,snapshot)
  return <div role={phase==='failed'?'alert':'status'} className="cluskit-opening">
   {phase==='failed'?'未能打开新会话，请检查连接后重试。':'正在打开新会话…'}
  </div>
 }))
 slots.inject(sidebarAction,()=>slots.register({name:sidebarAction,id:'cluskit-new-session-navigation',order:100},({children}:{children:ReactNode})=>{
  const redirect=(event:MouseEvent<HTMLDivElement>)=>{
   const button=event.target instanceof Element?event.target.closest('button[type="button"]'):null
   if(!button||!event.currentTarget.contains(button)||event.defaultPrevented||event.button!==0)return
   const current=retained()
   const list=workspaceList()
   const panel=ctx.layout.panelInfo.getSnapshot().activePanelId
   if(panel!==assistantPanel&&panel!==NEW_SESSION&&!assistant(current)){
    // The host's implicit preference can still select the private workspace
    // when the current ordinary session is ungrouped or there is no session.
    const rows=list?.getSnapshot().items??[]
    const currentWorkspace=current&&rows.find(row=>row.sessionIds.includes(current.id))
    const identity=auth()
    const hasAssistantWorkspace=rows.some(row=>isAssistantWorkspace(row,identity))
    if((currentWorkspace!==undefined&&!isAssistantWorkspace(currentWorkspace,identity))||!hasAssistantWorkspace)return
   }
   event.preventDefault()
   event.stopPropagation()
   start(current)
  }
  // The host HOC forwards the native Tooltip/button intact. As the innermost
  // layer in this profile, capture sees the native child, not other add-ons.
  return <div style={{display:'contents'}} onClickCapture={redirect}>{children}</div>
 }))
}

/** The pinned workspace chip precedes its popup slot rather than inhabiting it. Slot anchors stay mounted even empty. */
export function assistantHeroRules(sessionId:string):readonly string[]{
 const hero=`[data-conversation-content][data-conversation-session="${CSS.escape(sessionId)}"]`
 const workspace='[data-slot="conversation.hero.workspace"]'
 return [
  `${hero} div:has(> ${workspace}) > button[aria-haspopup="menu"], ${hero} ${workspace}, ${hero} [data-slot="conversation.hero.agentPreset"]{display:none!important}`,
  `${hero} div:has(> ${workspace}):not(:has([data-cluskit-hero-notice])){display:none}`,
 ]
}
