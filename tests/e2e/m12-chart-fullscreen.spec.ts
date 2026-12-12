import {openCardReview} from './card-review-support.ts'
import {expect,test,type Locator,type Page,type Request,type Response} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {chooseMenuItem} from './native-controls.ts'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,fixtureModelPolicy} from './m9-support-provider.ts'
import {invoke,listOperations,modelPeer,openAssistant,prepareHistory,rcclOperation,seedChartWitnesses} from './m10-support.ts'

const chartDock='[data-sidebar-right-session] [data-cluskit-dock-tab="cluskit-perf-chart"]'
const observedPaths=new Set(['/api/cluskit.ui/dockChart','/api/cluskit.ui/dockOperations'])
const safeDetails=new Set(['ops_ui_owner_required','invalid_ops_ui_request','assistant_task_scope_denied',
 'assistant_operation_scope_denied','assistant_chart_scope_denied','benchmark_provider_unconfigured'])
const asObject=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
function detailClass(message:unknown){
 if(typeof message!=='string')return undefined
 if(safeDetails.has(message))return message
 if(/SQLITE_(?:BUSY|LOCKED)|database (?:is |table is )?locked/iu.test(message))return 'sqlite_lock'
 if(/\babort(?:ed|error)?\b|\bcancel(?:led|ed)?\b/iu.test(message))return 'aborted'
 if(/timed out|timeout/iu.test(message))return 'timeout'
 if(/schema|serialization|serialize|malformed/iu.test(message))return 'format_or_schema'
 return 'other_details_redacted'
}
function watchChartRead(page:Page,origin:string,sessionId:string,taskId:string){
 interface Witness {path:string;session:'expected'|'other'|'missing';task:'expected'|'other'|'missing';operation:'task-wide'|'expected-rccl'|'other';
  roundTripMs?:number;status?:number;envelope?:string;code?:string;details?:string;transport?:string;seriesCount?:number;matrixCount?:number}
 const events:Witness[]=[],seen=new WeakMap<Request,{event:Witness;at:number;rpcId:unknown}>()
 const match=(got:unknown,expected:string)=>got===expected?'expected':typeof got==='string'?'other':'missing'
 const onRequest=(request:Request)=>{
  const url=new URL(request.url())
  if(url.origin!==origin||!observedPaths.has(url.pathname)||request.method()!=='POST'||events.length>=24)return
  let payload:unknown
  try{payload=request.postDataJSON()}catch{/* The diagnostic never discloses malformed input. */}
  const body=asObject(payload),q=asObject(asObject(asObject(body.payload).args).request)
  const event:Witness={path:url.pathname,session:match(q.sessionId,sessionId),task:match(q.taskId,taskId),
   operation:q.operationId===undefined?'task-wide':q.operationId===rcclOperation?'expected-rccl':'other'}
  events.push(event);seen.set(request,{event,at:Date.now(),rpcId:body.rpcId})
 }
 const onFailed=(request:Request)=>{
  const tracked=seen.get(request)
  if(!tracked)return
  const token=request.failure()?.errorText
  tracked.event.transport=typeof token==='string'&&/^net::ERR_[A-Z0-9_]+$/u.test(token)?token:'request_failed'
  tracked.event.roundTripMs=Date.now()-tracked.at
 }
 const onResponse=async(response:Response)=>{
  const tracked=seen.get(response.request())
  if(!tracked)return
  const {event}=tracked
  event.status=response.status();event.roundTripMs=Date.now()-tracked.at
  if(!response.ok()){event.envelope='http_error';return}
  try{
   const packet=asObject(await response.json()),result=asObject(packet.result)
   if(typeof tracked.rpcId!=='string'||packet.rpcId!==tracked.rpcId){event.envelope='rpc_id_mismatch';return}
   if(result.ok===true){
    event.envelope='success'
    const value=asObject(result.value)
    if(Array.isArray(value.series))event.seriesCount=value.series.length
    if(Array.isArray(value.matrices))event.matrixCount=value.matrices.length
   }else if(result.ok===false){
    event.envelope='rpc_error'
    const failure=asObject(result.error),code=failure.code,details=detailClass(failure.message)
    if(typeof code==='string')event.code=/^(?:gateway|rpc|session|typert|auth|server|connection|protocol)\/[a-z0-9-]{1,48}$/u.test(code)?code:'code_redacted'
    if(details)event.details=details
   }else event.envelope='unexpected_envelope'
  }catch{event.envelope='unreadable_response'}
 }
 page.on('request',onRequest);page.on('requestfailed',onFailed);page.on('response',onResponse)
 return {
  async snapshot(){
   const ui=await page.evaluate(({selector,task})=>{
    const dock=document.querySelector(selector),alert=dock?.querySelector('[role=alert]')?.textContent??''
    const report=dock?.querySelector('section[aria-label="性能图表"]')
    return {dock:!!dock,target:dock?.getAttribute('data-cluskit-dock-task')===task,
     state:alert.includes('未能读取记录')?'read_error':dock?.querySelector('[role=status]')?.textContent?.includes('正在读取记录')?'loading':report?'report':'other',
     report:!!report,metricPicker:!!report?.querySelector('button[aria-label^="测量指标"]'),
     inlineCardCharts:document.querySelectorAll('section[data-action-card] [aria-label="性能图表"]').length}
   },{selector:chartDock,task:taskId}).catch(()=>({pageUnavailable:true}))
   // URLs, session/operation identifiers, headers and result content stay out
   // of the artifact. The path label and bounded classes are enough to locate it.
   return {ui,requests:events}
  },
  close(){page.off('request',onRequest);page.off('requestfailed',onFailed);page.off('response',onResponse)},
 }
}

