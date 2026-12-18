import {expect,test} from '@playwright/test'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'

// Substitute read-only status projections, never a model, mutation or task.
// Exercise the actual host's settings launcher, Composer and message seats.
test('blocked model send opens local policy without replay and unknown stays on the owner message',async({page,context})=>{
 const profile=await privateProfile(),host=await startHost(profile)
 try{
  const requests:string[]=[]
  page.on('request',r=>{
   const method=new URL(r.url()).pathname.split('/').at(-1)!
   if(['admitAssistant','retryAssistant','resolveRouterAttempt','savePolicySettings','probePolicySettings'].includes(method))requests.push(method)
  })
  let unknown=false
  await page.route('**/api/cluskit.ui/assistantTimeline',async route=>{
   const response=await route.fetch(),json=await response.json(),data=json.result?.value
   const row=data?.messageStates?.[0]
   if(row){
    data.modelUnavailable=false
    row.phase=unknown?'unknown':'deferred'
    row.reason=unknown?undefined:'wire'
   }
   await route.fulfill({response,json})
  })
  await page.route('**/api/cluskit.ui/policySettings',async route=>{
   const response=await route.fetch(),json=await response.json()
   json.result.value.localProbeOnly=true
   await route.fulfill({response,json})
  })
  await openWithAuth(page,context,host,true)
  await page.getByTestId('cluskit-assistant-entry').click()
  const input=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  const original='说明节点巡检的作用，不执行操作。'
  await input.fill(original)
  await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  const source=page.locator('[data-chat-flow-kind="user"]').filter({hasText:original})
  const status=source.locator('[data-cluskit-message-status]')
  await expect(status).toContainText('模型未就绪或配置有误，无法发送（原文已保存）',{timeout:15000})
  await expect(page.locator('.cluskit-bubble')).toHaveCount(0)
  await input.fill('保留草稿')
  await status.getByRole('button',{name:'查看模型策略'}).click()
  const policy=page.getByTestId('cluskit-policy-settings')
  await expect(policy).toContainText('结果不代表后台问答或任务的可用性',{timeout:10000})
  await page.keyboard.press('Escape')
  await expect(policy).toHaveCount(0)
  await expect(input).toHaveText('保留草稿')
  unknown=true
  await expect(status).toContainText('发送中断，未自动重试',{timeout:10000})
  await expect(status.getByRole('button',{name:'查看发送记录'})).toBeVisible()
  await expect(status.getByRole('button',{name:/查看报错/u})).toBeVisible()
  await expect(source).toHaveCount(1)
  await expect(page.locator('.cluskit-bubble')).toHaveCount(0)
  expect(requests).toEqual(['admitAssistant'])
 }finally{await host.close();await profile.close()}
})
