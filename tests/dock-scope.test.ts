import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AssistantIdentity,OpsDatabase,TaskControl,type OpsStore} from '../packages/plugin-ops-store/src/index.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {Context} from '@deepseek-ai/cordis'
import {afterEach,expect,it,vi} from 'vitest'
import {installDock} from '../packages/plugin-ops-ui/client/dock.tsx'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'
import type {UiState} from '../packages/plugin-ops-ui/src/contract.ts'
import type {DockBase} from '../packages/plugin-ops-ui/client/dock-pages.tsx'

// Actual native tab registry & production navigation body. Record only the
// scoped props that would otherwise go into the four heavy child pages.
const capture=vi.hoisted(()=>({page:null as DockBase|null}))
vi.mock('../packages/plugin-ops-ui/client/dock-pages.tsx',()=>{
 const child=({b}:{b:DockBase})=>{capture.page=b;return 'mounted'}
 return {dockKinds:{'cluskit-matter-detail':'详情','cluskit-asset-topology':'拓扑','cluskit-perf-chart':'图表','cluskit-bench-revise':'修订'},
  DockMatterPage:child,DockTopologyPage:child,DockChartPage:child,DockRevisionPage:child,safeOutputPath:()=>true}
})
afterEach(()=>{vi.unstubAllGlobals();capture.page=null})
const target={sessionId:'assistant',taskId:'one'}
async function scene(read?:()=>UiState){
 const file='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
 const {SidebarRightTabRegistry}=await import(file)
 const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/server.node.js'
 const {createElement}=await import(react),{renderToStaticMarkup}=await import(dom)
 const host=new Context(),tabs=new SidebarRightTabRegistry(host)
 const state:UiState={assistantSessionId:target.sessionId,assistantId:'logical',bindingRevision:1,pendingCount:0,
  recovery:{quarantined:false,generation:1},policy:{} as never,items:[]}
 let available=true,current=target.sessionId
 const store=new AssistantStore(async()=>{if(!available)throw Error('offline');return read?.()??structuredClone(state)})
 const changed=new Set<()=>void>()
 const mounted={getSnapshot:()=>current,subscribe:(cb:()=>void)=>{changed.add(cb);return ()=>{changed.delete(cb)}}}
 const window=new EventTarget()
 vi.stubGlobal('window',window);vi.stubGlobal('document',{activeElement:null});vi.stubGlobal('HTMLElement',class{})
 const bodies=new Map<string,unknown>(),slots={inject:(_name:string,fn:()=>()=>void)=>fn(),register:({name,key}:{name:string;key:string},c:unknown)=>{
  if(name==='sidebar.right.pane.tab')bodies.set(key,c)
  return ()=>{bodies.delete(key)}
 }}
 let navigation:unknown
 const openTabIn=vi.fn((_:string,_k:string,q:{params:unknown})=>{navigation=structuredClone(q.params)})
 const rpc=vi.fn(async(_path:string,_route:string,_body:{args:{request:typeof target}}):Promise<{ok:boolean;value:unknown}>=>({ok:true,value:'rpc'})),openTab=vi.fn()
 host.provide('sidebarRight',{mounted,openTabIn})
 host.provide('sidebarRightTabs',tabs);host.provide('slots',slots);host.provide('connection',{rpc:{call:rpc}})
 store.select(target.sessionId);await Promise.resolve()
 await host.plugin({name:'test-dock',inject:['slots','connection','sidebarRightTabs','sidebarRight'],apply(ctx){installDock(ctx,store,vi.fn())}})
 const kind='cluskit-matter-detail'
 const open=(taskId=target.taskId)=>!window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{...target,taskId},cancelable:true}))
 const signal=new AbortController().signal
 const render=(params=navigation):string=>{
  capture.page=null
  const useTabInfo=()=>({tab:{id:'tab',visible:true,navigation:{params},signal,actions:{openTab}}})
  return renderToStaticMarkup(createElement(bodies.get(kind),{useTabInfo}))
 }
 const refresh=async(ok=true)=>{available=ok;store.refresh();await Promise.resolve();await Promise.resolve()}
 const mount=(id:string)=>{current=id;for(const c of changed)c()}
 const close=async()=>{store.close();await host.fiber.dispose()}
 return {params:()=>navigation as {intent:string},state,render,open,refresh,mount,rpc,openTab,close}
}
it.each(['rebind','generation','owner','disconnect','sessionABA','quarantine'])('invalidates open task detail on %s until explicit fresh navigation',async reason=>{
 const f=await scene()
 try{
  expect(f.open()).toBe(true)
  expect(f.render()).toContain('mounted')
  const page=capture.page!
  if(reason==='rebind')f.state.bindingRevision=2
  if(reason==='generation')f.state.recovery.generation++
  if(reason==='owner')f.state.assistantId='other'
  if(reason==='quarantine')f.state.recovery.quarantined=true
  if(reason==='sessionABA'){f.mount('other');f.mount(target.sessionId)}
  await f.refresh(reason!=='disconnect')
  expect.soft(f.render()).not.toContain('mounted')
  page.open('cluskit-perf-chart')
  expect.soft(f.openTab).not.toHaveBeenCalled()
  await expect.soft(page.call('cluskit.ui/dockOverview',page.target)).rejects.toThrow()
  expect.soft(f.rpc).not.toHaveBeenCalled()
  if(reason==='disconnect'){expect.soft(f.open()).toBe(false);await f.refresh()}
  expect.soft(f.render()).toContain('重新打开')
  expect(f.open()).toBe(true)
  expect(f.render()).toContain('mounted')
  expect(capture.page!.target).toEqual(target)
  expect(capture.page!.quarantined).toBe(reason==='quarantine')
 }finally{await f.close()}
})
it('drops an outstanding reply on disconnect, rejects restored or altered params and keeps unrelated navigation independent',async()=>{
 const f=await scene()
 try{
  expect(f.open()).toBe(true);expect(f.render()).toContain('mounted')
  const page=capture.page!,params=f.params()
  expect(Object.keys(params)).toEqual(['intent'])
  expect(f.render(target)).not.toContain('mounted')
  expect(f.render({...params,...target})).not.toContain('mounted')
  expect(f.open('two')).toBe(true)
  expect(f.render()).toContain('mounted')
  expect(capture.page!.target.taskId).toBe('two')
  expect(f.render(params)).toContain('mounted')
  page.open('cluskit-perf-chart')
  expect(f.openTab).toHaveBeenCalledWith('cluskit-perf-chart',{params})
  await f.refresh()
  await expect(page.call('cluskit.ui/dockOverview',page.target)).resolves.toBe('rpc')
  let deliver!:()=>void
  f.rpc.mockImplementationOnce(()=>new Promise(resolve=>{deliver=()=>resolve({ok:true,value:'stale'})}))
  const read=page.call('cluskit.ui/dockOverview',page.target)
  await f.refresh(false);await f.refresh()
  deliver()
  await expect(read).rejects.toThrow('dock_scope_changed')
  expect(f.rpc).toHaveBeenCalledTimes(2)
  expect(f.render(params)).toContain('重新打开')
 }finally{await f.close()}
})

