import {createHash} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import {assertArtifactOriginIn,assertAssistantDisplayIn,assertTaskAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'

type Actor={invocation:Context['invocation'];cluskitDb:Pick<OpsStore,'readTx'>}
type Ref={sessionId:string;taskId:string;bindingRevision:number;generation:number;contractRevision:number;contractSha256:string;
 acceptanceId:string;requestKey:string;sha256:string;sizeBytes:number}&(
 {kind:'artifact';artifactId:string;publicationId:string}|{kind:'report';reportId:string;runId:string})
const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
function deny():never{throw Error('accepted_original_unavailable')}

// Internal only. Trust the calling service's invocation, never the input.
// No file path, original transport or attachment resolver is consulted.
export function readAcceptedOriginal(ctx:Actor,q:Ref):Buffer{
 if(ctx.invocation?.peer.principal.kind!=='owner'||!Number.isSafeInteger(q.sizeBytes)||q.sizeBytes<1||
    q.sizeBytes>10*1024*1024||!/^[0-9a-f]{64}$/u.test(q.sha256))return deny()
 return ctx.cluskitDb.readTx(d=>{
  const owner=assertAssistantDisplayIn(d,q.sessionId),task=assertTaskAssistantIn(d,q.sessionId,q.taskId)
  if(owner.revision!==q.bindingRevision||task.session_id!==q.sessionId||task.current_contract_revision!==q.contractRevision||
    task.status!=='completed'||task.control_intent!=='run')return deny()
  const acceptance=d.prepare(`SELECT a.verified_output_sha256 AS proof,a.note,c.contract_json
    FROM task_acceptances a JOIN task_revisions c ON c.task_id=a.task_id AND c.revision=a.task_revision
    JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0 AND s.recovery_generation=?
    WHERE a.id=? AND a.task_id=? AND a.task_revision=? AND a.decision='accepted' AND c.content_digest=?
      AND NOT EXISTS(SELECT 1 FROM task_acceptances n WHERE n.task_id=a.task_id AND n.rowid>a.rowid)
      AND NOT EXISTS(SELECT 1 FROM publications p WHERE p.task_id=a.task_id AND p.status IN ('pending','unknown','dispatched'))`)
   .get(q.generation,q.acceptanceId,q.taskId,q.contractRevision,q.contractSha256)
  if(!acceptance||hash(String(acceptance.contract_json))!==q.contractSha256)return deny()
  let bytes:unknown
  if(q.kind==='artifact'){
   if('reportId' in q||'runId' in q)return deny()
   try{assertArtifactOriginIn(d,q.artifactId)}catch{return deny()}
   const outputs=d.prepare(`SELECT publication_id AS publicationId,target_rel_path AS path,sha256
    FROM rsi_acceptance_outputs WHERE acceptance_id=? LIMIT 33`).all(q.acceptanceId)
   if(!outputs.length||outputs.length>32)return deny()
   const proof=outputs.map(r=>({publicationId:String(r.publicationId),path:String(r.path),sha256:String(r.sha256)}))
    .sort((a,b)=>a.publicationId.localeCompare(b.publicationId))
   if((proof.length===1?proof[0]!.sha256:hash(JSON.stringify(proof)))!==acceptance.proof)return deny()
   const signed=hash(JSON.stringify([q.sessionId,q.taskId,task.revision,proof.map(v=>v.publicationId).sort(),acceptance.note]))
   const target=d.prepare(`SELECT p.target_rel_path,p.updated_at,a.filename,st.input_digest AS stage_digest,pv.input_digest AS preview_digest
    FROM publications p
    JOIN rsi_publication_bindings b ON b.publication_id=p.id AND b.artifact_id=p.artifact_id
    JOIN rsi_acceptance_outputs x ON x.publication_id=p.id AND x.target_rel_path=p.target_rel_path AND x.sha256=p.target_sha256
    JOIN rsi_workspace_requests w ON w.object_id=x.acceptance_id AND w.action='accept' AND w.state='applied' AND w.generation=b.generation
    JOIN artifacts a ON a.artifact_id=b.artifact_id AND a.task_id=p.task_id AND a.task_revision=b.contract_revision
      AND a.session_id=b.session_id AND a.sha256=p.target_sha256
    JOIN rsi_workspace_requests st ON st.object_id=b.artifact_id AND st.action='artifact' AND st.state='applied' AND st.generation=b.generation
    JOIN rsi_workspace_requests pv ON pv.object_id=p.id AND pv.action='preview' AND pv.state='applied' AND pv.generation=b.generation
    JOIN ops_operations o ON o.operation_id='publication:'||p.id AND o.task_id=p.task_id AND o.request_key=p.id
      AND o.generation=b.generation AND o.params_digest=b.preview_digest AND o.effect_state='completed' AND o.provider_id='rsi:local-workspace'
    WHERE p.id=? AND p.artifact_id=? AND p.task_id=? AND p.target_sha256=? AND p.status='applied'
     AND b.session_id=? AND b.generation=? AND b.contract_revision=? AND b.control_revision=? AND b.stage_identity IS NOT NULL
     AND x.acceptance_id=? AND w.request_key=? AND w.input_digest=? AND p.task_revision=?`).get(q.publicationId,q.artifactId,q.taskId,q.sha256,q.sessionId,
      q.generation,q.contractRevision,task.control_revision!,q.acceptanceId,q.requestKey,signed,task.revision!)
   if(!target||typeof target.filename!=='string'||typeof target.target_rel_path!=='string'||!target.target_rel_path.startsWith('outputs/'))return deny()
   const base=[q.sessionId,q.taskId,task.revision]
   if(target.stage_digest!==hash(JSON.stringify([...base,target.filename.split('/'),q.sha256]))||
      target.preview_digest!==hash(JSON.stringify([...base,q.artifactId,target.target_rel_path.split('/').slice(1)])))return deny()
   const canon=(v:unknown)=>String(v).normalize('NFC').toLocaleLowerCase('en-US')
   const later=d.prepare("SELECT target_rel_path FROM publications WHERE task_id=? AND status='applied' AND id<>? AND updated_at>=? LIMIT 1025")
    .all(q.taskId,q.publicationId,target.updated_at!)
   if(later.length>1024||later.some(r=>canon(r.target_rel_path)===canon(target.target_rel_path)))return deny()
   bytes=d.prepare(`SELECT content FROM artifacts WHERE artifact_id=? AND task_id=? AND session_id=? AND task_revision=?
    AND sha256=? AND size_bytes=? AND length(content)=size_bytes`).get(q.artifactId,q.taskId,q.sessionId,q.contractRevision,q.sha256,q.sizeBytes)?.content
  }else if(q.kind==='report'){
   if('publicationId' in q||'artifactId' in q||task.task_kind!=='general'||task.status_reason!=='accepted'||
      acceptance.note!=='runtime report '+q.reportId||acceptance.proof!==q.sha256)return deny()
   // TaskRuntime.accept hashes JSON in insertion order. Match only the UI
   // handler and the direct runtime form in assistant-workers-host.test.ts.
   const {sessionId,taskId,reportId,requestKey}=q
   const expectedRevision=task.revision,expectedControlRevision=task.control_revision
   const handler=hash(JSON.stringify({sessionId,taskId,expectedRevision,expectedControlRevision,reportId,requestKey}))
   const direct=hash(JSON.stringify({sessionId,taskId,reportId,expectedRevision,expectedControlRevision,requestKey}))
   if(!d.prepare(`SELECT 1 FROM run_owner_actions WHERE kind='accept' AND request_key=? AND payload_hash IN (?,?)
     AND json_extract(receipt_json,'$.taskId')=? AND json_extract(receipt_json,'$.reportId')=?
     AND json_extract(receipt_json,'$.state')='completed'
     AND NOT EXISTS(SELECT 1 FROM rsi_acceptance_outputs WHERE acceptance_id=?)`)
    .get(q.requestKey,handler,direct,q.taskId,q.reportId,q.acceptanceId))return deny()
   bytes=d.prepare(`SELECT CAST(z.body_json AS BLOB) AS content FROM run_results z
    JOIN run_assignments a ON a.assignment_id=z.assignment_id AND a.state='ended'
    JOIN task_runs r ON r.run_id=a.run_id AND r.task_id=a.task_id AND r.state='completed'
    WHERE z.result_id=? AND r.run_id=? AND r.task_id=? AND r.contract_revision=? AND r.contract_hash=? AND r.generation=?
      AND r.control_revision=? AND z.body_hash=? AND length(CAST(z.body_json AS BLOB))=?
      AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL
      AND NOT EXISTS(SELECT 1 FROM task_runs n WHERE n.task_id=r.task_id AND n.rowid>r.rowid)`)
    .get(q.reportId,q.runId,q.taskId,q.contractRevision,q.contractSha256,q.generation,task.control_revision!,q.sha256,q.sizeBytes)?.content
  }else return deny()
  if(!(bytes instanceof Uint8Array)||bytes.byteLength!==q.sizeBytes||hash(bytes)!==q.sha256)return deny()
  return Buffer.from(bytes)
 })
}
