-- Rebuild the same referenced parent with deferred checks. Restoring every ID
-- before commit keeps assistant_intent_decisions and historical receipts intact.
PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE assistant_intents_v37 AS SELECT * FROM assistant_intents;
DROP TABLE assistant_intents;
CREATE TABLE assistant_intents (
 intent_id TEXT PRIMARY KEY, parent_input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 derived_input_id TEXT NOT NULL UNIQUE REFERENCES assistant_inputs(input_id),
 span_start INTEGER NOT NULL CHECK(span_start>=0), span_end INTEGER NOT NULL CHECK(span_end>span_start),
 quote TEXT NOT NULL, material_ids_json TEXT NOT NULL CHECK(json_valid(material_ids_json)),
 kind TEXT NOT NULL CHECK(kind IN ('accept','attach','query','control','revise','clarify','ignore','unavailable','reply','answer')),
 state TEXT NOT NULL CHECK(state IN ('pending','committed')), result_json TEXT,
 created_at INTEGER NOT NULL, committed_at INTEGER,
 UNIQUE(parent_input_id,span_start,span_end)
);
INSERT INTO assistant_intents SELECT * FROM assistant_intents_v37;
DROP TABLE assistant_intents_v37;
CREATE TRIGGER assistant_intent_identity BEFORE UPDATE ON assistant_intents
 WHEN NEW.intent_id IS NOT OLD.intent_id OR NEW.parent_input_id IS NOT OLD.parent_input_id OR NEW.derived_input_id IS NOT OLD.derived_input_id
 OR NEW.span_start IS NOT OLD.span_start OR NEW.span_end IS NOT OLD.span_end OR NEW.quote IS NOT OLD.quote
 OR NEW.material_ids_json IS NOT OLD.material_ids_json OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state='committed' AND (NEW.state IS NOT OLD.state OR NEW.kind IS NOT OLD.kind OR NEW.result_json IS NOT OLD.result_json OR NEW.committed_at IS NOT OLD.committed_at))
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_intent'); END;
CREATE TRIGGER assistant_intent_retained BEFORE DELETE ON assistant_intents BEGIN SELECT RAISE(ABORT,'retained_assistant_intent'); END;
CREATE TRIGGER assistant_intent_no_replace BEFORE INSERT ON assistant_intents
 WHEN EXISTS(SELECT 1 FROM assistant_intents WHERE intent_id=NEW.intent_id OR derived_input_id=NEW.derived_input_id
 OR (parent_input_id=NEW.parent_input_id AND span_start=NEW.span_start AND span_end=NEW.span_end))
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_intent'); END;
