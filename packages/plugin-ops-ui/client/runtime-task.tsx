import {OpsMarkdown} from './ops-markdown.tsx'
import {normalizeEscapedNewlines} from '../src/markdown-normalize.ts'
import {ScheduleObservation} from './schedule-observation.tsx'
import {useLayoutEffect,useEffect,useId,useRef,useState,useSyncExternalStore,type ReactNode} from 'react'
import {Button,Modal,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {RuntimeQuestion,RuntimeTaskView,RuntimeWaitView,TaskRuntime} from '@cluskit/plugin-ops-store'
import {taskName,failureSummary,assistantOnly,type AssistantStore,type Snapshot} from './model.ts'
import {ChildWait,childScope} from './child-wait.tsx'
import {ConfirmAction,OpsDisclosure,OpsTextArea} from './ops-content-controls.tsx'
import {ActionTaskPanel} from './action-task.tsx'
import type {ActionTaskMethod} from './action-task-model.ts'
import type {PublicStream,StreamSnapshot} from './assistant-live.ts'
import {DualPromptCard} from './task-detail/DualPromptCard.tsx'
import {TaskFilesCard,type TaskFileItem} from './task-detail/TaskFilesCard.tsx'
import './biz-cards.css'

function Fields({rows}:{rows:readonly [string,React.ReactNode][]}){return <dl className="cluskit-card-facts">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
type Method=ActionTaskMethod|'publishAssistantSchedule'|'disableAssistantSchedule'|'previewRuntimeChildWait'|'parkRuntimeChildWait'|'runtimeChildReconfirmation'|'reconfirmRuntimeChildWait'|'runtimeTask'|'answerRuntimeQuestion'|'wakeRuntime'|'handbackAssistantInput'|'assistantStreams'
export type RuntimeCall=<T>(method:Method,request:object,signal?:AbortSignal)=>Promise<T>
const runLabels:Record<string,string>={queued:'排队中',running:'执行中',waiting:'等待条件',result_pending:'结果待应用',completed:'本段已结束',failed:'未能处理',interrupted:'已暂停/等待处理',cancelled:'已停止'}
function reason(error:unknown){
 const code=error instanceof Error?error.message:''
 if(/unsettled|unhandled|unsatisfied/u.test(code))return '还有未完成的工作，请核对事项后再提交。'
 if(/stale|revision|changed|superseded|not_admissible/u.test(code))return '事项已变化，请核对最新记录后再提交。'
 if(/quarantine/u.test(code))return '恢复隔离期间暂不能提交。'
 if(/scope|owner|forbidden|unauthorized/u.test(code))return '当前入口没有该事项的操作权限。'
 return '未收到操作回执，内容已保留。重试会核对同一请求。'
}
function Question({question,view,sessionId,call,disabled,refresh,onSaved,scope,store,eligible}:{scope:Snapshot;store:AssistantStore;eligible:boolean;question:RuntimeQuestion;view:RuntimeTaskView;sessionId:string;call:RuntimeCall;disabled:boolean;refresh:()=>void;onSaved:()=>void}){
 const id=useId(),[answer,setAnswer]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
 const locked=useRef(false),request=useRef<{fingerprint:string;key:string}|undefined>(undefined),alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const [waiting,setWaiting]=useState(false)
 const [promptExpanded,setPromptExpanded]=useState(false)
 useEffect(()=>{setPromptExpanded(false)},[question.questionId,question.version])
 const binding=eligible?childScope(scope,sessionId,view,question):null
 const submit=async(park?:()=>Promise<void>,signal?:AbortSignal)=>{
  if(waiting!==!!park||signal?.aborted)return
  if(locked.current||disabled||!answer.trim())return
  locked.current=true;setBusy(true);setMessage('')
  try{
   if(park)await park()
   else{
    const fingerprint=JSON.stringify([question.questionId,question.version,view.task.revision,view.task.controlRevision,answer])
    if(request.current?.fingerprint!==fingerprint)request.current={fingerprint,key:crypto.randomUUID()}
    await call('answerRuntimeQuestion',{sessionId,questionId:question.questionId,expectedVersion:question.version,
     expectedRevision:view.task.revision,expectedControlRevision:view.task.controlRevision,requestKey:request.current.key,answer})
   }
   if(alive.current&&!signal?.aborted){setAnswer('');setMessage('答复已保存。');onSaved()}
  }catch(error){if(alive.current&&!signal?.aborted){setMessage(reason(error));refresh()}}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 const normalizedPrompt=normalizeEscapedNewlines(question.prompt)
 const firstLine=normalizedPrompt.split(/\r?\n/u)[0]?.trim()||normalizedPrompt.trim()
 const plainFirstLine=firstLine.replace(/`([^`]+)`/g,'$1').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
 const sentenceEnd=plainFirstLine.search(/[。？！；]/u)
 const shortHeading=sentenceEnd>0&&sentenceEnd<=72?plainFirstLine.slice(0,sentenceEnd+1):plainFirstLine.length>72?plainFirstLine.slice(0,72).replace(/[，、；：,\s（(]+$/u,'')+'…':plainFirstLine
 const hasLongPrompt=normalizedPrompt.length>120||normalizedPrompt.includes('\n')
 return <section className="cluskit-card-frame">
  <form className="cluskit-business-card cluskit-answer-focus-card" aria-labelledby={id+'-prompt'} method="post" aria-busy={busy} onSubmit={event=>{event.preventDefault();void submit()}}>
   <header className="cluskit-iq-head">
    <h3 id={id+'-prompt'}>{hasLongPrompt?'待补充答复':normalizedPrompt}</h3>
    <Tag tone="warning">与主对话同步</Tag>
   </header>
   {hasLongPrompt&&<div className="cluskit-answer-prompt">
    {promptExpanded
     ?<div className="cluskit-answer-prompt-full"><OpsMarkdown text={question.prompt}/></div>
     :<p className="cluskit-answer-summary">{shortHeading}</p>}
    <Button type="button" size="sm" variant="ghost" className="cluskit-answer-prompt-toggle"
     aria-expanded={promptExpanded} onClick={()=>setPromptExpanded(v=>!v)}>
     {promptExpanded?'收起':'展开全文'}
    </Button>
   </div>}
   {question.options.length?<div className="cluskit-iq-options" role="group" aria-label="选择答复">
    {question.options.map((option,idx)=>{
     const active=answer===option
     return <Button key={option} type="button" size="sm" variant={active?'primary':'outline'} disabled={disabled||busy}
      className={`cluskit-iq-option${active?' is-selected':''}`}
      onClick={()=>{setAnswer(option);setMessage('')}}>
      <span className="cluskit-iq-radio" aria-hidden="true"/>
      <span className="cluskit-iq-option-text"><b>{idx+1}.</b> {option}</span>
     </Button>
    })}
   </div>
    :<p><label htmlFor={id+'-answer'}>补充信息</label><OpsTextArea id={id+'-answer'} name="answer" value={answer} required maxLength={2000} rows={3} readOnly={busy} disabled={disabled}
     aria-describedby={message?id+'-status':undefined} onChange={event=>{setAnswer(event.target.value);setMessage('')}}/></p>}
   {view.task.controlIntent==='pause'&&<p>任务已暂停；答复会保存，恢复后继续。</p>}
   {waiting&&(binding?<ChildWait key={binding} {...{sessionId,scope,view,question,call,store,answer,busy}} save={(send,signal)=>void submit(send,signal)}/>:<p role="status">当前无法设置等待，请核对任务状态。</p>)}
   <footer>{(waiting||binding)&&<Button type="button" variant="outline" disabled={disabled||busy} onClick={()=>setWaiting(!waiting)}>{waiting?'返回普通答复':'等待子任务验收'}</Button>}
   {!waiting&&<Button variant="primary" type="submit" disabled={disabled||busy||!answer.trim()}>{busy?'正在保存…':'提交答复'}</Button>}</footer>
   {message&&<p id={id+'-status'} role="status">{message}</p>}
  </form>
 </section>
}

type ChildProof=NonNullable<ReturnType<TaskRuntime['childReconfirmation']>>
const proofKeys=['sessionId','taskId','waitId','answerDigest','expectedRevision','expectedControlRevision','expectedGeneration',
 'expectedBindingRevision','dependsOnTaskId','requiredContractRevision','reportId','expectedReportSha256'] satisfies (keyof ChildProof)[]
/** Resume changes the control revision; it does not grant a new decision.
 * An open dependency is only a read hint, never the authority to continue. */
function ChildReview({sessionId,view,wait,scope,store,call,refresh}:{sessionId:string;view:RuntimeTaskView;wait:RuntimeWaitView;scope:Snapshot;store:AssistantStore;call:RuntimeCall;refresh:()=>void}){
 const [proof,setProof]=useState<ChildProof|null|undefined>(undefined),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
 const active=useRef<AbortController|null>(null),locked=useRef(false)
 const {taskId,revision,controlRevision}=view.task
 const current=scope.data!
 const valid=()=>{
  const s=store.snapshot(),item=s.data?.items?.find(t=>t.id===taskId)
  return s.phase==='ready'&&assistantOnly(s)&&s.current===sessionId&&s.data?.assistantId===current.assistantId&&
   s.data?.bindingRevision===current.bindingRevision&&s.data?.recovery.generation===current.recovery.generation&&!s.data?.recovery.quarantined&&
   item?.status==='waiting_user'&&item.reason==='input_required'&&item.controlIntent==='run'&&item.controlRevision===controlRevision&&item.revision===revision
 }
 useLayoutEffect(()=>{
  const c=new AbortController()
  active.current=c
  const off=store.subscribe(()=>{if(!valid())c.abort()})
  return ()=>{off();c.abort()}
 },[store,call])
 useEffect(()=>{
  const abort=new AbortController()
  void call<ChildProof|null>('runtimeChildReconfirmation',{sessionId,taskId},abort.signal).then(p=>{
   if(abort.signal.aborted||active.current?.signal.aborted||!valid())return
   if(!p||Object.keys(p).length!==proofKeys.length||!proofKeys.every(k=>Object.hasOwn(p,k))||p.sessionId!==sessionId||p.taskId!==taskId||p.waitId!==wait.waitId||p.dependsOnTaskId!==wait.targetRef||
     p.requiredContractRevision!==wait.targetVersion||p.expectedRevision!==revision||p.expectedControlRevision!==controlRevision||
     p.expectedBindingRevision!==current.bindingRevision||p.expectedGeneration!==current.recovery.generation||
     typeof p.reportId!=='string'||!p.reportId.trim()||p.reportId.length>250||/[\x00-\x20\x7f]/u.test(p.reportId)||
     ![p.expectedReportSha256,p.answerDigest].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v))){
    setProof(null);return
   }
   setProof(p)
  },()=>{if(!abort.signal.aborted)setProof(null)})
  return ()=>abort.abort()
 },[call,sessionId,taskId,revision,controlRevision,wait,current])
 if(!proof)return <p role="status">{message||(proof===undefined?'正在核对子任务成果…':'暂未核到本次等待所需的子任务验收记录。')}</p>
 const identity=JSON.stringify(proof)
 const confirm=async()=>{
  const signal=active.current?.signal
  if(locked.current||!signal||signal.aborted||!valid())return
  // One immutable wait/control pair = one owner decision, including after a remount.
  const requestKey='reconfirm:'+proof.waitId+':'+controlRevision
  locked.current=true;setBusy(true);setMessage('')
  try{
   const result=await call<{successorRunId:string;duplicate:boolean}>('reconfirmRuntimeChildWait',{...proof,requestKey},signal)
   if(!result?.successorRunId||typeof result.duplicate!=='boolean')throw Error('invalid_child_receipt')
   if(!signal.aborted&&valid()){setProof(null);refresh()}
  }catch{
   if(!signal.aborted&&valid()){setProof(null);setMessage('确认结果待核对。请核对当前记录，重试仅使用原请求。');refresh()}
  }finally{locked.current=false;if(!signal.aborted)setBusy(false)}
 }
 const child=current.items?.find(x=>x.id===proof.dependsOnTaskId),parent=current.items?.find(x=>x.id===taskId)
 return <section className="cluskit-card-frame" aria-label="子任务成果复核"><div className="cluskit-business-card" aria-busy={busy}>
  <p>父任务已恢复。请重新确认是否使用这份已验收的子任务成果。</p>
  <p>{child?.title?taskName(child)+' · ':''}已验收的子任务成果可用于继续当前任务。</p>
  <OpsDisclosure title="技术与审计详情（子任务、报告编号与校验值）">
   <Fields rows={[[ '子任务编号',<code>{proof.dependsOnTaskId}</code>],['修订',String(proof.requiredContractRevision)],['报告编号',<code>{proof.reportId}</code>],['SHA-256',<code>{proof.expectedReportSha256}</code>]]}/>
  </OpsDisclosure>
  <footer><ConfirmAction variant="primary" disabled={busy} onConfirm={()=>void confirm()}
   confirmation={{key:identity,title:'确认使用子任务成果',description:'将使用已验收成果继续「'+(parent?taskName(parent):view.task.title)+'」，不重新执行子任务。',confirmLabel:'确认继续父任务'}}>复核子任务成果</ConfirmAction></footer>
  {message&&<p role="status">{message}</p>}
 </div></section>
}

const EMPTY_SNAPSHOT:Snapshot={phase:'disconnected',current:null,data:null}
const noopSubscribe=()=>()=>{}
const emptySnapshot=()=>EMPTY_SNAPSHOT

export interface RuntimeTaskController {
 enabled:boolean
 sessionId:string
 taskId:string
 store:AssistantStore|undefined
 call:RuntimeCall
 scope:Snapshot
 view:RuntimeTaskView|null
 error:boolean
 busy:boolean
 message:string
 setMessage:(msg:string)=>void
 confirmHandback:RuntimeTaskView['inputs'][number]|null
 setConfirmHandback:(input:RuntimeTaskView['inputs'][number]|null)=>void
 liveStreams:PublicStream[]
 refresh:()=>void
 disabled:boolean
 questions:RuntimeQuestion[]
 latest:RuntimeTaskView['runs'][number]|undefined
 item:NonNullable<NonNullable<Snapshot['data']>['items']>[number]|undefined
 reviewWait:RuntimeWaitView|undefined
 ready:RuntimeTaskView['reports'][number]|undefined
 currentFailure:RuntimeTaskView['reports'][number]|undefined
 pastFailures:RuntimeTaskView['reports']
 history:RuntimeTaskView['reports']
 ownInputs:RuntimeTaskView['inputs']
 returnInput:(input:RuntimeTaskView['inputs'][number])=>Promise<void>
}

export function useRuntimeTask({sessionId,taskId,store,call}:{sessionId:string;taskId:string;store:AssistantStore|undefined;call:RuntimeCall}):RuntimeTaskController{
 const scope=useSyncExternalStore(store?.subscribe??noopSubscribe,store?.snapshot??emptySnapshot,store?.snapshot??emptySnapshot)
 const enabled=Boolean(store&&sessionId&&taskId)
 const [view,setView]=useState<RuntimeTaskView|null>(null),[attempt,setAttempt]=useState(0),[error,setError]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
 const [returningInput,setReturningInput]=useState<string|null>(null)
 const [confirmHandback,setConfirmHandback]=useState<RuntimeTaskView['inputs'][number]|null>(null)
 const [liveStreams,setLiveStreams]=useState<PublicStream[]>([])
 const locked=useRef(false),requestKeys=useRef(new Map<string,string>()),alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const refresh=()=>{setAttempt(value=>value+1);store?.refresh()}
 const liveActive=enabled&&view?.task.taskId===taskId&&(view.task.status==='active'||view.runs.some(r=>r.state==='running'||r.state==='result_pending'))
 useEffect(()=>{
  if(!liveActive||!assistantOnly(scope)||scope.current!==sessionId||scope.phase!=='ready'||scope.data?.recovery.quarantined)return
  const control=new AbortController(),{signal}=control
  let timer:ReturnType<typeof setTimeout>|undefined,after:string|undefined,hadStreaming=false
  async function poll(){
   let delay=64
   try{
    const result=await call<StreamSnapshot>('assistantStreams',{sessionId,taskId,...after?{after}:{}},signal)
    if(signal.aborted)return
    if(result.cursor!==after){
     after=result.cursor
     const matching=result.streams.filter(s=>s.taskId===taskId)
     const nowStreaming=matching.some(s=>s.status==='streaming')
     setLiveStreams(matching.filter(s=>s.status==='streaming'))
     if(hadStreaming&&!nowStreaming)setAttempt(v=>v+1)
     hadStreaming=nowStreaming
    }
   }catch{
    if(signal.aborted)return
    setLiveStreams([])
    after=undefined
    delay=1200
   }
   if(!signal.aborted)timer=setTimeout(()=>void poll(),delay)
  }
  void poll()
  return ()=>{control.abort();clearTimeout(timer);setLiveStreams([])}
 },[liveActive,sessionId,taskId,scope.phase,scope.current,scope.data?.recovery.quarantined,call])
 useEffect(()=>{
  if(!enabled){setView(null);setError(false);return}
  const controller=new AbortController()
  void call<RuntimeTaskView>('runtimeTask',{sessionId,taskId,limit:20},controller.signal).then(result=>{
   if(!controller.signal.aborted){setView(result);setError(false)}
  },()=>{if(!controller.signal.aborted)setError(true)})
  return ()=>controller.abort()
 },[enabled,sessionId,taskId,scope.data,attempt,call])
 useEffect(()=>{
  if(returningInput&&view?.inputs.some(input=>input.inputId===returningInput&&input.state==='handback')){
   setMessage('已交回主助手重新理解并分派。');setReturningInput(null)
  }
 },[returningInput,view])
 const activeView=enabled&&view?.task.taskId===taskId?view:null
 const disabled=scope.phase==='disconnected'||scope.data?.recovery.quarantined===true
 const questions=activeView?activeView.questions.filter(question=>question.state==='pending'):[]
 const latest=activeView?.runs[0]
 // The server returns reports in append order. Neither Run timestamps nor
 // result clocks identify the current version after a clock correction.
 const reports=activeView?activeView.reports.filter(r=>r.kind!=='progress'&&r.appliedAt!==null&&r.staleReason===null):[]
 const item=scope.data?.items?.find(task=>task.id===taskId)
 const childWaits=activeView?activeView.waits.filter(w=>w.kind==='dependency'&&w.state==='open'&&w.waitId.startsWith('child-result:')):[]
 const reviewWait=activeView&&childWaits.length===1&&!questions.length&&activeView.budget.unknown===0&&!disabled&&!error&&scope.phase==='ready'&&
  !!scope.data?.assistantId&&Number.isSafeInteger(scope.data.bindingRevision)&&Number.isSafeInteger(scope.data.recovery.generation)&&
  scope.current===sessionId&&assistantOnly(scope)&&item?.status==='waiting_user'&&item.reason==='input_required'&&item.controlIntent==='run'&&
  activeView.task.status==='waiting_user'&&activeView.task.controlIntent==='run'&&item.controlRevision===activeView.task.controlRevision&&item.revision===activeView.task.revision&&
  activeView.runs.some(r=>r.state==='interrupted')?childWaits[0]:undefined
 const ready=activeView&&reports[0]?.kind==='ready'&&['waiting_user','completed'].includes(activeView.task.status)&&
  !questions.length?reports[0]:undefined
 const failures=reports.filter(r=>['failed','blocked','dropped'].includes(r.kind))
 const currentFailure=activeView?.task.status==='interrupted'?failures.find(r=>r.runId===latest?.runId&&r===reports[0]):undefined
 const pastFailures=failures.filter(r=>r!==currentFailure)
 const history=reports.filter(report=>report.kind==='ready'&&report!==ready)
 const ownInputs=activeView?activeView.inputs.filter(input=>input.mode==='own'&&(input.state==='handback'||(!['completed','cancelled'].includes(activeView.task.status)&&['assigned','delivered','included'].includes(input.state)))):[]
 const returnInput=async(input:RuntimeTaskView['inputs'][number])=>{
  if(!activeView||locked.current||disabled||input.mode!=='own'||!['assigned','delivered','included'].includes(input.state))return
  const fingerprint=JSON.stringify(['return-input',taskId,input.inputId,input.ownershipRevision,activeView.task.revision,activeView.task.controlRevision])
  let requestKey=requestKeys.current.get(fingerprint)
  if(!requestKey){requestKey=crypto.randomUUID();requestKeys.current.set(fingerprint,requestKey)}
  locked.current=true;setBusy(true);setMessage('');setReturningInput(input.inputId)
  try{
   await call('handbackAssistantInput',{sessionId,taskId,inputId:input.inputId,expectedRevision:activeView.task.revision,
    expectedControlRevision:activeView.task.controlRevision,expectedOwnershipRevision:input.ownershipRevision,requestKey,reason:'用户在事项详情将这条未处理委托交回主助手重新分派。'})
   if(alive.current){setMessage('已交回主助手重新理解并分派。');refresh()}
  }catch(caught){if(alive.current){setMessage(reason(caught));refresh()}}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 return {enabled,sessionId,taskId,store,call,scope,view:activeView,error,busy,message,setMessage,confirmHandback,setConfirmHandback,liveStreams,refresh,disabled,questions,latest,item,reviewWait,ready,currentFailure,pastFailures,history,ownInputs,returnInput}
}

function HandbackModal({runtime}:{runtime:RuntimeTaskController}){
 const {confirmHandback,setConfirmHandback,busy,returnInput}=runtime
 if(!confirmHandback)return null
 return <Modal open tone="warning" title="确认重新分派此委托"
  description="将把这条原始委托从当前任务交回主助手重新理解，可能会新建另一个任务；此操作不会切换当前页面。"
  closeLabel="取消" onClose={()=>{if(!busy)setConfirmHandback(null)}}
  footer={<><Button type="button" variant="outline" disabled={busy} onClick={()=>setConfirmHandback(null)}>取消</Button>
   <Button type="button" variant="primary" disabled={busy} onClick={()=>{const target=confirmHandback;setConfirmHandback(null);void returnInput(target)}}>确认重新分派</Button></>}/>
}

function HandbackControl({input,runtime}:{input:RuntimeTaskView['inputs'][number];runtime:RuntimeTaskController}){
 if(input.state==='handback')return <Tag tone="neutral">已交回主助手重判</Tag>
 const disabled=runtime.disabled||runtime.busy||!runtime.view||['completed','cancelled'].includes(runtime.view.task.status)
 return <Button type="button" variant="ghost" size="sm" className="cluskit-delegation-handback" title="将这条原始委托交回主助手重新理解并另行分派任务（不会切换当前页面）" disabled={disabled} onClick={()=>runtime.setConfirmHandback(input)}>重新分派此委托</Button>
}

export function RuntimeTaskFocus({runtime,compactFocus=true,hideQuestions=false}:{runtime:RuntimeTaskController;compactFocus?:boolean;hideQuestions?:boolean}){
 const {enabled,sessionId,taskId,store,call,scope,view,error,busy,message,liveStreams,refresh,disabled,questions,latest,item,reviewWait,ready,currentFailure,pastFailures,history}=runtime
 if(!enabled||!store)return null
 if(!view){
  return error?<p role="status">执行记录暂时无法读取。<Button type="button" variant="ghost" size="sm" onClick={refresh}>重试</Button></p>:null
 }
 const hasReport=Boolean(ready&&(!compactFocus||view.task.status!=='completed'))
 const hasWaiting=Boolean(!compactFocus&&latest&&view.waits.filter(wait=>wait.state==='open').length>0)
 const hasFailure=Boolean(!compactFocus&&currentFailure)
 const hasPastFailures=pastFailures.length>0
 const hasStreams=liveStreams.length>0
 const hasReviewWait=Boolean(reviewWait)
 const hasObservation=Boolean(view.observation)
 const hasQuestions=!hideQuestions&&questions.length>0
 const hasInputHint=Boolean(!hideQuestions&&view.task.status==='waiting_user'&&item?.reason==='input_required'&&!questions.length&&!reviewWait&&!compactFocus)
 const hasHistory=Boolean(!compactFocus&&history.length>0)
 const hasContent=hasReport||hasWaiting||hasFailure||hasPastFailures||hasStreams||hasReviewWait||hasObservation||hasQuestions||hasInputHint||hasHistory||Boolean(message)||error
 return <section aria-label="任务执行" data-testid="cluskit-runtime-task" style={hasContent?undefined:{display:'contents'}}>
  {hasReport&&ready&&<section className="cluskit-card-frame" aria-label="报告"><div className="cluskit-business-card" aria-busy={busy}>
   <div className="cluskit-dock-summary cluskit-card-scroll-body"><OpsMarkdown text={ready.summary}/></div>
   </div>
  </section>}
  {hasWaiting&&latest&&<p><Tag tone="neutral">{runLabels[latest.state]??latest.state}</Tag> · 等待中的条件尚未全部满足</p>}
  {hasFailure&&currentFailure&&<p role="status" className="cluskit-task-failure"><Tag tone="danger">未能处理</Tag> {failureSummary(currentFailure.summary)}</p>}
  {hasPastFailures&&<OpsDisclosure title={'历史未能处理记录（'+pastFailures.length+'）'}>
   {pastFailures.map(r=><p key={r.reportId}>{new Date(r.storedAt).toLocaleString()} · {failureSummary(r.summary)}</p>)}
  </OpsDisclosure>}
  {liveStreams.map(stream=><section key={stream.messageId} className="cluskit-card-frame" aria-label="实时执行输出" data-testid="cluskit-task-live-stream">
   <div className="cluskit-business-card" data-status="streaming">
    <header><Tag tone="info">{stream.truncated?'实时输出中（已截断预览）':'实时输出中'}</Tag></header>
    <div className="cluskit-dock-summary"><OpsMarkdown text={stream.text} streaming/></div>
   </div>
  </section>)}
  {reviewWait&&<ChildReview key={JSON.stringify([sessionId,scope.data?.assistantId,scope.data?.bindingRevision,scope.data?.recovery.generation,
   taskId,view.task.revision,view.task.controlRevision,reviewWait.waitId,reviewWait.targetRef,reviewWait.targetVersion])}
   sessionId={sessionId} view={view} wait={reviewWait} scope={scope} store={store} call={call} refresh={refresh}/>}
  {view.observation&&<ScheduleObservation key={JSON.stringify([sessionId,taskId,scope.data?.assistantId,scope.data?.bindingRevision,scope.data?.recovery.generation,
   view.task.revision,view.task.controlRevision,view.observation.revision])} {...{sessionId,view,scope,store,call,refresh}} disabled={error||busy||disabled}/>}
  {!hideQuestions&&questions.map(question=><Question scope={scope} store={store} eligible={!error&&!disabled&&questions.length===1} key={question.questionId+':'+question.version} question={question} view={view} sessionId={sessionId} call={call} disabled={disabled} refresh={refresh} onSaved={()=>{runtime.setMessage('答复已保存。');refresh()}}/>)}
  {hasInputHint&&<p role="status" className="cluskit-dock-info">当前等待补充具体信息；可通过「补充任务」或在主对话回复明确目标后继续。</p>}
  {hasHistory&&<OpsDisclosure title={'历史报告（'+history.length+'）'}>
   {history.map(report=><div key={report.reportId} className="cluskit-business-card">
    <div className="cluskit-dock-summary"><OpsMarkdown text={report.summary}/></div><OpsDisclosure title="技术与审计详情（报告编号与校验值）"><Fields rows={[[ '报告编号',<code>{report.reportId}</code>],['SHA-256',<code>{report.sha256}</code>]]}/></OpsDisclosure>
   </div>)}
  </OpsDisclosure>}
  {message&&<p role="status">{message}</p>}
  {error&&<p role="status">执行记录未能同步，正在展示上次读到的版本。</p>}
  <ActionTaskPanel scopeRequested={questions.some(q=>/动作卡|设备动作|授权范围|操作范围|bench\.[a-z]+/iu.test(q.prompt))} confirmationSource={questions.some(q=>q.state==='answered')?'已通过对话问答确认执行（V2 即席基准）':'按本次对话委托执行（V2 即席基准）'} key={sessionId+':'+taskId} sessionId={sessionId} taskId={taskId} store={store} call={call}/>
  <TaskFilesSection sessionId={sessionId} taskId={taskId} call={call}/>
 </section>
}

function TaskFilesSection({sessionId,taskId,call}:{sessionId:string;taskId:string;call:RuntimeCall}){
 const [items,setItems]=useState<TaskFileItem[]>([])
 useEffect(()=>{
  const rawCall=call as unknown as <T>(m:string,r:object)=>Promise<T>
  let alive=true
  void Promise.allSettled([
   rawCall<{items:{artifactId:string;filename:string;sizeBytes:number;kind:string;status:string;locked?:boolean}[]}>('listArtifacts',{sessionId,taskId}),
   rawCall<{items:{stageId:string;filename:string;remotePath:string;sizeBytes:number;status:string;locked?:boolean}[]}>('listStagedArtifacts',{sessionId,taskId}),
  ]).then(([arts,stages])=>{
   if(!alive)return
   const next:TaskFileItem[]=[]
   if(arts.status==='fulfilled'){
    for(const a of arts.value?.items??[]){
     next.push({id:a.artifactId,filename:a.filename,role:a.kind==='table'?'input':'output',sizeBytes:a.sizeBytes,status:a.status,locked:Boolean(a.locked)})
    }
   }
   if(stages.status==='fulfilled'){
    for(const s of stages.value?.items??[]){
     next.push({id:s.stageId,filename:s.filename||s.remotePath.split('/').pop()||s.stageId,role:'stage',sizeBytes:s.sizeBytes,status:s.status,locked:Boolean(s.locked)})
    }
   }
   setItems(next)
  })
  return ()=>{alive=false}
 },[sessionId,taskId,call])
 if(!items.length)return null
 return <TaskFilesCard items={items} onManageAll={()=>{window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId,kind:'cluskit-files'},cancelable:true}))}}/>
}

export function RuntimeDelegationCard({runtime,userPrompt,workerPrompt,defaultOpen=false}:{runtime:RuntimeTaskController;userPrompt:string;workerPrompt?:string;defaultOpen?:boolean}){
 const normalizedUser=userPrompt.trim()
 const primaryMatch=runtime.ownInputs.find(input=>{
  const trimmed=input.content.trim()
  return trimmed===normalizedUser||(normalizedUser.length>=8&&(trimmed.startsWith(normalizedUser)||normalizedUser.startsWith(trimmed)))
 })
 const extraInputs=primaryMatch?runtime.ownInputs.filter(input=>input.inputId!==primaryMatch.inputId):runtime.ownInputs
 return <>
  <DualPromptCard
   userPrompt={userPrompt}
   {...(workerPrompt!==undefined?{workerPrompt}:{})}
   defaultOpen={defaultOpen}
   headerRight={primaryMatch?<HandbackControl input={primaryMatch} runtime={runtime}/>:undefined}
   extraDelegations={extraInputs.length>0?<ul className="cluskit-delegation-list">{extraInputs.map(input=><li key={input.inputId} className="cluskit-delegation-item">
    <div className="cluskit-delegation-row">
     <div className="cluskit-delegation-head">
      <span className="cluskit-delegation-label">补充委托</span>
      <HandbackControl input={input} runtime={runtime}/>
     </div>
     <p className="cluskit-delegation-text" title={input.content}>{input.content}</p>
    </div>
   </li>)}</ul>:undefined}
  />
  <HandbackModal runtime={runtime}/>
 </>
}

export function RuntimeTaskProgress({runtime,progress}:{runtime:RuntimeTaskController;progress?:((view:RuntimeTaskView)=>ReactNode)|undefined}){
 if(!progress||!runtime.view||!assistantOnly(runtime.scope)||runtime.scope.current!==runtime.sessionId||runtime.scope.phase!=='ready'||runtime.error)return null
 return <>{progress(runtime.view)}</>
}

/** Only the open task and an explicitly selected child are read. The owner decides on an exact
 * question/report revision; free text in the general composer cannot accept it. */
export function RuntimeTaskPanel({sessionId,taskId,store,call,progress,compactFocus=false,dispatchedPrompt}:{progress?:(view:RuntimeTaskView)=>ReactNode;sessionId:string;taskId:string;store:AssistantStore;call:RuntimeCall;compactFocus?:boolean;dispatchedPrompt?:string|undefined}){
 const runtime=useRuntimeTask({sessionId,taskId,store,call})
 if(!runtime.view)return runtime.error?<p role="status">执行记录暂时无法读取。<Button type="button" variant="ghost" size="sm" onClick={runtime.refresh}>重试</Button></p>:<p role="status">正在读取执行记录…</p>
 return <>
  <RuntimeTaskFocus runtime={runtime} compactFocus={compactFocus}/>
  {runtime.ownInputs.length>0&&<section className="cluskit-delegation-card" aria-label={compactFocus?'委托分派操作':'原始委托内容'} aria-busy={runtime.busy}>
   <ul className="cluskit-delegation-list">{runtime.ownInputs.map(input=><li key={input.inputId} className="cluskit-delegation-item">
    <div className="cluskit-delegation-row">
     <div className="cluskit-delegation-head">
      <span className="cluskit-delegation-label">{compactFocus?'委托分派':'原始委托'}</span>
      <HandbackControl input={input} runtime={runtime}/>
     </div>
     {!compactFocus&&<p className="cluskit-delegation-text" title={input.content}>{input.content}</p>}
    </div>
   </li>)}</ul>
   {!compactFocus&&dispatchedPrompt&&<OpsDisclosure title="实际下发 Worker 提示词">
    <pre className="ck-td-pre" data-testid="dispatched-worker-prompt">{dispatchedPrompt}</pre>
   </OpsDisclosure>}
  </section>}
  <HandbackModal runtime={runtime}/>
  <RuntimeTaskProgress runtime={runtime} progress={progress}/>
 </>
}
