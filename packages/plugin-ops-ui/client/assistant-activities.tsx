import {useState} from 'react'
import {Button,IconChevronRightOutlineRegular,IconCloseOutlineRegular,IconPauseOutlineRegular,IconPlayOutlineRegular,IconTerminalOutlineRegular,IconTreeCornerRegular,StateDot,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {SessionPanelActivityItem,SessionPanelActivityItemStatus} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {TaskFlowView} from '@cluskit/plugin-ops-store'
import type {TaskChild,TaskItem} from '../src/contract.ts'
import {taskName,failedTask,failureSummary,childLabel,taskLabel} from './model.ts'
import {compactRef,flowStatusZh,nodeStatusZh,patternZh} from './plain-labels.ts'
import {OpsMarkdown} from './ops-markdown.tsx'
import {normalizeEscapedNewlines} from '../src/markdown-normalize.ts'
import './assistant-activities.css'

// Keep the ledger ordinal visible even when a narrow panel elides the title.
export function TaskCaption({task,reference=false}:{task:TaskItem;reference?:boolean}){
 const label=taskName(task)
 const hint=reference?label+' · #'+compactRef(task.id):label
 const prefix=reference?'引用「':'',end=reference?'」':''
 return task.titleOrdinal?
  <span title={hint} className="cluskit-task-caption">{prefix}<span>{task.title}</span><span> · {task.titleOrdinal}{end}</span></span>:
  <span title={hint}>{prefix}{label}{end}</span>
}

const workerStates:Record<string,string>={
 queued:'排队中',running:'运行中',waiting:'等待中',result_pending:'提交结果中',
 completed:'已完成',failed:'未能处理',interrupted:'已中断',cancelled:'已取消',
}
const toneDots={green:'done',amber:'warning',blue:'ongoing',red:'error',gray:'idle'} as const

function lifecycle(child:TaskChild){
 const at=(ms:number)=>new Date(ms).toLocaleTimeString()
 return [child.startedAt&&'开始 '+at(child.startedAt),child.endedAt&&'结束 '+at(child.endedAt)].filter(Boolean).join(' · ')
}
function ExecutionRecord({title,report,worker=false,onOpen}:{title:string;report:string;worker?:boolean;onOpen?:(()=>void)|undefined}){
 const [expanded,setExpanded]=useState(false)
 return <>
  <Button size="sm" data-cluskit-worker={worker?'':undefined} aria-expanded={onOpen?undefined:expanded}
   title={onOpen?'打开 Worker 实时投影':title}
   onClick={()=>{if(onOpen)onOpen();else setExpanded(value=>!value)}}>
   <span>{title}</span>
   {onOpen&&<IconChevronRightOutlineRegular size={11}/>}
  </Button>
  {!onOpen&&expanded&&<div className="cluskit-dock-summary"><OpsMarkdown text={report}/></div>}
 </>
}
export function TaskExecutors({task,sessionId,openProjection}:{task:TaskItem;sessionId?:string|undefined;openProjection?:((taskId:string)=>void)|undefined}){
 const {worker,children}=task
 if(!worker&&!children.length)return null
 const launchProjection=openProjection
  ?()=>openProjection(task.id)
  :sessionId
   ?()=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId,taskId:task.id},cancelable:true}))
   :undefined
 return <ul className="cluskit-executors" aria-label="执行进展">
  {worker&&<li><ExecutionRecord worker title={'Worker Agent · '+(workerStates[worker.state]??'未知')}
   report={worker.summary||'暂无进展报告'} onOpen={launchProjection}/></li>}
  {children.map(child=>{
   const state=childLabel(child).text
   const title=child.remoteJobId?'远端作业 '+compactRef(child.remoteJobId):child.label
   return <li key={child.kind+':'+child.id}>{child.kind==='subagent'?
    <ExecutionRecord title={title+' · '+state} report={lifecycle(child)||state} onOpen={launchProjection}/>:
    <div title={title}><span>{title}</span> · {state}</div>}</li>
  })}
 </ul>
}

export function partitionSessionTasks(items:TaskItem[],flows:TaskFlowView[]){
 const activeFlows=flows.filter(f=>!['completed','cancelled'].includes(f.status))
 // Only tasks currently rendered inside activeFlows are omitted from standaloneItems;
 // any non-terminal task belonging to an ended/stale flow remains visible in `standaloneItems`.
 const activeFlowTaskIds=new Set(activeFlows.flatMap(f=>f.nodes.map(n=>n.taskId).filter((x):x is string=>Boolean(x))))
 const standaloneItems=items.filter(t=>!activeFlowTaskIds.has(t.id))
 return {activeFlows,standaloneItems}
}

