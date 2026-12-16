import {expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'
const req=createRequire(import.meta.url)
it('shows only the current NHC check and distinguishes an observation from an investigation',async()=>{
 // Resolve the locked host's DOM dependency without adding a browser or
 // importing a second copy of React. This checks node identity, not OS focus.
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
 vi.stubGlobal('HTMLButtonElement',win.HTMLButtonElement)
 vi.stubGlobal('Element',win.Element)
 vi.stubGlobal('MutationObserver',class{observe(){}disconnect(){}})
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 win.HTMLElement.prototype.getBoundingClientRect=()=>({top:0,left:0,right:250,bottom:20,width:250,height:20})
 const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
 const {createElement,act}=await import(react),{createRoot}=await import(dom)
 // Typert's host entry is empty. Use the actual pinned client exports.
 const factory=new Map(),host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
 win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
 const path='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
 await import(path)
 const modules=new Map()
 const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
 vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
 const {DockMatterPage}=await import('../packages/plugin-ops-ui/client/dock-pages.tsx')
 const root=createRoot(win.document.getElementById('root')),target={sessionId:'s',taskId:'t'}

 const task={id:'t',status:'running',title:'本地成果',revision:1,controlRevision:1,controlIntent:'run',children:[],accepted:false}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 const store=new AssistantStore(async()=>structuredClone(data as never))
 store.select('s');await Promise.resolve()
 let current='node-A',mode='ok',resolve!:(v:unknown)=>void,late:any
 const keys:string[]=[]
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,refreshScope:async()=>{},
  call:vi.fn(async(route:string,q:any)=>{
   if(route==='cluskit.ui/dockOverview')return {task,recoveryGeneration:1,asset:{ref:current,kind:'node',name:'本机'},benchmark:{targetRef:current}}
   if(route==='cluskit.ui/dockCoverage')return {coverage:null}
   if(route==='cluskit.ui/runtimeTask')return null
   if(route==='cluskit.health/list')return {rules:[],episodes:[{episodeId:'obs',targetRef:current,state:'active',firstSampleAt:1,taskId:null,incidentId:null}]}
   if(route!=='cluskit.pod/runNhc')throw Error(route)
   keys.push(q.requestKey)
   const at=Date.now(),result={targetRef:q.targetRef,requestKey:q.requestKey,evidenceId:'proof',health:'healthy',checkedAt:at,expiresAt:at+300000}
   if(mode==='expired')return {...result,checkedAt:at-300001,expiresAt:at-1}
   if(mode==='lost')throw Error('lost')
   if(mode==='late'){late=result;return new Promise(done=>{resolve=done})}
   if(mode==='wrong')return {...result,targetRef:'node-B'}
   if(mode==='other')return {...result,requestKey:'other'}
   return mode==='ok'?result:{...result,health:mode}
  })}
 const page=win.document
 const el=(selector:string,label:string)=>Array.from(page.querySelectorAll(selector)).find((x:any)=>x.textContent.trim()===label) as HTMLButtonElement
 const click=async(node:HTMLElement)=>{expect(node).toBeTruthy();await act(async()=>node.click())}
 const run=()=>click(el('button','重跑独立健康复检'))
 const status=()=>el('dt','本次独立复检')?.nextElementSibling?.textContent
 const change=async(node:string)=>{current=node;task.revision++;await act(async()=>store.refresh())}
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  await click(el('[role=tab]','双覆盖与交付'))
  await run()
  expect(status()).toBe('健康')
  expect(el('dt','复检对象').nextElementSibling?.textContent).toBe('node-A')
  expect(el('dt','复检证据有效至').nextElementSibling?.textContent).toBeTruthy()
  for(const bad of ['lost','wrong','other']){
   mode=bad;await run();expect(status()).toBe('当前未取得新复检证据')
  }
  expect(keys[1]).not.toBe(keys[0])
  expect(new Set(keys.slice(1)).size).toBe(1)
  mode='unhealthy';await run();expect(status()).toBe('异常')
  mode='unknown';await run();expect(status()).toBe('未知')
  mode='expired';await run();expect(status()).toBe('复检证据已过期')
  mode='late';await run();await change('node-B');await change('node-A')
  await act(async()=>resolve(late))
  expect(status()).toBe('当前未取得新复检证据')
  await click(el('button','配置健康监控规则'))
  await click(el('[data-disclosure-row]','异常与恢复记录'))
  expect(page.body.textContent).toContain('异常观察中')
  expect(page.body.textContent).not.toContain('异常调查中')
 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
})

