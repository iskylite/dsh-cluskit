import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType} from 'react'
import type {ChatFlowSlotProps,ChatNode,ChatConversationViewNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {NodeKey} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
 Button,Modal,Tag,Toast,Tooltip,
 IconCheckOutlineRegular,IconCopyOutlineRegular,IconDislikeFillRegular,IconDislikeOutlineRegular,
 IconLikeFillRegular,IconLikeOutlineRegular,IconWarningOutlineRegular,useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {MultilineField} from './multiline-field.tsx'
import {taskOption,type AssistantStore} from './model.ts'
import {assistantRowKey} from './assistant-timeline.ts'
import {LiveReplies,replyPositions,replaySiblings,type Pins,type PublicStream,type StreamSnapshot} from './assistant-live.ts'
import {ReplyPhases,OriginPending,useRefreshProgress,useReplyOrigins} from './assistant-recovery.tsx'
import './assistant-bubbles.css'

const LiveMetaContext=createContext<((key:string)=>PublicStream|undefined)|null>(null)

export type StreamCall=<T>(method:'assistantStreams',request:object,signal?:AbortSignal)=>Promise<T>
export type FeedbackCall=<T>(method:'recordFeedback'|'listFeedback',request:object,signal?:AbortSignal)=>Promise<T>
type FeedbackRating='up'|'down'|'correction'
interface FeedbackItem {messageId:string;rating:FeedbackRating;note:string;taskId:string|null}
interface FeedbackContextValue {
 items:ReadonlyMap<string,FeedbackItem>
 store:AssistantStore
 submit:(payload:{messageId:string;rating:FeedbackRating|'clear';note?:string;taskId?:string;excerpt?:string})=>Promise<void>
}
const FeedbackContext=createContext<FeedbackContextValue|null>(null)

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
export function withAssistantFlow<P extends object>(View:ComponentType<P>,call:StreamCall&FeedbackCall,assistantStore:AssistantStore){
 return function AssistantFlow(props:P){
  const {sessionId,useChatNode,useConnectionState,entries}=props as unknown as ChatFlowSlotProps
  const connected=useConnectionState(state=>state==='connected')
  const refreshProgress=useRefreshProgress()
  const refreshRef=useRef(refreshProgress)
  refreshRef.current=refreshProgress
  const live=useMemo(()=>new LiveReplies(sessionId,()=>{refreshRef.current?.()}),[sessionId])
  useEffect(()=>connected?watchStreams(sessionId,call,live):undefined,[connected,sessionId,live])
  const phases=useSyncExternalStore(live.subscribe,live.inputPhases)
  const keys=useSyncExternalStore(live.subscribe,live.keys)
  const pins=useRef<Pins>(new Map())
  const anchored=useRef<Set<NodeKey>>(new Set())
  useEffect(()=>{pins.current=new Map();anchored.current=new Set()},[sessionId])
  const anchorOf=useCallback((key:NodeKey)=>{
   const id=live.anchor(key)
   return id?assistantRowKey(id):undefined
  },[live])
  const layout=useMemo(()=>replyPositions(pins.current,entries,keys,anchorOf,anchored.current),[entries,keys,anchorOf])
  useLayoutEffect(()=>{pins.current=layout.pins},[layout])
  const ordered=useMemo(()=>replaySiblings(layout.entries,live.groups),[layout,live])
  const origins=useReplyOrigins()
  const visible=useMemo(()=>{
   if(!origins?.length)return ordered
   const hidden=new Set(origins.filter(x=>x.source==='status'||x.source==='budget').map(x=>assistantRowKey(x.messageId)))
   return hidden.size?ordered.filter(row=>row.kind!=='node'||!hidden.has(row.key)):ordered
  },[ordered,origins])

  // Shared local RSI feedback map for this assistant (never calls external cloud feedback).
  const [feedbackMap,setFeedbackMap]=useState<ReadonlyMap<string,FeedbackItem>>(()=>new Map())
  const [toast,setToast]=useState<{seq:number;text:string;error?:boolean}|null>(null)
  const toastSeq=useRef(0)
  const announce=useCallback((text:string,error=false)=>{
   toastSeq.current+=1
   setToast({seq:toastSeq.current,text,error})
  },[])
  useEffect(()=>{
   if(!connected)return
   const ac=new AbortController()
   void call<{items:FeedbackItem[]}>('listFeedback',{limit:200},ac.signal).then(res=>{
    if(!ac.signal.aborted&&Array.isArray(res?.items))setFeedbackMap(new Map(res.items.map(item=>[item.messageId,item])))
   }).catch(()=>{/* Feedback list is optional display state. */})
   return ()=>ac.abort()
  },[connected,sessionId])

  const submitFeedback=useCallback(async(payload:{messageId:string;rating:FeedbackRating|'clear';note?:string;taskId?:string;excerpt?:string})=>{
   try{
    const res=await call<{cleared?:true}&FeedbackItem>('recordFeedback',payload)
    setFeedbackMap(prev=>{
     const next=new Map(prev)
     if(res.cleared)next.delete(payload.messageId)
     else next.set(payload.messageId,{messageId:payload.messageId,rating:res.rating,note:res.note,taskId:res.taskId})
     return next
    })
    if(payload.rating==='clear')announce('已取消本条本地 RSI 标注')
    else if(payload.rating==='up')announce('已记为正向 RSI 素材（仅本地保存）')
    else if(payload.rating==='down')announce('已记为负向 RSI 素材（仅本地保存）')
    else announce('已记录为本地 RSI 纠正素材')
   }catch{
    announce('保存本地 RSI 素材失败，请核对内容不含密钥后重试。',true)
   }
  },[announce])

  const feedbackValue=useMemo<FeedbackContextValue>(()=>({items:feedbackMap,store:assistantStore,submit:submitFeedback}),[feedbackMap,submitFeedback])

  const useRow=useCallback(function useRow<T>(key:string,select?:(value:ChatConversationViewNode|undefined)=>T){
   const durable=useChatNode(key)
   const subscribe=useCallback((fn:()=>void)=>live.watch(key,fn),[live,key])
   const row=useSyncExternalStore(subscribe,()=>live.get(key))
   const label=live.label(key)
   // Keep the validated preview until settlement supplies a verified origin.
   if(durable?.kind==='assistant-step'&&row?.source.status==='streaming'&&row.source.text.trim()){
    return select?select(row.node):row.node
   }
   const value=durable&&label&&durable.kind==='assistant-step'?
    {...durable,data:{...(durable as Reply).data,label}}:durable??row?.node
   return select?select(value):value
  },[live,useChatNode])

  const readMeta=useCallback((key:string)=>live.meta(key),[live])
  return <FeedbackContext.Provider value={feedbackValue}><LiveMetaContext.Provider value={readMeta}>
   <ReplyPhases.Provider value={phases}><View {...props} entries={visible} useChatNode={useRow}/></ReplyPhases.Provider>
   {toast&&<Toast key={toast.seq} text={toast.text} icon={toast.error?<IconWarningOutlineRegular/>:undefined} onDone={()=>setToast(null)}/>}
  </LiveMetaContext.Provider></FeedbackContext.Provider>
 }
}

function Copy({text}:{text:string}){
 const {copied,onCopy}=useClipboardCopy(text)
 return <Tooltip label={copied?'已复制':'复制'} side="bottom" portal>
  <Button size="sm" aria-label={copied?'已复制':'复制'} className="cluskit-bubble-icon-btn" onClick={onCopy}>
   {copied?<IconCheckOutlineRegular size={14}/>:<IconCopyOutlineRegular size={14}/>}
  </Button>
 </Tooltip>
}

export function LocalRsiActions({messageId,text}:{messageId:string;text:string}){
 const ctx=useContext(FeedbackContext)
 const [dialog,setDialog]=useState<'down'|'correction'|null>(null)
 const [note,setNote]=useState('')
 const [taskId,setTaskId]=useState('')
 const [saving,setSaving]=useState(false)
 const emptyScope=useMemo(()=>({current:null,phase:'loading' as const,data:null}),[])
 const scope=useSyncExternalStore(
  ctx?.store.subscribe??(()=>()=>{}),
  ctx?.store.snapshot??(()=>emptyScope),
  ctx?.store.snapshot??(()=>emptyScope),
 )
 if(!ctx)return null
 const current=ctx.items.get(messageId)
 const tasks=scope.data?.items??[]
 const excerpt=text.slice(0,240)
 const open=(mode:'down'|'correction')=>{
  setNote(current?.rating===mode?current.note:'')
  setTaskId(current?.taskId??'')
  setDialog(mode)
 }
 const save=async()=>{
  if(!dialog||saving)return
  if(dialog==='correction'&&!note.trim())return
  setSaving(true)
  try{
   await ctx.submit({messageId,rating:dialog,note:note.trim(),...(taskId?{taskId}:{}),excerpt})
   setDialog(null)
  }finally{setSaving(false)}
 }
 return <>
  <Tooltip label={current?.rating==='up'?'取消赞（本地 RSI 素材）':'赞（记为正向本地 RSI 素材）'} side="bottom" portal>
   <Button size="sm" aria-label="赞" aria-pressed={current?.rating==='up'}
    className="cluskit-bubble-icon-btn" data-active={current?.rating==='up'||undefined}
    onClick={()=>void ctx.submit({messageId,rating:current?.rating==='up'?'clear':'up',excerpt})}>
    {current?.rating==='up'?<IconLikeFillRegular size={14}/>:<IconLikeOutlineRegular size={14}/>}
   </Button>
  </Tooltip>
  <Tooltip label="踩（记为负向本地 RSI 素材）" side="bottom" portal>
   <Button size="sm" aria-label="踩" aria-pressed={current?.rating==='down'}
    className="cluskit-bubble-icon-btn" data-active={current?.rating==='down'||undefined}
    onClick={()=>open('down')}>
    {current?.rating==='down'?<IconDislikeFillRegular size={14}/>:<IconDislikeOutlineRegular size={14}/>}
   </Button>
  </Tooltip>
  <span className="cluskit-bubble-sep" aria-hidden/>
  <Button size="sm" className="cluskit-bubble-correct" data-active={current?.rating==='correction'||undefined}
   onClick={()=>open('correction')}>
   {current?.rating==='correction'?'已标记纠正':'标记为纠正'}
  </Button>
  <Modal open={dialog!==null} title={dialog==='correction'?'标记为纠正 · 沉淀本地 RSI 素材':'记录负向 RSI 素材（仅本地保存）'}
   closeLabel="关闭" onClose={()=>{if(!saving)setDialog(null)}}>
   <div className="cluskit-rsi-dialog">
    <p className="cluskit-quiet">
     {dialog==='correction'
      ?'记录正确做法或约束说明，仅存于本机 ops.db 供 RSI 经验沉淀与三组盲测使用，不会直接改写已生效 Skill。'
      :'可补充偏差原因（选填），仅存于本机 ops.db 作为后续 Skill 评测素材，绝不发送至外部服务。'}
    </p>
    {tasks.length>0&&<div className="cluskit-rsi-field">
     <span>关联任务（可选）</span>
     <DshSelect label="关联任务" value={taskId}
      options={[{value:'',label:'不关联具体任务（普通问答）'},...tasks.map(t=>({value:t.id,...taskOption(t)}))]}
      onChange={setTaskId}/>
    </div>}
    <MultilineField rows={4} aria-label={dialog==='correction'?'纠正说明':'负向原因'}
     placeholder={dialog==='correction'?'写明偏差点及期望的正确处理方式（不要包含密钥或口令）':'简述哪里不够准确（可留空直接记录）'}
     value={note} onChange={e=>setNote(e.target.value)} disabled={saving}/>
    <div className="cluskit-rsi-dialog-actions">
     {current?.rating===dialog&&<Button size="sm" disabled={saving} onClick={()=>{void ctx.submit({messageId,rating:'clear'}).then(()=>setDialog(null))}}>撤销标注</Button>}
     <Button size="sm" disabled={saving} onClick={()=>setDialog(null)}>取消</Button>
     <Button size="sm" variant="primary" disabled={saving||(dialog==='correction'&&!note.trim())} onClick={()=>void save()}>
      {saving?'保存中…':'保存到本地 RSI'}
     </Button>
    </div>
   </div>
  </Modal>
 </>
}

type Reply=ChatNode<'assistant-step'>
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'})
export function withAssistantBubble<P extends object>(View:ComponentType<P>){
 return function AssistantBubble(props:P){
  const {node}=props as unknown as {node:Reply}
  const liveMeta=useContext(LiveMetaContext)?.(node.key)
  const origins=useReplyOrigins()
  const timelineSource=origins?.find(x=>x.messageId===node.id)?.source
  const streaming=node.data.status==='running'
  // Only bridge with liveMeta.origin once durable timeline origins are verified for this mount;
  // on reload or offline recovery, unresolved rows stay gated behind OriginPending.
  const source=timelineSource??(origins&&!streaming&&liveMeta?.text.trim()?liveMeta.origin:undefined)
  const block=node.data.blocks[0]
  if(node.location.kind!=='session'||node.key!==assistantRowKey(node.id)||block?.kind!=='text')return <View {...props}/>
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
  const openDetail=liveMeta?.taskId&&liveMeta.sessionId?()=>{
   window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{taskId:liveMeta.taskId,sessionId:liveMeta.sessionId},cancelable:true}))
  }:undefined
  return <div className="cluskit-bubble-row">
   <div className="cluskit-bubble" data-source={source} data-status={streaming?'streaming':'settled'} data-message-id={node.id}
    data-stream-kind={liveMeta?.streamKind}
    data-task-id={liveMeta?.taskId}
    data-thread-key={liveMeta?.threadKey}>
    {(label||streaming)&&<div className="cluskit-bubble-heading">
     {label&&(openDetail
      ?<Button size="sm" variant="ghost" className="cluskit-bubble-label cluskit-bubble-label-link" onClick={openDetail}>{label}</Button>
      :<strong className="cluskit-bubble-label">{label}</strong>)}
     {streaming?<span role="status">{liveMeta?.truncated?'生成中（完整内容完成后显示）':'生成中'}</span>:<time>{time}</time>}
    </div>}
    {source==='receipt'&&<Tag tone="quiet">任务回执</Tag>}
    {source==='record'&&<Tag tone="quiet">助手记录</Tag>}
    {source==='prompt'&&<Tag tone="quiet">需要补充</Tag>}
    <View {...props} node={display}/>
   </div>
   {!streaming&&<div className="cluskit-bubble-actions">
    <Copy text={block.text}/>
    <LocalRsiActions messageId={node.id} text={block.text}/>
    {!label&&<><span className="cluskit-bubble-sep" aria-hidden/><time>{time}</time></>}
   </div>}
  </div>
 }
}
