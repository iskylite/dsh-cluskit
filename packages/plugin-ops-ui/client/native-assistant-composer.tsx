/** The single native Harness composer keeps its Shell, editor, attachments, Slots and styles. */
import type {Context} from '@deepseek-ai/cordis'
import type {ISessions,SessionBinding} from '@deepseek-ai/dsh-api-session-controller/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ComposerAttachment,ConversationController,DraftAttachmentId,SessionInput,SubmitAttachment,SubmitOutcome} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {AssistantStore} from './model.ts'
import {NativeAdmissionIdentity,nativeAdmissionSink,type NativeAdmissionReceipt,type NativeAdmissionRequest} from './native-assistant-submit.ts'

// The stock alpha.4 SDK does not declare a submission hook. Keep the optional
// capability local to the plugin; never augment the SDK or patch an InputHub.
interface NativeSubmissionAdapter {
 submit(text:string,ids:readonly DraftAttachmentId[],mode:NonNullable<Parameters<SessionInput['submit']>[0]>,signal:AbortSignal,accept:()=>void):Promise<SubmitOutcome>
}
interface SubmissionHost {
 registerSubmissionAdapter(binding:SessionBinding,adapter:NativeSubmissionAdapter):()=>void
}
export function supportsNativeSubmission(input:unknown):input is SubmissionHost{
 return typeof input==='object'&&input!==null&&'registerSubmissionAdapter' in input&&typeof input.registerSubmissionAdapter==='function'
}

export interface NativeMaterialRequest {
 sessionId:string
 clientMessageId:string
 attachmentIds:readonly string[]
 attachments:readonly ComposerAttachment[]
 serialized:readonly SubmitAttachment[]
 signal:AbortSignal
}
export interface NativeAssistantComposerOptions {
 store:AssistantStore
 call:<T>(method:'admitAssistant'|'retryAssistant',request:object,signal?:AbortSignal)=>Promise<T>
 /** Import EVERY native attachment before admitting text; the occurrence key is stable across receipt loss. */
 resolveMaterials?:(request:NativeMaterialRequest)=>Promise<string[]>
}
const IDENTITY='cluskit.native-assistant-admission.'

/** Bind only the exact owner assistant generation. No Slot registrations or alternate editor exist here. */
export function installNativeAssistantComposer(ctx:Context,options:NativeAssistantComposerOptions):()=>void{
 const sessions=ctx.get('sessions') as unknown as ISessions
 const conversation=ctx.get('conversation') as unknown as ConversationController
 const input=conversation.input
 if(!supportsNativeSubmission(input))throw Error('native_submission_adapter_unavailable')
 const installed=new Map<SessionBinding,()=>void>()
 const assistantId=()=>options.store.snapshot().data?.assistantSessionId
 const install=(binding:SessionBinding)=>{
  const {sessionId}=binding,identity=new NativeAdmissionIdentity()
  try{identity.restore(JSON.parse(localStorage.getItem(IDENTITY+sessionId)??'null'))}catch{/* No pending identity or browser storage is unavailable. */}
  const release=(ids:readonly string[])=>{for(const id of ids)conversation.releaseDraftAttachment(id as Parameters<ConversationController['releaseDraftAttachment']>[0])}
  const sink=nativeAdmissionSink({sessionId,identity,admit:async(request,signal)=>{
   if(assistantId()!==sessionId||sessions.binding(sessionId)!==binding||options.store.snapshot().data?.recovery.quarantined)throw Error('当前助手暂不能接收新输入，内容和附件已保留。')
   return options.call<NativeAdmissionReceipt>('admitAssistant',request,signal)
  },...(options.resolveMaterials===undefined?{}:{resolveMaterials:async(ids:readonly string[],signal:AbortSignal,clientMessageId:string)=>{
   const attachmentIds=ids as Parameters<ConversationController['resolveDraftAttachments']>[0]
   const attachments=conversation.resolveDraftAttachments(attachmentIds)
   if(attachments.length!==attachmentIds.length)throw Error('附件已不可用，内容已保留；请重新选择附件。')
   const {attachments:serialized}=await conversation.serializeDraftAttachments(attachmentIds)
   signal.throwIfAborted()
   return options.resolveMaterials!({sessionId,clientMessageId,attachmentIds,attachments,serialized,signal})
  }}),releaseAttachments:release,accepted:options.store.refresh,persistIdentity:()=>{
   try{const saved=identity.snapshot();if(saved)localStorage.setItem(IDENTITY+sessionId,JSON.stringify(saved));else localStorage.removeItem(IDENTITY+sessionId)}catch{/* The native Session retains the in-memory key. */}
  }})
  const adapter:NativeSubmissionAdapter={submit:(text,ids,_mode,signal,accept)=>sink(text,ids,signal,accept)}
  const unregister=input.registerSubmissionAdapter(binding,adapter)
  installed.set(binding,unregister)
 }
 const sync=()=>{
  const id=assistantId()
  for(const [binding,off]of installed)if(binding.sessionId!==id||sessions.binding(binding.sessionId)!==binding){off();installed.delete(binding)}
  const binding=id===undefined?undefined:sessions.binding(id as SessionId)
  if(binding&&!installed.has(binding))install(binding)
 }
 const offs=[options.store.subscribe(sync),sessions.list.subscribe(sync)]
 sync()
 return ()=>{for(const off of offs)off();for(const off of installed.values())off();installed.clear()}
}

export type {NativeAdmissionRequest,NativeAdmissionReceipt}
