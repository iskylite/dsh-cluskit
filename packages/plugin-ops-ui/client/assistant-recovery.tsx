import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react'
import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {assistantOnly,type AssistantStore} from './model.ts'
import {reviewScope} from './card-review.ts'
import './biz-cards.css'

export type AssistantRecoveryCall=<T>(method:'retryAssistant'|'assistantTimeline'|'resolveRouterAttempt'|'routerControlPreview'|'routerControlReceipt',request:object,signal?:AbortSignal)=>Promise<T>
export interface UnresolvedRouterAttempt {attemptId:string;batchId:string}
interface RecoveryStatus {pendingCount?:number;unresolvedAttempts?:UnresolvedRouterAttempt[]}
type Kind='retry'|'resolve_unknown'
interface ControlPreview {sessionId:string;kind:Kind;batchId?:string;attemptId?:string;previewDigest:string;expectedGeneration:number;expectedBindingRevision:number;expectedPolicyRevision:number;inputIds:string[]}
interface ControlReceipt {requestKey:string;kind:Kind;state:'queued'|'settled';outcome?:'completed'|'rejected';error?:string}
const note='用户在助手判断详情明确结束未明协调判断，保留原文与用量，后续另行决定是否重新判断。'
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
 private async perform(attempt:UnresolvedRouterAttempt|undefined,live:()=>boolean,checkOnly=false){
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
   const preview=await this.call<ControlPreview>('routerControlPreview',{sessionId,kind,...ref})
   if(!allowed())return false
   if(!preview||preview.sessionId!==sessionId||preview.kind!==kind||preview.attemptId!==ref?.attemptId||preview.batchId!==ref?.batchId||
    !this.enabled(preview)||!Array.isArray(preview.inputIds)||!preview.inputIds.length)throw Error('router_command_preview_stale')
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
 retry(live=enabled){return this.perform(undefined,live)}
 check(live=enabled){return this.perform(this.pending?.attempt,live,true)}
}

type Source={sessionId:string;store:AssistantStore;call:AssistantRecoveryCall}
function useStatus({sessionId,store,call}:Source){
 const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const active=assistantOnly(snapshot)&&snapshot.current===sessionId
 const [status,setStatus]=useState<RecoveryStatus>(),[error,setError]=useState(false),[revision,refresh]=useState(0)
 const wake=useRef<(()=>void)|undefined>(undefined)
 useEffect(()=>{
  if(!active)return
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined
  const read=async()=>{
   timer=undefined
   controller=new AbortController()
   const signal=controller.signal
   try{
    const result=await call<RecoveryStatus>('assistantTimeline',{sessionId,limit:1},signal)
    if(!stopped&&!signal.aborted){setStatus(result);setError(false)}
   }catch{if(!stopped&&!signal.aborted)setError(true)}
   finally{if(!stopped)timer=setTimeout(()=>void read(),4500)}
  }
  // A fresh task snapshot can wake an idle poll, but must not abort a slow
  // timeline read. Scope changes and explicit post-decision refreshes still do.
  wake.current=()=>{if(timer!==undefined){clearTimeout(timer);void read()}}
  void read()
  return ()=>{stopped=true;wake.current=undefined;controller?.abort();clearTimeout(timer)}
 },[sessionId,call,active,revision])
 useEffect(()=>wake.current?.(),[snapshot.data])
 return {status,error,refresh:()=>{refresh(n=>n+1);store.refresh()}}
}

