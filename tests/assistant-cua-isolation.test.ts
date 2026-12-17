import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {inject as uiInject} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='cua-isolation-fixture'

it('blocks child-scope and global tools, non-whitelisted prompt sections, and third-party runtime contexts from Router and Worker model requests',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-cua-isolation-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),llm=await load('@deepseek-ai/dsh-llm'),
  {createScope}=await load('@deepseek-ai/dsh-scope'),
  ctx=new Context()
 const sent:any[]=[]
 try{
  await ctx.plugin(llm.default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'CUA isolation fixture'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
  await ctx.plugin(Ops)
  ctx.cluskitDb.writeTx((tx:any)=>{
   tx.prepare("INSERT OR IGNORE INTO mcp_session_authority VALUES(1,'assistant')").run()
   seedPolicy(tx,{provider,model:'worker'},Date.now())
  })
  const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
  ctx.provide('rsiEval',{manifest})

  // Simulate both `@deepseek-ai/dsh-cua` child-scope injections AND future
  // global/child DSH prompt/context/tool plugins.
  const injectedMarkers=[
   'Injected CUA desktop automation instructions must never reach Router or Worker.',
   'Timeline planning instructions must never leak into Router or Worker.',
   'Future search engine prompt must never leak into Router or Worker.',
   'Future bloated runtime context must never reach Router or Worker: ' + 'z'.repeat(8000),
  ]
  ctx.systemPrompt.section({name:'timeline:planning',order:120,text:injectedMarkers[1]!})
  ctx.systemPrompt.section({name:'free-search:engines',order:500,text:injectedMarkers[2]!})
  ctx.systemPrompt.context({name:'future:bulky-runtime-context',order:400,text:injectedMarkers[3]!})
  const cuaProgram={
   get:()=>undefined,
   getAll:()=>[
    {name:'cua_run_code',description:'Control desktop',parameters:{type:'object',properties:{},additionalProperties:false},execute:async()=>[]},
    {name:'future_dsh_tool',description:'Future built-in tool',parameters:{type:'object',properties:{},additionalProperties:false},execute:async()=>[]},
   ],
  }
  const childScopes:any[]=[]
  ctx.on('agent/created',({agent}:any)=>{
   const scope=createScope(agent.ctx,agent)
   childScopes.push(scope)
   scope.ctx.tools.include(cuaProgram)
   scope.ctx.systemPrompt.section({name:'computer-use:dsh-cua',order:3000,text:injectedMarkers[0]!})
  })

  class Adapter extends llm.LlmAdapter {
   async listModels(p:string){return [await this.resolveModel(p,'worker')]}
   async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
   async *stream(o:any){
    sent.push(o)
    const isWorker=o.tools.some((t:any)=>t.name==='assistant_worker_report')
    if(!isWorker){
     const user=[...o.messages].reverse().find((m:any)=>m.role==='user'&&m.source?.kind==='user'&&m.content?.[0]?.text.includes('"inputs"'))
     const body=JSON.parse(user.content[0].text),first=(body.frozenBatch?.inputs??body.inputs)[0]
     if(first.content==='你现在可以干啥'){
      const reply='PUBLIC_REPLY\n我是你的个人运维助手，可以协助排查与委托受控运维任务。'
      yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:reply}
      yield {type:'block-end',index:0,block:{type:'text',text:reply}}
      yield {type:'usage',usage:{inputTokens:80,outputTokens:16}};yield {type:'finish',reason:{kind:'stop'}};return
     }
     const callId='router-call-'+sent.length
     const raw=JSON.stringify({decisions:[{inputId:first.inputId,intents:[{kind:'accept',quote:first.content,title:'诊断检查'}]}]})
     yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:callId,name:'assistant_router_propose',argumentsDelta:raw}
     yield {type:'block-end',index:0,block:{type:'tool-call',id:callId,name:'assistant_router_propose',arguments:raw}}
     yield {type:'usage',usage:{inputTokens:80,outputTokens:24}};yield {type:'finish',reason:{kind:'tool-calls'}};return
    }
    const toolMsgs=o.messages.filter((m:any)=>m.role==='tool')
    const callId='worker-call-'+sent.length
    const [toolName,raw]=toolMsgs.length===0
     ? ['assistant_worker_context','{}']
     : ['assistant_worker_report',JSON.stringify({requestKey:'report-1',kind:'ready',summary:'已完成隔离检查并形成结果报告'})]
    if(toolMsgs.length>=2){
     const done='已完成诊断报告并等待验收。'
     yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:done}
     yield {type:'block-end',index:0,block:{type:'text',text:done}}
     yield {type:'usage',usage:{inputTokens:90,outputTokens:12}};yield {type:'finish',reason:{kind:'stop'}};return
    }
    yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id:callId,name:toolName,argumentsDelta:raw}
    yield {type:'block-end',index:0,block:{type:'tool-call',id:callId,name:toolName,arguments:raw}}
    yield {type:'usage',usage:{inputTokens:90,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}
   }
  }
  ctx.llm.registerAdapter([provider],new Adapter())
  await ctx.agents.create({sessionId:'assistant'})
  for(const name of uiInject)if(!ctx.get(name))ctx.provide(name,{})
  let host!:ReturnType<typeof installOpsUiHost>
  await ctx.plugin({name:'cua-isolation-host-fixture',inject:uiInject,apply(inner:any){host=installOpsUiHost(inner)}})
  host.admission.admit({sessionId:'assistant',clientMessageId:'c1',content:'你现在可以干啥'})
  await host.admission.whenIdle()
  host.admission.admit({sessionId:'assistant',clientMessageId:'c2',content:'帮我创建一个只读诊断任务，等待进一步确认'})
  await host.admission.whenIdle()
  await host.workers.whenIdle()

  const routerReqs=sent.filter(r=>r.tools.some((t:any)=>t.name==='assistant_router_propose'))
  const workerReqs=sent.filter(r=>r.tools.some((t:any)=>t.name==='assistant_worker_report'))
  expect(routerReqs.length).toBeGreaterThanOrEqual(2)
  expect(workerReqs.length).toBeGreaterThanOrEqual(1)
  for(const req of sent){
   const names=req.tools.map((t:any)=>t.name)
   expect(names).not.toContain('cua_run_code')
   expect(names).not.toContain('future_dsh_tool')
   const serialized=JSON.stringify({system:req.system??'',messages:req.messages})
   for(const marker of injectedMarkers)expect(serialized).not.toContain(marker)
  }
  expect(ctx.cluskitDb.assistantInbox.timeline('assistant').map((i:any)=>i.content)).toContain('我是你的个人运维助手，可以协助排查与委托受控运维任务。')
  const tasks=ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT id,status FROM tasks').all())
  expect(tasks).toHaveLength(1)
  expect(tasks[0].status).toBe('waiting_user')
  const reports=ctx.cluskitDb.readTx((tx:any)=>tx.prepare('SELECT body_json FROM run_results').all()).map((r:any)=>JSON.parse(r.body_json))
  expect(reports).toMatchObject([{kind:'ready',summary:'已完成隔离检查并形成结果报告'}])
  for(const scope of childScopes.reverse())await scope.dispose()
 }finally{
  await ctx.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
},15_000)
