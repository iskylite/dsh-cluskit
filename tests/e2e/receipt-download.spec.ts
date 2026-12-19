import {expect,test} from '@playwright/test'
import {createHash} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {TaskControl} from '../../packages/plugin-ops-store/src/control.ts'
import {openSessionTask,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant} from './m12-g7-support.ts'

test('owner can download a frozen 10 MiB artifact from the native receipt panel',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  const {home}=profile,sessionId=await arrangeG7Assistant(home),file=join(home,'cluskit','ops.db')
  const db=new OpsDatabase(file,false),label='B10 大文件原件核对'
  let taskId:string
  try{taskId=new TaskControl(db).createTask(sessionId,label,'general')}finally{db.close()}
  host=await startHost(profile)
  const origin=host.origin,external:string[]=[],reads:number[]=[],wire:Promise<number>[]=[]
  await context.route('**/*',route=>{
   const url=new URL(route.request().url())
   if(url.origin===origin||!['http:','https:'].includes(url.protocol))return route.continue()
   external.push(url.origin)
   return route.abort()
  })
  const handoffChecks:number[]=[]
  page.on('response',response=>{
   if(new URL(response.url()).pathname!=='/api/cluskit.ui/dockReceipts')return
   const q=response.request().postDataJSON()?.payload?.args?.request
   if(q?.preview&&q.download===undefined&&reads.length)handoffChecks.push(reads.length)
   if(q?.download===true){
    reads.push(q.previewOffset??0)
    wire.push(response.body().then(body=>body.length))
   }
  })
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  // Exercise the entire allowed size and JSON escaping on a real owner transport.
  const chunk=256*1024,filename='frozen.md',targetRelPath='outputs/'+filename
  const text=Array.from({length:40},(_,i)=>i===0?'"'.repeat(chunk):i===1?'原'.repeat(87380)+'末!':String(i).padStart(2,'0')+'"'.repeat(chunk-2)).join('')
  const sha256=createHash('sha256').update(text).digest('hex'),task={taskId,expectedRevision:1}
  const {artifactId}=await invoke<{artifactId:string}>(page,'cluskit.rsi/stageArtifact',{...task,filename,text,requestKey:'b10-large-stage'})
  const {publicationId,previewDigest}=await invoke<{publicationId:string;previewDigest:string}>(page,'cluskit.rsi/previewPublication',
   {...task,artifactId,targetRelPath,requestKey:'b10-large-preview'})
  await invoke(page,'cluskit.rsi/confirmPublication',{publicationId,previewDigest,expectedOldSha256:null})
  const accepted=await invoke<{verifiedOutputSha256:string}>(page,'cluskit.rsi/verifyAcceptance',
   {...task,publicationIds:[publicationId],requestKey:'b10-large-accept'})
  expect(accepted.verifiedOutputSha256).toBe(sha256)
  const guard=new DatabaseSync(file,{readOnly:true})
  const snapshot=()=>guard.prepare('SELECT (SELECT count(*) FROM task_acceptances) AS accepted,(SELECT count(*) FROM publications) AS published,(SELECT count(*) FROM ops_operations) AS operations').get()
  try{
   const baseline=snapshot()
   expect(baseline).toEqual({accepted:1,published:1,operations:1})
   expect(guard.prepare('SELECT kind,provider_id FROM ops_operations').all()).toEqual([{kind:'publication',provider_id:'rsi:local-workspace'}])
   // DSH host keeps SessionPanelToggle disabled while data-content-phase="hero"; open the task pane directly via dock-open.
   await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid:sessionId,taskId})
   const right=page.locator('[data-sidebar-right-session][data-sidebar-right-open="true"]')
   await expect(right.getByTestId('cluskit-matter-detail-v2')).toBeVisible({timeout:15000})
   await right.getByRole('button',{name:'技术信息与历史审计',exact:true}).click()
   await right.getByRole('button',{name:/回执与产出文件/u}).click()
   await right.getByText('预览已验收原件',{exact:true}).click()
   const raw=right.locator('pre.cluskit-dock-original')
   await expect(raw).toBeVisible()
   expect(await raw.textContent()).toBe(text.slice(0,8192))
   expect(reads).toHaveLength(0)
   const save=right.getByRole('button',{name:'下载原件',exact:true})
   await expect(save).toBeEnabled()
   const start=performance.now()
   const [download]=await Promise.all([page.waitForEvent('download'),save.click()])
   const bytes=await readFile(await download.path()),elapsedMs=performance.now()-start
   const original=guard.prepare('SELECT content FROM artifacts WHERE artifact_id=?').get(artifactId)!.content as Uint8Array
   expect(bytes.length).toBe(10*1024*1024)
   expect(bytes.equals(original)).toBe(true)
   expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256)
   expect(download.suggestedFilename()).toBe('original-'+sha256.slice(0,16)+'.txt')
   expect(reads).toEqual(Array.from({length:40},(_,i)=>i*chunk))
   expect(handoffChecks).toEqual([40])
   const maxResponseBytes=Math.max(...await Promise.all(wire))
   expect(maxResponseBytes).toBeGreaterThan(512*1024)
   expect(maxResponseBytes).toBeLessThan(513*1024)
   expect(snapshot()).toEqual(baseline)
   expect(external).toEqual([])
   await expect(right.getByText('已请求下载，请在浏览器中确认。',{exact:true})).toBeVisible()
   await page.screenshot({path:info.outputPath('owner-large.png'),animations:'disabled'})
   const offsets=[...reads]
   // Negative control only after the genuine, untouched browser download.
   // Changing generation on page two must suppress the entire file, not
   // produce a partial download, a workspace fallback or a cached replay.
   let attempted=0,downloads=0
   page.on('download',()=>downloads++)
   await page.route(origin+'/api/cluskit.ui/dockReceipts',route=>{
    const request=route.request().postDataJSON(),q=request.payload.args.request
    if(q.download===true&&++attempted===2){
     q.preview.generation++
     return route.continue({postData:JSON.stringify(request)})
    }
    return route.continue()
   })
   await save.click()
   await expect(right.getByText('未能确认保存，请重新查看回执。',{exact:true})).toBeVisible()
   expect(attempted).toBe(2)
   expect(downloads).toBe(0)
   expect(snapshot()).toEqual(baseline)
   expect(external).toEqual([])
   const proof=info.outputPath('download.json')
   await writeFile(proof,JSON.stringify({bytes:bytes.length,sha256,elapsedMs,reads:offsets.length,offsets,handoffChecks,maxResponseBytes,external,baseline,staleRequests:attempted,staleDownloads:downloads}))
   await info.attach('frozen download',{path:proof,contentType:'application/json'})
  }finally{guard.close()}
 }finally{await host?.close();await profile.close()}
})
