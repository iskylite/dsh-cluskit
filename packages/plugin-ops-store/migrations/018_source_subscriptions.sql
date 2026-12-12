PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE source_legacy_copy AS SELECT * FROM assistant_sources;
DROP TABLE assistant_sources;
CREATE TABLE assistant_sources (
 source_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('owner_ui','operation_receipt','health','schedule','internal_result')),
 actor TEXT NOT NULL CHECK((kind='owner_ui' AND actor='owner') OR (kind<>'owner_ui' AND actor='internal')),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),config_revision INTEGER NOT NULL DEFAULT 1 CHECK(config_revision>0),
 cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor>=0),created_at INTEGER NOT NULL
);
INSERT INTO assistant_sources SELECT * FROM source_legacy_copy;
DROP TABLE source_legacy_copy;
CREATE UNIQUE INDEX assistant_owner_source_session ON assistant_sources(session_id) WHERE kind='owner_ui';
ALTER TABLE run_inputs ADD COLUMN input_mode TEXT NOT NULL DEFAULT 'own' CHECK(input_mode IN ('own','context'));
CREATE TABLE source_ports (
 source_id TEXT PRIMARY KEY REFERENCES assistant_sources(source_id), session_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('operation_receipt','health','schedule','internal_result')),
 scope_json TEXT NOT NULL CHECK(json_valid(scope_json)), thread_id TEXT NOT NULL UNIQUE REFERENCES assistant_threads(thread_id),
 thread_ref TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('off','observe','auto')),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL CHECK(revision>0),
 generation INTEGER NOT NULL, cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor>=0), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(session_id,kind,scope_json)
);
CREATE TABLE source_events (
 event_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source_ports(source_id), external_event_id TEXT NOT NULL,
 source_revision TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence>0), position INTEGER NOT NULL,
 content TEXT NOT NULL, content_digest TEXT NOT NULL, raw_json TEXT NOT NULL, event_digest TEXT NOT NULL,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
 generation INTEGER NOT NULL, trigger_id TEXT NOT NULL UNIQUE REFERENCES assistant_triggers(trigger_id),
 input_id TEXT NOT NULL UNIQUE REFERENCES assistant_inputs(input_id), supersedes_event_id TEXT REFERENCES source_events(event_id),
 UNIQUE(source_id,external_event_id,source_revision), UNIQUE(source_id,sequence)
);
CREATE TABLE source_input_origins (
 input_id TEXT PRIMARY KEY REFERENCES assistant_inputs(input_id), event_id TEXT NOT NULL UNIQUE REFERENCES source_events(event_id),
 authority TEXT NOT NULL CHECK(authority='observation')
);
CREATE TABLE source_subscriptions (
 subscription_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source_ports(source_id), task_id TEXT NOT NULL REFERENCES tasks(id),
 mode TEXT NOT NULL CHECK(mode IN ('own','context')), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision>0), generation INTEGER NOT NULL,
 start_sequence INTEGER NOT NULL CHECK(start_sequence>=0), cursor_sequence INTEGER NOT NULL CHECK(cursor_sequence>=0),
 delivered_sequence INTEGER NOT NULL CHECK(delivered_sequence>=0), ack_sequence INTEGER NOT NULL CHECK(ack_sequence>=0),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(source_id,task_id,mode)
);
CREATE TABLE source_deliveries (
 delivery_id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES source_subscriptions(subscription_id),
 subscription_revision INTEGER NOT NULL, source_id TEXT NOT NULL REFERENCES source_ports(source_id), source_config_revision INTEGER NOT NULL,
 event_id TEXT NOT NULL REFERENCES source_events(event_id), input_id TEXT NOT NULL REFERENCES assistant_inputs(input_id),
 task_id TEXT NOT NULL REFERENCES tasks(id), input_mode TEXT NOT NULL CHECK(input_mode IN ('own','context')),
 sequence INTEGER NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','delivered','acknowledged','observed','inactive')),
 delivery_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, delivered_at INTEGER, acknowledged_at INTEGER,
 UNIQUE(subscription_id,subscription_revision,event_id)
);
CREATE INDEX source_delivery_pending ON source_deliveries(task_id,input_mode,state,sequence,delivery_id);
CREATE INDEX source_event_thread ON source_events(source_id,sequence);
-- Display rebinding still uses the legacy Session authority until stable
-- assistant identity is installed. Do not orphan a live machine source or a
-- background delivery merely because there is no pending owner input.
CREATE TRIGGER assistant_rebind_requires_sources_settled BEFORE UPDATE OF assistant_session_id ON mcp_session_authority
 WHEN NEW.assistant_session_id<>OLD.assistant_session_id AND (
 EXISTS(SELECT 1 FROM source_ports p WHERE p.session_id=OLD.assistant_session_id AND p.enabled=1)
 OR EXISTS(SELECT 1 FROM source_deliveries d JOIN source_ports p ON p.source_id=d.source_id
  WHERE p.session_id=OLD.assistant_session_id AND d.state IN ('queued','delivered'))
 )
 BEGIN SELECT RAISE(ABORT,'assistant_rebind_pending'); END;
