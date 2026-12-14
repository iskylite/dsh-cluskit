import {openCardReview} from './card-review-support.ts'
import {expect,test,type Page} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {assistantIdentity,nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {hplTitle,invoke,openAssistant,openOrdinary,prepareHistory,rcclOperation,seedChartWitnesses} from './m10-support.ts'
import {arrangeG7Assistant,authoritativeOps,g7Credential,prepareG7Peer,startG7Host} from './m12-g7-support.ts'
import {chooseMenuItem} from './native-controls.ts'

const official='@deepseek-ai/dsh-client-ui-brand-official'
const sidebarMark=(p:Page)=>p.locator('[data-slot="sidebar.brand.mark"]')
const sidebarName=(p:Page)=>p.locator('[data-slot="sidebar.brand.name"]')
// The pinned npm Web host loads ui-brand-official. Its two SVGs are the
// original UI; the version-copy badge belongs only to a non-official build.
async function nativeIdentity(p:Page){
 await expect(p).toHaveTitle(/(?:^| — )DeepSeek Harness$/u)
 await expect(p.locator('[data-cluskit-wordmark],[data-cluskit-brand-mark],[data-cluskit-version]')).toHaveCount(0)
 const mark=sidebarMark(p),name=sidebarName(p)
 for(const slot of [mark,name]){
  await expect(slot).toHaveAttribute('data-plugin',official)
  await expect(slot.locator('[data-copy-version]')).toHaveCount(0)
  await expect(slot.locator('svg')).toBeVisible()
  await expect(slot.locator('svg')).toHaveAttribute('aria-hidden','true')
 }
 const assets='third_party/deepseek-harness/packages/client/ui-primitives/src/client'
 const fish=await readFile(join(assets,'FishLogo.tsx'),'utf8')
 const path=/export const FISH_LOGO_PATH = '([^']+)'/u.exec(fish)?.[1]
 if(!path)throw Error('Missing pinned FishLogo path')
 await expect(mark.locator('svg')).toHaveAttribute('viewBox','0 0 23.16 17.04')
 await expect(mark.locator('svg path')).toHaveAttribute('d',path)
 const lettering=await readFile(join(assets,'BrandWordmark.tsx'),'utf8')
 const paths=Array.from(lettering.matchAll(/<path d="([^"]+)"/gu),match=>match[1])
 expect(paths.length).toBeGreaterThan(0)
 await expect(name.locator('svg')).toHaveAttribute('viewBox','26 0 156 24')
 expect(await name.locator('svg path').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('d')))).toEqual(paths)
 await expect(name.locator('svg > rect[width="52"][height="14"]')).toHaveCount(1)
 return path
}

async function nativeRail(p:Page,path:string){
 const toggle=p.locator('[data-sidebar-toggle]')
 await toggle.click()
 await expect(sidebarName(p)).toHaveCount(0)
 await expect(sidebarMark(p)).toHaveAttribute('data-plugin',official)
 await expect(toggle.locator('[data-slot="sidebar.brand.mark"] svg path')).toHaveAttribute('d',path)
 await toggle.click()
 await nativeIdentity(p)
 await expect(p.getByTestId('cluskit-policy')).toBeVisible()
}
const right=(p:Page)=>p.locator('[data-sidebar-right-session]')
const tasks=(p:Page)=>p.getByTestId('cluskit-todo-panel')
async function details(p:Page){
 const fold=tasks(p).getByRole('button').filter({hasText:/任务|事项/u}).first()
 if(await fold.getAttribute('aria-expanded')==='false')await fold.click()
 await tasks(p).getByRole('listitem').filter({hasText:hplTitle}).getByRole('button',{name:/查看详情/u}).first().click()
 await expect(right(p).getByRole('heading',{name:hplTitle,exact:true})).toBeVisible()
}
async function receipts(p:Page){
 await right(p).getByRole('tab',{name:'回执与资产',exact:true}).click()
 await expect(right(p).getByRole('heading',{name:'工作区交付与回执',exact:true})).toBeVisible()
}

