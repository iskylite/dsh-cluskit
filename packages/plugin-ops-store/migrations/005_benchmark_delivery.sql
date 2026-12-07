-- Published revisions never alter an admitted run; default binding has its own monotonic epoch.
ALTER TABLE benchmark_profiles RENAME TO benchmark_profiles_v4;
CREATE TABLE benchmark_profiles (
  profile_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version > 0),
  name TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  spec_json TEXT NOT NULL, parser_version TEXT NOT NULL, published_at INTEGER NOT NULL,
  PRIMARY KEY(profile_id,version)
);
-- v4 allowed NULL TEXT PRIMARY KEY and nonpositive/mistyped versions. Preserve
-- these rows for inspection without giving them a v5 executable profile/version.
CREATE TABLE benchmark_unpublishable_v4_profiles AS SELECT * FROM benchmark_profiles_v4
 WHERE profile_id IS NULL OR typeof(version)<>'integer' OR version<=0;
INSERT INTO benchmark_profiles SELECT * FROM benchmark_profiles_v4
 WHERE profile_id IS NOT NULL AND typeof(version)='integer' AND version>0;
CREATE TABLE benchmark_profile_default (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  profile_id TEXT, version INTEGER, epoch INTEGER NOT NULL CHECK(epoch>0),
  CHECK((profile_id IS NULL)=(version IS NULL)), FOREIGN KEY(profile_id,version) REFERENCES benchmark_profiles(profile_id,version)
);
INSERT INTO benchmark_profile_default SELECT 1,
  CASE WHEN count(*)=1 THEN min(profile_id) END, CASE WHEN count(*)=1 THEN min(version) END,1
 FROM benchmark_profiles_v4 WHERE is_default=1 AND NOT EXISTS
 (SELECT 1 FROM benchmark_unpublishable_v4_profiles WHERE is_default=1);
