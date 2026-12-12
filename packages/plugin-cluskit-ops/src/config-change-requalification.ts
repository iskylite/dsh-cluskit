import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import {assertAssistantDisplayIn,type ActionAuthority,type ActionPreparedValidator} from '@cluskit/plugin-ops-store'
import type {ConfigurationAudit,ConfigReadPin} from './config-audit.ts'
import type {RetainedConfigurationDraft} from './config-change-preflight.ts'
import {readConfigurationLedgerTransitionIn} from './config-change-ledger-transition.ts'
import {authorizedConfigurationMemberIn,readPriorPostcheckIn} from './config-change-postcheck.ts'
import type {ServingReadPin,ServingReadSources} from './serving-probe.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Source={sessionId:string;objectRef:string;operationId:string;invalidationId:string}
type Readers={audit:Pick<ConfigurationAudit,'gateway'>;serving:ServingReadSources;versions:ConfigReadPin;business:ServingReadPin}
type Authority=Pick<ActionAuthority,'configurationDraftIn'|'configurationOriginalIn'|'reviewConfigurationBindingIn'>
const digest=(value:unknown)=>createHash('sha256').update(canonicalMcpJson(value)).digest('hex')

/** Evidence about a single changed member while its maintenance hold is still
 * owned. No permission, preview, release or coverage change. A subsequent
 * proposal needs a different, verified post-release source and a pinned
 * qualification contract. The presence of an invalidation alone proves none. */
export function configurationImpactSourceIn(d:Tx,authority:Authority,q:Source,readers:Readers|null,now:number){
 const denied=():never=>{throw Error('configuration_impact_source_unproved')}
 const owner=assertAssistantDisplayIn(d,q.sessionId)
 if(!Number.isSafeInteger(now)||now<=0||Object.keys(q).length!==4||
    ![q.sessionId,q.objectRef,q.operationId,q.invalidationId].every(v=>typeof v==='string'&&v.length>0&&v.length<=256))return denied()
 const row=d.prepare(`SELECT p.draft_receipt_key,json_extract(r.result_json,'$.requestKey') draft_key,s.batch_no
  FROM configuration_steps s JOIN configuration_plans p USING(configuration_plan_id)
  JOIN action_owner_receipts r ON r.request_key=p.draft_receipt_key AND r.kind='configuration_draft_v1'
  JOIN pod_delivery_invalidations i ON i.target_ref=s.object_ref AND i.cause='configuration_changed'
  WHERE s.operation_id=? AND s.object_ref=? AND i.invalidation_id=?`).get(q.operationId,q.objectRef,q.invalidationId)
 if(typeof row?.draft_key!=='string')return denied()
 const saved=authority.configurationDraftIn<RetainedConfigurationDraft>(d,{sessionId:q.sessionId,requestKey:row.draft_key})
 if(!saved||saved.receiptKey!==row.draft_receipt_key||saved.assistantId!==owner.assistantId)return denied()
 const {plan,evidence}=saved.draft
 const member=plan.draft.batches.find(b=>b.batch===row.batch_no)?.targets.find(t=>t.objectRef===q.objectRef)
 if(!member)return denied()
 const {original}=authorizedConfigurationMemberIn(d,authority,saved,member,Number(row.batch_no),now)
 const live=authority.reviewConfigurationBindingIn(d,q.sessionId,evidence.binding.bindingRef)
 if(original.operationId!==q.operationId||live.providerId!==original.providerId||live.providerRevision!==original.providerRevision||
    live.authorizationEpoch!==evidence.binding.authorizationEpoch||digest(live.bindingRef)!==digest(evidence.binding.bindingRef))return denied()
 const transition=readConfigurationLedgerTransitionIn(d,authority,{sessionId:q.sessionId,objectRef:q.objectRef,draftKey:row.draft_key,
  operationId:q.operationId,originalRequestKey:original.requestKey},now)
 if(transition.state!=='recorded'||transition.invalidationId!==q.invalidationId)return denied()
 const {frozen}=original
 const holds=d.prepare(`SELECT h.hold_id FROM action_hold_usage_settlements u JOIN action_reservation_members m USING(hold_id)
  JOIN physical_holds h USING(hold_id) JOIN action_reservations a USING(reservation_id)
  WHERE u.operation_id=? AND ('ops-effect-receipt:'||u.receipt_id)=? AND u.settled_at<=?
   AND a.reservation_id=? AND a.plan_id=? AND a.generation=h.generation AND h.generation=?
   AND m.object_ref=h.object_ref AND h.object_ref=? AND m.physical_key=h.physical_key AND h.physical_key=?
   AND h.released_at IS NULL AND NOT EXISTS(SELECT 1 FROM action_reservation_releases WHERE reservation_id=a.reservation_id) LIMIT 2`)
  .all(q.operationId,transition.originalExitReceipt,now,frozen.reservationId,frozen.planId,plan.generation,member.objectRef,member.physicalKey)
 if(holds.length!==1)return denied()
 if(!readers||readers.versions.catalogDigest!==transition.versionCatalogDigest||
    digest(readers.audit.gateway.servingReadCatalogIn(d,readers.versions.selection,readers.versions.revision))!==transition.versionCatalogDigest||
    member.changes.some(c=>c.evidence.sourceRef!==transition.versionCatalogDigest)||
    readers.business.catalogDigest!==evidence.probeCatalog||digest(readers.serving.previewIn(d,readers.business))!==digest(readers.business))
  throw Error('configuration_postcheck_source_changed')
 const postcheck=readPriorPostcheckIn(d,saved.receiptKey,transition,evidence.probeCatalog,now)
 return Object.freeze({kind:'configuration_impact_source' as const,executable:false as const,previewAvailable:false as const,
  objectRef:member.objectRef,physicalKey:member.physicalKey,operationId:q.operationId,invalidationId:transition.invalidationId,
  generation:plan.generation,priorConfigurationRevision:transition.priorConfigurationRevision,configurationRevision:transition.configurationRevision,
  changedFields:Object.freeze(member.changes.map(c=>c.field)),sourceDigest:digest({transition,postcheck,holdId:holds[0]!.hold_id}),
  requires:Object.freeze(['verified_reservation_release','published_profile','affected_scope_review','new_benchmark_approval','new_serving_delivery'] as const)})
}
