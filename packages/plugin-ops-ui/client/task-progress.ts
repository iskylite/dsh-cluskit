import type {RuntimeTaskView} from '@cluskit/plugin-ops-store'
import type {DockReceipt} from '../src/dock-contract.ts'

import type {TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
type Badge=readonly [string,TagTone]
type Row={key:string;at:number;label:string;badge:Badge}
const run:Record<string,Badge>={
 queued:['排队中','quiet'],running:['执行中','info'],waiting:['等待中','warning'],result_pending:['待应用','info'],
 completed:['本段结束','quiet'],failed:['执行失败','danger'],interrupted:['已中断','warning'],cancelled:['已停止','quiet'],
}
const stages:Record<string,string>={initial:'首次执行',planning:'制定计划',resume:'恢复推进',revise:'修订任务',followup:'补充任务',rework:'报告返工'}
const reports={progress:'进度记录',waiting:'等待条件',ready:'报告',blocked:'阻塞记录',failed:'失败记录',dropped:'终止记录'}
const categories={effect:'远端作业',acceptance:'成果验收',publication:'成果发布',measurement:'实测证据',physical_hold:'物理设备',external_review:'外发审批'}
const statuses:Record<DockReceipt['kind'],Record<string,Badge>>={
 effect:{accepted:['已受理','info'],prepared:['已登记','quiet'],queued:['排队中','info'],dispatched:['已发出','info'],running:['运行中','info'],completed:['完成回执','success'],failed:['失败回执','danger'],cancelled:['取消回执','quiet'],not_found:['未查到','warning'],unknown:['待核对','warning']},
 acceptance:{accepted:['验收通过','success'],rejected:['已驳回','warning']},
 publication:{applied:['已发布','success'],unknown:['待核对','warning'],dispatched:['待查证','warning'],failed:['发布失败','danger']},
 measurement:{current:['有效','success'],invalidated:['已失效','warning']},
 physical_hold:{held:['占用中','info'],released:['已释放','quiet']},
 external_review:{review_approved:['本地同意','quiet'],review_rejected:['本地驳回','warning']},
}
const known=(labels:Record<string,Badge>,value:string):Badge=>Object.hasOwn(labels,value)?labels[value]!:['已记录','quiet']

// A run records its latest state, not the timestamp of every transition.
// Never interpolate a phase, a wait deadline or task.updatedAt as an event.
export function taskProgress(view:Pick<RuntimeTaskView,'runs'|'reports'>,receipts:readonly DockReceipt[]){
 const rows:Row[]=[]
 const add=(key:string,at:number,label:string,badge:Badge)=>{
  if(Number.isSafeInteger(at)&&at>0&&Number.isFinite(new Date(at).valueOf()))rows.push({key,at,label,badge})
 }
 for(const r of view.runs){
  const label=Object.hasOwn(stages,r.stage)?stages[r.stage]!:'任务执行'
  add('run:'+r.runId,r.updatedAt,label,known(run,r.state))
 }
 for(const r of view.reports){
  const applied=r.staleReason===null?r.appliedAt:null
  add('report:'+r.reportId,applied??r.storedAt,reports[r.kind],
   r.staleReason!==null?['未采用','quiet']:applied!==null?['已记录','quiet']:['已保存，未应用','warning'])
 }
 for(const r of receipts){
  add(r.kind+':'+r.id+':'+(r.operationId??''),r.at,categories[r.kind],known(statuses[r.kind],r.status))
 }
 return rows.sort((a,b)=>b.at-a.at)
}
