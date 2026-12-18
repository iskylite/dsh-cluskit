import {test,expect,type Page,type TestInfo} from '@playwright/test'
import {join} from 'node:path'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {TaskControl} from '../../packages/plugin-ops-store/src/control.ts'
import {awaitNativeWorkspace,policyProposal} from './m11-support.ts'
import {chooseMenuItem} from './native-controls.ts'
import {prepareOfflineAdapter,fixtureModelPolicy,fixtureCredential,physicalPostReceipts,routerModel,workerModel} from './m9-support-provider.ts'
import {
 privateProfile,startHost,openWithAuth,nativeComposer,newNativeSession,assistantIdentity,
 fixtureHistory,runningTask,testTask,testJob,persistedPolicy,fixtureTaskState,fixtureAssistantOnlyTool,
 fixtureWorkspaceMaterial,fixtureFollowupMaterials,materialPath,
} from './m9-support.ts'

const assistantInput=(p:Page)=>p.locator('.cluskit-composer [data-composer-input]')
const entry=(p:Page)=>p.getByTestId('cluskit-assistant-entry')
const dock=(p:Page)=>p.getByTestId('cluskit-todo-panel')
const summary=(p:Page)=>p.getByTestId('cluskit-policy-summary')
const policy=(p:Page)=>p.getByTestId('cluskit-policy')
const policyCombo=(p:Page)=>policy(p).getByRole('button',{name:/^路由策略/u})
const tree=(p:Page)=>p.getByTestId('cluskit-activity-tree')
const banner=(p:Page)=>p.getByTestId('cluskit-recovery-banner')
const nativePanel=(p:Page)=>p.locator('button[data-session-panel-toggle]')
const otherOpsUnderWrongTask=(parent:ReturnType<typeof tree>,task:string,job:string)=>parent.locator(':scope > ul > li').filter({hasText:task}).locator('ul > li').filter({hasText:job})
const scopedIds=['cluskit-todo-panel','cluskit-policy','cluskit-policy-summary','cluskit-recovery-banner','cluskit-activity-tree']
async function noOps(p:Page){
 await expect(nativeComposer(p)).toHaveCount(1)
 await expect(nativeComposer(p)).toBeVisible()
 await expect(p.locator('[data-cluskit-session-ui],'+scopedIds.map(id=>'[data-testid="'+id+'"]').join(','))).toHaveCount(0)
 await expect(p.getByText('运维任务',{exact:true})).toHaveCount(0)
}
async function ordinarySession(p:Page){
 await newNativeSession(p).click({timeout:8000})
 await noOps(p)
 await awaitNativeWorkspace(p)
}
async function assistant(p:Page){
 await expect(entry(p)).toHaveCount(1)
 await expect(entry(p)).toBeVisible()
 const nativeEntry=p.getByRole('button',{name:/^运维助手/u})
 await expect(nativeEntry).toHaveCount(1)
 // Wait for the actual owner RPC and prove its business result first. Checking
 // DOM before cold native session IO finishes races the browser on a busy Mac.
 const [navigation]=await Promise.all([
  p.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/openAssistant'&&r.request().method()==='POST'),
  nativeEntry.click(),
 ])
 expect(navigation.ok()).toBe(true)
 const envelope=await navigation.json() as {result?:{ok?:boolean}}
 expect(envelope.result?.ok).toBe(true)
 await expect(assistantInput(p)).toHaveCount(1)
 await expect(assistantInput(p)).toBeVisible()
 await expect(policy(p)).toBeVisible()
 await expect(summary(p)).toHaveCount(0)
}
function browserTrace(p:Page){
 const failures:string[]=[]
 p.on('pageerror',e=>failures.push(e.message))
 p.on('console',e=>{if(e.type()==='error')failures.push(e.text())})
 p.on('response',async response=>{
  if(new URL(response.url()).pathname!=='/api/cluskit.ui/openAssistant')return
  try{
   const result=(await response.json() as {result?:{ok?:boolean;error?:{code?:unknown}}}).result
   const code=typeof result?.error?.code==='string'?result.error.code.replace(/[^a-z0-9_/:.-]/gi,'').slice(0,100):'unavailable'
   failures.push('assistant open RPC '+response.status()+' '+(result?.ok?'accepted':code))
  }catch{failures.push('assistant open RPC '+response.status()+' non-JSON')}
 })
 p.on('requestfailed',request=>{
  if(new URL(request.url()).pathname==='/api/cluskit.ui/openAssistant')
   failures.push('assistant open RPC fetch failed: '+request.failure()?.errorText)
 })
 return ()=>failures.slice(-18).map(s=>s.replace(/([?&]token=)[^\s)]+/gu,'$1<redacted>')).join('\n')
}
async function capture(p:Page,info:TestInfo,name:string){
 const path=info.outputPath(name+'.png')
 await p.screenshot({path})
 await info.attach(name,{path,contentType:'image/png'})
}

