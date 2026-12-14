import {test,expect,type Page} from '@playwright/test'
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
   const title=document.querySelector('nav[aria-label="Session hierarchy"]'),content=document.querySelector('[data-conversation-content]'),card=document.querySelector('[data-composer-card]')
   const chain=(start:Element|null)=>{const out=[];for(let e=start;e;e=e.parentElement)out.push(item(e));return out}
   return {viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,devicePixelRatio,visual:visualViewport?{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null},
    fonts:document.fonts.status,nativeTrackAnimating:document.querySelector('[data-animating]')!==null,
    targets:{title:item(title),header:item(title?.closest('header,[role="banner"]')??null),content:item(content),card:item(card),input:item(document.querySelector('[data-composer-input]')),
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

/** Owner setup follows the real discovery/identity/lifecycle APIs. This is a
 * synthetic protocol inventory, never an attestation about site hardware. */
async function inventory(rpc:PublicCall,sessionId:string,bindingRevision:number,paths:{control:string;wire:string;state:string;effects:string}){
 const config={transport:'stdio',command:process.execPath,args:[inventoryFixture,paths.control,paths.wire,paths.state,paths.effects],env:[]}
 const checked=await rpc('cluskit.mcp/preview',{config})
 const connection=await rpc('cluskit.mcp/save',{name:'P4 隔离库存协议替身',config:checked.config,previewDigest:checked.digest})
 const catalog=await rpc('cluskit.mcp/syncTools',connection)
 const tool=(name:string)=>({...connection,toolName:name,digest:catalog.tools.find((item:Json)=>item.toolName===name)!.digest})
 for(const name of ['discover','task_status','task_stream'])await rpc('cluskit.mcp/reviewToolSemantics',{...tool(name),sessionId,expectedBindingRevision:bindingRevision,requestKey:'p4-inventory-review-'+name,expectedRevision:0,effect:'read',action:'p4.inventory.'+name})
 const plan=await rpc('cluskit.ledger/saveDiscoveryPlan',{name:'P4 隔离可信协议盘点',sourceKind:'inband_ssh',connectionId:connection.connectionId,scope:{targets:['192.0.2.25']},cronExpr:'0 0 * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',enabled:false,
  review:{revision:connection.revision,discoverDigest:tool('discover').digest,statusDigest:tool('task_status').digest,streamDigest:tool('task_stream').digest}})
 const scan=await rpc('cluskit.ledger/scanNow',{planId:plan.planId,revision:plan.revision,requestKey:'p4-inventory-scan'})
 await expect.poll(async()=>{
  const current=await rpc<Json>('cluskit.ledger/scanNow',{planId:plan.planId,revision:plan.revision,requestKey:'p4-inventory-scan'})
  if(current.leaseId!==scan.leaseId||typeof current.state!=='string')throw Error('discovery_lease_reply_shape_invalid')
  return current.state
 },{timeout:20000}).toBe('settled')
 const batch=await rpc<Json>('cluskit.ledger/previewDiscoveryBatch',{batchId:scan.leaseId})
 if(typeof batch.previewDigest!=='string'||!Array.isArray(batch.items)||batch.items.some((item:unknown)=>!item||typeof item!=='object'||typeof (item as Json).candidateId!=='string'||typeof (item as Json).status!=='string'))throw Error('discovery_preview_reply_shape_invalid')
 const ready=batch.items.filter((item:Json)=>item.status==='ready')
 expect(ready).toHaveLength(1)
 const admitted=await rpc('cluskit.ledger/admitDiscoveryBatch',{batchId:scan.leaseId,previewDigest:batch.previewDigest,candidateIds:ready.map((item:Json)=>item.candidateId),requestKey:'p4-inventory-admit',reason:'本人确认这是隔离协议替身库存，仅用于本地功能验收。'})
 const node=admitted.items[0]!.objectRef as string
 expect(admitted.items[0]!.status).toBe('admitted')
 const pod=await rpc('cluskit.ledger/manualRegister',{requestKey:'p4-logical-pod',asset:{kind:'pod',displayName:'P4 隔离逻辑 POD'},reason:'本人创建隔离库存分组；不构成现场物理设备发现或性能证明。'})
 const podRef=pod.objectRef as string
 expect(podRef).toBeTruthy()
 const topology=await rpc('cluskit.ledger/topologySnapshot',{})
 const changes=[{op:'upsert',category:'membership',type:'physical_parent',parentRef:podRef,childRef:node}]
 const graph=await rpc('cluskit.ledger/previewTopologyEdit',{changes,expectedTopologyRevision:topology.topologyRevision})
 await rpc('cluskit.ledger/commitTopologyEdit',{changes,expectedTopologyRevision:topology.topologyRevision,previewDigest:graph.previewDigest})
 for(const targetState of ['pending_debug','debugging']){
  const detail=await rpc('cluskit.ledger/assetDetail',{objectRef:podRef}),current=await rpc('cluskit.ledger/topologySnapshot',{})
  await rpc('cluskit.ledger/applyLifecycle',{objectRef:podRef,targetState,expectedRevision:detail.asset.revision,expectedGeneration:current.recoveryGeneration,expectedTopologyRevision:current.topologyRevision,requestKey:'p4-lifecycle-'+targetState,reason:'本人确认这组隔离协议库存可用于本地维护测试；不代表现场硬件验收。'})
 }
 // Membership and lifecycle changes invalidate the earlier management endpoint
 // observation. Refresh through discovery rather than manufacturing fresh proof.
 const refreshRequest={planId:plan.planId,revision:plan.revision,requestKey:'p4-inventory-after-lifecycle'},refresh=await rpc('cluskit.ledger/scanNow',refreshRequest)
 await expect.poll(async()=>{const current=await rpc('cluskit.ledger/scanNow',refreshRequest);expect(current.leaseId).toBe(refresh.leaseId);return current.state},{timeout:20000}).toBe('settled')
 const refreshed=await rpc('cluskit.ledger/previewDiscoveryBatch',{batchId:refresh.leaseId})
 expect(refreshed.items).toMatchObject([{status:'admitted',objectRef:node}])
 return {node,podRef,connection,plan,scan,admitted,refresh,refreshed}
}

async function profile(rpc:PublicCall,id:string,minimum:number){
 const draft=await rpc('cluskit.bench/manageProfileDraft',{profileId:id,name:minimum===1?'P4 质量拒绝基线':'P4 HPL 小规模基线',requestKey:id+':draft',spec:{steps:[{
  id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,
  args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:minimum}},weight:1,acceptanceEvidenceTtlMs:300000,
 }]}})
 const published=await rpc('cluskit.bench/publishProfile',{draftId:draft.draftId,expectedRevision:draft.revision,requestKey:id+':publish'})
 return {draft,published}
}

