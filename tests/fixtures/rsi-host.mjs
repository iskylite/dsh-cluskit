import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {join} from 'node:path'
import * as OpsStore from '../../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../../packages/plugin-rsi-eval/dist/context-manifest.js'

const [phase,home]=process.argv.slice(2)
if(!['success','retry','revise','policy','overlay','cancel','ordinary','fork','crash','reopen','guard-history'].includes(phase)||!home||process.env.DSH_HOME!==home)
 throw Error('Expected the isolated real host fixture home')
const dshRequire=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const baseRequire=createRequire(dshRequire.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name,req=baseRequire)=>import(pathToFileURL(req.resolve(name)).href)
import {readFileSync} from 'node:fs'
const expectedPin=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).dependencies['@deepseek-ai/dsh']
const pin=dshRequire('./package.json').version
if(pin!==expectedPin)throw Error(`Unexpected fixture host ${pin} (expected ${expectedPin})`)
const {Context}=await load('@deepseek-ai/cordis',dshRequire)
const llm=await load('@deepseek-ai/dsh-llm')
const rsiRequire=createRequire(new URL('../../packages/plugin-rsi-eval/package.json',import.meta.url))
const {buildForkSeed}=await load('@deepseek-ai/dsh-session',rsiRequire)
const ctx=new Context(),provider='rsi-host-offline',model='rsi-worker-fixture'
const assistantId='m8-host-ops',sessionId=phase==='ordinary'?'m8-host-general':assistantId
const privateSection='cluskit-ops-context'
const requests=[],retryHooks=[],prepares=[],guardMessages=[]
const guardName='mcp__local__inspect'
let handle, taskId, forkReport
const forks=[]
const read=(q,...p)=>ctx.cluskitDb.readTx(d=>d.prepare(q).all(...p))
const print=(data)=>process.stdout.write('rsi-host: '+JSON.stringify({pid:process.pid,pin,...data})+'\n')
const user=(value)=>llm.createUserMessage({content:[{type:'text',text:value}],source:{kind:'user'}})
const hasRaw=(d)=>d?.source?.kind==='runtime-context'&&(d.source.sections??[]).some(x=>x.name===privateSection)
const agentOptions={provider,model,maxTokens:128}
class Adapter extends llm.LlmAdapter {
 async resolveModel(provider,model){
  return {provider,id:model,name:model,context:{contextWindow:128*1024},defaultMaxTokens:128}
 }
 async prepareCall(provider,model,signal){
  prepares.push({provider,model,activeSelections:read("SELECT count(*) n FROM rsi_context_selections WHERE state='selected'")[0].n})
  if(phase==='revise'&&prepares.length===1)ctx.cluskitDb.writeTx(d=>{
   if(d.prepare("UPDATE tasks SET revision=revision+1 WHERE id=?").run(taskId).changes!==1)throw Error('challenge must modify the existing task')
  })
  if(phase==='policy'&&prepares.length===1)ctx.cluskitDb.writeTx(d=>{
   if(d.prepare("UPDATE model_routing_policies SET revision=revision+1 WHERE policy_id='m8-host'").run().changes!==1)
     throw Error('challenge must modify the active policy')
  })
  if(phase==='overlay'&&prepares.length===1)ctx.cluskitDb.writeTx(d=>{
    d.prepare('INSERT INTO rsi_turn_inputs(session_id,turn,task_id,object_refs_json,material_ids_json,created_at) VALUES(?,1,?,?,?,?)')
      .run(sessionId,taskId,'["changed-overlay"]','[]',Date.now())
  })
  return super.prepareCall(provider,model,signal)
 }
 async *stream(o){
  const sections=o.messages.flatMap(m=>m.role==='user'&&m.source?.kind==='runtime-context'?(m.source.sections??[]):[])
  requests.push({provider:o.provider,model:o.model,sessionId:o.sessionId,maxTokens:o.maxTokens,
   sections:sections.filter(s=>s.name===privateSection).map(s=>s.text),tools:o.tools?.map(t=>t.name)??[],
   manifests:read("SELECT count(*) n FROM context_manifests WHERE session_id=?",sessionId)[0].n})
  if(phase==='guard-history'){
   guardMessages.push(o.messages.filter(m=>m.role==='tool').map(m=>({id:m.toolCallId,content:m.content})))
   if(requests.length===1){
    for(let index=0;index<4;index++){
     const id='native-guard-'+index,args=JSON.stringify({index})
     yield {type:'block-start',index,blockType:'tool-call'}
     yield {type:'tool-call-delta',index,id,name:guardName,argumentsDelta:args}
     yield {type:'block-end',index,block:{type:'tool-call',id,name:guardName,arguments:args}}
    }
    yield {type:'usage',usage:{inputTokens:10,outputTokens:8}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
    return
   }
  }
  if(phase==='reopen')throw Error('a restarted host must not send another adapter request')
  if(phase==='crash'){
    print({
      requests,
      attempts:read("SELECT state,reason,manifest_id,envelope_sha256 FROM rsi_wire_attempts ORDER BY rowid"),
      selections:read("SELECT state,reason,turn,step FROM rsi_context_selections ORDER BY rowid"),
      jsonlTypes:(await handle.agent.session.readEvents()).map(e=>e.type),
    })
    // The parent kills this live adapter only after the admitted row is
    // visible; no opportunity for generator finally to classify its outcome.
    await new Promise(()=>setInterval(()=>{},60_000))
  }
  if(phase==='retry'&&requests.length===1)throw llm.LlmError.fromFailure({message:'Offline controlled transient failure',code:'RATE_LIMIT'})
  if(phase==='cancel'){
   const aborted=new Promise(resolve=>{
    if(o.signal.aborted)resolve()
    else o.signal.addEventListener('abort',resolve,{once:true})
   })
   queueMicrotask(()=>handle.agent.cancel({kind:'user'},{keepInbox:true}))
   await aborted
   o.signal.throwIfAborted()
  }
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text:'离线真实宿主验证'}
  yield {type:'block-end',index:0,block:{type:'text',text:'离线真实宿主验证'}}
  yield {type:'usage',usage:{inputTokens:10,outputTokens:8}}
  yield {type:'finish',reason:{kind:'stop'}}
}
}

