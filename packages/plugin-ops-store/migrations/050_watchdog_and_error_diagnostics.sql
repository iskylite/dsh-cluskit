-- Expand 5-role model routing policy (Watchdog & Error Analyst) and persist runtime diagnostics/watchdog events.
ALTER TABLE model_routing_policies ADD COLUMN watchdog_enabled INTEGER NOT NULL DEFAULT 1 CHECK (watchdog_enabled IN (0, 1));
ALTER TABLE model_routing_policies ADD COLUMN watchdog_model_ref TEXT;
ALTER TABLE model_routing_policies ADD COLUMN watchdog_silent_sec INTEGER NOT NULL DEFAULT 90 CHECK (watchdog_silent_sec >= 15 AND watchdog_silent_sec <= 3600);
ALTER TABLE model_routing_policies ADD COLUMN watchdog_action TEXT NOT NULL DEFAULT 'alert_and_abort' CHECK (watchdog_action IN ('alert_only', 'alert_and_abort'));
ALTER TABLE model_routing_policies ADD COLUMN error_analyst_enabled INTEGER NOT NULL DEFAULT 1 CHECK (error_analyst_enabled IN (0, 1));
ALTER TABLE model_routing_policies ADD COLUMN error_analyst_model_ref TEXT;

ALTER TABLE model_routing_policy_revisions ADD COLUMN watchdog_enabled INTEGER NOT NULL DEFAULT 1 CHECK (watchdog_enabled IN (0, 1));
ALTER TABLE model_routing_policy_revisions ADD COLUMN watchdog_model_ref TEXT;
ALTER TABLE model_routing_policy_revisions ADD COLUMN watchdog_silent_sec INTEGER NOT NULL DEFAULT 90 CHECK (watchdog_silent_sec >= 15 AND watchdog_silent_sec <= 3600);
ALTER TABLE model_routing_policy_revisions ADD COLUMN watchdog_action TEXT NOT NULL DEFAULT 'alert_and_abort' CHECK (watchdog_action IN ('alert_only', 'alert_and_abort'));
ALTER TABLE model_routing_policy_revisions ADD COLUMN error_analyst_enabled INTEGER NOT NULL DEFAULT 1 CHECK (error_analyst_enabled IN (0, 1));
ALTER TABLE model_routing_policy_revisions ADD COLUMN error_analyst_model_ref TEXT;

CREATE TABLE task_run_diagnostics (
  diagnostic_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES task_runs(run_id) ON DELETE SET NULL,
  exit_reason TEXT NOT NULL,
  summary TEXT NOT NULL,
  likely_cause TEXT NOT NULL,
  evidence_items_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_items_json)),
  suggested_action TEXT NOT NULL DEFAULT '',
  generated_by TEXT NOT NULL CHECK (generated_by IN ('host_native', 'error_analyst', 'watchdog')),
  model_ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_task_run_diagnostics_task ON task_run_diagnostics(task_id, created_at DESC);

CREATE TABLE watchdog_events (
  event_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES task_runs(run_id) ON DELETE SET NULL,
  session_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('stalled', 'repetitive_loop', 'long_job_heartbeat_ok')),
  action_taken TEXT NOT NULL CHECK (action_taken IN ('alert_only', 'aborted', 'acknowledged', 'exempted')),
  silent_sec INTEGER,
  repeat_count INTEGER,
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence_json)),
  verdict_reason TEXT NOT NULL,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_watchdog_events_task ON watchdog_events(task_id, created_at DESC);
