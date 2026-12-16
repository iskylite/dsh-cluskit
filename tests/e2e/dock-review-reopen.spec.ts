import {openCardReview} from './card-review-support.ts'
import {expect,test} from '@playwright/test'
import {benchmarkRouter,benchmarkInputCard} from './benchmark-intake-support.ts'
import {join} from 'node:path'
import {realpath,readFile,writeFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {privateProfile,openWithAuth,startHost} from './m9-support.ts'
import {openAssistant} from './m10-support.ts'
import {arrangeG7Assistant} from './m12-g7-support.ts'
import {provision} from '../fixtures/benchmark-witness.ts'
import {openStore} from '../../packages/plugin-ops-store/src/inspect.ts'
import {Lifecycle} from '../../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {AssetIdentity} from '../../packages/plugin-cluster-ledger/src/identity.ts'
import {BenchmarkProfiles} from '../../packages/plugin-cluskit-ops/src/profiles.ts'

const prompt='请在 e2e-hpl-node 上预演并运行 HPL 小规模验收，先让我核对资源。'
async function arrange(home:string,targetName:string){
 const store=openStore(home,()=>{})
 try{
  const ledger=new AssetIdentity(store.db),batchId='bench-e2e'
  ledger.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.90',hostname:targetName,serial:'E2E-SN-A',health:'healthy'}]})
  const preview=ledger.previewBatch(batchId),node=ledger.admitBatch({batchId,previewDigest:preview.previewDigest,requestKey:'setup:admit',reason:'已核对测试节点'}).items[0]!.objectRef!
  const revision=store.db.readTx(d=>Number(d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision))
  new Lifecycle(store.db).apply({objectRef:node,targetState:'pending_debug',reason:'复核通过',requestKey:'bench-test:review',expectedRevision:revision,expectedGeneration:1,expectedTopologyRevision:1})
  const after=store.db.readTx(d=>Number(d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision))
  new Lifecycle(store.db).apply({objectRef:node,targetState:'debugging',reason:'隔离协议就绪',requestKey:'bench-test:debug',expectedRevision:after,expectedGeneration:1,expectedTopologyRevision:1})
  const profiles=new BenchmarkProfiles(store.db),draft=profiles.manageProfileDraft({profileId:'accept-hpl',name:'HPL 小规模验收',spec:{steps:[{
   id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,
   concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000,
  }]},requestKey:'setup:draft'})
  profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'setup:publish'})
  return node
 }finally{store.close()}
}