test('native Cluskit 1280×820: singleton timeline, two-level task dock, policy staging, ordinary zero ops nodes',async({page,context},info)=>{
 const browserLogs=browserTrace(page)
 const timeline:object[]=[]
 const observe=(event:string,fields:object={})=>timeline.push({at:Date.now(),event,...fields})
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>policyProposal(messages,'M9 核对原生会话中的任务面板','M9 本地首轮进行中 · 回执完整')})
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  expect(page.viewportSize()).toEqual({width:1280,height:820})
  await awaitNativeWorkspace(page)
  await newNativeSession(page).click()
  await noOps(page)
  // Check ordinary interaction using the real native ContentEditable, not an
  // app-provided editor or a stub session vdom.
  const native=nativeComposer(page)
  await native.fill('M9 普通会话草稿')
  await expect(native).toContainText('M9 普通会话草稿')
  await assistant(page)
  // rc.1 hides an empty task list, keeping the draft area free.
  await expect(dock(page)).toHaveCount(0)
  await expect(assistantInput(page)).toHaveText('')
  await expect.poll(()=>assistantIdentity(profile.home)).not.toBeNull()
  const identity=assistantIdentity(profile.home)!
  await ordinarySession(page)
  await assistant(page)
  expect(assistantIdentity(profile.home)).toBe(identity)
  await expect(entry(page)).toHaveCount(1)
  // Create controlled stored fixtures only while this isolated host has
  // shut down. The resumed browser reads real persisted tasks through RPC.
  await page.goto('about:blank')
  await host.close();host=undefined
  const persisted=await fixtureHistory(profile.home,identity)
  await fixtureWorkspaceMaterial(profile.home)
  await fixtureModelPolicy(profile.home)

  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await assistant(page)
  await expect(dock(page)).toBeVisible()
  expect(assistantIdentity(profile.home)).toBe(identity)
  // The native hero and input dock can coexist for a bound blank Session.
  // The task list is single; only the host's Session panel owns the activity tree.
  const seat=page.locator('.cluskit-composer-stack')
  const assertSingleList=async()=>{
   await expect(seat).toHaveCount(1)
   observe('task-dock', {phase:await page.locator('[data-conversation-content]').getAttribute('data-content-phase'),
    lists:await seat.getByTestId('cluskit-todo-panel').count(),heroLists:await seat.getByRole('button',{name:'运维任务',exact:true}).count()})
   await expect(seat.getByTestId('cluskit-todo-panel')).toHaveCount(1)
   await expect(seat.getByTestId('cluskit-todo-panel')).toBeVisible()
   await expect(seat.getByRole('button',{name:'运维任务',exact:true})).toHaveCount(0)
   await expect(seat.getByTestId('cluskit-activity-tree')).toHaveCount(0)
   await expect(assistantInput(page)).toHaveCount(1)
  }
  await expect(dock(page)).toContainText('待确认')
  await capture(page,info,'M9-恢复已有任务-唯一清单-1280×820')
  await assertSingleList()
  const fold=dock(page).getByRole('button').filter({hasText:/任务|事项/}).first()
  await expect(fold).toHaveAttribute('aria-expanded','false')
  await expect(dock(page).getByText(testTask,{exact:true})).toHaveCount(0)
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded','true')
  await expect(dock(page).getByText(testTask,{exact:true})).toBeVisible()
  await expect(dock(page).getByText(runningTask,{exact:true})).toBeVisible()
  const pendingRow=dock(page).getByRole('listitem').filter({hasText:testTask})
  await expect(pendingRow).toHaveCount(1)
  await expect(pendingRow.getByRole('img',{name:'待确认'})).toBeVisible()
  await expect(pendingRow.getByRole('button')).toHaveCount(4)
  await expect(pendingRow.getByRole('button',{name:'引用续办'})).toBeVisible()
  await expect(pendingRow.getByRole('button',{name:'定位原消息'})).toBeVisible()
  await expect(dock(page).getByRole('button',{name:/^(?:补充|定位|暂停|继续执行|提交补充)$/u})).toHaveCount(0)
  await expect(dock(page).locator('textarea,input,form,select')).toHaveCount(0)
  await expect(dock(page).getByRole('button',{name:'在会话中查看',exact:true})).toHaveCount(0)
  await pendingRow.getByRole('button',{name:/查看详情/u}).first().click()
  const details=page.locator('[data-sidebar-right-session]')
  await expect(details.getByRole('heading',{name:testTask,exact:true})).toBeVisible()
  await capture(page,info,'M9-恢复后原生任务入口查看详情-1280×820')
  await details.getByRole('button',{name:'暂停新工作',exact:true}).click()
  await expect.poll(()=>fixtureTaskState(profile.home,persisted.pending)).toEqual({task:{intent:'pause',revision:2},followups:[]})
  await expect(details.getByRole('button',{name:'恢复推进',exact:true})).toBeVisible()
  await expect(details.getByRole('button',{name:'定位原消息',exact:true})).toBeVisible()
  const supplement=details.getByRole('button',{name:'补充任务',exact:true})
  await supplement.click()
  await expect(details.getByText('补充至 @'+persisted.pending,{exact:true})).toBeVisible()
  const draft=details.getByRole('textbox',{name:'补充要求'})
  await expect(draft).toBeFocused()
  await draft.fill('只核对选中任务，不启动其他作业。')
  await draft.press('Enter')
  await expect(details.getByRole('button',{name:'提交补充'})).toBeFocused()
  expect(fixtureTaskState(profile.home,persisted.pending).followups).toEqual([])
  await details.getByText('添加工作区材料',{exact:true}).click()
  await details.getByRole('textbox',{name:'材料文件路径'}).fill(materialPath)
  await details.getByRole('button',{name:'添加',exact:true}).click()
  await expect(details.getByText(materialPath,{exact:true})).toBeVisible()
  await expect(dock(page).locator('textarea,input,form,select')).toHaveCount(0)
  const otherRow=dock(page).getByRole('listitem').filter({hasText:runningTask})
  await otherRow.getByRole('button',{name:/查看详情/u}).first().click()
  await expect(details.getByRole('heading',{name:runningTask,exact:true})).toBeVisible()
  await supplement.click()
  await expect(draft).toHaveValue('')
  await expect(details.getByText('添加工作区材料',{exact:true})).toBeVisible()
  await draft.fill('仅限第二项的草稿')
  await pendingRow.getByRole('button',{name:/查看详情/u}).first().click()
  await expect(details.getByRole('heading',{name:testTask,exact:true})).toBeVisible()
  await supplement.click()
  await expect(draft).toHaveValue('只核对选中任务，不启动其他作业。')
  await expect(details.getByText('添加工作区材料（1）',{exact:true})).toBeVisible()
  await expect(assistantInput(page)).toHaveText('')
  await capture(page,info,'M9-右栏补充与只读清单-1280×820')
  await details.getByRole('button',{name:'提交补充',exact:true}).click()
  await expect.poll(()=>fixtureTaskState(profile.home,persisted.pending)).toMatchObject({task:{intent:'pause',revision:2},
    followups:[{state:'queued',content:'只核对选中任务，不启动其他作业。'}]})
  await expect(details.getByText('补充说明已提交。',{exact:true})).toBeVisible()
  expect(fixtureFollowupMaterials(profile.home,persisted.pending)).toEqual([
   {sessionId:identity,path:expect.stringMatching(/^materials\/snapshot-.*\.md$/u),sha256:expect.stringMatching(/^[a-f0-9]{64}$/u)},
  ])
  expect(fixtureFollowupMaterials(profile.home,persisted.other)).toEqual([])
  await capture(page,info,'M9-助手展开任务-1280×820')
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded','false')
  await expect(dock(page).getByText(testTask,{exact:true})).toHaveCount(0)

  // The locked native host shows the Session panel toggle for a transcript,
  // not the blank hero. Start an actual local test exchange through its editor.
  peer.release()
  await assistantInput(page).fill('M9 核对原生会话中的任务面板')
  await assistantInput(page).press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:/^M9 本地首轮进行中 · 回执完整$/u})).toBeVisible()
  // The assistant uses audited Router inputs, not a chat context meter.
  expect(peer.posts().filter(post=>post.model===routerModel)).toHaveLength(1)
  await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
  await expect(page.locator('[data-composer-dock] > span[style*="--dsh-context-"]:visible')).toHaveCount(0)
  await assertSingleList()
  await expect(nativePanel(page)).toHaveCount(1)
  await nativePanel(page).click()
  await expect(nativePanel(page)).toHaveAttribute('aria-expanded','true')
  await expect(tree(page)).toBeVisible()
  const owner=tree(page).locator(':scope > ul > li').filter({hasText:testTask})
  await expect(owner).toHaveCount(1)
  await expect(owner.getByText(testTask,{exact:true})).toBeVisible()
  const compactJob=testJob.length>10?`${testJob.slice(0,4)}…${testJob.slice(-4)}`:testJob
  const nested=owner.locator('ul > li').filter({hasText:compactJob})
  await expect(nested).toHaveCount(1)
  await expect(nested.getByText('远端作业 '+compactJob,{exact:true})).toBeVisible()
  await expect(otherOpsUnderWrongTask(tree(page),runningTask,compactJob)).toHaveCount(0)
  await expect(otherOpsUnderWrongTask(tree(page),runningTask,testJob)).toHaveCount(0)
  await capture(page,info,'M9-原生会话面板两级-1280×820')
  await owner.getByRole('button',{name:'查看详情：'+testTask,exact:true}).click()
  await expect(details.getByRole('heading',{name:testTask,exact:true})).toBeVisible()
  await nativePanel(page).click()

  await expect(summary(page)).toHaveCount(0)
  const route=policyCombo(page)
  await expect(route).toHaveAttribute('aria-haspopup','menu')
  await route.focus()
  await route.press('ArrowDown')
  const smart=page.getByRole('menuitem',{name:'智能路由',exact:true})
  const single=page.getByRole('menuitem',{name:'单模型',exact:true})
  await expect(smart).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(single).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(smart).toBeFocused()
  await expect(summary(page)).toBeVisible()
  await expect(summary(page)).toContainText('路由')
  await expect(summary(page)).toContainText('执行')
  await expect(summary(page)).toContainText('评测')
  const settings=page.getByRole('menuitem',{name:/^配置/u})
  await expect(settings).toBeInViewport({ratio:1})
  const area=await settings.boundingBox()
  expect(area).not.toBeNull()
  expect(area!.x+area!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await capture(page,info,'M9-输入区策略菜单-1280×820')
  await page.keyboard.press('Escape')
  await expect(summary(page)).toHaveCount(0)
  await expect(route).toBeFocused()
  await route.click()
  await expect(summary(page)).toBeVisible()
  // An upward menu can legitimately overlap the editor center. Pick an
  // uncovered point inside the real editor to exercise outside dismissal.
  await assistantInput(page).click({position:{x:12,y:12},timeout:8000})
  await expect(summary(page)).toHaveCount(0)
  await expect(assistantInput(page)).toBeFocused()
  await route.press('ArrowDown')
  await expect(smart).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(single).toBeFocused()
  // Delay only delivery of the real RPC response. The picker must remain
  // focusable and ignore another activation until the staged result arrives.
  const stage='**/api/cluskit.ui/stagePolicy'
  let releaseStage!:()=>void
  const stagedResponse=new Promise<void>(resolve=>{releaseStage=resolve})
  const stagedRequests:string[]=[]
  // Check the actual browser response, not just route.fetch() or a POST.
  // A failure must distinguish a rejected write from a stale state refresh.
  const expectedRows=[{mode:'staged_routing',active:1,revision:1},{mode:'single_model',active:0,revision:2}]
  const current=()=>persistedPolicy(profile.home)
  expect(current()).toEqual(expectedRows.slice(0,1))
  let stageRequest:{rpcId:string;method:string;payload:{args:{request:{sessionId:string;mode:string;expectedRevision:number}}}}|undefined
  let stageAck:unknown,refreshAck:unknown
  page.on('request',r=>{
   if(new URL(r.url()).pathname!=='/api/cluskit.ui/stagePolicy')return
   stagedRequests.push(r.method())
   stageRequest=r.postDataJSON() as NonNullable<typeof stageRequest>
   const q=stageRequest.payload.args.request
   observe('stage-request',{rpcId:stageRequest.rpcId,owner:q.sessionId===identity,mode:q.mode,expectedRevision:q.expectedRevision})
  })
  page.on('requestfailed',r=>{
   const path=new URL(r.url()).pathname
   if(path==='/api/cluskit.ui/stagePolicy'||path==='/api/cluskit.ui/state')observe('request-failed',{path,error:r.failure()?.errorText})
  })
  page.on('response',async r=>{
   const path=new URL(r.url()).pathname
   if(path!=='/api/cluskit.ui/stagePolicy'&&path!=='/api/cluskit.ui/state')return
   try{
    const body=await r.json(),result=body.result,policy=result?.value?.policy??result?.value
    const receipt={status:r.status(),rpcId:body.rpcId,ok:result?.ok,revision:policy?.revision,
     active:policy?.active?.mode,next:policy?.effectiveNext?.mode,error:result?.error?.code}
    observe(path,receipt)
    if(path==='/api/cluskit.ui/stagePolicy')stageAck=receipt
    else if(refreshStarted&&receipt.revision===2)refreshAck=receipt
   }catch{observe('response-unreadable',{path,status:r.status()})}
  })
  // Hold only the subsequent read response. The real write receipt already
  // contains the confirmed next policy and must not wait on a second RPC.
  const stateRoute='**/api/cluskit.ui/state'
  let releaseRead!:()=>void,refreshStarted=false
  const heldRead=new Promise<void>(resolve=>{releaseRead=resolve})
  await page.route(stateRoute,async request=>{
   if(!stageRequest||refreshStarted){await request.continue();return}
   refreshStarted=true
   observe('refresh-start')
   const response=await request.fetch()
   observe('refresh-held',{status:response.status()})
   await heldRead
   await request.fulfill({response})
  })
  await page.route(stage,async intercepted=>{
   const response=await intercepted.fetch()
   await stagedResponse
   await intercepted.fulfill({response})
  },{times:1})
  try{
   await page.keyboard.press('Enter')
   await expect(route).toHaveAttribute('aria-disabled','true')
   await expect(route).toBeFocused()
   await route.press('Enter')
   await expect(summary(page)).toHaveCount(0)
   await expect.poll(()=>stagedRequests).toEqual(['POST'])
  }finally{observe('release-response');releaseStage()}
  try{
   expect(stageRequest).toMatchObject({method:'cluskit.ui/stagePolicy',rpcId:expect.any(String),
    payload:{args:{request:{sessionId:identity,mode:'single_model',expectedRevision:1}}}})
   await expect.poll(()=>stageAck).toBeDefined()
   expect(stageAck).toMatchObject({status:200,rpcId:stageRequest!.rpcId,ok:true,revision:2,active:'staged_routing',next:'single_model'})
   await expect(route).toContainText('单模型')
   await expect.poll(()=>refreshStarted).toBe(true)
   observe('confirmed-picker-before-read')
  }finally{observe('release-refresh');releaseRead()}
  // Wait for actual browser delivery before removing interception.
  await expect.poll(()=>refreshAck).toMatchObject({status:200,ok:true,revision:2,active:'staged_routing',next:'single_model'})
  await page.unroute(stateRoute)
  await expect(summary(page)).toHaveCount(0)
  await expect(route).toBeFocused()
  expect(stagedRequests).toEqual(['POST'])
  await expect.poll(current).toEqual(expectedRows)
  observe('picker-updated',{rows:current()})
  // A click stages the next turn; it does not overwrite the active row.
  // The streaming case below exercises the native adapter through a local peer.
  await capture(page,info,'M9-下一回合模型策略-1280×820')
  await ordinarySession(page)
  if(await nativePanel(page).isVisible()){
   await nativePanel(page).click()
   await expect(tree(page)).toHaveCount(0)
  }
  await capture(page,info,'M9-普通会话无运维节点-1280×820')
  await assistant(page)
  expect(assistantIdentity(profile.home)).toBe(identity)
  await expect(policyCombo(page)).toContainText('单模型')
  expect(current()).toEqual(expectedRows)
  expect(stagedRequests).toEqual(['POST'])
  await assertSingleList()
  observe('reopened',{rows:current()})
  expect(host.logs()).not.toMatch(/skipping incompatible|uncaught exception/i)
 }catch(e){
  const state=await Promise.resolve().then(()=>assistantIdentity(profile.home)).catch(()=>null)
  const logs='assistant authority created: '+Boolean(state)+'\n'+browserLogs()+'\n'+(host?.logs()??'')
  await info.attach('M9 sanitized host and browser failure', {body:Buffer.from(logs),contentType:'text/plain'})
  throw e
 }finally{
  // Playwright's post-teardown snapshot can show Reconnecting simply
  // because the fixture just closed the host. Sample before that boundary.
  try{
   const ui=await page.evaluate(()=>({
    reconnecting:!!document.querySelector('button[aria-label="Reconnecting, reconnect now"]'),
    label:document.querySelector('[data-testid="cluskit-policy"] button')?.getAttribute('aria-label'),
   })).catch(()=>null)
   const rows=await Promise.resolve().then(()=>persistedPolicy(profile.home)).catch(()=>null)
   observe('before-close',{ui,rows})
   await info.attach('M9-policy-timeline.json',{body:Buffer.from(JSON.stringify(timeline,null,2)),contentType:'application/json'})
  }finally{await host?.close()}
  await peer?.close()
  await profile.close()
 }
})

