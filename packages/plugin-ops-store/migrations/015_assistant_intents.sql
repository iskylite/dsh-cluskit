-- Rebuild the referenced parent under deferred FK checking, using its SAME name
-- before reinsertion so SQLite's deferred parent counters are balanced at COMMIT.
-- The v13/v14 source DDL remains unchanged and nonempty stores retain every ID.
PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE assistant_inputs_v14_copy AS SELECT * FROM assistant_inputs;
DROP TRIGGER assistant_terminal_releases_inputs;
DROP TRIGGER assistant_rebind_requires_settled;
DROP TABLE assistant_inputs;
CREATE TABLE assistant_inputs (
 input_id TEXT PRIMARY KEY, admission_id TEXT NOT NULL UNIQUE,
 trigger_id TEXT NOT NULL REFERENCES assistant_triggers(trigger_id), session_id TEXT NOT NULL,
 task_id TEXT REFERENCES tasks(id),
 state TEXT NOT NULL CHECK(state IN ('pending_route','assigned','readonly','handled')),
 admission_state TEXT NOT NULL CHECK(admission_state IN ('pending_route','assigned','readonly')),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 parent_input_id TEXT REFERENCES assistant_inputs(input_id), fragment_content TEXT,
 fragment_material_ids_json TEXT,
 CHECK((parent_input_id IS NULL AND fragment_content IS NULL AND fragment_material_ids_json IS NULL)
 OR (parent_input_id IS NOT NULL AND fragment_content IS NOT NULL AND json_valid(fragment_material_ids_json)))
);
INSERT INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,task_id,state,admission_state,created_at,updated_at)
 SELECT input_id,admission_id,trigger_id,session_id,task_id,state,admission_state,created_at,updated_at FROM assistant_inputs_v14_copy;
