import {test,expect} from '@playwright/test'
import {createServer} from 'node:http'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openSessionTask,openWithAuth,privateProfile,startHost} from './m9-support.ts'

for(const requestRework of [false,true])test(requestRework?'owner explicitly returns a report for read-only rework and accepts only the new result in the actual Web UI':'owner answers a scoped Worker question and explicitly accepts its report through the actual Web UI',async({page,context},info)=>{
 const profile=await privateProfile(),model='browser-runtime-fixture',provider='runtime-browser',credential='local-browser-proof-only'
 const posts:{role:'router'|'worker';tools:string[]}[]=[],faults:string[]=[]
 const contentText=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(block=>typeof block?.text==='string'?block.text:'').join(''):''
 let active=0,peak=0
 let expectedRework:{reportId:string;reportSha256:string;reason:string}|undefined
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+credential){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   const tools=(body.tools??[]).map((tool:any)=>tool.function?.name??tool.name)
   const worker=tools.includes('assistant_worker_context')
   const messages=body.messages as {role:string;content:unknown}[]
   const title=JSON.stringify(messages).includes('Generate the session title from this JSON array of human messages:')
   if(!title){posts.push({role:worker?'worker':'router',tools});active++;peak=Math.max(peak,active)}
   let delta:object,finish:string
   if(title){delta={role:'assistant',content:'浏览器任务'};finish='stop'}
   else if(!worker){
    const input=messages.flatMap(message=>{
     if(message.role!=='user')return []
     try{const parsed=JSON.parse(contentText(message.content));return Array.isArray(parsed.inputs)?parsed.inputs:[]}catch{return []}
    })
    if(!input.length)throw Error('Router fixture did not receive frozen inputs')
    const args={decisions:input.map((item:any)=>({inputId:item.inputId,intents:[{kind:'accept',quote:item.content,title:'浏览器只读报告',reply:'已登记，等待独立执行。'}]}))}
    delta={role:'assistant',tool_calls:[{index:0,id:'router-propose-'+posts.length,type:'function',function:{name:'assistant_router_propose',arguments:JSON.stringify(args)}}]};finish='tool_calls'
   }else{
    const toolResults=messages.some(message=>message.role==='tool')
    const answered=messages.some(message=>message.role==='user'&&contentText(message.content).includes('浏览器报告'))
    const name=!toolResults?'assistant_worker_context':answered?'assistant_worker_report':'assistant_worker_question'
    const revised=expectedRework&&messages.some(m=>{
     if(m.role!=='user')return false
     const content=contentText(m.content)
     return content.includes('"purpose":"readonly_worker"')&&content.includes('"ownerRework":'+JSON.stringify(expectedRework))
    })
    const args=!toolResults?{}:answered?{requestKey:'ready',kind:'ready',summary:revised?'修订报告：1 + 2 + 3 = 6。':'浏览器报告：已核对给定清单，三项数据之和为 6。'}:{requestKey:'need-title',prompt:'报告使用什么标题？'}
    delta={role:'assistant',tool_calls:[{index:0,id:'fixture-'+posts.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]};finish='tool_calls'
   }
   const base={id:'p2-browser-'+posts.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:32,completion_tokens:16,total_tokens:48}})+'\n\n')
   res.end('data: [DONE]\n\n')
   if(!title)active--
  }catch(error){faults.push(error instanceof Error?error.message:'fixture failure');res.destroy(error instanceof Error?error:Error('fixture failure'))}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=server.address();if(!address||typeof address==='string')throw Error('Loopback fixture unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{
   [provider]:{displayName:'Runtime browser fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'CLUSKIT_P2_BROWSER_PROOF',
    models:[{id:model,name:'Runtime browser fixture',contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_P2_BROWSER_PROOF:credential})
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  const input=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(input).toBeVisible({timeout:20000})
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',assistantIdentity(profile.home)!)
  await expect(input).toBeEditable()
  const composer=page.locator('.cluskit-composer')
  const sessionId=assistantIdentity(profile.home)!
  const rpc=async(method:string,request:object)=>{
   const response=await page.request.post(host!.origin+'/api/cluskit.ui/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/'+method,payload:{args:{request}}}})
   const envelope=await response.json();expect(envelope.result?.ok).toBe(true);return envelope.result.value
  }
  const settings=await rpc('runtimeSettings',{sessionId})
  await rpc('configureRuntime',{sessionId,requestKey:'browser-one-slot',expectedRevision:settings.revision,modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  const policy=await rpc('policySettings',{})
  const route={provider,model}
  await rpc('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  await input.fill('只核对给定清单 [1,2,3]，先询问报告标题，收到答案后生成只读报告。')
  await composer.getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  // Open the pending task only after the worker's question reaches the native session panel.
  const toggle=page.locator('button[data-session-panel-toggle]')
  await expect(toggle).toHaveAccessibleName(/任务 1/u,{timeout:25000})
  await openSessionTask(page,'浏览器只读报告',25000)
  const task=page.getByTestId('cluskit-runtime-task')
  await expect(task.getByText('报告使用什么标题？',{exact:true})).toBeVisible({timeout:25000})
  const progress=task.getByRole('list',{name:/任务进程记录/u})
  await task.getByRole('button',{name:'任务进程',exact:true}).click()
  await expect(progress).toContainText('首次执行')
  await page.screenshot({path:info.outputPath('worker-question.png'),animations:'disabled'})
  await task.getByRole('textbox',{name:'补充信息',exact:true}).fill('浏览器报告')
  await task.getByRole('button',{name:'提交答复',exact:true}).click()
  await expect(task.getByText('浏览器报告：已核对给定清单，三项数据之和为 6。',{exact:true})).toBeVisible({timeout:25000})
  const before=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{
   expect(before.prepare('SELECT status FROM tasks').all()).toEqual([{status:'waiting_user'}])
   expect(before.prepare('SELECT count(*) n FROM task_acceptances').get()!.n).toBe(0)
  }finally{before.close()}
  await page.screenshot({path:info.outputPath('worker-ready.png'),animations:'disabled'})
  if(requestRework){
   const read=()=>{const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
    try{return db.prepare("SELECT result_id,body_hash FROM run_results WHERE kind='ready' ORDER BY rowid DESC").all()}finally{db.close()}}
   const first=read()[0]!
   const reject=task.getByRole('button',{name:'驳回返工',exact:true})
   await reject.click()
   const dialog=page.getByRole('dialog',{name:'驳回报告并返工'})
   await expect(dialog).toBeVisible()
   await dialog.getByRole('button',{name:'技术与审计详情（修订、报告编号与校验值）',exact:true}).click()
   await expect(dialog).toContainText(String(first.result_id))
   await expect(dialog).toContainText(String(first.body_hash))
   const submit=dialog.getByRole('button',{name:'确认返工',exact:true}),why=dialog.getByRole('textbox',{name:'返工要求'})
   await why.fill('   ');await expect(submit).toBeDisabled()
   await why.fill('报'.repeat(683));await expect(submit).toBeDisabled()
   await dialog.getByRole('button',{name:'取消',exact:true}).click()
   await expect(dialog).toHaveCount(0);expect(read()).toEqual([first])
   expectedRework={reportId:String(first.result_id),reportSha256:String(first.body_hash),reason:'请逐项列出原数'}
   await reject.click();await why.fill(expectedRework.reason)
   await expect(submit).toBeEnabled()
   await page.setViewportSize({width:390,height:730})
   await expect(dialog).toBeVisible()
   expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
   await page.screenshot({path:info.outputPath('rework-review-mobile.png'),animations:'disabled'})
   await page.setViewportSize({width:1280,height:820})
   await submit.evaluate(element=>{(element as HTMLButtonElement).click();(element as HTMLButtonElement).click()})
   await expect(task.getByText('修订报告：1 + 2 + 3 = 6。',{exact:true})).toBeVisible({timeout:25000})
   await expect(task.getByText(/已驳回原报告，返工已入队/u)).toBeVisible()
   expect(read()).toHaveLength(2)
   const rework=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
   try{
    const rows=rework.prepare("SELECT result_json FROM action_owner_receipts WHERE kind='runtime_report_reject_v1'").all()
    expect(rows).toHaveLength(1)
    const receipt=JSON.parse(String(rows[0]!.result_json))
    expect(receipt).toMatchObject({...expectedRework,state:'rework_queued',sessionId})
    const reworkBox=task.locator('.cluskit-business-card').filter({hasText:'已驳回原报告，返工已入队'})
    await expect(reworkBox).toBeVisible()
    await reworkBox.getByRole('button',{name:'技术与审计详情（报告与返工编号）',exact:true}).click()
    await expect(reworkBox).toContainText(expectedRework.reportId)
    await expect(reworkBox).toContainText(receipt.successorRunId)
    expect(rework.prepare("SELECT run_id FROM task_runs WHERE cause_kind='owner_rework'").all()).toEqual([{run_id:receipt.successorRunId}])
   }finally{rework.close()}
   const detailsPane=page.locator('[data-sidebar-right-session]')
   await detailsPane.getByRole('button',{name:'技术信息与历史审计',exact:true}).click()
   await detailsPane.getByRole('button',{name:/历史运行报告（2 条）/u}).click()
   await expect(detailsPane.getByText(/浏览器报告：已核对给定清单，三项数据之和为 6。/)).toBeVisible()
   await expect(task.getByRole('button',{name:'验收这份报告',exact:true})).toHaveCount(1)
   await page.screenshot({path:info.outputPath('rework-revised.png'),animations:'disabled'})
  }
  await task.getByRole('button',{name:'验收这份报告',exact:true}).click()
  const detailsPane=page.locator('[data-sidebar-right-session]')
  await expect(detailsPane.getByText('已验收',{exact:true}).first()).toBeVisible({timeout:15000})
  await expect(progress).toContainText('验收通过')
  await expect(progress).toContainText('报告')
  if(requestRework){await expect(progress).toContainText('已驳回');await expect(progress).toContainText('报告返工')}
  await page.screenshot({path:info.outputPath('progress-complete.png')})
  const final=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{
   expect(final.prepare('SELECT status,session_id FROM tasks').all()).toEqual([{status:'completed',session_id:sessionId}])
   expect(final.prepare('SELECT count(*) n FROM task_runs').get()!.n).toBe(requestRework?3:2)
   expect(final.prepare("SELECT count(*) n FROM run_assignments WHERE execution_session_id<>? AND state='ended'").get(sessionId)!.n).toBe(requestRework?3:2)
   if(requestRework){
    await expect(task.getByRole('button',{name:'驳回返工'})).toHaveCount(0)
    expect(final.prepare('SELECT decision,verified_output_sha256 FROM task_acceptances ORDER BY rowid').all()).toEqual(
     final.prepare("SELECT body_hash FROM run_results WHERE kind='ready' ORDER BY rowid").all().map((row,i)=>({decision:i?'accepted':'rejected',verified_output_sha256:row.body_hash})))
    expect(final.prepare('SELECT count(*) n FROM publications').get()!.n).toBe(0)
    expect(final.prepare('SELECT count(*) n FROM ops_operations').get()!.n).toBe(0)
   }
   expect(final.prepare("SELECT count(*) n FROM run_questions WHERE state='answered'").get()!.n).toBe(1)
   expect(final.prepare('SELECT count(*) n FROM run_model_charges').get()!.n).toBe(posts.filter(post=>post.role==='worker').length)
  }finally{final.close()}
  const details=page.locator('[data-sidebar-right-session]')
  if(!requestRework)await details.getByRole('button',{name:'技术信息与历史审计',exact:true}).click()
  await details.getByRole('button',{name:/^回执与产出文件/u}).click()
  const decisions=details.getByRole('listitem').filter({hasText:'验收记录'})
  await expect(decisions.filter({hasText:'已验收'})).toHaveCount(1)
  await expect(decisions.filter({hasText:'已受理'})).toHaveCount(0)
  if(requestRework)await expect(decisions.filter({hasText:'已驳回'})).toHaveCount(1)
  await page.screenshot({path:info.outputPath('actual-acceptance.png')})
  expect(peak).toBe(1);expect(faults).toEqual([])
 }catch(error){if(host)await info.attach('host log',{body:host.logs().slice(-8000)});await info.attach('fixture state',{body:JSON.stringify({posts,faults})});throw error}
 finally{
  await host?.close()
  if(server.listening){const done=new Promise<void>(resolve=>server.close(()=>resolve()));server.closeAllConnections();await done}
  await profile.close()
 }
})
