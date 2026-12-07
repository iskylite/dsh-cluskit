-- Selections precede (and may never reach) model admission. Every loop retry receives
-- an independent boundary receipt; do not mistake the canonical host envelope for HTTP.
CREATE TABLE rsi_context_selections (
 selection_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn INTEGER NOT NULL, step INTEGER NOT NULL,
 task_id TEXT REFERENCES tasks(id), task_revision INTEGER, control_revision INTEGER,
 recovery_generation INTEGER NOT NULL, digest TEXT NOT NULL, refs_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('selected','rejected','ended')), reason TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE rsi_wire_attempts (
 attempt_id TEXT PRIMARY KEY, selection_id TEXT NOT NULL REFERENCES rsi_context_selections,
 ordinal INTEGER NOT NULL CHECK(ordinal>0), manifest_id TEXT UNIQUE REFERENCES context_manifests,
 provider TEXT NOT NULL, model TEXT NOT NULL, envelope_sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
 estimated_tokens INTEGER NOT NULL, output_reservation INTEGER, context_window INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('blocked','admitted','complete','failed','cancelled','indeterminate')),
 reason TEXT, created_at INTEGER NOT NULL, UNIQUE(selection_id,ordinal)
);
CREATE TABLE rsi_session_skills (
 session_id TEXT NOT NULL, skill_id TEXT NOT NULL, version INTEGER NOT NULL, skill_revision INTEGER NOT NULL, bound_at INTEGER NOT NULL,
 PRIMARY KEY(session_id,skill_id), FOREIGN KEY(skill_id,version) REFERENCES skill_bundles(skill_id,version)
);
CREATE TABLE rsi_turn_inputs (
 session_id TEXT NOT NULL, turn INTEGER NOT NULL CHECK(turn>0), task_id TEXT REFERENCES tasks(id),
 object_refs_json TEXT NOT NULL, material_ids_json TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(session_id,turn)
);
CREATE TABLE skill_import_actions (request_key TEXT PRIMARY KEY, input_digest TEXT NOT NULL CHECK(length(input_digest)=64), receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL);
CREATE TRIGGER rsi_import_receipt_immutable BEFORE UPDATE ON skill_import_actions BEGIN SELECT RAISE(ABORT,'immutable skill import'); END;
-- Trusted session position + message/byte digest. Neither source messages nor
-- excerpts are persisted a second time. Historical unanchored rows stay inert.
CREATE TABLE memory_source_anchors (
 memory_id TEXT PRIMARY KEY REFERENCES memories(memory_id),
 source_message_id TEXT NOT NULL, source_sha256 TEXT NOT NULL CHECK(length(source_sha256)=64),
 source_role TEXT NOT NULL CHECK(source_role IN ('user','assistant')),
 created_at INTEGER NOT NULL
);
CREATE TABLE memory_mutation_receipts (
 request_key TEXT PRIMARY KEY, action TEXT NOT NULL, request_digest TEXT NOT NULL,
 result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE memory_review_notes (
 memory_id TEXT NOT NULL REFERENCES memories(memory_id), revision INTEGER NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason))>0), recorded_at INTEGER NOT NULL,
 PRIMARY KEY(memory_id,revision)
);
CREATE TABLE run_memory_snapshots (
 run_id TEXT NOT NULL, memory_id TEXT NOT NULL, revision INTEGER NOT NULL,
 content_snapshot TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_value TEXT NOT NULL,
 source_conversation_id TEXT NOT NULL, source_message_seq INTEGER NOT NULL,
 created_at INTEGER NOT NULL, invalidated_at INTEGER, invalidation_reason TEXT,
 PRIMARY KEY(run_id,memory_id),
 FOREIGN KEY(run_id,memory_id) REFERENCES run_memories(run_id,memory_id)
);
CREATE INDEX idx_run_memory_live ON run_memory_snapshots(memory_id,invalidated_at);
CREATE INDEX idx_memory_scope ON memories(review_state,scope_kind,scope_value,pinned,updated_at);
CREATE INDEX idx_memory_object_links ON memory_entity_links(object_ref,memory_id);
CREATE TABLE rsi_skill_entity_links (
 skill_id TEXT NOT NULL, version INTEGER NOT NULL,
 object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
 PRIMARY KEY(skill_id,version,object_ref),
 FOREIGN KEY(skill_id,version) REFERENCES skill_bundles(skill_id,version)
);
CREATE INDEX idx_rsi_skill_entity_ref ON rsi_skill_entity_links(object_ref,skill_id,version);
CREATE TABLE memory_parser_links (
 memory_id TEXT NOT NULL REFERENCES memories(memory_id), benchmark TEXT NOT NULL, parser_version TEXT NOT NULL,
 PRIMARY KEY(memory_id,benchmark,parser_version)
);
CREATE INDEX idx_memory_parser_version ON memory_parser_links(benchmark,parser_version,memory_id);
CREATE TABLE rsi_skill_parser_links (
 skill_id TEXT NOT NULL, version INTEGER NOT NULL, benchmark TEXT NOT NULL, parser_version TEXT NOT NULL,
 PRIMARY KEY(skill_id,version,benchmark,parser_version),
 FOREIGN KEY(skill_id,version) REFERENCES skill_bundles(skill_id,version)
);
CREATE INDEX idx_rsi_skill_parser_version ON rsi_skill_parser_links(benchmark,parser_version,skill_id,version);
CREATE TRIGGER rsi_memory_snapshot_invalidate AFTER UPDATE ON memories
WHEN OLD.revision IS NOT NEW.revision OR OLD.review_state IS NOT NEW.review_state
 OR OLD.content IS NOT NEW.content OR OLD.title IS NOT NEW.title
