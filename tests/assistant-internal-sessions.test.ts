import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {internalSessionMeta} from '../packages/plugin-ops-ui/src/internal-sessions.ts'

const from=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)),dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>

it('classifies only registered executions through the real Agent API and lets native trees exclude them without title or prefix filtering',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-internal-navigation-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),handles:any[]=[]
 try{
  await ctx.plugin((await load('@deepseek-ai/dsh-llm')).default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Native navigation acceptance'})
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
  await ctx.plugin(Ops)
  const store=ctx.cluskitDb
  store.writeTx((d:any)=>{
   d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
   d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('navigation-policy','fixture','single_model','fixture/model','fixture/model',1,1,1)").run()
  })
  const epoch=store.router!.ensureEpoch({sourceSessionId:'assistant',modelRef:'fixture/model',policyRevision:1})
  const input=store.assistantInbox!.admit({sessionId:'assistant',clientMessageId:'worker-input',content:'Only classify this registered Worker'})
  store.assistantInbox!.commit({sessionId:'assistant',requestKey:'worker-accept',decisions:[{inputId:input.inputId,kind:'accept',title:'Private Worker'}]})
  const worker=store.runtime!.claimNext()!
  const ordinary='ordinary-session',forged='cluskit-router-unregistered-lookalike'
  expect(()=>internalSessionMeta(store,forged,home)).toThrow('internal_session_identity_required')
  expect(()=>internalSessionMeta(store,ordinary,home)).toThrow('internal_session_identity_required')
  for(const id of [ordinary,forged,epoch.executionSessionId,worker.executionSessionId]){
   const meta=id===ordinary||id===forged?{cwd:home}:internalSessionMeta(store,id,home)
   const h=await ctx.agents.create({sessionId:id,meta});handles.push(h)
   await ctx.sessions.flush(h.agent.session)
  }
  const sessions=handles.map(h=>h.agent.session),records=await ctx.sessionPersistence.list()
  for(const id of [epoch.executionSessionId,worker.executionSessionId]){
   const session=sessions.find(s=>s.id===id)!
   expect(session.header).toMatchObject({id,origin:'side',isSeeded:false})
   expect(session.header.parentSession).toBeUndefined();expect(session.inheritedEventCount).toBe(0)
   expect(records.find((r:any)=>r.header.id===id)?.header.origin).toBe('side')
  }
  expect(store.router!.identity(epoch.executionSessionId)).toEqual(epoch)
  expect(store.runtime!.identity(worker.executionSessionId)).toMatchObject({runId:worker.runId,assignmentId:worker.assignmentId})
  // Use the upstream exported native tree, with the exact origin values
  // produced and persisted by real DSH Agents. No DOM/CSS/title replacement.
  const tree=await import(pathToFileURL(from.resolve('@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts')).href)
  const list={ids:sessions.map(s=>s.id),byId:Object.fromEntries(sessions.map(s=>[s.id,{id:s.id,displayTitle:s.id,origin:s.header.origin,
   running:false,retainedBy:{},blank:false,updatedAt:s.header.createdAt}])),phase:'ready',projectionsBySession:{}}
  expect(tree.visibleSessionIds(list,[],'default')).toEqual([ordinary,forged])
  const rows={pinnedSessionIds:[],archivedSessionIds:[],archivedFilter:'default'},groups=tree.deriveGroups(list,[],rows,new Map(),{expandedGroups:['']})
  expect(groups.flatMap((g:any)=>g.sessions.map((s:any)=>s.id))).toEqual(expect.arrayContaining([ordinary,forged]))
  expect(groups.flatMap((g:any)=>g.sessions.map((s:any)=>s.id))).toHaveLength(2)
  const internal={...list,ids:[epoch.executionSessionId,worker.executionSessionId]}
  expect(tree.deriveGroups(internal,[],rows,new Map(),{expandedGroups:['']})).toEqual([])
  const index=tree.sessionSearchIndex(list,[],[],'default')
  const found=tree.deriveSearchResults(list,[],'cluskit',[],'default',new Map(),{
   items:[{sessionId:epoch.executionSessionId,snippet:'Private Router body'},{sessionId:worker.executionSessionId,snippet:'Private Worker body'}],hasMore:false},16,index)
  expect(found.items.map((row:any)=>row.id)).toEqual([forged])
 }finally{
  for(const h of handles.reverse())await h.dispose();await ctx.fiber.dispose()
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  rmSync(home,{recursive:true,force:true})
 }
})
