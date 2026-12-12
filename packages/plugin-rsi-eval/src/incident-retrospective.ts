import {randomUUID} from 'node:crypto'
import {assertSkillBody} from './skill-contract.ts'
import {incidentPreviewEvidenceIn,type IncidentPreviewRef,assertPortableExperience,assertRuntimeOwner,reproveIncidentReviewIn,type RuntimeOwner,readIncidentReviewSourceIn,type OpsStore,type IncidentCloseRef} from '@cluskit/plugin-ops-store'
import {sha} from './skill-publish.ts'
export {reviewableClosure} from '@cluskit/plugin-ops-store'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
// No raw notes, ids, probe payloads, network addresses or device/model handles
// are available to this restricted renderer. This is NOT a signed candidate.
function reviewDraft(generation:number,sourceSha256:string,profileRevision:number){
  const body=[
    '待核实的单节点故障复盘（无操作授权）',
    '现象：恢复验证中业务探针失败，后续独立复核通过后关单；不能据此确定根因。',
    '范围：仅限已重新准入的单节点；核对物理身份、环境和服务配置版本 '+profileRevision+'，其他版本须重新核实。',
    '失败尝试：探针失败不能视为已恢复；未知的读取结果也不能计作成功。',
    '复核：检查原操作退出凭据、调度状态、健康探针和稳定窗；仅 NHC 好转或工单结束不足以证明恢复。',
    '转人工：证据缺失或再次失败时停止沿用结论，回滚需另行审批。原件摘要：'+sourceSha256,
  ].join('\n')
  assertSkillBody(body)
  assertPortableExperience(body)
  return {kind:'incident_recovery_review',scope:'node',generation,sourceSha256,body,bodySha256:sha(body)} as const
}

export function incidentRetrospectiveIn(db:Tx,ref:IncidentCloseRef,principalKind:unknown){
  const source=readIncidentReviewSourceIn(db,ref,principalKind)
  return source?reviewDraft(ref.expectedGeneration,source.sourceSha256,source.profileRevision):null
}

/** Rebuild only the permitted text. Raw notes, candidate identifiers, connection
 * data and mutable stored text are never returned. This is NOT health or approval. */
export function previewIncidentReviewIn(db:Tx,q:IncidentPreviewRef,principalKind:unknown,
  matchesConfigIn:(db:Tx,planId:string)=>boolean){
  const unavailable={state:'unavailable'} as const
  const proof=incidentPreviewEvidenceIn(db,q,principalKind)
  if(!proof)return unavailable
  const {eventKey,generation,sourceSha256,profileRevision}=proof
  const receipt=JSON.stringify({kind:'incident_recovery_review',version:1,scope:'node',generation,sourceSha256})
  const draft=reviewDraft(generation,sourceSha256,profileRevision)
  const [row,duplicate]=db.prepare(`SELECT c.candidate_id FROM experience_candidates c
    JOIN rsi_candidate_sources s ON s.candidate_id=c.candidate_id
    WHERE s.source_key=? AND s.source_json=? AND c.task_id=? AND c.source_kind='incident_recovery_review'
      AND c.counter_artifact_id IS NULL AND c.status='pending' AND c.summary='单节点故障复盘（仅草案）'
      AND c.draft_skill_md=? LIMIT 2`).all('incident-recovery:'+eventKey,receipt,proof.taskId,draft.body)
  if(!row||duplicate||matchesConfigIn(db,proof.planId)!==true)return unavailable
  const previewSha256=sha(JSON.stringify(['owner-incident-preview-v1',proof.triggerSha256,row.candidate_id,
    q.sessionId,q.taskId,q.incidentId,q.expectedRevision,q.expectedControlRevision,q.expectedGeneration,
    q.expectedBindingRevision,sourceSha256,profileRevision,draft.bodySha256]))
  if(q.expectedPreviewSha256!==undefined&&q.expectedPreviewSha256!==previewSha256)return unavailable
  return {state:'evidence_matches',scope:'node',profileRevision,sourceSha256,body:draft.body,
    bodySha256:draft.bodySha256,previewSha256} as const
}

/** One bounded turn under the original daemon lock. Neither a visible task,
 * an ordinary acceptance nor a caller-supplied principal can seed this path.
 * Consume even a stale event once as an empty rejection; never re-key it. */
export function consumeIncidentReviewsIn(db:Tx,owner:RuntimeOwner,now:()=>number):number{
  assertRuntimeOwner(owner)
  if(owner.role!=='daemon')throw Error('runtime_owner_required')
  const rows=db.prepare(`SELECT e.event_key,e.generation,e.source_sha256,t.id AS task_id
    FROM incident_recovery_review_events e JOIN incident_commands c ON c.input_digest=e.close_digest
      AND c.action='close' AND c.generation=e.generation AND c.saved_at=e.created_at
    JOIN incidents i ON i.incident_id=c.incident_id
    JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident'
    WHERE EXISTS(SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
    AND NOT EXISTS(SELECT 1 FROM rsi_candidate_sources s WHERE s.source_key='incident-recovery:'||e.event_key)
    ORDER BY e.created_at,e.event_key LIMIT 8`).all()
  let drafted=0
  for(const row of rows){
    const eventKey=String(row.event_key),key='incident-recovery:'+eventKey
    const generation=Number(row.generation),sourceSha256=String(row.source_sha256)
    const proof=reproveIncidentReviewIn(db,eventKey,owner)
    const draft=proof&&row.task_id===proof.taskId&&generation===proof.generation&&sourceSha256===proof.sourceSha256
      ?reviewDraft(generation,sourceSha256,proof.profileRevision):null
    const candidate=randomUUID()
    const receipt=JSON.stringify({kind:'incident_recovery_review',version:1,scope:'node',generation,sourceSha256})
    const createdAt=now()
    assertRuntimeOwner(owner)
    db.prepare(`INSERT INTO experience_candidates(candidate_id,task_id,source_kind,counter_artifact_id,summary,draft_skill_md,status,created_at)
      VALUES(?,?,'incident_recovery_review',NULL,?,?,?,?)`).run(candidate,row.task_id!,
      draft?'单节点故障复盘（仅草案）':'复盘凭据失效',draft?.body??'',draft?'pending':'rejected',createdAt)
    // No catch: failure of either write must roll back the entire turn.
    db.prepare('INSERT INTO rsi_candidate_sources(candidate_id,source_key,source_json) VALUES(?,?,?)').run(candidate,key,receipt)
    if(draft)drafted++
  }
  return drafted
}
