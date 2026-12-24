import {discoveryCounts} from './discovery-hint.ts'
import type {Row,Sql} from './db.ts'

export type TaskDomain='general'|'discovery'|'configuration'|'benchmark'|'incident'|'delivery'

export type UnifiedDisplayStatus=
 |'queued'
 |'running'
 |'paused'
 |'waiting_admission'
 |'waiting_approval'
 |'waiting_answer'
 |'waiting_delivery'
 |'waiting_manual_repair'
 |'watchdog_alert'
 |'failed'
 |'interrupted'
 |'completed'
 |'cancelled'

export type DisplayTone='gray'|'blue'|'amber'|'green'|'red'

export type PendingActionDescriptor=
 |{kind:'admission';batchId:string;idempotencyKey:string;pendingCount:number;conflictCount:number;label:string}
 |{kind:'approval';idempotencyKey:string;reviewId?:string;proposalId?:string;previewDigest?:string;targetCount?:number;rebootRequired?:boolean;summary:string;label:string}
 |{kind:'proposal';idempotencyKey:string;proposalId:string;title:string;summary:string;domains:string[];label:string}
 |{kind:'answer';idempotencyKey:string;questionId:string;prompt:string;options:string[];label:string}
 |{kind:'delivery';idempotencyKey:string;deliveryId?:string;label:string}
 |{kind:'manual_repair';idempotencyKey:string;target?:string;label:string}
 |{kind:'reconcile';idempotencyKey:string;label:string}

export interface WatchdogAlertView{
 eventId:string
 kind:'stalled'|'repetitive_loop'|'long_job_heartbeat_ok'
 actionTaken:'alert_only'|'aborted'|'acknowledged'|'exempted'
 silentSec:number|null
 repeatCount:number|null
 verdictReason:string
 createdAt:number
}

export interface TaskDiagnosticView{
 diagnosticId:string
 exitReason:string
 summary:string
 likelyCause:string
 evidenceItems:string[]
 suggestedAction:string
 generatedBy:'host_native'|'error_analyst'|'watchdog'
 modelRef:string|null
 createdAt:number
}

export interface TaskDisplayState{
 taskId:string
 domain:TaskDomain
 status:UnifiedDisplayStatus
 badgeText:string
 tone:DisplayTone
 summary:string
 pendingAction:PendingActionDescriptor|null
 watchdogAlert:WatchdogAlertView|null
 diagnostic:TaskDiagnosticView|null
 reconciled:boolean
}

function tableExists(d:Sql,name:string){
 return !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}

function detectDomain(d:Sql,t:Row):TaskDomain{
 const kind=String(t.task_kind??'general')
 if(kind==='discovery')return 'discovery'
 if(kind==='benchmark')return 'benchmark'
 if(kind==='incident')return 'incident'
 if(kind==='pod_delivery')return 'delivery'
 const taskId=String(t.id)
 if(tableExists(d,'task_flow_nodes')){
  const flowDomain=d.prepare(`SELECT domain FROM task_flow_nodes WHERE task_id=? AND domain!='general' ORDER BY rowid DESC LIMIT 1`).get(taskId)
  if(flowDomain?.domain==='configuration')return 'configuration'
  if(flowDomain?.domain==='discovery')return 'discovery'
  if(flowDomain?.domain==='benchmark')return 'benchmark'
  if(flowDomain?.domain==='incident')return 'incident'
  if(flowDomain?.domain==='delivery')return 'delivery'
 }
 if(String(t.status_reason)==='discovery_result')return 'discovery'
 if(d.prepare("SELECT 1 FROM discovery_scan_leases WHERE plan_id=? LIMIT 1").get('once:'+taskId))return 'discovery'
 const contractRow=d.prepare('SELECT json_extract(contract_json,\'$.business.domain\') AS domain FROM task_revisions WHERE task_id=? AND revision=?').get(taskId,t.current_contract_revision!)
 if(contractRow?.domain==='discovery'||contractRow?.domain==='configuration'||contractRow?.domain==='benchmark'||contractRow?.domain==='incident'||contractRow?.domain==='delivery')return contractRow.domain
 const hasConfigPlan=d.prepare(`SELECT 1 FROM action_plans WHERE task_id=? AND configuration_plan_id IS NOT NULL LIMIT 1`).get(taskId)
 if(hasConfigPlan)return 'configuration'
 return 'general'
}

