-- This change reserves a typed, draft-only receipt. It does not infer a
-- retrospective from an existing incident, approval or successful operation.
-- Preserve storage identity, including sparse rowids, and do not reserialize
-- old sources, signed proposals or pending corrections.
PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE rsi33_saved AS SELECT rowid AS old_rowid,* FROM experience_candidates;
DROP TABLE experience_candidates;
CREATE TABLE experience_candidates (
  candidate_id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('accepted_task', 'user_correction', 'incident_recovery_review')),
  counter_artifact_id TEXT,
  summary TEXT NOT NULL,
  draft_skill_md TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'evaluated', 'promoted', 'rejected')),
  created_at INTEGER NOT NULL,
  CHECK(source_kind<>'incident_recovery_review' OR (
    candidate_id IS NOT NULL AND length(candidate_id)>0 AND task_id IS NOT NULL AND counter_artifact_id IS NULL
    AND status IN ('pending','rejected') AND typeof(draft_skill_md)='text'
    AND length(CAST(draft_skill_md AS BLOB))<=32768 AND (status='rejected' OR draft_skill_md<>'')
  ))
);
INSERT INTO experience_candidates(rowid,candidate_id,task_id,source_kind,counter_artifact_id,summary,draft_skill_md,status,created_at)
 SELECT * FROM rsi33_saved;
