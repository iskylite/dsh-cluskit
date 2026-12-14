import {expect,test} from '@playwright/test'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,privateProfile,startHost,openWithAuth,fixtureHistory,runningTask,testTask,testJob} from './m9-support.ts'

test('任务进程只读已选事项的真实时间记录，支持键盘切换和空记录',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const path=join(profile.home,'cluskit','ops.db')
 const entry=page.getByTestId('cluskit-assistant-entry')
 const toggle=page.getByRole('button',{name:'任务进程',exact:true})
 const at=Date.UTC(2026,11,13,14,17,21)
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  await expect(toggle).toHaveCount(0)
  await entry.click()
  await expect.poll(()=>assistantIdentity(profile.home)).not.toBeNull()
  const owner=assistantIdentity(profile.home)!
  await page.goto('about:blank')
  await host.close();host=undefined
  await fixtureHistory(profile.home,owner)
  const db=new DatabaseSync(path)
  try{
   const insert=db.prepare(`INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_verified,outcome,received_at)
    VALUES(?,'m9-fixture-operation','m9-local-fixture','m9-fixture-key',1,?,0,?,?)`)
   insert.run('queued-1',testJob,'accepted',at)
   insert.run('unknown-1',testJob,'unknown',at+5000)
  }finally{db.close()}
  host=await startHost(profile)
  await openWithAuth(page,context,host,false)
  await entry.click()
  const dock=page.getByTestId('cluskit-todo-panel'),details=page.locator('[data-sidebar-right-session]')
  const select=async(title:string)=>{
   const expand=dock.getByRole('button',{name:/^任务/u})
   await expect(expand).toBeVisible()
   if(await expand.getAttribute('aria-expanded')==='false')await expand.click()
   await dock.getByRole('button',{name:'查看详情：'+title,exact:true}).click()
   await expect(details.getByRole('heading',{name:title,exact:true})).toBeVisible()
   await expect(toggle).toHaveAttribute('aria-expanded','false')
  }
  const flow=details.getByRole('list',{name:/任务进程记录/u})
  await select(testTask)
  await toggle.press('Enter')
  await expect(flow).toBeVisible()
  await expect(flow.getByRole('listitem')).toHaveCount(2)
  await expect(flow.getByRole('listitem').first()).toContainText('待核对')
  await expect(flow.getByRole('listitem').last()).toContainText('已受理')
  await expect(flow).not.toContainText('已验收')
  await expect(flow.locator('button,a,input,[role=button]')).toHaveCount(0)
  await expect(flow.locator('time').last()).toHaveAttribute('datetime',new Date(at).toISOString())
  await page.screenshot({path:info.outputPath('progress.png')})
  await page.setViewportSize({width:1024,height:720})
  await expect(flow).toBeVisible()
  expect(await flow.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0)
  await page.screenshot({path:info.outputPath('progress-compact.png')})
  await toggle.press('Space')
  await expect(flow).toHaveCount(0)
  await toggle.click()
  await expect(flow).toBeVisible()
  await page.setViewportSize({width:1280,height:820})
  await details.getByRole('tab',{name:'回执与资产',exact:true}).click()
  const accepted=details.getByRole('listitem').filter({hasText:'远端作业回执'}).filter({hasText:'已受理'})
  await expect(accepted).toHaveCount(1)
  await expect(details.getByText('已验收',{exact:true})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('remote-accepted.png')})
  await details.getByRole('tab',{name:'概览',exact:true}).click()
  await select(runningTask)
  await toggle.click()
  await expect(details.getByText('暂无带时间的进程记录。')).toBeVisible()
  await expect(flow).toHaveCount(0)
  await page.screenshot({path:info.outputPath('progress-empty.png')})
  const check=new DatabaseSync(path,{readOnly:true})
  try{
   for(const [table,n] of [['ops_effect_receipts',2],['ops_operations',1],['run_model_charges',0],['task_acceptances',0]] as const)
    expect(check.prepare('SELECT count(*) AS n FROM '+table).get()!.n).toBe(n)
  }finally{check.close()}
 }finally{await host?.close();await profile.close()}
})
