import {test,expect} from '@playwright/test'
import {chooseMenuItem} from './native-controls.ts'
import {privateProfile,startHost,openWithAuth,nativeComposer,newNativeSession} from './m9-support.ts'

test('only the assistant panel owns its composer and task list',async({page,context})=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(profile)
  let opens=0
  page.on('request',r=>{if(new URL(r.url()).pathname==='/api/cluskit.ui/openAssistant')opens++})
  await openWithAuth(page,context,host,true)
  const entry=page.getByTestId('cluskit-assistant-entry')
  const field=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  const dock=page.getByTestId('cluskit-todo-panel')
  await expect(nativeComposer(page)).toBeVisible()
  await expect(field).toHaveCount(0)
  expect(opens).toBe(0)
  await entry.click()
  await expect(field).toBeEditable()
  await expect(page.getByRole('button',{name:'普通会话',exact:true})).toHaveCount(0)
  await expect(dock).toHaveCount(0)
  await newNativeSession(page).click()
  await expect(nativeComposer(page)).toBeVisible()
  await expect(field).toHaveCount(0)
  await page.route('**/api/cluskit.ui/state',async route=>{
   const response=await route.fetch(),json=await response.json()
   if(json.result?.value?.items)json.result.value.items=Array.from({length:4},(_,i)=>({
    id:'task-'+i,title:'巡检步骤 '+i,status:'active',reason:'queued',controlIntent:'run',
    controlRevision:1,revision:1,anchorTurnId:null,updatedAt:1,children:[],
   }))
   await route.fulfill({response,json})
  })
  await entry.click()
  await expect(field).toBeEditable()
  await expect(dock).toContainText('4 待处理')
  await expect(dock).toHaveCSS('height','36px')
  await dock.getByRole('button').first().click({timeout:3000})
  await expect(dock.getByRole('listitem')).toHaveCount(4)
  const box=async(selector:string)=>(await page.locator(selector).boundingBox())!
  const tasks=(await dock.boundingBox())!,card=await box('.cluskit-composer [data-composer-card]')
  expect(Math.abs((tasks.x-card.x)-16)).toBeLessThanOrEqual(4)
  expect(Math.abs((card.width-tasks.width)-32)).toBeLessThanOrEqual(8)
  expect(card.y-tasks.y-tasks.height).toBeGreaterThanOrEqual(4)
  // Native composer suppresses permission, plan, ordinary model selector, and bottom dock.
  await expect(page.locator('.cluskit-composer').getByRole('button',{name:/^(Select model|选择模型|Ask|Plan)/i})).toHaveCount(0)
  await expect(page.locator('.cluskit-conversation [data-composer-dock]:visible')).toHaveCount(0)
  const submissions:string[]=[]
  page.on('request',r=>{if(/\/(admitAssistant|submitFollowup)$/u.test(new URL(r.url()).pathname))submissions.push(r.url())})
  const first=dock.getByRole('listitem').first()
  await field.fill('保持草稿')
  await page.locator('.cluskit-composer input[type=file]').setInputFiles({name:'记录.txt',mimeType:'text/plain',buffer:Buffer.from('保留')})
  await first.getByRole('button',{name:'引用续办'}).click()
  await expect(field).toBeFocused()
  await expect(field).toHaveText('保持草稿')
  await expect(page.locator('.cluskit-composer')).toContainText('记录.txt')
  await expect(page.locator('.cluskit-task-reference')).toContainText('巡检步骤 0')
  await page.getByLabel('直接补充材料').check()
  await dock.getByRole('listitem').nth(1).getByRole('button',{name:'引用续办'}).click()
  await expect(page.getByLabel('直接补充材料')).not.toBeChecked()
  await expect(page.locator('.cluskit-task-reference')).toContainText('巡检步骤 1')
  await page.getByRole('button',{name:'取消引用'}).click()
  await field.focus()
  await page.keyboard.press('End')
  await page.keyboard.type(' @')
  await page.locator('.cluskit-composer [data-trigger-menu] [role="option"]').filter({hasText:/巡检步骤 2/}).first().click()
  await expect(field).toBeFocused()
  await expect(field).toContainText('保持草稿')
  await expect(page.locator('.cluskit-task-reference')).toContainText('巡检步骤 2')
  await field.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  await expect(field).toContainText('保持草稿')
  await first.getByRole('button',{name:'定位原消息'}).click()
  await expect(dock.getByRole('status')).toContainText('原始消息未在当前视图中')
  expect(submissions).toEqual([])
  await page.reload()
  await expect(nativeComposer(page)).toBeVisible()
  await expect(field).toHaveCount(0)
  expect(opens).toBe(2)
 }finally{await host?.close();await profile.close()}
})
