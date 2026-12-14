-- Local-only assistant message feedback (upvote / downvote / correction) for RSI material collection.
-- Never leaves the host or calls external cloud feedback services.
CREATE TABLE rsi_message_feedback (
  feedback_id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  projection_id TEXT,
  task_id TEXT,
  rating TEXT NOT NULL CHECK (rating IN ('up', 'down', 'correction')),
  note TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL DEFAULT '',
  candidate_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(assistant_id, message_id)
);
CREATE INDEX idx_rsi_message_feedback_assistant ON rsi_message_feedback(assistant_id, updated_at DESC);
