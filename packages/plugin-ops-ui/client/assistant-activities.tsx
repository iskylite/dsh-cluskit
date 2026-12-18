import {useState} from 'react'
import {Button,IconChevronRightOutlineRegular,IconCloseOutlineRegular,IconPauseOutlineRegular,IconPlayOutlineRegular,IconTerminalOutlineRegular,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {TaskFlowView} from '@cluskit/plugin-ops-store'
import type {TaskChild,TaskItem} from '../src/contract.ts'
import {taskName,failedTask,childLabel,taskLabel} from './model.ts'
import {compactRef,flowStatusZh,nodeStatusZh,patternZh} from './plain-labels.ts'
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
  {!onOpen&&expanded&&<p>{report}</p>}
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
 const activeFlows=(flows??[]).filter(f=>!['completed','cancelled'].includes(f.status))
 // Only tasks currently rendered inside activeFlows are omitted from standaloneItems;
 // any non-terminal task belonging to an ended/stale flow remains visible in `active`.
 const activeFlowTaskIds=new Set(activeFlows.flatMap(f=>f.nodes.map(n=>n.taskId).filter((x):x is string=>Boolean(x))))
 const standaloneItems=items.filter(t=>!activeFlowTaskIds.has(t.id))
 const ended=(t:TaskItem)=>failedTask(t)||t.status==='completed'||t.status==='cancelled'
 const active=standaloneItems.filter(t=>!ended(t)),recent=items.filter(ended)
 const limit=Math.max(1,4-active.length-activeFlows.length)
 const preview=recent.filter(t=>!t.onceResult&&!t.accepted&&t.reason!=='accepted').slice(0,limit)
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
     const rowTitle=`Worker-${idx+1} · ${node.title}${deps.length?`（等节点 ${deps.join(',')}）`:''}`
     return <li key={node.nodeKey} className="cluskit-tree-l2-item">
      <div className="cluskit-tree-l2-row">
       <span className="cluskit-tree-l2-label" title={rowTitle}>↳ {rowTitle}</span>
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
