// V2 Patch 3 §7.3 — runtime takeover of asynchronous jobs started by direct
// Worker MCP calls. Server-agnostic: detection relies on frozen async
// contracts (L1), MCP native Tasks (L0) or validated Worker declarations (L2).
import {
 MCP_JOB_MAX_AGENT_PEEKS,MCP_JOB_REF_PREFIX,NATIVE_TASK_CONTRACT,asyncContractIn,blockingArgs,businessPayload,claimDueMcpJobsIn,createMcpJobIn,leaseMcpJobIn,
 extractJobState,fillArgs,inferAsyncContract,matchAsyncStart,matchNativeTask,nativeTaskState,normalizeContract,notePeekIn,recordMcpJobPollIn,
 riskTier,saveAsyncContractIn,summarizePayload,trackedJobForArgsIn,workerAssignmentIn,DEFAULT_JOB_STATES,
 type AsyncContract,type McpJobState,type McpJobTracker as TrackerKind,type OpsStore,
} from '@cluskit/plugin-ops-store'

type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
export interface BackgroundJob {jobRef:string;handle:string;pollTool:string;tracker:TrackerKind;hint:string}
export interface JobToolRef {connectionId:string;revision:number;toolName:string;digest:string}
export interface JobTrackerPorts {
 /** Read-only poll through the Gateway manual channel; returns the scrubbed full result. */
 poll(connectionId:string,toolName:string,args:Record<string,unknown>,signal:AbortSignal):Promise<{callId:string;value:unknown}>
 /** MCP native Tasks `tasks/get`. */
 nativeGet(connectionId:string,taskId:string,signal:AbortSignal):Promise<unknown>
 timeoutMs:number
}
export interface DeclareJob {callId:string;handle:string;pollTool:string;pollArgs:Record<string,unknown>;statePaths?:string[];running?:string[];completed?:string[];failed?:string[];cancelled?:string[];timeoutMs?:number}

const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)
const fail=(msg:string):never=>{throw new Error(msg)}

export function jobHint(jobRef:string,handle:string,pollTool:string,version=1){
 return `【后台作业已接管】运行时已登记 ${jobRef}（远端句柄 ${handle}），将自动以只读工具 ${pollTool} 轮询直到终态，无需也不允许在本回合内循环查询该作业。`+
  `请立即调用 assistant_worker_report({requestKey:"wait-${handle.slice(0,40)}",kind:"waiting",summary:"<一句话说明已发起的操作>",waits:[{kind:"external_operation",targetRef:"${jobRef}",targetVersion:${version}}]}) 结束本回合；`+
  `作业结束（成功、失败或无法确认）后运行时会自动续跑，并在恢复上下文 waitEvidence.outcomeSummary 中带回远端状态与摘要，届时再按需读取一次结果并汇报。`
}

/** Locate a JSON path whose scalar value equals the handle (depth-bounded). */
export function findHandlePath(payload:unknown,handle:string):string|undefined{
 const queue:[unknown,string,number][]=[[payload,'$',0]]
 while(queue.length){
  const [v,p,depth]=queue.shift()!
  if((typeof v==='string'||typeof v==='number')&&String(v)===handle&&p!=='$')return p
  if(depth>=5)continue
  if(Array.isArray(v))v.slice(0,32).forEach((x,i)=>queue.push([x,`${p}[${i}]`,depth+1]))
  else if(object(v))for(const [k,x] of Object.entries(v).slice(0,64))if(/^[A-Za-z_][A-Za-z0-9_\-]*$/u.test(k))queue.push([x,`${p}.${k}`,depth+1])
 }
 return undefined
}

function toolRowsIn(d:Tx,connectionId:string){
 return d.prepare('SELECT tool_name,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NULL').all(connectionId)
}
const isRead=(r:Record<string,unknown>)=>riskTier({toolName:String(r.tool_name),readOnlyHint:r.read_only_hint===1,destructiveHint:r.destructive_hint===1})==='read'
const pollable=(r:Record<string,unknown>|undefined)=>!!r&&isRead(r)&&r.authorized===1&&['read_only','manual_debug_only'].includes(String(r.authorized_mode))

