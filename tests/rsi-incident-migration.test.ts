import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {migrate,verifySchema,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'

const dir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
const h='5'.repeat(64), key='incident-recovery:'+h
const receipt={kind:'incident_recovery_review',version:1,scope:'node',generation:1,sourceSha256:'d'.repeat(64)}
const row="('i','it','incident_recovery_review',NULL,'复盘','本地草案','pending',3)"
function legacy(d:DatabaseSync){
 d.exec('PRAGMA foreign_keys=ON')
 for(const name of readdirSync(dir).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=32).sort()){
  d.exec(readFileSync(new URL(name,dir),'utf8'))
  d.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
 }
 d.exec(`INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES
 ('t','owner','general','历史','completed','accepted',1,1),('it','owner','incident','故障','completed','completed',1,2);
 INSERT INTO experience_candidates(rowid,candidate_id,task_id,source_kind,counter_artifact_id,summary,draft_skill_md,status,created_at) VALUES
 (7,'a','t','accepted_task',NULL,'验收','已签原文','promoted',1),(91,'c','t','user_correction','counter','待处理','','pending',2);
 INSERT INTO rsi_candidate_sources VALUES('a','task:t','{  "evidence" : "task:t", "at": 9007199254740993 }'),
 ('c','correction:c','{"pendingCorrection":{"version":1,"correction":"原文"}}');
 INSERT INTO skill_proposals VALUES('p','a','skill','原文','fixture','s','signed',2,1);
 INSERT INTO skill_evaluation_runs VALUES('r','p',0,0,1,1,0,'{"old":true}',1);
 INSERT INTO rsi_proposal_bindings VALUES('p',1,'scope','["t"]','[]','${h}','r','basis',1);
 INSERT INTO skill_bundles VALUES('skill',1,'scope','rsi_proposal','${h}','原文','${h}','active',NULL,1,1);
 INSERT INTO rsi_skill_sources VALUES('skill',1,'p','["t"]','${h}')`)
 d.prepare('UPDATE experience_candidates SET draft_skill_md=? WHERE candidate_id=?').run('精确\r\n\0 尾\n','a')
 expect(verifySchema(d)).toBe(32)
}
function snapshot(d:DatabaseSync){
 const tables=['tasks','experience_candidates','rsi_candidate_sources','skill_proposals','skill_evaluation_runs','rsi_proposal_bindings','skill_bundles','rsi_skill_sources']
 return tables.map(t=>{
  const fields=d.prepare('PRAGMA table_info('+t+')').all().filter(x=>!(t==='tasks'&&['completion_policy','completed_by'].includes(String(x.name)))).map(x=>'typeof('+x.name+'),hex('+x.name+')')
  return d.prepare('SELECT rowid,'+fields.join(',')+' FROM '+t+' ORDER BY rowid').all()
 })
}
function fixture(run:(d:DatabaseSync)=>void){
 const d=new DatabaseSync(':memory:')
 try{
  legacy(d)
  d.exec('BEGIN IMMEDIATE');migrate(d,false);d.exec('COMMIT')
  expect(verifySchema(d)).toBe(latestSchemaVersion)
  run(d)
  expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
 }finally{d.close()}
}
it('upgrades an actual nonempty 32 through the restricted writer and retains rowids, source bytes, pending corrections and signed relationships',()=>{
 const root=mkdtempSync(join(tmpdir(),'rsi33-')),file=join(root,'ops.db')
 try{
  writeFileSync(file,'',{mode:0o600})
  const before=new DatabaseSync(file)
  const saved=(()=>{try{legacy(before);return snapshot(before)}finally{before.close()}})()
  const up=new OpsDatabase(file,false,true)
  try{expect(up.schemaVersion()).toBe(latestSchemaVersion)}finally{up.close()}
  const after=new DatabaseSync(file,{readOnly:true})
  try{
   expect(verifySchema(after)).toBe(latestSchemaVersion)
   expect(snapshot(after)).toEqual(saved)
   expect(after.prepare('PRAGMA foreign_key_check').all()).toEqual([])
   expect(after.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
  }finally{after.close()}
 }finally{rmSync(root,{recursive:true,force:true})}
})
it('rolls back a failure after the rebuild, then retries from the same 32 facts',()=>{
 const d=new DatabaseSync(':memory:')
 try{
  legacy(d)
  const before=snapshot(d)
  d.exec("CREATE TEMP TRIGGER interrupt BEFORE INSERT ON schema_migrations WHEN NEW.version=33 BEGIN SELECT RAISE(ABORT,'forced_before_receipt'); END; BEGIN IMMEDIATE")
  try{expect(()=>migrate(d,false)).toThrow('forced_before_receipt')}finally{d.exec('ROLLBACK')}
  expect(verifySchema(d)).toBe(32)
  expect(snapshot(d)).toEqual(before)
  expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  d.exec('DROP TRIGGER temp.interrupt; BEGIN IMMEDIATE');migrate(d,false);d.exec('COMMIT')
  expect(verifySchema(d)).toBe(latestSchemaVersion)
  expect(snapshot(d)).toEqual(before)
 }finally{d.close()}
})
it('reserves a separate incident namespace, never an acceptance, correction or implicit signed proposal',()=>fixture(d=>{
 const add=d.prepare('INSERT INTO rsi_candidate_sources VALUES(?,?,?)')
 for(const bad of [row.replace('it','t'),row.replace('pending','promoted'),row.replace('incident_recovery_review','incident')]){
  expect(()=>d.exec('INSERT INTO experience_candidates VALUES'+bad)).toThrow()
 }
 d.exec('INSERT INTO experience_candidates VALUES'+row)
 d.exec("INSERT INTO experience_candidates VALUES('b','t','accepted_task',NULL,'x','body','pending',1)")
 for(const invalid of [{}, {...receipt,generation:0},{...receipt,scope:'global'},{...receipt,kind:'accepted_task'},
                     {...receipt,sourceSha256:'short'},{...receipt,note:'raw notes'}, {...receipt,version:'1'}]){
  expect(()=>add.run('i',key,JSON.stringify(invalid))).toThrow()
 }
 expect(()=>add.run('i',key,'{"kind":"accepted_task",'+JSON.stringify(receipt).slice(1))).toThrow()
 expect(()=>add.run('i','task:it',JSON.stringify(receipt))).toThrow()
 expect(()=>add.run('i',key.slice(0,-1)+'\0',JSON.stringify(receipt))).toThrow()
 expect(()=>add.run('i',key,JSON.stringify({...receipt,sourceSha256:h+'\0'}))).toThrow()
 expect(()=>add.run('i',key,JSON.stringify({...receipt,generation:2}))).toThrow()
 d.exec("UPDATE runtime_state SET recovery_quarantine=1")
 expect(()=>add.run('i',key,JSON.stringify(receipt))).toThrow()
 d.exec("UPDATE runtime_state SET recovery_quarantine=0")
 expect(()=>add.run('b',key,'{}')).toThrow()
 expect(()=>add.run('b','task:b',JSON.stringify(receipt))).toThrow()
 add.run('i',key,JSON.stringify(receipt))
 expect(()=>d.exec("INSERT INTO skill_proposals VALUES('q','i','s','draft','model','suite','pending_eval',1,4)")).toThrow()
 d.exec("UPDATE experience_candidates SET draft_skill_md='队列结果' WHERE candidate_id='c'")
 expect(d.prepare("SELECT count(*) n FROM skill_proposals").get()?.n).toBe(1)
}))
it.each([0,1])('retains the origin by every unique key, even with REPLACE and recursive_triggers=%i',recursive=>fixture(d=>{
 d.exec('PRAGMA recursive_triggers='+recursive+';INSERT INTO experience_candidates VALUES'+row)
 expect(()=>d.prepare("REPLACE INTO rsi_candidate_sources(rowid,candidate_id,source_key,source_json) SELECT rowid,'i',?,? FROM rsi_candidate_sources WHERE candidate_id='a'").run(key,JSON.stringify(receipt))).toThrow(/incident_review/)
 d.prepare('INSERT INTO rsi_candidate_sources VALUES(?,?,?)').run('i',key,JSON.stringify(receipt))
 const original=snapshot(d)
 for(const sql of [
  "DELETE FROM rsi_candidate_sources WHERE candidate_id='i'",
  "DELETE FROM experience_candidates WHERE candidate_id='i'",
  "UPDATE experience_candidates SET source_kind='accepted_task' WHERE candidate_id='i'",
  "UPDATE experience_candidates SET draft_skill_md='换内容' WHERE candidate_id='i'",
  "UPDATE experience_candidates SET status='promoted' WHERE candidate_id='i'",
  "UPDATE rsi_candidate_sources SET source_json='{}' WHERE candidate_id='i'",
  "REPLACE INTO experience_candidates VALUES('i','t','accepted_task',NULL,'x','body','pending',1)",
  "REPLACE INTO experience_candidates(rowid,candidate_id,task_id,source_kind,counter_artifact_id,summary,draft_skill_md,status,created_at) SELECT rowid,'other','t','accepted_task',NULL,'x','body','pending',1 FROM experience_candidates WHERE candidate_id='i'",
  "UPDATE OR REPLACE experience_candidates SET candidate_id='i' WHERE candidate_id='c'",
  "UPDATE OR REPLACE experience_candidates SET rowid=(SELECT rowid FROM experience_candidates WHERE candidate_id='i') WHERE candidate_id='c'",
  "REPLACE INTO rsi_candidate_sources VALUES('i','task:f','{}')",
  "REPLACE INTO rsi_candidate_sources(rowid,candidate_id,source_key,source_json) SELECT rowid,'a','task:a','{}' FROM rsi_candidate_sources WHERE candidate_id='i'",
  "REPLACE INTO rsi_candidate_sources VALUES('c','"+key+"','{}')",
 ]){expect(()=>d.exec(sql),sql).toThrow(/incident_review|immutable_rsi_candidate_source/);expect(snapshot(d)).toEqual(original)}
 d.exec("UPDATE experience_candidates SET status='rejected' WHERE candidate_id='i'")
 expect(()=>d.exec("UPDATE experience_candidates SET status='pending' WHERE candidate_id='i'")).toThrow()
}))

it('creates a new 33 database without inferring a candidate, approval or signed skill',()=>{
 const d=new OpsDatabase(':memory:',true)
 try{
  expect(d.schemaVersion()).toBe(latestSchemaVersion)
  expect(d.readTx(tx=>['experience_candidates','rsi_candidate_sources','skill_proposals','skill_bundles']
    .map(t=>tx.prepare('SELECT count(*) n FROM '+t).get()!.n))).toEqual([0,0,0,0])
 }finally{d.close()}
})
