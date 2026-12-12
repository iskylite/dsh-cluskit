import {createHash} from 'node:crypto'
import {currentConfigurationPostcheckIn,type ActionOriginalKey,type ActionBindingRef,type ActionAuthority,type ActionPreparedValidator,type OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {ConfigurationAudit,ConfigReadPin} from './config-audit.ts'
import {readConfigurationLedgerTransitionIn} from './config-change-ledger-transition.ts'
import type {RetainedConfigurationDraft} from './config-change-preflight.ts'
import {configurationOriginalMatches,collectConfigurationProbe,readConfigurationOriginalIn,type ChangeOperation,type ChangeExit} from './config-change-progress.ts'
import type {ServingReadPin,ServingReadSources} from './serving-probe.ts'

type Member=RetainedConfigurationDraft['plan']['draft']['batches'][number]['targets'][number]
type ReviewedVersion=Awaited<ReturnType<ConfigurationAudit['run']>>
type Scope={objectRef:string;physicalKey:string;configurationRevision:string;address:string;generation:number;topologyRevision:number}
/** The post-write configuration revision is supplied by the trusted continuation
 * after its own Ledger commit, never by UI, Worker or the remote probe. */
export type ConfigurationRevisionTransition={recordedAt:number;newConfigurationRevision:string;originalExitReceipt:string;operationId:string;artifactSha256:string;versionCatalogDigest:string;ledgerInvalidationId?:string}
type PlanWitness={draft:RetainedConfigurationDraft;member:Member;original:ActionOriginalKey;operation:ChangeOperation;exit:ChangeExit;transition:ConfigurationRevisionTransition;binding:ActionBindingRef}
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)
const time=(v:number)=>Number.isSafeInteger(v)&&v>0
const digest=(x:unknown)=>createHash('sha256').update(canonicalMcpJson(x)).digest('hex')
function exactExit(o:ChangeOperation,e:ChangeExit){
 return o.state==='completed'&&e.outcome==='completed'&&e.remoteExitVerified===true&&!!e.receiptRef&&
  o.operationId===e.operationId&&o.providerId===e.providerId&&o.providerRevision===e.providerRevision&&o.requestKey===e.requestKey&&
  !!o.remoteJobId?.trim()&&o.remoteJobId===e.remoteJobId&&time(o.startedAt)&&time(e.recordedAt)&&e.recordedAt>=o.startedAt
}
function assertTransition(q:PlanWitness,s:Scope,now:number,maxAgeMs:number){
 const {draft,member,operation,original,exit,transition,binding}=q
 const plan=draft.plan,origin={objectRef:member.objectRef,physicalKey:member.physicalKey,configurationRevision:member.configurationRevision,generation:plan.generation,previewDigest:plan.previewDigest}
 const frozenPreflight=original.frozen.domainPreflight
 const planned=plan.draft.batches.flatMap(b=>b.targets).find(m=>m.objectRef===member.objectRef)
 if(!planned||digest(planned)!==digest(member)||!configurationOriginalMatches(original,{operationId:operation.operationId,target:origin,binding,requestKey:operation.requestKey})||
    original.providerId!==operation.providerId||original.providerRevision!==operation.providerRevision||
    original.remoteJobId!==operation.remoteJobId||original.state!=='completed'||!exactExit(operation,exit)||
    transition.operationId!==operation.operationId||transition.originalExitReceipt!==exit.receiptRef||
    transition.artifactSha256!==plan.draft.artifact.sha256||!frozenPreflight||typeof frozenPreflight!=='object'||Array.isArray(frozenPreflight)||
    frozenPreflight.artifactSha256!==transition.artifactSha256||!sha(transition.versionCatalogDigest)||
    !sha(frozenPreflight.installProofDigest)||frozenPreflight.versionCatalogDigest!==transition.versionCatalogDigest||
    !time(transition.recordedAt)||transition.recordedAt<exit.recordedAt||!time(now)||transition.recordedAt>now||
    !time(maxAgeMs)||maxAgeMs>300000||now-transition.recordedAt>maxAgeMs)
  throw Error('configuration_postcheck_original_unproved')
 if(s.generation!==plan.generation||s.topologyRevision!==plan.draft.topologyRevision||s.objectRef!==member.objectRef||s.physicalKey!==member.physicalKey||
    !sha(transition.newConfigurationRevision)||transition.newConfigurationRevision===member.configurationRevision||
    (frozenPreflight.configurationRevisionPolicy==='ledger_after_verified_exit_v1'
     ? !/^configuration-action:[a-f0-9]{64}$/u.test(transition.ledgerInvalidationId??'')||
       frozenPreflight.expectedVersionsDigest!==digest(Object.fromEntries(member.changes.map(c=>[c.field,c.to])))
     : frozenPreflight.expectedConfigurationRevision!==transition.newConfigurationRevision)||
    s.configurationRevision!==transition.newConfigurationRevision||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/u.test(s.address))
  throw Error('configuration_postcheck_revision_unproved')
}
type VersionRead=Parameters<NonNullable<Parameters<ConfigurationAudit['run']>[6]>>[0]
function checkVersions(result:ReviewedVersion,q:PlanWitness,s:Scope,now:number,maxAgeMs:number,read?:VersionRead){
 const row=result.report.rows[0]
 if(result.report.rows.length!==1||result.generation!==s.generation||result.report.topologyRevision!==s.topologyRevision||
    !time(result.evaluatedAt)||result.evaluatedAt>now||!row||row.objectRef!==s.objectRef||
    row.physicalKey!==s.physicalKey||row.configurationRevision!==s.configurationRevision||row.cells.length!==q.member.changes.length)
  throw Error('configuration_postcheck_versions_unproved')
 if(result.failures.length===1&&result.failures[0]!.objectRef===s.objectRef&&
    (result.failures[0]!.reason==='source_unavailable'||read?.kind==='unavailable')&&row.unavailable==='not_observed')
  return {outcome:'versions_unavailable' as const,versionObservedAt:null}
 if(result.failures.length||row.unavailable)throw Error('configuration_postcheck_versions_unproved')
 let versionObservedAt=read?.kind==='observed'?read.observedAt:undefined,different=false,missing=false
 for(const change of q.member.changes){
  const c=row.cells.find(cell=>cell.field===change.field)
  if(!c||c.expected!==change.to)throw Error('configuration_postcheck_versions_unproved')
  if(c.state==='unknown'&&c.reason==='field_missing'&&read?.kind==='observed'){missing=true;continue}
  if(!c.evidence||c.evidence.sourceRef!==q.transition.versionCatalogDigest||!sha(c.evidence.receiptDigest)||
     read?.kind==='observed'&&read.receiptDigest!==c.evidence.receiptDigest||
     versionObservedAt!==undefined&&versionObservedAt!==c.evidence.observedAt||
     typeof c.observed!=='string'||c.state!==(c.observed===change.to?'matches':'different'))
   throw Error('configuration_postcheck_versions_unproved')
  versionObservedAt=c.evidence.observedAt
  if(c.state==='different')different=true
 }
 if(versionObservedAt===undefined||!time(versionObservedAt)||versionObservedAt<q.transition.recordedAt||
    versionObservedAt>result.evaluatedAt||now-versionObservedAt>maxAgeMs||
    (!missing&&!different&&result.report.compliant!==true))throw Error('configuration_postcheck_versions_unproved')
 const outcome=different?'versions_different' as const:missing?'versions_missing' as const:'matched' as const
 return {outcome,versionObservedAt}
}

