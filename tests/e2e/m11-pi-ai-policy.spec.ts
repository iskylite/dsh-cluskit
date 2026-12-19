import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {chooseMenuItem} from './native-controls.ts'
import {awaitNativeWorkspace,openSettingsPage,policyProposal} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'

test('G7 pi-ai: 自定义兼容提供方可试答、保存并在下一回合按明确上限发送',async({page,context})=>{
 const profile=await privateProfile(), model='scnetx-apan/deepseek-v4-pro-0813', credential='loopback-pi-ai-test-only'
 const prompt='pi-ai 网关模型下一回合测试',reply='PI-AI 下回合回执'
 const posts:Array<{model:string;max_tokens?:number;max_completion_tokens?:number;tools?:unknown[];messages:unknown}>=[], badRequests:string[]=[]
 const server=createServer(async(req,res)=>{
  try{
   const chunks:Buffer[]=[]
   for await(const c of req)chunks.push(Buffer.from(c))
   if(req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer '+credential){
    badRequests.push((req.method??'')+' '+(req.url??''));res.writeHead(404).end();return
   }
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   const messageBytes=JSON.stringify(body.messages)
   const title=messageBytes.includes('Generate the session title from this JSON array of human messages:')
   if(!title)posts.push(body)
   const router=body.tools?.some((tool:{function?:{name:string}})=>tool.function?.name==='assistant_router_propose')
   const delta=router?{role:'assistant',tool_calls:[{index:0,id:'pi-policy-proposal',type:'function',
    function:{name:'assistant_router_propose',arguments:JSON.stringify(policyProposal(body.messages,prompt,reply))}}]}:
    {role:'assistant',content:title?'隔离网关标题':'OK'}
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
  host=await startHost(profile,{CLUSKIT_PI_AI_TEST:credential})
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await openAssistant(page)
  await openSettingsPage(page,'policy',{settleFirstRun:true})
  const policy=page.getByTestId('cluskit-policy-settings')
  await chooseMenuItem(page,policy.getByRole('button',{name:/^默认调度模式：/u}),'单模型')
  await chooseMenuItem(page,policy.getByRole('button',{name:/^2\. 任务执行模型(?:（Worker）)?(?:：|$)/u}),/^V4 Pro 0813 fixture · Magpie Fixture$/u)
  await chooseMenuItem(page,policy.getByRole('button',{name:/^3\. 评测与提炼模型(?:（Eval）)?(?:：|$)/u}),/^V4 Pro 0813 fixture · Magpie Fixture$/u)
  await policy.getByRole('button',{name:'测试连通性'}).click()
  await expect(policy.getByRole('group',{name:'确认测试连通性'})).toContainText('将向所选模型发送')
  expect(posts).toHaveLength(0)
  await policy.getByRole('button',{name:'确认发送测试'}).click()
  await expect(policy.getByRole('list',{name:'连通性结果'})).toContainText('收到实际回复',{timeout:20000})
  await expect(policy.getByRole('list',{name:'连通性结果'})).toContainText(/2\. 任务执行模型(?:（Worker）)?、3\. 评测与提炼模型(?:（Eval）)?：收到实际回复/u)
  expect(posts).toHaveLength(1)
  expect(posts[0]!.model).toBe(model)
  expect(posts[0]!.max_tokens??posts[0]!.max_completion_tokens).toBe(256)
  expect(posts[0]!.tools??[]).toEqual([])
  expect(JSON.stringify(posts[0]!.messages)).not.toContain('经授权的运维上下文')

  await policy.getByRole('button',{name:/保存策略/}).click()
  await expect(policy.getByText(/策略已保存/)).toBeVisible()
  await page.keyboard.press('Escape')
  const composer=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(composer).toBeEditable()
  await composer.fill(prompt)
  await composer.press('Enter')
  await expect(page.getByText(reply,{exact:true})).toBeVisible({timeout:25000})
  expect(posts).toHaveLength(2)
  expect(posts[1]!.model).toBe(model)
  expect(posts[1]!.max_tokens??posts[1]!.max_completion_tokens).toBe(4096)
  expect(JSON.stringify(posts[1]!.messages)).toContain('内部Router批次索引')
  expect(posts[1]!.tools).toContainEqual(expect.objectContaining({function:expect.objectContaining({name:'assistant_router_propose'})}))
  expect(badRequests).toEqual([])
  const db=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT state FROM router_model_charges').all()).toEqual([{state:'known'}])
   expect(db.prepare("SELECT worker_model_ref AS worker FROM model_routing_policies WHERE is_active_assistant=1").get()).toMatchObject({worker:'magpie/'+model})
   expect(db.prepare('SELECT t.decision,t.output_tokens,t.payload_sha=w.envelope_sha256 AS matches_envelope FROM rsi_transport_proofs t JOIN rsi_wire_attempts w USING(attempt_id) WHERE w.provider=?').all('magpie'))
    .toEqual([{decision:'armed',output_tokens:4096,matches_envelope:1}])
  }finally{db.close()}
 }catch(e){throw Error('pi-ai policy fixture failed: '+host?.logs().slice(-4200),{cause:e})}
 finally{
  await host?.close()
  if(server.listening){const done=new Promise<void>(resolve=>server.close(()=>resolve()));server.closeAllConnections();await done}
  await profile.close()
 }
})
