import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {describe,expect,it,vi} from 'vitest'

const req=createRequire(import.meta.url)

let cachedPrimitives:any
async function setupDom(){
 vi.resetModules()
 const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
 const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
 for(const [k,v] of Object.entries({
  window:win,
  document:win.document,
  HTMLElement:win.HTMLElement,
  Node:win.Node,
  IS_REACT_ACT_ENVIRONMENT:true,
  requestAnimationFrame:()=>0,
  cancelAnimationFrame:()=>{},
 }))vi.stubGlobal(k,v)
 const react='../packages/plugin-ops-ui/node_modules/react/index.js'
 const dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
 const {createElement,act}=await import(react)
 const {createRoot}=await import(dom)
 const host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
 if(!cachedPrimitives){
  const factory=new Map()
  win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
  const primitivesPath='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
  await import(primitivesPath)
  const modules=new Map()
  const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
  cachedPrimitives=load('@deepseek-ai/dsh-client-ui-primitives')
 }
 vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>cachedPrimitives)
 vi.doMock('../packages/plugin-ops-ui/client/assistant-composer.tsx',()=>({quoteAssistantReply:()=>{}}))
 const mount=win.document.getElementById('root')
 const root=createRoot(mount)
 return {win,mount,root,createElement,act}
}

const reactProps=(el:Element):any=>{
 const key=Object.keys(el).find(k=>k.startsWith('__reactProps$'))
 return key?(el as any)[key]:undefined
}

