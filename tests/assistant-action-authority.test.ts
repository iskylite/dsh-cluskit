import {afterEach,describe,it,expect} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {ActionAuthority,type ActionBindingAdapter,type ActionBindingDefinition,type ActionProposal,type FrozenAction} from '../packages/plugin-ops-store/src/action-authority.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
const clean:(()=>void)[]=[];afterEach(()=>{for(const f of clean.splice(0).reverse())f()})
function setup(){const home=mkdtempSync(join(tmpdir(),'action-authority-'));clean.push(()=>rmSync(home,{recursive:true,force:true}));const h=openStore(home,()=>{});clean.push(()=>{try{h.close()}catch{}});const db=h.db,owner=acquireRuntimeOwner(home,'embedded');clean.push(()=>owner.close());const identity=new AssistantIdentity(db);identity.bind('owner');db.writeTx(d=>{d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p','p','single_model','fixture/model','fixture/model',1,1,1)").run();for(let i=1;i<=2;i++)d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,'node',?,?,'debugging',1,1)").run('node-'+i,'Fixture node '+i,'physical-'+i)})
 const inbox=new AssistantInbox(db),runtime=new TaskRuntime(db,owner),authority=new ActionAuthority(db,owner),tasks=new TaskControl(db)
 const supported={supported:true,verified:true,evidenceRefs:['fixture:validated-protocol']},unsupported={supported:false,verified:false,evidenceRefs:[]}
 const definition:ActionBindingDefinition={action:'benchmark.inspect',effect:'device_write',transportKind:'cluskit2_benchmark',providerId:'fixture-provider',providerRevision:'1',toolName:'bench_run',toolDigest:'fixture-schema',inputSchema:{type:'object'},outputSchema:null,argsTemplate:{kind:'identity'},targetMapping:{kind:'cluskit2_benchmark_v1'},effectMapping:{kind:'cluskit2_benchmark_v1'},risk:'write',verification:'automatic',capabilities:{start:supported,lookup:supported,status:supported,evidence:supported,cancel:unsupported,verify:supported,compensate:unsupported},idempotency:'original_key',maxTargets:16,timeoutMs:10000}
 const adapter:ActionBindingAdapter={validateBindingIn(_d,b){return b},validateArgumentsIn(_d,_b,args,t){const a=args as Record<string,unknown>;if(a.mode!=='inspect'||a.nodes!==t.targets.map(x=>(x.snapshot as {address:string}).address).join(',')||typeof a.idempotency_key!=='string'||a.sync!==false)throw Error('fixture_args_invalid')},validateVerificationIn(d,f,evidence){if(JSON.stringify(f.verify)!==JSON.stringify({kind:'remote_exit'})||JSON.stringify(f.expectedEffect)!==JSON.stringify({kind:'execution_completed'}))throw Error('action_verification_unavailable');if(!evidence.some(ref=>ref.startsWith('ops-effect-receipt:')&&d.prepare("SELECT 1 FROM ops_effect_receipts WHERE receipt_id=? AND operation_id=? AND remote_exit_verified=1 AND outcome='completed'").get(ref.slice(19),f.operationId)))throw Error('action_verification_unavailable')}}
 authority.registerBindingAdapter('cluskit2_benchmark',adapter);authority.registerConsumer('cluskit2_benchmark');authority.registerTargetResolver((d,refs)=>({topologyRevision:Number(d.prepare('SELECT topology_revision FROM runtime_state').get()!.topology_revision),targets:refs.map(ref=>{const a=d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(ref);if(!a)throw Error('fixture_unknown_target');return {objectRef:ref,physicalKey:String(a.physical_key),revision:Number(a.revision),configurationRevision:'fixture:1',snapshot:{address:ref+'.fixture',lifecycle:String(a.lifecycle_state)}}})}));authority.registerReservationValidator((d,q)=>{for(const t of q.targets.targets){const hold=d.prepare('SELECT hold_id FROM physical_holds WHERE physical_key=? AND released_at IS NULL').get(t.physicalKey);if(hold&&!q.heldIds.includes(String(hold.hold_id)))throw Error('hold_conflict')}})
 const binding=authority.reviewBinding({sessionId:'owner',expectedRevision:0,expectedBindingRevision:1,requestKey:'binding',definition})
 const input=inbox.admit({sessionId:'owner',clientMessageId:randomUUID(),content:'只读规划明确对象的测试动作'}),taskId=inbox.commit({sessionId:'owner',requestKey:randomUUID(),decisions:[{inputId:input.inputId,kind:'accept',title:'动作测试'}]}).results[0]!.taskId!
 const cas=()=>{const bindingView=identity.current()!;return db.readTx(d=>{const t=d.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)!;return {sessionId:bindingView.displaySessionId,taskId,expectedTaskRevision:Number(t.revision),expectedControlRevision:Number(t.control_revision),expectedBindingRevision:bindingView.revision,requestKey:randomUUID()}})}
 const adopt=()=>authority.adoptWork({...cas(),ownerInputId:input.inputId,quote:'只读规划明确对象的测试动作',span:{start:0,end:'只读规划明确对象的测试动作'.length},scope:{objectRefs:['node-1','node-2'],actionKinds:['benchmark.inspect'],materialIds:[]}})
 const claim=()=>{const ref=runtime.claimNext()!;for(const delivery of runtime.deliveries(ref)){runtime.markDelivered(ref,delivery.messageId,1);runtime.markIncluded(ref,delivery.messageId,1)}return ref}
 const proposal=(factId:string,target='node-1'):Omit<ActionProposal,'requestKey'>=>({action:'benchmark.inspect',targets:[target],args:{mode:'inspect'},evidenceRefs:['facts:'+factId],expectedEffect:{kind:'execution_completed'},verify:{kind:'remote_exit'},rollback:{kind:'none'}})
 const ready=(multi=false)=>{adopt();const ref=claim(),facts=authority.facts(ref,{targetRefs:['node-1','node-2']}),receipt=multi?authority.proposePlan(ref,{requestKey:'propose',steps:[{localKey:'one',dependsOn:[],proposal:proposal(facts.factsId)},{localKey:'two',dependsOn:['one'],proposal:proposal(facts.factsId,'node-2')}]}):authority.propose(ref,{requestKey:'propose',...proposal(facts.factsId)});runtime.endAssignment(ref);const preview=authority.preview({...cas(),proposalId:receipt.proposalId,expectedProposalDigest:receipt.proposalDigest,expectedPlanRevision:0});const decision=authority.decide({...cas(),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve'});return {ref,receipt,preview,decision}}
 const exit=(f:FrozenAction,event='exit')=>authority.recordObservation(authority.sealObservation(adapter,{eventId:event,operationId:f.operationId,providerId:f.providerId,providerRevision:f.providerRevision,requestKey:f.requestKey,remoteJobId:'job:'+f.stepExecutionId,state:'completed',remoteExitVerified:true,remoteExitGeneration:'a'.repeat(32),raw:{fixture:'original-key exit'},observedAt:Date.now()},'lookup'),{expectedWaitVersion:1})
 return {home,h,db,owner,identity,inbox,runtime,authority,tasks,adapter,definition,binding,input,taskId,cas,adopt,claim,proposal,ready,exit}
}
describe('human-only action authority and persistent occurrence',()=>{
 it('creates only read_plan WorkMandate on accept and requires exact current owner typed scope',()=>{const f=setup(),before=f.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_revisions').get()!.n);const ref=f.claim();expect(f.authority.workerProof(ref)).toMatchObject({available:false,reason:'action_scope_unresolved'});expect(()=>f.authority.adoptWork({...f.cas(),sessionId:'other',ownerInputId:f.input.inputId,quote:'只读规划明确对象的测试动作',span:{start:0,end:14},scope:{objectRefs:['node-1'],actionKinds:['benchmark.inspect'],materialIds:[]}})).toThrow('assistant_scope_denied');expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_revisions').get()!.n)).toBe(before)})
 it('persists proposal, waiting result and approval atomically without a second report or Operation',()=>{const f=setup();f.adopt();const c=f.claim(),facts=f.authority.facts(c,{targetRefs:['node-1']}),q={requestKey:'p',...f.proposal(facts.factsId)},r=f.authority.propose(c,q);expect(r).toMatchObject({terminal:true,reviewRequired:true});expect(f.authority.propose(c,q)).toMatchObject({duplicate:true,resultId:r.resultId});expect(f.db.readTx(d=>d.prepare('SELECT state FROM task_runs WHERE run_id=?').get(c.runId)?.state)).toBe('waiting');expect(f.db.readTx(d=>d.prepare("SELECT kind,state FROM run_wait_members WHERE target_ref=?").get(r.reviewId))).toEqual({kind:'approval',state:'open'});expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)})
 it('uses one fresh process permit and returns the same Operation on retries without another Start right',()=>{const f=setup(),r=f.ready(),mandate=r.decision.actionMandateId!,frozen=f.authority.prepareApproved(mandate),one=f.authority.commitApproved({actionMandateId:mandate,stepExecutionId:frozen.stepExecutionId},()=>{}),two=f.authority.commitApproved({actionMandateId:mandate,stepExecutionId:frozen.stepExecutionId},()=>{});expect(one.fresh).toBe(true);expect(two).toMatchObject({operationId:one.operationId,fresh:false});expect(two.permit).toBeUndefined();expect(()=>f.authority.consumeStartPermit({} as never,{bindingDigest:frozen.bindingDigest})).toThrow('action_start_permit_invalid');f.authority.consumeStartPermit(one.permit!,{bindingDigest:frozen.bindingDigest});expect(()=>f.authority.consumeStartPermit(one.permit!,{bindingDigest:frozen.bindingDigest})).toThrow('action_start_permit_invalid');expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM action_transport_attempts WHERE phase='start'").get()!.n)).toBe(1)})
 it('rechecks prepared transport and owner/control revocation immediately before consuming a fresh permit',()=>{const f=setup(),r=f.ready(),frozen=f.authority.prepareApproved(r.decision.actionMandateId!),commit=f.authority.commitApproved({actionMandateId:frozen.actionMandateId,stepExecutionId:frozen.stepExecutionId},()=>{});f.tasks.control(f.taskId,'pause',2,'最后发送前暂停');expect(()=>f.authority.consumeStartPermit(commit.permit!,{bindingDigest:frozen.bindingDigest})).toThrow('action_current_fence_changed');expect(f.db.readTx(d=>d.prepare('SELECT wire_at FROM action_transport_attempts').get()?.wire_at)).toBeNull();expect(f.authority.original(commit.operationId).requestKey).toBe(frozen.requestKey)})
 it('holds the complete DAG reservation, starts only dependencies ready and promotes no Worker after only the first exit',()=>{const f=setup(),r=f.ready(true);expect(r.preview.actions).toHaveLength(2);const initial=f.authority.ready();expect(initial).toHaveLength(1);const a=f.authority.commitApproved(initial[0]!,()=>{});f.authority.consumeStartPermit(a.permit!,{bindingDigest:a.frozen.bindingDigest});const exited=f.exit(a.frozen,'first-exit');expect(exited.waitClosed).toBe(true);f.runtime.advanceWaits();expect(f.runtime.claimNext()).toBeUndefined();expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(2);const second=f.authority.ready();expect(second).toHaveLength(1);expect(second[0]!.stepExecutionId).not.toBe(initial[0]!.stepExecutionId);const b=f.authority.commitApproved(second[0]!,()=>{});f.authority.consumeStartPermit(b.permit!,{bindingDigest:b.frozen.bindingDigest});f.exit(b.frozen,'second-exit');f.runtime.advanceWaits();expect(f.runtime.claimNext()).toBeDefined();expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(2)})
 it('settles only sealed original-key exits and requires an independent verification before root release',()=>{const f=setup(),r=f.ready(),ready=f.authority.ready()[0]!,op=f.authority.commitApproved(ready,()=>{});f.authority.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest});expect(()=>f.authority.recordObservation({} as never,{expectedWaitVersion:1})).toThrow('action_observation_seal_required');const receipt=f.exit(op.frozen);expect(receipt).toMatchObject({applied:true,waitClosed:true});expect(f.db.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()?.released_at)).toBeNull();expect(()=>f.authority.releaseReservation({...f.cas(),reservationId:op.frozen.reservationId,evidenceRefs:[]})).toThrow('action_verification_unavailable');expect(f.authority.releaseReservation({...f.cas(),reservationId:op.frozen.reservationId,evidenceRefs:['ops-effect-receipt:'+receipt.receiptId]})).toEqual({released:true});expect(f.db.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()?.released_at)).not.toBeNull()})
 it('keeps identical adoption and new-key equivalent proposals on the same formal execution and original Operation',()=>{
  const f=setup(),r=f.ready(),first=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(first.permit!,{bindingDigest:first.frozen.bindingDigest});const before=f.db.readTx(d=>d.prepare('SELECT current_contract_revision FROM tasks WHERE id=?').get(f.taskId)!.current_contract_revision);f.adopt();expect(f.db.readTx(d=>d.prepare('SELECT current_contract_revision FROM tasks WHERE id=?').get(f.taskId)!.current_contract_revision)).toBe(before)
  f.exit(first.frozen);f.runtime.advanceWaits();f.authority.adoptWork({...f.cas(),ownerInputId:f.input.inputId,quote:'只读规划明确对象的测试动作',span:{start:0,end:'只读规划明确对象的测试动作'.length},scope:{objectRefs:['node-1'],actionKinds:['benchmark.inspect'],materialIds:[]}});const ref=f.claim(),facts=f.authority.facts(ref,{targetRefs:['node-1']}),proposal=f.authority.propose(ref,{requestKey:'another-rpc-key',...f.proposal(facts.factsId)});f.runtime.endAssignment(ref);const preview=f.authority.preview({...f.cas(),proposalId:proposal.proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:r.preview.planVersion});expect(preview.stepExecutionId).toBe(r.preview.stepExecutionId);const decision=f.authority.decide({...f.cas(),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,decision:'approve'});const replay=f.authority.committed(decision.actionMandateId!)!;expect(replay.operationId).toBe(first.operationId);expect(f.authority.commitApproved({actionMandateId:decision.actionMandateId!,stepExecutionId:preview.stepExecutionId},()=>{})).toMatchObject({operationId:first.operationId,fresh:false});expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(1)
 })
 it('requires independent persistent cancel confirmations and consumes a cancel permit only once while ACK retains usage',()=>{
  const f=setup();f.authority.reviewBinding({sessionId:'owner',bindingId:f.binding.bindingId,expectedRevision:1,expectedBindingRevision:1,requestKey:'enable-cancel',definition:{...f.definition,capabilities:{...f.definition.capabilities,cancel:{supported:true,verified:false,evidenceRefs:[]}}}});f.ready();const commit=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(commit.permit!,{bindingDigest:commit.frozen.bindingDigest});const obs={eventId:'started',operationId:commit.operationId,providerId:commit.frozen.providerId,providerRevision:commit.frozen.providerRevision,requestKey:commit.frozen.requestKey,remoteJobId:'original-job',state:'accepted' as const,remoteExitVerified:false,remoteExitGeneration:null,raw:{},observedAt:Date.now()};f.authority.recordObservation(f.authority.sealObservation(f.adapter,obs,'start'),{expectedWaitVersion:1});expect(()=>f.authority.commitCancel({...f.cas(),operationId:commit.operationId},()=>{})).toThrow('action_cancel_requires_paused_task');f.tasks.control(f.taskId,'pause',f.cas().expectedControlRevision,'停止新动作后申请原作业取消');const first=f.authority.commitCancel({...f.cas(),operationId:commit.operationId,confirmationPhase:1},()=>{});expect(first).toMatchObject({decision:'confirm_required',fresh:false});const q={...f.cas(),operationId:commit.operationId,confirmationPhase:2 as const},second=f.authority.commitCancel(q,()=>{});expect(second).toMatchObject({decision:'approved',fresh:true});expect(f.authority.commitCancel(q,()=>{}).permit).toBeUndefined();const send=f.authority.consumeCancelPermit(second.permit!,{operationId:commit.operationId,bindingDigest:commit.frozen.bindingDigest});expect(send.remoteJobId).toBe('original-job');expect(()=>f.authority.consumeCancelPermit(second.permit!,{operationId:commit.operationId,bindingDigest:commit.frozen.bindingDigest})).toThrow('action_cancel_permit_invalid');f.authority.recordObservation(f.authority.sealObservation(f.adapter,{...obs,eventId:'cancel-ack',state:'cancelled',remoteExitVerified:true,remoteExitGeneration:'b'.repeat(32)},'cancel'),{expectedWaitVersion:1});expect(f.authority.original(commit.operationId).state).toBe('dispatched');expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(0);expect(f.db.readTx(d=>d.prepare('SELECT closed_at FROM ops_waits').get()!.closed_at)).toBeNull()
 })
 it('invalidates a prepared cancel permit on a newer control revision without another cancel attempt',()=>{
  const f=setup();f.authority.reviewBinding({sessionId:'owner',bindingId:f.binding.bindingId,expectedRevision:1,expectedBindingRevision:1,requestKey:'cancel-binding',definition:{...f.definition,capabilities:{...f.definition.capabilities,cancel:{supported:true,verified:false,evidenceRefs:[]}}}});f.ready();const op=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest});f.authority.recordObservation(f.authority.sealObservation(f.adapter,{eventId:'job',operationId:op.operationId,providerId:op.frozen.providerId,providerRevision:op.frozen.providerRevision,requestKey:op.frozen.requestKey,remoteJobId:'job',state:'running',remoteExitVerified:false,remoteExitGeneration:null,raw:{},observedAt:Date.now()},'start'),{expectedWaitVersion:1});f.tasks.control(f.taskId,'pause',f.cas().expectedControlRevision,'pause');f.authority.commitCancel({...f.cas(),operationId:op.operationId,confirmationPhase:1},()=>{});const second=f.authority.commitCancel({...f.cas(),operationId:op.operationId,confirmationPhase:2},()=>{});f.tasks.control(f.taskId,'stop',f.cas().expectedControlRevision,'stop');expect(()=>f.authority.consumeCancelPermit(second.permit!,{operationId:op.operationId,bindingDigest:op.frozen.bindingDigest})).toThrow('stale_task_revision');expect(f.db.readTx(d=>d.prepare("SELECT wire_at FROM action_transport_attempts WHERE phase='cancel'").get()!.wire_at)).toBeNull()
 })
 it('preserves root physical scope across current target observation refresh and explicitly hands off only exited usages',()=>{
  const f=setup(),r=f.ready(true),first=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(first.permit!,{bindingDigest:first.frozen.bindingDigest});expect(()=>f.authority.handoffReservation({...f.cas(),reservationId:first.frozen.reservationId,reason:'接任剩余恢复责任',acceptUnfinishedResponsibility:true})).toThrow('action_handoff_requires_paused_task');f.exit(first.frozen);f.db.writeTx(d=>d.prepare('UPDATE ops_assets SET revision=revision+1 WHERE object_ref=?').run('node-2'));expect(f.authority.ready()).toHaveLength(0);const proposalId=f.authority.state('owner',{taskId:f.taskId}).proposals[0]!.proposalId,proposal=f.authority.state('owner',{taskId:f.taskId}).proposals.find(p=>p.proposalId===proposalId)!;const preview=f.authority.preview({...f.cas(),proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:r.preview.planVersion});expect(preview.actions.map(a=>a.stepExecutionId)).toEqual(r.preview.actions.map(a=>a.stepExecutionId));f.authority.decide({...f.cas(),reviewId:preview.reviewId,previewDigest:preview.previewDigest,actionRef:preview.actionRef,actionRefs:preview.actions,decision:'approve'});const second=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});expect(second.fresh).toBe(true);expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds').get()!.n)).toBe(2);f.tasks.control(f.taskId,'pause',f.cas().expectedControlRevision,'pause');expect(()=>f.authority.handoffReservation({...f.cas(),reservationId:first.frozen.reservationId,reason:'接任',acceptUnfinishedResponsibility:true})).toThrow('action_execution_usage_unsettled')
 })

 it('queues owner cancel without cognition authority and restores the command for the sole daemon consumer',()=>{
  const f=setup();f.authority.reviewBinding({sessionId:'owner',bindingId:f.binding.bindingId,expectedRevision:1,expectedBindingRevision:1,requestKey:'queue-binding',definition:{...f.definition,capabilities:{...f.definition.capabilities,cancel:{supported:true,verified:false,evidenceRefs:[]}}}});f.ready();const op=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest});f.authority.recordObservation(f.authority.sealObservation(f.adapter,{eventId:'queue-job',operationId:op.operationId,providerId:op.frozen.providerId,providerRevision:op.frozen.providerRevision,requestKey:op.frozen.requestKey,remoteJobId:'queue-job',state:'running',remoteExitVerified:false,remoteExitGeneration:null,raw:{},observedAt:Date.now()},'start'),{expectedWaitVersion:1});f.tasks.control(f.taskId,'pause',f.cas().expectedControlRevision,'暂停所有新Start');const ui=new ActionAuthority(f.db);ui.registerBindingAdapter('cluskit2_benchmark',f.adapter);expect(ui.queueCancel({...f.cas(),operationId:op.operationId,confirmationPhase:1})).toMatchObject({decision:'confirm_required',queued:false});const q={...f.cas(),operationId:op.operationId,confirmationPhase:2 as const},receipt=ui.queueCancel(q);expect(receipt).toMatchObject({queued:true,decision:'approved',fresh:false});expect(receipt.permit).toBeUndefined();expect(ui.queueCancel(q)).toMatchObject({duplicate:true,queued:true});expect(()=>ui.readyCancels()).toThrow('runtime_owner_required');expect(f.authority.readyCancels()).toHaveLength(1);const command=f.authority.readyCancels()[0]!,reopenedConsumer=new ActionAuthority(f.db,f.owner);reopenedConsumer.registerBindingAdapter('cluskit2_benchmark',f.adapter);const committed=reopenedConsumer.commitQueuedCancel(command.commandId,()=>{});expect(committed).toMatchObject({fresh:true});expect(reopenedConsumer.readyCancels()).toHaveLength(0);expect(reopenedConsumer.commitQueuedCancel(command.commandId,()=>{}).permit).toBeUndefined();expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM action_transport_attempts WHERE phase='cancel'").get()!.n)).toBe(1)
 })
 it('protects action authority and occurrence ledgers against rollback while an exact archive remains recoverable',()=>{
  const f=setup(),archive=join(f.home,'..','archive-'+randomUUID());clean.push(()=>rmSync(archive,{recursive:true,force:true}));f.ready();const q=f.cas(),mandateId=f.authority.state('owner',{taskId:f.taskId}).workMandates.find(m=>m.contractRevision===2)!.workMandateId;f.h.close();backup(f.home,archive);const reopened=openStore(f.home,()=>{});try{new ActionAuthority(reopened.db).revokeWork({...q,workMandateId:mandateId,reason:'明确撤销，旧归档不得复活'})}finally{reopened.close()}f.owner.close();expect(()=>restore(f.home,archive)).toThrow(/unrepresented live evidence/)
 })
 it('restores an exact prepared action with original provider/key, unsettled usage and no recreated Start permit',()=>{
  const f=setup();f.ready();const op=f.authority.commitApproved(f.authority.ready()[0]!,()=>{}),archive=join(f.home,'..','archive-'+randomUUID());clean.push(()=>rmSync(archive,{recursive:true,force:true}));f.h.close();backup(f.home,archive);f.owner.close();expect(restore(f.home,archive)).toMatchObject({generation:2,quarantined:true});const opened=openStore(f.home,()=>{});try{const a=new ActionAuthority(opened.db);expect(a.original(op.operationId)).toMatchObject({operationId:op.operationId,providerId:op.frozen.providerId,requestKey:op.frozen.requestKey});expect(opened.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usages').get()!.n)).toBe(1);expect(opened.db.readTx(d=>d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n)).toBe(0);expect(()=>a.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest})).toThrow('runtime_owner_required')}finally{opened.close()}
 })

 it('retires old cognition before scope refinement so its later disposal cannot interrupt the fresh planning Run',()=>{
  const f=setup(),old=f.claim();f.adopt();expect(()=>f.authority.workerProof(old)).toThrow();f.runtime.endAssignment(old);expect(f.db.readTx(d=>d.prepare('SELECT status,control_intent FROM tasks WHERE id=?').get(f.taskId))).toEqual({status:'active',control_intent:'run'});expect(f.claim().contractRevision).toBe(2)
 })

 it('uses one exact timestamp for reservation release proof even when the clock advances on every read',()=>{const f=setup();f.ready();const op=f.authority.commitApproved(f.authority.ready()[0]!,()=>{});f.authority.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest});const receipt=f.exit(op.frozen);let clock=Date.now();const releaseAuthority=new ActionAuthority(f.db,f.owner,()=>++clock);releaseAuthority.registerBindingAdapter('cluskit2_benchmark',f.adapter);expect(releaseAuthority.releaseReservation({...f.cas(),reservationId:op.frozen.reservationId,evidenceRefs:['ops-effect-receipt:'+receipt.receiptId]})).toEqual({released:true});expect(f.db.readTx(d=>d.prepare('SELECT r.created_at=h.released_at AS same FROM action_reservation_releases r JOIN action_reservation_members m USING(reservation_id) JOIN physical_holds h USING(hold_id)').get()!.same)).toBe(1)})

})

