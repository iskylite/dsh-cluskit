import {describe,expect,it} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {revoke} from '../packages/plugin-ops-store/src/backup.ts'
import {evaluateAssistantPolicy,evaluateScheduleTaskPolicy} from '../packages/plugin-ops-ui/src/assistant-permission.ts'

describe('Patch 3 Phase 2.1: Plan A permission alignment & migration 058',()=>{
 it('migrates cleanly through 058 with no secret columns on ops_assets and updates assistant_schedule_authorized',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   const assetCols=db.prepare('PRAGMA table_info(ops_assets)').all().map((r:any)=>r.name)
   expect(assetCols.some((c:string)=>/secret|password|ciphertext|cred/i.test(c))).toBe(false)

   const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ops_credentials','ops_asset_credential_bindings','scheduled_task_configs')").all().map((r:any)=>r.name)
   expect(tables.sort()).toEqual(['ops_asset_credential_bindings','ops_credentials','scheduled_task_configs'])

   const viewRow=db.prepare("SELECT sql FROM sqlite_master WHERE type='view' AND name='assistant_schedule_authorized'").get() as {sql:string}
   expect(viewRow.sql).toContain('schedulePermissionMode')
   expect(viewRow.sql).toContain('auto_execute')
   expect(viewRow.sql).toContain('allowedWriteTools')
  }finally{db.close()}
 })

 it('enforces auth_failure_threshold hard cap (1..3, default 1) in SQLite CHECK constraint',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   expect(()=>db.prepare(`INSERT INTO scheduled_task_configs (schedule_id,name,execution_mode,trigger_spec_json,auth_failure_threshold,created_at,updated_at) VALUES ('s1','t','ai','{}',0,1,1)`).run()).toThrow()
   expect(()=>db.prepare(`INSERT INTO scheduled_task_configs (schedule_id,name,execution_mode,trigger_spec_json,auth_failure_threshold,created_at,updated_at) VALUES ('s2','t','ai','{}',4,1,1)`).run()).toThrow()
   db.prepare(`INSERT INTO scheduled_task_configs (schedule_id,name,execution_mode,trigger_spec_json,auth_failure_threshold,created_at,updated_at) VALUES ('s3','t','ai','{}',3,1,1)`).run()
   const row=db.prepare('SELECT auth_failure_threshold FROM scheduled_task_configs WHERE schedule_id=?').get('s3') as {auth_failure_threshold:number}
   expect(row.auth_failure_threshold).toBe(3)
  }finally{db.close()}
 })

 it('wipes ops_credentials.secret_ciphertext in backup revoke()',()=>{
  const db=new DatabaseSync(':memory:')
  try{
   migrate(db as any,true,latestSchemaVersion)
   db.prepare(`INSERT INTO ops_credentials (cred_id,name,channel,auth_type,username,secret_ciphertext,scope_json,created_at,updated_at) VALUES ('c1','bmc','outband_bmc','password','admin',X'DEADBEEF','{}',1,1)`).run()
   const fakeOps={schemaVersion:()=>latestSchemaVersion,writeTx:(fn:(d:any)=>any)=>fn(db)}
   revoke(fakeOps as any)
   const row=db.prepare('SELECT secret_ciphertext FROM ops_credentials WHERE cred_id=?').get('c1') as {secret_ciphertext:unknown}
   expect(row.secret_ciphertext).toBeNull()
  }finally{db.close()}
 })

 it('aligns Plan A: full-access allows in_service_disruptive & delivery_signoff, keeps destructive & B7 plan-first',()=>{
  expect(evaluateAssistantPolicy({mode:'full-access',actionKind:'in_service_disruptive'}).decision).toBe('allow')
  expect(evaluateAssistantPolicy({mode:'full-access',actionKind:'delivery_signoff'}).decision).toBe('allow')
  expect(evaluateAssistantPolicy({mode:'full-access',actionKind:'destructive'})).toMatchObject({decision:'confirm',hardRedline:true,requiresRiskCheckbox:true})
  expect(evaluateAssistantPolicy({mode:'full-access',actionKind:'in_service_disruptive',userRequestedPlanFirst:true})).toMatchObject({decision:'confirm',hardRedline:true})
  expect(evaluateAssistantPolicy({mode:'full-access',actionKind:'delivery_signoff',userRequestedPlanFirst:true})).toMatchObject({decision:'confirm',hardRedline:true})
  expect(evaluateAssistantPolicy({mode:'auto-review',actionKind:'in_service_disruptive'}).decision).toBe('confirm')
  expect(evaluateAssistantPolicy({mode:'auto-review',actionKind:'delivery_signoff'}).decision).toBe('confirm')
 })

 it('isolates scheduled task permissions from chat full-access toggle',()=>{
  expect(evaluateScheduleTaskPolicy({schedulePermissionMode:'readonly',allowedWriteTools:['svc_restart'],toolName:'svc_restart',isWrite:true}).decision).toBe('confirm')
  expect(evaluateScheduleTaskPolicy({schedulePermissionMode:'auto_execute',allowedWriteTools:['svc_restart'],toolName:'svc_restart',isWrite:true}).decision).toBe('allow')
  expect(evaluateScheduleTaskPolicy({schedulePermissionMode:'auto_execute',allowedWriteTools:['svc_restart'],toolName:'other_write',isWrite:true}).decision).toBe('confirm')
  expect(evaluateScheduleTaskPolicy({schedulePermissionMode:'auto_execute',allowedWriteTools:['rm_cluster'],toolName:'rm_cluster',isWrite:true,isDestructive:true})).toMatchObject({decision:'confirm',requiresRiskCheckbox:true})
 })
})
