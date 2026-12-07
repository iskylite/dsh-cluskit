import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { Sql } from './db.ts'

export const initSql=readFileSync(new URL('../migrations/001_init.sql',import.meta.url),'utf8')
export const controlledMcpSql=readFileSync(new URL('../migrations/002_controlled_mcp.sql',import.meta.url),'utf8')
export const latestSchemaVersion=2
export type SchemaVersion=1|typeof latestSchemaVersion

type Inspectable=Pick<Sql,'prepare'>
const objects=(d:Inspectable)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
const reasons=(d:Inspectable)=>d.prepare('SELECT code,migration_only FROM task_reason_specs ORDER BY code').all()
function schemaContracts(){
  const scratch=new DatabaseSync(':memory:')
  try{
    scratch.exec(initSql)
    const first=JSON.stringify(objects(scratch))
    scratch.exec(controlledMcpSql)
    return {ddl:{1:first,2:JSON.stringify(objects(scratch))}, reasons:JSON.stringify(reasons(scratch))}
  }finally{scratch.close()}
}
const contract=schemaContracts()
export function readSchemaVersion(d:Inspectable):SchemaVersion{
  const rows=d.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  if(rows[0]?.version!==1)throw new Error('unsupported ops.db migration version')
  if(rows.length===1)return 1
  if(rows.length===2&&rows[1]?.version===latestSchemaVersion)return latestSchemaVersion
  throw new Error('unsupported ops.db migration version')
}
export function verifySchema(d:Inspectable){
  const version=readSchemaVersion(d)
  if(JSON.stringify(objects(d))!==contract.ddl[version])throw new Error('unexpected SQLite schema (table/index/trigger drift)')
  if(JSON.stringify(reasons(d))!==contract.reasons||!d.prepare('SELECT 1 FROM runtime_state WHERE singleton=1').get())throw new Error('incomplete ops.db metadata')
  return version
}
export function migrate(d:Sql,fresh:boolean){
  if(fresh){
    d.exec(initSql)
    d.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(1,Date.now(),'Initial Clusclaw operations schema')
  }
  // Verify the old layout *inside* the write transaction; a stamped version cannot bypass validation.
  if(verifySchema(d)===1){
    d.exec(controlledMcpSql)
    d.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(2,Date.now(),'Controlled MCP proof, exposure and receipts')
    verifySchema(d)
  }
}
