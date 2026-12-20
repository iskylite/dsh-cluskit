import {AdmissionAudit} from './config-audit-admission.ts'
import {createHash} from 'node:crypto'
import {canonicalMcpJson,mcpPlan,type McpPlan} from '@cluskit/plugin-ops-mcp'
import type {ActionPreparedValidator,OpsStore} from '@cluskit/plugin-ops-store'
import type {ConfigurationAudit,RecordedInput} from './config-audit.ts'
import {draftConfigurationChange,type ConfigurationBaseline,type ConfigurationChangeDraftInput} from './config-assessment.ts'

export type ConfigurationAuditProfile={profileId:string;selection:McpPlan;revision:number;maxAgeMs:number}
type Enqueue={profileId:string;targetRefs:string[];baselineRef:{id:string;version:number};requestKey:string;expectedGeneration:number}
export type ChangePreview=Omit<ConfigurationChangeDraftInput,'report'>&{
 assessmentKey:string;expectedReportDigest:string;drainRef:string
}
type Tx=Parameters<ActionPreparedValidator>[0]
type Frozen={profileId:string;input:RecordedInput;scope:{generation:number;scopeDigest:string};intent:string;error?:string}
const prefix='configuration-read:'
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(v)
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0
const exact=(v:unknown,keys:string[])=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const key=(owner:string,request:string)=>prefix+digest([owner,request])
export function auditProfiles(value:unknown):ConfigurationAuditProfile[]{
 if(!Array.isArray(value)||value.length>32)throw Error('invalid_configuration_audit_profiles')
 const seen=new Set<string>()
 return value.map((p:ConfigurationAuditProfile)=>{
  if(!exact(p,['profileId','selection','revision','maxAgeMs'])||!id(p.profileId)||seen.has(p.profileId)||!integer(p.revision)||!integer(p.maxAgeMs)||p.maxAgeMs>86400000)throw Error('invalid_configuration_audit_profiles')
  seen.add(p.profileId)
  return {...p,selection:mcpPlan(p.selection)}
 })
}

/** The owner UI writes commands only. The existing embedded/daemon Ops pump is
 * the single consumer, using the same database and role lock as other lanes. */
