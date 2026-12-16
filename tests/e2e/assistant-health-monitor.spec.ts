import {openCardReview} from './card-review-support.ts'
import {test,expect,type Page} from '@playwright/test'
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'
import {provision} from '../fixtures/benchmark-witness.ts'

type Json=Record<string,any>
const inventoryFixture=fileURLToPath(new URL('../fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url))
async function jsonLines(path:string){
 try{return (await readFile(path,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as Json)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error}
}

/** Observe native geometry without resetting scroll or overriding layout. */
async function settledNativeLayout(page:Page){
 return page.evaluate(async()=>{
  const rect=(element:Element)=>{
   const r=element.getBoundingClientRect(),round=(n:number)=>Math.round(n*100)/100
   return {left:round(r.left),top:round(r.top),width:round(r.width),height:round(r.height),right:round(r.right),bottom:round(r.bottom)}
  }
  const item=(element:Element|null)=>{
   if(!element)return null
   const style=getComputedStyle(element)
   return {tag:element.tagName,className:element.className,rect:rect(element),scrollLeft:element.scrollLeft,scrollTop:element.scrollTop,
    clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,clientHeight:element.clientHeight,scrollHeight:element.scrollHeight,
    overflowX:style.overflowX,overflowY:style.overflowY,minWidth:style.minWidth,width:style.width,transform:style.transform,paddingLeft:style.paddingLeft,paddingRight:style.paddingRight}
  }
  const sample=()=>{
   const title=document.querySelector('nav[aria-label="Session hierarchy"]'),content=document.querySelector('[data-conversation-content]'),card=document.querySelector('.cluskit-composer')
   const chain=(start:Element|null)=>{const out=[];for(let e=start;e;e=e.parentElement)out.push(item(e));return out}
   return {viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,devicePixelRatio,visual:visualViewport?{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null},
    fonts:document.fonts.status,nativeTrackAnimating:document.querySelector('[data-animating]')!==null,
    targets:{title:item(title),header:item(title?.closest('header,[role="banner"]')??null),content:item(content),card:item(card),input:item(card?.querySelector('[data-composer-input][contenteditable="true"]')??null),
     user:item(document.querySelector('[data-chat-flow-kind="user"]')),assistant:item(document.querySelector('[data-chat-flow-kind="assistant-step"]')),rightbar:item(document.querySelector('[data-rightbar-col]'))},
    ancestors:{title:chain(title),content:chain(content),card:chain(card)},document:item(document.documentElement),body:item(document.body)}
  }
  const before=sample()
  await document.fonts.ready
  let after=sample(),previous='',stableFrames=0,frames=0
  for(;frames<120&&stableFrames<2;frames++){
   await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
   after=sample()
   const fingerprint=JSON.stringify(after)
   const ready=after.fonts==='loaded'&&!after.nativeTrackAnimating&&after.targets.title!==null&&after.targets.content!==null&&after.targets.card!==null
   stableFrames=ready&&fingerprint===previous?stableFrames+1:0
   previous=fingerprint
  }
  return {before,after,frames,stableFrames,settled:stableFrames>=2}
 })
}

type PublicCall=<T=Json>(method:string,request:object)=>Promise<T>

/** Public protocol discovery and lifecycle, with no synthetic POD wrapper. */
async function discoverNode(rpc:PublicCall,sessionId:string,bindingRevision:number,paths:{control:string;wire:string;state:string;effects:string}){
 const config={transport:'stdio',command:process.execPath,args:[inventoryFixture,paths.control,paths.wire,paths.state,paths.effects],env:[]}
 const checked=await rpc('cluskit.mcp/preview',{config}),connection=await rpc('cluskit.mcp/save',{name:'单节点交付隔离库存',config:checked.config,previewDigest:checked.digest}),catalog=await rpc('cluskit.mcp/syncTools',connection)
 const tool=(name:string)=>({...connection,toolName:name,digest:catalog.tools.find((item:Json)=>item.toolName===name)!.digest})
 for(const name of ['discover','task_status','task_stream'])await rpc('cluskit.mcp/reviewToolSemantics',{...tool(name),sessionId,expectedBindingRevision:bindingRevision,requestKey:'node-delivery-review-'+name,expectedRevision:0,effect:'read',action:'node.delivery.inventory.'+name})
 const plan=await rpc('cluskit.ledger/saveDiscoveryPlan',{name:'单节点交付隔离盘点',sourceKind:'inband_ssh',connectionId:connection.connectionId,scope:{targets:['192.0.2.25']},cronExpr:'0 0 * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',enabled:false,review:{revision:connection.revision,discoverDigest:tool('discover').digest,statusDigest:tool('task_status').digest,streamDigest:tool('task_stream').digest}})
 const scan=async(requestKey:string)=>{
  const q={planId:plan.planId,revision:plan.revision,requestKey},receipt=await rpc('cluskit.ledger/scanNow',q)
  await expect.poll(async()=>{const current=await rpc('cluskit.ledger/scanNow',q);expect(current.leaseId).toBe(receipt.leaseId);return current.state},{timeout:20000}).toBe('settled')
  return {receipt,batch:await rpc('cluskit.ledger/previewDiscoveryBatch',{batchId:receipt.leaseId})}
 }
 const first=await scan('node-delivery-inventory-first'),ready=first.batch.items.filter((item:Json)=>item.status==='ready');expect(ready).toHaveLength(1)
 const admitted=await rpc('cluskit.ledger/admitDiscoveryBatch',{batchId:first.receipt.leaseId,previewDigest:first.batch.previewDigest,candidateIds:ready.map((item:Json)=>item.candidateId),requestKey:'node-delivery-admit',reason:'本人仅纳管本地隔离协议节点，用于软件流程验收，不证明现场硬件或HPL性能。'})
 expect(admitted.items[0].status).toBe('admitted');const node=admitted.items[0].objectRef as string
 for(const targetState of ['pending_debug','debugging']){
  const detail=await rpc('cluskit.ledger/assetDetail',{objectRef:node}),topology=await rpc('cluskit.ledger/topologySnapshot',{})
  await rpc('cluskit.ledger/applyLifecycle',{objectRef:node,targetState,expectedRevision:detail.asset.revision,expectedGeneration:topology.recoveryGeneration,expectedTopologyRevision:topology.topologyRevision,requestKey:'node-delivery-lifecycle-'+targetState,reason:'本人确认该隔离协议节点进入本地维护测试；不是设备性能验收。'})
 }
 const refresh=await scan('node-delivery-inventory-after-lifecycle')
 expect(refresh.batch.items).toMatchObject([{status:'admitted',objectRef:node}])
 return {node,connection,plan,first,admitted,refresh}
}

test('native health observation is explicitly enabled, merges investigations and resolves signals without claiming repair or service recovery',async({page,context},info)=>{
 test.setTimeout(170000)
 const p=await privateProfile(),witness=provision(await realpath(p.dir));witness.mode({});witness.nhcMode({health:'healthy'})
 const paths={control:join(p.dir,'health-inventory-control.json'),wire:join(p.dir,'health-inventory-wire.jsonl'),state:join(p.dir,'health-inventory-state.json'),effects:join(p.dir,'health-inventory-effects.jsonl')}
 const rpcWire:Json[]=[],checks:Json[]=[],layouts:Json[]=[],pending=new Set<Promise<void>>(),pageErrors:string[]=[]
 let host:Awaited<ReturnType<typeof startHost>>|undefined,phase='public node setup',sessionId=''
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(p.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const table=(name:string)=>audit(db=>db.prepare('SELECT * FROM '+name).all())
 const nhcCalls=()=>jsonLines(join(witness.tasks,'nhc-calls.jsonl')),benchCalls=()=>jsonLines(join(witness.tasks,'bench-calls.jsonl'))
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 page.on('response',response=>{
  const request=response.request(),url=new URL(response.url())
  if(request.method()!=='POST'||!/^\/api\/cluskit\.(ui|mcp|ledger|bench|health|pod|incident|serving)\//u.test(url.pathname))return
  const body=request.postDataBuffer()??Buffer.alloc(0),row:Json={source:'native browser',method:url.pathname.slice(5),bytes:body.length,sha256:createHash('sha256').update(body).digest('hex'),bodyBase64:body.toString('base64'),request:JSON.parse(body.toString()),status:response.status()};rpcWire.push(row)
  const capture=response.json().then(value=>{row.response=value},()=>{row.responseUnavailable=true}).finally(()=>pending.delete(capture));pending.add(capture)
 })
 const evidence=async(name:string,value:unknown)=>{await mkdir(info.outputDir,{recursive:true});await writeFile(info.outputPath(name),JSON.stringify(value,null,2),{mode:0o600})}
 const screenshot=async(name:string)=>{const measured=await settledNativeLayout(page),dialog=await page.getByRole('dialog',{name:'健康观察规则',exact:true}).boundingBox();layouts.push({name,measured,dialog});expect(measured.settled).toBe(true);expect(measured.after.viewport).toMatchObject({width:1280,height:820,scrollX:0,scrollY:0});expect(dialog!.y).toBeGreaterThanOrEqual(0);expect(dialog!.y+dialog!.height).toBeLessThanOrEqual(measured.after.viewport.height);await page.screenshot({path:info.outputPath(name),animations:'disabled'})}
 try{
  const files=['packages/plugin-cluskit-ops/dist/health-monitor.js','packages/plugin-ops-ui/dist/client.js','tests/e2e/assistant-health-monitor.spec.ts']
  const build=await Promise.all(files.map(async file=>{const bytes=await readFile(new URL('../../'+file,import.meta.url));return {file,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length}}));checks.push({phase:'actual compiled health service/client and exact spec',build})
  await writeFile(paths.control,JSON.stringify({address:'192.0.2.25',hostname:'health-observation-node',serial:'HEALTH-OBSERVATION-001',uuid:'19b8496f-e3bf-4335-8b97-5ec02b565b16'}),{mode:0o600})
  await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:witness.source.command,env:witness.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}}}]),{flag:'wx',mode:0o600})
  host=await startHost(p);await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  const envelope=async(method:string,request:object)=>{const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}});const value=await response.json() as Json;rpcWire.push({source:'public owner API',method,request,response:value});return value}
  const rpc:PublicCall=async<T,>(method:string,request:object):Promise<T>=>{const value=await envelope(method,request);expect(value.result?.ok,method+': '+JSON.stringify(value)).toBe(true);return value.result.value as T}
  const responseFor=(method:string,predicate:(q:Json)=>boolean=()=>true)=>page.waitForResponse(response=>response.url().endsWith('/api/'+method)&&predicate(response.request().postDataJSON()?.payload?.args?.request??{}))
  await page.getByRole('button',{name:'运维助手',exact:true}).click();await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000});sessionId=assistantIdentity(p.home)!
  const state=await rpc('cluskit.ui/assistantActions',{sessionId,limit:50}),assets=await discoverNode(rpc,sessionId,state.binding.revision,paths),topology=await rpc('cluskit.ledger/topologySnapshot',{})
  checks.push({phase,assets});expect(table('ops_assets')).toHaveLength(1);expect(table('ops_assets')[0]).toMatchObject({kind:'node',lifecycle_state:'debugging'})
  phase='explicit independent NHC source review and binding without sampling'
  const config={transport:'stdio',command:witness.nhc,args:['mcp'],env:[]},checked=await rpc('cluskit.mcp/preview',{config}),connection=await rpc('cluskit.mcp/save',{name:'隔离独立NHC来源',config:checked.config,previewDigest:checked.digest}),catalog=await rpc('cluskit.mcp/syncTools',connection),digest=catalog.tools.find((t:Json)=>t.toolName==='nhc')!.digest
  await rpc('cluskit.mcp/reviewToolSemantics',{...connection,toolName:'nhc',digest,sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-nhc-semantic-review',expectedRevision:0,effect:'read',action:'health.nhc.observe'})
  const settings=await openSettingsPage(page,'mcp',{settleFirstRun:true})
  const sourceCard=settings.locator('article').filter({has:page.getByRole('heading',{name:'隔离独立NHC来源',exact:true})})
  const previewSource=sourceCard.getByRole('button',{name:'查看独立巡检源',exact:true})
  const sourceDialog=page.getByRole('dialog',{name:'首次绑定独立巡检源',exact:true})
  await previewSource.click();await expect(sourceDialog).toContainText(digest.slice(0,16))
  await sourceDialog.getByRole('button',{name:'取消',exact:true}).click()
  await expect(sourceDialog).toBeHidden();expect(table('nhc_source_binding')).toHaveLength(0);expect(await nhcCalls()).toEqual([])
  await previewSource.click()
  const bindResponse=responseFor('cluskit.pod/bindNhc')
  await sourceDialog.getByRole('button',{name:'确认绑定巡检源',exact:true}).click()
  const sent=(await bindResponse).request().postDataJSON().payload.args.request
  expect(sent).toEqual({connectionId:connection.connectionId,revision:connection.revision,digest,expectedGeneration:topology.recoveryGeneration,
   requestKey:expect.any(String),previewDigest:expect.stringMatching(/^[a-f0-9]{64}$/u)})
  await expect(sourceCard.getByRole('status')).toContainText('已绑定独立巡检源')
  expect(await nhcCalls()).toEqual([]);expect(table('nhc_source_actions')).toHaveLength(1)
  expect(table('nhc_checks')).toHaveLength(0);expect(table('health_rules')).toHaveLength(0)
  await previewSource.click();await expect(sourceCard.getByRole('status')).toContainText('已有独立巡检源记录')
  await expect(sourceDialog).toBeHidden();expect(table('nhc_source_actions')).toHaveLength(1)
  await page.keyboard.press('Escape');await expect(settings).toBeHidden()
  phase='real node benchmark draft materialized for native detail only, zero approval and Start'
  const profile=await rpc('cluskit.bench/manageProfileDraft',{profileId:'health-context-only',name:'健康观察关联事项',requestKey:'health-profile',spec:{steps:[{id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
  await rpc('cluskit.bench/publishProfile',{draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'health-profile-publish'})
  const binding=await rpc('cluskit.ui/previewConfiguredBenchmarkAction',{sessionId,action:'benchmark.execute'})
  await rpc('cluskit.ui/reviewConfiguredBenchmarkAction',{sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-benchmark-binding',expectedRevision:binding.expectedRevision,action:'benchmark.execute',expectedPreviewDigest:binding.previewDigest})
  const draft=await rpc('cluskit.ui/prepareBenchmarkDraft',{sessionId,expectedBindingRevision:state.binding.revision,requestKey:'health-context-draft',name:'节点健康观察设置',targetRef:assets.node,profileId:'health-context-only',version:1}),card=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.benchmark.preview',draftId:draft.draftId})
  const benchmarkCard=await openCardReview(page,card.cardId);await expect(benchmarkCard.getByRole('button',{name:'授权并预演本次基准',exact:true})).toBeVisible({timeout:15000})
  const authorize=responseFor('cluskit.ui/actCard',q=>q.cardId===card.cardId&&q.verb==='authorize_benchmark_work');await benchmarkCard.getByRole('button',{name:'授权并预演本次基准',exact:true}).click();expect((await(await authorize).json()).result).toMatchObject({ok:true,value:{status:'settled'}})
  expect(table('benchmark_runs')).toHaveLength(1);expect(table('ops_operations')).toEqual([]);expect(table('action_mandates')).toEqual([])
  const todo=page.getByTestId('cluskit-todo-panel'),taskToggle=todo.getByRole('button',{name:/^任务/u})
  const openContextTask=async()=>{
   if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click()
   const task=todo.getByRole('button',{name:'查看详情：节点健康观察设置',exact:true})
   await expect(task).toBeVisible();await task.click()
   await expect(page.getByRole('region',{name:'事项详情',exact:true})).toHaveAttribute('data-cluskit-dock-task',draft.taskId)
  }
  await openContextTask()
  await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与交付',exact:true}).click();await page.getByRole('region',{name:'事项详情',exact:true}).getByRole('button',{name:'配置健康监控规则',exact:true}).click()
  const modal=page.getByRole('dialog',{name:'健康观察规则',exact:true});await expect(modal).toBeVisible();await expect(modal.getByRole('button',{name:'保存观察草案',exact:true})).toBeEnabled()
  const verifyHealthLayout=async(label:string)=>{
   const heading=modal.getByRole('heading',{name:'健康观察规则',exact:true}),close=modal.getByRole('button',{name:'关闭',exact:true}).first(),scroller=modal.locator('.cluskit-business-modal-content')
   await heading.scrollIntoViewIfNeeded();await expect(heading).toBeInViewport();await close.scrollIntoViewIfNeeded();await close.click({trial:true})
   const measured=await modal.evaluate(dialog=>{
    const rect=(element:Element)=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}}
    const form=dialog.querySelector('[role="group"][aria-label="健康观察参数"]')!,content=dialog.querySelector('.cluskit-business-card')!,frame=dialog.querySelector('.cluskit-business-modal-content')!,style=getComputedStyle(form)
    return {dialog:rect(dialog),viewport:{height:innerHeight,width:innerWidth},scrollFrame:{rect:rect(frame),scrollTop:frame.scrollTop,clientHeight:frame.clientHeight,scrollHeight:frame.scrollHeight,clientWidth:frame.clientWidth,scrollWidth:frame.scrollWidth},content:{rect:rect(content),clientWidth:content.clientWidth,scrollWidth:content.scrollWidth},fieldsetCount:dialog.querySelectorAll('fieldset').length,
     form:{rect:rect(form),border:[style.borderTopWidth,style.borderRightWidth,style.borderBottomWidth,style.borderLeftWidth]},rows:[...form.querySelectorAll('label')].map(row=>({label:rect(row),input:rect(row.querySelector('input')!)}))}
   })
   expect(measured.dialog.top).toBeGreaterThanOrEqual(0);expect(measured.dialog.bottom).toBeLessThanOrEqual(measured.viewport.height)
   expect(measured.scrollFrame.scrollWidth).toBeLessThanOrEqual(measured.scrollFrame.clientWidth+1)
   expect(measured.rows).toHaveLength(4);expect(measured.fieldsetCount).toBe(0);expect(measured.form.border).toEqual(['0px','0px','0px','0px'])
   expect(measured.content.scrollWidth).toBeLessThanOrEqual(measured.content.clientWidth+1)
   for(const [index,row]of measured.rows.entries()){
    if(index)expect(row.label.top).toBeGreaterThanOrEqual(measured.rows[index-1]!.label.bottom-0.5)
    expect(row.input.left).toBeGreaterThanOrEqual(row.label.left-0.5);expect(row.input.right).toBeLessThanOrEqual(row.label.right+0.5)
   }
   const buttons=modal.locator('footer button'),reachable:Json[]=[],scrollPositions:number[]=[]
   const containedAfterScroll=async()=>{const box=await modal.boundingBox();expect(box!.y).toBeGreaterThanOrEqual(0);expect(box!.y+box!.height).toBeLessThanOrEqual(measured.viewport.height);const top=await scroller.evaluate(element=>element.scrollTop);scrollPositions.push(top);return top}
   const layoutRecord={label,healthForm:measured,reachableFooterButtons:reachable,reachedEpisodes:[] as {text:string;contentScrollTop:number}[],scrollPositions,headerAccessibleAfterContentScroll:false};layouts.push(layoutRecord)
   if(measured.scrollFrame.scrollHeight>measured.scrollFrame.clientHeight+1){
    const wheelPoint=await scroller.evaluate(element=>{const r=element.getBoundingClientRect(),x=r.width/2,y=12,hit=document.elementFromPoint(r.left+x,r.top+y);return {x,y,hitInside:hit!==null&&element.contains(hit),hitTag:hit?.tagName}})
    layouts.push({label:label+' native wheel target',wheelPoint});expect(wheelPoint.hitInside).toBe(true)
    await scroller.hover({position:{x:wheelPoint.x,y:wheelPoint.y},timeout:5000});await page.mouse.wheel(0,measured.scrollFrame.scrollHeight)
    await expect.poll(()=>scroller.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);await containedAfterScroll()
   }
   for(let index=0;index<await buttons.count();index++){
    const button=buttons.nth(index);await button.scrollIntoViewIfNeeded();await expect(button).toBeInViewport();reachable.push({name:await button.innerText(),rect:await button.boundingBox(),contentScrollTop:await containedAfterScroll()})
   }
   const episodes=modal.locator('article'),reachedEpisodes=layoutRecord.reachedEpisodes
   for(let index=0;index<await episodes.count();index++){
    const episode=episodes.nth(index);await episode.scrollIntoViewIfNeeded();await expect(episode).toBeInViewport();await episode.getByRole('button',{name:'查看调查事项',exact:true}).click({trial:true});reachedEpisodes.push({text:await episode.innerText(),contentScrollTop:await containedAfterScroll()})
   }
   if(measured.scrollFrame.scrollHeight>measured.scrollFrame.clientHeight+1)expect(Math.max(...scrollPositions)).toBeGreaterThan(0)
   await heading.scrollIntoViewIfNeeded();await expect(heading).toBeInViewport();await close.scrollIntoViewIfNeeded();await close.click({trial:true});await containedAfterScroll()
   layoutRecord.headerAccessibleAfterContentScroll=true
  }
  await verifyHealthLayout('initial native form rows and operation reachability')
  phase='native health draft and preview are inert'
  await modal.getByRole('spinbutton',{name:'检查间隔（秒）',exact:true}).fill('300');await modal.getByRole('spinbutton',{name:'连续异常次数',exact:true}).fill('1');await modal.getByRole('spinbutton',{name:'连续健康次数',exact:true}).fill('1');await modal.getByRole('spinbutton',{name:'恢复稳定窗口（秒）',exact:true}).fill('0')
  await modal.getByRole('checkbox',{name:'持续异常时建立调查事项，不执行设备修复',exact:true}).check()
  const savedResponse=responseFor('cluskit.health/save');await modal.getByRole('button',{name:'保存观察草案',exact:true}).click();const saved=(await(await savedResponse).json()).result;expect(saved.ok).toBe(true);expect(saved.value).toMatchObject({enabled:false,onUnhealthy:'open_incident',unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0})
  await expect(modal.getByRole('button',{name:'核对启用预演',exact:true})).toBeEnabled();expect(await nhcCalls()).toEqual([]);expect(table('health_occurrences')).toEqual([])
  const previewResponse=responseFor('cluskit.health/preview',q=>q.ruleId===saved.value.ruleId);await modal.getByRole('button',{name:'核对启用预演',exact:true}).click();expect((await(await previewResponse).json()).result.ok).toBe(true)
  await expect(modal.getByRole('button',{name:'确认启用定时观察',exact:true})).toBeEnabled();expect(await nhcCalls()).toEqual([]);expect(table('health_occurrences')).toEqual([])
  const enabledResponse=responseFor('cluskit.health/setEnabled',q=>q.enabled===true);await modal.getByRole('button',{name:'确认启用定时观察',exact:true}).click();const enabled=(await(await enabledResponse).json()).result;expect(enabled.ok).toBe(true);expect(enabled.value.enabled).toBe(true)
  await expect(modal.getByRole('button',{name:'检查一次',exact:true})).toBeEnabled()
  const sample=async(health:'healthy'|'unhealthy')=>{
   witness.nhcMode({health});const response=responseFor('cluskit.health/sampleNow');await modal.getByRole('button',{name:'检查一次',exact:true}).click();const wire=await response,result=(await wire.json()).result;expect(result.ok).toBe(true)
   const receipt=result.value;await expect.poll(()=>audit(db=>db.prepare('SELECT state FROM health_occurrences WHERE occurrence_id=?').get(receipt.occurrenceId)?.state),{timeout:20000}).toBe('complete')
   const occurrence=audit(db=>db.prepare('SELECT * FROM health_occurrences WHERE occurrence_id=?').get(receipt.occurrenceId))!;expect(occurrence).toMatchObject({health,reason:null});expect(occurrence.evidence_id).toEqual(expect.any(String))
   const current=await rpc('cluskit.health/list',{});checks.push({phase:'real scoped NHC observation',health,request:wire.request().postDataJSON().payload.args.request,receipt,occurrence,current});return current
  }
  phase='abnormal signal opens one manual investigation and recurring samples merge'
  const first=await sample('unhealthy');expect(first.episodes).toHaveLength(1);const episode=first.episodes[0];expect(episode).toMatchObject({state:'active',previousEpisodeId:null,incidentId:expect.any(String),taskId:expect.any(String)})
  const details=await rpc('cluskit.health/episode',{episodeId:episode.episodeId});expect(details.signals.length).toBeGreaterThan(0);expect(table('incidents')).toHaveLength(1)
  expect(audit(db=>db.prepare('SELECT task_kind,status,status_reason FROM tasks WHERE id=?').get(episode.taskId))).toEqual({task_kind:'incident',status:'waiting_user',status_reason:'input_required'})
  await expect(modal.getByRole('button',{name:'刷新现状',exact:true})).toBeEnabled();await modal.getByRole('button',{name:'刷新现状',exact:true}).click();await modal.getByRole('button',{name:'异常与恢复记录',exact:true}).click();await expect(modal.getByText(/异常调查中/u)).toBeVisible();await verifyHealthLayout('enabled rule rows and operation reachability');await modal.getByRole('group',{name:'健康观察参数',exact:true}).scrollIntoViewIfNeeded();await screenshot('native-health-active-investigation.png')
  const repeated=await sample('unhealthy');expect(repeated.episodes).toHaveLength(1);expect(repeated.episodes[0].episodeId).toBe(episode.episodeId);expect(table('incidents')).toHaveLength(1)
  phase='healthy signal resolves the episode without closing the incident or restoring service'
  const healthy=await sample('healthy');expect(healthy.episodes).toHaveLength(1);expect(healthy.episodes[0]).toMatchObject({episodeId:episode.episodeId,state:'resolved',incidentId:episode.incidentId,taskId:episode.taskId})
  expect(audit(db=>db.prepare('SELECT status FROM incidents WHERE incident_id=?').get(episode.incidentId)?.status)).toBe('open');expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('debugging')
  phase='recurrence links to the prior episode and reuses the still-open investigation'
  const recurring=await sample('unhealthy');expect(recurring.episodes).toHaveLength(2);const active=recurring.episodes.find((e:Json)=>e.state==='active');expect(active).toMatchObject({previousEpisodeId:episode.episodeId,incidentId:episode.incidentId,taskId:episode.taskId});expect(active.episodeId).not.toBe(episode.episodeId);expect(table('incidents')).toHaveLength(1)
  phase='owner investigation stores a proposal without drain, action or Wait; registration cancelled'
  const source=await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})
  const [support,counter]=source.observations.map((r:Json)=>r.observation_id)
  expect(support).toBeTruthy();expect(counter).toBeTruthy();expect(support).not.toBe(counter)
  await modal.getByRole('button',{name:'查看调查事项',exact:true}).first().click()
  const investigation=page.getByRole('region',{name:'事项详情',exact:true})
  const choose=async(name:RegExp,value:string)=>{
   await investigation.getByRole('button',{name}).click()
   await page.getByRole('menuitem').filter({hasText:value}).click()
  }
  await choose(/^观测记录/u,support)
  await investigation.getByLabel('人工核实说明',{exact:true}).fill('核对复发前后记录')
  await investigation.getByRole('button',{name:'确认观测并进入根因调查',exact:true}).click()
  await investigation.getByLabel('根因假设',{exact:true}).fill('设备状态需要现场核实')
  await choose(/^支持证据/u,support)
  const saveHypothesis=investigation.getByRole('button',{name:'保存根因假设',exact:true})
  await expect(saveHypothesis).toBeDisabled()
  await choose(/^反证/u,counter)
  const savedHypothesis=responseFor('cluskit.incident/addHypothesis')
  await saveHypothesis.click()
  const candidate=(await(await savedHypothesis).json()).result.value.hypotheses[0]
  expect(candidate).toMatchObject({createdBy:'operator',supportingObservationIds:[support],counterObservationIds:[counter],
   repairProposal:{kind:'manual_repair_v1',taskId:episode.taskId,episodeId:active.episodeId,incidentId:episode.incidentId,
    targetRef:assets.node,physicalKey:source.asset.physical_key,generation:topology.recoveryGeneration,authorized:false,executable:false}})
  await choose(/^人工确认的根因依据/u,'设备状态需要现场核实')
  const proposal=investigation.getByRole('region',{name:'人工检查提案',exact:true})
  for(const label of ['仅提案，未授权','缺少已审核的排空证据','未创建','未建立'])await expect(proposal.getByText(label,{exact:true})).toBeVisible()
  await proposal.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath('native-incident-proposal.png'),animations:'disabled'})
  await investigation.getByLabel('人工维护说明',{exact:true}).fill('仅检查台账确认框，不提交变更')
  await investigation.getByRole('button',{name:'登记人工维护',exact:true}).click()
  const confirm=page.getByRole('dialog',{name:'登记人工维护',exact:true})
  await expect(confirm.getByText(/不会执行排空、物理隔离或维修/u)).toBeVisible()
  await confirm.getByRole('button',{name:'取消',exact:true}).click()
  expect(table('incidents')[0]).toMatchObject({current_step:2,status:'open'})
  expect(table('ops_assets')[0]?.lifecycle_state).toBe('debugging')
  expect(table('ops_waits')).toEqual([]);expect(table('ops_operations')).toEqual([])
  checks.push({phase,candidate})
  await openContextTask()
  await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与交付',exact:true}).click()
  await investigation.getByRole('button',{name:'配置健康监控规则',exact:true}).click()
  await expect(modal.getByRole('button',{name:'停用定时观察',exact:true})).toBeEnabled()
  await modal.getByRole('button',{name:'异常与恢复记录',exact:true}).click()
  phase='native disabling prevents any new health submission'
  const disabledResponse=responseFor('cluskit.health/setEnabled',q=>q.enabled===false);await modal.getByRole('button',{name:'停用定时观察',exact:true}).click();const disabled=(await(await disabledResponse).json()).result;expect(disabled.ok).toBe(true);expect(disabled.value).toMatchObject({enabled:false,nextDueAt:null})
  await expect(modal.getByRole('button',{name:'检查一次',exact:true})).toHaveCount(0);await expect(modal.getByRole('button',{name:'核对启用预演',exact:true})).toBeVisible()
  const count=(await nhcCalls()).length,beforeOccurrences=table('health_occurrences').length,denied=await envelope('cluskit.health/sampleNow',{ruleId:disabled.value.ruleId,expectedRevision:disabled.value.revision,expectedGeneration:topology.recoveryGeneration,requestKey:'disabled-health-must-not-sample'})
  expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).toContain('health_rule_changed');expect((await nhcCalls()).length).toBe(count);expect(table('health_occurrences')).toHaveLength(beforeOccurrences)
  await modal.getByRole('button',{name:'刷新现状',exact:true}).click();await expect(modal.getByText(/定时观察未启用/u)).toBeVisible();await expect(modal.getByText('健康恢复不自动关闭工单或恢复实际服务。',{exact:true})).toHaveCount(2);await verifyHealthLayout('disabled rule rows and operation reachability');await modal.getByText('健康已稳定恢复',{exact:false}).scrollIntoViewIfNeeded();await screenshot('native-health-disabled-recurrence-and-recovery.png')
  phase='the native investigation does not offer an unbound service refresh'
  const beforeRefresh=await rpc('cluskit.serving/incidentRecoveryStatus',{sessionId,incidentId:episode.incidentId})
  expect(beforeRefresh).toMatchObject({required:false,serving:null,refresh:null})
  const unbound=await envelope('cluskit.serving/requestIncidentRecoveryRefresh',{sessionId,incidentId:episode.incidentId,
   servingPlanId:'missing-plan',expectedGeneration:topology.recoveryGeneration,requestKey:'unbound-recovery-must-not-sample'})
  expect(unbound.result?.ok).toBe(false)
  await modal.getByRole('button',{name:'查看调查事项',exact:true}).first().click()
  const incidentPanel=page.getByRole('region',{name:'事项详情',exact:true})
  await expect(incidentPanel.getByRole('heading',{name:'故障五步规范处置',exact:true})).toBeVisible()
  await expect(incidentPanel.getByRole('button',{name:'发起只读服务复核',exact:true})).toHaveCount(0)
  expect(table('serving_owner_receipts')).toEqual([])
  checks.push({phase,beforeRefresh,unbound})
  const calls=await nhcCalls();expect(calls.length).toBeGreaterThanOrEqual(4);expect(calls.every(c=>c.name==='nhc'&&c.args.nodes==='192.0.2.25'&&c.args.protocol==='ssh'&&c.args.sync===true)).toBe(true)
  expect(table('nhc_checks')).toHaveLength(calls.length);expect(table('health_occurrences').filter(o=>o.state==='complete')).toHaveLength(calls.length)
  expect(await benchCalls()).toEqual([]);expect(table('ops_operations')).toEqual([]);expect(table('action_mandates')).toEqual([]);expect(table('physical_holds')).toEqual([]);expect(table('pod_deliveries')).toEqual([])
  expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([]);expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toEqual([]);expect(table('tasks')).toHaveLength(2)
  expect(rpcWire.filter(r=>/\/activate$/u.test(r.method)||(r.request?.payload?.args?.request??r.request)?.verb==='activate_in_service')).toEqual([]);expect(pageErrors).toEqual([])
  for(const item of build)expect(createHash('sha256').update(await readFile(new URL('../../'+item.file,import.meta.url))).digest('hex')).toBe(item.sha256)
  checks.push({phase:'final observation-only evidence',saved,enabled,disabled,episode,active,denied,nhcCalls:calls.length,incidentCount:table('incidents').length,taskCount:table('tasks').length})
 }catch(error){await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600});throw Error('Native health monitor at '+phase+': '+(host?.logs().slice(-5000)??''),{cause:error})}
 finally{
  try{await Promise.allSettled([...pending]);await evidence('http-and-public-rpc-evidence.json',{scope:'Native health UI and independent local NHC protocol; zero model/205/benchmark/repair effects',phase,rpcWire,checks,pageErrors});await evidence('native-layout-evidence.json',{phase,layouts});await evidence('protocol-evidence.json',{phase,inventoryWire:await jsonLines(paths.wire),nhcCalls:await nhcCalls(),benchCalls:await benchCalls()});if(host)try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['ops_assets','tasks','task_runs','run_assignments','run_model_charges','router_model_charges','health_rules','health_rule_actions','health_occurrences','health_states','health_episodes','incidents','incident_qualification','nhc_checks','nhc_evidences','action_mandates','ops_operations','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{}}
  finally{await host?.close();await p.close()}
 }
})

