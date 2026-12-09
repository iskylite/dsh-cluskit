-- Owner-confirmed selection is stored with its immutable transport revision and
-- schema digests. A mapping candidate cannot confer health or release a hold.
CREATE TABLE discovery_mcp_plans (
 plan_id TEXT PRIMARY KEY REFERENCES discovery_plans(id) ON DELETE CASCADE,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 tool_plan_json TEXT NOT NULL,
 review_state TEXT NOT NULL DEFAULT 'ready' CHECK(review_state IN ('ready','needs_review')),
 failure_count INTEGER NOT NULL DEFAULT 0 CHECK(failure_count>=0),
 review_reason TEXT
);
-- Native discovery keeps its original receipt/parser binding and shares the
-- same persisted health/notification lifecycle as external discovery.
CREATE TABLE discovery_native_review (
 plan_id TEXT PRIMARY KEY REFERENCES discovery_plans(id) ON DELETE CASCADE,
 failure_count INTEGER NOT NULL CHECK(failure_count>=0),
 review_state TEXT NOT NULL CHECK(review_state IN ('ready','needs_review')),
 review_reason TEXT
);
CREATE TABLE discovery_mcp_results (
 lease_id TEXT PRIMARY KEY REFERENCES discovery_scan_leases(lease_id) ON DELETE CASCADE,
 generation INTEGER NOT NULL,
 payload_json TEXT NOT NULL,
 payload_sha256 TEXT NOT NULL,
 pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1)),
 created_at INTEGER NOT NULL,
 mapped_at INTEGER
);
CREATE TABLE mcp_business_plan_drafts (
 draft_id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL,
 origin_call_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('discovery','nhc','benchmark')),
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id),
 connection_revision INTEGER NOT NULL,
 body_json TEXT NOT NULL,
 body_sha256 TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('awaiting_review','confirmed','cancelled')),
 created_at INTEGER NOT NULL,
 decided_at INTEGER,
 UNIQUE(session_id,origin_call_id)
);
CREATE TABLE mcp_business_notices (
 notice_id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 plan_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('mapping','needs_review')),
 reason TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 delivered_at INTEGER
);
ALTER TABLE nhc_source_binding ADD COLUMN tool_name TEXT NOT NULL DEFAULT 'nhc';
ALTER TABLE nhc_source_binding ADD COLUMN tool_plan_json TEXT;
ALTER TABLE nhc_checks ADD COLUMN tool_name TEXT NOT NULL DEFAULT 'nhc';
DROP TRIGGER immutable_nhc_check;
CREATE TRIGGER immutable_nhc_check BEFORE UPDATE ON nhc_checks
WHEN OLD.check_id IS NOT NEW.check_id OR OLD.request_key IS NOT NEW.request_key OR OLD.target_ref IS NOT NEW.target_ref
 OR OLD.generation IS NOT NEW.generation OR OLD.binding_revision IS NOT NEW.binding_revision
 OR OLD.connection_id IS NOT NEW.connection_id OR OLD.connection_revision IS NOT NEW.connection_revision OR OLD.tool_digest IS NOT NEW.tool_digest
 OR OLD.scope_digest IS NOT NEW.scope_digest OR OLD.addresses_json IS NOT NEW.addresses_json OR OLD.requested_at IS NOT NEW.requested_at
 OR OLD.tool_name IS NOT NEW.tool_name OR OLD.request_digest IS NOT NEW.request_digest OR OLD.evidence_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
DROP TRIGGER incident_advance_guard;
CREATE TRIGGER incident_advance_guard
BEFORE UPDATE ON incidents
WHEN NOT EXISTS(SELECT 1 FROM incident_qualification WHERE incident_id=OLD.incident_id)
  OR OLD.incident_id IS NOT NEW.incident_id OR OLD.task_id IS NOT NEW.task_id OR OLD.target_ref IS NOT NEW.target_ref
  OR OLD.created_at IS NOT NEW.created_at OR OLD.status='closed' OR OLD.parts_replaced>NEW.parts_replaced
  OR NEW.revision<>OLD.revision+1
  OR NOT (
    (OLD.current_step=1 AND NEW.current_step IN (1,2) AND NEW.status='open')
    OR (OLD.current_step=2 AND ((NEW.current_step=2 AND NEW.status='open') OR (NEW.current_step=3 AND NEW.status='maintenance')))
    OR (OLD.current_step=3 AND ((NEW.current_step=3 AND NEW.status='maintenance') OR (NEW.current_step=4 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=4 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=5 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='closed')))
    OR (OLD.current_step IN (4,5) AND NEW.current_step=3 AND NEW.status='maintenance' AND NEW.parts_replaced=1
     AND EXISTS(SELECT 1 FROM incident_commands c JOIN runtime_state s ON s.singleton=1
       WHERE c.incident_id=NEW.incident_id AND c.revision=NEW.revision AND c.action='replace'
         AND c.generation=s.recovery_generation AND s.recovery_quarantine=0))
  )
  OR (NEW.parts_replaced<>OLD.parts_replaced AND NEW.current_step<>3)
  OR (NEW.current_step<5 AND NEW.nhc_evidence_id IS NOT NULL)
  OR (NEW.current_step=5 AND NOT EXISTS(
    SELECT 1 FROM incident_qualification q JOIN incident_rechecks r ON r.attempt_id=q.recheck_attempt_id
    JOIN nhc_evidences n ON r.evidence_id=n.evidence_id
    JOIN nhc_evidence_bindings b ON b.evidence_id=n.evidence_id AND b.generation=r.generation AND b.wire_digest=n.evidence_sha256
    JOIN nhc_checks k ON k.check_id=b.check_id AND k.request_key=r.request_key AND k.generation=r.generation
      AND k.target_ref=n.target_ref AND k.evidence_id=n.evidence_id
    JOIN mcp_connection_calls m ON m.call_id=k.check_id AND m.call_id=n.evidence_call_id AND m.connection_id=k.connection_id
      AND m.connection_revision=k.connection_revision AND m.status='ok' AND m.outcome_unknown=0
      AND m.tool_name=k.tool_name AND m.session_id='@independent-nhc'
    JOIN runtime_state s ON s.singleton=1
    WHERE q.incident_id=NEW.incident_id AND r.incident_id=NEW.incident_id AND n.evidence_id=NEW.nhc_evidence_id
      AND r.outcome='healthy' AND n.health='healthy' AND n.target_ref=NEW.target_ref
      AND r.generation=s.recovery_generation AND s.recovery_quarantine=0
      AND n.checked_at>=r.started_at AND n.checked_at<=NEW.updated_at AND n.expires_at>NEW.updated_at
      AND (NEW.status<>'closed' OR EXISTS(SELECT 1 FROM incident_commands c
        WHERE c.incident_id=NEW.incident_id AND c.action='close' AND c.revision=NEW.revision AND c.generation=s.recovery_generation))
  ))
BEGIN SELECT RAISE(ABORT,'invalid_incident_transition'); END;
