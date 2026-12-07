export type DockPollClass='fast'|'regular'|'heavy'
export const pollProfiles={
 fast:{interval:3500,deadline:12_000,contact:15_000,quiet:60_000},
 regular:{interval:5000,deadline:12_000,contact:30_000,quiet:180_000},
 heavy:{interval:10_000,deadline:20_000,contact:60_000,quiet:600_000},
} as const
export interface PollReading<T>{
 readonly value:T|null
 readonly fetching:boolean
 readonly fault:boolean
 readonly contactLost:boolean
 readonly outputQuiet:boolean
 readonly lastReadAt:number|null
}
interface Options<T>{
 profile:DockPollClass
 signal:AbortSignal
 read:(signal:AbortSignal)=>Promise<T>
 progressAt:(value:T)=>number|null
 onChange:(state:PollReading<T>)=>void
 now?:()=>number
}
export const emptyPoll=<T>():PollReading<T>=>({value:null,fetching:false,fault:false,contactLost:false,outputQuiet:false,lastReadAt:null})
/** A version belongs to exactly one visible session, task, section and operation.
 * Never schedule from a pending request or handle a result from a discarded version.
 * A silent workload is informational only; it is not a failed read of the control plane. */
export function startDockPoll<T>({profile,signal,read,progressAt,onChange,now=Date.now}:Options<T>){
 const limit=pollProfiles[profile]
 let scheduled:ReturnType<typeof setTimeout>|undefined,requestTimer:ReturnType<typeof setTimeout>|undefined
 let controller:AbortController|undefined, stopped=false,failureSince:number|null=null,early=false
 let state=emptyPoll<T>()
 const publish=(update:Partial<PollReading<T>>)=>{
  if(stopped||signal.aborted)return
  state={...state,...update}
  const progress=state.value===null?null:progressAt(state.value)
  onChange(state={...state,contactLost:failureSince!==null&&now()-failureSince>limit.contact,
   outputQuiet:progress!==null&&now()-progress>limit.quiet})
 }
 const stop=()=>{
  if(stopped)return
  stopped=true;signal.removeEventListener('abort',stop)
  if(scheduled!==undefined)clearTimeout(scheduled)
  if(requestTimer!==undefined)clearTimeout(requestTimer)
  controller?.abort()
 }
 const tick=async()=>{
  if(stopped||signal.aborted||controller)return
  if(scheduled!==undefined){clearTimeout(scheduled);scheduled=undefined}
  const current=new AbortController()
  const started=now()
  controller=current
  // A stalled transport must actually settle before another request may start.
  requestTimer=setTimeout(()=>current.abort(new Error('dock_poll_deadline')),limit.deadline)
  publish({fetching:true})
  try{
   const value=await read(current.signal)
   if(stopped||signal.aborted)return
   current.signal.throwIfAborted()
   failureSince=null
   publish({value,lastReadAt:now(),fault:false,fetching:false})
  }catch{
   if(stopped||signal.aborted)return
   failureSince??=started
   publish({fault:true,fetching:false})
  }finally{
   if(requestTimer!==undefined){clearTimeout(requestTimer);requestTimer=undefined}
   controller=undefined
   if(!stopped&&!signal.aborted){
    const next=early?0:limit.interval
    early=false;scheduled=setTimeout(()=>{void tick()},next)
   }
  }
 }
 const refresh=()=>{if(stopped||signal.aborted)return;if(controller)early=true;else void tick()}
 if(!signal.aborted){signal.addEventListener('abort',stop,{once:true});void tick()}
 return {stop,refresh}
}
