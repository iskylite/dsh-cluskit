-- Remove deterministic_only mode completely from model_routing_policies and
-- model_routing_policy_revisions. Any historical deterministic_only row is
-- converted to staged_routing (preserving its model refs and revision history).
CREATE TABLE model_routing_policies_v2 (
  policy_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('staged_routing', 'single_model')),
  router_model_ref TEXT,
  worker_model_ref TEXT,
  eval_model_ref TEXT,
  fallback_chain_json TEXT NOT NULL DEFAULT '[]',
  is_active_assistant INTEGER NOT NULL DEFAULT 0 CHECK (is_active_assistant IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  watchdog_enabled INTEGER NOT NULL DEFAULT 1 CHECK (watchdog_enabled IN (0, 1)),
  watchdog_model_ref TEXT,
  watchdog_silent_sec INTEGER NOT NULL DEFAULT 90 CHECK (watchdog_silent_sec >= 15 AND watchdog_silent_sec <= 3600),
  watchdog_action TEXT NOT NULL DEFAULT 'alert_and_abort' CHECK (watchdog_action IN ('alert_only', 'alert_and_abort')),
  error_analyst_enabled INTEGER NOT NULL DEFAULT 1 CHECK (error_analyst_enabled IN (0, 1)),
  error_analyst_model_ref TEXT
);
INSERT INTO model_routing_policies_v2(
  policy_id, display_name, mode, router_model_ref, worker_model_ref, eval_model_ref,
  fallback_chain_json, is_active_assistant, revision, updated_at,
  watchdog_enabled, watchdog_model_ref, watchdog_silent_sec, watchdog_action,
  error_analyst_enabled, error_analyst_model_ref
)
SELECT
  policy_id, display_name,
  CASE WHEN mode = 'deterministic_only' THEN 'staged_routing' ELSE mode END,
  router_model_ref, worker_model_ref, eval_model_ref,
  fallback_chain_json, is_active_assistant, revision, updated_at,
  watchdog_enabled, watchdog_model_ref, watchdog_silent_sec, watchdog_action,
  error_analyst_enabled, error_analyst_model_ref
FROM model_routing_policies;
DROP TABLE model_routing_policies;
ALTER TABLE model_routing_policies_v2 RENAME TO model_routing_policies;

CREATE TABLE model_routing_policy_revisions_v2 (
  revision INTEGER PRIMARY KEY CHECK (revision >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('staged_routing', 'single_model')),
  router_model_ref TEXT,
  worker_model_ref TEXT,
  eval_model_ref TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  watchdog_enabled INTEGER NOT NULL DEFAULT 1 CHECK (watchdog_enabled IN (0, 1)),
  watchdog_model_ref TEXT,
  watchdog_silent_sec INTEGER NOT NULL DEFAULT 90 CHECK (watchdog_silent_sec >= 15 AND watchdog_silent_sec <= 3600),
  watchdog_action TEXT NOT NULL DEFAULT 'alert_and_abort' CHECK (watchdog_action IN ('alert_only', 'alert_and_abort')),
  error_analyst_enabled INTEGER NOT NULL DEFAULT 1 CHECK (error_analyst_enabled IN (0, 1)),
  error_analyst_model_ref TEXT
);
INSERT INTO model_routing_policy_revisions_v2(
  revision, mode, router_model_ref, worker_model_ref, eval_model_ref, note, created_at,
  watchdog_enabled, watchdog_model_ref, watchdog_silent_sec, watchdog_action,
  error_analyst_enabled, error_analyst_model_ref
)
SELECT
  revision,
  CASE WHEN mode = 'deterministic_only' THEN 'staged_routing' ELSE mode END,
  router_model_ref, worker_model_ref, eval_model_ref, note, created_at,
  watchdog_enabled, watchdog_model_ref, watchdog_silent_sec, watchdog_action,
  error_analyst_enabled, error_analyst_model_ref
FROM model_routing_policy_revisions;
DROP TABLE model_routing_policy_revisions;
ALTER TABLE model_routing_policy_revisions_v2 RENAME TO model_routing_policy_revisions;