test('native benchmark protocol 2 keeps domain provenance, separates exit from quality and never repeats an approved step',async({page,context},info)=>{
 test.setTimeout(210000)
 const p=await privateProfile(),witness=provision(await realpath(p.dir))
 witness.mode({})
 const paths={control:join(p.dir,'inventory-control.json'),wire:join(p.dir,'inventory-wire.jsonl'),state:join(p.dir,'inventory-state.json'),effects:join(p.dir,'inventory-effects.jsonl')}
 const rpcWire:Json[]=[],checks:Json[]=[],layouts:Json[]=[],pageErrors:string[]=[],pending=new Set<Promise<void>>()
 const builtFiles=['packages/plugin-ops-store/dist/db.js','packages/plugin-ops-store/dist/action-authority.js','packages/plugin-cluskit-ops/dist/action-runtime.js','packages/plugin-cluskit-ops/dist/pod-delivery.js','packages/plugin-ops-ui/dist/cards.js','packages/plugin-ops-ui/dist/cards-domains.js','packages/plugin-ops-ui/dist/benchmark-cards.js','packages/plugin-ops-ui/dist/client.js','packages/bundle-cluskit/control-plane.mjs','tests/e2e/assistant-benchmark-domain.spec.ts']
 const builtSnapshot=async()=>Object.fromEntries(await Promise.all(builtFiles.map(async file=>{const body=await readFile(new URL('../../'+file,import.meta.url));return [file,{bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')}]})))
 let loadedBuild:Record<string,unknown>|undefined
 let host:Awaited<ReturnType<typeof startHost>>|undefined,phase='isolated setup',sessionId=''
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 page.on('response',response=>{
  const request=response.request(),url=new URL(response.url())
  if(request.method()!=='POST'||!/^\/api\/cluskit\.(ui|mcp|ledger|bench|pod)\//u.test(url.pathname))return
  const raw=request.postDataBuffer()??Buffer.alloc(0),entry:Json={source:'native browser',method:url.pathname.slice(5),bytes:raw.length,sha256:createHash('sha256').update(raw).digest('hex'),bodyBase64:raw.toString('base64'),request:JSON.parse(raw.toString('utf8')),status:response.status()}
  rpcWire.push(entry)
  const capture=response.json().then(result=>{entry.response=result},()=>{entry.responseUnavailable=true}).finally(()=>pending.delete(capture));pending.add(capture)
 })
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(p.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const table=(name:string)=>audit(db=>db.prepare('SELECT * FROM '+name).all())
 const evidence=async(name:string,value:unknown)=>{await mkdir(info.outputDir,{recursive:true});const path=info.outputPath(name);await writeFile(path,JSON.stringify(value,null,2),{mode:0o600});await info.attach(name,{path,contentType:'application/json'})}
 const screenshot=async(name:string)=>{
  const measurement=await settledNativeLayout(page);layouts.push({name,measurement})
  await page.screenshot({path:info.outputPath(name),animations:'disabled'})
  expect(measurement.settled).toBe(true)
  const root=measurement.after.ancestors.title.find(item=>item&&String(item.className).includes('_root')&&item.overflowX==='clip')
  expect(root,'native conversation root is measured').toBeTruthy();expect(root!.scrollLeft).toBe(0)
  expect(measurement.after.viewport).toMatchObject({width:1280,height:820,scrollX:0,scrollY:0})
 }
 try{
  loadedBuild=await builtSnapshot()
  checks.push({phase:'compiled server and native client before host launch',label:process.env.CLUSKIT_ACCEPTANCE_BUILD_LABEL??'unlabelled',node:process.version,files:loadedBuild})
  await writeFile(paths.control,JSON.stringify({address:'192.0.2.25',hostname:'p4-isolated-node',serial:'P4-ISOLATED-SERIAL-001',uuid:'31b4ce3f-b90c-4515-9598-847f1940751e'}),{mode:0o600})
  await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:witness.source.command,env:witness.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxParallelism:1,maxConcurrentOperations:1}}}}]),{flag:'wx',mode:0o600})
  host=await startHost(p)
  await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  const envelope=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}})
   const result=await response.json() as Json;rpcWire.push({source:'public owner API',method,request,response:result});return result
  }
  const rpc:PublicCall=async<T,>(method:string,request:object):Promise<T>=>{const result=await envelope(method,request);expect(result.result?.ok,method+': '+JSON.stringify(result)).toBe(true);return result.result.value as T}
  const responseFor=(method:string,predicate:(request:Json)=>boolean=()=>true)=>page.waitForResponse(response=>{
   if(!response.url().endsWith('/api/'+method))return false
   const body=response.request().postDataJSON()?.payload?.args?.request
   return !!body&&predicate(body)
  })
  await page.getByRole('button',{name:'运维助手',exact:true}).click();await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  sessionId=assistantIdentity(p.home)!
  expect(sessionId).toBeTruthy()
  const state=await rpc('cluskit.ui/assistantActions',{sessionId,limit:50})
  phase='trusted public inventory and explicit logical POD membership'
  const assets=await inventory(rpc,sessionId,state.binding.revision,paths)
  checks.push({phase,assets})
  const profiles={negative:await profile(rpc,'p4-quality-negative',1),positive:await profile(rpc,'p4-quality-positive',0.005)}
  checks.push({phase:'published immutable quality profiles',profiles})
  expect(await rpc('cluskit.ui/runtimeSettings',{sessionId})).toMatchObject({maxCalls:8,maxTokens:131072})
  phase='native configured provider review without work or dispatch'
  const todo=page.getByTestId('cluskit-todo-panel'),sourceToggle=todo.getByRole('button',{name:'在会话中查看',exact:true})
  await expect(sourceToggle).toBeVisible({timeout:15000})
  await sourceToggle.click()
  await todo.getByRole('button',{name:'审核当前基准执行端',exact:true}).click()
  const review=page.getByRole('dialog',{name:'审核当前基准执行端',exact:true})
  await expect(review.getByText('现场能力尚未验证；须按原始测量证据核验，作业退出不等于质量通过。',{exact:true})).toBeVisible({timeout:15000})
  const reviewed=responseFor('cluskit.ui/reviewConfiguredBenchmarkAction')
  await review.getByRole('button',{name:'确认发布基准能力',exact:true}).click()
  const bindingReply=(await(await reviewed).json()).result
  expect(bindingReply.ok).toBe(true)
  await expect(review.getByText('基准能力已发布。尚未批准或启动任何作业。',{exact:true})).toBeVisible()
  await review.getByRole('button',{name:'关闭',exact:true}).last().click()
  expect(table('work_mandates')).toEqual([]);expect(table('ops_operations')).toEqual([]);expect(table('physical_holds')).toEqual([])
  expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toEqual([])
  const stateFor=(taskId:string)=>rpc('cluskit.ui/assistantActions',{sessionId,taskId,limit:50})
  const ownerCas=async(taskId:string,requestKey:string)=>{
   const current=await stateFor(taskId),task=current.tasks.find((item:Json)=>item.id===taskId)
   if(!task)throw Error('owner_task_state_missing')
   return {sessionId,taskId,expectedTaskRevision:task.revision,expectedControlRevision:task.control_revision,expectedBindingRevision:current.binding.revision,requestKey}
  }
  const openTask=async(taskId:string,name:string)=>{
   const toggle=todo.getByRole('button',{name:/^任务/u})
   await expect(toggle).toBeVisible({timeout:15000})
   if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click()
   const row=todo.locator('li.cluskit-task-row').filter({hasText:taskId})
   await expect(row).toBeVisible({timeout:15000});await row.getByRole('button',{name:/查看详情/u}).click()
   await expect(page.getByRole('region',{name:'事项详情',exact:true}).getByRole('heading',{name,exact:true})).toBeVisible()
   const actions=page.getByTestId('cluskit-action-task');await expect(actions).toBeVisible();return actions
  }
  const originals:Json[]=[],completed:Json[]=[]
  for(const [index,scenario] of [{name:'P4 质量不足保留责任',profileId:'p4-quality-negative',profileName:'P4 质量拒绝基线',pass:false},{name:'P4 原件合格签署验收',profileId:'p4-quality-positive',profileName:'P4 HPL 小规模基线',pass:true}].entries()){
   phase='native owner creates a non-executing benchmark draft: '+scenario.name
   const collapseSidebar=page.getByRole('button',{name:/^(Collapse right sidebar|收起右侧边栏)$/u})
   if(await collapseSidebar.isVisible())await collapseSidebar.click()
   if(await sourceToggle.getAttribute('aria-expanded')==='false')await sourceToggle.click()
   const before={commands:table('action_owner_commands').length,work:table('work_mandates').length,operations:table('ops_operations').length,holds:table('physical_holds').length}
   await todo.getByRole('button',{name:'新建基准任务',exact:true}).click()
   const modal=page.getByRole('dialog',{name:'新建基准任务',exact:true})
   await modal.getByRole('textbox',{name:'事项名称',exact:true}).fill(scenario.name)
   await modal.getByRole('button',{name:/^目标对象/u}).click();await page.getByRole('menuitem',{name:'P4 隔离逻辑 POD',exact:true}).click()
   await modal.getByRole('button',{name:/^测试方案/u}).click();await page.getByRole('menuitem',{name:scenario.profileName+' · v1',exact:true}).click()
   const savedResponse=responseFor('cluskit.ui/prepareBenchmarkDraft',request=>request.name===scenario.name),offeredResponse=responseFor('cluskit.ui/offerCard',request=>request.action==='cluskit.benchmark.preview'&&typeof request.draftId==='string')
   await modal.getByRole('button',{name:'生成基准草案',exact:true}).click()
   const savedWire=await savedResponse,savedEnvelope=await savedWire.json(),saved=savedEnvelope.result.value as Json
   expect(savedEnvelope.result.ok).toBe(true);expect(saved).toMatchObject({profileId:scenario.profileId,version:1,targetRef:assets.podRef,duplicate:false})
   const draftRequest=savedWire.request().postDataJSON().payload.args.request
   const duplicateDraft=await rpc('cluskit.ui/prepareBenchmarkDraft',draftRequest)
   expect(duplicateDraft).toMatchObject({taskId:saved.taskId,draftId:saved.draftId,duplicate:true})
   await expect(modal).toHaveCount(0)
   const offeredEnvelope=await(await offeredResponse).json();expect(offeredEnvelope.result.ok).toBe(true)
   const cardId=offeredEnvelope.result.value.cardId as string,card=page.locator('[data-action-card='+JSON.stringify(cardId)+']')
   await expect(card).toBeVisible({timeout:15000});await expect(card).toContainText('授权后才会生成本次完整预演，尚未发送设备请求。')
   if(await sourceToggle.getAttribute('aria-expanded')==='true')await sourceToggle.click()
   expect({commands:table('action_owner_commands').length,work:table('work_mandates').length,operations:table('ops_operations').length,holds:table('physical_holds').length}).toEqual(before)
   const legacy=await rpc('cluskit.ui/actCard',{sessionId,cardId,verb:'lock_and_start'})
   expect(legacy.status).toBe('refused')
   expect(table('action_owner_commands').length).toBe(before.commands)
   expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toHaveLength(index)
   checks.push({phase,saved,draftRequest,duplicateDraft,cardId,legacy,before})
   phase='explicit native typed command freezes a real domain draft without Start'
   const preAuthorization=await stateFor(saved.taskId),draftProof=audit(db=>db.prepare('SELECT input_json,snapshot_digest FROM benchmark_plan_previews WHERE draft_id=?').get(saved.draftId))!
   const taskBefore=preAuthorization.tasks.find((task:Json)=>task.id===saved.taskId)!,frozenOwner={sessionId,taskId:saved.taskId,expectedTaskRevision:taskBefore.revision,expectedControlRevision:taskBefore.control_revision,expectedBindingRevision:preAuthorization.binding.revision}
   const authorizationResponse=responseFor('cluskit.ui/actCard',request=>request.cardId===cardId&&request.verb==='authorize_benchmark_work')
   await card.getByRole('button',{name:'授权并预演本次基准',exact:true}).click()
   const authorizationEnvelope=await(await authorizationResponse).json()
   checks.push({phase,authorizationEnvelope})
   if(authorizationEnvelope.result?.value?.status!=='settled'){
    const requestKey='benchmark-card:'+createHash('sha256').update(JSON.stringify([preAuthorization.binding.assistantId,preAuthorization.binding.revision,frozenOwner,0,0,0,draftProof.snapshot_digest,{draftId:saved.draftId}])).digest('hex')
    const request={...frozenOwner,requestKey,issuer:{kind:'typed_command'},request:{kind:'admission',input:JSON.parse(String(draftProof.input_json)),snapshotDigest:draftProof.snapshot_digest},expectedDomainRevision:0,expectedDomainControlRevision:0,expectedPlanRevision:0}
    const diagnostic=await envelope('cluskit.ui/previewBenchmarkWork',request)
    checks.push({phase:'diagnostic-only after native authorization refusal; never a passing path',request,diagnostic})
    throw Error('native_benchmark_authorization_refused: '+JSON.stringify({authorizationEnvelope,diagnostic}))
   }
   expect(authorizationEnvelope.result).toMatchObject({ok:true,value:{status:'settled'}})
   let view:Json=await rpc('cluskit.ui/cardView',{sessionId,cardId})
   await expect.poll(async()=>{view=await rpc('cluskit.ui/cardView',{sessionId,cardId});return view.facts.domainReady}).toBe(true)
   expect(view.facts.protocol).toBe(2)
   expect(view.facts.steps).toHaveLength(1);expect(view.facts.steps[0]).toMatchObject({supported:true,mandatory:true})
   await expect(card.getByText('必测',{exact:true})).toBeVisible()
   const current=await stateFor(saved.taskId),preview=current.reviews[0].preview as Json
   expect(preview.actions).toHaveLength(1)
   const commands=audit(db=>db.prepare('SELECT * FROM action_owner_commands WHERE task_id=?').all(saved.taskId))
   expect(commands).toHaveLength(1);expect(commands[0]).toMatchObject({issuer_kind:'typed_command',input_id:null,quote:null,span_start:null,span_end:null})
   expect(audit(db=>db.prepare('SELECT * FROM task_runs WHERE task_id=?').all(saved.taskId))).toEqual([])
   expect(audit(db=>db.prepare('SELECT * FROM action_proposals WHERE task_id=?').all(saved.taskId))).toEqual([expect.objectContaining({assignment_id:null,domain_command_id:commands[0]!.command_id})])
   const run=await rpc('cluskit.bench/runDetail',{taskId:saved.taskId})
   expect(run.steps).toHaveLength(1);expect(run.steps[0].operation_id).toBeNull()
   expect(table('ops_operations').length).toBe(before.operations);expect(table('physical_holds').length).toBe(before.holds)
   await expect(card.getByRole('button',{name:'批准这组基准动作',exact:true})).toBeVisible()
   const toggle=todo.getByRole('button',{name:/^任务/u})
   if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click()
   expect((await settledNativeLayout(page)).settled).toBe(true)
   await card.evaluate(element=>element.scrollIntoView({block:'start',inline:'nearest'}))
   await screenshot((scenario.pass?'positive':'negative')+'-domain-preview.png')
   await card.getByRole('button',{name:'批准这组基准动作',exact:true}).click()
   await expect(card.getByRole('button',{name:'最终确认启动基准',exact:true})).toBeVisible()
   expect(table('ops_operations').length).toBe(before.operations)
   expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toHaveLength(index)
   await card.getByRole('button',{name:'最终确认启动基准',exact:true}).scrollIntoViewIfNeeded()
   await screenshot((scenario.pass?'positive':'negative')+'-first-confirmation-no-start.png')
   let lost:Json|undefined,approval:Json|undefined
   const drop='**/api/cluskit.ui/actCard'
   if(scenario.pass)await page.route(drop,async route=>{
    const body=route.request().postDataJSON() as Json
    if(body.payload?.args?.request?.cardId!==cardId||body.payload.args.request.verb!=='approve_benchmark_work_final'||lost){await route.continue();return}
    lost=body;const response=await route.fetch();approval=await response.json()
    await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture dropped committed benchmark approval receipt'})})
   })
   await card.getByRole('button',{name:'最终确认启动基准',exact:true}).click()
   if(scenario.pass){await expect.poll(()=>approval?.result?.ok).toBe(true);await page.unroute(drop);await expect(card.getByRole('button',{name:'最终确认启动基准',exact:true})).toHaveCount(0)}
   await expect.poll(async()=>(await stateFor(saved.taskId)).operations.length,{timeout:20000}).toBe(1)
   const replay=await rpc('cluskit.ui/actCard',lost?.payload.args.request??{sessionId,cardId,verb:'approve_benchmark_work_final'})
   expect(replay.status).toBe('settled')
   const approved=await stateFor(saved.taskId),operation=approved.operations[0] as Json
   const repeat=await rpc('cluskit.ui/approveBenchmarkWork',{...await ownerCas(saved.taskId,'p4-new-rpc-same-occurrence-'+index),domainPreviewId:view.facts.domainPreviewId,domainDigest:view.facts.digest,actionRefs:preview.actions,confirmationPhase:2,decision:'approve'})
   expect(repeat.duplicate).toBe(true);expect(repeat.actionMandateId).toBe(operation.frozen.actionMandateId)
   const domainStep=run.steps[0].step_id as string
   expect(audit(db=>db.prepare('SELECT o.kind,o.operation_id,s.operation_id domain_operation FROM ops_operations o JOIN benchmark_steps s ON s.step_id=o.step_id WHERE s.step_id=?').all(domainStep))).toEqual([{kind:'action',operation_id:operation.operationId,domain_operation:operation.operationId}])
   expect(audit(db=>db.prepare('SELECT step_execution_id FROM benchmark_action_steps WHERE step_id=?').all(domainStep))).toEqual([{step_execution_id:operation.frozen.stepExecutionId}])
   checks.push({phase,saved,commands,run,preview,view,lost,approval,replay,repeat,operation})
   phase='original-key exit is independently observed, then original HPL bytes are parsed'
   await expect.poll(async()=>(await stateFor(saved.taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
   let coverage:Json=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})
   await expect.poll(async()=>{coverage=await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId});return typeof coverage.required.cells[0]?.historical_observation?.originalSha256==='string'},{timeout:25000}).toBe(true)
   expect(coverage.required.total).toBe(1);expect(coverage.planned.total).toBe(1)
   expect(coverage.required.cells[0].historical_observation.metrics.Rmax).toMatchObject({unit:'TFLOPS',value:0.005961})
   const observation=coverage.required.cells[0].historical_observation as Json,original=await rpc('cluskit.bench/readOriginal',{resultId:observation.resultId})
   expect(original.operationId).toBe(operation.operationId)
   expect(original.sha256).toBe(observation.originalSha256)
   expect(createHash('sha256').update(original.text).digest('hex')).toBe(original.sha256)
   expect(Buffer.byteLength(original.text)).toBe(original.size);expect(original.text).toContain('5.961e+00');expect(original.text).toContain('PASSED')
   originals.push({taskId:saved.taskId,original})
   const settled=await stateFor(saved.taskId),finalOperation=settled.operations[0] as Json,reservation=settled.reservations[0] as Json
   expect(finalOperation.state).toBe('completed');expect(finalOperation.remoteJobId).toBe(original.remoteJobId)
   expect(finalOperation.frozen.domain).toMatchObject({kind:'benchmark',runId:run.run.run_id,stepId:domainStep})
   expect(reservation.released).toBe(false)
   expect(audit(db=>db.prepare('SELECT * FROM action_hold_usage_settlements WHERE operation_id=?').all(operation.operationId))).toHaveLength(1)
   const calls=await jsonLines(join(witness.tasks,'bench-calls.jsonl')),starts=calls.filter(call=>call.name==='bench_run')
   expect(starts).toHaveLength(index+1)
   const start=starts.find(call=>call.args.idempotency_key===finalOperation.requestKey)
   expect(start).toBeTruthy();expect(start!.args).toMatchObject({nodes:'192.0.2.25',benchmark:'hpl',sync:false})
   const lookups=calls.filter(call=>call.name==='task_status'&&call.args.idempotency_key===finalOperation.requestKey)
   expect(lookups.length).toBeGreaterThan(0);expect(lookups.every(call=>call.args.tool==='bench_run'&&call.args.task_id===undefined)).toBe(true)
   let actions=await openTask(saved.taskId,scenario.name)
   const resources=actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})})
   await resources.scrollIntoViewIfNeeded()
   if(!scenario.pass){
    phase='successful exit cannot satisfy the failed immutable quality baseline'
    expect(coverage.ready).toBe(false);expect(coverage.required.passed).toBe(0)
    expect(coverage.required.cells[0].reason).toBe('threshold_not_met')
    expect(reservation.verification).toMatchObject({available:true,ready:false,evidenceRefs:[],reason:'benchmark_quality_verification_required'})
    await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeDisabled()
    const denied=await envelope('cluskit.ui/releaseActionReservation',{...await ownerCas(saved.taskId,'p4-exit-not-quality'),reservationId:reservation.reservationId,evidenceRefs:finalOperation.evidenceRefs})
    expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).toContain('benchmark_quality_verification_required')
    expect((await stateFor(saved.taskId)).reservations[0].released).toBe(false)
    await screenshot('negative-exited-but-quality-failed-resource-held.png')
    await page.getByRole('region',{name:'事项详情',exact:true}).getByRole('button',{name:'暂停新工作',exact:true}).click()
    await expect.poll(async()=>(await stateFor(saved.taskId)).tasks[0].control_intent).toBe('pause')
    await actions.getByRole('button',{name:'接任后续核对并释放',exact:true}).click()
    const handoff=page.getByRole('dialog',{name:'接任后续核对并释放',exact:true})
    await handoff.getByRole('textbox',{name:'接任原因',exact:true}).fill('本人接任隔离质量负例的后续核对责任；Rmax 未达原基线，不标为验收成功。')
    await handoff.getByRole('button',{name:'接任后续核对并释放',exact:true}).click();await expect(handoff).toHaveCount(0)
    await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
    expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(false)
    expect(table('pod_deliveries')).toEqual([])
    const current=await stateFor(saved.taskId)
    await rpc('cluskit.ui/control',{sessionId,taskId:saved.taskId,intent:'stop',expectedControlRevision:current.tasks[0].control_revision,reason:'质量负例未通过；本人已明确接任未完成核对责任，停止该次计划。'})
    checks.push({phase,saved,coverage,original,settled,denied,after:await stateFor(saved.taskId)})
   }else{
    phase='real original coverage authorizes root release, then native POD acceptance'
    expect(coverage.ready).toBe(true);expect(coverage.required.passed).toBe(1);expect(coverage.planned.passed).toBe(1)
    expect(reservation.verification).toMatchObject({available:true,ready:true,evidenceRefs:['benchmark-coverage:'+coverage.basisDigest]})
    await expect(resources.getByRole('button',{name:'释放已验证资源',exact:true})).toBeEnabled()
    await screenshot('positive-original-quality-ready-resource-retained.png')
    const releaseResponse=responseFor('cluskit.ui/releaseActionReservation')
    await resources.getByRole('button',{name:'释放已验证资源',exact:true}).click()
    const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
    await release.getByRole('button',{name:'释放已验证资源',exact:true}).click()
    const releaseWire=await releaseResponse,releaseEnvelope=await releaseWire.json()
    expect(releaseEnvelope.result.ok).toBe(true);expect(releaseWire.request().postDataJSON().payload.args.request.evidenceRefs).toEqual(['benchmark-coverage:'+coverage.basisDigest])
    await expect(release).toHaveCount(0);await expect.poll(async()=>(await stateFor(saved.taskId)).reservations[0].released).toBe(true)
    expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
    const delivery=await rpc('cluskit.ui/offerCard',{sessionId,action:'cluskit.pod.delivery_gate',taskId:saved.taskId,podRef:assets.podRef})
    const deliveryCard=page.locator('[data-action-card='+JSON.stringify(delivery.cardId)+']')
    await expect(deliveryCard.getByRole('button',{name:'签署验收',exact:true})).toBeVisible({timeout:15000})
    await deliveryCard.getByRole('button',{name:'签署验收',exact:true}).click()
    await expect.poll(()=>audit(db=>db.prepare('SELECT stage FROM pod_deliveries WHERE task_id=?').get(saved.taskId)?.stage)).toBe('accepted')
    await expect(deliveryCard.getByText('未知（尚未接入实际服务准入）',{exact:true})).toBeVisible()
    await expect(deliveryCard.getByRole('button',{name:'确认上线',exact:true})).toHaveCount(0)
    const acceptedCard=await rpc('cluskit.ui/cardView',{sessionId,cardId:delivery.cardId})
    expect(acceptedCard).toMatchObject({facts:{serviceAdmission:'未知（尚未接入实际服务准入）'}})
    expect(acceptedCard.actions).toEqual([])
    expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.podRef})).asset.lifecycle_state).toBe('pending_delivery')
    expect((await rpc('cluskit.ledger/assetDetail',{objectRef:assets.node})).asset.lifecycle_state).toBe('pending_delivery')
    const finalStarts=(await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')
    expect(finalStarts).toHaveLength(2)
    if(await collapseSidebar.isVisible())await collapseSidebar.click()
    const taskToggle=todo.getByRole('button',{name:/^任务/u})
    if(await taskToggle.getAttribute('aria-expanded')==='true')await taskToggle.click()
    await deliveryCard.evaluate(element=>element.scrollIntoView({block:'start',inline:'nearest'}))
    await screenshot('positive-native-pod-acceptance.png')
    await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click()
    actions=await openTask(saved.taskId,scenario.name)
    await actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})}).scrollIntoViewIfNeeded()
    await expect(actions.getByText('已释放',{exact:true})).toBeVisible()
    expect((await stateFor(saved.taskId)).operations[0].operationId).toBe(finalOperation.operationId)
    expect((await jsonLines(join(witness.tasks,'bench-calls.jsonl'))).filter(call=>call.name==='bench_run')).toEqual(finalStarts)
    expect((await rpc('cluskit.bench/doubleCoverage',{taskId:saved.taskId})).ready).toBe(true)
    await screenshot('positive-reloaded-resource-and-domain-receipt.png')
    await page.getByRole('tablist',{name:'事项详情',exact:true}).getByRole('tab',{name:'双覆盖与证据',exact:true}).click()
    const detail=page.getByRole('region',{name:'事项详情',exact:true})
    await expect(detail.getByText('实际服务状态未知，尚未接入服务准入。台账验收与健康复检分别留存，不代表服务已上线。',{exact:true})).toBeVisible()
    await expect(detail.getByRole('button',{name:'确认上线并切换整组在役',exact:true})).toHaveCount(0)
    await screenshot('positive-ledger-acceptance-with-service-unknown.png')
    checks.push({phase,saved,coverage,original,settled,releaseRequest:releaseWire.request().postDataJSON().payload.args.request,releaseEnvelope,delivery,after:await stateFor(saved.taskId)})
   }
   completed.push({taskId:saved.taskId,stepId:domainStep,operationId:finalOperation.operationId,key:finalOperation.requestKey,passed:scenario.pass})
  }
  expect(completed).toHaveLength(2);expect(pageErrors).toEqual([])
  expect(table('tasks')).toHaveLength(2);expect(table('task_runs')).toEqual([]);expect(table('run_assignments')).toEqual([])
  expect(table('run_model_charges')).toEqual([]);expect(table('router_model_charges')).toEqual([])
  expect(table('ops_operations').map(operation=>operation.kind)).toEqual(['action','action'])
  expect(table('benchmark_action_steps')).toHaveLength(2)
  expect(table('action_operation_links')).toHaveLength(2);expect(table('action_hold_usages')).toHaveLength(2);expect(table('action_hold_usage_settlements')).toHaveLength(2)
  expect(table('action_reservations')).toHaveLength(2);expect(table('action_reservation_releases')).toHaveLength(2)
  expect(audit(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())).toEqual([])
  expect(rpcWire.filter(call=>call.method==='cluskit.ui/actCard'&&((call.request?.payload?.args?.request??call.request)?.verb==='activate_in_service'))).toEqual([])
  expect(rpcWire.filter(call=>/^cluskit\.pod\/activate/u.test(call.method))).toEqual([])
  expect(await builtSnapshot()).toEqual(loadedBuild)
  checks.push({phase:'final domain counts and original bytes',completed,originals})
 }catch(error){
  await mkdir(info.outputDir,{recursive:true});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
  throw Error('P4 benchmark domain at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
 }finally{
  try{
   await Promise.allSettled([...pending])
   await evidence('http-and-public-rpc-evidence.json',{fixture:'isolated owner API and native Chrome; no model requests',phase,rpcWire,checks,pageErrors})
   await evidence('protocol-and-original-evidence.json',{fixture:'independent local inventory protocol and direct HPL witness; not site performance',phase,inventoryWire:await jsonLines(paths.wire),inventoryEffects:await jsonLines(paths.effects),benchmarkCalls:await jsonLines(join(witness.tasks,'bench-calls.jsonl'))})
   await evidence('native-layout-evidence.json',{phase,layouts})
   if(host){try{await evidence('authoritative-audit.json',{phase,tables:Object.fromEntries(['tasks','task_runs','run_assignments','run_model_charges','router_model_charges','action_owner_commands','work_mandates','action_proposals','action_mandates','action_plans','benchmark_action_adoptions','benchmark_action_steps','benchmark_action_previews','benchmark_runs','benchmark_steps','benchmark_results','benchmark_result_sources','action_operation_links','ops_operations','ops_waits','ops_effect_receipts','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','physical_holds','pod_deliveries'].map(name=>[name,table(name)]))})}catch{/* Keep the original error if schema startup failed. */}}
  }finally{await host?.close();await p.close()}
 }
})
