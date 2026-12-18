import {useState} from 'react'
import {Button,IconChevronRightOutlineRegular,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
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
function ExecutionRecord({title,report,worker=false}:{title:string;report:string;worker?:boolean}){
 const [expanded,setExpanded]=useState(false)
 return <>
  <Button size="sm" data-cluskit-worker={worker?'':undefined} aria-expanded={expanded}
   onClick={()=>setExpanded(value=>!value)}><span>{title}</span></Button>
  {expanded&&<p>{report}</p>}
 </>
}
export function TaskExecutors({task}:{task:TaskItem}){
 const {worker,children}=task
 if(!worker&&!children.length)return null
 return <ul className="cluskit-executors" aria-label="执行进展">
  {worker&&<li><ExecutionRecord worker title={'Worker Agent · '+(workerStates[worker.state]??'未知')}
   report={worker.summary||'暂无进展报告'}/></li>}
  {children.map(child=>{
   const state=childLabel(child).text
   const title=child.remoteJobId?'远端作业 '+compactRef(child.remoteJobId):child.label
   return <li key={child.kind+':'+child.id}>{child.kind==='subagent'?
    <ExecutionRecord title={title+' · '+state} report={lifecycle(child)||state}/>:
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
 const flowTaskIds=new Set((flows??[]).flatMap(f=>f.nodes.map(n=>n.taskId).filter((x):x is string=>Boolean(x))))
 const activeFlows=(flows??[]).filter(f=>!['completed','cancelled'].includes(f.status))
 const standaloneItems=items.filter(t=>!flowTaskIds.has(t.id))
 const ended=(t:TaskItem)=>failedTask(t)||t.status==='completed'||t.status==='cancelled'
 const active=standaloneItems.filter(t=>!ended(t)),recent=items.filter(ended)
 const limit=Math.max(1,4-active.length-activeFlows.length)
 const preview=recent.filter(t=>!t.onceResult&&!t.accepted&&t.reason!=='accepted').slice(0,limit)
 const shown=[...active,...(expanded?recent:preview)]
 return <div className="cluskit-activity-tree" data-testid="cluskit-activity-tree" data-cluskit-session-ui>
  {activeFlows.length>0&&<ul className="cluskit-tree-flows" aria-label="编排任务流">{activeFlows.map(flow=>{
   const fst=flowStatusZh(flow.status)
   const doneCount=flow.nodes.filter(n=>n.status==='completed'||n.status==='skipped').length
   return <li key={flow.flowId} className="cluskit-tree-l1">
    <div className="cluskit-tree-l1-head">
     <strong>{flow.title}</strong>
     <small>{patternZh(flow.pattern)} · {doneCount}/{flow.nodes.length}</small>
     <Tag tone={fst.tone==='green'?'success':fst.tone==='red'?'danger':fst.tone==='blue'?'info':fst.tone==='amber'?'warning':'neutral'}>{fst.text}</Tag>
     {flow.status!=='completed'&&flow.status!=='cancelled'&&<span className="cluskit-tree-actions">
      {flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title="暂停任务流" onClick={()=>void onFlowAction?.('pause',flow.flowId)}>⏸</Button>}
      {flow.status==='paused'&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title="恢复任务流" onClick={()=>void onFlowAction?.('resume',flow.flowId)}>▶</Button>}
      <Button size="sm" variant="ghost" className="cluskit-tree-icon-btn cluskit-tree-cancel" title="取消任务流" onClick={()=>void onFlowAction?.('cancel',flow.flowId)}>✕</Button>
     </span>}
    </div>
    <ul className="cluskit-tree-l2">{flow.nodes.map((node,idx)=>{
     const ns=nodeStatusZh(node.status)
     const linkedTask=node.taskId?byId.get(node.taskId):undefined
     const deps=flow.edges.filter(e=>e.toNodeKey===node.nodeKey).map(e=>flow.nodes.findIndex(x=>x.nodeKey===e.fromNodeKey)+1).filter(x=>x>0)
     return <li key={node.nodeKey} className="cluskit-tree-l2-item">
      <div className="cluskit-tree-l2-row">
       <span>↳ Worker-{idx+1} · {node.title}{deps.length?`（等节点 ${deps.join(',')}）`:''}</span>
       <Tag tone={ns.tone==='green'?'success':ns.tone==='red'?'danger':ns.tone==='blue'?'info':ns.tone==='amber'?'warning':'neutral'}>{ns.text}</Tag>
       {linkedTask&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title={linkedTask.status==='completed'?'已完成 · 查看节点详情':'查看节点详情'} onClick={()=>setFailed(!open(linkedTask))}>{linkedTask.status==='completed'?'✓':'▢'}</Button>}
       {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-tree-icon-btn" title="打开 Worker/Subagent 投影" onClick={()=>{
        if(openProjection)openProjection(node.taskId!)
        else if(sessionId)window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId,taskId:node.taskId},cancelable:true}))
       }}>↗</Button>}
      </div>
      {linkedTask&&<TaskExecutors task={linkedTask}/>}
     </li>
    })}</ul>
   </li>
  })}</ul>}
  <ul>{shown.map(task=>{
   const badge=taskLabel(task),progress=task.progress
   const measure=progress?.kind==='incident'?progress.step+'/5':progress?.kind==='benchmark'?
    Math.floor(100*progress.completed/progress.total)+'%':null
   const hint=progress?.kind==='incident'?'处置步骤 '+measure:progress?.kind==='benchmark'?
    '已完成 '+progress.completed+'/'+progress.total+' 个测项':null
   return <li key={task.id} data-activity-row={task.id}>
    <Button size="sm" className="cluskit-activity-row" data-tone={badge.tone}
     onClick={()=>setFailed(!open(task))} aria-label={'查看详情：'+taskName(task)}>
     <TaskCaption task={task}/>
     <small title={[badge.text,badge.secondary,hint].filter(Boolean).join(' · ')}>
      {badge.secondary??(badge.tone==='blue'&&measure?measure:badge.text)}
     </small>
     <IconChevronRightOutlineRegular size={12}/>
    </Button>
    <TaskExecutors task={task}/>
   </li>
  })}</ul>
  {recent.length>preview.length&&<Button size="sm" className="cluskit-history-fold" aria-expanded={expanded}
   onClick={()=>setExpanded(prev=>!prev)}>{expanded?'收起最近已完成':`最近已完成（${recent.length-preview.length}）`}</Button>}
  {failed&&<p className="cluskit-feedback" role="status">暂时无法打开右栏详情。</p>}
 </div>
}
