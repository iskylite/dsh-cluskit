import {useCallback,useEffect,useState,type ReactNode} from 'react'
import type {ISessions,SessionReference} from '@deepseek-ai/dsh-api-session-controller/client'
import type {SessionProviderComponent} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import {
 Button,
 IconChevronLeftOutlineRegular,
 IconBranchOutlineRegular,
 IconCheckOutlineRegular,
 IconChevronRightOutlineRegular,
 IconRefreshOutlineRegular,
 IconWarningTriangleOutlineRegular,
 StateDot,
 Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {TaskDisplayState,TaskFlowView} from '@cluskit/plugin-ops-store'
import type {DockBase,DockKind} from './dock-pages.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {DshSelect} from './dsh-select.tsx'
import {compactRef,flowStatusZh,formatShortTime,nodeStatusZh,taskStatusZh} from './plain-labels.ts'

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

export interface WorkerProjectionData {
 lockedTaskId:string|null
 flow:TaskFlowView|null
 targetNode:{nodeKey:string;title:string;domain:string;status:string;taskId:string|null;attempt:number} | null
 task:{taskId:string;title:string;status:string;statusReason:string;controlIntent:string;revision?:number;controlRevision?:number;updatedAt:number}|null
 executionSessionId:string|null
 toolCalls:{callId:string;connectionName:string;toolName:string;publicName:string;status:string;durationMs:number;argsRedacted?:string|null;previewText:string;errorCode:string|null;errorDetail?:string|null;createdAt:number}[]
 displayState?:TaskDisplayState|null
 questions:{questionId:string;prompt:string;state:string;answer:string|null}[]
 approvals:WorkerProjectionApproval[]
 subagents?:WorkerProjectionSubagent[]
 reports:{resultId:string;kind:string;summary:string;storedAt:number;appliedAt:number|null}[]
 sessionEvents:{kind:'thinking'|'tool_call'|'tool_result'|'subagent'|'report'|'message';title:string;detail:string;status?:string;at:number}[]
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

function useRetainedWorkerSession(sessions:ISessions|undefined,sessionId:string|null){
 const [ref,setRef]=useState<SessionReference|null>(null)
 const [state,setState]=useState<'idle'|'loading'|'ready'|'error'>('idle')
 useEffect(()=>{
  if(!sessions||!sessionId){setRef(null);setState('idle');return}
  const controller=new AbortController()
  let next:SessionReference|null=null
  let cancelled=false
  setState('loading')
  try{
   next=sessions.retain(sessionId as SessionId,{source:'cluskitWorker',facets:{conversation:true},signal:controller.signal})
   setRef(next)
   void next.ready.then(()=>{if(!cancelled)setState('ready')},()=>{if(!cancelled)setState('error')})
  }catch{
   setRef(null);setState('error')
  }
  return()=>{cancelled=true;controller.abort();next?.release();setRef(null)}
 },[sessions,sessionId])
 return {ref,state}
}

const tagTone=(tone:'green'|'amber'|'red'|'blue'|'gray')=>
 tone==='green'?'success':tone==='red'?'danger':tone==='blue'?'info':tone==='amber'?'warning':'neutral'

/** 独立右侧栏「Worker 实时投影」Tab（cluskit-worker-projection）：极简血缘栏 + 全高 DSH 原生会话（`conversation.content`）+ 只读状态条。 */
export function DockWorkerProjectionPage({b}:WorkerProjectionTabProps){
 const targetTaskId=b.target.taskId
 const [projection,setProjection]=useState<WorkerProjectionData|null>(null)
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
 const statusBadge=task?taskStatusZh(task.status,task.statusReason,task.controlIntent):safeFlow?flowStatusZh(safeFlow.status):{text:'等待调度',tone:'gray' as const}
 const thinkingItems=(projection?.sessionEvents??[]).filter(e=>e.kind==='thinking')
 const legacySubagents:WorkerProjectionSubagent[]=(projection?.sessionEvents??[]).filter(e=>e.kind==='subagent').map((e,idx)=>{
  let parsed:{objective?:string;targetSubset?:string[]}={}
  try{parsed=JSON.parse(e.detail)}catch{}
  return {
   subagentId:`sub-ev-${idx+1}`,
   label:`Sub-${idx+1}`,
   objective:parsed.objective||e.title,
   targetSubset:Array.isArray(parsed.targetSubset)?parsed.targetSubset:[],
   allowedTools:['只读 MCP / 台账'],
   status:e.status??'completed',
   summary:null,
   startedAt:e.at,
   calls:[],
  } satisfies WorkerProjectionSubagent
 })
 const subagentList=(projection?.subagents?.length?projection.subagents:legacySubagents)
 const activeSubagent=selectedSubagentId?subagentList.find(s=>s.subagentId===selectedSubagentId)??null:null
 const nodeIdx=safeFlow&&activeNode?safeFlow.nodes.findIndex(n=>n.nodeKey===activeNode.nodeKey):-1
 const workerShort=activeNode?`Worker-${nodeIdx>=0?nodeIdx+1:1}`:'Worker-1'
 const workerTitle=activeNode?`${workerShort} · ${activeNode.title}`:(task?task.title:'Worker 实时投影')
 const targetChatSessionId=activeSubagent?(activeSubagent.childSessionId??activeSubagent.sessionId??null):(projection?.executionSessionId??null)
 const retained=useRetainedWorkerSession(b.nativeChat?.sessions,targetChatSessionId)
 const canRenderNativeChat=Boolean(b.nativeChat&&retained.ref&&retained.state!=='error')
 const renderNativeChat=(sessionTitle:string)=>canRenderNativeChat&&b.nativeChat&&retained.ref?(
  <div className="cluskit-wp-chat-host" data-testid="cluskit-wp-native-conversation" aria-label={sessionTitle}>
   <b.nativeChat.SessionProvider session={retained.ref} empty={()=><p className="cluskit-dock-info">正在加载 {sessionTitle} 对话流…</p>}>
    {b.nativeChat.renderConversation()}
   </b.nativeChat.SessionProvider>
  </div>
 ):null

 // Subagent 下钻投影视图（对齐 DSH ui-subagent/sidebar-chat + SubagentHeaderLineage + SubagentReadOnlyComposer）
 if(activeSubagent){
  const done=activeSubagent.status==='completed'
  const subChat=renderNativeChat(`${activeSubagent.label} 标准对话`)
  return <div className={`cluskit-worker-projection${subChat?' is-native-chat':''}`} data-testid="cluskit-subagent-projection">
   <header className="cluskit-wp-lineage-bar">
    <nav className="cluskit-wp-lineage" aria-label="子智能体血缘面包屑">
     <Button size="sm" variant="ghost" className="cluskit-wp-back-btn" onClick={()=>setSelectedSubagentId(null)}>
      <IconChevronLeftOutlineRegular size={13}/> {workerShort}
     </Button>
     <IconChevronRightOutlineRegular size={12}/>
     <strong title={`${activeSubagent.label} · ${activeSubagent.objective}`}>{activeSubagent.label} · {activeSubagent.objective}</strong>
    </nav>
    <Tag tone={done?'success':activeSubagent.status==='failed'||activeSubagent.status==='aborted'?'danger':'info'}>
     {done?'已完成':activeSubagent.status==='running'?'只读调查中':'已结束'}
    </Tag>
   </header>

   {subChat??<div className="cluskit-wp-fallback-scroll">
    <section className="cluskit-dock-box" data-testid="cluskit-subagent-scope-card">
     <header><h3>继承的执行范围（只读受控）</h3><Tag tone="info">零写权限</Tag></header>
     <dl className="cluskit-dock-fields">
      <div><dt>目标对象</dt><dd>{activeSubagent.targetSubset.length?activeSubagent.targetSubset.join('、'):'继承父任务范围'}</dd></div>
      <div><dt>可用工具</dt><dd>{activeSubagent.allowedTools.join('、')}</dd></div>
      <div><dt>生命周期</dt><dd>随父 {workerShort} 自动回收</dd></div>
     </dl>
    </section>

    <section className="cluskit-dock-box">
     <header><h3>子智能体工具调用</h3><Tag tone="neutral">{activeSubagent.calls.length} 次调用</Tag></header>
     {activeSubagent.calls.length>0?<table className="cluskit-flow-table">
      <thead><tr><th>工具调用</th><th>目标</th><th>耗时</th><th>结果</th></tr></thead>
      <tbody>{activeSubagent.calls.map((c,i)=><tr key={i}>
       <td>{c.tool}</td><td>{c.targets}</td><td>{c.duration}</td><td>{c.result}</td>
      </tr>)}</tbody>
     </table>:<p className="cluskit-dock-info">本次子智能体聚焦只读台账/历史或分片调查，未产生独立外呼记录。</p>}
    </section>

    {activeSubagent.summary&&<section className="cluskit-dock-box">
     <header><h3>返回给父 {workerShort} 的结构化摘要</h3></header>
     <p className="cluskit-dock-summary">{activeSubagent.summary}</p>
    </section>}
   </div>}

   <footer className="cluskit-wp-readonly-composer" role="status">
    <span><strong>{done?'一次性子智能体记录':'子智能体只读视图'}</strong> · 仅展示执行过程，不支持直接输入</span>
    <Button size="sm" variant="ghost" onClick={()=>setSelectedSubagentId(null)}>返回 {workerShort}</Button>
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
     onChange={val=>{const f=flows.find(x=>x.flowId===val);if(f){setSelectedFlowId(f.flowId);setFlowDetail(f);const tid=f.nodes.find(n=>n.taskId)?.taskId??'';setActiveTaskId(tid)}}}/>:<span className="cluskit-wp-lineage-root" title={safeFlow?safeFlow.title:'独立执行任务'}>{safeFlow?safeFlow.title:'独立任务'}</span>}
    <IconChevronRightOutlineRegular size={12}/>
    <strong className="cluskit-wp-lineage-cur" title={workerTitle}>{workerTitle}</strong>
   </nav>
   <div className="cluskit-wp-bar-actions">
    <Tag tone={tagTone(statusBadge.tone)}>{statusBadge.text}</Tag>
    <Button size="sm" variant="ghost" className="cluskit-icon-btn" title="刷新实时投影" disabled={busy}
     onClick={()=>{if(activeTaskId)void loadProjection(activeTaskId);else void loadSessionFlows()}}>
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
   {workerChat??<div className="cluskit-wp-fallback-scroll">
    {thinkingItems.length>0&&<section className="cluskit-dock-box cluskit-wp-thinking">
     <OpsDisclosure title={`思考过程（${thinkingItems.length} 段）`}>
      {thinkingItems.map((item,idx)=><p key={idx} className="cluskit-dock-summary">{item.detail}</p>)}
     </OpsDisclosure>
    </section>}

    <section className="cluskit-dock-box">
     <header>
      <h3>MCP 与工具调用回执</h3>
      <Tag tone={projection.toolCalls.length?'success':'neutral'}>{projection.toolCalls.length} 次真实调用</Tag>
     </header>
     {projection.toolCalls.length===0?<p className="cluskit-dock-info">本次执行尚未产生独立会话流（可能尚未启动或在会话建立前已中止）。</p>
      :<ul className="cluskit-wp-tools">{projection.toolCalls.map(c=>{
       const ok=c.status==='ok'||c.status==='succeeded'
       const blocked=c.status==='blocked'
       return <li key={c.callId} className="cluskit-wp-tool-card">
        <div className="cluskit-wp-tool-head">
         <span><strong>{c.toolName}</strong> <small>· {c.connectionName} · {c.durationMs}ms · {formatShortTime(c.createdAt)}</small></span>
         <Tag tone={ok?'success':blocked?'warning':'danger'}>{ok?'调用成功':blocked?'已拦截':'调用异常'}</Tag>
        </div>
        {c.errorCode&&<p className="cluskit-wp-err"><IconWarningTriangleOutlineRegular size={13}/> {c.errorCode}</p>}
        {c.previewText&&<div className="cluskit-wp-collapse"><OpsDisclosure title="查看脱敏工具输出">
         <pre>{c.previewText}</pre>
        </OpsDisclosure></div>}
       </li>
      })}</ul>}
    </section>

    <section className="cluskit-dock-box">
     <header><h3>阶段汇报与结构化结果</h3><Tag tone={projection.reports.length?'info':'neutral'}>{projection.reports.length} 条记录</Tag></header>
     {projection.reports.length===0?<p className="cluskit-dock-info">Worker 正在汇总或尚未提交阶段汇报。</p>
      :<ul className="cluskit-wp-reports">{projection.reports.map(r=><li key={r.resultId}>
       <div className="cluskit-wp-tool-head">
        <strong><IconCheckOutlineRegular size={13}/> {r.kind==='ready'?'阶段完成汇报':r.kind==='waiting'?'等待用户确认':r.kind==='blocked'?'执行受阻':r.kind==='failed'?'执行失败':'进度更新'}</strong>
        <small>{formatShortTime(r.storedAt)}</small>
       </div>
       <p className="cluskit-dock-summary">{r.summary}</p>
      </li>)}</ul>}
    </section>

    <div className="cluskit-tech-details"><OpsDisclosure title="技术与审计标识">
     <p>目标任务：{compactRef(projection.task?.taskId)}{projection.executionSessionId?` · 执行会话：${compactRef(projection.executionSessionId)}`:''}{safeFlow?` · 编排流：${compactRef(safeFlow.flowId)}`:''}</p>
    </OpsDisclosure></div>
   </div>}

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

   {pendingQuestions.length>0&&<section className="cluskit-dock-box cluskit-wp-gate">
    <header><h3>待答问题（与主对话实时同步）</h3><Tag tone="warning">待交互</Tag></header>
    {pendingQuestions.map(q=><div key={q.questionId} className="cluskit-wp-gate-row">
     <div><strong>{q.prompt}</strong></div>
     <Tag tone="warning">等待回答</Tag>
    </div>)}
    <div className="cluskit-dock-actions">
     {b.open&&<Button size="sm" variant="primary" onClick={()=>b.open!('cluskit-matter-detail')}>在任务详情处理</Button>}
     {b.resume&&<Button size="sm" variant="outline" onClick={b.resume}>回主对话确认</Button>}
    </div>
   </section>}
  </>}

  <footer className="cluskit-wp-readonly-composer" role="status">
   <span><strong>执行投影只读视图</strong> · 实时投影执行过程，不支持直接输入</span>
   {b.resume&&<Button size="sm" variant="ghost" onClick={b.resume}>回主对话 ›</Button>}
  </footer>
 </div>
}
