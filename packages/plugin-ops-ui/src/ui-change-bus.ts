export type UiChangeDomain='discovery'|'configuration'|'benchmark'|'delivery'|'incident'|'general'|'all'

export interface UiChangeEvent {
 seq:number
 domains:UiChangeDomain[]
 taskIds:string[]
 sessionIds:string[]
 at:number
}

export interface EphemeralProgressFrame{
 key:string
 taskId?:string
 artifactId?:string
 stageId?:string
 step:string
 transferredBytes:number
 totalBytes:number
 percent:number
 speedBps:number
 etaSec:number|null
 at:number
}

/**
 * Lightweight backend change notification bus.
 * Every domain command emits an event upon durable commit; UiState exposes `uiChangeSeq`
 * so all frontend panels (chat cards, right dock, ledger, topology, charts, settings)
 * automatically refresh without needing a heavy WebSocket/SSE protocol.
 *
 * Also carries ephemeral 200ms transfer progress frames purely in memory (never written to SQLite).
 */
export class UiChangeBus {
 private currentSeq=0
 private readonly history:UiChangeEvent[]=[]
 private readonly maxHistory=100
 private readonly listeners=new Set<(event:UiChangeEvent)=>void>()
 private readonly progressMap=new Map<string,EphemeralProgressFrame>()
 private readonly progressListeners=new Set<(frame:EphemeralProgressFrame)=>void>()

 emitProgress(frame:EphemeralProgressFrame):void{
  this.progressMap.set(frame.key,frame)
  if(frame.step==='ready'||frame.step==='dedup_hit'||frame.step==='failed'||frame.step==='cancelled'){
   // Keep terminal snapshot briefly for UI polling, prune oldest if map grows large.
   if(this.progressMap.size>200){
    const first=this.progressMap.keys().next().value
    if(first!==undefined)this.progressMap.delete(first)
   }
  }
  for(const fn of this.progressListeners){
   try{fn(frame)}catch{}
  }
 }

 getProgress(key:string):EphemeralProgressFrame|undefined{
  return this.progressMap.get(key)
 }

 listActiveProgress(taskId?:string):EphemeralProgressFrame[]{
  const all=[...this.progressMap.values()]
  return taskId?all.filter(f=>f.taskId===taskId):all
 }

 subscribeProgress(fn:(frame:EphemeralProgressFrame)=>void):()=>void{
  this.progressListeners.add(fn)
  return ()=>{this.progressListeners.delete(fn)}
 }

 seq():number{
  return this.currentSeq
 }

 emit(input:{domains:readonly UiChangeDomain[];taskIds?:readonly string[];sessionIds?:readonly string[]}):number{
  this.currentSeq+=1
  const event:UiChangeEvent={
   seq:this.currentSeq,
   domains:input.domains.length?[...new Set(input.domains)]:['all'],
   taskIds:input.taskIds?[...new Set(input.taskIds.filter(Boolean))]:[],
   sessionIds:input.sessionIds?[...new Set(input.sessionIds.filter(Boolean))]:[],
   at:Date.now(),
  }
  this.history.push(event)
  if(this.history.length>this.maxHistory)this.history.splice(0,this.history.length-this.maxHistory)
  for(const fn of this.listeners){
   try{fn(event)}catch{/* listener errors must never roll back a committed command */}
  }
  return this.currentSeq
 }

 since(seq:number):UiChangeEvent[]{
  return this.history.filter(e=>e.seq>seq)
 }

 subscribe(fn:(event:UiChangeEvent)=>void):()=>void{
  this.listeners.add(fn)
  return ()=>{this.listeners.delete(fn)}
 }
}

/** Process-local fallback bus for contexts/tests where `cluskitUi.changeBus` is not yet wired. */
export const globalUiChangeBus=new UiChangeBus()

export function resolveUiChangeBus(ctx?:{get?:(name:string)=>unknown;cluskitUi?:{changeBus?:UiChangeBus}}):UiChangeBus{
 const fromProp=ctx?.cluskitUi?.changeBus
 if(fromProp)return fromProp
 const fromGet=(typeof ctx?.get==='function'?ctx.get('cluskitUi'):undefined) as {changeBus?:UiChangeBus}|undefined
 return fromGet?.changeBus??globalUiChangeBus
}