CREATE TEMP TABLE rsi33_guard(ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO rsi33_guard SELECT
 (SELECT count(*) FROM rsi33_saved)=(SELECT count(*) FROM experience_candidates)
 AND NOT EXISTS(SELECT * FROM rsi33_saved EXCEPT SELECT rowid,* FROM experience_candidates)
 AND NOT EXISTS(SELECT rowid,* FROM experience_candidates EXCEPT SELECT * FROM rsi33_saved);
DROP TABLE rsi33_guard;
DROP TABLE rsi33_saved;

-- Guard rowid and logical ids on both INSERT and UPDATE OR REPLACE.
-- SQLite's implicit REPLACE deletion need not run DELETE triggers.
CREATE TRIGGER rsi33_candidate_insert BEFORE INSERT ON experience_candidates
WHEN EXISTS(SELECT 1 FROM experience_candidates e WHERE (e.candidate_id=NEW.candidate_id OR e.rowid=NEW.rowid)
   AND (e.source_kind='incident_recovery_review' OR NEW.source_kind='incident_recovery_review'))
 OR (NEW.source_kind='incident_recovery_review' AND (
   NOT EXISTS(SELECT 1 FROM tasks WHERE id=NEW.task_id AND task_kind='incident')
   OR EXISTS(SELECT 1 FROM skill_proposals WHERE candidate_id=NEW.candidate_id)
   OR EXISTS(SELECT 1 FROM rsi_candidate_sources WHERE candidate_id=NEW.candidate_id)))
BEGIN SELECT RAISE(ABORT,'invalid_incident_review_origin'); END;
CREATE TRIGGER rsi33_candidate_update BEFORE UPDATE ON experience_candidates
WHEN OLD.source_kind IS NOT NEW.source_kind
 OR EXISTS(SELECT 1 FROM experience_candidates e WHERE (e.candidate_id=NEW.candidate_id OR e.rowid=NEW.rowid)
   AND e.rowid<>OLD.rowid AND e.source_kind='incident_recovery_review')
 OR (OLD.source_kind='incident_recovery_review' AND (
   NEW.rowid IS NOT OLD.rowid OR NEW.candidate_id IS NOT OLD.candidate_id OR NEW.task_id IS NOT OLD.task_id
   OR NEW.counter_artifact_id IS NOT OLD.counter_artifact_id OR NEW.summary IS NOT OLD.summary
   OR NEW.draft_skill_md IS NOT OLD.draft_skill_md OR NEW.created_at IS NOT OLD.created_at
   OR OLD.status<>'pending' OR NEW.status<>'rejected'))
BEGIN SELECT RAISE(ABORT,'immutable_incident_review_origin'); END;
CREATE TRIGGER rsi33_candidate_delete BEFORE DELETE ON experience_candidates
WHEN OLD.source_kind='incident_recovery_review'
BEGIN SELECT RAISE(ABORT,'retained_incident_review'); END;

-- 006 already rejects UPDATE. Check the exact compact v1 receipt, not just a
-- first json_extract match: no duplicate keys, free-form notes or caller text.
-- The key identifies the close event, not the mutable contents of a draft.
CREATE TRIGGER rsi33_source_insert BEFORE INSERT ON rsi_candidate_sources
WHEN EXISTS(SELECT 1 FROM rsi_candidate_sources s JOIN experience_candidates e USING(candidate_id)
   WHERE (s.candidate_id=NEW.candidate_id OR s.source_key=NEW.source_key OR s.rowid=NEW.rowid)
   AND (e.source_kind='incident_recovery_review' OR EXISTS(SELECT 1 FROM experience_candidates n
        WHERE n.candidate_id=NEW.candidate_id AND n.source_kind='incident_recovery_review')))
 OR NOT EXISTS(SELECT 1 FROM experience_candidates e WHERE e.candidate_id=NEW.candidate_id AND (
  (e.source_kind<>'incident_recovery_review' AND NEW.source_key NOT GLOB 'incident-recovery:*'
   AND json_extract(NEW.source_json,'$.kind') IS NOT 'incident_recovery_review')
  OR (e.source_kind='incident_recovery_review' AND typeof(NEW.source_key)='text'
   AND NEW.source_key GLOB 'incident-recovery:*' AND length(NEW.source_key)=82 AND length(CAST(NEW.source_key AS BLOB))=82
   AND substr(NEW.source_key,19) NOT GLOB '*[^0-9a-f]*'
   AND json_type(NEW.source_json,'$.generation')='integer'
   AND json_extract(NEW.source_json,'$.generation') BETWEEN 1 AND 9007199254740991
   AND (e.status='rejected' OR EXISTS(SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0
        AND recovery_generation=json_extract(NEW.source_json,'$.generation')))
   AND json_type(NEW.source_json,'$.sourceSha256')='text'
   AND length(CAST(json_extract(NEW.source_json,'$.sourceSha256') AS BLOB))=64
   AND length(json_extract(NEW.source_json,'$.sourceSha256'))=64
   AND json_extract(NEW.source_json,'$.sourceSha256') NOT GLOB '*[^0-9a-f]*'
   AND NEW.source_json=json_object('kind','incident_recovery_review','version',1,'scope','node',
       'generation',json_extract(NEW.source_json,'$.generation'),'sourceSha256',json_extract(NEW.source_json,'$.sourceSha256')))
 ))
BEGIN SELECT RAISE(ABORT,'invalid_incident_review_receipt'); END;
CREATE TRIGGER rsi33_source_delete BEFORE DELETE ON rsi_candidate_sources
WHEN EXISTS(SELECT 1 FROM experience_candidates WHERE candidate_id=OLD.candidate_id AND source_kind='incident_recovery_review')
BEGIN SELECT RAISE(ABORT,'retained_incident_review_receipt'); END;

-- No incident proposal, evaluation or signing path in this migration.
CREATE TRIGGER rsi33_review_no_proposal BEFORE INSERT ON skill_proposals
WHEN EXISTS(SELECT 1 FROM experience_candidates WHERE candidate_id=NEW.candidate_id AND source_kind='incident_recovery_review')
BEGIN SELECT RAISE(ABORT,'incident_review_draft_only'); END;

-- New close events have no mutable status, rowid or unbounded text.
-- An old close is never promoted by this migration. A later daemon can
-- locate the original close by its digest, but must still re-prove it.
CREATE TABLE incident_recovery_review_events(
 event_key TEXT PRIMARY KEY CHECK(length(event_key)=64 AND event_key NOT GLOB '*[^0-9a-f]*'),
 kind TEXT NOT NULL CHECK(kind='incident_recovery_review'),
 version INTEGER NOT NULL CHECK(version=1),
 close_digest TEXT NOT NULL UNIQUE CHECK(length(close_digest)=64 AND close_digest NOT GLOB '*[^0-9a-f]*'),
 generation INTEGER NOT NULL CHECK(generation>0), binding_revision INTEGER NOT NULL CHECK(binding_revision>0),
 assistant_sha256 TEXT NOT NULL, physical_key_sha256 TEXT NOT NULL,
 asset_revision INTEGER NOT NULL CHECK(asset_revision>0),
 contract_revision INTEGER NOT NULL CHECK(contract_revision>0), contract_sha256 TEXT NOT NULL,
 control_revision INTEGER NOT NULL CHECK(control_revision>0),
 source_sha256 TEXT NOT NULL, trigger_sha256 TEXT NOT NULL, created_at INTEGER NOT NULL,
 CHECK(length(assistant_sha256)=64 AND length(physical_key_sha256)=64 AND length(contract_sha256)=64
  AND length(source_sha256)=64 AND length(trigger_sha256)=64
  AND (assistant_sha256||physical_key_sha256||contract_sha256||source_sha256||trigger_sha256) NOT GLOB '*[^0-9a-f]*'
  AND length(CAST(event_key||close_digest||assistant_sha256||physical_key_sha256||contract_sha256||source_sha256||trigger_sha256 AS BLOB))=448)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER rsi33_event_insert BEFORE INSERT ON incident_recovery_review_events
WHEN EXISTS(SELECT 1 FROM incident_recovery_review_events WHERE event_key=NEW.event_key OR close_digest=NEW.close_digest)
 OR NOT EXISTS(
  SELECT 1 FROM incident_commands c JOIN incidents i USING(incident_id)
  JOIN runtime_state r ON r.singleton=1
  JOIN tasks t ON t.id=i.task_id AND t.task_kind='incident'
  JOIN assistant_task_owners a ON a.task_id=t.id
  JOIN assistant_display_bindings b ON b.assistant_id=a.assistant_id AND b.display_session_id=t.session_id
  JOIN ops_assets o ON o.object_ref=i.target_ref AND o.kind='node' AND o.lifecycle_state='in_service'
  WHERE c.action='close' AND c.input_digest=NEW.close_digest AND c.saved_at=NEW.created_at
    AND c.revision=i.revision AND i.status='closed' AND i.current_step=5
    AND json_extract(c.detail_json,'$.lifecycle')='in_service'
    AND c.generation=NEW.generation AND r.recovery_generation=c.generation AND r.recovery_quarantine=0
    AND b.revision=NEW.binding_revision AND t.control_revision=NEW.control_revision
    AND t.current_contract_revision=NEW.contract_revision AND o.revision=NEW.asset_revision)
BEGIN SELECT RAISE(ABORT,'immutable_incident_review_event'); END;
CREATE TRIGGER rsi33_event_update BEFORE UPDATE ON incident_recovery_review_events
BEGIN SELECT RAISE(ABORT,'immutable_incident_review_event'); END;
CREATE TRIGGER rsi33_event_delete BEFORE DELETE ON incident_recovery_review_events
BEGIN SELECT RAISE(ABORT,'immutable_incident_review_event'); END;
-- 005 already protects a close by request_key, UPDATE and DELETE. Also
-- preserve the underlying row and digest for this event when replacing by rowid.
CREATE TRIGGER rsi33_close_retained BEFORE INSERT ON incident_commands
WHEN EXISTS(SELECT 1 FROM incident_recovery_review_events e
 WHERE e.close_digest=NEW.input_digest OR e.close_digest=(SELECT input_digest FROM incident_commands WHERE rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,'immutable_incident_review_event'); END;
