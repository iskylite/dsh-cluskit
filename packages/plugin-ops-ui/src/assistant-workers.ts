import {join} from 'node:path'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {types} from 'node:util'
import type {Context} from '@deepseek-ai/cordis'
import type {Agent,AgentHandle} from '@deepseek-ai/dsh-agent'
import {MessageId,type UserMessage} from '@deepseek-ai/dsh-llm'
import {SessionId} from '@deepseek-ai/dsh-session'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import type {RunRef,WorkerClaim,WorkerReport} from '@cluskit/plugin-ops-store'
import {z} from 'zod'
import {decodeRoute} from './policy.ts'
import {internalSessionMeta} from './internal-sessions.ts'

const key=z.string().min(1).max(250).regex(/^[^\x00-\x20\x7f]+$/u)
const requestKey=key.max(180)
const reference=z.string().min(1).max(250)
const summary=z.string().min(1).max(8000)
const waitSchema=z.object({kind:z.enum(['external_operation','dependency','time']),targetRef:reference,targetVersion:z.number().int().positive(),deadlineAt:z.number().int().positive().optional()}).strict()
const reportSchema=z.object({requestKey,kind:z.enum(['progress','waiting','ready','blocked','failed','dropped']),summary,
 evidenceRefs:z.array(reference).max(16).optional(),waits:z.array(waitSchema).max(8).optional()}).strict()
const questionSchema=z.object({requestKey,prompt:z.string().min(1).max(4000),options:z.array(z.string().min(1).max(500)).min(1).max(8).optional()}).strict()
const checkpointSchema=z.object({requestKey,body:z.string().min(1).max(16*1024)}).strict()
const contextSchema=z.object({materialId:key.optional(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(8192).optional()}).strict()
const ackSchema=z.object({requestKey,inputId:key,expectedOwnershipRevision:z.number().int().nonnegative()}).strict()
const handbackSchema=ackSchema.extend({reason:z.string().min(1).max(2048)}).strict()
const workerTools=['assistant_worker_context','assistant_worker_checkpoint','assistant_worker_report','assistant_worker_question','assistant_worker_ack','assistant_worker_handback','assistant_worker_skill'] as const
const actionTools=['assistant_worker_capabilities','assistant_worker_facts','assistant_worker_propose_action'] as const
type ActionJson=null|boolean|number|string|ActionJson[]|{[key:string]:ActionJson}
const actionJson:z.ZodType<ActionJson>=z.lazy(()=>z.union([z.null(),z.boolean(),z.number().finite(),z.string(),z.array(actionJson),z.record(z.string(),actionJson)]))
const capabilitiesSchema=z.object({}).strict()
const factsSchema=z.object({targets:z.array(key).min(1).max(16)}).strict()
const proposalActionSchema=z.object({action:key,targets:z.array(key).min(1).max(16),args:actionJson,
 evidence:z.array(key).max(16),expected_effect:actionJson,verify:actionJson,rollback:actionJson}).strict()
const proposalSchema=z.union([proposalActionSchema.extend({requestKey}).strict(),z.object({requestKey,steps:z.array(z.object({
 localKey:key,dependsOn:z.array(key).max(16),proposal:proposalActionSchema}).strict()).min(1).max(16)}).strict()])
const actionProperties={action:{type:'string'},targets:{type:'array',items:{type:'string'},minItems:1,maxItems:16},
 args:{},evidence:{type:'array',items:{type:'string'},maxItems:16},expected_effect:{},verify:{},rollback:{}}
const actionRequired=['action','targets','args','evidence','expected_effect','verify','rollback']
const jsonOutput={schema:{type:'object' as const,additionalProperties:true},render:(_args:unknown,result:unknown)=>[{type:'text' as const,text:JSON.stringify(result)}]}
interface Resident {ref:RunRef;sourceSessionId:string;handle?:AgentHandle;done:Promise<void>;terminalReport:boolean}

async function workerDirectory(claim:RunRef){
 let path=await realpath(resolveDshHome())
 for(const part of ['cluskit','workspaces','tasks',claim.taskId,claim.runId]){
  if(!/^[a-zA-Z0-9_-]+$/u.test(part))throw Error('invalid_worker_workspace_identity')
  path=join(path,part)
  try{await mkdir(path,{mode:0o700})}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  const st=await lstat(path)
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path||(process.getuid&&st.uid!==process.getuid())||(st.mode&0o022)!==0)throw Error('untrusted_worker_workspace')
 }
 return path
}
const fixedMessage=(messageId:string,content:string):UserMessage=>Object.freeze({id:MessageId(messageId),role:'user',source:{kind:'user' as const},content:[{type:'text' as const,text:content}]})
const safeFailure=(error:unknown)=>types.isNativeError(error)?/^[a-z_]{2,96}$/u.test(error.message)?error.message:
 /^[A-Za-z][A-Za-z0-9_]{1,96}$/u.test(error.name)?'assistant_worker_failed:'+error.name:'assistant_worker_failed':'assistant_worker_failed'

