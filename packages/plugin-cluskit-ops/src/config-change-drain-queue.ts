import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import {configurationBatchMembers,type ActionTargetResolver,type ActionPreparedValidator,type OpsStore} from '@cluskit/plugin-ops-store'
import {ConfigurationAudit} from './config-audit.ts'
import {readConfigurationLedgerTransitionIn} from './config-change-ledger-transition.ts'
import {authorizedConfigurationMemberIn,readPriorPostcheckIn} from './config-change-postcheck.ts'
import {ConfigurationAuditControl} from './config-audit-control.ts'
import type {ConfigurationChangePreflight,RetainedConfigurationDraft} from './config-change-preflight.ts'
import {collectConfigurationDrain,evaluateConfigurationProgress,type ChangeDrain,type ChangeFacts} from './config-change-progress.ts'
import {ledgerActionTargets} from './action-targets.ts'
import type {ServingReadSources} from './serving-probe.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Request={sessionId:string;draftKey:string;objectRef:string;requestKey:string;expectedEvidenceDigest:string}
type Pending={request:Request;receiptKey:string;assistantId:string;intent:string;error?:string}
const stem='configuration-drain:'
// The immutable owner draft, not a caller-supplied outbox field, pins the
// generation. Never settle an old read merely because recovery fenced it.
const liveDraft=`SELECT p.request_key FROM action_owner_receipts p JOIN runtime_state s
 ON s.singleton=1 AND s.recovery_quarantine=0 AND s.recovery_generation=json_extract(p.result_json,'$.plan.generation')
 WHERE p.kind='configuration_draft_v1' AND p.request_key=`
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(v)
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)

/** A dedicated new item kind in the existing Ops pump, not a new scheduler.
 * Owner requesting a read never creates an Operation or grants write authority. */
