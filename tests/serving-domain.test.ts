import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {LedgerRemote} from '../packages/plugin-cluster-ledger/src/index.ts'
import {readBenchOriginal} from '../packages/plugin-cluskit-ops/src/coverage-history.ts'
import {coverageReport,maintenanceFenceIn} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {statSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {IncidentRemote,ServingRemote} from '../packages/plugin-cluskit-ops/src/qualification-remote.ts'
import {afterEach,expect,it} from 'vitest'
import type {OpsStore} from '../packages/plugin-ops-store/src/index.ts'
import type {Sql} from '../packages/plugin-ops-store/src/db.ts'
import {HealthMonitor} from '../packages/plugin-cluskit-ops/src/health-monitor.ts'
import {Incidents,type IncidentMutation} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {ServingService} from '../packages/plugin-cluskit-ops/src/serving-service.ts'
import {markPodAcceptanceStale} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {servingFixture} from './fixtures/serving-domain.ts'
const clean:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const f of clean.splice(0).reverse())await f()})
async function fixture(...args:Parameters<typeof servingFixture>){const f=await servingFixture(...args);clean.push(f.close);return f}
type Fixture=Awaited<ReturnType<typeof fixture>>
it('does not attach missing or late incident handoffs to an unrelated accepted delivery',async()=>{
 const f=await fixture()
 const q={sessionId:'owner-session',scopeKind:'node' as const,targetRef:f.targetRef,benchmarkTaskId:f.benchmarkTaskId,
  deliveryId:f.accepted.deliveryId,deliveryRevision:f.accepted.revision,profileId:f.profile.profileId,expectedBindingRevision:1,expectedGeneration:1}
 expect(()=>f.service.prepare({...q,requestKey:'missing-incident-handoff',incidentHandoffKey:'missing'})).toThrow('incident_requalification_required')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM serving_plans').get()!.n)).toBe(0)
 const normal=f.prepare()
 expect(()=>f.service.prepare({...q,requestKey:'late-incident-handoff',incidentHandoffKey:'missing'})).toThrow('incident_requalification_conflict')
 expect(f.status(normal.servingPlanId).state).toBe('awaiting_nhc')
 expect(business(f)).toHaveLength(0)
})
const business=(f:Fixture,name?:string)=>f.calls().filter(c=>name?c.name===name:['nhc','clusops_online','clusops_offline','business_probe','scheduler_probe'].includes(c.name))
function preview(f:Fixture,id:string,kind:'online'|'compensate'='online'){
 const s=f.status(id)
 try {
  return f.service.preview({sessionId:'owner-session',servingPlanId:id,expectedRevision:s.revision,expectedControlRevision:s.controlRevision,expectedGeneration:s.generation,expectedBindingRevision:1,requestKey:'preview:'+id+':'+kind+':'+s.controlRevision,kind})
 }catch(error){
  if(error instanceof Error&&error.message==='serving_nhc_pending')throw new Error(error.message+' '+JSON.stringify({reason:s.reason,state:s.state,calls:business(f,'nhc')}),{cause:error})
  throw error
 }
}
function approve(f:Fixture,id:string,p:ReturnType<typeof preview>){
 const q={sessionId:'owner-session',servingPlanId:id,domainPreviewId:p.domainPreviewId,decision:'approve' as const}
 expect(f.service.approve({...q,requestKey:'approve-1:'+p.domainPreviewId,confirmationPhase:1})).toMatchObject({decision:'confirm_required'})
 expect(f.service.approve({...q,requestKey:'approve-2:'+p.domainPreviewId,confirmationPhase:2})).toMatchObject({decision:'approve'})
}
function finalizeRequest(f:Fixture,id:string,key:string,s=f.status(id)){
 const c=s.completion!;return {...c.ownerCAS,sessionId:'owner-session',servingPlanId:id,expectedGeneration:c.expectedGeneration,expectedRevision:c.expectedRevision,expectedPlanRevision:c.expectedPlanRevision,requestKey:key}
}
async function dispatchAndObserve(f:Fixture,id:string){
 await f.domain.effects.tick()
 const operations=f.db.readTx(d=>d.prepare('SELECT operation_id FROM serving_steps WHERE serving_plan_id=? AND operation_id IS NOT NULL').all(id))
 for(const op of operations)await f.domain.effects.reconcile(String(op.operation_id))
 await f.tick()
 return f.status(id)
}
for(const scope of ['node','pod'] as const)it('qualifies '+scope+' with real benchmark originals, then verifies exact serving members and releases only after stable business evidence',async()=>{
 const f=await fixture(scope)
 expect(f.service.options().profiles).toMatchObject([{profileId:'serving-local',ready:true}])
 f.store.controlPlane!.role='ui'
 const prepared=f.prepare(),id=prepared.servingPlanId
 expect(prepared.state).toBe('awaiting_nhc')
 await f.tick();expect(business(f)).toEqual([])
 expect(()=>preview(f,id)).toThrow(/nhc|ready/u)
 f.store.controlPlane!.role='embedded';await f.tick();expect(business(f,'nhc')).toHaveLength(1)
 const p=preview(f,id);expect(business(f,'clusops_online')).toHaveLength(0)
 approve(f,id,p);expect(business(f,'clusops_online')).toHaveLength(0)
 const observed=await dispatchAndObserve(f,id)
 expect(business(f,'clusops_online')).toHaveLength(f.nodes.length)
 expect(observed.members.every(m=>m.applied==='applied'&&m.observed==='serving'),JSON.stringify({state:observed.state,reason:observed.reason,members:observed.members,calls:f.calls(),ops:f.db.readTx(d=>d.prepare("SELECT operation_id,effect_state,last_poll_error,remote_job_id FROM ops_operations WHERE kind='action'").all())})).toBe(true)
 expect(observed.members.every(m=>!m.verified)).toBe(true)
 expect(f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets').all()).every(a=>a.lifecycle_state==='pending_delivery')).toBe(true)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(f.nodes.length)
 f.advance(1200);await f.tick();const stable=f.status(id)
 expect(stable.members.every(m=>m.verified)).toBe(true)
 expect(stable.state).not.toBe('activated')
 const finish=finalizeRequest(f,id,'finalize',stable),finished=f.service.finalize(finish)
 expect(finished).toMatchObject({released:true});expect(f.service.finalize(finish)).toEqual(finished)
 expect(f.status(id).state).toBe('activated')
 expect(f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets').all()).every(a=>a.lifecycle_state==='in_service')).toBe(true)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(0)
 const incidents=new Incidents(f.store,{run:async()=>{throw Error('no NHC needed for this negative fixture')},verify:()=>{throw Error('no NHC needed')}})
 const incident=incidents.create({targetRef:f.nodes[0]!,requestKey:'incident-after-activation',expectedGeneration:1,
  taskId:f.store.tasks.createTask('owner-session','新事故','incident')})
 const recovery={sessionId:'owner-session',servingPlanId:id,incidentId:incident.incidentId}
 expect(f.service.recoveryReference(recovery)).toMatchObject({historical:true,servingPlanId:id})
 expect(()=>f.service.incidentRecoveryEvidence(recovery)).toThrow('incident_fresh_serving_recovery_required')
 expect(incidents.detail(incident.incidentId)).toMatchObject({stepNo:1,status:'open'})
 await f.domain.effects.tick();expect(business(f,'clusops_online')).toHaveLength(f.nodes.length)
},30000)
function retestFor(result:ReturnType<import('../packages/plugin-cluskit-ops/src/serving-service.ts').ServingService['incidentRecoveryStatus']>){
 return 'retest' in result?result.retest:undefined
}
async function retainedIncident(compensation=false,scope:'node'|'pod'='node',replacement=false){
 const f=await fixture(scope,{stabilityWindowMs:100,compensation}),first=f.prepare().servingPlanId
 await f.tick();approve(f,first,preview(f,first));await dispatchAndObserve(f,first)
 await new Promise(r=>setTimeout(r,125));await f.tick();f.service.finalize(finalizeRequest(f,first,'initial-finish'))
 const incidents=new Incidents(f.store,{run:q=>f.nhc.run({...q,expiresWithinMs:1000}),verify:verifyNhcEvidence},f.clock.now)
 const incident=incidents.create({targetRef:f.nodes[0]!,requestKey:'new-incident',expectedGeneration:1,
  taskId:f.store.tasks.createTask('owner-session','需重新资格验收的事故','incident')})
 const rq=(i:{incidentId:string;revision:number},key:string):IncidentMutation=>({incidentId:i.incidentId,expectedRevision:i.revision,expectedGeneration:1,requestKey:key})
 f.identity.recordBatch({batchId:'incident-counter',observations:f.observations.map(o=>({...o,sampledAt:f.clock.now()}))})
 const obs=f.db.readTx(d=>d.prepare('SELECT observation_id FROM discovery_observations WHERE object_ref=? ORDER BY sampled_at DESC LIMIT 2').all(f.nodes[0]!)).map(o=>String(o.observation_id))
 const observed=incidents.advance({...rq(incident,'incident-observe'),stepNo:2,note:'保存支持及复核原件',observationIds:obs})
 const reviewed=incidents.addHypothesis({...rq(observed,'incident-hypothesis'),summary:'独立复核后重新验证',supportingObservationIds:[obs[0]!],counterObservationIds:[obs[1]!]})
 const maintained=incidents.advance({...rq(reviewed,'incident-maintenance'),stepNo:3,note:'记录人工维护',confirmedHypothesisId:reviewed.hypotheses[0]!.hypothesisId})
 await new Promise(r=>setTimeout(r,10));f.setMode({})
 const beforeCheck=replacement?incidents.recordReplacement({...rq(maintained,'change-part'),note:'现场已更换组件，复核后再决策'}):maintained
 if(replacement){
  await new Promise(r=>setTimeout(r,5))
  f.identity.recordBatch({batchId:'physical-change-proof',observations:f.observations.map(o=>({...o,sampledAt:f.clock.now()}))})
  await new Promise(r=>setTimeout(r,5))
  f.setMode({})
 }
 const checked=await incidents.recheck({...rq(beforeCheck,'incident-recheck'),note:'独立复检'})
 expect(checked.stepNo).toBe(5)
 const query={sessionId:'owner-session',incidentId:incident.incidentId}
 const lookup={sessionId:'owner-session',targetRef:f.nodes[0]!,benchmarkTaskId:f.benchmarkTaskId,expectedGeneration:1}
 expect(f.service.incidentRecoveryStatus(query)).toMatchObject({required:true,supported:true,handoffRetained:false,canRetain:true,serving:null})
 expect(()=>f.service.incidentRecoveryStatus({...query,sessionId:'unowned'})).toThrow('assistant_scope_denied')
 expect(retestFor(f.service.incidentRecoveryStatus(query))).toBeUndefined()
 const handoff=incidents.retainRequalification({...rq(checked,'requalify-owner'),sessionId:'owner-session'})
 expect(f.service.incidentRecoveryStatus(query)).toMatchObject({handoffRetained:true,canRetain:false,serving:null})
 expect(f.service.requalificationCandidate(lookup)).toBeNull()
 expect(()=>f.service.requalificationCandidate({...lookup,expectedGeneration:2})).toThrow('stale_recovery_generation')
 const closeInput={...rq(checked,'close-verified'),sessionId:'owner-session',servingPlanId:first,note:'独立实际准入已核验'}
 expect(()=>incidents.closeAfterServing(closeInput,f.service)).toThrow('incident_fresh_serving_recovery_required')
 const relapse=async()=>{
  const monitor=new HealthMonitor(f.store,f.nhc,incidents,f.clock.now)
  const q={targetRef:f.nodes[0]!,category:'nhc',onUnhealthy:'open_incident',intervalMs:30000,freshnessMs:120000,
   unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1} as const
  const saved=monitor.save({...q,previewDigest:monitor.preview(q).previewDigest,requestKey:'save-rule'})
  const rule=monitor.setEnabled({ruleId:saved.ruleId,expectedRevision:saved.revision,expectedGeneration:1,requestKey:'enable-rule',enabled:true,previewDigest:saved.previewDigest})
  for(const health of ['unhealthy','healthy']){
   // Keep the domain on the benchmark witness's actual clock for any later retest.
   await new Promise(r=>setTimeout(r,1));f.setMode({nhcHealth:health})
   monitor.sampleNow({ruleId:rule.ruleId,expectedRevision:rule.revision,expectedGeneration:1,requestKey:'sample-'+health})
   await monitor.tick()
  }
  expect(monitor.list().episodes[0]).toMatchObject({incidentId:incident.incidentId,physicalKey:handoff.physicalKey,state:'resolved'})
  await monitor.close()
 }
 return {f,first,incidents,incident,rq,checked,query,lookup,handoff,closeInput,relapse}
}
it('commits the retained incident in one owner decision without test or admission',async()=>{
 const {f,query}=await retainedIncident(),lifecycle=f.getAssetLifecycle(),status=()=>f.service.incidentRecoveryStatus(query)
 const calls=f.calls().length,step=retestFor(status())!
 expect(step).toMatchObject({fromState:'maintenance',targetState:'debugging'})
 const q={objectRef:step.objectRef,targetState:step.targetState,expectedTopologyRevision:step.expectedTopologyRevision,
  expectedGeneration:step.expectedGeneration,expectedRevision:step.expectedRevision,evidenceRef:step.evidenceRef,
  requestKey:'incident-group',reason:'本人核对本次复检交接的一组台账变更'}
 expect(()=>lifecycle.apply({...q,expectedRevision:q.expectedRevision+1})).toThrow('stale_asset_revision')
 expect(()=>lifecycle.apply({...q,expectedGeneration:q.expectedGeneration+1})).toThrow('stale_recovery_generation')
 expect(()=>lifecycle.apply({...q,evidenceRef:q.evidenceRef+'other'})).toThrow('stale_incident_retake')
 expect(()=>lifecycle.apply({...q,expectedTopologyRevision:q.expectedTopologyRevision+1})).toThrow('stale_topology_revision')
 expect(()=>lifecycle.apply({...q,targetState:'pending_review'})).toThrow('stale_incident_retake')
 expect(()=>lifecycle.apply({...q,evidenceRef:step.evidenceId})).toThrow('lifecycle_transition_denied')
 const guest=Object.assign(Object.create(LedgerRemote.prototype),{ctx:{invocation:{peer:{principal:{kind:'model'}}}}})
 expect(()=>guest.applyLifecycle(q)).toThrow('ledger_owner_required')
 expect(()=>f.service.incidentRecoveryStatus({...query,sessionId:'not-this-assistant'})).toThrow('assistant_scope_denied')
 const result=lifecycle.apply(q)
 expect(result.changed).toEqual(['pending_review','pending_debug','debugging'].map((toState,n)=>({
  objectRef:step.objectRef,fromState:['maintenance','pending_review','pending_debug'][n],toState,revision:step.expectedRevision+1+n})))
 expect(retestFor(status())).toBeUndefined()
 f.advance(1500)
 expect(lifecycle.apply(q)).toEqual(result)
 expect(()=>lifecycle.apply({...q,reason:'异参'})).toThrow('request_key_conflict')
 expect(f.calls().length).toBe(calls)
 expect(status().serving).toBeNull()
},15000)
it('withdraws the retake on stop and refuses the original intent before any ledger edge',async()=>{
 const {f,query}=await retainedIncident()
 const step=retestFor(f.service.incidentRecoveryStatus(query))!
 const snapshot=()=>f.db.readTx(d=>['ops_assets','asset_transitions','asset_lifecycle_receipts'].map(table=>d.prepare('SELECT * FROM '+table).all()))
 const before=snapshot()
 f.db.writeTx(d=>d.prepare("UPDATE tasks SET control_intent='stop',control_revision=control_revision+1 WHERE id=?").run(step.taskId))
 expect(retestFor(f.service.incidentRecoveryStatus(query))).toBeUndefined()
 expect(()=>f.getAssetLifecycle().apply({...step,requestKey:'stopped-retake',reason:'已停止的任务'})).toThrow('stale_incident_retake')
 expect(snapshot()).toEqual(before)
},15000)
it('leaves no partial exits if evidence expires before the last transaction check',async()=>{
 const {f,query,incidents,rq,checked}=await retainedIncident()
 const snapshot=()=>f.db.readTx(d=>['ops_assets','asset_transitions','asset_lifecycle_receipts'].map(table=>d.prepare('SELECT * FROM '+table).all()))
 const before=snapshot(),step=retestFor(f.service.incidentRecoveryStatus(query))!
 // Throw immediately before edge two or three via the injected clock.
 // Reaching either call proves the preceding receipt was already written.
 for(const failAt of [3,4]){
  let calls=0
  const interrupted=new Lifecycle(f.store,()=>{if(++calls===failAt)throw Error('fixture_stop');return f.clock.now()})
  expect(()=>interrupted.apply({...step,requestKey:'interrupted',reason:'中途停止'})).toThrow('fixture_stop')
  expect(snapshot()).toEqual(before)
 }
 let timeReads=0
 const apply=new Lifecycle(f.store,()=>++timeReads<5?f.clock.now():step.expiresAt)
 expect(()=>apply.apply({...step,requestKey:'late-check',reason:'最后核验前恰好过期'})).toThrow('healthy_nhc_evidence_required')
 expect(timeReads).toBe(5)
 expect(snapshot()).toEqual(before)
 f.advance(1500)
 const next=await incidents.recheck({...rq(checked,'after-expiry'),note:'仍在维护，可重新获取独立复检'})
 expect(next.rechecks.at(-1)?.outcome).toBe('healthy')
 incidents.retainRequalification({...rq(next,'after-expiry-retained'),sessionId:'owner-session'})
 const fresh=retestFor(f.service.incidentRecoveryStatus(query))!
 expect(fresh.evidenceRef).not.toBe(step.evidenceRef)
 expect(()=>f.getAssetLifecycle().apply({...step,requestKey:'late-again',reason:'不可借用新复检'})).toThrow('stale_incident_retake')
 expect(snapshot()).toEqual(before)
},15000)
it('cannot commit a reviewed group after an intervening relapse, even after a new healthy sample',async()=>{
 const {f,query,relapse}=await retainedIncident(),step=retestFor(f.service.incidentRecoveryStatus(query))!
 const before=f.db.readTx(d=>d.prepare('SELECT * FROM asset_lifecycle_receipts').all())
 await relapse()
 expect(retestFor(f.service.incidentRecoveryStatus(query))).toBeUndefined()
 expect(()=>f.getAssetLifecycle().apply({...step,requestKey:'after-relapse',reason:'旧预览'})).toThrow('stale_incident_retake')
 expect(f.db.readTx(d=>d.prepare('SELECT * FROM asset_lifecycle_receipts').all())).toEqual(before)
},15000)
it('does not offer a retained incident transition after an unknown recheck result',async()=>{
 const {f,query,checked,rq}=await retainedIncident(),step=retestFor(f.service.incidentRecoveryStatus(query))!
 expect(step?.fromState).toBe('maintenance')
 const unavailable=new Incidents(f.store,{run:async()=>{throw Error('unavailable')},verify:verifyNhcEvidence},f.clock.now)
 const result=await unavailable.recheck({...rq(checked,'recheck-lost'),note:'未收到新的独立复检回执'})
 expect(result.rechecks.at(-1)?.outcome).toBe('unknown')
 expect(retestFor(f.service.incidentRecoveryStatus(query))).toBeUndefined()
 expect(()=>f.getAssetLifecycle().apply({...step,requestKey:'missing-current-recheck',reason:'旧复检不可重用'})).toThrow('stale_incident_retake')
},15000)
it('hides stale incident decisions and rejects original clicks after the recheck window',async()=>{
 const {f,query}=await retainedIncident(),lifecycle=f.getAssetLifecycle()
 const step=retestFor(f.service.incidentRecoveryStatus(query))!
 expect(step?.fromState).toBe('maintenance')
 f.advance(1500)
 expect(retestFor(f.service.incidentRecoveryStatus(query))).toBeUndefined()
 expect(()=>lifecycle.apply({...step,requestKey:'expired-retake',reason:'过期复检'})).toThrow('stale_incident_retake')
},15000)
async function retestIncident({f,lookup,handoff}:Awaited<ReturnType<typeof retainedIncident>>){
 const lifecycle=f.getAssetLifecycle()
 for(const targetState of ['pending_review','pending_debug','debugging'] as const){
  const row=f.db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(f.targetRef)!)
  lifecycle.apply({objectRef:f.targetRef,targetState,requestKey:'retake:'+targetState,reason:'主人要求重新进行资格验收',
   expectedRevision:Number(row.revision),expectedGeneration:1,...targetState==='pending_review'?{evidenceRef:handoff.evidenceId}:{}})
 }
 await new Promise(r=>setTimeout(r,10))
 f.identity.recordBatch({batchId:'requalify-discovery',observations:f.observations.map(o=>({...o,sampledAt:f.clock.now()}))})
 const newQualification=await f.qualifyAgain()
 const request={sessionId:'owner-session',scopeKind:'node' as const,targetRef:f.targetRef,
  benchmarkTaskId:newQualification.benchmarkTaskId,deliveryId:newQualification.accepted.deliveryId,deliveryRevision:newQualification.accepted.revision,
  profileId:f.profile.profileId,expectedBindingRevision:1,expectedGeneration:1,requestKey:'prepare-recovered-serving'}
 return {request,lookup:{...lookup,benchmarkTaskId:newQualification.benchmarkTaskId}}
}
// Observe both committed and rolled-back attempts, not just final row counts.
function recoveryEffects(f:Fixture){
 return {changes:f.db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n),
  calls:f.calls().length,benchmarkBytes:statSync(join(f.home,'tasks','bench-calls.jsonl')).size}
}
function expectCurrentRetest(h:Awaited<ReturnType<typeof retainedIncident>>,request:Awaited<ReturnType<typeof retestIncident>>['request']){
 const {f,handoff}=h
 expect(request.benchmarkTaskId).not.toBe(f.benchmarkTaskId)
 expect(request.deliveryId).not.toBe(f.accepted.deliveryId)
 const row=f.db.readTx(d=>d.prepare(`SELECT a.physical_key,b.generation,p.task_id FROM pod_acceptance_bases b
  JOIN pod_deliveries p USING(delivery_id) JOIN ops_assets a ON a.object_ref=p.pod_ref
  JOIN runtime_state r ON r.singleton=1 AND r.recovery_generation=b.generation
  WHERE b.delivery_id=? AND b.revision=? AND p.pod_ref=?`).get(request.deliveryId,request.deliveryRevision,handoff.targetRef))
 expect(row).toMatchObject({physical_key:handoff.physicalKey,generation:handoff.generation,task_id:request.benchmarkTaskId})
}
it('rejects a retained incident handoff after relapse before maintenance exit, then accepts fresh proof only',async()=>{
 const h=await retainedIncident(),{f,relapse,incidents,rq,checked}=h
 await relapse()
 const before=recoveryEffects(f)
 expect(()=>incidents.retainRequalification({...rq(checked,'repeat-proof'),sessionId:'owner-session'})).toThrow('independent_recheck_required')
 await expect(retestIncident(h)).rejects.toThrow('independent_recheck_required')
 expect(f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(f.targetRef)!.lifecycle_state)).toBe('maintenance')
 expect(recoveryEffects(f)).toEqual(before)
 f.setMode({nhcHealth:'healthy'})
 const fresh=await incidents.recheck({...rq(checked,'incident-recheck-new'),note:'复发后独立复检'})
 expect(fresh.stepNo).toBe(5)
 const handoff=incidents.retainRequalification({...rq(fresh,'requalify-fresh'),sessionId:'owner-session'})
 expect(handoff).toMatchObject({physicalKey:h.handoff.physicalKey,incidentId:h.handoff.incidentId,generation:h.handoff.generation})
 expect(handoff.evidenceId).not.toBe(h.handoff.evidenceId)
 expect(handoff.recheckAttemptId).not.toBe(h.handoff.recheckAttemptId)
 const {request,lookup}=await retestIncident({...h,handoff})
 expectCurrentRetest(h,request)
 expect(f.service.requalificationCandidate(lookup)).toMatchObject({incidentHandoffKey:'requalify-fresh'})
 const after=recoveryEffects(f)
 expect(()=>f.service.prepare({...request,incidentHandoffKey:'requalify-owner'})).toThrow('incident_requalification_required')
 expect(recoveryEffects(f)).toEqual(after)
 expect(f.service.prepare({...request,incidentHandoffKey:'requalify-fresh'}).state).toBe('awaiting_nhc')
 expect(f.calls()).toHaveLength(after.calls)
 expect(business(f,'clusops_online')).toHaveLength(1)
},30000)
it('rejects a retained incident handoff when relapse follows an accepted retest but precedes serving preparation',async()=>{
 const h=await retainedIncident(),{f,relapse}=h
 const {request,lookup}=await retestIncident(h)
 expect(f.service.requalificationCandidate(lookup)).toMatchObject({incidentHandoffKey:'requalify-owner'})
 await relapse()
 expectCurrentRetest(h,request)
 const before=recoveryEffects(f)
 expect(()=>f.service.prepare({...request,incidentHandoffKey:'requalify-owner'})).toThrow('incident_requalification_required')
 expect(f.service.requalificationCandidate(lookup)).toBeNull()
 expect(recoveryEffects(f)).toEqual(before)
 expect(business(f,'clusops_online')).toHaveLength(1)
},30000)
for(const stage of ['preview','approved','committed','verified','unknown','offline'] as const)it('fences incident relapse after '+stage+' while preserving original effects and compensation',async()=>{
 const h=await retainedIncident(true),{f,relapse}=h
 const {request}=await retestIncident(h)
 const id=f.service.prepare({...request,incidentHandoffKey:'requalify-owner'}).servingPlanId
 const holds=()=>f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)
 await f.tick()
 const proposal=preview(f,id)
 if(stage==='preview'){
  await relapse()
  expect(()=>approve(f,id,proposal)).toThrow('independent_recheck_required')
  expect(business(f,'clusops_online')).toHaveLength(1)
  return
 }
 approve(f,id,proposal)
 if(stage==='approved'){
  await relapse();await f.domain.effects.tick();await f.tick()
  expect(business(f,'clusops_online')).toHaveLength(1)
  expect(f.status(id).members[0]?.operationId).toBeNull()
 }else if(stage==='committed'){
  const a=f.domain.authority,entry=a.ready()[0]!
  const ready=await f.gateway.prepareServingAction(a.prepareApproved(entry.actionMandateId),a)
  const operation=a.commitApproved(entry,ready.validateIn)
  expect(operation.fresh).toBe(true)
  await relapse()
  expect(()=>ready.start(operation.permit!)).toThrow('independent_recheck_required')
  expect(business(f,'clusops_online')).toHaveLength(1)
  expect(holds()).toBe(1)
  expect(f.db.readTx(d=>d.prepare("SELECT wire_at FROM action_transport_attempts WHERE operation_id=? AND phase='start'").get(operation.operationId)?.wire_at)).toBeNull()
 }else if(stage==='verified'){
  await dispatchAndObserve(f,id);f.advance(125);await f.tick()
  const finish=finalizeRequest(f,id,'finish-after-relapse')
  expect(f.status(id).completion?.ready).toBe(true)
  await relapse()
  expect(()=>f.service.finalize(finish)).toThrow('independent_recheck_required')
  expect(f.status(id).completion?.ready).toBe(false)
  expect(holds()).toBe(1)
 }else if(stage==='offline'){
  const node=f.observations[0]!.address
  f.setMode({unhealthyProbe:[node]});await dispatchAndObserve(f,id)
  approve(f,id,preview(f,id,'compensate'))
  f.setMode({unknownStart:[node],unknownLookup:[node]})
  const unknown=await dispatchAndObserve(f,id)
  expect(unknown.members[0]?.applied).toBe('unknown')
  await relapse();expect(holds()).toBe(1)
  f.setMode({unknownStart:[],unknownLookup:[]})
  await f.domain.effects.reconcile(String(unknown.members[0]!.operationId!));f.advance(125);await f.tick()
  expect(business(f,'clusops_offline')).toHaveLength(1)
  expect(f.service.finalize(finalizeRequest(f,id,'release-prior-offline'))).toMatchObject({released:true})
  expect(holds()).toBe(0)
 }else{
  const node=f.observations[0]!.address
  f.setMode({unknownStart:[node],unknownLookup:[node]})
  const unknown=await dispatchAndObserve(f,id)
  expect(unknown.members[0]?.applied).toBe('unknown')
  await relapse();expect(holds()).toBe(1)
  expect(business(f,'clusops_offline')).toHaveLength(0)
  f.setMode({unknownStart:[],unknownLookup:[],unhealthyProbe:[node]})
  await f.domain.effects.reconcile(String(unknown.members[0]!.operationId!));await f.tick()
  expect(f.status(id).members[0]?.applied).toBe('applied')
  expect(business(f,'clusops_online')).toHaveLength(2)
  expect(business(f,'clusops_offline')).toHaveLength(0)
  approve(f,id,preview(f,id,'compensate'))
  await dispatchAndObserve(f,id);f.advance(125);await f.tick()
  expect(business(f,'clusops_offline')).toHaveLength(1)
  expect(f.service.finalize(finalizeRequest(f,id,'release-offline'))).toMatchObject({released:true})
  expect(holds()).toBe(0)
 }
 expect(f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(f.targetRef)!.lifecycle_state)).toBe('pending_delivery')
},30000)
for(const mode of ['owner','private','unsigned','unknown','unavailable'] as const)
it('requalifies the exact incident target, activates on fresh independent wire evidence and closes only that incident: '+mode,async()=>{
 const h=await retainedIncident(),{f,first,incidents,incident,checked,query,handoff,closeInput}=h
 const {request,lookup}=await retestIncident(h)
 const current=(taskId:string)=>f.db.readTx(d=>coverageReport(d,{taskId,targetRef:f.targetRef,now:f.clock.now()}))
 const old=current(f.benchmarkTaskId).required.cells[0]!.historical_observation!,oldSha=old.originalSha256
 const original=()=>f.db.readTx(tx=>readBenchOriginal(tx,old.resultId))
 const originalBefore=original()
 expect(originalBefore.sha256).toBe(oldSha)
 expect(oldSha).toMatch(/^[0-9a-f]{64}$/u)
 expect(current(f.benchmarkTaskId).ready).toBe(false)
 expect(current(lookup.benchmarkTaskId).ready).toBe(true)
 const candidate=f.service.requalificationCandidate(lookup)
 expect(candidate).toMatchObject({incidentHandoffKey:'requalify-owner',incidentId:incident.incidentId})
 expect(f.service.requalificationCandidate({...lookup,targetRef:'unrelated'})).toBeNull()
 expect(()=>f.service.prepare(request)).toThrow('incident_requalification_required')
 const oldExpiry=f.db.readTx(d=>Number(d.prepare('SELECT expires_at FROM nhc_evidences WHERE evidence_id=?').get(handoff.evidenceId)!.expires_at))
 f.advance(1200)
 expect(f.clock.now()).toBeGreaterThan(oldExpiry)
 const next=f.service.prepare({...request,incidentHandoffKey:candidate!.incidentHandoffKey}).servingPlanId
 expect(next).not.toBe(first)
 const recovery={sessionId:'owner-session',servingPlanId:next,incidentId:incident.incidentId},close={...closeInput,servingPlanId:next,
  note:mode==='private'?'复核 /tmp/private-note.log':closeInput.note}
 const submit=(request:unknown,kind='owner')=>IncidentRemote.prototype.closeAfterServing.call({
  ctx:{invocation:{peer:{principal:{kind}}},cluskitOps:{incidents,serving:f.service}},
 } as unknown as IncidentRemote,request)
 const events=()=>f.db.readTx(d=>d.prepare('SELECT * FROM incident_recovery_review_events').all())
 expect(()=>incidents.closeAfterServing(close,f.service)).toThrow()
 await f.tick();approve(f,next,preview(f,next));await dispatchAndObserve(f,next)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 expect(()=>incidents.closeAfterServing(close,f.service)).toThrow()
 await new Promise(r=>setTimeout(r,125));await f.tick();f.service.finalize(finalizeRequest(f,next,'finalize-recovery'))
 expect(f.service.incidentRecoveryStatus(query).serving).toMatchObject({servingPlanId:next,activatedAt:expect.any(Number)})
 expect(f.service.incidentRecoveryEvidence(recovery)).toMatchObject({incidentId:incident.incidentId,servingPlanId:next,closesIncident:false,evidenceRefs:[expect.any(String),expect.any(String)]})
 const effectCount=()=>f.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)
 const effectsBefore=effectCount()
 expect(()=>f.service.requestIncidentRecoveryRefresh({...recovery,requestKey:'read-needlessly',expectedGeneration:1})).toThrow('incident_recovery_already_verified')
 f.advance(10001)
 expect(f.service.incidentRecoveryStatus(query).serving).toBeNull()
 expect(()=>incidents.closeAfterServing(close,f.service)).toThrow('incident_fresh_serving_recovery_required')
 const retry={...recovery,requestKey:'recovery-read-1',expectedGeneration:1}
 expect(()=>f.service.requestIncidentRecoveryRefresh({...retry,sessionId:'unowned'})).toThrow('assistant_scope_denied')
 const receipt=f.service.requestIncidentRecoveryRefresh(retry)
 expect(f.service.requestIncidentRecoveryRefresh(retry)).toEqual(receipt)
 expect(f.service.incidentRecoveryStatus(query).refresh).toMatchObject({state:'pending',servingPlanId:next})
 expect(()=>f.service.requestIncidentRecoveryRefresh({...retry,requestKey:'other-while-pending'})).toThrow('incident_recovery_refresh_pending')
 f.store.controlPlane!.role='ui'
 const reads=business(f,'scheduler_probe').length
 await f.tick()
 expect(business(f,'scheduler_probe')).toHaveLength(reads)
 f.store.controlPlane!.role='embedded'
 f.setMode({unhealthyProbe:[f.observations[0]!.address],wrongIdentity:mode==='unknown'})
 await f.tick()
 expect(f.service.incidentRecoveryStatus(query).serving).toBeNull()
 expect(()=>incidents.closeAfterServing(close,f.service)).toThrow('incident_fresh_serving_recovery_required')
 expect(f.service.incidentRecoveryStatus(query).refresh?.state).toBe(mode==='unknown'?'unknown':'failed')
 f.setMode({unhealthyProbe:[],wrongIdentity:true});f.advance(125)
 f.service.requestIncidentRecoveryRefresh({...retry,requestKey:'recovery-read-wrong-identity'})
 await f.tick()
 expect(f.service.incidentRecoveryStatus(query).refresh?.state).toBe('unknown')
 expect(()=>incidents.closeAfterServing(close,f.service)).toThrow('incident_fresh_serving_recovery_required')
 f.setMode({wrongIdentity:false});f.advance(125)
 f.service.requestIncidentRecoveryRefresh({...retry,requestKey:'recovery-read-2'})
 await f.restartService();await f.tick()
 expect(f.service.incidentRecoveryStatus(query).serving).toBeNull()
 f.advance(125);await f.tick()
 expect(f.service.incidentRecoveryStatus(query).serving).toMatchObject({servingPlanId:next})
 expect(f.service.incidentRecoveryStatus(query).refresh?.state).toBe('verified')
 expect(effectCount()).toBe(effectsBefore)

 expect(()=>incidents.closeAfterServing(closeInput,f.service)).toThrow('incident_fresh_serving_recovery_required')
 expect(()=>f.db.writeTx(d=>{
  d.prepare(`INSERT INTO incident_commands VALUES('fake-close',?,'close',?,?,?,?,?)`)
   .run(incident.incidentId,'0'.repeat(64),checked.revision+1,1,JSON.stringify({recovery:{servingPlanId:first}}),f.clock.now())
  d.prepare("UPDATE incidents SET status='closed',revision=revision+1,updated_at=? WHERE incident_id=?").run(f.clock.now(),incident.incidentId)
 })).toThrow('invalid_incident_transition')
 expect(()=>submit(close,'guest')).toThrow('benchmark_owner_required')
 expect(()=>submit({...close,principalKind:'owner'})).toThrow('invalid_benchmark_request')
 expect(()=>submit({...close,expectedGeneration:2})).toThrow('stale_recovery_generation')
 expect(()=>submit({...close,sessionId:'elsewhere'})).toThrow('assistant_scope_denied')
 expect(()=>submit({...close,incidentId:'unrelated'})).toThrow('incident_not_found')
 expect(()=>submit(closeInput)).toThrow('incident_fresh_serving_recovery_required')
 expect(events()).toHaveLength(0)
 if(mode==='unavailable')f.db.writeTx(d=>d.exec("CREATE TEMP TRIGGER fail_review BEFORE INSERT ON incident_recovery_review_events BEGIN SELECT RAISE(ABORT,'fixture_event_unavailable'); END"))
 if(mode==='owner'){
  const write=f.store.writeTx
  try{
   f.store.writeTx=fn=>f.db.writeTx(tx=>{
    fn(tx)
    expect(tx.prepare('SELECT count(*) n FROM incident_recovery_review_events').get()!.n).toBe(1)
    throw Error('before_owner_commit')
   })
   expect(()=>submit(close)).toThrow('before_owner_commit')
  }finally{f.store.writeTx=write}
  expect(incidents.detail(incident.incidentId).status).not.toBe('closed')
  expect(events()).toEqual([])
 }
 const commits:unknown[]=[]
 const stop=f.db.onWriteCommit(()=>{commits.push([incidents.detail(incident.incidentId).status,events().length]);return undefined})
 const closed=mode==='unsigned'?incidents.closeAfterServing(close,f.service):submit(close)
 stop()
 expect(commits).toEqual([['closed',mode==='owner'?1:0]])
 expect(submit(close)).toEqual(closed)
 expect(events()).toHaveLength(mode==='owner'?1:0)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM experience_candidates').get()!.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM skill_proposals').get()!.n)).toBe(0)
 expect(closed).toMatchObject({status:'closed',finalLifecycle:'in_service'})
 expect(incidents.closeAfterServing(close,f.service)).toEqual(closed)
 expect(current(f.benchmarkTaskId).ready).toBe(false)
 expect(current(f.benchmarkTaskId).required.cells[0]?.historical_observation?.originalSha256).toBe(oldSha)
 expect(original()).toEqual(originalBefore)
 expect(current(lookup.benchmarkTaskId).ready).toBe(true)
 expect(()=>incidents.closeAfterServing({...close,note:'不同命令不得复用同一个键'},f.service)).toThrow('request_key_conflict')
 const stored=f.db.readTx(d=>d.prepare("SELECT detail_json FROM incident_commands WHERE request_key='close-verified' AND action='close'").get()!)
 expect(JSON.parse(String(stored.detail_json))).toMatchObject({lifecycle:'in_service',recovery:{servingPlanId:next,lifecycleReceiptId:expect.any(String)}})
 expect(business(f,'clusops_online')).toHaveLength(2)
 if(mode!=='owner')return
 const event=events()[0]!,encoded=JSON.stringify(event)
 const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
 expect(event).toMatchObject({kind:'incident_recovery_review',generation:1,binding_revision:1,
  event_key:digest(['incident-recovery-event-v1',close.requestKey]),
  physical_key_sha256:digest(['physical',handoff.physicalKey]),
  source_sha256:expect.stringMatching(/^[0-9a-f]{64}$/),trigger_sha256:expect.stringMatching(/^[0-9a-f]{64}$/)})
 expect(event.trigger_sha256).toBe(digest(['incident-review-trigger-v1',event.event_key,event.kind,event.version,event.close_digest,
  event.generation,event.binding_revision,event.assistant_sha256,event.physical_key_sha256,event.asset_revision,
  event.contract_revision,event.contract_sha256,event.control_revision,event.source_sha256,event.created_at]))
 expect(encoded).not.toContain(handoff.physicalKey)
 for(const raw of [close.note,close.requestKey,incident.incidentId,f.observations[0]!.address,'recovery-read-wrong-identity',next])
  expect(encoded).not.toContain(raw)
 expect(()=>f.db.writeTx(d=>d.exec('DELETE FROM incident_recovery_review_events'))).toThrow(/immutable_incident_review_event/)
 expect(()=>f.db.writeTx(d=>d.exec('UPDATE incident_recovery_review_events SET generation=2'))).toThrow(/immutable_incident_review_event/)
 expect(()=>f.db.writeTx(d=>d.exec('REPLACE INTO incident_recovery_review_events SELECT * FROM incident_recovery_review_events'))).toThrow(/immutable_incident_review_event/)
 expect(()=>f.db.writeTx(d=>d.exec("REPLACE INTO incident_commands(rowid,request_key,incident_id,action,input_digest,revision,generation,detail_json,saved_at) SELECT rowid,'changed',incident_id,action,input_digest,revision,generation,detail_json,saved_at FROM incident_commands WHERE request_key='close-verified'"))).toThrow(/immutable_incident_review_event/)
 expect(events()).toEqual([event])
 // B11 reads only the already committed, owner-closed recovery. No model,
 // registry, new business read or authorization is involved in the draft.
 const {incidentRetrospectiveIn}=await import('../packages/plugin-rsi-eval/src/incident-retrospective.ts')
 f.db.readTx(db=>{
  const changes=()=>db.prepare('SELECT total_changes() n').get()!.n
  const before=changes(),ref={...query,expectedGeneration:1,expectedRevision:closed.revision,expectedBindingRevision:1}
  const draft=incidentRetrospectiveIn(db,ref,'owner')
  expect(draft).toMatchObject({kind:'incident_recovery_review',scope:'node',generation:1,sourceSha256:expect.stringMatching(/^[a-f0-9]{64}$/)})
  expect(draft!.body).toContain('业务探针失败')
  expect(draft!.sourceSha256).toBe(event.source_sha256)
  for(const raw of [close.note,close.requestKey,incident.incidentId,f.observations[0]!.address,'recovery-read-wrong-identity'])
   expect(JSON.stringify(draft)).not.toContain(raw)
  expect(incidentRetrospectiveIn(db,{...ref,expectedSourceSha256:draft!.sourceSha256},'owner')).toEqual(draft)
  expect(incidentRetrospectiveIn(db,{...ref,expectedSourceSha256:'0'.repeat(64)},'owner')).toBeNull()
  expect(incidentRetrospectiveIn(db,{...ref,expectedRevision:checked.revision},'owner')).toBeNull()
  expect(incidentRetrospectiveIn(db,{...ref,expectedGeneration:2},'owner')).toBeNull()
  expect(incidentRetrospectiveIn(db,{...ref,expectedBindingRevision:2},'owner')).toBeNull()
  expect(incidentRetrospectiveIn(db,{...ref,sessionId:'unowned'},'owner')).toBeNull()
  expect(incidentRetrospectiveIn(db,ref,'guest')).toBeNull()
  expect(changes()).toBe(before)
 })
 const {assertIncidentConsumption}=await import('./helpers/incident-review-consumption.ts')
 await assertIncidentConsumption(f,[close.note,close.requestKey,incident.incidentId,handoff.physicalKey,f.observations[0]!.address,next])
 const {assertIncidentPreview}=await import('./helpers/incident-review-preview.ts')
 await assertIncidentPreview(f,incident.incidentId,closed.revision,[close.note,close.requestKey,incident.incidentId,handoff.physicalKey,f.observations[0]!.address,next])
},30000)
it('keeps one successful member and one original-key unknown distinct without a second Start or false POD activation',async()=>{
 const f=await fixture('pod');f.setMode({unknownStart:[f.observations[1]!.address],unknownLookup:[f.observations[1]!.address]})
 const {servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));const s=await dispatchAndObserve(f,id)
 expect(business(f,'clusops_online')).toHaveLength(2)
 expect(s.members.find(m=>m.objectRef===f.nodes[0])).toMatchObject({applied:'applied',observed:'serving'})
 expect(s.members.find(m=>m.objectRef===f.nodes[1])).toMatchObject({applied:'unknown',verified:false})
 expect(()=>f.service.finalize(finalizeRequest(f,id,'no-false-finalize',s))).toThrow()
 await f.domain.effects.tick();expect(business(f,'clusops_online')).toHaveLength(2)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(2)
 expect(f.db.readTx(d=>d.prepare('SELECT stage FROM pod_deliveries WHERE delivery_id=?').get(f.accepted.deliveryId)!.stage)).toBe('accepted')
 const original=s.members.find(m=>m.objectRef===f.nodes[1])!.operationId!
 f.setMode({unknownStart:[],unknownLookup:[]});await f.domain.effects.reconcile(String(original));f.advance(150);await f.tick();f.advance(1200);await f.tick()
 expect(f.status(id).members.every(m=>m.applied==='applied'&&m.verified)).toBe(true)
 expect(business(f,'clusops_online')).toHaveLength(2)
},30000)
it('retains real serving observation and reservation when the business probe fails without compensation authorization',async()=>{
 const f=await fixture();f.setMode({unhealthyProbe:[f.observations[0]!.address]})
 const {servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));const s=await dispatchAndObserve(f,id)
 expect(s.state).toBe('review_required');expect(s.members[0]).toMatchObject({applied:'applied',observed:'serving',verified:false})
 expect(s.canPreviewCompensation).toBe(false)
 expect(()=>preview(f,id,'compensate')).toThrow(/compensation/u)
 expect(business(f,'clusops_offline')).toEqual([])
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
},30000)
it('rechecks drift after an independent NHC is already in flight and sends zero serving Start',async()=>{
 const f=await fixture();f.setMode({holdNhc:true});const {servingPlanId:id}=f.prepare(),pending=f.tick()
 await expect.poll(()=>business(f,'nhc').length,{timeout:5000,interval:20}).toBe(1)
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.targetRef,Date.now()+1,'configuration_changed'))
 f.setMode({holdNhc:false});await pending
 expect(f.status(id).state).toBe('review_required')
 expect(business(f,'clusops_online')).toEqual([])
 expect(()=>preview(f,id)).toThrow()
},15000)
it('blocks an explicitly missing business profile and a revoked NHC source without substituting scheduler or local health',async()=>{
 const f=await fixture(),unconfigured=new ServingService(f.store,f.nhc,f.gateway,[])
 expect(unconfigured.options().profiles).toEqual([])
 expect(()=>unconfigured.prepare({sessionId:'owner-session',scopeKind:'node',targetRef:f.targetRef,benchmarkTaskId:f.benchmarkTaskId,deliveryId:f.accepted.deliveryId,deliveryRevision:1,profileId:'no-probe',expectedBindingRevision:1,expectedGeneration:1,requestKey:'missing-probe'})).toThrow(/profile|probe/u)
 await unconfigured.close()
 const {servingPlanId:id}=f.prepare(),source=f.nhc.source()!
 f.nhc.unbindSource({requestKey:'withdraw-nhc',expectedGeneration:1,sourceRevision:source.revision})
 await f.tick();expect(f.status(id).state).toBe('review_required');expect(business(f)).toEqual([])
},15000)
it('uses a new explicitly approved offline Operation for failed business validation and never repeats the successful online effect',async()=>{
 const f=await fixture('node',{compensation:true});f.setMode({unhealthyProbe:[f.observations[0]!.address]})
 const {servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));await dispatchAndObserve(f,id)
 expect(f.status(id).state).toBe('review_required');expect(business(f,'clusops_offline')).toEqual([])
 expect(f.status(id).canPreviewCompensation).toBe(true)
 const compensation=preview(f,id,'compensate');approve(f,id,compensation)
 f.setMode({unknownStart:[f.observations[0]!.address],unknownLookup:[f.observations[0]!.address]})
 const unknown=await dispatchAndObserve(f,id)
 expect(unknown.canPreviewCompensation).toBe(false)
 expect(unknown.members[0]).toMatchObject({applied:'unknown',observed:'serving',verified:false})
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 const originalOffline=unknown.members[0]!.operationId!
 f.setMode({unknownStart:[],unknownLookup:[]});await f.domain.effects.reconcile(String(originalOffline));f.advance(150);await f.tick()
 const compensated=f.status(id)
 expect(business(f,'clusops_online')).toHaveLength(1);expect(business(f,'clusops_offline')).toHaveLength(1)
 expect(compensated.members[0]).toMatchObject({applied:'applied',observed:'offline',verified:true})
 expect(compensated.canPreviewCompensation).toBe(false)
 expect(compensated.state).not.toBe('activated')
 expect(f.db.readTx(d=>d.prepare("SELECT kind,operation_id FROM serving_steps ORDER BY rowid").all())).toEqual([{kind:'online',operation_id:expect.any(String)},{kind:'offline',operation_id:expect.any(String)}])
 expect(f.service.finalize(finalizeRequest(f,id,'finalize-compensation',compensated))).toMatchObject({released:true})
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT stage FROM pod_deliveries WHERE delivery_id=?').get(f.accepted.deliveryId)!.stage)).toBe('accepted')
 expect(f.status(id).state).toBe('review_required')
},30000)
it('restores the durable stability window after domain restart and restarts a stale observation gap without silently verifying it',async()=>{
 const f=await fixture(),{servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));await dispatchAndObserve(f,id)
 expect(f.status(id).members[0]!.verified).toBe(false)
 await f.restartService();f.advance(11000);await f.tick()
 expect(f.status(id).members[0]!.verified).toBe(false)
 expect(business(f,'clusops_online')).toHaveLength(1)
 f.advance(1200);await f.tick()
 expect(f.status(id).members[0]!.verified).toBe(true)
 expect(business(f,'clusops_online')).toHaveLength(1)
},30000)
for(const drift of ['ttl','stop','probe_schema'] as const)it('sends zero new serving wire after approved '+drift+' drift and retains the accepted scope',async()=>{
 const f=await fixture(),{servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id))
 if(drift==='ttl')f.advance(300001)
 else if(drift==='stop'){const s=f.status(id);f.service.control({sessionId:'owner-session',servingPlanId:id,expectedRevision:s.revision,expectedControlRevision:s.controlRevision,expectedGeneration:s.generation,requestKey:'stop-before-start',intent:'stop'})}
 else{f.setMode({untyped:true});await f.gateway.syncTools(f.conn)}
 await f.domain.effects.tick();await f.tick()
 expect(business(f,'clusops_online')).toEqual([]);expect(business(f,'clusops_offline')).toEqual([])
 expect(f.db.readTx(d=>d.prepare('SELECT stage FROM pod_deliveries WHERE delivery_id=?').get(f.accepted.deliveryId)!.stage)).toBe('accepted')
 expect(f.status(id).state).toBe(drift==='stop'?'cancelled':'review_required')
},15000)
it('rejects a real MCP read-only tool without the explicitly reviewed business probe output contract',async()=>{
 const f=await fixture();f.setMode({untyped:true});await f.gateway.syncTools(f.conn)
 expect(f.service.options().profiles[0]!.ready).toBe(false)
 expect(()=>f.prepare()).toThrow()
 expect(business(f)).toEqual([])
},15000)
it('keeps a proven failed admission separate from unknown and observes any partial external serving without accepting it',async()=>{
 const f=await fixture();f.setMode({failOnline:[f.observations[0]!.address]})
 const {servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));const s=await dispatchAndObserve(f,id)
 expect(business(f,'nhc')).toHaveLength(1);expect(business(f,'clusops_online')).toHaveLength(1)
 expect(s.state).toBe('review_required')
 expect(s.members[0]).toMatchObject({applied:'failed',observed:'serving',verified:false})
 expect(()=>f.service.finalize(finalizeRequest(f,id,'failed-not-verified',s))).toThrow()
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
},15000)

