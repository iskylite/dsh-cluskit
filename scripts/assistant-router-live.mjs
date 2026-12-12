/** Explicit real-site checks. --mcp-only reads 205 version/catalog/schema;
 * --run-models exercises the public P1 Router path against local magpie.
 * Neither mode builds, installs, starts jobs or writes to devices.
 */
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {spawn,execFileSync} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'

const root=fileURLToPath(new URL('../',import.meta.url))
const sha=text=>createHash('sha256').update(text).digest('hex')
const assert=(condition,message)=>{if(!condition)throw Error(message)}
const errorText=error=>error instanceof Error?error.message:String(error)
const redact=text=>text.replace(/([?&]token=)[^\s)]+/gu,'$1[REDACTED]')
const routerTools=['assistant_router_search','assistant_router_read','assistant_router_propose']
const workerTools=['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_question','assistant_worker_report']
async function until(label,read,accept,timeout=150000){
 const by=Date.now()+timeout;let last
 while(Date.now()<by){last=await read();if(accept(last))return last;await delay(200)}
 throw Error('Timed out: '+label+'; last='+JSON.stringify(last).slice(0,4000))
}
function findProperty(value,name){
 if(!value||typeof value!=='object')return undefined
 if(!Array.isArray(value)&&value.properties&&typeof value.properties==='object'&&value.properties[name])return value.properties[name]
 for(const child of Object.values(value)){const found=findProperty(child,name);if(found)return found}
}
async function refresh205(expectedVersion){
 const privateRoot=join(homedir(),'.codex/private-infra/x40')
 readFileSync(join(privateRoot,'connection.md'),'utf8')
 const password=readFileSync(join(privateRoot,'root-password'),'utf8').trim()
 const evidence={at:new Date().toISOString(),scope:'205 read-only version, Gateway catalog refresh and runc_exec schema; no job execution',expectedVersion}
 const home=mkdtempSync(join(tmpdir(),'assistant-router-mcp-'))
 let store,gateway
 try{
  const version=execFileSync(join(privateRoot,'ssh205'),['/opt/cluskit/bin/clusmcp --version'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000}).trim()
  evidence.version=version;assert(version.startsWith('clusmcp '+expectedVersion+' '),'Unexpected installed 205 clusmcp version')
  const {openStore}=await import('../packages/plugin-ops-store/dist/inspect.js'),{Gateway}=await import('../packages/plugin-ops-mcp/dist/gateway.js')
  store=openStore(home,()=>{});gateway=new Gateway(store.db,home)
  const endpoint=host=>({host,port:22,username:'root',auth:'password',hostKeyCheck:false})
  const config={transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',args:[],target:endpoint('10.2.209.205'),jump:endpoint('10.2.209.202')}
  const saved=gateway.save({name:'205 refreshed read-only schema acceptance',config,previewDigest:gateway.preview(config).digest,secrets:{targetPassword:password,jumpPassword:password}})
  await gateway.handshake(saved);await gateway.syncTools(saved)
  const connection=gateway.list().find(row=>row.connectionId===saved.connectionId)
  evidence.catalog={connectionId:saved.connectionId,revision:saved.revision,tools:connection.tools.map(tool=>({name:tool.toolName,digest:tool.digest,schemaError:tool.schemaError}))}
  const session='schema-owner-'+randomUUID();gateway.bindAssistant(session)
  for(const name of ['clus_domains','clus_tool_schema']){
   const tool=connection.tools.find(tool=>tool.toolName===name)
   assert(tool?.readOnlyHint===true&&!tool.schemaError,'Required read-only schema tool unavailable')
   gateway.saveToolScope({...saved,toolName:name,digest:tool.digest,authorized:true,ordinary:false,mode:'read_only'})
  }
  async function call(name,args){
   const tool=gateway.tools(session).find(tool=>tool.toolName===name)
   const receipt=await gateway.call(session,tool,args,AbortSignal.timeout(12000))
   const record=store.db.readTx(db=>db.prepare('SELECT * FROM mcp_connection_calls WHERE call_id=?').get(receipt.callId))
   assert(record.status==='ok','Read-only MCP call failed: '+name)
   const raw=receipt.truncated?JSON.parse(readFileSync(join(home,String(record.archive_rel_path)),'utf8')):JSON.parse(receipt.preview)
   assert(raw.isError!==true,'MCP tool returned an error')
   const value=raw.structuredContent??raw
   return {callId:receipt.callId,truncated:receipt.truncated,sha256:sha(JSON.stringify(value)),value,serverInfo:raw._meta?.['io.modelcontextprotocol/serverInfo']??null}
  }
  evidence.domains=await call('clus_domains',{})
  evidence.schema=await call('clus_tool_schema',{names:['runc_exec']})
  assert(evidence.domains.serverInfo?.version===expectedVersion&&evidence.schema.serverInfo?.version===expectedVersion,'MCP responses do not identify the expected installed version')
  evidence.autoImport=findProperty(evidence.schema.value,'auto_import')
  assert(evidence.autoImport?.type==='boolean','Refreshed runc_exec.auto_import:boolean is missing')
  evidence.calls=store.db.readTx(db=>db.prepare('SELECT call_id,tool_name,status,connection_revision FROM mcp_connection_calls ORDER BY rowid').all())
  assert(evidence.calls.length===2&&evidence.calls.every(row=>['clus_domains','clus_tool_schema'].includes(row.tool_name)),'Unexpected remote call')
  evidence.status='passed'
 }catch(error){evidence.status='failed';evidence.error=errorText(error).split(password).join('[REDACTED]')}
 finally{await gateway?.close();store?.close();rmSync(home,{recursive:true,force:true})}
 return evidence
}

async function forwarder(remote,model,evidence,reasoning){
 let active=0,maximum=0
 const server=createServer(async(req,res)=>{
  const controller=new AbortController(),decoder=new TextDecoder();let row,live=false,buffer=''
  const finish=()=>{if(live){live=false;active--;row.finishedAt=new Date().toISOString()}}
  const consume=line=>{
   if(!line.startsWith('data: '))return
   const data=line.slice(6).trim();if(data==='[DONE]'){row.providerDone=true;finish();return}
   let chunk;try{chunk=JSON.parse(data)}catch{return}
   for(const choice of chunk.choices??[]){
    for(const tool of choice.delta?.tool_calls??[]){const saved=row.calls[tool.index]??={id:tool.id??'',name:'',arguments:''};if(tool.id)saved.id=tool.id;saved.name+=tool.function?.name??'';saved.arguments+=tool.function?.arguments??''}
    row.text+=choice.delta?.content??''
    if(choice.finish_reason){row.finishReason=choice.finish_reason;finish()}
   }
   if(chunk.usage)row.usage=chunk.usage
  }
  res.on('close',()=>{finish();controller.abort()})
  try{
   const parts=[];let size=0
   for await(const chunk of req){size+=chunk.length;assert(size<=1024*1024,'HTTP request byte ceiling exceeded');parts.push(chunk)}
   const raw=Buffer.concat(parts),body=JSON.parse(raw),tools=(body.tools??[]).map(tool=>tool.function?.name??tool.name)
   assert(req.method==='POST'&&req.url==='/v1/chat/completions'&&body.model===model,'Unexpected model request')
   if(reasoning&&(body.reasoning_effort!=='none'||body.max_completion_tokens!==4096)){
    (evidence.forwarderRejections??=[]).push({code:'explicit_reasoning_or_output_limit_not_applied',parameters:Object.fromEntries(Object.entries(body).filter(([key])=>!['messages','tools'].includes(key)))})
    throw Error('Native SDK did not apply reasoning_effort:none with unchanged max_completion_tokens:4096; no upstream POST sent')
   }
   const role=tools.some(name=>routerTools.includes(name))?'router':tools.some(name=>workerTools.includes(name))?'worker':'other'
   assert(role!=='other'&&tools.every(name=>(role==='router'?routerTools:workerTools).includes(name)),'Unscoped model tools exposed')
   row={ordinal:evidence.requests.length+1,model,role,bytes:raw.length,sha256:sha(raw),tools,body,calls:[],text:'',startedAt:new Date().toISOString(),status:'sending'}
   evidence.requests.push(row);live=true;active++;maximum=Math.max(maximum,active)
   const upstream=await fetch(remote+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer loopback-magpie-router-acceptance'},body:raw,signal:controller.signal})
   row.httpStatus=upstream.status;row.status='streaming';res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'text/event-stream'})
   if(upstream.body)for await(const chunk of upstream.body){
    buffer+=decoder.decode(chunk,{stream:true});let end
    while((end=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,end).replace(/\r$/u,''));buffer=buffer.slice(end+1)}
    if(!res.destroyed)res.write(chunk)
   }
   buffer+=decoder.decode();if(buffer)consume(buffer);row.status=upstream.ok?'complete':'provider_error';finish();res.end()
  }catch(error){finish();if(row){row.status=row.finishReason?'consumer_finished':res.destroyed?'consumer_closed':'failed';if(!res.destroyed)row.error=errorText(error)}if(!res.destroyed)res.destroy(error instanceof Error?error:Error('Forward failed'))}
 })
 await new Promise((ok,no)=>server.once('error',no).listen(0,'127.0.0.1',ok))
 return {url:'http://127.0.0.1:'+server.address().port+'/v1',peak:()=>maximum,async close(){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve))}}
}

