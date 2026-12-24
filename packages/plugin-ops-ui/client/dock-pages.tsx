import {useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode} from 'react'
import {OpsMarkdown} from './ops-markdown.tsx'
import {Button,Checkbox,IconBranchOutlineRegular,IconCheckOutlineRegular,IconChevronRightOutlineRegular,IconCloseOutlineRegular,IconEllipsisOutlineRegular,IconPauseOutlineRegular,IconPlayOutlineRegular,IconRefreshOutlineRegular,IconTerminalOutlineRegular,IconTreeCornerRegular,IconWarningTriangleOutlineRegular,Input,Menu,Modal,StateDot,Tag as DshTag,type MenuEntry,type TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
import {compactRef,domainZh,flowStatusZh,nodeStatusZh,patternZh,taskStatusZh} from './plain-labels.ts'
import type {WorkerProjectionData} from './worker-projection-tab.tsx'
import type {NhcResult,IncidentRetestStep} from '@cluskit/plugin-cluster-ledger'
import {deliveryServiceLabel} from '../src/dock-contract.ts'
import {NodeReview,type NodeReviewProof} from './node-review.tsx'
import {ReceiptReconcile} from './receipt-reconcile.tsx'
import {ReceiptPreview,type ReceiptFileActions} from './receipt-preview.tsx'
import {BenchmarkOwnerRequest,benchmarkProfileChoice,type BenchmarkDraftOptions} from './benchmark-draft.tsx'
import type {BenchmarkDraftResult,BenchmarkDraftRequest} from '@cluskit/plugin-ops-store'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction,OpsDisclosure,OpsTextArea} from './ops-content-controls.tsx'
import type {
 AssetState,DockAsset,DockCoverage,DockDiscoveryCounts,DockDenominator,DockIncident,DockLog,DockOperation,DockOriginal,DockOverview,DockPoll,DockReceipt,DockReceipts,DockRevision,DockTarget,DockTopology,ExternalJobSnapshot,
} from '../src/dock-contract.ts'
import {emptyPoll,pollProfiles,startDockPoll,type PollReading} from './dock-poll.ts'
import {CursorPagination,TablePagination} from './table-pagination.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {BenchmarkChartView,ClusterTrendCharts} from './chart-view.tsx'
import type {TrendChartData} from './chart-data.ts'
import type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'
import {localStop} from './local-stop.ts'
import {taskName,assistantOnly,failureSummary,taskLabel} from './model.ts'
import type {AssistantStore} from './model.ts'
import type {TaskItem} from '../src/contract.ts'
import {RuntimeDelegationCard,RuntimeTaskFocus,RuntimeTaskProgress,useRuntimeTask,type RuntimeCall} from './runtime-task.tsx'
import type {ConditionExpr,RuntimeTaskView,TaskFlowNodeRecord} from '@cluskit/plugin-ops-store'
import {taskProgress} from './task-progress.ts'
import {runtimeDockCall} from './dock-runtime-call.ts'
import {HealthMonitor,type HealthUri} from './health-monitor.tsx'
import {ServingPlan,type ServingUri} from './serving-plan.tsx'
import {IncidentWorkOrder} from './incident-work-order.tsx'
import {IncidentInvestigation,type IncidentDetail,type InvestigationTarget} from './incident-investigation.tsx'
import {DiscoveryBody} from './domain-bodies/DiscoveryBody.tsx'
import {ConfigBody} from './domain-bodies/ConfigBody.tsx'
import {DeliveryBody} from './domain-bodies/DeliveryBody.tsx'
import {IncidentCausalGraphBody} from './domain-bodies/IncidentCausalGraphBody.tsx'
import {ComputeBenchBody} from './bench/ComputeBenchBody.tsx'
import {RcclBody} from './bench/RcclBody.tsx'
import {NetworkBody} from './bench/NetworkBody.tsx'
import {RuncBody} from './bench/RuncBody.tsx'
import {emitUiInvalidation,subscribeUiInvalidation} from './ui-invalidation.ts'
import {RawLogButton} from './bench/RawLogViewer.tsx'
import './task-detail/task-detail.css'
export type DockKind='cluskit-matter-detail'|'cluskit-asset-topology'|'cluskit-perf-chart'|'cluskit-bench-revise'|'cluskit-trace-detail'|'cluskit-resource-ledger'|'cluskit-worker-projection'|'cluskit-skill-eval'|'cluskit-files'
// V2 right-side tabs + Patch 3 §7.1 standalone "文件与暂存" tab.
export const dockKinds={
 'cluskit-matter-detail':'任务详情','cluskit-trace-detail':'步骤详情',
 'cluskit-worker-projection':'Worker 实时投影','cluskit-resource-ledger':'资源台账','cluskit-skill-eval':'Skill 评测','cluskit-files':'文件',
} as Record<DockKind,string>
export const dockKindV2Labels:Partial<Record<DockKind,string>>={
 'cluskit-matter-detail':'任务详情','cluskit-trace-detail':'步骤详情',
 'cluskit-worker-projection':'Worker/Subagent 投影','cluskit-resource-ledger':'统一资源台账','cluskit-skill-eval':'Skill 评测','cluskit-files':'文件与暂存',
}
type UiMethod='ledgerNodes'|'forceReleasePhysicalHold'|'saveLedgerNode'|'skillComparison'|'assistantActivity'|'analyzeActivityStep'|'getSensingPolicy'|'setSensingPolicy'|'getAssistantPreferences'|'setAssistantPreferences'|'getPermissionMode'|'setPermissionMode'|'listTaskFlows'|'getTaskFlow'|'workerProjection'|'activeUserWorksCount'|'pauseTaskFlow'|'resumeTaskFlow'|'cancelTaskFlow'|'retryTaskFlowNode'|'excludeTaskFlowFailed'|'approveTaskFlowNode'|'previewAction'|'decideAction'|'assistantActions'|'benchmarkDraftOptions'|'prepareBenchmarkDraft'|'dockOverview'|'dockOperations'|'dockPoll'|'dockCoverage'|'dockReceipts'|'dockTopology'|'dockRevision'|'dockChart'|'dockOriginal'|'control'|'offerCard'|'runtimeTask'|'answerRuntimeQuestion'|'wakeRuntime'|'assistantStreams'|'configTemplatesState'|'configUpdatePreview'|'configUpdateApprove'|'configUpdateVerify'|'configDiffWaive'|'configAssetView'|'configAssetBindTemplate'|'configAssetUnbindTemplate'|'configAssetStageSwitches'|'configTemplateCandidates'|'configAssetAddresses'|'configAssetDirectMonitor'|'configAssetPromoteIdentity'|'configGatherLive'|'configObservationList'|'configSeedingDraft'|'configSeedingCommit'|'acknowledgeWatchdog'|'admitDiscoveryBatch'|'decideTaskProposal'|'submitFollowup'|'listArtifacts'|'deleteArtifact'|'cleanupUnreferencedArtifacts'|'listStagedArtifacts'|'cleanupExpiredStagedArtifacts'|'confirmStageArtifact'|'cancelStageArtifact'|'changeStageDirAndRetry'
type BenchMethod='reconcileUnknown'|'previewRevision'|'reviseAccepted'|'skipStep'
type PodMethod='runNhc'|'activate'|'accept'
type IncidentMethod='create'|'manualRepairOptions'|'previewManualRepair'|'beginManualRepair'|'reportManualRepair'|'manualRepairStatus'|'retryDrainSample'|'detail'|'advanceStep'|'recheck'|'addHypothesis'|'recordReplacement'|'retainRequalification'|'closeAfterServing'
type LedgerMethod='applyLifecycle'|'assetDetail'|'clusterTrends'|'listDiscoveryPlans'|'scanNow'|'manualRegister'|'previewTopologyEdit'|'commitTopologyEdit'|'previewDiscoveryBatch'|'reviewUnpairedMac'
type Uri=`cluskit.configuration/${'reviewAdmissionAudit'|'confirmAdmissionAudit'|'withdrawAdmissionAudit'}`|'cluskit.mcp/readReceipt'|'cluskit.rsi/getReplayReport'|'cluskit.rsi/runReplay'|'cluskit.rsi/signProposal'|'cluskit.rsi/rollbackOrDisable'|'cluskit.rsi/reconcilePublication'|`cluskit.ui/${UiMethod}`|`cluskit.bench/${BenchMethod}`|`cluskit.pod/${PodMethod}`|`cluskit.incident/${IncidentMethod}`|`cluskit.ledger/${LedgerMethod}`|HealthUri|ServingUri|'cluskit.delivery/read'
export type DockCall=<T>(route:Uri,request:object,signal?:AbortSignal)=>Promise<T>
type Read<T>={value:T|null;loading:boolean;error:boolean;refresh:()=>void}
type Open=(kind:DockKind)=>void
export interface DockBase {
 target:DockTarget; call:DockCall; visible:boolean; signal:AbortSignal; quarantined:boolean
 assistantStore?:AssistantStore
 fileActions?:ReceiptFileActions|undefined
 synchronizing?:boolean
 canReference?:boolean
 resume?:(()=>boolean)|undefined
 open:Open; openTask?:((taskId:string,kind:DockKind)=>void)|undefined; openFiles?:((path?:string)=>void)|undefined; reference:()=>void; locate:()=>void; locateActivity?:()=>void; refreshScope:(signal:AbortSignal)=>Promise<void>
}
const text=(v:unknown)=>typeof v==='string'?v.slice(0,360):''
const time=(s:number|null|undefined)=>s==null?'无记录':new Date(s).toLocaleString('zh-CN',{hour12:false})
const visibleCell=(a:unknown)=>typeof a==='number'&&Number.isFinite(a)?String(a):'—'
const problem=(error:unknown)=>{
 const s=error instanceof Error?error.message:''
 if(/manual_mac_review_ineligible/u.test(s))return '该候选包含多张网卡或不满足单网卡核验条件，请改用「手工录入离线资产」或在带内补齐序列号等硬件信息后重新发现。'
 if(/manual_mac_review_conflict/u.test(s))return '该候选硬件信息与台账现有资产冲突，请核对现有资产记录。'
 if(/discovery_no_candidates/u.test(s))return '当前批次没有可处理的候选设备，请刷新查看最新状态。'
 if(/no such column|no such table|db_schema_error/iu.test(s))return '服务端数据库结构异常（db_schema_error），请检查迁移或查看服务端日志。'
 if(/SQLITE_CONSTRAINT|CHECK constraint|FOREIGN KEY|UNIQUE constraint|db_constraint_error/iu.test(s))return '数据约束校验未通过（db_constraint_error），请核对关联数据或查看服务端日志。'
 if(/SQLITE_|db_error/iu.test(s))return '服务端数据库操作失败（db_error），请稍后重试或查看服务端日志。'
 if(/conflict|stale|revision|changed|drift/u.test(s))return '记录已变化，请重新核对当前信息。'
 if(/incident_recovery_already_verified|incident_recovery_refresh_pending/u.test(s))return '当前服务核验状态已变化，请查看最新状态。'
 if(/quarantine/u.test(s))return '恢复隔离期间不能执行此操作。'
 if(/scope|forbidden|unauthor|owner/u.test(s))return '当前会话没有该事项的操作权限。'
 if(/invalid_[a-z0-9_]+/u.test(s)){const code=/invalid_[a-z0-9_]+/u.exec(s)?.[0];return `请求参数无效（${code}），请核对输入后重试。`}
 if(/internal_error/u.test(s))return '服务端内部执行异常（internal_error），请查看服务端日志或重试。'
 const safeCode=/^[a-z0-9_]{2,64}$/u.test(s)?s:null
 return safeCode?`操作未能完成（${safeCode}），请核对依据、权限和连接后再试。`:'未能完成此操作。请核对依据、权限和连接后再试。'
}
export const assetNames={
 pending_admission:'待纳管',pending_review:'待复核',pending_identity:'待补齐身份',pending_debug:'待调试',debugging:'调试中',
 pending_delivery:'待交付',in_service:'在役',maintenance:'维护中',retired:'已退役',
} satisfies Record<AssetState,string>
const tone:Record<AssetState,string>={pending_admission:'gray',pending_review:'amber',pending_identity:'amber',pending_debug:'blue',debugging:'blue',pending_delivery:'blue',in_service:'green',maintenance:'amber',retired:'gray'}
const tagTone:Record<string,TagTone>={gray:'neutral',blue:'info',green:'success',amber:'warning',red:'danger'}
export function Tag({label,tone='gray'}:{label:string;tone?:string}){return <DshTag className="cluskit-dock-tag" tone={tagTone[tone]??'neutral'}>{label}</DshTag>}
export function AssetTag({state}:{state:string}) {
 return Object.hasOwn(assetNames,state)?<Tag label={assetNames[state as AssetState]} tone={tone[state as AssetState]}/>:<Tag label="待核实"/>
}
function Box({title,aside,children}:{title:string;aside?:ReactNode;children?:ReactNode}){
 return <section className="cluskit-dock-box"><header><h3>{title}</h3>{aside}</header>{children}</section>
}
function Fields({rows}:{rows:readonly [string,ReactNode][]}){return <dl className="cluskit-dock-fields">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
function Info({children}:{children:ReactNode}){return <p className="cluskit-dock-info">{children}</p>}
function Wait<T>({read}:{read:Read<T>}){
 return read.error?<div className="cluskit-dock-warn" role="alert">未能读取记录。 <Button variant="outline" size="sm" onClick={read.refresh}>重试</Button></div>
  :<p role="status" className="cluskit-dock-info">正在读取记录…</p>
}
function useRead<T>(base:Pick<DockBase,'target'|'signal'|'visible'|'call'>,route:Uri,query:object,sourceVersion=''):Read<T>{
 const wire=JSON.stringify(query)
 const [rev,bump]=useState(0),[state,set]=useState<{key:string;version:string;value:T|null;error:boolean;loading:boolean}>({key:'',version:'',value:null,error:false,loading:true})
 const key=JSON.stringify([base.target.sessionId,base.target.taskId,route,wire])
 const version=JSON.stringify([rev,sourceVersion])
 const request=useMemo(()=>JSON.parse(wire) as object,[wire])
 const refresh=useCallback(()=>bump(x=>x+1),[])
 useLayoutEffect(()=>{
  if(!base.visible||base.signal.aborted)return
  const active=new AbortController(),signal=AbortSignal.any([active.signal,base.signal])
  set(old=>({key,version,value:old.key===key?old.value:null,loading:true,error:false}))
  void base.call<T>(route,request,signal).then(value=>{
   if(!signal.aborted)set({key,version,value,loading:false,error:false})
  },()=>{
   if(!signal.aborted)set(old=>({key,version,value:old.key===key?old.value:null,loading:false,error:true}))
  })
  return ()=>active.abort()
 },[version,key,base.call,base.signal,base.visible,route,request])
 return {value:base.visible&&state.key===key?state.value:null,loading:state.key!==key||state.version!==version||state.loading,error:state.key===key&&state.error,refresh}
}
function useCommand(b:DockBase,refresh:()=>void){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null)
 const active=useRef<AbortController|null>(null)
 const keys=useRef(new Map<string,string>())
 useLayoutEffect(()=>()=>{active.current?.abort();active.current=null},[b.visible,b.target.sessionId,b.target.taskId,b.signal])
 const run=async <T,>(route:Uri,q:object,{write=true,allowQuarantine=false,withKey=true,successMessage,verify}:{write?:boolean;allowQuarantine?:boolean;withKey?:boolean;successMessage?:string|((reply:T)=>string);verify?:(reply:T,key:string|undefined)=>boolean}={}):Promise<T|null>=>{
  if(active.current||!b.visible||b.signal.aborted||write&&(b.synchronizing||b.quarantined&&!allowQuarantine))return null
  const c=new AbortController(),signal=AbortSignal.any([c.signal,b.signal]),digest=route+'\n'+JSON.stringify(q)
  let request=q
  if(write&&withKey){
   let key=keys.current.get(digest)
   if(key===undefined){
    key=globalThis.crypto.randomUUID();keys.current.set(digest,key)
    if(keys.current.size>16)keys.current.delete(keys.current.keys().next().value!)
   }
   request={...q,requestKey:key}
  }
  active.current=c;setBusy(true);setMessage(null)
  try{
   const result=await b.call<T>(route,request,signal)
   if(signal.aborted)return null
   if(verify&&!verify(result,keys.current.get(digest)))throw Error('reply_changed')
   if(write){
    keys.current.delete(digest)
    // Keep Composer/Todo targets on the same confirmed revision as this
    // panel. Do not advertise refreshed detail while its sibling still has
    // an old control version that would reject a legitimate new followup.
    const caughtUp=await b.refreshScope(signal).then(()=>true,()=>false)
    if(signal.aborted)return null
    // scanNow acknowledges a local lease, not a remote result. Only the
    // task-bound discovery view below can attest complete/partial outcomes.
    const baseMsg=typeof successMessage==='function'?successMessage(result):successMessage
    setMessage(baseMsg
     ?(caughtUp?baseMsg:`${baseMsg}会话列表仍在同步。`)
     :route==='cluskit.ledger/scanNow'
      ?caughtUp?'发现请求已登记。':'发现请求已登记；会话列表仍在同步。'
      :caughtUp?'已收到最新回执。':'已收到操作回执；会话列表仍在同步。')
    refresh()
   }
   return result
  }catch(e){
   if(!signal.aborted)setMessage(problem(e))
   return null
  }finally{
   if(active.current===c){active.current=null;if(!signal.aborted)setBusy(false)}
  }
 }
 return {busy:busy||b.synchronizing===true,message,run}
}
function Feedback({value}:{value:string|null}){return value?<p className="cluskit-dock-info" role="status">{value}</p>:null}
function canResume(b:DockOverview){return b.task.controlIntent==='pause'||b.task.status==='interrupted'}
function actionLabel(b:DockOverview){return canResume(b)?'恢复推进':'暂停新工作'}
function useTaskControl(b:DockBase,o:DockOverview,refresh:()=>void){
 const c=useCommand(b,refresh)
 const [uncertain,mark]=useState<string|null>(null)
 const snapshot=b.assistantStore?.snapshot()
 const plan=!b.quarantined&&b.visible&&!b.signal.aborted&&!b.synchronizing?localStop(snapshot,b.target,o):undefined
 const unknown=!!plan&&uncertain===plan.key
 const stop=async()=>{
  if(!plan||unknown||c.busy||localStop(b.assistantStore?.snapshot(),b.target,o)?.key!==plan.key)return
  const result=await c.run<{id:string;status:string;controlIntent:string}>('cluskit.ui/control',plan.request,{
   withKey:false,
   successMessage:r=>r.status==='cancelled'?'任务已取消。':'已提交取消请求。',
  })
  b.assistantStore?.refresh()
  if(!b.signal.aborted&&(!result||result.id!==o.task.id||result.controlIntent!=='stop'||result.status!=='cancelled')){
   mark(plan.key)
   refresh()
  }
 }
 return {...c,plan,stop,unknown,action:()=>{
  const resume=canResume(o)
  return c.run('cluskit.ui/control',{...b.target,intent:resume?'run':'pause',
   expectedControlRevision:o.task.controlRevision,reason:resume?'用户在事项详情继续任务':'用户在事项详情暂停新工作'},
   {withKey:false,successMessage:resume?'任务已恢复推进。':'任务已暂停。'})
 },
  allowed:!b.quarantined&&o.task.controlIntent!=='stop'&&['active','waiting_user','interrupted'].includes(o.task.status)}
}
const incidentStages=['1. 观测与取证','2. 根因确认','3. 维护与复检','4. 恢复关单'] as const
const incidentPhases:Record<string,string>={completed:'已完成',in_progress:'当前阶段',failed:'未通过',pending:'尚未开始',blocked:'待核对'}
const workOrderLabels:Record<string,string>={
 queued:'待核对排空状态',claimed_unknown:'已领取，排空结果待核对',withdrawn:'排空核对已撤回',not_drained:'未确认排空',
 waiting_ticket:'等待人工维修回报',awaiting_rediscovery:'待核对维修后身份',
 running:'复检已登记，结果待核对',superseded:'复检依据已变化',unhealthy:'独立复检未通过',recheck_verified:'本次独立复检已通过',
}
function workOrderLabel(repair:NonNullable<IncidentDetail['manualRepair']>){
 // A report always carries a boolean: false means no replacement, not no report.
 if(repair.stage==='unknown')return repair.partsReplaced===null?'排空结果待核对':'复检结果待核对'
 return Object.hasOwn(workOrderLabels,repair.stage)?workOrderLabels[repair.stage]!:'待核对'
}
function DisabledHint({reason}:{reason:string|null}){
 return reason?<small className="cluskit-dock-disabled-hint">{reason}</small>:null
}
function RetestTransition({step,busy,submit}:{step:IncidentRetestStep;busy:boolean;submit:ReturnType<typeof useCommand>['run']}){
 const {objectRef,expectedGeneration,expectedRevision,expectedTopologyRevision,evidenceRef,targetState}=step
 const request={objectRef,expectedGeneration,expectedRevision,expectedTopologyRevision,evidenceRef,targetState,reason:'核对事故复检交接，登记维修后重新调试'}
 return <div className="cluskit-incident-action-item">
  <ConfirmAction size="sm" variant="outline" disabled={busy} confirmation={{
   key:JSON.stringify(request),title:'核对维修后的三项台账变更',confirmLabel:'确认登记三项变更',
   description:step.displayName+' · '+step.address+' · 整机序列号 '+step.serial+'。复检有效至 '+time(step.expiresAt)+
    '。当前仍在维护。确认后一次登记：① 退出维护转为待复核；② 身份复核后转为待调试；③ 转为调试中。不会启动测试、恢复服务或关单。'
  }} onConfirm={()=>{void submit<{receiptId:string;objectRef:string;revision:number;changed:{objectRef:string;fromState:string;toState:string;revision:number}[]}>('cluskit.ledger/applyLifecycle',request,{
   verify:r=>!!r.receiptId&&r.objectRef===objectRef&&r.revision===expectedRevision+3&&r.changed.length===3&&
    r.changed.every((c,n)=>c.objectRef===objectRef&&c.revision===expectedRevision+n+1&&
     c.fromState===['maintenance','pending_review','pending_debug'][n]&&c.toState===['pending_review','pending_debug','debugging'][n])
  })}}>核对维修后台账</ConfirmAction>
  <DisabledHint reason={busy?'正在提交操作，请稍候':null}/>
 </div>
}
function Incident({b,o,i,refresh}:{b:DockBase;o:DockOverview;i:DockIncident;refresh:()=>void}){
 const version=JSON.stringify([i.revision,o.recoveryGeneration,o.task.controlRevision])
 const scope=b.assistantStore?.snapshot(),expectedBindingRevision=scope?.data?.bindingRevision
 const data=useRead<IncidentDetail>(b,'cluskit.incident/detail',{...b.target,incidentId:i.id,expectedBindingRevision},version)
 const target=useRead<InvestigationTarget>({...b,visible:b.visible&&i.stage<=2},'cluskit.ledger/assetDetail',{objectRef:i.targetRef},version)
 const recovery=useRead<{retest?:IncidentRetestStep;required:boolean;supported:boolean;handoffRetained:boolean;canRetain:boolean;serving:{servingPlanId:string;activatedAt:number}|null;refresh:{servingPlanId:string;state:'available'|'pending'|'verified'|'failed'|'unknown'}|null}>({...b,visible:b.visible&&data.value?.stepNo===5&&data.value?.status!=='closed'},'cluskit.serving/incidentRecoveryStatus',{sessionId:b.target.sessionId,incidentId:i.id},String(data.value?.revision??''))
 const c=useCommand(b,()=>{data.refresh();recovery.refresh();refresh()})
 const [note,setNote]=useState('')
 const snapshot=data.value,probe=recovery.value?.refresh
 const retest=recovery.value?.retest
 useLayoutEffect(()=>{
  if(!retest||!b.visible||b.signal.aborted)return
  const timer=setTimeout(recovery.refresh,Math.max(1000,retest.expiresAt-Date.now()+5))
  return ()=>clearTimeout(timer)
 },[b.signal,b.visible,recovery.refresh,retest])
 const q=snapshot?{incidentId:i.id,expectedRevision:snapshot.revision,expectedGeneration:o.recoveryGeneration,note:note.trim()}:null
 const same=snapshot&&!data.error&&!data.loading&&snapshot.incidentId===i.id&&snapshot.targetRef===i.targetRef&&snapshot.taskId===b.target.taskId&&snapshot.revision===i.revision
 const repair=same?snapshot.manualRepair:null
 // Signing the final incident step does not accept the investigation task.
 const current=scope?.data?.items?.find(item=>item.id===b.target.taskId)
 const awaitingOutcome=same&&snapshot.status==='closed'&&i.status==='closed'&&snapshot.revision===i.revision&&
  snapshot.stepNo===i.stage&&i.stage===5&&!!snapshot.finalLifecycle&&!snapshot.readOnly&&!repair?.historyOnly&&
  scope?.phase==='ready'&&assistantOnly(scope)&&scope.current===b.target.sessionId&&Number.isSafeInteger(expectedBindingRevision)&&
  scope.data?.recovery.generation===o.recoveryGeneration&&!scope.data.recovery.quarantined&&!b.quarantined&&!b.synchronizing&&
  o.task.kind==='incident'&&current?.id===o.task.id&&current.revision===o.task.revision&&current.controlRevision===o.task.controlRevision&&
  o.task.status==='waiting_user'&&current.status===o.task.status&&o.task.reason==='input_required'&&current.reason===o.task.reason&&
  o.task.controlIntent==='run'&&current.controlIntent==='run'&&o.task.accepted===false&&current.accepted===false
 // Step 4 records both absent proof and a negative sample as failed. Only
 // reinterpret that label for a matching, still-held work order.
 const unknownCheck=repair?.stage==='unknown'&&repair.held&&typeof repair.partsReplaced==='boolean'&&
  snapshot?.revision===i.revision&&snapshot.stepNo===i.stage&&i.stage===4
 const buttonsAvailable=q&&same&&!repair?.blocked&&!repair?.historyOnly&&!b.synchronizing&&snapshot.stepNo===i.stage&&
  snapshot.revision===i.revision&&!snapshot.readOnly&&snapshot.status!=='closed'&&!b.quarantined
 const s1=i.steps.find(x=>x.number===1),s2=i.steps.find(x=>x.number===2),s3=i.steps.find(x=>x.number===3),s4=i.steps.find(x=>x.number===4),s5=i.steps.find(x=>x.number===5)
 const pipelineStates:('done'|'current'|'warn'|'pending')[]=[
  s1?.status==='completed'||i.stage>1?'done':'current',
  s2?.status==='completed'||i.stage>2?'done':i.stage===2&&i.status!=='closed'?'current':'pending',
  i.stage>=5||i.status==='closed'||(s3?.status==='completed'&&s4?.status==='completed')?'done':(i.stage===3||i.stage===4)?(unknownCheck||repair?.stage==='unknown'||s4?.status==='failed'?'warn':'current'):'pending',
  i.status==='closed'||s5?.status==='completed'?'done':i.stage===5?'current':'pending',
 ]
 const confirmedHypothesis=same?(snapshot.hypotheses?.find(h=>h.hypothesisId===snapshot.confirmedHypothesisId)??snapshot.hypotheses?.[0]??null):null
 const latestRecheck=same?snapshot.rechecks?.at(-1):undefined
 const refreshDisabledReason=b.synchronizing?'会话状态同步中，暂不可刷新':c.busy?'正在提交操作，请稍候':null
 const canRetryUnknown=!!(same&&repair?.stage==='unknown'&&!repair.historyOnly&&snapshot.status!=='closed')
 const retryDrainReason=!canRetryUnknown?null
  :c.busy?'正在提交或刷新操作，请稍候'
  :b.synchronizing?'会话状态同步中，请稍候'
  :b.quarantined?'恢复隔离期间不可重新采样'
  :repair?.partsReplaced===null?(expectedBindingRevision===undefined?'缺少助手绑定版本，请刷新后再试':snapshot?.revision!==i.revision?'故障单版本已变化，请先刷新':null)
  :(!note.trim()?'请先填写人工核实说明后再重新采样':o.asset?.ref!==i.targetRef||o.asset.state!=='maintenance'?'设备当前不在维护态，不能重跑独立健康检查':null)
 const recheckReason=c.busy?'正在提交操作，请稍候':!note.trim()?'请先填写人工核实说明后再重跑复检':null
 const replaceReason=c.busy?'正在提交操作，请稍候':!note.trim()?'请先填写人工核实说明后再确认现场换件':null
 const retainReason=c.busy?'正在提交操作，请稍候':null
 const refreshRecoveryReason=c.busy?'正在提交操作，请稍候':null
 const closeServingReason=c.busy?'正在提交操作，请稍候':!note.trim()?'请先填写人工核实说明后再签署关单':null
 const closeNhcReason=c.busy?'正在提交操作，请稍候':!snapshot?.nhcEvidenceId?'尚未取得有效的独立健康检查通过证据':!note.trim()?'请先填写人工核实说明后再签署验收':null
 const draftReason=b.synchronizing?'会话状态同步中，暂不可生成草稿':!same?'正在读取故障详情，请稍候':null
 const fillExperienceDraft=()=>{
  if(!same||b.synchronizing)return
  const draft=[
   `请帮我将本次故障（${o.asset?.name??'当前资产'}）整理为排障经验与 Skill 草稿：`,
   confirmedHypothesis?`- 根因假设：${confirmedHypothesis.summary}`:`- 当前阶段：${incidentStages[Math.min(3,i.stage>=5?3:i.stage>=3?2:Math.max(0,i.stage-1))]}`,
   confirmedHypothesis?.supportingObservationIds.length?`- 支持证据：${confirmedHypothesis.supportingObservationIds.join('、')}`:null,
   repair?.ticketRef?`- 维修工单：${repair.ticketRef}（${repair.partsReplaced===true?'已换件':repair.partsReplaced===false?'未换件':'未回报'}）`:null,
   snapshot.nhcEvidenceId?`- 独立复检证据：${snapshot.nhcEvidenceId}`:null,
   '请提炼排查路径、关键核验点与回退注意事项，先输出草稿供我审核，不要直接改写已启用规则。',
  ].filter(Boolean).join('\n')
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:draft}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:b.target.sessionId}))
 }
 return <Box title="故障排查与修复闭环" aside={<Tag label={i.status==='closed'?'已关单':'仅只读观测'} tone={i.status==='closed'?'green':'amber'}/>}>
  {awaitingOutcome&&<Fields rows={[['故障单','已关闭'],['调查成果','尚未验收']]}/>}
  {same&&o.task.accepted&&<Info>任务成果：已验收</Info>}
  <ol className="cluskit-incident-pipeline" aria-label="故障处理四步流程">{incidentStages.map((label,n)=>{
   const state=pipelineStates[n]!
   return <li key={label} className="cluskit-incident-pipeline-item" aria-current={state==='current'||state==='warn'?'step':undefined}>
    <span className={`cluskit-incident-step-pill is-${state}`}>{state==='done'?<IconCheckOutlineRegular size={12} aria-hidden/>:state==='current'?<StateDot state="ongoing" size={8}/>:state==='warn'?<IconWarningTriangleOutlineRegular size={12} aria-hidden/>:null} {label}</span>
    {n<incidentStages.length-1&&<IconChevronRightOutlineRegular size={12} aria-hidden className="cluskit-dock-arrow"/>}
   </li>
  })}</ol>
  <Info>助手可比对证据（支持单条可信证据立假设），不能代你确认根因、标记修复或变更设备状态。</Info>
  {same&&(snapshot.stepNo>=3||confirmedHypothesis)&&<div className="cluskit-incident-card">
   <strong>根因与证据链</strong>
   {confirmedHypothesis?<>
    <p className="cluskit-dock-summary">{confirmedHypothesis.summary}</p>
    <small>支持证据：{confirmedHypothesis.supportingObservationIds.join('、')} · 反证：{confirmedHypothesis.counterObservationIds.length?confirmedHypothesis.counterObservationIds.join('、'):'未提供（单条可信证据可立假设）'}</small>
   </>:<small>尚未确认根因假设。</small>}
  </div>}
  {data.loading&&!data.error&&<Info>正在核对最新证据…</Info>}
  {data.error&&<Wait read={data}/>}
  {same&&snapshot.stepNo>=3&&<div className="cluskit-dock-form cluskit-incident-card" role="group" aria-label="人工维修工单">
   <strong>人工维护登记与独立健康复检</strong>
   {repair&&<>
    <p className="cluskit-dock-summary">工单 {repair.ticketRef} · <Tag label={workOrderLabel(repair)} tone={repair.historyOnly?'gray':repair.stage==='unknown'?'amber':repair.blocked?'amber':'blue'}/> · {repair.partsReplaced===null?'尚未回报换件':repair.partsReplaced?'已换件':'未换件'}</p>
    <Info>{repair.historyOnly?'仅供核对历史记录，不能据此继续操作。':'工单回报不等于复检通过，复检通过也不代表已恢复服务。'}</Info>
   </>}
   {canRetryUnknown&&<>
    <Info>{repair?.partsReplaced===null?'排空采样结果未知（可能超时或未取得完整回执），不会永久锁死；可点击「重新采样」按原工单方案重新发起排空采样。':'独立复检结果待核对，请填写人工核实说明后点击「重新采样」重新发起复检。'}</Info>
    <div className="cluskit-incident-action-item">
     <Button variant="primary" size="sm" disabled={!!retryDrainReason} onClick={()=>{
      if(repair?.partsReplaced===null){
       void c.run('cluskit.incident/retryDrainSample',{sessionId:b.target.sessionId,expectedBindingRevision:expectedBindingRevision!,incidentId:i.id,expectedRevision:snapshot.revision,expectedGeneration:o.recoveryGeneration})
      }else if(q){
       void c.run('cluskit.incident/recheck',q)
      }
     }}>重新采样</Button>
     <DisabledHint reason={retryDrainReason}/>
    </div>
   </>}
   {expectedBindingRevision!==undefined&&!c.busy&&snapshot.revision===i.revision&&snapshot.stepNo===i.stage&&
    <IncidentWorkOrder b={b} snapshot={snapshot} controlRevision={o.task.controlRevision} refresh={()=>{data.refresh();refresh()}}
     query={{...b.target,incidentId:i.id,expectedBindingRevision,expectedRevision:i.revision,expectedGeneration:o.recoveryGeneration}}/>}
   <div className="cluskit-incident-action-item">
    <Button variant="outline" size="sm" disabled={!!refreshDisabledReason} onClick={()=>{data.refresh();recovery.refresh();refresh()}}>刷新工单记录</Button>
    <DisabledHint reason={refreshDisabledReason}/>
   </div>
  </div>}
  {buttonsAvailable&&<div className="cluskit-dock-form">
   {snapshot.stepNo<=2?(target.loading||target.error||!target.value?<Wait read={target}/>:
    <IncidentInvestigation key={JSON.stringify([b.target.sessionId,i.id,version,target.value.asset.physical_key,target.value.asset.revision])}
     snapshot={snapshot} target={target.value} generation={o.recoveryGeneration}
     busy={c.busy||o.task.controlIntent!=='run'||!['active','waiting_user'].includes(o.task.status)} run={c.run}/>)
    :<label>人工核实说明 *<OpsTextArea value={note} maxLength={500} onChange={e=>setNote(e.currentTarget.value)}/></label>}
   {[3,4,5].includes(snapshot.stepNo)&&o.asset?.ref===i.targetRef&&o.asset.state==='maintenance'&&<div className="cluskit-incident-action-item">
    <Button variant="outline" size="sm" disabled={!!recheckReason} onClick={()=>{void c.run('cluskit.incident/recheck',q)}}>重跑独立健康检查</Button>
    <DisabledHint reason={recheckReason}/>
   </div>}
   {snapshot.stepNo===3&&<div className="cluskit-incident-action-item">
    <ConfirmAction variant="outline" size="sm" disabled={!!replaceReason}
     confirmation={{title:'确认现场换件',description:'确认已完成现场换件。与换件相关的旧验收证据会失效。',confirmLabel:'确认换件',key:JSON.stringify(q)}}
     onConfirm={()=>{void c.run('cluskit.incident/recordReplacement',q)}}>确认已完成现场换件</ConfirmAction>
    <DisabledHint reason={replaceReason}/>
   </div>}
   {snapshot.stepNo===5&&(recovery.loading||recovery.error||!recovery.value?<Wait read={recovery}/>:recovery.value.required?<>
    {!recovery.value.supported&&<Info>当前对象不支持在此签署服务恢复，事故保持未关闭。</Info>}
    {recovery.value.supported&&recovery.value.canRetain&&!recovery.value.handoffRetained&&!probe&&!recovery.value.serving&&
     snapshot.status==='recheck_pending'&&snapshot.nhcEvidenceId&&o.asset?.ref===i.targetRef&&o.asset.state==='maintenance'&&
     o.task.controlIntent==='run'&&['active','waiting_user'].includes(o.task.status)&&!c.busy&&!b.signal.aborted&&
     <Info>如需重新验收，请先保存本次交接，再退出维护。保存时会核对复检证据，不会启动测试或恢复服务。</Info>}
    {recovery.value.canRetain&&<div className="cluskit-incident-action-item">
     <Button variant="outline" size="sm" disabled={!!retainReason} onClick={()=>{void c.run('cluskit.incident/retainRequalification',{sessionId:b.target.sessionId,incidentId:q.incidentId,expectedRevision:q.expectedRevision,expectedGeneration:q.expectedGeneration})}}>保存复检交接</Button>
     <DisabledHint reason={retainReason}/>
    </div>}
    {retest&&recovery.value.handoffRetained&&!probe&&!recovery.value.serving&&recovery.value.supported&&
     snapshot.status==='recheck_pending'&&snapshot.nhcEvidenceId===retest.evidenceId&&snapshot.revision===retest.incidentRevision&&
     retest.incidentId===i.id&&retest.taskId===o.task.id&&retest.objectRef===o.asset?.ref&&o.asset.kind==='node'&&
     o.asset.state===retest.fromState&&retest.expectedGeneration===o.recoveryGeneration&&retest.bindingRevision===expectedBindingRevision&&
     !b.synchronizing&&!b.quarantined&&!snapshot.readOnly&&o.task.controlIntent==='run'&&['active','waiting_user'].includes(o.task.status)&&!b.signal.aborted&&retest.expiresAt>Date.now()&&
     <RetestTransition step={retest} busy={c.busy} submit={c.run}/>}
    {recovery.value.handoffRetained&&!recovery.value.serving&&<Info>{probe
     ?probe.state==='pending'?'正在复核原计划，结果出来前不能关单。'
      :probe.state==='failed'?'最近一次复核未通过。核对原因后，可重新发起只读复核。'
      :probe.state==='unknown'?'最近一次复核未取得有效证据，事故保持未关闭。'
      :'当前服务证据已过期，需复核原计划后再签署。'
     :o.asset&&['maintenance','pending_review','pending_debug'].includes(o.asset.state)?
       retest?'交接已保存。核对本次三项台账变更后再一次确认；确认前仍在维护。':'交接已保存。当前无法确认下一步，请核对复检时效、节点身份和占用情况。'
     :'交接已保存。完成重新资格测试后，在该测试的「实际服务交付」中关联本次事故；业务核验通过后再回来关单。'}
     {' '}<Button variant="outline" size="sm" onClick={recovery.refresh}>查看最新状态</Button></Info>}
    {probe&&probe.state!=='pending'&&!recovery.value.serving&&<div className="cluskit-incident-action-item">
     <ConfirmAction variant="outline" size="sm" disabled={!!refreshRecoveryReason}
      confirmation={{title:'发起只读服务复核',description:'仅复查原节点的调度与业务稳定性，不会重新上线、释放预约或自动关单。',confirmLabel:'确认复核',key:JSON.stringify([i.id,q.expectedGeneration,probe.servingPlanId,probe.state])}}
      onConfirm={()=>{void c.run('cluskit.serving/requestIncidentRecoveryRefresh',{sessionId:b.target.sessionId,incidentId:i.id,servingPlanId:probe.servingPlanId,expectedGeneration:q.expectedGeneration})}}>发起只读服务复核</ConfirmAction>
     <DisabledHint reason={refreshRecoveryReason}/>
    </div>}
    {recovery.value.serving&&<Button variant="outline" size="sm" onClick={recovery.refresh}>查看最新状态</Button>}
    {recovery.value.serving&&<div className="cluskit-incident-action-item">
     <ConfirmAction variant="primary" size="sm" disabled={!!closeServingReason}
      confirmation={{title:'确认关闭事故',description:'已核验这起事故关联的实际服务恢复。此操作只关单，不会重新上线或释放预约。',confirmLabel:'确认关单',key:JSON.stringify([q,recovery.value.serving.servingPlanId])}}
      onConfirm={()=>{void c.run('cluskit.incident/closeAfterServing',{...q,sessionId:b.target.sessionId,servingPlanId:recovery.value!.serving!.servingPlanId})}}>签署服务恢复并关单</ConfirmAction>
     <DisabledHint reason={closeServingReason}/>
    </div>}
   </>:<div className="cluskit-incident-action-item">
    <ConfirmAction variant="primary" size="sm" disabled={!!closeNhcReason}
     confirmation={{title:'确认复检验收',description:'签署本次独立复检，不代表业务恢复。',confirmLabel:'确认签署',key:JSON.stringify([q,snapshot.nhcEvidenceId])}}
     onConfirm={()=>{void c.run('cluskit.incident/advanceStep',{...q,stepNo:5})}}>签署复检验收</ConfirmAction>
    <DisabledHint reason={closeNhcReason}/>
   </div>)}
  </div>}
  <div className="cluskit-incident-card">
   <header><strong>故障复盘与经验沉淀</strong><Tag label="Skill 与记忆" tone="blue"/></header>
   <p className="cluskit-dock-summary">关单后可一键把本次排查路径保存为个人运维经验或 Skill 草稿，供后续同类故障参考（不会自动改写已启用规则，需你审核启用）。</p>
   <div className="cluskit-incident-action-item">
    <Button variant="outline" size="sm" disabled={!!draftReason} onClick={fillExperienceDraft}>生成排障经验草稿 ›</Button>
    <DisabledHint reason={draftReason}/>
   </div>
  </div>
  <OpsDisclosure title="技术与审计信息">
   <Fields rows={[
    ['故障单 ID',<code>{i.id}</code>],
    ['目标资产',<code>{i.targetRef}</code>],
    ['恢复代次',String(repair?.generation??o.recoveryGeneration)],
    ...(repair?[
     ['维修工单',repair.ticketRef] as [string,ReactNode],
     ['物理标识',repair.physicalKey] as [string,ReactNode],
     ['工单记录',<Tag label={workOrderLabel(repair)} tone={repair.historyOnly?'gray':repair.blocked?'amber':'blue'}/>] as [string,ReactNode],
     ['工单预约',repair.held?'仍保留':'无在用预约'] as [string,ReactNode],
     ['换件回报',repair.partsReplaced===null?'未回报':repair.partsReplaced?'已换件':'未换件'] as [string,ReactNode],
    ]:[]),
    ['复检摘要',latestRecheck?`共 ${snapshot!.rechecks.length} 次 · 最新：${latestRecheck.outcome}${snapshot?.nhcEvidenceId?' · 证据 '+snapshot.nhcEvidenceId:''}`:'暂无复检记录'],
   ]}/>
   {i.steps.some(step=>!!step.note)&&<ol className="cluskit-dock-steps">{i.steps.map(step=>step.note?<li key={step.number}>
    <strong>步骤 {step.number}</strong><Tag label={incidentPhases[step.status]??'待核对'} tone={step.number===i.stage?'blue':'gray'}/>
    <small>{text(step.note)}</small>
   </li>:null)}</ol>}
  </OpsDisclosure>
  <Feedback value={c.message}/>
 </Box>
}
// Only the expanded row reads stored receipts. dockPoll would actively contact the remote.
function TaskProgress({b,view,version}:{b:DockBase;view:RuntimeTaskView;version:string}){
 const read=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target,version)
 const rows=taskProgress(view,read.value?.receipts??[])
 return <>
  {read.error?<p role="status">回执未能同步，仅供查看已有记录。</p>:read.loading?<p role="status">正在读取回执…</p>:
   !rows.length?<p className="cluskit-dock-info">暂无带时间的进程记录。</p>:null}
  {!!rows.length&&<ol className="cluskit-task-progress" aria-label="任务进程记录，最近在前">
   {rows.map(row=><li key={row.key}>
    <time dateTime={new Date(row.at).toISOString()}>{time(row.at)}</time>
    <span>{row.label}</span><DshTag tone={row.badge[1]}>{row.badge[0]}</DshTag>
   </li>)}
  </ol>}
  {(view.runs.length>=20||view.reports.length>=20||read.value?.receipts.length===100)&&<small>仅显示最近读取的记录。</small>}
 </>
}
function WorkerExecutorHead({b,o,projection}:{b:DockBase;o:DockOverview;projection:WorkerProjectionData|null}){
 const hasActiveExternalJob=o.task.reason==='external_operation_running'||Boolean(o.externalJobs?.some(j=>j.state==='running'||j.state==='unknown'))
 const workerMeta=hasActiveExternalJob?'等待后台任务完成':projection?.toolCalls.length?`主执行器 · ${projection.toolCalls.length} 次调用`:'主执行器'
 return <div className="cluskit-worker-card-head">
  <div className="cluskit-worker-card-id">
   <span className={`cluskit-worker-dot${o.task.status==='running'||hasActiveExternalJob?' is-live':''}`} aria-hidden="true"/>
   <strong>Worker-1</strong>
   <span className="cluskit-worker-meta">· {workerMeta}</span>
  </div>
  <div className="cluskit-worker-card-links">
   {b.canReference&&<Button size="sm" variant="outline" className="cluskit-worker-ask-btn" onClick={b.reference} title="引用当前任务在对话中追问">追问</Button>}
   <Button size="sm" variant="ghost" className="cluskit-worker-proj-btn" onClick={()=>b.open('cluskit-worker-projection')} title="打开 Worker 实时投影">实时投影 ↗</Button>
   {o.task.status==='interrupted'&&<Button size="sm" variant="ghost" onClick={()=>b.open('cluskit-trace-detail')} title="查看报错步骤详情">查看报错 ›</Button>}
  </div>
 </div>
}
function ExternalJobMonitorCard({jobs,loading=false,onRefresh}:{jobs:ExternalJobSnapshot[];loading?:boolean;onRefresh:()=>void}){
 const [checking,setChecking]=useState(false)
 const [syncHint,setSyncHint]=useState<string|null>(null)
 const hasPendingReconcile=jobs.some(j=>j.state==='running'||j.state==='unknown')
 useEffect(()=>{
  if(!checking)return
  if(!loading){
   const timer=window.setTimeout(()=>{
    setChecking(false)
    setSyncHint('已同步最新进度（'+new Date().toLocaleTimeString()+'）')
   },600)
   return ()=>window.clearTimeout(timer)
  }
 },[checking,loading])
 useEffect(()=>{
  if(!syncHint)return
  const timer=window.setTimeout(()=>setSyncHint(null),4000)
  return ()=>window.clearTimeout(timer)
 },[syncHint])
 if(!jobs.length)return null
 const stateMeta=(s:ExternalJobSnapshot['state']):{label:string;tone:'green'|'red'|'amber'|'blue'}=>
  s==='completed'?{label:'已完成',tone:'green'}:s==='failed'?{label:'已失败',tone:'red'}:s==='unknown'?{label:'确认结果中',tone:'amber'}:{label:'执行中',tone:'blue'}
 return <section className="cluskit-dock-focus-card" aria-label="后台异步作业监控" data-testid="cluskit-external-job-monitor">
  <header>
   <h3>后台异步作业监控</h3>
   <Tag label={jobs.some(j=>j.state==='running')?'运行中':jobs.some(j=>j.state==='unknown')?'确认结果中':jobs.some(j=>j.state==='failed')?'异常终止':'已完成'} tone={jobs.some(j=>j.state==='failed')?'red':jobs.some(j=>j.state==='unknown')?'amber':jobs.some(j=>j.state==='running')?'blue':'green'}/>
  </header>
  {jobs.slice(0,3).map(job=>{
   const meta=stateMeta(job.state)
   return <div key={job.waitId} style={{display:'flex',flexDirection:'column',gap:4,padding:'6px 0',borderTop:'1px solid var(--dsw-alias-border-subtle, rgba(0,0,0,0.08))'}}>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,minWidth:0}}>
     <span style={{fontSize:12,fontWeight:500,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={job.remoteJobId??job.waitId}>{job.providerName}{job.remoteJobId?` · ${job.remoteJobId}`:''}</span>
     <Tag label={meta.label} tone={meta.tone}/>
    </div>
    <div style={{fontSize:11,color:'var(--dsw-alias-label-secondary, #666)',display:'flex',gap:10,flexWrap:'wrap'}}>
     <span>{job.sourceKind==='discovery_lease'?'资产发现':job.sourceKind==='mcp_job'?'MCP 后台作业':'远端作业'}</span>
     {typeof job.pollCount==='number'&&job.pollCount>0&&<span>已查询 {job.pollCount} 次</span>}
     {job.progress&&<span>进度 {job.progress.done}/{job.progress.total}</span>}
     <span>更新于 {time(job.updatedAt)}</span>
    </div>
    {job.reason&&<div style={{fontSize:11,color:job.state==='failed'?'var(--dsw-alias-status-danger, #c62828)':'var(--dsw-alias-label-secondary, #666)'}}>原因：{job.reason}</div>}
    {job.recentLines.length>0&&<ul style={{margin:'2px 0 0',paddingLeft:16,fontSize:11,color:'var(--dsw-alias-label-secondary, #555)'}}>
     {job.recentLines.slice(-3).map((line,idx)=><li key={idx} style={{color:line.level==='error'?'var(--dsw-alias-status-danger, #c62828)':line.level==='warn'?'var(--dsw-alias-status-warning, #b26a00)':undefined}}>{line.text}</li>)}
    </ul>}
   </div>
  })}
  {hasPendingReconcile&&<div className="cluskit-dock-actions" style={{alignItems:'center',gap:8}}>
   <Button size="sm" variant="outline" disabled={checking||loading} onClick={()=>{setSyncHint(null);setChecking(true);onRefresh()}}>{checking?'刷新中…':'刷新进度'}</Button>
   {syncHint&&<span role="status" style={{fontSize:11,color:'var(--dsw-alias-label-secondary, #666)'}}>{syncHint}</span>}
  </div>}
 </section>
}
function WorkerSubagentsList({b,subagents}:{b:DockBase;subagents:WorkerProjectionData['subagents']|undefined}){
 if(!subagents?.length)return null
 return <div className="cluskit-worker-subagents">
  <OpsDisclosure title={`${subagents.length} 个只读 Subagent`}>
   <ul className="cluskit-worker-subagent-rows">{subagents.map(sub=>{
    const st=nodeStatusZh(sub.status)
    return <li key={sub.subagentId}>
     <span className="cluskit-worker-subagent-label" title={sub.objective||sub.label}>{sub.label||sub.subagentId}</span>
     <Tag label={st.text} tone={st.tone}/>
     <Button size="sm" variant="ghost" className="cluskit-worker-proj-btn" onClick={()=>b.open('cluskit-worker-projection')} title="在投影中查看 Subagent">投影 ↗</Button>
    </li>
   })}</ul>
  </OpsDisclosure>
 </div>
}
function TaskFlowSection({b,o,projection,onRefresh,actions}:{b:DockBase;o:DockOverview;projection:WorkerProjectionData|null;onRefresh:()=>void;actions?:ReactNode[]|undefined}){
 const [flowBusy,setFlowBusy]=useState(false)
 const [flowMsg,setFlowMsg]=useState('')
 const flow=projection?.flow??null
 const flowAct=async(route:`cluskit.ui/${'pauseTaskFlow'|'resumeTaskFlow'|'cancelTaskFlow'|'retryTaskFlowNode'|'excludeTaskFlowFailed'|'approveTaskFlowNode'}`,payload:object,msg:string)=>{
  setFlowBusy(true);setFlowMsg('')
  try{await b.call(route,payload,b.signal);setFlowMsg(msg);onRefresh()}
  catch(e){setFlowMsg(e instanceof Error?e.message:'操作未完成，请重试。')}
  finally{setFlowBusy(false)}
 }
 const openTrace=(taskId?:string|null)=>{
  if(taskId){if(b.openTask)b.openTask(taskId,'cluskit-trace-detail');else window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-trace-detail',sessionId:b.target.sessionId,taskId},cancelable:true}))}
  else b.open('cluskit-trace-detail')
 }
 const openProjection=(taskId:string)=>{
  if(b.openTask)b.openTask(taskId,'cluskit-worker-projection');else window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-worker-projection',sessionId:b.target.sessionId,taskId},cancelable:true}))
 }
 const approveGate=(nodeKey:string)=>{
  if(!flow)return
  void flowAct('cluskit.ui/approveTaskFlowNode',{flowId:flow.flowId,nodeKey,expectedRevision:flow.flowRevision,approvalDigest:`ui-approval:${flow.flowId}:${nodeKey}:${flow.flowRevision}`},'已批准审批门，下游节点开始推进。')
 }
 if(!flow||flow.nodes.length===0){
  return <section className="cluskit-worker-card" aria-label="执行单元与实时投影">
   <WorkerExecutorHead b={b} o={o} projection={projection}/>
   <WorkerSubagentsList b={b} subagents={projection?.subagents}/>
   {actions&&actions.length>0&&<div className="cluskit-worker-card-actions">{actions}</div>}
  </section>
 }
 const fst=flowStatusZh(flow.status)
 const nodeIndexByKey=new Map(flow.nodes.map((node,idx)=>[node.nodeKey,idx]))
 const depsFor=(nodeKey:string)=>flow.edges.filter(edge=>edge.toNodeKey===nodeKey).map(edge=>nodeIndexByKey.get(edge.fromNodeKey)).filter((idx):idx is number=>idx!==undefined).map(idx=>idx+1)
 const depthByKey=new Map<string,number>(flow.nodes.map(node=>[node.nodeKey,0]))
 for(let pass=0;pass<flow.nodes.length+1;pass++){
  let changed=false
  for(const edge of flow.edges){
   const parentDepth=depthByKey.get(edge.fromNodeKey)??0
   const nextDepth=parentDepth+1
   if((depthByKey.get(edge.toNodeKey)??0)<nextDepth){depthByKey.set(edge.toNodeKey,nextDepth);changed=true}
  }
  if(!changed)break
 }
 const columns=Math.max(1,...[...depthByKey.values()].map(v=>v+1))
 const rowCountByDepth=new Map<number,number>()
 const rowByKey=new Map<string,number>()
 for(const node of flow.nodes){
  const depth=depthByKey.get(node.nodeKey)??0
  const row=rowCountByDepth.get(depth)??0
  rowByKey.set(node.nodeKey,row);rowCountByDepth.set(depth,row+1)
 }
 const flowSummary=flow.summary??{}
 const manifestRef=typeof flowSummary.contextManifest==='string'?flowSummary.contextManifest:
  typeof flowSummary.contextManifestId==='string'?flowSummary.contextManifestId:
  typeof flowSummary.manifestId==='string'?flowSummary.manifestId:
  `随 Worker 运行生成（流 ${compactRef(flow.flowId)}）`
 const describeCondition=(expr:ConditionExpr)=>{
  const sourceIndex=nodeIndexByKey.get(expr.fromNodeKey)
  const source=sourceIndex!==undefined?`节点 ${sourceIndex+1}`:expr.fromNodeKey
  if(expr.kind==='anomaly')return `${source}存在异常`
  if(expr.kind==='healthy')return `${source}正常`
  if(expr.kind==='has_failures')return `${source}含失败目标`
  if(expr.kind==='all_succeeded')return `${source}全部成功`
  if(expr.kind==='field_equals')return `${source}.${expr.field??'字段'} = ${String(expr.equals??'')}`
  return expr.kind
 }
 const failureOf=(node:TaskFlowNodeRecord)=>{
  const out=node.outputRef??{}
  const failedTargets=node.targetOutcome?.failed??(Array.isArray(out.failedTargets)?out.failedTargets.filter((item):item is string=>typeof item==='string'):[])
  const reason=typeof out.failureReason==='string'?out.failureReason:
   typeof out.error==='string'?out.error:
   typeof out.summary==='string'&&(node.status==='failed'||node.status==='partial_completed')?out.summary:null
  return {reason,failedTargets}
 }
 const subagentsOf=(node:TaskFlowNodeRecord)=>{
  const labels:string[]=[]
  const out=node.outputRef??{}
  if(Array.isArray(out.subagents)){
   for(const item of out.subagents){
    if(typeof item==='string')labels.push(item)
    else if(item&&typeof item==='object'&&typeof (item as {label?:unknown}).label==='string')labels.push((item as {label:string}).label)
   }
  }
  if(node.taskId&&projection?.subagents?.length&&(projection.lockedTaskId===node.taskId||projection.task?.taskId===node.taskId)){
   for(const sub of projection.subagents)labels.push(sub.label||sub.subagentId)
  }
  return [...new Set(labels)].slice(0,4)
 }
 return <Box title={`任务编排视图 · ${patternZh(flow.pattern)}`} aside={<div className="cluskit-icon-bar">
  <Tag label={fst.text} tone={fst.tone}/>
  {flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-icon-btn" title="暂停任务流" disabled={flowBusy||b.quarantined}
   onClick={()=>void flowAct('cluskit.ui/pauseTaskFlow',{flowId:flow.flowId},'已暂停任务流。')}><IconPauseOutlineRegular size={12}/></Button>}
  {flow.status==='paused'&&<Button size="sm" variant="ghost" className="cluskit-icon-btn" title="恢复任务流" disabled={flowBusy||b.quarantined}
   onClick={()=>void flowAct('cluskit.ui/resumeTaskFlow',{flowId:flow.flowId},'已恢复任务流。')}><IconPlayOutlineRegular size={12}/></Button>}
  {flow.status!=='completed'&&flow.status!=='cancelled'&&<Button size="sm" variant="ghost" className="cluskit-icon-btn" title="取消任务流" disabled={flowBusy||b.quarantined}
   onClick={()=>void flowAct('cluskit.ui/cancelTaskFlow',{flowId:flow.flowId},'已取消任务流。')}><IconCloseOutlineRegular size={13}/></Button>}
 </div>}>
  {flowMsg&&<p className="cluskit-dock-info" role="status">{flowMsg}</p>}
  <div className="cluskit-flow-dag-canvas" data-flow-pattern={flow.pattern} data-flow-nodes={flow.nodes.length}>
  <ol className="cluskit-flow-dag cluskit-flow-dag-2d" style={{gridTemplateColumns:`repeat(${columns}, minmax(180px, 1fr))`}} aria-label="任务流编排视图（串行与并行节点）">
   {flow.nodes.map((node,idx)=>{
    const ns=nodeStatusZh(node.status)
    const deps=depsFor(node.nodeKey)
    const depth=depthByKey.get(node.nodeKey)??0
    const row=rowByKey.get(node.nodeKey)??0
    const canRetry=node.status==='failed'||node.status==='partial_completed'
    const retryTargets=Array.isArray((node.outputRef as {retryTargets?:unknown}|undefined)?.retryTargets)?(node.outputRef as {retryTargets:string[]}).retryTargets:[]
    const {reason,failedTargets}=failureOf(node)
    const isGate=node.nodeKind==='approval_gate'
    const isBranch=node.nodeKind==='condition_branch'
    const branchMatched=typeof (node.outputRef as {matched?:unknown}|undefined)?.matched==='boolean'?(node.outputRef as {matched:boolean}).matched:undefined
    const subagents=subagentsOf(node)
    const gateReady=isGate&&(node.status==='waiting_user'||node.status==='queued')
    return <li key={node.nodeKey} data-node-key={node.nodeKey} data-depth={depth} style={{gridColumn:depth+1,gridRow:row+1}}
     className={`cluskit-flow-node-card ${node.taskId===o.task.id?'is-current':''}`}>
     {deps.length>0&&<span className="cluskit-flow-connector" aria-hidden>← 依赖节点 {deps.join('、')}</span>}
     <div className="cluskit-flow-node-head">
      <div>
       <strong>{idx+1}. {node.title}</strong>
       <small>{domainZh(node.domain)}{deps.length?` · 依赖节点 ${deps.join('、')}`:''}</small>
      </div>
      <Tag label={ns.text} tone={ns.tone}/>
     </div>
     {isBranch&&node.conditionExpr&&<div className="cluskit-flow-condition-host">
      宿主条件求值：{describeCondition(node.conditionExpr)} {branchMatched===undefined?'（待上游产出）':branchMatched?'= 是':'= 否'}
     </div>}
     <div className="cluskit-flow-worker-row">
      <span className="cluskit-worker-chip"><IconBranchOutlineRegular size={12}/> {isGate?'人工确认门禁':isBranch?'宿主条件节点（无 Worker）':node.taskId?`Worker-${idx+1}`:'待分配 Worker'}</span>
      <div className="cluskit-icon-bar">
       {canRetry&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="重试此节点" disabled={flowBusy||b.quarantined}
        onClick={()=>void flowAct('cluskit.ui/retryTaskFlowNode',{flowId:flow.flowId,nodeKey:node.nodeKey,failedOnly:node.status==='partial_completed'},'已重新排队此节点。')}><IconRefreshOutlineRegular size={13}/></Button>}
       {(node.status==='partial_completed'||node.status==='failed')&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="剔除异常继续下游" disabled={flowBusy||b.quarantined}
        onClick={()=>void flowAct('cluskit.ui/excludeTaskFlowFailed',{flowId:flow.flowId,nodeKey:node.nodeKey},'已剔除失败项并继续。')}><IconChevronRightOutlineRegular size={12} aria-hidden/></Button>}
       {node.status==='running'&&flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="暂停任务流" disabled={flowBusy||b.quarantined}
        onClick={()=>void flowAct('cluskit.ui/pauseTaskFlow',{flowId:flow.flowId},'已暂停任务流。')}><IconPauseOutlineRegular size={12}/></Button>}
       {gateReady&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="批准审批门并推进下游" disabled={flowBusy||b.quarantined}
        onClick={()=>approveGate(node.nodeKey)}><IconCheckOutlineRegular size={12} aria-hidden/></Button>}
       {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="打开 Worker 实时投影"
        onClick={()=>openProjection(node.taskId!)}><IconTerminalOutlineRegular size={12}/></Button>}
      </div>
     </div>
     {node.taskId&&<div className="cluskit-flow-subagent-line"><span><IconTreeCornerRegular size={12} aria-hidden/> Subagent</span>{subagents.length?<small>{subagents.join(' · ')}</small>:<small>按需只读派生</small>}</div>}
     {(reason||failedTargets.length>0)&&<div className="cluskit-flow-failure">
      <p className="cluskit-task-failure"><Tag label="未能处理" tone="red"/> {reason??`目标未能处理：${failedTargets.join('、')}`}</p>
      <div className="cluskit-flow-recovery">
       {canRetry&&<Button size="sm" variant="outline" title="重试失败节点" disabled={flowBusy||b.quarantined}
        onClick={()=>void flowAct('cluskit.ui/retryTaskFlowNode',{flowId:flow.flowId,nodeKey:node.nodeKey,failedOnly:node.status==='partial_completed'},'已重新排队此节点。')}>重试</Button>}
       {(node.status==='partial_completed'||node.status==='failed')&&<Button size="sm" variant="outline" title="剔除异常目标并继续下游" disabled={flowBusy||b.quarantined}
        onClick={()=>void flowAct('cluskit.ui/excludeTaskFlowFailed',{flowId:flow.flowId,nodeKey:node.nodeKey},'已剔除失败项并继续。')}>剔除异常继续下游</Button>}
       <Button size="sm" variant="ghost" title="查看报错详情" onClick={()=>openTrace(node.taskId)}>查看报错详情 ›</Button>
      </div>
     </div>}
     {retryTargets.length>0?<small className="cluskit-dock-info">仅重跑失败目标：{retryTargets.join('、')}</small>:null}
    </li>
   })}
  </ol>
  </div>
  <OpsDataTable
   columns={[
    {key:'node',header:'节点',render:(node,idx)=>`${idx+1} · ${node.title}`},
    {key:'agent',header:'智能体',fit:true,render:(node,idx)=>{
     const isGate=node.nodeKind==='approval_gate'
     const isBranch=node.nodeKind==='condition_branch'
     return `${isGate?'门禁':isBranch?'条件判断':node.taskId?`Worker-${idx+1}`:'待分配'}${node.taskId&&!isGate&&!isBranch&&projection?.subagents?.length?' + Sub':''}`
    }},
    {key:'deps',header:'依赖',fit:true,render:node=>{
     const deps=depsFor(node.nodeKey)
     const out=node.outputRef??{}
     const excludedCount=Array.isArray(out.excludedTargets)?out.excludedTargets.length:0
     return `${deps.length?`节点 ${deps.join(',')}`:'无'}${excludedCount?`（排除 ${excludedCount}）`:''}`
    }},
    {key:'status',header:'状态',fit:true,render:node=>{const ns=nodeStatusZh(node.status);return <Tag label={ns.text} tone={ns.tone}/>}},
    {key:'actions',header:'操作',align:'center',fit:true,render:node=>{
     const canRetry=node.status==='failed'||node.status==='partial_completed'
     const isGate=node.nodeKind==='approval_gate'
     const gateReady=isGate&&(node.status==='waiting_user'||node.status==='queued')
     return <div className="cluskit-icon-bar">
      {canRetry&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="重试此节点" disabled={flowBusy||b.quarantined}
       onClick={()=>void flowAct('cluskit.ui/retryTaskFlowNode',{flowId:flow.flowId,nodeKey:node.nodeKey,failedOnly:node.status==='partial_completed'},'已重排节点。')}><IconRefreshOutlineRegular size={12}/></Button>}
      {(node.status==='partial_completed'||node.status==='failed')&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="剔除异常继续下游" disabled={flowBusy||b.quarantined}
       onClick={()=>void flowAct('cluskit.ui/excludeTaskFlowFailed',{flowId:flow.flowId,nodeKey:node.nodeKey},'已剔除失败项并继续。')}><IconChevronRightOutlineRegular size={12} aria-hidden/></Button>}
      {node.status==='running'&&flow.status==='running'&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="暂停任务流" disabled={flowBusy||b.quarantined}
       onClick={()=>void flowAct('cluskit.ui/pauseTaskFlow',{flowId:flow.flowId},'已暂停任务流。')}><IconPauseOutlineRegular size={12}/></Button>}
      {gateReady&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="批准审批门并推进下游" disabled={flowBusy||b.quarantined}
       onClick={()=>approveGate(node.nodeKey)}><IconCheckOutlineRegular size={12} aria-hidden/></Button>}
      {node.taskId&&<Button size="sm" variant="ghost" className="cluskit-icon-btn cluskit-flow-icon-btn" title="打开 Worker 实时投影"
       onClick={()=>openProjection(node.taskId!)}><IconTerminalOutlineRegular size={12}/></Button>}
     </div>
    }},
   ] satisfies OpsTableColumn<TaskFlowNodeRecord>[]}
   rows={flow.nodes}
   getRowKey={node=>node.nodeKey}
   scrollClassName="cluskit-dock-table-scroll"
   tableClassName="cluskit-flow-table"
   compact
   freezeFirstColumn="auto"
   pageSize={10}
   paginationAriaLabel="任务流节点分页"
  />
  <OpsDisclosure title="技术与审计详情">
   <Fields rows={[
    ['流编号',<code>{flow.flowId}</code>],
    ['ContextManifest',manifestRef],
    ['流修订',`第 ${flow.flowRevision} 版`],
    ['编排模式',patternZh(flow.pattern)],
   ]}/>
  </OpsDisclosure>
 </Box>
}

const opCopy:Record<DockOperation['state'],[string,string]>={
 prepared:['已登记，尚无执行回执','gray'],dispatched:['已发出，等待回执','blue'],accepted:['远端已受理，尚未确认运行','blue'],queued:['远端排队中','blue'],remote_running:['远端运行中','blue'],
 completed:['远端作业已结算','green'],failed:['未能处理','red'],cancelled:['远端作业已取消','gray'],unknown:['状态待核对','amber'],
}
/** Current read availability plus actual upstream proof; absence of progress is never failure. */
function useJob(b:DockBase,id:string|null,phase:DockOperation['phase']){
 const [state,set]=useState<{id:string;poll:PollReading<DockPoll>;logs:DockLog[]}>({id:'',poll:emptyPoll(),logs:[]})
 const worker=useRef<{refresh:()=>void;stop:()=>void}|null>(null)
 const {sessionId,taskId}=b.target
 useLayoutEffect(()=>{
  if(!b.visible||!id||b.signal.aborted)return
  const owner=new AbortController()
  const signal=AbortSignal.any([owner.signal,b.signal])
  const profile=phase==='quick'?'fast':phase
  let cursor:number|undefined,log:DockLog[]=[],seen=new Set<number>()
  set({id,poll:emptyPoll(),logs:[]})
  const source=startDockPoll<DockPoll>({
   profile,signal,
   read:s=>b.call('cluskit.ui/dockPoll',{sessionId,taskId,operationId:id,...cursor===undefined?{}:{sinceSeq:cursor}},s),
   progressAt:page=>page.operation.lastProgressAt,
   onChange:poll=>{
    if(poll.value&&poll.value.operation.id!==id)return
    if(poll.value){
     for(const row of poll.value.logs)if(!seen.has(row.seq)){seen.add(row.seq);log.push(row)}
     if(log.length>150){log=log.slice(-150);seen=new Set(log.map(row=>row.seq))}
     cursor=Math.max(cursor??0,poll.value.nextSeq)
    }
    set({id,poll,logs:log})
   },
  })
  worker.current=source
  return ()=>{owner.abort();source.stop();if(worker.current===source)worker.current=null}
 },[b.visible,b.call,b.signal,sessionId,taskId,id,phase])
 return {...(state.id===id?state:{poll:emptyPoll<DockPoll>(),logs:[]}),refresh:()=>worker.current?.refresh()}
}
function Jobs({b,o,refresh}:{b:DockBase;o:DockOverview;refresh:()=>void}){
 const list=useRead<{operations:DockOperation[]}>(b,'cluskit.ui/dockOperations',b.target)
 const receipts=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target)
 const [selected,select]=useState('')
 const operations=list.value?.operations??[]
 const initial=operations.find(x=>x.id===selected)??operations[0]
 const live=useJob(b,initial?.id??null,initial?.phase??'regular')
 const op=live.poll.value?.operation??initial
 const ctl=useTaskControl(b,o,()=>{refresh();list.refresh();live.refresh()})
 const c=useCommand(b,()=>{refresh();list.refresh();receipts.refresh();live.refresh()})
 if(!list.value)return <Wait read={list}/>
 if(!op)return <Info>该事项没有外部作业；尚无需要核对的记录。</Info>
 const p=pollProfiles[op.phase==='quick'?'fast':op.phase]
 const sourceLost=op.control==='unreachable'&&op.firstControlFailureAt!==null&&Date.now()-op.firstControlFailureAt>p.contact
 const disconnected=live.poll.contactLost||sourceLost
 const [caption,mark]=disconnected?['状态待核对','amber']:opCopy[op.state]
 const holds=receipts.value?.receipts.filter(r=>r.kind==='physical_hold'&&r.status==='held'&&(r.operationId===op.id||r.operationId===undefined))
 const canSettleRestored=!b.quarantined&&op.generation<o.recoveryGeneration
 const request=canSettleRestored?{operationId:op.id,confirmRestoredSettlement:true,expectedRecoveryGeneration:o.recoveryGeneration}:{operationId:op.id}
 return <>
  <DshSelect className="cluskit-dock-choice" label="外部作业" value={op.id} onChange={select}
   options={operations.map((row,idx)=>({value:row.id,label:`外部作业 ${idx+1} · ${opCopy[row.state]?.[0]??'待核对'}`}))}/>
  <Box title="外部作业与核对记录" aside={<Tag label={caption} tone={mark}/>}>
   <Fields rows={[['最近连接响应',time(op.lastSuccessfulControlAt)],['最近计算进展',time(op.lastProgressAt)],
    ['查证频次',`每 ${p.interval/1000} 秒 · 连续失联超过 ${p.contact/1000} 秒转待核对`]]}/>
   <OpsDisclosure title="技术与审计详情（作业编号、请求键）">
    <Fields rows={[[ '本地作业编号',<code>{op.id}</code>],['原作业请求编号',<code>{op.requestKey}</code>],
     ['远端作业号',op.remoteJobId??'尚无回执']]}/>
   </OpsDisclosure>
   {disconnected?<p className="cluskit-dock-warn" role="status">远端服务持续无响应。已保留最近记录与资源锁定，不会重复提交新作业。</p>
    :live.poll.fault||op.control==='unreachable'?<Info>暂未取得这次查证回执；保留最后可信状态。</Info>
    :(op.control==='unverified'||op.lastSuccessfulControlAt===null)&&!op.waitClosed?<Info>暂未收到远端确认，无法判断作业是否已开始运行。</Info>
    :op.state==='remote_running'&&op.control==='available'&&op.lastSuccessfulControlAt!==null?<Info>实时同步正常</Info>:null}
   {live.poll.outputQuiet&&op.state==='remote_running'&&!disconnected&&<Info>计算阶段暂没有新输出；只要远端服务正常响应，作业仍在继续运行。</Info>}
   <div className="cluskit-dock-actions">{op.kind==='benchmark_run'?<ConfirmAction variant="primary" size="sm" disabled={c.busy||op.waitClosed}
    confirmation={canSettleRestored?{title:'核对恢复前的作业',description:'仅使用原作业请求编号查证。只有匹配到可信的退出记录，才结清原作业。',confirmLabel:'确认查证',key:JSON.stringify(request)}:undefined}
    onConfirm={()=>{void c.run('cluskit.bench/reconcileUnknown',request,{withKey:false,allowQuarantine:true})}}>重新查询远端状态</ConfirmAction>:<Button variant="outline" size="sm" onClick={live.refresh}>刷新本地查证记录</Button>}
   {ctl.allowed&&<Button variant="outline" size="sm" disabled={ctl.busy} onClick={ctl.action}>{actionLabel(o)}</Button>}
   <Button variant="outline" size="sm" disabled={!b.canReference||b.synchronizing} onClick={b.reference}>补充任务</Button>
   <Button variant="outline" size="sm" disabled={!b.resume||b.synchronizing} onClick={b.resume}>在对话中引用续办</Button></div>
   <Feedback value={c.message??ctl.message}/>
  </Box>
  <Box title="物理设备互斥" aside={holds?.length?<Tag label={`锁定 ${holds.length} 台`} tone="info"/>:undefined}>
   {holds?.length?<ul className="cluskit-dock-rows">{holds.map(row=><li key={row.id}>{row.objectRef??row.label}<Tag label="独占锁定" tone="amber"/></li>)}</ul>
    :receipts.value?<Info>当前作业没有已记录的占用锁。</Info>:<Wait read={receipts}/>}
   {holds?.length?<div className="cluskit-dock-actions">
    <ConfirmAction variant="outline" size="sm" disabled={c.busy||b.quarantined}
     confirmation={{title:'强制解除占用',description:'仅在远端已确认停机但接口永久不可达时使用。系统将记录审计并解除本地设备锁定。',confirmLabel:'确认强制解除',key:JSON.stringify([b.target,op.id,op.state,holds.map(h=>h.id).join(',')])}}
     onConfirm={()=>{void c.run('cluskit.ui/forceReleasePhysicalHold',{sessionId:b.target.sessionId,taskId:b.target.taskId,operationId:op.id,reason:'用户确认强制解除占用'})}}>强制解除占用</ConfirmAction>
   </div>:null}
   <Info>远端退出有可信证明后自动按单机解锁；仅远端确认停机但接口永久不可达时才可强制解除占用。</Info>
  </Box>
  <Box title="查证记录"><ul className="cluskit-dock-log" aria-label="作业查证事件">{live.logs.map(row=>
   <li key={row.seq}><time>{time(row.time)}</time><span>{text(row.text)}</span></li>)}</ul>
   {!live.logs.length&&<Info>没有已留存的查证事件，不等同于未执行或执行失败。</Info>}
   {live.poll.value?.hasMore&&<Button variant="outline" size="sm" onClick={live.refresh}>读取后续记录</Button>}
  </Box>
 </>
}

