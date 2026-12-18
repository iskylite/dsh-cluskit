import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import {pendingNodeReviewIn} from '@cluskit/plugin-cluster-ledger'
import {assertAssistantDisplayIn,reviewedDiscoveryHistoryIn,type ActionPreparedValidator} from '@cluskit/plugin-ops-store'
import type {ConfigurationAuditControl} from './config-audit-control.ts'
import type {ConfigReadPin,RecordedInput} from './config-audit.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Authority={sessionId:string;expectedBindingRevision:number;expectedGeneration:number}
type Publication=Authority&{batchId:string;objectRef:string;profileId:string;expectedProfileRevision:number;baselineRef:{id:string;version:number}}
type ReviewTarget={sessionId:string;taskId:string;objectRef:string;evidenceRef:string}
type OptIn={review?:ReviewTarget;q:Publication;assistantId:string;identity:string;pin:ConfigReadPin;maxAgeMs:number}
type Job={input:RecordedInput;scope:{generation:number;scopeDigest:string}}
const prefix='configuration-admission:'
const pub='configuration_admission_v1',revoked='configuration_admission_withdrawal_v1'
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const key=(q:Pick<Publication,'batchId'|'objectRef'>)=>prefix+digest([q.batchId,q.objectRef])
const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(v)
const positive=(v:number)=>Number.isSafeInteger(v)&&v>0
const withdrawn=(tx:Tx,k:string)=>!!tx.prepare('SELECT 1 FROM action_owner_receipts WHERE request_key=? AND kind=?').get('withdraw:'+k,revoked)
function authority(tx:Tx,q:Authority){
 if(!positive(q.expectedBindingRevision)||!positive(q.expectedGeneration))throw Error('invalid_configuration_request')
 const binding=assertAssistantDisplayIn(tx,q.sessionId)
 if(binding.revision!==q.expectedBindingRevision||!tx.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?').get(q.expectedGeneration))
  throw Error('configuration_admission_stale')
 return binding.assistantId
}
function first(tx:Tx,q:Pick<Publication,'batchId'|'objectRef'|'expectedGeneration'>){
 // A refresh can also have status admitted. Only asset creation has the
 // matching candidate-backed pending_admission -> pending_review receipt.
 const row=tx.prepare(`SELECT a.physical_key,r.receipt_id,r.to_state,c.candidate_id,c.payload_json,l.remote_scan_id,a.lifecycle_state,a.revision
  FROM discovery_candidates c JOIN discovery_scan_leases l ON l.lease_id=c.batch_id
  JOIN ops_assets a ON a.object_ref=c.admitted_asset_ref AND a.source_mode='discovered' AND a.physical_key=a.object_ref AND a.kind='node'
  JOIN asset_lifecycle_receipts r ON r.object_ref=a.object_ref AND r.evidence_ref=c.candidate_id AND r.created_at=a.created_at
  WHERE c.batch_id=? AND a.object_ref=? AND c.status='admitted' AND l.generation=? AND l.settled_at IS NOT NULL
   AND l.outcome_unknown=0 AND length(l.remote_scan_id)>0
   AND r.from_state='pending_admission' AND r.to_state IN ('pending_review','pending_debug') AND r.request_key GLOB 'admission:*'`).get(q.batchId,q.objectRef,q.expectedGeneration)
 if(!row)throw Error('configuration_admission_unverified')
 // Keep the identity digest shape unchanged for previously retained opt-ins:
 // to_state is a separate compatibility hint, not part of creation identity.
 const {lifecycle_state,revision,to_state,...creation}=row
 const aliases=tx.prepare('SELECT * FROM discovery_identity_aliases WHERE object_ref=? ORDER BY alias_id').all(q.objectRef)
 const observation=tx.prepare("SELECT * FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' ORDER BY sampled_at DESC,observation_id LIMIT 1").get(q.objectRef)
 const drift=tx.prepare('SELECT count(*) AS n FROM asset_drift_events WHERE object_ref=?').get(q.objectRef)
 if(!aliases.length||!observation)throw Error('configuration_admission_unverified')
 return {lifecycle_state,revision,creationToState:String(to_state),identity:digest({creation,aliases,observation,drift})}
}
// A pre-dock reader must never silently discard a dock-bound task or its
// native review evidence. Legacy owner records keep their original digest.
const optDigest=(saved:OptIn)=>digest(saved.review?{q:saved.q,review:saved.review}:saved.q)
function optIn(tx:Tx,k:string){
 const row=tx.prepare('SELECT result_json,params_digest FROM action_owner_receipts WHERE request_key=? AND kind=?').get(k,pub)
 if(!row)return
 const saved=JSON.parse(String(row.result_json)) as OptIn
 if(key(saved.q)!==k||row.params_digest!==optDigest(saved))throw Error('configuration_admission_unverified')
 return saved
}
function activeBaseline(tx:Tx,q:Publication){
 if(tx.prepare("SELECT max(version) AS v FROM configuration_baselines WHERE owner_id='owner' AND baseline_id=?").get(q.baselineRef.id)?.v!==q.baselineRef.version)
  throw Error('configuration_baseline_unavailable')
}
const reviewProof=(member:'?'|'a.object_ref')=>`SELECT 1 FROM asset_lifecycle_receipts l,json_each(l.result_json,'$.changed') m
  WHERE l.from_state='pending_review' AND l.to_state='pending_debug' AND l.request_digest IS NOT NULL
   AND json_extract(l.result_json,'$.receiptId')=l.receipt_id AND json_extract(m.value,'$.objectRef')=${member}
   AND json_extract(m.value,'$.fromState')='pending_review' AND json_extract(m.value,'$.toState')='pending_debug'
   AND json_extract(m.value,'$.revision')=2`
const reviewed=(tx:Tx,ref:string)=>tx.prepare(reviewProof('?')).get(ref)
// V2 direct admission: creation receipt already lands in pending_debug at
// revision 1, so no pending_review -> pending_debug review receipt exists.
const directAdmissionSql=(member:string)=>`SELECT 1 FROM asset_lifecycle_receipts c
  JOIN ops_assets a ON a.object_ref=c.object_ref AND a.lifecycle_state='pending_debug' AND a.revision=1
  WHERE c.object_ref=${member} AND c.from_state='pending_admission' AND c.to_state='pending_debug' AND c.request_key GLOB 'admission:*'`
const directAdmitted=(tx:Tx,ref:string)=>tx.prepare(directAdmissionSql('?')).get(ref)

/** One reviewed owner opt-in per newly admitted node. Not a site default or
 * a write Action. No scheduler of its own: only the existing control pump
 * may freeze a job, after Ledger independently verifies the identity. */
export class AdmissionAudit {
 constructor(readonly control:ConfigurationAuditControl){}
 // The dock supplies no address, tool, baseline or input template. Rebuild
 // each choice from the original admission and current local catalog; the
 // digest is a stale-view guard, never a substitute for owner authorization.
 #reviewIn(tx:Tx,t:ReviewTarget){
  const {store,audit,profiles,now}=this.control
  if(store.controlPlane?.role==='daemon'||![t.sessionId,t.taskId,t.objectRef,t.evidenceRef].every(id))
   throw Error('configuration_admission_unavailable')
  const owner=assertAssistantDisplayIn(tx,t.sessionId)
  const node=pendingNodeReviewIn(tx,t.objectRef,now())
  if(!node||node.evidenceRef!==t.evidenceRef)throw Error('configuration_admission_stale')
  const receipt=reviewedDiscoveryHistoryIn(tx,t.sessionId,t.taskId,node.expectedGeneration)
  // A later enrichment may reuse this serial and physical asset. An owner
  // looking at a new observation must not opt in against an older discovery.
  if(receipt?.admitted_asset_ref!==t.objectRef||!tx.prepare(`SELECT 1 FROM discovery_candidates
    WHERE batch_id=? AND admitted_asset_ref=? AND status='admitted'
     AND json_extract(payload_json,'$.observationIds[0]')=?`).get(receipt.lease_id,t.objectRef,node.observationId))
   throw Error('configuration_admission_unverified')
  const a={sessionId:t.sessionId,expectedBindingRevision:owner.revision,expectedGeneration:node.expectedGeneration}
  const target={...a,batchId:receipt.lease_id,objectRef:t.objectRef}
  const k=key(target),saved=optIn(tx,k)
  if(saved){
   if(saved.assistantId!==owner.assistantId||saved.q.sessionId!==t.sessionId)throw Error('configuration_admission_stale')
   return {state:withdrawn(tx,k)?'withdrawn' as const:'registered' as const,requestKey:k,authority:a}
  }
  if(!profiles.length||!audit)return {state:'source' as const}
  const plan=tx.prepare('SELECT p.name,p.revision FROM discovery_scan_leases l JOIN discovery_plans p ON p.id=l.plan_id WHERE l.lease_id=?').get(target.batchId)
  if(!plan)throw Error('configuration_admission_stale')
  const asset=first(tx,target)
  const baselines=tx.prepare(`SELECT baseline_id AS id,version,expected_json FROM configuration_baselines c
   WHERE owner_id='owner' AND version=(SELECT max(version) FROM configuration_baselines b WHERE b.owner_id=c.owner_id AND b.baseline_id=c.baseline_id)
   ORDER BY baseline_id LIMIT 65`).all()
  if(!baselines.length)return {state:'baseline' as const}
  if(baselines.length>64)return {state:'limit' as const}
  const readers=profiles.flatMap(p=>{
   try{
    const {pin,fields}=audit.readerIn(tx,p.selection,p.revision)
    const connection=tx.prepare('SELECT coalesce(display_name,name) AS label FROM mcp_connections WHERE id=? AND revision=?').get(p.selection.connectionId,p.revision)
    if(!connection)return []
    return [{pin,fields,source:String(connection.label),p}]
   }catch{return []} // Never enumerate unreviewed, unavailable or stale profiles.
  })
  if(!readers.length)return {state:'source' as const}
  const choices=readers.flatMap(({p,pin,source,fields})=>baselines.flatMap(b=>{
   const expected=Object.keys(JSON.parse(String(b.expected_json)))
   if(!expected.length||expected.some(field=>!fields.includes(field)))return []
   const q={...target,profileId:p.profileId,expectedProfileRevision:p.revision,baselineRef:{id:String(b.id),version:Number(b.version)}}
   const choice=digest([t,owner.assistantId,asset.identity,source,plan,q,pin,p.maxAgeMs,b.expected_json])
   return [{q,pin,choice,maxAgeMs:p.maxAgeMs,source,fields:expected,tool:pin.selection.toolName}]
  }))
  if(!choices.length)return {state:'fields' as const}
  return {state:'ready' as const,choices,plan:{name:String(plan.name),revision:Number(plan.revision)}}
 }
 review(t:ReviewTarget){
  return this.control.store.readTx(tx=>{
   const data=this.#reviewIn(tx,t)
   if(data.state!=='ready')return data
   return {state:data.state,plan:data.plan,choices:data.choices.map(({q,choice,source,tool,fields})=>({
    choice,source,tool,fields,profile:q.profileId,revision:q.expectedProfileRevision,baseline:q.baselineRef,
   }))}
  })
 }
 confirm({choice,...t}:ReviewTarget&{choice:string}){
  if(typeof choice!=='string'||!/^[a-f0-9]{64}$/u.test(choice))throw Error('invalid_configuration_request')
  const {store}=this.control
  const requestKey=store.writeTx(tx=>{
   const menu=this.#reviewIn(tx,t)
   const item=menu.state==='ready'&&menu.choices.find(c=>c.choice===choice)
   if(!item)throw Error('configuration_admission_stale')
   this.#retainIn(tx,item.q,item.pin,item.maxAgeMs,t)
   return key(item.q)
  })
  return {state:'registered' as const,requestKey}
 }
 #retainIn(tx:Tx,q:Publication,pin:ConfigReadPin,maxAgeMs:number,review?:ReviewTarget){
  const {audit,now}=this.control,k=key(q)
  if(!audit)throw Error('configuration_audit_profile_unavailable')
  const asset=first(tx,q)
  if(!['pending_review','pending_debug'].includes(String(asset.lifecycle_state))||asset.revision!==1)throw Error('configuration_admission_unverified')
  if(audit.receiptIn(tx,'owner',k)||tx.prepare('SELECT 1 FROM ops_outbox WHERE id=?').get('configuration-read:'+digest(['owner',k])))throw Error('configuration_request_key_conflict')
  activeBaseline(tx,q)
  if(digest(audit.gateway.servingReadCatalogIn(tx,pin.selection,pin.revision))!==pin.catalogDigest)throw Error('configuration_read_binding_changed')
  const saved:OptIn={q,assistantId:authority(tx,q),identity:asset.identity,pin,maxAgeMs,...review?{review}:{}}
  tx.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run(k,pub,optDigest(saved),canonicalMcpJson(saved),now())
 }
 publish(q:Publication){
  if(!q||Object.keys(q).length!==8||![q.batchId,q.objectRef,q.profileId,q.baselineRef?.id].every(id)||
    Object.keys(q.baselineRef).length!==2||!positive(q.baselineRef.version)||!positive(q.expectedProfileRevision))
   throw Error('invalid_configuration_request')
  const k=key(q),{store,audit,profiles}=this.control
  const prior=(tx:Tx)=>{
   authority(tx,q)
   const saved=optIn(tx,k)
   if(saved&&digest(saved.q)!==digest(q))throw Error('configuration_request_key_conflict')
   return saved
  }
  if(!store.readTx(prior)){
   const p=profiles.find(p=>p.profileId===q.profileId&&p.revision===q.expectedProfileRevision)
   if(!p||!audit)throw Error('configuration_audit_profile_unavailable')
   const pin=audit.pin(p.selection,p.revision)
   store.writeTx(tx=>{
    if(prior(tx))return
    this.#retainIn(tx,q,pin,p.maxAgeMs)
   })
  }
  return this.status(k)
 }
 withdraw(q:Authority&{requestKey:string}){
  if(!q||Object.keys(q).length!==4||!id(q.requestKey))throw Error('invalid_configuration_request')
  const {store,now}=this.control,k=q.requestKey
  return store.writeTx(tx=>{
   const assistantId=authority(tx,q),saved=optIn(tx,k)
   if(!saved||saved.assistantId!==assistantId)throw Error('configuration_admission_unavailable')
   if(!withdrawn(tx,k)){
    const row=tx.prepare('SELECT attempts,settled_at FROM ops_outbox WHERE id=?').get(k)
    if(row&&row.attempts!==0)return {requestKey:k,state:'already_started' as const}
    if(row&&row.settled_at!==null)return {requestKey:k,state:'already_settled' as const}
    tx.prepare('INSERT INTO action_owner_receipts VALUES(?,?,?,?,?)').run('withdraw:'+k,revoked,digest(q),canonicalMcpJson(q),now())
    tx.prepare('UPDATE ops_outbox SET settled_at=? WHERE id=? AND attempts=0 AND settled_at IS NULL').run(now(),k)
   }
   return {requestKey:k,state:'withdrawn' as const}
  })
 }
 #job(tx:Tx,k:string):Job{
  const saved=optIn(tx,k),{audit,profiles}=this.control
  if(!saved||!audit||withdrawn(tx,k))throw Error('configuration_admission_unavailable')
  const {q,pin,maxAgeMs}=saved,asset=first(tx,q)
  // V2 direct admission lands in pending_debug at revision 1 with no review
  // receipt. Legacy reviewed assets remain at revision 2 + immutable proof.
  const direct=asset.revision===1&&asset.creationToState==='pending_debug'
  const legacyReviewed=asset.revision===2&&!!reviewed(tx,q.objectRef)
  if(authority(tx,q)!==saved.assistantId||saved.identity!==asset.identity||
    asset.lifecycle_state!=='pending_debug'||(!direct&&!legacyReviewed))throw Error('configuration_admission_stale')
  if(saved.review){
   const t=saved.review,original=reviewedDiscoveryHistoryIn(tx,t.sessionId,t.taskId,q.expectedGeneration)
   if(original?.lease_id!==q.batchId||original.admitted_asset_ref!==q.objectRef||t.objectRef!==q.objectRef||t.sessionId!==q.sessionId||
    !tx.prepare(`SELECT 1 FROM asset_lifecycle_receipts WHERE object_ref=? AND evidence_ref=? AND from_state='pending_review'
     AND to_state='pending_debug' AND json_array_length(result_json,'$.changed')=1`).get(q.objectRef,t.evidenceRef))
    throw Error('configuration_admission_stale')
  }
  const p=profiles.find(p=>p.profileId===q.profileId)
  if(!p||p.revision!==pin.revision||p.maxAgeMs!==maxAgeMs||digest(p.selection)!==digest(pin.selection))throw Error('configuration_audit_profile_changed')
  activeBaseline(tx,q)
  const targetRefs=[q.objectRef],scope=audit.freezeIn(tx,pin,targetRefs)
  const {targets}=audit.targets(tx,targetRefs)
  if(targets.length!==1||targets[0]?.objectRef!==q.objectRef||targets[0].physicalKey!==q.objectRef)throw Error('configuration_admission_stale')
  return {input:{pin,maxAgeMs,requestKey:k,ownerId:'owner',targetRefs,baselineRef:q.baselineRef},scope}
 }
 // Local projection only: replay the existing per-asset opt-in under the
 // same transaction as the owner query. Never schedule or claim a read.
 verdictIn(tx:Tx,ref:{sessionId:string;batchId:string;objectRef:string}){
  const k=prefix+digest([ref.batchId,ref.objectRef])
  const {audit,now}=this.control,saved=optIn(tx,k)
  if(!audit||!saved||saved.q.sessionId!==ref.sessionId||saved.q.batchId!==ref.batchId||
     saved.q.objectRef!==ref.objectRef||withdrawn(tx,k))return
  const receipt=audit.receiptIn(tx,'owner',k)
  if(!receipt)return
  const {input,scope}=this.#job(tx,k)
  const sent=tx.prepare("SELECT payload_json FROM ops_outbox WHERE id=? AND kind='wait_recheck' AND attempts=1").get(k)
  if(sent?.payload_json!==canonicalMcpJson({input,scope})||!audit.currentIn(tx,input,receipt,scope,now()))return
  const {rows,baseline,coverage,compliant,reportDigest,...rest}=receipt.report
  if(!baseline||rows.length!==1||rows[0]?.objectRef!==ref.objectRef||rows[0]?.physicalKey!==ref.objectRef||
     receipt.failures.length||coverage.checked!==coverage.required||coverage.unknown||compliant!==(coverage.different===0)||
     digest({rows,baseline,coverage,compliant,...rest})!==reportDigest)return
  return {version:baseline.version,required:coverage.required,matched:coverage.matched,different:coverage.different}
 }
 status(requestKey:string){
  const {store,audit,now}=this.control
  return store.readTx(tx=>{
   const saved=optIn(tx,requestKey)
   if(!saved)return null
   if(withdrawn(tx,requestKey))return {requestKey,state:'withdrawn' as const}
   const row=tx.prepare('SELECT * FROM ops_outbox WHERE id=?').get(requestKey)
   if(!row){
    try{
     const {q}=saved,asset=first(tx,q)
     activeBaseline(tx,q)
     if(authority(tx,q)===saved.assistantId&&asset.identity===saved.identity){
      if(asset.revision===1&&asset.lifecycle_state==='pending_review')return {requestKey,state:'waiting_review' as const}
      this.#job(tx,requestKey)
      return {requestKey,state:'pending' as const}
     }
    }catch{/* invalid issuance never wakes the gateway */}
    return {requestKey,state:'stale' as const}
   }
   const receipt=audit?.receiptIn(tx,'owner',requestKey)
   if(receipt){
    let current=false
    try{
     const {input,scope}=this.#job(tx,requestKey)
     current=audit!.currentIn(tx,input,receipt,scope,now())
    }catch{/* history only */}
    return {requestKey,state:'settled' as const,receipt,current,compliant:current?receipt.report.compliant:null}
   }
   if(row.attempts!==0)return {requestKey,state:'unknown' as const}
   if(row.settled_at!==null)return {requestKey,state:'rejected' as const}
   // The daemon will never claim a previous generation's job. This only
   // classifies unsent work; a lost ACK above must remain unknown.
   if(!tx.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?').get(saved.q.expectedGeneration))
    return {requestKey,state:'stale' as const}
   return {requestKey,state:'queued' as const}
  })
 }
 async consume(signal:AbortSignal){
  const {store,audit,now}=this.control
  if(store.controlPlane?.role==='ui'||!audit||signal.aborted)return
  // Queued rows have a distinct prefix: an older manual-read consumer must
  // never execute them without checking the publication and withdrawal.
  const pending=store.readTx(tx=>tx.prepare(`SELECT p.request_key FROM action_owner_receipts p
    JOIN ops_assets a ON a.object_ref=json_extract(p.result_json,'$.q.objectRef')
    JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0 AND s.recovery_generation=json_extract(p.result_json,'$.q.expectedGeneration')
    WHERE p.kind=? AND p.request_key GLOB 'configuration-admission:*' AND a.lifecycle_state='pending_debug'
     AND ((a.revision=2 AND EXISTS(${reviewProof('a.object_ref')})) OR EXISTS(${directAdmissionSql('a.object_ref')}))
     AND NOT EXISTS(SELECT 1 FROM action_owner_receipts w WHERE w.request_key='withdraw:'||p.request_key AND w.kind=?)
     AND NOT EXISTS(SELECT 1 FROM ops_outbox o WHERE o.id=p.request_key)
    ORDER BY p.created_at,p.request_key LIMIT 4`).all(pub,revoked))
  for(const entry of pending){
   const k=String(entry.request_key)
   store.writeTx(tx=>{
    if(withdrawn(tx,k)||tx.prepare('SELECT 1 FROM ops_outbox WHERE id=?').get(k))return
    const saved=optIn(tx,k)
    if(!saved||(!reviewed(tx,saved.q.objectRef)&&!directAdmitted(tx,saved.q.objectRef))||!tx.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?').get(saved.q.expectedGeneration))return
    let job:Job
    try{job=this.#job(tx,k)}catch{
     tx.prepare("INSERT INTO ops_outbox(id,kind,payload_json,due_at,settled_at) VALUES(?,'wait_recheck','{}',?,?)").run(k,now(),now())
     return
    }
    tx.prepare("INSERT INTO ops_outbox(id,kind,payload_json,due_at) VALUES(?,'wait_recheck',?,?)").run(k,canonicalMcpJson(job),now())
   })
  }
  const rows=store.readTx(tx=>tx.prepare(`SELECT o.* FROM ops_outbox o JOIN runtime_state s ON s.singleton=1 AND s.recovery_quarantine=0
   JOIN action_owner_receipts p ON p.request_key=o.id AND p.kind=? AND s.recovery_generation=json_extract(p.result_json,'$.q.expectedGeneration')
   WHERE o.id GLOB 'configuration-admission:*' AND o.settled_at IS NULL AND o.due_at<=? ORDER BY o.due_at,o.id LIMIT 4`).all(pub,now()))
  for(const row of rows){
   if(signal.aborted)return
   const k=String(row.id)
   const validate=(tx:Tx)=>{
    const job=this.#job(tx,k)
    if(canonicalMcpJson(job)!==row.payload_json)throw Error('configuration_admission_stale')
    return job
   }
   // This read-only MCP contract has no remote status-by-key operation.
   // A lost ACK after the synchronous pre-send claim is unknown, never a
   // reason to repeat the read. Only a local original receipt can settle it.
   if(row.attempts===0)try{
    const job=store.readTx(validate)
    await audit.runRecorded(job.input,signal,job.scope,{
     validate,
     claim:()=>store.writeTx(tx=>{
      signal.throwIfAborted()
      validate(tx)
      if(tx.prepare('UPDATE ops_outbox SET attempts=1 WHERE id=? AND attempts=0 AND settled_at IS NULL AND payload_json=?').run(k,row.payload_json!).changes!==1)
       throw Error('configuration_admission_unavailable')
     })
    })
   }catch{if(signal.aborted)return}
   if(signal.aborted)return
   store.writeTx(tx=>{
    const generation=optIn(tx,k)?.q.expectedGeneration
    if(generation)tx.prepare(`UPDATE ops_outbox SET settled_at=? WHERE id=? AND settled_at IS NULL AND EXISTS(
     SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?)`).run(now(),k,generation)
   })
  }
 }
}
