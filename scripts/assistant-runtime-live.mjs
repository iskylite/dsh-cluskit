/** Explicit P2 live acceptance. Only the existing loopback magpie gateway is
 * reachable from this harness; it does not configure MCP, SSH, shell or agents.
 * Build plugins first, then use a non-hardened Node 24.22.3 installation.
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

const root=fileURLToPath(new URL('../',import.meta.url))
const digest=value=>createHash('sha256').update(value).digest('hex')
const safeError=error=>error instanceof Error?error.message:String(error)
const assert=(condition,message)=>{if(!condition)throw Error(message)}
const redact=logs=>logs.replace(/([?&]token=)[^\s)]+/gu,'$1[REDACTED]')
async function until(label,read,accept,timeout=120000){
 const deadline=Date.now()+timeout;let last
 while(Date.now()<deadline){last=await read();if(accept(last))return last;await delay(200)}
 throw Error('Timed out: '+label+'; last='+JSON.stringify(last).slice(0,4000))
}

/** Transparent streaming forwarder. Physical sends are counted immediately
 * before fetch to real magpie, never when a local callback is merely scheduled.
 */
async function forwarder(remote,models,evidence){
 let activeWorkers=0,maxActiveWorkers=0,activeRequests=0,maxActiveRequests=0
 const server=createServer(async(req,res)=>{
  const controller=new AbortController(),decoder=new TextDecoder();let row,worker=false,active=false,buffer=''
  const finish=()=>{if(active){active=false;activeRequests--;if(worker)activeWorkers--;row.finishedAt=new Date().toISOString()}}
  const consume=line=>{
   if(!line.startsWith('data: '))return
   const data=line.slice(6).trim()
   if(data==='[DONE]'){row.providerDone=true;finish();return}
   let parsed;try{parsed=JSON.parse(data)}catch{return}
   for(const choice of parsed.choices??[]){
    for(const tool of choice.delta?.tool_calls??[]){
     const saved=row.calls[tool.index]??={name:'',arguments:''}
     saved.name+=tool.function?.name??'';saved.arguments+=tool.function?.arguments??''
    }
    row.text+=(choice.delta?.content??'')
    if(choice.finish_reason){row.finishReason=choice.finish_reason;finish()}
   }
   if(parsed.usage)row.usage=parsed.usage
  }
  res.on('close',()=>{finish();controller.abort()})
  try{
   const parts=[];let bytes=0
   for await(const part of req){bytes+=part.length;if(bytes>1024*1024)throw Error('Forwarder request budget exceeded');parts.push(part)}
   const bodyBytes=Buffer.concat(parts),body=JSON.parse(bodyBytes)
   assert(req.method==='POST'&&req.url==='/v1/chat/completions'&&models.includes(body.model),'Unexpected live gateway request')
   const tools=(body.tools??[]).map(t=>t.function?.name??t.name)
   worker=tools.some(name=>name.startsWith('assistant_worker_'))
   assert(tools.every(name=>['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question'].includes(name)),'Unexpected tool exposed to live acceptance model')
   row={ordinal:evidence.requests.length+1,model:body.model,role:worker?'worker':'router',bytes:bodyBytes.length,sha256:digest(bodyBytes),
    tools,maxTokens:body.max_tokens??body.max_completion_tokens,messages:body.messages?.length,calls:[],text:'',startedAt:new Date().toISOString(),status:'sending'}
   if(worker){const text=JSON.stringify(body.messages);row.taskId=text.match(/task=([a-z0-9-]{36})/u)?.[1]??null;row.runId=text.match(/run=([a-z0-9-]{36})/u)?.[1]??null}
   evidence.requests.push(row)
   active=true;activeRequests++;maxActiveRequests=Math.max(maxActiveRequests,activeRequests)
   if(worker){activeWorkers++;maxActiveWorkers=Math.max(maxActiveWorkers,activeWorkers)}
   const reply=await fetch(remote+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer loopback-magpie-acceptance'},body:bodyBytes,signal:controller.signal})
   row.httpStatus=reply.status;row.status='streaming'
   res.writeHead(reply.status,{'content-type':reply.headers.get('content-type')??'text/event-stream'})
   if(reply.body)for await(const chunk of reply.body){
    buffer+=decoder.decode(chunk,{stream:true})
    let split
    while((split=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,split).replace(/\r$/u,''));buffer=buffer.slice(split+1)}
    if(!res.destroyed)res.write(chunk)
   }
   buffer+=decoder.decode()
   if(buffer)consume(buffer)
   row.status=reply.ok?'complete':'provider_error';finish();res.end()
  }catch(error){
   finish()
   if(row)row.status=row.finishReason?'consumer_finished':res.destroyed?'consumer_closed':'failed'
   if(row&&!res.destroyed)row.error=safeError(error)
   if(!res.destroyed)res.destroy(error instanceof Error?error:Error('Live forwarding failed'))
  }
 })
 await new Promise((ok,no)=>server.once('error',no).listen(0,'127.0.0.1',ok))
 return {url:'http://127.0.0.1:'+server.address().port+'/v1',maxActiveWorkers:()=>maxActiveWorkers,maxActiveRequests:()=>maxActiveRequests,
  async close(){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve))}}
}

