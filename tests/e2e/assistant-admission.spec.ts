import {test,expect} from '@playwright/test'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {assistantIdentity,nativeComposer,newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'

const nativeSend=(page:import('@playwright/test').Page)=>page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i})
const assistantEditor=(page:import('@playwright/test').Page)=>page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
const nativeUsers=(page:import('@playwright/test').Page)=>page.locator('[data-chat-flow-kind="user"]')

test('native assistant composer admits without a model and retains one durable input across lost receipt, reopen, and ordinary navigation',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const errors:string[]=[],consoleErrors:string[]=[]
 page.on('pageerror',error=>{errors.push(error.stack??error.message);console.log('native pageerror:',error.stack??error.message)})
 page.on('console',message=>{if(message.type()==='error'){consoleErrors.push(message.text());console.log('native console error:',message.text())}})
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  const [openResponse]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/openAssistant'),page.getByRole('button',{name:'运维助手',exact:true}).click()])
  const opened=await openResponse.json();await info.attach('openAssistant response',{body:JSON.stringify(opened)});expect(opened.result?.ok).toBe(true)
  const input=assistantEditor(page)
  await expect(input).toBeVisible({timeout:20000})
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',assistantIdentity(profile.home)!)
  await expect(input).toBeEditable()
  expect(assistantIdentity(profile.home)).toBeTruthy()
  const content='请登记稍后核对 POD2 的任务，当前不执行设备操作。'
  const requests:Record<string,unknown>[]=[]
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/cluskit.ui/admitAssistant')requests.push(request.postDataJSON().payload.args.request)})
  await input.fill(content)
  await input.dispatchEvent('keydown',{key:'Enter',keyCode:229,isComposing:false})
  await expect(input).toHaveText(content)
  expect(requests).toHaveLength(0)
  // The real owner handler commits once; only delivery of its receipt is interrupted.
  await page.route('**/api/cluskit.ui/admitAssistant',async route=>{
   const response=await route.fetch()
   expect((await response.json()).result?.ok).toBe(true)
   await route.fulfill({status:503,contentType:'text/plain',body:'fixture: receipt delivery interrupted'})
  },{times:1})
  await nativeSend(page).click()
  await expect(page.getByText(/未能确认受理/u)).toBeVisible()
  await expect(input).toHaveText(content)
  const [response]=await Promise.all([
   page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/admitAssistant'),
   nativeSend(page).click(),
  ])
  const body=await response.json()
  expect(body.result?.ok).toBe(true)
  expect(body.result?.value?.duplicate).toBe(true)
  expect(requests).toHaveLength(2)
  expect(requests[0]).toEqual(requests[1])
  await expect(input).toHaveText('')
  await expect(nativeUsers(page).getByText(content,{exact:true})).toHaveCount(1)
  const counts=()=>{
   const db=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
   try{return {inputs:db.prepare('SELECT count(*) AS n FROM assistant_inputs').get()!.n,tasks:db.prepare('SELECT count(*) AS n FROM tasks').get()!.n}}
   finally{db.close()}
  }
  expect(counts()).toEqual({inputs:1,tasks:0})
  const saved=page.locator('[data-chat-flow-kind="user"] [data-cluskit-message-status]')
  await expect(saved).toContainText('已保存，设置模型后可重试',{timeout:15000})
  await expect(page.locator('.cluskit-composer [data-cluskit-message-status]')).toHaveCount(0)
  await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('assistant-native-no-model.png'),animations:'disabled'})
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(nativeUsers(page).getByText(content,{exact:true})).toHaveCount(1)
  expect(counts()).toEqual({inputs:1,tasks:0})
  await expect(saved).toContainText('已保存，设置模型后可重试',{timeout:15000})
  await input.fill('助手未发送草稿')
  await newNativeSession(page).click()
  await expect(nativeComposer(page)).toBeVisible()
  await expect(nativeComposer(page)).toHaveText('')
  await nativeComposer(page).fill('普通会话草稿')
  await page.screenshot({path:info.outputPath('ordinary-native-composer.png'),animations:'disabled'})
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(input).toHaveText('助手未发送草稿')
  await expect(page.locator('.cluskit-assistant-input,.cluskit-assistant-timeline')).toHaveCount(0)
  expect(requests).toHaveLength(2)
  expect(errors).toEqual([])
 }catch(error){if(host)await info.attach('host log',{body:host.logs()});await info.attach('page errors',{body:JSON.stringify({errors,consoleErrors})});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});throw error}
 finally{await host?.close();await profile.close()}
})

