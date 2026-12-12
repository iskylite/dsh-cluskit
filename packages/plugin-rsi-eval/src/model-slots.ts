type Lane='router'|'work'
type Waiter={signal:AbortSignal;resolve:(release:()=>void)=>void;reject:(error:unknown)=>void;abort:()=>void}

/** One cognitive host owns one pool shared by Router and Worker sends.
 * Waiting for a permit never reserves tokens or consumes a model request. */
export function createModelSlots(limit:()=>number){
 let active=0,next:Lane='router'
 const queues:Record<Lane,Waiter[]>={router:[],work:[]}
 const queued=()=>queues.router.length+queues.work.length
 const capacity=()=>{const n=limit();if(!Number.isSafeInteger(n)||n<1||n>64)throw Error('invalid_model_slot_limit');return n}
 function drain(){
  while(queued()&&active<capacity()){
   // After a work grant prefer interaction; after interaction give work a
   // turn. With both queues ready the kth FIFO waiter gets a slot within
   // 2*k grants, not a wall-clock deadline. Never preempt or hold a slot idle.
   const lane:Lane=queues[next].length?next:next==='router'?'work':'router'
   const item=queues[lane].shift()!
   item.signal.removeEventListener('abort',item.abort)
   if(item.signal.aborted){item.reject(item.signal.reason);continue}
   next=lane==='router'?'work':'router'
   active++
   let released=false
   item.resolve(()=>{if(released)return;released=true;active--;drain()})
  }
 }
 return {
  acquire(signal:AbortSignal,lane:Lane='work'):Promise<()=>void>{
   signal.throwIfAborted();capacity()
   const queue=queues[lane]
   return new Promise((resolve,reject)=>{
    const item={signal,resolve,reject,abort:()=>{const i=queue.indexOf(item);if(i>=0)queue.splice(i,1);reject(signal.reason)}}
    queue.push(item);signal.addEventListener('abort',item.abort,{once:true});drain()
   })
  },
  refreshCapacity:drain,
  state(){return {active,queued:queued(),limit:capacity()}},
 }
}
