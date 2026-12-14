import {spawn} from 'node:child_process'
import {readFileSync,readdirSync,mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {expect,it} from 'vitest'
import {AssistantRecoveryRequests,type AssistantRecoveryCall} from '../packages/plugin-ops-ui/client/assistant-recovery.tsx'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
const probe=fileURLToPath(new URL('./fixtures/p7-session-probe.mjs',import.meta.url))
const daemon=fileURLToPath(new URL('../packages/bundle-cluskit/control-plane.mjs',import.meta.url)),ui=fileURLToPath(new URL('./fixtures/p7-ui-cognition.mjs',import.meta.url))
function peer(path:string,home:string,args:string[]=[]){
 const child=spawn(process.execPath,[path,...args],{env:{HOME:home,DSH_HOME:home,PATH:process.env.PATH,P7_LOCAL_FIXTURE_KEY:'local-protocol-only',DSH_TELEMETRY_DISABLED:'1'},stdio:['pipe','pipe','pipe']})
 let log='';for(const s of [child.stdout,child.stderr])s?.on('data',b=>{log+=String(b)})
 const ended=new Promise<void>(ok=>child.once('close',()=>ok()))
 return {child,ended,log:()=>log,async stop(signal:NodeJS.Signals='SIGTERM'){if(child.exitCode===null&&child.signalCode===null)child.kill(signal);await ended}}
}
async function until<T>(get:()=>T|undefined,log:()=>string=()=>'',ms=20000):Promise<T>{
 const end=Date.now()+ms
 while(Date.now()<end){const v=get();if(v!==undefined)return v;await delay(35)}
 throw Error('P7 wait expired: '+log())
}
const event=(p:ReturnType<typeof peer>,state:string)=>until(()=>p.log().split('\n').flatMap(l=>{try{const v=JSON.parse(l);return v.state===state?[v]:[]}catch{return []}})[0],p.log)
function ownerRpc(display:ReturnType<typeof peer>){
  let serial=0
  return async(method:string,request:object,guest=false)=>{
   const id=++serial;display.child.stdin!.write(JSON.stringify({id,method,request,guest})+'\n')
   const reply=await until(()=>display.log().split('\n').flatMap(l=>{try{const q=JSON.parse(l);return q.state==='reply'&&q.id===id?[q]:[]}catch{return []}})[0],display.log)
   if(reply.error)throw Error(reply.error);return reply.result
  }
}
async function fixture(mode:'answer'|'bad-proposal'|'question'|'gate-worker'|'ready'|'hold-worker'|'hold-router'='ready',configured=true){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-p7-cognition-'))),requests:any[]=[],sockets=new Set<any>()
 let unblock!:()=>void
 const gate=new Promise<void>(resolve=>{unblock=resolve})
 const server=createServer(async(req,res)=>{
  const chunks=[];for await(const b of req)chunks.push(Buffer.from(b));const body=JSON.parse(Buffer.concat(chunks).toString())
  requests.push(body)
  const tools=(body.tools??[]).map((t:any)=>t.function.name),router=tools.includes('assistant_router_propose')
  if(!router&&mode==='hold-worker'||router&&mode==='hold-router'){req.on('close',()=>{});return}
  let name:string,args:any
  if(router){
   const m=body.messages.find((m:any)=>m.role==='user'),quote=typeof m.content==='string'?m.content:m.content.map((b:any)=>b.text).join('')
   name='assistant_router_propose';args=mode==='bad-proposal'?{kind:'control',controlIntent:'stop',quote}:{kind:'accept',quote,title:'离线原话调查'}
  }else{
   if(mode==='gate-worker')await gate
   const read=body.messages.some((m:any)=>m.role==='tool')
   name=read?'assistant_worker_report':'assistant_worker_context'
   args=read?{requestKey:'p7-ready',kind:'ready',summary:'已离线读取事项并整理报告，等待用户验收。'}:{}
  }
  if(mode==='question'&&name==='assistant_worker_report'){name='assistant_worker_question';args={requestKey:'t11-question',prompt:'请确认所需成果。',options:['继续','等待']}}
  const common={id:'p7-'+requests.length,object:'chat.completion.chunk',created:1,model:'p7-model'},id='p7-call-'+requests.length
  res.writeHead(200,{'content-type':'text/event-stream'})
  if(router&&mode==='answer'){
   res.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{role:'assistant',content:'127.0.0.1 是回环地址，/tmp 是临时目录。'},finish_reason:null}]})+'\n\n')
   res.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}})+'\n\n')
   res.end('data: [DONE]\n\n');return
  }
  res.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:null}]})+'\n\n')
  res.write('data: '+JSON.stringify({...common,choices:[{index:0,delta:{},finish_reason:'tool_calls'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}})+'\n\n')
  res.end('data: [DONE]\n\n')
 })
 server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s))})
 await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const address=server.address() as {port:number}
 mkdirSync(join(home,'profiles','cluskit-web'),{recursive:true,mode:0o700})
 // Both p7 protocol peers explicitly use plaintext. Declare the matching Web profile.
 writeFileSync(join(home,'profiles','cluskit-web','cordis.patch.yml'),JSON.stringify([{id:'session-persistence-jsonl',config:{root:join(home,'sessions'),compression:'none'}},{id:'llm-pi-ai',config:{providers:{'p7-fixture':{api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',apiKeyEnv:'P7_LOCAL_FIXTURE_KEY',models:[{id:'p7-model',contextWindow:131072,input:['text']}]}}}}]),{mode:0o600})
 writeFileSync(join(home,'cluskit-control-plane.json'),JSON.stringify({version:1,...configured?{cognition:{profile:'cluskit-web'}}:{}}),{mode:0o600})
 const peers:ReturnType<typeof peer>[]=[]
 const start=(path:string,args:string[]=[])=>{const p=peer(path,home,args);peers.push(p);return p}
 const rows=(sql:string)=>{const db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true});try{return db.prepare(sql).all() as any[]}finally{db.close()}}
 return {home,requests,rows,start,releaseWorker:()=>{mode='ready';unblock()},setMode:(next:typeof mode)=>{mode=next},async close(){for(const p of peers.reverse())await p.stop('SIGKILL');for(const s of sockets)s.destroy();await new Promise<void>(ok=>server.close(()=>ok()));rmSync(home,{recursive:true,force:true})}}
}
// applyResult publishes the wait/report first. Residency is released by a
// second transaction after the native writer has flushed and disposed.
const drained="NOT EXISTS (SELECT 1 FROM run_assignments WHERE state<>'ended' OR ended_at IS NULL)"
it('keeps production Router/Worker cognition in the sole daemon after the UI exits, and drains native writers on SIGTERM',async()=>{
 const f=await fixture()
 try{
  const owner=f.start(daemon,['--home',f.home]);expect(await event(owner,'ready')).toMatchObject({cognitionEnabled:true,cognitionReason:'cognition_enabled'})
  const display=f.start(ui,['--select-test-model']),admitted=await event(display,'admitted');expect(admitted).toMatchObject({role:'ui',routerEnabled:false,state:'admitted'})
  await display.stop();expect(display.child.exitCode,display.log()).toBe(0)
  await until(()=>f.rows("SELECT status,status_reason FROM tasks WHERE session_id='p7-root' AND "+drained).find(r=>r.status==='waiting_user'&&r.status_reason==='acceptance_required'),owner.log)
  expect(f.requests.length).toBeGreaterThanOrEqual(3)
  expect(f.rows("SELECT count(*) n FROM rsi_transport_proofs WHERE decision='armed'")[0].n).toBe(f.requests.length)
  expect(f.rows("SELECT count(*) n FROM rsi_context_selections WHERE session_id='p7-root'")[0].n).toBe(0)
  expect(f.rows('SELECT state FROM run_assignments')).toEqual([{state:'ended'}])
  const rootRead=f.start(probe,['p7-root','write']);expect(await event(rootRead,'probe')).toMatchObject({acquired:true,count:admitted.rootEventCount});await rootRead.ended
  const sessionId=String(f.rows('SELECT execution_session_id FROM router_epochs ORDER BY rowid DESC LIMIT 1')[0].execution_session_id)
  const held=f.start(probe,[sessionId,'write']);expect(await event(held,'probe')).toMatchObject({acquired:false});await held.ended
  expect(f.rows("SELECT state FROM rsi_wire_attempts WHERE state IN ('blocked','indeterminate')")).toEqual([])
  expect(f.rows('SELECT count(*) n FROM assistant_projection_outbox WHERE projected_at IS NULL')[0]?.n).toBeGreaterThan(0)
  expect(()=>acquireRuntimeOwner(f.home,'daemon')).toThrow()
  owner.child.kill('SIGSTOP')
  try{expect(()=>acquireRuntimeOwner(f.home,'daemon')).toThrow();const contender=f.start(daemon,['--home',f.home]);await contender.ended;expect(contender.child.exitCode).toBe(1)}finally{owner.child.kill('SIGCONT')}
  await owner.stop();expect(owner.child.exitCode,owner.log()).toBe(0)
  const fresh=acquireRuntimeOwner(f.home,'daemon');fresh.close()
  const released=f.start(probe,[sessionId,'write']);expect(await event(released,'probe')).toMatchObject({acquired:true});await released.ended
  expect(f.rows('SELECT state FROM run_assignments')).toEqual([{state:'ended'}])
 }finally{await f.close()}
},45000)
it('retains a killed model wire as unknown and does not automatically replay its Worker input under a new owner',async()=>{
 const f=await fixture('hold-worker')
 try{
  const first=f.start(daemon,['--home',f.home]);expect(await event(first,'ready')).toMatchObject({cognitionEnabled:true})
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted');await display.stop()
  await until(()=>f.requests.find(q=>q.tools?.some((t:any)=>t.function.name==='assistant_worker_context')),first.log)
  await first.stop('SIGKILL')
  const count=f.requests.length,next=f.start(daemon,['--home',f.home]);expect(await event(next,'ready')).toMatchObject({cognitionEnabled:true})
  await until(()=>f.rows("SELECT state FROM run_model_charges WHERE state='unknown'")[0],next.log)
  await delay(1300)
  expect(f.requests).toHaveLength(count)
  expect(f.rows("SELECT status,status_reason FROM tasks WHERE session_id='p7-root'")).toEqual([{status:'interrupted',status_reason:'reconciliation_required'}])
  expect(f.rows("SELECT w.state,w.reason FROM rsi_wire_attempts w JOIN rsi_context_selections s USING(selection_id) WHERE json_extract(s.refs_json,'$.workerRunId') IS NOT NULL")).toContainEqual({state:'indeterminate',reason:'process_interrupted_after_admission'})
  await next.stop();expect(next.child.exitCode,next.log()).toBe(0)
 }finally{await f.close()}
},45000)
it('keeps an existing split daemon with no cognition configuration at zero model sends',async()=>{
 const f=await fixture('ready',false)
 try{
  const owner=f.start(daemon,['--home',f.home]);expect(await event(owner,'ready')).toMatchObject({cognitionEnabled:false,cognitionReason:'cognition_not_configured'})
  const display=f.start(ui);await event(display,'admitted');await display.stop();await delay(1100)
  expect(f.requests).toHaveLength(0)
  expect(f.rows("SELECT state FROM assistant_inputs")).toEqual([{state:'pending_route'}])
  await owner.stop();expect(owner.child.exitCode,owner.log()).toBe(0)
 }finally{await f.close()}
},25000)
it('cancels only an in-flight local model on SIGTERM, drains its Session, and releases ownership without resending',async()=>{
 const f=await fixture('hold-worker')
 try{
  const owner=f.start(daemon,['--home',f.home]);expect(await event(owner,'ready')).toMatchObject({cognitionEnabled:true})
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted');await display.stop()
  await until(()=>f.requests.find(q=>q.tools?.some((t:any)=>t.function.name==='assistant_worker_context')),owner.log)
  const count=f.requests.length,sessionId=String(f.rows('SELECT execution_session_id FROM run_assignments ORDER BY rowid DESC LIMIT 1')[0].execution_session_id)
  const held=f.start(probe,[sessionId,'write']);expect(await event(held,'probe')).toMatchObject({acquired:false});await held.ended
  await owner.stop();expect(owner.child.exitCode,owner.log()).toBe(0)
  expect(f.requests).toHaveLength(count)
  expect(f.rows('SELECT state FROM run_assignments')).toEqual([{state:'ended'}])
  expect(f.rows('SELECT state FROM run_model_charges')).toContainEqual({state:'unknown'})
  const released=f.start(probe,[sessionId,'write']);expect(await event(released,'probe')).toMatchObject({acquired:true});await released.ended
  const next=acquireRuntimeOwner(f.home,'daemon');next.close()
 }finally{await f.close()}
},25000)

it('disables cognition at the public daemon entry when the existing profile is missing, with no profile contents or model sends',async()=>{
 const f=await fixture()
 try{
  // A stored input remains queryable after a failed restart. This does not
  // authorize admitting another message when the same profile disappears.
  const first=f.start(daemon,['--home',f.home]);expect(await event(first,'ready')).toMatchObject({cognitionEnabled:true})
  const display=f.start(ui),saved=await event(display,'admitted'),rpc=ownerRpc(display)
  await first.stop()
  unlinkSync(join(f.home,'profiles','cluskit-web','cordis.patch.yml'))
  const owner=f.start(daemon,['--home',f.home]);expect(await event(owner,'ready')).toMatchObject({cognitionEnabled:false,cognitionReason:'cognition_profile_missing'})
  const old={sessionId:'p7-root',clientMessageId:'p7-input',content:'只读取本事项原话并提交待验收报告，不访问设备。'}
  expect(await rpc('admitAssistant',old)).toMatchObject({admissionId:saved.admissionId,duplicate:true})
  await expect(rpc('admitAssistant',{...old,clientMessageId:'new-while-disabled'})).rejects.toThrow(/companion-not-ready|后台未就绪/u)
  await display.stop();await delay(1100)
  expect(f.requests).toHaveLength(0)
  expect(owner.log()).not.toContain('P7_LOCAL_FIXTURE_KEY')
  expect(f.rows('SELECT state FROM assistant_inputs')).toEqual([{state:'pending_route'}])
  await owner.stop();expect(owner.child.exitCode,owner.log()).toBe(0)
 }finally{await f.close()}
},25000)

it('executes frozen public split UI resolve/retry commands through the sole daemon, preserving unknown charges and lost-ACK identity',async()=>{
 const f=await fixture('hold-router')
 try{
  const first=f.start(daemon,['--home',f.home]);expect(await event(first,'ready')).toMatchObject({cognitionEnabled:true})
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted');await until(()=>f.requests[0],first.log)
  await first.stop('SIGKILL')
  const next=f.start(daemon,['--home',f.home]);expect(await event(next,'ready')).toMatchObject({cognitionEnabled:true})
  const rpc=ownerRpc(display)
  const status=await rpc('assistantTimeline',{sessionId:'p7-root',limit:1}),attempt=status.unresolvedAttempts[0]
  expect(attempt).toBeDefined()
  await expect(rpc('routerControlPreview',{sessionId:'p7-root',kind:'resolve_unknown',batchId:attempt.batchId,attemptId:attempt.attemptId},true)).rejects.toThrow(/ops_ui_owner_required|access denied/u)
  let keys=0,loseAck=false
  const writes:{method:string;body:any}[]=[]
  const call:AssistantRecoveryCall=async(method,request)=>{
   const result=await rpc(method,request)
   if(method==='retryAssistant'||method==='resolveRouterAttempt'){writes.push({method,body:structuredClone(request)});if(loseAck){loseAck=false;throw Error('fixture_lost_ack_after_durable_queue')}}
   return result
  }
  const controls=new AssistantRecoveryRequests('p7-root',call,()=>true,()=> 'split-control-'+ ++keys)
  expect(await controls.reconcile(attempt)).toBe(false)
  await until(()=>f.rows("SELECT result_json FROM router_owner_actions WHERE kind='cognition_command_v1'").find(r=>JSON.parse(r.result_json).state==='settled'),next.log)
  expect(await controls.reconcile(attempt)).toBe(true)
  expect(f.requests).toHaveLength(1)
  expect(f.rows("SELECT state FROM router_model_charges")).toEqual([{state:'unknown'}])
  const original=f.rows("SELECT result_json FROM router_owner_actions WHERE kind='abandon_unknown'")[0].result_json
  next.child.kill('SIGSTOP')
  try{
   f.setMode('ready');loseAck=true
   await expect(controls.retry()).rejects.toThrow('fixture_lost_ack')
   expect(await controls.retry()).toBe(false)
   expect(writes.filter(w=>w.method==='retryAssistant')).toHaveLength(1)
  }finally{next.child.kill('SIGCONT')}
  await until(()=>f.rows("SELECT status,status_reason FROM tasks").find(r=>r.status==='waiting_user'&&r.status_reason==='acceptance_required'),next.log)
  expect(await controls.retry()).toBe(true)
  expect(keys).toBe(2)
  const retry=writes.find(w=>w.method==='retryAssistant')!.body
  expect(await rpc('retryAssistant',retry)).toMatchObject({state:'settled',outcome:'completed',duplicate:true})
  await expect(rpc('retryAssistant',{...retry,previewDigest:'b'.repeat(64)})).rejects.toThrow('request_key_conflict')
  expect(f.rows("SELECT result_json FROM router_owner_actions WHERE kind='abandon_unknown'")[0].result_json).toBe(original)
  expect(f.rows("SELECT state FROM router_model_charges WHERE state='unknown'")).toEqual([{state:'unknown'}])
  expect(f.requests).toHaveLength(4)
  await until(()=>f.rows("SELECT count(*) n FROM assistant_projection_outbox p WHERE NOT EXISTS(SELECT 1 FROM assistant_projection_deliveries x WHERE x.projection_id=p.projection_id AND x.display_session_id='p7-root' AND x.projected_at IS NOT NULL)")[0].n===0?true:undefined,display.log)
  const rootRead=f.start(probe,['p7-root','read']),rootState=await event(rootRead,'probe');expect(rootState.acquired).toBe(true);expect(rootState.types.filter((t:string)=>t==='plugin:cluskit/assistant-output').length).toBeGreaterThan(1);await rootRead.ended
  const count=f.requests.length;await delay(1100);expect(f.requests).toHaveLength(count)
  await display.stop();await next.stop();expect(next.child.exitCode,next.log()).toBe(0)
 }finally{await f.close()}
},45000)

it.each(['valid','rebound','changed-receipt'])('T11: real owner Typert parks one exact child and only the split daemon takes the resumed parent: %s',async drift=>{
 const f=await fixture('question')
 try{
  const owner=f.start(daemon,['--home',f.home]);expect(await event(owner,'ready')).toMatchObject({role:'daemon',cognitionEnabled:true})
  const display=f.start(ui,['--select-test-model']);expect(await event(display,'admitted')).toMatchObject({role:'ui',routerEnabled:false})
  const rpc=ownerRpc(display),sessionId='p7-root',denied=/ops_ui_owner_required|access denied/u
  const parent=await until(()=>f.rows("SELECT task_id FROM run_questions WHERE state='pending' AND "+drained)[0]?.task_id,owner.log)
  const [question]=await rpc('runtimeQuestions',{sessionId,taskId:parent})
  const settings=await rpc('runtimeSettings',{sessionId})
  await rpc('configureRuntime',{sessionId,requestKey:'one-slot',expectedRevision:settings.revision,modelSlots:1,maxResident:3,maxCalls:8,maxTokens:131072})
  expect(f.rows("SELECT state FROM run_assignments")).toEqual([{state:'ended'}])
  f.setMode('gate-worker')
  await rpc('admitAssistant',{sessionId,clientMessageId:'t11-child',content:'另建独立事项，只读整理一份独立的说明，交给我验收。'})
  const child=await until(()=>f.rows('SELECT task_id FROM run_assignments ORDER BY rowid DESC').find(a=>a.task_id!==parent)?.task_id,owner.log)
  const read=(taskId:string)=>rpc('runtimeTask',{sessionId,taskId})
  const [childRun]=(await read(child)).runs
  const target={sessionId,taskId:parent,questionId:question.questionId,dependsOnTaskId:child,expectedChildRunId:childRun.runId}
  const preview='previewRuntimeChildWait',park='parkRuntimeChildWait',candidate='runtimeChildReconfirmation',confirm='reconfirmRuntimeChildWait'
  const seed=await rpc(preview,target)
  expect(seed).toMatchObject({...target,expectedVersion:question.version,expectedRunId:question.runId,
   requiredContractHash:expect.stringMatching(/^[a-f0-9]{64}$/u),expectedFence:expect.any(Number)})
  await expect(rpc(preview,target,true)).rejects.toThrow(denied)
  await expect(rpc(preview,{...target,taskId:child})).rejects.toThrow()
  await expect(rpc(preview,{...target,expectedChildRunId:question.runId})).rejects.toThrow()
  await expect(rpc(preview,{...target,extra:true})).rejects.toThrow()
  expect(f.rows('SELECT * FROM run_dependencies')).toHaveLength(0)
  const request={...seed,requestKey:'explicit-child',answer:'等待指定版本的验收成果'}
  await expect(rpc(park,request,true)).rejects.toThrow(denied)
  for(const change of [{sessionId:'detached'},{expectedBindingRevision:seed.expectedBindingRevision+1},{expectedGeneration:seed.expectedGeneration+1},
   {expectedFence:seed.expectedFence+1},{requiredContractHash:'0'.repeat(64)},{taskId:child},{expectedChildRunId:question.runId},{bypass:true}]){
   await expect(rpc(park,{...request,...change})).rejects.toThrow()
  }
  expect(f.rows('SELECT * FROM run_dependencies')).toHaveLength(0)
  const {result:waiting,request:parked}=drift==='valid'
   ?await (await import('./fixtures/t11-child-panel.ts')).exerciseChildPanel(rpc,{sessionId,taskId:parent},seed,'park')
   :{result:await rpc(park,request),request}
  expect(waiting).toMatchObject({successorRunId:null,duplicate:false})
  await expect(rpc(park,parked)).resolves.toMatchObject({successorRunId:null,duplicate:true})
  await expect(rpc(park,{...parked,answer:'冲突'})).rejects.toThrow()
  const lookup={sessionId,taskId:parent}
  const control=(intent:string,expectedControlRevision:number)=>rpc('control',{...lookup,intent,expectedControlRevision,reason:'暂停后需要重新核对成果'})
  await control('pause',seed.expectedControlRevision)
  f.releaseWorker()
  await until(()=>f.rows("SELECT id FROM tasks WHERE status_reason='acceptance_required' AND "+drained).find(r=>r.id===child),owner.log)
  const childView=await read(child),[report]=childView.reports
  expect(report.kind).toBe('ready')
  await expect(rpc(candidate,lookup,true)).rejects.toThrow(denied)
  expect(await rpc(candidate,lookup)).toBeNull()
  const accept={sessionId,taskId:child,expectedRevision:childView.task.revision,expectedControlRevision:childView.task.controlRevision,
   reportId:report.reportId,requestKey:'t11-accept'}
  await expect(rpc('acceptRuntimeReport',accept)).resolves.toMatchObject({state:'completed',duplicate:false})
  expect(await rpc(candidate,lookup)).toBeNull()
  await control('run',seed.expectedControlRevision+1)
  const proof=await rpc(candidate,lookup)
  expect(proof).toMatchObject({taskId:parent,dependsOnTaskId:child,expectedControlRevision:seed.expectedControlRevision+2,
   reportId:report.reportId,expectedReportSha256:report.sha256})
  const resume={...proof,requestKey:'explicit-resume'}
  await expect(rpc(confirm,resume,true)).rejects.toThrow(denied)
  for(const change of [{sessionId:'detached'},{expectedBindingRevision:proof.expectedBindingRevision+1},{expectedGeneration:proof.expectedGeneration+1},
   {taskId:child},{reportId:'wrong'},{expectedReportSha256:'0'.repeat(64)},{expectedControlRevision:seed.expectedControlRevision},{bypass:true}]){
   await expect(rpc(confirm,{...resume,...change})).rejects.toThrow()
  }
  expect((await read(parent)).runs).toHaveLength(1)
  // No daemon online: an owner command may queue, never run a model in this UI.
  await owner.stop();expect(owner.child.exitCode,owner.log()).toBe(0)
  const calls=f.requests.length
  const {result,request:confirmed}=drift==='valid'
   ?await (await import('./fixtures/t11-child-panel.ts')).exerciseChildPanel(rpc,lookup,proof)
   :{result:await rpc(confirm,resume),request:resume}
  expect(result).toMatchObject({successorRunId:expect.any(String),duplicate:false})
  await expect(rpc(confirm,confirmed)).resolves.toEqual({...result,duplicate:true})
  await expect(rpc(confirm,{...resume,requestKey:'too-late'})).rejects.toThrow()
  expect(await rpc(candidate,lookup)).toBeNull()
  expect(f.rows("SELECT state FROM task_runs WHERE cause_kind='wait_group'")).toEqual([{state:'queued'}])
  expect(f.requests).toHaveLength(calls)
  await display.stop()
  if(drift!=='valid'){
   // Both real peers have exited. Simulate an offline binding change or corrupt
   // the test acceptance only; no positive path is ever seeded directly.
   const offline=openStore(f.home,()=>{})
   try{
    if(drift==='rebound')new AssistantIdentity(offline.db).rebind({sessionId,targetSessionId:'new-display',
     expectedRevision:proof.expectedBindingRevision,requestKey:'move-display',cutoff:0})
    else offline.db.writeTx(d=>d.prepare("UPDATE task_acceptances SET verified_output_sha256=? WHERE task_id=?").run('0'.repeat(64),child))
   }finally{offline.close()}
  }
  const next=f.start(daemon,['--home',f.home]);await event(next,'ready')
  if(drift!=='valid'){
   const state=await until(()=>f.rows("SELECT state FROM task_runs WHERE cause_kind='wait_group'").find(r=>r.state!=='queued'),next.log)
   expect(state.state).toBe('interrupted')
   expect(f.rows("SELECT id FROM tasks WHERE status='interrupted' AND status_reason='reconciliation_required'")).toEqual([{id:parent}])
   expect(f.rows("SELECT * FROM run_assignments JOIN task_runs USING(run_id) WHERE cause_kind='wait_group'")).toHaveLength(0)
   expect(f.requests).toHaveLength(calls)
   return
  }
  await until(()=>f.rows("SELECT id FROM tasks WHERE status_reason='acceptance_required' AND "+drained).find(r=>r.id===parent),next.log)
  expect(f.rows("SELECT run_id FROM task_runs WHERE cause_kind='wait_group'")).toEqual([{run_id:result.successorRunId}])
  expect(f.rows('SELECT required_report_id FROM run_dependencies')).toEqual([{required_report_id:report.reportId}])
  expect(f.requests).toHaveLength(calls+2)
  expect(f.rows("SELECT state FROM run_assignments WHERE state<>'ended'")).toHaveLength(0)
 }finally{f.releaseWorker();await f.close()}
},45000)


it('sends only this owner text on the guarded daemon; one open question is not a target',async()=>{
 const f=await fixture('question')
 try{
  const owner=f.start(daemon,['--home',f.home]);await event(owner,'ready')
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted')
  const rpc=ownerRpc(display),sessionId='p7-root'
  const pending=await until(()=>f.rows("SELECT task_id,question_id,version FROM run_questions WHERE state='pending' AND "+drained)[0],owner.log)
  const prior=f.requests.length
  f.setMode('answer')
  const input={sessionId,clientMessageId:'plain-owner',content:'说说 127.0.0.1 和 /tmp，举例解释停止任务。'}
  await rpc('admitAssistant',input)
  const reply=await until(()=>f.rows("SELECT content FROM assistant_projection_outbox WHERE kind='reply' AND content LIKE '127.0.0.1%'")[0],owner.log)
  expect(reply.content).toBe('127.0.0.1 是回环地址，/tmp 是临时目录。')
  await rpc('admitAssistant',input)
  const req=f.requests[prior]
  expect(req.model).toBe('p7-model')
  expect(req.messages).toHaveLength(1)
  expect(req.messages[0].role).toBe('user')
  const content=req.messages[0].content
  expect(typeof content==='string'?content:content.map((b:any)=>b.text).join('')).toBe(input.content)
  expect(req.tools.map((t:any)=>t.function.name)).toEqual(['assistant_router_propose'])
  expect(JSON.stringify(req)).not.toMatch(/inputId|taskId|pendingQuestions|materialIds|assistant_worker|离线原话调查|请确认所需成果/)
  expect(f.rows("SELECT state FROM router_model_charges ORDER BY rowid DESC LIMIT 1")).toEqual([{state:'known'}])
  expect(f.requests).toHaveLength(prior+1)
  f.setMode('bad-proposal')
  await rpc('admitAssistant',{sessionId,clientMessageId:'plain-unbound',content:'停一下'})
  await until(()=>f.rows("SELECT state FROM assistant_route_batches WHERE error IS NOT NULL ORDER BY rowid DESC")[0],owner.log)
  expect(f.requests).toHaveLength(prior+2)
  expect(f.rows("SELECT task_id,question_id,version FROM run_questions WHERE state='pending'")).toEqual([pending])
  expect(f.rows('SELECT id,control_intent FROM tasks')).toEqual([{id:pending.task_id,control_intent:'run'}])
  expect(f.rows("SELECT count(*) n FROM rsi_transport_proofs WHERE decision='armed'")[0].n).toBe(f.requests.length)
  const target=f.rows('SELECT revision,control_revision FROM tasks')[0]
  const bound={sessionId,questionId:pending.question_id,expectedVersion:pending.version,expectedRevision:target.revision,
   expectedControlRevision:target.control_revision,requestKey:'plain-followup',answer:'继续'}
  f.setMode('ready')
  await expect(rpc('answerRuntimeQuestion',{...bound,expectedVersion:bound.expectedVersion+1})).rejects.toThrow()
  expect(f.rows("SELECT task_id,question_id,version FROM run_questions WHERE state='pending'")).toEqual([pending])
  await rpc('answerRuntimeQuestion',bound)
  await until(()=>f.rows("SELECT id FROM tasks WHERE status_reason='acceptance_required' AND "+drained)[0],owner.log)
  expect(f.rows('SELECT question_id,state,answer FROM run_questions')).toEqual([{question_id:pending.question_id,state:'answered',answer:bound.answer}])
  expect(f.rows("SELECT task_id,cause_kind FROM task_runs ORDER BY rowid")).toEqual(['admission','wait_group'].map(cause_kind=>({task_id:pending.task_id,cause_kind})))
  expect(f.requests.slice(prior+2).every(req=>req.tools.some((t:any)=>t.function.name==='assistant_worker_context'))).toBe(true)
  const sent=f.requests.length
  await rpc('admitAssistant',{sessionId,clientMessageId:'plain-private',content:'{"password":"test-placeholder"}'})
  await until(()=>f.rows("SELECT i.state FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id) JOIN router_deferred_inputs d USING(input_id) WHERE t.event_id='plain-private' AND d.released_at IS NULL")[0],owner.log)
  expect(f.requests).toHaveLength(sent)
  f.setMode('answer')
  await rpc('admitAssistant',{sessionId,clientMessageId:'plain-next',content:'解释一下 /tmp'})
  await until(()=>f.rows("SELECT content FROM assistant_projection_outbox WHERE kind='reply' AND content LIKE '127.0.0.1%'")[1],owner.log)
  expect(f.requests).toHaveLength(sent+1)
  expect(JSON.stringify(f.requests.at(-1))).not.toContain('test-placeholder')
 }finally{await f.close()}
},45000)

it.each(['192.0.2.8','192.0.2.9、192.0.2.8'])('describes a plan reference as proposal-only on the actual split wire; only the model can nominate the original utterance %s',async targets=>{
 const f=await fixture('answer')
 try{
  const owner=f.start(daemon,['--home',f.home]);await event(owner,'ready')
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted')
  const rpc=ownerRpc(display),sessionId='p7-root'
  const replies=()=>f.rows("SELECT content FROM assistant_projection_outbox WHERE kind='reply' AND content LIKE '127.0.0.1%'")
  await until(()=>replies()[0],owner.log)
  const content='请按发现计划「已审核来源」第 1 版单次核对资产 '+targets
  const prior=f.requests.length
  // Even an exact reference cannot create a task when the adapter returns plain prose.
  await rpc('admitAssistant',{sessionId,clientMessageId:'plan-prose',content})
  await until(()=>replies()[1],owner.log)
  expect(f.requests).toHaveLength(prior+1)
  expect(f.rows('SELECT id FROM tasks')).toEqual([])
  const wire=f.requests[prior]
  expect(wire.messages.map((m:any)=>m.role)).toEqual(['user'])
  const text=wire.messages[0].content
  expect(typeof text==='string'?text:text.map((part:any)=>part.text).join('')).toBe(content)
  expect(wire.tools.map((t:any)=>t.function.name)).toEqual(['assistant_router_propose'])
  const proposal=wire.tools[0].function
  expect(proposal.description).toContain('发现计划')
  expect(proposal.description).toContain('待人工复核')
  expect(proposal.description).toContain('另行确认')
  expect(proposal.description).toContain('目标集合必须与该版计划完全一致')
  expect(proposal.description).not.toContain('192.0.2.8')
  expect(Object.keys(proposal.parameters.properties).sort()).toEqual(['benchmarkDraft','kind','quote','title'])
  f.setMode('question')
  await rpc('admitAssistant',{sessionId,clientMessageId:'plan-proposal',content})
  await until(()=>f.rows("SELECT id FROM tasks WHERE status='waiting_user' AND status_reason='input_required' AND "+drained)[0],owner.log)
  expect(f.rows("SELECT quote FROM assistant_intents WHERE kind='accept' AND state='committed'")).toEqual([{quote:content}])
  const prompt='请在任务详情核对发现计划的来源、版本和目标。发起扫描须另行确认。'
  expect(f.rows("SELECT state,prompt,options_json,answer FROM run_questions")).toEqual([{state:'pending',prompt,options_json:'[]',answer:null}])
  expect(f.rows("SELECT json_extract(body_json,'$.summary') summary FROM run_results WHERE kind='waiting'")).toEqual([{summary:'等待用户决定：'+prompt}])
  const audit=f.start(probe,[String(f.rows('SELECT execution_session_id FROM run_assignments')[0].execution_session_id),'read','check-fixture-question'])
  expect(await event(audit,'probe')).toMatchObject({acquired:true,originalQuestion:true})
  await audit.ended
  const worker=f.requests[prior+2]
  expect(JSON.stringify(worker.messages)).toContain('复核计划来源、版本和目标')
  expect(worker.tools.some((t:any)=>t.function.name==='assistant_worker_question')).toBe(true)
  expect(worker.tools.every((t:any)=>t.function.name.startsWith('assistant_worker_'))).toBe(true)
  for(const table of ['discovery_scan_leases','mcp_connection_calls','ops_operations'])expect(f.rows('SELECT 1 FROM '+table)).toEqual([])
 }finally{await f.close()}
},45000)

it('keeps unbound shorthand and mixed scope separate, without presenting a connection as a discovery plan',async()=>{
 const f=await fixture('answer')
 try{
  const owner=f.start(daemon,['--home',f.home]);await event(owner,'ready')
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted')
  const rpc=ownerRpc(display),sessionId='p7-root'
  const replies=()=>f.rows("SELECT content FROM assistant_projection_outbox WHERE kind='reply'")
  await until(()=>replies()[0],owner.log)
  const first=f.requests.length
  const texts=['看下这几个节点','只看两台，别修改','那只看第一台','看下 p4c5 有几张卡，再更新配置','先别查 p4c5 有几张卡','先取消，告诉我实际查过没有。','只查 p4c5，用 205，不动配置。']
  for(const [i,content] of texts.entries()){
   await rpc('admitAssistant',{sessionId,clientMessageId:'shorthand-'+i,content})
   await until(()=>replies()[i+1],owner.log)
   const req=f.requests[first+i]
   expect(req.messages).toHaveLength(1)
   const raw=req.messages[0].content
   expect(typeof raw==='string'?raw:raw.map((p:any)=>p.text).join('')).toBe(content)
   expect(req.tools.map((t:any)=>t.function.name)).toEqual(['assistant_router_propose'])
   const help=req.tools[0].function.description
   expect(help).toContain('追问')
   expect(help).toContain('简单请求最多两小段')
   expect(help).toContain('只读查询单个指定节点的 DCU 型号和卡数')
   expect(help).toContain('不复述后再要求确认')
   expect(help).toContain('不能把不同消息拼成新委托')
   expect(help).toContain('任务清单 → 引用续办')
   expect(help).toContain('不要让用户输入或粘贴任务 ID')
   expect(help).toContain('不要向用户展示内部字段、工具名')
   expect(help).toContain('没有回执就说无法确认')
   expect(help).not.toContain('发现计划')
  }
  expect(f.rows('SELECT id FROM tasks')).toEqual([])
  // An over-eager model can still propose a generic task. Its worker must
  // never be coached to treat the source alias as a saved plan version.
  f.setMode('question')
  const prior=f.requests.length
  await rpc('admitAssistant',{sessionId,clientMessageId:'alias-question',content:texts.at(-1)})
  await until(()=>f.rows("SELECT task_id FROM run_questions WHERE state='pending' AND "+drained)[0],owner.log)
  const prompt=JSON.stringify(f.requests[prior+1].messages)
  expect(f.rows("SELECT state,prompt,options_json FROM run_questions")).toEqual([{state:'pending',prompt:'请确认所需成果。',options_json:'["继续","等待"]'}])
  expect(prompt).toContain('询问缺少的查询项')
  expect(prompt).not.toMatch(/复核计划来源|单次复核一个资产|指定名称、版本的发现计划/)
  for(const table of ['discovery_scan_leases','mcp_connection_calls','ops_operations'])expect(f.rows('SELECT 1 FROM '+table)).toEqual([])
 }finally{await f.close()}
},45000)

it('explains the unsupported firmware read to the split model; no implicit DCU request, scan or credential collection',async()=>{
 const f=await fixture('answer')
 try{
  const owner=f.start(daemon,['--home',f.home]);await event(owner,'ready')
  const display=f.start(ui,['--select-test-model']);await event(display,'admitted')
  const rpc=ownerRpc(display),sessionId='p7-root'
  const replies=()=>f.rows("SELECT content FROM assistant_projection_outbox WHERE kind='reply'")
  await until(()=>replies()[0],owner.log)
  const first=f.requests.length
  const texts=['看看刚才那台机器的带外版本，不要升级。','只查 p4c5 的 BIOS 和 BMC 版本，用 205，不要改配置。','p4c5 有几张 DCU？']
  for(const [i,content] of texts.entries()){
   await rpc('admitAssistant',{sessionId,clientMessageId:'firmware-'+i,content})
   await until(()=>replies()[i+1],owner.log)
   const req=f.requests[first+i]
   expect(req.messages).toHaveLength(1)
   const raw=req.messages[0].content
   expect(typeof raw==='string'?raw:raw.map((p:any)=>p.text).join('')).toBe(content)
   expect(req.tools.map((t:any)=>t.function.name)).toEqual(['assistant_router_propose'])
   const hint=req.tools[0].function.description
   if(i<2){
    expect(hint).toContain('还不能直接读取带外固件版本')
    expect(hint).toContain('未明确节点时只追问是哪台')
    expect(hint).toContain('本次未查询')
    expect(hint).toContain('不猜地址、不索要密码')
   }else expect(hint).not.toContain('带外固件版本')
  }
  expect(f.requests).toHaveLength(first+texts.length)
  for(const table of ['tasks','discovery_scan_leases','mcp_connection_calls','ops_operations'])expect(f.rows('SELECT 1 FROM '+table)).toEqual([])
 }finally{await f.close()}
},45000)


it.each([
 ['native default',undefined,undefined,['.zstd'],true],
 ['none','none',undefined,[''],true],
 ['home overrides profile','none','zstd',['.zstd'],true],
 ['home resets to native default','none','default',['.zstd'],true],
 ['existing plaintext',undefined,undefined,[''],false],
 ['existing zstd','none',undefined,['.zstd'],false],
 ['mixed','none',undefined,['','.zstd'],false],
 ['unsupported mode','gzip',undefined,[],false],
 ['ambiguous duplicate','duplicate',undefined,[],false],
 ['nonstandard root','alternate',undefined,[],false],
] as const)('checks Web split persistence without altering history: %s',async(_,mode,override,files,enabled)=>{
 const f=await fixture()
 try{
  const profile=join(f.home,'profiles','cluskit-web','cordis.patch.yml'),root=join(f.home,'sessions')
  const [,provider]=JSON.parse(readFileSync(profile,'utf8'))
  const row=(compression:string)=>({id:'session-persistence-jsonl',config:{root,...compression==='default'?{}:{compression}}})
  const rows=mode==='duplicate'?[row('none'),row('zstd')]:mode==='alternate'?[{...row('none'),config:{root:join(f.home,'other')}}]:mode?[row(mode)]:[]
  writeFileSync(profile,JSON.stringify([...rows,provider]))
  if(override)writeFileSync(join(f.home,'cordis.patch.yml'),JSON.stringify([row(override)]),{mode:0o600})
  const dir=join(root,'project','historical')
  mkdirSync(dir,{recursive:true,mode:0o700})
  // These body-free sentinels check physical encoding only; never decode them.
  for(const suffix of files)writeFileSync(join(dir,'session.v4.jsonl'+suffix),'fixture-'+suffix,{mode:0o600})
  const snapshot=()=>readdirSync(dir).map(name=>[name,readFileSync(join(dir,name),'utf8')])
  const before=snapshot(),oldProfile=readFileSync(profile)
  const owner=f.start(daemon,['--home',f.home])
  expect(await event(owner,'ready')).toMatchObject({cognitionEnabled:enabled,cognitionReason:enabled?'cognition_enabled':
   files.length?'cognition_session_layout_mismatch':'cognition_session_layout_unsupported'})
  await owner.stop()
  expect(snapshot()).toEqual(before)
  expect(readFileSync(profile)).toEqual(oldProfile)
  expect(f.requests).toHaveLength(0)
 }finally{await f.close()}
},25000)
it('declines CLI-only overlays before split UI can admit work; independent daemon only accepts --home',async()=>{
 const f=await fixture()
 try{
  expect(()=>openRuntimeStore(f.home,'ui',()=>{},true)).toThrow('split_cognition_overlay_unsupported')
  const owner=f.start(daemon,['--home',f.home,'--patch','unsupported.yml'])
  await owner.ended
  expect(owner.child.exitCode).toBe(2)
  expect(f.requests).toHaveLength(0)
 }finally{await f.close()}
},15000)

it('gates only new Web split admissions on readiness, across a legacy heartbeat and manual recovery',async()=>{
 const f=await fixture('answer')
 try{
  const prior=f.start(daemon,['--home',f.home]);await event(prior,'ready')
  const display=f.start(ui,['--select-test-model']),first=await event(display,'admitted'),rpc=ownerRpc(display)
  await until(()=>f.rows("SELECT 1 FROM assistant_projection_outbox WHERE kind='reply'")[0],prior.log)
  const old={sessionId:'p7-root',clientMessageId:'p7-input',content:'只读取本事项原话并提交待验收报告，不访问设备。'}
  const draft={...old,clientMessageId:'manual-only',content:'解释一下 /tmp。'}
  const health=join(f.home,'cluskit','runtime-health.json')
  prior.child.kill('SIGSTOP')
  try{
   const sample=JSON.parse(readFileSync(health,'utf8'))
   expect(sample.webCognitionReady).toBe(true)
   delete sample.webCognitionReady
   writeFileSync(health,JSON.stringify(sample))
   await expect(rpc('admitAssistant',draft)).rejects.toThrow(/web-companion-version|Web 后台版本/u)
  }finally{prior.child.kill('SIGCONT')}
  await prior.stop()
  expect(await rpc('admitAssistant',old)).toMatchObject({admissionId:first.admissionId,duplicate:true})
  await expect(rpc('admitAssistant',draft)).rejects.toThrow(/companion-not-ready|后台未就绪/u)
  const next=f.start(daemon,['--home',f.home]);expect(await event(next,'ready')).toMatchObject({cognitionEnabled:true})
  expect(f.requests).toHaveLength(1)
  expect(f.rows('SELECT input_id FROM assistant_inputs WHERE parent_input_id IS NULL')).toHaveLength(1)
  const manual=await rpc('admitAssistant',draft)
  expect(manual.duplicate).toBe(false)
  expect(await rpc('admitAssistant',draft)).toMatchObject({admissionId:manual.admissionId,duplicate:true})
  await until(()=>f.rows("SELECT 1 FROM assistant_projection_outbox WHERE kind='reply'")[1],next.log)
  expect(f.requests).toHaveLength(2)
  expect(f.rows('SELECT input_id FROM assistant_inputs WHERE parent_input_id IS NULL')).toHaveLength(2)
  expect(f.rows('SELECT id FROM tasks')).toEqual([])
 }finally{await f.close()}
},35000)
