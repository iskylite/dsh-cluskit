import {randomUUID} from 'node:crypto'
import {assertNoPhysicalHolds,boundNhcSourceIn,incidentRecheckFenceIn,nhcInbandScope} from '@cluskit/plugin-cluster-ledger'
import {assertAssistantDisplayIn,assertTaskAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {checkGeneration} from './nhc.ts'
import {repairBasisIn,type RepairProposal} from './incident-repair.ts'
import {assertRepairAccessIn,assertRepairBasisIn,checkKey,openRepairIn,repairReportIn,replaceKey,
 type ManualRepairScope,type RepairBasis} from './incident-manual-guard.ts'
import type {Incidents} from './incidents.ts'
import {servingDigest,servingId,type ServingTx as Tx} from './serving-contract.ts'
import type {ServingService} from './serving-service.ts'

type OwnerScope=Omit<ManualRepairScope,'ticketRef'|'profileId'>
type Command=ManualRepairScope & {requestKey:string;confirmed:true;previewDigest:string}
type Report=Omit<ManualRepairScope,'profileId'> & {requestKey:string;confirmed:true;waitId:string;partsReplaced:boolean}
type Lookup={sessionId:string;incidentId:string;requestKey:string}
type Store=Pick<OpsStore,'readTx'|'writeTx'>&Partial<Pick<OpsStore,'controlPlane'>>
const key=(x:string)=>{if(servingId(x).length>200)throw Error('invalid_repair_key');return x}
function owner(d:Tx,q:Lookup){
 const b=assertAssistantDisplayIn(d,servingId(q.sessionId))
 const r=d.prepare('SELECT * FROM incident_repair_requests WHERE request_key=? AND incident_id=?').get(key(q.requestKey),servingId(q.incidentId))
 if(!r)throw Error('incident_repair_not_found')
 assertTaskAssistantIn(d,q.sessionId,String(r.task_id))
 const plan=JSON.parse(String(r.plan_json)) as RepairBasis
 if(plan.assistantId!==b.assistantId)throw Error('incident_repair_owner_changed')
 return {r,plan}
}

export type WorkOrderReader={sessionId:string;taskId:string;expectedBindingRevision:number}
function repairStatusIn(d:Tx,q:Lookup){
 const {plan}=owner(d,q)
 const cur=d.prepare(`SELECT c.claimed_at,s.outcome AS sample,w.wait_id,p.report_key,p.replaced,z.verified_at,
   a.outcome,a.evidence_id,a.attempt_id,i.revision FROM incident_repair_requests r JOIN incidents i USING(incident_id)
   LEFT JOIN incident_repair_claims c USING(request_key) LEFT JOIN incident_repair_samples s USING(request_key)
   LEFT JOIN incident_manual_waits w USING(request_key) LEFT JOIN incident_repair_reports p USING(wait_id)
   LEFT JOIN incident_rechecks a ON a.incident_id=r.incident_id AND a.request_key='repair-check:'||p.report_key
   LEFT JOIN incident_repair_releases z ON z.wait_id=w.wait_id WHERE r.request_key=? ORDER BY p.rowid DESC LIMIT 1`).get(q.requestKey)
 return {requestKey:q.requestKey,incidentId:plan.incidentId,ticketRef:plan.ticketRef,taskId:plan.taskId,physicalKey:plan.physicalKey,
   waitId:cur?.wait_id??null,reportKey:cur?.report_key??null,revision:cur?.revision,attemptId:cur?.attempt_id??null,
   evidenceId:cur?.evidence_id??null,partsReplaced:cur?.replaced===1,restoreService:false,stage:cur?.verified_at!=null?'recheck_verified':
   cur?.outcome??(cur?.report_key?'awaiting_rediscovery':cur?.wait_id?'waiting_ticket':cur?.sample??(cur?.claimed_at!=null?'claimed_unknown':'queued'))}
}

// Detail and work order share one read transaction. Never accept a browser-
// supplied ticket or work key, expose the dispatch plan, or fall back to an
// earlier successful ticket when the latest one has an uncertain outcome.
export function manualRepairViewIn(d:Tx,incidentId:string,taskId:string|null,targetRef:string,scope:WorkOrderReader){
 const binding=assertAssistantDisplayIn(d,scope.sessionId)
 if(!taskId||taskId!==scope.taskId||binding.revision!==scope.expectedBindingRevision)throw Error('incident_repair_owner_changed')
 assertTaskAssistantIn(d,scope.sessionId,taskId)
 const latest=d.prepare(`SELECT r.*,g.recovery_generation,g.recovery_quarantine,a.physical_key AS current_key
  FROM incident_repair_requests r LEFT JOIN runtime_state g ON g.singleton=1 LEFT JOIN ops_assets a ON a.object_ref=r.target_ref
  WHERE r.incident_id=? ORDER BY r.rowid DESC LIMIT 1`).get(incidentId)
 if(!latest)return null
 const basis=JSON.parse(String(latest.plan_json)) as RepairBasis
 if(basis.taskId!==taskId||basis.targetRef!==targetRef||basis.incidentId!==incidentId||basis.taskId!==latest.task_id||
    basis.targetRef!==latest.target_ref||basis.physicalKey!==latest.physical_key||basis.ticketRef!==latest.ticket_ref||
    basis.expectedGeneration!==latest.generation)throw Error('incident_repair_binding_changed')
 const status=repairStatusIn(d,{sessionId:scope.sessionId,incidentId,requestKey:String(latest.request_key)})
 const open=openRepairIn(d,incidentId)
 if(open&&open.request_key!==latest.request_key)throw Error('incident_repair_binding_changed')
 const held=!!open?.hold_id&&open.released_at===null
 const historyOnly=latest.recovery_quarantine!==0||basis.expectedGeneration!==latest.recovery_generation||
  basis.physicalKey!==latest.current_key||basis.expectedBindingRevision!==binding.revision||basis.sessionId!==scope.sessionId
 return {ticketRef:status.ticketRef,physicalKey:status.physicalKey,generation:basis.expectedGeneration,
  stage:String(status.stage),historyOnly,blocked:!!open,held,partsReplaced:status.reportKey===null?null:status.partsReplaced}
}

// A manual work order is a local, persistent incident Wait, not permission to
// dispatch a repair Operation or to send a scheduler mutation. Only a daemon
// may sample a reviewed scheduler or run the ensuing independent NHC.
export class IncidentManualRepair {
 #closed=false
 #lifetime=new AbortController()
 #active:Promise<void>|undefined
 constructor(private readonly store:Store,private readonly incidents:Incidents,
  private readonly serving:Pick<ServingService,'manualSchedulerIn'|'manualSchedulerOptionsIn'|'sources'>,private readonly now:()=>number=Date.now){}

 private prepareOwnerIn(d:Tx,q:OwnerScope,priorKey?:string){
  const {sessionId,expectedBindingRevision,incidentId,expectedRevision,expectedGeneration}=q
  for(const id of [sessionId,incidentId])servingId(id)
  if(!Number.isSafeInteger(expectedGeneration)||checkGeneration(d,expectedGeneration)!==expectedGeneration)
   throw Error('stale_recovery_generation')
  const binding=assertAssistantDisplayIn(d,sessionId)
  if(binding.revision!==expectedBindingRevision)throw Error('incident_repair_owner_changed')
  const prior=openRepairIn(d,incidentId)
  if(prior?.request_key!==priorKey)throw Error('incident_repair_wait_pending')
  const row=d.prepare(`SELECT q.confirmed_hypothesis_id,json_extract(c.detail_json,'$.repairProposal') AS proposal
    FROM incidents i JOIN incident_qualification q USING(incident_id)
    JOIN incident_commands c ON c.incident_id=i.incident_id AND c.action='hypothesis' AND c.generation=?
      AND json_extract(c.detail_json,'$.hypothesisId')=q.confirmed_hypothesis_id
    JOIN incident_commands m ON m.incident_id=i.incident_id AND m.action='maintain' AND m.generation=c.generation
      AND m.revision=i.revision AND m.saved_at=q.maintained_at AND json_extract(m.detail_json,'$.hypothesisId')=q.confirmed_hypothesis_id
    WHERE i.incident_id=? AND i.revision=? AND i.current_step=3 AND i.status='maintenance'
      AND q.previous_state='in_service' AND q.replaced_at IS NULL AND q.recheck_attempt_id IS NULL`)
   .get(expectedGeneration,incidentId,expectedRevision)
  const now=this.now(),base=repairBasisIn(d,incidentId,now,'maintained')
  const proposal=row?.proposal?JSON.parse(String(row.proposal)) as RepairProposal:null
  // The only expected asset revision change is recording maintenance. A new
  // observation, rule revision, task amendment or generation needs new review.
  if(!base||!proposal||proposal.kind!=='manual_repair_v1'||proposal.hypothesisId!==row?.confirmed_hypothesis_id||
    base.generation!==expectedGeneration||base.assetRevision!==proposal.assetRevision+1||
    Object.entries(base).some(([k,v])=>k!=='assetRevision'&&v!==proposal[k as keyof RepairProposal]))throw Error('incident_repair_proposal_changed')
  const fence=incidentRecheckFenceIn(d,incidentId)
  if(!fence)throw Error('incident_task_not_active')
  assertNoPhysicalHolds(d,base.targetRef)
  this.incidents.assertOriginalIn(d,incidentId)
  const scope=nhcInbandScope(d,base.targetRef,now),t=scope.targets[0]
  if(!t||t.node!==base.targetRef||t.key!==base.physicalKey||scope.targets.length!==1||scope.uncovered.length)throw Error('incident_repair_target_changed')
  return {base,scope,t,fence,proposal}
 }
 private prepareIn(d:Tx,q:ManualRepairScope,priorKey?:string){
  const {sessionId,expectedBindingRevision,incidentId,expectedRevision,expectedGeneration,profileId,ticketRef}=q
  servingId(profileId);servingId(ticketRef)
  const {base,scope,t,fence,proposal}=this.prepareOwnerIn(d,q,priorKey)
  const read=this.serving.manualSchedulerIn(d,profileId)
  const plan:RepairBasis={sessionId,expectedBindingRevision,incidentId,expectedRevision,expectedGeneration,profileId,ticketRef,
    taskId:base.taskId,targetRef:base.targetRef,physicalKey:base.physicalKey,assistantId:base.assistantId,
    fence,originalOperationId:base.originalOperationId,hypothesisId:proposal.hypothesisId,proposalDigest:servingDigest(proposal),
    assetRevision:base.assetRevision,identity:t.identity,address:t.addr,readDigest:servingDigest(read),scopeDigest:scope.digest,
    nhcDigest:servingDigest(boundNhcSourceIn(d)??null)}
  assertRepairBasisIn(d,plan)
  return {plan,read}
 }
 // A choice is not authority. Re-evaluate the exact same guards on write;
 // never surface an executable id in incident detail, stale history or when
 // another owner/session/generation holds the ticket.
 options(q:OwnerScope & {taskId:string;discoveryLeaseId?:string;expectedWaitId?:string;expectedReportKey?:string}){
  return this.store.readTx(d=>{
   const {sessionId,incidentId,taskId,expectedGeneration,expectedBindingRevision,expectedRevision}=q
   const binding=assertAssistantDisplayIn(d,servingId(sessionId))
   if(binding.revision!==expectedBindingRevision)throw Error('incident_repair_owner_changed')
   assertTaskAssistantIn(d,sessionId,servingId(taskId))
   if(!Number.isSafeInteger(expectedGeneration)||checkGeneration(d,expectedGeneration)!==expectedGeneration)throw Error('stale_recovery_generation')
   const i=d.prepare(`SELECT i.target_ref,a.physical_key,i.revision FROM incidents i JOIN ops_assets a ON a.object_ref=i.target_ref
    WHERE i.incident_id=? AND i.task_id=? AND i.current_step IN (3,4) AND i.status<>'closed'`).get(servingId(incidentId),taskId)
   if(!i||i.revision!==expectedRevision)throw Error('stale_incident_revision')
   const target={targetRef:String(i.target_ref),physicalKey:String(i.physical_key)}
   const latest=manualRepairViewIn(d,incidentId,taskId,target.targetRef,q)
   if(latest?.historyOnly)throw Error('incident_repair_binding_changed')
   // Compare a supplied *existing* lease to the exact current ticket. This
   // read never selects a new scan, accepts a report or grants a permit.
   if(['discoveryLeaseId','expectedWaitId','expectedReportKey'].some(k=>Object.hasOwn(q,k))){
    const waitId=servingId(q.expectedWaitId),reportKey=key(servingId(q.expectedReportKey))
    const leaseId=servingId(q.discoveryLeaseId)
    if(!latest?.held||latest.stage!=='awaiting_rediscovery'||openRepairIn(d,incidentId)?.wait_id!==waitId)
     throw Error('incident_repair_wait_pending')
    const report=repairReportIn(d,waitId)
    if(!report||report.report_key!==reportKey||Number(report.incident_revision)+Number(report.replaced)!==expectedRevision||
      d.prepare('SELECT 1 FROM incident_commands WHERE request_key=?').get(checkKey(reportKey)))
     throw Error('incident_repair_report_required')
    this.incidents.assertOriginalIn(d,incidentId)
    const pin=assertRepairAccessIn(d,incidentId,target.targetRef,{waitId,reportKey},'check',checkKey(reportKey),this.now())
    if(!pin||pin.leaseId!==leaseId)throw Error('incident_repair_rediscovery_required')
    return {...target,profiles:[],report:null,discoveryPreview:{waitId,reportKey,...pin,authorized:false}}
   }
   if(!latest?.blocked){
    this.prepareOwnerIn(d,q)
    return {...target,profiles:this.serving.manualSchedulerOptionsIn(d),report:null}
   }
   if(!latest.held||!['waiting_ticket','unhealthy'].includes(latest.stage))return {...target,profiles:[],report:null}
   const open=openRepairIn(d,incidentId)!,waitId=servingId(open.wait_id),requestKey=key(String(open.request_key))
   const {plan}=owner(d,{sessionId,incidentId,requestKey})
   this.reportableIn(d,{...q,ticketRef:latest.ticketRef},plan,waitId)
   return {...target,profiles:[],report:{requestKey,waitId,ticketRef:latest.ticketRef,physicalKey:target.physicalKey}}
  })
 }
 private reportableIn(d:Tx,q:OwnerScope & {ticketRef:string},plan:RepairBasis,waitId:string){
  if(plan.sessionId!==q.sessionId||plan.expectedBindingRevision!==q.expectedBindingRevision||plan.ticketRef!==q.ticketRef||
     plan.expectedGeneration!==q.expectedGeneration||openRepairIn(d,q.incidentId)?.wait_id!==waitId)
    throw Error('incident_repair_binding_changed')
  assertRepairBasisIn(d,plan)
  this.incidents.assertOriginalIn(d,q.incidentId)
  const previous=repairReportIn(d,waitId)
  if(previous&&!d.prepare(`SELECT 1 FROM incident_rechecks a JOIN incident_qualification q USING(incident_id)
   WHERE a.attempt_id=q.recheck_attempt_id AND a.incident_id=? AND a.request_key=? AND a.outcome='unhealthy'
     AND a.generation=? AND a.evidence_id IS NOT NULL AND a.revision+1=?`)
   .get(q.incidentId,checkKey(String(previous.report_key)),q.expectedGeneration,q.expectedRevision))
     throw Error('incident_repair_report_pending')
  if(!d.prepare('SELECT 1 FROM incidents WHERE incident_id=? AND revision=?').get(q.incidentId,q.expectedRevision)||
   !previous&&q.expectedRevision!==plan.expectedRevision)throw Error('stale_incident_revision')
  const now=this.now()
  const w=d.prepare("SELECT opened_at FROM incident_manual_waits w JOIN physical_holds h USING(hold_id) WHERE w.wait_id=? AND h.holder_kind='maintenance' AND h.holder_ref=w.wait_id AND h.generation=? AND h.physical_key=? AND h.object_ref=? AND h.released_at IS NULL").get(waitId,q.expectedGeneration,plan.physicalKey,plan.targetRef)
  if(!w)throw Error('incident_repair_hold_changed')
  if(now<Number(w.opened_at))throw Error('incident_repair_clock_invalid')
  return now
 }
 preview(q:ManualRepairScope){
  return this.store.readTx(d=>{
   const {plan}=this.prepareIn(d,q)
   return {plan,previewDigest:servingDigest(plan),action:'observe_drain_then_wait',deviceWrite:false,restoreService:false}
  })
 }
 begin(q:Command){
  const requestKey=key(q.requestKey)
  if(q.confirmed!==true)throw Error('incident_repair_confirmation_required')
  this.store.writeTx(d=>{
   const old=d.prepare('SELECT input_digest FROM incident_repair_requests WHERE request_key=?').get(requestKey)
   if(old){
    owner(d,q)
    if(old.input_digest!==servingDigest(q))throw Error('request_key_conflict')
    return
   }
   const {plan}=this.prepareIn(d,q)
   if(servingDigest(plan)!==q.previewDigest)throw Error('incident_repair_preview_changed')
   d.prepare('INSERT INTO incident_repair_requests VALUES(?,?,?,?,?,?,?,?,?,?)').run(requestKey,plan.incidentId,
    plan.taskId,plan.targetRef,plan.physicalKey,plan.ticketRef,plan.expectedGeneration,servingDigest(q),JSON.stringify(plan),this.now())
  })
  return this.status({sessionId:q.sessionId,incidentId:q.incidentId,requestKey})
 }
 report(q:Report){
  const reportKey=key(q.requestKey),waitId=servingId(q.waitId)
  if(q.confirmed!==true||typeof q.partsReplaced!=='boolean')throw Error('incident_repair_confirmation_required')
  const requestKey=this.store.writeTx(d=>{
   const w=d.prepare('SELECT * FROM incident_manual_waits WHERE wait_id=?').get(waitId)
   if(!w)throw Error('incident_repair_wait_missing')
   const id=String(w.request_key),{plan}=owner(d,{...q,requestKey:id})
   const old=d.prepare('SELECT * FROM incident_repair_reports WHERE report_key=?').get(reportKey)
   if(old){
    if(old.wait_id!==waitId||old.input_digest!==servingDigest(q))throw Error('request_key_conflict')
    return id
   }
   const now=this.reportableIn(d,q,plan,waitId)
   d.prepare('INSERT INTO incident_repair_reports VALUES(?,?,?,?,?,?)')
    .run(reportKey,waitId,q.expectedRevision,servingDigest(q),q.partsReplaced?1:0,now)
   return id
  })
  return this.status({sessionId:q.sessionId,incidentId:q.incidentId,requestKey})
 }
 status(q:Lookup){return this.store.readTx(d=>repairStatusIn(d,q))}
 private scheduleObserve(){
  if(this.store.controlPlane?.role==='ui'||this.#closed)return
  const prev=this.#active??Promise.resolve()
  const next:Promise<void>=prev.then(()=>this.#closed?undefined:this.observe()).catch(()=>{}).finally(()=>{if(this.#active===next)this.#active=undefined})
  this.#active=next
 }
 retryDrainSample(q:OwnerScope & {requestKey?:string}){
  if(q.requestKey!==undefined)key(q.requestKey)
  const nextKey=this.store.writeTx(d=>{
   const {sessionId,expectedBindingRevision,incidentId,expectedRevision,expectedGeneration}=q
   for(const id of [sessionId,incidentId])servingId(id)
   if(!Number.isSafeInteger(expectedGeneration)||checkGeneration(d,expectedGeneration)!==expectedGeneration)
    throw Error('stale_recovery_generation')
   const binding=assertAssistantDisplayIn(d,sessionId)
   if(binding.revision!==expectedBindingRevision)throw Error('incident_repair_owner_changed')
   const open=openRepairIn(d,incidentId)
   if(!open)throw Error('incident_repair_not_found')
   if(open.wait_id!=null)throw Error('incident_repair_wait_pending')
   const sample=d.prepare('SELECT outcome FROM incident_repair_samples WHERE request_key=?').get(String(open.request_key))
   if(!sample||sample.outcome!=='unknown')throw Error('incident_repair_wait_pending')
   const {plan}=owner(d,{sessionId,incidentId,requestKey:String(open.request_key)})
   if(plan.sessionId!==sessionId||plan.expectedBindingRevision!==expectedBindingRevision||plan.expectedGeneration!==expectedGeneration)
    throw Error('incident_repair_binding_changed')
   if(!d.prepare('SELECT 1 FROM incidents WHERE incident_id=? AND revision=?').get(incidentId,expectedRevision)||expectedRevision!==plan.expectedRevision)
    throw Error('stale_incident_revision')
   const {plan:revalidated}=this.prepareIn(d,plan,String(open.request_key))
   if(servingDigest(revalidated)!==servingDigest(plan))throw Error('incident_repair_preview_changed')
   const nextKey='retry-drain:'+randomUUID()
   d.prepare('INSERT INTO incident_repair_requests VALUES(?,?,?,?,?,?,?,?,?,?)').run(
    nextKey,plan.incidentId,plan.taskId,plan.targetRef,plan.physicalKey,plan.ticketRef,plan.expectedGeneration,
    servingDigest({retryOf:String(open.request_key),requestKey:nextKey}),JSON.stringify(plan),this.now(),
   )
   return nextKey
  })
  this.scheduleObserve()
  return this.status({sessionId:q.sessionId,incidentId:q.incidentId,requestKey:nextKey})
 }
 private async observe(){
  const row=this.store.writeTx(d=>{
   const r=d.prepare(`SELECT r.* FROM incident_repair_requests r
    LEFT JOIN incident_repair_claims c USING(request_key) WHERE c.request_key IS NULL
    AND r.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
    ORDER BY r.rowid LIMIT 1`).get()
   if(r)d.prepare('INSERT INTO incident_repair_claims VALUES(?,?)').run(r.request_key!,this.now())
   return r
  })
  if(!row)return
  const b=JSON.parse(String(row.plan_json)) as RepairBasis,requestKey=String(row.request_key)
  const revalidate=(d:Tx)=>{
   if(this.#closed)throw Error('incident_repair_closed')
   const {plan,read}=this.prepareIn(d,b,requestKey)
   if(servingDigest(plan)!==servingDigest(b))throw Error('incident_repair_preview_changed')
   return read
  }
  const check=()=>this.store.readTx(revalidate)
  let sent=false
  try{
   const read=check(),notBefore=this.now()
   sent=true
   const sample=await this.serving.sources.read(read.scheduler,{objectRef:b.targetRef,physicalKey:b.physicalKey,address:b.address,
    requestKey:'repair-drain:'+requestKey,notBefore,maxAgeMs:read.maxSampleAgeMs},check,this.#lifetime.signal)
   this.store.writeTx(d=>{
    revalidate(d)
    const now=this.now()
    if(!('drained' in sample)||sample.objectRef!==b.targetRef||sample.physicalKey!==b.physicalKey||
      sample.observedAt<notBefore||sample.observedAt>now||now-sample.observedAt>read.maxSampleAgeMs||
      servingDigest(sample.source)!==servingDigest(read.scheduler))throw Error('incident_repair_drain_invalid')
    const drained=sample.drained===true&&sample.serving===false
    d.prepare('INSERT INTO incident_repair_samples VALUES(?,?,?,?)').run(requestKey,drained?'drained':'not_drained',JSON.stringify(sample),now)
    if(!drained)return
    const waitId='manual-repair:'+randomUUID(),holdId=randomUUID()
    d.prepare("INSERT INTO physical_holds VALUES(?,?,?,'maintenance',?,?,?,NULL)").run(holdId,b.physicalKey,b.targetRef,waitId,b.expectedGeneration,now)
    d.prepare('INSERT INTO incident_manual_waits VALUES(?,?,?,?)').run(waitId,requestKey,holdId,now)
   })
  }catch{
   // Even on restart a claim never causes another read. No drain is inferred
   // from a missing reply; a claimed but unsettled row remains visible.
   this.store.writeTx(d=>{
    if(d.prepare('SELECT 1 FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0 AND recovery_generation=?').get(b.expectedGeneration)&&
       !d.prepare('SELECT 1 FROM incident_repair_samples WHERE request_key=?').get(requestKey))
     d.prepare('INSERT INTO incident_repair_samples VALUES(?,?,?,?)').run(requestKey,sent?'unknown':'withdrawn','null',this.now())
   })
  }
 }
 private async verify(){
  const pending=this.store.readTx(d=>d.prepare(`SELECT p.*,r.plan_json,i.revision FROM incident_manual_waits w
   JOIN incident_repair_requests r USING(request_key) JOIN incident_repair_reports p USING(wait_id)
   JOIN incidents i ON i.incident_id=r.incident_id
   WHERE r.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
    AND NOT EXISTS(SELECT 1 FROM incident_repair_releases WHERE wait_id=w.wait_id)
    AND NOT EXISTS(SELECT 1 FROM incident_commands WHERE request_key='repair-check:'||p.report_key)
    AND p.rowid=(SELECT max(rowid) FROM incident_repair_reports WHERE wait_id=w.wait_id)
   ORDER BY p.rowid`).all())
  for(const p of pending){
   if(this.#closed)return
   const b=JSON.parse(String(p.plan_json)) as RepairBasis,reportKey=String(p.report_key)
   const permit={reportKey,waitId:String(p.wait_id)}
   const args={incidentId:b.incidentId,expectedGeneration:b.expectedGeneration,expectedRevision:Number(p.revision)}
   try{
    if(p.replaced===1&&p.revision===p.incident_revision){
     this.incidents.recordReplacement({...args,requestKey:replaceKey(reportKey),note:'人工维修申报换件；原受影响资格须重新核验'},permit)
     continue
    }
    if(p.revision!==Number(p.incident_revision)+Number(p.replaced))continue
    await this.incidents.recheck({...args,requestKey:checkKey(reportKey),note:'工单回报后独立复检，不代表业务已恢复'},permit)
   }catch(e){
    // No fresh discovery (or an identity mismatch) leaves the exact
    // reservation in place. Never create a second key when an attempt exists.
    if(!(e instanceof Error)||! /^(?:incident_|nhc_|stale_|recovery_|assistant_|hold_conflict)/.test(e.message))throw e
   }
  }
 }
 async tick(){
  if(this.store.controlPlane?.role==='ui'||this.#closed)return
  if(this.#active)return this.#active
  this.#active=Promise.all([this.observe(),this.verify()]).then(()=>{}).finally(()=>{this.#active=undefined})
  return this.#active
 }
 async close(){
  this.#closed=true
  this.#lifetime.abort()
  await this.#active
 }
}
