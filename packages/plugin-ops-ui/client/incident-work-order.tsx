import {useLayoutEffect,useRef,useState} from 'react'
import {Button,Input} from '@deepseek-ai/dsh-client-ui-primitives'
import type {CluskitOps} from '@cluskit/plugin-cluskit-ops'
import type {DockBase} from './dock-pages.tsx'
import type {IncidentDetail} from './incident-investigation.tsx'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction} from './ops-content-controls.tsx'
import {assistantOnly} from './model.ts'

type Service=CluskitOps['manualRepair']
type Query=Parameters<Service['options']>[0]
type Options=ReturnType<Service['options']>
type Preview=ReturnType<Service['preview']>
type Receipt=ReturnType<Service['status']>
type Pending={requestKey:string;reportKey?:string;waitId?:string}
type Props={b:DockBase;snapshot:IncidentDetail;query:Query;controlRevision:number;refresh:()=>void}
const id=(value:unknown):value is string=>typeof value==='string'&&/^[\w.:/@+-]{1,250}$/u.test(value)
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)

// These hints can only select the read-only lookup, never authorize a write.
// Keep just the opaque keys, not the ticket text, plan or a confirmation.
const unresolved=new Map<string,Pending>()
function remember(key:string,hint:Pending|null){
 if(hint)unresolved.set(key,hint);else unresolved.delete(key)
 try{if(hint)sessionStorage.setItem(key,JSON.stringify(hint));else sessionStorage.removeItem(key)}catch{/* In-memory fallback for an unavailable tab store. */}
}
function recalled(key:string){
 const current=unresolved.get(key)
 if(current)return current
 try{
  const value=JSON.parse(sessionStorage.getItem(key)??'null') as Pending|null
  if(value&&id(value.requestKey)&&((value.reportKey===undefined&&value.waitId===undefined)||(id(value.reportKey)&&id(value.waitId))))return value
 }catch{/* No usable lookup hint. */}
 return null
}
export function matchesWorkOrderReceipt(receipt:Receipt|null,ref:Pending,{taskId,incidentId}:Pick<Query,'taskId'|'incidentId'>){
 return !!receipt&&receipt.requestKey===ref.requestKey&&receipt.incidentId===incidentId&&receipt.taskId===taskId&&receipt.restoreService===false&&
  !!receipt.ticketRef&&!!receipt.physicalKey&&typeof receipt.stage==='string'&&
  (ref.reportKey===undefined||receipt.reportKey===ref.reportKey&&receipt.waitId===ref.waitId)
}
function current({b,snapshot,query:q,controlRevision}:Props){
 const s=b.assistantStore?.snapshot(),d=s?.data,t=d?.items?.find(item=>item.id===q.taskId)
 return !!s&&s.phase==='ready'&&assistantOnly(s)&&s.current===q.sessionId&&b.target.sessionId===q.sessionId&&b.target.taskId===q.taskId&&
  !!d&&d.bindingRevision===q.expectedBindingRevision&&d.recovery.generation===q.expectedGeneration&&!d.recovery.quarantined&&
  !!t&&t.controlIntent==='run'&&t.controlRevision===controlRevision&&['active','waiting_user'].includes(t.status)&&
  snapshot.taskId===q.taskId&&snapshot.incidentId===q.incidentId&&snapshot.revision===q.expectedRevision&&!snapshot.manualRepair?.historyOnly&&
  !snapshot.readOnly&&!b.quarantined&&!b.synchronizing&&b.visible&&!b.signal.aborted
}
export function IncidentWorkOrder(props:Props){
 if(!current(props))return null
 const {query:q,snapshot:s}=props
 const key='cluskit:manual-repair:'+JSON.stringify([q.sessionId,q.expectedBindingRevision,q.expectedGeneration,q.taskId,q.incidentId])
 const repair=s.manualRepair
 if(!recalled(key)&&!((!repair?.blocked&&s.stepNo===3&&s.status==='maintenance')||
   (repair?.held&&repair.blocked&&['unhealthy','waiting_ticket'].includes(repair.stage))))return null
 return <Order key={JSON.stringify([key,s.revision,s.stepNo,s.confirmedHypothesisId,props.controlRevision,repair])} {...props} storageKey={key}/>
}