try{
 await ctx.plugin(llm.default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'M8 real host fixture'})
 await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(OpsStore)
 installManifest(ctx,join(home,'workspace','materials'),{fixtureRoutes:[provider]})
 ctx.llm.registerAdapter([provider],new Adapter())
 if(phase==='guard-history'){
  ctx.cluskitDb.writeTx(tx=>tx.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('g','local','stdio','{}','healthy',1,1)").run())
  ctx.tools.register({name:guardName,description:'local audited history test',parameters:{type:'object',properties:{index:{type:'integer'}},required:['index']},
   async execute({index},exec){
    const receipt='90909090-1111-4111-ab00-00000000000'+index,preview='measured '+index
    if(index!==3)ctx.cluskitDb.writeTx(tx=>tx.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at,public_name,native_call_id,error_code,error_detail) VALUES(?,'g','inspect',?,'{}',?,?,1,1,?,?,?,?)`).run(receipt,sessionId,preview,index===0?'error':'ok',guardName,exec.callId,index===0?'ssh_transport_failed:ECONNRESET':null,index===0?'SSH 连接中断，请重试。':null))
    if(index===0||index===3)throw Error('do-not-export-raw-'+index+' (call '+receipt+')')
    return {preview,receipt}
   },
   output:{schema:{type:'object',properties:{preview:{type:'string'},receipt:{type:'string'}},required:['preview','receipt']},
    render(_args,value){return [{type:'text',text:value.preview}]},
    presentationMeta(_args,value){return {kind:'cluskit-mcp-receipt',callId:value.receipt,connectionRevision:1,authorizationEpoch:1,definitionDigest:'a'.repeat(64)}}}
  })
 }
 ctx.on('agent/request-error',async({agent,turn,step,failure},next)=>{
  retryHooks.push({sessionId:agent.id,turn,step,code:failure.code})
  if(phase==='retry'&&requests.length===1&&failure.code==='RATE_LIMIT')return {kind:'retry'}
  return next()
 })
 if(phase==='reopen'){
  taskId=read('SELECT id FROM tasks WHERE session_id=?',sessionId)[0]?.id
  if(!taskId)throw Error('prior proven receipt fixture was not persisted')
  handle=await ctx.agents.resume({resumeSessionId:sessionId,agentOptions})
 }else{
 ctx.cluskitDb.writeTx(d=>{
  d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(assistantId)
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,worker_model_ref,is_active_assistant,updated_at) VALUES('m8-host','Offline host fixture','single_model',?,1,?)").run(provider+'/'+model,Date.now())
 })
 handle=await ctx.agents.create({sessionId,agentOptions})
 if(phase!=='ordinary'){
  taskId=ctx.cluskitDb.tasks.createTask(sessionId,'Do a test-receipt bound action')
  ctx.cluskitDb.tasks.bindTurn(taskId,1,1)
 }
 handle.agent.followup(user('M8 run on offline fixture only'))
 }
 await handle.agent.whenIdle()
 let events, facts
 for(let n=0;n<100;n++){
  events=await handle.agent.session.readEvents()
  facts=read("SELECT seq,event_type FROM task_turn_facts WHERE session_id=? AND event_type='turn/end'",sessionId)
  if(events.some(e=>e.type==='turn/end')&&(phase==='ordinary'||facts.length))break
  await delay(10)
 }
 if(phase==='fork'){
  const source=handle.agent.session
  const original=events.find(e=>e.type==='user/message'&&hasRaw(e.data))
  if(!original)throw Error('real source produced no private context')
  const opaque='summary without raw context marker'
  source.append('user/message',llm.createUserMessage({
    content:[{type:'text',text:opaque}],source:{kind:'compact-checkpoint',compactionId:'m8-fork-cut'},
  }),{surfaceOp:{op:'replace',startSeq:original.seq,endSeq:original.seq},sourceEventSeqs:[original.seq]})
  async function fork(parent,id){
   const events=await parent.readEvents(),cut=events.at(-1).seq,count=cut+1
   const h=await ctx.agents.create({sessionId:id,agentOptions,meta:{isSeeded:true},
     seed:buildForkSeed(events,cut),inheritedEventCount:count,parentSource:{sessionId:parent.id,endSeq:count}})
   forks.push(h)
   return h
  }
  const first=await fork(source,'m8-ordinary-child'),nested=await fork(first.agent.session,'m8-ordinary-grandchild')
  const subject=nested.agent.session,surface=subject.deriveMessages(),inherited=await subject.readEvents(0,subject.inheritedEventCount)
  const parentMetadata=[first.agent.session.header.parentSession??null,subject.header.parentSession??null]
  let auxiliaryBlocked=null
  try{
   for await(const chunk of ctx.llm.stream({sessionId:subject.id,provider,model,maxTokens:128,messages:surface,signal:new AbortController().signal})){
    if(chunk.type==='finish'&&chunk.reason.kind==='error')auxiliaryBlocked=chunk.reason.failure.message
   }
  }catch(e){auxiliaryBlocked=e instanceof Error?e.message:String(e)}
  nested.agent.followup(user('ordinary nested branch should never reach adapter'))
  await nested.agent.whenIdle()
  const own=(await subject.readEvents(subject.inheritedEventCount)).filter(e=>e.type==='turn/end')
  forkReport={parentMetadata,seeded:subject.header.isSeeded,inheritedCount:subject.inheritedEventCount,
    originalPreserved:inherited.some(e=>e.type==='user/message'&&hasRaw(e.data)),
    outgoingRaw:surface.some(hasRaw),opaqueVisible:JSON.stringify(surface).includes(opaque),auxiliaryBlocked,
    ownEndings:own.map(e=>e.data),ownManifests:read('SELECT manifest_id FROM context_manifests WHERE session_id=?',subject.id)}
 }
 const selections=read('SELECT turn,step,task_revision,control_revision,state,reason FROM rsi_context_selections WHERE session_id=? ORDER BY rowid',sessionId)
 const attempts=read(`SELECT w.ordinal,w.state,w.reason,w.manifest_id,w.provider,w.model,w.bytes,w.estimated_tokens,w.output_reservation,w.envelope_sha256
  FROM rsi_wire_attempts w JOIN rsi_context_selections s ON s.selection_id=w.selection_id WHERE s.session_id=? ORDER BY s.rowid,w.ordinal`,sessionId)
 const manifests=read('SELECT task_revision,task_control_revision,total_bytes AS encoded_bytes,estimated_tokens FROM context_manifests WHERE session_id=? ORDER BY rowid',sessionId)
 const endings=events.filter(e=>e.type==='turn/end').map(e=>({seq:e.seq,...e.data}))
 const turns=read('SELECT turn,state,outcome FROM task_turns WHERE session_id=? ORDER BY turn',sessionId)
 print({taskId,requests,prepares,retryHooks,selections,attempts,manifests,endings,jsonlTypes:events.map(e=>e.type),facts,turns,forkReport,guardMessages,guardOriginals:events.filter(e=>e.type==='tool/result'&&e.surfaceOp==='append').map(e=>e.data.message.content)})
}finally{
 for(const fork of forks.reverse())await fork.dispose()
 await handle?.dispose()
 await ctx.fiber.dispose()
}
