import {exerciseActions} from './action-approval-support.ts'
import {expect,test,type Page} from '@playwright/test'
import {createServer} from 'node:http'
import {readFile,writeFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {zstdDecompressSync} from 'node:zlib'
import {nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {openSettingsPage} from './m11-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const scenarios=['ordinary'] as const
type Scenario=typeof scenarios[number]
const prompt=(s:Scenario)=>'隔离审批夹具 '+s
const reply=(s:Scenario)=>'隔离模型回执 '+s
type Block={type:string;text?:string;tool_use_id?:string;is_error?:boolean;content?:unknown}

async function serve(home:string){
 const turns:Array<{scenario:Scenario;tools:string[]}>=[]
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/messages'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(Buffer.from(chunk))
   const b=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {model:string;messages:Array<{content:string|Block[]}>;tools?:Array<{name:string}>}
   const blocks=b.messages.flatMap(m=>typeof m.content==='string'?[{type:'text',text:m.content}]:m.content)
   const scenario=blocks.map(m=>scenarios.find(s=>m.text===prompt(s))).filter(Boolean).at(-1) as Scenario|undefined
   const tools=b.tools?.map(x=>x.name)??[]
   if(scenario)turns.push({scenario,tools})
   res.writeHead(200,{'content-type':'text/event-stream'})
   const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
   send('message_start',{message:{id:'msg_'+turns.length,type:'message',role:'assistant',model:b.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}})
   send('content_block_start',{index:0,content_block:{type:'text',text:''}})
   send('content_block_delta',{index:0,delta:{type:'text_delta',text:scenario?reply(scenario):'本机模型测试'}})
   send('content_block_stop',{index:0})
   send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:12}})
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
async function openRequest(page:Page,s:Scenario){
 const c=nativeComposer(page)
 await expect(c).toBeVisible()
 await c.fill(prompt(s))
 await c.press('Enter')
 await expect(page.getByText(prompt(s),{exact:true})).toBeVisible({timeout:10_000})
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

test('Stage 2: scoped MCP action dispatches once after two confirmations; rejection, cancellation and restart never send',async({page,context},info)=>{
 test.setTimeout(200_000)
 await exerciseActions(page,context,info,'approval')
})

test('Stage 2: unreviewed write tools never become chat permissions, ordinary sessions stay isolated',async({page,context})=>{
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
  await container.getByRole('button',{name:/^扩展 · write 工具/u}).click()
  await container.getByRole('button',{name:/^扩展 · mutating 工具/u}).click()
  for(const name of ['write_sample','mutating_sample']){
   const row=container.getByRole('row').filter({has:page.getByRole('rowheader').filter({hasText:name})})
   await expect(row).toHaveCount(1)
   await expect(row).toContainText('需确认')
   await expect(container.getByRole('checkbox',{name:name+' 接入运维助手',exact:true})).toBeChecked()
   await expect(container.getByRole('checkbox',{name:name+' 执行前确认',exact:true})).toBeChecked()
   await expect(container.getByRole('checkbox',{name:name+' 开放给普通会话',exact:true})).toBeDisabled()
  }
  await page.keyboard.press('Escape');await expect(modal).toHaveCount(0)
  const calls=async()=>(await readFile(wire,'utf8')).split('\n').filter(l=>l.startsWith('call:'))
  expect(await calls()).toEqual([])
  phase='ordinary has neither write tools nor confirmation UI'
  const plain=page.locator('[role=treeitem][data-row-key^="workspace:"]').filter({has:page.getByText(/^Default workspace$|^默认工作区$/i)})
  await plain.hover();await plain.getByRole('button',{name:/^New session in Default workspace$|^在“默认工作区”中新建会话$/i}).click()
  await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
  await openRequest(page,'ordinary')
  await expect(page.getByRole('paragraph').filter({hasText:reply('ordinary')})).toBeVisible({timeout:20_000})
  expect(peer.turns.some(x=>x.scenario==='ordinary'&&x.tools.length>0)).toBe(true)
  expect(peer.turns.filter(x=>x.scenario==='ordinary').flatMap(x=>x.tools.filter(n=>n.startsWith('mcp__')))).toEqual([])
  await expect(approval(page)).toHaveCount(0);expect(await calls()).toEqual([])
  expect((await nativeEvents(p.home,session)).filter(e=>e.type==='approval/asked')).toEqual([])
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{expect(db.prepare('SELECT native_call_id FROM mcp_connection_calls WHERE send_with_confirmation=1').all()).toEqual([])}finally{db.close()}
 }catch(e){throw Error('Stage 2 native approval at '+phase+': '+(host?.logs().slice(-3500)??''),{cause:e})}
 finally{await host?.close();await peer.close();await p.close()}
})
