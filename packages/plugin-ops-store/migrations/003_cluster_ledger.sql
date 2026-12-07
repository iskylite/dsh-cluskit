-- Provider and binding stay attached to the original request, even if the plan or
-- its current connection is later changed/deleted. v1/v2 rows without a snapshot
-- remain unverified; never infer a new provider while importing history.
ALTER TABLE discovery_scan_leases ADD COLUMN provider_id TEXT;
ALTER TABLE discovery_scan_leases ADD COLUMN provider_revision INTEGER CHECK (provider_revision IS NULL OR provider_revision > 0);
ALTER TABLE discovery_scan_leases ADD COLUMN scheduled_at_utc INTEGER;
ALTER TABLE discovery_scan_leases ADD COLUMN submitted_at INTEGER;
ALTER TABLE discovery_scan_leases ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE discovery_scan_leases ADD COLUMN coverage REAL CHECK (coverage IS NULL OR (coverage >= 0 AND coverage <= 100));
ALTER TABLE discovery_scan_leases ADD COLUMN binding_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE discovery_plans ADD COLUMN cursor_at_utc INTEGER;
ALTER TABLE discovery_occurrences ADD COLUMN lease_id TEXT REFERENCES discovery_scan_leases(lease_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX idx_discovery_lease_occurrence
  ON discovery_scan_leases(plan_id, scheduled_at_utc) WHERE plan_id IS NOT NULL AND scheduled_at_utc IS NOT NULL;
CREATE UNIQUE INDEX idx_discovery_occurrence_lease
  ON discovery_occurrences(lease_id) WHERE lease_id IS NOT NULL;
CREATE INDEX idx_discovery_unsettled_lease
  ON discovery_scan_leases(lease_expires_at) WHERE settled_at IS NULL;

-- Compare with IS NOT so NULL cannot be used to erase an original binding.
-- An incomplete old record must be reconciled manually, never re-bound.
CREATE TRIGGER trg_discovery_lease_original_binding
BEFORE UPDATE ON discovery_scan_leases
WHEN OLD.request_key IS NOT NEW.request_key
  OR OLD.provider_id IS NOT NEW.provider_id
  OR OLD.provider_revision IS NOT NEW.provider_revision
  OR OLD.scheduled_at_utc IS NOT NEW.scheduled_at_utc
  OR OLD.binding_json IS NOT NEW.binding_json
  OR (OLD.remote_scan_id IS NOT NULL AND OLD.remote_scan_id IS NOT NEW.remote_scan_id)
  OR (OLD.submitted_at IS NOT NULL AND OLD.submitted_at IS NOT NEW.submitted_at)
  OR NEW.version < OLD.version
  OR NEW.generation < OLD.generation
BEGIN
  SELECT RAISE(ABORT, 'immutable_discovery_lease_binding');
END;

ALTER TABLE discovery_candidates ADD COLUMN admitted_asset_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE SET NULL;
CREATE INDEX idx_discovery_candidates_batch ON discovery_candidates(batch_id, status, candidate_id);
CREATE INDEX idx_discovery_observations_ref_time ON discovery_observations(object_ref, sampled_at DESC);

CREATE TABLE discovery_identity_batches (
  batch_id TEXT PRIMARY KEY,
  input_digest TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE TABLE asset_identity_commands (
  request_key TEXT PRIMARY KEY,
  command_kind TEXT NOT NULL CHECK(command_kind IN ('admit_batch', 'manual_register', 'defer_batch', 'review_unpaired_mac')),
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

ALTER TABLE asset_lifecycle_receipts ADD COLUMN request_digest TEXT;
ALTER TABLE asset_lifecycle_receipts ADD COLUMN result_json TEXT;

CREATE TABLE asset_disposition_evidence (
  evidence_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  generation INTEGER NOT NULL,
  asset_revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('retirement', 'retake')),
  note TEXT NOT NULL CHECK (length(trim(note)) > 0),
  recorded_at INTEGER NOT NULL
);
CREATE INDEX idx_asset_disposition_target ON asset_disposition_evidence(object_ref, generation, asset_revision);

ALTER TABLE runtime_state ADD COLUMN topology_revision INTEGER NOT NULL DEFAULT 1 CHECK (topology_revision > 0);
CREATE INDEX idx_asset_topology_child ON asset_topology_relations(child_ref, relation_category);
CREATE INDEX idx_asset_topology_parent ON asset_topology_relations(parent_ref, relation_category);

CREATE TABLE asset_drift_events (
  event_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  cause TEXT NOT NULL CHECK (cause IN ('hardware_changed', 'topology_changed')),
  evidence_ref TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_asset_drift_object_time ON asset_drift_events(object_ref, observed_at DESC);
