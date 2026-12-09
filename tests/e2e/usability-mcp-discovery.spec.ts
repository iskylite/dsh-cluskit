import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const prompt='创建隔离第三方发现计划'
const proposed='已返回计划审批回执'
const mapped='已建议导入候选'
type Block={type:string;text?:string;tool_use_id?:string;content?:unknown;is_error?:boolean}
const toolIds={proposal:'toolu_cl_plan_proposal',source:'toolu_cl_plan_source',mapping:'toolu_cl_plan_mapping'}
const selection={connectionId:'',toolName:'scan_hosts',toolDigest:'',argsTemplate:{targets:{$cluskit:'targets'}},resultMapping:'model'}

async function model(home:string){
 const receipts=new Map<string,Block>()
 let lease='',digest='',request=0
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/messages'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const b=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {model:string;messages:Array<{content:string|Block[]}>;tools?:Array<{name:string}>}
   const blocks=b.messages.flatMap(m=>typeof m.content==='string'?[{type:'text',text:m.content}]:m.content)
   const has=(n:string)=>b.tools?.some(t=>t.name===n)
   for(const block of blocks)if(block.type==='tool_result'&&block.tool_use_id)receipts.set(block.tool_use_id,block)
   const notified=blocks.map(m=>m.text?.match(/leaseId=([a-f0-9-]{36}) /u)?.[1]).filter(Boolean).at(-1)
   let action:{id:string;name:string;args:object}|undefined
   if(notified&&notified===lease){
    if(has('ops_discovery_mapping_source')&&!receipts.has(toolIds.source))
     action={id:toolIds.source,name:'ops_discovery_mapping_source',args:{leaseId:lease}}
    else if(has('ops_propose_discovery_candidates')&&receipts.get(toolIds.source)?.is_error!==true&&digest&&!receipts.has(toolIds.mapping))
     action={id:toolIds.mapping,name:'ops_propose_discovery_candidates',args:{leaseId:lease,sha256:digest,candidates:[{address:'192.0.2.8',serial:'THIRD-PARTY-01',hostname:'synthetic',kind:'node'}]}}
   }else if(blocks.some(m=>m.text===prompt)&&has('ops_propose_discovery_plan')&&!receipts.has(toolIds.proposal)){
    action={id:toolIds.proposal,name:'ops_propose_discovery_plan',args:{name:'隔离第三方盘点',selection,sourceKind:'mcp_source',scope:{targets:['synthetic']},
     cronExpr:'0 0 1 1 *',timezone:'UTC',misfirePolicy:'skip',enabled:true}}
   }
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
   send('message_start',{message:{id:'msg_stage3_'+ ++request,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:24,output_tokens:0}}})
   send('content_block_start',{index:0,content_block:action?{type:'tool_use',id:action.id,name:action.name,input:{}}:{type:'text',text:''}})
   send('content_block_delta',{index:0,delta:action?{type:'input_json_delta',partial_json:JSON.stringify(action.args)}:{type:'text_delta',text:notified?mapped:blocks.some(m=>m.text===prompt)?proposed:'本机模型夹具'}})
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
   baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],maxTokens:128,thinking:'disabled',
   models:[{id:'deepseek-flash',name:'Local discovery test',contextWindow:131072,maxTokens:128}],
  }}]),{flag:'wx',mode:0o600})
  return {receipts,setSource:(id:string,sha:string)=>{lease=id;digest=sha},close}
 }catch(e){await close();throw e}
}
test('Stage 3: third-party read-only discovery via model draft, owner approval, frozen execution and candidate review',async({page,context})=>{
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
  const card=page.locator('[data-approval-key]')
  await expect(card).toHaveCount(1,{timeout:20_000})
  await expect(card).toContainText('本机第三方盘点')
  await expect(card).toContainText('scan_hosts')
  expect(await readFile(wire,'utf8')).toBe('')
  expect(query('SELECT state FROM mcp_business_plan_drafts')).toEqual([{state:'awaiting_review'}])
  expect(query('SELECT id FROM discovery_plans')).toEqual([])
  await card.getByRole('button',{name:/^Allow once$|^允许一次$/}).click()
  await expect(page.getByText(proposed,{exact:true})).toBeVisible({timeout:20_000})
  expect(peer.receipts.get(toolIds.proposal)?.is_error).not.toBe(true)
  expect(query('SELECT state FROM mcp_business_plan_drafts')).toEqual([{state:'confirmed'}])
  expect(await readFile(wire,'utf8')).toBe('')
  const [plan]=query('SELECT id,revision FROM discovery_plans')
  expect(plan).toMatchObject({id:expect.any(String),revision:1})
  phase='one deterministic run, sealed model mapping'
  const run=await invoke<{leaseId:string}>(page,'cluskit.ledger/scanNow',{planId:plan!.id,revision:plan!.revision,requestKey:'isolated-scan-control'})
  await expect.poll(()=>query('SELECT payload_sha256 FROM discovery_mcp_results').length).toBe(1)
  peer.setSource(run.leaseId,String(query('SELECT payload_sha256 FROM discovery_mcp_results')[0]!.payload_sha256))
  await expect(page.getByText(mapped,{exact:true})).toBeVisible({timeout:25_000})
  expect(peer.receipts.get(toolIds.source)?.is_error).not.toBe(true)
  expect(peer.receipts.get(toolIds.mapping)?.is_error).not.toBe(true)
  expect(query("SELECT status FROM discovery_candidates")).toEqual([{status:'ready'}])
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  expect((await readFile(wire,'utf8')).trim().split('\n').map(s=>JSON.parse(s))).toEqual([{name:'scan_hosts',args:{targets:['synthetic']}}])
  phase='validated native review card, no admission until owner decision'
  const review=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId,action:'cluskit.discovery.review',batchId:run.leaseId})
  const panel=page.locator('[data-action-card='+JSON.stringify(review.cardId)+']').getByTestId('cluskit-business-card')
  await expect(panel).toContainText('synthetic')
  expect(query('SELECT object_ref FROM ops_assets')).toEqual([])
  const box=panel.getByRole('checkbox');if(await box.count())await box.first().check()
  await panel.getByRole('button',{name:/^确认纳管/u}).click()
  await expect.poll(()=>query('SELECT status FROM discovery_candidates')).toEqual([{status:'admitted'}])
  expect(query('SELECT object_ref FROM ops_assets')).toHaveLength(1)
 }catch(e){throw Error('Stage 3 native discovery at '+phase+': '+(host?.logs().slice(-4500)??''),{cause:e})}
 finally{await host?.close();await peer.close();await p.close()}
})
