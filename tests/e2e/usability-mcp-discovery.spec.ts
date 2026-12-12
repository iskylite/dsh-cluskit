import {openCardReview} from './card-review-support.ts'
import {expect,test} from '@playwright/test'
import {openSettingsPage,policyProposal} from './m11-support.ts'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const prompt='准备 synthetic 只读资产发现计划，等待本人核准来源和范围，不要直接扫描'
const proposed='已登记 synthetic 发现委托；计划必须由本人核准后才可扫描。'
const reviewPrompt='请在发现计划中核对 synthetic 和只读来源，核准后再发起扫描。'
type Block={type:string;text?:string;tool_use_id?:string;content?:unknown;is_error?:boolean}
const selection={connectionId:'',toolName:'scan_hosts',toolDigest:'',argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model'}

async function model(home:string){
 const calls:{tools:string[];name:string}[]=[]
 let request=0
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/messages'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const b=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {model:string;messages:Array<{content:string|Block[]}>;tools?:Array<{name:string}>}
   const blocks=b.messages.flatMap(m=>typeof m.content==='string'?[{type:'text',text:m.content}]:m.content)
   const has=(n:string)=>b.tools?.some(t=>t.name===n)
   const tools=b.tools?.map(t=>t.name)??[]
   let action:{id:string;name:string;args:object}|undefined
   if(has('assistant_router_propose')){
    const typed=policyProposal(b.messages,prompt,proposed)
    const inputId=typed.decisions[0]!.inputId
    action={id:'discovery-router',name:'assistant_router_propose',args:{decisions:[{inputId,intents:[{kind:'accept',quote:prompt,title:'synthetic 只读发现',reply:proposed}]}]}}
   }else if(has('assistant_worker_question')){
    if(!blocks.some(block=>block.text?.includes(prompt)))throw Error('missing frozen discovery scope')
    action={id:'discovery-worker',name:'assistant_worker_question',args:{requestKey:'owner-discovery-review',prompt:reviewPrompt}}
   }
   if(action)calls.push({tools,name:action.name})
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
   send('message_start',{message:{id:'msg_stage3_'+ ++request,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:24,output_tokens:0}}})
   send('content_block_start',{index:0,content_block:action?{type:'tool_use',id:action.id,name:action.name,input:{}}:{type:'text',text:''}})
   send('content_block_delta',{index:0,delta:action?{type:'input_json_delta',partial_json:JSON.stringify(action.args)}:{type:'text_delta',text:'本机模型夹具'}})
   send('content_block_stop',{index:0})
   send('message_delta',{delta:{stop_reason:action?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:12}})
   send('message_stop',{});res.end()
  }catch(e){res.destroy(e instanceof Error?e:Error('isolated test fixture error'))}
 })
 await new Promise<void>((ok,bad)=>server.once('error',bad).listen(0,'127.0.0.1',ok))
 const close=()=>new Promise<void>(ok=>{server.close(()=>ok());server.closeAllConnections()})
 try{
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('fixture model failed to listen')
  await writeFile(join(home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-deepseek',config:{
   baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],maxTokens:4096,thinking:'disabled',
   models:[{id:'deepseek-flash',name:'Local discovery test',contextWindow:131072,maxTokens:4096}],
  }}]),{flag:'wx',mode:0o600})
  return {calls,close}
 }catch(e){await close();throw e}
}
test('Stage 3: Router delegation, explicit owner-reviewed source, sealed third-party read and native candidate admission',async({page,context})=>{
 test.setTimeout(130_000)
 const p=await privateProfile(),peer=await model(p.home)
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined
 let phase='initial setup'
 const query=(sql:string)=>{
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{return db.prepare(sql).all()}finally{db.close()}
 }
 try{
  const sessionId=await arrangeG7Assistant(p.home)
  host=await startG7Host(p,g7Credential);await openWithAuth(page,context,host,true);await openAssistant(page)
  const configPath=join(p.dir,'options.json'),wire=join(p.dir,'wire.jsonl'),state=join(p.dir,'state.json'),command=join(p.dir,'third-party-mcp')
  const fixture=fileURLToPath(new URL('../fixtures/g3-discovery-stdio.mjs',import.meta.url))
  await writeFile(configPath,'{}',{mode:0o600});await writeFile(wire,'',{mode:0o600})
  await writeFile(command,`#!/bin/sh
export DSH_G3_CONTROL=${JSON.stringify(configPath)} DSH_G3_LOG=${JSON.stringify(wire)} DSH_G3_PROVIDER=${JSON.stringify(state)}
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)}
`,{mode:0o700})
  const config={transport:'stdio',command,args:[],env:[]}
  const checked=await invoke<{digest:string;config:object}>(page,'cluskit.mcp/preview',{config})
  const c=await invoke<{connectionId:string;revision:number}>(page,'cluskit.mcp/save',{name:'本机第三方盘点',config:checked.config,previewDigest:checked.digest})
  const catalog=await invoke<{tools:Array<{toolName:string;digest:string}>}>(page,'cluskit.mcp/syncTools',c)
  selection.connectionId=c.connectionId
  selection.toolDigest=catalog.tools.find(t=>t.toolName==='scan_hosts')!.digest
  phase='propose without a scan'
  await nativeComposer(page).fill(prompt)
  await page.getByRole('button',{name:/^Send message$|^发送消息$/i}).click()
  await expect(page.getByText(proposed,{exact:true})).toBeVisible({timeout:20_000})
  await expect.poll(()=>peer.calls.map(call=>call.name)).toEqual(['assistant_router_propose','assistant_worker_question'])
  expect(peer.calls.flatMap(c=>c.tools).filter(t=>t.startsWith('ops_propose_discovery')||t.startsWith('mcp__'))).toEqual([])
  expect(query('SELECT title FROM tasks')).toEqual([{title:'synthetic 只读发现'}])
  expect(query('SELECT id FROM discovery_plans')).toEqual([])
  expect(query('SELECT state FROM mcp_business_plan_drafts')).toEqual([])
  expect(await readFile(wire,'utf8')).toBe('')
  const owner=await invoke<{bindingRevision:number}>(page,'cluskit.ui/state',{sessionId})
  const approve=async(name:string)=>invoke(page,'cluskit.mcp/reviewToolSemantics',{...c,toolName:name,digest:catalog.tools.find(t=>t.toolName===name)!.digest,
   sessionId,expectedBindingRevision:owner.bindingRevision,requestKey:'stage3-review-'+name,expectedRevision:0,effect:'read',action:'fixture.discovery.'+name})
  phase='third-party reads require a reviewed source and explicit owner plan'
  const external={name:'第三方只读观察',sourceKind:'mcp_source',scope:{targets:['synthetic']},selection,cronExpr:'0 0 1 1 *',timezone:'UTC',misfirePolicy:'skip',enabled:false}
  await expect(invoke(page,'cluskit.ledger/saveDiscoveryToolPlan',external)).rejects.toThrow('mcp_semantics_review_required')
  expect(await readFile(wire,'utf8')).toBe('')
  await approve('scan_hosts')
  const frozen=await invoke<{planId:string;revision:number}>(page,'cluskit.ledger/saveDiscoveryToolPlan',external)
  expect(frozen.revision).toBe(1)
  expect(await readFile(wire,'utf8')).toBe('')
  const observed=await invoke<{leaseId:string}>(page,'cluskit.ledger/scanNow',{planId:frozen.planId,revision:frozen.revision,requestKey:'isolated-third-party'})
  await expect.poll(()=>query('SELECT lease_id,pending FROM discovery_mcp_results')).toEqual([{lease_id:observed.leaseId,pending:1}])
  const [sealed]=query('SELECT payload_json,payload_sha256 FROM discovery_mcp_results')
  expect(sealed!.payload_sha256).toBe(createHash('sha256').update(String(sealed!.payload_json)).digest('hex'))
  expect(JSON.parse(String(sealed!.payload_json))).toMatchObject({inventory:[{host:'synthetic',ip:'192.0.2.8',sn:'THIRD-PARTY-01'},{host:'other',ip:'192.0.2.9',sn:'THIRD-PARTY-02'}]})
  expect(query('SELECT status FROM discovery_candidates')).toEqual([])
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  const calls=async()=> (await readFile(wire,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
  expect(await calls()).toEqual([{name:'scan_hosts',args:{targets:['synthetic']}}])
  // Third-party evidence remains pending until a supported mapping is
  // approved. Never inject a mapping or call a retired display tool.
  phase='independent native source: real settings review before scanning'
  for(const name of ['discover','task_status','task_stream'])await approve(name)
  const modal=await openSettingsPage(page,'mcp',{settleFirstRun:true})
  const tool=modal.getByTestId('cluskit-discovery-settings')
  await tool.getByRole('button',{name:'发现计划',exact:true}).click()
  await tool.getByRole('button',{name:'新增发现计划'}).click()
  await tool.getByLabel('计划名称').fill('已核验来源的隔离发现')
  await tool.getByRole('button',{name:/^发现来源/u}).click()
  await page.getByRole('menuitem',{name:'本机第三方盘点',exact:true}).click()
  await tool.getByLabel('Cron（五段）').fill('0 0 1 1 *')
  await tool.getByLabel('目标主机名或 IPv4').fill('synthetic')
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  const reviewPlan=tool.getByRole('region',{name:'复核范围与发现来源'})
  await expect(reviewPlan).toContainText('synthetic')
  await expect(reviewPlan.getByRole('definition').filter({hasText:'已核对只读能力'})).toHaveCount(3)
  const save=reviewPlan.getByRole('button',{name:'确认保存发现计划'})
  await expect(save).toBeDisabled()
  await reviewPlan.getByRole('checkbox').check();await save.click()
  await expect(tool.getByRole('status')).toContainText('计划已保存为停用')
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0)
  expect(await calls()).toHaveLength(1)
  const [plan]=query("SELECT id,revision FROM discovery_plans WHERE name='已核验来源的隔离发现'")
  expect(plan).toMatchObject({id:expect.any(String),revision:1})
  const run=await invoke<{leaseId:string}>(page,'cluskit.ledger/scanNow',{planId:plan!.id,revision:plan!.revision,requestKey:'isolated-scan-control'})
  await expect.poll(()=>query('SELECT batch_id,status FROM discovery_candidates')).toEqual([{batch_id:run.leaseId,status:'ready'}])
  expect(run.leaseId).not.toBe(observed.leaseId)
  expect((await calls()).filter(x=>x.name==='discover')).toMatchObject([{args:{nodes:'synthetic',sync:false,idempotency_key:expect.any(String)}}])
  expect((await calls()).filter(x=>x.name==='scan_hosts')).toHaveLength(1)
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  phase='validated native review card, no admission until owner decision'
  const review=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId,action:'cluskit.discovery.review',batchId:run.leaseId})
  const panel=await openCardReview(page,review.cardId)
  await expect(panel).toContainText('synthetic')
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  const box=panel.getByRole('checkbox');if(await box.count())await box.first().check()
  await panel.getByRole('button',{name:/^确认纳管/u}).click()
  await expect.poll(()=>query('SELECT status FROM discovery_candidates')).toEqual([{status:'admitted'}])
  expect(query('SELECT object_ref FROM ops_assets')).toHaveLength(1)
  expect(query('SELECT lease_id,pending,payload_sha256 FROM discovery_mcp_results')).toEqual([{lease_id:observed.leaseId,pending:1,payload_sha256:sealed!.payload_sha256}])
  expect(query('SELECT batch_id,status FROM discovery_candidates')).toEqual([{batch_id:run.leaseId,status:'admitted'}])
 }catch(e){throw Error('Stage 3 native discovery at '+phase+': '+(host?.logs().slice(-4500)??''),{cause:e})}
 finally{await host?.close();await peer.close();await p.close()}
})
