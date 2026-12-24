import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {afterEach,expect,it} from 'vitest'
import {DatabaseSync,type SQLInputValue} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function insert(d:DatabaseSync,table:string,values:Record<string,SQLInputValue>){
 const keys=Object.keys(values)
 d.prepare('INSERT INTO '+table+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')').run(...Object.values(values))
}
function snapshot(d:DatabaseSync){
 const tables=d.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
 return {catalog:d.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
  data:Object.fromEntries(tables.map(row=>{
   const table=String(row.name),withoutRowid=/WITHOUT\s+ROWID/i.test(String(row.sql))
   const primary=d.prepare('PRAGMA table_info('+table+')').all().filter(column=>Number(column.pk)>0).sort((a,b)=>Number(a.pk)-Number(b.pk)).map(column=>String(column.name)).join(',')
   const data=d.prepare(withoutRowid?'SELECT * FROM '+table+' ORDER BY '+primary:'SELECT rowid AS saved_rowid,* FROM '+table+' ORDER BY rowid').all()
   const drop=table==='tasks'?['completion_policy','completed_by']:table==='runtime_limits'?['worker_session_reuse_sec','model_slots','max_resident']:table==='ops_assets'?['manual_owner','manual_note','asset_role','fabric_plane','attributes_json']:[]
   return [table,drop.length?data.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!drop.includes(key)))):data]
  }))}
}
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'action21-migration-'));roots.push(root)
 const file=join(root,'ops.db'),d=new DatabaseSync(file)
 d.exec('PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL')
 const dir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 for(const name of readdirSync(dir).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&Number(name.slice(0,3))<=20).sort()){
  d.exec(readFileSync(new URL(name,dir),'utf8'))
  d.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(Number(name.slice(0,3)),1,'real historical DDL')
 }
 // Authoritative historical migration fixture only. These rows describe an
 // existing schema20 archive; they do not claim ActionRuntime sent a request,
 // obtained a real device result, or successfully completed a current task.
 d.exec('BEGIN IMMEDIATE')
 insert(d,'tasks',{rowid:301,id:'task',session_id:'historical',task_kind:'benchmark',title:'历史非空业务图',status:'active',status_reason:'queued',created_at:1,updated_at:1})
 insert(d,'task_revisions',{rowid:307,task_id:'task',revision:1,canonical_version:1,content_digest:'a'.repeat(64),contract_json:'{ "original": "历史原话\\n" }',created_at:1})
 insert(d,'ops_assets',{rowid:311,object_ref:'node',kind:'node',display_name:'历史节点',physical_key:'physical-node',lifecycle_state:'debugging',created_at:1,updated_at:1})
 insert(d,'benchmark_runs',{rowid:317,run_id:'bench-run',task_id:'task',target_ref:'node',profile_id:'historical',profile_version:1,created_at:1,updated_at:1})
 const ops=['prepared','unknown','completed'] as const
 for(const [i,state] of ops.entries()){
  const op='op-'+state,step='step-'+state,hold='hold-'+state,physical='physical-'+state
  insert(d,'ops_operations',{rowid:17+i*20,operation_id:op,kind:'benchmark_run',task_id:'task',step_id:step,generation:1,provider_id:'historical-provider',request_key:'original-'+state,
   params_digest:'params-'+state,effect_state:'prepared',created_at:1,updated_at:1})
  insert(d,'ops_operation_bindings',{rowid:149+i*20,operation_id:op,provider_revision:'catalog-original',input_digest:'digest-'+state,target_snapshot_json:'{ "raw": "原件\\n'+state+'" }'})
  insert(d,'physical_holds',{rowid:52+i*20,hold_id:hold,physical_key:physical,object_ref:'node',holder_kind:'benchmark',holder_ref:op,generation:1,acquired_at:1})
  insert(d,'ops_hold_members',{rowid:87+i*20,hold_id:hold,operation_id:op,physical_key:physical,object_ref:'node'})
  if(state!=='prepared')d.prepare('UPDATE ops_operations SET effect_state=?,remote_job_id=?,last_poll_error=?,last_poll_at=? WHERE operation_id=?').run(state,'job-'+state,state==='unknown'?'historical_unknown':null,3,op)
  if(state!=='prepared')insert(d,'ops_effect_receipts',{rowid:118+i*20,receipt_id:'receipt-'+state,operation_id:op,provider_id:'historical-provider',request_key:'original-'+state,generation:1,
   remote_job_id:'job-'+state,remote_exit_generation:state==='completed'?'1'.repeat(32):null,remote_execution_state:state==='completed'?'EXITED':null,
   remote_exit_verified:state==='completed'?1:0,outcome:state,received_at:3})
  if(state==='completed'){
   // Exercise the existing SQL guard for this historical sealed release.
   insert(d,'ops_hold_releases',{hold_id:hold,receipt_id:'receipt-completed',released_at:4})
   d.prepare('UPDATE physical_holds SET released_at=4 WHERE hold_id=?').run(hold)
  }
  insert(d,'ops_waits',{rowid:31+i*20,wait_id:'bench-wait:'+op,operation_id:op,kind:'benchmark_remote',target_ref:'node',version:state==='completed'?8:3,
   deadline_at:12,closed_at:state==='completed'?4:null,close_reason:state==='completed'?'remote_exit_completed':null})
  insert(d,'benchmark_steps',{rowid:201+i*20,step_id:step,run_id:'bench-run',step_name:state,params_json:'{"original":"参数\\n"}',parser_version:'original.v1',status:state==='completed'?'completed':'dispatched',operation_id:op})
  insert(d,'ops_outbox',{rowid:401+i*20,id:'bench-lookup:'+op,kind:state==='unknown'?'wait_timeout_reconcile':'wait_recheck',payload_json:JSON.stringify({operationId:op}),due_at:9,attempts:i+1,next_retry_at:state==='completed'?null:10,settled_at:state==='completed'?4:null})
  insert(d,'benchmark_chart_samples',{rowid:501+i*20,operation_id:op,sample_id:'sample-'+state,source_seq:17+i,target_ref:'node',packet_json:'{ "text": "原始包\\n'+state+'" }'})
  insert(d,'benchmark_chart_cursors',{rowid:91+i*20,operation_id:op,next_seq:28+i,terminal:state==='completed'?1:0,sampled_at:3,overflow:i%2})
 }
 insert(d,'ops_recovery_lookups',{rowid:131,attempt_id:'historical-lookup',operation_id:'op-unknown',original_generation:1,reviewed_generation:2,wait_id:'bench-wait:op-unknown',wait_version:3,
  provider_id:'historical-provider',request_key:'original-unknown',remote_job_id:'job-unknown',review_record:'{ "review": "保留历史核对" }',started_at:5})
 insert(d,'ops_effect_receipts',{rowid:191,receipt_id:'recovery-receipt',operation_id:'op-unknown',provider_id:'historical-provider',request_key:'original-unknown',generation:1,
  remote_job_id:'job-unknown',remote_exit_verified:0,outcome:'unknown',received_at:6,recovery_attempt_id:'historical-lookup'})
 const original=Buffer.from('历史原件\n\u0000原始字节'),sha=createHash('sha256').update(original).digest('hex')
 insert(d,'benchmark_results',{rowid:601,result_id:'result',step_id:'step-completed',operation_id:'op-completed',object_ref:'node',metrics_json:'{ "value": 17.00 }',evidence_uri:'native:historical-result',parser_version:'original.v1',recorded_at:4})
 insert(d,'benchmark_result_sources',{rowid:607,result_id:'result',provider_id:'historical-provider',request_key:'original-completed',provider_revision:'catalog-original',remote_job_id:'job-completed',
  native_result_id:'native-result',remote_fingerprint:'original-fingerprint',original_sha256:sha,original_bytes:original,rule_binding_json:'{ "original": true }',observed_at:4})
 insert(d,'benchmark_chart_receipts',{rowid:613,result_id:'result',observation_json:'{ "original": "图表原件\\n" }',recorded_at:4})
 insert(d,'incidents',{rowid:701,incident_id:'incident',task_id:'task',target_ref:'node',status:'open',created_at:1,updated_at:1})
 insert(d,'incident_qualification',{rowid:709,incident_id:'incident',original_operation_id:'op-unknown'})
 insert(d,'task_runs',{rowid:801,run_id:'run',task_id:'task',contract_revision:1,contract_hash:'a'.repeat(64),control_revision:1,generation:1,cause_kind:'original',cause_ref:'original',cause_version:1,stage:'wait',purpose:'readonly_worker',state:'waiting',policy_revision:1,input_watermark:0,created_at:1,updated_at:1})
 insert(d,'run_wait_groups',{rowid:809,group_id:'group',origin_run_id:'run',join_mode:'all',success_stage:'resume',failure_stage:'blocked',timeout_stage:'blocked'})
 insert(d,'run_wait_members',{rowid:817,wait_id:'run-op-wait',group_id:'group',kind:'external_operation',target_ref:'bench-wait:op-unknown',target_version:3,state:'open'})
 insert(d,'run_wait_receipts',{rowid:823,source:'historical-source',event_id:'historical-event',wait_id:'run-op-wait',target_version:3,payload_hash:'original-payload',evidence_ref:'original-evidence',received_at:6})
 d.exec("UPDATE runtime_state SET recovery_generation=2,quarantine_reason='historical reviewed generation';COMMIT")
 expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
 const before=snapshot(d);d.close();return {file,before}
}
function inspect(file:string){const d=new DatabaseSync(file);try{return {snapshot:snapshot(d),foreignKeys:d.prepare('PRAGMA foreign_key_check').all(),version:d.prepare('SELECT max(version) n FROM schema_migrations').get()!.n}}finally{d.close()}}

