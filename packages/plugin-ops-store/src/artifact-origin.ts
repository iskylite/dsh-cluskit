import {createHash} from 'node:crypto'
import type {OpsDatabase,Sql} from './db.ts'

const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
const digest=(x:unknown)=>hash(JSON.stringify(x))
function deny():never{throw Error('workspace_artifact_origin_changed')}

type Origin={
 stageKey:string;filename:string;sessionId:string;taskId:string;taskRevision:number;controlRevision:number
 contractRevision:number;contractSha256:string;generation:number;bindingRevision:number
 runId:string;reportId:string;acceptanceId:string;acceptKey:string;sha256:string;sizeBytes:number
}
// Its namespace and digest distinguish an explicit report selection from
// byte-identical typed text, even when a receipt or mapping is missing.
export function reportArtifactId(o:Origin){
 return 'report:'+digest(['exact-report-v1',o.stageKey,o.filename,o.sessionId,o.taskId,o.taskRevision,o.controlRevision,
  o.contractRevision,o.contractSha256,o.generation,o.bindingRevision,o.runId,o.reportId,o.acceptanceId,o.acceptKey,o.sha256,o.sizeBytes])
}

// Historical proof must survive rebind, later signatures and recovery. It is
// not a new grant. Consumers also need the current owner, epoch and revisions.
export function assertArtifactOriginIn(d:Sql,id:string,live=true){
 if(!id.startsWith('report:'))return
 const a=d.prepare(`SELECT o.*,a.content,a.filename,w.input_digest,c.contract_json,ra.payload_hash
   FROM artifact_origins o JOIN artifacts a ON a.artifact_id=o.artifact_id AND a.task_id=o.task_id
    AND a.session_id=o.session_id AND a.task_revision=o.contract_rev AND a.sha256=o.sha AND a.size_bytes=o.size_bytes
   JOIN rsi_workspace_requests w ON w.request_key=o.stage_key AND w.object_id=o.artifact_id
    AND w.generation=o.generation AND w.state='applied' AND w.action='artifact'
   JOIN task_acceptances ac ON ac.id=o.acceptance_id AND ac.task_id=o.task_id AND ac.task_revision=o.contract_rev
    AND ac.verified_output_sha256=o.sha AND ac.note='runtime report '||o.report_id AND ac.decision='accepted'
   JOIN run_owner_actions ra ON ra.kind='accept' AND ra.request_key=o.accept_key
    AND json_extract(ra.receipt_json,'$.taskId')=o.task_id AND json_extract(ra.receipt_json,'$.reportId')=o.report_id
    AND json_extract(ra.receipt_json,'$.state')='completed'
   JOIN task_revisions c ON c.task_id=o.task_id AND c.revision=o.contract_rev AND c.content_digest=o.contract_hash
   JOIN task_runs r ON r.run_id=o.run_id AND r.task_id=o.task_id AND r.generation=o.generation
    AND r.contract_revision=o.contract_rev AND r.contract_hash=o.contract_hash AND r.control_revision=o.control_rev
    AND r.state='completed'
   JOIN run_assignments x ON x.run_id=r.run_id AND x.task_id=r.task_id AND x.state='ended'
   JOIN run_results y ON y.assignment_id=x.assignment_id AND y.result_id=o.report_id AND y.kind='ready'
    AND y.applied_at IS NOT NULL AND y.stale_reason IS NULL AND y.body_hash=o.sha AND CAST(y.body_json AS BLOB)=a.content
   WHERE o.artifact_id=? AND NOT EXISTS(SELECT 1 FROM rsi_workspace_requests other
    WHERE other.object_id=o.artifact_id AND other.request_key<>o.stage_key)`).get(id)
 if(!a||!(a.content instanceof Uint8Array)||hash(a.content)!==a.sha||hash(String(a.contract_json))!==a.contract_hash)return deny()
 const sessionId=String(a.session_id),taskId=String(a.task_id),reportId=String(a.report_id),requestKey=String(a.accept_key)
 const expectedRevision=Number(a.task_rev),expectedControlRevision=Number(a.control_rev),filename=String(a.filename)
 if(![digest({sessionId,taskId,reportId,expectedRevision,expectedControlRevision,requestKey}),
   digest({sessionId,taskId,expectedRevision,expectedControlRevision,reportId,requestKey})].includes(String(a.payload_hash))||
   a.input_digest!==digest([sessionId,taskId,expectedRevision,filename.split('/'),a.sha])||
   id!==reportArtifactId({sessionId,taskId,reportId,filename,stageKey:String(a.stage_key),taskRevision:expectedRevision,
    controlRevision:expectedControlRevision,contractRevision:Number(a.contract_rev),contractSha256:String(a.contract_hash),
    generation:Number(a.generation),bindingRevision:Number(a.binding_rev),runId:String(a.run_id),acceptanceId:String(a.acceptance_id),
    acceptKey:requestKey,sha256:String(a.sha),sizeBytes:Number(a.size_bytes)}))return deny()
 if(live&&!d.prepare(`SELECT 1 FROM artifact_origins o JOIN tasks t ON t.id=o.task_id AND t.session_id=o.session_id
  JOIN assistant_display_bindings b ON b.display_session_id=t.session_id AND b.revision=o.binding_rev
  JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0 AND s.recovery_generation=o.generation
  JOIN task_runs r ON r.run_id=o.run_id
  WHERE o.artifact_id=? AND t.revision=o.task_rev AND t.control_revision=o.control_rev AND t.current_contract_revision=o.contract_rev
   AND t.status='completed' AND t.control_intent='run' AND t.status_reason='accepted'
   AND NOT EXISTS(SELECT 1 FROM task_runs n WHERE n.task_id=t.id AND n.rowid>r.rowid)
   AND NOT EXISTS(SELECT 1 FROM task_acceptances n WHERE n.task_id=t.id AND n.id<>o.acceptance_id
    AND n.rowid>(SELECT rowid FROM task_acceptances WHERE id=o.acceptance_id)
    AND (n.decision<>'accepted' OR NOT EXISTS(SELECT 1 FROM rsi_acceptance_outputs x WHERE x.acceptance_id=n.id)))`).get(id))
    return deny()
}

export function validateArtifactOrigins(db:OpsDatabase){
 if(db.schemaVersion()<34)return
 db.readTx(d=>{
  // Keep the content check bounded to one artifact at a time.
  for(const row of d.prepare("SELECT artifact_id FROM artifacts WHERE artifact_id GLOB 'report:*'").all())
   assertArtifactOriginIn(d,String(row.artifact_id),false)
 })
}