it('converges the original completed serving plan after the local tail receipt write fails, without repeating admission or releasing twice',async()=>{
 const f=await fixture(),{servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));await dispatchAndObserve(f,id);f.advance(1200);await f.tick()
 const frozen=finalizeRequest(f,id,'torn-final-receipt'),original=f.store.writeTx
 let interrupted=false
 f.store.writeTx=((fn:(tx:Sql)=>unknown)=>original(tx=>fn({...tx,prepare(sql:string){const q=tx.prepare(sql);if(!sql.startsWith('INSERT INTO serving_owner_receipts'))return q;return {...q,run(...args:Parameters<typeof q.run>){if(args[1]==='finalize'&&!interrupted){interrupted=true;throw Error('fixture_final_receipt_write_failed')}return q.run(...args)}}}}))) as OpsStore['writeTx']
 try{expect(()=>f.service.finalize(frozen)).toThrow('fixture_final_receipt_write_failed')}finally{f.store.writeTx=original}
 expect(interrupted).toBe(true);expect(f.status(id).state).toBe('activated')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(0)
 expect(f.service.finalize(frozen)).toMatchObject({released:true})
 await f.domain.effects.tick();expect(business(f,'clusops_online')).toHaveLength(1)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_reservation_releases r JOIN action_reservations a USING(reservation_id) JOIN serving_action_adoptions s ON s.plan_id=a.plan_id WHERE s.serving_plan_id=?').get(id)!.n)).toBe(1)
},15000)

