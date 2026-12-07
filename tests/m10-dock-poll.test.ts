import {afterEach,describe,expect,it,vi} from 'vitest'
import {startDockPoll,pollProfiles,type PollReading} from '../packages/plugin-ops-ui/client/dock-poll.ts'
const receipts:Array<()=>void>=[]
afterEach(()=>{while(receipts.length)receipts.pop()!();vi.useRealTimers()})
const deferred=<T>()=>{let resolve!:(x:T)=>void;let reject!:(e:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b});return {resolve,reject,promise}}
describe('M10 single-flight DockKit reconciliation',()=>{
 it('a silent HPL solver is still a healthy control plane even after ten minutes',async()=>{
  vi.useFakeTimers({now:1_800_000_000_000})
  const owner=new AbortController();receipts.push(()=>owner.abort())
  const lastProgress=Date.now()-610_000, seen:PollReading<{lastProgress:number;state:string}>[]=[]
  const read=vi.fn(async()=>({lastProgress,state:'remote_running'}))
  startDockPoll({profile:'heavy',signal:owner.signal,read,progressAt:v=>v.lastProgress,onChange:v=>seen.push(v)})
  await vi.advanceTimersByTimeAsync(pollProfiles.heavy.interval*3)
  expect(read).toHaveBeenCalledTimes(4)
  expect(seen.at(-1)).toMatchObject({contactLost:false,outputQuiet:true,fault:false,value:{state:'remote_running'}})
  owner.abort();expect(vi.getTimerCount()).toBe(0)
 })
 it.each(['fast','regular','heavy'] as const)('escalates only a genuinely continuous %s control-plane failure, then clears on receipt',async profile=>{
  vi.useFakeTimers({now:1_800_000_000_000})
  const owner=new AbortController();receipts.push(()=>owner.abort())
  const seen:PollReading<{progress:number}>[]=[]
  let reachable=true
  const read=vi.fn(async()=>{if(!reachable)throw Error('temporary unavailable');return {progress:Date.now()}})
  startDockPoll({profile,signal:owner.signal,read,progressAt:v=>v.progress,onChange:v=>seen.push(v)})
  await vi.advanceTimersByTimeAsync(0)
  reachable=false
  const p=pollProfiles[profile]
  await vi.advanceTimersByTimeAsync(p.interval+p.contact)
  expect(seen.at(-1)).toMatchObject({fault:true,contactLost:false})
  await vi.advanceTimersByTimeAsync(p.interval)
  expect(seen.at(-1)).toMatchObject({fault:true,contactLost:true,value:{progress:1_800_000_000_000}})
  reachable=true
  await vi.advanceTimersByTimeAsync(p.interval)
  expect(seen.at(-1)).toMatchObject({fault:false,contactLost:false})
 })
 it('never overlaps, immediately aborts old navigation, suppresses late results, and clears its timers',async()=>{
  vi.useFakeTimers()
  const first=deferred<number>(), second=deferred<number>(), owner=new AbortController(), next=new AbortController()
  receipts.push(()=>owner.abort(),()=>next.abort())
  const seen:PollReading<number>[]=[],other:PollReading<number>[]=[]
  const read=vi.fn((_signal:AbortSignal)=>first.promise)
  const a=startDockPoll({profile:'regular',signal:owner.signal,read,progressAt:()=>null,onChange:x=>seen.push(x)})
  a.refresh();a.refresh()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]![0].aborted).toBe(true)
  owner.abort()
  const b=startDockPoll({profile:'fast',signal:next.signal,read:(_signal)=>second.promise,progressAt:()=>null,onChange:x=>other.push(x)})
  expect(b.stop).toBeTypeOf('function')
  const snapshot=seen.length
  first.resolve(1);second.resolve(2)
  await vi.advanceTimersByTimeAsync(0)
  expect(seen).toHaveLength(snapshot)
  expect(other.at(-1)?.value).toBe(2)
  next.abort();expect(vi.getTimerCount()).toBe(0)
 })
})
