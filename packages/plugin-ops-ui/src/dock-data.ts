import {createHash} from 'node:crypto'
import {assertAssistantDisplayIn,assertTaskAssistantIn,deriveTaskDisplayState,resolveDiscoveryScope,draftDescription,type OpsStore} from '@cluskit/plugin-ops-store'
import type {CluskitOps} from '@cluskit/plugin-cluskit-ops'
import type {Ledger} from '@cluskit/plugin-cluster-ledger'
import {discoveryHint} from './dock-discovery.ts'
import {chartSnapshot} from './chart-projection.ts'
import {extractV2BenchProjection} from './bench-parser.ts'
import type {BenchmarkChartSnapshot} from './chart-contract.ts'
import {assertAssistant} from './policy.ts'
import type {AssetState,DockAsset,DockBenchProjection,DockBenchmark,DockConfigItem,DockCoverage,DockDeliveryProjection,DockDenominator,DockExecution,DockIncidentGraph,DockInspection,DockOperation,DockOriginal,DockOverview,DockPoll,DockPollInput,DockRawLogSource,DockReceipt,DockReceipts,DockRevision,DockStep,DockTarget,DockTopology,ExternalJobSnapshot} from './dock-contract.ts'

type Store=Pick<OpsStore,'readTx'>
type Tx=Parameters<Parameters<Store['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
type Engine=Pick<CluskitOps,'pollOperation'|'coverage'|'readOriginal'>&Partial<Pick<CluskitOps,'configTemplates'>>&{revisions?:Pick<CluskitOps['revisions'],'retestOriginIn'>&Partial<Pick<CluskitOps['revisions'],'readPodCoverageIn'>>;chartProgress?(taskId:string,operationId:string,signal?:AbortSignal):Promise<unknown>}
type Topology=Pick<Ledger['topology'],'snapshot'>
const states:readonly AssetState[]=['pending_admission','pending_review','pending_identity','pending_debug','debugging','pending_delivery','in_service','maintenance','retired']
const workloadArgs=new Set(['benchmark','device','mode','protocol','timeout','iterations','group_size','percent','trace','dcu','fanout','numa','alg','ibperf_hcas','ibperf_runtime'])
const fail=(reason:string):never=>{throw Error(reason)}
const field=(v:unknown,limit=200)=>String(v??'').replace(/[\x00-\x1f\x7f]/gu,' ').slice(0,limit)
const incidentNote=(v:unknown)=>{
 if(typeof v!=='string'||!v)return null
 if(/-----BEGIN [^-\r\n]+PRIVATE KEY-----/u.test(v))return '[凭据已隐藏]'
 return field(v,360).replace(/(\b(?:password|token|secret|authorization|api[_-]?key)\s*[=:]\s*|Bearer\s+)[^\s,;]+/giu,'$1[已隐藏]')
}
const nullable=(v:unknown)=>typeof v==='string'&&v?field(v):null
const when=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:null
const number=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:0
function readExternalJobsIn(tx:Tx,taskId:string):ExternalJobSnapshot[]{
 const jobs:ExternalJobSnapshot[]=[]
 try{
  const leases=tx.prepare(`SELECT l.lease_id,l.remote_scan_id,l.provider_id,l.version,l.outcome_unknown,l.scheduled_at_utc,l.submitted_at,l.settled_at,l.coverage,l.binding_json,
    o.status AS occ_status,o.reason AS occ_reason,o.observation_count,o.finished_at,
    coalesce(c.display_name,c.name,l.provider_id,'MCP') AS provider_name
   FROM discovery_scan_leases l
   LEFT JOIN discovery_occurrences o ON o.lease_id=l.lease_id
   LEFT JOIN mcp_connections c ON c.id=l.provider_id
   WHERE l.plan_id=? ORDER BY l.scheduled_at_utc DESC,l.rowid DESC LIMIT 5`).all('once:'+taskId)
  for(const l of leases){
   const leaseId=String(l.lease_id)
   const settled=l.settled_at!==null&&l.settled_at!==undefined
   const occStatus=typeof l.occ_status==='string'?l.occ_status:''
   const reason=typeof l.occ_reason==='string'&&l.occ_reason?l.occ_reason:null
   const state:ExternalJobSnapshot['state']=settled?(occStatus==='completed'?'completed':'failed'):Number(l.outcome_unknown)===1?'unknown':'running'
   const startedAt=number(l.submitted_at??l.scheduled_at_utc)
   const updatedAt=number(l.finished_at??l.settled_at??l.submitted_at??l.scheduled_at_utc)
   let targetCount:number|undefined
   try{
    const parsed=JSON.parse(String(l.binding_json??'{}')) as {scope?:{targets?:unknown[]}}
    if(Array.isArray(parsed.scope?.targets))targetCount=parsed.scope.targets.length
   }catch{}
   const obsCount=number(l.observation_count)
   const recentLines:ExternalJobSnapshot['recentLines']=[]
   if(l.remote_scan_id)recentLines.push({at:startedAt,level:'info',text:`远端作业已受理：${String(l.remote_scan_id)}`})
   if(state==='running')recentLines.push({at:updatedAt,level:'info',text:`后台查询进度中（第 ${number(l.version)} 次）`})
   if(state==='unknown')recentLines.push({at:updatedAt,level:'warn',text:reason?`回执异常待重试：${reason}`:'暂未拿到最终结果，等待下一轮自动查询'})
   if(state==='failed')recentLines.push({at:updatedAt,level:'error',text:`作业失败终止：${reason??'unknown_error'}`})
   if(state==='completed')recentLines.push({at:updatedAt,level:'ok',text:`已完成，共采集 ${obsCount} 条观察记录`})
   jobs.push({
    waitId:'discovery_lease:'+leaseId,
    sourceKind:'discovery_lease',
    remoteJobId:typeof l.remote_scan_id==='string'&&l.remote_scan_id?l.remote_scan_id:null,
    providerName:field(l.provider_name||'MCP',64),
    state,reason,startedAt,updatedAt,
    pollCount:number(l.version),
    ...(targetCount&&targetCount>0?{progress:{done:state==='completed'?targetCount:Math.min(obsCount,targetCount),total:targetCount}}:{}),
    recentLines,
   })
  }
 }catch{}
 try{
  const ops=tx.prepare(`SELECT o.operation_id,o.kind,o.remote_job_id,o.effect_state,o.created_at,o.last_poll_at,o.provider_id,
    w.wait_id,w.closed_at,
    coalesce(c.display_name,c.name,o.provider_id,'MCP') AS provider_name
   FROM ops_operations o
   LEFT JOIN ops_waits w ON w.operation_id=o.operation_id
   LEFT JOIN mcp_connections c ON c.id=o.provider_id
   WHERE o.task_id=? AND o.kind!='publication' ORDER BY o.created_at DESC LIMIT 5`).all(taskId)
  for(const o of ops){
   const eff=String(o.effect_state??'unknown')
   const state:ExternalJobSnapshot['state']=eff==='completed'?'completed':eff==='failed'?'failed':eff==='unknown'?'unknown':'running'
   const startedAt=number(o.created_at),updatedAt=number(o.last_poll_at??o.created_at)
   const level=state==='completed'?'ok':state==='failed'?'error':state==='unknown'?'warn':'info'
   jobs.push({
    waitId:typeof o.wait_id==='string'&&o.wait_id?o.wait_id:String(o.operation_id),
    sourceKind:'ops_operation',
    remoteJobId:typeof o.remote_job_id==='string'&&o.remote_job_id?o.remote_job_id:null,
    providerName:field(o.provider_name||'MCP',64),
    state,reason:eff,startedAt,updatedAt,
    recentLines:[{at:updatedAt,level,text:`${field(o.kind,40)} · ${receiptText[eff]??eff}`}],
   })
  }
 }catch{}
 // V2 Patch 3 §7.3: runtime-owned MCP jobs started by direct Worker calls.
 try{
  const rows=tx.prepare(`SELECT j.job_id,j.handle,j.origin_tool,j.state,j.remote_state,j.last_summary,j.last_poll_error,j.poll_count,j.created_at,j.updated_at,
    coalesce(c.display_name,c.name,j.connection_id,'MCP') AS provider_name
   FROM mcp_jobs j LEFT JOIN mcp_connections c ON c.id=j.connection_id
   WHERE j.task_id=? ORDER BY j.created_at DESC LIMIT 5`).all(taskId)
  for(const j of rows){
   const raw=String(j.state)
   const state:ExternalJobSnapshot['state']=raw==='completed'?'completed':raw==='failed'||raw==='cancelled'?'failed':raw==='unknown'?'unknown':'running'
   const startedAt=number(j.created_at),updatedAt=number(j.updated_at??j.created_at)
   const level=state==='completed'?'ok':state==='failed'?'error':state==='unknown'?'warn':'info'
   const remote=typeof j.remote_state==='string'&&j.remote_state?field(j.remote_state,40):null
   const recentLines:ExternalJobSnapshot['recentLines']=[{at:startedAt,level:'info',text:`${field(j.origin_tool,60)} · 远端作业已受理：${field(j.handle,80)}`}]
   if(remote||j.last_poll_error)recentLines.push({at:updatedAt,level,text:remote?`远端状态 ${remote}`:`轮询异常：${field(j.last_poll_error,120)}`})
   if(typeof j.last_summary==='string'&&j.last_summary&&state!=='running')recentLines.push({at:updatedAt,level,text:field(j.last_summary,200)})
   jobs.push({
    waitId:'mcp_job:'+String(j.job_id),
    sourceKind:'mcp_job',
    remoteJobId:field(j.handle,120),
    providerName:field(j.provider_name||'MCP',64),
    state,reason:remote??(typeof j.last_poll_error==='string'?field(j.last_poll_error,80):raw),startedAt,updatedAt,
    pollCount:number(j.poll_count),
    recentLines,
   })
  }
 }catch{}
 return jobs
}
const receiptText:Record<string,string>={
 running:'远端作业运行中',accepted:'远端已受理，等待开始',dispatched:'请求已发出，等待远端确认',prepared:'已保存，等待执行',queued:'远端排队中',
 completed:'已完成',failed:'已失败',cancelled:'已取消',not_found:'远端未查到该作业',unknown:'暂未获取到明确结果',
}
const outcome=(v:unknown)=>{const k=String(v);return Object.hasOwn(receiptText,k)?k:'unknown'}
const task=(tx:Tx,q:DockTarget)=>{
 assertAssistant(tx,q.sessionId)
 return assertTaskAssistantIn(tx,q.sessionId,q.taskId)
}
// A task may consume several runs; the newest recorded cause describes the
// current execution. Absence of a run stays unknown, never a guessed trigger.
function scheduleSuffix(scope:unknown){
 try{
  const value=JSON.parse(String(scope)) as {scheduleId?:unknown}
  if(typeof value.scheduleId!=='string'||!value.scheduleId)return ''
  const name=value.scheduleId.startsWith('task-observation:')?'定时观察':value.scheduleId
  const safe=field(name,40).trim()
  return safe?' · '+safe:''
 }catch{return ''}
}
function formatDurationMs(ms:number):string{
 if(!Number.isFinite(ms)||ms<=0)return '—'
 if(ms<1000)return `${Math.round(ms)}ms`
 if(ms<60_000)return `${(ms/1000).toFixed(ms<10_000?1:0)}s`
 const min=Math.floor(ms/60_000),sec=Math.round((ms%60_000)/1000)
 return sec?`${min}m${sec}s`:`${min}m`
}
function inferScopeLabel(tx:Tx,taskId:string,r:Row):string{
 const raw=field(r.scope_label,80).trim()
 if(raw&&raw!=='global')return raw
 try{
  const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(taskId,r.current_contract_revision??1)
  if(typeof rev?.contract_json==='string'){
   const c=JSON.parse(rev.contract_json) as {targets?:unknown;clusterScope?:unknown;business?:{targets?:unknown};requirements?:unknown}
   const list=Array.isArray(c.targets)?c.targets:Array.isArray(c.business?.targets)?c.business.targets:[]
   const clean=list.map(x=>typeof x==='string'?x.trim():'').filter(Boolean)
   if(clean.length)return field(clean.slice(0,4).join(', ')+(clean.length>4?` 等 ${clean.length} 项`:''),80)
   if(typeof c.clusterScope==='string'&&c.clusterScope.trim()&&c.clusterScope.trim()!=='global')return field(c.clusterScope.trim(),80)
   const reqText=`${String(c.requirements??'')} ${String(r.title??'')}`
   const nodesetMatch=reqText.match(/\bp\[[\d,-]+\]c\[[\d,-]+\]|\bp\d+c\d+(?:[\/,-]\d+)*(?:,\s*p\d+c\d+)*/i)
   if(nodesetMatch)return field(nodesetMatch[0],80)
  }
 }catch{}
 try{
  const callRow=tx.prepare(`SELECT c.args_redacted_json,c.connection_name FROM mcp_connection_calls c
   WHERE c.session_id IN (SELECT DISTINCT execution_session_id FROM run_assignments WHERE task_id=?)
   ORDER BY c.rowid DESC LIMIT 5`).all(taskId)
  for(const cr of callRow){
   if(typeof cr.args_redacted_json==='string'){
    try{
     const args=JSON.parse(cr.args_redacted_json) as Record<string,unknown>
     const tgt=args.nodes??args.targets??args.target??args.hosts??args.host??args.nodelist
     if(typeof tgt==='string'&&tgt.trim())return field(tgt.trim(),80)
     if(Array.isArray(tgt)&&tgt.length){
      const s=tgt.map(x=>typeof x==='string'?x.trim():'').filter(Boolean).slice(0,4).join(', ')
      if(s)return field(s,80)
     }
    }catch{}
   }
  }
  const conn=callRow.find(x=>typeof x.connection_name==='string'&&x.connection_name.trim())
  if(conn)return field(String(conn.connection_name).trim(),80)
 }catch{}
 return '全局'
}
function executionOf(tx:Tx,taskId:string,r:Row):DockExecution|undefined{
 const runs=tx.prepare('SELECT cause_kind,cause_ref FROM task_runs WHERE task_id=? ORDER BY created_at DESC,run_id DESC LIMIT 12').all(taskId)
 const resolveTrigger=(row:Row|undefined):{trigger:DockExecution['trigger'];triggerLabel:string;scheduleRevision?:number}=>{
  const kind=row?field(row.cause_kind):''
  if(kind==='admission')return {trigger:'user',triggerLabel:'对话委托'}
  if(kind==='task_input')return {trigger:'user',triggerLabel:'对话补充'}
  if(kind==='revision')return {trigger:'user',triggerLabel:'任务修订'}
  if(kind==='pending_inputs')return {trigger:'user',triggerLabel:'待处理输入'}
  if(kind==='source_input'){
   const d=tx.prepare('SELECT p.kind,p.scope_json FROM source_deliveries d JOIN source_ports p ON p.source_id=d.source_id WHERE d.delivery_id=?').get(field(row?.cause_ref))
   if(d&&field(d.kind)==='schedule'){
    const v=tx.prepare('SELECT revision FROM assistant_schedule_versions WHERE task_id=? ORDER BY revision DESC LIMIT 1').get(taskId)
    return {trigger:'schedule',triggerLabel:'定时触发'+scheduleSuffix(d.scope_json),...(v?{scheduleRevision:number(v.revision)}:{})}
   }
   if(d)return {trigger:'external',triggerLabel:'外部来源'}
  }
  return {trigger:'unknown',triggerLabel:'未知来源'}
 }
 let resolved=resolveTrigger(runs[0])
 if(resolved.trigger==='unknown'&&runs.length>1){
  for(const prev of [...runs].reverse()){
   const candidate=resolveTrigger(prev)
   if(candidate.trigger!=='unknown'){resolved=candidate;break}
  }
 }
 if(resolved.trigger==='unknown'&&r.session_id){
  // V2 tasks owned by an assistant session originate from user conversation or follow-up turns.
  resolved={trigger:'user',triggerLabel:'对话委托'}
 }
 const {trigger,triggerLabel,scheduleRevision}=resolved
 const scopeLabel=inferScopeLabel(tx,taskId,r)
 return {trigger,triggerLabel,basisLabel:trigger==='schedule'&&scheduleRevision?`定时计划 · 第 ${scheduleRevision} 版`:`任务约定 · 第 ${number(r.revision)} 版`,scopeLabel}
}
type NhcHealth='healthy'|'unhealthy'|'unknown'
const nhcStatus:Record<NhcHealth,string>={healthy:'已核实',unhealthy:'未通过',unknown:'结果未知'}
/**
 * The latest independent NHC evidence recorded for the task's own target after
 * the task was created. Addresses stay opaque labels; the panel shows the
 * recorded time so a later check is never read as this task's dispatch.
 */
function inspectionOf(tx:Tx,r:Row,refs:(string|undefined)[]):DockInspection|undefined{
 const created=when(r.created_at)
 if(created===null)return undefined
 const unique=[...new Set(refs.filter((ref):ref is string=>typeof ref==='string'&&ref.length>0))]
 for(const ref of unique){
  const e=tx.prepare(`SELECT checked_at,details_json,evidence_call_id FROM nhc_evidences
   WHERE target_ref=? AND checked_at>=? ORDER BY checked_at DESC,evidence_id DESC LIMIT 1`).get(ref,created)
  if(!e)continue
  let details:unknown
  try{details=JSON.parse(String(e.details_json))}catch{continue}
  if(!details||typeof details!=='object'||Array.isArray(details))continue
  const raw=Array.isArray((details as {items?:unknown}).items)?(details as {items:unknown[]}).items:[]
  const nodes:DockInspection['nodes']=raw.flatMap(item=>{
   if(!item||typeof item!=='object')return []
   const address=(item as {address?:unknown}).address,health=(item as {health?:unknown}).health
   if(typeof address!=='string'||!address||!['healthy','unhealthy','unknown'].includes(String(health)))return []
   const h=String(health) as NhcHealth
   return [{ref:field(address,80),label:field(address,80),health:h,status:nhcStatus[h]}]
  })
  if(!nodes.length)continue
  // "已核实" counts nodes with a definite recorded result; an unhealthy check
  // is verified evidence, not a missing one.
  const healthy=nodes.filter(node=>node.health==='healthy').length
  const unhealthy=nodes.filter(node=>node.health==='unhealthy').length
  const unknown=nodes.length-healthy-unhealthy
  // "已核实" counts nodes with a definite recorded result; an unhealthy check
  // is verified evidence, not a missing one.
  const verified=nodes.length-unknown
  const uncovered=Array.isArray((details as {uncovered?:unknown}).uncovered)?(details as {uncovered:unknown[]}).uncovered.length:0
  const summary=[healthy?`${healthy} 台检查正常`:null,unhealthy?`${unhealthy} 台未通过独立检查`:null,
   unknown?`${unknown} 台未收到节点回执`:null,uncovered?`${uncovered} 项范围未覆盖`:null].filter(Boolean).join('，')
  const remote=(details as {remoteTaskId?:unknown}).remoteTaskId
  return {checkedAt:number(e.checked_at),verified,total:nodes.length,summary:summary+'。',
   receiptRef:typeof remote==='string'&&remote?field(remote,120):field(e.evidence_call_id,120),
   readOnly:true,inputSummary:`只读 · ${nodes.length} 台`,nodes}
 }
 return undefined
}
function asset(r:Row):DockAsset{
 if(!states.includes(r.lifecycle_state as AssetState))return fail('invalid_asset_lifecycle')
 return {ref:field(r.object_ref),name:field(r.display_name),state:r.lifecycle_state as AssetState,kind:field(r.kind)}
}
function targetAsset(tx:Tx,ref:unknown){const row=typeof ref==='string'?tx.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref):undefined;return row?asset(row):undefined}
function args(r:unknown):Record<string,unknown>{
 const parsed:unknown=JSON.parse(typeof r==='string'?r:'{}')
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {}
 const arg=(parsed as Record<string,unknown>).args
 if(!arg||typeof arg!=='object'||Array.isArray(arg))return {}
 return Object.fromEntries(Object.entries(arg).filter(([k,v])=>workloadArgs.has(k)&&(typeof v==='number'&&Number.isFinite(v)||typeof v==='boolean'||
  typeof v==='string'&&/^[A-Za-z0-9._:%+@,/ -]{1,200}$/u.test(v)||Array.isArray(v)&&v.length<=64&&v.every(x=>typeof x==='number'&&Number.isSafeInteger(x)||typeof x==='string'&&/^[\w.-]{1,64}$/u.test(x)))))
}
function benchmark(tx:Tx,taskId:string):DockBenchmark|undefined{
 const rows=tx.prepare('SELECT * FROM benchmark_runs WHERE task_id=? ORDER BY run_id LIMIT 2').all(taskId)
 if(rows.length>1)return fail('ambiguous_benchmark_run')
 const r=rows[0]
 if(!r)return undefined
 const steps:DockStep[]=tx.prepare('SELECT * FROM benchmark_steps WHERE run_id=? ORDER BY rowid LIMIT 256').all(r.run_id!).map(s=>{
  const a=args(s.params_json)
  return {id:field(s.step_id),name:field(s.step_name),status:field(s.status),mandatory:s.mandatory===1,revision:number(s.revision),
   operationId:nullable(s.operation_id),args:a,benchmark:typeof a.benchmark==='string'?a.benchmark:null}
 })
 return {runId:field(r.run_id),targetRef:field(r.target_ref),profileId:field(r.profile_id),profileVersion:number(r.profile_version),
  revision:number(r.revision),dispatchPaused:r.dispatch_paused===1,steps}
}
function accepted(tx:Tx,r:Row){
 return tx.prepare(`SELECT (
  COALESCE((SELECT a.decision FROM task_acceptances a WHERE a.task_id=? AND a.task_revision=? ORDER BY a.decided_at DESC,a.rowid DESC LIMIT 1),'')='accepted'
  OR EXISTS(SELECT 1 FROM pod_deliveries p JOIN pod_acceptance_bases b ON b.delivery_id=p.delivery_id
  AND b.accepted_at=p.accepted_at WHERE p.task_id=? AND p.stage IN ('accepted','activated'))) AS confirmed`).get(r.id!,r.current_contract_revision!,r.id!)?.confirmed===1
}
async function waitAbortable<T>(work:Promise<T>,signal?:AbortSignal):Promise<T>{
 if(!signal)return work
 // A Dock cancellation drops its own read immediately. An already issued
 // original-only lookup is shared with the outbox and retains its own lease.
 let onAbort:()=>void=()=>{}
 const detached=new Promise<never>((_,reject)=>{
  onAbort=()=>reject(signal.reason)
  if(signal.aborted)onAbort()
  else signal.addEventListener('abort',onAbort,{once:true})
 })
 try{return await Promise.race([work,detached])}
 finally{signal.removeEventListener('abort',onAbort)}
}
const operationSql=`SELECT o.*,b.params_json,
 (SELECT count(*) FROM ops_waits w WHERE w.operation_id=o.operation_id) AS wait_count,
 (SELECT count(*) FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL) AS wait_open,
 (SELECT max(received_at) FROM ops_effect_receipts r WHERE r.operation_id=o.operation_id AND r.provider_id=o.provider_id
   AND r.request_key=o.request_key AND r.generation=o.generation AND r.remote_job_id IS o.remote_job_id AND r.outcome IN ('running','accepted','queued','dispatched','completed','cancelled','failed')) AS success_at,
 (SELECT outcome FROM ops_effect_receipts r WHERE r.operation_id=o.operation_id AND r.provider_id=o.provider_id
   AND r.request_key=o.request_key AND r.generation=o.generation AND r.remote_job_id=o.remote_job_id AND r.outcome!='unknown'
   ORDER BY r.rowid DESC LIMIT 1) AS last_reported_outcome,
 (SELECT r.outcome FROM ops_effect_receipts r WHERE r.operation_id=o.operation_id AND r.provider_id=o.provider_id
   AND r.request_key=o.request_key AND r.generation=o.generation AND r.remote_job_id=o.remote_job_id AND r.remote_exit_verified=1
   ORDER BY r.rowid DESC LIMIT 1) AS exit_proven_outcome,
 (SELECT min(received_at) FROM ops_effect_receipts r WHERE r.operation_id=o.operation_id AND r.provider_id=o.provider_id
   AND r.request_key=o.request_key AND r.generation=o.generation AND r.remote_job_id IS o.remote_job_id AND r.outcome='unknown' AND r.received_at > coalesce(
    (SELECT max(s.received_at) FROM ops_effect_receipts s WHERE s.operation_id=o.operation_id AND s.provider_id=o.provider_id
     AND s.request_key=o.request_key AND s.generation=o.generation AND s.remote_job_id IS o.remote_job_id AND s.outcome IN ('running','accepted','queued','dispatched','completed','cancelled','failed')),0)) AS first_failure_at,
 (SELECT max(s.observed_at) FROM benchmark_results r JOIN benchmark_result_sources s USING(result_id)
   WHERE r.operation_id=o.operation_id AND s.provider_id=o.provider_id AND s.request_key=o.request_key) AS progress_at
 FROM ops_operations o LEFT JOIN benchmark_steps b ON b.step_id=o.step_id AND b.operation_id=o.operation_id`
