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
export const latestSchemaVersion=12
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
] as const
export type SchemaVersion=typeof steps[number]['version']

type Inspectable=Pick<Sql,'prepare'>
const objects=(d:Inspectable)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
const reasons=(d:Inspectable)=>d.prepare('SELECT code,migration_only FROM task_reason_specs ORDER BY code').all()
function schemaContracts(){
  const scratch=new DatabaseSync(':memory:')
  try{
    const ddl=new Map<SchemaVersion,string>()
    for(const step of steps){scratch.exec(step.sql);ddl.set(step.version,JSON.stringify(objects(scratch)))}
    return {ddl,reasons:JSON.stringify(reasons(scratch))}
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
  if(JSON.stringify(reasons(d))!==contract.reasons||!d.prepare('SELECT 1 FROM runtime_state WHERE singleton=1').get())throw new Error('incomplete ops.db metadata')
  return version
}
export function migrate(d:Sql,fresh:boolean){
  // Validate before any upgrade and after each DDL, inside the same short write transaction.
  const version=fresh?0:verifySchema(d)
  for(const step of steps){
    if(step.version<=version)continue
    d.exec(step.sql)
    if(step.version===8)migrateMcpNames(d)
    d.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(step.version,Date.now(),step.label)
    verifySchema(d)
  }
}
