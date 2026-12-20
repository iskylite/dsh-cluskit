import {expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'
const req=createRequire(import.meta.url)
it('owner chooses one cell and a matching published profile before explicitly requesting the new card',async()=>{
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

 const task={id:'t',kind:'pod_delivery',status:'running',title:'本地成果',revision:1,controlRevision:1,controlIntent:'run',children:[],accepted:false}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 const store=new AssistantStore(async()=>structuredClone(data as never))
 store.select('s');await Promise.resolve()
 const source={targetRef:'A',expectedBindingRevision:1,parentCredit:false,approvalRequired:true,limited:false,
  retest:{taskId:'t',expectedGeneration:1,basisDigest:'1'.repeat(64),memberStep:'hpl'}}
 const profile={profileId:'single',name:'精确单机',version:3}
 let versions=[profile]
 const calls:{route:string;q:any}[]=[]
 const rows=Array.from({length:17},(_,i)=>({stepName:'hpl',targetRef:i===16?'A':'B'+i}))
 const impact={required:{cells:rows,total:17},planned:{cells:[...rows,{stepName:'optional',targetRef:'X'}],total:18},executable:false}
 const b={target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,refreshScope:async()=>{},openFiles:vi.fn(),
  call:vi.fn(async(route:string,q:any)=>{
   if(route==='cluskit.ui/dockOverview')return {task,recoveryGeneration:1}
   if(route==='cluskit.ui/dockCoverage')return {coverage:null,podImpact:impact}
   if(route==='cluskit.ui/dockReceipts')return {receipts:[],assets:[]}
   if(route==='cluskit.ui/runtimeTask'||route==='cluskit.ui/workerProjection')return null
   calls.push({route,q})
   if(route==='cluskit.ui/benchmarkDraftOptions')return {bindingRevision:1,memberSource:source,profiles:{versions,defaultProfileId:null,defaultVersion:null},targets:[]}
   if(route==='cluskit.ui/prepareBenchmarkDraft'){
    if(calls.length===2)throw Error('lost ack')
    return {draftId:'draft',taskId:'child',snapshotDigest:'a'.repeat(64),targetRef:'A',profileId:'single',version:3}
   }
   if(route==='cluskit.ui/offerCard')return {cardId:'card'}
   throw Error(route)
  })}
 const page=win.document
 const el=(selector:string,label:string)=>Array.from(page.querySelectorAll(selector)).find((x:any)=>x.textContent.trim()===label) as HTMLButtonElement
 const click=async(node:HTMLElement)=>{expect(node).toBeTruthy();await act(async()=>node.click())}
 const button=(label:string)=>Array.from(page.querySelectorAll('button')).find((x:any)=>x.textContent.trim()===label||x.getAttribute('aria-label')===label) as HTMLButtonElement
 const choose=async(label:string,text:string)=>{
  await click(page.querySelector('button[aria-label^="'+label+'"]'))
  await click(el('[role^=menuitem]',text))
 }
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  expect(calls).toEqual([])
  await click(button('下一页'))
  expect(calls).toHaveLength(0)
  await choose('复测成员与测项','A · hpl')
  expect(calls).toEqual([{route:'cluskit.ui/benchmarkDraftOptions',q:{sessionId:'s',podCell:{taskId:'t',memberRef:'A',stepName:'hpl',expectedGeneration:1}}}])
  expect(button('生成独立复测草案').disabled).toBe(true)
  await choose('独立复测方案','精确单机 · single · v3')
  expect(calls).toHaveLength(1)
  await click(button('生成独立复测草案'))
  expect(button('上一页').disabled).toBe(true)
  await click(button('核对并重试原请求'))
  expect(calls[1]).toEqual(calls[2])
  expect(calls[1]?.q).toEqual({sessionId:'s',expectedBindingRevision:1,name:'独立复测 · hpl · A',targetRef:'A',profileId:'single',version:3,retest:source.retest,requestKey:expect.any(String)})
  expect(calls).toHaveLength(3)
  await click(button('在消息区查看复测草案'))
  expect(calls.slice(3)).toEqual([{route:'cluskit.ui/offerCard',q:{sessionId:'s',action:'cluskit.benchmark.preview',draftId:'draft'}}])
  expect(page.body.textContent).toContain('尚未批准执行')
  // Late/misdirected reply for A while B0 is selected must not enable it.
  await click(button('上一页'))
  await choose('复测成员与测项','B0 · hpl')
  expect(button('生成独立复测草案')).toBeUndefined()
  expect(page.body.textContent).toContain('无法核准')
  versions=[]
  await click(button('下一页'))
  await choose('复测成员与测项','A · hpl')
  expect(page.body.textContent).toContain('暂无参数和验收标准完全一致的单机方案')
  expect(button('生成独立复测草案')).toBeUndefined()
  expect(calls.slice(4).map(row=>row.route)).toEqual(Array(2).fill('cluskit.ui/benchmarkDraftOptions'))
  await act(async()=>root.render(createElement(DockMatterPage,{b:{...b,quarantined:true}})))
  expect(page.querySelector('button[aria-label^="复测成员与测项"]').disabled).toBe(true)
 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
})
