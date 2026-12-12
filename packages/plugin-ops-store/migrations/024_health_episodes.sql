CREATE TABLE health_rules(
 rule_id TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 category TEXT NOT NULL CHECK(category='nhc'),physical_key TEXT NOT NULL,source_pin_json TEXT NOT NULL CHECK(json_valid(source_pin_json)),
 config_json TEXT NOT NULL CHECK(json_valid(config_json)),revision INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 generation INTEGER NOT NULL,next_due_at INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(target_ref,category)
);
CREATE TABLE health_rule_actions(request_key TEXT PRIMARY KEY,rule_id TEXT NOT NULL REFERENCES health_rules(rule_id),kind TEXT NOT NULL,
 params_digest TEXT NOT NULL,receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),created_at INTEGER NOT NULL);
CREATE TRIGGER health_action_immutable BEFORE UPDATE ON health_rule_actions BEGIN SELECT RAISE(ABORT,'immutable_health_receipt'); END;
CREATE TRIGGER health_action_retained BEFORE DELETE ON health_rule_actions BEGIN SELECT RAISE(ABORT,'retained_health_receipt'); END;
CREATE TABLE health_episodes(
 episode_id TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 physical_key TEXT NOT NULL,category TEXT NOT NULL CHECK(category='nhc'),fingerprint TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('active','resolved')),
 first_sample_at INTEGER NOT NULL,last_sample_at INTEGER NOT NULL,resolved_at INTEGER,previous_episode_id TEXT REFERENCES health_episodes(episode_id),
 rule_id TEXT NOT NULL REFERENCES health_rules(rule_id),rule_revision INTEGER NOT NULL,config_json TEXT NOT NULL CHECK(json_valid(config_json)),
 cause_json TEXT NOT NULL CHECK(json_valid(cause_json)),incident_id TEXT REFERENCES incidents(incident_id),task_id TEXT REFERENCES tasks(id),
 incident_cause_json TEXT CHECK(incident_cause_json IS NULL OR json_valid(incident_cause_json))
);
CREATE UNIQUE INDEX health_one_active_episode ON health_episodes(fingerprint) WHERE state='active';
CREATE TABLE health_states(
 target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),physical_key TEXT NOT NULL,category TEXT NOT NULL CHECK(category='nhc'),
 last_sample_at INTEGER NOT NULL,bad_count INTEGER NOT NULL,bad_since INTEGER,good_count INTEGER NOT NULL,good_since INTEGER,
 last_rule_revision INTEGER NOT NULL,active_episode_id TEXT REFERENCES health_episodes(episode_id),PRIMARY KEY(target_ref,physical_key,category)
);
CREATE TABLE health_occurrences(
 occurrence_id TEXT PRIMARY KEY,rule_id TEXT NOT NULL REFERENCES health_rules(rule_id),rule_revision INTEGER NOT NULL,generation INTEGER NOT NULL,
 source_key TEXT NOT NULL UNIQUE,nhc_request_key TEXT NOT NULL UNIQUE,scheduled_at INTEGER NOT NULL,created_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN('queued','submitted','complete','unknown','superseded')),
 evidence_id TEXT UNIQUE REFERENCES nhc_evidences(evidence_id),sampled_at INTEGER,health TEXT CHECK(health IN('healthy','unhealthy','unknown')),
 processed_at INTEGER,last_lookup_at INTEGER NOT NULL DEFAULT 0,reason TEXT,episode_id TEXT REFERENCES health_episodes(episode_id),rule_snapshot_json TEXT NOT NULL CHECK(json_valid(rule_snapshot_json))
);
CREATE TRIGGER health_rule_identity BEFORE UPDATE ON health_rules WHEN NEW.rule_id IS NOT OLD.rule_id OR NEW.assistant_id IS NOT OLD.assistant_id
 OR NEW.target_ref IS NOT OLD.target_ref OR NEW.category IS NOT OLD.category BEGIN SELECT RAISE(ABORT,'immutable_health_rule_identity'); END;
CREATE TRIGGER health_occurrence_identity BEFORE UPDATE ON health_occurrences WHEN NEW.occurrence_id IS NOT OLD.occurrence_id
 OR NEW.rule_id IS NOT OLD.rule_id OR NEW.rule_revision IS NOT OLD.rule_revision OR NEW.generation IS NOT OLD.generation
 OR NEW.source_key IS NOT OLD.source_key OR NEW.nhc_request_key IS NOT OLD.nhc_request_key OR NEW.scheduled_at IS NOT OLD.scheduled_at
 OR NEW.rule_snapshot_json IS NOT OLD.rule_snapshot_json BEGIN SELECT RAISE(ABORT,'immutable_health_occurrence'); END;
CREATE TRIGGER health_occurrence_settled BEFORE UPDATE ON health_occurrences WHEN OLD.processed_at IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'settled_health_occurrence'); END;
CREATE TRIGGER health_episode_identity BEFORE UPDATE ON health_episodes WHEN NEW.episode_id IS NOT OLD.episode_id OR NEW.assistant_id IS NOT OLD.assistant_id
 OR NEW.target_ref IS NOT OLD.target_ref OR NEW.physical_key IS NOT OLD.physical_key OR NEW.category IS NOT OLD.category OR NEW.fingerprint IS NOT OLD.fingerprint
 OR NEW.rule_id IS NOT OLD.rule_id OR NEW.rule_revision IS NOT OLD.rule_revision OR NEW.config_json IS NOT OLD.config_json OR NEW.cause_json IS NOT OLD.cause_json
 OR (OLD.incident_cause_json IS NOT NULL AND NEW.incident_cause_json IS NOT OLD.incident_cause_json)
 BEGIN SELECT RAISE(ABORT,'immutable_health_episode_identity'); END;
CREATE TRIGGER health_episode_retained BEFORE DELETE ON health_episodes BEGIN SELECT RAISE(ABORT,'retained_health_episode'); END;
CREATE TRIGGER health_occurrence_retained BEFORE DELETE ON health_occurrences BEGIN SELECT RAISE(ABORT,'retained_health_occurrence'); END;
