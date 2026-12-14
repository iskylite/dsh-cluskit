import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useSyncExternalStore,type ComponentType} from 'react'
import type {ChatFlowSlotProps,ChatNode,ChatConversationViewNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import {Button,Tag,IconCheckOutlineRegular,IconCopyOutlineRegular,useClipboardCopy} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantRowKey} from './assistant-timeline.ts'
import {LiveReplies,replyPositions,replaySiblings,type Pins,type StreamSnapshot} from './assistant-live.ts'
import {OriginPending,useReplyOrigins} from './assistant-recovery.tsx'
import './assistant-bubbles.css'

export type StreamCall=<T>(method:'assistantStreams',request:object,signal?:AbortSignal)=>Promise<T>

// The Chat viewport owns auto-follow and paging. Hold a focused control or
// selected text steady if another row above it changes height.
function preserveReading(root:HTMLElement){
 const focused=document.activeElement
 const selection=document.getSelection()
 const anchor=focused instanceof HTMLElement&&root.contains(focused)&&focused.closest('[data-action-card]')?focused:
  selection&&!selection.isCollapsed&&selection.rangeCount&&root.contains(selection.anchorNode)?selection.getRangeAt(0):null
 const scroll=root.closest<HTMLElement>('[data-conversation-scroll]')??root.parentElement
 if(!anchor||!scroll)return
 const y=anchor.getBoundingClientRect().top
 // ResizeObserver callbacks run in registration order, after frame callbacks.
 // Compensate after DSH's own content-resize / tail-follow observer, before paint.
 const observer=new ResizeObserver(()=>{
  observer.disconnect()
  if(!root.isConnected||focused!==document.activeElement||!scroll.isConnected)return
  if(anchor instanceof Range&&(!selection?.rangeCount||selection.isCollapsed||selection.getRangeAt(0)!==anchor))return
  const delta=anchor.getBoundingClientRect().top-y
  if(Math.abs(delta)>0.5)scroll.scrollTop+=delta
 })
 observer.observe(root)
 return ()=>observer.disconnect()
}

function watchStreams(sessionId:string,call:StreamCall,store:LiveReplies){
 const control=new AbortController(),{signal}=control
 let releaseAnchor:(()=>void)|undefined
 let timer:ReturnType<typeof setTimeout>,after:string|undefined
 async function read(){
  let delay=32
  try{
   const result=await call<StreamSnapshot>('assistantStreams',{sessionId,...after?{after}:{}},signal)
   if(signal.aborted)return
   if(result.cursor!==after){
    after=result.cursor
    const root=document.querySelector<HTMLElement>('.cluskit-conversation [data-chat-flow]')
    releaseAnchor?.()
    if(root)releaseAnchor=preserveReading(root)
    store.update(result.streams)
   }
  }catch{
   if(signal.aborted)return
   store.disconnect()
   after=undefined
   delay=1200
  }
  if(!signal.aborted)timer=setTimeout(()=>void read(),delay)
 }
 void read()
 return ()=>{control.abort();clearTimeout(timer);releaseAnchor?.();store.disconnect()}
}

// Adapt only the retained panel's cloned flow. Native ChatFlow still renders
// every row and keeps its own keyed seats, scroll container and Markdown.
export function withAssistantFlow<P extends object>(View:ComponentType<P>,call:StreamCall){
 return function AssistantFlow(props:P){
  const {sessionId,useChatNode,useConnectionState,entries}=props as unknown as ChatFlowSlotProps
  const connected=useConnectionState(state=>state==='connected')
  const live=useMemo(()=>new LiveReplies(sessionId),[sessionId])
  useEffect(()=>connected?watchStreams(sessionId,call,live):undefined,[connected,sessionId,live])
  const keys=useSyncExternalStore(live.subscribe,live.keys)
  const pins=useRef<Pins>(new Map())
  const layout=useMemo(()=>replyPositions(pins.current,entries,keys),[entries,keys])
  useLayoutEffect(()=>{pins.current=layout.pins},[layout])
  const ordered=useMemo(()=>replaySiblings(layout.entries,live.groups),[layout,live])
  const origins=useReplyOrigins()
  const visible=useMemo(()=>{
   if(!origins?.length)return ordered
   const hidden=new Set(origins.filter(x=>x.source==='status'||x.source==='budget').map(x=>assistantRowKey(x.messageId)))
   return hidden.size?ordered.filter(row=>row.kind!=='node'||!hidden.has(row.key)):ordered
  },[ordered,origins])
  // The native node always wins a race with a late provisional snapshot.
  // Subscribe by key so token updates do not refresh unrelated seats.
  const useRow=useCallback(function useRow<T>(key:string,select?:(value:ChatConversationViewNode|undefined)=>T){
   const durable=useChatNode(key)
   const subscribe=useCallback((fn:()=>void)=>live.watch(key,fn),[live,key])
   const row=useSyncExternalStore(subscribe,()=>live.get(key))
   const label=live.label(key)
   const value=durable&&label&&durable.kind==='assistant-step'?
    {...durable,data:{...(durable as Reply).data,label}}:durable??row?.node
   return select?select(value):value
  },[live,useChatNode])
  return <View {...props} entries={visible} useChatNode={useRow}/>
 }
}

function Copy({text}:{text:string}){
 const {copied,onCopy}=useClipboardCopy(text)
 return <Button size="sm" aria-label={copied?'已复制':'复制'} className="cluskit-bubble-copy" onClick={onCopy}>
  {copied?<IconCheckOutlineRegular size={14}/>:<IconCopyOutlineRegular size={14}/>}
 </Button>
}

type Reply=ChatNode<'assistant-step'>
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'})
export function withAssistantBubble<P extends object>(View:ComponentType<P>){
 return function AssistantBubble(props:P){
  const {node}=props as unknown as {node:Reply}
  const source=useReplyOrigins()?.find(x=>x.messageId===node.id)?.source
  const block=node.data.blocks[0]
  if(node.location.kind!=='session'||node.key!==assistantRowKey(node.id)||block?.kind!=='text')return <View {...props}/>
  const streaming=node.data.status==='running'
  // Only settled plugin seats require a durable delivery. Never treat an
  // unresolved replay as a fresh answer, even for a single render frame.
  if(!streaming&&!source)return <OriginPending/>
  if(source==='status'||source==='budget')return null
  // Only a host-supplied task label can become a heading. Preserve ordinary
  // quoted text verbatim, including on replay without a transient label.
  const label='label' in node.data&&typeof node.data.label==='string'?node.data.label:undefined
  const prefix=label&&'「'+label+'」'
  const display=prefix&&!streaming&&block.text.startsWith(prefix)?
   {...node,data:{...node.data,blocks:[{kind:'text',text:block.text.slice(prefix.length)}]}}:node
  const time=clock.format(node.data.time)
  return <div className="cluskit-bubble-row">
   <div className="cluskit-bubble" data-source={source} data-status={streaming?'streaming':'settled'} data-message-id={node.id}>
    {label&&<div className="cluskit-bubble-heading">
     <strong className="cluskit-bubble-label">{label}</strong>
     {streaming?<span role="status">生成中</span>:<time>{time}</time>}
    </div>}
    {source==='receipt'&&<Tag tone="quiet">任务回执</Tag>}
    {source==='record'&&<Tag tone="quiet">助手记录</Tag>}
    {source==='prompt'&&<Tag tone="quiet">需要补充</Tag>}
    <View {...props} node={display}/>
   </div>
   {!streaming&&<div className="cluskit-bubble-actions">
    <Copy text={block.text}/>{!label&&<time>{time}</time>}
   </div>}
  </div>
 }
}