DROP TABLE benchmark_profiles_v4;
CREATE TRIGGER benchmark_profiles_immutable BEFORE UPDATE ON benchmark_profiles
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_profile'); END;
CREATE TRIGGER benchmark_profiles_retained BEFORE DELETE ON benchmark_profiles
BEGIN SELECT RAISE(ABORT,'retained_benchmark_profile'); END;
CREATE TRIGGER benchmark_profiles_no_replace BEFORE INSERT ON benchmark_profiles
WHEN EXISTS(SELECT 1 FROM benchmark_profiles WHERE profile_id=NEW.profile_id AND version=NEW.version)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_profile'); END;
CREATE TABLE benchmark_commands (
  request_key TEXT PRIMARY KEY, command_kind TEXT NOT NULL,
  request_digest TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE benchmark_run_bindings (
  run_id TEXT PRIMARY KEY REFERENCES benchmark_runs(run_id),
  generation INTEGER NOT NULL, default_epoch INTEGER, admitted_digest TEXT NOT NULL,
  binding_json TEXT NOT NULL, admitted_at INTEGER NOT NULL
);
CREATE TRIGGER benchmark_admission_immutable BEFORE UPDATE ON benchmark_run_bindings
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_admission'); END;
CREATE TRIGGER benchmark_admission_retained BEFORE DELETE ON benchmark_run_bindings
BEGIN SELECT RAISE(ABORT,'retained_benchmark_admission'); END;
CREATE TRIGGER benchmark_admission_no_replace BEFORE INSERT ON benchmark_run_bindings
WHEN EXISTS(SELECT 1 FROM benchmark_run_bindings WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_admission'); END;
CREATE TABLE benchmark_plan_cells (
  cell_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES benchmark_run_bindings(run_id),
  step_id TEXT NOT NULL REFERENCES benchmark_steps(step_id),
  step_name TEXT NOT NULL, scope_kind TEXT NOT NULL CHECK(scope_kind IN ('node','group')),
  target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref), mandatory INTEGER NOT NULL CHECK(mandatory IN (0,1)),
  required_rule_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(step_id,target_ref)
);
CREATE INDEX idx_benchmark_plan_run ON benchmark_plan_cells(run_id,active,step_name,target_ref);
CREATE TRIGGER benchmark_baseline_immutable BEFORE UPDATE ON benchmark_coverage_baselines
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_baseline'); END;
CREATE TRIGGER benchmark_baseline_retained BEFORE DELETE ON benchmark_coverage_baselines
BEGIN SELECT RAISE(ABORT,'retained_benchmark_baseline'); END;
CREATE TRIGGER benchmark_baseline_no_replace BEFORE INSERT ON benchmark_coverage_baselines
WHEN EXISTS(SELECT 1 FROM benchmark_coverage_baselines WHERE task_id=NEW.task_id AND step_name=NEW.step_name AND target_ref=NEW.target_ref)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_baseline'); END;
CREATE TRIGGER benchmark_already_committed BEFORE UPDATE ON benchmark_steps
WHEN (OLD.operation_id IS NOT NULL OR EXISTS(SELECT 1 FROM ops_operations WHERE step_id=OLD.step_id AND kind='benchmark_run'))
 AND (OLD.step_id IS NOT NEW.step_id OR OLD.run_id IS NOT NEW.run_id OR OLD.step_name IS NOT NEW.step_name
   OR OLD.depends_on_json IS NOT NEW.depends_on_json OR OLD.params_json IS NOT NEW.params_json OR OLD.parser_version IS NOT NEW.parser_version
   OR OLD.mandatory IS NOT NEW.mandatory OR OLD.revision IS NOT NEW.revision
   OR (OLD.operation_id IS NOT NULL AND OLD.operation_id IS NOT NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'benchmark_step_committed'); END;
CREATE TRIGGER benchmark_cells_after_commit BEFORE UPDATE ON benchmark_plan_cells
WHEN EXISTS(SELECT 1 FROM benchmark_steps s WHERE s.step_id=OLD.step_id AND (s.operation_id IS NOT NULL OR s.status<>'queued'))
BEGIN SELECT RAISE(ABORT,'benchmark_step_committed'); END;
-- Only a receipt collected by the pinned benchmark adapter can be linked as
-- current validation evidence. Historical pre-M7 result rows are not backfilled.
CREATE TABLE benchmark_result_sources (
  result_id TEXT PRIMARY KEY REFERENCES benchmark_results(result_id),
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, provider_revision TEXT NOT NULL,
  remote_job_id TEXT NOT NULL, native_result_id TEXT NOT NULL,
  remote_fingerprint TEXT NOT NULL, original_sha256 TEXT, original_bytes BLOB,
  rule_binding_json TEXT NOT NULL CHECK(json_valid(rule_binding_json)),
  observed_at INTEGER NOT NULL,
  CHECK ((original_sha256 IS NULL AND original_bytes IS NULL) OR
   (length(original_sha256)=64 AND original_sha256 NOT GLOB '*[^0123456789abcdef]*'
    AND typeof(original_bytes)='blob' AND length(original_bytes) BETWEEN 1 AND 262144))
);
CREATE INDEX benchmark_results_by_step ON benchmark_results(step_id,object_ref,recorded_at);
CREATE TRIGGER benchmark_result_source_is_bound BEFORE INSERT ON benchmark_result_sources
WHEN NOT EXISTS (
 SELECT 1 FROM benchmark_results r
 JOIN benchmark_steps s ON r.step_id=s.step_id AND s.operation_id=r.operation_id
 JOIN ops_operations o ON o.operation_id=r.operation_id AND o.step_id=r.step_id AND o.kind='benchmark_run'
 JOIN ops_operation_bindings b ON b.operation_id=o.operation_id
 WHERE r.result_id=NEW.result_id AND o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key
 AND o.remote_job_id=NEW.remote_job_id AND b.provider_revision=NEW.provider_revision AND NEW.observed_at>=o.created_at
)
BEGIN SELECT RAISE(ABORT,'benchmark_result_origin_required'); END;
CREATE TRIGGER immutable_benchmark_result_source_update BEFORE UPDATE ON benchmark_result_sources
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_benchmark_result_source_delete BEFORE DELETE ON benchmark_result_sources
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_benchmark_result_source_replace BEFORE INSERT ON benchmark_result_sources
WHEN EXISTS (SELECT 1 FROM benchmark_result_sources WHERE result_id=NEW.result_id)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_attributed_benchmark_result BEFORE UPDATE ON benchmark_results
WHEN EXISTS (SELECT 1 FROM benchmark_result_sources WHERE result_id=OLD.result_id) AND
 (NEW.result_id IS NOT OLD.result_id OR NEW.step_id IS NOT OLD.step_id OR NEW.operation_id IS NOT OLD.operation_id OR
  NEW.object_ref IS NOT OLD.object_ref OR NEW.metrics_json IS NOT OLD.metrics_json OR NEW.evidence_uri IS NOT OLD.evidence_uri OR
  NEW.parser_version IS NOT OLD.parser_version OR NEW.recorded_at IS NOT OLD.recorded_at OR
  OLD.applicability<>'current' AND NEW.applicability='current')
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result'); END;
-- Independent NHC authority, owner-approved per source/revision/schema. Never an assistant grant.
CREATE TABLE nhc_source_binding (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 tool_digest TEXT NOT NULL CHECK(length(tool_digest)=64),
 generation INTEGER NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), updated_at INTEGER NOT NULL
);
CREATE TABLE nhc_source_actions (
 request_key TEXT PRIMARY KEY, action_digest TEXT NOT NULL, receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json))
);
CREATE TABLE nhc_checks (
 check_id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 generation INTEGER NOT NULL, binding_revision INTEGER NOT NULL, connection_id TEXT NOT NULL,
 connection_revision INTEGER NOT NULL, tool_digest TEXT NOT NULL,
 scope_digest TEXT NOT NULL, addresses_json TEXT NOT NULL CHECK(json_valid(addresses_json)), requested_at INTEGER NOT NULL, request_digest TEXT NOT NULL,
 evidence_id TEXT UNIQUE REFERENCES nhc_evidences(evidence_id)
);
CREATE TRIGGER immutable_nhc_check BEFORE UPDATE ON nhc_checks
WHEN OLD.check_id IS NOT NEW.check_id OR OLD.request_key IS NOT NEW.request_key OR OLD.target_ref IS NOT NEW.target_ref
 OR OLD.generation IS NOT NEW.generation OR OLD.binding_revision IS NOT NEW.binding_revision
 OR OLD.connection_id IS NOT NEW.connection_id OR OLD.connection_revision IS NOT NEW.connection_revision OR OLD.tool_digest IS NOT NEW.tool_digest
 OR OLD.scope_digest IS NOT NEW.scope_digest OR OLD.addresses_json IS NOT NEW.addresses_json OR OLD.requested_at IS NOT NEW.requested_at
 OR OLD.request_digest IS NOT NEW.request_digest OR OLD.evidence_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TRIGGER immutable_settled_nhc_check_insert BEFORE INSERT ON nhc_checks
