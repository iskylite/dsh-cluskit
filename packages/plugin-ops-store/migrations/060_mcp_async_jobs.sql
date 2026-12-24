-- V2 Patch 3 §7.3: generic MCP asynchronous job takeover.
-- Async contracts are bound to one tool definition digest; a changed tool
-- definition invalidates the contract and triggers a fresh inference.
CREATE TABLE mcp_tool_async_contracts (
 connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
 tool_name TEXT NOT NULL,
 definition_digest TEXT NOT NULL,
 contract_json TEXT,
 source TEXT NOT NULL CHECK(source IN ('heuristic','declared','manual')),
 state TEXT NOT NULL CHECK(state IN ('suggested','confirmed','disabled')),
 hit_count INTEGER NOT NULL DEFAULT 0 CHECK(hit_count>=0),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(connection_id,tool_name),
 CHECK(state='disabled' OR contract_json IS NOT NULL)
);
-- Runtime-owned background jobs started by direct Worker MCP calls. Polling
-- uses only same-connection read tools; any terminal state resumes the Worker.
CREATE TABLE mcp_jobs (
 job_id TEXT PRIMARY KEY,
 task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
 run_id TEXT,
 session_id TEXT NOT NULL,
 connection_id TEXT NOT NULL,
 connection_revision INTEGER NOT NULL,
 origin_call_id TEXT NOT NULL,
 origin_tool TEXT NOT NULL,
 handle TEXT NOT NULL CHECK(length(handle) BETWEEN 1 AND 256),
 tracker TEXT NOT NULL CHECK(tracker IN ('native_task','contract','declared')),
 contract_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('running','completed','failed','cancelled','unknown')),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
 remote_state TEXT,
 last_summary TEXT,
 last_poll_call_id TEXT,
 last_poll_error TEXT,
 poll_count INTEGER NOT NULL DEFAULT 0,
 poll_errors INTEGER NOT NULL DEFAULT 0,
 agent_peeks INTEGER NOT NULL DEFAULT 0,
 next_poll_at INTEGER NOT NULL,
 lease_until INTEGER,
 deadline_at INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 settled_at INTEGER,
 UNIQUE(connection_id,handle),
 CHECK((state='running')=(settled_at IS NULL))
);
CREATE INDEX idx_mcp_jobs_due ON mcp_jobs(state,next_poll_at);
CREATE INDEX idx_mcp_jobs_task ON mcp_jobs(task_id,state);
CREATE INDEX idx_mcp_jobs_session ON mcp_jobs(session_id,state);