function Order(props:Props&{storageKey:string}){
 const {b,snapshot,query,refresh,storageKey}=props
 const {taskId,...base}=query,{sessionId,incidentId}=base,order=snapshot.manualRepair
 const [options,setOptions]=useState<Options|null>(null),[ticket,setTicket]=useState(''),[source,setSource]=useState('')
 const [replacement,setReplacement]=useState(''),[review,setReview]=useState<Preview|null>(null)
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState(()=>recalled(storageKey))
 const active=useRef<AbortController|null>(null),locked=useRef(false)
 useLayoutEffect(()=>{
  const abort=new AbortController(),signal=AbortSignal.any([abort.signal,b.signal])
  active.current=abort
  if(!recalled(storageKey))void b.call<Options>('cluskit.incident/manualRepairOptions',query,signal).then(value=>{
   if(signal.aborted)return
   if(!value||value.targetRef!==snapshot.targetRef||!value.physicalKey||!Array.isArray(value.profiles)||
      (value.report?(!order?.held||value.report.ticketRef!==order.ticketRef||value.report.physicalKey!==order.physicalKey||
       value.physicalKey!==order.physicalKey||!id(value.report.waitId)||!id(value.report.requestKey)||value.profiles.length>0):order?.blocked)){
    setMessage('工单条件已变化，请刷新记录。');return
   }
   setOptions(value)
  },()=>{if(!signal.aborted)setMessage('当前无法核对工单条件，请刷新记录。')})
  return ()=>{abort.abort();active.current=null}
 },[storageKey,b.call,b.signal])
 const sourcePin=options?.profiles.find(p=>p.profileId===source)
 const ticketRef=ticket.trim(),report=options?.report
 const profileName=sourcePin?sourcePin.name+' · v'+sourcePin.revision:''
 const scope={...base,ticketRef,profileId:source}
 const submit=async(kind:'preview'|'begin'|'report'|'lookup')=>{
  const ctl=active.current
  if(!ctl||ctl.signal.aborted||locked.current||!current(props))return
  const signal=AbortSignal.any([ctl.signal,b.signal])
  const prior=recalled(storageKey)
  if(kind!=='lookup'&&prior){setPending(prior);return}
  locked.current=true;setBusy(true);setMessage('')
  try{
   if(kind==='preview'||kind==='begin'){
    if(!options||!id(ticketRef)||!sourcePin||!digest(sourcePin.readDigest))return
    if(kind==='preview')setReview(null)
    const v=await b.call<Preview>('cluskit.incident/previewManualRepair',scope,signal)
    if(signal.aborted||!current(props))return
    if(v?.deviceWrite!==false||v.restoreService!==false||v.action!=='observe_drain_then_wait'||!digest(v.previewDigest)||
      !v.plan||!Object.entries(scope).every(([k,value])=>v.plan[k as keyof Preview['plan']]===value)||
      v.plan.readDigest!==sourcePin.readDigest||v.plan.physicalKey!==options.physicalKey||v.plan.targetRef!==snapshot.targetRef||
      v.plan.taskId!==taskId||v.plan.hypothesisId!==snapshot.confirmedHypothesisId||
      v.plan.assistantId!==b.assistantStore?.snapshot().data?.assistantId)throw Error('preview_changed')
    if(kind==='preview'){setReview(v);return}
    if(v.previewDigest!==review?.previewDigest||recalled(storageKey))throw Error('preview_changed')
   }
   let ref:Pending,receipt:Receipt
   if(kind==='lookup'){
    if(!prior)return
    ref=prior
    receipt=await b.call('cluskit.incident/manualRepairStatus',{sessionId,incidentId,requestKey:ref.requestKey},signal)
   }else if(kind==='begin'){
    if(!sourcePin||!review||!id(ticketRef)||review.plan.ticketRef!==ticketRef||review.plan.profileId!==source)return
    ref={requestKey:crypto.randomUUID()}
    remember(storageKey,ref)
    receipt=await b.call('cluskit.incident/beginManualRepair',{...scope,confirmed:true,previewDigest:review.previewDigest,requestKey:ref.requestKey},signal)
   }else{
    if(!report||!['yes','no'].includes(replacement))return
    // Check again immediately after confirmation. The server repeats these
    // checks in the write transaction; this last read never grants authority.
    const now=await b.call<Options>('cluskit.incident/manualRepairOptions',query,signal)
    if(signal.aborted||!current(props))return
    if(now?.report?.requestKey!==report.requestKey||now.report.waitId!==report.waitId||now.report.ticketRef!==report.ticketRef||
     now.targetRef!==snapshot.targetRef||now.physicalKey!==report.physicalKey||now.report.physicalKey!==report.physicalKey||
     recalled(storageKey))throw Error('report_changed')
    ref={requestKey:report.requestKey,reportKey:crypto.randomUUID(),waitId:report.waitId}
    remember(storageKey,ref)
    receipt=await b.call('cluskit.incident/reportManualRepair',{...base,confirmed:true,waitId:report.waitId,ticketRef:report.ticketRef,
     partsReplaced:replacement==='yes',requestKey:ref.reportKey},signal)
   }
   if(signal.aborted||!current(props))return
   if(!matchesWorkOrderReceipt(receipt,ref,query)||
    (kind!=='lookup'&&(receipt.physicalKey!==options?.physicalKey||receipt.ticketRef!==(report?.ticketRef??ticketRef)))||
    (kind==='report'&&receipt.partsReplaced!==(replacement==='yes')))throw Error('receipt_unconfirmed')
   remember(storageKey,null);setPending(null);setReview(null);refresh()
  }catch{
   if(signal.aborted)return
   const held=recalled(storageKey)
   setReview(null);setPending(held)
   setMessage(held?'尚未确认工单状态，不会重复提交。':'未能核对原计划，请刷新后重新预演。')
  }finally{if(!signal.aborted){locked.current=false;setBusy(false)}}
 }
 if(pending)return <>
  <p role="status">{message||'工单状态尚未确认，不会重复提交。'}</p>
  <Button variant="outline" size="sm" disabled={busy} onClick={()=>{void submit('lookup')}}>查询工单状态</Button>
 </>
 return <>
  {message&&<p role="status">{message}</p>}
  {report?<><small>仅记录人工回报。仍须核对维修后的设备身份并独立复检，不会恢复服务。</small>
   <DshSelect label="现场换件情况" value={replacement} pending={busy} onChange={setReplacement}
    options={[{value:'',label:'请选择换件情况'},{value:'no',label:'未更换部件'},{value:'yes',label:'已更换部件'}]}/>
   <ConfirmAction size="sm" variant="outline" disabled={busy||!replacement} onConfirm={()=>{void submit('report')}}
    confirmation={{key:JSON.stringify([query,report,replacement]),title:'确认维修回报',confirmLabel:'确认提交回报',
     description:report.ticketRef+' · '+report.physicalKey+'：'+(replacement==='yes'?'已更换部件，相关旧资格需重新核验。':'未更换部件。')+'仅记录回报，不代表复检通过。'}}>提交维修回报</ConfirmAction>
  </>:options&&options.profiles.length>0?<>
   <label>现场工单号<Input maxLength={250} value={ticket} readOnly={busy} onChange={e=>{setTicket(e.currentTarget.value);setReview(null);setMessage('')}}/></label>
   <DshSelect label="已审核调度观测源" value={source} pending={busy} onChange={v=>{setSource(v);setReview(null);setMessage('')}}
    options={[{value:'',label:'选择调度观测源'},...options.profiles.map(p=>({value:p.profileId,label:p.name+' · v'+p.revision}))]}/>
   {ticketRef&&!id(ticketRef)&&<small>工单号可含字母、数字和 . : / @ + - _。</small>}
   {review?<><small>节点 {review.plan.targetRef} · {review.plan.physicalKey} · {profileName}。只读核对排空状态，尚未排空或结果不明时不建立维修预约。</small>
    <ConfirmAction size="sm" variant="outline" disabled={busy} onConfirm={()=>{void submit('begin')}}
     confirmation={{key:JSON.stringify([query,review.previewDigest]),title:'确认登记维修工单',confirmLabel:'确认登记工单',
      description:ticketRef+' · '+review.plan.physicalKey+' · '+profileName+'。仅核对排空状态，确认已排空后保留预约等待回报。不会主动排空或维修。'}}>登记维修工单</ConfirmAction>
   </>:<Button size="sm" variant="outline" disabled={busy||!id(ticketRef)||!sourcePin} onClick={()=>{void submit('preview')}}>预演工单登记</Button>}
  </>:options&&!order?.blocked?<small>暂无已审核的调度观测源，不能登记维修工单。</small>:null}
 </>
}
