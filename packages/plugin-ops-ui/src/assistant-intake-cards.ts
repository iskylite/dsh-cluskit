import {canWaiveCheckOnlyDiff,precheckBatchTargets,requiresRebootGate,requiresResetGate,type BatchTargetRow,type ConfigDiffCardRow,type IntakeGap,type TemplateDiffValidatedRow,type LedgerFieldDiffRow} from './assistant-intake.ts'

/** 消息区 A2UI 立项前/差异/双同步卡片的确定性模型（无模型参与，全部由 agent 状态/DB生成）。 */
export interface IntakeCardAction{id:string;label:string;destination?:string}
export interface IntakeCard{kind:'intake.gaps'|'intake.template'|'intake.batch_precheck'|'intake.seed_confirm'|'intake.seed_review'|'intake.diff_actions'|'intake.dual_sync'|'intake.template_diff'|'intake.ledger_field_diff';title:string;body:string;actions:IntakeCardAction[]}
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
 const reboot=requiresRebootGate(rows),reset=requiresResetGate(rows)
 const effects=[...(reset?['BMC 固件仅复位 BMC，主机不重启']:[]),...(reboot?['BIOS/驱动等需重启主机']:[])]
 return {kind:'intake.diff_actions',title:'配置检查差异回执',body:'可更 '+rows.filter(r=>r.status==='different'&&r.capability==='updatable').length+' 项 · 只读差 '+rows.filter(r=>r.status==='different'&&r.capability==='check_only').length+' 项'+(effects.length?' · '+effects.join(' · '):''),actions:[
  ...(canWaiveCheckOnlyDiff(rows)?[{id:'waive',label:'豁免只读差异并跑基准'}]:[]),
  {id:'preview-update',label:reboot?'预演更新（需重启主机）':reset?'预演更新（仅复位 BMC，主机不重启）':'预演更新'},
  {id:'incident',label:'转故障单'},{id:'fulltable',label:'右栏全表 ›',destination:'dock.config'}]}
}
export function dualSyncCard(cardId:string,conclusion:string):IntakeCard{
 return {kind:'intake.dual_sync',title:'新结论（历史卡 '+cardId.slice(0,12)+' 已同步定格）',body:conclusion,actions:[{id:'history',label:'查看原卡',destination:cardId}]}
}

export function templateDiffCard(input:{
 name:string
 rows:readonly TemplateDiffValidatedRow[]
 baseLabel?:string
 nextLabel?:string
 objectRef?:string|null
 withBinding?:boolean
}):IntakeCard{
 const base=input.baseLabel??'当前版本',next=input.nextLabel??'新版本'
 const bind=input.objectRef?` → 绑 ${input.objectRef}`:''
 return {kind:'intake.template_diff',
  title:'确认创建 / 更新运维模板 · '+input.name,
  body:'已解析为「'+input.name+'」'+next+' 草案（所有字段均通过 Cluskit2 枚举校验）：'+input.rows.map(r=>`${r.label} ${r.oldValue||'空'} → ${r.newValue}`).join('；')+(input.withBinding?'。仅改模板不写节点，确认发布后将绑定目标。':'。'),
  actions:[
   {id:'save_draft',label:'存草稿去设置精修 ›',destination:'settings.templates'},
   {id:'cancel',label:'取消'},
   {id:'publish_and_bind',label:'确认发布并绑定'},
  ]}
}
export function ledgerFieldDiffCard(input:{
 objectRef:string
 displayName?:string
 rows:readonly LedgerFieldDiffRow[]
}):IntakeCard{
 return {kind:'intake.ledger_field_diff',
  title:'确认更新资产台账字段 · @'+(input.displayName||input.objectRef),
  body:'仅更新本机资源台账并记审计日志，不修改远端设备；若后续实测冲突将标黄提示。',
  actions:[
   {id:'confirm_apply',label:'确认修改'},
   {id:'cancel',label:'取消'},
  ]}
}
