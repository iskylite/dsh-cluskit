import {useCallback,useEffect,useMemo,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import type {Context} from '@deepseek-ai/cordis'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {ComposerChainProps,ConversationSessionHeaderSlotProps,ConversationSessionSlotProps,ViewTab,ConversationSlotProps,ConversationContentInputProps} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {IconChecklistOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import type {RightbarSeatProps,GuideBodyProps,SidebarRightGuideBox} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

import {AssistantTrajectory,type ActivityCall,type ActivityDock} from './assistant-trajectory.tsx'
import {requestActivityLocate} from './assistant-locate.ts'
import type {AssistantStore} from './model.ts'
import {withCardTail} from './biz-cards.tsx'
import {withAssistantFlow,withAssistantBubble,type StreamCall,type FeedbackCall} from './assistant-bubbles.tsx'
import {withAssistantInputBar,type AssistantComposerDeps} from './assistant-composer.tsx'

export const assistantTitle='运维助手'

const blockedHeaderActions=new Set(['agent-preset','delete-session','archive-session','session-trash'])

// Only the assistant frame projects this tab. Never turn on the global
// developer option or select the host's request inspector for this view.
const activityView='cluskit-activity'
function activityTabs({useConversationViews}:Pick<ConversationSessionHeaderSlotProps,'useConversationViews'>){
 const native=useConversationViews(value=>value)
 const tabs=useMemo<readonly ViewTab[]>(()=>{
  const chat=native.find(t=>t.id==='chat')
  return [...(chat?[chat]:[]),{id:activityView,label:'轨迹'}]
 },[native])
 const project:typeof useConversationViews=select=>select(tabs)
 return {useConversationViews:project}
}

type HeaderFrameSlotProps={
 useSession:<T>(select:(session:{blank?:boolean}|undefined)=>T,equal?:(a:T,b:T)=>boolean)=>T
}

// Keep native non-blank header geometry (76px height + bottom divider)
// while the assistant session is blank, matching hideChrome:false below.
function useHeaderFrameProps({useSession}:HeaderFrameSlotProps){
 const raw=useSession(s=>s)
 const session=useMemo(()=>(raw?.blank?{...raw,blank:false}:raw),[raw])
 const project:HeaderFrameSlotProps['useSession']=select=>select(session)
 return {useSession:project}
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
   const detail=event.detail as {sessionId?:unknown;taskId?:unknown;eventId?:unknown;inputId?:unknown;openTraceDetail?:unknown}|undefined
   if(!detail||detail.sessionId!==sessionId)return
   const taskId=typeof detail.taskId==='string'&&detail.taskId?detail.taskId:undefined
   const eventId=typeof detail.eventId==='string'&&detail.eventId?detail.eventId:undefined
   const inputId=typeof detail.inputId==='string'&&detail.inputId?detail.inputId:undefined
   const openTraceDetail=detail.openTraceDetail===true
   if(!taskId&&!eventId&&!inputId&&!openTraceDetail)return
   requestActivityLocate(sessionId,{
    ...(taskId?{taskId}:{}),
    ...(eventId?{eventId}:{}),
    ...(inputId?{inputId}:{}),
    ...(openTraceDetail?{openTraceDetail:true}:{}),
   })
   selectView(activityView)
  }
  const openChat=(event:Event)=>{
   if(!(event instanceof CustomEvent))return
   const detail=event.detail as {sessionId?:unknown}|undefined
   if(!detail||detail.sessionId!==sessionId)return
   selectView('chat')
  }
  window.addEventListener('cluskit-ui:trajectory-locate',locate)
  window.addEventListener('cluskit-ui:open-chat',openChat)
  return ()=>{
   window.removeEventListener('cluskit-ui:trajectory-locate',locate)
   window.removeEventListener('cluskit-ui:open-chat',openChat)
  }
 },[sessionId,selectView])
 return {}
}

