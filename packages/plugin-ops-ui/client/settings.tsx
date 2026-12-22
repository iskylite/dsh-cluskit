import {useEffect,useState,useSyncExternalStore} from 'react'
import {IconSlidersTwoOutlineRegular,SegmentedTabs,type SegmentedTab} from '@deepseek-ai/dsh-client-ui-primitives'
import type {Context} from '@deepseek-ai/cordis'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import {assistantOnly,type AssistantStore} from './model.ts'
import {ExternalSensingAndDefaults} from './settings-discovery.tsx'
import {McpSettings} from './settings-mcp.tsx'
import {LocalCredentialVault} from './settings-credentials.tsx'
import {PolicySettings} from './settings-policy.tsx'
import {SkillSettings} from './settings-skills.tsx'
import {BackupSettings,type BackupSettingsCall} from './settings-backup.tsx'
import {TemplatesSettings} from './settings-templates.tsx'
import './settings.css'

const tabs={mcp:'MCP 与能力开放',templates:'基线与组合模板',policy:'模型与并发策略',skills:'Skill 管理',recovery:'备份与恢复'} as const
type Page=keyof typeof tabs
type BuildStatus={running:string;restartRequired:boolean}
const tab=(value:Page):SegmentedTab<Page>=>({value,label:tabs[value],id:'cluskit-tab-'+value,panelId:'cluskit-pane-'+value})
const tabItems=[tab('mcp'),tab('templates'),tab('policy'),tab('skills'),tab('recovery')] as const
const navId='cluskit-ops'
const dialog=()=>document.querySelector<HTMLElement>('[role=dialog][data-shortcut-modal=settings]')
// The host exposes no section opener to settings.section, and the row has no
// section id in the DOM. Mark our native icon, not the translated label or glyph.
const navIconClass='cluskit-settings-nav-icon'
const nav=()=>dialog()?.querySelector('nav button .'+navIconClass)?.closest('button')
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
 let pending:Page|undefined,pendingSeed:string|null=null,pendingDraft:{specId:string;version:number}|null=null,setOpen:((page:Page)=>void)|undefined,disposeJump:(()=>void)|undefined
 function Settings({close}:{close:()=>void}){
  const [page,set]=useState<Page>(()=>pending??'mcp')
  const [seedRef,setSeedRef]=useState<string|null>(()=>pendingSeed)
  const [draftRef,setDraftRef]=useState<{specId:string;version:number}|null>(()=>pendingDraft)
  const [modelNavError,setError]=useState(false)
  const [build,setBuild]=useState<BuildStatus|null>(null)
  const data=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  const [life]=useState(()=>new AbortController())
  useEffect(()=>{pending=undefined;pendingSeed=null;pendingDraft=null;setOpen=set;return()=>{
   setOpen=undefined;life.abort()
   window.dispatchEvent(new Event('cluskit-ui:settings-closed'))
  }},[life])
  useEffect(()=>{const h=(e:Event)=>{const d=(e as CustomEvent<{objectRef?:string}>).detail;if(typeof d?.objectRef==='string')setSeedRef(d.objectRef)};window.addEventListener('cluskit-ui:seed-template',h);return()=>window.removeEventListener('cluskit-ui:seed-template',h)},[])
  useEffect(()=>{const h=(e:Event)=>{const d=(e as CustomEvent<{specId?:string;version?:number}>).detail;if(typeof d?.specId==='string'&&typeof d?.version==='number')setDraftRef({specId:d.specId,version:d.version})};window.addEventListener('cluskit-ui:open-config-draft',h);return()=>window.removeEventListener('cluskit-ui:open-config-draft',h)},[])
  useEffect(()=>{
   let pendingCheck:AbortController|undefined
   const refresh=()=>{
    if(document.hidden)return
    pendingCheck?.abort()
    const check=new AbortController()
    pendingCheck=check
    void call<BuildStatus|null>('cluskit.ui/buildStatus',{},check.signal).then(status=>{
     if(!check.signal.aborted)setBuild(status)
    }).catch(()=>{/* An older host can still serve the settings without build metadata. */})
   }
   refresh()
   window.addEventListener('focus',refresh)
   document.addEventListener('visibilitychange',refresh)
   return ()=>{
    pendingCheck?.abort()
    window.removeEventListener('focus',refresh)
    document.removeEventListener('visibilitychange',refresh)
   }
  },[])
  const openNativeModels=()=>{
   const button=Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('nav button')??[]).find(b=>names.has(b.textContent?.trim()??''))
   if(button){setError(false);button.click()}else setError(true)
  }
  const review=(sessionId:string,taskId:string)=>{
   if(!assistantOnly(store.snapshot())||store.snapshot().current!==sessionId)return
   close();window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{sessionId,taskId},cancelable:true}))
  }
  return <div className="cluskit-settings" data-testid="cluskit-settings">
   <div className="cluskit-settings-sticky">
    {build?.restartRequired&&<p className="cluskit-settings-restart" role="status">插件已更新，请完全退出并重新打开 DSH 以加载新版本。</p>}
    <SegmentedTabs items={tabItems} value={page} onChange={id=>{setError(false);set(id)}} label="Cluskit 运维设置" className="cluskit-settings-tabs" size="sm"/>
   </div>
   <section role="tabpanel" id={'cluskit-pane-'+page} aria-labelledby={'cluskit-tab-'+page}>
    {page==='mcp'&&<><McpSettings connection={connection}/><LocalCredentialVault call={call as never}/><ExternalSensingAndDefaults call={call} connection={connection} quarantined={!!data.data?.recovery.quarantined}/></>}
    {page==='templates'&&<TemplatesSettings call={call} seedObjectRef={seedRef} draftRef={draftRef} quarantined={!!data.data?.recovery.quarantined} onClose={close}/>}
    {page==='policy'&&<PolicySettings call={call} openNativeModels={openNativeModels} onSaved={store.refresh}/>}
    {page==='recovery'&&<BackupSettings call={backup} onReleased={store.refresh} {...assistantOnly(data)?{onReview:review}:{}}/>}
    {page==='skills'&&<SkillSettings call={call} signal={life.signal} quarantined={!!data.data?.recovery.quarantined}/>}
    {modelNavError&&<p role="alert">未找到宿主模型设置页，请从设置左栏选择模型。</p>}
   </section>
   {build?.running&&<p className="cluskit-settings-build">{build.running}</p>}
  </div>
 }
 ctx.effect(()=>{const jump=(e:Event)=>{
  if(!(e instanceof CustomEvent)||!assistantOnly(store.snapshot())||!(e.detail?.section==='policy'||e.detail?.section==='recovery'||e.detail?.section==='mcp'||e.detail?.section==='templates'||e.detail?.section==='skills'))return
  const chosen=e.detail.section as Page
  const seed=(e.detail as {seedObjectRef?:unknown}).seedObjectRef
  if(typeof seed==='string'){pendingSeed=seed;window.dispatchEvent(new CustomEvent('cluskit-ui:seed-template',{detail:{objectRef:seed}}))}
  const dd=e.detail as {draftSpecId?:unknown;draftVersion?:unknown}
  if(typeof dd.draftSpecId==='string'&&typeof dd.draftVersion==='number'){pendingDraft={specId:dd.draftSpecId,version:dd.draftVersion};window.dispatchEvent(new CustomEvent('cluskit-ui:open-config-draft',{detail:pendingDraft}))}
  // Let the M9 caller open the standard launcher unless the shell is already open.
  disposeJump?.();pending=chosen
  if(setOpen){e.preventDefault();setOpen(chosen);pending=undefined;return}
  const observe=new MutationObserver(()=>{const button=nav();if(!button)return;button.click();stop(false)})
  const timeout=setTimeout(()=>stop(true),8000)
  const stop=(expire=true)=>{observe.disconnect();clearTimeout(timeout);disposeJump=undefined;if(expire)pending=undefined}
  disposeJump=stop;observe.observe(document.body,{childList:true,subtree:true})
  if(dialog()){e.preventDefault();const button=nav();if(button){button.click();stop(false)}}
 };window.addEventListener('cluskit-ui:settings',jump);return()=>{disposeJump?.();window.removeEventListener('cluskit-ui:settings',jump)}},'cluskit: native settings deep link')
 registerSettingsSection(slots,Settings)
}

export function installUnavailableSettings(slots:SlotRegistry){
 registerSettingsSection(slots,()=><section className="cluskit-settings" role="status" data-testid="cluskit-assistant-unavailable">
  <p>运维助手未启用，仅普通会话可用。</p>
  <p>当前宿主未提供助手所需的原生输入接口。</p>
 </section>)
}

function registerSettingsSection(slots:SlotRegistry,Settings:(props:{close:()=>void})=>React.ReactElement){
 slots.inject('settings.section',()=>slots.register({name:'settings.section',id:navId,order:72,label:()=> 'Cluskit 运维'},Settings))
 slots.inject('settings.section.icon',()=>slots.register({name:'settings.section.icon',id:navId},({size})=>
  <IconSlidersTwoOutlineRegular size={size} className={navIconClass}/>))
}
