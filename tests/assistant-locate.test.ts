import {expect,it} from 'vitest'
import {consumeActivityLocate,readActivityLocate,requestActivityLocate,subscribeActivityLocate} from '../packages/plugin-ops-ui/client/assistant-locate.ts'

// One explicit locate request per Session. A consumer clears only the request
// it actually observed, so a newer request typed meanwhile is never dropped.
it('keeps one pending locate per session and clears only the observed request',()=>{
 let calls=0
 const off=subscribeActivityLocate(()=>{calls++})
 try{
  expect(readActivityLocate('A')).toBeUndefined()
  requestActivityLocate('A',{taskId:'T1'})
  const first=readActivityLocate('A')!
  expect(first.focus).toEqual({taskId:'T1'})
  expect(calls).toBe(1)
  expect(readActivityLocate('B')).toBeUndefined()
  requestActivityLocate('A',{taskId:'T1',eventId:'E1'})
  const second=readActivityLocate('A')!
  expect(second.focus).toEqual({taskId:'T1',eventId:'E1'})
  expect(second.serial).toBeGreaterThan(first.serial)
  expect(calls).toBe(2)
  // A stale consumer must not clear the newer request.
  consumeActivityLocate('A',first.serial)
  expect(readActivityLocate('A')).toEqual(second)
  expect(calls).toBe(2)
  consumeActivityLocate('A',second.serial)
  expect(readActivityLocate('A')).toBeUndefined()
  expect(calls).toBe(3)
 }finally{off()}
})
