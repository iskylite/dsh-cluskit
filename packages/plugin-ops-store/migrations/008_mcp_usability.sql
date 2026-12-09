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
