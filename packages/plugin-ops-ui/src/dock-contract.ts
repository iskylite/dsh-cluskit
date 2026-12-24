import type {DockDiscovery,TaskDisplayState} from '@cluskit/plugin-ops-store'
export type {DockDiscovery,DockDiscoveryCounts} from '@cluskit/plugin-ops-store'
export interface DockTarget {sessionId:string;taskId:string}
export interface DockPollInput extends DockTarget {operationId:string;sinceSeq?:number}
export interface DockOperation {
 id:string;kind:string;providerId:string;requestKey:string;remoteJobId:string|null
 phase:'quick'|'regular'|'heavy'
 state:'prepared'|'dispatched'|'accepted'|'queued'|'remote_running'|'completed'|'failed'|'cancelled'|'unknown'
 control:'available'|'unreachable'|'unverified'
 lastControlAt:number|null;lastSuccessfulControlAt:number|null;firstControlFailureAt:number|null
 lastProgressAt:number|null;waitClosed:boolean;reason:string|null;generation:number
}
export interface DockLog {seq:number;time:number;kind:string;text:string}
export interface DockPoll {operation:DockOperation;logs:DockLog[];nextSeq:number;hasMore:boolean}
export type AssetState='pending_admission'|'pending_review'|'pending_identity'|'pending_debug'|'debugging'|'pending_delivery'|'in_service'|'maintenance'|'retired'
export interface DockAsset {ref:string;name:string;state:AssetState;kind:string}
export interface DockTask {
 id:string;code?:string;title:string;kind:string;status:string;reason:string;accepted:boolean
 revision:number;controlRevision:number;controlIntent:string;scope:string
 /** Recorded task creation time; absent only for callers that omit the projection. */
 createdAt?:number
}
export interface DockStep {
 id:string;name:string;status:string;mandatory:boolean;revision:number;operationId:string|null
 args:Record<string,unknown>;benchmark:string|null
}
export interface DockBenchmark {runId:string;targetRef:string;profileId:string;profileVersion:number;revision:number;dispatchPaused:boolean;steps:DockStep[]}
export interface DockIncident {
 id:string;targetRef:string;stage:number;status:string;revision:number
 steps:{number:number;status:string;note:string|null}[]
}
// A delivery receipt is not a fresh observation of scheduler or business health.
export function deliveryServiceLabel(stage:string){
 if(stage==='activated')return '有历史上线回执，当前服务状态需重新核实'
 if(stage==='review_required')return '台账需重新复核，当前服务状态未知'
 if(stage==='accepted')return '台账已验收，实际服务准入需另行核实'
 return '尚未完成台账验收，当前服务状态未知'
}
export interface DockDelivery {id:string;podRef?:string;targetRef?:string;scopeKind?:'node'|'pod';stage:string;revision:number;acceptedAt:number|null;activatedAt:number|null}
/** Where this task came from and which recorded basis it runs on. Read-only projection. */
export interface DockExecution {
 trigger:'user'|'schedule'|'external'|'unknown'
 triggerLabel:string
 basisLabel:string
 scopeLabel:string
}
/** One recorded independent NHC result for the task's own target. Never a guess. */
export interface DockInspectionNode {ref:string;label:string;health:'healthy'|'unhealthy'|'unknown';status:string}
export interface DockInspection {
 checkedAt:number
 verified:number;total:number
 summary:string
 /** Remote task id when recorded, else the local evidence call id. */
 receiptRef:string|null
 readOnly:boolean
 inputSummary:string
 nodes:DockInspectionNode[]
}
export interface DockDiscoveryDraft {needsScope:boolean;targets:string[];summary:string}
export interface DockDiscoveryCandidate {
 id:string;name:string;ip:string;sn?:string;mac?:string;bmcIp?:string;pod?:string
 status:'ready'|'manual'|'conflict'|'existing'
}
export interface DockConfigItem {
 id:string;node:string;item:string;channel:'inband'|'outband';group:'bios'|'bmc'|'driver'|'os'|'network'|'other'
 actual:string;target:string;status:'match'|'drift'|'error';resetAction?:'bmc_reset'|'host_reboot'|'none'
 itemKind?:'param'|'firmware'|'driver'|'package';packagePath?:string;bmcVerified?:boolean
}
export interface DockRawLogSource {id:string;label:string;content:string;path?:string}
export const STREAM_OPERATORS=['Copy','Scale','Mul','Add','Triad','Dot','Read','Write','Fill','Nstream'] as const
export type StreamOperatorName=(typeof STREAM_OPERATORS)[number]
export interface DockStreamCardRow {
 node:string
 device:string
 step?:number
 rmaxGBs:number
 rmaxOp?:StreamOperatorName
 operators?:Partial<Record<StreamOperatorName,number>>
 rpeakGBs?:number
 efficiencyPct?:number
 passed:boolean
 message?:string
}
export interface DockBenchProjection {
 mode:'compute'|'rccl'|'network'|'runc'
 hasBaseline:boolean
 routingTier?:'L1'|'L2'|'L3'
 requestedMetrics?:string[]
 hplSingle?:{finalGflops:number;unit:string;cardArg?:string;rounds:Array<{round:number;node:string;gflops:number;residualText:string;passed:boolean}>}
 hplMp?:{groupLabel:string;progress:Array<{fractionPct:number;gflops:number}>;streamStatus?:string;finalGflops?:number}
 streamCards?:DockStreamCardRow[]
 streamOps?:Array<{operator:'Copy'|'Scale'|'Add'|'Triad'|'Fill';bwGBs:number;baseline?:number;passed:boolean}>
 gemmRows?:Array<{precision:'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8';tflops:number;baseline?:number;passed:boolean}>
 rcclSweep?:Array<{size:string;algBw:number;busBw:number;timeUs?:number;baselineBusBw?:number}>
 rcclScaling?:Array<{scale:string;nodes:number;cards:number;op:string;peakBusBw:number;p50BusBw?:number;p95BusBw?:number;status:'ok'|'warn'|'fail'}>
 osuPt2Pt?:Array<{test:string;size:string;latencyUs?:number;bwMBs?:number}>
 osuColl?:Array<{test:string;size:string;latencyUs?:number;bwMBs?:number}>
 ibPerf?:Array<{tool:string;pair:string;bwGb:number;msgRate?:number;status:'ok'|'warn'}>
 hslMatrices?:Array<{id:string;label:string;headers:string[];values:number[][];unit:string;direction?:'bi'|'fwd'|'rev'}>
 hslAnchors?:string[]
 hslSummary?:{d2rd?:number;rd2d?:number;h2rd?:number;rd2h?:number;unit?:string}
 rocmMatrices?:Array<{id:string;label:string;headers:string[];values:number[][];unit:string;direction?:'bi'|'fwd'|'rev'}>
 deepEpRows?:Array<{mode:'ALL'|'HT'|'LL';nodes:number;dispatchGBs:number;combineGBs:number;latencyUs?:number;status:'ok'|'warn'|'fail'}>
 otherCases?:Array<{id:string;category:'inference'|'pd'|'train'|'smoke_rdma';name:string;metric:string;value:string;status:'ok'|'warn'|'fail'}>
 rawLogs?:DockRawLogSource[]
}
export interface DockIncidentGraph {
 totalDuration:string
 steps:Array<{step:string;label:string;duration:string;status:'done'|'active'|'pending'|'failed'}>
 causalChain:Array<{id:string;label:string;kind:'symptom'|'intermediate'|'root';detail?:string;evidenceLabel?:string}>
 locks:Array<{id:string;target:string;holder:string;expiresAt?:string;active:boolean}>
}
export interface DockDeliveryProjection {
 nodes:Array<{id:string;node:string;pod:string;status:'passed'|'pending'|'blocked';configCoverage:string;benchCoverage:string}>
 artifacts:Array<{id:string;name:string;path:string;size?:string}>
 toolCalls:Array<{id:string;tool:string;target:string;status:'ok'|'error';duration:string}>
}
export interface ExternalJobSnapshot {
 waitId:string
 sourceKind:'discovery_lease'|'ops_operation'|'mcp_job'
 remoteJobId:string|null
 providerName:string
 state:'running'|'completed'|'failed'|'unknown'
 reason:string|null
 startedAt:number
 updatedAt:number
 pollCount?:number
 progress?:{done:number;total:number;succeeded?:number;failed?:number}
 recentLines:Array<{at:number;level:'ok'|'info'|'warn'|'error';text:string}>
}
export interface DockOverview {discoveryDraft?:DockDiscoveryDraft;userPrompt?:string;dispatchedPrompt?:string;discoveryCandidates?:DockDiscoveryCandidate[];configItems?:DockConfigItem[];benchData?:DockBenchProjection;incidentGraph?:DockIncidentGraph;deliveryData?:DockDeliveryProjection;externalJobs?:ExternalJobSnapshot[];task:DockTask;displayState?:TaskDisplayState;execution?:DockExecution;inspection?:DockInspection;discovery?:DockDiscovery;asset?:DockAsset;incident?:DockIncident;benchmark?:DockBenchmark;delivery?:DockDelivery;hasExternalOperations?:boolean;recoveryGeneration:number}
export type ReceiptPreviewRef={acceptanceId:string;bindingRevision:number;generation:number;sha256:string}&(
 {kind:'artifact';publicationId:string;artifactId:string}|{kind:'report';reportId:string;runId:string})
