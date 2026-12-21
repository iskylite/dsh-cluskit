import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initSql, type Sql } from '../packages/plugin-ops-store/src/db.ts'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'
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
const seedPolicy=(db:ReturnType<typeof open>['db'])=>db.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run())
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
       {name:'action_approval_withdrawals_immutable'},
       {name:'action_approval_withdrawals_no_replace'},
       {name:'action_approval_withdrawals_retained'},
       {name:'action_attempt_identity'},
       {name:'action_binding_head_revision'},
       {name:'action_binding_heads_no_replace'},
       {name:'action_binding_heads_retained'},
       {name:'action_bindings_immutable'},
       {name:'action_bindings_no_replace'},
       {name:'action_bindings_retained'},
       {name:'action_cancel_commands_immutable'},
       {name:'action_cancel_commands_no_replace'},
       {name:'action_cancel_commands_retained'},
       {name:'action_cancel_confirmations_immutable'},
       {name:'action_cancel_confirmations_no_replace'},
       {name:'action_cancel_confirmations_retained'},
       {name:'action_chain_identity'},
       {name:'action_facts_immutable'},
       {name:'action_facts_no_replace'},
       {name:'action_facts_retained'},
       {name:'action_hold_usage_settlements_immutable'},
       {name:'action_hold_usage_settlements_no_replace'},
       {name:'action_hold_usage_settlements_retained'},
       {name:'action_hold_usages_immutable'},
       {name:'action_hold_usages_no_replace'},
       {name:'action_hold_usages_retained'},
       {name:'action_mandates_immutable'},
       {name:'action_mandates_no_replace'},
       {name:'action_mandates_retained'},
       {name:'action_observation_conflicts_immutable'},
       {name:'action_observation_conflicts_no_replace'},
       {name:'action_observation_conflicts_retained'},
       {name:'action_observations_immutable'},
       {name:'action_observations_no_replace'},
       {name:'action_observations_retained'},
       {name:'action_operation_links_immutable'},
       {name:'action_operation_links_no_replace'},
       {name:'action_operation_links_retained'},
       {name:'action_owner_commands_immutable'},
       {name:'action_owner_commands_no_replace'},
       {name:'action_owner_commands_retained'},
       {name:'action_owner_receipts_immutable'},
       {name:'action_owner_receipts_no_replace'},
       {name:'action_owner_receipts_retained'},
       {name:'action_plan_identity'},
       {name:'action_plan_steps_immutable'},
       {name:'action_plan_steps_no_replace'},
       {name:'action_plan_steps_retained'},
       {name:'action_plan_versions_immutable'},
       {name:'action_plan_versions_no_replace'},
       {name:'action_plan_versions_retained'},
       {name:'action_plans_no_replace'},
       {name:'action_plans_retained'},
       {name:'action_previews_immutable'},
       {name:'action_previews_no_replace'},
       {name:'action_previews_retained'},
       {name:'action_proposals_immutable'},
       {name:'action_proposals_no_replace'},
       {name:'action_proposals_retained'},
       {name:'action_reservation_members_immutable'},
       {name:'action_reservation_members_no_replace'},
       {name:'action_reservation_members_retained'},
       {name:'action_reservation_releases_immutable'},
       {name:'action_reservation_releases_no_replace'},
       {name:'action_reservation_releases_retained'},
       {name:'action_reservations_immutable'},
       {name:'action_reservations_no_replace'},
       {name:'action_reservations_retained'},
       {name:'action_reserved_hold_guard'},
       {name:'action_reserved_hold_no_replace'},
       {name:'action_reserved_hold_retained'},
       {name:'action_review_confirmations_immutable'},
       {name:'action_review_confirmations_no_replace'},
       {name:'action_review_confirmations_retained'},
       {name:'action_review_decisions_immutable'},
       {name:'action_review_decisions_no_replace'},
       {name:'action_review_decisions_retained'},
       {name:'action_review_lineage_immutable'},
       {name:'action_review_lineage_no_replace'},
       {name:'action_review_lineage_retained'},
       {name:'action_reviews_immutable'},
       {name:'action_reviews_no_replace'},
       {name:'action_reviews_retained'},
       {name:'action_step_executions_immutable'},
       {name:'action_step_executions_no_replace'},
       {name:'action_step_executions_retained'},
       {name:'action_transport_attempts_no_replace'},
       {name:'action_transport_attempts_retained'},
       {name:'action_usage_exclusive'},
       {name:'action_usage_settlement_proof'},
       {name:'action_wait_chains_no_replace'},
       {name:'action_wait_chains_retained'},
       {name:'artifact_origin_no_drop'},
       {name:'artifact_origin_no_edit'},
       {name:'artifact_origin_no_rebind'},
       {name:'artifact_origin_request_frozen'},
       {name:'artifact_origin_request_no_replace'},
       {name:'artifact_origin_request_retained'},
       {name:'assistant_batch_identity'},
       {name:'assistant_binding_identity'},
       {name:'assistant_binding_receipt_immutable'},
       {name:'assistant_binding_receipt_no_replace'},
       {name:'assistant_binding_receipt_retained'},
       {name:'assistant_binding_retained'},
       {name:'assistant_decision_immutable'},
       {name:'assistant_decision_no_replace'},
       {name:'assistant_decision_retained'},
       {name:'assistant_fragment_identity'},
       {name:'assistant_fragment_no_replace'},
       {name:'assistant_identity_authority_guard'},
       {name:'assistant_identity_initial_bind'},
       {name:'assistant_input_owner_immutable'},
       {name:'assistant_input_owner_insert'},
       {name:'assistant_input_owner_no_replace'},
       {name:'assistant_input_owner_retained'},
       {name:'assistant_input_source_fixed'},
       {name:'assistant_intent_decision_immutable'},
       {name:'assistant_intent_decision_no_replace'},
       {name:'assistant_intent_decision_retained'},
       {name:'assistant_intent_identity'},
       {name:'assistant_intent_no_replace'},
       {name:'assistant_intent_retained'},
       {name:'assistant_material_owner_immutable'},
       {name:'assistant_material_owner_insert'},
       {name:'assistant_material_owner_no_replace'},
       {name:'assistant_material_owner_retained'},
       {name:'assistant_material_source_fixed'},
       {name:'assistant_member_immutable'},
       {name:'assistant_member_no_replace'},
       {name:'assistant_member_retained'},
       {name:'assistant_projection_delivery_identity'},
       {name:'assistant_projection_delivery_no_replace'},
       {name:'assistant_projection_delivery_retained'},
       {name:'assistant_projection_identity'},
       {name:'assistant_projection_owner_immutable'},
       {name:'assistant_projection_owner_insert'},
       {name:'assistant_projection_owner_no_replace'},
       {name:'assistant_projection_owner_retained'},
       {name:'assistant_proposal_immutable'},
       {name:'assistant_proposal_no_replace'},
       {name:'assistant_proposal_retained'},
       {name:'assistant_router_active_closed'},
       {name:'assistant_router_owner_immutable'},
       {name:'assistant_router_owner_insert'},
       {name:'assistant_router_owner_no_replace'},
       {name:'assistant_router_owner_retained'},
       {name:'assistant_router_single_active'},
       {name:'assistant_schedule_occurrence_fixed'},
       {name:'assistant_schedule_occurrence_no_replace'},
       {name:'assistant_schedule_occurrence_retained'},
       {name:'assistant_schedule_version_fixed'},
       {name:'assistant_schedule_version_no_replace'},
       {name:'assistant_schedule_version_retained'},
       {name:'assistant_source_owner_immutable'},
       {name:'assistant_source_owner_insert'},
       {name:'assistant_source_owner_no_replace'},
       {name:'assistant_source_owner_retained'},
       {name:'assistant_task_owner_immutable'},
       {name:'assistant_task_owner_insert'},
       {name:'assistant_task_owner_no_replace'},
       {name:'assistant_task_owner_retained'},
       {name:'assistant_task_source_fixed'},
       {name:'assistant_terminal_releases_inputs'},
       {name:'assistant_thread_source_fixed'},
       {name:'assistant_trigger_immutable'},
       {name:'assistant_trigger_no_replace'},
       {name:'assistant_trigger_retained'},
       {name:'benchmark_action_adoptions_immutable'},
       {name:'benchmark_action_adoptions_no_replace'},
       {name:'benchmark_action_adoptions_retained'},
       {name:'benchmark_action_one_operation'},
       {name:'benchmark_action_operation_identity'},
       {name:'benchmark_action_previews_immutable'},
       {name:'benchmark_action_previews_no_replace'},
       {name:'benchmark_action_previews_retained'},
       {name:'benchmark_action_review_origins_immutable'},
       {name:'benchmark_action_review_origins_no_replace'},
       {name:'benchmark_action_review_origins_retained'},
       {name:'benchmark_action_step_binding'},
       {name:'benchmark_action_steps_immutable'},
       {name:'benchmark_action_steps_no_replace'},
       {name:'benchmark_action_steps_retained'},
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
       {name:'configuration_action_plan_binding'},
       {name:'configuration_action_previews_immutable'},
       {name:'configuration_action_previews_no_replace'},
       {name:'configuration_action_previews_retained'},
       {name:'configuration_action_review_origins_immutable'},
       {name:'configuration_action_review_origins_no_replace'},
       {name:'configuration_action_review_origins_retained'},
       {name:'configuration_action_step_binding'},
       {name:'configuration_action_steps_immutable'},
       {name:'configuration_action_steps_no_replace'},
       {name:'configuration_action_steps_retained'},
       {name:'configuration_assessments_immutable'},
       {name:'configuration_assessments_no_replace'},
       {name:'configuration_assessments_retained'},
       {name:'configuration_baselines_immutable'},
       {name:'configuration_baselines_no_replace'},
       {name:'configuration_baselines_retained'},
       {name:'configuration_change_reads_immutable'},
       {name:'configuration_change_reads_no_replace'},
       {name:'configuration_change_reads_retained'},
       {name:'configuration_change_reads_scope'},
       {name:'configuration_plan_identity'},
       {name:'configuration_plan_scope'},
       {name:'configuration_plans_no_replace'},
       {name:'configuration_plans_retained'},
       {name:'configuration_postchecks_immutable'},
       {name:'configuration_postchecks_no_replace'},
       {name:'configuration_postchecks_retained'},
       {name:'configuration_postchecks_scope'},
       {name:'configuration_step_identity'},
       {name:'configuration_step_scope'},
       {name:'configuration_steps_no_replace'},
       {name:'configuration_steps_retained'},
       {name:'delivery_asset_kind'},
       {name:'delivery_scope_identity'},
       {name:'delivery_scope_insert'},
       {name:'discovery_native_receipt_delete'},
       {name:'discovery_native_receipt_once'},
       {name:'discovery_native_receipt_update'},
       {name:'forbid_managed_hold_replacement'},
       {name:'forbid_managed_member_replacement'},
       {name:'forbid_managed_operation_replacement'},
       {name:'forbid_ops_effect_receipts_replacement'},
       {name:'forbid_ops_hold_releases_replacement'},
       {name:'forbid_ops_operation_bindings_replacement'},
       {name:'forbid_recovery_lookup_replacement'},
       {name:'forbid_wait_replacement'},
       {name:'guard_managed_hold'},
       {name:'health_action_immutable'},
       {name:'health_action_retained'},
       {name:'health_episode_identity'},
       {name:'health_episode_retained'},
       {name:'health_occurrence_identity'},
       {name:'health_occurrence_retained'},
       {name:'health_occurrence_settled'},
       {name:'health_rule_identity'},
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
       {name:'input_owner_action_immutable'},
       {name:'input_owner_action_no_replace'},
       {name:'input_owner_action_retained'},
       {name:'logical_assistant_immutable'},
       {name:'logical_assistant_no_replace'},
       {name:'logical_assistant_retained'},
       {name:'native_material_batch_identity'},
       {name:'native_material_batch_no_replace'},
       {name:'native_material_batch_retained'},
       {name:'native_material_source_immutable'},
       {name:'native_material_source_no_replace'},
       {name:'native_material_source_retained'},
       {name:'proved_hold_release'},
       {name:'qualified_incident_unique_target'},
       {name:'repair_claims_delete'},
       {name:'repair_claims_insert'},
       {name:'repair_claims_update'},
       {name:'repair_hold_no_delete'},
       {name:'repair_hold_no_replace'},
       {name:'repair_hold_release'},
       {name:'repair_release_proof'},
       {name:'repair_releases_delete'},
       {name:'repair_releases_insert'},
       {name:'repair_releases_update'},
       {name:'repair_reports_delete'},
       {name:'repair_reports_insert'},
       {name:'repair_reports_update'},
       {name:'repair_requests_delete'},
       {name:'repair_requests_insert'},
       {name:'repair_requests_update'},
       {name:'repair_samples_delete'},
       {name:'repair_samples_insert'},
       {name:'repair_samples_update'},
       {name:'repair_wait_admission'},
       {name:'repair_waits_delete'},
       {name:'repair_waits_insert'},
       {name:'repair_waits_update'},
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
       {name:'router_batch_identity'},
       {name:'router_batch_no_replace'},
       {name:'router_batch_retained'},
       {name:'router_carrier_immutable'},
       {name:'router_carrier_no_replace'},
       {name:'router_carrier_retained'},
       {name:'router_charge_identity'},
       {name:'router_charge_no_replace'},
       {name:'router_charge_retained'},
       {name:'router_checkpoint_immutable'},
       {name:'router_checkpoint_no_replace'},
       {name:'router_checkpoint_retained'},
       {name:'router_epoch_identity'},
       {name:'router_epoch_no_replace'},
       {name:'router_epoch_retained'},
       {name:'router_proposal_immutable'},
       {name:'router_proposal_no_replace'},
       {name:'router_proposal_retained'},
       {name:'router_query_immutable'},
       {name:'router_query_no_replace'},
       {name:'router_query_retained'},
       {name:'router_snapshot_carrier_immutable'},
       {name:'router_snapshot_carrier_no_replace'},
       {name:'router_snapshot_carrier_retained'},
       {name:'rsi33_candidate_delete'},
       {name:'rsi33_candidate_insert'},
       {name:'rsi33_candidate_update'},
       {name:'rsi33_close_retained'},
       {name:'rsi33_event_delete'},
       {name:'rsi33_event_insert'},
       {name:'rsi33_event_update'},
       {name:'rsi33_review_no_proposal'},
       {name:'rsi33_source_delete'},
       {name:'rsi33_source_insert'},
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
       {name:'rsi_replay_attempt_once'},
       {name:'rsi_replay_attempt_retain'},
       {name:'rsi_replay_begin'},
       {name:'rsi_replay_freeze'},
       {name:'rsi_replay_next'},
       {name:'rsi_replay_no_replace'},
       {name:'rsi_replay_retain'},
       {name:'rsi_replay_score_once'},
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
       {name:'run_assignment_identity'},
       {name:'run_assignment_retained'},
       {name:'run_charge_identity'},
       {name:'run_charge_no_replace'},
       {name:'run_charge_retained'},
       {name:'run_checkpoint_immutable'},
       {name:'run_checkpoint_retained'},
       {name:'run_control_changed'},
       {name:'run_delivery_identity'},
       {name:'run_identity_immutable'},
       {name:'run_input_immutable'},
       {name:'run_input_no_replace'},
       {name:'run_input_retained'},
       {name:'run_input_snapshot_immutable'},
       {name:'run_input_snapshot_no_replace'},
       {name:'run_input_snapshot_retained'},
       {name:'run_result_immutable'},
       {name:'run_result_no_replace'},
       {name:'run_result_retained'},
       {name:'run_worker_input_action_immutable'},
       {name:'run_worker_input_action_no_replace'},
       {name:'run_worker_input_action_retained'},
       {name:'seal_hold_set_at_wait'},
       {name:'serving_action_adoptions_immutable'},
       {name:'serving_action_adoptions_no_replace'},
       {name:'serving_action_adoptions_retained'},
       {name:'serving_action_previews_immutable'},
       {name:'serving_action_previews_no_replace'},
       {name:'serving_action_previews_retained'},
       {name:'serving_action_review_origins_immutable'},
       {name:'serving_action_review_origins_no_replace'},
       {name:'serving_action_review_origins_retained'},
       {name:'serving_action_step_binding'},
       {name:'serving_action_steps_immutable'},
       {name:'serving_action_steps_no_replace'},
       {name:'serving_action_steps_retained'},
       {name:'serving_nhc_attempts_identity'},
       {name:'serving_nhc_attempts_no_replace'},
       {name:'serving_nhc_attempts_retained'},
       {name:'serving_observations_immutable'},
       {name:'serving_observations_no_replace'},
       {name:'serving_observations_retained'},
       {name:'serving_owner_receipts_immutable'},
       {name:'serving_owner_receipts_no_replace'},
       {name:'serving_owner_receipts_retained'},
       {name:'serving_plan_identity'},
       {name:'serving_plan_scope'},
       {name:'serving_plans_no_replace'},
       {name:'serving_plans_retained'},
       {name:'serving_step_identity'},
       {name:'serving_steps_no_replace'},
       {name:'serving_steps_retained'},
       {name:'serving_verifications_immutable'},
       {name:'serving_verifications_no_replace'},
       {name:'serving_verifications_retained'},
       {name:'source_actor_binding'},
       {name:'source_actor_retained'},
       {name:'source_batch_immutable'},
       {name:'source_batch_no_replace'},
       {name:'source_batch_retained'},
       {name:'source_delivery_binding'},
       {name:'source_delivery_no_replace'},
       {name:'source_delivery_retained'},
       {name:'source_event_immutable'},
       {name:'source_event_no_replace'},
       {name:'source_event_retained'},
       {name:'source_origin_immutable'},
       {name:'source_origin_no_replace'},
       {name:'source_origin_retained'},
       {name:'source_owner_action_immutable'},
       {name:'source_owner_action_no_replace'},
       {name:'source_owner_action_retained'},
       {name:'source_ownership_closed'},
       {name:'source_port_binding'},
       {name:'source_port_retained'},
       {name:'source_quarantine_immutable'},
       {name:'source_quarantine_retained'},
       {name:'source_subscription_binding'},
       {name:'source_subscription_retained'},
       {name:'source_task_terminal'},
       {name:'trg_discovery_lease_original_binding'},
       {name:'trg_task_codes_immutable'},
       {name:'trg_tasks_assign_code'},
       {name:'trg_tasks_reason_insert'},
       {name:'trg_tasks_reason_update'},
       {name:'unique_incident_command'},
       {name:'unique_incident_recheck'},
       {name:'work_mandate_revocations_immutable'},
       {name:'work_mandate_revocations_no_replace'},
       {name:'work_mandate_revocations_retained'},
       {name:'work_mandates_immutable'},
       {name:'work_mandates_no_replace'},
       {name:'work_mandates_retained'},
     ])
   }finally{external.close()}
   expect(db.readTx(d=>d.prepare('SELECT count(*) as n FROM task_reason_specs').get()?.n)).toBe(29)
   expect(db.readTx(d=>d.prepare('SELECT description,migration_only FROM task_reason_specs WHERE code=?').get('needs_action_adoption'))).toEqual({description:'等待明确接入动作授权范围',migration_only:0})
    expect(db.readTx(d=>d.prepare('SELECT version FROM schema_migrations ORDER BY version').all())).toEqual(Array.from({length:latestSchemaVersion},(_,i)=>({version:i+1})))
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
   const s=open(),id=s.t.createTask('s','task');seedPolicy(s.db);s.t.bindTurn(id,1,1);s.t.admit('s',1,()=>{})
   expect(()=>open(s.h)).toThrow(/locked/);expect(s.t.check('s',1)).toBe(true)
 })
})
describe('G1: target-specific control wins over incoming facts',()=>{
 it('queues paused followups without a new Turn; forbids a stale resume, stale replay and cross-target id reuse',()=>{
   const {db,t}=open(),id=t.createTask('s','A'),other=t.createTask('s','B'),cancel=vi.fn(()=>{expect(db.readTx(d=>d.prepare('SELECT control_intent FROM tasks WHERE id=?').get(id)?.control_intent)).toBe('pause')})
   seedPolicy(db)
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

it('preserves all v43 asset links and receipts across the 044 rebuild',()=>{
 const {h,path,close}=open()
 close()
 // Start from the historical DDL. Later migrations also change CHECK constraints.
 writeFileSync(path,'')
 const prev=new DatabaseSync(path)
 const tables=['ops_assets','discovery_identity_aliases','asset_topology_relations','discovery_observations','asset_lifecycle_receipts']
 let before:unknown
 try{
  const migrations=join(root,'packages/plugin-ops-store/migrations')
  for(const file of readdirSync(migrations).filter(f=>/^\d{3}_/.test(f)&&Number(f.slice(0,3))<=43).sort()){
   prev.exec(readFileSync(join(migrations,file),'utf8'))
   prev.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(file.slice(0,3)),file)
  }
  prev.exec(`
    INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES ('r','rack','rack','rack1','in_service',1,2),('n','node','gpu','node1','pending_debug',1,3);
    INSERT INTO discovery_identity_aliases VALUES('a','n','serial','SN-1',1,1);
    INSERT INTO asset_topology_relations VALUES('t','location','located_in','r','n','{}',2,3);
    INSERT INTO discovery_observations VALUES('o','n','inband_ssh',2,3,'healthy','{}');
    INSERT INTO asset_lifecycle_receipts VALUES('l','n','pending_review','pending_debug','review','key','o',3,'digest','{}');
  `)
  const clean=(t:string,rows:any[])=>t==='ops_assets'?rows.map(row=>{const {manual_owner,manual_note,asset_role,fabric_plane,attributes_json,...rest}=row;return rest}):rows
  before=tables.map(t=>clean(t,prev.prepare('SELECT * FROM '+t+' ORDER BY rowid').all() as any[]))
  var cleanRows=clean
 }finally{prev.close()}
 const upgraded=open(h)
 expect(upgraded.db.readTx(d=>tables.map(t=>cleanRows(t,d.prepare('SELECT * FROM '+t+' ORDER BY rowid').all() as any[])))).toEqual(before)
 upgraded.close()
 const check=new DatabaseSync(path,{readOnly:true})
 try{expect(check.prepare('PRAGMA foreign_key_check').all()).toEqual([])}finally{check.close()}
})
it('upgrades version 36 receipts without asserting an unobserved request scope',()=>{
 const {h,path,close}=open()
 close()
 // Start from the historical DDL. Later migrations also change CHECK constraints.
 writeFileSync(path,'')
 const prev=new DatabaseSync(path)
 try{
  const migrations=join(root,'packages/plugin-ops-store/migrations')
  for(const file of readdirSync(migrations).filter(f=>/^\d{3}_/.test(f)&&Number(f.slice(0,3))<=36).sort()){
   prev.exec(readFileSync(join(migrations,file),'utf8'))
   prev.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(file.slice(0,3)),file)
  }
  prev.exec(`
    INSERT INTO rsi_context_selections VALUES('s','session',1,1,NULL,NULL,NULL,1,'digest','{}','ended',NULL,1);
    INSERT INTO rsi_wire_attempts VALUES('w','s',1,NULL,'p','m','digest',100,20,10,4096,'complete',NULL,1);
    INSERT INTO rsi_transport_proofs VALUES('w',1,printf('%064d',0),100,20,10,'armed',NULL,1);
  `)
 }finally{prev.close()}
 const {db}=open(h)
 expect(db.readTx(tx=>tx.prepare('SELECT measurement_scope,body_bytes,payload_sha FROM rsi_transport_proofs').get()))
  .toEqual({measurement_scope:'legacy',body_bytes:100,payload_sha:'0'.repeat(64)})
 expect(()=>db.writeTx(tx=>tx.exec("UPDATE rsi_transport_proofs SET measurement_scope='unknown'"))).toThrow(/CHECK/)
})
