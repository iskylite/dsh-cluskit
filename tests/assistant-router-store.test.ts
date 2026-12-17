import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
import {DiscoveryService} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {makeProof,cardSnapshot,actOnCard} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {discoveryDraftsIn} from '../packages/plugin-ops-store/src/discovery-drafts.ts'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {acquireRuntimeOwner,type RuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {rebindAssistantIdentityIn} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {RouterState,type RouterBatchRef} from '../packages/plugin-ops-store/src/router-state.ts'
import {beginRouterPolicyIn,stageDetailedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {RouterContext} from '../packages/plugin-ops-store/src/router-context.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-router-store-')),handle=openStore(home,()=>{}),db=handle.db
 let owner:RuntimeOwner=acquireRuntimeOwner(home,'embedded')
 let closed=false
 const close=()=>{if(!closed){handle.close();closed=true}}
 cleanup.push(()=>{owner.close();close();rmSync(home,{recursive:true,force:true})})
 db.writeTx(d=>{
  d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run('assistant')
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at) VALUES('router-store-policy','fixture','staged_routing','fixture/router','fixture/worker',NULL,1,1,1)").run()
 })
 const inbox=new AssistantInbox(db),context=new RouterContext(db)
 const make=()=>new RouterState(db,owner,Date.now,(d,scope,id)=>context.validateIn(d,scope,id))
 let router=make(),epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/router',policyRevision:1}),serial=0
 const begin=(content='本次只需确认输入')=>{
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'input-'+ ++serial,content})
  return router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}})
 }
 const apply=(batch:RouterBatchRef)=>{
  const ids=db.readTx(d=>d.prepare('SELECT input_id FROM assistant_route_batch_inputs WHERE batch_id=? ORDER BY ordinal').all(batch.batchId).map(r=>String(r.input_id)))
  const decisions=ids.map(inputId=>({inputId,kind:'ignore' as const,reply:'已核对原话，仅记录。'}))
  expect(router.storeProposal(batch,JSON.stringify({decisions}))).toMatchObject({stale:false})
  inbox.commit({sessionId:'assistant',requestKey:batch.requestKey,decisions});router.markApplied(batch)
 }
 return {home,close,db,inbox,context,begin,apply,get router(){return router},get epoch(){return epoch},get owner(){return owner},
  restart(){owner.close();owner=acquireRuntimeOwner(home,'embedded');router=make();return router.recover()},
  rotate(){const r=router.rotateEpoch(epoch,{reason:'test-boundary'});epoch=r.epoch;return r}}
}
it('atomically binds exact batch inputs, uses stable delivery identities and preserves a private historical epoch identity',()=>{
 const f=fixture(),b=f.begin('完整原话不能截断')
 expect(f.router.context(f.epoch).batches[0]).toMatchObject({batchId:b.batchId,messageId:b.messageId,content:b.content,state:'pending'})
 expect(()=>f.router.markIncluded(b,1)).toThrow('router_delivery_not_persisted')
 f.router.markDelivered(b,12);f.router.markDelivered(b,12);f.router.markIncluded(b,1)
 expect(f.router.context(f.epoch).batches[0]).toMatchObject({state:'included',sessionSeq:12,turn:1})
 expect(()=>f.router.beginBatch(f.epoch,{inputIds:['invented'],manifest:{}})).toThrow('router_batch_active')
 f.apply(b)
 const before=f.db.readTx(d=>Number(d.prepare('SELECT count(*) AS n FROM assistant_route_batches').get()!.n))
 expect(()=>f.router.beginBatch(f.epoch,{inputIds:['invented'],manifest:{inputs:[]}})).toThrow('assistant_input_not_pending')
 expect(f.db.readTx(d=>Number(d.prepare('SELECT count(*) AS n FROM assistant_route_batches').get()!.n))).toBe(before)
 const old=f.epoch,r=f.rotate()
 expect(r.epoch.executionSessionId).not.toBe(old.executionSessionId)
 expect(f.router.identity(old.executionSessionId)).toEqual(old)
 expect(()=>f.router.assertCurrent(old)).toThrow('stale_router_epoch')
})
it('promotes the exact staged Router and Eval policy only on successful input admission',()=>{
 const f=fixture()
 f.db.writeTx(tx=>stageDetailedPolicy(tx,{mode:'single_model',router:null,worker:'fixture/worker',eval:'fixture/eval'},1,20))
 const epoch=f.router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/worker',policyRevision:2})
 const snapshot=()=>f.db.readTx(d=>({rows:d.prepare('SELECT revision FROM model_routing_policies ORDER BY revision').all(),
  eval:d.prepare('SELECT model FROM rsi_eval_policy WHERE singleton=1').get()?.model}))
 expect(()=>f.router.beginBatch(epoch,{inputIds:['missing'],manifest:{}},beginRouterPolicyIn)).toThrow('assistant_input_not_pending')
 expect(snapshot()).toEqual({rows:[{revision:1},{revision:2}],eval:null})
 const content='检查策略切换',input=f.inbox.admit({sessionId:'assistant',clientMessageId:'policy-claim',content})
 const request={inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}}
 const batch=f.router.beginBatch(epoch,request,beginRouterPolicyIn)
 expect(snapshot()).toEqual({rows:[{revision:2}],eval:'eval'})
 expect(batch).toMatchObject({policyRevision:2,modelRef:'fixture/worker'})
 f.apply(batch)
})
it('checkpoints after eight applied batches and rotates without replaying their inputs or decisions',()=>{
 const f=fixture()
 for(let i=0;i<8;i++)f.apply(f.begin('独立输入 '+i))
 expect(f.router.shouldRotate(f.epoch)).toMatchObject({needed:true,reason:'batch_limit'})
 const original=f.db.readTx(d=>d.prepare('SELECT decision_id,results_json FROM assistant_decisions ORDER BY rowid').all())
 const r=f.rotate()
 expect(Buffer.byteLength(r.checkpoint.body)).toBeLessThanOrEqual(8192)
 expect(r.batch).toBeUndefined();expect(f.router.context(r.epoch).batches).toEqual([])
 expect(f.router.context(r.epoch).carriers).toEqual([expect.objectContaining({messageId:r.checkpoint.messageId,content:r.checkpoint.body,sourceKind:'user'})])
 expect(f.db.readTx(d=>d.prepare('SELECT decision_id,results_json FROM assistant_decisions ORDER BY rowid').all())).toEqual(original)
})
it('moves an unfinished readonly batch through hard rotation while keeping its attempt and stable decision key',()=>{
 const f=fixture(),b=f.begin('本批尚未形成决定')
 f.router.markDelivered(b,2);f.router.markIncluded(b,1)
 const r=f.rotate(),next=r.batch!
 expect(next).toMatchObject({batchId:b.batchId,attemptId:b.attemptId,requestKey:b.requestKey})
 expect(next.messageId).not.toBe(b.messageId)
 expect(JSON.parse(next.content)).toMatchObject({continuation:{inputDisposition:'included_context'},frozenBatch:JSON.parse(b.content)})
 expect(()=>f.router.assertCurrent(b,b.batchId)).toThrow('stale_router_epoch')
 f.apply(next)
 expect(f.db.readTx(d=>Number(d.prepare('SELECT count(*) n FROM assistant_decisions').get()!.n))).toBe(1)
})
it('retains a stale original proposal without applying it when policy changes before result persistence',()=>{
 const f=fixture(),b=f.begin(),raw='{"decisions":[]}'
 f.db.writeTx(d=>d.prepare('UPDATE model_routing_policies SET revision=2').run())
 expect(f.router.storeProposal(b,raw)).toMatchObject({stale:true})
 expect(f.db.readTx(d=>d.prepare('SELECT raw_text,stale_reason FROM router_proposals').get())).toEqual({raw_text:raw,stale_reason:'stale_router_proposal'})
 expect(f.db.readTx(d=>d.prepare('SELECT state,raw_text FROM assistant_route_batches').get())).toEqual({state:'prepared',raw_text:null})
 expect(f.router.failBatch(b,{code:'policy_changed',indeterminate:true})).toEqual({state:'unknown'})
 expect(f.inbox.pending('assistant')).toEqual([])
})
it('recovers no unknown batch automatically and requires an explicit idempotent owner reconciliation before retry',()=>{
 const f=fixture(),b=f.begin()
 expect(f.restart()).toMatchObject({closedEpochs:1,unknownBatches:[{epochId:b.epochId,batchId:b.batchId,attemptId:b.attemptId}]})
 expect(f.inbox.pending('assistant')).toEqual([])
 const q={sessionId:'assistant',batchId:b.batchId,attemptId:b.attemptId,requestKey:'reconcile-1',note:'核对后结束原认知尝试，保留事实。'}
 expect(f.router.abandonUnknown(q)).toMatchObject({state:'reconciled',duplicate:false})
 expect(f.router.abandonUnknown(q)).toMatchObject({state:'reconciled',duplicate:true})
 expect(()=>f.router.abandonUnknown({...q,note:'不同内容'})).toThrow('request_key_conflict')
 expect(f.router.deferredInputIds('assistant')).toHaveLength(1)
 f.router.clearDeferred('assistant');expect(f.router.deferredInputIds('assistant')).toEqual([])
 expect(f.inbox.pending('assistant')).toHaveLength(1)
 f.restart();expect(f.router.deferredInputIds('assistant')).toEqual([])
})
it('continues an interrupted reconciliation after the decision committed but its final owner receipt did not',()=>{
 const f=fixture(),b=f.begin();f.router.failBatch(b,{code:'wire_cancelled',indeterminate:true})
 let writes=0
 const broken={readTx:f.db.readTx.bind(f.db),writeTx:<T,>(fn:Parameters<typeof f.db.writeTx<T>>[0]):T=>{if(++writes===4)throw Error('fault: final receipt unavailable');return f.db.writeTx(fn)}}
 const router=new RouterState(broken,f.owner),q={sessionId:'assistant',batchId:b.batchId,attemptId:b.attemptId,requestKey:'reconcile-crash',note:'明确结束未明判断。'}
 expect(()=>router.abandonUnknown(q)).toThrow('fault: final receipt unavailable')
 expect(f.db.readTx(d=>d.prepare('SELECT state FROM assistant_route_batches').get()!.state)).toBe('committed')
 expect(router.abandonUnknown(q)).toMatchObject({state:'reconciled'})
 expect(f.db.readTx(d=>Number(d.prepare('SELECT count(*) n FROM assistant_decisions').get()!.n))).toBe(1)
})
it('persists known failed input deferral across unrelated commits and releases it only on an explicit retry',()=>{
 const f=fixture(),b=f.begin()
 f.router.failBatch(b,{code:'invalid_router_json',indeterminate:false})
 const ids=f.db.readTx(d=>d.prepare('SELECT input_id FROM assistant_route_batch_inputs').all()).map(r=>String(r.input_id))
 f.inbox.commit({sessionId:'assistant',requestKey:b.requestKey,decisions:ids.map(inputId=>({inputId,kind:'unavailable'}))});f.router.markApplied(b)
 expect(f.router.deferredInputIds('assistant')).toEqual(ids)
 f.restart();expect(f.router.deferredInputIds('assistant')).toEqual(ids)
 f.router.clearDeferred('assistant');expect(f.router.deferredInputIds('assistant')).toEqual([])
})

