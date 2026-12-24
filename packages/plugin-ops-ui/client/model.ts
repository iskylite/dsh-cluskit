import type { TaskChild, TaskItem, UiState } from '../src/contract.ts'
import type { PolicyMode, PolicyState } from '../src/policy.ts'
import { emitUiInvalidation } from './ui-invalidation.ts'

export interface Snapshot {
 readonly current:string|null
 readonly data:UiState|null
 readonly phase:'loading'|'ready'|'disconnected'
}
export type StateReader=(session:string|null,signal:AbortSignal)=>Promise<UiState>
export function assistantOnly(state:Snapshot):boolean {
 return state.current!==null&&state.data?.assistantSessionId===state.current&&state.data.items!==undefined&&state.data.policy!==undefined
}
/** One polling request per selection. A late reply never mounts UI into another Session. */
export class AssistantStore {
 private snap:Snapshot={current:null,data:null,phase:'loading'}
 private readonly listeners=new Set<()=>void>()
 private controller:AbortController|undefined
 private timer:ReturnType<typeof setTimeout>|undefined
 private stopped=false
 private lastUiChangeSeq:number|undefined
 constructor(private readonly read:StateReader,private readonly delay=4500){}
 snapshot=()=>this.snap
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)}}
 private emit(next:Snapshot){this.snap=next;for(const fn of this.listeners)fn()}
 select(current:string|null){
  if(this.snap.current===current&&this.controller!==undefined)return
  const data=this.snap.data
  this.emit({current,data:data?{assistantSessionId:data.assistantSessionId,recovery:data.recovery,pendingCount:data.pendingCount}:null,phase:'loading'})
  this.refresh()
 }
 opened(id:string){
  const state=this.snap.data
  this.emit({...this.snap,data:{assistantSessionId:id,pendingCount:state?.pendingCount??0,recovery:state?.recovery??{quarantined:false,generation:0}}})
 }
 /** Project only the server's successful staged policy. The receipt is
  * not authority to replace a binding, clear quarantine or activate a turn.
  * The caller still refreshes the complete snapshot after this projection. */
 policyReceipt(origin:Snapshot,mode:PolicyMode,receipt:PolicyState){
  const now=this.snap,before=origin.data,data=now.data
  if(this.stopped||origin.phase!=='ready'||now.phase!=='ready'||!assistantOnly(origin)||!assistantOnly(now)||
   !before?.policy||!data?.policy||origin.current!==now.current||
   !before.assistantId||before.assistantId!==data.assistantId||
   !Number.isSafeInteger(before.bindingRevision)||before.bindingRevision!==data.bindingRevision||
   before.recovery.quarantined||data.recovery.quarantined||before.recovery.generation!==data.recovery.generation||
   before.policy.revision!==data.policy.revision||receipt.revision!==data.policy.revision+1||
   receipt.effectiveNext.mode!==mode)return
  this.emit({...now,data:{...data,policy:receipt}})
 }
 refresh=()=>{
  this.controller?.abort()
  if(this.timer!==undefined)clearTimeout(this.timer)
  if(this.stopped)return
  const control=new AbortController(),current=this.snap.current
  this.controller=control
  void this.read(current,control.signal).then(data=>{
   if(!control.signal.aborted&&this.controller===control){
    const nextSeq=typeof data.uiChangeSeq==='number'?data.uiChangeSeq:undefined
    const prevSeq=this.lastUiChangeSeq
    if(nextSeq!==undefined)this.lastUiChangeSeq=nextSeq
    this.emit({current,data,phase:'ready'})
    if(prevSeq!==undefined&&nextSeq!==undefined&&nextSeq>prevSeq){
     emitUiInvalidation({domains:['all'],...(current?{sessionId:current}:{}),seq:nextSeq})
    }
   }
  },()=>{
   if(!control.signal.aborted&&this.controller===control)this.emit({...this.snap,phase:'disconnected'})
  }).finally(()=>{
   if(!control.signal.aborted&&this.controller===control)this.timer=setTimeout(this.refresh,this.delay)
  })
 }
 close(){
  this.stopped=true
  this.controller?.abort()
  if(this.timer!==undefined)clearTimeout(this.timer)
  this.listeners.clear()
 }
}
// A missing policy, stale response or disconnect is not proof of retirement.
// Require a live panel and two authoritative snapshots of the same owner.
export function watchDisplayRetirement(store:AssistantStore,id:string,active:()=>boolean,reveal:()=>void){
 let origin:{assistantId:string;revision:number;generation:number}|undefined
 const stop=store.subscribe(()=>{
  const state=store.snapshot(),data=state.data
  if(state.current!==id||state.phase!=='ready'||!data?.assistantId||!data.assistantSessionId||
   data.recovery.quarantined||data.bindingRevision===undefined||!Number.isSafeInteger(data.bindingRevision)||!active())return
  if(data.assistantSessionId===id){
   if(assistantOnly(state))origin={assistantId:data.assistantId,revision:data.bindingRevision,generation:data.recovery.generation}
   return
  }
  if(!origin||origin.assistantId!==data.assistantId||origin.generation!==data.recovery.generation||
   data.bindingRevision<=origin.revision||data.policy!==undefined||data.items!==undefined)return
  stop()
  reveal()
 })
 return stop
}
// A display hint only. Selection and draft hydration always use the
// original task id, revision and control revision, never this caption.
type NamedTask=Pick<TaskItem,'id'|'title'|'titleOrdinal'|'code'>
export function taskCodeOf(t?:{id?:string;code?:string}|null):string{
 if(t?.code)return t.code
 return t?.id?t.id.slice(-6):''
}
export function taskName(t:NamedTask,compact=false){
 if(!t.titleOrdinal)return t.title
 const letters=Array.from(t.title)
 const title=compact&&letters.length>14?letters.slice(0,13).join('')+'…':t.title
 return title+' · '+t.titleOrdinal
}
export function taskOption(t:NamedTask){
 return {label:taskName(t,true),title:taskName(t)+' · #'+t.id}
}
export type TaskTone='blue'|'amber'|'green'|'gray'|'red'
export interface TaskLabel {text:string;tone:TaskTone;secondary?:'远端待核对'}
export function failedTask(t:TaskItem){
 return t.status==='interrupted'&&(t.reason.endsWith('failed')||t.reason==='waiting_dependencies'||t.reason==='budget_exhausted')
}
export function failureSummary(summary:string){
 const text=summary.trim()
 if(!text)return '未能完成本次执行，请检查执行记录。'
 const phase=/^Worker (?:未完成本次认知段|异常终止)（(admission|workspace|session_lookup|agent_setup|delivery|turn)）/.exec(text)?.[1]
 const stages:Record<string,string>={admission:'任务准入',workspace:'准备工作区',session_lookup:'读取会话',agent_setup:'初始化执行环境',delivery:'投递输入',turn:'执行请求'}
 if(phase)return stages[phase]+'时发生错误，本次执行未完成。'
 if(/[\p{Cc}\p{Cf}]/u.test(text))return '未能完成本次执行，报告包含不可安全展示的控制字符。'
 const redacted=text
  .replace(/(?:bearer\s+|(?:password|passwd|token|api[_-]?key|secret|credential|access.?key)\s*[:=]\s*)[^\s,;]+/giu,'[已脱敏]')
  .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,'[已脱敏]')
 return redacted.slice(0,2000)
}
export function taskLabel(t:TaskItem):TaskLabel {
 if(t.controlIntent==='stop'){
  const pending=t.children.some(c=>c.kind==='operation'&&c.remoteJobId&&['unknown','awaiting_confirmation','dispatched','remote_running','running','queued','accepted'].includes(c.status))
  return {text:t.status==='cancelled'?'已取消':'正在停止',tone:'gray',...pending?{secondary:'远端待核对' as const}:{}}
 }
 if(t.status==='cancelled')return {text:'已取消',tone:'gray'}
 if(t.displayState){
  const s=t.displayState
  return {text:s.badgeText,tone:s.tone}
 }
 if(t.status==='completed')return {text:'已完成',tone:'green'}
 if(t.reason==='reconciliation_required'&&!(t.status==='waiting_user'&&t.controlIntent==='pause'))return {text:'待核对',tone:'amber'}
 if(t.controlIntent==='pause'){
  const text=t.children.some(c=>['running','dispatched','remote_running'].includes(c.status))?'已暂停（执行中的步骤继续跑完）':'已暂停'
  // A pause freezes new work, not the owner's pending decision. Never infer
  // waiting_user from amber tone, a running child or the aggregate count.
  return {text,tone:'amber'}
 }
 if(t.status==='waiting_user'){
  const text=t.discoveryStage?
   ({review:'待核对计划',waiting:'等待扫描回执',ready:'待纳管确认',settled:'已处理 · 待补充答复'})[t.discoveryStage]:'待补充答复'
  return {text,tone:'amber'}
 }
 if(t.status==='interrupted')return {text:failedTask(t)?'执行失败':'已中断',tone:'red'}
 if(t.reason==='queued'||t.reason==='waiting_dependencies')return {text:'排队中',tone:'gray'}
 return {text:'进行中',tone:'blue'}
}
export function childLabel(t:TaskChild):TaskLabel {
 switch(t.status){
  case 'completed':case 'succeeded':case 'done':return {text:'已完成',tone:'green'}
  case 'ended':return {text:'已结束',tone:'gray'}
  case 'failed':case 'error':return {text:'失败',tone:'red'}
  case 'unknown':case 'reconciliation_required':case 'awaiting_confirmation':return {text:'待核对',tone:'amber'}
  case 'dispatched':case 'running':case 'active':case 'remote_running':return {text:t.kind==='operation'?'远端运行中':'运行中',tone:'blue'}
  case 'cancelled':case 'aborted':case 'interrupted': return {text:'已停止',tone:'gray'}
  default:return {text:'等待执行',tone:'gray'}
 }
}
export function islandStatus(t:TaskItem):'queued'|'running'|'stopping'|'done'|'failed'|'inactive' {
 if(t.status==='completed'||t.status==='cancelled')return 'done'
 if(t.controlIntent==='stop')return 'stopping'
 if(t.controlIntent==='pause')return t.children.some(c=>['running','dispatched','active','remote_running'].includes(c.status))?'running':'inactive'
 if(t.status==='interrupted')return 'failed'
 if(t.status==='waiting_user')return 'queued'
 return t.reason==='queued'||t.reason==='waiting_dependencies'?'queued':'running'
}
export function counts(items:readonly TaskItem[]){
 return {accepted:items.filter(x=>x.accepted).length,
  running:items.filter(x=>islandStatus(x)==='running').length,
  pending:items.filter(x=>x.status==='waiting_user'||x.reason==='reconciliation_required').length}
}
export const policyLabels:Record<PolicyMode,string>={staged_routing:'智能路由',single_model:'单模型'}

