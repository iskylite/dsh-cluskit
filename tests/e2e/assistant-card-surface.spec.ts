import {expect,test} from '@playwright/test'
import {join} from 'node:path'
import {AssistantInbox} from '../../packages/plugin-ops-store/src/assistant-inbox.ts'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {AssetIdentity} from '../../packages/plugin-cluster-ledger/src/identity.ts'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {invoke} from './m10-support.ts'
import {captureChat,streamSource} from './assistant-stream-source.ts'
import {openCardReview} from './card-review-support.ts'

const batchId='isolated-card-surface'
const request='检查 206 的磁盘，再看看新发现的设备能否纳管。'
function seed(home:string,sessionId:string){
 const db=new OpsDatabase(join(home,'cluskit','ops.db'),false),ledger=new AssetIdentity(db)
 try{
  // Arrange an already handled user line without starting a model or a task.
  const inbox=new AssistantInbox(db)
  const {inputId}=inbox.admit({sessionId,clientMessageId:'surface-example',content:request})
  inbox.commit({sessionId,requestKey:'surface-history',decisions:[{inputId,kind:'ignore'}]})
  const now=Date.now()
  db.writeTx(tx=>{
   tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
    VALUES(?,?,?,1,0,?,?)`).run(batchId,'sample-scan','sample-local-only',now+30000,now)
   ledger.ingestIn(tx,{batchId,receivedAt:now,observations:[207,208].map(n=>({
    sampledAt:now,channel:'inband_ssh',hostname:'node-'+n,address:'192.0.2.'+n,serial:'TEST-STREAM-'+n,health:'healthy',
   }))})
  })
  return ledger.previewBatch(batchId)
 }finally{db.close()}
}

for(const scenario of ['parallel','above','expired','details'] as const)test('native discovery surface '+scenario,async({page,context})=>{
 const profile=await privateProfile(),source=streamSource(profile.home)
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const enter=async()=>{
  await page.getByTestId('cluskit-assistant-entry').click()
  await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeEditable({timeout:15000})
 }
 try{
  host=await startHost(profile,source.env)
  await openWithAuth(page,context,host,true)
  await enter()
  const sessionId=assistantIdentity(profile.home)!
  await page.goto('about:blank')
  await host.close()
  const sample=seed(profile.home,sessionId)
  host=await startHost(profile,source.env)
  await openWithAuth(page,context,host,false)
  await enter()
  await expect(page.getByText(request,{exact:true})).toBeVisible()
  const above=page.locator('.cluskit-bubble').filter({hasText:'已读取日志目录'})
  if(scenario==='above'){
   await source.append('日志检查','已读取日志目录。'+'\n\n正在检查归档策略、占用空间和保留周期。'.repeat(20))
   await expect(above).toBeVisible()
  }
  const {cardId}=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId,action:'cluskit.discovery.review',batchId})
  const card=page.locator('[data-cluskit-surface="'+cardId+'"]')
  const choice=card.getByRole('checkbox',{name:'node-207'})
  const confirm=card.getByRole('button',{name:'确认纳管选中设备'})
  const writes:string[]=[]
  page.on('request',req=>{if(req.url().endsWith('/api/cluskit.ui/actCard'))writes.push(req.postDataJSON().payload.args.request.verb)})
  await expect(choice).toBeVisible()
  await expect(card).toContainText('192.0.2.207')
  await expect(confirm).toBeDisabled()
  await choice.check()
  await expect(confirm).toBeEnabled()
  if(scenario==='above'){
   await choice.scrollIntoViewIfNeeded()
   await choice.focus()
   const before=(await choice.boundingBox())!.y
   expect((await above.boundingBox())!.height).toBeGreaterThan(700)
   expect((await above.boundingBox())!.y).toBeLessThan(before)
   for(const part of ['已核对轮转配置。','已读取当前保留周期。','正在整理结果。']){
    await source.append('日志检查','\n\n'+part)
    await expect(above).toContainText(part)
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await expect(choice).toBeChecked()
    await expect(choice).toBeFocused()
    expect(Math.abs((await choice.boundingBox())!.y-before)).toBeLessThan(2)
   }
   await source.cancel('日志检查')
   return
  }
  if(scenario==='details'){
   const pane=await openCardReview(page,cardId)
   await expect(confirm).toHaveCount(0)
   await expect(pane.getByRole('checkbox')).toHaveCount(2)
   await pane.getByRole('checkbox',{name:'node-208'}).check()
   await pane.getByRole('button',{name:'暂缓处理'}).click()
   await expect(pane).toContainText('本次已暂缓 1 台 · 已选 1 台 / 共 2 台')
   await expect(pane).toContainText('未选择')
   await expect(card).toContainText('已处理')
   expect(writes).toEqual(['defer'])
   return
  }
  if(scenario==='expired'){
   await page.emulateMedia({colorScheme:'dark'})
   await captureChat(page,'card-narrow-dark',722,420)
   expect(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true)
   await invoke(page,'cluskit.ledger/deferDiscoveryBatch',{batchId,previewDigest:sample.previewDigest,
    candidateIds:[sample.items[0]!.candidateId],reason:'另一位复核者已暂缓其中一台设备',requestKey:'test-other-window'})
   await confirm.click()
   await expect(card).toContainText('已失效')
   await expect(confirm).toHaveCount(0)
   expect(writes).toEqual([])
   await page.setViewportSize({width:1280,height:820})
  }else{
   const label='节点 206'
   await source.append(label,'根分区使用率已达 92%，仅剩 8 GB。')
   const reply=page.locator('.cluskit-bubble').filter({hasText:'根分区使用率'})
   await expect(reply).toBeVisible()
   await choice.focus()
   await captureChat(page,'card',722)
   const user=(await page.locator('[data-chat-flow-kind="user"]').boundingBox())!
   const brief=(await page.getByText('确认纳管已核验的候选设备，或暂缓处理。',{exact:true}).boundingBox())!
   const frame=(await card.locator('..').boundingBox())!
   expect(Math.round(brief.y-user.y-user.height)).toBe(18)
   expect(Math.round(frame.y-brief.y-brief.height)).toBe(8)
   const originalY=(await choice.boundingBox())!.y
   for(const part of ['\n\n日志目录占用 36 GB。','\n\n正在核对应用日志。','\n\n已读取轮转记录。']){
    await source.append(label,part)
    await expect(reply).toContainText(part.trim())
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await expect(choice).toBeChecked()
    await expect(choice).toBeFocused()
    expect(Math.abs((await choice.boundingBox())!.y-originalY)).toBeLessThan(2)
    expect((await reply.boundingBox())!.y).toBeGreaterThan(originalY)
   }
   await confirm.evaluate((button:HTMLButtonElement)=>{button.click();button.click()})
   await expect(card).toContainText('已处理')
   await expect(card).toContainText('本次已纳管 1 台 · 已选 1 台 / 共 2 台')
   await expect(card.getByRole('cell',{name:'未选择',exact:true})).toHaveCount(1)
   await expect(card.getByRole('cell',{name:'可纳管',exact:true})).toHaveCount(0)
   await expect(confirm).toHaveCount(0)
   expect(writes).toEqual(['admit_selected'])
   await source.append(label,'正在核对空间变化。')
   await expect(reply).toContainText('正在核对空间变化。')
   await reply.hover()
   await page.mouse.wheel(0,800)
   await expect.poll(async()=>{
    const box=(await reply.boundingBox())!,composer=(await page.locator('.cluskit-composer').boundingBox())!
    return box.y+box.height-composer.y
   }).toBeLessThan(0)
   await page.mouse.move(0,0)
   await captureChat(page,'card-processed',722)
   // Intercept the clipboard sink to avoid touching the operator's clipboard.
   await page.evaluate(()=>{
    Object.defineProperty(navigator.clipboard,'writeText',{value:async(text:string)=>{
     document.body.dataset.publicCopy=String(text==='确认纳管已核验的候选设备，或暂缓处理。')
    }})
   })
   await page.locator('[data-turn-tail] [data-clock="end"]').getByRole('button',{name:/^(Copy|复制)$/i}).click()
   await expect(page.locator('body')).toHaveAttribute('data-public-copy','true')
   await source.cancel(label)
  }
  await page.reload()
  await enter()
  await expect(card).toHaveCount(1)
  await expect(card).toContainText(scenario==='expired'?'已失效':'已纳管')
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  expect(writes).toHaveLength(scenario==='expired'?0:1)
 }finally{await host?.close();await profile.close()}
})
