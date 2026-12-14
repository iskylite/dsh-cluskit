import {expect,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../../packages/plugin-ops-ui/client/model.ts'

const req=createRequire(import.meta.url)
export async function exerciseChildPanel(rpc:(method:string,request:object)=>Promise<any>,target:{sessionId:string;taskId:string},proof:any,phase:'park'|'resume'='resume'){
 // Resolve the locked host's DOM dependency without adding a browser or
 // importing a second copy of React. This checks node identity, not OS focus.
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({window:win,document:win.document,Element:win.Element,HTMLButtonElement:win.HTMLButtonElement,MutationObserver:class{observe(){} disconnect(){}},HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
 const react='../../packages/plugin-ops-ui/node_modules/react/index.js',dom='../../packages/plugin-ops-ui/node_modules/react-dom/client.js'
 const {createElement,act}=await import(react),{createRoot}=await import(dom)
 // Typert's host entry is empty. Use the actual pinned client exports.
 const factory=new Map(),host=createRequire(req.resolve('../../packages/plugin-ops-ui/package.json'))
 win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
 const path='../../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
 await import(path)
 const modules=new Map()
 const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
 vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
 const {DockMatterPage}=await import('../../packages/plugin-ops-ui/client/dock-pages.tsx')
 const page=win.document,root=createRoot(page.getElementById('root'))
 const data=await rpc('state',{sessionId:target.sessionId})
 const store=new AssistantStore(async()=>structuredClone(data))
 store.select(target.sessionId);await Promise.resolve()
 const overview=await rpc('dockOverview',target),task=await rpc('runtimeTask',target)
 const child=phase==='park'?await rpc('runtimeTask',{sessionId:target.sessionId,taskId:proof.dependsOnTaskId}):null
 const children:object[]=[]
 const writes:{requestKey:string}[]=[],reads:object[]=[]
 let finish:(value:any)=>void=()=>{},fail:(reason:Error)=>void=()=>{},lastSignal:AbortSignal|undefined,current=proof
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
  call:async(route:string,q:any,signal:AbortSignal)=>{
   if(route==='cluskit.ui/dockOverview')return overview
   if(route==='cluskit.ui/runtimeTask'){
    if(q.taskId===target.taskId)return structuredClone(task)
    children.push(q);return structuredClone(child)
   }
   if(route==='cluskit.ui/previewRuntimeChildWait'){reads.push(q);return structuredClone(current)}
   if(route==='cluskit.ui/runtimeChildReconfirmation'){reads.push(q);return structuredClone(current)}
   if(route==='cluskit.ui/assistantActions')return new Promise(()=>{})
   if(route!==(phase==='park'?'cluskit.ui/parkRuntimeChildWait':'cluskit.ui/reconfirmRuntimeChildWait'))throw Error('unexpected method: '+route)
   writes.push(q);lastSignal=signal
   return new Promise((resolve,reject)=>{finish=resolve;fail=reject})
  }}
 const button=(label:string)=>Array.from(page.querySelectorAll('button')).find((x:any)=>x.textContent===label) as HTMLElement
 const open=()=>button('复核子任务成果'),confirm=()=>button('确认继续父任务')
 const click=async(el:HTMLElement)=>{expect(el,page.body.textContent).toBeDefined();await act(async()=>el.click())}
 const refresh=async()=>act(async()=>store.refresh())
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  if(phase==='park'){
   const choose=async(label:string,contains:string)=>{
    await click(button(label))
    const options=Array.from(page.querySelectorAll('.cluskit-dsh-select-option')) as HTMLElement[]
    const option=label==='选择子任务'?options.find(el=>el.title==='离线原话调查 · 2 · #'+contains):options.find(el=>el.textContent?.includes(contains))
    if(label==='选择子任务')expect(option?.textContent).toBe('离线原话调查 · 2')
    await click(option!)
   }
   const select=async()=>{
    await choose('选择子任务',proof.dependsOnTaskId)
    await choose('选择执行记录',proof.expectedChildRunId)
   }
   await choose('选择答复','等待')
   await click(button('等待子任务验收'))
   expect(children).toHaveLength(0);expect(reads).toHaveLength(0)
   expect(button('提交答复')).toBeUndefined()
   await choose('选择子任务',proof.dependsOnTaskId)
   expect(children).toEqual([{sessionId:target.sessionId,taskId:proof.dependsOnTaskId,limit:20}])
   expect(reads).toHaveLength(0)
   await choose('选择执行记录',proof.expectedChildRunId)
   expect(reads).toEqual([{...target,questionId:proof.questionId,dependsOnTaskId:proof.dependsOnTaskId,expectedChildRunId:proof.expectedChildRunId}])
   expect(await rpc('previewRuntimeChildWait',reads[0]!)).toEqual(proof)
   await click(button('核对答复和依赖'))
   expect(page.querySelector('[role=dialog]')?.textContent).toContain(proof.expectedChildRunId)
   await click(button('取消'));expect(writes).toHaveLength(0)
   await click(button('核对答复和依赖'))
   data.bindingRevision++;await refresh()
   expect(button('确认答复并等待')).toBeUndefined()
   data.bindingRevision--;await refresh()
   expect(button('核对答复和依赖')).toBeUndefined()
   for(const delta of [{expectedFence:-1},{expectedChildRunId:'wrong'},{expectedGeneration:-1},{requiredContractHash:'wrong'},{answer:'forged'}]){
    current={...proof,...delta};await select()
    expect(button('核对答复和依赖')).toBeUndefined()
    await click(button('返回普通答复'));await click(button('等待子任务验收'))
   }
   current=proof;await select()
   await click(button('核对答复和依赖'))
   const twice=button('确认答复并等待')
   await act(async()=>{twice.click();twice.click()})
   expect(writes).toHaveLength(1)
   expect(writes[0]).toEqual({...proof,answer:'等待',requestKey:expect.any(String)})
   const late=finish
   data.recovery.generation++;await refresh()
   expect(lastSignal?.aborted).toBe(true)
   data.recovery.generation--;await refresh()
   await act(async()=>late({questionId:proof.questionId,successorRunId:null,duplicate:false}))
   expect(page.body.textContent).not.toContain('答复已保存')
   expect(button('核对答复和依赖')).toBeUndefined()
   await select();await click(button('核对答复和依赖'));await click(button('确认答复并等待'))
   expect(writes[1]).toEqual(writes[0])
   const result=await rpc('parkRuntimeChildWait',writes[1]!)
   await act(async()=>fail(Error('lost private ack')))
   await click(button('核对答复和依赖'));await click(button('确认答复并等待'))
   expect(writes[2]).toEqual(writes[0])
   const replay=await rpc('parkRuntimeChildWait',writes[2]!)
   expect(replay).toEqual({...result,duplicate:true})
   await act(async()=>finish(replay))
   return {result,request:writes[0]!}
  }
  expect(page.body.textContent).toContain(proof.expectedReportSha256)
  expect(reads).toEqual([target])
  await click(open())
  expect(page.querySelector('[role=dialog]')?.textContent).toContain(proof.reportId)
  await click(button('取消'));expect(writes).toHaveLength(0)
  await click(open())
  data.bindingRevision++;await refresh()
  expect(confirm()).toBeUndefined();expect(open()).toBeUndefined()
  data.bindingRevision--;await refresh()
  for(const delta of [{taskId:'other'},{dependsOnTaskId:'other'},{expectedControlRevision:1},{expectedBindingRevision:2},
    {expectedGeneration:2},{expectedReportSha256:'bad'},{waitId:'wrong'},{requestKey:'injected'}]){
   current={...proof,...delta};await refresh()
   expect(open()).toBeUndefined()
  }
  current=proof;await refresh()
  await click(open());const twice=confirm()
  await act(async()=>{twice.click();twice.click()})
  expect(writes).toHaveLength(1)
  await act(async()=>fail(Error('lost private ack')))
  expect(page.body.textContent).not.toContain('lost private ack')
  expect(writes).toHaveLength(1)
  await click(open());await click(confirm())
  expect(writes[1]).toEqual(writes[0])
  const late=finish
  data.recovery.generation++;await refresh()
  expect(lastSignal?.aborted).toBe(true);expect(open()).toBeUndefined()
  data.recovery.generation--;await refresh()
  await act(async()=>late({successorRunId:'late',duplicate:false}))
  expect(open()).toBeDefined();expect(writes).toHaveLength(2)
  await click(open());await click(confirm())
  expect(writes).toHaveLength(3)
  expect(writes[2]).toEqual(writes[0])
  expect(writes[2]).toEqual({...proof,requestKey:expect.any(String)})
  const result=await rpc('reconfirmRuntimeChildWait',writes[2]!)
  current=null
  await act(async()=>finish(result))
  expect(open()).toBeUndefined()
  return {result,request:writes[2]!}
 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
}
