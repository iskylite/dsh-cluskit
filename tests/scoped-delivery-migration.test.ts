import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
const directory=new URL('../packages/plugin-ops-store/migrations/',import.meta.url),sql=readFileSync(new URL('023_delivery_scope.sql',directory),'utf8')
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'delivery23-migration-')),file=join(root,'ops.db'),db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON')
 for(const name of readdirSync(directory).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=22).sort()){db.exec(readFileSync(new URL(name,directory),'utf8'));db.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}
 db.exec(`INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t','owner','benchmark','legacy','completed','completed',1,1);
 INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('p','pod','old POD','pending_delivery',1,1),('n','node','actual node','debugging',1,1);
 INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,member_snapshot_sha256,accepted_at) VALUES('d','p','t','accepted','old-digest',1);
 INSERT INTO pod_acceptance_bases VALUES('a','d',1,1,'coverage','target',999999,1,'{"members":[]}');
 INSERT INTO pod_delivery_actions VALUES('old-key','d','accept','original-digest','{"podRef":"p","original":"逐字保留\\n"}',1);`)
 return {root,file,db}
}
it('upgrades a nonempty schema22 delivery without changing rowids or old receipt bytes and constrains actual scope identity',()=>{
 const f=fixture();try{
  const before=f.db.prepare('SELECT rowid,* FROM pod_deliveries').all(),receipt=f.db.prepare('SELECT rowid,* FROM pod_delivery_actions').all();f.db.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file);try{
   expect(d.prepare('SELECT rowid,* FROM pod_deliveries').all()).toEqual(before.map(row=>({...row,scope_kind:'pod'})))
   expect(d.prepare('SELECT rowid,* FROM pod_delivery_actions').all()).toEqual(receipt);expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
   expect(()=>d.exec("UPDATE pod_deliveries SET scope_kind='node'")).toThrow('immutable_delivery_scope')
   expect(()=>d.exec("INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,member_snapshot_sha256,scope_kind) VALUES('forged','n','t','accepted','x','pod')")).toThrow('delivery_scope_kind_mismatch')
   expect(()=>d.exec("UPDATE ops_assets SET kind='node' WHERE object_ref='p'")).toThrow('delivery_scope_kind_mismatch')
  }finally{d.close()}
 }finally{try{f.db.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})
it('rolls back the additive scope column and all new triggers on a migration failure',()=>{
 const f=fixture();try{
  const catalog=f.db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),rows=f.db.prepare('SELECT rowid,* FROM pod_deliveries').all()
  f.db.exec('BEGIN IMMEDIATE');expect(()=>f.db.exec(sql+'\nSELECT * FROM deliberately_missing_delivery_table;')).toThrow();f.db.exec('ROLLBACK')
  expect(f.db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()).toEqual(catalog)
  expect(f.db.prepare('SELECT rowid,* FROM pod_deliveries').all()).toEqual(rows);expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true})}
})
