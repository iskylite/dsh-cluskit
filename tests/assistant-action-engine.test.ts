import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {openStore,AssistantIdentity,AssistantInbox,ActionAuthority,TaskRuntime,TaskControl,type ActionSealedObservation,type ActionBindingDefinition} from '../packages/plugin-ops-store/src/index.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {ActionRuntime} from '../packages/plugin-cluskit-ops/src/action-runtime.ts'
import type {TypedActionAdapter} from '../packages/plugin-cluskit-ops/src/action-adapter.ts'
import {ledgerActionTargets,validateActionReservation} from '../packages/plugin-cluskit-ops/src/action-targets.ts'
import {mcpBenchmarkActionAdapter} from '../packages/plugin-cluskit-ops/src/mcp-benchmark-action-adapter.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {benchmarkActionAdapter} from '../packages/plugin-cluskit-ops/src/benchmark-action-adapter.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'

const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const off of cleanup.splice(0).reverse())await off()})
function captureEvidence(h:{logs:()=>unknown[];effectsLog:()=>unknown[];row:(table:string)=>unknown[]},label:string){
 const directory=process.env.CLUSKIT_ACTION_EVIDENCE_DIR
 if(!directory)return
 mkdirSync(directory,{recursive:true,mode:0o700})
 const tables=['ops_operations','ops_waits','ops_outbox','ops_effect_receipts','action_transport_attempts','action_cancel_commands','action_cancel_confirmations','action_hold_usages','action_hold_usage_settlements','physical_holds','action_reservations','action_reservation_releases','run_wait_groups','task_runs','task_acceptances']
 writeFileSync(join(directory,label+'.json'),JSON.stringify({version:1,scope:'Real local protocol fixtures/loopback HTTP and bounded local child where present; no model/205/site-device validation',label,wire:h.logs(),effects:h.effectsLog(),ledger:Object.fromEntries(tables.map(table=>[table,h.row(table)]))},null,2)+'\n',{mode:0o600})
}
function reopenEffects(home:string){
 const handle=openStore(home,()=>{}),owner=acquireRuntimeOwner(home,'embedded'),db=handle.db,authority=new ActionAuthority(db,owner),
  gateway=new Gateway({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),actionAuthority:authority},home),effects=new ActionRuntime(authority)
 effects.registerAdapter(mcpBenchmarkActionAdapter(gateway,authority))
 const offTargets=authority.registerTargetResolver(ledgerActionTargets()),offReservation=authority.registerReservationValidator(validateActionReservation)
 cleanup.push(async()=>{try{await effects.close();await gateway.close()}finally{offTargets();offReservation();owner.close();handle.close()}})
 const row=(table:string)=>db.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
 return {db,authority,effects,gateway,row}
}
async function fixture(wrap?:(adapter:TypedActionAdapter,context:{tasks:TaskControl;row:(table:string)=>Record<string,unknown>[]})=>TypedActionAdapter,initialControl:Record<string,unknown>={}){
 const home=mkdtempSync(join(tmpdir(),'action-engine-')),handle=openStore(home,()=>{}),db=handle.db,
  owner=acquireRuntimeOwner(home,'embedded'),authority=new ActionAuthority(db,owner),runtime=new TaskRuntime(db,owner),tasks=new TaskControl(db),inbox=new AssistantInbox(db)
 new AssistantIdentity(db).bind('owner')
 // Initial routing configuration only. This test sends no model requests.
 db.writeTx(d=>d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('fixture','fixture','single_model','fixture/model','fixture/model',1,1,1)").run())
 const row=(table:string)=>db.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
 const authorityStore={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),actionAuthority:authority}
 const gateway=new Gateway(authorityStore,home),control=join(home,'control.json'),wire=join(home,'wire.jsonl'),state=join(home,'provider.json'),effectsPath=join(home,'effects.jsonl')
 writeFileSync(control,JSON.stringify({exitDelayMs:30,...initialControl}),{mode:0o600})
 const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,state,effectsPath],env:[]}
 const effects=new ActionRuntime(authority),adapter=mcpBenchmarkActionAdapter(gateway,authority)
 const offAdapter=effects.registerAdapter(wrap?wrap(adapter,{tasks,row}):adapter)
 const offTargets=authority.registerTargetResolver(ledgerActionTargets()),offReservation=authority.registerReservationValidator(validateActionReservation)
 let closed=false
 const stop=async()=>{if(closed)return;closed=true;try{await effects.close();await gateway.close()}finally{offTargets();offReservation();owner.close();handle.close()}}
 cleanup.push(async()=>{try{await stop()}finally{rmSync(home,{recursive:true,force:true})}})
 const connection=gateway.save({name:'Isolated lazy native fixture',config,previewDigest:gateway.preview(config).digest})
 await gateway.syncTools(connection)
 const binding=await gateway.reviewBenchmarkAction({...connection,sessionId:'owner',expectedBindingRevision:1,expectedRevision:0,requestKey:'native-binding',action:'fixture.native_benchmark'})
 const identity=new AssetIdentity(db),batchId=randomUUID(),now=Date.now()
 // A trusted fixture discovery producer, followed by the real public Ledger
 // preview/admission/lifecycle path. No SQL creates identity or business success.
 identity.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:now,kind:'node',address:'192.0.2.25',serial:'ENGINE-FIXTURE-001',hostname:'local-fixture',health:'healthy',sourceKey:'engine-local-fixture'}]})
 const preview=identity.previewBatch(batchId),admitted=identity.admitBatch({batchId,previewDigest:preview.previewDigest,requestKey:'admit-node'}),objectRef=admitted.items[0]!.objectRef!
 const lifecycle=new Lifecycle(db)
 for(const targetState of ['pending_debug','debugging'] as const){const revision=Number(db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(objectRef)!.revision));lifecycle.apply({objectRef,targetState,reason:'本地隔离夹具准入',requestKey:randomUUID(),expectedRevision:revision,expectedGeneration:1})}
 const logs=()=>existsSync(wire)?readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 const effectsLog=()=>existsSync(effectsPath)?readFileSync(effectsPath,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 const ownerCAS=(taskId:string,requestKey=randomUUID())=>{const task=db.readTx(d=>d.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId))!;return {sessionId:'owner',taskId,expectedTaskRevision:Number(task.revision),expectedControlRevision:Number(task.control_revision),expectedBindingRevision:1,requestKey}}
 function plan(count=1){
  const input=inbox.admit({sessionId:'owner',clientMessageId:randomUUID(),content:'仅为指定隔离节点规划经人工批准的有界基准动作。'}),accepted=inbox.commit({sessionId:'owner',requestKey:randomUUID(),decisions:[{inputId:input.inputId,kind:'accept',title:'隔离动作验收'}]}),taskId=accepted.results[0]!.taskId!
  const text='明确委托：只对这个隔离节点规划 fixture.native_benchmark，逐次核对预演后执行。',adoption=inbox.admit({sessionId:'owner',taskId,expectedRevision:1,expectedControlRevision:1,clientMessageId:randomUUID(),content:text})
  authority.adoptWork({...ownerCAS(taskId),ownerInputId:adoption.inputId,quote:text,span:{start:0,end:text.length},scope:{objectRefs:[objectRef],actionKinds:['fixture.native_benchmark'],materialIds:[]}})
  const claim=runtime.claimNext()!;expect(claim.taskId).toBe(taskId)
  // Explicit trusted delivery witnesses for this store/transport test. The
  // separate Worker suite exercises actual native JSONL delivery and model IO.
  for(const delivery of runtime.deliveries(claim)){runtime.markDelivered(claim,delivery.messageId,1);runtime.markIncluded(claim,delivery.messageId,1)}
  const facts=authority.facts(claim,{targetRefs:[objectRef]}),proposal=authority.proposePlan(claim,{requestKey:randomUUID(),steps:Array.from({length:count},(_,i)=>({localKey:'step-'+i,dependsOn:i?['step-'+(i-1)]:[],proposal:{action:'fixture.native_benchmark',targets:[objectRef],args:{benchmark:'stream',device:'cpu',iterations:1},evidenceRefs:['facts:'+facts.factsId],expectedEffect:{kind:'execution_completed'},verify:{kind:'remote_exit'},rollback:{kind:'unavailable'}}}))})
  runtime.endAssignment(claim)
  const actionPreview=authority.preview({...ownerCAS(taskId),proposalId:proposal.proposalId,expectedProposalDigest:proposal.proposalDigest,expectedPlanRevision:0})
  const decision={...ownerCAS(taskId),reviewId:proposal.reviewId,previewDigest:actionPreview.previewDigest,actionRef:actionPreview.actionRef,actionRefs:actionPreview.actions,decision:'approve' as const}
  expect(authority.decide({...decision,confirmationPhase:1}).decision).toBe('confirm_required')
  const approved=authority.decide({...decision,confirmationPhase:2,requestKey:randomUUID()})
  expect(approved.decision).toBe('approve');expect(approved.actionMandateIds).toHaveLength(count)
  return {taskId,claim,proposal,preview:actionPreview,mandates:approved.actionMandateIds!}
 }
 async function exited(operationId:string,allowFailure=false){
  const deadline=Date.now()+5000
  for(;;){const original=await effects.reconcile(operationId);if(original.state==='completed'||allowFailure&&original.state==='failed')return original;if(Date.now()>deadline)throw Error('fixture_exit_not_observed');await delay(20)}
 }
 return {home,db,authority,runtime,tasks,inbox,effects,gateway,connection,control,row,logs,effectsLog,ownerCAS,plan,exited,objectRef,binding,stop,offAdapter}
}

