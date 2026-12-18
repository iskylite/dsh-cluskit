/** One explicit "locate this record in the trajectory" request, scoped by Session. */
export type ActivityFocus={taskId?:string;eventId?:string;inputId?:string;openTraceDetail?:boolean}
type Entry={focus:ActivityFocus;serial:number}
const pending=new Map<string,Entry>()
const listeners=new Set<()=>void>()
let serial=0
function notify(){for(const listener of [...listeners])listener()}
/**
 * Record a locate request before switching the conversation view. The request
 * carries no display text: the trajectory re-reads its own authorized records.
 */
export function requestActivityLocate(sessionId:string,focus:ActivityFocus){
 pending.set(sessionId,{focus,serial:++serial})
 notify()
}
export function readActivityLocate(sessionId:string){return pending.get(sessionId)}
/** Clear only the request this consumer observed; a newer request stays queued. */
export function consumeActivityLocate(sessionId:string,at:number){
 const entry=pending.get(sessionId)
 if(entry?.serial===at){pending.delete(sessionId);notify()}
}
export function subscribeActivityLocate(listener:()=>void){
 listeners.add(listener)
 return ()=>{listeners.delete(listener)}
}
