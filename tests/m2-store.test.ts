import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initSql, type Sql } from '../packages/plugin-ops-store/src/db.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { TaskControl } from '../packages/plugin-ops-store/src/control.ts'
import { root } from '../scripts/prepare-bundle.ts'

type SessionEvent = Parameters<TaskControl['observe']>[1]
const temps:string[]=[], cleanup:(()=>void)[]=[]
function temp(){const h=mkdtempSync(join(tmpdir(),'cluskit-g1-'));temps.push(h);return h}
function open(h=temp()){
  const handle=openStore(h,d=>new TaskControl(d).recoverAfterRestart());let alive=true
  const close=()=>{if(alive){alive=false;handle.close()}}
  cleanup.push(close)
  const db=handle.db;return {h,db,t:new TaskControl(db),close,path:join(h,'cluskit','ops.db')}
}
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn();for(const h of temps.splice(0))rmSync(h,{force:true,recursive:true})})
const insert="INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES(?,'s','general','task','active',?,1,1)"
const count=(d:Sql)=>d.prepare('SELECT count(*) AS n FROM tasks').get()!.n
describe('G1: SQLite transaction, database trigger and recovery boundaries',()=>{
 it('installs the entire authoritative DDL, correct metadata, both guards and WAL; re-open is idempotent',()=>{
   const {db,h,path,close}=open()
   const name=readdirSync(join(root,'docs/IMPL')).find(x=>x.startsWith('01-'))!
   expect(initSql.trim()).toBe(readFileSync(join(root,'docs/IMPL',name),'utf8').split('```sql\n')[1]!.split('\n```')[0]!.trim())
   const external=new DatabaseSync(path,{readOnly:true})
   try{
     expect(external.prepare('PRAGMA journal_mode').get()).toEqual({journal_mode:'wal'})
     expect(external.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all()).toEqual([
       {name:'benchmark_admission_immutable'},
       {name:'benchmark_admission_no_replace'},
       {name:'benchmark_admission_retained'},
       {name:'benchmark_already_committed'},
       {name:'benchmark_baseline_immutable'},
       {name:'benchmark_baseline_no_replace'},
       {name:'benchmark_baseline_retained'},
       {name:'benchmark_cells_after_commit'},
       {name:'benchmark_chart_receipt_no_delete'},
       {name:'benchmark_chart_receipt_no_replace'},
       {name:'benchmark_chart_receipt_no_update'},
       {name:'benchmark_chart_sample_no_delete'},
       {name:'benchmark_chart_sample_no_replace'},
       {name:'benchmark_chart_sample_no_update'},
       {name:'benchmark_profiles_immutable'},
       {name:'benchmark_profiles_no_replace'},
       {name:'benchmark_profiles_retained'},
       {name:'benchmark_result_source_is_bound'},
       {name:'forbid_managed_hold_replacement'},
       {name:'forbid_managed_member_replacement'},
       {name:'forbid_managed_operation_replacement'},
       {name:'forbid_ops_effect_receipts_replacement'},
       {name:'forbid_ops_hold_releases_replacement'},
       {name:'forbid_ops_operation_bindings_replacement'},
       {name:'forbid_recovery_lookup_replacement'},
       {name:'forbid_wait_replacement'},
       {name:'guard_managed_hold'},
       {name:'immutable_attributed_benchmark_result'},
       {name:'immutable_benchmark_preview'},
       {name:'immutable_benchmark_preview_no_delete'},
       {name:'immutable_benchmark_preview_no_replace'},
       {name:'immutable_benchmark_result_source_delete'},
       {name:'immutable_benchmark_result_source_replace'},
       {name:'immutable_benchmark_result_source_update'},
       {name:'immutable_effect_receipt'},
       {name:'immutable_hold_member'},
       {name:'immutable_hold_release'},
       {name:'immutable_incident_command'},
       {name:'immutable_incident_recheck'},
       {name:'immutable_managed_wait'},
       {name:'immutable_nhc_check'},
       {name:'immutable_nhc_evidence'},
       {name:'immutable_nhc_evidence_binding'},
       {name:'immutable_operation_binding'},
       {name:'immutable_operation_key'},
       {name:'immutable_pod_acceptance_basis'},
       {name:'immutable_pod_acceptance_basis_insert'},
       {name:'immutable_publication_binding'},
       {name:'immutable_publication_bound_fields'},
       {name:'immutable_recovery_lookup'},
       {name:'immutable_settled_nhc_check_insert'},
       {name:'incident_advance_guard'},
       {name:'incident_starts_observing'},
       {name:'proved_hold_release'},
       {name:'qualified_incident_unique_target'},
       {name:'retain_nhc_check'},
       {name:'retain_nhc_evidence_binding'},
       {name:'retain_pod_acceptance_basis'},
       {name:'retained_acceptance_output_delete'},
       {name:'retained_acceptance_output_update'},
       {name:'retained_effect_receipt'},
       {name:'retained_hold_member'},
       {name:'retained_hold_release'},
       {name:'retained_incident_command'},
       {name:'retained_incident_recheck'},
       {name:'retained_managed_wait'},
       {name:'retained_operation_binding'},
       {name:'retained_qualified_incident'},
       {name:'retained_recovery_lookup'},
       {name:'retained_workspace_artifact_delete'},
       {name:'retained_workspace_artifact_replace'},
       {name:'retained_workspace_artifact_update'},
       {name:'rsi_deleted_entity_drift'},
       {name:'rsi_entity_drift'},
       {name:'rsi_immutable_candidate_source'},
       {name:'rsi_immutable_eval_receipt'},
       {name:'rsi_immutable_proposal_binding'},
       {name:'rsi_immutable_proposal_fields'},
       {name:'rsi_immutable_skill_source'},
       {name:'rsi_immutable_suite_delete'},
       {name:'rsi_immutable_suite_update'},
       {name:'rsi_import_receipt_immutable'},
       {name:'rsi_memory_no_replace'},
       {name:'rsi_memory_original_source'},
       {name:'rsi_memory_snapshot_invalidate'},
       {name:'rsi_memory_source_immutable'},
       {name:'rsi_memory_source_no_replace'},
       {name:'rsi_memory_source_retained'},
       {name:'rsi_parser_upgrade'},
       {name:'rsi_physical_key_drift'},
       {name:'rsi_run_memory_immutable'},
       {name:'rsi_run_memory_no_replace'},
       {name:'rsi_run_memory_retained'},
       {name:'rsi_run_memory_snapshot_immutable'},
       {name:'rsi_run_memory_snapshot_no_replace'},
       {name:'rsi_run_memory_snapshot_retained'},
       {name:'rsi_serial_drift'},
       {name:'rsi_serial_removed'},
       {name:'rsi_topology_edge_added'},
       {name:'rsi_topology_edge_changed'},
       {name:'rsi_topology_edge_removed'},
       {name:'seal_hold_set_at_wait'},
       {name:'trg_discovery_lease_original_binding'},
       {name:'trg_tasks_reason_insert'},
       {name:'trg_tasks_reason_update'},
       {name:'unique_incident_command'},
       {name:'unique_incident_recheck'},
     ])
   }finally{external.close()}
   expect(db.readTx(d=>d.prepare('SELECT count(*) as n FROM task_reason_specs').get()?.n)).toBe(28)
   expect(db.readTx(d=>d.prepare('SELECT version FROM schema_migrations ORDER BY version').all())).toEqual([{version:1},{version:2},{version:3},{version:4},{version:5},{version:6},{version:7},{version:8},{version:9},{version:10},{version:11},{version:12}])
   expect(()=>db.writeTx(d=>d.exec("INSERT INTO task_acceptances VALUES('a','no-task',1,NULL,'accepted','',1)"))).toThrow('FOREIGN KEY')
   close()
   expect(open(h).db.getRuntimeState()).toMatchObject({singleton:1,recovery_quarantine:0,recovery_generation:1})
 })
 it.each(['INSERT','INSERT OR IGNORE','INSERT OR REPLACE'])('%s rejects illegal, migration-only and NULL, and rolls back a preceding valid cross-table write',prefix=>{
   const {db,h,close}=open()
   for(const reason of ['unknown','legacy_unclassified',null]){
     expect(()=>db.writeTx(d=>{
       d.exec("UPDATE runtime_state SET recovery_generation=23 WHERE singleton=1")
       d.prepare(insert.replace('INSERT',prefix)).run('bad',reason)
     })).toThrow('invalid_task_status_reason')
   }
   close();const reopened=open(h)
   expect(reopened.db.readTx(count)).toBe(0);expect(reopened.db.getRuntimeState().recovery_generation).toBe(1)
   reopened.db.writeTx(d=>d.prepare(insert).run('good','running'));expect(reopened.db.readTx(count)).toBe(1)
 })
 it.each(['UPDATE','UPDATE OR IGNORE'])('%s forbids unknown or migration-only reason even on an existing row',verb=>{
   const {db}=open();db.writeTx(d=>d.prepare(insert).run('good','queued'))
   for(const invalid of ['bad','legacy_unclassified',null]) expect(()=>db.writeTx(d=>d.prepare(verb+' tasks SET status_reason=? WHERE id=?').run(invalid,'good'))).toThrow('invalid_task_status_reason')
   expect(db.readTx(d=>d.prepare('SELECT status_reason FROM tasks').get())).toEqual({status_reason:'queued'})
 })
 it('second writer fails at BEGIN IMMEDIATE, never enters callback, preserves SQLITE_BUSY, reusable later',()=>{
   const {db,path}=open();const owner=new DatabaseSync(path),called=vi.fn()
   try{
     owner.exec('BEGIN IMMEDIATE')
     let error:unknown;try{db.writeTx(called)}catch(e){error=e}
     expect(error).toMatchObject({errcode:5});expect(called).not.toHaveBeenCalled()
     owner.exec('ROLLBACK');db.writeTx(d=>d.prepare(insert).run('reused','queued'))
     expect(db.readTx(count)).toBe(1)
   }finally{owner.close()}
 },12_000)
 it('revokes escaped handles, rejects async callbacks and thenables with rollback, rejects control or mutation in readers',()=>{
   const {db}=open()
   let saved:ReturnType<Sql['prepare']>|undefined
   db.writeTx(d=>{saved=d.prepare(insert)})
   expect(()=>saved!.run('escaped','queued')).toThrow('expired')
   // runtime/JS callers both need protection in addition to TS's compile-time ban
   // @ts-expect-error transactions cannot return promises
   expect(()=>db.writeTx(async()=>{})).toThrow('synchronous')
   const thenable=()=>({then(){}})
   expect(()=>db.writeTx(d=>{d.prepare(insert).run('lost','queued');return thenable()})).toThrow('synchronous')
   expect(()=>db.readTx(d=>d.prepare(insert).run('escaped','queued'))).toThrow()
   expect(()=>db.writeTx(d=>d.exec('COMMIT'))).toThrow()
   expect(db.readTx(count)).toBe(0)
 })
 it.each(['linked-dir','symlink','orphan-wal','orphan-journal','bad-key','lost-key','malformed','bad-version','missing-trigger','unsafe-mode'])('inspect rejects %s before any consumer or mutation',bad=>{
   const h=temp(),dir=join(h,'cluskit'),file=join(dir,'ops.db'),start=vi.fn()
   if(bad==='linked-dir'){const target=temp();symlinkSync(target,dir)}
   else if(bad.startsWith('orphan')){mkdirSync(dir,{mode:0o700});writeFileSync(file+(bad==='orphan-wal'?'-wal':'-journal'),'preserve',{mode:0o600})}
   else{
     open(h).close()
     if(bad==='symlink'){rmSync(file);symlinkSync('/nonexistent',file)}
     if(bad==='bad-key')writeFileSync(join(dir,'instance.key'),'wrong')
     if(bad==='lost-key')rmSync(join(dir,'instance.key'))
     if(bad==='malformed')writeFileSync(file,'invalid database')
     if(bad==='unsafe-mode')chmodSync(dir,0o755)
     if(bad==='bad-version'||bad==='missing-trigger'){
       const x=new DatabaseSync(file);try{x.exec(bad==='bad-version'?'UPDATE schema_migrations SET version=90 WHERE version=2':'DROP TRIGGER trg_tasks_reason_insert')}finally{x.close()}
     }
   }
   const files=readdirSync(dir),readable=existsSync(file),original=readable?readFileSync(file):undefined
   expect(()=>openStore(h,start)).toThrow();expect(start).not.toHaveBeenCalled()
   expect(readdirSync(dir)).toEqual(files)
   // Compare every on-disk byte, including length, without enumerating a multi-MiB Buffer as JS object properties.
   if(original)expect(readFileSync(file).equals(original)).toBe(true)
 })
 it('refuses a second live host owner without disturbing first host or task',()=>{
   const s=open(),id=s.t.createTask('s','task');s.t.bindTurn(id,1,1);s.t.admit('s',1,()=>{})
   expect(()=>open(s.h)).toThrow(/locked/);expect(s.t.check('s',1)).toBe(true)
 })
})
describe('G1: target-specific control wins over incoming facts',()=>{
 it('queues paused followups without a new Turn; forbids a stale resume, stale replay and cross-target id reuse',()=>{
   const {db,t}=open(),id=t.createTask('s','A'),other=t.createTask('s','B'),cancel=vi.fn(()=>{expect(db.readTx(d=>d.prepare('SELECT control_intent FROM tasks WHERE id=?').get(id)?.control_intent)).toBe('pause')})
   t.bindTurn(id,1,1);expect(t.admit('s',1,cancel)).toEqual([])
   t.control(other,'pause',1,'other');expect(cancel).not.toHaveBeenCalled()
   t.control(id,'pause',1,'later');expect(cancel).toHaveBeenCalledOnce()
   const input={taskId:id,requestKey:'k1',expectedControlRevision:2,expectedRevision:1,content:'检查温度'}
   const receipt=t.followup(input)
   expect(t.followup(input)).toEqual(receipt);expect(receipt.state).toBe('queued')
   expect(()=>t.followup({...input,taskId:other})).toThrow('request_key_conflict')
   expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM task_turns').get()?.n)).toBe(1)
   expect(t.check('s',1)).toBe(false);expect(()=>t.control(id,'run',1,'wrong')).toThrow('stale')
   t.control(id,'run',2,'continue');t.bindTurn(id,2,3)
   expect(t.check('s',1)).toBe(false)
   expect(t.admit('s',1,()=>{})).toBe(false)
   const messages=t.admit('s',2,()=>{})
   expect(messages).toMatchObject([{content:[{type:'text',text:'检查温度'}]}])
   if(!messages)throw new Error('expected admitted input')
   t.observe('s',{type:'user/message',data:messages[0]!,seq:4,time:1,surfaceOp:'append'} as SessionEvent)
   expect(t.followup(input).state).toBe('injected')
   expect(t.admit('s',2,()=>{})).toEqual([])
   t.observe('s',{type:'turn/end',data:{turn:1,reason:{kind:'error',error:{message:'late',code:'UNKNOWN'}}},seq:6,time:2} as SessionEvent)
   expect(db.readTx(d=>d.prepare('SELECT control_revision,status FROM tasks WHERE id=?').get(id))).toEqual({control_revision:3,status:'active'})
 })
 it('late closing preserves pause and usage; stop and quarantine block only bound Turns, facts remain idempotent',()=>{
   const {t,db}=open(),id=t.createTask('s','A');t.bindTurn(id,1,1);t.admit('s',1,()=>{});t.control(id,'pause',1,'wait')
   const fact={type:'assistant/message',data:{turn:1,usage:{inputTokens:12,outputTokens:4}},seq:7,time:11} as SessionEvent
   t.observe('s',fact);t.observe('s',fact)
   t.observe('s',{type:'turn/end',data:{turn:1,reason:{kind:'completed'}},seq:8,time:15} as SessionEvent)
   expect(db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(id))).toEqual({status:'interrupted',status_reason:'paused'})
   expect(db.readTx(d=>d.prepare('SELECT usage_json FROM task_turn_facts WHERE seq=7').all())).toEqual([{usage_json:'{"inputTokens":12,"outputTokens":4}'}])
   t.control(id,'run',2,'resume');t.bindTurn(id,2,3)
   db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'));expect(t.check('s',2)).toBe(false)
   expect(t.check('ordinary',1)).toBe(true)
   t.control(id,'stop',3,'finish');expect(t.check('s',2)).toBe(false);expect(()=>t.control(id,'run',4,'resume stopped')).toThrow('terminal_task')
 })
})