BEGIN
 UPDATE run_memory_snapshots SET invalidated_at=NEW.updated_at,
  invalidation_reason=CASE WHEN NEW.review_state='revoked' THEN 'revoked'
   WHEN NEW.review_state='stale' THEN coalesce(NEW.stale_reason,'stale') ELSE 'memory_changed' END
 WHERE memory_id=NEW.memory_id AND invalidated_at IS NULL;
END;
CREATE TRIGGER rsi_memory_source_immutable BEFORE UPDATE ON memory_source_anchors
BEGIN SELECT RAISE(ABORT,'immutable_memory_source'); END;
CREATE TRIGGER rsi_memory_source_retained BEFORE DELETE ON memory_source_anchors
BEGIN SELECT RAISE(ABORT,'retained_memory_source'); END;
CREATE TRIGGER rsi_memory_source_no_replace BEFORE INSERT ON memory_source_anchors
WHEN EXISTS (SELECT 1 FROM memory_source_anchors s WHERE s.memory_id=NEW.memory_id)
BEGIN SELECT RAISE(ABORT,'immutable_memory_source'); END;
CREATE TRIGGER rsi_memory_original_source BEFORE UPDATE ON memories
WHEN OLD.source_conversation_id IS NOT NEW.source_conversation_id OR OLD.source_message_seq IS NOT NEW.source_message_seq
 OR OLD.memory_id IS NOT NEW.memory_id OR OLD.created_at IS NOT NEW.created_at
 OR NEW.revision<=OLD.revision OR OLD.review_state='revoked'
BEGIN SELECT RAISE(ABORT,'immutable_or_stale_memory'); END;
CREATE TRIGGER rsi_memory_no_replace BEFORE INSERT ON memories
WHEN EXISTS (SELECT 1 FROM memories m WHERE m.memory_id=NEW.memory_id)
BEGIN SELECT RAISE(ABORT,'immutable_memory_identity'); END;
CREATE TRIGGER rsi_run_memory_immutable BEFORE UPDATE ON run_memories
BEGIN SELECT RAISE(ABORT,'immutable_run_memory'); END;
CREATE TRIGGER rsi_run_memory_retained BEFORE DELETE ON run_memories
BEGIN SELECT RAISE(ABORT,'retained_run_memory'); END;
CREATE TRIGGER rsi_run_memory_no_replace BEFORE INSERT ON run_memories
WHEN EXISTS (SELECT 1 FROM run_memories r WHERE r.run_id=NEW.run_id AND r.memory_id=NEW.memory_id)
BEGIN SELECT RAISE(ABORT,'immutable_run_memory'); END;
CREATE TRIGGER rsi_run_memory_snapshot_immutable BEFORE UPDATE ON run_memory_snapshots
WHEN OLD.run_id IS NOT NEW.run_id OR OLD.memory_id IS NOT NEW.memory_id OR OLD.revision IS NOT NEW.revision
 OR OLD.content_snapshot IS NOT NEW.content_snapshot OR OLD.scope_kind IS NOT NEW.scope_kind OR OLD.scope_value IS NOT NEW.scope_value
 OR OLD.source_conversation_id IS NOT NEW.source_conversation_id OR OLD.source_message_seq IS NOT NEW.source_message_seq
 OR OLD.created_at IS NOT NEW.created_at OR OLD.invalidated_at IS NOT NULL
 OR NEW.invalidated_at IS NULL OR NEW.invalidation_reason IS NULL
