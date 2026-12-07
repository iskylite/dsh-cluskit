import {createHash,randomUUID} from 'node:crypto'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import {assertNoPhysicalHolds,physicalLeaves} from '@clusclaw/plugin-cluster-ledger'
import {coverageReport} from './coverage.ts'
import {checkGeneration,verifyNhcEvidence,type NhcService,type NhcResult} from './nhc.ts'
type Store=Pick<OpsStore,'writeTx'|'readTx'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
export interface PodDeliveryRequest{podRef:string;taskId:string;revision:number;requestKey:string;expectedGeneration?:number}
export interface PodDeliveryReceipt{deliveryId:string;podRef:string;taskId:string;stage:'accepted'|'activated'|'review_required';revision:number;acceptanceId:string;validUntil:number;nhc?:NhcResult;reason?:string}
const fail=(code:string):never=>{throw Error(code)}
const id=(v:unknown)=>typeof v==='string'&&/^[\w.:/@+-]{1,250}$/u.test(v)
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function check(q:PodDeliveryRequest,kind:'accept'|'activate'){
 if(!q||!id(q.podRef)||!id(q.taskId)||!id(q.requestKey)||!Number.isSafeInteger(q.revision)||q.revision<0||
  q.expectedGeneration!==undefined&&(!Number.isSafeInteger(q.expectedGeneration)||q.expectedGeneration<1))return fail('invalid_delivery_request')
 return digest([kind,q.podRef,q.taskId,q.revision,q.expectedGeneration??null])
}
function receipt(d:Tx,key:string,hash:string):PodDeliveryReceipt|null{
 const v=d.prepare('SELECT * FROM pod_delivery_actions WHERE request_key=?').get(key)
 if(!v)return null
 if(v.action_digest!==hash)fail('delivery_request_key_conflict')
 return JSON.parse(String(v.receipt_json)) as PodDeliveryReceipt
}
function snapshot(d:Tx,pod:string){
 const root=d.prepare("SELECT object_ref FROM ops_assets WHERE object_ref=? AND kind='pod'").get(pod)??fail('unknown_delivery_pod')
 const leaves=physicalLeaves(d,pod)
 const descendants=d.prepare(`WITH RECURSIVE descendants(ref) AS (SELECT ? UNION
  SELECT e.child_ref FROM asset_topology_relations e JOIN descendants p ON e.parent_ref=p.ref WHERE e.relation_category='membership')
  SELECT a.object_ref,a.kind,a.physical_key,a.lifecycle_state FROM descendants x JOIN ops_assets a ON a.object_ref=x.ref ORDER BY a.object_ref`).all(root.object_ref!)
 if(!leaves.length||!descendants.some(r=>r.kind==='node')||descendants.some(a=>a.object_ref!==pod&&(!a.physical_key||a.lifecycle_state==='retired')))fail('delivery_physical_identity_required')
 const set=new Set(descendants.map(r=>String(r.object_ref)))
 const topology=d.prepare("SELECT relation_id,relation_type,parent_ref,child_ref,metadata_json,revision FROM asset_topology_relations WHERE relation_category='membership' ORDER BY relation_id").all()
  .filter(e=>set.has(String(e.child_ref))||set.has(String(e.parent_ref)))
 const drift=d.prepare("SELECT event_id,object_ref,cause,observed_at,created_at FROM asset_drift_events ORDER BY event_id").all().filter(e=>set.has(String(e.object_ref)))
 const invalidations=d.prepare('SELECT * FROM pod_delivery_invalidations ORDER BY invalidation_id').all().filter(e=>set.has(String(e.target_ref)))
 const samePhysical=descendants.map(({object_ref,kind,physical_key})=>({object_ref,kind,physical_key}))
 return {memberRefs:leaves,descendants:samePhysical,digest:digest({samePhysical,topology,drift,invalidations})}
}
function readyForPod(target:ReturnType<typeof snapshot>,report:ReturnType<typeof coverageReport>){
 if(!report.ready)return false
 const observed=new Set(report.required.cells.flatMap(p=>p.historical_observation?.binding.memberRefs??[]))
 const exact=target.descendants.filter(a=>a.kind==='node').map(a=>String(a.object_ref))
 return observed.size===exact.length&&exact.every(ref=>observed.has(ref))
}
/** Called by deterministic maintenance/config acceptance paths; a later accept must use fresh evidence. */
export function markPodAcceptanceStale(d:Tx,targetRef:string,now:number,cause:'hardware_changed'|'topology_changed'|'configuration_changed'='hardware_changed'){
 d.prepare('INSERT INTO pod_delivery_invalidations VALUES(?,?,?,?)').run(randomUUID(),targetRef,cause,now)
 return d.prepare(`WITH RECURSIVE parents(ref) AS (SELECT ? UNION SELECT e.parent_ref FROM asset_topology_relations e
  JOIN parents p ON p.ref=e.child_ref WHERE e.relation_category='membership')
 UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE stage IN ('accepted','activated') AND pod_ref IN (SELECT ref FROM parents)`).run(targetRef).changes
}
function setLifecycle(d:Tx,pod:string,leaves:string[],stage:'pending_delivery'|'in_service',id:string,key:string,now:number){
 const rows=[pod,...leaves].map(ref=>d.prepare('SELECT object_ref,lifecycle_state,revision,health_state FROM ops_assets WHERE object_ref=?').get(ref)??fail('delivery_member_changed'))
 const expected=stage==='in_service'?['pending_delivery']:['debugging','pending_delivery']
 if(rows.some(r=>!expected.includes(String(r.lifecycle_state))))fail('delivery_member_state_mismatch')
 const changes=rows.filter(r=>r.lifecycle_state!==stage).map(r=>{
  const {object_ref,lifecycle_state,revision,health_state}=r
  if(d.prepare('UPDATE ops_assets SET lifecycle_state=?,revision=revision+1,updated_at=? WHERE object_ref=? AND revision=? AND lifecycle_state=?')
      .run(stage,now,object_ref!,revision!,lifecycle_state!).changes!==1)fail('delivery_member_changed')
  d.prepare('INSERT INTO asset_transitions VALUES(?,?,?,?,?,?)').run(randomUUID(),object_ref!,stage,health_state!,now,now)
  return {objectRef:String(object_ref),fromState:String(lifecycle_state),toState:stage,revision:Number(revision)+1}
 })
 if(changes.length)d.prepare(`INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at,request_digest,result_json)
 VALUES(?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),pod,rows[0]!.lifecycle_state!,stage,stage==='in_service'?'完成独立复检并上线':'完成基准证据验收','pod:'+digest(key),id,now,digest([pod,stage,key,id]),JSON.stringify({changed:changes}))
}
export class PodDelivery{
 #active=new Map<string,Promise<PodDeliveryReceipt>>()
 constructor(readonly store:Store,readonly nhc:Pick<NhcService,'run'>,readonly now=Date.now){}
 accept(q:PodDeliveryRequest):PodDeliveryReceipt{
  const key=check(q,'accept'),now=this.now()
  return this.store.writeTx(d=>{
   const gen=checkGeneration(d,q.expectedGeneration),old=receipt(d,q.requestKey,key)
   if(old)return old
   const prior=d.prepare('SELECT * FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(q.podRef,q.taskId)
   if(Number(prior?.revision??0)!==q.revision)fail('stale_delivery_revision')
   if(prior?.stage==='activated')fail('already_in_service')
   if(!d.prepare("SELECT 1 FROM benchmark_runs b JOIN tasks t ON t.id=b.task_id WHERE b.task_id=? AND b.target_ref=? AND t.task_kind='benchmark' AND t.status!='cancelled'").get(q.taskId,q.podRef))fail('delivery_benchmark_scope_required')
   const target=snapshot(d,q.podRef), report=coverageReport(d,{taskId:q.taskId,targetRef:q.podRef,now})
   assertNoPhysicalHolds(d,q.podRef)
   if(!readyForPod(target,report)||!report.validUntil||report.validUntil<=now)return fail('delivery_coverage_required')
   const proofs=[...report.required.cells,...report.planned.cells]
   const epochs=d.prepare("SELECT target_ref,observed_at FROM pod_delivery_invalidations").all()
   if(epochs.some(e=>target.descendants.some(a=>a.object_ref===e.target_ref)&&proofs.some(p=>!p.historical_observation||(p.historical_observation.binding.executionStart??p.historical_observation.observedAt)<=Number(e.observed_at))))
     return fail('delivery_measurement_invalidated')
   const deliveryId=prior?String(prior.delivery_id):randomUUID(),acceptanceId=randomUUID(),revision=q.revision+1
   if(!prior)d.prepare("INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,acceptance_evidence_ttl_ms,member_snapshot_sha256,accepted_at,revision) VALUES(?,?,?,'accepted',?,?,?,?)")
    .run(deliveryId,q.podRef,q.taskId,report.validUntil-now,target.digest,now,revision)
   else d.prepare("UPDATE pod_deliveries SET stage='accepted',acceptance_evidence_ttl_ms=?,member_snapshot_sha256=?,accepted_at=?,activated_at=NULL,nhc_evidence_id=NULL,revision=? WHERE delivery_id=? AND revision=?")
    .run(report.validUntil-now,target.digest,now,revision,deliveryId,q.revision)
   d.prepare('INSERT INTO pod_acceptance_bases VALUES(?,?,?,?,?,?,?,?,?)').run(acceptanceId,deliveryId,revision,gen,report.basisDigest,target.digest,report.validUntil,now,
    JSON.stringify({members:target.descendants,required:report.required.cells,planned:report.planned.cells}))
   setLifecycle(d,q.podRef,target.memberRefs,'pending_delivery',acceptanceId,q.requestKey,now)
   const out:PodDeliveryReceipt={podRef:q.podRef,taskId:q.taskId,deliveryId,stage:'accepted',revision,acceptanceId,validUntil:report.validUntil}
   this.#put(d,q,key,'accept',out,now);return out
  })
 }
 async activate(q:PodDeliveryRequest):Promise<PodDeliveryReceipt>{
  const key=check(q,'activate');q=structuredClone(q)
  const previous=this.store.readTx(d=>receipt(d,q.requestKey,key))
  if(previous)return previous
  const running=this.#active.get(q.podRef)
  if(running)fail('delivery_activation_in_progress')
  const attempt=this.store.writeTx(d=>{
   const generation=checkGeneration(d,q.expectedGeneration), row=d.prepare('SELECT * FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(q.podRef,q.taskId)
   if(!row||row.revision!==q.revision||row.stage!=='accepted')return fail('delivery_requires_current_acceptance')
   const basis=d.prepare('SELECT * FROM pod_acceptance_bases WHERE delivery_id=? AND revision=?').get(row.delivery_id!,q.revision)??fail('delivery_acceptance_basis_missing')
   const deliveryId=String(row.delivery_id),acceptanceId=String(basis.acceptance_id),validUntil=Number(basis.valid_until),now=this.now()
   const target=snapshot(d,q.podRef),report=coverageReport(d,{taskId:q.taskId,targetRef:q.podRef,now})
   const base={podRef:q.podRef,taskId:q.taskId,deliveryId,revision:q.revision,acceptanceId,validUntil}
   if(!readyForPod(target,report)||report.basisDigest!==basis.coverage_digest||target.digest!==basis.target_digest||validUntil<=now||basis.generation!==generation)
    return {review:this.#review(d,q,key,base,now,'acceptance_basis_changed')} as const
   assertNoPhysicalHolds(d,q.podRef)
   return {generation,base,coverageDigest:report.basisDigest,targetDigest:target.digest,notBefore:now} as const
  })
  if(attempt.review)return attempt.review
  const queryKey='activation:'+digest([attempt.base.deliveryId,key,q.requestKey])
  const flight=Promise.resolve().then(async()=>{
   const nhc=await this.nhc.run({targetRef:q.podRef,requestKey:queryKey,expectedGeneration:attempt.generation})
   return this.store.writeTx(d=>{
    checkGeneration(d,attempt.generation)
    const row=d.prepare('SELECT * FROM pod_deliveries WHERE delivery_id=?').get(attempt.base.deliveryId)
    if(row?.revision!==q.revision||row.stage!=='accepted')fail('delivery_acceptance_changed')
    const now=this.now(),target=snapshot(d,q.podRef),report=coverageReport(d,{taskId:q.taskId,targetRef:q.podRef,now})
    if(!readyForPod(target,report)||report.basisDigest!==attempt.coverageDigest||target.digest!==attempt.targetDigest||attempt.base.validUntil<=now)
     return this.#review(d,q,key,attempt.base,now,'acceptance_basis_changed')
    assertNoPhysicalHolds(d,q.podRef)
    const checked=verifyNhcEvidence(d,{targetRef:q.podRef,evidenceId:nhc.evidenceId,requestKey:queryKey,notBefore:attempt.notBefore,now})
    setLifecycle(d,q.podRef,target.memberRefs,'in_service',checked.evidenceId,q.requestKey,now)
    d.prepare("UPDATE pod_deliveries SET stage='activated',activated_at=?,nhc_evidence_id=?,revision=revision+1 WHERE delivery_id=?").run(now,checked.evidenceId,attempt.base.deliveryId)
    const out:PodDeliveryReceipt={...attempt.base,stage:'activated',revision:q.revision+1,nhc:checked}
    this.#put(d,q,key,'activate',out,now);return out
   })
  }).finally(()=>this.#active.delete(q.podRef))
  this.#active.set(q.podRef,flight);return flight
 }
 #review(d:Tx,q:PodDeliveryRequest,key:string,base:Omit<PodDeliveryReceipt,'stage'>,now:number,reason:string){
  d.prepare("UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE delivery_id=? AND stage='accepted'").run(base.deliveryId)
  const out:PodDeliveryReceipt={...base,stage:'review_required',revision:base.revision+1,reason}
  this.#put(d,q,key,'activate',out,now);return out
 }
 #put(d:Tx,q:PodDeliveryRequest,key:string,kind:'accept'|'activate',out:PodDeliveryReceipt,now:number){
  d.prepare('INSERT INTO pod_delivery_actions VALUES(?,?,?,?,?,?)').run(q.requestKey,out.deliveryId,kind,key,JSON.stringify(out),now)
 }
 async close(){await Promise.allSettled(this.#active.values())}
}
