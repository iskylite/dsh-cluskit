import type {Context} from '@deepseek-ai/cordis'
import {assertTaskAssistantIn,type ActionAuthority} from '@cluskit/plugin-ops-store'
import type {} from '@cluskit/plugin-ops-store'
import {z} from 'zod'
import {assertAssistant,assertNotQuarantined} from './policy.ts'
import {randomUUID} from 'node:crypto'
import {saveBenchmarkDraftIn} from './benchmark-draft.ts'

const id=z.string().min(1).max(250).regex(/^[^\x00-\x1f\x7f]+$/u),revision=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const digest=z.string().regex(/^[0-9a-f]{64}$/u),zero=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const wire=<T>(value:unknown):T=>JSON.parse(JSON.stringify(value)) as T
const cas={sessionId:id,taskId:id,expectedTaskRevision:revision,expectedControlRevision:revision,expectedBindingRevision:revision,requestKey:id}
const capability=z.strictObject({supported:z.boolean(),verified:z.boolean(),evidenceRefs:z.array(id).max(32)})
const nativeBase={metadataServerVersion:id,schemaToolDigest:digest,childSchemaDigest:digest,lookupToolName:id,lookupToolDigest:digest,lookupInputSchema:z.json(),cancelToolName:id.optional(),cancelToolDigest:digest.optional(),cancelInputSchema:z.json().optional(),evidenceToolName:id.optional(),evidenceToolDigest:digest.optional(),evidenceInputSchema:z.json().optional(),originalToolDigest:digest.optional(),originalInputSchema:z.json().optional()}
const nativeRoute=z.discriminatedUnion('kind',[z.strictObject({kind:z.literal('direct'),...nativeBase}),z.strictObject({kind:z.literal('clusmcp_proxy'),...nativeBase,wrapperToolName:id,wrapperDigest:digest,wrapperInputSchema:z.json(),childToolName:id,childInputSchema:z.json()})])
const binding=z.strictObject({nativeRoute:nativeRoute.optional(),credentialIdentity:digest,action:id,effect:z.enum(['read','device_write','local_write']),transportKind:z.enum(['cluskit2_benchmark','manual_sync_mcp']),providerId:id,providerRevision:id,
 connectionId:id.optional(),connectionRevision:revision.optional(),toolName:id,toolDigest:digest,inputSchema:z.json(),outputSchema:z.json(),argsTemplate:z.json(),targetMapping:z.json(),effectMapping:z.json(),
 risk:z.enum(['read','write','destructive']),verification:z.enum(['automatic','manual','unavailable']),capabilities:z.strictObject({start:capability,lookup:capability,status:capability,evidence:capability,cancel:capability,verify:capability,compensate:capability}),
 idempotency:z.enum(['original_key','single_send']),maxTargets:revision.max(256),timeoutMs:revision.max(330000)})
const actionRef=z.strictObject({actionId:id,binding:z.strictObject({bindingId:id,version:revision,sha256:digest}),argsHash:digest,targetSnapshotHash:digest,stepExecutionId:id})
const adoption=z.strictObject({...cas,ownerInputId:id,quote:z.string().min(1).max(48*1024),span:z.strictObject({start:zero,end:revision}),scope:z.strictObject({objectRefs:z.array(id).min(1).max(16),actionKinds:z.array(id).min(1).max(16),materialIds:z.array(id).max(16)})})
const preview=z.strictObject({...cas,proposalId:id,expectedProposalDigest:digest,expectedPlanRevision:zero,steps:z.array(z.strictObject({stepId:id.optional(),proposalId:id,dependsOn:z.array(id).max(16),mandatory:z.literal(true)})).min(1).max(16).optional()})
const decision=z.strictObject({...cas,reviewId:id,previewDigest:digest,actionRef,actionRefs:z.array(actionRef).min(1).max(16).optional(),decision:z.enum(['approve','reject']),confirmationPhase:z.union([z.literal(1),z.literal(2)]).optional()})
const benchmarkAdmission=z.strictObject({taskId:id,targetRef:id,profileId:id.optional(),version:revision.optional(),bindings:z.array(z.strictObject({stepName:id,targets:z.array(z.strictObject({objectRef:id,deviceRefs:z.array(id).max(128)})).min(1).max(128)})).min(1).max(128)})
const benchmarkRevision=z.strictObject({taskId:id,runId:id,stepEdits:z.array(z.strictObject({stepId:id,args:z.record(z.string(),z.json()).optional(),metrics:z.record(z.string(),z.strictObject({unit:z.string().min(1).max(64),min:z.number().optional(),max:z.number().optional()})).optional()})).min(1).max(128),syncCurrentValues:z.boolean().optional(),originalInstruction:z.string().min(1).max(16384).optional()})
const benchmarkRequest=z.discriminatedUnion('kind',[z.strictObject({kind:z.literal('admission'),input:benchmarkAdmission,snapshotDigest:digest}),z.strictObject({kind:z.literal('revision'),input:benchmarkRevision,snapshotDigest:digest}),z.strictObject({kind:z.literal('existing')})])
const issuer=z.discriminatedUnion('kind',[z.strictObject({kind:z.literal('typed_command')}),z.strictObject({kind:z.literal('input'),inputId:id,quote:z.string().min(1).max(48*1024),span:z.strictObject({start:zero,end:revision})})])

