import type {Context} from '@deepseek-ai/cordis'
import {assertAssistantDisplayIn,assertTaskAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {readAcceptedOriginal} from './accepted-original.ts'

type Selection={sessionId:string;taskId:string;acceptanceId:string;bindingRevision:number;generation:number;sha256:string}&(
 {kind:'artifact';publicationId:string;artifactId:string}|{kind:'report';reportId:string;runId:string})
function deny():never{throw Error('accepted_original_unavailable')}

// Internal to the service. No external request keys, paths or client-provided principal.
export function readReceiptOriginal(ctx:Pick<Context,'invocation'>,store:Pick<OpsStore,'readTx'>,q:Selection){
 return verifiedReceipt(ctx,store,q).bytes
}
// Internal to workspace staging. Never send authority keys back to UI.
export function verifiedReceipt(ctx:Pick<Context,'invocation'>,store:Pick<OpsStore,'readTx'>,q:Selection){
 const invocation=ctx.invocation
 if(invocation?.peer.principal.kind!=='owner')return deny()
 if(!q||q.kind!=='artifact'&&q.kind!=='report'||!Number.isSafeInteger(q.generation)||q.generation<1||
   !Number.isSafeInteger(q.bindingRevision)||q.bindingRevision<1)return deny()
 const ids=q.kind==='artifact'?['artifactId','publicationId']:['reportId','runId']
 const keys=['sessionId','taskId','acceptanceId','bindingRevision','generation','sha256','kind',...ids]
 if(![Object.prototype,null].includes(Object.getPrototypeOf(q))||Object.keys(q).length!==keys.length||
   !keys.every(k=>Object.hasOwn(q,k))||!Object.entries(q).every(([k,v])=>k==='generation'||k==='bindingRevision'||
    typeof v==='string'&&v.length>0&&v.length<=250&&v.trim()===v)||!/^[a-f0-9]{64}$/u.test(q.sha256))return deny()
 return store.readTx(d=>{
  if(assertAssistantDisplayIn(d,q.sessionId).revision!==q.bindingRevision)return deny()
  const task=assertTaskAssistantIn(d,q.sessionId,q.taskId)
  const contractRevision=Number(task.current_contract_revision)
  const a=d.prepare(`SELECT c.content_digest FROM task_acceptances t
   JOIN task_revisions c ON c.task_id=t.task_id AND c.revision=t.task_revision
   JOIN runtime_state r ON r.singleton=1 AND r.recovery_generation=? AND r.recovery_quarantine=0
   WHERE t.id=? AND t.task_id=? AND t.task_revision=? AND t.decision='accepted'
     AND NOT EXISTS(SELECT 1 FROM task_acceptances n WHERE n.task_id=t.task_id AND n.rowid>t.rowid)`)
   .get(q.generation,q.acceptanceId,q.taskId,contractRevision)
  if(!a)return deny()
  const matches=q.kind==='artifact'?d.prepare(`SELECT w.request_key,b.size_bytes
   FROM rsi_acceptance_outputs o JOIN publications p ON p.id=o.publication_id
   JOIN artifacts b ON b.artifact_id=p.artifact_id AND b.task_id=p.task_id
   JOIN rsi_workspace_requests w ON w.action='accept' AND w.state='applied' AND w.object_id=o.acceptance_id AND w.generation=?
   WHERE o.acceptance_id=? AND p.task_id=? AND p.id=? AND p.artifact_id=? AND o.sha256=? LIMIT 2`)
   .all(q.generation,q.acceptanceId,q.taskId,q.publicationId,q.artifactId,q.sha256):
   q.kind==='report'?d.prepare(`SELECT w.request_key,length(CAST(z.body_json AS BLOB)) AS size_bytes
    FROM run_owner_actions w JOIN run_results z ON z.result_id=json_extract(w.receipt_json,'$.reportId')
    JOIN run_assignments s ON s.assignment_id=z.assignment_id
    WHERE w.kind='accept' AND json_extract(w.receipt_json,'$.taskId')=? AND s.task_id=? AND s.run_id=?
     AND z.result_id=? AND z.body_hash=? LIMIT 2`).all(q.taskId,q.taskId,q.runId,q.reportId,q.sha256):[]
  if(matches.length!==1)return deny()
  const {request_key,size_bytes}=matches[0]!
  // Use the same transaction, never a second snapshot or an independent connection.
  const bytes=readAcceptedOriginal({invocation,cluskitDb:{readTx:fn=>fn(d)}},
   {...q,contractRevision,contractSha256:String(a.content_digest),requestKey:String(request_key),sizeBytes:Number(size_bytes)})
  return {bytes,acceptKey:String(request_key),contractSha256:String(a.content_digest)}
 })
}
