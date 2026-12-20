import {expect,test as base,type Page} from '@playwright/test'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {mkdir,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,nativeComposer,newNativeSession,openSessionActivities,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {invoke} from './m10-support.ts'
import {captureChat,streamEvidenceDir,streamSource} from './assistant-stream-source.ts'

const request='帮我同时检查 205 和 206，分别告诉我结果。'
const accepted='我会分别汇报两台节点的巡检结果。'
const first='你好！',last='有什么想了解的？'
const assignments=['整理甲组资料','整理乙组资料'],pair=assignments.join('，')
const provider='paused-loopback',model='stream-qa',key='local-fixture'
const ordinaryInput='请给出普通会话的测试回执。',ordinaryReply='这是普通会话的本地回执。'
const hidden=/PRIVATE_TRANSITION|PRIVATE_REASONING|PRIVATE_TOOL_ID|assistant_router_propose|PUBLIC_REPLY|querySnapshotId|"decisions"/u

// A stopped HTTP response, not a timer. Until the browser releases a gate,
// the adapter has not received the rest of the completion or finish_reason.
async function pausedModel(home:string,sameTitle:boolean){
 const workers=new Map<string,(ctrl:object|{chunks:(send:(delta:object,finishReason?:string|null)=>void)=>Promise<void>})=>void>()
 const gates=new Map<string,{promise:Promise<void>;resolve:()=>void}>()
 for(const k of ['workerStarted','header','router','worker','你好','mixed','并发问题一']){
  let resolve!:()=>void
  const promise=new Promise<void>(done=>{resolve=done})
  gates.set(k,{promise,resolve})
 }
 const calls:string[]=[],faults:string[]=[]
 const server=createServer(async(req,res)=>{
  try{
   if(req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer '+key){res.writeHead(404).end();return}
   const data:Buffer[]=[]
   for await(const b of req)data.push(Buffer.from(b))
   const body=JSON.parse(Buffer.concat(data).toString())
   const base={id:randomUUID(),object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'content-type':'text/event-stream'})
   function send(delta:object,finish_reason:string|null=null){
    res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}],
     ...finish_reason?{usage:{prompt_tokens:48,completion_tokens:16,total_tokens:64}}:{}})+'\n\n')
   }
   let finish='stop'
   const users=body.messages.flatMap((m:any)=>{
    if(m.role!=='user')return []
    try{return [JSON.parse(typeof m.content==='string'?m.content:m.content.map((b:any)=>b.text??'').join(''))]}catch{return []}
   })
   if(body.tools?.some((tool:any)=>tool.function?.name==='assistant_worker_report')){
    const task=users.findLast((u:any)=>u.purpose==='readonly_worker').requirements
    if(!assignments.includes(task))throw Error('unexpected worker assignment: '+task)
    const ctrl=await new Promise<object|{chunks:(send:(delta:object,finishReason?:string|null)=>void)=>Promise<void>}>(done=>workers.set(task,done))
    if('chunks' in ctrl&&typeof ctrl.chunks==='function'){
     await ctrl.chunks(send)
    }else{
     send({role:'assistant',tool_calls:[{index:0,id:randomUUID(),type:'function',function:{name:'assistant_worker_report',arguments:JSON.stringify(ctrl)}}]})
    }
    finish='tool_calls'
   }else if(body.tools?.some((tool:any)=>tool.function?.name==='assistant_router_propose')){
    const {inputId,content}=users.findLast((u:any)=>u.inputs).inputs[0]
    calls.push(content)
    send({role:'assistant',reasoning_content:'PRIVATE_REASONING'})
    if(content==='你好'){
     send({content:'PUBLIC_REPLY'})
     await gates.get('header')!.promise
     send({content:'\n'+first})
     await gates.get('你好')!.promise
     send({content:last})
    }else if(content==='并发问题一'||content==='并发问题二'){
     if(content==='并发问题一'){
      send({content:'PRIVATE_TRANSITION'})
      await gates.get('router')!.promise
     }
     const args={decisions:[{inputId,intents:[{kind:'chat',quote:content}]}]}
     send({tool_calls:[{index:0,id:randomUUID(),type:'function',function:{name:'assistant_router_propose',arguments:JSON.stringify(args)}}]})
     finish='tool_calls'
    }else{
     const args=content==='继续核对乙组'?{reply:'收到。'}:content===request?{reply:accepted}:content===pair?{decisions:[{inputId,intents:assignments.map(quote=>({kind:'accept',quote,title:sameTitle?'同名核对':quote}))}]}:{decisions:[{inputId,intents:[
      {kind:'reply',quote:'说明用途',reply:'可以协助查阅资料。'},
      {kind:'clarify',quote:'再查设备',reply:'请提供设备编号。'},
     ]}]}
     const json=JSON.stringify(args)
     send({tool_calls:[{index:0,id:'PRIVATE_TOOL_ID',type:'function',function:{name:'assistant_router_propose',arguments:json.slice(0,-3)}}]})
     if(content!==request&&content!==pair&&content!=='继续核对乙组')await gates.get('mixed')!.promise
     send({tool_calls:[{index:0,function:{arguments:json.slice(-3)}}]})
     finish='tool_calls'
    }
   }else{
    const text=JSON.stringify(body.messages)
    const isChatWorker=!body.tools?.length&&body.messages.at(-1)?.role==='user'&&/并发问题[一二]/u.test(JSON.stringify(body.messages.at(-1).content))
    if(isChatWorker){
     const last=body.messages.at(-1)?.content
     const raw=typeof last==='string'?last:Array.isArray(last)?last.map((b:any)=>b.text??'').join(''):''
     const current=(()=>{try{return String(JSON.parse(raw).currentQuestion??raw)}catch{return raw}})()
     if(current.includes('并发问题一')){
      send({role:'assistant',reasoning_content:'PRIVATE_REASONING'})
      send({content:'<thi'})
      send({content:'nk>PRIVATE_REASONING</thi'})
      gates.get('workerStarted')?.resolve()
      await gates.get('worker')!.promise
      send({content:'nk>### 分支一进度\n\n第一行：**正常**'})
      await gates.get('并发问题一')!.promise
      send({content:'\n\n分支一结束。'})
     }else if(current.includes('并发问题二')){
      send({role:'assistant',content:'### 分支二结果\n\n```text\nok\n```'})
     }else{
      send({role:'assistant',content:'收到问题。'})
     }
    }else{
     if(text.includes(request)||text.includes('切换期间增量'))throw Error('assistant leaked into ordinary session')
     const answer=text.includes('请给出长示例。')?'普通消息。\n\n'.repeat(40)+ordinaryReply:ordinaryReply
     send({role:'assistant',content:text.includes(ordinaryInput)&&!text.includes('Generate the session title')?answer:'本地会话'})
    }
   }
   send({},finish)
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(String(error));res.destroy()}
 })
 await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
 const addr=server.address()
 if(!addr||typeof addr==='string')throw Error('missing model listener')
 await writeFile(join(home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{
  [provider]:{displayName:'Isolated streams',api:'openai-completions',baseURL:'http://127.0.0.1:'+addr.port+'/v1',apiKeyEnv:'CLUSKIT_STREAM_MODEL',
   models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
 }}}]),{flag:'wx',mode:0o600})
 return {calls,faults,workerStarted:gates.get('workerStarted')!.promise,async report(task:string,body:object){
  await expect.poll(()=>workers.has(task),{message:'waiting for '+task,timeout:15000}).toBe(true)
  const resume=workers.get(task)!
  workers.delete(task)
  resume(body)
 },async startWorkerStream(task:string,initialArgs:string){
  await expect.poll(()=>workers.has(task),{message:'waiting for '+task,timeout:15000}).toBe(true)
  const resume=workers.get(task)!
  workers.delete(task)
  let sendRef!:(delta:object,finishReason?:string|null)=>void
  let finishStream!:()=>void
  const ready=new Promise<void>(resolve=>{
   resume({chunks:async(sendFn)=>{
    sendRef=sendFn
    sendFn({role:'assistant',tool_calls:[{index:0,id:randomUUID(),type:'function',function:{name:'assistant_worker_report',arguments:initialArgs}}]})
    resolve()
    await new Promise<void>(done=>{finishStream=done})
   }})
  })
  await ready
  return {
   push:(chunk:string)=>sendRef({tool_calls:[{index:0,function:{arguments:chunk}}]}),
   finish:(tailChunk:string)=>{sendRef({tool_calls:[{index:0,function:{arguments:tailChunk}}]});finishStream()},
  }
 },release:()=>gates.get('你好')!.resolve(),releaseKey:(k:string)=>gates.get(k)?.resolve(),propose:()=>gates.get('mixed')!.resolve(),async close(){
  for(const g of gates.values())g.resolve()
  for(const resume of workers.values())resume({requestKey:'teardown',kind:'failed',summary:'测试中断'})
  const done=new Promise<void>(resolve=>server.close(()=>resolve()))
  server.closeAllConnections()
  await done
 }}
}

