-- 044: 配置管理与性能调试组合模板（对齐 Cluskit2-MCP configmgt）
-- Adds config_baseline_specs / debug_bundle_templates / asset_debug_bindings /
-- config_observations plus the reboot gate and the pending_identity asset state.
-- Desired (template) and Observed (config_observations) stay strictly isolated:
-- observations carry sampled_at and never write back into any template row.
-- Existing databases disable foreign keys before BEGIN in the static migration runner.

-- Rebuild ops_assets only to admit the pending_identity lifecycle state. All
-- rows, revisions and the three triggers on the table are preserved verbatim.
CREATE TEMP TABLE ops_assets_v43 AS SELECT rowid AS old_rowid, * FROM ops_assets;
DROP TRIGGER rsi_physical_key_drift;
DROP TRIGGER rsi_deleted_entity_drift;
DROP TRIGGER delivery_asset_kind;
DROP TABLE ops_assets;
CREATE TABLE ops_assets (
  object_ref TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cluster', 'pod', 'rack', 'node', 'accelerator', 'switch')),
  display_name TEXT NOT NULL,
  physical_key TEXT UNIQUE,
  lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN (
    'pending_admission', 'pending_review', 'pending_identity', 'pending_debug', 'debugging',
    'pending_delivery', 'in_service', 'maintenance', 'retired'
  )),
  health_state TEXT NOT NULL DEFAULT 'unknown' CHECK (health_state IN ('healthy', 'degraded', 'unhealthy', 'unknown')),
  health_sampled_at INTEGER,
  source_mode TEXT NOT NULL DEFAULT 'discovered' CHECK (source_mode IN ('discovered', 'manual')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO ops_assets(rowid, object_ref, kind, display_name, physical_key, lifecycle_state, health_state, health_sampled_at, source_mode, revision, created_at, updated_at) SELECT old_rowid, object_ref, kind, display_name, physical_key, lifecycle_state, health_state, health_sampled_at, source_mode, revision, created_at, updated_at FROM ops_assets_v43;
-- Abort before commit if any original row or its rowid changed.
CREATE TEMP TABLE asset_copy_check (missing INTEGER CHECK (missing = 0));
INSERT INTO asset_copy_check SELECT EXISTS (
  SELECT * FROM ops_assets_v43 EXCEPT SELECT rowid, * FROM ops_assets
);
DROP TABLE asset_copy_check;
DROP TABLE ops_assets_v43;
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
CREATE TRIGGER delivery_asset_kind BEFORE UPDATE OF kind ON ops_assets
WHEN EXISTS(SELECT 1 FROM pod_deliveries p WHERE p.pod_ref=OLD.object_ref AND p.scope_kind!=NEW.kind)
BEGIN SELECT RAISE(ABORT,'delivery_scope_kind_mismatch'); END;

-- 1) 配置基线规格：版本化（draft 可改、published 不可改），可设全局默认。
CREATE TABLE config_baseline_specs (
  spec_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  description TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT 'server' CHECK(model IN ('server','switch')),
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json) AND json_type(definition_json)='object'),
  source_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(source_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  PRIMARY KEY(spec_id,version)
) STRICT;
CREATE INDEX config_baseline_specs_status ON config_baseline_specs(status,spec_id);
CREATE UNIQUE INDEX config_baseline_specs_one_default ON config_baseline_specs(is_default) WHERE is_default=1;

-- 2) 调试组合模板：配置基线 × 性能基准 + 阶段开关（配置基线 & 性能基准都带版本）。
CREATE TABLE debug_bundle_templates (
  template_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  name TEXT NOT NULL CHECK(length(trim(name))>0),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  config_baseline_spec_id TEXT NOT NULL,
  config_baseline_version INTEGER NOT NULL,
  performance_baseline_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(performance_baseline_json) AND json_type(performance_baseline_json)='object'),
  switches_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(switches_json) AND json_type(switches_json)='object'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  PRIMARY KEY(template_id,version),
  FOREIGN KEY(config_baseline_spec_id,config_baseline_version) REFERENCES config_baseline_specs(spec_id,version)
) STRICT;
CREATE INDEX debug_bundle_templates_status ON debug_bundle_templates(status,template_id);
CREATE UNIQUE INDEX debug_bundle_templates_one_default ON debug_bundle_templates(is_default) WHERE is_default=1;

-- 3) 资产 ↔ 组合模板绑定（节点详情/模板选用都读这一张，不写任务伪 taskId）。
CREATE TABLE asset_debug_bindings (
  object_ref TEXT PRIMARY KEY REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  stage_switches_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(stage_switches_json) AND json_type(stage_switches_json)='object'),
  overrides_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(overrides_json) AND json_type(overrides_json)='object'),
  bound_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(template_id,template_version) REFERENCES debug_bundle_templates(template_id,version)
) STRICT;

-- 4) 实测观测（只追加）：sampled_at 必填；source 区分 UModel 缓存读与现场 MCP 实时读。
CREATE TABLE config_observations (
  observation_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK(source IN ('umodel_cache','mcp_live')),
  sampled_at INTEGER NOT NULL CHECK(sampled_at>0),
  recorded_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('ok','partial','empty','error')),
  values_json TEXT NOT NULL CHECK(json_valid(values_json)),
  request_key TEXT UNIQUE
) STRICT;
CREATE INDEX config_observations_object_sampled ON config_observations(object_ref,sampled_at DESC);

-- 5) 更新门禁：预演 → 批准 → 等待重启（D-09 原键只读复核，不重发） → 复核通过。
CREATE TABLE config_update_gates (
  gate_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  request_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('previewed','approved','awaiting_reboot','verifying','verified','failed','cancelled')),
  requires_reboot INTEGER NOT NULL CHECK(requires_reboot IN (0,1)),
  preview_json TEXT NOT NULL CHECK(json_valid(preview_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  approved_at INTEGER,
  reboot_observed_at INTEGER,
  verified_at INTEGER
) STRICT;
CREATE UNIQUE INDEX config_update_gates_one_open ON config_update_gates(object_ref)
  WHERE state IN ('previewed','approved','awaiting_reboot','verifying');

-- 6) 只读差异豁免审计（仅 check_only 差异可豁免，永久留存）
CREATE TABLE config_diff_waivers (
  waiver_id TEXT PRIMARY KEY,
  object_ref TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  baseline_spec_id TEXT NOT NULL,
  baseline_version INTEGER NOT NULL,
  instances_json TEXT NOT NULL CHECK(json_valid(instances_json)),
  note TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL DEFAULT 'owner',
  recorded_at INTEGER NOT NULL
) STRICT;
CREATE INDEX config_diff_waivers_object ON config_diff_waivers(object_ref, recorded_at DESC);

-- 7) 长时任务双同步持久化：历史卡锁定只记一次，重启不重复派发
CREATE TABLE config_intake_dual_sync (
  history_card_id TEXT PRIMARY KEY,
  conclusion TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
) STRICT;
