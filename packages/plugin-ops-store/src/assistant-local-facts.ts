import type {Sql} from './db.ts'
import {assertAssistantDisplayIn,assistantObjectScopeSql} from './assistant-identity.ts'
import {assetQuestion,assetAnswerIn,assetStatusAnswerIn,platformQuestion,platformFactsIn,platformCatalogAnswer} from './platform-facts.ts'
import {deriveTaskDisplayState} from './task-display-state.ts'

export interface TaskSummaryFact {taskId:string;title:string;taskKind:string;status:string;statusReason:string;displayLabel?:string;detailNote?:string;completionPolicy:string;completedBy:string|null;updatedAt:number;createdAt:number}
export interface TaskSummaryResult {query:string;fallback:boolean;rows:TaskSummaryFact[]}

const statusLabels:Record<string,string>={active:'进行中',waiting_user:'等待处理',interrupted:'已中断',completed:'已完成',cancelled:'已停止'}
const reasonLabels:Record<string,string>={accepted:'已完成',acceptance_required:'已完成',approval_required:'待审批',input_required:'等待答复',external_operation_running:'后台作业执行中',waiting_time:'等待预定时间',queued:'排队中',running:'执行中',run_failed:'执行失败',stream_stopped:'执行中断',waiting_dependencies:'等待依赖',reconciliation_required:'待核对',budget_exhausted:'超出读取上限',requirements_changed:'要求已更新',paused:'已暂停'}
const completionLabels:Record<string,string>={auto_readonly:'自动完成'}
export function taskSummariesIn(d:Sql,sessionId:string,query=''):TaskSummaryResult{
 assertAssistantDisplayIn(d,sessionId)
 const q=query.trim().slice(0,120)
 const select=`SELECT id,title,task_kind,status,status_reason,completion_policy,completed_by,updated_at,created_at FROM tasks WHERE ${assistantObjectScopeSql('task','id')}`
 const toFact=(r:Record<string,unknown>):TaskSummaryFact=>{
  const taskId=String(r.id)
  const display=deriveTaskDisplayState(d,taskId)
  const detailNote=display?.diagnostic?.summary??undefined
  return {taskId,title:String(r.title),taskKind:String(r.task_kind),status:String(r.status),statusReason:String(r.status_reason),...(display?.badgeText?{displayLabel:display.badgeText}:{}),...(detailNote?{detailNote}:{}),completionPolicy:String(r.completion_policy??'auto_readonly'),completedBy:typeof r.completed_by==='string'?r.completed_by:null,updatedAt:Number(r.updated_at),createdAt:Number(r.created_at)}
 }
 let rows:TaskSummaryFact[]=[]
 let fallback=false
 if(q){
  const like='%'+q.replace(/[\\%_]/gu,character=>'\\'+character)+'%'
  rows=d.prepare(`${select} AND (title LIKE ? ESCAPE '\\' OR requirements LIKE ? ESCAPE '\\') ORDER BY updated_at DESC,rowid DESC LIMIT 10`).all(sessionId,like,like).map(toFact)
  if(!rows.length){fallback=true;rows=d.prepare(`${select} ORDER BY updated_at DESC,rowid DESC LIMIT 10`).all(sessionId).map(toFact)}
 }else rows=d.prepare(`${select} ORDER BY updated_at DESC,rowid DESC LIMIT 10`).all(sessionId).map(toFact)
 return {query:q,fallback,rows}
}
export function formatTaskSummaries(result:TaskSummaryResult){
 if(!result.rows.length)return '当前还没有助手任务记录。'
 const lines:string[]=[]
 if(result.fallback)lines.push(`没有找到与「${result.query}」直接匹配的任务，以下为最近的任务记录：`)
 lines.push('| 任务 | 状态 | 完成方式 | 更新时间 | 最近情况 |','| --- | --- | --- | --- | --- |',...result.rows.map(r=>{
  const state=statusLabels[r.status]??r.status
  const reason=reasonLabels[r.statusReason]??r.statusReason
  const statusCell=r.displayLabel||state+(reason&&reason!==state?'（'+reason+'）':'')
  const recentCell=r.detailNote||r.displayLabel||reason
  const completion=r.completedBy==='policy:readonly_auto'||r.completedBy==='policy:auto_complete'?'自动完成':completionLabels[r.completionPolicy]??'自动完成'
  const cell=(v:string)=>v.replace(/\|/gu,'／').replace(/[\r\n]+/gu,' ').slice(0,120)||'—'
  return `| ${cell(r.title)} | ${cell(statusCell)} | ${cell(completion)} | ${new Date(r.updatedAt).toISOString()} | ${cell(recentCell)} |`
 }))
 return lines.join('\n')
}
export function localFactReplyIn(d:Sql,sessionId:string,text:string,previous=''){
 const key=assetQuestion(text,previous)
 if(key){
  const reply=/在线|离线|掉线|健康吗|是否健康/u.test(text)?assetStatusAnswerIn(d,sessionId,key):assetAnswerIn(d,sessionId,key)
  if(reply)return {kind:'asset' as const,reply}
 }
 if(platformQuestion(text)){
  const reply=platformCatalogAnswer(platformFactsIn(d,sessionId))
  if(reply)return {kind:'platform' as const,reply}
 }
 return undefined
}
