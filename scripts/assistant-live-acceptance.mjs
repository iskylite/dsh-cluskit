/** Opt-in real-site, read-only acceptance. Never run as part of the default test suite.
 * Run with the pinned Node 24 after `node scripts/build-plugins.ts`.
 * Credentials are read into memory from private infra files; the temporary Gateway
 * store encrypts SSH secrets and is removed when this process exits.
 */
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {openStore} from '../packages/plugin-ops-store/dist/inspect.js'
import {Gateway} from '../packages/plugin-ops-mcp/dist/gateway.js'

const args=process.argv.slice(2)
const option=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1]??fallback}
const endpoint=option('--gateway','http://127.0.0.1:3425/v1')
const models=option('--models','group/mxflash,group/deepseek-v4.1-flash-1214,workbuddy/deepseek-v4.1-flash').split(',')
const out=resolve(option('--out',join(tmpdir(),'assistant-live-acceptance-'+Date.now()+'.json')))
if(!/^24\./u.test(process.versions.node))throw Error('Pinned Node 24 required')
const url=new URL(endpoint)
if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)
 throw Error('This acceptance script only permits the local magpie gateway')
const privateRoot=join(homedir(),'.codex/private-infra/x40')
readFileSync(join(privateRoot,'connection.md'),'utf8')
const password=readFileSync(join(privateRoot,'root-password'),'utf8').trim()
const work=mkdtempSync(join(tmpdir(),'assistant-live-'))
const store=openStore(work,()=>{})
const gateway=new Gateway(store.db,work)
const evidence={version:1,at:new Date().toISOString(),node:process.version,dsh:'0.3.0-rc.2',
 scope:'Real 205 clusmcp read-only MCP and local magpie through the shipped DSH pi-ai adapter',
 remote:{host:'10.2.209.205',jump:'10.2.209.202',command:'/opt/cluskit/bin/clusmcp'},gateway:endpoint,
 models:[],mcp:{},limitations:['No device writes, benchmark execution, service activation, or repair is exercised.']}
