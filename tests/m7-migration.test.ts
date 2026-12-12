import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {latestSchemaVersion,initSql,controlledMcpSql,clusterLedgerSql,operationsSql,benchmarkDeliverySql} from '../packages/plugin-ops-store/src/migrations.ts'
it('upgrades an actual v4 database with a malformed default and leaves all legacy records identifiable without inventing a default or acceptance',()=>{
 const root=mkdtempSync(join(tmpdir(),'m7-db-')),file=join(root,'ops.db')
 try{
  const prior=new DatabaseSync(file)
  try{
   for(const [i,sql] of [initSql,controlledMcpSql,clusterLedgerSql,operationsSql].entries()){
    prior.exec(sql);prior.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,'v'+(i+1))
   }
   prior.exec("INSERT INTO benchmark_profiles VALUES('broken',0,'old ambiguous',1,'{}','old',1),('kept',1,'historical',1,'{}','old',1)")
  }finally{prior.close()}
  const store=new OpsDatabase(file,false,true)
  try{
   expect(store.schemaVersion()).toBe(latestSchemaVersion)
   const rows=store.readTx(d=>({
    published:d.prepare('SELECT profile_id,version FROM benchmark_profiles').all(),archived:d.prepare('SELECT profile_id,version FROM benchmark_unpublishable_v4_profiles').all(),
    default:d.prepare('SELECT profile_id,version,epoch FROM benchmark_profile_default').get(),
    baselines:d.prepare('SELECT count(*) n FROM benchmark_coverage_baselines').get(),accepted:d.prepare('SELECT count(*) n FROM pod_acceptance_bases').get()
   }))
   expect(rows).toEqual({published:[{profile_id:'kept',version:1}],archived:[{profile_id:'broken',version:0}],default:{profile_id:null,version:null,epoch:1},baselines:{n:0},accepted:{n:0}})
   const doc=readFileSync(new URL('../docs/IMPL/01-ops-db完整DDL与状态迁移表.md',import.meta.url),'utf8').split('```sql\n')[5]!.split('\n```')[0]
   expect(doc?.trim()).toBe(benchmarkDeliverySql.trim())
  }finally{store.close()}
 }finally{rmSync(root,{recursive:true,force:true})}
})
