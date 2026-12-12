import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {ActionBindingRef,ActionOriginalKey,ActionPreparedValidator} from '@cluskit/plugin-ops-store'
import type {ConfigurationAuditControl} from './config-audit-control.ts'
import {readServingProbe,type ServingReadSources,type ServingReadPin,type ServingReadScope,type ServingSchedulerResult} from './serving-probe.ts'

type Draft=ReturnType<ConfigurationAuditControl['previewChange']>
type Member=Draft['draft']['batches'][number]['targets'][number]
type Scope=Pick<Member,'objectRef'|'physicalKey'|'configurationRevision'>&{generation:number;previewDigest:string}
type OriginalRef={operationId:string;providerId:string;providerRevision:string;requestKey:string;remoteJobId:string|null}
export type ChangeOperation=OriginalRef&{startedAt:number;state:'prepared'|'dispatched'|'running'|'unknown'|'completed'|'failed'}
export type ChangeExit=OriginalRef&{receiptRef:string;remoteExitVerified:boolean;outcome:'completed'|'failed';recordedAt:number}
type Sources={drainCatalog:string;probeCatalog:string}
type Observation=Scope&{sourceCatalog:string;observedAt:number;receiptDigest:string}
export type ChangeDrain=Observation&{serving:boolean;drained:boolean}
export type ChangeProbe=Observation&{healthy:boolean;operationId:string;exitReceiptRef:string}
type LedgerTransition=Pick<ReturnType<typeof import('./config-change-ledger-transition.ts').readConfigurationLedgerTransitionIn>,
 'state'|'objectRef'|'physicalKey'|'generation'|'operationId'|'originalExitReceipt'|'recordedAt'|'priorConfigurationRevision'|'configurationRevision'|'artifactSha256'|'invalidationId'>
export type ChangeFacts={drain?:ChangeDrain;operation?:ChangeOperation;exit?:ChangeExit;probe?:ChangeProbe;transition?:LedgerTransition}
const sha=(v:string)=>/^[a-f0-9]{64}$/u.test(v)
const time=(v:number)=>Number.isSafeInteger(v)&&v>0
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const identity=(m:Scope,o:Scope)=>o.previewDigest===m.previewDigest&&o.generation===m.generation&&o.objectRef===m.objectRef&&o.physicalKey===m.physicalKey&&o.configurationRevision===m.configurationRevision
const fresh=(v:number,notBefore:number,now:number,maxAge:number)=>time(v)&&v>=notBefore&&v<=now&&now-v<=maxAge
const exactExit=(o:ChangeOperation,e:ChangeExit)=>!!e.receiptRef&&e.operationId===o.operationId&&e.providerId===o.providerId&&
 e.providerRevision===o.providerRevision&&e.requestKey===o.requestKey&&e.remoteJobId!==null&&e.remoteJobId===o.remoteJobId

/** Only an operation linked by the future typed configuration continuation is
 * eligible. An old benchmark/serving operation must never become a B04 exit. */
export function configurationOriginalMatches(original:ActionOriginalKey,q:{operationId:string;target:Scope;binding:ActionBindingRef;requestKey:string}){
 const member=original.frozen.targetSnapshot.targets[0],f=original.frozen
 return original.operationId===q.operationId&&original.generation===q.target.generation&&original.requestKey===q.requestKey&&
  f.binding.action==='configuration.install'&&f.bindingDigest===q.binding.sha256&&
  f.actionRef.binding.bindingId===q.binding.bindingId&&f.actionRef.binding.version===q.binding.version&&
  f.targetSnapshot.targets.length===1&&member?.objectRef===q.target.objectRef&&member.physicalKey===q.target.physicalKey&&
  member.configurationRevision===q.target.configurationRevision&&
  !!f.domainPreflight&&typeof f.domainPreflight==='object'&&!Array.isArray(f.domainPreflight)&&f.domainPreflight.previewDigest===q.target.previewDigest
}
type Tx=Parameters<ActionPreparedValidator>[0]
/** The future continuation must load original through ActionAuthority, in this
 * same transaction. Only an independent EXITED row can be used here. */
