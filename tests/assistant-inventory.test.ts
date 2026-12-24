import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {inventoryInquiry} from '../packages/plugin-ops-ui/src/assistant-inventory.ts'
import {AssetIdentity,DiscoveryService,Lifecycle,inventoryNodeIn} from '../packages/plugin-cluster-ledger/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

const req=createRequire(import.meta.url),base=createRequire(createRequire(req.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='domains-fixture'
const text='查询连接「Alpha」节点 p2c5 的 DCU 硬件信息'
it('only considers an affirmative, single named node with a definite inventory question',()=>{
 expect(inventoryInquiry(text)).toEqual({connection:'Alpha',node:'p2c5'})
 for(const t of ['不要'+text,text+'并执行测试',text.replace('p2c5','p2c[0-9]'),text.replace('p2c5','192.0.2.8'),text.replace('「Alpha」','')])expect(inventoryInquiry(t)).toBeUndefined()
})
const query='只查 p4c5 的 DCU 型号和卡数，用连接 205，只读，不动配置'
it('requires an affirmative complete single read and a literal source, never a fragment or guessed follow-up',()=>{
 expect(inventoryInquiry(query)).toEqual({node:'p4c5',connection:'205'})
 expect(inventoryInquiry('请帮我看看 p4c5 的 DCU 型号、卡数，用连接「Alpha」，只读。')).toEqual({node:'p4c5',connection:'Alpha'})
 expect(inventoryInquiry('帮我看看 p4c5 的 DCU 型号、卡数，用 205，只读，不动配置。')).toEqual({node:'p4c5',connection:'205'})
 for(const t of ['只查 p4c5，用 205，不动配置。','先别'+query,'不要查'+query.slice(2),'如果空闲就'+query,'如果'+query+'就继续',
   '除了'+query+'还查 p4c4',query+'，还要看另一台',query+'，并重启',query+'，顺便说下是否空闲',query+'，不对，改查 p4c4',
   query.replace('p4c5','p4c5、p4c4'),query.replace('205','205，206'),query.replace('205','205 或 206'),query.replace('205','205，请重启'),
   query.replace('205','205，换成 206'),query.replace('型号和卡数','带外固件'),query.replace('只读','读写'),query.replace('205','205\n')])
  expect(inventoryInquiry(t),t).toBeUndefined()
})
it.each(['direct','direct-other','direct-revoked','natural','natural-revoked','natural-ambiguous','named-mismatch','ok','unreviewed','manual','revoked','mismatch','contradiction','partial','drop','unmanaged','drift'] as const)('DSH Router → Worker → ledger → reviewed bench_info: %s',async mode=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-domain-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 try{
  await ctx.plugin(llm.default)
  for(const x of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  for(const x of ['session-data-persisted','system-prompt'])await ctx.plugin((await load('@deepseek-ai/dsh-'+x)).default,{personaPrefix:'domains fixture'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
  await ctx.plugin(Ops)
  const db=ctx.cluskitDb,gateway=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gateway),log=join(home,'wire'),control=join(home,'version')
  ctx.provide('opsMcp',gateway)
  ctx.effect(()=>async()=>{reviewer.close();await gateway.close()})
  gateway.bindAssistant('assistant')
  db.writeTx((tx:any)=>seedPolicy(tx,{provider,model:'fixture'},Date.now()))
  const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
  ctx.provide('rsiEval',{manifest})
  const ip='192.0.2.8'
  const env={DSH_G3_CONTROL:control,DSH_G3_LOG:log,DSH_G3_PROVIDER:join(home,'provider.json')}
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v)
  writeFileSync(control,JSON.stringify({mode}))
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/dcu-inventory-stdio.mjs',import.meta.url))],env:Object.keys(env)}
  const conn=gateway.save({name:mode==='direct'||mode==='direct-revoked'?'205':'Alpha',config,previewDigest:gateway.preview(config).digest})
  const catalog=await gateway.syncTools(conn),digest=(name:string)=>catalog.tools!.find(t=>t.toolName===name)!.digest
  for(const toolName of ['discover','task_status','task_stream'])reviewer.review({...conn,toolName,digest:digest(toolName)},'assistant')
  const first={...conn,toolName:'bench_info',digest:digest('bench_info')}
  expect(first.digest).toBe('ffd39cd602d126b8d914b29165a69ba5fe49e36183feb42e57150cdaf6f03432')
  if(mode!=='unreviewed'){
   reviewer.review(first,'assistant')
   gateway.saveToolScope({...first,authorized:true,mode:mode==='manual'?'manual_debug_only':'read_only',ordinary:false})
  }
  const identity=new AssetIdentity(db),service=new DiscoveryService(db,gateway,identity)
  ctx.effect(()=>()=>service.close())
  const plan=service.savePlan({name:'Fixture',sourceKind:'inband_ssh',connectionId:conn.connectionId,scope:{targets:[ip]},
   cronExpr:'0 * * * *',timezone:'Asia/Shanghai',misfirePolicy:'catch_up_once',enabled:false,
   review:{revision:conn.revision,discoverDigest:digest('discover'),statusDigest:digest('task_status'),streamDigest:digest('task_stream')}})
  const batchId=service.scanNow({...plan,requestKey:'first'}).leaseId
  await service.drain()
  const {objectRef}=identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'admit'}).items[0]!
  if(!objectRef)throw Error('missing asset')
  if(mode!=='unmanaged'){
   const state=db.readTx((d:any)=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(objectRef)?.lifecycle_state)
   if(state!=='pending_debug')new Lifecycle(db).apply({objectRef,targetState:'pending_debug',reason:'Synthetic identity test',requestKey:'verified',expectedRevision:1,expectedGeneration:1})
   expect(state??'pending_debug').toBe('pending_debug')
   const found=db.readTx((d:any)=>inventoryNodeIn(d,db.actionAuthority,'p2c5',conn.connectionId,conn.revision,Date.now()))
   expect(found).toMatchObject({objectRef,address:ip})
  }
  if(mode==='natural-ambiguous')identity.manualRegister({requestKey:'another',asset:{kind:'node',displayName:'p2c5'}})
  const calls:string[]=[],tools:string[]=[],declarations:string[][]=[]
  class Adapter extends llm.LlmAdapter {
   async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
   async *stream(o:any){
    tools.push(...o.tools.map((t:any)=>t.name))
    const routing=o.tools.some((t:any)=>t.name==='assistant_router_propose')
    if(!routing)declarations.push(o.tools.map((t:any)=>t.name).sort())
    const name=routing?'assistant_router_propose':calls.length===1?'assistant_worker_context':'assistant_worker_report'
    let args:any
    if(routing){
     if(mode.startsWith('direct')){
      const wire=JSON.stringify(o.messages)
      expect(wire).toContain('只读查询单个指定节点的 DCU 型号和卡数')
      expect(wire).toContain('不复述后再要求确认')
      expect(wire).toContain('不能把不同消息拼成新委托')
     }
     const raw=JSON.parse(o.messages.findLast((m:any)=>m.role==='user'&&m.source?.kind==='user').content[0].text)
     const input=(raw.frozenBatch??raw).inputs[0]
     args={decisions:[{inputId:input.inputId,intents:[{kind:'accept',title:'能力域',quote:input.content}]}]}
    }else if(name==='assistant_worker_context'){args={}}else{
     if(mode==='revoked'||mode==='natural-revoked'||mode==='direct-revoked'){
      gateway.saveToolScope({...first,authorized:false,ordinary:false})
      gateway.saveToolScope({...first,authorized:true,mode:'read_only',ordinary:false})
     }
     if(mode==='drift')db.writeTx((tx:any)=>tx.prepare('UPDATE ops_assets SET revision=revision+1 WHERE object_ref=?').run(objectRef))
     args={requestKey:'request',kind:'request_dcu_inventory'}
    }
    calls.push(name)
    const id='call-'+calls.length,raw=JSON.stringify(args)
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:raw}
    yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:raw}}
    yield {type:'usage',usage:name==='assistant_worker_report'?{inputTokens:1386,outputTokens:116,cacheReadTokens:2816,totalTokens:4318}:{inputTokens:100,outputTokens:20}}
    yield {type:'finish',reason:{kind:'tool-calls'}}
   }
  }
  ctx.llm.registerAdapter([provider],new Adapter())
  await ctx.agents.create({sessionId:'assistant'})
  for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
  let host!:ReturnType<typeof installOpsUiHost>
  await ctx.plugin({name:'domains-host-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner)}})
  const content=mode.startsWith('direct')?query.replace('p4c5','p2c5'):mode.startsWith('natural')?'帮我看看 p2c5 有几张卡、啥型号':mode==='named-mismatch'?'看看连接「另一个来源」节点 p2c5 有几张卡':text
  const input={sessionId:'assistant',clientMessageId:'query',content}
  host.admission.admit(input)
  await host.admission.whenIdle()
  await host.workers.whenIdle()
  host.admission.admit(input)
  await host.admission.whenIdle()
  await host.workers.whenIdle()
  const rows=db.readTx((tx:any)=>tx.prepare("SELECT body_json FROM run_results").all())
  const report=rows[0]&&JSON.parse(rows[0].body_json)
  expect(calls,JSON.stringify(rows)).toEqual(['assistant_router_propose','assistant_worker_context','assistant_worker_report'])
  expect(declarations).toEqual(Array.from({length:2},()=>['assistant_worker_context','assistant_worker_report']))
  const trace=db.readTx((tx:any)=>tx.prepare("SELECT reason FROM rsi_context_selections WHERE task_id IS NOT NULL").all())
  expect(trace).toEqual([{reason:'blocked'},{reason:'blocked'}])
  const charges=db.readTx((tx:any)=>tx.prepare("SELECT state FROM run_model_charges").all())
  expect(charges).toEqual([{state:'known'},{state:'known'}])
  expect(tools.every(n=>n.startsWith('assistant_'))).toBe(true)
  const wire=existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s)):[]
  const reads=wire.filter(v=>v.name==='bench_info')
  if(mode.startsWith('direct')){
   expect(db.readTx((d:any)=>d.prepare("SELECT count(*) n FROM run_questions").get().n)).toBe(0)
   expect(db.readTx((d:any)=>d.prepare("SELECT count(*) n FROM ops_operations").get().n)).toBe(0)
   expect(db.readTx((d:any)=>d.prepare("SELECT DISTINCT tool_name FROM mcp_connection_calls").all())).toEqual(mode==='direct'?[{tool_name:'bench_info'}]:[])
  }
  if(['direct','natural','ok','unreviewed','unmanaged','drift','mismatch','contradiction','partial','drop'].includes(mode)){
   expect(reads,JSON.stringify(report)).toEqual([{name:'bench_info',args:{nodes:ip,protocol:'ssh',device:'dcu',sync:true}}])
   const receipt=db.readTx((tx:any)=>tx.prepare("SELECT * FROM mcp_connection_calls WHERE tool_name='bench_info'").get())
   expect(receipt.archive_rel_path).toBeTruthy()
   expect(report.evidenceRefs).toEqual(['mcp_call:'+receipt.call_id])
   if(mode==='ok'||mode==='natural'||mode==='direct'||mode==='unreviewed'||mode==='unmanaged'||mode==='drift'){
    expect(report.kind).toBe('ready')
    expect(report.summary).toContain('p2c5：DCU 型号 BW1300_LC，共 4 张')
   }else{
    expect(report.kind).toBe('blocked')
    expect(report.summary).not.toMatch(/BW1300_LC|共 4 张/u)
    expect(report.summary).toContain('不会自动重发')
    if(mode==='partial'){
     expect(receipt).toMatchObject({status:'ok',outcome_unknown:0})
     expect(report.summary).toContain('只收到部分 DCU 查询结果')
     expect(report.summary).not.toContain('是否执行尚不确定')
    }else if(mode==='drop'){
     expect(receipt).toMatchObject({status:'timeout',outcome_unknown:1})
     expect(report.summary).toContain('未收到 DCU 查询的完整响应，远端是否执行尚不确定')
     expect(report.summary).not.toContain('只收到部分')
    }else expect(report.summary).toContain('未取得可核验的单节点 DCU 硬件回执')
   }
  }else{
   expect(reads).toEqual([])
   expect(report.kind).toBe('blocked')
  }
 }finally{
  vi.unstubAllEnvs()
  await ctx.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})
