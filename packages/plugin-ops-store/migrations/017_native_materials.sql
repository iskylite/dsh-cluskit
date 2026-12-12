CREATE TABLE rsi_material_sources (
 material_id TEXT PRIMARY KEY REFERENCES materials(material_id), source_json TEXT NOT NULL CHECK(json_valid(source_json)),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64)
);
CREATE TABLE rsi_material_batches (
 request_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, generation INTEGER NOT NULL,
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64), material_ids_json TEXT NOT NULL CHECK(json_valid(material_ids_json)),
 state TEXT NOT NULL CHECK(state IN ('prepared','applied')), created_at INTEGER NOT NULL
);
CREATE TRIGGER native_material_source_immutable BEFORE UPDATE ON rsi_material_sources BEGIN SELECT RAISE(ABORT,'immutable_native_material_source'); END;
CREATE TRIGGER native_material_source_retained BEFORE DELETE ON rsi_material_sources BEGIN SELECT RAISE(ABORT,'retained_native_material_source'); END;
CREATE TRIGGER native_material_source_no_replace BEFORE INSERT ON rsi_material_sources
 WHEN EXISTS(SELECT 1 FROM rsi_material_sources WHERE material_id=NEW.material_id)
 BEGIN SELECT RAISE(ABORT,'immutable_native_material_source'); END;
CREATE TRIGGER native_material_batch_identity BEFORE UPDATE ON rsi_material_batches
 WHEN NEW.request_key IS NOT OLD.request_key OR NEW.session_id IS NOT OLD.session_id OR NEW.generation IS NOT OLD.generation
 OR NEW.input_digest IS NOT OLD.input_digest OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state='applied' AND (NEW.state IS NOT OLD.state OR NEW.material_ids_json IS NOT OLD.material_ids_json))
 BEGIN SELECT RAISE(ABORT,'immutable_native_material_batch'); END;
CREATE TRIGGER native_material_batch_retained BEFORE DELETE ON rsi_material_batches BEGIN SELECT RAISE(ABORT,'retained_native_material_batch'); END;
CREATE TRIGGER native_material_batch_no_replace BEFORE INSERT ON rsi_material_batches
 WHEN EXISTS(SELECT 1 FROM rsi_material_batches WHERE request_key=NEW.request_key)
 BEGIN SELECT RAISE(ABORT,'immutable_native_material_batch'); END;
