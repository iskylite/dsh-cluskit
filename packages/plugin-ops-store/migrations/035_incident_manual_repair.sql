-- A human work order is a domain wait, never a synthetic remote job or
-- Worker Run. Its reservation survives process loss, timeouts and restore.
CREATE TABLE incident_repair_requests (
 request_key TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
 task_id TEXT NOT NULL REFERENCES tasks(id), target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 physical_key TEXT NOT NULL, ticket_ref TEXT NOT NULL, generation INTEGER NOT NULL,
 input_digest TEXT NOT NULL, plan_json TEXT NOT NULL CHECK(json_valid(plan_json)), created_at INTEGER NOT NULL
);
CREATE INDEX repair_incident ON incident_repair_requests(incident_id);
CREATE TABLE incident_repair_claims (
 request_key TEXT PRIMARY KEY REFERENCES incident_repair_requests(request_key), claimed_at INTEGER NOT NULL
);
CREATE TABLE incident_repair_samples (
 request_key TEXT PRIMARY KEY REFERENCES incident_repair_claims(request_key),
 outcome TEXT NOT NULL CHECK(outcome IN ('drained','not_drained','withdrawn','unknown')),
 evidence_json TEXT CHECK(json_valid(evidence_json)), settled_at INTEGER NOT NULL,
 CHECK(outcome NOT IN ('drained','not_drained') OR evidence_json IS NOT NULL)
);
CREATE TABLE incident_manual_waits (
 wait_id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE REFERENCES incident_repair_samples(request_key),
 hold_id TEXT NOT NULL UNIQUE REFERENCES physical_holds(hold_id), opened_at INTEGER NOT NULL
);
CREATE TABLE incident_repair_reports (
 report_key TEXT PRIMARY KEY, wait_id TEXT NOT NULL REFERENCES incident_manual_waits(wait_id),
 incident_revision INTEGER NOT NULL, input_digest TEXT NOT NULL, replaced INTEGER NOT NULL CHECK(replaced IN (0,1)),
 reported_at INTEGER NOT NULL, UNIQUE(wait_id,incident_revision)
);
CREATE TABLE incident_repair_releases (
 wait_id TEXT PRIMARY KEY REFERENCES incident_manual_waits(wait_id),
 report_key TEXT NOT NULL UNIQUE REFERENCES incident_repair_reports(report_key),
 attempt_id TEXT NOT NULL UNIQUE REFERENCES incident_rechecks(attempt_id), verified_at INTEGER NOT NULL
);
CREATE TRIGGER repair_wait_admission BEFORE INSERT ON incident_manual_waits
WHEN NOT EXISTS(
 SELECT 1 FROM incident_repair_requests r JOIN incident_repair_samples s USING(request_key)
 JOIN runtime_state g ON g.singleton=1 AND g.recovery_quarantine=0 AND g.recovery_generation=r.generation
 JOIN incidents i ON i.incident_id=r.incident_id AND i.task_id=r.task_id AND i.target_ref=r.target_ref
 JOIN ops_assets a ON a.object_ref=i.target_ref AND a.physical_key=r.physical_key AND a.lifecycle_state='maintenance'
 JOIN physical_holds h ON h.hold_id=NEW.hold_id AND h.holder_ref=NEW.wait_id AND h.holder_kind='maintenance'
  AND h.physical_key=r.physical_key AND h.object_ref=r.target_ref AND h.generation=r.generation AND h.released_at IS NULL
 WHERE r.request_key=NEW.request_key AND i.current_step=3 AND s.outcome='drained' AND s.settled_at=NEW.opened_at
  AND json_type(s.evidence_json,'$.drained')='true' AND json_type(s.evidence_json,'$.serving')='false'
  AND json_extract(s.evidence_json,'$.physicalKey')=r.physical_key AND json_extract(s.evidence_json,'$.objectRef')=r.target_ref
)
BEGIN SELECT RAISE(ABORT,'incident_drain_required'); END;
CREATE TRIGGER repair_release_proof BEFORE INSERT ON incident_repair_releases
WHEN NOT EXISTS(
 SELECT 1 FROM incident_manual_waits w JOIN incident_repair_requests r USING(request_key)
 JOIN incident_repair_reports p ON p.wait_id=w.wait_id AND p.report_key=NEW.report_key
 JOIN runtime_state g ON g.singleton=1 AND g.recovery_quarantine=0 AND g.recovery_generation=r.generation
 JOIN incidents i ON i.incident_id=r.incident_id AND i.task_id=r.task_id AND i.target_ref=r.target_ref
 JOIN incident_qualification q ON q.incident_id=i.incident_id AND q.recheck_attempt_id=NEW.attempt_id
 JOIN incident_rechecks a ON a.attempt_id=NEW.attempt_id AND a.incident_id=i.incident_id AND a.generation=r.generation
 JOIN nhc_evidences e ON e.evidence_id=a.evidence_id AND e.target_ref=i.target_ref
 JOIN nhc_checks n ON n.request_key=a.request_key AND n.evidence_id=e.evidence_id AND n.generation=r.generation
 JOIN ops_assets x ON x.object_ref=r.target_ref AND x.physical_key=r.physical_key AND x.lifecycle_state='maintenance'
 WHERE w.wait_id=NEW.wait_id AND a.request_key='repair-check:'||p.report_key
  AND a.outcome='healthy' AND e.health='healthy' AND a.started_at>p.reported_at AND e.checked_at>=a.started_at
  AND e.expires_at>NEW.verified_at AND a.settled_at=NEW.verified_at AND i.current_step=5 AND i.nhc_evidence_id=e.evidence_id
)
BEGIN SELECT RAISE(ABORT,'incident_independent_recheck_required'); END;
CREATE TRIGGER repair_hold_release BEFORE UPDATE ON physical_holds
WHEN EXISTS(SELECT 1 FROM incident_manual_waits WHERE hold_id=OLD.hold_id)
 AND (NEW.hold_id IS NOT OLD.hold_id OR NEW.physical_key IS NOT OLD.physical_key OR NEW.object_ref IS NOT OLD.object_ref
 OR NEW.holder_kind IS NOT OLD.holder_kind OR NEW.holder_ref IS NOT OLD.holder_ref OR NEW.generation IS NOT OLD.generation
 OR NEW.acquired_at IS NOT OLD.acquired_at OR OLD.released_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM incident_repair_releases x JOIN incident_manual_waits w USING(wait_id)
    WHERE w.hold_id=OLD.hold_id AND x.verified_at=NEW.released_at))
