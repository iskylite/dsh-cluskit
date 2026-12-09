-- Retain the archived private prefix and gate ordinary outgoing turns by its
-- exact cutoff. Switching assistants never transfers tasks, materials or receipts.
CREATE TABLE mcp_retired_assistants (
 session_id TEXT PRIMARY KEY,
 cutoff_seq INTEGER NOT NULL CHECK(cutoff_seq>=0),
 replacement_session_id TEXT NOT NULL,
 changed_at INTEGER NOT NULL,
 CHECK(session_id<>replacement_session_id)
);
