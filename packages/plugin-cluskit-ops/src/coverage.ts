import {isUtf8} from 'node:buffer'
import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {OpsStore} from '@cluskit/plugin-ops-store'

export type CoverageTx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
export interface CoverageRule {
 scopeKind:'node'|'group'
 benchmark:string
 parserVersion:string
 metrics:Record<string,{unit:string;min?:number;max?:number}>
 acceptanceEvidenceTtlMs:number
 memberRefs:string[]
 memberKeys:string[]
 argumentDigest:string
 sampleScale?:number
 deviceIds?:string[]
 profileConfigDigest?:string
 actualConfig?:Record<string,string|number|boolean>
}
export type Metric={value:number;unit:string}
export type Applicability='current'|'review_required'|'unavailable'
export interface MeasurementBinding {
 benchmark:string;scopeKind:CoverageRule['scopeKind'];memberRefs:string[];memberKeys:string[];
 argumentDigest:string;parserVersion:string;sampleScale:number;deviceIds:string[];profileConfigDigest?:string
 actualConfig:Record<string,string|number|boolean>
 measured:boolean;round?:number;expectedRounds?:number;executionStart?:number
}
const order=(a:string,b:string)=>a<b?-1:a>b?1:0
export const digestEvidence=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
export const record=(v:unknown):Record<string,unknown>|null=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))?v as Record<string,unknown>:null
export const decode=(v:unknown)=>{try{return record(JSON.parse(String(v)))}catch{return null}}
const token=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=250&&!/[\x00-\x1f\x7f]/u.test(v)
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v)
const integer=(v:unknown,low:number,high:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=low&&v<=high
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)
const tokens=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=4096&&v.every(token)&&new Set(v).size===v.length
const scalar=(v:unknown)=>finite(v)||token(v)||typeof v==='boolean'
export function asRule(raw:unknown):CoverageRule|null{
 const r=record(raw),scope=r?.scopeKind
 if(!r||scope!=='node'&&scope!=='group'||!token(r.benchmark)||!token(r.parserVersion)||!hash(r.argumentDigest)||
    !integer(r.acceptanceEvidenceTtlMs,1,Number.MAX_SAFE_INTEGER)||!tokens(r.memberRefs)||!tokens(r.memberKeys)||r.memberKeys.length!==r.memberRefs.length||
    r.memberRefs.length<(scope==='node'?1:2)||scope==='node'&&r.memberRefs.length!==1||
    r.deviceIds!==undefined&&!tokens(r.deviceIds)||r.sampleScale!==undefined&&!integer(r.sampleScale,1,65536)||
    r.profileConfigDigest!==undefined&&!hash(r.profileConfigDigest)||
    r.actualConfig!==undefined&&(!record(r.actualConfig)||!Object.values(r.actualConfig as object).every(scalar)))return null
 const m=record(r.metrics)
 if(!m||Object.keys(m).length<1||Object.keys(m).length>128)return null
 for(const [key,value] of Object.entries(m)){const x=record(value);if(!token(key)||!x||!token(x.unit)||x.min!==undefined&&!finite(x.min)||x.max!==undefined&&!finite(x.max)||finite(x.min)&&finite(x.max)&&x.min>x.max)return null}
 return r as unknown as CoverageRule
}
export interface Observed {resultId:string;operationId:string;remoteJobId:string;providerId:string;evidenceUri:string;
 originalSha256:string|null;nativeResultId:string;observedAt:number;metrics:Record<string,Metric>;binding:MeasurementBinding}
export interface CoverageCell {stepName:string;targetRef:string;scopeKind:'node'|'group'|null;status:Applicability;
 reason:string;passed:boolean;historical_observation:Observed|null;historical_observations:Observed[];validUntil:number|null}
