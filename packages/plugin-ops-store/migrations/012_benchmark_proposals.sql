-- A confirmed proposal is a preview only. The signed owner card and benchmark
-- commands/runs remain the only authority for admission and dispatch.
CREATE TABLE benchmark_plan_previews (
 draft_id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL, origin_call_id TEXT NOT NULL, generation INTEGER NOT NULL,
 task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
 mcp_draft_id TEXT UNIQUE REFERENCES mcp_business_plan_drafts(draft_id),
 approved_body_sha256 TEXT CHECK((mcp_draft_id IS NULL AND approved_body_sha256 IS NULL) OR (mcp_draft_id IS NOT NULL AND approved_body_sha256 IS NOT NULL AND length(approved_body_sha256)=64)),
 input_json TEXT NOT NULL, snapshot_digest TEXT NOT NULL CHECK(length(snapshot_digest)=64),
 created_at INTEGER NOT NULL, presented_at INTEGER,
 UNIQUE(session_id,origin_call_id)
);
CREATE INDEX benchmark_preview_pending ON benchmark_plan_previews(session_id,generation,created_at) WHERE presented_at IS NULL;
CREATE TRIGGER immutable_benchmark_preview BEFORE UPDATE ON benchmark_plan_previews
WHEN OLD.draft_id IS NOT NEW.draft_id OR OLD.session_id IS NOT NEW.session_id OR OLD.origin_call_id IS NOT NEW.origin_call_id
 OR OLD.generation IS NOT NEW.generation OR OLD.task_id IS NOT NEW.task_id OR OLD.mcp_draft_id IS NOT NEW.mcp_draft_id
 OR OLD.approved_body_sha256 IS NOT NEW.approved_body_sha256 OR OLD.input_json IS NOT NEW.input_json OR OLD.snapshot_digest IS NOT NEW.snapshot_digest OR OLD.created_at IS NOT NEW.created_at
 OR OLD.presented_at IS NOT NULL OR NEW.presented_at IS NULL
BEGIN SELECT RAISE(ABORT,'immutable benchmark preview'); END;
CREATE TRIGGER immutable_benchmark_preview_no_delete BEFORE DELETE ON benchmark_plan_previews
BEGIN SELECT RAISE(ABORT,'immutable benchmark preview'); END;
CREATE TRIGGER immutable_benchmark_preview_no_replace BEFORE INSERT ON benchmark_plan_previews
WHEN EXISTS(SELECT 1 FROM benchmark_plan_previews p WHERE p.draft_id=NEW.draft_id OR p.task_id=NEW.task_id OR p.mcp_draft_id=NEW.mcp_draft_id OR
 (p.session_id=NEW.session_id AND p.origin_call_id=NEW.origin_call_id))
BEGIN SELECT RAISE(ABORT,'duplicate benchmark preview'); END;
