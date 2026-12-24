import { isDeepStrictEqual } from 'node:util'
import { randomBytes,createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { OpsDatabase,type Sql } from './db.ts'
import { acquireStoreOwner, inspectAll, inspectDb, sqliteLock } from './inspect.ts'
import { readPendingReset } from './reset.ts'
import { archiveFiles, disjoint, fail, managedFiles, mkdir, plainAncestors, roots, same, stat, syncDir } from './archive-files.ts'
import {validateNativeReceiptsIn} from './native-discovery-receipt.ts'
import { localFenceMac,type Manifest,dependencies, readManifest, rejectUnsettled, revoke, type OfflineStoreGuard } from './backup.ts'
import {validateArtifactOrigins} from './artifact-origin.ts'
import {validateNativeMaterialClosure} from './material-archive.ts'

export function assertDispatchAllowed(db:OpsDatabase){
 if(db.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')
}
export function originalLookup(db:OpsDatabase,provider:string,key:string){
 const r=db.readTx(d=>d.prepare("SELECT provider_id,request_key,remote_job_id FROM ops_operations WHERE provider_id=? AND request_key=? AND effect_state IN ('prepared','dispatched','unknown')").get(provider,key))
 if(!r)throw new Error('original_operation_not_found')
 return {providerId:String(r.provider_id),requestKey:String(r.request_key),remoteJobId:r.remote_job_id===null?null:String(r.remote_job_id)}
}
const liveJobs = `o.effect_state IN ('prepared','dispatched','unknown')
 OR EXISTS (SELECT 1 FROM ops_waits w WHERE w.operation_id=o.operation_id AND w.closed_at IS NULL)
 OR EXISTS (SELECT 1 FROM physical_holds h WHERE h.holder_ref=o.operation_id AND h.released_at IS NULL)`
const count = (row: { n?: unknown } | undefined) => Number(row?.n ?? 0)
const digestShape = /^[0-9a-f]{64}$/u
const envKey = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u

/** One projection for preview and final locked approval. */
export function recoveryReviewIn(sql:Sql,env:NodeJS.ProcessEnv){
 const s = sql.prepare('SELECT recovery_generation, recovery_quarantine, quarantine_reason, last_backup_sha256 FROM runtime_state WHERE singleton=1').get()
 if (!s) return fail('backup_state_unavailable')
 const generation = Number(s.recovery_generation), quarantined = s.recovery_quarantine === 1
 const outstanding = {
   jobs: count(sql.prepare('SELECT COUNT(*) AS n FROM ops_operations o WHERE ' + liveJobs).get()),
   holds: count(sql.prepare('SELECT COUNT(*) AS n FROM physical_holds WHERE released_at IS NULL').get()),
   waits: count(sql.prepare('SELECT COUNT(*) AS n FROM ops_waits WHERE closed_at IS NULL').get()),
   publications: count(sql.prepare("SELECT COUNT(*) AS n FROM publications WHERE status IN ('unknown','dispatched')").get()),
 }
 const last = s.last_backup_sha256
 const base = { generation, quarantined, outstanding,
   lastArchiveFingerprint: typeof last === 'string' && digestShape.test(last) ? last : null }
 if (!quarantined) return { ...base, review: null }

 // Only owner-safe fields leave the server. Do not read secrets_ciphertext or any raw tool reply.
 const connectionRows = sql.prepare(`SELECT id,coalesce(display_name,name) AS name,revision,enabled,handshake_state,last_handshake_at,env_allowlist_json,config_json
   FROM mcp_connections ORDER BY id`).all()
 const names = new Set<string>()
 const connections = connectionRows.map(row => {
   try {
     const list: unknown = JSON.parse(String(row.env_allowlist_json))
     if (!Array.isArray(list) || list.some(k => typeof k !== 'string' || !envKey.test(k))) return fail('backup_review_environment_invalid')
     for (const k of list) names.add(k)
     const c = JSON.parse(String(row.config_json))
     const requiresCredentials = c.bearerRef === 'stored' || [c.target, c.jump].some(h => h?.auth === 'private_key' || h?.auth === 'password')
     return { name: String(row.name), enabled: row.enabled === 1, handshakeRecorded: row.handshake_state === 'healthy' && row.last_handshake_at !== null, requiresCredentials }
   } catch { return fail('backup_review_environment_invalid') }
 })
 const environment = [...names].sort().map(name => ({ name, present: typeof env[name] === 'string' && env[name]!.length > 0 && Object.hasOwn(env,name) }))
 const rows = sql.prepare(`SELECT o.operation_id,o.provider_id,o.request_key,o.remote_job_id,o.effect_state,o.updated_at,o.generation,
   CASE WHEN a.assistant_session_id IS NOT NULL THEN t.title END AS title,
   CASE WHEN a.assistant_session_id IS NOT NULL THEN t.id END AS task,
   a.assistant_session_id AS session,
   o.effect_state IN ('prepared','dispatched','unknown') AS unsettled
   FROM ops_operations o LEFT JOIN tasks t ON o.task_id=t.id
   LEFT JOIN assistant_task_owners owner ON owner.task_id=t.id
   LEFT JOIN (SELECT assistant_id,display_session_id AS assistant_session_id FROM assistant_display_bindings) a ON a.assistant_id=owner.assistant_id
   WHERE ` + liveJobs + ' ORDER BY o.operation_id').all()
 const jobs = rows.slice(0, 100).map(row => ({
   id: String(row.operation_id), provider: String(row.provider_id), title: row.title === null ? null : String(row.title),
   taskId: row.task === null ? null : String(row.task), sessionId: row.session === null ? null : String(row.session),
   remoteJobId: row.remote_job_id === null ? null : String(row.remote_job_id),
   state: row.effect_state as 'prepared'|'dispatched'|'completed'|'failed'|'unknown', unsettled: row.unsettled === 1,
 }))
 const holds = sql.prepare('SELECT hold_id,generation,holder_ref,physical_key FROM physical_holds WHERE released_at IS NULL ORDER BY hold_id').all()
 const waits = sql.prepare('SELECT wait_id,operation_id,version FROM ops_waits WHERE closed_at IS NULL ORDER BY wait_id').all()
 const publications = sql.prepare("SELECT id,status,updated_at FROM publications WHERE status IN ('unknown','dispatched') ORDER BY id").all()
 const digest = createHash('sha256').update(JSON.stringify({ generation, last, fence:s.quarantine_reason, rows, holds, waits, publications, connectionRows, environment })).digest('hex')
 return { ...base, review: { digest, jobs, connections, environment } }
}
/** Internal approval is built only after validating the authenticated
 * Settings request. There is deliberately no request-supplied home or fence. */
export interface RecoveryApproval {reviewDigest:string;reviewedJobs:true;reviewedEnvironment:true}
interface LocalFenceReceipt {
 kind:'in_place_exclusive_v1'; sourceGeneration:number; generation:number
 archiveDigest:string; sourceSeal:string; installedSeal:string
}
function fenceReceipt(home:string,file:string,archiveDigest:string,manifest:Manifest,current:OpsDatabase,generation:number):LocalFenceReceipt|null{
 const {sourceFence,...archive}=manifest
 const state=current.getRuntimeState()
 if(!sourceFence||sourceFence.version!==1||typeof sourceFence.authenticator!=='string'||!hex.test(sourceFence.authenticator)||
   state.recovery_quarantine!==0||state.last_backup_sha256!==archiveDigest||
   state.recovery_generation!==archive.generation||generation!==archive.generation+1)return null
 const sourceSeal=localFenceMac(home,join(home,'cluskit','ops.db'),'archive',archive)
 if(!sourceSeal||sourceSeal!==sourceFence.authenticator)return null
 const basis={kind:'in_place_exclusive_v1' as const,sourceGeneration:archive.generation,generation,archiveDigest,sourceSeal}
 const installedSeal=localFenceMac(home,file,'installed',basis)
 return installedSeal?{...basis,installedSeal}:null
}
interface ManualReviewFenceReceipt {
 kind:'manual_review_v1'; generation:number; archiveDigest:string; reason:'restored'|'fence_seal_mismatch'
}
type VerifiedFenceReceipt=LocalFenceReceipt|ManualReviewFenceReceipt
const hex=/^[a-f0-9]{64}$/u
function verifyFence(home:string,serialized:unknown,generation:number,digest:unknown):VerifiedFenceReceipt{
 const denied=()=>fail('recovery_source_fence_required')
 if(typeof serialized!=='string'||typeof digest!=='string'||!hex.test(digest))return denied()
 if(serialized==='restored'){
  return {kind:'manual_review_v1',generation,archiveDigest:digest,reason:'restored'}
 }
 let parsed:unknown
 try{parsed=JSON.parse(serialized)}catch{return denied()}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return denied()
 const receipt=parsed as Record<string,unknown>
 if(receipt.kind==='manual_review_v1'){
  if(receipt.generation!==generation||receipt.archiveDigest!==digest||
    (receipt.reason!=='restored'&&receipt.reason!=='fence_seal_mismatch'))return denied()
  return {kind:'manual_review_v1',generation,archiveDigest:digest,reason:receipt.reason}
 }
 if(receipt.kind!=='in_place_exclusive_v1'||receipt.generation!==generation||receipt.sourceGeneration!==generation-1||
   receipt.archiveDigest!==digest||typeof receipt.sourceSeal!=='string'||!hex.test(receipt.sourceSeal)||typeof receipt.installedSeal!=='string'||!hex.test(receipt.installedSeal))return denied()
 const {installedSeal,...basis}={
  kind:'in_place_exclusive_v1' as const,
  sourceGeneration:receipt.sourceGeneration,
  generation:receipt.generation,
  archiveDigest:receipt.archiveDigest,
  sourceSeal:receipt.sourceSeal,
  installedSeal:receipt.installedSeal,
 }
 if(installedSeal!==localFenceMac(home,join(home,'cluskit','ops.db'),'installed',basis)){
  return {kind:'manual_review_v1',generation,archiveDigest:digest,reason:'fence_seal_mismatch'}
 }
 return {...basis,installedSeal}
}
export function releaseQuarantine(db:OpsDatabase,expectedGeneration:number,note:string,approval?:RecoveryApproval,home?:string,env:NodeJS.ProcessEnv=process.env){
 if(!note.trim())fail('review note required')
 return db.writeTx(d=>{
  const state=d.prepare('SELECT recovery_generation,recovery_quarantine,quarantine_reason,last_backup_sha256 FROM runtime_state WHERE singleton=1').get()!
  if(state.recovery_generation!==expectedGeneration)fail('stale_recovery_generation')
  if(!approval||approval.reviewedEnvironment!==true||approval.reviewedJobs!==true||typeof approval.reviewDigest!=='string'||!hex.test(approval.reviewDigest)||!home)return fail('backup_review_required')
  const review=note.trim()+'\n核对记录 SHA-256: '+approval.reviewDigest
  // Lost ACK: the identical owner request can only read the existing receipt.
  if(state.recovery_quarantine!==1){
   let prior
   try{prior=JSON.parse(String(state.quarantine_reason))}catch{return fail('stale_recovery_generation')}
   if(prior?.generation!==expectedGeneration||prior.reviewDigest!==approval.reviewDigest||prior.review!==review||!Number.isSafeInteger(prior.releasedAt)||prior.releasedAt<1)return fail('stale_recovery_generation')
   verifyFence(home,JSON.stringify(prior.fence),expectedGeneration,prior.fence?.archiveDigest)
   return {generation:expectedGeneration,releasedAt:Number(prior.releasedAt),review}
  }
  // Recompute the entire reviewed projection under this BEGIN IMMEDIATE, not
  // under an earlier UI transaction; the split daemon can commit in between.
  const current=recoveryReviewIn(d,env)
  if(current.review?.digest!==approval.reviewDigest)return fail('stale_recovery_review')
  const fence=verifyFence(home,state.quarantine_reason,expectedGeneration,state.last_backup_sha256)
  const record={generation:expectedGeneration,releasedAt:Date.now(),review}
  const receipt={...record,reviewDigest:approval.reviewDigest,fence}
  const changed=d.prepare(`UPDATE runtime_state SET recovery_quarantine=0,quarantine_reason=?,updated_at=?
    WHERE singleton=1 AND recovery_quarantine=1 AND recovery_generation=? AND last_backup_sha256=? AND quarantine_reason=?`)
    .run(JSON.stringify(receipt),record.releasedAt,expectedGeneration,fence.archiveDigest,String(state.quarantine_reason))
  if(changed.changes!==1)return fail('stale_recovery_review')
  return record
 })
}
// Settled publications outlive their transient claim/Wait and the Task that
// produced them. Restore may add history, but never erase or rewrite the live
// publication, its approved artifact, original request keys or acceptance proof.
// Compare one artifact at a time; serializing a 10 MiB BLOB to JSON is unbounded.
function protectPublishedOutputs(target:OpsDatabase,candidate:OpsDatabase,targetVersion:number){
 const applied="SELECT id FROM publications WHERE status='applied'"
 const names=new Set<string>()
 target.readTx(live=>candidate.readTx(saved=>{
  const retained=(table:string,where:string,...keys:string[])=>{
   const find=saved.prepare('SELECT * FROM '+table+' WHERE '+keys.map(key=>key+'=?').join(' AND '))
   for(const row of live.prepare('SELECT * FROM '+table+' WHERE '+where).all()){
    const archived=find.get(...keys.map(k=>row[k]!))
    if(!isDeepStrictEqual(row,archived))fail('target has unrepresented live evidence: '+table)
    if(table==='publications')names.add(String(row.target_rel_path).normalize('NFC').toLocaleLowerCase('en-US').replace(/^outputs\//u,''))
   }
  }
  // A local external review may concern a report with no publication or
  // live Run. Never roll back a decision to its unconfirmed preview.
  if(targetVersion>=21)retained('action_owner_receipts',"kind GLOB 'external_review_*_v1'",'request_key')
  // A reviewed source is durable before preview/confirmation. A pre-stage
  // archive cannot discard it just because no output has been written yet.
  if(targetVersion>=34){
   retained('artifact_origins','1=1','artifact_id')
   retained('rsi_workspace_requests','request_key IN (SELECT stage_key FROM artifact_origins)','request_key')
  }
  retained('publications',"status='applied'",'id')
  if(!names.size||targetVersion<6)return
  const bound='publication_id IN ('+applied+')'
  const artifacts='SELECT artifact_id FROM rsi_publication_bindings WHERE '+bound
  const accepted='SELECT acceptance_id FROM rsi_acceptance_outputs WHERE '+bound
  const operation="operation_id IN (SELECT 'publication:'||id FROM publications WHERE status='applied')"
  retained('ops_operations',operation,'operation_id')
  retained('ops_waits',operation,'wait_id')
  retained('rsi_publication_bindings',bound,'publication_id')
  retained('rsi_acceptance_outputs',bound,'acceptance_id','publication_id')
  retained('task_acceptances','id IN ('+accepted+')','id')
  retained('rsi_workspace_requests',"action='artifact' AND object_id IN ("+artifacts+") OR action='preview' AND object_id IN ("+applied+") OR action='accept' AND object_id IN ("+accepted+")",'request_key')
  const original=live.prepare('SELECT * FROM artifacts WHERE artifact_id=?'),copy=saved.prepare('SELECT * FROM artifacts WHERE artifact_id=?')
  for(const {artifact_id:id} of live.prepare(artifacts).all()){
   if(!isDeepStrictEqual(original.get(id!),copy.get(id!)))fail('target has unrepresented live evidence: artifacts')
  }
 }))
 return names
}
function protectLiveEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion=target.schemaVersion()){
 rejectUnsettled(target)
 const live="SELECT operation_id FROM ops_operations WHERE effect_state IN ('prepared','dispatched','unknown') OR operation_id IN (SELECT holder_ref FROM physical_holds WHERE released_at IS NULL) OR operation_id IN (SELECT operation_id FROM ops_waits WHERE closed_at IS NULL)"
 const records:[string,string,string][]=[
  ['ops_operations','operation_id',"operation_id IN ("+live+")"],
  ['physical_holds','hold_id','released_at IS NULL'],['ops_waits','wait_id','closed_at IS NULL'],
  ['discovery_scan_leases','lease_id','settled_at IS NULL']
 ]
 if(targetVersion>=39)records.push(
  ['rsi_replay_editions','edition_id','basis IS NOT NULL'],
  ['rsi_replay_arms','attempt_id','1'],
  ['skill_evaluation_runs','eval_run_id','1']
 )
 if(targetVersion>=36){
  target.readTx(validateNativeReceiptsIn)
  records.push(['discovery_native_receipts','lease_id','1'])
 }
 if(target.schemaVersion()>=4)records.push(
  ['ops_operation_bindings','operation_id','operation_id IN ('+live+')'],
  ['ops_hold_members','hold_id','operation_id IN ('+live+')'],
  ['ops_recovery_lookups','attempt_id','operation_id IN ('+live+')'],
  ['ops_effect_receipts','receipt_id','operation_id IN ('+live+')'],
  ['ops_outbox','id','settled_at IS NULL']
 )
 for(const [table,key,where] of records){
  const rows=target.readTx(d=>d.prepare('SELECT * FROM '+table+' WHERE '+where).all())
  candidate.readTx(d=>{const find=d.prepare('SELECT * FROM '+table+' WHERE '+key+'=?')
   for(const row of rows){
    const restored=find.get(row[key]!)
    // Old stores do not have the additive lease metadata. Compare every field
    // the live instance actually knows without rejecting a legitimate upgrade.
    const unchanged=restored&&Object.fromEntries(Object.keys(row).map(k=>[k,restored[k]]))
    same(row,unchanged,'target has unrepresented live evidence: '+table)
   }
  })
 }
 const serving=protectServingEvidence(target,candidate,archiveVersion,targetVersion)
 const health=protectHealthEvidence(target,candidate,archiveVersion,targetVersion)
 const delivery=protectScopedDeliveryEvidence(target,candidate,archiveVersion,targetVersion)
 const identity=protectIdentityEvidence(target,candidate,archiveVersion,targetVersion)
 const configuration=protectConfigurationEvidence(target,candidate,archiveVersion,targetVersion)
 return protectCognitiveEvidence(target,candidate,archiveVersion)||identity||delivery||health||serving||configuration
}
function protectConfigurationEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion:number){
 const domainTables=['configuration_plans','configuration_steps','configuration_action_steps','configuration_action_previews','configuration_action_review_origins']
 const tables=['configuration_baselines','configuration_assessments','configuration_change_reads','configuration_postchecks','action_owner_receipts',...domainTables]
 const rows=(db:OpsDatabase,version:number,table:string)=>version<(domainTables.includes(table)?29:table==='configuration_postchecks'?28:table==='configuration_change_reads'?27:26)?[]:
  db.readTx(d=>d.prepare('SELECT * FROM '+table+(table==='action_owner_receipts'?" WHERE kind IN ('configuration_draft_v1','configuration_admission_v1','configuration_admission_withdrawal_v1')":'')).all().sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))
 let retained=false
 for(const table of tables){
  const expected=rows(target,targetVersion,table),restored=rows(candidate,archiveVersion,table)
  if(expected.length)same(expected,restored,'target has unrepresented live evidence: '+table)
  retained=retained||expected.length>0||restored.length>0
 }
 if(targetVersion>=29&&rows(target,targetVersion,'configuration_plans').length){
  const revisionEvidence=(db:OpsDatabase)=>db.readTx(d=>d.prepare("SELECT * FROM pod_delivery_invalidations WHERE invalidation_id GLOB 'configuration-action:*' ORDER BY invalidation_id").all())
  same(revisionEvidence(target),revisionEvidence(candidate),'target has unrepresented live evidence: configuration Ledger revision')
  const shared=['action_plans','action_plan_versions','action_plan_steps','action_step_executions','action_owner_commands',
   'action_reviews','action_review_confirmations','action_review_decisions','action_proposals','work_mandates','action_mandates',
   'action_operation_links','ops_operations','ops_waits','ops_effect_receipts','physical_holds','action_reservations','action_reservation_members',
   'action_hold_usages','action_hold_usage_settlements','action_reservation_releases','tasks','task_revisions']
  for(const table of shared)same(rows(target,targetVersion,table),rows(candidate,archiveVersion,table),'target has unrepresented live evidence: '+table)
 }
 return retained
}
function protectServingEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion:number){
 const present=(db:OpsDatabase,v:number)=>v>=25&&db.readTx(d=>Boolean(d.prepare('SELECT 1 FROM serving_plans LIMIT 1').get()))
 if(!present(target,targetVersion)&&!present(candidate,archiveVersion))return false
 if(archiveVersion<25)fail('target has unrepresented live evidence: serving requires archive schema 25')
 const tables=['serving_nhc_attempts','serving_plans','serving_steps','serving_observations','serving_verifications','serving_owner_receipts','serving_action_adoptions','serving_action_steps','serving_action_previews','serving_action_review_origins','ops_assets','asset_topology_relations','asset_drift_events','discovery_identity_aliases','discovery_observations','benchmark_runs','benchmark_run_bindings','benchmark_steps','benchmark_results','benchmark_result_sources','benchmark_plan_cells','benchmark_coverage_baselines','benchmark_profiles','action_bindings','action_binding_heads','action_plans','action_plan_versions','action_plan_steps','action_step_executions','action_owner_commands','action_owner_receipts','work_mandates','action_proposals','action_mandates','action_operation_links','action_reservations','action_reservation_members','action_reservation_releases','action_hold_usages','action_hold_usage_settlements','ops_operations','ops_operation_bindings','ops_effect_receipts','ops_waits','physical_holds','pod_deliveries','pod_acceptance_bases','nhc_checks','nhc_evidences','nhc_evidence_bindings','tasks','task_revisions','assistant_task_owners']
 for(const table of tables){
  const read=(db:OpsDatabase)=>db.readTx(d=>d.prepare('SELECT * FROM '+table).all().map(row=>table==='action_plans'&&!Object.hasOwn(row,'configuration_plan_id')?{...row,configuration_plan_id:null}:row)
   .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))
  same(read(target),read(candidate),'target has unrepresented live evidence: '+table)
 }
 return true
}
function protectHealthEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion:number){
 const repair=(db:OpsDatabase,v:number)=>v>=35&&db.readTx(d=>!!d.prepare('SELECT 1 FROM incident_repair_requests LIMIT 1').get())
 const hasRepairs=repair(target,targetVersion)||repair(candidate,archiveVersion)
 if(hasRepairs&&archiveVersion<35)fail('target has unrepresented live evidence: manual repair needs archive schema 35')
 const open=(db:OpsDatabase,v:number)=>v>=24&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM health_rules WHERE enabled=1) OR EXISTS(SELECT 1 FROM health_episodes WHERE state='active')
  OR EXISTS(SELECT 1 FROM health_occurrences WHERE processed_at IS NULL)`).get()))
 if(!hasRepairs&&!open(target,targetVersion)&&!open(candidate,archiveVersion))return false
 if(archiveVersion<24)fail('target has unrepresented live evidence: health requires archive schema 24')
 const tables=['health_rules','health_rule_actions','health_occurrences','health_states','health_episodes','nhc_checks','nhc_evidences','nhc_evidence_bindings',
  'ops_assets','asset_topology_relations','asset_drift_events','discovery_identity_aliases','discovery_observations',
  'tasks','task_revisions','control_records','assistant_task_owners','incidents','incident_qualification','incident_steps','incident_commands']
 if(hasRepairs)tables.push('incident_repair_requests','incident_repair_claims','incident_repair_samples','incident_manual_waits',
   'incident_repair_reports','incident_repair_releases','incident_rechecks','physical_holds','ops_operations','ops_waits','ops_effect_receipts')
 for(const table of tables){const read=(db:OpsDatabase)=>db.readTx(d=>d.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)?
  d.prepare('SELECT * FROM '+table).all().sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):[])
  same(read(target),read(candidate),'target has unrepresented live evidence: '+table)}
 return true
}
function protectScopedDeliveryEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion:number){
 const scoped=(db:OpsDatabase,version:number)=>version>=23&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM pod_deliveries WHERE scope_kind='node') OR
  EXISTS(SELECT 1 FROM pod_delivery_actions WHERE json_type(receipt_json,'$.scopeKind')='text')`).get()))
 if(!scoped(target,targetVersion)&&!scoped(candidate,archiveVersion))return false
 if(archiveVersion<23)fail('target has unrepresented live evidence: scoped delivery requires archive schema 23')
 // Accepted asset delivery still has unresolved service responsibility. Retain
 // both the signing and its exact identity, benchmark original and task basis.
 const tables=['pod_deliveries','pod_acceptance_bases','pod_delivery_actions','pod_delivery_invalidations',
  'ops_assets','asset_topology_relations','asset_drift_events','discovery_identity_aliases','discovery_observations',
  'tasks','task_revisions','task_acceptances','control_records','benchmark_runs','benchmark_run_bindings','benchmark_steps',
  'benchmark_plan_cells','benchmark_coverage_baselines','benchmark_results','benchmark_result_sources','benchmark_profiles',
  'ops_operations','ops_operation_bindings','ops_effect_receipts']
 for(const table of tables){
  const read=(db:OpsDatabase)=>db.readTx(d=>d.prepare('SELECT * FROM '+table).all().sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))
  same(read(target),read(candidate),'target has unrepresented live evidence: '+table)
 }
 return true
}
function protectIdentityEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number,targetVersion:number){
 if(targetVersion<20||!target.readTx(d=>d.prepare('SELECT 1 FROM logical_assistants LIMIT 1').get()))return false
 if(archiveVersion<20)fail('target has unrepresented live evidence: identity requires archive schema 20')
 const tables=['logical_assistants','assistant_display_bindings','assistant_session_members','assistant_binding_receipts','mcp_session_authority','mcp_retired_assistants']
 for(const table of tables){const rows=(db:OpsDatabase)=>db.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());same(rows(target),rows(candidate),'target has unrepresented live evidence: '+table)}
 return false
}
/** Conservatively retain the complete local cognition ledger while any of its
 * obligations are open. Do not let migration of an old archive manufacture
 * empty new tables that appear to represent the current live instance. */
