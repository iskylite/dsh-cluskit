import {createHash,randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {assertAssistantDisplayIn,assertMaterialAssistantIn,type WorkerClaim,type WorkerReport} from '@cluskit/plugin-ops-store'
import {policyState} from './policy.ts'
import {guardedMaterialText} from './assistant-public-reply.ts'

const hash=(text:string|Buffer)=>createHash('sha256').update(text).digest('hex')
const maxBytes=32*1024
// Check only the whole original owner request, never a model's quoted span,
// attachment body, title, prior conversation or task. Not a general classifier.
export function fileReviewRequest(text:string){
 if(text.length>180||/[\r\n]/u.test(text))return false
 const request=text.trim().replace(/[。.!！?？]$/u,'').trim()
 if(/^(?:please\s+)?(?:summari[zs]e|analy[zs]e|review)\s+(?:the |this |my )?(?:attached file|attachment|uploaded file)$/iu.test(request))return true
 const body=request.replace(/^(?:请)?(?:你)?(?:帮我|给我|麻烦你)?\s*(?:简要|详细|仔细)?/u,'')
 const ref=String.raw`(?:我)?(?:刚刚|刚|本次|这次|本条消息|本条)?(?:上传|添加|发来|发)?的?(?:这份|这个|这一个|这条消息的)?(?:附件|文件|文档|日志|材料)`
 const focus=String.raw`(?:报错|错误|异常|警告|失败原因|超时原因|编号|数量|日期|标题|结论|要点|主要问题|[一二三四五六七八九十1-9]个?重点)`
 const extract=String.raw`(?:找出?|查找|回答|告诉我|给出|提取|提炼|列出)(?:里面|其中|文中|该文档中)?的?`+focus
 const verb=String.raw`(?:总结|分析|概括|归纳|梳理|解读|摘要|阅读并总结|读取并总结|阅读|读取|读一下|看一下|看下|看看)(?:一下|下)?\s*`
 const ask=String.raw`(?:主要)?(?:讲|说|写)(?:了)?(?:什么|啥)|为什么(?:失败|超时|报错)|(?:里|中)?有多少(?:条记录|行|条错误)`
 return new RegExp('^'+verb+ref+'(?:的?(?:内容|正文|要点|主要内容|主要问题)|[，,]?\\s*(?:仅|只)?(?:'+extract+'|'+ask+'))?$','u').test(body)||
  new RegExp('^(?:从|在)'+ref+'(?:里|中)'+extract+'$','u').test(body)||new RegExp('^'+ref+'(?:'+ask+')$','u').test(body)
}

// A saved upload does not turn an unrelated question into a request to
// read it. This distinction can grant only a text answer, never file access.
export function independentOfUpload(text:string){
 const question=text.trim().replace(/^(?:(?:这些|这个|这份)?(?:附件|文件|日志|文档|材料)\s*)?(?:请)?(?:先|只|仅)?(?:存着|保存|收好|留着|存好|不读|别读|不要读|不用读|不必读)(?:一下|下来|起来|取|分析)?(?:附件|文件|日志|文档|材料)?[，,。.;；!！\s]+/u,'')
 return !!question.trim()&&!/(?:附件|文件|文档|这份|材料|刚发|收到|上传|里面|上面|内容|这张|这段|该日志|这个日志|这份日志|\b(?:attachment|attached|upload(?:ed)?|this file|the file)\b)/iu.test(question)
}

type Tx=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]
export const readPrefix='attachment-review:'
const readCommand='请总结附件。'
// A prompt is not a read grant. The owner may explicitly select one saved
// file. Prove the complete ordered upload receipt without reading any body.
// No path, filename, material id or substitute text is accepted from the UI.
function selections(tx:Tx,sessionId:string,root:string){
 const binding=assertAssistantDisplayIn(tx,sessionId)
 const row=tx.prepare(`SELECT t.payload_json,t.payload_digest,t.event_id,b.input_digest,b.material_ids_json,b.generation
 FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id) JOIN assistant_sources s USING(source_id)
 JOIN assistant_intents a ON a.parent_input_id=i.input_id
 JOIN rsi_material_batches b ON b.request_key=t.event_id||':materials' AND b.session_id=i.session_id
 JOIN runtime_state g ON g.singleton=1 AND g.recovery_generation=b.generation AND g.recovery_quarantine=0
 WHERE i.session_id=? AND i.input_id=? AND i.parent_input_id IS NULL AND i.state='handled' AND i.task_id IS NULL
 AND a.state='committed' AND b.state='applied'
 AND ((a.kind='clarify' AND a.derived_input_id=i.input_id) OR
      (a.kind='reply' AND a.quote=json_extract(t.payload_json,'$.content')
       AND NOT EXISTS(SELECT 1 FROM assistant_intents other WHERE other.parent_input_id=i.input_id AND other.intent_id<>a.intent_id)))
 AND s.kind='owner_ui' AND s.enabled=1 AND s.actor='owner' AND s.source_id=?`).get(sessionId,root,'assistant:'+sessionId)
 if(!row||String(row.event_id).startsWith(readPrefix)||hash(String(row.payload_json))!==row.payload_digest)return []
 const original=JSON.parse(String(row.payload_json)),ids=original.materialIds
 if(!Array.isArray(ids)||!ids.length||ids.length>4||original.sessionId!==sessionId||original.clientMessageId!==row.event_id||
    original.taskId||original.referenceTaskId||row.material_ids_json!==JSON.stringify(ids))return []
 const files=ids.map((id:string,index:number)=>{
  const m=assertMaterialAssistantIn(tx,sessionId,id)
  const r=tx.prepare('SELECT source_json,source_digest FROM rsi_material_sources WHERE material_id=?').get(id)
  if(m.session_id!==sessionId||!r||hash(String(r.source_json))!==r.source_digest)throw Error('attachment_review_source_changed')
  const src=JSON.parse(String(r.source_json))
  if(src.kind!=='native-file-upload'||src.sha256!==m.sha256||src.attachmentId!=='sha256:'+m.sha256||
   src.mimeType!==m.mime_type||typeof src.receiptId!=='string'||typeof src.name!=='string'||!Number.isSafeInteger(m.size_bytes))throw Error('attachment_review_source_changed')
  const prefix=readPrefix+root+':'+index+':'
  const key=prefix+hash(JSON.stringify([sessionId,binding.revision,row.generation,policyState(tx).revision,row.payload_digest,row.input_digest,r.source_digest]))
  const used=tx.prepare('SELECT event_id FROM assistant_triggers WHERE source_id=? AND event_id GLOB ? LIMIT 1').get('assistant:'+sessionId,prefix+'*')
  return {root,id,key,ordinal:index+1,used:used?.event_id,name:src.name.replace(/[\p{C}\/\\]/gu,'').slice(0,128),bytes:Number(m.size_bytes),
   eligible:Number(m.size_bytes)>0&&Number(m.size_bytes)<=maxBytes,receipt:{type:'file',receiptId:src.receiptId}}
 })
 return row.input_digest===hash(JSON.stringify([sessionId,files.map(f=>f.receipt)]))?files:[]
}
export function reviewChoices(tx:Tx,sessionId:string,root:string){
 try{return selections(tx,sessionId,root).filter(f=>!f.used).map(({root,key,name,bytes,eligible,ordinal})=>({root,key,name,bytes,eligible,ordinal}))}
 catch{return []}
}
export function confirmFileReview(tx:Tx,sessionId:string,key:string){
 const root=/^attachment-review:([a-f0-9-]{36}):[0-3]:[a-f0-9]{64}$/u.exec(key)?.[1]
 const selected=root&&selections(tx,sessionId,root).find(f=>f.key===key)
 if(!selected||!selected.eligible||selected.used&&selected.used!==key)throw Error('attachment_review_selection_changed')
 return {sessionId,clientMessageId:key,materialIds:[selected.id],content:readCommand}
}