export function readConfigurationOriginalIn(tx:Tx,original:ActionOriginalKey,q:Parameters<typeof configurationOriginalMatches>[1]){
 if(!configurationOriginalMatches(original,q))throw Error('configuration_change_original_scope_changed')
 const row=tx.prepare("SELECT effect_state,created_at,remote_job_id,provider_id,request_key,generation FROM ops_operations WHERE operation_id=? AND kind='action'").get(original.operationId)
 if(!row||row.generation!==original.generation||row.provider_id!==original.providerId||row.request_key!==original.requestKey||
    row.effect_state!==original.state||row.remote_job_id!==original.remoteJobId)throw Error('configuration_change_original_scope_changed')
 const start=tx.prepare("SELECT wire_at FROM action_transport_attempts WHERE operation_id=? AND phase='start' ORDER BY rowid LIMIT 1").get(original.operationId)
 const linked=tx.prepare('SELECT 1 FROM action_operation_links WHERE operation_id=? AND step_execution_id=?').get(original.operationId,original.frozen.stepExecutionId)
 if(!linked)throw Error('configuration_change_original_scope_changed')
 const operation:ChangeOperation={operationId:original.operationId,providerId:original.providerId,providerRevision:original.providerRevision,
  requestKey:original.requestKey,remoteJobId:original.remoteJobId,startedAt:Number(start?.wire_at??row.created_at),state:original.state as ChangeOperation['state']}
 // A local PREPARED row, or a Start ACK marked complete, is not independent
 // evidence. Absence of a settled original is deliberately projected unknown.
 const outcome=operation.state==='completed'?'completed':operation.state==='failed'?'failed':null
 if(!outcome||start?.wire_at==null||!operation.remoteJobId?.trim())return {operation}
 const proof=tx.prepare(`SELECT receipt_id,received_at FROM ops_effect_receipts
  WHERE operation_id=? AND generation=? AND provider_id=? AND request_key=? AND remote_job_id=?
  AND received_at>=? AND recovery_attempt_id IS NULL AND remote_execution_state='EXITED'
  AND remote_exit_verified=1 AND length(remote_exit_generation)=32 AND remote_exit_generation NOT GLOB '*[^0123456789abcdef]*'
  AND (outcome=? OR (?='failed' AND outcome='cancelled'))
  ORDER BY received_at,rowid LIMIT 1`).get(operation.operationId,original.generation,operation.providerId,operation.requestKey,
   operation.remoteJobId,operation.startedAt,outcome,outcome)
 if(!proof)return {operation}
 const exit:ChangeExit={operationId:operation.operationId,providerId:operation.providerId,providerRevision:operation.providerRevision,
  requestKey:operation.requestKey,remoteJobId:operation.remoteJobId,
  receiptRef:'ops-effect-receipt:'+String(proof.receipt_id),recordedAt:Number(proof.received_at),remoteExitVerified:true,outcome}
 return {operation,exit}
}
export function evaluateConfigurationProgress(q:{plan:Draft;sources:Sources;facts:ReadonlyMap<string,ChangeFacts>;now:number;maxAgeMs:number;currentGeneration:number;currentScopeDigest:string}){
 if(!time(q.now)||!time(q.maxAgeMs)||q.maxAgeMs>300000||!sha(q.sources.drainCatalog)||!sha(q.sources.probeCatalog)||
    q.sources.drainCatalog===q.sources.probeCatalog)throw Error('configuration_change_observation_scope_invalid')
 const scopeCurrent=q.currentGeneration===q.plan.generation&&q.currentScopeDigest===q.plan.scopeDigest
 const {notBefore,notAfter}=q.plan.draft.window
 const completed=new Set<number>()
 return q.plan.draft.batches.flatMap(batch=>{
  const prior=batch.dependsOn.every(number=>completed.has(number))
  const rows=batch.targets.map(member=>{
   const scope={...member,generation:q.plan.generation,previewDigest:q.plan.previewDigest}
   const f=q.facts.get(member.objectRef)
   const o=f?.operation,d=f?.drain,p=f?.probe,e=f?.exit
   const view=(state:'stale_plan'|'waiting_window'|'waiting_batch'|'awaiting_drain'|'ready_for_existing_action_gate'|'reconcile_original'|'failed'|'awaiting_probe'|'verified'|'evidence_conflict',reason?:string)=>
    ({objectRef:member.objectRef,batch:batch.batch,canary:batch.canary,state,...reason?{reason}:{},...o?{operationId:o.operationId}:{}})
   if(!scopeCurrent)return o?view('reconcile_original','frozen_scope_changed'):view('stale_plan','frozen_scope_changed')
   // Existing responsibility is evaluated even outside the window. Window
   // expiry never changes remote outcome or releases a hold.
   if(o){
    if(!prior||!time(o.startedAt)||o.startedAt<notBefore||o.startedAt>=notAfter||o.startedAt>q.now)return view('evidence_conflict','unexpected_operation_scope')
    if(!d||!identity(scope,d)||d.sourceCatalog!==q.sources.drainCatalog||!d.drained||d.serving||!sha(d.receiptDigest)||
       !fresh(d.observedAt,notBefore,o.startedAt,q.maxAgeMs))return view('evidence_conflict','drain_not_proved_at_start')
    if(!e||!exactExit(o,e)||!e.remoteExitVerified||!time(e.recordedAt)||e.recordedAt<o.startedAt||e.recordedAt>q.now)
     return view('reconcile_original','independent_original_exit_required')
    if(!['completed','failed'].includes(o.state))return view('reconcile_original','original_effect_not_settled')
    if(e.outcome!==o.state)return view('evidence_conflict','exit_outcome_conflict')
    if(e.outcome==='failed')return view('failed','original_operation_failed')
    // The drain predates installation. Only the local Ledger may advance the
    // revision used for the post-install probe; never infer it from the probe.
    const t=f?.transition
    if(!t||t.state!=='recorded'||!/^configuration-action:[a-f0-9]{64}$/u.test(t.invalidationId)||
       t.operationId!==o.operationId||t.originalExitReceipt!==e.receiptRef||t.artifactSha256!==q.plan.draft.artifact.sha256||
       t.objectRef!==member.objectRef||t.physicalKey!==member.physicalKey||t.generation!==scope.generation||
       t.priorConfigurationRevision!==member.configurationRevision||!sha(t.configurationRevision)||t.configurationRevision===member.configurationRevision||
       t.recordedAt===null||!time(t.recordedAt)||t.recordedAt<e.recordedAt||
       !p||!identity({...scope,configurationRevision:t.configurationRevision},p)||p.sourceCatalog!==q.sources.probeCatalog||
       p.operationId!==o.operationId||p.exitReceiptRef!==e.receiptRef||!sha(p.receiptDigest)||!fresh(p.observedAt,t.recordedAt,q.now,q.maxAgeMs))
     return view('awaiting_probe','independent_post_exit_probe_required')
    return p.healthy?view('verified'):view('failed','independent_business_probe_failed')
   }
   if(e||p||f?.transition)return view('evidence_conflict','observation_without_original')
   if(!prior)return view('waiting_batch')
   if(q.now<notBefore||q.now>=notAfter)return view('waiting_window')
   if(!d||!identity(scope,d)||d.sourceCatalog!==q.sources.drainCatalog||!d.drained||d.serving||
      !sha(d.receiptDigest)||!fresh(d.observedAt,notBefore,q.now,q.maxAgeMs))return view('awaiting_drain')
   // The word "ready" only means an independent drain has been observed.
   // ActionAuthority still must check approvals, restore evidence and holds.
   return view('ready_for_existing_action_gate')
  })
  if(rows.every(row=>row.state==='verified'))completed.add(batch.batch)
  return rows
 })
}
type DrainInput={scope:Scope;read:ServingReadScope;pin:ServingReadPin;catalog:string}
function validateRead(q:DrainInput){
 if(q.scope.objectRef!==q.read.objectRef||q.scope.physicalKey!==q.read.physicalKey||q.pin.catalogDigest!==q.catalog||
    !time(q.scope.generation)||!sha(q.scope.previewDigest)||!sha(q.catalog))throw Error('configuration_change_observation_scope_invalid')
}
export async function collectConfigurationDrain(sources:ServingReadSources,q:DrainInput,guard:()=>void,signal?:AbortSignal):Promise<ChangeDrain>{
 validateRead(q)
 if(q.pin.parser!=='cluskit_serving_scheduler_v1')throw Error('configuration_change_observation_scope_invalid')
 const r=await sources.read(q.pin,q.read,guard,signal) as ServingSchedulerResult
 return {...q.scope,sourceCatalog:q.catalog,observedAt:r.observedAt,receiptDigest:digest([r.sourceDigest,q.scope]),
  serving:r.serving,drained:r.drained}
}
export async function collectConfigurationProbe(sources:ServingReadSources,q:DrainInput&{operation:ChangeOperation;exit:ChangeExit},guard:()=>void,signal?:AbortSignal,onUnavailable?:()=>void):Promise<ChangeProbe>{
 validateRead(q)
 if(q.pin.parser!=='cluskit_serving_probe_v1'||q.operation.state!=='completed'||q.exit.outcome!=='completed'||!q.exit.remoteExitVerified||
    !exactExit(q.operation,q.exit)||!time(q.exit.recordedAt)||q.exit.recordedAt<q.operation.startedAt||q.read.notBefore<q.exit.recordedAt)
  throw Error('configuration_change_original_exit_unproved')
 const r=await readServingProbe(sources,q.pin,q.read,guard,signal,onUnavailable)
 return {...q.scope,sourceCatalog:q.catalog,observedAt:r.observedAt,receiptDigest:digest([r.sourceDigest,q.scope,q.operation.operationId,q.exit.receiptRef]),
  operationId:q.operation.operationId,exitReceiptRef:q.exit.receiptRef,healthy:r.healthy}
}

