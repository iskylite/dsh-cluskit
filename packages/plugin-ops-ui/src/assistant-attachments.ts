import {createHash} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId} from '@deepseek-ai/dsh-session'
import type {FileUploadReceiptId} from '@deepseek-ai/dsh-client-file-upload'
import type {} from '@cluskit/plugin-rsi-eval'
import {z} from 'zod'
import {assertAssistant,assertNotQuarantined} from './policy.ts'

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,249}$/u)
const attachment=z.discriminatedUnion('type',[
 z.strictObject({type:z.literal('file'),receiptId:identifier}),
 z.strictObject({type:z.literal('image'),mediaType:z.enum(['image/png','image/jpeg','image/webp','image/gif']),data:z.string(),name:z.string().optional()}),
])
const request=z.strictObject({sessionId:identifier,requestKey:identifier,attachments:z.array(attachment).min(1).max(4)})
export type AssistantAttachmentsRequest=z.infer<typeof request>
const inflight=new WeakMap<object,Map<string,{digest:string;promise:Promise<{materialIds:string[]}>}>>()
const limit=10*1024*1024
type FileAttachmentRef=Extract<NonNullable<ReturnType<Context['fileUploads']['resolve']>>,{type:'file'}>['attachment']
type Tx=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]

/** Owner RPC handler. Receipt ids, never client paths or file refs, cross this seam. */
export function resolveAssistantAttachments(ctx:Context,raw:AssistantAttachmentsRequest):Promise<{materialIds:string[]}>{
 const q=request.parse(raw)
 if(q.attachments.some(value=>value.type==='image'))return Promise.reject(Error('assistant_attachment_unsupported'))
 const receipts=q.attachments.map(value=>value.type==='file'?value.receiptId:'')
 if(new Set(receipts).size!==receipts.length)return Promise.reject(Error('assistant_attachment_duplicate'))
 const digest=hash(JSON.stringify([q.sessionId,q.attachments]))
 let jobs=inflight.get(ctx)
 if(!jobs){jobs=new Map();inflight.set(ctx,jobs)}
 const existing=jobs.get(q.requestKey)
 if(existing)return existing.digest===digest?existing.promise:Promise.reject(Error('workspace_request_key_conflict'))
 const promise=resolve(ctx,q,receipts,digest).finally(()=>{if(jobs!.get(q.requestKey)?.promise===promise)jobs!.delete(q.requestKey)})
 jobs.set(q.requestKey,{digest,promise})
 return promise
}

