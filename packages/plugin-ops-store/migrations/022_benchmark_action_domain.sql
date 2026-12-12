-- Real owner commands and benchmark continuation; no historical authority backfill.
PRAGMA defer_foreign_keys=ON;
CREATE TABLE action_owner_commands(command_id TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),task_id TEXT NOT NULL REFERENCES tasks(id),owner_session_id TEXT NOT NULL,binding_revision INTEGER NOT NULL,task_revision INTEGER NOT NULL,contract_revision INTEGER NOT NULL,control_revision INTEGER NOT NULL,generation INTEGER NOT NULL,issuer_kind TEXT NOT NULL CHECK(issuer_kind IN('input','typed_command')),input_id TEXT REFERENCES assistant_inputs(input_id),quote TEXT,span_start INTEGER,span_end INTEGER,body_json TEXT NOT NULL CHECK(json_valid(body_json)),body_hash TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,CHECK((issuer_kind='typed_command' AND input_id IS NULL AND quote IS NULL AND span_start IS NULL AND span_end IS NULL) OR (issuer_kind='input' AND input_id IS NOT NULL AND quote IS NOT NULL AND length(quote)>0 AND span_start IS NOT NULL AND span_end IS NOT NULL AND span_start>=0 AND span_end>span_start)));
CREATE TEMP TABLE action22_projection AS SELECT rowid AS saved_rowid,* FROM assistant_projection_outbox;
DROP TABLE assistant_projection_outbox;
CREATE TABLE assistant_projection_outbox (
 projection_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
 input_id TEXT REFERENCES assistant_inputs(input_id), message_id TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('input','reply')), content TEXT NOT NULL,
 created_at INTEGER NOT NULL, projected_at INTEGER,owner_command_id TEXT REFERENCES action_owner_commands(command_id),CHECK((input_id IS NOT NULL AND owner_command_id IS NULL) OR (input_id IS NULL AND owner_command_id IS NOT NULL))
);
INSERT INTO assistant_projection_outbox(rowid,projection_id,session_id,input_id,message_id,kind,content,created_at,projected_at) SELECT * FROM action22_projection;
CREATE INDEX assistant_projection_pending ON assistant_projection_outbox(session_id,projected_at,created_at);
CREATE TRIGGER assistant_projection_identity BEFORE UPDATE ON assistant_projection_outbox
 WHEN NEW.projection_id<>OLD.projection_id OR NEW.session_id<>OLD.session_id OR NEW.input_id IS NOT OLD.input_id OR NEW.owner_command_id IS NOT OLD.owner_command_id
 OR NEW.message_id<>OLD.message_id OR NEW.kind<>OLD.kind OR NEW.content<>OLD.content OR NEW.created_at<>OLD.created_at
 OR (OLD.projected_at IS NOT NULL AND NEW.projected_at IS NOT OLD.projected_at)
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_projection'); END;
CREATE TRIGGER assistant_projection_owner_insert AFTER INSERT ON assistant_projection_outbox BEGIN INSERT INTO assistant_projection_owners SELECT NEW.projection_id,o.assistant_id FROM assistant_input_owners o WHERE o.input_id=NEW.input_id UNION ALL SELECT NEW.projection_id,c.assistant_id FROM action_owner_commands c WHERE c.command_id=NEW.owner_command_id; END;
CREATE TEMP TABLE action22_projection_check(ok INTEGER CHECK(ok=1));
INSERT INTO action22_projection_check SELECT CASE WHEN EXISTS(SELECT * FROM action22_projection EXCEPT SELECT rowid,projection_id,session_id,input_id,message_id,kind,content,created_at,projected_at FROM assistant_projection_outbox) OR EXISTS(SELECT rowid,projection_id,session_id,input_id,message_id,kind,content,created_at,projected_at FROM assistant_projection_outbox EXCEPT SELECT * FROM action22_projection) THEN 0 ELSE 1 END;
DROP TABLE action22_projection_check;
DROP TABLE action22_projection;
CREATE TEMP TABLE action22_work_mandates AS SELECT rowid AS saved_rowid,* FROM work_mandates;
DROP TABLE work_mandates;
CREATE TABLE work_mandates (
 mandate_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),
 contract_revision INTEGER NOT NULL,contract_hash TEXT NOT NULL,revision INTEGER NOT NULL,issuer_input_id TEXT REFERENCES assistant_inputs(input_id),
 quote TEXT,span_start INTEGER,span_end INTEGER,scope_json TEXT NOT NULL,body_hash TEXT NOT NULL,
 issued_control INTEGER NOT NULL,generation INTEGER NOT NULL,binding_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,
 issuer_command_id TEXT REFERENCES action_owner_commands(command_id),UNIQUE(task_id,contract_revision,revision),CHECK((issuer_input_id IS NOT NULL AND issuer_command_id IS NULL AND quote IS NOT NULL AND length(quote)>0 AND span_start IS NOT NULL AND span_end IS NOT NULL AND span_start>=0 AND span_end>span_start) OR (issuer_input_id IS NULL AND issuer_command_id IS NOT NULL AND quote IS NULL AND span_start IS NULL AND span_end IS NULL)));