type Notice=Source&{mounted:{subscribe:(fn:()=>void)=>()=>void;getSnapshot:()=>string|undefined};open:(sessionId:string,scope:string)=>boolean;outstanding:(scope:string)=>boolean}
function Summary(props:Notice&{scope:string}){
 const {status,error}=useStatus(props)
 const [failed,setFailed]=useState(false)
 const unknown=status?.unresolvedAttempts?.length??0,pending=status?.pendingCount??0
 if(!unknown&&!pending&&!error&&!props.outstanding(props.scope))return null
 return <section className="cluskit-todo" aria-label="助手判断状态" data-cluskit-session-ui>
  <div className="cluskit-todo-toggle">
   {error?<span role="status">判断状态暂时无法同步。</span>:<>
    {!unknown&&!pending&&<Tag tone="warning">待核对原回执</Tag>}
    {pending>0&&<Tag tone="quiet">{pending} 条待判断</Tag>}
    {unknown>0&&<Tag tone="warning">{unknown} 次待核对</Tag>}
   </>}
   <Button size="sm" onClick={()=>setFailed(!props.open(props.sessionId,props.scope))}>查看判断详情</Button>
  </div>
  {failed&&<p role="status" className="cluskit-feedback">暂时无法打开右栏详情。</p>}
 </section>
}

/** The composer and empty-session slot only observe. They never submit commands. */
export function AssistantRecovery(props:Notice){
 const {store,sessionId}=props
 const snapshot=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const mounted=useSyncExternalStore(props.mounted.subscribe,props.mounted.getSnapshot,props.mounted.getSnapshot)
 const scope=reviewScope(snapshot,mounted,sessionId)
 return scope?<Summary key={scope} {...props} scope={scope}/>:null
}

export function RecoveryDetails(props:Source&{requests:AssistantRecoveryRequests;live:()=>boolean}){
 const {requests}=props
 const {status,error,refresh}=useStatus(props)
 const [feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false)
 const alive=useRef(false),locked=useRef(false)
 useLayoutEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const live=()=>alive.current&&props.live()
 const unresolved=status?.unresolvedAttempts??[],pending=status?.pendingCount??0
 const disabled=busy||error||!status
 const act=async(attempt?:UnresolvedRouterAttempt)=>{
  if(disabled||locked.current||!live())return
  locked.current=true;setBusy(true);setFeedback('')
  try{
   const resolving=requests.outstanding?requests.outstanding==='resolve_unknown':!!attempt
   let accepted=requests.outstanding?await requests.check(live):attempt?await requests.reconcile(attempt,live):await requests.retry(live)
   for(let poll=0;!accepted&&requests.state==='queued'&&live()&&poll<5;poll++){
    await new Promise(done=>setTimeout(done,300))
    if(!live())return
    accepted=await requests.check(live)
   }
   if(!live())return
   if(!accepted)setFeedback('等待后台处理，请核对原回执。')
   else{
    setFeedback(resolving?'已结束这次未明判断，原文和用量记录已保留。需要继续时，请点击“继续判断”。':'已受理继续判断。')
    refresh()
   }
  }catch{if(live())setFeedback(requests.outstanding?'未收到明确回执，只核对原请求，不重复发送。':'判断依据已变化或未获授权，请核对后重新打开。')}
  finally{locked.current=false;if(live())setBusy(false)}
 }
 return <div className="cluskit-business-card" aria-busy={busy}>
  <header><strong>助手判断详情</strong>{pending>0&&<Tag tone="quiet">{pending} 条待判断</Tag>}{unresolved.length>0&&<Tag tone="warning">{unresolved.length} 次待核对</Tag>}</header>
  {unresolved.length>0&&<p>发送结果未确认，原文和用量已保留。结束核对后仍需明确继续。</p>}
  {error?<p role="status">判断状态暂时无法同步，已受理内容仍保留在本地。</p>:!status?<p role="status">正在核对判断状态…</p>:
   !pending&&!unresolved.length&&!requests.outstanding&&!feedback&&<p role="status">暂无待处理的判断。</p>}
  <footer>
   {requests.outstanding?<Button size="sm" disabled={disabled} onClick={()=>void act()}>核对原回执</Button>:<>
    {unresolved.map((attempt,index)=><Button key={attempt.attemptId} variant="outline" size="sm" disabled={disabled} onClick={()=>void act(attempt)}>结束第 {index+1} 次未明判断</Button>)}
    {pending>0&&<Button variant="outline" size="sm" disabled={disabled} onClick={()=>void act()}>{unresolved.length?'继续判断其他输入':'继续判断'}</Button>}
   </>}
  </footer>
  {feedback&&<p role="status">{feedback}</p>}
 </div>
}
