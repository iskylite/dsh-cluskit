// V2 Patch 3 §7.3 — generic MCP asynchronous job takeover.
//
// Semantics (heuristics / model declarations) only *propose* how a tool's
// asynchronous result can be tracked. Whether a job exists and when it ends is
// decided deterministically from a frozen contract and real receipts.
// Nothing in this module knows any MCP server or tool name.
import {randomUUID} from 'node:crypto'
import type {Row,Sql} from './db.ts'

export const MCP_JOB_REF_PREFIX='mcp_job:'
export const MCP_JOB_TRACKER_SESSION='mcp-job-tracker'
export const MCP_JOB_MAX_POLL_ERRORS=5
export const MCP_JOB_MAX_AGENT_PEEKS=2
export type McpJobState='running'|'completed'|'failed'|'cancelled'|'unknown'
export type McpJobTracker='native_task'|'contract'|'declared'
export type AsyncContractSource='heuristic'|'declared'|'manual'
export type AsyncContractState='suggested'|'confirmed'|'disabled'

export interface AsyncContract {
 version:1
 /** JSON paths (relative to the business payload) of the remote job handle. */
 handle:{paths:string[]}
 state:{paths:string[];running:string[];completed:string[];failed:string[];cancelled:string[]}
 /** Same-connection read-only tool; `{handle}` placeholders are substituted. */
 poll:{tool:string;args:Record<string,unknown>}
 intervalMs:number
 maxIntervalMs:number
 timeoutMs:number
}

export const DEFAULT_JOB_STATES={
 running:['RUNNING','PENDING','QUEUED','IN_PROGRESS','INPROGRESS','WORKING','STARTED','SUBMITTED','ACCEPTED','DISPATCHED','PROCESSING','EXECUTING','WAITING','INPUT_REQUIRED'],
 completed:['COMPLETE','COMPLETED','SUCCEEDED','SUCCESS','SUCCESSFUL','DONE','FINISHED','OK','PASSED'],
 failed:['FAILED','FAILURE','ERROR','ERRORED','PARTIAL_FAILED','PARTIALLY_FAILED','TIMEOUT','TIMED_OUT','REJECTED'],
 cancelled:['CANCELED','CANCELLED','ABORTED','STOPPED','KILLED'],
} as const
const HANDLE_KEYS=['task_id','job_id','taskId','jobId','operation_id','operationId','run_id','runId','request_id','requestId','execution_id','executionId','id']
const STATE_KEYS=['state','status','phase','task_state','job_state']
const BLOCKING_ARG=/^(?:wait|wait_ms|waitms|wait_seconds|wait_sec|wait_timeout|timeout|timeout_ms|timeout_seconds|block|blocking|follow|watch|long_poll|longpoll)$/iu
const POLL_NAME=/(?:^|[_\-.])(?:status|get|query|info|poll|describe|show|inspect|state|progress|result)(?:$|[_\-.])/iu
const POLL_SUBJECT=/(?:task|job|operation|op|run|request|execution|workflow|deploy|build)/iu
const HANDLE_PARAM=/^(?:(?:task|job|operation|op|run|request|execution|workflow)[_-]?)?id$|^(?:task|job|operation|run|request|execution)(?:Id|ID)$/u
const DEFAULT_INTERVAL=5000,DEFAULT_MAX_INTERVAL=30000,DEFAULT_TIMEOUT=6*3600*1000

const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)
const strings=(v:unknown,max=64)=>Array.isArray(v)&&v.length<=max&&v.every(x=>typeof x==='string'&&x.length>0&&x.length<=128)
const pathOk=(p:unknown)=>typeof p==='string'&&/^\$(?:\.[A-Za-z_][A-Za-z0-9_\-]*|\[\d{1,4}\])*$/u.test(p)&&p.length<=200
const int=(v:unknown,min:number,max:number,fallback:number)=>Number.isSafeInteger(v)&&Number(v)>=min&&Number(v)<=max?Number(v):fallback