/** Compensation is another separately reviewed operation, never a retry of
 * the original (and never an automatic release of the original reservation). */
export function evaluateConfigurationCompensation(q:{
 plan:Draft;original:ChangeOperation;originalExit?:ChangeExit
 compensation?:ChangeOperation;compensationExit?:ChangeExit
 now:number
}){
 const {plan,original,originalExit,compensation,compensationExit}=q
 if(!time(q.now))throw Error('configuration_change_observation_scope_invalid')
 const exited=(o:ChangeOperation,e:ChangeExit|undefined)=>!!e&&exactExit(o,e)&&e.remoteExitVerified&&
  (o.state==='completed'||o.state==='failed')&&o.state===e.outcome&&time(e.recordedAt)&&e.recordedAt>=o.startedAt&&e.recordedAt<=q.now
 if(!exited(original,originalExit))return {state:'reconcile_original' as const,startsAnother:false as const}
 if(plan.draft.reversibility.kind==='manual_recovery')return {state:'manual_recovery_required' as const,startsAnother:false as const}
 if(!compensation)return {state:'new_owner_action_required' as const,startsAnother:false as const}
 if(compensation.operationId===original.operationId||
    compensation.providerId===original.providerId&&compensation.requestKey===original.requestKey||
    compensation.providerId===original.providerId&&compensation.remoteJobId!==null&&compensation.remoteJobId===original.remoteJobId||
    compensation.startedAt<originalExit!.recordedAt)
  return {state:'compensation_identity_conflict' as const,startsAnother:false as const}
 if(!exited(compensation,compensationExit))return {state:'reconcile_compensation' as const,startsAnother:false as const}
 if(compensationExit!.outcome==='failed')return {state:'manual_recovery_required' as const,startsAnother:false as const}
 return {state:'compensation_exited_verification_required' as const,startsAnother:false as const}
}