test('controlled legacy adapter: first review and narrow task navigation are read only',async({page,context},info)=>{
 const p=await privateProfile(),sid=await arrangeG7Assistant(p.home),ref=await arrange(p.home,'e2e-hpl-node')
 const install=provision(await realpath(p.dir));install.mode({})
 const query=(sql:string)=>{const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true});try{return db.prepare(sql).all()}finally{db.close()}}
 const router=await benchmarkRouter(),{routed}=router
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{

  await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([
   router.patch,
   {id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:install.source.command,env:install.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxParallelism:1,maxConcurrentOperations:1}}}},
  ]),{flag:'wx',mode:0o600})
  host=await startHost(p,router.env);await openWithAuth(page,context,host,true);await openAssistant(page)
  await router.configure(page)
  const todo=page.getByTestId('cluskit-todo-panel')
  expect(query('SELECT * FROM action_binding_heads')).toEqual([])
  const actions:string[]=[]
  page.on('request',r=>{if(r.url().endsWith('/api/cluskit.ui/actCard'))actions.push('actCard')})
  const {summary,reviewPane:pane,cardId,saved,assertNoStart}=await benchmarkInputCard(page,{home:p.home,sessionId:sid,prompt,targetRef:ref,profileId:'accept-hpl'})
  expect(routed).toEqual([prompt])
  const state=()=>({cardId,taskId:saved.taskId,actions,routed:routed.length,approvals:query('SELECT COUNT(*) AS n FROM action_binding_heads')[0]!.n,
   ops:query('SELECT COUNT(*) AS n FROM ops_operations')[0]!.n,bench:query('SELECT COUNT(*) AS n FROM benchmark_runs')[0]!.n})
  const compact=async(label:string)=>{
   const snapshot=await page.evaluate(()=>{
    const el=document.activeElement as HTMLElement
    const pane=document.querySelector<HTMLElement>('[data-cluskit-dock-tab]')
    return {focused:el.tagName+' '+(el.getAttribute('aria-label')??el.innerText.slice(0,32)),focusInside:!!el.closest('[data-cluskit-dock-tab]'),tab:pane?.dataset.cluskitDockTab,
     task:pane?.dataset.cluskitDockTask,card:pane?.dataset.reviewCard,x:pane?.scrollWidth,w:pane?.clientWidth,y:pane?.scrollHeight,h:pane?.clientHeight,scroll:pane?.scrollTop,
     docOverflow:document.documentElement.scrollWidth-window.innerWidth,rightTools:Array.from(document.querySelectorAll('[data-sidebar-right-session] button')).map(x=>x.getAttribute('aria-label')||x.getAttribute('title')).filter(Boolean).slice(0,18)}
   })
   console.log(label,JSON.stringify(snapshot),JSON.stringify(state()))
   await page.screenshot({path:info.outputPath(label+'.png')})
   return snapshot
  }
  const origin=summary.getByRole('button',{name:'查看详情',exact:true}),review=pane.getByRole('button',{name:'审核当前基准执行端',exact:true})
  await expect(review).toBeVisible()
  await expect.soft(pane).toBeFocused()
  expect.soft((await compact('wide')).focusInside).toBe(true)
  const draft='未提交，保留原草稿'
  const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await composer.fill(draft)
  await page.keyboard.press('Escape')
  await expect(pane).toBeVisible()
  await expect(composer).toHaveText(draft)
  await page.setViewportSize({width:900,height:520})
  await review.scrollIntoViewIfNeeded()
  await pane.hover()
  await page.mouse.wheel(0,150)
  await expect.poll(()=>pane.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
  const layout=await compact('narrow')
  expect.soft(layout.docOverflow).toBe(0)
  expect.soft(layout.w).toBe(layout.x)
  await review.click()
  const modal=page.getByRole('dialog',{name:'审核当前基准执行端',exact:true})
  await expect(modal).toContainText('benchmark.execute')
  await expect.soft(modal.locator('[data-modal-autofocus]')).toBeFocused()
  await compact('review-dialog')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(pane).toBeVisible()
  await expect.soft(review).toBeFocused()
  const back=await compact('review-dismissed')
  expect.soft(back.scroll).toBe(layout.scroll)
  await page.keyboard.press('Escape')
  await expect.soft(pane).toBeHidden()
  await expect.soft(origin).toBeFocused()
  await compact('review-dismissed-twice')

  await openCardReview(page,cardId)
  await expect(review).toBeVisible()
  await expect(pane).toHaveAttribute('data-review-card',cardId)
  await expect(composer).toHaveText(draft)
  await expect.soft(pane).toBeFocused()
  expect.soft((await compact('review-reopened')).focusInside).toBe(true)
  const collapse=page.locator('[data-sidebar-right-session]').getByRole('button',{name:'Collapse right sidebar',exact:true})
  await collapse.click()
  await expect(pane).toBeHidden()
  await expect.soft(origin).toBeFocused()
  await compact('native-collapsed')
  await openCardReview(page,cardId)
  await expect(review).toBeVisible()
  await expect(pane).toHaveAttribute('data-review-card',cardId)
  await expect.soft(pane).toBeFocused()
  await compact('native-reopened')
  const close=page.locator('[data-sidebar-right-session]').getByRole('button',{name:'Close',exact:true})
  await expect(close).toHaveCount(1)
  await close.click()
  await expect(pane).toHaveCount(0)
  await expect.soft(origin).toBeFocused()
  await compact('native-closed')
  await openCardReview(page,cardId)
  await expect(pane).toBeFocused()
  await expect(review).toBeVisible()
  await compact('native-fresh-tab')
  assertNoStart()
  const taskToggle=todo.getByRole('button',{name:/^任务/u})
  await expect(taskToggle).toBeVisible()
  if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click()
  // The list exposes titles rather than raw IDs. Resolve this fixture's title
  // and still assert the selected task ID on the opened pane below.
  const title=query('SELECT id,title FROM tasks').find(item=>item.id===saved.taskId)?.title
  expect(title).toBeTruthy()
  const row=todo.getByRole('button',{name:'查看详情：'+title,exact:true})
  await row.click()
  const detail=page.locator('[data-sidebar-right-session] [data-cluskit-dock-tab="cluskit-matter-detail"]')
  await expect(detail).toHaveAttribute('data-cluskit-dock-task',saved.taskId)
  const tab=detail.getByRole('tab',{name:'概览与阶段',exact:true})
  await expect(tab).toBeVisible()
  await expect.soft(detail).toBeFocused()
  const newly=await compact('task-detail')
  expect.soft(newly.focusInside).toBe(true)
  await tab.press('Escape')
  await expect.soft(detail).toBeHidden()
  await expect.soft(row).toBeFocused()
  await compact('task-dismissed')
  await row.click()
  await expect(detail).toHaveAttribute('data-cluskit-dock-task',saved.taskId)
  await expect(composer).toHaveText(draft)
  await expect.soft(detail).toBeFocused()
  expect.soft((await compact('task-reopened')).focusInside).toBe(true)
  if(await taskToggle.getAttribute('aria-expanded')==='true')await taskToggle.click()
  await openCardReview(page,cardId)
  await expect(review).toBeVisible()
  await expect.soft(pane).toBeFocused()
  await compact('from-task-to-card')
  await page.keyboard.press('Escape')
  await expect(pane).toBeHidden()
  await expect(origin).toBeFocused()
  await expect(composer).toHaveText(draft)
  await expect(summary).toHaveCount(1)
  const wire=await readFile(join(install.tasks,'bench-calls.jsonl'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e})
  expect(wire).toBe('')
  expect(actions).toEqual([]);expect(query('SELECT * FROM action_binding_heads')).toEqual([])
  assertNoStart();expect(routed).toEqual([prompt])
 }catch(e){console.log('FAIL',e);await page.screenshot({path:info.outputPath('caught.png')});throw e}
 finally{await host?.close();await router.close();await p.close()}
})
