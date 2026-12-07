import {createHash,randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import {parserBindings,type ParserBinding} from './drift-guard.ts'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
export type MemoryTx=Parameters<Parameters<Store['readTx']>[0]>[0]
export const scopeKinds=['global_preference','cluster','hardware_profile','topology_pattern','task_type'] as const
export type MemoryScopeKind=typeof scopeKinds[number]
export type MemoryState='draft'|'active'|'stale'|'revoked'
export interface MemorySource {conversationId:string;seq:number;messageId:string;text:string;role:'user'|'assistant'}
export type MemorySourceReader=(conversationId:string,seq:number)=>Promise<MemorySource|null>
export interface MemoryRef {memoryId:string;revision:number}
export interface MemoryFrame {
 cluster?:string|readonly string[]
 hardwareProfiles?:readonly string[]
 topologyPatterns?:readonly string[]
 taskType?:string
 objectRefs?:readonly string[]
}
export interface MemoryRecord extends MemoryRef {
 title:string;content:string;scopeKind:MemoryScopeKind;scopeValue:string;pinned:boolean;reviewState:MemoryState;staleReason:string|null
 objectRefs:string[];sourceConversationId:string;sourceMessageSeq:number;updatedAt:number
}
interface MemoryDraft {
 title:string;content:string;scopeKind:MemoryScopeKind;scopeValue:string
 objectRefs?:readonly string[];parsers?:readonly ParserBinding[]
}
export interface CreateMemory extends MemoryDraft {
 sourceConversationId:string;sourceMessageSeq:number;requestKey:string;activate?:boolean
}
export interface EditMemory extends Partial<MemoryDraft> {memoryId:string;expectedRevision:number;requestKey:string}
export interface MemoryMutation {memoryId:string;expectedRevision:number;requestKey:string}
export type PinMemory=MemoryMutation&{pinned:boolean}
export type MemoryReview=MemoryMutation&{reason:string}
export interface FrozenMemory {
 runId:string;memoryId:string;revision:number;title:string;content:string|null;scopeKind:MemoryScopeKind;scopeValue:string
 sourceConversationId:string;sourceMessageSeq:number;invalidatedAt:number|null;invalidationReason:string|null
}
const reject=(reason:string):never=>{throw Error(reason)}
const obj=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))?v as Record<string,unknown>:null
const shape=(v:unknown,keys:readonly string[])=>{const o=obj(v);return o!==null&&Object.keys(o).every(k=>keys.includes(k))}
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:@/+\-]{0,249}$/u.test(v)
const seqOK=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&!Object.is(x,-0)&&x<Number.MAX_SAFE_INTEGER
const revisionOK=(x:unknown):x is number=>seqOK(x)&&x>0
const readable=(v:unknown,max:number):v is string=>typeof v==='string'&&Boolean(v.trim())&&Buffer.byteLength(v,'utf8')<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v)
const bySha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')

/** Called only on the named session's exact host log slice, not transcript text from RPC.
 * Fork-inherited and synthetic/compaction user messages do not count as same-session source. */
