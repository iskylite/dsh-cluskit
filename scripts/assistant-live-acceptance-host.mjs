/** Real, temporary DSH Web + owner HTTP/Typert + existing local magpie models.
 * Build plugins first. Uses public product RPCs, never SQL to arrange admissions,
 * policies or tasks. A transparent loopback forwarder counts physical sends.
 */
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'

if(!/^24\./u.test(process.versions.node))throw Error('Pinned Node 24 required')
const args=process.argv.slice(2),option=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1]??fallback}
const models=option('--models','group/mxflash,group/deekseek-flash,workbuddy/deepseek-v4.1-flash').split(',')
const remote=option('--gateway','http://127.0.0.1:3425/v1'),remoteURL=new URL(remote)
if(remoteURL.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(remoteURL.hostname)||remoteURL.username||remoteURL.password||remoteURL.search||remoteURL.hash)throw Error('Only local magpie gateway is permitted')
const out=resolve(option('--out',join(tmpdir(),'assistant-live-host-'+Date.now()+'.json')))
const root=fileURLToPath(new URL('../',import.meta.url)),work=mkdtempSync(join(tmpdir(),'assistant-live-host-')),home=join(work,'home')
const profile=join(home,'profiles','cluskit-web'),modules=join(profile,'node_modules','@cluskit')
mkdirSync(modules,{recursive:true,mode:0o700})
for(const name of ['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'])symlinkSync(join(root,'packages',name),join(modules,name),'dir')
writeFileSync(join(profile,'package.json'),readFileSync(join(root,'profiles/cluskit-web/package.json')),{mode:0o600})
const evidence={version:1,at:new Date().toISOString(),node:process.version,dsh:'0.2.3-alpha.4',gateway:remote,
 scope:'Real DSH Web owner RPC → durable admission → bounded Router → magpie → validated decision → native Session projection',inputs:[],requests:[],checks:[],models:[]}
