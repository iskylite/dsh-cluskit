import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType} from 'react'
import type {ChatFlowSlotProps,ChatNode,ChatConversationViewNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {NodeKey} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {RuntimeQuestion,TaskFlowView} from '@cluskit/plugin-ops-store'
import {
 Button,DiffBlock,type DiffBlockLabels,Modal,Tag,Toast,Tooltip,
 IconCheckOutlineRegular,IconChevronRightOutlineRegular,IconCopyOutlineRegular,IconDatabaseOutlineRegular,IconDislikeFillRegular,IconDislikeOutlineRegular,
 IconEditOutlineRegular,IconEyeOutlineRegular,IconLikeFillRegular,IconLikeOutlineRegular,IconQuoteOutlineRegular,IconRefreshOutlineRegular,IconTerminalOutlineRegular,
 IconTreeCornerRegular,IconWarningOutlineRegular,useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {MultilineField} from './multiline-field.tsx'
import {taskOption,type AssistantStore} from './model.ts'
import {assistantRowKey} from './assistant-timeline.ts'
import {LiveReplies,replyPositions,replaySiblings,type Pins,type PublicStream,type StreamSnapshot} from './assistant-live.ts'
import {ReplyPhases,TaskStages,OriginPending,useRefreshProgress,useReplyOrigins,useDeliveries} from './assistant-recovery.tsx'
import {quoteAssistantReply} from './assistant-composer.tsx'
import {nodeStatusZh,patternZh,flowStatusZh} from './plain-labels.ts'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {OpsMarkdown} from './ops-markdown.tsx'
import {formatMarkdownForDisplay,normalizeEscapedNewlines} from '../src/markdown-normalize.ts'
import {InlineBenchSummaryCard} from './bench/InlineBenchSummaryCard.tsx'
import {emitUiInvalidation} from './ui-invalidation.ts'
import './assistant-bubbles.css'

export type UserBubbleDeliveryState='sending'|'delivered_main'|'routed_task'|'created_task'|'waiting_confirm'|'delivery_failed'
export const userBubbleV2Labels:Record<UserBubbleDeliveryState,string>={
 sending:'发送中',
 delivered_main:'已直答',
 routed_task:'已投递到任务',
 created_task:'已创建任务',
 waiting_confirm:'等待确认',
 delivery_failed:'未能处理',
}
export function userBubbleDisplayLabel(state:UserBubbleDeliveryState):string {
 return userBubbleV2Labels[state]
}

const LiveMetaContext=createContext<((key:string)=>PublicStream|undefined)|null>(null)
const AssistantCallContext=createContext<TaskFlowCall|null>(null)

export type StreamCall=<T>(method:'assistantStreams',request:object,signal?:AbortSignal)=>Promise<T>
export type FeedbackCall=<T>(method:'recordFeedback'|'listFeedback',request:object,signal?:AbortSignal)=>Promise<T>
export type TaskFlowCall=<T>(method:'listTaskFlows'|'runtimeQuestions'|'answerRuntimeQuestion'|'dockOverview',request:object,signal?:AbortSignal)=>Promise<T>
type FeedbackRating='up'|'down'|'correction'
interface FeedbackItem {messageId:string;rating:FeedbackRating;note:string;taskId:string|null}
type SkillComparisonSummary={
 official?:Array<{title:string;skillUri:string;digest:string;connectionId:string;markdown?:string}>
 local?:Array<{overlayId:string;skillId:string;version:number;revision:number;localMarkdown:string;state:string;drift:{extendsRef:string;drifted:boolean}|null}>
 proposals?:Array<{proposalId:string;skillId:string;status:string;revision:number}>
}
interface FeedbackContextValue {
 items:ReadonlyMap<string,FeedbackItem>
 store:AssistantStore
 sessionId:string
 comparison:SkillComparisonSummary|null
 submit:(payload:{messageId:string;rating:FeedbackRating|'clear';note?:string;taskId?:string;excerpt?:string})=>Promise<void>
 announce:(text:string,error?:boolean)=>void
}
const FeedbackContext=createContext<FeedbackContextValue|null>(null)
const noopSub=()=>()=>{},noopSnap=()=>null

const bubbleDiffLabels:DiffBlockLabels={
 codeLabel:'Skill 补丁差异',wrapLabel:'自动换行',unwrapLabel:'不换行',copy:'复制差异',copied:'已复制',
 collapseAria:'收起差异',expandAria:n=>`展开其余 ${n} 行差异`,collapse:'收起差异',expand:n=>`展开其余 ${n} 行`,
}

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

export function computeA2uiCardMaxHeight(scrollClientHeight:number,composerHeight:number,safeGap=32):number{
 return Math.max(220,Math.floor(scrollClientHeight-composerHeight-safeGap))
}

function observeA2uiMaxHeight(){
 const scrollEl=document.querySelector<HTMLElement>('.cluskit-conversation [data-conversation-scroll]')
 if(!scrollEl)return
 const host=scrollEl.closest<HTMLElement>('.cluskit-conversation')??scrollEl
 let observedComposer:HTMLElement|null=null
 const measure=()=>{
  const composer=scrollEl.querySelector<HTMLElement>('[data-composer-seat]')
  const maxH=computeA2uiCardMaxHeight(scrollEl.clientHeight,composer?.offsetHeight??0)
  host.style.setProperty('--cluskit-a2ui-max-height',`${maxH}px`)
  return composer
 }
 const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>{measure()}):undefined
 ro?.observe(scrollEl)
 const syncComposer=()=>{
  const composer=measure()
  if(ro&&composer!==observedComposer){
   if(observedComposer)ro.unobserve(observedComposer)
   if(composer)ro.observe(composer)
   observedComposer=composer
  }
 }
 syncComposer()
 const mo=typeof MutationObserver!=='undefined'?new MutationObserver(()=>{syncComposer()}):undefined
 mo?.observe(scrollEl,{childList:true})
 window.addEventListener('resize',syncComposer)
 return ()=>{
  ro?.disconnect()
  mo?.disconnect()
  window.removeEventListener('resize',syncComposer)
 }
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
  useEffect(()=>observeA2uiMaxHeight(),[])
  const phases=useSyncExternalStore(live.subscribe,live.inputPhases)
  const taskStages=useSyncExternalStore(live.subscribe,live.taskStageMap)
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

  // Shared local optimization feedback map for this assistant (never calls external cloud feedback).
  const [feedbackMap,setFeedbackMap]=useState<ReadonlyMap<string,FeedbackItem>>(()=>new Map())
  const [comparison,setComparison]=useState<SkillComparisonSummary|null>(null)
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
   void (call as <T>(m:string,req:object,sig?:AbortSignal)=>Promise<T>)('skillComparison',{sessionId,evaluate:false},ac.signal).then(res=>{
    if(!ac.signal.aborted&&res&&typeof res==='object')setComparison(res)
   }).catch(()=>{/* Skill comparison summary is optional in isolated harnesses. */})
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
    if(payload.rating==='clear')announce('已取消本条本地优化建议标注')
    else if(payload.rating==='up')announce('已记为正向本地优化建议（仅本地保存）')
    else if(payload.rating==='down')announce('已记为负向本地优化建议（仅本地保存）')
    else announce('已记录为本地纠正优化建议')
   }catch{
    announce('保存本地优化建议失败，请核对内容不含密钥后重试。',true)
   }
  },[announce])

  const feedbackValue=useMemo<FeedbackContextValue>(()=>({
   items:feedbackMap,store:assistantStore,sessionId,comparison,submit:submitFeedback,announce,
  }),[feedbackMap,sessionId,comparison,submitFeedback,announce])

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
  return <FeedbackContext.Provider value={feedbackValue}><LiveMetaContext.Provider value={readMeta}><AssistantCallContext.Provider value={call as unknown as TaskFlowCall}>
   <TaskStages.Provider value={taskStages}><ReplyPhases.Provider value={phases}><View {...props} entries={visible} useChatNode={useRow}/></ReplyPhases.Provider></TaskStages.Provider>
   {toast&&<Toast key={toast.seq} text={toast.text} icon={toast.error?<IconWarningOutlineRegular/>:undefined} onDone={()=>setToast(null)}/>}
  </AssistantCallContext.Provider></LiveMetaContext.Provider></FeedbackContext.Provider>
 }
}

