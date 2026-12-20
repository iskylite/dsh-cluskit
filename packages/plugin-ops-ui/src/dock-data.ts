import {createHash} from 'node:crypto'
import {assertAssistantDisplayIn,assertTaskAssistantIn,deriveTaskDisplayState,resolveDiscoveryScope,draftDescription,type OpsStore} from '@cluskit/plugin-ops-store'
import type {CluskitOps} from '@cluskit/plugin-cluskit-ops'
import type {Ledger} from '@cluskit/plugin-cluster-ledger'
import {discoveryHint,onceResultIn} from './dock-discovery.ts'
import {chartSnapshot} from './chart-projection.ts'
import type {BenchmarkChartSnapshot} from './chart-contract.ts'
import {assertAssistant} from './policy.ts'
import type {AssetState,DockAsset,DockBenchProjection,DockBenchmark,DockConfigItem,DockCoverage,DockDeliveryProjection,DockDenominator,DockExecution,DockIncidentGraph,DockInspection,DockOperation,DockOriginal,DockOverview,DockPoll,DockPollInput,DockRawLogSource,DockReceipt,DockReceipts,DockRevision,DockStep,DockTarget,DockTopology} from './dock-contract.ts'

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
const receiptText:Record<string,string>={
 running:'原请求查证：远端作业运行中',accepted:'远端已受理，尚未确认运行',dispatched:'请求已发出，尚无远端受理证据',prepared:'已落盘，等待派发',queued:'远端排队中',
 completed:'已收到完成回执',failed:'已收到失败回执',cancelled:'已收到取消回执',not_found:'原请求未查到',unknown:'未取得可确认的作业结论',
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
function executionOf(tx:Tx,taskId:string,r:Row):DockExecution|undefined{
 const run=tx.prepare('SELECT cause_kind,cause_ref FROM task_runs WHERE task_id=? ORDER BY created_at DESC,run_id DESC LIMIT 1').get(taskId)
 const kind=run?field(run.cause_kind):''
 let trigger:DockExecution['trigger']='unknown',triggerLabel='未知来源',scheduleRevision:number|undefined
 if(kind==='admission'){trigger='user';triggerLabel='对话委托'}
 else if(kind==='task_input'){trigger='user';triggerLabel='对话补充'}
 else if(kind==='revision'){trigger='user';triggerLabel='任务修订'}
 else if(kind==='pending_inputs'){trigger='user';triggerLabel='待处理输入'}
 else if(kind==='source_input'){
  const d=tx.prepare('SELECT p.kind,p.scope_json FROM source_deliveries d JOIN source_ports p ON p.source_id=d.source_id WHERE d.delivery_id=?').get(field(run?.cause_ref))
  if(d&&field(d.kind)==='schedule'){
   trigger='schedule';triggerLabel='定时触发'+scheduleSuffix(d.scope_json)
   const v=tx.prepare('SELECT revision FROM assistant_schedule_versions WHERE task_id=? ORDER BY revision DESC LIMIT 1').get(taskId)
   scheduleRevision=v?number(v.revision):undefined
  }else if(d){trigger='external';triggerLabel='外部来源'}
 }
 if(trigger==='unknown'&&!run)return undefined
 const scope=field(r.scope_label,80)
 return {trigger,triggerLabel,basisLabel:trigger==='schedule'&&scheduleRevision?`定时计划 · 第 ${scheduleRevision} 版`:`任务约定 · 第 ${number(r.revision)} 版`,
  scopeLabel:scope==='global'?'全局':scope}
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
   const onceResult=r.status_reason==='discovery_result'?onceResultIn(tx,q.taskId):undefined
   const discovery=catalog&&(r.task_kind==='discovery'||r.task_kind==='general')&&r.status==='waiting_user'?discoveryHint(tx,q):undefined
   const discoveryDraft=(()=>{
    const draftStatusOk=(r.status==='waiting_user'&&r.status_reason==='input_required')||(r.status==='active'&&(r.status_reason==='queued'||r.status_reason==='running'))
    if(onceResult||discovery||(r.task_kind!=='discovery'&&r.task_kind!=='general')||!draftStatusOk)return undefined
    const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,r.current_contract_revision!)
    if(!rev)return undefined
    try{
     const c=JSON.parse(String(rev.contract_json)) as {oneTimeDraft?:unknown;requirements?:unknown;targets?:unknown}
     if(c.oneTimeDraft!==1&&c.oneTimeDraft!==true)return undefined
     const reqText=String(c.requirements??r.title??'')
     const explicitTargets=Array.isArray(c.targets)?c.targets.filter((x):x is string=>typeof x==='string'):undefined
     const scope=resolveDiscoveryScope(reqText,explicitTargets)
     return {needsScope:scope.invalid||!scope.targets.length,targets:scope.targets,summary:draftDescription(reqText,explicitTargets)}
    }catch{return undefined}
   })()
   const execution=executionOf(tx,q.taskId,r)
   const dispatchedPrompt=(()=>{
    const rev=tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=?').get(q.taskId,r.current_contract_revision!)
    const latestRun=tx.prepare('SELECT stage,purpose,model_ref FROM task_runs WHERE task_id=? ORDER BY created_at DESC LIMIT 1').get(q.taskId)
    const policy=tx.prepare('SELECT mode FROM model_routing_policies WHERE is_active_assistant=1 LIMIT 1').get()
    const lines:string[]=[]
    let parsed:Record<string,unknown>={}
    if(typeof rev?.contract_json==='string'){try{parsed=JSON.parse(rev.contract_json) as Record<string,unknown>}catch{}}
    const biz=(parsed.business&&typeof parsed.business==='object'?parsed.business:{}) as Record<string,unknown>
    const meta=[
     `domain=${String(biz.domain??r.task_kind)}`,
     ...(biz.intent?[`intent=${String(biz.intent)}`]:[]),
     ...(biz.workMode?[`workMode=${String(biz.workMode)}`]:[]),
     ...(policy?.mode?[`policy=${String(policy.mode)}`]:[]),
     ...(latestRun?.stage?[`stage=${String(latestRun.stage)}`]:[]),
     ...(latestRun?.purpose?[`purpose=${String(latestRun.purpose)}`]:[]),
     ...(latestRun?.model_ref?[`model=${String(latestRun.model_ref)}`]:[]),
    ]
    lines.push(meta.join(' · '))
    if(Array.isArray(parsed.targets)&&parsed.targets.length){
     const ts=parsed.targets.map(String)
     lines.push(`targets=${ts.length>12?ts.slice(0,12).join(',')+'… (共 '+ts.length+' 台)':ts.join(',')}`)
    }
    const reqText=typeof parsed.requirements==='string'?parsed.requirements:String(r.requirements??r.title??'')
    if(reqText)lines.push(`requirements="${reqText.slice(0,320)}"`)
    return lines.join('\n')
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
    const mode:DockBenchProjection['mode']=/rccl/i.test(titleStr)?'rccl':/(hsl|osu|ibperf|rocm)/i.test(titleStr)?'network':/(runc|deepep)/i.test(titleStr)?'runc':'compute'
    const hasBaseline=Boolean(run?.profileId)
    const rawLogs:DockRawLogSource[]=[]
    const streamOps:NonNullable<DockBenchProjection['streamOps']>=[]
    const gemmRows:NonNullable<DockBenchProjection['gemmRows']>=[]
    const rcclSweep:NonNullable<DockBenchProjection['rcclSweep']>=[]
    const hslMatrices:NonNullable<DockBenchProjection['hslMatrices']>=[]
    const rocmMatrices:NonNullable<DockBenchProjection['rocmMatrices']>=[]
    const deepEpRows:NonNullable<DockBenchProjection['deepEpRows']>=[]
    const osuPt2Pt:NonNullable<DockBenchProjection['osuPt2Pt']>=[]
    const ibPerf:NonNullable<DockBenchProjection['ibPerf']>=[]
    let routingTier:DockBenchProjection['routingTier']='L1'
    let hplSingle:DockBenchProjection['hplSingle']|undefined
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
     const runIds=tx.prepare('SELECT execution_session_id FROM run_assignments WHERE task_id=? ORDER BY claimed_at DESC LIMIT 4').all(q.taskId).map(x=>String(x.execution_session_id)).filter(Boolean)
     if(runIds.length){
      const ph=runIds.map(()=>'?').join(',')
      const calls=tx.prepare(`SELECT call_id,tool_name,preview_text,archive_rel_path,truncated,status FROM mcp_connection_calls WHERE session_id IN (${ph}) ORDER BY rowid DESC LIMIT 16`).all(...runIds)
      for(const c of calls){
       const tn=String(c.tool_name??'')
       if(/skill_/i.test(tn))routingTier='L2'
       const sum=typeof c.preview_text==='string'?c.preview_text:''
       if(sum&&(/bench|stream|rccl|hsl|osu|rocm|runc|hpl|gemm|hy-smi/i.test(tn)||sum.length>20)){
        rawLogs.push({id:String(c.call_id),label:`${tn||'call'} (${String(c.status??'ok')})`,content:sum.slice(0,4000)})
       }
       const callOk=String(c.status??'ok')!=='failed'&&String(c.status??'ok')!=='error'
       // Best-effort extraction of STREAM / GEMM / HPL / RCCL / OSU / IBPerf / HSL structured JSON from result summaries
       if(sum.trim().startsWith('{')||sum.trim().startsWith('[')){
        try{
         const j=JSON.parse(sum) as Record<string,unknown>
         const details=(j.Details&&typeof j.Details==='object'?j.Details:j) as Record<string,unknown>
         if(Array.isArray(details.DeviceHeaders)&&Array.isArray(details.BidirectionalMatrix)){
          const headers=details.DeviceHeaders.map(String)
          const values=(details.BidirectionalMatrix as unknown[]).map(row=>Array.isArray(row)?row.map(Number):[])
          if(headers.length&&values.length)hslMatrices.push({id:`hsl-bi-${String(c.call_id)}`,label:'HSL 双向带宽 (Bi)',headers,values,unit:'GB/s',direction:'bi'})
         }
         if(Array.isArray(details.DeviceHeaders)&&Array.isArray(details.UnidirectionalMatrix)){
          const headers=details.DeviceHeaders.map(String)
          const values=(details.UnidirectionalMatrix as unknown[]).map(row=>Array.isArray(row)?row.map(Number):[])
          if(headers.length&&values.length)hslMatrices.push({id:`hsl-uni-${String(c.call_id)}`,label:'HSL 单向带宽 (Uni)',headers,values,unit:'GB/s',direction:'fwd'})
         }
         for(const [k,v] of Object.entries(details)){
          const mOp=k.match(/^(copy|scale|add|triad|fill)(?:_?(?:bw|bandwidth|gbps|mbs|rate))?$/i)
          if(mOp){
           const n=typeof v==='number'?v:(v&&typeof v==='object'&&typeof (v as {value?:unknown}).value==='number'?(v as {value:number}).value:Number(v))
           const op=(mOp[1]![0]!.toUpperCase()+mOp[1]!.slice(1).toLowerCase()) as 'Copy'|'Scale'|'Add'|'Triad'|'Fill'
           if(Number.isFinite(n)&&!streamOps.some(s=>s.operator===op))streamOps.push({operator:op,bwGBs:/mbs/i.test(k)?n/1000:n,passed:callOk})
          }
          const mGemm=k.match(/^(fp64|fp32|tf32|fp16|bf16|fp8|int8)(?:_?tflops?)?$/i)
          if(mGemm){
           const n=typeof v==='number'?v:Number(v)
           const precision=mGemm[1]!.toUpperCase() as 'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
           if(Number.isFinite(n)&&!gemmRows.some(g=>g.precision===precision))gemmRows.push({precision,tflops:n,passed:callOk})
          }
         }
         if(Array.isArray(details.results)){
          for(const item of details.results as unknown[]){
           if(!item||typeof item!=='object')continue
           const row=item as Record<string,unknown>
           if(typeof row.size!=='undefined'&&(typeof row.bus_bw==='number'||typeof row.busBw==='number')){
            const alg=Number(row.alg_bw??row.algBw??0),bus=Number(row.bus_bw??row.busBw??0)
            if(Number.isFinite(bus))rcclSweep.push({size:String(row.size),algBw:Number.isFinite(alg)?alg:0,busBw:bus,...(Number.isFinite(Number(row.time_us??row.timeUs))?{timeUs:Number(row.time_us??row.timeUs)}:{})})
           }else if(typeof row.size!=='undefined'&&(typeof row.latency_us==='number'||typeof row.latencyUs==='number'||typeof row.bw_mbs==='number'||typeof row.bwMBs==='number')){
            osuPt2Pt.push({test:String(row.test??tn??'osu'),size:String(row.size),...(Number.isFinite(Number(row.latency_us??row.latencyUs))?{latencyUs:Number(row.latency_us??row.latencyUs)}:{}),...(Number.isFinite(Number(row.bw_mbs??row.bwMBs))?{bwMBs:Number(row.bw_mbs??row.bwMBs)}:{})})
           }else if(typeof row.bw_gb==='number'||typeof row.bwGb==='number'){
            const bwGb=Number(row.bw_gb??row.bwGb)
            if(Number.isFinite(bwGb))ibPerf.push({tool:String(row.tool??tn??'ibperf'),pair:String(row.pair??target?.name??'—'),bwGb,status:callOk?'ok':'warn'})
           }
          }
         }
         const hplVal=Number(details.gflops??details.Gflops??details.finalGflops??NaN)
         if(Number.isFinite(hplVal)&&hplVal>0&&!hplSingle&&/hpl/i.test(tn+titleStr)){
          hplSingle={finalGflops:hplVal,unit:String(details.unit??'Gflop/s'),rounds:[{round:1,node:target?.name??'node',gflops:hplVal,residualText:String(details.residual??'—'),passed:callOk}]}
         }
        }catch{}
       }
       // Plain-text fallback for STREAM / HPL summary lines
       if(sum&&!streamOps.length&&/stream/i.test(tn+titleStr+sum)){
        for(const op of ['Copy','Scale','Add','Triad','Fill'] as const){
         const m=sum.match(new RegExp(`\\b${op}\\b\\s*[:=]?\\s*([0-9]+(?:\\.[0-9]+)?)\\s*(GB\\/s|MB\\/s)?`,'i'))
         if(m){
          const val=Number(m[1])
          if(Number.isFinite(val))streamOps.push({operator:op,bwGBs:/mb\/s/i.test(m[2]??'')?val/1000:val,passed:callOk})
         }
        }
       }
      }
     }
    }catch{}
    return {mode,hasBaseline,routingTier,
     ...(hplSingle?{hplSingle}:{}),
     ...(streamOps.length?{streamOps}:{}),
     ...(gemmRows.length?{gemmRows}:{}),
     ...(rcclSweep.length?{rcclSweep}:{}),
     ...(hslMatrices.length?{hslMatrices}:{}),
     ...(rocmMatrices.length?{rocmMatrices}:{}),
     ...(deepEpRows.length?{deepEpRows}:{}),
     ...(osuPt2Pt.length?{osuPt2Pt}:{}),
     ...(ibPerf.length?{ibPerf}:{}),
     rawLogs,
    }
   })()
   const incidentGraph=(():DockIncidentGraph|undefined=>{
    if(!incident)return undefined
    return {
     totalDuration:incident.steps.length?`${incident.steps.length} 阶段`:'—',
     steps:incident.steps.map(s=>({step:`S${s.number}`,label:s.note||`阶段 ${s.number}`,duration:'—',status:s.status==='completed'?'done':s.status==='active'||s.status==='running'?'active':s.status==='failed'?'failed':'pending'})),
     causalChain:[{id:'symptom',label:String(r.title??'故障现象'),kind:'symptom',...(incident.steps[0]?.note?{detail:incident.steps[0].note}:{})}],
     locks:[],
    }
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
   const hasExternalOperations=!!tx.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND kind!='publication' LIMIT 1").get(q.taskId)
   const created=when(r.created_at)
   const displayState=deriveTaskDisplayState(tx,q.taskId)
   const taskCode=tx.prepare('SELECT task_code FROM task_codes WHERE task_id=?').get(q.taskId)?.task_code
   return {...onceResult?{onceResult}:{},...discoveryDraft?{discoveryDraft}:{},...(userPrompt?{userPrompt}:{}),...(dispatchedPrompt?{dispatchedPrompt}:{}),...(discoveryCandidates?.length?{discoveryCandidates}:{}),...(configItems?.length?{configItems}:{}),...(benchData?{benchData}:{}),...(incidentGraph?{incidentGraph}:{}),...(deliveryData?{deliveryData}:{}),...discovery?{discovery}:{},...displayState?{displayState}:{},task:{id:field(r.id),...(typeof taskCode==='string'&&taskCode?{code:taskCode}:{}),title:field(r.title),kind:field(r.task_kind),status:onceResult?'completed':field(r.status),reason:field(r.status_reason),accepted:accepted(tx,r),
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