it('keeps the same original SQLite task readable after an explicit reopen, without a followup or mutation',async()=>{
 const path=realpathSync(mkdtempSync(join(tmpdir(),'dsh-dock-scope-')))
 const db=new OpsDatabase(join(path,'ops.db'),true),tasks=new TaskControl(db)
 const ops:OpsStore={tasks,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:()=>db.getRuntimeState(),releaseQuarantine:()=>{throw Error('unexpected release')}}
 let f:Awaited<ReturnType<typeof scene>>|undefined
 try{
  const {sessionId}=target
  new AssistantIdentity(db).bind(sessionId)
  const id=tasks.createTask(sessionId,'保留原件','benchmark')
  const svc=new OpsUiService(ops),dock=new DockDataService(db)
  tasks.control(id,'stop',svc.state(sessionId).items![0]!.controlRevision,'historical read only')
  const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
  f=await scene(()=>svc.state(sessionId))
  f.rpc.mockImplementation(async(_path,route,{args:{request}})=>{
   expect(route).toBe('cluskit.ui/dockOverview')
   expect(request).toEqual({sessionId,taskId:id})
   return {ok:true,value:dock.overview(request)}
  })
  expect(f.open(id)).toBe(true);expect(f.render()).toContain('mounted')
  const before=capture.page!,nav=f.params()
  await expect(before.call('cluskit.ui/dockOverview',before.target)).resolves.toMatchObject({task:{id},recoveryGeneration:1})
  db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1,recovery_quarantine=1').run())
  const n=changes()
  await f.refresh()
  expect(f.render()).toContain('重新打开')
  await expect(before.call('cluskit.ui/dockOverview',before.target)).rejects.toThrow('dock_scope_changed')
  expect(f.open(id)).toBe(true);expect(f.params()).not.toEqual(nav)
  expect(f.render()).toContain('mounted')
  const after=capture.page!
  expect(after.quarantined).toBe(true);expect(after.canReference).toBe(false)
  await expect(after.call('cluskit.ui/dockOverview',after.target)).resolves.toMatchObject({task:{id},recoveryGeneration:2})
  expect(f.render(nav)).toContain('重新打开')
  expect(f.rpc).toHaveBeenCalledTimes(2);expect(changes()).toBe(n)
 }finally{await f?.close();db.close();rmSync(path,{recursive:true,force:true})}
})
