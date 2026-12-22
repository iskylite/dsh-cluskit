export type AdmissionTarget=
 | {replyTo:import('../src/cluster-scope.ts').ReplyToTarget;referenceTaskId?:never;taskId?:never;threadKey?:never}
 | {referenceTaskId:string;taskId?:never;threadKey?:never}
 | {taskId:string;expectedRevision:number;expectedControlRevision:number;referenceTaskId?:never;threadKey?:never}
 | {threadKey:string;taskId?:never;referenceTaskId?:never}

/** Admission identity includes ordered attachments, the selected action and its frozen versions. */
export class NativeAdmissionIdentity {
 private saved:{fingerprint:string;clientMessageId:string}|undefined
 constructor(private readonly key:()=>string=()=>crypto.randomUUID()){}
 request(content:string,attachmentIds:readonly string[],target?:AdmissionTarget){
  const fingerprint=JSON.stringify(target?[content,attachmentIds,target]:[content,attachmentIds])
  if(this.saved?.fingerprint!==fingerprint)this.saved={fingerprint,clientMessageId:this.key()}
  return {content,clientMessageId:this.saved.clientMessageId}
 }
 accepted(){this.saved=undefined}
 snapshot(){return this.saved?{...this.saved}:null}
 restore(value:unknown){
  if(typeof value!=='object'||value===null||!('fingerprint'in value)||!('clientMessageId'in value))return
  if(typeof value.fingerprint==='string'&&typeof value.clientMessageId==='string'&&value.clientMessageId.length>0)this.saved={fingerprint:value.fingerprint,clientMessageId:value.clientMessageId}
 }
}

export type NativeAdmissionRequest={sessionId:string;clientMessageId:string;content:string;materialIds:string[];artifactIds?:string[]} &
 (AdmissionTarget|{taskId?:never;referenceTaskId?:never;threadKey?:never})
export interface NativeAdmissionReceipt {admissionId:string;state:string;duplicate?:boolean}

/** Keep transport retries on the same body/key. Material/artifact imports are cached only after success. */
export function nativeAdmissionSink(input:{
 sessionId:string
 identity:NativeAdmissionIdentity
 admit:(request:NativeAdmissionRequest,signal:AbortSignal)=>Promise<NativeAdmissionReceipt>
 resolveMaterials?:(ids:readonly string[],signal:AbortSignal,clientMessageId:string)=>Promise<string[]|{materialIds:string[];artifactIds?:string[]}>
 releaseAttachments:(ids:readonly string[])=>void
 accepted?:(receipt:NativeAdmissionReceipt)=>void
 persistIdentity?:()=>void
}){
 let imported:{fingerprint:string;materialIds:string[];artifactIds:string[]}|undefined
 return async(content:string,ids:readonly string[],signal:AbortSignal,accept:()=>void,target?:AdmissionTarget)=>{
  signal.throwIfAborted()
  const request=input.identity.request(content,ids,target),fingerprint=JSON.stringify([request.clientMessageId,ids])
  input.persistIdentity?.()
  if(ids.length>0&&input.resolveMaterials===undefined)throw Error('附件尚未导入，内容和附件已保留。')
  let materialIds:string[]=[],artifactIds:string[]=[]
  if(ids.length>0){
   if(imported?.fingerprint===fingerprint){materialIds=imported.materialIds;artifactIds=imported.artifactIds}
   else{
    const resolved=await input.resolveMaterials!(ids,signal,request.clientMessageId)
    if(Array.isArray(resolved)){materialIds=resolved;artifactIds=[]}
    else{materialIds=resolved.materialIds;artifactIds=resolved.artifactIds??[]}
   }
  }
  if(materialIds.length+artifactIds.length!==ids.length||[...materialIds,...artifactIds].some(id=>typeof id!=='string'||id.length===0))throw Error('附件导入未完成，内容和附件已保留。')
  if(ids.length>0)imported={fingerprint,materialIds:[...materialIds],artifactIds:[...artifactIds]}
  signal.throwIfAborted()
  const receipt=await input.admit({sessionId:input.sessionId,...request,materialIds:[...materialIds],...(artifactIds.length?{artifactIds:[...artifactIds]}:{}),...target},signal)
  if(!receipt||typeof receipt.admissionId!=='string'||!receipt.admissionId)throw Error('未收到受理回执，内容和附件已保留；重试会核对同一条消息。')
  // A torn-down native attempt cannot clear its editor. Keep the key for duplicate-safe reconciliation.
  signal.throwIfAborted()
  input.identity.accepted();imported=undefined
  input.persistIdentity?.()
  accept()
  input.releaseAttachments(ids)
  input.accepted?.(receipt)
  return {kind:'success' as const}
 }
}
