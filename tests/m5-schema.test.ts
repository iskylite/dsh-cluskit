import { mkdirSync,mkdtempSync,rmSync,writeFileSync,chmodSync,readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach,describe,expect,it } from 'vitest'
import {latestSchemaVersion, clusterLedgerSql,controlledMcpSql,initSql } from '../packages/plugin-ops-store/src/migrations.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { backup } from '../packages/plugin-ops-store/src/backup.ts'
import { restore } from '../packages/plugin-ops-store/src/restore.ts'
import { root } from '../scripts/prepare-bundle.ts'

const dirs:string[]=[]
const temp=()=>{const t=mkdtempSync(join(tmpdir(),'cluskit-m5-schema-'));dirs.push(t);return t}
afterEach(()=>{for(const t of dirs.splice(0))rmSync(t,{force:true,recursive:true})})
const history=`INSERT INTO discovery_plans (id,name,source_kind,scope_json,cron_expr,updated_at)
VALUES('plan','read-only','mcp_source','{}','* * * * *',1);
INSERT INTO discovery_scan_leases (lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at)
VALUES('old','plan','old-key','old-remote',1,1,0);
INSERT INTO ops_assets (object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('node','node','Node','pending_review',1,1);`
function v2(home:string){
 const dir=join(home,'cluskit'),p=join(dir,'ops.db')
 mkdirSync(dir,{recursive:true,mode:0o700});writeFileSync(join(dir,'instance.key'),Buffer.alloc(32),{mode:0o600})
 const db=new DatabaseSync(p)
 try{db.exec(initSql);db.exec(controlledMcpSql);db.exec("INSERT INTO schema_migrations VALUES(1,1,'base'),(2,2,'controlled');"+history)}
 finally{db.close();chmodSync(p,0o600)}
 return p
}
describe('M5 native SQLite schema',()=>{
 it('runs authoritative 003 DDL on a real version 2 without inventing an original provider or losing accepted lease evidence',()=>{
   expect(readFileSync(join(root,'docs/IMPL/01-ops-db完整DDL与状态迁移表.md'),'utf8').split('```sql\n')[3]?.split('\n```')[0]?.trim()).toBe(clusterLedgerSql.trim())
   const home=temp();v2(home)
   const h=openStore(home,()=>{})
   try{
    expect(h.db.schemaVersion()).toBe(latestSchemaVersion)
    expect(h.db.getRuntimeState().topology_revision).toBe(1)
    expect(h.db.readTx(d=>d.prepare("SELECT * FROM discovery_scan_leases WHERE lease_id='old'").get())).toEqual({
     lease_id:'old',plan_id:'plan',request_key:'old-key',remote_scan_id:'old-remote',generation:1,
     outcome_unknown:1,lease_expires_at:0,settled_at:null,provider_id:null,provider_revision:null,
     scheduled_at_utc:null,submitted_at:null,version:1,coverage:null,binding_json:'{}'
    })
   }finally{h.close()}
 })
 it('enforces one lease per UTC occurrence, actual receipt row references, bounded coverage and valid disposition reasons',()=>{
  const h=openStore(temp(),()=>{})
  try{
   h.db.writeTx(d=>d.exec(history+`INSERT INTO discovery_scan_leases (lease_id,plan_id,request_key,generation,lease_expires_at,scheduled_at_utc,provider_id,provider_revision)
       VALUES('new','plan','key',1,0,10,'original-connection',2);
       INSERT INTO discovery_occurrences (plan_id, scheduled_at_utc, status, lease_id) VALUES('plan',10,'running','new')`))
   expect(()=>h.db.writeTx(d=>d.exec(`INSERT INTO discovery_scan_leases (lease_id,plan_id,request_key,generation,lease_expires_at,scheduled_at_utc)
       VALUES('dup','plan','other-key',1,0,10)`))).toThrow('UNIQUE constraint')
   expect(()=>h.db.writeTx(d=>d.exec("UPDATE discovery_occurrences SET lease_id='missing'"))).toThrow('FOREIGN KEY')
   expect(()=>h.db.writeTx(d=>d.exec("UPDATE discovery_scan_leases SET coverage=-1 WHERE lease_id='new'"))).toThrow('CHECK constraint')
   expect(()=>h.db.writeTx(d=>d.exec("INSERT INTO asset_disposition_evidence VALUES('e','node',1,1,'retirement',' ',10)"))).toThrow('CHECK constraint')
   expect(()=>h.db.writeTx(d=>d.exec("INSERT INTO asset_drift_events VALUES('e','missing','hardware_changed','source',10,10)"))).toThrow('FOREIGN KEY')
   expect(()=>h.db.writeTx(d=>d.exec("INSERT INTO asset_identity_commands VALUES('r','run','d','{}',1)"))).toThrow('CHECK constraint')
   h.db.writeTx(d=>d.exec("UPDATE discovery_scan_leases SET submitted_at=11,remote_scan_id='original',version=2,generation=2 WHERE lease_id='new'"))
   for(const rewrite of ["provider_id=NULL","provider_revision=3","scheduled_at_utc=20","request_key='different'","remote_scan_id='replacement'","submitted_at=NULL","binding_json='{\"drift\":true}'","version=1","generation=1"]){
    expect(()=>h.db.writeTx(d=>d.exec('UPDATE discovery_scan_leases SET '+rewrite+" WHERE lease_id='new'"))).toThrow('immutable_discovery_lease_binding')
   }
   expect(h.db.readTx(d=>d.prepare("SELECT provider_id,coverage FROM discovery_scan_leases WHERE lease_id='new'").get())).toEqual({provider_id:'original-connection',coverage:null})
  }finally{h.close()}
 })
 it('upgrades a v2 archive in staging and refuses overwriting a live target with a newer unresolved scan',()=>{
  const outer=temp(),home=join(outer,'old'),archive=join(outer,'archive'),destination=join(outer,'new'),original=v2(home)
  backup(home,archive)
  const old=new DatabaseSync(original,{readOnly:true})
  try{expect(old.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([{version:1},{version:2}])}finally{old.close()}
  // Restore over the v2 instance itself; the v3 draft includes additional fields,
  // but preserves all the original fields from the still-active historical lease.
  expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true})
  expect(restore(destination,archive)).toMatchObject({generation:2,quarantined:true})
  const current=openStore(destination,()=>{})
  try{
   expect(current.db.schemaVersion()).toBe(latestSchemaVersion)
   current.db.writeTx(d=>d.exec(`INSERT INTO discovery_scan_leases (lease_id,plan_id,request_key,generation,lease_expires_at,scheduled_at_utc,provider_id,provider_revision,outcome_unknown)
       VALUES('newer','plan','newer-key',2,0,20,'other-connection',1,1)`))
  }finally{current.close()}
  expect(()=>restore(destination,archive)).toThrow('target has unrepresented live evidence: discovery_scan_leases')
  const still=openStore(destination,()=>{})
  try{
   expect(still.db.getRuntimeState().recovery_generation).toBe(2)
   expect(still.db.readTx(d=>d.prepare("SELECT request_key FROM discovery_scan_leases WHERE lease_id='newer'").get()?.request_key)).toBe('newer-key')
  }finally{still.close()}
 })
})
