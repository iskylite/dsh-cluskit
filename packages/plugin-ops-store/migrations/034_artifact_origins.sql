-- Historical text stages remain manual. Never infer provenance from a matching filename, hash or body.
CREATE TABLE artifact_origins(
  artifact_id TEXT PRIMARY KEY NOT NULL REFERENCES artifacts(artifact_id),
  stage_key TEXT NOT NULL UNIQUE REFERENCES rsi_workspace_requests(request_key),
  intent_hash TEXT NOT NULL CHECK(length(intent_hash)=64 AND artifact_id='report:'||intent_hash),
  session_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id),
  task_rev INTEGER NOT NULL, control_rev INTEGER NOT NULL, contract_rev INTEGER NOT NULL,
  contract_hash TEXT NOT NULL CHECK(length(contract_hash)=64),
  generation INTEGER NOT NULL CHECK(generation>0), binding_rev INTEGER NOT NULL CHECK(binding_rev>0),
  run_id TEXT NOT NULL REFERENCES task_runs(run_id), report_id TEXT NOT NULL REFERENCES run_results(result_id),
  acceptance_id TEXT NOT NULL REFERENCES task_acceptances(id),
  accept_key TEXT NOT NULL REFERENCES run_owner_actions(request_key),
  sha TEXT NOT NULL CHECK(length(sha)=64), size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 10485760)
);
CREATE TRIGGER artifact_origin_no_rebind BEFORE INSERT ON artifact_origins
 WHEN EXISTS(SELECT 1 FROM artifact_origins o WHERE o.artifact_id=NEW.artifact_id OR o.stage_key=NEW.stage_key)
 BEGIN SELECT RAISE(ABORT,'origin_duplicate'); END;
CREATE TRIGGER artifact_origin_no_edit BEFORE UPDATE ON artifact_origins BEGIN SELECT RAISE(ABORT,'origin_immutable'); END;
CREATE TRIGGER artifact_origin_no_drop BEFORE DELETE ON artifact_origins BEGIN SELECT RAISE(ABORT,'origin_immutable'); END;
CREATE TRIGGER artifact_origin_request_frozen BEFORE UPDATE ON rsi_workspace_requests
 WHEN EXISTS(SELECT 1 FROM artifact_origins o WHERE o.stage_key=OLD.request_key OR o.stage_key=NEW.request_key OR o.artifact_id=NEW.object_id)
 BEGIN SELECT RAISE(ABORT,'origin_request_immutable'); END;
CREATE TRIGGER artifact_origin_request_retained BEFORE DELETE ON rsi_workspace_requests
 WHEN EXISTS(SELECT 1 FROM artifact_origins o WHERE o.stage_key=OLD.request_key)
 BEGIN SELECT RAISE(ABORT,'origin_request_immutable'); END;
CREATE TRIGGER artifact_origin_request_no_replace BEFORE INSERT ON rsi_workspace_requests
 WHEN EXISTS(SELECT 1 FROM artifact_origins o WHERE o.stage_key=NEW.request_key OR o.artifact_id=NEW.object_id)
 BEGIN SELECT RAISE(ABORT,'origin_request_immutable'); END;