test('native restore quarantine banner is limited to the persisted assistant and keeps the ordinary composer available',async({page,context},info)=>{
 const browserLogs=browserTrace(page)
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await newNativeSession(page).click()
  await noOps(page)
  await assistant(page)
  const id=assistantIdentity(profile.home)!
  expect(id).toBeTruthy()
  await page.goto('about:blank')
  await host.close();host=undefined
  await fixtureHistory(profile.home,id,{quarantine:true})
  host=await startHost(profile)
  await openWithAuth(page,context,host,false)
  await assistant(page)
  await expect(banner(page)).toBeVisible()
  await expect(banner(page)).toContainText(/恢复隔离|待核对/u)
  await expect(banner(page).getByRole('button',{name:'解除隔离'})).toBeVisible()
  await expect(assistantInput(page)).toBeDisabled()
  await expect(policyCombo(page)).toBeDisabled()
  await capture(page,info,'M9-仅助手恢复隔离-1280×820')
  await expect(dock(page)).toHaveCount(1)
  await expect(page.locator('.cluskit-composer-stack').getByRole('button',{name:'运维任务',exact:true})).toHaveCount(0)
  await ordinarySession(page)
  await assistant(page)
  await expect(banner(page)).toBeVisible()
  expect(assistantIdentity(profile.home)).toBe(id)
 }catch(e){
  const state=await Promise.resolve().then(()=>assistantIdentity(profile.home)).catch(()=>null)
  const logs='assistant authority created: '+Boolean(state)+'\n'+browserLogs()+'\n'+(host?.logs()??'')
  await info.attach('M9 sanitized host and browser failure', {body:Buffer.from(logs),contentType:'text/plain'})
  throw e
 }finally{
  await host?.close()
  await profile.close()
 }
})

