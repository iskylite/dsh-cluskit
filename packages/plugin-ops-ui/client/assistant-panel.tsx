import {useLayoutEffect,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {SessionReference} from '@deepseek-ai/dsh-api-session-controller/client'
import type {PropsRenderSlots} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

type SidebarRightBridgeTarget=Pick<Context['sidebarRight'],'mounted'|'openResource'|'openTab'|'close'>
 &Partial<Pick<Context['sidebarRight'],'openResourceIn'|'openTabIn'|'closeIn'>>

// While the assistant panel is active, DSH sets sidebarRight.mounted to undefined
// because layout.panelInfo.activePanelId !== null. Route native sidebarRight actions
// (e.g. clicking a file link inside ChatView) into the assistant's retained rightbar.
export function bridgeAssistantSidebarRight(
 sidebar:SidebarRightBridgeTarget,
 resolveAssistantSession:()=>SessionId|undefined,
):()=>void{
 const keys=['openResource','openTab','close'] as const
 const ownDescriptors=new Map<(typeof keys)[number],PropertyDescriptor|undefined>()
 for(const key of keys)ownDescriptors.set(key,Object.getOwnPropertyDescriptor(sidebar,key))

 const origOpenResource=sidebar.openResource
 const origOpenTab=sidebar.openTab
 const origClose=sidebar.close

 const targetSession=():SessionId|undefined=>
  sidebar.mounted.getSnapshot()===undefined?resolveAssistantSession():undefined

 const openResource:SidebarRightBridgeTarget['openResource']=(address,options)=>{
  const sid=targetSession()
  if(sid!==undefined&&typeof sidebar.openResourceIn==='function'){
   sidebar.openResourceIn(sid,address,options)
   return
  }
  origOpenResource.call(sidebar,address,options)
 }
 const openTab:SidebarRightBridgeTarget['openTab']=(kind,options)=>{
  const sid=targetSession()
  if(sid!==undefined&&typeof sidebar.openTabIn==='function'){
   sidebar.openTabIn(sid,kind,options)
   return
  }
  origOpenTab.call(sidebar,kind,options)
 }
 const close:SidebarRightBridgeTarget['close']=(tabId)=>{
  const sid=targetSession()
  if(sid!==undefined&&typeof sidebar.closeIn==='function'){
   sidebar.closeIn(sid,tabId)
   return
  }
  origClose.call(sidebar,tabId)
 }

 Object.defineProperty(sidebar,'openResource',{value:openResource,configurable:true,writable:true,enumerable:false})
 Object.defineProperty(sidebar,'openTab',{value:openTab,configurable:true,writable:true,enumerable:false})
 Object.defineProperty(sidebar,'close',{value:close,configurable:true,writable:true,enumerable:false})

 return ()=>{
  for(const key of keys){
   const desc=ownDescriptors.get(key)
   if(desc)Object.defineProperty(sidebar,key,desc)
   else delete (sidebar as Record<string,unknown>)[key]
  }
 }
}

// The main rightbar follows the selected workspace. Keep the assistant's
// navigation grants tied to its retained SessionProvider instead.
export class AssistantPanel {
 private ref?:SessionReference|undefined
 private listeners=new Set<()=>void>()
 private emit(){for(const listener of this.listeners)listener()}
 readonly mounted={
  getSnapshot:()=>this.ref?.sessionId,
  subscribe:(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)}},
 }
 bind(ref:SessionReference){
  this.ref=ref;this.emit()
  return ()=>{if(this.ref===ref){this.ref=undefined;this.emit()}}
 }
}

// The panel reference already holds the session for every mounted tab.
const retainTab=()=>()=>{}
export function AssistantRightbar({reference,renderSlot,viewportWidth}:Pick<PropsRenderSlots<'cluskit.rightbar'>,'renderSlot'>&{reference:SessionReference;viewportWidth:number}):ReactNode{
 const column=document.querySelector<HTMLElement>('[data-rightbar-col]')
 const [width,setWidth]=useState(column?.clientWidth||380)
 useLayoutEffect(()=>{
  if(!column)return
  const observer=new ResizeObserver(()=>{
   if(column.clientWidth)setWidth(column.clientWidth)
  })
  observer.observe(column)
  return ()=>observer.disconnect()
 },[column])
 if(!column)return null
 return createPortal(<div data-cluskit-panel-session={reference.sessionId}>
  {renderSlot('cluskit.rightbar',{active:true,retainTab,width,viewportWidth,canShow:true})}
 </div>,column)
}
