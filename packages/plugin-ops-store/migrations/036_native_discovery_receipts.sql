-- Derived only while receiving an original, native, single-IP read. Never
-- reconstruct this from candidate/observation counts or backfill old leases.
CREATE TABLE discovery_native_receipts (
  lease_id TEXT PRIMARY KEY NOT NULL REFERENCES discovery_scan_leases(lease_id)
    REFERENCES discovery_identity_batches(batch_id),
  receipt_json TEXT NOT NULL CHECK(length(CAST(receipt_json AS BLOB)) BETWEEN 1 AND 2048
    AND json_valid(receipt_json) AND json_extract(receipt_json,'$.version') IS 1),
  receipt_sha256 TEXT NOT NULL CHECK(length(receipt_sha256)=64 AND receipt_sha256 NOT GLOB '*[^0-9a-f]*')
);
-- Explicitly cover INSERT OR REPLACE even with recursive_triggers off.
CREATE TRIGGER discovery_native_receipt_once BEFORE INSERT ON discovery_native_receipts
 WHEN EXISTS(SELECT 1 FROM discovery_native_receipts WHERE lease_id=NEW.lease_id)
 OR NOT EXISTS(SELECT 1 FROM discovery_scan_leases l JOIN discovery_occurrences o USING(lease_id)
   WHERE l.lease_id=NEW.lease_id AND l.settled_at IS NOT NULL AND l.outcome_unknown=0
    AND l.submitted_at IS NOT NULL AND l.remote_scan_id IS NOT NULL AND o.finished_at=l.settled_at
    AND json_extract(l.binding_json,'$.kind')='inband_ssh'
    AND json_extract(l.binding_json,'$.originGeneration')>0
    AND json_extract(l.binding_json,'$.selection') IS NULL)
 BEGIN SELECT RAISE(ABORT,'native_receipt_unbound_or_duplicate'); END;
CREATE TRIGGER discovery_native_receipt_update BEFORE UPDATE ON discovery_native_receipts
 BEGIN SELECT RAISE(ABORT,'native_receipt_immutable'); END;
CREATE TRIGGER discovery_native_receipt_delete BEFORE DELETE ON discovery_native_receipts
 BEGIN SELECT RAISE(ABORT,'native_receipt_immutable'); END;
