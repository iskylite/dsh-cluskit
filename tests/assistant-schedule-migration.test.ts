import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,randomBytes} from 'node:crypto'
import {acquireStoreOwner,sqliteLock} from '../packages/plugin-ops-store/src/inspect.ts'
import {openRuntimeStore} from '../packages/plugin-ops-store/src/control-plane.ts'
import {expect,it} from 'vitest'
import {latestSchemaVersion,assistantSchedulesSql,migrate,verifySchema} from '../packages/plugin-ops-store/src/migrations.ts'

const dir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)

it('migrates a nonempty schema 31 and rolls back interrupted DDL without creating a schedule',()=>{
 const home=mkdtempSync(join(tmpdir(),'schedule-upgrade-'))
 const db=new DatabaseSync(join(home,'ops.db'))
 try{
  seed31(db)
  const rows=()=>['tasks','source_owner_actions','runtime_state','mcp_session_authority'].map(t=>db.prepare('SELECT rowid,* FROM '+t+' ORDER BY rowid').all().map(row=>t==='tasks'?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='completion_policy'&&key!=='completed_by')):row))
  const before=rows()
  expect(verifySchema(db)).toBe(31)
  db.exec('BEGIN IMMEDIATE')
  try{
   db.exec(assistantSchedulesSql)
   expect(()=>db.exec('INSERT INTO schema_migrations VALUES(31,1,\'interruption\')')).toThrow()
  }finally{db.exec('ROLLBACK')}
  expect(verifySchema(db)).toBe(31)
  expect(rows()).toEqual(before)
  db.exec('BEGIN IMMEDIATE')
  migrate(db,false)
  db.exec('COMMIT')
  expect(verifySchema(db)).toBe(latestSchemaVersion)
  expect(rows()).toEqual(before)
  for(const t of ['assistant_schedule_versions','assistant_schedule_heads','assistant_schedule_occurrences']){
   expect(db.prepare('SELECT * FROM '+t).all()).toEqual([])
  }
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
 }finally{db.close();rmSync(home,{recursive:true,force:true})}
})

function seed31(db:DatabaseSync){
  db.exec('PRAGMA foreign_keys=ON')
  for(const name of readdirSync(dir).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=31).sort()){
   db.exec(readFileSync(new URL(name,dir),'utf8'))
   db.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
  }
  db.exec(`INSERT INTO mcp_session_authority VALUES(1,'assistant');
    INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at)
    VALUES('old-task','assistant','general','原任务','waiting_user','input_required',1,1);
    INSERT INTO source_owner_actions VALUES('original','configure','digest','{}',1)`)
}

it('refuses to migrate under a live schema 31 store owner, then upgrades after its lock is released',()=>{
 const home=mkdtempSync(join(tmpdir(),'schedule-peer-'))
 try{
  const file=join(home,'cluskit','ops.db')
  const presence=acquireStoreOwner(home,'shared')
  try{
   writeFileSync(join(home,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
   writeFileSync(file,'',{mode:0o600})
   const db=new DatabaseSync(file)
   try{seed31(db)}finally{db.close()}
   const before=readFileSync(file)
   expect(()=>openRuntimeStore(home,'embedded',()=>{}).close()).toThrow()
   expect(readFileSync(file).equals(before)).toBe(true)
   const verify=new DatabaseSync(file,{readOnly:true})
   try{expect(verifySchema(verify)).toBe(31)}finally{verify.close()}
  }finally{presence.close()}
  const current=openRuntimeStore(home,'embedded',()=>{})
  try{
   expect(current.db.schemaVersion()).toBe(latestSchemaVersion)
   expect(current.db.readTx(d=>d.prepare('SELECT id FROM tasks').all())).toEqual([{id:'old-task'}])
  }finally{current.close()}
 }finally{rmSync(home,{recursive:true,force:true})}
})
