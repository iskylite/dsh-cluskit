-- FK actions remain enabled. Preserve CASCADE children and every implicit rowid.
PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE action21_ops AS SELECT rowid AS saved_rowid,* FROM ops_operations;
CREATE TEMP TABLE action21_waits AS SELECT rowid AS saved_rowid,* FROM ops_waits;
CREATE TEMP TABLE action21_cursors AS SELECT rowid AS saved_rowid,* FROM benchmark_chart_cursors;
DROP TRIGGER retained_managed_wait;
DROP TABLE ops_operations;
CREATE TABLE ops_operations (
 operation_id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('discovery_scan','benchmark_run','pod_ticket','nhc_recheck','publication','action')),
 task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,step_id TEXT,generation INTEGER NOT NULL,provider_id TEXT NOT NULL,request_key TEXT NOT NULL,
 params_digest TEXT NOT NULL,remote_job_id TEXT,effect_state TEXT NOT NULL CHECK(effect_state IN ('prepared','dispatched','completed','failed','unknown')),
 last_poll_error TEXT,last_poll_at INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(provider_id,request_key)
);
INSERT INTO ops_operations(rowid,operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,last_poll_error,last_poll_at,created_at,updated_at) SELECT * FROM action21_ops;
INSERT INTO ops_waits(rowid,wait_id,operation_id,kind,target_ref,version,deadline_at,closed_at,close_reason) SELECT * FROM action21_waits;
INSERT INTO benchmark_chart_cursors(rowid,operation_id,next_seq,terminal,sampled_at,overflow) SELECT * FROM action21_cursors;
CREATE INDEX idx_ops_operations_active ON ops_operations(effect_state, updated_at);
CREATE TRIGGER forbid_managed_operation_replacement BEFORE INSERT ON ops_operations
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings b JOIN ops_operations o USING(operation_id)
  WHERE o.operation_id=NEW.operation_id OR (o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key))
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;
CREATE TRIGGER immutable_operation_key BEFORE UPDATE ON ops_operations
WHEN OLD.provider_id IS NOT NEW.provider_id OR OLD.request_key IS NOT NEW.request_key
  OR OLD.operation_id IS NOT NEW.operation_id OR OLD.params_digest IS NOT NEW.params_digest
  OR OLD.generation IS NOT NEW.generation OR OLD.kind IS NOT NEW.kind
  OR (OLD.remote_job_id IS NOT NULL AND OLD.remote_job_id IS NOT NEW.remote_job_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;
CREATE TRIGGER retained_managed_wait BEFORE DELETE ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=OLD.operation_id)
BEGIN SELECT RAISE(ABORT,'retained_managed_wait'); END;
CREATE TEMP TABLE action21_preserved(ok INTEGER CHECK(ok=1));
INSERT INTO action21_preserved SELECT CASE WHEN EXISTS(SELECT * FROM action21_ops EXCEPT SELECT rowid,* FROM ops_operations) OR EXISTS(SELECT rowid,* FROM ops_operations EXCEPT SELECT * FROM action21_ops) OR EXISTS(SELECT * FROM action21_waits EXCEPT SELECT rowid,* FROM ops_waits) OR EXISTS(SELECT rowid,* FROM ops_waits EXCEPT SELECT * FROM action21_waits) OR EXISTS(SELECT * FROM action21_cursors EXCEPT SELECT rowid,* FROM benchmark_chart_cursors) OR EXISTS(SELECT rowid,* FROM benchmark_chart_cursors EXCEPT SELECT * FROM action21_cursors) THEN 0 ELSE 1 END;
DROP TABLE action21_preserved;DROP TABLE action21_ops;DROP TABLE action21_waits;DROP TABLE action21_cursors;
CREATE TEMP TABLE action21_run_waits AS SELECT rowid AS saved_rowid,* FROM run_wait_members;
DROP TABLE run_wait_members;
CREATE TABLE run_wait_members (
 wait_id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES run_wait_groups(group_id),
 kind TEXT NOT NULL CHECK(kind IN ('user_input','external_operation','dependency','resource','time','approval')),
 target_ref TEXT NOT NULL,target_version INTEGER NOT NULL,deadline_at INTEGER,state TEXT NOT NULL CHECK(state IN ('open','satisfied','failed','expired')),satisfied_at INTEGER,
 UNIQUE(group_id,kind,target_ref,target_version)
);
INSERT INTO run_wait_members(rowid,wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) SELECT * FROM action21_run_waits;
DROP TABLE action21_run_waits;
CREATE TABLE work_mandates (
 mandate_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),
 contract_revision INTEGER NOT NULL,contract_hash TEXT NOT NULL,revision INTEGER NOT NULL,issuer_input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 quote TEXT NOT NULL,span_start INTEGER NOT NULL,span_end INTEGER NOT NULL,scope_json TEXT NOT NULL,body_hash TEXT NOT NULL,
 issued_control INTEGER NOT NULL,generation INTEGER NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,
 UNIQUE(task_id,contract_revision,revision)
);
CREATE TABLE work_mandate_revocations(mandate_id TEXT PRIMARY KEY REFERENCES work_mandates(mandate_id),reason TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);
CREATE TABLE action_bindings(binding_id TEXT NOT NULL,version INTEGER NOT NULL,definition_json TEXT NOT NULL,sha256 TEXT NOT NULL,owner_session_id TEXT NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(binding_id,version));
CREATE TABLE action_binding_heads(binding_id TEXT PRIMARY KEY,version INTEGER NOT NULL,revision INTEGER NOT NULL,authorization_epoch INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),FOREIGN KEY(binding_id,version) REFERENCES action_bindings(binding_id,version));
CREATE TABLE action_facts(facts_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),scope_json TEXT NOT NULL,body_json TEXT NOT NULL,sha256 TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_reviews(review_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),created_at INTEGER NOT NULL);
CREATE TABLE action_proposals(
 proposal_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),assignment_id TEXT NOT NULL REFERENCES run_assignments(assignment_id),origin_ref_json TEXT NOT NULL,
 work_mandate_id TEXT NOT NULL REFERENCES work_mandates(mandate_id),contract_revision INTEGER NOT NULL,control_revision INTEGER NOT NULL,generation INTEGER NOT NULL,
 request_key TEXT NOT NULL,params_digest TEXT NOT NULL,body_json TEXT NOT NULL,binding_id TEXT NOT NULL,binding_version INTEGER NOT NULL,binding_digest TEXT NOT NULL,
 target_json TEXT NOT NULL,target_hash TEXT NOT NULL,review_id TEXT NOT NULL REFERENCES action_reviews(review_id),created_at INTEGER NOT NULL,
 UNIQUE(assignment_id,request_key),FOREIGN KEY(binding_id,binding_version) REFERENCES action_bindings(binding_id,version)
);
CREATE TABLE action_plans(plan_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),contract_revision INTEGER NOT NULL,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),head_revision INTEGER NOT NULL,primary_group_id TEXT NOT NULL REFERENCES run_wait_groups(group_id),created_at INTEGER NOT NULL,UNIQUE(task_id));
CREATE TABLE action_plan_versions(plan_id TEXT NOT NULL REFERENCES action_plans(plan_id),version INTEGER NOT NULL,body_json TEXT NOT NULL,body_hash TEXT NOT NULL,owner_session_id TEXT NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(plan_id,version));
CREATE TABLE action_step_executions(step_execution_id TEXT PRIMARY KEY,plan_id TEXT NOT NULL REFERENCES action_plans(plan_id),origin_version INTEGER NOT NULL,host_step_id TEXT NOT NULL,occurrence_id TEXT NOT NULL,occurrence_key TEXT NOT NULL UNIQUE,semantic_hash TEXT NOT NULL,proposal_id TEXT NOT NULL REFERENCES action_proposals(proposal_id),body_json TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_plan_steps(plan_id TEXT NOT NULL,version INTEGER NOT NULL,host_step_id TEXT NOT NULL,step_execution_id TEXT NOT NULL REFERENCES action_step_executions(step_execution_id),depends_on_json TEXT NOT NULL,PRIMARY KEY(plan_id,version,host_step_id),FOREIGN KEY(plan_id,version) REFERENCES action_plan_versions(plan_id,version));
CREATE TABLE action_previews(preview_digest TEXT PRIMARY KEY,review_id TEXT NOT NULL REFERENCES action_reviews(review_id),proposal_id TEXT NOT NULL REFERENCES action_proposals(proposal_id),plan_id TEXT NOT NULL,plan_version INTEGER NOT NULL,step_execution_id TEXT NOT NULL REFERENCES action_step_executions(step_execution_id),body_json TEXT NOT NULL,binding_revision INTEGER NOT NULL,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_review_confirmations(review_id TEXT NOT NULL REFERENCES action_reviews(review_id),preview_digest TEXT NOT NULL REFERENCES action_previews(preview_digest),owner_session_id TEXT NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(review_id,preview_digest));
CREATE TABLE action_review_decisions(decision_id TEXT PRIMARY KEY,review_id TEXT NOT NULL REFERENCES action_reviews(review_id),preview_digest TEXT NOT NULL REFERENCES action_previews(preview_digest),decision TEXT NOT NULL CHECK(decision IN('approve','reject')),owner_session_id TEXT NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(review_id,preview_digest));
CREATE TABLE action_approval_withdrawals(review_id TEXT PRIMARY KEY REFERENCES action_reviews(review_id),reason TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL);
CREATE TABLE action_mandates(mandate_id TEXT PRIMARY KEY,review_id TEXT NOT NULL REFERENCES action_reviews(review_id),decision_id TEXT NOT NULL REFERENCES action_review_decisions(decision_id),step_execution_id TEXT NOT NULL REFERENCES action_step_executions(step_execution_id),body_json TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(decision_id,step_execution_id));
CREATE TABLE action_wait_chains(group_id TEXT PRIMARY KEY REFERENCES run_wait_groups(group_id),review_id TEXT NOT NULL UNIQUE REFERENCES action_reviews(review_id),operation_id TEXT UNIQUE REFERENCES ops_operations(operation_id));
CREATE TABLE action_operation_links(operation_id TEXT PRIMARY KEY REFERENCES ops_operation_bindings(operation_id),step_execution_id TEXT NOT NULL UNIQUE REFERENCES action_step_executions(step_execution_id),action_mandate_id TEXT NOT NULL UNIQUE REFERENCES action_mandates(mandate_id),frozen_json TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_transport_attempts(attempt_id TEXT PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),phase TEXT NOT NULL CHECK(phase IN('start','lookup','status','evidence','cancel')),request_digest TEXT NOT NULL,claimed_at INTEGER NOT NULL,wire_at INTEGER,wire_call_id TEXT REFERENCES mcp_connection_calls(call_id));
CREATE UNIQUE INDEX action_one_start ON action_transport_attempts(operation_id) WHERE phase='start';
CREATE TABLE action_reservations(reservation_id TEXT PRIMARY KEY,plan_id TEXT NOT NULL UNIQUE REFERENCES action_plans(plan_id),scope_json TEXT NOT NULL,scope_hash TEXT NOT NULL,generation INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_reservation_members(hold_id TEXT PRIMARY KEY REFERENCES physical_holds(hold_id),reservation_id TEXT NOT NULL REFERENCES action_reservations(reservation_id),object_ref TEXT NOT NULL,physical_key TEXT NOT NULL,UNIQUE(reservation_id,physical_key));
CREATE TABLE action_hold_usages(operation_id TEXT NOT NULL REFERENCES action_operation_links(operation_id),hold_id TEXT NOT NULL REFERENCES action_reservation_members(hold_id),created_at INTEGER NOT NULL,PRIMARY KEY(operation_id,hold_id));
CREATE TABLE action_hold_usage_settlements(operation_id TEXT NOT NULL,hold_id TEXT NOT NULL,receipt_id TEXT NOT NULL REFERENCES ops_effect_receipts(receipt_id),settled_at INTEGER NOT NULL,PRIMARY KEY(operation_id,hold_id),FOREIGN KEY(operation_id,hold_id) REFERENCES action_hold_usages(operation_id,hold_id));
CREATE TABLE action_reservation_releases(reservation_id TEXT PRIMARY KEY REFERENCES action_reservations(reservation_id),body_json TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE action_observations(event_id TEXT NOT NULL,operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),params_digest TEXT NOT NULL,body_json TEXT NOT NULL,receipt_id TEXT NOT NULL UNIQUE REFERENCES ops_effect_receipts(receipt_id),created_at INTEGER NOT NULL,PRIMARY KEY(operation_id,event_id));
CREATE TABLE action_observation_conflicts(operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),event_id TEXT NOT NULL,params_digest TEXT NOT NULL,body_json TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(operation_id,event_id,params_digest));
CREATE TABLE action_owner_receipts(request_key TEXT PRIMARY KEY,kind TEXT NOT NULL,params_digest TEXT NOT NULL,result_json TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TRIGGER work_mandates_immutable BEFORE UPDATE ON work_mandates BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER work_mandates_retained BEFORE DELETE ON work_mandates BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER work_mandate_revocations_immutable BEFORE UPDATE ON work_mandate_revocations BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER work_mandate_revocations_retained BEFORE DELETE ON work_mandate_revocations BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_bindings_immutable BEFORE UPDATE ON action_bindings BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_bindings_retained BEFORE DELETE ON action_bindings BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_facts_immutable BEFORE UPDATE ON action_facts BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_facts_retained BEFORE DELETE ON action_facts BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_reviews_immutable BEFORE UPDATE ON action_reviews BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reviews_retained BEFORE DELETE ON action_reviews BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_proposals_immutable BEFORE UPDATE ON action_proposals BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_proposals_retained BEFORE DELETE ON action_proposals BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_plan_versions_immutable BEFORE UPDATE ON action_plan_versions BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_plan_versions_retained BEFORE DELETE ON action_plan_versions BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_step_executions_immutable BEFORE UPDATE ON action_step_executions BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_step_executions_retained BEFORE DELETE ON action_step_executions BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_plan_steps_immutable BEFORE UPDATE ON action_plan_steps BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_plan_steps_retained BEFORE DELETE ON action_plan_steps BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_previews_immutable BEFORE UPDATE ON action_previews BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_previews_retained BEFORE DELETE ON action_previews BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_review_confirmations_immutable BEFORE UPDATE ON action_review_confirmations BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_review_confirmations_retained BEFORE DELETE ON action_review_confirmations BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_review_decisions_immutable BEFORE UPDATE ON action_review_decisions BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_review_decisions_retained BEFORE DELETE ON action_review_decisions BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_approval_withdrawals_immutable BEFORE UPDATE ON action_approval_withdrawals BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_approval_withdrawals_retained BEFORE DELETE ON action_approval_withdrawals BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_mandates_immutable BEFORE UPDATE ON action_mandates BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_mandates_retained BEFORE DELETE ON action_mandates BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_operation_links_immutable BEFORE UPDATE ON action_operation_links BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_operation_links_retained BEFORE DELETE ON action_operation_links BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_reservations_immutable BEFORE UPDATE ON action_reservations BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservations_retained BEFORE DELETE ON action_reservations BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_reservation_members_immutable BEFORE UPDATE ON action_reservation_members BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservation_members_retained BEFORE DELETE ON action_reservation_members BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_hold_usages_immutable BEFORE UPDATE ON action_hold_usages BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_hold_usages_retained BEFORE DELETE ON action_hold_usages BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_hold_usage_settlements_immutable BEFORE UPDATE ON action_hold_usage_settlements BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_hold_usage_settlements_retained BEFORE DELETE ON action_hold_usage_settlements BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_reservation_releases_immutable BEFORE UPDATE ON action_reservation_releases BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservation_releases_retained BEFORE DELETE ON action_reservation_releases BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_observations_immutable BEFORE UPDATE ON action_observations BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_observations_retained BEFORE DELETE ON action_observations BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_observation_conflicts_immutable BEFORE UPDATE ON action_observation_conflicts BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_observation_conflicts_retained BEFORE DELETE ON action_observation_conflicts BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_owner_receipts_immutable BEFORE UPDATE ON action_owner_receipts BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_owner_receipts_retained BEFORE DELETE ON action_owner_receipts BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER work_mandates_no_replace BEFORE INSERT ON work_mandates WHEN EXISTS(SELECT 1 FROM work_mandates WHERE mandate_id=NEW.mandate_id OR task_id=NEW.task_id AND contract_revision=NEW.contract_revision AND revision=NEW.revision) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER work_mandate_revocations_no_replace BEFORE INSERT ON work_mandate_revocations WHEN EXISTS(SELECT 1 FROM work_mandate_revocations WHERE mandate_id=NEW.mandate_id OR request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_bindings_no_replace BEFORE INSERT ON action_bindings WHEN EXISTS(SELECT 1 FROM action_bindings WHERE binding_id=NEW.binding_id AND version=NEW.version) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_facts_no_replace BEFORE INSERT ON action_facts WHEN EXISTS(SELECT 1 FROM action_facts WHERE facts_id=NEW.facts_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reviews_no_replace BEFORE INSERT ON action_reviews WHEN EXISTS(SELECT 1 FROM action_reviews WHERE review_id=NEW.review_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_proposals_no_replace BEFORE INSERT ON action_proposals WHEN EXISTS(SELECT 1 FROM action_proposals WHERE proposal_id=NEW.proposal_id OR assignment_id=NEW.assignment_id AND request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_plan_versions_no_replace BEFORE INSERT ON action_plan_versions WHEN EXISTS(SELECT 1 FROM action_plan_versions WHERE plan_id=NEW.plan_id AND version=NEW.version) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_step_executions_no_replace BEFORE INSERT ON action_step_executions WHEN EXISTS(SELECT 1 FROM action_step_executions WHERE step_execution_id=NEW.step_execution_id OR occurrence_key=NEW.occurrence_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_plan_steps_no_replace BEFORE INSERT ON action_plan_steps WHEN EXISTS(SELECT 1 FROM action_plan_steps WHERE plan_id=NEW.plan_id AND version=NEW.version AND host_step_id=NEW.host_step_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_previews_no_replace BEFORE INSERT ON action_previews WHEN EXISTS(SELECT 1 FROM action_previews WHERE preview_digest=NEW.preview_digest) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_review_confirmations_no_replace BEFORE INSERT ON action_review_confirmations WHEN EXISTS(SELECT 1 FROM action_review_confirmations WHERE review_id=NEW.review_id AND preview_digest=NEW.preview_digest) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_review_decisions_no_replace BEFORE INSERT ON action_review_decisions WHEN EXISTS(SELECT 1 FROM action_review_decisions WHERE decision_id=NEW.decision_id OR review_id=NEW.review_id AND preview_digest=NEW.preview_digest) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_approval_withdrawals_no_replace BEFORE INSERT ON action_approval_withdrawals WHEN EXISTS(SELECT 1 FROM action_approval_withdrawals WHERE review_id=NEW.review_id OR request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_mandates_no_replace BEFORE INSERT ON action_mandates WHEN EXISTS(SELECT 1 FROM action_mandates WHERE mandate_id=NEW.mandate_id OR decision_id=NEW.decision_id AND step_execution_id=NEW.step_execution_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_operation_links_no_replace BEFORE INSERT ON action_operation_links WHEN EXISTS(SELECT 1 FROM action_operation_links WHERE operation_id=NEW.operation_id OR step_execution_id=NEW.step_execution_id OR action_mandate_id=NEW.action_mandate_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservations_no_replace BEFORE INSERT ON action_reservations WHEN EXISTS(SELECT 1 FROM action_reservations WHERE reservation_id=NEW.reservation_id OR plan_id=NEW.plan_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservation_members_no_replace BEFORE INSERT ON action_reservation_members WHEN EXISTS(SELECT 1 FROM action_reservation_members WHERE hold_id=NEW.hold_id OR reservation_id=NEW.reservation_id AND physical_key=NEW.physical_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_hold_usages_no_replace BEFORE INSERT ON action_hold_usages WHEN EXISTS(SELECT 1 FROM action_hold_usages WHERE operation_id=NEW.operation_id AND hold_id=NEW.hold_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_hold_usage_settlements_no_replace BEFORE INSERT ON action_hold_usage_settlements WHEN EXISTS(SELECT 1 FROM action_hold_usage_settlements WHERE operation_id=NEW.operation_id AND hold_id=NEW.hold_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_reservation_releases_no_replace BEFORE INSERT ON action_reservation_releases WHEN EXISTS(SELECT 1 FROM action_reservation_releases WHERE reservation_id=NEW.reservation_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_observations_no_replace BEFORE INSERT ON action_observations WHEN EXISTS(SELECT 1 FROM action_observations WHERE operation_id=NEW.operation_id AND event_id=NEW.event_id OR receipt_id=NEW.receipt_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_observation_conflicts_no_replace BEFORE INSERT ON action_observation_conflicts WHEN EXISTS(SELECT 1 FROM action_observation_conflicts WHERE operation_id=NEW.operation_id AND event_id=NEW.event_id AND params_digest=NEW.params_digest) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_owner_receipts_no_replace BEFORE INSERT ON action_owner_receipts WHEN EXISTS(SELECT 1 FROM action_owner_receipts WHERE request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_plan_identity BEFORE UPDATE ON action_plans WHEN NEW.plan_id IS NOT OLD.plan_id OR NEW.task_id IS NOT OLD.task_id OR NEW.assistant_id IS NOT OLD.assistant_id OR NEW.created_at IS NOT OLD.created_at OR NEW.head_revision<>OLD.head_revision+1 BEGIN SELECT RAISE(ABORT,'immutable_action_plan'); END;
CREATE TRIGGER action_chain_identity BEFORE UPDATE ON action_wait_chains WHEN NEW.group_id IS NOT OLD.group_id OR NEW.review_id IS NOT OLD.review_id OR OLD.operation_id IS NOT NULL OR NEW.operation_id IS NULL BEGIN SELECT RAISE(ABORT,'immutable_action_chain'); END;
CREATE TRIGGER action_usage_exclusive BEFORE INSERT ON action_hold_usages WHEN EXISTS(SELECT 1 FROM action_hold_usages u WHERE u.hold_id=NEW.hold_id AND NOT EXISTS(SELECT 1 FROM action_hold_usage_settlements s WHERE s.operation_id=u.operation_id AND s.hold_id=u.hold_id)) BEGIN SELECT RAISE(ABORT,'action_physical_usage_conflict'); END;
CREATE TRIGGER action_reserved_hold_guard BEFORE UPDATE ON physical_holds WHEN EXISTS(SELECT 1 FROM action_reservation_members WHERE hold_id=OLD.hold_id) AND (NEW.hold_id IS NOT OLD.hold_id OR NEW.physical_key IS NOT OLD.physical_key OR NEW.object_ref IS NOT OLD.object_ref OR NEW.holder_kind IS NOT OLD.holder_kind OR NEW.holder_ref IS NOT OLD.holder_ref OR NEW.generation IS NOT OLD.generation OR NEW.acquired_at IS NOT OLD.acquired_at OR OLD.released_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM action_reservation_members m JOIN action_reservation_releases r ON r.reservation_id=m.reservation_id WHERE m.hold_id=OLD.hold_id AND r.created_at=NEW.released_at)) BEGIN SELECT RAISE(ABORT,'action_reservation_release_proof_required'); END;
CREATE TRIGGER action_reserved_hold_retained BEFORE DELETE ON physical_holds WHEN EXISTS(SELECT 1 FROM action_reservation_members WHERE hold_id=OLD.hold_id) BEGIN SELECT RAISE(ABORT,'retained_action_reservation'); END;
CREATE TRIGGER action_reserved_hold_no_replace BEFORE INSERT ON physical_holds WHEN EXISTS(SELECT 1 FROM action_reservation_members m JOIN physical_holds h USING(hold_id) WHERE h.hold_id=NEW.hold_id OR h.physical_key=NEW.physical_key AND h.released_at IS NULL) BEGIN SELECT RAISE(ABORT,'action_reservation_conflict'); END;
CREATE TRIGGER action_attempt_identity BEFORE UPDATE ON action_transport_attempts WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.operation_id IS NOT OLD.operation_id OR NEW.phase IS NOT OLD.phase OR NEW.request_digest IS NOT OLD.request_digest OR NEW.claimed_at IS NOT OLD.claimed_at OR OLD.wire_at IS NOT NULL AND NEW.wire_at IS NOT OLD.wire_at OR OLD.wire_call_id IS NOT NULL AND NEW.wire_call_id IS NOT OLD.wire_call_id BEGIN SELECT RAISE(ABORT,'immutable_action_attempt'); END;
CREATE TRIGGER action_usage_settlement_proof BEFORE INSERT ON action_hold_usage_settlements WHEN NOT EXISTS(SELECT 1 FROM ops_effect_receipts r JOIN ops_operations o ON o.operation_id=r.operation_id JOIN runtime_state s ON s.singleton=1 WHERE r.receipt_id=NEW.receipt_id AND o.operation_id=NEW.operation_id AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.remote_job_id IS o.remote_job_id AND r.remote_job_id IS NOT NULL AND length(trim(r.remote_job_id))>0 AND r.remote_exit_generation IS NOT NULL AND length(r.remote_exit_generation)=32 AND r.remote_exit_generation NOT GLOB '*[^0-9a-f]*' AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED' AND r.generation=o.generation AND s.recovery_quarantine=0 AND (s.recovery_generation=o.generation OR EXISTS(SELECT 1 FROM ops_recovery_lookups l WHERE l.attempt_id=r.recovery_attempt_id AND l.operation_id=o.operation_id AND l.original_generation=o.generation AND l.reviewed_generation=s.recovery_generation AND l.review_record=s.quarantine_reason AND l.provider_id=o.provider_id AND l.request_key=o.request_key AND (l.remote_job_id IS NULL OR l.remote_job_id=r.remote_job_id))) AND o.effect_state IN('completed','failed')) BEGIN SELECT RAISE(ABORT,'verified_exit_required'); END;

INSERT INTO task_reason_specs VALUES('needs_action_adoption','等待明确接入动作授权范围',0);

CREATE TABLE action_review_lineage(review_id TEXT PRIMARY KEY REFERENCES action_reviews(review_id),origin_review_id TEXT NOT NULL REFERENCES action_reviews(review_id),group_id TEXT NOT NULL REFERENCES run_wait_groups(group_id));
CREATE TRIGGER action_review_lineage_immutable BEFORE UPDATE ON action_review_lineage BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_review_lineage_retained BEFORE DELETE ON action_review_lineage BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_review_lineage_no_replace BEFORE INSERT ON action_review_lineage WHEN EXISTS(SELECT 1 FROM action_review_lineage WHERE review_id=NEW.review_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE UNIQUE INDEX action_one_cancel ON action_transport_attempts(operation_id) WHERE phase='cancel';
CREATE TABLE action_cancel_confirmations(operation_id TEXT NOT NULL REFERENCES action_operation_links(operation_id),stamp TEXT NOT NULL,body_json TEXT NOT NULL,owner_session_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(operation_id,stamp));
CREATE TRIGGER action_cancel_confirmations_immutable BEFORE UPDATE ON action_cancel_confirmations BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_cancel_confirmations_retained BEFORE DELETE ON action_cancel_confirmations BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_cancel_confirmations_no_replace BEFORE INSERT ON action_cancel_confirmations WHEN EXISTS(SELECT 1 FROM action_cancel_confirmations WHERE operation_id=NEW.operation_id AND stamp=NEW.stamp) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TABLE action_cancel_commands(command_id TEXT PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES action_operation_links(operation_id),stamp TEXT NOT NULL,body_json TEXT NOT NULL,owner_cas_json TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(operation_id,stamp));
CREATE TRIGGER action_cancel_commands_immutable BEFORE UPDATE ON action_cancel_commands BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_cancel_commands_retained BEFORE DELETE ON action_cancel_commands BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_cancel_commands_no_replace BEFORE INSERT ON action_cancel_commands WHEN EXISTS(SELECT 1 FROM action_cancel_commands WHERE command_id=NEW.command_id OR operation_id=NEW.operation_id AND stamp=NEW.stamp) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TRIGGER action_plans_retained BEFORE DELETE ON action_plans BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_plans_no_replace BEFORE INSERT ON action_plans WHEN EXISTS(SELECT 1 FROM action_plans WHERE plan_id=NEW.plan_id OR task_id=NEW.task_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TRIGGER action_binding_heads_retained BEFORE DELETE ON action_binding_heads BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_binding_heads_no_replace BEFORE INSERT ON action_binding_heads WHEN EXISTS(SELECT 1 FROM action_binding_heads WHERE binding_id=NEW.binding_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TRIGGER action_wait_chains_retained BEFORE DELETE ON action_wait_chains BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_wait_chains_no_replace BEFORE INSERT ON action_wait_chains WHEN EXISTS(SELECT 1 FROM action_wait_chains WHERE group_id=NEW.group_id OR review_id=NEW.review_id OR operation_id=NEW.operation_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TRIGGER action_transport_attempts_retained BEFORE DELETE ON action_transport_attempts BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_transport_attempts_no_replace BEFORE INSERT ON action_transport_attempts WHEN EXISTS(SELECT 1 FROM action_transport_attempts WHERE attempt_id=NEW.attempt_id OR operation_id=NEW.operation_id AND phase=NEW.phase AND phase IN('start','cancel')) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;

CREATE TRIGGER action_binding_head_revision BEFORE UPDATE ON action_binding_heads WHEN NEW.binding_id IS NOT OLD.binding_id OR NEW.revision<>OLD.revision+1 OR NEW.authorization_epoch<>OLD.authorization_epoch+1 OR NEW.version<=OLD.version BEGIN SELECT RAISE(ABORT,'immutable_action_binding_head'); END;
