import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {seedPolicy,stagePolicy,policyState} from '../packages/plugin-ops-ui/src/policy.ts'
const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,via=base)=>import(pathToFileURL(via.resolve(name)).href) as Promise<any>

async function host(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-assistant-host-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',dsh),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'assistant admission test'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 for(const name of ['typert-registry','api-remote-access','api-gateway'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)

 const cwd=join(home,'workspace');mkdirSync(cwd,{recursive:true})
 const workspace={id:'isolated',path:cwd,title:'isolated',sessionIds:['assistant'],async attachSession(){},async setTitle(){}}
 ctx.provide('workspaceRegistry',{archivedSessionIds:[],list:()=>[workspace],resolveByPath:async()=>workspace,create:async()=>workspace})
 ctx.provide('agentDefaultModel',{currentSelection:()=>({provider:'test-router',model:'flash'}),saveSelection:async()=>{}})
 ctx.provide('attachments',{admitPromptContent:async(q:any)=>{if(q.some((p:any)=>p.type!=='text'))throw Error('not-text');return q}})
 ctx.provide('fileUploads',{registerAgentResolver:()=>()=>{},resolve:()=>undefined,bindPrompt:()=>({commit:()=>{},[Symbol.dispose]:()=>{}}),retirePrompt:()=>{}})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-query')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-api-session-controller')).default)
 const sent:any[]=[]
 class Adapter extends llm.LlmAdapter {
  async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:4096}}
  async *stream(o:any){sent.push(o);yield {type:'finish',reason:{kind:'stop'}}}
 }
 ctx.llm.registerAdapter(['test-router'],new Adapter())
 await installUi(ctx)
 const {Peer}=await load('@deepseek-ai/dsh-client-connection',createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)))
 const owner=new Peer(ctx,{principal:{kind:'owner'}})
 ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const {agent}=await ctx.agents.create({sessionId:'assistant',meta:{cwd},agentOptions:{provider:'test-router',model:'flash'}})
 return {ctx,agent,sent,owner,async close(){
  await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }}
}
// The public DSH controller has already committed this prompt to Session.
// Without the client admission adapter our Host may block the turn, not retract it.
for(const state of ['cold','warm','pending'])for(const text of ['跑一次本地验收','/ops example']){
 it(`blocks an unbound ${state} native prompt "${text}" without writing ops.db`,async()=>{
  const {ctx,agent,sent,owner,close}=await host()
  try{
   const db:Ops.OpsStore=ctx.cluskitDb,sessionId=agent.id,requestId='native-unbound'
   if(state!=='cold')db.writeTx(tx=>seedPolicy(tx,{provider:'test-router',model:'flash'},1))
   if(state==='pending')db.writeTx(tx=>stagePolicy(tx,sessionId,'single_model',1,2))
   const snapshot=()=>db.readTx(tx=>({
    counts:tx.prepare('SELECT total_changes() AS writes, (SELECT COUNT(*) FROM tasks) AS tasks, (SELECT COUNT(*) FROM assistant_inputs) AS inputs').get(),
    policies:tx.prepare('SELECT * FROM model_routing_policies ORDER BY policy_id').all()
   }))
   const before=snapshot()
   const request={requestId,sessionId,mode:'queue',content:[{type:'text',text}]}
   const receipt=await ctx.typertGateway.invoke({peer:owner,namespace:'session',method:'prompt',args:{request}})
   await agent.whenIdle()
   const events=await agent.session.readEvents()
   expect(receipt).toEqual({accepted:true})
   expect(events.filter((e:any)=>e.type==='agent/inbox/spliced'&&e.data.inserted.some((m:any)=>m.source.rpcId===requestId))).toHaveLength(1)
   expect(events.filter((e:any)=>e.type==='turn/end').map((e:any)=>e.data.reason.kind)).toEqual(['blocked'])
   expect(sent).toHaveLength(0)
   expect(before.counts).toMatchObject({tasks:0,inputs:0})
   expect(snapshot()).toEqual(before)

   // Only a later, exact task binding may consume the pending revision.
   const task=db.tasks.createTask(sessionId,'已授权后续任务')
   db.tasks.bindTurn(task,2,1)
   const {createUserMessage}=await load('@deepseek-ai/dsh-llm')
   agent.followup(createUserMessage({content:[{type:'text',text:'继续'}],source:{kind:'cluskit-followup-wake'}}))
   await agent.whenIdle()
   // A real task binding is not a model choice. Cold followups stay blocked.
   expect(sent).toHaveLength(state==='cold'?0:1)
   if(state==='cold')expect(db.readTx(policyState).active).toMatchObject({router:null,worker:null})
   expect(db.readTx(policyState)).toMatchObject(state==='pending'
    ?{active:{mode:'single_model'},revision:2}
    :{active:{mode:'staged_routing'},revision:1})
   expect(snapshot().policies).toHaveLength(1)
  }finally{await close()}
 })
}
