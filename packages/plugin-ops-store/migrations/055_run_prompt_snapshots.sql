CREATE TABLE IF NOT EXISTS run_prompt_snapshots (
  assignment_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  runtime_context TEXT NOT NULL DEFAULT '',
  user_prompt TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_prompt_snapshots_task ON run_prompt_snapshots(task_id, created_at DESC);