/** Owner RPC surface only. No adapter, validator, dispatch permit or raw tool
 * closure can cross this JSON boundary. Worker liveness is not an approval prerequisite. */
export function installAssistantActions(ctx:Context,wake:()=>void){
 const ops=ctx.get('cluskitOps'),instance=ctx.cluskitDb.actionAuthority
 if(ops&&instance){
  const off=instance.registerBenchmarkDraftFactory((d,q)=>{
   const call=q.retest?ops.revisions.retestOriginIn(d,{...q,retest:q.retest}):'owner-benchmark-draft:'+q.requestKey
   const selection={targetRef:q.targetRef,...q.profileId===undefined?{}:{profileId:q.profileId,version:q.version!}},expected=ops.revisions.resolveProposal(d,selection),draftId=randomUUID()
   const saved=saveBenchmarkDraftIn(ctx,d,{id:draftId,session:q.sessionId,generation:Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation),call,title:q.name,selection,expected})
   return {...saved,draftId,profileId:expected.profileId,version:expected.version,targetRef:expected.targetRef,
    ...q.retest?{retest:{...q.retest,bindingRevision:q.expectedBindingRevision}}:{}}
  })
  ctx.effect(()=>off,'Cluskit: owner benchmark draft factory')
 }
 const authority=(sessionId:string,write=false):ActionAuthority=>{
  ctx.cluskitDb.readTx(d=>{assertAssistant(d,sessionId);if(write)assertNotQuarantined(d)})
  const value=ctx.cluskitDb.actionAuthority
  if(!value)throw Error('action_authority_unavailable')
  return value
 }
 const changed=wake
 return {
  benchmarkOptions(input:unknown){const q=z.strictObject({sessionId:id,podCell:z.strictObject({taskId:id,memberRef:id,stepName:id,expectedGeneration:revision}).optional()}).parse(input);authority(q.sessionId)
   if(!ops)throw Error('benchmark_action_domain_unavailable')
   const cell=q.podCell,bindingRevision=ctx.cluskitDb.assistantIdentity!.current()!.revision
   if(cell){
    const {versions,...memberSource}=ctx.cluskitDb.readTx(d=>ops.revisions.memberSourceIn(d,{sessionId:q.sessionId,...cell}))
    return {bindingRevision,memberSource,targets:[],profiles:{defaultProfileId:null,defaultVersion:null,versions}}
   }
   const profiles=ops.profiles.listProfiles(),targets=ctx.cluskitDb.readTx(d=>d.prepare("SELECT object_ref,display_name,kind,lifecycle_state FROM ops_assets WHERE kind IN('node','pod') AND lifecycle_state IN('debugging','pending_delivery') ORDER BY display_name,object_ref LIMIT 100").all())
   return {bindingRevision,targets:targets.map(target=>({objectRef:String(target.object_ref),name:String(target.display_name),kind:String(target.kind),lifecycleState:String(target.lifecycle_state)})),profiles:{defaultProfileId:profiles.default.profileId,defaultVersion:profiles.default.version,versions:profiles.versions.map(profile=>({profileId:String(profile.profile_id),version:Number(profile.version),name:String(profile.name)}))}}
  },
  async prepareBenchmarkDraft(input:unknown){
   const parsed=z.strictObject({sessionId:id,expectedBindingRevision:revision,requestKey:id,name:z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u),targetRef:id,profileId:id.optional(),version:revision.optional(),retest:z.strictObject({taskId:id,expectedGeneration:revision,basisDigest:digest,memberStep:id.optional()}).optional()}).parse(input),q=wire<Parameters<ActionAuthority['prepareBenchmarkDraft']>[0]>(parsed),store=authority(q.sessionId)
   const old=store.benchmarkDraftReceipt(q);if(old)return old
   if(!ops)throw Error('benchmark_action_domain_unavailable')
   await ops.prepareAdmissionPreview()
   return store.prepareBenchmarkDraft(q)
  },
  async configuredBenchmarkPreview(input:unknown){const q=z.strictObject({sessionId:id,action:id}).parse(input);const store=authority(q.sessionId)
   if(!ops)throw Error('benchmark_action_domain_unavailable')
   const result=await ops.previewConfiguredBenchmarkAction(q.action),existing=store.bindings(q.sessionId).find(binding=>binding.definition.action===q.action&&binding.definition.providerId===result.definition.providerId&&binding.definition.toolName===result.definition.toolName)
   return {...result,...existing?{bindingId:existing.bindingRef.bindingId}:{},expectedRevision:existing?.revision??0}
  },
  configuredBenchmarkReview(input:unknown){const q=z.strictObject({sessionId:id,expectedBindingRevision:revision,requestKey:id,bindingId:id.optional(),expectedRevision:zero,action:id,expectedPreviewDigest:digest}).parse(input);authority(q.sessionId,true)
   if(!ops)throw Error('benchmark_action_domain_unavailable')
   return ops.reviewConfiguredBenchmarkAction(wire<Parameters<typeof ops.reviewConfiguredBenchmarkAction>[0]>(q))
  },
  async previewBenchmark(input:unknown){
   const q=z.strictObject({...cas,runId:id.optional(),request:benchmarkRequest,expectedDomainRevision:zero,expectedDomainControlRevision:zero,expectedPlanRevision:zero,issuer}).parse(input)
   const store=authority(q.sessionId,true)
   await ctx.cluskitOps.prepareAdmissionPreview()
   return store.previewBenchmarkWork(wire<Parameters<ActionAuthority['previewBenchmarkWork']>[0]>(q))
  },
  approveBenchmark(input:unknown){const q=z.strictObject({...cas,domainPreviewId:id,domainDigest:digest,actionRefs:z.array(actionRef).min(1).max(16),confirmationPhase:z.union([z.literal(1),z.literal(2)]).optional(),decision:z.enum(['approve','reject'])}).parse(input)
   return authority(q.sessionId,true).approveBenchmarkWork(wire<Parameters<ActionAuthority['approveBenchmarkWork']>[0]>(q))},
  benchmarkReceipt(input:unknown){const q=z.strictObject({sessionId:id,requestKey:id}).parse(input);return authority(q.sessionId).benchmarkWorkReceipt(q)??null},
  state(input:unknown){const q=z.strictObject({sessionId:id,taskId:id.optional(),limit:revision.max(50).optional()}).parse(input);return authority(q.sessionId).state(q.sessionId,{...q.taskId===undefined?{}:{taskId:q.taskId},...q.limit===undefined?{}:{limit:q.limit}})},
  reviewBinding(input:unknown){const q=z.strictObject({sessionId:id,bindingId:id.optional(),expectedRevision:zero,expectedBindingRevision:revision,requestKey:id,definition:binding}).parse(input)
   const result=authority(q.sessionId,true).reviewBinding(wire<Parameters<ActionAuthority['reviewBinding']>[0]>(q));changed();return result},
  adopt(input:unknown){const q=adoption.parse(input),result=authority(q.sessionId,true).adoptWork(q);changed();return result},
  preview(input:unknown){const q=preview.parse(input);return authority(q.sessionId,true).preview(wire<Parameters<ActionAuthority['preview']>[0]>(q))},
  decide(input:unknown){const q=decision.parse(input),result=authority(q.sessionId,true).decide(wire<Parameters<ActionAuthority['decide']>[0]>(q));changed();return result},
  revoke(input:unknown){const q=z.strictObject({...cas,workMandateId:id,reason:z.string().min(1).max(2048)}).parse(input);return authority(q.sessionId,true).revokeWork(q)},
  withdraw(input:unknown){const q=z.strictObject({...cas,reviewId:id,reason:z.string().min(1).max(2048)}).parse(input);return authority(q.sessionId,true).withdrawApproval(q)},
  release(input:unknown){const q=z.strictObject({...cas,reservationId:id,evidenceRefs:z.array(id).min(1).max(32)}).parse(input);return authority(q.sessionId,true).releaseReservation(q)},
  handoff(input:unknown){const q=z.strictObject({...cas,reservationId:id,reason:z.string().min(1).max(2048),acceptUnfinishedResponsibility:z.literal(true)}).parse(input);return authority(q.sessionId,true).handoffReservation(q)},
  async cancel(input:unknown){
   const q=z.strictObject({...cas,operationId:id,confirmationPhase:z.union([z.literal(1),z.literal(2)])}).parse(input),store=authority(q.sessionId,true)
   ctx.cluskitDb.readTx(d=>assertTaskAssistantIn(d,q.sessionId,q.taskId))
   if(store.original(q.operationId).taskId!==q.taskId)throw Error('action_operation_scope_denied')
   const receipt=store.queueCancel(q)
   return {operation:receipt.original,cancelSupported:true,decision:receipt.decision,duplicate:receipt.duplicate,queued:receipt.queued===true}
  },
 }
}
export type AssistantActions=ReturnType<typeof installAssistantActions>
