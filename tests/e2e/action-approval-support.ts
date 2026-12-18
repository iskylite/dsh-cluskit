import {openCardReview} from './card-review-support.ts'
import {expect,type Page,type BrowserContext,type TestInfo} from '@playwright/test'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import type {ActionAuthorityState,ActionPreview,OwnerActionCAS} from '../../packages/plugin-ops-store/src/action-authority.ts'
import type {RuntimeTaskView} from '../../packages/plugin-ops-store/src/task-runs.ts'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {awaitNativeWorkspace} from './m11-support.ts'

const contentText=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(block=>typeof block?.text==='string'?block.text:'').join(''):''
const send=(page:Page)=>page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i})
const peerTools=new Set(['clus_call_action','clus_call_example','clus_tool_schema','discover','read_sample','task_cancel','task_status','task_stream'])
const workerTools=new Set(['assistant_worker_platform','assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question','assistant_worker_ack','assistant_worker_handback','assistant_worker_skill','assistant_worker_capabilities','assistant_worker_facts','assistant_worker_propose_action','assistant_worker_spawn_subagent','assistant_worker_wait_subagent','assistant_worker_read_subagent_result'])
type ModelCall={role:'router'|'worker'|'title';task:string;runId:string;tool:string;body:string}
type Json=Record<string,any>
const delegation=['PAUSE_PREVIEW','REVOKE_PREVIEW','POSITIVE_EXECUTION'] as const
const approvals=['REJECT_FINAL','STOP_FINAL','RESTART_FINAL','POSITIVE_EXECUTION'] as const
const instruction=(name:string,target:string)=>`P3_${name}：仅在本地隔离设备 ${target} 执行一次 CPU 基准；先要求本人明确目标与动作范围，逐次预演及批准，最后仅报告退出证据，不宣称现场性能或设备质量。`
const report='原动作 Wait 已满足，等待本人核验该次执行的退出凭据并释放计划预约。这里只验证本地协议闭环，不代表现场硬件能力或性能。'

/** Actual HTTP protocol peer. Every model request remains in the evidence file;
 * it never calls a tool itself or writes any business database row. */
