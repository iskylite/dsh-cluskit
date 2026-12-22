import type {Context} from '@deepseek-ai/cordis'
import type {ISessions} from '@deepseek-ai/dsh-api-session-controller/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {writeClipboard} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {ReceiptFileActions} from './receipt-preview.tsx'
import type {RuntimeTaskView} from '@cluskit/plugin-ops-store'
import type {UiState} from '../src/contract.ts'
import {assistantOnly,childLabel,taskLabel,type AssistantStore} from './model.ts'
import {reviewScope} from './card-review.ts'
import './assistant-menu.css'

type TimelineCall=<T>(method:'assistantTimeline'|'runtimeTask',request:object,signal:AbortSignal)=>Promise<T>
type Message={sessionId:string;kind:'input'|'reply';content:string;createdAt:number}
type Page={items:Message[];nextCursor?:string}

const workerState=(state:string)=>['queued','running','waiting','result_pending','completed','failed','interrupted','cancelled'].includes(state)?state:'unknown'

// This export is a task-state audit snapshot. Never serialize raw task titles,
// workspace names, job IDs, model configuration, replies or Worker reports.
export function auditSnapshot(state:UiState){
 return {
  scope:'当前运维任务及执行者状态快照',exportedAt:new Date().toISOString(),
  policyRevision:state.policy?.revision,pendingCount:state.pendingCount,
  tasks:state.items?.map((task,i)=>({
   number:i+1,updatedAt:task.updatedAt,revision:task.revision,controlRevision:task.controlRevision,
   status:taskLabel(task).text,secondary:taskLabel(task).secondary,accepted:task.accepted,
   worker:task.worker&&workerState(task.worker.state),
   children:task.children.map(child=>({kind:child.kind==='operation'?'operation':'subagent',status:childLabel(child).text,
    startedAt:child.startedAt,endedAt:child.endedAt})),
  })),
 }
}

// Runtime records also contain internal session IDs, private inputs and
// report text. Project only execution timing, outcomes and budget counters.
export async function taskHistory(sessionId:string,state:UiState,call:TimelineCall,signal:AbortSignal){
 const history=[]
 for(const [index,task] of (state.items??[]).entries()){
  if(!task.worker)continue
  signal.throwIfAborted()
  const view=await call<RuntimeTaskView>('runtimeTask',{sessionId,taskId:task.id,limit:50},signal)
  if(view.task.taskId!==task.id)throw Error('invalid_runtime_export')
  const {calls,reservedTokens,unknown}=view.budget
  history.push({number:index+1,budget:{calls,reservedTokens,unknown},limit:50,
   runs:view.runs.map(run=>({state:workerState(run.state),createdAt:run.createdAt,updatedAt:run.updatedAt,
    reports:view.reports.filter(row=>row.runId===run.runId).map(row=>({
     storedAt:row.storedAt,appliedAt:row.appliedAt,stale:row.staleReason!==null,
    })),
   })),
  })
 }
 return history
}

// Only user-visible display projections are conversation content. Do not copy
// raw DSH events, provider payloads, internal sessions or attachment bytes.
export async function conversationExport(sessionId:string,call:TimelineCall,signal:AbortSignal){
 const pages:Message[][]=[],seen=new Set<string>()
 let before:string|undefined
 do{
  signal.throwIfAborted()
  const page:Page=await call<Page>('assistantTimeline',{sessionId,limit:50,...before?{before}:{}},signal)
  if(page.items.some(row=>row.sessionId!==sessionId||!['input','reply'].includes(row.kind)))throw Error('invalid_assistant_export')
  pages.push(page.items)
  before=page.nextCursor
  if(before&&seen.has(before))throw Error('invalid_assistant_cursor')
  if(before)seen.add(before)
 }while(before)
 return pages.reverse().flatMap(items=>items.map(({kind,createdAt,content})=>({
  kind,createdAt,content:content
   .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,'[已脱敏]')
   .replace(/(?:authorization|password|passwd|secret|token|api[_-]?key|密码|口令|令牌|密钥)["']?\s*[:=：]\s*[^\r\n]*|\bBearer\s+\S+|\bsk-[a-z0-9_-]{8,}/giu,'[已脱敏]'),
 })))
}

// DSH calculates dockability from a probe. Floating mode withdraws the
// assistant's own gutter, without changing the shared DSH pin preference.
// Wait for its ResizeObserver to settle before using the native toggle.
function switchPanelMode(root:HTMLElement,live:()=>boolean,notify:(text:string)=>void){
 const probe=root.querySelector<HTMLElement>('[data-session-panel-probe]')
 if(!probe)return
 const floating=probe.offsetWidth>0
 root.toggleAttribute('data-cluskit-floating',floating)
 requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(!live()||!root.isConnected||!probe.isConnected)return
  const button=root.querySelector<HTMLButtonElement>('[data-session-panel-toggle]')
  if(button?.getAttribute('aria-expanded')==='false')button.click()
  if(!floating&&!probe.offsetWidth)notify('当前宽度不足以停靠，已使用浮窗。')
 }))
}

