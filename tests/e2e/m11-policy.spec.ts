import {expect,test,type Locator,type Page} from '@playwright/test'
import {chooseMenuItem} from './native-controls.ts'
import {attachLiveNavigation,awaitNativeWorkspace,openSettingsPage,policyProposal} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {newNativeSession,nativeComposer,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,offlineProvider,prepareOfflineAdapter,routerModel,workerModel} from './m9-support-provider.ts'

const view=(p:Page)=>p.getByTestId('cluskit-policy-settings')
async function openPolicy(page:Page){
 await openSettingsPage(page,'policy',{settleFirstRun:true})
 await expect(view(page).getByRole('button',{name:'刷新模型目录'})).toBeVisible({timeout:15000})
}
const worker=(p:Page)=>view(p).getByRole('button',{name:/^2\. 任务执行模型(?:（Worker）)?(?:：|$)/u})
const longName='FixtureWorkerProductionValidationLongModelLabel_A12345678901234567890123456789012345678901234567890'
async function hasNoHorizontalOverflow(modal:Locator,pane:Locator){
 await expect(modal).toBeInViewport({ratio:1})
 await expect(pane).toBeVisible()
 await expect.poll(()=>pane.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1)
 await expect.poll(()=>modal.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1)
}
function policyRows(home:string){
 const db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true})
 try{return db.prepare('SELECT mode,revision,worker_model_ref AS worker,is_active_assistant AS active FROM model_routing_policies ORDER BY is_active_assistant DESC').all()}
 finally{db.close()}
}

