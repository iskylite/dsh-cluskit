import {afterAll,beforeAll,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'

const req=createRequire(import.meta.url)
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

function makeStore(task:object){
 const store=new AssistantStore(async()=>structuredClone({
  assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},
  items:[task],pendingCount:0,policy:{},
 } as never))
 return store
}

it('routes chat-delegated general task (scope=global + execution) to 3-tab general view with real data and no config/firmware',async()=>{
 const {win,act,createRoot,createElement,DockMatterPage}=ui
 const page=win.document,root=createRoot(page.getElementById('root')),target={sessionId:'s',taskId:'t-gen'}
 const task={id:'t-gen',kind:'general',title:'查询当前接入的 MCP 能力域',status:'active',reason:'running',accepted:false,
  revision:1,controlRevision:1,controlIntent:'run',scope:'global',createdAt:1_700_000_000_000}
 const item={...task,children:[]}
 const store=makeStore(item)
 store.select('s');await Promise.resolve()
 const sha256=createHash('sha256').update('mcp report').digest('hex')
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
  reference:vi.fn(),locate:vi.fn(),resume:vi.fn(()=>true),open:vi.fn(),openFiles:vi.fn(),refreshScope:async()=>{},
  call:async(route:string)=>{
   if(route==='cluskit.ui/dockOverview')return {
    task,execution:{trigger:'user' as const,triggerLabel:'对话委托',basisLabel:'任务约定 · 第 1 版',scopeLabel:'全局'},recoveryGeneration:1,
   }
   if(route==='cluskit.ui/dockReceipts')return {
    assets:[],receipts:[
     {id:'pub-1',at:20,kind:'publication',status:'applied',label:'MCP 能力清单',path:'outputs/mcp.md',sha256},
     {id:'acc-1',at:30,kind:'acceptance',status:'accepted',label:'成果验收',sha256},
    ],
   }
   if(route==='cluskit.ui/runtimeTask')return {task:{taskId:'t-gen',status:'active',revision:1,controlRevision:1,controlIntent:'run'},inputs:[],runs:[],questions:[],reports:[],waits:[],budget:{unknown:0}}
   throw Error(route)
  }}
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  const tabs=Array.from(page.querySelectorAll('[role=tab]')).map((n:any)=>n.textContent.trim())
  expect(tabs).toEqual(['概览与进展','产出与报告','审计与回执'])
  expect(page.querySelector('.cluskit-dock-general')).toBeTruthy()
  expect(page.body.textContent).toContain('对话委托')
  expect(page.body.textContent).toContain('任务约定 · 第 1 版')
  expect(page.body.textContent).toContain('在对话中引用续办')
  expect(page.body.textContent).not.toContain('配置与固件')
  await act(async()=>(page.querySelectorAll('[role=tab]')[1] as HTMLElement).click())
  expect(page.body.textContent).toContain('outputs/mcp.md')
  await act(async()=>(page.querySelectorAll('[role=tab]')[2] as HTMLElement).click())
  expect(page.body.textContent).toContain('验收记录')
  expect(page.body.textContent).toContain('已验收')
 }finally{await act(async()=>root.unmount());store.close()}
})

it.each([
 ['benchmark',{benchmark:{runId:'r1',targetRef:'node:1',profileId:'p',profileVersion:1,revision:1,dispatchPaused:false,steps:[]}},['概览与阶段','配置与固件','作业对账与锁','双覆盖与交付','回执与文件']],
 ['pod_delivery',{delivery:{id:'d1',podRef:'pod:1',stage:'pending',revision:1,acceptedAt:null,activatedAt:null}},['概览与阶段','作业对账与锁','双覆盖与交付','回执与文件']],
 ['incident',{incident:{id:'i1',targetRef:'node:1',stage:1,status:'open',revision:1,steps:[]}},['概览与阶段','回执与文件']],
 ['discovery',{discovery:{state:'review',planId:'p1'}},['概览与阶段','回执与文件']],
 ['general',{inspection:{checkedAt:100,verified:1,total:1,summary:'1 台正常',receiptRef:'NHC-1',readOnly:true,inputSummary:'只读 · 1 台',nodes:[]}},['概览与阶段','回执与文件']],
 ['general',{hasExternalOperations:true},['概览与阶段','作业对账与锁','回执与文件']],
] as const)('projects task_kind=%s to only its domain tabs',async(kind,extra,expectedTabs)=>{
 const {win,act,createRoot,createElement,DockMatterPage}=ui
 const page=win.document,root=createRoot(page.getElementById('root')),target={sessionId:'s',taskId:'t-'+kind}
 const task={id:'t-'+kind,kind,title:'任务 '+kind,status:'active',reason:'running',accepted:false,
  revision:1,controlRevision:1,controlIntent:'run',scope:'global'}
 const store=makeStore({...task,children:[]})
 store.select('s');await Promise.resolve()
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
  reference:vi.fn(),locate:vi.fn(),resume:vi.fn(()=>true),open:vi.fn(),refreshScope:async()=>{},
  call:async(route:string)=>{
   if(route==='cluskit.ui/dockOverview')return {task,recoveryGeneration:1,...extra}
   if(route==='cluskit.ui/dockReceipts')return {receipts:[],assets:[]}
   if(route==='cluskit.ui/runtimeTask'||route==='cluskit.incident/detail')return null
   throw Error(route)
  }}
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  const tabs=Array.from(page.querySelectorAll('[role=tab]')).map((n:any)=>n.textContent.trim())
  expect(tabs).toEqual([...expectedTabs])
 }finally{await act(async()=>root.unmount());store.close()}
})
