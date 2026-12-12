import {createHash} from 'node:crypto'
import type {FrozenAction} from '@cluskit/plugin-ops-store'
import {benchmarkComparable,decode,digestEvidence,record,type CoverageTx,type MeasurementBinding,type Metric,type Observed} from './coverage.ts'
import {validateBenchmarkBusinessArguments,type FrozenBenchmarkPreflight} from './preflight.ts'

const cap=262144
const hash=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{64}$/u.test(x)
const token=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=256&&x.trim()===x&&!/[\x00-\x1f\x7f]/u.test(x)
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)
const positive=(x:unknown):x is number=>finite(x)&&Number.isSafeInteger(x)&&x>0
const tokens=(x:unknown):x is string[]=>Array.isArray(x)&&x.length<=4096&&x.every(token)&&new Set(x).size===x.length
const fail=(s:string):never=>{throw Error(s)}

export interface HistoricalBenchmarkObservation extends Observed {targetRef:string;taskId:string;stepName:string;hasVerifiedOriginal:boolean}
export interface BenchmarkHistoryComparison {
 mode:'quantitative'|'side_by_side'
 reason:'matched'|'same_observation'|'original_unavailable'|'different_scope'|'different_configuration'|'different_parser'|'different_units'|'numeric_range'
 left:HistoricalBenchmarkObservation;right:HistoricalBenchmarkObservation
 differences:Record<string,{left:number;right:number;change:number;unit:string}>|null
}
export interface BenchmarkOriginal {
 resultId:string;operationId:string;providerId:string;remoteJobId:string;nativeResultId:string;evidenceUri:string;
 sha256:string;size:number;mimeType:'text/plain; charset=utf-8';text:string
}
const scalar=(v:unknown)=>token(v)||finite(v)||typeof v==='boolean'
function projectBinding(raw:unknown,expectedParser:string,expectedArgs:unknown):MeasurementBinding{
 const x=decode(raw),cfg=record(x?.actualConfig)
 if(!x||!token(x.benchmark)||x.scopeKind!=='node'&&x.scopeKind!=='group'||
  !tokens(x.memberRefs)||!tokens(x.memberKeys)||x.memberKeys.length!==x.memberRefs.length||
  x.memberRefs.length<(x.scopeKind==='group'?2:1)||x.scopeKind==='node'&&x.memberRefs.length!==1||
  !hash(x.argumentDigest)||x.argumentDigest!==expectedArgs||x.parserVersion!==expectedParser||
  !token(x.parserVersion)||!positive(x.sampleScale)||!tokens(x.deviceIds)||!cfg||Object.keys(cfg).length>128||
  !Object.entries(cfg).every(([k,v])=>token(k)&&scalar(v))||typeof x.measured!=='boolean'||
  x.profileConfigDigest!==undefined&&!hash(x.profileConfigDigest)||x.round!==undefined&&!positive(x.round)||
  x.expectedRounds!==undefined&&!positive(x.expectedRounds))return fail('invalid_historical_measurement')
 // Copy exactly the immutable comparable fields, not executionStart (time of
 // a particular repeat), local IDs, active TTL, or incidental server identity.
 return {benchmark:x.benchmark,scopeKind:x.scopeKind,memberRefs:x.memberRefs,memberKeys:x.memberKeys,argumentDigest:x.argumentDigest,
  parserVersion:x.parserVersion,sampleScale:x.sampleScale,deviceIds:x.deviceIds,actualConfig:cfg as MeasurementBinding['actualConfig'],
  measured:x.measured,round:x.round??1,expectedRounds:x.expectedRounds??1,...x.profileConfigDigest?{profileConfigDigest:x.profileConfigDigest}:{}}
}
function stored(tx:CoverageTx,id:string){
 if(typeof id!=='string'||!/^bench-evidence-[0-9a-f]{64}(?:-original)?$/u.test(id))return fail('invalid_benchmark_result_id')
 const r=tx.prepare(`SELECT r.result_id,r.operation_id,r.object_ref,r.metrics_json,r.parser_version,r.evidence_uri,
  a.provider_id,a.remote_job_id,a.native_result_id,a.observed_at,a.original_sha256,a.rule_binding_json,a.request_key,p.provider_revision,
  CASE WHEN length(a.original_bytes) BETWEEN 1 AND ? THEN a.original_bytes END AS original_bytes,
  s.step_id,s.step_name,s.params_json,b.run_id,o.task_id,o.params_digest,o.kind
 FROM benchmark_results r JOIN benchmark_result_sources a USING(result_id)
 JOIN ops_operations o ON o.operation_id=r.operation_id AND o.kind IN('benchmark_run','action') AND o.step_id=r.step_id
  AND a.provider_id=o.provider_id AND a.request_key=o.request_key AND a.remote_job_id=o.remote_job_id
 JOIN ops_operation_bindings p ON p.operation_id=o.operation_id AND p.provider_revision=a.provider_revision
 JOIN benchmark_steps s ON s.step_id=r.step_id AND s.operation_id=o.operation_id AND s.parser_version=r.parser_version
 JOIN benchmark_runs b ON b.run_id=s.run_id AND b.task_id=o.task_id
 WHERE r.result_id=?`).get(cap,id)
 if(!r||!token(r.evidence_uri)||r.evidence_uri!=='cluskit://benchmark-evidence/'+id||
  !token(r.operation_id)||!token(r.remote_job_id)||!token(r.task_id)||!token(r.object_ref)||!token(r.step_name)||!token(r.provider_id)||
  typeof r.native_result_id!=='string'||!/^[0-9a-f]{32}:[1-9][0-9]*$/u.test(r.native_result_id)||!positive(r.observed_at))return fail('historical_benchmark_result_unavailable')
 let argumentDigest=r.params_digest
 if(r.kind==='action'){
  const link=tx.prepare(`SELECT a.frozen_json,s.preflight_json,s.preflight_hash FROM action_operation_links a
   JOIN benchmark_action_steps s USING(step_execution_id) WHERE a.operation_id=? AND s.step_id=? AND s.run_id=?`).get(r.operation_id,r.step_id!,r.run_id!)
  const frozen=link?decode(link.frozen_json) as unknown as FrozenAction:undefined,preflight=record(frozen?.domainPreflight)??decode(link?.preflight_json)
  if(!frozen)return fail('historical_benchmark_result_unavailable')
  if(!frozen.domain||frozen.domain.kind!=='benchmark'||frozen.domain.runId!==r.run_id||frozen.domain.stepId!==r.step_id||frozen.operationId!==r.operation_id||frozen.taskId!==r.task_id||
   frozen.providerId!==r.provider_id||frozen.providerRevision!==r.provider_revision||frozen.requestKey!==r.request_key||digestEvidence(preflight)!==frozen.domain.preflightHash||
   digestEvidence(frozen.wireArgs??frozen.args)!==r.params_digest)fail('historical_benchmark_result_unavailable')
  const {idempotency_key,sync,...business}=frozen.args as Record<string,unknown>
  if(idempotency_key!==frozen.requestKey||sync!==false)fail('historical_benchmark_result_unavailable')
  argumentDigest=digestEvidence(validateBenchmarkBusinessArguments(preflight as unknown as FrozenBenchmarkPreflight,record(decode(r.params_json)?.args)??{},business))
 }
 const binding=projectBinding(r.rule_binding_json,String(r.parser_version),argumentDigest),raw=decode(r.metrics_json)
 if(!raw||Object.keys(raw).length>128)return fail('invalid_historical_measurement')
 const metrics:Record<string,Metric>=Object.create(null)
 for(const [key,val] of Object.entries(raw)){
  const item=record(val);if(!token(key)||!item||!finite(item.value)||!token(item.unit))return fail('invalid_historical_measurement')
  metrics[key]={value:item.value,unit:item.unit}
 }
 let original:{sha256:string;size:number;text:string}|null=null
 if(binding.measured&&hash(r.original_sha256)&&r.original_bytes instanceof Uint8Array&&r.original_bytes.byteLength>0&&r.original_bytes.byteLength<=cap&&
    createHash('sha256').update(r.original_bytes).digest('hex')===r.original_sha256)try{
  // A UTF8 BOM is part of the original log; preserve it, CRLF and trailing newlines.
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(r.original_bytes)
  if(!text.includes('\x00')&&Buffer.from(text,'utf8').equals(r.original_bytes))original={sha256:r.original_sha256,size:r.original_bytes.byteLength,text}
 }catch{/* Invalid text is never reconstructed from lossy conversion. */}
 const row:HistoricalBenchmarkObservation={resultId:id,operationId:r.operation_id,remoteJobId:r.remote_job_id,providerId:r.provider_id,
  nativeResultId:r.native_result_id,observedAt:r.observed_at,evidenceUri:r.evidence_uri,originalSha256:original?.sha256??null,
  metrics,binding,targetRef:r.object_ref,taskId:r.task_id,stepName:r.step_name,hasVerifiedOriginal:original!==null}
 return {row,original}
}

