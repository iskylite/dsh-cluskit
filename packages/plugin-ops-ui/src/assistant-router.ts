import {join} from 'node:path'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {types} from 'node:util'
import type {Context} from '@deepseek-ai/cordis'
import type {Agent,AgentHandle} from '@deepseek-ai/dsh-agent'
import {MessageId,type UserMessage} from '@deepseek-ai/dsh-llm'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {SessionId} from '@deepseek-ai/dsh-session'
import {BasicCompactionEngine} from '@deepseek-ai/dsh-compaction-basic'
import {RouterContext,validateAssistantFragments,assistantObjectScopeSql,type AssistantDecision,type AssistantInput,type RouterEpochRef,type RouterBatchRef,type RouterCheckpoint} from '@cluskit/plugin-ops-store'
import {z} from 'zod'
import {acceptBenchmarkDraftIn,type BenchmarkDraftPort} from './benchmark-draft.ts'
import {beginRouterPolicyIn,decodeRoute,policyState} from './policy.ts'
import {internalSessionMeta} from './internal-sessions.ts'

const key=z.string().min(1).max(250)
const intentSchema=z.object({benchmarkDraft:z.literal(true).optional(),kind:z.enum(['accept','attach','query','control','revise','clarify','ignore','unavailable']),quote:z.string().min(1).max(48*1024),
 span:z.object({start:z.number().int().nonnegative(),end:z.number().int().positive()}).strict().optional(),title:z.string().min(1).max(512).optional(),reply:z.string().min(1).max(16384).optional(),
 taskId:key.optional(),expectedRevision:z.number().int().positive().optional(),expectedControlRevision:z.number().int().positive().optional(),materialIds:z.array(key).max(4).optional(),querySnapshotId:key.optional(),
 controlIntent:z.enum(['run','pause','stop']).optional(),requirements:z.string().min(1).max(48*1024).optional()}).strict()