async function useDirectPool(h:Awaited<ReturnType<typeof fixture>>,pool:CluskitPool){
 await pool.start();const catalog=pool.nativeActionCatalog()
 if(!catalog.inputSchema||!catalog.nativeRoute)throw Error('fixture_direct_catalog_missing')
 const capability=(supported:boolean)=>({supported,verified:false,evidenceRefs:[]})
 const definition:ActionBindingDefinition={action:'fixture.native_benchmark',effect:'device_write',transportKind:'cluskit2_benchmark',
  providerId:catalog.providerId,providerRevision:catalog.providerRevision,toolName:catalog.toolName,toolDigest:catalog.toolDigest,
  inputSchema:catalog.inputSchema as ActionBindingDefinition['inputSchema'],outputSchema:catalog.outputSchema as ActionBindingDefinition['outputSchema'],nativeRoute:catalog.nativeRoute as NonNullable<ActionBindingDefinition['nativeRoute']>,
  argsTemplate:{kind:'identity'},targetMapping:{kind:'cluskit2_benchmark_v1'},effectMapping:{kind:'cluskit2_benchmark_v1'},risk:'destructive',verification:'manual',
  capabilities:{start:capability(true),lookup:capability(true),status:capability(true),evidence:capability(false),cancel:capability(false),verify:capability(false),compensate:capability(false)},
  idempotency:'original_key',maxTargets:16,timeoutMs:12000}
 h.offAdapter();h.effects.registerAdapter(benchmarkActionAdapter(pool,h.authority))
 h.authority.reviewBinding({sessionId:'owner',expectedBindingRevision:1,bindingId:h.binding.bindingId,expectedRevision:1,requestKey:'direct-native-review',definition})
}