test('actual native chat restores durable assistant plugin history after reload without fabricated model Turns',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(assistantEditor(page)).toBeVisible({timeout:20000})
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',assistantIdentity(profile.home)!)
  await expect(assistantEditor(page)).toBeEditable()
  const sessionId=assistantIdentity(profile.home)!,contents=Array.from({length:12},(_,i)=>`原生历史消息 ${i+1}：仅登记，不执行设备操作。`)
  // Exercise the actual owner admission and outbox projection rather than a timeline reader fixture.
  for(const [i,content]of contents.entries()){
   const response=await page.request.post(host.origin+'/api/cluskit.ui/admitAssistant',{headers:{origin:host.origin},data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/admitAssistant',payload:{args:{request:{sessionId,clientMessageId:'native-history-'+i,content,materialIds:[]}}}}})
   expect((await response.json()).result?.ok).toBe(true)
  }
  await expect(nativeUsers(page)).toHaveCount(contents.length)
  for(const content of contents)await expect(nativeUsers(page).getByText(content,{exact:true})).toHaveCount(1)
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(nativeUsers(page)).toHaveCount(contents.length)
  for(const content of contents)await expect(nativeUsers(page).getByText(content,{exact:true})).toHaveCount(1)
  expect(await page.locator('[data-chat-following-tail]').count()).toBe(1)
  expect(await page.locator('[data-chat-flow-kind="turn-process"]').count()).toBe(0)
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT count(*) n FROM assistant_inputs WHERE parent_input_id IS NULL').get()!.n).toBe(contents.length)
   expect(db.prepare('SELECT count(*) n FROM tasks').get()!.n).toBe(0)
   expect(db.prepare('SELECT count(*) n FROM router_model_charges').get()!.n).toBe(0)
  }finally{db.close()}
  await page.screenshot({path:info.outputPath('assistant-native-history.png'),animations:'disabled'})
 }catch(error){if(host)await info.attach('host log',{body:host.logs().slice(-10000)});throw error}
 finally{await host?.close();await profile.close()}
})

test('native file picker imports a real text upload into an immutable material snapshot before admission',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  const input=assistantEditor(page)
  await expect(input).toBeVisible({timeout:20000})
  await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:20000})
  await expect(page.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session',assistantIdentity(profile.home)!)
  await expect(input).toBeEditable()
  const content='请保存附件中的只读检查材料，稍后处理。',bytes=Buffer.from('POD2 只读材料\ncount: 3\n')
  await input.fill(content)
  const upload=async(name:string,buffer:Buffer)=>{
   const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/session/uploadFileBinary'),
    page.locator('.cluskit-composer input[type=file]').setInputFiles({name,mimeType:'text/plain',buffer}),
   ])
   expect(response.ok()).toBe(true)
   await response.finished()
  }
  await upload('native-facts.txt',bytes)
  await expect(page.locator('.cluskit-composer').getByText('native-facts.txt',{exact:true})).toBeVisible()
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/admitAssistant'),nativeSend(page).click()])
  expect((await response.json()).result?.ok).toBe(true)
  await expect(input).toHaveText('')
  await expect(page.locator('.cluskit-composer').getByText('native-facts.txt',{exact:true})).toHaveCount(0)
  await expect(nativeUsers(page).getByText(content,{exact:true})).toHaveCount(1)
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT sha256,size_bytes,mime_type FROM materials').all()).toEqual([{sha256:createHash('sha256').update(bytes).digest('hex'),size_bytes:bytes.length,mime_type:'text/plain'}])
   expect(db.prepare('SELECT state FROM rsi_material_batches').all()).toEqual([{state:'applied'}])
   expect(db.prepare('SELECT count(*) n FROM rsi_material_sources').get()!.n).toBe(1)
   expect(JSON.parse(String(db.prepare('SELECT payload_json FROM assistant_triggers').get()!.payload_json)).materialIds).toHaveLength(1)
  }finally{db.close()}
  await page.screenshot({path:info.outputPath('assistant-native-material.png'),animations:'disabled'})
  // A binary disguised as text is rejected by the material bridge; the native
  // assistant composer retains both the text and the visible attachment for correction.
  const retained='附件未能导入时保留这段草稿。'
  await input.fill(retained)
  await upload('binary-facts.txt',Buffer.from([0xff,0,1]))
  await expect(page.locator('.cluskit-composer').getByText('binary-facts.txt',{exact:true})).toBeVisible()
  const [refused]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/cluskit.ui/admitAssistantAttachments'),nativeSend(page).click()])
  expect((await refused.json()).result?.ok).toBe(false)
  await expect(input).toHaveText(retained)
  await expect(page.locator('.cluskit-composer').getByText('binary-facts.txt',{exact:true})).toBeVisible()
  const unchanged=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{expect(unchanged.prepare('SELECT count(*) n FROM materials').get()!.n).toBe(1);expect(unchanged.prepare('SELECT count(*) n FROM assistant_inputs WHERE parent_input_id IS NULL').get()!.n).toBe(1)}finally{unchanged.close()}
  await page.screenshot({path:info.outputPath('assistant-native-refused-material.png'),animations:'disabled'})
 }catch(error){if(host)await info.attach('host log',{body:host.logs().slice(-10000)});await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});throw error}
 finally{await host?.close();await profile.close()}
})
