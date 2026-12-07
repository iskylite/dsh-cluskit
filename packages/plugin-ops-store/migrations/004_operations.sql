-- No backfill for historical operations: a missing original binding is not evidence.
CREATE TABLE ops_operation_bindings (
  operation_id TEXT PRIMARY KEY REFERENCES ops_operations(operation_id),
  provider_revision TEXT NOT NULL CHECK (length(trim(provider_revision)) > 0),
  input_digest TEXT NOT NULL CHECK (length(trim(input_digest)) > 0),
  target_snapshot_json TEXT NOT NULL CHECK (json_valid(target_snapshot_json))
);
CREATE TRIGGER immutable_operation_binding BEFORE UPDATE ON ops_operation_bindings
BEGIN SELECT RAISE(ABORT,'immutable_operation_binding'); END;
CREATE TRIGGER retained_operation_binding BEFORE DELETE ON ops_operation_bindings
BEGIN SELECT RAISE(ABORT,'retained_operation_binding'); END;
CREATE TRIGGER immutable_operation_key BEFORE UPDATE ON ops_operations
WHEN OLD.provider_id IS NOT NEW.provider_id OR OLD.request_key IS NOT NEW.request_key
  OR OLD.operation_id IS NOT NEW.operation_id OR OLD.params_digest IS NOT NEW.params_digest
  OR OLD.generation IS NOT NEW.generation OR OLD.kind IS NOT NEW.kind
  OR (OLD.remote_job_id IS NOT NULL AND OLD.remote_job_id IS NOT NEW.remote_job_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;

-- Recovery is a new *observation*, never a second dispatch. The former
-- generation of an Operation/Wait remains immutable even after owner review.
CREATE TABLE ops_recovery_lookups (
  attempt_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES ops_operation_bindings(operation_id),
  original_generation INTEGER NOT NULL,
  reviewed_generation INTEGER NOT NULL CHECK (reviewed_generation > original_generation),
  wait_id TEXT NOT NULL REFERENCES ops_waits(wait_id), wait_version INTEGER NOT NULL,
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, remote_job_id TEXT,
  review_record TEXT NOT NULL, started_at INTEGER NOT NULL
);
CREATE TRIGGER immutable_recovery_lookup BEFORE UPDATE ON ops_recovery_lookups
BEGIN SELECT RAISE(ABORT,'immutable_recovery_lookup'); END;
CREATE TRIGGER retained_recovery_lookup BEFORE DELETE ON ops_recovery_lookups
BEGIN SELECT RAISE(ABORT,'retained_recovery_lookup'); END;
CREATE TRIGGER forbid_recovery_lookup_replacement BEFORE INSERT ON ops_recovery_lookups
WHEN EXISTS (SELECT 1 FROM ops_recovery_lookups WHERE attempt_id=NEW.attempt_id)
BEGIN SELECT RAISE(ABORT,'immutable_recovery_lookup'); END;
-- Persist independently of Wait closure. Late/stale observations remain available
-- without authorizing changes to today's workload or releasing hardware.
CREATE TABLE ops_effect_receipts (
  receipt_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, generation INTEGER NOT NULL,
  remote_job_id TEXT, remote_exit_generation TEXT, remote_execution_state TEXT,
  remote_exit_verified INTEGER NOT NULL CHECK (remote_exit_verified IN (0,1)),
  outcome TEXT NOT NULL, received_at INTEGER NOT NULL,
  recovery_attempt_id TEXT UNIQUE REFERENCES ops_recovery_lookups(attempt_id)
);
CREATE INDEX idx_ops_receipt_by_operation ON ops_effect_receipts(operation_id,received_at);
CREATE TRIGGER immutable_effect_receipt BEFORE UPDATE ON ops_effect_receipts
BEGIN SELECT RAISE(ABORT,'immutable_effect_receipt'); END;
CREATE TRIGGER retained_effect_receipt BEFORE DELETE ON ops_effect_receipts
BEGIN SELECT RAISE(ABORT,'retained_effect_receipt'); END;

CREATE TABLE ops_hold_members (
  hold_id TEXT PRIMARY KEY REFERENCES physical_holds(hold_id),
  operation_id TEXT NOT NULL REFERENCES ops_operation_bindings(operation_id),
  physical_key TEXT NOT NULL, object_ref TEXT NOT NULL,
  UNIQUE(operation_id,physical_key)
);
CREATE TRIGGER immutable_hold_member BEFORE UPDATE ON ops_hold_members
BEGIN SELECT RAISE(ABORT,'immutable_hold_member'); END;
CREATE TRIGGER retained_hold_member BEFORE DELETE ON ops_hold_members
BEGIN SELECT RAISE(ABORT,'retained_hold_member'); END;
CREATE TABLE ops_hold_releases (
  hold_id TEXT PRIMARY KEY REFERENCES ops_hold_members(hold_id),
  receipt_id TEXT NOT NULL REFERENCES ops_effect_receipts(receipt_id),
  released_at INTEGER NOT NULL
);
-- Even another plugin cannot mark a managed hold released using a local failure,
-- an acknowledgement of cancel, a different job, or evidence from before restore.
CREATE TRIGGER proved_hold_release BEFORE INSERT ON ops_hold_releases
WHEN NOT EXISTS (
  SELECT 1 FROM ops_effect_receipts r JOIN ops_operations o ON o.operation_id=r.operation_id
    JOIN ops_hold_members m ON m.operation_id=o.operation_id
    JOIN physical_holds h ON h.hold_id=m.hold_id
    JOIN runtime_state s ON s.singleton=1
  WHERE m.hold_id=NEW.hold_id AND r.receipt_id=NEW.receipt_id
    AND s.recovery_quarantine=0 AND r.generation=o.generation
    AND ((s.recovery_generation=o.generation AND r.recovery_attempt_id IS NULL) OR EXISTS (
      SELECT 1 FROM ops_recovery_lookups a JOIN ops_waits w ON w.wait_id=a.wait_id
      WHERE a.attempt_id=r.recovery_attempt_id AND a.operation_id=o.operation_id
      AND a.original_generation=o.generation AND a.reviewed_generation=s.recovery_generation
      AND a.review_record=s.quarantine_reason AND a.started_at<=r.received_at
      AND a.provider_id=o.provider_id AND a.request_key=o.request_key
      AND (a.remote_job_id IS NULL OR a.remote_job_id=r.remote_job_id)
      AND w.operation_id=o.operation_id AND w.version=a.wait_version AND w.closed_at IS NULL))
    AND h.holder_ref=m.operation_id AND h.generation=o.generation AND h.physical_key=m.physical_key AND h.object_ref=m.object_ref
    AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.remote_job_id=o.remote_job_id
    AND length(trim(r.remote_job_id))>0 AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED'
    AND length(r.remote_exit_generation)=32 AND r.remote_exit_generation NOT GLOB '*[^0123456789abcdef]*' AND length(CAST(r.remote_exit_generation AS BLOB))=32 AND h.released_at IS NULL
    AND ((r.outcome='completed' AND o.effect_state='completed') OR (r.outcome IN ('failed','cancelled') AND o.effect_state='failed'))
)
BEGIN SELECT RAISE(ABORT,'verified_exit_required'); END;
CREATE TRIGGER immutable_hold_release BEFORE UPDATE ON ops_hold_releases
BEGIN SELECT RAISE(ABORT,'immutable_hold_release'); END;
CREATE TRIGGER retained_hold_release BEFORE DELETE ON ops_hold_releases
BEGIN SELECT RAISE(ABORT,'retained_hold_release'); END;
CREATE TRIGGER guard_managed_hold BEFORE UPDATE ON physical_holds
WHEN EXISTS (SELECT 1 FROM ops_hold_members WHERE hold_id=OLD.hold_id)
 AND (NEW.physical_key IS NOT OLD.physical_key OR NEW.object_ref IS NOT OLD.object_ref OR NEW.hold_id IS NOT OLD.hold_id
  OR NEW.holder_ref IS NOT OLD.holder_ref OR NEW.holder_kind IS NOT OLD.holder_kind OR NEW.generation IS NOT OLD.generation
  OR NEW.acquired_at IS NOT OLD.acquired_at OR NOT EXISTS (
    SELECT 1 FROM ops_hold_releases WHERE hold_id=OLD.hold_id AND released_at=NEW.released_at))
BEGIN SELECT RAISE(ABORT,'verified_exit_required'); END;
CREATE TRIGGER forbid_ops_operation_bindings_replacement BEFORE INSERT ON ops_operation_bindings
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_ops_effect_receipts_replacement BEFORE INSERT ON ops_effect_receipts
WHEN EXISTS (SELECT 1 FROM ops_effect_receipts WHERE receipt_id=NEW.receipt_id OR recovery_attempt_id=NEW.recovery_attempt_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_ops_hold_releases_replacement BEFORE INSERT ON ops_hold_releases
WHEN EXISTS (SELECT 1 FROM ops_hold_releases WHERE hold_id=NEW.hold_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_managed_member_replacement BEFORE INSERT ON ops_hold_members
WHEN EXISTS (SELECT 1 FROM ops_hold_members WHERE hold_id=NEW.hold_id OR (operation_id=NEW.operation_id AND physical_key=NEW.physical_key))
BEGIN SELECT RAISE(ABORT,'immutable_hold_member'); END;
CREATE TRIGGER forbid_managed_hold_replacement BEFORE INSERT ON physical_holds
WHEN EXISTS (SELECT 1 FROM ops_hold_members m JOIN physical_holds h USING(hold_id)
  WHERE h.hold_id=NEW.hold_id OR (h.physical_key=NEW.physical_key AND h.released_at IS NULL AND NEW.released_at IS NULL))
BEGIN SELECT RAISE(ABORT,'managed_hold_conflict'); END;
CREATE TRIGGER forbid_managed_operation_replacement BEFORE INSERT ON ops_operations
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings b JOIN ops_operations o USING(operation_id)
  WHERE o.operation_id=NEW.operation_id OR (o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key))
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;
-- The participant set is mutable only during the initial admission transaction,
-- before the Wait is created. It cannot grow during an outstanding Lookup.
CREATE TRIGGER seal_hold_set_at_wait BEFORE INSERT ON ops_hold_members
WHEN NOT EXISTS (
 SELECT 1 FROM ops_operations o JOIN physical_holds h ON h.hold_id=NEW.hold_id
 JOIN runtime_state s ON s.singleton=1 WHERE o.operation_id=NEW.operation_id
 AND o.effect_state='prepared' AND o.generation=s.recovery_generation AND s.recovery_quarantine=0
 AND h.holder_ref=NEW.operation_id AND h.generation=o.generation AND h.released_at IS NULL
 AND h.physical_key=NEW.physical_key AND h.object_ref=NEW.object_ref
 AND NOT EXISTS (SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id)
)
BEGIN SELECT RAISE(ABORT,'sealed_hold_membership'); END;
CREATE TRIGGER immutable_managed_wait BEFORE UPDATE ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=OLD.operation_id)
 AND (OLD.wait_id IS NOT NEW.wait_id OR OLD.operation_id IS NOT NEW.operation_id
   OR OLD.kind IS NOT NEW.kind OR OLD.target_ref IS NOT NEW.target_ref OR NEW.version<=OLD.version
   OR OLD.closed_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'immutable_managed_wait'); END;
CREATE TRIGGER retained_managed_wait BEFORE DELETE ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=OLD.operation_id)
BEGIN SELECT RAISE(ABORT,'retained_managed_wait'); END;
CREATE TRIGGER forbid_wait_replacement BEFORE INSERT ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_waits w JOIN ops_operation_bindings b ON b.operation_id=w.operation_id WHERE w.wait_id=NEW.wait_id)
BEGIN SELECT RAISE(ABORT,'immutable_managed_wait'); END;