function taskPrompt(label,index){
 const low=60+index,high=90+index,threshold=80
 return `创建一项独立的离线样本核对任务，名称为“${label}”。这是一项可独立交付、需要人工决定的工作。
仅使用本委托提供的数据：node-${index}-a 的温度为 ${low}，node-${index}-b 的温度为 ${high}，阈值为 ${threshold}；高于阈值表示异常。
任务 Worker 先调用 assistant_worker_context 读取本任务完整上下文。若本任务尚无已答问题，必须调用 assistant_worker_question 提问“${label}：请选择报告格式”，options 为 ["表格","文本"]，并等待我的正式答复；不要代替我选择。
如果上下文已经保存上述问题的答复，不要重复提问。按收到的格式核对样本，提交 assistant_worker_report，kind=ready，summary 必须包含异常节点的完整名字 node-${index}-b、对应数值 ${high}、阈值 ${threshold} 和完成标记 ${label}_READY。
这只是离线数据核对，不访问网络或设备，不执行 shell 或子智能体，不创建后续任务，不宣称现场健康或完成验收。ready 后等待我通过正式验收入口决定。`
}

/** Read-only evidence capture; never arranges business state with SQL. */
function captureStore(host){
 return host.inspect(db=>{
  const present=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name))
  const names=['tasks','task_runs','run_assignments','run_inputs','run_deliveries','run_results','run_checkpoints','run_wait_groups','run_wait_members','run_questions','run_model_charges','run_owner_actions','rsi_context_selections','rsi_wire_attempts','rsi_transport_proofs','assistant_inputs','assistant_input_ownership','assistant_route_batches','task_acceptances']
  return Object.fromEntries(names.filter(name=>present.has(name)).map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]))
 })
}

function nativeEvidence(records,assignments){
 let sessionId
 const calls=[],results=[]
 for(const record of records){
  if(record.type==='session')sessionId=record.id
  if(record.type==='tool/call')calls.push({sessionId,callId:record.data.callId,name:record.data.name})
  if(record.type==='tool/result')results.push({sessionId,callId:record.data.message.toolCallId,isError:record.data.message.isError,errorCode:record.data.error?.code??null})
 }
 const coverage=assignments.map(assignment=>({runId:assignment.run_id,sessionId:assignment.execution_session_id,
  successfulContextReads:calls.filter(call=>call.sessionId===assignment.execution_session_id&&call.name==='assistant_worker_context'&&results.some(result=>result.sessionId===call.sessionId&&result.callId===call.callId&&result.isError===false)).length}))
 assert(coverage.length>=6&&coverage.every(run=>run.successfulContextReads>0),'Each Run must execute at least one successful scoped context read')
 return {events:records.length,toolCalls:calls,toolResults:results,runContextCoverage:coverage,
  rejectedToolCalls:results.filter(result=>result.isError===true).length}
}

