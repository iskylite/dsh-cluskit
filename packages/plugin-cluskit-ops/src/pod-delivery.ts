import {createHash,randomUUID} from 'node:crypto'
import type {SQLOutputValue} from 'node:sqlite'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {assertNoPhysicalHolds,physicalLeaves} from '@cluskit/plugin-cluster-ledger'
import {coverageReport} from './coverage.ts'
import {checkGeneration,verifyNhcEvidence,type NhcService,type NhcResult} from './nhc.ts'
import type {DeliveryAcceptRequest,DeliveryPreview,DeliveryPreviewRequest,DeliveryReadRequest,DeliveryReceipt,DeliveryScopeKind,DeliveryState} from './delivery.ts'
export type DeliveryServingState='unknown'|'online'|'offline'
declare module './delivery.ts' {
 interface DeliveryPreview{serving_state:DeliveryServingState}
 interface DeliveryReceipt{serving_state:DeliveryServingState}
 interface DeliveryState{serving_state:DeliveryServingState}
 interface DeliveryPreviewRequest{hasServingMcp?:boolean}
 interface DeliveryAcceptRequest{hasServingMcp?:boolean}
}
type Store=Pick<OpsStore,'writeTx'|'readTx'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
export interface PodDeliveryRequest{podRef:string;taskId:string;revision:number;requestKey:string;expectedGeneration?:number;hasServingMcp?:boolean}
export interface PodDeliveryReceipt{deliveryId:string;podRef:string;taskId:string;stage:'accepted'|'activated'|'review_required';revision:number;acceptanceId:string;validUntil:number;nhc?:NhcResult;reason?:string;serving?:'unknown';serving_state?:DeliveryServingState}
const fail=(code:string):never=>{throw Error(code)}
const id=(v:unknown)=>typeof v==='string'&&/^[\w.:/@+-]{1,250}$/u.test(v)
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function check(q:PodDeliveryRequest,kind:'accept'|'activate'){
 if(!q||!id(q.podRef)||!id(q.taskId)||!id(q.requestKey)||!Number.isSafeInteger(q.revision)||q.revision<0||
  q.expectedGeneration!==undefined&&(!Number.isSafeInteger(q.expectedGeneration)||q.expectedGeneration<1))return fail('invalid_delivery_request')
 return digest([kind,q.podRef,q.taskId,q.revision,q.expectedGeneration??null])
}
function receipt<T=PodDeliveryReceipt>(d:Tx,key:string,hash:string):T|null{
 const v=d.prepare('SELECT * FROM pod_delivery_actions WHERE request_key=?').get(key)
 if(!v)return null
 if(v.action_digest!==hash)fail('delivery_request_key_conflict')
 return JSON.parse(String(v.receipt_json)) as T
}
function snapshot(d:Tx,pod:string,scopeKind:DeliveryScopeKind='pod'){
 const root=d.prepare('SELECT object_ref,kind FROM ops_assets WHERE object_ref=?').get(pod)??fail(scopeKind==='pod'?'unknown_delivery_pod':'unknown_delivery_target')
 if(root.kind!==scopeKind)fail('delivery_scope_kind_mismatch')
 const leaves=physicalLeaves(d,pod)
 const descendants=d.prepare(`WITH RECURSIVE descendants(ref) AS (SELECT ? UNION
  SELECT e.child_ref FROM asset_topology_relations e JOIN descendants p ON e.parent_ref=p.ref WHERE e.relation_category='membership')
  SELECT a.object_ref,a.kind,a.physical_key,a.lifecycle_state FROM descendants x JOIN ops_assets a ON a.object_ref=x.ref ORDER BY a.object_ref`).all(root.object_ref!)
 if(!leaves.length||!descendants.some(r=>r.kind==='node')||descendants.some(a=>(a.object_ref!==pod||scopeKind==='node')&&(!a.physical_key||a.lifecycle_state==='retired')))fail('delivery_physical_identity_required')
 const set=new Set(descendants.map(r=>String(r.object_ref)))
 const topology=d.prepare("SELECT relation_id,relation_type,parent_ref,child_ref,metadata_json,revision FROM asset_topology_relations WHERE relation_category='membership' ORDER BY relation_id").all()
  .filter(e=>set.has(String(e.child_ref))||set.has(String(e.parent_ref)))
 const drift=d.prepare("SELECT event_id,object_ref,cause,observed_at,created_at FROM asset_drift_events ORDER BY event_id").all().filter(e=>set.has(String(e.object_ref)))
 const invalidations=d.prepare('SELECT * FROM pod_delivery_invalidations ORDER BY invalidation_id').all().filter(e=>set.has(String(e.target_ref)))
 const samePhysical=descendants.map(({object_ref,kind,physical_key})=>({object_ref,kind,physical_key}))
 return {memberRefs:leaves,descendants:samePhysical,invalidations,digest:digest({samePhysical,topology,drift,invalidations})}
}
function readyForPod(target:ReturnType<typeof snapshot>,report:ReturnType<typeof coverageReport>){
 if(!report.ready)return false
 const observed=new Set(report.required.cells.flatMap(p=>p.historical_observation?.binding.memberRefs??[]))
 const exact=target.descendants.filter(a=>a.kind==='node').map(a=>String(a.object_ref))
 return observed.size===exact.length&&exact.every(ref=>observed.has(ref))
}
function invalidatedMeasurement(target:ReturnType<typeof snapshot>,report:ReturnType<typeof coverageReport>){
 if(!target.invalidations.length)return false
 // Index the first start of every affected round in both denominators.
 // Device bindings use physical keys, not asset refs. A POD-wide change or
 // an unbound component (e.g. a switch) conservatively covers all proofs.
 const nodes=new Map<string,number>(),devices=new Map<string,number>()
 let first=Infinity
 for(const proof of [...report.required.cells,...report.planned.cells]){
  if(!proof.historical_observations.length)return true
  for(const {binding,observedAt} of proof.historical_observations){
   const start=binding.executionStart??observedAt
   if(!Number.isSafeInteger(start)||start<=0||start>observedAt)return true
   first=Math.min(first,start)
   if(!proof.passed)continue
   for(const ref of binding.memberRefs)nodes.set(ref,Math.min(nodes.get(ref)??Infinity,start))
   for(const key of binding.deviceIds)devices.set(key,Math.min(devices.get(key)??Infinity,start))
  }
 }
 const members=new Map(target.descendants.map(a=>[a.object_ref,a]))
 return target.invalidations.some(e=>{
  const asset=members.get(e.target_ref)
  const start=asset?.kind==='node'?nodes.get(String(asset.object_ref)):
   asset?.kind==='accelerator'?devices.get(String(asset.physical_key)):undefined
  return (start??first)<=Number(e.observed_at)
 })
}
function scopedRequest(q:unknown,extra:readonly string[]=[]):asserts q is DeliveryPreviewRequest{
 if(!q||typeof q!=='object'||Array.isArray(q)||![Object.prototype,null].includes(Object.getPrototypeOf(q))||
  Object.keys(q).some(key=>!['targetRef','scopeKind','taskId','revision','expectedGeneration',...extra].includes(key)))fail('invalid_delivery_request')
 const r=q as Record<string,unknown>
 if(!id(r.targetRef)||!id(r.taskId)||r.scopeKind!=='node'&&r.scopeKind!=='pod'||!Number.isSafeInteger(r.revision)||Number(r.revision)<0||
  r.expectedGeneration!==undefined&&(!Number.isSafeInteger(r.expectedGeneration)||Number(r.expectedGeneration)<1)||
  r.hasServingMcp!==undefined&&typeof r.hasServingMcp!=='boolean')fail('invalid_delivery_request')
}
function scopedBasis(d:Tx,q:DeliveryPreviewRequest,now:number){
 const generation=checkGeneration(d,q.expectedGeneration),target=snapshot(d,q.targetRef,q.scopeKind)
 const task=d.prepare(`SELECT t.revision,t.control_revision,t.current_contract_revision FROM benchmark_runs b JOIN tasks t ON t.id=b.task_id
  WHERE b.task_id=? AND b.target_ref=? AND t.task_kind='benchmark' AND t.status!='cancelled'`).get(q.taskId,q.targetRef)??fail('delivery_benchmark_scope_required')
 const prior=d.prepare('SELECT * FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(q.targetRef,q.taskId)
 if(prior&&prior.scope_kind!==q.scopeKind)fail('delivery_scope_kind_mismatch')
 if(Number(prior?.revision??0)!==q.revision)fail('stale_delivery_revision')
 const report=coverageReport(d,{taskId:q.taskId,targetRef:q.targetRef,now}),reasons:string[]=[]
 if(prior?.stage==='activated')reasons.push('already_in_service')
 if(!readyForPod(target,report)||!report.validUntil||report.validUntil<=now)reasons.push('delivery_coverage_required')
 const devices=target.descendants.filter(a=>a.kind==='accelerator').map(a=>String(a.physical_key)).sort()
 const coveredDevices=new Set(report.required.cells.flatMap(cell=>cell.historical_observations.flatMap(o=>o.binding.deviceIds)))
 if(devices.some(key=>!coveredDevices.has(key)))reasons.push('delivery_device_coverage_required')
 if(invalidatedMeasurement(target,report))reasons.push('delivery_measurement_invalidated')
 const states=target.descendants.map(a=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(a.object_ref!)?.lifecycle_state)
 if(states.some(state=>!['debugging','pending_delivery'].includes(String(state))))reasons.push('delivery_member_state_mismatch')
 if(target.descendants.some(a=>Boolean(d.prepare("SELECT 1 FROM config_update_gates WHERE object_ref=? AND state IN ('awaiting_reboot','verifying')").get(a.object_ref!))))reasons.push('config_reboot_verification_pending')
 try{assertNoPhysicalHolds(d,q.targetRef)}catch(error){if(error instanceof Error&&error.message==='hold_conflict')reasons.push('hold_conflict');else throw error}
 const serving_state:DeliveryServingState='unknown'
 const body={targetRef:q.targetRef,scopeKind:q.scopeKind,taskId:q.taskId,revision:q.revision,generation,
  memberSnapshot:target.descendants.map(a=>({objectRef:String(a.object_ref),kind:String(a.kind),physicalKey:a.physical_key===null?null:String(a.physical_key)})),
  targetDigest:target.digest,basisDigest:report.basisDigest,validUntil:report.validUntil,ready:reasons.length===0,reasons,serving:'unknown' as const,serving_state}
 return {preview:{...body,previewDigest:digest({body,task})},target,report,generation,prior}
}
export function previewScopedDelivery(store:Store,q:DeliveryPreviewRequest,now:number):DeliveryPreview{
 scopedRequest(q);return store.readTx(d=>scopedBasis(d,q,now).preview)
}
export function acceptScopedDelivery(store:Store,q:DeliveryAcceptRequest,now:number):DeliveryReceipt{
 scopedRequest(q,['requestKey','previewDigest','hasServingMcp'])
 if(!id(q.requestKey)||typeof q.previewDigest!=='string'||!/^[a-f0-9]{64}$/u.test(q.previewDigest))fail('invalid_delivery_request')
 const key=digest(['scoped_accept',q.targetRef,q.scopeKind,q.taskId,q.revision,q.expectedGeneration??null,q.previewDigest,q.hasServingMcp??null])
 return store.writeTx(d=>{
  // A lost response is still the original signing, even if its basis has since
  // expired or the current runtime is quarantined. Never re-resolve this key.
  const old=receipt<DeliveryReceipt>(d,q.requestKey,key)
  if(old)return {...old,serving:'unknown',serving_state:old.serving_state??'unknown'}
  const {preview,target,report,generation,prior}=scopedBasis(d,q,now)
  if(preview.previewDigest!==q.previewDigest)fail('delivery_preview_stale')
  if(!preview.ready)fail(preview.reasons[0]??'delivery_coverage_required')
  const facts=writeAcceptance(d,{targetRef:q.targetRef,scopeKind:q.scopeKind,taskId:q.taskId,revision:q.revision,requestKey:q.requestKey},
   {target,report,generation,prior,now,scoped:true,inService:q.hasServingMcp===false})
  const out:DeliveryReceipt={...facts,targetRef:q.targetRef,scopeKind:q.scopeKind,taskId:q.taskId,stage:'accepted',serving:'unknown',serving_state:'unknown'}
  d.prepare('INSERT INTO pod_delivery_actions VALUES(?,?,?,?,?,?)').run(q.requestKey,out.deliveryId,'accept',key,JSON.stringify(out),now)
  return out
 })
}
export function readScopedDelivery(store:Store,q:DeliveryReadRequest):DeliveryState{
 if(!q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).some(k=>!['targetRef','scopeKind','taskId'].includes(k))||!id(q.targetRef)||!id(q.taskId)||q.scopeKind!=='node'&&q.scopeKind!=='pod')fail('invalid_delivery_request')
 return store.readTx(d=>{
  snapshot(d,q.targetRef,q.scopeKind)
  const row=d.prepare('SELECT * FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(q.targetRef,q.taskId)
  if(row&&row.scope_kind!==q.scopeKind)fail('delivery_scope_kind_mismatch')
  const basis=row?d.prepare('SELECT acceptance_id,valid_until FROM pod_acceptance_bases WHERE delivery_id=? ORDER BY revision DESC LIMIT 1').get(row.delivery_id!):undefined
  const plan=row?d.prepare('SELECT state FROM serving_plans WHERE delivery_id=? AND target_ref=? ORDER BY updated_at DESC,rowid DESC LIMIT 1').get(String(row.delivery_id),String(row.pod_ref)) as {state?:unknown}|undefined:undefined
  const serving_state:DeliveryServingState=plan?.state==='activated'?'online':plan?.state==='review_required'?'offline':'unknown'
  return {targetRef:q.targetRef,scopeKind:q.scopeKind,taskId:q.taskId,revision:Number(row?.revision??0),stage:(row?.stage??'not_accepted') as DeliveryState['stage'],
   ...row?{deliveryId:String(row.delivery_id)}:{},...basis?{acceptanceId:String(basis.acceptance_id),validUntil:Number(basis.valid_until)}:{},serving:'unknown',serving_state}
 })
}
function writeAcceptance(d:Tx,q:{targetRef:string;scopeKind:DeliveryScopeKind;taskId:string;revision:number;requestKey:string},
 basis:{target:ReturnType<typeof snapshot>;report:ReturnType<typeof coverageReport>;generation:number;prior:Record<string,SQLOutputValue>|undefined;now:number;scoped:boolean;inService?:boolean}){
 const {target,report,generation,prior,now,scoped,inService}=basis,deliveryId=prior?String(prior.delivery_id):randomUUID(),acceptanceId=randomUUID(),revision=q.revision+1,validUntil=report.validUntil??fail('delivery_coverage_required')
 if(!prior)d.prepare("INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,acceptance_evidence_ttl_ms,member_snapshot_sha256,accepted_at,revision,scope_kind) VALUES(?,?,?,'accepted',?,?,?,?,?)")
  .run(deliveryId,q.targetRef,q.taskId,validUntil-now,target.digest,now,revision,q.scopeKind)
 else d.prepare("UPDATE pod_deliveries SET stage='accepted',acceptance_evidence_ttl_ms=?,member_snapshot_sha256=?,accepted_at=?,activated_at=NULL,nhc_evidence_id=NULL,revision=? WHERE delivery_id=? AND revision=?")
  .run(validUntil-now,target.digest,now,revision,deliveryId,q.revision)
 d.prepare('INSERT INTO pod_acceptance_bases VALUES(?,?,?,?,?,?,?,?,?)').run(acceptanceId,deliveryId,revision,generation,report.basisDigest,target.digest,validUntil,now,
  JSON.stringify({...scoped?{scopeKind:q.scopeKind,targetRef:q.targetRef}:{},members:target.descendants,required:report.required.cells,planned:report.planned.cells}))
 // Asset delivery acceptance can enter in-service monitoring without a
 // serving MCP; actual serving_state stays explicitly unknown.
 setLifecycle(d,q.targetRef,scoped?target.descendants.filter(a=>a.object_ref!==q.targetRef).map(a=>String(a.object_ref)):target.memberRefs,
  inService===true?'in_service':'pending_delivery',acceptanceId,q.requestKey,now)
 return {deliveryId,revision,acceptanceId,validUntil}
}
/** Shared current qualification for real serving plans. Holds are checked by the
 * caller against an exact Action reservation, never discounted by Task identity. */
export function acceptedServingBasisIn(d:Tx,q:{deliveryId:string;deliveryRevision:number;scopeKind:DeliveryScopeKind;targetRef:string;benchmarkTaskId:string;generation:number},now:number,ownedReservationCheck?:()=>void){
 const row=d.prepare('SELECT * FROM pod_deliveries WHERE delivery_id=?').get(q.deliveryId)??fail('delivery_acceptance_required')
 if(row.pod_ref!==q.targetRef||row.scope_kind!==q.scopeKind||row.task_id!==q.benchmarkTaskId||row.revision!==q.deliveryRevision||row.stage!=='accepted')fail('delivery_acceptance_changed')
 const current=scopedBasis(d,{targetRef:q.targetRef,scopeKind:q.scopeKind,taskId:q.benchmarkTaskId,revision:q.deliveryRevision,expectedGeneration:q.generation},now)
 const reasons=current.preview.reasons.filter(reason=>{if(reason!=='hold_conflict'||!ownedReservationCheck)return true;ownedReservationCheck();return false})
 if(reasons.length)fail(reasons[0]!)
 const basis=d.prepare('SELECT * FROM pod_acceptance_bases WHERE delivery_id=? AND revision=?').get(q.deliveryId,q.deliveryRevision)??fail('delivery_acceptance_basis_missing')
 if(basis.generation!==q.generation||basis.coverage_digest!==current.report.basisDigest||basis.target_digest!==current.target.digest||Number(basis.valid_until)<=now)fail('acceptance_basis_changed')
 return {deliveryId:q.deliveryId,deliveryRevision:q.deliveryRevision,scopeKind:q.scopeKind,targetRef:q.targetRef,benchmarkTaskId:q.benchmarkTaskId,generation:q.generation,
  acceptanceId:String(basis.acceptance_id),basisDigest:String(basis.coverage_digest),targetDigest:String(basis.target_digest),validUntil:Number(basis.valid_until),memberSnapshot:current.preview.memberSnapshot}
}
export function completeServingDeliveryIn(d:Tx,q:{deliveryId:string;deliveryRevision:number;targetRef:string;scopeKind:DeliveryScopeKind;memberRefs:string[];evidenceRef:string;requestKey:string;nhcEvidenceId:string},now:number){
 const row=d.prepare('SELECT * FROM pod_deliveries WHERE delivery_id=?').get(q.deliveryId)??fail('delivery_acceptance_required')
 if(row.stage!=='accepted'||row.revision!==q.deliveryRevision||row.scope_kind!==q.scopeKind||row.pod_ref!==q.targetRef)fail('delivery_acceptance_changed')
 setLifecycle(d,q.targetRef,q.memberRefs.filter(ref=>ref!==q.targetRef),'in_service',q.evidenceRef,q.requestKey,now)
 d.prepare("UPDATE pod_deliveries SET stage='activated',activated_at=?,nhc_evidence_id=?,revision=revision+1 WHERE delivery_id=? AND revision=?").run(now,q.nhcEvidenceId,q.deliveryId,q.deliveryRevision)
}
/** Called by deterministic maintenance/config acceptance paths; a later accept must use fresh evidence. */
export function markPodAcceptanceStale(d:Tx,targetRef:string,now:number,cause:'hardware_changed'|'topology_changed'|'configuration_changed'='hardware_changed',invalidationId=randomUUID() as string){
 d.prepare('INSERT INTO pod_delivery_invalidations VALUES(?,?,?,?)').run(invalidationId,targetRef,cause,now)
 return d.prepare(`WITH RECURSIVE parents(ref) AS (SELECT ? UNION SELECT e.parent_ref FROM asset_topology_relations e
  JOIN parents p ON p.ref=e.child_ref WHERE e.relation_category='membership')
 UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE stage IN ('accepted','activated') AND pod_ref IN (SELECT ref FROM parents)`).run(targetRef).changes
}
function setLifecycle(d:Tx,pod:string,leaves:string[],stage:'pending_delivery'|'in_service',id:string,key:string,now:number){
 const rows=[pod,...leaves].map(ref=>d.prepare('SELECT object_ref,lifecycle_state,revision,health_state FROM ops_assets WHERE object_ref=?').get(ref)??fail('delivery_member_changed'))
 const expected=stage==='in_service'?['debugging','pending_delivery','in_service']:['debugging','pending_delivery']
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
   if(invalidatedMeasurement(target,report))return fail('delivery_measurement_invalidated')
   const facts=writeAcceptance(d,{targetRef:q.podRef,scopeKind:'pod',taskId:q.taskId,revision:q.revision,requestKey:q.requestKey},{target,report,generation:gen,prior,now,scoped:false,inService:q.hasServingMcp===false})
   const out:PodDeliveryReceipt={podRef:q.podRef,taskId:q.taskId,...facts,stage:'accepted',serving:'unknown',serving_state:'unknown'}
   this.#put(d,q,key,'accept',out,now);return out
  })
 }
 async activate(q:PodDeliveryRequest):Promise<PodDeliveryReceipt>{
  const key=check(q,'activate');q=structuredClone(q)
  const previous=this.store.readTx(d=>receipt(d,q.requestKey,key))
  if(previous)return {...previous,serving:previous.serving??'unknown',serving_state:previous.serving_state??'unknown'}
  const running=this.#active.get(q.podRef)
  if(running)fail('delivery_activation_in_progress')
  const attempt=this.store.writeTx(d=>{
   const generation=checkGeneration(d,q.expectedGeneration), row=d.prepare('SELECT * FROM pod_deliveries WHERE pod_ref=? AND task_id=?').get(q.podRef,q.taskId)
   if(!row||row.revision!==q.revision||row.stage!=='accepted')return fail('delivery_requires_current_acceptance')
   const basis=d.prepare('SELECT * FROM pod_acceptance_bases WHERE delivery_id=? AND revision=?').get(row.delivery_id!,q.revision)??fail('delivery_acceptance_basis_missing')
   const deliveryId=String(row.delivery_id),acceptanceId=String(basis.acceptance_id),validUntil=Number(basis.valid_until),now=this.now()
   const target=snapshot(d,q.podRef),report=coverageReport(d,{taskId:q.taskId,targetRef:q.podRef,now})
   const base={podRef:q.podRef,taskId:q.taskId,deliveryId,revision:q.revision,acceptanceId,validUntil,serving:'unknown' as const,serving_state:'unknown' as const}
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
    verifyNhcEvidence(d,{targetRef:q.podRef,evidenceId:nhc.evidenceId,requestKey:queryKey,notBefore:attempt.notBefore,now})
    // Independent health is not scheduler admission or serving traffic. Keep
    // the accepted delivery until a real service adapter can prove that effect.
    return fail('delivery_serving_adapter_unavailable')
   })
  }).finally(()=>this.#active.delete(q.podRef))
  this.#active.set(q.podRef,flight);return flight
 }
 #review(d:Tx,q:PodDeliveryRequest,key:string,base:Omit<PodDeliveryReceipt,'stage'>,now:number,reason:string){
  d.prepare("UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE delivery_id=? AND stage='accepted'").run(base.deliveryId)
  const out:PodDeliveryReceipt={...base,stage:'review_required',revision:base.revision+1,reason,serving:'unknown',serving_state:'unknown'}
  this.#put(d,q,key,'activate',out,now);return out
 }
 #put(d:Tx,q:PodDeliveryRequest,key:string,kind:'accept'|'activate',out:PodDeliveryReceipt,now:number){
  d.prepare('INSERT INTO pod_delivery_actions VALUES(?,?,?,?,?,?)').run(q.requestKey,out.deliveryId,kind,key,JSON.stringify(out),now)
 }
 async close(){await Promise.allSettled(this.#active.values())}
}
