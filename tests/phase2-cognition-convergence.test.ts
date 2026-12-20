import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {describe,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {hasIntakeIntent} from '../packages/plugin-ops-ui/src/assistant-router.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,via=base)=>import(pathToFileURL(via.resolve(name)).href) as Promise<any>

function currentBatch(o:any){
 const message=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
 const data=JSON.parse(message.content[0].text)
 return data.frozenBatch??data
}

async function createHost(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-phase2-')))
 const prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'phase2 test'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:['phase2-router']})
 const {registerWorker:_w,...routerManifest}=manifest
 ctx.provide('rsiEval',{manifest:routerManifest})
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection',createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)))
 const owner=new Peer(ctx,{principal:{kind:'owner'}})
 const send=(method:string,request:unknown)=>ctx.typertGateway.invoke({peer:owner,namespace:'cluskit.ui',method,args:{request}})
 new Ops.AssistantIdentity(ctx.cluskitDb).bind('assistant')
 await ctx.agents.create({sessionId:'assistant'})
 return {
  ctx,llm,send,
  async close(){
   await ctx.fiber.dispose()
   if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
   rmSync(home,{recursive:true,force:true})
  },
 }
}

function seedPartialDiscoveryTask(db:Ops.OpsStore,sessionId:string){
 const targets=['192.0.2.8','192.0.2.9']
 const inbox=db.assistantInbox!,runtime=db.runtime!,identity=new AssetIdentity(db as never)
 db.writeTx(tx=>{
  tx.exec(`INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at)
   VALUES('read','native','stdio','{}','healthy',1,1)`)
  tx.prepare(`INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,enabled,revision,updated_at)
   VALUES('p','测试','inband_ssh','read',?,'0 0 * * *',0,1,1)`).run(JSON.stringify({scope:{targets},review:{revision:1}}))
 })
 const content='请按发现计划「测试」第 1 版单次核对资产 '+targets.join('、')
 const a=inbox.admit({sessionId,clientMessageId:'orig-disc',content})
 const taskId=inbox.commit({sessionId,requestKey:'orig-disc',decisions:[{inputId:a.inputId,intents:[{kind:'accept',quote:content,title:'测试发现'}]}]}).results[0]!.taskId!
 const claim=runtime.claimNext()!
 for(const d of runtime.deliveries(claim)){
  if(d.state==='pending')runtime.markDelivered(claim,d.messageId,2)
  if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)
 }
 const res=runtime.storeResult(claim,'worker-wait',{kind:'waiting',summary:'等待复核',question:{prompt:'是否确认？'}})
 runtime.applyResult(res.resultId);runtime.endAssignment(claim)
 const hint=db.readTx(tx=>Ops.discoveryHint(tx,{sessionId,taskId}))
 if(hint?.state!=='review')throw Error('missing_reviewed_task')
 db.writeTx(tx=>{
  // Intentionally omit discovery_native_review so localReceiptKey does not short-circuit
  // and the follow-up exercises the real Router search/read path (J2/F3).
  const bind={scope:{targets},revision:1,connectionId:'read',kind:'inband_ssh',planRevision:1}
  tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,binding_json,settled_at,coverage)
   VALUES('batch','p',?,'job',1,0,1500,'read',1,1100,1200,?,1400,50)`).run(hint.requestKey,JSON.stringify(bind))
  tx.prepare(`INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,finished_at,lease_id,observation_count)
   VALUES('p',1100,'completed','partial_results',1100,1400,'batch',1)`).run()
  identity.ingestIn(tx,{batchId:'batch',receivedAt:1400,observations:[{channel:'inband_ssh',address:targets[1]!,sampledAt:1300,serial:'SER-9',sourceKey:'mcp:read'}]})
 })
 return {taskId,targets}
}

describe('Phase 2: J2/F3 部分发现回执追问与确定性 intake 卡片投递',()=>{
 it('J2/F3: 模型在 1/2 部分发现回执下仅调用 search/read 后以纯文本结束时，不悬挂且按宿主核验回执答复、不重扫',async()=>{
  const h=await createHost()
  try{
   h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'phase2-router',model:'flash'},Date.now()))
   const {taskId}=seedPartialDiscoveryTask(h.ctx.cluskitDb,'assistant')
   let step=0
   class SearchThenProseAdapter extends h.llm.LlmAdapter{
    async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
    async *stream(o:any){
     step++
     if(step===1){
      const args=JSON.stringify({query:taskId,limit:1}),id='call-search-1'
      yield {type:'block-start',index:0,blockType:'tool-call'}
      yield {type:'tool-call-delta',index:0,id,name:'assistant_router_search',argumentsDelta:args}
      yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_search',arguments:args}}
      yield {type:'usage',usage:{inputTokens:100,outputTokens:20}}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
     }
     if(step===2){
      const args=JSON.stringify({ref:{kind:'task',id:taskId}}),id='call-read-1'
      yield {type:'block-start',index:0,blockType:'tool-call'}
      yield {type:'tool-call-delta',index:0,id,name:'assistant_router_read',argumentsDelta:args}
      yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_read',arguments:args}}
      yield {type:'usage',usage:{inputTokens:120,outputTokens:25}}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
     }
     // Simulate real-model J2/F3 bug: plain-text finish without assistant_router_propose
     // (even with hallucinated text claiming both nodes succeeded).
     const prose='刚才两台都已经扫描成功并纳管了。'
     yield {type:'block-start',index:0,blockType:'text'}
     yield {type:'text-delta',index:0,text:prose}
     yield {type:'block-end',index:0,block:{type:'text',text:prose}}
     yield {type:'usage',usage:{inputTokens:140,outputTokens:30}}
     yield {type:'finish',reason:{kind:'stop'}}
    }
   }
   h.ctx.llm.registerAdapter(['phase2-router'],new SearchThenProseAdapter())

   await h.send('admitAssistant',{
    sessionId:'assistant',
    clientMessageId:'j2-followup',
    referenceTaskId:taskId,
    content:'这批发现成功了几台，哪些已纳管？只看刚才的回执，不要重新扫描。',
   })
   await h.ctx.cluskitUi.admission.whenIdle()

   const timeline=await h.send('assistantTimeline',{sessionId:'assistant'})
   expect(timeline.deferredCount).toBe(0)
   expect(timeline.messageStates).toEqual([])
   const reply=timeline.items.filter((x:any)=>x.kind==='reply').at(-1)
   expect(reply).toBeDefined()
   // Must output host-verified receipt, never trusting the hallucinated prose
   expect(reply.content).toContain('已收到 1/2 个目标的成功回执。其余目标的结果仍待核实')
   expect(reply.content).toContain('发现候选 1 项，已纳管 0 项。此次仅查看原回执，未重新扫描。')
   expect(reply.content).not.toContain('两台都已经扫描成功')
   expect(reply.content).not.toMatch(/失败|未执行/u)
   // Zero rescans and zero unauthorized admissions
   expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM discovery_scan_leases').get()!.n)).toBe(1)
   expect(h.ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT count(*) n FROM ops_assets').get()!.n)).toBe(0)
  }finally{await h.close()}
 })

 it('hasIntakeIntent 与确定性 intake 投递：仅对可操作配置请求投递且按 agent idle 边界重试，不再盲轮询',async()=>{
  expect(hasIntakeIntent('请帮我对 node:a 做配置检查')).toBe(true)
  expect(hasIntakeIntent('配置模板是什么？')).toBe(false)
  expect(hasIntakeIntent('帮我做健康巡检')).toBe(false)

  const h=await createHost()
  try{
   const offers:any[]=[]
   let busy=true
   ;(h.ctx.cluskitUi as any).cards={
    offer:async(q:any)=>{
     if(busy)throw Error('assistant_turn_busy')
     offers.push(q)
     return {cardId:'card-'+offers.length}
    },
   }
   class ProposalAdapter extends h.llm.LlmAdapter{
    async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
    async *stream(o:any){
     const input=currentBatch(o).inputs[0]
     const isIntake=input.content.includes('配置检查')
     const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'accept',quote:input.content,title:isIntake?'配置检查':'健康巡检',...(isIntake?{intakeKind:'config_check',targets:['node:ok1']}:{})}]}]})
     const id='prop-1'
     yield {type:'block-start',index:0,blockType:'tool-call'}
     yield {type:'tool-call-delta',index:0,id,name:'assistant_router_propose',argumentsDelta:raw}
     yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'assistant_router_propose',arguments:raw}}
     yield {type:'usage',usage:{inputTokens:50,outputTokens:20}}
     yield {type:'finish',reason:{kind:'tool-calls'}}
    }
   }
   h.ctx.llm.registerAdapter(['phase2-router'],new ProposalAdapter())
   h.ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider:'phase2-router',model:'flash'},Date.now()))

   // Non-intake message must never trigger cards.offer
   await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'non-intake',content:'帮我做健康巡检'})
   await h.ctx.cluskitUi.admission.whenIdle()
   expect(offers).toHaveLength(0)

   // Actionable intake message hits transient assistant_turn_busy once, then flushes on agent/status=idle
   await h.send('admitAssistant',{sessionId:'assistant',clientMessageId:'intake-1',content:'请帮我对 node:ok1 做配置检查'})
   await h.ctx.cluskitUi.admission.whenIdle()
   expect(offers).toHaveLength(0)
   busy=false
   const assistantAgent=h.ctx.agents.get('assistant')
   h.ctx.emit('agent/status',{agent:assistantAgent,status:'idle'})
   await new Promise(r=>setTimeout(r,20))
   expect(offers.length).toBeGreaterThanOrEqual(1)
   expect(offers[0]).toMatchObject({sessionId:'assistant',action:'intake.gaps'})
  }finally{await h.close()}
 })
})
