import {openCardReview} from './card-review-support.ts'
import {expect,type Page,type Locator} from '@playwright/test'
import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {invoke} from './m10-support.ts'

// Only intent classification is synthetic. Production code resolves the literal
// target/profile, commits the draft and projects its card into the real Session.
export async function benchmarkRouter(){
 const provider='proposal-local',model='proposal-router',credential='local-proposal-only',routed:string[]=[]
 const peer=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer '+credential){res.writeHead(404).end();return}
  const chunks:Buffer[]=[];for await(const b of req)chunks.push(Buffer.from(b))
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),tools=body.tools?.map((t:any)=>t.function?.name??t.name)??[]
  let delta:object={role:'assistant',content:'基准预演'},finish='stop'
  if(tools.includes('assistant_router_propose')){
   const inputs=[...body.messages].reverse().flatMap(message=>{
    if(message.role!=='user')return []
    const text=typeof message.content==='string'?message.content:message.content.map((b:any)=>b.text??'').join('')
    try{const data=JSON.parse(text),items=data.frozenBatch?.inputs??data.inputs;return Array.isArray(items)?[items]:[]}catch{return []}
   })[0]??[]
   const decisions=inputs.map((i:{inputId:string;content:string})=>{
    routed.push(i.content)
    return {inputId:i.inputId,intents:[{kind:'accept',quote:i.content,benchmarkDraft:true}]}
   })
   delta={role:'assistant',tool_calls:[{index:0,id:'router-'+routed.length,type:'function',function:{name:'assistant_router_propose',arguments:JSON.stringify({decisions})}}]}
   finish='tool_calls'
  }
  const base={id:'proposal-'+routed.length,object:'chat.completion.chunk',created:1,model}
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta,finish_reason:null}]})+'\n\n')
  res.write('data: '+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:finish}],usage:{prompt_tokens:32,completion_tokens:16,total_tokens:48}})+'\n\n')
  res.end('data: [DONE]\n\n')
 })
  await new Promise<void>((yes,no)=>peer.once('error',no).listen(0,'127.0.0.1',yes))
  const addr=peer.address();if(!addr||typeof addr==='string')throw Error('loopback failed')
 return {
  patch:{id:'llm-pi-ai',config:{providers:{[provider]:{displayName:'Local router fixture',api:'openai-completions',baseURL:'http://127.0.0.1:'+addr.port+'/v1',apiKeyEnv:'CLUSKIT_PROPOSAL_TEST',models:[{id:model,name:'Local planning fixture',contextWindow:65536,input:['text']}]}}}},
  env:{CLUSKIT_PROPOSAL_TEST:credential},routed,
  async configure(page:Page){
  const policy=await invoke<{revision:number}>(page,'cluskit.ui/policySettings',{}),route={provider,model}
  await invoke(page,'cluskit.ui/savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  },
  async close(){peer.closeAllConnections();await new Promise<void>(r=>peer.close(()=>r()))},
 }
}

export async function submitBenchmark(page:Page,sessionId:string,text:string){
 await page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]').fill(text)
 const [response]=await Promise.all([
  page.waitForResponse(r=>r.url().endsWith('/api/cluskit.ui/admitAssistant')&&r.request().method()==='POST'),
  page.locator('.cluskit-composer').getByRole('button',{name:/^(发送(?:消息)?|Send(?: message)?)$/i}).click(),
 ])
 const request=response.request().postDataJSON().payload.args.request
 expect(request).toMatchObject({sessionId,content:text,clientMessageId:expect.any(String)})
 expect(request.taskId).toBeUndefined()
 const {result}=await response.json()
 expect(result).toMatchObject({ok:true,value:{duplicate:false,admissionId:expect.any(String),inputId:expect.any(String)}})
 return {request,inputId:String(result.value.inputId),admissionId:String(result.value.admissionId)}
}

