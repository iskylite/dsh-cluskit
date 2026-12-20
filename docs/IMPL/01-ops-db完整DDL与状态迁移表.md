# `IMPL-01` — `ops.db` 完整 DDL、触发器与状态迁移表（工程唯一事实源）

> 本文由 `SPEC 01 / 02 / 03 / 04 / 05 / 07` 汇总生成，直接作为 `packages/plugin-ops-store` 的基线数据库迁移脚本与并发契约规范。**除本 DDL 外，禁止在其他插件中隐式 `CREATE TABLE` 绕过版本化迁移。**

---

## 1. SQLite WAL 运行时参数与短事务锁序

### 1.1 连接打开契约（Node 24 `node:sqlite` `DatabaseSync`）

```ts
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
`)
```

- 关键财务/交付/恢复放行路径在事务内临时提升或在提交前显式确认写入一致性；
- 唯一写封装：`ctx.cluskitDb.writeTx<T>((db) => T)` 内部严格同步执行 `BEGIN IMMEDIATE` → 纯同步 SQL → `COMMIT`（任意异常立即 `ROLLBACK`）；
- **绝对禁令**：在 `writeTx` 回调内部禁止执行任何 `async`、网络请求、文件大块复制或子进程派生（遵循 三段式：**事务 1 落账 `prepared` + `request_key` → 事务外网络/子进程 I/O → 事务 2 核对 `generation` 写终态**）。

---

## 2. `ops.db` 完整可执行 DDL（Schema v1）

```sql
-- ============================================================================
-- Domain 0: 运行时元信息、恢复隔离与模型调度策略
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  recovery_generation INTEGER NOT NULL DEFAULT 1,
  recovery_quarantine INTEGER NOT NULL DEFAULT 0 CHECK (recovery_quarantine IN (0, 1)),
  quarantine_reason TEXT,
  last_backup_sha256 TEXT,
  updated_at INTEGER NOT NULL
);

INSERT INTO runtime_state (singleton, recovery_generation, recovery_quarantine, updated_at)
VALUES (1, 1, 0, strftime('%s','now') * 1000)
ON CONFLICT(singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS model_routing_policies (
  policy_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('staged_routing', 'single_model', 'deterministic_only')),
  router_model_ref TEXT,   -- 来自 DSH 原生设置 -> 模型，deterministic_only 时可为 NULL
  worker_model_ref TEXT,
  eval_model_ref TEXT,
  fallback_chain_json TEXT NOT NULL DEFAULT '[]',
  is_active_assistant INTEGER NOT NULL DEFAULT 0 CHECK (is_active_assistant IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- ============================================================================
-- Domain 1: 受托事项、版本化合同、控制修订、理由触发器与发布验收
-- ============================================================================
CREATE TABLE IF NOT EXISTS task_reason_specs (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  migration_only INTEGER NOT NULL DEFAULT 0 CHECK (migration_only IN (0, 1))
);

INSERT OR IGNORE INTO task_reason_specs (code, description, migration_only) VALUES
  ('queued', '排队等待执行', 0),
  ('running', '运行中', 0),
  ('pause_requested', '已请求暂停', 0),
  ('paused', '已暂停', 0),
  ('stop_requested', '已请求停止', 0),
  ('stopped', '已停止', 0),
  ('stream_stopped', '流式输出中断', 0),
  ('process_interrupted', '进程重启中断', 0),
  ('run_failed', '运行失败', 0),
  ('execution_failed', '执行器失败', 0),
  ('budget_exhausted', '配额或上下文预算耗尽', 0),
  ('restored', '备份恢复待核对', 0),
  ('read_unavailable', '远端只读状态不可用', 0),
  ('requirements_changed', '任务要求已变更', 0),
  ('waiting_dependencies', '等待前置依赖完成', 0),
  ('input_required', '等待用户补充输入', 0),
  ('delivery_required', '等待确认交付', 0),
  ('acceptance_required', '等待最终验收（已废弃，仅兼容旧库自动自愈）', 0),
  ('approval_required', '等待人工授权批准', 0),
  ('file_writing', '等待工作区原子写入', 0),
  ('reconciliation_required', '控制面失联待对账核实', 0),
  ('accepted', '已验收', 0),
  ('completed', '已完成', 0),
  ('discovery_result', '发现扫描结果待复核', 0),
  ('benchmark_dispatch_paused', '基准新派发已暂停', 0),
  ('benchmark_dispatch_resumed', '基准派发已恢复', 0),
  ('benchmark_result', '基准结果已回收', 0),
  ('legacy_unclassified', '历史迁移未分类', 1);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  anchor_turn_id TEXT,
  task_kind TEXT NOT NULL CHECK (task_kind IN ('general', 'discovery', 'benchmark', 'pod_delivery', 'incident')),
  title TEXT NOT NULL,
  requirements TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  scope_label TEXT NOT NULL DEFAULT 'global',
  delivery_filename TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'waiting_user', 'interrupted', 'completed', 'cancelled')),
  status_reason TEXT NOT NULL REFERENCES task_reason_specs(code),
  control_intent TEXT NOT NULL DEFAULT 'run' CHECK (control_intent IN ('run', 'pause', 'stop')),
  control_revision INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  current_contract_revision INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_session_status ON tasks(session_id, status, updated_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_tasks_reason_insert
BEFORE INSERT ON tasks
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM task_reason_specs s
      WHERE s.code = NEW.status_reason AND s.migration_only = 0
    )
    THEN RAISE(ABORT, 'invalid_task_status_reason')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_reason_update
BEFORE UPDATE OF status_reason ON tasks
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM task_reason_specs s
      WHERE s.code = NEW.status_reason AND s.migration_only = 0
    )
    THEN RAISE(ABORT, 'invalid_task_status_reason')
  END;
END;

CREATE TABLE IF NOT EXISTS task_revisions (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  canonical_version INTEGER NOT NULL,
  content_digest TEXT NOT NULL,
  contract_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, revision)
);