it('migrates the real nonempty schema20 graph through the production schema21 migration without grants, lost bytes or changed rowids',()=>{
 const f=fixture(),upgraded=new OpsDatabase(f.file,false,true)
 expect(upgraded.schemaVersion()).toBe(latestSchemaVersion)
 expect(upgraded.readTx(d=>d.prepare('SELECT count(*) n FROM work_mandates').get()!.n)).toBe(0)
 expect(upgraded.readTx(d=>d.prepare('SELECT count(*) n FROM action_mandates').get()!.n)).toBe(0)
 expect(upgraded.readTx(d=>d.prepare('SELECT count(*) n FROM action_operation_links').get()!.n)).toBe(0)
 expect(()=>upgraded.writeTx(d=>d.exec("UPDATE ops_operations SET request_key='changed' WHERE operation_id='op-unknown'"))).toThrow('immutable_operation_key')
 expect(()=>upgraded.writeTx(d=>d.exec("DELETE FROM ops_waits WHERE wait_id='bench-wait:op-unknown'"))).toThrow('retained_managed_wait')
 upgraded.close()
 const actual=inspect(f.file);expect(actual.foreignKeys).toEqual([])
 for(const [table,rows]of Object.entries(f.before.data))if(!['schema_migrations','task_reason_specs'].includes(table))expect(actual.snapshot.data[table],table).toEqual(rows)
})

