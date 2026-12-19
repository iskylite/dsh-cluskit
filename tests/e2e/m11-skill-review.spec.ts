import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {realpath,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {chooseMenuItem} from './native-controls.ts'
import {awaitNativeWorkspace,openSettingsPage,policyProposal} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'

test('M11 单文件导入需三组评测与人工签核，签发和启用分离',async({page,context},info)=>{
 const profile=await privateProfile(), model='scnetx-apan/deepseek-v4-pro-0813', credential='loopback-pi-ai-test-only'
 const prompt='pi-ai 网关模型下一回合测试',reply='PI-AI 下回合回执'
 const posts:Array<{model:string;max_tokens?:number;max_completion_tokens?:number;tools?:unknown[];messages:unknown}>=[], badRequests:string[]=[]
 let releaseA!:()=>void,holdA=false
 const hold=new Promise<void>(r=>{releaseA=r})
 const server=createServer(async(req,res)=>{
  try{
   const chunks:Buffer[]=[]
   for await(const c of req)chunks.push(Buffer.from(c))
   if(req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer '+credential){
    badRequests.push((req.method??'')+' '+(req.url??''));res.writeHead(404).end();return
   }
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   const messageBytes=JSON.stringify(body.messages)
   if(messageBytes.includes('Summarize alpha')){holdA=true;await hold}
   const title=messageBytes.includes('Generate the session title from this JSON array of human messages:')
   if(!title)posts.push(body)
   const router=body.tools?.some((tool:{function?:{name:string}})=>tool.function?.name==='assistant_router_propose')
   const delta=router?{role:'assistant',tool_calls:[{index:0,id:'pi-policy-proposal',type:'function',
    function:{name:'assistant_router_propose',arguments:JSON.stringify(policyProposal(body.messages,prompt,reply))}}]}:
    {role:'assistant',content:title?'隔离网关标题' :messageBytes.includes('marker-in-import-123')?'confirmed':'missing'}
   const base={id:'pi-fixture-'+posts.length,object:'chat.completion.chunk',created:1,model}
   res.writeHead(200,{'Content-Type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:router?'tool_calls':'stop'}],
    usage:{prompt_tokens:40,completion_tokens:router?68:1,total_tokens:router?108:41}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(e){res.destroy(e instanceof Error?e:Error('loopback peer error'))}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('could not start loopback')
  await writeFile(join(profile.home,'profiles','cluskit-web','cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{
   magpie:{displayName:'Magpie Fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+addr.port+'/v1',
    apiKeyEnv:'CLUSKIT_PI_AI_TEST',models:[{id:model,name:'V4 Pro 0813 fixture',contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  // Private projection directories must be canonical (macOS aliases /var to /private/var).
  host=await startHost({dir:await realpath(profile.dir),home:await realpath(profile.home)},{CLUSKIT_PI_AI_TEST:credential})
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await openAssistant(page)
  await openSettingsPage(page,'policy',{settleFirstRun:true})
  const policy=page.getByTestId('cluskit-policy-settings')
  await chooseMenuItem(page,policy.getByRole('button',{name:/^默认调度模式：/u}),'单模型')
  await chooseMenuItem(page,policy.getByRole('button',{name:/^2\. 任务执行模型(?:（Worker）)?(?:：|$)/u}),/^V4 Pro 0813 fixture · Magpie Fixture$/u)
  await chooseMenuItem(page,policy.getByRole('button',{name:/^3\. 评测与提炼模型(?:（Eval）)?(?:：|$)/u}),/^V4 Pro 0813 fixture · Magpie Fixture$/u)
  await policy.getByRole('button',{name:/保存策略/}).click()
  await expect(policy.getByText(/策略已保存/)).toBeVisible()
  await page.keyboard.press('Escape')
  await openSettingsPage(page,'skills')
  const sk=page.getByTestId('cluskit-settings-skills')
  async function prepare(name:string){
   await sk.getByRole('button',{name:/手动导入 Skill/u}).click()
   const modal=page.getByRole('dialog',{name:'手动导入 Skill',exact:true})
   await chooseMenuItem(page,modal.getByRole('button',{name:/^从本机选择文件或目录：/u}),'SKILL.md 单文件')
   await modal.locator('input[type=file]').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: '+name+'\ndescription: Fixture\n---\nRead only marker-in-import-123 '+name+'\n')})
   await modal.getByRole('button',{name:'批量离线预检',exact:true}).click()
   await expect(modal.getByText('预检通过').first()).toBeVisible()
   await modal.getByRole('button',{name:'确认导入 1 个草稿',exact:true}).click()
   await expect(sk.getByText('已导入 1 个未启用草稿。')).toBeVisible()
   if(!(await sk.getByLabel('套件名称',{exact:true}).isVisible()))await sk.getByText('冻结新的评测用例',{exact:true}).click()
   for(const [label,text] of [['套件名称',name+'-check'],['本例目标','Check title'],['发给评测模型的输入','Summarize '+name],['专业范围',name],['必须命中（每行一项）','confirmed']] as const){
    await sk.getByLabel(label,{exact:true}).fill(text)
   }
   await sk.getByRole('button',{name:'冻结用例',exact:true}).click()
   await expect(sk.getByText('已冻结留出用例。')).toBeVisible()
   if(!(await sk.getByRole('button',{name:/^导入草稿：/u}).isVisible()))await sk.getByText('从导入草稿建立提案',{exact:true}).click()
   await chooseMenuItem(page,sk.getByRole('button',{name:/^导入草稿：/u}),name+' · v1')
   await expect(sk.getByRole('button',{name:'建立导入提案'})).toBeEnabled()
   await sk.getByRole('button',{name:'建立导入提案'}).click()
   if(name==='beta'){
    await expect(sk.getByText('评测模型已保存，将在运维助手下一轮对话生效。生效后请重新建立提案。')).toBeVisible()
    expect(posts).toHaveLength(0)
    const before=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
    try{
     expect(before.prepare('SELECT model FROM rsi_eval_policy').get()).toEqual({model:null})
     expect(before.prepare('SELECT count(*) n FROM skill_proposals').get()).toEqual({n:0})
    }finally{before.close()}
    await page.keyboard.press('Escape')
    const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
    await expect(composer).toBeEditable()
    await composer.fill(prompt)
    await composer.press('Enter')
    await expect(page.getByText(reply,{exact:true})).toBeVisible({timeout:25000})
    await openSettingsPage(page,'skills')
    if(!(await sk.getByRole('button',{name:/^导入草稿：/u}).isVisible()))await sk.getByText('从导入草稿建立提案',{exact:true}).click()
    await chooseMenuItem(page,sk.getByRole('button',{name:/^导入草稿：/u}),name+' · v1')
    await chooseMenuItem(page,sk.getByRole('button',{name:/^导入评测套件：/u}),name+'-check（1 例）')
    await sk.getByRole('button',{name:'建立导入提案'}).click()
   }
   await expect(sk.getByText('已固定的导入正文 · '+name+' · '+name+'-check')).toBeVisible()
  }
  await prepare('beta')
  await expect(sk.getByText('评测模型：magpie/'+model,{exact:false})).toContainText('每例向该模型发送 3 次请求')
  expect(posts.filter(p=>JSON.stringify(p.messages).includes('Summarize'))).toHaveLength(0)
  const sign=sk.getByRole('button',{name:'签核生效',exact:true})
  await sk.getByRole('button',{name:'运行可选沙箱评测'}).click()
  await expect(sign).toBeEnabled({timeout:18000})
  await prepare('alpha')
  await expect(sign).toBeEnabled()
  await sk.getByRole('button',{name:'运行可选沙箱评测'}).click()
  const picker=sk.getByRole('button',{name:/^提案：/u})
  try{
   await expect.poll(()=>holdA).toBeTruthy()
   await expect(picker).toBeDisabled()
  }finally{releaseA()}
  await expect(sign).toBeEnabled({timeout:18000})
  await expect(sk.getByText('Read only marker-in-import-123 alpha')).toBeVisible()
  await chooseMenuItem(page,picker,/导入 · beta · beta-check/u)
  await expect(sk.getByText('Read only marker-in-import-123 beta')).toBeVisible()
  await expect(sk.getByText('Read only marker-in-import-123 alpha')).toHaveCount(0)
  const evalCalls=posts.filter(p=>JSON.stringify(p.messages).includes('Summarize'))
  expect(evalCalls).toHaveLength(6)
  expect(evalCalls.filter(p=>JSON.stringify(p.messages).includes('marker-in-import-123'))).toHaveLength(2)
  for(const p of evalCalls){
   expect(p.tools??[]).toEqual([])
   expect(JSON.stringify(p.messages)).not.toContain('confirmed')
  }
  await sign.click()
  const db=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
  try{
   await expect(picker).toBeDisabled()
   await sk.getByRole('button',{name:'取消',exact:true}).click()
   expect(db.prepare('SELECT review_state FROM skill_bundles').all()).toEqual([{review_state:'draft'},{review_state:'draft'}])
   await expect(picker).toBeEnabled()
   await sign.click()
   await page.screenshot({path:info.outputPath('signature-prompt.png')})
   await sk.getByRole('button',{name:'确认签核',exact:true}).click()
   await expect(sk.getByText(/人工签核已完成/u)).toBeVisible()
   expect(db.prepare('SELECT review_state,version,scope_label FROM skill_bundles ORDER BY version,scope_label').all()).toEqual([
    {review_state:'draft',version:1,scope_label:'alpha'},
    {review_state:'draft',version:1,scope_label:'beta'},
    {review_state:'active',version:2,scope_label:'beta'},
   ])
   expect(db.prepare('SELECT 1 FROM rsi_session_skills').all()).toEqual([])
   await sk.getByRole('row').filter({hasText:'v2'}).getByRole('button',{name:'只读查看'}).click()
   await page.getByRole('button',{name:'为运维助手启用',exact:true}).click()
   await expect(page.getByText('已为运维助手启用。')).toBeVisible()
   await page.screenshot({path:info.outputPath('explicitly-enabled.png')})
   expect(db.prepare('SELECT 1 FROM rsi_session_skills').all()).toHaveLength(1)
   expect(db.prepare('SELECT 1 FROM ops_operations').all()).toEqual([])
   expect(db.prepare('SELECT 1 FROM mcp_connection_calls').all()).toEqual([])
   expect(badRequests).toEqual([])
  }finally{db.close()}
 }catch(e){throw Error('Skill replay fixture failed: '+host?.logs().slice(-4200),{cause:e})}
 finally{
  releaseA();await host?.close()
  if(server.listening){const done=new Promise<void>(resolve=>server.close(()=>resolve()));server.closeAllConnections();await done}
  await profile.close()
 }
})
