import {memberSourceIn} from './pod-cell-basis.ts'
import {podCoverageIn} from './pod-impact.ts'
import {affectedRetestOriginIn,assertRetestPreviewIn} from './benchmark-retest.ts'
import {plannedBenchmarkProviderId} from './cluskit-pool.ts'
import type {McpPlan} from '@cluskit/plugin-ops-mcp'
import {resolveProposalBinding,type ProposalSelection} from './proposal-binding.ts'
import {randomUUID} from 'node:crypto'
import {unlockedPhysicalLeaves} from '@cluskit/plugin-cluster-ledger'
import type {DispatchRequest} from './operations.ts'
import type {CoverageRule} from './coverage.ts'
import {requiresLinkedBenchmarkTargets,freezeBenchmarkPreflight,validateBenchmarkTargetArguments,type BenchmarkAdapterCapacity,type BenchmarkPreflightIntent,type FrozenBenchmarkPreflight,type BenchmarkReservationDiscount} from './preflight.ts'
import {allowed,benchmarkArgs,benchmarkDigest,command,defaultProfile,die,identifier,keys,loadProfile,metricRules,nonempty,record,token,type MetricRule,type ProfileStep,type ProfileStore,type ProfileTx,type VerifyEvidence} from './profiles.ts'

interface Target {objectRef:string;deviceRefs:string[]}
export interface StepBinding {stepName:string;targets:Target[]}
export interface AdmissionInput {taskId:string;targetRef:string;profileId?:string;version?:number;bindings:StepBinding[]}
export interface AdmissionApply extends AdmissionInput {snapshotDigest:string;requestKey:string}
export interface StepEdit {stepId:string;args?:Record<string,unknown>;metrics?:Record<string,MetricRule>}
export interface RevisionInput {taskId:string;runId:string;stepEdits:StepEdit[];syncCurrentValues?:boolean;originalInstruction?:string}
export interface RevisionApply extends RevisionInput {snapshotDigest:string;requestKey:string}
export interface GateInput {taskId:string;runId:string;paused:boolean;expectedControlRevision:number;requestKey:string}
export interface SkipInput {taskId:string;runId:string;stepId:string;expectedRevision:number;reason:string;requestKey:string}
type Options={parsers?:ReadonlySet<string>;now?:()=>number;canVerify?:VerifyEvidence}
interface PersistedStep {intent:BenchmarkPreflightIntent;args:Record<string,unknown>;frozen:FrozenBenchmarkPreflight|null;spec:ProfileStep}
interface Cell {targetRef:string;rule:CoverageRule}
const digestId=(p:string,...x:unknown[])=>p+':'+benchmarkDigest(x)
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v)
const ineligible=new Set(['pending_admission','pending_review','pending_identity','maintenance','retired'])
function task(d:ProfileTx,id:string){
 const t=d.prepare("SELECT * FROM tasks WHERE id=? AND task_kind='benchmark'").get(id)
 if(!t||['completed','cancelled'].includes(String(t.status)))return die('benchmark_task_not_open')
 return t
}
function run(d:ProfileTx,t:string,id:string){
 const r=d.prepare('SELECT r.*,b.generation,b.binding_json,b.admitted_at FROM benchmark_runs r JOIN benchmark_run_bindings b USING(run_id) WHERE r.task_id=? AND r.run_id=?').get(t,id)
 if(!r)return die('admitted_benchmark_run_missing')
 return r
}
function inputs(q:AdmissionInput){
 if(!keys(q,['taskId','targetRef','profileId','version','bindings'])||!identifier(q.taskId)||!identifier(q.targetRef)||
   (q.profileId===undefined)!==(q.version===undefined)||q.profileId!==undefined&&!identifier(q.profileId)||q.version!==undefined&&!token(q.version)||
   !Array.isArray(q.bindings)||!q.bindings.length||q.bindings.length>256)return die('invalid_benchmark_admission')
 const b=new Map<string,Target[]>()
 for(const i of q.bindings){
  if(!keys(i,['stepName','targets'])||!identifier(i.stepName)||b.has(i.stepName)||!Array.isArray(i.targets)||!i.targets.length||i.targets.length>4096)
   return die('invalid_benchmark_binding')
  const seen=new Set<string>()
  for(const j of i.targets){
   if(!keys(j,['objectRef','deviceRefs'])||!identifier(j.objectRef)||seen.has(j.objectRef)||!Array.isArray(j.deviceRefs)||j.deviceRefs.length>4096||
     j.deviceRefs.some(k=>!identifier(k)||seen.has(k))||new Set(j.deviceRefs).size!==j.deviceRefs.length)return die('invalid_benchmark_binding')
   seen.add(j.objectRef);j.deviceRefs.forEach(k=>seen.add(k))
  }
  b.set(i.stepName,i.targets)
 }
 return b
}
function asset(d:ProfileTx,ref:string,kind?:string){
 const r=d.prepare('SELECT kind,physical_key,lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(ref)
 if(!r||typeof r.physical_key!=='string'||!r.physical_key||kind!==undefined&&r.kind!==kind||ineligible.has(String(r.lifecycle_state)))
  return die('benchmark_target_unavailable')
 return {key:r.physical_key,kind:String(r.kind),revision:Number(r.revision)}
}
function nodesFor(d:ProfileTx,ref:string){
 const root=asset(d,ref)
 if(root.kind==='node')return {root,targets:[ref]}
 if(root.kind!=='pod')return die('invalid_benchmark_scope')
 const leaves=unlockedPhysicalLeaves(d,[ref])
 if(!leaves.length)return die('benchmark_exact_scope_required')
 const nodeRows=d.prepare("SELECT object_ref FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?)) AND kind='node'").all(JSON.stringify(leaves))
 const nodeSet=new Set(nodeRows.map(r=>String(r.object_ref)))
 const targets=leaves.filter(i=>nodeSet.has(i))
 if(!targets.length)return die('benchmark_exact_scope_required')
 return {root,targets}
}
function buildStep(d:ProfileTx,step:ProfileStep,rootRef:string,scope:'node'|'pod',targets:Target[],adapter:()=>BenchmarkAdapterCapacity,now:number,discount?:BenchmarkReservationDiscount):PersistedStep{
 const intent:BenchmarkPreflightIntent={targetRef:rootRef,scope,targets,nodeCount:step.nodeCount,deviceCount:step.deviceCount,concurrency:step.concurrency,verification:step.verification,parserVersion:step.parserVersion}
 if(step.nodeCount!==targets.length||step.deviceCount!==targets.reduce((n,t)=>n+t.deviceRefs.length,0))return die('benchmark_exact_scope_required')
 const frozen=step.verification==='auto_verifiable'?freezeBenchmarkPreflight(d,intent,adapter(),now,discount):null
 // Never materialize a linked observation as N independent cells. Leave
 // published history and manual evidence readable under their original rules.
 if(frozen&&step.scopeKind==='node'&&requiresLinkedBenchmarkTargets(frozen.providerId,step.args))return die('benchmark_group_mode_mismatch')
 return {intent,args:step.args,frozen,spec:step}
}
function collectCells(d:ProfileTx,step:PersistedStep):Cell[]{
 const {intent,args,frozen,spec}=step
 const memberRefs=intent.targets.map(t=>t.objectRef)
 const allDevRefs=intent.targets.flatMap(t=>t.deviceRefs)
 const preloadRefs=[...new Set([...memberRefs,...allDevRefs])]
 const preloaded=new Map<string,{key:string;kind:string;revision:number}>()
 if(preloadRefs.length){
  for(const r of d.prepare('SELECT object_ref,physical_key,kind,revision,lifecycle_state FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?))').all(JSON.stringify(preloadRefs))){
   if(typeof r.physical_key==='string'&&r.physical_key&&!['retired','pending_identity'].includes(String(r.lifecycle_state))){
    preloaded.set(String(r.object_ref),{key:r.physical_key,kind:String(r.kind),revision:Number(r.revision)})
   }
  }
 }
 const getAsset=(ref:string,kind:'node'|'accelerator')=>{
  const a=preloaded.get(ref)
  if(!a||a.kind!==kind)return die('benchmark_target_unavailable')
  return a
 }
 const memberKeys=memberRefs.map(t=>getAsset(t,'node').key)
 const deviceIds=allDevRefs.map(key=>getAsset(key,'accelerator').key)
 const argumentDigest=benchmarkDigest(frozen?validateBenchmarkTargetArguments(frozen,args):args)
 const rule:Omit<CoverageRule,'memberRefs'|'memberKeys'>={
  scopeKind:spec.scopeKind,benchmark:String(args.benchmark),parserVersion:spec.parserVersion,
  metrics:spec.metrics,acceptanceEvidenceTtlMs:spec.acceptanceEvidenceTtlMs,argumentDigest,
  ...(spec.sampleScale===undefined?{}:{sampleScale:spec.sampleScale}),
  ...(spec.actualConfig===undefined?{}:{actualConfig:spec.actualConfig})
 }
 return spec.scopeKind==='group'?[{targetRef:intent.targetRef,rule:{...rule,memberRefs,memberKeys,...(deviceIds.length?{deviceIds}:{})}}]:
  memberRefs.map((targetRef,i)=>{
   const cardKeys=intent.targets[i]!.deviceRefs.map(r=>getAsset(r,'accelerator').key)
   return {targetRef,rule:{...rule,memberRefs:[targetRef],memberKeys:[memberKeys[i]!],...(cardKeys.length?{deviceIds:cardKeys}:{})}}
  })
}
function makeAdmission(d:ProfileTx,q:AdmissionInput,adapter:()=>BenchmarkAdapterCapacity,now:number,parsers?:ReadonlySet<string>,canVerify?:VerifyEvidence,previewOnly=false){
 const b=inputs(q),generation=allowed(d),head=defaultProfile(d),profileId=q.profileId??head.profileId,version=q.version??head.version
 if(!profileId||!version)return die('benchmark_default_missing')
 const t=task(d,q.taskId),profile=loadProfile(d,profileId,version,parsers,canVerify),{root,targets}=nodesFor(d,q.targetRef)
 const awaiting=previewOnly&&t.status==='waiting_user'&&t.status_reason==='approval_required'&&
  !!d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE task_id=?').get(q.taskId)
 if(t.control_intent!=='run'||t.status!=='active'&&!awaiting)return die('benchmark_task_not_dispatchable')
 if(d.prepare('SELECT 1 FROM benchmark_runs WHERE task_id=?').get(q.taskId))return die('benchmark_already_admitted')
 const expectedRoot=targets.slice().sort()
 const steps=profile.spec.steps.map(spec=>{
  const selection=b.get(spec.id)
  if(!selection||selection.some(target=>!targets.includes(target.objectRef)))return die('benchmark_binding_does_not_match_profile')
  if(spec.mandatory&&spec.scopeKind==='node'&&selection.map(t=>t.objectRef).sort().join('\0')!==expectedRoot.join('\0'))return die('benchmark_incomplete_required_scope')
  for(const node of selection){
   asset(d,node.objectRef,'node')
   for(const ref of node.deviceRefs){
    asset(d,ref,'accelerator')
    const row=d.prepare("SELECT parent_ref FROM asset_topology_relations WHERE child_ref=? AND relation_category='membership' AND relation_type='physical_component'").all(ref)
    if(row.length!==1||row[0]?.parent_ref!==node.objectRef)return die('benchmark_device_membership_mismatch')
   }
  }
  return buildStep(d,spec,q.targetRef,root.kind as 'node'|'pod',selection,adapter,now)
 })
 if(b.size!==steps.length)return die('benchmark_binding_does_not_match_profile')
 const defaultEpoch=head.epoch
 // Ignore refreshed observation IDs at the same proven endpoint/identity; never ignore the inventory fingerprint itself.
 const binding={profileId,version,defaultEpoch,source:q.profileId===undefined?'default':'explicit',targetRef:q.targetRef,root,members:expectedRoot,generation,
  topologyRevision:Number(d.prepare('SELECT topology_revision FROM runtime_state WHERE singleton=1').get()?.topology_revision),
  taskRevision:Number(t.revision),controlRevision:Number(t.control_revision)}
 const cells=steps.map(step=>collectCells(d,step))
 const snapshotDigest=benchmarkDigest({binding,steps:steps.map((s,i)=>[s.intent,s.spec,s.frozen?.inventoryDigest??null,cells[i]])})
 assertRetestPreviewIn(d,q,snapshotDigest,now)
 return {binding,steps,cells,snapshotDigest}
}
function edits(q:RevisionInput){
 if(!keys(q,['taskId','runId','stepEdits','syncCurrentValues','originalInstruction'])||!identifier(q.taskId)||!identifier(q.runId)||
  q.originalInstruction!==undefined&&!(typeof q.originalInstruction==='string'&&q.originalInstruction.trim()&&q.originalInstruction.length<=16_384&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(q.originalInstruction))||
  q.syncCurrentValues!==undefined&&typeof q.syncCurrentValues!=='boolean'||!Array.isArray(q.stepEdits)||!q.stepEdits.length||q.stepEdits.length>256)return die('invalid_benchmark_revision')
 const set=new Set<string>()
 for(const e of q.stepEdits){
  if(!keys(e,['stepId','args','metrics'])||!identifier(e.stepId)||set.has(e.stepId)||
   (!q.syncCurrentValues&&e.args===undefined&&e.metrics===undefined))return die('invalid_benchmark_revision')
  set.add(e.stepId)
 }
}
export class BenchmarkRevisions {
 readonly now:()=>number
 constructor(readonly store:ProfileStore,readonly capacity:()=>BenchmarkAdapterCapacity,readonly options:Options={}){this.now=options.now??Date.now}
 memberSourceIn(d:ProfileTx,q:Parameters<typeof memberSourceIn>[1]){return memberSourceIn(d,q,this.now())}
 readPodCoverageIn(d:ProfileTx,q:Parameters<typeof podCoverageIn>[1]){return podCoverageIn(d,q,this.now())}
 retestOriginIn(d:ProfileTx,q:Parameters<typeof affectedRetestOriginIn>[1]){return affectedRetestOriginIn(d,q,this.now())}
 resolveProposal(d:ProfileTx,selection:ProposalSelection,directory?:{selection:McpPlan;revision:number}){
  const cap=this.capacity()
  if(directory&&plannedBenchmarkProviderId(directory.selection,directory.revision)!==cap.providerId)throw Error('benchmark_plan_provider_mismatch')
  return resolveProposalBinding(d,selection)
 }
 previewProposalIn(d:ProfileTx,q:AdmissionInput){
  return makeAdmission(d,q,this.capacity,this.now(),this.options.parsers,this.options.canVerify).snapshotDigest
 }
 previewAdmission(q:AdmissionInput){return this.store.readTx(d=>this.previewAdmissionIn(d,q))}
 previewAdmissionIn(d:ProfileTx,q:AdmissionInput){
   const p=makeAdmission(d,q,this.capacity,this.now(),this.options.parsers,this.options.canVerify,true)
   return {snapshotDigest:p.snapshotDigest,binding:p.binding,steps:p.steps.map(({spec,intent})=>({stepName:spec.id,verification:spec.verification,targets:intent.targets})),required:p.cells.reduce((n,group,i)=>n+(p.steps[i]?.spec.mandatory?group.length:0),0)}
 }
 admit(q:AdmissionApply,guard?:(d:ProfileTx)=>void){
  return this.store.writeTx(d=>this.admitIn(d,q,guard))
 }
 /** Used by the authenticated domain producer in its owner-command transaction. */
 admitIn(d:ProfileTx,q:AdmissionApply,guard?:(d:ProfileTx)=>void){
  const {snapshotDigest,requestKey,...input}=q
  if(!sha(snapshotDigest))return die('invalid_benchmark_preview')
  const now=this.now()
   if(guard)guard(d)
   else if(d.prepare('SELECT 1 FROM benchmark_plan_previews WHERE task_id=?').get(input.taskId))throw Error('benchmark_preview_card_required')
   return command(d,requestKey,'benchmark_admit',q,now,()=>{
   // Move the draft shell to the runnable queue only with the authenticated
   // card, atomically with preflight + run insertion. A failure rolls it back.
   if(guard)d.prepare("UPDATE tasks SET status='active',status_reason='queued',updated_at=? WHERE id=? AND status='waiting_user' AND status_reason='approval_required' AND control_intent='run'").run(now,input.taskId)
   const p=makeAdmission(d,input,this.capacity,now,this.options.parsers,this.options.canVerify)
   if(p.snapshotDigest!==snapshotDigest)return die('stale_benchmark_admission_preview')
   const runId=randomUUID(),steps=new Map(p.steps.map(s=>[s.spec.id,randomUUID()]))
   d.prepare('INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(runId,input.taskId,input.targetRef,p.binding.profileId,p.binding.version,now,now)
   d.prepare('INSERT INTO benchmark_run_bindings VALUES(?,?,?,?,?,?)')
    .run(runId,p.binding.generation,p.binding.defaultEpoch,p.snapshotDigest,JSON.stringify(p.binding),now)
   for(const [i,s] of p.steps.entries()){
    const id=steps.get(s.spec.id)!
    d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,depends_on_json,params_json,parser_version,mandatory,status) VALUES(?,?,?,?,?,?,?,'queued')")
     .run(id,runId,s.spec.id,JSON.stringify(s.spec.dependsOn.map(k=>steps.get(k)!)),JSON.stringify(s),s.spec.parserVersion,s.spec.mandatory?1:0)
    for(const c of p.cells[i]??[]){
     const json=JSON.stringify(c.rule)
     d.prepare('INSERT INTO benchmark_plan_cells(cell_id,run_id,step_id,step_name,scope_kind,target_ref,mandatory,required_rule_json) VALUES(?,?,?,?,?,?,?,?)')
      .run(digestId('cell',id,c.targetRef),runId,id,s.spec.id,s.spec.scopeKind,c.targetRef,s.spec.mandatory?1:0,json)
     if(s.spec.mandatory)d.prepare('INSERT INTO benchmark_coverage_baselines VALUES(?,?,?,?,?)').run(input.taskId,s.spec.id,c.targetRef,json,now)
    }
   }
   return {runId,revision:1,controlRevision:1,steps:[...steps].map(([stepName,stepId])=>({stepName,stepId}))}
  })
 }
 private revision(d:ProfileTx,q:RevisionInput,now:number,previewOnly=false){
  edits(q)
  const gen=allowed(d),t=task(d,q.taskId),r=run(d,q.taskId,q.runId)
  if(gen!==r.generation)return die('benchmark_recovery_fence')
  const rows=d.prepare("SELECT step_id,status,operation_id,revision FROM benchmark_steps WHERE run_id=? ORDER BY step_id").all(q.runId)
  const plan=d.prepare('SELECT plan_id FROM action_plans WHERE task_id=?').get(q.taskId)
  const holds=plan?d.prepare('SELECT m.hold_id FROM action_reservations r JOIN action_reservation_members m USING(reservation_id) WHERE r.plan_id=? ORDER BY m.hold_id').all(plan.plan_id!):[]
  const discount=plan&&holds.length?{planId:String(plan.plan_id),holdIds:holds.map(h=>String(h.hold_id))}:undefined
  // Freeze the entire dispatch boundary, not only the rows being edited.
  const committed=d.prepare("SELECT operation_id,step_id,provider_id,request_key,params_digest FROM ops_operations WHERE task_id=? AND kind IN ('benchmark_run','action') ORDER BY operation_id").all(q.taskId)
  const changes=q.stepEdits.map(edit=>{
   const item=d.prepare('SELECT * FROM benchmark_steps WHERE run_id=? AND step_id=?').get(q.runId,edit.stepId)
   if(!item||item.status!=='queued'||item.operation_id!==null||committed.some(o=>o.step_id===edit.stepId))
    return die('benchmark_step_committed')
   const old=JSON.parse(String(item.params_json)) as PersistedStep
   // Linking the same object ID after a component replacement cannot silently
   // authorize a different hardware configuration under an older task contract.
   const changed=d.prepare("SELECT 1 FROM asset_drift_events WHERE object_ref=? AND cause='hardware_changed' AND (observed_at>? OR created_at>?) LIMIT 1")
   const touched=[old.intent.targetRef,...old.intent.targets.flatMap(t=>[t.objectRef,...t.deviceRefs])]
   if(touched.some(ref=>Boolean(changed.get(ref,r.admitted_at!,r.admitted_at!))))return die('benchmark_original_binding_changed')
   const args=edit.args?benchmarkArgs({...old.args,...edit.args}):old.args
   for(const field of ['benchmark','device','mode','group_size'])if(args[field]!==old.args[field])return die('benchmark_contract_change_not_supported')
   const spec={...old.spec,args,metrics:edit.metrics?metricRules(edit.metrics):old.spec.metrics}
   const next=buildStep(d,spec,old.intent.targetRef,old.intent.scope,old.intent.targets,this.capacity,now,discount)
   // Synchronization is explicit; it updates verified facts, never silently substitutes hardware or a provider.
   if(old.frozen){
    if(!next.frozen||next.frozen.providerId!==old.frozen.providerId||next.frozen.providerRevision!==old.frozen.providerRevision||
      next.frozen.targets.some((target,i)=>target.physicalKey!==old.frozen?.targets[i]?.physicalKey||
        benchmarkDigest(target.devices)!==benchmarkDigest(old.frozen?.targets[i]?.devices??null)))return die('benchmark_original_binding_changed')
    if(!q.syncCurrentValues&&old.frozen.inventoryDigest!==next.frozen.inventoryDigest)return die('benchmark_inventory_sync_required')
   }else unlockedPhysicalLeaves(d,old.intent.targets.map(a=>a.objectRef))
   const cells=collectCells(d,next)
   const change={stepId:edit.stepId,revision:Number(item.revision),next,cells}
   if(!previewOnly)return change
   // Compare with the accepted run in this read transaction, never with a
   // mutable profile or with user-entered form fields. Not part of the write.
   const previous=new Map(d.prepare('SELECT target_ref,required_rule_json FROM benchmark_plan_cells WHERE step_id=? AND active=1')
    .all(edit.stepId).map(row=>[String(row.target_ref),benchmarkDigest(JSON.parse(String(row.required_rule_json)))]))
   const changedTargets=cells.filter(c=>previous.get(c.targetRef)!==benchmarkDigest(c.rule)).map(c=>c.targetRef)
   return {...change,before:{args:old.args,inventoryDigest:old.frozen?.inventoryDigest??null},changedTargets}
  })
  const originalInstruction=q.originalInstruction??String(t.requirements??'')
  const snapshotDigest=benchmarkDigest({originalInstruction,task:[t.id,t.revision,t.control_revision],run:[r.run_id,r.revision,r.control_revision,r.generation,r.binding_json],
   rows,committed,changes:changes.map(c=>[c.stepId,c.revision,c.next.spec,c.next.frozen?.inventoryDigest??null,c.cells])})
  return {changes,snapshotDigest,revision:Number(r.revision),originalInstruction}
 }
 previewRevision(q:RevisionInput){return this.store.readTx(d=>this.revision(d,q,this.now(),true))}
 reviseAccepted(q:RevisionApply){
  return this.store.writeTx(d=>this.reviseIn(d,q))
 }
 reviseIn(d:ProfileTx,q:RevisionApply){
  const {snapshotDigest,requestKey,...input}=q
  if(!sha(snapshotDigest))return die('invalid_benchmark_preview')
  const now=this.now()
  return command(d,requestKey,'benchmark_revise',q,now,()=>{
   const p=this.revision(d,input,now)
   if(p.snapshotDigest!==snapshotDigest)return die('stale_benchmark_revision_preview')
   for(const c of p.changes){
    d.prepare("UPDATE benchmark_steps SET params_json=?,revision=revision+1 WHERE step_id=? AND status='queued' AND operation_id IS NULL")
     .run(JSON.stringify(c.next),c.stepId)
    for(const cell of c.cells){
     if(d.prepare('UPDATE benchmark_plan_cells SET required_rule_json=? WHERE step_id=? AND target_ref=? AND active=1')
       .run(JSON.stringify(cell.rule),c.stepId,cell.targetRef).changes!==1)return die('benchmark_plan_cell_missing')
    }
   }
   d.prepare('UPDATE benchmark_runs SET revision=revision+1,updated_at=? WHERE run_id=?').run(now,q.runId)
   return {runId:q.runId,revision:p.revision+1}
  })
 }
 dispatchControl(q:GateInput){
  if(!keys(q,['taskId','runId','paused','expectedControlRevision','requestKey'])||!identifier(q.taskId)||!identifier(q.runId)||typeof q.paused!=='boolean'||!token(q.expectedControlRevision))return die('invalid_benchmark_dispatch_control')
  const now=this.now()
  return this.store.writeTx(d=>command(d,q.requestKey,'benchmark_control',q,now,()=>{
   const gen=allowed(d);task(d,q.taskId);const r=run(d,q.taskId,q.runId)
   if(r.control_revision!==q.expectedControlRevision)return die('stale_control_revision')
   if(r.generation!==gen&&!q.paused)return die('benchmark_recovery_fence')
   if(r.dispatch_paused===(q.paused?1:0))return {runId:q.runId,paused:q.paused,controlRevision:Number(r.control_revision)}
   // Run revision also changes (including pause->resume ABA); M6's final send fence already observes it.
   d.prepare('UPDATE benchmark_runs SET dispatch_paused=?,control_revision=control_revision+1,revision=revision+1,updated_at=? WHERE run_id=?')
    .run(q.paused?1:0,now,q.runId)
   return {runId:q.runId,paused:q.paused,controlRevision:Number(r.control_revision)+1}
  }))
 }
 skipStep(q:SkipInput){
  if(!keys(q,['taskId','runId','stepId','expectedRevision','reason','requestKey'])||!identifier(q.taskId)||!identifier(q.runId)||
   !identifier(q.stepId)||!token(q.expectedRevision)||!nonempty(q.reason))return die('invalid_benchmark_skip')
  const now=this.now()
  return this.store.writeTx(d=>command(d,q.requestKey,'benchmark_skip',q,now,()=>{
   const gen=allowed(d);task(d,q.taskId);const r=run(d,q.taskId,q.runId)
   if(gen!==r.generation||r.revision!==q.expectedRevision)return die('stale_benchmark_revision')
   const s=d.prepare("SELECT * FROM benchmark_steps WHERE run_id=? AND step_id=? AND status='queued' AND operation_id IS NULL").get(q.runId,q.stepId)
   if(!s||d.prepare("SELECT 1 FROM ops_operations WHERE kind IN ('benchmark_run','action') AND step_id=?").get(q.stepId))return die('benchmark_step_committed')
   d.prepare('UPDATE benchmark_plan_cells SET active=0 WHERE step_id=? AND active=1').run(q.stepId)
   d.prepare("UPDATE benchmark_steps SET status='skipped',revision=revision+1 WHERE step_id=?").run(q.stepId)
   d.prepare('UPDATE benchmark_runs SET revision=revision+1,updated_at=? WHERE run_id=?').run(now,q.runId)
   return {runId:q.runId,stepId:q.stepId,revision:q.expectedRevision+1,reason:q.reason}
  }))
 }
 getDispatchRequest(taskId:string,stepId:string):DispatchRequest {
  if(!identifier(taskId)||!identifier(stepId))return die('invalid_benchmark_dispatch')
  return this.store.readTx(d=>{
   const gen=allowed(d),t=task(d,taskId)
   const s=d.prepare(`SELECT s.*,r.revision AS run_revision,r.dispatch_paused,b.generation FROM benchmark_steps s
    JOIN benchmark_runs r USING(run_id) JOIN benchmark_run_bindings b USING(run_id) WHERE s.step_id=? AND r.task_id=?`).get(stepId,taskId)
   if(!s||s.status!=='queued'||s.operation_id!==null||s.generation!==gen||s.dispatch_paused!==0||t.status!=='active'||t.control_intent!=='run')
    return die('benchmark_step_not_dispatchable')
   if((JSON.parse(String(s.depends_on_json)) as string[]).some(dep=>d.prepare('SELECT status FROM benchmark_steps WHERE step_id=? AND run_id=?').get(dep,s.run_id!)?.status!=='completed'))
    return die('benchmark_dependency_unsatisfied')
   const p=JSON.parse(String(s.params_json)) as PersistedStep
   if(!p.frozen||p.intent.verification!=='auto_verifiable')return die('benchmark_not_automatically_verifiable')
   return {taskId,stepId,requestKey:digestId('dispatch',gen,taskId,stepId),generation:gen,taskRevision:Number(t.revision),
    controlRevision:Number(t.control_revision),runRevision:Number(s.run_revision),stepRevision:Number(s.revision),frozen:p.frozen}
  })
 }
}