function flowActivityStatus(status:string):SessionPanelActivityItemStatus{
 if(status==='waiting_user'||status==='blocked_upstream')return 'attention'
 if(status==='running')return 'running'
 if(status==='paused'||status==='pending'||status==='queued')return 'waiting'
 if(status==='completed')return 'done'
 if(status==='cancelled')return 'canceled'
 return 'failed'
}

function taskActivityStatus(task:TaskItem):SessionPanelActivityItemStatus{
 if(task.status==='completed')return 'done'
 if(task.status==='cancelled')return 'canceled'
 if(task.reason==='reconciliation_required'&&!(task.status==='waiting_user'&&task.controlIntent==='pause'))return 'attention'
 if(task.controlIntent==='pause')return task.status==='waiting_user'?'attention':'waiting'
 if(task.status==='waiting_user')return 'attention'
 if(failedTask(task)||task.status==='interrupted')return 'failed'
 if(task.reason==='queued'||task.reason==='waiting_dependencies')return 'waiting'
 return 'running'
}

function taskProgressLabel(task:TaskItem):string|undefined{
 const p=task.progress
 if(!p)return undefined
 if(p.kind==='incident')return `${p.step}/5`
 return `${Math.floor(100*p.completed/p.total)}%`
}

/**
 * Project assistant TaskFlows and standalone Tasks into DSH-native
 * `SessionPanelActivityItem` entries for `sessionPanelActivities` and
 * `ActivitySection`.
 */
export function buildSessionActivityItems(
 items:TaskItem[],
 flows:TaskFlowView[],
 opts:{
  openTask:(task:TaskItem)=>void
  onCancelFlow?:(flowId:string)=>Promise<boolean>
 },
):readonly SessionPanelActivityItem[]{
 const {activeFlows,standaloneItems}=partitionSessionTasks(items,flows)
 const flowRows:SessionPanelActivityItem[]=activeFlows.map(flow=>{
  const fst=flowStatusZh(flow.status)
  const doneCount=flow.nodes.filter(n=>n.status==='completed'||n.status==='skipped').length
  const nodeSummary=flow.nodes.slice(0,4).map((node,idx)=>`Worker-${idx+1} · ${node.title}（${nodeStatusZh(node.status).text}）`)
  return {
   id:'flow:'+flow.flowId,
   status:flowActivityStatus(flow.status),
   text:flow.title,
   time:`${doneCount}/${flow.nodes.length}`,
   action:{kind:'expand'},
   ...(opts.onCancelFlow?{onStop:()=>opts.onCancelFlow!(flow.flowId)}:{}),
   details:{
    title:flow.title,
    statusText:fst.text,
    description:[`${patternZh(flow.pattern)} · ${doneCount}/${flow.nodes.length} 节点`,...nodeSummary],
   },
  }
 })
 const taskRows:SessionPanelActivityItem[]=standaloneItems.map(task=>{
  const status=taskActivityStatus(task)
  const badge=taskLabel(task)
  const measure=taskProgressLabel(task)
  const hint=task.progress?.kind==='incident'?'处置步骤 '+measure:task.progress?.kind==='benchmark'?
   '已完成 '+task.progress.completed+'/'+task.progress.total+' 个测项':undefined
  const workerLine=task.worker?'Worker Agent · '+(workerStates[task.worker.state]??'未知'):undefined
  const childLines=task.children.slice(0,4).map(child=>
   (child.remoteJobId?'远端作业 '+compactRef(child.remoteJobId):child.label)+' · '+childLabel(child).text)
  const normalizedSummary=task.worker?.summary?normalizeEscapedNewlines(task.worker.summary):undefined
  const summaryLine=normalizedSummary
   ?(status==='failed'?failureSummary(normalizedSummary):normalizedSummary.replace(/\s+/gu,' ').trim())
   :undefined
  const description=[workerLine,hint,...childLines,summaryLine].filter((line):line is string=>Boolean(line))
  const displayTitle=task.code?`${task.code} · ${taskName(task)}`:taskName(task)
  const expandable=Boolean(task.worker||task.children.length>0)
  return {
   id:'task:'+task.id,
   status,
   text:displayTitle,
   time:status==='running'||status==='done'||status==='failed'||status==='canceled'
    ?task.updatedAt
    :(measure??badge.text),
   action:expandable?{kind:'expand'}:{kind:'goto',onClick:()=>opts.openTask(task)},
   details:{
    title:displayTitle,
    statusText:badge.text,
    ...(description.length?{description}:{}),
   },
  }
 })
 return [...flowRows,...taskRows]
}