const hash=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex')
let ctx
try{
 const ssh=host=>({host,port:22,username:'root',auth:'password',hostKeyCheck:false})
 const config={transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',args:[],target:ssh('10.2.209.205'),jump:ssh('10.2.209.202')}
 const saved=gateway.save({name:'205 live acceptance',config,previewDigest:gateway.preview(config).digest,
  secrets:{targetPassword:password,jumpPassword:password}})
 await gateway.handshake(saved)
 await gateway.syncTools(saved)
 const tools=gateway.list().find(t=>t.connectionId===saved.connectionId).tools
 const chosen=['clus_domains','clus_search_tools','clus_tool_schema','task_list']
 for(const name of chosen){
  const t=tools.find(x=>x.toolName===name)
  if(!t||t.readOnlyHint!==true||t.destructiveHint===true||t.schemaError)throw Error('Required read-only capability unavailable: '+name)
  gateway.saveToolScope({...saved,toolName:name,digest:t.digest,authorized:true,ordinary:false,mode:'read_only'})
 }
 const session='assistant-live-'+randomUUID()
 gateway.bindAssistant(session)
 async function call(name,arguments_){
  if(!chosen.includes(name))throw Error('Tool outside acceptance allowlist')
  const tool=gateway.tools(session).find(t=>t.toolName===name)
  const result=await gateway.call(session,tool,arguments_,AbortSignal.timeout(12000))
  let parsed
  try{parsed=JSON.parse(result.preview)}catch{throw Error('Read-only result preview was not structured JSON')}
  if(parsed.isError===true)throw Error('Read-only tool returned error: '+name)
  const value=parsed.structuredContent??parsed
  return {receipt:result,value}
 }
 const domains=await call('clus_domains',{})
 const search=await call('clus_search_tools',{query:'inventory',readonly_only:true,limit:6})
 const schema=await call('clus_tool_schema',{names:['task_list']})
 const tasks=await call('task_list',{status:'running',limit:5})
 evidence.mcp={connectionId:saved.connectionId,revision:saved.revision,
  catalogCount:tools.length,authorized:chosen,domains:domains.value.domains?.map(d=>({id:d.id,available:d.available})),
  protocol:domains.value.protocol_mode,
  receipts:[domains,search,schema,tasks].map(x=>({callId:x.receipt.callId,sha256:hash(x.value),truncated:x.receipt.truncated})),
  searchCount:search.value.total,runningTasks:tasks.value.total}
 console.log('MCP read-only acceptance: '+JSON.stringify(evidence.mcp))
 if(!args.includes('--mcp-only')){
  const catalog=await fetch(endpoint+'/models',{signal:AbortSignal.timeout(10000)}).then(async r=>{
   if(!r.ok)throw Error('Magpie models HTTP '+r.status)
   return r.json()
  })
  for(const model of models)if(!catalog.data.some(x=>x.id===model))throw Error('Existing magpie model unavailable: '+model)
  const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
  if(req('./package.json').version!==evidence.dsh)throw Error('Unexpected DSH pin')
  const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
  const load=(name,from=base)=>import(pathToFileURL(from.resolve(name)).href)
  const {Context}=await load('@deepseek-ai/cordis',req)
  const llm=await load('@deepseek-ai/dsh-llm')
  const {default:Loader}=await load('@deepseek-ai/cordis-plugin-loader')
  ctx=new Context()
  await ctx.plugin(llm.default)
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(base.resolve('./package.json'))).href+'/'})
  // The loopback magpie gateway accepts local clients. This placeholder is not
  // an account credential; it only satisfies the shipped pi-ai adapter's key API.
  process.env.CLUSKIT_LIVE_MAGPIE_LOCAL='loopback-magpie-acceptance'
  await ctx.loader.create({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{
   'magpie-live':{api:'openai-completions',baseURL:endpoint,apiKeyEnv:'CLUSKIT_LIVE_MAGPIE_LOCAL',
    models:models.map(id=>({id,name:id,contextWindow:65536,input:['text']}))},
  }}})
  await ctx.loader.await()
  for(const model of models){
   const start=Date.now(),row={model,sends:0,toolCalls:[],status:'pending'}
   evidence.models.push(row)
   try{
    const route={provider:'magpie-live',model,maxTokens:2048}
    const messages=[{role:'user',content:[{type:'text',text:'This is a real read-only integration acceptance. Call the provided task_list tool exactly once with {"status":"running","limit":5}. After receiving its result, reply with JSON {"checked":true,"total":<the exact total in the result>,"writes":false}. Do not call any other tool.'}]}]
    const published=gateway.tools(session).find(t=>t.toolName==='task_list')
    const schemas=[{name:'task_list',description:'Read-only: list running Cluskit jobs on the management host. Does not start or cancel any job.',parameters:published.inputSchema}]
    let finalText=''
    for(let turn=0;turn<2;turn++){
     const signal=AbortSignal.timeout(90000)
     const prepared=await ctx.llm.prepareCall(route,signal),blocks=[]
     const payload={...prepared.config,...route,sessionId:session,messages,tools:turn===0?schemas:[],signal}
     row.sends++
     row.envelopes??=[]
     row.envelopes.push({bytes:Buffer.byteLength(JSON.stringify({messages,tools:payload.tools})),sha256:hash({messages,tools:payload.tools})})
     let finish,usage
     for await(const chunk of prepared.stream(payload)){
      if(chunk.type==='block-end')blocks.push(chunk.block)
      if(chunk.type==='usage')usage=chunk.usage
      if(chunk.type==='finish')finish=chunk.reason
     }
     row.usage=usage??null
     if(!finish||!['stop','tool-calls'].includes(finish.kind))throw Error('Incomplete model finish: '+JSON.stringify(finish))
     const requests=blocks.filter(x=>x.type==='tool-call')
     if(turn===0){
      if(requests.length!==1||requests[0].name!=='task_list')throw Error('Model did not make exactly the approved tool call')
      const request=requests[0],input=JSON.parse(request.arguments)
      if(input.status!=='running'||input.limit!==5||Object.keys(input).some(k=>!['status','limit'].includes(k)))throw Error('Model tool arguments differ from read-only acceptance contract')
      const checked=await call('task_list',input)
      row.toolCalls.push({name:'task_list',callId:checked.receipt.callId,total:checked.value.total})
      messages.push(llm.createAssistantMessage({content:blocks,source:{kind:'model',provider:route.provider,model}}))
      messages.push(llm.createToolResultMessage({callId:request.id,content:[{type:'text',text:JSON.stringify(checked.value)}],isError:false}))
     }else{
      if(requests.length)throw Error('Unexpected additional tool call')
      finalText=blocks.filter(x=>x.type==='text').map(x=>x.text).join('')
      const json=JSON.parse(finalText.replace(/^```(?:json)?\s*|\s*```$/gu,''))
      if(json.checked!==true||json.writes!==false||json.total!==row.toolCalls[0].total)throw Error('Model answer does not match real tool evidence')
     }
    }
    row.status='passed';row.reply=finalText
   }catch(error){row.status='failed';row.error=error instanceof Error?error.message:String(error)}
   row.elapsedMs=Date.now()-start
   console.log('DSH model acceptance: '+JSON.stringify(row))
  }
 }
 evidence.calls=store.db.readTx(d=>d.prepare('SELECT call_id,tool_name,status,error_code FROM mcp_connection_calls ORDER BY rowid').all())
}catch(error){evidence.error=error instanceof Error?error.message:String(error)}
finally{
 await ctx?.fiber.dispose()
 await gateway.close()
 store.close()
 rmSync(work,{recursive:true,force:true})
 delete process.env.CLUSKIT_LIVE_MAGPIE_LOCAL
 writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600})
 console.log('Acceptance evidence: '+out)
}
if(evidence.error||evidence.models.some(x=>x.status!=='passed')){console.error(evidence.error??'Some model checks failed; see evidence');process.exitCode=1}