it('runs the real lazy wrapper with frozen child/wire hashes, original-key lookup, usage exit and separately verified reservation release',async()=>{
 const h=await fixture(),plan=h.plan(),mandate=plan.mandates[0]!,frozen=h.authority.prepareApproved(mandate)
 expect(frozen.binding.capabilities.lookup.verified).toBe(false)
 expect(frozen.route?.kind).toBe('clusmcp_proxy')
 expect(frozen.wireArgs).toEqual({tool:'bench_run',arguments:frozen.args})
 const [a,b]=await Promise.all([h.effects.dispatch(mandate),h.effects.dispatch(mandate)])
 expect(a.operationId).toBe(b.operationId);expect(h.effectsLog()).toHaveLength(1)
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='bench_run')).toEqual([])
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='start')).toHaveLength(1)
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 const done=await h.exited(a.operationId)
 expect(done.requestKey).toBe(a.requestKey);expect(h.row('action_hold_usage_settlements')).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='task_status').every(x=>x.args.idempotency_key===done.requestKey&&x.args.tool==='bench_run'&&!Object.hasOwn(x.args,'task_id'))).toBe(true)
 expect(await h.effects.dispatch(mandate)).toMatchObject({operationId:done.operationId,state:'completed'})
 expect(h.effectsLog()).toHaveLength(1)
 const receipts=h.row('ops_effect_receipts').filter(x=>x.operation_id===done.operationId&&x.remote_exit_verified===1)
 h.authority.releaseReservation({...h.ownerCAS(plan.taskId),reservationId:done.frozen.reservationId,evidenceRefs:receipts.map(x=>'ops-effect-receipt:'+x.receipt_id)})
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toEqual([])
 expect(h.row('task_acceptances')).toEqual([])
 captureEvidence(h,'wrapper-exit-verify-release')
})

it('rechecks after asynchronous preparation and sends nothing when owner pause wins before commitment',async()=>{
 const h=await fixture((base,{tasks,row})=>({...base,async prepare(frozen,signal){const prepared=await base.prepare(frozen,signal);tasks.control(frozen.taskId,'pause',Number(row('tasks').find(t=>t.id===frozen.taskId)!.control_revision),'最后准备阶段暂停');return prepared}})),plan=h.plan()
 await expect(h.effects.dispatch(plan.mandates[0]!)).rejects.toThrow()
 expect(h.row('ops_operations')).toEqual([]);expect(h.effectsLog()).toEqual([]);expect(h.row('physical_holds')).toEqual([])
})

