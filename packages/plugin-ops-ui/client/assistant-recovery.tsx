import {UserDeliveryBadge,UserQuoteAnchor} from './assistant-bubbles.tsx'
import {createContext,useContext,type ReactNode,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react'
import {Button,Checkbox,IconRefreshOutlineRegular,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantOnly,taskLabel,type AssistantStore} from './model.ts'
import {taskStatusZh} from './plain-labels.ts'
import {reviewScope} from './card-review.ts'
import type {ReplyPhase} from './assistant-live.ts'
import {CursorPagination} from './table-pagination.tsx'
import './biz-cards.css'
import './dock.css'

export type AssistantRecoveryCall=<T>(method:'admitAssistant'|'retryAssistant'|'assistantTimeline'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt',request:object,signal?:AbortSignal)=>Promise<T>
export interface UnresolvedRouterAttempt {attemptId:string;batchId:string}
const modelNotice='当前未配置可用模型或仅启用规则。消息已保存，设置模型后请选中消息重试。暂停等按钮仍可用。'
const deliveryNotice='回复已保存，重新打开助手可补显示，无需重复提交。'
interface RetryItem {inputId:string;version:string;text:string;blocked:boolean}
const deferredLabels={
 wire:'模型未就绪或配置有误，无法发送（原文已保存）。请核对模型策略后重试。',
 unverified:'发送中断，无法确认模型是否收到请求（原文已保存）。为避免重复发送，请核对后再重试。',
 timeout:'等待模型回复超时，原文已保存',
 truncated:'模型回复达到长度上限被截断，原文已保存',
 incomplete:'未获得完整回复，原文已保存',
 unavailable:'未能处理，原文已保存。',
 budget:'内容或附件超出当前模型长度上限，原文已保存。请精简或拆分后再发。',
}
const waitLabels={approval:'等待你确认，请查看任务详情',question:'等待你答复，请查看任务详情',
 time:'等待预定时间',dependency:'等待依赖任务',external_operation:'等待后台作业',resource:'等待资源',pending:'等待推进'}
interface MessageState {root:string;inputId:string;reason?:keyof typeof deferredLabels;detail?:string;phase:'saved'|'responding'|'unknown'|'deferred'}
interface ReviewFile {root:string;key:string;name:string;ordinal:number;bytes:number;eligible:boolean}
interface RecoveryStatus {
 deliveries?:{root:string;sessionId:string;kind:string;taskId?:string;taskCode?:string;taskStatus?:string;taskStatusReason?:string;taskControlIntent?:string;questionId?:string;questionMessageId?:string;inherited?:import('../src/cluster-scope.ts').ReplyToTarget}[]
 reviewFiles?:ReviewFile[]
 origins?:{messageId:string;root:string|null;source:'status'|'budget'|'model'|'receipt'|'prompt'|'record'}[]
 splitRoots?:string[]
 waiting?:{root:string;reason:keyof typeof waitLabels}[]
 messageStates?:MessageState[];deliveryRoots?:string[];deferredCount?:number;modelUnavailable?:boolean;deliveryPending?:boolean;pendingCount?:number;unresolvedAttempts?:UnresolvedRouterAttempt[]}
type Kind='retry'|'resolve_unknown'
interface ControlPreview {items?:RetryItem[];nextCursor?:string;sessionId:string;kind:Kind;batchId?:string;attemptId?:string;previewDigest:string;expectedGeneration:number;expectedBindingRevision:number;expectedPolicyRevision:number;inputIds:string[]}
interface ControlReceipt {requestKey:string;kind:Kind;state:'queued'|'settled';outcome?:'completed'|'rejected';error?:string}
const note='用户明确结束中断的请求，保留原文与用量，不自动重试。'
type Frozen={requestKey:string;kind:Kind;attempt?:UnresolvedRouterAttempt;inputIds?:readonly string[]}
const enabled=()=>true

async function settleQueued(requests:AssistantRecoveryRequests,run:()=>Promise<boolean>,live:()=>boolean){
 let accepted=await run()
 for(let poll=0;!accepted&&requests.state==='queued'&&live()&&poll<5;poll++){
  await new Promise(done=>setTimeout(done,300))
  if(!live())return undefined
  accepted=await requests.check(live)
 }
 return live()?accepted:undefined
}

/** One in-flight owner decision per binding, independent of the tab lifetime.
 * A missing ACK is not a rejection. Subsequent clicks only read its original
 * receipt. They never send a second command or mint another key. */
export class AssistantRecoveryRequests {
 private locked=false
 private pending:Frozen|undefined
 private readonly settled=new Map<string,string>()
 state:'idle'|'queued'|'settled'='idle'
 constructor(private readonly sessionId:string,private readonly call:AssistantRecoveryCall,private readonly enabled:(preview?:ControlPreview)=>boolean,private readonly key:()=>string=()=>crypto.randomUUID()){}
 get outstanding(){return this.pending?.kind}
 private finish(cmd:Frozen,receipt:ControlReceipt){
  if(receipt?.requestKey!==cmd.requestKey||receipt.kind!==cmd.kind)throw Error('router_receipt_mismatch')
  if(receipt.state==='queued'){this.state='queued';return false}
  if(receipt.state!=='settled'||!['completed','rejected'].includes(receipt.outcome??''))throw Error('router_receipt_unknown')
  this.state='settled';this.pending=undefined
  if(receipt.outcome==='rejected')throw Error(receipt.error??'router_command_rejected')
  if(cmd.attempt)this.settled.set(cmd.attempt.attemptId,cmd.attempt.batchId)
  return true
 }
 private async perform(attempt:UnresolvedRouterAttempt|undefined,live:()=>boolean,checkOnly=false,selection?:readonly RetryItem[],directInputIds?:readonly string[]){
  const allowed=()=>live()&&this.enabled()
  if(this.locked||!allowed())return false
  this.locked=true
  try{
   const sessionId=this.sessionId,kind=attempt?'resolve_unknown':'retry'
   const requestedIds=selection?.map(i=>i.inputId)??directInputIds
   let cmd=this.pending
   if(cmd){
    if(cmd.kind!==kind||cmd.attempt?.attemptId!==attempt?.attemptId||cmd.attempt?.batchId!==attempt?.batchId||
     (requestedIds&&cmd.inputIds&&JSON.stringify(cmd.inputIds)!==JSON.stringify(requestedIds)))
     throw Error('assistant_reconcile_identity_conflict')
    const receipt=await this.call<ControlReceipt>('routerControlReceipt',{sessionId,requestKey:cmd.requestKey})
    return allowed()&&this.finish(cmd,receipt)
   }else if(checkOnly)return false
   if(attempt&&this.settled.has(attempt.attemptId)){
    if(this.settled.get(attempt.attemptId)!==attempt.batchId)throw Error('assistant_reconcile_identity_conflict')
    return true
   }
   this.state='idle'
   const ref=attempt?{batchId:attempt.batchId,attemptId:attempt.attemptId}:undefined
   const preview=await this.call<ControlPreview>('routerControlPreview',{sessionId,kind,...ref,...requestedIds?{inputIds:requestedIds}:{}})
   if(!allowed())return false
   if(!preview||preview.sessionId!==sessionId||preview.kind!==kind||preview.attemptId!==ref?.attemptId||preview.batchId!==ref?.batchId||
    !this.enabled(preview)||!Array.isArray(preview.inputIds)||!preview.inputIds.length)throw Error('router_command_preview_stale')
   if(selection&&(preview.inputIds.length!==selection.length||preview.items?.length!==selection.length||
    selection.some(i=>!preview.inputIds.includes(i.inputId)||!preview.items?.some(row=>row.inputId===i.inputId&&row.version===i.version&&!row.blocked))))
    throw Error('router_command_preview_stale')
   if(directInputIds&&(preview.inputIds.length!==directInputIds.length||directInputIds.some(id=>!preview.inputIds.includes(id))||
    preview.items?.length!==directInputIds.length||directInputIds.some(id=>!preview.items?.some(row=>row.inputId===id&&!row.blocked))))
    throw Error('router_command_preview_stale')
   const requestKey=this.key()
   const {previewDigest,expectedGeneration,expectedBindingRevision,expectedPolicyRevision}=preview
   const body={sessionId,requestKey,previewDigest,expectedGeneration,expectedBindingRevision,expectedPolicyRevision,inputIds:[...preview.inputIds],...ref?{...ref,note}:{}}
   cmd={kind,requestKey,...ref?{attempt:ref}:{},...requestedIds?{inputIds:[...requestedIds]}:{}}
   this.pending=cmd
   const receipt=await this.call<ControlReceipt>(kind==='retry'?'retryAssistant':'resolveRouterAttempt',body)
   return allowed()&&this.finish(cmd,receipt)
  }finally{this.locked=false}
 }
 reconcile(attempt:UnresolvedRouterAttempt,live=enabled){return this.perform(attempt,live)}
 retry(live=enabled,selection?:readonly RetryItem[]){return this.perform(undefined,live,false,selection)}
 retryInputs(inputIds:readonly string[],live=enabled){return inputIds.length?this.perform(undefined,live,false,undefined,inputIds):Promise.resolve(false)}
 check(live=enabled){return this.perform(this.pending?.attempt,live,true)}
}

type Source={sessionId:string;store:AssistantStore;call:AssistantRecoveryCall}
function useStatus({sessionId,store,call}:Source,scope?:string|null){
 const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const active=assistantOnly(snapshot)&&snapshot.current===sessionId
 const [response,setResponse]=useState<{data:RecoveryStatus;scope:string|null|undefined}>(),[error,setError]=useState(false),[revision,refresh]=useState(0)
 const wake=useRef<(()=>void)|undefined>(undefined)
 useEffect(()=>{
  if(!active)return
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined
  const read=async()=>{
   timer=undefined
   controller=new AbortController()
   const signal=controller.signal
   let delay=4500
   try{
    const result=await call<RecoveryStatus>('assistantTimeline',{sessionId,limit:1},signal)
    if(result.messageStates?.some(row=>row.phase==='saved'||row.phase==='responding'))delay=500
    if(!stopped&&!signal.aborted){setResponse({data:result,scope});setError(false)}
   }catch{if(!stopped&&!signal.aborted)setError(true)}
   finally{if(!stopped)timer=setTimeout(()=>void read(),delay)}
  }
  // A fresh task snapshot can wake an idle poll, but must not abort a slow
  // timeline read. Scope changes and explicit post-decision refreshes still do.
  wake.current=()=>{if(timer!==undefined){clearTimeout(timer);void read()}}
  void read()
  return ()=>{stopped=true;wake.current=undefined;controller?.abort();clearTimeout(timer)}
 },[sessionId,call,active,revision,scope])
 useEffect(()=>wake.current?.(),[snapshot.data])
 return {status:response?.scope===scope?response?.data:undefined,error,refresh:()=>{refresh(n=>n+1);store.refresh()}}
}

type Notice=Source&{configure:()=>void;mounted:{subscribe:(fn:()=>void)=>()=>void;getSnapshot:()=>string|undefined};open:(sessionId:string,scope:string,focusInputId?:string)=>boolean;outstanding:(scope:string)=>boolean;requests?:(sessionId:string,scope:string)=>AssistantRecoveryRequests|null}
const Progress=createContext<{sessionId:string;store?:AssistantStore;configure:()=>void;readFile:(file:ReviewFile)=>Promise<void>;retryInputs:(inputIds:readonly string[])=>Promise<boolean|undefined>;outstanding:()=>boolean;status:RecoveryStatus|undefined;error:boolean;refresh:()=>void;open:(focusInputId?:string)=>boolean}|null>(null)

/** One shared status reader for the mounted timeline, never one per bubble. */
export function MessageProgressProvider({children,...props}:Notice&{children:ReactNode}){
 const snapshot=useSyncExternalStore(props.store.subscribe,props.store.snapshot,props.store.snapshot)
 const mounted=useSyncExternalStore(props.mounted.subscribe,props.mounted.getSnapshot,props.mounted.getSnapshot)
 const scope=reviewScope(snapshot,mounted,props.sessionId)
 const {status,error,refresh}=useStatus(props,scope)
 const fallback=useRef<Map<string,AssistantRecoveryRequests>>(new Map())
 const resolveRequests=(activeScope:string)=>{
  const bound=props.requests?.(props.sessionId,activeScope)
  if(bound)return bound
  const existing=fallback.current.get(activeScope)
  if(existing)return existing
  const created=new AssistantRecoveryRequests(props.sessionId,props.call,preview=>{
   const data=props.store.snapshot().data
   return reviewScope(props.store.snapshot(),props.mounted.getSnapshot(),props.sessionId)===activeScope&&
    (!preview||!!data&&preview.expectedGeneration===data.recovery.generation&&
     preview.expectedBindingRevision===data.bindingRevision&&preview.expectedPolicyRevision===data.policy?.revision)
  })
  fallback.current.set(activeScope,created)
  return created
 }
 const readFile=async(file:ReviewFile)=>{
  // A caption or copied input is never an authorization. Send only the
  // owner's opaque offer for this precise source and recheck its live scope.
  const live=()=>scope&&reviewScope(props.store.snapshot(),props.mounted.getSnapshot(),props.sessionId)===scope
  if(!live()||error||!file.eligible||!status?.reviewFiles?.includes(file))throw Error('stale_attachment_offer')
  try{
   const receipt=await props.call<{admissionId:string}>('admitAssistant',{sessionId:props.sessionId,readAttachmentKey:file.key})
   if(!receipt?.admissionId)throw Error('attachment_receipt_missing')
  }finally{if(live())refresh()}
 }
 const retryInputs=async(inputIds:readonly string[])=>{
  const live=()=>!!scope&&reviewScope(props.store.snapshot(),props.mounted.getSnapshot(),props.sessionId)===scope
  if(!scope||!live()||error||!inputIds.length)return false
  const requests=resolveRequests(scope)
  try{return await settleQueued(requests,()=>requests.retryInputs(inputIds,live),live)}
  finally{if(live())refresh()}
 }
 return <Progress.Provider value={scope?{sessionId:props.sessionId,store:props.store,configure:props.configure,readFile,retryInputs,outstanding:()=>props.outstanding(scope)||!!fallback.current.get(scope)?.outstanding,status:error?undefined:status,error,refresh,open:(focusInputId?:string)=>props.open(props.sessionId,scope,focusInputId)}:null}>{children}</Progress.Provider>
}

export function useDeliveries(){return useContext(Progress)?.status?.deliveries}
export function useReplyOrigins(){return useContext(Progress)?.status?.origins}
export function useRefreshProgress(){return useContext(Progress)?.refresh}

// Re-read the same timeline. This is not a request to re-send the input.
export function OriginPending(){
 const context=useContext(Progress)
 // Delivery can lead the next timeline poll. Do not briefly announce a
 // failed read for a routine in-flight update.
 const [delayed,setDelayed]=useState(false)
 useEffect(()=>{const timer=setTimeout(()=>setDelayed(true),5000);return ()=>clearTimeout(timer)},[])
 const failed=!context||context.error||delayed
 return <div className="cluskit-message-progress" data-cluskit-origin={failed?'unavailable':'loading'}>
  <span role="status">{failed?'消息来源暂时无法核实':'正在核对消息来源…'}</span>
  {failed&&context&&<Button size="sm" onClick={context.refresh}>重新核对</Button>}
 </div>
}

function ReviewAttachments({inputId}:{inputId:string}){
 const context=useContext(Progress)
 const [busy,setBusy]=useState(''),[notice,setNotice]=useState('')
 const locked=useRef(false)
 const files=context?.status?.reviewFiles?.filter(f=>f.root===inputId)??[]
 if(!context||!files.length)return null
 const review=async(file:ReviewFile)=>{
  if(locked.current||!file.eligible)return
  locked.current=true;setBusy(file.key);setNotice('')
  try{await context.readFile(file);setNotice('已受理附件 '+file.ordinal+'，请查看处理记录。')}
  catch{setNotice('未确认附件 '+file.ordinal+' 是否受理，请先核对原消息记录。')}
  finally{locked.current=false;setBusy('')}
 }
 return <div className="cluskit-message-progress" role="group" aria-label="本条附件" style={{flexWrap:'wrap',maxWidth:'100%'}}>
  <span>以下附件已保存，尚未读取。仅限 32 KiB 以内 UTF-8 文本，所选全文将发给执行模型。</span>
  {files.map(file=><Button size="sm" key={file.key} style={{maxWidth:'100%',height:'auto',whiteSpace:'normal',overflowWrap:'anywhere'}} disabled={!file.eligible||!!busy} onClick={()=>void review(file)}>
   {busy===file.key?'提交中：':file.eligible?'读取并总结：':'不可读取：'}{file.name} · 附件 {file.ordinal} · {file.bytes} B
  </Button>)}
  {notice&&<span role="status">{notice}</span>}
 </div>
}

// V2 Patch 2 (AC92): Single inline status slot combining UserDelivery + InputStatus (never render two stacked status rows).
// Priority: error/retry/pending/budget > router active (thinking/responding) > waiting > worker stage > static delivery.
export function MessageProgress({inputId}:{inputId:string}){
 const context=useContext(Progress),status=context?.status
 const phase=useContext(ReplyPhases).get(inputId)
 const mine=status?.messageStates?.filter(x=>x.root===inputId)??[]
 const pending=Boolean(status?.deliveryRoots?.includes(inputId))
 const hasBudget=!mine.length&&!pending&&Boolean(status?.splitRoots?.includes(inputId)||status?.origins?.some(row=>row.root===inputId&&row.source==='budget'))
 const hasActiveInputStatus=Boolean(phase)||mine.some(x=>x.phase==='saved'||x.phase==='responding'||x.phase==='unknown'||x.phase==='deferred')||pending||hasBudget
 return <>
  <UserQuoteAnchor inputId={inputId}/>
  {hasActiveInputStatus?<InputStatus inputId={inputId}/>:<UserDelivery inputId={inputId}/>}
  <ReviewAttachments inputId={inputId}/>
 </>
}

export const ReplyPhases=createContext<ReadonlyMap<string,ReplyPhase>>(new Map())
export const TaskStages=createContext<ReadonlyMap<string,string>>(new Map())

function InputStatus({inputId}:{inputId:string}){
 const context=useContext(Progress)
 const phase=useContext(ReplyPhases).get(inputId)
 const [failed,setFailed]=useState(false),[retrying,setRetrying]=useState(false),[notice,setNotice]=useState('')
 const progress=phase?<div data-cluskit-message-status="" data-cluskit-inline-status="" data-reply-phase={phase} className="cluskit-message-progress" role="status">
  {phase==='thinking'?'思考中…':'正在回复…'}
 </div>:null
 if(!context?.status)return progress
 const {status,open}=context,rows=status.messageStates??[]
 const mine=rows.filter(row=>row.root===inputId)
 const unknown=mine.some(row=>row.phase==='unknown')
 const deferred=mine.some(row=>row.phase==='deferred')
 const pending=status.deliveryRoots?.includes(inputId)
 if(progress&&!unknown&&!deferred&&!pending&&!failed&&!notice)return progress
 if(!mine.length&&!pending){
  const budget=status.splitRoots?.includes(inputId)||status.origins?.some(row=>row.root===inputId&&row.source==='budget')
  if(!budget)return null
  return <div className="cluskit-message-progress" role="status" data-cluskit-task-status="budget">
   {deferredLabels.budget}
  </div>
 }
 const deferredRow=mine.find(row=>row.phase==='deferred')
 const reason=deferredRow?.reason
 const detail=deferredRow?.detail
 // A later change in model settings does not change an earlier send failure.
 const text=unknown?'发送中断，未自动重试':deferred?
  (reason==='unavailable'?deferredLabels.unavailable+(detail??'请点击重试。'):reason?deferredLabels[reason]+(detail?'（'+detail+'）':''):status.modelUnavailable?'已保存，设置模型后可重试。请从输入框下方的路由策略进入配置。':'已保存，尚未处理'):
  pending?deliveryNotice:mine.some(row=>row.phase==='responding')?'正在回复…':'已发送'
 const canRetry=(row:MessageState)=>row.phase==='deferred'&&row.reason!=='unverified'&&row.reason!=='budget'
 const retryIds=[...new Set(mine.filter(canRetry).map(row=>row.inputId))]
 const canBatch=deferred&&!status.modelUnavailable&&rows.find(canRetry)?.root===inputId&&
  ((status.deferredCount??0)>retryIds.length||(status.unresolvedAttempts?.length??0)>0)
 const retryThis=async()=>{
  if(retrying||!retryIds.length)return
  setRetrying(true);setFailed(false);setNotice('')
  try{
   const accepted=await context.retryInputs(retryIds)
   if(accepted===false)setNotice('已提交重试，等待后台处理。')
  }catch{
   setNotice(context.outstanding()?'上一次重试尚未确认结果，请在消息处理记录中查看。':'消息状态已变化，请核对或打开消息处理记录。')
  }finally{setRetrying(false)}
 }
 const statusText=failed?'暂时无法打开消息记录，请稍后重试。':notice||text
 const editAndResend=(el:HTMLElement|null)=>{
  const root=el?.closest('[data-chat-flow-key]')
  const clone=root?.cloneNode(true) as HTMLElement|undefined
  clone?.querySelectorAll('[data-cluskit-message-status],.cluskit-message-progress,.cluskit-bubble-actions').forEach(n=>n.remove())
  const draft=clone?.textContent?.trim()??''
  if(draft)window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:draft}}))
 }
 const viewError=()=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:trajectory-locate',{detail:{sessionId:context.sessionId,inputId,openTraceDetail:true}}))
 }
 const inline=!unknown&&!deferred&&!failed&&!notice&&!canBatch
 return <div data-cluskit-message-status="" data-cluskit-inline-status={inline?'':undefined} className="cluskit-message-progress" style={inline?undefined:{flexWrap:'wrap'}}>
  <span role="status" title={statusText}>{statusText}</span>
  {!unknown&&reason==='wire'&&<Button size="sm" onClick={context.configure}>查看模型策略</Button>}
  {!unknown&&deferred&&!status.modelUnavailable&&retryIds.length>0&&<Button size="sm" className="cluskit-retry-pill" icon={<IconRefreshOutlineRegular size={13}/>} disabled={retrying} onClick={()=>void retryThis()}>{retrying?'正在重试…':'重试此消息'}</Button>}
  {(deferred||unknown)&&<Button size="sm" variant="ghost" onClick={e=>editAndResend(e.currentTarget)}>修改重发</Button>}
  {(deferred||unknown)&&<Button size="sm" variant="ghost" onClick={viewError}>查看报错 ›</Button>}
  {unknown&&<Button size="sm" onClick={()=>setFailed(!open(inputId))}>查看发送记录</Button>}
  {!unknown&&(canBatch||!!notice)&&<Button size="sm" onClick={()=>setFailed(!open(retryIds[0]??inputId))}>{canBatch?`批量管理 (${status.deferredCount??retryIds.length})`:'查看消息记录'}</Button>}
 </div>
}

