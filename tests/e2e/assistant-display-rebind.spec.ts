import {test,expect,type Page} from '@playwright/test'
import {createServer} from 'node:http'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,nativeComposer,newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {awaitNativeWorkspace} from './m11-support.ts'

type RuntimeView={task:{taskId:string;revision:number;controlRevision:number;status:string;controlIntent:string};runs:{runId:string;state:string}[];questions:{questionId:string;version:number;state:string;prompt:string}[];inputs:{inputId:string;content:string;state:string}[]}
type BindingReply={sessionId:string;previousSessionId:string;assistantId:string;bindingRevision:number;duplicate:boolean}
const contentText=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(block=>typeof block?.text==='string'?block.text:'').join(''):''
const ordinarySend=(page:Page)=>page.locator('[data-composer-card]').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i})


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
   const title=document.querySelector('nav[aria-label="Session hierarchy"]'),content=document.querySelector('[data-conversation-content]'),card=document.querySelector('.cluskit-composer')??document.querySelector('[data-composer-card]')
   const chain=(start:Element|null)=>{const out=[];for(let e=start;e;e=e.parentElement)out.push(item(e));return out}
   return {viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,devicePixelRatio,visual:visualViewport?{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null},
    fonts:document.fonts.status,nativeTrackAnimating:document.querySelector('[data-animating]')!==null,
    targets:{title:item(title),header:item(title?.closest('header,[role="banner"]')??null),content:item(content),card:item(card?.querySelector('[data-composer-card]')??card),input:item(card?.querySelector('[data-composer-input]')??null),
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

test('logical assistant keeps its active task, native question and private Source context when its display is rebound with a lost receipt',async({page,context},info)=>{
 const profile=await privateProfile(),provider='display-rebind-browser',model='local-display-rebind',credential='loopback-display-rebind-only'
 const initial='换绑验收：仅核对给定清单 [1,2,3]，先询问报告标题，等答复后生成只读报告。'
 const question='PRIVATE_DISPLAY_CONTEXT_6M2：报告使用什么标题？',answer='换绑后的同一份报告'
 const followup='换绑后补充：将这条说明保留在原事项中，不创建新任务。'
 const ordinaryInput='ORDINARY_RETIRED_DISPLAY_9R6：仅作普通聊天回复，不访问设备或私有事项。',ordinaryReply='旧展示会话已按普通会话回复。'
 const ready='同一事项报告：给定清单之和为 6，已保留换绑后的补充说明。'
 const layouts:{name:string;measurement:Awaited<ReturnType<typeof settledNativeLayout>>}[]=[]
 const posts:{role:'router'|'worker'|'ordinary'|'title';tool:string;body:string}[]=[],faults:string[]=[],pageErrors:string[]=[]
 let active=0,peak=0,phase='opening'
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 const peer=createServer(async(req,res)=>{
  let counted=false
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+credential){res.writeHead(404).end();return}
   const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const raw=Buffer.concat(chunks).toString('utf8'),body=JSON.parse(raw),messages=body.messages as {role:string;content:unknown}[]
   const tools=(body.tools??[]).map((tool:any)=>tool.function?.name??tool.name),worker=tools.includes('assistant_worker_context'),router=tools.includes('assistant_router_propose')
   const title=JSON.stringify(messages).includes('Generate the session title from this JSON array of human messages:')
   let name='',args:object={},delta:object,finish='tool_calls'
   if(title){delta={role:'assistant',content:'同一事项换绑验收'};finish='stop'}
   else if(worker){
    const hasContext=messages.some(message=>message.role==='tool')
    const answered=messages.some(message=>message.role==='user'&&contentText(message.content).includes(answer))
    name=!hasContext?'assistant_worker_context':answered?'assistant_worker_report':'assistant_worker_question'
    args=!hasContext?{}:answered?{requestKey:'same-task-ready',kind:'ready',summary:ready}:{requestKey:'same-task-title',prompt:question}
    delta={role:'assistant',tool_calls:[{index:0,id:'rebind-worker-'+posts.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }else if(router){
    const current=[...messages].reverse().flatMap(message=>{
     if(message.role!=='user')return []
     try{const parsed=JSON.parse(contentText(message.content)),inputs=parsed.inputs??parsed.frozenBatch?.inputs;return Array.isArray(inputs)?[{inputs}]:[]}catch{return []}
    })[0]
    if(!current?.inputs.length)throw Error('Router batch missing')
    name='assistant_router_propose';args={decisions:current.inputs.map((input:any)=>({inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'同一事项换绑验收',reply:'已登记，等待独立执行。'}]}))}
    delta={role:'assistant',tool_calls:[{index:0,id:'rebind-router-'+posts.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }else{
    if(!messages.some(message=>message.role==='user'&&contentText(message.content).includes(ordinaryInput)))throw Error('Unexpected ordinary model request')
    delta={role:'assistant',content:ordinaryReply};finish='stop'
   }
   posts.push({role:title?'title':worker?'worker':router?'router':'ordinary',tool:name,body:raw});counted=true;active++;peak=Math.max(peak,active)
   const base={id:'display-rebind-'+posts.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:48,completion_tokens:24,total_tokens:72}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:String(error));res.destroy()}
  finally{if(counted)active--}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const screenshot=async(name:string)=>{
  const measurement=await settledNativeLayout(page);layouts.push({name,measurement})
  await page.screenshot({path:info.outputPath(name),animations:'disabled'})
  expect(measurement.settled,'native layout must settle across two frames').toBe(true)
  return measurement.after
 }
 const openTask=async(taskId:string)=>{
  const dock=page.getByTestId('cluskit-todo-panel'),hero=page.locator('[data-cluskit-hero-notice]')
  await expect(dock.or(hero).filter({visible:true}).first()).toBeVisible({timeout:20000})
  if(await dock.isVisible()){
   const details=dock.getByRole('button',{name:/查看详情/u}).first()
   if(!await details.isVisible())await dock.getByRole('button',{name:/^任务/u}).click()
   await details.click()
  }else{
   const task=hero.getByTestId('cluskit-activity-task').filter({hasText:taskId})
   if(!await task.isVisible())await hero.getByRole('button',{name:'运维任务',exact:true}).click()
   await expect(task).toBeVisible({timeout:15000})
   await task.getByRole('button',{name:/查看详情/u}).first().click()
  }
  const panel=page.getByTestId('cluskit-runtime-task')
  await expect(panel).toBeVisible()
  return panel
 }
 try{
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=peer.address();if(!address||typeof address==='string')throw Error('Loopback fixture unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{
   displayName:'Display rebind fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'CLUSKIT_DISPLAY_REBIND_PROOF',models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_DISPLAY_REBIND_PROOF:credential})
  await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  const normalSessionId=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session')
  expect(normalSessionId).toBeTruthy()
  const rpcEnvelope=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}})
   return response.json()
  }
  const rpc=async<T,>(method:string,request:object):Promise<T>=>{const envelope=await rpcEnvelope(method,request);expect(envelope.result?.ok).toBe(true);return envelope.result.value as T}
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  const oldSessionId=assistantIdentity(profile.home)!
  const settings=await rpc<{revision:number}>('cluskit.ui/runtimeSettings',{sessionId:oldSessionId})
  await rpc('cluskit.ui/configureRuntime',{sessionId:oldSessionId,requestKey:'rebind-one-slot',expectedRevision:settings.revision,modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const policy=await rpc<{revision:number}>('cluskit.ui/policySettings',{}),route={provider,model}
  await rpc('cluskit.ui/savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  phase='native task admission and pending question'
  await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(initial)
  await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  await expect.poll(()=>audit(db=>Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n))).toBe(1)
  const taskId=audit(db=>String(db.prepare('SELECT id FROM tasks').get()!.id))
  let panel=await openTask(taskId)
  await expect(panel.getByText(question,{exact:true})).toBeVisible({timeout:20000})
  let view=await rpc<RuntimeView>('cluskit.ui/runtimeTask',{sessionId:oldSessionId,taskId})
  const originalQuestion=view.questions.find(item=>item.prompt===question)!
  expect(originalQuestion.state).toBe('pending')
  // Pause using the existing native card, then let the real applied Worker
  // report feed one read-only Source context without launching another Run.
  await page.getByRole('region',{name:'任务详情',exact:true}).getByRole('button',{name:'暂停新工作',exact:true}).click()
  await expect.poll(async()=>{view=await rpc<RuntimeView>('cluskit.ui/runtimeTask',{sessionId:oldSessionId,taskId});return view.task.controlIntent}).toBe('pause')
  phase='real internal result Source context'
  const firstRun=view.runs.at(-1)!.runId
  const source=await rpc<{sourceId:string}>('cluskit.ui/configureAssistantSource',{sessionId:oldSessionId,kind:'internal_result',scope:{runId:firstRun},mode:'auto',expectedRevision:0,requestKey:'rebind-context-source'})
  await rpc('cluskit.ui/subscribeAssistantSource',{sessionId:oldSessionId,sourceId:source.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,requestKey:'rebind-context-subscription',fromSequence:0})
  await expect.poll(()=>audit(db=>Number(db.prepare("SELECT count(*) n FROM source_deliveries WHERE task_id=? AND input_mode='context' AND state='queued'").get(taskId)!.n))).toBe(1)
  const contextFacts=audit(db=>({source:db.prepare('SELECT * FROM source_ports WHERE source_id=?').get(source.sourceId),events:db.prepare('SELECT * FROM source_events WHERE source_id=?').all(source.sourceId),deliveries:db.prepare('SELECT * FROM source_deliveries WHERE source_id=?').all(source.sourceId)}))
  expect(JSON.stringify(contextFacts.events)).toContain(question)
  const original=audit(db=>({task:db.prepare('SELECT id,session_id,revision,current_contract_revision,control_revision,control_intent FROM tasks WHERE id=?').get(taskId),contracts:db.prepare('SELECT * FROM task_revisions WHERE task_id=? ORDER BY revision').all(taskId),runs:db.prepare('SELECT run_id FROM task_runs WHERE task_id=? ORDER BY run_id').all(taskId)}))
  expect(original.task!.session_id).toBe(oldSessionId)
  const beforeHistory=await rpc<{records:unknown[];cursor:number}>('session/events',{address:{kind:'session',sessionId:oldSessionId},maxMessages:100})
  expect(JSON.stringify(beforeHistory.records)).toContain(initial)
  const state=await rpc<{assistantSessionId:string;bindingRevision:number}>('cluskit.ui/state',{sessionId:oldSessionId})
  expect(state.bindingRevision).toBeGreaterThan(0)
  const rebindRequest={expectedSessionId:oldSessionId,expectedBindingRevision:state.bindingRevision,requestKey:'browser-display-rebind'}
  const postsBeforeRebind=posts.length
  await screenshot('display-before-rebind.png')
  phase='official rebind with receipt loss'
  let committed:BindingReply|undefined
  await page.route('**/api/cluskit.ui/rebindAssistant',async route=>{
   expect(route.request().postDataJSON().payload.args.request).toEqual(rebindRequest)
   const response=await route.fetch(),envelope=await response.json();expect(envelope.result?.ok).toBe(true);committed=envelope.result.value
   await route.fulfill({status:503,contentType:'text/plain',body:'fixture: display rebind receipt interrupted'})
  },{times:1})
  // There is no rebind menu in the product. Exercise the official public RPC
  // over browser transport; all existing task/composer controls remain native.
  const lost=await page.evaluate(async({request,transportId})=>{
   const response=await fetch('/api/cluskit.ui/rebindAssistant',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:transportId,method:'cluskit.ui/rebindAssistant',payload:{args:{request}}})})
   return response.status
  },{request:rebindRequest,transportId:randomUUID()})
  expect(lost).toBe(503);expect(committed).toBeDefined()
  const newSessionId=committed!.sessionId
  expect(newSessionId).not.toBe(oldSessionId);expect(committed!.previousSessionId).toBe(oldSessionId)
  const replay=await rpc<BindingReply>('cluskit.ui/rebindAssistant',rebindRequest)
  expect(replay).toMatchObject({sessionId:newSessionId,previousSessionId:oldSessionId,assistantId:committed!.assistantId,bindingRevision:state.bindingRevision+1,duplicate:true})
  expect(assistantIdentity(profile.home)).toBe(newSessionId)
  expect(audit(db=>({task:db.prepare('SELECT id,session_id,revision,current_contract_revision,control_revision,control_intent FROM tasks WHERE id=?').get(taskId),contracts:db.prepare('SELECT * FROM task_revisions WHERE task_id=? ORDER BY revision').all(taskId),runs:db.prepare('SELECT run_id FROM task_runs WHERE task_id=? ORDER BY run_id').all(taskId)}))).toEqual(original)
  expect(posts).toHaveLength(postsBeforeRebind)
  const afterHistory=await rpc<{records:unknown[]}>('session/events',{address:{kind:'session',sessionId:oldSessionId},throughSeq:beforeHistory.cursor,maxMessages:100})
  expect(afterHistory.records).toEqual(beforeHistory.records)
  phase='retired and unrelated display scope denial'
  for(const deniedSessionId of [oldSessionId,normalSessionId!]){
   const reads=[
    ['cluskit.ui/runtimeTask',{sessionId:deniedSessionId,taskId}],
    ['cluskit.ui/assistantSources',{sessionId:deniedSessionId,taskId}],
    ['cluskit.ui/submitFollowup',{sessionId:deniedSessionId,taskId,requestKey:'denied-followup-'+deniedSessionId,expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,content:'unauthorized followup',materialIds:[]}],
   ] as const
   for(const [method,request]of reads){const denied=await rpcEnvelope(method,request);expect(denied.result?.ok).toBe(false);expect(JSON.stringify(denied)).not.toContain(question)}
   const ordinaryState=await rpcEnvelope('cluskit.ui/state',{sessionId:deniedSessionId})
   if(ordinaryState.result?.ok)expect(ordinaryState.result.value.items??[]).toEqual([])
   expect(JSON.stringify(ordinaryState)).not.toContain(question)
  }
  phase='retired display ordinary native conversation'
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',oldSessionId)
  await expect(page.getByTestId('cluskit-policy')).toHaveCount(0)
  await expect(nativeComposer(page)).toBeVisible({timeout:10000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',oldSessionId)
  // Retiring the assistant adapter restores the original native model menu
  // and InputHub on this still-open Session; historical plugin records remain.
  await page.getByRole('button',{name:/^Select model(?:, current.*)?$|^选择模型/iu}).click()
  await page.getByRole('menuitemradio',{name:model,exact:true}).click()
  await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toHaveCount(0)
  await nativeComposer(page).fill(ordinaryInput);await ordinarySend(page).click()
  await expect(page.getByText(ordinaryReply,{exact:true})).toBeVisible({timeout:20000})
  const assertOrdinaryWire=()=>{
   expect(posts.filter(post=>post.role==='ordinary')).toHaveLength(1)
   for(const post of posts.filter(post=>post.role==='ordinary'||post.role==='title')){
   expect(post.body).toContain(ordinaryInput)
   for(const privateBytes of [initial,question,taskId,firstRun,source.sourceId,'cluskit-worker-context','readonly_worker','经授权的运维上下文'])expect(post.body).not.toContain(privateBytes)
   const request=JSON.parse(post.body),toolNames=(request.tools??[]).map((tool:any)=>tool.function?.name??tool.name)
   expect(toolNames.filter((name:string)=>/^(?:assistant_router_|assistant_worker_)/u.test(name)||['ops_propose_discovery_plan','ops_propose_benchmark','ops_propose_health_check'].includes(name))).toEqual([])
   }
  }
  assertOrdinaryWire()
  await expect(page.locator('[data-chat-flow-kind="user"]').getByText(initial,{exact:true})).toHaveCount(1)
  expect(audit(db=>({task:db.prepare('SELECT id,session_id,revision,current_contract_revision,control_revision,control_intent FROM tasks WHERE id=?').get(taskId),contracts:db.prepare('SELECT * FROM task_revisions WHERE task_id=? ORDER BY revision').all(taskId),runs:db.prepare('SELECT run_id FROM task_runs WHERE task_id=? ORDER BY run_id').all(taskId)}))).toEqual(original)
  await screenshot('retired-display-ordinary-native.png')
  phase='new native display opens the same task and question'
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',newSessionId)
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  const projected=await rpc<{items:{id:string}[];bindingRevision:number}>('cluskit.ui/state',{sessionId:newSessionId})
  expect(projected.items.map(item=>item.id)).toEqual([taskId]);expect(projected.bindingRevision).toBe(state.bindingRevision+1)
  const sourceAfter=await rpc<{ports:{sourceId:string}[];subscriptions:{taskId:string;mode:string}[]}>('cluskit.ui/assistantSources',{sessionId:newSessionId,taskId})
  expect(sourceAfter.ports.map(port=>port.sourceId)).toContain(source.sourceId)
  expect(sourceAfter.subscriptions).toEqual(expect.arrayContaining([expect.objectContaining({taskId,mode:'context'})]))
  expect(audit(db=>({source:db.prepare('SELECT * FROM source_ports WHERE source_id=?').get(source.sourceId),events:db.prepare('SELECT * FROM source_events WHERE source_id=?').all(source.sourceId),deliveries:db.prepare('SELECT * FROM source_deliveries WHERE source_id=?').all(source.sourceId)}))).toEqual(contextFacts)
  panel=await openTask(taskId)
  await expect(panel.getByText(question,{exact:true})).toBeVisible()
  // The existing card can target a followup even on a fresh native hero.
  // The public task command proves routing without replacing the composer.
  view=await rpc<RuntimeView>('cluskit.ui/runtimeTask',{sessionId:newSessionId,taskId})
  const added=await rpc<{id:string}>('cluskit.ui/submitFollowup',{sessionId:newSessionId,taskId,requestKey:'new-display-original-task-followup',expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,content:followup,materialIds:[]})
  await expect.poll(()=>audit(db=>Number(db.prepare('SELECT count(*) n FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(added.id,taskId)!.n))).toBe(1)
  await panel.getByRole('textbox',{name:'补充信息',exact:true}).fill(answer)
  await panel.getByRole('button',{name:'提交答复',exact:true}).click()
  await expect.poll(async()=>{view=await rpc<RuntimeView>('cluskit.ui/runtimeTask',{sessionId:newSessionId,taskId});return view.questions.find(item=>item.questionId===originalQuestion.questionId)?.state}).toBe('answered')
  const answerLayout=await screenshot('display-rebound-answer-saved.png')
  await page.getByRole('region',{name:'任务详情',exact:true}).getByRole('button',{name:'恢复推进',exact:true}).click()
  await expect(panel.getByText(ready,{exact:true})).toBeVisible({timeout:25000})
  expect(posts.some(post=>post.role==='worker'&&post.body.includes(question)&&post.body.includes(followup))).toBe(true)
  expect(audit(db=>Number(db.prepare("SELECT count(*) n FROM run_inputs i JOIN task_runs r ON r.run_id=i.run_id WHERE r.task_id=? AND r.run_id<>? AND i.input_mode='context'").get(taskId,firstRun)!.n))).toBeGreaterThan(0)
  expect(audit(db=>db.prepare('SELECT state FROM source_deliveries WHERE source_id=? AND task_id=?').all(source.sourceId,taskId))).toEqual([{state:'acknowledged'}])
  const finalTask=audit(db=>db.prepare('SELECT id,session_id,current_contract_revision FROM tasks WHERE id=?').get(taskId))!
  expect(finalTask).toEqual({id:taskId,session_id:oldSessionId,current_contract_revision:original.task!.current_contract_revision})
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n))).toBe(1)
  expect(audit(db=>db.prepare('SELECT * FROM task_revisions WHERE task_id=? ORDER BY revision').all(taskId))).toEqual(original.contracts)
  phase='reload restoration and duplicate public rebind replay'
  const callsBeforeReload=posts.length
  await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',newSessionId)
  panel=await openTask(taskId);await expect(panel.getByText(ready,{exact:true})).toBeVisible()
  expect((await rpc<BindingReply>('cluskit.ui/rebindAssistant',rebindRequest)).sessionId).toBe(newSessionId)
  expect(posts).toHaveLength(callsBeforeReload)
  expect((await rpc<{records:unknown[]}>('session/events',{address:{kind:'session',sessionId:oldSessionId},throughSeq:beforeHistory.cursor,maxMessages:100})).records).toEqual(beforeHistory.records)
  await newNativeSession(page).click();await expect(nativeComposer(page)).toBeVisible()
  await expect(page.getByTestId('cluskit-policy')).toHaveCount(0)
  await expect(page.getByText(question,{exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',newSessionId)
  panel=await openTask(taskId);await expect(panel.getByText(ready,{exact:true})).toBeVisible()
  assertOrdinaryWire()
  expect(posts.filter(post=>post.role==='worker'||post.role==='router').every(post=>!post.body.includes(ordinaryInput))).toBe(true)
  expect(peak).toBe(1);expect(faults).toEqual([]);expect(pageErrors).toEqual([])
  phase='native restored layout alignment'
  const restoredLayout=await screenshot('display-rebound-restored.png')
  for(const key of ['title','content','card'] as const){
   expect(restoredLayout.targets[key]!.rect.left,`restored native ${key} left edge`).toBeCloseTo(answerLayout.targets[key]!.rect.left,0)
  }
  expect(restoredLayout.viewport.scrollX,'viewport horizontal scroll must match the stable baseline').toBe(answerLayout.viewport.scrollX)
 }catch(error){
  await info.attach('display rebind stage',{body:phase});if(host)await info.attach('host log',{body:host.logs()})
  await info.attach('model fixture and page errors',{body:JSON.stringify({calls:posts.map(({role,tool})=>({role,tool})),faults,pageErrors})})
  try{await info.attach('display business audit',{body:JSON.stringify(audit(db=>({tasks:db.prepare('SELECT id,session_id,revision,current_contract_revision,control_revision,control_intent,status FROM tasks').all(),runs:db.prepare('SELECT run_id,task_id,state FROM task_runs').all(),questions:db.prepare('SELECT question_id,task_id,state FROM run_questions').all(),bindings:db.prepare('SELECT * FROM assistant_display_bindings').all()})))})}catch{/* Preserve the original failure before the new schema exists. */}
  await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});throw error
 }finally{
  try{
   // Body attachments on the list reporter are ephemeral on success. Persist
   // the actual loopback wire evidence explicitly, without headers or auth.
   const path=info.outputPath('model-wire-evidence.json')
   await mkdir(info.outputDir,{recursive:true})
   await writeFile(path,JSON.stringify({fixture:'loopback-only; no external models',phase,counts:Object.fromEntries(['router','worker','ordinary','title'].map(role=>[role,posts.filter(post=>post.role===role).length])),
    calls:posts.map(post=>({role:post.role,tool:post.tool,bytes:Buffer.byteLength(post.body),sha256:createHash('sha256').update(post.body).digest('hex'),request:JSON.parse(post.body)}))},null,2),{mode:0o600})
   await info.attach('actual loopback model wire',{path,contentType:'application/json'})
   const layoutPath=info.outputPath('native-layout-evidence.json')
   await writeFile(layoutPath,JSON.stringify({viewport:page.viewportSize(),screens:layouts},null,2),{mode:0o600})
   await info.attach('native layout measurements',{path:layoutPath,contentType:'application/json'})
  }finally{
   await host?.close();if(peer.listening){const done=new Promise<void>(resolve=>peer.close(()=>resolve()));peer.closeAllConnections();await done}await profile.close()
  }
 }
})