WHEN EXISTS(SELECT 1 FROM nhc_checks WHERE check_id=NEW.check_id OR request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TRIGGER retain_nhc_check BEFORE DELETE ON nhc_checks
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TABLE nhc_evidence_bindings (
 evidence_id TEXT PRIMARY KEY REFERENCES nhc_evidences(evidence_id),
 check_id TEXT NOT NULL UNIQUE REFERENCES nhc_checks(check_id),
 generation INTEGER NOT NULL, scope_digest TEXT NOT NULL, wire_digest TEXT NOT NULL
);
CREATE TRIGGER immutable_nhc_evidence BEFORE UPDATE ON nhc_evidences
WHEN EXISTS(SELECT 1 FROM nhc_evidence_bindings WHERE evidence_id=OLD.evidence_id)
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TRIGGER immutable_nhc_evidence_binding BEFORE UPDATE ON nhc_evidence_bindings
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TRIGGER retain_nhc_evidence_binding BEFORE DELETE ON nhc_evidence_bindings
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TABLE pod_acceptance_bases (
 acceptance_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES pod_deliveries(delivery_id),
 revision INTEGER NOT NULL, generation INTEGER NOT NULL, coverage_digest TEXT NOT NULL,
 target_digest TEXT NOT NULL, valid_until INTEGER NOT NULL, accepted_at INTEGER NOT NULL,
 basis_json TEXT NOT NULL CHECK(json_valid(basis_json)), UNIQUE(delivery_id,revision)
);
CREATE TABLE pod_delivery_actions (
 request_key TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES pod_deliveries(delivery_id),
 kind TEXT NOT NULL CHECK(kind IN ('accept','activate')), action_digest TEXT NOT NULL,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_pod_delivery_task_scope ON pod_deliveries(pod_ref,task_id);
CREATE TABLE pod_delivery_invalidations (
 invalidation_id TEXT PRIMARY KEY, target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 cause TEXT NOT NULL CHECK(cause IN ('hardware_changed','topology_changed','configuration_changed')),
 observed_at INTEGER NOT NULL
);
CREATE INDEX idx_pod_delivery_invalidation_target ON pod_delivery_invalidations(target_ref,observed_at);
CREATE TRIGGER immutable_pod_acceptance_basis BEFORE UPDATE ON pod_acceptance_bases
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
CREATE TRIGGER retain_pod_acceptance_basis BEFORE DELETE ON pod_acceptance_bases
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
CREATE TRIGGER immutable_pod_acceptance_basis_insert BEFORE INSERT ON pod_acceptance_bases
WHEN EXISTS(SELECT 1 FROM pod_acceptance_bases WHERE acceptance_id=NEW.acceptance_id OR (delivery_id=NEW.delivery_id AND revision=NEW.revision))
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
-- Five-stage incidents. Pre-v5 incidents have no signed maintenance basis and may
-- be read as history; migration cannot fabricate old assertions or close receipts.
CREATE INDEX idx_incident_active_target ON incidents(target_ref) WHERE status<>'closed';

CREATE TABLE incident_qualification (
  incident_id TEXT PRIMARY KEY REFERENCES incidents(incident_id),
  previous_state TEXT CHECK (previous_state IN ('pending_review','pending_debug','debugging','pending_delivery','in_service','maintenance')),
  original_operation_id TEXT REFERENCES ops_operations(operation_id),
  maintained_at INTEGER, replaced_at INTEGER, closed_at INTEGER,
  confirmed_hypothesis_id TEXT REFERENCES incident_hypotheses(hypothesis_id),
  recheck_attempt_id TEXT
);
CREATE TABLE incident_observation_links (
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  observation_id TEXT NOT NULL REFERENCES discovery_observations(observation_id),
  PRIMARY KEY (incident_id,observation_id)
);
CREATE TABLE incident_commands (
  request_key TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  action TEXT NOT NULL CHECK (action IN ('create','hypothesis','observe','maintain','replace','recheck','close')),
  input_digest TEXT NOT NULL CHECK(length(input_digest)=64),
  revision INTEGER NOT NULL CHECK(revision>0),
  generation INTEGER NOT NULL CHECK(generation>0),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  saved_at INTEGER NOT NULL
);
CREATE TABLE incident_rechecks (
  attempt_id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  request_key TEXT NOT NULL UNIQUE REFERENCES incident_commands(request_key),
  revision INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  asset_revision INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>started_at),
  settled_at INTEGER,
  outcome TEXT NOT NULL CHECK(outcome IN ('running','healthy','unknown','unhealthy','superseded')),
  evidence_id TEXT UNIQUE REFERENCES nhc_evidences(evidence_id),
  CHECK ((outcome='running' AND settled_at IS NULL) OR (outcome<>'running' AND settled_at IS NOT NULL)),
  CHECK(outcome<>'healthy' OR evidence_id IS NOT NULL)
);
CREATE UNIQUE INDEX idx_incident_recheck_running ON incident_rechecks(incident_id) WHERE outcome='running';
CREATE TRIGGER incident_starts_observing
BEFORE INSERT ON incidents
WHEN NEW.current_step<>1 OR NEW.status<>'open' OR NEW.nhc_evidence_id IS NOT NULL
  OR NEW.parts_replaced<>0 OR NEW.revision<>1
  OR EXISTS(SELECT 1 FROM incidents WHERE incident_id=NEW.incident_id)
  OR EXISTS(SELECT 1 FROM incidents a JOIN incident_qualification q USING(incident_id) WHERE a.target_ref=NEW.target_ref AND a.status<>'closed')
BEGIN SELECT RAISE(ABORT,'incident_must_start_observing'); END;
CREATE TRIGGER qualified_incident_unique_target
BEFORE INSERT ON incident_qualification
WHEN NOT EXISTS(SELECT 1 FROM incidents WHERE incident_id=NEW.incident_id AND current_step=1 AND status='open')
 OR EXISTS(SELECT 1 FROM incident_qualification q JOIN incidents a USING(incident_id)
   JOIN incidents b ON b.incident_id=NEW.incident_id WHERE a.target_ref=b.target_ref AND a.status<>'closed')
BEGIN SELECT RAISE(ABORT,'incident_target_already_qualified'); END;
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
      AND m.tool_name='nhc' AND m.session_id='@independent-nhc'
    JOIN runtime_state s ON s.singleton=1
    WHERE q.incident_id=NEW.incident_id AND r.incident_id=NEW.incident_id AND n.evidence_id=NEW.nhc_evidence_id
      AND r.outcome='healthy' AND n.health='healthy' AND n.target_ref=NEW.target_ref
      AND r.generation=s.recovery_generation AND s.recovery_quarantine=0
      AND n.checked_at>=r.started_at AND n.checked_at<=NEW.updated_at AND n.expires_at>NEW.updated_at
      AND (NEW.status<>'closed' OR EXISTS(SELECT 1 FROM incident_commands c
        WHERE c.incident_id=NEW.incident_id AND c.action='close' AND c.revision=NEW.revision AND c.generation=s.recovery_generation))
  ))
