import {expect,it} from 'vitest'
import {createModelSlots} from '../packages/plugin-rsi-eval/src/model-slots.ts'

it.each([1,2,8])('T11: saturated pool %i alternates two FIFO lanes without leaving capacity idle',async n=>{
 const pool=createModelSlots(()=>n),signal=new AbortController().signal
 const active=await Promise.all(Array.from({length:n},()=>pool.acquire(signal)))
 const order:string[]=[],leases:(()=>void)[]=[]
 const submit=(lane:'work'|'router',i:number)=>pool.acquire(signal,lane).then(done=>{order.push(lane+i);leases.push(done)})
 const count=256,pending=Array.from({length:count},(_,i)=>submit('work',i))
 // A stream of interactive arrivals may pass each worker at most once
 // per grant to its own lane. Neither earlier work nor new input can starve.
 for(let i=0;i<count;i++)pending.push(submit('router',i))
 expect(pool.state()).toEqual({active:n,queued:count*2,limit:n})
 for(const done of active)done()
 for(let i=0;i<2*count;i++){
  await Promise.resolve()
  const remaining=2*count-i
  expect(pool.state()).toEqual({active:Math.min(remaining,n),queued:Math.max(remaining-n,0),limit:n})
  expect(order[i]).toBe((i%2?'work':'router')+Math.floor(i/2))
  leases[i]!();leases[i]!()
 }
 await Promise.all(pending)
 expect(pool.state()).toEqual({active:0,queued:0,limit:n})
})

it('T11: queued aborts preserve the next turn, active aborts cannot release and reduced capacity drains naturally',async()=>{
 let n=2
 const pool=createModelSlots(()=>n),cancel=new AbortController(),signal=new AbortController().signal
 const first=await pool.acquire(cancel.signal),second=await pool.acquire(signal)
 const timed=new AbortController(),reason=new DOMException('deadline','TimeoutError')
 const cancelled=pool.acquire(timed.signal,'router'),worker=pool.acquire(signal),router=pool.acquire(signal,'router')
 timed.abort(reason);cancel.abort()
 await expect(cancelled).rejects.toBe(reason)
 expect(()=>pool.acquire(timed.signal)).toThrow(reason)
 expect(pool.state()).toEqual({active:2,queued:2,limit:2})
 n=1;first();first()
 expect(pool.state()).toEqual({active:1,queued:2,limit:1})
 second()
 expect(await Promise.race([worker.then(()=>'work'),router.then(()=>'router')])).toBe('router')
 ;(await router)();(await worker)()
 expect(pool.state()).toEqual({active:0,queued:0,limit:1})
})

it('T11: continuous arrivals from both lanes cannot pass the oldest opposite waiter twice',async()=>{
 const pool=createModelSlots(()=>1),signal=new AbortController().signal
 let free=await pool.acquire(signal)
 const admitted:{lane:string;done:()=>void}[]=[]
 const enqueue=(lane:'work'|'router')=>pool.acquire(signal,lane).then(done=>{admitted.push({lane,done})})
 const pending=[enqueue('work'),enqueue('router')]
 for(let step=0;step<128;step++){
  free();await Promise.resolve()
  const expected=step%2?'work':'router'
  expect(admitted[step]?.lane).toBe(expected)
  free=admitted[step]!.done
  if(step<126)pending.push(enqueue(expected))
 }
 free();await Promise.all(pending)
 expect(pool.state()).toEqual({active:0,queued:0,limit:1})
})
