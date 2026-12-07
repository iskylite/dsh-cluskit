import {expect,test,type Page} from '@playwright/test'
import {attachLiveNavigation,awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'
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
const route=(model:string)=>JSON.stringify([offlineProvider,model])
const combo=(p:Page,field:'路由模型（Router）'|'执行模型（Worker）'|'评测模型（Eval）')=>view(p).getByRole('combobox',{name:field,exact:true})
function policyRows(home:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{return db.prepare('SELECT mode,revision,worker_model_ref AS worker,is_active_assistant AS active FROM model_routing_policies ORDER BY is_active_assistant DESC').all()}
 finally{db.close()}
}

test('G7 模型设置：相同原生目录、真实零工具试答、两窗冲突不丢草稿、仅下一回合生效',async({page,context},info)=>{
 const profile=await privateProfile()
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 let second:Page|undefined
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  peer=await prepareOfflineAdapter(profile.home)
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
  await expect(combo(page,'执行模型（Worker）').locator('option').filter({hasText:workerModel})).toHaveCount(1)
  await expect(combo(page,'执行模型（Worker）').locator('option').filter({hasText:routerModel})).toHaveCount(1)
  second=await context.newPage()
  await second.goto(host.origin,{waitUntil:'domcontentloaded'})
  await expect(newNativeSession(second)).toBeVisible()
  // The static toolbar precedes the connected workspace list, especially in a second renderer.
  await expect(second.getByRole('treeitem').filter({has:second.getByText(/^Default workspace$|^默认工作区$/iu)}).first()).toBeVisible()
  await expect(second.getByRole('button',{name:/^(?:Access mode, current:|访问模式)/iu})).toBeVisible()
  await openPolicy(second)

  // Window 1 edits a draft and explicitly requests a private no-tools trial.
  await view(page).getByRole('radio',{name:/单模型统一执行/}).check()
  await combo(page,'执行模型（Worker）').selectOption(route(workerModel))
  expect(peer.posts()).toHaveLength(0)
  await view(page).getByRole('button',{name:'试答连通性'}).click()
  await expect(view(page).getByRole('group',{name:'确认试答'})).toBeVisible()
  expect(peer.posts()).toHaveLength(0)
  await view(page).getByRole('button',{name:'确认发送试答'}).click()
  await expect(view(page).getByRole('list',{name:'连通性结果'})).toContainText('收到实际回复',{timeout:20000})
  expect(peer.posts()).toHaveLength(1)
  expect(peer.posts()[0]).toMatchObject({model:workerModel,output:256,tools:[],privateSection:false,ordinary:false})
  expect(policyRows(profile.home)).toEqual([baseline])

  // Window 2 saves a new revision first. Window 1 cannot silently overwrite it.
  await view(second).getByRole('radio',{name:/仅确定性查询/}).check()
  await view(second).getByRole('button',{name:/保存策略/}).click()
  await expect(view(second).getByText(/策略已保存/)).toBeVisible()
  await view(page).getByRole('button',{name:/保存策略/}).click()
  await expect(view(page).getByRole('alert').filter({hasText:'当前草稿已保留'})).toBeVisible({timeout:15000})
  await expect(combo(page,'执行模型（Worker）')).toHaveValue(route(workerModel))
  expect(policyRows(profile.home)).toMatchObject([baseline,{active:0,mode:'deterministic_only',worker:baseline.worker}])
  await page.screenshot({path:info.outputPath('M11-模型策略冲突保留草稿.png')})

  await view(page).getByRole('button',{name:'保留草稿并核对新版'}).click()
  await expect(combo(page,'执行模型（Worker）')).toHaveValue(route(workerModel))
  await view(page).getByRole('button',{name:/保存策略/}).click()
  await expect(view(page).getByText(/策略已保存/)).toBeVisible()
  expect(policyRows(profile.home)).toMatchObject([baseline,{active:0,mode:'single_model',worker:offlineProvider+'/'+workerModel}])
  await view(page).getByRole('button',{name:/前往「模型」添加/}).click()
  await expect(page.getByRole('dialog',{name:/^settings$|^设置$/i}).getByRole('button',{name:/^models$|^模型$/i})).toHaveAttribute('aria-current','true')
  await expect(view(page)).toHaveCount(0)
  await page.keyboard.press('Escape')

  const composer=nativeComposer(page).first()
  await composer.fill('M11 下回合模型切换真实验证')
  await composer.press('Enter')
  await expect(page.getByText(/M9 本地下回合/).first()).toBeVisible({timeout:20000})
  expect(policyRows(profile.home)).toMatchObject([{active:1,mode:'single_model',worker:offlineProvider+'/'+workerModel}])
  expect(peer.posts().some(p=>p.model===workerModel&&p.privateSection)).toBe(true)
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