/** Internal composition only. Both results come from reviewed adapters, not
 * caller booleans. No Operation, approval, release or start is issued. */
async function observeConfigurationPostcheck(ports:{audit:Pick<ConfigurationAudit,'run'>;serving:ServingReadSources;current:()=>Scope;now:()=>number},
 q:PlanWitness&{versions:ConfigReadPin;business:ServingReadPin;maxAgeMs:number;requestKey:string},signal?:AbortSignal){
 signal?.throwIfAborted()
 const frozen=ports.current(),stamp=digest(frozen),guard=()=>{
  if(digest(ports.current())!==stamp)throw Error('configuration_postcheck_scope_changed')
  assertTransition(q,frozen,ports.now(),q.maxAgeMs)
 }
 guard()
 if(q.business.parser!=='cluskit_serving_probe_v1'||q.business.catalogDigest!==q.draft.evidence.probeCatalog||
    q.versions.catalogDigest!==q.transition.versionCatalogDigest||
    q.versions.selection.connectionId===q.business.selection.connectionId&&q.versions.selection.toolName===q.business.selection.toolName)
  throw Error('configuration_postcheck_source_changed')
 const expected=Object.fromEntries(q.member.changes.map(change=>[change.field,change.to]))
 let read:VersionRead|undefined
 const attemptedAt=ports.now()
 const versions=await ports.audit.run({pin:q.versions,targetRefs:[frozen.objectRef],
  baseline:{id:q.draft.plan.draft.baseline.id,version:q.draft.plan.draft.baseline.version,expected},maxAgeMs:q.maxAgeMs},
  signal,undefined,undefined,guard,undefined,fact=>{read=fact})
 guard()
 const facts=checkVersions(versions,q,frozen,ports.now(),q.maxAgeMs,read)
 const result={objectRef:frozen.objectRef,physicalKey:frozen.physicalKey,fromConfigurationRevision:q.member.configurationRevision,
  configurationRevision:frozen.configurationRevision,operationId:q.operation.operationId,exitReceiptRef:q.exit.receiptRef,
  reportDigest:versions.report.reportDigest,versionObservedAt:facts.versionObservedAt,deviceActionAuthorized:false as const,
  probeCatalog:q.business.catalogDigest,versionCatalog:q.versions.catalogDigest}
 // The immutable table's ordering key is the observation time when known;
 // for lost replies it is the local attempt start, never a fabricated remote timestamp.
 if(facts.outcome!=='matched'){
  const effectiveAt=facts.versionObservedAt??attemptedAt
  const receipt={...result,outcome:facts.outcome,healthy:null,probeDigest:null,observedAt:null,
   attemptedAt,effectiveAt,freshUntil:effectiveAt+q.maxAgeMs}
  return {...receipt,evidenceDigest:digest(receipt)}
 }
 const probeStart=ports.now()
 let unavailable=false
 const probe=await collectConfigurationProbe(ports.serving,{scope:{objectRef:frozen.objectRef,physicalKey:frozen.physicalKey,
  configurationRevision:frozen.configurationRevision,generation:frozen.generation,previewDigest:q.draft.plan.previewDigest},
  pin:q.business,catalog:q.business.catalogDigest,operation:q.operation,exit:q.exit,
  read:{objectRef:frozen.objectRef,physicalKey:frozen.physicalKey,address:frozen.address,notBefore:q.transition.recordedAt,maxAgeMs:q.maxAgeMs,requestKey:q.requestKey}},
  guard,signal,()=>{unavailable=true}).catch(error=>{
   if(!unavailable)throw error
   signal?.throwIfAborted()
   return null
  })
 guard()
 checkVersions(versions,q,frozen,ports.now(),q.maxAgeMs,read)
 if(probe&&ports.now()-probe.observedAt>q.maxAgeMs)throw Error('configuration_postcheck_business_unhealthy')
 const effectiveAt=probe?.observedAt??probeStart
 const receipt={...result,probeDigest:probe?.receiptDigest??null,healthy:probe?.healthy??null,
  observedAt:probe?.observedAt??null,attemptedAt:probeStart,effectiveAt,
  outcome:!probe?'business_unavailable' as const:probe.healthy?'verified' as const:'business_unhealthy' as const,
  freshUntil:Math.min(effectiveAt,facts.versionObservedAt)+q.maxAgeMs}
 return {...receipt,evidenceDigest:digest(receipt)}
}

