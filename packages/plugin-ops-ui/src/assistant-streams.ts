import {randomUUID} from 'node:crypto'
import {assertAssistantDisplayIn,type OpsStore} from '@cluskit/plugin-ops-store'

type StreamStore=Pick<OpsStore,'readTx'>
type Source={sessionId:string;messageId:string;attemptId:string;label?:string}
type Snapshot=Source&{seq:number;time:number;text:string;status:'streaming'|'settled'}
type Entry={view:Snapshot;scope:string;timer:NodeJS.Timeout}
const inactive={append(_text:string){},finish(){},cancel(){}}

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
 private changed(){
  this.cursor=randomUUID()
  for(const wake of this.waiters)wake()
 }
 begin(source:Source){
  const {sessionId,messageId,label}=source
  if(this.closed||this.rows.has(messageId)||this.rows.size>=64)return inactive
  let scope:string
  // A display move or quarantine disables previews, never the durable path.
  try{scope=this.scope(sessionId)}catch{return inactive}
  const live=()=>this.rows.get(messageId)===entry
  const remove=()=>{
   if(!live())return
   clearTimeout(entry.timer)
   this.rows.delete(messageId)
   this.changed()
  }
  // The transport nonce is deliberately unrelated to internal execution IDs.
  const entry:Entry={scope,timer:setTimeout(remove,180_000).unref(),view:{
   sessionId,messageId,attemptId:randomUUID(),seq:0,time:Date.now(),text:'',status:'streaming',...label?{label}:{},
  }}
  this.rows.set(messageId,entry)
  const active=()=>live()&&entry.view.status==='streaming'
  return {
   append:(delta:string)=>{
    if(!active()||!delta)return
    const text=entry.view.text+delta
    if(Buffer.byteLength(text)>48*1024){remove();return}
    entry.view={...entry.view,text,seq:entry.view.seq+1}
    entry.timer.refresh()
    this.changed()
   },
   cancel:()=>{if(active())remove()},
   finish:()=>{
    if(!active())return
    try{
     const row=this.db.readTx(tx=>tx.prepare("SELECT content FROM assistant_projection_outbox WHERE session_id=? AND message_id=? AND kind='reply'").get(sessionId,messageId))
     if(!row||this.scope(sessionId)!==scope){remove();return}
     entry.view={...entry.view,status:'settled',text:String(row.content),seq:entry.view.seq+1}
     clearTimeout(entry.timer)
     entry.timer=setTimeout(remove,10_000).unref()
     this.changed()
    }catch{remove()}
   },
  }
 }
 async read(sessionId:string,after?:string,signal?:AbortSignal){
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
  const streams=Array.from(this.rows.values()).filter(r=>r.scope===scope&&r.view.sessionId===sessionId&&r.view.text).map(r=>r.view)
  return {cursor:this.cursor,streams}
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
