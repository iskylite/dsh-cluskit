import {test,expect} from '@playwright/test'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'

// No model/provider configuration or cluster calls. Exercise the real owner
// projection (including a message blocked before it can reach a provider).
test('助手轨迹只在助手内显示，空态、自然语言、草稿与未关联记录',async({page,context},info)=>{
 const profile=await privateProfile(),host=await startHost(profile)
 const failed:string[]=[]
 try{
  page.on('pageerror',error=>failed.push(error.message))
  await openWithAuth(page,context,host,true)
  const tab=page.getByRole('tab',{name:'轨迹',exact:true})
  const view=page.getByTestId('cluskit-trajectory')
  await expect(tab).toHaveCount(0)
  await expect(page.locator('[data-conversation-tabs]:visible')).toHaveCount(0)
  await page.getByTestId('cluskit-assistant-entry').click()
  const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  const conversation=page.locator('.cluskit-panel [data-conversation-tabs]').getByRole('tab',{name:/^(Chat|对话)$/})
  await expect(composer).toHaveCount(1)
  await expect(page.locator('.cluskit-composer-heading')).toHaveText('运维助手')
  await expect(page.locator('.cluskit-panel [data-conversation-tabs]')).toBeHidden()
  await expect(page.locator('.cluskit-panel header:has([data-conversation-header-leading])')).toBeHidden()
  const hints=page.locator('.cluskit-home-hints')
  await expect(hints.getByText('配置模型策略')).toBeVisible()
  await expect(hints.getByText('接入 Cluskit MCP')).toBeVisible()
  const text='仅说明巡检的用途，不执行任何操作。'
  await composer.fill(text)
  await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  await expect(page.locator('[data-chat-flow-kind="user"]').filter({hasText:text})).toBeVisible({timeout:12000})
  await expect(page.locator('.cluskit-composer-heading, .cluskit-home-hints')).toHaveCount(0)
  await expect(conversation).toBeVisible()
  await composer.fill('留在原生输入框里的草稿')
  await tab.click()
  await expect(view).toHaveCount(1)
  await expect(view.locator('[data-activity-id]').first()).toBeVisible()
  // A recorded owner message is 已登记, never a fabricated received/verified state.
  await expect(view.locator('[data-activity-id]').first()).toContainText('已登记')
  await expect(composer).toHaveCount(1)
  await page.screenshot({path:info.outputPath('nonempty.png')})
  await view.locator('[data-activity-id] button').first().press('Enter')
  await expect(page.getByRole('region',{name:'事件详情'})).toContainText('未关联任务')
  await expect(page.getByRole('region',{name:'事件详情'})).toContainText(text.normalize("NFKC"))
  await page.screenshot({path:info.outputPath('unlinked.png')})
  await conversation.click()
  await expect(view).toHaveCount(0)
  await expect(composer).toContainText('留在原生输入框里的草稿')
  expect(failed).toEqual([])
 }finally{await host.close();await profile.close()}
})

// A genuine host reply supplies both the current page and its forward cursor.
// Advertise that cursor as an older one so the real RPC rejects its direction.
test('轨迹断线重试原页，游标失效时保留记录，明确重新加载后才回到最新',async({page,context})=>{
 const profile=await privateProfile(),host=await startHost(profile)
 try{
  await openWithAuth(page,context,host,true)
  await page.getByTestId('cluskit-assistant-entry').click()
  const text='解释空闲检查的含义。'
  await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(text)
  await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  await expect(page.locator('[data-chat-flow-kind="user"]').filter({hasText:text})).toBeVisible({timeout:12000})
  let injected='',denied='',loads=0
  const before:string[]=[]
  await page.route('**/api/cluskit.ui/assistantActivity',async route=>{
   const query=route.request().postDataJSON().payload.args.request
   if(query.before){
    before.push(query.before)
    if(before.length===1)return route.abort('connectionreset')
    const response=await route.fetch()
    denied=(await response.json()).result.error?.message
    return route.fulfill({response})
   }
   if(query.after)return route.continue()
   loads++
   if(loads>1)return route.continue()
   const response=await route.fetch(),json=await response.json()
   const value=json.result.value
   injected=value.after
   value.before=injected
   return route.fulfill({response,json})
  })
  await page.getByRole('tab',{name:'轨迹',exact:true}).click()
  const view=page.getByTestId('cluskit-trajectory')
  const rows=view.locator('[data-activity-id]')
  const ids=()=>rows.evaluateAll(nodes=>nodes.map(el=>el.getAttribute('data-activity-id')))
  await expect(rows.first()).toBeVisible()
  const original=await ids()
  expect(injected).not.toEqual('')
  await view.getByRole('button',{name:'加载更早 50 条'}).click()
  await view.getByRole('button',{name:'读取失败，重试'}).click()
  const reload=view.getByRole('button',{name:'记录已更新，重新加载'})
  await expect(reload).toBeVisible()
  expect(denied).toBe('assistant_activity_cursor_expired')
  expect(before).toEqual([injected,injected])
  expect(await ids()).toEqual(original)
  expect(loads).toBe(1)
  await reload.click()
  await expect.poll(()=>loads).toBe(2)
  await expect(view.getByText('已到最早')).toBeVisible()
  await expect(rows.first()).toBeVisible()
  expect((await ids()).slice(0,original.length)).toEqual(original)
  expect(before).toHaveLength(2)
 }finally{await host.close();await profile.close()}
})

