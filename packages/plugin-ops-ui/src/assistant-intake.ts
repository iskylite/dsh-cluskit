/** 阶段 4 的消息区立项前核对与差异豁免纯函数（docs/SPEC/10 §五、docs/UI/27/31）。 */

export type IntakeGapKind='mcp_missing'|'read_auth_missing'|'template_missing'|'template_baseline_missing'
export interface IntakeGap{kind:IntakeGapKind;blocking:boolean;label:string;action:{label:string;target:'settings.mcp'|'settings.templates'|'seed_flow'}} 
/** 立项前缺漏检查：① 缺 Cluskit2-MCP/只读授权 → 设置 MCP 管理；② 未绑模板 → 模板选单 + 从节点采集建模板。 */
export function intakeGaps(input:{mcpReady:boolean;readAuth:boolean;templateBound:boolean}):IntakeGap[]{
 const out:IntakeGap[]=[]
 if(!input.mcpReady||!input.readAuth)out.push({kind:!input.mcpReady?'mcp_missing':'read_auth_missing',blocking:true,
  label:'缺 Cluskit2-MCP 或只读授权，请先到设置「受控 MCP 管理」登记并审核只读工具。',
  action:{label:'若缺只读授权点此去设置 ›',target:'settings.mcp'}})
 if(!input.templateBound)out.push({kind:'template_missing',blocking:true,
  label:'部分节点尚未绑定模板，请选用已有模板或从标杆节点采集创建。',
  action:{label:'+ 从节点采集建模板',target:'seed_flow'}})
 return out
}

export interface BatchTargetRow{objectRef:string;label:string;locked:boolean;usable:boolean;selected:boolean;reason:string|null}
/** D-17 批量混合目标预检：逐台列清可用 vs 被物理锁占用，允许勾选剔除占用机后再立项。 */
export function precheckBatchTargets(rows:readonly {objectRef:string;label?:string;locked?:boolean;state?:string}[]):BatchTargetRow[]{
 return rows.map(r=>{
  const locked=r.locked===true||r.state==='locked'||r.state==='maintenance'
  return {objectRef:r.objectRef,label:r.label??r.objectRef,locked,usable:!locked&&r.state!=='ineligible',selected:!locked&&r.state!=='ineligible',
   reason:locked?'存在未释放物理锁，已自动排除待勾选':r.state==='ineligible'?'不可入调':'可入调'}
 })
}
export function selectedTargets(rows:readonly BatchTargetRow[]):string[]{return rows.filter(r=>r.selected&&r.usable).map(r=>r.objectRef)}

export interface ConfigDiffCardRow{instance:string;capability:'check_only'|'updatable';postaction:'NONE'|'REBOOT';status:'match'|'different';label?:string}
/** 只读差异只允许显式豁免（写入审计记录），不许当作可更新项。 */
export function canWaiveCheckOnlyDiff(rows:readonly ConfigDiffCardRow[]):boolean{
 const dif=rows.filter(r=>r.status==='different')
 return dif.length>0&&dif.every(r=>r.capability==='check_only')
}
export interface WaiverRecord{kind:'readonly_diff_waiver';rows:string[];recordedAt:number;operator:'owner'}
export function recordReadonlyWaiver(rows:readonly ConfigDiffCardRow[],now:number):WaiverRecord{
 if(!canWaiveCheckOnlyDiff(rows))throw Error('readonly_waiver_requires_check_only_differences')
 return {kind:'readonly_diff_waiver',rows:rows.filter(r=>r.status==='different').map(r=>r.instance),recordedAt:now,operator:'owner'}
}
/** 是否必须走 REBOOT 门禁（受支持更新项中 postaction: REBOOT 的条目）。 */
export function requiresRebootGate(rows:readonly ConfigDiffCardRow[]):boolean{
 return rows.some(r=>r.status==='different'&&r.capability==='updatable'&&r.postaction==='REBOOT')
}
export type RebootGatePhase='previewed'|'approved'|'awaiting_reboot'|'verifying'|'verified'|'failed'|'cancelled'
export interface RebootGateView{phase:RebootGatePhase;d09LockHeld:boolean;canDispatchAgain:boolean;nextAction:string}
export function rebootGateView(phase:RebootGatePhase):RebootGateView{
 const lock=phase==='approved'||phase==='awaiting_reboot'||phase==='verifying'
 return {phase,d09LockHeld:lock,canDispatchAgain:!lock&&phase!=='verified'&&phase!=='cancelled',
  nextAction:phase==='previewed'?'等待对话审批（高亮：本批次更新含 postaction: REBOOT，需重启）':phase==='approved'?'已批准，等待重启并保持 D-09 锁':phase==='awaiting_reboot'?'等待节点重启恢复并自动只读 gather 复核':'等待复核'}
}
/** 双同步：长时任务结束时消息区底端追加新结论，同时原地锁定历史卡状态（不重复派发）。 */
export interface DualSyncResult{historyCardLocked:boolean;bottomConclusionAppended:boolean;redispatched:boolean}
export function dualSync(historyCardId:string,conclusionText:string,alreadyRecorded:Set<string>):DualSyncResult{
 const key=historyCardId+'|'+conclusionText
 if(alreadyRecorded.has(key))return {historyCardLocked:true,bottomConclusionAppended:false,redispatched:false}
 alreadyRecorded.add(key)
 return {historyCardLocked:true,bottomConclusionAppended:true,redispatched:false}
}
