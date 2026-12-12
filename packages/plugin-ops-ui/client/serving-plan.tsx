import {useEffect,useRef,useState} from 'react'
import {Button,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import type {ActionPreview,OwnerActionCAS} from '@cluskit/plugin-ops-store'
import {BenchmarkOwnerRequest as OwnerRequest} from './benchmark-draft.tsx'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction,OpsDisclosure} from './ops-content-controls.tsx'

export type ServingUri=`cluskit.serving/${'options'|'lookup'|'prepare'|'status'|'preview'|'control'|'finalize'|'requalificationCandidate'|'incidentRecoveryStatus'|'requestIncidentRecoveryRefresh'}`
type Call=<T>(uri:ServingUri|'cluskit.delivery/read'|'cluskit.ui/offerCard',body:object,signal?:AbortSignal)=>Promise<T>
interface Profile {profileId:string;name:string;revision:number;digest:string|null;ready:boolean;missingReasons:string[]}
interface Member {objectRef:string;physicalKey:string;applied:'pending'|'unknown'|'applied'|'failed';observed:'unknown'|'serving'|'offline';verified:boolean;operationId:string|null;unknown?:boolean;observedAt?:number|null}
interface WorkPreview {domainPreviewId:string;domainDigest:string;actionPreview:ActionPreview}
interface Completion {ownerCAS:OwnerActionCAS;expectedGeneration:number;expectedRevision:number;expectedPlanRevision:number;reservationId:string;evidenceRefs:string[];ready:boolean}
interface Status {servingPlanId:string;taskId:string;scopeKind:'node'|'pod';targetRef:string;revision:number;controlRevision:number;generation:number;state:string;reason?:string|null;nhcEvidenceId:string|null;members:Member[];actionPreview?:WorkPreview|null;workPreview?:WorkPreview|null;actionReviewId?:string|null;reservationIds:string[];completion?:Completion|null}
interface IncidentHandoff {incidentHandoffKey:string;incidentId:string;checkedAt:number}
interface Delivery {deliveryId?:string;revision:number;stage:string;acceptanceId?:string}
const labels:Record<string,string>={prepared:'计划已保存',awaiting_nhc:'等待独立健康复检',nhc_pending:'等待独立健康复检',awaiting_approval:'等待预演与批准',ready:'可以预演',activating:'正在执行准入',observing:'观察业务稳定窗口',running:'正在执行与核验',verifying:'独立核验中',stabilizing:'观察业务稳定窗口',ready_to_finalize:'等待确认完成交付',completed:'交付已完成',activated:'交付已完成',review_required:'需要重新核对',cancelled:'已停止新派发',paused:'已暂停',stopped:'已停止新派发',unknown:'原作业待核对',failed:'需要核对失败与责任',blocked:'条件尚未满足',compensating:'正在摘流量补偿'}
const reason=(value:string)=>{
 if(/probe/u.test(value))return '尚缺少已审核的独立业务探针，或业务探针尚未通过。'
 if(/nhc/u.test(value))return '等待本次独立健康复检；健康结果不能代替业务准入。'
 if(/profile|binding|source|schema|credential/u.test(value))return '服务方案或能力来源需要配置、审核或重新核对。'
 if(/coverage|quality|ttl|expir/u.test(value))return '交付覆盖、实测质量或证据有效期需要重新核对。'
 if(/hold|reservation|busy/u.test(value))return '对象仍有占用或未结责任，需要按原作业核对。'
 if(/stale|revision|changed|generation|conflict/u.test(value))return '对象、方案或控制版本已变化，请刷新后重新核对。'
 return '仍有必需条件未满足，请核对当前计划和原始证据。'
}
const progress=(member:Member)=>`执行：${{pending:'尚未执行',unknown:'结果未明',applied:'已有执行回执',failed:'失败'}[member.applied]??'待核对'}；现场：${{unknown:'未知',serving:'已观测准入',offline:'已观测离线'}[member.observed]??'待核对'}；业务验证：${member.verified?'已通过':'尚未通过'}`

/** The existing native ActionCard owns approval. This dialog only prepares,
 * reads and controls the durable serving plan; it never performs a device call. */
