import {createHash} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {assertPortableExperience,assertTaskAssistantIn,currentAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {verifiedReceipt} from './accepted-receipt.ts'
import {receiptText} from './receipt-preview.ts'

// These are records of the owner's LOCAL review only. A destination is an
// opaque pair, not a URL, path, resolved recipient or connector credential.
// Nothing in this module creates a mandate, enqueues a send or returns bytes.
type Step='preview'|'confirm'|'decide'
type Source=Parameters<typeof verifiedReceipt>[2]
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const windowMs=10*60*1000
function deny():never{throw Error('external_review_unavailable')}
function fields(value:unknown,keys:string[]){
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value))||
    Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)))return deny()
 return value as Record<string,unknown>
}
function identifier(value:unknown){
 if(typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(value))return deny()
 assertPortableExperience(value)
 return value
}
function requestOf(step:Step,input:unknown){
 const q=fields(input,['requestKey','taskId','selection','purpose','destination',
  ...step==='preview'?[]:['previewDigest'],...step==='decide'?['confirmationDigest','decision']:[]])
 const target=fields(q.destination,['channelId','recipientId'])
 const destination={channelId:identifier(target.channelId),recipientId:identifier(target.recipientId)}
 if(q.purpose!=='review'&&q.purpose!=='handoff'||step==='decide'&&q.decision!=='approve'&&q.decision!=='reject')return deny()
 const kind=(q.selection as {kind?:unknown}|null)?.kind
 const order=['kind','bindingRevision','generation','acceptanceId','sha256',
  ...kind==='report'?['reportId','runId']:['artifactId','publicationId']]
 const selection=fields(q.selection,order)
 return {previewDigest:q.previewDigest,confirmationDigest:q.confirmationDigest,decision:q.decision,requestKey:identifier(q.requestKey),taskId:identifier(q.taskId),purpose:q.purpose,destination,
  selection:Object.fromEntries(order.map(k=>[k,selection[k]]))}
}
export function externalReview(ctx:Pick<Context,'invocation'>,store:Pick<OpsStore,'writeTx'>,step:Step,input:unknown){
 if(ctx.invocation?.peer.principal.kind!=='owner')return deny()
 const q=requestOf(step,input)
 return store.writeTx(d=>{
  const owner=currentAssistantIn(d)
  if(!owner)return deny()
  const sessionId=owner.displaySessionId,task=assertTaskAssistantIn(d,sessionId,q.taskId)
  const source={...q.selection,sessionId,taskId:q.taskId} as Source
  const {bytes,contractSha256,acceptKey}=verifiedReceipt(ctx,{readTx:fn=>fn(d)},source)
  // Validate the whole original, never just the first preview page. No
  // automatic redaction: changing the bytes would require a new acceptance.
  receiptText(bytes,source.sha256,source.kind)
  assertPortableExperience(bytes.toString('utf8'))
  const now=Date.now(),key='external-review-v1:'+q.requestKey
  const get=(s:Step)=>d.prepare('SELECT * FROM action_owner_receipts WHERE request_key=?').get(key+':'+s)
  const prior=get('preview'),createdAt=Number(prior?.created_at??now),expiresAt=createdAt+windowMs
  if(!Number.isSafeInteger(createdAt)||now<createdAt||now>=expiresAt)return deny()
  const summary={taskId:q.taskId,selection:q.selection,destination:q.destination,purpose:q.purpose,
   sizeBytes:bytes.length,createdAt,expiresAt,localOnly:true,destinationVerified:false,dispatchable:false}
  const previewDigest=digest([key,owner.assistantId,sessionId,task.revision,task.control_revision,
   task.current_contract_revision,contractSha256,digest(acceptKey),summary])
  const preview={...summary,previewDigest}
  const record=(s:Step,result:object)=>{
   const kind='external_review_'+s+'_v1',json=JSON.stringify(result),hash=digest([key,kind,result]),existing=get(s)
   if(existing){
    if(existing.kind!==kind||existing.params_digest!==hash||existing.result_json!==json||
       Number(existing.created_at)<createdAt||Number(existing.created_at)>now)return deny()
   }else{
    if(s!==step)return deny()
    d.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run(key+':'+s,kind,hash,json,now)
   }
  }
  // No shortcut from a download, acceptance, workspace confirmation, or
  // another review. A decision seals its key against a second decision.
  if(step!=='preview'&&q.previewDigest!==previewDigest)return deny()
  record('preview',preview)
  const decision=get('decide')
  if(step!=='decide'&&decision)return deny()
  if(step==='preview')return preview
  const confirmationDigest=digest(['external-review-confirm-v1',previewDigest])
  const confirmed={...preview,confirmationDigest}
  record('confirm',confirmed)
  if(step==='confirm')return confirmed
  if(q.confirmationDigest!==confirmationDigest)return deny()
  const result={...confirmed,decision:q.decision}
  record('decide',result)
  return result
 })
}