for(const phase of ['after_drop','during_refill','commit_fk'] as const)it('rolls back the actual schema21 migration and complete catalog after '+phase,()=>{
 const f=fixture(),exec=DatabaseSync.prototype.exec
 let injected=false
 DatabaseSync.prototype.exec=function(this:DatabaseSync,sql:string){
  if(sql.includes('CREATE TEMP TABLE action21_ops')){
   injected=true
   if(phase==='after_drop')sql=sql.replace('DROP TABLE ops_operations;','DROP TABLE ops_operations;INSERT INTO missing_action21_fault VALUES(1);')
   if(phase==='during_refill'){
    const refill=sql.match(/^INSERT INTO ops_operations\(rowid[^\n]+;$/m)?.[0]
    if(!refill)throw Error('migration_injection_marker_missing')
    sql=sql.replace(refill,refill+'\n'+refill)
   }
   if(phase==='commit_fk')sql+="\nINSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('orphan','absent','fault','node',9);"
  }
  return exec.call(this,sql)
 }
 try{expect(()=>new OpsDatabase(f.file,false,true)).toThrow()}finally{DatabaseSync.prototype.exec=exec}
 expect(injected).toBe(true)
 const actual=inspect(f.file)
 expect(actual.version).toBe(20);expect(actual.foreignKeys).toEqual([]);expect(actual.snapshot).toEqual(f.before)
})
