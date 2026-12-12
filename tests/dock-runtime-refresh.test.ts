import {expect,it,vi} from 'vitest'
import {runtimeDockCall} from '../packages/plugin-ops-ui/client/dock-runtime-call.ts'
import type {RuntimeCall} from '../packages/plugin-ops-ui/client/runtime-task.tsx'

// Node24 supplies this standard API; the application's browser TS lib remains ES2022.
const deferred=<T>()=>(Promise as PromiseConstructor&{withResolvers<U>():{promise:Promise<U>;resolve:(value:U)=>void;reject:(reason:unknown)=>void}}).withResolvers<T>()

it('keeps runtime and action-state read polling from invalidating its own enclosing overview',async()=>{
 const refresh=vi.fn(),pending=vi.fn(),read=vi.fn(async()=>({controlRevision:2})),call=runtimeDockCall(read as RuntimeCall,refresh,pending)
 await call('runtimeTask',{sessionId:'owner',taskId:'task'})
 await call('previewRuntimeChildWait',{sessionId:'owner',taskId:'task'})
 await call('runtimeChildReconfirmation',{sessionId:'owner',taskId:'task'})
 await call('assistantActions',{sessionId:'owner',taskId:'task'})
 expect(refresh).not.toHaveBeenCalled();expect(pending).not.toHaveBeenCalled()
})
it('invalidates after a lost write response and keeps control writes pending until that outcome',async()=>{
 const result=deferred<unknown>(),refresh=vi.fn(),pending=vi.fn(),call=runtimeDockCall((()=>result.promise) as RuntimeCall,refresh,pending)
 const request=call('adoptActionWork',{sessionId:'owner',taskId:'task',expectedControlRevision:1})
 expect(pending.mock.calls).toEqual([[1]]);expect(refresh).not.toHaveBeenCalled()
 result.reject(Error('response lost after SQL commit'))
 await expect(request).rejects.toThrow('response lost')
 expect(refresh).toHaveBeenCalledOnce();expect(pending.mock.calls).toEqual([[1],[-1]])
})
it('does not refresh a closed navigation scope from a late aborted owner call',async()=>{
 const result=deferred<unknown>(),owner=new AbortController(),refresh=vi.fn(),pending=vi.fn(),call=runtimeDockCall((()=>result.promise) as RuntimeCall,refresh,pending)
 const request=call('adoptActionWork',{sessionId:'old-display',taskId:'old-task'},owner.signal)
 owner.abort();result.resolve({contractRevision:2})
 await request
 expect(refresh).not.toHaveBeenCalled();expect(pending.mock.calls).toEqual([[1],[-1]])
})
