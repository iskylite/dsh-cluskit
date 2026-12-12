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
import {restore,releaseQuarantine} from '../packages/plugin-ops-store/src/restore.ts'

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

it('stop from Inbox keeps observation live: only independent double confirmation permits cancel; ACK never settles a hold',async()=>{
 const h=await fixture(undefined,{gateNaturalExit:true}),plan=h.plan(2),taskId=plan.taskId
 const op=await h.effects.dispatch(plan.mandates[0]!)
 const held=()=>h.row('physical_holds').filter(r=>r.released_at===null).length
 const waiting=()=>h.row('ops_waits').filter(r=>r.operation_id===op.operationId&&r.closed_at===null).length
 const cancels=()=>h.logs().filter(l=>l.direction==='request'&&l.name==='task_cancel').length
 const lookup=()=>h.logs().filter(l=>l.direction==='request'&&l.name==='task_status')
 const quote='停止本地推进，不取消在途作业。',sessionId='owner',scope=h.ownerCAS(taskId)
 const {inputId}=h.inbox.admit({sessionId,clientMessageId:'stop-once',content:quote})
 const req={sessionId,requestKey:'stop-once',decisions:[{inputId,intents:[{kind:'control' as const,quote,taskId,expectedRevision:scope.expectedTaskRevision,expectedControlRevision:scope.expectedControlRevision,controlIntent:'stop' as const}]}]}
 expect(h.inbox.commit(req).duplicate).toBe(false)
 expect(h.inbox.commit(req).duplicate).toBe(true)
 expect(h.row('tasks').find(t=>t.id===taskId)).toMatchObject({status:'cancelled',control_intent:'stop'})
 expect(h.row('action_cancel_commands')).toHaveLength(0)
 const n=lookup().length
 await h.effects.reconcile(op.operationId)
 expect(lookup().length).toBeGreaterThan(n)
 expect([held(),waiting(),cancels()]).toEqual([1,1,0])
 expect(await h.effects.cancel({...h.ownerCAS(taskId),operationId:op.operationId,confirmationPhase:1})).toMatchObject({decision:'confirm_required'})
 expect(cancels()).toBe(0)
 const second={...h.ownerCAS(taskId),operationId:op.operationId,confirmationPhase:2 as const}
 expect(await h.effects.cancel(second)).toMatchObject({decision:'approved'})
 expect(await h.effects.cancel(second)).toMatchObject({duplicate:true})
 expect([held(),waiting(),cancels()]).toEqual([1,1,1])
 expect(h.row('action_hold_usage_settlements')).toHaveLength(0)
 expect(h.logs().filter(x=>x.direction==='provider_exit')).toHaveLength(0)
 const m=lookup().length
 await h.effects.reconcile(op.operationId)
 expect(lookup().length).toBeGreaterThan(m)
 expect([held(),waiting(),cancels()]).toEqual([1,1,1])
 expect(h.logs().find(x=>x.result?.structuredContent?.state==='CANCELLING')?.result.structuredContent)
  .toMatchObject({task_id:op.remoteJobId,acknowledged:true,remote_exit_verified:false})
 expect(h.logs().filter(x=>x.direction==='provider_exit')).toHaveLength(0)
 // Only after observing the still-open Wait and Hold may the child finish.
 writeFileSync(h.control+'.release.'+op.remoteJobId,'',{flag:'wx',mode:0o600})
 const final=await h.exited(op.operationId,true)
 await h.effects.tick()
 expect(h.logs().find(x=>x.direction==='provider_exit')).toMatchObject({jobId:op.remoteJobId,exitCode:0,signal:null})
 expect(lookup().every(x=>x.args.idempotency_key===op.requestKey&&x.args.tool==='bench_run')).toBe(true)
 expect(h.effectsLog().filter(x=>x.kind==='benchmark_start')).toHaveLength(1)
 expect([held(),waiting(),cancels()]).toEqual([1,0,1])
 expect(h.row('action_hold_usage_settlements')).toHaveLength(1)
 expect(h.row('task_acceptances')).toHaveLength(0)
 console.log({state:final.state,lookups:lookup().length,held:held(),waiting:waiting(),cancels:cancels(),signal:null})
 captureEvidence(h,'stop-ack-natural-exit')
})
