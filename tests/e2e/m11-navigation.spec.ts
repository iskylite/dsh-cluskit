import {expect,test} from '@playwright/test'
import {newNativeSession,nativeComposer,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'
import {openOrdinary} from './m10-support.ts'

test('G7: assistant opens exact native section, keyboard switches four views, ordinary scope cannot trigger settings deep link',async({page,context})=>{
 const profile=await privateProfile()
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try {
  peer=await prepareOfflineAdapter(profile.home)
  host=await startHost(profile,fixtureCredential)
  page.setDefaultTimeout(10000)
  await openWithAuth(page,context,host,true)
  await newNativeSession(page).click()
  await expect(nativeComposer(page)).toBeVisible()
  const settings=page.locator('[data-shortcut-modal=settings]')
  await page.getByTestId('cluskit-assistant-entry').click()
  const policy=page.getByTestId('cluskit-policy')
  await expect(policy).toBeVisible({timeout:14000})
  await expect(page.getByTestId('cluskit-policy-summary')).toHaveCount(0)
  const taskDock=page.getByTestId('cluskit-todo-panel')
  // This isolated assistant starts empty. Only populated task lists are rendered.
  await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeEditable()
  await expect(taskDock).toHaveCount(0)
  await expect(page.getByRole('button',{name:'在会话中查看',exact:true})).toHaveCount(0)
  await policy.getByRole('button',{name:/^路由策略/u}).click()
  await expect(page.getByTestId('cluskit-policy-summary')).toBeVisible()
  await page.getByRole('menuitem',{name:/^配置/u}).click()
  await expect(settings).toHaveCount(1)
  await expect(settings.getByRole('tab',{name:'模型与并发策略'})).toHaveAttribute('aria-selected','true')
  await expect(settings.getByRole('button',{name:'Cluskit 运维',exact:true})).toHaveAttribute('aria-current','true')
  await expect(settings.getByRole('tab')).toHaveCount(5)
  const tabs=settings.getByRole('tablist',{name:'Cluskit 运维设置'})
  await tabs.getByRole('tab',{name:'模型与并发策略'}).focus()
  await page.keyboard.press('ArrowRight')
  await expect(tabs.getByRole('tab',{name:'Skill 管理'})).toBeFocused()
  await expect(settings.getByTestId('cluskit-settings-skills')).toBeVisible()
  await page.keyboard.press('End')
  await expect(tabs.getByRole('tab',{name:'备份与恢复'})).toHaveAttribute('aria-selected','true')
  await expect(page.getByTestId('cluskit-settings-backup')).toBeVisible()
  await page.keyboard.press('Home')
  await expect(tabs.getByRole('tab',{name:'MCP 与能力开放'})).toBeFocused()
  const rect=await settings.boundingBox()
  expect(rect).not.toBeNull()
  expect(rect?.width).toBe(824)
  expect(rect!.y+rect!.height).toBeLessThanOrEqual(820)
  for(const width of [1280,760]){
   await page.setViewportSize({width,height:820})
   for(const tab of ['MCP 与能力开放','基线与组合模板','模型与并发策略','Skill 管理','备份与恢复']){
    const target=tabs.getByRole('tab',{name:tab,exact:true})
    await target.click()
    await expect(target).toHaveAttribute('aria-selected','true')
    const pane=settings.getByRole('tabpanel',{name:tab,exact:true})
    await expect(pane).toBeVisible()
    await expect(pane.locator('select,option,optgroup,details,summary')).toHaveCount(0)
    await expect.poll(()=>pane.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1)
    await expect.poll(()=>settings.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1)
    await expect(settings).toBeInViewport({ratio:1})
   }
  }
  await page.setViewportSize({width:1280,height:820})
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await openOrdinary(page)
  const claimed=await page.evaluate(()=>!window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'policy'},cancelable:true})))
  expect(claimed).toBe(false)
  await expect(settings).toHaveCount(0)
  await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
 }finally{await host?.close();await peer?.close();await profile.close()}
})
