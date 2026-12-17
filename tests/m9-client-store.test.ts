import {afterEach,expect,it,vi} from 'vitest'
import {AssistantStore,UiCallError,assistantOnly,watchDisplayRetirement,childLabel,counts,failedTask,failureSummary,islandStatus,taskLabel,retryAssistantOpen,waitForProjection} from '../packages/plugin-ops-ui/client/model.ts'
import type {TaskItem,UiState} from '../packages/plugin-ops-ui/src/contract.ts'
const base:UiState={assistantSessionId:'ops',pendingCount:0,recovery:{quarantined:false,generation:1}}
const empty={mode:'staged_routing',router:null,worker:null,eval:null} as const
const valid={...base,items:[],policy:{active:empty,effectiveNext:empty,revision:1}}
const update=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve()}
afterEach(()=>vi.useRealTimers())
it('M9 scope fence discards late assistant responses and removes session UI immediately on navigation',async()=>{
 vi.useFakeTimers()
 const pending:{id:string|null;signal:AbortSignal;finish:(state:UiState)=>void}[]=[]
 const store=new AssistantStore((id,signal)=>new Promise(finish=>pending.push({id,signal,finish})),100)
 const snapshots:boolean[]=[]
 store.subscribe(()=>snapshots.push(assistantOnly(store.snapshot())))
 try{
  store.select('ops');expect(assistantOnly(store.snapshot())).toBe(false)
  pending[0]!.finish(valid);await update()
  expect(assistantOnly(store.snapshot())).toBe(true)
  await vi.advanceTimersByTimeAsync(100)
  expect(pending[1]?.id).toBe('ops')
  store.select('plain')
  expect(pending[1]?.signal.aborted).toBe(true)
  expect(assistantOnly(store.snapshot())).toBe(false)
  pending[1]!.finish(valid);pending[2]!.finish(base);await update()
  expect(assistantOnly(store.snapshot())).toBe(false)
  expect(snapshots).toEqual([false,true,false,false])
  await vi.advanceTimersByTimeAsync(100)
  expect(pending[3]?.id).toBe('plain')
  store.close()
  expect(pending[3]?.signal.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(500)
  expect(pending).toHaveLength(4)
 }finally{store.close()}
})
it('projects the acknowledged next policy immediately and ignores superseded reads while the next refresh is pending',async()=>{
 const source={...valid,assistantId:'logical',bindingRevision:4},receipt={...source.policy,revision:2,effectiveNext:{...empty,mode:'single_model' as const}}
 const reads:((data:UiState)=>void)[]=[]
 const store=new AssistantStore(()=>new Promise(resolve=>reads.push(resolve)))
 try{
  store.select('ops');reads[0]!(source);await update()
  const origin=store.snapshot()
  store.refresh()
  store.policyReceipt(origin,'single_model',receipt)
  store.refresh()
  reads[1]!(source);await update()
  expect(store.snapshot().data).toEqual({...source,policy:receipt})
  expect(store.snapshot().data?.policy?.active.mode).toBe('staged_routing')
  const newer={...source,policy:{...receipt,revision:3,effectiveNext:{...empty,mode:'deterministic_only' as const}}}
  reads[2]!(newer);await update()
  store.policyReceipt(origin,'single_model',receipt)
  expect(store.snapshot().data).toEqual(newer)
 }finally{store.close()}
})
it('never projects a policy receipt across a different session, binding, logical assistant, generation or quarantine',async()=>{
 const source={...valid,assistantId:'logical',bindingRevision:4},receipt={...source.policy,revision:2,effectiveNext:{...empty,mode:'single_model' as const}}
 let response:UiState=source
 const store=new AssistantStore(async()=>response)
 try{
  store.select('ops');await update()
  const origin=store.snapshot()
  store.policyReceipt(origin,'single_model',{...receipt,revision:3})
  store.policyReceipt(origin,'deterministic_only',receipt)
  expect(store.snapshot()).toBe(origin)
  for(const changed of [{bindingRevision:5},{assistantId:'other'},{recovery:{generation:2,quarantined:false}},
   {recovery:{generation:1,quarantined:true}},{assistantSessionId:'replacement'}]){
   response={...source,...changed};store.refresh();await update()
   const previous=store.snapshot()
   store.policyReceipt(origin,'single_model',receipt)
   expect(store.snapshot()).toBe(previous)
  }
  store.select('ordinary');await update()
  const ordinary=store.snapshot()
  store.policyReceipt(origin,'single_model',receipt)
  expect(store.snapshot()).toBe(ordinary)
 }finally{store.close()}
})
it('M9 reconciled status copy distinguishes in-flight cancellation, paused remote, missing receipts and ended children',()=>{
 const task=(o:Partial<TaskItem>):TaskItem=>({id:'t',title:'s',status:'active',accepted:false,reason:'queued',controlIntent:'run',controlRevision:1,anchorTurnId:null,revision:1,updatedAt:0,children:[],...o})
 const child={id:'op',label:'reconciled',kind:'operation',status:'remote_running'} as const
 expect(taskLabel(task({controlIntent:'pause',children:[child]})).text).toBe('已暂停新工作 · 在途继续')
 for(const reason of ['run_failed','waiting_dependencies','budget_exhausted']){
  expect(failedTask(task({status:'interrupted',reason}))).toBe(true)
  expect(failedTask(task({status:'active',reason}))).toBe(false)
 }
 expect(failedTask(task({status:'interrupted',reason:'reconciliation_required'}))).toBe(false)
 expect(failureSummary('未接通所需资源检查器')).toBe('未接通所需资源检查器')
 expect(failureSummary('Worker 未完成本次认知段（delivery）：private_error')).toBe('投递输入时发生错误，本次执行未完成。')
 expect(failureSummary('token: private')).not.toContain('private')
 expect(islandStatus(task({controlIntent:'pause',children:[child]}))).toBe('running')
 expect(taskLabel(task({status:'completed'})).text).toBe('已完成')
 expect(taskLabel(task({status:'completed',accepted:true})).text).toBe('已验收')
 expect(taskLabel(task({controlIntent:'stop'})).text).toBe('正在停止')
 expect(childLabel(child)).toEqual({text:'远端运行中',tone:'blue'})
 expect(childLabel({...child,status:'ended'}).text).toBe('已结束')
 expect(childLabel({...child,status:'unknown'}).text).toBe('待核对')
 expect(counts([task({status:'completed',accepted:true}),task({reason:'running'}),task({status:'waiting_user'})])).toEqual({accepted:1,running:1,pending:1})
})

it('M9 native readiness wait starts no operation while reconnecting and cancels on actual navigation',async()=>{
 vi.useFakeTimers()
 const listeners=new Set<()=>void>(),subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}}
 let state:'connecting'|'connected'='connecting',sequence:number|undefined,calls=0
 const controller=new AbortController(),signal=controller.signal
 const ready=async()=>{await waitForProjection([{subscribe}],()=>state==='connected'&&sequence!==undefined,signal,1000,'not-ready');return sequence!}
 const first=retryAssistantOpen({waitReady:ready,currentGeneration:()=>sequence,signal,async operation(){calls++;return 'assistant'}})
 await vi.advanceTimersByTimeAsync(40)
 expect(calls).toBe(0);expect(listeners.size).toBe(1)
 sequence=2;state='connected';for(const notify of listeners)notify()
 await expect(first).resolves.toBe('assistant')
 expect(calls).toBe(1);expect(listeners.size).toBe(0)
 state='connecting';sequence=undefined
 const stop=retryAssistantOpen({waitReady:ready,currentGeneration:()=>sequence,signal,async operation(){calls++;return 'assistant'}})
 const rejected=expect(stop).rejects.toThrow()
 controller.abort()
 await rejected
 expect(calls).toBe(1);expect(listeners.size).toBe(0)
})
it('M9 retries only bounded transient fetch errors, never any business failure or unknown internal error',async()=>{
 vi.useFakeTimers()
 const signal=new AbortController().signal
 let sends=0,polls=0
 const waitReady=async()=>++polls
 const input={signal,waitReady,currentGeneration:()=>polls}
 const attempt=retryAssistantOpen({...input,async operation(){
  sends++
  if(sends<3)throw new Error('transport failure for /api/cluskit.ui/openAssistant: HTTP 503')
  return 'existing-unique-id'
 }})
 await vi.advanceTimersByTimeAsync(600)
 await expect(attempt).resolves.toBe('existing-unique-id')
 expect({sends,polls}).toEqual({sends:3,polls:3})
 for(const exception of [new UiCallError('gateway/internal'),new UiCallError('ops_ui_owner_required'),new Error('transport failure for /api/cluskit.ui/openAssistant: HTTP 403')]){
  const before=sends
  await expect(retryAssistantOpen({...input,async operation(){sends++;throw exception}})).rejects.toBe(exception)
  expect(sends).toBe(before+1)
 }
})

