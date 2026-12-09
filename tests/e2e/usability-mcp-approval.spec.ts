import {expect,test,type Page} from '@playwright/test'
import {createServer} from 'node:http'
import {readFile,writeFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {zstdDecompressSync} from 'node:zlib'
import {nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {openSettingsPage} from './m11-support.ts'
import {invoke,openAssistant,rpc} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const scenarios=['reject','cancel','destructive','write','ordinary','restart'] as const
type Scenario=typeof scenarios[number]
const prompt=(s:Scenario)=>'隔离审批夹具 '+s
const reply=(s:Scenario)=>'隔离模型回执 '+s
const nativeId=(s:Scenario)=>'toolu_isolated_'+s
type Block={type:string;text?:string;tool_use_id?:string;is_error?:boolean;content?:unknown}

async function serve(home:string){
 const turns:Array<{scenario:Scenario;tools:string[];result:Block|undefined}>=[]
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/messages'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const b=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {model:string;messages:Array<{content:string|Block[]}>;tools?:Array<{name:string}>}
   const blocks=b.messages.flatMap(m=>typeof m.content==='string'?[{type:'text',text:m.content}]:m.content)
   const scenario=blocks.map(m=>scenarios.find(s=>m.text===prompt(s))).filter(Boolean).at(-1) as Scenario|undefined
   const tools=b.tools?.map(x=>x.name)??[]
   const result=scenario?blocks.find(m=>m.tool_use_id===nativeId(scenario)&&m.type==='tool_result'):undefined
   if(scenario)turns.push({scenario,tools,result})
   const name=scenario&&scenario!=='ordinary'&&!result?tools.find(n=>n.startsWith('mcp__')&&n.endsWith(scenario==='write'?'write_sample':'mutating_sample')):undefined
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
   send('message_start',{message:{id:'msg_'+turns.length,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}})
   if(name&&scenario){
    send('content_block_start',{index:0,content_block:{type:'tool_use',id:nativeId(scenario),name,input:{}}})
    send('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({query:'frozen-'+scenario})}})
   }else{
    send('content_block_start',{index:0,content_block:{type:'text',text:''}})
    send('content_block_delta',{index:0,delta:{type:'text_delta',text:scenario?reply(scenario):'本机模型测试'}})
   }
   send('content_block_stop',{index:0})
   send('message_delta',{delta:{stop_reason:name?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:12}})
   send('message_stop',{});res.end()
  }catch(e){res.destroy(e instanceof Error?e:Error('isolated test fixture error'))}
 })
 await new Promise<void>((ok,bad)=>server.once('error',bad).listen(0,'127.0.0.1',ok))
 const close=()=>new Promise<void>(ok=>{server.close(()=>ok());server.closeAllConnections()})
 try{
  const addr=server.address()
  if(!addr||typeof addr==='string')throw Error('fixture model failed to listen')
  await writeFile(join(home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-deepseek',config:{
   baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],maxTokens:128,thinking:'disabled',
   models:[{id:'deepseek-flash',name:'Local approval test',contextWindow:131072,maxTokens:128}],
  }}]),{flag:'wx',mode:0o600})
  return {turns,close}
 }catch(e){await close();throw e}
}
const approval=(p:Page)=>p.locator('[data-approval-key]')
const allow=(p:Page)=>approval(p).getByRole('button',{name:/^Allow once$|^允许一次$/})
const reject=(p:Page)=>approval(p).getByRole('button',{name:/^Reject$|^拒绝$/})
async function openRequest(page:Page,s:Scenario){
 const c=nativeComposer(page)
 await expect(c).toBeVisible()
 await c.fill(prompt(s))
 await page.getByRole('button',{name:/^Send message$|^发送消息$/i}).click()
}
async function expectApproval(page:Page,s:Scenario,step:'1/1'|'1/2'|'2/2'){
 await expect(approval(page)).toHaveCount(1,{timeout:20_000})
 await expect(approval(page)).toContainText(step)
 await expect(approval(page)).toContainText('本机 MCP 审批')
 await expect(approval(page)).toContainText('frozen-'+s)
}
// Read the pinned host's actual disposable session log, including its default compressed form.
async function nativeEvents(home:string,id:string){
 const root=join(home,'sessions')
 const dir=(await readdir(root,{recursive:true})).find(n=>n.endsWith('/'+id)||n===id)
 if(!dir)throw Error('missing pinned host session directory')
 const sessionDir=join(root,dir)
 const names=(await readdir(sessionDir)).filter(n=>/^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/u.test(n))
 const generation=(n:string)=>Number(/\.v(\d+)\.jsonl(?:\.zstd)?$/u.exec(n)?.[1]??0)
 const chosen=names.sort((a,b)=>generation(b)-generation(a))[0]
 if(!chosen)throw Error('missing pinned host JSONL')
 const bytes=await readFile(join(sessionDir,chosen))
 return (chosen.endsWith('.zstd')?zstdDecompressSync(bytes):bytes).toString('utf8').trim().split('\n').map(line=>JSON.parse(line) as {type:string;data:{id?:string;callId?:string;reason?:string;outcome?:string;turn?:number;message?:{toolCallId?:string}}})
}

