export {discoveryReviewNotice,reviewedDiscoveryHistoryIn} from './discovery-review-wait.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Session } from '@deepseek-ai/dsh-session'
import { TaskControl } from './control.ts'
import { openStore } from './inspect.ts'
import { backup } from './backup.ts'
import { restore, releaseQuarantine, type RecoveryApproval } from './restore.ts'
import { parseResetScopesArg, resetPluginData } from './reset.ts'
import { OpsDatabase } from './db.ts'
import { AssistantInbox } from './assistant-inbox.ts'
import {TaskRuntime,reportMessageId,taskMessageIn,MAX_RUNTIME_CONCURRENCY,defaultCpuConcurrency} from './task-runs.ts'
import {TaskFlowStore} from './task-flows.ts'
import {acquireRuntimeOwner} from './runtime-owner.ts'
import {startRuntimeHealth} from './runtime-health.ts'
import {RouterState} from './router-state.ts'
import {RouterContext,querySnapshotReply} from './router-context.ts'
import {configurationQueryReply,type ConfigurationVerdictReader} from './configuration-query.ts'
import {discoveryQueryReply,localReceiptKey} from './discovery-hint.ts'
export {discoveryQueryReply,localReceiptKey,receiptOnly,discoveryHint,discoveryCounts,discoveryReference,type DockDiscovery,type DockDiscoveryCounts} from './discovery-hint.ts'
export {discoveryScope,resolveDiscoveryScope,draftDescription} from './discovery-drafts.ts'
export * from './limits.ts'
export * from './nodeset.ts'
export * from './cron-utils.ts'
import {ActionAuthority} from './action-authority.ts'
import {AssistantIdentity,assistantObjectScopeSql} from './assistant-identity.ts'
import {AssistantSchedules,startAssistantSchedules} from './assistant-schedules.ts'
import {SourceSubscriptions} from './source-subscriptions.ts'
import { openRuntimeStore, type ControlPlane } from './control-plane.ts'
export {privateAccess,windowsPrivateAccess} from './private-access.ts'
export {openRuntimeStore,type ControlPlane}
export {nativeSourceIn,nativeReceiptIn} from './native-discovery-receipt.ts'

