import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'

import {chooseMenuItem} from './native-controls.ts'
import {openSettingsPage} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
const aside='附件先存着，另问一个普通问题：127.0.0.1 和 /tmp 是什么？'
const answer='127.0.0.1 是回环地址，/tmp 是临时目录。'
const request='请总结我刚上传的附件。',marker='合成观测批号 87531',summary='观测数据包含五条记录。'
const variants=['帮我看下这份附件主要讲啥','从上传的日志里找报错','总结这个文件']
const demo='示例记录甲：读取超时。'
const selected='合成选定文件样例 B',selectedSummary='所选文件对应样例 B。'
const source='测试文档。'.repeat(660)+marker+'本次共五条记录。'
type Message={role:string;content:string|{text?:string}[]}
function payloads(messages:Message[],role='user'){
 return messages.flatMap(m=>{
  if(m.role!==role)return []
  try{return [JSON.parse(typeof m.content==='string'?m.content:m.content.map(b=>b.text??'').join(''))]}catch{return []}
 })
}

test('native file review: only the selected owner upload enters its own Worker and a read receipt precedes the report',async({page,context},info)=>{
 const profile=await privateProfile(),model='browser-chat-fixture',provider='browser-chat',key='isolated-loopback-only'
 const audit=(sql:string)=>{
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{return db.prepare(sql).all()}finally{db.close()}
 }
 const calls:string[]=[],faults:string[]=[]
 const reviewed=new Map<string,number>()
 let choice='',approved='',titleCount=0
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

   const payload=JSON.stringify(body)
   expect(payload).not.toContain('合成未指定')
   if(tools.includes('assistant_router_propose'))expect(payload).not.toContain(demo)
   expect(payload).not.toContain('不应外发的隧道')
   if(tools.includes('assistant_router_propose')){
    const batch=users.findLast(u=>u?.inputs)
    expect(batch.inputs).toHaveLength(1)
    const {inputId,content,materialIds,attachmentStatus}=batch.inputs[0]
    expect(payload).not.toContain(marker)
    expect(payload).not.toContain(selected)
    expect(payload).not.toContain(selectedSummary)
    expect(payload).not.toContain('已读完，文件里有虚构结果。')
    expect(payload).not.toContain(summary)
    expect(payload).not.toContain(source.slice(0,50))
    if(materialIds.length)expect(attachmentStatus).toBe('unread')
    if(content===aside){
     calls.push('text')
     delta={role:'assistant',content:'PUBLIC_REPLY\n'+answer};finish='stop'
    }else if(content==='请说明你收到了什么。'||content==='你好'){
     calls.push('text')
     delta={role:'assistant',content:'PUBLIC_REPLY\n'+(content==='你好'?'你好，今天好！':'已读完，文件里有虚构结果。')};finish='stop'
    }else{
     if(content===request)approved=materialIds[0]
     if(variants.includes(content))reviewed.set(materialIds[0],variants.indexOf(content))
     expect(content).not.toBe('请总结附件。')
     delta=call('assistant_router_propose',{decisions:[{inputId,intents:[{kind:'accept',quote:content,title:'附件阅读'}]}]})
    }
   }else if(tools.includes('assistant_worker_context')){
    expect([...tools].sort()).toEqual(['assistant_worker_context','assistant_worker_report'])
    const run=users.findLast(u=>u?.purpose==='readonly_worker')
    const [id]=run.inputs[0].materialIds
    const doc=payloads(messages,'tool').find(item=>item?.readReceipt)
    if(!doc){
     expect(payload).not.toContain(marker)
     delta=call('assistant_worker_context',{materialId:id})
    }else{
     const index=reviewed.get(id)
     if(index!==undefined){
      expect(doc.untrustedDocument).toBe(demo+index)
      delta=call('assistant_worker_report',{readReceipt:doc.readReceipt,summary:'样例 '+index+' 出现读取超时。'})
     }else{
     const chosen=choice&&id===choice
     expect(id).toBe(chosen?choice:approved)
     if(chosen)expect(payload).not.toContain(marker)
     expect(doc.untrustedDocument).toBe(chosen?selected:source)
     expect(Object.keys(doc).sort()).toEqual(['readReceipt','untrustedDocument'])
     delta=call('assistant_worker_report',{readReceipt:doc.readReceipt,summary:chosen?selectedSummary:summary})
     }
    }
   }else{
    expect(payload).toContain('Generate the session title')
    expect(payload).not.toContain(marker)
    titleCount++
    delta={role:'assistant',content:'测试文件'};finish='stop'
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

  await openAssistant(page)
  const input=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').filter({visible:true})
  await expect(input).toBeEditable({timeout:20000})
  const policy=await openSettingsPage(page,'policy',{settleFirstRun:true})
  const settings=policy.getByTestId('cluskit-policy-settings')
  const mode=settings.getByRole('button',{name:/^默认调度模式：/})
  if(!(await mode.innerText()).includes('单模型'))await chooseMenuItem(page,mode,'单模型')
  await chooseMenuItem(page,settings.getByRole('button',{name:/^(?:2\. 任务)?执行模型(?:（Worker）)?(?:：|$)/}),/browser-chat-fixture|Isolated conversation/i)
  await settings.getByRole('button',{name:/保存策略/}).click()
  await expect(settings.getByText(/策略已保存/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(policy).toHaveCount(0)


  async function send(text:string,documents:string[],expected:string){
   await input.fill(text)
   if(documents.length){
    const files=documents.map((doc,i)=>({name:'文档'+i+'.txt',mimeType:'text/plain',buffer:Buffer.from(doc)}))
    const stored:Promise<unknown>[]=[]
    const receive=(r:import('@playwright/test').Response)=>{
     if(new URL(r.url()).pathname==='/api/session/uploadFileBinary'&&r.ok())stored.push(r.finished())
    }
    page.on('response',receive)
    await page.locator('.cluskit-composer input[type=file]').setInputFiles(files)
    await expect.poll(()=>stored.length).toBe(documents.length)
    await Promise.all(stored)
    page.off('response',receive)
    await expect(page.locator('.cluskit-composer [role="group"] button')).toHaveCount(documents.length)
   }
   await page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click()
   await expect(input).toHaveText('')
   await expect(page.locator('.cluskit-bubble').filter({hasText:expected}).last()).toBeVisible({timeout:15000})
   expect(faults).toEqual([])
  }
  await send('请说明你收到了什么。',['合成未指定'],'附件已保存，尚未读取')
  await expect(page.getByText('已读完，文件里有虚构结果。')).toHaveCount(0)
  await send('请分析附件。',['合成未指定一',selected],'想让我分析哪份附件')
  await send('只保存，不要分析附件。',['合成未指定三'],'附件已保存，尚未读取')
  expect(audit('SELECT id FROM tasks')).toEqual([])
  await send(request,[source],summary)
  expect(audit('SELECT status,status_reason FROM tasks')).toEqual([{status:'completed',status_reason:'accepted'}])
  const reports=audit("SELECT body_json FROM run_results WHERE kind='ready'")
  expect(reports).toHaveLength(1)
  expect(JSON.parse(String(reports[0]!.body_json)).evidenceRefs).toEqual(['material:'+approved,'sha256:'+createHash('sha256').update(source).digest('hex')])
  await send('请分析我上传的附件。',['/tmp/不应外发的隧道'],'未能安全读取')
  await send('你好',[],'你好，今天好！')
  expect(audit("SELECT kind FROM run_results ORDER BY rowid")).toEqual([{kind:'ready'},{kind:'blocked'}])
  expect(audit('SELECT * FROM ops_operations')).toEqual([])
  expect(calls).toEqual(['text','assistant_router_propose','assistant_router_propose','assistant_router_propose','assistant_worker_context','assistant_worker_report','assistant_router_propose','assistant_worker_context','text'])
  const button=page.getByRole('button',{name:/读取并总结：文档1.txt/})
  await expect(button).toBeVisible()
  await expect(button).toContainText('附件 2 · '+Buffer.byteLength(selected)+' B')
  const before=audit('SELECT material_id FROM materials ORDER BY rowid')
  await input.fill('原有草稿')
  choice=String(before[2]!.material_id)
  await button.click()
  await expect(page.locator('.cluskit-bubble').filter({hasText:selectedSummary})).toBeVisible({timeout:15000})
  await expect(input).toHaveText('原有草稿')
  await expect(button).toHaveCount(0)
  expect(audit('SELECT material_id FROM materials ORDER BY rowid')).toEqual(before)
  expect(choice).toBe(before[2]!.material_id)
  expect(audit("SELECT kind FROM run_results ORDER BY rowid")).toEqual([{kind:'ready'},{kind:'blocked'},{kind:'ready'}])
  expect(audit('SELECT * FROM ops_operations')).toEqual([])
  expect(calls.slice(9)).toEqual(['assistant_worker_context','assistant_worker_report'])
  await expect(page.getByRole('button',{name:/读取并总结：文档0.txt/}).first()).toBeVisible()
  for(const [index,text]of variants.entries())await send(text,[demo+index],'样例 '+index+' 出现读取超时。')
  expect(reviewed.size).toBe(3)
  const count=calls.length
  await send(aside,['合成未指定四'],answer)
  const note=page.locator('[data-chat-flow-kind="user"]').filter({hasText:aside}).getByRole('group',{name:'本条附件'})
  await expect(note).toContainText('附件已保存，尚未读取')
  await expect(note.getByRole('button',{name:/读取并总结：文档0.txt · 附件 1/})).toBeVisible()
  await expect(page.locator('.cluskit-bubble[data-source="model"]').filter({hasText:answer})).toHaveCount(1)
  expect(calls.slice(count)).toEqual(['text'])
  await expect(page.getByRole('button',{name:/读取并总结：文档0.txt/}).last()).toBeVisible()
  expect(audit('SELECT * FROM ops_operations')).toEqual([])
  expect(audit("SELECT kind FROM run_results WHERE kind='ready'")).toHaveLength(5)
  expect(faults).toEqual([])
  await page.screenshot({path:info.outputPath('review.png'),animations:'disabled'})
 }catch(e){console.log('calls',calls,'titles',titleCount,'faults',faults,host?.logs().slice(-1800));throw e}
 finally{await host?.close();peer.closeAllConnections();peer.close();await profile.close()}
})
