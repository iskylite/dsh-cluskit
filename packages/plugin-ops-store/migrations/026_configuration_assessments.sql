-- Add-only history: no operations, scheduling, or physical holds.
CREATE TABLE configuration_baselines (
 owner_id TEXT NOT NULL, baseline_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 expected_json TEXT NOT NULL CHECK(json_valid(expected_json) AND json_type(expected_json)='object'),
 published_at INTEGER NOT NULL CHECK(published_at>0),
 PRIMARY KEY(owner_id,baseline_id,version)
) STRICT;
CREATE TABLE configuration_assessments (
 owner_id TEXT NOT NULL, request_key TEXT NOT NULL, intent_digest TEXT NOT NULL,
 baseline_id TEXT NOT NULL, baseline_version INTEGER NOT NULL,
 scope_digest TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
 evaluated_at INTEGER NOT NULL CHECK(evaluated_at>0),
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json) AND json_type(receipt_json)='object'),
 PRIMARY KEY(owner_id,request_key),
 FOREIGN KEY(owner_id,baseline_id,baseline_version) REFERENCES configuration_baselines(owner_id,baseline_id,version)
) STRICT;
CREATE TRIGGER configuration_assessments_immutable BEFORE UPDATE ON configuration_assessments BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_assessments_no_replace BEFORE INSERT ON configuration_assessments WHEN EXISTS(SELECT 1 FROM configuration_assessments WHERE owner_id=NEW.owner_id AND request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_assessments_retained BEFORE DELETE ON configuration_assessments BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_baselines_immutable BEFORE UPDATE ON configuration_baselines BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_baselines_no_replace BEFORE INSERT ON configuration_baselines WHEN EXISTS(SELECT 1 FROM configuration_baselines WHERE owner_id=NEW.owner_id AND baseline_id=NEW.baseline_id AND version=NEW.version) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_baselines_retained BEFORE DELETE ON configuration_baselines BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
