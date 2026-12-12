-- Immutable B04 observations, separate from a permission or device operation.
CREATE TABLE configuration_change_reads (
 read_id TEXT PRIMARY KEY,
 draft_receipt_key TEXT NOT NULL REFERENCES action_owner_receipts(request_key),
 object_ref TEXT NOT NULL,
 read_kind TEXT NOT NULL CHECK(read_kind IN ('drain')),
 generation INTEGER NOT NULL CHECK(generation>0),
 scope_digest TEXT NOT NULL,
 observed_at INTEGER NOT NULL CHECK(observed_at>0),
 recorded_at INTEGER NOT NULL CHECK(recorded_at>=observed_at),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object')
) STRICT;
CREATE TRIGGER configuration_change_reads_scope BEFORE INSERT ON configuration_change_reads WHEN NOT EXISTS(
 SELECT 1 FROM action_owner_receipts WHERE request_key=NEW.draft_receipt_key AND kind='configuration_draft_v1'
 AND json_extract(result_json,'$.plan.generation')=NEW.generation AND json_extract(result_json,'$.plan.scopeDigest')=NEW.scope_digest
 AND EXISTS(SELECT 1 FROM json_each(result_json,'$.plan.draft.batches') b, json_each(b.value,'$.targets') t
  WHERE json_extract(t.value,'$.objectRef')=NEW.object_ref)
) BEGIN SELECT RAISE(ABORT,'configuration_change_read_scope_changed'); END;
CREATE TRIGGER configuration_change_reads_immutable BEFORE UPDATE ON configuration_change_reads BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_change_reads_no_replace BEFORE INSERT ON configuration_change_reads WHEN EXISTS(SELECT 1 FROM configuration_change_reads WHERE read_id=NEW.read_id) BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
CREATE TRIGGER configuration_change_reads_retained BEFORE DELETE ON configuration_change_reads BEGIN SELECT RAISE(ABORT,'immutable_configuration_evidence'); END;