test('G7 native navigation: published report, scoped chart and asset topology, original draft survives right-panel followup',async({page,context},info)=>{
 // Includes TS/bundle preparation before the native app is started.
 test.setTimeout(210_000)
 const p=await privateProfile()
 let proofStep='arrange published report fixtures'
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined,peer:Awaited<ReturnType<typeof prepareG7Peer>>|undefined
 const filename='g7-native-acceptance.md',target='outputs/'+filename,body='# M12 原件回执\n\nG7 此报告来自工作区中的实际发布字节。\n'
 const phase={draft:'G7 需要保留的原草稿'}
 try{
  peer=await prepareG7Peer(p.home)
  const sessionId=await arrangeG7Assistant(p.home)
  const data=prepareHistory(p.home,sessionId)
  seedChartWitnesses(p.home,data)
  proofStep='native private profile login'
  host=await startG7Host(p,g7Credential)
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const fishPath=await nativeIdentity(page)
  await nativeRail(page,fishPath)
  expect(assistantIdentity(p.home)).toBe(sessionId)
  proofStep='publish and prove real file bytes'
  const {artifactId}=await invoke<{artifactId:string}>(page,'cluskit.rsi/stageArtifact',{
   taskId:data.hpl,expectedRevision:1,filename,text:body,requestKey:'m12-workspace-artifact'})
  const preview=await invoke<{publicationId:string;previewDigest:string;expectedOldSha256:null}>(page,'cluskit.rsi/previewPublication',{
   taskId:data.hpl,expectedRevision:1,artifactId,targetRelPath:target,requestKey:'m12-native-report-preview'})
  await invoke(page,'cluskit.rsi/confirmPublication',{publicationId:preview.publicationId,previewDigest:preview.previewDigest,expectedOldSha256:preview.expectedOldSha256})
  expect(await readFile(join(p.home,'cluskit','workspaces','assistant',target),'utf8')).toBe(body)

  proofStep='open actual chart from native card'
  const {cardId}=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId,action:'cluskit.chart.metric_view',taskId:data.hpl,operationId:rcclOperation})
  const card=page.locator('[data-action-card='+JSON.stringify(cardId)+']')
  await expect(card.getByTestId('cluskit-business-card')).toBeVisible()
  const assistantDraft=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(assistantDraft).toBeEditable()
  await assistantDraft.fill(phase.draft)
  const chartReview=await openCardReview(page,cardId)
  await chartReview.getByRole('button',{name:'全部性能图表',exact:true}).click()
  await expect(right(page).locator('[data-cluskit-dock-tab="cluskit-perf-chart"]')).toBeVisible()
  await expect(assistantDraft).toHaveText(phase.draft)
  await details(page)
  await receipts(page)
  proofStep='open actual native report from receipt'
  const report=right(page).getByRole('listitem').filter({hasText:target})
  await expect(report).toContainText(target)
  await report.getByRole('button',{name:'在「文件」页签打开报告',exact:true}).click()
  await expect(right(page).getByText('G7 此报告来自工作区中的实际发布字节。',{exact:false}).first()).toBeVisible({timeout:12000})
  const evidence=info.outputPath('G7-回执打开实际原生报告.png')
  await page.screenshot({path:evidence})
  await info.attach('G7-回执打开实际原生报告',{path:evidence,contentType:'image/png'})

  await details(page)
  await receipts(page)
  proofStep='open topology and follow up while retaining draft'
  await right(page).getByRole('button',{name:'打开资产拓扑视图',exact:true}).click()
  await expect(right(page).locator('[data-cluskit-dock-tab="cluskit-asset-topology"]')).toBeVisible()
  const assetRow=right(page).getByRole('listitem').filter({hasText:'M10 独立测试节点'})
    .filter({has:page.getByRole('button',{name:'查看详情',exact:true})})
  await expect(assetRow).toBeVisible()
  await assetRow.getByRole('button',{name:'查看详情',exact:true}).click()
  await expect(assetRow).toContainText(data.asset)

  proofStep='require explicit confirmation for a real isolated asset record'
  const topology=right(page).locator('[data-cluskit-dock-tab="cluskit-asset-topology"]')
  const manual=topology.getByRole('button',{name:'手工录入离线资产',exact:true})
  await expect(manual).toHaveAttribute('aria-expanded','false')
  await manual.press('Enter')
  await expect(manual).toHaveAttribute('aria-expanded','true')
  const register=topology.getByRole('button',{name:'确认手工录入',exact:true})
  await expect(register).toBeDisabled()
  await chooseMenuItem(page,topology.getByRole('button',{name:/^设备类型：/u}),'交换节点')
  const assetName='G7 隔离验收交换节点'
  await topology.getByRole('textbox',{name:'显示名称',exact:true}).fill(assetName)
  const assetsBefore=authoritativeOps(p.home).assets
  const confirm=page.getByRole('dialog',{name:'录入离线资产',exact:true})
  await register.click()
  await expect(confirm).toBeVisible()
  const cancel=confirm.getByRole('button',{name:'取消',exact:true})
  await expect(cancel).toBeFocused()
  expect(authoritativeOps(p.home).assets).toEqual(assetsBefore)
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await register.click()
  await cancel.click()
  await expect(confirm).toHaveCount(0)
  expect(authoritativeOps(p.home).assets).toEqual(assetsBefore)
  await register.click()
  await confirm.getByRole('button',{name:'确认录入',exact:true}).click()
  await expect.poll(()=>authoritativeOps(p.home).assets).toEqual(expect.arrayContaining([
   ...assetsBefore,expect.objectContaining({display_name:assetName,kind:'switch',lifecycle_state:'pending_review',source_mode:'manual'}),
  ]))
  await expect.poll(()=>authoritativeOps(p.home).assets.length).toBe(assetsBefore.length+1)
  await expect(confirm).toHaveCount(0)
  proofStep='follow up from asset topology preserving the original draft'
  await details(page)
  await right(page).getByRole('button',{name:'补充任务',exact:true}).click()
  await expect(right(page).getByText('补充至 @'+data.hpl,{exact:true})).toBeVisible()
  await expect(right(page).getByRole('textbox',{name:'补充要求'})).toBeFocused()
  await expect(tasks(page).locator('textarea,input,form,select')).toHaveCount(0)
  await expect(assistantDraft).toHaveText(phase.draft)

  await openOrdinary(page)
  await nativeIdentity(page)
  await expect(right(page).locator('[data-cluskit-dock-tab],.cluskit-business-card')).toHaveCount(0)
  await expect(nativeComposer(page)).toBeVisible()
  expect(peer.posts()).toEqual([])
 }catch(e){throw Error('G7 native navigation failed at '+proofStep+': '+(host?.logs().slice(-2500)??String(e)),{cause:e})}
 finally{await host?.close();await peer?.close();await p.close()}
})