it('requires fresh scheduler and probe independently when a newer probe would otherwise hide an expired scheduler observation',async()=>{
 const f=await fixture(),{servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));await dispatchAndObserve(f,id);f.advance(1200);await f.tick()
 expect(f.status(id).members[0]!.verified).toBe(true)
 f.advance(1000);f.setMode({schedulerObservedOffset:-500,probeObservedOffset:-200});await f.tick()
 const proven=f.status(id),frozen=finalizeRequest(f,id,'scheduler-expired',proven)
 expect(proven.members[0]!.verified).toBe(true)
 const samples=f.db.readTx(d=>d.prepare('SELECT kind,max(observed_at) at FROM serving_observations WHERE serving_plan_id=? GROUP BY kind').all(id))
 const scheduler=Number(samples.find(s=>s.kind==='scheduler')!.at),probe=Number(samples.find(s=>s.kind==='probe')!.at)
 expect(probe-scheduler).toBe(300)
 f.advance(9600)
 const stale=f.status(id)
 expect(stale.members[0]!.verified).toBe(false)
 expect(()=>f.service.finalize(frozen)).toThrow()
 expect(f.db.readTx(d=>d.prepare('SELECT stage FROM pod_deliveries WHERE delivery_id=?').get(f.accepted.deliveryId)!.stage)).toBe('accepted')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 expect(business(f,'clusops_online')).toHaveLength(1);expect(business(f,'clusops_offline')).toEqual([])
},15000)