interface ObservableSource {
 subscribe(listener:()=>void):()=>void
}
export function waitForProjection(sources:readonly ObservableSource[],predicate:()=>boolean,signal:AbortSignal,timeoutMs:number,timeoutCode:string):Promise<void>{
 return new Promise((resolve,reject)=>{
  let settled=false
  let timer:ReturnType<typeof setTimeout>|undefined
  const unsubscribers:(()=>void)[]=[]
  const finish=(error?:unknown)=>{
   if(settled)return
   settled=true
   if(timer!==undefined)clearTimeout(timer)
   signal.removeEventListener('abort',abort)
   for(const unsubscribe of unsubscribers)unsubscribe()
   if(error!==undefined)reject(error);else resolve()
  }
  const abort=()=>finish(signal.reason??new Error('navigation_cancelled'))
  const read=()=>{if(predicate())finish()}
  if(signal.aborted){abort();return}
  if(predicate()){finish();return}
  timer=setTimeout(()=>finish(new Error(timeoutCode)),timeoutMs)
  signal.addEventListener('abort',abort,{once:true})
  for(const source of sources){
   if(settled)break
   const off=source.subscribe(read)
   if(settled)off();else unsubscribers.push(off)
  }
  read()
 })
}
export class UiCallError extends Error {
 constructor(readonly code:string){super(code)}
}
/** Browser fetch's declared transport failures; never fold auth/DB/business errors into retries. */
export function transientOpenError(error:unknown,generationChanged:boolean):boolean {
 if(error instanceof UiCallError){
  return error.code==='gateway/cancelled'&&generationChanged
 }
 if(error instanceof TypeError&&/^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|fetch failed)$/i.test(error.message))return true
 return error instanceof Error&&/^transport failure for \/api\/cluskit\.ui\/openAssistant: HTTP (502|503|504)$/.test(error.message)
}
export async function retryAssistantOpen<T>(input:{
 waitReady:()=>Promise<number>;currentGeneration:()=>number|undefined;operation:()=>Promise<T>;signal:AbortSignal
}):Promise<T>{
 for(let attempt=0;attempt<3;attempt++){
  input.signal.throwIfAborted()
  const generation=await input.waitReady()
  input.signal.throwIfAborted()
  try{return await input.operation()}catch(e){
   input.signal.throwIfAborted()
   if(attempt===2||!transientOpenError(e,generation!==input.currentGeneration()))throw e
   await new Promise<void>((resolve,reject)=>{
    const settled=()=>{input.signal.removeEventListener('abort',aborted);resolve()}
    const timer=setTimeout(settled,attempt===0?120:350)
    const aborted=()=>{clearTimeout(timer);input.signal.removeEventListener('abort',aborted);reject(input.signal.reason)}
    if(input.signal.aborted)aborted();else input.signal.addEventListener('abort',aborted,{once:true})
   })
  }
 }
 throw new Error('assistant_connection_unavailable')
}