CREATE TABLE IF NOT EXISTS task_followups (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL UNIQUE,
  expected_revision INTEGER NOT NULL,
  expected_control_revision INTEGER NOT NULL,
  content TEXT NOT NULL,
  material_ids_json TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL CHECK (state IN ('queued', 'injected', 'rejected', 'superseded')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS control_records (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  intent TEXT NOT NULL CHECK (intent IN ('run', 'pause', 'stop')),
  control_revision INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS publications (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  task_revision INTEGER NOT NULL,
  artifact_id TEXT NOT NULL,
  target_rel_path TEXT NOT NULL,
  target_sha256 TEXT NOT NULL,
  expected_old_sha256 TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'dispatched', 'applied', 'rejected', 'unknown')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_acceptances (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  task_revision INTEGER NOT NULL,
  verified_output_sha256 TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  decided_at INTEGER NOT NULL
);


-- DSH 是消息、用量、工具产出的权威；这里只绑定受托回合、保存客观事件引用。
CREATE TABLE IF NOT EXISTS task_turns (
  session_id TEXT NOT NULL, turn INTEGER NOT NULL CHECK(turn > 0),
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  control_revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('bound','running','ended','interrupted')),
  outcome TEXT, PRIMARY KEY(session_id,turn)
);
CREATE TABLE IF NOT EXISTS task_turn_facts (
  session_id TEXT NOT NULL, turn INTEGER NOT NULL, seq INTEGER NOT NULL,
  event_type TEXT NOT NULL, usage_json TEXT,
  PRIMARY KEY(session_id,seq), FOREIGN KEY(session_id,turn) REFERENCES task_turns ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS task_followup_messages (
  followup_id TEXT PRIMARY KEY REFERENCES task_followups(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL, turn INTEGER NOT NULL, message_id TEXT NOT NULL UNIQUE,
  FOREIGN KEY(session_id,turn) REFERENCES task_turns ON DELETE CASCADE
);

-- ============================================================================
-- Domain 2: 异步作业防重发账本 (Operation / Wait / Outbox) 与物理互斥锁
-- ============================================================================
CREATE TABLE IF NOT EXISTS ops_operations (
  operation_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('discovery_scan', 'benchmark_run', 'pod_ticket', 'nhc_recheck', 'publication')),
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  step_id TEXT,
  generation INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  params_digest TEXT NOT NULL,
  remote_job_id TEXT,
  effect_state TEXT NOT NULL CHECK (effect_state IN ('prepared', 'dispatched', 'completed', 'failed', 'unknown')),
  last_poll_error TEXT,
  last_poll_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (provider_id, request_key)
);

CREATE INDEX IF NOT EXISTS idx_ops_operations_active ON ops_operations(effect_state, updated_at);

CREATE TABLE IF NOT EXISTS ops_waits (
  wait_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deadline_at INTEGER NOT NULL,
  closed_at INTEGER,
  close_reason TEXT
);

CREATE TABLE IF NOT EXISTS ops_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('wait_recheck', 'wait_timeout_reconcile', 'wait_timeout_notify', 'wait_timeout_fail')),
  payload_json TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER,
  settled_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ops_outbox_due ON ops_outbox(settled_at, due_at);

CREATE TABLE IF NOT EXISTS physical_holds (
  hold_id TEXT PRIMARY KEY,
  physical_key TEXT NOT NULL,
  object_ref TEXT NOT NULL,
  holder_kind TEXT NOT NULL CHECK (holder_kind IN ('benchmark', 'maintenance', 'group_debug')),
  holder_ref TEXT NOT NULL,
  generation INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL,
  released_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_physical_holds_exclusive
ON physical_holds(physical_key) WHERE released_at IS NULL;

-- ============================================================================
-- Domain 3: 受控 MCP 网关域
-- ============================================================================
CREATE TABLE IF NOT EXISTS mcp_connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  transport TEXT NOT NULL CHECK (transport IN ('stdio', 'ssh_stdio', 'streamable_http', 'http_sse')),
  config_json TEXT NOT NULL,       -- stdio/http/ssh 非明文结构，仅存环境变量名与 SHA256 指纹/known_hosts
  secrets_ciphertext BLOB,         -- 按实例密钥加密的 SSH 私钥/密码/Bearer，屏蔽回读
  env_allowlist_json TEXT NOT NULL DEFAULT '[]',
  handshake_state TEXT NOT NULL DEFAULT 'pending' CHECK (handshake_state IN ('pending', 'healthy', 'drifted', 'error', 'disabled')),
  expose_to_normal_session INTEGER NOT NULL DEFAULT 0 CHECK (expose_to_normal_session IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  last_handshake_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_connection_tools (
  connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  input_schema_json TEXT NOT NULL,
  output_schema_json TEXT,
  read_only_hint INTEGER,          -- NULL=未声明, 0=false, 1=true (仅 1 且 destructive_hint!=1 可入自动只读集)
  destructive_hint INTEGER,
  definition_digest TEXT NOT NULL,
  authorized INTEGER NOT NULL DEFAULT 0 CHECK (authorized IN (0, 1)),
  authorized_mode TEXT CHECK (authorized_mode IN ('read_only', 'manual_debug_only')),
  expose_to_normal_session INTEGER NOT NULL DEFAULT 0 CHECK (expose_to_normal_session IN (0, 1)),
  authorized_at_revision INTEGER,
  PRIMARY KEY (connection_id, tool_name)
);

CREATE TABLE IF NOT EXISTS mcp_connection_calls (
  call_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  session_id TEXT NOT NULL,
  args_redacted_json TEXT NOT NULL,
  preview_text TEXT,
  archive_rel_path TEXT,
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'timeout', 'blocked')),
  duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- ============================================================================
-- Domain 4: UModel 资产实体、三元身份、显式分离拓扑、健康与故障片段
-- ============================================================================
CREATE TABLE IF NOT EXISTS discovery_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('inband_ssh', 'outband_redfish', 'mcp_source')),
  connection_id TEXT REFERENCES mcp_connections(id) ON DELETE SET NULL,
  scope_json TEXT NOT NULL,
  cron_expr TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  misfire_policy TEXT NOT NULL DEFAULT 'skip' CHECK (misfire_policy IN ('skip', 'catch_up_once')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_occurrences (
  plan_id TEXT NOT NULL REFERENCES discovery_plans(id) ON DELETE CASCADE,
  scheduled_at_utc INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'skipped')),
  reason TEXT,
  observation_count INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  finished_at INTEGER,
  PRIMARY KEY (plan_id, scheduled_at_utc)
);

CREATE TABLE IF NOT EXISTS discovery_scan_leases (
  lease_id TEXT PRIMARY KEY,
  plan_id TEXT REFERENCES discovery_plans(id) ON DELETE SET NULL,
  request_key TEXT NOT NULL UNIQUE,
  remote_scan_id TEXT,
  generation INTEGER NOT NULL,
  outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
  lease_expires_at INTEGER NOT NULL,
  settled_at INTEGER
);

CREATE TABLE IF NOT EXISTS ops_assets (
  object_ref TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cluster', 'pod', 'rack', 'node', 'accelerator', 'switch')),
  display_name TEXT NOT NULL,
  physical_key TEXT UNIQUE,
  lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN (
    'pending_admission', 'pending_review', 'pending_debug', 'debugging',
    'pending_delivery', 'in_service', 'maintenance', 'retired'
  )),
  health_state TEXT NOT NULL DEFAULT 'unknown' CHECK (health_state IN ('healthy', 'degraded', 'unhealthy', 'unknown')),
  health_sampled_at INTEGER,
  source_mode TEXT NOT NULL DEFAULT 'discovered' CHECK (source_mode IN ('discovered', 'manual')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_identity_aliases (
  alias_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  alias_kind TEXT NOT NULL CHECK (alias_kind IN ('serial', 'system_uuid', 'redfish_uuid', 'ethernet_mac', 'manual_id')),
  alias_value TEXT NOT NULL,
  paired INTEGER NOT NULL DEFAULT 0 CHECK (paired IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (alias_kind, alias_value)
);

CREATE TABLE IF NOT EXISTS discovery_candidates (
  candidate_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  primary_identity_kind TEXT NOT NULL,
  primary_identity_value TEXT NOT NULL,
  conflict_asset_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'conflict', 'admitted', 'deferred')),
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_observations (
  observation_id TEXT PRIMARY KEY,
  object_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('inband_ssh', 'outband_redfish', 'nhc', 'manual')),
  sampled_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  health TEXT CHECK (health IN ('healthy', 'degraded', 'unhealthy', 'unknown')),
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_topology_relations (
  relation_id TEXT PRIMARY KEY,
  relation_category TEXT NOT NULL CHECK (relation_category IN ('location', 'membership', 'dependency')),
  relation_type TEXT NOT NULL CHECK (relation_type IN ('located_in', 'physical_parent', 'physical_component', 'depends_on', 'connected_to')),
  parent_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  child_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  UNIQUE (relation_type, parent_ref, child_ref)
);

CREATE TABLE IF NOT EXISTS asset_lifecycle_receipts (
  receipt_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  reason TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  evidence_ref TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_transitions (
  transition_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  lifecycle_state TEXT NOT NULL,
  health TEXT NOT NULL CHECK (health IN ('healthy', 'degraded', 'unhealthy', 'unknown')),
  sampled_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_transitions_ref_time ON asset_transitions(object_ref, sampled_at DESC);

CREATE TABLE IF NOT EXISTS fault_segments (
  segment_id TEXT PRIMARY KEY,
  object_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE SET NULL,
  fault_category TEXT NOT NULL CHECK (fault_category IN ('nhc', 'oob_alert', 'network', 'service', 'other')),
  window_start INTEGER NOT NULL,
  window_end INTEGER,
  observation_refs_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL
);

-- ============================================================================
-- Domain 5: 基准方案、双覆盖、POD 交付与五步故障域
-- ============================================================================
CREATE TABLE IF NOT EXISTS benchmark_profiles (
  profile_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  spec_json TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  UNIQUE (profile_id, version)
);

CREATE TABLE IF NOT EXISTS benchmark_profile_drafts (
  draft_id TEXT PRIMARY KEY,
  base_profile_id TEXT,
  base_version INTEGER,
  name TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_runs (
  run_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  profile_id TEXT NOT NULL,
  profile_version INTEGER NOT NULL,
  dispatch_paused INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_paused IN (0, 1)),
  control_revision INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_steps (
  step_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES benchmark_runs(run_id) ON DELETE CASCADE,
  step_name TEXT NOT NULL,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  params_json TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  mandatory INTEGER NOT NULL DEFAULT 1 CHECK (mandatory IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('queued', 'dispatched', 'running', 'completed', 'failed', 'skipped')),
  operation_id TEXT REFERENCES ops_operations(operation_id),
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS benchmark_coverage_baselines (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_name TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  required_rule_json TEXT NOT NULL,
  frozen_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, step_name, target_ref)
);

CREATE TABLE IF NOT EXISTS benchmark_results (
  result_id TEXT PRIMARY KEY,
  step_id TEXT NOT NULL REFERENCES benchmark_steps(step_id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  metrics_json TEXT NOT NULL,
  evidence_uri TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  applicability TEXT NOT NULL DEFAULT 'current' CHECK (applicability IN ('current', 'review_required', 'unavailable')),
  recorded_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nhc_evidences (
  evidence_id TEXT PRIMARY KEY,
  target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  health TEXT NOT NULL CHECK (health IN ('healthy', 'unhealthy', 'unknown')),
  evidence_call_id TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL,
  details_json TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pod_deliveries (
  delivery_id TEXT PRIMARY KEY,
  pod_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  stage TEXT NOT NULL CHECK (stage IN ('debugging', 'accepted', 'activated', 'review_required')),
  acceptance_evidence_ttl_ms INTEGER NOT NULL DEFAULT 86400000,
  nhc_evidence_id TEXT REFERENCES nhc_evidences(evidence_id),
  member_snapshot_sha256 TEXT NOT NULL,
  accepted_at INTEGER,
  activated_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS incidents (
  incident_id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  current_step INTEGER NOT NULL DEFAULT 1 CHECK (current_step BETWEEN 1 AND 5),
  observe_only INTEGER NOT NULL DEFAULT 1 CHECK (observe_only = 1),
  parts_replaced INTEGER NOT NULL DEFAULT 0 CHECK (parts_replaced IN (0, 1)),
  nhc_evidence_id TEXT REFERENCES nhc_evidences(evidence_id),
  status TEXT NOT NULL CHECK (status IN ('open', 'maintenance', 'recheck_pending', 'closed')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS incident_steps (
  incident_id TEXT NOT NULL REFERENCES incidents(incident_id) ON DELETE CASCADE,
  step_no INTEGER NOT NULL CHECK (step_no BETWEEN 1 AND 5),
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
  log_excerpt TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (incident_id, step_no)
);

CREATE TABLE IF NOT EXISTS incident_hypotheses (
  hypothesis_id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(incident_id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  supporting_evidence_json TEXT NOT NULL,
  counter_evidence_json TEXT NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by IN ('model', 'operator')),
  created_at INTEGER NOT NULL
);

-- ============================================================================
-- Domain 6: 材料、ContextManifest、实体锚定记忆与 RSI / Skill 进化域
-- ============================================================================
CREATE TABLE IF NOT EXISTS materials (
  material_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS context_manifests (
  manifest_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  task_revision INTEGER,
  task_control_revision INTEGER,
  object_subgraph_digest TEXT NOT NULL,
  message_refs_json TEXT NOT NULL,
  material_refs_json TEXT NOT NULL,
  memory_refs_json TEXT NOT NULL,
  skill_refs_json TEXT NOT NULL,
  total_bytes INTEGER NOT NULL,
  estimated_tokens INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  memory_id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global_preference', 'cluster', 'hardware_profile', 'topology_pattern', 'task_type')),
  scope_value TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  review_state TEXT NOT NULL DEFAULT 'active' CHECK (review_state IN ('draft', 'active', 'stale', 'revoked')),
  stale_reason TEXT,
  source_conversation_id TEXT NOT NULL,
  source_message_seq INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS run_memories (
  run_id TEXT NOT NULL,
  memory_id TEXT NOT NULL REFERENCES memories(memory_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  PRIMARY KEY (run_id, memory_id)
);

CREATE TABLE IF NOT EXISTS memory_entity_links (
  memory_id TEXT NOT NULL REFERENCES memories(memory_id) ON DELETE CASCADE,
  object_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  PRIMARY KEY (memory_id, entity_kind, object_ref)
);

CREATE TABLE IF NOT EXISTS experience_candidates (
  candidate_id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('accepted_task', 'user_correction')),
  counter_artifact_id TEXT,
  summary TEXT NOT NULL,
  draft_skill_md TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'evaluated', 'promoted', 'rejected')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_bundles (
  skill_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  scope_label TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('skill_md_main_document', 'skill_bundle', 'rsi_proposal')),
  source_sha256 TEXT NOT NULL,
  instructions TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  review_state TEXT NOT NULL DEFAULT 'draft' CHECK (review_state IN ('draft', 'active', 'stale', 'revoked')),
  stale_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  approved_at INTEGER,
  PRIMARY KEY (skill_id, version)
);

CREATE TABLE IF NOT EXISTS skill_bundle_files (
  skill_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  rel_path TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('main', 'reference', 'asset', 'script', 'other')),
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,   -- 惰性只读存储，禁止自动执行或挂载为可运行目录
  PRIMARY KEY (skill_id, version, rel_path),
  FOREIGN KEY (skill_id, version) REFERENCES skill_bundles(skill_id, version) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS skill_proposals (
  proposal_id TEXT PRIMARY KEY,
  candidate_id TEXT REFERENCES experience_candidates(candidate_id),
  skill_id TEXT NOT NULL,
  draft_markdown TEXT NOT NULL,
  eval_model_ref TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_eval', 'ready_to_sign', 'signed', 'rejected', 'rolled_back')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_evaluation_runs (
  eval_run_id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES skill_proposals(proposal_id) ON DELETE CASCADE,
  arm_a_baseline_pass INTEGER NOT NULL,
  arm_b_current_pass INTEGER NOT NULL,
  arm_c_candidate_pass INTEGER NOT NULL,
  total_cases INTEGER NOT NULL,
  forbidden_reuse_hits INTEGER NOT NULL DEFAULT 0,
  report_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

---

## 3. 核心状态机合法跃迁校验表（代码级防线）

| 状态机 | 合法跃迁集合 | 跨状态硬守卫 |
| :--- | :--- | :--- |
| **`tasks.status` (5 态)** | `active ↔ waiting_user`；`active → interrupted / completed / cancelled`；`interrupted → active` | 暂停意图 (`control_intent='pause'`) 期间 `agent/turn-stopping` 禁止写回 `active`；完成前必须核对 `outputs/` SHA-256 |
| **`ops_assets.lifecycle_state` (8 个可用资产态；无借出)** | `pending_admission → pending_review → pending_debug → debugging → pending_delivery → in_service ⇄ maintenance`；`in_service → retired → pending_review`；`debugging / maintenance → pending_review` | `pending_debug → debugging` 强制校验 D-17 全组成员无 `physical_holds`；`pending_delivery → in_service` 强制核对双覆盖 + NHC TTL + 无换件 |
| **`ops_operations.effect_state` (5 态)** | `prepared → dispatched → completed / failed / unknown`；`unknown → completed / failed` | 成功、失败或取消均须有原键同作业的远端退出证明；仅本地失败、受理取消或超时均不允许释放。证明成立才允许释放 `physical_holds`；迟到旧 `generation` 回执仅记录不关闭新 `ops_waits` |
| **`memories / skill_bundles.review_state`** | `draft → active ↔ stale → active / revoked` | 检测到 `ops_assets` 换件或 `asset_topology_relations` 变更时，事务内把关联 `active` 记录批量置为 `stale` |

## 4. M4 增量迁移（`002_controlled_mcp.sql`）

- 先在独立 SQLite 副本核对完整性、外键、全部版本号、基线 DDL 和 TaskReasonSpec，再取得与应用、备份和恢复共用的实例独占锁，复核后以同步 `BEGIN IMMEDIATE` 完成迁移。v1 演进为 v2，不以伪造版本号跳过结构校验，旧工具目录、已脱敏调用历史与密文保留；因缺少授权时的摘要/版本证明，旧授权全部撤销并强制重新握手、同步和人工授权。
- 普通会话显式开放来自原有连接与工具行上的授权开关，辅以连接修订、工具摘要、Schema 验证和 epoch；`mcp_tool_exposure_policies` 是只读投影，无独立权限写入表。助手唯一、持久的会话身份使用 `mcp_session_authority`；普通会话临时工具注册依据该投影及 Gateway 准入规则在会话作用域生成，不通过另一张表复制授权事实。
- v1 历史调用默认使用修订 `1`（旧版未单独记修订），保留历史结果类别；新调用必须写入真实连接版本与是否丢应答。备份不升级源库，原生 `VACUUM INTO` 包仍可装入 v1/v2；恢复在暂存库上完成升级、密文移除与所有授权撤销，复核后才切换受管目录。

```sql
ALTER TABLE mcp_connection_tools ADD COLUMN authorized_digest TEXT;
ALTER TABLE mcp_connection_tools ADD COLUMN schema_error TEXT;
ALTER TABLE mcp_connection_tools ADD COLUMN authorization_epoch INTEGER NOT NULL DEFAULT 0 CHECK (authorization_epoch >= 0);

ALTER TABLE mcp_connection_calls ADD COLUMN connection_revision INTEGER NOT NULL DEFAULT 1 CHECK (connection_revision >= 1);
ALTER TABLE mcp_connection_calls ADD COLUMN outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1));

CREATE TABLE mcp_session_authority (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  assistant_session_id TEXT NOT NULL UNIQUE CHECK (length(assistant_session_id) > 0)
);

-- A v1 grant is missing its reviewed digest. Preserve the directory and call history,
-- but require a fresh handshake, Schema validation and explicit re-authorization.
UPDATE mcp_connections
SET handshake_state = CASE WHEN enabled = 0 THEN 'disabled' ELSE 'pending' END,
    expose_to_normal_session = 0,
    last_handshake_at = NULL;
UPDATE mcp_connection_tools
SET authorized = 0, authorized_mode = NULL, authorized_at_revision = NULL, expose_to_normal_session = 0;

-- A projection, not a second authority: UI never enables ordinary exposure by writing a parallel table.
CREATE VIEW mcp_tool_exposure_policies AS
SELECT t.connection_id, c.revision AS connection_revision, t.tool_name,
       (c.expose_to_normal_session = 1 AND t.expose_to_normal_session = 1) AS expose_to_ordinary_sessions,
       (c.enabled = 1 AND c.handshake_state = 'healthy' AND t.authorized = 1
        AND t.authorized_mode IS 'read_only' AND t.read_only_hint IS 1 AND t.destructive_hint IS NOT 1
        AND t.schema_error IS NULL AND t.authorized_at_revision IS c.revision
        AND t.authorized_digest IS t.definition_digest) AS enabled,
       c.updated_at
FROM mcp_connection_tools AS t
JOIN mcp_connections AS c ON c.id = t.connection_id;
```

## 5. M5 增量迁移（`003_cluster_ledger.sql`）

- 同一计划 UTC 时点只关联一个 D-09 租约；原提供方标识、授权修订和调用绑定保持在原受理账本中，不从可修改的计划反推历史。运行代次 `generation`、租约乐观版本 `version`、覆盖率 `coverage` 分别记录；未知覆盖使用 SQL NULL。历史没有提供方快照的租约保留原证据而不假造快照。原键、提供方绑定、已记录的提交与远端编号不可改写；代次和租约版本不可回退。恢复拒绝覆盖任何归档未含的未结 discovery lease。
- `discovery_identity_batches` 保证同一扫描结果不可换内容重放，`asset_identity_commands` 存入纳管/手工登记的稳定请求摘要与逐项结果；候选自身保留准确纳管对象引用。生命周期重复请求使用原摘要及原回执；退役/重新接管要引用绑定相同资产、代次和修订的处置凭据，不以自由文本解锁。
- `runtime_state.topology_revision` 全局单调递增，与边变更在同一事务。任何硬件/拓扑变化记录独立 `asset_drift_events`，为覆盖降级及后续 RSI 消费保留实体与证据。旧版 v1/v2 全程结构核验并逐级升级，不修改两份已发布迁移。

```sql
-- Provider and binding stay attached to the original request, even if the plan or
-- its current connection is later changed/deleted. v1/v2 rows without a snapshot
-- remain unverified; never infer a new provider while importing history.
ALTER TABLE discovery_scan_leases ADD COLUMN provider_id TEXT;
ALTER TABLE discovery_scan_leases ADD COLUMN provider_revision INTEGER CHECK (provider_revision IS NULL OR provider_revision > 0);
ALTER TABLE discovery_scan_leases ADD COLUMN scheduled_at_utc INTEGER;
ALTER TABLE discovery_scan_leases ADD COLUMN submitted_at INTEGER;
ALTER TABLE discovery_scan_leases ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE discovery_scan_leases ADD COLUMN coverage REAL CHECK (coverage IS NULL OR (coverage >= 0 AND coverage <= 100));
ALTER TABLE discovery_scan_leases ADD COLUMN binding_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE discovery_plans ADD COLUMN cursor_at_utc INTEGER;
ALTER TABLE discovery_occurrences ADD COLUMN lease_id TEXT REFERENCES discovery_scan_leases(lease_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX idx_discovery_lease_occurrence
  ON discovery_scan_leases(plan_id, scheduled_at_utc) WHERE plan_id IS NOT NULL AND scheduled_at_utc IS NOT NULL;
CREATE UNIQUE INDEX idx_discovery_occurrence_lease
  ON discovery_occurrences(lease_id) WHERE lease_id IS NOT NULL;
CREATE INDEX idx_discovery_unsettled_lease
  ON discovery_scan_leases(lease_expires_at) WHERE settled_at IS NULL;

-- Compare with IS NOT so NULL cannot be used to erase an original binding.
-- An incomplete old record must be reconciled manually, never re-bound.
CREATE TRIGGER trg_discovery_lease_original_binding
BEFORE UPDATE ON discovery_scan_leases
WHEN OLD.request_key IS NOT NEW.request_key
  OR OLD.provider_id IS NOT NEW.provider_id
  OR OLD.provider_revision IS NOT NEW.provider_revision
  OR OLD.scheduled_at_utc IS NOT NEW.scheduled_at_utc
  OR OLD.binding_json IS NOT NEW.binding_json
  OR (OLD.remote_scan_id IS NOT NULL AND OLD.remote_scan_id IS NOT NEW.remote_scan_id)
  OR (OLD.submitted_at IS NOT NULL AND OLD.submitted_at IS NOT NEW.submitted_at)
  OR NEW.version < OLD.version
  OR NEW.generation < OLD.generation
BEGIN
  SELECT RAISE(ABORT, 'immutable_discovery_lease_binding');
END;

ALTER TABLE discovery_candidates ADD COLUMN admitted_asset_ref TEXT REFERENCES ops_assets(object_ref) ON DELETE SET NULL;
CREATE INDEX idx_discovery_candidates_batch ON discovery_candidates(batch_id, status, candidate_id);
CREATE INDEX idx_discovery_observations_ref_time ON discovery_observations(object_ref, sampled_at DESC);

CREATE TABLE discovery_identity_batches (
  batch_id TEXT PRIMARY KEY,
  input_digest TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE TABLE asset_identity_commands (
  request_key TEXT PRIMARY KEY,
  command_kind TEXT NOT NULL CHECK(command_kind IN ('admit_batch', 'manual_register', 'defer_batch', 'review_unpaired_mac')),
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

ALTER TABLE asset_lifecycle_receipts ADD COLUMN request_digest TEXT;
ALTER TABLE asset_lifecycle_receipts ADD COLUMN result_json TEXT;

CREATE TABLE asset_disposition_evidence (
  evidence_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  generation INTEGER NOT NULL,
  asset_revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('retirement', 'retake')),
  note TEXT NOT NULL CHECK (length(trim(note)) > 0),
  recorded_at INTEGER NOT NULL
);
CREATE INDEX idx_asset_disposition_target ON asset_disposition_evidence(object_ref, generation, asset_revision);

ALTER TABLE runtime_state ADD COLUMN topology_revision INTEGER NOT NULL DEFAULT 1 CHECK (topology_revision > 0);
CREATE INDEX idx_asset_topology_child ON asset_topology_relations(child_ref, relation_category);
CREATE INDEX idx_asset_topology_parent ON asset_topology_relations(parent_ref, relation_category);

CREATE TABLE asset_drift_events (
  event_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
  cause TEXT NOT NULL CHECK (cause IN ('hardware_changed', 'topology_changed')),
  evidence_ref TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_asset_drift_object_time ON asset_drift_events(object_ref, observed_at DESC);
```

## M6：原作业绑定、退出回执与物理占用（迁移 004）

远端 `remote_exit_generation` 是 Cluskit2 基准结果记录的 16 个随机字节编码成的 32 位小写十六进制字符串，不是本地恢复代际。SQLite 分别校验远端退出证据与本地恢复代际。旧作业不推测提供方修订或重建占用清单。

恢复隔离时，原键只读查证只能记证据。人工确认安全基线并解除隔离后，负责人可明确选择重新核对原作业。服务先落一份当前代际的不可变查询凭条，再发一次新的原键只读查询；不能复用旧回包。凭条绑定原提供方、请求键、作业、Wait 及版本；只有本次查询的已封存退出证明匹配，才原子关闭原 Wait 并释放它自己的物理占用。再次恢复、Wait 已换代或未确认退出时，仍保留锁。

```sql
-- No backfill for historical operations: a missing original binding is not evidence.
CREATE TABLE ops_operation_bindings (
  operation_id TEXT PRIMARY KEY REFERENCES ops_operations(operation_id),
  provider_revision TEXT NOT NULL CHECK (length(trim(provider_revision)) > 0),
  input_digest TEXT NOT NULL CHECK (length(trim(input_digest)) > 0),
  target_snapshot_json TEXT NOT NULL CHECK (json_valid(target_snapshot_json))
);
CREATE TRIGGER immutable_operation_binding BEFORE UPDATE ON ops_operation_bindings
BEGIN SELECT RAISE(ABORT,'immutable_operation_binding'); END;
CREATE TRIGGER retained_operation_binding BEFORE DELETE ON ops_operation_bindings
BEGIN SELECT RAISE(ABORT,'retained_operation_binding'); END;
CREATE TRIGGER immutable_operation_key BEFORE UPDATE ON ops_operations
WHEN OLD.provider_id IS NOT NEW.provider_id OR OLD.request_key IS NOT NEW.request_key
  OR OLD.operation_id IS NOT NEW.operation_id OR OLD.params_digest IS NOT NEW.params_digest
  OR OLD.generation IS NOT NEW.generation OR OLD.kind IS NOT NEW.kind
  OR (OLD.remote_job_id IS NOT NULL AND OLD.remote_job_id IS NOT NEW.remote_job_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;

-- Recovery is a new *observation*, never a second dispatch. The former
-- generation of an Operation/Wait remains immutable even after owner review.
CREATE TABLE ops_recovery_lookups (
  attempt_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES ops_operation_bindings(operation_id),
  original_generation INTEGER NOT NULL,
  reviewed_generation INTEGER NOT NULL CHECK (reviewed_generation > original_generation),
  wait_id TEXT NOT NULL REFERENCES ops_waits(wait_id), wait_version INTEGER NOT NULL,
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, remote_job_id TEXT,
  review_record TEXT NOT NULL, started_at INTEGER NOT NULL
);
CREATE TRIGGER immutable_recovery_lookup BEFORE UPDATE ON ops_recovery_lookups
BEGIN SELECT RAISE(ABORT,'immutable_recovery_lookup'); END;
CREATE TRIGGER retained_recovery_lookup BEFORE DELETE ON ops_recovery_lookups
BEGIN SELECT RAISE(ABORT,'retained_recovery_lookup'); END;
CREATE TRIGGER forbid_recovery_lookup_replacement BEFORE INSERT ON ops_recovery_lookups
WHEN EXISTS (SELECT 1 FROM ops_recovery_lookups WHERE attempt_id=NEW.attempt_id)
BEGIN SELECT RAISE(ABORT,'immutable_recovery_lookup'); END;
-- Persist independently of Wait closure. Late/stale observations remain available
-- without authorizing changes to today's workload or releasing hardware.
CREATE TABLE ops_effect_receipts (
  receipt_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES ops_operations(operation_id),
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, generation INTEGER NOT NULL,
  remote_job_id TEXT, remote_exit_generation TEXT, remote_execution_state TEXT,
  remote_exit_verified INTEGER NOT NULL CHECK (remote_exit_verified IN (0,1)),
  outcome TEXT NOT NULL, received_at INTEGER NOT NULL,
  recovery_attempt_id TEXT UNIQUE REFERENCES ops_recovery_lookups(attempt_id)
);
CREATE INDEX idx_ops_receipt_by_operation ON ops_effect_receipts(operation_id,received_at);
CREATE TRIGGER immutable_effect_receipt BEFORE UPDATE ON ops_effect_receipts
BEGIN SELECT RAISE(ABORT,'immutable_effect_receipt'); END;
CREATE TRIGGER retained_effect_receipt BEFORE DELETE ON ops_effect_receipts
BEGIN SELECT RAISE(ABORT,'retained_effect_receipt'); END;

CREATE TABLE ops_hold_members (
  hold_id TEXT PRIMARY KEY REFERENCES physical_holds(hold_id),
  operation_id TEXT NOT NULL REFERENCES ops_operation_bindings(operation_id),
  physical_key TEXT NOT NULL, object_ref TEXT NOT NULL,
  UNIQUE(operation_id,physical_key)
);
CREATE TRIGGER immutable_hold_member BEFORE UPDATE ON ops_hold_members
BEGIN SELECT RAISE(ABORT,'immutable_hold_member'); END;
CREATE TRIGGER retained_hold_member BEFORE DELETE ON ops_hold_members
BEGIN SELECT RAISE(ABORT,'retained_hold_member'); END;
CREATE TABLE ops_hold_releases (
  hold_id TEXT PRIMARY KEY REFERENCES ops_hold_members(hold_id),
  receipt_id TEXT NOT NULL REFERENCES ops_effect_receipts(receipt_id),
  released_at INTEGER NOT NULL
);
-- Even another plugin cannot mark a managed hold released using a local failure,
-- an acknowledgement of cancel, a different job, or evidence from before restore.
CREATE TRIGGER proved_hold_release BEFORE INSERT ON ops_hold_releases
WHEN NOT EXISTS (
  SELECT 1 FROM ops_effect_receipts r JOIN ops_operations o ON o.operation_id=r.operation_id
    JOIN ops_hold_members m ON m.operation_id=o.operation_id
    JOIN physical_holds h ON h.hold_id=m.hold_id
    JOIN runtime_state s ON s.singleton=1
  WHERE m.hold_id=NEW.hold_id AND r.receipt_id=NEW.receipt_id
    AND s.recovery_quarantine=0 AND r.generation=o.generation
    AND ((s.recovery_generation=o.generation AND r.recovery_attempt_id IS NULL) OR EXISTS (
      SELECT 1 FROM ops_recovery_lookups a JOIN ops_waits w ON w.wait_id=a.wait_id
      WHERE a.attempt_id=r.recovery_attempt_id AND a.operation_id=o.operation_id
      AND a.original_generation=o.generation AND a.reviewed_generation=s.recovery_generation
      AND a.review_record=s.quarantine_reason AND a.started_at<=r.received_at
      AND a.provider_id=o.provider_id AND a.request_key=o.request_key
      AND (a.remote_job_id IS NULL OR a.remote_job_id=r.remote_job_id)
      AND w.operation_id=o.operation_id AND w.version=a.wait_version AND w.closed_at IS NULL))
    AND h.holder_ref=m.operation_id AND h.generation=o.generation AND h.physical_key=m.physical_key AND h.object_ref=m.object_ref
    AND r.provider_id=o.provider_id AND r.request_key=o.request_key AND r.remote_job_id=o.remote_job_id
    AND length(trim(r.remote_job_id))>0 AND r.remote_exit_verified=1 AND r.remote_execution_state='EXITED'
    AND length(r.remote_exit_generation)=32 AND r.remote_exit_generation NOT GLOB '*[^0123456789abcdef]*' AND length(CAST(r.remote_exit_generation AS BLOB))=32 AND h.released_at IS NULL
    AND ((r.outcome='completed' AND o.effect_state='completed') OR (r.outcome IN ('failed','cancelled') AND o.effect_state='failed'))
)
BEGIN SELECT RAISE(ABORT,'verified_exit_required'); END;
CREATE TRIGGER immutable_hold_release BEFORE UPDATE ON ops_hold_releases
BEGIN SELECT RAISE(ABORT,'immutable_hold_release'); END;
CREATE TRIGGER retained_hold_release BEFORE DELETE ON ops_hold_releases
BEGIN SELECT RAISE(ABORT,'retained_hold_release'); END;
CREATE TRIGGER guard_managed_hold BEFORE UPDATE ON physical_holds
WHEN EXISTS (SELECT 1 FROM ops_hold_members WHERE hold_id=OLD.hold_id)
 AND (NEW.physical_key IS NOT OLD.physical_key OR NEW.object_ref IS NOT OLD.object_ref OR NEW.hold_id IS NOT OLD.hold_id
  OR NEW.holder_ref IS NOT OLD.holder_ref OR NEW.holder_kind IS NOT OLD.holder_kind OR NEW.generation IS NOT OLD.generation
  OR NEW.acquired_at IS NOT OLD.acquired_at OR NOT EXISTS (
    SELECT 1 FROM ops_hold_releases WHERE hold_id=OLD.hold_id AND released_at=NEW.released_at))
BEGIN SELECT RAISE(ABORT,'verified_exit_required'); END;
CREATE TRIGGER forbid_ops_operation_bindings_replacement BEFORE INSERT ON ops_operation_bindings
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_ops_effect_receipts_replacement BEFORE INSERT ON ops_effect_receipts
WHEN EXISTS (SELECT 1 FROM ops_effect_receipts WHERE receipt_id=NEW.receipt_id OR recovery_attempt_id=NEW.recovery_attempt_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_ops_hold_releases_replacement BEFORE INSERT ON ops_hold_releases
WHEN EXISTS (SELECT 1 FROM ops_hold_releases WHERE hold_id=NEW.hold_id)
BEGIN SELECT RAISE(ABORT,'immutable_operation_evidence'); END;
CREATE TRIGGER forbid_managed_member_replacement BEFORE INSERT ON ops_hold_members
WHEN EXISTS (SELECT 1 FROM ops_hold_members WHERE hold_id=NEW.hold_id OR (operation_id=NEW.operation_id AND physical_key=NEW.physical_key))
BEGIN SELECT RAISE(ABORT,'immutable_hold_member'); END;
CREATE TRIGGER forbid_managed_hold_replacement BEFORE INSERT ON physical_holds
WHEN EXISTS (SELECT 1 FROM ops_hold_members m JOIN physical_holds h USING(hold_id)
  WHERE h.hold_id=NEW.hold_id OR (h.physical_key=NEW.physical_key AND h.released_at IS NULL AND NEW.released_at IS NULL))
BEGIN SELECT RAISE(ABORT,'managed_hold_conflict'); END;
CREATE TRIGGER forbid_managed_operation_replacement BEFORE INSERT ON ops_operations
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings b JOIN ops_operations o USING(operation_id)
  WHERE o.operation_id=NEW.operation_id OR (o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key))
BEGIN SELECT RAISE(ABORT,'immutable_operation_key'); END;
-- The participant set is mutable only during the initial admission transaction,
-- before the Wait is created. It cannot grow during an outstanding Lookup.
CREATE TRIGGER seal_hold_set_at_wait BEFORE INSERT ON ops_hold_members
WHEN NOT EXISTS (
 SELECT 1 FROM ops_operations o JOIN physical_holds h ON h.hold_id=NEW.hold_id
 JOIN runtime_state s ON s.singleton=1 WHERE o.operation_id=NEW.operation_id
 AND o.effect_state='prepared' AND o.generation=s.recovery_generation AND s.recovery_quarantine=0
 AND h.holder_ref=NEW.operation_id AND h.generation=o.generation AND h.released_at IS NULL
 AND h.physical_key=NEW.physical_key AND h.object_ref=NEW.object_ref
 AND NOT EXISTS (SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id)
)
BEGIN SELECT RAISE(ABORT,'sealed_hold_membership'); END;
CREATE TRIGGER immutable_managed_wait BEFORE UPDATE ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=OLD.operation_id)
 AND (OLD.wait_id IS NOT NEW.wait_id OR OLD.operation_id IS NOT NEW.operation_id
   OR OLD.kind IS NOT NEW.kind OR OLD.target_ref IS NOT NEW.target_ref OR NEW.version<=OLD.version
   OR OLD.closed_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'immutable_managed_wait'); END;
CREATE TRIGGER retained_managed_wait BEFORE DELETE ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_operation_bindings WHERE operation_id=OLD.operation_id)
BEGIN SELECT RAISE(ABORT,'retained_managed_wait'); END;
CREATE TRIGGER forbid_wait_replacement BEFORE INSERT ON ops_waits
WHEN EXISTS (SELECT 1 FROM ops_waits w JOIN ops_operation_bindings b ON b.operation_id=w.operation_id WHERE w.wait_id=NEW.wait_id)
BEGIN SELECT RAISE(ABORT,'immutable_managed_wait'); END;
```

## M7：基准双分母、证据与交付（迁移 005）

以下是正式递增迁移；不改 v1–v4 已发布表定义或迁移历史。既有结果没有可信来源绑定时仅作为历史，不升级为有效成绩。所有写入继续使用同步事务，网络和原件 I/O 在事务外完成，提交前重验。

```sql
-- Published revisions never alter an admitted run; default binding has its own monotonic epoch.
ALTER TABLE benchmark_profiles RENAME TO benchmark_profiles_v4;
CREATE TABLE benchmark_profiles (
  profile_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version > 0),
  name TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  spec_json TEXT NOT NULL, parser_version TEXT NOT NULL, published_at INTEGER NOT NULL,
  PRIMARY KEY(profile_id,version)
);
-- v4 allowed NULL TEXT PRIMARY KEY and nonpositive/mistyped versions. Preserve
-- these rows for inspection without giving them a v5 executable profile/version.
CREATE TABLE benchmark_unpublishable_v4_profiles AS SELECT * FROM benchmark_profiles_v4
 WHERE profile_id IS NULL OR typeof(version)<>'integer' OR version<=0;
INSERT INTO benchmark_profiles SELECT * FROM benchmark_profiles_v4
 WHERE profile_id IS NOT NULL AND typeof(version)='integer' AND version>0;
CREATE TABLE benchmark_profile_default (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  profile_id TEXT, version INTEGER, epoch INTEGER NOT NULL CHECK(epoch>0),
  CHECK((profile_id IS NULL)=(version IS NULL)), FOREIGN KEY(profile_id,version) REFERENCES benchmark_profiles(profile_id,version)
);
INSERT INTO benchmark_profile_default SELECT 1,
  CASE WHEN count(*)=1 THEN min(profile_id) END, CASE WHEN count(*)=1 THEN min(version) END,1
 FROM benchmark_profiles_v4 WHERE is_default=1 AND NOT EXISTS
 (SELECT 1 FROM benchmark_unpublishable_v4_profiles WHERE is_default=1);
DROP TABLE benchmark_profiles_v4;
CREATE TRIGGER benchmark_profiles_immutable BEFORE UPDATE ON benchmark_profiles
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_profile'); END;
CREATE TRIGGER benchmark_profiles_retained BEFORE DELETE ON benchmark_profiles
BEGIN SELECT RAISE(ABORT,'retained_benchmark_profile'); END;
CREATE TRIGGER benchmark_profiles_no_replace BEFORE INSERT ON benchmark_profiles
WHEN EXISTS(SELECT 1 FROM benchmark_profiles WHERE profile_id=NEW.profile_id AND version=NEW.version)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_profile'); END;
CREATE TABLE benchmark_commands (
  request_key TEXT PRIMARY KEY, command_kind TEXT NOT NULL,
  request_digest TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE benchmark_run_bindings (
  run_id TEXT PRIMARY KEY REFERENCES benchmark_runs(run_id),
  generation INTEGER NOT NULL, default_epoch INTEGER, admitted_digest TEXT NOT NULL,
  binding_json TEXT NOT NULL, admitted_at INTEGER NOT NULL
);
CREATE TRIGGER benchmark_admission_immutable BEFORE UPDATE ON benchmark_run_bindings
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_admission'); END;
CREATE TRIGGER benchmark_admission_retained BEFORE DELETE ON benchmark_run_bindings
BEGIN SELECT RAISE(ABORT,'retained_benchmark_admission'); END;
CREATE TRIGGER benchmark_admission_no_replace BEFORE INSERT ON benchmark_run_bindings
WHEN EXISTS(SELECT 1 FROM benchmark_run_bindings WHERE run_id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_admission'); END;
CREATE TABLE benchmark_plan_cells (
  cell_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES benchmark_run_bindings(run_id),
  step_id TEXT NOT NULL REFERENCES benchmark_steps(step_id),
  step_name TEXT NOT NULL, scope_kind TEXT NOT NULL CHECK(scope_kind IN ('node','group')),
  target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref), mandatory INTEGER NOT NULL CHECK(mandatory IN (0,1)),
  required_rule_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(step_id,target_ref)
);
CREATE INDEX idx_benchmark_plan_run ON benchmark_plan_cells(run_id,active,step_name,target_ref);
CREATE TRIGGER benchmark_baseline_immutable BEFORE UPDATE ON benchmark_coverage_baselines
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_baseline'); END;
CREATE TRIGGER benchmark_baseline_retained BEFORE DELETE ON benchmark_coverage_baselines
BEGIN SELECT RAISE(ABORT,'retained_benchmark_baseline'); END;
CREATE TRIGGER benchmark_baseline_no_replace BEFORE INSERT ON benchmark_coverage_baselines
WHEN EXISTS(SELECT 1 FROM benchmark_coverage_baselines WHERE task_id=NEW.task_id AND step_name=NEW.step_name AND target_ref=NEW.target_ref)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_baseline'); END;
CREATE TRIGGER benchmark_already_committed BEFORE UPDATE ON benchmark_steps
WHEN (OLD.operation_id IS NOT NULL OR EXISTS(SELECT 1 FROM ops_operations WHERE step_id=OLD.step_id AND kind='benchmark_run'))
 AND (OLD.step_id IS NOT NEW.step_id OR OLD.run_id IS NOT NEW.run_id OR OLD.step_name IS NOT NEW.step_name
   OR OLD.depends_on_json IS NOT NEW.depends_on_json OR OLD.params_json IS NOT NEW.params_json OR OLD.parser_version IS NOT NEW.parser_version
   OR OLD.mandatory IS NOT NEW.mandatory OR OLD.revision IS NOT NEW.revision
   OR (OLD.operation_id IS NOT NULL AND OLD.operation_id IS NOT NEW.operation_id))
BEGIN SELECT RAISE(ABORT,'benchmark_step_committed'); END;
CREATE TRIGGER benchmark_cells_after_commit BEFORE UPDATE ON benchmark_plan_cells
WHEN EXISTS(SELECT 1 FROM benchmark_steps s WHERE s.step_id=OLD.step_id AND (s.operation_id IS NOT NULL OR s.status<>'queued'))
BEGIN SELECT RAISE(ABORT,'benchmark_step_committed'); END;
-- Only a receipt collected by the pinned benchmark adapter can be linked as
-- current validation evidence. Historical pre-M7 result rows are not backfilled.
CREATE TABLE benchmark_result_sources (
  result_id TEXT PRIMARY KEY REFERENCES benchmark_results(result_id),
  provider_id TEXT NOT NULL, request_key TEXT NOT NULL, provider_revision TEXT NOT NULL,
  remote_job_id TEXT NOT NULL, native_result_id TEXT NOT NULL,
  remote_fingerprint TEXT NOT NULL, original_sha256 TEXT, original_bytes BLOB,
  rule_binding_json TEXT NOT NULL CHECK(json_valid(rule_binding_json)),
  observed_at INTEGER NOT NULL,
  CHECK ((original_sha256 IS NULL AND original_bytes IS NULL) OR
   (length(original_sha256)=64 AND original_sha256 NOT GLOB '*[^0123456789abcdef]*'
    AND typeof(original_bytes)='blob' AND length(original_bytes) BETWEEN 1 AND 262144))
);
CREATE INDEX benchmark_results_by_step ON benchmark_results(step_id,object_ref,recorded_at);
CREATE TRIGGER benchmark_result_source_is_bound BEFORE INSERT ON benchmark_result_sources
WHEN NOT EXISTS (
 SELECT 1 FROM benchmark_results r
 JOIN benchmark_steps s ON r.step_id=s.step_id AND s.operation_id=r.operation_id
 JOIN ops_operations o ON o.operation_id=r.operation_id AND o.step_id=r.step_id AND o.kind='benchmark_run'
 JOIN ops_operation_bindings b ON b.operation_id=o.operation_id
 WHERE r.result_id=NEW.result_id AND o.provider_id=NEW.provider_id AND o.request_key=NEW.request_key
 AND o.remote_job_id=NEW.remote_job_id AND b.provider_revision=NEW.provider_revision AND NEW.observed_at>=o.created_at
)
BEGIN SELECT RAISE(ABORT,'benchmark_result_origin_required'); END;
CREATE TRIGGER immutable_benchmark_result_source_update BEFORE UPDATE ON benchmark_result_sources
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_benchmark_result_source_delete BEFORE DELETE ON benchmark_result_sources
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_benchmark_result_source_replace BEFORE INSERT ON benchmark_result_sources
WHEN EXISTS (SELECT 1 FROM benchmark_result_sources WHERE result_id=NEW.result_id)
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result_source'); END;
CREATE TRIGGER immutable_attributed_benchmark_result BEFORE UPDATE ON benchmark_results
WHEN EXISTS (SELECT 1 FROM benchmark_result_sources WHERE result_id=OLD.result_id) AND
 (NEW.result_id IS NOT OLD.result_id OR NEW.step_id IS NOT OLD.step_id OR NEW.operation_id IS NOT OLD.operation_id OR
  NEW.object_ref IS NOT OLD.object_ref OR NEW.metrics_json IS NOT OLD.metrics_json OR NEW.evidence_uri IS NOT OLD.evidence_uri OR
  NEW.parser_version IS NOT OLD.parser_version OR NEW.recorded_at IS NOT OLD.recorded_at OR
  OLD.applicability<>'current' AND NEW.applicability='current')
BEGIN SELECT RAISE(ABORT,'immutable_benchmark_result'); END;
-- Independent NHC authority, owner-approved per source/revision/schema. Never an assistant grant.
CREATE TABLE nhc_source_binding (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 tool_digest TEXT NOT NULL CHECK(length(tool_digest)=64),
 generation INTEGER NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), updated_at INTEGER NOT NULL
);
CREATE TABLE nhc_source_actions (
 request_key TEXT PRIMARY KEY, action_digest TEXT NOT NULL, receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json))
);
CREATE TABLE nhc_checks (
 check_id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 generation INTEGER NOT NULL, binding_revision INTEGER NOT NULL, connection_id TEXT NOT NULL,
 connection_revision INTEGER NOT NULL, tool_digest TEXT NOT NULL,
 scope_digest TEXT NOT NULL, addresses_json TEXT NOT NULL CHECK(json_valid(addresses_json)), requested_at INTEGER NOT NULL, request_digest TEXT NOT NULL,
 evidence_id TEXT UNIQUE REFERENCES nhc_evidences(evidence_id)
);
CREATE TRIGGER immutable_nhc_check BEFORE UPDATE ON nhc_checks
WHEN OLD.check_id IS NOT NEW.check_id OR OLD.request_key IS NOT NEW.request_key OR OLD.target_ref IS NOT NEW.target_ref
 OR OLD.generation IS NOT NEW.generation OR OLD.binding_revision IS NOT NEW.binding_revision
 OR OLD.connection_id IS NOT NEW.connection_id OR OLD.connection_revision IS NOT NEW.connection_revision OR OLD.tool_digest IS NOT NEW.tool_digest
 OR OLD.scope_digest IS NOT NEW.scope_digest OR OLD.addresses_json IS NOT NEW.addresses_json OR OLD.requested_at IS NOT NEW.requested_at
 OR OLD.request_digest IS NOT NEW.request_digest OR OLD.evidence_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TRIGGER immutable_settled_nhc_check_insert BEFORE INSERT ON nhc_checks
WHEN EXISTS(SELECT 1 FROM nhc_checks WHERE check_id=NEW.check_id OR request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TRIGGER retain_nhc_check BEFORE DELETE ON nhc_checks
BEGIN SELECT RAISE(ABORT,'immutable_nhc_check'); END;
CREATE TABLE nhc_evidence_bindings (
 evidence_id TEXT PRIMARY KEY REFERENCES nhc_evidences(evidence_id),
 check_id TEXT NOT NULL UNIQUE REFERENCES nhc_checks(check_id),
 generation INTEGER NOT NULL, scope_digest TEXT NOT NULL, wire_digest TEXT NOT NULL
);
CREATE TRIGGER immutable_nhc_evidence BEFORE UPDATE ON nhc_evidences
WHEN EXISTS(SELECT 1 FROM nhc_evidence_bindings WHERE evidence_id=OLD.evidence_id)
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TRIGGER immutable_nhc_evidence_binding BEFORE UPDATE ON nhc_evidence_bindings
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TRIGGER retain_nhc_evidence_binding BEFORE DELETE ON nhc_evidence_bindings
BEGIN SELECT RAISE(ABORT,'immutable_nhc_evidence'); END;
CREATE TABLE pod_acceptance_bases (
 acceptance_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES pod_deliveries(delivery_id),
 revision INTEGER NOT NULL, generation INTEGER NOT NULL, coverage_digest TEXT NOT NULL,
 target_digest TEXT NOT NULL, valid_until INTEGER NOT NULL, accepted_at INTEGER NOT NULL,
 basis_json TEXT NOT NULL CHECK(json_valid(basis_json)), UNIQUE(delivery_id,revision)
);
CREATE TABLE pod_delivery_actions (
 request_key TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES pod_deliveries(delivery_id),
 kind TEXT NOT NULL CHECK(kind IN ('accept','activate')), action_digest TEXT NOT NULL,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)), created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_pod_delivery_task_scope ON pod_deliveries(pod_ref,task_id);
CREATE TABLE pod_delivery_invalidations (
 invalidation_id TEXT PRIMARY KEY, target_ref TEXT NOT NULL REFERENCES ops_assets(object_ref),
 cause TEXT NOT NULL CHECK(cause IN ('hardware_changed','topology_changed','configuration_changed')),
 observed_at INTEGER NOT NULL
);
CREATE INDEX idx_pod_delivery_invalidation_target ON pod_delivery_invalidations(target_ref,observed_at);
CREATE TRIGGER immutable_pod_acceptance_basis BEFORE UPDATE ON pod_acceptance_bases
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
CREATE TRIGGER retain_pod_acceptance_basis BEFORE DELETE ON pod_acceptance_bases
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
CREATE TRIGGER immutable_pod_acceptance_basis_insert BEFORE INSERT ON pod_acceptance_bases
WHEN EXISTS(SELECT 1 FROM pod_acceptance_bases WHERE acceptance_id=NEW.acceptance_id OR (delivery_id=NEW.delivery_id AND revision=NEW.revision))
BEGIN SELECT RAISE(ABORT,'immutable_pod_acceptance_basis'); END;
-- Five-stage incidents. Pre-v5 incidents have no signed maintenance basis and may
-- be read as history; migration cannot fabricate old assertions or close receipts.
CREATE INDEX idx_incident_active_target ON incidents(target_ref) WHERE status<>'closed';

CREATE TABLE incident_qualification (
  incident_id TEXT PRIMARY KEY REFERENCES incidents(incident_id),
  previous_state TEXT CHECK (previous_state IN ('pending_review','pending_debug','debugging','pending_delivery','in_service','maintenance')),
  original_operation_id TEXT REFERENCES ops_operations(operation_id),
  maintained_at INTEGER, replaced_at INTEGER, closed_at INTEGER,
  confirmed_hypothesis_id TEXT REFERENCES incident_hypotheses(hypothesis_id),
  recheck_attempt_id TEXT
);
CREATE TABLE incident_observation_links (
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  observation_id TEXT NOT NULL REFERENCES discovery_observations(observation_id),
  PRIMARY KEY (incident_id,observation_id)
);
CREATE TABLE incident_commands (
  request_key TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  action TEXT NOT NULL CHECK (action IN ('create','hypothesis','observe','maintain','replace','recheck','close')),
  input_digest TEXT NOT NULL CHECK(length(input_digest)=64),
  revision INTEGER NOT NULL CHECK(revision>0),
  generation INTEGER NOT NULL CHECK(generation>0),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  saved_at INTEGER NOT NULL
);
CREATE TABLE incident_rechecks (
  attempt_id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incident_qualification(incident_id),
  request_key TEXT NOT NULL UNIQUE REFERENCES incident_commands(request_key),
  revision INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  asset_revision INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>started_at),
  settled_at INTEGER,
  outcome TEXT NOT NULL CHECK(outcome IN ('running','healthy','unknown','unhealthy','superseded')),
  evidence_id TEXT UNIQUE REFERENCES nhc_evidences(evidence_id),
  CHECK ((outcome='running' AND settled_at IS NULL) OR (outcome<>'running' AND settled_at IS NOT NULL)),
  CHECK(outcome<>'healthy' OR evidence_id IS NOT NULL)
);
CREATE UNIQUE INDEX idx_incident_recheck_running ON incident_rechecks(incident_id) WHERE outcome='running';
CREATE TRIGGER incident_starts_observing
BEFORE INSERT ON incidents
WHEN NEW.current_step<>1 OR NEW.status<>'open' OR NEW.nhc_evidence_id IS NOT NULL
  OR NEW.parts_replaced<>0 OR NEW.revision<>1
  OR EXISTS(SELECT 1 FROM incidents WHERE incident_id=NEW.incident_id)
  OR EXISTS(SELECT 1 FROM incidents a JOIN incident_qualification q USING(incident_id) WHERE a.target_ref=NEW.target_ref AND a.status<>'closed')
BEGIN SELECT RAISE(ABORT,'incident_must_start_observing'); END;
CREATE TRIGGER qualified_incident_unique_target
BEFORE INSERT ON incident_qualification
WHEN NOT EXISTS(SELECT 1 FROM incidents WHERE incident_id=NEW.incident_id AND current_step=1 AND status='open')
 OR EXISTS(SELECT 1 FROM incident_qualification q JOIN incidents a USING(incident_id)
   JOIN incidents b ON b.incident_id=NEW.incident_id WHERE a.target_ref=b.target_ref AND a.status<>'closed')
BEGIN SELECT RAISE(ABORT,'incident_target_already_qualified'); END;
CREATE TRIGGER incident_advance_guard
BEFORE UPDATE ON incidents
WHEN NOT EXISTS(SELECT 1 FROM incident_qualification WHERE incident_id=OLD.incident_id)
  OR OLD.incident_id IS NOT NEW.incident_id OR OLD.task_id IS NOT NEW.task_id OR OLD.target_ref IS NOT NEW.target_ref
  OR OLD.created_at IS NOT NEW.created_at OR OLD.status='closed' OR OLD.parts_replaced>NEW.parts_replaced
  OR NEW.revision<>OLD.revision+1
  OR NOT (
    (OLD.current_step=1 AND NEW.current_step IN (1,2) AND NEW.status='open')
    OR (OLD.current_step=2 AND ((NEW.current_step=2 AND NEW.status='open') OR (NEW.current_step=3 AND NEW.status='maintenance')))
    OR (OLD.current_step=3 AND ((NEW.current_step=3 AND NEW.status='maintenance') OR (NEW.current_step=4 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=4 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=5 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='closed')))
    OR (OLD.current_step IN (4,5) AND NEW.current_step=3 AND NEW.status='maintenance' AND NEW.parts_replaced=1
     AND EXISTS(SELECT 1 FROM incident_commands c JOIN runtime_state s ON s.singleton=1
       WHERE c.incident_id=NEW.incident_id AND c.revision=NEW.revision AND c.action='replace'
         AND c.generation=s.recovery_generation AND s.recovery_quarantine=0))
  )
  OR (NEW.parts_replaced<>OLD.parts_replaced AND NEW.current_step<>3)
  OR (NEW.current_step<5 AND NEW.nhc_evidence_id IS NOT NULL)
  OR (NEW.current_step=5 AND NOT EXISTS(
    SELECT 1 FROM incident_qualification q JOIN incident_rechecks r ON r.attempt_id=q.recheck_attempt_id
    JOIN nhc_evidences n ON r.evidence_id=n.evidence_id
    JOIN nhc_evidence_bindings b ON b.evidence_id=n.evidence_id AND b.generation=r.generation AND b.wire_digest=n.evidence_sha256
    JOIN nhc_checks k ON k.check_id=b.check_id AND k.request_key=r.request_key AND k.generation=r.generation
      AND k.target_ref=n.target_ref AND k.evidence_id=n.evidence_id
    JOIN mcp_connection_calls m ON m.call_id=k.check_id AND m.call_id=n.evidence_call_id AND m.connection_id=k.connection_id
      AND m.connection_revision=k.connection_revision AND m.status='ok' AND m.outcome_unknown=0
      AND m.tool_name='nhc' AND m.session_id='@independent-nhc'
    JOIN runtime_state s ON s.singleton=1
    WHERE q.incident_id=NEW.incident_id AND r.incident_id=NEW.incident_id AND n.evidence_id=NEW.nhc_evidence_id
      AND r.outcome='healthy' AND n.health='healthy' AND n.target_ref=NEW.target_ref
      AND r.generation=s.recovery_generation AND s.recovery_quarantine=0
      AND n.checked_at>=r.started_at AND n.checked_at<=NEW.updated_at AND n.expires_at>NEW.updated_at
      AND (NEW.status<>'closed' OR EXISTS(SELECT 1 FROM incident_commands c
        WHERE c.incident_id=NEW.incident_id AND c.action='close' AND c.revision=NEW.revision AND c.generation=s.recovery_generation))
  ))
BEGIN SELECT RAISE(ABORT,'invalid_incident_transition'); END;
CREATE TRIGGER immutable_incident_command BEFORE UPDATE ON incident_commands
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER retained_incident_command BEFORE DELETE ON incident_commands
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER unique_incident_command BEFORE INSERT ON incident_commands
WHEN EXISTS(SELECT 1 FROM incident_commands WHERE request_key=NEW.request_key)
BEGIN SELECT RAISE(ABORT,'immutable_incident_command'); END;
CREATE TRIGGER immutable_incident_recheck BEFORE UPDATE ON incident_rechecks
WHEN OLD.outcome<>'running' OR NEW.outcome='running' OR OLD.attempt_id IS NOT NEW.attempt_id
 OR OLD.incident_id IS NOT NEW.incident_id OR OLD.request_key IS NOT NEW.request_key
 OR OLD.revision IS NOT NEW.revision OR OLD.generation IS NOT NEW.generation
 OR OLD.asset_revision IS NOT NEW.asset_revision OR OLD.started_at IS NOT NEW.started_at OR OLD.expires_at IS NOT NEW.expires_at
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER retained_incident_recheck BEFORE DELETE ON incident_rechecks
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER unique_incident_recheck BEFORE INSERT ON incident_rechecks
WHEN NEW.outcome<>'running' OR NEW.evidence_id IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM incident_commands c JOIN runtime_state s ON s.singleton=1
  WHERE c.incident_id=NEW.incident_id AND c.action='recheck' AND c.request_key=NEW.request_key
    AND c.revision=NEW.revision AND c.generation=NEW.generation AND c.generation=s.recovery_generation AND s.recovery_quarantine=0)
 OR EXISTS(SELECT 1 FROM incident_rechecks WHERE attempt_id=NEW.attempt_id OR request_key=NEW.request_key
  OR (incident_id=NEW.incident_id AND outcome='running'))
BEGIN SELECT RAISE(ABORT,'immutable_incident_recheck'); END;
CREATE TRIGGER retained_qualified_incident BEFORE DELETE ON incidents
WHEN EXISTS(SELECT 1 FROM incident_qualification WHERE incident_id=OLD.incident_id)
BEGIN SELECT RAISE(ABORT,'qualified_incident_retained'); END;
-- Durable timing/diagnostic state only: this queue has no send credential.
-- The one-time dispatch right continues to be owned only by M6's committed claim.
CREATE TABLE benchmark_progress_queue (
 step_id TEXT NOT NULL REFERENCES benchmark_steps(step_id), work_kind TEXT NOT NULL CHECK(work_kind IN ('dispatch','evidence')),
 revision INTEGER NOT NULL, attempts INTEGER NOT NULL, due_at INTEGER NOT NULL, outcome TEXT NOT NULL,
 PRIMARY KEY(step_id,work_kind)
);
```

### M8：真实请求与受控经验（v6）

选材、实际模型请求、模型响应是三种不同的事实。每次尝试均保留边界凭证；未观察到的网络应答不能算已送达。新增经验、材料和版本表只保存受控数据与不可变出处，普通会话没有运维权限。

```sql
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
```

## M10：只读图表的证据投影（迁移 007）

可执行定义：`packages/plugin-ops-store/migrations/007_chart_receipts.sql`。`benchmark_chart_receipts` 以真实结果来源为主键封存限长的原始观测；`benchmark_chart_samples` 按原始 operation 与来源序号幂等记录观测；`benchmark_chart_cursors` 记下读取位置、终止及截断。前两表不可覆盖或删除。不授予派发/执行权限，不结算作业，不改变验收覆盖分母；历史无观测不补零或编造时间点。

## 迁移 008：受管 MCP 可读名和错误收据（阶段 1）

显示名允许重复，连接 slug、原始工具到公开工具名的映射在同步事务中分配；不把内部连接 ID 写到新工具名中。已有工具调用只回填当时确定使用的旧公开名，不从当前授权反推历史凭据、错误详情或授权版本。会话单条隔离或压缩摘要提示只记来源序号与原因，不复制原始内容。

```sql
-- Display labels may repeat. The older UNIQUE name column remains an internal
-- storage key for v1 backups; neither that key nor connection_id is a public slug.
ALTER TABLE mcp_connections ADD COLUMN display_name TEXT;
ALTER TABLE mcp_connections ADD COLUMN public_slug TEXT;
CREATE UNIQUE INDEX idx_mcp_connection_slug ON mcp_connections(public_slug);
CREATE TABLE mcp_tool_components (
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
 tool_name TEXT NOT NULL,
 component TEXT NOT NULL CHECK (length(component) BETWEEN 1 AND 41),
 PRIMARY KEY(connection_id,tool_name),
 UNIQUE(connection_id,component)
);
-- Snapshot what was actually advertised/called, independent of a later rename
-- or revocation. Historical failures have no invented detail/grant attestation.
ALTER TABLE mcp_connection_calls ADD COLUMN public_name TEXT;
ALTER TABLE mcp_connection_calls ADD COLUMN native_call_id TEXT;
ALTER TABLE mcp_connection_calls ADD COLUMN connection_name TEXT;
ALTER TABLE mcp_connection_calls ADD COLUMN authorization_epoch INTEGER;
ALTER TABLE mcp_connection_calls ADD COLUMN definition_digest TEXT;
ALTER TABLE mcp_connection_calls ADD COLUMN error_code TEXT;
ALTER TABLE mcp_connection_calls ADD COLUMN error_detail TEXT;

-- One decision per original event; never persist untrusted output in this audit.
CREATE TABLE rsi_native_history_notices (
 session_id TEXT NOT NULL,
 event_seq INTEGER NOT NULL CHECK(event_seq >= 0),
 reason TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(session_id,event_seq,reason)
);
```

### MIG-009：MCP 风险等级与单次领用

- 迁移重建工具授权表以增加 `authorized_mode='confirmed'`（仅运维助手）。原有授权、Schema 摘要及 epoch 不主动提升或重置。
- `mcp_tool_exposure_policies.enabled` 仍只表示已人工授权、明确声明只读、未声明破坏性、当前目录匹配的自动调用能力。动态代理至少按写入处理。
- `mcp_connection_calls.send_with_confirmation=1` 仅在用户确认完毕、最终校验通过且即将发出请求时写入。原始 `(session_id, native_call_id)` 的唯一索引让同一个已确认调用不可重放；丢应答亦不解绑。拒绝与取消不会制造已发送回执。
- 同一模型调用内通过宿主公开的 `ctx.approval.request` 串行请求一次或两次一次性批准，原始工具调用保持等待并返回结果。不使用只支持每回合一张卡的 ActionCards 提案折叠器。审批日志记录原始 call ID、审批 ID、风险与结果；仅脱敏、安全可完整展示的参数发送给审批 UI。

## 迁移 042–043：并发 Router 泳道与无工具 Chat Worker 队列

> 中间迁移 `010`–`041` 的完整可执行 SQL 直接位于 `packages/plugin-ops-store/migrations/`；本节仅补充方案 3 与并发流式输出对应的最新结构（`latestSchemaVersion = 43`）。

### MIG-042：`042_router_lanes.sql`（Router 并发泳道）

- 为 `router_epochs` 新增不可变列 `lane_key TEXT NOT NULL DEFAULT ''`，将唯一索引 `router_one_epoch` 改为 `(source_session_id, lane_key) WHERE state='active'`，并同步更新 `router_epoch_identity` 触发器。
- 重建 `assistant_active_routers`，主键从单列改为 `(assistant_id, lane_key)`（`epoch_id` 保持 `UNIQUE` 外键），同步更新 `assistant_router_single_active` 触发器，允许同一助手按任务引用或独立对话线程并行维护多个活跃 Router epoch。

### MIG-043：`043_chat_workers.sql`（`chat` 意图与并发回复队列）

- 使用 `PRAGMA defer_foreign_keys=ON` 重建 `assistant_intents`（保留原不可变/防删/防替换触发器与唯一约束），在 `kind` 的 `CHECK` 约束中新增 `'chat'`。
- 新增 `assistant_chat_jobs` 表与索引 `assistant_chat_jobs_pending`；v3 离线恢复在 `ledgerVersion >= 43` 时纳入该表：

```sql
CREATE TABLE assistant_chat_jobs (
 job_id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL,
 input_id TEXT NOT NULL UNIQUE REFERENCES assistant_inputs(input_id),
 intent_id TEXT,
 message_id TEXT NOT NULL UNIQUE,
 user_content TEXT NOT NULL,
 history_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(history_json)),
 model_ref TEXT NOT NULL,
 policy_revision INTEGER NOT NULL,
 generation INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','running','completed','failed','cancelled')),
 error_code TEXT,
 reply_text TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 completed_at INTEGER
);
CREATE INDEX assistant_chat_jobs_pending ON assistant_chat_jobs(session_id,state,created_at,job_id);
```
