import {createHash, randomUUID} from 'node:crypto'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import {assertNoPhysicalHolds, physicalLeaves} from './topology.ts'

type Store = Pick<OpsStore, 'readTx'|'writeTx'>
type Sql = Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export const lifecycleStates = ['pending_admission','pending_review','pending_debug','debugging','pending_delivery','in_service','maintenance','retired'] as const
export type LifecycleState = (typeof lifecycleStates)[number]
export interface Change {objectRef:string; targetState:LifecycleState; reason:string; requestKey:string; expectedRevision:number; expectedGeneration:number; expectedTopologyRevision?:number; evidenceRef?:string}
export interface Disposition {objectRef:string; kind:'retirement'|'retake'; note:string; requestKey:string; expectedRevision:number; expectedGeneration:number}
interface Changed {objectRef:string; fromState:string; toState:LifecycleState; revision:number}
interface Receipt {receiptId:string;objectRef:string;revision:number;changed:Changed[]; recordedAt:number}
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function fail(code:string):never {throw new Error(code)}
function text(v:unknown,max:number) {if(typeof v!=='string'||!v.trim()||v.trim()!==v||v.length>max||/[\x00-\x1f\x7f]/u.test(v))fail('invalid_lifecycle_request');return v}
function positive(v:unknown) {if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1)fail('invalid_lifecycle_revision');return v}
function state(v:unknown):LifecycleState {if(!lifecycleStates.includes(v as LifecycleState))fail('unknown_lifecycle_state');return v as LifecycleState}
function runtime(d:Sql,generation:number){const r=d.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!;if(r.recovery_quarantine===1)fail('recovery_quarantine');if(r.recovery_generation!==generation)fail('stale_recovery_generation');return r}
function row(d:Sql,ref:string){return d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref)??fail('unknown_asset')}
const edges:Readonly<Record<LifecycleState,readonly LifecycleState[]>>={
  // Discovery admission is only possible through a reviewed identity candidate.
  pending_admission:[],pending_review:['pending_debug'],pending_debug:['debugging','pending_review'],
  debugging:['pending_review'],pending_delivery:[],
  in_service:['maintenance','retired'],maintenance:['pending_review'],retired:['pending_review']
}
/** Owner backend only. Never called as an MCP tool or as a model-selected action. */
export class Lifecycle {
 constructor(private readonly store:Store,private readonly now:()=>number=Date.now){}
 recordDisposition(q:Disposition) {
  const ref=text(q.objectRef,250),action=q.kind,key=text(q.requestKey,250),note=text(q.note,2048),revision=positive(q.expectedRevision),gen=positive(q.expectedGeneration)
  if(!['retirement','retake'].includes(action))fail('invalid_disposition')
  const evidenceId='disposition:'+hash(key),digest=hash([ref,action,note,key,revision,gen])
  return this.store.writeTx(d=>{
   runtime(d,gen)
   const old=d.prepare('SELECT * FROM asset_disposition_evidence WHERE evidence_id=?').get(evidenceId)
   if(old){
    if(hash([old.object_ref,old.kind,old.note,key,old.asset_revision,old.generation])!==digest)fail('request_key_conflict')
    return {evidenceId}
   }
   const asset=row(d,ref)
   if(asset.revision!==revision)fail('stale_asset_revision')
   if(!['node','switch'].includes(String(asset.kind))||asset.lifecycle_state!==(action==='retirement'?'in_service':'retired'))fail('invalid_disposition')
   d.prepare('INSERT INTO asset_disposition_evidence(evidence_id,object_ref,generation,asset_revision,kind,note,recorded_at) VALUES(?,?,?,?,?,?,?)').run(evidenceId,ref,gen,revision,action,note,this.now())
   return {evidenceId}
  })
 }
 apply(q:Change):Receipt {
  const ref=text(q.objectRef,250),target=state(q.targetState),reason=text(q.reason,2048),key=text(q.requestKey,250),rev=positive(q.expectedRevision),gen=positive(q.expectedGeneration)
  const topology=q.expectedTopologyRevision===undefined?null:positive(q.expectedTopologyRevision),evidence=q.evidenceRef===undefined?null:text(q.evidenceRef,250)
  const digest=hash([ref,target,reason,key,rev,gen,topology,evidence])
  return this.store.writeTx(d=>{
   const r=runtime(d,gen)
   const old=d.prepare('SELECT request_digest,result_json FROM asset_lifecycle_receipts WHERE request_key=?').get(key)
   if(old){if(old.request_digest!==digest||typeof old.result_json!=='string')fail('request_key_conflict');return JSON.parse(old.result_json) as Receipt}
   const asset=row(d,ref),from=state(asset.lifecycle_state)
   if(asset.revision!==rev)fail('stale_asset_revision')
   if(target==='pending_delivery'||target==='in_service')fail('delivery_evidence_workflow_required')
   if(!edges[from].includes(target))fail('lifecycle_transition_denied')
   const now=this.now(),group=asset.kind==='pod'||asset.kind==='cluster'
   if(!group&&asset.kind!=='node'&&asset.kind!=='switch')fail('ineligible_lifecycle_target')
   if(topology!==null&&r.topology_revision!==topology||group&&topology===null)fail('stale_topology_revision')
   if(group&&!['pending_debug','debugging','pending_review'].includes(target))fail('group_action_not_supported')
   if(target==='debugging'||target==='retired'||from==='retired')assertNoPhysicalHolds(d,ref)
   if(target==='retired'||from==='retired'){
    const valid=d.prepare('SELECT 1 ok FROM asset_disposition_evidence WHERE evidence_id=? AND object_ref=? AND kind=? AND generation=? AND asset_revision=?').get(evidence,ref,target==='retired'?'retirement':'retake',gen,rev)
    if(!valid)fail('disposition_evidence_required')
   }
   if(target==='maintenance'){
    const fact=d.prepare("SELECT 1 ok FROM incidents WHERE incident_id=? AND target_ref=? AND status!='closed'").get(evidence,ref)
    if(!fact)fail('active_incident_evidence_required')
   }
   if(from==='maintenance'&&!d.prepare("SELECT 1 FROM nhc_evidences WHERE target_ref=? AND evidence_id=? AND health='healthy' AND checked_at<=? AND checked_at>=? AND expires_at>? AND length(evidence_sha256)=64 AND length(evidence_call_id)>0").get(ref,evidence,now,asset.updated_at!,now))fail('independent_recheck_required')
   const ids=group?[ref,...physicalLeaves(d,ref).filter(l=>l!==ref)]:[ref]
   if(group&&ids.length===1)fail('topology_unknown')
   const changed:Changed[]=ids.map(id=>{const member=row(d,id);if(member.lifecycle_state!==from)fail('group_member_state_mismatch');return {objectRef:id,fromState:from,toState:target,revision:Number(member.revision)+1}})
   const receipt:Receipt={receiptId:randomUUID(),objectRef:ref,revision:rev+1,changed,recordedAt:now}
   for(const member of changed){
    if(d.prepare('UPDATE ops_assets SET lifecycle_state=?,revision=?,updated_at=? WHERE object_ref=? AND revision=? AND lifecycle_state=?').run(target,member.revision,now,member.objectRef,member.revision-1,from).changes!==1)fail('stale_asset_revision')
    d.prepare('INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) SELECT ?,object_ref,lifecycle_state,health_state,?,? FROM ops_assets WHERE object_ref=?').run(randomUUID(),now,now,member.objectRef)
   }
   d.prepare('INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at,request_digest,result_json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(receipt.receiptId,ref,from,target,reason,key,evidence,now,digest,JSON.stringify(receipt))
   return receipt
  })
 }
}
