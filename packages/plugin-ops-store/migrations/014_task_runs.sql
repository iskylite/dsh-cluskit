CREATE TABLE runtime_limits (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL,
 model_slots INTEGER NOT NULL CHECK(model_slots BETWEEN 1 AND 8), max_resident INTEGER NOT NULL CHECK(max_resident BETWEEN 1 AND 16),
 max_calls INTEGER NOT NULL CHECK(max_calls BETWEEN 1 AND 100), max_tokens INTEGER NOT NULL CHECK(max_tokens BETWEEN 1024 AND 10000000)
);
INSERT INTO runtime_limits VALUES(1,1,2,3,8,131072);
CREATE TABLE task_runs (
 run_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), contract_revision INTEGER NOT NULL,
 contract_hash TEXT NOT NULL, control_revision INTEGER NOT NULL, generation INTEGER NOT NULL,
 cause_kind TEXT NOT NULL, cause_ref TEXT NOT NULL, cause_version INTEGER NOT NULL, stage TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose='readonly_worker'),
 state TEXT NOT NULL CHECK(state IN ('queued','running','waiting','result_pending','completed','failed','interrupted','cancelled')),
 model_ref TEXT, policy_revision INTEGER NOT NULL, input_watermark INTEGER NOT NULL,
 call_limit INTEGER NOT NULL DEFAULT 8 CHECK(call_limit>0), token_limit INTEGER NOT NULL DEFAULT 131072 CHECK(token_limit>0),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(task_id,cause_kind,cause_ref,cause_version,stage,contract_revision)
);
CREATE INDEX task_runs_ready ON task_runs(state,created_at,run_id);
CREATE TABLE run_assignments (
 assignment_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES task_runs(run_id), task_id TEXT NOT NULL REFERENCES tasks(id),
 owner_epoch TEXT NOT NULL, execution_session_id TEXT NOT NULL UNIQUE, fence INTEGER NOT NULL CHECK(fence>0),
 state TEXT NOT NULL CHECK(state IN ('pending','running','ended')), claimed_at INTEGER NOT NULL, ended_at INTEGER,
 UNIQUE(run_id,fence)
);
CREATE UNIQUE INDEX run_assignment_one_run ON run_assignments(run_id) WHERE state<>'ended';
CREATE UNIQUE INDEX run_assignment_one_task ON run_assignments(task_id) WHERE state<>'ended';
CREATE TABLE run_inputs (
 run_id TEXT NOT NULL REFERENCES task_runs(run_id), input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 ownership_revision INTEGER NOT NULL, ordinal INTEGER NOT NULL,
 context_mode TEXT NOT NULL CHECK(context_mode IN ('unread','included_context')), PRIMARY KEY(run_id,input_id),
 UNIQUE(run_id,ordinal)
);
CREATE TABLE run_deliveries (
 assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id), source_ref TEXT NOT NULL,
 input_id TEXT REFERENCES assistant_inputs(input_id), message_id TEXT NOT NULL UNIQUE,
 content TEXT NOT NULL, material_ids_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','delivered','included')), session_seq INTEGER, turn INTEGER,
 PRIMARY KEY(assignment_id,source_ref)
);
CREATE TABLE run_results (
 result_id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),
 request_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('progress','waiting','ready','blocked','failed','dropped')),
 body_json TEXT NOT NULL CHECK(json_valid(body_json)), body_hash TEXT NOT NULL,
 input_watermark INTEGER NOT NULL, stored_at INTEGER NOT NULL, applied_at INTEGER, stale_reason TEXT
);
CREATE UNIQUE INDEX run_result_one_terminal ON run_results(assignment_id) WHERE kind<>'progress';
CREATE TABLE run_checkpoints (
 checkpoint_id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),
 request_key TEXT NOT NULL UNIQUE, body_json TEXT NOT NULL CHECK(json_valid(body_json)), body_hash TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE run_wait_groups (
 group_id TEXT PRIMARY KEY, origin_run_id TEXT NOT NULL UNIQUE REFERENCES task_runs(run_id),
 version INTEGER NOT NULL DEFAULT 1, join_mode TEXT NOT NULL CHECK(join_mode='all'),
 success_stage TEXT NOT NULL, failure_stage TEXT NOT NULL, timeout_stage TEXT NOT NULL,
 closed_at INTEGER, successor_run_id TEXT UNIQUE REFERENCES task_runs(run_id)
);
CREATE TABLE run_wait_members (
 wait_id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES run_wait_groups(group_id),
 kind TEXT NOT NULL CHECK(kind IN ('user_input','external_operation','dependency','resource','time')),
 target_ref TEXT NOT NULL, target_version INTEGER NOT NULL, deadline_at INTEGER,
 state TEXT NOT NULL CHECK(state IN ('open','satisfied','failed','expired')), satisfied_at INTEGER,
 UNIQUE(group_id,kind,target_ref,target_version)
);
CREATE TABLE run_wait_receipts (
 source TEXT NOT NULL, event_id TEXT NOT NULL, wait_id TEXT NOT NULL REFERENCES run_wait_members(wait_id),
 target_version INTEGER NOT NULL, payload_hash TEXT NOT NULL, evidence_ref TEXT NOT NULL, received_at INTEGER NOT NULL,
 PRIMARY KEY(source,event_id)
);
CREATE TABLE run_questions (
 question_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES task_runs(run_id), wait_id TEXT NOT NULL UNIQUE REFERENCES run_wait_members(wait_id),
 task_id TEXT NOT NULL REFERENCES tasks(id), version INTEGER NOT NULL DEFAULT 1, contract_revision INTEGER NOT NULL,
 control_revision INTEGER NOT NULL, generation INTEGER NOT NULL, prompt TEXT NOT NULL, options_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','answered','superseded')), answer TEXT,
 answer_request_key TEXT UNIQUE, answer_digest TEXT, answered_at INTEGER
);
CREATE TABLE run_dependencies (
 task_id TEXT NOT NULL REFERENCES tasks(id), depends_on_task_id TEXT NOT NULL REFERENCES tasks(id),
 required_contract_revision INTEGER NOT NULL, required_report_id TEXT REFERENCES run_results(result_id),
 PRIMARY KEY(task_id,depends_on_task_id), CHECK(task_id<>depends_on_task_id)
);
CREATE TABLE run_model_charges (
 wire_attempt_id TEXT PRIMARY KEY REFERENCES rsi_wire_attempts(attempt_id), assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),
 run_id TEXT NOT NULL REFERENCES task_runs(run_id), fence INTEGER NOT NULL,
 reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens>0),
 state TEXT NOT NULL CHECK(state IN ('reserved','known','unknown')), usage_json TEXT, usage_session_seq INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE run_owner_actions (
 request_key TEXT PRIMARY KEY, kind TEXT NOT NULL, payload_hash TEXT NOT NULL, receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE TRIGGER run_result_immutable BEFORE UPDATE ON run_results
 WHEN NEW.result_id IS NOT OLD.result_id OR NEW.assignment_id IS NOT OLD.assignment_id OR NEW.request_key IS NOT OLD.request_key
 OR NEW.kind IS NOT OLD.kind OR NEW.body_json IS NOT OLD.body_json OR NEW.body_hash IS NOT OLD.body_hash OR NEW.input_watermark IS NOT OLD.input_watermark
 OR NEW.stored_at IS NOT OLD.stored_at OR (OLD.applied_at IS NOT NULL AND (NEW.applied_at IS NOT OLD.applied_at OR NEW.stale_reason IS NOT OLD.stale_reason))
 BEGIN SELECT RAISE(ABORT,'immutable_run_result'); END;
CREATE TRIGGER run_result_retained BEFORE DELETE ON run_results BEGIN SELECT RAISE(ABORT,'retained_run_result'); END;
CREATE TRIGGER run_result_no_replace BEFORE INSERT ON run_results
 WHEN EXISTS(SELECT 1 FROM run_results WHERE result_id=NEW.result_id OR request_key=NEW.request_key OR (NEW.kind<>'progress' AND kind<>'progress' AND assignment_id=NEW.assignment_id))
 BEGIN SELECT RAISE(ABORT,'immutable_run_result'); END;
CREATE TRIGGER run_identity_immutable BEFORE UPDATE ON task_runs
 WHEN NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.contract_revision IS NOT OLD.contract_revision
 OR NEW.contract_hash IS NOT OLD.contract_hash OR NEW.control_revision IS NOT OLD.control_revision OR NEW.generation IS NOT OLD.generation
 OR NEW.cause_kind IS NOT OLD.cause_kind OR NEW.cause_ref IS NOT OLD.cause_ref OR NEW.cause_version IS NOT OLD.cause_version
 OR NEW.stage IS NOT OLD.stage OR NEW.purpose IS NOT OLD.purpose OR NEW.model_ref IS NOT OLD.model_ref
 OR NEW.policy_revision IS NOT OLD.policy_revision OR NEW.input_watermark IS NOT OLD.input_watermark
 OR NEW.call_limit IS NOT OLD.call_limit OR NEW.token_limit IS NOT OLD.token_limit OR NEW.created_at IS NOT OLD.created_at
 BEGIN SELECT RAISE(ABORT,'immutable_run_binding'); END;
CREATE TRIGGER run_delivery_identity BEFORE UPDATE ON run_deliveries
 WHEN NEW.assignment_id IS NOT OLD.assignment_id OR NEW.source_ref IS NOT OLD.source_ref OR NEW.input_id IS NOT OLD.input_id
 OR NEW.message_id IS NOT OLD.message_id OR NEW.content IS NOT OLD.content OR NEW.material_ids_json IS NOT OLD.material_ids_json
 OR (OLD.state='included' AND NEW.state<>'included') OR (OLD.state='delivered' AND NEW.state='pending')
 BEGIN SELECT RAISE(ABORT,'immutable_run_delivery'); END;
CREATE TRIGGER run_control_changed AFTER UPDATE OF control_revision ON tasks
 BEGIN
 UPDATE task_runs SET state=CASE WHEN NEW.control_intent='stop' THEN 'cancelled' ELSE 'interrupted' END,updated_at=NEW.updated_at
 WHERE task_id=NEW.id AND state IN ('queued','running','waiting') AND control_revision<>NEW.control_revision;
 UPDATE run_questions SET state='superseded' WHERE task_id=NEW.id AND state='pending' AND contract_revision<>NEW.current_contract_revision;
 END;
CREATE TRIGGER run_input_immutable BEFORE UPDATE ON run_inputs BEGIN SELECT RAISE(ABORT,'immutable_run_input'); END;
CREATE TRIGGER run_input_retained BEFORE DELETE ON run_inputs BEGIN SELECT RAISE(ABORT,'retained_run_input'); END;
CREATE TRIGGER run_input_no_replace BEFORE INSERT ON run_inputs
 WHEN EXISTS(SELECT 1 FROM run_inputs WHERE run_id=NEW.run_id AND (input_id=NEW.input_id OR ordinal=NEW.ordinal))
 BEGIN SELECT RAISE(ABORT,'immutable_run_input'); END;
CREATE TRIGGER run_assignment_identity BEFORE UPDATE ON run_assignments
 WHEN NEW.assignment_id IS NOT OLD.assignment_id OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id
 OR NEW.owner_epoch IS NOT OLD.owner_epoch OR NEW.execution_session_id IS NOT OLD.execution_session_id
 OR NEW.fence IS NOT OLD.fence OR NEW.claimed_at IS NOT OLD.claimed_at
 OR (OLD.state='ended' AND (NEW.state<>'ended' OR NEW.ended_at IS NOT OLD.ended_at))
 OR (OLD.state='running' AND NEW.state='pending')
 BEGIN SELECT RAISE(ABORT,'immutable_run_assignment'); END;
CREATE TRIGGER run_assignment_retained BEFORE DELETE ON run_assignments BEGIN SELECT RAISE(ABORT,'retained_run_assignment'); END;
CREATE TRIGGER run_checkpoint_immutable BEFORE UPDATE ON run_checkpoints BEGIN SELECT RAISE(ABORT,'immutable_run_checkpoint'); END;
CREATE TRIGGER run_checkpoint_retained BEFORE DELETE ON run_checkpoints BEGIN SELECT RAISE(ABORT,'retained_run_checkpoint'); END;
CREATE TRIGGER run_charge_identity BEFORE UPDATE ON run_model_charges
 WHEN NEW.wire_attempt_id IS NOT OLD.wire_attempt_id OR NEW.assignment_id IS NOT OLD.assignment_id
 OR NEW.run_id IS NOT OLD.run_id OR NEW.fence IS NOT OLD.fence OR NEW.reserved_tokens IS NOT OLD.reserved_tokens
 OR NEW.created_at IS NOT OLD.created_at OR (OLD.state<>'reserved' AND NEW.state='reserved')
 OR (OLD.state='known' AND NEW.state<>'known')
 BEGIN SELECT RAISE(ABORT,'immutable_run_charge'); END;
CREATE TRIGGER run_charge_retained BEFORE DELETE ON run_model_charges BEGIN SELECT RAISE(ABORT,'retained_run_charge'); END;
CREATE TRIGGER run_charge_no_replace BEFORE INSERT ON run_model_charges
 WHEN EXISTS(SELECT 1 FROM run_model_charges WHERE wire_attempt_id=NEW.wire_attempt_id)
 BEGIN SELECT RAISE(ABORT,'immutable_run_charge'); END;
CREATE TRIGGER runtime_rebind_requires_settled BEFORE UPDATE OF assistant_session_id ON mcp_session_authority
 WHEN NEW.assistant_session_id<>OLD.assistant_session_id AND (
 EXISTS(SELECT 1 FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.session_id=OLD.assistant_session_id AND t.status NOT IN ('completed','cancelled'))
 OR EXISTS(SELECT 1 FROM run_assignments a JOIN tasks t ON t.id=a.task_id WHERE t.session_id=OLD.assistant_session_id AND a.state<>'ended')
 OR EXISTS(SELECT 1 FROM run_results z JOIN run_assignments a ON a.assignment_id=z.assignment_id JOIN tasks t ON t.id=a.task_id WHERE t.session_id=OLD.assistant_session_id AND z.applied_at IS NULL)
 ) BEGIN SELECT RAISE(ABORT,'assistant_rebind_pending'); END;