/**
 * Reconciles stale `waiting_user` states against underlying pending domain records
 * when the underlying admission/approval/question/acceptance has already been consumed.
 */
export function reconcileGhostWaitingStateIn(d:Sql,taskId:string,now=Date.now()):boolean{
 const t=d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)
 if(!t||t.status!=='waiting_user')return false
 const reason=String(t.status_reason??'')
 // 1. Legacy acceptance_required rows heal directly to completed when a ready report exists.
 if(reason==='acceptance_required'){
  const acc=d.prepare("SELECT 1 FROM task_acceptances WHERE task_id=? AND task_revision=? AND decision='accepted' LIMIT 1").get(taskId,t.current_contract_revision!)
  if(acc){
   d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,taskId)
   return true
  }
  const hasReady=d.prepare("SELECT 1 FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL LIMIT 1").get(taskId)
  if(hasReady){
   const hasCompletedBy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completed_by')
   if(hasCompletedBy)d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',completed_by='policy:auto_complete',updated_at=? WHERE id=?").run(now,taskId)
   else d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,taskId)
   return true
  }
  const activeRun=d.prepare("SELECT state FROM task_runs WHERE task_id=? ORDER BY rowid DESC LIMIT 1").get(taskId)
  if(activeRun?.state==='queued'||activeRun?.state==='running'){
   d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,taskId)
   return true
  }
  const latestResult=d.prepare("SELECT z.kind FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.stale_reason IS NULL ORDER BY z.rowid DESC LIMIT 1").get(taskId)
  const nextReason=latestResult?.kind==='failed'||latestResult?.kind==='blocked'?'run_failed':'execution_failed'
  d.prepare("UPDATE tasks SET status='interrupted',status_reason=?,updated_at=? WHERE id=?").run(nextReason,now,taskId)
  return true
 }
 // 2. Once-discovery batch with candidates where 0 ready/conflict remain and at least 1 admitted/deferred.
 if(reason==='input_required'||reason==='discovery_result'){
  const lease=d.prepare("SELECT lease_id FROM discovery_scan_leases WHERE plan_id=? AND settled_at IS NOT NULL ORDER BY rowid DESC LIMIT 1").get('once:'+taskId)
  if(lease){
   const c=discoveryCounts(d,String(lease.lease_id))
   if(c.total>0&&c.ready===0&&c.conflict===0&&(c.admitted>0||c.deferred>0)){
    d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,taskId)
    return true
   }
  }
 }
 // 3. Approval required where all action proposals already have decisions/withdrawals and no open approval waits/ops/drafts.
 if(reason==='approval_required'){
  const totalProposals=Number(d.prepare('SELECT count(*) n FROM action_proposals WHERE task_id=?').get(taskId)?.n??0)
  const openWait=d.prepare(`SELECT 1 FROM run_wait_members w JOIN run_wait_groups g ON g.group_id=w.group_id JOIN task_runs r ON r.run_id=g.origin_run_id
   WHERE r.task_id=? AND w.kind='approval' AND w.state='open' AND g.closed_at IS NULL LIMIT 1`).get(taskId)
  const openOp=d.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state IN ('prepared','dispatched','unknown') LIMIT 1").get(taskId)
  if(totalProposals>0){
   const openProposal=d.prepare(`SELECT 1 FROM action_proposals p
    WHERE p.task_id=? AND NOT EXISTS(SELECT 1 FROM action_review_decisions dec WHERE dec.review_id=p.review_id)
    AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals w WHERE w.review_id=p.review_id) LIMIT 1`).get(taskId)
   if(!openProposal&&!openWait&&!openOp){
    const approved=d.prepare("SELECT 1 FROM action_proposals p JOIN action_review_decisions dec ON dec.review_id=p.review_id WHERE p.task_id=? AND dec.decision='approve' LIMIT 1").get(taskId)
    if(approved){
     d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,taskId)
    }else{
     d.prepare("UPDATE tasks SET status='cancelled',status_reason='stopped',updated_at=? WHERE id=?").run(now,taskId)
    }
    return true
   }
  }else if(!openWait&&!openOp){
   const hasBenchDraft=d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE task_id=? LIMIT 1').get(taskId)
   const hasBenchRun=d.prepare('SELECT 1 FROM benchmark_runs WHERE task_id=? LIMIT 1').get(taskId)
   if(!hasBenchDraft&&!hasBenchRun){
    const activeRun=d.prepare("SELECT state FROM task_runs WHERE task_id=? ORDER BY rowid DESC LIMIT 1").get(taskId)
    if(activeRun?.state==='queued'||activeRun?.state==='running'){
     d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,taskId)
    }else if(String(t.task_kind)==='incident'&&d.prepare("SELECT 1 FROM incidents WHERE task_id=? AND status IN ('open','maintenance','recheck_pending') LIMIT 1").get(taskId)){
     d.prepare("UPDATE tasks SET status='active',status_reason='running',updated_at=? WHERE id=?").run(now,taskId)
    }else{
     d.prepare("UPDATE tasks SET status='interrupted',status_reason='execution_failed',updated_at=? WHERE id=?").run(now,taskId)
    }
    return true
   }
  }
 }
 // 4. Question answered/superseded and no open run_questions remain.
 if(reason==='input_required'){
  const pendingQ=d.prepare("SELECT 1 FROM run_questions WHERE task_id=? AND state='pending' LIMIT 1").get(taskId)
  const answeredQ=d.prepare("SELECT 1 FROM run_questions WHERE task_id=? AND state IN ('answered','superseded') LIMIT 1").get(taskId)
  const hasDraft=d.prepare("SELECT 1 FROM task_revisions c WHERE c.task_id=? AND c.revision=? AND json_extract(c.contract_json,'$.oneTimeDraft')=1").get(taskId,t.current_contract_revision!)
  const activeRun=d.prepare("SELECT state FROM task_runs WHERE task_id=? ORDER BY rowid DESC LIMIT 1").get(taskId)
  if(!pendingQ&&answeredQ&&!hasDraft){
   if(activeRun?.state==='queued'||activeRun?.state==='running'){
    d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,taskId)
    return true
   }
   const latestReport=d.prepare("SELECT z.kind FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL ORDER BY z.rowid DESC LIMIT 1").get(taskId)
   if(latestReport?.kind==='ready'){
    const hasCompletedBy=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tasks'").get()?.sql??'').includes('completed_by')
    if(hasCompletedBy)d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',completed_by='policy:auto_complete',updated_at=? WHERE id=?").run(now,taskId)
    else d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=?").run(now,taskId)
    return true
   }
  }
 }
 return false
}

