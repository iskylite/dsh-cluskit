import {discoveryQueryReply} from '../../packages/plugin-ops-store/src/discovery-hint.ts'
import type {RouterQuerySnapshot} from '../../packages/plugin-ops-store/src/router-context.ts'
import {chooseMenuItem} from './native-controls.ts'
import {openCardReview} from './card-review-support.ts'
import {expect,test} from '@playwright/test'
import {openSettingsPage,policyProposal} from './m11-support.ts'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {openWithAuth,privateProfile} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const baselineQuestion='查配置是否与基线一致',groupBaseline='这些节点的配置符合基线吗？'
const mixedQuestion='这次发现实际查过哪几台？这些节点的配置是否符合基线？只用文字，不要重扫。'
const coverageOnly='这批发现成功了几台，哪些已纳管？只看刚才的回执，不要重新扫描。'
const altCount='只看本次回执，已纳管了几台？'
const mixedAction=coverageOnly+'然后把这两台都纳管。'
const follow='这批发现成功了几台，为什么只出现一台？'
const prompt='准备 synthetic 只读资产发现计划，等待本人核准来源和范围，不要直接扫描'
const proposed='已登记 synthetic 发现委托；计划必须由本人核准后才可扫描。'
const reviewPrompt='请在发现计划中核对 synthetic 和只读来源，核准后再发起扫描。'
type Block={type:string;text?:string;tool_use_id?:string;content?:unknown;is_error?:boolean}
const selection={connectionId:'',toolName:'scan_hosts',toolDigest:'',argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model'}

async function model(home:string,question=prompt,searchOnly=false){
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
    const users=blocks.flatMap(b=>{try{return [JSON.parse(b.text??'')]}catch{return []}})
    const live=users.findLast(u=>Array.isArray(u?.inputs))?.inputs?.[0]
    if(live?.content===coverageOnly||live?.content===altCount||live?.content===mixedAction){
     if(!live.referenceTaskId)throw Error('missing explicit task reference')
     const done=(id:string)=>blocks.some(b=>b.type==='tool_result'&&b.tool_use_id===id&&!b.is_error)
     if(!done('find-receipt'))action={id:'find-receipt',name:'assistant_router_search',args:{query:live.referenceTaskId}}
     else if(!searchOnly&&!done('read-receipt'))action={id:'read-receipt',name:'assistant_router_read',args:{ref:{kind:'task',id:live.referenceTaskId}}}
     else calls.push({tools,name:'untrusted-text-stop'})
    }else if(live?.content===follow||live?.content===baselineQuestion||live?.content===groupBaseline||live?.content===mixedQuestion){
     if(!live.referenceTaskId)throw Error('expected explicit owner task reference')
     const found=blocks.findLast(b=>b.type==='tool_result'&&b.tool_use_id==='lookup-discovery')
     const result=found?JSON.parse(typeof found.content==='string'?found.content:(found.content as Block[])[0]!.text!):null
     action=result?{id:'query-discovery',name:'assistant_router_propose',args:{decisions:[{inputId:live.inputId,intents:[{kind:'query',quote:live.content,querySnapshotId:result.snapshotId}]}]}}:
      {id:'lookup-discovery',name:'assistant_router_search',args:{query:live.referenceTaskId}}
    }else{
     const typed=policyProposal(b.messages,question,proposed)
     const inputId=typed.decisions[0]!.inputId
     action={id:'discovery-router',name:'assistant_router_propose',args:{decisions:[{inputId,intents:[{kind:'accept',quote:question,title:'synthetic 只读发现',reply:proposed}]}]}}
    }
   }else if(has('assistant_worker_question')){
    if(!blocks.some(block=>block.text?.includes(question)))throw Error('missing frozen discovery scope')
    action={id:'discovery-worker',name:'assistant_worker_question',args:{requestKey:'owner-discovery-review',prompt:question===prompt?reviewPrompt:'材料为空，请重贴计划原文、路径、摘要和目标。',...question===prompt?{}:{options:['已批准','补交附件']}}}
   }
   if(action)calls.push({tools,name:action.name})
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
   send('message_start',{message:{id:'msg_stage3_'+ ++request,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:24,output_tokens:0}}})
   send('content_block_start',{index:0,content_block:action?{type:'tool_use',id:action.id,name:action.name,input:{}}:{type:'text',text:''}})
   send('content_block_delta',{index:0,delta:action?{type:'input_json_delta',partial_json:JSON.stringify(action.args)}:{type:'text_delta',text:calls.at(-1)?.name==='untrusted-text-stop'?'已纳管 99 台':'本机模型夹具'}})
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
  phase='select the local model explicitly in the assistant policy'
  const policy=await openSettingsPage(page,'policy',{settleFirstRun:true})
  const settings=policy.getByTestId('cluskit-policy-settings')
  const mode=settings.getByRole('button',{name:/^默认调度模式：/})
  if(!(await mode.innerText()).includes('单模型'))await chooseMenuItem(page,mode,'单模型')
  await chooseMenuItem(page,settings.getByRole('button',{name:/^执行模型(?:：|$)/}),/deepseek-flash|Local discovery test/i)
  await settings.getByRole('button',{name:/保存策略/}).click()
  await expect(settings.getByText(/策略已保存/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(policy).toHaveCount(0)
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
  const editor=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(editor).toBeEditable()
  await editor.fill(prompt)
  await editor.press('Enter')
  // An accepted intent is projected from committed task state, not model prose.
  await expect(page.getByText('已创建任务，等待处理。',{exact:true})).toBeVisible({timeout:20_000})
  await expect(page.getByText('等待用户决定：'+reviewPrompt,{exact:true})).toBeVisible({timeout:20_000})
  expect(query("SELECT json_extract(raw_text,'$.decisions[0].intents[0].reply') AS reply FROM router_proposals")).toEqual([{reply:proposed}])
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

for(const outcome of ['receipt-close','batch','batch-text-search','batch-text-stop','batch-text-mixed','batch-text-partial','batch-partial','batch-baseline','batch-baseline-group','batch-baseline-mixed','batch-mismatch','batch-drift','batch-lost','batch-order','batch-replaced','batch-missing','batch-version','deferred','ready','lost','drift','once','timer-off','timer-on','missing-plan'] as const)test('已审资产计划：自然语言定位，不自动执行，复核后只出示本次原回执 '+outcome,async({page,context})=>{
 test.setTimeout(130_000)
 const mixed=outcome==='batch-baseline-mixed'
 const baseline=mixed||outcome==='batch-baseline'||outcome==='batch-baseline-group'
 const searchOnly=outcome==='batch-text-search'
 const receiptStop=searchOnly||outcome==='batch-text-stop'||outcome==='batch-text-mixed'||outcome==='batch-text-partial'
 const partial=outcome==='batch-partial'||outcome==='batch-text-partial'||baseline
 const batch=outcome.startsWith('batch')
 const manual=outcome==='receipt-close'||batch||outcome==='once'||outcome==='deferred'||outcome==='timer-on'
 const enabled=outcome!=='receipt-close'&&!batch&&outcome!=='once'&&outcome!=='deferred'&&outcome!=='timer-off'
 const target=batch?'192.0.2.8、192.0.2.9':manual?'192.0.2.8':'synthetic'
 const requested=outcome==='batch-order'?'192.0.2.9、192.0.2.8':outcome==='batch-missing'?'192.0.2.8':outcome==='batch-replaced'?'192.0.2.8、192.0.2.89':target
 const prompt='请按发现计划「'+(outcome==='missing-plan'?'未登记计划':'已核验来源的隔离发现')+'」第 '+(outcome==='batch-version'?2:1)+' 版'+(manual?'单次':'')+'核对资产 '+requested
 const details=(batch?'带内 2 个目标（按已审核计划顺序）：':'带内单目标 ')+target
 const p=await privateProfile(),peer=await model(p.home,prompt,searchOnly)
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined
 let phase='initial setup'
 const query=(sql:string)=>{
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{return db.prepare(sql).all()}finally{db.close()}
 }
 try{
  const sessionId=await arrangeG7Assistant(p.home)
  host=await startG7Host(p,g7Credential);await openWithAuth(page,context,host,true);await openAssistant(page)
  phase='select the local model explicitly in the assistant policy'
  const policy=await openSettingsPage(page,'policy',{settleFirstRun:true})
  const settings=policy.getByTestId('cluskit-policy-settings')
  const mode=settings.getByRole('button',{name:/^默认调度模式：/})
  if(!(await mode.innerText()).includes('单模型'))await chooseMenuItem(page,mode,'单模型')
  await chooseMenuItem(page,settings.getByRole('button',{name:/^执行模型(?:：|$)/}),/deepseek-flash|Local discovery test/i)
  await settings.getByRole('button',{name:/保存策略/}).click()
  await expect(settings.getByText(/策略已保存/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(policy).toHaveCount(0)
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
  const owner=await invoke<{bindingRevision:number}>(page,'cluskit.ui/state',{sessionId})
  const approve=async(name:string)=>invoke(page,'cluskit.mcp/reviewToolSemantics',{...c,toolName:name,digest:catalog.tools.find(t=>t.toolName===name)!.digest,
   sessionId,expectedBindingRevision:owner.bindingRevision,requestKey:'stage3-review-'+name,expectedRevision:0,effect:'read',action:'fixture.discovery.'+name})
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
  await tool.getByLabel('目标主机名或 IPv4').fill(target.replaceAll('、',','))
  const timer=tool.getByRole('checkbox',{name:'保存后启用定时发现'})
  await expect(timer).not.toBeChecked()
  if(enabled)await timer.check()
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  const reviewPlan=tool.getByRole('region',{name:'复核范围与发现来源'})
  await expect(reviewPlan).toContainText(target)
  await expect(reviewPlan.getByRole('definition').filter({hasText:'已核对只读能力'})).toHaveCount(3)
  const save=reviewPlan.getByRole('button',{name:'确认保存发现计划'})
  await expect(save).toBeDisabled()
  await reviewPlan.getByRole('checkbox').check();await save.click()
  await expect(tool.getByRole('status')).toContainText(enabled?'计划已保存，按所选时区和时间运行。':'计划已保存为停用。未发起发现。')
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0)
  expect(await readFile(wire,'utf8')).toBe('')
  const [plan]=query("SELECT id,revision,enabled FROM discovery_plans WHERE name='已核验来源的隔离发现'")
  expect(plan).toMatchObject({id:expect.any(String),revision:1,enabled:Number(enabled)})
  phase='propose without a scan'
  const editor=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(editor).toBeEditable()
  await editor.fill(prompt)
  await editor.press('Enter')
  // An accepted intent is projected from committed task state, not model prose.
  await expect(page.getByText('已创建任务，等待处理。',{exact:true})).toBeVisible({timeout:20_000})
  const reviewNotice='请在任务详情核对发现计划的来源、版本和目标。发起扫描须另行确认。'
  await expect(page.getByText('等待用户决定：'+reviewNotice,{exact:true})).toBeVisible({timeout:20_000})
  expect(query('SELECT state,prompt,options_json,answer FROM run_questions')).toEqual([{state:'pending',prompt:reviewNotice,options_json:'[]',answer:null}])
  expect(query("SELECT json_extract(raw_text,'$.decisions[0].intents[0].reply') AS reply FROM router_proposals")).toEqual([{reply:proposed}])
  await expect.poll(()=>peer.calls.map(call=>call.name)).toEqual(['assistant_router_propose','assistant_worker_question'])
  expect(peer.calls.flatMap(c=>c.tools).filter(t=>t.startsWith('ops_propose_discovery')||t.startsWith('mcp__'))).toEqual([])
  expect(query('SELECT title FROM tasks')).toEqual([{title:'synthetic 只读发现'}])

  phase='owner opens the existing reviewed task in the asset ledger'
  const todo=page.getByTestId('cluskit-todo-panel')
  const fold=todo.getByRole('button').filter({hasText:/任务|事项/u}).first()
  if(await fold.getAttribute('aria-expanded')==='false')await fold.click()
  await todo.getByRole('button',{name:'查看详情：synthetic 只读发现',exact:true}).click()
  const right=page.locator('[data-sidebar-right-session]')
  if(outcome==='missing-plan'||outcome==='timer-off'||outcome==='timer-on'||outcome==='batch-replaced'||outcome==='batch-missing'||outcome==='batch-version'){
   if(batch)await expect(right.getByText(outcome==='batch-version'?/版本不符/u:/目标不符/u)).toBeVisible()
   await expect(right.getByText(/没有匹配的计划/u)).toBeVisible()
   await expect(right.getByRole('button',{name:'核对资产发现计划'})).toHaveCount(0)
   expect(query('SELECT lease_id FROM discovery_scan_leases')).toEqual([])
   expect(await readFile(wire,'utf8')).toBe('')
   return
  }
  await right.getByRole('button',{name:'核对资产发现计划'}).click({timeout:10000})
  const ledger=right.locator('[data-cluskit-dock-tab="cluskit-asset-topology"]')
  await expect(ledger).toContainText('第 1 版 · 本机第三方盘点（连接版本 1） · '+details)
  const scan=ledger.getByRole('button',{name:'发起一次即时发现'})
  await scan.click()
  const dialog=page.getByRole('dialog').filter({hasText:'发起即时发现'})
  await expect(dialog).toContainText(details)
  if(manual)await expect(dialog).toContainText('只读一次，定时发现保持停用')
  await dialog.getByRole('button',{name:'取消'}).click()
  expect(await readFile(wire,'utf8')).toBe('')
  expect(query('SELECT lease_id FROM discovery_scan_leases')).toEqual([])
  // Read-only boundary checks on host-created state. A task search on
  // its own is never evidence of a discovery receipt or an owner reference.
  const id=String(query('SELECT id FROM tasks')[0]!.id)
  const project=(options:{sessionId:string;referenceTaskId?:string},snapshot:RouterQuerySnapshot)=>{
   const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
   try{return discoveryQueryReply(db,options,snapshot)}finally{db.close()}
  }
  if(partial){
   const ref={kind:'task' as const,id,taskId:id,depth:0,sha256:'unused',bytes:0}
   expect(project({sessionId,referenceTaskId:id},{snapshotId:'preflight',kind:'search',result:{},refs:[ref],generation:1})).toBeUndefined()
  }
  phase='only the existing confirmation creates a lease'
  await scan.click()
  if(outcome==='drift'||outcome==='batch-drift'){
   // Simulate another owner-settings window updating the plan during review.
   const [saved]=await invoke<Record<string,unknown>[]>(page,'cluskit.ledger/listDiscoveryPlans',{})
   const {nextScheduledAt:_,...old}=saved!
   await invoke(page,'cluskit.ledger/saveDiscoveryPlan',{...old,scope:{targets:batch?['192.0.2.8','192.0.2.77']:['changed-fixture']}})
   await dialog.getByRole('button',{name:manual?'确认发现一次':'确认发现',exact:true}).click()
   await expect(ledger).toContainText('任务或计划已变化')
   expect(query('SELECT lease_id FROM discovery_scan_leases')).toEqual([])
   expect(await readFile(wire,'utf8')).toBe('')
   return
  }
  if(batch)await writeFile(configPath,JSON.stringify({batch:true,mismatch:outcome==='batch-mismatch',oneFailed:partial,holdBatch:outcome==='batch-partial'}))
  if(outcome==='receipt-close')await writeFile(configPath,JSON.stringify({singleCompute:true}))
  if(outcome==='deferred')await writeFile(configPath,JSON.stringify({macOnly:true}))
  const acks:number[]=[]
  if(outcome==='lost'||outcome==='batch-lost')await page.route('**/api/cluskit.ledger/scanNow',async route=>{
   const result=await route.fetch({maxRetries:0});acks.push(result.status());await route.abort('failed')
  })
  await dialog.getByRole('button',{name:manual?'确认发现一次':'确认发现',exact:true}).click()
  if(outcome==='batch-partial'){
   await expect(ledger).toContainText('发现请求已登记。')
   await expect(ledger).toContainText('尚无确定结果。')
   await expect(ledger).not.toContainText(/已收到最新回执|已收到操作回执|批量发现完成/u)
   expect(query('SELECT status FROM discovery_candidates')).toEqual([])
   expect(query('SELECT count(*) n FROM discovery_scan_leases')).toEqual([{n:1}])
   await writeFile(configPath+'.release','',{mode:0o600})
   // No click or second scan: the visible sidebar must pick up the sealed local result.
   await expect(ledger).toContainText('批量发现部分完成，已核实成功 1/2 个目标。',{timeout:8000})
   await expect(ledger).not.toContainText('尚无确定结果')
   expect((await readFile(wire,'utf8')).trim().split('\n').filter(Boolean).map(x=>JSON.parse(x).name)).toEqual(['discover','task_status'])
  }
  if(outcome==='batch-mismatch'){
   await expect.poll(()=>query('SELECT reason FROM discovery_occurrences')).toEqual([{reason:'discovery_scope_mismatch'}])
   const look=ledger.getByRole('button',{name:'查询本次发现回执'})
   await expect(look).toBeVisible()
   await look.click()
   await expect(ledger).toContainText('回执未能逐项核对计划目标，未生成候选。请只查询原请求，不要重复提交。')
   await expect(scan).toHaveCount(0)
   await expect(ledger.getByRole('button',{name:'在会话中复核本次候选'})).toHaveCount(0)
   expect(query('SELECT settled_at,outcome_unknown FROM discovery_scan_leases')).toEqual([{settled_at:null,outcome_unknown:1}])
   expect(query('SELECT id,revision,enabled FROM discovery_plans')).toEqual([plan])
   expect(query('SELECT status FROM discovery_candidates')).toEqual([])
   expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
   expect((await readFile(wire,'utf8')).trim().split('\n').filter(Boolean).filter(x=>JSON.parse(x).name==='discover')).toHaveLength(1)
   return
  }
  await expect.poll(()=>query('SELECT status FROM discovery_candidates')).toEqual(batch&&!partial?[{status:'ready'},{status:'ready'}]:[{status:outcome==='deferred'?'deferred':'ready'}])
  const leases=query('SELECT request_key,remote_scan_id,outcome_unknown FROM discovery_scan_leases')
  expect(leases).toEqual([{request_key:expect.stringMatching(/^reviewed-plan:[a-f0-9]{64}$/),remote_scan_id:expect.any(String),outcome_unknown:0}])
  const retry=ledger.getByRole('button',{name:'查询本次发现回执'})
  const offer=ledger.getByRole('button',{name:'在会话中复核本次候选'})
  const deferred=ledger.getByText(/发现候选 1 项.*已纳管 0.*暂缓 1/u)
  await expect(retry.or(outcome==='deferred'?deferred:offer)).toBeVisible({timeout:12000})
  if(await retry.isVisible()){
   await expect(ledger).toContainText('不要重复提交')
   await expect(scan).toHaveCount(0)
   await retry.click()
  }
  if(outcome==='deferred'){
   await expect(deferred).toBeVisible()
   await expect(ledger).toContainText('未取得有效的系统序列号。多个网卡地址也不能单独确认整机身份。')
   await expect(ledger).not.toContainText(/00:11:22|To Be Filled|没有待复核候选/u)
   await expect(offer).toHaveCount(0)
   await expect(scan).toHaveCount(0)
   expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
   expect(query('SELECT status FROM tasks')).toEqual([{status:'waiting_user'}])
   expect(query('SELECT id,revision,enabled FROM discovery_plans')).toEqual([plan])
   expect((await readFile(wire,'utf8')).trim().split('\n').filter(Boolean).filter(x=>JSON.parse(x).name==='discover')).toHaveLength(1)
   return
  }
  await expect(offer).toBeVisible()
  if(batch){
   await expect(ledger).toContainText(partial?'批量发现部分完成，已核实成功 1/2 个目标。':'批量发现完成，已核实成功 2/2 个目标。')
   await expect(ledger).not.toContainText(/fixture-unavailable|已收到最新回执|已收到操作回执/u)
  }
  await expect(ledger).toContainText(batch&&!partial?'发现候选 2 项 · 可纳管 2':'发现候选 1 项 · 可纳管 1')
  await expect(scan).toHaveCount(0)
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  if(partial||receiptStop){
   phase='explicitly reference the same reviewed task and ask for coverage, not a new scan'
   const panel=page.getByTestId('cluskit-panel')
   await editor.focus()
   await page.keyboard.type('@')
   await panel.locator('.cluskit-composer [data-trigger-menu] [role="option"]').filter({hasText:/synthetic 只读发现/u}).first().click({timeout:10_000})
   await expect(panel.getByRole('button',{name:'取消引用'})).toBeVisible()
   const before=await readFile(wire,'utf8')
   if(receiptStop){
    await editor.fill(outcome==='batch-text-mixed'?mixedAction:searchOnly?altCount:coverageOnly);await editor.press('Enter')

    if(searchOnly||outcome==='batch-text-stop'||outcome==='batch-text-partial'){
     const n=partial?1:2
     const answer=page.locator('.cluskit-bubble').filter({hasText:'任务回执'}).filter({hasText:'已收到 '+n+'/2 个目标的成功回执。'})
     await expect(answer).toContainText('发现候选 '+n+' 项，已纳管 0 项。此次仅查看原回执，未重新扫描。',{timeout:15000})
     if(partial){
      await expect(answer).toContainText('其余目标的结果仍待核实，现有记录无法确定具体原因。')
      await expect(answer).not.toContainText(/失败|未执行|192\.0\.2\.|收到 2\/2/u)
     }
     expect(query('SELECT code FROM router_deferred_inputs WHERE released_at IS NULL')).toEqual([])
     await page.reload();await openAssistant(page);await expect(answer).toHaveCount(1)
     expect(peer.calls.map(c=>c.name)).toEqual(['assistant_router_propose','assistant_worker_question'])
     expect(query("SELECT kind FROM router_query_snapshots WHERE request_key LIKE 'local-receipt:%'")).toEqual([{kind:'search'}])
     expect(query("SELECT count(*) n FROM router_model_charges WHERE batch_id IN (SELECT batch_id FROM router_query_snapshots WHERE request_key LIKE 'local-receipt:%')")).toEqual([{n:0}])
    }else{
     await expect.poll(()=>peer.calls.map(c=>c.name),{timeout:18000}).toEqual(['assistant_router_propose','assistant_worker_question','assistant_router_search','assistant_router_read','untrusted-text-stop'])
     expect(query("SELECT kind FROM router_query_snapshots WHERE request_key LIKE 'local-receipt:%'")).toEqual([])
     await expect.poll(()=>query('SELECT code FROM router_deferred_inputs WHERE released_at IS NULL')).toEqual([{code:'router_no_valid_proposal'}])
     await expect(page.locator('.cluskit-bubble').filter({hasText:'已收到 2/2'})).toHaveCount(0)
    }
    await expect(page.locator('.cluskit-bubble').filter({hasText:'已纳管 99 台'})).toHaveCount(0)
    expect(query("SELECT status,status_reason FROM tasks")).toEqual([{status:'waiting_user',status_reason:'input_required'}])
    expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
    expect(query('SELECT operation_id FROM ops_operations')).toEqual([])
    expect(query('SELECT coverage,outcome_unknown FROM discovery_scan_leases')).toEqual([{coverage:partial?50:100,outcome_unknown:0}])
    expect(await readFile(wire,'utf8')).toBe(before)
    return
   }
   await editor.fill(mixed?mixedQuestion:outcome==='batch-baseline-group'?groupBaseline:baseline?baselineQuestion:follow);await editor.press('Enter')
   await expect.poll(()=>peer.calls.map(c=>c.name),{timeout:18000}).toEqual(['assistant_router_propose','assistant_worker_question','assistant_router_search','assistant_router_propose'])
   const answer=page.locator('.cluskit-bubble').filter({hasText:baseline?'本次只查了任务记录':'synthetic 只读发现'}).filter({hasText:'任务回执'}).last()
   await expect(answer).toBeVisible({timeout:15000})
   if(baseline){
    await expect(answer).toContainText('没有可用于判断当前配置是否与基线一致的报告。')
    await expect(answer).toContainText('批量发现结果不能代替逐节点的配置核对。')
    await expect(answer).toContainText('只读版本来源和已发布的基线')
    if(mixed){
     await expect(answer).toContainText('已收到 1/2 个目标的成功回执。')
     await expect(answer).toContainText('已查到结果：192.0.2.8。未见成功回执：192.0.2.9。')
     await expect(answer).not.toContainText(/符合基线|已核对|全部一致/u)
    }else await expect(answer).not.toContainText(/已收到|符合基线|已核对|192\.0\.2\./u)
    expect(query('SELECT request_key FROM configuration_assessments')).toEqual([])
    expect(query('SELECT operation_id FROM ops_operations')).toEqual([])
    expect(query("SELECT id FROM ops_outbox WHERE id GLOB 'configuration-*'")).toEqual([])
   }else{
    await expect(answer).toContainText('已收到 1/2 个目标的成功回执。其余目标的结果仍待核实，现有记录无法确定具体原因。')
    await expect(answer).toContainText('发现候选 1 项，已纳管 0 项。此次仅查看原回执，未重新扫描。')
    await expect(answer).not.toContainText(/核准后再发起扫描|192\.0\.2\.|fixture-unavailable/u)
    const raw=query("SELECT * FROM router_query_snapshots WHERE kind='search'")[0]!
    const snapshot:RouterQuerySnapshot={snapshotId:String(raw.snapshot_id),kind:'search',result:JSON.parse(String(raw.result_json)),refs:JSON.parse(String(raw.refs_json)),generation:Number(raw.generation)}
    expect(project({sessionId,referenceTaskId:id},snapshot)).toContain('已收到 1/2')
    expect(project({sessionId:'another-assistant',referenceTaskId:id},snapshot)).toBeUndefined()
    expect(project({sessionId},snapshot)).toBeUndefined()
    expect(project({sessionId,referenceTaskId:'another-task'},snapshot)).toBeUndefined()
   }
   expect(query("SELECT status,status_reason FROM tasks")).toEqual([{status:'waiting_user',status_reason:'input_required'}])
   expect(query('SELECT outcome_unknown,coverage FROM discovery_scan_leases')).toEqual([{outcome_unknown:0,coverage:50}])
   expect(query('SELECT observation_count,status,reason FROM discovery_occurrences')).toEqual([{observation_count:1,status:'completed',reason:'partial_results'}])
   expect(query('SELECT status FROM discovery_candidates')).toEqual([{status:'ready'}])
   expect(await readFile(wire,'utf8')).toBe(before)
  }
  phase='owner opens the matched discovery receipt and explicitly selects the candidate'
  await offer.click()
  const origin=page.locator('section[data-action-card]').filter({has:page.getByTestId('cluskit-business-card')})
  await expect(origin).toHaveCount(1)
  const panel=await openCardReview(page,(await origin.getAttribute('data-action-card'))!)
  await expect(panel).toContainText('synthetic')
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  const box=panel.getByRole('checkbox')
  if(partial){
   await expect(box).toHaveCount(1)
   await expect(panel).toContainText('192.0.2.8')
   await expect(panel).not.toContainText('192.0.2.9')
   await expect(panel.getByRole('button',{name:/^确认纳管/u})).toBeDisabled()
   expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
   expect(query('SELECT id,revision,enabled FROM discovery_plans')).toEqual([plan])
   return
  }
  if(batch){
   await expect(box).toHaveCount(2)
   await expect(panel.getByRole('button',{name:/^确认纳管/u})).toBeDisabled()
   await expect(panel).toContainText('192.0.2.8')
   await expect(panel).toContainText('192.0.2.9')
   await panel.getByRole('checkbox',{name:'synthetic-2'}).check()
  }else if(await box.count())await box.first().check()
  await panel.getByRole('button',{name:/^确认纳管/u}).click()
  if(batch){
   await expect.poll(()=>query('SELECT status FROM discovery_candidates ORDER BY status')).toEqual([{status:'admitted'},{status:'ready'}])
   expect(query('SELECT display_name,lifecycle_state FROM ops_assets')).toEqual([{display_name:'synthetic-2',lifecycle_state:'pending_review'}])
   await expect(panel).toContainText('未选择')
  }else await expect.poll(()=>query('SELECT status FROM discovery_candidates')).toEqual([{status:'admitted'}])
  expect(query('SELECT object_ref FROM ops_assets')).toHaveLength(1)
  const calls=(await readFile(wire,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
  expect(calls.filter(x=>x.name==='discover')).toEqual([{name:'discover',args:expect.objectContaining({nodes:target.replaceAll('、',','),sync:false,idempotency_key:expect.any(String)})}])
  expect(query('SELECT lease_id FROM discovery_scan_leases')).toHaveLength(1)
  if(manual){
   expect(query('SELECT id,revision,enabled FROM discovery_plans')).toEqual([plan])
   expect(query("SELECT generation,json_extract(binding_json,'$.originGeneration') AS original FROM discovery_scan_leases")).toEqual([{generation:1,original:batch?null:1}])
   expect(query('SELECT lease_id FROM discovery_occurrences')).toHaveLength(1)
  }
  expect(query('SELECT status FROM tasks')).toEqual([{status:'waiting_user'}])
  if(outcome==='receipt-close'){
   phase='receipt is final; close the exact original Wait but never accept on the owner’s behalf'
   await expect.poll(()=>query('SELECT status_reason FROM tasks')).toEqual([{status_reason:'acceptance_required'}])
   expect(query('SELECT state,answer,answered_at,answer_request_key FROM run_questions')).toEqual([{state:'superseded',answer:null,answered_at:null,answer_request_key:null}])
   expect(query("SELECT decision FROM task_acceptances")).toEqual([])
   expect(query("SELECT source FROM run_wait_receipts")).toEqual([{source:'ledger:discovery_admission'}])
   expect(query("SELECT kind FROM run_results WHERE kind<>'progress' ORDER BY rowid")).toEqual([{kind:'waiting'},{kind:'ready'}])
   const bubble=page.locator('.cluskit-bubble').filter({hasText:'请验收本次发现报告。'})
   await expect(bubble).toHaveCount(1,{timeout:10_000})
   await expect(bubble).toBeVisible()
   await expect(bubble).toContainText('待验收：已核对 1 个目标，确认纳管 1 台。请验收本次发现报告。')
   await expect.poll(()=>query(`SELECT count(*) n FROM assistant_projection_outbox p JOIN assistant_projection_deliveries d
    ON p.projection_id=d.projection_id AND p.message_id=d.message_id AND p.session_id=d.display_session_id
    WHERE p.kind='reply' AND p.content LIKE '%请验收本次发现报告。%' AND p.projected_at IS NOT NULL AND d.projected_at IS NOT NULL`)).toEqual([{n:1}])
   expect(query('SELECT decision FROM task_acceptances')).toEqual([])
   if(await fold.getAttribute('aria-expanded')==='false')await fold.click()
   await todo.getByRole('button',{name:'查看详情：synthetic 只读发现',exact:true}).click()
   await expect(right.getByRole('button',{name:'提交答复'})).toHaveCount(0)
   await right.getByRole('button',{name:'验收这份报告'}).click({timeout:10_000})
   await expect.poll(()=>query('SELECT status,status_reason FROM tasks')).toEqual([{status:'completed',status_reason:'accepted'}])
   expect(query('SELECT lifecycle_state FROM ops_assets')).toEqual([{lifecycle_state:'pending_review'}])
   expect(peer.calls.map(c=>c.name)).toEqual(['assistant_router_propose','assistant_worker_question'])
   expect((await readFile(wire,'utf8')).trim().split('\n').filter(Boolean)).toHaveLength(calls.length)
  }
  expect(acks).toEqual(outcome==='lost'||outcome==='batch-lost'?[200]:[])
 }catch(e){throw Error('Stage 3 native discovery at '+phase+': '+(host?.logs().slice(-4500)??''),{cause:e})}
 finally{await host?.close();await peer.close();await p.close()}
})
