PRAGMA defer_foreign_keys=ON;
CREATE TABLE configuration_plans (
 configuration_plan_id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
 draft_receipt_key TEXT NOT NULL UNIQUE REFERENCES action_owner_receipts(request_key),
 generation INTEGER NOT NULL CHECK(generation>0), evidence_digest TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), control_revision INTEGER NOT NULL CHECK(control_revision>0), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE configuration_steps (
 step_id TEXT PRIMARY KEY, configuration_plan_id TEXT NOT NULL REFERENCES configuration_plans(configuration_plan_id),
 object_ref TEXT NOT NULL, physical_key TEXT NOT NULL, configuration_revision TEXT NOT NULL,
 batch_no INTEGER NOT NULL CHECK(batch_no>=0), step_revision INTEGER NOT NULL CHECK(step_revision>0),
 operation_id TEXT UNIQUE REFERENCES ops_operations(operation_id), UNIQUE(configuration_plan_id,object_ref)
) STRICT;
CREATE TEMP TABLE configuration29_saved_plans AS SELECT rowid AS old_rowid,* FROM action_plans;
DROP TABLE action_plans;
CREATE TABLE action_plans(plan_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),contract_revision INTEGER NOT NULL,
 assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),head_revision INTEGER NOT NULL,
 primary_group_id TEXT REFERENCES run_wait_groups(group_id),created_at INTEGER NOT NULL,benchmark_run_id TEXT REFERENCES benchmark_runs(run_id),
 serving_plan_id TEXT REFERENCES serving_plans(serving_plan_id),configuration_plan_id TEXT REFERENCES configuration_plans(configuration_plan_id),
 UNIQUE(task_id),CHECK((primary_group_id IS NOT NULL)+(benchmark_run_id IS NOT NULL)+(serving_plan_id IS NOT NULL)+(configuration_plan_id IS NOT NULL)=1));
INSERT INTO action_plans(rowid,plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at,benchmark_run_id,serving_plan_id)
 SELECT * FROM configuration29_saved_plans;
CREATE TRIGGER action_plan_identity BEFORE UPDATE ON action_plans WHEN NEW.plan_id IS NOT OLD.plan_id OR NEW.task_id IS NOT OLD.task_id
 OR NEW.assistant_id IS NOT OLD.assistant_id OR NEW.benchmark_run_id IS NOT OLD.benchmark_run_id OR NEW.serving_plan_id IS NOT OLD.serving_plan_id
 OR NEW.configuration_plan_id IS NOT OLD.configuration_plan_id OR NEW.created_at IS NOT OLD.created_at OR NEW.head_revision<>OLD.head_revision+1
 BEGIN SELECT RAISE(ABORT,'immutable_action_plan'); END;
CREATE TRIGGER action_plans_retained BEFORE DELETE ON action_plans BEGIN SELECT RAISE(ABORT,'retained_action_evidence'); END;
CREATE TRIGGER action_plans_no_replace BEFORE INSERT ON action_plans WHEN EXISTS(SELECT 1 FROM action_plans WHERE plan_id=NEW.plan_id OR task_id=NEW.task_id)
 BEGIN SELECT RAISE(ABORT,'immutable_action_evidence'); END;
