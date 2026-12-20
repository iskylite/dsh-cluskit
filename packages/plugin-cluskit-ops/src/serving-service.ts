import {randomUUID} from 'node:crypto'
import {TaskControl,assertAssistantDisplayIn,assertTaskAssistantIn,stampAssistantObjectIn,type OpsStore,type ActionBindingRef,type ServingActionDomainPort,type ServingActionSnapshot,type FrozenAction,type OwnerActionCAS,type ServingWorkPreview} from '@cluskit/plugin-ops-store'
import {assertNoPhysicalHolds,nhcInbandScope,nhcResultIn,incidentRetestStepIn} from '@cluskit/plugin-cluster-ledger'
import type {Gateway} from '@cluskit/plugin-ops-mcp'
import {ledgerActionTargets,validateActionReservation} from './action-targets.ts'
import {acceptedServingBasisIn,completeServingDeliveryIn} from './pod-delivery.ts'
import {assertIncidentRequalificationIn,currentIncidentRecheckIn,incidentProbeResultPrefix,incidentRequalificationKind,type IncidentRequalificationHandoff} from './incidents.ts'
import {verifyNhcEvidence,type NhcService} from './nhc.ts'
import {ServingReadSources,readServingProbe,type ServingSchedulerResult,type ServingReadGateway} from './serving-probe.ts'
import {servingBody,servingDigest,servingId,asActionJson,type ServingProfileInput,type ServingProfile,type ServingPrepareRequest,type ServingMutation,type ServingPlanBody,type ServingTx} from './serving-contract.ts'

