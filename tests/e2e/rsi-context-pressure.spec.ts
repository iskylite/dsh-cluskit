import {expect,test} from '@playwright/test'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {nativeComposer,newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,fixtureModelPolicy,prepareOfflineAdapter,workerModel} from './m9-support-provider.ts'
import {awaitNativeWorkspace} from './m11-support.ts'

test('one private ContextMeter reflects the outgoing request audit; ordinary retains its original provider meter',async({page,context})=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  const openAssistant=async()=>{
   await page.getByRole('button',{name:'运维助手',exact:true}).click()
   await expect(page.getByTestId('cluskit-policy')).toBeVisible()
  }
  await openAssistant()
  await page.goto('about:blank')
  await host.close();host=undefined
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await openAssistant()
  peer.release()
  const editor=nativeComposer(page)
  await editor.fill('核对最近一次请求的上下文占用')
  await editor.press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:/^M9 本地首轮进行中 · 回执完整$/u})).toBeVisible()
  const dock=page.locator('[data-composer-dock]').filter({has:page.locator('[data-cluskit-ops-pressure]')})
  const stock=dock.locator(':scope > span[style*="--dsh-context-"]')
  await expect(stock).toHaveCount(1)
  await expect(stock).toBeHidden()
  await expect(dock.locator('[data-composer-stat="activity"]')).toBeVisible()
  await expect(dock.locator('[data-composer-stat="usage"]')).toBeVisible()
  const db=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
  let bytes=0,tokens=0,reserve=0,window=0
  try{
   const row=db.prepare("SELECT bytes,estimated_tokens,output_reservation,context_window FROM rsi_wire_attempts WHERE state='complete' ORDER BY rowid DESC LIMIT 1").get()
   expect(row).toBeTruthy()
   ;[bytes,tokens,reserve,window]=[Number(row!.bytes),Number(row!.estimated_tokens),Number(row!.output_reservation),Number(row!.context_window)]
  }finally{db.close()}
  expect(window).toBe(131072)
  const tokenCeiling=Math.floor(window*.9),byteCeiling=window*4
  const tokenRatio=(tokens+reserve)/tokenCeiling,byteRatio=bytes/byteCeiling
  const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1}).format(Math.max(tokenRatio,byteRatio))
  const meter=dock.getByRole('button',{name:'上下文已用 '+percent,exact:true})
  await expect(meter).toHaveCount(1)
  await meter.click()
  const panel=page.getByRole('dialog',{name:'上下文已用 '+percent,exact:true})
  const n=(v:number)=>new Intl.NumberFormat('zh-CN').format(v)
  await expect(panel).toContainText(n(tokens+reserve)+' / '+n(tokenCeiling))
  await expect(panel).toContainText(n(bytes)+' / '+n(byteCeiling)+' B')
  await expect(panel).toContainText('当前更接近上限的是'+(byteRatio>tokenRatio?'字节':'Token'))
  await expect(panel.getByText('其中：运行时注入').locator('..')).toContainText(/约 [1-9][\d,]* Token · [1-9][\d,]* B/u)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  await newNativeSession(page).click()
  await awaitNativeWorkspace(page)
  await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
  await page.getByRole('button',{name:/^Select model$|^选择模型$/iu}).click()
  await page.getByRole('menuitemradio',{name:workerModel,exact:true}).click()
  await editor.fill('M9 普通会话工具隔离检查')
  await editor.press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:/^M9 普通会话回执 · 回执完整$/u})).toBeVisible()
  const ordinary=page.locator('[data-composer-dock] > span[style*="--dsh-context-"]').getByRole('button')
  await expect(ordinary).toBeVisible()
  await ordinary.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByText('其中：运行时注入')).toHaveCount(0)
  await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
 }finally{await host?.close();await peer?.close();await profile.close()}
})
