-- Unified monotonic, immutable, human-readable task codes (T-0001, T-0002, ..., T-10000).
-- Stored in a companion table so existing `tasks` column layouts and historical
-- full-row migration snapshot tests remain untouched.

CREATE TABLE IF NOT EXISTS task_codes (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  seq_no INTEGER NOT NULL UNIQUE,
  task_code TEXT NOT NULL UNIQUE,
  assigned_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_code_counter (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_seq INTEGER NOT NULL DEFAULT 0
);

WITH ordered AS (
  SELECT id, created_at, ROW_NUMBER() OVER (ORDER BY created_at ASC, rowid ASC) AS seq
  FROM tasks
)
INSERT OR IGNORE INTO task_codes(task_id, seq_no, task_code, assigned_at)
SELECT id, seq, 'T-' || printf('%04d', seq), created_at FROM ordered;

INSERT OR IGNORE INTO task_code_counter(singleton, last_seq)
VALUES (1, COALESCE((SELECT MAX(seq_no) FROM task_codes), 0));

UPDATE task_code_counter
SET last_seq = MAX(last_seq, COALESCE((SELECT MAX(seq_no) FROM task_codes), 0))
WHERE singleton = 1;

CREATE TRIGGER IF NOT EXISTS trg_tasks_assign_code
AFTER INSERT ON tasks
BEGIN
  INSERT OR IGNORE INTO task_code_counter(singleton, last_seq) VALUES (1, 0);
  UPDATE task_code_counter SET last_seq = last_seq + 1 WHERE singleton = 1;
  INSERT OR IGNORE INTO task_codes(task_id, seq_no, task_code, assigned_at)
  VALUES (
    NEW.id,
    (SELECT last_seq FROM task_code_counter WHERE singleton = 1),
    'T-' || printf('%04d', (SELECT last_seq FROM task_code_counter WHERE singleton = 1)),
    NEW.created_at
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_task_codes_immutable
BEFORE UPDATE ON task_codes
WHEN NEW.task_id IS NOT OLD.task_id
  OR NEW.seq_no IS NOT OLD.seq_no
  OR NEW.task_code IS NOT OLD.task_code
BEGIN
  SELECT RAISE(ABORT, 'immutable_task_code');
END;
