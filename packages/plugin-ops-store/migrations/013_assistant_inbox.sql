-- The public assistant entry commits input before any model is selected or sent.
CREATE TABLE assistant_sources (
 source_id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind='owner_ui'), actor TEXT NOT NULL CHECK(actor='owner'),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 config_revision INTEGER NOT NULL DEFAULT 1 CHECK(config_revision>0),
 cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor>=0), created_at INTEGER NOT NULL
);
CREATE TABLE assistant_threads (
 thread_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES assistant_sources(source_id),
 task_id TEXT REFERENCES tasks(id), sequence INTEGER NOT NULL DEFAULT 0 CHECK(sequence>=0)
);
CREATE TABLE assistant_triggers (
 trigger_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES assistant_sources(source_id),
 event_id TEXT NOT NULL, payload_digest TEXT NOT NULL, payload_json TEXT NOT NULL,
 thread_id TEXT NOT NULL REFERENCES assistant_threads(thread_id), sequence INTEGER NOT NULL,
 received_at INTEGER NOT NULL, UNIQUE(source_id,event_id), UNIQUE(thread_id,sequence)
);
CREATE TABLE assistant_input_conflicts (
 conflict_id TEXT PRIMARY KEY, trigger_id TEXT NOT NULL REFERENCES assistant_triggers(trigger_id),
 payload_digest TEXT NOT NULL, payload_json TEXT NOT NULL, received_at INTEGER NOT NULL,
 UNIQUE(trigger_id,payload_digest)
);
CREATE TABLE assistant_inputs (
 input_id TEXT PRIMARY KEY, admission_id TEXT NOT NULL UNIQUE,
 trigger_id TEXT NOT NULL UNIQUE REFERENCES assistant_triggers(trigger_id), session_id TEXT NOT NULL,
 task_id TEXT REFERENCES tasks(id),
 state TEXT NOT NULL CHECK(state IN ('pending_route','assigned','readonly','handled')),
 admission_state TEXT NOT NULL CHECK(admission_state IN ('pending_route','assigned','readonly')),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX assistant_inputs_pending ON assistant_inputs(session_id,state,created_at,input_id);
CREATE TABLE assistant_input_ownership (
 input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id), task_id TEXT NOT NULL REFERENCES tasks(id),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0), mode TEXT NOT NULL CHECK(mode IN ('own','context')),
 state TEXT NOT NULL CHECK(state IN ('assigned','delivered','included','handled','released','handback')),
 task_revision INTEGER NOT NULL, control_revision INTEGER NOT NULL,
 release_reason TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(input_id,task_id)
);
CREATE TABLE assistant_route_batches (
 batch_id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL UNIQUE, request_key TEXT NOT NULL UNIQUE,
 session_id TEXT NOT NULL, route_ref TEXT NOT NULL, policy_revision INTEGER NOT NULL,
 generation INTEGER NOT NULL,
 manifest_json TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','result_stored','committed')),
 raw_text TEXT, error TEXT, created_at INTEGER NOT NULL, result_at INTEGER, committed_at INTEGER
);
CREATE TABLE assistant_route_batch_inputs (
 batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id),
 input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id), ordinal INTEGER NOT NULL,
 PRIMARY KEY(batch_id,ordinal)
);
CREATE TABLE assistant_decisions (
 decision_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE,
 params_digest TEXT NOT NULL, results_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE assistant_projection_outbox (
 projection_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
 input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id), message_id TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('input','reply')), content TEXT NOT NULL,
 created_at INTEGER NOT NULL, projected_at INTEGER
);
CREATE INDEX assistant_projection_pending ON assistant_projection_outbox(session_id,projected_at,created_at);
CREATE TRIGGER assistant_trigger_immutable BEFORE UPDATE ON assistant_triggers BEGIN
 SELECT RAISE(ABORT,'immutable_assistant_trigger'); END;
CREATE TRIGGER assistant_trigger_retained BEFORE DELETE ON assistant_triggers BEGIN
 SELECT RAISE(ABORT,'retained_assistant_trigger'); END;
CREATE TRIGGER assistant_trigger_no_replace BEFORE INSERT ON assistant_triggers
 WHEN EXISTS(SELECT 1 FROM assistant_triggers WHERE trigger_id=NEW.trigger_id OR (source_id=NEW.source_id AND event_id=NEW.event_id))
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_trigger'); END;
CREATE TRIGGER assistant_decision_immutable BEFORE UPDATE ON assistant_decisions BEGIN
 SELECT RAISE(ABORT,'immutable_assistant_decision'); END;
