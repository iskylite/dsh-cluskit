import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,rmSync,readFileSync,chmodSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase,type Sql} from '../packages/plugin-ops-store/src/db.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {DatabaseSync} from 'node:sqlite'
import {originalLookup,restore} from '../packages/plugin-ops-store/src/restore.ts'
import {latestSchemaVersion,clusterLedgerSql,controlledMcpSql,initSql,operationsSql} from '../packages/plugin-ops-store/src/migrations.ts'
import {acquirePhysicalHolds,releasePhysicalHolds,beginRecoveryLookup,confirmRecoveryLookup} from '../packages/plugin-cluskit-ops/src/physical-holds.ts'

const dbs:OpsDatabase[]=[],roots:string[]=[]
afterEach(()=>{for(const db of dbs.splice(0))db.close();for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true})})
function operation(d:Sql,id='one'){
 d.prepare("INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES(?,'benchmark_run',1,'peer',?,'sha','prepared',1,1)").run(id,'key-'+id)
 d.prepare("INSERT INTO ops_operation_bindings VALUES(?,'revision','sha','{}')").run(id)
}
function assets(d:Sql){
 const q=d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'debugging',1,1)")
 for(const [r,k] of [['P','pod'],['N1','node'],['N2','node'],['D','accelerator']] as const)q.run(r,k,r,'phys-'+r)
 for(const [p,c] of [['P','N1'],['P','N2'],['N1','D']] as const)d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,'membership','physical_component',?,?,1)").run(c,p,c)
}
function database(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db);db.writeTx(d=>{assets(d);operation(d)});return db
}
const acquire=(db:OpsDatabase,id='one',refs=['P'])=>db.writeTx(d=>acquirePhysicalHolds(d,{operationId:id,generation:1,objectRefs:refs},5))
const active=(db:OpsDatabase)=>db.readTx(d=>Number(d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))
type Outcome='completed'|'failed'|'cancelled'
function proof(d:Sql,outcome:Outcome='completed',overrides:Record<string,string|number|null>={}){
 const row={receipt_id:'r',operation_id:'one',provider_id:'peer',request_key:'key-one',generation:1,remote_job_id:'bench-1',remote_exit_generation:'6fa39fd5c64aa0d1632349aee803bb0f',remote_execution_state:'EXITED',remote_exit_verified:1,outcome,received_at:7,...overrides}
 d.prepare('INSERT INTO ops_effect_receipts('+Object.keys(row).join(',')+') VALUES('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values(row))
}
function seal(d:Sql,outcome:Outcome='completed'){d.prepare("UPDATE ops_operations SET remote_job_id='bench-1',effect_state=? WHERE operation_id='one'").run(outcome==='completed'?'completed':'failed')}
function release(db:OpsDatabase,outcome:Outcome='completed'){return db.writeTx(d=>releasePhysicalHolds(d,{operationId:'one',generation:1,providerId:'peer',requestKey:'key-one',remoteJobId:'bench-1',outcome,receiptId:'r'},8))}
describe('G4 stable physical resource fencing and authoritative exit receipts',()=>{
 it('tracks exactly the authoritative fourth migration, never weakens earlier DDLs',()=>{
  const ddl=readFileSync(new URL('../docs/IMPL/01-ops-db完整DDL与状态迁移表.md',import.meta.url),'utf8').split('```sql\n')[4]?.split('\n```')[0]?.trim()
  expect(ddl).toBe(operationsSql.trim());expect(database().schemaVersion()).toBe(latestSchemaVersion)
 })
 it('upgrades a genuine v3 database while leaving unbound old operations, request keys and held hardware intact',()=>{
  const home=mkdtempSync(join(tmpdir(),'g4-upgrade-'));roots.push(home)
  const dir=join(home,'cluskit'),file=join(dir,'ops.db');mkdirSync(dir,{mode:0o700})
  writeFileSync(join(dir,'instance.key'),Buffer.alloc(32),{mode:0o600})
  const v3=new DatabaseSync(file)
  try{
   v3.exec(initSql);v3.exec(controlledMcpSql);v3.exec(clusterLedgerSql)
   v3.exec("INSERT INTO schema_migrations VALUES(1,1,'base'),(2,2,'mcp'),(3,3,'ledger')")
   v3.exec(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
    VALUES('one','benchmark_run',1,'peer','key-one','sha','bench-1','unknown',1,1);
    INSERT INTO physical_holds VALUES('legacy-hold','phys-N1','N1','benchmark','one',1,1,NULL)`)
  }finally{v3.close();chmodSync(file,0o600)}
  const h=openStore(home,()=>{});try{
   expect(h.db.schemaVersion()).toBe(latestSchemaVersion)
   expect(originalLookup(h.db,'peer','key-one')).toEqual({providerId:'peer',requestKey:'key-one',remoteJobId:'bench-1'})
   expect(()=>release(h.db)).toThrow('original_operation_binding_required')
   expect(h.db.readTx(d=>d.prepare('SELECT * FROM ops_operation_bindings').all())).toEqual([])
   expect(active(h.db)).toBe(1)
  }finally{h.close()}
 })
 it('expands the actual POD and deduplicates overlapping targets; refused child or whole-group acquisition changes no locks',()=>{
  const db=database();expect(acquire(db,'one',['N2','P','N2'])).toEqual([{objectRef:'N1',physicalKey:'phys-N1'},{objectRef:'N2',physicalKey:'phys-N2'}])
  db.writeTx(d=>operation(d,'two'))
  expect(()=>acquire(db,'two',['D'])).toThrow('hold_conflict')
  expect(()=>acquire(db,'two',['P'])).toThrow('hold_conflict');expect(active(db)).toBe(2)
 })
 it('preflights a 32-node batch without rescanning the entire topology or hold table per node',()=>{
  const db=database()
  const refs=Array.from({length:32},(_,i)=>'node-'+i)
  const counts={assets:0,edges:0,holds:0}
  const locks=db.writeTx(d=>{
   const insert=d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,'node',?,?,'debugging',1,1)")
   for(const ref of refs)insert.run(ref,ref,'phys-'+ref)
   const measured:Sql={exec:d.exec,prepare(sql){
    if(sql.includes('FROM ops_assets ORDER BY'))counts.assets++
    if(sql.includes('FROM asset_topology_relations ORDER BY'))counts.edges++
    if(sql.includes('FROM physical_holds WHERE released_at IS NULL ORDER BY'))counts.holds++
    return d.prepare(sql)
   }}
   return acquirePhysicalHolds(measured,{operationId:'one',generation:1,objectRefs:refs},5)
  })
  expect(locks.length).toBe(32);expect(counts.assets).toBe(0);expect(counts.edges).toBe(0);expect(counts.holds).toBe(0)
 })
 it('denies wrong revision, missing identity, unreviewed and unknown targets with no partial lock',()=>{
  const db=database();expect(()=>db.writeTx(d=>acquirePhysicalHolds(d,{operationId:'one',generation:1,objectRefs:['P'],expectedTopologyRevision:4},6))).toThrow('stale_topology_revision')
  expect(()=>acquire(db,'one',['N2','missing'])).toThrow('unknown_object_ref')
  db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key=NULL WHERE object_ref='N2'"));expect(()=>acquire(db)).toThrow('stable_physical_key_required')
  db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key='phys-N2', lifecycle_state='pending_review' WHERE object_ref='N2'"));expect(()=>acquire(db)).toThrow('asset_not_admitted')
  expect(active(db)).toBe(0)
 })
 it.each(['provider_id','request_key','remote_job_id','remote_exit_generation','remote_execution_state','remote_exit_verified','generation','outcome'] as const)(
 'retains all original locks if remote proof has missing or mismatched %s',key=>{
  const db=database();acquire(db);db.writeTx(d=>{seal(d);proof(d,'completed',{[key]:key==='remote_exit_verified'?0:key==='generation'?2:key==='remote_exit_generation'?'opaque-but-not-a-generation':'wrong'})})
  expect(()=>release(db)).toThrow('verified_exit_required');expect(active(db)).toBe(2)
  expect(()=>db.writeTx(d=>d.exec("UPDATE physical_holds SET released_at=10"))).toThrow('verified_exit_required')
  expect(()=>db.writeTx(d=>d.exec("INSERT INTO ops_hold_releases SELECT hold_id,'r',10 FROM physical_holds"))).toThrow('verified_exit_required')
 })
 it.each(['completed','failed','cancelled'] as const)('releases once for original %s with manager-sealed exit; never unlocks a later owner',outcome=>{
  const db=database();acquire(db);db.writeTx(d=>{seal(d,outcome);proof(d,outcome)})
  expect(release(db,outcome)).toBe(2);expect(active(db)).toBe(0);db.writeTx(d=>operation(d,'two'));acquire(db,'two')
  expect(release(db,outcome)).toBe(0);expect(active(db)).toBe(2)
 })
 it('rejects changed provider/digest, rebound job and rewriting the evidence or original membership',()=>{
  const db=database();acquire(db);db.writeTx(d=>{seal(d);proof(d)})
  for(const sql of ["UPDATE ops_operations SET remote_job_id='other'","UPDATE ops_operations SET params_digest='replacement'","UPDATE ops_operation_bindings SET provider_revision='new'","DELETE FROM ops_hold_members","INSERT OR REPLACE INTO ops_effect_receipts SELECT * FROM ops_effect_receipts","INSERT OR REPLACE INTO physical_holds SELECT hold_id,physical_key,object_ref,holder_kind,holder_ref,generation,acquired_at,10 FROM physical_holds","UPDATE ops_effect_receipts SET remote_exit_verified=0","UPDATE physical_holds SET holder_ref='two'"])expect(()=>db.writeTx(d=>d.exec(sql))).toThrow()
  expect(active(db)).toBe(2)
 })
 it('freezes original membership and wait identity before network I/O, even when a replacement tries the same id and version',()=>{
  const db=database();acquire(db);db.writeTx(d=>d.exec("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('bench-wait:one','one','benchmark_remote','P',80)"))
  expect(()=>db.writeTx(d=>{d.exec("INSERT INTO physical_holds VALUES('new','different','different-node','benchmark','one',1,5,NULL)")
   d.exec("INSERT INTO ops_hold_members VALUES('new','one','different','different-node')")
  })).toThrow('sealed_hold_membership')
  expect(()=>db.writeTx(d=>d.exec("DELETE FROM ops_waits WHERE wait_id='bench-wait:one'"))).toThrow('retained_managed_wait')
  expect(()=>db.writeTx(d=>d.exec("INSERT OR REPLACE INTO ops_waits SELECT * FROM ops_waits"))).toThrow('immutable_managed_wait')
  expect(()=>db.writeTx(d=>d.exec("UPDATE ops_waits SET target_ref='different',version=version+1"))).toThrow('immutable_managed_wait')
  expect(active(db)).toBe(2)
 })
 it('quarantine and later generation reject even a verified old receipt; original holds survive restart',()=>{
  const outer=mkdtempSync(join(tmpdir(),'g4-hold-'));roots.push(outer);const home=join(outer,'data'),arc=join(outer,'backup')
  const h=openStore(home,()=>{});try{h.db.writeTx(d=>{operation(d);assets(d)});acquire(h.db);h.db.writeTx(d=>{seal(d);proof(d)})}finally{h.close()}
  backup(home,arc);restore(home,arc)
  const after=openStore(home,()=>{});try{
   expect(()=>release(after.db)).toThrow('stale_or_quarantined_operation')
   after.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0'))
   expect(()=>release(after.db)).toThrow('stale_or_quarantined_operation');expect(active(after.db)).toBe(2)
  }finally{after.close()}
 })
 it.each([null,'bench-1'])('recovery binds one fresh post-review observation and settles only the exact original wait/job (prior job %s)',before=>{
  const outer=mkdtempSync(join(tmpdir(),'g4-settle-'));roots.push(outer);const home=join(outer,'home'),arc=join(outer,'archive')
  const h=openStore(home,()=>{});try{
   h.db.writeTx(d=>{operation(d);assets(d)});acquire(h.db)
   h.db.writeTx(d=>{d.prepare("UPDATE ops_operations SET effect_state='unknown',remote_job_id=?").run(before)
    d.exec("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('bench-wait:one','one','benchmark_remote','P',80),('other-wait','one','independent','P',90)")
    proof(d,'completed',{receipt_id:'before-restore'})
   })
  }finally{h.close()}
  backup(home,arc);restore(home,arc);const live=openStore(home,()=>{}),q={operationId:'one',currentGeneration:2}
  try{
   const begin=()=>live.db.writeTx(d=>beginRecoveryLookup(d,q,10))
   const check=(attemptId:string,receiptId:string)=>live.db.writeTx(d=>confirmRecoveryLookup(d,{...q,attemptId,receiptId},15))
   expect(begin).toThrow('fresh_recovery_review_required');releaseReviewed(live.db,home,2,'operator reviewed restored instance')
   const first=begin();expect(check(first,'before-restore')).toBe(false)
   live.db.writeTx(d=>proof(d,'failed',{receipt_id:'uncertain',recovery_attempt_id:first,outcome:'unknown',remote_exit_verified:0,received_at:11}))
   expect(check(first,'uncertain')).toBe(false)
   expect(()=>live.db.writeTx(d=>proof(d,'completed',{receipt_id:'another',recovery_attempt_id:first,received_at:11}))).toThrow()
   const stale=begin();live.db.writeTx(d=>{proof(d,'completed',{receipt_id:'old-version',recovery_attempt_id:stale,received_at:11});d.exec("UPDATE ops_waits SET version=version+1 WHERE wait_id='bench-wait:one'")})
   expect(check(stale,'old-version')).toBe(false);expect(active(live.db)).toBe(2)
   const good=begin();live.db.writeTx(d=>proof(d,'completed',{receipt_id:'valid',recovery_attempt_id:good,received_at:11}))
   expect(check(good,'valid')).toBe(true);expect(check(good,'valid')).toBe(false);expect(active(live.db)).toBe(0)
   expect(live.db.readTx(d=>d.prepare("SELECT generation,remote_job_id,effect_state FROM ops_operations").get())).toEqual({generation:1,remote_job_id:'bench-1',effect_state:'completed'})
   expect(live.db.readTx(d=>d.prepare("SELECT closed_at FROM ops_waits WHERE wait_id='other-wait'").get()?.closed_at)).toBeNull()
  }finally{live.close()}
 })
 it('cannot overwrite observed unresolved-operation evidence with an older backup having identical operation and hold rows',()=>{
  const outer=mkdtempSync(join(tmpdir(),'g4-restore-'));roots.push(outer);const home=join(outer,'data'),arc=join(outer,'backup')
  const h=openStore(home,()=>{});try{h.db.writeTx(d=>{operation(d);assets(d)});acquire(h.db)}finally{h.close()}
  backup(home,arc);const live=openStore(home,()=>{});try{live.db.writeTx(d=>proof(d,'failed',{remote_exit_verified:0,remote_exit_generation:null,remote_execution_state:'UNKNOWN',outcome:'unknown'}))}finally{live.close()}
  expect(()=>restore(home,arc)).toThrow('target has unrepresented live evidence: ops_effect_receipts')
 })
})