type Context={home:string;sessionId:string;prompt:string;targetRef:string;profileId:string}
export async function benchmarkInputCard(page:Page,q:Context){
 const counts=()=>{
  const db=new DatabaseSync(join(q.home,'cluskit/ops.db'),{readOnly:true})
  try{return ['benchmark_runs','action_owner_commands','work_mandates','ops_operations','physical_holds','task_runs','run_assignments','run_model_charges'].map(t=>db.prepare('SELECT COUNT(*) AS n FROM '+t).get()!.n)}
  finally{db.close()}
 }
 const before=counts(),assertNoStart=()=>expect(counts()).toEqual(before)
 const {request,inputId,admissionId}=await submitBenchmark(page,q.sessionId,q.prompt)
 const card=page.locator('[data-action-card]').filter({hasText:'基准测试预演'}).filter({hasText:q.profileId+' · v1'})
 await expect(card).toBeVisible({timeout:20000})
 const cardId=await card.getAttribute('data-action-card')
 if(!cardId||!cardId.startsWith('cluskit-card-'))throw Error('native_benchmark_card_id_missing')
 const reviewPane=await openCardReview(page,cardId)
 await expect(reviewPane).toContainText('授权后才会生成本次完整预演，尚未发送设备请求。')
 const drafts=()=>{
  const db=new DatabaseSync(join(q.home,'cluskit/ops.db'),{readOnly:true})
  try{return db.prepare("SELECT p.task_id,p.draft_id,p.input_json,p.presented_at,i.input_id,i.fragment_content FROM benchmark_plan_previews p JOIN assistant_inputs i ON i.task_id=p.task_id AND p.origin_call_id='assistant-benchmark-input:'||i.input_id WHERE i.parent_input_id=? AND p.session_id=?").all(inputId,q.sessionId)}
  finally{db.close()}
 }
 await expect.poll(drafts).toMatchObject([{presented_at:expect.any(Number),fragment_content:q.prompt}])
 const row=drafts()[0]!,saved={taskId:String(row.task_id),draftId:String(row.draft_id),inputId:String(row.input_id)}
 expect(JSON.parse(String(row.input_json))).toMatchObject({taskId:saved.taskId,profileId:q.profileId,version:1,targetRef:q.targetRef})
 // Duplicate probes are deliberately AFTER the native projection. An offer RPC
 // must never manufacture the initial card to make the UI test pass.
 const duplicateDraft=await invoke(page,'cluskit.ui/admitAssistant',request)
 expect(duplicateDraft).toMatchObject({inputId,admissionId,duplicate:true})
 const replay=await invoke(page,'cluskit.ui/offerCard',{sessionId:q.sessionId,action:'cluskit.benchmark.preview',draftId:saved.draftId})
 expect(replay).toMatchObject({cardId});expect(drafts()).toEqual([row]);await expect(card).toHaveCount(1)
 expect(await invoke(page,'cluskit.ui/cardView',{sessionId:q.sessionId,cardId})).toMatchObject({state:'open',subject:{taskId:saved.taskId},facts:{protocol:2,domainReady:false}})
 assertNoStart()
 return {cardId,summary:card,reviewPane,saved,draftRequest:request,duplicateDraft,assertNoStart}
}

// Publishing a provider must not approve the task or take a physical hold.
export async function reviewBenchmarkProvider(page:Page,card:Locator,cardId:string,sessionId:string,first:boolean){
 const review=card.getByRole('button',{name:'审核当前基准执行端',exact:true})
 const authorize=card.getByRole('button',{name:'授权并预演本次基准',exact:true})
 if(first){
  await expect(review).toBeVisible()
  await expect(authorize).toHaveCount(0)
  await review.click()
  const modal=page.getByRole('dialog',{name:'审核当前基准执行端',exact:true})
  await expect(modal.getByText('现场能力尚未验证；须按原始测量证据核验，作业退出不等于质量通过。',{exact:true})).toBeVisible()
  await expect(modal).toContainText('benchmark.execute')
  const [response]=await Promise.all([
   page.waitForResponse(r=>r.url().endsWith('/api/cluskit.ui/actCard')&&r.request().postDataJSON()?.payload?.args?.request?.verb==='publish_benchmark_provider'),
   modal.getByRole('button',{name:'确认发布基准能力',exact:true}).click(),
  ])
  expect(response.request().postDataJSON().payload.args.request).toMatchObject({sessionId,cardId,payload:{previewDigest:expect.stringMatching(/^[a-f0-9]{64}$/u)}})
  expect((await response.json()).result).toMatchObject({ok:true,value:{status:'settled',decision:{phase:'refreshed'}}})
  await expect(modal).toHaveCount(0)
 }
 await expect(authorize).toBeVisible()
 await expect(review).toHaveCount(0)
 await expect(card).toHaveAttribute('data-review-card',cardId)
 await expect(page.locator('section[data-action-card='+JSON.stringify(cardId)+']')).toHaveCount(1)
 expect(await invoke(page,'cluskit.ui/cardView',{sessionId,cardId})).toMatchObject({state:'open',actions:['authorize_benchmark_work','request_revise'],facts:{domainReady:false}})
}