BEGIN SELECT RAISE(ABORT,'incident_repair_hold_unverified'); END;
CREATE TRIGGER repair_hold_no_delete BEFORE DELETE ON physical_holds
WHEN EXISTS(SELECT 1 FROM incident_manual_waits WHERE hold_id=OLD.hold_id)
BEGIN SELECT RAISE(ABORT,'incident_repair_hold_retained'); END;
CREATE TRIGGER repair_hold_no_replace BEFORE INSERT ON physical_holds
WHEN EXISTS(SELECT 1 FROM incident_manual_waits w JOIN physical_holds h USING(hold_id)
 WHERE h.hold_id=NEW.hold_id OR (h.physical_key=NEW.physical_key AND h.released_at IS NULL))
BEGIN SELECT RAISE(ABORT,'incident_repair_hold_conflict'); END;
CREATE TRIGGER repair_requests_update BEFORE UPDATE ON incident_repair_requests
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_requests_delete BEFORE DELETE ON incident_repair_requests
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_requests_insert BEFORE INSERT ON incident_repair_requests WHEN EXISTS(SELECT 1 FROM incident_repair_requests WHERE request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_claims_update BEFORE UPDATE ON incident_repair_claims
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_claims_delete BEFORE DELETE ON incident_repair_claims
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_claims_insert BEFORE INSERT ON incident_repair_claims WHEN EXISTS(SELECT 1 FROM incident_repair_claims WHERE request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_samples_update BEFORE UPDATE ON incident_repair_samples
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_samples_delete BEFORE DELETE ON incident_repair_samples
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_samples_insert BEFORE INSERT ON incident_repair_samples WHEN EXISTS(SELECT 1 FROM incident_repair_samples WHERE request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_waits_update BEFORE UPDATE ON incident_manual_waits
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_waits_delete BEFORE DELETE ON incident_manual_waits
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_waits_insert BEFORE INSERT ON incident_manual_waits WHEN EXISTS(SELECT 1 FROM incident_manual_waits WHERE wait_id=NEW.wait_id OR request_key=NEW.request_key OR hold_id=NEW.hold_id)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_reports_update BEFORE UPDATE ON incident_repair_reports
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_reports_delete BEFORE DELETE ON incident_repair_reports
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_reports_insert BEFORE INSERT ON incident_repair_reports WHEN EXISTS(SELECT 1 FROM incident_repair_reports WHERE report_key=NEW.report_key OR wait_id=NEW.wait_id AND incident_revision=NEW.incident_revision)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_releases_update BEFORE UPDATE ON incident_repair_releases
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_releases_delete BEFORE DELETE ON incident_repair_releases
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
CREATE TRIGGER repair_releases_insert BEFORE INSERT ON incident_repair_releases WHEN EXISTS(SELECT 1 FROM incident_repair_releases WHERE wait_id=NEW.wait_id OR report_key=NEW.report_key OR attempt_id=NEW.attempt_id)
BEGIN SELECT RAISE(ABORT,'immutable_incident_repair_evidence'); END;
