import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {expect,it} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {SourceSubscriptions} from '../packages/plugin-ops-store/src/source-subscriptions.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Topology} from '../packages/plugin-cluster-ledger/src/topology.ts'
import {installAssistantSources} from '../packages/plugin-ops-ui/src/assistant-sources.ts'

function fixture(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-source-consumer-')),handle=openStore(home,()=>{}),db=handle.db,ctx=new Context()
 const owner=acquireRuntimeOwner(home,'embedded'),runtime=new TaskRuntime(db,owner),inbox=new AssistantInbox(db),tasks=new TaskControl(db),sourceSubscriptions=new SourceSubscriptions(db)
 db.writeTx(tx=>{
  tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  tx.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('test','test','single_model','fixture/model','fixture/model',1,1,1)").run()
 })
 ctx.provide('cluskitDb',{runtime,assistantInbox:inbox,sourceSubscriptions,tasks,controlPlane:{role:'embedded'},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),
  getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:()=>{throw Error('unused')}})
 const consumer=installAssistantSources(ctx),identity=new AssetIdentity(db),topology=new Topology(db)
 const pod=identity.manualRegister({requestKey:'pod',asset:{kind:'pod',displayName:'fixture-pod'}}).objectRef
 const node=identity.manualRegister({requestKey:'node',asset:{kind:'node',displayName:'fixture-node'}}).objectRef
 const change=()=>{const q={expectedTopologyRevision:topology.snapshot().topologyRevision,changes:[{op:'upsert' as const,type:'physical_parent' as const,category:'membership' as const,parentRef:pod,childRef:node}]};topology.commit({...q,previewDigest:topology.preview(q).previewDigest})}
 const create=()=>{
  const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'根据获准输入整理只读报告'})
  const r=inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:'只读任务'}]})
  return r.results[0]!.taskId!
 }
 const count=(table:string)=>Number(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()?.n))
 return {db,ctx,owner,runtime,inbox,tasks,sourceSubscriptions,consumer,pod,node,change,create,count,async close(){await ctx.fiber.dispose();owner.close();handle.close();rmSync(home,{recursive:true,force:true})}}
}

it('consumes real topology drift in observe mode without creating ownership, Runs, or model sends, and replays only once',async()=>{
 const f=fixture()
 try{
  const taskId=f.create(),port=f.consumer.configure({sessionId:'assistant',kind:'health',scope:{objectRef:f.node},expectedRevision:0,requestKey:'observe'})
  expect(port.mode).toBe('observe')
  f.consumer.subscribe({sessionId:'assistant',sourceId:port.sourceId,taskId,mode:'own',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'observe-own'})
  const before={runs:f.count('task_runs'),owners:f.count('assistant_input_ownership')}
  f.change();await f.consumer.pump();await f.consumer.pump()
  expect(f.count('source_events')).toBe(1)
  expect(f.db.readTx(tx=>tx.prepare('SELECT state FROM source_deliveries').get()?.state)).toBe('observed')
  expect({runs:f.count('task_runs'),owners:f.count('assistant_input_ownership')}).toEqual(before)
  expect(f.count('run_model_charges')).toBe(0)
  const source=f.db.readTx(tx=>tx.prepare('SELECT kind,actor FROM assistant_sources WHERE source_id=?').get(port.sourceId))
  expect(source).toEqual({kind:'health',actor:'internal'})
 }finally{await f.close()}
})

