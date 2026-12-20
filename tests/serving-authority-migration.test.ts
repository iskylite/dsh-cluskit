import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
const directory=new URL('../packages/plugin-ops-store/migrations/',import.meta.url),sql=readFileSync(new URL('025_serving_domain.sql',directory),'utf8')
function tableRows(d:DatabaseSync,table:string){
 const ddl=String(d.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)!.sql)
 const columns=d.prepare('PRAGMA table_info('+table+')').all().filter(c=>Number(c.pk)>0).sort((a,b)=>Number(a.pk)-Number(b.pk)).map(c=>String(c.name)).join(',')
 const data=d.prepare(/WITHOUT\s+ROWID/u.test(ddl)?'SELECT * FROM '+table+' ORDER BY '+columns:'SELECT rowid AS saved_rowid,* FROM '+table+' ORDER BY rowid').all()
 const drop=table==='tasks'?['completion_policy','completed_by']:table==='ops_assets'?['manual_owner','manual_note','asset_role','fabric_plane','attributes_json']:[]
 return drop.length?data.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!drop.includes(key)))):data
}
function rows(d:DatabaseSync){return Object.fromEntries(d.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>[String(r.name),tableRows(d,String(r.name))]))}
function fixture(version=24){const root=mkdtempSync(join(tmpdir(),'serving25-migration-')),file=join(root,'ops.db'),d=new DatabaseSync(file);d.exec('PRAGMA foreign_keys=ON')
 for(const name of readdirSync(directory).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=version).sort()){d.exec(readFileSync(new URL(name,directory),'utf8'));d.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}
 // Historical rows only: migration cannot manufacture a current signal/rule.
 d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('old-node','node','old node','old-physical','debugging',1,1);
 INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('old-task','ordinary','incident','历史待调查','waiting_user','input_required',1,1);
 INSERT INTO nhc_evidences VALUES('old-evidence','old-node','unknown','old-call','old-sha','{"original":"逐字保留\\n"}',1,1000);`)
 d.exec(`INSERT INTO logical_assistants VALUES('old-assistant',1);
 INSERT INTO benchmark_profiles VALUES('old-profile',1,'old',0,'{}','parser',1);
 INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('old-run','old-task','old-node','old-profile',1,1,1);
 INSERT INTO action_plans(plan_id,task_id,contract_revision,assistant_id,head_revision,primary_group_id,created_at,benchmark_run_id) VALUES('old-action-plan','old-task',1,'old-assistant',0,NULL,1,'old-run');
 INSERT INTO action_owner_receipts VALUES('old-request','old-kind','old-digest','{"receipt":"original"}',1);`)
 return {root,file,d}
}
it('upgrades a nonempty schema24 preserving exact old rows/rowids and no synthetic episode, rule or source',()=>{
 const f=fixture();try{const before=rows(f.d);f.d.close();const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file);try{for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=24).map(row=>table==='action_plans'?Object.fromEntries(Object.entries(row).filter(([key])=>!['serving_plan_id','configuration_plan_id'].includes(key))):row),table).toEqual(expected)
   for(const table of ['serving_plans','serving_steps','serving_observations','serving_verifications','serving_action_steps'])expect(d.prepare('SELECT count(*) n FROM '+table).get()!.n).toBe(0)
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
   expect(()=>d.exec("UPDATE action_plans SET serving_plan_id='fake',head_revision=1 WHERE plan_id='old-action-plan'")).toThrow()
   expect(()=>d.exec("INSERT INTO action_plans VALUES('invalid','old-task',1,'old-assistant',0,NULL,1,NULL,NULL,NULL)")).toThrow()
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})
it('rolls back every new serving table/trigger on a migration fault without losing old evidence bytes',()=>{
 const f=fixture();try{const before=rows(f.d),catalog=f.d.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
  f.d.exec('BEGIN IMMEDIATE');expect(()=>f.d.exec(sql+'\nSELECT * FROM deliberately_missing_serving_table;')).toThrow();f.d.exec('ROLLBACK')
  expect(rows(f.d)).toEqual(before);expect(f.d.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()).toEqual(catalog)
 }finally{f.d.close();rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades nonempty schema25 in place without inventing configuration evidence',()=>{
 const f=fixture(25)
 try{
  const before=rows(f.d);f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=25).map(row=>table==='action_plans'?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='configuration_plan_id')):row),table).toEqual(expected)
   for(const table of ['configuration_baselines','configuration_assessments'])expect(tableRows(d,table)).toEqual([])
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades nonempty schema26 without altering saved configuration draft rows or fabricating observations',()=>{
 const f=fixture(26)
 try{
  f.d.exec("INSERT INTO action_owner_receipts VALUES('config-fixture','configuration_draft_v1','digest','{\"executable\":false}',1)")
  const before=rows(f.d);f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=26).map(row=>table==='action_plans'?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='configuration_plan_id')):row),table).toEqual(expected)
   expect(tableRows(d,'configuration_change_reads')).toEqual([])
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades nonempty schema27 preserving a real drain row and creates no postcheck',()=>{
 const f=fixture(27)
 try{
  const entry={plan:{generation:1,scopeDigest:'sha',draft:{batches:[{targets:[{objectRef:'old-node'}]}]}}}
  f.d.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run('config-draft','configuration_draft_v1','digest',JSON.stringify(entry),1)
  f.d.prepare('INSERT INTO configuration_change_reads VALUES(?,?,?,?,?,?,?,?,?)').run('kept-drain','config-draft','old-node','drain',1,'sha',2,3,'{"drained":true}')
  const before=rows(f.d);f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=27).map(row=>table==='action_plans'?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='configuration_plan_id')):row),table).toEqual(expected)
   expect(tableRows(d,'configuration_postchecks')).toEqual([])
   expect(()=>d.prepare('INSERT INTO configuration_postchecks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'fake','config-draft','missing-op','missing-exit','old-node','old-physical',1,'r1','r2','sha',10,11,'{}')).toThrow('configuration_postcheck_original_unproved')
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades nonempty schema28 preserving existing ActionPlan rowids and all old evidence',()=>{
 const f=fixture(28)
 try{
  const before=rows(f.d);f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [table,expected] of Object.entries(before))expect(tableRows(d,table).filter(row=>table!=='schema_migrations'||Number(row.version)<=28)
    .map(row=>table==='action_plans'?Object.fromEntries(Object.entries(row).filter(([k])=>k!=='configuration_plan_id')):row),table).toEqual(expected)
   expect(tableRows(d,'configuration_plans')).toEqual([])
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades a nonempty schema29 without altering existing rows or minting close evidence',()=>{
 const f=fixture(29)
 try{
  f.d.exec(`INSERT INTO serving_owner_receipts VALUES('retained-original','historic','digest','{"exact":"original"}',1)`)
  const before=rows(f.d)
  f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [name,expected] of Object.entries(before))expect(tableRows(d,name).filter(row=>name!=='schema_migrations'||Number(row.version)<=29),name).toEqual(expected)
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
   expect(d.prepare('SELECT count(*) n FROM incident_commands').get()?.n).toBe(0)
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})

it('upgrades nonempty schema30 while preserving every recovery receipt and not inventing a fresh probe',()=>{
 const f=fixture(30)
 try{
  f.d.exec(`INSERT INTO serving_owner_receipts VALUES('preserved-proof','incident_requalification_handoff','digest','{"historic":true}',1)`)
  const before=rows(f.d);f.d.close()
  const upgraded=new OpsDatabase(f.file,false,true);expect(upgraded.schemaVersion()).toBe(latestSchemaVersion);upgraded.close()
  const d=new DatabaseSync(f.file)
  try{
   for(const [name,expected] of Object.entries(before))expect(tableRows(d,name).filter(row=>name!=='schema_migrations'||Number(row.version)<=30),name).toEqual(expected)
   expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
   expect(d.prepare("SELECT count(*) n FROM serving_owner_receipts WHERE kind LIKE 'incident_recovery_probe_%'").get()?.n).toBe(0)
  }finally{d.close()}
 }finally{try{f.d.close()}catch{}rmSync(f.root,{recursive:true,force:true})}
})