async function startHost(remote,model,evidence,reasoning){
 const work=mkdtempSync(join(tmpdir(),'assistant-router-live-')),home=join(work,'home'),profile=join(home,'profiles','cluskit-web'),modules=join(profile,'node_modules','@cluskit')
 mkdirSync(modules,{recursive:true,mode:0o700})
 for(const name of ['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'])symlinkSync(join(root,'packages',name),join(modules,name),'dir')
 writeFileSync(join(profile,'package.json'),readFileSync(join(root,'profiles/cluskit-web/package.json')),{mode:0o600})
 const wire=await forwarder(remote,model,evidence,reasoning)
 writeFileSync(join(profile,'cordis.patch.yml'),JSON.stringify([{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},{id:'llm-pi-ai',config:{providers:{'magpie-router-live':{
  displayName:'Magpie Router live acceptance',api:'openai-completions',baseURL:wire.url,apiKeyEnv:'CLUSKIT_ROUTER_MAGPIE_LOCAL',models:[{id:model,name:model,contextWindow:65536,input:['text'],
   ...reasoning?{maxTokens:4096,reasoningEfforts:{off:'none',low:'low',high:'high',max:'max'},compat:{thinkingFormat:'openai',supportsReasoningEffort:true}}:{}}],
 }}}}]),{mode:0o600})
 const require=createRequire(import.meta.url),pkg=require.resolve('@deepseek-ai/dsh/package.json'),manifest=JSON.parse(readFileSync(pkg,'utf8'))
 assert(manifest.version==='0.2.3-alpha.4','Unexpected DSH pin')
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+)$/u.test(key)))
 const child=spawn(process.execPath,[resolve(dirname(pkg),manifest.bin.dsh),'--profile','cluskit-web','--host','127.0.0.1','--port','0','--no-open'],{cwd:work,
  env:{...inherited,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(work,'agents'),XDG_CONFIG_HOME:join(work,'config'),XDG_CACHE_HOME:join(work,'cache'),XDG_DATA_HOME:join(work,'data'),XDG_STATE_HOME:join(work,'state'),TMPDIR:work,DSH_TELEMETRY_DISABLED:'1',CLUSKIT_ROUTER_MAGPIE_LOCAL:'loopback-magpie-router-acceptance',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe']})
 let logs='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+String(chunk)).slice(-65536)})
 const closed=new Promise(resolve=>child.once('close',resolve))
 async function close(){if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref();await closed;clearTimeout(timer)}await wire.close();rmSync(work,{recursive:true,force:true});evidence.cleanup={hostStopped:true,forwarderClosed:true,temporaryProfileRemoved:true}}
 try{
  const ready=await until('DSH startup',async()=>({url:logs.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1],exit:child.exitCode}),value=>{if(value.exit!==null)throw Error('DSH exited before startup: '+redact(logs).slice(-4000));return !!value.url},75000)
  const signIn=new URL(ready.url),origin=signIn.origin,exchange=await fetch(signIn,{redirect:'manual',signal:AbortSignal.timeout(10000)}),cookie=exchange.headers.getSetCookie()[0]?.split(';')[0]
  assert(exchange.status===303&&cookie,'Owner authentication exchange failed')
  async function rpc(method,request={}){
   const rpcId=randomUUID(),response=await fetch(origin+'/api/cluskit.ui/'+method,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId,method:'cluskit.ui/'+method,payload:{args:{request}}}),signal:AbortSignal.timeout(20000)})
   assert(response.ok,'RPC HTTP '+response.status+' '+method);const envelope=await response.json()
   assert(envelope.rpcId===rpcId&&envelope.result?.ok===true,'RPC '+method+': '+JSON.stringify(envelope.result?.error))
   return envelope.result.value
  }
  function inspect(read){const db=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
  function records(){const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(item=>item.isDirectory()?walk(join(dir,item.name)):[join(dir,item.name)]);return walk(join(home,'sessions')).filter(path=>path.endsWith('.jsonl')).flatMap(path=>readFileSync(path,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)))}
  return {rpc,inspect,records,wire,close,logs:()=>redact(logs)}
 }catch(error){await close();throw error}
}