export class McpJobTracker {
 private timer:ReturnType<typeof setInterval>|undefined
 private polling=false
 private stopped=false
 constructor(private db:Store,private ports:JobTrackerPorts){}
 start(intervalMs=2000){
  if(this.timer)return
  this.timer=setInterval(()=>{void this.pollDue()},intervalMs)
  this.timer.unref?.()
 }
 stop(){this.stopped=true;clearInterval(this.timer);this.timer=undefined}

 /** L0/L1 detection after a successful direct Worker call. Never throws. */
 detect(sessionId:string,q:JobToolRef,args:unknown,value:unknown,callId:string):BackgroundJob|undefined{
  try{
   return this.db.writeTx(d=>{
    const owner=workerAssignmentIn(d,sessionId)
    if(!owner)return undefined
    const now=Date.now()
    const native=matchNativeTask(value)
    let tracker:TrackerKind,contract:AsyncContract,match:{handle:string;remoteState:string|null}|null
    if(native){tracker='native_task';contract=NATIVE_TASK_CONTRACT;match=native}
    else{
     const found=this.contractIn(d,q,now)
     if(!found)return undefined
     contract=found
     match=matchAsyncStart(contract,businessPayload(value),args)
     tracker='contract'
     if(!match)return undefined
     const poll=toolRowsIn(d,q.connectionId).find(r=>String(r.tool_name)===contract.poll.tool)
     if(!pollable(poll))return undefined
    }
    const job=createMcpJobIn(d,{taskId:owner.taskId,runId:owner.runId,sessionId,connectionId:q.connectionId,connectionRevision:q.revision,originCallId:callId,
     originTool:q.toolName,handle:match.handle,tracker,contract,remoteState:match.remoteState,summary:summarizePayload(value)},now)
    if(job.state!=='running')return undefined
    const jobRef=MCP_JOB_REF_PREFIX+job.jobId
    return {jobRef,handle:match.handle,pollTool:contract.poll.tool,tracker,hint:jobHint(jobRef,match.handle,contract.poll.tool,job.version)}
   })
  }catch{return undefined}
 }

 /** Current usable contract for a tool, inferring (zero-token) when missing or stale. */
 private contractIn(d:Tx,q:JobToolRef,now:number):AsyncContract|undefined{
  const row=asyncContractIn(d,q.connectionId,q.toolName)
  if(row&&row.digest===q.digest)return row.state==='disabled'?undefined:row.contract??undefined
  if(row&&row.source==='manual')return undefined
  const tools=toolRowsIn(d,q.connectionId).map(r=>{let inputSchema:unknown={};try{inputSchema=JSON.parse(String(r.input_schema_json))}catch{/* invalid schema */}return {toolName:String(r.tool_name),readOnly:isRead(r),inputSchema}})
  const inferred=inferAsyncContract(tools,q.toolName)
  saveAsyncContractIn(d,{connectionId:q.connectionId,toolName:q.toolName,digest:q.digest,contract:inferred,source:'heuristic',state:inferred?'suggested':'disabled'},now)
  return inferred??undefined
 }

 /** Deny blocking or repeated in-turn queries of a job the runtime already tracks. */
 guard(sessionId:string,connectionId:string,args:unknown):string|null{
  try{
   return this.db.writeTx(d=>{
    const owner=workerAssignmentIn(d,sessionId)
    if(!owner)return null
    const job=trackedJobForArgsIn(d,owner.taskId,connectionId,args)
    if(!job)return null
    const jobRef=MCP_JOB_REF_PREFIX+String(job.job_id)
    if(blockingArgs(args)||Number(job.agent_peeks)>=MCP_JOB_MAX_AGENT_PEEKS)
     return 'mcp_job_tracked: 该远端作业已由运行时后台接管，禁止在回合内阻塞等待或反复查询。'+jobHint(jobRef,String(job.handle),JSON.parse(String(job.contract_json)).poll?.tool??'poll',Number(job.version))
    notePeekIn(d,String(job.job_id))
    return null
   })
  }catch{return null}
 }

