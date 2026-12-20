import {describe,expect,it,afterEach} from 'vitest'
import {mkdtempSync,rmSync,readdirSync,readFileSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {OpsDatabase,TaskControl} from '../packages/plugin-ops-store/src/index.ts'
import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'

const roots:string[]=[]
const migrationsDir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)

afterEach(()=>{
 while(roots.length)rmSync(roots.pop()!,{recursive:true,force:true})
})

function buildV51Db(){
 const root=mkdtempSync(join(tmpdir(),'task-codes-'))
 roots.push(root)
 const file=join(root,'ops.db')
 const raw=new DatabaseSync(file)
 raw.exec('PRAGMA foreign_keys=ON')
 for(const name of readdirSync(migrationsDir).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=51).sort()){
  raw.exec(readFileSync(new URL(name,migrationsDir),'utf8'))
  raw.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(Number(name.slice(0,3)),1,name)
  if(Number(name.slice(0,3))===19){
   raw.prepare("INSERT OR REPLACE INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,'A')").run()
  }
 }
 // Insert older task second by rowid to verify backfill orders by created_at ASC, rowid ASC.
 raw.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('uuid-newer','A','general','较新任务','active','queued',200,200)").run()
 raw.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('uuid-older','A','discovery','较早任务','active','queued',100,100)").run()
 const beforeCols=raw.prepare('PRAGMA table_info(tasks)').all().map(c=>String(c.name))
 raw.close()
 chmodSync(file,0o600)
 return {file,beforeCols}
}

describe('unified task codes (052_task_codes)',()=>{
 it('backfills existing tasks in created_at/rowid order without altering tasks table columns',()=>{
  const {file,beforeCols}=buildV51Db()
  const db=new OpsDatabase(file,false,true)
  try{
   expect(db.schemaVersion()).toBe(latestSchemaVersion)
   expect(db.schemaVersion()).toBeGreaterThanOrEqual(52)

   const codes=db.readTx(tx=>tx.prepare('SELECT task_id,seq_no,task_code FROM task_codes ORDER BY seq_no').all())
   expect(codes).toEqual([
    {task_id:'uuid-older',seq_no:1,task_code:'T-0001'},
    {task_id:'uuid-newer',seq_no:2,task_code:'T-0002'},
   ])
  }finally{
   db.close()
  }
  const check=new DatabaseSync(file)
  try{
   const afterCols=check.prepare('PRAGMA table_info(tasks)').all().map(c=>String(c.name))
   expect(afterCols).toEqual(beforeCols)
   expect(check.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  }finally{
   check.close()
  }
 })

 it('assigns monotonic codes via trigger for new tasks and enforces immutability',()=>{
  const {file}=buildV51Db()
  const db=new OpsDatabase(file,false,true)
  try{
   db.writeTx(tx=>{
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('uuid-third','A','general','第三个任务','active','queued',300,300)").run()
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('uuid-fourth','A','benchmark','第四个任务','active','queued',400,400)").run()
   })
   const codes=db.readTx(tx=>tx.prepare('SELECT task_id,seq_no,task_code FROM task_codes ORDER BY seq_no').all())
   expect(codes.slice(2)).toEqual([
    {task_id:'uuid-third',seq_no:3,task_code:'T-0003'},
    {task_id:'uuid-fourth',seq_no:4,task_code:'T-0004'},
   ])

   expect(()=>db.writeTx(tx=>{
    tx.prepare("UPDATE task_codes SET task_code='T-9999' WHERE task_id='uuid-third'").run()
   })).toThrow('immutable_task_code')

   expect(()=>db.writeTx(tx=>{
    tx.prepare("UPDATE task_codes SET seq_no=99 WHERE task_id='uuid-third'").run()
   })).toThrow('immutable_task_code')
  }finally{
   db.close()
  }
 })

 it('exposes TaskItem.code and DockTask.code through OpsUiService and DockDataService',()=>{
  const {file}=buildV51Db()
  const db=new OpsDatabase(file,false,true)
  try{
   const ui=new OpsUiService({
    readTx:db.readTx.bind(db),
    writeTx:db.writeTx.bind(db),
    getRuntimeState:db.getRuntimeState.bind(db),
    tasks:new TaskControl(db),
    releaseQuarantine:()=>{throw Error('not needed')},
   })
   const state=ui.state('A')
   const byId=new Map((state.items??[]).map(item=>[item.id,item]))
   expect(byId.get('uuid-older')?.code).toBe('T-0001')
   expect(byId.get('uuid-newer')?.code).toBe('T-0002')

   const dock=new DockDataService(db)
   expect(dock.overview({sessionId:'A',taskId:'uuid-older'}).task.code).toBe('T-0001')
   expect(dock.overview({sessionId:'A',taskId:'uuid-newer'}).task.code).toBe('T-0002')
  }finally{
   db.close()
  }
 })
})
