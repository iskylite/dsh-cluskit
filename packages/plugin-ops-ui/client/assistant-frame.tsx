import {useEffect,useLayoutEffect,useMemo,useRef,useState,type ComponentType,type ReactNode} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {ConversationSessionHeaderSlotProps,ConversationSessionSlotProps,ViewTab,ConversationSlotProps,ConversationContentInputProps} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {IconChecklistOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import type {RightbarSeatProps,GuideBodyProps,SidebarRightGuideBox} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

import {AssistantTrajectory,type ActivityCall,type ActivityDock} from './assistant-trajectory.tsx'
import {requestActivityLocate} from './assistant-locate.ts'
import type {AssistantStore} from './model.ts'
import {withCardTail} from './biz-cards.tsx'
import {withAssistantFlow,withAssistantBubble,type StreamCall,type FeedbackCall} from './assistant-bubbles.tsx'
import {withAssistantInputBar,type AssistantComposerDeps} from './assistant-composer.tsx'

export const assistantTitle='运维助手'

// Only the assistant frame projects this tab. Never turn on the global
// developer option or select the host's request inspector for this view.
const activityView='cluskit-activity'
function activityTabs({useConversationViews}:Pick<ConversationSessionHeaderSlotProps,'useConversationViews'>){
 const native=useConversationViews(value=>value)
 const tabs=useMemo<readonly ViewTab[]>(()=>{
  const rest=native.filter(t=>t.id!=='trajectory'&&t.id!==activityView)
  rest.splice(Math.max(0,rest.findIndex(t=>t.id==='chat')+1),0,{id:activityView,label:'轨迹'})
  return rest
 },[native])
 const project:typeof useConversationViews=select=>select(tabs)
 return {useConversationViews:project}
}

// This is the assistant entry label, not a title generated for a task or a new chat.
// Scope the title override to the breadcrumb reader. The workspace list and
// other sessions keep their actual names.
function headerProps({sessionId,useSessions,...props}:ConversationSessionHeaderSlotProps){
 const titled:typeof useSessions=(select,equal)=>useSessions(list=>{
  const summary=list.byId[sessionId]
  return select(summary?{...list,byId:{...list.byId,[sessionId]:{...summary,displayTitle:assistantTitle}}}:list)
 },equal)
 return {hideChrome:false,useSessions:titled,...activityTabs(props)}
}

// A task detail may ask the assistant to reveal its own record. The request is
// stored before the view switch so the trajectory can read it on mount, and the
// header owns the switch because only this slot may select a Conversation view.
function useActivityLocate({sessionId,selectView}:Pick<ConversationSessionHeaderSlotProps,'sessionId'|'selectView'>){
 useEffect(()=>{
  const locate=(event:Event)=>{
   if(!(event instanceof CustomEvent))return
   const detail=event.detail as {sessionId?:unknown;taskId?:unknown;eventId?:unknown}|undefined
   if(!detail||detail.sessionId!==sessionId||typeof detail.taskId!=='string'||!detail.taskId)return
   requestActivityLocate(sessionId,{taskId:detail.taskId,...typeof detail.eventId==='string'&&detail.eventId?{eventId:detail.eventId}:{}})
   selectView(activityView)
  }
  window.addEventListener('cluskit-ui:trajectory-locate',locate)
  return ()=>window.removeEventListener('cluskit-ui:trajectory-locate',locate)
 },[sessionId,selectView])
 return {}
}

// Extend only the assistant's guide. A guide entry is never a task grant.
const matter:SidebarRightGuideBox={
 id:'matter',kind:'cluskit-matter-detail',providerId:'cluskit-matter-detail',order:30,
 title:()=> '事项详情',description:()=> '查看运维任务、执行进展与回执',icon:IconChecklistOutlineRegular,
}
function guideProps({useGuideEntries}:GuideBodyProps){
 const entries:typeof useGuideEntries=(select)=>{
  const native=useGuideEntries(value=>value)
  return select(useMemo(()=>[...native,matter],[native]))
 }
 return {useGuideEntries:entries}
}

// Global sidebar commands target the main workspace. Use the retained
// session's own DockKit store for the assistant's strip controls.
function useRightbarProps(props:RightbarSeatProps,sidebar:Context['sidebarRight']){
 const {sessionId,actions,useStore,viewportWidth}=props
 const fullscreen=useStore(state=>state.bySession[sessionId]?.layout.mode==='fullscreen')
 // The assistant owns a retained rightbar, not the active workspace's sidebar.
 // Return to the conversation only when this panel actually covers it.
 useEffect(()=>{
  if(!fullscreen&&viewportWidth>=768)return
  const reveal=(event:Event)=>{
   if(event instanceof CustomEvent&&event.detail===sessionId)actions.setExpanded(sessionId,false)
  }
  window.addEventListener('cluskit-ui:reveal-conversation',reveal)
  return ()=>window.removeEventListener('cluskit-ui:reveal-conversation',reveal)
 },[actions,sessionId,viewportWidth,fullscreen])
 return {
  openTab:((kind,options)=>sidebar.openTabIn(sessionId,kind,options)) as RightbarSeatProps['openTab'],
  splitPane:((pane)=>actions.splitPane(sessionId,pane)) as RightbarSeatProps['splitPane'],
  toggleFullscreen:()=>actions.setFullscreen(sessionId,!fullscreen&&viewportWidth>=768,viewportWidth<768),
 }
}

// conversation.content is a factory, outside the header's child-slot tree.
// Supply only this occurrence's views. Keep the native width control untouched.
function useConversationBody({renderSlot,renderFactorySlot}:ConversationSlotProps){
 const views=useMemo(()=>function AssistantViews(){
  const render=renderSlot as unknown as (name:string,owner:object)=>ReactNode
  return render('cluskit.conversation.session',{})
 },[renderSlot])
 return {openWorkspace:async()=>{},renderFactorySlot:(key:'conversation.content',input:ConversationContentInputProps,options:{slots?:object})=>
  renderFactorySlot(key,input,{...options,slots:{...options?.slots,views}})}
}

// DSH allows only one declarer per child slot. Mount the native frame,
// assistant native InputBar and sidebar under panel-local names, retaining DSH's stores.
export function mountAssistantFrame(
 slots:SlotRegistry,
 sidebar:Context['sidebarRight'],
 call:StreamCall&ActivityCall&FeedbackCall,
 assistantStore:AssistantStore,
 dock:ActivityDock,
 composerDeps:AssistantComposerDeps,
){
 type Key=Parameters<SlotRegistry['entriesOfSlot']>[0]
 type Render=(key:string,...args:unknown[])=>ReactNode
 type Props={renderSlot:Render;renderSlotChain?:Render}
 const releases:(()=>void)[]=[]
 const local=(key:string)=>'cluskit.'+key
 const register=slots.register as (options:object,component:ComponentType<Props>)=>()=>void

 function mount(key:Key,name:string){
  for(const entry of slots.entriesOfSlot(key)){
   const {component,children,options,store,locale,inject,select}=entry
   if(key==='conversation.view'&&options.id==='trajectory')continue
   if(key==='conversation.session.header.actions'&&options.id==='agent-preset')continue
   const childKeys=Object.keys(children??{}) as Key[]
   const Component=component as ComponentType<Props>
   const View=childKeys.length?(props:Props)=><Component {...{
    ...props,renderSlot:(child:string,...args:unknown[])=>props.renderSlot(local(child),...args),
    ...(props.renderSlotChain?{renderSlotChain:(child:string,...args:unknown[])=>props.renderSlotChain!(local(child),...args)}:{}),
    ...(key==='main.conversation'?useConversationBody(props as unknown as ConversationSlotProps):{}),
    ...(key==='conversation.session'?activityTabs(props as unknown as ConversationSessionSlotProps):{}),
    ...(key==='conversation.session.header'?headerProps(props as unknown as ConversationSessionHeaderSlotProps):{}),
    ...(key==='conversation.session.header'?useActivityLocate(props as unknown as Pick<ConversationSessionHeaderSlotProps,'sessionId'|'selectView'>):{}),
    ...(key==='sidebar.right.pane.tab'&&children?.['sidebar.right.tab.guide']?guideProps(props as unknown as GuideBodyProps):{}),
    ...(key==='rightbar.session'?useRightbarProps(props as unknown as RightbarSeatProps,sidebar):{}),
   }}/>:Component
   function Session(props:Props){
    const current=props as unknown as ConversationSessionSlotProps
    const selected=current.useStore(s=>s.view)
    const session=current.useSession(s=>s),conversation=current.useConversation(s=>s)
    // The host omits every view on a blank draft. Keep the original session
    // mounted for draft persistence; observations need not have chat turns.
    const blank=session.blank&&!session.running&&!session.promptAttempted&&!conversation.activeTargets.size
    return <><View {...props}/>{blank&&selected===activityView&&
     <AssistantTrajectory key={current.sessionId} sessionId={current.sessionId} call={call} store={assistantStore} dock={dock}/>}</>
   }
   releases.push(register.call(slots,{
    name,...options,store,locale,inject,select,
    children:children&&{
     ...Object.fromEntries(childKeys.map(child=>[local(child),children[child]])),
     ...(key==='main.conversation'?{'cluskit.conversation.session':{kind:'single',scope:'session'}}:{}),
    },
   },key==='conversation.session'?Session:key==='conversation.chat.flow'?withAssistantFlow(View,call,assistantStore):
     key==='conversation.chat.node'&&options.key==='assistant-step'?withAssistantBubble(View):
     key==='conversation.chat.node'&&options.key==='turn-tail'?withCardTail(View):View))
   for(const child of childKeys)mount(child,local(child))
  }
 }

 function mountNativeInputBar(){
  const stockBar=slots.entriesOfSlot('conversation.composer.bar')[0]
  if(!stockBar)return
  const BarComponent=withAssistantInputBar(stockBar.component as never,composerDeps) as unknown as ComponentType<Props>
  const attachmentsSpec=stockBar.children?.['conversation.input.attachments']
  const overlaySpec=stockBar.children?.['conversation.input.overlay']
  const children={
   ...(attachmentsSpec?{'cluskit.conversation.input.attachments':attachmentsSpec}:{}),
   ...(overlaySpec?{'cluskit.conversation.input.overlay':overlaySpec}:{}),
  }
  releases.push(register.call(slots,{
   name:'cluskit.conversation.composer.bar',
   ...stockBar.options,
   store:stockBar.store,
   locale:stockBar.locale,
   inject:stockBar.inject,
   children:Object.keys(children).length?children:undefined,
  },BarComponent))
  if(attachmentsSpec)mount('conversation.input.attachments','cluskit.conversation.input.attachments')
  if(overlaySpec)mount('conversation.input.overlay','cluskit.conversation.input.overlay')
  const stockOverlay=slots.entriesOfSlot('conversation.input.overlay').find(e=>e.options.id==='slash-menu')
  if(stockOverlay){
   const StockOverlay=stockOverlay.component as unknown as ComponentType<Props>
   const DormantOverlayGuard=((props:Props)=>{
    const anchorRef=useRef<HTMLSpanElement>(null)
    const [mode,setMode]=useState<'unknown'|'active'|'dormant'>('unknown')
    useLayoutEffect(()=>{
     const el=anchorRef.current
     if(!el)return
     setMode(el.closest('.cluskit-panel')&&!el.closest('.cluskit-composer')?'dormant':'active')
    },[])
    if(mode==='dormant')return null
    if(mode==='unknown')return <span ref={anchorRef} hidden aria-hidden="true"/>
    return <StockOverlay {...props}/>
   }) as unknown as ComponentType<Props>
   releases.push(register.call(slots,{
    ...stockOverlay.options,
    name:'conversation.input.overlay',
    priority:(stockOverlay.options.priority??0)-1,
    store:stockOverlay.store,
    locale:stockOverlay.locale,
    inject:stockOverlay.inject,
    select:stockOverlay.select,
   },DormantOverlayGuard))
  }
 }

 const dispose=()=>{for(const release of releases.reverse())release()}
 try{
  mount('main.conversation','cluskit.conversation')
  mount('conversation.session','cluskit.conversation.session')
  mount('rightbar.session','cluskit.rightbar')
  mountNativeInputBar()
  releases.push(register.call(slots,{name:local('conversation.view'),id:activityView,order:10,label:'轨迹'},
   (({sessionId}:{sessionId:string})=><AssistantTrajectory key={sessionId} sessionId={sessionId} call={call} store={assistantStore} dock={dock}/>) as unknown as ComponentType<Props>))
 }catch(error){dispose();throw error}
 return dispose
}
