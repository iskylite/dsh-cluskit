import {expect,it} from 'vitest'
import type {ActionAuthorityState} from '@cluskit/plugin-ops-store'
import {ActionTaskRequests,actionCancelRequest,actionTaskCas,actionPlanRevision,actionWorkMandates,actionBenchmarkReview,actionReviewCardRequest,actionWorkScopeText,actionReservationEvidence,actionTaskError} from '../packages/plugin-ops-ui/client/action-task-model.ts'

const state=()=>({binding:{assistantId:'assistant-1',displaySessionId:'display-B',revision:3},tasks:[{id:'task-A',revision:7,control_revision:5,current_contract_revision:4}],plans:[],reviews:[]} as unknown as ActionAuthorityState)

it('replays the exact reviewed body and request key after polling advances its CAS',()=>{
 let serial=0;const requests=new ActionTaskRequests(()=> 'request-'+(++serial)),firstState=state()
 const first=requests.prepare('preview:review-1','previewAction',{...actionTaskCas(firstState,'display-B','task-A'),proposalId:'proposal-1',expectedProposalDigest:'digest-1',expectedPlanRevision:0})
 const newer=state();newer.tasks[0]!.revision=9;newer.tasks[0]!.control_revision=6;newer.binding.revision=4
 const retry=requests.prepare('preview:review-1','previewAction',{...actionTaskCas(newer,'display-B','task-A'),proposalId:'proposal-1',expectedProposalDigest:'digest-1',expectedPlanRevision:1})
 expect(retry).toEqual(first);expect(serial).toBe(1)
 expect(retry.expectedTaskRevision).toBe(7);expect(retry.expectedControlRevision).toBe(5);expect(retry.expectedBindingRevision).toBe(3)
 retry.expectedTaskRevision=99
 expect(requests.prepare('preview:review-1','previewAction',{})).toEqual(first)
})

it('requires an explicit recheck before rebasing a retained request',()=>{
 let serial=0;const requests=new ActionTaskRequests(()=> 'request-'+(++serial)),view=state()
 const first=requests.prepare('adopt','adoptActionWork',{...actionTaskCas(view,'display-B','task-A'),scope:{objectRefs:['node-1'],actionKinds:['benchmark'],materialIds:[]}})
 view.tasks[0]!.revision=8
 requests.reset()
 const rebased=requests.prepare('adopt','adoptActionWork',{...actionTaskCas(view,'display-B','task-A'),scope:{objectRefs:['node-1'],actionKinds:['benchmark'],materialIds:[]}})
 expect(rebased.requestKey).not.toBe(first.requestKey);expect(rebased.expectedTaskRevision).toBe(8)
})

it('never derives an owner CAS for a retired display or another task',()=>{
 const view=state()
 expect(()=>actionTaskCas(view,'display-A','task-A')).toThrow('action_task_state_changed')
 expect(()=>actionTaskCas(view,'display-B','other-task')).toThrow('action_task_state_changed')
 view.tasks[0]!.control_revision=null
 expect(()=>actionTaskCas(view,'display-B','task-A')).toThrow('action_task_state_changed')
})

it('uses the unique Task plan head across contract changes and bounded review pages',()=>{
 const view=state()
 expect(actionPlanRevision(view,'task-A')).toBe(0)
 view.reviews=[{preview:{planVersion:2}},{preview:null},{preview:{planVersion:5}}] as ActionAuthorityState['reviews']
 view.plans=[{planId:'formal',taskId:'task-A',contractRevision:3,revision:7},{planId:'other-task',taskId:'other',contractRevision:4,revision:88}]
 expect(actionPlanRevision(view,'task-A')).toBe(7)
 view.plans.push({planId:'invalid-duplicate',taskId:'task-A',contractRevision:4,revision:8})
 expect(()=>actionPlanRevision(view,'task-A')).toThrow('action_task_state_changed')
})

it('keeps verification and recovery failures explicit',()=>{
 expect(actionTaskError(Error('action_execution_usage_unsettled'))).toContain('资源继续保留')
 expect(actionTaskError(Error('action_plan_conflict'))).toContain('重新预演')
 expect(actionTaskError(Error('recovery_quarantine'))).toContain('暂不能提交')
 expect(actionTaskError(Error('HTTP failure with unexpected-secret=value'))).toContain('原请求已保留')
})

it('shows only the latest mandate of the current contract without reviving an older scope',()=>{
 const view=state(),mandate=(workMandateId:string,contractRevision:number,revision:number,revoked=false)=>({workMandateId,taskId:'task-A',contractRevision,revision,revoked})
 view.workMandates=[mandate('current-old',4,1),mandate('other-contract',3,99),mandate('current-new-revoked',4,2,true),{...mandate('another-task',4,9),taskId:'other'}] as ActionAuthorityState['workMandates']
 const projection=actionWorkMandates(view,'task-A')
 expect(projection.current?.workMandateId).toBe('current-new-revoked');expect(projection.current?.revoked).toBe(true)
 expect(projection.history.map(item=>item.workMandateId)).toEqual(['current-old','other-contract'])
 view.tasks[0]!.current_contract_revision=5
 expect(actionWorkMandates(view,'task-A').current).toBeUndefined()
})

