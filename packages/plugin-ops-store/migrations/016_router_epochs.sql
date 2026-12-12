CREATE TABLE router_epochs (
 epoch_id TEXT PRIMARY KEY, source_session_id TEXT NOT NULL, execution_session_id TEXT NOT NULL UNIQUE,
 owner_epoch TEXT NOT NULL, fence INTEGER NOT NULL CHECK(fence>0), generation INTEGER NOT NULL,
 policy_revision INTEGER NOT NULL, model_ref TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('active','closed','interrupted')),
 last_request_bytes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE UNIQUE INDEX router_one_epoch ON router_epochs(source_session_id) WHERE state='active';
CREATE TABLE router_epoch_batches (
 epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id), batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id),
 message_id TEXT NOT NULL UNIQUE, content TEXT NOT NULL, content_hash TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','delivered','included','result_stored','applied','retired','unknown')),
 session_seq INTEGER, turn INTEGER, created_at INTEGER NOT NULL,
 PRIMARY KEY(epoch_id,batch_id)
);
CREATE UNIQUE INDEX router_current_batch ON router_epoch_batches(batch_id) WHERE state NOT IN ('applied','retired','unknown');
CREATE UNIQUE INDEX router_one_pending ON router_epoch_batches(epoch_id) WHERE state IN ('pending','delivered','included','result_stored');
CREATE TABLE router_checkpoints (
 checkpoint_id TEXT PRIMARY KEY, epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id),
 reason TEXT NOT NULL, body_json TEXT NOT NULL CHECK(json_valid(body_json)), body_hash TEXT NOT NULL,
 history_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE router_carriers (
 epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id), message_id TEXT NOT NULL UNIQUE,
 checkpoint_id TEXT NOT NULL REFERENCES router_checkpoints(checkpoint_id), content TEXT NOT NULL, content_hash TEXT NOT NULL,
 source_json TEXT NOT NULL CHECK(json_valid(source_json)),
 PRIMARY KEY(epoch_id,checkpoint_id)
);
CREATE TABLE router_model_charges (
 wire_attempt_id TEXT PRIMARY KEY REFERENCES rsi_wire_attempts(attempt_id), epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id),
 batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id), attempt_id TEXT NOT NULL,
 reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens>0), state TEXT NOT NULL CHECK(state IN ('reserved','known','unknown')),
 usage_json TEXT, usage_session_seq INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE router_owner_actions (
 request_key TEXT PRIMARY KEY, source_session_id TEXT NOT NULL, kind TEXT NOT NULL,
 params_digest TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE router_deferred_inputs (
 input_id TEXT PRIMARY KEY REFERENCES assistant_inputs(input_id), source_session_id TEXT NOT NULL,
 batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id), code TEXT NOT NULL, created_at INTEGER NOT NULL, released_at INTEGER
);
CREATE TABLE router_indeterminate_batches (
 batch_id TEXT PRIMARY KEY REFERENCES assistant_route_batches(batch_id), code TEXT NOT NULL,
 resolved_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE router_proposals (
 proposal_id TEXT PRIMARY KEY, epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id),
 batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id), raw_text TEXT NOT NULL,
 error TEXT, body_hash TEXT NOT NULL, stale_reason TEXT, stored_at INTEGER NOT NULL,
 UNIQUE(epoch_id,batch_id)
);
CREATE TRIGGER router_proposal_immutable BEFORE UPDATE ON router_proposals BEGIN SELECT RAISE(ABORT,'immutable_router_proposal'); END;
CREATE TRIGGER router_proposal_retained BEFORE DELETE ON router_proposals BEGIN SELECT RAISE(ABORT,'retained_router_proposal'); END;
CREATE TRIGGER router_proposal_no_replace BEFORE INSERT ON router_proposals
 WHEN EXISTS(SELECT 1 FROM router_proposals WHERE proposal_id=NEW.proposal_id OR (epoch_id=NEW.epoch_id AND batch_id=NEW.batch_id))
 BEGIN SELECT RAISE(ABORT,'immutable_router_proposal'); END;
