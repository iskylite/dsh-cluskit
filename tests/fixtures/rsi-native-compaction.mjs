import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import PrivateCompaction,{requestNativeCompaction,takePrivateSummaryPermit,withPrivateCompactionStep} from '../../packages/plugin-rsi-eval/dist/native-compaction.js'
const [home]=process.argv.slice(2)
assert.ok(home&&home===process.env.DSH_HOME)
const req=createRequire(import.meta.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name,r=base)=>import(pathToFileURL(r.resolve(name)).href)
const {Context}=await load('@deepseek-ai/cordis',req)
const {buildSessionHeader}=await load('@deepseek-ai/dsh-session'),llm=await load('@deepseek-ai/dsh-llm')
const ctx=new Context(),sent=[],signal=new AbortController().signal
const selected={provider:'fixture-local',model:'selected',signal,assertCurrent:()=>{}}
let close
try {
 await ctx.plugin(llm.default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-token-meter')).default)
 await ctx.plugin(PrivateCompaction,{auto:false,summarizationProvider:'external-test-denied',summarizationModel:'private-data-must-not-go-here'})
 const data=await ctx.sessionData.create(buildSessionHeader('private-long'),{})
 const session=ctx.sessions.prepare(data,{mode:'create'});await data.flush();const leave=ctx.sessions.enter(session)
 close=async()=>{await data.close();leave()};ctx.sessions.announce(session)
 const agent={session,id:session.id,options:selected}
 const permits=[],blocked=[];let bypassFence=false,abortSummary=false
 function reject(o){
  assert.equal(takePrivateSummaryPermit(o),null)
  blocked.push(o.purpose)
 }
 ctx.on('llm/stream',(o,next)=>{
  if(bypassFence)return next()
  if(abortSummary){const permit=takePrivateSummaryPermit(o);assert.ok(permit);permit.abort('local summary cancelled');permit.assertCurrent()}
  for(const v of [{...o},{...o,provider:'external-test-denied'},{...o,model:'other'},{...o,sessionId:'former-session'},{...o,purpose:'session-title'}])reject(v)
  const permit=takePrivateSummaryPermit(o);assert.ok(permit)
  assert.equal(permit.agent,agent);assert.equal(permit.provider,selected.provider);assert.equal(permit.model,selected.model)
  assert.notEqual(o.signal,signal);assert.equal(permit.turnSignal,signal);assert.equal(permit.signal,o.signal);assert.equal(takePrivateSummaryPermit(o),null)
  permits.push(permit);return next()
 })
 class Adapter extends llm.LlmAdapter {
  async resolveModel(provider,id){return {provider,id,name:id,context:{contextWindow:960000},defaultMaxTokens:128}}
  async *stream(o){
   assert.equal(o.provider,selected.provider);assert.equal(o.model,selected.model)
   sent.push({provider:o.provider,model:o.model,purpose:o.purpose})
   yield {type:'text-delta',index:0,text:'verified checkpoint'}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter([selected.provider,'external-test-denied'],new Adapter())
 // Announce the test agent to the real preset engine (manual requests must not
 // guess at a global service). Data itself is a real append-only Session.
 await ctx.compaction.compactIfNeeded(agent,'pressure',signal)
 for(let turn=1;turn<=3;turn++){
  session.append('turn/start',{turn})
  session.append('user/message',llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'只发送到本地夹具。'.repeat(1000)}]}),{surfaceOp:'append'})
  session.append('step/start',{turn,step:1})
  if(turn===1)session.append('request/header',{header:{config:{provider:selected.provider,model:selected.model}},reason:'initial'})
  session.append('assistant/message',{turn,step:1,stream:[],message:llm.createMessage({role:'assistant',source:{kind:'model',provider:selected.provider,model:selected.model},content:[{type:'text',text:'response '.repeat(100)}]})},{surfaceOp:'append'})
  session.append('step/end',{turn,step:1});session.append('turn/end',{turn,reason:{kind:'completed'}})
 }
 session.append('turn/start',{turn:4})
 const old=[...session.surface.nodes]
 const initial=ctx.tokenMeter.measure(session).totalTokens
 assert.ok(initial<960000*.8)
 await withPrivateCompactionStep(agent,selected,async()=>{
  assert.equal(await requestNativeCompaction(agent,signal,{bytes:7999,byteCeiling:10000}),null)
  bypassFence=true
  await assert.rejects(()=>requestNativeCompaction(agent,signal,{bytes:8000,byteCeiling:10000}),/private_summary_fence_missing/)
  assert.equal(sent.length,0)
  bypassFence=false;abortSummary=true
  await assert.rejects(()=>requestNativeCompaction(agent,signal,{bytes:8000,byteCeiling:10000}),/local summary cancelled/)
  assert.equal(sent.length,0);assert.equal(signal.aborted,false);abortSummary=false
  const result=await requestNativeCompaction(agent,signal,{bytes:8000,byteCeiling:10000})
  assert.ok(result?.shadowedSeqs.length);assert.ok(result.endSeq>result.summarySeq)
  assert.equal((await session.readEvents()).filter(e=>e.type==='compaction/summary').length,1)
  assert.equal(session.surface.nodes.includes(old.at(-1)),true)
 })
 assert.equal(sent.length,1);assert.equal(permits.length,1);assert.equal(blocked.length,5)
 assert.throws(()=>permits[0].assertCurrent(),/blocked/)
 await assert.rejects(()=>requestNativeCompaction(agent,signal,{bytes:8000,byteCeiling:10000}),/blocked/)
 await assert.rejects(()=>withPrivateCompactionStep(agent,{...selected,assertCurrent:()=>{throw Error('authority revoked')}},async()=>{}),/revoked/)
 console.log('native-compaction: '+JSON.stringify({pin:req('./package.json').version,sent,blocked:blocked.length,archived:(await session.readEvents()).filter(e=>e.type==='compaction/summary').length}))
}finally{await close?.();await ctx.fiber.dispose()}
