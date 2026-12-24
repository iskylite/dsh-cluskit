import {createHash,randomUUID} from 'node:crypto'
import type {Row,Sql} from './db.ts'
import {assertAssistantDisplayIn,assertTaskAssistantIn} from './assistant-identity.ts'
import type {WorkerReport} from './task-runs.ts'
import {MCP_JOB_REF_PREFIX} from './mcp-jobs.ts'

// Before this cleanup existed, stop invalidated the Run but left the Wait open.
// Require the durable stop CAS and a single, still-unanswered local gate. Neither
// approval nor remote completion can be inferred from a terminal task alone.
// Only the approval read view also recognizes groups atomically closed by
// this exact stop. The daemon and stop writer consider open groups only.
export function stoppedLocalWaitsIn(d:Sql,taskId:string|null=null,view:'open'|'review'='open'){
  return new Set(d.prepare(`SELECT g.group_id FROM run_wait_groups g
    JOIN run_wait_members w ON w.group_id=g.group_id
    JOIN task_runs r ON r.run_id=g.origin_run_id
    JOIN tasks t ON t.id=r.task_id
    JOIN control_records c ON c.task_id=t.id AND c.intent='stop' AND c.control_revision=t.control_revision
    WHERE (? IS NULL OR t.id=?) AND t.task_kind='general' AND t.status='cancelled'
      AND t.status_reason='stopped' AND t.control_intent='stop'
      AND r.state='cancelled' AND r.control_revision+1=t.control_revision
      AND r.contract_revision=t.current_contract_revision
      AND (g.closed_at IS NULL OR (?='review' AND w.kind='approval' AND g.closed_at=c.created_at))
      AND g.successor_run_id IS NULL AND g.version=1
      AND w.state='open' AND w.target_version=1 AND w.satisfied_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM run_wait_members m WHERE m.group_id=g.group_id AND m.wait_id<>w.wait_id)
      AND NOT EXISTS(SELECT 1 FROM run_wait_receipts x WHERE x.wait_id=w.wait_id)
      AND (
        (w.kind='user_input' AND g.success_stage='resume' AND EXISTS(
           SELECT 1 FROM run_questions q WHERE q.wait_id=w.wait_id AND q.question_id=w.target_ref
            AND q.run_id=r.run_id AND q.task_id=t.id AND q.version=w.target_version
            AND q.control_revision=r.control_revision AND q.contract_revision=r.contract_revision
            AND q.generation=r.generation AND q.state='pending' AND q.answered_at IS NULL))
        OR (w.kind='approval' AND g.success_stage='action_verify' AND EXISTS(
           SELECT 1 FROM action_wait_chains a JOIN action_reviews v ON v.review_id=a.review_id
            WHERE a.group_id=g.group_id AND v.review_id=w.target_ref AND v.task_id=t.id AND a.operation_id IS NULL)))
      AND NOT EXISTS(SELECT 1 FROM action_review_decisions x JOIN action_reviews v ON v.review_id=x.review_id
                     WHERE v.task_id=t.id AND x.decision='approve')
      AND NOT EXISTS(SELECT 1 FROM action_mandates x JOIN action_reviews v ON v.review_id=x.review_id WHERE v.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM action_reservations x JOIN action_plans p ON p.plan_id=x.plan_id WHERE p.task_id=t.id)
      AND NOT EXISTS(SELECT 1 FROM ops_operations o WHERE o.task_id=t.id)`).all(taskId,taskId,view).map(x=>String(x.group_id)))
}

