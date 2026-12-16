import {expect,test} from '@playwright/test'
import {createServer,type ServerResponse} from 'node:http'
import {readFile,readdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {zstdDecompressSync} from 'node:zlib'
import {nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {awaitNativeWorkspace} from './m11-support.ts'
import {DatabaseSync} from 'node:sqlite'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'

const A='FIRST_MESSAGE_STAGE4_CONFIDENTIAL_7R0'
const B='LATEST_MESSAGE_STAGE4_SAFE_9N2'
const C='NEW_ORDINARY_INPUT_AFTER_REBIND_8AR'
const oldTitle='OLD_TITLE_MUST_NOT_TRAVEL_4T6'
const newTitle='仅使用最新用户消息'
const framed='Generate the session title from this JSON array of human messages:\n'
const bodyText=(message:unknown)=>JSON.stringify(message)
type Event={seq:number;type:string;data:{title?:string;titleProvider?:string;messageSeqs?:number[];content?:unknown;messages?:unknown}}
function zstdFrames(data:Buffer):Buffer{
 const out:Buffer[]=[]
 let start=0
 for(let i=4;i<data.length-3;i++)if(data[i]===0x28&&data[i+1]===0xB5&&data[i+2]===0x2F&&data[i+3]===0xFD){
  try{out.push(zstdDecompressSync(data.subarray(start,i)));start=i}catch{/* not a frame boundary */}
 }
 out.push(zstdDecompressSync(data.subarray(start)))
 return Buffer.concat(out)
}
async function log(home:string,id:string):Promise<Event[]>{
 const root=join(home,'sessions'),rel=(await readdir(root,{recursive:true})).find(n=>n===id||n.endsWith('/'+id))
 if(!rel)return []
 const dir=join(root,rel),names=(await readdir(dir)).filter(n=>/^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/u.test(n))
 const version=(n:string)=>Number(/\.v(\d+)\.jsonl(?:\.zstd)?$/u.exec(n)?.[1]??0)
 const name=names.sort((a,b)=>version(b)-version(a))[0]
 if(!name)return []
 const data=await readFile(join(dir,name))
 return (name.endsWith('.zstd')?zstdFrames(data):data).toString('utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as Event)
}
function serveText(res:ServerResponse,model:string,text:string){
 res.writeHead(200,{'content-type':'text/event-stream'})
 const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
 send('message_start',{message:{id:'msg_'+Date.now()+Math.random().toString(16).slice(2),type:'message',role:'assistant',model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:25,output_tokens:0}}})
 send('content_block_start',{index:0,content_block:{type:'text',text:''}})
 send('content_block_delta',{index:0,delta:{type:'text_delta',text}})
 send('content_block_stop',{index:0})
 send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:9}})
 send('message_stop',{});res.end()
}
async function titlePeer(home:string){
 const conversations:string[]=[]
 const posts:Array<{body:string;selection:Array<{seq:number;text:string}>}>=[]
 let late:(()=>void)|undefined,closedA=false
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/v1/messages'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const bytes:Buffer[]=[];for await(const chunk of req)bytes.push(Buffer.from(chunk))
   const raw=Buffer.concat(bytes).toString('utf8'),body=JSON.parse(raw) as {model:string;messages:{role:string;content:Array<{type:string;text?:string}>}[]}
   const text=body.messages.flatMap(x=>x.content.map(x=>x.text)).find(s=>s?.startsWith(framed))
   if(text){
    const selection=JSON.parse(text.slice(framed.length)) as Array<{seq:number;text:string}>
    posts.push({body:raw,selection})
    if(selection.at(-1)?.text===A){
     res.once('close',()=>{closedA=true})
     late=()=>{if(!res.destroyed&&!res.writableEnded)serveText(res,body.model,oldTitle)}
     return
    }
    return serveText(res,body.model,newTitle)
   }
   conversations.push(raw)
   return serveText(res,body.model,raw.includes(C)?'旧会话普通回复':raw.includes(B)?'本地第二轮完成':'本地第一轮完成')
  }catch(e){res.destroy(e instanceof Error?e:Error('local title fixture'))}
 })
 await new Promise<void>((ok,reject)=>server.once('error',reject).listen(0,'127.0.0.1',ok))
 const close=()=>new Promise<void>(ok=>{server.close(()=>ok());server.closeAllConnections()})
 try{
  const addr=server.address();if(!addr||typeof addr==='string')throw Error('title fixture unreachable')
  await writeFile(join(home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([{id:'llm-deepseek',config:{
   baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],maxTokens:128,thinking:'disabled',
   models:[{id:'deepseek-flash',name:'Local title fixture',contextWindow:131072,maxTokens:128}],
  }}]),{flag:'wx',mode:0o600})
  return {posts,conversations,hasAbortedA:()=>closedA,releaseLate:()=>late?.(),close}
 }catch(e){await close();throw e}
}
test('Stage 4: ordinary Harness latest-only auxiliary title bytes, selection audit and stale answer cancellation on the pinned host',async({page,context})=>{
 test.setTimeout(150_000)
 const p=await privateProfile(),peer=await titlePeer(p.home)
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined
 try{
  const assistant=await arrangeG7Assistant(p.home)
  host=await startG7Host(p,g7Credential);await openWithAuth(page,context,host,true);await awaitNativeWorkspace(page)
  // The operational display is not a general chat. Exercise the native
  // title provider only on a new, ordinary Harness conversation.
  await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
  const send=async(s:string)=>{
   await nativeComposer(page).fill(s)
   await page.getByRole('button',{name:/^Send message$|^发送消息$/i}).click()
  }
  await send(A)
  await expect(page.getByText('本地第一轮完成',{exact:true})).toBeVisible({timeout:20_000})
  await expect.poll(()=>peer.posts.length).toBe(1)
  expect(peer.posts[0]!.selection).toEqual([{seq:expect.any(Number),text:A}])
  const session=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session')
  if(!session)throw Error('No ordinary Harness session identity')
  expect(session).not.toBe(assistant)
  let precedingTitle:(string|undefined)
  await expect.poll(async()=>{precedingTitle=(await log(p.home,session)).filter(e=>e.type==='session/title').at(-1)?.data.title;return typeof precedingTitle}).toBe('string')
  await send(B)
  await expect(page.getByText('本地第二轮完成',{exact:true})).toBeVisible({timeout:20_000})
  await expect.poll(()=>peer.posts.length).toBe(2)
  const second=peer.posts[1]!
  expect(second.selection).toEqual([{seq:expect.any(Number),text:B}])
  expect(second.selection[0]!.seq).toBeGreaterThan(peer.posts[0]!.selection[0]!.seq)
  expect(second.body).not.toContain(A);expect(second.body).not.toContain(oldTitle);expect(second.body).not.toContain(precedingTitle!)
  expect(second.body).not.toContain('经授权的运维上下文')
  await expect.poll(()=>peer.hasAbortedA()).toBe(true)
  peer.releaseLate()
  await expect.poll(async()=>(await log(p.home,session)).filter(e=>e.type==='session/title').at(-1)?.data.title).toBe(newTitle)
  const events=await log(p.home,session)
  const secondEvent=events.filter(e=>e.type==='session/title-llm-request').at(-1)
  expect(secondEvent?.data).toMatchObject({titleProvider:'cluskit-latest-human-title',messageSeqs:[second.selection[0]!.seq]})
  expect(bodyText(secondEvent?.data.messages)).toContain(B)
  expect(bodyText(secondEvent?.data.messages)).not.toContain(A)
  expect(bodyText(secondEvent?.data.messages)).not.toContain(oldTitle)
  expect(bodyText(secondEvent?.data.messages)).not.toContain(precedingTitle!)
  expect(events.filter(e=>e.type==='session/title').map(e=>e.data.title)).not.toContain(oldTitle)
  const rename=await invoke<{title:string}>(page,'session/rename',{sessionId:session,title:'本地手动标题'})
  expect(rename.title).toBe('本地手动标题')
  await expect.poll(async()=>(await log(p.home,session)).filter(e=>e.type==='session/title').at(-1)?.data.title).toBe('本地手动标题')
  await openAssistant(page)
  expect((await log(p.home,assistant)).some(e=>e.type==='session/title-llm-request')).toBe(false)
  const state=await invoke<{bindingRevision:number}>(page,'cluskit.ui/state',{sessionId:assistant})
  const rebind={expectedSessionId:assistant,expectedBindingRevision:state.bindingRevision,requestKey:'latest-title-rebind'}
  const replaced=await invoke<{sessionId:string;previousSessionId:string}>(page,'cluskit.ui/rebindAssistant',rebind)
  expect(replaced.previousSessionId).toBe(assistant);expect(replaced.sessionId).not.toBe(assistant)
  expect(await invoke(page,'cluskit.ui/rebindAssistant',rebind)).toMatchObject({...replaced,duplicate:true})
  await expect(invoke(page,'cluskit.ui/rebindAssistant',{...rebind,requestKey:'stale-latest-title-rebind'})).rejects.toThrow('assistant_scope_denied')
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT assistant_session_id FROM mcp_session_authority').get()).toEqual({assistant_session_id:replaced.sessionId})
   expect(db.prepare('SELECT session_id,replacement_session_id FROM mcp_retired_assistants').get()).toEqual({session_id:assistant,replacement_session_id:replaced.sessionId})
  }finally{db.close()}
  // A retired assistant must have no operational scope or title injection.
  await expect(page.getByTestId('cluskit-policy')).toHaveCount(0)
  // A retired, empty assistant has no ordinary workspace. Use the host's
  // own workspace picker: rc.1 starts a fresh ordinary blank, not an ops
  // grant on the retired display. Await its final ID before entering text.
  const conversation=page.locator('[data-conversation-session]')
  await expect(conversation).toHaveAttribute('data-conversation-session',assistant)
  await expect(nativeComposer(page)).toHaveCount(0)
  await conversation.getByRole('button',{name:/^(Choose workspace|选择工作区)$/iu}).click()
  await page.getByRole('menuitem',{name:/Default workspace|默认工作区/iu}).click()
  await expect(conversation).not.toHaveAttribute('data-conversation-session',assistant)
  await expect(nativeComposer(page)).toBeVisible()
  const fresh=await conversation.getAttribute('data-conversation-session')
  if(!fresh)throw Error('Missing fresh ordinary Session')
  expect([session,assistant,replaced.sessionId]).not.toContain(fresh)
  await send(C)
  await expect(conversation).toHaveAttribute('data-conversation-session',fresh)
  await expect(page.getByText('旧会话普通回复',{exact:true})).toBeVisible({timeout:20_000})
  await expect(conversation).toHaveAttribute('data-conversation-session',fresh)
  const sent=async(id:string)=>(await log(p.home,id)).filter(e=>e.type==='user/message'&&bodyText(e.data.content).includes(C))
  await expect.poll(()=>sent(fresh)).toHaveLength(1)
  expect(await sent(assistant)).toHaveLength(0)
  expect(await sent(replaced.sessionId)).toHaveLength(0)
  await page.reload()
  await expect(conversation).toHaveAttribute('data-conversation-session',fresh)
  await expect(page.getByText('旧会话普通回复',{exact:true})).toBeVisible()
  expect(await sent(fresh)).toHaveLength(1)
  const ordinary=peer.conversations.find(body=>body.includes(C))
  expect(ordinary).toBeTruthy()
  expect(ordinary).not.toContain(A);expect(ordinary).not.toContain(B)
  expect(ordinary).not.toContain('经授权的运维上下文')
  expect(ordinary).not.toContain('ops_propose_discovery_plan')
  expect((await log(p.home,session)).some(e=>e.type==='user/message'&&bodyText(e.data.content).includes(A))).toBe(true)
  await expect(page.getByTestId('cluskit-policy')).toHaveCount(0)
  await host.close();host=await startG7Host(p,g7Credential)
  await openWithAuth(page,context,host,false);await openAssistant(page)
  expect((await invoke<{sessionId:string}>(page,'cluskit.ui/openAssistant',{})).sessionId).toBe(replaced.sessionId)

 }catch(e){throw Error('Native title test: '+(host?.logs().slice(-3500)??''),{cause:e})}
 finally{await peer.close();await host?.close();await p.close()}
})