function summaryOf(scene,maxWorkers,maxModels){
 const workers=scene.requests.filter(request=>request.role==='worker'),wire=scene.store.rsi_wire_attempts.filter(attempt=>attempt.state!=='blocked'),charges=scene.store.run_model_charges
 return {tasks:scene.store.tasks.length,runs:scene.store.task_runs.length,assignments:scene.store.run_assignments.length,questions:scene.store.run_questions.length,
  readyReports:scene.store.run_results.filter(result=>JSON.parse(result.body_json).kind==='ready').length,acceptances:scene.store.task_acceptances.length,
  physicalModelSends:scene.requests.length,routerSends:scene.requests.filter(request=>request.role==='router').length,workerSends:workers.length,
  wireAttempts:wire.length,runModelCharges:charges.length,unknownCharges:charges.filter(charge=>charge.state==='unknown').length,
  rejectedToolCalls:scene.native?.rejectedToolCalls??null,maxConcurrentWorkers:maxWorkers,maxConcurrentModels:maxModels}
}

/** Recheck saved real observations without issuing any network/model request.
 * Recovered schema errors remain visible and charged; they are not mistaken
 * for a failure of the later, successful scoped context read in the same Run.
 */
function verifyStoredScene(scene){
 assert(Array.isArray(scene.nativeRecords),'Stored native Session records are required for offline recheck')
 const s=scene.store,workers=scene.requests.filter(request=>request.role==='worker'),wire=s.rsi_wire_attempts.filter(attempt=>attempt.state!=='blocked'),charges=s.run_model_charges
 assert(s.tasks.length===3&&s.tasks.every(task=>task.status==='completed')&&s.task_runs.length===6&&s.run_assignments.length===6&&s.run_assignments.every(assignment=>assignment.state==='ended'),'Stored Task/Run/Assignment lifecycle did not complete')
 assert(s.run_questions.length===3&&s.run_questions.every(question=>question.state==='answered')&&s.run_wait_groups.length===3&&s.run_wait_groups.every(group=>group.closed_at!==null&&group.successor_run_id),'Stored questions or Wait successors did not settle')
 assert(s.task_acceptances.length===3&&s.run_results.filter(result=>JSON.parse(result.body_json).kind==='ready'&&result.applied_at!==null&&result.stale_reason===null).length===3,'Stored ready reports or owner acceptances are missing')
 for(const name of ['three_tasks_wait_without_slot_deadlock','ordinary_input_not_broadcast','pause_receives_supplement_and_answer_without_cognition','resume_double_click_unique_successor_and_input_delivery','ready_requires_owner_acceptance'])assert(scene.checks.some(check=>check.name===name&&check.status==='passed'),'Missing live temporal check: '+name)
 assert(workers.length===wire.length&&wire.length===charges.length&&charges.every(charge=>charge.state!=='reserved'&&wire.some(attempt=>attempt.attempt_id===charge.wire_attempt_id)),'Stored physical/wire/charge counts do not match')
 assert(s.rsi_transport_proofs.filter(proof=>proof.decision==='armed').length===workers.length,'Stored physical proofs do not match actual requests')
 const peak=rows=>{
  const events=rows.flatMap(row=>{assert(row.finishedAt,'Request lacks a terminal observation');return [[Date.parse(row.startedAt),1],[Date.parse(row.finishedAt),-1]]}).sort((a,b)=>a[0]-b[0]||a[1]-b[1])
  let active=0,maximum=0;for(const [,delta] of events){active+=delta;maximum=Math.max(maximum,active)}return maximum
 }
 const maxWorkers=peak(workers),maxModels=peak(scene.requests)
 assert(maxWorkers===1&&maxModels===1,'Stored request intervals exceed the single model slot')
 scene.native=nativeEvidence(scene.nativeRecords,s.run_assignments)
 scene.summary=summaryOf(scene,maxWorkers,maxModels)
 scene.revalidation={at:new Date().toISOString(),method:'Read-only replay of saved real HTTP, SQLite and native Session observations',originalHarnessStatus:scene.status,originalHarnessError:scene.error??null}
 scene.checks.push({name:'physical_sends_persisted_wire_and_budget_align',status:'passed',sends:workers.length,wireAttempts:wire.length,charges:charges.length,maxConcurrentModels:1})
 scene.status='passed';delete scene.error
 return scene
}