BEGIN SELECT RAISE(ABORT,'immutable_run_memory_snapshot'); END;
CREATE TRIGGER rsi_run_memory_snapshot_retained BEFORE DELETE ON run_memory_snapshots
BEGIN SELECT RAISE(ABORT,'retained_run_memory_snapshot'); END;
CREATE TRIGGER rsi_run_memory_snapshot_no_replace BEFORE INSERT ON run_memory_snapshots
WHEN EXISTS (SELECT 1 FROM run_memory_snapshots r WHERE r.run_id=NEW.run_id AND r.memory_id=NEW.memory_id)
BEGIN SELECT RAISE(ABORT,'immutable_run_memory_snapshot'); END;

CREATE TRIGGER rsi_entity_drift AFTER INSERT ON asset_drift_events

BEGIN
 UPDATE memories SET review_state='stale',stale_reason=NEW.cause,revision=revision+1,updated_at=MAX(updated_at,NEW.created_at)
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason=NEW.cause,revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_physical_key_drift AFTER UPDATE OF physical_key ON ops_assets
WHEN OLD.physical_key IS NOT NEW.physical_key
BEGIN
 UPDATE memories SET review_state='stale',stale_reason='hardware_changed',revision=revision+1,updated_at=MAX(updated_at,NEW.updated_at)
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='hardware_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_deleted_entity_drift BEFORE DELETE ON ops_assets