export { TaskControl, OpsDatabase, openStore }
export {assertArtifactOriginIn,reportArtifactId} from './artifact-origin.ts'
export { AssistantEntryError } from './assistant-inbox.ts'
export { AssistantInbox }
export {validateAssistantFragments,inlineAnswerQuestions,isIndependentNewGoal,type AssistantFragment,type AssistantIntentDecision,type ChatJob} from './assistant-inbox.ts'
export {TaskRuntime,acquireRuntimeOwner,reportMessageId,taskMessageIn,MAX_RUNTIME_CONCURRENCY,defaultCpuConcurrency}
export {TaskFlowStore,type TaskFlowPattern,type TaskFlowStatus,type TaskFlowNodeKind,type TaskFlowDomain,type TaskFlowJoinPolicy,type TaskFlowNodeStatus,type TaskFlowEdgeKind,type ConditionExpr,type TargetOutcome,type TaskFlowNodeInput,type TaskFlowEdgeInput,type CreateTaskFlowInput,type TaskFlowNodeRecord,type TaskFlowEdgeRecord,type TaskFlowView} from './task-flows.ts'
export {taskCompletionPolicy,hasPendingInteractiveCardIn,answerRuntimeQuestionIn,type CompletionPolicy} from './task-runs.ts'
export {deriveTaskDisplayState,reconcileGhostWaitingStateIn,type TaskDomain,type UnifiedDisplayStatus,type DisplayTone,type PendingActionDescriptor,type WatchdogAlertView,type TaskDiagnosticView,type TaskDisplayState} from './task-display-state.ts'
export {assertPortableExperience,assertNoCredentials} from './experience-privacy.ts'
export {incidentPreviewEvidenceIn,type IncidentPreviewRef,reproveIncidentReviewIn,readIncidentReviewSourceIn,reviewableClosure,type IncidentCloseRef} from './incident-review-source.ts'
export {assertRuntimeOwner} from './runtime-owner.ts'
export {runtimeHealth,readRuntimeHealth,startRuntimeHealth,type RuntimeHealth} from './runtime-health.ts'
export {RouterState,RouterContext,querySnapshotReply}
export {SourceSubscriptions,AssistantSchedules,startAssistantSchedules}
export type {SchedulePublication,ScheduleStamp} from './assistant-schedules.ts'
export type {SourceKind,SourceMode,SubscriptionMode,SourcePortView,SourceSubscriptionView,SourceInputRef,SourceContextCandidate,SourceEventInput,SourceIngestBatch,SourceIngestReceipt,SourcePublisherValidator} from './source-subscriptions.ts'
export type {RouterEpochRef,RouterBatchRef,RouterCheckpoint,RouterControlScope,RouterControlPreview,RouterControlCommand,RouterControlReceipt} from './router-state.ts'
export type {RouterContextScope,RouterReadRef,RouterReferenceKind,RouterContextReference,RouterQuerySnapshot,RouterSearchResult,RouterReadResult,RouterOverviewResult} from './router-context.ts'
export type {RunRef,WorkerClaim,WorkerInput,WorkerFrozenInput,WorkerReport,RuntimeInputView,RuntimeQuestion,RuntimeTaskView,RuntimeRunView,RuntimeReportView,RuntimeWaitView,RuntimeSettings} from './task-runs.ts'
export type {RuntimeWaitSpec} from './run-waits.ts'
export type {RuntimeOwner} from './runtime-owner.ts'
export type {AssistantAdmission,AdmissionReceipt,AdmissionState,AssistantInput,AssistantDecision,AssistantCommit,DecisionResult,AssistantProjection} from './assistant-inbox.ts'
export * from './assistant-identity.ts'
export * from './action-authority.ts'
export * from './config-management.ts'
export interface OpsStore {
  bindConfigurationVerdict?:(reader:ConfigurationVerdictReader)=>()=>void
  assistantIdentity?:AssistantIdentity
  actionAuthority?:ActionAuthority
  assistantSchedules?:Pick<AssistantSchedules,'publish'|'disable'>
  sourceSubscriptions?:SourceSubscriptions
  runtime?:TaskRuntime
  taskFlows?:TaskFlowStore
  router?:RouterState
  routerContext?:RouterContext
  assistantInbox?:AssistantInbox
  controlPlane?:ControlPlane
  readTx:OpsDatabase['readTx']
  writeTx:OpsDatabase['writeTx']
  onWriteCommit?:OpsDatabase['onWriteCommit']
  getRuntimeState:OpsDatabase['getRuntimeState']
  releaseQuarantine:(generation:number,note:string,approval?:RecoveryApproval)=>ReturnType<typeof releaseQuarantine>
  tasks:TaskControl
  rawDb?:OpsDatabase
}
declare module '@deepseek-ai/cordis' {interface Context {cluskitDb:OpsStore}}
export const name='cluskit-ops-store'
/** Shared owner-bound Router/Inbox assembly for embedded and split cognition hosts. */
export function createAssistantRuntime(db:OpsDatabase,owner?:ConstructorParameters<typeof RouterState>[1]){
 let verdict:ConfigurationVerdictReader|undefined
 function bindConfigurationVerdict(reader:ConfigurationVerdictReader){
  if(verdict)throw Error('configuration_verdict_already_bound')
  verdict=reader
  return ()=>{if(verdict===reader)verdict=undefined}
 }
 const routerContext=new RouterContext(db)
 const router=new RouterState(db,owner,Date.now,(tx,scope,snapshotId)=>routerContext.validateIn(tx,scope,snapshotId))
 const assistantInbox=new AssistantInbox(db,Date.now,(tx,q)=>{
  const originalSnapshotId=q.snapshotId
  const row=tx.prepare('SELECT epoch_id,batch_id,generation,request_key FROM router_query_snapshots WHERE snapshot_id=? AND session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?))').get(originalSnapshotId,q.sessionId)
  const batch=row?tx.prepare('SELECT request_key,raw_text FROM assistant_route_batches WHERE batch_id=?').get(row.batch_id!):undefined
   if(!row||batch?.request_key!==q.requestKey)throw Error('router_query_scope_denied')
   let snapshotId=originalSnapshotId
   if(q.refresh)snapshotId=routerContext.refreshIn(tx,{sessionId:q.sessionId,epochId:String(row.epoch_id),batchId:String(row.batch_id)},originalSnapshotId).snapshotId
   const snapshot=routerContext.validateIn(tx,{sessionId:q.sessionId,epochId:String(row.epoch_id),batchId:String(row.batch_id)},snapshotId)
   // configurationQueryReply proves the original proposal/batch origin by the
   // snapshot id captured at proposal time; refreshed facts keep that identity.
   const proofSnapshot=q.refresh?{...snapshot,snapshotId:originalSnapshotId}:snapshot
   if(q.referenceTaskId&&(!snapshot.refs.length||snapshot.refs.some(ref=>ref.taskId!==q.referenceTaskId)))throw Error('assistant_reference_mismatch')
   if(String(row.request_key).startsWith('local-receipt:')){
    const ds=JSON.parse(String(batch.raw_text)).decisions
    const only=ds?.length===1&&ds[0]?.intents?.length===1?ds[0].intents[0]:undefined
    if(!q.referenceTaskId||only?.kind!=='query'||only.querySnapshotId!==originalSnapshotId||snapshot.kind!=='search'||
       snapshot.result.matchedBy!=='id'||localReceiptKey(tx,{sessionId:q.sessionId,taskId:q.referenceTaskId,
        batchId:String(row.batch_id),inputId:ds[0].inputId,content:only.quote,generation:snapshot.generation})!==row.request_key)
     throw Error('router_reference_drift')
    const reply=discoveryQueryReply(tx,q,snapshot)
    if(!reply)throw Error('router_reference_drift')
    return {reply}
   }
   // Scope the statement to this single local lookup, never to earlier
   // requests, other tasks, or a mixed query/action proposal.
   const empty=snapshot.kind==='search'&&!snapshot.refs.length&&Array.isArray(snapshot.result.items)&&!snapshot.result.items.length
   if((q.referenceTaskId||snapshot.kind==='search'||snapshot.kind==='read')&&typeof batch.raw_text==='string'){
    const decisions=JSON.parse(batch.raw_text).decisions
    const only=decisions?.length===1&&decisions[0]?.intents?.length===1?decisions[0].intents[0]:undefined
    if(only?.kind==='query'&&only.querySnapshotId===originalSnapshotId){
     const baseline=configurationQueryReply(tx,q,proofSnapshot,decisions[0].inputId,only.quote,verdict)
     if(baseline)return {reply:baseline}
     if(!q.referenceTaskId&&empty)
      return {reply:'我只查了当前助手的任务记录，没找到匹配任务，未执行其他操作。如需处理某个任务，请从任务清单中引用它。'}
     if(q.referenceTaskId){
      const reply=discoveryQueryReply(tx,q,snapshot)
      if(reply)return {reply}
     }
    }
   }
   return {reply:querySnapshotReply(snapshot)}
  })
 return {routerContext,router,assistantInbox,bindConfigurationVerdict}
}
// Keep the kernel lease off the public store and RPC graph. Cordis may wrap the service object.
const embeddedOwners=new WeakMap<OpsStore['readTx'],ReturnType<typeof acquireRuntimeOwner>>()
export function bindEmbeddedExperience(store:OpsStore,bind:(store:OpsStore,owner:ReturnType<typeof acquireRuntimeOwner>)=>void){
 const owner=embeddedOwners.get(store.readTx)
 if(owner&&store.controlPlane?.role==='embedded')bind(store,owner)
}
export function apply(ctx:Context, config:{offline?:boolean}={}){
  if(config.offline){
    const args=ctx.get('cmdlineArgs'), ready=ctx.get('appReady'), exit=ctx.get('appExit')
    if(!args||!ready||!exit)throw new Error('offline command needs a DSH launcher')
    ctx.effect(()=>ready.onReady(()=>{
      try{
        const [action,path,...rest]=args.get(),home=resolveDshHome()
        if(action==='reset'){
          const allArgs=[path,...rest].filter((v):v is string=>v!==undefined)
          let force=false
          let scopes:ReturnType<typeof parseResetScopesArg>|undefined
          for(const arg of allArgs){
            if(arg==='--force'){force=true;continue}
            if(arg.startsWith('--scopes=')){scopes=parseResetScopesArg(arg.slice('--scopes='.length));continue}
            throw new Error('usage: dsh cluskit reset [--force] [--scopes=conversations,ledger,templates,mcp,policies]')
          }
          console.log(JSON.stringify(resetPluginData(home,{force,...(scopes?{scopes}:{})}) ));exit(0)
          return
        }
        if(!path||rest.length||!['backup','restore'].includes(action??''))throw new Error('usage: dsh cluskit backup|restore <archive-directory> | reset [--force] [--scopes=...]')
        console.log(JSON.stringify(action==='backup'?backup(home,path):restore(home,path)));exit(0)
      }catch(e){console.error('cluskit:',e instanceof Error?e.message:String(e));exit(1)}
    }))
    return
  }
  const storeHome=resolveDshHome(), store=openRuntimeStore(storeHome,'embedded',(db)=>new TaskControl(db,false).recoverAfterRestart())
  ctx.effect(()=>()=>store.close())
  const db=store.db, tasks=new TaskControl(db,false)
  const owner=acquireRuntimeOwner(storeHome,'embedded')
  const runtime=new TaskRuntime(db,owner),actionAuthority=new ActionAuthority(db,owner),taskFlows=new TaskFlowStore(db)
  taskFlows.recoverFlows()
  const {routerContext,router,assistantInbox,bindConfigurationVerdict}=createAssistantRuntime(db,owner)
  const sourceSubscriptions=new SourceSubscriptions(db),assistantIdentity=new AssistantIdentity(db)
  if(owner)ctx.effect(()=>()=>owner.close())
  if(owner)ctx.effect(()=>{
   const health=startRuntimeHealth(resolveDshHome(),db,owner,()=>ctx.logger.warn('Runtime health projection is unavailable'))
   return ()=>health.close()
  })
  if(owner)ctx.effect(()=>{
   const schedules=startAssistantSchedules(db,owner,()=>ctx.logger.warn('定时观测未入账，将按原计划重试'))
   return ()=>schedules.close()
  })
  const ready=new WeakMap<Session,Promise<void>>()
  async function replay(session:Session){
    if(!tasks.hasSession(session.id))return
    const events=await session.readEvents(session.inheritedEventCount)
    for(const event of events)tasks.observe(session.id,event)
  }
  ctx.on('session/created',session=>{if(tasks.hasSession(session.id)){
    const p=replay(session);ready.set(session,p);return p
  }})
  ctx.on('session/event',(session,event)=>{if(tasks.hasSession(session.id))tasks.observe(session.id,event)})
  ctx.on('agent/pre-step',async({agent,turn,signal},next)=>{
    if(!tasks.isBound(agent.id,turn))return next()
    await ready.get(agent.session)
    if(signal.aborted||!tasks.check(agent.id,turn))return {kind:'reject'}
    const downstream=await next()
    if(downstream.kind==='reject'||signal.aborted)return {kind:'reject'}
    const extra=tasks.admit(agent.id,turn,()=>agent.cancel({kind:'user'},{keepInbox:true}))
    if(extra===false)return {kind:'reject'}
    return {...downstream,messages:[...downstream.messages,...extra]}
  })
  ctx.on('agent/turn-stopping',async({agent,turn})=>{
    if(tasks.isBound(agent.id,turn))await replay(agent.session)
  })
  const readTx=db.readTx.bind(db)
  ctx.effect(()=>{embeddedOwners.set(readTx,owner);return ()=>{embeddedOwners.delete(readTx)}})
  ctx.provide('cluskitDb',{actionAuthority,assistantIdentity,runtime,taskFlows,router,routerContext,assistantInbox,bindConfigurationVerdict,assistantSchedules:new AssistantSchedules(db),sourceSubscriptions,controlPlane:store.controlPlane,readTx,writeTx:db.writeTx.bind(db),onWriteCommit:db.onWriteCommit.bind(db),getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:(g,n,a)=>releaseQuarantine(db,g,n,a,storeHome),tasks,rawDb:db})
}