type RecordTx=Parameters<ActionPreparedValidator>[0]
type RecordRequest={sessionId:string;draftKey:string;objectRef:string;operationId:string;originalRequestKey:string;requestKey:string;maxAgeMs:number;versions:ConfigReadPin;business:ServingReadPin}
type Recorded=Awaited<ReturnType<typeof observeConfigurationPostcheck>>
function verified<T extends {receipt:Recorded}>(result:T){
 if(result.receipt.outcome==='business_unavailable')throw Error('configuration_postcheck_business_unavailable')
 if(result.receipt.outcome==='business_unhealthy')throw Error('configuration_postcheck_business_unhealthy')
 if(result.receipt.outcome!=='verified'||result.receipt.healthy!==true)throw Error('configuration_postcheck_versions_unproved')
 return result
}
export async function collectConfigurationPostcheck(...args:Parameters<typeof observeConfigurationPostcheck>){
 return verified({receipt:await observeConfigurationPostcheck(...args)}).receipt
}

/** Both observation and consumption must belong to the same live approval.
 * Recheck at commit, not just before waiting for the two readers. */
export function authorizedConfigurationMemberIn(tx:RecordTx,authority:Pick<ActionAuthority,'configurationOriginalIn'>,
 saved:{receiptKey:string;assistantId:string;draft:RetainedConfigurationDraft},m:Member,batchNo:number,now:number){
 const {plan,evidence}=saved.draft
 const step=tx.prepare(`SELECT s.operation_id,s.step_revision,p.revision,p.control_revision,a.head_revision,a.plan_id
    FROM configuration_steps s JOIN configuration_plans p USING(configuration_plan_id)
    JOIN action_plans a ON a.configuration_plan_id=p.configuration_plan_id AND a.task_id=p.task_id
    JOIN action_operation_links l ON l.operation_id=s.operation_id
    JOIN action_mandates am ON am.mandate_id=l.action_mandate_id AND am.step_execution_id=l.step_execution_id
    JOIN work_mandates wm ON wm.mandate_id=json_extract(am.body_json,'$.workMandateId') AND wm.task_id=p.task_id
    JOIN tasks t ON t.id=p.task_id AND t.current_contract_revision=wm.contract_revision AND t.control_intent='run'
     AND t.control_revision=json_extract(l.frozen_json,'$.controlRevision') AND t.status NOT IN ('completed','cancelled')
    WHERE p.draft_receipt_key=? AND p.generation=? AND p.evidence_digest=? AND s.object_ref=? AND s.batch_no=?
     AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals WHERE review_id=am.review_id)
     AND NOT EXISTS(SELECT 1 FROM work_mandate_revocations WHERE mandate_id=wm.mandate_id)`)
    .get(saved.receiptKey,plan.generation,evidence.evidenceDigest,m.objectRef,batchNo)
 if(!step?.operation_id)throw Error('configuration_change_predecessor_unverified')
 const original=authority.configurationOriginalIn(tx,String(step.operation_id)),f=original.frozen
 const object={...m,generation:plan.generation,previewDigest:plan.previewDigest}
 const {operation,exit}=readConfigurationOriginalIn(tx,original,{operationId:original.operationId,requestKey:f.requestKey,target:object,binding:evidence.binding.bindingRef})
 if(!exit||operation.state!=='completed'||f.assistantId!==saved.assistantId||f.expiresAt<=now||
      f.domain?.kind!=='configuration'||f.domain.planRevision!==step.revision||f.domain.planControlRevision!==step.control_revision||
      f.domain.stepRevision!==step.step_revision||f.planId!==step.plan_id||f.planVersion!==step.head_revision||
      f.operationId!==original.operationId||f.generation!==plan.generation||f.providerId!==original.providerId||f.providerRevision!==original.providerRevision||
      f.providerId!==evidence.binding.providerId||f.providerRevision!==evidence.binding.providerRevision||
      f.bindingAuthorizationEpoch!==evidence.binding.authorizationEpoch)throw Error('configuration_change_predecessor_unverified')
 return {original,operation,exit,object}
}
/** Use observation time, not arrival order. A negative ties ahead of a
 * positive; expiry must never turn an older positive into current evidence.
 * Old records without a provable lifetime remain history, not a green batch. */
