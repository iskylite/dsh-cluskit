import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {readFile,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'

const greetings=[
 ['你好','已完成任务。'],
 ['你现在能干什么？','我可以回答问题、查询任务，当前对话不能直接调用工具。'],
 ['哪些需要确认？','受控操作需要单独确认，任务报告需要你验收。'],
] as const
const request='请按我提供的节点编号写一行示例，先问编号，不访问设备。'
const question='示例使用哪个节点编号？',report='示例中的节点编号为 205。'
type Message={role:string;content:string|{text?:string}[]}
function payloads(messages:Message[],role='user'){
 return messages.flatMap(m=>{
  if(m.role!==role)return []
  try{return [JSON.parse(typeof m.content==='string'?m.content:m.content.map(b=>b.text??'').join(''))]}catch{return []}
 })
}

test('native conversation stays task-free; only an explicit right-panel answer resumes a Worker once',async({page,context},info)=>{
 const profile=await privateProfile(),model='browser-chat-fixture',provider='browser-chat',key='isolated-loopback-only'
 const audit=(sql:string)=>{
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{return db.prepare(sql).all()}finally{db.close()}
 }
 const calls:string[]=[],faults:string[]=[]
 let release!:()=>void
 const firstResponse=new Promise<void>(resolve=>{release=resolve})
 const peer=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+key){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   const tools=body.tools?.map((tool:any)=>tool.function?.name??tool.name)??[]
   const messages:Message[]=body.messages,users=payloads(messages)
   let delta:object,finish='tool_calls'
   function call(name:string,args:object){
    calls.push(name)
    return {role:'assistant',tool_calls:[{index:0,id:'fixture-'+calls.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
   }
   if(tools.includes('assistant_router_propose')){
    const batch=users.findLast(u=>Array.isArray(u?.inputs))
    expect(batch.inputs).toHaveLength(1)
    const {inputId,content}=batch.inputs[0]
    const turn=greetings.find(pair=>pair[0]===content)
    if(content==='进度如何？'){
     const id=batch.inputs[0].referenceTaskId
     expect(id).toBe(audit('SELECT id FROM tasks')[0]!.id)
     const snapshot=payloads(messages.slice(messages.findLastIndex(m=>payloads([m])[0]?.inputs?.[0]?.inputId===inputId)+1),'tool').find(q=>q.items)
     delta=snapshot?call('assistant_router_propose',{decisions:[{inputId,intents:[{kind:'query',quote:content,querySnapshotId:snapshot.snapshotId}]}]}):call('assistant_router_search',{query:id})
    }else if(turn){
     // The router manifest carries the current capability summary; it is
     // context only, never an execution grant.
     expect(batch.capabilities.external).toContain('依据当前动态能力目录和授权范围委托查询')
     expect(batch.capabilities.direct).toContain('对话、解释和查询本助手的任务')
     if(turn===greetings[0]){
      calls.push('text')
      await firstResponse
      delta={role:'assistant',content:'PUBLIC_REPLY\n'+turn[1]};finish='stop'
     }
     else delta=call('assistant_router_propose',{reply:turn[1]})
    }else{
     let intent:object
     if(content===request)intent={kind:'accept',quote:content,title:'节点编号示例'}
     else{
      // The router manifest exposes no pending question for an unreferenced
      // input, so these ids are fabricated. A bare numeral must still be
      // clarified, never bound to a question the model cannot see.
      expect(content).toBe('205')
      intent={kind:'answer',quote:content,questionId:'question:not-renewed',taskId:'task:not-renewed',
       expectedVersion:1,expectedRevision:1,expectedControlRevision:1}
     }
     delta=call('assistant_router_propose',{decisions:[{inputId,intents:[intent]}]})
    }
   }else if(tools.includes('assistant_worker_context')){
    const run=users.findLast(u=>u?.purpose==='readonly_worker')
    expect(run.requirements).toBe(request)
    if(!messages.some(m=>m.role==='tool'))delta=call('assistant_worker_context',{})
    else if(run.cause.kind==='admission')delta=call('assistant_worker_question',{requestKey:'node-number',prompt:question})
    else{
     expect(run.cause.kind).toBe('wait_group')
     expect(run.answers).toEqual([{question_id:expect.any(String),answer:'205'}])
     delta=call('assistant_worker_report',{requestKey:'example',kind:'ready',summary:report})
    }
   }else{
    expect(JSON.stringify(messages)).toContain('Generate the session title')
    delta={role:'assistant',content:'本地示例'};finish='stop'
   }
   const base={id:'chat-'+calls.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:48,completion_tokens:16,total_tokens:64}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:'fixture failed');res.destroy()}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const addr=peer.address();if(!addr||typeof addr==='string')throw Error('loopback unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{
   [provider]:{displayName:'Isolated conversation',api:'openai-completions',baseURL:'http://127.0.0.1:'+addr.port+'/v1',apiKeyEnv:'CLUSKIT_CHAT_FIXTURE',
    models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_CHAT_FIXTURE:key})
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  const input=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(input).toBeEditable({timeout:20000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',assistantIdentity(profile.home)!)
  const rpc=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/cluskit.ui/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/'+method,payload:{args:{request}}}})
   const envelope=await response.json();expect(envelope.result?.ok).toBe(true);return envelope.result.value
  }
  const policy=await rpc('policySettings',{}),route={provider,model}
  await rpc('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  async function send(text:string,reply:string){
   await input.fill(text)
   await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
   if(text===greetings[0][0]){
    await expect.poll(()=>calls).toEqual(['text'])
    const status=page.locator('[data-chat-flow-kind="user"] [data-cluskit-message-status]')
    await expect(status).toHaveText(/^(已发送|正在回复…)$/u,{timeout:10000})
    await expect(status).toBeVisible()
    await expect(page.locator('.cluskit-composer [data-cluskit-message-status],.cluskit-business-card,.cluskit-card-frame')).toHaveCount(0)
    await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
    const bubble=await page.locator('[data-chat-flow-kind="user"]').getByText(text,{exact:true}).boundingBox()
    const label=await status.boundingBox(),composer=await page.locator('.cluskit-composer').boundingBox()
    expect(label!.y).toBeGreaterThanOrEqual(bubble!.y+bubble!.height-1)
    expect(label!.y-bubble!.y-bubble!.height).toBeLessThan(48)
    const clock=await page.locator('[data-chat-flow-kind="user"] [data-clock]').boundingBox()
    expect(Math.abs(label!.y-clock!.y)).toBeLessThanOrEqual(8)
    expect(label!.x).toBeGreaterThanOrEqual(clock!.x+clock!.width-1)
    await expect(page.locator('[data-chat-flow-kind="user"] .cluskit-user-delivery')).toHaveCount(0)
    const row=await page.locator('[data-chat-flow-kind="user"]').boundingBox()
    expect(label!.y+label!.height).toBeLessThanOrEqual(row!.y+row!.height+1)
    expect(label!.y+label!.height).toBeLessThan(composer!.y)
    await page.screenshot({path:info.outputPath('reply-pending.png'),animations:'disabled'})
    release()
   }
   await expect(page.getByText(reply,{exact:false}).first()).toBeVisible({timeout:25000})
   const userRow=page.locator('[data-chat-flow-kind="user"]').filter({hasText:text}).last()
   await expect(userRow.locator('[data-cluskit-message-status]')).toHaveCount(0,{timeout:10000})
   const delivery=userRow.locator('.cluskit-user-delivery')
   await expect(delivery).toBeVisible()
   const deliveryBox=await delivery.boundingBox(),settledClock=await userRow.locator('[data-clock]').boundingBox()
   expect(Math.abs(deliveryBox!.y-settledClock!.y)).toBeLessThanOrEqual(8)
   expect(deliveryBox!.x).toBeGreaterThanOrEqual(settledClock!.x+settledClock!.width-1)
  }
  for(const [text,reply] of greetings)await send(text,reply)
  const panel=page.getByTestId('cluskit-panel')
  // The model used completion wording. Only the ledger can issue receipts.
  const ordinary=panel.locator('.cluskit-bubble[data-source="model"]').filter({hasText:greetings[0][1]})
  await expect(ordinary).toBeVisible()
  await expect(ordinary).not.toContainText('任务回执')
  const header=panel.locator('header:has([data-conversation-header-leading])')
  await expect(header.locator('nav')).toHaveText('运维助手')
  await expect(header).not.toContainText(/Standard mode|标准模式/)
  const toggle=header.locator('[data-session-panel-toggle]')
  await expect(toggle.locator('.cluskit-task-dot')).toBeHidden()
  await expect(toggle).toHaveCSS('width','28px')
  const tabs=header.getByRole('tab')
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true')
  await tabs.first().click()
  await expect(panel.locator('[data-chat-flow]')).toBeVisible()
  const alignedWidth=async()=>{
   const messages=(await panel.locator('[data-chat-flow]').boundingBox())!
   const composer=(await panel.locator('.cluskit-composer [data-composer-card]').boundingBox())!
   // DSH insets the transcript 16px on either side of the composer.
   expect(messages.x-composer.x).toBeCloseTo(16,0)
   expect(composer.width-messages.width).toBeCloseTo(32,0)
   return messages.width
  }
  const initialWidth=await alignedWidth()
  const handle=(await panel.locator('[data-width-handle="right"]').boundingBox())!
  const x=handle.x+handle.width/2,y=handle.y+120
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x-48,y,{steps:8})
  await page.mouse.up()
  await expect.poll(alignedWidth).toBeLessThan(initialWidth)
  const resizedWidth=await alignedWidth()
  const right=page.locator('[data-cluskit-panel-session]')
  await header.locator('[data-sidebar-right-expand]').click()
  await expect(right.locator('[data-sidebar-right-open]')).toBeVisible()
  await expect(right.locator('[data-sidebar-right-guide-entry="cluskit-matter-detail"]')).toBeVisible()
  await page.screenshot({path:info.outputPath('guide.png'),animations:'disabled'})
  await right.locator('[data-sidebar-right-mode="fullscreen"]').click()
  await expect(right.locator('[data-sidebar-right-panel="fullscreen"]')).toBeVisible()
  await right.locator('[data-sidebar-right-mode="push"]').click()
  await right.locator('[data-sidebar-right-guide-entry="cluskit-matter-detail"]').click()
  await expect(right.getByText('暂无运维任务')).toBeVisible()
  await right.locator('[data-sidebar-right-toggle]').click()
  await expect(async()=>expect(await alignedWidth()).toBe(resizedWidth)).toPass({timeout:5000})
  expect(calls).toEqual(['text','assistant_router_propose','assistant_router_propose'])
  for(const table of ['tasks','task_runs','ops_operations'])expect(audit('SELECT count(*) n FROM '+table)).toEqual([{n:0}])
  await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('conversation.png'),animations:'disabled'})
  await send(request,question)
  const receipt=panel.locator('.cluskit-bubble[data-source="receipt"]').filter({hasText:'已创建任务'})
  await expect(receipt.getByText('任务回执',{exact:true})).toBeVisible()
  await page.screenshot({path:info.outputPath('pending-question.png'),animations:'disabled'})
  const original=panel.locator('[data-chat-flow-kind="user"]').filter({hasText:request})
  await expect(original.locator('[data-cluskit-task-status="question"]')).toBeVisible({timeout:10000})
  const pending=audit('SELECT question_id,task_id,version,state FROM run_questions')
  expect(pending).toMatchObject([{state:'pending'}])
  // The model attempts to bind a bare numeral to the sole open question.
  // Seeing a question is not authority to answer it on the owner's behalf.
  await input.fill('205')
  await input.press('Enter')
  await expect(panel.locator('[data-cluskit-message-status]').filter({hasText:'助手给出的处理方案未通过校验'})).toBeVisible({timeout:15000})
  expect(audit('SELECT question_id,task_id,version,state FROM run_questions')).toEqual(pending)
  expect(audit('SELECT cause_kind FROM task_runs')).toEqual([{cause_kind:'admission'}])
  expect(audit('SELECT count(*) n FROM ops_operations')).toEqual([{n:0}])
  const pendingList=panel.getByTestId('cluskit-todo-panel')
  const openList=pendingList.getByRole('button',{name:/^任务/})
  if(await openList.getAttribute('aria-expanded')!=='true')await openList.click()
  await pendingList.getByRole('button',{name:'查看详情：节点编号示例',exact:true}).click()
  const task=right.getByTestId('cluskit-runtime-task')
  await expect(task.getByText(question,{exact:true})).toBeVisible()
  await task.getByRole('textbox',{name:'补充信息',exact:true}).fill('205')
  const [submitted]=await Promise.all([page.waitForRequest('**/api/cluskit.ui/answerRuntimeQuestion'),task.getByRole('button',{name:'提交答复',exact:true}).click()])
  expect(submitted.postDataJSON().payload.args.request).toMatchObject({questionId:pending[0]!.question_id,expectedVersion:pending[0]!.version,answer:'205'})
  await expect(panel.locator('.cluskit-bubble').filter({hasText:report})).toBeVisible({timeout:25000})
  await expect(original.locator('[data-cluskit-task-status="acceptance"]')).toBeVisible({timeout:10000})
  await right.locator('[data-sidebar-right-toggle]').click()
  if(await openList.getAttribute('aria-expanded')==='true')await openList.click()
  expect(audit('SELECT status FROM tasks')).toEqual([{status:'waiting_user'}])
  expect(audit('SELECT state,answer FROM run_questions')).toEqual([{state:'answered',answer:'205'}])
  expect(audit('SELECT cause_kind FROM task_runs ORDER BY rowid')).toEqual([{cause_kind:'admission'},{cause_kind:'wait_group'}])
  expect(audit("SELECT count(*) n FROM run_results WHERE kind='ready'")).toEqual([{n:1}])
  for(const table of ['task_acceptances','ops_operations'])expect(audit('SELECT count(*) n FROM '+table)).toEqual([{n:0}])
  await expect(toggle).toHaveAttribute('data-running','',{timeout:10000})
  await expect(toggle.locator('.cluskit-task-dot')).toBeVisible()
  await expect(toggle).toHaveCSS('width','28px')
  await expect(toggle.locator('svg[data-icon*="flat-list-outline"]:visible')).toHaveCount(1)
  await page.screenshot({path:info.outputPath('continued.png'),animations:'disabled'})
  await toggle.click()
  await expect(page.getByRole('button',{name:'任务',exact:true})).toBeVisible()
  const tree=page.getByTestId('cluskit-activity-tree')
  await expect(tree).toContainText('节点编号示例',{timeout:10000})
  await tree.getByRole('button',{name:/查看详情/}).first().click()
  await expect(right.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]')).toBeVisible()
  await expect(right.getByRole('heading',{name:'节点编号示例'}).first()).toBeVisible()
  await input.fill('保留此草稿，不自动提交')
  await right.getByRole('button',{name:'在对话中追问'}).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveText('保留此草稿，不自动提交')
  await expect(panel.locator('.cluskit-task-reference')).toContainText('节点编号示例')
  await panel.getByRole('button',{name:'取消引用'}).click()
  await input.clear()
  await page.screenshot({path:info.outputPath('details.png'),animations:'disabled'})
  await expect(right.getByRole('heading',{name:'任务管控',exact:true})).toBeVisible()
  await expect(right.getByRole('tab',{name:'配置与固件',exact:true})).toHaveCount(0)
  await expect(right.getByRole('tab',{name:'作业对账与锁',exact:true})).toHaveCount(0)
  await expect(right.getByRole('tab',{name:'双覆盖与交付',exact:true})).toHaveCount(0)
  await right.locator('[data-sidebar-right-mode="fullscreen"]').click()
  await right.getByRole('button',{name:'在对话中追问'}).click()
  await expect(input).toBeFocused()
  await expect(panel.getByRole('button',{name:'取消引用'})).toBeVisible()
  await panel.getByRole('button',{name:'取消引用'}).click()
  await header.getByRole('button',{name:/Open right sidebar|打开右侧栏|展开右侧栏/i}).click()
  await right.locator('[data-dockkit-split-button]').first().click({timeout:6000})
  await expect(right.locator('[data-dockkit-split]')).toBeVisible()
  await right.locator('[data-sidebar-right-guide-entry="files"]').click({timeout:6000})
  await expect(right.locator('[data-sidebar-right-unavailable]')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('split.png'),animations:'disabled'})
  await right.locator('[data-sidebar-right-mode="push"]').click()
  await right.locator('[data-sidebar-right-toggle]').click()
  await header.getByRole('button',{name:/More actions|更多操作/}).click()
  const sessionMenu=page.getByRole('menu').filter({hasText:'运维扩展'})
  await expect(sessionMenu).toBeVisible()
  await expect(sessionMenu.getByText(/^(Copy Session as Markdown|复制会话为 Markdown)$/iu)).toBeVisible()
  await expect(sessionMenu.getByText(/^(Download session log|下载会话日志)$/iu)).toBeVisible()
  await expect(sessionMenu.getByText(/^(Copy Session ID|复制会话 ID)$/iu)).toBeVisible()
  await expect(sessionMenu.getByText('导出脱敏运维诊断包',{exact:true})).toBeVisible()
  await expect(sessionMenu.getByText(/^(Delete session|Archive session|删除会话|归档会话)$/iu)).toHaveCount(0)
  await page.screenshot({path:info.outputPath('menu.png'),animations:'disabled'})
  for(const [label,filename] of [['导出脱敏运维诊断包','cluskit-audit.json'],['导出完整对话与任务轨迹','cluskit-conversation.json']] as const){
   if(filename==='cluskit-conversation.json')await header.getByRole('button',{name:/More actions|更多操作/}).click()
   const [download]=await Promise.all([page.waitForEvent('download',{timeout:8000}),page.getByText(label,{exact:true}).click()])
   expect(download.suggestedFilename()).toBe(filename)
   const data=JSON.parse(await readFile(await download.path(),'utf8'))
   expect(data.history).toHaveLength(1)
   if(filename==='cluskit-audit.json')expect(JSON.stringify(data)).not.toContain('节点编号')
   else expect(data.messages.some((m:Message)=>m.content===request)).toBe(true)
  }
  const beforeReload=[...calls]
  // Hold the shared read over reload, then fail it. User inputs remain in
  // the native flow, but no outbox reply can briefly acquire a false origin.
  let unblock!:()=>void
  const gate=new Promise<void>(resolve=>{unblock=resolve})
  const path='**/api/cluskit.ui/assistantTimeline'
  await page.route(path,async route=>{await gate;await route.fulfill({status:503,body:'offline'})})
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:/^运维助手/u}).click({timeout:12000})
  await expect(input).toBeEditable({timeout:20000})
  await expect(panel.locator('[data-chat-flow]')).toBeVisible()
  const userRows=panel.locator('[data-chat-flow-kind="user"]')
  await expect(userRows.filter({hasText:request})).toBeVisible()
  await expect(panel.locator('[data-cluskit-origin="loading"]').first()).toBeVisible()
  await expect(panel.locator('.cluskit-bubble:not([data-message-id^="intake-conclusion:"])')).toHaveCount(0)
  await expect(panel.getByText(greetings[0][1],{exact:true})).toHaveCount(0)
  unblock()
  const unavailable=panel.locator('[data-cluskit-origin="unavailable"]').first()
  await expect(unavailable).toContainText('消息来源暂时无法核实',{timeout:15000})
  await expect(panel.locator('.cluskit-bubble:not([data-message-id^="intake-conclusion:"])')).toHaveCount(0)
  await expect(userRows.filter({hasText:request})).toBeVisible()
  await page.unroute(path)
  await unavailable.getByRole('button',{name:'重新核对',exact:true}).click()
  await expect(ordinary).toBeVisible()
  await expect(ordinary).not.toContainText('任务回执')
  await expect(receipt.getByText('任务回执',{exact:true})).toBeVisible()
  await expect.poll(alignedWidth).toBe(resizedWidth)
  for(const reply of [...greetings.map(t=>t[1]),question,report]){
   const n=await page.getByText(reply,{exact:false}).evaluateAll(els=>els.filter(e=>!e.closest('[data-message-id^="intake-conclusion:"]')).length)
   expect(n).toBe(1)
  }
  expect(calls).toEqual(beforeReload)
  const todo=panel.getByTestId('cluskit-todo-panel')
  await todo.getByRole('button',{name:/^任务/}).click()
  const row=todo.getByRole('listitem').filter({hasText:'节点编号示例'})
  await row.getByRole('button',{name:'定位原消息'}).click()
  await expect(panel.locator('[data-chat-flow-kind="user"][data-cluskit-focus-turn]')).toContainText(request)
  await input.fill('保留这份草稿')
  await row.getByRole('button',{name:'引用续办'}).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveText('保留这份草稿')
  await expect(panel.locator('.cluskit-task-reference')).toContainText('节点编号示例')
  expect(calls).toEqual(beforeReload)
  await todo.getByRole('button',{name:/^任务/}).click()
  const pickTask=async()=>{
   await input.focus()
   await page.keyboard.press('End')
   await page.keyboard.type(' @')
   await panel.locator('.cluskit-composer [data-trigger-menu] [role="option"]').filter({hasText:/节点编号示例/}).first().click()
   await expect(input).toBeFocused()
  }
  await page.getByRole('button',{name:'取消引用'}).click()
  await pickTask()
  await send('进度如何？','待验收')
  const answer=page.locator('.cluskit-bubble').filter({hasText:'节点编号示例'}).filter({hasText:'待验收'})
  await expect(answer).toBeVisible({timeout:25000})
  await expect(answer.getByText('任务回执',{exact:true})).toBeVisible()
  expect(calls.slice(beforeReload.length)).toEqual(['assistant_router_search','assistant_router_propose'])
  expect(audit('SELECT revision,control_revision FROM tasks')).toEqual([{revision:1,control_revision:1}])
  await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
  await answer.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('query.png'),animations:'disabled'})
  await pickTask()
  await page.locator('.cluskit-composer input[type=file]').setInputFiles({name:'补充记录.log',mimeType:'text/plain',buffer:Buffer.from('补充记录日志')})
  await send('补充一条本地记录','补充材料已保存。')
  expect(calls.length).toBe(beforeReload.length+2)
  expect(audit('SELECT count(*) n FROM task_runs')).toEqual([{n:2}])
  expect(audit("SELECT count(*) n FROM assistant_inputs WHERE admission_state='assigned'")).toEqual([{n:1}])
  await header.getByRole('button',{name:/More actions|更多操作/}).click()
  await page.getByText('跳至「设置 → Cluskit 运维」',{exact:true}).click()
  await expect(page.getByTestId('cluskit-policy-settings')).toBeVisible()
  expect(faults).toEqual([])
 }catch(error){
  if(host)await info.attach('host log',{body:host.logs().slice(-5000)})
  await info.attach('fixture',{body:JSON.stringify({calls,faults})})
  throw error
 }finally{
  release()
  await host?.close()
  if(peer.listening){const done=new Promise<void>(resolve=>peer.close(()=>resolve()));peer.closeAllConnections();await done}
  await profile.close()
 }
})
