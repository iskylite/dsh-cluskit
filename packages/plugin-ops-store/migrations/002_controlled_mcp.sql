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
