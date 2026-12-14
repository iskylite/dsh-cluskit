import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,expect,it} from 'vitest'
import {openStore,AssistantIdentity,AssistantInbox,RouterState,TaskRuntime,TaskControl,acquireRuntimeOwner,backup,restore} from '../packages/plugin-ops-store/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function fixture(taskOwned=false){
 const home=mkdtempSync(join(tmpdir(),'cluskit-router-control-')),h=openStore(home,()=>{}),db=h.db,owner=acquireRuntimeOwner(home,'embedded')
 cleanup.push(()=>{owner.close();h.close();rmSync(home,{recursive:true,force:true})})
 const identity=new AssistantIdentity(db);identity.bind('assistant');db.writeTx(d=>seedPolicy(d,{provider:'fixture',model:'model'},Date.now()))
 const inbox=new AssistantInbox(db),router=new RouterState(db,owner),ui=new RouterState(db),tasks=new TaskControl(db)
 const input=inbox.admit({sessionId:'assistant',clientMessageId:'original',content:'明确交回后等待主人重新判断'});let taskId:string|undefined
 if(taskOwned){
  taskId=inbox.commit({sessionId:'assistant',requestKey:'accept',decisions:[{inputId:input.inputId,kind:'accept',title:'原事项'}]}).results[0]!.taskId!
  const runtime=new TaskRuntime(db,owner),claim=runtime.claimNext()!
  for(const delivery of runtime.deliveries(claim)){runtime.markDelivered(claim,delivery.messageId,1);runtime.markIncluded(claim,delivery.messageId,1)}
  runtime.handbackInput(claim,{requestKey:'return',inputId:input.inputId,expectedOwnershipRevision:1,reason:'明确交回'});runtime.endAssignment(claim)
 }
 const pending=inbox.pending('assistant')[0]!,epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1}),batch=router.beginBatch(epoch,{inputIds:[pending.inputId],manifest:{inputs:[{inputId:pending.inputId,content:pending.content}]}})
 router.failBatch(batch,{code:'process_interrupted',indeterminate:true})
 const preview=()=>ui.controlPreview({sessionId:'assistant',kind:'resolve_unknown',batchId:batch.batchId,attemptId:batch.attemptId})
 const request=(key='resolve')=>({...preview(),requestKey:key,note:'明确结束未知；保留原话和预算。'})
 return {home,h,db,owner,identity,inbox,router,ui,tasks,taskId,batch,request}
}
it('requires the kernel owner to settle a UI queued command and preserves the original receipt and duplicate key',()=>{
 const f=fixture(),q=f.request()
 expect(f.ui.submitControl(q)).toMatchObject({state:'queued',duplicate:false});expect(()=>f.ui.consumeControls()).toThrow('runtime_owner_required')
 expect(f.ui.submitControl(q)).toMatchObject({state:'queued',duplicate:true});expect(()=>f.ui.submitControl({...q,note:'different'})).toThrow('request_key_conflict')
 expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM router_owner_actions WHERE kind='abandon_unknown'").get()!.n)).toBe(0)
 f.router.consumeControls();expect(f.ui.controlReceipt(q)).toMatchObject({state:'settled',outcome:'completed'})
 const before=f.db.readTx(d=>d.prepare("SELECT result_json FROM router_owner_actions WHERE kind='abandon_unknown'").get()!.result_json)
 expect(f.ui.submitControl(q)).toMatchObject({state:'settled',outcome:'completed',duplicate:true});f.router.consumeControls()
 expect(f.db.readTx(d=>d.prepare("SELECT result_json FROM router_owner_actions WHERE kind='abandon_unknown'").get()!.result_json)).toBe(before)
 expect(f.router.deferredInputIds('assistant')).toHaveLength(1)
 const retry={...f.ui.controlPreview({sessionId:'assistant',kind:'retry'}),requestKey:'explicit-retry'}
 f.ui.submitControl(retry);expect(f.router.deferredInputIds('assistant')).toHaveLength(1);f.router.consumeControls()
 expect(f.ui.controlReceipt(retry)).toMatchObject({state:'settled',outcome:'completed'});expect(f.router.deferredInputIds('assistant')).toEqual([])
})
for(const drift of ['generation','binding','pause'] as const)it('settles a queued '+drift+' drift as rejected without applying the owner operation',()=>{
 const f=fixture(drift==='pause'),q=f.request();f.ui.submitControl(q)
 if(drift==='generation')f.db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
 if(drift==='binding')f.identity.rebind({sessionId:'assistant',targetSessionId:'next-display',expectedRevision:1,requestKey:'rebind',cutoff:0})
 if(drift==='pause'){const t=f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(f.taskId!)!);f.tasks.control(f.taskId!,'pause',Number(t.control_revision),'暂停事项')}
 f.router.consumeControls();expect(f.ui.controlReceipt({sessionId:drift==='binding'?'next-display':'assistant',requestKey:q.requestKey})).toMatchObject({state:'settled',outcome:'rejected'})
 expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM router_owner_actions WHERE kind='abandon_unknown'").get()!.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT resolved_at FROM router_indeterminate_batches').get()!.resolved_at)).toBeNull()
})
it('rejects stale preview and altered input coverage before queueing',()=>{
 const f=fixture(),q=f.request()
 expect(()=>f.ui.submitControl({...q,inputIds:[]})).toThrow('router_command_preview_stale')
 f.db.writeTx(d=>d.prepare('UPDATE model_routing_policies SET revision=revision+1').run())
 expect(()=>f.ui.submitControl(q)).toThrow('router_command_preview_stale')
 expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM router_owner_actions WHERE kind='cognition_command_v1'").get()!.n)).toBe(0)
})
it('prevents restoring an older archive over a queued command even with no other pending Router work',()=>{
 const home=mkdtempSync(join(tmpdir(),'cluskit-router-command-restore-')),archive=home+'-archive'
 let handle:ReturnType<typeof openStore>|undefined
 try{
  handle=openStore(home,()=>{});new AssistantIdentity(handle.db).bind('assistant');handle.db.writeTx(d=>seedPolicy(d,{provider:'fixture',model:'model'},Date.now()));handle.close();handle=undefined
  backup(home,archive)
  handle=openStore(home,()=>{});const ui=new RouterState(handle.db),q={...ui.controlPreview({sessionId:'assistant',kind:'retry'}),requestKey:'pending-command-only'}
  expect(q.inputIds).toEqual([]);ui.submitControl(q);handle.close();handle=undefined
  expect(()=>restore(home,archive)).toThrow(/cognition|cognitive|evidence/i)
  handle=openStore(home,()=>{});expect(new RouterState(handle.db).controlReceipt(q)).toMatchObject({state:'queued'})
 }finally{handle?.close();rmSync(home,{recursive:true,force:true});rmSync(archive,{recursive:true,force:true})}
})

