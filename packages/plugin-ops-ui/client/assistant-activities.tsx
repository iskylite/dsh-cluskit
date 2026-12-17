import {useState} from 'react'
import {Button,IconChevronRightOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import type {TaskChild,TaskItem} from '../src/contract.ts'
import {taskName,failedTask,childLabel,taskLabel} from './model.ts'
import './assistant-activities.css'

// Keep the ledger ordinal visible even when a narrow panel elides the title.
export function TaskCaption({task,reference=false}:{task:TaskItem;reference?:boolean}){
 const label=taskName(task)
 const hint=reference?label+' · #'+task.id:label
 const prefix=reference?'引用「':'',end=reference?'」':''
 return task.titleOrdinal?
  <span title={hint} className="cluskit-task-caption">{prefix}<span>{task.title}</span><span> · {task.titleOrdinal}{end}</span></span>:
  <span title={hint}>{prefix}{label}{end}</span>
}

const workerStates:Record<string,string>={
 queued:'排队中',running:'运行中',waiting:'等待中',result_pending:'提交结果中',
 completed:'已完成',failed:'失败',interrupted:'已中断',cancelled:'已取消',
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
   const title=child.remoteJobId?'远端作业 '+child.remoteJobId:child.label
   return <li key={child.kind+':'+child.id}>{child.kind==='subagent'?
    <ExecutionRecord title={title+' · '+state} report={lifecycle(child)||state}/>:
    <div title={title}><span>{title}</span> · {state}</div>}</li>
  })}
 </ul>
}
export function TaskActivities({items,open}:{items:TaskItem[];open:(task:TaskItem)=>boolean}){
 const [expanded,setExpanded]=useState(false),[failed,setFailed]=useState(false)
 const ended=(t:TaskItem)=>failedTask(t)||t.status==='completed'||t.status==='cancelled'
 const active=items.filter(t=>!ended(t)),recent=items.filter(ended)
 const limit=Math.max(1,4-active.length)
 const preview=recent.filter(t=>!t.onceResult&&!t.accepted&&t.reason!=='accepted').slice(0,limit)
 const shown=[...active,...(expanded?recent:preview)]
 return <div className="cluskit-activity-tree" data-testid="cluskit-activity-tree" data-cluskit-session-ui>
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
   onClick={()=>setExpanded(prev=>!prev)}>{expanded?'收起已结束任务':'显示其余 '+(recent.length-preview.length)+' 个已结束任务'}</Button>}
  {failed&&<p className="cluskit-feedback" role="status">暂时无法打开右栏详情。</p>}
 </div>
}
