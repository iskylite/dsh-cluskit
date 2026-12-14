import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {RuntimeQuestion,RuntimeTaskView,TaskRuntime} from '@cluskit/plugin-ops-store'
import type {TaskItem} from '../src/contract.ts'
import {taskName,taskOption,assistantOnly,type AssistantStore,type Snapshot} from './model.ts'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction} from './ops-content-controls.tsx'
import type {RuntimeCall} from './runtime-task.tsx'

type Seed=ReturnType<TaskRuntime['previewChildWait']>
type Context={sessionId:string;view:RuntimeTaskView;question:RuntimeQuestion;scope:Snapshot;store:AssistantStore;call:RuntimeCall;answer:string;save:(send:()=>Promise<void>,signal:AbortSignal)=>void;busy:boolean}
const candidates=(s:Snapshot,parent:string)=>s.data?.items?.filter(i=>i.id!==parent&&i.controlIntent==='run'&&i.status==='active')??[]
// Local checks are display filters; only the owner preview and commit can attest
// to slot release, live contract, acyclic dependencies and exact assignment.
export function childScope(s:Snapshot,sessionId:string,view:RuntimeTaskView,q:RuntimeQuestion){
 const {taskId,controlRevision,revision}=view.task,item=s.data?.items?.find(i=>i.id===taskId)
 const wait=view.waits.filter(w=>w.state==='open'),run=view.runs.find(r=>r.runId===q.runId)
 if(!assistantOnly(s)||s.current!==sessionId||s.phase!=='ready'||!s.data?.assistantId||s.data.recovery.quarantined||
  !Number.isSafeInteger(s.data.bindingRevision)||s.data.recovery.generation!==q.generation||q.taskId!==taskId||q.controlRevision!==controlRevision||
  view.task.controlIntent!=='run'||view.task.status!=='waiting_user'||view.budget.unknown!==0||
  item?.status!=='waiting_user'||item.reason!=='input_required'||item.controlIntent!=='run'||item.controlRevision!==controlRevision||item.revision!==revision||
  wait.length!==1||wait[0]?.kind!=='user_input'||wait[0].targetRef!==q.questionId||wait[0].targetVersion!==q.version||
  !run?.assignmentId||run.state!=='waiting'||!run.fence||!candidates(s,taskId).length)return null
 return JSON.stringify([sessionId,s.data.assistantId,s.data.bindingRevision,q.generation,taskId,revision,controlRevision,q.questionId,q.version,q.runId,run.fence,wait[0].waitId])
}
const childKey=(t:TaskItem)=>JSON.stringify([t.id,t.revision,t.controlRevision])
export function ChildWait(props:Context){
 const {scope,question,busy}=props
 const [selected,select]=useState('')
 const items=candidates(scope,question.taskId),child=items.find(i=>childKey(i)===selected)
 useLayoutEffect(()=>{if(!child)select('')},[child])
 return <>
  <p><DshSelect label="选择子任务" align="start" pending={busy} value={selected} onChange={select}
    options={items.map(i=>({value:childKey(i),...taskOption(i)}))}/></p>
  {child&&<Runs key={selected} {...props} child={child}/>}
 </>
}
function Runs(props:Context&{child:TaskItem}){
 const {sessionId,child,call,busy}=props
 const [runs,setRuns]=useState<RuntimeTaskView['runs']>(),[selected,select]=useState('')
 useEffect(()=>{
  const c=new AbortController()
  void call<RuntimeTaskView>('runtimeTask',{sessionId,taskId:child.id,limit:20},c.signal).then(v=>{
   if(c.signal.aborted)return
   setRuns(v.task.taskId===child.id&&v.task.controlIntent==='run'&&v.task.status==='active'&&v.task.controlRevision===child.controlRevision&&
    v.task.revision===child.revision&&v.budget.unknown===0?v.runs.filter(r=>r.state==='queued'||r.state==='running'):[])
  },()=>{if(!c.signal.aborted)setRuns([])})
  return ()=>c.abort()
 },[sessionId,call,child.id,child.controlRevision,child.revision])
 if(!runs?.length)return <p role="status">{runs?'暂无可选的执行记录。':'正在读取执行记录…'}</p>
 return <>
  <p><DshSelect label="选择执行记录" align="start" pending={busy} value={selected} onChange={select}
   options={runs.map(r=>({value:r.runId,label:(r.state==='running'?'执行中':'排队中')+' · '+r.runId}))}/></p>
  {runs.some(r=>r.runId===selected)&&<Preview key={selected} {...props} expectedChildRunId={selected}/>}
 </>
}
function Preview({view,sessionId,child,question,expectedChildRunId,answer,busy,store,scope,call,save}:Context&{child:TaskItem;expectedChildRunId:string}){
 const [proof,setProof]=useState<Seed|null>(),active=useRef<AbortController|null>(null)
 const identity=childScope(scope,sessionId,view,question)
 const valid=()=>{
  const s=store.snapshot()
  return !!identity&&childScope(s,sessionId,view,question)===identity&&candidates(s,question.taskId).some(t=>childKey(t)===childKey(child))
 }
 const selection={sessionId,taskId:question.taskId,questionId:question.questionId,dependsOnTaskId:child.id,expectedChildRunId}
 useLayoutEffect(()=>{
  const c=new AbortController()
  active.current=c
  const off=store.subscribe(()=>{if(!valid()){c.abort();setProof(null)}})
  void call<Seed>('previewRuntimeChildWait',selection,c.signal).then(p=>{
   if(c.signal.aborted||!valid())return
   const expected={...selection,expectedRunId:question.runId,expectedVersion:question.version,expectedFence:view.runs.find(r=>r.runId===question.runId)?.fence,
    expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,expectedBindingRevision:scope.data?.bindingRevision,
    expectedGeneration:question.generation,expectedChildControlRevision:child.controlRevision}
   if(!p||Object.keys(p).length!==Object.keys(expected).length+2||Object.entries(expected).some(([k,v])=>p[k as keyof Seed]!==v)||
    !Number.isSafeInteger(p.requiredContractRevision)||p.requiredContractRevision<1||typeof p.requiredContractHash!=='string'||!/^[a-f0-9]{64}$/u.test(p.requiredContractHash)){
    setProof(null);return
   }
   setProof(p)
  },()=>{if(!c.signal.aborted)setProof(null)})
  return ()=>{off();c.abort()}
 },[store,call,identity,expectedChildRunId])
 if(!proof)return <p role="status">{proof===null?'无法确认依赖，请重新核对任务与执行记录。':'正在核对依赖…'}</p>
 const parent=scope.data?.items?.find(t=>t.id===view.task.taskId)
 const parentName=parent?taskName(parent):view.task.title
 const confirm=()=>{
  const signal=active.current?.signal
  if(!signal||signal.aborted||!valid()||!answer.trim())return
  save(async()=>{
   // Each question version has exactly one answer, even if the ACK is lost.
   const requestKey='park:'+proof.questionId+':'+proof.expectedVersion
   const result=await call<{questionId:string;successorRunId:string|null;duplicate:boolean}>('parkRuntimeChildWait',{...proof,answer,requestKey},signal)
   if(result?.questionId!==question.questionId||result.successorRunId!==null||typeof result.duplicate!=='boolean')throw Error('invalid_child_receipt')
  },signal)
 }
 return <>
  <p>等待「{taskName(child)}」修订 {proof.requiredContractRevision} 的成果通过验收。启动或执行结束不算验收。</p>
  <footer><ConfirmAction variant="primary" disabled={busy||!answer.trim()} onConfirm={confirm} confirmation={{
   key:JSON.stringify([proof,answer]),title:'确认等待子任务验收',confirmLabel:'确认答复并等待',
   description:'将向「'+parentName+'」答复：'+answer+'。等待「'+taskName(child)+'」修订 '+proof.requiredContractRevision+' 的成果通过验收。执行编号：'+expectedChildRunId}}>核对答复和依赖</ConfirmAction></footer>
 </>
}
