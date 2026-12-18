import {test,expect,type Route} from '@playwright/test'
import {createServer} from 'node:http'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'

test('owner reconciles an interrupted Router request and explicitly retries once through the actual timeline',async({page,context},info)=>{
 const profile=await privateProfile(),provider='router-recovery',model='local-router-fixture',credential='local-router-proof'
 const calls:{model:string;tools:string[]}[]=[],faults:string[]=[]
 const text=(v:unknown):string=>typeof v==='string'?v:Array.isArray(v)?v.map(b=>typeof b?.text==='string'?b.text:'').join(''):''
 const peer=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404).end();return}
   const bytes:Buffer[]=[];for await(const b of req)bytes.push(Buffer.from(b))
   const body=JSON.parse(Buffer.concat(bytes).toString('utf8')),tools=(body.tools??[]).map((t:any)=>t.function?.name??t.name)
   if(!tools.includes('assistant_router_propose'))throw Error('unexpected non-Router request')
   calls.push({model:body.model,tools})
   const base={id:'router-proof-'+calls.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   if(calls.length===1){
    res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{role:'assistant',content:'尚未提交的片段'},finish_reason:null}]})+'\n\n',()=>res.destroy())
    return
   }
   const current=[...body.messages].reverse().flatMap((m:any)=>{
    if(m.role!=='user')return []
    try{const q=JSON.parse(text(m.content));return Array.isArray(q.inputs)?[q]:[]}catch{return []}
   })[0]
   if(!current)throw Error('fixed batch missing from actual HTTP request')
   const args={decisions:current.inputs.map((i:any)=>({inputId:i.inputId,intents:[{kind:'reply',quote:i.content,reply:'已记录这条问候，没有建立任务。'}]}))}
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'proposal-2',type:'function',function:{name:'assistant_router_propose',arguments:JSON.stringify(args)}}]},finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:'tool_calls'}],usage:{prompt_tokens:40,completion_tokens:20,total_tokens:60}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:'fixture failure');res.destroy()}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const audit=<T,>(read:(db:DatabaseSync)=>T)=>{
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{return read(db)}finally{db.close()}
 }
 try{
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=peer.address();if(!address||typeof address==='string')throw Error('fixture unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{
   displayName:'Router recovery fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'CLUSKIT_ROUTER_RECOVERY_PROOF',models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_ROUTER_RECOVERY_PROOF:credential})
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
   const r=await page.request.post(host!.origin+'/api/cluskit.ui/'+method,{headers:{origin:host!.origin},data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/'+method,payload:{args:{request}}}})
   const q=await r.json();expect(q.result?.ok).toBe(true);return q.result.value
  }
  const policy=await rpc('policySettings',{}),route={provider,model}
  await rpc('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  await input.fill('你好，仅记录这条问候，不创建任务。')
  await composer.getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
  const summary=page.locator('[data-chat-flow-kind="user"] [data-cluskit-message-status]').filter({hasText:'发送中断，未自动重试'})
  await expect(summary).toBeVisible({timeout:35000})
  await expect(summary.getByRole('button',{name:'查看发送记录',exact:true})).toBeVisible()
  await expect(page.locator('.cluskit-composer [data-cluskit-message-status]')).toHaveCount(0)
  await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
  await expect(page.getByText('尚未提交的片段')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('interrupted.png'),animations:'disabled'})
  await expect(page.getByRole('button',{name:/结束第 .* 次中断请求|重试所选消息/u})).toHaveCount(0)
  const openDetails=summary.getByRole('button',{name:'查看发送记录',exact:true})
  const decisions:string[]=[]
  page.on('request',request=>{
   const path=new URL(request.url()).pathname
   if(path==='/api/cluskit.ui/resolveRouterAttempt'||path==='/api/cluskit.ui/retryAssistant')decisions.push(path)
  })
  await openDetails.click()
  const recoveryPane=page.locator('[data-cluskit-panel-session] [data-cluskit-dock-tab="cluskit-router-recovery"]')
  await expect(recoveryPane).toHaveAccessibleName('消息处理记录')
  await expect(recoveryPane).toBeFocused()
  const end=recoveryPane.getByRole('button',{name:'结束第 1 次中断请求',exact:true})
  await expect(end).toBeVisible({timeout:35000})
  // Leaving the right pane is navigation only, not an owner decision.
  await page.keyboard.press('Tab')
  await expect(end).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(recoveryPane).toBeHidden()
  await expect(openDetails).toBeFocused()
  // The list and the detail pane have one status reader each. A slow
  // response must survive unrelated refreshes of the main task projection.
  const timeline='**/api/cluskit.ui/assistantTimeline'
  let reads=0,release!:()=>void
  const barrier=new Promise<void>(resolve=>{release=resolve})
  const delay=async(route:Route)=>{
   reads++
   await barrier
   await route.continue().catch(()=>{})
  }
  await page.route(timeline,delay)
  try{
   await page.keyboard.press('Enter')
   await expect(recoveryPane).toBeFocused()
   await expect.poll(()=>reads).toBeGreaterThan(0)
   for(let cycle=0;cycle<2;cycle++){
    const update=await page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/state')
    expect((await update.json()).result?.ok).toBe(true)
   }
   expect(reads).toBeLessThanOrEqual(2)
  }finally{release();await page.unroute(timeline,delay)}
  await expect(end).toBeVisible()
  expect(decisions).toEqual([])
  expect(calls).toHaveLength(1)
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n))).toBe(0)
  const unknown=audit(db=>db.prepare('SELECT batch_id,attempt_id FROM assistant_route_batches').get())!
  const [resolved]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/resolveRouterAttempt'),end.click()])
  expect((await resolved.json()).result?.ok).toBe(true)
  await expect(page.getByRole('status').filter({hasText:'已结束这次请求'})).toBeVisible()
  await expect(end).toHaveCount(0)
  expect(calls).toHaveLength(1)
  await recoveryPane.getByRole('button',{name:'重试所选消息',exact:true}).click()
  await expect(page.getByText('已记录这条问候，没有建立任务。',{exact:true})).toBeVisible({timeout:25000})
  expect(calls).toHaveLength(2)
  await expect(page.locator('[data-cluskit-message-status]')).toHaveCount(0,{timeout:10000})
  await expect(page.locator('[data-chat-flow-kind="user"]').getByText('你好，仅记录这条问候，不创建任务。',{exact:true})).toHaveCount(1)
  expect(audit(db=>db.prepare('SELECT source_session_id,count(*) n FROM router_epochs GROUP BY source_session_id').all())).toEqual([{source_session_id:sessionId,n:2}])
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM tasks').get()!.n))).toBe(0)
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM assistant_inputs WHERE parent_input_id IS NULL').get()!.n))).toBe(1)
  expect(audit(db=>db.prepare('SELECT resolved_at FROM router_indeterminate_batches WHERE batch_id=?').get(unknown.batch_id as string)!.resolved_at)).not.toBeNull()
  expect(audit(db=>Number(db.prepare('SELECT count(*) n FROM router_model_charges').get()!.n))).toBe(2)
  await page.screenshot({path:info.outputPath('router-reconciled.png'),animations:'disabled'})
  await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.getByText('已记录这条问候，没有建立任务。',{exact:true})).toBeVisible()
  expect(calls).toHaveLength(2);expect(faults).toEqual([])
  expect(decisions).toEqual(['/api/cluskit.ui/resolveRouterAttempt','/api/cluskit.ui/retryAssistant'])
 }catch(error){if(host)await info.attach('host log',{body:host.logs().slice(-10000)});await info.attach('fixture calls',{body:JSON.stringify({calls,faults})});throw error}
 finally{await host?.close();if(peer.listening){const done=new Promise<void>(resolve=>peer.close(()=>resolve()));peer.closeAllConnections();await done}await profile.close()}
})
