import {createContext,useContext,useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import type {ComposerBarProps,ConversationController,DraftAttachmentId} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {Button,IconChecklistOutlineRegular,IconCloseOutlineRegular,IconDatabaseOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantOnly,taskLabel,taskName,UiCallError,type AssistantStore} from './model.ts'
import {NativeAdmissionIdentity,nativeAdmissionSink,type AdmissionTarget,type NativeAdmissionReceipt} from './native-assistant-submit.ts'
import {AssistantPermissionPicker} from './permission-picker.tsx'
import {findOpsError,formatOpsError,lookupOpsError} from '../../plugin-ops-store/src/error-catalog.ts'
import type {ReplyToTarget} from '../src/cluster-scope.ts'

export const COMPOSER_MAX_FILE_BYTES=10*1024*1024*1024 // 10 GiB hard cap for native artifacts
const INVALID_FILENAME_RE=/[\u0000-\u001f\u007f\\/]|^\.\.?$/u
const PLAINTEXT_SECRET_RE=/(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:\bpassword|\bpasswd|\bpwd|密码|口令)\s*[:=：]\s*\S{4,})/iu

/** Guard against users accidentally pasting plaintext passwords/private keys into chat. */
export function detectPlaintextSecretInDraft(text:string):boolean{
 return PLAINTEXT_SECRET_RE.test(text)
}

export type RejectedDraftFile={id:string;name:string;size:number;code:string;message:string}

export function validateComposerFiles(
 files:readonly File[],
 existing:readonly {name:string;size:number}[]=[],
):{accepted:File[];rejected:RejectedDraftFile[]}{
 const accepted:File[]=[]
 const rejected:RejectedDraftFile[]=[]
 const seen=new Set(existing.map(f=>`${f.name}\0${f.size}`))
 for(let i=0;i<files.length;i++){
  const file=files[i]!
  const name=file.name??''
  if(!name||INVALID_FILENAME_RE.test(name)||name.includes('..')&&name.includes('/')){
   rejected.push({id:`rej-${Date.now()}-${i}-${name}`,name:name||'(未命名文件)',size:file.size,code:'assistant_attachment_invalid_path',message:'文件名或路径非法，请移除或替换为合规文件'})
   continue
  }
  if(file.size>COMPOSER_MAX_FILE_BYTES){
   rejected.push({id:`rej-${Date.now()}-${i}-${name}`,name,size:file.size,code:'assistant_attachment_too_large',message:'超出单文件 10 GB 上限（选文件即拦截） · 请移除或替换为合规文件'})
   continue
  }
  const key=`${name}\0${file.size}`
  if(seen.has(key)){
   rejected.push({id:`rej-${Date.now()}-${i}-${name}`,name,size:file.size,code:'assistant_attachment_duplicate',message:'已存在同名同大小文件 · 请移除重复项或替换'})
   continue
  }
  seen.add(key)
  accepted.push(file)
 }
 return {accepted,rejected}
}

export function describeComposerSubmitError(error:unknown,ctx:{hasTarget:boolean;hasAttachments:boolean}):string{
 const rawCode=error instanceof UiCallError?error.code
  :error&&typeof error==='object'&&'code' in error&&typeof (error as {code:unknown}).code==='string'?(error as {code:string}).code
  :undefined
 if(rawCode&&lookupOpsError(rawCode))return formatOpsError(rawCode)
 const msg=error instanceof Error?error.message:typeof error==='string'?error:''
 const matched=msg?findOpsError(msg):undefined
 if(matched)return formatOpsError(matched)
 if(msg&&/^[\u4e00-\u9fa5]/.test(msg.trim()))return msg.trim()
 if(msg&&/assistant_attachment_unsupported|unsupported/i.test(msg))return formatOpsError('assistant_attachment_unsupported')
 if(ctx.hasTarget)return '未能确认受理，请核对任务状态后重试。'
 if(ctx.hasAttachments)return '未能确认受理，请检查附件格式或大小后重试。'
 return '未能确认受理，请检查连接后重试。'
}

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
const quoteReplyEvent='cluskit-ui:quote-reply'
export function referenceTask(sessionId:string,taskId:string){
 return !window.dispatchEvent(new CustomEvent(referenceEvent,{detail:{sessionId,taskId},cancelable:true}))
}
export function quoteAssistantReply(sessionId:string,quote:ReplyToTarget){
 return !window.dispatchEvent(new CustomEvent(quoteReplyEvent,{detail:{sessionId,quote},cancelable:true}))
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
     return (item.code?.toLowerCase().includes(q)??false)||taskName(item).toLowerCase().includes(q)||item.title.toLowerCase().includes(q)||taskLabel(item).text.toLowerCase().includes(q)
    })
    .map(item=>({
     name:item.code?`${item.code} · ${taskName(item)}`:taskName(item),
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
   return (snap.data?.items??[]).map(item=>item.code?`${item.code} · ${taskName(item)}`:taskName(item))
  },
  subscribeLexicon(_session,listener){
   return store.subscribe(listener)
  },
 })
}

