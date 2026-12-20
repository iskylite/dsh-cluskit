/** Shared V2 Patch 2 capacity & timeout constants (10k-GPU cluster baseline). */
export const CLUSTER_MAX_NODES = 16_384
export const CLUSTER_MAX_DEVICES = 131_072
export const CLUSTER_MAX_TARGETS = 16_384

export const DISCOVERY_MAX_TARGETS = 10_000
export const DISCOVERY_MAX_RANGES = 256
export const DISCOVERY_MAX_IPS = 20_000
export const DISCOVERY_MAX_BMC_MAP = 10_000

export const MCP_READ_BUFFER_MAX_BYTES = 128 * 1024 * 1024
export const MCP_ARCHIVE_MAX_BYTES = 256 * 1024 * 1024
export const MCP_PLAN_READ_MAX_BYTES = 64 * 1024 * 1024
export const MCP_PREVIEW_MAX_BYTES = 256 * 1024
export const MCP_RECEIPT_READ_DEFAULT_LIMIT = 32 * 1024
export const MCP_RECEIPT_READ_MAX_LIMIT = 256 * 1024

export const MCP_BUSINESS_TIMEOUT_MS = 24 * 60 * 60 * 1000
export const MCP_CONTROL_TIMEOUT_MS = 30_000
export const MCP_CLASSIFY_TIMEOUT_MS = 60_000

export const TEXT_OUTPUT_MAX_BYTES = 256 * 1024
export const LEDGER_QUERY_DEFAULT_LIMIT = 50
export const LEDGER_QUERY_MAX_LIMIT = 500