function operation(r:Row):DockOperation{
 const k=field(r.kind),a=args(r.params_json), workload=String(a.benchmark??'')
 const phase=k==='benchmark_run'?(/hpl(?:mxp|_mxp)?|hpcg/i.test(workload)?'heavy':'regular'):'quick'
 const lastControlAt=when(r.last_poll_at),lastSuccessfulControlAt=when(r.success_at),
  reason=nullable(r.last_poll_error),remoteJobId=nullable(r.remote_job_id)
 const transportFailure=reason==='original_lookup_unavailable'
 const notContacted=reason==='original_binding_unavailable'||reason==='original_provider_changed'||reason==='submit_outcome_unknown'
 const reported=r.last_reported_outcome
 const activeProof=remoteJobId?reported==='running'?'remote_running':reported==='accepted'||reported==='queued'||reported==='dispatched'?reported:undefined:undefined
 let state:DockOperation['state']='unknown'
 // Local settlement has higher precedence than a historical active receipt,
 // and receipt-only observations cannot silently release a Wait.
 if(r.effect_state==='completed')state='completed'
 else if(r.effect_state==='failed')state=r.exit_proven_outcome==='cancelled'?'cancelled':'failed'
 else if(r.effect_state==='prepared')state='prepared'
 else if(r.effect_state==='dispatched')state=activeProof??'dispatched'
 else if(transportFailure&&activeProof)state=activeProof
 return {id:field(r.operation_id),kind:k,providerId:field(r.provider_id),requestKey:field(r.request_key),remoteJobId,phase,state,
  control:transportFailure?'unreachable':lastControlAt&&!notContacted?'available':'unverified',lastControlAt,lastSuccessfulControlAt,
  firstControlFailureAt:transportFailure?(when(r.first_failure_at)??lastControlAt):null,lastProgressAt:when(r.progress_at),
  waitClosed:number(r.wait_count)>0&&r.wait_open===0,generation:number(r.generation),reason:reason&&/^[a-z_]{2,96}$/.test(reason)?reason:null}
}
function operationFor(tx:Tx,q:DockPollInput){
 task(tx,q)
 return tx.prepare(operationSql+' WHERE o.task_id=? AND o.operation_id=?').get(q.taskId,q.operationId)??fail('assistant_operation_scope_denied')
}
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)?v:undefined
const path=(v:unknown)=>typeof v==='string'&&v.startsWith('outputs/')&&v.length<=500&&!/[\\:\x00-\x1f\x7f]/.test(v)&&v.split('/').every(c=>c&&!c.startsWith('.'))?v:undefined