/**
 * Native `conversation.session.panel.activity.item.content` drawer rendered
 * when a TaskFlow or standalone AI task activity row is expanded inside DSH `ActivitySection`.
 */
export function TaskActivityContent({
 itemId,items,flows,openTask,openProjection,onFlowAction,onTaskAction,
}:{
 itemId:string
 items:TaskItem[]
 flows:TaskFlowView[]
 openTask:(task:TaskItem)=>boolean
 openProjection:(taskId:string)=>void
 onFlowAction:(action:'pause'|'resume'|'cancel',flowId:string)=>void|Promise<void>
 onTaskAction?:(action:'pause'|'resume'|'cancel',task:TaskItem)=>void|Promise<void>
}){
 const [failed,setFailed]=useState(false)
 if(itemId.startsWith('task:')){
  const taskId=itemId.slice('task:'.length)
  const task=items.find(t=>t.id===taskId)
  if(!task)return null
  const label=taskLabel(task)
  const rowTitle=`Worker-1${task.code?` · ${task.code}`:''} · ${taskName(task)}`
  const terminal=task.status==='completed'||task.status==='cancelled'
  const paused=task.controlIntent==='pause'
  return <div className="cluskit-flow-drawer" data-cluskit-task-drawer={task.id}>
   <ul className="cluskit-flow-nodes" aria-label="编排执行树">
    <li className="cluskit-flow-node-item">
     <div className="cluskit-flow-node-row">
      <span className="cluskit-flow-node-dot" aria-hidden="true"><StateDot state={toneDots[label.tone]} size={11}/></span>
      <Button size="sm" variant="ghost" className="cluskit-flow-node-label" title={rowTitle} aria-label={'查看详情：'+taskName(task)} onClick={()=>setFailed(!openTask(task))}>{rowTitle}</Button>
      <span className="cluskit-flow-node-state" data-tone={label.tone}>{label.text}</span>
      <Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" data-tone="blue" title="打开 Worker/Subagent 投影"
       aria-label={`打开 ${rowTitle} 实时投影`} onClick={()=>openProjection(task.id)}>
       <IconTerminalOutlineRegular size={12}/>
      </Button>
     </div>
     {task.children.map(child=>{
      const cs=childLabel(child)
      const subTitle=child.remoteJobId?'远端作业 '+compactRef(child.remoteJobId):child.label
      return <div key={child.kind+':'+child.id} className="cluskit-flow-sub-row">
       <span className="cluskit-flow-node-dot" aria-hidden="true"><StateDot state={toneDots[cs.tone]} size={10}/></span>
       <span className="cluskit-flow-node-label" title={subTitle}>{subTitle}</span>
       <span className="cluskit-flow-node-state" data-tone={cs.tone}>{cs.text}</span>
       <Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="打开 Worker/Subagent 投影"
        aria-label={`打开 ${subTitle} 实时投影`} onClick={()=>openProjection(task.id)}>
        <IconTerminalOutlineRegular size={11}/>
       </Button>
      </div>
     })}
    </li>
   </ul>
   <div className="cluskit-flow-drawer-foot">
    <Button size="sm" variant="ghost" className="cluskit-flow-detail-link" onClick={()=>setFailed(!openTask(task))}>打开任务详情 ›</Button>
    {!terminal&&onTaskAction&&<span className="cluskit-flow-drawer-actions">
     {!paused&&task.status==='active'&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="暂停任务" aria-label="暂停任务"
      onClick={()=>void onTaskAction('pause',task)}><IconPauseOutlineRegular size={12}/></Button>}
     {paused&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="恢复任务" aria-label="恢复任务"
      onClick={()=>void onTaskAction('resume',task)}><IconPlayOutlineRegular size={12}/></Button>}
     <Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="取消任务" aria-label="取消任务"
      onClick={()=>void onTaskAction('cancel',task)}><IconCloseOutlineRegular size={12}/></Button>
    </span>}
   </div>
   {failed&&<p className="cluskit-feedback" role="status">暂时无法打开右栏详情。</p>}
  </div>
 }
 if(!itemId.startsWith('flow:'))return null
 const flowId=itemId.slice('flow:'.length)
 const flow=flows.find(f=>f.flowId===flowId)
 if(!flow)return null
 const byId=new Map(items.map(t=>[t.id,t]))
 const primaryTask=flow.nodes.map(n=>n.taskId?byId.get(n.taskId):undefined).find((t):t is TaskItem=>Boolean(t))
 return <div className="cluskit-flow-drawer" data-cluskit-flow-drawer={flow.flowId}>
  <ul className="cluskit-flow-nodes" aria-label="编排执行树">
   {flow.nodes.map((node,idx)=>{
    const ns=nodeStatusZh(node.status)
    const linkedTask=node.taskId?byId.get(node.taskId):undefined
    const deps=flow.edges.filter(e=>e.toNodeKey===node.nodeKey).map(e=>flow.nodes.findIndex(x=>x.nodeKey===e.fromNodeKey)+1).filter(x=>x>0)
    const rowTitle=`Worker-${idx+1}${linkedTask?.code?` · ${linkedTask.code}`:''} · ${node.title}${deps.length?`（等节点 ${deps.join(',')}）`:''}`
    const subagents=linkedTask?.children.filter(c=>c.kind==='subagent')??[]
    return <li key={node.nodeKey} className="cluskit-flow-node-item">
     <div className="cluskit-flow-node-row">
      <span className="cluskit-flow-node-dot" aria-hidden="true"><StateDot state={toneDots[ns.tone]} size={11}/></span>
      {linkedTask?<Button size="sm" variant="ghost" className="cluskit-flow-node-label" title={rowTitle} aria-label={'查看详情：'+taskName(linkedTask)} onClick={()=>setFailed(!openTask(linkedTask))}>{rowTitle}</Button>:<span className="cluskit-flow-node-label" title={rowTitle}>{rowTitle}</span>}
      <span className="cluskit-flow-node-state" data-tone={ns.tone}>{ns.text}</span>
      {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" data-tone="blue" title="打开 Worker/Subagent 投影"
       aria-label={`打开 ${rowTitle} 实时投影`} onClick={()=>openProjection(node.taskId!)}>
       <IconTerminalOutlineRegular size={12}/>
      </Button>}
     </div>
     {subagents.map(child=>{
      const cs=childLabel(child)
      const subTitle=child.remoteJobId?'远端作业 '+compactRef(child.remoteJobId):child.label
      return <div key={child.kind+':'+child.id} className="cluskit-flow-sub-row">
       <span className="cluskit-flow-node-dot" aria-hidden="true"><StateDot state={toneDots[cs.tone]} size={10}/></span>
       <span className="cluskit-flow-node-label" title={subTitle}>{subTitle}</span>
       <span className="cluskit-flow-node-state" data-tone={cs.tone}>{cs.text}</span>
       {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="打开 Worker/Subagent 投影"
        aria-label={`打开 ${subTitle} 实时投影`} onClick={()=>openProjection(node.taskId!)}>
        <IconTerminalOutlineRegular size={11}/>
       </Button>}
      </div>
     })}
    </li>
   })}
  </ul>
  <div className="cluskit-flow-drawer-foot">
   {primaryTask?<Button size="sm" variant="ghost" className="cluskit-flow-detail-link" onClick={()=>setFailed(!openTask(primaryTask))}>打开任务详情 ›</Button>:<span/>}
   {flow.status!=='completed'&&flow.status!=='cancelled'&&<span className="cluskit-flow-drawer-actions">
    {flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="暂停任务流" aria-label="暂停任务流"
     onClick={()=>void onFlowAction('pause',flow.flowId)}><IconPauseOutlineRegular size={12}/></Button>}
    {flow.status==='paused'&&<Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="恢复任务流" aria-label="恢复任务流"
     onClick={()=>void onFlowAction('resume',flow.flowId)}><IconPlayOutlineRegular size={12}/></Button>}
    <Button size="sm" variant="ghost" className="cluskit-flow-icon-btn" title="取消任务流" aria-label="取消任务流"
     onClick={()=>void onFlowAction('cancel',flow.flowId)}><IconCloseOutlineRegular size={12}/></Button>
   </span>}
  </div>
  {failed&&<p className="cluskit-feedback" role="status">暂时无法打开右栏详情。</p>}
 </div>
}