CREATE TABLE source_quarantine (
 quarantine_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source_ports(source_id), position INTEGER NOT NULL,
 kind TEXT NOT NULL, reason TEXT NOT NULL, raw_json TEXT NOT NULL, raw_digest TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(source_id,position,kind,raw_digest)
);
CREATE TABLE source_ingest_batches (
 source_id TEXT NOT NULL REFERENCES source_ports(source_id), config_revision INTEGER NOT NULL, generation INTEGER NOT NULL,
 expected_cursor INTEGER NOT NULL, next_cursor INTEGER NOT NULL, params_digest TEXT NOT NULL, receipt_json TEXT NOT NULL,
 created_at INTEGER NOT NULL, PRIMARY KEY(source_id,config_revision,generation,expected_cursor,next_cursor)
);
CREATE TABLE source_owner_actions (
 request_key TEXT PRIMARY KEY, kind TEXT NOT NULL, params_digest TEXT NOT NULL,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE TABLE assistant_input_owner_actions (
 request_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, params_digest TEXT NOT NULL,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE TRIGGER source_port_binding BEFORE UPDATE ON source_ports
 WHEN NEW.source_id IS NOT OLD.source_id OR NEW.session_id IS NOT OLD.session_id OR NEW.kind IS NOT OLD.kind
 OR NEW.scope_json IS NOT OLD.scope_json OR NEW.thread_id IS NOT OLD.thread_id OR NEW.thread_ref IS NOT OLD.thread_ref
 OR NEW.created_at IS NOT OLD.created_at OR NEW.revision<OLD.revision OR NEW.cursor<OLD.cursor
 OR ((NEW.mode IS NOT OLD.mode OR NEW.enabled IS NOT OLD.enabled OR NEW.generation IS NOT OLD.generation) AND NEW.revision<=OLD.revision)
 BEGIN SELECT RAISE(ABORT,'immutable_source_binding'); END;
CREATE TRIGGER source_event_immutable BEFORE UPDATE ON source_events BEGIN SELECT RAISE(ABORT,'immutable_source_event'); END;
CREATE TRIGGER source_event_retained BEFORE DELETE ON source_events BEGIN SELECT RAISE(ABORT,'retained_source_event'); END;
CREATE TRIGGER source_event_no_replace BEFORE INSERT ON source_events
 WHEN EXISTS(SELECT 1 FROM source_events WHERE event_id=NEW.event_id OR (source_id=NEW.source_id AND external_event_id=NEW.external_event_id AND source_revision=NEW.source_revision))
 BEGIN SELECT RAISE(ABORT,'immutable_source_event'); END;
CREATE TRIGGER source_origin_immutable BEFORE UPDATE ON source_input_origins BEGIN SELECT RAISE(ABORT,'immutable_source_origin'); END;
CREATE TRIGGER source_origin_retained BEFORE DELETE ON source_input_origins BEGIN SELECT RAISE(ABORT,'retained_source_origin'); END;
CREATE TRIGGER source_delivery_binding BEFORE UPDATE ON source_deliveries
 WHEN NEW.delivery_id IS NOT OLD.delivery_id OR NEW.subscription_id IS NOT OLD.subscription_id OR NEW.subscription_revision IS NOT OLD.subscription_revision
 OR NEW.source_id IS NOT OLD.source_id OR NEW.source_config_revision IS NOT OLD.source_config_revision OR NEW.event_id IS NOT OLD.event_id
 OR NEW.input_id IS NOT OLD.input_id OR NEW.task_id IS NOT OLD.task_id OR NEW.input_mode IS NOT OLD.input_mode
 OR NEW.sequence IS NOT OLD.sequence OR NEW.generation IS NOT OLD.generation OR NEW.delivery_key IS NOT OLD.delivery_key
 OR (OLD.state IN ('acknowledged','observed','inactive') AND NEW.state IS NOT OLD.state)
 BEGIN SELECT RAISE(ABORT,'immutable_source_delivery'); END;
CREATE TRIGGER source_batch_immutable BEFORE UPDATE ON source_ingest_batches BEGIN SELECT RAISE(ABORT,'immutable_source_batch'); END;
CREATE TRIGGER source_batch_retained BEFORE DELETE ON source_ingest_batches BEGIN SELECT RAISE(ABORT,'retained_source_batch'); END;
CREATE TRIGGER source_owner_action_immutable BEFORE UPDATE ON source_owner_actions BEGIN SELECT RAISE(ABORT,'immutable_source_owner_action'); END;
CREATE TRIGGER source_owner_action_retained BEFORE DELETE ON source_owner_actions BEGIN SELECT RAISE(ABORT,'retained_source_owner_action'); END;
CREATE TRIGGER input_owner_action_immutable BEFORE UPDATE ON assistant_input_owner_actions BEGIN SELECT RAISE(ABORT,'immutable_input_owner_action'); END;
CREATE TRIGGER input_owner_action_retained BEFORE DELETE ON assistant_input_owner_actions BEGIN SELECT RAISE(ABORT,'retained_input_owner_action'); END;

CREATE TRIGGER source_ownership_closed AFTER UPDATE OF state ON assistant_input_ownership
 WHEN NEW.mode='own' AND NEW.state IN ('released','handback') AND OLD.state NOT IN ('released','handback')
 BEGIN
 UPDATE assistant_inputs SET state='handled',updated_at=NEW.updated_at WHERE input_id=NEW.input_id AND state='assigned'
 AND EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=NEW.input_id AND o.mode='own' AND o.state='handled')
 AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=NEW.input_id AND o.mode='own' AND o.state NOT IN ('handled','released','handback'));
 UPDATE source_deliveries SET state='inactive' WHERE input_id=NEW.input_id AND task_id=NEW.task_id AND input_mode='own' AND state IN ('queued','delivered');
 UPDATE source_subscriptions SET
 delivered_sequence=COALESCE((SELECT min(sequence)-1 FROM source_deliveries d WHERE d.subscription_id=source_subscriptions.subscription_id AND d.subscription_revision=source_subscriptions.revision AND state='queued'),cursor_sequence),
 ack_sequence=COALESCE((SELECT min(sequence)-1 FROM source_deliveries d WHERE d.subscription_id=source_subscriptions.subscription_id AND d.subscription_revision=source_subscriptions.revision AND state IN ('queued','delivered')),cursor_sequence)
 WHERE subscription_id IN (SELECT subscription_id FROM source_deliveries WHERE input_id=NEW.input_id AND task_id=NEW.task_id AND input_mode='own');
 END;

