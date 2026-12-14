import {createHash,randomUUID} from 'node:crypto'
import {assertPortableExperience,currentAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'

export type FeedbackRating='up'|'down'|'correction'
export interface RsiMessageFeedback {
 feedbackId:string
 messageId:string
 projectionId:string|null
 taskId:string|null
 rating:FeedbackRating
 note:string
 excerpt:string
 candidateId:string|null
 createdAt:number
 updatedAt:number
}
export interface RecordFeedbackRequest {
 messageId:string
 rating:FeedbackRating|'clear'
 note?:string
 taskId?:string
 projectionId?:string
 excerpt?:string
}

const sha=(text:string)=>createHash('sha256').update(text).digest('hex')
const validId=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=250&&!/[\x00-\x20\x7f]/u.test(value)

export function recordMessageFeedback(
 store:Pick<OpsStore,'readTx'|'writeTx'>,
 req:RecordFeedbackRequest,
 candidateId:string|null=null,
 now=Date.now,
):{cleared:true;messageId:string}|RsiMessageFeedback{
 if(!validId(req.messageId))throw Error('invalid_rsi_feedback_request')
 if(!['up','down','correction','clear'].includes(req.rating))throw Error('invalid_rsi_feedback_request')
 const note=typeof req.note==='string'?req.note.trim():''
 if(note.length>4000)throw Error('invalid_rsi_feedback_request')
 if(req.rating==='correction'&&!note)throw Error('rsi_correction_note_required')
 if(note)assertPortableExperience(note)
 const excerpt=typeof req.excerpt==='string'?req.excerpt.trim().slice(0,240):''
 const taskId=req.taskId===undefined||req.taskId===''?null:validId(req.taskId)?req.taskId:(()=>{throw Error('invalid_rsi_feedback_request')})()
 const projectionId=req.projectionId===undefined||req.projectionId===''?null:validId(req.projectionId)?req.projectionId:(()=>{throw Error('invalid_rsi_feedback_request')})()
 return store.writeTx(db=>{
  const state=db.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()
  if(!state||state.recovery_quarantine!==0)throw Error('quarantine_active')
  const binding=currentAssistantIn(db)
  if(!binding)throw Error('assistant_not_bound')
  if(req.rating==='clear'){
   db.prepare('DELETE FROM rsi_message_feedback WHERE assistant_id=? AND message_id=?').run(binding.assistantId,req.messageId)
   return {cleared:true as const,messageId:req.messageId}
  }
  const ts=now()
  const existing=db.prepare('SELECT feedback_id,created_at,candidate_id FROM rsi_message_feedback WHERE assistant_id=? AND message_id=?').get(binding.assistantId,req.messageId)
  const feedbackId=existing?String(existing.feedback_id):randomUUID()
  const createdAt=existing?Number(existing.created_at):ts
  const nextCandidate=candidateId??(existing?.candidate_id?String(existing.candidate_id):null)
  const contentHash=excerpt?sha(excerpt):''
  db.prepare(`INSERT INTO rsi_message_feedback(feedback_id,assistant_id,session_id,message_id,projection_id,task_id,rating,note,excerpt,content_sha256,candidate_id,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(assistant_id,message_id) DO UPDATE SET
    session_id=excluded.session_id,projection_id=coalesce(excluded.projection_id,rsi_message_feedback.projection_id),
    task_id=coalesce(excluded.task_id,rsi_message_feedback.task_id),rating=excluded.rating,note=excluded.note,
    excerpt=CASE WHEN excluded.excerpt<>'' THEN excluded.excerpt ELSE rsi_message_feedback.excerpt END,
    content_sha256=CASE WHEN excluded.content_sha256<>'' THEN excluded.content_sha256 ELSE rsi_message_feedback.content_sha256 END,
    candidate_id=coalesce(excluded.candidate_id,rsi_message_feedback.candidate_id),updated_at=excluded.updated_at`)
   .run(feedbackId,binding.assistantId,binding.displaySessionId,req.messageId,projectionId,taskId,req.rating,note,excerpt,contentHash,nextCandidate,createdAt,ts)
  return {feedbackId,messageId:req.messageId,projectionId,taskId,rating:req.rating,note,excerpt,candidateId:nextCandidate,createdAt,updatedAt:ts}
 })
}

export function listMessageFeedback(store:Pick<OpsStore,'readTx'>,limit=100):{items:RsiMessageFeedback[]}{
 const bounded=Number.isSafeInteger(limit)&&limit>0&&limit<=200?limit:100
 return store.readTx(db=>{
  const binding=currentAssistantIn(db)
  if(!binding)return {items:[]}
  const rows=db.prepare(`SELECT feedback_id,message_id,projection_id,task_id,rating,note,excerpt,candidate_id,created_at,updated_at
   FROM rsi_message_feedback WHERE assistant_id=? ORDER BY updated_at DESC,rowid DESC LIMIT ?`).all(binding.assistantId,bounded)
  return {items:rows.map(r=>({
   feedbackId:String(r.feedback_id),messageId:String(r.message_id),
   projectionId:r.projection_id===null?null:String(r.projection_id),
   taskId:r.task_id===null?null:String(r.task_id),
   rating:String(r.rating) as FeedbackRating,note:String(r.note),excerpt:String(r.excerpt),
   candidateId:r.candidate_id===null?null:String(r.candidate_id),
   createdAt:Number(r.created_at),updatedAt:Number(r.updated_at),
  }))}
 })
}