it('delivers a real drift event as read-only context after explicit task resume, with no ownership or contract mutation',async()=>{
 const f=fixture()
 try{
  const taskId=f.create(),port=f.consumer.configure({sessionId:'assistant',kind:'health',scope:{objectRef:f.node},mode:'auto',expectedRevision:0,requestKey:'context-source'})
  f.consumer.subscribe({sessionId:'assistant',sourceId:port.sourceId,taskId,mode:'context',expectedRevision:0,expectedTaskRevision:1,expectedControlRevision:1,requestKey:'context-sub'})
  const contract=f.db.readTx(tx=>tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=?').get(taskId)?.contract_json)
  f.change();await f.consumer.pump()
  expect(f.db.readTx(tx=>tx.prepare("SELECT count(*) n FROM assistant_input_ownership WHERE input_id IN (SELECT input_id FROM source_events)").get()?.n)).toBe(0)
  f.tasks.control(taskId,'pause',1,'暂停后核对背景');f.tasks.control(taskId,'run',2,'明确恢复原只读合同')
  const claim=f.runtime.claimNext()!
  expect(claim.frozenInputs.filter(input=>input.inputMode==='context')).toHaveLength(1)
  const background=claim.frozenInputs.find(input=>input.inputMode==='context')!
  expect(background.ownershipRevision).toBe(0);expect(background.contextRefs).toHaveLength(1)
  expect(background.content).toContain('资产漂移观测')
  expect(claim.inputs[0]!.content).toContain('readonly_background')
  expect(f.db.readTx(tx=>tx.prepare('SELECT contract_json FROM task_revisions WHERE task_id=?').get(taskId)?.contract_json)).toBe(contract)
 }finally{await f.close()}
})

it('waits for an earlier unapplied result before advancing the internal-result cursor over later applied reports',async()=>{
 const f=fixture()
 try{
  f.create();const claim=f.runtime.claimNext()!
  const port=f.consumer.configure({sessionId:'assistant',kind:'internal_result',scope:{runId:claim.runId},expectedRevision:0,requestKey:'reports-source'})
  const first=f.runtime.storeResult(claim,'first',{kind:'progress',summary:'先保存但尚未应用的报告'})
  const second=f.runtime.storeResult(claim,'second',{kind:'progress',summary:'之后保存并先完成应用的报告'})
  f.runtime.applyResult(second.resultId)
  await f.consumer.pump()
  expect(f.sourceSubscriptions.ports('assistant').find(item=>item.sourceId===port.sourceId)?.cursor).toBe(0)
  expect(f.count('source_events')).toBe(0)
  f.runtime.applyResult(first.resultId);await f.consumer.pump()
  expect(f.count('source_events')).toBe(2)
  expect(f.db.readTx(tx=>tx.prepare('SELECT external_event_id FROM source_events ORDER BY sequence').all()).map(row=>row.external_event_id)).toEqual([first.resultId,second.resultId])
 }finally{await f.close()}
})

it('rejects missing or foreign source scopes and reports unavailable schedule consumers explicitly',async()=>{
 const f=fixture()
 try{
  expect(()=>f.consumer.configure({sessionId:'assistant',kind:'operation_receipt',scope:{operationId:'missing'},expectedRevision:0,requestKey:'missing'})).toThrow('source_record_scope_denied')
  expect(()=>f.consumer.configure({sessionId:'assistant',kind:'schedule',scope:{scheduleId:'future'},expectedRevision:0,requestKey:'schedule'})).toThrow('source_consumer_unavailable')
  expect(f.consumer.state('assistant').consumers.find(item=>item.kind==='schedule')?.available).toBe(false)
  expect(f.count('source_ports')).toBe(0)
 }finally{await f.close()}
})

it('keeps an enabled observe-only Source reachable across logical display rebinding without creating work',async()=>{
 const f=fixture()
 try{
  const port=f.consumer.configure({sessionId:'assistant',kind:'health',scope:{objectRef:f.node},expectedRevision:0,requestKey:'live-observe'})
  expect(f.count('task_runs')).toBe(0);expect(f.count('assistant_inputs')).toBe(0)
  expect(()=>f.inbox.assertCanRebind('assistant')).not.toThrow()
  expect(()=>f.db.writeTx(tx=>tx.prepare("UPDATE mcp_session_authority SET assistant_session_id='replacement' WHERE singleton=1").run())).toThrow('assistant_identity_rebind_required')
  const logical=new AssistantIdentity(f.db),before=logical.current()!
  expect(logical.rebind({sessionId:'assistant',targetSessionId:'replacement',expectedRevision:before.revision,requestKey:'observe-rebind',cutoff:0})).toMatchObject({assistantId:before.assistantId,displaySessionId:'replacement',revision:before.revision+1})
  expect(()=>f.consumer.state('assistant')).toThrow('assistant_scope_denied')
  expect(f.consumer.state('replacement').ports).toEqual([expect.objectContaining({sourceId:port.sourceId,sessionId:'assistant',mode:'observe',enabled:true})])
  f.change();await f.consumer.pump();await f.consumer.pump()
  expect(f.count('source_events')).toBe(1)
  expect(f.sourceSubscriptions.ports('replacement')[0]!.cursor).toBeGreaterThan(0)
  expect(f.db.readTx(tx=>tx.prepare('SELECT source_id FROM assistant_triggers').get()?.source_id)).toBe(port.sourceId)
  expect(f.count('task_runs')).toBe(0);expect(f.count('assistant_input_ownership')).toBe(0);expect(f.count('run_model_charges')).toBe(0)

 }finally{await f.close()}
})