export function ServingPlan({open,sessionId,benchmarkTaskId,targetRef,targetName,scopeKind,generation,bindingRevision,call,onClose,onChanged}:{open:boolean;sessionId:string;benchmarkTaskId:string;targetRef:string;targetName:string;scopeKind:'node'|'pod';generation:number;bindingRevision:number|null;call:Call;onClose:()=>void;onChanged:()=>void}){
 const [profiles,setProfiles]=useState<Profile[]>([]),[profile,setProfile]=useState(''),[delivery,setDelivery]=useState<Delivery|null>(null),[plan,setPlan]=useState<Status|null>(null)
 const [handoff,setHandoff]=useState<IncidentHandoff|null>(null),[loadFailed,setLoadFailed]=useState(false)
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[message,setMessage]=useState(''),[attempt,setAttempt]=useState(0)
 const pending=useRef(new OwnerRequest<{uri:ServingUri;body:Record<string,unknown>}>()),lock=useRef(false),alive=useRef(true),status=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
 useEffect(()=>{
  if(!open)return
  const c=new AbortController();setLoading(true);setHandoff(null);setLoadFailed(false)
  void Promise.all([call<{profiles:Profile[]}>('cluskit.serving/options',{},c.signal),call<Delivery>('cluskit.delivery/read',{scopeKind,targetRef,taskId:benchmarkTaskId},c.signal),scopeKind==='node'?call<IncidentHandoff|null>('cluskit.serving/requalificationCandidate',{sessionId,targetRef,benchmarkTaskId,expectedGeneration:generation},c.signal):Promise.resolve(null)]).then(async([options,current,recovery])=>{
   if(c.signal.aborted)return
   setProfiles(options.profiles);setDelivery(current);setHandoff(recovery)
   if(!pending.current.pending)setProfile(value=>options.profiles.some(p=>p.profileId===value)?value:'')
   const found=current.deliveryId?await call<Status|null>('cluskit.serving/lookup',{sessionId,deliveryId:current.deliveryId,targetRef,scopeKind,benchmarkTaskId},c.signal):null
   if(!c.signal.aborted)setPlan(found)
  },error=>{if(!c.signal.aborted){setLoadFailed(true);setMessage(reason(error instanceof Error?error.message:''))}}).catch(error=>{if(!c.signal.aborted){setLoadFailed(true);setMessage(reason(error instanceof Error?error.message:''))}}).finally(()=>{if(!c.signal.aborted)setLoading(false)})
  return()=>c.abort()
 },[open,sessionId,benchmarkTaskId,targetRef,scopeKind,generation,call,attempt])
 const planId=plan?.servingPlanId
 useEffect(()=>{
  if(!open||!planId)return
  let closed=false,timer:ReturnType<typeof setTimeout>|undefined,c:AbortController|undefined
  const read=async()=>{
   c=new AbortController()
   try{const current=await call<Status>('cluskit.serving/status',{sessionId,servingPlanId:planId},c.signal);if(!closed)setPlan(current)}
   catch{if(!closed)setMessage('后台状态暂时无法同步；原作业和预约保持，请刷新核对。')}
   finally{if(!closed)timer=setTimeout(()=>void read(),2500)}
  }
  timer=setTimeout(()=>void read(),2500)
  return()=>{closed=true;c?.abort();clearTimeout(timer)}
 },[open,sessionId,planId,call])
 const selected=profiles.find(p=>p.profileId===profile),frozen=pending.current.pending,disabled=busy||loading||!bindingRevision
 const notify=(text:string)=>{if(alive.current){setMessage(text);queueMicrotask(()=>status.current?.focus())}}
 const showCard=async(current:Status,preview?:WorkPreview)=>{
  const reviewId=preview?.actionPreview.reviewId??current.actionReviewId??(current.workPreview??current.actionPreview)?.actionPreview.reviewId
  if(!reviewId)throw Error('serving_preview_unavailable')
  await call('cluskit.ui/offerCard',{sessionId,action:'cluskit.action.review',taskId:current.taskId,reviewId})
  notify('预演已加入会话，请在原生动作卡片核对对象和参数并完成确认。')
  onClose()
 }
 const submit=async(kind:'prepare'|'preview'|'compensate'|'pause'|'run'|'stop'|'finalize')=>{
  if(lock.current||disabled||loadFailed&&!pending.current.pending)return
  lock.current=true;setBusy(true);setMessage('')
  try{
   let request=pending.current.request
   if(!request){
    if(kind==='prepare'){
     if(!delivery?.deliveryId||delivery.stage!=='accepted'||!selected?.ready)throw Error('serving_profile_unavailable')
     request=pending.current.capture({uri:'cluskit.serving/prepare',body:{sessionId,scopeKind,targetRef,benchmarkTaskId,deliveryId:delivery.deliveryId,deliveryRevision:delivery.revision,profileId:selected.profileId,expectedBindingRevision:bindingRevision!,expectedGeneration:generation,...(handoff?{incidentHandoffKey:handoff.incidentHandoffKey}:{})}})
    }else if(kind==='finalize'){
     if(!plan?.completion?.ready)throw Error('serving_verification_required')
     const completion=plan.completion,owner=completion.ownerCAS
     request=pending.current.capture({uri:'cluskit.serving/finalize',body:{sessionId,servingPlanId:plan.servingPlanId,taskId:owner.taskId,expectedTaskRevision:owner.expectedTaskRevision,expectedControlRevision:owner.expectedControlRevision,expectedBindingRevision:owner.expectedBindingRevision,expectedGeneration:completion.expectedGeneration,expectedRevision:completion.expectedRevision,expectedPlanRevision:completion.expectedPlanRevision}})
    }else{
     if(!plan)throw Error('serving_plan_unavailable')
     const body={sessionId,servingPlanId:plan.servingPlanId,expectedRevision:plan.revision,expectedControlRevision:plan.controlRevision,expectedGeneration:generation}
     request=pending.current.capture(kind==='preview'||kind==='compensate'?{uri:'cluskit.serving/preview',body:{...body,expectedBindingRevision:bindingRevision!,kind:kind==='compensate'?'compensate':'online'}}:{uri:'cluskit.serving/control',body:{...body,intent:kind}})
    }
   }
   const receipt=await call<Status|WorkPreview>(request.uri,{...request.body,requestKey:request.requestKey})
   if(!receipt||typeof receipt!=='object'||request.uri==='cluskit.serving/prepare'&&!('servingPlanId'in receipt)||request.uri==='cluskit.serving/preview'&&!('actionPreview'in receipt))throw Error('serving_receipt_unconfirmed')
   pending.current.clear()
   if(!alive.current)return
   const id='servingPlanId'in receipt?String(receipt.servingPlanId):String(request.body.servingPlanId)
   const current=await call<Status>('cluskit.serving/status',{sessionId,servingPlanId:id})
   if(!alive.current)return
   setPlan(current);onChanged()
   if(request.uri==='cluskit.serving/preview')await showCard(current,receipt as WorkPreview)
   else notify(request.uri==='cluskit.serving/prepare'?'计划已保存，后台将取得本次独立健康复检；尚未批准设备动作。':request.uri==='cluskit.serving/finalize'?'已收到交付核验与预约释放回执，当前状态已重新读取。':'后台已记录控制请求，原作业和预约按真实状态继续核对。')
  }catch(error){
   const code=error instanceof Error?error.message:''
   if(/\b(?:serving_nhc_pending|serving_plan_changed|serving_preview_stale|serving_profile_unavailable|incident_requalification_changed|incident_requalification_conflict|stale_recovery_generation|recovery_quarantine)\b/u.test(code))pending.current.clear()
   notify(reason(code)+(pending.current.pending?' 未确认的原请求已保留，请核对后重试。':''))
  }finally{lock.current=false;if(alive.current)setBusy(false)}
 }
 const preview=plan?.workPreview??plan?.actionPreview
 return <Modal open={open} title="实际服务交付" closeLabel="关闭" className="cluskit-business-modal" contentClassName="cluskit-business-modal-content" onClose={()=>{if(!busy)onClose()}}>
  <div className="cluskit-business-card" aria-busy={busy||loading}>
   <p>{targetName} · {scopeKind==='node'?'单节点':'POD 整组'}</p>
   {plan?<>
    <p>{labels[plan.state]??'计划状态待核对'}</p>
    {plan.reason&&<p>{reason(plan.reason)}</p>}
    <dl className="cluskit-card-facts">{plan.members.map((member,i)=><div key={member.objectRef}><dt>{scopeKind==='node'?targetName:`成员 ${i+1}`}</dt><dd>{progress(member)}{member.unknown&&'；当前复核未明，保留原观测'}</dd></div>)}</dl>
    <OpsDisclosure title="成员与未结责任"><p>当前保留 {plan.reservationIds.length} 项计划预约。停止、断线和作业结束不会直接释放维护责任。</p>{plan.members.map(member=><p key={member.objectRef}>{member.objectRef} · {member.operationId?'已有原操作记录':'尚未提交操作'}</p>)}</OpsDisclosure>
   </>:<>
    {delivery?.stage==='activated'&&<p>现有记录是历史上线回执，尚无本流程的实际业务核验证据。</p>}
    <p>先按已签署交付依据建立计划。后台独立复检完成后，使用原生动作卡片预演并确认；调度准入、现场观测和业务稳定窗口分别核验。</p>
    {handoff&&<p>已找到本次事故的独立复检交接。建立计划时会关联这次事故；这不是上线或关单确认。</p>}
    <DshSelect label="已审核服务方案" value={profile} disabled={disabled||frozen} options={[{value:'',label:'选择服务方案'},...profiles.map(p=>({value:p.profileId,label:p.name+(p.ready?'':'（条件未满足）')}))]} onChange={setProfile}/>
    {!profiles.length&&!loading&&<p>尚未配置服务方案。请先配置 Slurm 准入来源和经过审核的独立业务探针。</p>}
    {selected&&!selected.ready&&<OpsDisclosure title="待满足条件">{selected.missingReasons.map((missing,i)=><p key={i}>{reason(missing)}</p>)}</OpsDisclosure>}
   </>}
   <p ref={status} role="status" tabIndex={-1}>{message||(loading?'正在读取交付依据与服务方案…':'健康复检通过不代表业务已恢复。未明操作先按原作业核对。')}</p>
   <footer>
    <Button type="button" variant="outline" data-modal-autofocus disabled={busy} onClick={onClose}>关闭</Button>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>setAttempt(n=>n+1)}>刷新现状</Button>
    {frozen?<Button type="button" variant="primary" disabled={disabled} onClick={()=>void submit('prepare')}>核对并重试原请求</Button>:plan?<>
     {plan.completion?.ready&&<Button type="button" variant="primary" disabled={disabled} onClick={()=>void submit('finalize')}>确认完成交付</Button>}
     <Button type="button" variant="primary" disabled={disabled} onClick={()=>void submit('preview')}>生成准入预演</Button>
     {preview&&<Button type="button" variant="outline" disabled={disabled} onClick={()=>void showCard(plan).catch(error=>notify(reason(error instanceof Error?error.message:'')))}>在会话中查看预演</Button>}
     <Button type="button" variant="outline" disabled={disabled} onClick={()=>void submit('pause')}>暂停新派发</Button>
     <Button type="button" variant="outline" disabled={disabled} onClick={()=>void submit('run')}>继续推进</Button>
     <ConfirmAction type="button" variant="outline" disabled={disabled} confirmation={{title:'停止新派发',description:'原作业继续按原键核对，保留真实服务观测与未结维护责任。',confirmLabel:'停止新派发',key:JSON.stringify([plan.servingPlanId,plan.revision,plan.controlRevision,generation])}} onConfirm={()=>void submit('stop')}>停止新派发</ConfirmAction>
     {plan.members.some(member=>member.applied==='applied'||member.observed==='serving')&&<Button type="button" variant="outline" disabled={disabled} onClick={()=>void submit('compensate')}>生成摘流量补偿预演</Button>}
    </>:<Button type="button" variant="primary" disabled={disabled||loadFailed||!selected?.ready||delivery?.stage!=='accepted'} onClick={()=>void submit('prepare')}>{handoff?'关联事故并建立交付计划':'建立实际交付计划'}</Button>}
   </footer>
  </div>
 </Modal>
}
