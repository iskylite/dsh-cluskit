import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import * as OpsStore from '../../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../../packages/plugin-rsi-eval/dist/context-manifest.js'

const [scenario,home]=process.argv.slice(2)
if(!['large','retry','blocked'].includes(scenario)||!home||process.env.DSH_HOME!==home)throw Error('Use an isolated fixture home')
const dsh=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name,req=base)=>import(pathToFileURL(req.resolve(name)).href)
import {readFileSync} from 'node:fs'
const expectedPin=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).dependencies['@deepseek-ai/dsh']
const pin=dsh('./package.json').version
if(pin!==expectedPin)throw Error(`Unexpected host version ${pin} (expected ${expectedPin})`)
const {Context}=await load('@deepseek-ai/cordis',dsh),llm=await load('@deepseek-ai/dsh-llm')
const ctx=new Context(),provider='reclaim-loopback',model='isolated',id='reclaim-private',tool='bulk_result'
const sourceSecret='RAW-ONLY-TAIL'
const raw=(scenario==='large'?'磁盘链路正常；采集报告第九行。'.repeat(24_000):'a'.repeat(10_500))+sourceSecret
const window=scenario==='large'?960_000:11_000,reserve=500
const toolDescription=scenario==='large'?'Return a local synthetic report':scenario==='retry'?'A'.repeat(12_000):'A'.repeat(50_000)
const read=(sql)=>ctx.cluskitDb.readTx(tx=>tx.prepare(sql).all())
const calls=[]
let handle,toolRuns=0
class LocalAdapter extends llm.LlmAdapter {
 async resolveModel(provider,model){
  return {provider,id:model,name:model,context:{contextWindow:window},defaultMaxTokens:reserve}
 }
 async *stream(o){
  const toolResults=o.messages.filter(m=>m.role==='tool').map(m=>({id:m.id,callId:m.toolCallId,content:m.content.map(b=>
   b.type==='text'&&b.text.includes(sourceSecret)?{type:'text',containsRaw:true}:b)}))
  const toolCalls=o.messages.filter(m=>m.role==='assistant').flatMap(m=>m.content.filter(b=>b.type==='tool-call').map(b=>b.id))
  calls.push({provider:o.provider,model:o.model,maxTokens:o.maxTokens,toolResults,toolCalls,
   privateParts:o.messages.flatMap(m=>m.role==='user'&&m.source?.kind==='runtime-context'?(m.source.sections??[]):[]).filter(s=>s.name==='cluskit-ops-context').length,
   states:read('SELECT state FROM rsi_wire_attempts ORDER BY rowid').map(r=>r.state)})
  if(calls.length===1){
   if(scenario==='blocked')throw Error('Remote stream for blocked envelope unexpectedly reached local provider')
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'tool-call-delta',index:0,id:'fixture-bulk-call',name:tool,argumentsDelta:'{}'}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'fixture-bulk-call',name:tool,arguments:'{}'}}
   yield {type:'usage',usage:{inputTokens:scenario==='large'?103_000:3000,outputTokens:5}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
   return
  }
  if(calls.length!==2)throw Error('Fixture unexpected duplicate provider stream')
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text:'已继续完成'}
  yield {type:'block-end',index:0,block:{type:'text',text:'已继续完成'}}
  yield {type:'usage',usage:{inputTokens:35,outputTokens:4}}
  yield {type:'finish',reason:{kind:'stop'}}
 }
}
try{
 await ctx.plugin(llm.default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Real pinned AgentLoop offline reclaim test'})
 await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(OpsStore)
 ctx.llm.registerAdapter([provider],new LocalAdapter())
 installManifest(ctx,join(home,'workspace','materials'),{fixtureRoutes:[provider]})
 ctx.tools.register({name:tool,description:toolDescription,parameters:{type:'object',properties:{}},
  async execute(){toolRuns++;return {raw}},
  output:{schema:{type:'object',properties:{raw:{type:'string'}},required:['raw']},render(_args,v){return [{type:'text',text:v.raw}]}}
 })
 ctx.cluskitDb.writeTx(tx=>{
  tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(id)
  tx.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,worker_model_ref,is_active_assistant,updated_at) VALUES('reclaim','Reclaim fixture policy','single_model',?,1,?)").run(provider+'/'+model,Date.now())
 })
 handle=await ctx.agents.create({sessionId:id,agentOptions:{provider,model,maxTokens:reserve}})
 handle.agent.followup(llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'运行离线诊断'}]}))
 await handle.agent.whenIdle()
 const events=await handle.agent.session.readEvents()
 const originals=events.filter(e=>e.type==='tool/result'&&e.surfaceOp==='append')
 const rewrites=events.filter(e=>e.type==='tool/result'&&e.surfaceOp!=='append').map(e=>({op:e.surfaceOp,sourceEventSeqs:e.sourceEventSeqs,id:e.data.message.id}))
 const stored=originals.map(e=>({seq:e.seq,id:e.data.message.id,callId:e.data.message.toolCallId,bytes:Buffer.byteLength(e.data.message.content[0]?.text??''),exact:e.data.message.content[0]?.text===raw}))
 const attempts=read(`SELECT s.turn,s.step,w.ordinal,w.state,w.reason,w.manifest_id,w.bytes,w.estimated_tokens,w.output_reservation,w.context_window
  FROM rsi_wire_attempts w JOIN rsi_context_selections s ON s.selection_id=w.selection_id ORDER BY s.rowid,w.ordinal`)
 const pressures=events.filter(e=>e.type==='plugin:cluskit/context-pressure'&&e.ignorable===true).map(e=>e.data.pressure)
 const reportedTokens=events.filter(e=>e.type==='assistant/message').map(e=>e.data.usage?.inputTokens)
 const endings=events.filter(e=>e.type==='turn/end').map(e=>e.data.reason)
 process.stdout.write('reclaim-host: '+JSON.stringify({pin,scenario,window,reserve,calls,toolRuns,stored,rewrites,attempts,pressures,endings,reportedTokens})+'\n')
}finally{
 await handle?.dispose()
 await ctx.fiber.dispose()
}
