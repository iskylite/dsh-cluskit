import {createContext,useContext,useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import type {ComposerBarProps,ConversationController,DraftAttachmentId} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {Button,IconChecklistOutlineRegular,IconCloseOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantOnly,taskLabel,taskName,type AssistantStore} from './model.ts'
import {NativeAdmissionIdentity,nativeAdmissionSink,type AdmissionTarget,type NativeAdmissionReceipt} from './native-assistant-submit.ts'

type LocalNotice={level:'info'|'error';text:string;seq:number}

// Keep unfinished task-reference targets & idempotency keys across panel switches.
export const HomeSuggestions=createContext<((fill:(text:string)=>void)=>ReactNode)|null>(null)
export type AssistantDraft={
 target:AdmissionTarget|undefined
 identity:NativeAdmissionIdentity
}

export type AssistantComposerDeps={
 drafts:Map<SessionId,AssistantDraft>
 store:AssistantStore
 conversation:ConversationController
 call:<T>(method:'admitAssistant'|'admitAssistantAttachments',request:object,signal?:AbortSignal)=>Promise<T>
 relay:ReactNode
 policy:ReactNode
 forwarded?:ReadonlySet<string>
}

const referenceEvent='cluskit-ui:task-reference'
export function referenceTask(sessionId:string,taskId:string){
 return !window.dispatchEvent(new CustomEvent(referenceEvent,{detail:{sessionId,taskId},cancelable:true}))
}

type TaskTriggerCandidate={
 readonly name:string
 readonly description?:string
 readonly icon?:ComponentType<{size?:number}>
 readonly section?:string
 readonly value?:string
}
export type TaskTriggerRegistrar={
 registerSource(source:{
  readonly trigger:'@'
  readonly name:string
  readonly order?:number
  readonly showGroupTitle?:boolean
  candidates(session:{readonly sessionId:string},req:{readonly query:string}):Promise<readonly TaskTriggerCandidate[]>
  onPick(pick:{readonly candidate:TaskTriggerCandidate;readonly session:{readonly sessionId:string}}):{readonly text:string;readonly continue?:boolean}|undefined
  lexicon?(session:{readonly sessionId:string}):readonly string[]|undefined
  subscribeLexicon?(session:{readonly sessionId:string},listener:()=>void):()=>void
 }):()=>void
}

/** Register the `@` inline task-mention source for the assistant composer. */
export function registerAssistantTaskTrigger(inputTriggers:TaskTriggerRegistrar,store:AssistantStore){
 return inputTriggers.registerSource({
  trigger:'@',
  name:'cluskit-tasks',
  order:-10,
  showGroupTitle:false,
  async candidates(session,{query}){
   const snap=store.snapshot()
   if(!assistantOnly(snap)||snap.current!==session.sessionId||snap.phase!=='ready'||snap.data?.recovery.quarantined)return []
   const q=query.trim().toLowerCase()
   return (snap.data?.items??[])
    .filter(item=>{
     if(!q)return true
     return taskName(item).toLowerCase().includes(q)||item.title.toLowerCase().includes(q)||taskLabel(item).text.toLowerCase().includes(q)
    })
    .map(item=>({
     name:taskName(item),
     description:taskLabel(item).text,
     icon:IconChecklistOutlineRegular,
     section:'运维任务',
     value:item.id,
    }))
  },
  onPick({candidate,session}){
   if(!candidate.value)return undefined
   referenceTask(session.sessionId,candidate.value)
   return {text:'',continue:false}
  },
  lexicon(session){
   const snap=store.snapshot()
   if(!assistantOnly(snap)||snap.current!==session.sessionId||snap.phase!=='ready'||snap.data?.recovery.quarantined)return []
   return (snap.data?.items??[]).map(item=>taskName(item))
  },
  subscribeLexicon(_session,listener){
   return store.subscribe(listener)
  },
 })
}

type NativeInputBarProps=ComposerBarProps<
 'conversation.input.attachments'|'conversation.input.overlay'|'conversation.input.permission'|
 'conversation.input.left'|'conversation.input.plan'|'conversation.input.right'|
 'conversation.input.model'|'conversation.input.activity'|'conversation.composer.dock'|
 'conversation.input.placeholder'
> & {
 renderSlot:(key:string,...args:unknown[])=>ReactNode
 renderSlotChain:(key:string,owner:unknown,opts?:{fallback?:ReactNode})=>ReactNode
}

/**
 * Reuse DSH's native InputBar inside the assistant's cloned conversation.content factory.
 * Preserves Lexical editor, text/image/file paste, quotes/references, command menu,
 * voice activity, native attachment rail, native Send spinner, and anchored Toast notices
 * — while replacing ordinary model selection with PolicyPicker and suppressing
 * ordinary-session permission, plan, and bottom dock controls.
 */
export function withAssistantInputBar(StockInputBar:ComponentType<NativeInputBarProps>,deps:AssistantComposerDeps){
 const {drafts,store,conversation,call,relay,policy,forwarded}=deps
 return function AssistantNativeInputBar(props:NativeInputBarProps){
  const sessionId=props.sessionId
  const scope=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  const enabled=Boolean(sessionId)&&assistantOnly(scope)&&scope.current===sessionId&&scope.phase==='ready'&&!scope.data?.recovery.quarantined
  const draftState=useMemo<AssistantDraft>(()=>{
   if(!sessionId)return {target:undefined,identity:new NativeAdmissionIdentity()}
   let entry=drafts.get(sessionId)
   if(!entry){entry={target:undefined,identity:new NativeAdmissionIdentity()};drafts.set(sessionId,entry)}
   return entry
  },[sessionId])
  const [target,setTarget]=useState<AdmissionTarget|undefined>(draftState.target)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState<LocalNotice|null>(null)
  const containerRef=useRef<HTMLDivElement|null>(null)
  const noticeSeq=useRef(0)
  const pending=useRef<AbortController|null>(null)

  useEffect(()=>{setTarget(draftState.target)},[draftState])
  useEffect(()=>{draftState.target=target},[draftState,target])
  useEffect(()=>()=>pending.current?.abort(),[])

  const showNotice=useCallback((level:'error'|'info',text:string)=>{
   noticeSeq.current+=1
   setNotice({level,text,seq:noticeSeq.current})
  },[])

  const liveInput=props.useInput(s=>s)
  const liveRef=useRef({liveInput,target,enabled,inputActions:props.inputActions,sessionId,tasks:scope.data?.items??[]})
  liveRef.current={liveInput,target,enabled,inputActions:props.inputActions,sessionId,tasks:scope.data?.items??[]}

  const tasks=scope.data?.items??[]
  const taskId=target?.taskId??target?.referenceTaskId
  const task=tasks.find(t=>t.id===taskId)
  const unavailable=Boolean(target&&!task)

  const submitSink=useMemo(()=>{
   if(!sessionId)return null
   return nativeAdmissionSink({
    sessionId,identity:draftState.identity,
    admit:(request,signal)=>{
     const s=store.snapshot()
     if(!assistantOnly(s)||s.current!==sessionId||s.phase!=='ready'||s.data?.recovery.quarantined)throw Error('assistant_unavailable')
     return call<NativeAdmissionReceipt>('admitAssistant',request,signal)
    },
    resolveMaterials:async(ids,signal,key)=>{
     const {attachments}=await conversation.serializeDraftAttachments(ids as readonly DraftAttachmentId[])
     signal.throwIfAborted()
     return (await call<{materialIds:string[]}>('admitAssistantAttachments',{sessionId,requestKey:key+':materials',attachments},signal)).materialIds
    },
    releaseAttachments:ids=>{for(const id of ids)conversation.releaseDraftAttachment(id as DraftAttachmentId)},
    accepted:receipt=>{
     if(receipt.state==='assigned')showNotice('info','补充材料已保存。')
     store.refresh()
    },
   })
  },[sessionId,draftState,showNotice])

  // Task reference event from TaskDock / Rightbar ("@ 续办" / "在对话中引用续办").
  const keyboardRef=useRef(props.keyboard)
  keyboardRef.current=props.keyboard
  useEffect(()=>{
   if(!sessionId)return
   const onReference=(event:Event)=>{
    const detail=(event as CustomEvent<{sessionId?:string;taskId?:string}>).detail
    const current=store.snapshot()
    if(event.defaultPrevented||!enabled||pending.current||detail?.sessionId!==sessionId||
       !assistantOnly(current)||current.current!==sessionId||current.phase!=='ready'||current.data?.recovery.quarantined||
       !current.data?.items?.some(item=>item.id===detail.taskId)||!detail.taskId)return
    event.preventDefault()
    setTarget({referenceTaskId:detail.taskId})
    requestAnimationFrame(()=>{
     const editor=keyboardRef.current?.editor
     editor?.getRootElement()?.focus({preventScroll:true})
     editor?.focus()
    })
   }
   window.addEventListener(referenceEvent,onReference)
   return ()=>window.removeEventListener(referenceEvent,onReference)
  },[enabled,sessionId])

  const send=useCallback(async()=>{
   const {liveInput:currentInput,target:currentTarget,enabled:isEnabled,inputActions,sessionId:sid,tasks:currentTasks}=liveRef.current
   if(!sid||!isEnabled||!submitSink||pending.current)return
   const currentTaskId=currentTarget?.taskId??currentTarget?.referenceTaskId
   if(currentTarget&&!currentTasks.some(t=>t.id===currentTaskId))return
   const kb=keyboardRef.current as (typeof props.keyboard & {snapshot?:{draft:string;attachmentIds:readonly DraftAttachmentId[]};state?:{getSnapshot:()=>{draft:string;attachmentIds:readonly DraftAttachmentId[]}}})|undefined
   const snap=kb?.snapshot??kb?.state?.getSnapshot()
   const domText=kb?.editor?.getRootElement()?.textContent??''
   const text=snap?.draft||currentInput?.draft||domText
   const attachmentIds=[...(snap?.attachmentIds??currentInput?.attachmentIds??[])]
   if(!text.trim()){
    if(attachmentIds.length>0)showNotice('error','请先输入消息内容。')
    return
   }
   // 自动材料注入：@任务 + 附件无需任何手工开关，直接按 taskId 归属为该任务的补充材料。
   // 下一次构造该任务 Worker 的 ContextManifest 时，经 already-admitted materialIds 注入。
   const autoTarget=(()=>{
    if(!currentTarget?.referenceTaskId||attachmentIds.length===0)return currentTarget
    const t=currentTasks.find(x=>x.id===currentTarget.referenceTaskId)
    if(!t||t.status==='completed'||t.status==='cancelled'||t.controlIntent==='stop')return currentTarget
    return {taskId:t.id,expectedRevision:t.revision,expectedControlRevision:t.controlRevision}
   })()
   const attempt=new AbortController()
   pending.current=attempt
   setBusy(true)
   try{
    await submitSink(text,attachmentIds,attempt.signal,()=>{
     inputActions?.setDraft('')
     for(const id of attachmentIds)inputActions?.removeAttachment(id)
     setTarget(undefined)
    },autoTarget)
   }catch{
    if(!attempt.signal.aborted){
     showNotice('error',currentTarget?'未能确认受理，请核对任务状态后重试。':attachmentIds.length?'未能确认受理，请检查附件是否已上传后重试。':'未能确认受理，请检查连接后重试。')
     store.refresh()
    }
   }finally{
    pending.current=null
    if(!attempt.signal.aborted)setBusy(false)
   }
  },[submitSink,showNotice])

  // Wrap native keyboard so Enter and Send button route plain drafts to nativeAdmissionSink
  // while allowing claimed slash commands to execute through the native shell.
  const wrappedKeyboard=useMemo(()=>{
   const base=props.keyboard
   if(!base)return undefined
   const proxy=Object.create(base) as typeof base
   proxy.submit=(mode,source)=>{
    if(liveRef.current.liveInput?.phase==='claimed'){
     base.submit(mode,source)
     return
    }
    void send()
   }
   return proxy
  },[props.keyboard,send])

  // Stage files directly as local drafts so both Desktop and Web flow through admitAssistantAttachments.
  const wrappedAddFiles=useCallback((files:readonly File[])=>{
   const {sessionId:sid,inputActions}=liveRef.current
   if(!sid||!inputActions||!files.length)return null
   try{
    const created=conversation.createDrafts(sid,[...files],false)
    if(!inputActions.addAttachments(created.map(d=>d.id))){
     for(const d of created)conversation.releaseDraftAttachment(d.id)
     return '当前无法添加附件，请稍后重试。'
    }
    return null
   }catch(e){
    return e instanceof Error?e.message:'添加附件失败。'
   }
  },[])

  // Overlay our sending phase onto native InputState with referential stability
  // so useSyncExternalStore selectors that return the whole state never loop.
  const busyCache=useRef<{src:unknown;out:unknown}|null>(null)
  const wrappedUseInput=useCallback(((select:(state:NonNullable<typeof liveInput>)=>unknown,equal?:(a:unknown,b:unknown)=>boolean)=>
   props.useInput(state=>{
    if(!busy)return select(state)
    const cached=busyCache.current
    const overlaid=cached&&cached.src===state?cached.out:(busyCache.current={src:state,out:{...state,phase:'sending'}}).out
    return select(overlaid as NonNullable<typeof liveInput>)
   },equal)) as typeof props.useInput,[props.useInput,busy])

  // Route our Toast notices into native InputBar's own anchored <Toast>.
  const wrappedUseNotices=useCallback(((select:(n:LocalNotice|null)=>unknown,equal?:(a:unknown,b:unknown)=>boolean)=>
   props.useNotices(nativeNotice=>{
    const chosen=notice&&(!nativeNotice||notice.seq>=nativeNotice.seq)?notice:nativeNotice
    return select(chosen)
   },equal)) as typeof props.useNotices,[props.useNotices,notice])

  // Scoped child-slot routing inside native InputBar:
  // - Keep native attachment rail, `@` / `/` trigger overlay, activity (voice), right & placeholder slots
  // - Replace model seat with PolicyPicker
  // - Mount Web RelaySwitch on left alongside any native left controls
  // - Suppress ordinary-session permission, plan, and bottom composer.dock
  const wrappedRenderSlot=useCallback((key:string,...args:unknown[]):ReactNode=>{
   if(key==='conversation.input.attachments'&&(!forwarded||forwarded.has(key)))return props.renderSlot('cluskit.conversation.input.attachments',...args)
   if(key==='conversation.input.overlay'&&(!forwarded||forwarded.has(key)))return props.renderSlot('cluskit.conversation.input.overlay',...args)
   if(key==='conversation.input.model')return policy
   if(key==='conversation.input.left'){
    const extra=forwarded?.has(key)?props.renderSlot('cluskit.conversation.input.left',...args):null
    return extra?<>{relay}{extra}</>:relay
   }
   if(key==='conversation.input.right'&&forwarded?.has(key))return props.renderSlot('cluskit.conversation.input.right',...args)
   if(key==='conversation.input.activity'&&forwarded?.has(key))return props.renderSlot('cluskit.conversation.input.activity',...args)
   return null
  },[props.renderSlot,policy,relay,forwarded])

  const wrappedRenderSlotChain=useCallback((key:string,owner:unknown,opts?:{fallback?:ReactNode}):ReactNode=>{
   if(key==='conversation.input.placeholder'&&forwarded?.has(key))return props.renderSlotChain('cluskit.conversation.input.placeholder',owner,opts)
   return opts?.fallback??null
  },[props.renderSlotChain,forwarded])

  const accessory=target?<div className="cluskit-task-reference">
   <span className="cluskit-task-pill">
    <span>{task?`续办目标：@${taskName(task)}`:'引用「任务已不可用」'}</span>
    <Button size="sm" className="cluskit-task-pill-close" aria-label="取消引用" disabled={busy} onClick={()=>setTarget(undefined)}>
     <IconCloseOutlineRegular size={12}/>
    </Button>
   </span>
  </div>:undefined

  const editor=props.keyboard?.editor??null
  const canFillSuggestion=enabled&&!unavailable&&!busy
  const {blocked:_blocked,onRequestWorkspace:_onRequestWorkspace,accessory:_accessory,...restProps}=props
  const suggestions=useContext(HomeSuggestions)
  return <div ref={containerRef} className="cluskit-composer" data-cluskit-session-ui>
   {suggestions?.(text=>{
    if(!canFillSuggestion||!props.inputActions)return
    if(!liveInput?.draft&&!editor?.getRootElement()?.textContent)props.inputActions.setDraft(text)
    editor?.focus()
   })}
   <StockInputBar
    {...restProps}
    keyboard={wrappedKeyboard}
    addFiles={wrappedAddFiles}
    useInput={wrappedUseInput}
    useNotices={wrappedUseNotices}
    renderSlot={wrappedRenderSlot}
    renderSlotChain={wrappedRenderSlotChain as never}
    disabled={!enabled||unavailable}
    stop={undefined}
    retry={undefined}
    {...(accessory?{accessory}:{})}
    placeholder="向运维助手发送消息"
   />
  </div>
 }
}