type RecoveryRefreshRequest={sessionId:string;incidentId:string;servingPlanId:string;expectedGeneration:number;requestKey:string}
type RecoveryRefresh={servingPlanId:string;incidentId:string;sessionId:string;requestedAt:number;requestKey:string}
type RecoveryRefreshResult={state:'verified'|'failed'|'unknown';verificationId?:string}
const refreshKind='incident_recovery_probe_request',refreshResultKind='incident_recovery_probe_result'
type Row=NonNullable<ReturnType<ReturnType<ServingTx['prepare']>['get']>>
const errorCode=(e:unknown)=>e instanceof Error&&/^[a-z][a-z0-9_]{1,100}$/u.test(e.message)?e.message:'serving_progress_unknown'
const number=(n:unknown,min:number,max:number)=>{if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_serving_profile');return n}
const planIn=(d:ServingTx,id:string)=>d.prepare('SELECT * FROM serving_plans WHERE serving_plan_id=?').get(id)??(()=>{throw Error('serving_plan_not_found')})()
function receipt(d:ServingTx,key:string,kind:string,body:unknown){const r=d.prepare('SELECT * FROM serving_owner_receipts WHERE request_key=?').get(key);if(r&&(r.kind!==kind||r.input_digest!==servingDigest(body)))throw Error('request_key_conflict');return r?JSON.parse(String(r.result_json)):undefined}
function save(d:ServingTx,key:string,kind:string,body:unknown,result:unknown,now:number){if(key.startsWith(incidentProbeResultPrefix)!==(kind===refreshResultKind))throw Error('invalid_serving_request');d.prepare('INSERT INTO serving_owner_receipts VALUES(?,?,?,?,?)').run(key,kind,servingDigest(body),JSON.stringify(result),now)}
function assertBinding(d:ServingTx,ref:ActionBindingRef,action:string){const row=d.prepare('SELECT b.*,h.enabled,h.version AS head_version FROM action_bindings b JOIN action_binding_heads h USING(binding_id) WHERE b.binding_id=? AND b.version=?').get(ref.bindingId,ref.version);if(!row||row.enabled!==1||row.head_version!==ref.version||row.sha256!==ref.sha256)throw Error('serving_binding_unavailable');const def=JSON.parse(String(row.definition_json));if(def.action!==action||def.transportKind!=='cluskit2_serving')throw Error('serving_binding_unavailable');return def}

// The original check must have been fresh when retained, not throughout
// requalification. Its physical identity and management endpoint, however,
// must still match. Never turn a historical handoff into a new admission
// after an address change or when two assets claim the same address.
function currentHandoffIn(d:ServingTx,proof:IncidentRequalificationHandoff,now:number){
 if(!currentIncidentRecheckIn(d,proof.incidentId))return false
 try{
  const check=nhcResultIn(d,proof.evidenceId)
  return check.targetRef===proof.targetRef&&check.checkedAt===proof.checkedAt&&check.health==='healthy'&&
   check.scopeDigest===nhcInbandScope(d,proof.targetRef,now).digest
 }catch{return false}
}
// Do not put this veto into assertPlanIn: that fence is also used by
// post-send fact gathering and separately approved offline compensation.
function assertOnlineIncidentIn(d:ServingTx,body:ServingPlanBody,now:number){
 if(body.incidentRecovery&&!currentHandoffIn(d,body.incidentRecovery.proof,now))
  throw Error('independent_recheck_required')
}
function continuousObservations(rows:Row[],kind:unknown,maxGap:number){
 const required=kind==='offline'?['scheduler']:['scheduler','probe']
 const series=new Map<string,Row[]>()
 for(const row of rows){
  const channel=String(row.kind)
  if(!required.includes(channel))continue
  const result=JSON.parse(String(row.source_json)).result
  const good=channel==='probe'?row.outcome==='healthy':kind==='offline'?row.outcome==='offline'&&result.drained===true:row.outcome==='serving'
  if(!good){series.clear();continue}
  let segment=series.get(channel)??[]
  if(segment.length&&Number(row.observed_at)-Number(segment.at(-1)!.observed_at)>maxGap)segment=[]
  segment.push(row)
  series.set(channel,segment)
 }
 if(required.some(channel=>!series.get(channel)?.length))return null
 const segments=[...series.values()]
 return {
  start: Math.max(...segments.map(segment=>Number(segment[0]!.observed_at))),
  end: Math.min(...segments.map(segment=>Number(segment.at(-1)!.observed_at))),
  evidence: segments.flat().sort((a,b)=>Number(a.observed_at)-Number(b.observed_at)||Number(a.recorded_at)-Number(b.recorded_at)),
 }
}
/** Deterministic domain progress; all writes still execute through ActionRuntime. */
export class ServingService {
 readonly sources:ServingReadSources
 readonly #profiles=new Map<string,ServingProfileInput>()
 readonly #active=new Map<string,Promise<void>>()
 readonly #lifetime=new AbortController()
 #closed=false
 constructor(readonly store:OpsStore,readonly nhc:NhcService,readonly gateway:(ServingReadGateway&Pick<Gateway,'previewServingAction'>)|undefined,profiles:readonly ServingProfileInput[]=[],readonly now:()=>number=Date.now){
  if(profiles.length>16_384)throw Error('serving_profile_limit')
  this.sources=new ServingReadSources(store,gateway as ServingReadGateway,now)
  for(const raw of profiles){const p=structuredClone(raw);servingId(p.profileId);if(this.#profiles.has(p.profileId)||typeof p.name!=='string'||!p.name.trim()||p.name.length>200)throw Error('invalid_serving_profile');number(p.revision,1,Number.MAX_SAFE_INTEGER);number(p.sampleIntervalMs,100,300000);number(p.stabilityWindowMs,100,86400000);number(p.maxSampleAgeMs,p.sampleIntervalMs,300000);if(!['none','explicit_offline'].includes(p.compensation)||p.compensation==='explicit_offline'&&!p.offlineBinding)throw Error('invalid_serving_profile');this.#profiles.set(p.profileId,p)}
 }
 // A manual wait can observe a configured, reviewed scheduler. It has no
 // gateway for serving mutations and never accepts a caller-provided tool.
 manualSchedulerIn(d:ServingTx,id:string){
  const p=this.#profiles.get(id)
  if(this.#closed||!p||!this.gateway||p.scheduler.parser!=='cluskit_serving_scheduler_v1')throw Error('serving_profile_unavailable')
  return {profileId:id,revision:p.revision,maxSampleAgeMs:p.maxSampleAgeMs,scheduler:this.sources.previewIn(d,p.scheduler)}
 }
 // Work-order discovery only lists reviewed, exact read pins. Requiring
 // online readiness here would incorrectly demand separate write bindings.
 manualSchedulerOptionsIn(d:ServingTx){
  return [...this.#profiles.values()].flatMap(({profileId,name,revision})=>{
   try{return [{profileId,name,revision,readDigest:servingDigest(this.manualSchedulerIn(d,profileId))}]}
   catch{return []}
  })
 }
 private profile(id:string):ServingProfile{
  const p=this.#profiles.get(id);if(!p||!this.gateway)throw Error('serving_profile_unavailable')
  const scheduler=this.sources.preview(p.scheduler),probe=this.sources.preview(p.probe)
  this.store.readTx(d=>{assertBinding(d,p.onlineBinding,'serving.online');if(p.offlineBinding)assertBinding(d,p.offlineBinding,'serving.offline')})
  const body={...p,scheduler,probe};return {...body,digest:servingDigest(body)}
 }
 async bindingPreview(q:{connectionId:string;revision:number;kind:'online'|'offline'}){if(!this.gateway||!['online','offline'].includes(q.kind))throw Error('serving_adapter_unavailable');return this.gateway.previewServingAction({connectionId:q.connectionId,revision:q.revision,action:'serving.'+q.kind,toolName:q.kind==='online'?'clusops_online':'clusops_offline'})}
 async bindingReview(q:{sessionId:string;connectionId:string;revision:number;kind:'online'|'offline';bindingId?:string;expectedRevision:number;expectedBindingRevision:number;requestKey:string;expectedPreviewDigest:string}){
  const a=this.store.actionAuthority;if(!a)throw Error('serving_action_domain_unavailable')
  const {connectionId,revision,kind,expectedPreviewDigest,...request}=q,prior=a.bindingReviewReceipt({...request,definitionDigest:expectedPreviewDigest,action:'serving.'+kind});if(prior)return prior
  const preview=await this.bindingPreview({connectionId,revision,kind});if(preview.previewDigest!==expectedPreviewDigest)throw Error('serving_binding_preview_stale');return a.reviewBinding({...request,definition:preview.definition})
 }
 options(){return {profiles:[...this.#profiles.values()].map(p=>{try{const resolved=this.profile(p.profileId);if(!this.nhc.source())throw Error('nhc_source_unavailable');return {profileId:p.profileId,name:p.name,revision:p.revision,digest:resolved.digest,ready:true,missingReasons:[] as string[]}}catch(e){return {profileId:p.profileId,name:p.name,revision:p.revision,digest:null,ready:false,missingReasons:[errorCode(e)]}}}),configuration:'host.serving.profiles',productionProbe:'explicit_reviewed_business_binding_required'}}
 private ownedIn(d:ServingTx,sessionId:string,id:string){assertAssistantDisplayIn(d,sessionId);const p=planIn(d,id);assertTaskAssistantIn(d,sessionId,String(p.task_id));return p}
 private casIn(d:ServingTx,q:ServingMutation){const p=this.ownedIn(d,q.sessionId,q.servingPlanId),g=this.storeStateIn(d);if(p.revision!==q.expectedRevision||p.control_revision!==q.expectedControlRevision||g.recovery_generation!==q.expectedGeneration||p.generation!==q.expectedGeneration)throw Error('stale_serving_revision');return p}
 private storeStateIn(d:ServingTx){const r=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!;if(r.recovery_quarantine!==0)throw Error('recovery_quarantine');return r}
 private reservationIn(d:ServingTx,id:string){const r=d.prepare('SELECT r.* FROM action_reservations r JOIN serving_action_adoptions a ON a.plan_id=r.plan_id WHERE a.serving_plan_id=? AND NOT EXISTS(SELECT 1 FROM action_reservation_releases x WHERE x.reservation_id=r.reservation_id)').get(id);if(!r)return undefined;return {reservationId:String(r.reservation_id),planId:String(r.plan_id),heldIds:d.prepare('SELECT hold_id FROM action_reservation_members WHERE reservation_id=? ORDER BY hold_id').all(r.reservation_id!).map(h=>String(h.hold_id))}}
 // Historical evidence, not a new service admission or a live health claim.
 // Check the currently configured selections and reviewed pins in this same
 // read snapshot. assertPlanIn requires an open incident and cannot be reused.
 reviewProfileCurrentIn(d:ServingTx,planId:string):boolean{
  const body=servingBody(planIn(d,planId)),configured=this.#profiles.get(body.profile.profileId)
  if(this.#closed||!this.gateway||!configured||!body.incidentRecovery||body.members.length!==1)return false
  const scheduler=this.sources.previewIn(d,configured.scheduler),probe=this.sources.previewIn(d,configured.probe)
  if(servingDigest({...configured,scheduler,probe})!==body.profile.digest)return false
  // The active head alone is insufficient: the reviewed native lookup
  // schema or credential may no longer be present in the local catalogue.
  const matches=(ref:ActionBindingRef,action:string)=>{
   const def=assertBinding(d,ref,action)
   const semantic=this.store.actionAuthority?.semanticForToolIn(d,{connectionId:def.connectionId,
    revision:def.connectionRevision,toolName:def.toolName,digest:def.toolDigest})
   return semantic?.effect==='device_write'&&semantic.bindingRef.bindingId===ref.bindingId&&
    semantic.bindingRef.version===ref.version&&semantic.bindingRef.sha256===ref.sha256
  }
  if(!matches(configured.onlineBinding,'serving.online')||
     configured.offlineBinding&&!matches(configured.offlineBinding,'serving.offline'))return false
  const nhc=this.nhc.sourceIn(d)
  return !!nhc&&servingDigest(nhc)===servingDigest(body.nhcSource)
 }
 private assertPlanIn(d:ServingTx,p:Row,nhc=true){
  const body=servingBody(p),g=this.storeStateIn(d),binding=assertAssistantDisplayIn(d,body.sourceSessionId),task=assertTaskAssistantIn(d,body.sourceSessionId,String(p.task_id)),configured=this.#profiles.get(body.profile.profileId)
  if(g.recovery_generation!==p.generation||binding.revision!==body.bindingRevision||task.control_intent!=='run'||['cancelled','completed'].includes(String(task.status)))throw Error('serving_control_changed')
  if(body.incidentRecovery)assertIncidentRequalificationIn(d,body.sourceSessionId,body.incidentRecovery.proof)
  if(!configured||servingDigest({...configured,scheduler:body.profile.scheduler,probe:body.profile.probe})!==body.profile.digest)throw Error('serving_profile_changed')
  this.sources.assertIn(d,body.profile.scheduler);this.sources.assertIn(d,body.profile.probe)
  assertBinding(d,body.profile.onlineBinding,'serving.online');if(body.profile.offlineBinding)assertBinding(d,body.profile.offlineBinding,'serving.offline')
  const owned=this.reservationIn(d,String(p.serving_plan_id)),targets=ledgerActionTargets(this.now)(d,body.members.map(m=>m.objectRef))
  const qualification=acceptedServingBasisIn(d,{...body.qualification,generation:Number(p.generation)},this.now(),owned?()=>validateActionReservation(d,{...owned,targets}):undefined)
  if(servingDigest(qualification)!==servingDigest(body.qualification))throw Error('serving_qualification_changed')
  if(servingDigest(this.nhc.sourceIn(d))!==servingDigest(body.nhcSource))throw Error('serving_nhc_source_changed')
  if(nhc){const attempt=d.prepare("SELECT * FROM serving_nhc_attempts WHERE serving_plan_id=? AND control_revision=? AND state='completed'").get(p.serving_plan_id!,p.control_revision!);if(!attempt?.evidence_id)throw Error('serving_nhc_pending');verifyNhcEvidence(d,{evidenceId:String(attempt.evidence_id),targetRef:String(p.target_ref),requestKey:String(attempt.request_key),notBefore:Number(attempt.requested_at),now:this.now()})}
  return body
 }
 prepare(q:ServingPrepareRequest){
  servingId(q.requestKey);const old=this.store.readTx(d=>receipt(d,q.requestKey,'prepare',q));if(old)return this.status({sessionId:q.sessionId,servingPlanId:old.servingPlanId})
  if(!this.store.actionAuthority)throw Error('serving_action_domain_unavailable')
  const profile=this.profile(q.profileId),nhcSource=this.nhc.source();if(!nhcSource)throw Error('nhc_source_unavailable')
  const id=this.store.writeTx(d=>{
   const prior=receipt(d,q.requestKey,'prepare',q);if(prior)return String(prior.servingPlanId)
   const binding=assertAssistantDisplayIn(d,q.sessionId);if(binding.revision!==q.expectedBindingRevision)throw Error('assistant_binding_conflict');assertTaskAssistantIn(d,q.sessionId,q.benchmarkTaskId)
   const qualification=acceptedServingBasisIn(d,{...q,generation:q.expectedGeneration},this.now()),existing=d.prepare('SELECT serving_plan_id,plan_json FROM serving_plans WHERE delivery_id=? AND acceptance_id=?').get(q.deliveryId,qualification.acceptanceId)
   if(existing){if(servingBody(existing).incidentRecovery?.handoffKey!==q.incidentHandoffKey)throw Error('incident_requalification_conflict');save(d,q.requestKey,'prepare',q,{servingPlanId:existing.serving_plan_id},this.now());return String(existing.serving_plan_id)}
   const members=ledgerActionTargets(this.now)(d,qualification.memberSnapshot.filter(m=>m.kind==='node').map(m=>m.objectRef)).targets.map(t=>({objectRef:t.objectRef,physicalKey:t.physicalKey,address:String((t.snapshot as {address:string}).address)}))
   if(!members.length||members.length>16_384||q.scopeKind==='node'&&members.length!==1)throw Error('serving_scope_unavailable')
   if(q.scopeKind==='node'&&d.prepare(`SELECT 1 FROM incidents i JOIN incident_qualification x USING(incident_id)
      WHERE i.target_ref=? AND i.status<>'closed' AND x.previous_state='in_service'`).get(q.targetRef)){
    const candidate=this.requalificationCandidateIn(d,q)
    if(!candidate||candidate.incidentHandoffKey!==q.incidentHandoffKey)throw Error('incident_requalification_required')
   }
   let incidentRecovery:ServingPlanBody['incidentRecovery']
   if(q.incidentHandoffKey!==undefined){
    const key=servingId(q.incidentHandoffKey),record=d.prepare('SELECT result_json FROM serving_owner_receipts WHERE request_key=? AND kind=?').get(key,incidentRequalificationKind)
    if(!record)throw Error('incident_requalification_required')
    const proof=JSON.parse(String(record.result_json)) as IncidentRequalificationHandoff
    assertIncidentRequalificationIn(d,q.sessionId,proof)
    const bench=d.prepare('SELECT created_at FROM benchmark_runs WHERE task_id=? ORDER BY created_at ASC LIMIT 1').get(q.benchmarkTaskId)
    if(proof.generation!==q.expectedGeneration||!currentHandoffIn(d,proof,this.now())||!members.some(m=>m.objectRef===proof.targetRef&&m.physicalKey===proof.physicalKey)||
       !bench||Number(bench.created_at)<=proof.retainedAt)throw Error('incident_requalification_scope_mismatch')
    incidentRecovery={handoffKey:key,proof}
   }
   const servingPlanId=randomUUID(),taskId=TaskControl.createTaskIn(d,q.sessionId,'实际服务准入：'+q.targetRef,'pod_delivery');stampAssistantObjectIn(d,'task',taskId,binding.assistantId)
   const body:ServingPlanBody={version:1,qualification,profile,sourceSessionId:q.sessionId,bindingRevision:binding.revision,nhcSource,members,...(incidentRecovery?{incidentRecovery}:{})}
   d.prepare("INSERT INTO serving_plans(serving_plan_id,scope_kind,target_ref,delivery_id,acceptance_id,task_id,generation,member_snapshot_json,basis_digest,plan_json,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'awaiting_nhc',?,?)")
    .run(servingPlanId,q.scopeKind,q.targetRef,q.deliveryId,qualification.acceptanceId,taskId,q.expectedGeneration,JSON.stringify(qualification.memberSnapshot),qualification.basisDigest,JSON.stringify(body),this.now(),this.now())
   save(d,q.requestKey,'prepare',q,{servingPlanId},this.now());return servingPlanId
  })
  return this.status({sessionId:q.sessionId,servingPlanId:id})
 }
 status(q:{sessionId:string;servingPlanId:string}){return this.store.readTx(d=>{
  const p=this.ownedIn(d,q.sessionId,q.servingPlanId),body=servingBody(p),members=body.members.map(member=>{
   const steps=d.prepare('SELECT * FROM serving_steps WHERE serving_plan_id=? AND object_ref=? ORDER BY rowid').all(q.servingPlanId,member.objectRef),last=steps.at(-1),observation=d.prepare("SELECT * FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND kind='scheduler' ORDER BY observed_at DESC,recorded_at DESC LIMIT 1").get(q.servingPlanId,member.objectRef),verification=last?d.prepare('SELECT verification_id FROM serving_verifications WHERE step_id=?').get(last.step_id!):undefined
   return {...member,applied:last?.state==='completed'?'applied':last?.state==='failed'?'failed':last?.operation_id?'unknown':'pending',observed:observation?.outcome??'unknown',verified:!!verification&&!!last&&this.memberVerifiedIn(d,p,last),verifiedHistorical:!!verification,unknown:!!last?.operation_id&&!['completed','failed'].includes(String(last.state))||!observation||this.now()-Number(observation.observed_at)>body.profile.maxSampleAgeMs,observedAt:observation?Number(observation.observed_at):null,operationId:last?.operation_id??null,steps:steps.map(s=>({stepId:s.step_id,kind:s.kind,state:s.state,operationId:s.operation_id}))}
  }),preview=d.prepare(`SELECT result_json FROM serving_action_previews WHERE json_extract(snapshot_json,'$.servingPlanId')=? ORDER BY rowid DESC LIMIT 1`).get(q.servingPlanId),r=this.reservationIn(d,q.servingPlanId)
  const reason=this.reasonIn(d,q.servingPlanId)
  const canPreviewCompensation=!!r&&!!reason&&p.state==='review_required'&&body.profile.compensation==='explicit_offline'&&
   !!body.profile.offlineBinding&&this.hasCompensationTargetIn(d,p)
  return {canPreviewCompensation,servingPlanId:q.servingPlanId,taskId:String(p.task_id),scopeKind:body.qualification.scopeKind,targetRef:String(p.target_ref),revision:Number(p.revision),controlRevision:Number(p.control_revision),generation:Number(p.generation),controlIntent:d.prepare('SELECT control_intent FROM tasks WHERE id=?').get(p.task_id!)!.control_intent as 'run'|'pause'|'stop',state:r&&p.state!=='activated'&&p.state!=='cancelled'&&this.canFinalizeIn(d,q.servingPlanId)?'ready_to_finalize':String(p.state),reason,nhcEvidenceId:p.nhc_evidence_id,members,...preview?{actionPreview:JSON.parse(String(preview.result_json)) as ServingWorkPreview,workPreview:JSON.parse(String(preview.result_json)) as ServingWorkPreview,actionReviewId:(JSON.parse(String(preview.result_json)) as ServingWorkPreview).actionPreview.reviewId}:{},reservationIds:r?[r.reservationId]:[],completion:r?{reservationId:r.reservationId,evidenceRefs:this.verificationRefsIn(d,q.servingPlanId),ownerCAS:this.ownerCasIn(d,q.sessionId,p,'unused'),expectedGeneration:Number(p.generation),expectedRevision:Number(p.revision),expectedPlanRevision:Number(d.prepare('SELECT head_revision FROM action_plans WHERE serving_plan_id=?').get(q.servingPlanId)?.head_revision??0),ready:this.canFinalizeIn(d,q.servingPlanId)} :null}
 })}
 private settledServingStepsIn(d:ServingTx,p:Row){
   const prior=d.prepare('SELECT s.*,o.effect_state,w.closed_at FROM serving_steps s LEFT JOIN ops_operations o ON o.operation_id=s.operation_id LEFT JOIN ops_waits w ON w.operation_id=s.operation_id WHERE s.serving_plan_id=? ORDER BY s.rowid').all(p.serving_plan_id!)
   if(prior.some(step=>step.operation_id&&(!['completed','failed'].includes(String(step.effect_state))||step.closed_at===null)))throw Error('serving_original_operation_unknown')
   return prior
 }
 // A read-only hint, never approval. A failed probe does not itself authorize
 // an offline operation. Materialization rechecks the plan and original exits.
 private hasCompensationTargetIn(d:ServingTx,p:Row){
  if(this.#closed||!this.gateway||!this.store.actionAuthority)return false
  try{
   const body=this.assertPlanIn(d,p),prior=this.settledServingStepsIn(d,p)
   const ref=body.profile.offlineBinding!
   const def=assertBinding(d,ref,'serving.offline')
   const semantic=this.store.actionAuthority.semanticForToolIn(d,{connectionId:def.connectionId,revision:def.connectionRevision,toolName:def.toolName,digest:def.toolDigest})
   if(semantic?.effect!=='device_write'||semantic.bindingRef.bindingId!==ref.bindingId||
      semantic.bindingRef.version!==ref.version||semantic.bindingRef.sha256!==ref.sha256)return false
   return body.members.some(member=>{
    const last=prior.filter(s=>s.object_ref===member.objectRef&&s.operation_id).at(-1)
    return last?.kind==='online'&&['completed','failed'].includes(String(last.state))
   })
  }catch{return false}
 }
 private ownerCasIn(d:ServingTx,sessionId:string,p:Row,key:string):OwnerActionCAS {const b=assertAssistantDisplayIn(d,sessionId),t=assertTaskAssistantIn(d,sessionId,String(p.task_id));return {sessionId,taskId:String(p.task_id),expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:b.revision,requestKey:key}}
 preview(q:ServingMutation&{expectedBindingRevision:number;kind?:'online'|'compensate'}){
  const authority=this.store.actionAuthority;if(!authority)throw Error('serving_action_domain_unavailable')
  const cached=this.store.readTx(d=>{this.ownedIn(d,q.sessionId,q.servingPlanId);return receipt(d,q.requestKey,'preview',q)});if(cached)return cached as ServingWorkPreview
  const original=authority.servingWorkReceipt({sessionId:q.sessionId,requestKey:q.requestKey})
  if(original){const generation=(original.actionPreview.body as Record<string,unknown>).generation,stored=this.store.readTx(d=>d.prepare('SELECT snapshot_json FROM serving_action_previews WHERE domain_preview_id=?').get(original.domainPreviewId)!),snapshot=JSON.parse(String(stored.snapshot_json));if(original.servingPlanId!==q.servingPlanId||original.domainRevision!==q.expectedRevision||original.domainControlRevision!==q.expectedControlRevision||original.ownerCAS.expectedBindingRevision!==q.expectedBindingRevision||generation!==q.expectedGeneration||(snapshot.command.kind==='compensate')!==(q.kind==='compensate'))throw Error('request_key_conflict');this.store.writeTx(d=>save(d,q.requestKey,'preview',q,original,this.now()));return original}
  const input=this.store.readTx(d=>{const p=this.casIn(d,q);this.assertPlanIn(d,p);if(assertAssistantDisplayIn(d,q.sessionId).revision!==q.expectedBindingRevision)throw Error('assistant_binding_conflict');const action=d.prepare('SELECT head_revision FROM action_plans WHERE serving_plan_id=?').get(q.servingPlanId);return {...this.ownerCasIn(d,q.sessionId,p,q.requestKey),servingPlanId:q.servingPlanId,request:asActionJson({kind:q.kind==='compensate'?'compensate':Number(p.control_revision)>1?'retry':'online',servingPlanId:q.servingPlanId}),expectedDomainRevision:q.expectedRevision,expectedDomainControlRevision:q.expectedControlRevision,issuer:{kind:'typed_command' as const},expectedPlanRevision:Number(action?.head_revision??0)}})
  const out=authority.previewServingWork(input);this.store.writeTx(d=>{if(!receipt(d,q.requestKey,'preview',q))save(d,q.requestKey,'preview',q,out,this.now())});return out
 }
 approve(q:{sessionId:string;servingPlanId:string;domainPreviewId:string;requestKey:string;confirmationPhase:1|2;decision:'approve'|'reject'}){const a=this.store.actionAuthority!;const view=a.servingWorkView(q);if(view.preview.servingPlanId!==q.servingPlanId)throw Error('serving_plan_scope_denied');return a.approveServingWork({...view.preview.ownerCAS,requestKey:q.requestKey,domainPreviewId:q.domainPreviewId,domainDigest:view.preview.domainDigest,actionRefs:view.preview.actionPreview.actions,confirmationPhase:q.confirmationPhase,decision:q.decision})}
 control(q:ServingMutation&{intent:'pause'|'run'|'stop'}){return this.store.writeTx(d=>{const old=receipt(d,q.requestKey,'control',q);if(old)return old;const p=this.casIn(d,q),t=assertTaskAssistantIn(d,q.sessionId,String(p.task_id));TaskControl.controlIn(d,String(p.task_id),q.intent,Number(t.control_revision),'服务计划由主人明确'+q.intent,this.now());d.prepare('UPDATE serving_plans SET control_revision=control_revision+1,revision=revision+1,state=?,updated_at=? WHERE serving_plan_id=?').run(q.intent==='run'?'awaiting_nhc':q.intent==='stop'?'cancelled':'review_required',this.now(),q.servingPlanId);const out={servingPlanId:q.servingPlanId,state:q.intent==='run'?'awaiting_nhc':q.intent==='stop'?'cancelled':'review_required'};save(d,q.requestKey,'control',q,out,this.now());return out})}
 private reasonIn(d:ServingTx,id:string){const row=d.prepare("SELECT result_json FROM serving_owner_receipts WHERE kind='progress_error' AND json_extract(result_json,'$.servingPlanId')=? ORDER BY rowid DESC LIMIT 1").get(id);return row?JSON.parse(String(row.result_json)).reason as string:null}
 private canFinalizeIn(d:ServingTx,id:string){try{const a=d.prepare('SELECT plan_id FROM serving_action_adoptions WHERE serving_plan_id=?').get(id);return !!a&&this.verificationIn(d,String(a.plan_id)).ready}catch{return false}}
 private verificationRefsIn(d:ServingTx,id:string){return d.prepare('SELECT verification_id FROM serving_verifications WHERE serving_plan_id=? ORDER BY verification_id').all(id).map(v=>'serving-verification:'+String(v.verification_id))}
 finalize(q:OwnerActionCAS&{servingPlanId:string;expectedGeneration:number;expectedRevision:number;expectedPlanRevision:number}){
  const old=this.store.readTx(d=>{assertTaskAssistantIn(d,q.sessionId,q.taskId);return receipt(d,q.requestKey,'finalize',q)});if(old)return old
  const request=this.store.readTx(d=>{const p=this.ownedIn(d,q.sessionId,q.servingPlanId);if(p.task_id!==q.taskId)throw Error('serving_plan_scope_denied');if(p.revision!==q.expectedRevision||d.prepare('SELECT head_revision FROM action_plans WHERE serving_plan_id=?').get(q.servingPlanId)?.head_revision!==q.expectedPlanRevision)throw Error('stale_serving_revision');const r=d.prepare('SELECT r.reservation_id FROM action_reservations r JOIN serving_action_adoptions a ON a.plan_id=r.plan_id WHERE a.serving_plan_id=?').get(q.servingPlanId);if(!r)throw Error('serving_reservation_required');if(this.storeStateIn(d).recovery_generation!==q.expectedGeneration||p.generation!==q.expectedGeneration)throw Error('stale_recovery_generation');const {servingPlanId:ignoredPlan,expectedGeneration:ignoredGeneration,expectedRevision:ignoredRevision,expectedPlanRevision:ignoredPlanRevision,...cas}=q;return {...cas,reservationId:String(r.reservation_id),evidenceRefs:this.verificationRefsIn(d,q.servingPlanId)}})
  const out=this.store.actionAuthority!.releaseReservation(request);this.store.writeTx(d=>{if(!receipt(d,q.requestKey,'finalize',q))save(d,q.requestKey,'finalize',q,out,this.now())});return out
 }

 private fail(id:string,e:unknown){const reason=errorCode(e);this.store.writeTx(d=>{const p=planIn(d,id);d.prepare("UPDATE serving_nhc_attempts SET state='unknown' WHERE serving_plan_id=? AND control_revision=? AND state='submitted' AND evidence_id IS NULL").run(id,p.control_revision!);if(!['activated','cancelled'].includes(String(p.state)))d.prepare("UPDATE serving_plans SET state='review_required',updated_at=? WHERE serving_plan_id=?").run(this.now(),id);const key='serving:error:'+id+':'+servingDigest([p.control_revision,reason]);if(!d.prepare('SELECT 1 FROM serving_owner_receipts WHERE request_key=?').get(key))save(d,key,'progress_error',{id,reason},{servingPlanId:id,reason},this.now())})}
 async tick(){
  if(this.#closed||this.store.controlPlane?.role==='ui')return {advanced:0}
  const {ids,refreshes}=this.store.readTx(d=>({
   ids:d.prepare("SELECT serving_plan_id FROM serving_plans WHERE state IN('awaiting_nhc','ready','awaiting_approval','activating','observing','compensating','review_required') ORDER BY updated_at LIMIT 4").all().map(p=>String(p.serving_plan_id)),
   refreshes:d.prepare(`SELECT r.request_key,r.result_json FROM serving_owner_receipts r WHERE r.kind=?
    AND NOT EXISTS(SELECT 1 FROM serving_owner_receipts s WHERE s.request_key=?||r.request_key AND s.kind=?)
    ORDER BY r.rowid LIMIT 4`).all(refreshKind,incidentProbeResultPrefix,refreshResultKind).map(r=>JSON.parse(String(r.result_json)) as RecoveryRefresh),
  }))
  for(const id of ids)if(!this.#active.has(id)){
   const pending=this.progress(id).catch(e=>this.fail(id,e)).finally(()=>this.#active.delete(id));this.#active.set(id,pending)
  }
  for(const refresh of refreshes)if(!this.#active.has(refresh.servingPlanId)){
   const id=refresh.servingPlanId
   const pending=this.progressRefresh(refresh).catch(()=>this.store.writeTx(d=>{if(!this.#closed&&!this.refreshResultIn(d,refresh.requestKey))this.saveRefreshResult(d,refresh,{state:'unknown'})})).finally(()=>this.#active.delete(id))
   this.#active.set(id,pending)
  }
  await Promise.allSettled(this.#active.values())
  return {advanced:ids.length+refreshes.length}
 }
 private latestRefreshIn(d:ServingTx,id:string){
  const row=d.prepare("SELECT result_json FROM serving_owner_receipts WHERE kind=? AND json_extract(result_json,'$.servingPlanId')=? ORDER BY rowid DESC LIMIT 1").get(refreshKind,id)
  return row?JSON.parse(String(row.result_json)) as RecoveryRefresh:null
 }
 private refreshResultIn(d:ServingTx,key:string){
  const row=d.prepare('SELECT result_json FROM serving_owner_receipts WHERE request_key=? AND kind=?').get(incidentProbeResultPrefix+key,refreshResultKind)
  return row?JSON.parse(String(row.result_json)) as RecoveryRefreshResult:null
 }
 private saveRefreshResult(d:ServingTx,refresh:RecoveryRefresh,result:RecoveryRefreshResult){
  save(d,incidentProbeResultPrefix+refresh.requestKey,refreshResultKind,refresh,{...result,requestKey:refresh.requestKey},this.now())
 }
 requestIncidentRecoveryRefresh(q:RecoveryRefreshRequest){
  const key=servingId(q.requestKey)
  if(key.startsWith(incidentProbeResultPrefix))throw Error('invalid_serving_request')
  return this.store.writeTx(d=>{
   this.ownedIn(d,q.sessionId,q.servingPlanId)
   const p=planIn(d,q.servingPlanId)
   if(p.scope_kind!=='node'||p.generation!==q.expectedGeneration||this.storeStateIn(d).recovery_generation!==q.expectedGeneration)
    throw Error('stale_recovery_generation')
   this.incidentRecoveryEvidenceIn(d,q,true)
   const old=receipt(d,key,refreshKind,q)
   if(old)return old as RecoveryRefresh
   const latest=this.latestRefreshIn(d,q.servingPlanId)
   if(latest&&!this.refreshResultIn(d,latest.requestKey))throw Error('incident_recovery_refresh_pending')
   let fresh=false
   try{this.incidentRecoveryEvidenceIn(d,q);fresh=true}catch{/* Pending and negative evidence are handled separately. */}
   if(fresh)throw Error('incident_recovery_already_verified')
   assertNoPhysicalHolds(d,String(p.target_ref))
   const request={sessionId:q.sessionId,incidentId:q.incidentId,servingPlanId:q.servingPlanId,requestKey:key,requestedAt:this.now()}
   save(d,key,refreshKind,q,request,request.requestedAt);return request
  })
 }
 private async progressRefresh(q:RecoveryRefresh){
  const gather=(d:ServingTx)=>{
   this.incidentRecoveryEvidenceIn(d,q,true)
   const p=planIn(d,q.servingPlanId),body=servingBody(p)
   assertNoPhysicalHolds(d,String(p.target_ref))
   if(body.members.length!==1||this.latestRefreshIn(d,q.servingPlanId)?.requestKey!==q.requestKey||this.refreshResultIn(d,q.requestKey))
    throw Error('incident_recovery_refresh_changed')
   const member=body.members[0]!,step=d.prepare('SELECT step_id FROM serving_steps WHERE serving_plan_id=? AND object_ref=? ORDER BY rowid DESC LIMIT 1')
    .get(q.servingPlanId,member.objectRef)!,history=d.prepare(`SELECT * FROM serving_observations WHERE serving_plan_id=? AND object_ref=?
     AND json_extract(source_json,'$.refreshKey')=? ORDER BY observed_at,recorded_at,rowid`).all(q.servingPlanId,member.objectRef,q.requestKey)
   return {body,member,step,history}
  }
  const initial=this.store.readTx(gather),{body,member}=initial
  const last=Math.max(0,...initial.history.map(o=>Number(o.recorded_at)))
  if(last&&this.now()-last<body.profile.sampleIntervalMs)return
  const fence=()=>this.store.readTx(gather),scope={...member,requestKey:'incident-probe:'+servingDigest([q.requestKey,initial.history.length]),
   notBefore:q.requestedAt,maxAgeMs:body.profile.maxSampleAgeMs}
  const scheduler=await this.sources.read(body.profile.scheduler,scope,fence,this.#lifetime.signal) as ServingSchedulerResult
  const probe=await readServingProbe(this.sources,body.profile.probe,scope,fence,this.#lifetime.signal)
  this.store.writeTx(d=>{
   const {step,history}=gather(d),now=this.now()
   if(initial.history.length!==history.length)throw Error('incident_recovery_refresh_changed')
   const put=d.prepare('INSERT INTO serving_observations VALUES(?,?,?,?,?,?,?,?,?)')
   for(const [kind,result,outcome] of [['scheduler',scheduler,scheduler.serving?'serving':'offline'],['probe',probe,probe.healthy?'healthy':'unhealthy']] as const){
    const observationId=randomUUID(),payload={stepId:String(step.step_id),refreshKey:q.requestKey,result}
    put.run(observationId,q.servingPlanId,member.objectRef,kind,JSON.stringify(payload),result.sourceDigest,result.observedAt,now,outcome)
    history.push({observation_id:observationId,kind,source_json:JSON.stringify(payload),digest:result.sourceDigest,observed_at:result.observedAt,recorded_at:now,outcome})
   }
   if(!scheduler.serving||!probe.healthy){this.saveRefreshResult(d,q,{state:'failed'});return}
   const window=continuousObservations(history.sort((a,b)=>Number(a.observed_at)-Number(b.observed_at)||Number(a.recorded_at)-Number(b.recorded_at)),'online',body.profile.maxSampleAgeMs)
   if(!window||window.end-window.start<body.profile.stabilityWindowMs){
    // Bound one explicit request to its reviewed profile, not a device kill timeout.
    if(now-q.requestedAt>body.profile.stabilityWindowMs+2*body.profile.maxSampleAgeMs||history.length>=10000)
     this.saveRefreshResult(d,q,{state:'unknown'})
    return
   }
   const evidence=window.evidence.map(o=>({observationId:o.observation_id,digest:o.digest,observedAt:o.observed_at})),verificationId=randomUUID()
   d.prepare('INSERT INTO serving_verifications VALUES(?,?,?,?,?,?,?,?,?)').run(verificationId,q.servingPlanId,member.objectRef,step.step_id!,window.start,window.end,JSON.stringify(evidence),servingDigest(evidence),now)
   this.saveRefreshResult(d,q,{state:'verified',verificationId})
  })
 }
 private async progress(id:string){
  const p=this.store.readTx(d=>{const p=planIn(d,id);this.assertPlanIn(d,p,false);return p}),body=servingBody(p)
  if(p.state==='awaiting_nhc'){
   const attempt=this.store.writeTx(d=>{const current=planIn(d,id);this.assertPlanIn(d,current,false);const old=d.prepare('SELECT * FROM serving_nhc_attempts WHERE serving_plan_id=? AND control_revision=?').get(id,p.control_revision!);if(old)return old;const attemptId=randomUUID(),key='serving-nhc:'+id+':'+p.control_revision;d.prepare("INSERT INTO serving_nhc_attempts VALUES(?,?,?,?,?,NULL,'queued')").run(attemptId,id,p.control_revision!,key,this.now());return d.prepare('SELECT * FROM serving_nhc_attempts WHERE attempt_id=?').get(attemptId)!})
   this.store.writeTx(d=>d.prepare("UPDATE serving_nhc_attempts SET state='submitted' WHERE attempt_id=? AND state='queued'").run(attempt.attempt_id!))
   const result=await this.nhc.run({targetRef:String(p.target_ref),requestKey:String(attempt.request_key),expectedGeneration:Number(p.generation)},d=>{this.assertPlanIn(d,planIn(d,id),false);if(planIn(d,id).control_revision!==p.control_revision)throw Error('serving_control_changed')})
   this.store.writeTx(d=>{const current=planIn(d,id);this.assertPlanIn(d,current,false);if(current.control_revision!==p.control_revision)throw Error('serving_control_changed');verifyNhcEvidence(d,{targetRef:String(p.target_ref),requestKey:String(attempt.request_key),evidenceId:result.evidenceId,notBefore:Number(attempt.requested_at),now:this.now()});d.prepare("UPDATE serving_nhc_attempts SET evidence_id=?,state='completed' WHERE attempt_id=? AND evidence_id IS NULL").run(result.evidenceId,attempt.attempt_id!);d.prepare("UPDATE serving_plans SET nhc_evidence_id=coalesce(nhc_evidence_id,?),nhc_requested_at=coalesce(nhc_requested_at,?),state='ready',updated_at=? WHERE serving_plan_id=?").run(result.evidenceId,attempt.requested_at!,this.now(),id)})
   return
  }
  const steps=this.store.readTx(d=>d.prepare("SELECT s.* FROM serving_steps s WHERE s.serving_plan_id=? AND s.state IN('completed','failed') AND NOT EXISTS(SELECT 1 FROM serving_steps n WHERE n.serving_plan_id=s.serving_plan_id AND n.object_ref=s.object_ref AND n.rowid>s.rowid) ORDER BY s.rowid").all(id))
  for(const step of steps){const member=body.members.find(m=>m.objectRef===step.object_ref)!;const existing=this.store.readTx(d=>d.prepare('SELECT * FROM serving_verifications WHERE step_id=? ORDER BY rowid DESC LIMIT 1').get(step.step_id!))
   const last=this.store.readTx(d=>d.prepare(`SELECT max(recorded_at) at FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND json_extract(source_json,'$.stepId')=?`).get(id,member.objectRef,step.step_id!)?.at);if(last!=null&&this.now()-Number(last)<body.profile.sampleIntervalMs)continue
   const fence=()=>this.store.readTx(d=>this.assertPlanIn(d,planIn(d,id)))
   const scope={...member,requestKey:'serving-observe:'+id+':'+step.step_id+':'+this.now(),notBefore:Number(p.created_at),maxAgeMs:body.profile.maxSampleAgeMs}
   const scheduler=await this.sources.read(body.profile.scheduler,scope,fence,this.#lifetime.signal) as ServingSchedulerResult
   const probe=step.kind==='online'?await readServingProbe(this.sources,body.profile.probe,scope,fence,this.#lifetime.signal):null
   this.store.writeTx(d=>{this.assertPlanIn(d,planIn(d,id));const now=this.now(),sId=randomUUID(),pId=probe?randomUUID():null
    d.prepare('INSERT INTO serving_observations VALUES(?,?,?,?,?,?,?,?,?)').run(sId,id,member.objectRef,'scheduler',JSON.stringify({stepId:String(step.step_id),result:scheduler}),scheduler.sourceDigest,scheduler.observedAt,now,scheduler.serving?'serving':'offline')
    if(probe)d.prepare('INSERT INTO serving_observations VALUES(?,?,?,?,?,?,?,?,?)').run(pId!,id,member.objectRef,'probe',JSON.stringify({stepId:String(step.step_id),result:probe}),probe.sourceDigest,probe.observedAt,now,probe.healthy?'healthy':'unhealthy')
    const good=step.kind==='offline'?!scheduler.serving&&scheduler.drained:scheduler.serving&&probe?.healthy===true
    if(!good){d.prepare("UPDATE serving_plans SET state='review_required',updated_at=? WHERE serving_plan_id=?").run(now,id);const key='serving:probe-failed:'+step.step_id+':'+now;save(d,key,'progress_error',{stepId:step.step_id},{servingPlanId:id,reason:'serving_probe_failed'},now);return}
    const history=d.prepare(`SELECT * FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND json_extract(source_json,'$.stepId')=? ORDER BY observed_at,recorded_at`).all(id,member.objectRef,step.step_id!),windowEvidence=continuousObservations(history,step.kind,body.profile.maxSampleAgeMs)
    const window=step.kind==='offline'?0:body.profile.stabilityWindowMs
    if(step.state==='completed'&&windowEvidence&&windowEvidence.end-windowEvidence.start>=window&&(!existing||Number(existing.window_started_at)<windowEvidence.start)){const evidence=windowEvidence.evidence.map(o=>({observationId:o.observation_id,digest:o.digest,observedAt:o.observed_at})),vid=randomUUID();d.prepare('INSERT INTO serving_verifications VALUES(?,?,?,?,?,?,?,?,?)').run(vid,id,member.objectRef,step.step_id!,windowEvidence.start,windowEvidence.end,JSON.stringify(evidence),servingDigest(evidence),now)}
    if(step.kind==='online')d.prepare("UPDATE serving_plans SET state='observing',updated_at=? WHERE serving_plan_id=? AND state!='review_required'").run(now,id)
   })
  }
 }
 lookup(q:{sessionId:string;deliveryId:string;targetRef:string;scopeKind:'node'|'pod';benchmarkTaskId:string}){const id=this.store.readTx(d=>{assertAssistantDisplayIn(d,q.sessionId);assertTaskAssistantIn(d,q.sessionId,q.benchmarkTaskId);const p=d.prepare(`SELECT s.serving_plan_id,s.plan_json FROM serving_plans s JOIN assistant_task_owners o ON o.task_id=s.task_id JOIN assistant_session_members m ON m.assistant_id=o.assistant_id WHERE m.session_id=? AND s.delivery_id=? AND s.target_ref=? AND s.scope_kind=? ORDER BY s.created_at DESC LIMIT 1`).get(q.sessionId,q.deliveryId,q.targetRef,q.scopeKind);return p&&servingBody(p).qualification.benchmarkTaskId===q.benchmarkTaskId?String(p.serving_plan_id):null});return id?this.status({sessionId:q.sessionId,servingPlanId:id}):null}
 requalificationCandidate(q:{sessionId:string;targetRef:string;benchmarkTaskId:string;expectedGeneration:number}){
  return this.store.readTx(d=>this.requalificationCandidateIn(d,q))
 }
 private requalificationCandidateIn(d:ServingTx,q:{sessionId:string;targetRef:string;benchmarkTaskId:string;expectedGeneration:number}){
   assertAssistantDisplayIn(d,q.sessionId);assertTaskAssistantIn(d,q.sessionId,q.benchmarkTaskId)
   if(this.storeStateIn(d).recovery_generation!==q.expectedGeneration)throw Error('stale_recovery_generation')
   const bench=d.prepare('SELECT created_at FROM benchmark_runs WHERE task_id=? AND target_ref=?').get(q.benchmarkTaskId,q.targetRef)
   if(!bench)return null
   const rows=d.prepare(`SELECT r.request_key,r.result_json FROM serving_owner_receipts r JOIN incidents i
     ON i.incident_id=json_extract(r.result_json,'$.incidentId') AND i.revision=json_extract(r.result_json,'$.incidentRevision')
     WHERE r.kind=? AND i.target_ref=? AND i.status<>'closed' AND r.created_at<?
     AND json_extract(r.result_json,'$.generation')=? ORDER BY r.rowid DESC LIMIT 1`).get(incidentRequalificationKind,q.targetRef,bench.created_at!,q.expectedGeneration)
   if(!rows)return null
   const proof=JSON.parse(String(rows.result_json)) as IncidentRequalificationHandoff
   assertIncidentRequalificationIn(d,q.sessionId,proof)
   if(!currentHandoffIn(d,proof,this.now()))return null
   return {incidentHandoffKey:String(rows.request_key),incidentId:proof.incidentId,checkedAt:proof.checkedAt}
 }
 incidentRecoveryStatus(q:{sessionId:string;incidentId:string}){
  return this.store.readTx(d=>{
   assertAssistantDisplayIn(d,q.sessionId)
   const i=d.prepare(`SELECT i.task_id,i.status,i.revision,i.target_ref,i.current_step,x.previous_state,a.kind,a.lifecycle_state
    FROM incidents i JOIN incident_qualification x USING(incident_id) JOIN ops_assets a ON a.object_ref=i.target_ref WHERE i.incident_id=?`).get(servingId(q.incidentId))
   if(typeof i?.task_id!=='string')throw Error('incident_task_unbound')
   assertTaskAssistantIn(d,q.sessionId,i.task_id)
   const generation=this.storeStateIn(d).recovery_generation!,required=i.previous_state==='in_service',supported=i.kind==='node'
   if(!required||!supported||i.current_step!==5||i.status==='closed'||!currentIncidentRecheckIn(d,q.incidentId))return {required,supported,handoffRetained:false,canRetain:false,serving:null,refresh:null}
   const proof=d.prepare(`SELECT 1 ok FROM serving_owner_receipts WHERE kind=? AND json_extract(result_json,'$.incidentId')=?
    AND json_extract(result_json,'$.incidentRevision')=? AND json_extract(result_json,'$.generation')=? LIMIT 1`).get(incidentRequalificationKind,q.incidentId,i.revision!,generation)
   let serving:null|{servingPlanId:string;activatedAt:number}=null
   let refresh:null|{servingPlanId:string;state:'available'|'pending'|'verified'|'failed'|'unknown'}=null
   if(proof&&i.lifecycle_state==='in_service'){
    const plan=d.prepare(`SELECT serving_plan_id FROM serving_plans WHERE scope_kind='node' AND target_ref=? AND generation=? AND state='activated'
     AND json_extract(plan_json,'$.incidentRecovery.proof.incidentId')=? AND json_extract(plan_json,'$.incidentRecovery.proof.incidentRevision')=?
     ORDER BY updated_at DESC,rowid DESC LIMIT 1`).get(i.target_ref!,generation,q.incidentId,i.revision!)
    if(plan)try{
     assertNoPhysicalHolds(d,String(i.target_ref))
     const servingPlanId=String(plan.serving_plan_id),read={...q,servingPlanId}
     this.incidentRecoveryEvidenceIn(d,read,true)
     const latest=this.latestRefreshIn(d,servingPlanId)
     refresh={servingPlanId,state:latest?(this.refreshResultIn(d,latest.requestKey)?.state??'pending'):'available'}
     const evidence=this.incidentRecoveryEvidenceIn(d,read)
     serving={servingPlanId,activatedAt:evidence.activatedAt}
    }catch{/* No verified candidate is safer than displaying an unconfirmed plan. */}
   }
   const retest=proof&&!serving&&!refresh?incidentRetestStepIn(d,String(i.target_ref),this.now()):undefined
   return {...retest?.incidentId===q.incidentId?{retest}:{},required,supported,handoffRetained:!!proof,canRetain:!proof&&i.lifecycle_state==='maintenance',serving,refresh}
  })
 }
 recoveryReference(q:{sessionId:string;servingPlanId:string;incidentId:string}){return this.store.readTx(d=>{
  const p=this.ownedIn(d,q.sessionId,q.servingPlanId),body=servingBody(p),incident=d.prepare('SELECT * FROM incidents WHERE incident_id=?').get(q.incidentId)
  if(!incident||p.state!=='activated')throw Error('incident_serving_recovery_required')
  if(incident.task_id)assertTaskAssistantIn(d,q.sessionId,String(incident.task_id))
  const member=body.qualification.memberSnapshot.find(m=>m.objectRef===incident.target_ref),asset=member?d.prepare('SELECT physical_key,lifecycle_state FROM ops_assets WHERE object_ref=?').get(member.objectRef):undefined
  if(!member||!asset||asset.physical_key!==member.physicalKey||asset.lifecycle_state!=='in_service')throw Error('incident_serving_recovery_required')
  const evidences=this.verificationRefsIn(d,q.servingPlanId);if(evidences.length<body.members.length)throw Error('incident_serving_recovery_required')
  return {kind:'serving_recovery_v1' as const,incidentId:q.incidentId,servingPlanId:q.servingPlanId,deliveryId:String(p.delivery_id),acceptanceId:String(p.acceptance_id),scopeKind:body.qualification.scopeKind,targetRef:String(p.target_ref),generation:Number(p.generation),memberSnapshotDigest:servingDigest(body.qualification.memberSnapshot),evidenceRefs:evidences,activatedAt:Number(p.updated_at),historical:true as const}
 })}
 /** Separate from recoveryReference(), which is intentionally historical.
  * This is read-only and cannot close an incident or move an asset. */
 incidentRecoveryEvidence(q:{sessionId:string;servingPlanId:string;incidentId:string}){
  return this.store.readTx(d=>this.incidentRecoveryEvidenceIn(d,q))
 }
 incidentRecoveryEvidenceIn(d:ServingTx,q:{sessionId:string;servingPlanId:string;incidentId:string},historicalOnly=false){
  const fail=()=>{throw Error('incident_fresh_serving_recovery_required')}
  const p=this.ownedIn(d,q.sessionId,q.servingPlanId),body=servingBody(p),state=this.storeStateIn(d),now=this.now()
  const incident=d.prepare(`SELECT i.*,q.maintained_at,q.replaced_at,q.previous_state,q.original_operation_id,r.settled_at rechecked_at,r.request_key recheck_key
   FROM incidents i JOIN incident_qualification q USING(incident_id)
   JOIN incident_rechecks r ON r.attempt_id=q.recheck_attempt_id AND r.incident_id=i.incident_id
   WHERE i.incident_id=? AND i.current_step=5 AND i.status<>'closed' AND r.outcome='healthy'
    AND r.evidence_id=i.nhc_evidence_id AND r.generation=? AND q.maintained_at IS NOT NULL AND r.settled_at IS NOT NULL`).get(q.incidentId,p.generation!)
  if(!incident?.task_id||p.state!=='activated'||p.generation!==state.recovery_generation||incident.previous_state!=='in_service')
   throw Error('incident_fresh_serving_recovery_required')
  assertTaskAssistantIn(d,q.sessionId,String(incident.task_id))
  const lineage=body.incidentRecovery
  if(!lineage||lineage.proof.incidentId!==q.incidentId)throw Error('incident_fresh_serving_recovery_required')
  assertIncidentRequalificationIn(d,q.sessionId,lineage.proof)
  assertOnlineIncidentIn(d,body,this.now())
  const threshold=Math.max(Number(incident.created_at),Number(incident.maintained_at),Number(incident.replaced_at??0),Number(incident.rechecked_at))
  if(!Number.isSafeInteger(threshold)||threshold<=0||Number(p.created_at)<=threshold||now<Number(p.created_at))fail()
  const retained=d.prepare('SELECT created_at,result_json FROM serving_owner_receipts WHERE kind=? AND request_key=?')
   .get(incidentRequalificationKind,lineage.handoffKey)
  if(!retained||retained.created_at!==lineage.proof.retainedAt||Number(retained.created_at)>=Number(p.created_at)||
   servingDigest(JSON.parse(String(retained.result_json)))!==servingDigest(lineage.proof))fail()
  // This is the historical owner handoff proof, not the current health
  // decision. The independently sourced serving verdict below must be fresh.
  verifyNhcEvidence(d,{targetRef:String(incident.target_ref),evidenceId:String(incident.nhc_evidence_id),requestKey:String(incident.recheck_key),
   notBefore:Math.max(Number(incident.maintained_at),Number(incident.replaced_at??0)),now:lineage.proof.retainedAt})
  if(incident.original_operation_id){
   const settled=d.prepare(`SELECT 1 FROM ops_operations o JOIN ops_effect_receipts e USING(operation_id)
     WHERE o.operation_id=? AND o.generation=? AND e.generation=o.generation AND e.provider_id=o.provider_id
      AND e.request_key=o.request_key AND e.remote_job_id=o.remote_job_id AND e.remote_exit_verified=1
      AND e.remote_execution_state='EXITED' AND o.effect_state IN ('completed','failed') AND e.received_at<=?`)
    .get(incident.original_operation_id,p.generation!,Number(p.created_at))
   if(!settled)fail()
  }
  const currentProfile=this.#profiles.get(body.profile.profileId)
  if(!currentProfile||servingDigest({...currentProfile,scheduler:body.profile.scheduler,probe:body.profile.probe})!==body.profile.digest)fail()
  this.sources.assertIn(d,body.profile.scheduler)
  this.sources.assertIn(d,body.profile.probe)
  assertBinding(d,body.profile.onlineBinding,'serving.online')
  const b=d.prepare(`SELECT b.accepted_at,b.valid_until,p.activated_at FROM pod_acceptance_bases b JOIN pod_deliveries p USING(delivery_id)
   WHERE b.acceptance_id=? AND b.delivery_id=? AND b.generation=? AND b.coverage_digest=? AND p.stage='activated'
    AND p.pod_ref=? AND p.scope_kind=?`).get(p.acceptance_id!,p.delivery_id!,p.generation!,p.basis_digest!,p.target_ref!,p.scope_kind!)
  const activatedAt=Number(b?.activated_at??0)
  const lifecycle=d.prepare(`SELECT receipt_id FROM asset_lifecycle_receipts WHERE object_ref=? AND to_state='in_service'
   AND evidence_ref=? AND created_at=?`).get(p.target_ref!,'serving-plan:'+q.servingPlanId,activatedAt)
  if(!b||!lifecycle||Number(b.accepted_at)<=threshold||activatedAt<=Number(p.created_at)||activatedAt>now||activatedAt>Number(b.valid_until))fail()
  if(!body.members.some(m=>m.objectRef===incident.target_ref))fail()
  const live=ledgerActionTargets(this.now)(d,body.members.map(m=>m.objectRef))
  if(live.targets.length!==body.members.length)fail()
  const refs:string[]=[],refresh=historicalOnly?null:this.latestRefreshIn(d,q.servingPlanId),latest=refresh?this.refreshResultIn(d,refresh.requestKey):null
  if(refresh&&latest?.state!=='verified')fail()
  for(const m of body.members){
   const target=live.targets.find(t=>t.objectRef===m.objectRef),snapshot=target?.snapshot
   if(!target||target.physicalKey!==m.physicalKey||!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||
      snapshot.lifecycleState!=='in_service'||snapshot.address!==m.address)fail()
   const step=d.prepare('SELECT * FROM serving_steps WHERE serving_plan_id=? AND object_ref=? ORDER BY rowid DESC LIMIT 1').get(q.servingPlanId,m.objectRef)
   if(!step||step.kind!=='online'||step.state!=='completed'||!step.operation_id||!historicalOnly&&!this.memberVerifiedIn(d,p,step))
    throw Error('incident_fresh_serving_recovery_required')
   const exit=d.prepare(`SELECT e.receipt_id,e.received_at FROM ops_effect_receipts e JOIN ops_operations o USING(operation_id)
    JOIN ops_waits w USING(operation_id) WHERE e.operation_id=? AND e.generation=o.generation AND o.generation=?
    AND e.provider_id=o.provider_id AND e.request_key=o.request_key AND e.remote_job_id=o.remote_job_id
    AND e.remote_exit_verified=1 AND e.remote_execution_state='EXITED' AND e.outcome='completed' AND o.effect_state='completed'
    AND w.closed_at IS NOT NULL ORDER BY e.received_at LIMIT 1`).get(step.operation_id!,p.generation!)
   const activationVerdict=d.prepare('SELECT * FROM serving_verifications WHERE step_id=? AND window_completed_at<=? AND recorded_at<=? ORDER BY recorded_at DESC,rowid DESC LIMIT 1').get(step.step_id!,activatedAt,activatedAt)
   if(!exit||!activationVerdict||Number(exit.received_at)<Number(p.created_at)||Number(activationVerdict.window_started_at)<Number(exit.received_at)||
      Number(activationVerdict.window_completed_at)-Number(activationVerdict.window_started_at)<body.profile.stabilityWindowMs)
    throw Error('incident_fresh_serving_recovery_required')
   const verdict=latest?.verificationId?d.prepare('SELECT * FROM serving_verifications WHERE verification_id=? AND step_id=?').get(latest.verificationId,step.step_id!):activationVerdict
   if(!verdict||Number(verdict.window_started_at)<(refresh?.requestedAt??Number(exit.received_at))||
      Number(verdict.window_completed_at)-Number(verdict.window_started_at)<body.profile.stabilityWindowMs||
      Number(verdict.window_completed_at)>(refresh?now:activatedAt)||!historicalOnly&&now-Number(verdict.window_completed_at)>body.profile.maxSampleAgeMs||
      servingDigest(JSON.parse(String(verdict.evidence_json)))!==verdict.evidence_digest)throw Error('incident_fresh_serving_recovery_required')
   const channels=new Set<string>()
   for(const item of JSON.parse(String(verdict.evidence_json)) as {observationId:string;observedAt:number;digest:string}[]){
    const o=d.prepare('SELECT * FROM serving_observations WHERE observation_id=? AND serving_plan_id=? AND object_ref=?')
     .get(item.observationId,q.servingPlanId,m.objectRef)
    if(!o||o.digest!==item.digest||o.observed_at!==item.observedAt||item.observedAt<(refresh?.requestedAt??Number(exit.received_at))||item.observedAt>(refresh?now:activatedAt))
     throw Error('incident_fresh_serving_recovery_required')
    const payload=JSON.parse(String(o.source_json)),raw=payload.result?.raw
    if(!raw||payload.stepId!==step.step_id||payload.refreshKey!==refresh?.requestKey||servingDigest(raw)!==item.digest||raw.objectRef!==m.objectRef||raw.physicalKey!==m.physicalKey||
       (o.kind==='scheduler'?raw.serving!==true:o.kind==='probe'?raw.healthy!==true:true))fail()
    channels.add(String(o.kind))
   }
   if(!channels.has('scheduler')||!channels.has('probe'))fail()
   refs.push('serving-verification:'+verdict.verification_id,'ops-effect-receipt:'+exit.receipt_id)
  }
  return Object.freeze({incidentId:q.incidentId,servingPlanId:q.servingPlanId,generation:Number(p.generation),
   lifecycleReceiptId:String(lifecycle!.receipt_id),activatedAt,scopeKind:body.qualification.scopeKind,
   targetRef:String(p.target_ref),memberSnapshotDigest:servingDigest(body.qualification.memberSnapshot),evidenceRefs:refs.sort(),
   closesIncident:false as const})
 }

 get domain():ServingActionDomainPort {return {
  materializeIn:(d,q)=>{
   if(!q.request||typeof q.request!=='object'||Array.isArray(q.request)||!['online','retry','compensate'].includes(String(q.request.kind))||q.request.servingPlanId!==q.servingPlanId)throw Error('invalid_serving_domain_request')
   const p=planIn(d,q.servingPlanId!),body=this.assertPlanIn(d,p),kind=String(q.request.kind)
   if(kind!=='compensate')assertOnlineIncidentIn(d,body,this.now())
   if(p.task_id!==q.taskId||p.revision!==q.expectedDomainRevision||p.control_revision!==q.expectedDomainControlRevision)throw Error('stale_serving_revision')
   if(kind==='compensate'&&(body.profile.compensation!=='explicit_offline'||!body.profile.offlineBinding||!this.reasonIn(d,String(p.serving_plan_id))))throw Error('serving_compensation_not_authorized')
   const prior=this.settledServingStepsIn(d,p)
   const attempt=d.prepare("SELECT evidence_id FROM serving_nhc_attempts WHERE serving_plan_id=? AND control_revision=? AND state='completed'").get(p.serving_plan_id!,p.control_revision!)!
   const steps:ServingActionSnapshot['steps']=[]
   for(const member of body.members){
    const online=prior.filter(step=>step.object_ref===member.objectRef&&step.kind==='online').at(-1)
    if(kind!=='compensate'&&online?.state==='completed')continue
    if(kind==='compensate'&&(!online?.operation_id||!['completed','failed'].includes(String(online.state))))continue
    const mode=kind==='compensate'?'offline':'online',action='serving.'+mode,existing=prior.find(step=>step.object_ref===member.objectRef&&step.kind===mode&&JSON.parse(String(step.body_json)).controlRevision===p.control_revision)
    if(existing?.operation_id)continue
    const stepId=existing?String(existing.step_id):randomUUID(),preflight={servingPlanId:String(p.serving_plan_id),kind:mode,controlRevision:Number(p.control_revision),qualificationDigest:servingDigest(body.qualification),profileDigest:body.profile.digest,nhcEvidenceId:String(attempt.evidence_id)}
    if(!existing)d.prepare("INSERT INTO serving_steps(step_id,serving_plan_id,object_ref,kind,state,body_json) VALUES(?,?,?,?,'queued',?)").run(stepId,p.serving_plan_id!,member.objectRef,mode,JSON.stringify({controlRevision:Number(p.control_revision),preflight}))
    steps.push({stepId,stepRevision:1,action,targets:[member.objectRef],args:{bypart:false,force:false,override:false},dependsOn:[],preflight:asActionJson(preflight),preflightHash:servingDigest(preflight),expectedEffect:{kind:mode==='online'?'scheduler_admitted':'scheduler_drained'},verify:{kind:'serving_domain_v1'},rollback:mode==='online'&&body.profile.compensation==='explicit_offline'?asActionJson({kind:'explicit_offline',binding:body.profile.offlineBinding}):{kind:'none'}})
   }
   if(!steps.length)throw Error('serving_no_new_steps')
   d.prepare("UPDATE serving_plans SET state='awaiting_approval',updated_at=? WHERE serving_plan_id=?").run(this.now(),p.serving_plan_id!)
   return {servingPlanId:String(p.serving_plan_id),planRevision:Number(p.revision),planControlRevision:Number(p.control_revision),scopeObjectRefs:body.members.map(m=>m.objectRef),steps,unsupportedSteps:[],...body.profile.compensation==='explicit_offline'?{compensationAction:'serving.offline'}:{},command:asActionJson({kind,servingPlanId:p.serving_plan_id,qualification:body.qualification,profile:body.profile,steps:steps.map(step=>step.stepId)})}
  },
  validateApprovalIn:(d,q)=>{const p=planIn(d,q.snapshot.servingPlanId),body=this.assertPlanIn(d,p);if(q.snapshot.steps.some(s=>s.action==='serving.online'))assertOnlineIncidentIn(d,body,this.now());if(p.task_id!==q.taskId||p.revision!==q.snapshot.planRevision||p.control_revision!==q.snapshot.planControlRevision)throw Error('stale_serving_revision');for(const s of q.snapshot.steps){const row=d.prepare('SELECT body_json FROM serving_steps WHERE step_id=? AND serving_plan_id=?').get(s.stepId,p.serving_plan_id!);if(!row||servingDigest(JSON.parse(String(row.body_json)).preflight)!==s.preflightHash)throw Error('serving_preflight_changed')}},
  validateCommitIn:(d,f)=>this.validateFrozenIn(d,f),
  committedIn:(d,f,operationId)=>{const ref=f.domain;if(ref?.kind!=='serving')throw Error('serving_action_binding_missing');const step=d.prepare('SELECT kind FROM serving_steps WHERE step_id=?').get(ref.stepId)!;d.prepare("UPDATE serving_steps SET operation_id=?,state='dispatched' WHERE step_id=? AND (operation_id IS NULL OR operation_id=?)").run(operationId,ref.stepId,operationId);d.prepare('UPDATE serving_plans SET state=?,updated_at=? WHERE serving_plan_id=?').run(step.kind==='offline'?'compensating':'activating',this.now(),ref.servingPlanId)},
  observedIn:(d,original,receiptId)=>{const ref=original.frozen.domain;if(ref?.kind!=='serving')return;const proof=d.prepare(`SELECT r.* FROM ops_effect_receipts r JOIN ops_operations o USING(operation_id) JOIN ops_waits w USING(operation_id) WHERE r.receipt_id=? AND r.operation_id=? AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND o.effect_state IN('completed','failed') AND w.closed_at IS NOT NULL`).get(receiptId,original.operationId);if(!proof)return;d.prepare('UPDATE serving_steps SET state=? WHERE step_id=? AND operation_id=?').run(proof.outcome==='completed'?'completed':'failed',ref.stepId,original.operationId);if(proof.outcome!=='completed'){d.prepare("UPDATE serving_plans SET state='review_required',updated_at=? WHERE serving_plan_id=?").run(this.now(),ref.servingPlanId);const key='serving:effect-failed:'+receiptId;save(d,key,'progress_error',{receiptId},{servingPlanId:ref.servingPlanId,reason:'serving_effect_failed'},this.now())}},
  verificationIn:(d,q)=>this.verificationIn(d,q.planId),
  verifyPlanIn:(d,q)=>{
   const value=this.verificationIn(d,q.planId);if(!value.ready||value.evidenceRefs.some(ref=>!q.evidenceRefs.includes(ref)))throw Error(value.reason??'serving_verification_required')
   const p=d.prepare('SELECT s.* FROM serving_plans s JOIN serving_action_adoptions a USING(serving_plan_id) WHERE a.plan_id=?').get(q.planId)!,body=this.assertPlanIn(d,p),latest=d.prepare('SELECT kind FROM serving_steps WHERE serving_plan_id=? ORDER BY rowid DESC LIMIT 1').get(p.serving_plan_id!)
   if(latest?.kind==='offline'){d.prepare("UPDATE serving_plans SET state='review_required',updated_at=? WHERE serving_plan_id=?").run(this.now(),p.serving_plan_id!);return}
   const nhc=d.prepare("SELECT evidence_id FROM serving_nhc_attempts WHERE serving_plan_id=? AND control_revision=? AND state='completed'").get(p.serving_plan_id!,p.control_revision!)!
   completeServingDeliveryIn(d,{deliveryId:String(p.delivery_id),deliveryRevision:body.qualification.deliveryRevision,targetRef:String(p.target_ref),scopeKind:body.qualification.scopeKind,memberRefs:body.qualification.memberSnapshot.map(m=>m.objectRef),evidenceRef:'serving-plan:'+p.serving_plan_id,requestKey:'serving-finalize:'+p.serving_plan_id,nhcEvidenceId:String(nhc.evidence_id)},this.now())
   d.prepare("UPDATE serving_plans SET state='activated',updated_at=? WHERE serving_plan_id=?").run(this.now(),p.serving_plan_id!)
  },
 }}
 private validateFrozenIn(d:ServingTx,f:FrozenAction){const ref=f.domain;if(ref?.kind!=='serving')throw Error('serving_action_binding_missing');const p=planIn(d,ref.servingPlanId),body=this.assertPlanIn(d,p),step=d.prepare('SELECT * FROM serving_steps WHERE serving_plan_id=? AND step_id=?').get(ref.servingPlanId,ref.stepId);if(!step||p.revision!==ref.planRevision||p.control_revision!==ref.planControlRevision||step.revision!==ref.stepRevision||step.operation_id!==null&&step.operation_id!==f.operationId||servingDigest(JSON.parse(String(step.body_json)).preflight)!==ref.preflightHash)throw Error('serving_preflight_changed');if(step.kind==='online')assertOnlineIncidentIn(d,body,this.now());const binding=step.kind==='online'?body.profile.onlineBinding:body.profile.offlineBinding;if(!binding||f.actionRef.binding.bindingId!==binding.bindingId||f.actionRef.binding.version!==binding.version||f.actionRef.binding.sha256!==binding.sha256)throw Error('serving_binding_changed')}
 private memberVerifiedIn(d:ServingTx,p:Row,step:Row){
  try{const body=servingBody(p),verification=d.prepare('SELECT * FROM serving_verifications WHERE step_id=? ORDER BY recorded_at DESC LIMIT 1').get(step.step_id!),rows=d.prepare(`SELECT * FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND json_extract(source_json,'$.stepId')=? ORDER BY observed_at,recorded_at`).all(p.serving_plan_id!,step.object_ref!,step.step_id!),suffix=continuousObservations(rows,step.kind,body.profile.maxSampleAgeMs)
   const required=step.kind==='online'?['scheduler','probe']:['scheduler'],fresh=required.every(kind=>{const last=rows.filter(row=>row.kind===kind).at(-1);return !!last&&Number(last.observed_at)<=this.now()&&this.now()-Number(last.observed_at)<=body.profile.maxSampleAgeMs})
   return fresh&&step.state==='completed'&&!!verification&&!!suffix&&Number(verification.window_started_at)>=suffix.start&&this.now()-suffix.end<=body.profile.maxSampleAgeMs&&servingDigest(JSON.parse(String(verification.evidence_json)))===verification.evidence_digest
  }catch{return false}
 }
 private verificationIn(d:ServingTx,actionPlanId:string){
  const p=d.prepare('SELECT s.* FROM serving_plans s JOIN serving_action_adoptions a USING(serving_plan_id) WHERE a.plan_id=?').get(actionPlanId)
  if(!p)return {available:false,ready:false,evidenceRefs:[],reason:'serving_plan_not_found'}
  const body=this.assertPlanIn(d,p),refs:string[]=[]
  for(const member of body.members){
   const step=d.prepare('SELECT * FROM serving_steps WHERE serving_plan_id=? AND object_ref=? ORDER BY rowid DESC LIMIT 1').get(p.serving_plan_id!,member.objectRef)
   if(!step||step.state!=='completed')return {available:true,ready:false,evidenceRefs:[],reason:'serving_member_unsettled'}
   if(step.kind==='online')assertOnlineIncidentIn(d,body,this.now())
   const verification=d.prepare('SELECT * FROM serving_verifications WHERE step_id=? ORDER BY recorded_at DESC LIMIT 1').get(step.step_id!),continuous=continuousObservations(d.prepare(`SELECT * FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND json_extract(source_json,'$.stepId')=? ORDER BY observed_at,recorded_at`).all(p.serving_plan_id!,member.objectRef,step.step_id!),step.kind,body.profile.maxSampleAgeMs),last=d.prepare(`SELECT max(observed_at) at FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND json_extract(source_json,'$.stepId')=?`).get(p.serving_plan_id!,member.objectRef,step.step_id!)
   const required=step.kind==='online'?['scheduler','probe']:['scheduler'],fresh=required.every(kind=>{const last=d.prepare(`SELECT observed_at FROM serving_observations WHERE serving_plan_id=? AND object_ref=? AND kind=? AND json_extract(source_json,'$.stepId')=? ORDER BY observed_at DESC,recorded_at DESC LIMIT 1`).get(p.serving_plan_id!,member.objectRef,kind,step.step_id!);return !!last&&Number(last.observed_at)<=this.now()&&this.now()-Number(last.observed_at)<=body.profile.maxSampleAgeMs})
   if(!fresh||!verification||!continuous||Number(verification.window_started_at)<continuous.start||!last?.at||this.now()-Number(last.at)>body.profile.maxSampleAgeMs||servingDigest(JSON.parse(String(verification.evidence_json)))!==verification.evidence_digest)return {available:true,ready:false,evidenceRefs:[],reason:'serving_stability_required'}
   for(const evidence of JSON.parse(String(verification.evidence_json)) as {observationId:string;digest:string}[]){const observation=d.prepare('SELECT * FROM serving_observations WHERE observation_id=? AND serving_plan_id=? AND object_ref=?').get(evidence.observationId,p.serving_plan_id!,member.objectRef);if(!observation||observation.digest!==evidence.digest)throw Error('serving_verification_evidence_changed');const source=JSON.parse(String(observation.source_json)).result;if(servingDigest(source.raw)!==observation.digest)throw Error('serving_verification_evidence_changed')}
   refs.push('serving-verification:'+verification.verification_id)
  }
  return {available:true,ready:true,evidenceRefs:refs}
 }
 async close(){this.#closed=true;this.#lifetime.abort();await Promise.allSettled(this.#active.values())}

}