const proposalSchema=z.object({decisions:z.array(z.object({inputId:key,intents:z.array(intentSchema).min(1).max(16)}).strict()).min(1).max(16)}).strict()
const searchSchema=z.object({query:z.string().min(1).max(1024),cursor:key.optional(),limit:z.number().int().min(1).max(16).optional()}).strict()
const readSchema=z.object({ref:z.object({kind:z.enum(['task','contract','report','question','trigger','thread','operation','object','projection','checkpoint']),id:key,taskId:key.optional(),depth:z.number().int().min(0).max(4).optional(),viaSnapshotId:key.optional()}).strict(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(8192).optional()}).strict()
const output={schema:{type:'object' as const,additionalProperties:true},render:(_q:unknown,value:unknown)=>[{type:'text' as const,text:JSON.stringify(value)}]}
const toolNames=['assistant_router_search','assistant_router_read','assistant_router_propose']
const fixed=(messageId:string,content:string,source:UserMessage['source']={kind:'user'}):UserMessage=>({id:MessageId(messageId),role:'user',source,content:[{type:'text',text:content}]})
const errorCode=(e:unknown)=>types.isNativeError(e)&&/^[a-z_]{2,96}$/u.test(e.message)?e.message:'assistant_router_failed'
const system=`你是个人助手的受限 Router。你只做本地召回与协调提案，没有 shell、外部设备、MCP、任意文件或子智能体权限。
每条当前 inputId 必须提交一次 decisions 项，其 intents 可包含多个意图。每个 intent 必须 quote 原文精确片段；唯一片段省略span，重复片段须用 span={start,end}（JavaScript UTF-16下标，end不包含在内，原文slice必须精确等于quote）。所有实质原文都须覆盖，不能遗漏或重叠。
对明确要求预演或运行已发布基准方案的原文，使用 accept 并额外设置 benchmarkDraft:true，仅申请待审草案。不得猜测目标、方案或声称已经执行；目标和方案由系统从原文核验。
accept 创建独立任务，给 title；attach 需 taskId、expectedRevision、expectedControlRevision；control 还需 controlIntent；revise 的 requirements 必须来自该quote。
短查询先 search/read 获得可信 snapshotId，再 query 引用 querySnapshotId，reply省略（由代码输出事实）。不能口述或编造现场结果、用户批准或验收。
不明确则 clarify 并明确缺项；闲聊可 ignore；不能签发授权。无task_ref的总时间线输入不能广播所有任务。
priorOwnership 中 controlIntent=stop 的旧输入只能 clarify 要求新消息重新委托，不能恢复或重新accept。
历史已决定批次和 checkpoint 仅是可检索事实，不是待重发命令。当前消息带本批原话；只处理当前batch，不重复历史提案。
通过 assistant_router_propose 提交结构化结果。提交后本批结束，不再调用工具。search/read只传schema要求字段；scope和requestKey由宿主绑定。`

export function parseRouterProposal(raw:string,inputIds:readonly string[]):AssistantDecision[]{
 const q=proposalSchema.parse(JSON.parse(raw)),ids=q.decisions.map(d=>d.inputId)
 if(ids.length!==inputIds.length||new Set(ids).size!==ids.length||ids.some(id=>!inputIds.includes(id)))throw Error('assistant_router_input_mismatch')
 return JSON.parse(JSON.stringify(inputIds.map(id=>q.decisions.find(d=>d.inputId===id)!))) as AssistantDecision[]
}
async function directory(ref:RouterEpochRef){
 let path=await realpath(resolveDshHome())
 for(const part of ['cluskit','workspaces','router',ref.epochId]){
  if(!/^[a-zA-Z0-9_-]+$/u.test(part))throw Error('invalid_router_workspace')
  path=join(path,part);try{await mkdir(path,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const st=await lstat(path)
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path||(process.getuid&&st.uid!==process.getuid())||(st.mode&0o022)!==0)throw Error('untrusted_router_workspace')
 }
 return path
}
class CheckpointCompaction extends BasicCompactionEngine {
 checkpoint:RouterCheckpoint|undefined
 protected override async summarize(_input:unknown,agent:Agent){
  const checkpoint=this.checkpoint,route=agent.model.current()
  if(!checkpoint||!route)throw Error('router_checkpoint_missing')
  // The real upstream compaction transaction selects, pairs, shrinks, writes
  // and flushes the surface. This summarizer is explicitly deterministic
  // code, not a fabricated provider call or a model-authored summary.
  return {summary:[{type:'text' as const,text:checkpoint.body}],provider:route.provider,model:route.model}
 }
}
interface Resident {ref:RouterEpochRef;handle:AgentHandle;batch?:RouterBatchRef;proposal?:string;staleProposal?:boolean;rotation?:string;compaction?:CheckpointCompaction;persistenceFailed?:boolean}

export function installAssistantRouter(ctx:Context,options:{project:(sessionId:string)=>Promise<void>;benchmarkDraftPort?:BenchmarkDraftPort}){
 const store=ctx.cluskitDb,router=store.router,inbox=store.assistantInbox,queries=new RouterContext(store)
 const intake=(d:Parameters<typeof acceptBenchmarkDraftIn>[1],q:Parameters<typeof acceptBenchmarkDraftIn>[2])=>{
  const revisions=options.benchmarkDraftPort??ctx.get('cluskitOps')?.revisions
  if(!revisions)throw Error('benchmark_action_domain_unavailable')
  return acceptBenchmarkDraftIn(revisions,d,q)
 }
 const eligible=Boolean(router&&inbox&&(store.controlPlane?.role==='embedded'||store.controlPlane?.role==='daemon')&&ctx.get('rsiEval')?.manifest.registerRouter)
 let closed=false,resident:Resident|undefined,selected:string|undefined,running:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined
 let rerun=false,retry=false
 const idleWaiters=new Set<()=>void>()
 const stop=new AbortController()
 const current=(item:Resident)=>{if(closed||!router||resident!==item||!item.batch)throw Error('stale_router_batch');router.assertCurrent(item.ref,item.batch.batchId);return item.batch}
 const scope=(batch:RouterBatchRef)=>({sessionId:batch.sourceSessionId,epochId:batch.epochId,batchId:batch.batchId})
 async function reconcile(item:Resident){
  if(!router)return
  const batch=current(item),session=item.handle.agent.session
  if(!await ctx.sessions.flush(session))throw Error('router_session_not_persisted')
  router.assertCurrent(item.ref,batch.batchId)
  let delivered:number|undefined,included:number|undefined,turn=0
  for(const e of await session.readEvents()){
   if(e.type==='turn/start')turn=e.data.turn
   if(e.type==='agent/inbox/spliced'&&e.data.inserted.some(m=>m.id===batch.messageId))delivered??=Number(e.seq)
   if(e.type==='user/message'&&e.data.id===batch.messageId){delivered??=Number(e.seq);included=turn}
  }
  if(delivered!==undefined)router.markDelivered(batch,delivered)
  if(included!==undefined)router.markIncluded(batch,included)
 }
 async function closeResident(){const old=resident;resident=undefined;await old?.handle.dispose()}
 async function ensure(ref:RouterEpochRef){
  if(resident?.ref.epochId===ref.epochId)return resident
  await closeResident()
  if(!router)throw Error('router_runtime_unavailable')
  const model=decodeRoute(ref.modelRef);if(!model)throw Error('router_model_not_selected')
  const cwd=await directory(ref)
  let item:Resident|undefined
  const setup=async(agentCtx:Context,agent:Agent)=>{
   router.assertEpoch(ref)
   const manifest=ctx.get('rsiEval')!.manifest
   agentCtx.effect(()=>manifest.registerRouter(agent,ref,{beforeWire:async()=>{if(!item)throw Error('router_identity_missing');await reconcile(item)},onRotationNeeded:reason=>{if(item)item.rotation=reason}}))
   agentCtx.tools.restrict({allow:[]})
   agentCtx.tools.guard(exec=>{if(!item||exec.agent!==agent||!toolNames.includes(exec.name)||!item.batch)return 'router_tool_scope_denied';if(exec.name!==toolNames[2])current(item)})
   agentCtx.systemPrompt.section({name:'cluskit-router',order:20,text:system})
   agentCtx.on('agent/pre-step',async(frame,next)=>{
    if(!item||frame.agent!==agent||item.proposal||item.rotation||item.persistenceFailed||frame.step>8)return {kind:'reject'}
    current(item);await reconcile(item);return next()
   })
   // A Router model failure never transparently replays an indeterminate call.
   agentCtx.on('agent/request-error',async()=>undefined,{prepend:true})
   agentCtx.tools.register({name:toolNames[0]!,description:'按明确ID或关键词召回本助手任务和当前版本；返回持久snapshotId及可继续读取的ref。',parameters:{type:'object',properties:{query:{type:'string'},cursor:{type:'string'},limit:{type:'integer',minimum:1,maximum:16}},required:['query'],additionalProperties:false},output,
    async execute(raw,exec){if(!item)throw Error('router_identity_missing');const batch=current(item),q=searchSchema.parse(raw);return queries.search(scope(batch),{requestKey:batch.attemptId+':'+exec.callId,query:q.query,...q.cursor===undefined?{}:{cursor:q.cursor},...q.limit===undefined?{}:{limit:q.limit}})}})
   agentCtx.tools.register({name:toolNames[1]!,description:'读取search返回的ref/links，最多8KiB，返回可信snapshotId、精确版本与后续引用。',parameters:{type:'object',properties:{ref:{type:'object',properties:{kind:{type:'string'},id:{type:'string'},taskId:{type:'string'},depth:{type:'integer'},viaSnapshotId:{type:'string'}},required:['kind','id'],additionalProperties:false},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:8192}},required:['ref'],additionalProperties:false},output,
    async execute(raw,exec){if(!item)throw Error('router_identity_missing');const batch=current(item),q=readSchema.parse(raw);return queries.read(scope(batch),{requestKey:batch.attemptId+':'+exec.callId,ref:{kind:q.ref.kind,id:q.ref.id,...q.ref.taskId===undefined?{}:{taskId:q.ref.taskId},...q.ref.depth===undefined?{}:{depth:q.ref.depth},...q.ref.viaSnapshotId===undefined?{}:{viaSnapshotId:q.ref.viaSnapshotId}},...q.offset===undefined?{}:{offset:q.offset},...q.limit===undefined?{}:{limit:q.limit}})}})
   agentCtx.tools.register({name:toolNames[2]!,description:'提交本批所有原话片段的逐意图提案；先持久保存结果，运行时校验后才应用。query必须引用刚召回的可信snapshotId。',parameters:{type:'object',properties:{decisions:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{inputId:{type:'string'},intents:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{benchmarkDraft:{type:'boolean',const:true},kind:{type:'string',enum:['accept','attach','query','control','revise','clarify','ignore','unavailable']},quote:{type:'string'},span:{type:'object',properties:{start:{type:'integer'},end:{type:'integer'}},required:['start','end'],additionalProperties:false},title:{type:'string'},reply:{type:'string'},taskId:{type:'string'},expectedRevision:{type:'integer'},expectedControlRevision:{type:'integer'},materialIds:{type:'array',items:{type:'string'}},querySnapshotId:{type:'string'},controlIntent:{type:'string',enum:['run','pause','stop']},requirements:{type:'string'}},required:['kind','quote'],additionalProperties:false}}},required:['inputId','intents'],additionalProperties:false}}},required:['decisions'],additionalProperties:false},output,
    async execute(raw,exec){
     if(!item?.batch)throw Error('router_identity_missing')
     const batch=item.batch
     // The provider-authored assistant/tool-call must reach the native log
     // before any proposal can become authoritative, including bad attempts.
     if(!await ctx.sessions.flush(agent.session)){item.persistenceFailed=true;throw Error('router_session_not_persisted')}
     const events=await agent.session.readEvents(),call=events.findLast(e=>e.type==='tool/call'&&e.data.callId===exec.callId&&e.data.name===toolNames[2])
     if(call?.type!=='tool/call'||!events.some(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='tool-call'&&b.id===exec.callId))){item.persistenceFailed=true;throw Error('router_proposal_call_not_persisted')}
     const text=call.data.arguments
     if(JSON.stringify(JSON.parse(text))!==JSON.stringify(raw))throw Error('router_proposal_call_mismatch')
     // Batch members are frozen and therefore absent from pending(). Read
     // their immutable manifest rather than reclassifying any later input.
     const manifest=JSON.parse(batch.content) as {inputs?:{inputId:string;content:string}[];frozenBatch?:{inputs:{inputId:string;content:string}[]}}
     const originals=manifest.frozenBatch?.inputs??manifest.inputs??[]
     const decisions=parseRouterProposal(text,originals.map(i=>i.inputId))
     for(const decision of decisions){
      const original=originals.find(i=>i.inputId===decision.inputId)!
      if(!decision.intents)throw Error('invalid_assistant_decision')
      validateAssistantFragments(original.content,decision.intents)
     }
     const receipt=router.storeProposal(batch,text);item.proposal=text;item.staleProposal=receipt?.stale??false
     return {stored:true,stale:item.staleProposal,batchId:batch.batchId}
    }})
   // Optional real public DSH compaction implementation; auto policy is off,
   // so only an explicit, checkpointed boundary can rewrite this history.
   if(agentCtx.get('tokenMeter')){
    await agentCtx.plugin(CheckpointCompaction,{auto:false,retainTokens:0})
   }
   return {commit(){router.assertEpoch(ref)}}
  }
  let exists=false
  try{const read=await ctx.sessionPersistence.open(SessionId(ref.executionSessionId),'read');await read.close();exists=true}catch(e){if(!types.isNativeError(e)||e.name!=='SessionPersistenceNotFoundError')throw e}
  const config={agentOptions:{...model,maxTokens:4096},setup}
  const handle=exists?await ctx.agents.resume({resumeSessionId:SessionId(ref.executionSessionId),...config}):await ctx.agents.create({sessionId:SessionId(ref.executionSessionId),meta:internalSessionMeta(store,ref.executionSessionId,cwd),...config})
  item={ref,handle};resident=item
  const compaction=handle.agent.ctx.get('compaction')
  if(compaction instanceof CheckpointCompaction)item.compaction=compaction
  return item
 }
 async function boundary(ref:RouterEpochRef){
  if(!router)return ref
  const item=await ensure(ref),pressure=router.shouldRotate(ref)
  if(!pressure.needed)return ref
  if(pressure.reason==='history_limit'&&item.compaction){
   const checkpoint=router.checkpointEpoch(ref,{reason:'native_compaction',historyBytes:pressure.historyBytes})
   item.compaction.checkpoint=checkpoint
   try{
    const result=await item.compaction.compactNow(item.handle.agent,stop.signal)
    if(result){
     const event=(await item.handle.agent.session.readEvents()).findLast(e=>e.type==='user/message'&&e.data.source.kind==='compact-checkpoint')
     if(event?.type==='user/message'){
      const content=event.data.content.map(b=>b.type==='text'?b.text:'').join('')
      router.authorizeCheckpoint(ref,{checkpointId:checkpoint.checkpointId,messageId:event.data.id,content,source:event.data.source})
      if(Buffer.byteLength(JSON.stringify(item.handle.agent.session.deriveMessages()))<32*1024)return ref
     }
    }
   }catch{/* Hard rotation preserves the checkpoint if native pairing/shrink cannot reduce safely. */}
  }
  const rotated=router.rotateEpoch(ref,{reason:pressure.reason,historyBytes:pressure.historyBytes});await closeResident();return rotated.epoch
 }
 function fallback(inputs:AssistantInput[],kind:'unavailable'|'clarify',reply:string):AssistantDecision[]{
  return inputs.map(x=>({inputId:x.inputId,kind,reply}))
 }
 async function apply(batch:RouterBatchRef,raw:string,inputs:AssistantInput[]){
  if(!router||!inbox)return
  try{
   const result=inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:parseRouterProposal(raw,inputs.map(i=>i.inputId))},intake)
   if(result.results.some(r=>r.kind==='unavailable'))router.deferBatch(batch,'proposal_unavailable')
  }
  catch{router.deferBatch(batch,'proposal_validation_failed');inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'unavailable','协调提案未通过原文、版本或权限校验，原文已保存，可明确重试。')})}
  router.markApplied(batch)
 }
 function replayStored(sessionId:string){
  if(!router||!inbox)return
  for(const result of inbox.routeResults(sessionId)){
   if(result.error==='router_dispatch_reconciled')continue
   const row=store.readTx(tx=>tx.prepare(`SELECT e.execution_session_id,eb.message_id,eb.content FROM router_epoch_batches eb
    JOIN router_epochs e ON e.epoch_id=eb.epoch_id WHERE eb.batch_id=? AND ${assistantObjectScopeSql('router','e.epoch_id')} ORDER BY eb.rowid DESC LIMIT 1`).get(result.batchId,sessionId))
   let deferCode:string|undefined
   try{
    if(result.error)throw Error('router_stored_failure')
    const q=JSON.parse(result.rawText) as {decisions:AssistantDecision[]}
    const applied=inbox.commit({sessionId,requestKey:result.requestKey,decisions:q.decisions},intake)
    if(applied.results.some(r=>r.kind==='unavailable'))deferCode='stored_proposal_unavailable'
   }catch{
    inbox.commit({sessionId,requestKey:result.requestKey,decisions:result.inputIds.map(inputId=>({inputId,kind:'unavailable',reply:'先前协调结果未通过当前版本校验，原结果已保存，请明确重试。'}))})
    deferCode='stored_proposal_validation_failed'
   }
   // Both current epochs and legacy independent attempts can recover here.
   // Defer exact pending descendants before the pump examines the queue.
   if(deferCode)router.deferInputIds({sourceSessionId:sessionId,batchId:result.batchId,inputIds:result.inputIds,code:deferCode})
   if(row){
    const ref=router.identity(String(row.execution_session_id))
    if(ref)router.markApplied({...ref,batchId:result.batchId,attemptId:result.attemptId,requestKey:result.requestKey,messageId:String(row.message_id),content:String(row.content)})
   }
  }
 }
 async function execute(batch:RouterBatchRef,inputs:AssistantInput[]){
  if(!router||!inbox)return
  for(let rotation=0;rotation<2;rotation++){
   router.attachOverview(batch)
   const item=await ensure(batch);item.batch=batch;delete item.proposal;delete item.rotation;delete item.staleProposal;delete item.persistenceFailed
   const agent=item.handle.agent,known=new Set((await agent.session.readEvents()).filter(e=>e.type==='user/message').map(e=>e.data.id))
   for(const c of router.context(item.ref).carriers)if(!known.has(MessageId(c.messageId))&&!agent.inbox.nextStep.some(m=>m.id===c.messageId))agent.send(fixed(c.messageId,c.content,c.source as UserMessage['source']),'next-step',false)
   const queued=[...agent.inbox.nextTurn,...agent.inbox.nextStep].some(m=>m.id===batch.messageId)
   if(queued)agent.inbox.remove(MessageId(batch.messageId))
   agent.followup(fixed(batch.messageId,batch.content))
   const timeout=setTimeout(()=>agent.cancel({kind:'user'},{keepInbox:true}),90_000);timeout.unref()
   try{await agent.whenIdle();if(!await ctx.sessions.flush(agent.session))throw Error('router_session_not_persisted');await ctx.get('rsiEval')!.manifest.reconcileRouterUsage(agent)}
   finally{clearTimeout(timeout)}
   if(item.proposal){
    if(item.staleProposal){router.failBatch(batch,{code:'stale_router_proposal',indeterminate:true});await closeResident();return}
    await apply(batch,item.proposal,inputs);delete item.batch;await options.project(batch.sourceSessionId).catch(()=>{});return
   }
   if(item.rotation){
    const next=router.rotateEpoch(item.ref,{reason:item.rotation,historyBytes:Buffer.byteLength(JSON.stringify(agent.session.deriveMessages()))})
    await closeResident()
    if(next.batch){batch=next.batch;continue}
   }
   let stale=false;try{router.assertEpoch(item.ref)}catch{stale=true}
   const unknown=stale||store.readTx(tx=>Number(tx.prepare("SELECT count(*) n FROM router_model_charges WHERE batch_id=? AND state IN ('reserved','unknown')").get(batch.batchId)?.n??0)>0)
   router.failBatch(batch,{code:item.rotation??'router_no_valid_proposal',indeterminate:unknown})
   if(!unknown){inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'unavailable','协调判断没有产生有效提案，原文已保存，请明确重试。')});router.markApplied(batch)}
   if(unknown)await closeResident();else delete item.batch
   await options.project(batch.sourceSessionId).catch(()=>{});return
  }
  router.failBatch(batch,{code:'router_input_budget',indeterminate:false})
  inbox.commit({sessionId:batch.sourceSessionId,requestKey:batch.requestKey,decisions:fallback(inputs,'clarify','原文已保存，完整协调上下文超出模型上限，请拆分委托后重新提交。')});router.markApplied(batch)
 }
 async function pump(sessionId:string){
  if(!eligible||closed||!router||!inbox)return
  router.consumeControls()
  replayStored(sessionId)
  if(retry){router.clearDeferred(sessionId);retry=false}
  const inputs=inbox.pendingForRouter(sessionId,16)
  if(!inputs.length)return
  const policy=store.readTx(tx=>policyState(tx)),modelRef=policy.effectiveNext.mode==='single_model'?policy.effectiveNext.worker:policy.effectiveNext.router
  if(policy.effectiveNext.mode==='deterministic_only'||!modelRef)return
  let epoch=router.ensureEpoch({sourceSessionId:sessionId,modelRef,policyRevision:policy.revision})
  epoch=await boundary(epoch)
  // The full, serialized current batch is preserved. Individually oversized
  // input is clarified, never silently removed or allowed to starve the queue.
  const batch:AssistantInput[]=[]
  const manifest=(items:AssistantInput[])=>({inputs:items.map(i=>({inputId:i.inputId,content:i.content,materialIds:i.materialIds,priorOwnership:i.priorOwnership,
   ...i.parentInputId?{parentInputId:i.parentInputId}:{},...i.intentId?{intentId:i.intentId}:{},...i.originSpan?{originSpan:i.originSpan}:{}}))})
  for(const input of inputs){
   if(Buffer.byteLength(JSON.stringify({system,messages:[manifest([input])]}))>48*1024){
    inbox.commit({sessionId,requestKey:'router-input-budget:'+input.inputId,decisions:fallback([input],'clarify','原文已保存，这条消息超过协调处理上限，请拆成几条较小的消息后重新提交。')});continue
   }
   if(Buffer.byteLength(JSON.stringify({system,messages:[manifest([...batch,input])]}))>48*1024)break
   batch.push(input)
  }
  if(batch.length){
   const ref=router.beginBatch(epoch,{inputIds:batch.map(i=>i.inputId),manifest:manifest(batch)},beginRouterPolicyIn)
   try{await execute(ref,batch)}catch(error){
    // A stored proposal is authoritative input to replay, never a reason to
    // call the model again after an application/presentation failure.
    const saved=inbox.routeResults(sessionId).some(r=>r.attemptId===ref.attemptId)
    if(saved)replayStored(sessionId)
    else{
     let stale=false;try{router.assertEpoch(ref)}catch{stale=true}
     const unknown=stale||store.readTx(tx=>Number(tx.prepare('SELECT count(*) n FROM router_model_charges WHERE batch_id=?').get(ref.batchId)?.n??0)>0)
     router.failBatch(ref,{code:errorCode(error),indeterminate:unknown})
     if(!unknown){inbox.commit({sessionId,requestKey:ref.requestKey,decisions:fallback(batch,'unavailable','协调宿主尚未完成本批判断，原文已保存，请检查配置后重试。')});router.markApplied(ref)}
    }
    await closeResident()
   }
  }
  await options.project(sessionId).catch(()=>{})
  if(inbox.pendingForRouter(sessionId,1).length)rerun=true
 }
 function notifyIdle(){if(!running&&!timer){for(const done of idleWaiters)done();idleWaiters.clear()}}
 function start(){
  timer=undefined
  if(closed||!selected){notifyIdle();return}
  if(running){rerun=true;return}
  const sessionId=selected
  running=(async()=>{do{rerun=false;await pump(sessionId)}while(rerun&&!closed&&selected===sessionId)})().catch(e=>{ctx.logger.warn('Router phase stopped: '+errorCode(e))}).finally(()=>{running=undefined;if(!closed&&selected&&selected!==sessionId&&rerun)wake(selected,{immediate:true});notifyIdle()})
 }
 function wake(sessionId:string,q:{retry?:boolean;immediate?:boolean}={}){
  if(!eligible||closed)return
  selected=sessionId;retry ||= q.retry===true
  if(running){rerun=true;return}
  if(timer)return
  timer=setTimeout(start,q.immediate?0:250);timer.unref()
 }
 let clock:ReturnType<typeof setInterval>|undefined
 if(eligible&&router){
  router.recover()
  const wakeAssistant=()=>{const sid=store.readTx(tx=>tx.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id);if(typeof sid==='string')wake(sid)}
  if(store.onWriteCommit)ctx.effect(()=>store.onWriteCommit!(()=>{wakeAssistant();return undefined}),'Cluskit: observe Router admission queue')
  // Recovery only closes old ownership. Fresh inputs not yet frozen into a
  // batch remain consumable; prepared/unknown and deferred inputs stay out.
  wakeAssistant()
  if(store.controlPlane?.role==='daemon'){clock=setInterval(wakeAssistant,1000);clock.unref()}
 }
 let closing:Promise<void>|undefined
 function close(){return closing??=(async()=>{closed=true;stop.abort();clearInterval(clock);clearTimeout(timer);timer=undefined;resident?.handle.agent.cancel({kind:'user'},{keepInbox:true});await running;await closeResident();notifyIdle()})()}
 ctx.effect(()=>close)
 return {eligible,wake,close,async whenIdle(){if(running||timer)await new Promise<void>(done=>idleWaiters.add(done))},state:()=>({enabled:eligible,epochId:resident?.ref.epochId??null,executionSessionId:resident?.ref.executionSessionId??null,attemptId:resident?.batch?.attemptId??null,busy:Boolean(running)})}
}