export interface DockReceipt {reconcileRef?:import('@cluskit/plugin-rsi-eval').PublicationCheck;previewRef?:ReceiptPreviewRef;id:string;kind:'external_review'|'effect'|'acceptance'|'publication'|'measurement'|'physical_hold';label:string;status:string;at:number;sha256?:string;path?:string;objectRef?:string;operationId?:string}
export interface DockReceipts {receipts:DockReceipt[];assets:DockAsset[]}
export interface DockRevision {runId:string|null;steps:DockStep[];revision:number|null;controlRevision:number;dispatchPaused:boolean;generation:number}
interface DockAffectedCells {total:number;passed:number;cells:{stepName:string;targetRef:string}[]}
export interface DockCoverage {
 /** Historical scope only. Never reuse as a retest draft or an authority. */
 podImpact?:{required:DockAffectedCells;planned:DockAffectedCells;executable:false}
 /** Only a draft seed. Neither approval nor permission to dispatch. */
 retestPreview?:{sessionId:string;expectedBindingRevision:number;targetRef:string;profileId:string;version:number;
  retest:{taskId:string;expectedGeneration:number;basisDigest:string}}
 coverage:null|{version:2;required:DockDenominator;planned:DockDenominator;current_applicability:string;basisDigest:string;validUntil:number|null;ready:boolean}
}
export interface DockDenominator {state:'available'|'unavailable';total:number|null;passed:number;cells:DockCoverageCell[]}
export interface DockCoverageCell {stepName:string;targetRef:string;scopeKind:'node'|'group'|null;status:string;reason:string;passed:boolean;validUntil:number|null;
 historical_observation:null|{resultId:string;operationId:string;remoteJobId:string;providerId:string;evidenceUri:string;originalSha256:string|null;nativeResultId:string;observedAt:number;metrics:Record<string,{value:number;unit:string}>}}
export interface DockOriginal {
 resultId:string;operationId:string;providerId:string;remoteJobId:string;nativeResultId:string;evidenceUri:string
 sha256:string;size:number;mimeType:'text/plain; charset=utf-8';text:string
}
export interface DockTopology {
 topologyRevision:number
 recoveryGeneration?:number
 summary:{total_assets:number;total_nodes:number;topology_unknown_nodes:number;unknown_health_nodes:number;states:Record<string,number>;kinds:Record<string,number>;health_percent:number|null}
 items:{objectRef:string;displayName:string;kind:string;lifecycleState:string;health:string;healthSampledAt:number|null;revision:number;topology_unknown:boolean}[]
 nextCursor:string|null
 activeHolds:{holdId:string;objectRef:string;holderKind:string;holderRef:string;acquiredAt:number}[]
 links:{relationId:string;category:string;type:string;parentRef:string;childRef:string;revision:number}[]
 anomalies:{code:string;objectRef:string}[]
 health_basis:'latest_recorded_observation'
}