export function readPriorPostcheckIn(tx:RecordTx,draftKey:string,transition:ReturnType<typeof readConfigurationLedgerTransitionIn>,
 probeCatalog:string,now:number){
 const t=transition
 const row=currentConfigurationPostcheckIn(tx,t.operationId,t.generation,now)
 if(!row||row.draft_receipt_key!==draftKey||t.state!=='recorded'||t.recordedAt===null||row.generation!==t.generation||
    row.object_ref!==t.objectRef||row.physical_key!==t.physicalKey||row.from_revision!==t.priorConfigurationRevision||
    row.configuration_revision!==t.configurationRevision||'ops-effect-receipt:'+String(row.exit_receipt_id)!==t.originalExitReceipt||
    Number(row.observed_at)<t.recordedAt||Number(row.recorded_at)>now)throw Error('configuration_change_predecessor_unverified')
 const {evidenceDigest,...proof}=JSON.parse(String(row.evidence_json)) as Recorded
 if(proof.observedAt===null||proof.versionObservedAt===null||proof.versionObservedAt<t.recordedAt||proof.healthy!==true||digest(proof)!==evidenceDigest||proof.operationId!==t.operationId||proof.exitReceiptRef!==t.originalExitReceipt||
    proof.objectRef!==t.objectRef||proof.physicalKey!==t.physicalKey||proof.fromConfigurationRevision!==t.priorConfigurationRevision||
    proof.configurationRevision!==t.configurationRevision||proof.observedAt!==row.observed_at||!sha(proof.reportDigest)||!sha(proof.probeDigest)||
    proof.versionCatalog!==t.versionCatalogDigest||proof.probeCatalog!==probeCatalog||!time(proof.freshUntil)||
    proof.freshUntil>proof.observedAt+300000||proof.freshUntil<now)throw Error('configuration_change_predecessor_unverified')
 return {...proof,observedAt:proof.observedAt,probeDigest:proof.probeDigest}
}
const key=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(value)
/** Only a typed continuation may call this. It must load the authorized
 * revision transition with its own transactional reader; there is no RPC
 * accepting a transition or a success bit. */
