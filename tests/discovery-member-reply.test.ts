import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {it,expect} from 'vitest'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {acquireRuntimeOwner,createAssistantRuntime,discoveryHint,localReceiptKey,openStore,TaskRuntime} from '../packages/plugin-ops-store/src/index.ts'

const question='只用文字告诉我这次发现实际查过哪几台；不要卡片，也不要重扫。'
const targets=['192.0.2.8','192.0.2.9']
const sessionId='owner'
async function reply(quote:string,success:number[],variant?:'unbound'|'drift'|'missing'|'no-serial'|'local-partial'){
 const home=mkdtempSync(join(tmpdir(),'discovery-members-')),store=openStore(home,()=>{}),db=store.db
 const gateway=new Gateway(db,home),owner=acquireRuntimeOwner(home,'embedded')
 try{
  gateway.bindAssistant(sessionId)
  const runtime=new TaskRuntime(db,owner),identity=new AssetIdentity(db)
  const {assistantInbox:inbox,router,routerContext}=createAssistantRuntime(db,owner)
  const scope={targets},review={revision:1}
  db.writeTx(tx=>{
   tx.exec(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at)
     VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1);
    INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at)
     VALUES('read','native','stdio','{}','healthy',1,1)`)
   tx.prepare(`INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,enabled,revision,updated_at)
     VALUES('p','测试','inband_ssh','read',?,'0 0 * * *',0,1,1)`).run(JSON.stringify({scope,review}))
  })
  const content='请按发现计划「测试」第 1 版单次核对资产 '+targets.join('、')
  const a=inbox.admit({sessionId,clientMessageId:'original',content})
  const taskId=inbox.commit({sessionId,requestKey:'original',decisions:[{inputId:a.inputId,intents:[{kind:'accept',quote:content,title:'测试发现'}]}]}).results[0]!.taskId!
  const c=runtime.claimNext()!
  for(const d of runtime.deliveries(c)){
   if(d.state==='pending')runtime.markDelivered(c,d.messageId,2)
   if(d.state!=='included')runtime.markIncluded(c,d.messageId,1)
  }
  const result=runtime.storeResult(c,'worker-ask',{kind:'waiting',summary:'等待复核',question:{prompt:'是否确认？'}})
  runtime.applyResult(result.resultId);runtime.endAssignment(c)
  const hint=db.readTx(tx=>discoveryHint(tx,{sessionId,taskId}))
  if(hint?.state!=='review')throw Error('missing_reviewed_task')
  db.writeTx(tx=>{
   if(variant==='local-partial')tx.exec("INSERT INTO discovery_native_review(plan_id,failure_count,review_state) VALUES('p',0,'ready')")
   const bind={scope:variant==='drift'?{targets:['192.0.2.11',targets[1]]}:scope,revision:1,connectionId:'read',kind:'inband_ssh',planRevision:1}
   tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,binding_json,settled_at,coverage)
    VALUES('batch','p',?,'job',1,0,1500,'read',1,1100,1200,?,1400,?)`).run(hint.requestKey,JSON.stringify(bind),success.length*50)
   tx.prepare(`INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,finished_at,lease_id,observation_count)
    VALUES('p',1100,'completed',?,1100,1400,'batch',?)`).run(success.length===2?null:'partial_results',success.length)
   const sample=(i:number)=>({channel:'inband_ssh' as const,address:targets[i]!,sampledAt:1300,...variant==='no-serial'?{}:{serial:'SECRET-SERIAL-'+i},sourceKey:'mcp:read'})
   // A simultaneous other batch includes the missing target and must not
   // supply evidence for this task, even though its provider and clock match.
   identity.ingestIn(tx,{batchId:'other',receivedAt:1400,observations:[sample(0),sample(1)]})
   if(variant!=='missing')identity.ingestIn(tx,{batchId:'batch',receivedAt:1400,observations:success.map(sample)})
  })
  const {inputId,admissionId}=inbox.admit({sessionId,clientMessageId:'query',content:quote,...variant==='unbound'?{}:{referenceTaskId:taskId}})
  const epoch=router.ensureEpoch({sourceSessionId:sessionId,modelRef:'fixture/model',policyRevision:1})
  const batch=router.beginBatch(epoch,{inputIds:[inputId],manifest:{inputs:[inbox.get(admissionId)]}})
  let requestKey='lookup'
  if(variant==='local-partial'){
   const params={sessionId,taskId,inputId,batchId:batch.batchId,generation:batch.generation,content:quote}
   const key=db.readTx(tx=>localReceiptKey(tx,params))
   expect(key).toMatch(/^local-receipt:/)
   expect(db.readTx(tx=>localReceiptKey(tx,{...params,taskId:'different'}))).toBeUndefined()
   for(const change of [
    "UPDATE discovery_native_review SET review_state='needs_review'",
    "UPDATE discovery_scan_leases SET outcome_unknown=1",
    "UPDATE discovery_occurrences SET observation_count=2",
    "UPDATE discovery_identity_batches SET input_digest='mismatch' WHERE batch_id='batch'",
    "UPDATE discovery_candidates SET payload_json=json_set(payload_json,'$.samples[0].address','192.0.2.77') WHERE batch_id='batch'",
    "UPDATE discovery_candidates SET payload_json=json_set(payload_json,'$.observationIds[0]','foreign') WHERE batch_id='batch'"
   ]){
    expect(()=>db.writeTx(tx=>{
     tx.exec(change)
     expect(localReceiptKey(tx,params),change).toBeUndefined()
     throw Error('rollback_test_change')
    })).toThrow('rollback_test_change')
   }
   expect(db.readTx(tx=>localReceiptKey(tx,params))).toBe(key)
   requestKey=key!
  }
  const call=routerContext.search({sessionId,epochId:epoch.epochId,batchId:batch.batchId},{requestKey,query:taskId})
  expect(JSON.stringify(call)).not.toMatch(/192\.0\.2\.|SECRET-SERIAL/)
  const proposal={sessionId,requestKey:batch.requestKey,decisions:[{inputId,intents:[{kind:'query' as const,quote,querySnapshotId:call.snapshotId}]}]}
  router.storeProposal(batch,JSON.stringify(proposal));inbox.commit(proposal)
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM discovery_scan_leases').get()!.n)).toBe(1)
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_assets').get()!.n)).toBe(0)
  const text=inbox.timeline(sessionId).at(-1)!.content
  expect(text).not.toContain('SECRET-SERIAL')
  return text
 }finally{await gateway.close();owner.close();store.close();rmSync(home,{recursive:true,force:true})}
}
it('projects verified member observations only, independent of candidate count and order',async()=>{
 expect(await reply(question,[1])).toContain('已查到结果：192.0.2.9。未见成功回执：192.0.2.8。')
 expect(await reply('具体是哪几台查到了，哪几台没拿到结果？只回复文字，不要再扫。',[0],'no-serial')).toMatch(/已查到结果：192\.0\.2\.8。未见成功回执：192\.0\.2\.9。.*候选 1 项，已纳管 0 项/)
 expect(await reply('只用文字告诉我这次发现实际查过哪几台，不要核对基线，不要重扫。',[1])).toContain('已查到结果：192.0.2.9。')
 expect(await reply('这次发现核对了哪些节点？',[1,0])).toContain('已查到结果：192.0.2.8、192.0.2.9。')
})
it('does not identify members on a count-only request, refusal, unrelated query, missing scope or unverified batch',async()=>{
 for(const q of ['这批发现成功了几台，为什么只出现一台？','不要告诉我具体哪几台查到了。','哪些节点的配置出错了？','这次发现实际查过哪几台？别列出地址，只报数量，不要重扫。'])
  expect(await reply(q,[1])).not.toContain('192.0.2.')
 for(const mode of ['unbound','drift','missing'] as const)expect(await reply(question,[1],mode)).not.toContain('192.0.2.')
})

it('reads one proven observation from the original two-target receipt without assigning the missing result',async()=>{
 const text=await reply('这批发现成功了几台，哪些已纳管？只看刚才的回执，不要重新扫描。',[1],'local-partial')
 expect(text).toContain('已收到 1/2 个目标的成功回执。其余目标的结果仍待核实')
 expect(text).toContain('发现候选 1 项，已纳管 0 项。此次仅查看原回执，未重新扫描。')
 expect(text).not.toMatch(/失败|未执行|192\.0\.2\./u)
})
