import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {afterEach,describe,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {assetFactsIn,createAssistantRuntime,formatAssetFactsTable,platformCatalogAnswer,platformFactsIn} from '../packages/plugin-ops-store/src/index.ts'
import {trustedProjectionSql} from '../packages/plugin-ops-store/src/public-history.ts'
import {RouterState} from '../packages/plugin-ops-store/src/router-state.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {rejectionText} from '../packages/plugin-ops-ui/src/router-rejection.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const req=createRequire(import.meta.url)
const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='router-budget-fixture'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn()})

function makeDbFixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-router-budget-')))
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{})
 cleanup.push(()=>store.close())
 const owner=acquireRuntimeOwner(home,'embedded')
 cleanup.push(()=>owner.close())
 store.db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
 })
 return {home,db:store.db,owner}
}

async function makeRouterHostFixture(contextWindow=131072){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-router-budget-host-')))
 const prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Router budget fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
 await ctx.plugin(Ops)
 ctx.cluskitDb.writeTx((tx:any)=>{
  tx.prepare("INSERT OR IGNORE INTO mcp_session_authority VALUES(1,'assistant')").run()
  seedPolicy(tx,{provider,model:'router'},Date.now())
 })
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 const {registerWorker:_w,...routerManifest}=manifest
 ctx.provide('rsiEval',{manifest:routerManifest})
 const sent:any[]=[]
 let handler:((o:any)=>AsyncGenerator<any>)|undefined
 class Adapter extends llm.LlmAdapter {
  async listModels(p:string){return [await this.resolveModel(p,'router')]}
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow},defaultMaxTokens:4096}}
  async *stream(o:any){
   sent.push(o)
   if(handler){yield* handler(o);return}
   throw Error('no handler')
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 await ctx.agents.create({sessionId:'assistant'})
 for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
 let host!:ReturnType<typeof installOpsUiHost>
 await ctx.plugin({name:'router-budget-host-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner)}})
 return {
  ctx,host,sent,
  setHandler:(fn:(o:any)=>AsyncGenerator<any>)=>{handler=fn},
  admit:(id:string,content:string)=>host.admission.admit({sessionId:'assistant',clientMessageId:id,content}),
  close:async()=>{await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})},
 }
}

