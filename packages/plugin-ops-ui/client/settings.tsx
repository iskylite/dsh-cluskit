import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import {assistantOnly,type AssistantStore} from './model.ts'
import {DiscoverySettings} from './settings-discovery.tsx'
import {McpSettings} from './settings-mcp.tsx'
import {PolicySettings} from './settings-policy.tsx'
import {SkillSettings} from './settings-skills.tsx'
import {BackupSettings,type BackupSettingsCall} from './settings-backup.tsx'
import './settings.css'

const tabs={mcp:'受控 MCP 管理',policy:'模型策略',recovery:'备份与恢复',skills:'Skill 管理'} as const
type Page=keyof typeof tabs
const navId='cluskit-ops'
const dialog=()=>document.querySelector<HTMLElement>('[role=dialog][data-shortcut-modal=settings]')
const nav=()=>dialog()?.querySelector<HTMLElement>('[data-cluskit-settings-glyph]')?.closest('button')
const names=new Set(['Models','模型','模型设定','模型設定','モデル','Modelos','Modèles','Modelle','Модели'])
export function installSettings(ctx:Context,store:AssistantStore){
 const slots=ctx.get('slots') as unknown as SlotRegistry
 const connection=ctx.get('connection') as unknown as ConnectionHandle
 const call=async<T,>(route:string,input:object,signal?:AbortSignal):Promise<T>=>{
  const res=await connection.rpc.call('/api',route,{args:{request:input}},signal)
  if(!res.ok)throw new Error([res.error.code,res.error.message].filter(x=>typeof x==='string').join(' ').slice(0,600))
  return res.value as T
 }
 const backup:BackupSettingsCall=(method,input,signal)=>call('cluskit.store/'+method,input,signal)
 let pending:Page|undefined,setOpen:((page:Page)=>void)|undefined,disposeJump:(()=>void)|undefined
 function Settings({close}:{close:()=>void}){
  const [page,set]=useState<Page>(()=>pending??'mcp')
  const [modelNavError,setError]=useState(false)
  const data=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  const buttons=useRef<Partial<Record<Page,HTMLButtonElement|null>>>({})
  const [life]=useState(()=>new AbortController())
  useEffect(()=>{pending=undefined;setOpen=set;return()=>{setOpen=undefined;life.abort()}},[life])
  const openNativeModels=()=>{
   const button=Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('nav button')??[]).find(b=>names.has(b.textContent?.trim()??''))
   if(button){setError(false);button.click()}else setError(true)
  }
  const review=(sessionId:string,taskId:string)=>{
   if(!assistantOnly(store.snapshot())||store.snapshot().current!==sessionId)return
   close();window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{sessionId,taskId},cancelable:true}))
  }
  return <div className="cluskit-settings" data-testid="cluskit-settings">
   <div role="tablist" aria-label="Cluskit 运维设置" className="cluskit-settings-tabs">
   {(Object.keys(tabs) as Page[]).map((id,i,ids)=><button key={id} ref={b=>{buttons.current[id]=b}} type="button" role="tab" id={'cluskit-tab-'+id} aria-controls={'cluskit-pane-'+id}
    aria-selected={id===page} tabIndex={id===page?0:-1} onClick={()=>{setError(false);set(id)}}
    onKeyDown={e=>{const next=e.key==='ArrowRight'?ids[(i+1)%ids.length]:e.key==='ArrowLeft'?ids[(i+ids.length-1)%ids.length]:e.key==='Home'?ids[0]:e.key==='End'?ids.at(-1):undefined
    if(next){e.preventDefault();setError(false);set(next);buttons.current[next]?.focus()}}}>{tabs[id]}</button>)}</div>
   <section role="tabpanel" id={'cluskit-pane-'+page} aria-labelledby={'cluskit-tab-'+page}>
    {page==='mcp'&&<><McpSettings connection={connection}/><DiscoverySettings connection={connection}/></>}
    {page==='policy'&&<PolicySettings call={call} openNativeModels={openNativeModels} onSaved={store.refresh}/>}
    {page==='recovery'&&<BackupSettings call={backup} onReleased={store.refresh} {...assistantOnly(data)?{onReview:review}:{}}/>}
    {page==='skills'&&<SkillSettings call={call} signal={life.signal} quarantined={!!data.data?.recovery.quarantined}/>}
    {modelNavError&&<p role="alert">未找到宿主模型设置页，请从设置左栏选择模型。</p>}
   </section></div>
 }
 ctx.effect(()=>{const jump=(e:Event)=>{
  if(!(e instanceof CustomEvent)||!assistantOnly(store.snapshot())||!(e.detail?.section==='policy'||e.detail?.section==='recovery'))return
  const chosen=e.detail.section as Page
  // Let the M9 caller open the standard launcher unless the shell is already open.
  disposeJump?.();pending=chosen
  if(setOpen){e.preventDefault();setOpen(chosen);pending=undefined;return}
  const observe=new MutationObserver(()=>{const button=nav();if(!button)return;button.click();stop(false)})
  const timeout=setTimeout(()=>stop(true),8000)
  const stop=(expire=true)=>{observe.disconnect();clearTimeout(timeout);disposeJump=undefined;if(expire)pending=undefined}
  disposeJump=stop;observe.observe(document.body,{childList:true,subtree:true})
  if(dialog()){e.preventDefault();nav()?.click();stop(false)}
 };window.addEventListener('cluskit-ui:settings',jump);return()=>{disposeJump?.();window.removeEventListener('cluskit-ui:settings',jump)}},'cluskit: native settings deep link')
 slots.inject('settings.section',()=>slots.register({name:'settings.section',id:navId,order:72,label:()=> 'Cluskit 运维'},Settings))
 slots.inject('settings.section.icon',()=>slots.register({name:'settings.section.icon',id:navId},({size})=>
  <svg data-cluskit-settings-glyph="" aria-hidden="true" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
   <path d="M3 5h14M3 10h14M3 15h14M7 3v4m6 1v4m-5 1v4"/></svg>))
}
