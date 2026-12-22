import {createHash,randomUUID} from 'node:crypto'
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
export type AssistantAttachmentsResult={materialIds:string[];artifactIds:string[]}
const inflight=new WeakMap<object,Map<string,{digest:string;promise:Promise<AssistantAttachmentsResult>}>>()

const TEXT_MATERIAL_LIMIT=10*1024*1024 // 10 MiB for legacy UTF-8 materials
const ARTIFACT_MAX_BYTES=10*1024*1024*1024 // 10 GiB for native ctx.attachments metadata refs

const TEXT_EXT_RE=/\.(?:md|txt|log|csv|tsv|json|yaml|yml)$/iu
const TABLE_EXT_RE=/\.(?:xlsx|xls|ods|csv|tsv)$/iu
const DOCUMENT_EXT_RE=/\.(?:docx|doc|pptx|ppt|pdf)$/iu
const BINARY_EXT_RE=/\.(?:bin|img|rom|hpm|ima|tar\.gz|tar|tgz|rpm|deb|run|iso|zip)$/iu

export type ArtifactKind='table'|'document'|'binary'

export function classifyAttachmentExtension(filename:string):{route:'text_material'|'artifact'|'unsupported';kind?:ArtifactKind;extension:string;mimeType:string}{
 const lower=filename.toLowerCase()
 const compound=lower.endsWith('.tar.gz')?'.tar.gz':undefined
 const dot=lower.lastIndexOf('.')
 const ext=compound??(dot>=0?lower.slice(dot):'')
 if(ext==='.xlsx')return {route:'artifact',kind:'table',extension:ext,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}
 if(ext==='.xls')return {route:'artifact',kind:'table',extension:ext,mimeType:'application/vnd.ms-excel'}
 if(ext==='.ods')return {route:'artifact',kind:'table',extension:ext,mimeType:'application/vnd.oasis.opendocument.spreadsheet'}
 if(ext==='.docx')return {route:'artifact',kind:'document',extension:ext,mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}
 if(ext==='.doc')return {route:'artifact',kind:'document',extension:ext,mimeType:'application/msword'}
 if(ext==='.pptx')return {route:'artifact',kind:'document',extension:ext,mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}
 if(ext==='.ppt')return {route:'artifact',kind:'document',extension:ext,mimeType:'application/vnd.ms-powerpoint'}
 if(ext==='.pdf')return {route:'artifact',kind:'document',extension:ext,mimeType:'application/pdf'}
 if(BINARY_EXT_RE.test(lower))return {route:'artifact',kind:'binary',extension:ext,mimeType:'application/octet-stream'}
 if(TEXT_EXT_RE.test(lower))return {route:'text_material',...(TABLE_EXT_RE.test(lower)?{kind:'table' as const}:{}),extension:ext,mimeType:ext==='.csv'?'text/csv':ext==='.tsv'?'text/tab-separated-values':ext==='.json'?'application/json':'text/plain'}
 return {route:'unsupported',extension:ext,mimeType:'application/octet-stream'}
}

type FileAttachmentRef=Extract<NonNullable<ReturnType<Context['fileUploads']['resolve']>>,{type:'file'}>['attachment']
type Tx=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]