test('browser policy change leaves a real in-flight host stream intact and selects the next model on the next turn',async({page,context},info)=>{
 const browserLogs=browserTrace(page)
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  const prompt='本地首轮验证，不访问外部节点'
  peer=await prepareOfflineAdapter(profile.home,{routerProposal:(messages,model)=>policyProposal(messages,prompt,
   model===routerModel?'旧策略回执不得入账':'M9 本地下回合 · 回执完整')})
  const transport=peer
  host=await startHost(profile, fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await newNativeSession(page).click()
  await noOps(page)
  await assistant(page)
  await page.goto('about:blank')
  await host.close();host=undefined

  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await assistant(page)
  await fixtureAssistantOnlyTool(profile.home,page,assistantIdentity(profile.home)!)
  const composer=assistantInput(page)
  await composer.fill(prompt)
  await composer.press('Enter')
  await expect.poll(transport.receipts,{timeout:10_000}).toEqual([{model:routerModel,phase:'enter'}])
  await expect(page.getByText('旧策略回执不得入账',{exact:true})).toHaveCount(0)

  await chooseMenuItem(page,policyCombo(page),'单模型')
  await expect(policyCombo(page)).toContainText('单模型')
  await expect.poll(()=>persistedPolicy(profile.home)).toEqual([
    {mode:'staged_routing',active:1,revision:1},{mode:'single_model',active:0,revision:2},
  ])
  await expect(page.getByText('旧策略回执不得入账',{exact:true})).toHaveCount(0)
  expect(await transport.receipts()).toEqual([{model:routerModel,phase:'enter'}])
  await capture(page,info,'M9-正在流式输出时暂存新策略-1280×820')
  transport.release()
  // The original stream completes. A result carrying the superseded policy
  // cannot be promoted or automatically replayed on the new model.
  const summary=page.locator('[data-cluskit-message-status]').filter({hasText:'发送中断，未自动重试'})
  await expect(summary).toBeVisible()
  await expect(summary.getByRole('button',{name:'查看发送记录',exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:/结束第 .* 次中断请求|重试所选消息/u})).toHaveCount(0)
  await summary.getByRole('button',{name:'查看发送记录',exact:true}).click()
  const recoveryPane=page.locator('[data-sidebar-right-session] [data-cluskit-dock-tab="cluskit-router-recovery"]')
  await expect(recoveryPane).toHaveAccessibleName('消息处理记录')
  await expect(recoveryPane).toBeFocused()
  const reconcile=recoveryPane.getByRole('button',{name:'结束第 1 次中断请求',exact:true})
  await expect(reconcile).toBeVisible()
  await expect(page.getByText('旧策略回执不得入账',{exact:true})).toHaveCount(0)
  await expect.poll(transport.receipts).toEqual([{model:routerModel,phase:'enter'},{model:routerModel,phase:'complete'}])

  await reconcile.click()
  await expect(reconcile).toHaveCount(0)
  expect(transport.posts()).toHaveLength(1)
  await recoveryPane.getByRole('checkbox',{name:prompt}).check()
  await recoveryPane.getByRole('button',{name:'重试所选消息',exact:true}).click()
  await expect(page.getByText('M9 本地下回合 · 回执完整',{exact:true})).toBeVisible()
  await expect.poll(transport.receipts).toEqual([
    {model:routerModel,phase:'enter'},{model:routerModel,phase:'complete'},
    {model:workerModel,phase:'enter'},{model:workerModel,phase:'complete'},
  ])
  await expect.poll(()=>persistedPolicy(profile.home)).toEqual([{mode:'single_model',active:1,revision:2}])
  const posts=transport.posts()
  expect(posts).toHaveLength(2)
  // Router gets only its three coordination tools; even authorized MCP
  // tools may not be injected into its private decision requests.
  for(const post of posts){
   expect(post).toMatchObject({privateSection:true,output:4096,ordinary:false})
   expect([...post.tools].sort()).toEqual(['assistant_router_asset_fact','assistant_router_platform_catalog','assistant_router_propose','assistant_router_read','assistant_router_search','assistant_router_task_summary'])
  }
  expect(physicalPostReceipts(profile.home)).toEqual(posts.map(({bytes,sha256,output})=>({bytes,sha256,output})))
  await capture(page,info,'M9-下回合仅用新策略-1280×820')

  // Always send through the genuine *ordinary* native model runner: the
  // fixture observes actual outgoing Messages, not a private flat tool list.
  await ordinarySession(page)
  await page.getByRole('button',{name:/^Select model$|^选择模型$/i}).click()
  await page.getByRole('menuitemradio',{name:workerModel,exact:true}).click()
  await expect(page.getByRole('button',{name:/Select model, current fixture-worker|选择模型.*fixture-worker/i})).toBeVisible()
  await nativeComposer(page).fill('M9 普通会话工具隔离检查')
  await nativeComposer(page).press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:/^M9 普通会话回执 · 回执完整$/u})).toBeVisible()
  const ordinary=transport.posts().filter(post=>post.ordinary)
  // The native title helper may also see this message; the actual AgentLoop
  // has native tools, while every matching outbound request must exclude MCP.
  expect(ordinary.some(post=>post.tools.length>0&&post.model===workerModel)).toBe(true)
  expect(ordinary.every(post=>!post.privateSection)).toBe(true)
  expect(ordinary.flatMap(post=>post.tools).filter(name=>/^mcp__|^cluskit\./u.test(name))).toEqual([])
  await capture(page,info,'M9-普通会话真实回执无运维区-1280×820')
  expect(physicalPostReceipts(profile.home)).toHaveLength(2)
 }catch(e){
  const state=await Promise.resolve().then(()=>assistantIdentity(profile.home)).catch(()=>null)
  const logs='assistant authority created: '+Boolean(state)+'\n'+browserLogs()+'\n'+(host?.logs()??'')
  await info.attach('M9 sanitized host and browser failure', {body:Buffer.from(logs),contentType:'text/plain'})
  throw e
 }finally{
  await host?.close()
  await peer?.close()
  await profile.close()
 }
})


