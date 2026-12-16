CREATE TABLE mcp_tool_display (
  connection_id TEXT NOT NULL, tool_name TEXT NOT NULL, definition_digest TEXT NOT NULL,
  display_summary TEXT NOT NULL CHECK(length(display_summary) BETWEEN 1 AND 100),
  display_group TEXT NOT NULL CHECK(length(display_group) BETWEEN 1 AND 24),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(connection_id, tool_name, definition_digest),
  FOREIGN KEY(connection_id, tool_name) REFERENCES mcp_connection_tools(connection_id, tool_name) ON DELETE CASCADE
) STRICT;