/** Owns real, isolated DSH execution Sessions. The runtime remains the sole business authority. */
export function installAssistantWorkers(ctx:Context,options:{onOutput?:(sessionId:string)=>void}={}){
 const store=ctx.cluskitDb,runtime=store.runtime
 const resident=new Map<string,Resident>()
 let closed=false,scheduled=false,pumping:Promise<void>|undefined
 const enabled=()=>Boolean(runtime&&(store.controlPlane?.role==='embedded'||store.controlPlane?.role==='daemon')&&ctx.get('rsiEval')?.manifest.registerWorker)
 const assert=(ref:RunRef)=>{if(closed||!runtime)throw Error('assistant_worker_closed');runtime.assertCurrent(ref)}

 async function reconcile(ref:RunRef,agent:Agent){
  if(!runtime)return
  if(!await ctx.sessions.flush(agent.session))throw Error('worker_session_not_persisted')
  assert(ref)
  const deliveries=runtime.deliveries(ref),ids=new Set(deliveries.map(x=>x.messageId)),observed=new Map<string,{delivered?:number;included?:number}>()
  let turn=0
  for(const event of await agent.session.readEvents()){
   if(event.type==='turn/start')turn=event.data.turn
   if(event.type==='agent/inbox/spliced')for(const message of event.data.inserted){
    if(ids.has(message.id)&&observed.get(message.id)?.delivered===undefined)observed.set(message.id,{...observed.get(message.id),delivered:Number(event.seq)})
   }
   if(event.type==='user/message'&&ids.has(event.data.id))observed.set(event.data.id,{...observed.get(event.data.id),delivered:observed.get(event.data.id)?.delivered??Number(event.seq),included:turn})
  }
  for(const d of deliveries){
   const found=observed.get(d.messageId)
   if(found?.delivered!==undefined&&d.state==='pending')runtime.markDelivered(ref,d.messageId,found.delivered)
   if(found?.included!==undefined&&d.state!=='included')runtime.markIncluded(ref,d.messageId,found.included)
  }
 }
 function persistReport(item:Resident,requestKey:string,report:WorkerReport){
  if(!runtime)throw Error('assistant_worker_unavailable')
  // storeResult intentionally retains a stale worker's evidence; only apply
  // may advance a current Run under its frozen contract/control/fence.
  const result=runtime.storeResult(item.ref,item.ref.assignmentId+':'+requestKey,report)
  if(!result.stale){
   const receipt=runtime.applyResult(result.resultId)
   if(report.kind!=='progress')item.terminalReport=true
   options.onOutput?.(item.sourceSessionId)
   return {resultId:result.resultId,stale:receipt.state==='stale',...receipt}
  }
  return {resultId:result.resultId,stale:true}
 }
 function setup(claim:WorkerClaim,item:Resident){
  return (agentCtx:Context,agent:Agent)=>{
   if(!runtime)throw Error('assistant_worker_unavailable')
   assert(claim)
   const manifest=ctx.get('rsiEval')?.manifest
   if(!manifest?.registerWorker)throw Error('assistant_worker_identity_unavailable')
   const actions=store.actionAuthority
   const actionEnabled=actions?.workerProof(claim).available===true
   const allowedTools=new Set<string>([...workerTools,...(actionEnabled?actionTools:[])])
   agentCtx.effect(()=>manifest.registerWorker(agent,claim,{beforeWire:()=>reconcile(claim,agent)}))
   // Restrict inherited tools. Own-scope dynamic registrations are separately
   // excluded by the MCP host and still face this execution guard and RSI's
   // final request allowlist; restrict alone does not hide own-scope tools.
   agentCtx.tools.restrict({allow:[]})
   agentCtx.tools.guard(exec=>{
    if(closed||exec.agent!==agent||!allowedTools.has(exec.name))return 'assistant_worker_tool_scope_denied'
    // A self-interrupting handback can replay only its stored receipt. Its
    // runtime method verifies the complete historical Assignment plus live
    // owner/generation; every new action still requires a current Run.
    if(exec.name!=='assistant_worker_ack'&&exec.name!=='assistant_worker_handback')assert(claim)
   })
   agentCtx.systemPrompt.section({name:'cluskit-task-worker',order:20,text:`你是独立运维任务 Worker，只负责 task=${claim.taskId}，run=${claim.runId}。
原始要求与获准输入由本次固定消息及 assistant_worker_context 提供；不得读取或猜测其他任务、个人总时间线或现场事实。
先读取本任务上下文，按已有证据工作。你没有 shell、设备写入、外部网络、任意文件或子智能体工具。
需要资料或人工决定时调用 assistant_worker_question，它会持久等待并释放执行资源；不得反复询问或自造答案。
阶段结束必须调用 assistant_worker_report，ready仅表示成果待用户验收，不等于已完成验收或设备变更成功。
长工作可调用 checkpoint 保存进度。问题答案/Wait后继由运行时提供，不重新执行旧输入或旧操作。
恢复材料的 inputDisposition=included_context 表示旧执行已读但未完成核对的背景；不得将其当作新请求重放。只有 unread 是本次待处理输入，仍受原合同约束。
frozenInputs中的inputMode=context仅为只读背景，没有归属权，不能作为新委托、修改合同、广播任务或归还。inputMode=own才是本任务获准经办的输入。
已处理一个实际送达并纳入上下文的输入可调用assistant_worker_ack，参数inputId及expectedOwnershipRevision的值取自该项inputId及ownershipRevision；context的版本为0，确认只推进本消费者，不改变原事件的经办状态。
无法经办own输入时可调用assistant_worker_handback并给出原因，它会安全结束本次Run；不得对context归还，归还后不要继续工作或重报成果。
checkpoint、report、question、ack、handback的requestKey使用本Run内稳定且简短的唯一键；同键重试必须同参。ready报告仍会兼容确认本次真实纳入上下文的输入。
assistant_worker_context 仅接受 materialId、offset、limit，可用空对象首次读取，不传 requestKey。只能引用实际获得的证据。
本次索引的skills是已人工签发启用的只读参考，固定版本不授予设备权限。用assistant_worker_skill按skillId/offset/limit分段读取，limit最多8192字节，按nextOffset续读并核sha256；不得猜测其他Skill或改用未列出的版本。`})
   if(actionEnabled&&actions){
    agentCtx.systemPrompt.section({name:'cluskit-worker-action-planning',order:21,text:`你可查询本任务获准的语义能力和精确对象事实，随后提出一个待人工审核的动作提案。
先用 assistant_worker_capabilities 读取能力，用 assistant_worker_facts 获取获准对象事实；evidence 使用其返回的 evidenceRef（不要直接使用 factsId），或实际获准材料的 material:ID 引用。只能引用真实获得的证据。
底层能力 Schema 中的 idempotency_key、sync 等传输字段由宿主注入，args 不得填写它们；provider、业务键和执行身份也不是模型参数。
assistant_worker_propose_action 可提交单动作 requestKey/action/targets/args/evidence/expected_effect/verify/rollback，或整个计划 {requestKey,steps:[{localKey,dependsOn,proposal:上述七个语义字段}]}，两种格式不能混用。计划最多16步，dependsOn引用本计划的localKey；它只是候选依赖键，不是宿主执行编号。不得提供 provider、业务键、计划执行编号、授权或批准。
提案已持久后本次认知段立即结束并等待 owner 决定，不再调用 report，不自行执行、批准或重试设备动作。原 Operation 的结果由后继 Run 提供。`})
    agentCtx.tools.register({name:'assistant_worker_capabilities',description:'读取本任务工作委托内获准提议的语义能力、参数 schema 与实际核验限制；不提供设备执行权。',
     parameters:{type:'object',properties:{},additionalProperties:false},output:jsonOutput,
     async execute(raw){capabilitiesSchema.parse(raw);assert(claim);return {capabilities:actions.catalog(claim)}}})
    agentCtx.tools.register({name:'assistant_worker_facts',description:'读取本任务获准对象的有界可信事实快照，返回 factsId 及完整性摘要。仅 objectRef，不接受路径、provider 或任意命令。',
     parameters:{type:'object',properties:{targets:{type:'array',items:{type:'string'},minItems:1,maxItems:16}},required:['targets'],additionalProperties:false},output:jsonOutput,
     async execute(raw){const q=factsSchema.parse(raw);assert(claim);const facts=actions.facts(claim,{targetRefs:q.targets});return {...facts,evidenceRef:'facts:'+facts.factsId}}})
    agentCtx.tools.register({name:'assistant_worker_propose_action',description:'持久提交获准语义动作提案并进入人工审批等待。仅规划，不批准或执行；提交后不要再报告或重复发起。',
     parameters:{type:'object',oneOf:[
      {type:'object',properties:{requestKey:{type:'string'},...actionProperties},required:['requestKey',...actionRequired],additionalProperties:false},
      {type:'object',properties:{requestKey:{type:'string'},steps:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{localKey:{type:'string'},
       dependsOn:{type:'array',items:{type:'string'},maxItems:16},proposal:{type:'object',properties:actionProperties,required:actionRequired,additionalProperties:false}},
       required:['localKey','dependsOn','proposal'],additionalProperties:false}}},required:['requestKey','steps'],additionalProperties:false}]},output:jsonOutput,
     async execute(raw){
      const q=proposalSchema.parse(raw)
      if(Buffer.byteLength(JSON.stringify(q))>24*1024)throw Error('assistant_worker_proposal_too_large')
      assert(claim);await reconcile(claim,agent);assert(claim)
      const semantic=(s:z.infer<typeof proposalActionSchema>)=>({action:s.action,targets:s.targets,args:s.args,
       evidenceRefs:s.evidence,expectedEffect:s.expected_effect,verify:s.verify,rollback:s.rollback})
      const result='steps' in q?actions.proposePlan(claim,{requestKey:claim.assignmentId+':'+q.requestKey,
       steps:q.steps.map(step=>({localKey:step.localKey,dependsOn:step.dependsOn,proposal:semantic(step.proposal)}))}):
       actions.propose(claim,{requestKey:claim.assignmentId+':'+q.requestKey,...semantic(q)})
      // The authority has already committed its waiting Result and typed
      // approval Wait. Reject the next native step without a second model
      // call or a model-dependent report; disposal drains the native writer.
      item.terminalReport=true
      options.onOutput?.(item.sourceSessionId)
      return result
     }})
   }
   agentCtx.on('agent/pre-step',async(frame,next)=>{
    if(frame.agent!==agent)return {kind:'reject'}
    try{assert(claim);if(item.terminalReport||frame.step>12)return {kind:'reject'};await reconcile(claim,agent);return next()}
    catch{return {kind:'reject'}}
   })
   agentCtx.tools.register({name:'assistant_worker_context',description:'读取当前任务的冻结要求、输入、检查点、问题答案和证据索引。首次可传空对象；仅接受materialId/offset/limit，不传requestKey。materialId只能是本任务已获准材料。',
    parameters:{type:'object',properties:{materialId:{type:'string'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:8192}},additionalProperties:false},output:jsonOutput,
    async execute(raw){
     const q=contextSchema.parse(raw);assert(claim)
     if(q.materialId){
      const rsi=ctx.get('rsiEval')
      if(!rsi?.readWorkerMaterial)throw Error('worker_material_reader_unavailable')
      return rsi.readWorkerMaterial(claim,{materialId:q.materialId,...q.offset===undefined?{}:{offset:q.offset},...q.limit===undefined?{}:{limit:q.limit}})
     }
     const full=Buffer.from(JSON.stringify(runtime.context(claim)),'utf8'),offset=q.offset??0,limit=q.limit??8192
     if(offset>full.length||offset<full.length&&(full[offset]!&0xc0)===0x80)throw Error('invalid_worker_context_offset')
     // Chunk boundaries follow UTF-8 code points; the next byte offset is explicit.
     let end=Math.min(full.length,offset+limit)
     while(end<full.length&&(full[end]!&0xc0)===0x80)end--
     if(end===offset&&offset<full.length)throw Error('worker_context_limit_too_small')
     assert(claim)
     return {taskId:claim.taskId,runId:claim.runId,offset,nextOffset:end,totalBytes:full.length,text:full.subarray(offset,end).toString('utf8'),complete:end===full.length}
    }})
   agentCtx.tools.register({name:'assistant_worker_skill',description:'分段读取本Run索引中人工签发启用的固定Skill原文；只读参考，不授设备权限。按nextOffset续读，核对sha256。',
    parameters:{type:'object',properties:{skillId:{type:'string'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:8192}},required:['skillId'],additionalProperties:false},output:jsonOutput,
    async execute(raw){
     const q=z.object({skillId:key,offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(8192).optional()}).strict().parse(raw)
     assert(claim);const rsi=ctx.get('rsiEval');if(!rsi?.readWorkerSkill)throw Error('worker_skill_reader_unavailable')
     return rsi.readWorkerSkill(claim,{skillId:q.skillId,...q.offset===undefined?{}:{offset:q.offset},...q.limit===undefined?{}:{limit:q.limit}})
    }})
   agentCtx.tools.register({name:'assistant_worker_ack',description:'确认一个已真实投递并纳入本Run上下文的输入已处理。own需要精确ownershipRevision；context传0且只确认当前订阅读取，不改变原事件归属或合同。',
    parameters:{type:'object',properties:{requestKey:{type:'string'},inputId:{type:'string'},expectedOwnershipRevision:{type:'integer',minimum:0}},required:['requestKey','inputId','expectedOwnershipRevision'],additionalProperties:false},output:jsonOutput,
    async execute(raw){const q=ackSchema.parse(raw);if(!item.terminalReport)await reconcile(claim,agent);return runtime.ackInput(claim,{...q,requestKey:claim.assignmentId+':'+q.requestKey})}})
   agentCtx.tools.register({name:'assistant_worker_handback',description:'归还一个本Run已纳入上下文但无法经办的own输入；核对所有权版本，保存原因并停止本Run后续模型。context背景不能归还。',
    parameters:{type:'object',properties:{requestKey:{type:'string'},inputId:{type:'string'},expectedOwnershipRevision:{type:'integer',minimum:1},reason:{type:'string'}},required:['requestKey','inputId','expectedOwnershipRevision','reason'],additionalProperties:false},output:jsonOutput,
    async execute(raw){const q=handbackSchema.parse(raw);if(!item.terminalReport)await reconcile(claim,agent);const result=runtime.handbackInput(claim,{...q,requestKey:claim.assignmentId+':'+q.requestKey});item.terminalReport=true;options.onOutput?.(item.sourceSessionId);return result}})
   agentCtx.tools.register({name:'assistant_worker_checkpoint',description:'保存本 Run 的持久检查点；不改变要求、授权或任务终态。',parameters:{type:'object',properties:{requestKey:{type:'string'},body:{type:'string'}},required:['requestKey','body'],additionalProperties:false},output:jsonOutput,
    async execute(raw){const q=checkpointSchema.parse(raw);assert(claim);return {checkpointId:runtime.checkpoint(claim,claim.assignmentId+':'+q.requestKey,q.body)}}})
   agentCtx.tools.register({name:'assistant_worker_report',description:'提交结构化阶段报告。ready表示待人工验收；waiting必须包含可核对的Wait引用，否则请用question工具。',
    parameters:{type:'object',properties:{requestKey:{type:'string'},kind:{type:'string',enum:['progress','waiting','ready','blocked','failed','dropped']},summary:{type:'string'},evidenceRefs:{type:'array',items:{type:'string'}},waits:{type:'array',items:{type:'object',properties:{kind:{type:'string',enum:['external_operation','dependency','time']},targetRef:{type:'string'},targetVersion:{type:'integer'},deadlineAt:{type:'integer'}},required:['kind','targetRef','targetVersion'],additionalProperties:false}}},required:['requestKey','kind','summary'],additionalProperties:false},output:jsonOutput,
    async execute(raw){
     const q=reportSchema.parse(raw)
     const report:WorkerReport={kind:q.kind,summary:q.summary,...q.evidenceRefs===undefined?{}:{evidenceRefs:q.evidenceRefs},
      ...q.waits===undefined?{}:{waits:q.waits.map(w=>({kind:w.kind,targetRef:w.targetRef,targetVersion:w.targetVersion,...w.deadlineAt===undefined?{}:{deadlineAt:w.deadlineAt}}))}}
     return persistReport(item,q.requestKey,report)
    }})
   agentCtx.tools.register({name:'assistant_worker_question',description:'提出一个与当前要求绑定的问题并持久等待用户答案，结束本次认知段并释放资源。',parameters:{type:'object',properties:{requestKey:{type:'string'},prompt:{type:'string'},options:{type:'array',items:{type:'string'}}},required:['requestKey','prompt'],additionalProperties:false},output:jsonOutput,
    async execute(raw){const q=questionSchema.parse(raw);return persistReport(item,q.requestKey,{kind:'waiting',summary:'等待用户决定：'+q.prompt,question:{prompt:q.prompt,...q.options===undefined?{}:{options:q.options}}})}})
   return {commit(){assert(claim)}}
  }
 }
 async function consume(claim:WorkerClaim,item:Resident){
  if(!runtime)return
  let phase='admission'
  let timeout:ReturnType<typeof setTimeout>|undefined
  try{
   assert(claim)
   const route=decodeRoute(claim.modelRef)
   if(!route){persistReport(item,'host:no-model',{kind:'blocked',summary:'当前任务尚未配置可用的 Worker 模型。'});return}
   phase='workspace'
   const cwd=await workerDirectory(claim)
   assert(claim)
   const agentOptions={agentOptions:{...route,maxTokens:4096},setup:setup(claim,item)}
   let exists=false
   phase='session_lookup'
   try{const read=await ctx.sessionPersistence.open(SessionId(claim.executionSessionId),'read');await read.close();exists=true}
   catch(error){if(!types.isNativeError(error)||error.name!=='SessionPersistenceNotFoundError')throw error}
   assert(claim)
   phase='agent_setup'
   item.handle=exists?await ctx.agents.resume({resumeSessionId:SessionId(claim.executionSessionId),...agentOptions}):await ctx.agents.create({sessionId:SessionId(claim.executionSessionId),meta:internalSessionMeta(store,claim.executionSessionId,cwd),...agentOptions})
   const agent=item.handle.agent
   phase='delivery'
   await reconcile(claim,agent)
   const deliveries=runtime.deliveries(claim),included=new Set((await agent.session.readEvents()).filter(e=>e.type==='user/message').map(e=>e.data.id))
   const pending=deliveries.filter(d=>d.state!=='included'&&!included.has(MessageId(d.messageId)))
   if(!pending.length)throw Error('worker_run_has_no_unread_delivery')
   // Reconcile pending native inbox records by fixed id. Re-arming an
   // unclaimed persisted message never replays an already included input.
   const queued=new Map([...agent.inbox.nextTurn,...agent.inbox.nextStep].map(m=>[m.id,m]))
   for(const d of pending.slice(0,-1))if(!queued.has(MessageId(d.messageId)))agent.send(fixedMessage(d.messageId,d.content),'next-step',false)
   const last=pending.at(-1)!
   if(queued.has(MessageId(last.messageId)))agent.inbox.remove(MessageId(last.messageId))
   agent.followup(fixedMessage(last.messageId,last.content))
   phase='turn'
   timeout=setTimeout(()=>agent.cancel({kind:'user'},{keepInbox:true}),120_000);timeout.unref()
   await agent.whenIdle()
   if(!await ctx.sessions.flush(agent.session))throw Error('worker_session_not_persisted')
   if(!item.terminalReport){
    try{assert(claim)
     const skillBudget=store.readTx(tx=>tx.prepare(`SELECT 1 FROM rsi_wire_attempts w JOIN rsi_context_selections s USING(selection_id)
      WHERE s.session_id=? AND json_array_length(s.refs_json,'$.skills')>0 AND w.state='blocked' AND w.reason='runtime_budget_exhausted' LIMIT 1`).get(claim.executionSessionId))
     persistReport(item,'host:missing-report',{kind:'blocked',summary:skillBudget?
      '本次技能读取已达到任务预算（runtime_budget_exhausted），未读完的内容未计为完成；请明确调整预算或缩小本次要求。':
      '本次执行已结束，但没有提交可校验的结构化报告；请检查模型输出和执行记录。'})}
    catch{/* A paused, replaced or late assignment has no authority to change the current Run. */}
   }
  }catch(error){
   ctx.logger.warn('Cluskit Worker lifecycle stopped: '+phase+' '+safeFailure(error))
   try{persistReport(item,'host:failure',{kind:'blocked',summary:'Worker 未完成本次认知段（'+phase+'）：'+safeFailure(error)})}catch{/* Original state and unknown execution remain available for recovery. */}
  }finally{
   clearTimeout(timeout)
   try{await item.handle?.dispose()}finally{
    // Releasing residency is strictly after native owned work and its writer
    // have drained. It does not prove any external Operation has exited.
    runtime.endAssignment(claim)
    resident.delete(claim.assignmentId)
    wake()
   }
  }
 }
 let appliedLimits=0
 async function pump(){
  if(!enabled()||closed||!runtime)return
  runtime.advanceWaits()
  runtime.advanceInputs()
  for(const item of resident.values())if(!item.terminalReport){try{runtime.assertCurrent(item.ref)}catch{item.handle?.agent.cancel({kind:'user'},{keepInbox:true})}}
  // UI and daemon can be different processes. Only wake the resident pool
  // on a committed settings revision in this owner's existing pump, never
  // from the caller's value or a replayed configure receipt. The pool reads
  // the current limit again and never releases an active permit on shrink.
  const limits=runtime.settings()
  if(limits.revision!==appliedLimits){
   ctx.get('rsiEval')?.manifest.refreshSlotCapacity?.()
   appliedLimits=limits.revision
  }
  while(!closed&&resident.size<limits.maxResident){
   const claim=runtime.claimNext({maxActive:limits.maxResident})
   if(!claim)break
   const item:Resident={ref:claim,sourceSessionId:claim.sourceSessionId,done:Promise.resolve(),terminalReport:false}
   resident.set(claim.assignmentId,item)
   item.done=consume(claim,item).catch(()=>{})
  }
 }
 function wake(){
  if(closed||scheduled||!enabled())return
  scheduled=true
  queueMicrotask(()=>{
   scheduled=false
   if(closed)return
   if(pumping){void pumping.finally(wake);return}
   pumping=pump().catch(()=>{}).finally(()=>{pumping=undefined})
  })
 }
 if(enabled()&&store.onWriteCommit)ctx.effect(()=>store.onWriteCommit!(()=>{wake();return undefined}),'Cluskit: consume durable Worker Runs')
 if(enabled()&&runtime)runtime.recover()
 const clock=enabled()?setInterval(wake,1000):undefined;clock?.unref()
 let closing:Promise<void>|undefined
 function close(){return closing??=(async()=>{
  closed=true
  clearInterval(clock)
  for(const item of resident.values())item.handle?.agent.cancel({kind:'user'},{keepInbox:true})
  await pumping
  await Promise.allSettled([...resident.values()].map(item=>item.done))
 })()}
 ctx.effect(()=>close)
 wake()
 return {wake,enabled,close,live:()=>[...resident.values()].map(item=>item.ref),async whenIdle(){
  do{await Promise.resolve();await pumping;await Promise.allSettled([...resident.values()].map(item=>item.done))}while(scheduled||pumping||resident.size)
 }}
}
export type AssistantWorkers=ReturnType<typeof installAssistantWorkers>