export function installAssistantMenu(ctx:Context,store:AssistantStore,settings:(section:'policy'|'mcp')=>void,call:TimelineCall){
 const sessions=ctx.get('sessions') as unknown as ISessions
 const files=ctx.get('fileActions' as never) as unknown as ReceiptFileActions|undefined
 const menus=ctx.contextMenus
 const source={subscribe:store.subscribe,getSnapshot:store.snapshot}
 const active=(sessionId:SessionId)=>{
  const s=store.snapshot()
  return ctx.layout.panelInfo.getSnapshot().activePanelId==='cluskit-assistant'&&assistantOnly(s)&&s.current===sessionId
 }
 // Web context menus place custom content between their built-in items
 // and the afterContent group. A heading must not be a disabled menu action.
 ctx.effect(()=>ctx.slots.inject('contextMenu.content',()=>ctx.slots.register({
  name:'contextMenu.content',key:'sessionHeader',
 },({target})=>target.kind==='sessionHeader'&&active(target.value.sessionId)?'运维扩展':null)),'Cluskit: assistant menu heading')
 ctx.effect(()=>menus.register({
  id:'cluskit.assistant',target:'sessionHeader',order:100,
  observe:()=>[source,sessions.list,ctx.layout.panelInfo],
  resolve:({sessionId})=>{
   if(!active(sessionId))return []
   const cwd=()=>{
    const list=sessions.list.getSnapshot(),summary=list.byId[sessionId]
    const path:unknown=Reflect.get(list.projectionsBySession[sessionId]?.values??summary?.projectionValues??{},'workingDirectory')
    return typeof path==='string'?path:summary?.cwd
   }
   const scope=()=>active(sessionId)?reviewScope(store.snapshot(),sessionId,sessionId):null
   const binding=scope(),disabled=!binding||!files?.save
   const save=async(conversation:boolean)=>{
    if(!binding||!files||scope()!==binding)throw Error('assistant_not_available')
    const abort=new AbortController()
    const invalidate=()=>{if(scope()!==binding)abort.abort()}
    const unsubscribe=store.subscribe(invalidate)
    try{
     const name=conversation?'cluskit-conversation.json':'cluskit-audit.json'
     const result=await files.save({name,url:'',mediaType:'application/json',read:async lifetime=>{
      const signal=AbortSignal.any([abort.signal,lifetime])
      const data=store.snapshot().data!
      const history=await taskHistory(sessionId,data,call,signal)
      const messages=conversation?await conversationExport(sessionId,call,signal):undefined
      signal.throwIfAborted()
      if(scope()!==binding)throw Error('assistant_binding_changed')
      return new Blob([JSON.stringify({...auditSnapshot(data),history,messages},null,2)],{type:'application/json'})
     }},files.canSaveAs?'saveAs':'download')
     if(result.status!=='cancelled')menus.notify(result.status==='requested'?'已请求下载':'文件已保存',true)
    }finally{unsubscribe()}
   }
   const root=document.querySelector<HTMLElement>('.cluskit-panel')
   const panel=root?.querySelector<HTMLButtonElement>('[data-session-panel-toggle]')
   const openTab=(kind:'cluskit-matter-detail'|'cluskit-resource-ledger'|'cluskit-files')=>{
    if(!active(sessionId))return
    const sidebar=ctx.get('sidebarRight') as unknown as {openTabIn?:(session:SessionId,kind:string,options?:object)=>void}|undefined
    sidebar?.openTabIn?.(sessionId as SessionId,kind)
   }
   return [
    {id:'panel',label:'切换会话面板停靠 / 浮窗',disabled:!panel||panel.getAttribute('aria-disabled')==='true',
     run:()=>{if(root&&active(sessionId))switchPanelMode(root,()=>active(sessionId),text=>menus.notify(text,true))}},
    {id:'conversation',label:'导出完整对话与任务轨迹',disabled,run:()=>save(true),failureLabel:'对话导出失败，请重新打开助手后重试。'},
    {id:'directory',label:'复制当前工作区路径',disabled:!cwd(),icon:{key:'workspace.copy'},run:async()=>{
     const path=active(sessionId)&&cwd()
     if(!path||!await writeClipboard(path))throw Error('copy_failed')
     menus.notify('工作区路径已复制',true)
    }},
    {id:'history',afterContent:true,label:'全部历史运维任务',run:()=>openTab('cluskit-matter-detail')},
    {id:'audit',label:'导出脱敏运维诊断包',afterContent:true,disabled,run:()=>save(false),failureLabel:'诊断包导出失败，请检查助手连接。'},
    {id:'settings',afterContent:true,label:'跳至「设置 → Cluskit 运维」',run:()=>{if(active(sessionId))settings('policy')}},
    {id:'ledger',afterContent:true,label:'打开统一资源台账',run:()=>openTab('cluskit-resource-ledger')},
    {id:'files',afterContent:true,label:'打开文件与暂存',run:()=>openTab('cluskit-files')},
   ]
  },
 }),'Cluskit: assistant header actions')
}
