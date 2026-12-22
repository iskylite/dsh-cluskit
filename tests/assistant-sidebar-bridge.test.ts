import {describe,expect,it,vi} from 'vitest'
import {bridgeAssistantSidebarRight} from '../packages/plugin-ops-ui/client/assistant-panel.tsx'

class MockSidebarRightController {
 readonly mounted:{getSnapshot:()=>string|undefined}
 readonly calls:Array<{method:string;args:unknown[]}>=[]

 constructor(mounted:()=>string|undefined){
  this.mounted={getSnapshot:mounted}
 }

 openResource(address:string,options?:object){
  this.calls.push({method:'openResource',args:[address,options]})
  if(this.mounted.getSnapshot()===undefined){
   throw new Error('sidebarRight: no session surface is mounted')
  }
 }

 openTab(kind:string,options?:object){
  this.calls.push({method:'openTab',args:[kind,options]})
  if(this.mounted.getSnapshot()===undefined){
   throw new Error('sidebarRight: no session surface is mounted')
  }
 }

 close(tabId:string){
  this.calls.push({method:'close',args:[tabId]})
  if(this.mounted.getSnapshot()===undefined){
   throw new Error('sidebarRight: no session surface is mounted')
  }
 }

 openResourceIn(sessionId:string,address:string,options?:object){
  this.calls.push({method:'openResourceIn',args:[sessionId,address,options]})
 }

 openTabIn(sessionId:string,kind:string,options?:object){
  this.calls.push({method:'openTabIn',args:[sessionId,kind,options]})
 }

 closeIn(sessionId:string,tabId:string){
  this.calls.push({method:'closeIn',args:[sessionId,tabId]})
 }
}

describe('bridgeAssistantSidebarRight',()=>{
 it('routes openResource, openTab, and close to *In when mounted is undefined and assistant is active',()=>{
  const controller=new MockSidebarRightController(()=>undefined)
  const dispose=bridgeAssistantSidebarRight(controller as never,(()=>'assistant-1') as never)

  try{
   controller.openResource('dsh-resource://file/session/cluskit-worker-1/test.txt',{params:{line:12}} as never)
   controller.openTab('browser',{params:{url:'https://example.com'}} as never)
   controller.close('tab-1' as never)

   expect(controller.calls).toEqual([
    {method:'openResourceIn',args:['assistant-1','dsh-resource://file/session/cluskit-worker-1/test.txt',{params:{line:12}}]},
    {method:'openTabIn',args:['assistant-1','browser',{params:{url:'https://example.com'}}]},
    {method:'closeIn',args:['assistant-1','tab-1']},
   ])
  }finally{
   dispose()
  }
 })

 it('delegates to original prototype methods when a workspace session is mounted',()=>{
  const controller=new MockSidebarRightController(()=>'ws-1')
  const dispose=bridgeAssistantSidebarRight(controller as never,(()=>'assistant-1') as never)

  try{
   controller.openResource('dsh-resource://file/session/ws-1/a.txt',{params:{line:3}} as never)
   controller.openTab('files',{params:{}} as never)
   controller.close('tab-2' as never)

   expect(controller.calls).toEqual([
    {method:'openResource',args:['dsh-resource://file/session/ws-1/a.txt',{params:{line:3}}]},
    {method:'openTab',args:['files',{params:{}}]},
    {method:'close',args:['tab-2']},
   ])
  }finally{
   dispose()
  }
 })

 it('delegates to original methods and throws when both mounted and assistant session are undefined',()=>{
  const controller=new MockSidebarRightController(()=>undefined)
  const dispose=bridgeAssistantSidebarRight(controller as never,()=>undefined)

  try{
   expect(()=>controller.openResource('dsh-resource://file/session/s1/a.txt')).toThrow('sidebarRight: no session surface is mounted')
   expect(()=>controller.openTab('files')).toThrow('sidebarRight: no session surface is mounted')
   expect(()=>controller.close('tab-3' as never)).toThrow('sidebarRight: no session surface is mounted')
   expect(controller.calls.map(c=>c.method)).toEqual(['openResource','openTab','close'])
  }finally{
   dispose()
  }
 })

 it('removes own overrides on dispose and restores prototype behavior',()=>{
  const controller=new MockSidebarRightController(()=>undefined)
  const dispose=bridgeAssistantSidebarRight(controller as never,(()=>'assistant-1') as never)

  expect(Object.prototype.hasOwnProperty.call(controller,'openResource')).toBe(true)
  expect(Object.prototype.hasOwnProperty.call(controller,'openTab')).toBe(true)
  expect(Object.prototype.hasOwnProperty.call(controller,'close')).toBe(true)

  dispose()

  expect(Object.prototype.hasOwnProperty.call(controller,'openResource')).toBe(false)
  expect(Object.prototype.hasOwnProperty.call(controller,'openTab')).toBe(false)
  expect(Object.prototype.hasOwnProperty.call(controller,'close')).toBe(false)
  expect(()=>controller.openResource('dsh-resource://file/session/cluskit-worker-1/test.txt')).toThrow('sidebarRight: no session surface is mounted')
  expect(controller.calls).toEqual([
   {method:'openResource',args:['dsh-resource://file/session/cluskit-worker-1/test.txt',undefined]},
  ])
 })

 it('restores pre-existing own descriptors on dispose',()=>{
  const orig=vi.fn()
  const sidebar={
   mounted:{getSnapshot:()=>undefined},
   openResource:orig,
   openTab:vi.fn(),
   close:vi.fn(),
   openResourceIn:vi.fn(),
   openTabIn:vi.fn(),
   closeIn:vi.fn(),
  }
  const dispose=bridgeAssistantSidebarRight(sidebar as never,(()=>'assistant-1') as never)
  sidebar.openResource('dsh-resource://file/session/w/a.txt')
  expect(sidebar.openResourceIn).toHaveBeenCalledWith('assistant-1','dsh-resource://file/session/w/a.txt',undefined)
  expect(orig).not.toHaveBeenCalled()

  dispose()
  expect(sidebar.openResource).toBe(orig)
 })
})