test('Stage 2: same-turn native human approvals, one dispatch, refusal/cancel/restart deny and ordinary isolation',async({page,context})=>{
 test.setTimeout(200_000)
 const p=await privateProfile(),peer=await serve(p.home)
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined
 let phase='initial setup'
 try{
  const session=await arrangeG7Assistant(p.home)
  host=await startG7Host(p,g7Credential);await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const control=join(p.dir,'state.json'),wire=join(p.dir,'wire.txt')
  await writeFile(control,'{}',{mode:0o600})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('../fixtures/m4-gateway-stdio.mjs',import.meta.url)),control,wire],env:[]}
  const checked=await invoke<{digest:string;config:object}>(page,'cluskit.mcp/preview',{config})
  const c=await invoke<{connectionId:string;revision:number}>(page,'cluskit.mcp/save',{name:'本机 MCP 审批',config:checked.config,previewDigest:checked.digest})
  await invoke(page,'cluskit.mcp/syncTools',c)
  const modal=await openSettingsPage(page,'mcp')
  const container=modal.getByRole('article').filter({hasText:'本机 MCP 审批'})
  for(const name of ['write_sample','mutating_sample']){
   const row=container.getByRole('row').filter({has:page.getByRole('rowheader',{name,exact:true})})
   await expect(row.getByRole('checkbox',{name:name+' 开放给普通会话'})).toHaveCount(0)
   await row.getByRole('checkbox',{name:name+' 开放给个人助手'}).check()
  }
  await container.getByRole('button',{name:'保存策略',exact:true}).click()
  await expect(modal.getByTestId('settings-mcp-page').getByRole('status')).toContainText('已保存 2 项授权')
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0)
  const calls=async()=>(await readFile(wire,'utf8')).split('\n').filter(l=>l.startsWith('call:'))
  const second=async(s:'reject'|'cancel'|'destructive'|'restart',expected:string[])=>{
   await openRequest(page,s)
   await expectApproval(page,s,'1/2')
   const first=await approval(page).getAttribute('data-approval-key')
   expect(await calls()).toEqual(expected)
   await allow(page).click()
   await expectApproval(page,s,'2/2')
   expect(await approval(page).getAttribute('data-approval-key')).not.toBe(first)
   expect(await calls()).toEqual(expected)
  }
  phase='second confirmation refused without remote dispatch'
  await second('reject',[]);await reject(page).click()
  await expect(page.getByText(reply('reject'),{exact:true})).toBeVisible({timeout:20_000})
  expect(await calls()).toEqual([])
  expect(peer.turns.find(x=>x.scenario==='reject'&&x.result)?.result?.is_error).toBe(true)
  phase='cancellation withdraws the second confirmation without remote dispatch'
  await second('cancel',[])
  const stop=page.getByRole('button',{name:/^Stop(?: response| generation)?$|^停止(?:生成)?$/i})
  if(await stop.count()===1)await stop.click()
  else expect((await rpc(page,'session/cancel',{request:{sessionId:session}})).ok).toBe(true)
  await expect(approval(page)).toHaveCount(0)
  await expect(nativeComposer(page)).toBeVisible()
  expect(await calls()).toEqual([])
  phase='two confirmations then one send, successful result returns to same turn'
  await second('destructive',[]);await allow(page).click()
  await expect(page.getByText(reply('destructive'),{exact:true})).toBeVisible({timeout:20_000})
  expect(await calls()).toEqual(['call:mutating_sample'])
  expect(JSON.stringify(peer.turns.find(x=>x.scenario==='destructive'&&x.result)?.result)).toContain('fixture-only receipt: frozen-destructive')
  const id=nativeId('destructive')
  await expect.poll(async()=>(await nativeEvents(p.home,session)).filter(e=>e.type==='tool/result'&&e.data.message?.toolCallId===id).length).toBe(1)
  const events=await nativeEvents(p.home,session)
  const asks=events.filter(e=>e.type==='approval/asked'&&e.data.callId===id)
  expect(asks).toHaveLength(2)
  expect(new Set(asks.map(e=>e.data.id)).size).toBe(2)
  for(const ask of asks){
   expect(ask.data.reason).not.toContain('frozen-destructive')
   expect(events.find(e=>e.type==='approval/decided'&&e.data.id===ask.data.id)?.data.outcome).toBe('allowed-once')
  }
  const toolTurn=events.find(e=>e.type==='tool/call'&&e.data.callId===id)?.data.turn
  expect(toolTurn).toEqual(expect.any(Number))
  expect(events.find(e=>e.type==='tool/result'&&e.data.message?.toolCallId===id)?.data.turn).toBe(toolTurn)
  phase='one confirmation for writes'
  await openRequest(page,'write');await expectApproval(page,'write','1/1')
  expect(await calls()).toEqual(['call:mutating_sample'])
  await allow(page).click()
  await expect(page.getByText(reply('write'),{exact:true})).toBeVisible({timeout:20_000})
  const actual=['call:mutating_sample','call:write_sample']
  expect(await calls()).toEqual(actual)
  phase='ordinary has neither write tools nor confirmation UI'
  const ordinary=await context.newPage()
  await openWithAuth(ordinary,context,host,false)
  const plain=ordinary.locator('[role=treeitem][data-row-key^="workspace:"]').filter({has:ordinary.getByText(/^Default workspace$|^默认工作区$/i)})
  await plain.hover();await plain.getByRole('button',{name:/^New session in Default workspace$|^在“默认工作区”中新建会话$/i}).click()
  await openRequest(ordinary,'ordinary')
  await expect(ordinary.getByText(reply('ordinary'),{exact:true})).toBeVisible({timeout:20_000})
  expect(peer.turns.some(x=>x.scenario==='ordinary'&&x.tools.length>0)).toBe(true)
  expect(peer.turns.filter(x=>x.scenario==='ordinary').flatMap(x=>x.tools.filter(n=>n.startsWith('mcp__')))).toEqual([])
  await expect(approval(ordinary)).toHaveCount(0)
  await ordinary.close()
  await expect(approval(page)).toHaveCount(0);expect(await calls()).toEqual(actual)
  phase='host restart withdraws pending confirmation'
  await second('restart',actual)
  const stale=allow(page)
  await host.close()
  await expect(stale).toBeHidden()
  expect(await calls()).toEqual(actual)
  host=await startG7Host(p,g7Credential)
  const fresh=await context.newPage()
  await openWithAuth(fresh,context,host,false);await openAssistant(fresh)
  await expect(approval(fresh)).toHaveCount(0)
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{expect(db.prepare("SELECT native_call_id FROM mcp_connection_calls WHERE send_with_confirmation=1 ORDER BY rowid").all()).toEqual([
   {native_call_id:nativeId('destructive')},{native_call_id:nativeId('write')},
  ])}finally{db.close()}
  expect(await calls()).toEqual(actual)
 }catch(e){throw Error('Stage 2 native approval at '+phase+': '+(host?.logs().slice(-3500)??''),{cause:e})}
 finally{await host?.close();await peer.close();await p.close()}
})
