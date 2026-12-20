import {expect,test,type Page} from '@playwright/test'
import {join} from 'node:path'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {TaskControl} from '../../packages/plugin-ops-store/src/control.ts'
import {openSessionTask,privateProfile,startHost,openWithAuth,seedAssistantPreboot,fixtureTaskState} from './m9-support.ts'
const entry=(p:Page)=>p.getByTestId('cluskit-assistant-entry')
const summary=(p:Page)=>p.getByTestId('cluskit-policy-summary')
const policy=(p:Page)=>p.getByTestId('cluskit-policy')
async function assistant(p:Page){
 await expect(entry(p)).toHaveCount(1)
 await expect(entry(p)).toBeVisible()
 const nativeEntry=p.getByRole('button',{name:'运维助手',exact:true})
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
 await expect(p.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toHaveCount(1)
 await expect(p.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeVisible()
 await expect(policy(p)).toBeVisible()
 await expect(summary(p)).toHaveCount(0)
}
test('right pane local stop: owner, escape, cancel, old draft and dropped receipt',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  const sid=seedAssistantPreboot(profile.home)
  const db=new OpsDatabase(join(profile.home,'cluskit','ops.db'),false)
  const tasks=new TaskControl(db),title='停止范围验证',taskId=tasks.createTask(sid,title,'general'),at=Date.now()
  try{
   db.writeTx(d=>{
    d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(taskId)
    d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
     VALUES('local-fixture-operation','benchmark_run',?,1,'ui-fixture','ui-fixture-key','test-only','local-job','unknown',?,?)`).run(taskId,at,at)
   })
  }finally{db.close()}
  host=await startHost(profile)
  await openWithAuth(page,context,host,true);await assistant(page)
  const pane=await openSessionTask(page,title)
  const modal=page.getByRole('dialog',{name:/取消任务：/u})
  const openMenu=()=>pane.getByRole('button',{name:'更多操作',exact:true})
  await expect(openMenu()).toBeVisible()
  await openMenu().click()
  await page.getByRole('menuitem',{name:'补充任务信息',exact:true}).click()
  const draft=pane.getByRole('textbox',{name:'补充要求'})
  await draft.fill('保持为未发送草稿')
  const openStop=async()=>{await openMenu().click();await page.getByRole('menuitem',{name:'取消任务',exact:true}).click()}
  const requests:object[]=[]
  let cancels=0
  page.on('request',r=>{if(r.url().endsWith('/cluskit.ui/cancelAction'))cancels++})
  await page.route('**/api/cluskit.ui/control',async route=>{
   requests.push(route.request().postDataJSON())
   const response=await route.fetch()
   expect((await response.json()).result.ok).toBe(true)
   await route.abort('failed')
  })
  const dismiss=modal.getByRole('button',{name:'返回',exact:true}).first()
  await openStop()
  await expect(dismiss).toBeFocused()
  await expect(modal).toContainText('取消后无法恢复')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0);await expect(draft).toHaveValue('保持为未发送草稿')
  await openStop();await dismiss.click();await expect(modal).toHaveCount(0)
  expect(requests).toHaveLength(0)
  await openStop();await modal.getByRole('button',{name:'确认取消'}).click()
  await expect.poll(()=>fixtureTaskState(profile.home,taskId)).toEqual({task:{intent:'stop',revision:2},followups:[]})
  await expect(pane.getByText('本地已停止',{exact:true}).first()).toBeVisible()
  await expect(pane.getByText('远端待核对',{exact:true}).first()).toBeVisible()
  await expect(draft).toHaveCount(0)
  await openMenu().click()
  await expect(page.getByRole('menuitem',{name:'取消任务',exact:true})).toHaveCount(0)
  expect(cancels).toBe(0)
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests)).toContain('expectedBindingRevision')
  await page.screenshot({path:info.outputPath('local-stop.png')})
 }finally{await host?.close();await profile.close()}
})