/**
 * Native `conversation.session.panel.activity.item.actions` row-end control:
 * - TaskFlows and expandable standalone AI tasks get a quick "open task detail" chevron button.
 * - Simple standalone tasks keep DSH's pass-through goto marker.
 */
export function TaskActivityItemActions({
 itemId,items,flows,openTask,dismissOverlay,
}:{
 itemId:string
 items:TaskItem[]
 flows:TaskFlowView[]
 openTask:(task:TaskItem)=>boolean
 openProjection?:(taskId:string)=>void
 dismissOverlay:()=>void
}){
 if(itemId.startsWith('flow:')){
  const flowId=itemId.slice('flow:'.length)
  const flow=flows.find(f=>f.flowId===flowId)
  const byId=new Map(items.map(t=>[t.id,t]))
  const primaryTask=flow?.nodes.map(n=>n.taskId?byId.get(n.taskId):undefined).find((t):t is TaskItem=>Boolean(t))
  if(!primaryTask)return null
  return <Button size="sm" variant="ghost" title="打开任务详情" aria-label="打开任务详情"
   onClick={()=>{if(openTask(primaryTask))dismissOverlay()}}>
   <IconChevronRightOutlineRegular size={14}/>
  </Button>
 }
 if(itemId.startsWith('task:')){
  const taskId=itemId.slice('task:'.length)
  const task=items.find(t=>t.id===taskId)
  if(task&&(task.worker||task.children.length>0)){
   return <Button size="sm" variant="ghost" title="打开任务详情" aria-label={`打开 ${taskName(task)} 任务详情`}
    onClick={()=>{if(openTask(task))dismissOverlay()}}>
    <IconChevronRightOutlineRegular size={14}/>
   </Button>
  }
  return <span className="cluskit-activity-goto" data-activity-action="goto" aria-hidden="true">
   <IconChevronRightOutlineRegular size={14}/>
  </span>
 }
 return null
}