test('G7 模型设置：相同原生目录、真实零工具试答、两窗冲突不丢草稿、仅下一回合生效',async({page,context},info)=>{
 const profile=await privateProfile()
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 let second:Page|undefined
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  const prompt='M11 下回合模型切换真实验证',reply='M9 本地下回合 · 回执完整'
  peer=await prepareOfflineAdapter(profile.home,{workerName:longName,routerProposal:messages=>policyProposal(messages,prompt,reply)})
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await newNativeSession(page).click()
  await expect(nativeComposer(page).first()).toBeVisible()
  await expect(view(page)).toHaveCount(0)
  await expect(page.getByTestId('cluskit-assistant-entry')).toBeVisible()
  await openAssistant(page)
  await expect(page.getByTestId('cluskit-policy').first()).toBeVisible()
  const baseline=policyRows(profile.home)[0]!
  await openPolicy(page)
  const modal=page.getByRole('dialog',{name:/^(?:Settings|设置)$/iu})
  const picker=worker(page)
  const longOption=page.getByRole('menuitem',{name:new RegExp('^'+longName+' · ','u')})
  await expect(picker).toHaveAttribute('aria-haspopup','menu')
  await picker.click()
  await expect(longOption).toHaveCount(1)
  await expect(page.getByRole('menuitem',{name:/^fixture-router · /u})).toHaveCount(1)
  await expect(longOption).toContainText(longName)
  await expect(longOption).toBeInViewport({ratio:1})
  await page.keyboard.press('Escape')
  await expect(longOption).toHaveCount(0)
  await expect(picker).toBeFocused()
  second=await context.newPage()
  await second.goto(host.origin,{waitUntil:'domcontentloaded'})
  await expect(newNativeSession(second)).toBeVisible()
  // The static toolbar precedes the connected workspace list, especially in a second renderer.
  await expect(second.getByRole('treeitem').filter({has:second.getByText(/^Default workspace$|^默认工作区$/iu)}).first()).toBeVisible()
  await expect(second.getByRole('button',{name:/^(?:Access mode, current:|访问模式)/iu})).toBeVisible()
  await openPolicy(second)

  // Window 1 edits a draft and explicitly requests a private no-tools trial.
  const mode=view(page).getByRole('button',{name:/^默认调度模式：/u})
  await expect(view(page).getByRole('group',{name:'默认调度模式与生效边界'})).toHaveAccessibleDescription(/路由模型快速分拣意图并派发.*问答与任务共用同一个模型.*不调用模型/u)
  await chooseMenuItem(page,mode,'单模型')
  await expect(mode).toHaveAccessibleName('默认调度模式：单模型')
  await expect(view(page).getByRole('button',{name:/^1\. 主助手协调模型(?:（Router）)?：/u})).toBeDisabled()
  await chooseMenuItem(page,picker,new RegExp('^'+longName+' · ','u'))
  await expect(picker).toHaveAccessibleName(new RegExp(longName,'u'))
  for(const width of [1280,760]){
   await page.setViewportSize({width,height:820})
   await hasNoHorizontalOverflow(modal,view(page))
   await expect(picker).toBeInViewport({ratio:1})
   await expect(picker).toHaveAttribute('title',new RegExp(longName,'u'))
   await picker.press('ArrowDown')
   await expect(longOption).toBeVisible()
   await expect(longOption).toHaveAccessibleName(new RegExp(longName,'u'))
   await expect(longOption).toBeInViewport({ratio:1})
   await expect.poll(()=>longOption.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1)
   await page.screenshot({path:info.outputPath(`M11-完整模型名菜单-${width}x820.png`),animations:'disabled'})
   await page.keyboard.press('Escape')
   await expect(longOption).toHaveCount(0)
   await expect(picker).toBeFocused()
  }
  await page.setViewportSize({width:1280,height:820})
  expect(peer.posts()).toHaveLength(0)
  await view(page).getByRole('button',{name:'测试连通性'}).click()
  await expect(view(page).getByRole('group',{name:'确认测试连通性'})).toBeVisible()
  expect(peer.posts()).toHaveLength(0)
  await view(page).getByRole('button',{name:'确认发送测试'}).click()
  await expect(view(page).getByRole('list',{name:'连通性结果'})).toContainText('收到实际回复',{timeout:20000})
  expect(peer.posts()).toHaveLength(1)
  expect(peer.posts()[0]).toMatchObject({model:workerModel,output:256,tools:[],privateSection:false,ordinary:false})
  expect(policyRows(profile.home)).toEqual([baseline])

  // Window 2 saves a new revision first. Window 1 cannot silently overwrite it.
  const otherMode=view(second).getByRole('button',{name:/^默认调度模式：/u})
  await chooseMenuItem(second,otherMode,'仅规则（不调模型）')
  await expect(otherMode).toHaveAccessibleName('默认调度模式：仅规则（不调模型）')
  await expect(worker(second)).toBeDisabled()
  await expect(view(second).getByRole('button',{name:'测试连通性'})).toBeDisabled()
  await view(second).getByRole('button',{name:/保存策略/}).click()
  await expect(view(second).getByText(/策略已保存/)).toBeVisible()
  await view(page).getByRole('button',{name:/保存策略/}).click()
  await expect(view(page).getByRole('alert').filter({hasText:'当前草稿已保留'})).toBeVisible({timeout:15000})
  await expect(picker).toHaveAccessibleName(new RegExp(longName,'u'))
  expect(policyRows(profile.home)).toMatchObject([baseline,{active:0,mode:'deterministic_only',worker:baseline.worker}])
  await page.screenshot({path:info.outputPath('M11-模型策略冲突保留草稿.png')})

  await view(page).getByRole('button',{name:'保留草稿并核对新版'}).click()
  await expect(picker).toHaveAccessibleName(new RegExp(longName,'u'))
  await view(page).getByRole('button',{name:/保存策略/}).click()
  await expect(view(page).getByText(/策略已保存/)).toBeVisible()
  expect(policyRows(profile.home)).toMatchObject([baseline,{active:0,mode:'single_model',worker:offlineProvider+'/'+workerModel}])
  await view(page).getByRole('button',{name:/前往「模型」添加/}).click()
  await expect(page.getByRole('dialog',{name:/^settings$|^设置$/i}).getByRole('button',{name:/^models$|^模型$/i})).toHaveAttribute('aria-current','true')
  await expect(view(page)).toHaveCount(0)
  await page.keyboard.press('Escape')

  const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(composer).toBeEditable()
  await composer.fill(prompt)
  await composer.press('Enter')
  await expect(page.getByText(reply,{exact:true})).toBeVisible({timeout:20000})
  expect(policyRows(profile.home)).toMatchObject([{active:1,mode:'single_model',worker:offlineProvider+'/'+workerModel}])
  expect(peer.posts()).toHaveLength(2)
  expect(peer.posts()[1]).toMatchObject({model:workerModel,ordinary:false,privateSection:true,output:4096,tools:expect.arrayContaining(['assistant_router_propose'])})
 }catch(e){
  await attachLiveNavigation(info,page,'M11 model policy live native navigation before teardown')
  if(second){
   await attachLiveNavigation(info,second,'M11 second model settings window before teardown')
   await info.attach('M11 second window: bounded structural diagnostics',{body:JSON.stringify({connectedWorkspace:await second.locator('[data-row-key^="workspace:"]').count(),settings:await view(second).count(),reading:await view(second).getByRole('status').count(),readAlert:await view(second).getByRole('alert').count(),canRetry:await view(second).getByRole('button',{name:'重新读取'}).count()}),contentType:'application/json'})
  }
  throw Error('Native M11 model policy failed. '+host?.logs().slice(-4200),{cause:e})
 }
 finally{await host?.close();await peer?.close();await profile.close()}
})