function audit(host){return host.inspect(db=>{
 const names=['tasks','task_revisions','control_records','assistant_triggers','assistant_inputs','assistant_intents','assistant_decisions','assistant_projection_outbox','assistant_route_batches','assistant_route_batch_inputs','router_epochs','router_epoch_batches','router_checkpoints','router_carriers','router_proposals','router_query_snapshots','router_model_charges','router_deferred_inputs','router_indeterminate_batches','run_assignments','run_results','run_questions','run_model_charges','rsi_context_selections','rsi_wire_attempts','rsi_transport_proofs']
 const existing=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name))
 return Object.fromEntries(names.filter(name=>existing.has(name)).map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]))
})}

function liveCounts(scene,host){
 const charges=rows=>({total:rows.length,known:rows.filter(row=>row.state==='known').length,unknown:rows.filter(row=>row.state==='unknown').length,
  reserved:rows.filter(row=>row.state==='reserved').length,reservedTokens:rows.reduce((sum,row)=>sum+Number(row.reserved_tokens??0),0)})
 return {physicalSends:scene.requests.length,routerSends:scene.requests.filter(row=>row.role==='router').length,workerSends:scene.requests.filter(row=>row.role==='worker').length,
  routerUsage:charges(scene.store?.router_model_charges??[]),workerUsage:charges(scene.store?.run_model_charges??[]),querySnapshots:scene.store?.router_query_snapshots?.length??0,maxConcurrentModels:host.wire.peak()}
}