it('cannot use healthy business samples to bridge a gap in scheduler observations',async()=>{
 const f=await fixture(),{servingPlanId:id}=f.prepare();await f.tick();approve(f,id,preview(f,id));await dispatchAndObserve(f,id)
 f.advance(3000);f.setMode({schedulerObservedOffset:-1500});await f.tick()
 const initial=f.status(id)
 expect(initial.members[0]!.verified).toBe(true)
 f.advance(9400);f.setMode({schedulerObservedOffset:0});await f.tick()
 const gap=f.status(id)
 expect(gap.members[0]).toMatchObject({verifiedHistorical:true,verified:false})
 expect(gap.completion?.ready).toBe(false)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 f.advance(1300);await f.tick()
 expect(f.status(id).members[0]!.verified).toBe(true)
 expect(business(f,'clusops_online')).toHaveLength(1)
},30000)
it.each([['node',false],['pod',false],['node',true],['pod',true]] as const)('B05 ordered handoff %s replacement=%s keeps historical cells and requires fresh qualification',async(scope,replacement)=>{
 const {f,lookup,query,handoff}=await retainedIncident(false,scope,replacement)
 const taskId=f.benchmarkTaskId,targetRef=f.targetRef,sessionId='owner-session'
 const stats=()=>f.db.readTx(d=>Object.fromEntries(['benchmark_runs','benchmark_plan_previews','ops_operations','action_owner_commands','action_mandates','physical_holds','action_reservation_releases','serving_plans','tasks'].map(t=>[t,Number(d.prepare('SELECT count(*) n FROM '+t).get()!.n)])))
 const runId=f.db.readTx(d=>String(d.prepare('SELECT run_id FROM benchmark_runs WHERE task_id=?').get(taskId)!.run_id))
 f.db.readTx(d=>{
  const blocked=maintenanceFenceIn(d,taskId)
  expect(blocked(runId,handoff.targetRef,handoff.physicalKey)).toBe(true)
  expect(blocked(runId,handoff.targetRef,'different-key')).toBe(false)
  expect(blocked('different-run',handoff.targetRef,handoff.physicalKey)).toBe(false)
 })
 const initial=stats(),lifecycle=f.getAssetLifecycle(),wires=f.calls().length
 const coverage=()=>f.db.readTx(d=>coverageReport(d,{taskId,targetRef,now:f.clock.now()}))
 const allChanges=()=>f.db.readTx(d=>Number(d.prepare('SELECT total_changes() n').get()!.n))
 const dock=new DockDataService(f.store,{coverage,revisions:f.domain.revisions,pollOperation:async()=>{throw Error('must not poll')},readOriginal:()=>{throw Error('must not fetch')}})
 for(const state of ['maintenance','pending_review','pending_debug','debugging'] as const){
  if(state!=='maintenance'){
   const a=f.db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(handoff.targetRef)!)
   lifecycle.apply({objectRef:handoff.targetRef,targetState:state,requestKey:'move-'+state,expectedRevision:Number(a.revision),reason:'明确复检后阶段',expectedGeneration:1,...state==='pending_review'?{evidenceRef:handoff.evidenceId}:{}})
  }
  const before=allChanges()
  expect(f.service.incidentRecoveryStatus(query)).toMatchObject({required:true,handoffRetained:true,canRetain:false,serving:null})
  expect(f.service.requalificationCandidate(lookup)).toBeNull()
  const report=coverage(),view=dock.coverage({sessionId,taskId})
  expect(view.retestPreview).toBeUndefined()
  if(scope==='pod'){
   const one={total:2,passed:1,cells:[{stepName:'hpl',targetRef:handoff.targetRef}]}
   expect(view.podImpact).toEqual({required:one,planned:one,executable:false})
  }else expect(view.podImpact).toBeUndefined()
  expect(report.required.total).toBe(f.nodes.length);expect(report.planned.total).toBe(f.nodes.length)
  expect(report.required.cells.find(c=>c.targetRef===handoff.targetRef)?.historical_observation?.originalSha256).toMatch(/^[a-f0-9]{64}$/u)
  if(state==='maintenance'||state==='pending_review')expect(report.ready).toBe(false)
  for(const denominator of [report.required,report.planned]){
   expect(denominator.cells.find(c=>c.targetRef===handoff.targetRef)).toMatchObject({status:'review_required',reason:'stale_evidence',passed:false})
   for(const sibling of f.nodes.slice(1))expect(denominator.cells.find(c=>c.targetRef===sibling)).toMatchObject({status:'current',passed:true})
  }
  const expected=f.nodes.length-1
  const records=f.db.readTx(d=>d.prepare(`SELECT
    (SELECT count(*) FROM asset_drift_events WHERE object_ref=?) drift,
    (SELECT count(*) FROM pod_delivery_invalidations WHERE target_ref=?) invalidations,
    (SELECT count(*) FROM physical_holds WHERE released_at IS NULL) active,
    (SELECT count(*) FROM serving_owner_receipts WHERE kind='incident_requalification_handoff') handoffs,
    (SELECT stage FROM pod_deliveries WHERE task_id=?) delivery`).get(handoff.targetRef,handoff.targetRef,taskId))
  expect(records).toMatchObject({active:0,handoffs:1})
  console.log(JSON.stringify({scope,replacement,state,records,required:report.required.passed,planned:report.planned.passed,ready:report.ready,seed:!!view.retestPreview,counts:stats(),newWires:f.calls().length-wires}))
  expect(()=>f.db.readTx(d=>f.domain.revisions.retestOriginIn(d,{sessionId,profileId:'serving-qualified',version:1,targetRef,retest:{taskId,expectedGeneration:1,basisDigest:report.basisDigest}}))).toThrow('benchmark_retest_scope_changed')
  expect(allChanges()).toBe(before)
  await f.domain.effects.tick()
  expect(stats()).toEqual(initial)
  expect(f.calls().length).toBe(wires)
  expect.soft({state,required:report.required.passed,planned:report.planned.passed,ready:report.ready})
    .toEqual({state,required:expected,planned:expected,ready:false})
 }
})
it.each(['other-serial','moved-address'] as const)('withholds an incident handoff when the requalified node identity no longer matches: %s',async mode=>{
 const h=await retainedIncident(),{f,query}=h
 const {lookup,request}=await retestIncident(h)
 const remote={ctx:{invocation:{peer:{principal:{kind:'owner'}}},cluskitOps:{serving:f.service}}} as unknown as ServingRemote
 const read=()=>ServingRemote.prototype.requalificationCandidate.call(remote,lookup)
 const candidate=read()
 expect(candidate).toMatchObject({incidentHandoffKey:'requalify-owner'})
 f.advance(5)
 const batchId='changed-endpoint'
 f.identity.recordBatch({batchId,observations:[{...f.observations[0]!,sampledAt:f.clock.now(),
  ...mode==='other-serial'?{serial:'B06-OTHER-SERIAL'}:{address:'192.0.2.198'}}]})
 if(mode==='other-serial'){
  const other=f.identity.admitBatch({batchId,previewDigest:f.identity.previewBatch(batchId).previewDigest,requestKey:'admit-other'}).items[0]!.objectRef
  expect(other).toBeTruthy()
  expect(other).not.toBe(f.targetRef)
 }
 const before=recoveryEffects(f)
 expect(f.service.incidentRecoveryStatus(query).handoffRetained).toBe(true)
 expect(read()).toBeNull()
 expect(()=>ServingRemote.prototype.prepare.call(remote,{...request,incidentHandoffKey:candidate!.incidentHandoffKey}))
  .toThrow(mode==='other-serial'?'benchmark_management_endpoint_conflict':'incident_requalification_required')
 expect(recoveryEffects(f)).toEqual(before)
})

