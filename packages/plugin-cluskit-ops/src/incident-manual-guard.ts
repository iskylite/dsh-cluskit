import {assertNoPhysicalHolds,boundNhcSourceIn,incidentRecheckFenceIn,nhcAddress,nhcInbandScope,repairObservationPinIn} from '@cluskit/plugin-cluster-ledger'
import {assertAssistantDisplayIn,assertTaskAssistantIn} from '@cluskit/plugin-ops-store'
import {servingDigest,type ServingTx as Tx} from './serving-contract.ts'

type RecordRow=ReturnType<ReturnType<Tx['prepare']>['get']>

// A permit is never deserialized from an owner or Worker. The daemon derives
// this pair from an existing immutable report and its original work order.
export interface RepairPermit {waitId:string;reportKey:string}
export const checkKey=(key:string)=>'repair-check:'+key
export const replaceKey=(key:string)=>'repair-replace:'+key
export type ManualRepairScope={
 sessionId:string;expectedBindingRevision:number;incidentId:string;expectedRevision:number;expectedGeneration:number;
 profileId:string;ticketRef:string
}
export type RepairBasis=ManualRepairScope & {
 taskId:string;targetRef:string;physicalKey:string;assistantId:string;fence:string;
 originalOperationId:string|null;hypothesisId:string;proposalDigest:string;assetRevision:number;
 identity:string;address:string;readDigest:string;scopeDigest:string;nhcDigest:string
}
export function assertRepairBasisIn(d:Tx,b:RepairBasis){
 const binding=assertAssistantDisplayIn(d,b.sessionId)
 assertTaskAssistantIn(d,b.sessionId,b.taskId)
 if(binding.revision!==b.expectedBindingRevision||binding.assistantId!==b.assistantId||
   incidentRecheckFenceIn(d,b.incidentId)!==b.fence||servingDigest(boundNhcSourceIn(d)??null)!==b.nhcDigest||
   !d.prepare(`SELECT 1 FROM incidents i JOIN incident_qualification q USING(incident_id)
    JOIN ops_assets a ON i.target_ref=a.object_ref
    WHERE i.incident_id=? AND i.task_id=? AND i.target_ref=? AND i.status<>'closed' AND i.current_step IN (3,4)
      AND q.original_operation_id IS ? AND q.confirmed_hypothesis_id=? AND a.physical_key=? AND a.lifecycle_state='maintenance'`)
    .get(b.incidentId,b.taskId,b.targetRef,b.originalOperationId,b.hypothesisId,b.physicalKey))
   throw Error('incident_repair_binding_changed')
}
export function openRepairIn(d:Tx,incidentId:string):RecordRow{
 return d.prepare(`SELECT r.*,w.wait_id,w.hold_id,h.released_at FROM incident_repair_requests r
   LEFT JOIN incident_repair_samples s USING(request_key)
   LEFT JOIN incident_manual_waits w USING(request_key)
   LEFT JOIN physical_holds h USING(hold_id) LEFT JOIN incident_repair_releases z USING(wait_id)
   WHERE r.incident_id=? AND (s.request_key IS NULL OR s.outcome='unknown' OR (s.outcome='drained' AND z.wait_id IS NULL))
   ORDER BY r.rowid DESC LIMIT 1`).get(incidentId)
}
export function repairReportIn(d:Tx,waitId:string):RecordRow{
 return d.prepare('SELECT * FROM incident_repair_reports WHERE wait_id=? ORDER BY rowid DESC LIMIT 1').get(waitId)
}
// Match the very row that nhcInbandScope would use. Filtering by receipt
// time before LIMIT could silently fall back to an older, admissible row.
// A fast device clock cannot postdate a locally received pre-repair sample.
function freshRepairObservationIn(d:Tx,target:string,after:number,checkedBy:number){
 const row=d.prepare(`SELECT observation_id,received_at,CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.address') END AS address
   FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' AND sampled_at>? AND sampled_at<=?
   ORDER BY sampled_at DESC,observation_id LIMIT 1`).get(target,after,checkedBy)
 return typeof row?.received_at==='number'&&row.received_at>after&&row.received_at<=checkedBy?
   {observationId:String(row.observation_id),address:nhcAddress(row.address)}:null
}
export function freshRepairAddressIn(d:Tx,target:string,after:number,checkedBy:number){
 return freshRepairObservationIn(d,target,after,checkedBy)?.address??null
}
export function repairIdentityIn(d:Tx,b:RepairBasis,after:number,now:number){
 const scope=nhcInbandScope(d,b.targetRef,now),sample=freshRepairObservationIn(d,b.targetRef,after,now)
 const t=scope.targets[0]
 if(scope.targets.length!==1||scope.uncovered.length||!t||t.node!==b.targetRef||t.key!==b.physicalKey||
   t.identity!==b.identity||t.addr!==b.address||sample?.address!==t.addr)
    throw Error('incident_repair_rediscovery_required')
 try{
  return repairObservationPinIn(d,{objectRef:b.targetRef,physicalKey:b.physicalKey,address:b.address,
   observationId:sample.observationId,generation:b.expectedGeneration,after,checkedBy:now})
 }catch(e){
  if(e instanceof Error&&e.message==='native_receipt_changed')throw Error('incident_repair_rediscovery_required')
  throw e
 }
}
// Existing, non-ticket maintenance must keep its unconditional no-hold gate.
// A domain wait can only see its own exactly bound reservation, never another
// holder (including a parent POD or component) even during independent NHC.
export function assertRepairAccessIn(d:Tx,incidentId:string,target:string,permit:RepairPermit|undefined,action:'replace'|'check',requestKey:string,now:number,expected?:ReturnType<typeof repairIdentityIn>){
 const r=openRepairIn(d,incidentId)
 if(!r&&!permit){
   if(/^repair-(check|replace):/.test(requestKey))throw Error('incident_repair_reserved_key')
   assertNoPhysicalHolds(d,target);return
 }
 if(!permit||!r||permit.waitId!==r.wait_id||r.target_ref!==target||r.released_at!==null)throw Error('incident_repair_wait_pending')
 const p=repairReportIn(d,permit.waitId)
 if(!p||p.report_key!==permit.reportKey||requestKey!==(action==='replace'?replaceKey:checkKey)(permit.reportKey))throw Error('incident_repair_report_required')
 const b=JSON.parse(String(r.plan_json)) as RepairBasis
 assertRepairBasisIn(d,b)
 const h=d.prepare(`SELECT 1 FROM physical_holds WHERE hold_id=? AND generation=? AND holder_kind='maintenance'
    AND holder_ref=? AND object_ref=? AND physical_key=? AND released_at IS NULL`).get(r.hold_id!,b.expectedGeneration,permit.waitId,target,b.physicalKey)
 if(!h)throw Error('incident_repair_hold_changed')
 try{assertNoPhysicalHolds(d,target)}
 catch(e){
  const x=e as {code?:string;conflicts?:{holdId:string}[]}
  if(x.code!=='hold_conflict'||x.conflicts?.length!==1||x.conflicts[0]?.holdId!==r.hold_id)throw e
 }
 const installed=d.prepare('SELECT replaced_at FROM incident_qualification WHERE incident_id=?').get(incidentId)
 if(action==='replace'){
   if(p.replaced!==1)throw Error('incident_repair_replacement_unreported')
 }else{
   if(p.replaced===1&&!d.prepare(`SELECT 1 FROM incident_commands WHERE incident_id=? AND request_key=?
    AND action='replace' AND generation=? AND revision=?`).get(incidentId,replaceKey(permit.reportKey),b.expectedGeneration,Number(p.incident_revision)+1))
    throw Error('incident_repair_replacement_pending')
   const pin=repairIdentityIn(d,b,Math.max(Number(p.reported_at),Number(installed?.replaced_at??0)),now)
   // A concurrent refresh can keep the same address and identity. The
   // in-flight check must not release a hold against a different original.
   if(expected!==undefined&&servingDigest(pin)!==servingDigest(expected))throw Error('incident_repair_rediscovery_required')
   return pin
 }
}
export function releaseRepairIn(d:Tx,permit:RepairPermit,attemptId:string,now:number){
 d.prepare('INSERT INTO incident_repair_releases VALUES(?,?,?,?)').run(permit.waitId,permit.reportKey,attemptId,now)
 const r=d.prepare(`UPDATE physical_holds SET released_at=? WHERE hold_id=(SELECT hold_id FROM incident_manual_waits WHERE wait_id=?)
   AND holder_ref=? AND holder_kind='maintenance' AND released_at IS NULL`).run(now,permit.waitId,permit.waitId)
 if(r.changes!==1)throw Error('incident_repair_hold_changed')
}