it('pages deferred inputs, releases only the two selected rows and rejects stale previews without touching unknown dispatches',()=>{
 const f=fixture(),sessionId='assistant',scope={sessionId,kind:'retry' as const}
 for(let n=0;n<17;n++){
  const input=f.inbox.admit({sessionId,clientMessageId:'delayed-'+n,content:'延迟消息 '+n})
  const epoch=f.router.ensureEpoch({sourceSessionId:sessionId,modelRef:'fixture/model',policyRevision:1})
  const batch=f.router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'延迟消息 '+n}]}})
  f.router.failBatch(batch,{code:'no_valid_reply',indeterminate:false})
  f.inbox.commit({sessionId,requestKey:batch.requestKey,decisions:[{inputId:input.inputId,kind:'unavailable'}]})
  f.router.markApplied(batch)
 }
 const before=f.router.deferredInputIds(sessionId),first=f.ui.controlPreview(scope)
 expect(first.inputIds).toEqual(before.slice(0,16))
 expect(first.items?.map(i=>i.text)).toEqual(Array.from({length:16},(_,i)=>'延迟消息 '+i))
 const last=f.ui.controlPreview({...scope,after:first.nextCursor!})
 expect(last.inputIds).toEqual(before.slice(16));expect(last.nextCursor).toBeUndefined()
 const inputIds=[first.inputIds[1]!,last.inputIds[0]!]
 const selection=f.ui.controlPreview({...scope,inputIds})
 expect(selection.inputIds).toEqual(inputIds)
 expect(()=>f.ui.submitControl({...selection,inputIds:first.inputIds,requestKey:'expanded'})).toThrow('router_command_preview_stale')
 const command={...selection,requestKey:'selected-only'}
 f.ui.submitControl(command)
 expect(f.router.deferredInputIds(sessionId)).toEqual(before)
 f.router.consumeControls()
 expect(f.ui.controlReceipt(command)).toMatchObject({state:'settled',outcome:'completed',result:{inputIds}})
 expect(f.router.deferredInputIds(sessionId)).toEqual(before.filter(id=>!inputIds.includes(id)))
 expect(f.inbox.pendingForRouter(sessionId).map(i=>i.inputId)).toEqual(inputIds)
 expect(()=>f.ui.submitControl({...command,requestKey:'stale'})).toThrow('router_command_preview_stale')
 expect(f.ui.submitControl(command)).toMatchObject({duplicate:true,state:'settled'})
 expect(()=>f.ui.controlPreview({...scope,inputIds:f.request().inputIds})).toThrow('router_command_preview_stale')
 expect(f.request().batchId).toBe(f.batch.batchId)
})

it('binds an explicit reference version even without an ownership edge',()=>{
 const f=fixture(),sessionId='assistant'
 const base=f.inbox.admit({sessionId,clientMessageId:'task',content:'建立任务'})
 const taskId=f.inbox.commit({sessionId,requestKey:'task',decisions:[{inputId:base.inputId,kind:'accept',title:'待查任务'}]}).results[0]!.taskId!
 const input=f.inbox.admit({sessionId,clientMessageId:'ref',content:'查进度',referenceTaskId:taskId})
 const epoch=f.router.ensureEpoch({sourceSessionId:sessionId,modelRef:'fixture/model',policyRevision:1})
 const batch=f.router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[input]}})
 f.router.failBatch(batch,{code:'no_valid_reply',indeterminate:false})
 f.inbox.commit({sessionId,requestKey:batch.requestKey,decisions:[{inputId:input.inputId,kind:'unavailable'}]})
 f.router.markApplied(batch)
 const preview=f.ui.controlPreview({sessionId,kind:'retry',inputIds:[input.inputId]})
 f.tasks.control(taskId,'pause',1,'暂停')
 expect(()=>f.ui.submitControl({...preview,requestKey:'stale'})).toThrow('router_command_preview_stale')
 const updated=f.ui.controlPreview({sessionId,kind:'retry',inputIds:[input.inputId]})
 expect(updated.items![0]!.version).not.toBe(preview.items![0]!.version)
 expect(f.router.deferredInputIds(sessionId)).toEqual([input.inputId])
})
