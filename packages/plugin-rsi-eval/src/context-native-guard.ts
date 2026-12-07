import {createHash} from 'node:crypto'
import type {Session} from '@deepseek-ai/dsh-session'
import type {ContextReadTx} from './context-selection.ts'

type Subject=Pick<Session,'id'|'seq'|'inheritedEventCount'|'surface'|'deriveMessages'|'readEvents'>
type Shape=Record<string,unknown>
interface Call {seq:number;callId:string;name:string;turn:number;step:number}
interface Output {seq:number;message:Shape;data:Shape;citations:unknown}
interface Managed {
 messageId:string; digest:string; receiptId:string; wireName:string; callId:string;
 revision:number; epoch:number; toolDigest:string; previewDigest:string
}
interface ToolSnapshot {id:string;digest:string}
export interface NativeGuardProof {
 readonly sessionId:string
 readonly tools:readonly Readonly<ToolSnapshot>[]
 readonly managed:readonly Readonly<Managed>[]
 readonly unsafeAncestors:readonly string[]
}
const native=/^mcp__[a-f0-9]{12}__[A-Za-z0-9_-]{1,43}$/u
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const hex=/^[a-f0-9]{64}$/u
const object=(v:unknown):Shape|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Shape:null
const seq=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
const nonempty=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=250&&!/[\x00-\x1f\x7f]/u.test(v)
const stable=(v:unknown):unknown=>{
 if(Array.isArray(v))return v.map(stable)
 const o=object(v);return o?Object.fromEntries(Object.keys(o).sort().map(k=>[k,stable(o[k])])):v
}
const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
const messageDigest=(m:unknown)=>sha(JSON.stringify(stable(m)))
const failure=(reason='native_managed_tool_history_unverifiable'):never=>{throw Error(reason)}
const sourceKind=(m:Shape|null)=>object(m?.source)?.kind
function receiptFrom(o:Output,c:Call,message:Shape,cut:number):Managed{
 const meta=object(o.data.meta),src=object(o.message.source)
 if(!meta||meta.kind!=='clusclaw-mcp-receipt'||typeof meta.callId!=='string'||!uuid.test(meta.callId)||
  !seq(meta.connectionRevision)||meta.connectionRevision<1||!seq(meta.authorizationEpoch)||
  typeof meta.definitionDigest!=='string'||!hex.test(meta.definitionDigest)||
  !native.test(c.name)||c.seq<cut||o.seq<cut||c.seq>=o.seq||o.data.turn!==c.turn||o.data.step!==c.step||
  o.data.error!==undefined||o.message.role!=='tool'||o.message.isError===true||src?.kind!=='tool'||
  !nonempty(o.message.id)||o.message.toolCallId!==c.callId||src.callId!==c.callId||messageDigest(o.message)!==messageDigest(message)||
  !Array.isArray(o.message.content)||o.message.content.length!==1)return failure()
 const block=object(o.message.content[0])
 if(block?.type!=='text'||typeof block.text!=='string'||Buffer.byteLength(block.text,'utf8')>16*1024)return failure()
 return {messageId:o.message.id,digest:messageDigest(o.message),receiptId:meta.callId,wireName:c.name,callId:c.callId,
  revision:meta.connectionRevision,epoch:meta.authorizationEpoch,toolDigest:meta.definitionDigest,previewDigest:sha(block.text)}
}
/**
 * Read one bounded, position-checked native log snapshot outside SQLite.
 * Managed receipt pointers come only from the tool/result presentation meta
 * and its actual native sourceEventSeqs edge, never user or model text.
 */