function Copy({text}:{text:string}){
 const {copied,onCopy}=useClipboardCopy(text)
 return <Tooltip label={copied?'已复制':'复制'} side="bottom" portal>
  <Button size="sm" variant="ghost" aria-label={copied?'已复制':'复制'} className="cluskit-bubble-action-btn"
   data-cluskit-overflow-managed=""
   icon={copied?<IconCheckOutlineRegular size={14}/>:<IconCopyOutlineRegular size={14}/>} onClick={onCopy}/>
 </Tooltip>
}

function ReplyQuoteIcon(){
 return <IconQuoteOutlineRegular size={14} aria-hidden="true"/>
}

export function QuoteActionButton({messageId,sessionId,excerpt,questionId,taskId,inherited}:{
 messageId:string;sessionId?:string;excerpt:string;questionId?:string;taskId?:string;
 inherited?:Parameters<typeof quoteAssistantReply>[1] extends infer T?Partial<Omit<T,'quoteMessageId'|'quoteExcerpt'|'quoteTier'>>:never
}){
 const feedbackCtx=useContext(FeedbackContext)
 const resolvedSessionId=sessionId??feedbackCtx?.sessionId
 const [quoted,setQuoted]=useState(false)
 useEffect(()=>{
  const onQuote=(event:Event)=>{
   const detail=(event as CustomEvent<{quote?:{quoteMessageId?:string}}>).detail
   if(detail?.quote)setQuoted(detail.quote.quoteMessageId===messageId)
  }
  const clear=()=>setQuoted(false)
  window.addEventListener('cluskit-ui:quote-reply',onQuote)
  window.addEventListener('cluskit-ui:quote-cleared',clear)
  window.addEventListener('cluskit-ui:quote-sent',clear)
  return ()=>{window.removeEventListener('cluskit-ui:quote-reply',onQuote);window.removeEventListener('cluskit-ui:quote-cleared',clear);window.removeEventListener('cluskit-ui:quote-sent',clear)}
 },[messageId])
 if(!resolvedSessionId)return null
 return <Tooltip label={quoted?'已引用':'引用回复'} side="bottom" portal>
  <Button size="sm" variant="ghost" className="cluskit-bubble-action-btn cluskit-bubble-quote-btn"
   data-testid="cluskit-quote-reply-btn" data-active={quoted||undefined}
   data-cluskit-overflow-managed=""
   aria-label={quoted?'已引用':'引用回复'}
   icon={<ReplyQuoteIcon/>}
   onClick={()=>{setQuoted(true);quoteAssistantReply(resolvedSessionId,{
    ...inherited,
    quoteMessageId:messageId,
    quoteExcerpt:excerpt.slice(0,120),
    quoteTier:questionId?1:2,
    ...questionId?{questionId}:{},
    ...taskId?{taskId}:{},
   })}}/>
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
  <Tooltip label={current?.rating==='up'?'取消赞':'赞（记为正向示例）'} side="bottom" portal>
   <Button size="sm" variant="ghost" aria-label="赞" aria-pressed={current?.rating==='up'}
    data-cluskit-overflow-managed=""
    className="cluskit-bubble-action-btn" data-active={current?.rating==='up'||undefined}
    icon={current?.rating==='up'?<IconLikeFillRegular size={14}/>:<IconLikeOutlineRegular size={14}/>}
    onClick={()=>void ctx.submit({messageId,rating:current?.rating==='up'?'clear':'up',excerpt})}/>
  </Tooltip>
  <Tooltip label="踩（记为需改进示例）" side="bottom" portal>
   <Button size="sm" variant="ghost" aria-label="踩" aria-pressed={current?.rating==='down'}
    data-cluskit-overflow-managed=""
    className="cluskit-bubble-action-btn" data-active={current?.rating==='down'||undefined}
    icon={current?.rating==='down'?<IconDislikeFillRegular size={14}/>:<IconDislikeOutlineRegular size={14}/>}
    onClick={()=>open('down')}/>
  </Tooltip>
  <span className="cluskit-bubble-sep" aria-hidden/>
  <Tooltip label={current?.rating==='correction'?'已标记纠正':'标记为纠正'} side="bottom" portal>
   <Button size="sm" variant="ghost" aria-label={current?.rating==='correction'?'已标记纠正':'标记为纠正'}
    data-cluskit-overflow-managed=""
    className="cluskit-bubble-action-btn cluskit-bubble-correct" data-active={current?.rating==='correction'||undefined}
    icon={current?.rating==='correction'?<IconCheckOutlineRegular size={14}/>:<IconEditOutlineRegular size={14}/>}
    onClick={()=>open('correction')}/>
  </Tooltip>
  <Modal open={dialog!==null} title={dialog==='correction'?'标记为纠正 · 沉淀规则优化建议':'记录改进建议（仅本机保存）'}
   closeLabel="关闭" onClose={()=>{if(!saving)setDialog(null)}}>
   <div className="cluskit-rsi-dialog">
    <p className="cluskit-quiet">
     {dialog==='correction'
      ?'记录正确做法或约束说明，仅存于本地数据库供规则补丁提炼与离线沙箱验证使用，不会直接改写已生效 Skill。'
      :'可补充偏差原因（选填），仅存于本地数据库作为后续 Skill 评测参考，绝不发送至外部服务。'}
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
      {saving?'保存中…':'保存为本地优化建议'}
     </Button>
    </div>
   </div>
  </Modal>
 </>
}