describe('OpsDataTable',()=>{
 it('paginates rows over pageSize and hides pager for small tables',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  const {OpsDataTable}=await import('../packages/plugin-ops-ui/client/ops-data-table.tsx')
  const cols=[
   {key:'name',header:'节点',render:(r:{id:string;name:string})=>r.name},
   {key:'ip',header:'IP',mono:true,render:(r:{id:string;name:string})=>`10.0.0.${r.id}`},
  ]
  const smallRows=Array.from({length:5},(_,i)=>({id:String(i),name:`n${i}`}))
  const bigRows=Array.from({length:25},(_,i)=>({id:String(i),name:`n${i}`}))
  try{
   await act(async()=>root.render(createElement(OpsDataTable,{columns:cols,rows:smallRows,getRowKey:(r:any)=>r.id,pageSize:10})))
   expect(mount.querySelectorAll('tbody tr').length).toBe(5)
   expect(mount.querySelector('.ck-ot-pager')).toBeFalsy()

   await act(async()=>root.render(createElement(OpsDataTable,{columns:cols,rows:bigRows,getRowKey:(r:any)=>r.id,pageSize:10,paginationAriaLabel:'测试分页'})))
   expect(mount.querySelectorAll('tbody tr').length).toBe(10)
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('第 1 / 3 页')
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('共 25 条')

   const nextBtn=[...mount.querySelectorAll('.ck-ot-pager button')].find(b=>b.getAttribute('aria-label')==='下一页') as HTMLButtonElement
   await act(async()=>{reactProps(nextBtn).onClick({preventDefault(){}})})
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('第 2 / 3 页')
   expect(mount.querySelector('tbody tr td')?.textContent).toBe('n10')

   await act(async()=>{reactProps(nextBtn).onClick({preventDefault(){}})})
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('第 3 / 3 页')
   expect(mount.querySelectorAll('tbody tr').length).toBe(5)
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('freezes first column only when horizontally overflowing and marks scrolled-x',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  let resizeCb:(()=>void)|undefined
  class FakeRO{
   constructor(cb:()=>void){resizeCb=cb}
   observe(){}
   disconnect(){}
  }
  vi.stubGlobal('ResizeObserver',FakeRO)
  const {OpsDataTable}=await import('../packages/plugin-ops-ui/client/ops-data-table.tsx')
  const cols=[
   {key:'a',header:'A',render:(r:{id:string})=>r.id},
   {key:'b',header:'B',render:()=>'val'},
  ]
  try{
   await act(async()=>root.render(createElement(OpsDataTable,{columns:cols,rows:[{id:'r1'}],getRowKey:(r:any)=>r.id,freezeFirstColumn:'auto'})))
   const scroller=mount.querySelector('.ck-ot-scroll') as HTMLDivElement
   expect(scroller.getAttribute('data-sticky-first')).toBe('false')
   expect(scroller.getAttribute('data-scrolled-x')).toBe('false')

   Object.defineProperty(scroller,'clientWidth',{configurable:true,value:300})
   Object.defineProperty(scroller,'scrollWidth',{configurable:true,value:600})
   Object.defineProperty(scroller,'scrollLeft',{configurable:true,value:0})
   await act(async()=>{resizeCb?.()})
   expect(scroller.getAttribute('data-sticky-first')).toBe('true')
   expect(scroller.getAttribute('data-scrolled-x')).toBe('false')

   Object.defineProperty(scroller,'scrollLeft',{configurable:true,value:40})
   await act(async()=>{scroller.dispatchEvent(new (mount.ownerDocument.defaultView!.Event)('scroll'))})
   expect(scroller.getAttribute('data-sticky-first')).toBe('true')
   expect(scroller.getAttribute('data-scrolled-x')).toBe('true')
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('splits legacy 6-column asset answer table into 9 columns and paginates 30 rows into 3 pages',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  const {AssetAnswerCard,parseAssetAnswerTable}=await import('../packages/plugin-ops-ui/client/assistant-bubbles.tsx')
  const legacyLines=[
   '| 节点 | 状态 / 健康 | 带内 / 带外地址 | 规格（CPU / 内存） | 系统内核 | 操作 |',
   '| --- | --- | --- | --- | --- | --- |',
   ...Array.from({length:30},(_,i)=>`| @p2c${i} | 待调试 · 未知 | 172.20.2.${131+i} / 缺带外 | Hygon C86-4G / 755.1 GiB | 6.6.0-32.7.v2505 | 查看 |`),
  ].join('\n')
  const parsed=parseAssetAnswerTable(legacyLines)!
  expect(parsed).toBeTruthy()
  expect(parsed.header).toEqual(['节点','生命周期','健康','带内 IP','带外 IP','CPU','内存','系统内核','操作'])
  expect(parsed.rows.length).toBe(30)
  expect(parsed.rows[0]).toEqual(['@p2c0','待调试','未知','172.20.2.131','缺带外','Hygon C86-4G','755.1 GiB','6.6.0-32.7.v2505','查看'])

  try{
   await act(async()=>root.render(createElement(AssetAnswerCard,{table:parsed,sessionId:'s1'})))
   expect(mount.querySelectorAll('thead th').length).toBe(9)
   expect(mount.querySelectorAll('tbody tr').length).toBe(10)
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('第 1 / 3 页')
   expect(mount.querySelector('.ck-ot-pager')?.textContent).toContain('共 30 台')
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('supports fit columns, cellTitle for JSX ellipsis cells, and th ellipsis when maxWidth is set',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  const {OpsDataTable}=await import('../packages/plugin-ops-ui/client/ops-data-table.tsx')
  const cols=[
   {key:'status',header:'状态',fit:true,render:()=>'ok'},
   {key:'summary',header:'非常长的摘要表头标题',maxWidth:180,cellTitle:(r:{full:string})=>r.full,render:(r:{full:string})=>createElement('span',{className:'sub'},r.full)},
  ]
  try{
   await act(async()=>root.render(createElement(OpsDataTable,{columns:cols,rows:[{id:'1',full:'这是一段完整的 JSX 摘要文本'}],getRowKey:(r:any)=>r.id,paginationMode:'none'})))
   const ths=mount.querySelectorAll('thead th')
   const tds=mount.querySelectorAll('tbody td')
   expect(ths[0].className).toContain('ck-ot-fit-col')
   expect(tds[0].className).toContain('ck-ot-fit-col')
   expect(ths[1].getAttribute('title')).toBe('非常长的摘要表头标题')
   expect(ths[1].querySelector('.ck-ot-th-ellipsis')).toBeTruthy()
   const ellipsisSpan=tds[1].querySelector('.ck-ot-cell-ellipsis')
   expect(ellipsisSpan).toBeTruthy()
   expect(ellipsisSpan?.getAttribute('title')).toBe('这是一段完整的 JSX 摘要文本')
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('wraps OpsMarkdown in .cluskit-ops-md and ships adaptive table overrides without touching DSH',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  const {OpsMarkdown}=await import('../packages/plugin-ops-ui/client/ops-markdown.tsx')
  const mdCss=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/ops-markdown.css'),'utf8')
  expect(mdCss).toContain('.cluskit-ops-md .md-table-wide')
  expect(mdCss).toContain('min-width: 0;')
  expect(mdCss).toContain('.cluskit-conversation [data-chat-flow] table th')
  try{
   await act(async()=>root.render(createElement(OpsMarkdown,{text:'| POD | 节点 | 复核结果 | 证据 |\n| --- | --- | --- | --- |\n| POD2 | p2c0 | 仍空闲 | ok |'})))
   const wrapper=mount.querySelector('.cluskit-ops-md')
   expect(wrapper).toBeTruthy()
   expect(wrapper?.querySelector('table')).toBeTruthy()
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })
})