/** Validate and normalize an untrusted contract. Throws `invalid_async_contract`. */
export function normalizeContract(raw:unknown):AsyncContract{
 const bad=():never=>{throw Error('invalid_async_contract')}
 if(!object(raw))return bad()
 const handle=raw.handle,state=raw.state,poll=raw.poll
 if(!object(handle)||!Array.isArray(handle.paths)||!handle.paths.length||handle.paths.length>16||!handle.paths.every(pathOk))return bad()
 if(!object(poll)||typeof poll.tool!=='string'||!/^[A-Za-z0-9_.\-:/]{1,128}$/u.test(poll.tool)||!object(poll.args))return bad()
 const argsText=JSON.stringify(poll.args)
 if(argsText.length>4096||!argsText.includes('{handle}'))return bad()
 const s=object(state)?state:{}
 const statePaths=Array.isArray(s.paths)&&s.paths.length?s.paths:STATE_KEYS.map(k=>'$.'+k)
 if(statePaths.length>16||!statePaths.every(pathOk))return bad()
 const set=(k:keyof typeof DEFAULT_JOB_STATES)=>{
  const v=s[k]
  if(v===undefined)return [...DEFAULT_JOB_STATES[k]]
  if(!strings(v))return bad()
  return (v as string[]).map(x=>x.toUpperCase())
 }
 const intervalMs=int(raw.intervalMs,1000,600000,DEFAULT_INTERVAL)
 return {version:1,handle:{paths:[...handle.paths] as string[]},
  state:{paths:[...statePaths] as string[],running:set('running'),completed:set('completed'),failed:set('failed'),cancelled:set('cancelled')},
  poll:{tool:poll.tool,args:poll.args as Record<string,unknown>},
  intervalMs,maxIntervalMs:Math.max(intervalMs,int(raw.maxIntervalMs,1000,3600000,DEFAULT_MAX_INTERVAL)),
  timeoutMs:int(raw.timeoutMs,60000,7*86400000,DEFAULT_TIMEOUT)}
}

export function readPath(value:unknown,path:string):unknown{
 if(!pathOk(path))return undefined
 let cur:unknown=value
 for(const m of path.slice(1).matchAll(/\.([A-Za-z_][A-Za-z0-9_\-]*)|\[(\d+)\]/gu)){
  if(m[1]!==undefined){if(!object(cur))return undefined;cur=cur[m[1]]}
  else{if(!Array.isArray(cur))return undefined;cur=cur[Number(m[2])]}
 }
 return cur
}
function scalar(v:unknown){return typeof v==='string'&&v.trim()&&v.length<=256?v.trim():typeof v==='number'&&Number.isFinite(v)?String(v):undefined}
export function firstScalar(value:unknown,paths:readonly string[]){for(const p of paths){const v=scalar(readPath(value,p));if(v!==undefined)return v}return undefined}

/** Business payload of an MCP tools/call result: structuredContent, else the first JSON text part. */
export function businessPayload(result:unknown):unknown{
 if(!object(result))return result
 if(result.structuredContent!==undefined)return result.structuredContent
 if(Array.isArray(result.content)){
  for(const part of result.content){
   if(object(part)&&typeof part.text==='string'){
    const t=part.text.trim()
    if(t.startsWith('{')||t.startsWith('['))try{return JSON.parse(t)}catch{/* plain text */}
   }
  }
 }
 return result
}

export function classifyState(contract:AsyncContract,raw:string|undefined):McpJobState|null{
 if(raw===undefined)return null
 const v=raw.toUpperCase().replace(/[\s-]+/gu,'_')
 if(contract.state.running.includes(v))return 'running'
 if(contract.state.completed.includes(v))return 'completed'
 if(contract.state.failed.includes(v))return 'failed'
 if(contract.state.cancelled.includes(v))return 'cancelled'
 return null
}
export function extractJobState(contract:AsyncContract,payload:unknown){
 const remote=firstScalar(payload,contract.state.paths)
 return {remote:remote??null,state:classifyState(contract,remote)}
}

