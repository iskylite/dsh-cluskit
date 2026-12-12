import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {latestSchemaVersion,initSql,controlledMcpSql,clusterLedgerSql,operationsSql,benchmarkDeliverySql,contextRsiSql} from '../packages/plugin-ops-store/src/migrations.ts'
import {measureEnvelope} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
it('preserves prior manifests and does not invent model admission, replay, or signed knowledge on actual v5→v6 migration',()=>{
 const path=mkdtempSync(join(tmpdir(),'rsi-v6-')),file=join(path,'ops.db')
 try{
  const old=new DatabaseSync(file)
  try{
   for(const [i,sql] of [initSql,controlledMcpSql,clusterLedgerSql,operationsSql,benchmarkDeliverySql].entries()){
    old.exec(sql);old.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'v'+(i+1))
   }
   old.exec("INSERT INTO context_manifests VALUES('old','user',NULL,NULL,NULL,'d','[]','[]','[]','[]',100,20,0,1)")
  }finally{old.close()}
  const db=new OpsDatabase(file,false,true)
  try{
   expect(db.schemaVersion()).toBe(latestSchemaVersion)
   const counts=db.readTx(d=>['context_manifests','rsi_context_selections','rsi_wire_attempts','rsi_session_skills','skill_proposals'].map(t=>d.prepare('SELECT count(*) n FROM '+t).get()!.n))
   expect(counts).toEqual([1,0,0,0,0])
   const doc=readFileSync(new URL('../docs/IMPL/01-ops-db完整DDL与状态迁移表.md',import.meta.url),'utf8').split('```sql\n')[6]!.split('\n```')[0]
   expect(doc!.trim()).toBe(contextRsiSql.trim())
  }finally{db.close()}
 }finally{rmSync(path,{force:true,recursive:true})}
})
it('measures complete envelope including tool schemas, UTF8 and absent output reserve without accidentally serializing signal',()=>{
 const r={provider:'fixture',model:'local',messages:[{role:'user' as const,content:[{type:'text' as const,text:'你好'}]}]}
 const a=measureEnvelope(r),b=measureEnvelope({...r,signal:new AbortController().signal})
 expect(a).toEqual(b); expect(a.bytes).toBe(Buffer.byteLength(JSON.stringify(r)));expect(a.estimated).toBeGreaterThan(0)
 expect(measureEnvelope({...r,tools:[{name:'lookup',description:'详细资料'.repeat(12000),parameters:{type:'object'}}]}).bytes).toBeGreaterThan(140000)
})
