import {readdirSync,readFileSync} from 'node:fs'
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

 it('allows vertical scroll chaining in nested scroll containers and avoids double scroll in DomainCardFrame',()=>{
  const clientDir=join(process.cwd(),'packages/plugin-ops-ui/client')
  const otCss=readFileSync(join(clientDir,'ops-data-table.css'),'utf8')
  const otBlock=otCss.match(/\.ck-ot-scroll\s*\{[^}]*\}/)?.[0]??''
  expect(otBlock).toContain('overscroll-behavior-x: contain;')
  expect(otBlock).toContain('overscroll-behavior-y: auto;')
  expect(otBlock).not.toMatch(/overscroll-behavior\s*:\s*contain/)

  const tdCss=readFileSync(join(clientDir,'task-detail/task-detail.css'),'utf8')
  expect(tdCss).toContain('.ck-td-scroll-body:has(> .ck-ot-wrap:only-child)')
  expect(tdCss).toContain('.ck-td-fullscreen-scroll:has(> .ck-ot-wrap:only-child)')

  const allowlist=[
   'cluskit-dock-body',
   'cluskit-business-modal-content',
   'cluskit-sk-body',
   'ckm-dialog',
   'cluskit-tpl-modal-body',
   'cluskit-chart-viewport',
  ]
  const walkCss=(dir:string):string[]=>{
   const out:string[]=[]
   for(const ent of readdirSync(dir,{withFileTypes:true})){
    const full=join(dir,ent.name)
    if(ent.isDirectory())out.push(...walkCss(full))
    else if(ent.name.endsWith('.css'))out.push(full)
   }
   return out
  }
  const violations:string[]=[]
  for(const file of walkCss(clientDir)){
   const css=readFileSync(file,'utf8')
   for(const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
    const selector=(match[1]??'').trim()
    const body=match[2]??''
    if(/overscroll-behavior(?:-y)?\s*:\s*contain\b/.test(body)){
     const allowed=allowlist.some(cls=>selector.includes(cls))
     if(!allowed)violations.push(`${file.slice(clientDir.length+1)}: ${selector}`)
    }
   }
  }
  expect(violations).toEqual([])
 })

 it('preserves 系统内核 column and appends 操作 column when asset table omits 操作',async()=>{
  const {mount,root,createElement,act}=await setupDom()
  const {AssetAnswerCard,parseAssetAnswerTable}=await import('../packages/plugin-ops-ui/client/assistant-bubbles.tsx')
  const mdLines=[
   '| 节点 | 生命周期 | 健康 | 带内 IP | 带外 IP | CPU | 内存 | 系统内核 |',
   '| --- | --- | --- | --- | --- | --- | --- | --- |',
   '| @p2c0 | 待调试 | 未知 | 172.20.2.131 | 缺带外 | Hygon C86-4G/H | 755.1 GiB | 6.6.0-32.7.v2505 |',
  ].join('\n')
  const parsed=parseAssetAnswerTable(mdLines)!
  expect(parsed).toBeTruthy()
  expect(parsed.header).toEqual(['节点','生命周期','健康','带内 IP','带外 IP','CPU','内存','系统内核'])

  try{
   await act(async()=>root.render(createElement(AssetAnswerCard,{table:parsed,sessionId:'s1'})))
   const ths=[...mount.querySelectorAll('thead th')].map(el=>el.textContent)
   expect(ths).toEqual(['节点','生命周期','健康','带内 IP','带外 IP','CPU','内存','系统内核','操作'])
   const tds=[...mount.querySelectorAll('tbody tr td')] as Element[]
   expect(tds[7]?.textContent).toBe('6.6.0-32.7.v2505')
   const btns=Array.from(tds[8]!.getElementsByTagName('button')).map(b=>b.getAttribute('aria-label'))
   expect(btns).toEqual(['查看资产详情','实时检查'])
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('computes dynamic A2UI max-height and enforces nowrap action bars + dynamic card caps',async()=>{
  const {computeA2uiCardMaxHeight}=await import('../packages/plugin-ops-ui/client/assistant-bubbles.tsx')
  expect(computeA2uiCardMaxHeight(800,140)).toBe(628)
  expect(computeA2uiCardMaxHeight(800,300)).toBe(468)
  expect(computeA2uiCardMaxHeight(320,200)).toBe(220)
  expect(computeA2uiCardMaxHeight(800,140,40)).toBe(620)

  const clientDir=join(process.cwd(),'packages/plugin-ops-ui/client')
  const otCss=readFileSync(join(clientDir,'ops-data-table.css'),'utf8')
  expect(otCss).toMatch(/\.ck-ot-table td \.cluskit-icon-bar,\s*\.ck-ot-table td \.ck-ot-actions\s*\{[^}]*flex-wrap:\s*nowrap;/)

  const bubbleCss=readFileSync(join(clientDir,'assistant-bubbles.css'),'utf8')
  expect(bubbleCss).toContain('max-height: var(--cluskit-a2ui-max-height, calc(100dvh - 260px));')
  expect(bubbleCss).toContain('.cluskit-asset-answer-card > .ck-ot-wrap')

  const bizCss=readFileSync(join(clientDir,'biz-cards.css'),'utf8')
  expect(bizCss).toContain('max-height: var(--cluskit-a2ui-max-height, calc(100dvh - 260px));')
  expect(bizCss).toContain('.cluskit-a2ui-card:not([data-cluskit-surface])')
  expect(bizCss).toContain('max-height: max(220px, calc(var(--cluskit-a2ui-max-height, 420px) - 180px));')
  expect(bizCss).toMatch(/\.cluskit-resource-ledger \.cluskit-icon-bar\s*\{[^}]*flex-wrap:\s*nowrap;/)

  const schedTsx=readFileSync(join(clientDir,'dual-mode-schedule-panel.tsx'),'utf8')
  const actionCol=schedTsx.match(/key:'actions'[^\n]+/)?.[0]??''
  expect(actionCol).toContain('className="ck-ot-actions"')
  expect(actionCol).not.toContain("flexWrap:'wrap'")
 })
})
