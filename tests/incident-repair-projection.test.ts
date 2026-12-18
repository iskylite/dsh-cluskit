import {afterAll,beforeAll,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'

const req=createRequire(import.meta.url)
// Render the public dock with the pinned DSH primitives; only read responses are fixtures.
async function setup(){
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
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
 return {win,act,createRoot,createElement,DockMatterPage}
}
let ui:Awaited<ReturnType<typeof setup>>
beforeAll(async()=>{ui=await setup()})
afterAll(()=>{vi.unstubAllGlobals()})

it.each([
 ['running',false,'复检已登记，结果待核对'],
 ['unknown',null,'排空结果待核对'],
 ['unknown',false,'复检结果待核对'],
 ['unknown',true,'复检结果待核对'],
 ['unhealthy',false,'独立复检未通过'],
] as const)('manual repair dock distinguishes %s with replacement=%s',async(stage,partsReplaced,label)=>{
 const {win,act,createRoot,createElement,DockMatterPage}=ui
 const page=win.document,root=createRoot(page.getElementById('root')),target={sessionId:'s',taskId:'t'}
 const task={id:'t',kind:'incident',title:'核对维修',revision:1,controlRevision:1,controlIntent:'run',status:'active',accepted:false,children:[]}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:3,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 const store=new AssistantStore(async()=>structuredClone(data as never))
 store.select('s');await Promise.resolve()
 const reported=partsReplaced!==null
 const step={number:4,status:!reported?'pending':stage==='running'?'in_progress':'failed',note:null}
 const incident={id:'i',targetRef:'asset',stage:reported?4:3,revision:2,steps:[step]}
 const repair={stage,partsReplaced,held:reported,blocked:true,historyOnly:false,ticketRef:'order',physicalKey:'asset-a',generation:1}
 const detail={...target,incidentId:'i',targetRef:'asset',stepNo:incident.stage,revision:2,manualRepair:repair}
 const reads:string[]=[]
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
  call:async(route:string,q:object)=>{
   reads.push(route)
   if(route==='cluskit.ui/dockOverview')return {task,incident,recoveryGeneration:1}
   if(route==='cluskit.ui/dockReceipts')return {receipts:[],assets:[]}
   if(route==='cluskit.ui/runtimeTask'||route==='cluskit.incident/manualRepairOptions'||route==='cluskit.ui/workerProjection')return null
   if(route==='cluskit.incident/detail'){
    expect(q).toEqual({...target,incidentId:'i',expectedBindingRevision:3})
    return structuredClone(detail)
   }
   throw Error(route)
  }}
 const work=()=>page.querySelector('[aria-label="人工维修工单"]')
 const badge=()=>work()?.querySelector('.cluskit-dock-tag')?.textContent
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  expect(work()?.textContent).toContain(label)
  expect(work()?.textContent).toContain(partsReplaced===null?'尚未回报换件':partsReplaced?'已换件':'未换件')
  expect(badge()).toBe(label)
  if(stage==='unknown'&&reported){
   // The order must never re-label a different overview or another task.
   detail.revision++
   await act(async()=>root.render(createElement(DockMatterPage,{key:1,b})))
   expect(work()).toBeFalsy()
   detail.revision--;detail.taskId='other'
   await act(async()=>root.render(createElement(DockMatterPage,{key:2,b})))
   expect(work()).toBeFalsy()
  }
  expect(new Set(reads)).toEqual(new Set(['cluskit.ui/dockOverview','cluskit.ui/dockReceipts','cluskit.ui/runtimeTask','cluskit.ui/workerProjection','cluskit.incident/detail',...stage==='unhealthy'?['cluskit.incident/manualRepairOptions']:[]]))
 }finally{await act(async()=>root.unmount());store.close()}
})

it.each(['closed','accepted','open','stale','other task','other owner','binding denied','no decision'] as const)(
 'incident closure and task acceptance stay distinct: %s',async scenario=>{
 const {win,act,createRoot,createElement,DockMatterPage}=ui
 const page=win.document,root=createRoot(page.getElementById('root')),target={sessionId:'s',taskId:'t'}
 const accepted=scenario==='accepted',open=scenario==='open'
 const task={id:'t',kind:'incident',title:'核对维修',revision:1,controlRevision:1,controlIntent:'run',children:[],
  status:accepted?'completed':'waiting_user',reason:accepted?'accepted':'input_required',accepted:scenario==='no decision'?undefined:accepted}
 const data={assistantSessionId:scenario==='other owner'?'other':'s',assistantId:'owner',bindingRevision:3,
  recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 const store=new AssistantStore(async()=>structuredClone(data as never))
 store.select('s');await Promise.resolve()
 const incident={id:'i',targetRef:'asset',stage:5,status:open?'recheck_pending':'closed',revision:9,
  steps:[{number:5,status:open?'in_progress':'completed',note:null}]}
 const reads:string[]=[]
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
  call:async(route:string,q:object)=>{
   reads.push(route)
   if(route==='cluskit.ui/dockOverview')return {task,incident,recoveryGeneration:1}
   if(route==='cluskit.ui/dockReceipts')return {receipts:[],assets:[]}
   if(route==='cluskit.ui/runtimeTask'||route==='cluskit.serving/incidentRecoveryStatus'||route==='cluskit.ui/workerProjection')return null
   if(route!=='cluskit.incident/detail')throw Error(route)
   expect(q).toEqual({...target,incidentId:'i',expectedBindingRevision:3})
   if(scenario==='binding denied')throw Error('incident_repair_owner_changed')
   return {taskId:scenario==='other task'?'other':'t',incidentId:'i',targetRef:'asset',stepNo:5,
    status:incident.status,revision:scenario==='stale'?8:9,readOnly:false,finalLifecycle:open?null:'in_service'}
  }}
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  const fields=Object.fromEntries(Array.from(page.querySelectorAll('dt') as NodeListOf<HTMLElement>,n=>[n.textContent,n.nextElementSibling?.textContent]))
  if(scenario==='closed')expect(fields).toMatchObject({'故障单':'已关闭','调查成果':'尚未验收'})
  else expect(fields).not.toHaveProperty('调查成果')
  if(accepted)expect(page.body.textContent).toContain('已验收')
  expect(new Set(reads)).toEqual(new Set(['cluskit.ui/dockOverview','cluskit.ui/dockReceipts','cluskit.ui/runtimeTask','cluskit.ui/workerProjection','cluskit.incident/detail',...open?['cluskit.serving/incidentRecoveryStatus']:[]]))
 }finally{await act(async()=>root.unmount());store.close()}
})
