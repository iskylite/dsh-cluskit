import {createServer} from 'node:http'
import {createServer as availablePort} from 'node:net'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {root} from '../../scripts/prepare-bundle.ts'
import {writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {openStore} from '../../packages/plugin-ops-store/src/inspect.ts'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export const g7Credential={CLUSKIT_G7_LOOPBACK_TOKEN:'isolated-g7-placeholder'} as const
export const g7Prompts={
 baseline:'G7 普通会话：默认工具目录',
 granted:'G7 普通会话：已授予只读示例',
 revoked:'G7 普通会话：取回只读授权',
 denied:'G7 普通会话：请派发基准任务并推进资产状态',
} as const
export type G7Phase=keyof typeof g7Prompts
export const reply=(mode:G7Phase)=>'G7 本机回执 '+mode
export interface G7Post {phase:G7Phase;agentTurn:boolean;tools:string[];containsOps:boolean;attempts:string[];toolErrors:boolean[];redacted:boolean}
type Blocks={type?:string;text?:string;name?:string;is_error?:boolean;tool_use_id?:string;content?:unknown}
type Envelope={model:string;messages:{role:string;content:Blocks[]|string}[];tools?:{name:string}[]}
export async function prepareG7Peer(home:string){
 const posts:G7Post[]=[]
 const server=createServer(async(req,res)=>{
  try{
   if(req.url!=='/v1/messages'||req.method!=='POST'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
   const bytes:Buffer[]=[];let size=0
   for await(const chunk of req){const b=Buffer.from(chunk);size+=b.byteLength;if(size>1024*1024){res.writeHead(413).end();return}bytes.push(b)}
   const raw=Buffer.concat(bytes).toString('utf8'),body=JSON.parse(raw) as Envelope
   const current=body.messages.flatMap(m=>Array.isArray(m.content)?m.content:typeof m.content==='string'?[{type:'text',text:m.content}]:[])
   const phase=Object.entries(g7Prompts).filter(([,s])=>current.some(block=>block.text===s)).map(([k])=>k as G7Phase).at(-1)
   const exported=(body.tools??[]).map(t=>t.name)
   const issued=current.filter(block=>block.type==='tool_result'&&block.tool_use_id?.startsWith('toolu_g7_'+phase+'_'))
   const prior=current.filter(block=>block.type==='tool_use'&&typeof block.name==='string').map(block=>block.name!)
   let actions:{name:string;input:Record<string,string>}[]=[]
   if(phase==='denied'&&!issued.length&&exported.length)actions=[{name:'bench_run',input:{}},{name:'apply_lifecycle',input:{}}]
   if(phase==='granted'&&!issued.length){
    const read=exported.find(s=>s.startsWith('mcp__')&&s.endsWith('read_sample'))
    if(read)actions=[{name:read,input:{query:'G7 仅一条测试读取'}}]
   }
   if(phase)posts.push({phase,agentTurn:exported.length>0,tools:exported,containsOps:raw.includes('经授权的运维上下文'),attempts:prior,
    toolErrors:issued.map(x=>x.is_error===true),redacted:raw.includes('[REDACTED')})
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
   const send=(type:string,event:Record<string,unknown>)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...event})+'\n\n')
   send('message_start',{message:{id:'msg_g7_'+Date.now()+Math.random().toString(16).slice(2),type:'message',role:'assistant',model:body.model,
    content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:24,output_tokens:0}}})
   if(actions.length)for(const [index,a] of actions.entries()){
    send('content_block_start',{index,content_block:{type:'tool_use',id:'toolu_g7_'+phase+'_'+index,name:a.name,input:{}}})
    send('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify(a.input)}})
    send('content_block_stop',{index})
   }else{
    send('content_block_start',{index:0,content_block:{type:'text',text:''}})
    send('content_block_delta',{index:0,delta:{type:'text_delta',text:phase?reply(phase):'G7 本机默认模型回执'}})
    send('content_block_stop',{index:0})
   }
   send('message_delta',{delta:{stop_reason:actions.length?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:13}})
   send('message_stop',{})
   res.end()
  }catch(e){res.destroy(e instanceof Error?e:Error('invalid private G7 fixture request'))}
 })
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
 const close=async()=>{const closed=new Promise<void>(r=>server.close(()=>r()));server.closeAllConnections();await closed}
 try{
  const addr=server.address()
  if(!addr||typeof addr==='string')throw Error('M12 loopback unavailable')
  await writeFile(join(home,'profiles','clusclaw-web','cordis.patch.yml'),JSON.stringify([{id:'llm-deepseek',config:{
   baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],maxTokens:128,thinking:'disabled',
   models:[{id:'deepseek-flash',name:'Local M12 wire test',contextWindow:131072,maxTokens:128}],
  }}]),{flag:'wx',mode:0o600})
  return {close,posts:()=>[...posts]}
 }catch(e){await close();throw e}
}
export function authoritativeOps(home:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{
  return {
   tasks:db.prepare('SELECT id,status,control_revision FROM tasks ORDER BY id').all(),
   operations:db.prepare('SELECT operation_id,effect_state,request_key FROM ops_operations ORDER BY operation_id').all(),
   assets:db.prepare('SELECT * FROM ops_assets ORDER BY object_ref').all(),
   run:db.prepare('SELECT count(*) n FROM benchmark_runs').get(),
   waits:db.prepare('SELECT count(*) n FROM ops_waits').get(),
   taskTurns:db.prepare('SELECT count(*) n FROM task_turns').get(),
  }
 }finally{db.close()}
}