it('checks policy on the current display only, preserving the source epoch and denying a forged owner after rebind',()=>{
 const f=fixture(),epoch=f.epoch
 const moved=f.db.writeTx(d=>rebindAssistantIdentityIn(d,{sessionId:'assistant',targetSessionId:'display-b',expectedRevision:1,requestKey:'switch-display',cutoff:0}))
 const content='新入口的独立委托'
 const input=f.inbox.admit({sessionId:moved.displaySessionId,clientMessageId:'after-rebind',content})
 const request={inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}}
 expect(()=>f.db.writeTx(d=>beginRouterPolicyIn(d,'assistant',epoch.policyRevision,Date.now()))).toThrow('assistant_scope_denied')
 expect(()=>f.router.beginBatch({...epoch,sourceSessionId:'outsider'},request,beginRouterPolicyIn)).toThrow('assistant_scope_denied')
 expect(()=>f.router.beginBatch({...epoch,ownerEpoch:'stale-owner'},request,beginRouterPolicyIn)).toThrow('stale_router_epoch')
 expect(()=>f.router.beginBatch({...epoch,sourceSessionId:moved.displaySessionId},request,beginRouterPolicyIn)).toThrow('stale_router_epoch')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM assistant_route_batches').get()!.n)).toBe(0)
 const batch=f.router.beginBatch(epoch,request,beginRouterPolicyIn)
 expect(batch).toMatchObject(epoch)
 expect(f.inbox.get(input.admissionId)).toMatchObject({sessionId:moved.displaySessionId,content})
 expect(f.router.identity(epoch.executionSessionId)).toEqual(epoch)
})

