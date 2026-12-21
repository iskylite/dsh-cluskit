import {useEffect,useId,useRef,useState,useSyncExternalStore} from 'react'
import {Button,Checkbox,Input,Modal,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {ActionAuthorityState,ActionJson,ActionPreview,ActionReviewView} from '@cluskit/plugin-ops-store'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {assistantOnly,type AssistantStore} from './model.ts'
import {ActionTaskRequests,actionCancelRequest,actionTaskCas,actionPlanRevision,actionWorkMandates,actionBenchmarkReview,actionReviewCardRequest,actionWorkScopeText,actionReservationEvidence,actionTaskError,type ActionTaskCall,type ActionTaskMethod} from './action-task-model.ts'
import {emitUiInvalidation,subscribeUiInvalidation} from './ui-invalidation.ts'
import './biz-cards.css'

const object=(value:ActionJson):Record<string,ActionJson>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value:{}
const string=(value:ActionJson|undefined)=>typeof value==='string'?value:''
const texts=(value:ActionJson|undefined)=>Array.isArray(value)?value.filter((part):part is string=>typeof part==='string'):[]
const toggle=(values:string[],value:string)=>values.includes(value)?values.filter(item=>item!==value):[...values,value]
const states:Record<string,string>={awaiting_review:'待预演与批准',stopped:'任务已停止',approve:'已批准',reject:'已拒绝',withdrawn:'批准已撤回',expired:'预演已过期'}
type Form={kind:'scope'}|{kind:'revoke';workMandateId:string}|{kind:'withdraw';reviewId:string}|{kind:'release';reservationId:string;evidenceRefs:string[]}|{kind:'cancel';operationId:string}|{kind:'handoff';reservationId:string}

function ScopeForm({state,sessionId,taskId,form,requests,call,onClose,onSaved,onRecheck}:{state:ActionAuthorityState;sessionId:string;taskId:string;form:Form;requests:ActionTaskRequests;call:ActionTaskCall;onClose:()=>void;onSaved:(message?:string)=>void;onRecheck:()=>void}){
 // This is the snapshot the owner opened. Background polling must not replace
 // its quote, scope or CAS while the form is being reviewed or retried.
 const [reviewed]=useState(()=>structuredClone(state)),id=useId()
 const [ownerInput,setOwnerInput]=useState(''),[objects,setObjects]=useState<string[]>([]),[actions,setActions]=useState<string[]>([]),[materials,setMaterials]=useState<string[]>([])
 const [reason,setReason]=useState(form.kind==='handoff'?'本人接续未完成计划的后续验证与核对责任。':'用户在任务详情确认'+(form.kind==='revoke'?'撤销授权范围。':form.kind==='withdraw'?'撤回本次批准。':'释放已验证资源。'))
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),request=useRef<Record<string,unknown>|undefined>(undefined),locked=useRef(false),status=useRef<HTMLParagraphElement>(null),alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const title=form.kind==='scope'?'确认操作范围':form.kind==='revoke'?'撤销授权范围':form.kind==='withdraw'?'撤回本次批准':form.kind==='cancel'?'确认取消作业':form.kind==='handoff'?'接续后续并释放':'释放已验证资源'
 const submitLabel=form.kind==='cancel'?'确认取消作业':title
 const input=reviewed.eligibleOwnerInputs.find(item=>item.inputId===ownerInput)
 const choices=reviewed.objects.filter(item=>item.kind==='node'&&['debugging','pending_delivery'].includes(item.lifecycle_state))
 const capabilities=[...new Set(reviewed.bindings.filter(item=>item.enabled&&item.definition.effect!=='read').map(item=>item.definition.action))]
 const materialChoices=[...new Set(reviewed.workMandates.flatMap(item=>item.scope.materialIds))]
 const validMessage=(message:string)=>{setMessage(message);queueMicrotask(()=>status.current?.focus())}
 const submit=async()=>{
  if(locked.current)return
  if(form.kind==='scope'&&(!input||!objects.length||!actions.length)){validMessage('请选择原委托、目标对象和允许的动作。');return}
  if(form.kind==='scope'&&Math.max(objects.length,actions.length,materials.length)>16){validMessage('每次最多选择 16 个对象、动作和材料。');return}
  if(['revoke','withdraw','handoff'].includes(form.kind)&&!reason.trim()){validMessage(form.kind==='handoff'?'请填写接续原因。':'请填写撤销原因。');return}
  let method:ActionTaskMethod
  try{
   method=form.kind==='scope'?'adoptActionWork':form.kind==='revoke'?'revokeActionWork':form.kind==='withdraw'?'withdrawActionApproval':form.kind==='cancel'?'cancelAction':form.kind==='handoff'?'handoffActionReservation':'releaseActionReservation'
   if(!request.current){const cas=actionTaskCas(reviewed,sessionId,taskId)
    if(form.kind==='cancel')request.current=actionCancelRequest(requests,cas,form.operationId)
    else{const body=form.kind==='scope'?{ownerInputId:input!.inputId,quote:input!.quote,span:input!.span,scope:{objectRefs:[...objects].sort(),actionKinds:[...actions].sort(),materialIds:[...materials].sort()}}
     :form.kind==='revoke'?{workMandateId:form.workMandateId,reason}
      :form.kind==='withdraw'?{reviewId:form.reviewId,reason}:form.kind==='handoff'?{reservationId:form.reservationId,reason,acceptUnfinishedResponsibility:true}:{reservationId:form.reservationId,evidenceRefs:form.evidenceRefs}
    request.current=requests.prepare(JSON.stringify([method,body]),method,{...cas,...body})
    }
   }
  }catch(error){validMessage(actionTaskError(error));return}
  locked.current=true;setBusy(true);setMessage('')
  try{
   const receipt=await call<{cancelSupported?:boolean;decision?:string;released?:boolean;handoff?:boolean}>(method,request.current)
   if(!alive.current)return
   if(form.kind==='cancel'){
    if(receipt.cancelSupported===false){validMessage('当前适配器未接入取消请求，仍按原作业核对。');onSaved();return}
    if(receipt.cancelSupported!==true)throw Error('action_cancel_receipt_invalid')
    if(receipt.decision!=='approved')throw Error('action_cancel_receipt_invalid')
   }
   if(form.kind==='handoff'&&(receipt.released!==true||receipt.handoff!==true))throw Error('action_handoff_receipt_invalid')
   onSaved(form.kind==='cancel'?'取消请求已保存，仍按原作业查证退出。':form.kind==='handoff'?'已完成交接并释放资源。':undefined);onClose()
  }
  catch(error){if(alive.current){validMessage(actionTaskError(error));onSaved()}}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 return <Modal open title={title} closeLabel="关闭" {...(['cancel','handoff'].includes(form.kind)?{tone:'warning' as const}:{})} onClose={()=>{if(!busy)onClose()}}>
  <form className="cluskit-business-card" method="post" aria-label={title} aria-busy={busy} onSubmit={event=>{event.preventDefault();void submit()}}>
   {form.kind==='scope'?<>
    <p>这次确认会将所选范围写入任务合同。每个设备动作仍需单独预演与批准。</p>
    <p><DshSelect label="委托原文" value={ownerInput} options={[{value:'',label:'选择本人委托'},...reviewed.eligibleOwnerInputs.map(item=>({value:item.inputId,label:item.quote.slice(0,100)}))]} disabled={busy||request.current!==undefined} align="start" onChange={setOwnerInput}/></p>
    {input&&<blockquote aria-label="纳入合同的原文">{input.quote}</blockquote>}
    <fieldset disabled={busy||request.current!==undefined}><legend>目标对象</legend>
     {choices.length?choices.map(item=><p key={item.object_ref}><Checkbox checked={objects.includes(item.object_ref)} label={item.display_name} onChange={()=>setObjects(values=>toggle(values,item.object_ref))}/></p>):<p>没有可供本次动作使用的调试或待交付节点。</p>}
    </fieldset>
    <fieldset disabled={busy||request.current!==undefined}><legend>允许的动作</legend>
     {capabilities.length?capabilities.map(action=><p key={action}><Checkbox checked={actions.includes(action)} label={action} onChange={()=>setActions(values=>toggle(values,action))}/></p>):<p>请先在 MCP 设置中审核动作语义。</p>}
    </fieldset>
    {materialChoices.length>0&&<fieldset disabled={busy||request.current!==undefined}><legend>合同材料</legend>{materialChoices.map((material,index)=><p key={material}><Checkbox checked={materials.includes(material)} label={'已有合同材料 '+(index+1)} onChange={()=>setMaterials(values=>toggle(values,material))}/></p>)}</fieldset>}
   </>:form.kind==='release'?<p>仅按已有验证记录申请释放。未查证退出、计划验证未完成或仍有用量时，资源会继续保留。</p>:form.kind==='cancel'?<p>确认后自动暂停任务并请求取消远端原作业；仍须后台按原作业查证真实退出后才释放占用，失联会继续保锁。</p>:<>
    <p>{form.kind==='revoke'?'撤销后不会启动新的设备动作；已经发生的操作仍需查证和收敛。':form.kind==='handoff'?'你将接续未完成的计划验证、恢复与后续核对责任。全部已承诺作业查证退出后才释放资源；这不会把计划标为验收成功。':'撤回后不会启动尚未发送的动作；在途操作仍按原键核对。'}</p>
    <p><label htmlFor={id+'-reason'}>{form.kind==='handoff'?'接续原因':'撤销原因'}</label><Input id={id+'-reason'} name="reason" value={reason} required maxLength={2048} readOnly={busy||request.current!==undefined} onChange={event=>setReason(event.target.value)}/></p>
   </>}
   {message&&<p ref={status} tabIndex={-1} role="status">{message}</p>}
   <footer>{message&&<Button type="button" variant="ghost" disabled={busy} onClick={onRecheck}>重新核对</Button>}<Button type="button" variant="outline" data-modal-autofocus disabled={busy} onClick={onClose}>{form.kind==='cancel'?'返回':'取消'}</Button><Button type="submit" variant="primary" disabled={busy}>{busy?'正在提交…':submitLabel}</Button></footer>
  </form>
 </Modal>
}

/** Business-specific owner actions only. Layout and controls remain the native
 * Harness primitives; approvals are offered through the native ActionCard. */
export function ActionTaskPanel({sessionId,taskId,store,call,scopeRequested,scopeHint,confirmationSource}:{scopeRequested?:boolean;scopeHint?:string;confirmationSource?:string;sessionId:string;taskId:string;store:AssistantStore;call:ActionTaskCall}){
 const scope=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const [state,setState]=useState<ActionAuthorityState|null>(null),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[form,setForm]=useState<Form|null>(null)
 const requests=useRef(new ActionTaskRequests()),locked=useRef(false),alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const current=assistantOnly(scope)&&scope.current===sessionId
 const refresh=()=>{setAttempt(value=>value+1);store.refresh()}
 useEffect(()=>{
  if(!current)return
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined
  const load=async()=>{
   try{const value=await call<ActionAuthorityState>('assistantActions',{sessionId,taskId,limit:50},controller.signal);if(!controller.signal.aborted){setState(value);setFailed(false)}}
   catch{if(!controller.signal.aborted)setFailed(true)}
   finally{if(!controller.signal.aborted)timer=setTimeout(()=>void load(),2500)}
  }
  void load();return ()=>{controller.abort();if(timer!==undefined)clearTimeout(timer)}
 },[sessionId,taskId,call,current,attempt])
 useEffect(()=>subscribeUiInvalidation(()=>setAttempt(value=>value+1),{sessionId,taskId,domains:['general','benchmark','delivery','configuration','incident','all']}),[sessionId,taskId])
 if(!current)return null
 if(!state)return failed?<p role="status">动作记录暂时无法读取。<Button type="button" variant="ghost" size="sm" onClick={refresh}>重试</Button></p>:<p role="status">正在读取动作记录…</p>
 const disabled=busy||scope.phase!=='ready'||scope.data?.recovery.quarantined===true||failed
 const task=state.tasks.find(item=>item.id===taskId),terminal=!task||['completed','cancelled'].includes(String(task.status))||task.control_intent==='stop'
 const benchmark=task?.task_kind==='benchmark'
 const pausedOrStopped=task?.control_intent==='pause'||task?.control_intent==='stop'
 const canHandoff=pausedOrStopped||!!task&&['completed','cancelled'].includes(String(task.status))
 const showCard=async(reviewId:string)=>{
  const review=state.reviews.find(item=>item.reviewId===reviewId)??{reviewId,taskId,proposals:[]}
  await call('offerCard',actionReviewCardRequest(state,sessionId,taskId,review))
 }
 const operation=async(intent:string,method:ActionTaskMethod,body:Record<string,unknown>,after?:(receipt:unknown)=>Promise<void>)=>{
  if(locked.current||disabled)return
  locked.current=true;setBusy(true);setMessage('')
  try{
   const receipt=await call(method,requests.current.prepare(intent,method,body))
   if(alive.current){setMessage('已保存。');emitUiInvalidation({domains:['general','benchmark','delivery'],sessionId,taskId});refresh()}
   if(after&&alive.current)try{await after(receipt)}catch{if(alive.current)setMessage('预演已保存，卡片尚未出示。可在原记录中再次出示。')}
  }catch(error){if(alive.current){setMessage(actionTaskError(error));refresh()}}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 const preview=(review:ActionReviewView)=>{
  if(actionBenchmarkReview(state,taskId,review)){offer(review.reviewId);return}
  const proposal=review.proposals[0];if(!proposal)return
  try{
   const body={...actionTaskCas(state,sessionId,taskId),proposalId:proposal.proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:actionPlanRevision(state,taskId)}
   void operation('preview:'+review.reviewId+':'+(review.preview?.previewDigest??'new'),'previewAction',body,receipt=>showCard((receipt as ActionPreview).reviewId))
  }catch(error){setMessage(actionTaskError(error))}
 }
 const offer=(reviewId:string)=>{if(locked.current||disabled)return;locked.current=true;setBusy(true);setMessage('')
  void showCard(reviewId).then(()=>{if(alive.current)setMessage('预演卡片已加入会话。')},error=>{if(alive.current)setMessage(actionTaskError(error))}).finally(()=>{locked.current=false;if(alive.current)setBusy(false)})}
 const names=new Map(state.objects.map(item=>[item.object_ref,item.display_name]))
 const {current:work,history:workHistory}=actionWorkMandates(state,taskId)
 const hasWriteBindings=!terminal&&state.bindings.some(item=>item.enabled&&item.definition.effect!=='read')
 const showScope=scopeRequested||hasWriteBindings||!!work||workHistory.length>0||state.reviews.length>0||benchmark
 if(!showScope&&!state.operations.length&&!state.reservations.length)return null
 return <section aria-label="任务动作" data-testid="cluskit-action-task">
   {showScope&&<section className="cluskit-card-frame"><div className="cluskit-business-card">
    <header><h3>授权范围</h3></header>
    {work?.scope?.actionKinds?.length?<>
     <p>{actionWorkScopeText(work.quote,benchmark)}</p><p>{(work.scope.objectRefs??[]).map(ref=>names.get(ref)??ref).join('、')} · {work.scope.actionKinds.join('、')}</p>
     {work.revoked?<Tag tone="neutral">已撤销</Tag>:<Button type="button" size="sm" variant="ghost" disabled={disabled||terminal} onClick={()=>setForm({kind:'revoke',workMandateId:work.workMandateId})}>撤销授权范围</Button>}
    </>:<p>{benchmark?(state.reviews.length>0?'请从基准预演卡片确认本次范围。':`${scopeHint?`目标范围：${scopeHint} · `:''}${confirmationSource??'已通过对话确认执行（V2 即席基准）'}`):'尚未确认设备动作范围。'}</p>}
    {workHistory.length>0&&<OpsDisclosure title="范围历史">{workHistory.map(item=><div key={item.workMandateId}><p>{actionWorkScopeText(item.quote,benchmark)}</p>{(item.scope?.actionKinds?.length??0)>0&&<p>{(item.scope?.objectRefs??[]).map(ref=>names.get(ref)??ref).join('、')} · {(item.scope?.actionKinds??[]).join('、')}</p>}{item.revoked&&<Tag tone="neutral">已撤销</Tag>}</div>)}</OpsDisclosure>}
    {!benchmark&&!terminal&&<footer><Button type="button" variant="outline" size="sm" disabled={disabled||terminal} onClick={()=>setForm({kind:'scope'})}>确认操作范围</Button></footer>}
   </div></section>}
   {state.reviews.map(review=><section className="cluskit-card-frame" key={review.reviewId}><div className="cluskit-business-card">
    <header><h3>动作计划</h3><Tag tone="neutral">{states[review.state]??review.state}</Tag></header>
    <ol>{review.proposals.map(proposal=>{const body=object(proposal.body);return <li key={proposal.proposalId}><strong>{string(body.action)}</strong><p>{texts(body.targets).map(ref=>names.get(ref)??ref).join('、')}</p>{texts(body.dependsOn).length>0&&<p>在前置步骤完成后执行：{texts(body.dependsOn).join('、')}</p>}</li>})}</ol>
    {review.preview&&review.state!=='stopped'&&<p>已冻结整组 {review.preview.actions?.length??0} 个动作。预演有效期至 {new Date(review.preview.expiresAt).toLocaleString()}。</p>}
   <footer>
    {actionBenchmarkReview(state,taskId,review)?<Button type="button" variant="primary" size="sm" disabled={disabled} onClick={()=>offer(review.reviewId)}>在会话中查看基准预演</Button>:<>
     {!terminal&&<Button type="button" variant="outline" size="sm" disabled={disabled} onClick={()=>preview(review)}>{review.preview?'重新生成动作预演':'生成动作预演'}</Button>}
     {review.preview&&review.state!=='stopped'&&<Button type="button" variant="primary" size="sm" disabled={disabled} onClick={()=>offer(review.reviewId)}>在会话中查看预演</Button>}
    </>}
    {review.state==='approve'&&<Button type="button" variant="ghost" size="sm" disabled={disabled||terminal} onClick={()=>setForm({kind:'withdraw',reviewId:review.reviewId})}>撤回本次批准</Button>}
   </footer>
  </div></section>)}
  {state.operations.map(item=><section className="cluskit-card-frame" key={item.operationId}><div className="cluskit-business-card">
   <header><h3>{item.frozen.binding.action}</h3><Tag tone={item.evidenceRefs.length?'success':'neutral'}>{item.evidenceRefs.length?'已查证退出':({accepted:'请求已受理',running:'操作进行中',unknown:'操作待核对',completed:'结果待查证',failed:'未能处理待查证',cancelled:'取消待查证'} as Record<string,string>)[item.state]??'操作待核对'}</Tag></header>
   <p>{item.frozen.targetSnapshot.targets.map(target=>names.get(target.objectRef)??target.objectRef).join('、')}</p>
   <p>{item.evidenceRefs.length?'操作退出已有独立证据；计划验证与资源释放分别核对。':'未查证退出前，保留原操作键与资源占用，不重新发送。'}</p>
   {item.frozen.binding.capabilities.cancel.supported&&item.remoteJobId&&!item.evidenceRefs.length&&!['completed','failed'].includes(item.state)&&<>
    <footer><Button type="button" variant="outline" size="sm" disabled={disabled} onClick={()=>setForm({kind:'cancel',operationId:item.operationId})}>取消作业</Button></footer>
   </>}
   <OpsDisclosure title="审计详情"><dl className="cluskit-card-facts"><div><dt>操作</dt><dd>{item.operationId}</dd></div><div><dt>提供方原键</dt><dd>{item.requestKey}</dd></div></dl></OpsDisclosure>
  </div></section>)}
  {state.reservations.map(item=>{const evidenceRefs=actionReservationEvidence(item);return <section className="cluskit-card-frame" key={item.reservationId}><div className="cluskit-business-card">
   <header><h3>计划资源</h3><Tag tone={item.released?'success':'quiet'}>{item.released?'已释放':'仍保留'}</Tag></header>
   {!item.released&&<p>{evidenceRefs.length?'计划验证依据已核对，可申请释放这组资源。':'操作退出不等于计划验证完成。验证通过后，才可释放这组资源。'}</p>}
   {!item.released&&<footer><Button type="button" variant="outline" size="sm" disabled={disabled||!evidenceRefs.length} onClick={()=>setForm({kind:'release',reservationId:item.reservationId,evidenceRefs})}>释放已验证资源</Button>
    {canHandoff&&<Button type="button" variant="outline" size="sm" disabled={disabled} onClick={()=>setForm({kind:'handoff',reservationId:item.reservationId})}>接续后续并释放</Button>}
   </footer>}
  </div></section>})}
  {message&&<p role="status">{message}<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>{requests.current.reset();setMessage('已读取最新记录。请核对后再次提交。');refresh()}}>重新核对</Button></p>}
  {failed&&<p role="status">动作记录未能同步，正在展示上次读到的版本。</p>}
  {form&&<ScopeForm state={state} sessionId={sessionId} taskId={taskId} form={form} requests={requests.current} call={call} onClose={()=>setForm(null)} onSaved={notice=>{if(notice)setMessage(notice);refresh()}} onRecheck={()=>{requests.current.reset();setForm(null);setMessage('已重新读取任务记录。请核对当前授权范围后再提交。');refresh()}}/>}
 </section>
}
