import {randomUUID} from 'node:crypto'
import {assertAssistantDisplayIn,assistantObjectScopeSql,type OpsStore} from '@cluskit/plugin-ops-store'

type StreamStore=Pick<OpsStore,'readTx'>
export type StreamKind='chat'|'task'
export type StreamOrigin='status'|'budget'|'model'|'receipt'|'prompt'|'record'
type Source={
 sessionId:string
 messageId:string
 attemptId:string
 label?:string
 streamKind?:StreamKind
 threadKey?:string
 inputId?:string
 taskId?:string
 anchorMessageId?:string
 stageOnly?:boolean
}
type Snapshot=Source&{phase?:'thinking'|'responding';seq:number;time:number;text:string;status:'streaming'|'settled';truncated?:boolean;origin?:StreamOrigin}
type Entry={worker:boolean;handoff?:boolean;view:Snapshot;scope:string;timer:NodeJS.Timeout}
const inactive={thinking(){},handoff(){},beginReport(){},append(_text:string){},finish(){},cancel(){}}

// One writer per business message. Only the producing host has a write handle.
// Reconnects get a complete revision, never a replay of token-sized records.
class DisplayStreams {
 private readonly db:StreamStore
 private readonly rows=new Map<string,Entry>()
 private readonly waiters=new Set<()=>void>()
 private cursor:string=randomUUID()
 private currentScope?:string
 private closed=false
 constructor(db:StreamStore){this.db=db}
 private scope(sessionId:string){
  const scope=this.db.readTx(tx=>{
   const binding=assertAssistantDisplayIn(tx,sessionId)
   const state=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
   if(state?.recovery_quarantine!==0)throw Error('recovery_quarantine')
   return [binding.assistantId,binding.revision,state.recovery_generation].join(':')
  })
  if(scope!==this.currentScope){
   this.currentScope=scope
   this.clear()
  }
  return scope
 }
 private resolveAnchor(sessionId:string,inputId?:string,taskId?:string):string|undefined{
  if(!inputId&&!taskId)return undefined
  try{
   return this.db.readTx(tx=>{
    if(taskId){
     const row=tx.prepare(`SELECT coalesce(d.message_id,p.message_id) AS message_id FROM assistant_input_ownership o
      JOIN assistant_inputs i ON i.input_id=o.input_id
      JOIN assistant_inputs root ON root.trigger_id=i.trigger_id AND root.parent_input_id IS NULL
      JOIN assistant_projection_outbox p ON p.input_id IN (o.input_id,i.input_id,root.input_id)
      LEFT JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.display_session_id=?
      WHERE o.task_id=? AND o.mode='own' AND ${assistantObjectScopeSql('projection','p.projection_id')}
      ORDER BY p.rowid DESC LIMIT 1`).get(sessionId,taskId,sessionId)
     if(typeof row?.message_id==='string')return row.message_id
    }
    if(inputId){
     const row=tx.prepare(`SELECT coalesce(d.message_id,p.message_id) AS message_id FROM assistant_inputs i
      JOIN assistant_inputs root ON root.trigger_id=i.trigger_id AND root.parent_input_id IS NULL
      JOIN assistant_projection_outbox p ON p.input_id=root.input_id AND p.kind='input'
      LEFT JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.display_session_id=?
      WHERE i.input_id=? AND ${assistantObjectScopeSql('projection','p.projection_id')} LIMIT 1`).get(sessionId,inputId,sessionId)
     if(typeof row?.message_id==='string')return row.message_id
    }
    return undefined
   })
  }catch{return undefined}
 }
 private resolveOrigin(sessionId:string,messageId:string,streamKind?:StreamKind,taskId?:string):StreamOrigin|undefined{
  try{
   return this.db.readTx(tx=>{
    const row=tx.prepare(`SELECT p.input_id,p.owner_command_id,p.created_at FROM assistant_projection_outbox p
     LEFT JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.display_session_id=?
     WHERE (p.message_id=? OR d.message_id=?) AND p.kind='reply' AND ${assistantObjectScopeSql('projection','p.projection_id')} LIMIT 1`)
     .get(sessionId,messageId,messageId,sessionId)
    if(!row)return undefined
    if(streamKind==='task'||taskId)return 'receipt'
    const chat=tx.prepare('SELECT state FROM assistant_chat_jobs WHERE message_id=? LIMIT 1').get(messageId)
    if(chat)return chat.state==='failed'?'status':'model'
    if(row.input_id&&typeof row.created_at==='number'){
     const dec=tx.prepare(`SELECT json_extract(j.value,'$.kind') AS kind FROM assistant_decisions d,json_each(d.results_json) j
      WHERE d.created_at=? AND json_extract(j.value,'$.inputId')=? LIMIT 1`).get(row.created_at,row.input_id)
     const k=typeof dec?.kind==='string'?dec.kind:undefined
     if(k==='clarify')return 'prompt'
     if(k==='query'||k==='accept'||k==='attach'||k==='revise'||k==='answer'||k==='control')return 'receipt'
     if(k==='reply'||k==='ignore')return 'model'
    }
    return 'record'
   })
  }catch{return undefined}
 }
 private changed(){
  this.cursor=randomUUID()
  for(const wake of this.waiters)wake()
 }
 begin(source:Source&{takeover?:boolean}){
  const {sessionId,messageId,label,streamKind,threadKey,inputId,taskId,stageOnly}=source
  if(this.closed)return inactive
  let scope:string
  // A display move or quarantine disables previews, never the durable path.
  try{scope=this.scope(sessionId)}catch{return inactive}
  // A worker may start before the router releases its preview. Replace only
  // an empty thinking row, never another writer’s public response.
  const previous=streamKind==='chat'&&inputId?Array.from(this.rows.values()).find(({view,handoff,worker})=>
   (handoff||source.takeover&&!worker)&&view.sessionId===sessionId&&view.streamKind==='chat'&&view.inputId===inputId&&view.phase==='thinking'):undefined
  const existing=this.rows.get(messageId)
  if((existing&&existing!==previous)||(!previous&&this.rows.size>=64))return inactive
  if(previous){
   clearTimeout(previous.timer)
   this.rows.delete(previous.view.messageId)
  }
  const anchorMessageId=source.anchorMessageId??this.resolveAnchor(sessionId,inputId,taskId)
  const live=()=>this.rows.get(messageId)===entry
  const remove=()=>{
   if(!live())return
   clearTimeout(entry.timer)
   this.rows.delete(messageId)
   this.changed()
  }
  // The transport nonce is deliberately unrelated to internal execution IDs.
  const entry:Entry={worker:!!(source.takeover||previous),scope,timer:setTimeout(remove,180_000).unref(),view:{
   sessionId,messageId,attemptId:randomUUID(),seq:previous?1:0,...previous?{phase:'thinking' as const}:{},time:Date.now(),text:'',status:'streaming',
   ...label?{label}:{},...streamKind?{streamKind}:{},...threadKey?{threadKey}:{},
   ...inputId?{inputId}:{},...taskId?{taskId}:{},...anchorMessageId?{anchorMessageId}:{},...stageOnly?{stageOnly:true}:{},
  }}
  this.rows.set(messageId,entry)
  if(previous)this.changed()
  const active=()=>live()&&!entry.handoff&&entry.view.status==='streaming'
  return {
   thinking:()=>{
    if(!active()||entry.view.phase)return
    entry.view={...entry.view,phase:'thinking',seq:entry.view.seq+1}
    entry.timer.refresh()
    this.changed()
   },
   handoff:()=>{
    if(!active())return
    if(streamKind!=='chat'||!inputId||entry.view.phase!=='thinking'){remove();return}
    entry.handoff=true
    clearTimeout(entry.timer)
    entry.timer=setTimeout(remove,10_000).unref()
   },
   beginReport:()=>{
    if(!active()||!entry.view.stageOnly)return
    const {stageOnly:_stageOnly,truncated:_truncated,...rest}=entry.view
    entry.view={...rest,text:'',seq:entry.view.seq+1}
    entry.timer.refresh()
    this.changed()
   },
   append:(delta:string)=>{
    if(!active()||!delta)return
    if(entry.view.truncated)return
    const text=entry.view.text+delta
    if(Buffer.byteLength(text)>48*1024){
     entry.view={...entry.view,truncated:true,seq:entry.view.seq+1}
     entry.timer.refresh()
     this.changed()
     return
    }
    const anchor=entry.view.anchorMessageId??this.resolveAnchor(sessionId,inputId,taskId)
    entry.view={...entry.view,text,phase:'responding',seq:entry.view.seq+1,...anchor?{anchorMessageId:anchor}:{}}
    entry.timer.refresh()
    this.changed()
   },
   cancel:()=>{if(active())remove()},
   finish:()=>{
    if(!active())return
    try{
     const row=this.db.readTx(tx=>tx.prepare(`SELECT p.content FROM assistant_projection_outbox p
      LEFT JOIN assistant_projection_deliveries d ON d.projection_id=p.projection_id AND d.display_session_id=?
      WHERE (p.message_id=? OR d.message_id=?) AND p.kind='reply' AND ${assistantObjectScopeSql('projection','p.projection_id')} LIMIT 1`)
      .get(sessionId,messageId,messageId,sessionId))
     if(!row||this.scope(sessionId)!==scope){remove();return}
     const origin=this.resolveOrigin(sessionId,messageId,streamKind,taskId)
     const anchor=entry.view.anchorMessageId??this.resolveAnchor(sessionId,inputId,taskId)
     const {truncated:_drop,phase:_phase,stageOnly:_stageOnly,...rest}=entry.view
     entry.view={...rest,status:'settled',text:String(row.content),seq:entry.view.seq+1,...origin?{origin}:{},...anchor?{anchorMessageId:anchor}:{}}
     clearTimeout(entry.timer)
     entry.timer=setTimeout(remove,10_000).unref()
     this.changed()
    }catch{remove()}
   },
  }
 }
 async read(sessionId:string,after?:string,signal?:AbortSignal,filter?:{taskId?:string}){
  this.scope(sessionId)
  if(!this.closed&&after===this.cursor&&!signal?.aborted){
   await new Promise<void>(resolve=>{
    const wake=()=>{
     clearTimeout(timer)
     this.waiters.delete(wake)
     signal?.removeEventListener('abort',wake)
     resolve()
    }
    const timer=setTimeout(wake,10_000).unref()
    this.waiters.add(wake)
    signal?.addEventListener('abort',wake,{once:true})
   })
  }
  signal?.throwIfAborted()
  const scope=this.scope(sessionId)
  const streams=Array.from(this.rows.values())
   .filter(r=>r.scope===scope&&r.view.sessionId===sessionId&&(r.view.text||r.view.phase==='thinking')&&(!filter?.taskId||r.view.taskId===filter.taskId))
   .map(r=>r.view)
  return {cursor:this.cursor,streams}
 }
 clearHandoff(sessionId:string,inputId:string){
  let removed=false
  for(const [id,entry] of this.rows){
   if(entry.handoff&&entry.view.sessionId===sessionId&&entry.view.streamKind==='chat'&&entry.view.inputId===inputId&&entry.view.phase==='thinking'){
    clearTimeout(entry.timer)
    this.rows.delete(id)
    removed=true
   }
  }
  if(removed)this.changed()
 }
 private clear(){
  for(const entry of this.rows.values())clearTimeout(entry.timer)
  this.rows.clear()
  this.changed()
 }
 close(){
  this.closed=true
  this.clear()
  displays.delete(this.db)
 }
}
const displays=new WeakMap<StreamStore,DisplayStreams>()
export function assistantStreams(db:StreamStore){
 let manager=displays.get(db)
 if(!manager){manager=new DisplayStreams(db);displays.set(db,manager)}
 return manager
}