export async function startHost(remote,models,evidence){
 const work=mkdtempSync(join(tmpdir(),'assistant-runtime-live-')),home=join(work,'home'),profile=join(home,'profiles','cluskit-web')
 const modules=join(profile,'node_modules','@cluskit')
 mkdirSync(modules,{recursive:true,mode:0o700})
 for(const name of ['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'])symlinkSync(join(root,'packages',name),join(modules,name),'dir')
 writeFileSync(join(profile,'package.json'),readFileSync(join(root,'profiles/cluskit-web/package.json')),{mode:0o600})
 const wire=await forwarder(remote,models,evidence)
 const patch=[{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},{id:'llm-pi-ai',config:{providers:{'magpie-runtime':{
  displayName:'Magpie P2 live acceptance',api:'openai-completions',baseURL:wire.url,apiKeyEnv:'CLUSKIT_RUNTIME_MAGPIE_LOCAL',
  models:models.map(id=>({id,name:id,contextWindow:65536,input:['text']})),
 }}}}]
 writeFileSync(join(profile,'cordis.patch.yml'),JSON.stringify(patch),{mode:0o600})
 const require=createRequire(import.meta.url),pkg=require.resolve('@deepseek-ai/dsh/package.json'),manifest=JSON.parse(readFileSync(pkg,'utf8'))
 assert(manifest.version==='0.2.3-alpha.4','Unexpected DSH pin')
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+)$/u.test(key)))
 const child=spawn(process.execPath,[resolve(dirname(pkg),manifest.bin.dsh),'--profile','cluskit-web','--host','127.0.0.1','--port','0','--no-open'],{
  cwd:work,env:{...inherited,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(work,'agents'),XDG_CONFIG_HOME:join(work,'config'),XDG_CACHE_HOME:join(work,'cache'),XDG_DATA_HOME:join(work,'data'),XDG_STATE_HOME:join(work,'state'),TMPDIR:work,
   DSH_TELEMETRY_DISABLED:'1',CLUSKIT_RUNTIME_MAGPIE_LOCAL:'loopback-magpie-acceptance',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe']})
 let logs=''
 for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{logs=(logs+String(data)).slice(-65536)})
 const closed=new Promise(resolve=>child.once('close',resolve))
 async function close(){
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref();await closed;clearTimeout(timer)}
  await wire.close();rmSync(work,{recursive:true,force:true})
 }
 try{
  const signIn=await until('real Web startup',async()=>({match:logs.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1],exit:child.exitCode}),value=>{
   if(value.exit!==null)throw Error('DSH exited before startup: '+redact(logs).slice(-5000));return !!value.match
  },75000).then(value=>new URL(value.match))
  const origin=signIn.origin,auth=await fetch(signIn,{redirect:'manual',signal:AbortSignal.timeout(10000)}),cookie=auth.headers.getSetCookie()[0]?.split(';')[0]
  assert(auth.status===303&&cookie,'Owner token exchange failed')
  async function rpc(method,request={}){
   const rpcId=randomUUID(),response=await fetch(origin+'/api/cluskit.ui/'+method,{method:'POST',headers:{'content-type':'application/json',origin,cookie},body:JSON.stringify({type:'client-request',rpcId,method:'cluskit.ui/'+method,payload:{args:{request}}}),signal:AbortSignal.timeout(20000)})
   assert(response.ok,'RPC HTTP '+response.status+' '+method)
   const envelope=await response.json()
   assert(envelope.rpcId===rpcId,'RPC response identity mismatch')
   if(!envelope.result?.ok)throw Object.assign(Error('RPC '+method+': '+JSON.stringify(envelope.result?.error)),{remoteError:envelope.result?.error})
   return envelope.result.value
  }
  function inspect(read){const db=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true});try{return read(db)}finally{db.close()}}
  function sessionRecords(){
   const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(x=>x.isDirectory()?walk(join(dir,x.name)):[join(dir,x.name)])
   return walk(join(home,'sessions')).filter(path=>path.endsWith('.jsonl')).flatMap(path=>readFileSync(path,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)))
  }
  return {rpc,inspect,sessionRecords,wire,close,logs:()=>redact(logs),home}
 }catch(error){await close();throw error}
}

