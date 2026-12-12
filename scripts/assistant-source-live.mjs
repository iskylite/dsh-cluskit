/** Explicit local Source acceptance. No build, device, MCP or SSH execution. */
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

const root=fileURLToPath(new URL('../',import.meta.url)),model='group/mxflash',provider='magpie-source-live'
const routerTools=['assistant_router_search','assistant_router_read','assistant_router_propose']
const workerTools=['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question','assistant_worker_ack','assistant_worker_handback']
const sha=value=>createHash('sha256').update(value).digest('hex')
const assert=(condition,message)=>{if(!condition)throw Error(message)}
const message=error=>error instanceof Error?error.message:String(error)
const redact=value=>value.replace(/([?&]token=)[^\s)]+/gu,'$1[REDACTED]')
async function until(label,read,accept,evidence,timeout=150000){
 const deadline=Date.now()+timeout;let last
 while(Date.now()<deadline){assert(!evidence.fatal,evidence.fatal);last=await read();if(accept(last))return last;await delay(200)}
 throw Error('Timeout '+label+': '+JSON.stringify(last).slice(0,3000))
}
function recordFiles(home){
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(item=>item.isDirectory()?walk(join(dir,item.name)):[join(dir,item.name)])
 return walk(join(home,'sessions')).filter(path=>path.endsWith('.jsonl')).flatMap(path=>readFileSync(path,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)))
}
async function forwarder(remote,evidence,allowModels){
 let active=0,peak=0,beforeRequest=()=>{}
 const server=createServer(async(req,res)=>{
  const controller=new AbortController(),decoder=new TextDecoder();let row,live=false,buffer=''
  const finish=()=>{if(live){live=false;active--;row.finishedAt=new Date().toISOString()}}
  const consume=line=>{
   if(!line.startsWith('data: '))return
   const data=line.slice(6).trim();if(data==='[DONE]'){row.providerDone=true;finish();return}
   let value;try{value=JSON.parse(data)}catch{return}
   for(const choice of value.choices??[]){
    for(const tool of choice.delta?.tool_calls??[]){const call=row.calls[tool.index]??={id:tool.id??'',name:'',arguments:''};if(tool.id)call.id=tool.id;call.name+=tool.function?.name??'';call.arguments+=tool.function?.arguments??''}
    row.text+=choice.delta?.content??''
    if(choice.finish_reason){row.finishReason=choice.finish_reason;finish();if(['length','content_filter','error'].includes(choice.finish_reason))evidence.fatal='Provider finish: '+choice.finish_reason}
   }
   if(value.usage)row.usage=value.usage
  }
  res.on('close',()=>{finish();controller.abort()})
  try{
   const parts=[];let bytes=0
   for await(const part of req){bytes+=part.length;assert(bytes<=1024*1024,'Request byte ceiling');parts.push(part)}
   const raw=Buffer.concat(parts),body=JSON.parse(raw),tools=(body.tools??[]).map(tool=>tool.function?.name??tool.name)
   assert(req.method==='POST'&&req.url==='/v1/chat/completions'&&body.model===model,'Unexpected provider request')
   assert(allowModels,'Models forbidden in prepare-only scene');assert(!evidence.fatal,evidence.fatal);beforeRequest()
   const role=tools.some(name=>routerTools.includes(name))?'router':tools.some(name=>workerTools.includes(name))?'worker':'other'
   assert(role!=='other'&&tools.every(name=>(role==='router'?routerTools:workerTools).includes(name)),'Unscoped model tools')
   assert(evidence.requests.length<16,'Scene send ceiling reached')
   row={ordinal:evidence.requests.length+1,role,model,tools,body,bytes:raw.length,sha256:sha(raw),calls:[],text:'',status:'sending',startedAt:new Date().toISOString()}
   evidence.requests.push(row);live=true;active++;peak=Math.max(peak,active)
   const upstream=await fetch(remote+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer loopback-magpie-source-acceptance'},body:raw,signal:controller.signal})
   row.httpStatus=upstream.status;if(!upstream.ok)evidence.fatal='Provider HTTP '+upstream.status
   res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'text/event-stream'})
   if(upstream.body)for await(const chunk of upstream.body){buffer+=decoder.decode(chunk,{stream:true});let end
    while((end=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,end).replace(/\r$/u,''));buffer=buffer.slice(end+1)}
    if(!res.destroyed)res.write(chunk)
   }
   buffer+=decoder.decode();if(buffer)consume(buffer);row.status=upstream.ok?'complete':'provider_error';finish();res.end()
  }catch(error){
   finish();if(row){row.status=row.finishReason?'consumer_finished':res.destroyed?'consumer_closed':'failed';if(!res.destroyed)row.error=message(error)}
   else(evidence.forwarderRejections??=[]).push({at:new Date().toISOString(),error:message(error)})
   if(!row?.finishReason)evidence.fatal??=message(error)
   if(!res.destroyed)res.destroy(error instanceof Error?error:Error('Forward failed'))
  }
 })
 await new Promise((ok,no)=>server.once('error',no).listen(0,'127.0.0.1',ok))
 return {url:'http://127.0.0.1:'+server.address().port+'/v1',peak:()=>peak,setPreflight:fn=>{beforeRequest=fn},async close(){server.closeAllConnections();if(server.listening)await new Promise(done=>server.close(done))}}
}
async function startHost(remote,evidence,allowModels){
 const work=mkdtempSync(join(tmpdir(),'assistant-source-live-')),home=join(work,'home'),profile=join(home,'profiles','cluskit-web'),modules=join(profile,'node_modules','@cluskit')
 mkdirSync(modules,{recursive:true,mode:0o700})
 for(const name of ['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'])symlinkSync(join(root,'packages',name),join(modules,name),'dir')
 writeFileSync(join(profile,'package.json'),readFileSync(join(root,'profiles/cluskit-web/package.json')),{mode:0o600})
 const wire=await forwarder(remote,evidence,allowModels)
 writeFileSync(join(profile,'cordis.patch.yml'),JSON.stringify([{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},
  {id:'llm-pi-ai',config:{providers:{[provider]:{displayName:'Magpie Source acceptance',api:'openai-completions',baseURL:wire.url,
   apiKeyEnv:'CLUSKIT_SOURCE_MAGPIE_LOCAL',models:[{id:model,name:model,contextWindow:65536,input:['text']}]}}}}]),{mode:0o600})
 const require=createRequire(import.meta.url),pkg=require.resolve('@deepseek-ai/dsh/package.json'),manifest=JSON.parse(readFileSync(pkg,'utf8'))
 assert(manifest.version==='0.2.3-alpha.4','Unexpected DSH pin')
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+)$/u.test(key)))
 const child=spawn(process.execPath,[resolve(dirname(pkg),manifest.bin.dsh),'--profile','cluskit-web','--host','127.0.0.1','--port','0','--no-open'],{cwd:work,env:{...inherited,
  HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(work,'agents'),XDG_CONFIG_HOME:join(work,'config'),XDG_CACHE_HOME:join(work,'cache'),XDG_DATA_HOME:join(work,'data'),
  XDG_STATE_HOME:join(work,'state'),TMPDIR:work,DSH_TELEMETRY_DISABLED:'1',CLUSKIT_SOURCE_MAGPIE_LOCAL:'loopback-magpie-source-acceptance',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe']})
 let logs='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+String(chunk)).slice(-65536)})
 const stopped=new Promise(done=>child.once('close',done))
 async function close(){
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref();await stopped;clearTimeout(timer)}
  await wire.close();rmSync(work,{recursive:true,force:true});evidence.cleanup={hostStopped:true,forwarderClosed:true,temporaryProfileRemoved:true}
 }
 try{
  const ready=await until('DSH startup',async()=>({url:logs.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1],exit:child.exitCode}),value=>{
   if(value.exit!==null)throw Error('DSH exited: '+redact(logs).slice(-5000));return !!value.url
  },evidence,75000)
  const signIn=new URL(ready.url),origin=signIn.origin,response=await fetch(signIn,{redirect:'manual',signal:AbortSignal.timeout(10000)}),cookie=response.headers.getSetCookie()[0]?.split(';')[0]
  assert(response.status===303&&cookie,'Owner authentication exchange failed')
  async function rpc(method,request={},namespace='cluskit.ui'){
   const rpcId=randomUUID(),res=await fetch(origin+'/api/'+namespace+'/'+method,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},
    body:JSON.stringify({type:'client-request',rpcId,method:namespace+'/'+method,payload:{args:{request}}}),signal:AbortSignal.timeout(20000)})
   assert(res.ok,'RPC HTTP '+res.status+' '+method);const result=await res.json()
   assert(result.rpcId===rpcId&&result.result?.ok===true,'RPC '+method+': '+JSON.stringify(result.result?.error));return result.result.value
  }
  function inspect(fn){const db=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true});try{return fn(db)}finally{db.close()}}
  const records=()=>recordFiles(home)
  wire.setPreflight(()=>{const error=records().find(row=>row.type==='tool/result'&&row.data.message.isError);if(error)throw Error('Native tool rejected: '+JSON.stringify(error.data).slice(0,1000))})
  return {rpc,inspect,records,wire,close,logs:()=>redact(logs)}
 }catch(error){await close();throw error}
}
const tables=['tasks','task_revisions','control_records','ops_assets','asset_topology_relations','asset_drift_events','assistant_triggers','assistant_inputs','assistant_input_ownership',
 'source_ports','source_events','source_input_origins','source_subscriptions','source_deliveries','source_ingest_batches','source_quarantine','source_owner_actions',
 'task_runs','run_assignments','run_inputs','run_input_snapshots','run_deliveries','run_questions','run_results','run_worker_input_actions','run_model_charges',
 'router_epochs','router_epoch_batches','router_model_charges','router_indeterminate_batches','router_deferred_inputs','rsi_context_selections','context_manifests','rsi_wire_attempts','rsi_transport_proofs']
