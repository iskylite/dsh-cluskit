-- Input snapshots freeze source provenance separately from the native Session
-- delivery. A mixed run-start message is never treated as a single ownership.
CREATE TABLE run_input_snapshots (
 run_id TEXT NOT NULL, input_id TEXT NOT NULL,
 snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)), snapshot_hash TEXT NOT NULL,
 PRIMARY KEY(run_id,input_id),
 FOREIGN KEY(run_id,input_id) REFERENCES run_inputs(run_id,input_id)
);
CREATE TRIGGER run_input_snapshot_immutable BEFORE UPDATE ON run_input_snapshots
 BEGIN SELECT RAISE(ABORT,'immutable_run_input_snapshot'); END;
CREATE TRIGGER run_input_snapshot_retained BEFORE DELETE ON run_input_snapshots
 BEGIN SELECT RAISE(ABORT,'retained_run_input_snapshot'); END;
CREATE TRIGGER run_input_snapshot_no_replace BEFORE INSERT ON run_input_snapshots
 WHEN EXISTS(SELECT 1 FROM run_input_snapshots WHERE run_id=NEW.run_id AND input_id=NEW.input_id)
 BEGIN SELECT RAISE(ABORT,'immutable_run_input_snapshot'); END;

CREATE TABLE run_worker_input_actions (
 request_key TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),
 input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 kind TEXT NOT NULL CHECK(kind IN ('ack','handback')),
 ownership_revision INTEGER NOT NULL CHECK(ownership_revision>=0),
 payload_hash TEXT NOT NULL, receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE TRIGGER run_worker_input_action_immutable BEFORE UPDATE ON run_worker_input_actions
 BEGIN SELECT RAISE(ABORT,'immutable_worker_input_action'); END;
CREATE TRIGGER run_worker_input_action_retained BEFORE DELETE ON run_worker_input_actions
 BEGIN SELECT RAISE(ABORT,'retained_worker_input_action'); END;
CREATE TRIGGER run_worker_input_action_no_replace BEFORE INSERT ON run_worker_input_actions
 WHEN EXISTS(SELECT 1 FROM run_worker_input_actions WHERE request_key=NEW.request_key)
 BEGIN SELECT RAISE(ABORT,'immutable_worker_input_action'); END;
