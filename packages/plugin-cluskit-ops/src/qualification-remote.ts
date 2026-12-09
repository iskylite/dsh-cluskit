import {type Context} from '@deepseek-ai/cordis'
import {TypertRemoteService,type InvocationDescriptor} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {CluskitOps} from './index.ts'

const packageName='@cluskit/plugin-cluskit-ops'
const codec={mode:'src-json'} as const
const benchActions=['listProfiles','profileDetail','manageProfileDraft','publishProfile','setDefault','previewAdmission','admit','previewRevision','reviseAccepted','skipStep','dispatchControl','doubleCoverage','collectEvidence','runDetail','compareResults','readOriginal'] as const
const podActions=['nhcSource','bindNhc','unbindNhc','runNhc','accept','activate'] as const
const incidentActions=['detail','create','addHypothesis','advanceStep','recordReplacement','recheck'] as const
export function descriptors(namespace:string,service:string,methods:readonly string[]):InvocationDescriptor[]{
 return methods.map(method=>({id:packageName+'#'+namespace+'/'+method,service,namespace,method,invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}))
}
// Pinned DSH accepts precisely one contribution per package + face (registry/src/service.ts).
export function registerQualificationRoutes(ctx:Context){
 ctx.typert.register({package:packageName,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:[
  ...descriptors('cluskit.bench','cluskitBenchRemote',[...benchActions,'pollOperation','reconcileUnknown']),
  ...descriptors('cluskit.pod','cluskitPodRemote',podActions),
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
 nhcSource(q:unknown){const s=owner(this.ctx);only(q);return s.nhc.source()}
 bindNhc(q:unknown){return owner(this.ctx).nhc.bindSource(only(q,'connectionId','revision','digest','requestKey','expectedGeneration','selection'))}
 unbindNhc(q:unknown){return owner(this.ctx).nhc.unbindSource(only(q,'requestKey','expectedGeneration','sourceRevision'))}
 runNhc(q:unknown){return owner(this.ctx).nhc.run(only(q,'targetRef','requestKey','expectedGeneration'))}
 accept(q:unknown){return owner(this.ctx).pod.accept(only(q,'podRef','taskId','revision','requestKey','expectedGeneration'))}
 activate(q:unknown){return owner(this.ctx).pod.activate(only(q,'podRef','taskId','revision','requestKey','expectedGeneration'))}
}
const note=['incidentId','expectedRevision','expectedGeneration','requestKey','note']
export class IncidentRemote extends TypertRemoteService{
 static inject=['cluskitOps','typert']
 constructor(ctx:Context){super(ctx,'cluskitIncidentRemote',{namespace:'cluskit.incident'})}
 detail(q:unknown){return owner(this.ctx).incidents.detail(requiredId(only<{incidentId:unknown}>(q,'incidentId').incidentId))}
 create(q:unknown){return owner(this.ctx).incidents.create(only(q,'targetRef','requestKey','expectedGeneration','taskId','originalOperationId'))}
 addHypothesis(q:unknown){return owner(this.ctx).incidents.addHypothesis(only(q,'incidentId','expectedRevision','expectedGeneration','requestKey','summary','supportingObservationIds','counterObservationIds'),'operator')}
 advanceStep(q:unknown){return owner(this.ctx).incidents.advance(only(q,...note,'stepNo','observationIds','confirmedHypothesisId'))}
 recordReplacement(q:unknown){return owner(this.ctx).incidents.recordReplacement(only(q,...note,'componentRef'))}
 recheck(q:unknown){return owner(this.ctx).incidents.recheck(only(q,...note))}
}
declare module '@deepseek-ai/cordis' {interface Context {cluskitPodRemote:PodRemote;cluskitIncidentRemote:IncidentRemote}}