it('keeps a committed pre-wire failure unresolved and returns its old Operation without preparing or starting again',async()=>{
 let preparedCount=0
 const h=await fixture((base,{tasks,row})=>({...base,async prepare(frozen,signal){preparedCount++;const prepared=await base.prepare(frozen,signal);return {...prepared,start(permit){tasks.control(frozen.taskId,'pause',Number(row('tasks').find(t=>t.id===frozen.taskId)!.control_revision),'提交后发送前暂停');return prepared.start(permit)}}}})),plan=h.plan(),first=await h.effects.dispatch(plan.mandates[0]!)
 expect(first.state).toBe('unknown');expect(h.effectsLog()).toEqual([])
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='start')).toMatchObject([{wire_at:null}])
 expect(await h.effects.dispatch(plan.mandates[0]!)).toMatchObject({operationId:first.operationId,state:'unknown'})
 expect(preparedCount).toBe(1)
 await h.effects.reconcile(first.operationId)
 expect(h.effectsLog()).toEqual([]);expect(h.row('action_hold_usage_settlements')).toEqual([])
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 captureEvidence(h,'committed-no-wire-no-retry')
 await h.stop()
 const restarted=reopenEffects(h.home)
 expect(await restarted.effects.dispatch(plan.mandates[0]!)).toMatchObject({operationId:first.operationId,state:'unknown'})
 await restarted.effects.reconcile(first.operationId)
 expect(h.effectsLog()).toEqual([])
 expect(restarted.row('action_transport_attempts').filter(x=>x.phase==='start')).toMatchObject([{wire_at:null}])
 expect(restarted.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 captureEvidence({...restarted,logs:h.logs,effectsLog:h.effectsLog},'restarted-committed-before-wire')
})

it('does not trust a deserialized exit observation as a sealed adapter receipt',async()=>{
 const h=await fixture(),plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!)
 expect(()=>h.authority.recordObservation({operationId:op.operationId,state:'completed',remoteExitVerified:true} as unknown as ActionSealedObservation,{expectedWaitVersion:op.waitVersion})).toThrow()
 expect(h.row('action_hold_usage_settlements')).toEqual([])
})

it('holds the same reservation across all required steps, blocks a competing Task, and creates only one all-plan successor',async()=>{
 const h=await fixture(),plan=h.plan(2),first=await h.effects.dispatch(plan.mandates[0]!),root=h.row('physical_holds')[0]!.hold_id
 await expect(h.effects.dispatch(plan.mandates[1]!)).rejects.toThrow('action_dependency_unsatisfied')
 await h.exited(first.operationId);h.runtime.advanceWaits()
 expect(h.row('run_wait_groups').find(x=>x.origin_run_id===plan.claim.runId)).toMatchObject({closed_at:null,successor_run_id:null})
 const competing=h.plan()
 await expect(h.effects.dispatch(competing.mandates[0]!)).rejects.toThrow('hold_conflict')
 expect(h.row('ops_operations').filter(x=>x.task_id===competing.taskId)).toEqual([])
 expect(h.row('physical_holds').filter(x=>x.released_at===null).map(x=>x.hold_id)).toEqual([root])
 const second=await h.effects.dispatch(plan.mandates[1]!)
 expect(second.frozen.reservationId).toBe(first.frozen.reservationId)
 expect(h.row('physical_holds').filter(x=>x.released_at===null).map(x=>x.hold_id)).toEqual([root])
 expect(h.row('action_hold_usages')).toHaveLength(2);expect(h.row('action_hold_usage_settlements')).toHaveLength(1)
 await h.exited(second.operationId);h.runtime.advanceWaits();h.runtime.advanceWaits()
 const group=h.row('run_wait_groups').find(x=>x.origin_run_id===plan.claim.runId)!
 expect(typeof group.successor_run_id).toBe('string')
 expect(h.row('task_runs').filter(x=>x.cause_kind==='wait_group'&&x.cause_ref===group.group_id)).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null).map(x=>x.hold_id)).toEqual([root])
 expect(h.row('task_acceptances')).toEqual([]);expect(h.effectsLog()).toHaveLength(2)
 captureEvidence(h,'all-required-two-step-reservation')
})

it('keeps usage and reservation on an unproved cancelled observation and continues the original lookup without resending',async()=>{
 let cancelAck=true
 const h=await fixture(base=>({...base,async lookup(original,signal){const observation=await base.lookup(original,signal);return cancelAck?{...observation,state:'cancelled' as const,remoteExitVerified:false,remoteExitGeneration:null}:observation}}),{noCancel:true}),plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!)
 await h.effects.reconcile(op.operationId)
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 expect(await h.effects.cancel(op.operationId)).toMatchObject({cancelSupported:false,operation:{operationId:op.operationId}})
 cancelAck=false;await h.exited(op.operationId)
 expect(h.effectsLog()).toHaveLength(1)
 expect(h.row('action_hold_usage_settlements')).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
})

