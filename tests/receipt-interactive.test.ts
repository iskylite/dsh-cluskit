import {expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'
import {resolveObjectURL} from 'node:buffer'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
const req=createRequire(import.meta.url)
it('receipts tab only receives a qualified reference',async()=>{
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
 const task={id:'t',status:'completed',accepted:true,title:'个人成果',revision:1,controlRevision:1,controlIntent:'run',children:[]}
 const data={assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},items:[task],pendingCount:0,policy:{}}
 let available=true
 const store=new AssistantStore(async()=>{if(!available)throw Error("offline");return structuredClone(data as never)})
 store.select('s');await Promise.resolve()
 const text='核对完成',sha256=createHash('sha256').update(text).digest('hex')
 const previewRef={acceptanceId:'a',kind:'artifact',bindingRevision:1,generation:1,sha256,publicationId:'p',artifactId:'m'}
 const list={assets:[],receipts:[
  {id:'remote',at:5,kind:'effect',status:'accepted',label:'原请求查证'},
  {id:'signed',at:4,kind:'acceptance',status:'accepted',label:'成果验收'},
  {id:'review:a',at:3,kind:'external_review',status:'review_approved',label:'交接用途 · 未外发',sha256},
  {id:'review:b',at:2,kind:'external_review',status:'review_rejected',label:'审阅用途 · 未外发',sha256},
  {id:'p',at:1,kind:'publication',status:'applied',label:'工作区成果',sha256,previewRef}]}
 let resolve:(result:unknown)=>void=()=>{throw Error('not opened')},reject:(error:Error)=>void=()=>{throw Error('not opened')}
 let finalCheck:unknown
 const requested:any[]=[]
 const files:Blob[]=[]
 let outcome:{status:string;path?:string}={status:'requested'}
 const fileActions={canSaveAs:false,save:vi.fn(async(source:{read:(s:AbortSignal)=>Promise<Blob>;url:string;name:string},mode:string)=>{
  files.push(await source.read(new AbortController().signal))
  return outcome
 })}
 const b={fileActions,target,assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,call:vi.fn(async(route:string,q:any,signal:AbortSignal)=>{
  if(route==='cluskit.ui/dockOverview')return new Promise(()=>{})
  if(route!=='cluskit.ui/dockReceipts')return new Promise(()=>{})
  if(!q.preview)return list
  requested.push({q,signal})
  if(!q.download&&finalCheck!==undefined)return finalCheck
  return new Promise((done,fail)=>{resolve=done;reject=fail})
 })}
 const page=win.document
 try{
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  const tab=Array.from(page.querySelectorAll('[role=tab]')).find((x:any)=>x.textContent==='回执与资产') as HTMLElement
  await act(async()=>tab.click())
  const original=b.call
  b.call=vi.fn(async(route:string,...args:any[])=>route==='cluskit.ui/dockOverview'?{task}:Reflect.apply(original,null,[route,...args])) as typeof original
  await act(async()=>root.render(createElement(DockMatterPage,{b})))
  expect(page.body.textContent).toContain('工作区成果')
  const tagged=Array.from(page.querySelectorAll('.cluskit-dock-receipts li')) as HTMLElement[]
  const tagOf=(kind:string)=>tagged.find(el=>el.querySelector('strong')?.textContent===kind)?.querySelector('.cluskit-dock-tag')?.textContent
  expect(tagOf('远端作业回执')).toBe('已受理')
  expect(tagOf('验收记录')).toBe('已验收')
  const localRows=Array.from(page.querySelectorAll('.cluskit-dock-receipts li')).filter((el:any)=>el.textContent.includes('外发审批记录')) as HTMLElement[]
  expect(localRows.map(el=>el.querySelector('.cluskit-dock-tag')?.textContent)).toEqual(['本地同意','本地驳回'])
  for(const el of localRows){
   expect(el.textContent).toContain('未外发')
   expect(el.textContent).not.toMatch(/已发布|已发送|下载|预览|查证|打开报告/)
  }
  expect(page.body.textContent).not.toContain(text)
  expect(requested).toHaveLength(0)
  const trigger=()=>Array.from(page.querySelectorAll('[data-disclosure-row]')).find((x:any)=>x.textContent.includes('预览已验收原件')) as HTMLElement
  const header=trigger()
  expect(header).toBeDefined()
  const response={text,sha256,sizeBytes:12,previewBytes:12,truncated:false}
  const click=async(el:HTMLElement)=>{await act(async()=>el.click())}
  const refresh=async()=>{await act(async()=>store.refresh())}
  const show=async()=>{await act(async()=>resolve(response))}
  await click(header)
  expect(trigger()).toBe(header)
  expect(header.getAttribute('aria-expanded')).toBe('true')
  expect(requested).toHaveLength(1)
  expect(requested[0].q).toEqual({...target,preview:previewRef})
  await refresh()
  expect(requested).toHaveLength(1)
  const late=resolve
  await click(header)
  expect(requested[0].signal.aborted).toBe(true)
  await click(header)
  await act(async()=>late(response))
  expect(page.body.textContent).not.toContain(text)
  expect(requested).toHaveLength(2)
  await show()
  expect(page.querySelector('pre')?.textContent).toBe(text)
  expect(page.body.textContent).toContain('完整原件 SHA-256')
  expect(page.body.textContent).toContain('12 / 12 字节')
  await refresh()
  expect(trigger()).toBe(header)
  expect(requested).toHaveLength(2)
  await click(header)
  expect(page.querySelectorAll('pre')).toHaveLength(0)
  expect(page.body.textContent).not.toContain(text)
  await click(header)
  await act(async()=>resolve({...response,status:'unknown'}))
  expect(page.body.textContent).not.toContain(text)
  expect(page.body.textContent).toContain('无法核对原件')
  await click(header);await click(header)
  await show()
  await click(header);await click(header)
  await act(async()=>reject(Error('拒绝的原始原因不应回显')))
  expect(page.body.textContent).not.toContain('拒绝的原始原因不应回显')
  expect(page.body.textContent).toContain('无法核对原件')
  await click(header);await click(header);await show()
  await click(header);await click(header)
  const prefix='测'.repeat(2730),tail='首段未显示的结尾'
  const sizeBytes=Buffer.byteLength(prefix+tail),offset=Buffer.byteLength(prefix)
  const firstPage={text:prefix,sha256,sizeBytes,previewBytes:offset,truncated:true}
  const lastPage={text:tail,sha256,sizeBytes,previewBytes:sizeBytes-offset,truncated:false,offset}
  const button=(label:string)=>Array.from(page.querySelectorAll('button')).find((x:any)=>x.textContent===label) as HTMLButtonElement
  await act(async()=>resolve(firstPage))
  expect(button('上一页').disabled).toBe(true)
  await click(button('下一页'))
  expect(requested.at(-1).q).toEqual({...target,preview:previewRef,previewOffset:offset})
  expect(page.body.textContent).not.toContain(prefix)
  await act(async()=>resolve(lastPage))
  expect(page.querySelector('pre')?.textContent).toEqual(tail)
  expect(page.body.textContent).not.toContain('全文')
  expect(button('下一页').disabled).toBe(true)
  await click(button('上一页'))
  expect(requested.at(-1).q).toEqual({...target,preview:previewRef})
  await act(async()=>resolve(firstPage))
  await click(button('下一页'))
  const staleTail=resolve
  task.accepted=false
  await refresh()
  expect(page.body.textContent).not.toContain(text)
  expect(trigger()).toBeUndefined()
  expect(requested.at(-1).signal.aborted).toBe(true)
  await act(async()=>staleTail(lastPage))
  expect(page.body.textContent).not.toContain(tail)
  task.accepted=true
  await refresh()
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  await click(trigger());await show()
  data.recovery.generation=2
  await refresh()
  expect(page.body.textContent).not.toContain(text)
  expect(trigger()).toBeUndefined()
  data.recovery.generation=1
  await refresh()
  await click(trigger())
  await show()
  expect(page.body.textContent).toContain(text)
  const finishSave=async(value=response,proof:unknown=response)=>{await act(async()=>{
   finalCheck=proof
   try{resolve(value);await fileActions.save.mock.results.at(-1)!.value.catch(()=>{})}
   finally{finalCheck=undefined}
  })}
  const download=()=>button('下载原件')
  expect(fileActions.save).not.toHaveBeenCalled()
  expect(download()).toBeDefined()
  await click(download())
  expect(download().disabled).toBe(true)
  expect(fileActions.save).toHaveBeenCalledTimes(1)
  expect(requested.at(-1).q).toEqual({...target,preview:previewRef,download:true})
  await finishSave()
  const [src,mode]=fileActions.save.mock.calls[0]!
  expect(mode).toBe('download')
  expect(src.url).toBe('')
  expect(src.name).toBe('original-'+sha256.slice(0,16)+'.txt')
  expect(await files[0]!.text()).toBe(text)
  expect(page.body.textContent).toContain('已请求下载')
  expect(page.body.textContent).not.toContain('已保存')
  // Equal length and a matching claimed hash are insufficient.
  await click(download())
  await finishSave({...response,text:'核对失败'})
  expect(files).toHaveLength(1)
  expect(page.body.textContent).toContain('未能确认保存')
  await click(download())
  await act(async()=>resolve({...response,sizeBytes:9,previewBytes:9,text:'不完整'}))
  expect(files).toHaveLength(1)
  // Use the pinned native FileActions client. Only the final desktop picker
  // is a stand-in; the Blob hand-off and URL retirement belong to α4.
  const desktopSave=vi.fn(async(q:{url:string;name:string;mode:string;mediaType:string})=>{
   const blob=resolveObjectURL(q.url)
   if(!blob)throw Error('missing_original_blob')
   files.push(blob as Blob)
   return outcome
  })
  win.dshDesktop={fileActions:{save:desktopSave}}
  const plugin='@deepseek-ai/dsh-client-ui-file-actions'
  await import(pathToFileURL(dsh.resolve(plugin+'/client')).href)
  const native=factory.get(plugin)((k:string)=>load(k.replace(/primitives\/client$/u,'primitives')))
  let actions:any
  native.apply({provide:(name:string,value:any)=>{if(name==='fileActions')actions=value},inject:()=>{},effect:()=>{}})
  expect(actions.canSaveAs).toBe(true)
  fileActions.canSaveAs=actions.canSaveAs
  fileActions.save.mockImplementation((source,mode)=>actions.save(source,mode))
  outcome={status:'cancelled'}
  await click(trigger());await click(trigger());await show()
  const saveAs=()=>button('原件另存为…')
  await click(saveAs());await finishSave()
  expect(fileActions.save.mock.calls.at(-1)![1]).toBe('saveAs')
  expect(page.body.textContent).toContain('已取消')
  outcome={status:'saved',path:'/private/owner/hidden.txt'}
  await click(saveAs());await finishSave()
  expect(page.body.textContent).toContain('已保存原件')
  expect(page.body.textContent).not.toContain('hidden.txt')
  expect(files).toHaveLength(3)
  const ticket=desktopSave.mock.calls.at(-1)![0]
  expect(ticket).toEqual({url:expect.stringMatching(/^blob:/u),name:'original-'+sha256.slice(0,16)+'.txt',mediaType:'text/plain',mode:'saveAs'})
  expect(await files.at(-1)!.text()).toBe(text)
  expect(resolveObjectURL(ticket.url)).toBeUndefined()
  expect(requested.at(-1).q).toEqual({...target,preview:previewRef})
  // Revocation after the last successful transfer and before blob handoff.
  await click(saveAs());await finishSave(response,null)
  expect(desktopSave).toHaveBeenCalledTimes(2)
  expect(page.body.textContent).toContain('未能确认保存')
  await click(saveAs());await finishSave(response,{...response,text:'伪造原件'})
  expect(desktopSave).toHaveBeenCalledTimes(2)
  for(const malformed of [{status:'requested'},{status:'saved',path:'relative.txt'},{status:'saved',path:'  '},{status:'saved',path:'/tmp/other',extra:true}]){
   outcome=malformed
   await click(saveAs());await finishSave()
   expect(page.body.textContent).toContain('未能确认保存')
   expect(page.body.textContent).not.toContain('已保存原件')
   expect(page.body.textContent).not.toContain('浏览器')
  }
  const handed=files.length
  await click(saveAs())
  const oldRead=resolve,readSignal=requested.at(-1).signal
  data.assistantId='other'
  await refresh()
  expect(readSignal.aborted).toBe(true)
  await act(async()=>oldRead(response))
  expect(files).toHaveLength(handed)
  data.assistantId='owner';await refresh()
  await click(trigger());await show()
  available=false
  await refresh()
  expect(trigger()).toBeUndefined()
  await show()
  expect(page.body.textContent).not.toContain(text)
  expect(requested.at(-1).signal.aborted).toBe(true)

 }finally{await act(async()=>root.unmount());store.close();vi.unstubAllGlobals()}
})
