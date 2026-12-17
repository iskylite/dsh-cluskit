import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {domainInquiry} from '../packages/plugin-ops-ui/src/assistant-domains.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

const req=createRequire(import.meta.url),base=createRequire(createRequire(req.resolve('@deepseek-ai/dsh/package.json')).resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='domains-fixture'
it('requires an entire explicit read, not a negation, example, arbitrary arguments, or compound instruction',()=>{
 for(const text of ['不要查询 Cluskit 能力域','示例：查询 Cluskit 能力域','查询 Cluskit 能力域再执行任务','调用 clus_domains({"tool":"other"})','查询连接「A」的节点列表'])expect(domainInquiry(text)).toBeUndefined()
 expect(domainInquiry('请帮我查询连接「集群 A」的 Cluskit MCP 能力域。')).toEqual({name:'集群 A'})
})

it.each(['delegated','misclassified','structured','full','ok','confirmed','manual','ambiguous','named','revoked','identity','mismatch','invalid','legacy','unreviewed'] as const)('routes owner input through DSH Router + Worker to the single metadata read: %s',async mode=>{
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
  writeFileSync(control,'v1')
  async function connect(name:string){
   const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-domains-stdio.mjs',import.meta.url)),control,log,name,mode],env:[]}
   const c=gateway.save({name,config,previewDigest:gateway.preview(config).digest})
   await gateway.syncTools(c)
   if(mode==='full'){
    const hidden=gateway.list().find(t=>t.connectionId===c.connectionId)!.tools.find(t=>t.toolName==='skill_get')!
    gateway.saveToolScope({...c,toolName:hidden.toolName,digest:hidden.digest,authorized:false,ordinary:false})
   }
   const ref={...c,toolName:mode==='full'?'skill_list':'clus_domains',digest:gateway.list().find(t=>t.connectionId===c.connectionId)!.tools.find(t=>t.toolName===(mode==='full'?'skill_list':'clus_domains'))!.digest}
   if(mode==='unreviewed')return ref
   reviewer.review(ref,'assistant')
   gateway.saveToolScope({...ref,authorized:true,mode:mode==='confirmed'?'confirmed':mode==='manual'?'manual_debug_only':'read_only',ordinary:false})
   return ref
  }
  const first=await connect('Alpha')
  if(mode==='ambiguous'||mode==='named')await connect('Beta')
  if(mode==='identity')writeFileSync(control,'v2')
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
     const raw=JSON.parse(o.messages.findLast((m:any)=>m.role==='user'&&m.source?.kind==='user').content[0].text)
     const input=(raw.frozenBatch??raw).inputs[0]
     const business={domain:'platform',intent:'investigate',workMode:'investigation'}
     args={decisions:[{inputId:input.inputId,intents:[mode==='delegated'?{kind:'query',quote:input.content,querySnapshotId:'historical-task'}:mode==='misclassified'?{kind:'chat',quote:input.content}:{kind:'accept',title:'能力域',quote:input.content,...mode==='structured'?{business}:{}}]}]}
    }else if(name==='assistant_worker_context'){args={}}else{
     if(mode==='revoked'){
      gateway.saveToolScope({...first,authorized:false,ordinary:false})
      gateway.saveToolScope({...first,authorized:true,mode:'read_only',ordinary:false})
     }
     args={requestKey:'request',kind:'request_domains'}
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
  const input={sessionId:'assistant',clientMessageId:'query',content:mode==='delegated'?'那你派发个智能体去看下目前接入的MCP是啥？':mode==='misclassified'?'委托 worker 调查 MCP 连接情况':mode==='structured'?'帮我梳理平台当前可用的服务':mode==='named'?'查询连接「Alpha」的 Cluskit 能力域':'请查询 Cluskit MCP 能力域。'}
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
  if(mode==='confirmed')expect(db.readTx((tx:any)=>tx.prepare('SELECT send_with_confirmation FROM mcp_connection_calls').all())).toEqual([{send_with_confirmation:0}])
  const sync=db.readTx((tx:any)=>tx.prepare('SELECT history_card_id,conclusion FROM config_intake_dual_sync').all())
  if(mode==='delegated'||mode==='misclassified'||mode==='structured'){
   expect(wire).toEqual([])
   expect(report.kind).toBe('ready')
   expect(report.summary).toContain('本地授权目录')
   const business={domain:'platform',intent:'investigate',workMode:'investigation'}
   db.readTx((tx:any)=>{
    expect(tx.prepare('SELECT count(*) n FROM assistant_chat_jobs').get().n).toBe(0)
    expect(JSON.parse(tx.prepare('SELECT contract_json FROM task_revisions').get().contract_json).business).toEqual(business)
    expect(JSON.parse(tx.prepare('SELECT content FROM run_deliveries').get().content).business).toEqual(business)
   })
  }else if(mode==='full'){
   expect(wire).toEqual([])
   expect(report.kind).toBe('ready')
   expect(report.summary).toContain('技能：工具 1 个（只读 1 个）')
  }else if(mode==='ok'||mode==='named'||mode==='legacy'||mode==='unreviewed'){
   const applied=db.readTx((tx:any)=>tx.prepare('SELECT r.task_id,x.result_id FROM run_results x JOIN run_assignments a USING(assignment_id) JOIN task_runs r USING(run_id) WHERE x.applied_at IS NOT NULL').get())
   expect(sync).toEqual([{history_card_id:'worker:'+applied.task_id+':'+applied.result_id,conclusion:report.summary}])
   expect(wire,JSON.stringify(report)).toEqual([{name:'clus_domains',arguments:{}}])
   const receipt=db.readTx((tx:any)=>tx.prepare("SELECT * FROM mcp_connection_calls WHERE status='ok'").get())
   expect(receipt.connection_id).toBe(first.connectionId)
   expect(receipt.archive_rel_path).toBeTruthy()
   expect(report).toMatchObject({kind:'ready',evidenceRefs:['mcp_call:'+receipt.call_id]})
   expect(report.summary).toContain('clusops：可用，未启用，工具 5 个（只读 2 个）')
   expect(report.summary).not.toContain('untrusted-instruction')
   expect(db.readTx((tx:any)=>tx.prepare("SELECT 1 FROM assistant_projection_outbox WHERE content LIKE '%clusops%'").get())).toBeTruthy()
  }else{
   if(mode==='mismatch'||mode==='invalid'){
    expect(wire).toEqual([{name:'clus_domains',arguments:{}}])
    expect(report.evidenceRefs?.[0]).toMatch(/^mcp_call:/u)
   }else expect(wire).toEqual([])
   expect(report.kind).toBe('blocked')
   expect(sync).toEqual([])
   if(mode==='ambiguous')expect(report.summary).toContain('多个连接')
  }
 }finally{
  await ctx.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})