describe('Router 64 KB overflow, factTools payload guard, and frozenBatch unwrap',()=>{
 it('1) 35 managed nodes via assistant_router_asset_fact({}) stays <= 12 KB, omits raw rows, and renders aggregate + 10-row preview',async()=>{
  const h=await makeRouterHostFixture()
  try{
   const db=h.ctx.cluskitDb
   db.writeTx((d:any)=>{
    for(let i=0;i<35;i++){
     const ref=`node:p2c${i}`,name=`p2c${i}`
     const lifecycle=i<20?'in_service':'pending_debug'
     const health=i%7===0?'degraded':'healthy'
     d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,created_at,updated_at) VALUES(?,'node',?,?,?,'discovered',?,?)")
      .run(ref,name,lifecycle,health,1000+i,1000+i)
     d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES(?,?,'inband_ssh',?,?,?)")
      .run(randomUUID(),ref,2000+i,2000+i,JSON.stringify({
       address:`172.20.2.${100+i}`,
       hostname:name,
       serial:`SN-LONG-${i}-${'X'.repeat(40)}`,
       uuid:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,
       macs:Array.from({length:6},(_,m)=>`e8:61:1a:b7:${String(i).padStart(2,'0')}:0${m}`),
       details:{cpu:'AMD EPYC 9654 96-Core Processor',memoryKiB:791674880,kernel:'6.6.0-custom-kernel-release',bmcAddress:i%2===0?`10.0.0.${i+1}`:undefined},
      }))
    }
   })
   // Also verify store-level API keeps rows for backwards compatibility and provides exact aggregate summary.
   const direct=db.readTx((d:any)=>assetFactsIn(d,'assistant',''))
   expect(direct.rows.length).toBe(35)
   expect(direct.totalCount).toBe(35)
   expect(direct.summary?.lifecycle).toEqual({in_service:20,pending_debug:15})
   expect(direct.summary?.health).toEqual({degraded:5,healthy:30})
   expect(direct.summary?.missingOutband).toBe(17)
   const directTable=formatAssetFactsTable(direct)
   expect(directTable).toContain('共匹配 35 个资产')
   expect(directTable).toContain('以下预览前 10 条')
   expect(directTable).toContain('缺带外 IP：17 台')

   let toolText='',rounds=0
   h.setHandler(async function*(o:any){
    const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
    const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
    const toolResult=o.messages.slice(o.messages.indexOf(user)+1).find((m:any)=>m.role==='tool')
    const emit=function*(name:string,args:any){
     const id='budget-call-'+(++rounds),raw=JSON.stringify(args)
     yield {type:'block-start',index:0,blockType:'tool-call'}
     yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
     yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
     yield {type:'usage',usage:{inputTokens:80,outputTokens:20}}
     yield {type:'finish',reason:{kind:'tool-calls'}}
    }
    if(!toolResult){yield* emit('assistant_router_asset_fact',{});return}
    toolText=toolResult.content[0].text
    const res=JSON.parse(toolText)
    yield* emit('assistant_router_propose',{decisions:[{inputId:input.inputId,intents:[{kind:'reply',quote:input.content,reply:String(res.answer??'')}]}]})
   })
   h.admit('asset-all-35','查看全部已纳管资产概览')
   await h.host.admission.whenIdle()

   expect(toolText.length).toBeGreaterThan(0)
   expect(Buffer.byteLength(toolText,'utf8')).toBeLessThanOrEqual(12*1024)
   const parsedTool=JSON.parse(toolText)
   expect('rows' in parsedTool).toBe(false)
   expect(parsedTool.totalCount).toBe(35)
   expect(parsedTool.shownCount).toBe(10)
   expect(parsedTool.answer).toContain('共匹配 35 个资产')
   const batch=db.readTx((d:any)=>d.prepare('SELECT state,error FROM assistant_route_batches ORDER BY rowid DESC LIMIT 1').get())
   expect(batch).toEqual({state:'committed',error:null})
   expect(db.readTx((d:any)=>d.prepare('SELECT count(*) n FROM router_deferred_inputs').get()).n).toBe(0)
  }finally{await h.close()}
 })

 it('2) platformCatalogAnswer caps inline table at 40 rows with domain summary',()=>{
  const f=makeDbFixture()
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,display_name,transport,config_json,handshake_state,enabled,revision,last_handshake_at,created_at,updated_at) VALUES('c1','mega-mcp','超大规模MCP','stdio','{\"transport\":\"stdio\",\"command\":\"/bin/true\",\"args\":[],\"env\":[]}','healthy',1,1,100,100,100)").run()
   for(let i=0;i<55;i++){
    const domain=i<30?'configuration':'benchmark'
    d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,read_only_hint,domain_tag) VALUES('c1',?,'工具说明示例','{\"type\":\"object\",\"properties\":{}}','dg',1,'read_only',1,'dg',1,?)").run(`tool_${String(i).padStart(2,'0')}`,domain)
   }
  })
  const facts=f.db.readTx(d=>platformFactsIn(d,'assistant',1000))
  const answer=platformCatalogAnswer(facts,'')
  expect(answer).toContain('共匹配 55 个已授权工具')
  expect(answer).toContain('configuration 30')
  expect(answer).toContain('benchmark 25')
  expect(answer).toContain('其余 15 个工具已省略')
  expect(answer).toContain('tool_39')
  expect(answer).not.toContain('tool_40')
 })

 it('3) rotateEpoch unwraps frozenBatch instead of nesting, and legacy double-nested rows remain readable',()=>{
  const f=makeDbFixture()
  const {assistantInbox,routerContext}=createAssistantRuntime(f.db,f.owner)
  const admitted=assistantInbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content:'测试轮转解包'})
  const router=new RouterState(f.db,f.owner)
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1,laneKey:''})
  const b=router.beginBatch(epoch,{inputIds:[admitted.inputId],manifest:{publicReplyProtocol:1,inputs:[{inputId:admitted.inputId,content:'测试轮转解包'}],pendingQuestions:[{questionId:'q1',taskId:'t1',expectedVersion:1}]}})
  const r1=router.rotateEpoch(epoch,{reason:'history_limit',historyBytes:50000})
  expect(r1.batch).toBeTruthy()
  const c1=JSON.parse(r1.batch!.content)
  expect(c1.frozenBatch.publicReplyProtocol).toBe(1)
  expect(c1.frozenBatch.frozenBatch).toBeUndefined()
  const r2=router.rotateEpoch(r1.epoch,{reason:'history_limit',historyBytes:50000})
  expect(r2.batch).toBeTruthy()
  const c2=JSON.parse(r2.batch!.content)
  expect(c2.frozenBatch.publicReplyProtocol).toBe(1)
  expect(c2.frozenBatch.frozenBatch).toBeUndefined()

  // Simulate a legacy double-nested frozenBatch row already stored in SQLite for a fresh input.
  const legacyInput=assistantInbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content:'旧嵌套回复'})
  const legacyEpochId='epoch-legacy-double-nested',legacyBatchId='batch-legacy-double-nested'
  const doubleNested=JSON.stringify({continuation:{checkpointId:'cp2',inputDisposition:'unread'},frozenBatch:{continuation:{checkpointId:'cp1',inputDisposition:'unread'},frozenBatch:{publicReplyProtocol:1,inputs:[{inputId:legacyInput.inputId,content:'旧嵌套回复'}],pendingQuestions:[{questionId:'q-legacy',taskId:'t1',expectedVersion:1}]}}})
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO router_epochs(epoch_id,source_session_id,execution_session_id,owner_epoch,fence,generation,policy_revision,model_ref,state,last_request_bytes,created_at,lane_key) VALUES(?,?,?,?,99,1,1,'fixture/model','closed',0,1,'')")
    .run(legacyEpochId,'assistant','cluskit-router-legacy',f.owner.epoch)
   d.prepare("INSERT INTO assistant_route_batches(batch_id,attempt_id,request_key,session_id,route_ref,policy_revision,generation,manifest_json,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,1)")
    .run(legacyBatchId,'attempt-legacy','req-legacy-nested','assistant','fixture/model',1,1,doubleNested,'committed')
   d.prepare('INSERT INTO assistant_route_batch_inputs(batch_id,input_id,ordinal) VALUES(?,?,0)').run(legacyBatchId,legacyInput.inputId)
   d.prepare("INSERT INTO router_epoch_batches(epoch_id,batch_id,message_id,content,content_hash,state,created_at) VALUES(?,?,?,?,'legacy-hash','applied',1)")
    .run(legacyEpochId,legacyBatchId,'msg-legacy-nested',doubleNested)
   d.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at) VALUES('p-legacy','assistant',?,'msg-p-legacy','reply','ok',1)").run(legacyInput.inputId)
  })
  expect(routerContext!.needsHistoryBoundary(legacyEpochId,legacyInput.inputId)).toBe(true)
  const trusted=f.db.readTx(d=>d.prepare(`SELECT count(*) n FROM assistant_projection_outbox p WHERE p.projection_id='p-legacy' AND ${trustedProjectionSql}`).get())
  expect(Number(trusted?.n)).toBe(1)
 })

 it('4) single-step overflow with small prior history fails fast with router_tool_result_budget (no useless rotation replay)',async()=>{
  const h=await makeRouterHostFixture()
  try{
   const db=h.ctx.cluskitDb
   h.setHandler(async function*(o:any){
    const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
    const parsed=JSON.parse(user.content[0].text),payload=parsed.frozenBatch??parsed,input=payload.inputs[0]
    // Emit a massive text block? No — emit a huge tool call argument isn't needed; instead emit a huge single-step assistant/tool turn via a prompt section?
    // Inject a 190 KB section only after the turn starts to trigger router_rotation_needed on step 2 (not before batch).
    h.ctx.systemPrompt.section({name:'cluskit-test-single-step-overflow',order:99,text:'z'.repeat(195_000)})
    const raw=JSON.stringify({decisions:[{inputId:input.inputId,intents:[{kind:'reply',quote:input.content,reply:'ok'}]}]})
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id:'ov-1',name:'assistant_router_asset_fact',argumentsDelta:'{}'}
    yield {type:'block-end',index:0,block:{type:'tool-call',id:'ov-1',name:'assistant_router_asset_fact',arguments:'{}'}}
    yield {type:'usage',usage:{inputTokens:50,outputTokens:10}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
    void raw
   })
   h.admit('single-step-ov','查点东西')
   await h.host.admission.whenIdle()
   expect(h.sent).toHaveLength(1)
   const batch=db.readTx((d:any)=>d.prepare('SELECT state,error FROM assistant_route_batches ORDER BY rowid DESC LIMIT 1').get())
   expect(batch).toEqual({state:'committed',error:'router_tool_result_budget'})
   expect(rejectionText('router_tool_result_budget')).toContain('单步上下文上限')
   const status=h.host.admission.timeline('assistant')
   const msg=status.messageStates?.find((m:any)=>m.root)
   expect(msg?.reason).not.toBe('budget')
  }finally{await h.close()}
 })
})