CREATE TRIGGER source_actor_binding BEFORE UPDATE ON assistant_sources
 WHEN NEW.source_id IS NOT OLD.source_id OR NEW.session_id IS NOT OLD.session_id OR NEW.kind IS NOT OLD.kind OR NEW.actor IS NOT OLD.actor OR NEW.created_at IS NOT OLD.created_at
 BEGIN SELECT RAISE(ABORT,'immutable_source_actor'); END;
CREATE TRIGGER source_actor_retained BEFORE DELETE ON assistant_sources BEGIN SELECT RAISE(ABORT,'retained_source_actor'); END;
CREATE TRIGGER source_delivery_retained BEFORE DELETE ON source_deliveries BEGIN SELECT RAISE(ABORT,'retained_source_delivery'); END;
CREATE TRIGGER source_quarantine_immutable BEFORE UPDATE ON source_quarantine BEGIN SELECT RAISE(ABORT,'immutable_source_quarantine'); END;
CREATE TRIGGER source_quarantine_retained BEFORE DELETE ON source_quarantine BEGIN SELECT RAISE(ABORT,'retained_source_quarantine'); END;

CREATE TRIGGER source_port_retained BEFORE DELETE ON source_ports BEGIN SELECT RAISE(ABORT,'retained_source_port'); END;
CREATE TRIGGER source_subscription_binding BEFORE UPDATE ON source_subscriptions
 WHEN NEW.subscription_id IS NOT OLD.subscription_id OR NEW.source_id IS NOT OLD.source_id OR NEW.task_id IS NOT OLD.task_id OR NEW.mode IS NOT OLD.mode OR NEW.created_at IS NOT OLD.created_at OR NEW.revision<OLD.revision
 OR ((NEW.enabled IS NOT OLD.enabled OR NEW.generation IS NOT OLD.generation OR NEW.start_sequence IS NOT OLD.start_sequence) AND NEW.revision<=OLD.revision)
 OR NEW.ack_sequence>NEW.delivered_sequence OR NEW.delivered_sequence>NEW.cursor_sequence
 BEGIN SELECT RAISE(ABORT,'immutable_source_subscription'); END;