 /** L2: a Worker declares an async job it recognised semantically; the runtime verifies facts. */
 async declare(sessionId:string,q:DeclareJob,readCall:(callId:string)=>{value:unknown;text:string}|undefined):Promise<{jobRef:string;version:number;state:McpJobState;remoteState:string|null;created:boolean;hint:string}>{
  if(typeof q.handle!=='string'||!q.handle.trim()||q.handle.length>256)fail('mcp_job_invalid_handle')
  const handle=q.handle.trim()
  const call=this.db.readTx(d=>d.prepare("SELECT call_id,connection_id,connection_revision,tool_name,definition_digest,status FROM mcp_connection_calls WHERE call_id=? AND session_id=?").get(q.callId,sessionId))
  if(!call)return fail('mcp_job_call_not_found')
  if(call.status!=='ok')fail('mcp_job_call_not_successful')
  const receipt=readCall(q.callId)
  if(!receipt||!receipt.text.includes(handle))fail('mcp_job_handle_not_in_receipt')
  const connectionId=String(call.connection_id)
  const payload=businessPayload(receipt!.value)
  const handlePath=findHandlePath(payload,handle)
  const replace=(v:unknown):unknown=>typeof v==='string'?(v===handle?'{handle}':v):Array.isArray(v)?v.map(replace):object(v)?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,replace(x)])):v
  const pollArgs=replace(q.pollArgs) as Record<string,unknown>
  const contract=normalizeContract({version:1,handle:{paths:handlePath?[handlePath]:['$.task_id','$.job_id','$.id']},
   state:{...(q.statePaths?.length?{paths:q.statePaths}:{}),...(q.running?{running:q.running}:{}),...(q.completed?{completed:q.completed}:{}),...(q.failed?{failed:q.failed}:{}),...(q.cancelled?{cancelled:q.cancelled}:{})},
   poll:{tool:q.pollTool,args:pollArgs},...(q.timeoutMs?{timeoutMs:q.timeoutMs}:{})})
  const created=this.db.writeTx(d=>{
   const owner=workerAssignmentIn(d,sessionId)
   if(!owner)return fail('mcp_job_scope_denied')
   if(q.pollTool===String(call.tool_name))fail('mcp_job_poll_tool_is_origin')
   const poll=toolRowsIn(d,connectionId).find(r=>String(r.tool_name)===q.pollTool)
   if(!poll)fail('mcp_job_poll_tool_not_in_connection')
   if(!pollable(poll))fail('mcp_job_poll_tool_not_read_only')
   const now=Date.now()
   const job=createMcpJobIn(d,{taskId:owner.taskId,runId:owner.runId,sessionId,connectionId,connectionRevision:Number(call.connection_revision),originCallId:q.callId,
    originTool:String(call.tool_name),handle,tracker:'declared',contract,remoteState:null,summary:summarizePayload(receipt!.value)},now)
   if(job.created)d.prepare('UPDATE mcp_jobs SET next_poll_at=? WHERE job_id=?').run(now,job.jobId)
   return job
  })
  // Probe once so a wrong declaration fails fast instead of silently timing out.
  let state=created.state,remoteState:string|null=null
  if(created.created){
   const row=this.db.writeTx(d=>leaseMcpJobIn(d,created.jobId,Date.now(),this.ports.timeoutMs+30000))
   if(row){
    const r=await this.pollOne(row)
    if(!r.recognized){
     // A declaration whose poll cannot yield a recognisable state would only time out later; reject it now.
     this.db.writeTx(d=>d.prepare("DELETE FROM mcp_jobs WHERE job_id=? AND NOT EXISTS(SELECT 1 FROM run_wait_members WHERE target_ref=?)").run(created.jobId,MCP_JOB_REF_PREFIX+created.jobId))
     fail('mcp_job_state_unrecognized: 试探查询未能从 '+q.pollTool+' 回执中识别作业状态'+(r.error?'（'+r.error+'）':'')+'；请核对 pollArgs，或通过 statePaths 与 running/completed/failed 取值显式声明状态字段。回执摘要：'+(r.summary??'').slice(0,300))
    }
    state=r.state;remoteState=r.remoteState
   }
   // Precipitate a reusable suggestion (only after a verified probe) so the next identical start is taken over automatically.
   if(handlePath)this.db.writeTx(d=>{
    const existing=asyncContractIn(d,connectionId,String(call.tool_name))
    const digest=typeof call.definition_digest==='string'&&call.definition_digest?call.definition_digest:String(toolRowsIn(d,connectionId).find(r=>String(r.tool_name)===String(call.tool_name))?.definition_digest??'')
    if(digest&&(!existing||existing.state==='disabled'&&existing.source==='heuristic'||existing.digest!==digest&&existing.source!=='manual'))
     saveAsyncContractIn(d,{connectionId,toolName:String(call.tool_name),digest,contract,source:'declared',state:'suggested'},Date.now())
   })
  }
  const jobRef=MCP_JOB_REF_PREFIX+created.jobId
  return {jobRef,version:created.version,state,remoteState,created:created.created,hint:state==='running'?jobHint(jobRef,handle,q.pollTool,created.version):'作业已处于终态（'+state+'），可直接读取结果并汇报，无需挂起等待。'}
 }

 async pollDue(){
  if(this.polling||this.stopped)return
  this.polling=true
  try{
   try{if(this.db.getRuntimeState().recovery_quarantine!==0)return}catch{return}
   let rows:Record<string,unknown>[]=[]
   try{rows=this.db.writeTx(d=>claimDueMcpJobsIn(d,Date.now(),this.ports.timeoutMs+30000,8))}catch{return}
   await Promise.all(rows.map(r=>this.pollOne(r).catch(()=>undefined)))
  }finally{this.polling=false}
 }

 private async pollOne(row:Record<string,unknown>):Promise<{state:McpJobState;remoteState:string|null;recognized:boolean;error:string|null;summary?:string}>{
  const jobId=String(row.job_id),handle=String(row.handle),connectionId=String(row.connection_id)
  let state:McpJobState|null=null,remoteState:string|null=null,summary:string|undefined,callId:string|null=null,error:string|null=null
  const signal=AbortSignal.timeout(this.ports.timeoutMs)
  try{
   if(row.tracker==='native_task'){
    const value=await this.ports.nativeGet(connectionId,handle,signal)
    const status=object(value)?(typeof value.status==='string'?value.status:object(value.task)&&typeof value.task.status==='string'?value.task.status:undefined):undefined
    remoteState=status??null;state=nativeTaskState(status)
    summary=object(value)&&typeof value.statusMessage==='string'?value.statusMessage.slice(0,600):status
   }else{
    const contract=normalizeContract(JSON.parse(String(row.contract_json)))
    const args=fillArgs(contract.poll.args,handle) as Record<string,unknown>
    const out=await this.ports.poll(connectionId,contract.poll.tool,args,signal)
    callId=out.callId
    const extracted=extractJobState(contract,businessPayload(out.value))
    state=extracted.state;remoteState=extracted.remote;summary=summarizePayload(out.value)
   }
  }catch(e){
   const err=e as {code?:unknown;message?:unknown}
   error=String(typeof err?.code==='string'?err.code:typeof err?.message==='string'?err.message:'poll_failed').slice(0,200)
   callId=typeof (e as {callId?:unknown})?.callId==='string'?String((e as {callId:string}).callId):null
  }
  const r=this.db.writeTx(d=>recordMcpJobPollIn(d,jobId,{state,remoteState,...(summary!==undefined?{summary}:{}),callId,error},Date.now()))
  return {state:r?.state??state??'running',remoteState,recognized:state!==null,error,...(summary!==undefined?{summary}:{})}
 }
}

export const defaultJobStates=DEFAULT_JOB_STATES
