import {expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'
import {createHash} from 'node:crypto'
const req=createRequire(import.meta.url)
it('owner reconciles only the displayed publication after explicit native confirmation',async()=>{
 // Resolve the locked host's DOM dependency without adding a browser or
 // importing a second copy of React. This checks node identity, not OS focus.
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
 const root=createRoot(win.document.getElementById('root')),target={sessionId:'s',taskId:'t'}

 const task={id:'t',status:'running',title:'本地成果',revision:1,controlRevision:1,controlIntent:'run',children:[],accepted:false}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 let connected=true
 const store=new AssistantStore(async()=>{if(!connected)throw Error('offline');return structuredClone(data as never)})
 store.select('s');await Promise.resolve()
 const sha256=createHash('sha256').update('结果').digest('hex')
 const ref={...target,publicationId:'p12345678',bindingRevision:1,generation:1,expectedRevision:1,expectedControlRevision:1,
  contractRevision:3,previewDigest:'a'.repeat(64),sha256}
 const row={id:ref.publicationId,at:1,kind:'publication',status:'unknown',label:'工作区成果',sha256,reconcileRef:ref}
 let current:object=row,reads=0
 const calls:{q:unknown;signal:AbortSignal;done:(res:unknown)=>void;fail:(e:Error)=>void}[]=[]
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,openFiles:vi.fn(),
  call:vi.fn(async(route:string,q:object,signal:AbortSignal)=>{
   if(route==='cluskit.ui/dockOverview')return {task}
   if(route==='cluskit.ui/dockReceipts'){
    expect(q).toEqual(target)
    reads++
    return {assets:[],receipts:[structuredClone(current)]}
   }
   expect(route).toBe('cluskit.rsi/reconcilePublication')
   return new Promise((done,fail)=>calls.push({q,signal,done,fail}))
  })}
 const page=win.document
 const el=(selector:string,label:string)=>Array.from(page.querySelectorAll(selector)).find((x:any)=>x.textContent===label) as HTMLElement
 const trigger=()=>el('button','核对原发布结果')
 const confirm=()=>el('[role=dialog] button','确认核对')
 const click=async(node:HTMLElement)=>{expect(node).toBeTruthy();await act(async()=>node.click())}
 const refresh=async()=>{await act(async()=>store.refresh())}
 let rev=0
 const enter=async()=>{
  await act(async()=>root.render(createElement(DockMatterPage,{key:++rev,b})))
  const tech=Array.from(page.querySelectorAll('[data-disclosure-row]')).find((x:any)=>x.textContent?.includes('技术信息与历史审计')) as HTMLElement
  await click(tech)
  const rec=Array.from(page.querySelectorAll('[data-disclosure-row]')).find((x:any)=>x.textContent?.includes('回执与产出文件')) as HTMLElement
  await click(rec)
 }
 try{
  await enter()
  expect(trigger()).toBeDefined()
  expect(calls).toHaveLength(0)
  await click(trigger())
  expect(page.querySelector('[role=dialog] [data-modal-autofocus]')?.textContent).toBe('取消')
  expect(page.querySelector('[role=dialog]')?.textContent).toContain('只核对原件，不重新发布、不发送；有充分证据会结算该发布')
  await click(el('[role=dialog] button','取消'))
  expect(calls).toHaveLength(0)
  await click(trigger())
  data.bindingRevision++
  await refresh()
  expect(page.querySelectorAll('[role=dialog]')).toHaveLength(0)
  expect(trigger()).toBeUndefined()
  expect(calls).toHaveLength(0)
  data.bindingRevision--
  await refresh()
  await click(trigger())
  const button=confirm(),before=reads
  await act(async()=>{button.click();button.click()})
  expect(calls).toHaveLength(1)
  expect(calls[0]!.q).toEqual(ref)
  await act(async()=>calls[0]!.fail(Error('lost private ack')))
  expect(page.body.textContent).not.toContain('lost private ack')
  expect(page.body.textContent).toContain('未能确认核对结果')
  expect(reads).toBe(before+1)
  expect(calls).toHaveLength(1)
  await click(trigger());await click(confirm())
  await act(async()=>calls[1]!.done({...ref,state:'unknown'}))
  expect(page.body.textContent).toContain('证据不足')
  await click(trigger());await click(confirm())
  await act(async()=>calls[2]!.done({...ref,state:'applied',publicationId:'other'}))
  expect(page.body.textContent).toContain('未能确认核对结果')
  await click(trigger());await click(confirm())
  const late=reads
  data.recovery.generation++
  await refresh()
  expect(calls[3]!.signal.aborted).toBe(true)
  await act(async()=>calls[3]!.done({...ref,state:'applied'}))
  expect(page.body.textContent).not.toContain('已结算')
  expect(reads).toBe(late+1)
  expect(trigger()).toBeUndefined()
  data.recovery.generation--
  await refresh()
  await click(trigger());await click(confirm())
  connected=false
  await refresh()
  expect(calls[4]!.signal.aborted).toBe(true)
  await act(async()=>calls[4]!.done({...ref,state:'applied'}))
  expect(trigger()).toBeUndefined()
  connected=true;await refresh()
  for(const malformed of [{reconcileRef:undefined},{reconcileRef:{...ref,requestKey:'new'}},{status:'pending'},{status:'applied'},
   {status:'rejected'},{kind:'effect'},{id:'other'},{reconcileRef:{...ref,sha256:'b'.repeat(64)}},
   {reconcileRef:{...ref,expectedControlRevision:2}},{reconcileRef:{...ref,expectedRevision:2}},{reconcileRef:{...ref,sessionId:'old'}}]){
   current={...row,...malformed}
   await enter()
   expect(trigger()).toBeUndefined()
  }
  current={...row,status:'dispatched'}
  await enter()
  await click(trigger());await click(confirm())
  current={...row,status:'applied',reconcileRef:undefined}
  await act(async()=>calls[5]!.done({...ref,state:'applied'}))
  expect(page.body.textContent).toContain('已发布')
  expect(trigger()).toBeUndefined()
  expect(calls.map(c=>c.q)).toEqual(Array(6).fill(ref))
  expect(b.openFiles).not.toHaveBeenCalled()
 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
})
