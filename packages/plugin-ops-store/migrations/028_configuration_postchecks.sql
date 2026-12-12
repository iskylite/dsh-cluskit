-- Independent evidence after a typed configuration operation; not authority to dispatch.
CREATE TABLE configuration_postchecks (
 postcheck_id TEXT PRIMARY KEY,
 draft_receipt_key TEXT NOT NULL REFERENCES action_owner_receipts(request_key),
 operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),
 exit_receipt_id TEXT NOT NULL REFERENCES ops_effect_receipts(receipt_id),
 object_ref TEXT NOT NULL, physical_key TEXT NOT NULL,
 generation INTEGER NOT NULL CHECK(generation>0),
 from_revision TEXT NOT NULL, configuration_revision TEXT NOT NULL CHECK(configuration_revision<>from_revision),
 intent_digest TEXT NOT NULL, observed_at INTEGER NOT NULL CHECK(observed_at>0),
 recorded_at INTEGER NOT NULL CHECK(recorded_at>=observed_at),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object')
) STRICT;
CREATE TRIGGER configuration_postchecks_scope BEFORE INSERT ON configuration_postchecks WHEN NOT EXISTS (
 SELECT 1 FROM action_owner_receipts d
 JOIN ops_operations o ON o.operation_id=NEW.operation_id
 JOIN ops_effect_receipts e ON e.receipt_id=NEW.exit_receipt_id AND e.operation_id=o.operation_id
 JOIN action_operation_links l ON l.operation_id=o.operation_id
 WHERE d.request_key=NEW.draft_receipt_key AND d.kind='configuration_draft_v1'
 AND json_extract(d.result_json,'$.plan.generation')=NEW.generation
 AND o.kind='action' AND o.generation=NEW.generation AND o.effect_state='completed'
 AND e.generation=o.generation AND e.provider_id=o.provider_id AND e.request_key=o.request_key AND e.remote_job_id=o.remote_job_id
 AND length(trim(e.remote_job_id))>0 AND e.remote_exit_verified=1 AND e.remote_execution_state='EXITED'
 AND length(e.remote_exit_generation)=32 AND e.remote_exit_generation NOT GLOB '*[^0123456789abcdef]*'
 AND e.outcome='completed' AND e.recovery_attempt_id IS NULL AND e.received_at<=NEW.observed_at
 AND json_extract(l.frozen_json,'$.binding.action')='configuration.install'
 AND json_extract(l.frozen_json,'$.domainPreflight.previewDigest')=json_extract(d.result_json,'$.plan.previewDigest')
 AND json_extract(l.frozen_json,'$.domainPreflight.artifactSha256')=json_extract(d.result_json,'$.plan.draft.artifact.sha256')
 AND json_array_length(l.frozen_json,'$.targetSnapshot.targets')=1
 AND json_extract(l.frozen_json,'$.targetSnapshot.targets[0].objectRef')=NEW.object_ref
 AND json_extract(l.frozen_json,'$.targetSnapshot.targets[0].physicalKey')=NEW.physical_key
 AND json_extract(l.frozen_json,'$.targetSnapshot.targets[0].configurationRevision')=NEW.from_revision
) BEGIN SELECT RAISE(ABORT,'configuration_postcheck_original_unproved'); END;
CREATE TRIGGER configuration_postchecks_immutable BEFORE UPDATE ON configuration_postchecks BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_postchecks_no_replace BEFORE INSERT ON configuration_postchecks WHEN EXISTS(SELECT 1 FROM configuration_postchecks WHERE postcheck_id=NEW.postcheck_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_postchecks_retained BEFORE DELETE ON configuration_postchecks BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