function argStrings(args:unknown,out=new Set<string>(),depth=0){
 if(depth>4)return out
 if(typeof args==='string')out.add(args)
 else if(typeof args==='number')out.add(String(args))
 else if(Array.isArray(args))for(const v of args.slice(0,64))argStrings(v,out,depth+1)
 else if(object(args))for(const v of Object.values(args).slice(0,64))argStrings(v,out,depth+1)
 return out
}
/** A start receipt: handle present, state running, and the call did not merely query that handle. */
export function matchAsyncStart(contract:AsyncContract,payload:unknown,args:unknown){
 const handle=firstScalar(payload,contract.handle.paths)
 if(!handle)return null
 const {state,remote}=extractJobState(contract,payload)
 if(state!=='running')return null
 if(argStrings(args).has(handle))return null
 return {handle,remoteState:remote}
}
/** MCP 2025-11-25 Tasks: CreateTaskResult carries `task.taskId`. */
export function matchNativeTask(result:unknown){
 if(!object(result)||!object(result.task))return null
 const id=scalar(result.task.taskId),status=scalar(result.task.status)
 if(!id)return null
 if(status&&!['working','input_required'].includes(status))return null
 return {handle:id,remoteState:status??'working'}
}
export function nativeTaskState(status:string|undefined):McpJobState|null{
 if(status==='working'||status==='input_required')return 'running'
 if(status==='completed')return 'completed'
 if(status==='failed')return 'failed'
 if(status==='cancelled')return 'cancelled'
 return null
}
export const NATIVE_TASK_CONTRACT:AsyncContract=normalizeContract({version:1,handle:{paths:['$.task.taskId']},state:{paths:['$.status','$.task.status']},poll:{tool:'tasks/get',args:{taskId:'{handle}'}}})

export function fillArgs(template:unknown,handle:string):unknown{
 if(typeof template==='string')return template==='{handle}'?handle:template.split('{handle}').join(handle)
 if(Array.isArray(template))return template.map(v=>fillArgs(v,handle))
 if(object(template))return Object.fromEntries(Object.entries(template).map(([k,v])=>[k,fillArgs(v,handle)]))
 return template
}

export interface InferTool {toolName:string;readOnly:boolean;inputSchema:unknown}
/** Zero-token heuristic: find a same-connection read-only status tool keyed by a job id. */
export function inferAsyncContract(tools:readonly InferTool[],toolName:string):AsyncContract|null{
 const candidates:{tool:string;param:string;score:number}[]=[]
 for(const t of tools){
  if(t.toolName===toolName||!t.readOnly||!object(t.inputSchema))continue
  if(!POLL_NAME.test(t.toolName))continue
  const props=object(t.inputSchema.properties)?t.inputSchema.properties:{}
  const required=new Set(Array.isArray(t.inputSchema.required)?t.inputSchema.required.map(String):[])
  for(const [name,schema] of Object.entries(props)){
   if(!HANDLE_PARAM.test(name))continue
   const type=object(schema)?schema.type:undefined
   if(type!==undefined&&type!=='string'&&!(Array.isArray(type)&&type.includes('string')))continue
   // Other required params would be guessed; a contract never invents values.
   const otherRequired=[...required].filter(r=>r!==name)
   if(otherRequired.length)continue
   let score=0
   if(POLL_SUBJECT.test(t.toolName))score+=2
   if(/status/iu.test(t.toolName))score+=3
   if(required.has(name))score+=1
   if(name!=='id')score+=1
   if(/stream|log|event|watch/iu.test(t.toolName))score-=2
   candidates.push({tool:t.toolName,param:name,score})
  }
 }
 if(!candidates.length)return null
 candidates.sort((a,b)=>b.score-a.score||a.tool.localeCompare(b.tool))
 const best=candidates[0]!
 if(best.score<3)return null
 const camel=best.param.replace(/_([a-z])/gu,(_,c:string)=>c.toUpperCase())
 const paths=[...new Set([best.param,camel,...HANDLE_KEYS])].filter(k=>/^[A-Za-z_][A-Za-z0-9_\-]*$/u.test(k)).map(k=>'$.'+k)
 return normalizeContract({version:1,handle:{paths:paths.slice(0,16)},state:{paths:STATE_KEYS.map(k=>'$.'+k)},poll:{tool:best.tool,args:{[best.param]:'{handle}'}}})
}