export type AssetTriggerCall=<T>(method:'ledgerNodes',request:object,signal?:AbortSignal)=>Promise<T>
type LedgerNode={object_ref:string;kind:string;display_name:string;lifecycle_state?:string;lifecycleState?:string}

/** Register the `@` inline asset-mention source backed by the real unified ledger. */
export function registerAssistantAssetTrigger(inputTriggers:TaskTriggerRegistrar,store:AssistantStore,call:AssetTriggerCall){
 return inputTriggers.registerSource({
  trigger:'@',
  name:'cluskit-assets',
  order:-20,
  showGroupTitle:false,
  async candidates(session,{query}){
   const snap=store.snapshot()
   if(!assistantOnly(snap)||snap.current!==session.sessionId||snap.phase!=='ready'||snap.data?.recovery.quarantined)return []
   try{
    const result=await call<{nodes:LedgerNode[]}>('ledgerNodes',{sessionId:session.sessionId})
    const q=query.trim().toLowerCase()
    return (result?.nodes??[])
     .filter(node=>(node.kind==='node'||node.kind==='pod')&&(!q||String(node.display_name??'').toLowerCase().includes(q)||String(node.object_ref??'').toLowerCase().includes(q)))
     .slice(0,30)
     .map(node=>({
      name:'@'+String(node.display_name??node.object_ref),
      description:node.kind==='pod'?'资产 · POD':'资产 · 节点',
      icon:IconDatabaseOutlineRegular,
      section:'资产',
      value:node.object_ref,
     }))
   }catch{return []}
  },
  onPick({candidate}){
   if(!candidate.value)return undefined
   const name=candidate.name.startsWith('@')?candidate.name:candidate.name
   return {text:name+(name.endsWith(' ')?'':' '),continue:false}
  },
  lexicon(session){
   const snap=store.snapshot()
   if(!assistantOnly(snap)||snap.current!==session.sessionId||snap.phase!=='ready'||snap.data?.recovery.quarantined)return []
   return []
  },
  subscribeLexicon(_session,listener){return store.subscribe(listener)},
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
  const [quote,setQuote]=useState<ReplyToTarget|undefined>(undefined)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState<LocalNotice|null>(null)
  const [rejectedFiles,setRejectedFiles]=useState<RejectedDraftFile[]>([])
  const stagedMetaRef=useRef(new Map<string,{name:string;size:number}>())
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
  const liveRef=useRef({liveInput,target,quote,enabled,inputActions:props.inputActions,sessionId,tasks:scope.data?.items??[]})
  liveRef.current={liveInput,target,quote,enabled,inputActions:props.inputActions,sessionId,tasks:scope.data?.items??[]}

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
     return call<{materialIds:string[];artifactIds?:string[]}>('admitAssistantAttachments',{sessionId,requestKey:key+':materials',attachments},signal)
    },
    releaseAttachments:ids=>{for(const id of ids)conversation.releaseDraftAttachment(id as DraftAttachmentId)},
    accepted:receipt=>{
     if(receipt.state==='assigned')showNotice('info','补充材料已保存。')
     store.refresh()
    },
   })
  },[sessionId,draftState,showNotice])

  // Task reference event from TaskDock / Rightbar ("@ 续办" / "在对话中引用续办")
  // and one-shot quote-reply event from assistant bubbles.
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
    setQuote(undefined)
    window.dispatchEvent(new CustomEvent('cluskit-ui:quote-cleared'))
    setTarget({referenceTaskId:detail.taskId})
    requestAnimationFrame(()=>{
     const editor=keyboardRef.current?.editor
     editor?.getRootElement()?.focus({preventScroll:true})
     editor?.focus()
    })
   }
   const onQuote=(event:Event)=>{
    const detail=(event as CustomEvent<{sessionId?:string;quote?:ReplyToTarget}>).detail
    if(event.defaultPrevented||!enabled||pending.current||detail?.sessionId!==sessionId||!detail.quote)return
    event.preventDefault()
    setTarget(undefined)
    setQuote(detail.quote)
    requestAnimationFrame(()=>{
     const editor=keyboardRef.current?.editor
     editor?.getRootElement()?.focus({preventScroll:true})
     editor?.focus()
    })
   }
   window.addEventListener(referenceEvent,onReference)
   window.addEventListener(quoteReplyEvent,onQuote)
   const onDraftFill=(event:Event)=>{
    const detail=(event as CustomEvent<{text?:unknown}>).detail
    if(!detail||typeof detail.text!=='string')return
    liveRef.current.inputActions?.setDraft(detail.text)
    const editor=keyboardRef.current?.editor
    editor?.getRootElement()?.focus({preventScroll:true})
    editor?.focus()
   }
   window.addEventListener('cluskit-ui:draft-fill',onDraftFill)
   return ()=>{
    window.removeEventListener(referenceEvent,onReference)
    window.removeEventListener(quoteReplyEvent,onQuote)
    window.removeEventListener('cluskit-ui:draft-fill',onDraftFill)
   }
  },[enabled,sessionId])

  const send=useCallback(async()=>{
   const {liveInput:currentInput,target:currentTarget,quote:currentQuote,enabled:isEnabled,inputActions,sessionId:sid,tasks:currentTasks}=liveRef.current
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
   if(detectPlaintextSecretInDraft(text)){
    showNotice('error',formatOpsError('credential_plaintext_in_chat'))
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
     for(const id of attachmentIds){
      inputActions?.removeAttachment(id)
      stagedMetaRef.current.delete(id)
     }
     setRejectedFiles([])
     setTarget(undefined)
     setQuote(undefined)
     if(currentQuote)window.dispatchEvent(new CustomEvent('cluskit-ui:quote-sent'))
    },currentQuote?{replyTo:currentQuote}:autoTarget)
   }catch(err){
    if(!attempt.signal.aborted){
     showNotice('error',describeComposerSubmitError(err,{hasTarget:Boolean(currentTarget),hasAttachments:attachmentIds.length>0}))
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
   return new Proxy(base,{
    get(target,prop){
     if(prop==='submit'){
      return (mode:Parameters<typeof base.submit>[0],source?:Parameters<typeof base.submit>[1])=>{
       if(liveRef.current.liveInput?.phase==='claimed'){
        target.submit(mode,source)
        return
       }
       void send()
      }
     }
     const value=Reflect.get(target,prop,target)
     return typeof value==='function'?value.bind(target):value
    },
   })
  },[props.keyboard,send])

  // Stage files directly as local drafts with static pre-validation (no upload progress bar before send).
  const wrappedAddFiles=useCallback((files:readonly File[])=>{
   const {sessionId:sid,inputActions,liveInput:currentInput}=liveRef.current
   if(!sid||!inputActions||!files.length)return null
   const activeIds=new Set(currentInput?.attachmentIds??[])
   for(const k of [...stagedMetaRef.current.keys()]){if(!activeIds.has(k as DraftAttachmentId))stagedMetaRef.current.delete(k)}
   const {accepted,rejected}=validateComposerFiles(files,[...stagedMetaRef.current.values()])
   if(rejected.length>0){
    setRejectedFiles(prev=>[...prev,...rejected])
    showNotice('error',`${rejected[0]!.name}：${rejected[0]!.message}`)
   }
   if(accepted.length===0){
    return rejected[0]?.message??'文件未通过静态前置校验。'
   }
   try{
    const created=conversation.createDrafts(sid,accepted,false)
    if(!inputActions.addAttachments(created.map(d=>d.id))){
     for(const d of created)conversation.releaseDraftAttachment(d.id)
     return '当前无法添加附件，请稍后重试。'
    }
    created.forEach((d,idx)=>{
     const f=accepted[idx]
     if(f)stagedMetaRef.current.set(d.id,{name:f.name,size:f.size})
    })
    return null
   }catch(e){
    const msg=describeComposerSubmitError(e,{hasTarget:false,hasAttachments:true})
    showNotice('error',msg)
    return msg
   }
  },[showNotice])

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
  // - Mount independent assistant 4-tier PermissionPicker in `conversation.input.permission`
  // - Replace model seat with PolicyPicker
  // - Mount Web RelaySwitch on left alongside any native left controls
  const wrappedRenderSlot=useCallback((key:string,...args:unknown[]):ReactNode=>{
   if(key==='conversation.input.attachments'&&(!forwarded||forwarded.has(key)))return props.renderSlot('cluskit.conversation.input.attachments',...args)
   if(key==='conversation.input.overlay'&&(!forwarded||forwarded.has(key)))return props.renderSlot('cluskit.conversation.input.overlay',...args)
   if(key==='conversation.input.permission'&&sessionId)return <AssistantPermissionPicker sessionId={sessionId} call={call as never} disabled={!enabled||busy}/>
   if(key==='conversation.input.model')return policy
   if(key==='conversation.input.left'){
    const extra=forwarded?.has(key)?props.renderSlot('cluskit.conversation.input.left',...args):null
    return extra?<>{relay}{extra}</>:relay
   }
   if(key==='conversation.input.right'&&forwarded?.has(key))return props.renderSlot('cluskit.conversation.input.right',...args)
   if(key==='conversation.input.activity'&&forwarded?.has(key))return props.renderSlot('cluskit.conversation.input.activity',...args)
   if(key==='conversation.composer.dock')return null
   return null
  },[props.renderSlot,policy,relay,forwarded,sessionId,call,enabled,busy])

  const wrappedRenderSlotChain=useCallback((key:string,owner:unknown,opts?:{fallback?:ReactNode}):ReactNode=>{
   if(key==='conversation.input.placeholder'&&forwarded?.has(key))return props.renderSlotChain('cluskit.conversation.input.placeholder',owner,opts)
   return opts?.fallback??null
  },[props.renderSlotChain,forwarded])

  const accessory=(target||quote||rejectedFiles.length>0)?<div className="cluskit-task-reference">
   {rejectedFiles.map(rej=><span key={rej.id} className="cluskit-task-pill cluskit-attachment-rejected" data-testid="cluskit-rejected-file" role="alert" style={{borderColor:'var(--dsh-danger,#d93025)',color:'var(--dsh-danger,#d93025)',background:'rgba(217,48,37,0.06)'}}>
    <span>{rej.name} · {rej.message}</span>
    <Button size="sm" className="cluskit-task-pill-close" aria-label={`移除 ${rej.name}`} onClick={()=>setRejectedFiles(prev=>prev.filter(x=>x.id!==rej.id))}>
     <IconCloseOutlineRegular size={12}/>
    </Button>
   </span>)}
   {quote?<span className="cluskit-task-pill cluskit-quote-pill" data-testid="cluskit-quote-strip" data-quote-tier={quote.quoteTier}>
    <span>{quote.quoteTier===1?'答复待办问题':'引用回复'} · 「{quote.quoteExcerpt?.slice(0,48)??'助手消息'}」{quote.clusterScope?` [${quote.clusterScope}]`:''}</span>
    <span className="cluskit-quote-badge" data-tier={quote.quoteTier}>{quote.quoteTier===1?'直投该问题':'上下文锚点'}</span>
    <Button size="sm" className="cluskit-task-pill-close" aria-label="取消引用回复" disabled={busy} onClick={()=>{setQuote(undefined);window.dispatchEvent(new CustomEvent('cluskit-ui:quote-cleared'))}}>
     <IconCloseOutlineRegular size={12}/>
    </Button>
   </span>:target?<span className="cluskit-task-pill">
    <span>{task?`续办目标：@${task.code?`${task.code} · `:''}${taskName(task)}`:'引用「任务已不可用」'}</span>
    <Button size="sm" className="cluskit-task-pill-close" aria-label="取消引用" disabled={busy} onClick={()=>setTarget(undefined)}>
     <IconCloseOutlineRegular size={12}/>
    </Button>
   </span>:null}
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
    placeholder="发消息或创建任务，/ 调用指令，@ 文件、资产或任务"
   />
  </div>
 }
}
