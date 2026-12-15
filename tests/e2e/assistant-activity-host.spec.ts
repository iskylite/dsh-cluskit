import {expect,test} from '@playwright/test'
import {join} from 'node:path'
import {realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {AssistantInbox} from '../../packages/plugin-ops-store/src/assistant-inbox.ts'
import {AssistantSchedules} from '../../packages/plugin-ops-store/src/assistant-schedules.ts'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {acquireRuntimeOwner} from '../../packages/plugin-ops-store/src/runtime-owner.ts'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'

// Only the isolated host's own profile, with its writer stopped. Use the ledger
// producers, not a replacement HTTP response, UI state or a model credential.
function history(home:string,sessionId:string){
 if(!realpathSync(home).startsWith(join(realpathSync(tmpdir()),'cluskit-m9-chrome-')))throw Error('expected isolated activity profile')
 const db=new OpsDatabase(join(home,'cluskit','ops.db'),false)
 try{
  const owner=acquireRuntimeOwner(home,'daemon')
  try{
   let t=Date.now()-48*3600_000
   const clock=()=>t,inbox=new AssistantInbox(db,clock),schedules=new AssistantSchedules(db,owner,clock)
   const ask=(s:string)=>inbox.admit({sessionId,clientMessageId:s,content:s}).inputId
   const request={sessionId,scheduleId:'daily-review',requestKey:'publish',expectedRevision:0,expectedGeneration:1,expectedBindingRevision:1}
   schedules.publish({...request,firstUtc:t+1000,intervalMs:60000,misfire:'catch_up_once',enabled:true})
   t+=1000;schedules.tick();t+=60000;schedules.tick()
   schedules.disable({...request,requestKey:'disable',expectedRevision:1})
   t+=46*3600_000
   for(let i=0;i<55;i++){
    const inputId=ask('同刻输入 '+i)
    inbox.commit({sessionId,requestKey:'reply-'+i,decisions:[{inputId,kind:'reply',reply:'同刻答复 '+i}]})
   }
   t+=1000
   inbox.commit({sessionId,requestKey:'task',decisions:[{inputId:ask('核对记录'),kind:'accept',title:'历史核对'}]})
  }finally{owner.close()}
 }finally{db.close()}
}

test('助手轨迹：跨页保位、真实新增、旧计划从全量筛选，返回后草稿不丢',async({page,context})=>{
 const p=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(p)
  await openWithAuth(page,context,host,true)
  const entry=page.getByTestId('cluskit-assistant-entry')
  await entry.click()
  await expect.poll(()=>assistantIdentity(p.home)).not.toBeNull()
  await page.goto('about:blank')
  await host.close();host=undefined
  history(p.home,assistantIdentity(p.home)!)
  host=await startHost(p)
  await openWithAuth(page,context,host,false)
  await entry.click()
  const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]'),draft='保留，不发送'
  await composer.fill(draft)
  const tabs=page.locator('.cluskit-panel [data-conversation-tabs]')
  await tabs.getByText('轨迹',{exact:true}).click()
  const view=page.getByTestId('cluskit-trajectory'),rows=view.locator('[data-activity-id]')
  const port=page.locator('[data-conversation-scroll]').filter({has:view})
  const ids=()=>rows.evaluateAll(items=>items.map(el=>el.getAttribute('data-activity-id')))
  const tail=()=>port.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)
  await expect(rows).toHaveCount(50)
  await expect.poll(tail).toBeLessThan(4)
  const last=await ids()
  await port.evaluate(el=>{el.scrollTop=210})
  await expect(view.getByRole('button',{name:/回到最新/u})).toBeVisible()
  const anchor=await port.evaluate(el=>{
   el.scrollTop=32
   const top=el.querySelector('.cluskit-trajectory-toolbar')!.getBoundingClientRect().bottom
   const row=Array.from(el.querySelectorAll('[data-activity-id]')).find(r=>r.getBoundingClientRect().top>=top)!
   return {id:row.getAttribute('data-activity-id'),y:row.getBoundingClientRect().top}
  })
  const delta=()=>view.locator('[data-activity-id="'+anchor.id+'"]').evaluate((el,y)=>Math.abs(el.getBoundingClientRect().top-y),anchor.y)
  await expect(rows).toHaveCount(100)
  await expect.poll(delta).toBeLessThan(3)
  const older=await ids()
  expect(new Set(older).size).toBe(100)
  expect(older.slice(-50)).toEqual(last)
  const second=await context.newPage()
  try{
   await openWithAuth(second,context,host,false)
   await second.getByTestId('cluskit-assistant-entry').click()
   await second.locator('.cluskit-panel [data-conversation-tabs]').getByText(/^(聊天|对话|消息|Chat)$/u).click()
   await second.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill('新增的只读问题')
   await second.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
   await expect(second.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toHaveText('')
   await page.bringToFront()
   const latest=view.getByRole('button',{name:/新增 [1-9].*回到最新/u})
   await expect(latest).toBeVisible({timeout:12000})
   expect(await ids()).toEqual(older)
   expect(await delta()).toBeLessThan(3)
   await latest.click()
   await expect(rows.filter({hasText:'新增的只读问题'})).toHaveCount(1)
   await expect.poll(tail).toBeLessThan(4)
  }finally{await second.close()}
  await view.getByRole('button',{name:/^任务：/u}).click()
  await page.getByText('定时计划与执行批次',{exact:true}).hover()
  await page.locator('.cluskit-dsh-select-option[title="daily-review"]').click()
  // No WorkMandate: each tick is observation only, never an execution.
  await expect(rows.filter({hasText:'计划仅作观察'})).toHaveCount(2)
  await expect(rows.filter({hasText:'定时计划触发'})).toHaveCount(0)
  expect((await ids()).some(id=>older.includes(id))).toBe(false)
  await tabs.getByText(/^(聊天|对话|消息|Chat)$/u).click()
  await expect(composer).toHaveText(draft)
 }finally{await host?.close();await p.close()}
})