/** Bounded human/model-facing summary of a payload; never the full receipt. */
export function summarizePayload(result:unknown,max=600){
 let text=''
 if(object(result)&&Array.isArray(result.content)){
  for(const part of result.content)if(object(part)&&typeof part.text==='string'){text=part.text;break}
 }
 if(!text){try{text=JSON.stringify(businessPayload(result))??''}catch{text=''}}
 text=text.replace(/\s+/gu,' ').trim()
 return text.length>max?text.slice(0,max)+'…':text
}

export function blockingArgs(args:unknown){
 if(!object(args))return false
 return Object.entries(args).some(([k,v])=>BLOCKING_ARG.test(k)&&(v===true||(typeof v==='number'&&v>0)||(typeof v==='string'&&/^\d+$/u.test(v)&&Number(v)>0)))
}

// ---------- persistence ----------
export interface ContractRow {contract:AsyncContract|null;state:AsyncContractState;source:AsyncContractSource;digest:string}
export function asyncContractIn(d:Sql,connectionId:string,toolName:string):ContractRow|undefined{
 const r=d.prepare('SELECT * FROM mcp_tool_async_contracts WHERE connection_id=? AND tool_name=?').get(connectionId,toolName)
 if(!r)return undefined
 let contract:AsyncContract|null=null
 try{contract=r.contract_json===null?null:normalizeContract(JSON.parse(String(r.contract_json)))}catch{contract=null}
 return {contract,state:String(r.state) as AsyncContractState,source:String(r.source) as AsyncContractSource,digest:String(r.definition_digest)}
}
export function saveAsyncContractIn(d:Sql,q:{connectionId:string;toolName:string;digest:string;contract:AsyncContract|null;source:AsyncContractSource;state:AsyncContractState},now:number){
 if(q.state!=='disabled'&&!q.contract)throw Error('invalid_async_contract')
 d.prepare(`INSERT INTO mcp_tool_async_contracts(connection_id,tool_name,definition_digest,contract_json,source,state,hit_count,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)
  ON CONFLICT(connection_id,tool_name) DO UPDATE SET definition_digest=excluded.definition_digest,contract_json=excluded.contract_json,source=excluded.source,state=excluded.state,updated_at=excluded.updated_at`)
  .run(q.connectionId,q.toolName,q.digest,q.contract?JSON.stringify(q.contract):null,q.source,q.state,now,now)
}
export function listAsyncContractsIn(d:Sql,connectionId:string){
 return d.prepare(`SELECT c.tool_name,c.definition_digest,c.contract_json,c.source,c.state,c.hit_count,c.updated_at,t.definition_digest AS current_digest
  FROM mcp_tool_async_contracts c LEFT JOIN mcp_connection_tools t ON t.connection_id=c.connection_id AND t.tool_name=c.tool_name
  WHERE c.connection_id=? ORDER BY c.tool_name`).all(connectionId).map(r=>({toolName:String(r.tool_name),digest:String(r.definition_digest),
   stale:r.current_digest!==r.definition_digest,source:String(r.source),state:String(r.state),hitCount:Number(r.hit_count),updatedAt:Number(r.updated_at),
   contract:r.contract_json===null?null:JSON.parse(String(r.contract_json)) as unknown}))
}

