-- V2 Patch 2: 10k-GPU scale composite indexes, UModel heterogeneous asset columns,
-- ambiguous_serials downgrade table, incident fault-domain aggregation columns, and
-- Watchdog default action revision to alert_only.

-- 1. Ten composite indexes for 5k-10k assets, 30k+ topology edges, and high-volume receipts.
CREATE INDEX IF NOT EXISTS idx_ops_assets_kind_state ON ops_assets(kind, lifecycle_state, health_state);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_session_created ON mcp_connection_calls(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_conn_created ON mcp_connection_calls(connection_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_created ON mcp_connection_calls(created_at);
CREATE INDEX IF NOT EXISTS idx_physical_holds_active_ref ON physical_holds(object_ref) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ops_hold_members_ref ON ops_hold_members(object_ref);
CREATE INDEX IF NOT EXISTS idx_ops_hold_members_op ON ops_hold_members(operation_id);
CREATE INDEX IF NOT EXISTS idx_discovery_candidates_status_created ON discovery_candidates(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_discovery_observations_received ON discovery_observations(received_at);
CREATE INDEX IF NOT EXISTS idx_config_observations_recorded ON config_observations(recorded_at);

-- 2. UModel heterogeneous asset classification & attributes.
ALTER TABLE ops_assets ADD COLUMN asset_role TEXT;
ALTER TABLE ops_assets ADD COLUMN fabric_plane TEXT;
ALTER TABLE ops_assets ADD COLUMN attributes_json TEXT NOT NULL DEFAULT '{}';

-- 3. Cross-batch ambiguous OEM serial downgrade registry.
CREATE TABLE IF NOT EXISTS ambiguous_serials (
  serial_value TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 2,
  reason TEXT NOT NULL DEFAULT 'duplicate_oem_serial'
);

-- 4. Incident fault-domain aggregation table (suppress switch/rack/POD storm tickets without mutating strict incident transition trigger).
CREATE TABLE IF NOT EXISTS incident_fault_domains (
  incident_id TEXT PRIMARY KEY REFERENCES incidents(incident_id) ON DELETE CASCADE,
  fault_domain_ref TEXT NOT NULL,
  affected_nodeset TEXT NOT NULL,
  member_count INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incident_fault_domains_ref_time ON incident_fault_domains(fault_domain_ref, updated_at DESC);

-- 5. Align default Watchdog action to alert_only on existing default rows that have not been switched explicitly.
UPDATE model_routing_policies SET watchdog_action = 'alert_only' WHERE watchdog_action = 'alert_and_abort';
