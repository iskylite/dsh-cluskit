import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {assistantIdentity,openWithAuth,privateProfile,startHost} from './m9-support.ts'

test('offline messages stay deferred until the owner selects two across pages and retries them',async({page,context},info)=>{
 const profile=await privateProfile(),model='retry-selection',provider='local-retry'
 const calls:string[][]=[],faults:string[]=[]
 const peer=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer local-only'){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const b of req)chunks.push(Buffer.from(b))
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
   const router=body.tools?.some((t:any)=>t.function?.name==='assistant_router_propose')
   const base={id:'retry-'+calls.length,object:'chat.completion.chunk',created:1,model}
   let delta:object={role:'assistant',content:'隔离测试'}
   if(router){
    const batch=[...body.messages].reverse().flatMap((m:any)=>{
     if(m.role!=='user')return []
     try{
      const q=JSON.parse(typeof m.content==='string'?m.content:m.content.map((b:any)=>b.text??'').join(''))
      return Array.isArray(q.inputs)?[q]:[]
     }catch{return []}
    })[0]
    calls.push(batch.inputs.map((i:any)=>i.content))
    const decisions=batch.inputs.map((i:any)=>({inputId:i.inputId,intents:[{kind:'reply',quote:i.content,reply:'回复 '+i.content}]}))
    delta={role:'assistant',tool_calls:[{index:0,id:'selected-'+calls.length,type:'function',function:{name:'assistant_router_propose',arguments:JSON.stringify({decisions})}}]}
   }else if(!JSON.stringify(body.messages).includes('Generate the session title'))throw Error('unexpected non-Router request')
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:router?'tool_calls':'stop'}],usage:{prompt_tokens:80,completion_tokens:28,total_tokens:108}})+'\n\n')
   res.end('data: [DONE]\n\n')
  }catch(error){faults.push(error instanceof Error?error.message:'fixture failed');res.destroy()}
 })
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 const deferred=()=>{
  const db=new DatabaseSync(join(profile.home,'cluskit/ops.db'),{readOnly:true})
  try{return db.prepare('SELECT input_id FROM router_deferred_inputs WHERE released_at IS NULL ORDER BY created_at,input_id').all().map(r=>String(r.input_id))}
  finally{db.close()}
 }
 try{
  await new Promise<void>((resolve,reject)=>peer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const addr=peer.address();if(!addr||typeof addr==='string')throw Error('loopback unavailable')
  await writeFile(join(profile.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-pi-ai',config:{providers:{
   [provider]:{displayName:'Local retry',api:'openai-completions',baseURL:'http://127.0.0.1:'+addr.port+'/v1',apiKeyEnv:'CLUSKIT_RETRY_FIXTURE',
    models:[{id:model,name:model,contextWindow:65536,input:['text']}]},
  }}}]),{flag:'wx',mode:0o600})
  host=await startHost(profile,{CLUSKIT_RETRY_FIXTURE:'local-only'})
  await openWithAuth(page,context,host,true)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  await expect(page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')).toBeEditable({timeout:20000})
  const sessionId=assistantIdentity(profile.home)!
  async function rpc(method:string,request:object,ok=true){
   const response=await page.request.post(host!.origin+'/api/cluskit.ui/'+method,{headers:{origin:host!.origin},
    data:{type:'client-request',rpcId:randomUUID(),method:'cluskit.ui/'+method,payload:{args:{request}}}})
   const result=(await response.json()).result
   expect(result?.ok).toBe(ok)
   return result.value
  }
  const messages=Array.from({length:17},(_,i)=>'离线消息 '+String(i+1).padStart(2,'0'))
  for(const content of messages)await rpc('admitAssistant',{sessionId,clientMessageId:randomUUID(),content})
  const initial=deferred()
  expect(initial).toHaveLength(17)
  const statuses=page.locator('[data-chat-flow-kind="user"] [data-cluskit-message-status]')
  await expect(statuses.filter({hasText:'已保存，设置模型后可重试'})).toHaveCount(17,{timeout:15000})
  await expect(page.getByRole('region',{name:'助手判断状态'})).toHaveCount(0)
  await expect(page.locator('.cluskit-composer [data-cluskit-message-status]')).toHaveCount(0)
  await expect(statuses.getByRole('button',{name:'重试此消息'})).toHaveCount(0)
  await expect(statuses.getByRole('button',{name:/查看报错/u})).toHaveCount(17)
  const policy=await rpc('policySettings',{}),route={provider,model}
  await rpc('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  await expect(statuses.filter({hasText:'设置模型后可重试'})).toHaveCount(0,{timeout:15000})
  const open=statuses.getByRole('button',{name:'批量管理 (17)'})
  await expect(open).toHaveCount(1,{timeout:15000})
  await expect(statuses.getByRole('button',{name:'重试此消息'})).toHaveCount(17)
  await expect(page.locator('[data-chat-flow-kind="user"]').filter({hasText:messages[16]!}).getByRole('button',{name:'批量管理 (17)'})).toBeVisible()
  await open.click()
  const pane=page.locator('[data-cluskit-dock-tab="cluskit-router-recovery"]')
  await expect(pane).toHaveAccessibleName('消息处理记录')
  await expect(pane.getByRole('checkbox')).toHaveCount(16)
  const retry=pane.getByRole('button',{name:'重试所选消息',exact:true})
  await expect(retry).toBeDisabled()
  await pane.getByRole('checkbox',{name:messages[1]!,exact:true}).check()
  await pane.getByRole('button',{name:'下一页'}).click()
  await expect(pane.getByRole('checkbox')).toHaveCount(1)
  await pane.getByRole('checkbox',{name:messages[16]!,exact:true}).check()
  await expect(pane).toContainText('已选 2/16')
  await page.screenshot({path:info.outputPath('selected.png'),animations:'disabled'})
  expect(calls).toEqual([]);expect(deferred()).toEqual(initial)
  const [post]=await Promise.all([page.waitForRequest('**/api/cluskit.ui/retryAssistant'),retry.click()])
  const command=post.postDataJSON().payload.args.request
  expect(command.inputIds).toEqual([initial[1],initial[16]])
  for(const i of [1,16])await expect(page.getByText('回复 '+messages[i],{exact:true})).toBeVisible({timeout:20000})
  expect(deferred()).toEqual(initial.filter(id=>!command.inputIds.includes(id)))
  await expect(statuses).toHaveCount(15,{timeout:10000})
  for(const i of [1,16])await expect(page.locator('[data-chat-flow-kind="user"]').filter({hasText:messages[i]!}).locator('[data-cluskit-message-status]')).toHaveCount(0)
  // Direct per-message retry right below the bubble without using the side pane.
  const directBubble=page.locator('[data-chat-flow-kind="user"]').filter({hasText:messages[2]!})
  const [directPost]=await Promise.all([page.waitForRequest('**/api/cluskit.ui/retryAssistant'),directBubble.getByRole('button',{name:'重试此消息',exact:true}).click()])
  expect(directPost.postDataJSON().payload.args.request.inputIds).toEqual([initial[2]])
  await expect(page.getByText('回复 '+messages[2],{exact:true})).toBeVisible({timeout:20000})
  await expect(directBubble.locator('[data-cluskit-message-status]')).toHaveCount(0,{timeout:10000})
  expect(deferred()).toEqual(initial.filter(id=>!command.inputIds.includes(id)&&id!==initial[2]))
  await rpc('retryAssistant',{...command,requestKey:randomUUID()},false)
  expect(calls).toEqual([[messages[1]],[messages[16]],[messages[2]]]);expect(faults).toEqual([])
 }catch(error){await page.screenshot({path:info.outputPath('failure.png'),timeout:5000}).catch(()=>{});throw error}
 finally{await host?.close();if(peer.listening){const done=new Promise<void>(resolve=>peer.close(()=>resolve()));peer.closeAllConnections();await done}await profile.close()}
})