export interface RuntimeWaitSpec {kind:'external_operation'|'dependency'|'resource'|'time';targetRef:string;targetVersion:number;deadlineAt?:number}
type Enqueue=(d:Sql,q:{taskId:string;causeKind:string;causeRef:string;causeVersion:number;stage:string;inputIds?:readonly string[]},now:number)=>string
export function validateWaitsIn(d:Sql,run:Row,report:WorkerReport,now:number){
 const waits=report.waits??[]
 if(!Array.isArray(waits)||waits.length>8||(!report.question&&!waits.length))throw Error('invalid_runtime_wait')
 if(report.question){
  const {prompt,options=[]}=report.question
  if(typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>4096||!Array.isArray(options)||options.length>8||options.some(s=>typeof s!=='string'||!s.trim()||Buffer.byteLength(s)>512))throw Error('invalid_runtime_question')
 }
 for(const w of waits){
  if(!['external_operation','dependency','resource','time'].includes(w.kind)||typeof w.targetRef!=='string'||!w.targetRef.trim()||w.targetRef.length>256||!Number.isSafeInteger(w.targetVersion)||w.targetVersion<1||w.deadlineAt!==undefined&&(!Number.isSafeInteger(w.deadlineAt)||w.deadlineAt<=now))throw Error('invalid_runtime_wait')
  if(w.kind==='resource')throw Error('runtime_resource_checker_unavailable')
  if(w.kind==='external_operation'&&w.targetRef.startsWith(MCP_JOB_REF_PREFIX)){
   // V2 Patch 3 §7.3: a runtime-owned MCP job of this very task.
   const job=d.prepare('SELECT version FROM mcp_jobs WHERE job_id=? AND task_id=?').get(w.targetRef.slice(MCP_JOB_REF_PREFIX.length),run.task_id!)
   if(!job||Number(job.version)!==w.targetVersion)throw Error('runtime_wait_scope_denied')
  }else if(w.kind==='external_operation'){
   const op=d.prepare('SELECT w.* FROM ops_waits w JOIN ops_operations o ON o.operation_id=w.operation_id WHERE w.wait_id=? AND o.task_id=?').get(w.targetRef,run.task_id!)
   if(!op){
    const leaseId=w.targetRef.startsWith('discovery_lease:')?w.targetRef.slice('discovery_lease:'.length):w.targetRef
    const lease=d.prepare('SELECT lease_id,version FROM discovery_scan_leases WHERE lease_id=? AND plan_id=?').get(leaseId,'once:'+String(run.task_id))
    if(!lease||Number(lease.version)!==w.targetVersion)throw Error('runtime_wait_scope_denied')
   }else if(op.version!==w.targetVersion)throw Error('runtime_wait_scope_denied')
  }
  if(w.kind==='dependency'&&!d.prepare('SELECT 1 FROM run_dependencies WHERE task_id=? AND depends_on_task_id=? AND required_contract_revision=?').get(run.task_id!,w.targetRef,w.targetVersion))throw Error('runtime_dependency_missing')
  if(w.kind==='time'&&(!Number.isSafeInteger(Number(w.targetRef))||Number(w.targetRef)<=now))throw Error('invalid_runtime_wait')
 }
 if(new Set(waits.map(w=>w.kind+':'+w.targetRef+':'+w.targetVersion)).size!==waits.length)throw Error('invalid_runtime_wait')
}
export function createWaitsIn(d:Sql,run:Row,report:WorkerReport,now:number){
 validateWaitsIn(d,run,report,now)
 const groupId=randomUUID()
 d.prepare("INSERT INTO run_wait_groups VALUES(?,?,1,'all','resume','blocked','blocked',NULL,NULL)").run(groupId,run.run_id!)
 if(report.question){
  const questionId=randomUUID(),waitId=randomUUID()
  d.prepare("INSERT INTO run_wait_members VALUES(?,?,'user_input',?,1,?,'open',NULL)").run(waitId,groupId,questionId,now+7*86400000)
  d.prepare("INSERT INTO run_questions(question_id,run_id,wait_id,task_id,contract_revision,control_revision,generation,prompt,options_json,state) VALUES(?,?,?,?,?,?,?,?,?,'pending')").run(questionId,run.run_id!,waitId,run.task_id!,run.contract_revision!,run.control_revision!,run.generation!,report.question.prompt,JSON.stringify(report.question.options??[]))
 }
 for(const w of report.waits??[])d.prepare("INSERT INTO run_wait_members VALUES(?,?,?,?,?,?,'open',NULL)").run(randomUUID(),groupId,w.kind,w.targetRef,w.targetVersion,w.deadlineAt??null)
 return groupId
}
/** A receipt may close one member; only the complete all-join can create its unique successor. */
export function satisfyGroupIn(d:Sql,groupId:string,now:number,enqueue:Enqueue):string|null {
 const g=d.prepare('SELECT * FROM run_wait_groups WHERE group_id=?').get(groupId)
 if(!g)throw Error('runtime_wait_group_not_found')
 if(g.closed_at!==null)return typeof g.successor_run_id==='string'?g.successor_run_id:null
 const r=d.prepare('SELECT * FROM task_runs WHERE run_id=?').get(g.origin_run_id!)!,t=d.prepare('SELECT * FROM tasks WHERE id=?').get(r.task_id!)!,s=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
 const members=d.prepare('SELECT * FROM run_wait_members WHERE group_id=?').all(groupId)
 const failedMembers=members.filter(w=>w.state==='failed'||w.state==='expired')
 if(failedMembers.length){
  d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE group_id=? AND closed_at IS NULL').run(now,groupId)
  d.prepare("UPDATE task_runs SET state='failed',updated_at=? WHERE run_id=? AND state='waiting'").run(now,r.run_id!)
  const deterministicDiscoveryFailures=new Set(['discovery_scope_mismatch','incomplete_discovery_receipt','incomplete_discovery_coverage','invalid_discovery_cursor','invalid_discovery_event_page','remote_discovery_failed'])
  let exitReason='wait_failed'
  let summary='后台等待的任务或操作未成功完成，任务已中断。'
  let likelyCause='异步等待回执返回失败或已超时。'
  let suggestedAction='请查看任务详情中的后台作业状态与诊断信息后决定重试或调整参数。'
  let statusReason:'run_failed'|'reconciliation_required'='reconciliation_required'
  const evidenceItems:string[]=[]
  for(const m of failedMembers){
   const kind=String(m.kind),targetRef=String(m.target_ref),mState=String(m.state)
   if(kind==='external_operation'&&targetRef.startsWith(MCP_JOB_REF_PREFIX)){
    const job=d.prepare('SELECT job_id,handle,origin_tool,state,remote_state,last_poll_error,last_summary FROM mcp_jobs WHERE job_id=?').get(targetRef.slice(MCP_JOB_REF_PREFIX.length))
    if(job){
     exitReason=mState==='expired'?'wait_timeout':'wait_failed'
     evidenceItems.push(`后台作业: ${String(job.origin_tool)} ${String(job.handle)}`,`本地状态: ${String(job.state)}`,...(job.remote_state?[`远端状态: ${String(job.remote_state)}`]:[]),...(job.last_poll_error?[`轮询错误: ${String(job.last_poll_error)}`]:[]))
     summary=`后台作业（${String(job.origin_tool)} ${String(job.handle)}）在等待期限内未取得终态，任务已中断。`
     likelyCause='远端作业执行时间超过等待期限，或轮询工具持续无法返回可识别的状态。'
     suggestedAction='请在远端核对该作业的真实结果后再决定重试或继续；不会自动重发写操作。'
     statusReason='reconciliation_required'
     break
    }
   }
   if(kind==='external_operation'){
    const leaseId=targetRef.startsWith('discovery_lease:')?targetRef.slice('discovery_lease:'.length):targetRef
    const lease=d.prepare('SELECT lease_id,remote_scan_id,outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get(leaseId)
    if(lease){
     const occ=d.prepare('SELECT status,reason,observation_count FROM discovery_occurrences WHERE lease_id=? ORDER BY rowid DESC LIMIT 1').get(leaseId)
     const occReason=typeof occ?.reason==='string'&&occ.reason?occ.reason:mState==='expired'?'wait_timeout':'discovery_scan_failed'
     const remoteId=typeof lease.remote_scan_id==='string'&&lease.remote_scan_id?lease.remote_scan_id:null
     exitReason=occReason
     evidenceItems.push(`发现租约: ${leaseId}`,...(remoteId?[`远端作业: ${remoteId}`]:[]),`状态: ${String(occ?.status??mState)}`,`原因: ${occReason}`,`已采集观察: ${Number(occ?.observation_count??0)}`)
     if(deterministicDiscoveryFailures.has(occReason)){
      statusReason='run_failed'
      summary=`只读发现扫描失败（${occReason}），未产生自动纳管变更。`
      likelyCause=occReason==='discovery_scope_mismatch'?'远端返回的目标超出本次扫描范围，或回执校验未通过。':'远端发现任务回执不完整或执行失败。'
      suggestedAction='请核对目标范围与连接健康后重新执行发现任务。'
     }else{
      summary=`只读发现扫描未完成（${occReason}），任务已中断。`
      likelyCause=occReason==='reconcile_timeout'?'轮询远端发现结果超时，尚未取得完整终态回执。':'发现作业在等待回执期间中断。'
      suggestedAction='可点击重试重新发起只读发现，或先检查 MCP 连接与远端任务状态。'
     }
     break
    }
    const op=d.prepare('SELECT o.operation_id,o.kind,o.remote_job_id,o.effect_state FROM ops_waits w JOIN ops_operations o ON o.operation_id=w.operation_id WHERE w.wait_id=?').get(targetRef)
    if(op){
     const eff=String(op.effect_state??'unknown')
     const remoteId=typeof op.remote_job_id==='string'&&op.remote_job_id?op.remote_job_id:String(op.operation_id)
     exitReason=eff==='failed'?'remote_operation_failed':mState==='expired'?'wait_timeout':'reconciliation_required'
     evidenceItems.push(`作业类型: ${String(op.kind??'operation')}`,`远端作业: ${remoteId}`,`效应状态: ${eff}`)
     if(eff==='failed'){
      statusReason='run_failed'
      summary=`后台作业（${String(op.kind??'operation')} ${remoteId}）执行失败，任务已中断。`
      likelyCause='远端执行返回失败状态。'
      suggestedAction='请检查远端作业日志与参数后重新执行。'
     }else{
      statusReason='reconciliation_required'
      summary=`后台作业（${String(op.kind??'operation')} ${remoteId}）结果待核对（${eff}），任务已中断。`
      likelyCause='未能确认远端写操作是否已完全生效，为防止重复副作用已暂停自动重试。'
      suggestedAction='请核对控制面与远端作业状态后再决定下一步操作。'
     }
     break
    }
   }
   exitReason=mState==='expired'?'wait_timeout':'wait_failed'
   evidenceItems.push(`等待类型: ${kind}`,`引用: ${targetRef}`,`状态: ${mState}`)
   summary=mState==='expired'?`等待项（${kind}）已超时，任务已中断。`:`等待项（${kind}）执行失败，任务已中断。`
  }
  if(t.control_intent==='run'&&t.control_revision===r.control_revision&&t.current_contract_revision===r.contract_revision){
   d.prepare("UPDATE tasks SET status='interrupted',status_reason=?,updated_at=? WHERE id=?").run(statusReason,now,r.task_id!)
   const hasDiag=!!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_run_diagnostics'").get()
   if(hasDiag){
    d.prepare(`INSERT INTO task_run_diagnostics(diagnostic_id,task_id,run_id,exit_reason,summary,likely_cause,evidence_items_json,suggested_action,generated_by,model_ref,created_at)
     VALUES(?,?,?,?,?,?,?,?,'host_native',NULL,?)`).run(randomUUID(),r.task_id!,r.run_id!,exitReason,summary,likelyCause,JSON.stringify(evidenceItems),suggestedAction,now)
   }
   try{
    const inputRow=d.prepare('SELECT input_id FROM assistant_input_ownership WHERE task_id=? ORDER BY updated_at,input_id LIMIT 1').get(r.task_id!)
    const title=typeof t.title==='string'&&t.title?`「${t.title}」`:''
    const notice=`${title}${summary} 建议：${suggestedAction}`
    if(inputRow?.input_id){
     d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at) VALUES(?,?,?,?,'reply',?,?)").run(randomUUID(),t.session_id!,inputRow.input_id!,randomUUID(),notice,now)
    }else{
     const command=d.prepare('SELECT command_id FROM action_owner_commands WHERE task_id=? ORDER BY created_at,command_id LIMIT 1').get(r.task_id!)
     if(command?.command_id){
      d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at,owner_command_id) VALUES(?,?,NULL,?,'reply',?,?,?)").run(randomUUID(),t.session_id!,randomUUID(),notice,now,command.command_id!)
     }
    }
   }catch{/* standalone fixtures may lack projection origin */}
  }
  d.prepare("UPDATE run_questions SET state='superseded' WHERE run_id=? AND state='pending'").run(r.run_id!)
  return null
 }
 const actionChain=d.prepare('SELECT * FROM action_wait_chains WHERE group_id=?').get(groupId)
 if(actionChain){
  if(actionChain.operation_id===null)return null
  const plan=d.prepare('SELECT * FROM action_plans WHERE task_id=? AND contract_revision=?').get(r.task_id!,r.contract_revision!)
  if(!plan)return null
  if(d.prepare(`SELECT 1 FROM action_plan_steps step LEFT JOIN action_operation_links link ON link.step_execution_id=step.step_execution_id LEFT JOIN ops_operations op ON op.operation_id=link.operation_id LEFT JOIN ops_waits wait ON wait.operation_id=op.operation_id WHERE step.plan_id=? AND step.version=? AND (link.operation_id IS NULL OR wait.closed_at IS NULL OR op.effect_state NOT IN ('completed','failed')) LIMIT 1`).get(plan.plan_id!,plan.head_revision!))return null
  if(plan.primary_group_id!==groupId){d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE group_id=? AND closed_at IS NULL').run(now,groupId);return null}
 }
 if(!members.length||members.some(w=>w.state!=='satisfied'))return null
 if(s.recovery_quarantine!==0||s.recovery_generation!==r.generation||t.control_intent!=='run'||t.status==='cancelled'||t.status==='completed'||t.current_contract_revision!==r.contract_revision)return null
 // A pause/resume control revision is an explicit fresh authority; never reuse the old Run binding.
 d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=?").run(now,r.task_id!)
 const successor=enqueue(d,{taskId:String(r.task_id),causeKind:'wait_group',causeRef:groupId,causeVersion:Number(g.version),stage:String(g.success_stage)},now)
 d.prepare('UPDATE run_wait_groups SET closed_at=?,successor_run_id=? WHERE group_id=? AND closed_at IS NULL').run(now,successor,groupId)
 d.prepare("UPDATE task_runs SET state='completed',updated_at=? WHERE run_id=? AND state IN ('waiting','interrupted')").run(now,r.run_id!)
 return successor
}

