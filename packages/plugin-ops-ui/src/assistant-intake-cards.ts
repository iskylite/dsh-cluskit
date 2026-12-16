import {canWaiveCheckOnlyDiff,precheckBatchTargets,requiresRebootGate,type BatchTargetRow,type ConfigDiffCardRow,type IntakeGap} from './assistant-intake.ts'

/** 消息区 A2UI 立项前/差异/双同步卡片的确定性模型（无模型参与，全部由 agent 状态/DB生成）。 */
export interface IntakeCardAction{id:string;label:string;destination?:string}
export interface IntakeCard{kind:'intake.gaps'|'intake.template'|'intake.batch_precheck'|'intake.seed_confirm'|'intake.seed_review'|'intake.diff_actions'|'intake.dual_sync';title:string;body:string;actions:IntakeCardAction[]}
export function gapsCard(gaps:readonly IntakeGap[]):IntakeCard{
 return {kind:'intake.gaps',title:'立项前核对：缺漏与下一步',body:gaps.map(g=>g.label).join('；'),actions:gaps.map(g=>({id:g.kind,label:g.action.label,destination:g.action.target}))}
}
export function templateMenuCard(names:readonly {templateId:string;version:number;name:string}[],selected:string|undefined):IntakeCard{
 return {kind:'intake.template',title:'选择组合模板',body:'尚未绑定模板：请选择已有模板或从标杆节点采集创建。',actions:[
  {id:'choose',label:'模板选单'+(selected?'：'+selected:'')},{id:'edit',label:'查看/编辑',destination:'settings.templates'},
  {id:'seed',label:'+ 从节点采集建模板',destination:'seed_flow'}]}
}
export function batchPrecheckCard(rows:readonly BatchTargetRow[]):IntakeCard{
 const blocked=rows.filter(r=>!r.usable)
 return {kind:'intake.batch_precheck',title:'批量目标与 D-17 物理锁预检',body:'共 '+rows.length+' 台，'+(blocked.length?blocked.length+' 台不可入调：'+blocked.map(r=>r.label+'（'+r.reason+'）').join('、'):'全部可入调'),actions:rows.map(r=>({id:'row:'+r.objectRef,label:r.label+(r.usable?' 可用':' 占用'),destination:r.usable?'selected':'excluded'}))}
}
export function seedReviewCard(objectRef:string,candidates:readonly {instance:string;selected:boolean;anomaly:string|null}[]):IntakeCard{
 return {kind:'intake.seed_review',title:'回填草案审校与发布（'+objectRef+'）',body:'共 '+candidates.length+' 项，异常/空值 '+candidates.filter(c=>c.anomaly).length+' 项默认取消勾选；确认后才能生成基线与组合模板 v1。',actions:[
  {id:'save-draft',label:'存草稿并去设置精修 ›',destination:'settings.templates'},
  {id:'publish',label:'确认生成基线与组合模板 v1',destination:'baseline.publish'},
  {id:'discard',label:'放弃本次采集结果'}]}
}
export function diffActionCard(rows:readonly ConfigDiffCardRow[]):IntakeCard{
 return {kind:'intake.diff_actions',title:'配置检查差异回执',body:'可更 '+rows.filter(r=>r.status==='different'&&r.capability==='updatable').length+' 项 · 只读差 '+rows.filter(r=>r.status==='different'&&r.capability==='check_only').length+' 项',actions:[
  ...(canWaiveCheckOnlyDiff(rows)?[{id:'waive',label:'豁免只读差异并跑基准'}]:[]),
  ...(requiresRebootGate(rows)?[{id:'preview-update',label:'预演更新(含重启)'}]:[{id:'preview-update',label:'预演更新'}]),
  {id:'incident',label:'转故障单'},{id:'fulltable',label:'右栏全表 ›',destination:'dock.config'}]}
}
export function dualSyncCard(cardId:string,conclusion:string):IntakeCard{
 return {kind:'intake.dual_sync',title:'新结论（历史卡 '+cardId.slice(0,12)+' 已同步定格）',body:conclusion,actions:[{id:'history',label:'查看原卡',destination:cardId}]}
}