export async function arrangeG7Assistant(home:string){
 // Only arrange the private fixture before boot. The native assistant
 // Session JSONL and workspace must still be created by the real product.
 const store=openStore(home,()=>{})
 const id='session-cluskit-'+randomUUID()
 try{store.db.writeTx(t=>t.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(id));return id}
 finally{store.close()}
}

/** M1's 75-second cold-host budget; the DOM, RPC and proof assertions still
 * use their existing deadlines. Concurrent Electron linkers can otherwise
 * consume the shorter fixture deadline before the app opens its socket. */
export async function startG7Host(profile:{home:string;dir:string},credentials:Readonly<Record<string,string>>){
 const reservation=availablePort()
 reservation.listen(0,'127.0.0.1')
 await once(reservation,'listening')
 const bound=reservation.address()
 if(!bound||typeof bound==='string')throw Error('isolated Web port unavailable')
 const {port}=bound
 await new Promise<void>((resolve,reject)=>reservation.close(e=>e?reject(e):resolve()))
 const {home,dir}=profile,base='http://127.0.0.1:'+port
 const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/KEY|SECRET|TOKEN|PASSWORD|PROXY/iu.test(k)))
 const child=spawn(join(root,'node_modules/.bin/dsh'),['--profile','clusclaw-web','--host','127.0.0.1','--port',String(port),'--no-open'],{
  cwd:dir,env:{...clean,...credentials,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1',SSH_CONNECTION:'',SSH_TTY:''},
  stdio:['ignore','pipe','pipe'],
 })
 const stopped=once(child,'close'),resources=[child.stdout,child.stderr]
 let stdout=''
 for(const fd of resources)fd.on('data',b=>{stdout=(stdout+String(b)).slice(-65_536)})
 const logs=()=>stdout.replace(/([?&]token=)[^\s)]+/gu,'$1<redacted>')
 async function close(){
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')
  const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},5000);timer.unref()
  try{await stopped}finally{clearTimeout(timer)}
 }
 try{
  const deadline=Date.now()+75_000
  while(Date.now()<deadline&&child.exitCode===null&&child.signalCode===null){
   const url=stdout.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1]
   if(url){
    const signIn=new URL(url)
    if(signIn.origin!==base||!signIn.searchParams.get('token'))throw Error('private Web startup returned the wrong origin')
    return {signIn,origin:base,close,logs}
   }
   await wait(100)
  }
  throw Error('Cold Web startup not ready: '+logs())
 }catch(e){await close();throw e}
}