// Limited to an explicit owner answer at an already yielded question. A
// worker cannot invent this edge, and regular dependency admission is unchanged.
export interface ChildWaitRequest {
 sessionId:string;requestKey:string;taskId:string;expectedRevision:number;expectedControlRevision:number
 expectedGeneration:number;expectedBindingRevision:number;questionId:string;expectedVersion:number
 expectedRunId:string;expectedFence:number;answer:string
 dependsOnTaskId:string;requiredContractRevision:number;requiredContractHash:string;expectedChildControlRevision:number;expectedChildRunId:string
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export type ChildWaitSelection=Pick<ChildWaitRequest,'sessionId'|'taskId'|'questionId'|'dependsOnTaskId'|'expectedChildRunId'>
function unknownChargeIn(d:Sql,parent:string,child:string){
 return d.prepare(`SELECT 1 FROM run_model_charges c JOIN task_runs r ON r.run_id=c.run_id
  WHERE r.task_id IN (?,?) AND c.state='unknown' LIMIT 1`).get(parent,child)
}
export function previewChildIn(d:Sql,q:ChildWaitSelection,now:number):Omit<ChildWaitRequest,'requestKey'|'answer'>{
 const {sessionId,taskId,questionId,dependsOnTaskId,expectedChildRunId}=q
 const binding=assertAssistantDisplayIn(d,sessionId)
 const row=d.prepare(`SELECT p.revision,p.control_revision,q.run_id,q.version,q.generation,a.fence,m.group_id,
    c.control_revision AS child_control,c.contract_hash,c.contract_revision FROM run_questions q
   JOIN tasks p ON p.id=q.task_id JOIN run_wait_members m ON m.wait_id=q.wait_id AND m.state='open' AND m.kind='user_input'
   JOIN run_assignments a ON a.run_id=q.run_id AND a.fence=(SELECT max(fence) FROM run_assignments WHERE run_id=q.run_id)
   JOIN runtime_state s ON s.singleton=1 AND s.recovery_generation=q.generation AND s.recovery_quarantine=0
   JOIN task_runs c ON c.run_id=? AND c.task_id=?
   WHERE q.task_id=? AND q.question_id=? AND q.state='pending' AND (m.deadline_at IS NULL OR m.deadline_at>?)`)
  .get(expectedChildRunId,dependsOnTaskId,taskId,questionId,now)
 if(!row)throw Error('runtime_child_wait_stale')
 const seed={sessionId,taskId,questionId,dependsOnTaskId,expectedChildRunId,expectedBindingRevision:binding.revision,
  expectedRunId:String(row.run_id),expectedVersion:Number(row.version),expectedGeneration:Number(row.generation),expectedFence:Number(row.fence),
  expectedRevision:Number(row.revision),expectedControlRevision:Number(row.control_revision),expectedChildControlRevision:Number(row.child_control),
  requiredContractHash:String(row.contract_hash),requiredContractRevision:Number(row.contract_revision)}
 checkChildIn(d,seed,String(row.group_id))
 return seed
}
function checkChildIn(d:Sql,q:Omit<ChildWaitRequest,'requestKey'|'answer'>,groupId:string){
 const binding=assertAssistantDisplayIn(d,q.sessionId)
 const parent=assertTaskAssistantIn(d,q.sessionId,q.taskId),child=assertTaskAssistantIn(d,q.sessionId,q.dependsOnTaskId)
 const yielded=d.prepare(`SELECT a.fence,a.state,r.control_revision,r.contract_revision,r.generation,q.task_id,q.control_revision AS question_control,
   r.contract_hash,c.content_digest,c.contract_json,z.body_json,z.body_hash FROM run_questions q
   JOIN task_runs r ON r.run_id=q.run_id AND q.task_id=r.task_id JOIN run_assignments a ON a.run_id=r.run_id
   JOIN run_results z ON z.assignment_id=a.assignment_id AND z.kind='waiting' AND z.stale_reason IS NULL AND z.applied_at IS NOT NULL
   JOIN task_revisions c ON c.task_id=r.task_id AND c.revision=r.contract_revision
   JOIN run_wait_groups g ON g.origin_run_id=r.run_id AND g.closed_at IS NULL
   JOIN run_wait_members m ON m.group_id=g.group_id AND m.wait_id=q.wait_id AND m.kind='user_input'
    AND m.target_ref=q.question_id AND m.target_version=q.version AND m.state='open'
   WHERE q.question_id=? AND r.run_id=? AND r.state='waiting' AND g.group_id=? AND g.join_mode='all'
    AND (SELECT count(*) FROM run_wait_members m WHERE m.group_id=g.group_id)=1
    AND a.fence=(SELECT max(fence) FROM run_assignments WHERE run_id=r.run_id)
    AND NOT EXISTS(SELECT 1 FROM run_assignments x WHERE x.task_id=q.task_id AND x.state<>'ended')`)
  .get(q.questionId,q.expectedRunId,groupId)
 const target=d.prepare(`SELECT r.contract_hash,c.content_digest,c.contract_json FROM task_runs r
  JOIN task_revisions c ON c.task_id=r.task_id AND c.revision=r.contract_revision
  WHERE r.run_id=? AND r.task_id=? AND r.contract_revision=? AND r.control_revision=? AND r.generation=? AND r.state IN ('queued','running')`)
  .get(q.expectedChildRunId,q.dependsOnTaskId,q.requiredContractRevision,q.expectedChildControlRevision,q.expectedGeneration)
 if(unknownChargeIn(d,q.taskId,q.dependsOnTaskId)||binding.revision!==q.expectedBindingRevision||parent.task_kind!=='general'||parent.control_intent!=='run'||parent.status!=='waiting_user'||parent.status_reason!=='input_required'||
   parent.revision!==q.expectedRevision||parent.control_revision!==q.expectedControlRevision||
   !yielded||yielded.task_id!==q.taskId||yielded.control_revision!==q.expectedControlRevision||yielded.question_control!==q.expectedControlRevision||
   yielded.state!=='ended'||yielded.fence!==q.expectedFence||yielded.generation!==q.expectedGeneration||yielded.contract_revision!==parent.current_contract_revision||
   yielded.contract_hash!==yielded.content_digest||digest(String(yielded.contract_json))!==yielded.contract_hash||digest(String(yielded.body_json))!==yielded.body_hash||
   !target||child.task_kind!=='general'||child.control_intent!=='run'||child.status!=='active'||child.control_revision!==q.expectedChildControlRevision||
   child.current_contract_revision!==q.requiredContractRevision||target.contract_hash!==q.requiredContractHash||
   target.content_digest!==q.requiredContractHash||digest(String(target.contract_json))!==q.requiredContractHash)throw Error('runtime_child_wait_stale')
 if(q.taskId===q.dependsOnTaskId||d.prepare(`WITH RECURSIVE ancestors(id) AS (SELECT depends_on_task_id FROM run_dependencies WHERE task_id=?
   UNION SELECT dep.depends_on_task_id FROM run_dependencies dep JOIN ancestors a ON dep.task_id=a.id)
   SELECT 1 FROM ancestors WHERE id=?`).get(q.dependsOnTaskId,q.taskId))throw Error('runtime_dependency_cycle')
}
export function parkChildIn(d:Sql,q:ChildWaitRequest,groupId:string){
 checkChildIn(d,q,groupId)
 const waitId='child-result:'+randomUUID()
 d.prepare('INSERT INTO run_dependencies VALUES(?,?,?,NULL)').run(q.taskId,q.dependsOnTaskId,q.requiredContractRevision)
 d.prepare("INSERT INTO run_wait_members VALUES(?,?,'dependency',?,?,NULL,'open',NULL)").run(waitId,groupId,q.dependsOnTaskId,q.requiredContractRevision)
 return {waitId,request:q}
}

// Child report identity comes from the owner's exact acceptance, never the
// event's evidenceRef, an unaccepted ready result, or a later run of that task.
function childProofIn(d:Sql,w:Row,phase:'waiting'|'interrupted'|'completed'){
 const closed=phase==='completed'
 let controlRevision:number
 const pending=():never=>{throw Error('runtime_wait_evidence_required')}
 const receipt=d.prepare(`SELECT a.*,q.answer_digest,q.question_id,q.version,q.answer,r.task_id,r.control_revision,r.contract_revision,r.generation,r.run_id,
   r.contract_hash,c.contract_json,parent.fence FROM run_wait_groups g
  JOIN task_runs r ON r.run_id=g.origin_run_id AND r.state=?
  JOIN task_revisions c ON c.task_id=r.task_id AND c.revision=r.contract_revision AND c.content_digest=r.contract_hash
  JOIN run_assignments parent ON parent.run_id=r.run_id AND parent.state='ended' AND parent.fence=(SELECT max(fence) FROM run_assignments WHERE run_id=r.run_id)
  JOIN run_questions q ON q.run_id=r.run_id AND q.state='answered' AND q.task_id=r.task_id AND q.generation=r.generation AND q.contract_revision=r.contract_revision AND q.control_revision=r.control_revision
  JOIN run_owner_actions a ON a.request_key=q.answer_request_key AND a.kind='answer_child'
  WHERE g.group_id=? AND (g.closed_at IS NOT NULL)=?`).get(phase,w.group_id!,Number(closed))
 if(!receipt||w.state!==(closed?'satisfied':'open'))return pending()
 const {waitId,request:q}=JSON.parse(String(receipt.receipt_json)) as {waitId:string;request:ChildWaitRequest}
 const state=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!
 if(!q||receipt.payload_hash!==receipt.answer_digest||digest(JSON.stringify(q))!==receipt.payload_hash||q.requestKey!==receipt.request_key||
   q.expectedFence!==receipt.fence||q.questionId!==receipt.question_id||q.answer!==receipt.answer||q.expectedVersion!==receipt.version||
   digest(String(receipt.contract_json))!==receipt.contract_hash||q.expectedGeneration!==receipt.generation||state.recovery_quarantine!==0||state.recovery_generation!==q.expectedGeneration||
   q.taskId!==receipt.task_id||q.expectedRunId!==receipt.run_id||q.expectedControlRevision!==receipt.control_revision||
   waitId!==w.wait_id||q.dependsOnTaskId!==w.target_ref||q.requiredContractRevision!==w.target_version)return pending()
 try{
  if(assertAssistantDisplayIn(d,q.sessionId).revision!==q.expectedBindingRevision||unknownChargeIn(d,q.taskId,q.dependsOnTaskId))return pending()
  const parent=assertTaskAssistantIn(d,q.sessionId,q.taskId),child=assertTaskAssistantIn(d,q.sessionId,q.dependsOnTaskId)
  if(parent.status!==(closed?'active':'waiting_user')||parent.control_intent!=='run'||parent.revision!==q.expectedRevision||parent.current_contract_revision!==receipt.contract_revision||
    (!closed&&parent.status_reason!=='input_required')||child.current_contract_revision!==q.requiredContractRevision||
    child.control_revision!==q.expectedChildControlRevision||child.status!=='completed'||child.control_intent!=='run')return pending()
  controlRevision=Number(parent.control_revision)
  const reconfirm=phase==='interrupted'||closed&&controlRevision!==q.expectedControlRevision
  if(!reconfirm&&controlRevision!==q.expectedControlRevision)return pending()
  if(reconfirm&&(controlRevision<=q.expectedControlRevision||!d.prepare(`SELECT 1 FROM control_records paused JOIN control_records resumed ON resumed.task_id=paused.task_id
   WHERE paused.task_id=? AND paused.intent='pause' AND paused.control_revision=?-1 AND resumed.intent='run' AND resumed.control_revision=?`).get(q.taskId,controlRevision,controlRevision)))return pending()
 }catch{return pending()}
 const result=d.prepare(`SELECT z.result_id,z.body_hash,z.body_json,c.contract_json FROM task_runs r
  JOIN task_revisions c ON c.task_id=r.task_id AND c.revision=r.contract_revision AND c.content_digest=r.contract_hash
  JOIN run_assignments a ON a.run_id=r.run_id AND a.state='ended'
  JOIN run_results z ON z.assignment_id=a.assignment_id AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL AND z.kind='ready'
  JOIN task_acceptances v ON v.task_id=r.task_id AND v.task_revision=r.contract_revision AND v.decision='accepted' AND v.verified_output_sha256=z.body_hash
  WHERE r.run_id=? AND r.task_id=? AND r.state='completed' AND r.generation=? AND r.control_revision=? AND r.contract_revision=? AND r.contract_hash=?
   AND a.fence=(SELECT max(fence) FROM run_assignments WHERE run_id=r.run_id)
   AND EXISTS(SELECT 1 FROM run_owner_actions o WHERE o.kind='accept' AND json_extract(o.receipt_json,'$.taskId')=r.task_id
    AND json_extract(o.receipt_json,'$.reportId')=z.result_id AND json_extract(o.receipt_json,'$.state')='completed')`)
  .get(q.expectedChildRunId,q.dependsOnTaskId,q.expectedGeneration,q.expectedChildControlRevision,q.requiredContractRevision,q.requiredContractHash)
 if(!result||digest(String(result.contract_json))!==q.requiredContractHash||digest(String(result.body_json))!==result.body_hash)return pending()
 const proof={sessionId:q.sessionId,taskId:q.taskId,waitId,answerDigest:String(receipt.answer_digest),expectedRevision:q.expectedRevision,
  expectedControlRevision:controlRevision,expectedGeneration:q.expectedGeneration,expectedBindingRevision:q.expectedBindingRevision,
  dependsOnTaskId:q.dependsOnTaskId,requiredContractRevision:q.requiredContractRevision,reportId:String(result.result_id),expectedReportSha256:String(result.body_hash)}
 return proof
}

export type ChildConfirmation=ReturnType<typeof childProofIn>

// A pause breaks the prior consent. Only a new owner command may bind the
// accepted original; the ordinary scanner never sees its resumed authority.
export function childConfirmationIn(d:Sql,sessionId:string,taskId:string){
 assertTaskAssistantIn(d,sessionId,taskId)
 const rows=d.prepare(`SELECT w.* FROM run_wait_members w JOIN run_wait_groups g ON w.group_id=g.group_id
  JOIN task_runs r ON g.origin_run_id=r.run_id JOIN run_dependencies dep ON dep.task_id=r.task_id AND dep.depends_on_task_id=w.target_ref
  WHERE r.task_id=? AND g.closed_at IS NULL AND w.state='open' AND w.kind='dependency' AND w.wait_id LIKE 'child-result:%'
    AND dep.required_contract_revision=w.target_version AND dep.required_report_id IS NULL LIMIT 2`).all(taskId)
 if(rows.length!==1)return null
 try{
  const proof=childProofIn(d,rows[0]!,'interrupted')
  return proof.sessionId===sessionId?proof:null
 }catch(e){
  if(e instanceof Error&&e.message==='runtime_wait_evidence_required')return null
  throw e
 }
}

export function bindChildIn(d:Sql,proof:ChildConfirmation){
 if(!d.prepare('UPDATE run_dependencies SET required_report_id=? WHERE task_id=? AND depends_on_task_id=? AND required_contract_revision=? AND required_report_id IS NULL')
   .run(proof.reportId,proof.taskId,proof.dependsOnTaskId,proof.requiredContractRevision).changes)throw Error('runtime_wait_evidence_required')
 return 'accepted-report:'+proof.reportId+':sha256:'+proof.expectedReportSha256
}

export function childEvidenceIn(d:Sql,w:Row){
 return bindChildIn(d,childProofIn(d,w,'waiting'))
}

// The daemon can be offline between the owner decision and claim. Only the
// exact successor may consume this closed wait; a version alone is not proof.
export function childSuccessorCurrentIn(d:Sql,run:Row):boolean{
 if(run.cause_kind!=='wait_group')return true
 const w=d.prepare(`SELECT m.*,g.version,g.closed_at,g.successor_run_id,r.control_revision AS original_control
  FROM run_wait_groups g JOIN task_runs r ON g.origin_run_id=r.run_id
  LEFT JOIN run_wait_members m ON m.group_id=g.group_id AND m.wait_id LIKE 'child-result:%'
  WHERE g.group_id=? AND (m.wait_id IS NOT NULL OR EXISTS(
    SELECT 1 FROM run_questions q JOIN run_owner_actions a ON a.request_key=q.answer_request_key AND a.kind='answer_child'
    WHERE q.run_id=g.origin_run_id))`).get(run.cause_ref!)
 if(!w)return true
 if(!w.wait_id||w.kind!=='dependency'||w.closed_at===null||w.successor_run_id!==run.run_id||w.version!==run.cause_version)return false
 try{
  const proof=childProofIn(d,w,'completed')
  if(proof.taskId!==run.task_id||proof.expectedControlRevision!==run.control_revision||proof.expectedGeneration!==run.generation)return false
  const receipts=d.prepare(`SELECT e.*,a.receipt_json FROM run_wait_receipts e
   LEFT JOIN run_owner_actions a ON a.request_key=e.event_id AND a.kind='reconfirm_child' AND a.payload_hash=e.payload_hash
   WHERE e.wait_id=? LIMIT 2`).all(w.wait_id)
  const evidence=receipts[0]
  if(receipts.length!==1||!evidence||evidence.target_version!==proof.requiredContractRevision||
    evidence.evidence_ref!=='accepted-report:'+proof.reportId+':sha256:'+proof.expectedReportSha256)return false
  if(run.control_revision!==w.original_control){
   if(evidence.source!=='owner:reconfirm_child'||typeof evidence.receipt_json!=='string')return false
   const approval=JSON.parse(evidence.receipt_json)
   if(approval.successorRunId!==run.run_id||JSON.stringify(approval.proof)!==JSON.stringify(proof))return false
  }
  return !!d.prepare(`SELECT 1 FROM run_dependencies WHERE task_id=? AND depends_on_task_id=?
    AND required_contract_revision=? AND required_report_id=?`).get(proof.taskId,proof.dependsOnTaskId,proof.requiredContractRevision,proof.reportId)
 }catch(error){
  if(error instanceof SyntaxError||error instanceof Error&&error.message==='runtime_wait_evidence_required')return false
  throw error
 }
}