it('M9 keeps a paused waiting task visible in the pending total without duplicating the primary status',()=>{
 const task:TaskItem={id:'dual',title:'确认报告',status:'waiting_user',reason:'acceptance_required',controlIntent:'pause',
  controlRevision:4,anchorTurnId:null,revision:7,updatedAt:0,children:[]}
 expect(counts([task]).pending).toBe(1)
 expect(taskLabel(task)).toEqual({text:'已暂停',tone:'amber',secondary:'待确认'})
 expect(taskLabel({...task,children:[{id:'op',label:'远端',kind:'operation',status:'remote_running'}]})).toEqual({
  text:'已暂停新工作 · 在途继续',tone:'amber',secondary:'待确认'})
 expect(taskLabel({...task,controlIntent:'run',reason:'input_required',discoveryStage:'settled'}).text).toBe('已处理 · 待答复')
 expect(taskLabel({...task,controlIntent:'run'})).toEqual({text:'待验收',tone:'amber'})
 expect(taskLabel({...task,status:'active',reason:'running'})).toEqual({text:'已暂停',tone:'amber'})
 expect(taskLabel({...task,status:'interrupted',reason:'reconciliation_required'})).toEqual({text:'待核对',tone:'amber'})
 expect(taskLabel({...task,status:'completed',accepted:true})).toEqual({text:'已验收',tone:'green'})
 expect(taskLabel({...task,status:'cancelled'})).toEqual({text:'已取消',tone:'gray'})
})

it('reveals a retired native session once, only after witnessing this panel’s authoritative binding and its replacement',async()=>{
 const bound={...valid,assistantId:'logical',bindingRevision:7}
 const retired={...base,assistantId:'logical',assistantSessionId:'new',bindingRevision:8}
 let active=true,next:UiState|null=retired
 const reveal=vi.fn(),store=new AssistantStore(async()=>{if(!next)throw Error('offline');return next})
 const stop=watchDisplayRetirement(store,'ops',()=>active,reveal)
 const observe=async(value:UiState|null)=>{next=value;store.refresh();await update()}
 try{
  store.select('ops');await update()
  expect(reveal).not.toHaveBeenCalled()
  await observe(bound);await observe(null)
  await observe({...retired,assistantId:'other'})
  await observe({...retired,bindingRevision:7})
  await observe({...retired,recovery:{generation:1,quarantined:true}})
  await observe({...retired,recovery:{generation:2,quarantined:false}})
  await observe({...retired,items:[]})
  active=false;await observe(retired)
  expect(reveal).not.toHaveBeenCalled()
  active=true;await observe(retired);await observe(retired)
  expect(reveal).toHaveBeenCalledTimes(1)
 }finally{stop();store.close()}
})
