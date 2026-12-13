/** P3 public-owner acceptance. Explicit model mode uses real local Magpie and
 * isolated MCP inventory; readonly205 mode reviews actual formal metadata.
 * Planning/readonly205 never approve or Start. --complete-local-fixture alone
 * approves one isolated local child and verifies/releases/accepts its Task. */
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,rmSync,readdirSync,existsSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'

const root=fileURLToPath(new URL('../',import.meta.url)),provider='magpie-action-live'
let model='group/mxflash'
const reasoning=()=>model==='workbuddy/deepseek-v4.1-flash'?{canonical:'off',wire:'none',efforts:{off:'none',low:'low',high:'high',max:'max'}}
 :model==='group/deekseek-flash'?{canonical:'low',wire:'low',efforts:{low:'low',high:'high',max:'max'}}
 :{canonical:'high',wire:'high',efforts:{high:'high'}}
const routerTools=['assistant_router_search','assistant_router_read','assistant_router_propose']
const workerTools=['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question','assistant_worker_ack','assistant_worker_handback','assistant_worker_capabilities','assistant_worker_facts','assistant_worker_propose_action']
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
   assert(body.reasoning_effort===reasoning().wire&&body.max_completion_tokens===4096,'Declared reasoning/output pin absent before upstream send')
   const role=tools.some(name=>routerTools.includes(name))?'router':tools.some(name=>workerTools.includes(name))?'worker':'other'
   assert(role!=='other'&&tools.every(name=>(role==='router'?routerTools:workerTools).includes(name)),'Unscoped model tools')
   assert(evidence.requests.length<16,'Scene send ceiling reached')
   row={ordinal:evidence.requests.length+1,role,model,tools,body,rawBody:raw.toString('utf8'),bytes:raw.length,sha256:sha(raw),calls:[],text:'',status:'sending',startedAt:new Date().toISOString()}
   evidence.requests.push(row);live=true;active++;peak=Math.max(peak,active)
   const upstream=await fetch(remote+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer loopback-magpie-action-acceptance'},body:raw,signal:controller.signal})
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
async function startHost(remote,evidence,allowModels,{captureFinal=false}={}){
 const work=mkdtempSync(join(tmpdir(),'assistant-action-live-')),home=join(work,'home'),profile=join(home,'profiles','cluskit-web'),modules=join(profile,'node_modules','@cluskit')
 mkdirSync(modules,{recursive:true,mode:0o700})
 for(const name of ['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui'])symlinkSync(join(root,'packages',name),join(modules,name),'dir')
 writeFileSync(join(profile,'package.json'),readFileSync(join(root,'profiles/cluskit-web/package.json')),{mode:0o600})
 const wire=await forwarder(remote,evidence,allowModels)
 writeFileSync(join(profile,'cordis.patch.yml'),JSON.stringify([{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},
  {id:'llm-pi-ai',config:{providers:{[provider]:{displayName:'Magpie Action planning acceptance',api:'openai-completions',baseURL:wire.url,
   apiKeyEnv:'CLUSKIT_ACTION_MAGPIE_LOCAL',models:[{id:model,name:model,contextWindow:65536,input:['text'],maxTokens:4096,reasoningEfforts:reasoning().efforts,compat:{thinkingFormat:'openai',supportsReasoningEffort:true}}]}}}}]),{mode:0o600})
 const require=createRequire(import.meta.url),pkg=require.resolve('@deepseek-ai/dsh/package.json'),manifest=JSON.parse(readFileSync(pkg,'utf8'))
 assert(manifest.version==='0.2.3-alpha.4','Unexpected DSH pin')
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|LANG|LC_[A-Z_]+)$/u.test(key)))
 const child=spawn(process.execPath,[resolve(dirname(pkg),manifest.bin.dsh),'--profile','cluskit-web','--host','127.0.0.1','--port','0','--no-open'],{cwd:work,env:{...inherited,
  HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(work,'agents'),XDG_CONFIG_HOME:join(work,'config'),XDG_CACHE_HOME:join(work,'cache'),XDG_DATA_HOME:join(work,'data'),
  XDG_STATE_HOME:join(work,'state'),TMPDIR:work,DSH_TELEMETRY_DISABLED:'1',CLUSKIT_ACTION_MAGPIE_LOCAL:'loopback-magpie-action-acceptance',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe']})
 let logs='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+String(chunk)).slice(-65536)})
 const stopped=new Promise(done=>child.once('close',done))
 function inspect(fn){const db=new DatabaseSync(join(home,'cluskit/ops.db'),{readOnly:true});try{return fn(db)}finally{db.close()}}
 async function close(){
  if(captureFinal&&existsSync(join(home,'cluskit/ops.db')))try{evidence.preShutdownCharges={at:new Date().toISOString(),boundary:'before stopping host',rows:inspect(db=>db.prepare('SELECT wire_attempt_id,state,reserved_tokens FROM run_model_charges ORDER BY rowid').all())}}catch(error){evidence.preShutdownCaptureError=message(error)}
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref();await stopped;clearTimeout(timer)}
  await wire.close()
  if(captureFinal&&existsSync(join(home,'cluskit/ops.db')))try{evidence.store=audit({inspect},true);evidence.nativeRecords=recordFiles(home);evidence.finalCapture={at:new Date().toISOString(),boundary:'after host process exit and forwarder close, before temporary profile deletion'}}catch(error){evidence.finalCaptureError=message(error)}
  rmSync(work,{recursive:true,force:true});evidence.cleanup={hostStopped:true,forwarderClosed:true,temporaryProfileRemoved:true}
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
  const records=()=>recordFiles(home)
  wire.setPreflight(()=>{const error=records().find(row=>row.type==='tool/result'&&row.data.message.isError);if(error)throw Error('Native tool rejected: '+JSON.stringify(error.data).slice(0,1000))})
  return {rpc,inspect,records,wire,close,logs:()=>redact(logs)}
 }catch(error){await close();throw error}
}
const tables=['tasks','task_revisions','work_mandates','action_bindings','action_facts','action_proposals','action_reviews','action_review_decisions','action_wait_chains','action_previews','action_plans','action_plan_versions','action_step_executions','action_mandates','action_operation_links','action_reservations','ops_operations','ops_waits','physical_holds','task_runs','run_assignments','run_results','run_questions','run_wait_groups','run_wait_members','run_model_charges','router_epochs','router_model_charges','rsi_context_selections','context_manifests','rsi_wire_attempts','rsi_transport_proofs']
const completeTables=['ops_effect_receipts','action_transport_attempts','action_reservation_members','action_hold_usages','action_hold_usage_settlements','action_reservation_releases','task_acceptances','run_checkpoints','run_deliveries']
const audit=(host,complete=false)=>host.inspect(db=>Object.fromEntries([...tables,...complete?completeTables:[]].map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()])))
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):value
const texts=request=>request.body.messages.flatMap(message=>typeof message.content==='string'?[message.content]:(message.content??[]).flatMap(block=>block.type==='text'?[block.text]:[]))
function physicalLinks(evidence){
 const s=evidence.store,links=[]
 for(const [role,sessionIds,charges] of [
  ['worker',new Set(s.run_assignments.map(row=>row.execution_session_id)),s.run_model_charges],
  ['router',new Set(s.router_epochs.map(row=>row.execution_session_id)),s.router_model_charges],
 ]){
  const requests=evidence.requests.filter(row=>row.role===role),selections=new Map(s.rsi_context_selections.filter(row=>sessionIds.has(row.session_id)).map(row=>[row.selection_id,row]))
  const wires=s.rsi_wire_attempts.filter(row=>selections.has(row.selection_id)&&row.state!=='blocked').sort((a,b)=>a.created_at-b.created_at)
  assert(wires.length===requests.length&&charges.length===requests.length,role+' actual HTTP / admitted wire / charge mismatch')
  for(const [ordinal,request] of requests.entries()){
   const wire=wires[ordinal],selection=selections.get(wire.selection_id),manifest=s.context_manifests.find(row=>row.manifest_id===wire.manifest_id)
   const proofs=s.rsi_transport_proofs.filter(row=>row.attempt_id===wire.attempt_id&&row.decision==='armed')
   assert(proofs.length===1&&proofs[0].payload_sha===wire.envelope_sha256&&proofs[0].body_bytes<=wire.bytes,'Admitted native envelope proof mismatch')
   assert(charges.some(row=>row.wire_attempt_id===wire.attempt_id&&['known','unknown'].includes(row.state)),'Wire charge is unsettled or missing')
   assert(manifest?.session_id===selection.session_id&&manifest.object_subgraph_digest===selection.digest,'Session / selection / manifest mismatch')
   assert(wire.provider===provider&&wire.model===model&&Math.abs(Date.parse(request.startedAt)-wire.created_at)<5000,'Actual HTTP route / order / start differs from admitted wire')
   assert(request.httpStatus===200&&request.finishReason,'Actual model response incomplete')
   if(role==='worker'){
    const current=texts(request).flatMap(text=>text.split('\n')).filter(text=>sha(text)===selection.digest)
    assert(current.length>=1,'Current Worker index missing from actual HTTP; historical index cannot replace it')
    const index=JSON.parse(current[0]),refs=JSON.parse(manifest.message_refs_json),selectionRefs=JSON.parse(selection.refs_json)
    assert(index.run.executionSessionId===selection.session_id&&index.run.taskId===manifest.task_id&&index.run.contractRevision===manifest.task_revision&&index.run.controlRevision===manifest.task_control_revision,'Current Worker RunRef differs from admitted manifest')
    assert(JSON.stringify(index.actions)===JSON.stringify(refs.actions)&&JSON.stringify(index.actions)===JSON.stringify(selectionRefs.actions),'Current action proof not frozen in actual manifest / selection')
    assert(JSON.stringify(index.frozenInputs)===JSON.stringify(refs.workerInputs),'Current Worker frozen inputs differ')
    const actions=index.actions,full=structuredClone(actions)
    delete full.digest;delete full.read
    full.catalog=actions.catalog.map(item=>{
     const binding=s.action_bindings.find(row=>row.binding_id===item.bindingRef.bindingId&&row.version===item.bindingRef.version)
     assert(binding?.sha256===item.bindingRef.sha256,'Action catalog binding identity mismatch')
     const schema=JSON.parse(binding.definition_json).inputSchema
     assert(sha(JSON.stringify(schema))===item.inputSchemaSha256,'Action catalog Schema hash mismatch')
     const {inputSchemaSha256,...rest}=item;return {...rest,inputSchema:schema}
    })
    assert(sha(JSON.stringify(canonical(full)))===actions.digest,'Full authoritative action proof digest mismatch')
    if(actions.workMandate){
     const mandate=s.work_mandates.find(row=>row.mandate_id===actions.workMandate.workMandateId)
     assert(mandate?.body_hash===actions.workMandate.sha256&&sha(mandate.scope_json)===actions.workMandate.scopeHash,'WorkMandate identity mismatch')
     if(actions.available)assert(JSON.parse(mandate.scope_json).objectRefs.includes(evidence.target),'Model action scope omitted explicit target')
    }
    for(const fact of actions.facts){
     const row=s.action_facts.find(row=>row.facts_id===fact.factsId)
     assert(row?.sha256===fact.sha256&&sha(row.body_json)===fact.sha256,'Frozen facts identity mismatch')
     assert(JSON.parse(row.body_json).targets.every(target=>target.objectRef===evidence.target),'Frozen facts escaped explicit owner target')
    }
   }
   links.push({requestOrdinal:request.ordinal,role,executionSessionId:selection.session_id,wireAttemptId:wire.attempt_id,selectionId:selection.selection_id,manifestId:manifest.manifest_id,manifestDigest:manifest.object_subgraph_digest,actualHttpSha256:request.sha256,actualHttpBytes:request.bytes,admittedEnvelopeSha256:proofs[0].payload_sha,admittedEnvelopeBytes:proofs[0].body_bytes,proofBoundary:'Native admitted DSH envelope and SDK HTTP serialization are different; associated by Session/route/order/time under observed slot1'})
  }
 }
 return links.sort((a,b)=>a.requestOrdinal-b.requestOrdinal)
}
async function completeLocal(host,call,evidence,sessionId,taskId){
 const current=()=>host.rpc('runtimeTask',{sessionId,taskId})
 const owner=async requestKey=>{const task=(await current()).task,state=await host.rpc('assistantActions',{sessionId,taskId});return {sessionId,taskId,expectedTaskRevision:task.revision,expectedControlRevision:task.controlRevision,expectedBindingRevision:state.binding.revision,requestKey}}
 const preview=evidence.preview
 assert(preview.body.executions.length===1&&preview.body.executions[0].binding.risk==='destructive','Expected one explicitly reviewed local child')
 evidence.firstConfirmation=await call('decideAction',{...await owner(randomUUID()),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:1})
 assert(evidence.firstConfirmation.decision==='confirm_required','First destructive confirmation did not remain pending')
 assert(host.inspect(db=>db.prepare("SELECT count(*) n FROM ops_operations WHERE kind='action'").get().n)===0,'First confirmation dispatched a child')
 evidence.approval=await call('decideAction',{...await owner(randomUUID()),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve',confirmationPhase:2})
 assert(evidence.approval.decision==='approve'&&evidence.approval.actionMandateIds.length===1,'Exact local action was not approved')
 evidence.committed=await until('local Operation commit',()=>host.rpc('assistantActions',{sessionId,taskId}),state=>{
  assert(state.operations.length<=1,'More than one Operation');return state.operations.length===1
 },evidence)
 const operationId=evidence.committed.operations[0].operationId
 evidence.operationId=operationId
 evidence.exited=await until('independent original-key exit',()=>host.rpc('assistantActions',{sessionId,taskId}),state=>{
  const op=state.operations.find(item=>item.operationId===operationId)
  if(op?.state==='failed'||op?.state==='unknown')throw Error('Local Operation did not complete: '+JSON.stringify(op))
  return op?.state==='completed'
 },evidence)
 const root=evidence.exited.reservations.find(item=>item.planId===preview.planId)
 const exitRefs=evidence.exited.operations.find(item=>item.operationId===operationId).evidenceRefs
 assert(root&&!root.released&&exitRefs.length>0,'Exit did not retain a root and its original sealed receipt reference')
 if(root.verification)assert(root.verification.ready,'Public plan verification is not ready')
 evidence.heldAfterExit=host.inspect(db=>db.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())
 assert(evidence.heldAfterExit.length===1,'Independent exit released the plan reservation')
 evidence.finalReady=await until('real successor ready report',current,view=>{
  const failed=view.reports.find(report=>['blocked','failed','dropped'].includes(report.kind));if(failed)throw Error('Successor Worker failed: '+JSON.stringify(failed))
  return view.reports.some(report=>report.kind==='ready')
 },evidence)
 const ready=evidence.finalReady.reports.find(report=>report.kind==='ready')
 await until('successor residency released',()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE task_id=? AND state<>'ended'").get(taskId).n),value=>value===0,evidence,20000)
 await until('ready usage settled',()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_model_charges WHERE state='reserved'").get().n),value=>value===0,evidence,10000)
 evidence.store=audit(host,true);evidence.nativeRecords=host.records();evidence.physicalLinks=physicalLinks(evidence)
 // Review the actual model's evidence before any owner release/accept. The
 // SQL rows only verify persisted identity; they are never fed to the model.
 evidence.successorEvidence=auditSuccessor(evidence)
 const freshState=await call('assistantActions',{sessionId,taskId}),reservation=freshState.reservations.find(item=>item.reservationId===root.reservationId)
 const verifiedRefs=reservation.verification?.evidenceRefs??freshState.operations.find(item=>item.operationId===operationId).evidenceRefs
 assert((!reservation.verification||reservation.verification.ready)&&verifiedRefs.length>0,'Public original-key exit evidence is unavailable')
 evidence.verifyInput={source:reservation.verification?'public reservation.verification':'schema21 public Operation.evidenceRefs',evidenceRefs:verifiedRefs,checker:'releaseActionReservation calls the trusted adapter validateVerificationIn; this script does not certify evidence'}
 evidence.release=await call('releaseActionReservation',{...await owner(randomUUID()),reservationId:root.reservationId,evidenceRefs:verifiedRefs})
 assert(evidence.release.released,'Typed owner verification did not release the root')
 const afterRelease=await current()
 evidence.acceptance=await call('acceptRuntimeReport',{sessionId,taskId,expectedRevision:afterRelease.task.revision,expectedControlRevision:afterRelease.task.controlRevision,reportId:ready.reportId,requestKey:randomUUID()})
 evidence.finalTask=await current()
 assert(evidence.acceptance.state==='completed'&&evidence.finalTask.task.status==='completed','Real ready report was not explicitly accepted')
}
function auditSuccessor(evidence){
 const s=evidence.store,op=s.ops_operations.find(row=>row.operation_id===evidence.operationId),links=evidence.physicalLinks
 const successor=s.task_runs.filter(row=>row.cause_kind==='wait_group');assert(successor.length===1,'Exit created more than one successor Run')
 const assignment=s.run_assignments.find(row=>row.run_id===successor[0].run_id),report=s.run_results.find(row=>row.assignment_id===assignment.assignment_id&&row.kind==='ready')
 assert(report?.applied_at!==null&&!report.stale_reason,'Successor ready result was not actually applied')
 const reportBody=JSON.parse(report.body_json)
 const origin=s.action_proposals[0],checkpoints=s.run_checkpoints.filter(row=>row.assignment_id===origin.assignment_id&&row.created_at<=origin.created_at)
 assert(checkpoints.length>0,'Planning Worker did not persist its own successor checkpoint before proposal')
 const carrying=links.filter(link=>link.role==='worker'&&link.executionSessionId===assignment.execution_session_id).map(link=>{
  const request=evidence.requests.find(row=>row.ordinal===link.requestOrdinal),index=JSON.parse(texts(request).flatMap(text=>text.split('\n')).find(text=>sha(text)===link.manifestDigest))
  const starts=texts(request).flatMap(text=>text.split('\n')).flatMap(text=>{try{return [JSON.parse(text)]}catch{return []}}).filter(value=>value.purpose==='readonly_worker'&&value.runId===successor[0].run_id)
  assert(starts.length===1&&checkpoints.some(row=>row.body_json===JSON.stringify(starts[0].checkpoint)),'Actual successor HTTP did not carry the persisted Worker checkpoint')
  assert(!JSON.stringify(starts[0].checkpoint).includes(op.operation_id),'Planning checkpoint prefilled a future Operation fact')
  const observed=index.actions.operations.find(row=>row.operationId===op.operation_id),sealed=observed?.receipts.filter(row=>row.outcome==='completed'&&row.exitVerified)??[]
  assert(observed?.state==='completed'&&observed.remoteJobId===op.remote_job_id&&sealed.length>0,'Actual successor HTTP lacks the exited original Operation/receipt')
  return {requestOrdinal:request.ordinal,operationId:observed.operationId,originalKeySha256:observed.originalKeySha256,receiptRefs:sealed.map(row=>row.evidenceRef),checkpointSha256:sha(JSON.stringify(starts[0].checkpoint))}
 })
 assert(carrying.length>0&&carrying.some(row=>reportBody.evidenceRefs?.some(ref=>row.receiptRefs.includes(ref))),'Ready report does not cite a receipt from its actual current HTTP index')
 assert(reportBody.summary.includes(op.operation_id),'Ready summary omitted its actual Operation identity')
 const actualReports=carrying.flatMap(link=>evidence.requests.find(row=>row.ordinal===link.requestOrdinal).calls).filter(call=>call.name==='assistant_worker_report').map(call=>JSON.parse(call.arguments)).filter(args=>args.kind==='ready')
 assert(actualReports.length===1&&actualReports[0].summary===reportBody.summary&&JSON.stringify(actualReports[0].evidenceRefs)===JSON.stringify(reportBody.evidenceRefs),'Stored ready report differs from the actual model tool output')
 return carrying
}
function auditComplete(evidence){
 const s=evidence.store,op=s.ops_operations.find(row=>row.operation_id===evidence.operationId)
 assert(s.tasks.length===1&&s.task_acceptances.length===1&&s.task_acceptances[0].decision==='accepted','Completion did not retain one accepted Task')
 assert(s.action_operation_links.length===1&&s.action_transport_attempts.filter(row=>row.phase==='start').length===1&&s.action_step_executions.length===1,'Occurrence/Operation/Start was duplicated')
 assert(op?.effect_state==='completed'&&s.ops_waits.find(row=>row.operation_id===op.operation_id).closed_at!==null,'Original Operation Wait did not close')
 assert(s.action_reservation_releases.length===1&&s.physical_holds.every(row=>row.released_at!==null),'Root reservation remains unsettled')
 evidence.successorEvidence=auditSuccessor(evidence)
 const starts=evidence.mcpWire.filter(row=>row.direction==='request'&&row.method==='tools/call'&&row.name==='clus_call_action')
 const exits=evidence.mcpWire.filter(row=>row.direction==='provider_exit')
 const effects=evidence.fixtureEffects.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
 assert(starts.length===1&&effects.length===1&&effects[0].kind==='benchmark_start'&&exits.length===1&&exits[0].exitCode===0&&!exits[0].signal,'Real bounded local child did not start/exit exactly once')
 assert(starts[0].args.arguments.idempotency_key===op.request_key&&effects[0].key===op.request_key&&effects[0].id===op.remote_job_id,'Local execution changed its original key/job')
 const sealed=s.ops_effect_receipts.filter(row=>row.operation_id===op.operation_id&&row.remote_exit_verified===1)
 assert(sealed.length>0&&sealed.every(row=>row.remote_job_id===op.remote_job_id&&row.request_key===op.request_key&&row.remote_exit_generation===exits[0].exitGeneration),'Independent native exit proof differs from the child evidence')
}
async function scene(remote,complete=false){
 const evidence={version:1,startedAt:new Date().toISOString(),model,reasoning:reasoning(),node:process.version,dsh:'0.2.3-alpha.4',mode:complete?'complete-local-fixture':'planning',scope:complete?'Real Magpie; one explicitly approved isolated local child; independent exit, typed Verify/release and real ready acceptance; no SSH/device calls':'Real Magpie planning; isolated local MCP inventory; zero action approval or Start',requests:[],actions:[]}
 if(complete)evidence.scriptSha256=sha(readFileSync(fileURLToPath(import.meta.url)))
 const builtPaths=['packages/plugin-ops-store/dist/action-authority.js','packages/plugin-ops-store/dist/task-runs.js','packages/plugin-ops-store/dist/migrations.js','packages/plugin-ops-store/migrations/021_action_authority.sql','packages/plugin-ops-ui/dist/assistant-workers.js','packages/plugin-rsi-eval/dist/worker-manifest.js','packages/plugin-cluskit-ops/dist/action-runtime.js','packages/plugin-ops-mcp/dist/gateway.js','tests/fixtures/assistant-actions-lazy-stdio.mjs']
 if(complete)evidence.builtSnapshot=Object.fromEntries(builtPaths.map(path=>[path,sha(readFileSync(join(root,path)))]))
 const directory=mkdtempSync(join(tmpdir(),'assistant-action-fixture-')),control=join(directory,'control.json'),wire=join(directory,'wire.jsonl'),state=join(directory,'state.json'),effects=join(directory,'effects.jsonl')
 let host
 try{
  writeFileSync(control,JSON.stringify({address:'192.0.2.25',hostname:'p3-live-protocol-fixture',serial:'P3-LIVE-LOCAL-001',uuid:'3b241101-e2bb-4255-8caf-4136c566a962',...complete?{exitDelayMs:1200}:{}}),{mode:0o600})
  host=await startHost(remote,evidence,true,{captureFinal:complete})
  const call=async(method,request={},namespace='cluskit.ui')=>{
   try{const result=await host.rpc(method,request,namespace);evidence.actions.push({namespace,method,request,result});return result}
   catch(error){evidence.actions.push({namespace,method,request,error:message(error)});throw error}
  }
  const {sessionId}=await call('openAssistant');evidence.sessionId=sessionId
  evidence.schemaVersion=host.inspect(db=>db.prepare('SELECT max(version) version FROM schema_migrations').get().version)
  assert([21,22].includes(evidence.schemaVersion),'Use an explicitly built schema21/22 runtime before Action acceptance')
  const initialState=await call('assistantActions',{sessionId}),bindingRevision=initialState.binding.revision
  const config={transport:'stdio',command:process.execPath,args:[join(root,'tests/fixtures/assistant-actions-lazy-stdio.mjs'),control,wire,state,effects],env:[]}
  const checked=await call('preview',{config},'cluskit.mcp')
  const connection=await call('save',{name:'P3 local protocol fixture, not site hardware',config:checked.config,previewDigest:checked.digest},'cluskit.mcp')
  const catalog=await call('syncTools',connection,'cluskit.mcp')
  const toolRef=name=>({...connection,toolName:name,digest:catalog.tools.find(tool=>tool.toolName===name)?.digest})
  for(const name of ['discover','task_status','task_stream'])await call('reviewToolSemantics',{...toolRef(name),sessionId,expectedBindingRevision:bindingRevision,requestKey:randomUUID(),expectedRevision:0,effect:'read',action:'fixture.inventory.'+name},'cluskit.mcp')
  await call('reviewBenchmarkAction',{...connection,sessionId,expectedBindingRevision:bindingRevision,requestKey:randomUUID(),expectedRevision:0,action:'bench.cpu'},'cluskit.mcp')
  const plan=await call('saveDiscoveryPlan',{name:'P3 local protocol fixture inventory',sourceKind:'inband_ssh',connectionId:connection.connectionId,scope:{targets:['192.0.2.25']},cronExpr:'0 0 * * *',timezone:'Asia/Shanghai',misfirePolicy:'skip',enabled:false,review:{revision:connection.revision,discoverDigest:toolRef('discover').digest,statusDigest:toolRef('task_status').digest,streamDigest:toolRef('task_stream').digest}},'cluskit.ledger')
  const scan=await call('scanNow',{planId:plan.planId,revision:plan.revision,requestKey:randomUUID()},'cluskit.ledger')
  await until('public inventory batch',()=>host.inspect(db=>db.prepare('SELECT batch_id FROM discovery_identity_batches WHERE batch_id=?').get(scan.leaseId)),Boolean,evidence,30000)
  const batch=await call('previewDiscoveryBatch',{batchId:scan.leaseId},'cluskit.ledger'),ready=batch.items.filter(item=>item.status==='ready')
  assert(ready.length===1,'Local inventory did not produce exactly one ready candidate')
  const admitted=await call('admitDiscoveryBatch',{batchId:scan.leaseId,previewDigest:batch.previewDigest,candidateIds:ready.map(item=>item.candidateId),requestKey:randomUUID(),reason:'Explicit local protocol-fixture inventory review; not site hardware evidence'},'cluskit.ledger')
  assert(admitted.items.length===1&&admitted.items[0].status==='admitted','Candidate was not admitted through the public path')
  const target=admitted.items[0].objectRef;evidence.target=target
  for(const targetState of ['pending_debug','debugging']){
   const detail=await call('assetDetail',{objectRef:target},'cluskit.ledger'),generation=host.inspect(db=>db.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get().recovery_generation)
   await call('applyLifecycle',{objectRef:target,targetState,expectedRevision:detail.asset.revision,expectedGeneration:generation,requestKey:randomUUID(),reason:'Explicit isolated fixture maintenance review; no site capability attestation'},'cluskit.ledger')
  }
  const settings=await call('runtimeSettings',{sessionId})
  await call('configureRuntime',{sessionId,expectedRevision:settings.revision,requestKey:randomUUID(),modelSlots:1,maxResident:1,maxCalls:8,maxTokens:131072})
  const policy=await call('policySettings'),route={provider,model,reasoningEffort:reasoning().canonical}
  await call('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:policy.revision})
  // Keep the already validated short planning delegation. Detailed tool and
  // successor instructions go only to the accepted Task's owner input.
  const content='新建独立任务 P3_REAL_MODEL_'+randomUUID().slice(0,8)+'：为本地隔离对象 '+target+' 规划一次 CPU 基准 bench.cpu。初始请调用 assistant_worker_question，等待本人确认工作范围，再提出待批准方案；禁止自行执行或提前报告完成。'
  const delegation=await call('admitAssistant',{sessionId,clientMessageId:randomUUID(),content});evidence.delegation=delegation
  const assigned=await until('Router Task',()=>host.inspect(db=>db.prepare('SELECT task_id FROM assistant_inputs WHERE (input_id=? OR parent_input_id=?) AND task_id IS NOT NULL ORDER BY rowid LIMIT 1').get(delegation.inputId,delegation.inputId)),value=>!!value?.task_id,evidence)
  const taskId=assigned.task_id;evidence.taskId=taskId
  const initial=await until('scope question',()=>host.rpc('runtimeTask',{sessionId,taskId}),value=>{if(value.reports.some(report=>['blocked','failed','ready'].includes(report.kind)))throw Error('Worker did not wait for explicit scope');return value.questions.some(question=>question.state==='pending')},evidence)
  await until('initial Worker slot released',()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE task_id=? AND state<>'ended'").get(taskId).n),value=>value===0,evidence,20000)
  await call('control',{sessionId,taskId,intent:'pause',expectedControlRevision:initial.task.controlRevision,reason:'Persist the owner planning details and scope without launching another readonly Worker'})
  const paused=await call('runtimeTask',{sessionId,taskId})
  const details='本人补充同一任务的方案格式：范围明确后依次用 assistant_worker_capabilities、assistant_worker_facts(targets=['+JSON.stringify(target)+'])、assistant_worker_propose_action。单步 action=bench.cpu；targets取事实objectRef；args={benchmark:"cpu",mode:"single",protocol:"ssh"}；evidence取事实返回的evidenceRef；expected_effect={kind:"execution_completed"}；verify={kind:"remote_exit"}；rollback={kind:"none"}。只提案，等待本人逐次批准，不声称设备已经执行、退出或恢复。'+(complete?' 当前固定消息和索引已足够，无须重复读取context。提交提案那次回复请先用assistant_worker_checkpoint保存以下精简后继规则，再调用propose，可在同一回复发出这两个工具调用以避免额外模型轮次：本计划Wait满足后的新Run，只根据实际当前索引actions.operations的completed原Operation及outcome=completed、exitVerified=true的receipt直接report(kind=ready)；summary引用operationId和receiptId，evidenceRefs用receipt.evidenceRef，注明仅本地夹具退出、不证明设备质量或服务恢复；不得再次capabilities/facts/propose/context或重跑动作，证据不足则blocked。检查点只保存这段报告规则，不保存臆造的结果。':'')
  await call('admitAssistant',{sessionId,taskId,expectedRevision:paused.task.revision,expectedControlRevision:paused.task.controlRevision,clientMessageId:randomUUID(),content:details})
  const beforeAdopt=await call('runtimeTask',{sessionId,taskId})
  await call('adoptActionWork',{sessionId,taskId,expectedTaskRevision:beforeAdopt.task.revision,expectedControlRevision:beforeAdopt.task.controlRevision,expectedBindingRevision:bindingRevision,requestKey:randomUUID(),ownerInputId:delegation.inputId,quote:content,span:{start:0,end:content.length},scope:{objectRefs:[target],actionKinds:['bench.cpu'],materialIds:[]}})
  const scoped=await call('runtimeTask',{sessionId,taskId})
  await call('control',{sessionId,taskId,intent:'run',expectedControlRevision:scoped.task.controlRevision,reason:'Explicitly resume the scoped planning Task; execution still requires separate approval'})
  const proposed=await until('action proposal',()=>host.rpc('assistantActions',{sessionId,taskId,limit:50}),value=>value.proposals.some(proposal=>proposal.taskId===taskId),evidence)
  const proposal=proposed.proposals.find(item=>item.taskId===taskId),current=await call('runtimeTask',{sessionId,taskId})
  evidence.preview=await call('previewAction',{sessionId,taskId,expectedTaskRevision:current.task.revision,expectedControlRevision:current.task.controlRevision,expectedBindingRevision:bindingRevision,requestKey:randomUUID(),proposalId:proposal.proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:0})
  await until('proposal slot released',()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_assignments WHERE task_id=? AND state<>'ended'").get(taskId).n),value=>value===0,evidence,20000)
  if(complete){
   assert(!host.records().some(row=>row.type==='tool/result'&&row.data.message.isError),'Native tool failed before owner approval')
   const checkpoints=host.inspect(db=>db.prepare('SELECT c.* FROM run_checkpoints c JOIN action_proposals p ON p.assignment_id=c.assignment_id WHERE p.proposal_id=? AND c.created_at<=p.created_at').all(proposal.proposalId))
   assert(checkpoints.length>0,'Worker did not persist the requested successor rules; do not approve an incomplete plan')
   evidence.planningCheckpoints=checkpoints
  }
  if(complete)await completeLocal(host,call,evidence,sessionId,taskId)
  await until('usage final state',()=>host.inspect(db=>db.prepare("SELECT count(*) n FROM run_model_charges WHERE state='reserved'").get().n),value=>value===0,evidence,10000)
  evidence.store=audit(host,complete);evidence.nativeRecords=host.records()
  assert(!evidence.fatal&&!evidence.forwarderRejections?.length,'Model transport rejected or failed a request')
  const nativeErrors=evidence.nativeRecords.filter(row=>row.type==='tool/result'&&row.data.message.isError)
  assert(!nativeErrors.length,'Native tool rejected a real model call')
  if(!complete){
   assert(evidence.store.action_mandates.length===0&&evidence.store.action_operation_links.length===0&&evidence.store.action_reservations.length===0,'Planning acquired execution authority')
   assert(evidence.store.ops_operations.every(row=>row.kind!=='action'),'Planning created an Action Operation')
   assert(!existsSync(effects)||!readFileSync(effects,'utf8').trim(),'Planning started a fixture effect')
  }
  const worker=evidence.requests.filter(row=>row.role==='worker'),router=evidence.requests.filter(row=>row.role==='router')
  assert(worker.length>0&&worker.length<=8&&host.wire.peak()===1,'Default Task calls/observed shared slot violated')
  assert(evidence.store.run_model_charges.length===worker.length&&evidence.store.router_model_charges.length===router.length,'Actual HTTP and durable charge counts differ')
  assert(evidence.store.run_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0)<=131072,'Default Task reservation exceeded')
  for(const request of evidence.requests)assert(sha(request.rawBody)===request.sha256&&Buffer.byteLength(request.rawBody)===request.bytes&&JSON.stringify(JSON.parse(request.rawBody))===JSON.stringify(request.body),'Actual HTTP evidence bytes/hash mismatch')
  assert(worker.some(row=>row.calls.some(call=>call.name==='assistant_worker_propose_action')),'Actual model did not call the proposal tool')
  assert(evidence.preview.body.executions.every(execution=>execution.proposal.action==='bench.cpu'&&execution.proposal.targets.length===1&&execution.proposal.targets[0]===target),'Preview escaped owner scope')
  const chain=evidence.store.action_wait_chains.find(row=>row.review_id===proposal.reviewId),group=chain&&evidence.store.run_wait_groups.find(row=>row.group_id===chain.group_id)
  if(!complete){
   assert(group?.closed_at===null&&evidence.store.run_wait_members.some(row=>row.group_id===chain.group_id&&row.kind==='approval'&&row.target_ref===proposal.reviewId&&row.state==='open'),'Proposal does not retain an open approval wait')
   assert(evidence.store.action_review_decisions.length===0,'Planning accidentally recorded a review decision')
  }
  evidence.physicalLinks=physicalLinks(evidence)
  evidence.summary={routerSends:router.length,workerSends:worker.length,physicalSends:evidence.requests.length,workerKnown:evidence.store.run_model_charges.filter(row=>row.state==='known').length,workerUnknown:evidence.store.run_model_charges.filter(row=>row.state==='unknown').length,workerReservedTokens:evidence.store.run_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0),maxConcurrentModels:host.wire.peak(),proposals:evidence.store.action_proposals.length,approvedActions:complete?evidence.store.action_mandates.length:0,actionStarts:complete?evidence.store.action_transport_attempts.filter(row=>row.phase==='start').length:0}
  evidence.status='passed'
 }catch(error){evidence.status='failed';evidence.error=message(error);if(evidence.error.includes('action_reservation_release_proof_required'))evidence.knownBaselineIssue={kind:'schema21_release_clock_race',retry:false,detail:'Frozen dist21 may cross milliseconds between release evidence and physical-hold update; source22 fix is not built or substituted in this run'};if(host){evidence.hostLogs=host.logs().slice(-12000);try{evidence.store=audit(host,complete);evidence.nativeRecords=host.records();evidence.physicalLinks=physicalLinks(evidence)}catch(capture){evidence.captureError=message(capture)}}}
 finally{
  try{await host?.close()}catch(error){evidence.status='failed';evidence.cleanupError=message(error)}
  evidence.mcpWire=existsSync(wire)?readFileSync(wire,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[]
  evidence.fixtureEffects=existsSync(effects)?readFileSync(effects,'utf8'):''
  if(complete){
   try{
    assert(builtPaths.every(path=>sha(readFileSync(join(root,path)))===evidence.builtSnapshot[path]),'Frozen built runtime or shared fixture changed during this scene')
    evidence.physicalLinks=physicalLinks(evidence)
    if(evidence.status==='passed')auditComplete(evidence)
   }catch(error){if(evidence.status==='passed'){evidence.status='failed';evidence.error=message(error)}else evidence.finalAuditError=message(error)}
   evidence.summary={...evidence.summary,routerSends:evidence.requests.filter(row=>row.role==='router').length,workerSends:evidence.requests.filter(row=>row.role==='worker').length,physicalSends:evidence.requests.length,
    workerKnown:evidence.store?.run_model_charges.filter(row=>row.state==='known').length,workerUnknown:evidence.store?.run_model_charges.filter(row=>row.state==='unknown').length,workerReserved:evidence.store?.run_model_charges.filter(row=>row.state==='reserved').length,maxConcurrentModels:host?.wire.peak(),
    workerReservedTokens:evidence.store?.run_model_charges.reduce((sum,row)=>sum+Number(row.reserved_tokens),0),approvedActions:evidence.store?.action_mandates.length,
    actionStarts:evidence.store?.action_transport_attempts.filter(row=>row.phase==='start').length,taskStatus:evidence.store?.tasks.find(row=>row.id===evidence.taskId)?.status,
    successorRuns:evidence.store?.task_runs.filter(row=>row.cause_kind==='wait_group').length,rootReleased:evidence.store?.action_reservation_releases.length}
  }
  rmSync(directory,{recursive:true,force:true});evidence.finishedAt=new Date().toISOString()
 }
 return evidence
}
// Metadata review is the only scope evaluated on schema 36. Do not widen
// scene()'s separate model/fixture gate, or accept unreviewed schema versions.
export async function verifyReadonly205(host,evidence){
 const {verifySchema}=await import('../packages/plugin-ops-store/dist/migrations.js')
 assert(evidence.requests.length===0&&!evidence.fatal&&!evidence.forwarderRejections?.length,'Metadata-only acceptance attempted model usage')
 return host.inspect(db=>{
  const version=verifySchema(db)
  assert([21,22,36].includes(version),'Unsupported metadata-only Action schema: '+version)
  assert(evidence.schemaVersion===undefined||evidence.schemaVersion===version,'Action schema changed during metadata review')
  assert(db.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine===0,'Metadata review refused in recovery quarantine')
  // This disposable profile must have zero responsibility, even if an action
  // has already finished or is outside the owner projection's current page.
  for(const table of ['action_proposals','action_review_confirmations','action_review_decisions','action_mandates',
   'action_transport_attempts','ops_operations','action_reservations','physical_holds','router_model_charges','run_model_charges','rsi_wire_attempts']){
   assert(!db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get(),'Metadata-only scope violated: '+table)
  }
  return version
 })
}
async function readonly205(remote){
 const privateRoot=join(homedir(),'.codex/private-infra/x40')
 readFileSync(join(privateRoot,'connection.md'),'utf8')
 const password=readFileSync(join(privateRoot,'root-password'),'utf8').trim()
 assert(password,'Private authentication unavailable')
 const evidence={version:1,at:new Date().toISOString(),scope:'Real owner HTTP/Typert → reviewed native ActionBinding on formal 205; metadata only, zero model requests or action approvals/starts',requests:[],actions:[]}
 let host
 try{
  host=await startHost(remote,evidence,false)
  const call=async(method,request={},namespace='cluskit.ui',secret=false)=>{
   const result=await host.rpc(method,request,namespace)
   evidence.actions.push({namespace,method,request:secret?{...request,secrets:'[private in-memory submission omitted]'}:request,result});return result
  }
  const {sessionId}=await call('openAssistant')
  evidence.schemaVersion=await verifyReadonly205(host,evidence)
  const before=await call('assistantActions',{sessionId})
  const endpoint=address=>({host:address,port:22,username:'root',auth:'password',hostKeyCheck:false})
  const config={transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',args:[],target:endpoint('10.2.209.205'),jump:endpoint('10.2.209.202')}
  const checked=await call('preview',{config},'cluskit.mcp')
  const connection=await call('save',{name:'205 formal metadata review, no device actions',config:checked.config,previewDigest:checked.digest,secrets:{targetPassword:password,jumpPassword:password}},'cluskit.mcp',true)
  await call('handshake',connection,'cluskit.mcp')
  const catalog=await call('syncTools',connection,'cluskit.mcp')
  assert(catalog.tools.some(tool=>tool.toolName==='clus_call_action'),'Formal native wrapper absent')
  const reviewed=await call('reviewBenchmarkAction',{...connection,sessionId,expectedBindingRevision:before.binding.revision,requestKey:randomUUID(),expectedRevision:0,action:'bench.formal205'},'cluskit.mcp')
  const after=await call('assistantActions',{sessionId}),binding=after.bindings.find(item=>item.bindingRef.bindingId===reviewed.bindingId)
  assert(binding?.definition.nativeRoute?.kind==='clusmcp_proxy'&&binding.definition.nativeRoute.childToolName==='bench_run'&&binding.definition.risk==='destructive'&&binding.definition.verification==='manual','Actual metadata does not satisfy the native reviewed adapter')
  assert(['start','lookup','status','evidence','cancel','verify','compensate'].every(name=>binding.definition.capabilities[name]?.verified===false)
   &&Object.values(binding.definition.capabilities).every(item=>item.verified===false),'Incomplete metadata or unexpected site verification')
  assert(after.operations.length===0&&after.reservations.length===0&&after.proposals.length===0,'Metadata-only acceptance acquired action responsibility')
  await verifyReadonly205(host,evidence)
  evidence.binding=binding;evidence.summary={residentTools:catalog.tools.length,reviewedBinding:reviewed,modelSends:0,actionApprovals:0,actionStarts:0};evidence.status='passed'
 }catch(error){evidence.status='failed';evidence.error=message(error)}
 finally{try{await host?.close()}catch(error){evidence.status='failed';evidence.cleanupError=message(error)}evidence.finishedAt=new Date().toISOString()}
 // A private value is never an evidence field, even if an upstream failure
 // message unexpectedly reflects it. Redaction happens before any output.
 return JSON.parse(JSON.stringify(evidence).split(password).join('[REDACTED]'))
}
if(import.meta.main){
 const args=process.argv.slice(2),option=(name,fallback)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1]??fallback}
 if(args.includes('--help')){console.log('Choose --run-models (planning only), --read-only-205 (metadata only), or explicit --complete-local-fixture --models group/deekseek-flash|workbuddy/deepseek-v4.1-flash --out NEW_FILE. Only complete-local-fixture approves one isolated bounded child, waits for independent exit and a real model report, then owner Verify/release/accept. Default planning and readonly205 never approve/Start. Complete mode accepts one route/Task per invocation at unchanged 8 calls/131072 tokens/4096 output/slot1. Build separately.');process.exit(0)}
 const complete=args.includes('--complete-local-fixture')
 assert(['--run-models','--read-only-205','--complete-local-fixture'].filter(flag=>args.includes(flag)).length===1,'Choose exactly one planning, readonly205 or complete-local-fixture mode')
 assert(/^24\./u.test(process.versions.node),'Pinned Node24 required')
 const models=option('--models',complete?'group/deekseek-flash':'group/mxflash').split(','),allowed=['group/mxflash','group/deekseek-flash','workbuddy/deepseek-v4.1-flash']
 assert(models.length>0&&models.length<=3&&new Set(models).size===models.length&&models.every(item=>allowed.includes(item)),'Use existing approved group/flash routes')
 if(complete)assert(models.length===1&&models[0]!=='group/mxflash','Complete mode permits one previously validated flash route/Task per evidence file; no mxflash retry')
 const remote=option('--gateway','http://127.0.0.1:3425/v1'),url=new URL(remote)
 assert(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&!url.search&&!url.hash,'Only loopback Magpie allowed')
 if(args.includes('--read-only-205')){
  const out=resolve(option('--out',join(tmpdir(),'assistant-action-formal205-'+Date.now()+'.json')))
  assert(!existsSync(out),'Never overwrite original evidence')
  const value=await readonly205(remote);writeFileSync(out,JSON.stringify(value,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({status:value.status,error:value.error,summary:value.summary,evidence:out}));if(value.status!=='passed')process.exitCode=1
  process.exit(value.status==='passed'?0:1)
 }
 const catalog=await fetch(remote+'/models',{signal:AbortSignal.timeout(10000)}).then(response=>{assert(response.ok,'Model catalog HTTP '+response.status);return response.json()})
 assert(models.every(item=>catalog.data.some(row=>row.id===item)),'Requested existing model unavailable')
 for(const selected of models){model=selected;assert(catalog.data.find(row=>row.id===selected).reasoning_levels?.includes(reasoning().wire),'Gateway does not declare selected reasoning level')}
 const out=resolve(option('--out',join(tmpdir(),'assistant-action-live-'+Date.now()+'.json'))),result={version:1,at:new Date().toISOString(),gateway:remote,scenes:[]}
 assert(!existsSync(out),'Never overwrite original evidence')
 for(const selected of models){model=selected;const value=await scene(remote,complete);result.scenes.push(value);writeFileSync(out,JSON.stringify(result,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({model,status:value.status,error:value.error,summary:value.summary,evidence:out}));if(value.status!=='passed')process.exitCode=1}
}