async function enter(page:Page){
 await page.getByTestId('cluskit-assistant-entry').click()
 await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeEditable({timeout:20000})
}
async function send(page:Page,text:string){
 await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(text)
 await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
 await expect(page.locator('[data-chat-flow-kind="user"]').getByText(text,{exact:true})).toBeVisible()
}
const bubble=(p:Page,id:string)=>p.locator('.cluskit-bubble[data-message-id="'+id+'"]')
const test=base.extend<{synthetic:boolean;sameTitle:boolean;app:{
 peer:Awaited<ReturnType<typeof pausedModel>>;source:ReturnType<typeof streamSource>;sessionId:string
 rows:()=>Record<string,unknown>[]
}}>({
 synthetic:false,sameTitle:false,
 app:async({page,context,synthetic,sameTitle},use,info)=>{
  const profile=await privateProfile(),source=streamSource(profile.home)
  let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof pausedModel>>|undefined
  try{
   peer=await pausedModel(profile.home,sameTitle)
   host=await startHost(profile,{...synthetic?source.env:{},CLUSKIT_STREAM_MODEL:key})
   await openWithAuth(page,context,host,true)
   await enter(page)
   const policy=await invoke<{revision:number}>(page,'cluskit.ui/policySettings',{}),route={provider,model}
   await invoke(page,'cluskit.ui/savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
   const rows=()=>{
    const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
    try{return db.prepare("SELECT message_id,content,projected_at FROM assistant_projection_outbox WHERE kind='reply' ORDER BY rowid").all()}finally{db.close()}
   }
   await use({peer,source,rows,sessionId:assistantIdentity(profile.home)!})
   expect(peer.faults).toEqual([])
  }finally{
   if(info.status!==info.expectedStatus){
    if(host)await info.attach('host',{body:host.logs().slice(-4000)})
    if(peer)await info.attach('model',{body:JSON.stringify({calls:peer.calls,faults:peer.faults})})
    await page.screenshot({path:info.outputPath('failure.png')}).catch(()=>{})
   }
   await page.goto('about:blank').catch(()=>{})
   await peer?.close()
   await host?.close()
   await profile.close()
  }
 },
})

test('public model delta precedes finish, while reasoning and partial mixed proposals stay private',async({page,app})=>{
 const {peer,rows,sessionId}=app
 const wire:Promise<string>[]=[],previews:string[]=[]
 page.on('response',r=>{
  const path=new URL(r.url()).pathname
  if(path.startsWith('/api/cluskit.ui/'))wire.push(r.text().then(body=>{
   if(path.endsWith('/assistantStreams'))previews.push(body)
   return body
  }).catch(()=>''))
 })
 await send(page,'你好')
 await expect.poll(()=>peer.calls).toEqual(['你好'])
 const thinking=page.locator('[data-reply-phase=thinking]')
 await expect(thinking).toContainText('思考中…',{timeout:15000})
 await expect(page.locator('.cluskit-bubble')).toHaveCount(0)
 expect(rows()).toEqual([])
 peer.releaseKey('header')
 await expect.poll(()=>previews.join('')).toContain(first)
 expect(previews.join('')).not.toMatch(hidden)
 const live=page.locator('.cluskit-bubble[data-status="streaming"]')
 await expect(live).toContainText(first,{timeout:15000})
 await expect(page.locator('[data-reply-phase=responding]')).toContainText('正在回复…')
 await expect(live).not.toContainText(last)
 expect(rows()).toEqual([])
 const messageId=(await live.getAttribute('data-message-id'))!
 const snapshot=()=>invoke<{streams:{messageId:string;text:string;phase?:string}[]}>(page,'cluskit.ui/assistantStreams',{sessionId})
 expect((await snapshot()).streams).toMatchObject([{messageId,text:first,phase:'responding'}])
 await captureChat(page,'first')
 peer.release()
 const reply=bubble(page,messageId)
 await expect(reply).toHaveAttribute('data-status','settled',{timeout:15000})
 await expect(reply).toContainText(first+last)
 await expect.poll(rows).toEqual([{message_id:messageId,content:first+last,projected_at:expect.any(Number)}])
 await send(page,'说明用途，再查设备')
 await expect.poll(()=>peer.calls).toEqual(['你好','说明用途，再查设备'])
 await expect(page.locator('[data-reply-phase=thinking]')).toBeVisible()
 expect((await snapshot()).streams.every(s=>s.messageId===messageId||(!s.text&&s.phase==='thinking'))).toBe(true)
 await expect(page.locator('body')).not.toContainText(/可以协助查阅资料|请提供设备编号/)
 peer.propose()
 for(const t of ['可以协助查阅资料。','请提供设备编号。'])await expect(page.getByText(t,{exact:true})).toBeVisible({timeout:15000})
 await expect(page.locator('body')).not.toContainText(hidden)
 await page.reload()
 await enter(page)
 await expect(reply).toHaveCount(1)
 await expect(page.getByText(first+last,{exact:true})).toHaveCount(1)
 await expect(live).toHaveCount(0)
 expect(peer.calls).toHaveLength(2)
 await page.goto('about:blank')
 const transport=(await Promise.all(wire)).join('\n')
 expect(transport).toContain(first)
 expect(transport).not.toMatch(hidden)
})

async function checkWidth(page:Page){
 const aligned=async()=>{
  const flow=(await page.locator('[data-chat-flow]').boundingBox())!,composer=(await page.locator('.cluskit-composer [data-composer-card]').boundingBox())!
  expect(flow.x-composer.x).toBeCloseTo(16,0)
  expect(composer.width-flow.width).toBeCloseTo(32,0)
  return flow.width
 }
 const width=await aligned()
 const grip=(await page.locator('[data-width-handle="right"]').boundingBox())!
 const x=grip.x+grip.width/2,y=grip.y+120
 await page.mouse.move(x,y)
 await page.mouse.down()
 await page.mouse.move(x-40,y,{steps:8})
 await page.mouse.up()
 await expect.poll(aligned).toBeLessThan(width)
}

const simulated=test.extend({synthetic:true})
for(const order of ['AB','BA'])simulated('independent paused producers, completion order '+order,async({page,app})=>{
 const {source,rows}=app
 await send(page,request)
 await expect(page.getByText(accepted,{exact:true})).toBeVisible({timeout:15000})
 const a='节点 205',b='节点 206'
 const idA=await source.append(a,'CPU 使用率为 18%，内存使用率为 42%。')
 const A=bubble(page,idA)
 await expect(A).toContainText('18%')
 const idB=await source.append(b,'根分区使用率已达 92%，仅剩 8 GB。')
 const B=bubble(page,idB)
 await expect(B).toContainText('92%')
 await source.append(a,'  \n根分区使用率为 46%，剩余空间')
 await expect(A).toContainText('46%')
 await source.append(b,'  \n日志目录 /var/log 占用 36 GB，')
 await expect(B).toContainText('36 GB')
 const ids=()=>page.locator('.cluskit-bubble').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-message-id')).slice(-2))
 await expect.poll(ids).toEqual([idA,idB])
 await expect(page.locator('.cluskit-bubble[data-status="streaming"]')).toHaveCount(2)
 await expect(page.locator('[data-cluskit-message-status]')).toHaveCount(0)
 if(order==='AB')await captureChat(page,'both')
 const finishA=async()=>{
  await source.append(a,'充足，各项指标正常。')
  await source.finish(a)
  await expect(A).toHaveAttribute('data-status','settled')
  await expect(A).toContainText('各项指标正常')
 }
 const finishB=async()=>{
  await source.append(b,'其中应用日志占用最多。建议优先检查日志轮转配置。')
  await source.finish(b)
  await expect(B).toHaveAttribute('data-status','settled')
  await expect(B).toContainText('日志轮转配置')
 }
 if(order==='AB'){
  await finishA()
  await expect(B).toHaveAttribute('data-status','streaming')
  await captureChat(page,'one')
  await finishB()
 }else{
  await finishB()
  await expect(A).toHaveAttribute('data-status','streaming')
  await expect.poll(ids).toEqual([idA,idB])
  await captureChat(page,'reverse')
  await finishA()
 }
 await expect.poll(ids).toEqual([idA,idB])
 await source.finish(a)
 await source.append(a,'迟到片段')
 await source.cancel(b)
 expect(rows()).toHaveLength(3)
 await expect(A).not.toContainText(/迟到片段|日志轮转/)
 await expect(B).not.toContainText('各项指标正常')
 if(order==='AB'){
  const summary=await source.append('','两台节点已检查完毕，只有 206 的磁盘空间需要关注。')
  await source.finish('')
  await expect(bubble(page,summary)).toHaveAttribute('data-status','settled')
  await captureChat(page,'done')
  await checkWidth(page)
  // Independent, identical content is neither a duplicate nor a continuation.
  const repeated='同一段正文。'
  for(const label of ['同名测试甲','同名测试乙']){
   await source.append(label,repeated)
   await source.finish(label)
  }
  await expect(page.locator('.cluskit-bubble').filter({hasText:repeated})).toHaveCount(2)
 }
 await page.reload()
 await enter(page)
 await expect(A).toHaveCount(1)
 await expect(B).toHaveCount(1)
 if(order==='BA')await expect.poll(ids).toEqual([idA,idB])
 await expect(page.locator('.cluskit-bubble[data-status="streaming"]')).toHaveCount(0)
})

simulated('stopped and late updates, reconnect, ordinary session, narrow dark Markdown',async({page,app})=>{
 const s=app.source
 await send(page,request)
 await expect(page.getByText(accepted,{exact:true})).toBeVisible({timeout:15000})
 const idA=await s.append('A','任务 A 的临时内容。'),idB=await s.append('B','任务 B 的文档。')
 const A=bubble(page,idA),B=bubble(page,idB)
 await expect(A).toBeVisible()
 await expect(B).toBeVisible()
 await s.cancel('A')
 await s.append('A','取消后迟到')
 await expect(A).toHaveCount(0)
 await newNativeSession(page).click()
 await expect(nativeComposer(page)).toBeVisible()
 await s.append('B','\n\n**切换期间增量**')
 await expect(page.locator('.cluskit-bubble,.cluskit-conversation')).toHaveCount(0)
 await page.getByRole('button',{name:/^Select model$|^选择模型$/iu}).click()
 await page.getByRole('menuitemradio',{name:model,exact:true}).click()
 await nativeComposer(page).fill(ordinaryInput)
 await nativeComposer(page).press('Enter')
 await expect(page.getByText(ordinaryReply,{exact:true})).toBeVisible({timeout:15000})
 await expect(page.locator('.cluskit-bubble,.cluskit-conversation')).toHaveCount(0)
 await captureOrdinary(page)
 await enter(page)
 await expect(B).toContainText('切换期间增量')
 // A fresh connection must reconcile the full snapshot after a gap.
 await page.context().setOffline(true)
 try{await s.append('B','。断线期间追加。')}finally{await page.context().setOffline(false)}
 await page.reload()
 await enter(page)
 await expect(B).toContainText('断线期间追加')
 await expect(B).toHaveCount(1)
 await expect(A).toHaveCount(0)
 await s.append('B','\n\n```text\n'+'large-value-'.repeat(24)+'\n```\n\n| 属性 | 值 |\n| --- | --- |\n| 示例 | '+'unbroken'.repeat(28)+' |')
 await s.finish('B')
 await expect(B.locator('pre')).toBeVisible()
 await expect(B.locator('table')).toBeVisible()
 await page.emulateMedia({colorScheme:'dark'})
 await captureChat(page,'narrow-dark',722,420)
 const box=(await B.boundingBox())!
 expect(box.x+box.width).toBeLessThanOrEqual(420)
 expect(await B.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1)
 await expect(page.locator('body')).not.toContainText('取消后迟到')
 await expect(B).not.toHaveCSS('background-color','rgb(244, 245, 247)')
 expect(app.rows()).toHaveLength(2)
})

async function captureOrdinary(page:Page){
 const dir=streamEvidenceDir()
 await mkdir(dir,{recursive:true})
 await page.screenshot({path:join(dir,'ordinary.png'),animations:'disabled'})
}

test('two admitted Workers publish verified stages and separate report outcomes',async({page,app})=>{
 const {peer,rows}=app
 await send(page,pair)
 const a=assignments[0]!,b=assignments[1]!
 const stage=(task:string,publicStage:string)=>peer.report(task,{kind:'progress',publicStage,requestKey:publicStage})
 const live=page.locator('.cluskit-bubble[data-status="streaming"]')
 const delivery=page.locator('.cluskit-user-delivery')
 await stage(a,'review')
 await expect(live).toHaveCount(0)
 await expect(delivery).toContainText('正在核对任务要求')
 await stage(b,'review')
 await expect(live).toHaveCount(0)
 await expect(delivery).toContainText('2 个任务执行中')
 await expect(delivery).toContainText('正在核对任务要求')
 await stage(a,'compare')
 await stage(b,'compare')
 await expect(live).toHaveCount(0)
 await expect(delivery).toContainText('2 个任务执行中')
 await expect(delivery).toContainText('正在比对已有资料')
 await expect(page.locator('.cluskit-bubble[data-status="settled"]')).toContainText(assignments.map(name=>'「'+name+'」已创建任务，等待处理。'))
 await captureChat(page,'workers',722)
 await peer.report(b,{requestKey:'failed',kind:'failed',summary:'缺少乙组资料'})
 const B=page.locator('.cluskit-bubble[data-status="settled"]').filter({hasText:'执行失败：缺少乙组资料'})
 await expect(B).toBeVisible()
 await stage(a,'summarize')
 await expect(live).toHaveCount(0)
 await expect(delivery).toContainText('正在整理报告')
 await peer.report(a,{requestKey:'ready',kind:'ready',summary:'甲组资料清单'})
 const A=page.locator('.cluskit-bubble[data-status="settled"]').filter({hasText:'甲组资料清单'})
 await expect(A).toBeVisible()
 await expect(A).not.toContainText('待验收')
 await expect(live).toHaveCount(0)
 expect(rows().filter(r=>String(r.content).includes('资料清单'))).toHaveLength(1)
 await captureChat(page,'worker-reports',722)
})

test.describe('same-title tasks',()=>{
 test.use({sameTitle:true})
 test('matches the ledger ordinal across reorder and sends only the selected ID',async({page,app})=>{
  const {peer,sessionId}=app
  await send(page,pair)
  await peer.report(assignments[0]!,{kind:'progress',publicStage:'review',requestKey:'review-a'})
  await peer.report(assignments[1]!,{kind:'progress',publicStage:'review',requestKey:'review-b'})
  const state=await invoke<{items:{id:string;title:string;titleOrdinal?:number}[]}>(page,'cluskit.ui/state',{sessionId})
  const target=state.items.find(t=>t.titleOrdinal===2)!
  expect(target.title).toBe('同名核对')
  const activities=await openSessionActivities(page)
  const flowRow=activities.locator('[data-activity-item]').first()
  if(await activities.locator('[data-activity-item]').filter({hasText:'同名核对 · 1'}).count()===0)await flowRow.getByRole('button').first().click()
  for(const n of [1,2])await expect(activities.getByRole('button',{name:'查看详情：同名核对 · '+n,exact:true})).toBeVisible()
  await page.locator('button[data-session-panel-toggle]').first().click()
  const draft=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await draft.focus()
  await page.keyboard.type('@')
  await page.locator('.cluskit-composer [data-trigger-menu] [role="option"]').filter({hasText:'同名核对 · 2'}).first().click()
  const mark=page.locator('.cluskit-task-reference')
  await expect(mark).toContainText('续办目标：@同名核对 · 2')
  await peer.report(assignments[0]!,{kind:'ready',summary:'甲组资料清单',requestKey:'done-a'})
  await expect(page.locator('.cluskit-bubble').filter({hasText:'甲组资料清单'})).toContainText('同名核对 · 1')
  await expect(mark).toContainText('续办目标：@同名核对 · 2')
  const [req]=await Promise.all([page.waitForRequest('**/api/cluskit.ui/admitAssistant'),send(page,'继续核对乙组')])
  const payload=req.postDataJSON().payload.args.request
  expect(payload.referenceTaskId).toBe(target.id)
  expect(payload).not.toHaveProperty('taskId')
  await expect.poll(()=>peer.calls).toEqual([pair,'继续核对乙组'])
  await peer.report(assignments[1]!,{kind:'ready',summary:'乙组资料清单',requestKey:'done-b'})
  await expect(page.locator('.cluskit-bubble').filter({hasText:'乙组资料清单'})).toContainText('同名核对 · 2')
 })
})

simulated('native tail spacing survives draft, history, task dock and reopen',async({page,app},info)=>{
 const {source}=app,scroll=page.locator('.cluskit-conversation [data-conversation-scroll]'),draft=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
 const settled=async(label:string,text:string)=>{
  const id=await source.append(label,text)
  await source.finish(label)
  await expect(bubble(page,id)).toHaveAttribute('data-status','settled')
 }
 const atTail=async(name:string)=>{
  const row=page.locator('.cluskit-bubble-actions').last()
  await expect(row).toBeAttached()
  await scroll.evaluate(s=>s.scrollTop=s.scrollHeight)
  await page.locator('.cluskit-bubble').last().hover({timeout:4500})
  await row.hover({timeout:4500})
  await expect(row).toHaveCSS('opacity','1')
  const measure=()=>row.evaluate(el=>{
   const s=el.closest('[data-conversation-scroll]')!,seat=s.querySelector('.cluskit-composer-stack')!
   const rect=el.getBoundingClientRect(),style=getComputedStyle(el)
   const delta=parseFloat(style.getPropertyValue('--dsh-content-font-delta'))||0
   return {height:rect.height,expected:28+delta,gap:seat.getBoundingClientRect().top-rect.bottom,
    width:s.clientWidth,remaining:s.scrollHeight-s.scrollTop-s.clientHeight}
  })
  await expect.poll(async()=>Math.abs((await measure()).remaining)).toBeLessThanOrEqual(1)
  const m=await measure()
  await info.attach(name,{body:JSON.stringify(m),contentType:'application/json'})
  await page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled'})
  expect(m.gap).toBeCloseTo(16,0)
  expect(m.height).toBeCloseTo(m.expected,0)
  const user=page.locator('[data-chat-flow-kind="user"] [data-clock]').last()
  await expect(user).not.toHaveCSS('position','absolute')
  expect((await user.boundingBox())!.height).toBeCloseTo(m.expected,0)
 }
 await send(page,request)
 await expect(page.getByText(accepted,{exact:true})).toBeVisible({timeout:15000})
 await settled('历史','这里是长对话。'+'\n\n节点记录。'.repeat(40))
 await settled('','已核对。')
 await atTail('wide')
 await page.setViewportSize({width:420,height:760})
 const text='尚未发送的草稿\n'.repeat(7)+'末行'
 await draft.fill(text)
 expect((await draft.boundingBox())!.height).toBeGreaterThan(100)
 await atTail('narrow-draft')
 await scroll.evaluate(s=>s.scrollTop=80)
 await expect.poll(()=>scroll.evaluate(s=>s.scrollTop)).toBeCloseTo(80,0)
 await settled('新进度','第二条回复。')
 await expect(draft).toHaveText(text)
 expect(await scroll.evaluate(s=>s.scrollTop)).toBeCloseTo(80,0)
 await atTail('history-return')
 await draft.clear()
 await send(page,pair)
 const toggle=page.locator('button[data-session-panel-toggle]').first()
 await expect(toggle).toBeVisible({timeout:15000})
 await settled('任务回执','已生成任务。')
 await expect(page.locator('.cluskit-bubble').filter({hasText:'已创建任务'})).toHaveCount(2,{timeout:10000})
 await expect(page.getByText('正在核对消息来源')).toHaveCount(0,{timeout:10000})
 await atTail('task-dock')
 await toggle.click()
 await expect(page.getByText('正在核对消息来源')).toHaveCount(0,{timeout:10000})
 await atTail('task-dock-toggled')
 await page.setViewportSize({width:1280,height:820})
 await page.reload({waitUntil:'domcontentloaded'})
 await enter(page)
 await expect(toggle).toBeVisible()
 await expect(page.getByText('已生成任务。',{exact:false})).toBeVisible()
 await atTail('reopened')
 await newNativeSession(page).click()
 await expect(nativeComposer(page)).toBeVisible()
 await page.getByRole('button',{name:/^Select model$|^选择模型$/iu}).click()
 await page.getByRole('menuitemradio',{name:model,exact:true}).click()
 await nativeComposer(page).fill(ordinaryInput+'请给出长示例。')
 await nativeComposer(page).press('Enter')
 await expect(page.getByText(ordinaryReply,{exact:true})).toBeVisible({timeout:15000})
 await expect(page.locator('.cluskit-bubble-row,.cluskit-conversation')).toHaveCount(0)
 const native=page.locator('[data-turn-tail] [data-clock="end"]')
 await expect(native).toBeVisible()
 await expect.poll(()=>native.evaluate(el=>{
  const s=el.closest('[data-conversation-scroll]')!
  s.scrollTop=s.scrollHeight
  return s.querySelector('[data-composer-seat]')!.getBoundingClientRect().top-el.getBoundingClientRect().bottom
 })).toBeCloseTo(16,0)
 await page.screenshot({path:info.outputPath('ordinary-native.png'),animations:'disabled'})
})

test('fast-triage router automatically dispatches concurrent chat workers and tasks without manual buttons',async({page,app},info)=>{
 const {peer,rows}=app
 await expect(page.locator('.cluskit-composer').getByRole('button',{name:/并行对话/})).toHaveCount(0)
 await send(page,'并发问题一')
 await expect.poll(()=>peer.calls).toContain('并发问题一')
 const thinking=page.locator('[data-reply-phase=thinking]')
 await expect(thinking).toBeVisible({timeout:15000})
 await expect(page.locator('.cluskit-bubble')).toHaveCount(0)
 peer.releaseKey('router')
 await peer.workerStarted
 await expect(thinking).toBeVisible()
 await expect(page.locator('.cluskit-bubble')).toHaveCount(0)
 expect(rows()).toEqual([])
 peer.releaseKey('worker')
 await expect.poll(()=>invoke<{streams:{text:string}[]}>(page,'cluskit.ui/assistantStreams',{sessionId:app.sessionId}).then(r=>r.streams.map(s=>s.text))).toContainEqual(expect.stringContaining('分支一进度'))
 const firstBubble=page.locator('.cluskit-bubble').filter({hasText:'分支一进度'})
 await expect(firstBubble).toHaveAttribute('data-status','streaming',{timeout:15000})
 await expect(firstBubble.locator('strong')).toHaveText('正常')
 // Send a second chat message AND a task delegation directly with NO manual toggle while branch 1 is still streaming.
 await send(page,'并发问题二')
 await expect.poll(()=>peer.calls).toEqual(['并发问题一','并发问题二'])
 const secondBubble=page.locator('.cluskit-bubble').filter({hasText:'分支二结果'})
 await expect(secondBubble).toHaveAttribute('data-status','settled',{timeout:15000})
 await expect(secondBubble.locator('code')).toContainText('ok')
 await expect(firstBubble).toHaveAttribute('data-status','streaming')
 // Also dispatch two tasks immediately while chat worker 1 is still streaming!
 await send(page,pair)
 await expect.poll(()=>peer.calls).toEqual(['并发问题一','并发问题二',pair])
 await expect(page.locator('button[data-session-panel-toggle]').first()).toBeVisible({timeout:15000})
 await expect(firstBubble).toHaveAttribute('data-status','streaming')
 // Verify anchored ordering: user1 -> bubble1 -> user2 -> bubble2 -> pair.
 const sequence=()=>page.locator('[data-chat-flow] [data-chat-flow-kind="user"], [data-chat-flow] .cluskit-bubble').evaluateAll(els=>els.map(e=>e.textContent?.slice(0,48)??''))
 await expect.poll(async()=>{
  const texts=await sequence()
  const u1=texts.findIndex(t=>t.includes('并发问题一'))
  const b1=texts.findIndex(t=>t.includes('分支一进度'))
  const u2=texts.findIndex(t=>t.includes('并发问题二'))
  const b2=texts.findIndex(t=>t.includes('分支二结果'))
  return u1>=0&&b1>u1&&u2>b1&&b2>u2
 }).toBe(true)
 await page.screenshot({path:info.outputPath('scheme3-auto-concurrent.png'),animations:'disabled'})
 peer.releaseKey('并发问题一')
 await expect(firstBubble).toHaveAttribute('data-status','settled',{timeout:15000})
 await expect(firstBubble).toContainText('分支一结束。')
 await expect(page.locator('body')).not.toContainText(hidden)
 await expect.poll(()=>rows().length).toBeGreaterThanOrEqual(4)
})

test('concurrent workers stream summary deltas per task into chat bubbles and rightbar task detail',async({page,app},info)=>{
 const {peer,rows}=app
 await send(page,pair)
 await expect(page.locator('button[data-session-panel-toggle]').first()).toBeVisible({timeout:15000})
 const streamA=await peer.startWorkerStream(assignments[0]!,'{"requestKey":"stream-a","kind":"ready","summary":"甲组流式进度：')
 streamA.push('CPU 负载平稳。')
 const streamB=await peer.startWorkerStream(assignments[1]!,'{"requestKey":"stream-b","kind":"ready","summary":"乙组流式进度：')
 streamB.push('内存占用正常。')
 const bubbleA=page.locator('.cluskit-bubble').filter({hasText:'甲组流式进度'})
 const bubbleB=page.locator('.cluskit-bubble').filter({hasText:'乙组流式进度'})
 await expect(bubbleA).toHaveAttribute('data-status','streaming',{timeout:15000})
 await expect(bubbleB).toHaveAttribute('data-status','streaming',{timeout:15000})
 await expect(bubbleA).toContainText('CPU 负载平稳。')
 await expect(bubbleB).toContainText('内存占用正常。')
 // Open rightbar task detail for assignment A and verify live task-scoped streaming card.
 const activities=await openSessionActivities(page)
 const nodeButton=activities.getByRole('button',{name:'查看详情：'+assignments[0],exact:true})
 if(!await nodeButton.isVisible().catch(()=>false)){
  await activities.locator('[data-activity-item]').first().getByRole('button').first().click()
 }
 await nodeButton.click()
 const detailCard=page.getByTestId('cluskit-task-live-stream')
 await expect(detailCard).toContainText('甲组流式进度：CPU 负载平稳。',{timeout:15000})
 await expect(detailCard).not.toContainText('乙组流式进度')
 await page.screenshot({path:info.outputPath('concurrent-workers-and-detail.png'),animations:'disabled'})
 streamB.finish('总结完成。"}')
 await expect(bubbleB).toHaveAttribute('data-status','settled',{timeout:15000})
 await expect(bubbleA).toHaveAttribute('data-status','streaming')
 streamA.finish('总结完成。"}')
 await expect(bubbleA).toHaveAttribute('data-status','settled',{timeout:15000})
 await expect(detailCard).toHaveCount(0)
 await expect.poll(()=>rows().length).toBeGreaterThanOrEqual(4)
})
