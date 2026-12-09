-- Preserve every reviewed directory row and its current epoch. The new
-- confirmation mode does not migrate or widen any existing authorization.
DROP VIEW mcp_tool_exposure_policies;
CREATE TABLE mcp_connection_tools_next (
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
 tool_name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 input_schema_json TEXT NOT NULL,
 output_schema_json TEXT,
 read_only_hint INTEGER,
 destructive_hint INTEGER,
 definition_digest TEXT NOT NULL,
 authorized INTEGER NOT NULL DEFAULT 0 CHECK (authorized IN (0, 1)),
 authorized_mode TEXT CHECK (authorized_mode IN ('read_only', 'manual_debug_only', 'confirmed')),
 expose_to_normal_session INTEGER NOT NULL DEFAULT 0 CHECK (expose_to_normal_session IN (0, 1)),
 authorized_at_revision INTEGER,
 authorized_digest TEXT,
 schema_error TEXT,
 authorization_epoch INTEGER NOT NULL DEFAULT 0 CHECK (authorization_epoch >= 0),
 PRIMARY KEY (connection_id, tool_name)
);
INSERT INTO mcp_connection_tools_next SELECT * FROM mcp_connection_tools;
DROP TABLE mcp_connection_tools;
ALTER TABLE mcp_connection_tools_next RENAME TO mcp_connection_tools;

-- This projection intentionally reports only automatic read exposure, not
-- assistant calls that still require a separate one-shot human decision.
CREATE VIEW mcp_tool_exposure_policies AS
SELECT t.connection_id, c.revision AS connection_revision, t.tool_name,
       (c.expose_to_normal_session = 1 AND t.expose_to_normal_session = 1
        AND t.authorized_mode IS 'read_only' AND t.read_only_hint IS 1 AND t.destructive_hint IS NOT 1
        AND t.tool_name <> 'clus_call' AND substr(t.tool_name,1,10) <> 'clus_call_') AS expose_to_ordinary_sessions,
       (c.enabled = 1 AND c.handshake_state = 'healthy' AND t.authorized = 1
        AND t.authorized_mode IS 'read_only' AND t.read_only_hint IS 1 AND t.destructive_hint IS NOT 1
        AND t.tool_name <> 'clus_call' AND substr(t.tool_name,1,10) <> 'clus_call_'
        AND t.schema_error IS NULL AND t.authorized_at_revision IS c.revision
        AND t.authorized_digest IS t.definition_digest) AS enabled,
       c.updated_at
FROM mcp_connection_tools AS t
JOIN mcp_connections AS c ON c.id = t.connection_id;

-- A confirmed call ID is claimed in the same transaction as its original
-- pre-wire audit row. Denials consume no claim. A lost reply never frees one.
ALTER TABLE mcp_connection_calls ADD COLUMN send_with_confirmation INTEGER NOT NULL DEFAULT 0 CHECK (send_with_confirmation IN (0, 1));
CREATE UNIQUE INDEX idx_mcp_confirmed_call_send ON mcp_connection_calls(session_id,native_call_id)
 WHERE send_with_confirmation=1;