it('queues two owner confirmations for one original-job Cancel, keeps ACK separate from exit and hands unfinished responsibility back explicitly',async()=>{
 const h=await fixture(undefined,{exitDelayMs:1000}),plan=h.plan(2),op=await h.effects.dispatch(plan.mandates[0]!)
 expect(op.frozen.binding.capabilities.cancel.supported).toBe(true)
 const control=Number(h.row('tasks').find(t=>t.id===plan.taskId)!.control_revision)
 h.tasks.control(plan.taskId,'stop',control,'本人停止后续步骤并请求取消原作业')
 const first={...h.ownerCAS(plan.taskId),operationId:op.operationId,confirmationPhase:1 as const}
 expect(await h.effects.cancel(first)).toMatchObject({cancelSupported:true,decision:'confirm_required',queued:false})
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='task_cancel')).toEqual([])
 const second={...h.ownerCAS(plan.taskId),operationId:op.operationId,confirmationPhase:2 as const}
 expect(await h.effects.cancel(second)).toMatchObject({cancelSupported:true,decision:'approved',queued:false})
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 expect(h.authority.original(op.operationId).state).toBe(op.state)
 expect(()=>h.gateway.save(renameRequest(h))).toThrow('connection_revision_in_use')
 expect(h.row('ops_waits').find(x=>x.operation_id===op.operationId)).toMatchObject({closed_at:null})
 expect(await h.effects.cancel(second)).toMatchObject({cancelSupported:true,decision:'approved',duplicate:true})
 const cancels=h.logs().filter(x=>x.direction==='request'&&x.name==='task_cancel')
 expect(cancels).toHaveLength(1);expect(cancels[0].args).toEqual({task_id:op.remoteJobId,all:false,no_launch:false})
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='cancel')).toHaveLength(1)
 await h.exited(op.operationId,true);await h.effects.tick()
 expect(h.row('action_hold_usage_settlements')).toHaveLength(1)
 expect(h.effectsLog().filter(x=>x.kind==='benchmark_start')).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 h.authority.handoffReservation({...h.ownerCAS(plan.taskId),reservationId:op.frozen.reservationId,reason:'本人接管未执行步骤、验证和恢复服务责任，不声明计划成功。',acceptUnfinishedResponsibility:true})
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toEqual([])
 expect(h.row('task_acceptances')).toEqual([])
 captureEvidence(h,'original-job-cancel-ack-exit-handoff')
})

it('lets a UI authority persist Cancel approval without a permit or wire, then lets only the owned daemon consume that command once',async()=>{
 const h=await fixture(undefined,{exitDelayMs:1000}),plan=h.plan(2),op=await h.effects.dispatch(plan.mandates[0]!)
 h.tasks.control(plan.taskId,'stop',Number(h.row('tasks').find(t=>t.id===plan.taskId)!.control_revision),'本人停止计划并双确认取消原作业')
 const uiAuthority=new ActionAuthority(h.db),uiGateway=new Gateway({readTx:h.db.readTx.bind(h.db),writeTx:h.db.writeTx.bind(h.db),getRuntimeState:h.db.getRuntimeState.bind(h.db),actionAuthority:uiAuthority},h.home),
  ui=new ActionRuntime(uiAuthority,undefined,{consumer:false})
 ui.registerAdapter(mcpBenchmarkActionAdapter(uiGateway,uiAuthority))
 cleanup.push(async()=>{await ui.close();await uiGateway.close()})
 const first={...h.ownerCAS(plan.taskId),operationId:op.operationId,confirmationPhase:1 as const},second={...h.ownerCAS(plan.taskId),operationId:op.operationId,confirmationPhase:2 as const}
 expect(await ui.cancel(first)).toMatchObject({decision:'confirm_required',queued:false})
 expect(await ui.cancel(second)).toMatchObject({decision:'approved',queued:true})
 await ui.tick()
 await expect(ui.dispatch(plan.mandates[1]!)).rejects.toThrow('control_plane_daemon_required')
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='task_cancel')).toEqual([])
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='cancel')).toEqual([])
 expect(h.row('action_cancel_commands')).toHaveLength(1)
 captureEvidence(h,'ui-cancel-approved-no-wire')
 await h.effects.tick();await h.effects.tick()
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='task_cancel')).toHaveLength(1)
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='cancel')).toHaveLength(1)
 expect(h.effectsLog().filter(x=>x.kind==='benchmark_start')).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 captureEvidence(h,'daemon-consumed-ui-cancel-once')
})

it('reopens a lost-ACK effect with a new authority/runtime and only looks up its original key while exit remains unproved',async()=>{
 const h=await fixture(undefined,{dropStartReply:true}),plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!)
 expect(op.state).toBe('unknown');expect(h.effectsLog()).toHaveLength(1)
 await delay(60);await h.stop()
 writeFileSync(h.control,JSON.stringify({failLookup:true}),{mode:0o600})
 const restarted=reopenEffects(h.home)
 expect(await restarted.effects.dispatch(plan.mandates[0]!)).toMatchObject({operationId:op.operationId,requestKey:op.requestKey})
 expect(await restarted.effects.reconcile(op.operationId)).toMatchObject({operationId:op.operationId,state:'unknown'})
 expect(h.effectsLog()).toHaveLength(1)
 expect(restarted.row('action_transport_attempts').filter(x=>x.phase==='start')).toHaveLength(1)
 expect(restarted.row('action_hold_usage_settlements')).toEqual([])
 expect(restarted.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 expect(h.logs().filter(x=>x.direction==='request'&&x.name==='task_status').every(x=>x.args.idempotency_key===op.requestKey&&!Object.hasOwn(x.args,'task_id'))).toBe(true)
 captureEvidence({...restarted,logs:h.logs,effectsLog:h.effectsLog},'restarted-lost-ack-effect-once')
})

