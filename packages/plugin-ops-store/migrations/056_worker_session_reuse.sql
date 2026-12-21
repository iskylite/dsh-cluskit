-- Add configurable same-task Worker session reuse TTL (default 1800s = 30m,
-- 0 = disabled, -1 = always reuse, max 604800s = 7d) and relax the global
-- UNIQUE constraint on run_assignments.execution_session_id so sequential
-- ended/active assignments of the same task can safely share one native Session
-- while guaranteeing at most one active assignment per execution_session_id.
ALTER TABLE runtime_limits
 ADD COLUMN worker_session_reuse_sec INTEGER NOT NULL DEFAULT 1800
 CHECK(worker_session_reuse_sec=-1 OR (worker_session_reuse_sec>=0 AND worker_session_reuse_sec<=604800));

PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE run_assignments_v55 AS SELECT * FROM run_assignments;
DROP TRIGGER run_assignment_identity;
DROP TRIGGER run_assignment_retained;
DROP INDEX run_assignment_one_run;
DROP INDEX run_assignment_one_task;
DROP TABLE run_assignments;
CREATE TABLE run_assignments (
 assignment_id TEXT PRIMARY KEY,
 run_id TEXT NOT NULL REFERENCES task_runs(run_id),
 task_id TEXT NOT NULL REFERENCES tasks(id),
 owner_epoch TEXT NOT NULL,
 execution_session_id TEXT NOT NULL,
 fence INTEGER NOT NULL CHECK(fence>0),
 state TEXT NOT NULL CHECK(state IN ('pending','running','ended')),
 claimed_at INTEGER NOT NULL,
 ended_at INTEGER,
 UNIQUE(run_id,fence)
);
INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at)
 SELECT assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at FROM run_assignments_v55;
DROP TABLE run_assignments_v55;
CREATE UNIQUE INDEX run_assignment_one_run ON run_assignments(run_id) WHERE state<>'ended';
CREATE UNIQUE INDEX run_assignment_one_task ON run_assignments(task_id) WHERE state<>'ended';
CREATE UNIQUE INDEX run_assignment_one_active_session ON run_assignments(execution_session_id) WHERE state<>'ended';
CREATE INDEX run_assignments_session_idx ON run_assignments(execution_session_id,claimed_at DESC);
CREATE TRIGGER run_assignment_identity BEFORE UPDATE ON run_assignments
 WHEN NEW.assignment_id IS NOT OLD.assignment_id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id
 OR NEW.owner_epoch IS NOT OLD.owner_epoch OR NEW.execution_session_id IS NOT OLD.execution_session_id
 OR NEW.fence IS NOT OLD.fence OR NEW.claimed_at IS NOT OLD.claimed_at
 OR (OLD.state='ended' AND (NEW.state<>'ended' OR NEW.ended_at IS NOT OLD.ended_at))
 OR (OLD.state='running' AND NEW.state='pending')
 BEGIN SELECT RAISE(ABORT,'immutable_run_assignment'); END;
CREATE TRIGGER run_assignment_retained BEFORE DELETE ON run_assignments BEGIN SELECT RAISE(ABORT,'retained_run_assignment'); END;
