import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {ActionAuthority,ActionPreparedValidator,OpsStore} from '@cluskit/plugin-ops-store'
import {ledgerActionTargets,ledgerConfigurationRevisionIn} from './action-targets.ts'
import {markPodAcceptanceStale} from './pod-delivery.ts'
import {readConfigurationOriginalIn} from './config-change-progress.ts'
import type {RetainedConfigurationDraft} from './config-change-preflight.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Authority=Pick<ActionAuthority,'configurationDraftIn'|'configurationOriginalIn'>
type Request={sessionId:string;draftKey:string;objectRef:string;operationId:string;originalRequestKey:string}
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)
const hash=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')

/** Internal, read-only witness for a future Ledger commit. Computes revisions
 * from the local invalidation history, never from the remote receipt payload.
 * It does not itself mutate delivery state or authorize any device action. */
export function readConfigurationLedgerTransitionIn(tx:Tx,authority:Authority,q:Request,now:number,
 targets=ledgerActionTargets(()=>now)){
 const found=authority.configurationDraftIn<RetainedConfigurationDraft>(tx,{sessionId:q.sessionId,requestKey:q.draftKey})
 if(!found)throw Error('configuration_change_draft_unavailable')
 const draft=found.draft,plan=draft.plan
 const member=plan.draft.batches.flatMap(b=>b.targets).find(t=>t.objectRef===q.objectRef)
 if(!member)throw Error('configuration_change_scope_changed')
 const state=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(state?.recovery_generation!==plan.generation||state.recovery_quarantine!==0)throw Error('configuration_change_scope_changed')
 const original=authority.configurationOriginalIn(tx,q.operationId),f=original.frozen
 const {operation,exit}=readConfigurationOriginalIn(tx,original,{operationId:q.operationId,requestKey:q.originalRequestKey,
  target:{...member,generation:plan.generation,previewDigest:plan.previewDigest},binding:draft.evidence.binding.bindingRef})
 const preflight=f.domainPreflight,rawOrigin=f.targetSnapshot.targets[0]?.snapshot
 if(!exit||exit.outcome!=='completed'||operation.state!=='completed'||!Number.isSafeInteger(now)||now<exit.recordedAt||
    f.domain?.kind!=='configuration'||!preflight||typeof preflight!=='object'||Array.isArray(preflight)||
    preflight.artifactSha256!==plan.draft.artifact.sha256||!sha(preflight.installProofDigest)||!sha(preflight.versionCatalogDigest)||
    preflight.configurationRevisionPolicy!=='ledger_after_verified_exit_v1'||
    !Array.isArray(member.changes)||!member.changes.length||preflight.expectedVersionsDigest!==hash(Object.fromEntries(member.changes.map(c=>[c.field,c.to])))||
    !rawOrigin||typeof rawOrigin!=='object'||Array.isArray(rawOrigin))throw Error('configuration_ledger_original_exit_unproved')
 const owned=tx.prepare(`SELECT 1 FROM configuration_steps s JOIN configuration_plans p USING(configuration_plan_id)
  WHERE p.configuration_plan_id=? AND p.draft_receipt_key=? AND p.generation=? AND s.operation_id=? AND s.step_id=?`)
  .get(f.domain.configurationPlanId,found.receiptKey,plan.generation,q.operationId,f.domain.stepId)
 if(!owned)throw Error('configuration_ledger_transition_unproved')
 const hold=tx.prepare(`SELECT 1 FROM action_hold_usages u JOIN physical_holds h USING(hold_id)
  WHERE u.operation_id=? AND h.holder_kind='maintenance' AND h.holder_ref=? AND h.object_ref=?
   AND h.physical_key=? AND h.generation=? AND h.released_at IS NULL`)
  .get(q.operationId,f.planId,member.objectRef,member.physicalKey,plan.generation)
 if(!hold)throw Error('configuration_ledger_reservation_unavailable')
 const live=targets(tx,[q.objectRef]),target=live.targets[0],rawTarget=target?.snapshot
 if(live.targets.length!==1||live.topologyRevision!==plan.draft.topologyRevision||target?.objectRef!==member.objectRef||
    target.physicalKey!==member.physicalKey||!rawTarget||typeof rawTarget!=='object'||Array.isArray(rawTarget)||
    typeof rawOrigin.sourceObjectRef!=='string'||rawOrigin.sourceObjectRef!==rawTarget.sourceObjectRef||
    !sha(rawOrigin.identityDigest)||rawOrigin.identityDigest!==rawTarget.identityDigest)throw Error('configuration_change_scope_changed')
 const source=rawOrigin.sourceObjectRef
 const invalidationId='configuration-action:'+hash([q.operationId,exit.receiptRef,found.receiptKey])
 const existing=tx.prepare('SELECT target_ref,cause,observed_at FROM pod_delivery_invalidations WHERE invalidation_id=?').get(invalidationId)
 const prior=ledgerConfigurationRevisionIn(tx,member.objectRef,source,invalidationId)
 const current=ledgerConfigurationRevisionIn(tx,member.objectRef,source)
 if(prior!==member.configurationRevision||current!==target.configurationRevision||
    (existing&&(existing.target_ref!==member.objectRef||existing.cause!=='configuration_changed'||
     Number(existing.observed_at)<exit.recordedAt||Number(existing.observed_at)>now||current===prior))||
    (!existing&&current!==prior))throw Error('configuration_change_scope_changed')
 return Object.freeze({state:existing?'recorded' as const:'pending_local_commit' as const,invalidationId,objectRef:member.objectRef,
  physicalKey:member.physicalKey,generation:plan.generation,operationId:q.operationId,originalExitReceipt:exit.receiptRef,
  originalExitedAt:exit.recordedAt,recordedAt:existing?Number(existing.observed_at):null,artifactSha256:preflight.artifactSha256,versionCatalogDigest:preflight.versionCatalogDigest,
  priorConfigurationRevision:prior,configurationRevision:current})
}

/** Retire previous qualification by exactly one local invalidation. The
 * original remote proof comes from the authority, not from this command.
 * The caller must be the original single writer; UI only writes requests. */
export function commitConfigurationLedgerTransition(
 store:Pick<OpsStore,'writeTx'|'controlPlane'>,authority:Authority,q:Request,now=Date.now,targets=ledgerActionTargets(now)){
 if(store.controlPlane?.role==='ui')throw Error('configuration_ledger_daemon_required')
 return store.writeTx(tx=>{
  const time=now(),read=()=>readConfigurationLedgerTransitionIn(tx,authority,q,time,targets)
  const old=read()
  if(old.state==='recorded')return {...old,replayed:true}
  markPodAcceptanceStale(tx,old.objectRef,time,'configuration_changed',old.invalidationId)
  const changed=read()
  if(changed.state!=='recorded'||changed.priorConfigurationRevision!==old.priorConfigurationRevision||
     changed.configurationRevision===old.configurationRevision)throw Error('configuration_ledger_transition_unproved')
  return {...changed,replayed:false}
 })
}
