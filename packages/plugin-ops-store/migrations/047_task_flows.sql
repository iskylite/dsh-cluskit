ALTER TABLE mcp_connections ADD COLUMN adapter_profile TEXT NOT NULL DEFAULT 'generic' CHECK(adapter_profile IN ('cluskit2','generic'));
ALTER TABLE mcp_connections ADD COLUMN cluster_scope TEXT NOT NULL DEFAULT 'default' CHECK(length(trim(cluster_scope)) BETWEEN 1 AND 64);
ALTER TABLE mcp_connections ADD COLUMN adapter_evidence_json TEXT;
ALTER TABLE mcp_connection_tools ADD COLUMN domain_tag TEXT NOT NULL DEFAULT 'general' CHECK(domain_tag IN ('discovery','configuration','benchmark','incident','delivery','general'));
ALTER TABLE mcp_connection_tools ADD COLUMN domain_source TEXT NOT NULL DEFAULT 'unclassified' CHECK(domain_source IN ('builtin','heuristic','ai_sync','manual','unclassified'));
ALTER TABLE mcp_connection_tools ADD COLUMN ai_summary_zh TEXT;
ALTER TABLE mcp_connection_tools ADD COLUMN ai_confidence REAL;
ALTER TABLE mcp_connection_tools ADD COLUMN classified_digest TEXT;
ALTER TABLE mcp_connection_tools ADD COLUMN schema_changed_since_manual INTEGER NOT NULL DEFAULT 0 CHECK(schema_changed_since_manual IN (0,1));
ALTER TABLE mcp_connection_tools ADD COLUMN shared_base INTEGER NOT NULL DEFAULT 0 CHECK(shared_base IN (0,1));
ALTER TABLE mcp_connection_tools ADD COLUMN shared_base_source TEXT;

CREATE TABLE mcp_domain_classify_errors (
  error_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  connection_revision INTEGER NOT NULL,
  classify_mode TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX idx_mcp_domain_classify_errors_connection ON mcp_domain_classify_errors(connection_id,created_at DESC);

ALTER TABLE tasks ADD COLUMN completion_policy TEXT NOT NULL DEFAULT 'manual_acceptance' CHECK(completion_policy IN ('auto_readonly','manual_acceptance'));
ALTER TABLE tasks ADD COLUMN completed_by TEXT;

CREATE TABLE task_flows (
  flow_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  pattern TEXT NOT NULL CHECK(pattern IN ('serial','parallel','conditional','hybrid','approval_gated')),
  status TEXT NOT NULL CHECK(status IN ('running','waiting_user','paused','blocked_upstream','completed','failed','cancelled')),
  flow_revision INTEGER NOT NULL DEFAULT 1 CHECK(flow_revision > 0),
  created_from_input_id TEXT NOT NULL,
  summary_json TEXT CHECK(summary_json IS NULL OR json_valid(summary_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_task_flows_session ON task_flows(session_id,updated_at DESC);
CREATE TABLE task_flow_nodes (
  flow_id TEXT NOT NULL REFERENCES task_flows(flow_id) ON DELETE CASCADE,
  node_key TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
  node_kind TEXT NOT NULL CHECK(node_kind IN ('task','approval_gate','condition_branch','summary')),
  domain TEXT NOT NULL CHECK(domain IN ('discovery','configuration','benchmark','incident','delivery','general')),
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  join_policy TEXT NOT NULL DEFAULT 'all_settled' CHECK(join_policy IN ('all_completed','all_settled')),
  condition_expr_json TEXT CHECK(condition_expr_json IS NULL OR json_valid(condition_expr_json)),
  skip_reason TEXT,
  approval_digest TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending_deps','queued','running','waiting_user','completed','partial_completed','failed','skipped','cancelled')),
  target_outcome_json TEXT CHECK(target_outcome_json IS NULL OR json_valid(target_outcome_json)),
  output_ref_json TEXT CHECK(output_ref_json IS NULL OR json_valid(output_ref_json)),
  sort_order INTEGER NOT NULL,
  PRIMARY KEY (flow_id,node_key)
);
CREATE INDEX idx_task_flow_nodes_task ON task_flow_nodes(task_id);
CREATE INDEX idx_task_flow_nodes_flow_status ON task_flow_nodes(flow_id,status,sort_order);
CREATE TABLE task_flow_edges (
  flow_id TEXT NOT NULL REFERENCES task_flows(flow_id) ON DELETE CASCADE,
  from_node_key TEXT NOT NULL,
  to_node_key TEXT NOT NULL,
  edge_kind TEXT NOT NULL DEFAULT 'finish_to_start' CHECK(edge_kind IN ('finish_to_start','on_anomaly','on_healthy','on_approved')),
  PRIMARY KEY (flow_id,from_node_key,to_node_key)
);