CREATE TRIGGER source_subscription_retained BEFORE DELETE ON source_subscriptions BEGIN SELECT RAISE(ABORT,'retained_source_subscription'); END;
CREATE TRIGGER source_origin_no_replace BEFORE INSERT ON source_input_origins WHEN EXISTS(SELECT 1 FROM source_input_origins WHERE input_id=NEW.input_id OR event_id=NEW.event_id) BEGIN SELECT RAISE(ABORT,'immutable_source_origin'); END;
CREATE TRIGGER source_delivery_no_replace BEFORE INSERT ON source_deliveries WHEN EXISTS(SELECT 1 FROM source_deliveries WHERE delivery_id=NEW.delivery_id OR delivery_key=NEW.delivery_key OR (subscription_id=NEW.subscription_id AND subscription_revision=NEW.subscription_revision AND event_id=NEW.event_id)) BEGIN SELECT RAISE(ABORT,'immutable_source_delivery'); END;
CREATE TRIGGER source_batch_no_replace BEFORE INSERT ON source_ingest_batches WHEN EXISTS(SELECT 1 FROM source_ingest_batches WHERE source_id=NEW.source_id AND config_revision=NEW.config_revision AND generation=NEW.generation AND expected_cursor=NEW.expected_cursor AND next_cursor=NEW.next_cursor) BEGIN SELECT RAISE(ABORT,'immutable_source_batch'); END;
CREATE TRIGGER source_owner_action_no_replace BEFORE INSERT ON source_owner_actions WHEN EXISTS(SELECT 1 FROM source_owner_actions WHERE request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_source_owner_action'); END;
CREATE TRIGGER input_owner_action_no_replace BEFORE INSERT ON assistant_input_owner_actions WHEN EXISTS(SELECT 1 FROM assistant_input_owner_actions WHERE request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_input_owner_action'); END;

CREATE TRIGGER source_task_terminal AFTER UPDATE OF status ON tasks
 WHEN NEW.status IN ('completed','cancelled') AND OLD.status NOT IN ('completed','cancelled')
 BEGIN
 UPDATE source_deliveries SET state='inactive' WHERE task_id=NEW.id AND state IN ('queued','delivered');
 UPDATE source_subscriptions SET delivered_sequence=cursor_sequence,ack_sequence=cursor_sequence WHERE task_id=NEW.id;
 END;
