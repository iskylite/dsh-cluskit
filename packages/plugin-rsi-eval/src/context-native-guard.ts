import {createHash} from 'node:crypto'
import type {Session,SessionEvent,SessionEventInput,SessionSeq} from '@deepseek-ai/dsh-session'
import type {ToolResultMessage} from '@deepseek-ai/dsh-llm'
import {publicToolName,type OpsStore} from '@cluskit/plugin-ops-store'
import type {ContextReadTx} from './context-selection.ts'

import {omittedToolMessage} from './context-history.ts'

type Subject=Pick<Session,'id'|'seq'|'inheritedEventCount'|'surface'|'deriveMessages'|'deriveEventMessage'|'readEvents'|'append'>
type Result=SessionEvent<'tool/result'>
type Call=SessionEvent<'tool/call'>
type Notice={seq:SessionSeq;reason:'quarantined_result'|'managed_checkpoint'}
export interface NativeGuardProof {
 readonly sessionId:string
 readonly tools:ReadonlyMap<string,string>
 readonly verifiedSuccessIds:ReadonlySet<string>
}
export const quarantineText='[已隔离：该工具结果无法在审计账本中验证]'
const managedName=(s:string)=>s.startsWith('mcp__')
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu
const hex=/^[a-f0-9]{64}$/u
const positive=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const fail=():never=>{throw Error('native_managed_tool_history_unverifiable')}
function receiptMeta(r:Result){
 const m=r.data.meta
 return m&&typeof m==='object'&&!Array.isArray(m)&&m.kind==='cluskit-mcp-receipt'?m:null
}
function onlyText(m:ToolResultMessage){
 const b=m.content[0];return m.content.length===1&&b?.type==='text'?b.text:null
}
// The public Session surface permits a tool/result rewrite to change ONLY content.
// Keep the role/pair/outcome; discard ALL remote blocks and their metadata.
function safeResult(m:ToolResultMessage,text:string):ToolResultMessage{
 return {...m,content:[{type:'text',text}]}
}
function terminalId(s:string|null){
 const match=s!==null&&s.length<32768?/\(call ([0-9a-f-]{36})\)\s*$/iu.exec(s):null
 return match&&uuid.test(match[1]!)?match[1]!:null
}
interface Evidence {receipt:string;wire:string;nativeCall:string;success:boolean;revision?:number;epoch?:number;definition?:string}
function evidence(original:Result,c:Call|undefined,cut:number):Evidence|undefined{
 const msg=original.data.message,meta=receiptMeta(original),text=onlyText(msg)
 if(!c||original.surfaceOp!=='append'||c.seq<cut||c.seq>=original.seq||original.data.turn!==c.data.turn||original.data.step!==c.data.step||
  !managedName(c.data.name)||msg.source.kind!=='tool'||msg.source.callId!==c.data.callId||msg.toolCallId!==c.data.callId)return
 if(!meta||msg.isError===true){
  const fromText=terminalId(text),fromReason=terminalId(original.data.error?.reason??null)
  const metaId=typeof meta?.callId==='string'&&uuid.test(meta.callId)?meta.callId:null
  const ids=new Set([fromText,fromReason,metaId].filter((s):s is string=>s!==null))
  if(ids.size!==1)return
  return {receipt:[...ids][0]!,wire:c.data.name,nativeCall:c.data.callId,success:false}
 }
 if(original.data.error||typeof meta.callId!=='string'||!uuid.test(meta.callId)||!positive(meta.connectionRevision)||
  typeof meta.authorizationEpoch!=='number'||!Number.isSafeInteger(meta.authorizationEpoch)||meta.authorizationEpoch<0||
  typeof meta.definitionDigest!=='string'||!hex.test(meta.definitionDigest)||text===null||Buffer.byteLength(text)>16*1024)return
 return {receipt:meta.callId,wire:c.data.name,nativeCall:c.data.callId,success:true,revision:Number(meta.connectionRevision),epoch:meta.authorizationEpoch,definition:meta.definitionDigest}
}
function verifiedText(tx:ContextReadTx,sid:string,p:Evidence,r:Result):string|null{
 const q=tx.prepare(`SELECT connection_id,tool_name,connection_revision,public_name,native_call_id,authorization_epoch,definition_digest,
  status,preview_text,outcome_unknown,error_code,error_detail FROM mcp_connection_calls WHERE session_id=? AND call_id=?`).get(sid,p.receipt)
 if(!q||q.native_call_id!==null&&q.native_call_id!==p.nativeCall||typeof q.connection_id!=='string'||typeof q.tool_name!=='string'||
  (q.public_name??publicToolName(tx,q.connection_id,q.tool_name))!==p.wire)return null
 if(p.success){
  // Validate the grant captured when the receipt was issued, not a live grant.
  // Legacy receipts lack epoch/digest columns; original event linkage, scope,
  // exact public name, revision and byte-exact preview still apply to them.
  if(q.status!=='ok'||q.outcome_unknown!==0||q.connection_revision!==p.revision||
   q.authorization_epoch!==null&&q.authorization_epoch!==p.epoch||q.definition_digest!==null&&q.definition_digest!==p.definition||
   typeof q.preview_text!=='string'||q.preview_text!==onlyText(r.data.message))return null
  return q.preview_text
 }
 if(!['blocked','error','timeout'].includes(String(q.status)))return null
 const reason=typeof q.error_code==='string'&&/^[A-Za-z0-9_:-]{1,96}$/u.test(q.error_code)?q.error_code:'工具调用未成功'
 if(typeof q.error_detail==='string'&&q.error_detail.trim())return q.error_detail
 return '工具调用失败：'+reason+' (call '+p.receipt+')'
}