async function modelScene(remote,model,reasoning){
 const scene={model,...reasoning?{reasoning}:{},startedAt:new Date().toISOString(),requests:[],actions:[],checks:[]};let host
 try{
  host=await startHost(remote,model,scene,reasoning)
  async function call(method,request={}){try{const result=await host.rpc(method,request);scene.actions.push({method,request,result});return result}catch(error){scene.actions.push({method,request,error:errorText(error)});throw error}}
  const {sessionId}=await call('openAssistant');scene.sessionId=sessionId
  const limits=await call('runtimeSettings',{sessionId})
  await call('configureRuntime',{sessionId,expectedRevision:limits.revision,requestKey:randomUUID(),modelSlots:1,maxResident:2,maxCalls:8,maxTokens:131072})
  const policy=await call('policySettings'),route={provider:'magpie-router-live',model,...reasoning?{reasoningEffort:'off'}:{}}
  if(reasoning){const choice=policy.models.find(row=>row.provider===route.provider&&row.model===model);assert(choice?.efforts.some(effort=>effort.id==='off'),'Native model capability does not offer canonical off; no model request permitted');scene.nativeModelChoice=choice}
  await call('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  const suffix=randomUUID().slice(0,8),label='P1_SAMPLE_'+suffix,newLabel='P1_NEW_'+suffix
  const sampleText='新建独立任务“'+label+'”：只依据离线样本 node-a 温度60与阈值80核对；Worker先读取本任务上下文，然后提一个报告格式问题并等待我的正式答复。不得访问设备、网络或shell，不自动验收。'
  const sample=await call('admitAssistant',{sessionId,clientMessageId:randomUUID(),content:sampleText})
  scene.sample={...sample,content:sampleText,label}
  const source=await until('first sample Task is accepted',async()=>host.inspect(db=>{
   const deferred=db.prepare('SELECT code FROM router_deferred_inputs WHERE input_id=? AND released_at IS NULL').get(sample.inputId)
   if(deferred)throw Error('Sample input deferred: '+deferred.code)
   return db.prepare('SELECT task_id,state FROM assistant_inputs WHERE (input_id=? OR parent_input_id=?) AND task_id IS NOT NULL ORDER BY rowid LIMIT 1').get(sample.inputId,sample.inputId)
  }),row=>typeof row?.task_id==='string',120000)
  const sampleId=source.task_id
  const initial=await until('sample Worker finishes a bounded question or explicit report',async()=>host.rpc('runtimeTask',{sessionId,taskId:sampleId}),view=>view.questions.some(question=>question.state==='pending')||view.reports.some(report=>['blocked','ready','failed'].includes(report.kind)),120000)
  scene.initialTask=initial
  const epochBefore=host.inspect(db=>db.prepare("SELECT * FROM router_epochs WHERE source_session_id=? AND state='active'").all(sessionId))
  assert(epochBefore.length===1&&epochBefore[0].execution_session_id!==sessionId,'No independent active Router epoch')
  const task=initial.task
  const queryText='查询任务 '+sampleId+' 的当前状态和要求，请先实际 search，再 read 获得本地持久 QuerySnapshot，仅引用 snapshot 提交 query，不要自行编写查询回复。'
  const controlText='暂停任务 '+sampleId+'，预期任务 revision='+task.revision+'、controlRevision='+task.controlRevision+'，只暂停本地认知，不改变现场设备。'
  const acceptText='新建独立任务“'+newLabel+'”：只依据离线样本 node-z 温度55与阈值80核对；Worker先读本任务上下文，再提一个报告格式问题并等待我的正式答复，不访问设备或自动验收。'
  const content=[queryText,controlText,acceptText].join('\n'),request={sessionId,clientMessageId:randomUUID(),content}
  const mixed=await call('admitAssistant',request),duplicate=await call('admitAssistant',request)
  scene.mixed={...mixed,content,queryText,controlText,acceptText}
  assert(duplicate.duplicate===true&&duplicate.admissionId===mixed.admissionId,'Mixed admission was not idempotent')
  const committed=await until('mixed query/control/accept decision is committed',async()=>{
   const data=audit(host),intents=data.assistant_intents.filter(intent=>intent.parent_input_id===mixed.inputId)
   if(data.router_indeterminate_batches?.some(batch=>batch.resolved_at===null))throw Error('Router dispatch became indeterminate')
   const deferred=data.router_deferred_inputs?.find(row=>row.input_id===mixed.inputId&&row.released_at===null)
   if(deferred)throw Error('Mixed input deferred: '+deferred.code)
   return {intents,tasks:data.tasks,epochs:data.router_epochs,batches:data.router_epoch_batches}
  },value=>value.intents.length>=3&&value.intents.every(intent=>intent.state==='committed'),150000)
  const actualKinds=committed.intents.map(intent=>intent.kind)
  assert(actualKinds.length===3&&['query','control','accept'].every(kind=>actualKinds.includes(kind)),'Mixed input did not yield exactly query/control/accept')
  for(const intent of committed.intents)assert(content.slice(intent.span_start,intent.span_end)===intent.quote,'Intent quote/span is not the original raw fragment')
  assert(committed.tasks.length===2,'Mixed retry created duplicate Tasks')
  const paused=committed.tasks.find(row=>row.id===sampleId)
  assert(paused.control_intent==='pause'&&paused.control_revision===task.controlRevision+1,'Mixed control did not pause the exact task revision once')
  const afterEpoch=committed.epochs.find(row=>row.state==='active')
  assert(afterEpoch.epoch_id===epochBefore[0].epoch_id,'Two bounded batches did not reuse one Router epoch')
  assert(committed.batches.filter(batch=>batch.epoch_id===afterEpoch.epoch_id&&batch.state==='applied').length===2,'Same epoch did not apply both batches')
  const beforeRetry=scene.requests.length
  const beforeCounts=host.inspect(db=>({tasks:db.prepare('SELECT count(*) n FROM tasks').get().n,intents:db.prepare('SELECT count(*) n FROM assistant_intents').get().n,controls:db.prepare('SELECT count(*) n FROM control_records').get().n}))
  await call('retryAssistant',{sessionId});await delay(700)
  const afterCounts=host.inspect(db=>({tasks:db.prepare('SELECT count(*) n FROM tasks').get().n,intents:db.prepare('SELECT count(*) n FROM assistant_intents').get().n,controls:db.prepare('SELECT count(*) n FROM control_records').get().n}))
  assert(JSON.stringify(beforeCounts)===JSON.stringify(afterCounts),'Committed retry duplicated business decisions')
  const retryNewRouterRequests=scene.requests.slice(beforeRetry).filter(row=>row.role==='router').length
  assert(retryNewRouterRequests===0,'Committed input caused another Router model request')
  scene.checks.push({name:'same_epoch_mixed_intents_and_idempotency',status:'passed',epochId:afterEpoch.epoch_id,inputId:mixed.inputId,kinds:actualKinds,retryNewRouterRequests})
  const newTask=committed.tasks.find(row=>row.id!==sampleId)
  scene.newTask=await until('new task Worker reaches a bounded outcome',async()=>host.rpc('runtimeTask',{sessionId,taskId:newTask.id}),view=>view.questions.some(question=>question.state==='pending')||view.reports.some(report=>['blocked','ready','failed'].includes(report.kind)),120000)
  await until('Worker residency drains',async()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n),value=>value===0,20000)
  scene.store=audit(host);scene.nativeRecords=host.records()
  const queryIntent=committed.intents.find(intent=>intent.kind==='query'),derived=scene.store.assistant_inputs.find(input=>input.input_id===queryIntent.derived_input_id)
  const queryReplies=scene.store.assistant_projection_outbox.filter(item=>item.input_id===derived.input_id&&item.kind==='reply')
  const querySnapshots=scene.store.router_query_snapshots
  assert(queryReplies.length===1&&querySnapshots.some(snapshot=>snapshot.result_json===queryReplies[0].content),'Query reply was not a deterministic projection of an actual saved snapshot')
  const routerRequests=scene.requests.filter(row=>row.role==='router'),workerRequests=scene.requests.filter(row=>row.role==='worker')
  const called=routerRequests.flatMap(row=>row.calls.filter(Boolean).map(call=>call.name))
  assert(routerTools.every(tool=>called.includes(tool)),'Real Router did not call search/read/propose')
  assert(routerRequests.every(row=>row.tools.length===3&&routerTools.every(tool=>row.tools.includes(tool))),'Router model received a wider tool set')
  assert(routerRequests.length>0&&routerRequests.every(row=>JSON.stringify(row.body.messages).includes('内部Router批次索引')&&row.bytes<=65536),'Private Router manifest or byte bound is absent from an actual HTTP request')
  assert(scene.store.router_epochs.every(epoch=>epoch.execution_session_id!==sessionId),'Router reused the personal timeline execution Session')
  const routerSessionIds=new Set(scene.store.router_epochs.map(epoch=>epoch.execution_session_id))
  const routerSelections=new Set(scene.store.rsi_context_selections.filter(selection=>routerSessionIds.has(selection.session_id)).map(selection=>selection.selection_id))
  const routerWires=scene.store.rsi_wire_attempts.filter(wire=>routerSelections.has(wire.selection_id)&&wire.state!=='blocked')
  assert(routerWires.length===routerRequests.length&&scene.store.router_model_charges.length===routerRequests.length,'Router physical sends/wires/charges do not align')
  const routerWireIds=new Set(routerWires.map(wire=>wire.attempt_id)),armed=scene.store.rsi_transport_proofs.filter(proof=>routerWireIds.has(proof.attempt_id)&&proof.decision==='armed')
  assert(armed.length===routerRequests.length,'Actual Router sends do not match physical armed proofs')
  assert(scene.store.run_model_charges.length===workerRequests.length,'Worker physical sends/charges do not align')
  const workerSessionIds=new Set(scene.store.run_assignments.map(assignment=>assignment.execution_session_id)),workerSelections=new Set(scene.store.rsi_context_selections.filter(selection=>workerSessionIds.has(selection.session_id)).map(selection=>selection.selection_id))
  const workerWires=scene.store.rsi_wire_attempts.filter(wire=>workerSelections.has(wire.selection_id)&&wire.state!=='blocked'),workerWireIds=new Set(workerWires.map(wire=>wire.attempt_id))
  const workerArmed=scene.store.rsi_transport_proofs.filter(proof=>workerWireIds.has(proof.attempt_id)&&proof.decision==='armed')
  assert(workerWires.length===workerRequests.length&&workerArmed.length===workerRequests.length,'Worker physical sends/wires/armed proofs do not align')
  assert(host.wire.peak()===1,'Configured shared physical model slot was exceeded')
  if(reasoning)assert(scene.requests.every(row=>row.body.reasoning_effort==='none'&&row.body.max_completion_tokens===4096),'Explicit off to none mapping is absent from an actual HTTP request')
  let nativeSession
  const nativeCalls=[],nativeResults=[]
  for(const record of scene.nativeRecords){
   if(record.type==='session')nativeSession=record.id
   if(record.type==='tool/call')nativeCalls.push({sessionId:nativeSession,...record.data})
   if(record.type==='tool/result')nativeResults.push({sessionId:nativeSession,callId:record.data.message.toolCallId,isError:record.data.message.isError})
  }
  const succeeded=new Set(nativeCalls.filter(call=>routerSessionIds.has(call.sessionId)&&nativeResults.some(result=>result.sessionId===call.sessionId&&result.callId===call.callId&&result.isError===false)).map(call=>call.name))
  assert(routerTools.every(tool=>succeeded.has(tool)),'A required Router tool has no successful execution in native DSH Session records')
  scene.nativeAudit={routerToolCalls:nativeCalls.filter(call=>routerSessionIds.has(call.sessionId)),successfulRouterTools:[...succeeded].sort()}
  const toolErrors=scene.nativeRecords.filter(record=>record.type==='tool/result'&&record.data.message.isError)
  scene.summary={tasks:scene.store.tasks.length,epochs:scene.store.router_epochs.length,appliedBatches:scene.store.router_epoch_batches.filter(batch=>batch.state==='applied').length,intents:scene.store.assistant_intents.length,
   querySnapshots:querySnapshots.length,physicalSends:scene.requests.length,routerSends:routerRequests.length,workerSends:workerRequests.length,routerWires:routerWires.length,routerCharges:scene.store.router_model_charges.length,
   routerArmedProofs:armed.length,workerCharges:scene.store.run_model_charges.length,workerWires:workerWires.length,workerArmedProofs:workerArmed.length,rejectedTools:toolErrors.length,maxConcurrentModels:host.wire.peak(),queryReplySnapshot:querySnapshots.find(snapshot=>snapshot.result_json===queryReplies[0].content).snapshot_id,...liveCounts(scene,host)}
  scene.status='passed';console.log(model+': '+JSON.stringify(scene.summary))
 }catch(error){scene.status='failed';scene.error=errorText(error);if(host){scene.hostLogs=host.logs().slice(-12000);try{scene.store=audit(host);scene.nativeRecords=host.records();scene.summary=liveCounts(scene,host)}catch(caught){scene.captureError=errorText(caught)}}console.error(model+': '+scene.error)}
 finally{await host?.close();scene.finishedAt=new Date().toISOString()}
 return scene
}