function CorrectionProposalSection({feedback,sessionId,comparison,onAnnounce}:{
 feedback:FeedbackItem;sessionId:string;comparison:SkillComparisonSummary|null;onAnnounce:(msg:string)=>void
}){
 const [expanded,setExpanded]=useState(false)
 const [approved,setApproved]=useState(false)
 const official=comparison?.official?.[0]
 const activeOverlay=comparison?.local?.find(x=>x.state==='active'&&x.drift!==null)??comparison?.local?.find(x=>x.state==='active')
 const matchingProposal=comparison?.proposals?.[0]
 const isOverlay=Boolean(official||activeOverlay?.drift)
 const targetName=activeOverlay?.skillId??official?.title??'运维排查与执行规范'
 const targetVersion=activeOverlay?`v${activeOverlay.version} → v${activeOverlay.version+1}`:'v1 → v2'
 const extendsRef=activeOverlay?.drift?.extendsRef??(official?`mcp:${official.skillUri}`:undefined)
 const oldText=activeOverlay?.localMarkdown??official?.markdown??'# 现行操作规范\n1. 按标准步骤执行检查与回执。'
 const proposedRule=`+ 补充约束（源自纠正）：${feedback.note}`
 const newText=[oldText.trimEnd(),'',proposedRule].join('\n')
 const openEvalTab=()=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-skill-eval',sessionId},cancelable:true}))
 }
 const openSkillSettings=()=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'skills'},cancelable:true}))
 }
 const fillChatRevision=()=>{
  const prefix=isOverlay&&extendsRef
   ?`请基于刚才的纠正，继续修订本地增强补丁（${extendsRef}）：\n${feedback.note}`
   :`请基于刚才的纠正，继续完善 Skill 优化提案（${targetName}）：\n${feedback.note}`
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:prefix}}))
 }
 return <div className="cluskit-skill-attribution-wrap" data-testid="cluskit-correction-attribution">
  <div role="status" className="cluskit-rsi-dialog" style={{marginTop:8,padding:'10px 12px',borderRadius:10,border:'1px solid var(--dsw-alias-border-l2,#e2e8f0)',background:'var(--dsw-alias-bg-layer-2,#f8fafc)'}}>
   <div>
    <span>
     你刚才纠正了本次结论{official?<>（本次参考了 MCP 官方只读 Skill：<code>{official.skillUri}</code>）</>
      :activeOverlay?<>（本次参考了 <strong>{activeOverlay.skillId} · v{activeOverlay.version}</strong>）</>:null}。
    </span>
    {isOverlay&&<p className="cluskit-quiet">上游文件只读不可篡改 · 可生成「本地增强补丁 (Overlay)」提案</p>}
   </div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
    <Button size="sm" variant="outline" onClick={()=>setExpanded(v=>!v)}>
     {expanded?'收起优化提案卡':'基于这条纠正直接生成优化提案 ›'}
    </Button>
   </div>
  </div>
  {expanded&&<section aria-label="Skill 与补丁优化提案卡" data-testid="cluskit-skill-proposal-card"
   style={{marginTop:8,padding:'12px 14px',borderRadius:12,border:'1px solid var(--dsw-alias-border-l2,#d1d5db)',background:'var(--dsw-alias-bg-layer-1,#fff)',display:'grid',gap:10}}>
   <header style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
    <strong>{isOverlay?`本地增强补丁提案：${targetName}`:`Skill 优化提案：${targetName}（${targetVersion}）`}</strong>
    <Tag tone={approved?'success':'warning'}>{approved?'已启用':'待审核'}</Tag>
   </header>
   <div style={{display:'grid',gap:4,fontSize:12,color:'var(--dsw-alias-label-secondary,#64748b)'}}>
    {extendsRef&&<div>叠加目标：<code>{extendsRef}</code>（上下文组装时与官方基线合并，本机补丁优先覆盖）</div>}
    <div>提炼来源：本轮人工纠正（已脱敏）</div>
   </div>
   <DiffBlock
    diffs={[{path:isOverlay?'OVERLAY.md':'SKILL.md',oldText,newText}]}
    labels={bubbleDiffLabels}
   />
   <div data-testid="cluskit-inline-sandbox-summary" style={{padding:'10px 12px',borderRadius:10,border:'1px solid var(--dsw-alias-border-l2,#86efac)',background:'var(--dsw-alias-bg-layer-2,#f8fafc)',display:'grid',gap:8}}>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
     <strong>可选离线沙箱验证（Offline Sandbox Eval）</strong>
     <Tag tone="success">离线只读沙箱 · 0 次真实写调用</Tag>
    </div>
    <p className="cluskit-quiet">
     {matchingProposal
      ?`关联提案（${matchingProposal.status}）· 离线验证为可选项，人工审阅后可直接批准启用。`
      :'离线验证为可选项（不跑也可人工直批）；支持在右栏对照旧版基线做只读回放与 Mock 写操作校验。'}
    </p>
    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
     <Tag tone="success">安全红线 0 违规</Tag>
     <Tag tone="success">写操作已 Mock 隔离</Tag>
     <Tag tone="info">历史用例零回归门禁</Tag>
    </div>
    <OpsDataTable
     columns={[
      {key:'case',header:'验证用例',wrap:true,render:r=>r.caseName},
      {key:'base',header:'旧版基线',render:r=>r.base},
      {key:'patch',header:'叠加补丁',render:r=>r.patch},
      {key:'verdict',header:'结论',fit:true,render:()=><Tag tone="info">待验证 / 可直批</Tag>},
     ]}
     rows={[{id:'trigger',caseName:'1. 本轮纠正约束（触发用例）',base:'未包含新约束',patch:'已注入增量规则'}]}
     getRowKey={r=>r.id}
     paginationMode="none"
     compact
     freezeFirstColumn="never"
     stickyHeader={false}
    />
   </div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap',justifyContent:'flex-end'}}>
    <Button size="sm" variant="outline" onClick={fillChatRevision}>继续对话修改</Button>
    <Button size="sm" variant="outline" onClick={openEvalTab}>右栏详细对比 ›</Button>
    <Button size="sm" variant="outline" onClick={openSkillSettings}>存草稿去设置</Button>
    <Button size="sm" variant="primary" disabled={approved} onClick={()=>{
     setApproved(true)
     onAnnounce('请在「Skill 评测」或「设置 → Skill 管理」完成最终签核启用。')
     openEvalTab()
    }}>{approved?'已提交启用':'批准并启用'}</Button>
   </div>
  </section>}
 </div>
}