it('preserves independent discovery drafts through checkpoint, rotation and reopening the database',()=>{
 const f=fixture()
 const turn=(inbox:AssistantInbox,content:string)=>{
  const {inputId}=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content})
  const q={sessionId:'assistant',requestKey:'discovery-draft:'+inputId,decisions:[{inputId,kind:'reply' as const,reply:'未扫描'}]}
  inbox.commit(q);expect(inbox.commit(q).duplicate).toBe(true)
  return inbox.timeline('assistant').at(-1)?.content
 }
 const original='你发现下POD1超节点的节点吧，主要包括p1c[0-9]和p1s[0-3]'
 expect(turn(f.inbox,original)).toContain('14 个')
 f.router.checkpointEpoch(f.epoch,{reason:'native_compaction'})
 f.rotate();f.restart();f.close()
 const reopened=openStore(f.home,()=>{})
 try{
  const inbox=new AssistantInbox(reopened.db),drafts=()=>reopened.db.readTx(d=>discoveryDraftsIn(d,'assistant'))
  expect(drafts()[0]?.requirements).toBe(original)
  expect(turn(inbox,'那你派发任务不就行了吗')).toContain('p1s3')
  turn(inbox,'发现 POD2 的节点 p2c[0-2]')
  expect(turn(inbox,'继续刚才那个')).toContain('请指定')
  expect(turn(inbox,'取消')).toContain('请指定')
  expect(drafts()).toHaveLength(2)
  expect(turn(inbox,'POD1 范围调整为 p1c[0-1]')).toContain('2 个')
  expect(turn(inbox,'取消POD2发现')).toContain('已取消')
  expect(drafts()).toHaveLength(1)
  expect(drafts()[0]?.targets).toEqual(['p1c0','p1c1'])
  expect(reopened.db.readTx(d=>d.prepare('SELECT count(*) n FROM task_runs').get()?.n)).toBe(0)
 }finally{reopened.close()}
})

