-- Scheduling is a Source, not an action issuer. Versions freeze a context-only
-- subscription; an unowned occurrence never acquires one by replay.
-- Both append-only ledgers use their composite key as the only storage
-- identity. Every unique identity must be covered by the no-replace guards.
CREATE TABLE assistant_schedule_versions(
 source_id TEXT NOT NULL REFERENCES source_ports(source_id), revision INTEGER NOT NULL CHECK(revision>0),
 assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id), binding_revision INTEGER NOT NULL,
 generation INTEGER NOT NULL, source_revision INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 first_utc INTEGER NOT NULL, interval_ms INTEGER NOT NULL CHECK(interval_ms BETWEEN 60000 AND 31536000000),
 misfire TEXT NOT NULL CHECK(misfire IN('skip','catch_up_once')),
 task_id TEXT REFERENCES tasks(id), mandate_id TEXT REFERENCES work_mandates(mandate_id), mandate_hash TEXT,
 subscription_id TEXT REFERENCES source_subscriptions(subscription_id), subscription_revision INTEGER,
 request_key TEXT NOT NULL UNIQUE REFERENCES source_owner_actions(request_key),
 PRIMARY KEY(source_id,revision),
 CHECK((task_id IS NULL AND mandate_id IS NULL AND mandate_hash IS NULL AND subscription_id IS NULL AND subscription_revision IS NULL)
    OR (enabled=1 AND task_id IS NOT NULL AND mandate_id IS NOT NULL AND mandate_hash IS NOT NULL AND subscription_id IS NOT NULL AND subscription_revision IS NOT NULL))
) WITHOUT ROWID;
CREATE TABLE assistant_schedule_heads(
 source_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, next_utc INTEGER,
 FOREIGN KEY(source_id,revision) REFERENCES assistant_schedule_versions(source_id,revision)
);
CREATE INDEX assistant_schedule_due ON assistant_schedule_heads(next_utc,source_id) WHERE next_utc IS NOT NULL;
CREATE TABLE assistant_schedule_occurrences(
 source_id TEXT NOT NULL, scheduled_at_utc INTEGER NOT NULL, revision INTEGER NOT NULL, event_key TEXT NOT NULL UNIQUE,
 owner_epoch TEXT NOT NULL, generation INTEGER NOT NULL, received_at INTEGER NOT NULL,
 disposition TEXT NOT NULL CHECK(disposition IN('skipped','observed','context')),
 missed INTEGER NOT NULL CHECK(missed>=0),
 PRIMARY KEY(source_id,scheduled_at_utc),
 FOREIGN KEY(source_id,revision) REFERENCES assistant_schedule_versions(source_id,revision)
) WITHOUT ROWID;
CREATE TRIGGER assistant_schedule_version_fixed BEFORE UPDATE ON assistant_schedule_versions BEGIN SELECT RAISE(ABORT,'immutable_schedule_version'); END;
CREATE TRIGGER assistant_schedule_version_retained BEFORE DELETE ON assistant_schedule_versions BEGIN SELECT RAISE(ABORT,'immutable_schedule_version'); END;
CREATE TRIGGER assistant_schedule_occurrence_fixed BEFORE UPDATE ON assistant_schedule_occurrences BEGIN SELECT RAISE(ABORT,'immutable_schedule_occurrence'); END;
CREATE TRIGGER assistant_schedule_occurrence_retained BEFORE DELETE ON assistant_schedule_occurrences BEGIN SELECT RAISE(ABORT,'immutable_schedule_occurrence'); END;

-- REPLACE can bypass DELETE triggers when recursive_triggers is off.
CREATE TRIGGER assistant_schedule_version_no_replace BEFORE INSERT ON assistant_schedule_versions
 WHEN EXISTS(SELECT 1 FROM assistant_schedule_versions WHERE (source_id=NEW.source_id AND revision=NEW.revision) OR request_key=NEW.request_key)
 BEGIN SELECT RAISE(ABORT,'immutable_schedule_version'); END;
CREATE TRIGGER assistant_schedule_occurrence_no_replace BEFORE INSERT ON assistant_schedule_occurrences
 WHEN EXISTS(SELECT 1 FROM assistant_schedule_occurrences WHERE (source_id=NEW.source_id AND scheduled_at_utc=NEW.scheduled_at_utc) OR event_key=NEW.event_key)
 BEGIN SELECT RAISE(ABORT,'immutable_schedule_occurrence'); END;

-- Recheck at delivery/consumption, not just at publication. The mandate is for
-- a pre-existing read/plan Task; a tick cannot widen scope or issue actions.
CREATE VIEW assistant_schedule_authorized AS
 SELECT v.source_id,v.revision,v.subscription_id,v.subscription_revision,v.task_id
 FROM assistant_schedule_versions v
 JOIN assistant_schedule_heads h ON h.source_id=v.source_id AND h.revision=v.revision
 JOIN source_ports p ON p.source_id=v.source_id AND p.revision=v.source_revision AND p.generation=v.generation
 JOIN source_subscriptions s ON s.subscription_id=v.subscription_id AND s.revision=v.subscription_revision AND s.source_id=v.source_id
 JOIN runtime_state rt ON rt.singleton=1 AND rt.recovery_generation=v.generation AND rt.recovery_quarantine=0
 JOIN assistant_display_bindings b ON b.assistant_id=v.assistant_id AND b.revision=v.binding_revision
 JOIN mcp_session_authority a ON a.singleton=1 AND a.assistant_session_id=b.display_session_id
 JOIN assistant_task_owners o ON o.assistant_id=v.assistant_id AND o.task_id=v.task_id
 JOIN tasks t ON t.id=o.task_id
 JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
 JOIN work_mandates w ON w.mandate_id=v.mandate_id AND w.body_hash=v.mandate_hash AND w.task_id=t.id
 WHERE v.enabled=1 AND p.kind='schedule' AND p.mode='auto' AND p.enabled=1
 AND s.mode='context' AND s.enabled=1 AND s.task_id=t.id AND s.generation=v.generation
 AND t.control_intent='run' AND t.status='active'
 AND w.assistant_id=v.assistant_id AND w.generation=v.generation AND w.binding_revision=v.binding_revision
 AND w.contract_revision=c.revision AND w.contract_hash=c.content_digest AND w.issued_control=t.control_revision
 AND json_array_length(w.scope_json,'$.actionKinds')=0
 AND NOT EXISTS(SELECT 1 FROM work_mandate_revocations r WHERE r.mandate_id=w.mandate_id)
 AND NOT EXISTS(SELECT 1 FROM work_mandates n WHERE n.task_id=t.id AND n.contract_revision=c.revision AND n.revision>w.revision);
CREATE VIEW assistant_schedule_context AS
 SELECT e.event_id,v.subscription_id,v.subscription_revision,v.task_id
 FROM assistant_schedule_authorized v
 JOIN assistant_schedule_occurrences x ON x.source_id=v.source_id AND x.revision=v.revision AND x.disposition='context'
 JOIN source_events e ON e.source_id=x.source_id AND e.external_event_id=x.event_key
 AND e.generation=x.generation AND e.source_revision=CAST(v.revision AS TEXT) AND e.occurred_at=x.scheduled_at_utc;