if(import.meta.main){
 assert(/^24\./u.test(process.versions.node),'Use the installed non-hardened Node 24')
 const args=process.argv.slice(2),option=(name,fallback)=>{const index=args.indexOf(name);return index<0?fallback:args[index+1]??fallback}
 if(args.includes('--help')){console.log('Choose --mcp-only or --run-models. --models defaults to group/mxflash. --reasoning-effort none is an explicit workbuddy-only scene: native Policy selects canonical off, provider maps off to the gateway wire reasoning_effort:none; output cap remains 4096. No budget is increased.');process.exit(0)}
 const out=resolve(option('--out',join(tmpdir(),'assistant-router-live-'+Date.now()+'.json')))
 assert(args.includes('--mcp-only')!==args.includes('--run-models'),'Choose exactly --mcp-only or --run-models; no implicit model or remote execution')
 const evidence={version:1,at:new Date().toISOString(),node:process.version,dsh:'0.2.3-alpha.4'}
 if(args.includes('--mcp-only')){evidence.mcp=await refresh205(option('--expected-version','0.1.1-acceptance-25.20261211+workspace0ccd6fea17e4'));evidence.status=evidence.mcp.status}
 else{
  const remote=option('--gateway','http://127.0.0.1:3425/v1'),url=new URL(remote)
  assert(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash,'Only the local magpie gateway is permitted')
  const models=option('--models','group/mxflash').split(','),catalog=await fetch(remote+'/models',{signal:AbortSignal.timeout(10000)}).then(response=>response.json())
  for(const model of models)assert(catalog.data.some(row=>row.id===model),'Existing gateway model is unavailable: '+model)
  const effort=option('--reasoning-effort',undefined)
  assert(effort===undefined||effort==='none','Only the explicitly approved none reasoning scene is supported')
  let reasoning
  if(effort){
   assert(models.length===1&&models[0]==='workbuddy/deepseek-v4.1-flash','The explicit none scene is restricted to one workbuddy model')
   const entry=catalog.data.find(row=>row.id===models[0])
   assert(['none','low','high','max'].every(level=>entry.reasoning_levels?.includes(level)),'Gateway catalog does not declare the required native reasoning map')
   reasoning={requested:'none',policyCanonicalEffort:'off',expectedWire:{reasoning_effort:'none',max_completion_tokens:4096},providerDeclaration:{reasoningEfforts:{off:'none',low:'low',high:'high',max:'max'},compat:{thinkingFormat:'openai',supportsReasoningEffort:true}},gatewayCatalogEntry:entry}
  }
  evidence.gateway=remote;evidence.scenes=[]
  for(const model of models){const scene=await modelScene(remote,model,reasoning);evidence.scenes.push(scene);writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});if(scene.status!=='passed')break}
  evidence.status=evidence.scenes.length===models.length&&evidence.scenes.every(scene=>scene.status==='passed')?'passed':'failed'
 }
 writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});console.log('P1 live evidence: '+out)
 if(evidence.status!=='passed')process.exitCode=1
}