/** Owner RPC handler. Receipt ids, never client paths or file refs, cross this seam. */
export function resolveAssistantAttachments(ctx:Context,raw:AssistantAttachmentsRequest):Promise<AssistantAttachmentsResult>{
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

async function resolve(ctx:Context,q:AssistantAttachmentsRequest,receipts:readonly string[],digest:string):Promise<AssistantAttachmentsResult>{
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
  const ids=z.array(identifier).parse(JSON.parse(String(previous.material_ids_json)))
  const existingArtifacts=db.readTx(tx=>tx.prepare('SELECT artifact_id FROM assistant_attachments WHERE session_id=? AND receipt_id IN ('+receipts.map(()=>'?').join(',')+')').all(q.sessionId,...receipts).map(r=>String(r.artifact_id)))
  if(ids.length+existingArtifacts.length===receipts.length){
   for(const materialId of ids){
    const source=db.readTx(tx=>tx.prepare('SELECT s.source_json,s.source_digest,m.sha256,m.mime_type FROM rsi_material_sources s JOIN materials m USING(material_id) WHERE s.material_id=? AND m.session_id=?').get(materialId,q.sessionId))
    if(!source||hash(String(source.source_json))!==source.source_digest)throw Error('workspace_material_source_invalid')
    const value=JSON.parse(String(source.source_json))
    if(value.kind!=='native-file-upload'||!receipts.includes(String(value.receiptId))||value.sha256!==source.sha256||value.attachmentId!=='sha256:'+source.sha256||value.mimeType!==source.mime_type
     ||value.workspaceRelRoot!==workspaceRelRoot)throw Error('workspace_material_source_invalid')
    check();await workspace.readMaterialChunk({sessionId:q.sessionId,materialId,limit:1});check()
   }
   return {materialIds:ids,artifactIds:existingArtifacts}
  }
 }

 // Validate all receipts before storing any material or artifact metadata.
 const files:Array<{file:FileAttachmentRef;receiptId:string;cls:ReturnType<typeof classifyAttachmentExtension>;useArtifact:boolean}>=receipts.map(receipt=>{
  const staged=ctx.fileUploads.resolve(agent,receipt as FileUploadReceiptId)
  if(!staged)throw Error('assistant_attachment_receipt_unavailable')
  if(staged.type!=='file')throw Error('assistant_attachment_unsupported')
  const file=staged.attachment
  if(!Number.isSafeInteger(file.bytes)||file.bytes<1)throw Error('assistant_attachment_size_limit')
  const cls=classifyAttachmentExtension(file.name)
  if(cls.route==='unsupported')throw Error('assistant_attachment_unsupported')
  // Large CSV/TSV (>10 MiB) route to artifact metadata table instead of materials.
  const isLargeTable=cls.route==='text_material'&&cls.kind==='table'&&file.bytes>TEXT_MATERIAL_LIMIT
  if(cls.route==='text_material'&&!isLargeTable&&file.bytes>TEXT_MATERIAL_LIMIT)throw Error('assistant_attachment_size_limit')
  if((cls.route==='artifact'||isLargeTable)&&file.bytes>ARTIFACT_MAX_BYTES)throw Error('assistant_attachment_too_large')
  return {file:{...file},receiptId:receipt,cls,useArtifact:cls.route==='artifact'||isLargeTable}
 })

 const textItems:Array<{index:number;file:FileAttachmentRef;receiptId:string;body:Buffer}>=[]
 const artifactItems:Array<{file:FileAttachmentRef;receiptId:string;cls:ReturnType<typeof classifyAttachmentExtension>;sha256:string}>=[]

 for(const [index,entry] of files.entries()){
  check()
  const {file,receiptId,cls,useArtifact}=entry
  if(!useArtifact){
   const chunks:Buffer[]=[];let length=0
   try{
    for await(const chunk of ctx.attachments.readFileStream(file)){
     check();length+=chunk.byteLength
     if(length>TEXT_MATERIAL_LIMIT||length>file.bytes)throw Error('assistant_attachment_size_limit')
     chunks.push(Buffer.from(chunk))
    }
   }catch(error){
    check()
    if(error instanceof Error&&/^assistant_attachment_/.test(error.message))throw error
    throw Error('assistant_attachment_read_failed')
   }
   check();const body=Buffer.concat(chunks)
   if(length!==file.bytes||file.attachmentId!=='sha256:'+hash(body))throw Error('assistant_attachment_integrity_failed')
   // Reject disguised binaries before creating the batch or importing any item.
   let text:string
   try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body)}catch{throw Error('assistant_attachment_unsupported')}
   if(text.includes('\0')||Buffer.from(text).compare(body)!==0||/<\s*\/?\s*(?:script|iframe|object|embed|svg)\b/iu.test(text))throw Error('assistant_attachment_unsupported')
   textItems.push({index,file,receiptId,body})
  }else{
   // Stream-hash without buffering multi-GB binaries in memory.
   const hasher=createHash('sha256')
   let length=0
   try{
    for await(const chunk of ctx.attachments.readFileStream(file)){
     check();length+=chunk.byteLength
     if(length>ARTIFACT_MAX_BYTES||length>file.bytes)throw Error('assistant_attachment_too_large')
     hasher.update(chunk)
    }
   }catch(error){
    check()
    if(error instanceof Error&&/^assistant_attachment_/.test(error.message))throw error
    throw Error('assistant_attachment_read_failed')
   }
   check()
   const digestHex=hasher.digest('hex')
   if(length!==file.bytes||file.attachmentId!=='sha256:'+digestHex)throw Error('assistant_attachment_integrity_failed')
   artifactItems.push({file,receiptId,cls,sha256:digestHex})
  }
 }

 const materialIds:string[]=[]
 if(textItems.length>0){
  check()
  db.writeTx(tx=>{
   checkIn(tx)
   const prior=tx.prepare('SELECT * FROM rsi_material_batches WHERE request_key=?').get(q.requestKey)
   if(prior){if(prior.session_id!==q.sessionId||prior.generation!==generation||prior.input_digest!==digest)throw Error('workspace_request_key_conflict')}
   else tx.prepare("INSERT INTO rsi_material_batches VALUES(?,?,?,?,?,'prepared',?)").run(q.requestKey,q.sessionId,generation,digest,'[]',Date.now())
  })
  for(const item of textItems){
   check()
   const admitted=await workspace.admitMaterialBytes({sessionId:q.sessionId,requestKey:'native-material:'+hash(q.requestKey)+':'+item.index,
    filename:item.file.name,bytes:item.body,source:{kind:'native-file-upload',receiptId:item.receiptId,attachmentId:item.file.attachmentId,name:item.file.name,sha256:hash(item.body)}})
   check();materialIds.push(admitted.materialId)
  }
  check()
  db.writeTx(tx=>{
   checkIn(tx)
   const row=tx.prepare('SELECT * FROM rsi_material_batches WHERE request_key=?').get(q.requestKey)
   if(!row||row.session_id!==q.sessionId||row.generation!==generation||row.input_digest!==digest||row.state!=='prepared')throw Error('workspace_request_key_conflict')
   tx.prepare("UPDATE rsi_material_batches SET state='applied',material_ids_json=? WHERE request_key=? AND state='prepared'").run(JSON.stringify(materialIds),q.requestKey)
  })
 }

 const artifactIds:string[]=[]
 if(artifactItems.length>0){
  const now=Date.now()
  db.writeTx(tx=>{
   checkIn(tx)
   const insAtt=tx.prepare(`INSERT INTO assistant_attachments
    (artifact_id,session_id,native_attachment_id,receipt_id,filename,extension,mime_type,kind,size_bytes,sha256,task_id,status,role,summary_json,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,NULL,'registered','input',NULL,?)`)
   const insMile=tx.prepare(`INSERT INTO assistant_file_milestones
    (milestone_id,session_id,task_id,artifact_id,stage_id,module,kind,status,summary,metrics_json,created_at)
    VALUES(?,?,NULL,?,NULL,'file','registered','已登记',?,?,?)`)
   for(const item of artifactItems){
    const artifactId='art_'+randomUUID()
    const kind=item.cls.kind??'binary'
    insAtt.run(artifactId,q.sessionId,item.file.attachmentId,item.receiptId,item.file.name,item.cls.extension,item.cls.mimeType,kind,item.file.bytes,item.sha256,now)
    insMile.run('ms_'+randomUUID(),q.sessionId,artifactId,`附件登记：${item.file.name}（${item.file.bytes} B）`,JSON.stringify({sizeBytes:item.file.bytes,sha256:item.sha256,kind}),now)
    artifactIds.push(artifactId)
   }
  })
 }

 return {materialIds,artifactIds}
}
