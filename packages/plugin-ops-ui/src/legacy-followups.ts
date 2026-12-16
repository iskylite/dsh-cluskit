import type {Context} from '@deepseek-ai/cordis'
import type {Agent} from '@deepseek-ai/dsh-agent'
import {createUserMessage} from '@deepseek-ai/dsh-llm'
import {SessionId} from '@deepseek-ai/dsh-session'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {assistantId,decodeRoute,policyState} from './policy.ts'

declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap {
 'cluskit-followup-wake': {kind:'cluskit-followup-wake'}
}}

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]

/**
 * Legacy unmanaged-task followup compatibility boundary.
 *
 * Only serves pre-TaskRuntime tasks whose followups were persisted in the
 * legacy `task_followups` / `task_turns` tables. Managed tasks created via
 * `assistant_inputs` / `task_runs` are dispatched exclusively by
 * `installAssistantWorkers` and never enter this path.
 */
function eligibleLegacyFollowup(tx:Tx,sessionId:string,next?:number){
 if(assistantId(tx)!==sessionId||tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return
 const policy=policyState(tx).effectiveNext
 if(policy.mode==='deterministic_only'||!decodeRoute(policy.worker)||policy.mode==='staged_routing'&&!decodeRoute(policy.router))return
 if(next!==undefined&&tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(sessionId,next))return
 const task=tx.prepare(`SELECT t.id,t.revision,t.control_revision FROM tasks t JOIN task_followups f ON f.task_id=t.id
   WHERE t.session_id=? AND t.status='active' AND t.control_intent='run' AND f.state='queued' AND f.expected_revision=t.revision
   AND (f.expected_control_revision=t.control_revision OR (f.expected_control_revision=t.control_revision-1 AND EXISTS
     (SELECT 1 FROM control_records r WHERE r.task_id=t.id AND r.intent='run' AND r.control_revision=t.control_revision)))
   ORDER BY f.created_at,f.rowid LIMIT 1`).get(sessionId)
 if(typeof task?.id!=='string'||typeof task.revision!=='number'||typeof task.control_revision!=='number')return
 const rows=tx.prepare(`SELECT f.material_ids_json FROM task_followups f WHERE f.task_id=? AND f.state='queued' AND f.expected_revision=?
   AND (f.expected_control_revision=? OR (f.expected_control_revision=?-1 AND EXISTS
     (SELECT 1 FROM control_records r WHERE r.task_id=f.task_id AND r.intent='run' AND r.control_revision=?)))`)
   .all(task.id,task.revision,task.control_revision,task.control_revision,task.control_revision)
 const materials=new Set<string>()
 for(const row of rows){
  const values:unknown=JSON.parse(String(row.material_ids_json))
  if(!Array.isArray(values))return
  for(const id of values){if(typeof id!=='string')return;materials.add(id)}
 }
 if(!rows.length||materials.size>4)return
 for(const id of materials)if(!tx.prepare('SELECT 1 FROM materials WHERE material_id=? AND session_id=?').get(id,sessionId))return
 return {taskId:task.id,controlRevision:task.control_revision,materials:[...materials]}
}

export function createLegacyFollowupWaker(ctx:Context,state:{isClosed:()=>boolean;isReplacing:()=>boolean}){
 const db=ctx.cluskitDb
 const pumps=new Set<Agent>()
 function wakeLegacyFollowup(sessionId:string){
  const a=ctx.agents.get(SessionId(sessionId))
  if(!a||pumps.has(a)||state.isClosed()||state.isReplacing())return
  const {header,inheritedEventCount}=a.session
  if(header.id!==sessionId||header.isSeeded||header.parentSession||header.origin||inheritedEventCount!==0)return
  pumps.add(a)
  void a.whenIdle().then(()=>{
   if(state.isClosed()||state.isReplacing()||ctx.agents.get(a.id)!==a||a.status!=='idle'||a.inbox.nextTurn.length||a.inbox.nextStep.length)return
   const next=ctx.agents.turnBoundaryOf(a.session).lastTurn+1
   if(!db.readTx(tx=>eligibleLegacyFollowup(tx,sessionId,next)))return
   // Take the exact turn under a write lock and recheck the selected policy,
   // authority, revisions and same-session material against peer commits.
   const bound=db.writeTx(tx=>{
    const queued=eligibleLegacyFollowup(tx,sessionId,next)
    if(!queued)return false
    tx.prepare("INSERT INTO task_turns VALUES(?,?,?,?,'bound',NULL)").run(sessionId,next,queued.taskId,queued.controlRevision)
    if(queued.materials.length)tx.prepare('INSERT INTO rsi_turn_inputs VALUES(?,?,?,?,?,?)')
     .run(sessionId,next,queued.taskId,'[]',JSON.stringify(queued.materials),Date.now())
    return true
   })
   if(!bound)return
   a.followup(createUserMessage({content:[{type:'text',text:'继续已绑定的事项。'}],source:{kind:'cluskit-followup-wake'}}))
  }).catch(error=>{ctx.logger.warn('Cluskit legacy followup remains queued',error)}).finally(()=>pumps.delete(a))
 }
 return {wakeLegacyFollowup,clear:()=>pumps.clear()}
}
