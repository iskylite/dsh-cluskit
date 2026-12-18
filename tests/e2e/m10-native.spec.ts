import {openCardReview} from './card-review-support.ts'
import {test,expect,type Page,type TestInfo,type Request} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {chooseMenuItem} from './native-controls.ts'
import {fixtureCredential,fixtureModelPolicy} from './m9-support-provider.ts'
import {privateProfile,startHost,openWithAuth,nativeComposer,assistantIdentity} from './m9-support.ts'
import {
 modelPeer,prepareHistory,candidateStates,listOperations,invoke,openAssistant,openOrdinary,say,seedChartWitnesses,rcclOperation,
 hplTitle,secondTitle,hplJob,secondJob,hplOperation,secondOperation,readyNode,staleNode,firstBatch,staleBatch,
 ordinaryRequest,ordinaryReply,forgedTitle,
} from './m10-support.ts'

const business=(p:Page,cardId:string)=>p.locator('section[data-action-card]').filter({has:p.getByTestId('cluskit-business-card')}).and(p.locator('[data-action-card='+JSON.stringify(cardId)+']'))
const taskDock=(p:Page)=>p.getByTestId('cluskit-todo-panel')
const subpages=(p:Page)=>p.getByRole('tablist',{name:'任务详情',exact:true})
const rightPane=(p:Page)=>p.locator('[data-sidebar-right-session]')
const subpage=(p:Page,name:string)=>subpages(p).getByRole('tab',{name,exact:true})
const jobPanel=(p:Page)=>p.getByRole('tabpanel',{name:'作业对账与锁',exact:true})
const pollURL='**/api/cluskit.ui/dockPoll'
const forbidden=/\b(?:readOnlyHint|destructiveHint|WAIT_RUNNING|observe_only|recovery_quarantine)\b/u

async function snap(p:Page,info:TestInfo,name:string){
 const path=info.outputPath(name+'.png')
 await p.screenshot({path,animations:'disabled'})
 await info.attach(name,{path,contentType:'image/png'})
}
async function pressTask(p:Page,title:string){
 const fold=taskDock(p).getByRole('button').filter({hasText:/任务|事项/u}).first()
 if(await fold.getAttribute('aria-expanded')==='false')await fold.click()
 const trigger=taskDock(p).getByRole('listitem').filter({hasText:title}).getByRole('button',{name:/查看详情/u}).first()
 await expect(trigger).toBeVisible()
 await trigger.click()
 await expect(rightPane(p).getByRole('heading',{name:title,exact:true})).toBeVisible()
 return trigger
}
async function geometry(p:Page){
 const strip=rightPane(p).locator('[data-dockkit-strip]').filter({has:p.locator('[data-dockkit-strip-chrome]')})
 await expect(strip).toHaveCount(1)
 const controls=strip.locator('[data-dockkit-split-button],[data-dockkit-strip-chrome] > button')
 await expect(controls).toHaveCount(3)
 const shape=await controls.evaluateAll(buttons=>buttons.map(button=>{
  const box=button.getBoundingClientRect(),glyph=button.querySelector('svg')!.getBoundingClientRect()
  return {w:box.width,h:box.height,y:box.y,iw:glyph.width,ih:glyph.height}
 }))
 expect((await strip.boundingBox())?.height).toBe(38)
 expect(new Set(shape.map(x=>x.y)).size).toBe(1)
 for(const {w,h,iw,ih} of shape)expect([w,h,iw,ih]).toEqual([28,28,15,15])
}
// prepareHistory restores a chart per task plus one node delivery. The
// composer appears before the native writer has finished these three turns.
// Check the real projections and idle receipt rather than retrying offerCard.
async function waitForHistory(page:Page,sessionId:string,history:{hpl:string;asset:string}){
 const restored=page.locator('section[data-action-card]').filter({has:page.getByTestId('cluskit-business-card')})
 await expect(restored).toHaveCount(3,{timeout:20000})
 const delivery=restored.filter({has:page.getByRole('heading',{name:'交付确认',exact:true})})
 const cardId=await delivery.getAttribute('data-action-card')
 expect(await invoke(page,'cluskit.ui/cardView',{sessionId,cardId})).toMatchObject({
  action:'cluskit.delivery.gate',state:'open',subject:{taskId:history.hpl,assetRef:history.asset},
 })
 expect(await invoke(page,'session/wait',{sessionId,maxMessages:1})).toMatchObject({
  reason:'idle',state:{active:true,running:false,queue:[],pendingInput:[]},
 })
}
function pollIds(req:Request){
 const frame=req.postDataJSON() as {payload:{args:{request:{taskId:string;operationId:string}}}}
 return frame.payload.args.request
}
function eventualLatch<T>(){
 let resolve!:(v:T)=>void
 const promise=new Promise<T>(r=>{resolve=r})
 return {promise,resolve}
}