// Extend only the assistant's guide with the two V2 ops cards (dynamic counts).
// A guide entry is never a task grant; native workspace entries stay untouched.
function createGuideProps(store:AssistantStore,rpcCall:unknown){
 const rpc=rpcCall as <T>(method:string,request:object,signal?:AbortSignal)=>Promise<T>
 return function guideProps({useGuideEntries}:GuideBodyProps){
  const entries:typeof useGuideEntries=(select)=>{
   const snap=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const sessionId=snap.current
   const [assets,setAssets]=useState<number|null>(null)
   useEffect(()=>{
    if(!sessionId)return
    const controller=new AbortController()
    const read=()=>{
     void rpc<{nodes?:{kind?:string}[]}>('ledgerNodes',{sessionId},controller.signal).then(result=>{
      if(!controller.signal.aborted)setAssets((result?.nodes??[]).filter(node=>node.kind==='node').length)
     }).catch(()=>{if(!controller.signal.aborted)setAssets(null)})
    }
    read()
    window.addEventListener('cluskit-ui:settings-closed',read)
    return ()=>{controller.abort();window.removeEventListener('cluskit-ui:settings-closed',read)}
   },[sessionId])
   const running=snap.data?.counts?.running??0
   const pending=snap.data?.counts?.pending??0
   const native=useGuideEntries(value=>value)
   return select(useMemo<SidebarRightGuideBox[]>(()=>[
    ...native,
    {id:'cluskit-resource-ledger',kind:'cluskit-resource-ledger',providerId:'cluskit-resource-ledger',order:31,
     title:()=>`统一资源台账 ${assets??0} 台 ›`,description:()=>'',icon:IconChecklistOutlineRegular},
    {id:'matter',kind:'cluskit-matter-detail',providerId:'cluskit-matter-detail',order:32,
     title:()=>`任务详情与管控 ${running} 运行中${pending?` · ${pending} 待处理`:''}`,description:()=> '查看运维任务、执行进展与回执',icon:IconChecklistOutlineRegular},
    {id:'cluskit-files',kind:'cluskit-files',providerId:'cluskit-files',order:33,
     title:()=>'文件与暂存',description:()=>'查看本会话上传文件与远端暂存',icon:IconChecklistOutlineRegular},
   ],[native,assets,running,pending]))
  }
  return {useGuideEntries:entries}
 }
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
// Route it to the assistant's cloned factory so no dormant fallback InputBar mounts.
function useConversationBody({renderSlot,renderFactorySlot}:ConversationSlotProps,contentFactory:string){
 const views=useMemo(()=>function AssistantViews(){
  const render=renderSlot as unknown as (name:string,owner:object)=>ReactNode
  return render('cluskit.conversation.session',{})
 },[renderSlot])
 return {openWorkspace:async()=>{},renderFactorySlot:(key:'conversation.content',input:ConversationContentInputProps,options:{slots?:object})=>
  renderFactorySlot(contentFactory as typeof key,input,{...options,slots:{...options?.slots,views}})}
}

type StoredFactoryLike={
 component:ComponentType<Record<string,unknown>>
 scope:'root'|'session'|'session-maybe'
 inline?:boolean
 children?:Record<string,{kind:string;scope:string;inline?:boolean}>
 store?:unknown
 inject?:unknown
 locale?:string
 slots?:Record<string,{scope:string;props?:unknown}>
}
type FactoryRegistry={
 _core?:{factory?(name:string):StoredFactoryLike|undefined}
 factory?(name:string):StoredFactoryLike|undefined
 registerFactory?(options:object,component:unknown):()=>void
}

export type AssistantComposerEntry={
 select:(props:ComposerChainProps)=>string|null
 component:ComponentType<{matched:string}&Record<string,unknown>>
}

// DSH allows only one declarer per child slot. Mount the native frame,
// cloned conversation.content, assistant native InputBar and sidebar under
// panel-local names, retaining DSH's stores without mounting a dormant InputBar.
export function mountAssistantFrame(
 slots:SlotRegistry,
 sidebar:Context['sidebarRight'],
 call:StreamCall&ActivityCall&FeedbackCall,
 assistantStore:AssistantStore,
 dock:ActivityDock,
 composerDeps:AssistantComposerDeps,
 assistantComposer:AssistantComposerEntry,
){
 type Key=Parameters<SlotRegistry['entriesOfSlot']>[0]
 type Render=(key:string,...args:unknown[])=>ReactNode
 type Props={renderSlot:Render;renderSlotChain?:Render}
 const releases:(()=>void)[]=[]
 const guideProps=createGuideProps(assistantStore,call)
 const local=(key:string)=>'cluskit.'+key
 const register=slots.register as (options:object,component:ComponentType<Props>)=>()=>void
 const registry=slots as unknown as FactoryRegistry
 const stockContent=registry.factory?.('conversation.content')??registry._core?.factory?.('conversation.content')
 const contentFactory=stockContent&&registry.registerFactory?local('conversation.content'):'conversation.content'

 function mount(key:Key,name:string){
  for(const entry of slots.entriesOfSlot(key)){
   const {component,children,options,store,locale,inject,select}=entry
   if(key==='conversation.view'&&options.id==='trajectory')continue
   if(key==='conversation.session.header.actions'&&typeof options.id==='string'&&blockedHeaderActions.has(options.id))continue
   const childKeys=Object.keys(children??{}) as Key[]
   const Component=component as ComponentType<Props>
   const View=childKeys.length?(props:Props)=><Component {...{
    ...props,renderSlot:(child:string,...args:unknown[])=>props.renderSlot(local(child),...args),
    ...(props.renderSlotChain?{renderSlotChain:(child:string,...args:unknown[])=>props.renderSlotChain!(local(child),...args)}:{}),
    ...(key==='main.conversation'?useConversationBody(props as unknown as ConversationSlotProps,contentFactory):{}),
    ...(key==='conversation.session'?activityTabs(props as unknown as ConversationSessionSlotProps):{}),
    ...(key==='conversation.header'?useHeaderFrameProps(props as unknown as HeaderFrameSlotProps):{}),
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
     key==='conversation.chat.node'&&options.key==='turn-tail'?withCardTail(View):
     key==='conversation.chat.node'&&options.key==='turn-process'?()=>null:View))
   for(const child of childKeys)mount(child,local(child))
  }
 }

 function mountContentFactory(){
  if(!stockContent||!registry.registerFactory)return
  const StockContent=stockContent.component as ComponentType<Props>
  function AssistantContent(props:Props){
   const forwardedRenderSlot=useCallback((child:string,...args:unknown[]):ReactNode=>{
    if(child==='conversation.hero.frame'||child==='conversation.input.dock')return props.renderSlot(local(child),...args)
    return null
   },[props.renderSlot])
   const forwardedRenderSlotChain=useCallback((child:string,...args:unknown[]):ReactNode=>
    props.renderSlotChain!(local(child),...args),[props.renderSlotChain])
   return <StockContent {...props} renderSlot={forwardedRenderSlot} renderSlotChain={forwardedRenderSlotChain}/>
  }
  const contentChildren:Record<string,unknown>={}
  if(stockContent.children?.['conversation.composer'])contentChildren[local('conversation.composer')]=stockContent.children['conversation.composer']
  if(stockContent.children?.['conversation.hero.frame'])contentChildren[local('conversation.hero.frame')]=stockContent.children['conversation.hero.frame']
  if(stockContent.children?.['conversation.input.dock'])contentChildren[local('conversation.input.dock')]=stockContent.children['conversation.input.dock']
  releases.push(registry.registerFactory({
   name:local('conversation.content'),
   scope:stockContent.scope,
   ...(stockContent.inline!==undefined?{inline:stockContent.inline}:{}),
   ...(Object.keys(contentChildren).length?{children:contentChildren}:{}),
   ...(stockContent.store!==undefined?{store:stockContent.store}:{}),
   ...(stockContent.inject!==undefined?{inject:stockContent.inject}:{}),
   ...(stockContent.locale!==undefined?{locale:stockContent.locale}:{}),
   ...(stockContent.slots!==undefined?{slots:stockContent.slots}:{}),
  },AssistantContent))
  if(contentChildren[local('conversation.hero.frame')])mount('conversation.hero.frame',local('conversation.hero.frame'))
  if(contentChildren[local('conversation.input.dock')])mount('conversation.input.dock',local('conversation.input.dock'))
  if(contentChildren[local('conversation.composer')])mount('conversation.composer',local('conversation.composer'))
 }

 function mountComposer(){
  const target=contentFactory===local('conversation.content')?local('conversation.composer'):'conversation.composer'
  releases.push(register.call(slots,{
   name:target,
   priority:100,
   children:{'cluskit.conversation.composer.bar':{kind:'single',scope:'session-maybe'}},
   select:assistantComposer.select,
  },assistantComposer.component as unknown as ComponentType<Props>))
 }

 function mountNativeInputBar(){
  const stockBar=slots.entriesOfSlot('conversation.composer.bar')[0]
  if(!stockBar)return
  const forwarded=['conversation.input.attachments','conversation.input.overlay','conversation.input.left',
   'conversation.input.right','conversation.input.activity','conversation.input.placeholder'] as const
  const children:Record<string,unknown>={}
  const mountedKeys:Key[]=[]
  for(const key of forwarded){
   const spec=stockBar.children?.[key]
   if(!spec)continue
   children[local(key)]=spec
   mountedKeys.push(key)
  }
  const BarComponent=withAssistantInputBar(stockBar.component as never,{...composerDeps,forwarded:new Set(mountedKeys)}) as unknown as ComponentType<Props>
  releases.push(register.call(slots,{
   name:'cluskit.conversation.composer.bar',
   ...stockBar.options,
   store:stockBar.store,
   locale:stockBar.locale,
   inject:stockBar.inject,
   children:Object.keys(children).length?children:undefined,
  },BarComponent))
  for(const key of mountedKeys)mount(key,local(key))
 }

 const dispose=()=>{for(const release of releases.reverse())release()}
 try{
  mount('main.conversation','cluskit.conversation')
  mount('conversation.session','cluskit.conversation.session')
  mount('rightbar.session','cluskit.rightbar')
  mountContentFactory()
  mountComposer()
  mountNativeInputBar()
  releases.push(register.call(slots,{name:local('conversation.view'),id:activityView,order:10,label:'轨迹'},
   (({sessionId}:{sessionId:string})=><AssistantTrajectory key={sessionId} sessionId={sessionId} call={call} store={assistantStore} dock={dock}/>) as unknown as ComponentType<Props>))
 }catch(error){dispose();throw error}
 return dispose
}