export interface Denominator{state:'available'|'unavailable';total:number|null;passed:number;cells:CoverageCell[];
 /** 加速卡（DCU/GPU）也计入分母：total/passed 已含节点单元 + 每张卡；这两个字段保留拆分。 */
 deviceTotal:number;devicePassed:number}
export interface CoverageReport {
 version:2;required:Denominator;planned:Denominator;current_applicability:Applicability;
 basisDigest:string;validUntil:number|null;ready:boolean
}
const same=(a:unknown,b:unknown)=>a!==undefined&&b!==undefined&&canonicalMcpJson(a)===canonicalMcpJson(b)

/** Quantitative comparison never crosses dimensions or plan/authorization boundaries. */
export function benchmarkComparable(a:Observed,b:Observed,authorized:boolean){
 if(!authorized||!a.originalSha256||!b.originalSha256||!a.binding.measured||!b.binding.measured)return false
 return same(a.binding,b.binding)&&same(Object.fromEntries(Object.entries(a.metrics).map(([k,v])=>[k,v.unit])),
  Object.fromEntries(Object.entries(b.metrics).map(([k,v])=>[k,v.unit])))
}
function assess(rule:CoverageRule,o:Observed){
 const b=o.binding
 const result=b.measured&&o.originalSha256&&b.scopeKind===rule.scopeKind&&b.benchmark===rule.benchmark&&b.parserVersion===rule.parserVersion
  &&b.argumentDigest===rule.argumentDigest&&same(b.memberRefs,rule.memberRefs)&&same(b.memberKeys,rule.memberKeys)
  &&b.sampleScale===(rule.sampleScale??rule.memberRefs.length)&&same(b.deviceIds,rule.deviceIds??[])
  &&(rule.profileConfigDigest===undefined||b.profileConfigDigest===rule.profileConfigDigest)
  &&Object.entries(rule.actualConfig??{}).every(([k,v])=>b.actualConfig[k]===v)
 if(!result)return 'unverified_original_or_scope'
 for(const [name,want] of Object.entries(rule.metrics)){
  const m=Object.hasOwn(o.metrics,name)?o.metrics[name]:undefined
  if(!m||m.unit!==want.unit||!finite(m.value))return 'measurement_unavailable'
  if(want.min!==undefined&&m.value<want.min||want.max!==undefined&&m.value>want.max)return 'threshold_not_met'
 }
 return 'passed'
}
// A real maintenance command on a serving member is a durable boundary,
// even after lifecycle review or case closure. A healthy NHC, an open case
// or a manual lifecycle edit alone is not one. Match the run's generation
// (not the current daemon's), exact member and physical key. Read once per
// report; do not mutate historical results or invalidate unrelated members.
export function maintenanceFenceIn(tx:CoverageTx,taskId:string){
 const rows=tx.prepare(`SELECT b.run_id,b.admitted_at,i.target_ref,a.physical_key,max(c.saved_at) boundary
  FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id)
  JOIN incident_commands c ON c.generation=b.generation AND c.action='maintain'
  JOIN incident_qualification q ON q.incident_id=c.incident_id AND q.maintained_at=c.saved_at
  JOIN incidents i ON i.incident_id=q.incident_id
  JOIN ops_assets a ON a.object_ref=i.target_ref AND a.kind='node'
  WHERE r.task_id=? AND q.previous_state='in_service' AND json_extract(c.detail_json,'$.stateBefore')='in_service'
   AND json_extract(c.detail_json,'$.hypothesisId')=q.confirmed_hypothesis_id
   AND i.target_ref IN (SELECT value FROM json_each(CASE WHEN json_valid(b.binding_json) THEN b.binding_json END,'$.members'))
  GROUP BY b.run_id,i.target_ref,a.physical_key`).all(taskId)
 return (runId:string,ref:string,key:string,start=Infinity)=>rows.some(r=>r.run_id===runId&&r.target_ref===ref&&
  r.physical_key===key&&Number(r.boundary)>=Math.min(Number(r.admitted_at),start))
}
function current(tx:CoverageTx,rule:CoverageRule,target:string,o:Observed,now:number,runId:string,blocked:ReturnType<typeof maintenanceFenceIn>){
 if(!Number.isSafeInteger(o.observedAt)||o.observedAt<=0||o.observedAt>now||now-o.observedAt>=rule.acceptanceEvidenceTtlMs)return false
 const since=o.binding.executionStart??o.observedAt
 const asset=tx.prepare('SELECT kind,physical_key,lifecycle_state FROM ops_assets WHERE object_ref=?')
 const drift=tx.prepare('SELECT 1 FROM asset_drift_events WHERE object_ref=? AND (observed_at>=? OR created_at>=?) LIMIT 1')
 const changed=tx.prepare(`WITH RECURSIVE ancestors(ref) AS (SELECT ? UNION
  SELECT parent_ref FROM asset_topology_relations e JOIN ancestors a ON a.ref=e.child_ref WHERE e.relation_category='membership')
  SELECT 1 FROM pod_delivery_invalidations v JOIN ancestors a ON a.ref=v.target_ref WHERE v.observed_at>=? LIMIT 1`)
 if(!asset.get(target)||drift.get(target,since,since)||changed.get(target,since))return false
 if(rule.scopeKind==='node'&&rule.memberRefs[0]!==target)return false
 const member=tx.prepare(`WITH RECURSIVE m(ref) AS (SELECT child_ref FROM asset_topology_relations WHERE parent_ref=? AND relation_category='membership'
 UNION SELECT e.child_ref FROM m JOIN asset_topology_relations e ON e.parent_ref=m.ref AND e.relation_category='membership') SELECT ref FROM m WHERE ref=?`)
 for(const [i,ref] of rule.memberRefs.entries()){
  const a=asset.get(ref)
  if(!a||a.kind!=='node'||typeof a.physical_key!=='string'||a.physical_key!==rule.memberKeys[i]||['pending_admission','pending_review','pending_identity','maintenance','retired'].includes(String(a.lifecycle_state))||
     blocked(runId,ref,a.physical_key,Math.min(since,o.observedAt))||drift.get(ref,since,since)||changed.get(ref,since)||rule.scopeKind==='group'&&!member.get(target,ref))return false
 }
 for(const device of rule.deviceIds??[]){
  const byKey=tx.prepare("SELECT object_ref FROM ops_assets WHERE physical_key=? AND kind='accelerator'").all(device)
  if(byKey.length!==1)return false
  const ref=String(byKey[0]!.object_ref),a=asset.get(ref)
  if(!a||a.kind!=='accelerator'||a.lifecycle_state==='retired'||drift.get(ref,since,since)||changed.get(ref,since)||
       !rule.memberRefs.some(parent=>!!member.get(parent,ref)))return false
 }
 return true
}
export function coverageReport(tx:CoverageTx,input:{taskId:string,targetRef:string,now?:number}):CoverageReport{
 const {taskId,targetRef}=input,now=input.now??Date.now()
 const plans=tx.prepare(`SELECT c.cell_id,c.step_id,c.step_name,c.target_ref,c.required_rule_json,c.active,s.status AS step_status
  FROM benchmark_plan_cells c JOIN benchmark_runs b USING(run_id) JOIN benchmark_steps s USING(step_id)
  WHERE b.task_id=? AND b.target_ref=? ORDER BY c.step_name,c.target_ref,c.cell_id`).all(taskId,targetRef)
 const required=plans.length?tx.prepare('SELECT step_name,target_ref,required_rule_json FROM benchmark_coverage_baselines WHERE task_id=? ORDER BY step_name,target_ref').all(taskId):[]
 const blocked=maintenanceFenceIn(tx,taskId)
 const results=tx.prepare(`SELECT b.run_id,r.*,a.provider_id,a.remote_job_id,a.observed_at,a.original_sha256,a.native_result_id,
  a.rule_binding_json,s.step_name
  FROM benchmark_results r JOIN benchmark_result_sources a USING(result_id) JOIN benchmark_steps s USING(step_id)
  JOIN benchmark_runs b USING(run_id) WHERE b.task_id=? AND b.target_ref=? ORDER BY a.observed_at DESC,r.result_id`).all(taskId,targetRef)
 // Recheck the persisted original, not just its claimed digest/length. Fetch
 // one bounded blob at a time; the same result can occur in both denominators.
 // Never cache across snapshots or by digest (different rows can claim it).
 const originals=new Map<string,string|null>()
 const readOriginal=tx.prepare(`SELECT a.original_bytes FROM benchmark_result_sources a
  JOIN benchmark_results r USING(result_id)
  JOIN benchmark_steps s ON s.step_id=r.step_id AND s.operation_id=r.operation_id AND s.parser_version=r.parser_version
  JOIN benchmark_runs b ON b.run_id=s.run_id
  JOIN ops_operations o ON o.operation_id=r.operation_id AND o.task_id=b.task_id AND o.step_id=s.step_id
   AND o.provider_id=a.provider_id AND o.request_key=a.request_key AND o.remote_job_id=a.remote_job_id
  JOIN ops_operation_bindings p ON p.operation_id=o.operation_id AND p.provider_revision=a.provider_revision
  WHERE a.result_id=? AND b.task_id=? AND b.target_ref=? AND a.observed_at>=o.created_at
   AND (o.kind='benchmark_run' OR (o.kind='action' AND EXISTS(
    SELECT 1 FROM benchmark_action_steps x JOIN action_operation_links l USING(step_execution_id)
    WHERE x.step_id=s.step_id AND x.run_id=s.run_id AND l.operation_id=o.operation_id)))
   AND typeof(a.original_bytes)='blob' AND length(a.original_bytes) BETWEEN 1 AND 262144`)
 function verifiedOriginal(id:string,sha:unknown){
  if(!hash(sha))return null
  const prior=originals.get(id)
  if(prior!==undefined)return prior
  const raw=readOriginal.get(id,taskId,targetRef)?.original_bytes
  const verified=raw instanceof Uint8Array&&isUtf8(raw)&&!raw.includes(0)&&
   createHash('sha256').update(raw).digest('hex')===sha?sha:null
  originals.set(id,verified)
  return verified
 }
 function cell(row:typeof plans[number],isPlan:boolean):CoverageCell{
  const rule=asRule(decode(row.required_rule_json)),stepName=String(row.step_name),target=String(row.target_ref)
  const base={stepName,targetRef:target,scopeKind:rule?.scopeKind??null}
  if(!rule)return {...base,status:'review_required',reason:'missing_applicability_rule',passed:false,historical_observation:null,historical_observations:[],validUntil:null}
  const rows=results.filter(r=>r.object_ref===target&&r.step_name===stepName&&(!isPlan||r.step_id===row.step_id))
  const observed=rows.flatMap(r=>{
   const b=decode(r.rule_binding_json),m=decode(r.metrics_json)
   if(!b||!m)return []
   const metrics:Record<string,Metric>=Object.create(null)
   for(const [k,v] of Object.entries(m)){const x=record(v);if(x&&finite(x.value)&&token(x.unit))metrics[k]={value:x.value,unit:x.unit}}
   const obs:Observed={resultId:String(r.result_id),operationId:String(r.operation_id),remoteJobId:String(r.remote_job_id),
    providerId:String(r.provider_id),nativeResultId:String(r.native_result_id),evidenceUri:String(r.evidence_uri),originalSha256:verifiedOriginal(String(r.result_id),r.original_sha256),
    observedAt:Number(r.observed_at),binding:b as unknown as MeasurementBinding,metrics}
   return [{r,obs,assessment:assess(rule,obs)}]
  })
  if(!observed.length)return {...base,status:'unavailable',reason:'measurement_unavailable',passed:false,historical_observation:null,historical_observations:[],validUntil:null}
  // A single one-round native invocation is one score. Conflicting results or
  // a duplicate event for a different invocation cannot substitute for a missing cell.
  const mostRecent=observed[0]!
  const rounds=new Map<number,typeof mostRecent>()
  let conflicts=false
  for(const x of observed.filter(x=>x.obs.operationId===mostRecent.obs.operationId)){
   const round=x.obs.binding.round??1,previous=rounds.get(round)
   if(previous&&x.obs.nativeResultId!==previous.obs.nativeResultId)conflicts=true
   if(!previous||!previous.obs.originalSha256&&x.obs.originalSha256)rounds.set(round,x)
  }
  const expected=mostRecent.obs.binding.expectedRounds??1,
    complete=integer(expected,1,1000)&&rounds.size===expected&&[...rounds.keys()].every(i=>i>=1&&i<=expected)
  const selected=[...rounds.values()].sort((a,b)=>(b.obs.binding.round??1)-(a.obs.binding.round??1)),head=selected[0]!
  const valid=!conflicts&&complete&&selected.every(x=>x.assessment!=='unverified_original_or_scope'&&x.assessment!=='measurement_unavailable'&&x.r.applicability==='current'&&current(tx,rule,target,x.obs,now,String(x.r.run_id),blocked))
  const passed=valid&&selected.every(x=>x.assessment==='passed')
  return {...base,status:valid?'current':'review_required',reason:conflicts?'conflicting_measurements':!complete?'incomplete_rounds':valid?(passed?'passed':'threshold_not_met'):head.assessment==='passed'?'stale_evidence':head.assessment,
   passed,historical_observation:head.obs,historical_observations:selected.map(x=>x.obs),validUntil:valid?Math.min(...selected.map(x=>x.obs.observedAt+rule.acceptanceEvidenceTtlMs)):null}
 }
 function denominator(rows:typeof plans,isPlan:boolean):Denominator{
  const cells=rows.map(row=>cell(row,isPlan))
  // V2 dual denominator: every accelerator (DCU/GPU) bound by a cell rule also
  // counts as one denominator item, in addition to the node/group cell. A
  // device-scoped cell only passes when its result binds all of those cards.
  let deviceTotal=0,devicePassed=0
  for(const [i,c] of cells.entries()){
   const n=asRule(decode(rows[i]!.required_rule_json))?.deviceIds?.length??0
   if(!n)continue
   deviceTotal+=n
   if(c.passed)devicePassed+=n
  }
  const cellPassed=cells.filter(c=>c.passed).length
  return {state:cells.length?'available':'unavailable',total:cells.length?cells.length+deviceTotal:null,passed:cellPassed+devicePassed,cells,deviceTotal,devicePassed}
 }
 const req=denominator(required,false),planned=denominator(plans.filter(p=>p.active===1),true),cells=[...req.cells,...planned.cells]
 const applicable:Applicability=cells.some(c=>c.status==='review_required')?'review_required':cells.length&&cells.every(c=>c.status==='current')?'current':'unavailable'
 const ready=applicable==='current'&&req.total!==null&&planned.total!==null&&req.passed===req.total&&planned.passed===planned.total
 const validUntil=ready?Math.min(...cells.map(c=>c.validUntil!)):null
 // Keep the digest compatible with previously signed bases: the cell set is
 // the identity, the displayed totals are derived from the same cells/rules.
 const legacy=(d:Denominator)=>({state:d.state,total:d.cells.length||null,passed:d.cells.filter(c=>c.passed).length,cells:d.cells})
 const basisDigest=digestEvidence({taskId,targetRef,required:legacy(req),planned:legacy(planned)})
 return {version:2 as const,required:req,planned,current_applicability:applicable,basisDigest,validUntil,ready}
}