export { backup, readManifest, type OfflineStoreGuard } from './backup.ts'
export { exportHotArchive, inspectArchive, importAndRestore, listSnapshots, deleteSnapshot, resolveSnapshotPath, backupsDir, executeOnlineReset, type HotExportResult, type ArchiveInspection, type SnapshotInfo, type HotRestoreResult } from './hot-backup.ts'
export { acquireStoreOwner } from './inspect.ts'
export { disjoint } from './archive-files.ts'
export { recoveryReviewIn, type RecoveryApproval, restore, originalLookup, assertDispatchAllowed, releaseQuarantine } from './restore.ts'
export { ALL_RESET_SCOPES, isFullResetScopes, normalizeResetScopes, parseResetScopesArg, consumePendingReset, resetPluginData, readResetSummaryIn, collectCluskitSessionIdsIn, pendingResetPath, readPendingReset, writePendingReset, clearPendingReset, type ResetScope, type ResetDataSummary, type PendingResetMarker, type ResetPluginResult } from './reset.ts'

export { publicToolName, saveConnectionIdentity, ensureToolComponent } from './mcp-names.ts'
export { formatOpsError, lookupOpsError, findOpsError, opsErrorCatalog } from './error-catalog.ts'
export { riskTier, type McpRisk, type McpToolMode } from './mcp-risk.ts'

export * from './platform-facts.ts'
export * from './assistant-local-facts.ts'
export * from './business-intent.ts'
export * from './discovery-drafts.ts'
export * from './mcp-jobs.ts'
export {enqueueRunIn,projectRunIn} from './task-runs.ts'

export * from './remote-receipt.ts'