test('G5 native 1280×820: trusted cards, stale rejection, task-scoped DockKit, cancelled polling, and plain-session isolation',async({page,context},info)=>{
 expect(page.viewportSize()).toEqual({width:1280,height:820})
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof modelPeer>>|undefined
 const warnings:string[]=[]
 page.on('pageerror',e=>warnings.push(e.message))
 page.on('console',e=>{if(e.type()==='error')warnings.push(e.text())})
 // A real, safe test-only network delay holds an unmodified owner RPC response.
 // It cannot run a benchmark, mint a receipt, or force success.
 const release=eventualLatch<void>(),started=eventualLatch<void>()
 let phase='open isolated host',upstreamError:unknown,held=false
 try{
  peer=await modelPeer(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const sessionId=assistantIdentity(profile.home)
  expect(sessionId).toBeTruthy()
  await page.goto('about:blank')
  await host.close();host=undefined
  const history=prepareHistory(profile.home,sessionId!)
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await openAssistant(page)
  await waitForHistory(page,sessionId!,history)
  const priorOps=listOperations(profile.home)

  const offer=(request:Record<string,unknown>)=>invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId,...request})
  const first=await offer({action:'cluskit.discovery.review',batchId:firstBatch})
  const firstCard=business(page,first.cardId)
  await expect(firstCard).toBeVisible()
  const firstReview=await openCardReview(page,first.cardId)
  await expect(firstReview).toContainText(readyNode)
  await expect(firstReview).not.toContainText(forbidden)
  await expect(firstCard).not.toContainText(forbidden)
  await expect(firstCard.getByRole('button',{name:'查看详情',exact:true})).toHaveCount(1)
  const nominate=firstReview.getByRole('checkbox')
  if(await nominate.count())await nominate.first().check()
  const admit=firstReview.getByRole('button',{name:/^确认纳管/u})
  await expect(admit).toBeEnabled()
  await admit.click()
  await expect.poll(()=>candidateStates(profile.home)).toEqual([
   {batch:firstBatch,status:'admitted',asset:expect.any(String)},
   {batch:staleBatch,status:'ready',asset:null},
  ])
  await expect(firstCard).toContainText('已处理')
  await expect(firstReview.getByTestId('cluskit-card-review-body')).toContainText('已处理')
  await expect(firstReview.getByRole('button',{name:/^确认纳管/u})).toHaveCount(0)
  await expect(firstCard.getByRole('button',{name:/^确认纳管/u})).toHaveCount(0)
  await expect(business(page,first.cardId)).toHaveCount(1) // same durable Card/Turn, not a new reply
  await snap(page,info,'M10-已验证发现卡原地结算')

  const stale=await offer({action:'cluskit.discovery.review',batchId:staleBatch})
  const staleCard=business(page,stale.cardId)
  const staleReview=await openCardReview(page,stale.cardId)
  await expect(firstReview).toHaveCount(0)
  await expect(staleReview).toContainText(staleNode)
  const staleCheckbox=staleReview.getByRole('checkbox')
  if(await staleCheckbox.count())await staleCheckbox.first().check()
  const staleAction=staleReview.getByRole('button',{name:/^确认纳管/u})
  await expect(staleAction).toBeEnabled()
  await invoke(page,'cluskit.ledger/deferDiscoveryBatch',{batchId:staleBatch,previewDigest:history.stale.previewDigest,
   candidateIds:[history.stale.items[0]!.candidateId],reason:'隔离验收：第二窗口已确认暂缓',requestKey:'m10-isolated-second-window'})
  const staleWrites:Request[]=[]
  const track=(r:Request)=>{if(r.url().endsWith('/api/cluskit.ui/actCard')&&r.postDataJSON()?.payload?.args?.request?.cardId===stale.cardId)staleWrites.push(r)}
  page.on('request',track)
  await staleAction.click()
  await expect.poll(()=>candidateStates(profile.home)).toEqual([
   {batch:firstBatch,status:'admitted',asset:expect.any(String)},
   {batch:staleBatch,status:'deferred',asset:null},
  ])
  // Another owner deferred the entire batch, so it settled (not expired).
  // The stale click must first re-read and refuse, never send actCard.
  await expect(staleReview.getByRole('status')).toContainText('当前状态或授权已变化，请核对原卡片。')
  await expect(staleReview.getByTestId('cluskit-card-review-body')).toContainText('已暂缓')
  await expect(staleCard).toContainText('已处理')
  page.off('request',track)
  expect(staleWrites).toHaveLength(0)
  await expect(staleReview.getByRole('button',{name:/^确认纳管/u})).toHaveCount(0)
  await expect(staleCard.getByRole('button',{name:/^确认纳管/u})).toHaveCount(0)
  await expect(staleCard).toHaveCount(1)
  expect(peer.calls()).toHaveLength(0) // stale reconciliation is Track A, zero model inference
  await snap(page,info,'M10-第二窗口变更旧卡拒绝重放')

  phase='open task side panel and verify geometry'
  const draft='M10 跨任务切换不能丢失此草稿'
  await nativeComposer(page).fill(draft)
  const trigger=await pressTask(page,hplTitle)
  await expect(nativeComposer(page)).toHaveText(draft)
  for(const section of ['概览与阶段','作业对账与锁','双覆盖与交付','回执与文件'])await expect(subpage(page,section)).toHaveCount(1)
  await geometry(page)
  phase='verify scoped poll and heartbeat state'
  const tags=page.getByRole('list',{name:'资产生命周期'}).locator('.cluskit-dock-tag')
  await expect(tags).toHaveCount(9) // pending_identity added: no borrowed state for the single-user product
  const shape=await tags.evaluateAll(rows=>rows.map(x=>getComputedStyle(x).borderTopLeftRadius))
  expect(shape.every(value=>Number.parseFloat(value)>0)).toBe(true)
  await expect(subpage(page,'概览与阶段')).toHaveAttribute('aria-selected','true')
  await expect(subpages(page)).not.toContainText(forbidden)

  const aborted=page.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/api/cluskit.ui/dockPoll')&&pollIds(r).operationId===hplOperation})
  // Attach a catch before the wait to avoid an unhandled rejection while testing
  // unrelated assertions. The explicit awaited assertion below still fails it.
  let cancelledBeforeSwitch=false
  void aborted.then(()=>{cancelledBeforeSwitch=true},()=>{})
  const seen:string[]=[]
  await page.route(pollURL,async route=>{
   const request=pollIds(route.request())
   seen.push(request.operationId)
   if(request.operationId!==hplOperation)return route.continue()
   try{
    const upstream=await route.fetch({timeout:6000})
    if(!upstream.ok())throw Error('isolated poll returned HTTP '+upstream.status())
    held=true;started.resolve()
    await release.promise
    await route.fulfill({response:upstream})
   }catch(error){if(!held){upstreamError=error;started.resolve()}}
  })
  await subpage(page,'作业对账与锁').click()
  await jobPanel(page).getByRole('button',{name:'技术与审计详情（作业编号、请求键）',exact:true}).click()
  await expect(jobPanel(page)).toContainText(hplJob)
  await expect(jobPanel(page)).toContainText('远端运行中')
  await expect(jobPanel(page)).toContainText(/每\s+10\s+秒/u)
  await expect(jobPanel(page)).not.toContainText('状态待核对')
  await expect.poll(()=>seen.includes(hplOperation)).toBe(true)
  await started.promise
  expect(upstreamError).toBeUndefined()
  // Observe a full native heavy cadence with a real response still held.
  // A second request racing the first would violate single-flight.
  await new Promise<void>(resolve=>setTimeout(resolve,10_250))
  expect(cancelledBeforeSwitch).toBe(false)
  expect(seen.filter(x=>x===hplOperation)).toHaveLength(1)
  await snap(page,info,'M10-HPL求解静默但原键回执仍运行')
  // Switching via the original task rows tests same native DockKit instance.
  phase='switch scoped task with blocked old request'
  const secondTrigger=await pressTask(page,secondTitle)
  expect((await aborted).failure()?.errorText).toMatch(/(ABORT|CANCEL)/iu)
  release.resolve()
  await subpage(page,'作业对账与锁').click()
  await jobPanel(page).getByRole('button',{name:'技术与审计详情（作业编号、请求键）',exact:true}).click()
  await expect(jobPanel(page)).toContainText(secondJob)
  await expect(jobPanel(page)).not.toContainText(hplJob)
  await expect.poll(()=>seen.includes(secondOperation)).toBe(true)
  expect(seen.filter(x=>x===hplOperation)).toHaveLength(1)
  await expect(nativeComposer(page)).toHaveText(draft)
  await subpage(page,'作业对账与锁').press('End')
  await expect(subpage(page,'回执与文件')).toHaveAttribute('aria-selected','true')
  await expect(subpage(page,'回执与文件')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(subpages(page)).not.toBeVisible()
  await expect(secondTrigger).toBeFocused()
  await expect(nativeComposer(page)).toHaveText(draft)
  expect(await trigger.count()).toBe(1)
  expect(listOperations(profile.home)).toEqual(priorOps)

  // A real ordinary model turn attempts the same reserved fence. The ordinary
  // session never renders an ops DOM entry or polls the assistant's task.
  phase='verify natural ordinary forged card'
  await openOrdinary(page)
  const pollsBefore=seen.length
  await say(page,ordinaryRequest,ordinaryReply)
  await expect.poll(()=>peer!.calls().some(c=>c.mode==='ordinary')).toBe(true)
  // Native session naming may also call the provider with the same user
  // text. Both requests must remain ordinary and present zero ops MCP tools.
  expect(peer.calls().every(c=>c.mode==='ordinary'&&c.managedTools.length===0)).toBe(true)
  await expect(page.getByText(forgedTitle,{exact:true})).toHaveCount(0)
  await expect(page.locator('[data-cluskit-session-ui], [data-cluskit-surface], [data-action^="cluskit."] > *, [data-testid="cluskit-business-card"]')).toHaveCount(0)
  if(await page.locator('button[data-session-panel-toggle]').isVisible()){
   await page.locator('button[data-session-panel-toggle]').click()
   await expect(page.getByTestId('cluskit-activity-tree')).toHaveCount(0)
  }
  await expect(nativeComposer(page)).toHaveCount(1)
  expect(seen).toHaveLength(pollsBefore)
  await snap(page,info,'M10-真实普通会话伪造卡无运维DOM')
 }catch(e){
  const diagnostics='M10 phase: '+phase+'\n'+warnings.join('\n')+'\n'+(host?.logs()??'')
  await info.attach('M10 runtime diagnostics',{body:Buffer.from(diagnostics),contentType:'text/plain'})
  console.error(diagnostics.slice(-6500))
  throw e
 }finally{
  release.resolve()
  await page.unrouteAll({behavior:'wait'}).catch(()=>{})
  await host?.close()
  await peer?.close()
  await profile.close()
 }
})