export async function prepareNativeGuard(session:Subject,messages:readonly unknown[]=session.deriveMessages()):Promise<NativeGuardProof>{
 const end=session.seq,cut=session.inheritedEventCount,generation=session.surface.contentGeneration,visible=new Set<number>(session.surface.nodes)
 if(!seq(end)||end>100_000||!seq(cut)||cut>end)return failure()
 const history=await session.readEvents()
 if(history.length!==end||session.seq!==end||session.surface.contentGeneration!==generation)return failure()
 const managedCalls=new Set<string>(),callsBySeq=new Map<number,Call>(),outputsById=new Map<string,Output>(),tainted=new Set<number>(),ambiguous=new Set<string>()
 const ancestry=new Set<string>()
 for(const [i,opaque] of history.entries()){
  const e=object(opaque),d=object(e?.data)
  if(!e||e.seq!==i)return failure()
  if(!d)continue
  if(e.type==='tool/call'){
   if(!nonempty(d.callId)||typeof d.name!=='string'||!seq(d.turn)||!seq(d.step))continue
   const entry={seq:i,callId:d.callId,name:d.name,turn:d.turn,step:d.step};callsBySeq.set(i,entry)
   if(native.test(entry.name)){managedCalls.add(entry.callId);tainted.add(i)}
  }
 }
 // Some interrupted or reconstructed outputs lack a tool/call; recognize a
 // native managed call by its actual assistant tool declaration as tainted too.
 for(const [i,opaque] of history.entries()){
  const e=object(opaque)!,d=object(e.data)
  if(!d)continue
  if(e.type==='assistant/message'){
   const a=object(d.message)
   if(Array.isArray(a?.content))for(const opaqueBlock of a.content){
    const block=object(opaqueBlock)
    if(block?.type==='tool-call'&&nonempty(block.id)&&typeof block.name==='string'&&native.test(block.name)){managedCalls.add(block.id);tainted.add(i)}
   }
  }
  if(e.type==='tool/result'){
   const msg=object(d.message),meta=object(d.meta)
   const citations=e.sourceEventSeqs,linked=Array.isArray(citations)&&citations.some(c=>seq(c)&&tainted.has(c))
   if(meta?.kind==='clusclaw-mcp-receipt'||linked||nonempty(msg?.toolCallId)&&managedCalls.has(msg.toolCallId))tainted.add(i)
   if(!visible.has(i)||!msg||!nonempty(msg.id))continue
   if(outputsById.has(msg.id)){ambiguous.add(msg.id);continue}
   outputsById.set(msg.id,{seq:i,message:msg,data:d,citations:e.surfaceOp==='append'?e.sourceEventSeqs:null})
  }
 }
 // Surface-producing replacements cite earlier source sequences only. Follow
 // that durable provenance through native compaction, recall and forks. Our
 // deterministic omission marker carries no old text and is the sole exception.
 for(const [i,opaque] of history.entries()){
  const e=object(opaque)!,d=object(e.data)
  if(!d)continue
  if(e.type!=='user/message'&&e.type!=='assistant/message'&&e.type!=='system/message'&&e.type!=='developer/message')continue
  const m=e.type==='user/message'?d:object(d.message)
  if(!m||sourceKind(m)==='cluskit-history-fence')continue
  const citations=e.sourceEventSeqs
  if(!Array.isArray(citations)||!citations.some(x=>seq(x)&&tainted.has(x)))continue
  tainted.add(i)
  if(visible.has(i)&&nonempty(m.id))ancestry.add(m.id)
 }
 const tools:ToolSnapshot[]=[],managed:Managed[]=[],seen=new Set<string>(),seenReceipts=new Set<string>(),seenNativeCalls=new Set<string>()
 for(const unknown of messages){
  const m=object(unknown)
  if(!m||m.role!=='tool')continue
  if(!nonempty(m.id)||ambiguous.has(m.id)||seen.has(m.id))return failure()
  seen.add(m.id)
  const o=outputsById.get(m.id)
  if(!o||o.message.toolCallId!==m.toolCallId||sourceKind(m)!=='tool')return failure()
  tools.push({id:m.id,digest:messageDigest(m)})
  if(!tainted.has(o.seq))continue
  if(!Array.isArray(o.citations)||o.citations.length!==1||!seq(o.citations[0]))return failure()
  const c=callsBySeq.get(o.citations[0]);if(!c)return failure()
  const p=receiptFrom(o,c,m,cut)
  if(seenReceipts.has(p.receiptId)||seenNativeCalls.has(p.callId))return failure()
  seenReceipts.add(p.receiptId);seenNativeCalls.add(p.callId);managed.push(p)
 }
 if(messages.some(m=>{const row=object(m);return typeof row?.id==='string'&&ancestry.has(row.id)}))return failure('native_managed_tool_history_hidden_in_checkpoint')
 return Object.freeze({sessionId:String(session.id),tools:Object.freeze(tools.map(m=>Object.freeze(m))),
  managed:Object.freeze(managed.map(m=>Object.freeze(m))),unsafeAncestors:Object.freeze([...ancestry])})
}
/** Rechecked inside the final request admission transaction, including every
 * retry. An equal name or a reauthorized equal Schema cannot restore an old epoch. */
export function assertNativeGuard(tx:ContextReadTx,proof:NativeGuardProof,messages:readonly unknown[]):void{
 const captured=new Map(proof.tools.map(m=>[m.id,m.digest])),managed=new Map(proof.managed.map(m=>[m.messageId,m]))
 const seen=new Set<string>(),unsafe=new Set(proof.unsafeAncestors)
 const row=tx.prepare(`SELECT q.connection_id,q.tool_name,q.preview_text FROM mcp_connection_calls q
  JOIN mcp_connections c ON c.id=q.connection_id AND c.revision=q.connection_revision
  JOIN mcp_connection_tools t ON t.connection_id=c.id AND t.tool_name=q.tool_name
  WHERE q.session_id=? AND q.call_id=? AND q.connection_revision=? AND q.status='ok' AND q.outcome_unknown=0
  AND c.enabled=1 AND c.handshake_state='healthy' AND t.authorized=1 AND t.authorized_mode='read_only'
  AND t.authorization_epoch=? AND t.authorized_at_revision=c.revision
  AND t.definition_digest=? AND t.authorized_digest=t.definition_digest
  AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1 AND t.schema_error IS NULL
  AND EXISTS(SELECT 1 FROM runtime_state r WHERE r.singleton=1 AND r.recovery_quarantine=0)
  AND (t.expose_to_normal_session=1 OR EXISTS(SELECT 1 FROM mcp_session_authority a WHERE a.singleton=1 AND a.assistant_session_id=q.session_id))`)
 for(const entry of messages){
  const m=object(entry);if(!m)continue
  if(typeof m.id==='string'&&unsafe.has(m.id))return failure('native_managed_tool_history_hidden_in_checkpoint')
  if(m.role!=='tool')continue
  if(!nonempty(m.id)||seen.has(m.id)||captured.get(m.id)!==messageDigest(m))return failure()
  seen.add(m.id)
  const p=managed.get(m.id)
  if(!p)continue
  const q=row.get(proof.sessionId,p.receiptId,p.revision,p.epoch,p.toolDigest)
  if(!q||typeof q.preview_text!=='string'||typeof q.tool_name!=='string'||typeof q.connection_id!=='string'||q.tool_name.startsWith('clus_call')||
   sha(q.preview_text)!==p.previewDigest||'mcp__'+sha(JSON.stringify([q.connection_id,q.tool_name])).slice(0,12)+'__'+q.tool_name.replace(/[^A-Za-z0-9_-]/gu,'_').slice(0,43)!==p.wireName)
   return failure('native_managed_tool_grant_changed')
 }
}