CREATE TRIGGER assistant_decision_retained BEFORE DELETE ON assistant_decisions BEGIN
 SELECT RAISE(ABORT,'retained_assistant_decision'); END;
CREATE TRIGGER assistant_decision_no_replace BEFORE INSERT ON assistant_decisions
 WHEN EXISTS(SELECT 1 FROM assistant_decisions WHERE decision_id=NEW.decision_id OR request_key=NEW.request_key)
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_decision'); END;
CREATE TRIGGER assistant_projection_identity BEFORE UPDATE ON assistant_projection_outbox
 WHEN NEW.projection_id<>OLD.projection_id OR NEW.session_id<>OLD.session_id OR NEW.input_id<>OLD.input_id
 OR NEW.message_id<>OLD.message_id OR NEW.kind<>OLD.kind OR NEW.content<>OLD.content OR NEW.created_at<>OLD.created_at
 OR (OLD.projected_at IS NOT NULL AND NEW.projected_at IS NOT OLD.projected_at)
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_projection'); END;
-- Ended tasks relinquish unread work; no Session writer is needed to retain the successor.
CREATE TRIGGER assistant_terminal_releases_inputs AFTER UPDATE OF status ON tasks
 WHEN NEW.status IN ('completed','cancelled') AND OLD.status NOT IN ('completed','cancelled')
 BEGIN
 -- A terminal task settles its original accepted delegation even if no Worker
 -- has consumed it. Only unread supplements are handed back for judgment.
 UPDATE assistant_inputs SET state='handled',updated_at=NEW.updated_at
 WHERE state='assigned' AND task_id=NEW.id AND EXISTS (
  SELECT 1 FROM assistant_decisions d,json_each(d.results_json) result
  WHERE json_extract(result.value,'$.kind')='accept'
  AND json_extract(result.value,'$.taskId')=NEW.id
  AND json_extract(result.value,'$.inputId')=assistant_inputs.input_id
 );
 UPDATE assistant_input_ownership SET state='released',release_reason='task_ended',updated_at=NEW.updated_at
 WHERE task_id=NEW.id AND mode='own' AND state NOT IN ('handled','released','handback');
 UPDATE assistant_inputs SET state='pending_route',task_id=NULL,updated_at=NEW.updated_at
 WHERE state='assigned' AND input_id IN (SELECT input_id FROM assistant_input_ownership WHERE task_id=NEW.id AND state='released')
 AND NOT EXISTS (SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=assistant_inputs.input_id AND o.mode='own' AND o.state NOT IN ('released','handback','handled'));
 END;
CREATE TRIGGER assistant_batch_identity BEFORE UPDATE ON assistant_route_batches
 WHEN NEW.batch_id IS NOT OLD.batch_id OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.request_key IS NOT OLD.request_key
 OR NEW.session_id IS NOT OLD.session_id OR NEW.route_ref IS NOT OLD.route_ref OR NEW.policy_revision IS NOT OLD.policy_revision
 OR NEW.generation IS NOT OLD.generation OR NEW.manifest_json IS NOT OLD.manifest_json OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state<>'prepared' AND (NEW.raw_text IS NOT OLD.raw_text OR NEW.error IS NOT OLD.error OR NEW.result_at IS NOT OLD.result_at))
 OR (OLD.state='committed' AND (NEW.state IS NOT OLD.state OR NEW.committed_at IS NOT OLD.committed_at))
 OR (OLD.state='prepared' AND NEW.state<>'result_stored') OR (OLD.state='result_stored' AND NEW.state<>'committed')
 BEGIN SELECT RAISE(ABORT,'immutable_assistant_batch'); END;
-- Until logical assistant identity and display rebinding are separate, prevent
-- detaching any unresolved business input or projection from its only entrance.
CREATE TRIGGER assistant_rebind_requires_settled BEFORE UPDATE OF assistant_session_id ON mcp_session_authority
 WHEN NEW.assistant_session_id<>OLD.assistant_session_id AND (
 EXISTS(SELECT 1 FROM assistant_inputs WHERE session_id=OLD.assistant_session_id AND state IN ('pending_route','assigned'))
 OR EXISTS(SELECT 1 FROM assistant_route_batches WHERE session_id=OLD.assistant_session_id AND state<>'committed')
 OR EXISTS(SELECT 1 FROM assistant_projection_outbox WHERE session_id=OLD.assistant_session_id AND projected_at IS NULL)
 )
 BEGIN SELECT RAISE(ABORT,'assistant_rebind_pending'); END;