const proxy=createServer(async(req,res)=>{
 const controller=new AbortController()
 res.on('close',()=>controller.abort())
 try{
  const chunks=[];let count=0
  for await(const chunk of req){count+=chunk.length;if(count>1024*1024)throw Error('Proxy request budget exceeded');chunks.push(chunk)}
  const bytes=Buffer.concat(chunks),body=JSON.parse(bytes)
  if(req.method!=='POST'||req.url!=='/v1/chat/completions'||!models.includes(body.model))throw Error('Unexpected live acceptance request')
  const record={model:body.model,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
   tools:(body.tools??[]).map(t=>t.function?.name??t.name),maxTokens:body.max_tokens??body.max_completion_tokens,
   status:'pending',messageCount:body.messages?.length}
  evidence.requests.push(record)
  const reply=await fetch(remote+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer loopback-magpie-acceptance'},body:bytes,signal:controller.signal})
  record.httpStatus=reply.status;record.status='streaming'
  res.writeHead(reply.status,{'content-type':reply.headers.get('content-type')??'text/event-stream'})
  if(reply.body)for await(const chunk of reply.body)res.write(chunk)
  record.status=reply.ok?'complete':'error';res.end()
 }catch(e){
  const latest=evidence.requests.at(-1)
  if(latest?.status==='streaming'&&res.destroyed)latest.status='consumer_closed'
  if(!res.destroyed)res.destroy(e instanceof Error?e:Error('Live forward failed'))
 }
})
let child,closed,logs='',cookie,origin
try{
 const listed=await fetch(remote+'/models',{signal:AbortSignal.timeout(10000)}).then(r=>r.json())
 for(const model of models)if(!listed.data.some(x=>x.id===model))throw Error('Requested existing model is unavailable: '+model)
 await new Promise((ok,no)=>proxy.once('error',no).listen(0,'127.0.0.1',ok))
 const piURL='http://127.0.0.1:'+proxy.address().port+'/v1'
 writeFileSync(join(profile,'cordis.patch.yml'),JSON.stringify([{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},{id:'llm-pi-ai',config:{providers:{'magpie-live':{
  displayName:'Magpie live acceptance',api:'openai-completions',baseURL:piURL,apiKeyEnv:'CLUSKIT_LIVE_MAGPIE_LOCAL',
  models:models.map(id=>({id,name:id,contextWindow:65536,input:['text']})),
 }}}}]),{mode:0o600})
 const req=createRequire(import.meta.url),pkg=req.resolve('@deepseek-ai/dsh/package.json'),manifest=JSON.parse(readFileSync(pkg,'utf8'))
 if(manifest.version!==evidence.dsh)throw Error('Unexpected DSH pin')
 const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+)$/u.test(key)))
 child=spawn(process.execPath,[resolve(dirname(pkg),manifest.bin.dsh),'--profile','cluskit-web','--host','127.0.0.1','--port','0','--no-open'],{
  cwd:work,env:{...environment,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(work,'agents'),XDG_CONFIG_HOME:join(work,'config'),XDG_CACHE_HOME:join(work,'cache'),XDG_DATA_HOME:join(work,'data'),XDG_STATE_HOME:join(work,'state'),TMPDIR:work,
   DSH_TELEMETRY_DISABLED:'1',CLUSKIT_LIVE_MAGPIE_LOCAL:'loopback-magpie-acceptance',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe']})
 closed=new Promise(resolve=>child.once('close',resolve))
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{logs=(logs+String(b)).slice(-65536)})
 let signIn
 const readyBy=Date.now()+75000
 while(Date.now()<readyBy&&child.exitCode===null&&child.signalCode===null){
  const match=logs.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)
  if(match){signIn=new URL(match[1]);break}
  await delay(100)
 }
 if(!signIn)throw Error('Real DSH Web did not become ready')
 origin=signIn.origin
 const auth=await fetch(signIn,{redirect:'manual',signal:AbortSignal.timeout(10000)})
 cookie=auth.headers.getSetCookie()[0]?.split(';')[0]
 if(auth.status!==303||!cookie)throw Error('Real DSH owner authentication exchange failed')
 async function rpc(method,request){
  const rpcId=randomUUID()
  const res=await fetch(origin+'/api/'+method,{method:'POST',headers:{'content-type':'application/json',origin,cookie},body:JSON.stringify({type:'client-request',rpcId,method,payload:{args:{request}}}),signal:AbortSignal.timeout(20000)})
  if(!res.ok)throw Error('RPC HTTP '+res.status+' '+method)
  const envelope=await res.json()
  if(envelope.rpcId!==rpcId||envelope.result?.ok!==true)throw Error('RPC failed '+method+': '+JSON.stringify(envelope.result?.error))
  return envelope.result.value
 }
 const ui=(name,request={})=>rpc('cluskit.ui/'+name,request)
 const opened=await ui('openAssistant'),sessionId=opened.sessionId
 evidence.sessionId=sessionId
 let policy=await ui('policySettings')
 policy=await ui('savePolicySettings',{mode:'deterministic_only',router:null,worker:null,eval:null,expectedRevision:policy.revision})
 const first={sessionId,clientMessageId:'live-no-model-'+randomUUID(),content:'请建立一项只读核查任务：核对管理机当前运行作业，只创建待执行任务，后续执行前明确范围。'}
 const admitted=await ui('admitAssistant',first),duplicate=await ui('admitAssistant',first)
 evidence.inputs.push({...first,...admitted})
 if(admitted.state!=='pending_route'||!duplicate.duplicate||duplicate.admissionId!==admitted.admissionId)throw Error('Admission is not durable and idempotent')
 const timeline=await ui('assistantTimeline',{sessionId})
 if(!timeline.items.some(x=>x.inputId===admitted.inputId&&x.kind==='input'&&x.content===first.content))throw Error('No-model original input is absent from public timeline')
 await ui('retryAssistant',{sessionId})
 await delay(250)
 if(evidence.requests.length)throw Error('No-model admission triggered a model send')
 evidence.checks.push({name:'no_model_durable_admission',state:'passed',admissionId:admitted.admissionId,inputId:admitted.inputId,duplicate:true,sends:0})
 for(const [index,model] of models.entries()){
  policy=await ui('policySettings')
  const route={provider:'magpie-live',model}
  await ui('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  const before=evidence.requests.length
  const requestContent=index%2===1?'请创建一项独立的硬件身份只读核查任务：核对已纳管计算节点的机身序列号与资产台账是否一致，输出逐节点差异报告。当前只登记任务，执行前另行明确节点范围。':'请创建一项独立的软件版本只读盘点任务：对比计算节点已安装Cluskit版本并输出版本分布清单。当前只登记任务，执行前另行明确节点范围，不安装软件。'
  const current=index===0?admitted:await ui('admitAssistant',{sessionId,clientMessageId:'live-model-'+randomUUID(),content:requestContent})
  if(index>0)evidence.inputs.push({content:requestContent,...current})
  await ui('retryAssistant',{sessionId})
  const deadline=Date.now()+105000
  let items=[]
  while(Date.now()<deadline){
   items=(await ui('assistantTimeline',{sessionId})).items
   if(items.some(x=>x.inputId===current.inputId&&x.kind==='reply'))break
   await delay(200)
  }
  const reply=items.find(x=>x.inputId===current.inputId&&x.kind==='reply')
  if(!reply)throw Error('Router did not produce a durable reply for '+model)
  const db=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true})
  let input,batch,tasks,owners
  try{
   input=db.prepare('SELECT input_id,state,task_id FROM assistant_inputs WHERE input_id=?').get(current.inputId)
   tasks=db.prepare('SELECT id,title,status,session_id FROM tasks WHERE id=?').all(input?.task_id??'')
   owners=db.prepare('SELECT task_id FROM assistant_input_ownership WHERE input_id=? AND mode=?').all(current.inputId,'own')
   batch=db.prepare('SELECT * FROM assistant_route_batches ORDER BY rowid DESC LIMIT 1').get()
  }finally{db.close()}
  const sends=evidence.requests.slice(before)
  if(input?.state!=='assigned'||tasks.length!==1||tasks[0].session_id!==sessionId||owners.length!==1||owners[0].task_id!==input.task_id||sends.length!==1||sends[0].model!==model||sends[0].tools.length||sends[0].bytes>65536){
   evidence.failedRoute={model,input,tasks,owners,sends,reply:reply.content,batch}
   throw Error('Router decision/scope/send contract failed for '+model)
  }
  const row={model,status:'passed',admissionId:current.admissionId,inputId:current.inputId,taskId:input.task_id,
   sends:sends.length,bytes:sends[0].bytes,reply:reply.content,batchId:batch?.batch_id}
  evidence.models.push(row)
  console.log('Public assistant host: '+JSON.stringify(row))
 }
 const inspect=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true})
 let firstTask
 try{firstTask=inspect.prepare('SELECT id,revision,control_revision FROM tasks WHERE id=?').get(evidence.models[0].taskId)}finally{inspect.close()}
 const beforeDirect=evidence.requests.length
 const targeted=await ui('admitAssistant',{sessionId,clientMessageId:'live-targeted-'+randomUUID(),taskId:firstTask.id,
  expectedRevision:firstTask.revision,expectedControlRevision:firstTask.control_revision,content:'补充此任务：报告保留核查时点；仍按原范围只读。'})
 await delay(500)
 if(targeted.state!=='assigned'||targeted.taskId!==firstTask.id||evidence.requests.length!==beforeDirect)throw Error('Explicit task input was not directly assigned without routing')
 const ownershipDb=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true})
 let targetedOwners
 try{targetedOwners=ownershipDb.prepare('SELECT task_id FROM assistant_input_ownership WHERE input_id=? AND mode=?').all(targeted.inputId,'own')}finally{ownershipDb.close()}
 if(targetedOwners.length!==1||targetedOwners[0].task_id!==firstTask.id)throw Error('Explicit task input was broadcast')
 evidence.checks.push({name:'explicit_task_direct_no_broadcast',state:'passed',inputId:targeted.inputId,taskId:firstTask.id,owners:targetedOwners.length,sends:0})
 // Public retry must not resend committed decisions or duplicate tasks.
 const before=evidence.requests.length
 await ui('retryAssistant',{sessionId});await delay(500)
 if(evidence.requests.length!==before)throw Error('Committed input was routed again')
 evidence.checks.push({name:'committed_retry_no_resend',state:'passed',sends:0})
 const countsDb=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true})
 try{evidence.counts={tasks:countsDb.prepare('SELECT count(*) n FROM tasks').get().n,
  operations:countsDb.prepare('SELECT count(*) n FROM ops_operations').get().n,waits:countsDb.prepare('SELECT count(*) n FROM ops_waits').get().n,
  routeBatches:countsDb.prepare('SELECT count(*) n FROM assistant_route_batches').get().n,
  pendingProjection:countsDb.prepare('SELECT count(*) n FROM assistant_projection_outbox WHERE projected_at IS NULL').get().n}}
 finally{countsDb.close()}
 // Check persisted native Session records, not only the SQLite timeline query.
 const sessionRoot=join(home,'sessions')
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(x=>x.isDirectory()?walk(join(dir,x.name)):[join(dir,x.name)])
 const sessionFiles=walk(sessionRoot).filter(p=>p.endsWith('.jsonl'))
 const records=sessionFiles.flatMap(p=>readFileSync(p,'utf8').split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line)}catch{return null}})).filter(Boolean)
 const projected=records.filter(r=>r.type==='plugin:cluskit/assistant-output')
 const unique=new Set(projected.map(r=>r.data?.messageId)).size
 const nativeTurns=records.filter(r=>['turn/start','user/message','assistant/message'].includes(r.type)).length
 evidence.checks.push({name:'native_session_projection',state:projected.length&&unique===projected.length?'passed':'failed',records:projected.length,unique,nativeConversationEvents:nativeTurns})
 if(!projected.length||unique!==projected.length||nativeTurns)throw Error('Native Session output projection is missing/duplicated or triggered a full conversation turn')
 evidence.status='passed'
}catch(error){
 evidence.status='failed';evidence.error=error instanceof Error?error.message:String(error)
 evidence.hostLogs=logs.replace(/([?&]token=)[^\s)]+/gu,'$1[REDACTED]').slice(-8000)
}finally{
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref();await closed;clearTimeout(timer)}
 proxy.closeAllConnections()
 if(proxy.listening)await new Promise(resolve=>proxy.close(resolve))
 rmSync(work,{recursive:true,force:true})
 writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600})
 console.log('Public assistant host evidence: '+out)
}
if(evidence.status!=='passed'){console.error(evidence.error);process.exitCode=1}
