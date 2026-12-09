import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import * as OpsStore from '../../packages/plugin-ops-store/dist/index.js'
import {installManifest} from '../../packages/plugin-rsi-eval/dist/context-manifest.js'
import PrivateCompaction from '../../packages/plugin-rsi-eval/dist/native-compaction.js'
const [home]=process.argv.slice(2)
assert.ok(home&&home===process.env.DSH_HOME)
const req=createRequire(import.meta.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name,r=base)=>import(pathToFileURL(r.resolve(name)).href)
const {Context}=await load('@deepseek-ai/cordis',req),llm=await load('@deepseek-ai/dsh-llm')
const provider='native-fence-fixture',model='selected',sessionId='private-native-e2e',sent=[]
const ctx=new Context();let handle
try{
 await ctx.plugin(llm.default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Offline private-context gate'})
 await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(OpsStore)
 await ctx.plugin(PrivateCompaction,{thresholdRatio:.01,headroomTokens:0,retainTokens:0,maxTokens:128,summarizationProvider:'forbidden',summarizationModel:'do-not-send'})
 installManifest(ctx,join(home,'workspace','materials'),{fixtureRoutes:[provider]})
 ctx.cluskitDb.writeTx(db=>{
  db.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sessionId)
  db.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,worker_model_ref,is_active_assistant,updated_at) VALUES('native','offline','single_model',?,1,1)").run(provider+'/'+model)
 })
 class Adapter extends llm.LlmAdapter {
  async resolveModel(provider,id){return {provider,id,name:id,context:{contextWindow:96000},defaultMaxTokens:128}}
  async *stream(o){
   sent.push({provider:o.provider,model:o.model,purpose:o.purpose??'agent',hasHistory:o.messages.some(m=>m.content.some(b=>b.type==='text'&&b.text.includes('private-fixture-marker')))})
   if(sent.length===1){
    const t={type:'tool-call',id:'fixture-tool-call-1',name:'read_fixture',arguments:'{}'}
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id:t.id,name:t.name,argumentsDelta:t.arguments}
    yield {type:'block-end',index:0,block:t};yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   yield {type:'text-delta',index:0,text:o.purpose==='compaction'?'历史已归纳。':'完成。'}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter([provider,'forbidden'],new Adapter())
 ctx.tools.register({name:'read_fixture',description:'offline local tool',parameters:{type:'object',properties:{}},async execute(){return {text:'matched local evidence'}},output:{schema:{type:'object',properties:{text:{type:'string'}},required:['text']},render(_args,value){return [{type:'text',text:value.text}]}}})
 handle=await ctx.agents.create({sessionId,agentOptions:{provider,model,maxTokens:128}})
 const agent=handle.agent
 const forged={provider,model,sessionId,purpose:'compaction',signal:new AbortController().signal,messages:[{role:'user',content:[{type:'text',text:'must not send raw private marker'}]}]}
 async function noSend(o){
  const n=sent.length;await assert.rejects(async()=>{for await(const _ of ctx.llm.stream(o)){ }},/private_session_auxiliary_request_blocked/)
  assert.equal(sent.length,n)
 }
 await noSend(forged);await noSend({...forged,purpose:'session-title'})
 agent.followup(llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'private-fixture-marker '.repeat(800)}]}))
 await agent.whenIdle()
 const events=await agent.session.readEvents(),end=events.filter(e=>e.type==='turn/end').at(-1)
 const compact=events.filter(e=>e.type==='compaction/summary')
 assert.equal(end?.data.reason.kind,'completed',JSON.stringify(end?.data??null))
 assert.equal(compact.length,1,JSON.stringify({events:events.filter(e=>e.type.startsWith('compaction/')).map(e=>e.type==='compaction/end'?[e.type,e.data.reason]:e.type),sent}))
 assert.equal(sent.length,3,JSON.stringify(sent))
 assert.equal(sent[1].purpose,'compaction')
 assert.equal(sent[1].hasHistory,true)
 assert.ok(sent.every(o=>o.provider===provider&&o.model===model))
 assert.equal(sent.at(-1).hasHistory,false)
 const attempts=ctx.cluskitDb.readTx(db=>db.prepare('SELECT state FROM rsi_wire_attempts ORDER BY rowid').all().map(r=>r.state))
 assert.deepEqual(attempts,['complete','complete'])
 await noSend({...forged,provider:'forbidden'})
 console.log('native-fence: '+JSON.stringify({route:provider+'/'+model,sends:sent.length,summaries:compact.length,attempts,forgedBlocked:3}))
}finally{await handle?.dispose();await ctx.fiber.dispose()}