BEGIN SELECT RAISE(ABORT,'invalid_incident_transition'); END;
CREATE TRIGGER immutable_incident_command BEFORE UPDATE ON incident_commands
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER retained_incident_command BEFORE DELETE ON incident_commands
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER unique_incident_command BEFORE INSERT ON incident_commands
WHEN EXISTS(SELECT 1 FROM incident_commands WHERE request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER immutable_incident_recheck BEFORE UPDATE ON incident_rechecks
WHEN OLD.outcome<>'running' OR NEW.outcome='running' OR OLD.attempt_id IS NOT NEW.attempt_id
 OR OLD.incident_id IS NOT NEW.incident_id OR OLD.request_key IS NOT NEW.request_key
 OR OLD.revision IS NOT NEW.revision OR OLD.generation IS NOT NEW.generation
 OR OLD.asset_revision IS NOT NEW.asset_revision OR OLD.started_at IS NOT NEW.started_at OR OLD.expires_at IS NOT NEW.expires_at
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER retained_incident_recheck BEFORE DELETE ON incident_rechecks
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER unique_incident_recheck BEFORE INSERT ON incident_rechecks
WHEN NEW.outcome<>'running' OR NEW.evidence_id IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM incident_commands c JOIN runtime_state s ON s.singleton=1
  WHERE c.incident_id=NEW.incident_id AND c.action='recheck' AND c.request_key=NEW.request_key
    AND c.revision=NEW.revision AND c.generation=NEW.generation AND c.generation=s.recovery_generation AND s.recovery_quarantine=0)
 OR EXISTS(SELECT 1 FROM incident_rechecks WHERE attempt_id=NEW.attempt_id OR request_key=NEW.request_key
  OR (incident_id=NEW.incident_id AND outcome='running'))
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER retained_qualified_incident BEFORE DELETE ON incidents
WHEN EXISTS(SELECT 1 FROM incident_qualification WHERE incident_id=OLD.incident_id)
BEGIN SELECT RAISE(ABORT,'qualified_incident_retained'); END;
-- Durable timing/diagnostic state only: this queue has no send credential.
-- The one-time dispatch right continues to be owned only by M6's committed claim.
CREATE TABLE benchmark_progress_queue (
 step_id TEXT NOT NULL REFERENCES benchmark_steps(step_id), work_kind TEXT NOT NULL CHECK(work_kind IN ('dispatch','evidence')),
 revision INTEGER NOT NULL, attempts INTEGER NOT NULL, due_at INTEGER NOT NULL, outcome TEXT NOT NULL,
 PRIMARY KEY(step_id,work_kind)
);