/** Standalone fallback list used inside the rightbar when no taskId param is selected. */
export function TaskActivities({items,flows,sessionId,open,openProjection,onFlowAction}:{
 items:TaskItem[]
 flows?:TaskFlowView[]
 sessionId?:string
 open:(task:TaskItem)=>boolean
 openProjection?:(taskId:string)=>void
 onFlowAction?:(action:'pause'|'resume'|'cancel',flowId:string)=>void|Promise<void>
}){
 const [expanded,setExpanded]=useState(false),[failed,setFailed]=useState(false)
 const byId=new Map(items.map(t=>[t.id,t]))
 const {activeFlows,standaloneItems}=partitionSessionTasks(items,flows??[])
 const ended=(t:TaskItem)=>failedTask(t)||t.status==='completed'||t.status==='cancelled'
 const active=standaloneItems.filter(t=>!ended(t)),recent=items.filter(ended)
 const limit=Math.max(1,4-active.length-activeFlows.length)
 const preview=recent.filter(t=>!t.accepted&&t.reason!=='accepted').slice(0,limit)
 const shown=[...active,...(expanded?recent:preview)]
 const triggerProjection=(taskId:string)=>{
  if(openProjection)openProjection(taskId)
  else if(sessionId)window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId,taskId},cancelable:true}))
 }
 return <div className="cluskit-activity-tree" data-testid="cluskit-activity-tree" data-cluskit-session-ui>
  {activeFlows.length>0&&<ul className="cluskit-tree-flows" aria-label="编排任务流">{activeFlows.map(flow=>{
   const fst=flowStatusZh(flow.status)
   const doneCount=flow.nodes.filter(n=>n.status==='completed'||n.status==='skipped').length
   const primaryTask=flow.nodes.map(n=>n.taskId?byId.get(n.taskId):undefined).find((t):t is TaskItem=>Boolean(t))
   return <li key={flow.flowId} className="cluskit-tree-l1">
    <div className="cluskit-tree-l1-head">
     <span className="cluskit-tree-dot" data-tone={fst.tone} aria-hidden/>
     <strong title={`${flow.title}（${patternZh(flow.pattern)}）`}>{flow.title}</strong>
     <small className="cluskit-tree-progress">{doneCount}/{flow.nodes.length}</small>
     <Tag tone={fst.tone==='green'?'success':fst.tone==='red'?'danger':fst.tone==='blue'?'info':fst.tone==='amber'?'warning':'neutral'}>{fst.text}</Tag>
    </div>
    <ul className="cluskit-tree-l2">{flow.nodes.map((node,idx)=>{
     const ns=nodeStatusZh(node.status)
     const linkedTask=node.taskId?byId.get(node.taskId):undefined
     const deps=flow.edges.filter(e=>e.toNodeKey===node.nodeKey).map(e=>flow.nodes.findIndex(x=>x.nodeKey===e.fromNodeKey)+1).filter(x=>x>0)
     const rowTitle=`Worker-${idx+1}${linkedTask?.code?` · ${linkedTask.code}`:''} · ${node.title}${deps.length?`（等节点 ${deps.join(',')}）`:''}`
     return <li key={node.nodeKey} className="cluskit-tree-l2-item">
      <div className="cluskit-tree-l2-row">
       <span className="cluskit-tree-l2-label" title={rowTitle}><IconTreeCornerRegular size={12} aria-hidden/> {rowTitle}</span>
       <Tag className="cluskit-tree-node-tag" tone={ns.tone==='green'?'success':ns.tone==='red'?'danger':ns.tone==='blue'?'info':ns.tone==='amber'?'warning':'neutral'}>{ns.text}</Tag>
       {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn cluskit-tree-proj-btn" title="打开 Worker/Subagent 投影"
        onClick={()=>triggerProjection(node.taskId!)}><IconTerminalOutlineRegular size={12}/></Button>}
      </div>
      {linkedTask&&<TaskExecutors task={linkedTask} sessionId={sessionId} openProjection={openProjection}/>}
     </li>
    })}</ul>
    <div className="cluskit-tree-l1-foot">
     {primaryTask?<Button size="sm" variant="ghost" className="cluskit-tree-detail-link" onClick={()=>setFailed(!open(primaryTask))}>打开任务详情 ›</Button>:<span/>}
     {flow.status!=='completed'&&flow.status!=='cancelled'&&<span className="cluskit-tree-actions">
      {flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title="暂停任务流" onClick={()=>void onFlowAction?.('pause',flow.flowId)}><IconPauseOutlineRegular size={11}/></Button>}
      {flow.status==='paused'&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title="恢复任务流" onClick={()=>void onFlowAction?.('resume',flow.flowId)}><IconPlayOutlineRegular size={11}/></Button>}
      <Button size="sm" variant="ghost" className="cluskit-tree-icon-btn cluskit-tree-cancel" title="取消任务流" onClick={()=>void onFlowAction?.('cancel',flow.flowId)}><IconCloseOutlineRegular size={11}/></Button>
     </span>}
    </div>
   </li>
  })}</ul>}
  <ul>{shown.map(task=>{
   const badge=taskLabel(task),progress=task.progress
   const measure=progress?.kind==='incident'?progress.step+'/5':progress?.kind==='benchmark'?
    Math.floor(100*progress.completed/progress.total)+'%':null
   const hint=progress?.kind==='incident'?'处置步骤 '+measure:progress?.kind==='benchmark'?
    '已完成 '+progress.completed+'/'+progress.total+' 个测项':null
   return <li key={task.id} data-activity-row={task.id}>
    <div className="cluskit-activity-item-row">
     <Button size="sm" className="cluskit-activity-row" data-tone={badge.tone}
      onClick={()=>setFailed(!open(task))} aria-label={'查看详情：'+taskName(task)}>
      <TaskCaption task={task}/>
      <small title={[badge.text,badge.secondary,hint].filter(Boolean).join(' · ')}>
       {badge.secondary??(badge.tone==='blue'&&measure?measure:badge.text)}
      </small>
      <IconChevronRightOutlineRegular size={12}/>
     </Button>
     {(task.worker||task.children.length>0)&&(openProjection||sessionId)&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn cluskit-tree-proj-btn"
      title="打开 Worker/Subagent 投影" onClick={()=>triggerProjection(task.id)}><IconTerminalOutlineRegular size={12}/></Button>}
    </div>
    <TaskExecutors task={task} sessionId={sessionId} openProjection={openProjection}/>
   </li>
  })}</ul>
  {recent.length>preview.length&&<Button size="sm" className="cluskit-history-fold" aria-expanded={expanded}
   onClick={()=>setExpanded(prev=>!prev)}>{expanded?'收起最近已完成':`最近已完成（${recent.length-preview.length}）`}</Button>}
  {failed&&<p className="cluskit-feedback" role="status">暂时无法打开右栏详情。</p>}
 </div>
}
