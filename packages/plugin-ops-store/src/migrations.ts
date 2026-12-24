import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { migrateMcpNames } from './mcp-names.ts'
import type { Sql } from './db.ts'

export const initSql=readFileSync(new URL('../migrations/001_init.sql',import.meta.url),'utf8')
export const controlledMcpSql=readFileSync(new URL('../migrations/002_controlled_mcp.sql',import.meta.url),'utf8')
export const clusterLedgerSql=readFileSync(new URL('../migrations/003_cluster_ledger.sql',import.meta.url),'utf8')
export const operationsSql=readFileSync(new URL('../migrations/004_operations.sql',import.meta.url),'utf8')
export const benchmarkDeliverySql=readFileSync(new URL('../migrations/005_benchmark_delivery.sql',import.meta.url),'utf8')
export const contextRsiSql=readFileSync(new URL('../migrations/006_context_rsi.sql',import.meta.url),'utf8')
export const chartReceiptsSql=readFileSync(new URL('../migrations/007_chart_receipts.sql',import.meta.url),'utf8')
export const mcpUsabilitySql=readFileSync(new URL('../migrations/008_mcp_usability.sql',import.meta.url),'utf8')
export const mcpRiskSql=readFileSync(new URL('../migrations/009_mcp_risk.sql',import.meta.url),'utf8')
export const mcpBusinessPlansSql=readFileSync(new URL('../migrations/010_mcp_business_plans.sql',import.meta.url),'utf8')
export const assistantRebindSql=readFileSync(new URL('../migrations/011_assistant_rebind.sql',import.meta.url),'utf8')
export const benchmarkProposalsSql=readFileSync(new URL('../migrations/012_benchmark_proposals.sql',import.meta.url),'utf8')
export const assistantInboxSql=readFileSync(new URL('../migrations/013_assistant_inbox.sql',import.meta.url),'utf8')
export const taskRunsSql=readFileSync(new URL('../migrations/014_task_runs.sql',import.meta.url),'utf8')
export const assistantIntentsSql=readFileSync(new URL('../migrations/015_assistant_intents.sql',import.meta.url),'utf8')
export const routerEpochsSql=readFileSync(new URL('../migrations/016_router_epochs.sql',import.meta.url),'utf8')
export const nativeMaterialsSql=readFileSync(new URL('../migrations/017_native_materials.sql',import.meta.url),'utf8')
export const sourceSubscriptionsSql=readFileSync(new URL('../migrations/018_source_subscriptions.sql',import.meta.url),'utf8')
export const workerInputActionsSql=readFileSync(new URL('../migrations/019_worker_input_actions.sql',import.meta.url),'utf8')
export const assistantIdentitySql=readFileSync(new URL('../migrations/020_assistant_identity.sql',import.meta.url),'utf8')
export const actionAuthoritySql=readFileSync(new URL('../migrations/021_action_authority.sql',import.meta.url),'utf8')
export const benchmarkActionDomainSql=readFileSync(new URL('../migrations/022_benchmark_action_domain.sql',import.meta.url),'utf8')
export const deliveryScopeSql=readFileSync(new URL('../migrations/023_delivery_scope.sql',import.meta.url),'utf8')
export const healthEpisodesSql=readFileSync(new URL('../migrations/024_health_episodes.sql',import.meta.url),'utf8')
export const servingDomainSql=readFileSync(new URL('../migrations/025_serving_domain.sql',import.meta.url),'utf8')
export const configurationAssessmentSql=readFileSync(new URL('../migrations/026_configuration_assessments.sql',import.meta.url),'utf8')
export const configurationChangeReadSql=readFileSync(new URL('../migrations/027_configuration_change_reads.sql',import.meta.url),'utf8')
export const configurationPostcheckSql=readFileSync(new URL('../migrations/028_configuration_postchecks.sql',import.meta.url),'utf8')
export const configurationActionDomainSql=readFileSync(new URL('../migrations/029_configuration_action_domain.sql',import.meta.url),'utf8')
export const incidentRequalificationEvidenceSql=readFileSync(new URL('../migrations/030_incident_requalification_evidence.sql',import.meta.url),'utf8')
export const incidentRecoveryProbeRefreshSql=readFileSync(new URL('../migrations/031_incident_recovery_probe_refresh.sql',import.meta.url),'utf8')
export const assistantSchedulesSql=readFileSync(new URL('../migrations/032_assistant_schedules.sql',import.meta.url),'utf8')
export const rsiIncidentRecoverySql=readFileSync(new URL('../migrations/033_rsi_incident_recovery.sql',import.meta.url),'utf8')
export const artifactOriginsSql=readFileSync(new URL('../migrations/034_artifact_origins.sql',import.meta.url),'utf8')
export const incidentManualRepairSql=readFileSync(new URL('../migrations/035_incident_manual_repair.sql',import.meta.url),'utf8')
export const nativeDiscoveryReceiptSql=readFileSync(new URL('../migrations/036_native_discovery_receipts.sql',import.meta.url),'utf8')
export const requestScopeSql=readFileSync(new URL('../migrations/037_request_measurement_scope.sql',import.meta.url),'utf8')
export const assistantConversationSql=readFileSync(new URL('../migrations/038_assistant_conversation.sql',import.meta.url),'utf8')
export const replayAttemptsSql=readFileSync(new URL('../migrations/039_replay_attempts.sql',import.meta.url),'utf8')
export const rsiMessageFeedbackSql=readFileSync(new URL('../migrations/040_rsi_message_feedback.sql',import.meta.url),'utf8')
export const modelPolicyHistorySql=readFileSync(new URL('../migrations/041_model_policy_history.sql',import.meta.url),'utf8')
export const routerLanesSql=readFileSync(new URL('../migrations/042_router_lanes.sql',import.meta.url),'utf8')
export const chatWorkersSql=readFileSync(new URL('../migrations/043_chat_workers.sql',import.meta.url),'utf8')
export const configManagementSql=readFileSync(new URL('../migrations/044_config_management.sql',import.meta.url),'utf8')
export const configManagementRound5Sql=readFileSync(new URL('../migrations/045_config_management_round5.sql',import.meta.url),'utf8')
export const displaySql=readFileSync(new URL('../migrations/046_mcp_tool_display.sql',import.meta.url),'utf8')
export const taskFlowsSql=readFileSync(new URL('../migrations/047_task_flows.sql',import.meta.url),'utf8')
export const assistantSettingsSql=readFileSync(new URL('../migrations/048_assistant_settings.sql',import.meta.url),'utf8')
export const relaxRuntimeLimitsSql=readFileSync(new URL('../migrations/049_relax_runtime_limits.sql',import.meta.url),'utf8')
export const watchdogAndErrorDiagnosticsSql=readFileSync(new URL('../migrations/050_watchdog_and_error_diagnostics.sql',import.meta.url),'utf8')
export const scaleIndexesUmodelWatchdogSql=readFileSync(new URL('../migrations/051_scale_indexes_umodel_and_watchdog.sql',import.meta.url),'utf8')
export const taskCodesSql=readFileSync(new URL('../migrations/052_task_codes.sql',import.meta.url),'utf8')
export const cpuConcurrencyLimitsSql=readFileSync(new URL('../migrations/053_cpu_concurrency_limits.sql',import.meta.url),'utf8')
export const removeDeterministicOnlySql=readFileSync(new URL('../migrations/054_remove_deterministic_only.sql',import.meta.url),'utf8')
export const runPromptSnapshotsSql=readFileSync(new URL('../migrations/055_run_prompt_snapshots.sql',import.meta.url),'utf8')
export const workerSessionReuseSql=readFileSync(new URL('../migrations/056_worker_session_reuse.sql',import.meta.url),'utf8')
export const assistantAttachmentsSql=readFileSync(new URL('../migrations/057_assistant_attachments.sql',import.meta.url),'utf8')
export const opsCredentialsAndScheduleAuthSql=readFileSync(new URL('../migrations/058_ops_credentials_and_schedule_auth.sql',import.meta.url),'utf8')
export const externalOperationReasonsSql=readFileSync(new URL('../migrations/059_external_operation_reasons.sql',import.meta.url),'utf8')
export const mcpAsyncJobsSql=readFileSync(new URL('../migrations/060_mcp_async_jobs.sql',import.meta.url),'utf8')
export const latestSchemaVersion=60
const steps=[
  {version:1,sql:initSql,label:'Initial Cluskit operations schema'},
  {version:2,sql:controlledMcpSql,label:'Controlled MCP proof, exposure and receipts'},
  {version:3,sql:clusterLedgerSql,label:'Cluster identity, discovery lease and topology evidence'},
  {version:4,sql:operationsSql,label:'Immutable provider binding, operation receipts and proved hold release'},
  {version:5,sql:benchmarkDeliverySql,label:'Benchmark plans, qualified evidence, delivery and incident gates'},
  {version:6,sql:contextRsiSql,label:'Context selection, guarded model attempts and signed experience'},
  {version:7,sql:chartReceiptsSql,label:'Immutable scoped chart observations'},
  {version:8,sql:mcpUsabilitySql,label:'Stable public MCP aliases, error receipts and history isolation'},
  {version:9,sql:mcpRiskSql,label:'MCP risk modes and one-shot confirmed dispatch claims'},
  {version:10,sql:mcpBusinessPlansSql,label:'Reviewed MCP business plan selections and unmapped results'},
  {version:11,sql:assistantRebindSql,label:'Archive demoted assistant history without transferring authority'},
  {version:12,sql:benchmarkProposalsSql,label:'Confirmed benchmark proposals awaiting native owner action'},
  {version:13,sql:assistantInboxSql,label:'Persistent assistant admission, ownership, bounded routing and projection'},
  {version:14,sql:taskRunsSql,label:'Owned readonly Worker runs, fixed deliveries, reports, waits and budget associations'},
  {version:15,sql:assistantIntentsSql,label:'Stable original input fragments and transactional mixed routing decisions'},
  {version:16,sql:routerEpochsSql,label:'Owned Router epochs, bounded recall snapshots and persistent physical charges'},
  {version:17,sql:nativeMaterialsSql,label:'Native composer upload provenance and idempotent material batch admission'},
  {version:18,sql:sourceSubscriptionsSql,label:'Trusted source intake, bounded subscriptions and explicit input handback'},
  {version:19,sql:workerInputActionsSql,label:'Frozen worker input provenance and authenticated idempotent input acknowledgements'},
  {version:20,sql:assistantIdentitySql,label:'Stable logical assistant ownership and CAS display bindings'},
  {version:21,sql:actionAuthoritySql,label:'Human-approved action mandates, stable occurrences and shared physical reservations'},
  {version:22,sql:benchmarkActionDomainSql,label:'Explicit owner benchmark commands and unique domain action continuations'},
  {version:23,sql:deliveryScopeSql,label:'Exact node or POD asset delivery scope and retained acceptance identity'},
  {version:24,sql:healthEpisodesSql,label:'Reviewed NHC sampling rules, durable health episodes and investigation causes'},
  {version:25,sql:servingDomainSql,label:'Typed node and POD serving continuations and retained verification obligations'},
  {version:26,sql:configurationAssessmentSql,label:'Immutable owner-scoped configuration baselines and assessment receipts'},
  {version:27,sql:configurationChangeReadSql,label:'Immutable reviewed per-object configuration change observations'},
  {version:28,sql:configurationPostcheckSql,label:'Independent post-exit configuration verification evidence'},
  {version:29,sql:configurationActionDomainSql,label:'Dedicated configuration ActionPlan continuation and member steps'},
  {version:30,sql:incidentRequalificationEvidenceSql,label:'Preserve incident handoff authority separately from current service close evidence'},
  {version:31,sql:incidentRecoveryProbeRefreshSql,label:'Allow independently refreshed stability evidence from the original activated incident serving plan'},
  {version:32,sql:assistantSchedulesSql,label:'Owner-published UTC schedules, bounded cursors and immutable occurrence facts'},
  {version:33,sql:rsiIncidentRecoverySql,label:'Draft-only typed incident recovery review receipts'},
  {version:34,sql:artifactOriginsSql,label:'Immutable owner-selected report sources of staged artifacts'},
  {version:35,sql:incidentManualRepairSql,label:'Incident manual repair waits and verified maintenance hold release'},
  {version:36,sql:nativeDiscoveryReceiptSql,label:'Immutable single-target native discovery receipts'},
  {version:37,sql:requestScopeSql,label:'Record the measured request boundary for each model attempt'},
  {version:38,sql:assistantConversationSql,label:'Persistent conversational replies and answers to Worker questions'},
  {version:39,sql:replayAttemptsSql,label:'One-shot evaluation arms and interrupted replay evidence'},
  {version:40,sql:rsiMessageFeedbackSql,label:'Local assistant message feedback materials for RSI'},
  {version:41,sql:modelPolicyHistorySql,label:'Append-only history for assistant model policy rollback'},
  {version:42,sql:routerLanesSql,label:'Scoped per-lane concurrent Router epochs and active bindings'},
  {version:43,sql:chatWorkersSql,label:'Concurrent tool-free Chat Worker queue and chat intent kind'},
  {version:44,sql:configManagementSql,label:'Configuration baseline specs, debug bundle templates, asset bindings, observations and pending_identity'},
  {version:45,sql:configManagementRound5Sql,label:'Config gate recheck audit, global stage switches and asset template choices'},
  {version:46,sql:displaySql,label:'MCP presentation cache by tool definition'},
  {version:47,sql:taskFlowsSql,label:'V2 P0 MCP adapter/domain metadata, readonly completion policy and TaskFlow foundation'},
  {version:48,sql:assistantSettingsSql,label:'Assistant settings and ledger annotations'},
  {version:49,sql:relaxRuntimeLimitsSql,label:'Relax default runtime concurrency slots and runaway call/token limits'},
  {version:50,sql:watchdogAndErrorDiagnosticsSql,label:'Watchdog and Error Analyst 5-role policy and task_run_diagnostics/watchdog_events tables'},
  {version:51,sql:scaleIndexesUmodelWatchdogSql,label:'V2 Patch 2 10k-scale indexes, UModel columns, ambiguous_serials, fault domain aggregation, and alert_only default'},
  {version:52,sql:taskCodesSql,label:'Unified monotonic human-readable task codes (T-0001)'},
  {version:53,sql:cpuConcurrencyLimitsSql,label:'Widen runtime concurrency slots to 256 for CPU-core defaults'},
  {version:54,sql:removeDeterministicOnlySql,label:'Remove deterministic_only mode from model routing policy tables'},
  {version:55,sql:runPromptSnapshotsSql,label:'Persist raw worker prompt snapshots per run assignment'},
  {version:56,sql:workerSessionReuseSql,label:'Configurable same-task Worker session reuse retention and shared execution_session_id across sequential assignments'},
  {version:57,sql:assistantAttachmentsSql,label:'Tiered native attachment metadata, remote MCP staging ledger and file milestone trace table'},
  {version:58,sql:opsCredentialsAndScheduleAuthSql,label:'Local encrypted credential vault, ledger hierarchy bindings, dual-mode schedule configs and mandate-based schedule auth'},
  {version:59,sql:externalOperationReasonsSql,label:'Distinguish external_operation_running and waiting_time from input_required'},
  {version:60,sql:mcpAsyncJobsSql,label:'Generic MCP async contracts and runtime-owned background jobs'},
] as const
export type SchemaVersion=typeof steps[number]['version']