const audit=host=>host.inspect(db=>Object.fromEntries(tables.map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()])))
function texts(row){return row.body.messages.flatMap(value=>typeof value.content==='string'?[value.content]:(value.content??[]).flatMap(block=>block.type==='text'?[block.text]:[]))}
function frozenInputs(row){return texts(row).flatMap(text=>{try{const value=JSON.parse(text);return value.purpose==='readonly_worker'&&Array.isArray(value.inputs)?value.inputs:[]}catch{return []}})}
function workerIndexes(row){return texts(row).flatMap(text=>text.split('\n').flatMap(line=>{try{const value=JSON.parse(line);return value.run&&Array.isArray(value.frozenInputs)?[{body:line,index:value}]:[]}catch{return []}}))}
function verifyEvidence(evidence){
 const store=evidence.store,{taskId,port}=evidence,event=evidence.observation.event,worker=evidence.requests.filter(row=>row.role==='worker'),router=evidence.requests.filter(row=>row.role==='router')
 assert(!evidence.fatal&&!evidence.sourceState.failures.length,'Provider, tool or Source consumer failed')
 assert(sha(event.content)===event.content_digest,'Source content digest mismatch')
 const carrying=worker.filter(row=>frozenInputs(row).some(input=>input.inputMode==='context'&&input.content===event.content&&input.ownershipRevision===0&&input.authority==='readonly_background'))
 assert(carrying.length>0,'No actual model HTTP request contains the readonly Source background')
 assert(store.assistant_input_ownership.every(row=>row.input_id!==event.input_id),'Context incorrectly acquired InputOwnership')
 assert(JSON.stringify(store.task_revisions.filter(row=>row.task_id===taskId))===JSON.stringify(evidence.initialContract),'Source context changed the task contract')
 const bound=store.context_manifests.filter(row=>row.task_id===taskId).filter(row=>JSON.parse(row.message_refs_json).workerInputs?.some(input=>input.inputId===event.input_id&&input.inputMode==='context'&&input.ownershipRevision===0&&input.sha256===event.content_digest&&input.contextRefs.some(ref=>ref.sourceId===port.sourceId&&ref.eventId===event.event_id&&ref.subscriptionId===evidence.subscription.subscriptionId&&ref.contentDigest===event.content_digest)))
 assert(bound.length>0,'Actual ContextManifest lacks source/inputMode/hash binding')
 const timeline=evidence.requests.flatMap(row=>{
  const start=Date.parse(row.startedAt),end=Date.parse(row.finishedAt)
  assert(Number.isFinite(start)&&Number.isFinite(end)&&end>=start,'HTTP timestamps incomplete')
  return [{at:start,delta:1},{at:end,delta:-1}]
 }).sort((a,b)=>a.at-b.at||a.delta-b.delta)
 let active=0,peak=0;for(const tick of timeline){active+=tick.delta;peak=Math.max(peak,active)}
 assert(active===0&&peak===1,'Shared observed model concurrency exceeded one')
 const physicalLinks=[],workerIds=new Set(store.run_assignments.map(row=>row.execution_session_id)),routerIds=new Set(store.router_epochs.map(row=>row.execution_session_id))
 for(const [role,ids,requests,charges]of [['worker',workerIds,worker,store.run_model_charges],['router',routerIds,router,store.router_model_charges]]){
  const selections=new Map(store.rsi_context_selections.filter(row=>ids.has(row.session_id)).map(row=>[row.selection_id,row]))
  const wires=store.rsi_wire_attempts.filter(row=>selections.has(row.selection_id)&&row.state!=='blocked').sort((a,b)=>a.created_at-b.created_at),wireIds=new Set(wires.map(row=>row.attempt_id))
  const proofs=store.rsi_transport_proofs.filter(row=>wireIds.has(row.attempt_id)&&row.decision==='armed')
  assert(wires.length===requests.length&&charges.length===requests.length&&proofs.length===requests.length,role+' HTTP/wire/charge/armed counts differ')
  assert(charges.every(row=>['known','unknown'].includes(row.state)&&wireIds.has(row.wire_attempt_id)),role+' charge is unsettled or orphaned')
  for(const [index,request]of requests.entries()){
   const wire=wires[index],selection=selections.get(wire.selection_id),proof=proofs.find(row=>row.attempt_id===wire.attempt_id),manifest=store.context_manifests.find(row=>row.manifest_id===wire.manifest_id)
   const serialized=JSON.stringify(request.body)
   assert(sha(serialized)===request.sha256&&Buffer.byteLength(serialized)===request.bytes,'Saved actual HTTP body fails its own bytes/hash')
   assert(manifest?.session_id===selection.session_id&&texts(request).some(text=>text.includes(selection.session_id)),'Actual HTTP Session identity differs from native selection/manifest')
   assert(Math.abs(Date.parse(request.startedAt)-wire.created_at)<5000,'HTTP and matching ordered wire are temporally unrelated')
   assert(wire.provider===provider&&wire.model===model,'Native wire route differs from actual HTTP route')
   // Pinned pi-ai exposes a headers-time seam. This proof hashes the guarded
   // DSH envelope, not the later SDK HTTP serialization observed by the proxy.
   assert(proof.payload_sha===wire.envelope_sha256&&proof.body_bytes<=wire.bytes&&request.bytes<=wire.bytes,'Native admitted-envelope proof mismatch')
   assert(manifest.object_subgraph_digest===selection.digest,'Selection and actual manifest digest differ')
   if(role==='worker')assert(workerIndexes(request).some(value=>value.index.run.executionSessionId===selection.session_id&&sha(value.body)===manifest.object_subgraph_digest&&
    JSON.stringify(value.index.frozenInputs)===JSON.stringify(JSON.parse(manifest.message_refs_json).workerInputs)),'Actual Worker HTTP index differs from saved manifest digest/input refs')
   physicalLinks.push({requestOrdinal:request.ordinal,role,sessionId:selection.session_id,actualHttpSha256:request.sha256,actualHttpBytes:request.bytes,
    attemptId:wire.attempt_id,selectionId:selection.selection_id,manifestId:manifest.manifest_id,manifestDigest:manifest.object_subgraph_digest,
    admittedEnvelopeSha256:proof.payload_sha,admittedEnvelopeBytes:proof.body_bytes,proofBoundary:'pi-ai headers-time admitted DSH envelope; not SDK HTTP bytes',
    association:'same Session, route, ordinal under observed slot=1, and native admission/HTTP start within five seconds'})
  }
 }
 assert(worker.length<=8&&store.run_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0)<=131072,'Task budget changed or exceeded')
 assert(store.tasks.length===1&&store.tasks[0].status!=='completed','Source created another Task or automatically accepted the report')
 assert(!evidence.nativeRecords.some(row=>row.type==='tool/result'&&row.data.message.isError),'Native tool failure')
 const ready=evidence.finalTask.reports.find(row=>row.kind==='ready')
 assert(ready?.summary.includes(evidence.observation.drift.event_id)&&ready.summary.includes(evidence.assets.node.objectRef)&&ready.summary.includes(evidence.topologyPreview.previewDigest),'Ready report does not cite actual domain evidence')
 return {physicalLinks:physicalLinks.sort((a,b)=>a.requestOrdinal-b.requestOrdinal),summary:{tasks:store.tasks.length,sourceEvents:store.source_events.length,
  contextDeliveries:store.source_deliveries.length,sourceQuarantine:store.source_quarantine.length,physicalSends:evidence.requests.length,routerSends:router.length,workerSends:worker.length,
  backgroundHttpRequests:carrying.length,backgroundManifests:bound.length,workerKnown:store.run_model_charges.filter(row=>row.state==='known').length,
  workerUnknown:store.run_model_charges.filter(row=>row.state==='unknown').length,routerKnown:store.router_model_charges.filter(row=>row.state==='known').length,
  routerUnknown:store.router_model_charges.filter(row=>row.state==='unknown').length,workerReservedTokens:store.run_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0),
  routerReservedTokens:store.router_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0),maxConcurrentModels:peak,contractUnchanged:true,contextHasOwnership:false,reportAccepted:false}}
}
async function scene(remote,allowModels){
 const evidence={version:1,mode:allowModels?'live-model':'prepare-only',model,at:new Date().toISOString(),dsh:'0.2.3-alpha.4',node:process.version,requests:[],actions:[],checks:[]};let host
 try{
  host=await startHost(remote,evidence,allowModels)
  const call=async(method,request={},namespace='cluskit.ui')=>{try{const result=await host.rpc(method,request,namespace);evidence.actions.push({namespace,method,request,result});return result}catch(error){evidence.actions.push({namespace,method,request,error:message(error)});throw error}}
  const {sessionId}=await call('openAssistant');evidence.sessionId=sessionId
  evidence.schemaVersion=host.inspect(db=>db.prepare('SELECT max(version) version FROM schema_migrations').get().version)
  assert([19,20].includes(evidence.schemaVersion),'Source acceptance requires supported built schema 19 or 20')
  const cluster=await call('manualRegister',{requestKey:randomUUID(),asset:{kind:'cluster',displayName:'Source offline acceptance cluster'},reason:'Isolated local acceptance; no device access'},'cluskit.ledger')
  const node=await call('manualRegister',{requestKey:randomUUID(),asset:{kind:'node',displayName:'Source offline acceptance node'},reason:'Isolated local acceptance; no device access'},'cluskit.ledger')
  evidence.assets={cluster,node}
  let taskId,question,initial,paused,contract
  if(allowModels){
   const settings=await call('runtimeSettings',{sessionId})
   await call('configureRuntime',{sessionId,expectedRevision:settings.revision,requestKey:randomUUID(),modelSlots:1,maxResident:1,maxCalls:8,maxTokens:131072})
   const policy=await call('policySettings'),route={provider,model}
   await call('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
   const label='SOURCE_CONTEXT_'+randomUUID().slice(0,8)
   const admitted=await call('admitAssistant',{sessionId,clientMessageId:randomUUID(),content:'新建独立只读任务“'+label+'”：验收内部 Source 只读背景链路。初始尚未提供观测；Worker先用 assistant_worker_context 空对象读取本任务，再必须调用 assistant_worker_question 等待我确认报告格式，不能自行结束或声称已经检查现场。之后我会正式答复并恢复任务，运行时会提供 inputMode=context、authority=readonly_background 的资产漂移观测；只引用实际收到的背景事件 eventId、objectRef、cause、evidenceRef 形成简短 ready 报告，不把背景当批准，不改原要求，不新建任务，不访问设备、网络、MCP、shell，不自动验收。'})
   evidence.delegation=admitted
   const assigned=await until('accepted delegation',async()=>host.inspect(db=>{
    const failure=db.prepare('SELECT code FROM router_deferred_inputs WHERE input_id=? AND released_at IS NULL').get(admitted.inputId);if(failure)throw Error('Delegation deferred: '+failure.code)
    return db.prepare('SELECT task_id FROM assistant_inputs WHERE (input_id=? OR parent_input_id=?) AND task_id IS NOT NULL ORDER BY rowid LIMIT 1').get(admitted.inputId,admitted.inputId)
   }),value=>!!value?.task_id,evidence)
   taskId=assigned.task_id;evidence.taskId=taskId
   initial=await until('Worker question',async()=>{const view=await host.rpc('runtimeTask',{sessionId,taskId});if(view.reports.some(report=>['failed','blocked','ready'].includes(report.kind)))throw Error('Worker did not wait for Source background: '+JSON.stringify(view.reports));return view},value=>value.questions.some(q=>q.state==='pending'),evidence)
   question=initial.questions.find(q=>q.state==='pending');evidence.initialTask=initial
   await until('initial Worker residency drains',async()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n),value=>value===0,evidence,20000)
   contract=host.inspect(db=>db.prepare('SELECT * FROM task_revisions WHERE task_id=? ORDER BY revision').all(taskId));evidence.initialContract=contract
   await call('control',{sessionId,taskId,intent:'pause',expectedControlRevision:initial.task.controlRevision,reason:'Wait for local Source observation without any device operation'})
   paused=(await call('runtimeTask',{sessionId,taskId})).task
  }
  const port=await call('configureAssistantSource',{sessionId,kind:'health',scope:{objectRef:node.objectRef},mode:'auto',expectedRevision:0,requestKey:randomUUID()});evidence.port=port
  if(allowModels)evidence.subscription=await call('subscribeAssistantSource',{sessionId,sourceId:port.sourceId,taskId,mode:'context',expectedRevision:0,
   expectedTaskRevision:paused.revision,expectedControlRevision:paused.controlRevision,requestKey:randomUUID()})
  const snapshot=await call('topologySnapshot',{},'cluskit.ledger'),edit={expectedTopologyRevision:snapshot.topologyRevision,changes:[{op:'upsert',category:'membership',type:'physical_parent',parentRef:cluster.objectRef,childRef:node.objectRef}]}
  const preview=await call('previewTopologyEdit',edit,'cluskit.ledger');assert(preview.conflicts.length===0,'Unexpected local topology hold')
  evidence.topology=await call('commitTopologyEdit',{...edit,previewDigest:preview.previewDigest},'cluskit.ledger');evidence.topologyPreview=preview
  const observed=await until('actual domain event consumed',async()=>host.inspect(db=>({
   drift:db.prepare('SELECT * FROM asset_drift_events WHERE object_ref=? ORDER BY rowid DESC LIMIT 1').get(node.objectRef),
   event:db.prepare('SELECT * FROM source_events WHERE source_id=? ORDER BY sequence DESC LIMIT 1').get(port.sourceId),
   delivery:taskId?db.prepare("SELECT * FROM source_deliveries WHERE task_id=? AND source_id=? AND input_mode='context' ORDER BY rowid DESC LIMIT 1").get(taskId,port.sourceId):null,
  })),value=>!!value.drift&&!!value.event&&(!allowModels||value.delivery?.state==='queued'),evidence,30000)
  evidence.observation=observed
  assert(JSON.parse(observed.event.payload_json).eventId===observed.drift.event_id&&observed.event.content.includes(preview.previewDigest),'Source does not cite actual domain producer evidence')
  if(allowModels){
   const beforeResume=evidence.requests.length,answer=await call('answerRuntimeQuestion',{sessionId,questionId:question.questionId,expectedVersion:question.version,
    expectedRevision:paused.revision,expectedControlRevision:paused.controlRevision,requestKey:randomUUID(),answer:'报告格式确认：依据运行时实际提供的只读资产漂移背景，逐项列出 eventId、objectRef、cause、evidenceRef，然后调用 assistant_worker_report(kind=ready)。只复述真实背景，禁止设备调用、改合同或自行验收。'})
   evidence.answer=answer;assert(answer.successorRunId===null,'Paused answer unexpectedly launched cognition');assert(evidence.requests.length===beforeResume,'Paused Source intake sent a model request')
   await call('control',{sessionId,taskId,intent:'run',expectedControlRevision:paused.controlRevision,reason:'Explicitly continue the same contract with the durable readonly Source background'})
   const ready=await until('Source Worker ready report',async()=>{const view=await host.rpc('runtimeTask',{sessionId,taskId});if(view.reports.some(report=>['failed','blocked'].includes(report.kind)))throw Error('Source Worker failed: '+JSON.stringify(view.reports));return view},value=>value.reports.some(report=>report.kind==='ready'),evidence)
   evidence.finalTask=ready
   const report=ready.reports.find(report=>report.kind==='ready');assert(report.summary.includes(observed.drift.event_id)&&report.summary.includes(node.objectRef)&&report.summary.includes(preview.previewDigest),'Real Worker ready report omitted actual Source identifiers')
   await until('final Worker residency drains',async()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n),value=>value===0,evidence,20000)
   await until('native usage settlement',async()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_model_charges WHERE state='reserved'").get().n),value=>value===0,evidence,10000)
  }
  evidence.store=audit(host);evidence.nativeRecords=host.records();evidence.sourceState=await call('assistantSources',{sessionId,...taskId?{taskId}:{}})
  assert(!evidence.sourceState.failures.length,'Source consumer reported a failure')
  if(!allowModels){assert(evidence.requests.length===0,'Prepare-only sent a model');assert(evidence.store.tasks.length===0,'Prepare-only created a Task');evidence.summary={physicalSends:0,domainDriftEvents:evidence.store.asset_drift_events.length,sourceEvents:evidence.store.source_events.length,sourceQuarantine:evidence.store.source_quarantine.length}}
  else{Object.assign(evidence,verifyEvidence(evidence));assert(host.wire.peak()===evidence.summary.maxConcurrentModels,'Live and timestamp concurrency disagree')}
  evidence.status='passed'
 }catch(error){evidence.status='failed';evidence.error=message(error);if(host){evidence.hostLogs=host.logs().slice(-12000);try{evidence.store=audit(host);evidence.nativeRecords=host.records()}catch(caught){evidence.captureError=message(caught)}}}
 finally{await host?.close();evidence.finishedAt=new Date().toISOString()}
 return evidence
}
if(import.meta.main){
 const args=process.argv.slice(2),option=(name,fallback)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1]??fallback}
 if(args.includes('--help')){console.log('Choose --prepare-only (real local owner RPC/domain producer, zero models), --run-models (one group/mxflash Source context scene), or --verify-evidence FILE (offline, no host/network/models). --gateway defaults to loopback magpie; --out selects evidence. Does not build or access devices.');process.exit(0)}
 assert(/^24\./u.test(process.versions.node),'Use non-hardened Node 24')
 if(args.includes('--verify-evidence')){
  assert(!args.includes('--prepare-only')&&!args.includes('--run-models'),'Offline verification cannot start a host/model scene')
  const file=resolve(option('--verify-evidence','')),raw=readFileSync(file),original=JSON.parse(raw),out=resolve(option('--out',file+'.review.json'))
  assert(out!==file,'Never overwrite original evidence')
  const review={version:1,at:new Date().toISOString(),offline:true,model:original.model,originalEvidenceFile:file,originalEvidenceSha256:sha(raw),originalStatus:original.status,originalError:original.error,
   correction:'The original script wrongly equated pi-ai admitted DSH envelope hashes with SDK HTTP serialization. Their boundaries are distinct; original model output and evidence remain unchanged.'}
  try{assert(original.cleanup?.hostStopped&&original.cleanup?.forwarderClosed&&original.cleanup?.temporaryProfileRemoved,'Original scene cleanup incomplete');Object.assign(review,verifyEvidence(original));review.status='accepted-with-audit-correction'}catch(error){review.status='failed';review.error=message(error)}
  writeFileSync(out,JSON.stringify(review,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({status:review.status,error:review.error,summary:review.summary,evidence:out}));process.exit(review.status==='failed'?1:0)
 }
 assert(args.includes('--prepare-only')!==args.includes('--run-models'),'Choose exactly --prepare-only or --run-models; no implicit models')
 const remote=option('--gateway','http://127.0.0.1:3425/v1'),url=new URL(remote)
 assert(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash,'Only loopback magpie is allowed')
 const out=resolve(option('--out',join(tmpdir(),'assistant-source-'+Date.now()+'.json')))
 if(args.includes('--run-models')){const catalog=await fetch(remote+'/models',{signal:AbortSignal.timeout(10000)}).then(response=>response.json());assert(catalog.data.some(row=>row.id===model),'Existing group/mxflash unavailable')}
 const evidence=await scene(remote,args.includes('--run-models'));writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600})
 console.log(JSON.stringify({status:evidence.status,error:evidence.error,summary:evidence.summary,evidence:out}));if(evidence.status!=='passed')process.exitCode=1
}
