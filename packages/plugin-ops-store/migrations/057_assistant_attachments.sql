-- Patch 3 §7.1: Tiered native attachment metadata (no binary blobs in SQLite),
-- remote MCP staging ledger, and 5-category file milestone trace table.

CREATE TABLE assistant_attachments (
  artifact_id          TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL,
  native_attachment_id TEXT NOT NULL,
  receipt_id           TEXT NOT NULL,
  filename             TEXT NOT NULL,
  extension            TEXT NOT NULL,
  mime_type            TEXT NOT NULL,
  kind                 TEXT NOT NULL CHECK (kind IN ('table', 'document', 'binary')),
  size_bytes           INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256               TEXT NOT NULL,
  task_id              TEXT,
  status               TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'parsed', 'staging', 'staged', 'output', 'archived', 'deleted')),
  role                 TEXT NOT NULL DEFAULT 'input' CHECK (role IN ('input', 'output')),
  summary_json         TEXT,
  created_at           INTEGER NOT NULL
);

CREATE INDEX idx_assistant_attachments_session ON assistant_attachments(session_id, created_at DESC);
CREATE INDEX idx_assistant_attachments_task ON assistant_attachments(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX idx_assistant_attachments_sha256 ON assistant_attachments(sha256);

CREATE TABLE mcp_staged_artifacts (
  stage_id        TEXT PRIMARY KEY,
  artifact_id     TEXT,
  connection_id   TEXT NOT NULL,
  task_id         TEXT,
  local_path      TEXT,
  filename        TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256          TEXT NOT NULL,
  remote_path     TEXT,
  staging_root    TEXT NOT NULL DEFAULT '/var/tmp/cluskit-staging',
  status          TEXT NOT NULL CHECK (status IN ('pending_confirm', 'staging', 'ready', 'dedup_hit', 'failed', 'cancelled', 'cleaned')),
  error_code      TEXT,
  error_detail    TEXT,
  ttl_expires_at  INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_mcp_staged_conn_sha ON mcp_staged_artifacts(connection_id, sha256);
CREATE INDEX idx_mcp_staged_task ON mcp_staged_artifacts(task_id) WHERE task_id IS NOT NULL;

-- Only persist the 5 milestone categories (never 200ms transfer progress frames).
CREATE TABLE assistant_file_milestones (
  milestone_id  TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL,
  task_id       TEXT,
  artifact_id   TEXT,
  stage_id      TEXT,
  module        TEXT NOT NULL CHECK (module IN ('file', 'parse', 'stage')),
  kind          TEXT NOT NULL CHECK (kind IN ('registered', 'parsed', 'authorized', 'staged', 'dedup_hit', 'failed', 'cancelled')),
  status        TEXT NOT NULL,
  summary       TEXT NOT NULL,
  metrics_json  TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX idx_file_milestones_session ON assistant_file_milestones(session_id, created_at DESC);
CREATE INDEX idx_file_milestones_task ON assistant_file_milestones(task_id, created_at DESC) WHERE task_id IS NOT NULL;