export function extractMemorySource(conversationId:string,seq:number,events:readonly unknown[],inheritedEventCount=0):MemorySource|null{
 if(!id(conversationId)||!seqOK(seq)||!seqOK(inheritedEventCount)||seq<inheritedEventCount||events.length!==1)return null
 const e=obj(events[0]);if(!e||e.seq!==seq||e.surfaceOp!=='append')return null
 const role=e.type==='user/message'?'user':e.type==='assistant/message'?'assistant':null
 if(!role)return null
 const data=obj(e.data)
 if(role==='assistant'&&data?.interrupted===true)return null
 const message=role==='user'?data:obj(data?.message)
 if(!message||message.role!==role||!id(message.id)||obj(message.source)?.kind!==(role==='user'?'user':'model')||
   !Array.isArray(message.content))return null
 const text=message.content.map(x=>{const b=obj(x);return b?.type==='text'&&typeof b.text==='string'?b.text:''}).join('')
 if(!readable(text,4*1024*1024))return null
 return {conversationId,seq,messageId:message.id,text,role}
}
function sourceDigest(s:MemorySource){
 return bySha([s.conversationId,s.seq,s.messageId,s.role,s.text])
}
async function readSource(fn:MemorySourceReader,session:string,seq:number){
 if(!id(session)||!seqOK(seq))return reject('invalid_memory_source')
 const s=await fn(session,seq)
 if(!s||s.conversationId!==session||s.seq!==seq||!id(s.messageId)||!['user','assistant'].includes(s.role)||!readable(s.text,4*1024*1024))
  return reject('invalid_memory_source')
 return s
}
const distinctIds=(v:unknown,max:number):string[]=>{
 if(!Array.isArray(v)||v.length>max||!v.every(id)||new Set(v).size!==v.length)return reject('invalid_memory_links')
 return v.slice().sort()
}
function sourceVisible(tx:MemoryTx,ref:MemoryRef,session:string){
 const anchor=tx.prepare(`SELECT m.source_conversation_id,m.source_message_seq,m.review_state,s.source_message_id,s.source_sha256,s.source_role
  FROM memories m JOIN memory_source_anchors s USING(memory_id)
  WHERE m.memory_id=? AND m.revision=? AND m.source_conversation_id=? AND m.review_state<>'revoked'`)
  .get(ref.memoryId,ref.revision,session)
 return anchor??reject('memory_source_not_visible')
}
function entry(tx:MemoryTx,row:{[key:string]:unknown},withBody=true):MemoryRecord{
 return {memoryId:String(row.memory_id),revision:Number(row.revision),title:String(row.title),content:withBody?String(row.content):'',
  scopeKind:row.scope_kind as MemoryScopeKind,scopeValue:String(row.scope_value),pinned:row.pinned===1,reviewState:row.review_state as MemoryState,
  staleReason:row.stale_reason===null?null:String(row.stale_reason),sourceConversationId:String(row.source_conversation_id),sourceMessageSeq:Number(row.source_message_seq),
  updatedAt:Number(row.updated_at),objectRefs:tx.prepare('SELECT object_ref FROM memory_entity_links WHERE memory_id=? AND object_ref IS NOT NULL ORDER BY object_ref')
   .all(String(row.memory_id)).map(r=>String(r.object_ref))}
}
function byRef(tx:MemoryTx,key:string,revision:number){
 const row=tx.prepare('SELECT m.* FROM memories m JOIN memory_source_anchors a USING(memory_id) WHERE m.memory_id=? AND m.revision=?').get(key,revision)
 if(!row||row.review_state==='revoked')return reject('stale_or_revoked_memory')
 return row
}
function runtime(tx:MemoryTx){
 const r=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(!r||r.recovery_quarantine!==0)return reject('recovery_quarantine')
 return Number(r.recovery_generation)
}
function receipt<T>(tx:MemoryTx,key:string,act:string,input:unknown,now:number,change:()=>T):T{
 if(!id(key))return reject('invalid_memory_request_key')
 runtime(tx)
 const hash=bySha(input),old=tx.prepare('SELECT * FROM memory_mutation_receipts WHERE request_key=?').get(key)
 if(old){
  if(old.action!==act||old.request_digest!==hash)return reject('memory_request_key_conflict')
  return JSON.parse(String(old.result_json)) as T
 }
 const result=change()
 tx.prepare('INSERT INTO memory_mutation_receipts VALUES(?,?,?,?,?)').run(key,act,hash,JSON.stringify(result),now)
 return result
}
function entity(tx:MemoryTx,ref:string){
 const asset=tx.prepare('SELECT kind,display_name,lifecycle_state FROM ops_assets WHERE object_ref=?').get(ref)
 if(!asset||['retired','pending_admission'].includes(String(asset.lifecycle_state)))return reject('invalid_memory_link')
 return {kind:String(asset.kind),name:String(asset.display_name)}
}
function ips(v:string){
 // Extract literals, including IPv4-mapped IPv6, but not numeric version strings.
 const tokens=v.match(/[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]+|[0-9]+(?:\.[0-9]+){3}/gu)??[]
 return tokens.map(t=>t.replace(/\.$/u,'')).filter(t=>isIP(t)!==0)
}
const nodeName=/^(?:p\d+[cs]\d+|(?:node|cn|gpu|dcu|compute|login|worker|leaf|spine|switch|rack)[-_]?\d+)(?:\.[A-Za-z0-9-]+)*$/iu
function parameterized(tx:MemoryTx,d:MemoryDraft,refs:string[]){
 // Explicit cluster-only memory may keep a literal *only* if that exact
 // endpoint/hostname is a fact on an explicitly linked cluster member.
 const allowed=new Set<string>()
 if(d.scopeKind==='cluster'){
  for(const ref of refs){
   const a=entity(tx,ref)
   allowed.add(ref.toLowerCase());allowed.add(a.name.toLowerCase())
   for(const o of tx.prepare(`SELECT payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh'
    ORDER BY sampled_at DESC,observation_id DESC LIMIT 1`).all(ref)){
    try{const v=obj(JSON.parse(String(o.payload_json)));for(const val of [v?.address,v?.hostname])if(typeof val==='string')allowed.add(val.toLowerCase())}catch{/* no trusted endpoint */}
   }
  }
 }
 const titleAndContent=d.title+' '+d.content,plain=titleAndContent.replace(/\{[a-z][a-z0-9_]{0,63}\}/g,' ')
 if(ips(plain).some(p=>!allowed.has(p.toLowerCase())))return reject('memory_requires_parameterized_address')
 const words=(plain.match(/[A-Za-z0-9][A-Za-z0-9_.-]*/g)??[]).map(w=>w.replace(/[.]+$/u,'').toLowerCase())
 for(const word of words){
  if(nodeName.test(word)&&!allowed.has(word))return reject('memory_requires_parameterized_node')
 }
 // Also recognize registered operational DNS/display labels; exact token only,
 // avoiding broad substring matches with terms like "stream" and "node".
 const known=tx.prepare("SELECT display_name FROM ops_assets WHERE kind IN ('node','switch') AND lifecycle_state<>'retired'").all()
 for(const k of known){
  const name=String(k.display_name).toLowerCase()
  if(name.length>=3&&!allowed.has(name)&&words.includes(name))return reject('memory_requires_parameterized_node')
 }
}
function normalized(tx:MemoryTx,input:MemoryDraft){
 if(!scopeKinds.includes(input.scopeKind)||!readable(input.scopeValue,250)||input.scopeValue.length>250||
  input.scopeValue.trim()!==input.scopeValue||!readable(input.title,1000)||!readable(input.content,16*1024))return reject('invalid_memory_draft')
 let refs=distinctIds(input.objectRefs??[],128)
 if(input.scopeKind==='global_preference'&&(input.scopeValue!=='global'||refs.length||input.parsers?.length))return reject('invalid_global_memory_scope')
 if(input.scopeKind==='cluster'){
  if(!id(input.scopeValue)||entity(tx,input.scopeValue).kind!=='cluster')return reject('invalid_cluster_memory_scope')
  const check=tx.prepare(`WITH RECURSIVE members(ref) AS (SELECT ? UNION SELECT t.child_ref FROM asset_topology_relations t
   JOIN members m ON m.ref=t.parent_ref WHERE t.relation_category='membership') SELECT 1 FROM members WHERE ref=?`)
  if(refs.some(r=>!check.get(input.scopeValue,r)))return reject('outside_memory_cluster')
  refs=[...new Set([input.scopeValue,...refs])].sort()
 }
 const draft={title:input.title.trim(),content:input.content,scopeKind:input.scopeKind,scopeValue:input.scopeValue,refs,
  parsers:parserBindings(input.parsers??[])}
 if(input.scopeKind==='topology_pattern'&&!refs.length)return reject('topology_memory_requires_anchor')
 refs.forEach(r=>entity(tx,r))
 parameterized(tx,draft,refs)
 return draft
}
function link(tx:MemoryTx,key:string,draft:ReturnType<typeof normalized>){
 for(const ref of draft.refs)tx.prepare('INSERT INTO memory_entity_links(memory_id,object_ref,entity_kind) VALUES(?,?,?)').run(key,ref,entity(tx,ref).kind)
 for(const p of draft.parsers)tx.prepare('INSERT INTO memory_parser_links VALUES(?,?,?)').run(key,p.benchmark,p.parserVersion)
}
function currentParsers(tx:MemoryTx,key:string):ParserBinding[]{
 return tx.prepare('SELECT benchmark,parser_version FROM memory_parser_links WHERE memory_id=? ORDER BY benchmark,parser_version').all(key)
  .map(x=>({benchmark:String(x.benchmark),parserVersion:String(x.parser_version)}))
}
const draftFields=['title','content','scopeKind','scopeValue','objectRefs','parsers'] as const
export class Memories {
 constructor(readonly store:Store,readonly source:MemorySourceReader,readonly now=Date.now){}
 /** Owner RPC supplies an already authorized *assistant* conversation, never the body of the source message. */
 async create(input:CreateMemory,currentAssistantSession:string):Promise<MemoryRef>{
  if(!shape(input,[...draftFields,'sourceConversationId','sourceMessageSeq','requestKey','activate'])||
   input.sourceConversationId!==currentAssistantSession||input.activate!==undefined&&typeof input.activate!=='boolean')return reject('invalid_memory_source')
  const q=structuredClone(input),gen=this.store.readTx(runtime),s=await readSource(this.source,currentAssistantSession,q.sourceMessageSeq),now=this.now()
  return this.store.writeTx(tx=>{
   if(runtime(tx)!==gen)return reject('stale_recovery_generation')
   return receipt(tx,q.requestKey,'create',q,now,()=>{
    const d=normalized(tx,q),key=randomUUID()
    tx.prepare(`INSERT INTO memories(memory_id,scope_kind,scope_value,title,content,review_state,source_conversation_id,source_message_seq,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`).run(key,d.scopeKind,d.scopeValue,d.title,d.content,q.activate?'active':'draft',s.conversationId,s.seq,now,now)
    tx.prepare('INSERT INTO memory_source_anchors VALUES(?,?,?,?,?)').run(key,s.messageId,sourceDigest(s),s.role,now)
    link(tx,key,d)
    return {memoryId:key,revision:1}
   })
  })
 }
 list(input:{limit?:number;cursor?:string}={}):MemoryRecord[]{
  if(!shape(input,['limit','cursor'])||input.limit!==undefined&&(!revisionOK(input.limit)||input.limit>200)||input.cursor!==undefined&&!id(input.cursor))
   return reject('invalid_memory_list')
  return this.store.readTx(tx=>tx.prepare(`SELECT m.* FROM memories m JOIN memory_source_anchors a USING(memory_id)
   WHERE m.memory_id>? ORDER BY m.memory_id LIMIT ?`).all(input.cursor??'',input.limit??50).map(r=>entry(tx,r,r.review_state!=='revoked')))
 }
 edit(q:EditMemory):MemoryRef {
  if(!shape(q,[...draftFields,'memoryId','expectedRevision','requestKey']))return reject('invalid_memory_edit')
  return this.mutate('edit',q,(tx,previous,now)=>{
   const old=entry(tx,previous),parsers=currentParsers(tx,q.memoryId)
   const d=normalized(tx,{title:q.title??old.title,content:q.content??old.content,scopeKind:q.scopeKind??old.scopeKind,scopeValue:q.scopeValue??old.scopeValue,
     objectRefs:q.objectRefs??old.objectRefs,parsers:q.parsers??parsers})
   if(bySha(d)===bySha({title:old.title,content:old.content,scopeKind:old.scopeKind,scopeValue:old.scopeValue,refs:old.objectRefs,parsers}))return q.expectedRevision
   tx.prepare(`UPDATE memories SET title=?,content=?,scope_kind=?,scope_value=?,revision=revision+1,updated_at=? WHERE memory_id=?`)
    .run(d.title,d.content,d.scopeKind,d.scopeValue,now,q.memoryId)
   tx.prepare('DELETE FROM memory_entity_links WHERE memory_id=?').run(q.memoryId)
   tx.prepare('DELETE FROM memory_parser_links WHERE memory_id=?').run(q.memoryId)
   link(tx,q.memoryId,d)
   return q.expectedRevision+1
  })
 }
 pin(q:PinMemory):MemoryRef {
  if(!shape(q,['memoryId','expectedRevision','requestKey','pinned'])||typeof q.pinned!=='boolean')return reject('invalid_memory_pin')
  return this.mutate('pin',q,(tx,old,now)=>{
   if(old.pinned===(q.pinned?1:0))return q.expectedRevision
   tx.prepare('UPDATE memories SET pinned=?,revision=revision+1,updated_at=? WHERE memory_id=?').run(q.pinned?1:0,now,q.memoryId)
   return q.expectedRevision+1
  })
 }
 revoke(q:MemoryMutation):MemoryRef {
  if(!shape(q,['memoryId','expectedRevision','requestKey']))return reject('invalid_memory_revoke')
  return this.mutate('revoke',q,(tx,_old,now)=>{
   tx.prepare("UPDATE memories SET review_state='revoked',stale_reason=NULL,revision=revision+1,updated_at=? WHERE memory_id=?").run(now,q.memoryId)
   return q.expectedRevision+1
  })
 }
 review(q:MemoryReview):MemoryRef {
  if(!shape(q,['memoryId','expectedRevision','requestKey','reason'])||!readable(q.reason,4096))return reject('memory_review_reason_required')
  return this.mutate('review',q,(tx,row,now)=>{
   if(!['draft','stale'].includes(String(row.review_state)))return reject('memory_does_not_require_review')
   const old=entry(tx,row),parsers=currentParsers(tx,q.memoryId)
   normalized(tx,{title:old.title,content:old.content,scopeKind:old.scopeKind,scopeValue:old.scopeValue,objectRefs:old.objectRefs,parsers})
   const next=q.expectedRevision+1
   tx.prepare('INSERT INTO memory_review_notes VALUES(?,?,?,?)').run(q.memoryId,next,q.reason,now)
   tx.prepare("UPDATE memories SET review_state='active',stale_reason=NULL,revision=?,updated_at=? WHERE memory_id=?").run(next,now,q.memoryId)
   return next
  })
 }
 private mutate(act:string,q:MemoryMutation,apply:(tx:MemoryTx,previous:ReturnType<typeof byRef>,now:number)=>number):MemoryRef{
  if(!id(q.memoryId)||!revisionOK(q.expectedRevision))return reject('invalid_memory_revision')
  const now=this.now()
  return this.store.writeTx(tx=>receipt(tx,q.requestKey,act,q,now,()=>{
   return {memoryId:q.memoryId,revision:apply(tx,byRef(tx,q.memoryId,q.expectedRevision),now)}
  }))
 }
 async sourceExcerpt(ref:MemoryRef,currentAssistantSession:string):Promise<{excerpt:string;role:'user'|'assistant';reviewState:MemoryState}>{
  if(!shape(ref,['memoryId','revision'])||!id(ref.memoryId)||!revisionOK(ref.revision)||!id(currentAssistantSession))
   return reject('memory_source_not_visible')
  const before=this.store.readTx(d=>sourceVisible(d,ref,currentAssistantSession))
  const s=await readSource(this.source,currentAssistantSession,Number(before.source_message_seq))
  if(s.messageId!==before.source_message_id||s.role!==before.source_role||sourceDigest(s)!==before.source_sha256)
   return reject('memory_source_changed')
  return this.store.readTx(d=>{
   const current=sourceVisible(d,ref,currentAssistantSession)
   if(current.source_sha256!==before.source_sha256)return reject('memory_source_changed')
   let excerpt='',chars=0
   for(const ch of s.text){if(chars++===180)break;excerpt+=ch}
   return {excerpt,role:s.role,reviewState:current.review_state as MemoryState}
  })
 }
}
function setStrings(value:unknown):Set<string>{
 if(value===undefined)return new Set()
 if(!Array.isArray(value)||value.length>4096||!value.every(v=>readable(v,250)&&v.trim()===v))
  return reject('invalid_memory_scope_frame')
 return new Set(value)
}
export function matchedMemories(tx:MemoryTx,frame:MemoryFrame):MemoryRecord[]{
 if(!shape(frame,['cluster','hardwareProfiles','topologyPatterns','taskType','objectRefs'])||frame.taskType!==undefined&&!readable(frame.taskType,250))
  return reject('invalid_memory_scope_frame')
 const cluster=setStrings(typeof frame.cluster==='string'?[frame.cluster]:frame.cluster)
 const hardware=setStrings(frame.hardwareProfiles),patterns=setStrings(frame.topologyPatterns),refs=setStrings(frame.objectRefs)
 const selected:MemoryRecord[]=[]
 const rows=tx.prepare(`SELECT m.* FROM memories m JOIN memory_source_anchors a USING(memory_id)
  WHERE review_state='active' AND (scope_kind='global_preference' AND scope_value='global' OR scope_kind<>'global_preference')
  ORDER BY pinned DESC,updated_at DESC,memory_id`).all()
 for(const r of rows){
  const scope=String(r.scope_value)
  switch(r.scope_kind){
   case 'global_preference':break
   case 'cluster':if(!cluster.has(scope))continue;break
   case 'hardware_profile':if(!hardware.has(scope))continue;break
   case 'topology_pattern':if(!patterns.has(scope))continue;break
   case 'task_type':if(frame.taskType!==scope)continue;break
   default:continue
  }
  const e=entry(tx,r)
  if(e.objectRefs.length&&!e.objectRefs.some(ref=>refs.has(ref)))continue
  selected.push(e)
  if(selected.length>=256)break
 }
 return selected
}
export function validateMemoryRefs(tx:MemoryTx,refs:readonly MemoryRef[]):MemoryRecord[]{
 if(!Array.isArray(refs)||refs.length>256||new Set(refs.map(r=>r?.memoryId)).size!==refs.length)return reject('invalid_run_memory_refs')
 return refs.map(r=>{
  if(!r||!id(r.memoryId)||!revisionOK(r.revision))return reject('invalid_run_memory_refs')
  const row=byRef(tx,r.memoryId,r.revision)
  if(row.review_state!=='active')return reject('inactive_run_memory')
  return entry(tx,row)
 })
}
/** Call inside the same write transaction as the ContextManifest. */
export function freezeRunMemories(tx:MemoryTx,runId:string,refs:readonly MemoryRef[],now=Date.now()){
 if(!id(runId))return reject('invalid_run_memory_id')
 runtime(tx)
 const work=validateMemoryRefs(tx,refs)
 for(const m of work){
  const old=tx.prepare("SELECT revision,invalidated_at FROM run_memory_snapshots WHERE run_id=? AND memory_id=?").get(runId,m.memoryId)
  if(old){if(old.invalidated_at!==null||old.revision!==m.revision)return reject('stale_run_memory');continue}
  tx.prepare('INSERT INTO run_memories(run_id,memory_id,revision,title) VALUES(?,?,?,?)').run(runId,m.memoryId,m.revision,m.title)
  tx.prepare(`INSERT INTO run_memory_snapshots(run_id,memory_id,revision,content_snapshot,scope_kind,scope_value,source_conversation_id,source_message_seq,created_at)
   VALUES(?,?,?,?,?,?,?,?,?)`).run(runId,m.memoryId,m.revision,m.content,m.scopeKind,m.scopeValue,m.sourceConversationId,m.sourceMessageSeq,now)
 }
 return work
}
export function readRunMemories(tx:MemoryTx,runId:string):FrozenMemory[]{
 if(!id(runId))return reject('invalid_run_memory_id')
 return tx.prepare(`SELECT s.*,m.title FROM run_memory_snapshots s JOIN run_memories m USING(run_id,memory_id) WHERE s.run_id=? ORDER BY s.memory_id`).all(runId).map(s=>({
  runId,memoryId:String(s.memory_id),revision:Number(s.revision),title:String(s.title),content:s.invalidated_at===null?String(s.content_snapshot):null,
  scopeKind:s.scope_kind as MemoryScopeKind,scopeValue:String(s.scope_value),sourceConversationId:String(s.source_conversation_id),sourceMessageSeq:Number(s.source_message_seq),
  invalidatedAt:s.invalidated_at===null?null:Number(s.invalidated_at),invalidationReason:s.invalidation_reason===null?null:String(s.invalidation_reason)
 }))
}