/** The owning RPC supplies authorization. No paths or remote handles are accepted from the caller. */
export function readBenchOriginal(tx:CoverageTx,resultId:string):BenchmarkOriginal{
 const {row,original}=stored(tx,resultId)
 if(!original)return fail('benchmark_original_unavailable')
 const {operationId,providerId,remoteJobId,nativeResultId,evidenceUri}=row
 return {resultId,operationId,providerId,remoteJobId,nativeResultId,evidenceUri,...original,mimeType:'text/plain; charset=utf-8'}
}
export function compareBenchResults(tx:CoverageTx,leftResultId:string,rightResultId:string):BenchmarkHistoryComparison{
 const a=stored(tx,leftResultId).row,b=stored(tx,rightResultId).row
 const side=(reason:BenchmarkHistoryComparison['reason']):BenchmarkHistoryComparison=>({mode:'side_by_side',reason,left:a,right:b,differences:null})
 if(!a.hasVerifiedOriginal||!b.hasVerifiedOriginal||!Object.keys(a.metrics).length||!Object.keys(b.metrics).length)return side('original_unavailable')
 if(a.operationId===b.operationId&&a.nativeResultId===b.nativeResultId)return side('same_observation')
 const l=a.binding,r=b.binding
 if(l.parserVersion!==r.parserVersion)return side('different_parser')
 const scope=(o:HistoricalBenchmarkObservation)=>[o.targetRef,o.binding.scopeKind,o.binding.memberRefs,o.binding.memberKeys,o.binding.deviceIds,o.binding.sampleScale]
 if(digestEvidence(scope(a))!==digestEvidence(scope(b)))return side('different_scope')
 if(digestEvidence(l)!==digestEvidence(r))return side('different_configuration')
 if(!benchmarkComparable(a,b,true))return side('different_units')
 const differences:NonNullable<BenchmarkHistoryComparison['differences']>=Object.create(null)
 for(const [key,m] of Object.entries(a.metrics)){
  const right=b.metrics[key]!,change=right.value-m.value
  if(!finite(change))return side('numeric_range')
  differences[key]={left:m.value,right:right.value,change,unit:m.unit}
 }
 return {mode:'quantitative',reason:'matched',left:a,right:b,differences}
}
