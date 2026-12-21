export type UiChangeDomain='discovery'|'configuration'|'benchmark'|'delivery'|'incident'|'general'|'all'

export interface UiChangeEvent {
 seq:number
 domains:UiChangeDomain[]
 taskIds:string[]
 sessionIds:string[]
 at:number
}

/**
 * Lightweight backend change notification bus.
 * Every domain command emits an event upon durable commit; UiState exposes `uiChangeSeq`
 * so all frontend panels (chat cards, right dock, ledger, topology, charts, settings)
 * automatically refresh without needing a heavy WebSocket/SSE protocol.
 */
export class UiChangeBus {
 private currentSeq=0
 private readonly history:UiChangeEvent[]=[]
 private readonly maxHistory=100
 private readonly listeners=new Set<(event:UiChangeEvent)=>void>()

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
