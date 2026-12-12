/** Process fixture: enter three real, metered Worker sends, then wait to be killed. */
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installAssistantWorkers} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

const home=process.argv[2]
if(!home||process.env.DSH_HOME!==home)throw Error('expected isolated Worker crash home')
const req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm'),provider='worker-host-fixture'
await ctx.plugin(llm.default)
for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Real Worker crash lifecycle fixture'})
await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
await ctx.plugin(Ops)
ctx.cluskitDb.writeTx((tx:any)=>{tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();seedPolicy(tx,{provider,model:'worker'},Date.now())})
ctx.cluskitDb.runtime.configure({sessionId:'assistant',expectedRevision:1,requestKey:'crash-capacity',modelSlots:3,maxResident:3,maxCalls:8,maxTokens:131072})
const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
ctx.provide('rsiEval',{manifest})
let entered=0
class Adapter extends llm.LlmAdapter {
 async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:65536},defaultMaxTokens:4096}}
 async *stream(options:any){
  entered++
  if(entered===3){
   const snapshot=ctx.cluskitDb.readTx((tx:any)=>({
    assignments:tx.prepare("SELECT assignment_id,task_id,run_id,owner_epoch,execution_session_id FROM run_assignments WHERE state<>'ended' ORDER BY task_id").all(),
    charges:tx.prepare('SELECT wire_attempt_id,reserved_tokens,state FROM run_model_charges ORDER BY wire_attempt_id').all(),
    deliveries:tx.prepare('SELECT assignment_id,message_id,state FROM run_deliveries ORDER BY assignment_id').all(),
   }))
   process.stdout.write('worker-crash: '+JSON.stringify(snapshot)+'\n')
  }
  await new Promise<void>(done=>options.signal.addEventListener('abort',()=>done(),{once:true}))
  options.signal.throwIfAborted()
  yield {type:'finish',reason:{kind:'stop'}}
 }
}
ctx.llm.registerAdapter([provider],new Adapter())
await ctx.plugin({name:'crash-worker-consumer',inject:['cluskitDb','agents','sessions','sessionPersistence','rsiEval'],apply(inner:any){installAssistantWorkers(inner)}})
for(let i=0;i<3;i++){
 const accepted=ctx.cluskitDb.assistantInbox.admit({sessionId:'assistant',clientMessageId:'crash-'+i,content:'崩溃恢复只读任务 '+i})
 ctx.cluskitDb.assistantInbox.commit({sessionId:'assistant',requestKey:'accept-crash-'+i,decisions:[{inputId:accepted.inputId,kind:'accept',title:'崩溃恢复任务 '+i}]})
}
setInterval(()=>{},60_000)