test('one native task list survives a card-free hero, first submission and return from ordinary sessions',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 const prompt='仅核对任务清单布局',reply='本地布局回执 · 不派发作业'
 const seat=page.locator('.cluskit-composer-stack')
 const title='已保存的只读任务'
 const normalDraft='仅属于普通会话'
 const checkList=async()=>{
  await expect(seat.getByTestId('cluskit-todo-panel')).toHaveCount(1)
  await expect(seat.getByRole('button',{name:'运维任务',exact:true})).toHaveCount(0)
  await expect(seat.getByTestId('cluskit-activity-tree')).toHaveCount(0)
  await expect(assistantInput(page)).toHaveCount(1)
  const fold=dock(page).getByRole('button',{name:/^任务/u})
  if(await fold.getAttribute('aria-expanded')!=='true')await fold.press('Enter')
  const row=dock(page).getByRole('listitem').filter({hasText:title})
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('button')).toHaveCount(4)
  await expect(row.getByRole('button',{name:'查看详情：'+title,exact:true})).toBeVisible()
  return fold
 }
 try{
  peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>policyProposal(messages,prompt,reply)})
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await assistant(page)
  const identity=assistantIdentity(profile.home)!
  expect(identity).toBeTruthy()
  await page.goto('about:blank')
  await host.close();host=undefined
  // An independent task, no benchmark operation and therefore no regenerated chart card.
  const db=new OpsDatabase(join(profile.home,'cluskit','ops.db'),false)
  try{new TaskControl(db).createTask(identity,title,'discovery')}finally{db.close()}
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await assistant(page)
  await expect(page.locator('[data-conversation-content]')).toHaveAttribute('data-content-phase','hero')
  await expect(dock(page)).toBeVisible()
  await expect(dock(page)).not.toContainText('0 项')
  await expect(page.locator('[data-action-card]')).toHaveCount(0)
  await capture(page,info,'M9-空白助手已有任务')
  const fold=await checkList()
  await dock(page).getByRole('button',{name:'查看详情：'+title,exact:true}).click()
  await expect(page.locator('[data-sidebar-right-session]').getByRole('heading',{name:title,exact:true})).toBeVisible()
  await fold.click()
  peer.release()
  await assistantInput(page).fill(prompt)
  await assistantInput(page).press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:reply})).toBeVisible()
  await expect(page.locator('[data-conversation-content]')).not.toHaveAttribute('data-content-phase','hero')
  await checkList()
  await ordinarySession(page)
  await nativeComposer(page).fill(normalDraft)
  await assistant(page)
  expect(assistantIdentity(profile.home)).toBe(identity)
  await expect(assistantInput(page)).not.toHaveText(normalDraft)
  await checkList()
  expect(peer.posts().filter(post=>post.model===routerModel)).toHaveLength(1)
  await capture(page,info,'M9-首条消息后返回原任务')
 }finally{await host?.close();await peer?.close();await profile.close()}
})