// History, not live authority. Verify the three append-only records agree;
// don't expose recipient, review key, file path, action or original bytes.
function reviewHistory(tx:Tx,taskId:string):DockReceipt[]{
 const rows=tx.prepare(`SELECT * FROM action_owner_receipts WHERE kind='external_review_decide_v1'
  AND CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.taskId') END=?
  ORDER BY created_at DESC,request_key LIMIT 10`).all(taskId)
 const find=tx.prepare('SELECT * FROM action_owner_receipts WHERE request_key=?')
 const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
 const history:DockReceipt[]=[]
 for(const row of rows){
  const key=String(row.request_key).replace(/:decide$/u,'')
  if(!/^external-review-v1:[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(key)||row.request_key!==key+':decide')continue
  const result=JSON.parse(String(row.result_json))
  const {decision,...confirmed}=result,{confirmationDigest,...preview}=confirmed
  const sha256=digest(preview.selection?.sha256),id=digest(preview.previewDigest)
  if(!id||!sha256||preview.taskId!==taskId||preview.dispatchable!==false||preview.localOnly!==true||
     preview.destinationVerified!==false||!['approve','reject'].includes(decision)||!['handoff','review'].includes(preview.purpose)||
     confirmationDigest!==hash(['external-review-confirm-v1',id]))continue
  const first=find.get(key+':preview'),second=find.get(key+':confirm')
  const valid=(item:Row,step:string,record:object)=>item.kind==='external_review_'+step+'_v1'&&
   item.result_json===JSON.stringify(record)&&item.params_digest===hash([key,item.kind,record])
  if(!first||!second||!valid(first,'preview',preview)||!valid(second,'confirm',confirmed)||!valid(row,'decide',result)||
    first.created_at!==preview.createdAt||number(first.created_at)>number(second.created_at)||
    number(second.created_at)>number(row.created_at)||number(row.created_at)>=number(preview.expiresAt))continue
  history.push({id:'review:'+id,kind:'external_review',label:preview.purpose==='handoff'?'交接用途 · 未外发':'审阅用途 · 未外发',
   status:decision==='approve'?'review_approved':'review_rejected',at:number(row.created_at),sha256})
 }
 return history
}
export class DockDataService{
 constructor(private readonly store:Store,private readonly engine?:Engine,private readonly inventory?:Topology){}
 overview(q:DockTarget,catalog?:Pick<Ledger['discovery'],'isPlanAvailable'>):DockOverview{
  const result:DockOverview=this.store.readTx(tx=>{
   const r=task(tx,q),run=benchmark(tx,q.taskId)
   const i=tx.prepare('SELECT * FROM incidents WHERE task_id=? ORDER BY updated_at DESC,incident_id LIMIT 1').get(q.taskId)
   const p=tx.prepare('SELECT * FROM pod_deliveries WHERE task_id=? ORDER BY revision DESC,delivery_id LIMIT 1').get(q.taskId)
   const target=targetAsset(tx,i?.target_ref??p?.pod_ref??run?.targetRef)
   const incident=i?{id:field(i.incident_id),targetRef:field(i.target_ref),stage:number(i.current_step),status:field(i.status),revision:number(i.revision),
    steps:tx.prepare('SELECT step_no,status,log_excerpt FROM incident_steps WHERE incident_id=? ORDER BY step_no').all(i.incident_id!).map(x=>({number:number(x.step_no),status:field(x.status),note:incidentNote(x.log_excerpt)}))}:undefined
   const delivery=p?{id:field(p.delivery_id),...(p.scope_kind==='node'?{targetRef:field(p.pod_ref),scopeKind:'node' as const}:{podRef:field(p.pod_ref)}),stage:field(p.stage),revision:number(p.revision),
    acceptedAt:when(p.accepted_at),activatedAt:when(p.activated_at)}:undefined
   const discovery=catalog&&(r.task_kind==='discovery'||r.task_kind==='general')&&r.status==='waiting_user'?discoveryHint(tx,q):undefined
   const discoveryDraft=(()=>{
    // Never emit a legacy "pending draft" card once a task is queued/running, already has a scan lease,
    // already has a pending Worker question, or has attached table/artifact files.
    if(discovery||(r.task_kind!=='discovery'&&r.task_kind!=='general')||r.status!=='waiting_user'||r.status_reason!=='input_required')return undefined
    if(tx.prepare('SELECT 1 FROM discovery_scan_leases WHERE plan_id=? LIMIT 1').get('once:'+q.taskId))return undefined
    if(tx.prepare("SELECT 1 FROM run_questions WHERE task_id=? AND state='pending' LIMIT 1").get(q.taskId))return undefined
    if(tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_attachments'").get()&&
       tx.prepare("SELECT 1 FROM assistant_attachments WHERE task_id=? AND status!='deleted' LIMIT 1").get(q.taskId))return undefined
    const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,r.current_contract_revision!)
    if(!rev)return undefined
    try{
     const c=JSON.parse(String(rev.contract_json)) as {oneTimeDraft?:unknown;requirements?:unknown;targets?:unknown}
     if(c.oneTimeDraft!==1&&c.oneTimeDraft!==true)return undefined
     const reqText=String(c.requirements??r.title??'')
     const explicitTargets=Array.isArray(c.targets)?c.targets.filter((x):x is string=>typeof x==='string'):undefined
     const scope=resolveDiscoveryScope(reqText,explicitTargets)
     if(!scope.invalid&&scope.targets.length>0)return undefined
     return {needsScope:true,targets:scope.targets,summary:draftDescription(reqText,explicitTargets)}
    }catch{return undefined}
   })()
   const execution=executionOf(tx,q.taskId,r)
   const dispatchedPrompt=(()=>{
    try{
     const snap=tx.prepare('SELECT system_prompt, runtime_context, user_prompt FROM run_prompt_snapshots WHERE task_id=? ORDER BY created_at DESC LIMIT 1').get(q.taskId)
     if(snap){
      const sections:string[]=[]
      const sys=typeof snap.system_prompt==='string'?snap.system_prompt:''
      const ctx=typeof snap.runtime_context==='string'?snap.runtime_context:''
      const usr=typeof snap.user_prompt==='string'?snap.user_prompt:''
      if(sys)sections.push(`=== System Prompt ===\n${sys}`)
      if(ctx)sections.push(`=== Runtime Context ===\n${ctx}`)
      if(usr)sections.push(`=== User Prompt ===\n${usr}`)
      if(sections.length)return sections.join('\n\n')
     }
    }catch{/* run_prompt_snapshots may be absent in older test fixtures */}
    try{
     const rows=tx.prepare(`SELECT d.content
      FROM run_deliveries d
      WHERE d.assignment_id = (
       SELECT assignment_id FROM run_assignments WHERE task_id = ? ORDER BY claimed_at DESC, rowid DESC LIMIT 1
      )
      ORDER BY d.rowid ASC`).all(q.taskId)
     if(rows.length){
      const texts=rows.map(row=>String(row.content??'')).filter(Boolean)
      if(texts.length)return texts.join('\n\n')
     }
    }catch{/* run_deliveries fallback unavailable */}
    return undefined
   })()
   const discoveryCandidates=(()=>{
    if(r.task_kind!=='discovery'&&r.task_kind!=='general')return undefined
    const lease=tx.prepare('SELECT lease_id FROM discovery_scan_leases WHERE plan_id=? ORDER BY rowid DESC LIMIT 1').get('once:'+q.taskId)
    if(!lease?.lease_id)return undefined
    const rows=tx.prepare('SELECT candidate_id,primary_identity_kind,primary_identity_value,status,conflict_asset_ref,admitted_asset_ref,payload_json FROM discovery_candidates WHERE batch_id=? ORDER BY created_at,candidate_id').all(lease.lease_id)
    if(!rows.length)return undefined
    return rows.map(row=>{
     let payload:{samples?:Array<{hostname?:string;address?:string;serial?:string|null;macs?:string[];pod?:string|null;bmc?:string|null}>}={}
     try{if(typeof row.payload_json==='string')payload=JSON.parse(row.payload_json)}catch{}
     const sample=payload.samples?.[0]
     const name=String(sample?.hostname??row.primary_identity_value??row.candidate_id)
     const ip=String(sample?.address??'—')
     const podMatch=/^p(\d+)/i.exec(name)
     const pod=typeof sample?.pod==='string'&&sample.pod.trim()?sample.pod.trim():podMatch?`POD${podMatch[1]}`:undefined
     const sn=typeof sample?.serial==='string'&&sample.serial.trim()?sample.serial.trim():(row.primary_identity_kind==='serial'?String(row.primary_identity_value??''):undefined)
     const mac=Array.isArray(sample?.macs)&&sample.macs[0]?String(sample.macs[0]):(row.primary_identity_kind==='ethernet_mac'?String(row.primary_identity_value??''):undefined)
     const bmcIp=typeof sample?.bmc==='string'&&sample.bmc.trim()?sample.bmc.trim():undefined
     const rawSt=String(row.status??'')
     const status:'ready'|'manual'|'conflict'|'existing'=
      row.admitted_asset_ref?'existing':
      rawSt==='conflict'||row.conflict_asset_ref?'conflict':
      rawSt==='ready'?'ready':'manual'
     return {id:String(row.candidate_id),name,ip,...(sn?{sn}:{}),...(mac?{mac}:{}),...(bmcIp?{bmcIp}:{}),...(pod?{pod}:{}),status}
    }).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}))
   })()
   const userPrompt=(()=>{
    const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,r.current_contract_revision!)
    let parsed:Record<string,unknown>={}
    if(typeof rev?.contract_json==='string'){try{parsed=JSON.parse(rev.contract_json) as Record<string,unknown>}catch{}}
    const req=typeof parsed.requirements==='string'&&parsed.requirements.trim()?parsed.requirements:String(r.requirements??r.title??'')
    return req.slice(0,2000)
   })()
   const configItems=(():DockConfigItem[]|undefined=>{
    const items:DockConfigItem[]=[]
    const nodeName=target?.name??String(r.scope_label??'node')
    try{
     const obsRows=tx.prepare('SELECT object_ref,values_json FROM config_observations ORDER BY sampled_at DESC LIMIT 8').all()
     const rel=target?.ref?obsRows.filter(x=>String(x.object_ref)===target.ref):[]
     const sourceRows=rel.length?rel:(r.task_kind==='configuration'||/配置|固件|驱动|bios|bmc|ntp|sysctl/i.test(String(r.title??''))?obsRows.slice(0,2):[])
     const baseRow=tx.prepare("SELECT definition_json FROM config_baseline_specs WHERE status='published' ORDER BY is_default DESC,published_at DESC LIMIT 1").get()
     const baseDef=baseRow&&typeof baseRow.definition_json==='string'?JSON.parse(baseRow.definition_json) as {entries?:Array<{domain:string;group:string;instance:string;want:unknown;postaction?:string;packagePath?:string;itemKind?:string}>}:null
     const baseMap=new Map<string,{domain:string;group:string;instance:string;want:unknown;postaction?:string;packagePath?:string;itemKind?:string}>()
     for(const e of baseDef?.entries??[])baseMap.set(`${e.group}.${e.instance}`,e)
     const classify=(key:string):DockConfigItem['group']=>/bios/i.test(key)?'bios':/bmc|ipmi|ntp|snmp/i.test(key)?'bmc':/drv|driver|vbios|rocm|shca|dcu/i.test(key)?'driver':/net|ib|eth|mtu/i.test(key)?'network':/os|kernel|sysctl/i.test(key)?'os':'other'
     for(const row of sourceRows){
      const vals=typeof row.values_json==='string'?JSON.parse(row.values_json) as Record<string,unknown>:{}
      for(const [k,v] of Object.entries(vals)){
       if(items.length>=80)break
       const b=baseMap.get(k)
       const actual=v===null||v===undefined?'—':typeof v==='object'?JSON.stringify(v):String(v)
       const expected=b?((b.want===null||b.want===undefined||b.want==='')?'（未设定）':typeof b.want==='object'?JSON.stringify(b.want):String(b.want)):'（无基线）'
       const status:DockConfigItem['status']=!b?'match':actual===expected?'match':'drift'
       const channel:'inband'|'outband'=b?.domain==='outband'||/bmc|bios|ipmi|snmp|ntp|fw/i.test(k)?'outband':'inband'
       const resetAction:DockConfigItem['resetAction']=b?.postaction==='REBOOT'?'host_reboot':b?.postaction==='RESET'?'bmc_reset':'none'
       items.push({id:`${String(row.object_ref)}:${k}`,node:nodeName,item:k,channel,group:classify(k),actual,target:expected,status,resetAction,...(b?.packagePath?{packagePath:b.packagePath}:{}),...(channel==='outband'?{bmcVerified:true}:{})})
      }
     }
    }catch{}
    return items.length?items:undefined
   })()
   const benchData=(():DockBenchProjection|undefined=>{
    const titleStr=`${String(r.title??'')} ${userPrompt}`
    const isBench=r.task_kind==='benchmark'||Boolean(run)||/\b(hpl|stream|gemm|rccl|hsl|osu|ibperf|rocm|runc|deepep)\b/i.test(titleStr)
    if(!isBench)return undefined
    const hasBaseline=Boolean(run?.profileId)
    const v2=extractV2BenchProjection(tx,q.taskId,titleStr,Boolean(run))
    const streamOps=[...v2.streamOps]
    const gemmRows=[...v2.gemmRows]
    try{
     const resRows=tx.prepare('SELECT result_id,metrics_json,applicability FROM benchmark_results WHERE operation_id IN (SELECT operation_id FROM ops_operations WHERE task_id=?) LIMIT 32').all(q.taskId)
     for(const rr of resRows){
      const m=typeof rr.metrics_json==='string'?JSON.parse(rr.metrics_json) as Record<string,{value?:number;unit?:string}>:{}
      for(const [k,mv] of Object.entries(m)){
       const rawVal=typeof mv?.value==='number'?mv.value:Number(mv)
       if(!Number.isFinite(rawVal))continue
       const unit=typeof mv?.unit==='string'?mv.unit:''
       if(/^(copy|scale|add|triad|fill)/i.test(k)){
        const op=(k[0]!.toUpperCase()+k.slice(1).toLowerCase()) as 'Copy'|'Scale'|'Add'|'Triad'|'Fill'
        const bwGBs=/mb\/s/i.test(unit)?rawVal/1000:rawVal
        if(['Copy','Scale','Add','Triad','Fill'].includes(op)&&!streamOps.some(s=>s.operator===op))streamOps.push({operator:op,bwGBs,passed:rr.applicability==='current'})
       }else if(/^(fp64|fp32|tf32|fp16|bf16|fp8|int8)/i.test(k)){
        const precision=k.slice(0,k.match(/^(fp64|fp32|tf32|fp16|bf16|fp8|int8)/i)![0].length).toUpperCase() as 'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
        const tflops=/gflop/i.test(unit)?rawVal/1000:rawVal
        if(!gemmRows.some(g=>g.precision===precision))gemmRows.push({precision,tflops,passed:rr.applicability==='current'})
       }
      }
     }
    }catch{}
    const requestedMetrics=[...new Set([...v2.requestedMetrics,...(streamOps.length?['stream']:[]),...(gemmRows.length?['gemm']:[])])]
    return {mode:v2.mode,hasBaseline,routingTier:v2.routingTier,
     ...(requestedMetrics.length?{requestedMetrics}:{}),
     ...(v2.hplSingle?{hplSingle:v2.hplSingle}:{}),
     ...(v2.streamCards.length?{streamCards:v2.streamCards}:{}),
     ...(streamOps.length?{streamOps}:{}),
     ...(gemmRows.length?{gemmRows}:{}),
     ...(v2.rcclSweep.length?{rcclSweep:v2.rcclSweep}:{}),
     ...(v2.hslMatrices.length?{hslMatrices:v2.hslMatrices}:{}),
     ...(v2.rocmMatrices.length?{rocmMatrices:v2.rocmMatrices}:{}),
     ...(v2.deepEpRows.length?{deepEpRows:v2.deepEpRows}:{}),
     ...(v2.osuPt2Pt.length?{osuPt2Pt:v2.osuPt2Pt}:{}),
     ...(v2.osuColl.length?{osuColl:v2.osuColl}:{}),
     ...(v2.ibPerf.length?{ibPerf:v2.ibPerf}:{}),
     ...(v2.otherCases.length?{otherCases:v2.otherCases}:{}),
     rawLogs:v2.rawLogs,
    }
   })()
   const incidentGraph=(():DockIncidentGraph|undefined=>{
    if(incident){
     return {
      totalDuration:incident.steps.length?`${incident.steps.length} 阶段`:'—',
      steps:incident.steps.map(s=>({step:`S${s.number}`,label:s.note||`阶段 ${s.number}`,duration:'—',status:s.status==='completed'?'done':s.status==='active'||s.status==='running'?'active':s.status==='failed'?'failed':'pending'})),
      causalChain:[{id:'symptom',label:String(r.title??'故障现象'),kind:'symptom',...(incident.steps[0]?.note?{detail:incident.steps[0].note}:{})}],
      locks:[],
     }
    }
    const isIncidentOrTroubleshoot=r.task_kind==='incident'||/排查|故障|异常|空闲|诊断|check|health|hy-smi|hang|xid|error|fault/i.test(`${String(r.title??'')} ${userPrompt}`)
    if(!isIncidentOrTroubleshoot)return undefined
    try{
     const runs=tx.prepare('SELECT run_id,state,stage,created_at,updated_at FROM task_runs WHERE task_id=? ORDER BY created_at ASC,run_id ASC LIMIT 12').all(q.taskId)
     const calls=tx.prepare(`SELECT c.call_id,c.tool_name,c.public_name,c.status,c.duration_ms,c.preview_text,c.args_redacted_json
      FROM mcp_connection_calls c
      WHERE c.session_id IN (SELECT DISTINCT execution_session_id FROM run_assignments WHERE task_id=?)
      ORDER BY c.rowid ASC LIMIT 12`).all(q.taskId)
     const reports=tx.prepare(`SELECT rr.kind,json_extract(rr.body_json,'$.summary') AS summary,rr.stored_at
      FROM run_results rr JOIN run_assignments a ON a.assignment_id=rr.assignment_id
      WHERE a.task_id=? ORDER BY rr.stored_at DESC LIMIT 3`).all(q.taskId)
     if(!runs.length&&!calls.length&&!reports.length)return undefined
     const steps:DockIncidentGraph['steps']=[]
     if(calls.length){
      calls.forEach((c,idx)=>{
       const st=String(c.status??'').toLowerCase()
       const status:'done'|'active'|'pending'|'failed'=st==='ok'||st==='succeeded'||st==='completed'?'done':st==='failed'||st==='error'?'failed':'active'
       const toolLabel=field(c.public_name||c.tool_name||'工具调用',60)
       let argHint=''
       if(typeof c.args_redacted_json==='string'){
        try{
         const a=JSON.parse(c.args_redacted_json) as Record<string,unknown>
         const cmd=typeof a.cmd==='string'?a.cmd:typeof a.command==='string'?a.command:''
         const nodes=typeof a.nodes==='string'?a.nodes:typeof a.targets==='string'?a.targets:''
         argHint=[nodes,cmd].filter(Boolean).join(' · ').slice(0,48)
        }catch{}
       }
       steps.push({step:`S${idx+1}`,label:argHint?`${toolLabel} (${argHint})`:toolLabel,duration:formatDurationMs(Number(c.duration_ms??0)),status})
      })
     }else{
      runs.forEach((runRow,idx)=>{
       const st=String(runRow.state??'').toLowerCase()
       const status:'done'|'active'|'pending'|'failed'=st==='completed'?'done':st==='failed'||st==='cancelled'?'failed':st==='running'||st==='result_pending'?'active':'pending'
       steps.push({step:`S${idx+1}`,label:`执行阶段 · ${field(runRow.stage||'initial',32)}`,duration:formatDurationMs(number(runRow.updated_at)-number(runRow.created_at)),status})
      })
     }
     const causalChain:DockIncidentGraph['causalChain']=[{id:'symptom',label:field(r.title||'排查目标',80),kind:'symptom'}]
     if(calls.length){
      const lastCall=calls.at(-1)!
      const excerpt=incidentNote(lastCall.preview_text)
      causalChain.push({id:'evidence',label:`已执行 ${calls.length} 次只读/诊断调用`,kind:'intermediate',...(excerpt?{detail:excerpt.slice(0,160)}:{})})
     }
     if(reports.length&&typeof reports[0]?.summary==='string'&&reports[0].summary.trim()){
      causalChain.push({id:'conclusion',label:'排查结论',kind:'root',detail:field(reports[0].summary,220)})
     }
     const holds=tx.prepare(`SELECT h.hold_id,h.object_ref,h.holder_kind,h.holder_ref FROM physical_holds h
      JOIN ops_hold_members m ON m.hold_id=h.hold_id JOIN ops_operations o ON o.operation_id=m.operation_id
      WHERE o.task_id=? AND h.released_at IS NULL LIMIT 10`).all(q.taskId)
     const locks:DockIncidentGraph['locks']=holds.map(h=>({id:field(h.hold_id),target:field(h.object_ref),holder:field(`${String(h.holder_kind??'')}:${String(h.holder_ref??'')}`,60),active:true}))
     const firstAt=runs.length?Math.min(...runs.map(x=>number(x.created_at)).filter(x=>x>0)):0
     const lastAt=Math.max(
      ...runs.map(x=>number(x.updated_at)),
      ...reports.map(x=>number(x.stored_at)),
      firstAt,
     )
     const totalDur=firstAt>0&&lastAt>firstAt?formatDurationMs(lastAt-firstAt):`${steps.length} 步`
     return {totalDuration:totalDur,steps,causalChain,locks}
    }catch{return undefined}
   })()
   const deliveryData=(():DockDeliveryProjection|undefined=>{
    if(!delivery)return undefined
    const dPodRef='podRef' in delivery?delivery.podRef:undefined
    const dTargetRef='targetRef' in delivery?delivery.targetRef:undefined
    const targetName=target?.name??dPodRef??dTargetRef??'—'
    return {
     nodes:[{id:delivery.id,node:targetName,pod:dPodRef??'—',status:delivery.stage==='activated'||delivery.stage==='accepted'?'passed':delivery.stage==='review_required'?'blocked':'pending',configCoverage:'核验中',benchCoverage:'核验中'}],
     artifacts:[],
     toolCalls:[],
    }
   })()
   // Benchmark tasks keep their own evidence view; the inspection section is
   // for check/delivery/incident tasks that never carry a benchmark run.
   const inspection=run?undefined:inspectionOf(tx,r,[i?.target_ref,p?.pod_ref,target?.ref]
    .filter((ref):ref is string=>typeof ref==='string'&&ref.length>0))
   const externalJobs=readExternalJobsIn(tx,q.taskId)
   const hasExternalOperations=!!tx.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND kind!='publication' LIMIT 1").get(q.taskId)
   const created=when(r.created_at)
   const displayState=deriveTaskDisplayState(tx,q.taskId)
   const taskCode=tx.prepare('SELECT task_code FROM task_codes WHERE task_id=?').get(q.taskId)?.task_code
   return {...discoveryDraft?{discoveryDraft}:{},...(userPrompt?{userPrompt}:{}),...(dispatchedPrompt?{dispatchedPrompt}:{}),...(discoveryCandidates?.length?{discoveryCandidates}:{}),...(configItems?.length?{configItems}:{}),...(benchData?{benchData}:{}),...(incidentGraph?{incidentGraph}:{}),...(deliveryData?{deliveryData}:{}),...(externalJobs.length?{externalJobs}:{}),...discovery?{discovery}:{},...displayState?{displayState}:{},task:{id:field(r.id),...(typeof taskCode==='string'&&taskCode?{code:taskCode}:{}),title:field(r.title),kind:field(r.task_kind),status:field(r.status),reason:field(r.status_reason),accepted:accepted(tx,r),
    revision:number(r.revision),controlRevision:number(r.control_revision),controlIntent:field(r.control_intent),scope:field(r.scope_label),...created?{createdAt:created}:{}},
    ...execution?{execution}:{},...inspection?{inspection}:{},...target?{asset:target}:{},...run?{benchmark:run}:{},...incident?{incident}:{},...delivery?{delivery}:{},...hasExternalOperations?{hasExternalOperations:true}:{},
    recoveryGeneration:number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)}
  })
  if(result.discovery?.state==='review'&&!catalog?.isPlanAvailable(result.discovery.planId))result.discovery={state:'blocked'}
  return result
 }
 operations(q:DockTarget){
  return this.store.readTx(tx=>{task(tx,q);return {operations:tx.prepare(operationSql+' WHERE o.task_id=? ORDER BY o.created_at DESC,o.operation_id LIMIT 100').all(q.taskId).map(operation)}})
 }
 async poll(q:DockPollInput,signal?:AbortSignal):Promise<DockPoll>{
  signal?.throwIfAborted()
  const cursor=q.sinceSeq??0
  if(!Number.isSafeInteger(cursor)||cursor<0)return fail('invalid_dock_log_cursor')
  const head=this.store.readTx(tx=>operation(operationFor(tx,q)))
  if(head.kind==='benchmark_run'&&!head.waitClosed&&this.engine)await waitAbortable(this.engine.pollOperation(q.taskId,q.operationId),signal)
  signal?.throwIfAborted()
  // After the await, check permissions again before returning anything from SQLite.
  return this.store.readTx(tx=>{
   const row=operation(operationFor(tx,q))
   const rows=tx.prepare(`SELECT rowid AS seq,outcome,received_at FROM ops_effect_receipts WHERE operation_id=? AND provider_id=?
    AND request_key=? AND generation=? AND rowid>?
    AND (remote_job_id IS ? OR (remote_job_id IS NULL AND outcome IN('unknown','not_found','prepared','dispatched'))) ORDER BY rowid LIMIT 101`)
    .all(row.id,row.providerId,row.requestKey,row.generation,cursor,row.remoteJobId)
   const logs=rows.slice(0,100).map(x=>({seq:number(x.seq),time:number(x.received_at),kind:outcome(x.outcome),text:receiptText[outcome(x.outcome)]!}))
   return {operation:row,logs,nextSeq:logs.at(-1)?.seq??cursor,hasMore:rows.length>100}
  })
 }
 coverage(q:DockTarget):DockCoverage{
  const revisions=this.engine?.revisions
  const admitted=this.store.readTx(tx=>{
   task(tx,q)
   if(!benchmark(tx,q.taskId))return
   return {pod:revisions?.readPodCoverageIn?.(tx,q)}
  })
  if(!admitted||!this.engine)return {coverage:null}
  const {pod}=admitted,r=pod?.report??this.engine.coverage(q.taskId)
  const retestPreview=pod?undefined:this.store.readTx(tx=>{
   task(tx,q)
   // Only interrogate the current task's adopted run. A new display binding
   // may read history but cannot inherit the old binding's affordance.
   if(!revisions||r.ready||r.required.state!=='available'||r.planned.state!=='available'||
     ![...r.required.cells,...r.planned.cells].every(c=>c.scopeKind==='node'&&c.reason==='stale_evidence'))return
   const owner=assertAssistantDisplayIn(tx,q.sessionId)
   const row=tx.prepare(`SELECT b.target_ref,b.profile_id,b.profile_version,c.generation
    FROM action_plans p JOIN benchmark_action_adoptions a ON a.plan_id=p.plan_id AND a.run_id=p.benchmark_run_id
    JOIN action_owner_commands c ON c.command_id=a.command_id AND c.task_id=p.task_id
    JOIN benchmark_runs b ON b.run_id=a.run_id AND b.task_id=p.task_id
    JOIN ops_assets t ON t.object_ref=b.target_ref AND t.kind='node'
    WHERE p.task_id=? AND c.assistant_id=? AND c.owner_session_id=? AND c.binding_revision=?`)
    .get(q.taskId,owner.assistantId,q.sessionId,owner.revision)
   if(!row)return
   const seed={sessionId:q.sessionId,expectedBindingRevision:owner.revision,targetRef:String(row.target_ref),
    profileId:String(row.profile_id),version:Number(row.profile_version),
    retest:{taskId:q.taskId,expectedGeneration:Number(row.generation),basisDigest:r.basisDigest}}
   // The same transaction-safe source guard also runs on draft creation
   // and on first authorization. Never project an origin hash as a grant.
   try{revisions.retestOriginIn(tx,seed);return seed}catch{return}
  })
  const project=(d:typeof r.required):DockDenominator=>({...d,cells:d.cells.map(c=>{
   const o=c.historical_observation
   return {stepName:c.stepName,targetRef:c.targetRef,scopeKind:c.scopeKind,status:c.status,reason:c.reason,passed:c.passed,validUntil:c.validUntil,
    historical_observation:o?{resultId:o.resultId,operationId:o.operationId,remoteJobId:o.remoteJobId,providerId:o.providerId,evidenceUri:o.evidenceUri,
     originalSha256:o.originalSha256,nativeResultId:o.nativeResultId,observedAt:o.observedAt,metrics:o.metrics}:null}
  })})
  return {coverage:{...r,required:project(r.required),planned:project(r.planned)},...pod?.podImpact?{podImpact:pod.podImpact}:{},...retestPreview?{retestPreview}:{}}
 }
 async chart(q:DockTarget&{operationId?:string},signal?:AbortSignal):Promise<BenchmarkChartSnapshot>{
  signal?.throwIfAborted()
  const due=this.store.readTx(tx=>{
   task(tx,q)
   const selected=q.operationId?operation(operationFor(tx,{...q,operationId:q.operationId})):undefined
   if(selected&&selected.kind!=='benchmark_run')return fail('assistant_chart_scope_denied')
   if(tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return
   if(selected)return selected.waitClosed||!selected.remoteJobId?undefined:selected.id
   const known=tx.prepare(operationSql+` WHERE o.task_id=? AND o.kind='benchmark_run' AND o.remote_job_id IS NOT NULL
    AND o.effect_state NOT IN ('completed','failed') AND EXISTS(SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL)
    ORDER BY o.operation_id LIMIT 2`).all(q.taskId)
   return known.length===1?operation(known[0]!).id:undefined
  })
  let unavailable=false
  if(due&&this.engine?.chartProgress)try{
   await waitAbortable(this.engine.chartProgress(q.taskId,due,signal),signal)
  }catch{signal?.throwIfAborted();unavailable=true}
  signal?.throwIfAborted()
  return this.store.readTx(tx=>{
   task(tx,q)
   if(q.operationId)operationFor(tx,{...q,operationId:q.operationId})
   const chart=chartSnapshot(tx,{taskId:q.taskId,...q.operationId?{operationId:q.operationId}:{}})
   return unavailable?{...chart,warnings:[...chart.warnings,'本次未取得实时测量，仍保留已有证据。']}:chart
  })
 }
 original(q:DockTarget&{resultId:string}):DockOriginal{
  const engine=this.engine??fail('benchmark_provider_unconfigured')
  this.store.readTx(tx=>{
   task(tx,q)
   if(!tx.prepare(`SELECT 1 FROM benchmark_results r JOIN benchmark_steps s ON s.step_id=r.step_id JOIN benchmark_runs b ON b.run_id=s.run_id
     WHERE b.task_id=? AND r.result_id=?`).get(q.taskId,q.resultId))fail('assistant_evidence_scope_denied')
  })
  return engine.readOriginal(q.resultId)
 }
 receipts(q:DockTarget,reconcile?:(tx:Tx,publicationId:string)=>DockReceipt['reconcileRef']):DockReceipts{
  return this.store.readTx(tx=>{
   const t=task(tx,q)
   const receipts:DockReceipt[]=[]
   for(const r of tx.prepare(`SELECT x.* FROM ops_effect_receipts x JOIN ops_operations o USING(operation_id) WHERE o.task_id=?
    AND x.provider_id=o.provider_id AND x.request_key=o.request_key AND x.generation=o.generation
    AND (x.remote_job_id IS o.remote_job_id OR (x.remote_job_id IS NULL AND x.outcome IN('unknown','not_found','prepared','dispatched'))) ORDER BY received_at DESC,x.rowid DESC LIMIT 40`).all(q.taskId))
    receipts.push({id:field(r.receipt_id),kind:'effect',label:'原请求查证',status:outcome(r.outcome),at:number(r.received_at),operationId:field(r.operation_id)})
   for(const r of tx.prepare('SELECT * FROM task_acceptances WHERE task_id=? ORDER BY decided_at DESC,id LIMIT 20').all(q.taskId)){
    const sha256=digest(r.verified_output_sha256)
    receipts.push({id:field(r.id),kind:'acceptance',label:'成果验收',status:field(r.decision),at:number(r.decided_at),...sha256?{sha256}:{}})
   }
   for(const r of tx.prepare(`SELECT p.*,b.publication_id AS original
     FROM publications p LEFT JOIN rsi_publication_bindings b ON b.publication_id=p.id
      AND b.stage_identity IS NOT NULL AND b.session_id=? AND b.generation=(SELECT recovery_generation FROM runtime_state WHERE recovery_quarantine=0)
      AND b.contract_revision=(SELECT current_contract_revision FROM tasks WHERE id=p.task_id AND session_id=b.session_id)
     WHERE p.task_id=? ORDER BY p.updated_at DESC,p.id LIMIT 20`).all(q.sessionId,q.taskId)){
    const sha256=digest(r.target_sha256), rel=r.status==='applied'&&r.original&&sha256?path(r.target_rel_path):undefined
    const ref=sha256&&(r.status==='unknown'||r.status==='dispatched')&&field(r.id)===r.id?reconcile?.(tx,r.id):undefined
    receipts.push({id:field(r.id),kind:'publication',label:'工作区成果',status:field(r.status),at:number(r.updated_at),...sha256?{sha256}:{},
     ...rel?{path:rel}:{},...ref&&ref.sha256===sha256?{reconcileRef:ref}:{}})
   }
   for(const r of tx.prepare(`SELECT r.result_id,r.object_ref,r.applicability,r.operation_id,s.observed_at,s.original_sha256 FROM benchmark_results r
    JOIN benchmark_result_sources s USING(result_id) JOIN ops_operations o ON o.operation_id=r.operation_id
    WHERE o.task_id=? AND s.provider_id=o.provider_id AND s.request_key=o.request_key ORDER BY s.observed_at DESC,r.result_id LIMIT 50`).all(q.taskId)){
    const sha256=digest(r.original_sha256)
    receipts.push({id:field(r.result_id),kind:'measurement',label:'基准原始证据',status:field(r.applicability),at:number(r.observed_at),
     objectRef:field(r.object_ref),operationId:field(r.operation_id),...sha256?{sha256}:{}})
   }
   for(const r of tx.prepare(`SELECT h.*,m.operation_id,m.object_ref AS bound_target FROM physical_holds h JOIN ops_hold_members m ON m.hold_id=h.hold_id
    JOIN ops_operations o ON o.operation_id=m.operation_id WHERE o.task_id=? ORDER BY h.acquired_at DESC,h.hold_id LIMIT 50`).all(q.taskId))
    receipts.push({id:field(r.hold_id),kind:'physical_hold',label:'物理资源占用',status:r.released_at===null?'held':'released',at:number(r.released_at??r.acquired_at),objectRef:field(r.bound_target),operationId:field(r.operation_id)})
   const assets=tx.prepare(`SELECT * FROM ops_assets WHERE object_ref IN (
      SELECT target_ref FROM benchmark_runs WHERE task_id=? UNION SELECT target_ref FROM incidents WHERE task_id=?
      UNION SELECT pod_ref FROM pod_deliveries WHERE task_id=? UNION
      SELECT h.object_ref FROM ops_hold_members h JOIN ops_operations o USING(operation_id) WHERE o.task_id=? UNION
      SELECT c.target_ref FROM benchmark_plan_cells c JOIN benchmark_runs b USING(run_id) WHERE b.task_id=? AND c.active=1
    ) ORDER BY object_ref LIMIT 100`).all(q.taskId,q.taskId,q.taskId,q.taskId,q.taskId).map(asset)
   // Metadata only; the preview reader independently verifies every field.
   if(t.status==='completed'&&t.control_intent==='run'&&t.session_id===q.sessionId){
    const latest=tx.prepare(`SELECT a.id,r.recovery_generation AS generation
     FROM task_acceptances a JOIN runtime_state r ON r.singleton=1 AND r.recovery_quarantine=0
     WHERE a.task_id=? AND a.task_revision=? AND a.decision='accepted'
     AND NOT EXISTS(SELECT 1 FROM task_acceptances n WHERE n.task_id=a.task_id AND n.rowid>a.rowid)
     AND NOT EXISTS(SELECT 1 FROM publications p WHERE p.task_id=a.task_id AND p.status IN('pending','unknown','dispatched'))`)
     .get(q.taskId,t.current_contract_revision!)
    if(latest){
     const base={acceptanceId:String(latest.id),generation:Number(latest.generation),bindingRevision:assertAssistantDisplayIn(tx,q.sessionId).revision}
     const members=tx.prepare(`SELECT x.publication_id,p.artifact_id,x.sha256 FROM rsi_acceptance_outputs x
      JOIN publications p ON p.id=x.publication_id AND p.task_id=? AND p.status='applied' AND p.target_sha256=x.sha256
      JOIN rsi_publication_bindings b ON b.publication_id=p.id AND b.generation=? AND b.artifact_id=p.artifact_id
      WHERE x.acceptance_id=? LIMIT 33`).all(q.taskId,base.generation,base.acceptanceId)
     if(members.length>0&&members.length<=32)for(const m of members){
      const item=receipts.find(x=>x.kind==='publication'&&x.id===m.publication_id&&x.sha256===m.sha256)
      if(item&&item.sha256)item.previewRef={...base,kind:'artifact',publicationId:item.id,artifactId:String(m.artifact_id),sha256:item.sha256}
     }
     const item=receipts.find(x=>x.kind==='acceptance'&&x.id===base.acceptanceId)
     if(item?.sha256&&!members.length){
      const reports=tx.prepare(`SELECT z.result_id,a.run_id FROM run_results z JOIN run_assignments a USING(assignment_id)
       JOIN task_runs r ON r.run_id=a.run_id AND r.task_id=a.task_id
       JOIN task_acceptances t ON t.id=? AND t.note='runtime report '||z.result_id AND t.verified_output_sha256=z.body_hash
       WHERE a.task_id=? AND r.generation=? AND r.state='completed' AND z.kind='ready'
       AND NOT EXISTS(SELECT 1 FROM rsi_acceptance_outputs x WHERE x.acceptance_id=t.id) LIMIT 2`).all(item.id,q.taskId,base.generation)
      if(reports.length===1)item.previewRef={...base,kind:'report',reportId:String(reports[0]!.result_id),runId:String(reports[0]!.run_id),sha256:item.sha256}
     }
    }
   }
   // Never crowd out a hold or unresolved operation with historical reviews.
   if(receipts.length<100)receipts.push(...reviewHistory(tx,q.taskId).slice(0,100-receipts.length))
   return {receipts:receipts.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id)).slice(0,100),assets}
  })
 }
 /** DockKit 配置与固件页签：读绑定模板 + config_observations 实测缓存（sampled_at 必带）。 */
 configFirmware(objectRef:string){return this.engine?.configTemplates?.configView(objectRef)??null}
 revision(q:DockTarget):DockRevision{
  return this.store.readTx(tx=>{
   const t=task(tx,q),b=benchmark(tx,q.taskId)
   return {runId:b?.runId??null,revision:b?.revision??null,controlRevision:number(t.control_revision),
    steps:b?.steps??[],dispatchPaused:b?.dispatchPaused??false,
    generation:number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)}
  })
 }
 topology(q:{sessionId:string;filterState?:string;cursor?:string;limit?:number}):DockTopology{
  const recoveryGeneration=this.store.readTx(tx=>{
   assertAssistant(tx,q.sessionId)
   return number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)
  })
  if(q.filterState!==undefined&&!states.includes(q.filterState as AssetState))return fail('unknown_lifecycle_state')
  const inventory=this.inventory??fail('topology_service_unavailable')
  const data=inventory.snapshot({...(q.filterState?{filterState:q.filterState}:{}),...(q.cursor?{cursor:q.cursor}:{}),limit:q.limit??50})
  return {...data,recoveryGeneration,items:data.items.map(({physicalKey:_,...item})=>item),
   activeHolds:data.activeHolds.map(({physicalKey:_,...h})=>h),links:data.links.map(({metadata:_,...link})=>link)}
 }
}