/** The current (non-ended) Worker assignment owning an execution session, if any. */
export function workerAssignmentIn(d:Sql,sessionId:string){
 const r=d.prepare("SELECT task_id,run_id FROM run_assignments WHERE execution_session_id=? AND state<>'ended' ORDER BY rowid DESC LIMIT 1").get(sessionId)
 return r?{taskId:String(r.task_id),runId:String(r.run_id)}:undefined
}

export interface CreateJob {taskId:string;runId:string;sessionId:string;connectionId:string;connectionRevision:number;originCallId:string;originTool:string;handle:string;tracker:McpJobTracker;contract:AsyncContract;remoteState:string|null;summary:string}
export function createMcpJobIn(d:Sql,q:CreateJob,now:number){
 const old=d.prepare('SELECT job_id,version,task_id,state FROM mcp_jobs WHERE connection_id=? AND handle=?').get(q.connectionId,q.handle)
 if(old){
  if(old.task_id!==q.taskId)throw Error('mcp_job_handle_owned_by_other_task')
  return {jobId:String(old.job_id),version:Number(old.version),created:false,state:String(old.state) as McpJobState}
 }
 const jobId=randomUUID()
 d.prepare(`INSERT INTO mcp_jobs(job_id,task_id,run_id,session_id,connection_id,connection_revision,origin_call_id,origin_tool,handle,tracker,contract_json,state,version,remote_state,last_summary,next_poll_at,deadline_at,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,'running',1,?,?,?,?,?,?)`)
  .run(jobId,q.taskId,q.runId,q.sessionId,q.connectionId,q.connectionRevision,q.originCallId,q.originTool,q.handle,q.tracker,JSON.stringify(q.contract),q.remoteState,q.summary.slice(0,1000),now+q.contract.intervalMs,now+q.contract.timeoutMs,now,now)
 if(q.tracker!=='native_task')d.prepare('UPDATE mcp_tool_async_contracts SET hit_count=hit_count+1 WHERE connection_id=? AND tool_name=?').run(q.connectionId,q.originTool)
 return {jobId,version:1,created:true,state:'running' as McpJobState}
}
export function mcpJobIn(d:Sql,jobId:string){return d.prepare('SELECT * FROM mcp_jobs WHERE job_id=?').get(jobId)}
export function runningMcpJobsIn(d:Sql,taskId:string){
 return d.prepare("SELECT job_id,version,handle,origin_tool,deadline_at FROM mcp_jobs WHERE task_id=? AND state='running' ORDER BY created_at LIMIT 8").all(taskId)
  .map(r=>({jobId:String(r.job_id),version:Number(r.version),handle:String(r.handle),originTool:String(r.origin_tool),deadlineAt:Number(r.deadline_at)}))
}
/** Lease due jobs for polling; the CAS on lease_until prevents duplicate pollers. */
export function claimDueMcpJobsIn(d:Sql,now:number,leaseMs:number,limit=8):Row[]{
 const rows=d.prepare("SELECT * FROM mcp_jobs WHERE state='running' AND next_poll_at<=? AND (lease_until IS NULL OR lease_until<=?) ORDER BY next_poll_at LIMIT ?").all(now,now,limit)
 const out:Row[]=[]
 for(const r of rows){
  const u=d.prepare("UPDATE mcp_jobs SET lease_until=? WHERE job_id=? AND state='running' AND (lease_until IS NULL OR lease_until<=?)").run(now+leaseMs,r.job_id!,now)
  if(u.changes)out.push(r)
 }
 return out
}
export function leaseMcpJobIn(d:Sql,jobId:string,now:number,leaseMs:number){
 const u=d.prepare("UPDATE mcp_jobs SET lease_until=? WHERE job_id=? AND state='running' AND (lease_until IS NULL OR lease_until<=?)").run(now+leaseMs,jobId,now)
 return u.changes?d.prepare('SELECT * FROM mcp_jobs WHERE job_id=?').get(jobId):undefined
}
export function recordMcpJobPollIn(d:Sql,jobId:string,q:{state:McpJobState|null;remoteState?:string|null;summary?:string;callId?:string|null;error?:string|null},now:number){
 const r=d.prepare('SELECT * FROM mcp_jobs WHERE job_id=?').get(jobId)
 if(!r||r.state!=='running')return undefined
 let contract:AsyncContract
 try{contract=normalizeContract(JSON.parse(String(r.contract_json)))}catch{contract=NATIVE_TASK_CONTRACT}
 const polls=Number(r.poll_count)+1
 let errors=q.state===null?Number(r.poll_errors)+1:0
 let state:McpJobState=q.state??'running'
 let error=q.error??(q.state===null?'remote_state_unrecognized':null)
 if(state==='running'&&errors>=MCP_JOB_MAX_POLL_ERRORS){state='unknown';error=error??'poll_failed'}
 if(state==='running'&&now>=Number(r.deadline_at)){state='unknown';error='job_timeout'}
 const delay=Math.min(contract.maxIntervalMs,Math.round(contract.intervalMs*Math.pow(1.5,Math.min(polls,12))))
 const settled=state!=='running'
 d.prepare(`UPDATE mcp_jobs SET state=?,remote_state=coalesce(?,remote_state),last_summary=coalesce(?,last_summary),last_poll_call_id=coalesce(?,last_poll_call_id),last_poll_error=?,
  poll_count=?,poll_errors=?,next_poll_at=?,lease_until=NULL,updated_at=?,settled_at=? WHERE job_id=? AND state='running'`)
  .run(state,q.remoteState??null,q.summary?q.summary.slice(0,1000):null,q.callId??null,error,polls,errors,now+delay,now,settled?now:null,jobId)
 return {state,settled}
}
export interface McpJobOutcome {settled:boolean;outcome:'succeeded'|'failed'|'unknown';reason?:string;summary?:Record<string,unknown>}
export function mcpJobWaitOutcomeIn(d:Sql,targetRef:string,targetVersion:number):McpJobOutcome|null{
 if(!targetRef.startsWith(MCP_JOB_REF_PREFIX))return null
 const r=d.prepare('SELECT * FROM mcp_jobs WHERE job_id=?').get(targetRef.slice(MCP_JOB_REF_PREFIX.length))
 if(!r||Number(r.version)!==targetVersion)return null
 const state=String(r.state)
 const summary={jobId:String(r.job_id),handle:String(r.handle),originTool:String(r.origin_tool),state,remoteState:r.remote_state??null,
  lastSummary:r.last_summary??null,lastPollCallId:r.last_poll_call_id??null,lastPollError:r.last_poll_error??null,originCallId:String(r.origin_call_id)}
 if(state==='running')return {settled:false,outcome:'unknown',summary}
 return {settled:true,outcome:state==='completed'?'succeeded':state==='unknown'?'unknown':'failed',reason:String(r.last_poll_error??state),summary}
}
/** A running job of this task whose handle appears in the given call arguments. */
export function trackedJobForArgsIn(d:Sql,taskId:string,connectionId:string,args:unknown){
 const values=argStrings(args)
 if(!values.size)return undefined
 for(const r of d.prepare("SELECT * FROM mcp_jobs WHERE task_id=? AND connection_id=? AND state='running' LIMIT 16").all(taskId,connectionId)){
  if(values.has(String(r.handle)))return r
 }
 return undefined
}
export function notePeekIn(d:Sql,jobId:string){d.prepare('UPDATE mcp_jobs SET agent_peeks=agent_peeks+1 WHERE job_id=?').run(jobId)}
export function readMcpJobsForTaskIn(d:Sql,taskId:string,limit=5){
 return d.prepare('SELECT job_id,handle,origin_tool,tracker,state,remote_state,last_summary,last_poll_error,poll_count,created_at,updated_at,settled_at FROM mcp_jobs WHERE task_id=? ORDER BY created_at DESC LIMIT ?').all(taskId,limit)
}