export class ConfigurationAuditControl {
 readonly admission=new AdmissionAudit(this)
 #active:Promise<void>|undefined
 #shutdown=new AbortController()
 constructor(readonly store:Pick<OpsStore,'readTx'|'writeTx'|'controlPlane'>,readonly audit:ConfigurationAudit|undefined,readonly profiles:readonly ConfigurationAuditProfile[],readonly now=Date.now){}
 options(){
  return this.profiles.map(p=>{
   let available=false
   try{available=Boolean(this.audit?.pin(p.selection,p.revision))}catch{/* only reviewed, live local catalog claims availability */}
   return {profileId:p.profileId,revision:p.revision,maxAgeMs:p.maxAgeMs,available}
  })
 }
 /** Local projection only. A published baseline and an approved reader are
  * not a policy authorizing automatic reads. Enrichment also sets "admitted";
  * only the creation receipt links the new asset to this exact candidate. */
 admissionNextStep(batchId:string,generation:number){
  const first=this.store.readTx(tx=>tx.prepare(`SELECT a.object_ref,a.lifecycle_state,
    EXISTS(SELECT 1 FROM configuration_baselines WHERE owner_id='owner') AS has_baseline
   FROM discovery_candidates c JOIN discovery_scan_leases l ON l.lease_id=c.batch_id
   JOIN runtime_state rt ON rt.singleton=1 AND rt.recovery_generation=l.generation AND rt.recovery_quarantine=0
   JOIN ops_assets a ON a.object_ref=c.admitted_asset_ref AND a.source_mode='discovered' AND a.physical_key=a.object_ref
   JOIN asset_lifecycle_receipts r ON r.object_ref=a.object_ref AND r.evidence_ref=c.candidate_id AND r.created_at=a.created_at
   WHERE c.batch_id=? AND c.status='admitted' AND l.generation=? AND l.settled_at IS NOT NULL
    AND l.outcome_unknown=0 AND length(l.remote_scan_id)>0 AND a.lifecycle_state NOT IN ('retired','pending_admission')
    AND r.from_state='pending_admission' AND r.to_state IN ('pending_review','pending_debug') AND r.request_key GLOB 'admission:*'
    AND NOT EXISTS(SELECT 1 FROM action_owner_receipts p WHERE p.kind='configuration_admission_v1' AND json_extract(p.result_json,'$.q.objectRef')=a.object_ref)
   ORDER BY c.candidate_id LIMIT 16385`).all(batchId,generation))
  if(!first.length)return null
  if(first.some(r=>r.lifecycle_state==='pending_review'))return 'review'
  if(!this.audit)return 'source'
  for(const profile of this.profiles){
   let pin
   try{pin=this.audit.pin(profile.selection,profile.revision)}catch{continue}
   if(!first[0]!.has_baseline)return 'baseline'
   if(first.length>16_384)return 'split'
   try{
    const scope=this.audit.freeze(pin,first.map(r=>String(r.object_ref)))
    return scope.generation===generation?'select':null
   }catch{return 'identity'}
  }
  return 'source'
 }
 publish(ownerId:string,baseline:ConfigurationBaseline){
  if(!this.audit)throw Error('configuration_audit_unavailable')
  if(!exact(baseline,['id','version','expected']))throw Error('invalid_configuration_baseline')
  return this.audit.publishBaseline(ownerId,baseline)
 }
 enqueue(ownerId:string,q:Enqueue){
  if(!id(ownerId)||!exact(q,['profileId','targetRefs','baselineRef','requestKey','expectedGeneration'])||!id(q.profileId)||!id(q.requestKey)||!integer(q.expectedGeneration)||
    !Array.isArray(q.targetRefs)||q.targetRefs.length<1||q.targetRefs.length>16_384||!q.targetRefs.every(id)||new Set(q.targetRefs).size!==q.targetRefs.length||
    !exact(q.baselineRef,['id','version'])||!id(q.baselineRef.id)||!integer(q.baselineRef.version))throw Error('invalid_configuration_request')
  if(q.requestKey.startsWith('configuration-admission:'))throw Error('configuration_request_key_conflict')
  const entry=key(ownerId,q.requestKey),intent=digest(q)
  const prior=this.store.readTx(d=>d.prepare('SELECT payload_json FROM ops_outbox WHERE id=?').get(entry))
  if(prior){
   if((JSON.parse(String(prior.payload_json)) as Frozen).intent!==intent)throw Error('configuration_request_key_conflict')
   return this.status(ownerId,q.requestKey)
  }
  const audit=this.audit,profile=this.profiles.find(p=>p.profileId===q.profileId)
  if(!audit||!profile)throw Error('configuration_audit_profile_unavailable')
  const pin=audit.pin(profile.selection,profile.revision)
  const input={pin,ownerId,requestKey:q.requestKey,targetRefs:[...q.targetRefs],baselineRef:{...q.baselineRef},maxAgeMs:profile.maxAgeMs}
  this.store.writeTx(d=>{
   const prior=d.prepare('SELECT payload_json FROM ops_outbox WHERE id=?').get(entry)
   if(prior){
    if((JSON.parse(String(prior.payload_json)) as Frozen).intent!==intent)throw Error('configuration_request_key_conflict')
    return
   }
   const scope=audit.freezeIn(d,pin,input.targetRefs)
   if(scope.generation!==q.expectedGeneration)throw Error('configuration_read_scope_changed')
   const selected=d.prepare('SELECT max(version) AS v FROM configuration_baselines WHERE owner_id=? AND baseline_id=?').get(ownerId,input.baselineRef.id)
   if(selected?.v!==input.baselineRef.version)throw Error('configuration_baseline_unavailable')
   d.prepare("INSERT INTO ops_outbox(id,kind,payload_json,due_at) VALUES(?,'wait_recheck',?,?)").run(entry,canonicalMcpJson({profileId:q.profileId,input,scope,intent}),this.now())
  })
  return this.status(ownerId,q.requestKey)
 }
 status(ownerId:string,requestKey:string){
  if(!id(ownerId)||!id(requestKey))throw Error('invalid_configuration_request')
  if(ownerId==='owner'&&requestKey.startsWith('configuration-admission:'))return this.admission.status(requestKey)
  return this.store.readTx(tx=>this.#statusIn(tx,ownerId,requestKey))
 }
 #statusIn(tx:Tx,ownerId:string,requestKey:string){
   const row=tx.prepare('SELECT payload_json,settled_at FROM ops_outbox WHERE id=?').get(key(ownerId,requestKey))
   if(!row)return null
   const saved=JSON.parse(String(row.payload_json)) as Frozen
   if(row.settled_at===null){
    if(tx.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?').get(saved.scope.generation))
     return {state:'queued' as const,requestKey}
    // A receipt committed before a lost ACK remains accessible as history.
    const receipt=this.audit?.receiptIn(tx,ownerId,requestKey)
    return receipt?{state:'settled' as const,requestKey,receipt,current:false,compliant:null}:{state:'stale' as const,requestKey}
   }
   if(saved.error)return {state:'rejected' as const,requestKey,reason:saved.error}
   const receipt=this.audit?.receiptIn(tx,ownerId,requestKey)
   if(!receipt)return {state:'unavailable' as const,requestKey}
   let current=false
   try{
    const fresh=this.audit!.freezeIn(tx,saved.input.pin,saved.input.targetRefs)
    current=this.#matchesProfile(saved)&&this.audit!.currentIn(tx,saved.input,receipt,fresh,this.now())
   }catch{/* no current claim when reader/capability/identity changes */}
   return {state:'settled' as const,requestKey,receipt,current,compliant:current?receipt.report.compliant:null}
 }
 /** Owner-facing, read-only B04 draft. It cannot be submitted for dispatch
  * until these references have been reviewed by the typed action domain. */
 assertCurrentAssessmentIn(tx:Tx,ownerId:string,q:{assessmentKey:string;generation:number;scopeDigest:string;reportDigest:string}){
  const candidate=this.#statusIn(tx,ownerId,q.assessmentKey)
  if(candidate?.state!=='settled'||!candidate.current||candidate.receipt.generation!==q.generation||
     candidate.receipt.scopeDigest!==q.scopeDigest||candidate.receipt.report.reportDigest!==q.reportDigest)throw Error('configuration_change_basis_unavailable')
 }
 previewChange(ownerId:string,q:ChangePreview){return this.store.readTx(tx=>this.previewChangeIn(tx,ownerId,q))}
 previewChangeIn(tx:Tx,ownerId:string,q:ChangePreview){
  if(!exact(q,['assessmentKey','expectedReportDigest','drainRef','artifact','bindingRef','probeRef','backupRef','window','batches','reversibility'])||
    !id(q.assessmentKey)||!id(q.drainRef)||q.drainRef===q.probeRef||!exact(q.artifact,['ref','sha256'])||!exact(q.window,['notBefore','notAfter'])||
    !(exact(q.reversibility,['kind'])&&q.reversibility.kind==='manual_recovery'||
      exact(q.reversibility,['kind','artifactRef','sha256'])&&q.reversibility.kind==='restore_artifact'))throw Error('invalid_configuration_change_request')
  const candidate=this.#statusIn(tx,ownerId,q.assessmentKey)
  if(candidate?.state!=='settled'||!candidate.current||candidate.receipt.report.reportDigest!==q.expectedReportDigest)
   throw Error('configuration_change_basis_unavailable')
  if(q.window.notAfter<=this.now())throw Error('invalid_configuration_change_window')
  const draft=draftConfigurationChange({...q,report:candidate.receipt.report})
  const result={assessmentKey:q.assessmentKey,generation:candidate.receipt.generation,scopeDigest:candidate.receipt.scopeDigest,
   draft,drainRef:q.drainRef,compensationMode:q.reversibility.kind==='manual_recovery'?'manual_only':'new_authorized_operation',
   requires:['reviewed_artifact','reviewed_backup','independent_drain','independent_probe','owner_approval','qualification_recheck'],
   executable:false as const}
  return {...result,previewDigest:digest(result)}
 }
 #matchesProfile(saved:Frozen){
  const p=this.profiles.find(p=>p.profileId===saved.profileId)
  return !!p&&p.revision===saved.input.pin.revision&&p.maxAgeMs===saved.input.maxAgeMs&&
   canonicalMcpJson(p.selection)===canonicalMcpJson(saved.input.pin.selection)
 }
 tick(){
  if(this.store.controlPlane?.role==='ui'||this.#shutdown.signal.aborted||!this.audit)return Promise.resolve()
  this.#active??=this.#consume(this.audit).finally(()=>{this.#active=undefined})
  return this.#active
 }
 async #consume(audit:ConfigurationAudit){
  await this.admission.consume(this.#shutdown.signal)
  // Filter before LIMIT, or old generations can starve current requests.
  const rows=this.store.readTx(d=>d.prepare(`SELECT o.id,o.payload_json FROM ops_outbox o
   JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0
    AND s.recovery_generation=json_extract(o.payload_json,'$.scope.generation')
   WHERE o.id GLOB 'configuration-read:*' AND o.settled_at IS NULL AND o.due_at<=? ORDER BY o.due_at,o.id LIMIT 64`).all(this.now()))
  for(const row of rows){
   if(this.#shutdown.signal.aborted)return
   const saved=JSON.parse(String(row.payload_json)) as Frozen
   try{
    if(!this.#matchesProfile(saved))throw Error('configuration_audit_profile_changed')
    await audit.runRecorded(saved.input,this.#shutdown.signal,saved.scope)
   }
   catch(e){
    if(this.#shutdown.signal.aborted)return
    const code=e instanceof Error?e.message:''
    saved.error=/^configuration_[a-z_]+$/.test(code)?code:'configuration_read_failed'
   }
   if(this.#shutdown.signal.aborted)return
   this.store.writeTx(d=>d.prepare(`UPDATE ops_outbox SET settled_at=?,payload_json=?
    WHERE id=? AND settled_at IS NULL AND payload_json=? AND EXISTS(
     SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?)`)
    .run(this.now(),canonicalMcpJson(saved),row.id!,row.payload_json!,saved.scope.generation))
  }
 }
 async close(){this.#shutdown.abort();await this.#active}
}
