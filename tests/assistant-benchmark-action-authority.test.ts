import {assertConfigurationInstallProofIn,configurationInstallVerifier} from '../packages/plugin-cluskit-ops/src/config-change-install-proof.ts'
import {configurationImpactSourceIn} from '../packages/plugin-cluskit-ops/src/config-change-requalification.ts'
import type {ActionBindingRef} from '../packages/plugin-ops-store/src/index.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationChangePreflight} from '../packages/plugin-cluskit-ops/src/config-change-preflight.ts'
import {ConfigurationDrainQueue} from '../packages/plugin-cluskit-ops/src/config-change-drain-queue.ts'
import {recordConfigurationPostcheck} from '../packages/plugin-cluskit-ops/src/config-change-postcheck.ts'
import {ServingReadSources,type ServingReadGateway} from '../packages/plugin-cluskit-ops/src/serving-probe.ts'
import {ledgerActionTargets,ledgerConfigurationRevisionIn} from '../packages/plugin-cluskit-ops/src/action-targets.ts'
import {commitConfigurationLedgerTransition,readConfigurationLedgerTransitionIn} from '../packages/plugin-cluskit-ops/src/config-change-ledger-transition.ts'
import {ActionRuntime} from '../packages/plugin-cluskit-ops/src/action-runtime.ts'
import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,rmSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {openStore,AssistantIdentity,TaskControl,ActionAuthority,type ActionBindingAdapter,type ActionBindingDefinition,type BenchmarkActionDomainPort,type ConfigurationActionDomainPort,type BenchmarkWorkPreview,type OwnerActionCAS} from '../packages/plugin-ops-store/src/index.ts'
import {readConfigurationOriginalIn} from '../packages/plugin-cluskit-ops/src/config-change-progress.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import type {BenchmarkDraftFactory} from '../packages/plugin-ops-store/src/action-authority.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn()})
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function fixture(configurationLedger=false,now=Date.now){
 const home=mkdtempSync(join(tmpdir(),'benchmark-action-store-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));const handle=openStore(home,()=>{});cleanup.push(()=>{try{handle.close()}catch{}});const db=handle.db,owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close());const identity=new AssistantIdentity(db);identity.bind('owner');const tasks=new TaskControl(db),taskId=tasks.createTask('owner','领域测试','benchmark'),runId='domain-run:'+taskId,stepId='domain-step:'+taskId
 db.writeTx(d=>{d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node','node','Typed node','physical-node','debugging',1,1)").run();d.prepare("INSERT INTO benchmark_profiles VALUES('profile',1,'fixture',0,'{}','fixture',1)").run()})
 const yes={supported:true,verified:true,evidenceRefs:['fixture:protocol']},no={supported:false,verified:false,evidenceRefs:[]},definition:ActionBindingDefinition={action:'benchmark.run',effect:'device_write',transportKind:'cluskit2_benchmark',providerId:'fixture',providerRevision:'1',toolName:'bench_run',toolDigest:'schema',inputSchema:{type:'object'},outputSchema:null,argsTemplate:{kind:'identity'},targetMapping:{kind:'cluskit2_benchmark_v1'},effectMapping:{kind:'cluskit2_benchmark_v1'},risk:'destructive',verification:'manual',capabilities:{start:yes,lookup:yes,status:yes,evidence:no,cancel:no,verify:no,compensate:no},idempotency:'original_key',maxTargets:16,timeoutMs:1000}
 let quality=true,approvalAllowed=true,failMaterialize=false,failCommit=false,currentTarget='node',benchmark='fixture'
 const adapter:ActionBindingAdapter={validateBindingIn(_d,x){return x},validateArgumentsIn(_d,_b,args,targets){const a=args as Record<string,unknown>;if(typeof a.benchmark!=='string'||!a.benchmark.startsWith('fixture')||a.nodes!==targets.targets.map(t=>(t.snapshot as {address:string}).address).join(',')||a.sync!==false||typeof a.idempotency_key!=='string'||targets.targets.length!==1)throw Error('fixture_invalid_args')}}
 const port:BenchmarkActionDomainPort={materializeIn(d,q){if(!d.prepare('SELECT 1 FROM benchmark_runs WHERE run_id=?').get(runId)){d.prepare('INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES(?,?,?,\'profile\',1,1,1)').run(runId,q.taskId,'node');d.prepare('INSERT INTO benchmark_run_bindings VALUES(?,1,NULL,?,?,1)').run(runId,'domain',JSON.stringify({kind:'fixture'}));d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES(?,?,'cpu','{}','fixture','queued')").run(stepId,runId)}if(failMaterialize)throw Error('fixture_materialize_failure');const r=d.prepare('SELECT * FROM benchmark_runs WHERE run_id=?').get(runId)!,step=d.prepare('SELECT * FROM benchmark_steps WHERE step_id=?').get(stepId)!;return {runId,runRevision:Number(r.revision),runControlRevision:Number(r.control_revision),scopeObjectRefs:[currentTarget],steps:[{stepId,stepRevision:Number(step.revision),action:'benchmark.run',targets:[currentTarget],args:{benchmark},dependsOn:[],preflight:{fixture:'frozen',target:currentTarget,benchmark},preflightHash:sha({fixture:'frozen',target:currentTarget,benchmark}),expectedEffect:{kind:'benchmark_measurement'},verify:{kind:'benchmark_coverage'},rollback:{kind:'unavailable'}}],unsupportedSteps:[{stepId:'manual-group',reason:'manual_verification_required',mandatory:true}],command:{kind:'benchmark_work',profile:{id:'profile',version:1,required:['cpu','manual-group']},targets:[currentTarget],benchmark,runId}}},validateApprovalIn(d,q){if(!approvalAllowed)throw Error('fixture_approval_invalid');const r=d.prepare('SELECT * FROM benchmark_runs WHERE run_id=?').get(q.snapshot.runId)!;if(r.revision!==q.snapshot.runRevision||r.control_revision!==q.snapshot.runControlRevision)throw Error('fixture_domain_stale')},validateCommitIn(d,f){if(f.domain?.kind!=='benchmark')throw Error('fixture_benchmark_domain_required');const r=d.prepare('SELECT * FROM benchmark_runs WHERE run_id=?').get(f.domain!.runId)!;if(!quality)throw Error('fixture_quality_expired');if(r.revision!==f.domain!.runRevision||r.control_revision!==f.domain!.runControlRevision)throw Error('fixture_domain_stale')},committedIn(d,f,op){if(failCommit)throw Error('fixture_commit_failure');const changed=d.prepare("UPDATE benchmark_steps SET operation_id=?,status='dispatched' WHERE step_id=? AND operation_id IS NULL").run(op,f.domain!.stepId);if(changed.changes!==1)throw Error('fixture_step_committed')},observedIn(d,o,receiptId){const receipt=d.prepare('SELECT remote_exit_verified,outcome FROM ops_effect_receipts WHERE receipt_id=?').get(receiptId)!;if(receipt.remote_exit_verified===1)d.prepare("UPDATE benchmark_steps SET status=? WHERE step_id=? AND operation_id=?").run(receipt.outcome==='completed'?'completed':'failed',o.frozen.domain!.stepId,o.operationId)},verifyPlanIn(){throw Error('benchmark_quality_verification_required')}}
 function configure(a:ActionAuthority,consumer=false){a.registerBindingAdapter('cluskit2_benchmark',adapter);a.registerBenchmarkDomain(port);a.registerTargetResolver(configurationLedger?ledgerActionTargets():(_d,refs)=>({topologyRevision:1,targets:refs.map(ref=>({objectRef:ref,physicalKey:'physical-'+ref,revision:1,configurationRevision:'1',snapshot:{address:ref==='node'?'192.0.2.1':'192.0.2.2'}}))}));if(consumer){a.registerConsumer('cluskit2_benchmark');a.registerReservationValidator(()=>{})}}
 const ui=new ActionAuthority(db,undefined,now),daemon=new ActionAuthority(db,owner,now);configure(ui);configure(daemon,true);ui.reviewBinding({sessionId:'owner',expectedRevision:0,expectedBindingRevision:1,requestKey:'review',definition})
 const cas=():OwnerActionCAS=>{const binding=identity.current()!;return db.readTx(d=>{const t=d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!;return {sessionId:binding.displaySessionId,taskId,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:binding.revision,requestKey:randomUUID()}})}
 const preview=(expectedPlanRevision=0)=>ui.previewBenchmarkWork({...cas(),request:{kind:'admission'},expectedDomainRevision:0,expectedDomainControlRevision:0,issuer:{kind:'typed_command'},expectedPlanRevision})
 const approve=(p:BenchmarkWorkPreview)=>{const q={...p.ownerCAS,domainPreviewId:p.domainPreviewId,domainDigest:p.domainDigest,actionRefs:p.actionPreview.actions,decision:'approve' as const};expect(ui.approveBenchmarkWork({...q,requestKey:randomUUID(),confirmationPhase:1}).decision).toBe('confirm_required');return ui.approveBenchmarkWork({...q,requestKey:randomUUID(),confirmationPhase:2})}
 const count=(table:string)=>db.readTx(d=>Number(d.prepare('SELECT count(*) n FROM '+table).get()!.n))
 return {home,db,handle,owner,identity,taskId,runId,stepId,ui,daemon,adapter,port,cas,preview,approve,count,setQuality(v:boolean){quality=v},setApproval(v:boolean){approvalAllowed=v},failMaterialize(){failMaterialize=true},failCommit(){failCommit=true},revise(mode:string,target='node'){benchmark=mode;currentTarget=target;db.writeTx(d=>{if(target==='node2'&&!d.prepare('SELECT 1 FROM ops_assets WHERE object_ref=?').get(target))d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node2','node','Second typed node','physical-node2','debugging',1,1)").run();d.prepare('UPDATE benchmark_runs SET revision=revision+1 WHERE run_id=?').run(runId);d.prepare('UPDATE benchmark_steps SET revision=revision+1 WHERE step_id=?').run(stepId)})}}
}
it('materializes a real domain-only typed owner command and complete preview without fake Worker or effect',()=>{const f=fixture(),p=f.preview();expect(p.unsupportedSteps).toHaveLength(1);for(const table of ['task_runs','run_assignments','run_wait_groups','ops_operations','physical_holds'])expect(f.count(table)).toBe(0);expect(f.count('action_owner_commands')).toBe(1);expect(f.db.readTx(d=>d.prepare('SELECT issuer_input_id,issuer_command_id,quote FROM work_mandates').get())).toEqual({issuer_input_id:null,issuer_command_id:p.commandId,quote:null});expect(f.db.readTx(d=>d.prepare('SELECT assignment_id,domain_command_id FROM action_proposals').get())).toEqual({assignment_id:null,domain_command_id:p.commandId});expect(f.ui.benchmarkWorkView({sessionId:'owner',domainPreviewId:p.domainPreviewId})).toMatchObject({current:true,snapshot:{command:{profile:{required:['cpu','manual-group']}}}});expect(()=>f.ui.ready()).toThrow('runtime_owner_required')})
it('allows UI-only two-phase approval and commits exactly one Operation with the original benchmark step identity',()=>{const f=fixture(),p=f.preview();f.approve(p);expect(f.daemon.ready()).toHaveLength(1);const ready=f.daemon.ready()[0]!,op=f.daemon.commitApproved(ready,()=>{});expect(op.frozen.domain).toMatchObject({runId:f.runId,stepId:f.stepId});expect(f.db.readTx(d=>d.prepare('SELECT step_id,kind FROM ops_operations').get())).toEqual({step_id:f.stepId,kind:'action'});expect(f.db.readTx(d=>d.prepare('SELECT operation_id FROM benchmark_steps').get()!.operation_id)).toBe(op.operationId);f.daemon.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest});expect(f.daemon.commitApproved(ready,()=>{})).toMatchObject({operationId:op.operationId,fresh:false});expect(f.count('ops_operations')).toBe(1)})
it('reuses the same current Run/Step/execution when a new RPC key regenerates an identical owner preview',()=>{const f=fixture(),p=f.preview(),same=f.preview();expect(same).toMatchObject({duplicate:true,commandId:p.commandId,domainPreviewId:p.domainPreviewId,runId:p.runId});expect(f.count('benchmark_runs')).toBe(1);expect(f.count('benchmark_steps')).toBe(1);expect(f.count('action_step_executions')).toBe(1)})
it('rolls back the entire materialized planning graph on failure and rolls back Operation plus step CAS on commit failure',()=>{const f=fixture();f.failMaterialize();expect(()=>f.preview()).toThrow('fixture_materialize_failure');expect(f.count('benchmark_runs')).toBe(0);expect(f.count('action_owner_commands')).toBe(0);const g=fixture(),p=g.preview();g.approve(p);g.failCommit();expect(()=>g.daemon.commitApproved(g.daemon.ready()[0]!,()=>{})).toThrow('fixture_commit_failure');expect(g.count('ops_operations')).toBe(0);expect(g.count('action_hold_usages')).toBe(0);expect(g.db.readTx(d=>d.prepare('SELECT operation_id FROM benchmark_steps').get()!.operation_id)).toBeNull()})
it('checks domain revision and quality again at approval and final synchronous send',()=>{const f=fixture(),p=f.preview();f.setApproval(false);expect(()=>f.approve(p)).toThrow('fixture_approval_invalid');f.setApproval(true);f.approve(p);const op=f.daemon.commitApproved(f.daemon.ready()[0]!,()=>{});f.setQuality(false);expect(()=>f.daemon.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest})).toThrow('fixture_quality_expired');expect(f.db.readTx(d=>d.prepare('SELECT wire_at FROM action_transport_attempts').get()!.wire_at)).toBeNull();expect(f.count('ops_operations')).toBe(1)})
it('rejects another Session task, forged typed issuer and legacy committed step without manufacturing authority',()=>{const f=fixture(),other=new TaskControl(f.db).createTask('private-other','private','benchmark');expect(()=>f.ui.previewBenchmarkWork({...f.cas(),taskId:other,request:{},expectedDomainRevision:0,expectedDomainControlRevision:0,expectedPlanRevision:0,issuer:{kind:'typed_command'}})).toThrow('domain_task_adoption_required');expect(()=>f.ui.previewBenchmarkWork({...f.cas(),request:{},expectedDomainRevision:0,expectedDomainControlRevision:0,expectedPlanRevision:0,issuer:{kind:'typed_command',actor:'owner'} as never})).toThrow('invalid_typed_owner_command');expect(f.count('action_owner_commands')).toBe(0)})

it('keeps uncommitted occurrence stable through A to B to A while every old approval stays invalid',()=>{const f=fixture(),a=f.preview();f.approve(a);const first=f.daemon.ready()[0]!;f.revise('fixture-B');const b=f.preview(a.actionPreview.planVersion);expect(b.actionPreview.stepExecutionId).toBe(a.actionPreview.stepExecutionId);expect(()=>f.daemon.prepareApproved(first.actionMandateId)).toThrow();f.approve(b);f.revise('fixture');const again=f.preview(b.actionPreview.planVersion);expect(again.actionPreview.stepExecutionId).toBe(a.actionPreview.stepExecutionId);expect(again.domainDigest).not.toBe(a.domainDigest);expect(()=>f.approve(a)).toThrow();f.approve(again);const op=f.daemon.commitApproved(f.daemon.ready()[0]!,()=>{});expect(op.frozen.args).toMatchObject({benchmark:'fixture'});expect(op.frozen.domain?.stepRevision).toBe(3);expect(f.count('action_step_executions')).toBe(1);expect(f.count('ops_operations')).toBe(1)})
it('reserves the current approved target after an uncommitted revision, never the origin payload target',()=>{const f=fixture(),a=f.preview();f.revise('fixture','node2');const b=f.preview(a.actionPreview.planVersion);expect(b.actionPreview.stepExecutionId).toBe(a.actionPreview.stepExecutionId);f.approve(b);const op=f.daemon.commitApproved(f.daemon.ready()[0]!,()=>{});expect(op.frozen.targetSnapshot.targets.map(t=>t.objectRef)).toEqual(['node2']);expect(f.db.readTx(d=>d.prepare('SELECT object_ref FROM physical_holds WHERE released_at IS NULL').all()).map(r=>r.object_ref)).toEqual(['node2']);expect(f.count('action_hold_usages')).toBe(1);expect(op.frozen.domainPreflight).toMatchObject({target:'node2'});f.daemon.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest})})

const draftFactory:BenchmarkDraftFactory=(d,q)=>{const profile=q.profileId??String(d.prepare('SELECT profile_id FROM benchmark_profile_default WHERE singleton=1').get()!.profile_id),version=q.version??Number(d.prepare('SELECT version FROM benchmark_profile_default WHERE singleton=1').get()!.version);const taskId=TaskControl.createTaskIn(d,q.sessionId,q.name,'benchmark'),draftId=randomUUID(),input={taskId,targetRef:q.targetRef,profileId:profile,version},snapshotDigest=sha(input);d.prepare('INSERT INTO benchmark_plan_previews(draft_id,session_id,origin_call_id,generation,task_id,input_json,snapshot_digest,created_at) VALUES(?,?,?,?,?,?,?,?)').run(draftId,q.sessionId,'owner-benchmark-draft:'+q.requestKey,1,taskId,JSON.stringify(input),snapshotDigest,1);d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(taskId);return {draftId,taskId,snapshotDigest,profileId:profile,version,targetRef:q.targetRef}}
it('persists raw owner draft request idempotency before resolving defaults again and grants no action authority',()=>{const f=fixture();f.db.writeTx(d=>d.prepare("UPDATE benchmark_profile_default SET profile_id='profile',version=1 WHERE singleton=1").run());let calls=0;f.ui.registerBenchmarkDraftFactory((d,q)=>{calls++;return draftFactory(d,q)});const q={sessionId:'owner',expectedBindingRevision:1,requestKey:'typed-draft',name:'明确结构预演',targetRef:'node'},first=f.ui.prepareBenchmarkDraft(q);f.db.writeTx(d=>{d.prepare("INSERT INTO benchmark_profiles VALUES('profile',2,'fixture2',0,'{}','fixture',2)").run();d.prepare("UPDATE benchmark_profile_default SET version=2,epoch=epoch+1 WHERE singleton=1").run()});expect(f.ui.benchmarkDraftReceipt(q)).toMatchObject({taskId:first.taskId,profileId:'profile',version:1,duplicate:true});expect(f.ui.prepareBenchmarkDraft(q)).toMatchObject({taskId:first.taskId,version:1,duplicate:true});expect(calls).toBe(1);expect(()=>f.ui.prepareBenchmarkDraft({...q,name:'异参同key'})).toThrow('request_key_conflict');expect(f.count('work_mandates')).toBe(0);expect(f.count('ops_operations')).toBe(0);expect(f.count('physical_holds')).toBe(0)})
it('rolls back a failed trusted draft factory without retaining a Task or a receipt',()=>{const f=fixture(),before=f.count('tasks');f.ui.registerBenchmarkDraftFactory((d,q)=>{TaskControl.createTaskIn(d,q.sessionId,q.name,'benchmark');throw Error('factory_failure')});const q={sessionId:'owner',expectedBindingRevision:1,requestKey:'fail-draft',name:'明确结构预演',targetRef:'node'};expect(()=>f.ui.prepareBenchmarkDraft(q)).toThrow('factory_failure');expect(f.count('tasks')).toBe(before);expect(f.ui.benchmarkDraftReceipt(q)).toBeUndefined()})
it('preserves exact prepared domain operation, typed command and obligation through restore quarantine',()=>{const f=fixture(),p=f.preview();f.approve(p);const op=f.daemon.commitApproved(f.daemon.ready()[0]!,()=>{}),archive=join(f.home,'..','archive-'+randomUUID());cleanup.push(()=>rmSync(archive,{recursive:true,force:true}));f.handle.close();backup(f.home,archive);f.owner.close();expect(restore(f.home,archive)).toMatchObject({generation:2,quarantined:true});const opened=openStore(f.home,()=>{});try{const a=new ActionAuthority(opened.db);expect(a.original(op.operationId)).toMatchObject({operationId:op.operationId,requestKey:op.frozen.requestKey});expect(opened.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_owner_commands').get()!.n)).toBe(1);expect(opened.db.readTx(d=>d.prepare('SELECT operation_id FROM benchmark_steps').get()!.operation_id)).toBe(op.operationId);expect(opened.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(0)}finally{opened.close()}})
it('rejects an older archive that would erase a newly prepared owner draft and its frozen default receipt',()=>{const f=fixture(),archive=join(f.home,'..','archive-'+randomUUID());cleanup.push(()=>rmSync(archive,{recursive:true,force:true}));f.handle.close();backup(f.home,archive);const opened=openStore(f.home,()=>{});try{opened.db.writeTx(d=>d.prepare("UPDATE benchmark_profile_default SET profile_id='profile',version=1 WHERE singleton=1").run());const a=new ActionAuthority(opened.db);a.registerBenchmarkDraftFactory(draftFactory);a.prepareBenchmarkDraft({sessionId:'owner',expectedBindingRevision:1,requestKey:'new-draft',name:'不可丢失的结构命令',targetRef:'node'})}finally{opened.close()}f.owner.close();expect(()=>restore(f.home,archive)).toThrow(/unrepresented live evidence/)})

it('returns a committed binding review receipt before any new metadata handshake and rejects changed request identity',()=>{const f=fixture(),ref=f.ui.bindings('owner')[0]!.bindingRef;expect(f.ui.bindingReviewReceipt({sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'review',definitionDigest:ref.sha256})).toEqual(ref);expect(()=>f.ui.bindingReviewReceipt({sessionId:'owner',expectedBindingRevision:1,expectedRevision:1,requestKey:'review',definitionDigest:ref.sha256})).toThrow('request_key_conflict');expect(()=>f.ui.bindingReviewReceipt({sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'review',definitionDigest:'0'.repeat(64)})).toThrow('request_key_conflict')})

it('retains the formal plan continuation identity and refuses a direct domain Run rebinding',()=>{const f=fixture(),p=f.preview();expect(()=>f.db.writeTx(d=>d.prepare('UPDATE action_plans SET benchmark_run_id=NULL,primary_group_id=?,head_revision=head_revision+1 WHERE plan_id=?').run('not-a-worker-group',p.actionPreview.planId))).toThrow('immutable_action_plan')})

it('does not let a genuine benchmark operation masquerade as B04 configuration evidence',()=>{
 const f=fixture(),p=f.preview();f.approve(p)
 const committed=f.daemon.commitApproved(f.daemon.ready()[0]!,()=>{})
 const op=f.daemon.original(committed.operationId),member=op.frozen.targetSnapshot.targets[0]!
 expect(()=>f.db.readTx(d=>f.daemon.configurationOriginalIn(d,committed.operationId))).toThrow('configuration_change_original_scope_changed')
 expect(()=>f.db.readTx(d=>readConfigurationOriginalIn(d,op,{
  operationId:op.operationId,requestKey:op.requestKey,binding:op.frozen.actionRef.binding,
  target:{objectRef:member.objectRef,physicalKey:member.physicalKey,configurationRevision:member.configurationRevision,generation:op.generation,previewDigest:'a'.repeat(64)}
 }))).toThrow('configuration_change_original_scope_changed')
})

async function batchReads(f:ReturnType<typeof fixture>,binding:ActionBindingRef,targetRefs:string[]){
 const now=Date.now(),clock={at:now,installed:false,healthy:true,revoked:false,badIdentity:false,probeAt:0,versionAt:0,versionWrongKey:false,offline:'',mcpError:'',missing:false},time=()=>clock.at
 f.db.writeTx(tx=>targetRefs.forEach((ref,i)=>{
  const serial='SERIAL-'+i
  tx.prepare("INSERT INTO discovery_identity_aliases VALUES(?,?,'serial',?,0,?)").run('alias-'+i,ref,serial,now)
  tx.prepare("INSERT INTO discovery_observations VALUES(?,?,'inband_ssh',?,?,'healthy',?)")
   .run('observation-'+i,ref,now,now,JSON.stringify({serial,address:'192.0.2.'+(i+1)}))
 }))
 const contracts={scheduler:'cluskit_serving_scheduler_v1',business:'cluskit_serving_probe_v1',versions:'cluskit_configuration_versions_v1'}
 type Tool=keyof typeof contracts
 const gateway={
  servingReadCatalogIn(_tx:unknown,p:{toolName:Tool}){
   const name=p.toolName,properties={contract:{type:'string',const:contracts[name]},objectRef:{type:'string'},physicalKey:{type:'string'},observedAt:{type:'integer'},
    ...name==='versions'?{versions:{type:'object',additionalProperties:false,properties:{'dtk.version':{type:'string'}}}}:
    name==='scheduler'?{serving:{type:'boolean'},drained:{type:'boolean'},state:{type:'string'}}:{healthy:{type:'boolean'}}}
   return {credentialIdentity:name==='versions'&&clock.revoked?'revoked':name,outputSchema:{type:'object',additionalProperties:false,properties,required:Object.keys(properties)}}
  },
  async readServingTool(p:{toolName:Tool},_r:number,args:{targetsCsv:string},guard:()=>void){
   guard()
   if(clock.offline===p.toolName)throw Error('fixture_read_ack_lost')
   const objectRef=targetRefs[Number(args.targetsCsv.split('.').at(-1))-1]!
   return {isError:clock.mcpError===p.toolName,data:{contract:contracts[p.toolName],objectRef,physicalKey:(p.toolName==='business'&&clock.badIdentity||p.toolName==='versions'&&clock.versionWrongKey)?'wrong-key':'physical-'+objectRef,
    observedAt:p.toolName==='business'&&clock.probeAt||p.toolName==='versions'&&clock.versionAt||time(),
    ...p.toolName==='versions'?{versions:clock.missing?{}:{'dtk.version':clock.installed?'26.10':'26.04'}}:
    p.toolName==='scheduler'?{serving:false,drained:true,state:'DRAINED'}:{healthy:clock.healthy}}}
  }
 } as unknown as ServingReadGateway
 const source=(toolName:Tool)=>({ref:toolName,revision:1,selection:{connectionId:'reviewed',toolName,toolDigest:'a'.repeat(64),
  argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}})
 const audit=new ConfigurationAudit(f.db,gateway,time),serving=new ServingReadSources(f.db,gateway,time)
 const profile={profileId:'config',revision:1,selection:source('versions').selection,maxAgeMs:60000}
 const control=new ConfigurationAuditControl(f.db,audit,[profile],time)
 const baselineRef={id:'dtk',version:1},assessmentKey='basis'
 control.publish('owner',{...baselineRef,expected:{'dtk.version':'26.10'}})
 control.enqueue('owner',{profileId:'config',targetRefs,baselineRef,requestKey:assessmentKey,expectedGeneration:1})
 await control.tick()
 const status=()=>control.status('owner',assessmentKey),basis=status()
 if(basis?.state!=='settled'||!basis.current)throw Error('expected_fresh_configuration_basis')
 const file=(ref:string)=>{
  const path=join(realpathSync(f.home),ref)
  writeFileSync(path,ref,{mode:0o600})
  return {path,ref,sha256:createHash('sha256').update(ref).digest('hex'),maxBytes:512}
 }
 const artifact=file('install'),backup={...file('backup'),targetRefs,generation:1,scopeDigest:basis.receipt.scopeDigest}
 const profileId='change',service=new ConfigurationChangePreflight([{profileId,binding,artifact,backup,drain:source('scheduler'),probe:source('business')}],f.daemon,serving)
 const draft={assessmentKey,expectedReportDigest:basis.receipt.report.reportDigest,drainRef:'scheduler',probeRef:'business',bindingRef:binding.bindingId,
  artifact:{ref:artifact.ref,sha256:artifact.sha256},backupRef:'backup',window:{notBefore:now,notAfter:now+120000},
  batches:[['node'],targetRefs.slice(1)],reversibility:{kind:'manual_recovery' as const}}
 const plan=control.previewChange('owner',draft),evidence=await service.inspect(profileId,'owner',()=>plan)
 const key={sessionId:'owner',draftKey:'fixture-draft',expectedEvidenceDigest:evidence.evidenceDigest}
 await service.retain('owner',{...key,profileId,draft,requestKey:key.draftKey},control)
 const queue=new ConfigurationDrainQueue(f.db,service,control,serving,time)
 const sample=async(objectRef:string)=>{
  const q={...key,objectRef,requestKey:'drain-'+objectRef}
  queue.enqueue(q)
  await queue.tick()
  return queue.status(q)
 }
 const versions=audit.pin(profile.selection,1),business=serving.preview({...source('business'),parser:'cluskit_serving_probe_v1'})
 const drainIn=(tx:Parameters<ConfigurationDrainQueue['assertCurrentDrainIn']>[0],objectRef:string)=>queue.assertCurrentDrainIn(tx,{...key,objectRef})
 const nextDrain=()=>f.db.readTx(tx=>drainIn(tx,'node2'))
 const postcheck=(request:{sessionId:string;draftKey:string;objectRef:string;operationId:string;originalRequestKey:string},requestKey='recheck:'+request.objectRef+':'+time(),maxAgeMs=30000,ui=false)=>
  recordConfigurationPostcheck({store:ui?{readTx:f.db.readTx.bind(f.db),writeTx:f.db.writeTx.bind(f.db),controlPlane:{role:'ui'}}:f.db,authority:f.daemon,audit,serving,now:time,currentIn(tx,objectRef){
   const t=ledgerActionTargets(time)(tx,[objectRef]).targets[0]!
   return {objectRef,physicalKey:t.physicalKey,configurationRevision:t.configurationRevision,address:(t.snapshot as {address:string}).address,generation:1,topologyRevision:1}
  }},{...request,requestKey,maxAgeMs,versions,business})
 const reopenedDrain=(db:typeof f.db,authority:ActionAuthority,objectRef:string)=>{
  const reads=new ServingReadSources(db,gateway,time)
  const reopened=new ConfigurationDrainQueue(db,new ConfigurationChangePreflight(service.profiles,authority,reads),
   new ConfigurationAuditControl(db,new ConfigurationAudit(db,gateway,time),[profile],time),reads,time)
  return db.readTx(tx=>reopened.assertCurrentDrainIn(tx,{...key,objectRef}))
 }
 return {clock,plan,evidence,queue,status,sample,postcheck,nextDrain,drainIn,versions,reopenedDrain,readers:{audit,serving,business,versions}}
}

it.each([[true,'missing'],[false,'missing'],[true,'no-reader'],[true,'fake-digest'],[true,'restore-lost'],[true,'artifact-drift'],[true,'credential-drift'],[true,'withdraw'],[true,'advance'],[true,'veto'],[true,'sibling'],[true,'release'],[true,'final-send'],[true,'version-drift'],[true,'version-offline'],[true,'version-missing'],[true,'business-offline'],[true,'version-mcp-error'],[true,'business-mcp-error']] as const)('checks B04 frozen install proof (%s) and canary continuation (%s)',async(proofMatchesDraft,continueBatch)=>{
 let observationTime=Date.now
 const f=fixture(true,()=>Math.max(Date.now(),observationTime())),baseRevision=sha([]),taskId=new TaskControl(f.db).createTask('owner','配置变更本地夹具','general')
 const cfg='config-plan',step='config-step',second='config-next',asset='node'
 const targets=continueBatch==='sibling'?[asset,'node2','node3']:[asset,'node2']
 f.db.writeTx(d=>targets.slice(1).forEach(ref=>d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,'node',?,?,'debugging',1,1)").run(ref,ref,'physical-'+ref)))
 const evidence={supported:true,verified:true,evidenceRefs:['fixture:test-exit']},missing={supported:false,verified:false,evidenceRefs:[]}
 let drained=true
 const configAdapter:ActionBindingAdapter={validateBindingIn(_tx,b){return b},validateArgumentsIn(_tx,_b,args,targets){
  const x=args as Record<string,unknown>
  if(x.package_ref!=='approved-fixture'||!['192.0.2.1','192.0.2.2','192.0.2.3'].includes(String(x.nodes))||x.sync!==false||typeof x.idempotency_key!=='string'||targets.targets.length!==1)
   throw Error('fixture_configuration_arguments_invalid')
 }}
 f.ui.registerBindingAdapter('manual_sync_mcp',configAdapter)
 const runtime=new ActionRuntime(f.daemon,undefined,{roundLimit:1})
 const starts:string[]=[],lookups:string[]=[]
 runtime.registerAdapter({...configAdapter,kind:'manual_sync_mcp',
  async prepare(frozen){return {frozen,validateIn:()=>{},start(permit){
   const sent=f.daemon.consumeStartPermit(permit,{bindingDigest:frozen.bindingDigest})
   expect(sent.operationId).toBe(frozen.operationId);starts.push(frozen.requestKey)
   return Promise.reject(Error('fixture_start_ack_lost'))
  }}},
  async lookup(original){
   lookups.push(original.requestKey)
   return {eventId:'config-original-exit:'+original.operationId,operationId:original.operationId,providerId:original.providerId,providerRevision:original.providerRevision,requestKey:original.requestKey,
    remoteJobId:'local-fixture-job:'+lookups.length,state:'completed',remoteExitVerified:true,remoteExitGeneration:'a'.repeat(32),raw:{fixture:true,configurationRevision:'untrusted-remote-value'},observedAt:Date.now()}
  }
 })
 const def:ActionBindingDefinition={action:'configuration.install',effect:'device_write',risk:'destructive',transportKind:'manual_sync_mcp',providerId:'configuration-fixture',providerRevision:'1',credentialIdentity:'installation-test',
  toolName:'install',toolDigest:'schema',inputSchema:{type:'object'},outputSchema:null,argsTemplate:{kind:'identity'},targetMapping:{},effectMapping:{},
  capabilities:{lookup:evidence,start:evidence,verify:evidence,status:evidence,cancel:missing,compensate:missing,evidence:missing},
  verification:'automatic',idempotency:'original_key',maxTargets:1,timeoutMs:1000}
 const installed=f.ui.reviewBinding({sessionId:'owner',expectedRevision:0,expectedBindingRevision:1,requestKey:'config-binding',definition:def})
 const b=await batchReads(f,installed,targets),{evidenceDigest}=b.evidence
 observationTime=()=>b.clock.at
 const draftReceipt=f.db.readTx(d=>f.ui.configurationDraftIn(d,{sessionId:'owner',requestKey:'fixture-draft'})!.receiptKey)
 const installerPin={providerId:def.providerId,providerRevision:def.providerRevision,credentialIdentity:'installation-test',catalogDigest:sha('install-catalog')}
 const recoveryPin={providerId:'restore',providerRevision:'1',credentialIdentity:'restore-test',catalogDigest:sha('restore-catalog')}
 const recoveryTarget={physicalKey:'isolated-fixture',isolationEvidenceDigest:sha('isolation')}
 const selected=(objectRef:string)=>({installerPin,recoveryPin,recoveryTarget,maxAgeMs:30000,installReceiptId:'install:'+objectRef,restoreReceiptId:'restore:'+objectRef})
 const at=b.clock.at
 let restoreLost=false,artifactDrift=false,credentialDrift=false
 const readers={
  selectIn(_tx:unknown,q:{objectRef:string}){return selected(q.objectRef)},
  installer:{currentIn:()=>credentialDrift?{...installerPin,credentialIdentity:'unreviewed'}:installerPin,receiptIn(_tx:unknown,receiptId:string){
   const objectRef=receiptId.split(':')[1]!
   return {receiptId,kind:'installer_artifact_observed_v1',catalogDigest:installerPin.catalogDigest,bindingSha256:installed.sha256,
    draftEvidenceDigest:evidenceDigest,objectRef,physicalKey:'physical-'+objectRef,generation:1,oldConfigurationRevision:baseRevision,
    artifactRef:'install',artifactSha256:artifactDrift?sha('different'):b.evidence.artifact.sha256,observedAt:at,expectedVersionsDigest:sha({'dtk.version':'26.10'})}
  }},
  restore:{currentIn:()=>recoveryPin,receiptIn(_tx:unknown,receiptId:string){
   const objectRef=receiptId.split(':')[1]!
   return restoreLost?null:{receiptId,kind:'independent_backup_restore_verified_v1',catalogDigest:recoveryPin.catalogDigest,
    draftEvidenceDigest:evidenceDigest,objectRef,physicalKey:'physical-'+objectRef,generation:1,scopeDigest:b.plan.scopeDigest,configurationRevision:baseRevision,
    backupRef:'backup',backupSha256:b.evidence.backup.sha256,isolatedPhysicalKey:recoveryTarget.physicalKey,isolationEvidenceDigest:recoveryTarget.isolationEvidenceDigest,
    restoredValuesDigest:sha({'dtk.version':'26.04'}),completedAt:at}
  }}
 }
 const drafts={kind:'configuration_change_draft_v1' as const,profileId:'change',requestKey:'fixture-draft',plan:b.plan,evidence:b.evidence,executable:false as const}
 const preflights=targets.map(objectRef=>f.db.readTx(tx=>{
  const target=ledgerActionTargets()(tx,[objectRef]).targets[0]!
  const proof=assertConfigurationInstallProofIn(tx,readers,{...selected(objectRef),draft:drafts,objectRef,target,binding:b.evidence.binding,
   topologyRevision:1,generation:1,now:at})
  return {previewDigest:b.plan.previewDigest,artifactSha256:proofMatchesDraft?proof.artifactSha256:'9'.repeat(64),
   installProofDigest:continueBatch==='fake-digest'?'e'.repeat(64):proof.proofDigest,versionCatalogDigest:b.versions.catalogDigest,
   configurationRevisionPolicy:proof.configurationRevisionPolicy,expectedVersionsDigest:proof.expectedVersionsDigest}
 }))
 const verifier=configurationInstallVerifier(f.daemon,b.queue,readers)
 expect(()=>f.ui.registerConfigurationInstallVerifier(verifier)).toThrow('runtime_owner_required')
 if(continueBatch!=='no-reader'){
  f.daemon.registerConfigurationInstallVerifier(verifier)
  expect(()=>f.daemon.registerConfigurationInstallVerifier(verifier)).toThrow('configuration_install_verifier_conflict')
 }
 expect(await b.sample('node')).toMatchObject({state:'settled',drained:true})
 const port:ConfigurationActionDomainPort={
  materializeIn(d){
   d.prepare('INSERT INTO configuration_plans VALUES(?,?,?,?,?,?,?,?)').run(cfg,taskId,draftReceipt,1,evidenceDigest,1,1,Date.now())
   const ids=[step,second,'config-third']
   targets.forEach((target,i)=>d.prepare('INSERT INTO configuration_steps VALUES(?,?,?,?,?,?,?,?)').run(ids[i]!,cfg,target,'physical-'+target,baseRevision,i?1:0,1,null))
   return {configurationPlanId:cfg,planRevision:1,planControlRevision:1,scopeObjectRefs:targets,steps:targets.map((target,index)=>({
    stepId:ids[index]!,stepRevision:1,action:'configuration.install',targets:[target],binding:installed,args:{package_ref:'approved-fixture'},dependsOn:index===0?[]:[step],
    preflight:preflights[index]!,preflightHash:sha(preflights[index]!),expectedEffect:{kind:'fixture_version'},verify:{kind:'independent_postcheck'},rollback:{kind:'manual_only'}})),
    unsupportedSteps:[],command:{kind:'configuration_work',draftReceipt}}
  },
  validateApprovalIn(){if(!drained)throw Error('fixture_drain_expired')},
  validateCommitIn(tx,frozen){
   if(!drained||frozen.domain?.kind!=='configuration')throw Error('fixture_drain_expired')
  },
  committedIn(d,frozen,id){d.prepare('UPDATE configuration_steps SET operation_id=? WHERE step_id=? AND operation_id IS NULL').run(id,frozen.domain!.stepId)},
  observedIn(){},
  verifyPlanIn(){throw Error('configuration_postcheck_unproved')}
 }
 f.ui.registerConfigurationDomain(port)
 f.daemon.registerConfigurationDomain(port)
 const task=f.db.readTx(d=>d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!)
 const request={taskId,sessionId:'owner',requestKey:'configuration-preview',expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),
  expectedBindingRevision:1,expectedDomainRevision:1,expectedDomainControlRevision:1,expectedPlanRevision:0,issuer:{kind:'typed_command' as const},request:{draftKey:'fixture-draft'}}
 if(continueBatch==='no-reader'){
  // Same reviewed owner draft and SQL steps; only the proposed graph changes.
  const exact=port.materializeIn
  expect(b.queue.readiness({sessionId:'owner',draftKey:'fixture-draft',objectRef:'node2',expectedEvidenceDigest:evidenceDigest}))
   .toMatchObject({scope:{batch:1,canary:false,predecessorCount:1,batchCount:2,memberCount:2},executable:false})
  for(const change of ['skip-canary','omit-member','binding','wrong-draft']){
   port.materializeIn=(tx,q)=>{
    const draft=exact(tx,q)
    if(change==='skip-canary')draft.steps[1]!.dependsOn=[]
    if(change==='omit-member'){draft.scopeObjectRefs=draft.scopeObjectRefs.slice(0,1);draft.steps.pop()}
    if(change==='binding')draft.steps[1]!.binding={...installed,version:installed.version+1}
    return draft
   }
   expect(()=>f.ui.previewConfigurationWork({...request,...change==='wrong-draft'?{request:{draftKey:'other'}}:{}}))
    .toThrow('configuration_change_scope_mismatch')
   for(const table of ['configuration_plans','configuration_steps','work_mandates','action_owner_commands','ops_operations','physical_holds'])
    expect(f.count(table)).toBe(0)
  }
  port.materializeIn=exact
 }
 const p=f.ui.previewConfigurationWork(request)
 if(continueBatch==='no-reader'){
  const props=f.db.readTx(d=>d.prepare("SELECT proposal_id,params_digest FROM action_proposals WHERE review_id=? ORDER BY rowid").all(p.actionPreview.reviewId))
  const altered={...p.ownerCAS,requestKey:'config-altered',proposalId:String(props[0]!.proposal_id),expectedProposalDigest:String(props[0]!.params_digest),
   expectedPlanRevision:p.actionPreview.planVersion,steps:[{proposalId:String(props[1]!.proposal_id),stepId:second,dependsOn:[],mandatory:true as const}]}
  expect(()=>f.ui.preview(altered)).toThrow('configuration_change_scope_mismatch')
  const withoutDependency=[{proposalId:altered.proposalId,stepId:step,dependsOn:[],mandatory:true as const},...altered.steps]
  expect(()=>f.ui.preview({...altered,steps:withoutDependency})).toThrow('configuration_change_scope_mismatch')
  expect(f.count('action_plan_versions')).toBe(1)
 }
 expect(f.ui.previewConfigurationWork(request)).toMatchObject({configurationPlanId:cfg,duplicate:true})
 expect(f.db.readTx(d=>d.prepare('SELECT configuration_plan_id,benchmark_run_id,serving_plan_id,primary_group_id FROM action_plans WHERE plan_id=?').get(p.actionPreview.planId))).toEqual({
  configuration_plan_id:cfg,benchmark_run_id:null,serving_plan_id:null,primary_group_id:null})
 expect(f.count('run_assignments')).toBe(0)
 expect(f.count('ops_operations')).toBe(0)
 expect(()=>f.db.writeTx(d=>d.exec("INSERT OR REPLACE INTO configuration_steps SELECT 'another-step',configuration_plan_id,object_ref,physical_key,configuration_revision,batch_no,step_revision,operation_id FROM configuration_steps"))).toThrow('immutable_configuration_evidence')
 const approve={...p.ownerCAS,domainPreviewId:p.domainPreviewId,domainDigest:p.domainDigest,actionRefs:p.actionPreview.actions,decision:'approve' as const}
 expect(f.ui.approveConfigurationWork({...approve,requestKey:'config-first',confirmationPhase:1})).toMatchObject({decision:'confirm_required'})
 expect(f.daemon.ready()).toHaveLength(0)
 expect(f.ui.approveConfigurationWork({...approve,requestKey:'config-second',confirmationPhase:2})).toMatchObject({decision:'approve'})
 if(!proofMatchesDraft||continueBatch==='no-reader'||continueBatch==='fake-digest'){
  const mandate=f.db.readTx(tx=>tx.prepare('SELECT mandate_id FROM action_mandates WHERE step_execution_id=?').get(p.actionPreview.actions[0]!.stepExecutionId))
  expect(()=>f.daemon.prepareApproved(String(mandate!.mandate_id))).toThrow(!proofMatchesDraft?'configuration_install_proof_required':
   continueBatch==='no-reader'?'configuration_install_verifier_unavailable':'configuration_install_proof_changed')
  expect(f.daemon.ready()).toEqual([])
  expect(f.count('ops_operations')).toBe(0)
  expect(starts).toEqual([])
  await runtime.close()
  return
 }
 const ready=f.daemon.ready()[0]!
 if(continueBatch==='credential-drift'){
  credentialDrift=true
  expect(()=>f.daemon.commitApproved(ready,()=>{})).toThrow('configuration_install_proof_source_unavailable')
  expect(f.count('ops_operations')).toBe(0)
  await runtime.close()
  return
 }
 if(continueBatch==='restore-lost'||continueBatch==='artifact-drift'){
  const committed=f.daemon.commitApproved(ready,()=>{})
  restoreLost=continueBatch==='restore-lost';artifactDrift=!restoreLost
  expect(()=>f.daemon.consumeStartPermit(committed.permit!,{bindingDigest:committed.frozen.bindingDigest}))
   .toThrow(restoreLost?'configuration_install_restore_unproved':'configuration_install_artifact_unproved')
  expect(f.db.readTx(tx=>tx.prepare("SELECT wire_at FROM action_transport_attempts WHERE operation_id=? AND phase='start'").get(committed.operationId))).toMatchObject({wire_at:null})
  expect(starts).toEqual([])
  await runtime.close()
  return
 }
 drained=false
 await expect(runtime.dispatch(ready.actionMandateId)).rejects.toThrow('fixture_drain_expired')
 expect(f.count('ops_operations')).toBe(0)
 expect(starts).toEqual([])
 drained=true
 const result=await runtime.dispatch(ready.actionMandateId)
 expect(result).toMatchObject({state:'unknown',frozen:{domain:{kind:'configuration',configurationPlanId:cfg,stepId:step}}})
 expect(await runtime.dispatch(ready.actionMandateId)).toMatchObject({operationId:result.operationId,state:'unknown'})
 expect(starts).toEqual([result.requestKey])
 expect(f.db.readTx(d=>f.daemon.configurationOriginalIn(d,result.operationId))).toMatchObject({operationId:result.operationId,requestKey:result.requestKey})
 expect(f.count('ops_operations')).toBe(1)
 const requestRevision={sessionId:'owner',draftKey:'fixture-draft',objectRef:asset,operationId:result.operationId,originalRequestKey:result.requestKey}
 await expect(b.sample('node2')).rejects.toThrow('configuration_change_predecessor_unverified')
 const frozenTarget=f.daemon.original(result.operationId).frozen.targetSnapshot.targets[0]!
 const resolveLedger=(d:Parameters<typeof ledgerConfigurationRevisionIn>[0])=>({topologyRevision:1,targets:[{...frozenTarget,
  configurationRevision:ledgerConfigurationRevisionIn(d,asset,asset)}]})
 const store={writeTx:f.db.writeTx.bind(f.db),controlPlane:{role:'daemon' as const}}
 const impact=(invalidationId:string,operationId=result.operationId,sessionId='owner',objectRef=asset)=>
  f.db.readTx(tx=>configurationImpactSourceIn(tx,f.daemon,{sessionId,objectRef,operationId,invalidationId},b.readers,b.clock.at))
 expect(()=>impact('guessed-before-exit')).toThrow()
 const commit=()=>commitConfigurationLedgerTransition(store,f.daemon,requestRevision,Date.now,resolveLedger)
 expect(commit).toThrow('configuration_ledger_original_exit_unproved')
 expect(f.count('pod_delivery_invalidations')).toBe(0)
 expect(await runtime.reconcile(result.operationId)).toMatchObject({state:'completed',remoteJobId:'local-fixture-job:1'})
 expect(lookups).toEqual([result.requestKey])
 const local=commit()
 expect(local).toMatchObject({state:'recorded',objectRef:asset,operationId:result.operationId,priorConfigurationRevision:baseRevision,replayed:false})
 expect(()=>impact(local.invalidationId)).toThrow()
 expect(local.configurationRevision).not.toEqual(baseRevision)
 expect(local.configurationRevision).not.toEqual('untrusted-remote-value')
 expect(commit()).toMatchObject({configurationRevision:local.configurationRevision,replayed:true})
 expect(f.count('pod_delivery_invalidations')).toBe(1)
 expect(f.count('physical_holds')).toBe(targets.length)
 expect(()=>commitConfigurationLedgerTransition({...store,controlPlane:{role:'ui'}},f.daemon,requestRevision,Date.now,resolveLedger)).toThrow('configuration_ledger_daemon_required')
 if(continueBatch!=='missing'){
  // Advance from the committed transition, not wall time spent running assertions.
  b.clock.at=local.recordedAt!+1
  b.clock.installed=true
  expect(b.status()).toMatchObject({current:false})
  await expect(b.sample('node2')).rejects.toThrow('configuration_change_predecessor_unverified')
  b.clock.healthy=false
  await expect(b.postcheck(requestRevision)).rejects.toThrow('configuration_postcheck_business_unhealthy')
  await expect(b.sample('node2')).rejects.toThrow('configuration_change_predecessor_unverified')
  b.clock.at++
  b.clock.healthy=true
  const check=await b.postcheck(requestRevision)
  expect(check.receipt.configurationRevision).toBe(local.configurationRevision)
  const changes=()=>f.db.readTx(tx=>tx.prepare('SELECT total_changes() n').get()!.n)
  const beforeRead=changes(),source=impact(local.invalidationId)
  expect(source).toMatchObject({kind:'configuration_impact_source',executable:false,previewAvailable:false,
   objectRef:asset,physicalKey:'physical-'+asset,operationId:result.operationId,invalidationId:local.invalidationId,
   generation:1,configurationRevision:local.configurationRevision,priorConfigurationRevision:baseRevision,
   changedFields:['dtk.version'],requires:['verified_reservation_release','published_profile','affected_scope_review','new_benchmark_approval','new_serving_delivery']})
  expect(impact(local.invalidationId)).toEqual(source)
  expect(()=>impact('unrelated')).toThrow()
  expect(()=>impact(local.invalidationId,'unrelated')).toThrow()
  expect(()=>impact(local.invalidationId,result.operationId,'guest')).toThrow()
  expect(()=>impact(local.invalidationId,result.operationId,'owner','node2')).toThrow()
  expect(changes()).toBe(beforeRead)
  expect(f.count('benchmark_plan_previews')).toBe(0)
  expect(f.count('ops_operations')).toBe(1)
  expect(starts).toEqual([result.requestKey])
  expect(f.db.readTx(d=>d.prepare('SELECT hold_id FROM physical_holds WHERE released_at IS NULL').all())).toHaveLength(targets.length)
  expect(await b.sample('node2')).toMatchObject({state:'settled',drained:true})
  expect(b.nextDrain()).toMatchObject({observedAt:b.clock.at})
  expect(b.status()).toMatchObject({current:false})
  b.clock.revoked=true
  expect(()=>impact(local.invalidationId)).toThrow('configuration_postcheck_source_changed')
  expect(b.nextDrain).toThrow('configuration_change_basis_unavailable')
  b.clock.revoked=false
  b.clock.at+=30001
  expect(()=>impact(local.invalidationId)).toThrow('configuration_change_predecessor_unverified')
  expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
  b.clock.at-=30001
  expect(b.nextDrain()).toMatchObject({observedAt:b.clock.at})
  const [next]=f.daemon.ready()
  expect(next?.stepExecutionId).toBe(p.actionPreview.actions[1]!.stepExecutionId)
  // Check the entire denominator, not only the member requested by the UI.
  for(const sql of [
   "INSERT INTO pod_delivery_invalidations VALUES('unrelated','node','configuration_changed',1)",
   "INSERT INTO pod_delivery_invalidations VALUES('unrelated','node2','configuration_changed',1)",
   "UPDATE ops_assets SET revision=revision+1 WHERE object_ref='node'",
   "UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1 WHERE singleton=1",
   "UPDATE configuration_plans SET control_revision=2 WHERE configuration_plan_id='config-plan'"
  ]){
   expect(()=>f.db.writeTx(tx=>{
    tx.exec(sql)
    expect(()=>b.drainIn(tx,'node2'),sql).toThrow(/configuration_change_/)
    throw Error('fixture_rollback')
   })).toThrow('fixture_rollback')
  }
  if(continueBatch.startsWith('version-')||continueBatch.startsWith('business-')){
   b.clock.at+=2
   const prior=f.count('configuration_postchecks')
   b.clock.installed=false
   b.clock.versionAt=local.recordedAt!-1
   await expect(b.postcheck(requestRevision,'old')).rejects.toThrow('configuration_postcheck_versions_unproved')
   b.clock.versionAt=0
   b.clock.versionWrongKey=true
   await expect(b.postcheck(requestRevision,'wrong')).rejects.toThrow('configuration_postcheck_versions_unproved')
   b.clock.versionWrongKey=false
   expect(f.count('configuration_postchecks')).toBe(prior)
   expect(f.daemon.ready()).toHaveLength(1)
   b.clock.installed=continueBatch!=='version-drift'
   b.clock.missing=continueBatch==='version-missing'
   b.clock.offline=continueBatch==='version-offline'?'versions':continueBatch==='business-offline'?'business':''
   const business=continueBatch.startsWith('business-')
   const versionUnavailable=continueBatch==='version-offline'||continueBatch==='version-mcp-error'
   b.clock.mcpError=continueBatch.endsWith('-mcp-error')?(business?'business':'versions'):''
   const failure=business?'configuration_postcheck_business_unavailable':'configuration_postcheck_versions_unproved'
   if(b.clock.mcpError){
    b.clock.badIdentity=business
    b.clock.versionWrongKey=!business
    await expect(b.postcheck(requestRevision,'wrong-error')).rejects.toThrow(business?'serving_probe_result_unavailable':failure)
    expect(f.count('configuration_postchecks')).toBe(prior)
    expect(f.daemon.ready()).toHaveLength(1)
    b.clock.badIdentity=b.clock.versionWrongKey=false
    // Even a well-formed "successful" payload on a wire error is not
    // evidence. Its timestamp must not be used to order the uncertainty.
    if(business)b.clock.probeAt=b.clock.at-1
    else b.clock.versionAt=b.clock.at-1
   }
   await expect(b.postcheck(requestRevision,'fresh-check')).rejects.toThrow(failure)
   expect(f.count('configuration_postchecks')).toBe(prior+1)
   expect(f.daemon.ready()).toHaveLength(0)
   expect(()=>f.daemon.commitApproved(next!,()=>{})).toThrow('configuration_predecessor_postcheck_required')
   expect(f.count('ops_operations')).toBe(1)
   expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
   expect(f.count('physical_holds')).toBe(2)
   const latest=JSON.parse(String(f.db.readTx(d=>d.prepare('SELECT evidence_json FROM configuration_postchecks ORDER BY rowid DESC LIMIT 1').get()!.evidence_json)))
   expect(latest).toMatchObject({outcome:business?'business_unavailable':b.clock.missing?'versions_missing':
    b.clock.installed?'versions_unavailable':'versions_different',healthy:null,probeDigest:null,observedAt:null,
    versionObservedAt:versionUnavailable?null:b.clock.at,effectiveAt:b.clock.at})
   b.clock.installed=true
   b.clock.offline=b.clock.mcpError=''
   b.clock.missing=false
   b.clock.at+=2
   await expect(b.postcheck(requestRevision,'fresh-check')).rejects.toThrow(failure)
   expect(f.count('configuration_postchecks')).toBe(prior+1)
   // A newer probe cannot clear an old version sample; likewise the
   // version timestamp cannot clear a business-read uncertainty.
   if(business)b.clock.probeAt=b.clock.at-2
   else b.clock.versionAt=b.clock.at-2
   await b.postcheck(requestRevision,'same-time')
   expect(f.daemon.ready()).toHaveLength(0)
   expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
   b.clock.at++
   b.clock.versionAt=b.clock.probeAt=0
   await b.postcheck(requestRevision,'current')
   expect(f.daemon.ready()).toHaveLength(1)
   expect(starts).toEqual([result.requestKey])
   await runtime.close()
   return
  }
  if(continueBatch==='release'||continueBatch==='final-send'){
   const secondCommit=f.daemon.commitApproved(next!,()=>{})
   if(continueBatch==='final-send'){
    b.clock.at+=2
    b.clock.healthy=false
    await expect(b.postcheck(requestRevision)).rejects.toThrow('configuration_postcheck_business_unhealthy')
    expect(()=>f.daemon.consumeStartPermit(secondCommit.permit!,{bindingDigest:secondCommit.frozen.bindingDigest})).toThrow('configuration_predecessor_postcheck_required')
    expect(f.db.readTx(tx=>tx.prepare("SELECT wire_at FROM action_transport_attempts WHERE operation_id=? AND phase='start'").get(secondCommit.operationId))).toMatchObject({wire_at:null})
   }else{
    f.daemon.consumeStartPermit(secondCommit.permit!,{bindingDigest:secondCommit.frozen.bindingDigest})
    expect(await runtime.reconcile(secondCommit.operationId)).toMatchObject({state:'completed'})
    const req2={...requestRevision,objectRef:'node2',operationId:secondCommit.operationId,originalRequestKey:secondCommit.frozen.requestKey}
    commitConfigurationLedgerTransition(store,f.daemon,req2)
    b.clock.at=Date.now()
    await b.postcheck(req2)
    const t=f.db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId)!)
    const release=()=>f.daemon.releaseReservation({...p.ownerCAS,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),
     requestKey:'release-check',reservationId:secondCommit.frozen.reservationId,evidenceRefs:['fixture:postcheck']})
    // A current positive reaches (but cannot replace) the independent domain guard.
    expect(release).toThrow('configuration_postcheck_unproved')
    b.clock.at++
    b.clock.healthy=false
    await expect(b.postcheck(req2)).rejects.toThrow('configuration_postcheck_business_unhealthy')
    expect(release).toThrow('configuration_plan_postcheck_required')
   }
   expect(f.db.readTx(d=>d.prepare('SELECT hold_id FROM physical_holds WHERE released_at IS NULL').all())).toHaveLength(2)
   await runtime.close()
   return
  }
  if(continueBatch==='sibling'){
   expect(await b.sample('node3')).toMatchObject({state:'settled',drained:true})
   const pair=f.daemon.ready()
   expect(pair).toHaveLength(2)
   await runtime.tick()
   const dispatched=pair.map(x=>f.daemon.committed(x.actionMandateId)).filter(x=>x!==undefined)
   expect(dispatched).toHaveLength(1)
   const sent=dispatched[0]!,objectRef=sent.frozen.targetSnapshot.targets[0]!.objectRef,remaining=objectRef==='node2'?'node3':'node2'
   const req={...requestRevision,objectRef,operationId:sent.operationId,originalRequestKey:sent.requestKey}
   expect(f.daemon.ready()).toHaveLength(0)
   expect(await runtime.reconcile(sent.operationId)).toMatchObject({state:'completed'})
   const transition=commitConfigurationLedgerTransition(store,f.daemon,req)
   expect(f.daemon.ready()).toHaveLength(0)
   b.clock.at=Date.now()
   expect((await b.postcheck(req)).receipt.configurationRevision).toBe(transition.configurationRevision)
   expect(f.db.readTx(tx=>b.drainIn(tx,remaining))).toMatchObject({observedAt:check.receipt.observedAt})
   expect(f.daemon.ready()).toHaveLength(1)
   expect(f.count('ops_operations')).toBe(2)
   expect(f.count('physical_holds')).toBe(3)
   expect(b.status()).toMatchObject({current:false})
   b.clock.at++
   b.clock.healthy=false
   await expect(b.postcheck(req)).rejects.toThrow('configuration_postcheck_business_unhealthy')
   expect(f.daemon.ready()).toHaveLength(0)
   expect(()=>f.db.readTx(tx=>b.drainIn(tx,remaining))).toThrow('configuration_change_predecessor_unverified')
   await runtime.close()
   f.handle.close()
   const reopened=openStore(f.home,()=>{})
   try{
    const authority=new ActionAuthority(reopened.db,f.owner)
    authority.registerBindingAdapter('manual_sync_mcp',configAdapter)
    expect(()=>b.reopenedDrain(reopened.db,authority,remaining)).toThrow('configuration_change_predecessor_unverified')
    expect(reopened.db.readTx(d=>d.prepare('SELECT hold_id FROM physical_holds WHERE released_at IS NULL').all())).toHaveLength(3)
   }finally{reopened.close()}
   return
  }
  if(continueBatch==='veto'){
   b.clock.at+=2
   b.clock.healthy=false
   const prior=f.count('configuration_postchecks')
   await expect(b.postcheck(requestRevision,'ui-check',30000,true)).rejects.toThrow('configuration_postcheck_daemon_required')
   b.clock.badIdentity=true
   await expect(b.postcheck(requestRevision)).rejects.toThrow('serving_probe_result_unavailable')
   b.clock.badIdentity=false
   b.clock.revoked=true
   await expect(b.postcheck(requestRevision)).rejects.toThrow('configuration_postcheck_source_changed')
   b.clock.revoked=false
   b.clock.probeAt=local.recordedAt!-1
   await expect(b.postcheck(requestRevision)).rejects.toThrow('serving_probe_result_unavailable')
   b.clock.probeAt=0
   await expect(b.postcheck({...requestRevision,originalRequestKey:'wrong'})).rejects.toThrow('configuration_postcheck_original_unproved')
   expect(f.count('configuration_postchecks')).toBe(prior)
   expect(f.daemon.ready()).toHaveLength(1)
   // A fresh request at exactly 10 ms can reach the probe; at 11 ms
   // the original transition is too old, even if the probe is healthy.
   const rejectedAt=local.recordedAt!+10
   b.clock.at=rejectedAt
   await expect(b.postcheck(requestRevision,'negative',10)).rejects.toThrow('configuration_postcheck_business_unhealthy')
   expect(f.daemon.ready()).toHaveLength(0)
   expect(()=>f.daemon.commitApproved(next!,()=>{})).toThrow('configuration_predecessor_postcheck_required')
   b.clock.healthy=true
   b.clock.at=rejectedAt+1
   await expect(b.postcheck(requestRevision,'expired-original',10)).rejects.toThrow('configuration_postcheck_original_unproved')
   expect(f.count('configuration_postchecks')).toBe(prior+1)
   // Replaying the negative request must return its original verdict after expiry.
   b.clock.at=rejectedAt+11
   await expect(b.postcheck(requestRevision,'negative',10)).rejects.toThrow('configuration_postcheck_business_unhealthy')
   expect(f.count('configuration_postchecks')).toBe(prior+1)
   expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
   // Neither equal-time green nor an out-of-order earlier green can clear a veto.
   for(const when of [rejectedAt,rejectedAt-1]){
    b.clock.probeAt=when
    await b.postcheck(requestRevision,'late:'+when)
    expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
    expect(f.daemon.ready()).toHaveLength(0)
   }
   b.clock.probeAt=0
   await b.postcheck(requestRevision,'fresh-green')
   expect(b.nextDrain()).toMatchObject({observedAt:check.receipt.observedAt})
   expect(f.daemon.ready()).toHaveLength(1)
   expect(f.count('ops_operations')).toBe(1)
   expect(starts).toEqual([result.requestKey])
   await runtime.close()
   return
  }
  if(continueBatch==='advance'){
   const secondCommit=f.daemon.commitApproved(next!,()=>{})
   expect(secondCommit.frozen.domain).toMatchObject({kind:'configuration',configurationPlanId:cfg,stepId:second})
   expect(secondCommit.frozen.requestKey).not.toBe(result.requestKey)
   expect(f.count('ops_operations')).toBe(2)
   expect(f.count('physical_holds')).toBe(2)
   expect(starts).toEqual([result.requestKey])
   await runtime.close()
   return
  }
  const liveTask=f.db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId)!)
  f.ui.withdrawApproval({...p.ownerCAS,expectedTaskRevision:Number(liveTask.revision),expectedControlRevision:Number(liveTask.control_revision),
   requestKey:'withdraw-batch',reviewId:p.actionPreview.reviewId,reason:'withdrawn'})
  expect(b.nextDrain).toThrow('configuration_change_predecessor_unverified')
  expect(()=>impact(local.invalidationId)).toThrow('configuration_change_predecessor_unverified')
  const retained=f.count('configuration_postchecks')
  b.clock.at++
  b.clock.healthy=false
  await expect(b.postcheck(requestRevision)).rejects.toThrow('configuration_change_predecessor_unverified')
  expect(f.count('configuration_postchecks')).toBe(retained)
  expect(f.daemon.ready()).toHaveLength(0)
  expect(f.count('ops_operations')).toBe(1)
  await runtime.close()
  return
 }
 f.db.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('fixture-unrelated','node','configuration_changed',?)").run(Date.now()))
 expect(()=>f.db.readTx(d=>readConfigurationLedgerTransitionIn(d,f.daemon,requestRevision,Date.now(),resolveLedger))).toThrow('configuration_change_scope_changed')
 expect(f.daemon.ready()).toEqual([])
 expect(f.count('ops_operations')).toBe(1)
 await runtime.close()
})

it('does not restore an older archive over a configuration Ledger invalidation',()=>{
 const f=fixture(),taskId=new TaskControl(f.db).createTask('owner','配置归档夹具','general'),evidenceDigest='8'.repeat(64)
 f.ui.retainConfigurationDraft({sessionId:'owner',requestKey:'archive-draft',expectedGeneration:1,intentDigest:'7'.repeat(64)},()=>({
  executable:false as const,plan:{generation:1},evidence:{evidenceDigest}
 }))
 f.db.writeTx(d=>d.prepare('INSERT INTO configuration_plans VALUES(?,?,?,?,?,?,?,?)').run(
  'cfg-archive',taskId,f.ui.configurationDraftIn(d,{sessionId:'owner',requestKey:'archive-draft'})!.receiptKey,1,evidenceDigest,1,1,1))
 f.handle.close();f.owner.close()
 const older=join(f.home,'..','configuration-before-ledger-'+randomUUID())
 cleanup.push(()=>rmSync(older,{recursive:true,force:true}))
 backup(f.home,older)
 const opened=openStore(f.home,()=>{})
 try{opened.db.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES(?,?,'configuration_changed',?)")
  .run('configuration-action:'+'9'.repeat(64),'node',1))}finally{opened.close()}
 expect(()=>restore(f.home,older)).toThrow('target has unrepresented live evidence: configuration Ledger revision')
})
