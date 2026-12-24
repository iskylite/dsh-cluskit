import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
const directory=new URL('../packages/plugin-ops-store/migrations/',import.meta.url),sql=readFileSync(new URL('024_health_episodes.sql',directory),'utf8')
function tableRows(d:DatabaseSync,table:string){
 const ddl=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)!.sql)
 const columns=d.prepare('PRAGMA table_info('+table+')').all().filter(c=>Number(c.pk)>0).sort((a,b)=>Number(a.pk)-Number(b.pk)).map(c=>String(c.name)).join(',')
 const data=d.prepare(/WITHOUT\s+ROWID/u.test(ddl)?'SELECT * FROM '+table+' ORDER BY '+columns:'SELECT rowid AS saved_rowid,* FROM '+table+' ORDER BY rowid').all()
 if(table==='tasks')return data.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>key!=='completion_policy'&&key!=='completed_by')))
 if(table==='runtime_limits')return data.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>key!=='worker_session_reuse_sec'&&key!=='model_slots'&&key!=='max_resident')))
 if(table==='ops_assets')return data.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!['manual_owner','manual_note','asset_role','fabric_plane','attributes_json'].includes(key))))
 return data
}
function rows(d:DatabaseSync){return Object.fromEntries(d.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>[String(r.name),tableRows(d,String(r.name))]))}
function fixture(){const root=mkdtempSync(join(tmpdir(),'health24-migration-')),file=join(root,'ops.db'),d=new DatabaseSync(file);d.exec('PRAGMA foreign_keys=ON')
 for(const name of readdirSync(directory).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=23).sort()){d.exec(readFileSync(new URL(name,directory),'utf8'));d.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}
 // Historical rows only: migration cannot manufacture a current signal/rule.
 d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('old-node','node','old node','old-physical','debugging',1,1);
 INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('old-task','ordinary','incident','历史待调查','waiting_user','input_required',1,1);
 INSERT INTO nhc_evidences VALUES('old-evidence','old-node','unknown','old-call','old-sha','{"original":"逐字保留\\n"}',1,1000);`)
 return {root,file,d}
}
it('upgrades a nonempty schema23 preserving exact old rows/rowids and no synthetic episode, rule or source',()=>{
 const f=fixture();try{const before=rows(f.d);f.d.close();const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file);try{for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=23).filter(row=>table!=='task_reason_specs'||!['external_operation_running','waiting_time'].includes(String(row.code))),table).toEqual(expected)
   for(const table of ['health_rules','health_rule_actions','health_occurrences','health_states','health_episodes'])expect(d.prepare('SELECT count(*) n FROM '+table).get()!.n).toBe(0)
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})
it('rolls back every new health table/trigger on a migration fault without losing old evidence bytes',()=>{
 const f=fixture();try{const before=rows(f.d),catalog=f.d.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
  f.d.exec('BEGIN IMMEDIATE');expect(()=>f.d.exec(sql+'\nSELECT * FROM deliberately_missing_health_table;')).toThrow();f.d.exec('ROLLBACK')
  expect(rows(f.d)).toEqual(before);expect(f.d.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()).toEqual(catalog)
 }finally{f.d.close();rmSync(f.root,{recursive:true,force:true})}
})
