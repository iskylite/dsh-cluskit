import {useLayoutEffect,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import type {SessionReference} from '@deepseek-ai/dsh-api-session-controller/client'
import type {PropsRenderSlots} from '@deepseek-ai/dsh-client-ui-slots/client'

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