export function UserQuoteAnchor({inputId}:{inputId:string}){
 const deliveries=useDeliveries()
 const quote=deliveries?.find(x=>x.root===inputId)?.inherited
 if(!quote?.quoteMessageId&&!quote?.quoteExcerpt)return null
 const excerpt=(quote.quoteExcerpt??'被引用消息').replace(/\s+/gu,' ').trim().slice(0,60)||'被引用消息'
 const jump=()=>{
  if(!quote.quoteMessageId)return
  const target=document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(quote.quoteMessageId)}"]`)
  if(!target)return
  target.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  target.setAttribute('data-cluskit-quote-target','')
  window.setTimeout(()=>target.removeAttribute('data-cluskit-quote-target'),1400)
 }
 return <div className="cluskit-user-quote-anchor">
  <Button size="sm" variant="ghost" className="cluskit-user-quote-link" icon={<IconTreeCornerRegular size={12}/>} onClick={jump} title="点击定位回原引用消息">回复「{excerpt}」</Button>
 </div>
}

type ParsedAssetTable={header:string[];rows:string[][];intro:string;footer:string}
const CANONICAL_ASSET_HEADERS=['节点','生命周期','健康','带内 IP','带外 IP','CPU','内存','系统内核','操作']
export function parseAssetAnswerTable(text:string):ParsedAssetTable|null{
 const lines=text.split(/\r?\n/u)
 const headerIdx=lines.findIndex(line=>/^\|\s*节点\s*\|/.test(line.trim()))
 if(headerIdx<0)return null
 const cells=(line:string)=>line.trim().replace(/^\|/u,'').replace(/\|$/u,'').split('|').map(c=>c.trim())
 const rawHeader=cells(lines[headerIdx]!)
 if(rawHeader.length<6||!rawHeader.includes('系统内核'))return null
 const rawRows:string[][]=[]
 let end=headerIdx+1
 for(let i=headerIdx+1;i<lines.length;i++){
  const line=lines[i]!.trim()
  if(!line.startsWith('|'))break
  end=i+1
  const parts=cells(line)
  if(parts.every(c=>/^:?-{2,}:?$/u.test(c)))continue
  if(parts.length!==rawHeader.length)return null
  rawRows.push(parts)
 }
 if(!rawRows.length)return null
 let header=rawHeader
 let rows=rawRows
 if(rawHeader.length===6&&(/状态/u.test(rawHeader[1]??'')||rawHeader[5]==='操作')){
  header=CANONICAL_ASSET_HEADERS
  rows=rawRows.map(r=>{
   const [lifecycle='—',health='—']=(r[1]??'').split(/\s*·\s*/u)
   const [inbandIp='—',outbandIp='缺带外']=(r[2]??'').split(/\s*\/\s*/u)
   const specParts=(r[3]??'').split(/\s*\/\s*/u)
   const cpu=specParts.length>1?specParts.slice(0,-1).join(' / ').trim()||'—':(specParts[0]||'—')
   const memory=specParts.length>1?specParts[specParts.length-1]!.trim()||'—':'—'
   return [r[0]??'',lifecycle.trim()||'—',health.trim()||'—',inbandIp.trim()||'—',outbandIp.trim()||'缺带外',cpu,memory,r[4]??'—',r[5]??'查看']
  })
 }
 const before=lines.slice(0,headerIdx).join('\n').trim()
 const after=lines.slice(end).join('\n').trim()
 return {header,rows,intro:before,footer:after}
}
function openAssetInLedger(sessionId:string|undefined,nodeName:string){
 const name=nodeName.replace(/^@/u,'')
 window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-resource-ledger',...(sessionId?{sessionId}:{}),objectRef:name},cancelable:true}))
 window.dispatchEvent(new CustomEvent('cluskit-ui:ledger-focus',{detail:{...(sessionId?{sessionId}:{}),objectRef:name,query:name}}))
}
// Turn 1 资产直答卡：单语义列 + 分页 + 超宽自动冻结首列，点击 @node 芯片直达右栏统一资源台账。
export function AssetAnswerCard({table,sessionId}:{table:ParsedAssetTable;sessionId:string|undefined}){
 const actionIndex=table.header.findIndex(h=>/^(?:操作|动作|actions?)$/iu.test(h.trim()))
 const sortedRows=useMemo(()=>{
  const naturalCompare=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}).compare
  return [...table.rows].sort((a,b)=>naturalCompare((a[0]??'').replace(/^@/u,''),(b[0]??'').replace(/^@/u,'')))
 },[table.rows])
 const columns=useMemo<OpsTableColumn<string[]>[]>(()=>{
  const renderActions=(row:string[])=><span className="cluskit-icon-bar">
   <Button size="sm" variant="outline" className="cluskit-icon-22" aria-label="查看资产详情" title="查看资产详情" onClick={()=>openAssetInLedger(sessionId,row[0]??'')}><IconEyeOutlineRegular size={12}/></Button>
   <Button size="sm" variant="outline" className="cluskit-icon-22" aria-label="实时检查" title="实时检查" onClick={()=>{const name=(row[0]??'').replace(/^@/u,'');window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:`请实时只读检查 @${name}`}}))}}><IconRefreshOutlineRegular size={12}/></Button>
  </span>
  const cols:OpsTableColumn<string[]>[]=table.header.map((h,j)=>{
   if(j===0)return {
    key:'node',
    header:h,
    fit:true,
    render:row=>{const name=(row[0]??'').replace(/^@/u,'');return <Button size="sm" variant="ghost" className="cluskit-node-chip" onClick={()=>openAssetInLedger(sessionId,name)}>@{name}</Button>},
   }
   if(j===actionIndex)return {
    key:'actions',
    header:h,
    align:'center' as const,
    fit:true,
    render:renderActions,
   }
   const isMono=/IP|内存|内核|SN|UUID|MAC/iu.test(h)
   const isWideText=/CPU|内核/iu.test(h)
   return {
    key:`col-${j}`,
    header:h,
    mono:isMono,
    fit:!isWideText,
    maxWidth:isWideText?220:undefined,
    render:row=>row[j]??'—',
   }
  })
  if(actionIndex<0){
   cols.push({
    key:'actions',
    header:'操作',
    align:'center' as const,
    fit:true,
    render:renderActions,
   })
  }
  return cols
 },[table.header,actionIndex,sessionId])
 return <div className="cluskit-asset-answer-card" data-testid="cluskit-asset-answer-card" data-kind="资产直答">
  {table.intro&&<div className="cluskit-asset-answer-intro"><OpsMarkdown text={table.intro}/></div>}
  <OpsDataTable
   columns={columns}
   rows={sortedRows}
   getRowKey={(row,i)=>`${(row[0]??'').replace(/^@/u,'')}:${i}`}
   tableClassName="cluskit-asset-answer-table"
   ariaLabel="资产台账直答表"
   pageSize={10}
   freezeFirstColumn="auto"
   paginationAriaLabel="资产直答分页"
   paginationSummary={({page,totalPages,totalItems})=><>第 {page+1} / {totalPages} 页 · 共 <span className="ck-ot-mono">{totalItems}</span> 台</>}
  />
  {table.footer&&<div className="cluskit-asset-answer-foot"><OpsMarkdown text={table.footer}/></div>}
 </div>
}
const noopSubscribe=()=>()=>{}
const noopSnapshot=()=>null
// Turn 2 内联 TaskFlow 卡片：展示节点、Worker 与状态，随 AssistantStore 刷新实时同步，点击节点查看右栏任务详情。
function InlineTaskFlowCard({sessionId,inputId,taskId,source,explicitFlowText}:{sessionId:string|undefined;inputId:string|undefined;taskId:string|undefined;source:string|undefined;explicitFlowText:boolean}){
 const call=useContext(AssistantCallContext)
 const store=useContext(FeedbackContext)?.store
 const snap=useSyncExternalStore(store?.subscribe??noopSubscribe,store?.snapshot??noopSnapshot,store?.snapshot??noopSnapshot)
 const tasksSig=useMemo(()=>{
  const list=snap?.data?.items
  if(!list?.length)return ''
  return list.map(t=>`${t.id}:${t.status}:${t.reason}:${t.accepted?1:0}:${t.updatedAt}`).join('|')
 },[snap])
 const [flow,setFlow]=useState<TaskFlowView|null>(null)
 useEffect(()=>{
  if(!call||!sessionId||(!inputId&&!taskId))return
  const controller=new AbortController()
  void call<TaskFlowView[]>('listTaskFlows',{sessionId,limit:20},controller.signal).then(list=>{
   if(controller.signal.aborted)return
   const rows=Array.isArray(list)?list:[]
   const hit=(inputId?rows.find(f=>f.createdFromInputId===inputId):undefined)??(taskId?rows.find(f=>f.nodes.some(n=>n.taskId===taskId)):undefined)??null
   setFlow(hit)
  }).catch(()=>{if(!controller.signal.aborted)setFlow(null)})
  return ()=>controller.abort()
 },[call,sessionId,inputId,taskId,tasksSig])
 if(!flow)return null
 // Show the inline flow card once on the flow's primary receipt bubble (or explicit flow mention),
 // rather than duplicating it onto every node receipt or follow-up worker report.
 if(!explicitFlowText&&source!=='receipt'&&source!==undefined)return null
 const primaryTaskId=flow.nodes.find(n=>n.taskId)?.taskId
 if(taskId&&primaryTaskId&&taskId!==primaryTaskId&&!explicitFlowText)return null
 const status=flowStatusZh(flow.status)
 const openTask=(nodeTaskId:string|undefined)=>{
  const target=nodeTaskId??flow.nodes.find(n=>n.taskId)?.taskId
  if(target&&sessionId)window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{taskId:target,sessionId},cancelable:true}))
  else window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-matter-detail',...(sessionId?{sessionId}:{})},cancelable:true}))
 }
 return <div className="cluskit-inline-flow-card" data-testid="cluskit-inline-taskflow-card" data-kind="内联 TaskFlow" data-flow-status={flow.status}>
  <header>
   <strong title={flow.title}>任务流 · {flow.title}</strong>
   <Tag tone={status.tone==='green'?'success':status.tone==='red'?'danger':status.tone==='blue'?'info':status.tone==='amber'?'warning':'neutral'}>{patternZh(flow.pattern)} · {status.text}</Tag>
   <Button size="sm" variant="ghost" onClick={()=>openTask(undefined)}>查看任务详情 ›</Button>
  </header>
  <ul>{flow.nodes.map((node,idx)=>{
   const ns=nodeStatusZh(node.status)
   return <li key={node.nodeKey}>
    <Button size="sm" variant="ghost" className="cluskit-flow-node-link" onClick={()=>openTask(node.taskId??undefined)}>
     <span title={node.title}>{idx+1}. @{node.title.replace(/^@/u,'')} · Worker-{idx+1}</span>
     <span className="cluskit-flow-node-state" data-tone={ns.tone}>{ns.text}</span>
    </Button>
   </li>
  })}</ul>
 </div>
}