BEGIN
 UPDATE memories SET review_state='stale',stale_reason='hardware_changed',revision=revision+1,updated_at=MAX(updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='hardware_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_serial_drift AFTER UPDATE OF alias_value,alias_kind,object_ref ON discovery_identity_aliases
WHEN (OLD.alias_kind='serial' OR NEW.alias_kind='serial') AND (OLD.alias_value IS NOT NEW.alias_value OR OLD.alias_kind IS NOT NEW.alias_kind OR OLD.object_ref IS NOT NEW.object_ref)
BEGIN
 UPDATE memories SET review_state='stale',stale_reason='hardware_changed',revision=revision+1,updated_at=MAX(updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='hardware_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT NEW.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_serial_removed BEFORE DELETE ON discovery_identity_aliases
WHEN OLD.alias_kind='serial'
BEGIN
 UPDATE memories SET review_state='stale',stale_reason='hardware_changed',revision=revision+1,updated_at=MAX(updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='hardware_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.object_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_topology_edge_added AFTER INSERT ON asset_topology_relations

BEGIN
 UPDATE memories SET review_state='stale',stale_reason='topology_changed',revision=revision+1,updated_at=MAX(updated_at,NEW.updated_at)
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.parent_ref UNION SELECT NEW.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='topology_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT NEW.parent_ref UNION SELECT NEW.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_topology_edge_changed AFTER UPDATE ON asset_topology_relations
WHEN OLD.parent_ref IS NOT NEW.parent_ref OR OLD.child_ref IS NOT NEW.child_ref OR OLD.relation_type IS NOT NEW.relation_type OR OLD.relation_category IS NOT NEW.relation_category OR OLD.metadata_json IS NOT NEW.metadata_json
BEGIN
 UPDATE memories SET review_state='stale',stale_reason='topology_changed',revision=revision+1,updated_at=MAX(updated_at,NEW.updated_at)
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.parent_ref UNION SELECT OLD.child_ref UNION SELECT NEW.parent_ref UNION SELECT NEW.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='topology_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.parent_ref UNION SELECT OLD.child_ref UNION SELECT NEW.parent_ref UNION SELECT NEW.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;

CREATE TRIGGER rsi_topology_edge_removed AFTER DELETE ON asset_topology_relations

BEGIN
 UPDATE memories SET review_state='stale',stale_reason='topology_changed',revision=revision+1,updated_at=MAX(updated_at,CAST(unixepoch('subsec')*1000 AS INTEGER))
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links a WHERE a.memory_id=memories.memory_id AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.parent_ref UNION SELECT OLD.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
 UPDATE skill_bundles SET review_state='stale',stale_reason='topology_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS(SELECT 1 FROM rsi_skill_entity_links a WHERE a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND a.object_ref IN (WITH RECURSIVE impacted(ref) AS (SELECT OLD.parent_ref UNION SELECT OLD.child_ref UNION SELECT e.parent_ref FROM asset_topology_relations e JOIN impacted i ON i.ref=e.child_ref WHERE e.relation_category='membership') SELECT ref FROM impacted WHERE ref IS NOT NULL));
END;
-- Only a known original benchmark+parser pair is invalidated. A new unrelated
-- profile, or updating a label/threshold without changing its parser, is inert.
CREATE TRIGGER rsi_parser_upgrade AFTER INSERT ON benchmark_profiles
WHEN EXISTS (SELECT 1 FROM benchmark_profiles p WHERE p.profile_id=NEW.profile_id AND p.version<NEW.version)
BEGIN
 UPDATE memories SET review_state='stale',stale_reason='parser_version_changed',revision=revision+1,updated_at=MAX(updated_at,NEW.published_at)
 WHERE review_state='active' AND EXISTS (
  SELECT 1 FROM memory_parser_links a JOIN benchmark_profiles p ON p.profile_id=NEW.profile_id
  JOIN json_each(CASE WHEN json_valid(p.spec_json) THEN p.spec_json ELSE '{}' END,'$.steps') was
  JOIN json_each(CASE WHEN json_valid(NEW.spec_json) THEN NEW.spec_json ELSE '{}' END,'$.steps') upcoming
  WHERE p.version=(SELECT max(v.version) FROM benchmark_profiles v WHERE v.profile_id=NEW.profile_id AND v.version<NEW.version)
  AND a.memory_id=memories.memory_id AND (CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.id'=(CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.id'
  AND lower((CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.args.benchmark')=a.benchmark AND lower((CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.args.benchmark')=a.benchmark
  AND (CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.parserVersion'=a.parser_version AND (CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.parserVersion'<>a.parser_version
 );
 UPDATE skill_bundles SET review_state='stale',stale_reason='parser_version_changed',revision=revision+1
 WHERE review_state='active' AND EXISTS (
  SELECT 1 FROM rsi_skill_parser_links a JOIN benchmark_profiles p ON p.profile_id=NEW.profile_id
  JOIN json_each(CASE WHEN json_valid(p.spec_json) THEN p.spec_json ELSE '{}' END,'$.steps') was
  JOIN json_each(CASE WHEN json_valid(NEW.spec_json) THEN NEW.spec_json ELSE '{}' END,'$.steps') upcoming
  WHERE p.version=(SELECT max(v.version) FROM benchmark_profiles v WHERE v.profile_id=NEW.profile_id AND v.version<NEW.version)
  AND a.skill_id=skill_bundles.skill_id AND a.version=skill_bundles.version AND (CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.id'=(CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.id'
  AND lower((CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.args.benchmark')=a.benchmark AND lower((CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.args.benchmark')=a.benchmark
  AND (CASE WHEN was.type='object' THEN was.value ELSE '{}' END)->>'$.parserVersion'=a.parser_version AND (CASE WHEN upcoming.type='object' THEN upcoming.value ELSE '{}' END)->>'$.parserVersion'<>a.parser_version
 );
END;
-- RSI scoring and provenance are local, independent of remote model text.
CREATE TABLE rsi_eval_policy (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL CHECK(revision>0), provider TEXT, model TEXT, reasoning_effort TEXT,
 CHECK((provider IS NULL)=(model IS NULL)),
 CHECK(provider IS NOT NULL OR reasoning_effort IS NULL)
);
INSERT INTO rsi_eval_policy(singleton,revision) VALUES(1,1);
CREATE TABLE rsi_eval_suites (
 suite_id TEXT PRIMARY KEY NOT NULL, cases_json TEXT NOT NULL CHECK(json_valid(cases_json)),
 digest TEXT NOT NULL CHECK(length(digest)=64), created_at INTEGER NOT NULL
);
CREATE TRIGGER rsi_immutable_suite_update BEFORE UPDATE ON rsi_eval_suites
BEGIN SELECT RAISE(ABORT,'immutable_rsi_suite'); END;
CREATE TRIGGER rsi_immutable_suite_delete BEFORE DELETE ON rsi_eval_suites
BEGIN SELECT RAISE(ABORT,'immutable_rsi_suite'); END;
CREATE TABLE rsi_candidate_sources (
 candidate_id TEXT PRIMARY KEY NOT NULL REFERENCES experience_candidates(candidate_id),
 source_key TEXT NOT NULL UNIQUE, source_json TEXT NOT NULL CHECK(json_valid(source_json))
);
CREATE TRIGGER rsi_immutable_candidate_source BEFORE UPDATE ON rsi_candidate_sources
BEGIN SELECT RAISE(ABORT,'immutable_rsi_candidate_source'); END;
CREATE TABLE rsi_proposal_bindings (
 proposal_id TEXT PRIMARY KEY NOT NULL REFERENCES skill_proposals(proposal_id),
 policy_revision INTEGER NOT NULL CHECK(policy_revision>0), target_scope TEXT NOT NULL,
 source_task_ids_json TEXT NOT NULL CHECK(json_valid(source_task_ids_json)),
 entity_refs_json TEXT NOT NULL CHECK(json_valid(entity_refs_json)),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64),
 result_id TEXT REFERENCES skill_evaluation_runs(eval_run_id), result_basis TEXT,
 published_version INTEGER CHECK(published_version>0),
 CHECK((result_id IS NULL)=(result_basis IS NULL))
);
CREATE TRIGGER rsi_immutable_proposal_binding BEFORE UPDATE ON rsi_proposal_bindings
WHEN OLD.proposal_id IS NOT NEW.proposal_id OR OLD.policy_revision IS NOT NEW.policy_revision
 OR OLD.target_scope IS NOT NEW.target_scope OR OLD.source_task_ids_json IS NOT NEW.source_task_ids_json
 OR OLD.entity_refs_json IS NOT NEW.entity_refs_json OR OLD.source_digest IS NOT NEW.source_digest
 OR (OLD.published_version IS NOT NULL AND OLD.published_version IS NOT NEW.published_version)
BEGIN SELECT RAISE(ABORT,'immutable_rsi_proposal_binding'); END;
CREATE TRIGGER rsi_immutable_proposal_fields BEFORE UPDATE ON skill_proposals
WHEN OLD.proposal_id IS NOT NEW.proposal_id OR OLD.candidate_id IS NOT NEW.candidate_id
 OR OLD.skill_id IS NOT NEW.skill_id OR OLD.draft_markdown IS NOT NEW.draft_markdown
 OR OLD.eval_model_ref IS NOT NEW.eval_model_ref OR OLD.suite_id IS NOT NEW.suite_id
 OR OLD.created_at IS NOT NEW.created_at OR NEW.revision<=OLD.revision
BEGIN SELECT RAISE(ABORT,'immutable_rsi_proposal_fields'); END;
CREATE TRIGGER rsi_immutable_eval_receipt BEFORE UPDATE ON skill_evaluation_runs
BEGIN SELECT RAISE(ABORT,'immutable_rsi_eval_receipt'); END;
CREATE TABLE rsi_skill_sources (
 skill_id TEXT NOT NULL, version INTEGER NOT NULL, proposal_id TEXT NOT NULL REFERENCES skill_proposals(proposal_id),
 source_task_ids_json TEXT NOT NULL CHECK(json_valid(source_task_ids_json)),
 entity_basis TEXT NOT NULL CHECK(length(entity_basis)=64),
 PRIMARY KEY(skill_id,version), FOREIGN KEY(skill_id,version) REFERENCES skill_bundles(skill_id,version)
);
CREATE TRIGGER rsi_immutable_skill_source BEFORE UPDATE ON rsi_skill_sources
BEGIN SELECT RAISE(ABORT,'immutable_rsi_skill_source'); END;
-- Named owner confirmations for workspace contents; no worker can write a publication directly.
CREATE TABLE artifacts (
 artifact_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
 session_id TEXT NOT NULL, task_revision INTEGER NOT NULL, filename TEXT NOT NULL,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64), size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 10485760),
 content BLOB NOT NULL CHECK(typeof(content)='blob' AND length(content)=size_bytes),
 created_at INTEGER NOT NULL
);
CREATE TABLE rsi_workspace_requests (
 request_key TEXT PRIMARY KEY, action TEXT NOT NULL CHECK(action IN ('material','artifact','preview','accept')),
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64),
 object_id TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('prepared','applied')), created_at INTEGER NOT NULL
);
CREATE TABLE rsi_publication_bindings (
 publication_id TEXT PRIMARY KEY REFERENCES publications(id), artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
 session_id TEXT NOT NULL, generation INTEGER NOT NULL, contract_revision INTEGER NOT NULL, control_revision INTEGER NOT NULL,
 workspace_digest TEXT NOT NULL, dir_identity TEXT NOT NULL, preview_digest TEXT NOT NULL,
 target_identity TEXT, diff_json TEXT NOT NULL CHECK(json_valid(diff_json)),
 staged_id TEXT, stage_identity TEXT
);
CREATE TABLE rsi_output_claims (
 path_key TEXT PRIMARY KEY, publication_id TEXT NOT NULL UNIQUE REFERENCES rsi_publication_bindings(publication_id),
 acquired_at INTEGER NOT NULL
);
CREATE TABLE rsi_acceptance_outputs (
 acceptance_id TEXT NOT NULL REFERENCES task_acceptances(id), publication_id TEXT NOT NULL REFERENCES rsi_publication_bindings(publication_id),
 sha256 TEXT NOT NULL CHECK(length(sha256)=64), target_rel_path TEXT NOT NULL,
 PRIMARY KEY(acceptance_id,publication_id)
);
CREATE TRIGGER retained_workspace_artifact_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT,'immutable_workspace_artifact'); END;
CREATE TRIGGER retained_workspace_artifact_delete BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT,'immutable_workspace_artifact'); END;
CREATE TRIGGER retained_workspace_artifact_replace BEFORE INSERT ON artifacts WHEN EXISTS(SELECT 1 FROM artifacts WHERE artifact_id=NEW.artifact_id)
 BEGIN SELECT RAISE(ABORT,'immutable_workspace_artifact'); END;
CREATE TRIGGER immutable_publication_binding BEFORE UPDATE ON rsi_publication_bindings WHEN
 NEW.publication_id IS NOT OLD.publication_id OR NEW.artifact_id IS NOT OLD.artifact_id OR NEW.session_id IS NOT OLD.session_id OR
 NEW.generation IS NOT OLD.generation OR NEW.contract_revision IS NOT OLD.contract_revision OR NEW.control_revision IS NOT OLD.control_revision OR
 NEW.workspace_digest IS NOT OLD.workspace_digest OR NEW.dir_identity IS NOT OLD.dir_identity OR NEW.preview_digest IS NOT OLD.preview_digest OR
 NEW.target_identity IS NOT OLD.target_identity OR NEW.diff_json IS NOT OLD.diff_json OR
 (OLD.staged_id IS NOT NULL AND OLD.staged_id IS NOT NEW.staged_id) OR (OLD.stage_identity IS NOT NULL AND OLD.stage_identity IS NOT NEW.stage_identity)
 BEGIN SELECT RAISE(ABORT,'immutable_publication_binding'); END;
CREATE TRIGGER immutable_publication_bound_fields BEFORE UPDATE ON publications
 WHEN EXISTS(SELECT 1 FROM rsi_publication_bindings WHERE publication_id=OLD.id)
 AND (NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.task_revision IS NOT OLD.task_revision OR
  NEW.artifact_id IS NOT OLD.artifact_id OR NEW.target_rel_path IS NOT OLD.target_rel_path OR NEW.target_sha256 IS NOT OLD.target_sha256 OR
  NEW.expected_old_sha256 IS NOT OLD.expected_old_sha256 OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at)
 BEGIN SELECT RAISE(ABORT,'immutable_publication_binding'); END;
CREATE TRIGGER retained_acceptance_output_update BEFORE UPDATE ON rsi_acceptance_outputs BEGIN SELECT RAISE(ABORT,'immutable_acceptance_output'); END;
CREATE TRIGGER retained_acceptance_output_delete BEFORE DELETE ON rsi_acceptance_outputs BEGIN SELECT RAISE(ABORT,'immutable_acceptance_output'); END;

-- Boundary proof, not a remote acknowledgement. One native adapter invocation may retry multiple HTTP POSTs.
CREATE TABLE rsi_transport_proofs (
 attempt_id TEXT NOT NULL REFERENCES rsi_wire_attempts, sequence INTEGER NOT NULL CHECK(sequence>0),
 payload_sha TEXT NOT NULL CHECK(length(payload_sha)=64), body_bytes INTEGER NOT NULL CHECK(body_bytes>=0),
 estimated_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('armed','blocked')), reason TEXT, created_at INTEGER NOT NULL,
 PRIMARY KEY(attempt_id,sequence)
);
