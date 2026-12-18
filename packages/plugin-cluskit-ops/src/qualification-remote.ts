import {type Context} from '@deepseek-ai/cordis'
import {TypertRemoteService,type InvocationDescriptor} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {CluskitOps} from './index.ts'

const packageName='@cluskit/plugin-cluskit-ops'
const codec={mode:'src-json'} as const
const benchActions=['listProfiles','profileDetail','manageProfileDraft','publishProfile','setDefault','previewAdmission','admit','previewRevision','reviseAccepted','skipStep','dispatchControl','doubleCoverage','collectEvidence','runDetail','compareResults','readOriginal'] as const
const podActions=['nhcSource','bindNhc','unbindNhc','runNhc','accept','activate'] as const
const deliveryActions=['preview','accept','read'] as const
const servingActions=['options','bindingPreview','bindingReview','prepare','lookup','preview','approve','status','control','finalize','recoveryReference','incidentRecoveryEvidence','requalificationCandidate','incidentRecoveryStatus','requestIncidentRecoveryRefresh'] as const
const healthActions=['list','preview','save','setEnabled','sampleNow','episode'] as const
const incidentActions=['detail','create','addHypothesis','advanceStep','recordReplacement','recheck','retainRequalification','closeAfterServing','manualRepairOptions','previewManualRepair','beginManualRepair','reportManualRepair','manualRepairStatus','retryDrainSample'] as const
export function descriptors(namespace:string,service:string,methods:readonly string[]):InvocationDescriptor[]{
 return methods.map(method=>({id:packageName+'#'+namespace+'/'+method,service,namespace,method,invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}))
}
// Pinned DSH accepts precisely one contribution per package + face (registry/src/service.ts).
export function registerQualificationRoutes(ctx:Context){
 ctx.typert.register({package:packageName,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:[
  ...descriptors('cluskit.bench','cluskitBenchRemote',[...benchActions,'pollOperation','reconcileUnknown']),
  ...descriptors('cluskit.pod','cluskitPodRemote',podActions),
  ...descriptors('cluskit.delivery','cluskitDeliveryRemote',deliveryActions),
  ...descriptors('cluskit.serving','cluskitServingRemote',servingActions),
  ...descriptors('cluskit.configuration','cluskitConfigurationRemote',['options','reviewAdmissionAudit','confirmAdmissionAudit','publishBaseline','publishAdmissionAudit','withdrawAdmissionAudit','enqueue','status','previewChange','changeProfiles','preflightChange','retainChange','changeDraft','sampleDrain','drainStatus','changeReadiness']),
  ...descriptors('cluskit.health','cluskitHealthRemote',healthActions),
  ...descriptors('cluskit.incident','cluskitIncidentRemote',incidentActions),
 ]})
}
export function owner(ctx:Context):CluskitOps{
 if(ctx.invocation?.peer.principal.kind!=='owner')throw Error('benchmark_owner_required')
 return ctx.cluskitOps
}
export function only<T>(value:unknown,...fields:string[]):T{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Object.keys(value).some(k=>!fields.includes(k)))throw Error('invalid_benchmark_request')
 return value as T
}
export function requiredId(value:unknown){
 if(typeof value!=='string'||!/^[\w.:/@+-]{1,250}$/u.test(value))throw Error('invalid_benchmark_request')
 return value
}
const task=(q:unknown)=>requiredId(only<{taskId:unknown}>(q,'taskId').taskId)
export class BenchActions extends TypertRemoteService {
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitBenchRemote',{namespace:'cluskit.bench'})}
 listProfiles(request:unknown){const s=owner(this.ctx);only(request);return s.profiles.listProfiles()}
 profileDetail(request:unknown){return owner(this.ctx).profiles.profileDetail(only(request,'profileId','version','draftId'))}
 manageProfileDraft(request:unknown){return owner(this.ctx).profiles.manageProfileDraft(only(request,'draftId','profileId','baseVersion','name','spec','expectedRevision','requestKey'))}
 publishProfile(request:unknown){return owner(this.ctx).profiles.publishProfile(only(request,'draftId','expectedRevision','requestKey'))}
 setDefault(request:unknown){return owner(this.ctx).profiles.setDefault(only(request,'profileId','version','expectedEpoch','requestKey'))}
 previewAdmission(request:unknown){return owner(this.ctx).previewAdmission(only(request,'taskId','targetRef','profileId','version','bindings'))}
 admit(request:unknown){return owner(this.ctx).admit(only(request,'taskId','targetRef','profileId','version','bindings','snapshotDigest','requestKey'))}
 previewRevision(request:unknown):ReturnType<CluskitOps['revisions']['previewRevision']>{return owner(this.ctx).revisions.previewRevision(only(request,'taskId','runId','stepEdits','originalInstruction','syncCurrentValues'))}
 reviseAccepted(request:unknown){return owner(this.ctx).revisions.reviseAccepted(only(request,'taskId','runId','stepEdits','originalInstruction','syncCurrentValues','requestKey','snapshotDigest'))}
 skipStep(request:unknown){return owner(this.ctx).revisions.skipStep(only(request,'taskId','runId','stepId','expectedRevision','reason','requestKey'))}
 dispatchControl(request:unknown){return owner(this.ctx).revisions.dispatchControl(only(request,'taskId','runId','paused','expectedControlRevision','requestKey'))}
 doubleCoverage(request:unknown){return owner(this.ctx).coverage(task(request))}
 runDetail(request:unknown){return owner(this.ctx).runDetail(task(request))}
 compareResults(request:unknown){const s=owner(this.ctx),q=only<{leftResultId:unknown;rightResultId:unknown}>(request,'leftResultId','rightResultId');return s.compareResults(requiredId(q.leftResultId),requiredId(q.rightResultId))}
 readOriginal(request:unknown){const s=owner(this.ctx),q=only<{resultId:unknown}>(request,'resultId');return s.readOriginal(requiredId(q.resultId))}
 collectEvidence(request:unknown){const s=owner(this.ctx),q=only<{taskId:unknown;operationId:unknown}>(request,'taskId','operationId');return s.collectEvidence(requiredId(q.taskId),requiredId(q.operationId))}
}
export class PodRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitPodRemote',{namespace:'cluskit.pod'})}
 nhcSource(q:unknown){
  const s=owner(this.ctx),{review}=only<{review?:unknown}>(q,'review')
  return review===undefined?s.nhc.source():s.nhc.previewSource(only(review,'connectionId','revision','digest'))
 }
 bindNhc(q:unknown){return owner(this.ctx).nhc.bindSource(only(q,'connectionId','revision','digest','requestKey','expectedGeneration','selection','previewDigest'))}
 unbindNhc(q:unknown){return owner(this.ctx).nhc.unbindSource(only(q,'requestKey','expectedGeneration','sourceRevision'))}
 runNhc(q:unknown){return owner(this.ctx).nhc.run(only(q,'targetRef','requestKey','expectedGeneration'))}
 accept(q:unknown){return owner(this.ctx).pod.accept(only(q,'podRef','taskId','revision','requestKey','expectedGeneration'))}
 activate(q:unknown){return owner(this.ctx).pod.activate(only(q,'podRef','taskId','revision','requestKey','expectedGeneration'))}
}
export class DeliveryRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitDeliveryRemote',{namespace:'cluskit.delivery'})}
 preview(q:unknown){return owner(this.ctx).delivery.preview(only(q,'targetRef','scopeKind','taskId','revision','expectedGeneration'))}
 accept(q:unknown){return owner(this.ctx).delivery.accept(only(q,'targetRef','scopeKind','taskId','revision','expectedGeneration','requestKey','previewDigest'))}
 read(q:unknown){return owner(this.ctx).delivery.read(only(q,'targetRef','scopeKind','taskId'))}
}
export class ServingRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitServingRemote',{namespace:'cluskit.serving'})}
 options(q:unknown){only(q);return owner(this.ctx).serving.options()}
 recoveryReference(q:unknown){return owner(this.ctx).serving.recoveryReference(only(q,'sessionId','servingPlanId','incidentId'))}
 requalificationCandidate(q:unknown){return owner(this.ctx).serving.requalificationCandidate(only(q,'sessionId','targetRef','benchmarkTaskId','expectedGeneration'))}
 requestIncidentRecoveryRefresh(q:unknown){return owner(this.ctx).serving.requestIncidentRecoveryRefresh(only(q,'sessionId','incidentId','servingPlanId','expectedGeneration','requestKey'))}
 incidentRecoveryStatus(q:unknown){return owner(this.ctx).serving.incidentRecoveryStatus(only(q,'sessionId','incidentId'))}
 incidentRecoveryEvidence(q:unknown){return owner(this.ctx).serving.incidentRecoveryEvidence(only(q,'sessionId','servingPlanId','incidentId'))}
 bindingPreview(q:unknown){return owner(this.ctx).serving.bindingPreview(only(q,'connectionId','revision','kind'))}
 bindingReview(q:unknown){return owner(this.ctx).serving.bindingReview(only(q,'sessionId','connectionId','revision','kind','bindingId','expectedRevision','expectedBindingRevision','requestKey','expectedPreviewDigest'))}
 prepare(q:unknown){return owner(this.ctx).serving.prepare(only(q,'sessionId','scopeKind','targetRef','benchmarkTaskId','deliveryId','deliveryRevision','profileId','expectedBindingRevision','expectedGeneration','requestKey','incidentHandoffKey'))}
 lookup(q:unknown){return owner(this.ctx).serving.lookup(only(q,'sessionId','deliveryId','targetRef','scopeKind','benchmarkTaskId'))}
 preview(q:unknown){return owner(this.ctx).serving.preview(only(q,'sessionId','servingPlanId','expectedRevision','expectedControlRevision','expectedGeneration','expectedBindingRevision','requestKey','kind'))}
 approve(q:unknown){return owner(this.ctx).serving.approve(only(q,'sessionId','servingPlanId','domainPreviewId','requestKey','confirmationPhase','decision'))}
 status(q:unknown){return owner(this.ctx).serving.status(only(q,'sessionId','servingPlanId'))}
 control(q:unknown){return owner(this.ctx).serving.control(only(q,'sessionId','servingPlanId','expectedRevision','expectedControlRevision','expectedGeneration','requestKey','intent'))}
 finalize(q:unknown){return owner(this.ctx).serving.finalize(only(q,'sessionId','servingPlanId','taskId','expectedTaskRevision','expectedControlRevision','expectedBindingRevision','expectedGeneration','expectedRevision','expectedPlanRevision','requestKey'))}
}
export class HealthRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitHealthRemote',{namespace:'cluskit.health'})}
 list(q:unknown){return owner(this.ctx).health.list(only(q))}
 preview(q:unknown){return owner(this.ctx).health.preview(only(q,'ruleId','targetRef','category','onUnhealthy','intervalMs','freshnessMs','unhealthyCount','recoveryCount','recoveryWindowMs','expectedRevision','expectedGeneration'))}
 save(q:unknown){return owner(this.ctx).health.save(only(q,'ruleId','targetRef','category','onUnhealthy','intervalMs','freshnessMs','unhealthyCount','recoveryCount','recoveryWindowMs','expectedRevision','expectedGeneration','requestKey','previewDigest'))}
 setEnabled(q:unknown){return owner(this.ctx).health.setEnabled(only(q,'ruleId','expectedRevision','expectedGeneration','requestKey','enabled','previewDigest'))}
 sampleNow(q:unknown){return owner(this.ctx).health.sampleNow(only(q,'ruleId','expectedRevision','expectedGeneration','requestKey'))}
 episode(q:unknown){return owner(this.ctx).health.episode(only(q,'episodeId'))}
}
const note=['incidentId','expectedRevision','expectedGeneration','requestKey','note']
const workOrder=['sessionId','expectedBindingRevision','incidentId','expectedRevision','expectedGeneration','ticketRef']
export class IncidentRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitIncidentRemote',{namespace:'cluskit.incident'})}
 detail(q:unknown){
  const incidents=owner(this.ctx).incidents
  const input=only<{incidentId:string;sessionId:string;taskId:string;expectedBindingRevision:number}>(q,
    'incidentId','sessionId','taskId','expectedBindingRevision')
  const id=requiredId(input.incidentId)
  // Only the active, task-bound assistant view can see work order details.
  if(Object.keys(input).length===1)return incidents.detail(id)
  return incidents.detail(id,{sessionId:requiredId(input.sessionId),taskId:requiredId(input.taskId),expectedBindingRevision:input.expectedBindingRevision})
 }
 create(q:unknown){return owner(this.ctx).incidents.create(only(q,'targetRef','requestKey','expectedGeneration','taskId','originalOperationId'))}
 addHypothesis(q:unknown){return owner(this.ctx).incidents.addHypothesis(only(q,'incidentId','expectedRevision','expectedGeneration','requestKey','summary','supportingObservationIds','counterObservationIds'),'operator')}
 advanceStep(q:unknown){return owner(this.ctx).incidents.advance(only(q,...note,'stepNo','observationIds','confirmedHypothesisId'))}
 recordReplacement(q:unknown){return owner(this.ctx).incidents.recordReplacement(only(q,...note,'componentRef'))}
 closeAfterServing(q:unknown){const service=owner(this.ctx);return service.incidents.closeAfterServing(only(q,...note,'sessionId','servingPlanId'),service.serving,this.ctx)}
 retainRequalification(q:unknown){return owner(this.ctx).incidents.retainRequalification(only(q,'sessionId','incidentId','requestKey','expectedRevision','expectedGeneration'))}
 manualRepairOptions(q:unknown){return owner(this.ctx).manualRepair.options(only(q,'sessionId','expectedBindingRevision','taskId','incidentId','expectedRevision','expectedGeneration','discoveryLeaseId','expectedWaitId','expectedReportKey'))}
 previewManualRepair(q:unknown){return owner(this.ctx).manualRepair.preview(only(q,...workOrder,'profileId'))}
 beginManualRepair(q:unknown){return owner(this.ctx).manualRepair.begin(only(q,...workOrder,'profileId','requestKey','previewDigest','confirmed'))}
 reportManualRepair(q:unknown){return owner(this.ctx).manualRepair.report(only(q,...workOrder,'waitId','requestKey','partsReplaced','confirmed'))}
 manualRepairStatus(q:unknown){return owner(this.ctx).manualRepair.status(only(q,'sessionId','incidentId','requestKey'))}
 retryDrainSample(q:unknown){return owner(this.ctx).manualRepair.retryDrainSample(only(q,'sessionId','expectedBindingRevision','incidentId','expectedRevision','expectedGeneration','requestKey'))}
 recheck(q:unknown){return owner(this.ctx).incidents.recheck(only(q,...note))}
}
export class ConfigurationAuditRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitConfigurationRemote',{namespace:'cluskit.configuration'})}
 options(q:unknown){const audit=owner(this.ctx).configurationAudit;only(q);return audit.options()}
 reviewAdmissionAudit(q:unknown){return owner(this.ctx).configurationAudit.admission.review(only(q,'sessionId','taskId','objectRef','evidenceRef'))}
 confirmAdmissionAudit(q:unknown){return owner(this.ctx).configurationAudit.admission.confirm(only(q,'sessionId','taskId','objectRef','evidenceRef','choice'))}
 publishBaseline(q:unknown){return owner(this.ctx).configurationAudit.publish('owner',only(q,'id','version','expected'))}
 publishAdmissionAudit(q:unknown){return owner(this.ctx).configurationAudit.admission.publish(only(q,'sessionId','expectedBindingRevision','expectedGeneration','batchId','objectRef','profileId','expectedProfileRevision','baselineRef'))}
 withdrawAdmissionAudit(q:unknown){return owner(this.ctx).configurationAudit.admission.withdraw(only(q,'sessionId','expectedBindingRevision','expectedGeneration','requestKey'))}
 enqueue(q:unknown){return owner(this.ctx).configurationAudit.enqueue('owner',only(q,'profileId','targetRefs','baselineRef','requestKey','expectedGeneration'))}
 previewChange(q:unknown){return owner(this.ctx).configurationAudit.previewChange('owner',only(q,'assessmentKey','expectedReportDigest','drainRef','artifact','bindingRef','probeRef','backupRef','window','batches','reversibility'))}
 changeProfiles(q:unknown){const service=owner(this.ctx);only(q);return service.configurationChange.list()}
 preflightChange(q:unknown){
  const service=owner(this.ctx),request=only<{profileId:unknown;sessionId:unknown;draft:Parameters<CluskitOps['configurationAudit']['previewChange']>[1]}>(q,'profileId','sessionId','draft')
  const draft=structuredClone(request.draft)
  return service.configurationChange.inspect(requiredId(request.profileId),requiredId(request.sessionId),()=>service.configurationAudit.previewChange('owner',draft))
 }
 retainChange(q:unknown){
  const service=owner(this.ctx)
  return service.configurationChange.retain('owner',only(q,'profileId','sessionId','requestKey','expectedEvidenceDigest','draft'),service.configurationAudit)
 }
 changeDraft(q:unknown){
  const service=owner(this.ctx),input=only<{sessionId:unknown;requestKey:unknown}>(q,'sessionId','requestKey')
  return service.configurationChange.read(requiredId(input.sessionId),requiredId(input.requestKey))
 }
 changeReadiness(q:unknown){return owner(this.ctx).configurationDrain.readiness(only(q,'sessionId','draftKey','objectRef','expectedEvidenceDigest'))}
 sampleDrain(q:unknown){return owner(this.ctx).configurationDrain.enqueue(only(q,'sessionId','draftKey','objectRef','requestKey','expectedEvidenceDigest'))}
 drainStatus(q:unknown){return owner(this.ctx).configurationDrain.status(only(q,'sessionId','draftKey','requestKey'))}
 status(q:unknown){const audit=owner(this.ctx).configurationAudit;return audit.status('owner',requiredId(only<{requestKey:unknown}>(q,'requestKey').requestKey))}
}
declare module '@deepseek-ai/cordis' {interface Context {cluskitConfigurationRemote:ConfigurationAuditRemote;cluskitPodRemote:PodRemote;cluskitDeliveryRemote:DeliveryRemote;cluskitHealthRemote:HealthRemote;cluskitServingRemote:ServingRemote;cluskitIncidentRemote:IncidentRemote}}
