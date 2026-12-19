import {afterAll,beforeAll,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'

const req=createRequire(import.meta.url)
// The same pinned-DSH harness as the incident projection tests.
async function setup(){
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
 const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
 const {createElement,act}=await import(react),{createRoot}=await import(dom)
 const factory=new Map(),host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
 win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
 const path='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
 await import(path)
 const modules=new Map()
 const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
 vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
 const {DockMatterPage}=await import('../packages/plugin-ops-ui/client/dock-pages.tsx')
 return {win,act,createRoot,createElement,DockMatterPage}
}
let ui:Awaited<ReturnType<typeof setup>>
beforeAll(async()=>{ui=await setup()})
afterAll(()=>{vi.unstubAllGlobals()})

it('shows the recorded inspection, receipt reference and call input in the task panel',async()=>{
 const {win,act,createRoot,createElement,DockMatterPage}=ui
 const page=win.document,root=createRoot(page.getElementById('root')),target={sessionId:'s',taskId:'t'}
 const task={id:'t',kind:'general',title:'POD 健康巡检',status:'waiting_user',reason:'input_required',accepted:false,
  revision:1,controlRevision:1,controlIntent:'run',scope:'pod',createdAt:1_700_000_000_000}
 const store=new AssistantStore(async()=>structuredClone({
  assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},
  items:[{id:'t',title:'POD 健康巡检',status:'waiting_user',reason:'input_required',revision:1,controlRevision:1,controlIntent:'run',children:[],accepted:false}],
  pendingCount:0,policy:{}} as never))
 store.select('s');await Promise.resolve()
 const inspection={checkedAt:1_700_000_060_000,verified:1,total:2,summary:'1 台检查正常，1 台未收到节点回执。',
  receiptRef:'NHC-2042-01',readOnly:true,inputSummary:'只读 · 2 台',
  nodes:[{ref:'192.0.2.1',label:'192.0.2.1',health:'healthy' as const,status:'已核实'},
   {ref:'192.0.2.2',label:'192.0.2.2',health:'unknown' as const,status:'结果未知'}]}
 const locateActivity=vi.fn()
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,locateActivity,
  call:async(route:string)=>{
   if(route==='cluskit.ui/dockOverview')return {task,
    execution:{trigger:'schedule' as const,triggerLabel:'定时触发 · POD 健康巡检',basisLabel:'定时计划 · 第 3 版',scopeLabel:'POD2 / p2c5、p2c6、p2c7'},
    inspection,recoveryGeneration:1}
   if(route==='cluskit.ui/dockReceipts')return {receipts:[],assets:[]}
   if(route==='cluskit.ui/runtimeTask'||route==='cluskit.ui/workerProjection')return null
   throw Error(route)
  }}
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  const text=page.body.textContent
  expect(text).toContain('节点健康检查汇总')
  expect(text).toContain('1 / 2 台已核实')
  expect(text).toContain('1 台检查正常，1 台未收到节点回执。')
  expect(text).toContain('192.0.2.1')
  expect(text).toContain('192.0.2.2')
  expect(text).toContain('结果未知')
  const receiptToggle=Array.from(page.querySelectorAll('[data-disclosure-row]') as unknown as ArrayLike<HTMLButtonElement>).find(node=>node.textContent?.includes('检查回执与调用摘要'))
  expect(receiptToggle).toBeTruthy()
  await act(async()=>receiptToggle!.click())
  expect(page.body.textContent).toContain('仅限只读')
  expect(page.body.textContent).toContain('只读 · 2 台')
  expect(page.body.textContent).toContain('NHC-2042-01')
  const techToggle=Array.from(page.querySelectorAll('[data-disclosure-row]') as unknown as ArrayLike<HTMLButtonElement>).find(node=>node.textContent?.includes('技术信息与历史审计'))
  expect(techToggle).toBeTruthy()
  await act(async()=>techToggle!.click())
  expect(page.body.textContent).toContain('定时触发 · POD 健康巡检')
  const locate=Array.from(page.querySelectorAll('button') as unknown as ArrayLike<HTMLButtonElement>).find(node=>node.textContent?.includes('在全局轨迹中查看全部')) as HTMLButtonElement|undefined
  expect(locate).toBeTruthy()
  await act(async()=>locate!.click())
  expect(locateActivity).toHaveBeenCalledOnce()
 }finally{await act(async()=>root.unmount());store.close()}
})