it('restores a real outstanding wrapper Operation with its usage and only settles the old Wait after a fresh owner-reviewed original lookup',async()=>{
 const h=await fixture(),plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!),archive=h.home+'-archive'
 cleanup.push(async()=>rmSync(archive,{recursive:true,force:true}))
 const deadline=Date.now()+5000
 while(!h.logs().some(x=>x.direction==='provider_exit')){if(Date.now()>deadline)throw Error('fixture_child_exit_not_recorded');await delay(20)}
 // The remote fixture actually exited, but no status was received/applied yet.
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 await h.stop();backup(h.home,archive)
 expect(restore(h.home,archive)).toMatchObject({generation:2,quarantined:true})
 const handle=openStore(h.home,()=>{}),owner=acquireRuntimeOwner(h.home,'embedded'),db=handle.db,authority=new ActionAuthority(db,owner),
  gateway=new Gateway({readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),actionAuthority:authority},h.home),effects=new ActionRuntime(authority)
 effects.registerAdapter(mcpBenchmarkActionAdapter(gateway,authority))
 cleanup.push(async()=>{try{await effects.close();await gateway.close()}finally{owner.close();handle.close()}})
 const held=()=>db.readTx(d=>Number(d.prepare('SELECT count(*) n FROM action_hold_usage_settlements').get()!.n))
 await effects.reconcile(op.operationId);expect(held()).toBe(0)
 await expect(effects.reconcileRestored(op.operationId,2)).rejects.toThrow('action_recovery_review_required')
 releaseReviewed(db,h.home,2,'独立核对本地夹具原连接、原作业与未结占用。')
 await effects.reconcile(op.operationId);expect(held()).toBe(0)
 const settled=await effects.reconcileRestored(op.operationId,2)
 expect(settled).toMatchObject({operationId:op.operationId,generation:1,state:'completed'})
 expect(held()).toBe(1)
 expect(db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(plan.taskId))).toEqual({status:'interrupted',status_reason:'restored'})
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 expect(h.effectsLog()).toHaveLength(1)
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM action_transport_attempts WHERE phase=\'start\'').get()!.n)).toBe(1)
 captureEvidence({logs:h.logs,effectsLog:h.effectsLog,row:table=>db.readTx(d=>d.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())},'restored-reviewed-original-lookup')
})

it('uses the requested per-invocation no-hostcheck policy and rejects the old direct benchmark send API',async()=>{
 const home=mkdtempSync(join(tmpdir(),'action-legacy-gate-'));cleanup.push(async()=>rmSync(home,{recursive:true,force:true}))
 for(const p of ['bin','tasks','logs'])mkdirSync(join(home,p))
 const command=join(home,'bin','clusbench'),log=join(home,'logs','calls.jsonl'),env={CLUS_ROOT:home,CLUS_TASK_DIR:join(home,'tasks'),CLUSKIT_LOG_DIR:join(home,'logs'),CLUS_CONFIG_FILE:join(home,'cluskit.json')}
 writeFileSync(command,'#!'+process.execPath+'\n'+readFileSync(new URL('./fixtures/m6-pool.mjs',import.meta.url),'utf8'),{mode:0o700});writeFileSync(env.CLUS_CONFIG_FILE,'{}')
 const pool=new CluskitPool({type:'stdio',command,env});cleanup.push(()=>pool.close())
 const pin=await pool.start()
 expect(JSON.parse(readFileSync(log,'utf8').trim()).env.CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING).toBe('no')
 await expect(pool.dispatch(pin.providerId,'unadopted',{nodes:'192.0.2.25',benchmark:'stream'},pin.catalogDigest)).rejects.toThrow('needs_action_adoption')
 expect(readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x)).filter(x=>x.name)).toEqual([])
})