DROP TABLE assistant_inputs_v14_copy;
CREATE UNIQUE INDEX assistant_root_trigger ON assistant_inputs(trigger_id) WHERE parent_input_id IS NULL;
CREATE INDEX assistant_inputs_pending ON assistant_inputs(session_id,state,created_at,input_id);
CREATE INDEX assistant_input_parent ON assistant_inputs(parent_input_id,input_id);
CREATE TABLE assistant_intents (
 intent_id TEXT PRIMARY KEY, parent_input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 derived_input_id TEXT NOT NULL UNIQUE REFERENCES assistant_inputs(input_id),
 span_start INTEGER NOT NULL CHECK(span_start>=0), span_end INTEGER NOT NULL CHECK(span_end>span_start),
 quote TEXT NOT NULL, material_ids_json TEXT NOT NULL CHECK(json_valid(material_ids_json)),
 kind TEXT NOT NULL CHECK(kind IN ('accept','attach','query','control','revise','clarify','ignore','unavailable')),
 state TEXT NOT NULL CHECK(state IN ('pending','committed')), result_json TEXT,
 created_at INTEGER NOT NULL, committed_at INTEGER,
 UNIQUE(parent_input_id,span_start,span_end)
);
CREATE TABLE assistant_decision_proposals (
 proposal_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, request_key TEXT NOT NULL,
 params_digest TEXT NOT NULL, raw_json TEXT NOT NULL CHECK(json_valid(raw_json)), created_at INTEGER NOT NULL,
 UNIQUE(session_id,request_key,params_digest)
);
-- A stable intent can be handed back and later reassigned. Its first resolved
-- result is retained; each routing application is a separate immutable fact.
CREATE TABLE assistant_intent_decisions (
 routing_decision_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL REFERENCES assistant_intents(intent_id),
 batch_decision_id TEXT NOT NULL REFERENCES assistant_decisions(decision_id) DEFERRABLE INITIALLY DEFERRED,
 request_key TEXT NOT NULL, params_digest TEXT NOT NULL, result_json TEXT NOT NULL CHECK(json_valid(result_json)),
 disposition TEXT NOT NULL CHECK(disposition IN ('pending','committed')), created_at INTEGER NOT NULL,
 UNIQUE(intent_id,request_key)
);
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
CREATE TRIGGER assistant_fragment_identity BEFORE UPDATE ON assistant_inputs
 WHEN NEW.parent_input_id IS NOT OLD.parent_input_id OR NEW.fragment_content IS NOT OLD.fragment_content
 OR NEW.fragment_material_ids_json IS NOT OLD.fragment_material_ids_json OR NEW.trigger_id IS NOT OLD.trigger_id
 OR NEW.input_id IS NOT OLD.input_id OR NEW.admission_id IS NOT OLD.admission_id OR NEW.session_id IS NOT OLD.session_id
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_fragment'); END;
CREATE TRIGGER assistant_fragment_no_replace BEFORE INSERT ON assistant_inputs
 WHEN EXISTS(SELECT 1 FROM assistant_inputs WHERE input_id=NEW.input_id OR admission_id=NEW.admission_id)
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_fragment'); END;
CREATE TRIGGER assistant_proposal_immutable BEFORE UPDATE ON assistant_decision_proposals BEGIN SELECT RAISE(ABORT,'immutable_assistant_proposal'); END;
CREATE TRIGGER assistant_proposal_retained BEFORE DELETE ON assistant_decision_proposals BEGIN SELECT RAISE(ABORT,'retained_assistant_proposal'); END;
CREATE TRIGGER assistant_proposal_no_replace BEFORE INSERT ON assistant_decision_proposals
 WHEN EXISTS(SELECT 1 FROM assistant_decision_proposals WHERE proposal_id=NEW.proposal_id
 OR (session_id=NEW.session_id AND request_key=NEW.request_key AND params_digest=NEW.params_digest))
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_proposal'); END;
CREATE TRIGGER assistant_intent_decision_immutable BEFORE UPDATE ON assistant_intent_decisions BEGIN SELECT RAISE(ABORT,'immutable_assistant_intent_decision'); END;
CREATE TRIGGER assistant_intent_decision_retained BEFORE DELETE ON assistant_intent_decisions BEGIN SELECT RAISE(ABORT,'retained_assistant_intent_decision'); END;
CREATE TRIGGER assistant_intent_decision_no_replace BEFORE INSERT ON assistant_intent_decisions
 WHEN EXISTS(SELECT 1 FROM assistant_intent_decisions WHERE routing_decision_id=NEW.routing_decision_id
 OR (intent_id=NEW.intent_id AND request_key=NEW.request_key))
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_intent_decision'); END;
CREATE TRIGGER assistant_terminal_releases_inputs AFTER UPDATE OF status ON tasks
 WHEN NEW.status IN ('completed','cancelled') AND OLD.status NOT IN ('completed','cancelled')
 BEGIN
 UPDATE assistant_inputs SET state='handled',updated_at=NEW.updated_at
 WHERE state='assigned' AND task_id=NEW.id AND EXISTS (
  SELECT 1 FROM assistant_decisions d,json_each(d.results_json) result
  WHERE json_extract(result.value,'$.kind')='accept' AND json_extract(result.value,'$.taskId')=NEW.id
  AND json_extract(result.value,'$.inputId')=assistant_inputs.input_id
 );
 UPDATE assistant_input_ownership SET state='released',release_reason='task_ended',updated_at=NEW.updated_at
 WHERE task_id=NEW.id AND mode='own' AND state NOT IN ('handled','released','handback');
 UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=NEW.updated_at
 WHERE state='assigned' AND input_id IN (SELECT input_id FROM assistant_input_ownership WHERE task_id=NEW.id AND state='released')
 AND NOT EXISTS (SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('released','handback','handled'));
 END;
CREATE TRIGGER assistant_rebind_requires_settled BEFORE UPDATE OF assistant_session_id ON mcp_session_authority
 WHEN NEW.assistant_session_id<>OLD.assistant_session_id AND (
 EXISTS(SELECT 1 FROM assistant_inputs WHERE session_id=OLD.assistant_session_id AND state IN ('pending_route','assigned'))
 OR EXISTS(SELECT 1 FROM assistant_route_batches WHERE session_id=OLD.assistant_session_id AND state<>'committed')
 OR EXISTS(SELECT 1 FROM assistant_projection_outbox WHERE session_id=OLD.assistant_session_id AND projected_at IS NULL)
 ) BEGIN SELECT RAISE(ABORT,'assistant_rebind_pending'); END;
