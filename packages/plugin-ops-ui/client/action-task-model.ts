import type {ActionAuthorityState,ActionReviewView,OwnerActionCAS} from '@cluskit/plugin-ops-store'

export type ActionTaskMethod='assistantActions'|'adoptActionWork'|'previewAction'|'revokeActionWork'|'withdrawActionApproval'|'releaseActionReservation'|'cancelAction'|'handoffActionReservation'|'offerCard'
export type ActionTaskCall=<T>(method:ActionTaskMethod,request:object,signal?:AbortSignal)=>Promise<T>

/** The UI retains an exact request, including its reviewed CAS, after a lost
 * response. Polling fresh state never silently turns that request into a new act. */
export class ActionTaskRequests {
 private readonly requests=new Map<string,{method:ActionTaskMethod;body:Record<string,unknown>}>()
 constructor(private readonly key:()=>string=()=>crypto.randomUUID()){}
 prepare(intent:string,method:ActionTaskMethod,body:Record<string,unknown>):Record<string,unknown>{
  const prior=this.requests.get(intent)
  if(prior){if(prior.method!==method)throw Error('action_request_intent_conflict');return structuredClone(prior.body)}
  const request={...structuredClone(body),requestKey:this.key()}
  this.requests.set(intent,{method,body:request})
  return structuredClone(request)
 }
 reset(){this.requests.clear()}
}
export function actionCancelRequest(requests:ActionTaskRequests,cas:Omit<OwnerActionCAS,'requestKey'>,operationId:string,confirmationPhase:1|2){
 const first=requests.prepare('cancel:'+operationId+':1','cancelAction',{...cas,operationId,confirmationPhase:1})
 if(confirmationPhase===1)return first
 const {requestKey:_,...reviewed}=first
 return requests.prepare('cancel:'+operationId+':2','cancelAction',{...reviewed,confirmationPhase:2})
}
export function actionTaskCas(state:ActionAuthorityState,sessionId:string,taskId:string):Omit<OwnerActionCAS,'requestKey'>{
 const task=state.tasks.find(task=>task.id===taskId)
 if(!task||state.binding.displaySessionId!==sessionId||!Number.isSafeInteger(task.revision)||!Number.isSafeInteger(task.control_revision))throw Error('action_task_state_changed')
 return {sessionId,taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:state.binding.revision}
}
export function actionPlanRevision(state:ActionAuthorityState,taskId:string){
 const task=state.tasks.find(task=>task.id===taskId),plans=state.plans.filter(plan=>plan.taskId===taskId)
 if(!task||plans.length>1)throw Error('action_task_state_changed')
 // A Task has one formal plan. Its head survives a contract revision until
 // the owner's next preview publishes the next version of the same plan.
 return plans[0]?.revision??0
}
export function actionWorkMandates(state:ActionAuthorityState,taskId:string){
 const task=state.tasks.find(task=>task.id===taskId),all=state.workMandates.filter(item=>item.taskId===taskId)
 const current=all.filter(item=>item.contractRevision===task?.current_contract_revision).sort((a,b)=>b.revision-a.revision)[0]
 return {current,history:all.filter(item=>item.workMandateId!==current?.workMandateId)}
}
export function actionBenchmarkReview(state:ActionAuthorityState,taskId:string,review:Pick<ActionReviewView,'proposals'>){
 return state.tasks.find(task=>task.id===taskId)?.task_kind==='benchmark'||review.proposals.some(proposal=>{
  const body=proposal.body,domain=body!==null&&typeof body==='object'&&!Array.isArray(body)?body.domain:undefined
  return domain!==null&&typeof domain==='object'&&!Array.isArray(domain)&&domain.kind==='benchmark'
 })
}
export function actionReviewCardRequest(state:ActionAuthorityState,sessionId:string,taskId:string,review:Pick<ActionReviewView,'taskId'|'reviewId'|'proposals'>){
 actionTaskCas(state,sessionId,taskId)
 if(review.taskId!==taskId)throw Error('action_review_scope_denied')
 if(actionBenchmarkReview(state,taskId,review)){
  const runs=review.proposals.map(proposal=>{
   const body=proposal.body,domain=body!==null&&typeof body==='object'&&!Array.isArray(body)?body.domain:undefined
   if(!domain||typeof domain!=='object'||Array.isArray(domain)||domain.kind!=='benchmark'||typeof domain.runId!=='string'||!domain.runId)throw Error('benchmark_action_domain_required')
   return domain.runId
  })
  if(!runs.length||new Set(runs).size!==1)throw Error('benchmark_action_domain_required')
  return {sessionId,action:'cluskit.benchmark.preview' as const,existing:{taskId,runId:runs[0]!}}
 }
 return {sessionId,action:'cluskit.action.review' as const,taskId,reviewId:review.reviewId}
}
export function actionWorkScopeText(quote:unknown,benchmark:boolean){return typeof quote==='string'?quote:benchmark?'基准专用范围':'类型化工作范围'}
export function actionReservationEvidence(reservation:ActionAuthorityState['reservations'][number]){
 const verification=reservation.verification
 return verification?.available&&verification.ready?[...verification.evidenceRefs]:[]
}
export function actionTaskError(error:unknown){
 const code=error instanceof Error?error.message:''
 if(/stale|conflict|changed|expired|revoked/u.test(code))return '预演依据已变化。请核对最新记录后，重新预演。'
 if(/scope|owner|binding|unauthorized|forbidden/u.test(code))return '当前入口或所选范围不可用于这次操作。'
 if(/unsettled|unverified|verification|evidence/u.test(code))return '尚缺少验证或退出证据，资源继续保留。'
 if(/quarantine/u.test(code))return '恢复核对期间暂不能提交。'
 return code&&/^[a-z0-9_:/ .-]{1,180}$/iu.test(code)?'操作未完成：'+code:'未收到操作回执。原请求已保留，请先核对记录再重试。'
}