it('binds the once-only card to reviewed tools and exact targets without authorizing enrollment',async()=>{
 const {db,inbox}=fixture()
 const {inputId}=inbox.admit({sessionId:'assistant',clientMessageId:'once',content:'发现 POD1 节点 p1c[0-9]和p1s[0-3]'})
 const taskId=inbox.commit({sessionId:'assistant',requestKey:'discovery-draft:'+inputId,decisions:[{inputId,kind:'reply',reply:'未扫描'}]}).results[0]!.taskId!
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','Cluskit2-MCP','stdio','{}','healthy',1,1,1,1)").run()
  for(const name of ['discover','task_status','task_stream'])d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1',?,'','{}',1,0,?,1,'read_only',1,?,NULL)").run(name,'a'.repeat(64),'a'.repeat(64))
 })
 const store={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),controlPlane:{role:'ui'}}
 let reviewed=false
 const opsMcp={discoveryCatalog:()=>{if(!reviewed)throw Error('mcp_semantics_review_required')}}
 const discovery=new DiscoveryService(store as never,opsMcp as never,{} as never)
 const ctx={cluskitDb:db,opsMcp,cluskitLedger:{discovery}} as unknown as Parameters<typeof makeProof>[0]
 const generation=db.readTx(d=>Number(d.prepare('SELECT recovery_generation FROM runtime_state').get()!.recovery_generation))
 const proof=()=>makeProof(ctx,'assistant','cluskit.discovery.once',{taskId},JSON.stringify)
 const p=await proof()
 const blocked=await cardSnapshot(ctx,'assistant',p,generation,JSON.stringify)
 expect(blocked).toMatchObject({state:'unavailable',actions:[]})
 expect(blocked.facts.summary).toContain('只读语义')
 reviewed=true
 const view=await cardSnapshot(ctx,'assistant',p,generation,JSON.stringify)
 expect(view.actions).toEqual(['scan_once'])
 for(const token of ['POD1','Cluskit2-MCP','discover','14 个','p1c9','p1s3','只读','纳管须另行确认'])expect(view.facts.summary).toContain(token)
 const count=()=>db.readTx(d=>d.prepare('SELECT count(*) n FROM discovery_scan_leases').get()!.n)
 expect(count()).toBe(0)
 const act=(pin:typeof p)=>actOnCard(ctx,'assistant',pin,'scan_once',undefined,view,'once-key',generation)
 db.writeTx(d=>d.prepare("UPDATE mcp_connection_tools SET authorized=0,authorization_epoch=authorization_epoch+1 WHERE tool_name='discover'").run())
 await expect(act(p)).rejects.toThrow()
 db.writeTx(d=>d.prepare("UPDATE mcp_connection_tools SET authorized=1 WHERE tool_name='discover'").run())
 await expect(act(p)).rejects.toThrow('discovery_preview_stale')
 expect(count()).toBe(0)
 const next=await proof()
 await act(next);await expect(act(next)).rejects.toThrow()
 expect(count()).toBe(1)
 expect(discovery.listPlans()).toEqual([])
 expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_assets').get()!.n)).toBe(0)
 // Historical once-only tasks had no run question, just the lease and card receipt.
 const ui=new OpsUiService(db as never)
 const batch=db.writeTx(d=>{
  const id=String(d.prepare('SELECT lease_id FROM discovery_scan_leases').get()!.lease_id)
  d.prepare("UPDATE tasks SET status='waiting_user',status_reason='discovery_result' WHERE id=?").run(taskId)
  d.prepare("UPDATE discovery_scan_leases SET remote_scan_id='job',settled_at=20,outcome_unknown=0 WHERE lease_id=?").run(id)
  d.prepare("UPDATE discovery_occurrences SET status='completed',observation_count=14,finished_at=20 WHERE lease_id=?").run(id)
  for(let n=0;n<14;n++)d.prepare(`INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at)
   VALUES(?,?,'serial',?,?,?,20)`).run('node'+n,id,'serial'+n,n?'deferred':'admitted',JSON.stringify(n?{reason:'mac_review_required'}:{}))
  return id
 })
 expect(ui.state('assistant').pendingCount).toBe(1)
 db.writeTx(d=>d.prepare("INSERT INTO asset_identity_commands VALUES('card:test','admit_batch','digest',?,21)").run(JSON.stringify({batchId:batch,items:[{candidateId:'node0',status:'admitted'}]})))
 expect(ui.state('assistant')).toMatchObject({pendingCount:0,counts:{pending:0,running:0,accepted:0},items:[{status:'completed',accepted:false,onceResult:{total:14,admitted:1,deferred:13}}]})
 expect(ui.state('other').pendingCount).toBe(0)
 expect(new DockDataService(db as never).overview({sessionId:'assistant',taskId})).toMatchObject({task:{status:'completed',accepted:false},onceResult:{total:14,admitted:1,deferred:13}})
 expect((await cardSnapshot(ctx,'assistant',next,generation,JSON.stringify)).facts.summary).toContain('候选 14 台，已纳管 1 台，暂缓 13 台')
 db.writeTx(d=>d.prepare("UPDATE discovery_candidates SET status='ready' WHERE candidate_id='node1'").run())
 expect(ui.state('assistant').pendingCount).toBe(1)
})