it('requires a real newly approved opaque permit for direct stdio Start, retaining unproved execution responsibility',async()=>{
 const h=await fixture(),home=join(h.home,'direct')
 for(const p of ['bin','tasks','logs'])mkdirSync(join(home,p),{recursive:true})
 const command=join(home,'bin','clusbench'),env={CLUS_ROOT:home,CLUS_TASK_DIR:join(home,'tasks'),CLUSKIT_LOG_DIR:join(home,'logs'),CLUS_CONFIG_FILE:join(home,'site.json')},log=join(env.CLUSKIT_LOG_DIR,'calls.jsonl')
 writeFileSync(command,'#!'+process.execPath+'\n'+readFileSync(new URL('./fixtures/m6-pool.mjs',import.meta.url),'utf8'),{mode:0o700});writeFileSync(env.CLUS_CONFIG_FILE,'{}')
 const pool=new CluskitPool({type:'stdio',command,env});cleanup.push(()=>pool.close())
 await useDirectPool(h,pool)
 const plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!)
 expect(op.state).toBe('dispatched')
 expect(await h.effects.dispatch(plan.mandates[0]!)).toMatchObject({operationId:op.operationId})
 await h.effects.reconcile(op.operationId)
 const wire=()=>readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x)).filter(x=>x.name)
 expect(wire().filter(x=>x.name==='bench_run')).toHaveLength(1)
 expect(wire()[0].args).toMatchObject({nodes:'192.0.2.25',benchmark:'stream',idempotency_key:op.requestKey,sync:false})
 expect(h.row('action_transport_attempts').filter(x=>x.phase==='start')).toMatchObject([{wire_at:expect.any(Number)}])
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 captureEvidence({logs:wire,effectsLog:()=>wire().filter(x=>x.name==='bench_run').map(x=>({kind:'direct_stdio_start_request',key:x.args.idempotency_key})),row:h.row},'direct-stdio-approved-permit')
})

it('requires the same approved opaque permit for direct loopback HTTP Start and pins the bearer principal',async()=>{
 const h=await fixture(),calls:{name:string;args:Record<string,unknown>;auth:string|undefined}[]=[],schema={type:'object',additionalProperties:false,properties:{nodes:{type:'string'},benchmark:{type:'string'},device:{type:'string'},iterations:{type:'integer'},idempotency_key:{type:'string'},sync:{type:'boolean'}}},
  statusSchema={type:'object',additionalProperties:false,properties:{idempotency_key:{type:'string'},tool:{type:'string'},include_results:{type:'boolean'}}}
 const server=createServer(async(req,res)=>{
  if(req.method!=='POST'){res.writeHead(405).end();return}
  let raw='';for await(const chunk of req)raw+=chunk
  const q=JSON.parse(raw),send=(result:unknown)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))
  if(q.id===undefined){res.writeHead(202).end();return}
  if(q.method==='initialize'){send({protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'direct-http-isolated-fixture',version:'1'}});return}
  if(q.method==='tools/list'){send({tools:[{name:'bench_run',inputSchema:schema,annotations:{readOnlyHint:false,destructiveHint:true}},{name:'task_status',inputSchema:statusSchema,annotations:{readOnlyHint:true,destructiveHint:false}}]});return}
  if(q.method==='tools/call'){
   calls.push({name:q.params.name,args:q.params.arguments,auth:req.headers.authorization})
   send({content:[],structuredContent:{found:true,mode:'async',idempotency_key:q.params.arguments.idempotency_key,tool:'bench_run',task_id:'direct-http-job',state:'RUNNING'}});return
  }
  res.writeHead(400).end()
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('fixture_no_http_port')
 const env='CLUSKIT_ACTION_HTTP_FIXTURE_TOKEN',prior=process.env[env];process.env[env]='isolated-fixture-principal'
 const pool=new CluskitPool({type:'http',url:'http://127.0.0.1:'+address.port+'/',bearerEnv:env})
 cleanup.push(async()=>{await pool.close();if(prior===undefined)delete process.env[env];else process.env[env]=prior;server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))})
 await useDirectPool(h,pool)
 const plan=h.plan(),op=await h.effects.dispatch(plan.mandates[0]!)
 expect(calls.filter(x=>x.name==='bench_run')).toHaveLength(1)
 expect(calls[0]).toMatchObject({args:{nodes:'192.0.2.25',idempotency_key:op.requestKey,sync:false},auth:'Bearer isolated-fixture-principal'})
 expect(await h.effects.dispatch(plan.mandates[0]!)).toMatchObject({operationId:op.operationId})
 await h.effects.reconcile(op.operationId)
 expect(calls.filter(x=>x.name==='bench_run')).toHaveLength(1)
 expect(h.row('action_hold_usage_settlements')).toEqual([])
 captureEvidence({logs:()=>calls.map(({name,args})=>({name,args})),effectsLog:()=>calls.filter(x=>x.name==='bench_run').map(x=>({kind:'direct_http_start_request',key:x.args.idempotency_key})),row:h.row},'direct-http-approved-permit')
})