function readWatchdogAlert(d:Sql,taskId:string):WatchdogAlertView|null{
 if(!tableExists(d,'watchdog_events'))return null
 const w=d.prepare(`SELECT * FROM watchdog_events WHERE task_id=? AND resolved_at IS NULL AND kind IN ('stalled','repetitive_loop') ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(taskId)
 if(!w)return null
 // Guard against stale alert_only rows whose associated run has already yielded or ended.
 if(w.action_taken==='alert_only'&&w.run_id){
  const run=d.prepare('SELECT state FROM task_runs WHERE run_id=?').get(String(w.run_id))
  if(run&&!['queued','running','result_pending'].includes(String(run.state)))return null
 }
 return {
  eventId:String(w.event_id),
  kind:w.kind as WatchdogAlertView['kind'],
  actionTaken:w.action_taken as WatchdogAlertView['actionTaken'],
  silentSec:w.silent_sec===null||w.silent_sec===undefined?null:Number(w.silent_sec),
  repeatCount:w.repeat_count===null||w.repeat_count===undefined?null:Number(w.repeat_count),
  verdictReason:String(w.verdict_reason),
  createdAt:Number(w.created_at),
 }
}

function readDiagnostic(d:Sql,taskId:string):TaskDiagnosticView|null{
 if(!tableExists(d,'task_run_diagnostics'))return null
 const row=d.prepare('SELECT * FROM task_run_diagnostics WHERE task_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(taskId)
 if(!row)return null
 let evidenceItems:string[]=[]
 try{
  const parsed=JSON.parse(String(row.evidence_items_json??'[]'))
  if(Array.isArray(parsed))evidenceItems=parsed.map(x=>String(x))
 }catch{}
 return {
  diagnosticId:String(row.diagnostic_id),
  exitReason:String(row.exit_reason),
  summary:String(row.summary),
  likelyCause:String(row.likely_cause),
  evidenceItems,
  suggestedAction:String(row.suggested_action??''),
  generatedBy:row.generated_by as TaskDiagnosticView['generatedBy'],
  modelRef:typeof row.model_ref==='string'?row.model_ref:null,
  createdAt:Number(row.created_at),
 }
}

function readPendingAction(d:Sql,t:Row,domain:TaskDomain):PendingActionDescriptor|null{
 const taskId=String(t.id)
 const status=String(t.status)
 const reason=String(t.status_reason??'')
 // Reconciliation required (unknown remote operation)
 const unknownOp=d.prepare("SELECT operation_id FROM ops_operations WHERE task_id=? AND effect_state='unknown' ORDER BY updated_at DESC LIMIT 1").get(taskId)
 if(unknownOp){
  return {kind:'reconcile',idempotencyKey:`reconcile:${taskId}:${String(unknownOp.operation_id)}`,label:'重新查询远端状态'}
 }
 // Pending cross-domain task proposal (takes focus priority over duplicate fallback questions)
 if(status!=='cancelled'&&status!=='completed'&&tableExists(d,'assistant_settings')){
  const propRow=d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('worker_task_proposals:'+taskId)
  if(typeof propRow?.value==='string'){
   try{
    const parsed=JSON.parse(propRow.value)
    if(Array.isArray(parsed)){
     for(let i=parsed.length-1;i>=0;i--){
      const item=parsed[i]
      if(item&&typeof item==='object'&&!Array.isArray(item)&&
       (item as Record<string,unknown>).state==='proposed'&&
       typeof (item as Record<string,unknown>).proposalId==='string'&&
       typeof (item as Record<string,unknown>).title==='string'){
       const p=item as Record<string,unknown>
       const proposalId=String(p.proposalId)
       const title=String(p.title)
       const summary=(typeof p.objective==='string'&&p.objective)?p.objective:(typeof p.reason==='string'&&p.reason?p.reason:title)
       const domains=typeof p.domain==='string'&&p.domain?[p.domain]:[]
       return {
        kind:'proposal',
        idempotencyKey:`proposal:${taskId}:${proposalId}`,
        proposalId,
        title,
        summary,
        domains,
        label:'确认创建联动流程',
       }
      }
     }
    }
   }catch{/* ignore malformed proposal JSON */}
  }
 }
 if(status!=='waiting_user'&&!(domain==='discovery'&&reason==='discovery_result'))return null

 // Pending discovery batch candidates (single-task 2-stage discovery & admission)
 const lease=d.prepare("SELECT lease_id FROM discovery_scan_leases WHERE (plan_id=? OR request_key LIKE ?) AND settled_at IS NOT NULL ORDER BY rowid DESC LIMIT 1")
  .get('once:'+taskId,`%${taskId}%`)
 if(lease){
  const counts=discoveryCounts(d,String(lease.lease_id))
  if(counts.ready>0||counts.conflict>0){
   return {
    kind:'admission',
    batchId:String(lease.lease_id),
    idempotencyKey:`admit:${taskId}:${String(lease.lease_id)}`,
    pendingCount:counts.ready,
    conflictCount:counts.conflict,
    label:counts.ready>0?`确认纳管已选节点 (${counts.ready})`:'处理身份冲突',
   }
  }
 }

 // Pending approval proposal
 const proposal=d.prepare(`SELECT p.proposal_id,p.review_id,p.body_json,v.preview_digest FROM action_proposals p
  LEFT JOIN action_previews v ON v.proposal_id=p.proposal_id
  WHERE p.task_id=? AND NOT EXISTS(SELECT 1 FROM action_review_decisions dec WHERE dec.review_id=p.review_id)
  AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals w WHERE w.review_id=p.review_id)
  ORDER BY p.created_at DESC, v.created_at DESC LIMIT 1`).get(taskId)
 if(proposal){
  let rebootRequired=false
  let summary='变更操作待人工审批后下发'
  try{
   const body=JSON.parse(String(proposal.body_json)) as Record<string,unknown>
   rebootRequired=body.rebootRequired===true||body.requiresReboot===true||body.action==='reboot'
   if(typeof body.summary==='string'&&body.summary)summary=body.summary
  }catch{}
  return {
   kind:'approval',
   idempotencyKey:`approve:${taskId}:${String(proposal.review_id)}`,
   reviewId:String(proposal.review_id),
   proposalId:String(proposal.proposal_id),
   ...(typeof proposal.preview_digest==='string'?{previewDigest:proposal.preview_digest}:{}),
   rebootRequired,
   summary,
   label:'批准执行',
  }
 }

 // Pending worker question
 const question=d.prepare("SELECT question_id,prompt,options_json FROM run_questions WHERE task_id=? AND state='pending' ORDER BY rowid DESC LIMIT 1").get(taskId)
 if(question){
  let options:string[]=[]
  try{
   const parsed=JSON.parse(String(question.options_json??'[]'))
   if(Array.isArray(parsed))options=parsed.map(String)
  }catch{}
  return {
   kind:'answer',
   idempotencyKey:`answer:${taskId}:${String(question.question_id)}`,
   questionId:String(question.question_id),
   prompt:String(question.prompt),
   options,
   label:'提交答复',
  }
 }

 // Pending delivery acceptance
 if(domain==='delivery'||reason==='delivery_required'){
  const delivery=d.prepare("SELECT delivery_id,stage FROM pod_deliveries WHERE task_id=? AND stage NOT IN ('accepted','activated') ORDER BY rowid DESC LIMIT 1").get(taskId)
  if(delivery){
   return {
    kind:'delivery',
    idempotencyKey:`delivery:${taskId}:${String(delivery.delivery_id)}`,
    deliveryId:String(delivery.delivery_id),
    label:'确认签收交付',
   }
  }
 }

 return null
}

/**
 * Single Source of Truth for task display status across:
 * 1) SessionPanel / Activity Drawer
 * 2) Chat bubbles & inline cards
 * 3) Rightbar detail header badge
 * 4) Rightbar Section 2 focus/action card
 */
export function deriveTaskDisplayState(d:Sql,taskId:string):TaskDisplayState|null{
 const t=d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)
 if(!t)return null
 const domain=detectDomain(d,t)
 const rawStatus=String(t.status)
 const reason=String(t.status_reason??'')
 const intent=String(t.control_intent??'run')
 const accepted=!!d.prepare("SELECT 1 FROM task_acceptances WHERE task_id=? AND task_revision=? AND decision='accepted' LIMIT 1").get(taskId,t.current_contract_revision!)
 const watchdogAlert=readWatchdogAlert(d,taskId)
 const diagnostic=readDiagnostic(d,taskId)
 const pendingAction=readPendingAction(d,t,domain)
 const latestRun=d.prepare('SELECT state FROM task_runs WHERE task_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(taskId)
 const latestSummaryRow=d.prepare(`SELECT z.body_json FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id
  WHERE a.task_id=? AND z.stale_reason IS NULL ORDER BY z.rowid DESC LIMIT 1`).get(taskId)
 let latestSummary=''
 if(latestSummaryRow?.body_json){
  try{latestSummary=String((JSON.parse(String(latestSummaryRow.body_json)) as {summary?:string}).summary??'')}catch{}
 }

 if(rawStatus==='cancelled'||intent==='stop'){
  return {taskId,domain,status:'cancelled',badgeText:'已取消',tone:'gray',summary:latestSummary||diagnostic?.summary||'',pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
 }
 const discoverySettled=domain==='discovery'&&rawStatus==='waiting_user'&&!pendingAction&&(()=>{
  const lease=d.prepare("SELECT lease_id FROM discovery_scan_leases WHERE (plan_id=? OR request_key LIKE ?) AND settled_at IS NOT NULL ORDER BY rowid DESC LIMIT 1")
   .get('once:'+taskId,`%${taskId}%`)
  if(!lease)return false
  const c=discoveryCounts(d,String(lease.lease_id))
  return c.total>0&&c.ready===0&&c.conflict===0&&(c.admitted>0||c.deferred>0)
 })()
 if(accepted||rawStatus==='completed'||discoverySettled){
  return {taskId,domain,status:'completed',badgeText:'已完成',tone:'green',summary:latestSummary,pendingAction:null,watchdogAlert:null,diagnostic:null,reconciled:false}
 }
 if(intent==='pause'||reason==='paused'||reason==='pause_requested'){
  return {taskId,domain,status:'paused',badgeText:'已暂停',tone:'amber',summary:latestSummary,pendingAction,watchdogAlert,diagnostic,reconciled:false}
 }
 if(watchdogAlert&&rawStatus==='active'){
  return {taskId,domain,status:'watchdog_alert',badgeText:'异常停滞告警',tone:'amber',summary:watchdogAlert.verdictReason,pendingAction,watchdogAlert,diagnostic,reconciled:false}
 }
 if(pendingAction){
  const map:Record<PendingActionDescriptor['kind'],{status:UnifiedDisplayStatus;text:string}>={
   admission:{status:'waiting_admission',text:'待纳管确认'},
   approval:{status:'waiting_approval',text:'待审批确认'},
   proposal:{status:'waiting_approval',text:'待确认联动'},
   answer:{status:'waiting_answer',text:'待补充答复'},
   delivery:{status:'waiting_delivery',text:'待交付验收'},
   manual_repair:{status:'waiting_manual_repair',text:'待人工修复'},
   reconcile:{status:'interrupted',text:'待确认远端状态'},
  }
  const m=map[pendingAction.kind]
  return {taskId,domain,status:m.status,badgeText:m.text,tone:m.status==='interrupted'?'red':'amber',summary:latestSummary,pendingAction,watchdogAlert,diagnostic,reconciled:false}
 }
 if(rawStatus==='waiting_user'){
  if(reason==='approval_required'){
   const hasBench=!!d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE task_id=? LIMIT 1').get(taskId)||!!d.prepare('SELECT 1 FROM benchmark_runs WHERE task_id=? LIMIT 1').get(taskId)
   if(hasBench)return {taskId,domain,status:'waiting_approval',badgeText:'待审批确认',tone:'amber',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
   const openIncident=domain==='incident'&&!!d.prepare("SELECT 1 FROM incidents WHERE task_id=? AND status IN ('open','maintenance','recheck_pending') LIMIT 1").get(taskId)
   const activeRun=latestRun?.state==='queued'||latestRun?.state==='running'||openIncident
   return activeRun
    ?{taskId,domain,status:'running',badgeText:'执行中',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
    :{taskId,domain,status:'failed',badgeText:'执行失败',tone:'red',summary:diagnostic?.summary||latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
  }
  if(reason==='delivery_required')return {taskId,domain,status:'completed',badgeText:'已完成',tone:'green',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
  if(reason==='acceptance_required'){
   const hasReady=!!d.prepare("SELECT 1 FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id WHERE a.task_id=? AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL LIMIT 1").get(taskId)
   if(hasReady)return {taskId,domain,status:'completed',badgeText:'已完成',tone:'green',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
   const activeRun=latestRun?.state==='queued'||latestRun?.state==='running'
   return activeRun
    ?{taskId,domain,status:'running',badgeText:'执行中',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
    :{taskId,domain,status:'failed',badgeText:'执行失败',tone:'red',summary:diagnostic?.summary||latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:true}
  }
  if(reason==='reconciliation_required'){
   return {taskId,domain,status:'interrupted',badgeText:'待确认远端状态',tone:'red',summary:diagnostic?.summary||latestSummary,pendingAction:{kind:'reconcile',idempotencyKey:`reconcile:${taskId}`,label:'重新查询远端状态'},watchdogAlert,diagnostic,reconciled:false}
  }
  if(reason==='external_operation_running'){
   return {taskId,domain,status:'running',badgeText:'后台作业执行中',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
  }
  if(reason==='waiting_dependencies'){
   return {taskId,domain,status:'running',badgeText:'等待依赖任务',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
  }
  if(reason==='waiting_time'){
   return {taskId,domain,status:'running',badgeText:'等待预定时间',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
  }
  const openWaits=tableExists(d,'run_wait_members')&&tableExists(d,'run_wait_groups')&&tableExists(d,'task_runs')
   ?d.prepare(`SELECT w.kind FROM run_wait_members w
     JOIN run_wait_groups g ON g.group_id=w.group_id
     JOIN task_runs r ON r.run_id=g.origin_run_id
     WHERE r.task_id=? AND g.closed_at IS NULL AND w.state='open'`).all(taskId)
   :[]
  if(openWaits.length>0&&!openWaits.some(w=>w.kind==='user_input')){
   if(openWaits.some(w=>w.kind==='external_operation'))return {taskId,domain,status:'running',badgeText:'后台作业执行中',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
   if(openWaits.some(w=>w.kind==='dependency'))return {taskId,domain,status:'running',badgeText:'等待依赖任务',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
   if(openWaits.some(w=>w.kind==='time'))return {taskId,domain,status:'running',badgeText:'等待预定时间',tone:'blue',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
  }
  return {taskId,domain,status:'waiting_answer',badgeText:'待补充答复',tone:'amber',summary:latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
 }
 if(rawStatus==='interrupted'){
  if(reason==='reconciliation_required'){
   return {taskId,domain,status:'interrupted',badgeText:'待确认远端状态',tone:'red',summary:diagnostic?.summary||latestSummary,pendingAction:{kind:'reconcile',idempotencyKey:`reconcile:${taskId}`,label:'重新查询远端状态'},watchdogAlert,diagnostic,reconciled:false}
  }
  if(reason==='waiting_dependencies'){
   return {taskId,domain,status:'interrupted',badgeText:'等待依赖',tone:'amber',summary:diagnostic?.summary||latestSummary,pendingAction:null,watchdogAlert,diagnostic,reconciled:false}
  }
  return {
   taskId,domain,
   status:'failed',
   badgeText:reason==='run_failed'||reason==='execution_failed'?'执行失败':'异常终止',
   tone:'red',
   summary:diagnostic?.summary||latestSummary,
   pendingAction:null,
   watchdogAlert,
   diagnostic,
   reconciled:false,
  }
 }
 const running=latestRun?.state==='running'||reason==='running'
 return {
  taskId,
  domain,
  status:running?'running':'queued',
  badgeText:running?'执行中':'排队中',
  tone:'blue',
  summary:latestSummary,
  pendingAction:null,
  watchdogAlert,
  diagnostic,
  reconciled:false,
 }
}