function readImpact(f:Fixture,sessionId='owner-session'){
 const taskId=f.benchmarkTaskId,targetRef=f.targetRef
 const coverage=()=>f.db.readTx(d=>coverageReport(d,{taskId,targetRef,now:f.clock.now()}))
 const dock=new DockDataService(f.store,{coverage,revisions:f.domain.revisions,
  pollOperation:async()=>{throw Error('unexpected poll')},readOriginal:()=>{throw Error('unexpected fetch')}})
 const before=recoveryEffects(f)
 try{
  const view=dock.coverage({sessionId,taskId})
  expect(view.retestPreview).toBeUndefined()
  const current=coverage()
  expect(view.coverage).toMatchObject({ready:current.ready,basisDigest:current.basisDigest,
   required:{total:current.required.total,passed:current.required.passed},planned:{total:current.planned.total,passed:current.planned.passed}})
  return view.podImpact
 }finally{expect(recoveryEffects(f)).toEqual(before)}
}
it.each(['configuration_changed','hardware_changed','topology_changed'] as const)('T43 shows only affected POD cells after %s; preserves both denominators and never dispatches',async cause=>{
 const f=await fixture('pod'),member=f.nodes[1]!,before=recoveryEffects(f)
 expect(readImpact(f)).toBeUndefined()
 f.db.writeTx(d=>markPodAcceptanceStale(d,member,f.clock.now(),cause))
 const one={total:2,passed:1,cells:[{stepName:'hpl',targetRef:member}]}
 const expected={required:one,planned:one,executable:false}
 expect(readImpact(f)).toEqual(expected)
 expect(readImpact(f)).toEqual(expected)
 expect(()=>readImpact(f,'ordinary')).toThrow('assistant_scope_denied')
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.targetRef,f.clock.now(),'topology_changed'))
 const all={total:2,passed:0,cells:[...f.nodes].sort().map(targetRef=>({stepName:'hpl',targetRef}))}
 expect(readImpact(f)).toEqual({required:all,planned:all,executable:false})
 expect(recoveryEffects(f)).toMatchObject({calls:before.calls,benchmarkBytes:before.benchmarkBytes})
})
it.each([
 ["unknown","UPDATE ops_operations SET effect_state='unknown'"],
 ['quarantine','UPDATE runtime_state SET recovery_quarantine=1'],
 ['generation','UPDATE runtime_state SET recovery_generation=2']
] as const)('T43 withholds an unsettled or superseded review: %s',async(_mode,sql)=>{
 const f=await fixture('pod')
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.nodes[0]!,f.clock.now()))
 expect(readImpact(f)).toBeDefined()
 f.db.writeTx(d=>d.exec(sql))
 expect(readImpact(f)).toBeUndefined()
})
it('T43 does not transfer a POD review to another binding',async()=>{
 const f=await fixture('pod')
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.nodes[0]!,f.clock.now()))
 expect(readImpact(f)).toBeDefined()
 f.store.assistantIdentity!.rebind({sessionId:'owner-session',targetSessionId:'new-binding',expectedRevision:1,requestKey:'change-display',cutoff:1})
 expect(()=>readImpact(f)).toThrow('assistant_scope_denied')
 expect(readImpact(f,'new-binding')).toBeUndefined()
})
it('T43 withholds a review while a serving effect is unresolved and both original holds are still live',async()=>{
 const f=await fixture('pod')
 f.setMode({unknownStart:[f.observations[1]!.address],unknownLookup:[f.observations[1]!.address]})
 const {servingPlanId:id}=f.prepare()
 await f.tick();approve(f,id,preview(f,id))
 const s=await dispatchAndObserve(f,id)
 expect(s.members.some(m=>m.applied==='unknown')).toBe(true)
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.nodes[0]!,f.clock.now()))
 expect(readImpact(f)).toBeUndefined()
 expect(business(f,'clusops_online')).toHaveLength(2)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(2)
})
it('T43 never narrows a review from incomplete originals, even when the affected member is the other node',async()=>{
 const f=await fixture('pod'),taskId=f.benchmarkTaskId,sessionId='owner-session'
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.nodes[0]!,f.clock.now()))
 expect(readImpact(f)).toBeDefined()
 const before=recoveryEffects(f)
 f.db.readTx(d=>{
  // Fault injection on read only: the immutable bytes in ops.db remain intact.
  const other=d.prepare('SELECT result_id FROM benchmark_results WHERE object_ref=?').get(f.nodes[1]!)!.result_id
  const unreadable:Sql={...d,prepare(sql){
   const s=d.prepare(sql)
   return !sql.startsWith('SELECT a.original_bytes')?s:{...s,get(...args){
    return args[0]===other?{original_bytes:Buffer.from('wrong original')}:s.get(...args)
   }}
  }}
  const view=f.domain.revisions.readPodCoverageIn(unreadable,{sessionId,taskId})
  expect(view?.report.required.cells.find(c=>c.targetRef===f.nodes[1])?.historical_observation?.originalSha256).toBeNull()
  expect(view?.podImpact).toBeUndefined()
 })
 expect(recoveryEffects(f)).toEqual(before)
 expect(readImpact(f)).toBeDefined()
})
it('T43 does not reuse an already approved serving card after generation drift',async()=>{
 const f=await fixture('pod'),id=f.prepare().servingPlanId
 await f.tick()
 const p=preview(f,id)
 approve(f,id,p)
 const snapshot=()=>f.db.readTx(d=>({
  operations:d.prepare('SELECT operation_id FROM ops_operations ORDER BY operation_id').all(),
  holds:d.prepare('SELECT hold_id,released_at FROM physical_holds ORDER BY hold_id').all()
 }))
 const before=snapshot()
 f.db.writeTx(d=>{
  markPodAcceptanceStale(d,f.nodes[1]!,f.clock.now())
  d.prepare('UPDATE runtime_state SET recovery_generation=2 WHERE singleton=1').run()
 })
 expect(readImpact(f)).toBeUndefined()
 await f.domain.effects.tick()
 expect(business(f,'clusops_online')).toHaveLength(0)
 expect(snapshot()).toEqual(before)
})
