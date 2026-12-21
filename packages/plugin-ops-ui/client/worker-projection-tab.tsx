import {useCallback,useEffect,useState,type ReactNode} from 'react'
import type {ISessions,SessionReference} from '@deepseek-ai/dsh-api-session-controller/client'
import type {SessionProviderComponent} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {
 Button,
 IconChevronLeftOutlineRegular,
 IconBranchOutlineRegular,
 IconChevronRightOutlineRegular,
 IconRefreshOutlineRegular,
 StateDot,
 Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {TaskDisplayState,TaskFlowView} from '@cluskit/plugin-ops-store'
import type {DockBase,DockKind} from './dock-pages.tsx'
import {emitUiInvalidation,subscribeUiInvalidation} from './ui-invalidation.ts'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {OpsMarkdown} from './ops-markdown.tsx'
import {waitForProjection} from './model.ts'
import {flowStatusZh,nodeStatusZh,taskStatusZh} from './plain-labels.ts'

export interface WorkerProjectionSubagent {
 subagentId:string
 childSessionId?:string
 sessionId?:string
 label:string
 objective:string
 targetSubset:string[]
 allowedTools:string[]
 status:string
 summary:string|null
 startedAt:number
 calls:{tool:string;targets:string;duration:string;result:string}[]
}

export interface WorkerProjectionApproval {
 proposalId:string
 proposalDigest?:string
 reviewId?:string
 actionKey:string
 toolName?:string
 targets?:string[]
 impact?:string
 interceptReason?:string
 state:string
 summary:string
 previewDigest?:string|null
 actionRef?:unknown
 actionRefs?:unknown[]
 expectedTaskRevision?:number
 expectedControlRevision?:number
 expectedBindingRevision?:number
}

export interface WorkerExecutionModel {
 provider:string
 model:string
 modelName:string
 reasoningEffort?:string
 effortLabel?:string
 effortSource?:'explicit'|'default'
 policyRevision?:number
}

export interface WorkerProjectionData {
 lockedTaskId:string|null
 executionMode?:'worker'
 flow:TaskFlowView|null
 targetNode:{nodeKey:string;title:string;domain:string;status:string;taskId:string|null;attempt:number} | null
 task:{taskId:string;code?:string;title:string;status:string;statusReason:string;controlIntent:string;revision?:number;controlRevision?:number;updatedAt:number}|null
 executionSessionId:string|null
 executionModel?:WorkerExecutionModel|null
 toolCalls:{callId:string;connectionName:string;toolName:string;publicName:string;status:string;durationMs:number;argsRedacted?:string|null;previewText:string;errorCode:string|null;errorDetail?:string|null;createdAt:number}[]
 displayState?:TaskDisplayState|null
 questions:{questionId:string;prompt:string;state:string;answer:string|null}[]
 approvals:WorkerProjectionApproval[]
 subagents?:WorkerProjectionSubagent[]
 reports:{resultId:string;kind:string;summary:string;storedAt:number;appliedAt:number|null}[]
 sessionEvents:{kind:'thinking'|'tool_call'|'tool_result'|'subagent'|'report'|'message';title:string;detail:string;status?:string;callId?:string;at:number}[]
}

const REPLAY_TRUNCATE_LIMIT=2400
function formatReplayPayload(raw:string):{text:string;truncated:boolean;originalLength:number}{
 const trimmed=raw.trim()
 if(!trimmed)return {text:'（无内容）',truncated:false,originalLength:0}
 let formatted=trimmed
 if((trimmed.startsWith('{')&&trimmed.endsWith('}'))||(trimmed.startsWith('[')&&trimmed.endsWith(']'))){
  try{formatted=JSON.stringify(JSON.parse(trimmed),null,2)}catch{/* keep raw text if not valid JSON */}
 }
 if(formatted.length>REPLAY_TRUNCATE_LIMIT){
  return {text:formatted.slice(0,REPLAY_TRUNCATE_LIMIT)+`\n…（已截断，共 ${formatted.length} 字符）`,truncated:true,originalLength:formatted.length}
 }
 return {text:formatted,truncated:false,originalLength:formatted.length}
}
function summarizePayloadLine(raw:string):string{
 const s=raw.replace(/\s+/gu,' ').trim()
 if(!s)return ''
 return s.length>88?s.slice(0,88)+'…':s
}

type ReplayItem=
 |{kind:'tool';key:string;title:string;status:string;args:string;result:string;at:number}
 |{kind:'thinking'|'message'|'subagent';key:string;title:string;status?:string;detail:string;at:number}

export function WorkerHistoryReplay({
 events,
 toolCalls,
 reports,
}:{
 events:WorkerProjectionData['sessionEvents']
 toolCalls:WorkerProjectionData['toolCalls']
 reports:WorkerProjectionData['reports']
}){
 const items:ReplayItem[]=[]
 const pendingByCallId=new Map<string,Extract<ReplayItem,{kind:'tool'}>>()
 const pendingByName=new Map<string,Extract<ReplayItem,{kind:'tool'}>[]>()
 events.forEach((ev,idx)=>{
  if(ev.kind==='tool_call'){
   const item:Extract<ReplayItem,{kind:'tool'}>={kind:'tool',key:`tc-${ev.callId??idx}`,title:ev.title,status:'called',args:ev.detail??'',result:'',at:ev.at}
   items.push(item)
   if(ev.callId)pendingByCallId.set(ev.callId,item)
   const bucket=pendingByName.get(ev.title)
   if(bucket)bucket.push(item);else pendingByName.set(ev.title,[item])
   return
  }
  if(ev.kind==='tool_result'){
   const matched=ev.callId?pendingByCallId.get(ev.callId):pendingByName.get(ev.title)?.shift()
   if(matched){
    matched.status=ev.status??'completed'
    matched.result=ev.detail??''
    if(ev.callId)pendingByCallId.delete(ev.callId)
   }else{
    items.push({kind:'tool',key:`tr-${ev.callId??idx}`,title:ev.title,status:ev.status??'completed',args:'',result:ev.detail??'',at:ev.at})
   }
   return
  }
  if(ev.kind==='thinking'){
   items.push({kind:'thinking',key:`th-${idx}`,title:ev.title||'推理与规划摘要',detail:ev.detail??'',at:ev.at})
  }else if(ev.kind==='subagent'){
   items.push({kind:'subagent',key:`sa-${ev.callId??idx}`,title:ev.title||'派发受控只读 Subagent',...(ev.status?{status:ev.status}:{}),detail:ev.detail??'',at:ev.at})
  }else{
   items.push({kind:'message',key:`msg-${idx}`,title:ev.title||'Worker 输出',detail:ev.detail??'',at:ev.at})
  }
 })
 const eventToolNames=new Set(items.filter((x):x is Extract<ReplayItem,{kind:'tool'}>=>x.kind==='tool').map(x=>x.title))
 const extraMcpCalls=toolCalls.filter(c=>!eventToolNames.has(c.publicName)&&!eventToolNames.has(c.toolName))
 return <div className="cluskit-wp-fallback-scroll" data-testid="cluskit-wp-history-replay">
  <p className="cluskit-dock-info" role="status">历史回放 · 原生会话已结束（origin: side），以下为结构化执行记录。</p>
  {reports.map((r,i)=><section key={`rep-${i}`} className="cluskit-dock-box" data-testid="cluskit-wp-replay-report">
   <header><strong>报告 · {r.kind}</strong><small>{new Date(r.storedAt).toLocaleTimeString('zh-CN',{hour12:false})}</small></header>
   <div className="cluskit-dock-summary"><OpsMarkdown text={r.summary}/></div>
  </section>)}
  {items.length>0&&<section className="cluskit-dock-box" data-testid="cluskit-wp-replay-timeline">
   <header><strong>执行过程回放（{items.length}）</strong></header>
   <div className="cluskit-wp-replay-list">
    {items.map(item=>{
     const at=new Date(item.at).toLocaleTimeString('zh-CN',{hour12:false})
     if(item.kind==='tool'){
      const ok=item.status==='completed'||item.status==='ok'||item.status==='succeeded'
      const failed=item.status==='failed'||item.status==='error'
      const statusText=failed?'失败':ok?'成功':'已调用'
      const argsFmt=formatReplayPayload(item.args)
      const resFmt=formatReplayPayload(item.result)
      const preview=summarizePayloadLine(item.result||item.args)
      const header=`${item.title} · ${statusText} · ${at}${preview?` · ${preview}`:''}`
      return <div key={item.key} className="cluskit-wp-replay-item" data-testid="cluskit-wp-replay-tool">
       <OpsDisclosure title={header}>
        <div className="cluskit-wp-replay-detail">
         <div className="cluskit-dock-actions"><Tag tone={failed?'danger':ok?'success':'neutral'}>{statusText}</Tag><small className="mono">{item.title} · {at}</small></div>
         {item.args&&<div><strong>参数</strong><pre className="ck-td-pre">{argsFmt.text}</pre></div>}
         {item.result&&<div><strong>结果</strong><pre className="ck-td-pre">{resFmt.text}</pre></div>}
        </div>
       </OpsDisclosure>
      </div>
     }
     if(item.kind==='thinking'){
      const body=formatReplayPayload(item.detail)
      return <div key={item.key} className="cluskit-wp-replay-item" data-testid="cluskit-wp-replay-thinking">
       <OpsDisclosure title={`${item.title} · ${at}`}>
        <pre className="ck-td-pre">{body.text}</pre>
       </OpsDisclosure>
      </div>
     }
     if(item.kind==='subagent'){
      const body=formatReplayPayload(item.detail)
      return <div key={item.key} className="cluskit-wp-replay-item" data-testid="cluskit-wp-replay-subagent">
       <OpsDisclosure title={`${item.title} · ${at}`}>
        <pre className="ck-td-pre">{body.text}</pre>
       </OpsDisclosure>
      </div>
     }
     const msg=formatReplayPayload(item.detail)
     return <div key={item.key} className="cluskit-wp-replay-item" data-testid="cluskit-wp-replay-message">
      <div className="cluskit-dock-actions"><strong>{item.title}</strong><small>{at}</small></div>
      <p className="cluskit-dock-summary">{msg.text}</p>
     </div>
    })}
   </div>
  </section>}
  {extraMcpCalls.length>0&&<section className="cluskit-dock-box" data-testid="cluskit-wp-replay-mcp">
   <OpsDisclosure title={`其他远端 MCP 调用（${extraMcpCalls.length}）`}>
    <ul className="cluskit-dock-log">{extraMcpCalls.map((c,i)=><li key={`tc-${i}`}><span className="mono">{c.toolName}</span> · <Tag tone={c.status==='ok'||c.status==='succeeded'?'success':'danger'}>{c.status}</Tag> · <span className="mono">{c.durationMs}ms</span></li>)}</ul>
   </OpsDisclosure>
  </section>}
 </div>
}

export interface NativeWorkerChatBridge {
 sessions:ISessions
 SessionProvider:SessionProviderComponent
 renderConversation:()=>ReactNode
}

export interface WorkerProjectionTabProps {
 b:Pick<DockBase,'call'|'signal'|'quarantined'>&{
  target:{sessionId:string;taskId?:string}
  open?:(kind:DockKind)=>void
  openTask?:((taskId:string,kind:DockKind)=>void)|undefined
  resume?:(()=>unknown)|undefined
  nativeChat?:NativeWorkerChatBridge|undefined
 }
}

function useRetainedWorkerSession(sessions:ISessions|undefined,sessionId:string|null,refreshTick=0){
 const [ref,setRef]=useState<SessionReference|null>(null)
 const [state,setState]=useState<'idle'|'loading'|'ready'|'error'>('idle')
 useEffect(()=>{
  if(!sessions||!sessionId){setRef(null);setState('idle');return}
  const id=sessionId as SessionId
  const controller=new AbortController()
  let next:SessionReference|null=null
  let cancelled=false
  setState('loading')
  void (async()=>{
   try{
    if(sessions.list.getSnapshot().byId[id]===undefined){
     await waitForProjection([sessions.list],()=>sessions.list.getSnapshot().byId[id]!==undefined,controller.signal,2500,'worker_session_unavailable')
    }
    if(cancelled)return
    next=sessions.retain(id,{source:'cluskitWorker',facets:{conversation:true},signal:controller.signal})
    setRef(next)
    await next.ready
    if(!cancelled)setState('ready')
   }catch{
    next?.release()
    next=null
    if(!cancelled){setRef(null);setState('error')}
   }
  })()
  return()=>{cancelled=true;controller.abort();next?.release();setRef(null)}
 },[sessions,sessionId,refreshTick])
 return {ref,state}
}

const tagTone=(tone:'green'|'amber'|'red'|'blue'|'gray')=>
 tone==='green'?'success':tone==='red'?'danger':tone==='blue'?'info':tone==='amber'?'warning':'neutral'

export function formatExecutionEffort(model:WorkerExecutionModel):string|undefined{
 if(!model.effortLabel)return undefined
 if(model.effortSource==='default'&&!model.effortLabel.startsWith('默认'))return `默认 (${model.effortLabel})`
 return model.effortLabel
}

export function WorkerExecutionModelReadout({model}:{model?:WorkerExecutionModel|null|undefined}){
 if(!model)return null
 const label=model.modelName||model.model
 const effortText=formatExecutionEffort(model)
 const title=`${model.provider}/${model.model}`
  +(effortText?` · 推理强度: ${effortText}${model.reasoningEffort&&model.reasoningEffort!==model.effortLabel?` (${model.reasoningEffort})`:''}`:'')
  +(model.policyRevision?` · 策略 r${model.policyRevision}`:'')
 return <span className="cluskit-wp-model-readout" data-testid="cluskit-wp-execution-model" title={title}>
  <span className="cluskit-wp-model-label">{label}</span>
  {effortText&&<span className="cluskit-wp-model-effort">{effortText}</span>}
 </span>
}

/** 独立右侧栏「Worker 实时投影」Tab（cluskit-worker-projection）：极简血缘栏 + 全高 DSH 原生会话（`conversation.content`）+ 只读状态条。 */
export function DockWorkerProjectionPage({b}:WorkerProjectionTabProps){
 const targetTaskId=b.target.taskId
 const [projection,setProjection]=useState<WorkerProjectionData|null>(null)
 const [refreshTick,setRefreshTick]=useState(0)
 const [flows,setFlows]=useState<TaskFlowView[]>([])
 const [activeTaskId,setActiveTaskId]=useState<string>(targetTaskId??'')
 const [selectedFlowId,setSelectedFlowId]=useState<string>('')
 const [flowDetail,setFlowDetail]=useState<TaskFlowView|null>(null)
 const [selectedSubagentId,setSelectedSubagentId]=useState<string|null>(null)
 const [busy,setBusy]=useState(false)
 const [notice,setNotice]=useState<string>('')

 useEffect(()=>{
  if(targetTaskId){setActiveTaskId(targetTaskId);setSelectedSubagentId(null)}
 },[targetTaskId])

 const loadProjection=useCallback(async(taskIdToLoad:string)=>{
  if(!taskIdToLoad){setProjection(null);return}
  try{
   const res=await b.call<WorkerProjectionData>('cluskit.ui/workerProjection',{sessionId:b.target.sessionId,taskId:taskIdToLoad},b.signal)
   setProjection(res)
   if(res.flow){setFlowDetail(res.flow);setSelectedFlowId(res.flow.flowId)}
   else{setFlowDetail(null);setSelectedFlowId('')}
  }catch{
   setProjection(null)
  }
 },[b.call,b.signal,b.target.sessionId])

 const loadSessionFlows=useCallback(async()=>{
  if(targetTaskId)return
  try{
   const res=await b.call<TaskFlowView[]>('cluskit.ui/listTaskFlows',{sessionId:b.target.sessionId},b.signal)
   setFlows(res)
   setSelectedFlowId(prev=>{
    if(prev)return prev
    if(!res[0])return ''
    setFlowDetail(res[0])
    const firstTask=res[0].nodes.find(n=>n.taskId)?.taskId??''
    if(firstTask)setActiveTaskId(curr=>curr||firstTask)
    return res[0].flowId
   })
  }catch{setFlows([])}
 },[b.call,b.signal,b.target.sessionId,targetTaskId])

 useEffect(()=>{
  if(!targetTaskId)void loadSessionFlows()
 },[targetTaskId,loadSessionFlows])

 useEffect(()=>{
  if(activeTaskId)void loadProjection(activeTaskId)
  else setProjection(null)
 },[activeTaskId,loadProjection])
 useEffect(()=>subscribeUiInvalidation(()=>{
  if(activeTaskId)void loadProjection(activeTaskId)
  else void loadSessionFlows()
 },{sessionId:b.target.sessionId,domains:['general','benchmark','discovery','configuration','delivery','incident','all']}),[activeTaskId,b.target.sessionId,loadProjection,loadSessionFlows])

 const decideApproval=async(approval:WorkerProjectionApproval,decision:'approve'|'reject')=>{
  if(!projection?.task||busy||b.quarantined)return
  setBusy(true);setNotice('')
  try{
   let previewDigest=approval.previewDigest??null
   let actionRef:unknown=approval.actionRef??null
   let actionRefs=approval.actionRefs??[]
   const taskId=projection.task.taskId
   const expectedTaskRevision=approval.expectedTaskRevision??projection.task.revision??1
   const expectedControlRevision=approval.expectedControlRevision??projection.task.controlRevision??1
   const expectedBindingRevision=approval.expectedBindingRevision??1
   if(!previewDigest||!actionRef){
    const preview=await b.call<{previewDigest:string;actionRef:unknown;actions?:unknown[];bindingRevision?:number}>('cluskit.ui/previewAction',{
     sessionId:b.target.sessionId,
     taskId,
     expectedTaskRevision,
     expectedControlRevision,
     expectedBindingRevision,
     requestKey:crypto.randomUUID(),
     proposalId:approval.proposalId,
     expectedProposalDigest:approval.proposalDigest??'',
     expectedPlanRevision:0,
    },b.signal)
    previewDigest=preview.previewDigest
    actionRef=preview.actionRef
    actionRefs=preview.actions??[preview.actionRef]
   }
   await b.call('cluskit.ui/decideAction',{
    sessionId:b.target.sessionId,
    taskId,
    expectedTaskRevision,
    expectedControlRevision,
    expectedBindingRevision,
    requestKey:crypto.randomUUID(),
    reviewId:approval.reviewId??approval.proposalId,
    previewDigest,
    ...(actionRef!==undefined&&actionRef!==null?{actionRef}:{}),
    ...(actionRefs.length>1?{actionRefs}:{}),
    decision,
    ...(decision==='approve'?{confirmationPhase:1}:{}),
   },b.signal)
   setNotice(decision==='approve'?'已批准执行该操作，主对话与投影已同步。':'已拒绝该操作。')
   emitUiInvalidation({domains:['general','benchmark','delivery','configuration','incident'],sessionId:b.target.sessionId,taskId})
   if(activeTaskId)await loadProjection(activeTaskId)
  }catch(e){
   setNotice(e instanceof Error?e.message:'审批操作未能提交，请在主对话或任务详情重试。')
  }finally{setBusy(false)}
 }

 const lockedId=activeTaskId||targetTaskId||''
 const detail=lockedId?(projection?.flow??null):(flowDetail??projection?.flow??null)
 // 绝不跨任务兜底展示其他 TaskFlow 的控制面板
 const flowLockedOut=Boolean(lockedId&&detail&&!detail.nodes.some(n=>n.taskId===lockedId))
 const safeFlow=flowLockedOut?null:detail
 const task=projection?.task
 const activeNode=safeFlow?.nodes.find(n=>n.taskId===lockedId)??projection?.targetNode??null
 const ds=projection?.displayState
 const statusBadge=task?.status==='cancelled'
  ?taskStatusZh('cancelled',task.statusReason,task.controlIntent)
  :ds&&task?.controlIntent!=='stop'
   ?{text:ds.badgeText,tone:ds.tone}
   :task?taskStatusZh(task.status,task.statusReason,task.controlIntent)
   :safeFlow?flowStatusZh(safeFlow.status)
   :{text:'等待调度',tone:'gray' as const}
 // Only subagents backed by a real native child session can be projected here.
 const subagentList=(projection?.subagents??[]).filter(s=>Boolean((s.childSessionId??s.sessionId)?.trim()))
 const activeSubagent=selectedSubagentId?subagentList.find(s=>s.subagentId===selectedSubagentId)??null:null
 const nodeIdx=safeFlow&&activeNode?safeFlow.nodes.findIndex(n=>n.nodeKey===activeNode.nodeKey):-1
 const workerShort=activeNode?`Worker-${nodeIdx>=0?nodeIdx+1:1}`:'Worker-1'
 const workerTitle=activeNode?`${workerShort}${task?.code?` · ${task.code}`:''} · ${activeNode.title}`:(task?task.title:'Worker 实时投影')
 const targetChatSessionId=activeSubagent?(activeSubagent.childSessionId??activeSubagent.sessionId??null):(projection?.executionSessionId??null)
 const retained=useRetainedWorkerSession(b.nativeChat?.sessions,targetChatSessionId,refreshTick)
 const canRenderNativeChat=Boolean(b.nativeChat&&retained.ref&&retained.state!=='error')
 const renderNativeChat=(sessionTitle:string)=>canRenderNativeChat&&b.nativeChat&&retained.ref?(
  <div className="cluskit-wp-chat-host" data-testid="cluskit-wp-native-conversation" aria-label={sessionTitle}>
   <b.nativeChat.SessionProvider session={retained.ref} empty={()=><p className="cluskit-dock-info">正在加载 {sessionTitle} 对话流…</p>}>
    {b.nativeChat.renderConversation()}
   </b.nativeChat.SessionProvider>
  </div>
 ):null
 const renderUnavailable=(label:string,isSubagent=false)=>{
  if(retained.state==='loading'){
   return <div className="cluskit-wp-fallback-scroll" data-testid="cluskit-wp-native-unavailable">
    <p className="cluskit-dock-info" role="status">正在连接 {label} 原生会话流…</p>
   </div>
  }
  const histEvents=projection?.sessionEvents??[]
  const histCalls=projection?.toolCalls??[]
  const histReports=projection?.reports??[]
  const hasHistory=histEvents.length>0||histCalls.length>0||histReports.length>0
  if(!isSubagent&&retained.state==='error'&&hasHistory){
   return <WorkerHistoryReplay events={histEvents} toolCalls={histCalls} reports={histReports}/>
  }
  return <div className="cluskit-wp-fallback-scroll" data-testid="cluskit-wp-native-unavailable">
   <p className="cluskit-dock-info" role="status">
    {retained.state==='error'?`${label} 原生会话流暂不可用，请点击右上角刷新重试。`:`${label} 尚未建立可挂载的原生会话流。`}
   </p>
  </div>
 }

 // Subagent 下钻投影视图（统一走 DSH 原生 SessionProvider + conversation.content，无第二套兜底 UI）
 if(activeSubagent){
  const done=activeSubagent.status==='completed'
  const subChat=renderNativeChat(`${activeSubagent.label} 原生对话`)
  return <div className={`cluskit-worker-projection${subChat?' is-native-chat':''}`} data-testid="cluskit-subagent-projection">
   <header className="cluskit-wp-lineage-bar">
    <nav className="cluskit-wp-lineage" aria-label="子智能体血缘面包屑">
     <Button size="sm" variant="ghost" className="cluskit-wp-back-btn" onClick={()=>setSelectedSubagentId(null)}>
      <IconChevronLeftOutlineRegular size={13}/> {workerShort}
     </Button>
     <IconChevronRightOutlineRegular size={12}/>
     <strong className="cluskit-wp-lineage-cur" title={`${activeSubagent.label} · ${activeSubagent.objective}`}>{activeSubagent.label} · {activeSubagent.objective}</strong>
    </nav>
    <Tag tone={done?'success':activeSubagent.status==='failed'||activeSubagent.status==='aborted'?'danger':'info'}>
     {done?'已完成':activeSubagent.status==='running'?'只读调查中':'已结束'}
    </Tag>
    <Button size="sm" variant="ghost" className="cluskit-icon-btn" title="刷新子智能体投影" onClick={()=>setRefreshTick(n=>n+1)}>
     <IconRefreshOutlineRegular size={14}/>
    </Button>
   </header>

   {subChat??renderUnavailable(activeSubagent.label,true)}

   <footer className="cluskit-wp-readonly-composer" role="status">
    <span className="cluskit-wp-readonly-hint" title={done?'一次性子智能体记录 · 不支持直接输入':'子智能体只读 · 不支持直接输入'}><strong>{done?'一次性子智能体记录':'子智能体只读'}</strong><span className="cluskit-wp-readonly-sub"> · 不支持直接输入</span></span>
    <div className="cluskit-wp-readonly-right">
     <WorkerExecutionModelReadout model={projection?.executionModel}/>
     {projection?.executionModel&&<span className="cluskit-wp-readonly-sep" aria-hidden="true"/>}
     <Button size="sm" variant="ghost" className="cluskit-wp-readonly-action" onClick={()=>setSelectedSubagentId(null)}>返回 {workerShort}</Button>
    </div>
   </footer>
  </div>
 }

 const workerChat=renderNativeChat(workerTitle)
 const visibleApprovals=workerChat?(projection?.approvals??[]).filter(a=>a.state==='pending'):(projection?.approvals??[])
 const pendingQuestions=(projection?.questions??[]).filter(q=>q.state!=='answered')
 return <div className={`cluskit-worker-projection${workerChat?' is-native-chat':''}`} data-testid="cluskit-worker-projection">
  <header className="cluskit-wp-lineage-bar">
   <nav className="cluskit-wp-lineage" aria-label="执行血缘">
    {!targetTaskId&&flows.length>1?<DshSelect className="cluskit-wp-flow-select" label="切换任务流" value={selectedFlowId}
     options={flows.map(f=>({value:f.flowId,label:f.title}))}
     onChange={val=>{const f=flows.find(x=>x.flowId===val);if(f){setSelectedFlowId(f.flowId);setFlowDetail(f);const tid=f.nodes.find(n=>n.taskId)?.taskId??'';setActiveTaskId(tid)}}}/>:<span className="cluskit-wp-lineage-root" title={safeFlow?safeFlow.title:(task?.code?`独立执行任务 · ${task.code}`:'独立执行任务')}>{safeFlow?safeFlow.title:(task?.code?`独立任务 · ${task.code}`:'独立任务')}</span>}
    <IconChevronRightOutlineRegular size={12}/>
    <strong className="cluskit-wp-lineage-cur" title={workerTitle}>{workerTitle}</strong>
   </nav>
   <div className="cluskit-wp-bar-actions">
    <Tag tone={tagTone(statusBadge.tone)}>{statusBadge.text}</Tag>
    <Button size="sm" variant="ghost" className="cluskit-icon-btn" title="刷新实时投影" disabled={busy}
     onClick={()=>{setRefreshTick(n=>n+1);if(activeTaskId)void loadProjection(activeTaskId);else void loadSessionFlows()}}>
     <IconRefreshOutlineRegular size={14}/>
    </Button>
   </div>
  </header>

  {((safeFlow&&safeFlow.nodes.length>1)||subagentList.length>0)&&<div className="cluskit-wp-substrip">
   {safeFlow&&safeFlow.nodes.length>1&&<div className="cluskit-wp-siblings" role="group" aria-label="同源节点切换">
    {safeFlow.nodes.map((n,i)=>{
     const ns=nodeStatusZh(n.status)
     const current=n.taskId===lockedId
     return <Button key={n.nodeKey} size="sm" variant={current?'primary':'ghost'} className={`cluskit-wp-pill${current?' is-active':''}`} disabled={!n.taskId}
      title={`${i+1}. ${n.title} (${ns.text})`}
      onClick={()=>{if(n.taskId){setActiveTaskId(n.taskId);b.openTask?.(n.taskId,'cluskit-worker-projection')}}}>
      <StateDot size={8} state={n.status==='completed'?'done':n.status==='failed'?'error':n.status==='running'?'ongoing':n.status==='waiting_user'||n.status==='partial_completed'?'warning':'idle'}/>
      <span>Worker-{i+1}</span>
     </Button>
    })}
   </div>}
   {subagentList.length>0&&<div className="cluskit-wp-siblings" role="group" aria-label="受控子智能体">
    {subagentList.map(s=><Button key={s.subagentId} size="sm" variant="ghost" className="cluskit-wp-pill"
     title={`${s.label} · ${s.objective}`} onClick={()=>setSelectedSubagentId(s.subagentId)}>
     <IconBranchOutlineRegular size={11}/>
     <span>{s.label}</span>
    </Button>)}
   </div>}
  </div>}

  {notice&&<p className="cluskit-dock-info cluskit-wp-notice" role="status">{notice}</p>}

  {!projection&&(targetTaskId||flows.length===0)&&<div className="cluskit-wp-fallback-scroll">
   <p className="cluskit-dock-info">{targetTaskId?'正在等待该任务的 Worker 分配或执行记录…':'当前会话暂无 Worker 执行记录。'}</p>
  </div>}

  {projection&&<>
   {workerChat??renderUnavailable(workerShort)}

   {visibleApprovals.map(a=>{
    const pending=a.state==='pending'
    return <section key={a.proposalId} className="cluskit-wp-approval-card" data-testid="cluskit-wp-approval-card">
     <div className="cluskit-wp-approval-strip">
      <StateDot state={pending?'warning':a.state==='approve'?'done':'error'}/>
      <span>{pending?'等待批准':a.state==='approve'?'已批准执行':'已拒绝'}</span>
     </div>
     <div className="cluskit-wp-approval-body">
      <div className="cluskit-wp-approval-title">请求批准写入操作：{a.summary}</div>
      <dl className="cluskit-dock-fields">
       <div><dt>调用工具</dt><dd>{a.toolName||a.actionKey}</dd></div>
       <div><dt>影响范围</dt><dd>{a.targets?.length?a.targets.join('、'):'当前任务关联设备'}</dd></div>
       <div><dt>变更影响</dt><dd>{a.impact||'集群写变更操作'}</dd></div>
       <div><dt>拦截原因</dt><dd>{a.interceptReason||'当前权限模式需用户批准'}</dd></div>
      </dl>
      <div className="cluskit-wp-approval-footer">
       <small>主对话与本页状态实时同步</small>
       {pending?<div className="cluskit-dock-actions">
        <Button size="sm" variant="outline" disabled={busy||b.quarantined} onClick={()=>void decideApproval(a,'reject')}>拒绝</Button>
        <Button size="sm" variant="primary" disabled={busy||b.quarantined} onClick={()=>void decideApproval(a,'approve')}>批准执行</Button>
       </div>:<Tag tone={a.state==='approve'?'success':'danger'}>{a.state==='approve'?'已批准':'已拒绝'}</Tag>}
      </div>
     </div>
    </section>
   })}

   {pendingQuestions.length>0&&<div className="cluskit-wp-gate-strip" role="status" data-testid="cluskit-wp-pending-strip">
    <span className="cluskit-wp-gate-label">
     <StateDot size={8} state="warning"/>
     <span>等待用户答复（{pendingQuestions.length} 项）· 请在主对话或任务详情处理</span>
    </span>
    <div className="cluskit-wp-gate-actions">
     {b.open&&<Button size="sm" variant="ghost" onClick={()=>b.open!('cluskit-matter-detail')}>任务详情 ›</Button>}
     {b.resume&&<Button size="sm" variant="ghost" onClick={b.resume}>主对话 ›</Button>}
    </div>
   </div>}
  </>}

  <footer className="cluskit-wp-readonly-composer" role="status">
   <span className="cluskit-wp-readonly-hint" title="只读投影 · 不支持直接输入"><strong>只读投影</strong><span className="cluskit-wp-readonly-sub"> · 不支持直接输入</span></span>
   <div className="cluskit-wp-readonly-right">
    <WorkerExecutionModelReadout model={projection?.executionModel}/>
    {projection?.executionModel&&b.resume&&<span className="cluskit-wp-readonly-sep" aria-hidden="true"/>}
    {b.resume&&<Button size="sm" variant="ghost" className="cluskit-wp-readonly-action" onClick={b.resume}>回主对话 ›</Button>}
   </div>
  </footer>
 </div>
}