/** Authenticate per-result against the ORIGINAL logged edge and same-session ledger.
 * Append a one-element model-surface replacement before AgentLoop freezes its
 * request. Original append events (the human transcript) are never modified.
 * Do not insert a user-role message: tool role and provider call IDs must pair. */
export async function prepareNativeGuard(session:Subject,store:Pick<OpsStore,'readTx'|'writeTx'>):Promise<NativeGuardProof>{
 const end=session.seq,generation=session.surface.contentGeneration,cut=session.inheritedEventCount
 if(end>100_000||cut>end)return fail()
 const history=await session.readEvents()
 if(history.length!==end||session.seq!==end||generation!==session.surface.contentGeneration)return fail()
 const calls=new Map<number,Call>(),managedIds=new Set<string>(),originals=new Map<number,Result>(),taint=new Set<number>()
 const notices:Notice[]=[],batch:SessionEventInput[]=[]
 const visible=new Set(session.surface.nodes)
 for(const [i,e] of history.entries()){
  if(e.seq!==i)return fail()
  if(e.type==='assistant/message')for(const b of e.data.message.content){
   if(b.type==='tool-call'&&managedName(b.name)){managedIds.add(b.id);taint.add(e.seq)}
  }
  if(e.type==='tool/call'){calls.set(e.seq,e);if(managedName(e.data.name)){managedIds.add(e.data.callId);taint.add(e.seq)}}
  if(e.type==='tool/result'){
   // Follow only the host's exact one-node replacement chain; a fabricated
   // source list or a foreign call cannot introduce a new receipt pointer.
   if(e.surfaceOp==='append')originals.set(e.seq,e)
   else if(e.surfaceOp.startSeq===e.surfaceOp.endSeq&&e.sourceEventSeqs?.length===1&&e.sourceEventSeqs[0]===e.surfaceOp.startSeq){
    const prev=originals.get(e.surfaceOp.startSeq)
    if(prev&&prev.data.message.id===e.data.message.id&&prev.data.message.toolCallId===e.data.message.toolCallId)originals.set(e.seq,prev)
   }
   if(managedIds.has(e.data.message.toolCallId)||receiptMeta(e))taint.add(i)
  }
  if(e.sourceEventSeqs?.some(s=>taint.has(s))){
   if(e.type==='user/message'&&String(e.data.source.kind)==='cluskit-history-fence')continue
   taint.add(i)
   if(visible.has(e.seq)&&e.type==='user/message'&&e.data.source.kind==='compact-checkpoint')notices.push({seq:e.seq,reason:'managed_checkpoint'})
  }
 }
 // Never award a copied receipt to whichever tool result happened to appear first.
 const proofs=new Map<number,Evidence>(),counts=new Map<string,number>(),verifiedSuccessIds=new Set<string>()
 for(const seq of visible){
  const orig=originals.get(seq),edges=orig?.sourceEventSeqs
  if(!orig||!taint.has(seq))continue
  const p=evidence(orig,edges?.length===1?calls.get(edges[0]!):undefined,cut)
  if(p){proofs.set(seq,p);counts.set(p.receipt,(counts.get(p.receipt)??0)+1)}
 }
 store.readTx(tx=>{
  for(const seq of visible){
   const e=history[seq]
   if(e?.type!=='tool/result'||!taint.has(seq))continue
   const current=session.deriveEventMessage(e)
   if(current?.role!=='tool')return fail()
   const orig=originals.get(seq),p=proofs.get(seq)
   const valid=p&&orig&&counts.get(p.receipt)===1?verifiedText(tx,String(session.id),p,orig):null
   let replacement:string|null=quarantineText
   if(p&&valid!==null){
    // Reclamation may replace ONLY previously authorized content with the
    // exact deterministic metadata marker. A caller-supplied marker or raw
    // fragment is not itself evidence: resolve the previous event locally,
    // then bind receipt, source edge, full content and result identity.
    const trusted=orig&&(p.success?orig.data.message:safeResult(orig.data.message,valid))
    const prev=e.surfaceOp!=='append'&&e.surfaceOp.startSeq===e.surfaceOp.endSeq&&
     e.sourceEventSeqs?.length===1&&e.sourceEventSeqs[0]===e.surfaceOp.startSeq?history[e.surfaceOp.startSeq]:undefined
    const marker=trusted&&prev?.type==='tool/result'&&digest(prev.data.message)===digest(trusted)&&
     digest(current)===digest(omittedToolMessage(trusted,prev.seq))
    if(marker)replacement=null // no raw receipt preview is re-injected for omitted results
    else if(!p.success)replacement=valid
    else if(orig&&digest(current)===digest(orig.data.message)){replacement=null;verifiedSuccessIds.add(current.id)}
   }
   if(replacement===null)continue
   if(replacement===quarantineText)notices.push({seq:orig?.seq??seq,reason:'quarantined_result'})
   const clean=safeResult(current,replacement)
   if(digest(current)!==digest(clean)){
    batch.push(['tool/result',{...e.data,message:clean},
     {surfaceOp:{op:'replace',startSeq:seq,endSeq:seq},sourceEventSeqs:[seq]}])
   }
  }
 })
 if(notices.length)store.writeTx(tx=>{
  const record=tx.prepare(`INSERT INTO rsi_native_history_notices(session_id,event_seq,reason,created_at) VALUES(?,?,?,?)
   ON CONFLICT(session_id,event_seq,reason) DO NOTHING`)
  for(const n of notices)record.run(String(session.id),n.seq,n.reason,Date.now())
 })
 if(session.seq!==end||session.surface.contentGeneration!==generation)return fail()
 if(batch.length)session.append(batch)
 if(session.seq!==Number(end)+batch.length)return fail()
 const tools=new Map<string,string>()
 for(const m of session.deriveMessages())if(m.role==='tool'){
  if(tools.has(m.id))return fail()
  tools.set(m.id,digest(m))
 }
 return {sessionId:String(session.id),tools,verifiedSuccessIds}
}
/** Check the same approved bytes at dispatch; frame/session authority is independently
 * checked by checkRunWireMandate. No live grant grants or revokes access to old bytes. */
export function assertNativeGuard(_tx:ContextReadTx,proof:NativeGuardProof,messages:readonly {role:string;id?:string}[]):void{
 const seen=new Set<string>()
 for(const m of messages)if(m.role==='tool'){
  if(!m.id||seen.has(m.id)||proof.tools.get(m.id)!==digest(m))return fail()
  seen.add(m.id)
 }
}