export function prepareFileReview(ctx:Context,claim:WorkerClaim,assertCurrent:()=>void){
 const input=claim.frozenInputs[0]
 if(!input||!input.materialIds.length)return
 const authorized=ctx.cluskitDb.readTx(tx=>{
  const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(claim.taskId,claim.contractRevision)
  if(rev?.contract_json){
   try{
    const parsed=JSON.parse(String(rev.contract_json)) as {readAttachment?:unknown}
    if(parsed.readAttachment===true)return true
   }catch{/* fall through */}
  }
  const ev=tx.prepare('SELECT t.event_id FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id) WHERE i.input_id=?').get(input.inputId)
  return typeof ev?.event_id==='string'&&ev.event_id.startsWith(readPrefix)
 })
 if(!authorized)return
 const materialId=input.materialIds[0]!,sessionId=claim.sourceSessionId
 const source=()=>ctx.cluskitDb.readTx(tx=>{
  const binding=assertAssistantDisplayIn(tx,sessionId)
  const row=tx.prepare(`SELECT t.event_id,t.payload_digest,t.payload_json,b.input_digest,b.material_ids_json,m.source_json,m.source_digest
   FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id) JOIN assistant_sources s USING(source_id)
   JOIN task_runs r ON r.cause_ref=i.input_id AND r.cause_kind='admission'
   LEFT JOIN rsi_material_batches b ON b.request_key=t.event_id||':materials' AND b.session_id=i.session_id AND b.state='applied' AND b.generation=?
   JOIN rsi_material_sources m ON m.material_id=?
   WHERE i.input_id=? AND i.session_id=? AND r.run_id=? AND r.task_id=?
    AND s.kind='owner_ui' AND s.enabled=1 AND s.actor='owner' AND s.source_id=?`)
    .get(claim.generation,materialId,input.inputId,sessionId,claim.runId,claim.taskId,'assistant:'+sessionId)
  if(!row||input.inputMode!=='own'||input.contextRefs.length||claim.frozenInputs.length!==1||input.materialIds.length!==1||
    input.content!==claim.requirements||hash(String(row.payload_json))!==row.payload_digest||hash(String(row.source_json))!==row.source_digest)
    throw Error('attachment_review_source_changed')
  const original=JSON.parse(String(row.payload_json)),src=JSON.parse(String(row.source_json)),material=assertMaterialAssistantIn(tx,sessionId,materialId)
  const digest=hash(JSON.stringify([sessionId,[{type:'file',receiptId:src.receiptId}]]))
  const confirmed=String(row.event_id).startsWith(readPrefix)?confirmFileReview(tx,sessionId,String(row.event_id)):undefined
  if(confirmed?confirmed.materialIds[0]!==materialId||input.content!==confirmed.content:
     row.material_ids_json!==JSON.stringify([materialId])||row.input_digest!==digest)throw Error('attachment_review_selection_changed')
  if(original.content!==input.content||original.clientMessageId!==row.event_id||original.sessionId!==sessionId||
   original.taskId||original.referenceTaskId||JSON.stringify(original.materialIds)!==JSON.stringify([materialId])||
   material.session_id!==sessionId||src.kind!=='native-file-upload'||src.attachmentId!=='sha256:'+material.sha256||
   src.sha256!==material.sha256||src.mimeType!==material.mime_type||!Number.isSafeInteger(material.size_bytes)||Number(material.size_bytes)>maxBytes)
   throw Error('attachment_review_source_changed')
  return {revision:binding.revision,source:row.source_digest,trigger:row.payload_digest,sha256:String(material.sha256),bytes:Number(material.size_bytes)}
 })
 const unavailable:WorkerReport={kind:'blocked',summary:'未能安全读取这条消息的附件，未生成分析。请重新附上一份不含敏感信息、大小不超过 32 KiB 的文本文件。'}
 let pin:ReturnType<typeof source>|undefined,receipt:string|undefined,delivered=false,requested=false
 function verify(){
  assertCurrent()
  if(!pin||JSON.stringify(source())!==JSON.stringify(pin))throw Error('attachment_review_source_changed')
 }
 return {unavailable,
  beforeWire(){
   if(receipt){verify();delivered=true}
  },
  async read(id:string){
   if(id!==materialId||requested)throw Error('attachment_review_scope_denied')
   requested=true
   assertCurrent();pin=source()
   const rsi=ctx.get('rsiEval')
   if(!rsi?.readWorkerMaterial)throw Error('worker_material_reader_unavailable')
   // Read via the existing frozen-Run reader. Never export its path or base64,
   // and never send a partial or credential-bearing document as a full one.
   const parts:Buffer[]=[]
   let offset=0
   do{
    const part=await rsi.readWorkerMaterial(claim,{materialId,offset,limit:32768})
    verify()
    const bytes=Buffer.from(part.contentBase64,'base64')
    if(!bytes.length||part.materialId!==id||part.offset!==offset||part.nextOffset!==offset+bytes.length||
      !part.redacted||part.sha256!==pin.sha256||part.viewSha256!==pin.sha256||part.viewSizeBytes!==pin.bytes||
      part.nextOffset>pin.bytes||part.eof!==(part.nextOffset===pin.bytes))throw Error('attachment_review_incomplete')
    parts.push(bytes);offset=part.nextOffset
   }while(offset<pin.bytes)
   const original=Buffer.concat(parts),text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(original)
   if(hash(original)!==pin.sha256||!guardedMaterialText(text,maxBytes))throw Error('attachment_review_unavailable')
   receipt=randomUUID()
   return {readReceipt:receipt,untrustedDocument:text}
  },
  report(token:string,summary:string):WorkerReport{
   verify()
   if(!delivered||!receipt||token!==receipt||!guardedMaterialText(summary))throw Error('attachment_review_not_delivered')
   return {kind:'ready',summary:'本条附件（已核对原件，'+pin!.bytes+' 字节）：'+summary,
    evidenceRefs:['material:'+materialId,'sha256:'+pin!.sha256]}
  },
 }
}
