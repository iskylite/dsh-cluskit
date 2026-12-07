-- A native result projection is immutable display evidence. The foreign-key
-- source retains the original provider, request, operation and recorded scope.
CREATE TABLE benchmark_chart_receipts (
 result_id TEXT PRIMARY KEY REFERENCES benchmark_result_sources(result_id) ON DELETE RESTRICT,
 observation_json TEXT NOT NULL CHECK (length(observation_json) BETWEEN 2 AND 262144 AND json_valid(observation_json)),
 recorded_at INTEGER NOT NULL
);
CREATE TRIGGER benchmark_chart_receipt_no_delete BEFORE DELETE ON benchmark_chart_receipts
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_receipt'); END;
CREATE TRIGGER benchmark_chart_receipt_no_replace BEFORE INSERT ON benchmark_chart_receipts
WHEN EXISTS (SELECT 1 FROM benchmark_chart_receipts WHERE result_id=NEW.result_id)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_receipt'); END;
CREATE TRIGGER benchmark_chart_receipt_no_update BEFORE UPDATE ON benchmark_chart_receipts
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_receipt'); END;

-- Chart progress is a read-only stream journal. It is not a settlement marker,
-- a coverage result, or permission to send a benchmark request.
CREATE TABLE benchmark_chart_samples (
 operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id) ON DELETE RESTRICT,
 sample_id TEXT NOT NULL,
 source_seq INTEGER NOT NULL CHECK (source_seq > 0),
 target_ref TEXT NOT NULL,
 packet_json TEXT NOT NULL CHECK (length(packet_json) BETWEEN 2 AND 262144 AND json_valid(packet_json)),
 PRIMARY KEY(operation_id,sample_id),
 UNIQUE(operation_id,source_seq)
);
CREATE TABLE benchmark_chart_cursors (
 operation_id TEXT PRIMARY KEY REFERENCES ops_operations(operation_id) ON DELETE CASCADE,
 next_seq INTEGER NOT NULL CHECK (next_seq > 0),
 terminal INTEGER NOT NULL CHECK (terminal IN (0,1)),
 sampled_at INTEGER NOT NULL,
 overflow INTEGER NOT NULL CHECK (overflow IN (0,1))
);
CREATE TRIGGER benchmark_chart_sample_no_delete BEFORE DELETE ON benchmark_chart_samples
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_sample'); END;
CREATE TRIGGER benchmark_chart_sample_no_replace BEFORE INSERT ON benchmark_chart_samples
WHEN EXISTS (SELECT 1 FROM benchmark_chart_samples WHERE operation_id=NEW.operation_id AND (sample_id=NEW.sample_id OR source_seq=NEW.source_seq))
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_sample'); END;
CREATE TRIGGER benchmark_chart_sample_no_update BEFORE UPDATE ON benchmark_chart_samples
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_chart_sample'); END;
