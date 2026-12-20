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
export interface DockOverview {onceResult?:import('./dock-discovery.ts').OnceResult;discoveryDraft?:DockDiscoveryDraft;dispatchedPrompt?:string;discoveryCandidates?:DockDiscoveryCandidate[];task:DockTask;displayState?:TaskDisplayState;execution?:DockExecution;inspection?:DockInspection;discovery?:DockDiscovery;asset?:DockAsset;incident?:DockIncident;benchmark?:DockBenchmark;delivery?:DockDelivery;hasExternalOperations?:boolean;recoveryGeneration:number}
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