CREATE TRIGGER router_epoch_identity BEFORE UPDATE ON router_epochs
 WHEN NEW.epoch_id IS NOT OLD.epoch_id OR NEW.source_session_id IS NOT OLD.source_session_id
 OR NEW.execution_session_id IS NOT OLD.execution_session_id OR NEW.owner_epoch IS NOT OLD.owner_epoch
 OR NEW.fence IS NOT OLD.fence OR NEW.generation IS NOT OLD.generation OR NEW.policy_revision IS NOT OLD.policy_revision
 OR NEW.model_ref IS NOT OLD.model_ref OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state<>'active' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
 BEGIN SELECT RAISE(ABORT,'immutable_router_epoch'); END;
CREATE TRIGGER router_epoch_retained BEFORE DELETE ON router_epochs BEGIN SELECT RAISE(ABORT,'retained_router_epoch'); END;
CREATE TRIGGER router_epoch_no_replace BEFORE INSERT ON router_epochs
 WHEN EXISTS(SELECT 1 FROM router_epochs WHERE epoch_id=NEW.epoch_id OR execution_session_id=NEW.execution_session_id)
 BEGIN SELECT RAISE(ABORT,'immutable_router_epoch'); END;
CREATE TRIGGER router_batch_identity BEFORE UPDATE ON router_epoch_batches
 WHEN NEW.epoch_id IS NOT OLD.epoch_id OR NEW.batch_id IS NOT OLD.batch_id OR NEW.message_id IS NOT OLD.message_id
 OR NEW.content IS NOT OLD.content OR NEW.content_hash IS NOT OLD.content_hash OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state IN ('applied','retired','unknown') AND NEW.state IS NOT OLD.state)
 BEGIN SELECT RAISE(ABORT,'immutable_router_batch'); END;
CREATE TRIGGER router_batch_retained BEFORE DELETE ON router_epoch_batches BEGIN SELECT RAISE(ABORT,'retained_router_batch'); END;
CREATE TRIGGER router_batch_no_replace BEFORE INSERT ON router_epoch_batches
 WHEN EXISTS(SELECT 1 FROM router_epoch_batches WHERE (epoch_id=NEW.epoch_id AND batch_id=NEW.batch_id) OR message_id=NEW.message_id)
 BEGIN SELECT RAISE(ABORT,'immutable_router_batch'); END;
CREATE TRIGGER router_checkpoint_immutable BEFORE UPDATE ON router_checkpoints BEGIN SELECT RAISE(ABORT,'immutable_router_checkpoint'); END;
CREATE TRIGGER router_checkpoint_retained BEFORE DELETE ON router_checkpoints BEGIN SELECT RAISE(ABORT,'retained_router_checkpoint'); END;
CREATE TRIGGER router_checkpoint_no_replace BEFORE INSERT ON router_checkpoints
 WHEN EXISTS(SELECT 1 FROM router_checkpoints WHERE checkpoint_id=NEW.checkpoint_id)
 BEGIN SELECT RAISE(ABORT,'immutable_router_checkpoint'); END;
CREATE TRIGGER router_carrier_immutable BEFORE UPDATE ON router_carriers BEGIN SELECT RAISE(ABORT,'immutable_router_carrier'); END;
CREATE TRIGGER router_carrier_retained BEFORE DELETE ON router_carriers BEGIN SELECT RAISE(ABORT,'retained_router_carrier'); END;
CREATE TRIGGER router_carrier_no_replace BEFORE INSERT ON router_carriers
 WHEN EXISTS(SELECT 1 FROM router_carriers WHERE message_id=NEW.message_id OR (epoch_id=NEW.epoch_id AND checkpoint_id=NEW.checkpoint_id))
 BEGIN SELECT RAISE(ABORT,'immutable_router_carrier'); END;