// Time menu, date and clock panels, an empty applied range, and the cleared
// right pane all run on the real projection. The selected record leaves the
// results, so the detail must show 「请选择结果」 instead of keeping it.
test('自定义时间段用日历与时钟取时，应用后空结果清空右栏',async({page,context})=>{
 const profile=await privateProfile(),host=await startHost(profile)
 try{
  await openWithAuth(page,context,host,true)
  await page.getByTestId('cluskit-assistant-entry').click()
  const text='仅说明巡检的用途，不执行任何操作。'
  await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(text)
  await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  await expect(page.locator('[data-chat-flow-kind="user"]').filter({hasText:text})).toBeVisible({timeout:12000})
  await page.getByRole('tab',{name:'轨迹',exact:true}).click()
  const view=page.getByTestId('cluskit-trajectory')
  await view.locator('[data-activity-id] button').first().press('Enter')
  const detail=page.getByRole('region',{name:'事件详情'})
  await expect(detail).toContainText('未关联任务')
  const time=view.getByRole('button',{name:/^时间：/})
  await time.click()
  await page.getByRole('menuitem',{name:'自定义时间段'}).click()
  const dialog=page.getByRole('dialog',{name:'自定义时间段'})
  await expect(dialog).toContainText('本地时间 · ')
  const openDate=dialog.getByRole('button',{name:'打开开始日期选择器'})
  await openDate.click()
  const calendar=dialog.getByRole('group',{name:'选择日期'})
  const month=calendar.locator('.cluskit-range-pop-head strong')
  const start=await month.textContent()
  await calendar.getByRole('button',{name:'上个月'}).click()
  await expect(month).not.toHaveText(start!)
  await openDate.click()
  await expect(calendar).toHaveCount(0)
  await dialog.getByRole('button',{name:'打开开始时间选择器'}).click()
  const clock=dialog.getByRole('group',{name:'选择时间'})
  await clock.getByRole('button',{name:'00 时'}).click()
  await expect(dialog.getByRole('textbox',{name:'开始时间',exact:true})).toHaveValue(/^00:\d{2}:\d{2}$/u)
  await clock.getByRole('button',{name:'完成'}).click()
  await expect(clock).toHaveCount(0)
  await dialog.getByRole('textbox',{name:'开始日期',exact:true}).fill('2030/01/01')
  await dialog.getByRole('textbox',{name:'开始时间',exact:true}).fill('00:00:00')
  await dialog.getByRole('textbox',{name:'结束日期',exact:true}).fill('2030/01/02')
  await dialog.getByRole('textbox',{name:'结束时间',exact:true}).fill('00:00:00')
  await dialog.getByRole('button',{name:'应用'}).click()
  await expect(view.getByText('当前条件下暂无轨迹记录')).toBeVisible({timeout:5000})
  await expect(view.getByRole('button',{name:/^时间：/})).toContainText('自定义时间段')
  await expect(view.getByText(/固定时间范围/u)).toBeVisible()
  await expect(page.getByRole('region',{name:'事件详情'})).toContainText('请选择结果')
 }finally{await host.close();await profile.close()}
})