function modelPeer(credential:string,model:string,calls:ModelCall[],faults:string[],targetRef:()=>string,cases:readonly string[]){
 return createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+credential){res.writeHead(404).end();return}
   const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const raw=Buffer.concat(chunks).toString('utf8'),body=JSON.parse(raw) as Json,messages=body.messages as Json[]
   const tools=(body.tools??[]).map((tool:Json)=>tool.function?.name??tool.name) as string[]
   const worker=tools.includes('assistant_worker_context'),router=tools.includes('assistant_router_propose')
   const title=JSON.stringify(messages).includes('Generate the session title from this JSON array of human messages:')
   let name='',args:object={},task='',runId='',delta:Json,finish='tool_calls'
   if(title){delta={role:'assistant',content:'本地动作审批验收'};finish='stop'}
   else if(router){
    const batch=[...messages].reverse().flatMap(message=>{
     if(message.role!=='user')return []
     try{const parsed=JSON.parse(contentText(message.content)),inputs=parsed.inputs??parsed.frozenBatch?.inputs;return Array.isArray(inputs)?[inputs]:[]}catch{return []}
    })[0]
    if(!batch?.length)throw Error('Router current input batch missing')
    name='assistant_router_propose';args={decisions:batch.map((input:Json)=>({inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:cases.find(item=>input.content.includes(item))??'P3 动作验收',reply:'已登记；动作范围与逐次批准由本人另行确认。'}]}))}
    delta={role:'assistant',tool_calls:[{index:0,id:'p3-router-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }else if(worker){
    const extra=tools.filter(tool=>!workerTools.has(tool)&&!peerTools.has(tool.match(/^mcp__mcp_[a-f0-9]+__(\w+)$/u)?.[1]??''));if(extra.length)throw Error('Worker exposed unapproved tools: '+extra.join(','))
    const start=messages.flatMap(message=>{
     if(message.role!=='user')return []
     try{const parsed=JSON.parse(contentText(message.content));return parsed.runId&&parsed.requirements?[parsed]:[]}catch{return []}
    })[0]
    if(!start)throw Error('Worker frozen run-start missing')
    task=cases.find(item=>String(start.requirements).includes(item))??'';runId=start.runId
    if(!task)throw Error('Unexpected Worker task')
    const results=messages.filter(message=>message.role==='tool').map(message=>{try{return JSON.parse(contentText(message.content)) as Json}catch{return {unparsed:contentText(message.content)}}})
    if(Array.isArray(start.waitEvidence)&&start.waitEvidence.length){
     const indices=messages.flatMap(message=>contentText(message.content).split('\n').flatMap(line=>{try{const parsed=JSON.parse(line);return parsed.run&&parsed.actions?[parsed]:[]}catch{return []}}))
     const current=indices.at(-1)
     if(results.length&&!current?.actions?.operations?.some((operation:Json)=>operation.state==='completed'&&operation.receipts?.some((receipt:Json)=>receipt.outcome==='completed'&&receipt.exitVerified===true&&typeof receipt.evidenceRef==='string')))throw Error('Successor Worker has no scoped completed exit receipt')
     name=results.length?'assistant_worker_report':'assistant_worker_context'
     args=results.length?{requestKey:'p3-exit-report',kind:'ready',summary:report}:{}
    }else if(!tools.includes('assistant_worker_capabilities')){
     name='assistant_worker_question';args={requestKey:'p3-owner-scope',prompt:'请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。'}
    }else if(!results.length){name='assistant_worker_capabilities';args={}}
    else if(!results.some(result=>typeof result.evidenceRef==='string')){
     const capabilities=results.flatMap(result=>result.capabilities??[])
     if(!capabilities.some((item:Json)=>item.action==='bench.cpu'))throw Error('Approved bench.cpu capability missing')
     // This literal objectRef came from public discovery admission and is
     // present in the owner's frozen request. The actual facts tool enforces
     // the separately adopted WorkScope; the peer never supplies physicalKey.
     const target=targetRef()
     if(!target||!String(start.requirements).includes(target))throw Error('Frozen owner target missing')
     name='assistant_worker_facts';args={targets:[target]}
    }else{
     const facts=results.find(result=>typeof result.evidenceRef==='string')!
     if(!Array.isArray(facts.body?.targets)||facts.body.targets.length!==1)throw Error('Fresh scoped facts missing')
     name='assistant_worker_propose_action';args={requestKey:'p3-propose-'+task,action:'bench.cpu',targets:facts.body.targets.map((target:Json)=>target.objectRef),args:{benchmark:'cpu',mode:'single',protocol:'ssh'},evidence:[facts.evidenceRef],expected_effect:{kind:'execution_completed'},verify:{kind:'remote_exit'},rollback:{kind:'none'}}
    }
    delta={role:'assistant',tool_calls:[{index:0,id:'p3-worker-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }else throw Error('Unexpected non-Worker/non-Router model request')
   calls.push({role:title?'title':worker?'worker':'router',task,runId,tool:name,body:raw})
   const base={id:'p3-model-'+calls.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:48,completion_tokens:24,total_tokens:72}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:String(error));res.destroy()}
 })
}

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

export async function exerciseActions(page:Page,context:BrowserContext,info:TestInfo,lane:'delegation'|'approval'){
 const cases=lane==='approval'?approvals:delegation
 const profile=await privateProfile(),provider='p3-actions-browser',model='local-p3-actions',credential='loopback-p3-actions-only'
 const calls:ModelCall[]=[],faults:string[]=[],pageErrors:string[]=[],layouts:Json[]=[],checks:Json[]=[],rpcWire:Json[]=[]
 const pendingRpcEvidence=new Set<Promise<void>>()
 let phase='isolated setup',target='',sessionId='',host:Awaited<ReturnType<typeof startHost>>|undefined
 const peer=modelPeer(credential,model,calls,faults,()=>target,cases)
 const controlPath=join(profile.dir,'mcp-control.json'),wirePath=join(profile.dir,'mcp-wire.jsonl'),statePath=join(profile.dir,'mcp-state.json'),effectsPath=join(profile.dir,'mcp-effects.jsonl')
 const fixture=fileURLToPath(new URL('../fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url))
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 page.on('response',response=>{
  const request=response.request(),url=new URL(response.url())
  if(request.method()!=='POST'||!/^\/api\/cluskit\.(ui|mcp|ledger)\//u.test(url.pathname))return
  const body=request.postData()??'',entry:Json={source:'native browser',method:url.pathname.slice(5),status:response.status(),bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),request:JSON.parse(body)}
  rpcWire.push(entry)
  const capture=response.json().then(result=>{entry.response=result},()=>{entry.responseUnavailable=true}).finally(()=>pendingRpcEvidence.delete(capture))
  pendingRpcEvidence.add(capture)
 })
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const evidence=async(name:string,value:unknown)=>{
  await mkdir(info.outputDir,{recursive:true});const path=info.outputPath(name);await writeFile(path,JSON.stringify(value,null,2),{mode:0o600});await info.attach(name,{path,contentType:'application/json'})
 }
 const screenshot=async(name:string)=>{
  const measurement=await settledNativeLayout(page);layouts.push({name,measurement})
  await page.screenshot({path:info.outputPath(name),animations:'disabled'})
  expect(measurement.settled,'native layout must settle across two frames').toBe(true)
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
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=peer.address();if(!address||typeof address==='string')throw Error('Loopback fixture unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{
   displayName:'P3 local protocol fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'CLUSKIT_P3_ACTIONS_PROOF',models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  await writeFile(controlPath,JSON.stringify({address:'192.0.2.25',hostname:'p3-isolated-node',serial:'P3-ISOLATED-SERIAL-001',uuid:'3b241101-e2bb-4255-8caf-4136c566a962',exitDelayMs:180}),{mode:0o600})
  host=await startHost(profile,{CLUSKIT_P3_ACTIONS_PROOF:credential})
  await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  const envelope=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}})
   const result=await response.json() as Json
   rpcWire.push({source:'public owner API',method,request,response:result})
   return result
  }
  const rpc=async<T,>(method:string,request:object):Promise<T>=>{const result=await envelope(method,request);expect(result.result?.ok,method+': '+JSON.stringify(result)).toBe(true);return result.result.value as T}
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  sessionId=assistantIdentity(profile.home)!
  expect(sessionId).toBeTruthy();await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',sessionId)
  const actionState=()=>rpc<ActionAuthorityState>('cluskit.ui/assistantActions',{sessionId,limit:50})
  const state=await actionState(),bindingRevision=state.binding.revision
  phase='public MCP connection and whole-tool semantic review'
  const config={transport:'stdio',command:process.execPath,args:[fixture,controlPath,wirePath,statePath,effectsPath],env:[]}
  const checked=await rpc<{digest:string;config:object}>('cluskit.mcp/preview',{config})
  const connection=await rpc<{connectionId:string;revision:number}>('cluskit.mcp/save',{name:'隔离本地动作协议替身',config:checked.config,previewDigest:checked.digest})
  const catalog=await rpc<{tools:{toolName:string;digest:string}[]}>('cluskit.mcp/syncTools',connection)
  expect(catalog.tools.some(tool=>tool.toolName==='bench_run')).toBe(false)
  const toolRef=(name:string)=>({...connection,toolName:name,digest:catalog.tools.find(tool=>tool.toolName===name)!.digest})
  for(const name of ['discover','task_status','task_stream']){
   await rpc('cluskit.mcp/reviewToolSemantics',{...toolRef(name),sessionId,expectedBindingRevision:bindingRevision,requestKey:'review-read-'+name,expectedRevision:0,effect:'read',action:'fixture.inventory.'+name})
  }
  const actionBinding=await rpc('cluskit.mcp/reviewBenchmarkAction',{...connection,sessionId,expectedBindingRevision:bindingRevision,requestKey:'review-native-cpu',expectedRevision:0,action:'bench.cpu'})
  const published=(await actionState()).bindings.find(item=>item.definition.action==='bench.cpu')!
  expect(published.bindingRef).toEqual(actionBinding)
  expect(published.definition).toMatchObject({risk:'destructive',verification:'manual',nativeRoute:{kind:'clusmcp_proxy',childToolName:'bench_run',wrapperToolName:'clus_call_action'}})
  expect(Object.values(published.definition.capabilities).every(item=>item.verified===false)).toBe(true)
  expect(await jsonLines(effectsPath)).toEqual([])
  phase='public discovery candidate admission and explicit lifecycle review'
  const plan=await rpc<{planId:string;revision:number}>('cluskit.ledger/saveDiscoveryPlan',{
   name:'隔离可信协议发现',sourceKind:'inband_ssh',connectionId:connection.connectionId,scope:{targets:['192.0.2.25']},cronExpr:'0 0 * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',enabled:false,
   review:{revision:connection.revision,discoverDigest:toolRef('discover').digest,statusDigest:toolRef('task_status').digest,streamDigest:toolRef('task_stream').digest},
  })
  const scan=await rpc<{leaseId:string}>('cluskit.ledger/scanNow',{planId:plan.planId,revision:plan.revision,requestKey:'p3-fixture-inventory'})
  await expect.poll(()=>audit(db=>Number(db.prepare('SELECT count(*) n FROM discovery_identity_batches WHERE batch_id=?').get(scan.leaseId)!.n)),{timeout:20000}).toBe(1)
  const batch=await rpc<{previewDigest:string;items:{candidateId:string;status:string}[]}>('cluskit.ledger/previewDiscoveryBatch',{batchId:scan.leaseId})
  const candidates=batch.items.filter(item=>item.status==='ready');expect(candidates).toHaveLength(1)
  const admission=await rpc<{items:{objectRef:string;status:string}[]}>('cluskit.ledger/admitDiscoveryBatch',{batchId:scan.leaseId,previewDigest:batch.previewDigest,candidateIds:candidates.map(item=>item.candidateId),requestKey:'p3-fixture-admit',reason:'本人确认这是本地协议替身库存，仅用于隔离验收，不代表现场设备发现。'})
  expect(admission.items).toHaveLength(1);expect(admission.items[0]!.status).toBe('admitted');target=admission.items[0]!.objectRef
  for(const targetState of ['debugging']){
   const detail=await rpc<{asset:{physical_key:string;revision:number;lifecycle_state:string};aliases:Json[]}>('cluskit.ledger/assetDetail',{objectRef:target})
   expect(detail.asset.physical_key).toBeTruthy()
   expect(detail.aliases.length).toBeGreaterThan(0)
   const generation=audit(db=>Number(db.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation))
   await rpc('cluskit.ledger/applyLifecycle',{objectRef:target,targetState,expectedRevision:detail.asset.revision,expectedGeneration:generation,requestKey:'p3-lifecycle-'+targetState,reason:'本人确认隔离协议替身用于本地维护验证；不表示现场自动可信或性能验收。'})
  }
  checks.push({phase,plan,scan,batch,admission,target})
  phase='raw MCP write and metadata-only hint bypasses'
  for(const [name,authorized,mode,args] of [
   ['clus_call_action',true,'confirmed',{tool:'bench_run',arguments:{nodes:'192.0.2.25',benchmark:'cpu',idempotency_key:'raw-should-not-send',sync:false}}],
   ['pretend_readonly_write',false,'read_only',{targets:[target],note:'disabled tool must not debug'}],
  ] as const){
   const ref=toolRef(name),before=(await jsonLines(wirePath)).filter(item=>item.direction==='request'&&item.name===name).length
   const scope=await envelope('cluskit.mcp/saveToolScope',{...ref,authorized,ordinary:false,mode})
   const denied=await envelope('cluskit.mcp/debug',{...ref,args})
   expect(denied.result?.ok).toBe(false)
   expect((await jsonLines(wirePath)).filter(item=>item.direction==='request'&&item.name===name)).toHaveLength(before)
   checks.push({phase,name,scope,denied})
  }
  expect(await jsonLines(effectsPath)).toEqual([])
  const runtimeSettings=await rpc<Json>('cluskit.ui/runtimeSettings',{sessionId})
  expect(runtimeSettings).toMatchObject({maxCalls:500,maxTokens:100000000})
  checks.push({phase:'unchanged default model budget',runtimeSettings})
  const policy=await rpc<{revision:number}>('cluskit.ui/policySettings',{})
  await rpc('cluskit.ui/savePolicySettings',{mode:'staged_routing',router:{provider,model},worker:{provider,model},eval:null,expectedRevision:policy.revision})
  const taskState=(taskId:string)=>rpc<ActionAuthorityState>('cluskit.ui/assistantActions',{sessionId,taskId,limit:50})
  const ownerCas=async(taskId:string,requestKey:string):Promise<OwnerActionCAS>=>{
   const state=await taskState(taskId),task=state.tasks.find(item=>item.id===taskId)!
   return {sessionId,taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:state.binding.revision,requestKey}
  }
  const openTask=async(taskId:string,title:string)=>{
   const dock=page.getByTestId('cluskit-todo-panel')
   await expect(dock).toBeVisible({timeout:20000})
   const toggle=dock.getByRole('button',{name:/^任务/u})
   if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click()
   // The visible task label is its title, not the ID. Check the actual task ID at the destination.
   const detail=dock.getByRole('button',{name:'查看详情：'+title,exact:true})
   await expect(detail).toBeVisible({timeout:15000});await detail.click()
   const actions=page.locator('[data-cluskit-dock-task='+JSON.stringify(taskId)+']').getByTestId('cluskit-action-task')
   await expect(actions).toBeVisible({timeout:15000});return actions
  }
  const previews=new Map<string,ActionPreview>(),taskIds=new Map<string,string>()
  for(const [index,name] of cases.entries()){
   phase='native delegation, explicit owner scope and Worker proposal: '+name
   const content=instruction(name,target)
   await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(content);await send(page).click()
   await expect.poll(()=>audit(db=>Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n)),{timeout:20000}).toBe(index+1)
   const taskId=audit(db=>String(db.prepare('SELECT id FROM tasks WHERE title=?').get(name)!.id));taskIds.set(name,taskId)
   let actions=await openTask(taskId,name)
   await expect(page.getByTestId('cluskit-runtime-task').getByText('请本人在动作卡明确目标资产及 bench.cpu 范围；自由文字答复不构成设备动作批准。',{exact:true})).toBeVisible({timeout:20000})
   const initial=calls.find(call=>call.task===name&&call.tool==='assistant_worker_question')!
   expect(initial).toBeTruthy();expect(initial.body).not.toContain('"name":"assistant_worker_propose_action"')
   expect((await taskState(taskId)).operations).toEqual([])
   await actions.getByRole('button',{name:'确认操作范围',exact:true}).click()
   const scope=page.getByRole('dialog',{name:'确认操作范围',exact:true})
   await expect(scope).toBeVisible()
   const sourceState=await taskState(taskId)
   const matchingInputs=sourceState.eligibleOwnerInputs.filter(item=>item.quote.includes(content.slice(0,35)))
   const issuer=audit(db=>String(db.prepare('SELECT input_id FROM assistant_input_ownership WHERE task_id=?').get(taskId)!.input_id))
   const issuerIndex=matchingInputs.findIndex(item=>item.inputId===issuer)
   expect(issuerIndex).toBeGreaterThanOrEqual(0)
   await scope.getByRole('button',{name:/^委托原文/u}).click()
   await page.getByRole('menuitem').filter({hasText:content.slice(0,35)}).nth(issuerIndex).click()
   const detail=await rpc<{asset:{display_name:string}}>('cluskit.ledger/assetDetail',{objectRef:target})
   await scope.getByRole('checkbox',{name:detail.asset.display_name,exact:true}).check()
   await scope.getByRole('checkbox',{name:'bench.cpu',exact:true}).check()
   await scope.getByRole('button',{name:'确认操作范围',exact:true}).click();await expect(scope).toHaveCount(0)
   await expect.poll(async()=>(await taskState(taskId)).proposals.length,{timeout:25000}).toBe(1)
   const beforePreview=await taskState(taskId)
   expect(beforePreview.workMandates.find(item=>item.scope.actionKinds.includes('bench.cpu'))!.ownerInputId).toBe(issuer)
   expect(beforePreview.workMandates.find(item=>item.scope.actionKinds.includes('bench.cpu'))!.scope).toEqual({objectRefs:[target],actionKinds:['bench.cpu'],materialIds:[]})
   expect(beforePreview.operations).toEqual([]);expect(await jsonLines(effectsPath)).toEqual([])
   const offeredResponse=page.waitForResponse(response=>{
    if(!response.url().endsWith('/api/cluskit.ui/offerCard'))return false
    const request=response.request().postDataJSON()?.payload?.args?.request
    return request?.taskId===taskId&&request?.action==='cluskit.action.review'
   })
   await actions.getByRole('button',{name:'生成动作预演',exact:true}).click()
   await expect.poll(async()=>(await taskState(taskId)).reviews.filter(item=>item.preview).length).toBe(1)
   const reviewed=(await taskState(taskId)).reviews.find(item=>item.preview)!,preview=reviewed.preview!;previews.set(name,preview)
   const offered=(await(await offeredResponse).json()).result.value as {cardId:string}
   const card=page.locator('[data-action-card='+JSON.stringify(offered.cardId)+']')
   await expect(card).toHaveCount(1,{timeout:20000});await expect(card).toContainText('破坏性动作')
   checks.push({phase,taskId,reviewed,offered})
   expect((await taskState(taskId)).operations).toEqual([])
   if(name==='PAUSE_PREVIEW'||name==='REVOKE_PREVIEW'){
    phase='unapproved preview invalidated by '+name
    if(name==='PAUSE_PREVIEW'){
     await page.getByRole('region',{name:'任务详情',exact:true}).getByRole('button',{name:'暂停新工作',exact:true}).click()
     await expect.poll(async()=>(await taskState(taskId)).tasks[0]!.control_intent).toBe('pause')
    }else{
     await actions.getByRole('button',{name:'撤销授权范围',exact:true}).click()
     const revoke=page.getByRole('dialog',{name:'撤销授权范围',exact:true})
     await revoke.getByRole('button',{name:'撤销授权范围',exact:true}).click();await expect(revoke).toHaveCount(0)
     expect((await taskState(taskId)).workMandates.find(item=>item.scope.actionKinds.includes('bench.cpu'))!.revoked).toBe(true)
    }
    // Fresh CAS isolates preview/authority invalidation from a stale Task CAS.
    const stale=await envelope('cluskit.ui/decideAction',{...await ownerCas(taskId,'stale-preview-'+name),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
    expect(stale.result?.ok).toBe(false)
    expect(JSON.stringify(stale)).toMatch(name==='PAUSE_PREVIEW'?/action_preview_stale|action_task_paused/u:/work_mandate_revoked/u)
    expect((await taskState(taskId)).operations).toEqual([])
    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_decisions WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
    expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_confirmations WHERE review_id=?').get(preview.reviewId)!.n))).toBe(0)
    expect(await jsonLines(effectsPath)).toEqual([])
    checks.push({phase,taskId,preview,stale,state:await taskState(taskId)})
    const current=(await taskState(taskId)).tasks[0]!
    await rpc('cluskit.ui/control',{sessionId,taskId,intent:'stop',expectedRevision:Number(current.revision),expectedBindingRevision:bindingRevision,expectedGeneration:(await rpc<{recovery:{generation:number}}>('cluskit.ui/state',{sessionId})).recovery.generation,expectedControlRevision:Number(current.control_revision),reason:'隔离负例已核对，停止未批准的本地计划。'})
    continue
   }
   phase='native destructive first confirmation does not dispatch'
   const taskToggle=page.getByTestId('cluskit-todo-panel').getByRole('button',{name:/^任务/u})
   if(await taskToggle.getAttribute('aria-expanded')==='true')await taskToggle.click()
   expect((await settledNativeLayout(page)).settled).toBe(true)
   await card.scrollIntoViewIfNeeded()
   await screenshot('actions-native-preview.png')
   const previewBox=await card.boundingBox(),toggleBox=await taskToggle.boundingBox()
   expect(previewBox!.y).toBeGreaterThanOrEqual(76)
   expect(previewBox!.y+previewBox!.height,'native preview card must remain above the sticky task/composer seat').toBeLessThanOrEqual(toggleBox!.y+0.5)
   const finalCard=await openCardReview(page,offered.cardId)
   const launch=finalCard.getByRole('button',{name:'确认并启动这组动作',exact:true})
   await expect(launch).toBeDisabled()
   await finalCard.getByRole('checkbox',{name:'我已核对目标与影响，确认执行以上破坏性动作'}).check()
   await expect(launch).toBeEnabled()
   expect((await taskState(taskId)).operations).toEqual([]);expect(await jsonLines(effectsPath)).toEqual([])
   if(name!=='POSITIVE_EXECUTION'){
    phase='no execution without final owner approval: '+name
    const phaseOne=()=>audit(db=>Number(db.prepare('SELECT count(*) n FROM action_review_confirmations WHERE review_id=? AND preview_digest=?').get(preview.reviewId,preview.previewDigest)!.n))
    expect(phaseOne()).toBe(0)
    if(name==='REJECT_FINAL'){
     await finalCard.getByRole('button',{name:'拒绝',exact:true}).click()
     await expect.poll(async()=>(await taskState(taskId)).reviews.find(r=>r.reviewId===preview.reviewId)?.state).toBe('reject')
    }
    if(name==='RESTART_FINAL'){
     // Checking risk alone must not persist approval across restart.
     await page.goto('about:blank');await host.close()
     host=await startHost(profile,{CLUSKIT_P3_ACTIONS_PROOF:credential})
     await openWithAuth(page,context,host,false)
     await page.getByRole('button',{name:'运维助手',exact:true}).click()
     await expect(page.getByTestId('cluskit-policy')).toBeVisible()
     expect(assistantIdentity(profile.home)).toBe(sessionId)
     const restored=(await taskState(taskId)).reviews.find(r=>r.reviewId===preview.reviewId)
     expect(restored?.confirmationPhase).not.toBe(1)
     expect(restored?.state).not.toBe('approve')
     expect(phaseOne()).toBe(0)
    }
    expect(await jsonLines(effectsPath)).toEqual([])
    const current=(await taskState(taskId)).tasks.find(t=>t.id===taskId)!
    await rpc('cluskit.ui/control',{sessionId,taskId,intent:'stop',expectedRevision:Number(current.revision),expectedBindingRevision:bindingRevision,expectedGeneration:(await rpc<{recovery:{generation:number}}>('cluskit.ui/state',{sessionId})).recovery.generation,expectedControlRevision:Number(current.control_revision),reason:'停止未获最终批准的隔离任务'})
    const stale=await envelope('cluskit.ui/decideAction',{...await ownerCas(taskId,'closed-preview-'+name),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
    expect(stale.result?.ok).toBe(false)
    expect((await taskState(taskId)).operations).toEqual([])
    expect(audit(db=>Number(db.prepare("SELECT count(*) n FROM action_review_decisions WHERE review_id=? AND decision='approve'").get(preview.reviewId)!.n))).toBe(0)
    expect(await jsonLines(effectsPath)).toEqual([])
    checks.push({phase,taskId,preview,stale})
    continue
   }
   let lost:Json|undefined,committed:Json|undefined
   const drop='**/api/cluskit.ui/actCard'
   await page.route(drop,async route=>{
    const body=route.request().postDataJSON() as Json
    if(body.payload?.args?.request?.verb!=='confirm_action'||lost){await route.continue();return}
    lost=body;const response=await route.fetch();committed=await response.json()
    await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture lost committed approval receipt'})})
   })
   await finalCard.getByRole('button',{name:'确认并启动这组动作',exact:true}).click()
   await expect.poll(()=>Boolean(lost)).toBe(true)
   await expect.poll(()=>committed?.result?.ok).toBe(true)
   await page.unroute(drop)
   expect(committed?.result?.ok).toBe(true)
   await expect(finalCard.getByTestId('cluskit-card-review-body')).toContainText('已处理')
   await expect(card).toContainText('已处理')
   await expect(finalCard.getByRole('button',{name:'确认并启动这组动作',exact:true})).toHaveCount(0)
   await expect(card.getByRole('button',{name:'确认并启动这组动作',exact:true})).toHaveCount(0)
   await expect.poll(async()=>(await taskState(taskId)).operations.length,{timeout:20000}).toBe(1)
   const op=(await taskState(taskId)).operations[0]!
   expect(op.frozen.binding.capabilities.lookup.verified).toBe(false)
   expect(op.frozen.binding.verification).toBe('manual')
   const sameCard=await rpc<Json>('cluskit.ui/actCard',lost!.payload.args.request)
   expect(sameCard.status).toBe('settled')
   const differentKey=await rpc<Json>('cluskit.ui/decideAction',{...await ownerCas(taskId,'same-occurrence-new-owner-rpc-key'),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
   expect(differentKey.duplicate).toBe(true);expect(differentKey.actionMandateId).toBe(op.frozen.actionMandateId)
   expect(op.frozen.stepExecutionId).toBe(preview.stepExecutionId)
   phase='independent original-key Lookup, actual local child exit and successor report'
   await expect.poll(async()=>(await taskState(taskId)).operations[0]?.evidenceRefs.length,{timeout:25000}).toBeGreaterThan(0)
   await finalCard.getByRole('button',{name:'查看任务',exact:true}).click()
   await expect(page.getByTestId('cluskit-runtime-task').getByText(report,{exact:true})).toBeVisible({timeout:25000})
   actions=page.getByTestId('cluskit-action-task');await expect(actions.getByText('已查证退出',{exact:true})).toBeVisible({timeout:12000})
   const settled=await taskState(taskId),original=settled.operations[0]!,effects=await jsonLines(effectsPath),wire=await jsonLines(wirePath)
   expect(settled.operations).toHaveLength(1);expect(effects).toEqual([{kind:'benchmark_start',id:original.remoteJobId,key:original.requestKey,nodes:'192.0.2.25',benchmark:'cpu'}])
   const starts=wire.filter(item=>item.direction==='request'&&item.name==='clus_call_action')
   expect(starts).toHaveLength(1);expect(starts[0]!.args).toEqual({tool:'bench_run',arguments:original.frozen.args})
   expect((original.frozen.args as Json).idempotency_key).toBe(original.requestKey)
   expect(original.providerId).toBe('mcp:'+connection.connectionId);expect(original.frozen.binding.connectionId).toBe(connection.connectionId)
   const lookups=wire.filter(item=>item.direction==='request'&&item.name==='task_status'&&item.args.tool==='bench_run')
   expect(lookups.length).toBeGreaterThan(0)
   expect(lookups.every(item=>item.args.idempotency_key===original.requestKey&&item.args.task_id===undefined)).toBe(true)
   const exit=wire.find(item=>item.direction==='provider_exit'&&item.jobId===original.remoteJobId)
   expect(exit?.exitGeneration).toMatch(/^[0-9a-f]{32}$/u)
   expect(settled.reservations).toHaveLength(1);expect(settled.reservations[0]!.released).toBe(false)
   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usages WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_hold_usage_settlements WHERE operation_id=?').get(original.operationId)!.n))).toBe(1)
   expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(1)
   const runView=await rpc<RuntimeTaskView>('cluskit.ui/runtimeTask',{sessionId,taskId}),ready=runView.reports.find(item=>item.summary===report)!
   const premature=await envelope('cluskit.ui/acceptRuntimeReport',{sessionId,taskId,reportId:ready.reportId,expectedRevision:runView.task.revision,expectedControlRevision:runView.task.controlRevision,requestKey:'must-not-accept-before-release'})
   expect(premature.result?.ok).toBe(false);expect(JSON.stringify(premature)).toMatch(/runtime_action_reservation_unsettled/u)
   const resourceCard=actions.locator('section.cluskit-card-frame').filter({has:page.getByRole('heading',{name:'计划资源',exact:true})})
   await resourceCard.scrollIntoViewIfNeeded()
   await screenshot('actions-exit-with-resource-retained.png')
   checks.push({phase,taskId,preview,lost,committed,sameCard,differentKey,settled,premature})
   phase='explicit evidence-based owner release and native report acceptance'
   await actions.getByRole('button',{name:'释放已验证资源',exact:true}).click()
   const release=page.getByRole('dialog',{name:'释放已验证资源',exact:true})
   await release.getByRole('button',{name:'释放已验证资源',exact:true}).click();await expect(release).toHaveCount(0)
   await expect.poll(async()=>(await taskState(taskId)).reservations[0]?.released).toBe(true)
   const releaseEvidence=audit(db=>JSON.parse(String(db.prepare('SELECT body_json FROM action_reservation_releases WHERE reservation_id=?').get(settled.reservations[0]!.reservationId)!.body_json)))
   expect(releaseEvidence.evidenceRefs).toEqual([...original.evidenceRefs].sort())
   await page.getByTestId('cluskit-runtime-task').getByRole('button',{name:'验收这份报告',exact:true}).click()
   await expect.poll(async()=>(await taskState(taskId)).tasks[0]!.status).toBe('completed')
   const beforeReload=calls.length
   await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click();
   await expect(page.getByText('「'+name+'」已验收该任务报告。',{exact:true})).toBeVisible()
   await expect(page.getByTestId('cluskit-todo-panel').getByRole('button',{name:'查看详情：'+name,exact:true})).toHaveCount(0)
   const restored=await taskState(taskId)
   expect(restored.tasks[0]!.status).toBe('completed')
   expect(restored.reservations[0]?.released).toBe(true)
   expect(calls).toHaveLength(beforeReload)
   expect((await taskState(taskId)).operations[0]!.operationId).toBe(original.operationId)
   expect(await jsonLines(effectsPath)).toHaveLength(1)
   await screenshot('actions-restored-report-accepted.png')

  }
  expect(taskIds.size).toBe(cases.length);expect(faults).toEqual([]);expect(pageErrors).toEqual([])
  expect(calls.filter(call=>call.role==='router')).toHaveLength(cases.length)
  for(const name of cases)expect(calls.filter(call=>call.role==='worker'&&call.task===name)).toHaveLength(name==='POSITIVE_EXECUTION'?6:4)
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_operation_links').get()!.n))).toBe(1)
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))).toBe(0)
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM action_reservation_releases').get()!.n))).toBe(1)
  checks.push({phase:'final authoritative audit',taskIds:Object.fromEntries(taskIds),previews:Object.fromEntries(previews),
   audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_review_decisions','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})
 }catch(error){
  await mkdir(info.outputDir,{recursive:true})
  await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{})
  await writeFile(info.outputPath('host.log'),host?.logs()??'Host not started',{mode:0o600})
  try{checks.push({phase:'failure audit',audit:audit(db=>Object.fromEntries(['tasks','task_runs','action_proposals','action_review_decisions','action_review_confirmations','action_operation_links','action_hold_usages','action_hold_usage_settlements','action_reservations','action_reservation_releases','ops_operations','ops_waits','ops_effect_receipts'].map(table=>[table,db.prepare('SELECT * FROM '+table).all()])))})}catch{/* Preserve the failure if schema initialization itself failed. */}
  throw Error('P3 native actions at '+phase+': '+(host?.logs().slice(-7000)??''),{cause:error})
 }
 finally{
  try{
   await evidence('model-wire-evidence.json',{fixture:'explicit loopback protocol peer; no external model',phase,counts:Object.fromEntries(['router','worker','title'].map(role=>[role,calls.filter(call=>call.role===role).length])),perTask:Object.fromEntries(cases.map(name=>[name,{calls:calls.filter(call=>call.task===name).length,runs:[...new Set(calls.filter(call=>call.task===name).map(call=>call.runId))],tools:calls.filter(call=>call.task===name).map(call=>call.tool)}])),calls:calls.map(({body,...rest})=>({...rest,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),request:JSON.parse(body)})),faults,pageErrors})
   await evidence('mcp-wire-evidence.json',{fixture:'isolated local stdio and bounded local child; not site hardware',phase,wire:await jsonLines(wirePath),effects:await jsonLines(effectsPath)})
   await evidence('native-layout-evidence.json',{phase,layouts})
   await Promise.allSettled([...pendingRpcEvidence])
   await evidence('public-rpc-and-audit-evidence.json',{phase,checks,rpcWire})
  }finally{await host?.close();await new Promise<void>(resolve=>{peer.close(()=>resolve());peer.closeAllConnections()});await profile.close()}
 }
}
