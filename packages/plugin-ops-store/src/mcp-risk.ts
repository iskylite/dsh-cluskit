export type McpRisk = 'read' | 'write' | 'destructive'
export type McpToolMode = 'read_only' | 'manual_debug_only' | 'confirmed'

/** Server hints are not grants. Dynamic proxies never inherit a read grant from their label or hints. */
export function riskTier(tool: {toolName:string; readOnlyHint?:unknown; destructiveHint?:unknown}): McpRisk {
 if(tool.destructiveHint===true)return 'destructive'
 if(tool.toolName==='clus_call'||tool.toolName.startsWith('clus_call_'))return 'write'
 return tool.readOnlyHint===true?'read':'write'
}