CREATE TEMP TABLE configuration29_plan_check(ok INTEGER CHECK(ok=1));
INSERT INTO configuration29_plan_check SELECT CASE WHEN EXISTS(
 SELECT * FROM configuration29_saved_plans EXCEPT SELECT rowid,plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at,benchmark_run_id,serving_plan_id FROM action_plans
) THEN 0 ELSE 1 END;
DROP TABLE configuration29_plan_check;
DROP TABLE configuration29_saved_plans;
CREATE TABLE configuration_action_steps (
 step_id TEXT PRIMARY KEY REFERENCES configuration_steps(step_id),step_execution_id TEXT NOT NULL UNIQUE REFERENCES action_step_executions(step_execution_id),
 configuration_plan_id TEXT NOT NULL REFERENCES configuration_plans(configuration_plan_id),
 preflight_json TEXT NOT NULL CHECK(json_valid(preflight_json)),preflight_hash TEXT NOT NULL,step_revision INTEGER NOT NULL,created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE configuration_action_previews (
 domain_preview_id TEXT PRIMARY KEY,command_id TEXT NOT NULL UNIQUE REFERENCES action_owner_commands(command_id),
 review_id TEXT NOT NULL REFERENCES action_reviews(review_id),snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),snapshot_digest TEXT NOT NULL,
 domain_digest TEXT NOT NULL,result_json TEXT NOT NULL CHECK(json_valid(result_json)),created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE configuration_action_review_origins (
 review_id TEXT PRIMARY KEY REFERENCES action_reviews(review_id),origin_review_id TEXT NOT NULL REFERENCES action_reviews(review_id),
 configuration_plan_id TEXT NOT NULL REFERENCES configuration_plans(configuration_plan_id)
) STRICT;
CREATE TRIGGER configuration_plan_scope BEFORE INSERT ON configuration_plans WHEN NOT EXISTS (
 SELECT 1 FROM action_owner_receipts a JOIN tasks t ON t.id=NEW.task_id
 WHERE a.request_key=NEW.draft_receipt_key AND a.kind='configuration_draft_v1'
 AND json_extract(a.result_json,'$.plan.generation')=NEW.generation
 AND json_extract(a.result_json,'$.evidence.evidenceDigest')=NEW.evidence_digest
 AND t.task_kind='general'
) BEGIN SELECT RAISE(ABORT,'configuration_action_plan_scope_changed'); END;
CREATE TRIGGER configuration_step_scope BEFORE INSERT ON configuration_steps WHEN NOT EXISTS (
 SELECT 1 FROM configuration_plans p JOIN action_owner_receipts a ON a.request_key=p.draft_receipt_key,
 json_each(a.result_json,'$.plan.draft.batches') b,json_each(b.value,'$.targets') t
 WHERE p.configuration_plan_id=NEW.configuration_plan_id AND json_extract(b.value,'$.batch')=NEW.batch_no
 AND json_extract(t.value,'$.objectRef')=NEW.object_ref AND json_extract(t.value,'$.physicalKey')=NEW.physical_key
 AND json_extract(t.value,'$.configurationRevision')=NEW.configuration_revision
) BEGIN SELECT RAISE(ABORT,'configuration_action_step_scope_changed'); END;
CREATE TRIGGER configuration_action_step_binding BEFORE INSERT ON configuration_action_steps WHEN NOT EXISTS(
 SELECT 1 FROM configuration_steps s JOIN configuration_plans r USING(configuration_plan_id)
 JOIN action_step_executions e ON e.step_execution_id=NEW.step_execution_id JOIN action_plans p ON p.plan_id=e.plan_id
 WHERE s.step_id=NEW.step_id AND s.configuration_plan_id=NEW.configuration_plan_id AND s.step_revision=NEW.step_revision
 AND p.configuration_plan_id=r.configuration_plan_id AND p.task_id=r.task_id
) BEGIN SELECT RAISE(ABORT,'configuration_action_step_binding_required'); END;
CREATE TRIGGER configuration_plan_identity BEFORE UPDATE ON configuration_plans WHEN NEW.configuration_plan_id IS NOT OLD.configuration_plan_id
 OR NEW.task_id IS NOT OLD.task_id OR NEW.draft_receipt_key IS NOT OLD.draft_receipt_key OR NEW.generation IS NOT OLD.generation
 OR NEW.evidence_digest IS NOT OLD.evidence_digest OR NEW.created_at IS NOT OLD.created_at
 OR NEW.revision<OLD.revision OR NEW.control_revision<OLD.control_revision
 BEGIN SELECT RAISE(ABORT,'immutable_configuration_plan'); END;
CREATE TRIGGER configuration_step_identity BEFORE UPDATE ON configuration_steps WHEN NEW.step_id IS NOT OLD.step_id
 OR NEW.configuration_plan_id IS NOT OLD.configuration_plan_id OR NEW.object_ref IS NOT OLD.object_ref OR NEW.physical_key IS NOT OLD.physical_key
 OR NEW.configuration_revision IS NOT OLD.configuration_revision OR NEW.batch_no IS NOT OLD.batch_no
 OR NEW.step_revision<OLD.step_revision OR (OLD.operation_id IS NOT NULL AND NEW.operation_id IS NOT OLD.operation_id)
 BEGIN SELECT RAISE(ABORT,'immutable_configuration_step'); END;
CREATE TRIGGER configuration_plans_retained BEFORE DELETE ON configuration_plans BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_plans_no_replace BEFORE INSERT ON configuration_plans WHEN EXISTS(SELECT 1 FROM configuration_plans WHERE configuration_plan_id=NEW.configuration_plan_id OR task_id=NEW.task_id OR draft_receipt_key=NEW.draft_receipt_key) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_steps_retained BEFORE DELETE ON configuration_steps BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_steps_no_replace BEFORE INSERT ON configuration_steps WHEN EXISTS(SELECT 1 FROM configuration_steps WHERE step_id=NEW.step_id OR (configuration_plan_id=NEW.configuration_plan_id AND object_ref=NEW.object_ref) OR operation_id=NEW.operation_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_steps_retained BEFORE DELETE ON configuration_action_steps BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_steps_no_replace BEFORE INSERT ON configuration_action_steps WHEN EXISTS(SELECT 1 FROM configuration_action_steps WHERE step_id=NEW.step_id OR step_execution_id=NEW.step_execution_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_steps_immutable BEFORE UPDATE ON configuration_action_steps BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_previews_retained BEFORE DELETE ON configuration_action_previews BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_previews_no_replace BEFORE INSERT ON configuration_action_previews WHEN EXISTS(SELECT 1 FROM configuration_action_previews WHERE domain_preview_id=NEW.domain_preview_id OR command_id=NEW.command_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_previews_immutable BEFORE UPDATE ON configuration_action_previews BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_review_origins_retained BEFORE DELETE ON configuration_action_review_origins BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_review_origins_no_replace BEFORE INSERT ON configuration_action_review_origins WHEN EXISTS(SELECT 1 FROM configuration_action_review_origins WHERE review_id=NEW.review_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_review_origins_immutable BEFORE UPDATE ON configuration_action_review_origins BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_action_plan_binding BEFORE INSERT ON action_plans WHEN NEW.configuration_plan_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM configuration_plans WHERE configuration_plan_id=NEW.configuration_plan_id AND task_id=NEW.task_id
) BEGIN SELECT RAISE(ABORT,'configuration_action_plan_scope_changed'); END;