const coverageCopy:Record<string,[string,string]>={passed:['通过','green'],failed:['不达标','red'],skipped:['已跳过','gray'],
 untested:['未测','gray'],missing:['未取得证据','gray'],unverified:['不能判定','amber'],indeterminate:['不能判定','amber'],
 stale:['待重新核实','amber'],downgraded:['证据已降级','amber'],not_applicable:['不适用','gray'],not_run:['未测','gray']}
function OriginalEvidence({b,resultId}:{b:DockBase;resultId:string}){
 const read=useRead<DockOriginal>(b,'cluskit.ui/dockOriginal',{...b.target,resultId})
 if(!read.value)return <Wait read={read}/>
 const raw=read.value
 return <div className="cluskit-dock-info">
  <Fields rows={[[ '原始记录大小',raw.size+' 字节'],['SHA-256',<code>{raw.sha256}</code>]]}/>
  <pre className="cluskit-dock-original">{raw.text.slice(0,16_384)}</pre>
  {raw.text.length>16_384&&<small>仅显示前 16,384 个字符。</small>}
 </div>
}
function Denominator({b,title,row}:{b:DockBase;title:string;row:DockDenominator}){
 const [expanded,setExpanded]=useState(false),[original,setOriginal]=useState<string|null>(null)
 const pct=row.total&&row.total>0?Math.round(100*row.passed/row.total):null
 return <Box title={title} aside={<Tag label={row.state==='available'&&row.total!==null?`${row.passed} / ${row.total}${pct!==null?` (${pct}%)`:''}`:'缺少验收范围记录'} tone={row.total&&row.passed===row.total?'green':'gray'}/>}>
  <div className="cluskit-coverage-progress" role="progressbar" aria-label={title+' 覆盖率'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct??0}>
   <span className="cluskit-coverage-fill" data-complete={pct===100||undefined} style={{width:`${pct??0}%`}}/>
  </div>
  <small className="cluskit-coverage-percent">{pct===null?'覆盖率未知':`已覆盖 ${row.passed}/${row.total}（${pct}%）`}</small>
  {(expanded?row.cells:row.cells.slice(0,10)).map(c=>{
   const [label,shade]=c.passed?['通过','green']:coverageCopy[c.status]??['未能判定','gray']
   return <div className="cluskit-dock-coverage-row" key={c.stepName+'|'+c.targetRef}>
    <span><strong>{c.stepName}</strong><small>{c.targetRef} · {c.scopeKind==='group'?'整组':'个体'}</small></span><Tag label={label} tone={shade}/>
    {c.historical_observation&&<OpsDisclosure title="实测证据" onOpenChange={open=>{if(!open&&original===c.historical_observation?.resultId)setOriginal(null)}}>
      <Fields rows={[[ '远端作业',c.historical_observation.remoteJobId],['观测时间',time(c.historical_observation.observedAt)],
       ['证据校验值',c.historical_observation.originalSha256?<code>{c.historical_observation.originalSha256}</code>:'无原始文件校验值'],
       ...Object.entries(c.historical_observation.metrics).map(([k,v]):[string,ReactNode]=>[k,visibleCell(v.value)+' '+v.unit]) ]}/>
      {c.historical_observation.originalSha256&&<Button variant="outline" size="sm" onClick={()=>{
       const id=c.historical_observation!.resultId;setOriginal(active=>active===id?null:id)
      }}>{original===c.historical_observation.resultId?'收起原始记录':'查看原始记录'}</Button>}
      {original===c.historical_observation.resultId&&<OriginalEvidence b={b} resultId={original}/>}
    </OpsDisclosure>}
   </div>
  })}
  {!row.cells.length&&<Info>本口径没有可显示的实测单元；不按 0% 或通过处理。</Info>}
  {row.cells.length>10&&<Button variant="outline" size="sm" onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'展开其余 '+(row.cells.length-10)+' 项'}</Button>}
 </Box>
}
type Impact=NonNullable<DockCoverage['podImpact']>
type MemberCell=Impact['required']['cells'][number]
const cellKey=(cell:MemberCell)=>JSON.stringify([cell.targetRef,cell.stepName])
// Both lists are evidence, never approval. Read the selected cell again via
// the owner's resolver; there is no automatic choice, fallback or dispatch.
function MemberRetest({b,impact,generation}:{b:DockBase;impact:Impact;generation:number}){
 const [page,move]=useState(0),[selected,choose]=useState(''),[locked,lock]=useState(false)
 const planned=new Set(impact.planned.cells.map(cellKey))
 const cells=impact.required.cells.filter(row=>planned.has(cellKey(row)))
 const shown=cells.slice(page*16,(page+1)*16),cell=shown.find(row=>cellKey(row)===selected)
 if(!shown.length)return null
 const disabled=locked||b.quarantined||b.synchronizing
 return <Box title="成员复测">
  <Info>独立复测需要另选已发布的单机方案，并重新审批。不改变原 POD 验收结果。</Info>
  <DshSelect label="复测成员与测项" align="start" value={selected} disabled={!!disabled} onChange={choose}
    options={[{value:'',label:'选择成员与测项'},...shown.map(row=>({value:cellKey(row),label:row.targetRef+' · '+row.stepName}))]}/>
  {cells.length>16&&<TablePagination page={page} totalPages={Math.ceil(cells.length/16)} disabled={Boolean(disabled)}
   onPageChange={p=>{choose('');move(p)}} ariaLabel="成员复测分页"
   summary={<span>第 {page+1} / {Math.ceil(cells.length/16)} 页 · 共 <span className="mono">{cells.length}</span> 项</span>}/>}
  {cell&&<MemberChoice key={selected} b={b} cell={cell} generation={generation} lock={lock}/>}
 </Box>
}
function MemberChoice({b,cell,generation,lock}:{b:DockBase;cell:MemberCell;generation:number;lock:(value:boolean)=>void}){
 const {sessionId,taskId}=b.target,{targetRef,stepName}=cell
 const read=useRead<BenchmarkDraftOptions>(b,'cluskit.ui/benchmarkDraftOptions',
  {sessionId,podCell:{taskId,memberRef:targetRef,stepName,expectedGeneration:generation}})
 const [choice,select]=useState(''),[saved,save]=useState<BenchmarkDraftResult|null>(null)
 const [pending,freeze]=useState(false),[shown,mark]=useState(false)
 const identity=useRef(new BenchmarkOwnerRequest<Omit<BenchmarkDraftRequest,'requestKey'>>())
 const c=useCommand(b,()=>{})
 if(read.loading||read.error||!read.value)return <Wait read={read}/>
 const options=read.value,source=options.memberSource,r=source?.retest
 if(source?.proposed&&!pending)return <Info>已生成独立复测草案。请在消息区核对，不能重复创建。</Info>
 if(!source||source.parentCredit!==false||source.approvalRequired!==true||source.targetRef!==targetRef||
    source.expectedBindingRevision!==options.bindingRevision||!r||r.taskId!==taskId||r.memberStep!==stepName||
    r.expectedGeneration!==generation||!/^[a-f0-9]{64}$/u.test(r.basisDigest))return <Info>当前无法核准该成员的原始记录。</Info>
 const versions=options.profiles.versions,profile=versions.find(v=>benchmarkProfileChoice(v)===choice)
 const blocked=b.quarantined||c.busy||shown
 const create=async()=>{
  if(!profile||blocked||saved)return
  freeze(true);lock(true)
  // Pin the full owner request across a lost response instead of silently
  // rebasing the retry on a newer review digest.
  const request=identity.current.capture({sessionId,expectedBindingRevision:source.expectedBindingRevision,
   name:('独立复测 · '+stepName+' · '+targetRef).slice(0,200),targetRef,profileId:profile.profileId,version:profile.version,retest:r})
  const draft=await c.run<BenchmarkDraftResult>('cluskit.ui/prepareBenchmarkDraft',request,{withKey:false})
  if(draft?.draftId&&draft.taskId&&draft.taskId!==taskId&&draft.targetRef===targetRef&&draft.profileId===profile.profileId&&
     draft.version===profile.version&&/^[a-f0-9]{64}$/u.test(draft.snapshotDigest))save(draft)
 }
 const offer=async()=>{
  if(!saved||blocked)return
  const card=await c.run<{cardId:string}>('cluskit.ui/offerCard',{sessionId,action:'cluskit.benchmark.preview',draftId:saved.draftId},{withKey:false})
  if(card?.cardId){mark(true);lock(false)}
 }
 return <>
  {source.limited&&<Info>仅核对了最近 128 个同名测项的单步方案。</Info>}
  {!versions.length?<Info>暂无参数和验收标准完全一致的单机方案。请先发布匹配的独立方案。</Info>:<>
   <DshSelect label="独立复测方案" align="start" value={choice} disabled={blocked||pending} onChange={select}
    options={[{value:'',label:'选择已发布方案'},...versions.map(v=>({value:benchmarkProfileChoice(v),label:v.name+' · '+v.profileId+' · v'+v.version}))]}/>
   {shown?<Info>草案已加入消息区，尚未批准执行。</Info>:
    saved?<Button variant="outline" size="sm" disabled={blocked} onClick={()=>void offer()}>在消息区查看复测草案</Button>:
    <Button variant="outline" size="sm" disabled={blocked||!profile} onClick={()=>void create()}>{pending?'核对并重试原请求':'生成独立复测草案'}</Button>}
   <Feedback value={c.message}/>
  </>}
 </>
}
const nhcLabels={healthy:'健康',unhealthy:'异常',unknown:'未知'}
function formatRemaining(ms:number){
 if(ms<=0)return '已过期'
 const mins=Math.ceil(ms/60000),hours=Math.floor(mins/60),rem=mins%60
 return hours>0?`剩余 ${hours} 小时 ${rem} 分钟`:`剩余 ${rem} 分钟`
}
function NhcEvidence({value,until}:{value:NhcResult|null;until:number|null|undefined}){
 const [,tick]=useState(0)
 useLayoutEffect(()=>{
  if(!value)return
  const delay=value.expiresAt-Date.now()
  if(delay<=0)return
  const timer=setTimeout(()=>tick(n=>n+1),Math.min(delay+1,60000))
  return ()=>clearTimeout(timer)
 })
 const remaining=value?value.expiresAt-Date.now():0
 const expired=Boolean(value&&remaining<=0)
 return <Fields rows={[
  ['覆盖证据有效至',time(until)],
  ['本次独立复检',value?expired?'复检证据已过期':<Tag label={nhcLabels[value.health]} tone={value.health==='healthy'?'green':value.health==='unhealthy'?'red':'amber'}/>:'当前未取得新复检证据'],
  ...(value?[['复检对象',value.targetRef],['复检时间',time(value.checkedAt)],['复检证据有效至',`${time(value.expiresAt)}（${formatRemaining(remaining)}）`]] as [string,ReactNode][]:[])
 ]}/>
}
function Coverage({b,o,refresh}:{b:DockBase;o:DockOverview;refresh:()=>void}){
 const read=useRead<DockCoverage>(b,'cluskit.ui/dockCoverage',b.target)
 const c=useCommand(b,()=>{refresh();read.refresh()})
 const [nhc,setNhc]=useState<NhcResult|null>(null),epoch=useRef(0)
 const [healthOpen,setHealthOpen]=useState(false)
 const [servingOpen,setServingOpen]=useState(false)
 const report=read.value?.coverage,impact=read.value?.podImpact
 const ref=o.delivery?.targetRef??o.delivery?.podRef??o.benchmark?.targetRef
 const fresh=report?.validUntil!=null&&report.validUntil>Date.now()
 const owner=b.assistantStore?.snapshot()
 // A delayed reply cannot cross a target or owner round trip, even A → B → A.
 useLayoutEffect(()=>{
  setNhc(null)
  return ()=>{epoch.current++}
 },[ref,b.target.sessionId,b.target.taskId,b.signal,b.visible,b.quarantined,o.recoveryGeneration,
  owner?.current,owner?.phase,owner?.data?.bindingRevision,owner?.data?.recovery.generation])
 const checkNhc=async(targetRef:string)=>{
  const issued=++epoch.current
  setNhc(null)
  const reply=await c.run<NhcResult>('cluskit.pod/runNhc',{targetRef,expectedGeneration:o.recoveryGeneration},{
   verify:(r,key)=>issued===epoch.current&&!!key&&r?.requestKey===key&&r.targetRef===targetRef&&
    typeof r.evidenceId==='string'&&!!r.evidenceId.trim()&&typeof r.health==='string'&&Object.hasOwn(nhcLabels,r.health)&&
    Number.isSafeInteger(r.checkedAt)&&r.checkedAt>0&&r.checkedAt<=Date.now()&&Number.isSafeInteger(r.expiresAt)&&
    r.expiresAt>r.checkedAt&&r.expiresAt-r.checkedAt<=300000
  })
  if(issued===epoch.current&&!b.signal.aborted)setNhc(reply)
 }
 if(!read.value)return <Wait read={read}/>
 return <>
  {impact&&<Box title="POD 受影响范围" aside={<Tag label="仅供核对" tone="amber"/>}>
   <Info>以下是原验收通过、当前需复核的测试项。未发起复测，未改变验收范围。</Info>
   {([['原受理计划',impact.required],['当前修订计划',impact.planned]] as const).map(([title,axis])=>
    <OpsDisclosure key={title} title={title+'：'+axis.cells.length+' / '+axis.total+' 项需复核'}>
     {axis.cells.map(c=><div key={JSON.stringify([c.stepName,c.targetRef])}>{c.stepName} · {c.targetRef}</div>)}
    </OpsDisclosure>)}
  </Box>}
  {impact&&impact.required.cells.length>0&&<MemberRetest key={JSON.stringify([b.target,o.recoveryGeneration,report?.basisDigest,impact.required.cells,impact.planned.cells])}
    b={b} impact={impact} generation={o.recoveryGeneration}/>}
  {report?<><Denominator b={b} title="验收范围：原受理计划" row={report.required}/>
   <Denominator b={b} title="验收范围：当前修订计划" row={report.planned}/>
   <Info>换件、拓扑变更或证据过期都会重新核对覆盖。未测和无法判定不计入通过。</Info></>
   :<Info>该事项没有可用于验收的基准覆盖记录。</Info>}
  <Box title="独立健康复检与证据有效期" aside={<Tag label={fresh&&report?.ready?'覆盖证据有效':'待核对证据'} tone={fresh&&report?.ready?'green':'amber'}/>}>
   <NhcEvidence value={nhc} until={report?.validUntil}/>
   <div className="cluskit-dock-actions">
    {ref&&<Button variant="outline" size="sm" disabled={b.quarantined||c.busy}
     onClick={()=>void checkNhc(ref)}>重跑独立健康复检</Button>}
    <Button variant="outline" size="sm" onClick={()=>b.open('cluskit-perf-chart')}>查看完整性能曲线</Button>
    {ref&&o.asset?.kind==='node'&&<Button variant="outline" size="sm" disabled={b.quarantined||c.busy} onClick={()=>setHealthOpen(true)}>配置健康监控规则</Button>}
    {ref&&b.target.taskId&&['node','pod'].includes(o.asset?.kind??'')&&['accepted','activated'].includes(o.delivery?.stage??'')&&<Button variant="outline" size="sm" disabled={b.quarantined||c.busy} onClick={()=>setServingOpen(true)}>实际服务交付</Button>}
    {ref&&o.asset?.kind==='pod'&&o.delivery?.stage!=='activated'&&o.delivery?.stage!=='accepted'&&
     <ConfirmAction variant="primary" size="sm" disabled={b.quarantined||c.busy||!report?.ready||!fresh}
      confirmation={{title:'签署交付验收',description:'按当前实测证据和两项验收覆盖结果签署交付验收。此操作不会直接上线。',confirmLabel:'确认签署',key:JSON.stringify([b.target,ref,o.delivery?.revision,o.recoveryGeneration,report?.validUntil])}}
      onConfirm={()=>{if(report?.validUntil!=null&&report.validUntil>Date.now())void c.run('cluskit.pod/accept',{podRef:ref,taskId:b.target.taskId,revision:o.delivery?.revision??0,expectedGeneration:o.recoveryGeneration})}}>确认交付验收</ConfirmAction>}
    {ref&&o.asset?.kind==='node'&&o.delivery?.stage!=='activated'&&o.delivery?.stage!=='accepted'&&
     <Button variant="primary" size="sm" disabled={b.quarantined||c.busy||!report?.ready||!fresh}
      onClick={()=>{void c.run('cluskit.ui/offerCard',{sessionId:b.target.sessionId,action:'cluskit.delivery.gate',taskId:b.target.taskId,targetRef:ref,scopeKind:'node'},{withKey:false})}}>在会话中确认单节点交付</Button>}
   </div>
   {o.delivery&&<Info>{deliveryServiceLabel(o.delivery.stage)}。台账验收与健康复检分别留存，不代表服务已上线。</Info>}
   <Feedback value={c.message}/>
  </Box>
  {ref&&o.asset?.kind==='node'&&<HealthMonitor key={b.target.sessionId+'\u001f'+ref} open={healthOpen} targetRef={ref} targetName={o.asset.name} generation={o.recoveryGeneration} sessionId={b.target.sessionId} call={b.call} onClose={()=>setHealthOpen(false)} onChanged={()=>{refresh();b.assistantStore?.refresh()}}/>}
  {ref&&b.target.taskId&&(o.asset?.kind==='node'||o.asset?.kind==='pod')&&<ServingPlan key={b.target.sessionId+'\u001f'+ref+'\u001f'+b.target.taskId} open={servingOpen} sessionId={b.target.sessionId} benchmarkTaskId={b.target.taskId} targetRef={ref} targetName={o.asset.name} scopeKind={o.asset.kind} generation={o.recoveryGeneration} bindingRevision={b.assistantStore?.snapshot().data?.bindingRevision??null} call={b.call} onClose={()=>setServingOpen(false)} onChanged={()=>{refresh();b.assistantStore?.refresh()}}/>}
 </>
}
const receiptKinds:Record<DockReceipt['kind'],string>={external_review:'外发审批记录',effect:'远端作业回执',acceptance:'验收记录',publication:'成果发布',measurement:'实测证据',physical_hold:'物理设备占用'}
const receiptStatus:Record<string,string>={review_approved:'本地同意',review_rejected:'本地驳回',pending:'待确认',dispatched:'待查证',accepted:'已验收',activated:'历史上线回执',applied:'已发布',confirmed:'已确认',settled:'已结算',unknown:'待核对',
 completed:'已完成',prepared:'已登记',active:'占用中',observed:'已记录',invalidated:'证据已失效',failed:'未能处理',available:'可查阅',
 published:'已发布',released:'已释放',held:'占用中',rejected:'已驳回',current:'有效',verified:'已核对'}
