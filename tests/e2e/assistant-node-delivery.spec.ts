import {openCardReview} from './card-review-support.ts'
import {test,expect,type Page} from '@playwright/test'
import {benchmarkRouter,benchmarkInputCard,reviewBenchmarkProvider} from './benchmark-intake-support.ts'
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {awaitNativeWorkspace} from './m11-support.ts'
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
   const title=document.querySelector('nav[aria-label="Session hierarchy"]'),content=document.querySelector('[data-conversation-content][data-conversation-variant="main"]'),card=document.querySelector('.cluskit-composer')
   const root=content?.closest('[data-phase]')
   const chain=(start:Element|null)=>{const out=[];for(let e=start;e;e=e.parentElement)out.push(item(e));return out}
   return {viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,devicePixelRatio,visual:visualViewport?{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null},
    fonts:document.fonts.status,nativeTrackAnimating:document.querySelector('[data-animating]')!==null,
    targets:{root:item(root&&title&&root.contains(title)?root:null),title:item(title),header:item(title?.closest('header,[role="banner"]')??null),content:item(content),card:item(card),input:item(card?.querySelector('[data-composer-input][contenteditable="true"]')??null),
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

for(const exerciseServing of [false,true])test(exerciseServing?'native serving admission preserves the exact node and gates release on independent stable evidence':'native single-node delivery uses its real node scope, preserves one action and signs only ledger acceptance',async({page,context},info)=>{
 test.setTimeout(170000)
 const p=await privateProfile(),witness=provision(await realpath(p.dir));witness.mode({})
 const router=await benchmarkRouter()
 const paths={control:join(p.dir,'node-inventory-control.json'),wire:join(p.dir,'node-inventory-wire.jsonl'),state:join(p.dir,'node-inventory-state.json'),effects:join(p.dir,'node-inventory-effects.jsonl')}
 const rpcWire:Json[]=[],checks:Json[]=[],layouts:Json[]=[],pageErrors:string[]=[],pending=new Set<Promise<void>>()
 const runtimeFiles=['packages/plugin-ops-store/dist/db.js','packages/plugin-ops-store/dist/action-authority.js','packages/plugin-cluskit-ops/dist/action-runtime.js','packages/plugin-cluskit-ops/dist/pod-delivery.js','packages/plugin-ops-ui/dist/cards-domains.js','packages/plugin-ops-ui/dist/client.js','tests/e2e/benchmark-intake-support.ts','packages/plugin-ops-ui/dist/benchmark-provider-review.js','tests/e2e/assistant-node-delivery.spec.ts']
 const buildSnapshot=async()=>Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>{const body=await readFile(new URL('../../'+file,import.meta.url));return [file,{bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')}]})))
 let host:Awaited<ReturnType<typeof startHost>>|undefined,phase='isolated node setup',sessionId='',loadedBuild:Record<string,unknown>|undefined
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(p.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const table=(name:string)=>audit(db=>db.prepare('SELECT * FROM '+name).all())
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 page.on('response',response=>{
  const request=response.request(),url=new URL(response.url())
  if(request.method()!=='POST'||!/^\/api\/cluskit\.(ui|mcp|ledger|bench|delivery|pod|serving)\//u.test(url.pathname))return
  const raw=request.postDataBuffer()??Buffer.alloc(0),entry:Json={source:'native browser',method:url.pathname.slice(5),bytes:raw.length,sha256:createHash('sha256').update(raw).digest('hex'),bodyBase64:raw.toString('base64'),request:JSON.parse(raw.toString()),status:response.status()};rpcWire.push(entry)
  const capture=response.json().then(result=>{entry.response=result},()=>{entry.responseUnavailable=true}).finally(()=>pending.delete(capture));pending.add(capture)
 })
 const evidence=async(name:string,value:unknown)=>{await mkdir(info.outputDir,{recursive:true});const path=info.outputPath(name);await writeFile(path,JSON.stringify(value,null,2),{mode:0o600});await info.attach(name,{path,contentType:'application/json'})}
 const screenshot=async(name:string)=>{
  const measurement=await settledNativeLayout(page);layouts.push({name,measurement});await page.screenshot({path:info.outputPath(name),animations:'disabled'})
  expect(measurement.settled).toBe(true)
  const {root,title,content,card,input}=measurement.after.targets
  expect(root,'native conversation root is measured').toBeTruthy()
  expect(root!.overflowX).toBe('clip')
  expect(root!.scrollLeft,'native conversation root must not scroll horizontally').toBe(0)
  for(const target of [title,content,card,input]){
   expect(target?.rect.width).toBeGreaterThan(0)
   expect(target!.rect.left).toBeGreaterThanOrEqual(root!.rect.left)
   expect(target!.rect.right).toBeLessThanOrEqual(root!.rect.right)
  }
  expect(measurement.after.viewport).toMatchObject({width:1280,height:820,scrollX:0,scrollY:0})
 }
 try{
  loadedBuild=await buildSnapshot();checks.push({phase:'compiled runtime and exact spec before host',label:process.env.CLUSKIT_ACCEPTANCE_BUILD_LABEL??'unlabelled',node:process.version,files:loadedBuild})
  await writeFile(paths.control,JSON.stringify({address:'192.0.2.25',hostname:'isolated-delivery-node',serial:'NODE-DELIVERY-ISOLATED-001',uuid:'c2298e6c-e359-4719-823e-a786042d8ca7'}),{mode:0o600})
  const profileFile=join(p.home,'profiles/cluskit-web/cordis.patch.yml')
  const configPatch:Json={benchmark:{cluskit_stdio:{command:witness.source.command,env:witness.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxParallelism:1,maxConcurrentOperations:1}}}
  const writeProfile=(flag:string)=>writeFile(profileFile,JSON.stringify([router.patch,{id:'cluskit-ops-engine',config:configPatch}]),{flag,mode:0o600})
  await writeProfile('wx')
  host=await startHost(p,router.env);await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  const envelope=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}})
   const result=await response.json() as Json;rpcWire.push({source:'public owner API',method,request,response:result});return result
  }
  const rpc:PublicCall=async<T,>(method:string,request:object):Promise<T>=>{const result=await envelope(method,request);expect(result.result?.ok,method+': '+JSON.stringify(result)).toBe(true);return result.result.value as T}
  const responseFor=(method:string,predicate:(q:Json)=>boolean=()=>true)=>page.waitForResponse(response=>response.url().endsWith('/api/'+method)&&predicate(response.request().postDataJSON()?.payload?.args?.request??{}))
  await page.getByRole('button',{name:'运维助手',exact:true}).click();await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000});sessionId=assistantIdentity(p.home)!
  const initial=await rpc('cluskit.ui/assistantActions',{sessionId,limit:50}),assets=await discoverNode(rpc,sessionId,initial.binding.revision,paths)
  expect(table('ops_assets')).toHaveLength(1);expect(table('ops_assets')[0]).toMatchObject({object_ref:assets.node,kind:'node',lifecycle_state:'debugging'})
  expect(audit(db=>db.prepare("SELECT * FROM ops_assets WHERE kind='pod'").all())).toEqual([])
  checks.push({phase:'real node identity and fresh public observations, no POD',assets})
  const profile=await rpc('cluskit.bench/manageProfileDraft',{profileId:'node-delivery-hpl',name:'单节点隔离HPL协议基线',requestKey:'node-delivery-profile',spec:{steps:[{id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000}]}})
  await rpc('cluskit.bench/publishProfile',{draftId:profile.draftId,expectedRevision:profile.revision,requestKey:'node-delivery-profile-publish'})
  const todo=page.getByTestId('cluskit-todo-panel')
  await router.configure(page)
  phase='native node benchmark input → operator capability review, not work approval'
  const prompt='请在 isolated-delivery-node 上预演并运行 单节点隔离HPL协议基线，先让我核对资源。'
  const {reviewPane:card,cardId,saved,assertNoStart}=await benchmarkInputCard(page,{home:p.home,sessionId,prompt,targetRef:assets.node,profileId:'node-delivery-hpl'})
  expect(router.routed).toEqual([prompt])
  await reviewBenchmarkProvider(page,card,cardId,sessionId,true)
  assertNoStart()
  expect(table('work_mandates')).toEqual([]);expect(table('ops_operations')).toEqual([])
  expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(c=>c.name==='bench_run')).toEqual([])
  phase='native node benchmark input and exact destructive approval'
  const authorized=responseFor('cluskit.ui/actCard',q=>q.cardId===cardId&&q.verb==='authorize_benchmark_work')
  await card.getByRole('button',{name:'授权并预演本次基准',exact:true}).click();expect((await(await authorized).json()).result).toMatchObject({ok:true,value:{status:'settled'}})
  await expect(card.getByRole('button',{name:'批准这组基准动作',exact:true})).toBeVisible()
  expect(table('action_owner_commands')).toMatchObject([{issuer_kind:'input',input_id:saved.inputId,quote:prompt,span_start:0,span_end:prompt.length}])
  expect(table('ops_operations')).toEqual([]);expect(table('physical_holds')).toEqual([])
  const taskToggle=todo.getByRole('button',{name:/^任务/u});if(await taskToggle.getAttribute('aria-expanded')==='true')await taskToggle.click()
  await card.evaluate(element=>element.scrollIntoView({block:'start',inline:'nearest'}));await screenshot('node-benchmark-preview.png')
  await card.getByRole('button',{name:'批准这组基准动作',exact:true}).click();await expect(card.getByRole('button',{name:'最终确认启动基准',exact:true})).toBeVisible()
  expect(table('ops_operations')).toEqual([]);expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(c=>c.name==='bench_run')).toEqual([])
  await card.getByRole('button',{name:'最终确认启动基准',exact:true}).click()
  const stateFor=()=>rpc('cluskit.ui/assistantActions',{sessionId,taskId:saved.taskId,limit:50})
  await expect.poll(async()=>(await stateFor()).operations[0]?.state,{timeout:25000}).toBe('completed')
  let coverage:Json=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})
  await expect.poll(async()=>{coverage=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId});return coverage.ready},{timeout:25000}).toBe(true)
  const observation=coverage.required.cells[0].historical_observation,original=await rpc('cluskit.bench/readOriginal',{resultId:observation.resultId}),state=await stateFor(),operation=state.operations[0],reservation=state.reservations[0]
  expect(coverage.required.total).toBe(1);expect(coverage.required.passed).toBe(1);expect(original.operationId).toBe(operation.operationId);expect(original.sha256).toBe(observation.originalSha256)
  expect(createHash('sha256').update(original.text).digest('hex')).toBe(original.sha256);expect(Buffer.byteLength(original.text)).toBe(original.size);expect(original.text).toContain('5.961e+00')
  expect(reservation).toMatchObject({released:false,verification:{available:true,ready:true,evidenceRefs:['benchmark-coverage:'+coverage.basisDigest]}})
  const calls=await jsonLines(join(witness.tasks,'bench-calls.jsonl')),starts=calls.filter(c=>c.name==='bench_run');expect(starts).toHaveLength(1);expect(starts[0]!.args).toMatchObject({nodes:'192.0.2.25',sync:false,idempotency_key:operation.requestKey})
  expect(calls.filter(c=>c.name==='task_status'&&c.args.idempotency_key===operation.requestKey).every(c=>c.args.task_id===undefined&&c.args.tool==='bench_run')).toBe(true)
  const openTask=async(requireActions=true)=>{
   if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click()
   const name='isolated-delivery-node · 单节点隔离HPL协议基线'
   const detail=todo.getByRole('button',{name:'查看详情：'+name,exact:true})
   await expect(detail).toBeVisible({timeout:15000});await detail.click()
   const panel=page.getByRole('region',{name:'事项详情',exact:true})
   await expect(panel).toHaveAttribute('data-cluskit-dock-task',saved.taskId)
   await expect(panel.getByRole('heading',{name,exact:true})).toBeVisible()
   const actions=panel.getByTestId('cluskit-action-task');if(requireActions)await expect(actions).toBeVisible();return actions
  }
  phase='real original quality permits root release'
  const actions=await openTask(),resources=actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})})
  await resources.scrollIntoViewIfNeeded();await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeEnabled();await screenshot('node-quality-ready-resource-retained.png')
  const releasing=responseFor('cluskit.ui/releaseActionReservation');await resources.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  const releaseModal=page.getByRole('dialog',{name:'释放已验证资源',exact:true});await releaseModal.getByRole('button',{name:'释放已验证资源',exact:true}).click()
  const released=await releasing;expect((await released.json()).result.ok).toBe(true);expect(released.request().postDataJSON().payload.args.request.evidenceRefs).toEqual(['benchmark-coverage:'+coverage.basisDigest])
  await expect(releaseModal).toHaveCount(0);await expect.poll(async()=>(await stateFor()).reservations[0].released).toBe(true)
  phase='generic node-scope delivery preview and explicit native ledger acceptance'
  const topology=await rpc('cluskit.ledger/topologySnapshot',{}),deliveryRequest={targetRef:assets.node,scopeKind:'node',taskId:saved.taskId,revision:0,expectedGeneration:topology.recoveryGeneration}
  const preview=await rpc('cluskit.delivery/preview',deliveryRequest)
  expect(preview).toMatchObject({targetRef:assets.node,scopeKind:'node',taskId:saved.taskId,revision:0,ready:true,serving:'unknown'})
  expect(preview.memberSnapshot).toEqual([expect.objectContaining({objectRef:assets.node,kind:'node',physicalKey:expect.any(String)})]);expect(preview.memberSnapshot[0].physicalKey).toBeTruthy()
  const wrongScope=await envelope('cluskit.delivery/preview',{...deliveryRequest,scopeKind:'pod'});expect(wrongScope.result?.ok).toBe(false)
  expect(table('pod_deliveries')).toEqual([])
  const delivery=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.delivery.gate',taskId:saved.taskId,targetRef:assets.node,scopeKind:'node'}),deliverySummary=page.locator('[data-action-card='+JSON.stringify(delivery.cardId)+']')
  const deliveryCard=await openCardReview(page,delivery.cardId)
  await expect(deliverySummary.getByRole('heading',{name:'交付确认',exact:true})).toBeVisible();await expect(deliveryCard.getByText('单节点',{exact:true})).toBeVisible()
  const acceptedResponse=responseFor('cluskit.ui/actCard',q=>q.cardId===delivery.cardId&&q.verb==='accept_only')
  await deliveryCard.getByRole('button',{name:'签署验收',exact:true}).click();const acceptedEnvelope=await(await acceptedResponse).json();expect(acceptedEnvelope.result).toMatchObject({ok:true,value:{status:'settled'}})
  await expect.poll(()=>audit(db=>db.prepare('SELECT stage FROM pod_deliveries WHERE task_id=?').get(saved.taskId)?.stage)).toBe('accepted')
  const rows=table('pod_deliveries');expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({pod_ref:assets.node,scope_kind:'node',stage:'accepted'})
  expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('pending_delivery')
  const acceptedView=await rpc('cluskit.ui/cardView',{sessionId,cardId:delivery.cardId});expect(acceptedView.actions).toEqual([]);expect(acceptedView.facts).toMatchObject({serviceAdmission:'台账已验收，实际服务准入需另行核实'})
  await expect(deliveryCard.getByText('台账已验收，实际服务准入需另行核实',{exact:true})).toBeVisible();await expect(deliveryCard.getByRole('button',{name:'确认上线',exact:true})).toHaveCount(0)
  const replay=await rpc('cluskit.ui/actCard',{sessionId,cardId:delivery.cardId,verb:'accept_only'});expect(replay.status).toBe('settled');expect(table('pod_deliveries')).toEqual(rows)
  const duplicate=await envelope('cluskit.delivery/accept',{...deliveryRequest,previewDigest:preview.previewDigest,requestKey:'node-delivery-repeat-signed-scope'})
  expect(duplicate.result?.ok).toBe(false);expect(JSON.stringify(duplicate)).toMatch(/stale|revision/u)
  expect(table('pod_deliveries')).toEqual(rows)
  checks.push({phase,saved,operation,reservation,coverage,original,deliveryRequest,preview,wrongScope,delivery,acceptedEnvelope,acceptedView,replay,duplicate,deliveryRow:rows[0]})
  await expect(deliverySummary).toContainText('已处理')
  if(await taskToggle.getAttribute('aria-expanded')==='true')await taskToggle.click()
  await deliverySummary.evaluate(element=>element.scrollIntoView({block:'start',inline:'nearest'}));await screenshot('node-native-ledger-accepted-service-unknown.png')
  phase='refresh preserves original node receipt and forbids fake service activation'
  await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click();await openTask()
  await expect(page.getByRole('button',{name:'授权并预演本次基准',exact:true})).toHaveCount(0)
  await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与交付',exact:true}).click();const detail=page.getByRole('region',{name:'事项详情',exact:true})
  await expect(detail.getByText('台账已验收，实际服务准入需另行核实。台账验收与健康复检分别留存，不代表服务已上线。',{exact:true})).toBeVisible();await expect(detail.getByRole('button',{name:'确认上线并切换整组在役',exact:true})).toHaveCount(0)
  await screenshot('node-reloaded-original-coverage-service-unknown.png')
  phase='native serving modal fails closed without reviewed probes'
  const recoveryLookup=responseFor('cluskit.serving/requalificationCandidate',q=>q.targetRef===assets.node&&q.benchmarkTaskId===saved.taskId)
  await detail.getByRole('button',{name:'实际服务交付',exact:true}).click()
  expect((await (await recoveryLookup).json()).result).toMatchObject({ok:true,value:null})
  const serving=page.getByRole('dialog',{name:'实际服务交付',exact:true})
  await expect(serving.getByText('尚未配置服务方案。请先配置 Slurm 准入来源和经过审核的独立业务探针。',{exact:true})).toBeVisible()
  await expect(serving.getByRole('button',{name:'建立实际交付计划',exact:true})).toBeDisabled()
  expect(table('serving_plans')).toEqual([])
  expect(table('serving_steps')).toEqual([])
  await serving.getByRole('button',{name:'关闭',exact:true}).last().click()
  await expect(serving).toHaveCount(0)

  expect((await stateFor()).operations[0].operationId).toBe(operation.operationId);expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(c=>c.name==='bench_run')).toEqual(starts)
  expect(table('pod_deliveries')).toEqual(rows);expect(table('ops_assets')).toHaveLength(1);expect(table('ops_assets')[0]!.kind).toBe('node')
  for(const name of ['action_owner_commands','work_mandates','action_plans','action_operation_links','ops_operations','benchmark_runs','benchmark_steps','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases'])expect(table(name),name).toHaveLength(1)
  expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([]);expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toHaveLength(1);expect(router.routed).toEqual([prompt])
  expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([]);expect(pageErrors).toEqual([])
  expect(rpcWire.filter(call=>/\/activate$/u.test(call.method)||(call.request?.payload?.args?.request??call.request)?.verb==='activate_in_service')).toEqual([])
  expect(await buildSnapshot()).toEqual(loadedBuild);checks.push({phase:'final unique real node scope',operationId:operation.operationId,key:operation.requestKey,delivery:rows[0],node:assets.node})
  if(exerciseServing){
   phase='review serving fixture through actual owner APIs'
   const servingFiles={control:join(p.dir,'serving-control.json'),wire:join(p.dir,'serving-wire.jsonl'),jobs:join(p.dir,'serving-jobs.json')}
   const address='192.0.2.25',physicalKey=preview.memberSnapshot[0].physicalKey
   await writeFile(servingFiles.control,JSON.stringify({nodes:{[address]:{objectRef:assets.node,physicalKey}}}),{mode:0o600})
   const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('../fixtures/serving-domain-native.mjs',import.meta.url)),servingFiles.control,servingFiles.wire,servingFiles.jobs],env:[]}
   const configured=await rpc('cluskit.mcp/preview',{config})
   const conn=await rpc('cluskit.mcp/save',{name:'Isolated B06 serving witness',config:configured.config,previewDigest:configured.digest})
   const catalog=await rpc('cluskit.mcp/syncTools',conn)
   const digest=(toolName:string)=>catalog.tools.find((t:Json)=>t.toolName===toolName)!.digest
   for(const toolName of ['nhc','scheduler_probe','business_probe']){
    await rpc('cluskit.mcp/reviewToolSemantics',{...conn,toolName,digest:digest(toolName),sessionId,expectedBindingRevision:initial.binding.revision,expectedRevision:0,requestKey:'b06-read-'+toolName,effect:'read',action:'b06.fixture.'+toolName})
   }
   await rpc('cluskit.pod/bindNhc',{...conn,digest:digest('nhc'),requestKey:'b06-bind-nhc',expectedGeneration:topology.recoveryGeneration})
   const servingPreview=await rpc('cluskit.serving/bindingPreview',{...conn,kind:'online'})
   const onlineBinding=await rpc('cluskit.serving/bindingReview',{...conn,kind:'online',sessionId,expectedBindingRevision:initial.binding.revision,expectedRevision:0,requestKey:'b06-review-online',expectedPreviewDigest:servingPreview.previewDigest})
   const source=(toolName:string,parser:string)=>({selection:{connectionId:conn.connectionId,toolName,toolDigest:digest(toolName),argsTemplate:{nodes:{$cluskit:'targetsCsv'},sync:true},resultMapping:'model'},revision:conn.revision,parser})
   configPatch.serving={profiles:[{profileId:'b06-witness',name:'隔离 B06 服务验收',revision:1,onlineBinding,scheduler:source('scheduler_probe','cluskit_serving_scheduler_v1'),probe:source('business_probe','cluskit_serving_probe_v1'),stabilityWindowMs:1000,sampleIntervalMs:150,maxSampleAgeMs:10000,compensation:'none'}]}
   await host.close()
   await writeProfile('w')
   phase='restart isolated native host with reviewed profile and original owner'
   host=await startHost(p,router.env);await openWithAuth(page,context,host,false)
   expect(assistantIdentity(p.home)).toBe(sessionId)
   await page.getByRole('button',{name:'运维助手',exact:true}).click();await openTask(false)
   await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与交付',exact:true}).click()
   phase='native B06 preview, two approvals and independent finalization'
   await detail.getByRole('button',{name:'实际服务交付',exact:true}).click()
   await serving.getByRole('button',{name:/^已审核服务方案/u}).click()
   await page.getByRole('menuitem',{name:'隔离 B06 服务验收',exact:true}).click()
   await serving.getByRole('button',{name:'建立实际交付计划',exact:true}).click()
   await expect(serving.getByText('可以预演',{exact:true})).toBeVisible({timeout:15000})
   expect((await jsonLines(servingFiles.wire)).filter(x=>x.name==='clusops_online')).toHaveLength(0)
   const offeredServing=responseFor('cluskit.ui/offerCard',q=>q.action==='cluskit.action.review')
   await serving.getByRole('button',{name:'生成准入预演',exact:true}).click()
   const cardReceipt=await(await offeredServing).json()
   expect(cardReceipt.result.ok).toBe(true)
   const approval=await openCardReview(page,cardReceipt.result.value.cardId)
   await approval.getByRole('button',{name:'批准这组动作',exact:true}).click()
   await expect(approval.getByRole('button',{name:'最终确认启动',exact:true})).toBeVisible()
   expect((await jsonLines(servingFiles.wire)).filter(x=>x.name==='clusops_online')).toHaveLength(0)
   await approval.getByRole('button',{name:'最终确认启动',exact:true}).click()
   await expect.poll(()=>audit(db=>db.prepare('SELECT count(*) AS n FROM serving_verifications').get()?.n),{timeout:20000}).toBe(1)
   expect(audit(db=>db.prepare("SELECT stage FROM pod_deliveries").get()?.stage)).toBe('accepted')
   expect(audit(db=>db.prepare("SELECT count(*) AS n FROM physical_holds WHERE released_at IS NULL").get()?.n)).toBe(1)
   await openTask(false)
   await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与交付',exact:true}).click()
   await detail.getByRole('button',{name:'实际服务交付',exact:true}).click()
   await serving.getByRole('button',{name:'确认完成交付',exact:true}).click()
   await expect.poll(()=>audit(db=>db.prepare("SELECT stage FROM pod_deliveries").get()?.stage)).toBe('activated')
   expect(audit(db=>db.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref=?").get(assets.node)?.lifecycle_state)).toBe('in_service')
   expect(audit(db=>db.prepare("SELECT count(*) AS n FROM physical_holds WHERE released_at IS NULL").get()?.n)).toBe(0)
   const wire=await jsonLines(servingFiles.wire),online=wire.filter(x=>x.name==='clusops_online')
   expect(online).toHaveLength(1)
   expect(online[0]!.args).toMatchObject({nodes:address,sync:false})
   expect(wire.some(x=>x.name==='task_status'&&x.args.idempotency_key===online[0]!.args.idempotency_key)).toBe(true)
   expect(wire.some(x=>x.name==='scheduler_probe'&&x.args.nodes===address)).toBe(true)
   expect(wire.some(x=>x.name==='business_probe'&&x.args.nodes===address)).toBe(true)
   checks.push({phase,wire})
  }

 }catch(error){
  await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
  throw Error('Single-node delivery at '+phase+': '+(host?.logs().slice(-5000)??''),{cause:error})
 }finally{
  try{
   await Promise.allSettled([...pending]);await evidence('http-and-public-rpc-evidence.json',{scope:'Native Chrome, owner API, isolated protocol inventory and HPL data; loopback Router fixture only, no 205/Worker/external model, no actual HPL compute',phase,routed:router.routed,rpcWire,checks,pageErrors})
   await evidence('protocol-and-original-evidence.json',{phase,inventoryWire:await jsonLines(paths.wire),inventoryEffects:await jsonLines(paths.effects),benchmarkCalls:await jsonLines(join(witness.tasks,'bench-calls.jsonl'))});await evidence('native-layout-evidence.json',{phase,layouts})
   if(host)try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['ops_assets','tasks','assistant_inputs','benchmark_plan_previews','action_bindings','task_runs','run_assignments','run_model_charges','router_model_charges','action_owner_commands','work_mandates','action_proposals','action_mandates','action_plans','benchmark_action_adoptions','benchmark_action_steps','benchmark_runs','benchmark_steps','benchmark_results','benchmark_result_sources','action_operation_links','ops_operations','ops_waits','ops_effect_receipts','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{/* Preserve the first startup failure. */}
  }finally{await host?.close();await router.close();await p.close()}
 }
})