it('fences a prepared start after a goal correction while retaining the original operation key',()=>{
 const f=setup()
 f.ready()
 const op=f.authority.commitApproved(f.authority.ready()[0]!,()=>{})
 const {expectedTaskRevision,expectedControlRevision}=f.cas()
 const {inputId}=f.inbox.admit({sessionId:'owner',clientMessageId:'correct',content:'更正范围，只分析已经保存的记录'})
 f.inbox.commit({sessionId:'owner',requestKey:'correct',decisions:[{inputId,kind:'revise',taskId:f.taskId,expectedRevision:expectedTaskRevision,expectedControlRevision}]})
 expect(()=>f.authority.consumeStartPermit(op.permit!,{bindingDigest:op.frozen.bindingDigest})).toThrow('action_current_fence_changed')
 expect(f.authority.original(op.operationId).requestKey).toBe(op.frozen.requestKey)
 expect(f.db.readTx(d=>d.prepare('SELECT wire_at FROM action_transport_attempts').all())).toEqual([{wire_at:null}])
 expect(f.authority.ready()).toHaveLength(0)
})

describe('Desktop restart after explicit task stop',()=>{
 const pending=(kind:'approval'|'user_input')=>{
  const f=setup()
  if(kind==='approval')f.adopt()
  const ref=f.claim()
  if(kind==='approval'){
   const facts=f.authority.facts(ref,{targetRefs:['node-1','node-2']})
   f.authority.propose(ref,{requestKey:'propose',...f.proposal(facts.factsId)})
  }else{
   const result=f.runtime.storeResult(ref,'waiting',{kind:'waiting',summary:'等待用户决定',question:{prompt:'确认范围？'}})
   f.runtime.applyResult(result.resultId)
  }
  f.runtime.endAssignment(ref)
  return f
 }
 const expectStopped=(f:ReturnType<typeof setup>,kind:'approval'|'user_input')=>{
  const view=f.runtime.snapshot('owner',f.taskId)
  expect(view.task).toMatchObject({status:'cancelled',controlIntent:'stop'})
  expect(view.waits).toMatchObject([{kind,state:'closed'}])
  if(kind==='user_input'){
   expect(view.questions).toMatchObject([{state:'superseded',answer:null}])
   expect(f.runtime.questions('owner')).toEqual(view.questions)
   const q=view.questions[0]!
   expect(()=>f.runtime.answer({...f.cas(),questionId:q.questionId,expectedVersion:q.version,answer:'不应提交'})).toThrow('stale_runtime_question')
  }else{
   const reviews=f.authority.state('owner',{taskId:f.taskId}).reviews
   expect(reviews).toMatchObject([{state:'stopped'}])
   expect(f.authority.review('owner',reviews[0]!.reviewId)).toMatchObject({state:'stopped'})
  }
 }
 const unstoppedOpenWaits=(f:ReturnType<typeof setup>)=>{
  return f.db.readTx(tx=>{
   const stopped=TaskControl.stoppedLocalWaitsIn(tx)
   const waits=tx.prepare("SELECT DISTINCT g.group_id FROM run_wait_members m JOIN run_wait_groups g ON g.group_id=m.group_id WHERE g.closed_at IS NULL AND m.state='open'").all() as {group_id:string}[]
   const reserved=Number(tx.prepare("SELECT count(*) n FROM ops_operations WHERE effect_state NOT IN('succeeded','failed','cancelled','abandoned')").get()?.n??0)
   return waits.filter(w=>!stopped.has(w.group_id)).length+reserved
  })
 }
 for(const kind of ['approval','user_input'] as const){
  it('atomically retires a stopped '+kind+' gate without claiming an answer or approval',async()=>{
   const f=pending(kind)
   expect(unstoppedOpenWaits(f)).toBeGreaterThan(0)
   f.tasks.control(f.taskId,'stop',f.cas().expectedControlRevision,'stop')
   expect(unstoppedOpenWaits(f)).toBe(0)
   expectStopped(f,kind)
   f.db.readTx(tx=>{
    expect(tx.prepare('SELECT closed_at,successor_run_id FROM run_wait_groups').get()).toMatchObject({closed_at:expect.any(Number),successor_run_id:null})
    expect(tx.prepare('SELECT state,satisfied_at FROM run_wait_members').get()).toMatchObject({state:'open',satisfied_at:null})
    if(kind==='user_input')expect(tx.prepare('SELECT state,answer FROM run_questions').get()).toMatchObject({state:'superseded',answer:null})
    expect(tx.prepare('SELECT * FROM action_review_decisions').all()).toHaveLength(0)
    expect(tx.prepare('SELECT * FROM ops_operations').all()).toHaveLength(0)
   })
  })
  it('recognizes legacy stopped '+kind+' only with the exact stop receipt and leaves its history untouched',async()=>{
   const f=pending(kind),rev=f.cas().expectedControlRevision+1,now=Date.now()
   f.db.writeTx(tx=>{tx.prepare("UPDATE tasks SET status='cancelled',status_reason='stopped',control_intent='stop',control_revision=?,updated_at=? WHERE id=?").run(rev,now,f.taskId)})
   expect(unstoppedOpenWaits(f)).toBeGreaterThan(0)
   // A terminal status without a Stop record cannot retire the gate.
   expect(f.runtime.snapshot('owner',f.taskId).waits).toMatchObject([{kind,state:'open'}])
   if(kind==='user_input')expect(f.runtime.questions('owner',f.taskId)).toMatchObject([{state:'pending'}])
   else expect(f.authority.state('owner',{taskId:f.taskId}).reviews).toMatchObject([{state:'awaiting_review'}])
   f.db.writeTx(tx=>{tx.prepare("INSERT INTO control_records VALUES(?,?,'stop',?,?,?)").run(randomUUID(),f.taskId,rev,'stop',now)})
   expect(unstoppedOpenWaits(f)).toBe(0)
   expectStopped(f,kind)
   expect(f.db.readTx(tx=>tx.prepare('SELECT closed_at FROM run_wait_groups').get()?.closed_at)).toBeNull()
   if(kind==='user_input')expect(f.db.readTx(tx=>tx.prepare('SELECT state,answer FROM run_questions').get())).toEqual({state:'pending',answer:null})
   expect(f.db.readTx(tx=>tx.prepare('SELECT * FROM action_review_decisions').all())).toHaveLength(0)
  })
 }
 it('does not change an already-approved decision or allow a new start after stop',()=>{
  const f=setup(),{decision}=f.ready()
  f.tasks.control(f.taskId,'stop',f.cas().expectedControlRevision,'stop')
  expect(f.authority.review('owner',decision.reviewId)).toMatchObject({state:'approve'})
  expect(f.authority.ready()).toHaveLength(0)
  expect(()=>f.authority.prepareApproved(decision.actionMandateId!)).toThrow('action_current_fence_changed')
  expect(f.db.readTx(tx=>tx.prepare('SELECT * FROM ops_operations').all())).toHaveLength(0)
 })
 it('never clears a stopped operation with a committed reservation',async()=>{
  const f=setup(),mandate=f.ready().decision.actionMandateId!,frozen=f.authority.prepareApproved(mandate)
  f.authority.commitApproved({actionMandateId:mandate,stepExecutionId:frozen.stepExecutionId},()=>{})
  f.tasks.control(f.taskId,'stop',f.cas().expectedControlRevision,'stop')
  expect(unstoppedOpenWaits(f)).toBeGreaterThan(0)
  expect(f.db.readTx(tx=>TaskControl.stoppedLocalWaitsIn(tx).size)).toBe(0)
  expect(f.db.readTx(tx=>tx.prepare('SELECT * FROM ops_operations').all())).toHaveLength(1)
 })
})
