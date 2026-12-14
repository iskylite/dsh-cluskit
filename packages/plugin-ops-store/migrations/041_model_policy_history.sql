-- Append-only history of assistant model routing policy revisions for inspection and safe rollback.
CREATE TABLE model_routing_policy_revisions (
  revision INTEGER PRIMARY KEY CHECK (revision >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('staged_routing', 'single_model', 'deterministic_only')),
  router_model_ref TEXT,
  worker_model_ref TEXT,
  eval_model_ref TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO model_routing_policy_revisions(revision, mode, router_model_ref, worker_model_ref, eval_model_ref, note, created_at)
SELECT revision, mode, router_model_ref, worker_model_ref, eval_model_ref, display_name, updated_at
FROM model_routing_policies
ORDER BY is_active_assistant DESC, revision ASC;
