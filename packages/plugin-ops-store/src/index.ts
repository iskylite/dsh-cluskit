import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Session } from '@deepseek-ai/dsh-session'
import { TaskControl } from './control.ts'
import { openStore } from './inspect.ts'
import { backup } from './backup.ts'
import { restore, releaseQuarantine, type RecoveryApproval } from './restore.ts'
import { OpsDatabase } from './db.ts'
import { AssistantInbox } from './assistant-inbox.ts'
import {TaskRuntime} from './task-runs.ts'
import {acquireRuntimeOwner} from './runtime-owner.ts'
import {startRuntimeHealth} from './runtime-health.ts'
import {RouterState} from './router-state.ts'
import {RouterContext,querySnapshotReply} from './router-context.ts'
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
export { AssistantInbox }
export {validateAssistantFragments,type AssistantFragment,type AssistantIntentDecision} from './assistant-inbox.ts'
export {TaskRuntime,acquireRuntimeOwner}
export {assertPortableExperience} from './experience-privacy.ts'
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
export interface OpsStore {
  assistantIdentity?:AssistantIdentity
  actionAuthority?:ActionAuthority
  assistantSchedules?:Pick<AssistantSchedules,'publish'|'disable'>
  sourceSubscriptions?:SourceSubscriptions
  runtime?:TaskRuntime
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
}
declare module '@deepseek-ai/cordis' {interface Context {cluskitDb:OpsStore}}
export const name='cluskit-ops-store'
/** Shared owner-bound Router/Inbox assembly for embedded and split cognition hosts. */
export function createAssistantRuntime(db:OpsDatabase,owner?:ConstructorParameters<typeof RouterState>[1]){
 const routerContext=new RouterContext(db)
 const router=new RouterState(db,owner,Date.now,(tx,scope,snapshotId)=>routerContext.validateIn(tx,scope,snapshotId))
 const assistantInbox=new AssistantInbox(db,Date.now,(tx,q)=>{
  const row=tx.prepare('SELECT epoch_id,batch_id,generation FROM router_query_snapshots WHERE snapshot_id=? AND session_id IN (SELECT session_id FROM assistant_session_members WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?))').get(q.snapshotId,q.sessionId)
  const batch=row?tx.prepare('SELECT request_key FROM assistant_route_batches WHERE batch_id=?').get(row.batch_id!):undefined
   if(!row||batch?.request_key!==q.requestKey)throw Error('router_query_scope_denied')
   return {reply:querySnapshotReply(routerContext.validateIn(tx,{sessionId:q.sessionId,epochId:String(row.epoch_id),batchId:String(row.batch_id)},q.snapshotId))}
  })
 return {routerContext,router,assistantInbox}
}
export function apply(ctx:Context, config:{offline?:boolean}={}){
  if(config.offline){
    const args=ctx.get('cmdlineArgs'), ready=ctx.get('appReady'), exit=ctx.get('appExit')
    if(!args||!ready||!exit)throw new Error('offline command needs a DSH launcher')
    ctx.effect(()=>ready.onReady(()=>{
      try{
        const [action,path,...rest]=args.get(),home=resolveDshHome()
        if(!path||rest.length||!['backup','restore'].includes(action??''))throw new Error('usage: dsh cluskit backup|restore <archive-directory>')
        console.log(JSON.stringify(action==='backup'?backup(home,path):restore(home,path)));exit(0)
      }catch(e){console.error('cluskit:',e instanceof Error?e.message:String(e));exit(1)}
    }))
    return
  }
  const storeHome=resolveDshHome(), store=openRuntimeStore(storeHome,'ui',(db,role)=>new TaskControl(db,role==='ui').recoverAfterRestart())
  ctx.effect(()=>()=>store.close())
  const db=store.db, tasks=new TaskControl(db,store.controlPlane.role==='ui')
  const owner=store.controlPlane.role==='ui'?undefined:acquireRuntimeOwner(resolveDshHome(),store.controlPlane.role)
  const runtime=new TaskRuntime(db,owner),actionAuthority=new ActionAuthority(db,owner)
  const {routerContext,router,assistantInbox}=createAssistantRuntime(db,owner)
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
  ctx.provide('cluskitDb',{actionAuthority,assistantIdentity,runtime,router,routerContext,assistantInbox,assistantSchedules:new AssistantSchedules(db),sourceSubscriptions,controlPlane:store.controlPlane,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),onWriteCommit:db.onWriteCommit.bind(db),getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:(g,n,a)=>releaseQuarantine(db,g,n,a,storeHome),tasks})
}

export { backup, readManifest, type OfflineStoreGuard } from './backup.ts'
export { acquireStoreOwner } from './inspect.ts'
export { disjoint } from './archive-files.ts'
export { recoveryReviewIn, type RecoveryApproval, restore, originalLookup, assertDispatchAllowed, releaseQuarantine } from './restore.ts'

export { publicToolName, saveConnectionIdentity, ensureToolComponent } from './mcp-names.ts'
export { formatOpsError, lookupOpsError, findOpsError, opsErrorCatalog } from './error-catalog.ts'
export { riskTier, type McpRisk, type McpToolMode } from './mcp-risk.ts'
