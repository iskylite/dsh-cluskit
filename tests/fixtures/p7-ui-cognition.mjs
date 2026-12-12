/** Local test peer: real DSH UI-role writer and production public admission. Only a selectable local catalogue; never performs inference. */
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import * as Ops from '../../packages/plugin-ops-store/dist/index.js'
import {apply as installUi} from '../../packages/plugin-ops-ui/dist/index.js'
import {createInterface} from 'node:readline'
const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json')),
 load=name=>import(pathToFileURL(base.resolve(name)).href),home=process.env.DSH_HOME
const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context()
for(const name of ['llm','session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'UI local protocol fixture'})
await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
await ctx.plugin(Ops)
const handle=await ctx.agents.create({sessionId:'p7-root',meta:{cwd:home},agentOptions:{provider:'p7-fixture',model:'p7-model'}})
ctx.cluskitDb.assistantIdentity.bind('p7-root')
ctx.provide('agentDefaultModel',{currentSelection:()=>({provider:'p7-fixture',model:'p7-model'})})
for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
await installUi(ctx)
const {Peer}=await import(pathToFileURL(createRequire(new URL('../../packages/plugin-ops-ui/package.json',import.meta.url)).resolve('@deepseek-ai/dsh-client-connection')).href)
const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
const call=(method,request,asGuest=false)=>ctx.typertGateway.invoke({peer:asGuest?guest:owner,namespace:'cluskit.ui',method,args:{request}})
const admission=ctx.cluskitUi.admission
if(process.argv[2]==='--select-test-model'){
 // Only positive split cases explicitly select the same local role pair
 // as the daemon fixture. This UI catalogue cannot perform inference.
 const {LlmAdapter}=await load('@deepseek-ai/dsh-llm')
 const route={provider:'p7-fixture',model:'p7-model'}
 const info={provider:route.provider,id:route.model,name:route.model,context:{contextWindow:131072},defaultMaxTokens:4096}
 class Catalogue extends LlmAdapter{
  async listModels(){return [info]}
  async resolveModel(provider,id){if(provider!==info.provider||id!==info.id)throw Error('unexpected_fixture_model');return info}
  async *stream(){throw Error('ui_cannot_run_fixture_model')}
 }
 ctx.llm.registerAdapter([route.provider],new Catalogue())
 const saved=await call('savePolicySettings',{mode:'staged_routing',router:route,worker:route,eval:null,expectedRevision:0})
 if(saved.draft.router?.model!==route.model||saved.draft.worker?.model!==route.model)throw Error('fixture_policy_missing')
}
const receipt=await call('admitAssistant',{sessionId:'p7-root',clientMessageId:'p7-input',content:'只读取本事项原话并提交待验收报告，不访问设备。'})
await admission.project('p7-root')
await ctx.sessions.flush(handle.agent.session)
const admitted=JSON.stringify({...receipt,admissionState:receipt.state,state:'admitted',role:ctx.cluskitDb.controlPlane.role,routerEnabled:admission.router.eligible,rootEventCount:(await handle.agent.session.readEvents()).length})
const input=createInterface({input:process.stdin})
input.on('line',async line=>{const q=JSON.parse(line);try{console.log(JSON.stringify({state:'reply',id:q.id,result:await call(q.method,q.request,q.guest===true)}))}catch(e){console.log(JSON.stringify({state:'reply',id:q.id,error:e.message}))}})
const stop=new AbortController();process.on('SIGTERM',()=>stop.abort());process.on('SIGINT',()=>stop.abort())
const alive=setInterval(()=>{},3600000)
const stopped=new Promise(done=>stop.signal.addEventListener('abort',done,{once:true}))
// A peer may terminate us as soon as it receives the receipt.
console.log(admitted)
await stopped
input.close();await handle.dispose();await ctx.fiber.dispose();clearInterval(alive)