it('exposes HealthMonitor from admitted asset detail in DockTopologyPage and refreshes discovery plans on event',async()=>{
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
 vi.stubGlobal('HTMLButtonElement',win.HTMLButtonElement)
 vi.stubGlobal('Element',win.Element)
 vi.stubGlobal('MutationObserver',class{observe(){}disconnect(){}})
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 win.HTMLElement.prototype.getBoundingClientRect=()=>({top:0,left:0,right:250,bottom:20,width:250,height:20})
 const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
 const {createElement,act}=await import(react),{createRoot}=await import(dom)
 const factory=new Map(),host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
 win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
 const primitivesPath='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
 await import(primitivesPath)
 const modules=new Map()
 const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
 vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
 const {DockTopologyPage}=await import('../packages/plugin-ops-ui/client/dock-pages.tsx')
 const root=createRoot(win.document.getElementById('root'))
 const task={id:'t',status:'running',title:'拓扑',revision:1,controlRevision:1,controlIntent:'run',children:[],accepted:false}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 const store=new AssistantStore(async()=>structuredClone(data as never))
 store.select('s');await Promise.resolve()
 let plansCalls=0
 const call=vi.fn(async(route:string)=>{
  if(route==='cluskit.ui/dockTopology')return {topologyRevision:1,recoveryGeneration:1,summary:{total_assets:1,total_nodes:1,topology_unknown_nodes:0,unknown_health_nodes:0,states:{pending_debug:1},kinds:{node:1},health_percent:null},items:[{objectRef:'node:a',displayName:'p2c0',kind:'node',lifecycleState:'pending_debug',health:'unknown',healthSampledAt:null,revision:1,topology_unknown:false}],nextCursor:null,activeHolds:[],links:[],anomalies:[],health_basis:'latest_recorded_observation'}
  if(route==='cluskit.ui/dockOverview')return {task,recoveryGeneration:1}
  if(route==='cluskit.ledger/listDiscoveryPlans'){plansCalls++;return plansCalls===1?[]:[{planId:'p1',name:'newly-saved-plan',sourceKind:'inband_ssh',connectionId:'c1',scope:{targets:['p2c0']},revision:1,cronExpr:'0 3 * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',enabled:false}]}
  if(route==='cluskit.ledger/assetDetail')return {asset:{health_sampled_at:null},aliases:[],observations:[],history:[]}
  if(route==='cluskit.health/list')return {rules:[],episodes:[{episodeId:'ep1',targetRef:'node:a',state:'active',firstSampleAt:1,taskId:null,incidentId:null}]}
  throw Error(route)
 })
 const b={target:{sessionId:'s',taskId:'t'},assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,refreshScope:async()=>{},call,open:()=>{},reference:()=>{},locate:()=>{}}
 const page=win.document
 const el=(selector:string,label:string)=>Array.from(page.querySelectorAll(selector)).find((x:any)=>x.textContent.trim()===label) as HTMLButtonElement
 try{
  await act(async()=>root.render(createElement(DockTopologyPage,{b})))
  expect(page.body.textContent).toContain('没有已登记的定时发现计划')
  await act(async()=>{win.dispatchEvent(new win.Event('cluskit:discovery-plans-changed'))})
  expect(page.body.textContent).toContain('newly-saved-plan')
  await act(async()=>el('button','查看详情').click())
  await act(async()=>el('button','配置健康监控规则').click())
  expect(page.body.textContent).toContain('p2c0 · 定时观察未启用')
 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
})
