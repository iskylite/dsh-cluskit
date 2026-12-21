import {randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import type {GenerateOptions} from '@deepseek-ai/dsh-llm'
import type {TurnEndReason} from '@deepseek-ai/dsh-session'
import type {OpsStore,WorkerClaim} from '@cluskit/plugin-ops-store'
import {decodeRoute,policyState} from './policy.ts'

export interface RunErrorDiagnostic{
 diagnosticId:string
 exitReason:string
 summary:string
 likelyCause:string
 evidenceItems:string[]
 suggestedAction:string
 generatedBy:'host_native'|'error_analyst'|'watchdog'
 modelRef:string|null
 createdAt:number
}

export interface SurfaceToolCall{
 toolName:string
 status:string
 errorCode?:string|null
 errorDetail?:string|null
 argsRedacted?:string|null
 durationMs?:number|null
}

export interface FailureAnalysisInput{
 ctx:Context
 store:OpsStore
 claim:WorkerClaim
 turnEndReason?:TurnEndReason
 requestError?:{code?:string;message?:string;provider?:string}
 agentError?:{code?:string;message?:string}
 recentToolCalls?:SurfaceToolCall[]
 recentAssistantTexts?:string[]
 now?:()=>number
}

function summarizeNativeTurnEnd(
 reason:TurnEndReason|undefined,
 requestError:FailureAnalysisInput['requestError'],
 agentError:FailureAnalysisInput['agentError'],
 recentToolCalls:readonly SurfaceToolCall[],
):Omit<RunErrorDiagnostic,'diagnosticId'|'modelRef'|'createdAt'>|null{
 const failedCalls=recentToolCalls.filter(c=>c.status==='failed'||Boolean(c.errorCode)||Boolean(c.errorDetail))
 const toolEvidence=failedCalls.slice(-5).map(c=>{
  const err=c.errorDetail||c.errorCode||'调用失败'
  return `工具 ${c.toolName}：${err.slice(0,220)}`
 })

 if(reason?.kind==='aborted'){
  const cancelReason=reason.reason
  if(cancelReason.kind==='hook'&&typeof (cancelReason as {reason?:unknown}).reason==='string'){
   const tag=String((cancelReason as {reason?:unknown}).reason)
   if(tag.startsWith('watchdog:')){
    const kind=tag.slice('watchdog:'.length)
    return {
     exitReason:tag,
     summary:kind==='repetitive_loop'?'Watchdog 监控检测到 Worker 重复无效调用并中止执行':'Watchdog 监控检测到 Worker 长时间无输出并中止执行',
     likelyCause:kind==='repetitive_loop'?'执行过程触发同参/周期性死循环检测':'Worker 静默超时且无活跃远端异步心跳',
     evidenceItems:toolEvidence.length?toolEvidence:[`原生退出码：aborted (${tag})`],
     suggestedAction:'检查最近一次工具参数或外部连接状态后，重新派发或补充更明确的范围约束。',
     generatedBy:'watchdog',
    }
   }
  }
  const by=cancelReason.kind==='user'?'用户/控制面板主动中止':cancelReason.kind==='parent'?'上层任务流取消':cancelReason.kind==='disposed'?'宿主会话释放':'钩子策略中止'
  return {
   exitReason:`aborted:${cancelReason.kind}`,
   summary:`任务执行已被中止（${by}）`,
   likelyCause:`运行时收到原生取消信号：${cancelReason.kind}`,
   evidenceItems:toolEvidence.length?toolEvidence:[`TurnEndReason: aborted (${cancelReason.kind})`],
   suggestedAction:cancelReason.kind==='user'?'如仍需继续，点击「重试」或发送指令恢复任务。':'检查上层编排状态后重试。',
   generatedBy:'host_native',
  }
 }

 if(reason?.kind==='max-tokens'){
  return {
   exitReason:'max-tokens',
   summary:'模型输出达到单步 max_tokens 上限，回合提前结束',
   likelyCause:'单次推理或工具参数输出过长被 Token 限额截断',
   evidenceItems:toolEvidence.length?toolEvidence:['TurnEndReason: max-tokens'],
   suggestedAction:'可重试该任务，或将排查目标拆分为更小批次节点。',
   generatedBy:'host_native',
  }
 }

 if(reason?.kind==='blocked'){
  return {
   exitReason:'blocked',
   summary:'本次执行被宿主安全策略或权限护栏拦截',
   likelyCause:'权限档位或工具安全策略拒绝了本回合动作',
   evidenceItems:toolEvidence.length?toolEvidence:['TurnEndReason: blocked'],
   suggestedAction:'检查当前会话权限档位与工具授权配置，或审批待授权动作。',
   generatedBy:'host_native',
  }
 }

 if(reason?.kind==='interrupted'){
  return {
   exitReason:'interrupted',
   summary:'后台进程在回合结束前意外中断',
   likelyCause:'宿主重启或进程生命周期终止导致会话中断',
   evidenceItems:['TurnEndReason: interrupted'],
   suggestedAction:'核对在途操作状态后重新执行该任务。',
   generatedBy:'host_native',
  }
 }

 if(reason?.kind==='error'){
  const code=reason.error?.code??agentError?.code??requestError?.code??'UNKNOWN'
  const msg=reason.error?.message??agentError?.message??requestError?.message??'未知模型请求错误'
  return {
   exitReason:`error:${code}`,
   summary:`模型/运行时返回明确错误（${code}）：${msg.slice(0,220)}`,
   likelyCause:msg.slice(0,300),
   evidenceItems:[`错误码：${code}`,...toolEvidence],
   suggestedAction:code.includes('401')||code.includes('403')?'检查「设置 → 模型」中的 API 密钥与权限配置。':code.includes('429')?'模型请求限流，请稍后重试或切换执行模型。':'根据以上原生错误信息检查模型提供方与网络连接后重试。',
   generatedBy:'host_native',
  }
 }

 if(agentError?.message||requestError?.message){
  const code=agentError?.code??requestError?.code??'RUNTIME_ERROR'
  const msg=agentError?.message??requestError?.message??'请求错误'
  return {
   exitReason:`error:${code}`,
   summary:`运行阶段捕获异常（${code}）：${msg.slice(0,220)}`,
   likelyCause:msg.slice(0,300),
   evidenceItems:[`异常代码：${code}`,...toolEvidence],
   suggestedAction:'根据原生异常详情排查提供方配置或外部通道后重试。',
   generatedBy:'host_native',
  }
 }

 if(failedCalls.length>0){
  const last=failedCalls[failedCalls.length-1]!
  const detail=last.errorDetail||last.errorCode||'工具返回失败'
  return {
   exitReason:`tool_error:${last.toolName}`,
   summary:`工具 ${last.toolName} 执行失败：${detail.slice(0,200)}`,
   likelyCause:detail.slice(0,300),
   evidenceItems:toolEvidence,
   suggestedAction:'点击下方失败调用查看完整参数与错误详情，修复远端环境或连接后重试。',
   generatedBy:'host_native',
  }
 }

 return null
}

async function callErrorAnalystAgent(
 ctx:Context,
 modelRef:string|null,
 surfacePayload:{exitReason:string;recentToolCalls:SurfaceToolCall[];recentAssistantTexts:string[]},
):Promise<{summary:string;likelyCause:string;evidenceItems:string[];suggestedAction:string}|null>{
 if(!modelRef)return null
 const route=decodeRoute(modelRef)
 if(!route)return null
 const llm=(ctx as unknown as {llm?:{prepareCall?:(opts:Record<string,unknown>,signal:AbortSignal)=>Promise<{config:Record<string,unknown>;stream:(req:GenerateOptions)=>AsyncIterable<{type:string;text?:string;block?:{type:string;text?:string}}>}>}}).llm
 if(!llm?.prepareCall)return null
 const signal=AbortSignal.timeout(20_000)
 try{
  const prepared=await llm.prepareCall({...route,maxTokens:2048,reasoningEffort:'low'},signal)
  const boundedCalls=surfacePayload.recentToolCalls.slice(-10).map(c=>({
   tool:c.toolName,
   status:c.status,
   errorCode:c.errorCode??undefined,
   errorDetail:c.errorDetail?.slice(0,240),
   args:c.argsRedacted?.slice(0,200),
  }))
  const boundedTexts=surfacePayload.recentAssistantTexts.slice(-2).map(t=>t.slice(-600))
  const userJson=JSON.stringify({
   exitReason:surfacePayload.exitReason,
   recentToolCalls:boundedCalls,
   recentAssistantTexts:boundedTexts,
  }).slice(0,3800)
  const req={
   ...prepared.config,
   system:'你是 Worker 报错表面分析官（严格无工具、禁止猜测未展示的日志）。仅根据给定的最近 6~10 条表面工具调用与最后 2 段文本提炼为什么任务未能完成。输出严格 JSON：{"summary":"一句话摘要","likelyCause":"最可能原因","evidenceItems":["证据1","证据2"],"suggestedAction":"下一步建议"}',
   messages:[{role:'user',content:userJson}],
   tools:[],
   signal,
  } as unknown as GenerateOptions
  let raw=''
  for await(const chunk of prepared.stream(req)){
   if(chunk.type==='text-delta'&&typeof chunk.text==='string')raw+=chunk.text
   else if(chunk.type==='block-end'&&chunk.block?.type==='text'&&typeof chunk.block.text==='string'&&!raw)raw+=chunk.block.text
  }
  const match=/\{[\s\S]*\}/u.exec(raw)
  if(!match)return null
  const parsed=JSON.parse(match[0]) as {summary?:unknown;likelyCause?:unknown;evidenceItems?:unknown;suggestedAction?:unknown}
  if(typeof parsed.summary!=='string'||!parsed.summary.trim())return null
  return {
   summary:parsed.summary.trim().slice(0,300),
   likelyCause:typeof parsed.likelyCause==='string'&&parsed.likelyCause.trim()?parsed.likelyCause.trim().slice(0,400):'未明原因，请查看表面调用与文本输出',
   evidenceItems:Array.isArray(parsed.evidenceItems)?parsed.evidenceItems.slice(0,5).map(x=>String(x).slice(0,240)):[],
   suggestedAction:typeof parsed.suggestedAction==='string'&&parsed.suggestedAction.trim()?parsed.suggestedAction.trim().slice(0,300):'根据以上线索补充信息或重试任务。',
  }
 }catch{
  return null
 }
}

export async function analyzeActivityStepFailure(input:{
 ctx:Context
 store:Pick<OpsStore,'readTx'>
 event:{
  id:string
  module:string
  source:string
  status:string
  title:string
  summary:string
  details?:{label:string;value:string}[]
 }
 now?:()=>number
}):Promise<RunErrorDiagnostic>{
 const nowTs=(input.now??Date.now)()
 const diagnosticId=randomUUID()
 const detailText=(input.event.details??[]).map(d=>`${d.label}: ${d.value}`).join('\n').slice(0,2600)
 const errorCode=input.event.details?.find(d=>d.label==='错误码')?.value??input.event.status
 const policy=input.store.readTx(d=>policyState(d).active)
 const modelRef=policy.errorAnalyst??policy.worker??policy.router
 if(policy.errorAnalystEnabled&&modelRef){
  const route=decodeRoute(modelRef)
  const llm=(input.ctx as unknown as {llm?:{prepareCall?:(opts:Record<string,unknown>,signal:AbortSignal)=>Promise<{config:Record<string,unknown>;stream:(req:GenerateOptions)=>AsyncIterable<{type:string;text?:string;block?:{type:string;text?:string}}>}>}}).llm
  if(route&&llm?.prepareCall){
   const signal=AbortSignal.timeout(20_000)
   try{
    const prepared=await llm.prepareCall({...route,maxTokens:2048,reasoningEffort:'low'},signal)
    const payload=JSON.stringify({
     module:input.event.module,
     source:input.event.source,
     status:input.event.status,
     title:input.event.title.slice(0,200),
     summary:input.event.summary.slice(0,600),
     details:detailText,
    }).slice(0,3800)
    const req={
     ...prepared.config,
     system:'你是运维助手步骤报错分析官（严格无工具、禁止编造未展示的日志或节点状态）。仅根据给定的单步脱敏轨迹信息与诊断明细，分析失败原因与可执行建议。输出严格 JSON：{"summary":"一句话摘要","likelyCause":"最可能根因","evidenceItems":["证据1","证据2"],"suggestedAction":"下一步建议"}',
     messages:[{role:'user',content:payload}],
     tools:[],
     signal,
    } as unknown as GenerateOptions
    let raw=''
    for await(const chunk of prepared.stream(req)){
     if(chunk.type==='text-delta'&&typeof chunk.text==='string')raw+=chunk.text
     else if(chunk.type==='block-end'&&chunk.block?.type==='text'&&typeof chunk.block.text==='string'&&!raw)raw+=chunk.block.text
    }
    const match=/\{[\s\S]*\}/u.exec(raw)
    if(match){
     const parsed=JSON.parse(match[0]) as {summary?:unknown;likelyCause?:unknown;evidenceItems?:unknown;suggestedAction?:unknown}
     if(typeof parsed.summary==='string'&&parsed.summary.trim()){
      return {
       diagnosticId,
       exitReason:errorCode,
       summary:parsed.summary.trim().slice(0,300),
       likelyCause:typeof parsed.likelyCause==='string'&&parsed.likelyCause.trim()?parsed.likelyCause.trim().slice(0,400):'基于当前步骤信息尚无法进一步确认根因',
       evidenceItems:Array.isArray(parsed.evidenceItems)?parsed.evidenceItems.slice(0,5).map(x=>String(x).slice(0,240)):[],
       suggestedAction:typeof parsed.suggestedAction==='string'&&parsed.suggestedAction.trim()?parsed.suggestedAction.trim().slice(0,300):'请核对步骤诊断明细或重试。',
       generatedBy:'error_analyst',
       modelRef,
       createdAt:nowTs,
      }
     }
    }
   }catch{/* Fall through to host_native fallback below. */}
  }
 }
 const rawErr=input.event.details?.find(d=>d.label==='原始报错'||d.label==='stderr')?.value
 return {
  diagnosticId,
  exitReason:errorCode,
  summary:input.event.summary||input.event.title,
  likelyCause:rawErr?`已记录底层证据：${rawErr.slice(0,320)}`:(policy.errorAnalystEnabled?'当前无可用分析模型或调用超时，仅展示宿主已记录的事实摘要。':'「报错分析模型」已在设置中禁用，仅展示宿主已记录的事实摘要。'),
  evidenceItems:(input.event.details??[]).slice(0,5).map(d=>`${d.label}: ${d.value.slice(0,180)}`),
  suggestedAction:policy.errorAnalystEnabled?'可在「设置 → 模型策略」核对报错分析模型后重试分析，或查看上方原始报错与错误码。':'如需 AI 根因分析，请在「设置 → 模型策略」启用报错分析模型。',
  generatedBy:'host_native',
  modelRef:null,
  createdAt:nowTs,
 }
}

export async function diagnoseWorkerFailure(input:FailureAnalysisInput):Promise<RunErrorDiagnostic>{
 const nowTs=(input.now??Date.now)()
 const diagnosticId=randomUUID()
 const surfaceCalls=input.recentToolCalls??loadRecentMcpCalls(input.store,input.claim.runId)
 const native=summarizeNativeTurnEnd(input.turnEndReason,input.requestError,input.agentError,surfaceCalls)
 if(native){
  const rec:RunErrorDiagnostic={diagnosticId,...native,modelRef:null,createdAt:nowTs}
  persistDiagnostic(input.store,input.claim,rec)
  return rec
 }

 const policy=input.store.readTx(d=>policyState(d).active)
 const exitReason=input.turnEndReason?.kind??'completed_without_report'
 const modelRef=policy.errorAnalyst??policy.worker??policy.router
 if(policy.errorAnalystEnabled&&modelRef){
  const analyzed=await callErrorAnalystAgent(input.ctx,modelRef,{
   exitReason,
   recentToolCalls:surfaceCalls,
   recentAssistantTexts:input.recentAssistantTexts??[],
  })
  if(analyzed){
   const rec:RunErrorDiagnostic={diagnosticId,exitReason,...analyzed,generatedBy:'error_analyst',modelRef,createdAt:nowTs}
   persistDiagnostic(input.store,input.claim,rec)
   return rec
  }
 }

 const lastText=input.recentAssistantTexts?.at(-1)?.trim()
 const rec:RunErrorDiagnostic={
  diagnosticId,
  exitReason,
  summary:lastText?`Worker 在未调用 assistant_worker_report 收尾前结束：${lastText.slice(0,180)}`:`Worker 回合以原生状态 ${exitReason} 结束，未调用报告收尾工具`,
  likelyCause:'模型在最后一轮仅输出文本或提前结束了对话，未通过 assistant_worker_report 提交结构化结论',
  evidenceItems:surfaceCalls.slice(-3).map(c=>`调用 ${c.toolName} (${c.status})${c.errorDetail?': '+c.errorDetail.slice(0,120):''}`),
  suggestedAction:'检查最近调用轨迹与最后回复，补充要求或重新执行。',
  generatedBy:'host_native',
  modelRef:null,
  createdAt:nowTs,
 }
 persistDiagnostic(input.store,input.claim,rec)
 return rec
}

function loadRecentMcpCalls(store:OpsStore,runId:string):SurfaceToolCall[]{
 return store.readTx(d=>d.prepare(`SELECT c.tool_name,c.status,c.error_code,c.error_detail,c.args_redacted_json,c.duration_ms
  FROM mcp_connection_calls c
  WHERE EXISTS (SELECT 1 FROM run_assignments a WHERE a.run_id=? AND a.execution_session_id=c.session_id
   AND c.created_at>=a.claimed_at AND (a.ended_at IS NULL OR c.created_at<=a.ended_at))
  ORDER BY c.created_at DESC, c.rowid DESC LIMIT 10`).all(runId).reverse().map(r=>({
   toolName:String(r.tool_name),
   status:String(r.status),
   errorCode:typeof r.error_code==='string'?r.error_code:null,
   errorDetail:typeof r.error_detail==='string'?r.error_detail:null,
   argsRedacted:typeof r.args_redacted_json==='string'?r.args_redacted_json:null,
   durationMs:typeof r.duration_ms==='number'?r.duration_ms:null,
  })))
}

function persistDiagnostic(store:OpsStore,claim:WorkerClaim,diag:RunErrorDiagnostic){
 try{
  store.writeTx(d=>{
   d.prepare(`INSERT INTO task_run_diagnostics(diagnostic_id,task_id,run_id,exit_reason,summary,likely_cause,evidence_items_json,suggested_action,generated_by,model_ref,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
    diag.diagnosticId,claim.taskId,claim.runId,diag.exitReason,diag.summary,diag.likelyCause,
    JSON.stringify(diag.evidenceItems),diag.suggestedAction,diag.generatedBy,diag.modelRef,diag.createdAt,
   )
  })
 }catch{/* diagnostic storage must not break worker teardown */}
}