function renameRequest(h:Awaited<ReturnType<typeof fixture>>){
 const config=h.gateway.list().find(x=>x.connectionId===h.connection.connectionId)!.config
 return {...h.connection,name:'Same endpoint renamed',config,previewDigest:h.gateway.preview(config).digest}
}
it('B01 keeps the exact connection revision after a lost start reply, including a metadata-only edit',async()=>{
 const h=await fixture(undefined,{dropStartReply:true}),op=await h.effects.dispatch(h.plan().mandates[0]!)
 expect(op.state).toBe('unknown')
 const edit=renameRequest(h),before=h.gateway.list(),heads=h.row('action_binding_heads'),tools=h.row('mcp_connection_tools')
 expect(()=>h.gateway.save(edit)).toThrow('connection_revision_in_use')
 expect(h.gateway.list()).toEqual(before)
 expect(h.row('action_binding_heads')).toEqual(heads)
 expect(h.row('mcp_connection_tools')).toEqual(tools)
 if(edit.config.transport!=='stdio')throw Error('fixture_not_stdio')
 const otherWire=join(h.home,'other-wire.jsonl'),config={...edit.config,args:edit.config.args.map((arg,i)=>i===2?otherWire:arg)}
 const other=h.gateway.save({name:'Another route',config,previewDigest:h.gateway.preview(config).digest})
 expect(other.connectionId).not.toBe(op.frozen.binding.connectionId)
 expect(h.gateway.save({...other,name:'Other route edited',config,previewDigest:h.gateway.preview(config).digest}).revision).toBe(2)
 const result=await h.effects.reconcile(op.operationId)
 const requests=h.logs().filter(x=>x.direction==='request'&&x.name==='task_status')
 expect(requests).toHaveLength(1)
 expect(requests[0].args).toMatchObject({idempotency_key:op.requestKey,tool:'bench_run'})
 expect(result.requestKey).toBe(op.requestKey)
 expect(result.remoteJobId).toBe(h.effectsLog()[0].id)
 expect(h.row('ops_waits').filter(x=>x.closed_at===null)).toHaveLength(1)
 expect(h.row('physical_holds').filter(x=>x.released_at===null)).toHaveLength(1)
 expect(h.effectsLog()).toHaveLength(1)
 expect(existsSync(otherWire)).toBe(false)
})
it('B01 edit wins after transport preparation: the superseded start cannot commit',async()=>{
 let edit!:()=>void,revision=0
 const h=await fixture(base=>({...base,async prepare(frozen,signal){
  const p=await base.prepare(frozen,signal);edit();return p
 }}))
 const request=renameRequest(h)
 edit=()=>{revision=h.gateway.save(request).revision}
 await expect(h.effects.dispatch(h.plan().mandates[0]!)).rejects.toThrow()
 expect(revision).toBe(2)
 expect(h.row('ops_operations')).toHaveLength(0)
 expect(h.row('action_transport_attempts')).toHaveLength(0)
 expect(h.effectsLog()).toHaveLength(0)
})
it('B01 commit wins: protects prepared and dispatched, releases only after genuine lookup exit and keeps stale CAS',async()=>{
 let edit!:()=>void,attempt=''
 const h=await fixture(base=>({...base,async prepare(frozen,signal){
  const p=await base.prepare(frozen,signal)
  return {...p,start(permit){try{edit()}catch(e){attempt=(e as Error).message}return p.start(permit)}}
 }}))
 const request=renameRequest(h)
 let phase:unknown
 edit=()=>{phase=h.row('ops_operations')[0]?.effect_state;h.gateway.save(request)}
 const op=await h.effects.dispatch(h.plan().mandates[0]!)
 expect(phase).toBe('prepared')
 expect(attempt).toBe('connection_revision_in_use')
 expect(op.state).toBe('dispatched')
 expect(()=>h.gateway.save(request)).toThrow('connection_revision_in_use')
 const done=await h.exited(op.operationId)
 expect(done.state).toBe('completed')
 expect(h.logs().some(x=>x.direction==='provider_exit'&&x.jobId===done.remoteJobId&&x.exitCode===0)).toBe(true)
 expect(h.row('ops_effect_receipts').some(r=>r.operation_id===op.operationId&&r.remote_exit_verified===1&&r.request_key===op.requestKey)).toBe(true)
 expect(h.row('ops_waits').every(w=>w.closed_at!==null)).toBe(true)
 const heads=h.row('action_binding_heads')
 expect(h.gateway.save(request).revision).toBe(2)
 expect(h.row('action_binding_heads')).toEqual(heads)
 expect(()=>h.gateway.save(request)).toThrow('revision_conflict')
 expect(h.effectsLog()).toHaveLength(1)
})
it('B01 fails closed on damaged frozen evidence without changing real history',async()=>{
 const h=await fixture(undefined,{dropStartReply:true}),op=await h.effects.dispatch(h.plan().mandates[0]!)
 const original=h.row('action_operation_links'),edit=renameRequest(h)
 // Isolate a damaged read in this connection only, leaving durable evidence untouched.
 h.db.writeTx(d=>d.exec("CREATE TEMP VIEW action_operation_links AS SELECT operation_id,'{}' AS frozen_json FROM main.action_operation_links"))
 try{expect(()=>h.gateway.save(edit)).toThrow('action_original_binding_unverified')}
 finally{h.db.writeTx(d=>d.exec('DROP VIEW temp.action_operation_links'))}
 expect(h.row('action_operation_links')).toEqual(original)
 expect(h.authority.original(op.operationId)).toEqual(op)
 expect(h.gateway.list()[0]!.revision).toBe(1)
})