type Inspectable=Pick<Sql,'prepare'>
const objects=(d:Inspectable)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
const reasons=(d:Inspectable)=>d.prepare('SELECT code,migration_only FROM task_reason_specs ORDER BY code').all()
function schemaContracts(){
  const scratch=new DatabaseSync(':memory:')
  try{
    const ddl=new Map<SchemaVersion,string>(),reasonSets=new Map<SchemaVersion,string>()
    for(const step of steps){scratch.exec(step.sql);ddl.set(step.version,JSON.stringify(objects(scratch)));reasonSets.set(step.version,JSON.stringify(reasons(scratch)))}
    return {ddl,reasonSets}
  }finally{scratch.close()}
}
const contract=schemaContracts()
export function readSchemaVersion(d:Inspectable):SchemaVersion{
  const rows=d.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  if(!rows.length||rows.length>steps.length||rows.some((r,i)=>r.version!==steps[i]?.version))
    throw new Error('unsupported ops.db migration version')
  return steps[rows.length-1]!.version
}
export function verifySchema(d:Inspectable){
  const version=readSchemaVersion(d)
  if(JSON.stringify(objects(d))!==contract.ddl.get(version))throw new Error('unexpected SQLite schema (table/index/trigger drift)')
  if(JSON.stringify(reasons(d))!==contract.reasonSets.get(version)||!d.prepare('SELECT 1 FROM runtime_state WHERE singleton=1').get())throw new Error('incomplete ops.db metadata')
  return version
}
export function migrate(d:Sql,fresh:boolean,through:number=steps.length){
  // Validate before any upgrade and after each DDL, inside the same short write transaction.
  const version=fresh?0:verifySchema(d)
  for(const step of steps){
    if(step.version>through)break
    if(step.version<=version)continue
    d.exec(step.sql)
    if(step.version===8)migrateMcpNames(d)
    d.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(step.version,Date.now(),step.label)
    verifySchema(d)
  }
}