INSERT INTO work_mandates(rowid,mandate_id,task_id,assistant_id,contract_revision,contract_hash,revision,issuer_input_id,quote,span_start,span_end,scope_json,body_hash,issued_control,generation,binding_revision,created_at) SELECT * FROM action22_work_mandates;
CREATE TRIGGER work_mandates_immutable BEFORE UPDATE ON work_mandates BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER work_mandates_retained BEFORE DELETE ON work_mandates BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER work_mandates_no_replace BEFORE INSERT ON work_mandates WHEN EXISTS(SELECT 1 FROM work_mandates WHERE mandate_id=NEW.mandate_id OR task_id=NEW.task_id AND contract_revision=NEW.contract_revision AND revision=NEW.revision) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TEMP TABLE action22_check_work_mandates(ok INTEGER CHECK(ok=1));
INSERT INTO action22_check_work_mandates SELECT CASE WHEN EXISTS(SELECT * FROM action22_work_mandates EXCEPT SELECT rowid,mandate_id,task_id,assistant_id,contract_revision,contract_hash,revision,issuer_input_id,quote,span_start,span_end,scope_json,body_hash,issued_control,generation,binding_revision,created_at FROM work_mandates) OR EXISTS(SELECT rowid,mandate_id,task_id,assistant_id,contract_revision,contract_hash,revision,issuer_input_id,quote,span_start,span_end,scope_json,body_hash,issued_control,generation,binding_revision,created_at FROM work_mandates EXCEPT SELECT * FROM action22_work_mandates) THEN 0 ELSE 1 END;
DROP TABLE action22_check_work_mandates;
DROP TABLE action22_work_mandates;
CREATE TEMP TABLE action22_action_proposals AS SELECT rowid AS saved_rowid,* FROM action_proposals;
DROP TABLE action_proposals;
CREATE TABLE action_proposals(
 proposal_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),assignment_id TEXT REFERENCES run_assignments(assignment_id),origin_ref_json TEXT NOT NULL,
 work_mandate_id TEXT NOT NULL REFERENCES work_mandates(mandate_id),contract_revision INTEGER NOT NULL,control_revision INTEGER NOT NULL,generation INTEGER NOT NULL,
 request_key TEXT NOT NULL,params_digest TEXT NOT NULL,body_json TEXT NOT NULL,binding_id TEXT NOT NULL,binding_version INTEGER NOT NULL,binding_digest TEXT NOT NULL,
 target_json TEXT NOT NULL,target_hash TEXT NOT NULL,review_id TEXT NOT NULL REFERENCES action_reviews(review_id),created_at INTEGER NOT NULL,
 domain_command_id TEXT REFERENCES action_owner_commands(command_id),UNIQUE(assignment_id,request_key),FOREIGN KEY(binding_id,binding_version) REFERENCES action_bindings(binding_id,version),CHECK((assignment_id IS NOT NULL AND domain_command_id IS NULL) OR (assignment_id IS NULL AND domain_command_id IS NOT NULL)));