export const safeOutputPath=(s:unknown):s is string=>typeof s==='string'&&s.length<=500&&s.normalize('NFC')===s&&/^outputs\/[\p{L}\p{M}\p{N}_. -]+(?:\/[\p{L}\p{M}\p{N}_. -]+)*\.(?:md|txt|log|csv|tsv|json|ya?ml)$/iu.test(s)&&!s.split('/').some(p=>p.startsWith('.')||p.trim()!==p)
type TrendRange='24h'|'7d'|'30d'
type Trend=Omit<TrendChartData,'buckets'>&{buckets:(TrendChartData['buckets'][number]&{total_nodes:number;unknown_nodes:number;fault_nodes:number})[]}
function Trends({b}:{b:DockBase}){
 const [range,setRange]=useState<TrendRange>('7d')
 const read=useRead<Trend>(b,'cluskit.ledger/clusterTrends',{range})
 return <Box title="集群健康趋势与记录依据">
  <DshSelect className="cluskit-dock-choice" label="查询范围" value={range} onChange={setRange}
   options={[{value:'24h',label:'近 24 小时'},{value:'7d',label:'近 7 天'},{value:'30d',label:'近 30 天'}]}/>
  {read.value?<><Info>只按台账实际观测计算；无覆盖时显示未知，不填补空缺。</Info><ClusterTrendCharts data={read.value}/>
   <OpsDisclosure title="查看趋势数据"><OpsDataTable
    columns={[
     {key:'time',header:'时间',mono:true,fit:true,render:row=>time(row.start)},
     {key:'rate',header:'在役率',mono:true,fit:true,render:row=>row.in_service_percent===null?'未知':row.in_service_percent.toFixed(1)+'%'},
     {key:'fault',header:'故障节点',mono:true,fit:true,render:row=>row.unknown_nodes===row.total_nodes?'未知':row.fault_nodes},
    ]}
    rows={read.value.buckets}
    getRowKey={row=>String(row.start)}
    scrollClassName="cluskit-dock-table-scroll"
    tableClassName="cluskit-dock-table"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="趋势数据分页"
   /></OpsDisclosure></>:<Wait read={read}/>}
 </Box>
}
const kindName:Record<string,string>={cluster:'集群',pod:'POD',rack:'机架',node:'计算节点',accelerator:'加速卡',switch:'交换节点'}
type AssetDetail={identityReview?:NodeReviewProof;asset:Record<string,unknown>;aliases:Record<string,unknown>[];observations:Record<string,unknown>[];history:Record<string,unknown>[]}
const identityLabel:Record<string,string>={serial:'整机序列号',system_uuid:'整机 UUID',permanent_mac:'永久硬件地址',sn:'整机序列号',uuid:'整机 UUID',mac:'永久硬件地址'}
type AdmissionChoice={choice:string;source:string;tool:string;profile:string;revision:number;baseline:{id:string;version:number};fields:string[]}
type AdmissionOptions=
 | {state:'ready';plan:{name:string;revision:number};choices:AdmissionChoice[]}
 | {state:'registered'|'withdrawn';requestKey:string;authority:{sessionId:string;expectedGeneration:number;expectedBindingRevision:number}}
 | {state:'source'|'baseline'|'fields'|'limit'}
