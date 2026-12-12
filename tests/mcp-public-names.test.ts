import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { OpsDatabase, type Sql } from '../packages/plugin-ops-store/src/db.ts'
import { ensureToolComponent, publicToolName, saveConnectionIdentity } from '../packages/plugin-ops-store/src/mcp-names.ts'
import {latestSchemaVersion, initSql, controlledMcpSql, clusterLedgerSql, operationsSql, benchmarkDeliverySql, contextRsiSql, chartReceiptsSql, mcpUsabilitySql } from '../packages/plugin-ops-store/src/migrations.ts'

function add(tx:Sql,cid:string,label:string){
 const {name,slug,displayName}=saveConnectionIdentity(tx,cid,label)
 tx.prepare("INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,created_at,updated_at) VALUES(?,?,?,?,'stdio','{}',1,1)").run(cid,name,displayName,slug)
 return slug
}

it('allocates readable unique stable connection and tool aliases across duplicate labels, truncation, normalization and native-like collisions',()=>{
 const db=new OpsDatabase(':memory:',true)
 try{db.writeTx(tx=>{
  expect(add(tx,'private-1','Cluskit2-MCP')).toBe('cluskit2-mcp')
  expect(add(tx,'private-2','Cluskit2-MCP')).toBe('cluskit2-mcp_2')
  expect(add(tx,'private-3','CLUSKIT2-MCP')).toBe('cluskit2-mcp_3')
  expect(saveConnectionIdentity(tx,'private-2','Cluskit2-MCP').slug).toBe('cluskit2-mcp_2')
  expect(add(tx,'private-4','A long operator label')).toMatch(/^a_long_oper_[a-f0-9]{4}$/u)
  expect(add(tx,'private-5','生产集群')).toMatch(/^mcp_[a-f0-9]{4}$/u)
  expect(add(tx,'private-6','a__b__')).toBe('a_b')
  for(const t of ['foo.bar','foo/bar','foo_bar','@','X'.repeat(120)])ensureToolComponent(tx,'private-1',t)
  const first=publicToolName(tx,'private-1','foo.bar')
  expect(first).toBe('mcp__cluskit2-mcp__foo_bar')
  expect(publicToolName(tx,'private-1','foo/bar')).toBe(first+'_2')
  expect(publicToolName(tx,'private-1','foo_bar')).toBe(first+'_3')
  expect(ensureToolComponent(tx,'private-1','foo.bar')).toBe('foo_bar')
  expect(publicToolName(tx,'private-1','@')).toMatch(/^mcp__cluskit2-mcp__tool_[a-f0-9]{4}$/u)
  for(const {component} of tx.prepare('SELECT component FROM mcp_tool_components').all())
   expect(String(component)).toMatch(/^[a-zA-Z0-9_-]{1,41}$/u)
  const max=publicToolName(tx,'private-4','X'.repeat(120))
  expect(max).toHaveLength(64);expect(max).toMatch(/_[a-f0-9]{4}$/u)
 })}finally{db.close()}
})

it('migrates a real v7 DB without manufacturing grant/error proof, preserving the exact previously published names and clean upgrade replay',()=>{
 const dir=mkdtempSync(join(tmpdir(),'mcp-usability-v7-')),file=join(dir,'ops.db')
 try{
  const old=new DatabaseSync(file)
  try{
   for(const [i,sql] of [initSql,controlledMcpSql,clusterLedgerSql,operationsSql,benchmarkDeliverySql,contextRsiSql,chartReceiptsSql].entries()){
    old.exec(sql);old.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'v'+(i+1))
   }
   old.exec(`INSERT INTO mcp_connections(id,name,transport,config_json,created_at,updated_at) VALUES('c','My Cluster','stdio','{}',1,2);
    INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,definition_digest) VALUES('c','check','{}','old');
    INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at) VALUES('r','c','check','s','{}','error',5,2)`)
  }finally{old.close()}
  for(let pass=0;pass<2;pass++){
   const db=new OpsDatabase(file,false,true)
   try{db.readTx(tx=>{
    expect(tx.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get()?.version).toBe(latestSchemaVersion)
    expect(publicToolName(tx,'c','check')).toBe('mcp__my_cluster__check')
    const oldName='mcp__'+createHash('sha256').update(JSON.stringify(['c','check'])).digest('hex').slice(0,12)+'__check'
    expect(tx.prepare("SELECT public_name,error_code,error_detail,authorization_epoch,definition_digest FROM mcp_connection_calls WHERE call_id='r'").get())
     .toEqual({public_name:oldName,error_code:null,error_detail:null,authorization_epoch:null,definition_digest:null})
   })}finally{db.close()}
  }
  const manual=readFileSync(new URL('../docs/IMPL/01-ops-db完整DDL与状态迁移表.md',import.meta.url),'utf8')
  expect(manual).toContain('```sql\n'+mcpUsabilitySql.trim()+'\n```')
 }finally{rmSync(dir,{recursive:true,force:true})}
})