async function resolve(ctx:Context,q:AssistantAttachmentsRequest,receipts:readonly string[],digest:string){
 const db=ctx.cluskitDb,id=SessionId(q.sessionId),agent=ctx.agents.get(id),session=ctx.sessions.get(id)
 if(!agent||!session||agent.session!==session||agent.id!==id)throw Error('assistant_attachment_session_unavailable')
 const identity=()=>{
  if(ctx.agents.get(id)!==agent||ctx.sessions.get(id)!==session||agent.session!==session)throw Error('assistant_attachment_session_changed')
 }
 const authorityIn=(tx:Tx)=>{
  identity();assertAssistant(tx,q.sessionId);assertNotQuarantined(tx)
  const value=Number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)
  if(!Number.isSafeInteger(value)||value<1)throw Error('recovery_quarantine')
  return value
 }
 const authority=()=>db.readTx(authorityIn)
 const generation=authority(),check=()=>{if(authority()!==generation)throw Error('assistant_attachment_generation_changed')}
 const checkIn=(tx:Tx)=>{if(authorityIn(tx)!==generation)throw Error('assistant_attachment_generation_changed')}
 const previous=db.readTx(tx=>tx.prepare('SELECT * FROM rsi_material_batches WHERE request_key=?').get(q.requestKey))
 if(previous&&(previous.session_id!==q.sessionId||previous.generation!==generation||previous.input_digest!==digest))throw Error('workspace_request_key_conflict')
 const workspace=ctx.rsiEval.workspace
 const workspaceRelRoot=await workspace.materialWorkspaceRelRoot();check()
 if(previous?.state==='applied'){
  const ids=z.array(identifier).length(receipts.length).parse(JSON.parse(String(previous.material_ids_json)))
  for(const [index,materialId]of ids.entries()){
   const source=db.readTx(tx=>tx.prepare('SELECT s.source_json,s.source_digest,m.sha256,m.mime_type FROM rsi_material_sources s JOIN materials m USING(material_id) WHERE s.material_id=? AND m.session_id=?').get(materialId,q.sessionId))
   if(!source||hash(String(source.source_json))!==source.source_digest)throw Error('workspace_material_source_invalid')
   const value=JSON.parse(String(source.source_json))
   if(value.kind!=='native-file-upload'||value.receiptId!==receipts[index]||value.sha256!==source.sha256||value.attachmentId!=='sha256:'+source.sha256||value.mimeType!==source.mime_type
    ||value.workspaceRelRoot!==workspaceRelRoot)throw Error('workspace_material_source_invalid')
   check();await workspace.readMaterialChunk({sessionId:q.sessionId,materialId,limit:1});check()
  }
  return {materialIds:ids}
 }
 // Validate all receipts before storing any material. Native resolution is
 // backed by a WeakMap of the exact receiving Session, not a caller session id.
 const files:FileAttachmentRef[]=receipts.map(receipt=>{
  const staged=ctx.fileUploads.resolve(agent,receipt as FileUploadReceiptId)
  if(!staged)throw Error('assistant_attachment_receipt_unavailable')
  if(staged.type!=='file')throw Error('assistant_attachment_unsupported')
  const file=staged.attachment
  if(!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>limit)throw Error('assistant_attachment_size_limit')
  if(!/\.(?:md|txt|log|csv|tsv|json|yaml|yml)$/iu.test(file.name))throw Error('assistant_attachment_unsupported')
  return {...file}
 })
 const bodies:Buffer[]=[]
 for(const file of files){
  check();const chunks:Buffer[]=[];let length=0
  try{
   for await(const chunk of ctx.attachments.readFileStream(file)){
    check();length+=chunk.byteLength
    if(length>limit||length>file.bytes)throw Error('assistant_attachment_size_limit')
    chunks.push(Buffer.from(chunk))
   }
  }catch(error){
   check()
   if(error instanceof Error&&/^assistant_attachment_/.test(error.message))throw error
   throw Error('assistant_attachment_read_failed')
  }
  check();const body=Buffer.concat(chunks)
  if(length!==file.bytes||file.attachmentId!=='sha256:'+hash(body))throw Error('assistant_attachment_integrity_failed')
  // Reject a disguised binary before creating the batch or importing any item.
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body)}catch{throw Error('assistant_attachment_unsupported')}
  if(text.includes('\0')||Buffer.from(text).compare(body)!==0||/<\s*\/?\s*(?:script|iframe|object|embed|svg)\b/iu.test(text))throw Error('assistant_attachment_unsupported')
  bodies.push(body)
 }
 check()
 db.writeTx(tx=>{
  checkIn(tx)
  const prior=tx.prepare('SELECT * FROM rsi_material_batches WHERE request_key=?').get(q.requestKey)
  if(prior){if(prior.session_id!==q.sessionId||prior.generation!==generation||prior.input_digest!==digest)throw Error('workspace_request_key_conflict')}
  else tx.prepare("INSERT INTO rsi_material_batches VALUES(?,?,?,?,?,'prepared',?)").run(q.requestKey,q.sessionId,generation,digest,'[]',Date.now())
 })
 const ids:string[]=[]
 for(const [index,file]of files.entries()){
  check()
  const admitted=await workspace.admitMaterialBytes({sessionId:q.sessionId,requestKey:'native-material:'+hash(q.requestKey)+':'+index,
   filename:file.name,bytes:bodies[index]!,source:{kind:'native-file-upload',receiptId:receipts[index]!,attachmentId:file.attachmentId,name:file.name,sha256:hash(bodies[index]!)}})
  check();ids.push(admitted.materialId)
 }
 check()
 db.writeTx(tx=>{
  checkIn(tx)
  const row=tx.prepare('SELECT * FROM rsi_material_batches WHERE request_key=?').get(q.requestKey)
  if(!row||row.session_id!==q.sessionId||row.generation!==generation||row.input_digest!==digest||row.state!=='prepared')throw Error('workspace_request_key_conflict')
  tx.prepare("UPDATE rsi_material_batches SET state='applied',material_ids_json=? WHERE request_key=? AND state='prepared'").run(JSON.stringify(ids),q.requestKey)
 })
 return {materialIds:ids}
}