function AdmissionRead({b,proof,disabled}:{b:DockBase;proof:NodeReviewProof;disabled:boolean}){
 const target={sessionId:b.target.sessionId,taskId:b.target.taskId,objectRef:proof.objectRef,evidenceRef:proof.evidenceRef}
 const read=useRead<AdmissionOptions>(b,'cluskit.configuration/reviewAdmissionAudit',target)
 const c=useCommand(b,read.refresh),[choice,setChoice]=useState('')
 const options=read.value
 const busy=disabled||read.loading||c.busy||b.quarantined||b.synchronizing
 if(read.error)return <Info>请从原单节点发现任务重新打开，核对身份记录和后台接入状态。本次未发起读取。</Info>
 if(!options)return <Wait read={read}/>
 if(options.state==='withdrawn')return <Info>本次配置核对已撤回。复核节点身份不会触发此次读取。</Info>
 if(options.state==='registered')return <>
  <Info>已登记首次版本核对，尚未读取。确认该节点身份后，后台才会按原授权尝试读取一次。</Info>
  <Button size="sm" variant="outline" disabled={busy} onClick={()=>void c.run<{state:string}>('cluskit.configuration/withdrawAdmissionAudit',
   {...options.authority,requestKey:options.requestKey},{withKey:false,verify:r=>r.state==='withdrawn'})}>撤回首次核对</Button>
  <Feedback value={c.message}/>
 </>
 if(options.state!=='ready')return <Info>{{
  source:'当前暂无可用的已连通只读配置核对来源，请检查 MCP 连接状态并同步。',
  baseline:'尚无已发布的配置基线。',
  fields:'已审核来源无法覆盖当前基线的全部版本字段。',
  limit:'基线过多，无法一次列出全部可选项。',
 }[options.state]} 本次未发起读取。</Info>
 const selected=options.choices.find(x=>x.choice===choice)
 const label=(x:AdmissionChoice)=>x.profile+' · '+x.source+' / '+x.tool+'（第 '+x.revision+' 版） · '+x.baseline.id+' 基线第 '+x.baseline.version+' 版'
 const plan=options.plan.name+' · 第 '+options.plan.revision+' 版'
 const description=selected&&plan+'；'+proof.displayName+' · '+proof.address+' · 序列号 '+proof.serial+'。'+label(selected)+
  '。身份复核通过后，向该来源发送此节点地址，只读一次版本并按 '+selected.fields.join('、')+' 比对。不会写入设备、升级或授权其他节点。'
 return <>
  <Info>{plan}。可在复核身份前单独授权一次版本核对，跳过不影响身份复核。</Info>
  <DshSelect className="cluskit-dock-choice" label="选择只读来源与基线" value={choice} disabled={!!busy}
   options={options.choices.map(x=>({value:x.choice,label:label(x)}))} onChange={setChoice}/>
  {selected&&description&&<ConfirmAction size="sm" variant="outline" disabled={busy}
   confirmation={{key:choice,title:'授权首次版本核对',description,confirmLabel:'确认授权一次只读核对'}}
   onConfirm={()=>void c.run<{state:string;requestKey:string}>('cluskit.configuration/confirmAdmissionAudit',{...target,choice},
    {withKey:false,verify:r=>r.state==='registered'&&/^configuration-admission:[a-f0-9]{64}$/u.test(r.requestKey)})}>授权首次版本核对</ConfirmAction>}
  <Feedback value={c.message}/>
  {c.message&&<Button size="sm" variant="outline" disabled={busy} onClick={read.refresh}>刷新授权状态</Button>}
 </>
}
function AdmissionOptionsPanel({b,proof,disabled}:{b:DockBase;proof:NodeReviewProof;disabled:boolean}){
 const [open,setOpen]=useState(false)
 return <OpsDisclosure title="首次配置核对（可选）" onOpenChange={setOpen}>
  {open&&<AdmissionRead b={b} proof={proof} disabled={disabled}/>}
 </OpsDisclosure>
}
function Identity({b,asset,review,generation}:{b:DockBase;asset:DockAsset;review?:{revision:number;topology:number;refresh:()=>void;disabled:boolean};generation?:number|undefined}){
 const read=useRead<AssetDetail>(b,'cluskit.ledger/assetDetail',{objectRef:asset.ref})
 const [healthOpen,setHealthOpen]=useState(false)
 const c=useCommand(b,()=>{read.refresh();review?.refresh()})
 const observation=read.value?.observations?.find(o=>o.channel==='inband_ssh')
 const observationOut=read.value?.observations?.find(o=>o.channel==='outband_redfish')
 const kernel=text((observation?.facts as {kernel?:unknown}|undefined)?.kernel)
 const inbandIp=text((observation?.facts as {address?:unknown}|undefined)?.address)||'未采到'
 const outbandIp=text((observationOut?.facts as {address?:unknown}|undefined)?.address)||'未采到'
 const healthEligible=asset.kind==='node'&&!['pending_admission','pending_review','pending_identity','retired'].includes(asset.state)&&typeof generation==='number'&&generation>0
 const identityKeys=useRef<Map<string,string>>(new Map())
 const identityKey=(name:string)=>{let k=identityKeys.current.get(name);if(!k){k=crypto.randomUUID();identityKeys.current.set(name,k)}return k}
 const seedFromNode=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'templates',seedObjectRef:asset.ref},cancelable:true}))
 const explicitConfig=()=>void c.run('cluskit.ui/configUpdatePreview',{objectRef:asset.ref,requestKey:identityKey('config-update-preview')},{withKey:false})
 const directMonitor=()=>void c.run('cluskit.ui/configAssetDirectMonitor',{objectRef:asset.ref,requestKey:identityKey('config-direct-monitor')},{withKey:false})
 const promoteIdentity=()=>void c.run('cluskit.ui/configAssetPromoteIdentity',{objectRef:asset.ref,requestKey:identityKey('config-promote-identity')},{withKey:false})
 return <div className="cluskit-dock-identity">
  <Feedback value={c.message}/>
  {read.value?<><Fields rows={[
   ['资产编号',asset.ref],['最近观测',time(typeof read.value.asset.health_sampled_at==='number'?read.value.asset.health_sampled_at:null)],
   ...(kernel&&typeof observation?.sampled_at==='number'?[['内核版本（观测）',kernel+' · '+time(observation.sampled_at)] as [string,ReactNode]]:[]),
   ...read.value.aliases.filter(a=>Object.hasOwn(identityLabel,String(a.alias_kind))).slice(0,12).map((a,n):[string,ReactNode]=>[
    (identityLabel[String(a.alias_kind)]??'硬件身份')+(n?' · '+(n+1):''),text(a.alias_value)]),
  ]}/>{!read.value.aliases.length&&<Info>未观测到可核对的整机身份。</Info>}
  <div className="cluskit-dock-actions cluskit-dock-node-actions">
   <span>带内管理 IP (SSH)：{inbandIp}</span><span>带外管理 IP (BMC/Redfish)：{outbandIp}</span>
   <Button variant="outline" size="sm" disabled={c.busy||b.quarantined} onClick={seedFromNode}>作为标杆采集生成基线 ›</Button>
   <Button variant="outline" size="sm" disabled={c.busy||b.quarantined} onClick={explicitConfig}>显式发起配置/调试</Button>
   <Button variant="outline" size="sm" disabled={c.busy||b.quarantined} onClick={directMonitor}>免调试直入在役监控 ›</Button>
   {asset.state==='pending_identity'&&<Button variant="outline" size="sm" disabled={c.busy||b.quarantined} onClick={promoteIdentity}>补齐身份并重采三元组 ›</Button>}
  </div>
  {healthEligible&&<>
   <div className="cluskit-dock-actions">
    <Button variant="outline" size="sm" disabled={b.quarantined} onClick={()=>setHealthOpen(true)}>配置健康监控规则</Button>
   </div>
   <HealthMonitor key={b.target.sessionId+'\u001f'+asset.ref} open={healthOpen} targetRef={asset.ref} targetName={asset.name}
    generation={generation} sessionId={b.target.sessionId} call={b.call} onClose={()=>setHealthOpen(false)}
    onChanged={()=>{read.refresh();review?.refresh();b.assistantStore?.refresh()}}/>
  </>}
  {review&&asset.kind==='node'&&asset.state==='pending_review'&&<>
   {read.value.identityReview&&read.value.identityReview.objectRef===asset.ref&&read.value.identityReview.expectedRevision===review.revision&&
    read.value.identityReview.expectedTopologyRevision===review.topology&&<AdmissionOptionsPanel b={b} proof={read.value.identityReview}
     key={JSON.stringify([b.target.taskId,read.value.identityReview.evidenceRef])} disabled={review.disabled||read.loading||read.error||b.quarantined||c.busy}/>}
   <NodeReview asset={asset} proof={read.value.identityReview} revision={review.revision} topology={review.topology}
    disabled={review.disabled||read.loading||read.error||b.quarantined||c.busy} submit={request=>{
     void c.run<{objectRef:string;receiptId:string;revision:number;changed:{objectRef:string;fromState:string;toState:string}[]}>('cluskit.ledger/applyLifecycle',request,{
      verify:r=>!!r.receiptId&&r.objectRef===asset.ref&&r.revision===review.revision+1&&r.changed.length===1&&
       r.changed[0]?.objectRef===asset.ref&&r.changed[0].fromState==='pending_review'&&r.changed[0].toState==='pending_debug'
     })
    }}/>
   <Feedback value={c.message}/>
  </>}</>:<Wait read={read}/>}
 </div>
}
function ReceiptItems({b,read,rows,emptyText,version,showWorkspaceFallback=true}:{b:DockBase;read:Read<DockReceipts>;rows:DockReceipt[];emptyText:string;version:string;showWorkspaceFallback?:boolean}){
 const check=useCommand(b,read.refresh)
 const [notice,setNotice]=useState<{id:string;sha?:string;scope:string;message:string}>()
 const context=JSON.stringify([b.target.sessionId,b.target.taskId,version])
 const phase=b.assistantStore?.snapshot().phase
 useLayoutEffect(()=>{setNotice(undefined)},[context,phase,b.quarantined])
 const openReport=async(row:DockReceipt)=>{
  const proof=await check.run<Pick<DockReceipt,'path'|'sha256'>&{publicationId:string}>('cluskit.ui/dockReceipts',{...b.target,publicationId:row.id},{write:false})
  if(proof&&proof.publicationId===row.id&&proof.sha256===row.sha256&&proof.path===row.path&&safeOutputPath(proof.path))b.openFiles?.(proof.path)
 }
 if(!read.value)return <Wait read={read}/>
 const publications=rows.filter(r=>r.kind==='publication')
 return <>
  {!rows.length&&<Info>{emptyText}</Info>}
  <ul className="cluskit-dock-receipts">{rows.map(row=><li key={row.id}>
   <header><strong>{receiptKinds[row.kind]}</strong><Tag label={row.kind==='effect'&&row.status==='accepted'?'已受理':receiptStatus[row.status]??'已记录'}/></header>
   <span>{text(row.label)}</span>{row.path&&<code>{text(row.path)}</code>}
   <small>{time(row.at)}</small>
   {row.sha256&&<OpsDisclosure title="查看已记录的 SHA-256"><code>{row.sha256}</code></OpsDisclosure>}
   {!read.loading&&!read.error&&row.reconcileRef&&<ReceiptReconcile b={b} row={row} finish={message=>{
    if(row.sha256)setNotice({id:row.id,sha:row.sha256,scope:context,message})
    read.refresh()
   }}/>}
   {row.kind==='publication'&&notice?.id===row.id&&notice.sha===row.sha256&&notice.scope===context&&
    !b.quarantined&&!b.synchronizing&&phase==='ready'&&<p role="status">{notice.message}</p>}
   {!read.loading&&!read.error&&row.previewRef&&<ReceiptPreview b={b} row={row}/>}
   {b.openFiles&&row.kind==='publication'&&row.status==='applied'&&row.sha256&&safeOutputPath(row.path)&&<Button variant="outline" size="sm" disabled={check.busy||b.quarantined} onClick={()=>void openReport(row)}>在「文件」页签打开报告</Button>}
  </li>)}</ul>
  <Feedback value={check.message}/>
  {showWorkspaceFallback&&b.openFiles&&!publications.some(row=>row.status==='applied'&&row.sha256&&safeOutputPath(row.path))&&<Button variant="outline" size="sm" onClick={()=>b.openFiles?.()}>打开助手工作区文件</Button>}
 </>
}
function Receipts({b,o,version}:{b:DockBase;o?:DockOverview|null;version:string}){
 const read=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target,version)
 const [asset,setAsset]=useState('')
 if(!read.value)return <Wait read={read}/>
 const selected=read.value.assets.find(a=>a.ref===asset)
 const hasAssetScope=!o||!o.task.kind||!!o.asset||!!o.benchmark||!!o.delivery||!!o.incident||read.value.assets.length>0
 return <>
  <Box title="工作区交付与回执">
   <ReceiptItems b={b} read={read} rows={read.value.receipts} version={version} emptyText="暂无已留存回执。未取得证据的成果，不显示为已验真。"/>
  </Box>
  {hasAssetScope&&<Box title="关联物理资产">
   <ul className="cluskit-dock-rows">{read.value.assets.map(a=><li key={a.ref}><span>{a.name}</span><AssetTag state={a.state}/>
    <Button variant="outline" size="sm" aria-expanded={selected?.ref===a.ref} onClick={()=>setAsset(v=>v===a.ref?'':a.ref)}>查看详情</Button>
    {selected?.ref===a.ref&&<Identity b={b} asset={a}/>}</li>)}</ul>
   {!read.value.assets.length&&<Info>该事项没有已关联的资产。</Info>}
   <div className="cluskit-dock-actions"><Button variant="outline" size="sm" onClick={()=>b.open('cluskit-resource-ledger')}>打开资产拓扑视图</Button>
    <Button variant="outline" size="sm" disabled={!b.canReference||b.synchronizing} onClick={b.reference}>补充任务</Button>
    <Button variant="outline" size="sm" disabled={!b.resume||b.synchronizing} onClick={b.resume}>在对话中引用续办</Button></div>
  </Box>}
  {hasAssetScope&&<Trends b={b}/>}
 </>
}

