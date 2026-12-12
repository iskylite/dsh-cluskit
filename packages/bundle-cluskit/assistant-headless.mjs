#!/usr/bin/env node
/**
 * Isolated DSH host acceptance proof, NOT the assistant task scheduler.
 * Only an explicit local `run` command starts cognition. No old Task, Inbox,
 * Operation, MCP connection, discovery loop, or external device is executed.
 * The offline adapter is a protocol fixture; its output is never production evidence.
 */
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {isAbsolute,join,resolve} from 'node:path'
import {mkdirSync,readFileSync,realpathSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import {openRuntimeStore} from '@cluskit/plugin-ops-store'

const require=createRequire(import.meta.url)
const web=createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
const base=createRequire(web.resolve('@deepseek-ai/dsh-base/package.json'))
const load=name=>import(pathToFileURL(base.resolve(name)).href)
const toolName='assistant_proof_health'
const provider='cluskit-headless-proof',model='offline-v1'
function homePath(home){
 if(!isAbsolute(home)||process.env.DSH_HOME!==home)throw Error('headless_proof_requires_exact_absolute_DSH_HOME')
 mkdirSync(home,{recursive:true,mode:0o700})
 return realpathSync(home)
}
function safeError(e){return e instanceof Error&&/^[a-zA-Z0-9_ -]{1,120}$/u.test(e.message)?e.message:e?.name??'headless_proof_failed'}
async function core(home){
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context()
 try{
  const llm=await load('@deepseek-ai/dsh-llm')
  await ctx.plugin(llm.default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Isolated headless acceptance proof. Read-only local health tool only.'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  return {ctx,llm}
 }catch(e){await ctx.fiber.dispose();throw e}
}

/** Real DSH Agent/Session lifecycle, with an explicitly labelled offline adapter. */
export async function createHeadlessProof({home,sessionId='session-headless-proof',resume=false,hold=false,emit=()=>{}}){
 home=homePath(home)
 if(!/^session-headless-proof[a-zA-Z0-9_-]{0,120}$/u.test(sessionId))throw Error('invalid_headless_proof_session')
 const runtime=openRuntimeStore(home,'daemon',()=>{})
 let ctx,handle,closing=false,closed=false,active=false,requests=0,toolCalls=0,closePromise
 try{
  const mounted=await core(home);ctx=mounted.ctx
  const llm=mounted.llm,generation=runtime.db.getRuntimeState().recovery_generation
  const check=()=>{
   if(closing||closed||runtime.db.getRuntimeState().recovery_quarantine!==0||runtime.db.getRuntimeState().recovery_generation!==generation)
    throw Error('headless_proof_authority_changed')
  }
  class OfflineAdapter extends llm.LlmAdapter {
   async resolveModel(p,id){return {provider:p,id,name:'Offline headless protocol proof',context:{contextWindow:32768},defaultMaxTokens:256}}
   async *stream(options){
    check();requests++
    if(options.tools?.map(t=>t.name).join(',')!==toolName)throw Error('headless_proof_tool_scope_changed')
    emit({type:'model-entered',ordinal:requests,sessionId,tools:options.tools.map(t=>t.name),offline:true})
    if(hold){
     await new Promise(done=>{if(options.signal.aborted)done();else options.signal.addEventListener('abort',done,{once:true})})
     options.signal.throwIfAborted()
    }
    const userAt=options.messages.findLastIndex(m=>m.role==='user'),toolAt=options.messages.findLastIndex(m=>m.role==='tool')
    if(toolAt<userAt){
     const id='proof-'+randomUUID()
     yield {type:'block-start',index:0,blockType:'tool-call'}
     yield {type:'tool-call-delta',index:0,id,name:toolName,argumentsDelta:'{}'}
     yield {type:'block-end',index:0,block:{type:'tool-call',id,name:toolName,arguments:'{}'}}
     yield {type:'finish',reason:{kind:'tool-calls'}}
    }else{
     const text='Offline headless host proof completed; local health receipt observed.'
     yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text}
     yield {type:'block-end',index:0,block:{type:'text',text}}
     yield {type:'usage',usage:{inputTokens:32,outputTokens:16}}
     yield {type:'finish',reason:{kind:'stop'}}
    }
   }
  }
  ctx.llm.registerAdapter([provider],new OfflineAdapter())
  ctx.tools.register({name:toolName,description:'Read local runtime generation and task count for host acceptance only.',parameters:{type:'object',properties:{},additionalProperties:false},
   execute(){
    check();toolCalls++
    const result=runtime.db.readTx(tx=>({generation:Number(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get().recovery_generation),tasks:Number(tx.prepare('SELECT count(*) n FROM tasks').get().n)}))
    emit({type:'tool-observed',sessionId,...result})
    return result
   },output:{schema:{type:'object',properties:{generation:{type:'integer'},tasks:{type:'integer'}},required:['generation','tasks'],additionalProperties:false},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]}})
  const setup=(agentCtx,agent)=>{
   agentCtx.tools.restrict({allow:[toolName]})
   agentCtx.tools.guard(exec=>{check();if(agent.id!==sessionId||exec.agent!==agent)throw Error('headless_proof_tool_identity_changed')})
   agentCtx.on('agent/pre-step',async(frame,next)=>{check();return frame.agent===agent&&frame.step<=3?next():{kind:'reject'}})
   agentCtx.systemPrompt.section({name:'cluskit-headless-proof',order:10,text:'This session is an offline lifecycle acceptance proof. Use only assistant_proof_health. Do not perform operational tasks.'})
   agentCtx.effect(()=>()=>emit({type:'scope-disposed',sessionId}))
   return {commit(){check();emit({type:'setup-committed',sessionId,generation:Number(generation)})}}
  }
  const options={agentOptions:{provider,model,maxTokens:256},setup}
  handle=resume?await ctx.agents.resume({resumeSessionId:sessionId,...options}):await ctx.agents.create({sessionId,...options})
  const state=async()=>({sessionId,requests,toolCalls,active,events:(await handle.agent.session.readEvents()).map(e=>({type:e.type,seq:e.seq,...e.type==='turn/end'?{reason:e.data.reason.kind}:{}}))})
  async function run(){
   check();if(active)throw Error('headless_proof_busy')
   active=true
   const timeout=setTimeout(()=>handle.agent.cancel({kind:'user'},{keepInbox:true}),30_000);timeout.unref()
   try{
    handle.agent.followup(llm.createUserMessage({content:[{type:'text',text:'Run the isolated read-only local health lifecycle proof.'}],source:{kind:'user'}}))
    await handle.agent.whenIdle()
    await ctx.sessions.flush(handle.agent.session)
    return await state()
   }finally{clearTimeout(timeout);active=false}
  }
  function close(){
   if(closePromise)return closePromise
   closing=true
   closePromise=(async()=>{
    try{
     let final
     try{
      handle.agent.cancel({kind:'user'},{keepInbox:true})
      await handle.agent.whenIdle()
      await ctx.sessions.flush(handle.agent.session)
      final=await state()
     }finally{try{await handle.dispose()}finally{await ctx.fiber.dispose()}}
     emit({type:'closed',sessionId,requests,toolCalls,events:final.events,writerReleased:true})
    }finally{closed=true;runtime.close()}
   })()
   return closePromise
  }
  emit({type:'ready',role:'headless-proof',offline:true,sessionId,resume,pid:process.pid,pin:JSON.parse(readFileSync(base.resolve('@deepseek-ai/dsh-agent/package.json'),'utf8')).version})
  return {run,state,close}
 }catch(e){try{await handle?.dispose();await ctx?.fiber.dispose()}finally{runtime.close()}throw e}
}