export async function recordConfigurationPostcheck(ports:{
 store:Pick<OpsStore,'readTx'|'writeTx'|'controlPlane'>;authority:Pick<ActionAuthority,'configurationOriginalIn'|'configurationDraftIn'|'reviewConfigurationBindingIn'>
 audit:Pick<ConfigurationAudit,'run'|'gateway'>;serving:ServingReadSources;now:()=>number;
 currentIn:(d:RecordTx,objectRef:string)=>Scope;
 },input:RecordRequest,signal?:AbortSignal){
 if(ports.store.controlPlane?.role==='ui')throw Error('configuration_postcheck_daemon_required')
 const q=structuredClone(input)
 if(![q.sessionId,q.draftKey,q.objectRef,q.operationId,q.originalRequestKey,q.requestKey].every(key)||
    !time(q.maxAgeMs)||q.maxAgeMs>300000)throw Error('invalid_configuration_postcheck_request')
 const intent=digest({objectRef:q.objectRef,operationId:q.operationId,originalRequestKey:q.originalRequestKey,
  maxAgeMs:q.maxAgeMs,versions:q.versions,business:q.business})
 const draftIn=(d:RecordTx)=>{
  const found=ports.authority.configurationDraftIn<RetainedConfigurationDraft>(d,{sessionId:q.sessionId,requestKey:q.draftKey})
  if(!found)throw Error('configuration_change_draft_unavailable')
  return found
 }
 const prior=(d:RecordTx,id:string)=>{
  const row=d.prepare('SELECT intent_digest,evidence_json FROM configuration_postchecks WHERE postcheck_id=?').get(id)
  if(!row)return null
  if(row.intent_digest!==intent)throw Error('configuration_request_key_conflict')
  return JSON.parse(String(row.evidence_json)) as Recorded
 }
 const readIn=(d:RecordTx)=>{
  const found=draftIn(d),draft=found.draft,batch=draft.plan.draft.batches.find(b=>b.targets.some(m=>m.objectRef===q.objectRef))
  const member=batch?.targets.find(m=>m.objectRef===q.objectRef)
  if(!member||!batch)throw Error('configuration_postcheck_scope_changed')
  const {original,operation,exit}=authorizedConfigurationMemberIn(d,ports.authority,found,member,batch.batch,ports.now())
  const binding=draft.evidence.binding.bindingRef,live=ports.authority.reviewConfigurationBindingIn(d,q.sessionId,binding)
  if(original.operationId!==q.operationId||original.requestKey!==q.originalRequestKey||
     live.authorizationEpoch!==draft.evidence.binding.authorizationEpoch||live.providerId!==original.providerId||
     live.providerRevision!==original.providerRevision||digest(live.bindingRef)!==digest(binding))
   throw Error('configuration_postcheck_original_unproved')
  if(digest(ports.audit.gateway.servingReadCatalogIn(d,q.versions.selection,q.versions.revision))!==q.versions.catalogDigest||
     digest(ports.serving.previewIn(d,q.business))!==digest(q.business)||
     member.changes.some(c=>c.evidence.sourceRef!==q.versions.catalogDigest))throw Error('configuration_postcheck_source_changed')
  const recorded=readConfigurationLedgerTransitionIn(d,ports.authority,q,ports.now())
  if(recorded.state!=='recorded'||recorded.recordedAt===null)throw Error('configuration_postcheck_revision_unproved')
  const transition:ConfigurationRevisionTransition={recordedAt:recorded.recordedAt,newConfigurationRevision:recorded.configurationRevision,
   originalExitReceipt:recorded.originalExitReceipt,operationId:recorded.operationId,artifactSha256:recorded.artifactSha256,
   versionCatalogDigest:recorded.versionCatalogDigest,ledgerInvalidationId:recorded.invalidationId}
  return {receiptKey:found.receiptKey,witness:{draft,member,original,binding,operation,exit,transition},
   scope:ports.currentIn(d,q.objectRef)}
 }
 const saved=ports.store.readTx(d=>{
  const entry=draftIn(d),id='configuration-postcheck:'+digest([entry.receiptKey,q.requestKey]),old=prior(d,id)
  return {id,old,...old?{}:{initial:readIn(d)}}
 })
 if(saved.old)return verified({receipt:saved.old,replayed:true})
 const initial=saved.initial!,seal=digest(initial)
 const current=()=>ports.store.readTx(d=>{
  const observed=readIn(d)
  if(digest(observed)!==seal)throw Error('configuration_postcheck_scope_changed')
  return observed.scope
 })
 const receipt=await observeConfigurationPostcheck({...ports,current},{...initial.witness,versions:q.versions,business:q.business,maxAgeMs:q.maxAgeMs,requestKey:saved.id},signal)
 signal?.throwIfAborted()
 // Commit a reviewed negative *before* signalling the failed check. A
 // throw inside this transaction would resurrect the prior healthy result.
 const result=ports.store.writeTx(d=>{
  const live=readIn(d),now=ports.now()
  if(digest(live)!==seal||now>receipt.freshUntil||now<receipt.effectiveAt)throw Error('configuration_postcheck_scope_changed')
  const old=prior(d,saved.id)
  if(old)return {receipt:old,replayed:true}
  const exitId=live.witness.exit.receiptRef.slice('ops-effect-receipt:'.length)
  d.prepare('INSERT INTO configuration_postchecks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(saved.id,live.receiptKey,receipt.operationId,exitId,receipt.objectRef,
   receipt.physicalKey,live.scope.generation,receipt.fromConfigurationRevision,receipt.configurationRevision,intent,receipt.effectiveAt,now,canonicalMcpJson(receipt))
  return {receipt,replayed:false}
 })
 return verified(result)
}
