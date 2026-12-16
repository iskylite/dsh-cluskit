import {test,expect,type Page} from '@playwright/test'
import {createServer} from 'node:http'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'

type RuntimeView={task:{taskId:string;revision:number;controlRevision:number;status:string};questions:{questionId:string;state:string;prompt:string}[];inputs:{inputId:string;mode:string;state:string;ownershipRevision:number;content:string}[]}
const contentText=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(block=>typeof block?.text==='string'?block.text:'').join(''):''
const send=(page:Page)=>page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i})

// The only synthetic service is a loopback model. All input, question,
// ownership and recovery records are produced by the actual host APIs.
test('owner hands one unhandled task input back through the native panel and lost receipts converge without reassignment to its old task',async({page,context},info)=>{
 const profile=await privateProfile(),provider='input-ownership-browser',model='local-ownership-fixture',credential='loopback-ownership-only'
 const initial='只登记这项只读核查，先询问缺少的现场信息，等待答复。'
 const supplement='这条未处理补充需要重新协调，请保留原文，不继续交给旧任务。'
 const posts:{role:'router'|'worker';tool:string}[]=[],faults:string[]=[],pageErrors:string[]=[]
 let oldTaskId='',phase='opening',active=0,peak=0
 page.on('pageerror',error=>pageErrors.push(error.stack??error.message))
 const peer=createServer(async(req,res)=>{
  let counted=false
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+credential){res.writeHead(404).end();return}
   const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),messages=body.messages as {role:string;content:unknown}[]
   const tools=(body.tools??[]).map((tool:any)=>tool.function?.name??tool.name)
   const worker=tools.includes('assistant_worker_context')
   const title=JSON.stringify(messages).includes('Generate the session title from this JSON array of human messages:')
   let name='',args:object={},delta:object,finish='tool_calls'
   if(title){delta={role:'assistant',content:'输入交回核查'};finish='stop'}
   else if(worker){
    name=messages.some(message=>message.role==='tool')?'assistant_worker_question':'assistant_worker_context'
    args=name==='assistant_worker_context'?{}:{requestKey:'need-site-facts',prompt:'现场核查对象是什么？'}
    delta={role:'assistant',tool_calls:[{index:0,id:'ownership-worker-'+posts.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }else{
    const current=[...messages].reverse().flatMap(message=>{
     if(message.role!=='user')return []
     try{const parsed=JSON.parse(contentText(message.content));const inputs=parsed.inputs??parsed.frozenBatch?.inputs;return Array.isArray(inputs)?[{inputs}]:[]}catch{return []}
    })[0]
    if(!current?.inputs.length)throw Error('Router frozen input batch missing')
    const handedBack=current.inputs.some((input:any)=>input.content===supplement)
    if(!handedBack){
     name='assistant_router_propose'
     args={decisions:current.inputs.map((input:any)=>({inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:'输入交回核查',reply:'已登记，等待独立执行。'}]}))}
    }else{
     if(!oldTaskId)throw Error('Old task identity was not established')
     const read=[...messages].reverse().flatMap(message=>{
      if(message.role!=='tool')return []
      try{const parsed=JSON.parse(contentText(message.content));return parsed.snapshotId&&parsed.ref?.kind==='task'&&parsed.ref.id===oldTaskId?[parsed]:[]}catch{return []}
     })[0]
     if(!read){name='assistant_router_read';args={ref:{kind:'task',id:oldTaskId}}}
     else{
      const task=JSON.parse(read.text)
      name='assistant_router_propose'
      // Deliberately request the exact released input's previous task using a
      // fresh real query snapshot. The business guard must reject this plan.
      args={decisions:current.inputs.map((input:any)=>({inputId:input.inputId,intents:[{kind:'attach',quote:input.content,taskId:oldTaskId,
       expectedRevision:task.revision,expectedControlRevision:task.controlRevision,querySnapshotId:read.snapshotId,reply:'此提案不得重新分配给旧任务。'}]}))}
     }
    }
    delta={role:'assistant',tool_calls:[{index:0,id:'ownership-router-'+posts.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }
   if(!title){posts.push({role:worker?'worker':'router',tool:name});counted=true;active++;peak=Math.max(peak,active)}
   const base={id:'ownership-'+posts.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:48,completion_tokens:24,total_tokens:72}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:String(error));res.destroy()}
  finally{if(counted)active--}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
 const openTask=async()=>{
  const dock=page.getByTestId('cluskit-todo-panel')
  await expect(dock).toBeVisible({timeout:25000})
  const detail=dock.getByRole('button',{name:/查看详情/u}).first()
  if(!await detail.isVisible())await dock.getByRole('button',{name:/^任务/u}).click()
  await detail.click()
  return page.getByTestId('cluskit-runtime-task')
 }
 try{
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=peer.address();if(!address||typeof address==='string')throw Error('Loopback fixture unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{
   displayName:'Input ownership fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'CLUSKIT_INPUT_OWNERSHIP_PROOF',
   models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_INPUT_OWNERSHIP_PROOF:credential})
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  const sessionId=assistantIdentity(profile.home)!
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',sessionId)
  await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeEditable()
  const rpcEnvelope=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/cluskit.ui/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/'+method,payload:{args:{request}}}})
   return response.json()
  }
  const rpc=async<T,>(method:string,request:object):Promise<T>=>{const envelope=await rpcEnvelope(method,request);expect(envelope.result?.ok).toBe(true);return envelope.result.value as T}
  const settings=await rpc<{revision:number}>('runtimeSettings',{sessionId})
  await rpc('configureRuntime',{sessionId,requestKey:'ownership-one-slot',expectedRevision:settings.revision,modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const policy=await rpc<{revision:number}>('policySettings',{}),route={provider,model}
  await rpc('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  phase='initial native admission'
  await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(initial);await send(page).click()
  let panel=await openTask()
  await expect(panel.getByText('现场核查对象是什么？',{exact:true})).toBeVisible({timeout:25000})
  oldTaskId=audit(db=>String(db.prepare('SELECT id FROM tasks').get()!.id))
  let view=await rpc<RuntimeView>('runtimeTask',{sessionId,taskId:oldTaskId})
  expect(view.task.status).toBe('waiting_user')
  expect(view.inputs.find(input=>input.content===initial)).toMatchObject({mode:'own',state:'handled'})
  const pendingQuestion=view.questions.find(question=>question.prompt==='现场核查对象是什么？')!
  expect(pendingQuestion.state).toBe('pending')
  phase='explicit scoped followup'
  const followup=await rpc<{id:string}>('submitFollowup',{sessionId,taskId:oldTaskId,expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,requestKey:'ownership-explicit-followup',content:supplement,materialIds:[]})
  await expect.poll(async()=>{
   view=await rpc<RuntimeView>('runtimeTask',{sessionId,taskId:oldTaskId})
   return view.inputs.find(input=>input.inputId===followup.id)?.state
  }).toMatch(/^(assigned|delivered|included)$/u)
  const row=panel.getByText(supplement,{exact:true}).locator('..')
  const handback=row.getByRole('button',{name:'交回协调',exact:true})
  await expect(handback).toBeVisible({timeout:10000})
  const runsBeforeHandback=audit(db=>Number(db.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(oldTaskId)!.n))
  await page.screenshot({path:info.outputPath('ownership-before-handback.png'),animations:'disabled'})
  const attempts:Record<string,unknown>[]=[]
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/cluskit.ui/handbackAssistantInput')attempts.push(request.postDataJSON().payload.args.request)})
  // Commit through the real owner handler, then lose only its transport receipt.
  let committed:unknown
  await page.route('**/api/cluskit.ui/handbackAssistantInput',async route=>{
   const response=await route.fetch(),body=await response.json()
   expect(body.result?.ok).toBe(true);committed=body.result.value
   await route.fulfill({status:503,contentType:'text/plain',body:'fixture: handback receipt interrupted'})
  },{times:1})
  phase='native handback with lost receipt'
  await handback.click()
  await expect.poll(()=>attempts.length).toBe(1)
  await expect.poll(async()=>{
   view=await rpc<RuntimeView>('runtimeTask',{sessionId,taskId:oldTaskId})
   return view.inputs.find(input=>input.inputId===followup.id)?.state
  }).toBe('handback')
  await expect(row.getByText('已交回协调',{exact:true})).toBeVisible({timeout:10000})
  await expect(handback).toHaveCount(0)
  expect(committed).toBeDefined()
  const originalRequest=attempts[0]!
  expect(originalRequest).toMatchObject({sessionId,taskId:oldTaskId,inputId:followup.id})
  const ownership=()=>audit(db=>db.prepare('SELECT * FROM assistant_input_ownership WHERE task_id=? AND input_id=?').get(oldTaskId,followup.id))
  const authoritative=ownership()!
  expect(authoritative.state).toBe('handback')
  // API replay is deliberately distinct from UI convergence: a committed
  // handback removes the button once the panel reads the authoritative fact.
  const duplicate=await rpcEnvelope('handbackAssistantInput',originalRequest)
  expect(duplicate.result?.ok).toBe(true)
  expect(ownership()).toEqual(authoritative)
  phase='fresh Router old-task reassignment rejection'
  await expect.poll(()=>posts.filter(post=>post.role==='router').length,{timeout:20000}).toBeGreaterThanOrEqual(3)
  await expect.poll(()=>audit(db=>Number(db.prepare("SELECT count(*) n FROM assistant_route_batches WHERE state='committed'").get()!.n)),{timeout:20000}).toBeGreaterThanOrEqual(2)
  const auditNoReassignment=()=>audit(db=>({
   taskCount:Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n),
   reowned:Number(db.prepare("SELECT count(*) n FROM assistant_input_ownership o JOIN assistant_inputs i ON i.input_id=o.input_id WHERE o.task_id=? AND (i.input_id=? OR i.parent_input_id=?) AND o.state<>'handback'").get(oldTaskId,followup.id,followup.id)!.n),
   runs:Number(db.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(oldTaskId)!.n),
   snapshots:Number(db.prepare('SELECT count(*) n FROM router_query_snapshots').get()!.n),
  }))
  expect(posts.filter(post=>post.role==='router').map(post=>post.tool)).toEqual(['assistant_router_propose','assistant_router_read','assistant_router_propose'])
  const settled=auditNoReassignment()
  expect(settled).toMatchObject({taskCount:1,reowned:0,runs:runsBeforeHandback});expect(settled.snapshots).toBeGreaterThan(0)
  const retained=page.locator('[data-chat-flow-kind="user"]').filter({hasText:supplement})
  await expect(retained).toHaveCount(1)
  await expect(retained.locator('[data-cluskit-message-status]')).toContainText('当前无法处理这条消息，原文已保存。请核对模型设置与任务状态后重试。',{timeout:10000})
  await expect(page.locator('.cluskit-bubble').filter({hasText:'消息已保存，未能处理。'})).toHaveCount(0)
  expect(audit(db=>db.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
  await page.screenshot({path:info.outputPath('ownership-handback-rejected-old-task.png'),animations:'disabled'})
  phase='reload and exact same-key API replay'
  const callsBeforeReload=posts.length
  await page.reload();await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  panel=await openTask()
  const restored=panel.getByText(supplement,{exact:true}).locator('..')
  await expect(restored.getByText('已交回协调',{exact:true})).toBeVisible()
  await expect(restored.getByRole('button',{name:'交回协调',exact:true})).toHaveCount(0)
  expect((await rpcEnvelope('handbackAssistantInput',originalRequest)).result?.ok).toBe(true)
  expect(ownership()).toEqual(authoritative)
  expect(auditNoReassignment()).toEqual(settled)
  const finalView=await rpc<RuntimeView>('runtimeTask',{sessionId,taskId:oldTaskId})
  expect(finalView.questions.find(question=>question.questionId===pendingQuestion.questionId)?.state).toBe('pending')
  expect(posts).toHaveLength(callsBeforeReload)
  expect(peak).toBe(1);expect(faults).toEqual([]);expect(pageErrors).toEqual([])
  await page.screenshot({path:info.outputPath('ownership-restored.png'),animations:'disabled'})
 }catch(error){
  try{await info.attach('ownership business audit',{body:JSON.stringify(audit(db=>({inputs:db.prepare('SELECT input_id,parent_input_id,task_id,state FROM assistant_inputs').all(),ownership:db.prepare('SELECT * FROM assistant_input_ownership').all(),intents:db.prepare('SELECT * FROM assistant_intents').all(),tasks:db.prepare('SELECT id,status,revision,control_revision FROM tasks').all()})))})}catch{/* The original failure can precede database creation. */}
  await info.attach('ownership stage',{body:phase});if(host)await info.attach('host log',{body:host.logs()});await info.attach('model fixture and page errors',{body:JSON.stringify({posts,faults,pageErrors})});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});throw error}
 finally{await host?.close();if(peer.listening){const done=new Promise<void>(resolve=>peer.close(()=>resolve()));peer.closeAllConnections();await done}await profile.close()}
})