it('retains each cancel phase after a lost receipt and uses a distinct key with the first phase CAS',()=>{
 let serial=0;const requests=new ActionTaskRequests(()=> 'request-'+(++serial)),view=state(),cas=actionTaskCas(view,'display-B','task-A')
 const first=actionCancelRequest(requests,cas,'original-operation',1)
 expect(first.confirmationPhase).toBe(1)
 view.tasks[0]!.revision=8;view.tasks[0]!.control_revision=6;view.binding.revision=4
 const polled=actionTaskCas(view,'display-B','task-A')
 expect(actionCancelRequest(requests,polled,'original-operation',1)).toEqual(first)
 const second=actionCancelRequest(requests,polled,'original-operation',2)
 expect(second.requestKey).not.toBe(first.requestKey)
 expect(second).toEqual({...first,requestKey:'request-2',confirmationPhase:2})
 expect(actionCancelRequest(requests,polled,'original-operation',2)).toEqual(second)
 expect(serial).toBe(2)
})

it('replays responsibility handoff without changing its reviewed reason or CAS',()=>{
 let serial=0;const requests=new ActionTaskRequests(()=> 'request-'+(++serial)),cas=actionTaskCas(state(),'display-B','task-A')
 const first=requests.prepare('handoff:reservation-1','handoffActionReservation',{...cas,reservationId:'reservation-1',reason:'本人接任后续验证。',acceptUnfinishedResponsibility:true})
 const retry=requests.prepare('handoff:reservation-1','handoffActionReservation',{...cas,expectedTaskRevision:99,reservationId:'reservation-1',reason:'不可悄悄替换的原因',acceptUnfinishedResponsibility:true})
 expect(retry).toEqual(first);expect(retry.acceptUnfinishedResponsibility).toBe(true);expect(serial).toBe(1)
})

it('routes a real benchmark review to its original domain Run without generic action approval',()=>{
 const view=state();view.tasks[0]!.task_kind='benchmark'
 const review={taskId:'task-A',reviewId:'review-A',proposals:[{proposalId:'proposal-A',proposalDigest:'digest',body:{domain:{kind:'benchmark',runId:'run-original',stepId:'step-A'}}}]}
 expect(actionBenchmarkReview(view,'task-A',review)).toBe(true)
 expect(actionReviewCardRequest(view,'display-B','task-A',review)).toEqual({sessionId:'display-B',action:'cluskit.benchmark.preview',existing:{taskId:'task-A',runId:'run-original'}})
 expect(()=>actionReviewCardRequest(view,'display-B','task-A',{...review,proposals:[]})).toThrow('benchmark_action_domain_required')
 expect(()=>actionReviewCardRequest(view,'display-B','task-A',{...review,proposals:[...review.proposals,{proposalId:'proposal-B',proposalDigest:'digest-B',body:{domain:{kind:'benchmark',runId:'other-run'}}}]})).toThrow('benchmark_action_domain_required')
})

it('preserves a general review route but honors explicit domain provenance and exact owner scope',()=>{
 const view=state();view.tasks[0]!.task_kind='general'
 const review={taskId:'task-A',reviewId:'review-A',proposals:[{proposalId:'proposal-A',proposalDigest:'digest',body:{action:'reviewed-action'}}]}
 expect(actionReviewCardRequest(view,'display-B','task-A',review)).toEqual({sessionId:'display-B',action:'cluskit.action.review',taskId:'task-A',reviewId:'review-A'})
 expect(()=>actionReviewCardRequest(view,'old-display','task-A',review)).toThrow('action_task_state_changed')
 expect(()=>actionReviewCardRequest(view,'display-B','task-A',{...review,taskId:'another-task'})).toThrow('action_review_scope_denied')
 expect(actionBenchmarkReview(view,'task-A',{proposals:[{proposalId:'proposal-A',proposalDigest:'digest',body:{domain:{kind:'benchmark',runId:'run-original'}}}]})).toBe(true)
})

it('labels a typed command as a dedicated scope without inventing natural language owner quotes',()=>{
 expect(actionWorkScopeText(null,true)).toBe('基准专用范围')
 expect(actionWorkScopeText(null,false)).toBe('类型化工作范围')
 expect(actionWorkScopeText('本人的精确原话',true)).toBe('本人的精确原话')
})

it('releases only using the trusted plan verification result, without treating an exit receipt as quality',()=>{
 const reservation={reservationId:'reservation-A',taskId:'task-A',planId:'plan-A',released:false,holdIds:['hold-A'],verification:{available:true,ready:false,evidenceRefs:['ops-effect-receipt:exited']}}
 expect(actionReservationEvidence(reservation)).toEqual([])
 reservation.verification={available:false,ready:true,evidenceRefs:['unavailable-checker']}
 expect(actionReservationEvidence(reservation)).toEqual([])
 reservation.verification={available:true,ready:true,evidenceRefs:['benchmark-quality:verified-plan-A']}
 const refs=actionReservationEvidence(reservation)
 expect(refs).toEqual(['benchmark-quality:verified-plan-A'])
 refs.push('caller-mutation')
 expect(reservation.verification.evidenceRefs).toEqual(['benchmark-quality:verified-plan-A'])
})