type TopologyData=DockTopology
const edgeTypes={located_in:['所在位置','location'],physical_parent:['归属','membership'],physical_component:['物理组件','membership'],
 depends_on:['运行依赖','dependency'],connected_to:['互联','dependency']} as const
const stateFill:Record<AssetState,string>={
 pending_admission:'#81858c',pending_review:'#dd8629',pending_identity:'#dd8629',
 pending_debug:'#4176e6',debugging:'#4176e6',pending_delivery:'#4176e6',
 in_service:'#15803d',maintenance:'#dd8629',retired:'#81858c',
}
function TopologyGraph({graph}:{graph:TopologyData}){
 const [drillKind,setDrillKind]=useState<string|null>(null)
 const allNodes=graph.items.filter(x=>x.kind==='node')
 const autoAggregate=allNodes.length>48&&!drillKind
 const upper=graph.items.filter(x=>x.kind!=='node')
 const shownNodes=autoAggregate?[]:drillKind?allNodes.filter(x=>x.lifecycleState===drillKind):allNodes
 const points=new Map<string,{x:number;y:number;name:string;color:string}>()
 let lastY=0
 const place=(rows:typeof upper,startY:number)=>{
  rows.forEach((x,n)=>{
   const y=startY+Math.floor(n/4)*42
   if(y>lastY)lastY=y
   points.set(x.objectRef,{x:52+n%4*85,y,name:x.displayName,color:Object.hasOwn(stateFill,x.lifecycleState)?stateFill[x.lifecycleState as AssetState]:'#61666b'})
  })
  return rows.length?startY+(Math.ceil(rows.length/4)-1)*42+42:startY
 }
 const nextY=place(upper,24)
 place(shownNodes,nextY)
 const width=360,height=Math.max(72,lastY+32)
 if(autoAggregate){
  const byState=new Map<string,number>()
  for(const n of allNodes)byState.set(n.lifecycleState,(byState.get(n.lifecycleState)??0)+1)
  return <div className="cluskit-dock-box" data-testid="cluskit-topology-aggregated">
   <header><h3>拓扑聚合视图（共 {allNodes.length} 台节点）</h3><small>超过 48 台自动聚合</small></header>
   <div className="cluskit-dock-actions">
    {[...byState.entries()].map(([state,count])=><Button key={state} size="sm" variant="outline" onClick={()=>setDrillKind(state)}>{Object.hasOwn(assetNames,state)?assetNames[state as AssetState]:state} · <span className="mono">{count}</span> 台</Button>)}
   </div>
  </div>
 }
 return <div>
  {drillKind&&<div className="cluskit-dock-actions"><Button size="sm" variant="ghost" onClick={()=>setDrillKind(null)}>返回聚合视图</Button></div>}
  {points.size>0?<svg role="img" aria-label="当前页台账拓扑关系图" viewBox={`0 0 ${width} ${height}`} className="cluskit-dock-topology">
   {graph.links.map(l=>{
    const a=points.get(l.parentRef),b=points.get(l.childRef)
    return a&&b?<path key={l.relationId} stroke="currentColor" opacity=".32" d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`}/>:null
   })}
   {[...points.entries()].map(([id,p])=>{
    const short=p.name.length>8?p.name.slice(0,8)+'…':p.name
    return <g key={id}><title>{p.name}</title><circle cx={p.x} cy={p.y} r="5.5" fill={p.color}/>
     <text x={p.x} y={p.y+15} fill="currentColor" textAnchor="middle" fontSize="8" paintOrder="stroke" stroke="var(--dsw-alias-bg-layer-1, #fff)" strokeWidth="2.5">{short}</text></g>
   })}
  </svg>:null}
 </div>
}
type TopologyChange={op:'upsert';category:'location'|'membership'|'dependency';type:keyof typeof edgeTypes;parentRef:string;childRef:string}|{op:'remove';relationId:string}
type TopologyPreview={previewDigest:string;conflicts?:unknown[];affectedLeaves?:string[];objects?:string[]}
function EditTopology({b,graph,refresh}:{b:DockBase;graph:TopologyData;refresh:()=>void}){
 const [parent,setParent]=useState(''),[child,setChild]=useState(''),[edge,setEdge]=useState<keyof typeof edgeTypes>('connected_to'),[remove,setRemove]=useState('')
 const [draft,setDraft]=useState<{changes:TopologyChange[];expectedTopologyRevision:number;preview:TopologyPreview}|null>(null)
 const c=useCommand(b,()=>{setDraft(null);refresh()})
 const hasChanges=!!remove||Boolean(parent&&child&&parent!==child)
 const clear=()=>setDraft(null)
 const preview=async()=>{
  if(!hasChanges||b.quarantined)return
  const changes:TopologyChange[]=remove?[{op:'remove',relationId:remove}]:[{op:'upsert',category:edgeTypes[edge][1],type:edge,parentRef:parent,childRef:child}]
  const revision=graph.topologyRevision,q={changes,expectedTopologyRevision:revision}
  const result=await c.run<TopologyPreview>('cluskit.ledger/previewTopologyEdit',q,{write:false})
  if(result)setDraft({...q,preview:result})
 }
 return <OpsDisclosure className="cluskit-dock-form" title="编辑拓扑连接">
  <DshSelect label="关系" value={edge} onChange={value=>{setEdge(value);clear()}}
   options={(Object.keys(edgeTypes) as (keyof typeof edgeTypes)[]).map(value=>({value,label:edgeTypes[value][0]}))}/>
  <DshSelect label="起点" value={parent} onChange={value=>{setParent(value);clear()}}
   options={[{value:'',label:'选择资产'},...graph.items.map(x=>({value:x.objectRef,label:x.displayName}))]}/>
  <DshSelect label="终点" value={child} onChange={value=>{setChild(value);clear()}}
   options={[{value:'',label:'选择资产'},...graph.items.map(x=>({value:x.objectRef,label:x.displayName}))]}/>
  <DshSelect label="或选择一条待移除的已有关系" value={remove} onChange={value=>{setRemove(value);clear()}}
   options={[{value:'',label:'不移除'},...graph.links.map(l=>({value:l.relationId,label:l.parentRef+' → '+l.childRef}))]}/>
  <Button variant="outline" size="sm" disabled={!hasChanges||b.quarantined||c.busy} onClick={()=>{void preview()}}>预演拓扑影响</Button>
  {draft&&<div className="cluskit-dock-info"><p>影响资产 {draft.preview.objects?.length??0} 个；占用冲突 {draft.preview.conflicts?.length??0} 项。</p>
   <Button variant="primary" size="sm" disabled={b.quarantined||c.busy||draft.expectedTopologyRevision!==graph.topologyRevision||!!draft.preview.conflicts?.length}
    onClick={()=>{void c.run('cluskit.ledger/commitTopologyEdit',{changes:draft.changes,expectedTopologyRevision:draft.expectedTopologyRevision,previewDigest:draft.preview.previewDigest},{withKey:false})}}>确认保存拓扑编辑</Button>
  </div>}
  <Feedback value={c.message}/>
 </OpsDisclosure>
}
function DiscoverySummary({counts:n}:{counts:DockDiscoveryCounts}){
 const r=n.batchReceipt
 return <div role="status">
  {r&&('succeeded' in r?<Info>批量发现{r.status==='partial'?'部分完成':'完成'}，已核实成功 {r.succeeded}/{r.targets} 个目标。{r.status==='partial'?'请核对原回执，未成功的目标不会列为可纳管候选。':''}</Info>:
   <Info>{r.status==='unsuccessful'?'本次批量发现未成功。':'本次批量发现的成功数无法核实。'}请核对本次原回执。</Info>)}
  {n.total?<Info>发现候选 {n.total} 项 · 可纳管 {n.ready} · 身份冲突 {n.conflict} · 已纳管 {n.admitted} · 暂缓 {n.deferred}</Info>:<Info>本次回执中没有资产候选记录。</Info>}
  {r&&n.total>0&&<Info>“已纳管”可能包含原有资产。本次选择和提交结果以复核卡片为准。</Info>}
  {n.macOnly>0&&<Info>暂缓项中有 {n.macOnly} 项未取得有效的系统序列号。{n.multipleMac>0?'多个网卡地址也不能单独确认整机身份。':'仅凭网卡地址不能确认整机身份。'}</Info>}
  {n.deferred>n.macOnly&&<Info>请核对暂缓项的原始记录。</Info>}
 </div>
}
type DiscoveryPlan={planId:string;name:string;enabled:boolean;revision:number;cronExpr?:string;timezone?:string;
 sourceKind?:string;scope?:{targets?:string[]};connectionId?:string;review?:{revision:number};reviewState?:string}
type BatchPreviewItem={candidateId:string;status:string;primary:{kind:string;value:string};objectRef:string|null;conflictAssetRef:string|null;kind:string;displayName:string;reason:string|null}
const MAC_REVIEW_REASON='mac_'+'review_required'
type BatchPreview={batchId:string;receivedAt:number;previewDigest:string;items:BatchPreviewItem[]}
function batchSummary(items:readonly BatchPreviewItem[]):DockDiscoveryCounts{
 return {
  total:items.length,
  ready:items.filter(x=>x.status==='ready').length,
  conflict:items.filter(x=>x.status==='conflict').length,
  admitted:items.filter(x=>x.status==='admitted').length,
  deferred:items.filter(x=>x.status==='deferred').length,
  macOnly:items.filter(x=>x.status==='deferred'&&x.reason===MAC_REVIEW_REASON).length,
  multipleMac:0,
 }
}
function MacReviewPanel({b,batch,items,onReviewed}:{b:DockBase;batch:BatchPreview;items:readonly BatchPreviewItem[];onReviewed:()=>void}){
 const [notes,setNotes]=useState<Record<string,string>>({})
 const c=useCommand(b,onReviewed)
 return <OpsDisclosure className="cluskit-dock-form" title={`待补充现场核验的候选（${items.length} 台）`}>
  <Info>以下候选未命中整机序列号、硬件标识或首物理网卡三级去重，请填写机柜位置、资产标签等人工现场核验依据后单独纳管。</Info>
  <ul className="cluskit-dock-rows">{items.map(item=>{
   const note=(notes[item.candidateId]??'').trim()
   return <li key={item.candidateId}>
    <span>{item.displayName}<small> · {item.primary.value}</small></span>
    <Input maxLength={400} placeholder="输入机柜位置/资产标签等人工核验依据" value={notes[item.candidateId]??''}
     onChange={e=>{const v=e.currentTarget.value;setNotes(old=>({...old,[item.candidateId]:v}))}}/>
    <ConfirmAction variant="outline" size="sm" disabled={b.quarantined||c.busy||!note}
     confirmation={{title:'人工复核候选身份',description:`确认已通过人工核验「${item.displayName}」（${item.primary.value}）：${note}`,confirmLabel:'确认复核纳管',key:JSON.stringify([batch.batchId,batch.previewDigest,item.candidateId,note])}}
     onConfirm={()=>void c.run('cluskit.ledger/reviewUnpairedMac',{batchId:batch.batchId,previewDigest:batch.previewDigest,candidateId:item.candidateId,evidenceNote:note})}>确认复核纳管</ConfirmAction>
   </li>
  })}</ul>
  <Feedback value={c.message}/>
 </OpsDisclosure>
}
function Discovery({b,refresh}:{b:DockBase;refresh:()=>void}){
 const origin=useRead<DockOverview>(b,'cluskit.ui/dockOverview',b.target)
 const plans=useRead<DiscoveryPlan[]>(b,'cluskit.ledger/listDiscoveryPlans',{})
 const [plan,setPlan]=useState('')
 const [device,setDevice]=useState<'node'|'switch'>('node'),[name,setName]=useState('')
 const [scanState,setScanState]=useState<{planId:string;revision:number;leaseId:string;poll:number;timedOut:boolean}|null>(null)
 const [batchState,setBatchState]=useState<BatchPreview|null>(null)
 const reload=()=>{plans.refresh();origin.refresh();refresh()}
 const reloadRef=useRef(reload);reloadRef.current=reload
 useLayoutEffect(()=>{
  if(!b.visible||b.signal.aborted||typeof window==='undefined')return
  const onUpdate=()=>reloadRef.current()
  window.addEventListener('focus',onUpdate)
  window.addEventListener('cluskit:discovery-plans-changed',onUpdate)
  return ()=>{window.removeEventListener('focus',onUpdate);window.removeEventListener('cluskit:discovery-plans-changed',onUpdate)}
 },[b.visible,b.signal])
 const c=useCommand(b,reload)
 const link=origin.value?.discovery,linked=link&&link.state!=='blocked'?link:undefined
 const linkBatchId=linked&&'batchId'in linked?linked.batchId:undefined
 const linkMacOnly=linked&&'counts'in linked?linked.counts.macOnly:0
 const linkState=linked?.state
 const [changed,stale]=useState(false),[checkOriginal,pending]=useState(false)
 // The daemon can settle after scanNow returns. Briefly refresh only the
 // local task projection, never redispatch or poll a remote tool from UI.
 const waiting=linked?.state==='waiting'&&!linked.scopeMismatch?linked.requestKey:null
 const watch=useRef({key:waiting,reads:0})
 useLayoutEffect(()=>{
  if(watch.current.key!==waiting)watch.current={key:waiting,reads:0}
  if(!waiting||!b.visible||b.signal.aborted||origin.loading||origin.error||watch.current.reads>=10)return
  const timer=setTimeout(()=>{
   if(!b.signal.aborted){watch.current.reads++;origin.refresh()}
  },1000)
  return ()=>clearTimeout(timer)
 },[waiting,b.visible,b.signal,origin.loading,origin.error,origin.refresh])
 const picked=plans.value?.find(p=>p.planId===(linked?.planId??plan))
 const directBatchId=scanState&&scanState.planId===picked?.planId&&scanState.revision===picked?.revision?scanState.leaseId:undefined
 const activeBatchId=linkBatchId??directBatchId
 useLayoutEffect(()=>{
  if(!b.visible||b.signal.aborted||!activeBatchId)return
  const needLink=!!linkBatchId&&(linkMacOnly>0||linkState==='ready')&&batchState?.batchId!==linkBatchId
  const needDirect=!linked&&!!scanState&&activeBatchId===scanState.leaseId&&!scanState.timedOut&&batchState?.batchId!==scanState.leaseId
  if(!needLink&&!needDirect)return
  const ac=new AbortController(),sig=AbortSignal.any([ac.signal,b.signal])
  const attempt=scanState?.poll??0
  const delay=needDirect&&attempt>0?1500:0
  const timer=setTimeout(()=>{
   void b.call<BatchPreview>('cluskit.ledger/previewDiscoveryBatch',{batchId:activeBatchId},sig).then(res=>{
    if(sig.aborted)return
    setBatchState(res)
    if(needDirect){origin.refresh();refresh()}
   },()=>{
    if(sig.aborted||!needDirect)return
    if(attempt+1>=15)setScanState(s=>s&&s.leaseId===activeBatchId?{...s,timedOut:true}:s)
    else setScanState(s=>s&&s.leaseId===activeBatchId?{...s,poll:attempt+1}:s)
   })
  },delay)
  return ()=>{clearTimeout(timer);ac.abort()}
 },[b,b.visible,b.signal,activeBatchId,linkBatchId,linkMacOnly,linkState,linked,scanState,batchState?.batchId,origin.refresh,refresh])
 if(origin.error||!origin.value)return <Wait read={origin}/>
 if(link?.state==='blocked')return <Info>原计划、范围或来源不能核实，未发起新发现。</Info>
 const current=!!picked&&(!link?picked.reviewState!=='needs_review':picked.enabled===!link.manualOnly&&picked.name===link.name&&picked.revision===link.revision&&picked.sourceKind==='inband_ssh'&&
  picked.connectionId===link.connectionId&&picked.review?.revision===link.connectionRevision&&picked.reviewState!=='needs_review'&&
  picked.scope&&Object.keys(picked.scope).join()==='targets'&&JSON.stringify(picked.scope.targets)===JSON.stringify(link.targets??[link.target]))
 const busy=origin.loading||plans.loading||plans.error||b.quarantined||c.busy
 const details=link?'「'+link.name+'」第 '+link.revision+' 版 · '+link.source+'（连接版本 '+link.connectionRevision+'） · '+(link.targets?'带内 '+link.targets.length+' 个目标（按已审核计划顺序）：'+link.targets.join('、'):'带内单目标 '+link.target)+(link.manualOnly?' · 只读一次，定时发现保持停用':''):''
 const activeBatch=batchState&&batchState.batchId===activeBatchId?batchState:null
 const directCounts=activeBatch?batchSummary(activeBatch.items):null
 const macItems=activeBatch?activeBatch.items.filter(x=>x.status==='deferred'&&x.reason===MAC_REVIEW_REASON):[]
 async function submit(){
  if(!picked||!current||busy||changed||checkOriginal||link?.state==='blocked')return
  if(link){
   // This UI reference never grants authority. Confirm the same owner request
   // is still current; scanNow separately rechecks the pin and review in ledger.
   const now=await b.call<DockOverview>('cluskit.ui/dockOverview',b.target,b.signal).catch(()=>null)
   if(!now||now.discovery?.state!=='review'||JSON.stringify(now.discovery)!==JSON.stringify(link)){
    stale(true);return
   }
  }
  if(link)pending(true)
  const receipt=await c.run<{leaseId:string;planId:string;state:string}>('cluskit.ledger/scanNow',{planId:picked.planId,revision:picked.revision,...link?{requestKey:link.requestKey}:{}},{withKey:!link})
  if(!link&&receipt?.leaseId){
   setBatchState(null)
   setScanState({planId:picked.planId,revision:picked.revision,leaseId:receipt.leaseId,poll:0,timedOut:false})
  }
 }
 return <Box title="发现与手工入库">
  {plans.value?<>{link?<><Info>{details}</Info>
   <Info>只读发现与纳管分开确认。不会自动答复任务中的问题。</Info></>:<>
   <ul className="cluskit-dock-rows">{plans.value.map(p=><li key={p.planId}><span>{p.name}{p.cronExpr&&<small> · {p.cronExpr}</small>}</span><Tag label={p.enabled?'已开启':'已停用'}/></li>)}</ul>
   <div className="cluskit-dock-actions"><Button size="sm" variant="outline" disabled={plans.loading||busy} onClick={reload}>刷新计划</Button></div>
   {!plans.value.length&&<Info>没有已登记的定时发现计划；连接和授权在「Cluskit 运维」中管理。</Info>}
   {plans.value.length>0&&<DshSelect className="cluskit-dock-choice" label="按计划发现" value={plan} onChange={v=>{setPlan(v);setBatchState(null);setScanState(null)}}
    options={[{value:'',label:'选择现有计划'},...plans.value.map(p=>({value:p.planId,label:p.name}))]}/>}</>}
   {changed||link&&!current?<Info>任务或计划已变化，请回到原任务重新核对。</Info>:
    link?.state==='waiting'||link?.state==='review'&&checkOriginal?<><Info>{link?.state==='waiting'&&link.scopeMismatch?'回执未能逐项核对计划目标，未生成候选。':'尚无确定结果。'}请只查询原请求，不要重复提交。</Info>
     <Button size="sm" variant="outline" disabled={origin.loading||c.busy} onClick={reload}>查询本次发现回执</Button></>:
    link?.state==='settled'?<DiscoverySummary counts={link.counts}/>:
    link?.state==='ready'?<><DiscoverySummary counts={link.counts}/><Button size="sm" variant="outline" disabled={busy} onClick={()=>void c.run('cluskit.ui/offerCard',
     {sessionId:b.target.sessionId,action:'cluskit.discovery.review',batchId:link.batchId},{withKey:false})}>在会话中复核本次候选</Button></>:
    <>
     {!link&&directBatchId&&!directCounts&&<>
      <Info>{scanState?.timedOut?'暂未取得扫描批次结果，可稍后点击查询。':'正在执行只读发现并等待回执…'}</Info>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>setScanState(s=>s&&s.leaseId===directBatchId?{...s,timedOut:false,poll:0}:s)}>查询本次发现回执</Button>
     </>}
     {!link&&directCounts&&directBatchId&&<>
      <DiscoverySummary counts={directCounts}/>
      {(directCounts.ready>0||directCounts.conflict>0)&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void c.run('cluskit.ui/offerCard',
       {sessionId:b.target.sessionId,action:'cluskit.discovery.review',batchId:directBatchId},{withKey:false})}>在会话中复核本次候选</Button>}
     </>}
     {plans.value.length>0&&<ConfirmAction variant="outline" size="sm" disabled={!current||busy}
      confirmation={{title:'发起即时发现',description:details||'仅在选定计划限定的范围内执行只读发现。',confirmLabel:link?.manualOnly?'确认发现一次':'确认发现',key:JSON.stringify([picked?.planId,picked?.revision,link])}}
      onConfirm={()=>void submit()}>发起一次即时发现</ConfirmAction>}
    </>}
   {activeBatch&&macItems.length>0&&<MacReviewPanel b={b} batch={activeBatch} items={macItems} onReviewed={()=>{setBatchState(null);if(scanState)setScanState(s=>s?{...s,timedOut:false,poll:0}:null);reload()}}/>}
  </>:<Wait read={plans}/>}
  <OpsDisclosure className="cluskit-dock-form" title="手工录入离线资产">
   <DshSelect label="设备类型" value={device} onChange={setDevice}
    options={[{value:'node',label:'计算节点'},{value:'switch',label:'交换节点'}]}/>
   <label>显示名称<Input maxLength={120} value={name} onChange={e=>setName(e.currentTarget.value)}/></label>
   <ConfirmAction variant="primary" size="sm" disabled={c.busy||b.quarantined||!name.trim()}
    confirmation={{title:'录入离线资产',description:'尚未核实的资产不会直接变为在役。',confirmLabel:'确认录入',key:JSON.stringify([device,name.trim()])}}
    onConfirm={()=>{void c.run('cluskit.ledger/manualRegister',{asset:{kind:device,displayName:name.trim()},reason:'用户通过资产台账手工录入'}).then(r=>{if(r)setName('')})}}>确认手工录入</ConfirmAction>
  </OpsDisclosure>
  <Feedback value={link&&checkOriginal&&link.state==='review'?null:c.message}/>
 </Box>
}
export function DockTopologyPage({b}:{b:DockBase}){
 const [filter,setFilter]=useState(''),[cursor,setCursor]=useState<string|null>(null),[selected,setSelected]=useState('')
 const scope=useSyncExternalStore(b.assistantStore?.subscribe??noSubscription,b.assistantStore?.snapshot??noSnapshot,b.assistantStore?.snapshot??noSnapshot)
 const read=useRead<TopologyData>(b,'cluskit.ui/dockTopology',{sessionId:b.target.sessionId,limit:40,...filter?{filterState:filter}:{},...cursor?{cursor}:{}})
 const g=read.value
 return <>
  <DshSelect className="cluskit-dock-choice" label="资产状态" value={filter}
   onChange={value=>{setFilter(value);setCursor(null);setSelected('')}}
   options={[{value:'',label:'全部资产'},...Object.entries(assetNames).map(([value,label])=>({value,label:label+(g?.summary.states[value]!==undefined?' · '+g.summary.states[value]:'')}))]}/>
  {!g?<Wait read={read}/>:<>
   <Box title="集群资产台账与物理拓扑">
    <Fields rows={[[ '资产总数',g.summary.total_assets],['计算节点',g.summary.total_nodes],
     ['已证实的健康比例',g.summary.health_percent===null?'未知':g.summary.health_percent.toFixed(1)+'%']]}/>
    <TopologyGraph graph={g}/>
    <ul className="cluskit-dock-rows">{g.items.map(x=><li key={x.objectRef}><span>{x.displayName}<small>{kindName[x.kind]??'设备'}{x.topology_unknown?' · 位置待核对':''}
     {g.activeHolds.some(h=>h.objectRef===x.objectRef)?' · 已占用':''}</small></span><AssetTag state={x.lifecycleState}/>
     <Button variant="outline" size="sm" aria-expanded={selected===x.objectRef} onClick={()=>setSelected(v=>v===x.objectRef?'':x.objectRef)}>查看详情</Button>
     {selected===x.objectRef&&Object.hasOwn(assetNames,x.lifecycleState)&&<Identity b={b} asset={{ref:x.objectRef,name:x.displayName,kind:x.kind,state:x.lifecycleState as AssetState}}
      generation={g.recoveryGeneration??scope?.data?.recovery.generation}
      review={{revision:x.revision,topology:g.topologyRevision,refresh:read.refresh,disabled:read.loading||read.error}}/>}
    </li>)}</ul>
    {!g.items.length&&<Info>没有符合当前筛选的资产。</Info>}
    {(cursor||g.nextCursor)&&<CursorPagination hasPrev={Boolean(cursor)} hasNext={Boolean(g.nextCursor)}
     onFirst={()=>{setCursor(null);setSelected('')}}
     onPrev={()=>{setCursor(null);setSelected('')}}
     onNext={()=>{setCursor(g.nextCursor);setSelected('')}}
     ariaLabel="资产列表分页"
     summary={<span>{cursor?'后续页':'第 1 页'} · 本页 <span className="mono">{g.items.length}</span> 台</span>}/>}
    <div className="cluskit-dock-actions">
     <Button variant="outline" size="sm" onClick={()=>b.open('cluskit-matter-detail')}>查看关联事项</Button>
     {b.resume&&<Button variant="outline" size="sm" disabled={b.synchronizing} onClick={b.resume}>在对话中引用续办</Button>}</div>
    <EditTopology b={b} graph={g} refresh={read.refresh}/>
   </Box>
   <Discovery b={b} refresh={read.refresh}/>
  </>}
 </>
}
const reviseFields={iterations:'重复次数',timeout:'超时（秒）',percent:'内存占比（%）',ibperf_runtime:'链路测量时长（秒）'} as const
type ReviseNumbers=keyof typeof reviseFields
interface RevisionPreview {snapshotDigest:string;revision:number;changes:{
 stepId:string;revision:number;before?:{args:Record<string,unknown>;inventoryDigest:string|null}
 next:{args:Record<string,unknown>;frozen:{inventoryDigest:string}|null};cells:{targetRef:string}[];changedTargets?:string[]
}[]}
function RevisionDiff({change}:{change:RevisionPreview['changes'][number]}){
 const {before,next,cells,changedTargets}=change
 if(!before||!changedTargets)return <Info>原方案明细不可用，请重新核对预演。</Info>
 const rows:[string,ReactNode][]=[]
 for(const [field,label] of Object.entries(reviseFields)){
  const prev=before.args[field],value=next.args[field]
  if(prev!==value)rows.push([label,String(prev??'未设置')+' → '+String(value??'未设置')])
 }
 if(!rows.length)rows.push(['测试参数','未变化'])
 const from=before.inventoryDigest,to=next.frozen?.inventoryDigest??null
 rows.push(['资产快照',from===to?(from?'未变化':'无冻结快照'):(from?.slice(0,12)??'无')+' → '+(to?.slice(0,12)??'无')])
 rows.push(['验收规则',changedTargets.length+' / '+cells.length+' 项变化'])
 return <><Fields rows={rows}/>
  {!!changedTargets.length&&<OpsDisclosure title="受影响的验收对象">
   {changedTargets.map(ref=><div key={ref}>{ref}</div>)}
  </OpsDisclosure>}</>
}
type Edit={stepId:string;args:Record<string,number>}
export function DockRevisionPage({b}:{b:DockBase}){
 const row=useRead<DockRevision>(b,'cluskit.ui/dockRevision',b.target)
 const [step,setStep]=useState(''),[edit,setEdit]=useState<Partial<Record<ReviseNumbers,string>>>({}),[sync,setSync]=useState(false)
 const [draft,setDraft]=useState<{request:{taskId:string;runId:string;stepEdits:Edit[];syncCurrentValues:boolean};preview:RevisionPreview}|null>(null)
 const [skipReason,setSkipReason]=useState('')
 const c=useCommand(b,()=>{row.refresh();setDraft(null)})
 const d=row.value
 if(!d)return <Wait read={row}/>
 if(!d.runId)return <Info>此事项尚无受理方案，不能进入已受理方案修订。</Info>
 const editable=d.steps.filter(x=>x.status==='queued'&&x.operationId===null)
 const s=editable.find(x=>x.id===step)
 const preview=async()=>{
  if(!s||!d.runId||b.quarantined)return
  const values:Record<string,number>=Object.fromEntries(Object.entries(edit).filter(([,v])=>v.trim()).map(([k,v])=>[k,Number(v)]))
  const request={taskId:b.target.taskId,runId:d.runId,stepEdits:[{stepId:s.id,args:values}],syncCurrentValues:sync}
  const p=await c.run<RevisionPreview>('cluskit.bench/previewRevision',request,{write:false})
  if(p)setDraft({request,preview:p})
 }
 return <>
  <Box title="已受理任务修订预演" aside={<Tag label="保留已派发部分" tone="blue"/>}>
   <Info>仅可修订尚未派发的后续测项。全局模板改版不会改写这次受理基线。</Info>
   <ul className="cluskit-dock-rows">{d.steps.map(s=><li key={s.id}><span>{s.name}</span>
    <Tag label={s.status==='skipped'?'已跳过':s.status==='queued'&&!s.operationId?'可修订':'已锁定原方案'} tone={s.status==='queued'&&!s.operationId?'blue':'gray'}/></li>)}</ul>
   {!!editable.length&&<div className="cluskit-dock-form">
    <DshSelect label="选择未派发的测项" value={step} onChange={value=>{setStep(value);setEdit({});setDraft(null)}}
     options={[{value:'',label:'选择测项'},...editable.map(s=>({value:s.id,label:s.name}))]}/>
    {s&&<>
     {(Object.entries(reviseFields) as [ReviseNumbers,string][]).filter(([field])=>field!=='ibperf_runtime'||s.benchmark?.includes('ib')).map(([field,label])=>
      <label key={field}>{label}<Input type="number" min="0.001" placeholder={s.args[field]===undefined?'保留现有设置':String(s.args[field])}
       value={edit[field]??''} onChange={e=>{const val=e.currentTarget.value;setEdit(x=>({...x,[field]:val}));setDraft(null)}}/></label>)}
     <Checkbox className="cluskit-dock-choice" label="同步核对当前已验证的值" checked={sync} onChange={value=>{setSync(value);setDraft(null)}}/>
     <Button variant="outline" size="sm" disabled={b.quarantined||c.busy||(!sync&&!Object.values(edit).some(v=>v.trim()))} onClick={()=>{void preview()}}>同步核对值并预演</Button>
     <OpsDisclosure title="跳过本测项">
      <label>跳过原因<Input value={skipReason} maxLength={500} onChange={e=>setSkipReason(e.currentTarget.value)}/></label>
      <ConfirmAction variant="outline" size="sm" disabled={b.quarantined||c.busy||!skipReason.trim()||d.revision===null}
       confirmation={{title:'跳过未派发测项',description:'跳过后，原受理计划中要求验收的项目总数不会变化。',confirmLabel:'确认跳过测项',key:JSON.stringify([b.target,d.runId,s.id,d.revision,skipReason.trim()])}}
       onConfirm={()=>{void c.run('cluskit.bench/skipStep',{taskId:b.target.taskId,runId:d.runId,stepId:s.id,expectedRevision:d.revision,reason:skipReason.trim()})}}>确认跳过</ConfirmAction>
     </OpsDisclosure>
    </>}
   </div>}
   {!editable.length&&<Info>当前方案没有可修订的测项。</Info>}
   {draft&&<div className="cluskit-dock-info">
    <p>基于第 {draft.preview.revision} 版预演，核对 {draft.preview.changes.length} 个测项。尚未写入方案。</p>
    {draft.preview.changes.map(change=><RevisionDiff key={change.stepId} change={change}/>)}
    <div className="cluskit-dock-actions"><Button variant="outline" size="sm" onClick={()=>setDraft(null)}>放弃本次修订</Button>
     <Button variant="primary" size="sm" disabled={b.quarantined||c.busy||d.revision!==draft.preview.revision}
      onClick={()=>{void c.run('cluskit.bench/reviseAccepted',{...draft.request,snapshotDigest:draft.preview.snapshotDigest}).then(r=>{if(r)b.open('cluskit-matter-detail')})}}>确认应用修订</Button>
     <Button variant="outline" size="sm" disabled={b.quarantined||c.busy||d.revision!==draft.preview.revision}
      onClick={()=>{void c.run('cluskit.ui/offerCard',{sessionId:b.target.sessionId,action:'cluskit.benchmark.preview',revision:draft.request},{withKey:false})}}>在会话中确认</Button></div>
   </div>}
   <Feedback value={c.message}/>
  </Box>
  <Box title="确定性控制无需模型"><Info>核对证据、预演和确认修订都直接由工作流执行，不调用模型。</Info></Box>
 </>
}
export function DockChartPage({b}:{b:DockBase}){
 const [operation,setOperation]=useState('')
 const ops=useRead<{operations:DockOperation[]}>(b,'cluskit.ui/dockOperations',b.target)
 const read=useRead<BenchmarkChartSnapshot|null>(b,'cluskit.ui/dockChart',{...b.target,...operation?{operationId:operation}:{}})
 const open=ops.value?.operations.some(o=>(!operation||operation===o.id)&&!o.waitClosed&&['remote_running','queued','accepted','dispatched'].includes(o.state))
 useLayoutEffect(()=>{
  if(!open||read.loading||!b.visible||b.signal.aborted)return
  const timeout=setTimeout(read.refresh,pollProfiles.regular.interval)
  return ()=>clearTimeout(timeout)
 },[open,read.loading,read.refresh,b.visible,b.signal,b.target.sessionId,b.target.taskId,operation])
 return <>
  {(ops.value?.operations.length??0)>1&&<DshSelect className="cluskit-dock-choice" label="已记录作业" value={operation} onChange={setOperation}
   options={[{value:'',label:'按事项查看'},...(ops.value?.operations??[]).map((op,idx)=>({value:op.id,label:`外部作业 ${idx+1} · ${opCopy[op.state]?.[0]??'待核对'}`}))]}/>}
  {read.value?<><BenchmarkChartView snapshot={read.value}/>{read.error&&<Info>暂未取得最新数据。仍显示上次可信记录。</Info>}</>
   :read.loading||read.error?<Wait read={read}/>:<BenchmarkChartView snapshot={null} emptyText="没有可验证的性能数据；未测和缺失数据不补成 0。"/>}
 </>
}
type ConfigViewRow={domain:string;group:string;instance:string;capability:string;postaction:string;expected:unknown;observed:unknown;status:'match'|'different'|'missing'}
type ConfigGateInfo={gateId:string;state:string;requiresReboot:boolean;lastCheckAt:number|null;lastCheckReason:string|null}
type ConfigAssetView={objectRef:string;binding?:{templateId:string;templateVersion:number;stageSwitches?:Record<string,unknown>}|null;bindingScope?:'node'|'pod'|'default';bindingTarget?:string|null;bindingSource?:string|null;templateChoice?:{templateId:string;templateVersion:number}|null;effectiveTemplate?:{templateId:string;templateVersion:number;switches:Record<string,unknown>}|null;baseline?:{specId:string;version:number;name:string}|null;observation?:{sampledAt:number;source:string;values:Record<string,unknown>}|null;rows:ConfigViewRow[];summary?:{total:number;matched:number;different:number;missing:number;requiresReboot:boolean;waivable:boolean}|null;latestGate?:ConfigGateInfo|null}
function ConfigurationSection({b,o,onRefresh}:{b:DockBase;o:DockOverview;onRefresh:()=>void}){
 const objectRef=o.asset?.ref??''
 const read=useRead<ConfigAssetView>({...b,visible:b.visible&&!!objectRef},'cluskit.ui/configAssetView',{objectRef},objectRef)
 const tplRead=useRead<{templates:{templateId:string;version:number;name:string;status:string}[]}>(b,'cluskit.ui/configTemplatesState',{})
 const c=useCommand(b,()=>{read.refresh();onRefresh()})
 const [full,setFull]=useState(false),[preview,setPreview]=useState<any>(null),[verifyReceipt,setVerifyReceipt]=useState<string|null>(null)
 const v=read.value
 const rows=v?.rows??[]
 const dif=rows.filter(r=>r.status==='different')
 const matched=rows.filter(r=>r.status==='match')
 const close=()=>setFull(false)
 const gather=()=>void c.run('cluskit.ui/configGatherLive',{objectRef},{withKey:false})
 const toSettings=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'templates'},cancelable:true}))
 const toSeed=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'templates',seedObjectRef:objectRef},cancelable:true}))
 const currentTemplate=v?.binding?`${v.binding.templateId}@${v.binding.templateVersion}`:''
 const templateOptions=[{value:'',label:'继承 POD / 全局默认'},...(tplRead.value?.templates??[]).filter(t=>t.status==='published').map(t=>({value:t.templateId+'@'+t.version,label:t.name+' · v'+t.version}))]
 const bindTemplate=(value:string)=>{if(!value){void c.run('cluskit.ui/configAssetUnbindTemplate',{objectRef},{withKey:false});return}const [tid,ver]=value.split('@');void c.run('cluskit.ui/configAssetBindTemplate',{objectRef,templateId:tid,templateVersion:Number(ver)},{withKey:false})}
 const waive=()=>{const inst=dif.filter(r=>r.capability==='check_only').map(r=>r.instance);if(inst.length&&v?.summary?.waivable)void c.run('cluskit.ui/configDiffWaive',{objectRef,instances:inst,note:'任务详情显式豁免只读差异'})}
 const previewUpdate=async()=>{setVerifyReceipt(null);const r=await c.run<any>('cluskit.ui/configUpdatePreview',{objectRef});if(r)setPreview(r)}
 const activeGate=v?.latestGate??preview?.gate??null
 const openGate=activeGate&&['previewed','approved','awaiting_reboot','verifying'].includes(String(activeGate.state))?activeGate:null
 const approvePreview=()=>{setVerifyReceipt(null);const gid=activeGate?.gateId??preview?.gateId;if(gid)void c.run('cluskit.ui/configUpdateApprove',{gateId:gid},{withKey:false})}
 const verifyNow=async()=>{
  const gid=activeGate?.gateId
  if(!gid)return
  const r=await c.run<any>('cluskit.ui/configUpdateVerify',{gateId:gid,objectRef,verifyNow:true},{withKey:false})
  if(!r)return
  if(r.verified){setVerifyReceipt('复核全量匹配：门禁已核销，阻塞已解除。');return}
  if(r.gatherFailed){setVerifyReceipt('只读重采失败，请检查节点连通性与 MCP 采集记录。');return}
  const remain=Array.isArray(r.remaining)?r.remaining.map((x:any)=>x.instance).filter(Boolean).join('、'):''
  setVerifyReceipt('复核仍有差异'+(remain?'：'+remain:'')+'。')
 }
 const effectTag=(r:ConfigViewRow)=><DshTag tone={r.capability==='check_only'?'info':r.postaction==='REBOOT'?'danger':r.postaction==='RESET'?'warning':'info'}>{r.capability==='check_only'?'仅检查':r.postaction==='REBOOT'?'BIOS 需重启主机':r.postaction==='RESET'?'BMC 仅复位 BMC':'即时更新'}</DshTag>
 const renderRows=(rs:ConfigViewRow[],ps=10)=><OpsDataTable
  columns={[
   {key:'instance',header:'配置项',mono:true,render:r=>r.instance},
   {key:'effect',header:'影响边界',fit:true,render:r=>effectTag(r)},
   {key:'expected',header:'期望值',mono:true,render:r=>String(r.expected??'—')},
   {key:'observed',header:'实测值',mono:true,render:r=>r.status==='missing'?'未采到':String(r.observed??'—')},
   {key:'status',header:'状态',fit:true,render:r=><DshTag tone={r.status==='match'?'success':r.status==='missing'?'neutral':'warning'}>{r.status==='match'?'一致':r.status==='missing'?'未采到':'有差异'}</DshTag>},
  ] satisfies OpsTableColumn<ConfigViewRow>[]}
  rows={rs}
  getRowKey={r=>r.instance}
  scrollClassName="cluskit-dock-table-scroll"
  tableClassName="cluskit-dock-config-table"
  compact
  freezeFirstColumn="auto"
  pageSize={ps}
  paginationAriaLabel="配置比对分页"
 />
 if(!objectRef)return <Box title="配置与固件基线比对"><Info>当前任务尚未绑定具体物理节点，可在台账中绑定组合模板并重采对比。</Info></Box>
 return <Box title="配置与固件基线比对" aside={<Button size="sm" variant="outline" disabled={b.quarantined||c.busy} onClick={gather}>实时重采</Button>}>
  {v&&<div className="cluskit-dock-config-binding">
   <label>切换模板 <DshSelect label="切换模板" value={currentTemplate} options={templateOptions} disabled={c.busy||b.quarantined} onChange={bindTemplate}/></label>
   <Info>{v.observation?`最近采样：${time(v.observation.sampledAt)} · ${v.observation.source}`:'尚无 config_observations 实测缓存'}</Info>
  </div>}
  {!v?<Wait read={read}/>:!v.baseline?<Info>尚未绑定配置基线模板，请点击上方切换模板。</Info>:<>
   <p className="cluskit-dock-summary">{v.baseline.name} v{v.baseline.version} · 共 {v.summary?.total??0} 项 · {dif.length} 项差异 · {matched.length} 项一致</p>
   {dif.length>0&&renderRows(dif)}
   {matched.length>0&&<OpsDisclosure title={`展开其余 ${matched.length} 项一致配置`}>{renderRows(matched)}</OpsDisclosure>}
  </>}
  <div className="cluskit-dock-actions">
   {rows.length>0&&<Button size="sm" variant="ghost" onClick={()=>setFull(true)}>完整对比宽表 ›</Button>}
   {v?.summary?.waivable&&<Button size="sm" variant="outline" disabled={c.busy||b.quarantined} onClick={waive}>豁免只读差异</Button>}
   {dif.some(r=>r.capability==='updatable')&&!openGate&&<Button size="sm" variant="primary" disabled={c.busy||b.quarantined} onClick={()=>void previewUpdate()}>预演更新</Button>}
   <Button size="sm" variant="ghost" disabled={c.busy||b.quarantined} onClick={toSeed}>采回建模板 ›</Button>
   <Button size="sm" variant="ghost" disabled={c.busy||b.quarantined} onClick={toSettings}>设置模板 ›</Button>
  </div>
  {(preview||v?.latestGate)&&<div role="status" className="cluskit-dock-config-preview">
   {activeGate&&<p>门禁状态：{activeGate.state}{activeGate.lastCheckAt?' · 复核 '+time(activeGate.lastCheckAt):''}</p>}
   <p className="cluskit-dock-info">BMC 更新仅复位 BMC（主机不重启）；BIOS/驱动更新需重启宿主机，均不自动执行。</p>
   {activeGate?.state==='previewed'&&<Button size="sm" variant="primary" disabled={c.busy||b.quarantined} onClick={approvePreview}>批准并推进门禁</Button>}
   {(activeGate?.state==='verifying'||activeGate?.state==='awaiting_reboot')&&<Button size="sm" variant="primary" disabled={c.busy||b.quarantined} onClick={()=>void verifyNow()}>立即复核确认</Button>}
   {verifyReceipt&&<p className="cluskit-dock-info">{verifyReceipt}</p>}
  </div>}
  <Feedback value={c.message}/>
  {full&&<Modal open title="完整配置对比宽表" closeLabel="关闭" onClose={close}>
   {renderRows(rows,20)}
  </Modal>}
 </Box>
}
const noSubscription=()=>()=>{},noSnapshot=()=>null
function taskHeading(o:DockOverview,task:TaskItem|undefined){
 const ds=o.displayState??task?.displayState
 const badge:{text:string;tone:string;secondary?:string|undefined}=ds&&o.task.controlIntent!=='stop'
  ?{text:ds.badgeText,tone:ds.tone}
  :(task?taskLabel(task):taskStatusZh(o.task.status,o.task.reason,o.task.controlIntent))
 const rawDomain=ds?.domain??o.task.kind
 const domainKey=rawDomain==='pod_delivery'?'delivery':rawDomain
 const stamp=o.task.createdAt?(()=>{const d=new Date(o.task.createdAt!),pad=(n:number)=>String(n).padStart(2,'0')
  return `${d.getMonth()+1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`})():undefined
 const targetLabel=o.asset?.name||o.execution?.scopeLabel
 const code=o.task.code??task?.code
 const meta=[code,domainZh(domainKey),o.execution?.triggerLabel,stamp,targetLabel&&targetLabel!=='global'?targetLabel:undefined].filter(Boolean).join(' · ')
 return {title:task&&task.id===o.task.id?taskName(task):o.task.title,meta,label:badge,domainKey}
}

/**
 * V2 统一 5 段黄金骨架任务详情页（SVG 02 / 04 / 27 / 28 / 29）：
 * ① 头部摘要 + 置顶 <=3 高频操作 + ⋯ 菜单
 * ② 状态焦点卡（就地确认/审批/答复/验收/Watchdog 告警/红框诊断）+ TaskFlow DAG
 * ③ 领域核心业务结果（发现/配置/基准/故障/交付/通用探索）
 * ④ 合并后的执行摘要与关键调用（失败调用置顶可点跳步骤详情，正常调用聚合折叠）
 * ⑤ 底部折叠历史与审计（无双重箭头）
 */
export function DockMatterPage({b}:{b:DockBase}){
 const [writes,setWrites]=useState(0)
 const [menuOpen,setMenuOpen]=useState(false)
 const [stopConfirmOpen,setStopConfirmOpen]=useState(false)
 const [rebootAck,setRebootAck]=useState(false)
 const [notice,setNotice]=useState('')
 const [busy,setBusy]=useState(false)
 const scope=useSyncExternalStore(b.assistantStore?.subscribe??noSubscription,b.assistantStore?.snapshot??noSnapshot,b.assistantStore?.snapshot??noSnapshot)
 const task=scope?.current===b.target.sessionId?scope.data?.items?.find(item=>item.id===b.target.taskId):undefined
 const sourceVersion=JSON.stringify([scope?.data?.bindingRevision,scope?.data?.recovery.generation,task?.revision,task?.controlRevision,task?.status,task?.controlIntent,task?.updatedAt])
 const read=useRead<DockOverview>(b,'cluskit.ui/dockOverview',b.target,sourceVersion)
 const proj=useRead<WorkerProjectionData>(b,'cluskit.ui/workerProjection',{sessionId:b.target.sessionId,taskId:b.target.taskId},sourceVersion)
 const o=read.value
 const refresh=useCallback(()=>{read.refresh();proj.refresh();b.assistantStore?.refresh()},[read.refresh,proj.refresh,b.assistantStore])
 useEffect(()=>{
  const onRefresh=(ev:Event)=>{
   const detail=(ev as CustomEvent<{sessionId?:string;taskId?:string}>).detail
   if(detail?.sessionId&&detail.sessionId!==b.target.sessionId)return
   if(detail?.taskId&&detail.taskId!==b.target.taskId)return
   refresh()
  }
  window.addEventListener('cluskit-ui:dock-refresh',onRefresh)
  return ()=>window.removeEventListener('cluskit-ui:dock-refresh',onRefresh)
 },[b.target.sessionId,b.target.taskId,refresh])
 const current={...b,synchronizing:b.synchronizing||read.loading||writes>0||busy}
 const receiptVersion=JSON.stringify([sourceVersion,task?.accepted,task?.updatedAt,o?.recoveryGeneration,o?.task.revision,o?.task.status])
 const receipts=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target,receiptVersion)
 const heading=useMemo(()=>o?taskHeading(o,task):undefined,[o,task])
 const runtimeCall=useMemo(()=>runtimeDockCall(<T,>(method:Parameters<RuntimeCall>[0],request:object,signal?:AbortSignal)=>b.call<T>('cluskit.ui/'+method as `cluskit.ui/${UiMethod}`,request,signal),refresh,change=>setWrites(value=>value+change)),[b.call,refresh])
 const runtime=useRuntimeTask({sessionId:b.target.sessionId,taskId:b.target.taskId,store:b.assistantStore,call:runtimeCall})
 const ctl=useTaskControl(current,o??{task:{id:b.target.taskId,title:'',kind:'general',status:'active',reason:'',accepted:false,revision:1,controlRevision:1,controlIntent:'run',scope:'global'},recoveryGeneration:0},refresh)

 if(!o||!heading)return <Wait read={read}/>
 const ds=o.displayState??proj.value?.displayState??task?.displayState??null
 const domain=heading.domainKey
 const pending=ds?.pendingAction??null
 const watchdog=ds?.watchdogAlert??null
 const diagnostic=ds?.diagnostic??null
 const calls=proj.value?.toolCalls??[]
 const failedCalls=calls.filter(c=>c.status!=='ok'&&c.status!=='succeeded')
 const okCalls=calls.filter(c=>c.status==='ok'||c.status==='succeeded')
 const reports=proj.value?.reports??[]
 const readyReport=reports.find(r=>r.kind==='ready')
 const allReceipts=receipts.value?.receipts??[]
 const publications=allReceipts.filter(r=>r.kind==='publication'||!!r.path)
 const primaryFile=publications[0]?.path

 const openTraceDetail=()=>{
  b.locateActivity?.()
  b.open('cluskit-trace-detail')
 }
 const copySummary=()=>{
  const txt=diagnostic?.summary||readyReport?.summary||o.task.title
  if(navigator.clipboard?.writeText)void navigator.clipboard.writeText(txt).then(()=>setNotice('已复制结论摘要。'),()=>{})
 }
 const rerunTask=async()=>{
  if(!task||busy||current.quarantined)return
  setBusy(true);setNotice('')
  try{
   if(o.task.status==='interrupted'){
    await b.call('cluskit.ui/control',{
     sessionId:b.target.sessionId,
     taskId:b.target.taskId,
     intent:'run',
     expectedControlRevision:o.task.controlRevision,
     reason:'重新执行失败任务',
    })
   }else{
    await b.call('cluskit.ui/submitFollowup',{
     sessionId:b.target.sessionId,
     taskId:b.target.taskId,
     requestKey:'rerun:'+b.target.taskId+':'+Date.now(),
     expectedRevision:o.task.revision,
     expectedControlRevision:o.task.controlRevision,
     content:'请重新执行本次任务（解除限制并输出完整核查结论）。',
     materialIds:[],
    })
   }
   setNotice('已入队重新执行。')
   emitUiInvalidation({domains:['general'],sessionId:b.target.sessionId,taskId:b.target.taskId})
   refresh()
  }catch(e){setNotice(problem(e))}finally{setBusy(false)}
 }
 const admitBatch=async(batchId:string,mode:'admit_ready'|'defer')=>{
  if(busy||current.quarantined)return
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/admitDiscoveryBatch',{
    sessionId:b.target.sessionId,
    taskId:b.target.taskId,
    batchId,
    mode,
    requestKey:`dock-${mode}:${b.target.taskId}:${batchId}`,
   })
   setNotice(mode==='admit_ready'?'已完成批量纳管，台账已转为「待调试」。':'已暂缓本批候选，双端待确认状态已同步关闭。')
   emitUiInvalidation({domains:['discovery','configuration'],sessionId:b.target.sessionId,taskId:b.target.taskId})
   refresh()
  }catch(e){setNotice(problem(e))}finally{setBusy(false)}
 }
 const approvePending=async(approve:boolean)=>{
  const approval=proj.value?.approvals.find(a=>a.state==='pending')
  if(!approval||busy||current.quarantined)return
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/decideAction',{
    sessionId:b.target.sessionId,
    taskId:b.target.taskId,
    reviewId:approval.reviewId,
    previewDigest:approval.previewDigest,
    decision:approve?'approve':'reject',
    requestKey:`dock-approve:${approval.reviewId}`,
    expectedBindingRevision:approval.expectedBindingRevision??scope?.data?.bindingRevision??1,
    riskAcknowledged:rebootAck,
   })
   setNotice(approve?'已批准执行。':'已拒绝本次变更。')
   emitUiInvalidation({domains:['general','benchmark','delivery','configuration','incident'],sessionId:b.target.sessionId,taskId:b.target.taskId})
   refresh()
  }catch(e){setNotice(problem(e))}finally{setBusy(false)}
 }
 const decideProposal=async(decision:'confirm_proposal'|'cancel')=>{
  if(pending?.kind!=='proposal'||busy||current.quarantined)return
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/decideTaskProposal',{
    sessionId:b.target.sessionId,
    taskId:b.target.taskId,
    proposalId:pending.proposalId,
    decision,
   })
   setNotice(decision==='confirm_proposal'?'已确认创建联动流程。':'已暂不采纳该联动提案，原任务已同步收到通知。')
   emitUiInvalidation({domains:['all'],sessionId:b.target.sessionId,taskId:b.target.taskId})
   refresh()
  }catch(e){setNotice(problem(e))}finally{setBusy(false)}
 }
 const ackWatchdog=async(abortNow:boolean)=>{
  if(!watchdog||busy)return
  setBusy(true);setNotice('')
  try{
   if(abortNow&&ctl.plan)await ctl.stop()
   await b.call('cluskit.ui/acknowledgeWatchdog',{sessionId:b.target.sessionId,eventId:watchdog.eventId})
   setNotice(abortNow?'已中止卡死 Worker 并记录事件。':'已确认知晓 Watchdog 告警，继续观察执行。')
   emitUiInvalidation({domains:['general'],sessionId:b.target.sessionId,taskId:b.target.taskId})
   refresh()
  }catch(e){setNotice(problem(e))}finally{setBusy(false)}
 }

 const hasDiagnosticCard=Boolean(ds?.status==='failed'||(diagnostic&&ds?.status==='interrupted'))
 const topActions:ReactNode[]=[]
 if((ds?.status==='failed'||ds?.status==='interrupted')&&!hasDiagnosticCard){
  topActions.push(<Button key="rerun" size="sm" variant="primary" disabled={current.synchronizing||current.quarantined} onClick={()=>void rerunTask()}>重新执行</Button>)
  topActions.push(<Button key="trace" size="sm" variant="outline" onClick={openTraceDetail}>查看报错步骤 ›</Button>)
 }else if(hasDiagnosticCard){
  // Handled inside cluskit-dock-diagnostic-card below; avoid duplicate inline action row.
 }else if(pending?.kind==='admission'){
  // Handled inside cluskit-admission-focus-card and summary box below; avoid duplicate inline action row.
 }else if(pending?.kind==='proposal'){
  // Handled inside cluskit-proposal-focus-card below; avoid duplicate inline action row.
 }else if(pending?.kind==='approval'){
  topActions.push(<Button key="approve" size="sm" variant="primary" disabled={current.synchronizing||current.quarantined||(pending.rebootRequired&&!rebootAck)} onClick={()=>void approvePending(true)}>批准并执行</Button>)
 }else if(domain==='benchmark'){
  topActions.push(<Button key="chart" size="sm" variant="outline" onClick={()=>current.open('cluskit-perf-chart')}>性能曲线 ›</Button>)
 }else if(domain==='delivery'){
  topActions.push(<Button key="ledger" size="sm" variant="outline" onClick={()=>current.open('cluskit-resource-ledger')}>交付台账 ›</Button>)
 }
 if(topActions.length<2&&primaryFile&&b.openFiles){
  topActions.push(<Button key="file" size="sm" variant="ghost" onClick={()=>b.openFiles!(primaryFile)}>查看完整报告 ›</Button>)
 }

 // V2 Patch 2 (AC95, SVG 27–30): Unified 4-item deduplicated overflow menu tucked into Section 1 heading row.
 const menuItems:MenuEntry[]=[
  {id:'locate',label:'在对话中定位原消息'},
  {id:'trace',label:'查看全部执行轨迹'},
  {id:'ledger',label:'打开统一资源台账'},
  ...(ctl.plan&&!ctl.unknown?[{id:'stop',label:'取消任务',danger:true}]:[]),
 ]

 const handleMenuSelect=(mid:string)=>{
  setMenuOpen(false)
  if(mid==='locate')b.locate()
  else if(mid==='trace'){if(b.locateActivity)b.locateActivity();else openTraceDetail()}
  else if(mid==='ledger')current.open('cluskit-resource-ledger')
  else if(mid==='stop')setStopConfirmOpen(true)
 }

 const hasFocusCard=Boolean(
  hasDiagnosticCard||watchdog
  ||pending?.kind==='admission'||pending?.kind==='approval'||pending?.kind==='proposal'||pending?.kind==='reconcile'
  ||Boolean(o.discoveryDraft?.needsScope)||o.discovery?.state==='blocked'
 )
 const isSingleWorkerCard=!proj.value?.flow||proj.value.flow.nodes.length===0
 const foldActionsIntoWorker=isSingleWorkerCard&&!hasFocusCard&&topActions.length>0
 const needsReboot=pending?.kind==='approval'&&pending.rebootRequired
 const isCancelled=o.task.status==='cancelled'||ds?.status==='cancelled'
 const isFailed=ds?.status==='failed'||ds?.status==='interrupted'
 const hasDiscoveryCandidates=(o.discoveryCandidates?.length??0)>0
 const discoveryStage1Done=pending?.kind==='admission'||o.discovery?.state==='ready'||o.discovery?.state==='settled'||hasDiscoveryCandidates
 const discoveryStage2Done=o.discovery?.state==='settled'||(ds?.status==='completed'&&hasDiscoveryCandidates&&pending?.kind!=='admission')
 const discoveryStage2Current=!isCancelled&&!isFailed&&discoveryStage1Done&&(pending?.kind==='admission'||o.discovery?.state==='ready')
 const discoveryStage1Label=discoveryStage1Done?'已完成':isCancelled?'已取消':isFailed?'未完成':pending?.kind==='answer'?'待补充':ds?.status==='running'?'进行中':'待扫描'
 const discoveryStage2Label=discoveryStage2Done?'已完成':isCancelled?'已取消':isFailed?'未完成':discoveryStage2Current?'待确认':'待进入'
 return <div className="cluskit-dock-general" data-testid="cluskit-matter-detail-v2">
  {/* ① 头部摘要 + 第一行右上 [暂停/继续][取消][更多] + 第二行右侧单一权威状态徽章（对齐 UI_V2/10） */}
  <header className="cluskit-dock-heading" style={{display:'flex',flexDirection:'column',gap:4}}>
   <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,minWidth:0}}>
    <h2 title={heading.title} style={{margin:0,minWidth:0,flex:'1 1 auto',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{heading.title}</h2>
    <span className="cluskit-icon-bar" style={{flex:'0 0 auto'}}>
     {ctl.allowed&&<Button size="sm" variant="outline" className="cluskit-icon-btn" disabled={ctl.busy}
      aria-label={actionLabel(o)} title={actionLabel(o)} onClick={ctl.action}>
      {canResume(o)?<IconPlayOutlineRegular size={13}/>:<IconPauseOutlineRegular size={13}/>}
     </Button>}
     {ctl.plan&&!ctl.unknown&&<Button size="sm" variant="outline" className="cluskit-icon-btn cluskit-action-danger" disabled={ctl.busy}
      aria-label="取消任务" title="取消任务" onClick={()=>setStopConfirmOpen(true)}>
      <IconCloseOutlineRegular size={13}/>
     </Button>}
     <Menu open={menuOpen} align="end" portal anchor={
      <Button size="sm" variant="outline" className="cluskit-icon-btn" aria-label="更多操作" title="更多操作" onClick={()=>setMenuOpen(v=>!v)}>
       <IconEllipsisOutlineRegular size={14}/>
      </Button>
     } items={menuItems} onClose={()=>setMenuOpen(false)} onSelect={handleMenuSelect}/>
    </span>
   </div>
   <small style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,minWidth:0}}>
    <span title={heading.meta} style={{minWidth:0,flex:'1 1 auto',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{heading.meta}</span>
    <span style={{flex:'0 0 auto'}}><Tag label={heading.label.text} tone={heading.label.tone}/></span>
   </small>
  </header>
  {domain==='discovery'&&isSingleWorkerCard?<section className="cluskit-worker-card cluskit-stage-worker-card" aria-label="发现与纳管两阶段与执行单元">
   <ol className="cluskit-discovery-stages is-embedded" aria-label="发现与纳管两阶段">
    <li className={discoveryStage1Done?'is-done':!isCancelled&&!isFailed&&ds?.status==='running'?'is-current':''}>
     <span className="cluskit-stage-badge" aria-hidden="true">{discoveryStage1Done?<IconCheckOutlineRegular size={11}/>:'1'}</span>
     <span className="cluskit-stage-title">只读扫描发现</span>
     <span className="cluskit-stage-state">{discoveryStage1Label}</span>
    </li>
    <li className={discoveryStage2Done?'is-done':discoveryStage2Current?'is-current':''}>
     <span className="cluskit-stage-badge" aria-hidden="true">{discoveryStage2Done?<IconCheckOutlineRegular size={11}/>:'2'}</span>
     <span className="cluskit-stage-title">核验与纳管确认</span>
     <span className="cluskit-stage-state">{discoveryStage2Label}</span>
    </li>
   </ol>
   <WorkerExecutorHead b={current} o={o} projection={proj.value}/>
   <WorkerSubagentsList b={current} subagents={proj.value?.subagents}/>
   {foldActionsIntoWorker&&<div className="cluskit-worker-card-actions">{topActions.slice(0,3)}</div>}
  </section>:domain==='discovery'&&<ol className="cluskit-discovery-stages" aria-label="发现与纳管两阶段">
   <li className={discoveryStage1Done?'is-done':!isCancelled&&!isFailed&&ds?.status==='running'?'is-current':''}>
    <span className="cluskit-stage-badge" aria-hidden="true">{discoveryStage1Done?<IconCheckOutlineRegular size={11}/>:'1'}</span>
    <span className="cluskit-stage-title">只读扫描发现</span>
    <span className="cluskit-stage-state">{discoveryStage1Label}</span>
   </li>
   <li className={discoveryStage2Done?'is-done':discoveryStage2Current?'is-current':''}>
    <span className="cluskit-stage-badge" aria-hidden="true">{discoveryStage2Done?<IconCheckOutlineRegular size={11}/>:'2'}</span>
    <span className="cluskit-stage-title">核验与纳管确认</span>
    <span className="cluskit-stage-state">{discoveryStage2Label}</span>
   </li>
  </ol>}
  {topActions.length>0&&!foldActionsIntoWorker&&<div className="cluskit-dock-actions cluskit-dock-inline-actions">{topActions.slice(0,3)}</div>}
  {notice&&<Feedback value={notice}/>}
  <Feedback value={ctl.unknown?'取消回执未确认，正在核对原任务，不会自动重发。':ctl.message}/>
  {ctl.plan&&<Modal open={stopConfirmOpen} tone="warning" title={'取消任务：'+(task?taskName(task):o.task.title)}
   description="取消后无法恢复。已提交的远端作业会继续查询结果，不会中止远端执行或释放资源。" closeLabel="返回" onClose={()=>setStopConfirmOpen(false)}
   footer={<><Button variant="outline" data-modal-autofocus onClick={()=>setStopConfirmOpen(false)}>返回</Button>
    <Button variant="primary" onClick={()=>{setStopConfirmOpen(false);void ctl.stop()}}>确认取消</Button></>}/>}

  {/* ② 执行单元 / DAG 编排（所有领域统一放在 Slot ③ 焦点卡之前，对齐 UI_V2/10） */}
  {!(domain==='discovery'&&isSingleWorkerCard)&&<TaskFlowSection b={current} o={o} projection={proj.value} onRefresh={refresh} actions={foldActionsIntoWorker?topActions.slice(0,3):undefined}/>}

  {/* ③ 状态焦点卡（就地确认 / Watchdog 告警 / 红框诊断 / Worker 提问） */}
  {hasDiagnosticCard&&<section className="cluskit-dock-diagnostic-card" role="alert" data-testid="cluskit-error-diagnostic-card">
   <header>
    <h3>异常诊断与原生退出详情</h3>
    <Tag label={diagnostic?.exitReason??'run_failed'} tone="red"/>
   </header>
   <p className="cluskit-dock-summary"><strong>摘要：</strong>{diagnostic?.summary||failureSummary(readyReport?.summary||reports[0]?.summary||'Worker 异常结束，请查看报错步骤与调用链。')}</p>
   {diagnostic?.likelyCause&&<p className="cluskit-dock-summary"><strong>可能根因：</strong>{diagnostic.likelyCause}</p>}
   {diagnostic&&diagnostic.evidenceItems.length>0&&<ul className="cluskit-dock-diagnostic-list">
    {diagnostic.evidenceItems.map((ev,idx)=><li key={idx}>{ev}</li>)}
   </ul>}
   {diagnostic?.suggestedAction&&<p className="cluskit-dock-summary"><strong>建议下一步：</strong>{diagnostic.suggestedAction}</p>}
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" onClick={copySummary}>复制诊断</Button>
    <Button size="sm" variant="outline" onClick={openTraceDetail}>查看报错步骤 ›</Button>
    <Button size="sm" variant="primary" disabled={current.synchronizing||current.quarantined} onClick={()=>void rerunTask()}>重新执行</Button>
   </div>
  </section>}

  {o.externalJobs&&o.externalJobs.length>0&&<ExternalJobMonitorCard jobs={o.externalJobs} loading={read.loading} onRefresh={refresh}/>}

  {watchdog&&<section className="cluskit-dock-watchdog-card" role="status" data-testid="cluskit-watchdog-alert-card">
   <header>
    <h3>Watchdog 运行态监控告警</h3>
    <Tag label={watchdog.actionTaken==='aborted'?'已中止':'运行中告警'} tone={watchdog.actionTaken==='aborted'?'red':'amber'}/>
   </header>
   <p className="cluskit-dock-summary">{watchdog.verdictReason}</p>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={current.synchronizing} onClick={()=>void ackWatchdog(false)}>{watchdog.actionTaken==='alert_only'?'继续等待观察':'确认已知晓'}</Button>
    {watchdog.actionTaken==='alert_only'&&ctl.plan&&<Button size="sm" variant="primary" disabled={current.synchronizing} onClick={()=>void ackWatchdog(true)}>立即中止并诊断</Button>}
   </div>
  </section>}

  {pending?.kind==='admission'&&<section className="cluskit-dock-focus-card" data-testid="cluskit-admission-focus-card">
   <header>
    <h3>发现设备待确认纳管（第 2 阶段）</h3>
    <Tag label={pending.pendingCount>0?`待纳管 ${pending.pendingCount} 台`:`冲突 ${pending.conflictCount} 台`} tone="amber"/>
   </header>
   <p className="cluskit-dock-summary">已就地复用当前有效扫描批次，无需重复扫描；确认后将设备纳管入库为「待调试」。</p>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={current.synchronizing||current.quarantined} onClick={()=>void admitBatch(pending.batchId,'defer')}>暂缓处理</Button>
    <Button size="sm" variant="outline" onClick={()=>current.open('cluskit-asset-topology')}>逐台核对 ›</Button>
    {pending.pendingCount>0&&<Button size="sm" variant="primary" disabled={current.synchronizing||current.quarantined} onClick={()=>void admitBatch(pending.batchId,'admit_ready')}>确认纳管全部可直接 ({pending.pendingCount})</Button>}
   </div>
  </section>}

  {pending?.kind==='approval'&&<section className="cluskit-dock-focus-card" data-testid="cluskit-approval-focus-card">
   <header>
    <h3>变更操作待批准执行</h3>
    <Tag label={needsReboot?'需重启宿主机':domain==='configuration'?'BMC 仅复位 / 即时':'待审批动作'} tone={needsReboot?'red':'amber'}/>
   </header>
   <p className="cluskit-dock-summary">{pending.summary}</p>
   {needsReboot&&<Checkbox label="我已知晓 BIOS/固件更新需重启宿主机，恢复后自动复检" checked={rebootAck} disabled={current.synchronizing} onChange={setRebootAck}/>}
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={current.synchronizing||current.quarantined} onClick={()=>void approvePending(false)}>拒绝更新</Button>
    <Button size="sm" variant="primary" disabled={current.synchronizing||current.quarantined||(needsReboot&&!rebootAck)} onClick={()=>void approvePending(true)}>批准并执行</Button>
   </div>
  </section>}

  {pending?.kind==='proposal'&&<section className="cluskit-dock-focus-card" data-testid="cluskit-proposal-focus-card">
   <header>
    <h3>跨领域联动任务提案</h3>
    <Tag label="与主对话同步" tone="amber"/>
   </header>
   <p className="cluskit-dock-summary"><strong>{pending.title}</strong>{pending.domains.length>0&&<> <Tag label={pending.domains.join(' · ')} tone="gray"/></>}</p>
   <p className="cluskit-dock-summary">{pending.summary}</p>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={busy||current.synchronizing||current.quarantined} onClick={()=>void decideProposal('cancel')}>暂不采纳</Button>
    <Button size="sm" variant="primary" disabled={busy||current.synchronizing||current.quarantined} onClick={()=>void decideProposal('confirm_proposal')}>确认创建联动流程</Button>
   </div>
  </section>}

  {pending?.kind==='reconcile'&&<section className="cluskit-dock-focus-card">
   <header><h3>远端状态未确认</h3><Tag label="待确认" tone="amber"/></header>
   <p className="cluskit-dock-summary">存在未确认结果的远端作业，请先重新查询远端状态后再继续。</p>
  </section>}

  {o.discoveryDraft?.needsScope&&<Box title="等待补充发现目标范围" aside={<Tag label="待补充" tone="amber"/>}>
   <p className="cluskit-dock-summary">{o.discoveryDraft.summary}</p>
   <div className="cluskit-dock-actions">
    <Button variant="outline" size="sm" onClick={()=>current.open('cluskit-resource-ledger')}>前往资源台账</Button>
    {current.canReference&&<Button variant="primary" size="sm" disabled={current.synchronizing} onClick={current.reference}>补充目标范围</Button>}
   </div>
  </Box>}
  {o.discovery?.state==='blocked'&&<Box title="未匹配到可执行发现计划" aside={<Tag label="受阻" tone="amber"/>}>
   <Info>没有匹配的计划。{o.discovery.reason==='version'?'版本不符，请先核对已保存的计划版本。':o.discovery.reason==='scope'?'目标不符，请列出已审核计划清单中的全部目标，不要增减。':o.discovery.reason==='format'?'请写明计划名称、版本和完整目标。':'请核对名称、版本、已审来源和定时状态。'}定时停用时，请说「第 N 版单次核对资产 目标」。批量仅支持 2 至 10 个 IPv4 地址，用顿号分隔。未发起新发现。</Info>
  </Box>}

  <RuntimeTaskFocus runtime={runtime} compactFocus hideQuestions={pending?.kind==='proposal'}/>

  {/* ④ 领域核心业务区（严格对齐 UI_V2/10 6 段顺序） */}
  {domain==='discovery'&&<>
   {o.discoveryCandidates&&o.discoveryCandidates.length>0
    ?<DiscoveryBody candidates={o.discoveryCandidates} completed={discoveryStage2Done} onOpenNode={ref=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:current.target.sessionId,kind:'cluskit-resource-ledger',objectRef:ref},cancelable:true}))}/>
    :<>
     {!o.discovery&&pending?.kind==='admission'&&<Box title="候选设备核验与纳管摘要" aside={<Tag label={`批次 ${compactRef(pending.batchId)}`} tone="blue"/>}>
      <div className="cluskit-kpi-row">
       <div><span>可直接纳管</span><strong>{pending.pendingCount} 台</strong></div>
       <div><span>身份冲突</span><strong>{pending.conflictCount} 台</strong></div>
       <div><span>待处理合计</span><strong>{pending.pendingCount+pending.conflictCount} 台</strong></div>
      </div>
      <div className="cluskit-dock-actions">
       <Button variant="outline" size="sm" onClick={()=>current.open('cluskit-asset-topology')}>逐台核对与拓扑 ›</Button>
       <Button variant="outline" size="sm" onClick={()=>current.open('cluskit-resource-ledger')}>在统一资源台账查看 ›</Button>
      </div>
     </Box>}
    </>}
   {o.discovery&&o.discovery.state!=='blocked'&&<Box title="发现计划执行摘要">
    <p>{o.discovery.name} · 第 {o.discovery.revision} 版</p>
    {'counts' in o.discovery&&<div className="cluskit-kpi-row">
     <div><span>候选设备</span><strong>{o.discovery.counts.total} 台</strong></div>
     <div><span>已纳管</span><strong>{o.discovery.counts.admitted} 台</strong></div>
     <div><span>暂缓</span><strong>{o.discovery.counts.deferred} 台</strong></div>
    </div>}
    <div className="cluskit-dock-actions">
     <Button variant="outline" size="sm" onClick={()=>current.open('cluskit-asset-topology')}>查看候选与拓扑 ›</Button>
     <Button variant="outline" size="sm" onClick={()=>current.open('cluskit-resource-ledger')}>统一资源台账 ›</Button>
    </div>
   </Box>}
  </>}

  {(domain==='configuration'||(o.asset&&domain!=='incident'&&domain!=='discovery'))&&<>
   {o.configItems&&o.configItems.length>0&&<ConfigBody items={o.configItems}/>}
   <ConfigurationSection b={current} o={o} onRefresh={refresh}/>
  </>}

  {domain==='incident'&&o.incident&&<>
   {o.incidentGraph&&<IncidentCausalGraphBody totalDuration={o.incidentGraph.totalDuration} steps={o.incidentGraph.steps} causalChain={o.incidentGraph.causalChain} locks={o.incidentGraph.locks}/>}
   <Incident key={o.incident.id} b={current} o={o} i={o.incident} refresh={refresh}/>
  </>}

  {(domain==='benchmark'||domain==='delivery'||o.benchmark||o.delivery||o.benchData||o.hasExternalOperations)&&<>
   {o.benchData&&<div className="ck-td-body-stack" data-testid="cluskit-bench-modular-section">
    <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
     <Tag label={o.benchData.hasBaseline?'按基线阈值判定':'无基线标准 · 仅实测'} tone={o.benchData.hasBaseline?'blue':'amber'}/>
     <Tag label={o.benchData.routingTier==='L2'?'L2 Skill 指南':o.benchData.routingTier==='L3'?'L3 AI 方案确认':'L1 MCP 原生'} tone="gray"/>
    </div>
    {o.benchData.mode==='compute'&&<ComputeBenchBody key={o.task.id} {...(o.benchData.hplSingle?{hplSingle:o.benchData.hplSingle}:{})} {...(o.benchData.hplMp?{hplMp:o.benchData.hplMp}:{})} {...(o.benchData.streamCards?{streamCards:o.benchData.streamCards}:{})} {...(o.benchData.streamOps?{streamOps:o.benchData.streamOps}:{})} {...(o.benchData.gemmRows?{gemmRows:o.benchData.gemmRows}:{})} {...(o.benchData.requestedMetrics?{requestedMetrics:o.benchData.requestedMetrics}:{})} {...(o.benchData.rawLogs?{rawLogs:o.benchData.rawLogs}:{})}/>}
    {o.benchData.mode==='rccl'&&<RcclBody key={o.task.id} sweepRows={o.benchData.rcclSweep??[]} scalingRows={o.benchData.rcclScaling??[]} {...(o.benchData.requestedMetrics?{requestedMetrics:o.benchData.requestedMetrics}:{})} {...(o.benchData.rawLogs?{rawLogs:o.benchData.rawLogs}:{})}/>}
    {o.benchData.mode==='network'&&<NetworkBody key={o.task.id} {...(o.benchData.osuPt2Pt?{osuPt2Pt:o.benchData.osuPt2Pt}:{})} {...(o.benchData.osuColl?{osuColl:o.benchData.osuColl}:{})} {...(o.benchData.ibPerf?{ibPerf:o.benchData.ibPerf}:{})} {...(o.benchData.hslMatrices?{hslMatrices:o.benchData.hslMatrices}:{})} {...(o.benchData.hslAnchors?{hslAnchors:o.benchData.hslAnchors}:{})} {...(o.benchData.hslSummary?{hslSummary:o.benchData.hslSummary}:{})} {...(o.benchData.rocmMatrices?{rocmMatrices:o.benchData.rocmMatrices}:{})} {...(o.benchData.requestedMetrics?{requestedMetrics:o.benchData.requestedMetrics}:{})} {...(o.benchData.rawLogs?{rawLogs:o.benchData.rawLogs}:{})}/>}
    {o.benchData.mode==='runc'&&<RuncBody key={o.task.id} {...(o.benchData.deepEpRows?{deepEpRows:o.benchData.deepEpRows}:{})} {...(o.benchData.otherCases?{otherCases:o.benchData.otherCases}:{})} {...(o.benchData.requestedMetrics?{requestedMetrics:o.benchData.requestedMetrics}:{})} {...(o.benchData.rawLogs?{rawLogs:o.benchData.rawLogs}:{})}/>}
   </div>}
   {o.deliveryData&&<DeliveryBody nodes={o.deliveryData.nodes} artifacts={o.deliveryData.artifacts} toolCalls={o.deliveryData.toolCalls}/>}
   {(o.benchmark||o.delivery||(!o.benchData&&(domain==='benchmark'||domain==='delivery'))||o.benchData?.hasBaseline)&&<Coverage b={current} o={o} refresh={refresh}/>}
   {(o.hasExternalOperations||o.benchmark||o.delivery)&&<Jobs b={current} o={o} refresh={refresh}/>}
  </>}

  {domain==='general'&&<>
   {readyReport&&!(runtime.ready&&runtime.view?.task.status==='waiting_user')&&<Box title="执行结论与成果" aside={<Button size="sm" variant="ghost" onClick={copySummary}>复制结论</Button>}>
    <div className="cluskit-dock-summary"><OpsMarkdown text={readyReport.summary}/></div>
    {primaryFile&&b.openFiles&&<div className="cluskit-dock-actions">
     <Button size="sm" variant="outline" onClick={()=>b.openFiles!(primaryFile)}>在原生文件 Tab 查看完整报告 ›</Button>
    </div>}
   </Box>}
   {o.inspection&&<Box title="节点健康检查汇总" aside={<small>{o.inspection.verified} / {o.inspection.total} 台已核实</small>}>
    <p className="cluskit-dock-summary">{o.inspection.summary}</p>
    <ul className="cluskit-dock-rows">{o.inspection.nodes.map(node=><li key={node.ref}>
     <span>{node.label}<small>{node.health==='healthy'?'健康正常':node.health==='unhealthy'?'检查异常':'未返回'}</small></span>
     <Tag label={node.status} tone={node.health==='healthy'?'green':node.health==='unhealthy'?'red':'amber'}/>
    </li>)}</ul>
    {(o.inspection.receiptRef||o.inspection.inputSummary||o.inspection.readOnly!==undefined)&&<OpsDisclosure title="检查回执与调用摘要">
     <Fields rows={[
      ...(o.inspection.readOnly!==undefined?[['权限范围',o.inspection.readOnly?'仅限只读':'含受控动作'] as [string,ReactNode]]:[]),
      ...(o.inspection.inputSummary?[['调用输入摘要',o.inspection.inputSummary] as [string,ReactNode]]:[]),
      ...(o.inspection.receiptRef?[['回执引用',o.inspection.receiptRef] as [string,ReactNode]]:[]),
     ]}/>
    </OpsDisclosure>}
   </Box>}
  </>}

  {/* ⑤ 原始委托（标题栏「重新分派此委托」+ 用户原始提示词 + 实际下发 Worker 提示词，对齐 UI_V2/10） */}
  <RuntimeDelegationCard runtime={runtime} userPrompt={o.userPrompt??o.task.title} {...(o.dispatchedPrompt?{workerPrompt:o.dispatchedPrompt}:{})}/>

  {/* ⑥ 统一折叠区：任务进程 / 调用摘要 / 技术信息与历史审计（单一 ck-td-audit 卡片边框，对齐 UI_V2/10） */}
  <section className="ck-td-card ck-td-audit">
   <RuntimeTaskProgress runtime={runtime} progress={view=>view.task.taskId===o.task.id&&b.visible&&<OpsDisclosure title="任务进程">
    <p className="cluskit-dock-summary">当前任务 · 最近在前</p>
    <TaskProgress b={current} view={view} version={JSON.stringify([o.recoveryGeneration,view.task.revision,view.task.controlRevision,view.task.status,task?.updatedAt])}/>
   </OpsDisclosure>}/>
   {calls.length>0&&<OpsDisclosure title={`执行调用与过程摘要（${calls.length} 次）`} aside={<Tag label={failedCalls.length?`${failedCalls.length} 项异常`:'全部成功'} tone={failedCalls.length?'red':'green'}/>} defaultOpen={false}>
    {failedCalls.map(c=><div key={c.callId} className="cluskit-dock-call-err">
     <div className="cluskit-dock-call-err-head">
      <strong>{c.toolName}</strong>
      <Button size="sm" variant="outline" onClick={()=>{
       window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:current.target.sessionId,kind:'cluskit-trace-detail',taskId:o.task.id,callId:c.callId},cancelable:true}))
      }}>步骤详情 ›</Button>
     </div>
     <small>{c.errorDetail||c.errorCode||'调用返回异常'} · {c.durationMs}ms</small>
    </div>)}
    {okCalls.length>0&&(failedCalls.length>0&&okCalls.length>3?<OpsDisclosure title={`展开其余 ${okCalls.length} 次正常调用`} openTitle={`收起其余 ${okCalls.length} 次正常调用`}>
     <ul className="cluskit-dock-rows">{okCalls.map(c=><li key={c.callId}>
      <span><strong>{c.toolName}</strong><small> · {c.connectionName} · {c.durationMs}ms</small></span>
      <Tag label="成功" tone="green"/>
     </li>)}</ul>
    </OpsDisclosure>:<ul className="cluskit-dock-rows">{okCalls.map(c=><li key={c.callId}>
     <span><strong>{c.toolName}</strong><small> · {c.connectionName} · {c.durationMs}ms</small></span>
     <Tag label="成功" tone="green"/>
    </li>)}</ul>)}
   </OpsDisclosure>}
   <OpsDisclosure title="技术信息与历史审计">
    <Fields rows={[
     ['任务编号',o.task.code??task?.code??compactRef(o.task.id)],
     ...((o.task.code??task?.code)?[['内部短码',compactRef(o.task.id)] as [string,ReactNode]]:[]),
     ['业务领域',domainZh(domain)],
     ['控制版本',`第 ${o.task.controlRevision} 版 · 契约第 ${o.task.revision} 版`],
     ...(o.execution?[['触发来源',o.execution.triggerLabel] as [string,ReactNode],['执行依据',o.execution.basisLabel] as [string,ReactNode]]:[]),
     ...(proj.value?.executionSessionId?[['执行通道',compactRef(proj.value.executionSessionId)] as [string,ReactNode]]:[]),
    ]}/>
    {reports.length>1&&<OpsDisclosure title={`历史运行报告（${reports.length-1} 条）`}>
     {reports.slice(1).map(r=><div key={r.resultId} className="cluskit-dock-info">
      <strong>{r.kind}</strong> · {time(r.storedAt)}：<OpsMarkdown text={r.summary}/>
     </div>)}
    </OpsDisclosure>}
    {(publications.length>0||allReceipts.length>0)&&<OpsDisclosure title={`回执与产出文件（${allReceipts.length} 条）`}>
     <ReceiptItems b={current} read={receipts} rows={allReceipts} version={receiptVersion} emptyText="暂无产出或回执。" showWorkspaceFallback={false}/>
    </OpsDisclosure>}
     {b.locateActivity&&<div className="cluskit-dock-actions">
      <Button size="sm" variant="ghost" onClick={b.locateActivity}>在全局轨迹中查看全部 ›</Button>
     </div>}
    </OpsDisclosure>
  </section>
 </div>
}

export function DockGeneralTaskPage({b}:{b:DockBase;overview?:DockOverview;onRefresh?:()=>void}){
 return <DockMatterPage b={b}/>
}