export class ConfigurationDrainQueue {
 #active:Promise<void>|undefined
 #shutdown=new AbortController()
 constructor(readonly store:Pick<OpsStore,'readTx'|'writeTx'|'controlPlane'>,readonly preflight:ConfigurationChangePreflight,
  readonly audit:Pick<ConfigurationAuditControl,'assertCurrentAssessmentIn'>,readonly reader:ServingReadSources|undefined,
  readonly now=Date.now,readonly targets:ActionTargetResolver=ledgerActionTargets(now)){}
 #draft(tx:Tx,sessionId:string,draftKey:string){
  const result=this.preflight.authority?.configurationDraftIn<RetainedConfigurationDraft>(tx,{sessionId,requestKey:draftKey})
  if(!result)throw Error('configuration_change_draft_unavailable')
  return result
 }
 /** Only this plan's verified predecessors can account for a changed revision.
  * Reuse the complete B03 guard with a transaction-local target projection:
  * identity, address, membership, other members, TTL, catalog and baseline all
  * remain live. Never update the old assessment or mark it globally current. */
 #basis(tx:Tx,q:Request,saved:{receiptKey:string;assistantId:string;draft:RetainedConfigurationDraft},now:number){
  const {plan,evidence}=saved.draft
  const basis={assessmentKey:plan.assessmentKey,generation:plan.generation,scopeDigest:plan.scopeDigest,reportDigest:plan.draft.reportDigest}
  const index=plan.draft.batches.findIndex(b=>b.targets.some(t=>t.objectRef===q.objectRef))
  if(index<0)throw Error('configuration_change_scope_changed')
  if(index===0)return this.audit.assertCurrentAssessmentIn(tx,'owner',basis)
  const authority=this.preflight.authority
  if(!authority||!(this.audit instanceof ConfigurationAuditControl)||!this.audit.audit)throw Error('configuration_change_basis_unavailable')
  const prior=new Map<string,ReturnType<typeof readConfigurationLedgerTransitionIn>>()
  const facts=new Map<string,ChangeFacts>()
  for(const batch of plan.draft.batches.slice(0,index+1))for(const m of batch.targets){
   if(m.objectRef===q.objectRef)continue
   // A deferred sibling may already have advanced the Ledger. Never project
   // unstarted siblings, the target itself, or any unverified transition.
   if(batch===plan.draft.batches[index]&&!tx.prepare(`SELECT 1 FROM configuration_steps s JOIN configuration_plans p USING(configuration_plan_id)
    WHERE p.draft_receipt_key=? AND s.object_ref=? AND s.operation_id IS NOT NULL`).get(saved.receiptKey,m.objectRef))continue
   const {original,operation,exit,object}=authorizedConfigurationMemberIn(tx,authority,saved,m,batch.batch,now)
   const f=original.frozen
   const transition=readConfigurationLedgerTransitionIn(tx,authority,{...q,objectRef:m.objectRef,operationId:original.operationId,originalRequestKey:f.requestKey},now,this.targets)
   if(m.changes.some(c=>c.evidence.sourceRef!==transition.versionCatalogDigest))throw Error('configuration_change_sources_unavailable')
   const proof=readPriorPostcheckIn(tx,saved.receiptKey,transition,evidence.probeCatalog,now)
   const {drain}=this.#readDrainIn(tx,saved.receiptKey,plan.scopeDigest,plan.draft.window.notBefore,object,evidence.drainCatalog,operation.startedAt,true)
   const probe={...object,configurationRevision:proof.configurationRevision,sourceCatalog:proof.probeCatalog,receiptDigest:proof.probeDigest,
    observedAt:proof.observedAt,operationId:proof.operationId,exitReceiptRef:proof.exitReceiptRef,healthy:true}
   prior.set(m.objectRef,transition)
   facts.set(m.objectRef,{operation,exit,transition,drain,probe})
  }
  const audit=this.audit.audit
  const projected=new ConfigurationAudit(audit.store,audit.gateway,audit.now,(d,refs)=>{
   const live=audit.targets(d,refs)
   return {...live,targets:live.targets.map(t=>{
    const old=prior.get(t.objectRef)
    if(!old)return t
    if(t.physicalKey!==old.physicalKey||t.configurationRevision!==old.configurationRevision)throw Error('configuration_change_scope_changed')
    return {...t,configurationRevision:old.priorConfigurationRevision}
   })}
  })
  new ConfigurationAuditControl(this.audit.store,projected,this.audit.profiles,this.audit.now).assertCurrentAssessmentIn(tx,'owner',basis)
  const progress=evaluateConfigurationProgress({plan,facts,sources:evidence,now,maxAgeMs:30000,currentGeneration:basis.generation,currentScopeDigest:basis.scopeDigest})
  if(progress.some(row=>prior.has(row.objectRef)&&row.state!=='verified'))throw Error('configuration_change_predecessor_unverified')
 }
 #gate(tx:Tx,q:Request){
  const saved=this.#draft(tx,q.sessionId,q.draftKey),{plan,evidence,profileId}=saved.draft
  if(evidence.evidenceDigest!==q.expectedEvidenceDigest)throw Error('configuration_change_scope_changed')
  const window=plan.draft.window,now=this.now()
  if(now<window.notBefore||now>=window.notAfter)throw Error('configuration_change_window_unavailable')
  const runtime=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
  if(runtime?.recovery_generation!==plan.generation||runtime.recovery_quarantine!==0)throw Error('configuration_change_scope_changed')
  const member=plan.draft.batches.flatMap(b=>b.targets).find(t=>t.objectRef===q.objectRef)
  const resolved=this.targets(tx,[q.objectRef]),target=resolved.targets[0]
  if(!member||resolved.topologyRevision!==plan.draft.topologyRevision||resolved.targets.length!==1||target?.objectRef!==member.objectRef||
     target.physicalKey!==member.physicalKey||target.configurationRevision!==member.configurationRevision)throw Error('configuration_change_scope_changed')
  const address=(target.snapshot as {address?:unknown}|null)?.address
  if(typeof address!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/u.test(address))throw Error('configuration_change_scope_changed')
  const chosen=this.preflight.profiles.find(p=>p.profileId===profileId)
  if(!chosen||chosen.drain.ref!==plan.drainRef||!this.reader)throw Error('configuration_change_sources_unavailable')
  const rollback=this.preflight.assertProfileScope(chosen,plan)
  if(chosen.backup.sha256!==evidence.backup.sha256||chosen.backup.maxBytes<evidence.backup.sizeBytes||
     chosen.artifact.maxBytes<evidence.artifact.sizeBytes||rollback&&(!evidence.recovery||rollback.maxBytes<evidence.recovery.sizeBytes))
   throw Error('configuration_change_sources_unavailable')
  const pin=this.reader.previewIn(tx,{...chosen.drain,parser:'cluskit_serving_scheduler_v1'})
  const probe=this.reader.previewIn(tx,{...chosen.probe,parser:'cluskit_serving_probe_v1'})
  let live
  try{live=this.preflight.authority!.reviewConfigurationBindingIn(tx,q.sessionId,chosen.binding,true)}
  catch{throw Error('configuration_change_sources_unavailable')}
  if(pin.catalogDigest!==evidence.drainCatalog||probe.catalogDigest!==evidence.probeCatalog||chosen.probe.ref!==plan.draft.probeRef||
     digest(live.bindingRef)!==digest(evidence.binding.bindingRef)||live.authorizationEpoch!==evidence.binding.authorizationEpoch||
     live.providerId!==evidence.binding.providerId||live.providerRevision!==evidence.binding.providerRevision)throw Error('configuration_change_sources_unavailable')
  try{this.#basis(tx,q,saved,now)}
  catch(e){
   if(e instanceof Error&&/^configuration_change_[a-z_]+$/.test(e.message))throw e
   throw Error('configuration_change_basis_unavailable')
  }
  return {assistantId:saved.assistantId,receiptKey:saved.receiptKey,scopeDigest:plan.scopeDigest,window,address,pin,
   object:{objectRef:member.objectRef,physicalKey:member.physicalKey,configurationRevision:member.configurationRevision,generation:plan.generation,previewDigest:plan.previewDigest}}
 }
 /** Transactional dispatch gate. Only stored observations count. A newer
  * not-drained observation revokes readiness even if an older owner receipt
  * is still visible in the UI. A receipt never grants write permission. */
 assertCurrentDrainIn(tx:Tx,q:Omit<Request,'requestKey'>){
  const live=this.#gate(tx,{...q,requestKey:q.draftKey}),now=this.now()
  const {drain,...result}=this.#readDrainIn(tx,live.receiptKey,live.scopeDigest,live.window.notBefore,live.object,live.pin.catalogDigest,now)
  return Object.freeze(result)
 }
 #readDrainIn(tx:Tx,receiptKey:string,scopeDigest:string,notBefore:number,
  object:Pick<ChangeDrain,'generation'|'previewDigest'|'objectRef'|'physicalKey'|'configurationRevision'>,catalog:string,now:number,historical=false){
  const cutoff=historical?now:Number.MAX_SAFE_INTEGER
  const rows=tx.prepare(`SELECT read_id,observed_at,recorded_at,evidence_json FROM configuration_change_reads
   WHERE draft_receipt_key=? AND object_ref=? AND read_kind='drain' AND generation=? AND scope_digest=?
    AND recorded_at<=? AND observed_at=(SELECT max(observed_at) FROM configuration_change_reads WHERE draft_receipt_key=?
      AND object_ref=? AND read_kind='drain' AND generation=? AND scope_digest=? AND recorded_at<=?)
   ORDER BY recorded_at DESC,read_id LIMIT 16385`)
   .all(receiptKey,object.objectRef,object.generation,scopeDigest,cutoff,receiptKey,object.objectRef,object.generation,scopeDigest,cutoff)
  if(!rows.length||rows.length>16_384)throw Error('configuration_change_current_drain_required')
  // A failed scheduler read has no observation row. Keep the positive receipt as
  // history, but require an observation strictly newer than the failed read;
  // retrying against a stale scheduler cache cannot restore eligibility.
  // For an existing operation, do not retroactively veto its prior evidence.
  if(tx.prepare(`SELECT 1 FROM ops_outbox
   WHERE settled_at>=? AND settled_at<=? AND id GLOB 'configuration-drain:*'
    AND json_extract(payload_json,'$.receiptKey')=? AND json_extract(payload_json,'$.request.objectRef')=?
    AND (json_extract(payload_json,'$.error')='configuration_change_drain_unavailable'
      OR json_extract(payload_json,'$.error') GLOB 'serving_probe_*') LIMIT 1`)
    .get(rows[0]!.observed_at!,cutoff,receiptKey,object.objectRef))throw Error('configuration_change_current_drain_required')
  const checked=rows.map(row=>{
   const evidence=JSON.parse(String(row.evidence_json)) as ChangeDrain
   if(!sha(evidence.receiptDigest)||evidence.sourceCatalog!==catalog||
      evidence.previewDigest!==object.previewDigest||evidence.objectRef!==object.objectRef||
      evidence.generation!==object.generation||evidence.physicalKey!==object.physicalKey||
      evidence.configurationRevision!==object.configurationRevision||
      evidence.observedAt!==row.observed_at||!Number.isSafeInteger(evidence.observedAt)||
      evidence.observedAt<notBefore||Number(row.recorded_at)<evidence.observedAt||
      Number(row.recorded_at)>now||now-evidence.observedAt>30000||
      evidence.drained!==true||evidence.serving!==false)throw Error('configuration_change_current_drain_required')
   return {drain:evidence,readId:String(row.read_id),receiptDigest:evidence.receiptDigest,observedAt:evidence.observedAt}
  })
  return Object.freeze(checked[0]!)
 }

 /** An owner diagnostic, never persisted, signed or consumed by dispatch.
  * In split mode this describes this host, not the other process. */
 readiness(q:Omit<Request,'requestKey'>){
  if(!q||Reflect.ownKeys(q).length!==4||!id(q.sessionId)||!id(q.draftKey)||!id(q.objectRef)||!sha(q.expectedEvidenceDigest))throw Error('invalid_configuration_request')
  return this.store.readTx(tx=>{
   const saved=this.#draft(tx,q.sessionId,q.draftKey)
   const {plan,evidence}=saved.draft,{evidenceDigest,...observations}=evidence
   const {previewDigest,...preview}=plan,{planDigest,...draft}=plan.draft
   if(saved.draft.kind!=='configuration_change_draft_v1'||saved.draft.requestKey!==q.draftKey||
      saved.draft.executable!==false||plan.executable!==false||evidence.executable!==false||
      q.expectedEvidenceDigest!==evidenceDigest||digest(observations)!==evidenceDigest||
      evidence.previewDigest!==previewDigest||digest(preview)!==previewDigest||digest(draft)!==planDigest||
      evidence.generation!==plan.generation||evidence.scopeDigest!==plan.scopeDigest||
      !draft.batches.some(b=>b.targets.some(t=>t.objectRef===q.objectRef)))throw Error('configuration_change_scope_changed')
   const members=configurationBatchMembers(draft.batches),member=members.get(q.objectRef)!
   const scope={batch:member.batch,canary:member.batch===0,predecessorCount:member.predecessors.length,
    memberCount:members.size,batchCount:draft.batches.length}
   const now=this.now(),{notBefore,notAfter}=draft.window
   const window=now<notBefore?'not_started':now>=notAfter?'closed':'open'
   const latest=tx.prepare(`SELECT max(observed_at) AS t FROM configuration_change_reads WHERE draft_receipt_key=?
    AND object_ref=? AND read_kind='drain' AND generation=? AND scope_digest=?`)
    .get(saved.receiptKey,q.objectRef,plan.generation,plan.scopeDigest)?.t
   let drain:'missing'|'expired'|'unverified'|'current'=latest==null?'missing':
    typeof latest==='number'&&now-latest>30000?'expired':'unverified'
   if(drain==='unverified'&&window==='open'){
    try{this.assertCurrentDrainIn(tx,q);drain='current'}catch{/* A historical observation is not a live proof. */}
   }
   // Do not mistake an adapter's activeConsumer in the original preview for a
   // registered configuration domain or a verified installation/restore.
   const localDomain=this.preflight.authority!.hasLocalConfigurationDomain()?'registered':'unregistered'
   return Object.freeze({stage:'draft_retained' as const,scope,window,drain,localDomain,executable:false as const,
    installerProof:'not_evaluated' as const,restoreProof:'not_evaluated' as const,approval:'not_evaluated' as const})
  })
 }
 enqueue(input:Request){
  const q={...input}
  if(Object.keys(q).length!==5||!id(q.sessionId)||!id(q.draftKey)||!id(q.objectRef)||!id(q.requestKey)||!sha(q.expectedEvidenceDigest))throw Error('invalid_configuration_request')
  const intent=digest({draftKey:q.draftKey,objectRef:q.objectRef,expectedEvidenceDigest:q.expectedEvidenceDigest})
  return this.store.writeTx(tx=>{
   const current=this.#draft(tx,q.sessionId,q.draftKey),key=stem+digest([current.assistantId,q.requestKey])
   const row=tx.prepare('SELECT payload_json,settled_at FROM ops_outbox WHERE id=?').get(key)
   if(row){
    const prior=JSON.parse(String(row.payload_json)) as Pending
    if(prior.intent!==intent)throw Error('configuration_request_key_conflict')
    return this.#projectionIn(tx,key,prior,row.settled_at!==null)
   }
   const frozen=this.#gate(tx,q)
   const pending:Pending={request:q,receiptKey:frozen.receiptKey,assistantId:frozen.assistantId,intent}
   tx.prepare("INSERT INTO ops_outbox(id,kind,payload_json,due_at) VALUES(?,'wait_recheck',?,?)").run(key,canonicalMcpJson(pending),this.now())
   return this.#projectionIn(tx,key,pending,false)
  })
 }
 status(q:{sessionId:string;draftKey:string;requestKey:string}){
  if(!id(q.sessionId)||!id(q.draftKey)||!id(q.requestKey))throw Error('invalid_configuration_request')
  return this.store.readTx(tx=>{
   const current=this.#draft(tx,q.sessionId,q.draftKey),key=stem+digest([current.assistantId,q.requestKey])
   const row=tx.prepare('SELECT payload_json,settled_at FROM ops_outbox WHERE id=?').get(key)
   if(!row)return null
   const pending=JSON.parse(String(row.payload_json)) as Pending
   if(pending.receiptKey!==current.receiptKey)return null
   return this.#projectionIn(tx,key,{...pending,request:{...pending.request,sessionId:q.sessionId}},row.settled_at!==null)
  })
 }
 #projectionIn(tx:Tx,key:string,p:Pending,settled:boolean){
  const requestKey=p.request.requestKey
  if(!settled)return tx.prepare(liveDraft+'?').get(p.receiptKey)?
   {requestKey,state:'queued' as const}:{requestKey,state:'stale' as const}
  if(p.error)return {requestKey,state:'rejected' as const,reason:p.error}
  const row=tx.prepare('SELECT evidence_json,recorded_at FROM configuration_change_reads WHERE read_id=?').get(key)
  if(!row)return {requestKey,state:'unavailable' as const}
  const evidence=JSON.parse(String(row.evidence_json)) as ChangeDrain
  let current=false
  try{
   const f=this.#gate(tx,p.request),now=this.now()
   current=f.object.previewDigest===evidence.previewDigest&&f.pin.catalogDigest===evidence.sourceCatalog&&
    Number(row.recorded_at)<=now&&evidence.observedAt<=now&&now-evidence.observedAt<=30000
   // An older drained receipt must not still display as authorizing readiness.
   if(current&&evidence.drained&&!evidence.serving)current=this.assertCurrentDrainIn(tx,p.request).observedAt===evidence.observedAt
  }catch{current=false/* retain the old observation as history */}
  return {requestKey,state:'settled' as const,evidence,current,drained:current&&evidence.drained&&!evidence.serving,executable:false as const}
 }
 tick(){
  if(this.store.controlPlane?.role==='ui'||this.#shutdown.signal.aborted||!this.reader)return Promise.resolve()
  this.#active??=this.#consume(this.reader).finally(()=>{this.#active=undefined})
  return this.#active
 }
 async #consume(reader:ServingReadSources){
  const work=this.store.readTx(tx=>tx.prepare(`SELECT o.id,o.payload_json FROM ops_outbox o
   WHERE o.id GLOB 'configuration-drain:*' AND o.settled_at IS NULL AND o.due_at<=?
    AND EXISTS(${liveDraft}json_extract(o.payload_json,'$.receiptKey')) ORDER BY o.due_at,o.id LIMIT 64`).all(this.now()))
  for(const item of work){
   if(this.#shutdown.signal.aborted)return
   const pending=JSON.parse(String(item.payload_json)) as Pending,q=pending.request
   try{
    const frozen=this.store.readTx(tx=>this.#gate(tx,q)),stamp=digest(frozen)
    const assert=()=>{if(digest(this.store.readTx(tx=>this.#gate(tx,q)))!==stamp)throw Error('configuration_change_scope_changed')}
    const key=String(item.id)
    const evidence=await collectConfigurationDrain(reader,{scope:frozen.object,pin:frozen.pin,catalog:frozen.pin.catalogDigest,
     read:{objectRef:frozen.object.objectRef,physicalKey:frozen.object.physicalKey,address:frozen.address,requestKey:key,
      notBefore:frozen.window.notBefore,maxAgeMs:30000}},assert,this.#shutdown.signal).catch(error=>{
       this.#shutdown.signal.throwIfAborted()
       // Preserve scope/identity failures; a failed transport is no evidence,
       // and this owner request must not monopolize later queue entries.
       assert()
       if(error instanceof Error&&/^serving_probe_[a-z_]+$/.test(error.message))throw error
       throw Error('configuration_change_drain_unavailable')
      })
    if(this.#shutdown.signal.aborted)return
    this.store.writeTx(tx=>{
     if(digest(this.#gate(tx,q))!==stamp)throw Error('configuration_change_scope_changed')
     tx.prepare('INSERT INTO configuration_change_reads VALUES(?,?,?,?,?,?,?,?,?)').run(key,frozen.receiptKey,q.objectRef,'drain',
      frozen.object.generation,frozen.scopeDigest,evidence.observedAt,this.now(),canonicalMcpJson(evidence))
     tx.prepare('UPDATE ops_outbox SET settled_at=? WHERE id=? AND settled_at IS NULL').run(this.now(),key)
    })
   }catch(e){
    if(this.#shutdown.signal.aborted)return
    const code=e instanceof Error?e.message:''
    if(!/^(?:configuration_(?:change|read)_[a-z_]+|serving_probe_[a-z_]+|assistant_[a-z_]+|host_[a-z_]+)$/.test(code))throw e
    pending.error=code
    this.store.writeTx(tx=>tx.prepare(`UPDATE ops_outbox SET settled_at=?,payload_json=?
     WHERE id=? AND settled_at IS NULL AND payload_json=? AND EXISTS(${liveDraft}?)`)
     .run(this.now(),canonicalMcpJson(pending),item.id!,item.payload_json!,pending.receiptKey))
   }
  }
 }
 async close(){this.#shutdown.abort();await this.#active}
}
