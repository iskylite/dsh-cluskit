import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {describe,expect,it,vi} from 'vitest'

const rootDir=process.cwd()
const clientDir=join(rootDir,'packages','plugin-ops-ui','client')
const req=createRequire(import.meta.url)

describe('table adaptive layout, pagination, natural sort, merged stepper, and inline delivery status',()=>{
 it('AdaptiveA2uiTable paginates 30 rows into 3 pages of 10 and preserves selection across pages',async()=>{
  const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
  const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
  const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
  for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
  const react='../packages/plugin-ops-ui/node_modules/react/index.js'
  const dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
  const {createElement,act,useState}=await import(react)
  const {createRoot}=await import(dom)
  const factory=new Map()
  const host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
  win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
  const primitivesPath='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
  await import(primitivesPath)
  const modules=new Map()
  const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
  vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
  const {AdaptiveA2uiTable}=await import('../packages/plugin-ops-ui/client/biz-cards.tsx')
  const {buildPageTokens}=await import('../packages/plugin-ops-ui/client/table-pagination.tsx')
  const mount=win.document.getElementById('root')
  const root=createRoot(mount)

  expect(buildPageTokens(0,5)).toEqual([0,1,2,3,4])
  expect(buildPageTokens(0,15)).toEqual([0,1,2,3,4,'jump-next',14])
  expect(buildPageTokens(7,15)).toEqual([0,'jump-prev',6,7,8,'jump-next',14])
  expect(buildPageTokens(14,15)).toEqual([0,'jump-prev',10,11,12,13,14])

  function Harness(){
   const [selected,setSelected]=useState([] as string[])
   const names=[
    ...Array.from({length:10},(_,i)=>`p2c${i}`),
    ...Array.from({length:10},(_,i)=>`p6c${i}`),
    ...Array.from({length:10},(_,i)=>`p7c${i}`),
   ]
   const rows=names.map(name=>({
    key:name,
    cells:{
     device:createElement('input',{
      type:'checkbox',
      'data-node':name,
      checked:selected.includes(name),
      onChange:(e:any)=>{
       const checked=Boolean(e.target.checked)
       setSelected((prev:string[])=>checked?[...new Set([...prev,name])]:prev.filter((x:string)=>x!==name))
      },
     }),
     address:'172.20.2.1',
     status:'可直接纳管',
     inspect:createElement('button',{type:'button'},'查'),
    },
   }))
   return createElement('div',null,
    createElement('div',{'data-testid':'selected'},selected.join(',')),
    createElement('div',{'data-testid':'selected-count'},String(selected.length)),
    createElement(AdaptiveA2uiTable,{
     title:'发现设备列表',
     selection:{
      selectedKeys:selected,
      selectableKeys:names,
      onChange:setSelected,
      label:'全选 (30)',
     },
     columns:[
      {key:'device',header:'设备',role:'primary' as const},
      {key:'address',header:'管理地址',role:'secondary' as const},
      {key:'status',header:'判定',role:'status' as const},
      {key:'inspect',header:'详情',role:'action' as const},
     ],
     rows,
    }),
   )
  }

  try{
   await act(async()=>root.render(createElement(Harness)))
   expect(mount.querySelector('.cluskit-a2ui-table-scroll')).toBeTruthy()
   expect(mount.querySelectorAll('tbody tr').length).toBe(10)
   expect(mount.querySelector('.cluskit-recovery-pager')?.textContent).toContain('第 1 / 3 页')
   expect(mount.querySelector('.cluskit-recovery-pager')?.textContent).toContain('共 30 条')
   const podTags=[...mount.querySelectorAll('[aria-label="POD 分组统计"] > *')].map(el=>el.textContent)
   expect(podTags).toEqual(['P2: 10','P6: 10','P7: 10'])

   const reactProps=(el:Element):any=>{
    const key=Object.keys(el).find(k=>k.startsWith('__reactProps$'))
    return key?(el as any)[key]:undefined
   }
   const pagerBtn=(label:string)=>[...mount.querySelectorAll('.cluskit-recovery-pager button')].find(b=>b.getAttribute('aria-label')===label) as HTMLButtonElement
   expect(pagerBtn('首页').disabled).toBe(true)
   expect(pagerBtn('上一页').disabled).toBe(true)
   expect(pagerBtn('第 1 页').getAttribute('aria-current')).toBe('page')
   expect(pagerBtn('第 2 页')).toBeTruthy()
   expect(pagerBtn('第 3 页')).toBeTruthy()

   // Check p2c0 on page 1 -> header select-all becomes indeterminate
   const firstBox=mount.querySelector('input[data-node="p2c0"]') as HTMLInputElement
   expect(firstBox).toBeTruthy()
   await act(async()=>{reactProps(firstBox).onChange({target:{checked:true}})})
   expect(mount.querySelector('[data-testid="selected"]')?.textContent).toBe('p2c0')
   const headerBox=mount.querySelector('thead input[type="checkbox"]') as HTMLInputElement
   expect(headerBox).toBeTruthy()
   expect(headerBox.checked).toBe(false)
   expect(headerBox.indeterminate).toBe(true)

   // Go to page 2 using pure-icon next button
   await act(async()=>{reactProps(pagerBtn('下一页')).onClick({preventDefault(){}})})
   expect(mount.querySelector('.cluskit-recovery-pager')?.textContent).toContain('第 2 / 3 页')
   expect(pagerBtn('第 2 页').getAttribute('aria-current')).toBe('page')
   expect(mount.querySelector('input[data-node="p6c0"]')).toBeTruthy()
   expect(mount.querySelector('input[data-node="p2c0"]')).toBeFalsy()
   expect(mount.querySelector('[data-testid="selected"]')?.textContent).toBe('p2c0')

   // Jump directly to last page using icon button
   await act(async()=>{reactProps(pagerBtn('末页')).onClick({preventDefault(){}})})
   expect(mount.querySelector('.cluskit-recovery-pager')?.textContent).toContain('第 3 / 3 页')
   expect(pagerBtn('末页').disabled).toBe(true)
   expect(pagerBtn('下一页').disabled).toBe(true)

   // Return to page 1 via first-page icon button and verify p2c0 stays checked
   await act(async()=>{reactProps(pagerBtn('首页')).onClick({preventDefault(){}})})
   expect((mount.querySelector('input[data-node="p2c0"]') as HTMLInputElement).checked).toBe(true)

   // One-click cross-page select-all selects all 30 rows across all 3 pages
   await act(async()=>{reactProps(headerBox).onChange({target:{checked:true}})})
   expect(mount.querySelector('[data-testid="selected-count"]')?.textContent).toBe('30')
   await act(async()=>{reactProps(pagerBtn('第 3 页')).onClick({preventDefault(){}})})
   expect((mount.querySelector('input[data-node="p7c9"]') as HTMLInputElement).checked).toBe(true)

   // Uncheck header select-all clears all 30 rows
   await act(async()=>{reactProps(mount.querySelector('thead input[type="checkbox"]') as HTMLInputElement).onChange({target:{checked:false}})})
   expect(mount.querySelector('[data-testid="selected-count"]')?.textContent).toBe('0')
   expect((mount.querySelector('input[data-node="p7c9"]') as HTMLInputElement).checked).toBe(false)
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })

 it('enforces natural sorting, 详情 header, adaptive CSS, merged stepper+worker card, and inline deliveryNotice',()=>{
  const bizCards=readFileSync(join(clientDir,'biz-cards.tsx'),'utf8')
  const bizCardsCss=readFileSync(join(clientDir,'biz-cards.css'),'utf8')
  const cardsDomains=readFileSync(join(rootDir,'packages','plugin-ops-ui','src','cards-domains.ts'),'utf8')
  const ledger=readFileSync(join(clientDir,'resource-ledger-tab.tsx'),'utf8')
  const bubbles=readFileSync(join(clientDir,'assistant-bubbles.tsx'),'utf8')
  const recovery=readFileSync(join(clientDir,'assistant-recovery.tsx'),'utf8')
  const styleCss=readFileSync(join(clientDir,'style.css'),'utf8')
  const dockPages=readFileSync(join(clientDir,'dock-pages.tsx'),'utf8')
  const dockCss=readFileSync(join(clientDir,'dock.css'),'utf8')

  // Natural sorting across backend & frontend
  expect(cardsDomains).toContain('naturalCompare(a.displayName,b.displayName)')
  expect(bizCards).toContain("naturalCompare(val(a.label),val(b.label))")
  expect(ledger).toContain('naturalCompare(a.display_name,b.display_name)')
  expect(bubbles).toContain("naturalCompare((a[0]??'').replace(/^@/u,''),(b[0]??'').replace(/^@/u,''))")

  // Discovery table headers & adaptive CSS
  expect(bizCards).toContain("header:'唯一标识 (SN/UUID/MAC)'")
  expect(bizCards).toContain("header:'详情',role:'action'")
  expect(bizCardsCss).not.toContain('.cluskit-discovery-table th:first-child { width: 26%; }')
  expect(bizCardsCss).toContain('min-width: 108px;')
  expect(bizCardsCss).toContain('min-width: 44px;')
  expect(bizCardsCss).toContain('.cluskit-ledger-table-scroll')

  // Merged discovery stepper + single Worker executor card
  expect(dockPages).toContain('cluskit-stage-worker-card')
  expect(dockPages).toContain('cluskit-discovery-stages is-embedded')
  expect(dockPages).toContain("!(domain==='discovery'&&isSingleWorkerCard)&&<TaskFlowSection")
  expect(dockPages).toContain('cluskit-dock-table-scroll')
  expect(dockCss).toContain('.cluskit-discovery-stages.is-embedded')
  expect(dockCss).toContain('.cluskit-dock-table-scroll')

  // Inline deliveryNotice on user bubble footer line
  expect(recovery).toContain('const inline=!unknown&&!deferred&&!failed&&!notice&&!canBatch')
  expect(recovery).toContain('<span role="status" title={statusText}>{statusText}</span>')
  expect(styleCss).toContain('grid-template-columns: minmax(0, 1fr) auto minmax(0, auto);')
 })

 it('renames handback with confirmation modal and keeps V2 SVGs synced',()=>{
  const runtimeTask=readFileSync(join(clientDir,'runtime-task.tsx'),'utf8')
  expect(runtimeTask).not.toContain('退回主对话')
  expect(runtimeTask).toContain('重新分派此委托')
  expect(runtimeTask).toContain('确认重新分派此委托')
  expect(runtimeTask).toContain('已交回主助手重判')
  expect(runtimeTask).toContain('不会切换当前页面')

  const svg06=readFileSync(join(rootDir,'docs','UI_V2','07-runtime-approval-and-discovery-cards.svg'),'utf8')
  const svg19=readFileSync(join(rootDir,'docs','UI_V2','09-assistant-a2ui-resize-and-receipt.svg'),'utf8')
  const svg22=readFileSync(join(rootDir,'docs','UI_V2','29-v2-plain-language-copy-and-ia-spec.svg'),'utf8')
  const svg24=readFileSync(join(rootDir,'docs','UI_V2','05-reply-quote-and-message-states.svg'),'utf8')
  const svg28=readFileSync(join(rootDir,'docs','UI_V2','10-rightbar-task-detail-modular.svg'),'utf8')

  expect(svg06).toContain('唯一标识 (SN/UUID/MAC)')
  expect(svg06).toContain('>详情<')
  expect(svg06).not.toContain('>查<')
  expect(svg06).toContain('第 1 / 2 页 · 共 14 条')

  expect(svg19).toContain('>详情<')
  expect(svg19).toContain('默认每页 10 条')
  expect(svg19).toContain('自然序排列')

  expect(svg22).toContain('重新分派此委托')
  expect(svg22).toContain('已交回主助手重判')

  expect(svg24).toContain('pending 补显提示')

  expect(svg28).toContain('TaskDetailShell')
  expect(svg28).toContain('Worker')
  expect(svg28).toContain('DiscoveryBody')
  expect(svg28).toContain('TaskHeaderBar')
  expect(svg28).toContain('TaskExecutorCard')
  expect(svg28).toContain('TaskFocusSlot')
  expect(svg28).not.toContain('退回主对话')

  expect(svg22).toContain('仅真实 Worker 任务开放')
  expect(svg22).toContain('displayState')

  const patch2Doc=readFileSync(join(rootDir,'docs','个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md'),'utf8')
  expect(patch2Doc).toContain('彻底移除 `deterministic_only`')
  expect(patch2Doc).toContain('assistant_worker_discovery_scan')
  expect(patch2Doc).toContain('Router 仅做极简前台分类分拣')
  expect(patch2Doc).toContain('projection.displayState')

  const workerTab=readFileSync(join(clientDir,'worker-projection-tab.tsx'),'utf8')
  expect(workerTab).toContain('const ds=projection?.displayState')
  expect(workerTab).not.toContain('cluskit-wp-deterministic-notice')

  const bubbles=readFileSync(join(clientDir,'assistant-bubbles.tsx'),'utf8')
  const dockPages=readFileSync(join(clientDir,'dock-pages.tsx'),'utf8')
  const localStopFile=readFileSync(join(clientDir,'local-stop.ts'),'utf8')
  const svg27=readFileSync(join(rootDir,'docs','UI_V2','12-rightbar-general-task-and-watchdog-diagnostics.svg'),'utf8')
  const svg30=readFileSync(join(rootDir,'docs','UI_V2','11-rightbar-task-detail-waiting-answer.svg'),'utf8')
  expect(bubbles).toContain('bubbleTaskId&&<Button')
  expect(dockPages).not.toContain('看投影 ›')
  expect(dockPages).not.toContain('停止任务')
  expect(dockPages).not.toContain('确认停止')
  expect(dockPages).toContain('取消任务')
  expect(dockPages).toContain('确认取消')
  expect(dockPages).toContain('取消后无法恢复')
  expect(dockPages.indexOf('key="cancel"')).toBeGreaterThan(-1)
  expect(dockPages.indexOf('key="cancel"')).toBeLessThan(dockPages.indexOf('key="resume"'))
  expect(dockPages).toContain('<strong>Worker-1</strong>')
  expect(localStopFile).not.toContain("t.kind!=='general'")
  expect(svg27).toContain('取消任务')
  expect(svg28).toContain('✕')
  expect(svg30).toContain('取消任务')
  expect(patch2Doc).toContain('取消任务')
 })
})
