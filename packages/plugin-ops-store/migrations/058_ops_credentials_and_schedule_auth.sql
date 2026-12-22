-- Patch 3 Phase 2.1: Independent local encrypted credential vault,
-- 4-level ledger credential bindings (NEVER storing secrets in ops_assets),
-- dual-mode scheduled task metadata, and mandate-based schedule authorization.

CREATE TABLE ops_credentials (
  cred_id           TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('inband_ssh', 'outband_bmc')),
  auth_type         TEXT NOT NULL CHECK (auth_type IN ('keyless', 'password', 'private_key')),
  username          TEXT NOT NULL,
  secret_ciphertext BLOB,                    -- AES-256-GCM (AAD: 'cred:' || cred_id); NULL for keyless / wiped on backup
  scope_json        TEXT NOT NULL,           -- Explicit scope binding to prevent cross-host credential leakage
  status            TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'auth_failed')),
  failure_count     INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_error_code   TEXT,
  last_verified_at  INTEGER,
  revision          INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE INDEX idx_ops_credentials_channel_status ON ops_credentials(channel, status);

CREATE TABLE ops_asset_credential_bindings (
  object_ref  TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  channel     TEXT NOT NULL CHECK (channel IN ('inband_ssh', 'outband_bmc')),
  cred_id     TEXT NOT NULL REFERENCES ops_credentials(cred_id) ON DELETE CASCADE,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (object_ref, channel)
);

CREATE INDEX idx_asset_cred_bindings_cred ON ops_asset_credential_bindings(cred_id);

CREATE TABLE scheduled_task_configs (
  schedule_id              TEXT PRIMARY KEY,
  source_id                TEXT,
  name                     TEXT NOT NULL,
  execution_mode           TEXT NOT NULL CHECK (execution_mode IN ('ai', 'deterministic')),
  template_kind            TEXT NOT NULL DEFAULT 'custom' CHECK (template_kind IN ('nhc', 'discovery', 'daily_report', 'custom')),
  prompt                   TEXT,
  mcp_connection_ids_json  TEXT NOT NULL DEFAULT '[]',
  tool_connection_id       TEXT,
  tool_name                TEXT,
  tool_args_json           TEXT NOT NULL DEFAULT '{}',
  frozen_tool_digest       TEXT,
  trigger_spec_json        TEXT NOT NULL,
  permission_mode          TEXT NOT NULL DEFAULT 'readonly' CHECK (permission_mode IN ('readonly', 'auto_execute')),
  allowed_write_tools_json TEXT NOT NULL DEFAULT '[]',
  auth_strategy            TEXT NOT NULL DEFAULT 'ledger_or_keyless' CHECK (auth_strategy IN ('ledger_or_keyless', 'specific_cred', 'runtime_prompt')),
  cred_id                  TEXT REFERENCES ops_credentials(cred_id) ON DELETE SET NULL,
  auth_failure_threshold   INTEGER NOT NULL DEFAULT 1 CHECK (auth_failure_threshold BETWEEN 1 AND 3),
  max_concurrency          INTEGER NOT NULL DEFAULT 16 CHECK (max_concurrency BETWEEN 1 AND 64),
  result_mapping_json      TEXT NOT NULL DEFAULT '{"strategy":"raw"}',
  enabled                  INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  paused_reason            TEXT,
  paused_detail            TEXT,
  skip_count               INTEGER NOT NULL DEFAULT 0 CHECK (skip_count >= 0),
  waiting_auth_since       INTEGER,
  last_run_at              INTEGER,
  last_run_status          TEXT,
  last_dry_run_ok          INTEGER NOT NULL DEFAULT 0 CHECK (last_dry_run_ok IN (0, 1)),
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL
);

CREATE INDEX idx_scheduled_task_configs_cred ON scheduled_task_configs(cred_id) WHERE cred_id IS NOT NULL;
CREATE INDEX idx_scheduled_task_configs_enabled ON scheduled_task_configs(enabled, execution_mode);

-- Relax assistant_schedule_authorized (from 032_assistant_schedules.sql):
-- Instead of hard-locking actionKinds = 0, authorize by explicit mandate permission mode:
--   1) readonly (empty actionKinds), OR
--   2) auto_execute with explicit non-empty allowedWriteTools whitelist.
DROP VIEW IF EXISTS assistant_schedule_context;
DROP VIEW IF EXISTS assistant_schedule_authorized;

CREATE VIEW assistant_schedule_authorized AS
 SELECT v.source_id,v.revision,v.subscription_id,v.subscription_revision,v.task_id
 FROM assistant_schedule_versions v
 JOIN assistant_schedule_heads h ON h.source_id=v.source_id AND h.revision=v.revision
 JOIN source_ports p ON p.source_id=v.source_id AND p.revision=v.source_revision AND p.generation=v.generation
 JOIN source_subscriptions s ON s.subscription_id=v.subscription_id AND s.revision=v.subscription_revision AND s.source_id=v.source_id
 JOIN runtime_state rt ON rt.singleton=1 AND rt.recovery_generation=v.generation AND rt.recovery_quarantine=0
 JOIN assistant_display_bindings b ON b.assistant_id=v.assistant_id AND b.revision=v.binding_revision
 JOIN mcp_session_authority a ON a.singleton=1 AND a.assistant_session_id=b.display_session_id
 JOIN assistant_task_owners o ON o.assistant_id=v.assistant_id AND o.task_id=v.task_id
 JOIN tasks t ON t.id=o.task_id
 JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
 JOIN work_mandates w ON w.mandate_id=v.mandate_id AND w.body_hash=v.mandate_hash AND w.task_id=t.id
 WHERE v.enabled=1 AND p.kind='schedule' AND p.mode='auto' AND p.enabled=1
 AND s.mode='context' AND s.enabled=1 AND s.task_id=t.id AND s.generation=v.generation
 AND t.control_intent='run' AND t.status='active'
 AND w.assistant_id=v.assistant_id AND w.generation=v.generation AND w.binding_revision=v.binding_revision
 AND w.contract_revision=c.revision AND w.contract_hash=c.content_digest AND w.issued_control=t.control_revision
 AND (
   json_array_length(w.scope_json,'$.actionKinds')=0
   OR (
     json_extract(w.scope_json,'$.schedulePermissionMode')='auto_execute'
     AND json_array_length(w.scope_json,'$.allowedWriteTools')>0
   )
 )
 AND NOT EXISTS(SELECT 1 FROM work_mandate_revocations r WHERE r.mandate_id=w.mandate_id)
 AND NOT EXISTS(SELECT 1 FROM work_mandates n WHERE n.task_id=t.id AND n.contract_revision=c.revision AND n.revision>w.revision);

CREATE VIEW assistant_schedule_context AS
 SELECT e.event_id,v.subscription_id,v.subscription_revision,v.task_id
 FROM assistant_schedule_authorized v
 JOIN assistant_schedule_occurrences x ON x.source_id=v.source_id AND x.revision=v.revision AND x.disposition='context'
 JOIN source_events e ON e.source_id=x.source_id AND e.external_event_id=x.event_key
 AND e.generation=x.generation AND e.source_revision=CAST(v.revision AS TEXT) AND e.occurred_at=x.scheduled_at_utc;