/** A separate UI-role process may read the same home, but cannot steal a Session writer. */
export async function createHeadlessReadPeer({home,sessionId}){
 home=homePath(home)
 const runtime=openRuntimeStore(home,'ui',()=>{}),{Context}=await load('@deepseek-ai/cordis'),ctx=new Context()
 let reader
 try{
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  reader=await ctx.sessionPersistence.open(sessionId,'read')
  return {events:async()=>(await reader.read()).events.map(e=>e.type),async tryWriter(){
   try{const writer=await ctx.sessionPersistence.open(sessionId,'write');await writer.close();return {acquired:true}}
   catch(error){return {acquired:false,error:error.name}}
  },async close(){try{await reader.close();await ctx.fiber.dispose()}finally{runtime.close()}}}
 }catch(e){try{await reader?.close();await ctx.fiber.dispose()}finally{runtime.close()}throw e}
}

if(import.meta.main){
 const args=process.argv.slice(2),arg=name=>{const at=args.indexOf(name);return at<0?undefined:args[at+1]},home=arg('--home'),sessionId=arg('--session-id')??'session-headless-proof'
 if(!home||!isAbsolute(home)||arg('--proof')!=='offline'){
  console.error('Acceptance proof only. Usage: node assistant-headless.mjs --home ABS --proof offline [--session-id session-headless-proof...] [--resume] [--hold] [--peer-read]\nRequires private cluskit-control-plane.json {"version":1}. JSON stdin commands: run, state, try-writer (peer), close.');process.exitCode=2
 }else{
  process.env.DSH_HOME=resolve(home)
  const emit=data=>process.stdout.write(JSON.stringify(data)+'\n')
  let service,closing
  const stop=()=>{closing??=service?.close().catch(e=>{emit({type:'error',error:safeError(e)});process.exitCode=1});return closing}
  try{
   service=args.includes('--peer-read')?await createHeadlessReadPeer({home:resolve(home),sessionId}):await createHeadlessProof({home:resolve(home),sessionId,resume:args.includes('--resume'),hold:args.includes('--hold'),emit})
   if(args.includes('--peer-read'))emit({type:'ready',role:'ui-read-peer',pid:process.pid,events:await service.events()})
   process.on('SIGTERM',stop);process.on('SIGINT',stop)
   const input=createInterface({input:process.stdin})
   input.on('line',line=>{
    let q;try{q=JSON.parse(line);if(!q||!['run','state','try-writer','close'].includes(q.op))throw Error('invalid_headless_proof_command')}
    catch(e){emit({type:'error',error:safeError(e)});return}
    if(q.op==='close'){void stop().finally(()=>input.close());return}
    const command=q.op==='try-writer'?service.tryWriter?.():q.op==='state'?service.state?.():service.run?.()
    void Promise.resolve(command).then(result=>emit({type:'result',op:q.op,result}),e=>emit({type:'error',op:q.op,error:safeError(e)}))
   })
   await new Promise(done=>{input.once('close',done);const watch=setInterval(()=>{if(closing){clearInterval(watch);input.close();done()}},50);watch.unref()})
   await stop()
  }catch(e){emit({type:'error',error:safeError(e)});process.exitCode=1;await stop()}
  finally{process.off('SIGTERM',stop);process.off('SIGINT',stop)}
 }
}