export function RecoveryDetails(props:Source&{requests:AssistantRecoveryRequests;live:()=>boolean;focusInputId?:string}){
 const {requests}=props
 const {status,error,refresh}=useStatus(props)
 const [feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false)
 const alive=useRef(false),locked=useRef(false)
 useLayoutEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const live=()=>alive.current&&props.live()
 const unresolved=status?.unresolvedAttempts??[],pending=status?.deferredCount??status?.pendingCount??0
 const disabled=busy||error||!status
 const [page,setPage]=useState<ControlPreview>(),[cursors,navigate]=useState<string[]>([])
 const [selected,select]=useState<RetryItem[]>([]),[pageError,setPageError]=useState(false)
 const {call,sessionId,focusInputId}=props
 const after=cursors.at(-1)
 useEffect(()=>{
  setPage(undefined);setPageError(false)
  if(!pending||requests.outstanding)return
  const controller=new AbortController(),{signal}=controller
  void call<ControlPreview>('routerControlPreview',{sessionId,kind:'retry',...after?{after}:{}},signal).then(result=>{
   if(signal.aborted)return
   if(result.sessionId!==sessionId||result.kind!=='retry'||!Array.isArray(result.items))throw Error('invalid_retry_page')
   setPage(result)
   if(!after){
    const focused=focusInputId?result.items.find(row=>row.inputId===focusInputId&&!row.blocked):undefined
    const only=!result.nextCursor&&result.items.length===1?result.items[0]:undefined
    const initial=focused??(only&&!only.blocked?only:undefined)
    if(initial)select([initial])
   }
  }).catch(()=>{if(!signal.aborted)setPageError(true)})
  return ()=>controller.abort()
 },[call,sessionId,pending,unresolved.length,cursors,requests.outstanding,focusInputId])
 const reset=()=>{select([]);navigate([]);setPage(undefined)}

 const act=async(attempt?:UnresolvedRouterAttempt,single?:readonly RetryItem[])=>{
  if(disabled||locked.current||!live())return
  locked.current=true;setBusy(true);setFeedback('')
  try{
   const items=single??selected
   const resolving=requests.outstanding?requests.outstanding==='resolve_unknown':!!attempt
   const accepted=await settleQueued(requests,()=>requests.outstanding?requests.check(live):attempt?requests.reconcile(attempt,live):requests.retry(live,items),live)
   if(accepted===undefined)return
   if(!accepted)setFeedback('等待后台处理，请刷新查看结果。')
   else{
    if(single)select(prev=>prev.filter(row=>!single.some(item=>item.inputId===row.inputId)))
    else reset()
    setFeedback(resolving?'已结束这次请求。原消息已保留，可以单独重试。':'已收到重试请求。')
    refresh()
   }
  }catch{if(live())setFeedback(requests.outstanding?'未收到明确结果，仅查询原请求状态，不重复发送。':'消息状态已变化或未获授权，请核对后重新打开。')}
  finally{locked.current=false;if(live())setBusy(false)}
 }
 const selectable=page?.items?.filter(row=>!row.blocked)??[]
 const allPageSelected=selectable.length>0&&selectable.every(row=>selected.some(s=>s.inputId===row.inputId))
 const togglePage=()=>{
  if(allPageSelected){
   select(selected.filter(s=>!selectable.some(row=>row.inputId===s.inputId)))
   return
  }
  const merged=[...selected]
  for(const row of selectable){
   if(merged.length>=16)break
   if(!merged.some(s=>s.inputId===row.inputId))merged.push(row)
  }
  select(merged)
 }
 return <div className="cluskit-recovery-dock" aria-busy={busy}>
  <header className="cluskit-dock-heading cluskit-dock-heading-split">
   <div className="cluskit-dock-heading-main">
    <h2>消息处理记录</h2>
    <small>当前会话未完成请求与待重发消息</small>
   </div>
   <div className="cluskit-recovery-tags">
    {pending>0&&<Tag tone="neutral" className="cluskit-dock-tag">{pending} 条待处理</Tag>}
    {unresolved.length>0&&<Tag tone="warning" className="cluskit-dock-tag">{unresolved.length} 次待核对</Tag>}
   </div>
  </header>
  {status?.modelUnavailable&&pending>0&&<p className="cluskit-dock-warn">{modelNotice}</p>}
  {status?.deliveryPending&&<p className="cluskit-dock-info">{deliveryNotice}</p>}
  {error?<p className="cluskit-dock-warn" role="status">消息状态暂时无法同步，已受理内容仍保留在本地。</p>:!status?<p className="cluskit-dock-info" role="status">正在核对消息状态…</p>:
   !pending&&!unresolved.length&&!requests.outstanding&&!feedback&&<p className="cluskit-dock-info" role="status">没有需要处理的消息。</p>}
  {pageError&&<p className="cluskit-dock-warn" role="status">消息列表已变化，请重新打开详情。</p>}
  {(unresolved.length>0||requests.outstanding)&&<section className="cluskit-dock-box">
   <header>
    <h3>{requests.outstanding?'等待结果确认':'中断请求核对'}</h3>
    {unresolved.length>0&&<Tag tone="warning" className="cluskit-dock-tag">{unresolved.length} 次待核对</Tag>}
   </header>
   {unresolved.length>0&&<p className="cluskit-dock-warn">连接中断，无法确认是否收到回复。结束这次请求不会重新发送消息。</p>}
   <div className="cluskit-dock-actions">
    {requests.outstanding?<Button variant="outline" size="sm" disabled={disabled} onClick={()=>void act()}>刷新结果</Button>:
     unresolved.map((attempt,index)=><Button key={attempt.attemptId} variant="outline" size="sm" disabled={disabled} onClick={()=>void act(attempt)}>结束第 {index+1} 次中断请求</Button>)}
   </div>
  </section>}
  {!requests.outstanding&&!!page?.items?.length&&<section className="cluskit-dock-box">
   <header>
    <h3>待重发消息</h3>
    <div className="cluskit-recovery-controls">
     {selectable.length>1&&<Button size="sm" disabled={disabled||(!allPageSelected&&selected.length>=16)} onClick={togglePage}>{allPageSelected?'清空':'全选'}</Button>}
     <span className="cluskit-recovery-count">已选 {selected.length}/{pending||page.items.length}</span>
    </div>
   </header>
   <ul className="cluskit-recovery-list" role="group" aria-label="选择要重试的消息">
    {page.items.map(item=>{
     const checked=selected.some(row=>row.inputId===item.inputId)
     const focused=focusInputId===item.inputId
     return <li key={item.inputId} data-selected={checked?'true':undefined}>
      <div className="cluskit-recovery-check">
       <Checkbox label={item.text+(item.blocked?'（任务已暂停或停止）':'')}
        checked={checked} disabled={disabled||item.blocked||!checked&&selected.length>=16}
        onChange={next=>select(next?[...selected,item]:selected.filter(row=>row.inputId!==item.inputId))}/>
       {focused&&<Tag tone="info" className="cluskit-dock-tag">当前消息</Tag>}
      </div>
      <Button variant="outline" size="sm" className="cluskit-recovery-single" disabled={disabled||item.blocked||status?.modelUnavailable} onClick={()=>void act(undefined,[item])}>重发</Button>
     </li>
    })}
   </ul>
   {(after||page.nextCursor)&&<CursorPagination hasPrev={Boolean(after)} hasNext={Boolean(page.nextCursor)} disabled={disabled}
    onFirst={()=>navigate([])}
    onPrev={()=>navigate(cursors.slice(0,-1))}
    onNext={()=>navigate([...cursors,page.nextCursor!])}
    ariaLabel="消息处理记录分页"
    summary={<span>第 {cursors.length+1} 页 · 已选 {selected.length}/16</span>}/>}
   <footer className="cluskit-recovery-footer">
    <span>已选 {selected.length} 条</span>
    <Button variant="primary" size="sm" disabled={disabled||!selected.length||status?.modelUnavailable} onClick={()=>void act()}>重试所选消息</Button>
   </footer>
  </section>}
  {feedback&&<p className="cluskit-dock-info" role="status">{feedback}</p>}
 </div>
}