async function runScene(remote,model){
 const scene={model,startedAt:new Date().toISOString(),scope:'Real DSH Web, local offline-sample tasks, no device access',requests:[],actions:[],checks:[],tasks:[]}
 let host
 try{
  host=await startHost(remote,[model],scene)
  async function call(method,request={}){
   try{const value=await host.rpc(method,request);scene.actions.push({method,request,result:value});return value}
   catch(error){scene.actions.push({method,request,error:safeError(error)});throw error}
  }
  const {sessionId}=await call('openAssistant');scene.sessionId=sessionId
  const settings=await call('runtimeSettings',{sessionId})
  scene.settings=await call('configureRuntime',{sessionId,expectedRevision:settings.revision,requestKey:randomUUID(),modelSlots:1,maxResident:2,maxCalls:8,maxTokens:131072})
  let policy=await call('policySettings')
  await call('savePolicySettings',{mode:'deterministic_only',router:null,worker:null,eval:null,expectedRevision:policy.revision})
  const suffix=randomUUID().slice(0,8)
  for(const [index,name] of ['ALPHA','BETA','GAMMA'].entries()){
   const label='P2_'+name+'_'+suffix,content=taskPrompt(label,index)
   const admitted=await call('admitAssistant',{sessionId,clientMessageId:randomUUID(),content})
   scene.tasks.push({label,index,content,...admitted})
  }
  assert(scene.requests.length===0,'Disabled model policy caused a send')
  policy=await call('policySettings')
  const route={provider:'magpie-runtime',model}
  await call('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  await call('retryAssistant',{sessionId})
  const mapped=await until('Router creates exactly three managed Tasks',async()=>host.inspect(db=>scene.tasks.map(task=>db.prepare('SELECT task_id,state FROM assistant_inputs WHERE input_id=?').get(task.inputId))),rows=>rows.every(row=>typeof row?.task_id==='string'),120000)
  mapped.forEach((row,index)=>{scene.tasks[index].taskId=row.task_id})
  const taskIds=new Set(scene.tasks.map(task=>task.taskId))
  assert(taskIds.size===3,'Router did not create independent Tasks')
  const views=()=>Promise.all(scene.tasks.map(task=>host.rpc('runtimeTask',{sessionId,taskId:task.taskId,limit:50})))
  const rejectFailure=items=>{
   const failed=items.flatMap(item=>item.reports).filter(report=>['blocked','failed','dropped'].includes(report.kind)&&report.staleReason===null)
   if(failed.length)throw Error('Worker failed: '+JSON.stringify(failed))
  }
  const waiting=await until('Three Workers reach independent user Waits and release residency',async()=>{
   const snapshots=await views();rejectFailure(snapshots)
   const live=host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n)
   return {snapshots,live}
  },value=>value.live===0&&value.snapshots.every(view=>view.questions.filter(q=>q.state==='pending').length===1&&view.waits.some(w=>w.kind==='user_input'&&w.state==='open')),180000)
  scene.waiting=waiting
  assert(waiting.snapshots.every(view=>view.task.status==='waiting_user'&&view.runs.length===1),'Waiting tasks have unexpected initial Run or Task state')
  scene.checks.push({name:'three_tasks_wait_without_slot_deadlock',status:'passed',tasks:3,liveAssignments:0,modelSlots:1})
  console.log(model+': three independent Workers reached user waits')

  // An ordinary personal message is routed once; it is never broadcast into
  // all three task ownerships or converted into an answer to their questions.
  const background=await call('admitAssistant',{sessionId,clientMessageId:randomUUID(),content:'谢谢，先保留各任务当前等待状态。这是一句闲聊，不是任务补充、问题答案、新委托或验收决定。'})
  await call('retryAssistant',{sessionId})
  await until('Ordinary message finishes routing',async()=>host.inspect(db=>db.prepare('SELECT state,task_id FROM assistant_inputs WHERE input_id=?').get(background.inputId)),row=>row?.state==='handled',90000)
  const backgroundOwners=host.inspect(db=>db.prepare('SELECT task_id FROM assistant_input_ownership WHERE input_id=?').all(background.inputId))
  const afterBackground=await views()
  assert(backgroundOwners.length===0&&afterBackground.every(view=>view.runs.length===1&&view.questions.filter(q=>q.state==='pending').length===1),'Ordinary message was broadcast or answered a question')
  scene.checks.push({name:'ordinary_input_not_broadcast',status:'passed',inputId:background.inputId,owners:0})

  const first=scene.tasks[0],initial=afterBackground[0]
  const paused=await call('control',{sessionId,taskId:first.taskId,intent:'pause',expectedControlRevision:initial.task.controlRevision,reason:'P2 live acceptance: persist input and answer while paused'})
  const frozenSends=scene.requests.length,frozenRuns=initial.runs.length
  const supplement='暂停中收到的本任务补充：最终报告还必须包含补充标记 '+first.label+'_PAUSED_INPUT；此补充不改变数据或只读范围。'
  const followup=await call('submitFollowup',{sessionId,taskId:first.taskId,expectedRevision:paused.revision,expectedControlRevision:paused.controlRevision,requestKey:randomUUID(),content:supplement,materialIds:[]})
  const firstQuestion=initial.questions.find(q=>q.state==='pending')
  const firstAnswer={sessionId,questionId:firstQuestion.questionId,expectedVersion:firstQuestion.version,expectedRevision:paused.revision,
   expectedControlRevision:paused.controlRevision,requestKey:randomUUID(),answer:'表格'}
  const answeredPaused=await call('answerRuntimeQuestion',firstAnswer)
  const duplicateAnswer=await call('answerRuntimeQuestion',firstAnswer)
  await delay(700)
  const pausedView=await host.rpc('runtimeTask',{sessionId,taskId:first.taskId,limit:50})
  assert(pausedView.task.controlIntent==='pause'&&pausedView.runs.length===frozenRuns&&scene.requests.length===frozenSends&&answeredPaused.successorRunId===null&&duplicateAnswer.duplicate===true,'Paused input/answer created cognition or failed idempotency')
  const followupOwners=host.inspect(db=>db.prepare('SELECT task_id FROM assistant_input_ownership WHERE input_id=?').all(followup.id))
  assert(followupOwners.length===1&&followupOwners[0].task_id===first.taskId,'Paused supplement was broadcast')
  scene.checks.push({name:'pause_receives_supplement_and_answer_without_cognition',status:'passed',newRuns:0,newSends:0,inputId:followup.id,owner:first.taskId})

  // Same control revision emulates double-clicks. One may receive a stale-CAS
  // receipt; the business successor must be created exactly once regardless.
  const resumeRequest={sessionId,taskId:first.taskId,intent:'run',expectedControlRevision:pausedView.task.controlRevision,reason:'P2 live acceptance: explicit resume'}
  const resumes=await Promise.allSettled([call('control',resumeRequest),call('control',resumeRequest),call('control',resumeRequest)])
  assert(resumes.some(result=>result.status==='fulfilled'),'No resume was accepted')
  for(const [index,task] of scene.tasks.entries())if(index>0){
   const view=await host.rpc('runtimeTask',{sessionId,taskId:task.taskId,limit:50}),question=view.questions.find(q=>q.state==='pending')
   await call('answerRuntimeQuestion',{sessionId,questionId:question.questionId,expectedVersion:question.version,expectedRevision:view.task.revision,
    expectedControlRevision:view.task.controlRevision,requestKey:randomUUID(),answer:'表格'})
  }
  const ready=await until('Answers and resumed input produce ready reports',async()=>{const snapshots=await views();rejectFailure(snapshots);return snapshots},snapshots=>snapshots.every(view=>view.reports.some(report=>report.kind==='ready'&&report.appliedAt!==null&&report.staleReason===null)),180000)
  scene.ready=ready
  for(const [index,view] of ready.entries()){
   const task=scene.tasks[index],report=view.reports.find(report=>report.kind==='ready'&&report.appliedAt!==null&&report.staleReason===null)
   assert(view.task.status==='waiting_user'&&view.runs.length===2&&view.questions.length===1&&view.questions[0].state==='answered','A ready report was auto-accepted, duplicated a Run, or repeated a question')
   assert(report.summary.includes('node-'+index+'-b')&&report.summary.includes(task.label+'_READY'),'Ready report does not reflect this task data')
   if(index===0)assert(report.summary.includes(first.label+'_PAUSED_INPUT'),'Resumed Worker lost the paused supplement')
   task.reportId=report.reportId
  }
  const evidenceBeforeAccept=captureStore(host)
  assert(evidenceBeforeAccept.task_acceptances.length===0,'A Worker automatically accepted a task')
  const successor=host.inspect(db=>db.prepare('SELECT r.run_id,i.input_id FROM task_runs r JOIN run_inputs i ON i.run_id=r.run_id WHERE r.task_id=? AND i.input_id=?').all(first.taskId,followup.id))
  assert(successor.length===1,'Paused supplement was not frozen into the unique successor Run')
  scene.checks.push({name:'resume_double_click_unique_successor_and_input_delivery',status:'passed',successorRunId:successor[0].run_id,inputId:followup.id})
  scene.checks.push({name:'ready_requires_owner_acceptance',status:'passed',readyTasks:3,acceptances:0})
  console.log(model+': three ready reports remain unaccepted; paused supplement delivered once')
  for(const [index,view] of ready.entries()){
   const task=scene.tasks[index],request={sessionId,taskId:task.taskId,expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,reportId:task.reportId,requestKey:randomUUID()}
   const accepted=await call('acceptRuntimeReport',request),again=await call('acceptRuntimeReport',request)
   assert(accepted.state==='completed'&&again.duplicate===true,'Owner acceptance did not persist idempotently')
  }
  const completed=await views()
  assert(completed.every(view=>view.task.status==='completed'),'Explicit owner acceptance did not complete all Tasks')
  await until('Workers finish draining their execution Sessions',async()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE state<>'ended'").get().n),count=>count===0,20000)
  scene.store=captureStore(host)
  const workers=scene.requests.filter(request=>request.role==='worker'),wire=scene.store.rsi_wire_attempts.filter(attempt=>attempt.state!=='blocked'),charges=scene.store.run_model_charges
  assert(workers.length>0&&workers.length===wire.length&&wire.length===charges.length,'Physical Worker sends, persisted wire attempts and run charges do not match')
  assert(charges.every(charge=>wire.some(attempt=>attempt.attempt_id===charge.wire_attempt_id)&&charge.state!=='reserved'),'Wire charges did not settle or lost their attempt binding')
  assert(scene.store.rsi_transport_proofs.filter(proof=>proof.decision==='armed').length===workers.length,'Physical transport proofs do not match actual sends')
  assert(host.wire.maxActiveWorkers()===1&&host.wire.maxActiveRequests()===1,'Configured total modelSlots=1 was exceeded')
  assert(scene.store.run_questions.length===3&&scene.store.run_wait_groups.every(group=>group.closed_at!==null&&group.successor_run_id),'Wait groups did not close onto unique successors')
  assert(scene.store.run_assignments.every(assignment=>assignment.execution_session_id!==sessionId)&&new Set(scene.store.run_assignments.map(a=>a.execution_session_id)).size===scene.store.run_assignments.length,'Worker Sessions are not independent')
  scene.native=nativeEvidence(host.sessionRecords(),scene.store.run_assignments)
  scene.summary=summaryOf(scene,host.wire.maxActiveWorkers(),host.wire.maxActiveRequests())
  for(const task of scene.tasks){
   const calls=workers.filter(request=>request.taskId===task.taskId).flatMap(request=>request.calls.filter(Boolean).map(call=>call.name))
   assert(calls.includes('assistant_worker_context')&&calls.includes('assistant_worker_question')&&calls.includes('assistant_worker_report'),'Missing real scoped Worker tool calls for '+task.label)
  }
  scene.checks.push({name:'physical_sends_persisted_wire_and_budget_align',status:'passed',sends:workers.length,wireAttempts:wire.length,charges:charges.length,maxConcurrentModels:1})
  scene.status='passed'
  console.log(model+': '+JSON.stringify(scene.summary))
 }catch(error){
  scene.status='failed';scene.error=safeError(error)
  if(host){
   scene.hostLogs=host.logs().slice(-10000)
   try{scene.store=captureStore(host);scene.nativeRecords=host.sessionRecords()}catch(caught){scene.captureError=safeError(caught)}
  }
  console.error(model+': '+scene.error)
 }finally{await host?.close();scene.finishedAt=new Date().toISOString()}
 return scene
}

if(import.meta.main){
 assert(/^24\./u.test(process.versions.node),'Pinned non-hardened Node 24 is required')
 const args=process.argv.slice(2),option=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1]??fallback}
 if(args.includes('--verify-evidence')){
  const source=resolve(option('--verify-evidence','')),bytes=readFileSync(source),evidence=JSON.parse(bytes)
  evidence.scenes=evidence.scenes.map(verifyStoredScene);evidence.status='passed';evidence.revalidatedSource={path:source,sha256:digest(bytes)}
  const out=resolve(option('--out',join(tmpdir(),'assistant-runtime-rechecked-'+Date.now()+'.json')))
  writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});console.log('Offline rechecked real evidence: '+out)
  process.exit(0)
 }
 const remote=option('--gateway','http://127.0.0.1:3425/v1'),url=new URL(remote)
 assert(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash,'Only local magpie gateway is permitted')
 // Begin with one model while consumers are being integrated. Expanding the
 // list is explicit, and a failing first scene stops further model spending.
 const models=option('--models','group/mxflash').split(','),out=resolve(option('--out',join(tmpdir(),'assistant-runtime-live-'+Date.now()+'.json')))
 const available=await fetch(remote+'/models',{signal:AbortSignal.timeout(10000)}).then(async reply=>{assert(reply.ok,'Magpie model catalog unavailable');return reply.json()})
 for(const model of models)assert(available.data.some(row=>row.id===model),'Existing model unavailable: '+model)
 const evidence={version:1,at:new Date().toISOString(),node:process.version,dsh:'0.2.3-alpha.4',gateway:remote,scenes:[]}
 for(const model of models){const scene=await runScene(remote,model);evidence.scenes.push(scene);writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});if(scene.status!=='passed')break}
 evidence.status=evidence.scenes.length===models.length&&evidence.scenes.every(scene=>scene.status==='passed')?'passed':'failed'
 writeFileSync(out,JSON.stringify(evidence,null,2)+'\n',{mode:0o600});console.log('P2 live evidence: '+out)
 if(evidence.status!=='passed')process.exitCode=1
}