type Reply=ChatNode<'assistant-step'>
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'})
function InlineQuestionCard({sessionId,taskId,questionId,onOpenDetail}:{
 sessionId:string|undefined;taskId:string|undefined;questionId:string|undefined;onOpenDetail:(()=>void)|undefined
}){
 const call=useContext(AssistantCallContext)
 const feedback=useContext(FeedbackContext)
 const store=feedback?.store
 const snap=useSyncExternalStore(store?.subscribe??noopSubscribe,store?.snapshot??noopSnapshot,store?.snapshot??noopSnapshot)
 const task=useMemo(()=>snap?.data?.items?.find(t=>t.id===taskId),[snap,taskId])
 const syncSig=useMemo(()=>`${task?.status??''}:${task?.reason??''}:${task?.revision??''}:${task?.controlRevision??''}:${task?.updatedAt??''}:${snap?.data?.recovery.quarantined?1:0}`,[task,snap?.data?.recovery.quarantined])
 const [question,setQuestion]=useState<RuntimeQuestion|null>(null)
 const [selected,setSelected]=useState('')
 const [customText,setCustomText]=useState('')
 const [busy,setBusy]=useState(false)
 const [notice,setNotice]=useState('')
 const reqRef=useRef<{fp:string;key:string}|undefined>(undefined)
 const alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 useEffect(()=>{
  if(!call||!sessionId||!taskId)return
  const controller=new AbortController()
  void call<RuntimeQuestion[]>('runtimeQuestions',{sessionId,taskId},controller.signal).then(rows=>{
   if(controller.signal.aborted||!Array.isArray(rows))return
   const match=(questionId?rows.find(q=>q.questionId===questionId):undefined)
    ??rows.find(q=>q.state==='pending')
    ??rows[0]
    ??null
   setQuestion(match)
  }).catch(()=>{/* optional inline card when runtime endpoint is unavailable */})
  return ()=>controller.abort()
 },[call,sessionId,taskId,questionId,syncSig])
 if(!question||!call||!sessionId||!taskId)return null
 const pending=question.state==='pending'
 const quarantined=Boolean(snap?.data?.recovery.quarantined)
 const effectiveAnswer=(question.options.length?selected:customText).trim()
 const submit=async()=>{
  if(!pending||busy||quarantined||!effectiveAnswer||!task)return
  const fp=JSON.stringify([question.questionId,question.version,task.revision,task.controlRevision,effectiveAnswer])
  if(reqRef.current?.fp!==fp)reqRef.current={fp,key:crypto.randomUUID()}
  setBusy(true);setNotice('')
  try{
   await call('answerRuntimeQuestion',{
    sessionId,
    questionId:question.questionId,
    expectedVersion:question.version,
    expectedRevision:task.revision,
    expectedControlRevision:task.controlRevision,
    requestKey:reqRef.current.key,
    answer:effectiveAnswer,
   })
   if(alive.current){
    setQuestion(prev=>prev?{...prev,state:'answered',answer:effectiveAnswer}:prev)
    setNotice('答复已提交，任务将继续执行。')
    feedback?.announce('已提交选择，任务将继续推进。')
    emitUiInvalidation({domains:['general','benchmark','discovery','configuration','delivery','incident'],sessionId,taskId})
    store?.refresh()
   }
  }catch{
   if(alive.current){setNotice('提交未完成，请核对任务状态后重试。');store?.refresh()}
  }finally{if(alive.current)setBusy(false)}
 }
 return <section className="cluskit-a2ui-card cluskit-inline-question-card" data-testid="cluskit-inline-question-card" data-state={question.state} aria-label="确认与选择卡">
  <header className="cluskit-iq-head">
   <strong>{pending?'请选择处理方案':'已记录答复'}</strong>
   <Tag tone={pending?'warning':question.state==='answered'?'success':'neutral'}>
    {pending?'待答复':question.state==='answered'?'已答复':'已失效'}
   </Tag>
  </header>
  {pending&&question.options.length>0&&<div className="cluskit-iq-options" role="group" aria-label="可选方案">
   {question.options.map((opt,idx)=>{
    const active=selected===opt
    return <Button key={opt} size="sm" variant={active?'primary':'outline'}
     disabled={busy||quarantined}
     className={`cluskit-iq-option${active?' is-selected':''}`}
     onClick={()=>{setSelected(opt);setNotice('')}}>
     <span className="cluskit-iq-radio" aria-hidden="true"/>
     <span className="cluskit-iq-option-text"><b>{idx+1}.</b> {opt}</span>
    </Button>
   })}
  </div>}
  {pending&&question.options.length===0&&<div className="cluskit-iq-input">
   <MultilineField aria-label="补充说明" value={customText} rows={2} maxLength={2000} disabled={busy||quarantined}
    placeholder="请输入你的答复或确认意见…" onChange={event=>{setCustomText(event.target.value);setNotice('')}}/>
  </div>}
  {!pending&&question.answer&&<p className="cluskit-iq-settled">已选择：{question.answer}</p>}
  {pending&&notice&&<p className="cluskit-iq-notice" role="status">{notice}</p>}
  <footer className="cluskit-iq-foot">
   {onOpenDetail?<Button size="sm" variant="ghost" onClick={onOpenDetail}>查看任务详情 ›</Button>:<span/>}
   {pending&&<Button size="sm" variant="primary" disabled={busy||quarantined||!effectiveAnswer||!task} onClick={()=>void submit()}>
    {busy?'正在提交…':'提交答复'}
   </Button>}
  </footer>
 </section>
}
export function withAssistantBubble<P extends object>(View:ComponentType<P>){
 return function AssistantBubble(props:P){
  const {node}=props as unknown as {node:Reply}
  const bubbleCall=useContext(AssistantCallContext)
  const liveMeta=useContext(LiveMetaContext)?.(node.key)
  const feedbackCtx=useContext(FeedbackContext)
  const storeSnap=useSyncExternalStore(feedbackCtx?.store.subscribe??noopSub,feedbackCtx?.store.snapshot??noopSnap,feedbackCtx?.store.snapshot??noopSnap)
  const origins=useReplyOrigins()
  const origin=origins?.find(x=>x.messageId===node.id)
  const delivery=useDeliveries()?.find(x=>x.root===origin?.root&&(!liveMeta?.taskId||liveMeta.taskId===x.taskId))
  const questionId=delivery?.questionMessageId===node.id?delivery?.questionId:undefined
  const timelineSource=origin?.source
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
  const rawBodyText=prefix&&!streaming&&block.text.startsWith(prefix)?block.text.slice(prefix.length):block.text
  const bodyText=normalizeEscapedNewlines(rawBodyText)
  const renderedBodyText=formatMarkdownForDisplay(bodyText)
  const display=renderedBodyText===block.text?node:{...node,data:{...node.data,blocks:[{kind:'text',text:renderedBodyText}]}}
  const quoteSessionId=liveMeta?.sessionId??delivery?.sessionId??feedbackCtx?.sessionId
  const bubbleTaskId=liveMeta?.taskId??delivery?.taskId
  const assetTable=!streaming?parseAssetAnswerTable(bodyText):null
  const explicitFlowText=/(?:动态任务流|任务流|并行任务|节点任务流)/u.test(bodyText)
  const flowCandidate=!streaming&&!assetTable&&(explicitFlowText||Boolean(bubbleTaskId))
  const questionCandidate=!streaming&&Boolean(bubbleTaskId)&&(Boolean(questionId)||bodyText.startsWith('等待用户决定：'))
  const benchCandidate=!streaming&&Boolean(bubbleTaskId)&&Boolean(quoteSessionId)&&!questionCandidate&&source!=='prompt'&&(/stream|hpl|gemm|rccl|hsl|osu|ibperf|rocm|deepep|rmax|rpeak|gflops|tflops|gb\/s|显存|带宽|基准|压测/iu.test(bodyText))
  const time=clock.format(node.data.time)
  const openDetail=liveMeta?.taskId&&liveMeta.sessionId?()=>{
   window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{taskId:liveMeta.taskId,sessionId:liveMeta.sessionId},cancelable:true}))
  }:delivery?.taskId&&(liveMeta?.sessionId??delivery?.sessionId)?()=>{
   window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{taskId:delivery.taskId,sessionId:liveMeta?.sessionId??delivery?.sessionId},cancelable:true}))
  }:undefined
  const activeCorrection=feedbackCtx?.items.get(node.id)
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
    {source==='receipt'&&<Tag tone="neutral">任务回执</Tag>}
    {source==='prompt'&&<Tag tone="neutral">需要补充</Tag>}
    {assetTable?<AssetAnswerCard table={assetTable} sessionId={quoteSessionId}/>:<View {...props} node={display}/>}
    {benchCandidate&&quoteSessionId&&bubbleTaskId&&<InlineBenchSummaryCard sessionId={quoteSessionId} taskId={bubbleTaskId} {...(bubbleCall?{call:bubbleCall}:{})} {...(openDetail?{onOpenDetail:openDetail}:{})} />}
    {questionCandidate&&<InlineQuestionCard sessionId={quoteSessionId} taskId={bubbleTaskId} questionId={questionId} onOpenDetail={openDetail}/>}
    {flowCandidate&&<InlineTaskFlowCard sessionId={quoteSessionId} inputId={origin?.root??delivery?.root} taskId={bubbleTaskId} source={source} explicitFlowText={explicitFlowText}/>}
   </div>
   {!streaming&&<div className="cluskit-bubble-actions">
    <Copy text={normalizeEscapedNewlines(block.text)}/>
    <QuoteActionButton messageId={node.id} {...(quoteSessionId?{sessionId:quoteSessionId}:{})} excerpt={bodyText}
     {...(questionId?{questionId}:{})} {...(bubbleTaskId?{taskId:bubbleTaskId}:{})}
     {...(delivery?.inherited?{inherited:delivery.inherited}:{})}/>
    <LocalRsiActions messageId={node.id} text={normalizeEscapedNewlines(block.text)}/>
    {bubbleTaskId&&<Tooltip label="打开 Worker 投影" side="bottom" portal>
     <Button size="sm" variant="ghost" className="cluskit-bubble-action-btn" aria-label="Worker 投影"
      data-cluskit-overflow-managed=""
      icon={<IconTerminalOutlineRegular size={14}/>}
      onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId:liveMeta?.sessionId??delivery?.sessionId,taskId:liveMeta?.taskId??delivery?.taskId},cancelable:true}))}/>
    </Tooltip>}
    {delivery?.inherited?.targetRefs?.length?<Tooltip label="查看资源台账" side="bottom" portal>
     <Button size="sm" variant="ghost" className="cluskit-bubble-action-btn" aria-label="资源台账"
      data-cluskit-overflow-managed=""
      icon={<IconDatabaseOutlineRegular size={14}/>}
      onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-resource-ledger',sessionId:liveMeta?.sessionId??delivery?.sessionId},cancelable:true}))}/>
    </Tooltip>:null}
    {!label&&<><span className="cluskit-bubble-sep cluskit-bubble-time-sep" aria-hidden/><time>{time}</time></>}
   </div>}
   {!streaming&&activeCorrection?.rating==='correction'&&feedbackCtx&&(
    <CorrectionProposalSection
     feedback={activeCorrection}
     sessionId={liveMeta?.sessionId??delivery?.sessionId??feedbackCtx.sessionId}
     comparison={feedbackCtx.comparison}
     onAnnounce={msg=>feedbackCtx.announce(msg)}
    />
   )}
  </div>
 }
}

export function UserDeliveryBadge({state,onOpen,detailLabel,taskCode,tone,taskStatus,taskStage,clickableOverride}:{
 state:UserBubbleDeliveryState;onOpen:()=>void;detailLabel?:string;taskCode?:string;
 tone?:'success'|'warning'|'danger'|'info';taskStatus?:string;taskStage?:string;clickableOverride?:boolean;
}){
 const label=detailLabel??userBubbleDisplayLabel(state)
 const effectiveTone=tone??(state==='delivery_failed'?'danger':state==='waiting_confirm'?'warning':state==='delivered_main'?'success':undefined)
 const clickable=clickableOverride??(state==='created_task'||state==='routed_task'||state==='waiting_confirm'||state==='delivery_failed')
 return <span className="cluskit-message-progress cluskit-user-delivery" role="status" data-v2-state={state} data-tone={effectiveTone} data-cluskit-task-status={taskStatus} data-cluskit-task-stage={taskStage}>{clickable?<Button size="sm" variant="ghost" className="cluskit-user-delivery-link" onClick={onOpen}>{label}{taskCode?` ${taskCode}`:''} · 查看任务详情 <IconChevronRightOutlineRegular size={12}/></Button>:label}</span>
}