const waitingShortLabels:Partial<Record<keyof typeof waitLabels,string>>={
 approval:'待确认',
 question:'等待你答复',
}
const noopStoreSubscribe=()=>()=>{}
function UserDelivery({inputId}:{inputId:string}){
 const context=useContext(Progress),status=context?.status
 const phase=useContext(ReplyPhases).get(inputId)
 const taskStages=useContext(TaskStages)
 const store=context?.store
 const storeSnap=useSyncExternalStore(store?store.subscribe:noopStoreSubscribe,store?store.snapshot:()=>null,()=>null)
 const items=status?.deliveries?.filter(x=>x.root===inputId)??[]
 const item=items[0]
 const mine=status?.messageStates?.filter(x=>x.root===inputId)??[]
 if(!status||!context)return null
 if(phase||mine.some(x=>x.phase==='saved'||x.phase==='responding'||x.phase==='unknown'||x.phase==='deferred')||status.deliveryRoots?.includes(inputId))return null
 const openDetail=(target?:{sessionId:string;taskId?:string})=>{
  if(target?.taskId)window.dispatchEvent(new CustomEvent('cluskit-ui:task-detail',{detail:{sessionId:target.sessionId,taskId:target.taskId},cancelable:true}))
 }
 const liveTask=item?.taskId?storeSnap?.data?.items?.find(t=>t.id===item.taskId):undefined
 const badgeFromTone=(tone:'green'|'amber'|'red'|'blue'|'gray')=>tone==='green'?'success' as const:tone==='red'?'danger' as const:tone==='amber'?'warning' as const:'info' as const
 if(liveTask&&(liveTask.status==='cancelled'||liveTask.status==='completed'||liveTask.status==='interrupted'||liveTask.controlIntent==='pause')){
  const lb=taskLabel(liveTask)
  return <UserDeliveryBadge state={item?.kind==='accept'?'created_task':'routed_task'} detailLabel={lb.text} {...(item?.taskCode?{taskCode:item.taskCode}:{})} tone={badgeFromTone(lb.tone)} taskStage={liveTask.status} onOpen={()=>openDetail(item)}/>
 }
 if(!liveTask&&item?.taskStatus&&(item.taskStatus==='cancelled'||item.taskStatus==='completed'||item.taskStatus==='interrupted'||item.taskControlIntent==='pause')){
  const lb=taskStatusZh(item.taskStatus,item.taskStatusReason,item.taskControlIntent)
  return <UserDeliveryBadge state={item.kind==='accept'?'created_task':'routed_task'} detailLabel={lb.text} {...(item.taskCode?{taskCode:item.taskCode}:{})} tone={badgeFromTone(lb.tone)} taskStage={item.taskStatus} onOpen={()=>openDetail(item)}/>
 }
 const waiting=status.waiting?.find(x=>x.root===inputId)
 if(waiting){
  const detailLabel=waitingShortLabels[waiting.reason]??waitLabels[waiting.reason]
  return <UserDeliveryBadge state="waiting_confirm" detailLabel={detailLabel} {...(item?.taskCode?{taskCode:item.taskCode}:{})} taskStatus={waiting.reason} clickableOverride={Boolean(item?.taskId)} onOpen={()=>openDetail(item)}/>
 }
 const seen=new Set<string>()
 const activeStages=items.filter(x=>{
  if(!x.taskId||!taskStages.has(x.taskId)||seen.has(x.taskId))return false
  seen.add(x.taskId);return true
 }).map(x=>({item:x,stage:taskStages.get(x.taskId!)!}))
 if(activeStages.length===1){
  const current=activeStages[0]!
  return <UserDeliveryBadge state={current.item.kind==='accept'?'created_task':'routed_task'} detailLabel={current.stage} {...(current.item.taskCode?{taskCode:current.item.taskCode}:{})} tone="info" taskStage="active" onOpen={()=>openDetail(current.item)}/>
 }
 if(activeStages.length>1){
  const first=activeStages[0]!
  return <UserDeliveryBadge state="created_task" detailLabel={`${activeStages.length} 个任务执行中 · ${first.stage}`} tone="info" taskStage="active" onOpen={()=>openDetail(first.item)}/>
 }
 if(!item&&!status.origins?.some(o=>o.root===inputId))return null
 const state=item?.kind==='accept'?'created_task':item?.taskId?'routed_task':'delivered_main'
 return <UserDeliveryBadge state={state} {...(item?.taskCode?{taskCode:item.taskCode}:{})} onOpen={()=>openDetail(item)}/>
}
