import {useEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react'
import type {ConversationController,ComposerAttachment} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {DshSelect} from './dsh-select.tsx'
import {Button,Checkbox,Input,IconPlusOutlineMedium,IconSendOutlineMedium} from '@deepseek-ai/dsh-client-ui-primitives'
import {MultilineField} from './multiline-field.tsx'
import {TaskCaption} from './assistant-activities.tsx'
import {taskOption,assistantOnly,type AssistantStore} from './model.ts'
import {NativeAdmissionIdentity,nativeAdmissionSink,type AdmissionTarget,type NativeAdmissionReceipt} from './native-assistant-submit.ts'

// Keep unfinished submissions only for the lifetime of this client. Navigating
// away unmounts the panel, but must not change the draft's occurrence key.
export type AssistantDraft={
 text:string
 target:AdmissionTarget|undefined
 files:readonly ComposerAttachment[]
 identity:NativeAdmissionIdentity
}
type Props={
 sessionId:SessionId
 drafts:Map<SessionId,AssistantDraft>
 store:AssistantStore
 conversation:ConversationController
 call:<T>(method:'admitAssistant'|'admitAssistantAttachments',request:object,signal?:AbortSignal)=>Promise<T>
 relay:ReactNode
 policy:ReactNode
}

const referenceEvent='cluskit-ui:task-reference'
export function referenceTask(sessionId:string,taskId:string){
 return !window.dispatchEvent(new CustomEvent(referenceEvent,{detail:{sessionId,taskId},cancelable:true}))
}

// The public composer chain keeps the original bar mounted underneath. Only a
// Cluskit-owned session elects this entry. Never change the host input machine.
export function AssistantComposer({sessionId,drafts,store,conversation,call,relay,policy}:Props){
 const scope=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const enabled=assistantOnly(scope)&&scope.current===sessionId&&scope.phase==='ready'&&!scope.data?.recovery.quarantined
 const [draft]=useState<AssistantDraft>(()=>drafts.get(sessionId)??{text:'',target:undefined,files:[],identity:new NativeAdmissionIdentity()})
 const [text,edit]=useState(draft.text)
 const [error,report]=useState('')
 const [busy,wait]=useState(false)
 const [saved,setSaved]=useState(false)
 const [target,setTarget]=useState(draft.target)
 const tasks=scope.data?.items??[]
 const taskId=target?.taskId??target?.referenceTaskId
 const task=tasks.find(t=>t.id===taskId)
 const canSupplement=task&&task.status!=='completed'&&task.status!=='cancelled'&&task.controlIntent!=='stop'
 const supplement=target?.taskId!==undefined
 const unavailable=!!target&&!task
 const input=useRef<HTMLTextAreaElement>(null)
 const file=useRef<HTMLInputElement>(null)
 const pending=useRef<AbortController|null>(null)
 const [files,update]=useState(draft.files)
 useEffect(()=>{
  Object.assign(draft,{text,files,target})
  drafts.set(sessionId,draft)
 },[drafts,sessionId,draft,text,files,target])
 const [submit]=useState(()=>nativeAdmissionSink({
  sessionId,identity:draft.identity,
  admit:(request,signal)=>{
   const s=store.snapshot()
   if(!assistantOnly(s)||s.current!==sessionId||s.phase!=='ready'||s.data?.recovery.quarantined)throw Error('assistant_unavailable')
   return call<NativeAdmissionReceipt>('admitAssistant',request,signal)
  },
  resolveMaterials:async(_ids,signal,key)=>{
   const {attachments}=await conversation.serializeDraftAttachments(draft.files.map(d=>d.id))
   signal.throwIfAborted()
   return (await call<{materialIds:string[]}>('admitAssistantAttachments',{sessionId,requestKey:key+':materials',attachments},signal)).materialIds
  },
  releaseAttachments:ids=>{for(const id of ids)conversation.releaseDraftAttachment(id as ComposerAttachment['id'])},
  accepted:receipt=>{setSaved(receipt.state==='assigned');store.refresh()},
 }))
 useEffect(()=>()=>pending.current?.abort(),[])
 // Referencing changes only the structured draft target. Keep text, selection,
 // attachments and the guarded submit path intact, including failed retries.
 useEffect(()=>{
  const reference=(event:Event)=>{
   const detail=(event as CustomEvent<{sessionId?:string;taskId?:string}>).detail
   const current=store.snapshot()
   if(event.defaultPrevented||!enabled||pending.current||detail?.sessionId!==sessionId||
      !assistantOnly(current)||current.current!==sessionId||current.phase!=='ready'||current.data?.recovery.quarantined||
      !current.data?.items?.some(item=>item.id===detail.taskId)||!detail.taskId)return
   event.preventDefault()
   setTarget({referenceTaskId:detail.taskId});report('');setSaved(false)
   // Focus after native Menu has restored its trigger, if still mounted.
   requestAnimationFrame(()=>input.current?.focus())
  }
  window.addEventListener(referenceEvent,reference)
  return ()=>window.removeEventListener(referenceEvent,reference)
 },[enabled,sessionId,store])
 const send=async()=>{
  if(!enabled||unavailable||pending.current||!text.trim())return
  const attempt=new AbortController()
  pending.current=attempt;wait(true);report('')
  try{
   await submit(text,files.map(d=>d.id),attempt.signal,()=>{edit('');update([]);setTarget(undefined)},target)
  }catch(reason){
   if(!attempt.signal.aborted){
    report(reason instanceof Error&&reason.message==='cluskit/web-companion-version'?'Web 后台未提供就绪信息，本条未发送。草稿已保留，请用与界面相同的版本重启后台后再发送。':
     reason instanceof Error&&reason.message==='cluskit/companion-not-ready'?'运维助手后台未就绪，本条未发送。草稿已保留，请在后台恢复后再发送。':target?'未能确认受理，请核对任务状态后重试。':files.length?'未能确认受理，请检查附件是否已上传后重试。':'未能确认受理，请检查连接后重试。')
    store.refresh()
   }
  }finally{pending.current=null;if(!attempt.signal.aborted)wait(false)}
 }
 return <div className="cluskit-composer" data-cluskit-session-ui>
  {target&&<div className="cluskit-task-reference">
   {task?<TaskCaption task={task} reference/>:<span>引用「任务已不可用」</span>}
   {task&&(canSupplement||supplement)&&<Checkbox label="直接补充材料" disabled={!enabled||busy} checked={supplement}
    onChange={checked=>setTarget(checked?{taskId:task.id,expectedRevision:task.revision,expectedControlRevision:task.controlRevision}:{referenceTaskId:task.id})}/>}
   <Button size="sm" disabled={busy} onClick={()=>{setTarget(undefined);report('')}}>取消引用</Button>
  </div>}
  <MultilineField ref={input} aria-label="运维助手消息" placeholder={supplement?'将内容和附件直接保存到任务':'向运维助手发送消息'} rows={2} disabled={!enabled||busy}
   value={text} onChange={e=>{edit(e.target.value);setSaved(false);report('')}} onKeyDown={e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send()}
   }}/>
  {files.length>0&&<div className="cluskit-composer-files">{files.map(d=><Button key={d.id} size="sm" disabled={busy} onClick={()=>{
   conversation.releaseDraftAttachment(d.id);update(files.filter(f=>f.id!==d.id))
  }}><span>{d.file.name}</span> ×</Button>)}</div>}
  {error&&<div role="alert">{error}</div>}
  {saved&&<div role="status" className="cluskit-task-reference">补充材料已保存。</div>}
  <div className="cluskit-composer-actions">
   <span hidden><Input type="file" multiple hidden ref={file} onChange={e=>{
    const selected=Array.from(e.target.files??[]);e.target.value=''
    if(selected.length)update([...files,...conversation.createDrafts(sessionId,selected,false)])
   }}/></span>
   <Button size="sm" className="cluskit-add-file" aria-label="添加附件" title="添加附件" disabled={!enabled||busy} onClick={()=>file.current?.click()}>
    <IconPlusOutlineMedium size={14}/>
   </Button>
   {relay}
   {!target&&tasks.length>0&&<DshSelect variant="composer" align="start" label="引用任务" value="" disabled={!enabled||busy}
    options={tasks.map(t=>({value:t.id,...taskOption(t)}))}
    onChange={id=>referenceTask(sessionId,id)}/>}
   <div className="cluskit-send-group">
    {policy}
   <Button variant="primary" size="sm" className="cluskit-send" aria-label={busy?'发送中…':'发送'} title="发送" disabled={!enabled||unavailable||busy||!text.trim()} onClick={()=>void send()}>
    <IconSendOutlineMedium size={16}/>
   </Button>
   </div>
  </div>
 </div>
}
