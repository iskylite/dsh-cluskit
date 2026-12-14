import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {BenchmarkProfiles,type ProfileSpec} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkRevisions,type AdmissionInput} from '../packages/plugin-cluskit-ops/src/revisions.ts'

const now=3_000_000, clock=()=>now
const files=new Set<OpsDatabase>()
afterEach(()=>{for(const d of files)d.close();files.clear()})
const cap={providerId:'bench:test',revision:1,available:true,maxNodes:8,maxDevices:10,maxConcurrentOperations:4,maxParallelism:8}
const parsers=new Set(['stream.v1','rccl.v1'])
function spec():ProfileSpec{return {steps:[
 {id:'stream',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'stream.v1',scopeKind:'node',nodeCount:1,deviceCount:0,
  concurrency:1,metrics:{bw:{unit:'GB/s',min:70}},weight:1,args:{benchmark:'stream',iterations:1},acceptanceEvidenceTtlMs:10000},
 {id:'hpl',dependsOn:['stream'],mandatory:true,verification:'auto_verifiable',parserVersion:'stream.v1',scopeKind:'node',nodeCount:1,deviceCount:0,
  concurrency:1,metrics:{score:{unit:'GFLOPS',min:85}},weight:1,args:{benchmark:'hpl',percent:0.01},acceptanceEvidenceTtlMs:10000}
]}}
function fixture(){
 const db=new OpsDatabase(':memory:',true);files.add(db)
 expect(db.schemaVersion()).toBeGreaterThanOrEqual(5)
 db.writeTx(d=>{
  d.exec("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES ('t','s','benchmark','test','active','queued',1,1), ('other','s','benchmark','test','active','queued',1,1)")
  d.exec("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node','node','node','physical:node','debugging',1,1)")
  d.exec("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('a','node','serial','SERIAL-17',0,1)")
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('obs','node','inband_ssh',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'192.0.2.17',serial:'SERIAL-17'}))
 })
 const profiles=new BenchmarkProfiles(db,parsers,clock),revisions=new BenchmarkRevisions(db,()=>cap,{parsers,now:clock})
 const publish=(id:string,props=spec(),baseVersion?:number)=>{
  const a=profiles.manageProfileDraft({profileId:id,name:id,spec:props,requestKey:'draft-'+id+'-'+(baseVersion??0),...(baseVersion?{baseVersion}:{})})
  return profiles.publishProfile({draftId:a.draftId,expectedRevision:a.revision,requestKey:'publish-'+id+'-'+(baseVersion??0)})
 }
 const selection=(taskId='t'):AdmissionInput=>({taskId,targetRef:'node',bindings:spec().steps.map(s=>({stepName:s.id,targets:[{objectRef:'node',deviceRefs:[]}]}))})
 const set=(id:string,expectedEpoch:number,version=1)=>profiles.setDefault({profileId:id,version,expectedEpoch,requestKey:'default-'+id+'-'+expectedEpoch})
 const admit=(input=selection())=>revisions.admit({...input,snapshotDigest:revisions.previewAdmission(input).snapshotDigest,requestKey:'admit-'+input.taskId})
 const rows=()=>db.readTx(d=>({
  runs:d.prepare('SELECT * FROM benchmark_runs').all(),base:d.prepare('SELECT * FROM benchmark_coverage_baselines ORDER BY step_name').all(),
  plan:d.prepare("SELECT c.*,s.status FROM benchmark_plan_cells c JOIN benchmark_steps s USING(step_id) ORDER BY c.step_name").all(),
  steps:d.prepare('SELECT * FROM benchmark_steps ORDER BY step_name').all(),
 }))
 return {db,profiles,revisions,publish,selection,set,admit,rows}
}
describe('M7 G4 immutable profile and dual benchmark previews',()=>{
 it('validates DAG, explicit parser versions/measurement thresholds, dimensions, native argument bounds and draft revisions',()=>{
  const f=fixture(),s=spec()
  s.steps[0]!.dependsOn=['hpl'];expect(()=>f.publish('cycle',s)).toThrow('benchmark_dependency_cycle')
  const parser=spec();parser.steps[0]!.parserVersion='missing';expect(()=>f.publish('parser',parser)).toThrow('parser_unavailable')
  const percent=spec();percent.steps[1]!.args.percent=100.01;expect(()=>f.publish('bad',percent)).toThrow('unsupported_benchmark_parameters')
  const numeric=spec();numeric.steps[1]!.args.percent=1.5;expect(f.publish('valid-percent',numeric).version).toBe(1)
  const unit=spec();unit.steps[0]!.metrics.bw={unit:'GB/s',min:30,max:10};expect(()=>f.publish('threshold',unit)).toThrow('invalid_benchmark_metric_rule')
  const created=f.profiles.manageProfileDraft({profileId:'A',name:'first',spec:spec(),requestKey:'create'})
  const edit={draftId:created.draftId,profileId:'A',name:'renamed',spec:spec(),requestKey:'edit',expectedRevision:1}
  expect(f.profiles.manageProfileDraft(edit)).toEqual({draftId:created.draftId,revision:2})
  expect(f.profiles.manageProfileDraft(edit)).toEqual({draftId:created.draftId,revision:2})
  expect(()=>f.profiles.manageProfileDraft({...edit,name:'different'})).toThrow('request_key_conflict')
  expect(()=>f.profiles.publishProfile({draftId:created.draftId,expectedRevision:1,requestKey:'stale'})).toThrow('stale_benchmark_draft')
  expect(f.profiles.publishProfile({draftId:created.draftId,expectedRevision:2,requestKey:'good'})).toEqual({profileId:'A',version:1})
  const next=f.publish('A',spec(),1);expect(next).toEqual({profileId:'A',version:2})
  expect(()=>f.db.writeTx(d=>d.exec("UPDATE benchmark_profiles SET name='rewrite' WHERE version=1"))).toThrow('immutable_benchmark_profile')
  expect(f.profiles.listProfiles().versions.filter(v=>v.profile_id==='A').map(v=>v.version)).toEqual([2,1])
 })
 it('clones the exact published revision server-side, supports partial draft edits and fails closed on unsupported parser/device pairs',()=>{
  const f=fixture();f.publish('A')
  const p=f.profiles.manageProfileDraft({profileId:'A',baseVersion:1,requestKey:'clone'})
  const base=f.profiles.profileDetail({profileId:'A',version:1})
  const authored=f.profiles.profileDetail({draftId:p.draftId})
  expect(authored).toMatchObject({kind:'draft',baseVersion:1,spec:base.spec,revision:1})
  expect(f.profiles.manageProfileDraft({draftId:p.draftId,profileId:'A',baseVersion:1,name:'renamed',requestKey:'partial-edit',expectedRevision:1}).revision).toBe(2)
  const strict=new BenchmarkProfiles(f.db,undefined,clock,(bench,parser,deviceCount)=>bench==='stream'&&parser==='stream.v1'&&deviceCount===0)
  expect(()=>strict.manageProfileDraft({profileId:'unsupported',name:'bad',spec:spec(),requestKey:'bad-parser'})).toThrow('parser_unavailable')
 })
 it('A→B→A invalidates pre-admission preview exactly once, not admitted revision; old baseline and selected profile stay fixed',()=>{
  const f=fixture();f.publish('A');f.publish('B');expect(f.set('A',1).epoch).toBe(2)
  const selection=f.selection(),old=f.revisions.previewAdmission(selection),admitted=f.admit(f.selection('other'))
  const step=admitted.steps.find(x=>x.stepName==='hpl')!
  const edit={taskId:'other',runId:admitted.runId,stepEdits:[{stepId:step.stepId,args:{percent:0.02},metrics:{score:{unit:'GFLOPS',min:150}}}]}
  const change=f.revisions.previewRevision(edit)
  expect(f.set('A',2).epoch).toBe(2)
  expect(f.set('B',2).epoch).toBe(3);expect(f.set('A',3).epoch).toBe(4)
  expect(()=>f.revisions.admit({...selection,snapshotDigest:old.snapshotDigest,requestKey:'old'})).toThrow('stale_benchmark_admission_preview')
  const apply={...edit,snapshotDigest:change.snapshotDigest,requestKey:'revise'}
  expect(f.revisions.reviseAccepted(apply).revision).toBe(2)
  expect(f.revisions.reviseAccepted(apply).revision).toBe(2)
  const {base,plan,runs}=f.rows()
  expect(runs[0]).toMatchObject({profile_id:'A',profile_version:1,revision:2})
  expect(JSON.parse(String(base[0]?.required_rule_json)).metrics.score.min).toBe(85)
  expect(JSON.parse(String(plan[0]?.required_rule_json)).metrics.score.min).toBe(150)
  expect(()=>f.db.writeTx(d=>d.exec("UPDATE benchmark_coverage_baselines SET required_rule_json='{}'"))).toThrow('immutable_benchmark_baseline')
 })
 it('ties even a pre-admission explicit change of template to the current default epoch',()=>{
  const f=fixture();f.publish('A');f.publish('B');f.set('A',1)
  const chosen={...f.selection(),profileId:'B',version:1}
  const old=f.revisions.previewAdmission(chosen)
  expect(old.binding).toMatchObject({profileId:'B',source:'explicit',defaultEpoch:2})
  f.set('B',2);f.set('A',3)
  expect(()=>f.revisions.admit({...chosen,snapshotDigest:old.snapshotDigest,requestKey:'explicit-old'})).toThrow('stale_benchmark_admission_preview')
  expect(f.admit(chosen).revision).toBe(1)
 })
 it('explicitly previews current inventory facts and invalidates an intervening topology/hold change; never syncs to replacement hardware',()=>{
  const f=fixture();f.publish('A');f.set('A',1);const r=f.admit(),stepId=r.steps.find(s=>s.stepName==='hpl')!.stepId
  const edit={taskId:'t',runId:r.runId,stepEdits:[{stepId,args:{percent:0.025}}]}
  f.db.writeTx(d=>d.exec("UPDATE ops_assets SET revision=revision+1 WHERE object_ref='node'"))
  expect(()=>f.revisions.previewRevision(edit)).toThrow('benchmark_inventory_sync_required')
  const sync={...edit,syncCurrentValues:true,originalInstruction:'按现场核对值调整 HPL。\n保持同一节点。'}
  const p=f.revisions.previewRevision(sync)
  expect(p.originalInstruction).toBe(sync.originalInstruction)
  expect(p.changes[0]).toMatchObject({before:{args:{percent:0.01}},next:{args:{percent:0.025}},changedTargets:['node']})
  const only=f.revisions.previewRevision({...sync,stepEdits:[{stepId,args:{}}]}).changes[0]!
  expect(only).toMatchObject({before:{args:{percent:0.01}},next:{args:{percent:0.01}},changedTargets:[]})
  expect('before' in only&&only.before.inventoryDigest).not.toEqual(only.next.frozen?.inventoryDigest)
  expect(f.rows().runs[0]?.revision).toBe(1)
  f.db.writeTx(d=>d.exec("INSERT INTO physical_holds VALUES('held','physical:node','node','maintenance','another',1,1,NULL)"))
  expect(()=>f.revisions.reviseAccepted({...sync,snapshotDigest:p.snapshotDigest,requestKey:'blocked'})).toThrow('hold_conflict')
  f.db.writeTx(d=>d.exec("UPDATE physical_holds SET released_at=2 WHERE hold_id='held'"))
  expect(f.revisions.reviseAccepted({...sync,snapshotDigest:p.snapshotDigest,requestKey:'after'}).revision).toBe(2)
  f.db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key='replacement',revision=revision+1 WHERE object_ref='node'"))
  expect(()=>f.revisions.previewRevision(sync)).toThrow('benchmark_original_binding_changed')
 })
 it('rejects incomplete target scale, invented cells and unreviewed topology when binding the advertised profile',()=>{
  const f=fixture();f.publish('A');f.set('A',1)
  const selection=f.selection(),plan=f.revisions.previewAdmission(selection)
  expect(plan.required).toBe(2)
  const bad={...selection,bindings:[...selection.bindings,{stepName:'fabricated',targets:[{objectRef:'node',deviceRefs:[]}]}]}
  expect(()=>f.revisions.previewAdmission(bad)).toThrow('benchmark_binding_does_not_match_profile')
  const noInputs={...selection,bindings:selection.bindings.slice(1)}
  expect(()=>f.revisions.previewAdmission(noInputs)).toThrow('benchmark_binding_does_not_match_profile')
  f.db.writeTx(d=>d.exec("UPDATE ops_assets SET lifecycle_state='pending_review' WHERE object_ref='node'"))
  expect(()=>f.revisions.admit({...selection,snapshotDigest:plan.snapshotDigest,requestKey:'bad'})).toThrow('benchmark_target_unavailable')
  expect(f.rows().runs).toEqual([])
 })
 it('pauses/resumes only new dispatch, creates deterministic M6 dispatch contract, persists skips without losing required items or dependencies',()=>{
  const f=fixture();f.publish('A');f.set('A',1);const r=f.admit(),now=f.revisions
  const stream=r.steps.find(s=>s.stepName==='stream')!.stepId,hpl=r.steps.find(s=>s.stepName==='hpl')!.stepId
  const real=now.getDispatchRequest('t',stream)
  expect(real.frozen.targets[0]).toMatchObject({physicalKey:'physical:node',address:'192.0.2.17'})
  expect(now.getDispatchRequest('t',stream)).toEqual(real)
  expect(()=>now.getDispatchRequest('t',hpl)).toThrow('benchmark_dependency_unsatisfied')
  const pause={taskId:'t',runId:r.runId,paused:true,expectedControlRevision:1,requestKey:'pause'}
  expect(now.dispatchControl(pause)).toEqual({runId:r.runId,paused:true,controlRevision:2})
  expect(()=>now.getDispatchRequest('t',stream)).toThrow('benchmark_step_not_dispatchable')
  expect(now.dispatchControl({...pause,paused:false,expectedControlRevision:2,requestKey:'resume'}).controlRevision).toBe(3)
  expect(now.getDispatchRequest('t',stream).runRevision).toBe(3)
  expect(now.dispatchControl(pause).controlRevision).toBe(2) // a receipt retry does not pause it again
  expect(now.getDispatchRequest('t',stream).runRevision).toBe(3)
  expect(now.skipStep({taskId:'t',runId:r.runId,stepId:stream,expectedRevision:3,reason:'Operator checked',requestKey:'skip'}).revision).toBe(4)
  const {plan,base,steps}=f.rows()
  expect(base.length).toBe(2);expect(plan.map(p=>p.active)).toEqual([1,0])
  expect(JSON.parse(String(steps[0]?.depends_on_json))).toEqual([stream])
  expect(()=>now.getDispatchRequest('t',hpl)).toThrow('benchmark_dependency_unsatisfied')
  expect(()=>now.getDispatchRequest('t',stream)).toThrow('benchmark_step_not_dispatchable')
 })
 it('fails applying a preview after another original step has been committed; refuses edits to committed parameters',()=>{
  const f=fixture();f.publish('A');f.set('A',1);const r=f.admit(),now=f.revisions
  const stream=r.steps.find(s=>s.stepName==='stream')!.stepId,hpl=r.steps.find(s=>s.stepName==='hpl')!.stepId
  const edit={taskId:'t',runId:r.runId,stepEdits:[{stepId:hpl,args:{percent:0.02}}]}
  const old=now.previewRevision(edit)
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES('op','benchmark_run','t',?,1,'bench:test','key','sha','dispatched',1,1)").run(stream)
   d.prepare("UPDATE benchmark_steps SET operation_id='op',status='dispatched' WHERE step_id=?").run(stream)
  })
  expect(()=>now.reviseAccepted({...edit,snapshotDigest:old.snapshotDigest,requestKey:'stale'})).toThrow('stale_benchmark_revision_preview')
  expect(()=>now.previewRevision({...edit,stepEdits:[{stepId:stream,args:{iterations:2}}]})).toThrow('benchmark_step_committed')
  expect(()=>f.db.writeTx(d=>d.prepare("UPDATE benchmark_steps SET params_json='{}' WHERE step_id=?").run(stream))).toThrow('benchmark_step_committed')
  expect(()=>now.skipStep({taskId:'t',runId:r.runId,stepId:stream,expectedRevision:1,reason:'change',requestKey:'skip'})).toThrow('benchmark_step_committed')
  expect(now.dispatchControl({taskId:'t',runId:r.runId,paused:true,expectedControlRevision:1,requestKey:'pause'}).paused).toBe(true)
  expect(f.db.readTx(d=>d.prepare("SELECT effect_state FROM ops_operations WHERE operation_id='op'").get()?.effect_state)).toBe('dispatched')
 })
 it('keeps an offline/unwired requirement in the original and planned denominators without dispatching a fabricated job',()=>{
  const f=fixture(),s=spec();s.steps[0]!.verification='manual_verifiable';s.steps[1]!.verification='unwired'
  f.publish('A',s);f.set('A',1);const r=f.admit()
  expect(f.rows().base.length).toBe(2);expect(f.rows().plan.length).toBe(2)
  expect(()=>f.revisions.getDispatchRequest('t',r.steps[0]!.stepId)).toThrow('benchmark_not_automatically_verifiable')
  expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
 })
})
