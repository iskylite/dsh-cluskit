import type {OpsStore} from '@clusclaw/plugin-ops-store'
import type {CluskitOps} from '@clusclaw/plugin-cluskit-ops'
import type {Ledger} from '@clusclaw/plugin-cluster-ledger'
import {chartSnapshot} from './chart-projection.ts'
import type {BenchmarkChartSnapshot} from './chart-contract.ts'
import {assertAssistant} from './policy.ts'
import type {AssetState,DockAsset,DockBenchmark,DockCoverage,DockDenominator,DockOperation,DockOriginal,DockOverview,DockPoll,DockPollInput,DockReceipt,DockReceipts,DockRevision,DockStep,DockTarget,DockTopology} from './dock-contract.ts'

type Store=Pick<OpsStore,'readTx'>
type Tx=Parameters<Parameters<Store['readTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
type Engine=Pick<CluskitOps,'pollOperation'|'coverage'|'readOriginal'>&{chartProgress?(taskId:string,operationId:string,signal?:AbortSignal):Promise<unknown>}
type Topology=Pick<Ledger['topology'],'snapshot'>
const states:readonly AssetState[]=['pending_admission','pending_review','pending_debug','debugging','pending_delivery','in_service','maintenance','retired']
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
 return tx.prepare('SELECT * FROM tasks WHERE id=? AND session_id=?').get(q.taskId,q.sessionId)??fail('assistant_task_scope_denied')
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

export class DockDataService{
 constructor(private readonly store:Store,private readonly engine?:Engine,private readonly inventory?:Topology){}
 overview(q:DockTarget):DockOverview{
  return this.store.readTx(tx=>{
   const r=task(tx,q),run=benchmark(tx,q.taskId)
   const i=tx.prepare('SELECT * FROM incidents WHERE task_id=? ORDER BY updated_at DESC,incident_id LIMIT 1').get(q.taskId)
   const p=tx.prepare('SELECT * FROM pod_deliveries WHERE task_id=? ORDER BY revision DESC,delivery_id LIMIT 1').get(q.taskId)
   const target=targetAsset(tx,i?.target_ref??p?.pod_ref??run?.targetRef)
   const incident=i?{id:field(i.incident_id),targetRef:field(i.target_ref),stage:number(i.current_step),status:field(i.status),revision:number(i.revision),
    steps:tx.prepare('SELECT step_no,status,log_excerpt FROM incident_steps WHERE incident_id=? ORDER BY step_no').all(i.incident_id!).map(x=>({number:number(x.step_no),status:field(x.status),note:incidentNote(x.log_excerpt)}))}:undefined
   const delivery=p?{id:field(p.delivery_id),podRef:field(p.pod_ref),stage:field(p.stage),revision:number(p.revision),
    acceptedAt:when(p.accepted_at),activatedAt:when(p.activated_at)}:undefined
   return {task:{id:field(r.id),title:field(r.title),kind:field(r.task_kind),status:field(r.status),reason:field(r.status_reason),accepted:accepted(tx,r),
    revision:number(r.revision),controlRevision:number(r.control_revision),controlIntent:field(r.control_intent),scope:field(r.scope_label)},
    ...target?{asset:target}:{},...run?{benchmark:run}:{},...incident?{incident}:{},...delivery?{delivery}:{},
    recoveryGeneration:number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)}
  })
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
  if(!this.store.readTx(tx=>{task(tx,q);return Boolean(benchmark(tx,q.taskId))})||!this.engine)return {coverage:null}
  const r=this.engine.coverage(q.taskId)
  this.store.readTx(tx=>task(tx,q))
  const project=(d:typeof r.required):DockDenominator=>({...d,cells:d.cells.map(c=>{
   const o=c.historical_observation
   return {stepName:c.stepName,targetRef:c.targetRef,scopeKind:c.scopeKind,status:c.status,reason:c.reason,passed:c.passed,validUntil:c.validUntil,
    historical_observation:o?{resultId:o.resultId,operationId:o.operationId,remoteJobId:o.remoteJobId,providerId:o.providerId,evidenceUri:o.evidenceUri,
     originalSha256:o.originalSha256,nativeResultId:o.nativeResultId,observedAt:o.observedAt,metrics:o.metrics}:null}
  })})
  return {coverage:{...r,required:project(r.required),planned:project(r.planned)}}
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
 receipts(q:DockTarget):DockReceipts{
  return this.store.readTx(tx=>{
   task(tx,q)
   const receipts:DockReceipt[]=[]
   for(const r of tx.prepare(`SELECT x.* FROM ops_effect_receipts x JOIN ops_operations o USING(operation_id) WHERE o.task_id=?
    AND x.provider_id=o.provider_id AND x.request_key=o.request_key AND x.generation=o.generation
    AND (x.remote_job_id IS o.remote_job_id OR (x.remote_job_id IS NULL AND x.outcome IN('unknown','not_found','prepared','dispatched'))) ORDER BY received_at DESC,x.rowid DESC LIMIT 40`).all(q.taskId))
    receipts.push({id:field(r.receipt_id),kind:'effect',label:'原请求查证',status:outcome(r.outcome),at:number(r.received_at),operationId:field(r.operation_id)})
   for(const r of tx.prepare('SELECT * FROM task_acceptances WHERE task_id=? ORDER BY decided_at DESC,id LIMIT 20').all(q.taskId)){
    const sha256=digest(r.verified_output_sha256)
    receipts.push({id:field(r.id),kind:'acceptance',label:'成果验收',status:field(r.decision),at:number(r.decided_at),...sha256?{sha256}:{}})
   }
   for(const r of tx.prepare('SELECT * FROM publications WHERE task_id=? ORDER BY updated_at DESC,id LIMIT 20').all(q.taskId)){
    const sha256=digest(r.target_sha256), rel=path(r.target_rel_path)
    receipts.push({id:field(r.id),kind:'publication',label:'工作区成果',status:field(r.status),at:number(r.updated_at),...sha256?{sha256}:{},...rel?{path:rel}:{}})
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
   return {receipts:receipts.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id)).slice(0,100),assets}
  })
 }
 revision(q:DockTarget):DockRevision{
  return this.store.readTx(tx=>{
   const t=task(tx,q),b=benchmark(tx,q.taskId)
   return {runId:b?.runId??null,revision:b?.revision??null,controlRevision:number(t.control_revision),
    steps:b?.steps??[],dispatchPaused:b?.dispatchPaused??false,
    generation:number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation)}
  })
 }
 topology(q:{sessionId:string;filterState?:string;cursor?:string;limit?:number}):DockTopology{
  this.store.readTx(tx=>assertAssistant(tx,q.sessionId))
  if(q.filterState!==undefined&&!states.includes(q.filterState as AssetState))return fail('unknown_lifecycle_state')
  const inventory=this.inventory??fail('topology_service_unavailable')
  const data=inventory.snapshot({...(q.filterState?{filterState:q.filterState}:{}),...(q.cursor?{cursor:q.cursor}:{}),limit:q.limit??50})
  return {...data,items:data.items.map(({physicalKey:_,...item})=>item),
   activeHolds:data.activeHolds.map(({physicalKey:_,...h})=>h),links:data.links.map(({metadata:_,...link})=>link)}
 }
}