INSERT INTO action_proposals(rowid,proposal_id,task_id,assignment_id,origin_ref_json,work_mandate_id,contract_revision,control_revision,generation,request_key,params_digest,body_json,binding_id,binding_version,binding_digest,target_json,target_hash,review_id,created_at) SELECT * FROM action22_action_proposals;
CREATE TRIGGER action_proposals_immutable BEFORE UPDATE ON action_proposals BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TRIGGER action_proposals_retained BEFORE DELETE ON action_proposals BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_proposals_no_replace BEFORE INSERT ON action_proposals WHEN EXISTS(SELECT 1 FROM action_proposals WHERE proposal_id=NEW.proposal_id OR assignment_id=NEW.assignment_id AND request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TEMP TABLE action22_check_action_proposals(ok INTEGER CHECK(ok=1));
INSERT INTO action22_check_action_proposals SELECT CASE WHEN EXISTS(SELECT * FROM action22_action_proposals EXCEPT SELECT rowid,proposal_id,task_id,assignment_id,origin_ref_json,work_mandate_id,contract_revision,control_revision,generation,request_key,params_digest,body_json,binding_id,binding_version,binding_digest,target_json,target_hash,review_id,created_at FROM action_proposals) OR EXISTS(SELECT rowid,proposal_id,task_id,assignment_id,origin_ref_json,work_mandate_id,contract_revision,control_revision,generation,request_key,params_digest,body_json,binding_id,binding_version,binding_digest,target_json,target_hash,review_id,created_at FROM action_proposals EXCEPT SELECT * FROM action22_action_proposals) THEN 0 ELSE 1 END;
DROP TABLE action22_check_action_proposals;
DROP TABLE action22_action_proposals;
CREATE TEMP TABLE action22_action_plans AS SELECT rowid AS saved_rowid,* FROM action_plans;
DROP TABLE action_plans;
CREATE TABLE action_plans(plan_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),contract_revision INTEGER NOT NULL,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),head_revision INTEGER NOT NULL,primary_group_id TEXT REFERENCES run_wait_groups(group_id),created_at INTEGER NOT NULL,benchmark_run_id TEXT REFERENCES benchmark_runs(run_id),UNIQUE(task_id),CHECK((primary_group_id IS NOT NULL AND benchmark_run_id IS NULL) OR (primary_group_id IS NULL AND benchmark_run_id IS NOT NULL)));
INSERT INTO action_plans(rowid,plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at) SELECT * FROM action22_action_plans;
CREATE TRIGGER action_plan_identity BEFORE UPDATE ON action_plans WHEN NEW.plan_id IS NOT OLD.plan_id OR NEW.task_id IS NOT OLD.task_id OR NEW.assistant_id IS NOT OLD.assistant_id OR NEW.benchmark_run_id IS NOT OLD.benchmark_run_id OR NEW.created_at IS NOT OLD.created_at OR NEW.head_revision<>OLD.head_revision+1 BEGIN SELECT RAISE(ABORT,'immutable_action_plan'); END;
CREATE TRIGGER action_plans_retained BEFORE DELETE ON action_plans BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_plans_no_replace BEFORE INSERT ON action_plans WHEN EXISTS(SELECT 1 FROM action_plans WHERE plan_id=NEW.plan_id OR task_id=NEW.task_id) BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TEMP TABLE action22_check_action_plans(ok INTEGER CHECK(ok=1));
INSERT INTO action22_check_action_plans SELECT CASE WHEN EXISTS(SELECT * FROM action22_action_plans EXCEPT SELECT rowid,plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at FROM action_plans) OR EXISTS(SELECT rowid,plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at FROM action_plans EXCEPT SELECT * FROM action22_action_plans) THEN 0 ELSE 1 END;
DROP TABLE action22_check_action_plans;
DROP TABLE action22_action_plans;
CREATE TABLE benchmark_action_adoptions(run_id TEXT PRIMARY KEY REFERENCES benchmark_runs(run_id),command_id TEXT NOT NULL REFERENCES action_owner_commands(command_id),plan_id TEXT NOT NULL UNIQUE REFERENCES action_plans(plan_id),created_at INTEGER NOT NULL);
CREATE TABLE benchmark_action_steps(step_id TEXT PRIMARY KEY REFERENCES benchmark_steps(step_id),step_execution_id TEXT NOT NULL UNIQUE REFERENCES action_step_executions(step_execution_id),run_id TEXT NOT NULL REFERENCES benchmark_runs(run_id),preflight_json TEXT NOT NULL CHECK(json_valid(preflight_json)),preflight_hash TEXT NOT NULL CHECK(length(preflight_hash)=64 AND preflight_hash NOT GLOB '*[^0-9a-f]*'),step_revision INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE benchmark_action_previews(domain_preview_id TEXT PRIMARY KEY,command_id TEXT NOT NULL UNIQUE REFERENCES action_owner_commands(command_id),review_id TEXT NOT NULL REFERENCES action_reviews(review_id),snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),snapshot_digest TEXT NOT NULL,domain_digest TEXT NOT NULL,result_json TEXT NOT NULL CHECK(json_valid(result_json)),created_at INTEGER NOT NULL);
CREATE TABLE benchmark_action_review_origins(review_id TEXT PRIMARY KEY REFERENCES action_reviews(review_id),origin_review_id TEXT NOT NULL REFERENCES action_reviews(review_id),run_id TEXT NOT NULL REFERENCES benchmark_runs(run_id));
CREATE TRIGGER action_owner_commands_immutable BEFORE UPDATE ON action_owner_commands BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER action_owner_commands_retained BEFORE DELETE ON action_owner_commands BEGIN SELECT RAISE(ABORT,'retained_action_domain_evidence'); END;
CREATE TRIGGER action_owner_commands_no_replace BEFORE INSERT ON action_owner_commands WHEN EXISTS(SELECT 1 FROM action_owner_commands WHERE command_id=NEW.command_id OR request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_adoptions_immutable BEFORE UPDATE ON benchmark_action_adoptions BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_adoptions_retained BEFORE DELETE ON benchmark_action_adoptions BEGIN SELECT RAISE(ABORT,'retained_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_adoptions_no_replace BEFORE INSERT ON benchmark_action_adoptions WHEN EXISTS(SELECT 1 FROM benchmark_action_adoptions WHERE run_id=NEW.run_id OR plan_id=NEW.plan_id) BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_steps_immutable BEFORE UPDATE ON benchmark_action_steps BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_steps_retained BEFORE DELETE ON benchmark_action_steps BEGIN SELECT RAISE(ABORT,'retained_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_steps_no_replace BEFORE INSERT ON benchmark_action_steps WHEN EXISTS(SELECT 1 FROM benchmark_action_steps WHERE step_id=NEW.step_id OR step_execution_id=NEW.step_execution_id) BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_previews_immutable BEFORE UPDATE ON benchmark_action_previews BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_previews_retained BEFORE DELETE ON benchmark_action_previews BEGIN SELECT RAISE(ABORT,'retained_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_previews_no_replace BEFORE INSERT ON benchmark_action_previews WHEN EXISTS(SELECT 1 FROM benchmark_action_previews WHERE domain_preview_id=NEW.domain_preview_id OR command_id=NEW.command_id) BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_review_origins_immutable BEFORE UPDATE ON benchmark_action_review_origins BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_review_origins_retained BEFORE DELETE ON benchmark_action_review_origins BEGIN SELECT RAISE(ABORT,'retained_action_domain_evidence'); END;
CREATE TRIGGER benchmark_action_review_origins_no_replace BEFORE INSERT ON benchmark_action_review_origins WHEN EXISTS(SELECT 1 FROM benchmark_action_review_origins WHERE review_id=NEW.review_id) BEGIN SELECT RAISE(ABORT,'immutable_action_domain_evidence'); END;
DROP TRIGGER benchmark_already_committed;
CREATE TRIGGER benchmark_already_committed BEFORE UPDATE ON benchmark_steps
WHEN (OLD.operation_id IS NOT NULL OR EXISTS(SELECT 1 FROM ops_operations WHERE step_id=OLD.step_id AND (kind='benchmark_run' OR kind='action' AND EXISTS(SELECT 1 FROM benchmark_action_steps a JOIN action_operation_links l ON l.step_execution_id=a.step_execution_id WHERE a.step_id=OLD.step_id AND l.operation_id=ops_operations.operation_id))))
 AND (OLD.step_id IS NOT NEW.step_id OR OLD.run_id IS NOT NEW.run_id OR OLD.step_name IS NOT NEW.step_name
   OR OLD.depends_on_json IS NOT NEW.depends_on_json OR OLD.params_json IS NOT NEW.params_json OR OLD.parser_version IS NOT NEW.parser_version
   OR OLD.mandatory IS NOT NEW.mandatory OR OLD.revision IS NOT NEW.revision
   OR (OLD.operation_id IS NOT NULL AND OLD.operation_id IS NOT NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'benchmark_step_committed'); END;
DROP TRIGGER benchmark_result_source_is_bound;
CREATE TRIGGER benchmark_result_source_is_bound BEFORE INSERT ON benchmark_result_sources
WHEN NOT EXISTS (
 SELECT 1 FROM benchmark_results r
 JOIN benchmark_steps s ON r.step_id=s.step_id AND s.operation_id=r.operation_id
 JOIN ops_operations o ON o.operation_id=r.operation_id AND o.step_id=r.step_id AND (o.kind='benchmark_run' OR o.kind='action' AND EXISTS(SELECT 1 FROM benchmark_action_steps a JOIN action_operation_links l ON l.step_execution_id=a.step_execution_id WHERE a.step_id=s.step_id AND a.run_id=s.run_id AND l.operation_id=o.operation_id)) AND o.task_id=(SELECT task_id FROM benchmark_runs WHERE run_id=s.run_id)
 JOIN ops_operation_bindings b ON b.operation_id=o.operation_id
 WHERE r.result_id=NEW.result_id AND o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key
 AND o.remote_job_id=NEW.remote_job_id AND b.provider_revision=NEW.provider_revision AND NEW.observed_at>=o.created_at
)
BEGIN SELECT RAISE(ABORT,'benchmark_result_origin_required'); END;
CREATE TRIGGER benchmark_action_one_operation BEFORE INSERT ON ops_operations WHEN NEW.kind IN('benchmark_run','action') AND (EXISTS(SELECT 1 FROM ops_operations o WHERE o.step_id=NEW.step_id AND o.kind IN('benchmark_run','action')) OR NEW.kind='benchmark_run' AND EXISTS(SELECT 1 FROM benchmark_action_steps a WHERE a.step_id=NEW.step_id) OR NEW.kind='action' AND EXISTS(SELECT 1 FROM benchmark_steps s WHERE s.step_id=NEW.step_id) AND NOT EXISTS(SELECT 1 FROM benchmark_action_steps a JOIN benchmark_runs r ON r.run_id=a.run_id WHERE a.step_id=NEW.step_id AND NEW.operation_id='action-op:'||a.step_execution_id AND NEW.task_id=r.task_id)) BEGIN SELECT RAISE(ABORT,'benchmark_step_already_committed'); END;

CREATE TRIGGER benchmark_action_step_binding BEFORE INSERT ON benchmark_action_steps WHEN NOT EXISTS(SELECT 1 FROM benchmark_steps s JOIN benchmark_runs r ON r.run_id=s.run_id JOIN action_step_executions e ON e.step_execution_id=NEW.step_execution_id JOIN action_plans p ON p.plan_id=e.plan_id WHERE s.step_id=NEW.step_id AND s.run_id=NEW.run_id AND s.revision=NEW.step_revision AND p.benchmark_run_id=s.run_id AND p.task_id=r.task_id) BEGIN SELECT RAISE(ABORT,'benchmark_action_step_binding_required'); END;
CREATE TRIGGER benchmark_action_operation_identity BEFORE UPDATE ON ops_operations WHEN (OLD.kind='action' AND EXISTS(SELECT 1 FROM action_operation_links WHERE operation_id=OLD.operation_id) OR OLD.kind='benchmark_run' AND EXISTS(SELECT 1 FROM benchmark_steps WHERE operation_id=OLD.operation_id)) AND (NEW.step_id IS NOT OLD.step_id OR NEW.task_id IS NOT OLD.task_id) BEGIN SELECT RAISE(ABORT,'immutable_operation_domain'); END;
