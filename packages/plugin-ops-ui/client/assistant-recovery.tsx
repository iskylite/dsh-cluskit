import {createContext,useContext,type ReactNode,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react'
import {Button,Checkbox,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantOnly,type AssistantStore} from './model.ts'
import {reviewScope} from './card-review.ts'
import './biz-cards.css'

export type AssistantRecoveryCall=<T>(method:'admitAssistant'|'retryAssistant'|'assistantTimeline'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt',request:object,signal?:AbortSignal)=>Promise<T>
export interface UnresolvedRouterAttempt {attemptId:string;batchId:string}
const modelNotice='当前未配置可用模型或仅启用规则。消息已保存，设置模型后请选中消息重试。暂停等按钮仍可用。'
const deliveryNotice='回复已保存，重新打开助手可补显示，无需重复提交。'
interface RetryItem {inputId:string;version:string;text:string;blocked:boolean}
const deferredLabels={
 wire:'发送前校验未通过，原文已保存。请核对模型策略后再重试。',
 unverified:'无法核实发送结果，原文已保存。请先核对模型服务的请求记录，避免重复发送。',
 timeout:'模型响应超时，原文已保存',
 truncated:'模型回复被截断，原文已保存',
 incomplete:'未获得完整回复，原文已保存',
 unavailable:'未能处理，原文已保存。请核对任务状态和权限。',
 budget:'内容超出模型上限，原文已保存。请拆分后重新提交。',
}
const waitLabels={approval:'等待你确认，请查看任务详情',acceptance:'等待你验收，请查看任务详情',question:'等待你答复，请查看任务详情',
 time:'等待预定时间',dependency:'等待依赖任务',external_operation:'等待外部回执',resource:'等待资源',pending:'等待推进'}
interface MessageState {root:string;inputId:string;reason?:keyof typeof deferredLabels;phase:'saved'|'responding'|'unknown'|'deferred'}
interface ReviewFile {root:string;key:string;name:string;ordinal:number;bytes:number;eligible:boolean}
interface RecoveryStatus {
 reviewFiles?:ReviewFile[]
 origins?:{messageId:string;root:string|null;source:'status'|'budget'|'model'|'receipt'|'prompt'|'record'}[]
 splitRoots?:string[]
 waiting?:{root:string;reason:keyof typeof waitLabels}[]
 webSplit?:boolean;messageStates?:MessageState[];deliveryRoots?:string[];deferredCount?:number;modelUnavailable?:boolean;deliveryPending?:boolean;pendingCount?:number;unresolvedAttempts?:UnresolvedRouterAttempt[]}
type Kind='retry'|'resolve_unknown'
interface ControlPreview {items?:RetryItem[];nextCursor?:string;sessionId:string;kind:Kind;batchId?:string;attemptId?:string;previewDigest:string;expectedGeneration:number;expectedBindingRevision:number;expectedPolicyRevision:number;inputIds:string[]}
interface ControlReceipt {requestKey:string;kind:Kind;state:'queued'|'settled';outcome?:'completed'|'rejected';error?:string}
const note='用户明确结束中断的请求，保留原文与用量，不自动重试。'
type Frozen={requestKey:string;kind:Kind;attempt?:UnresolvedRouterAttempt}
const enabled=()=>true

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
 private async perform(attempt:UnresolvedRouterAttempt|undefined,live:()=>boolean,checkOnly=false,selection?:readonly RetryItem[]){
  const allowed=()=>live()&&this.enabled()
  if(this.locked||!allowed())return false
  this.locked=true
  try{
   const sessionId=this.sessionId,kind=attempt?'resolve_unknown':'retry'
   let cmd=this.pending
   if(cmd){
    if(cmd.kind!==kind||cmd.attempt?.attemptId!==attempt?.attemptId||cmd.attempt?.batchId!==attempt?.batchId)throw Error('assistant_reconcile_identity_conflict')
    const receipt=await this.call<ControlReceipt>('routerControlReceipt',{sessionId,requestKey:cmd.requestKey})
    return allowed()&&this.finish(cmd,receipt)
   }else if(checkOnly)return false
   if(attempt&&this.settled.has(attempt.attemptId)){
    if(this.settled.get(attempt.attemptId)!==attempt.batchId)throw Error('assistant_reconcile_identity_conflict')
    return true
   }
   this.state='idle'
   const ref=attempt?{batchId:attempt.batchId,attemptId:attempt.attemptId}:undefined
   const preview=await this.call<ControlPreview>('routerControlPreview',{sessionId,kind,...ref,...selection?{inputIds:selection.map(i=>i.inputId)}:{}})
   if(!allowed())return false
   if(!preview||preview.sessionId!==sessionId||preview.kind!==kind||preview.attemptId!==ref?.attemptId||preview.batchId!==ref?.batchId||
    !this.enabled(preview)||!Array.isArray(preview.inputIds)||!preview.inputIds.length)throw Error('router_command_preview_stale')
   if(selection&&(preview.inputIds.length!==selection.length||preview.items?.length!==selection.length||
    selection.some(i=>!preview.inputIds.includes(i.inputId)||!preview.items?.some(row=>row.inputId===i.inputId&&row.version===i.version&&!row.blocked))))
    throw Error('router_command_preview_stale')
   const requestKey=this.key()
   const {previewDigest,expectedGeneration,expectedBindingRevision,expectedPolicyRevision}=preview
   const body={sessionId,requestKey,previewDigest,expectedGeneration,expectedBindingRevision,expectedPolicyRevision,inputIds:[...preview.inputIds],...ref?{...ref,note}:{}}
   cmd={kind,requestKey,...ref?{attempt:ref}:{}}
   this.pending=cmd
   const receipt=await this.call<ControlReceipt>(kind==='retry'?'retryAssistant':'resolveRouterAttempt',body)
   return allowed()&&this.finish(cmd,receipt)
  }finally{this.locked=false}
 }
 reconcile(attempt:UnresolvedRouterAttempt,live=enabled){return this.perform(attempt,live)}
 retry(live=enabled,selection?:readonly RetryItem[]){return this.perform(undefined,live,false,selection)}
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

type Notice=Source&{configure:()=>void;mounted:{subscribe:(fn:()=>void)=>()=>void;getSnapshot:()=>string|undefined};open:(sessionId:string,scope:string)=>boolean;outstanding:(scope:string)=>boolean}
const Progress=createContext<{configure:()=>void;readFile:(file:ReviewFile)=>Promise<void>;status:RecoveryStatus|undefined;error:boolean;refresh:()=>void;open:()=>boolean}|null>(null)

/** One shared status reader for the mounted timeline, never one per bubble. */
export function MessageProgressProvider({children,...props}:Notice&{children:ReactNode}){
 const snapshot=useSyncExternalStore(props.store.subscribe,props.store.snapshot,props.store.snapshot)
 const mounted=useSyncExternalStore(props.mounted.subscribe,props.mounted.getSnapshot,props.mounted.getSnapshot)
 const scope=reviewScope(snapshot,mounted,props.sessionId)
 const {status,error,refresh}=useStatus(props,scope)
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
 return <Progress.Provider value={scope?{configure:props.configure,readFile,status:error?undefined:status,error,refresh,open:()=>props.open(props.sessionId,scope)}:null}>{children}</Progress.Provider>
}

export function useReplyOrigins(){return useContext(Progress)?.status?.origins}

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
  catch(reason){setNotice(reason instanceof Error&&reason.message==='cluskit/web-companion-version'?'Web 后台未提供就绪信息，未提交读取请求。请使用同一版本重启两端后重试。':
   reason instanceof Error&&reason.message==='cluskit/companion-not-ready'?'运维助手后台未就绪，未提交读取请求。请在后台恢复后重试。':'未确认附件 '+file.ordinal+' 是否受理，请先核对原消息记录。')}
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

export function MessageProgress({inputId}:{inputId:string}){
 return <><InputStatus inputId={inputId}/><ReviewAttachments inputId={inputId}/></>
}

function InputStatus({inputId}:{inputId:string}){
 const context=useContext(Progress)
 const [failed,setFailed]=useState(false)
 if(!context?.status)return null
 const {status,open}=context,rows=status.messageStates??[]
 const mine=rows.filter(row=>row.root===inputId)
 const unknown=mine.some(row=>row.phase==='unknown')
 const deferred=mine.some(row=>row.phase==='deferred')
 const pending=status.deliveryRoots?.includes(inputId)
 if(!mine.length&&!pending){
  const budget=status.splitRoots?.includes(inputId)||status.origins?.some(row=>row.root===inputId&&row.source==='budget')
  const waiting=status.waiting?.find(row=>row.root===inputId)
  if(!budget&&!waiting)return null
  return <div className="cluskit-message-progress" role="status" data-cluskit-task-status={budget?'budget':waiting?.reason}>
   {budget?deferredLabels.budget:waiting&&waitLabels[waiting.reason]}
  </div>
 }
 const reason=mine.find(row=>row.phase==='deferred')?.reason
 // A later change in model settings does not change an earlier send failure.
 const text=unknown?'发送中断，未自动重试':deferred?
  reason?deferredLabels[reason]:status.modelUnavailable?'已保存，设置模型后可重试。请从输入框下方的路由策略进入配置。':'已保存，尚未处理':
  pending?deliveryNotice:mine.some(row=>row.phase==='responding')?'正在回复…':
   status.webSplit?'已保存，等待后台处理。无需重复提交。':'已发送'
 const canRetry=(row:MessageState)=>row.phase==='deferred'&&row.reason!=='unverified'&&row.reason!=='budget'
 const action=unknown?'查看发送记录':deferred&&!status.modelUnavailable&&rows.find(canRetry)?.root===inputId?
  (status.deferredCount===1?'查看重试选项':'选择重试消息'):null
 return <div data-cluskit-message-status="" className="cluskit-message-progress" style={{flexWrap:'wrap'}}>
  <span role="status">{failed?'暂时无法打开消息记录，请稍后重试。':text}</span>
  {!unknown&&reason==='wire'&&<Button size="sm" onClick={context.configure}>查看模型策略</Button>}
  {action&&<Button size="sm" onClick={()=>setFailed(!open())}>{action}</Button>}
 </div>
}

export function RecoveryDetails(props:Source&{requests:AssistantRecoveryRequests;live:()=>boolean}){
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
 const {call,sessionId}=props
 const after=cursors.at(-1)
 useEffect(()=>{
  setPage(undefined);setPageError(false)
  if(!pending||requests.outstanding)return
  const controller=new AbortController(),{signal}=controller
  void call<ControlPreview>('routerControlPreview',{sessionId,kind:'retry',...after?{after}:{}},signal).then(result=>{
   if(signal.aborted)return
   if(result.sessionId!==sessionId||result.kind!=='retry'||!Array.isArray(result.items))throw Error('invalid_retry_page')
   setPage(result)
   const only=result.items[0]
   if(!after&&!result.nextCursor&&result.items.length===1&&only&&!only.blocked)select([only])
  }).catch(()=>{if(!signal.aborted)setPageError(true)})
  return ()=>controller.abort()
 },[call,sessionId,pending,unresolved.length,cursors,requests.outstanding])
 const reset=()=>{select([]);navigate([]);setPage(undefined)}

 const act=async(attempt?:UnresolvedRouterAttempt)=>{
  if(disabled||locked.current||!live())return
  locked.current=true;setBusy(true);setFeedback('')
  try{
   const resolving=requests.outstanding?requests.outstanding==='resolve_unknown':!!attempt
   let accepted=requests.outstanding?await requests.check(live):attempt?await requests.reconcile(attempt,live):await requests.retry(live,selected)
   for(let poll=0;!accepted&&requests.state==='queued'&&live()&&poll<5;poll++){
    await new Promise(done=>setTimeout(done,300))
    if(!live())return
    accepted=await requests.check(live)
   }
   if(!live())return
   if(!accepted)setFeedback('等待后台处理，请核对原回执。')
   else{
    reset()
    setFeedback(resolving?'已结束这次请求。原消息已保留，可以单独重试。':'已收到重试请求。')
    refresh()
   }
  }catch{if(live())setFeedback(requests.outstanding?'未收到明确回执，只核对原请求，不重复发送。':'消息状态已变化或未获授权，请核对后重新打开。')}
  finally{locked.current=false;if(live())setBusy(false)}
 }
 return <div className="cluskit-business-card" aria-busy={busy}>
  <header>{pending>0&&<Tag tone="quiet">{pending} 条待处理</Tag>}{unresolved.length>0&&<Tag tone="warning">{unresolved.length} 次待核对</Tag>}</header>
  {status?.modelUnavailable&&pending>0&&<p>{modelNotice}</p>}
  {status?.deliveryPending&&<p>{deliveryNotice}</p>}
  {unresolved.length>0&&<p>连接中断，无法确认是否收到回复。结束这次请求不会重新发送消息。</p>}
  {error?<p role="status">消息状态暂时无法同步，已受理内容仍保留在本地。</p>:!status?<p role="status">正在核对消息状态…</p>:
   !pending&&!unresolved.length&&!requests.outstanding&&!feedback&&<p role="status">没有需要处理的消息。</p>}
  {pageError&&<p role="status">消息列表已变化，请重新打开详情。</p>}
  {!requests.outstanding&&!!page?.items?.length&&<div role="group" aria-label="选择要重试的消息">
   {page.items.map(item=>{
    const checked=selected.some(row=>row.inputId===item.inputId)
    return <Checkbox key={item.inputId} label={item.text+(item.blocked?'（任务已暂停或停止）':'')}
     checked={checked} disabled={disabled||item.blocked||!checked&&selected.length>=16}
     onChange={next=>select(next?[...selected,item]:selected.filter(row=>row.inputId!==item.inputId))}/>
   })}
   {(after||page.nextCursor)&&<div>
    <Button size="sm" disabled={disabled||!after} onClick={()=>navigate(cursors.slice(0,-1))}>上一页</Button>
    <span> 第 {cursors.length+1} 页 · 已选 {selected.length}/16 </span>
    <Button size="sm" disabled={disabled||!page.nextCursor} onClick={()=>navigate([...cursors,page.nextCursor!])}>下一页</Button>
   </div>}
  </div>}
  <footer>
   {requests.outstanding?<Button size="sm" disabled={disabled} onClick={()=>void act()}>核对原回执</Button>:<>
    {unresolved.map((attempt,index)=><Button key={attempt.attemptId} variant="outline" size="sm" disabled={disabled} onClick={()=>void act(attempt)}>结束第 {index+1} 次中断请求</Button>)}
    {!!page?.items?.length&&<Button variant="outline" size="sm" disabled={disabled||!selected.length||status?.modelUnavailable} onClick={()=>void act()}>重试所选消息</Button>}
   </>}
  </footer>
  {feedback&&<p role="status">{feedback}</p>}
 </div>
}