function protectCognitiveEvidence(target:OpsDatabase,candidate:OpsDatabase,archiveVersion:number){
 const version=target.schemaVersion()
 if(version<13)return false
 const facts=(db:OpsDatabase,knownVersion:number)=>{
 const inbox=knownVersion>=13&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM assistant_inputs WHERE state IN ('pending_route','assigned')) OR
  EXISTS(SELECT 1 FROM assistant_route_batches WHERE state<>'committed') OR
  EXISTS(SELECT 1 FROM assistant_projection_outbox WHERE projected_at IS NULL)`).get()))
 const runtime=knownVersion>=14&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.status NOT IN ('completed','cancelled')) OR
  EXISTS(SELECT 1 FROM run_assignments WHERE state<>'ended') OR
  EXISTS(SELECT 1 FROM run_wait_groups WHERE closed_at IS NULL) OR
  EXISTS(SELECT 1 FROM run_questions WHERE state='pending') OR
  EXISTS(SELECT 1 FROM run_results WHERE applied_at IS NULL) OR
  EXISTS(SELECT 1 FROM run_model_charges WHERE state IN ('reserved','unknown'))`).get()))
 const router=knownVersion>=16&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM router_epoch_batches eb JOIN assistant_route_batches b ON b.batch_id=eb.batch_id WHERE eb.state IN ('pending','delivered','included','result_stored','unknown') AND b.state<>'committed') OR
  EXISTS(SELECT 1 FROM router_model_charges WHERE state IN ('reserved','unknown')) OR
  EXISTS(SELECT 1 FROM router_indeterminate_batches WHERE resolved_at IS NULL) OR
  EXISTS(SELECT 1 FROM router_owner_actions WHERE kind='cognition_command_v1' AND json_extract(result_json,'$.state')='queued') OR
  EXISTS(SELECT 1 FROM router_deferred_inputs f JOIN assistant_inputs i ON i.input_id=f.input_id WHERE f.released_at IS NULL AND i.state='pending_route')`).get()))
 const materialPending=knownVersion>=13&&db.readTx(d=>Boolean(d.prepare("SELECT 1 FROM rsi_workspace_requests WHERE action='material' AND state='prepared' LIMIT 1").get()))
 const nativePending=knownVersion>=17&&db.readTx(d=>Boolean(d.prepare("SELECT 1 FROM rsi_material_batches WHERE state='prepared' LIMIT 1").get()))
 const nativeRecords=knownVersion>=17&&db.readTx(d=>Boolean(d.prepare('SELECT 1 WHERE EXISTS(SELECT 1 FROM rsi_material_sources) OR EXISTS(SELECT 1 FROM rsi_material_batches)').get()))
 const sources=knownVersion>=18&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM source_ports WHERE enabled=1) OR
  EXISTS(SELECT 1 FROM source_subscriptions WHERE enabled=1) OR
  EXISTS(SELECT 1 FROM source_deliveries WHERE state IN ('queued','delivered'))`).get()))
 const schedules=knownVersion>=32&&db.readTx(d=>Boolean(d.prepare('SELECT 1 FROM assistant_schedule_versions LIMIT 1').get()))
 const sourceRecords=knownVersion>=18&&db.readTx(d=>Boolean(d.prepare(`SELECT 1 WHERE
  EXISTS(SELECT 1 FROM source_ports) OR EXISTS(SELECT 1 FROM source_events) OR
  EXISTS(SELECT 1 FROM source_owner_actions) OR EXISTS(SELECT 1 FROM assistant_input_owner_actions)`).get()))
 const workerRecords=knownVersion>=19&&db.readTx(d=>Boolean(d.prepare('SELECT 1 WHERE EXISTS(SELECT 1 FROM run_input_snapshots) OR EXISTS(SELECT 1 FROM run_worker_input_actions)').get()))
 const domainRecords=knownVersion>=22&&db.readTx(d=>Boolean(d.prepare("SELECT 1 WHERE EXISTS(SELECT 1 FROM action_owner_commands) OR EXISTS(SELECT 1 FROM action_owner_receipts WHERE kind='benchmark_draft')").get()))
 const actionRecords=knownVersion>=21&&db.readTx(d=>Boolean(d.prepare("SELECT 1 WHERE EXISTS(SELECT 1 FROM work_mandates) OR EXISTS(SELECT 1 FROM action_bindings) OR EXISTS(SELECT 1 FROM action_plans)").get()))
 const actionAuthority=knownVersion>=21&&db.readTx(d=>Boolean(d.prepare("SELECT 1 WHERE EXISTS(SELECT 1 FROM work_mandates WHERE json_array_length(scope_json,'$.objectRefs')>0 OR json_array_length(scope_json,'$.actionKinds')>0) OR EXISTS(SELECT 1 FROM action_bindings) OR EXISTS(SELECT 1 FROM action_plans)").get()))
 const taskFlows=knownVersion>=47&&db.readTx(d=>Boolean(d.prepare("SELECT 1 FROM task_flows WHERE status IN ('running','waiting_user','paused','blocked_upstream') LIMIT 1").get()))
 return {inbox,runtime,router,materialPending,nativePending,nativeRecords,sources,schedules,sourceRecords,workerRecords,actionRecords,actionAuthority,domainRecords,taskFlows,
  pending:inbox||runtime||router||materialPending||nativePending||sources||schedules||actionAuthority||domainRecords||taskFlows}
 }
 const live=facts(target,version),archived=facts(candidate,archiveVersion)
 // An old active archive may not resurrect an ownership or Run that the live
 // instance has already closed. Evaluate its original schema, before treating
 // empty tables created by migration as historical evidence.
 if(!live.pending&&!archived.pending){
  // A late observed input is already handled/readonly. Closing the last port
  // must not let restore rewind its covered cursor, bad records or originals.
  // No open work: do not pin empty configurations or unrelated native files.
  if(live.sourceRecords||archived.sourceRecords){
   compare('source_events')
   compare('source_quarantine')
   compare('source_ingest_batches','next_cursor>expected_cursor')
   compare('source_ports','cursor>0')
   // Identical cursors and records do not identify the owner's request.
   compare('source_owner_actions',"json_extract(receipt_json,'$.sourceId') IN (SELECT source_id FROM source_ports WHERE cursor>0)")
   compare('source_input_origins')
   compare('source_deliveries')
  }
  return false
 }
 const required=live.taskFlows?47:live.schedules?32:live.domainRecords?22:live.actionRecords?21:live.workerRecords?19:live.sourceRecords?18:live.nativeRecords?17:live.router?16:live.runtime?14:13
 if(archiveVersion<required)fail('target has unrepresented live evidence: cognition requires archive schema '+required)
 const ledgerVersion=Math.max(version,archiveVersion)
 const tables=['assistant_sources','assistant_threads','assistant_triggers','assistant_input_conflicts','assistant_inputs',
  'assistant_input_ownership','assistant_route_batches','assistant_route_batch_inputs','assistant_decisions','assistant_projection_outbox']
 if(ledgerVersion>=14)tables.push('runtime_limits','task_runs','run_assignments','run_inputs','run_deliveries','run_results','run_checkpoints',
  'run_wait_groups','run_wait_members','run_wait_receipts','run_questions','run_dependencies','run_model_charges','run_owner_actions')
 if(ledgerVersion>=15)tables.push('assistant_intents','assistant_intent_decisions','assistant_decision_proposals')
 if(ledgerVersion>=16)tables.push('router_epochs','router_epoch_batches','router_checkpoints','router_carriers','router_model_charges',
  'router_owner_actions','router_deferred_inputs','router_indeterminate_batches','router_proposals','router_query_snapshots')
 if(ledgerVersion>=16)tables.push('router_snapshot_carriers')
 if(ledgerVersion>=17)tables.push('rsi_material_sources','rsi_material_batches')
 if(ledgerVersion>=18)tables.push('source_ports','source_events','source_input_origins','source_subscriptions','source_deliveries',
  'source_quarantine','source_ingest_batches','source_owner_actions','assistant_input_owner_actions')
 if(ledgerVersion>=32)tables.push('assistant_schedule_versions','assistant_schedule_heads','assistant_schedule_occurrences')
 if(ledgerVersion>=19)tables.push('run_input_snapshots','run_worker_input_actions')
 if(ledgerVersion>=20&&archiveVersion>=20)tables.push('assistant_projection_deliveries','assistant_active_routers',...['task','material','input','source','projection','router'].map(kind=>'assistant_'+kind+'_owners'))
 if(ledgerVersion>=21)tables.push('work_mandates','work_mandate_revocations','action_bindings','action_binding_heads','action_facts','action_reviews','action_proposals','action_plans','action_plan_versions','action_step_executions','action_plan_steps','action_previews','action_review_confirmations','action_review_decisions','action_approval_withdrawals','action_mandates','action_wait_chains','action_operation_links','action_transport_attempts','action_reservations','action_reservation_members','action_hold_usages','action_hold_usage_settlements','action_reservation_releases','action_observations','action_observation_conflicts','action_owner_receipts','action_review_lineage','action_cancel_confirmations','action_cancel_commands')
 if(ledgerVersion>=22)tables.push('benchmark_plan_previews','action_owner_commands','benchmark_action_adoptions','benchmark_action_steps','benchmark_action_previews','benchmark_action_review_origins')
 if(ledgerVersion>=43)tables.push('assistant_chat_jobs')
 if(ledgerVersion>=47)tables.push('task_flows','task_flow_nodes','task_flow_edges')
 // Compare complete ledger tables in both directions: extra rows in an archive
 // must not resurrect an input, old result or charge either. Supporting rows
 // below retain all referenced task contracts, materials and wire evidence.
 function compare(table:string,where='1'){
  const read=(db:OpsDatabase)=>db.readTx(d=>d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)?d.prepare('SELECT * FROM '+table+' WHERE '+where).all():[])
  const expected=read(target),restored=read(candidate),keys=expected[0]?Object.keys(expected[0]):undefined
  // A candidate is migrated before comparison. Additive nullable fields must
  // not make an unchanged pre-intent input look different, while meaningful
  // new identity fields cannot be silently projected out.
  if(table==='assistant_inputs'&&version<15)for(const row of restored){
   if(row.parent_input_id!==null||row.fragment_content!==null||row.fragment_material_ids_json!==null)fail('target has unrepresented live evidence: '+table)
  }
  if(table==='run_inputs'&&version<18)for(const row of restored){
   if(row.input_mode!=='own')fail('target has unrepresented live evidence: '+table)
  }
  if(table==='runtime_limits'&&version<56)for(const row of restored){
   if(row.worker_session_reuse_sec!==1800)fail('target has unrepresented live evidence: '+table)
  }
  const effectiveKeys=table==='runtime_limits'&&version<56&&keys?keys.filter(key=>key!=='worker_session_reuse_sec'&&key!=='model_slots'&&key!=='max_resident'):keys
  const ordered=(rows:typeof expected)=>rows.map(row=>effectiveKeys?Object.fromEntries(effectiveKeys.map(key=>[key,row[key]])):row).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
  same(ordered(expected),ordered(restored),'target has unrepresented live evidence: '+table)
 }
 if(ledgerVersion>=22&&(live.domainRecords||archived.domainRecords))tables.push('benchmark_runs','benchmark_run_bindings','benchmark_steps','benchmark_plan_cells','benchmark_coverage_baselines','benchmark_commands','benchmark_results','benchmark_result_sources','benchmark_profiles','benchmark_profile_default')
 if(ledgerVersion>=21&&(live.actionAuthority||archived.actionAuthority))tables.push('ops_operations','ops_operation_bindings','ops_waits','ops_outbox','ops_recovery_lookups','ops_effect_receipts','physical_holds')
 for(const table of tables)compare(table)
 const tasks=`SELECT task_id FROM assistant_threads WHERE task_id IS NOT NULL
  UNION SELECT task_id FROM assistant_input_ownership
  UNION SELECT task_id FROM assistant_inputs WHERE task_id IS NOT NULL${version>=18?' UNION SELECT task_id FROM source_subscriptions UNION SELECT task_id FROM source_deliveries':''}${version>=14?
  ' UNION SELECT task_id FROM task_runs UNION SELECT depends_on_task_id FROM run_dependencies':''}${version>=21?' UNION SELECT task_id FROM work_mandates UNION SELECT task_id FROM action_plans':''}${version>=22?" UNION SELECT json_extract(result_json,'$.taskId') FROM action_owner_receipts WHERE kind='benchmark_draft'":''}${version>=47?' UNION SELECT task_id FROM task_flow_nodes WHERE task_id IS NOT NULL':''}${version>=16?`
  UNION SELECT json_extract(ref.value,'$.taskId') FROM router_query_snapshots s,json_each(s.refs_json) ref WHERE json_type(ref.value,'$.taskId')='text'
  UNION SELECT json_extract(ref.value,'$.id') FROM router_query_snapshots s,json_each(s.refs_json) ref WHERE json_extract(ref.value,'$.kind')='task'`:''}`
 for(const table of ['tasks','task_revisions','task_acceptances','control_records'])compare(table,(table==='tasks'?'id':'task_id')+' IN ('+tasks+')')
 compare('mcp_session_authority')
 if(version>=14){
  compare('model_routing_policies')
  const cognitiveSessions=version>=16?' OR session_id IN (SELECT execution_session_id FROM router_epochs)':''
  compare('rsi_context_selections','task_id IN ('+tasks+')'+cognitiveSessions)
  const selections='SELECT selection_id FROM rsi_context_selections WHERE task_id IN ('+tasks+')'+cognitiveSessions
  compare('rsi_wire_attempts','selection_id IN ('+selections+')')
  compare('context_manifests','task_id IN ('+tasks+')'+cognitiveSessions)
  compare('rsi_transport_proofs','attempt_id IN (SELECT attempt_id FROM rsi_wire_attempts WHERE selection_id IN ('+selections+'))')
 }
 compare('rsi_workspace_requests',"action='material'")
 const nativeSessions=version>=17?' UNION SELECT session_id FROM rsi_material_batches UNION SELECT m.session_id FROM materials m JOIN rsi_material_sources s ON s.material_id=m.material_id':''
 compare('materials','session_id IN (SELECT session_id FROM assistant_sources UNION SELECT session_id FROM tasks WHERE id IN ('+tasks+')'+nativeSessions+") OR material_id IN (SELECT object_id FROM rsi_workspace_requests WHERE action='material')")
 return true
}
const files=[...roots,'cluskit/ops.db','cluskit/instance.key'] as const
const legacyFiles=['sessions','uploads','workspace','attachments/v1','cluskit/ops.db','cluskit/instance.key'] as const
interface Intent {name:string;existed:boolean;install:boolean}
const journalName='restore-installing'
// Installation is multi-root. The durable intent and retained originals, not multiple
// renames pretending to be atomic, make the transition recoverable under the owner lock.
function rollback(home:string){
 const marker=join(home,'cluskit',journalName)
 if(!stat(marker))return
 if(!lstatSync(marker).isDirectory())fail('unsafe restore marker')
 const recipe=join(marker,'intent.json')
 // No destination changes precede the durable recipe.
 if(!stat(recipe)){if(readdirSync(marker).length)fail('corrupt restore marker');rmSync(marker,{recursive:true});return}
 const journal=JSON.parse(readFileSync(recipe,'utf8')) as {intents:Intent[];stageName:string;dev:string;ino:string}
 const {intents,stageName,dev,ino}=journal
 if(typeof stageName!=='string'||!/^\.restore-stage-[a-zA-Z0-9]{6}$/.test(stageName))fail('unsafe restore journal stage')
 const abandoned=join(home,stageName),s=lstatSync(abandoned,{bigint:true,throwIfNoEntry:false})
 if(s&&(!s.isDirectory()||String(s.dev)!==dev||String(s.ino)!==ino||s.uid!==BigInt(process.getuid!())||(s.mode&0o077n)!==0n))fail('restore stage identity changed')
 if(!Array.isArray(intents)||![files,legacyFiles].some(plan=>intents.length===plan.length&&intents.every((i,n)=>i?.name===plan[n]&&typeof i.existed==='boolean'&&typeof i.install==='boolean')))fail('corrupt restore journal')
 for(let n=intents.length-1;n>=0;n--){
  const i=intents[n]!,p=join(home,i.name),old=join(marker,'old-'+n)
  plainAncestors(home,i.name)
  if(stat(old)){if(stat(p))rmSync(p,{recursive:true});renameSync(old,p);syncDir(dirname(p))}
  else if(!i.existed&&i.install&&stat(p)){rmSync(p,{recursive:true});syncDir(dirname(p))}
 }
 if(s)rmSync(abandoned,{recursive:true});rmSync(marker,{recursive:true});syncDir(dirname(marker))
}
function install(home:string,stage:string,fresh:boolean){
 const marker=join(home,'cluskit',journalName);mkdirSync(marker,{mode:0o700})
 try{
  const intents=files.map(name=>{
   plainAncestors(home,name)
   const present=stat(join(home,name))
   if(present&&present.isSymbolicLink())fail('refusing to replace linked target')
   return {name,existed:Boolean(present),install:name==='cluskit/instance.key'?fresh:Boolean(stat(join(stage,name)))}
  })
  // Commit the intent atomically; an interrupted write cannot become a half-parsed journal.
  const tempRecipe=join(stage,'install-intent.json')
  const st=lstatSync(stage,{bigint:true})
  writeFileSync(tempRecipe,JSON.stringify({intents,stageName:basename(stage),dev:String(st.dev),ino:String(st.ino)}),{flag:'wx',mode:0o600,flush:true})
  renameSync(tempRecipe,join(marker,'intent.json'));syncDir(marker);syncDir(dirname(marker))
  for(const [n,i] of intents.entries()){
   if(i.name==='cluskit/instance.key'&&!fresh)continue
   const p=join(home,i.name)
   if(!i.existed&&!i.install)continue
   mkdir(dirname(p))
   if(i.existed){renameSync(p,join(marker,'old-'+n));syncDir(marker);syncDir(dirname(p))}
   if(i.install){renameSync(join(stage,i.name),p);syncDir(dirname(p))}
  }
  const done=join(stage,'committed-previous');renameSync(marker,done);syncDir(dirname(marker))
 }catch(e){try{rollback(home)}catch(undo){throw new AggregateError([e,undo],'restore failed; offline recovery required')}throw e}
}
/** Offline only; no plugin worker or network client starts while replacing the wrapped roots. */
export function restore(homePath:string,from:string,scheduled?:{guard:OfflineStoreGuard;manifestDigest:string}){
 const home=resolve(homePath), path=resolve(from)
 // A scheduled restore belongs only to the exact previously reviewed instance.
 // Hold the SAME owner lock from the guard through install; no lock release/reacquire.
 const locked=scheduled?acquireStoreOwner(home):undefined
 try {
  if(scheduled){
   const current=inspectAll(home)
   if(current.fresh)fail('backup_instance_changed')
   const db=new OpsDatabase(current.file,false)
   try{rejectUnsettled(db);scheduled.guard(db)}finally{db.close()}
  }
  return restoreArchive(home,path,locked,scheduled?.manifestDigest)
 }finally{locked?.close()}
}
function restoreArchive(home:string,path:string,locked?:ReturnType<typeof acquireStoreOwner>,manifestDigest?:string){
 // Validate the entire archive before creating a target or acquiring a state-changing handle.
 const {manifest,digest}=readManifest(path)
 if(manifestDigest!==undefined&&manifestDigest!==digest)fail('backup_archive_changed')
 const initial=archiveFiles(path)
 same(manifest.files,initial.entries,'manifest closure/hash mismatch')
 disjoint(home,path,true)
 if(!stat(home))mkdir(home)
 const stage=mkdtempSync(join(home,'.restore-stage-'))
 try{
  const copied=archiveFiles(path,stage);same(initial,copied,'archive changed during restore')
  same(manifest.files,archiveFiles(stage).entries,'copied archive differs')
  same(digest,readManifest(path).digest,'manifest changed during restore')
  const file=join(stage,'cluskit','ops.db'),archiveVersion=inspectDb(file)
  const candidate=new OpsDatabase(file,false,true)
  let owner:ReturnType<typeof acquireStoreOwner>|undefined, runtime:ReturnType<typeof sqliteLock>|undefined
  let closed=false
  try{
   rejectUnsettled(candidate)
   candidate.readTx(validateNativeReceiptsIn)
   validateArtifactOrigins(candidate)
   validateNativeMaterialClosure(candidate,stage)
   const oldGen=Number(candidate.getRuntimeState().recovery_generation)
   same(oldGen,manifest.generation,'generation mismatch');same(dependencies(candidate),manifest.dependencies,'dependency baseline mismatch')
   if(!locked)owner=acquireStoreOwner(home)
   if(readPendingReset(home))throw Error('reset_pending_in_progress')
   // Store first, cognition second: the same order as embedded/split startup.
   // A store may have closed while its independent runtime owner is still live.
   // Never delete a live lock or treat a PID, a timestamp or a note as a fence.
   const cognition=join(home,'cluskit','cognition.sqlite')
   if(stat(cognition))runtime=sqliteLock(cognition,'exclusive')
   rollback(home)
   const target=inspectAll(home);let targetGen=0, fence:LocalFenceReceipt|null=null
   if(!target.fresh){
    runtime??=sqliteLock(cognition,'exclusive')
    const targetVersion=inspectDb(target.file),current=new OpsDatabase(target.file,false)
    try{
     const keepAll=protectLiveEvidence(current,candidate,archiveVersion,targetVersion)
     const published=protectPublishedOutputs(current,candidate,targetVersion)
     if(keepAll||published.size){
      // Native Session positions and admitted material hashes refer to these
      // files. A matching DB alone cannot justify discarding newer JSONL/data.
      // A sealed copy changes the root inode. Without a trustworthy mapping,
      // protect every managed output matching a published relative name.
      const archived=new Map(copied.entries.map(entry=>[entry.path,entry]))
      for(const entry of managedFiles(home,undefined,{excludeVolatileReceipts:true}).entries){
       if(!keepAll){
        if(!entry.path.startsWith('workspace/')&&!entry.path.startsWith('cluskit/workspaces/'))continue
        const parts=entry.path.normalize('NFC').toLocaleLowerCase('en-US').split('/')
        if(!parts.some((name,i)=>name==='outputs'&&published.has(parts.slice(i+1).join('/'))))continue
       }
       same(entry,archived.get(entry.path),'target has unrepresented live evidence: '+entry.path)
      }
     }
     targetGen=Number(current.getRuntimeState().recovery_generation)
     // The original database + persistent lock inode must match the signed
     // source. The lock stays exclusive across journaled replacement; the
     // installed inode is authenticated again before release, including on retry.
     if((locked??owner)?.isTransaction&&runtime.isTransaction)fence=fenceReceipt(home,file,digest,manifest,current,Math.max(targetGen,oldGen)+1)
    }finally{current.close()}
    if(stat(target.file+'-wal')||stat(target.file+'-shm'))fail('target database still open')
   }else writeFileSync(join(stage,'cluskit','instance.key'),randomBytes(32),{flag:'wx',mode:0o600,flush:true})
   const gen=Math.max(targetGen,oldGen)+1
   if(!Number.isSafeInteger(gen))fail('recovery generation exhausted')
   revoke(candidate)
   const healthSchema=candidate.schemaVersion()>=24
   const taskFlowsSchema=candidate.schemaVersion()>=47
   candidate.writeTx(d=>{
    const now=Date.now()
    d.prepare("UPDATE runtime_state SET recovery_generation=?,recovery_quarantine=1,quarantine_reason=?,last_backup_sha256=?,updated_at=? WHERE singleton=1").run(gen,fence?JSON.stringify(fence):'restored',digest,now)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='restored',updated_at=? WHERE status='active' AND control_intent='run'").run(now)
    d.exec("UPDATE task_turns SET state='interrupted',outcome='restored' WHERE state IN ('bound','running'); UPDATE discovery_plans SET enabled=0; UPDATE benchmark_runs SET dispatch_paused=1; UPDATE discovery_occurrences SET status='skipped',reason='restored' WHERE status='queued'; UPDATE benchmark_steps SET status='skipped',revision=revision+1 WHERE status='queued' AND operation_id IS NULL")
    if(healthSchema)d.exec("UPDATE health_rules SET enabled=0,revision=revision+1,next_due_at=NULL; UPDATE health_occurrences SET state='superseded',processed_at=CAST(unixepoch('subsec')*1000 AS INTEGER),reason='restored' WHERE state='queued' AND processed_at IS NULL")
    if(taskFlowsSchema){
     d.prepare("UPDATE task_flows SET status='paused',flow_revision=flow_revision+1,updated_at=? WHERE status IN ('running','waiting_user','blocked_upstream')").run(now)
     d.exec("UPDATE task_flow_nodes SET status='queued',skip_reason=coalesce(skip_reason,'restored') WHERE status='running'")
    }
   })
   candidate.close();closed=true;inspectDb(file)
   install(home,stage,target.fresh)
   return {generation:gen,quarantined:true,sha256:digest}
  }finally{try{if(!closed)candidate.close()}finally{try{runtime?.close()}finally{owner?.close()}}}
 }finally{rmSync(stage,{recursive:true,force:true})}
}