async function currentCsv(page:Page,report:Locator){
 const [download]=await Promise.all([page.waitForEvent('download'),report.getByRole('button',{name:'导出当前 CSV',exact:true}).click()])
 const file=await download.path()
 if(!file)throw new Error('CSV download has no local file')
 return readFile(file,'utf8')
}

test('G5 native performance chart fills the viewport without losing filters, range, heatmap cell or focus',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 let peer:Awaited<ReturnType<typeof modelPeer>>|undefined
 let chartRead:ReturnType<typeof watchChartRead>|undefined
 try{
  peer=await modelPeer(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const sessionId=assistantIdentity(profile.home)
  if(!sessionId)throw new Error('Single assistant did not persist')
  await page.goto('about:blank')
  await host.close();host=undefined
  const history=prepareHistory(profile.home,sessionId)
  seedChartWitnesses(profile.home,history)
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  const originalJobs=listOperations(profile.home)
  // Align real blank-session reuse with the assistant click. Both requests
  // still take the native writer path; neither response is substituted.
  let release!:()=>void
  const opening=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/session/create',async route=>{
   if(route.request().postDataJSON().payload.args.request.sessionId===sessionId)await opening
   await route.continue()
  })
  await page.route('**/api/cluskit.ui/openAssistant',async route=>{release();await route.continue()})
  await openWithAuth(page,context,host,false)
  await openAssistant(page)
  chartRead=watchChartRead(page,host.origin,sessionId,history.hpl)
  // Opening the composer does not mean the native recovery turns are over.
  // Check the recovered delivery for this exact task and asset first. It is
  // not the operation-specific chart and cannot stand in for the RCCL offer.
  const delivery=page.locator('section[data-action-card]').filter({has:page.getByRole('heading',{name:'交付确认',exact:true})})
  await expect(delivery).toBeVisible()
  const restoredId=await delivery.getAttribute('data-action-card')
  await expect(invoke(page,'cluskit.ui/cardView',{sessionId,cardId:restoredId})).resolves.toMatchObject({
   action:'cluskit.delivery.gate',state:'open',subject:{taskId:history.hpl,assetRef:history.asset},
  })
  const ready=await invoke(page,'session/wait',{sessionId,maxMessages:1})
  expect(ready).toMatchObject({reason:'idle',state:{active:true,running:false,queue:[],pendingInput:[]}})
  const {cardId}=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{
   sessionId,action:'cluskit.chart.metric_view',taskId:history.hpl,operationId:rcclOperation,
  })
  expect(cardId).not.toBe(restoredId)
  await expect(invoke(page,'cluskit.ui/cardView',{sessionId,cardId})).resolves.toMatchObject({
   action:'cluskit.chart.metric_view',state:'open',subject:{taskId:history.hpl,operationId:rcclOperation},
  })
  const chartReview=await openCardReview(page,cardId)
  await chartReview.getByRole('button',{name:'全部性能图表',exact:true}).click()
  const dock=page.locator(chartDock)
  const report=dock.getByRole('region',{name:'性能图表',exact:true})
  const metric=report.getByRole('button',{name:/^测量指标(?:：|$)/u})
  await expect(metric).toBeVisible()
  const rccl=await chooseMenuItem(page,metric,/RCCL 通信带宽/u)
  await expect(metric).toHaveAccessibleName('测量指标：'+rccl)
  const inlinePlot=report.locator('.cluskit-chart-plot')
  await expect(inlinePlot.locator('.recharts-line-curve')).toHaveCount(2)
  const inlineSize=await inlinePlot.boundingBox()
  if(!inlineSize)throw new Error('Native Recharts figure has no inline geometry')
  await chooseMenuItem(page,report.getByRole('button',{name:/^显示单位(?:：|$)/u}),'MB/s')
  await report.getByRole('button',{name:'BusBW',exact:true}).click()
  await report.getByRole('button',{name:'查看采样点',exact:true}).click()
  const sample=await chooseMenuItem(page,report.getByRole('button',{name:/^采样点：/u}),/^4,?096/u)
  await report.getByRole('button',{name:'放大选点附近',exact:true}).click()
  await report.getByRole('button',{name:'查看数据表',exact:true}).click()
  const before=await currentCsv(page,report)
  expect(before).toContain('AlgBW')
  expect(before).not.toContain('BusBW')
  const trigger=dock.getByRole('button',{name:'全屏放大性能图表',exact:true})
  const box=await trigger.boundingBox(),icon=await trigger.locator('svg').boundingBox()
  expect([box?.width,box?.height,icon?.width,icon?.height]).toEqual([28,28,15,15])
  const allReports=page.locator('section[aria-label="性能图表"]')
  const reportCount=await allReports.count()
  const original=await report.elementHandle()
  await expect(trigger).toHaveAttribute('aria-haspopup','dialog')
  await trigger.click()
  const modal=page.getByRole('dialog',{name:'全屏性能图表',exact:true})
  await expect(modal).toBeVisible()
  await expect(modal).toHaveAttribute('aria-modal','true')
  // The pinned DSH Modal renders a body portal, not a native <dialog>.
  await expect(dock.getByRole('region',{name:'性能图表',exact:true})).toHaveCount(0)
  expect(await modal.evaluate((el,report)=>el.contains(report),original)).toBe(true)
  await expect(modal.getByRole('region',{name:'性能图表',exact:true})).toHaveCount(1)
  await expect(allReports).toHaveCount(reportCount)
  expect(await modal.boundingBox()).toMatchObject({x:0,y:0,width:1280,height:820})
  const exit=modal.getByRole('button',{name:'退出全屏',exact:true})
  await expect(exit).toBeFocused()
  await expect(modal.getByRole('button',{name:'测量指标：'+rccl,exact:true})).toBeVisible()
  await expect(modal.getByRole('button',{name:'采样点：'+sample,exact:true})).toBeVisible()
  const fullscreenUnit=modal.getByRole('button',{name:'显示单位：MB/s',exact:true})
  await expect(fullscreenUnit).toBeVisible()
  await fullscreenUnit.press('ArrowDown')
  await expect(modal.getByRole('menuitem',{name:'MB/s',exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal.getByRole('menuitem',{name:'MB/s',exact:true})).toHaveCount(0)
  await expect(fullscreenUnit).toBeFocused()
  await expect(modal).toBeVisible()
  await expect(modal.getByRole('button',{name:'BusBW',exact:true})).toHaveAttribute('aria-pressed','false')
  await expect(modal.getByRole('button',{name:'重置范围',exact:true})).toBeVisible()
  await expect(modal.getByRole('table')).toBeVisible()
  expect(await currentCsv(page,modal)).toBe(before)
  await modal.getByRole('button',{name:'查看图形',exact:true}).click()
  const large=modal.locator('.cluskit-chart-plot')
  await expect(large.locator('.recharts-line-curve')).toHaveCount(1)
  const largeSize=await large.boundingBox()
  expect(largeSize?.width).toBeGreaterThan(inlineSize.width*2)
  expect(largeSize?.height).toBeGreaterThan(inlineSize.height)
  await page.screenshot({path:info.outputPath('M12-性能曲线全屏-1280x820.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(report).toBeVisible()
  expect(await report.evaluate((el,old)=>el===old,original)).toBe(true)
  await expect(metric).toHaveAccessibleName('测量指标：'+rccl)
  await expect(report.getByRole('button',{name:'查看数据表',exact:true})).toBeVisible()
  await expect(report.getByRole('button',{name:'BusBW',exact:true})).toHaveAttribute('aria-pressed','false')
  await expect(report.getByRole('button',{name:'采样点：'+sample,exact:true})).toBeVisible()
  // Directed heatmap roving focus selects a cell other than the initial one.
  await chooseMenuItem(page,metric,/(?=.*双向带宽)(?=.*HSL)/u)
  const from=report.getByRole('button',{name:'m10-n300:0 → m10-n300:0：未测',exact:true})
  await from.focus()
  await from.press('ArrowRight')
  const cellName='m10-n300:0 → m10-n301:0：0 GB/s'
  await expect(report.getByRole('button',{name:cellName,exact:true})).toBeFocused()
  // Make the two-column witness overflow only at sidebar width.
  const matrix=report.locator('.cluskit-chart-matrix')
  const range=await matrix.evaluate(el=>{
   el.querySelector('table')!.style.minWidth='850px'
   el.scrollLeft=37
   return el.scrollLeft
  })
  expect(range).toBe(37)
  const cell=await report.getByRole('button',{name:cellName,exact:true}).elementHandle()
  await trigger.click()
  expect(await modal.evaluate((el,node)=>el.contains(node),cell)).toBe(true)
  await expect(modal.getByRole('button',{name:cellName,exact:true})).toHaveAttribute('tabindex','0')
  await exit.click()
  await expect(modal).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(report.getByRole('button',{name:cellName,exact:true})).toHaveAttribute('tabindex','0')
  expect(await report.evaluate((el,node)=>el.contains(node),cell)).toBe(true)
  expect(await matrix.evaluate(el=>el.scrollLeft)).toBe(range)
  await page.keyboard.press('Escape')
  await expect(dock).not.toBeVisible()
  const events=await invoke<{records:{event?:{type:string;data:{message?:{id:string}}}}[]}>(page,'session/events',
   {address:{kind:'session',sessionId},maxMessages:100})
  const cards=events.records.flatMap(({event})=>event?.type==='assistant/message'&&event.data.message?.id.startsWith('cluskit-card-')?[event.data.message.id]:[])
  expect(cards).toHaveLength(4) // two task charts, one delivery, one explicit RCCL
  expect(new Set(cards).size).toBe(4)
  expect(cards).toEqual(expect.arrayContaining([restoredId,cardId]))
  expect(listOperations(profile.home)).toEqual(originalJobs)
  expect(peer.calls()).toHaveLength(0)
 }catch(error){
  if(chartRead)await info.attach('Chart live RPC and DOM (sanitized)',{
   body:JSON.stringify(await chartRead.snapshot(),null,2),contentType:'application/json',
  }).catch(()=>{})
  if(host)await info.attach('isolated DSH log',{body:host.logs()})
  throw error
 }finally{
  chartRead?.close()
  await host?.close()
  await peer?.close()
  await profile.close()
 }
})