CREATE TRIGGER router_charge_identity BEFORE UPDATE ON router_model_charges
 WHEN NEW.wire_attempt_id IS NOT OLD.wire_attempt_id OR NEW.epoch_id IS NOT OLD.epoch_id OR NEW.batch_id IS NOT OLD.batch_id
 OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.reserved_tokens IS NOT OLD.reserved_tokens OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.state='known' AND NEW.state<>'known') OR (OLD.state='unknown' AND NEW.state='reserved')
 BEGIN SELECT RAISE(ABORT,'immutable_router_charge'); END;
CREATE TRIGGER router_charge_retained BEFORE DELETE ON router_model_charges BEGIN SELECT RAISE(ABORT,'retained_router_charge'); END;
CREATE TRIGGER router_charge_no_replace BEFORE INSERT ON router_model_charges
 WHEN EXISTS(SELECT 1 FROM router_model_charges WHERE wire_attempt_id=NEW.wire_attempt_id)
 BEGIN SELECT RAISE(ABORT,'immutable_router_charge'); END;
CREATE TABLE router_query_snapshots (
 snapshot_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id),
 batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id), generation INTEGER NOT NULL,
 request_key TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('search','read','overview')),
 query_json TEXT NOT NULL CHECK(json_valid(query_json)), result_json TEXT NOT NULL CHECK(json_valid(result_json)),
 refs_json TEXT NOT NULL CHECK(json_valid(refs_json)), result_sha256 TEXT NOT NULL, result_bytes INTEGER NOT NULL,
 created_at INTEGER NOT NULL, UNIQUE(batch_id,request_key)
);
CREATE INDEX router_query_batch ON router_query_snapshots(batch_id,created_at);
CREATE TABLE router_snapshot_carriers (
 epoch_id TEXT NOT NULL REFERENCES router_epochs(epoch_id), batch_id TEXT NOT NULL REFERENCES assistant_route_batches(batch_id),
 snapshot_id TEXT NOT NULL REFERENCES router_query_snapshots(snapshot_id), message_id TEXT NOT NULL UNIQUE,
 content TEXT NOT NULL, content_hash TEXT NOT NULL, PRIMARY KEY(epoch_id,batch_id,snapshot_id)
);
CREATE TRIGGER router_snapshot_carrier_immutable BEFORE UPDATE ON router_snapshot_carriers BEGIN SELECT RAISE(ABORT,'immutable_router_snapshot_carrier'); END;
CREATE TRIGGER router_snapshot_carrier_retained BEFORE DELETE ON router_snapshot_carriers BEGIN SELECT RAISE(ABORT,'retained_router_snapshot_carrier'); END;
CREATE TRIGGER router_snapshot_carrier_no_replace BEFORE INSERT ON router_snapshot_carriers
 WHEN EXISTS(SELECT 1 FROM router_snapshot_carriers WHERE message_id=NEW.message_id OR (epoch_id=NEW.epoch_id AND batch_id=NEW.batch_id AND snapshot_id=NEW.snapshot_id))
 BEGIN SELECT RAISE(ABORT,'immutable_router_snapshot_carrier'); END;
CREATE TRIGGER router_query_immutable BEFORE UPDATE ON router_query_snapshots BEGIN SELECT RAISE(ABORT,'immutable_router_query'); END;
CREATE TRIGGER router_query_retained BEFORE DELETE ON router_query_snapshots BEGIN SELECT RAISE(ABORT,'retained_router_query'); END;
CREATE TRIGGER router_query_no_replace BEFORE INSERT ON router_query_snapshots
 WHEN EXISTS(SELECT 1 FROM router_query_snapshots WHERE snapshot_id=NEW.snapshot_id OR (batch_id=NEW.batch_id AND request_key=NEW.request_key))
 BEGIN SELECT RAISE(ABORT,'immutable_router_query'); END;