test('G5 native 1280×820: persisted RCCL zero versus missing, directed HSL and five DCU STREAM channels',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof modelPeer>>|undefined
 try{
  peer=await modelPeer(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const sessionId=assistantIdentity(profile.home)
  expect(sessionId).toBeTruthy()
  await page.goto('about:blank')
  await host.close();host=undefined
  const h=prepareHistory(profile.home,sessionId!)
  seedChartWitnesses(profile.home,h)
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await openAssistant(page)
  await waitForHistory(page,sessionId!,h)
  const {cardId}=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{
   sessionId,action:'cluskit.chart.metric_view',taskId:h.hpl,operationId:rcclOperation,
  })
  const card=business(page,cardId)
  await expect(card).toBeVisible()
  await card.getByRole('button',{name:'查看完整性能曲线 ›',exact:true}).click()
  const review=page.locator('[data-sidebar-right-session] section[data-cluskit-dock-tab="cluskit-perf-chart"]')
  const report=review.getByRole('region',{name:'性能图表',exact:true})
  await expect(report.getByRole('img',{name:/RCCL 通信带宽/u})).toBeVisible()
  const alg=report.getByRole('button',{name:'AlgBW',exact:true}),bus=report.getByRole('button',{name:'BusBW',exact:true})
  await expect(alg).toHaveAttribute('aria-pressed','true')
  await expect(bus).toHaveAttribute('aria-pressed','true')
  await expect(report.locator('.recharts-line-curve')).toHaveCount(2)
  // The actual Recharts path must break after the known zero before the
  // later measured value, not connect across the missing intermediate size.
  await expect.poll(async()=>{const data=await report.locator('.recharts-line-curve').first().getAttribute('d');return (data?.match(/M/g)??[]).length}).toBeGreaterThanOrEqual(2)
  await report.getByRole('button',{name:'查看数据表',exact:true}).click()
  const raw=report.getByRole('table').first()
  await expect(raw).toBeVisible()
  await expect(raw.getByRole('row').nth(1).getByRole('cell').first()).toHaveText('0')
  await expect(raw.getByRole('row').nth(2).getByRole('cell').first()).toHaveText(/未测|缺测/u)
  await bus.press('Space')
  await expect(bus).toHaveAttribute('aria-pressed','false')
  await expect(raw.getByRole('columnheader',{name:/BusBW/u})).toHaveCount(0)
  const [download]=await Promise.all([page.waitForEvent('download'),report.getByRole('button',{name:'导出当前 CSV',exact:true}).click()])
  const pathOnDisk=await download.path()
  expect(pathOnDisk).not.toBeNull()
  const csv=await readFile(pathOnDisk!,'utf8')
  expect(csv).toMatch(/AlgBW/u)
  expect(csv).not.toMatch(/BusBW/u)
  expect(csv.trimEnd().replaceAll(String.fromCharCode(13), '').split(String.fromCharCode(10)).slice(-3)).toEqual(['1024,0','2048,','4096,168'])
  await snap(page,info,'M10-RCCL当前曲线零值缺口与原始CSV')

  const dock=review
  const selector=dock.getByRole('button',{name:/^测量指标(?:：|$)/u})
  await expect(selector).toBeVisible()
  await chooseMenuItem(page,selector,/STREAM 带宽/u)
  for(const name of ['Copy','Mul','Add','Triad','Dot'])await expect(dock.getByRole('button',{name,exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(dock.getByRole('button',{name:'Scale',exact:true})).toHaveCount(0)
  await snap(page,info,'M10-STREAM-DCU五项')
  await chooseMenuItem(page,selector,/(?=.*双向带宽)(?=.*HSL)/u)
  const none=dock.getByRole('button',{name:'m10-n300:0 → m10-n300:0：未测',exact:true})
  const zero=dock.getByRole('button',{name:'m10-n300:0 → m10-n301:0：0 GB/s',exact:true})
  await expect(none).toBeVisible()
  await expect(zero).toHaveAttribute('data-zero','true')
  await expect(dock.getByRole('button',{name:'m10-n301:0 → m10-n300:0：123 GB/s',exact:true})).toBeVisible()
  await none.focus()
  await none.press('ArrowRight')
  await expect(zero).toBeFocused()
  expect(peer.calls()).toHaveLength(0) // manual chart controls do not awaken a model
  await snap(page,info,'M10-HSL有向矩阵零值未测区分')
 }catch(e){
  await info.attach('M10 chart host diagnostics',{body:Buffer.from(host?.logs()??''),contentType:'text/plain'})
  console.error((host?.logs()??'').slice(-6500))
  throw e
 }finally{
  await host?.close()
  await peer?.close()
  await profile.close()
 }
})
