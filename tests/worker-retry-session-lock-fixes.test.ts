import {afterAll,afterEach,beforeAll,describe,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installAssistantWorkers} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {installAssistantAdmission} from '../packages/plugin-ops-ui/src/assistant-admission.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'

const req=createRequire(import.meta.url)
const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const cleanups:(()=>Promise<void>)[]=[]

afterEach(async()=>{
 for(const close of cleanups.splice(0).reverse())await close()
})

async function* readyTool(){
 const raw=JSON.stringify({requestKey:'reclaim-ready',kind:'ready',summary:'已完成恢复执行。'})
 yield {type:'block-start',index:0,blockType:'tool-call'}
 yield {type:'tool-call-delta',index:0,id:'call-ready',name:'assistant_worker_report',argumentsDelta:raw}
 yield {type:'block-end',index:0,block:{type:'tool-call',id:'call-ready',name:'assistant_worker_report',arguments:raw}}
 yield {type:'usage',usage:{inputTokens:40,outputTokens:10}}
 yield {type:'finish',reason:{kind:'tool-calls'}}
}

async function hostFixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-worker-lock-fix-')))
 const prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 let ctx:any
 cleanups.push(async()=>{
  try{await ctx?.fiber.dispose()}finally{
   if(prior===undefined)delete process.env.DSH_HOME
   else process.env.DSH_HOME=prior
   rmSync(home,{recursive:true,force:true})
  }
 })
 const {Context}=await load('@deepseek-ai/cordis')
 ctx=new Context()
 const llm=await load('@deepseek-ai/dsh-llm')
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent']){
  await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 }
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Worker reclaim fixture.'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 const store:Ops.OpsStore=ctx.cluskitDb
 const source='lock-fix-assistant'
 const provider='lock-fix-provider'
 store.writeTx((tx:any)=>{
  tx.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(source)
  seedPolicy(tx,{provider,model:'bounded'},Date.now())
 })
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]})
 ctx.provide('rsiEval',{manifest})
 class Adapter extends llm.LlmAdapter{
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:65536},defaultMaxTokens:2048}}
  async *stream(){yield* readyTool()}
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 return {ctx,store,source,provider}
}

describe('Worker session-lock reclaim and direct-followup timeline fixes',()=>{
 it('reclaims a stray non-resident agent holding executionSessionId before Worker resume',async()=>{
  const h=await hostFixture()
  const {inputId}=h.store.assistantInbox!.admit({sessionId:h.source,clientMessageId:'msg-lock-1',content:'执行只读核查'})
  const committed=h.store.assistantInbox!.commit({sessionId:h.source,requestKey:'accept-lock-1',decisions:[{inputId,kind:'accept',title:'锁回收测试'}]})
  const taskId=committed.results[0]!.taskId!
  const runId=h.store.readTx((tx:any)=>String(tx.prepare('SELECT run_id FROM task_runs WHERE task_id=?').get(taskId)?.run_id??''))
  expect(runId).toBeTruthy()
  // Persist the session under the same ID that the Worker will resume (simulate WebController.promote).
  const targetSid='cluskit-worker-'+runId
  await h.ctx.agents.create({sessionId:targetSid,meta:{cwd:process.cwd(),origin:'side'}})
  expect(h.ctx.agents.get(targetSid)).toBeTruthy()

  const workers=installAssistantWorkers(h.ctx)
  await workers.whenIdle()
  const snap=h.store.runtime!.snapshot(h.source,taskId)
  expect(snap.reports.some(r=>r.kind==='ready')).toBe(true)
  expect(snap.reports.some(r=>r.summary.includes('SessionAlreadyOwnedError'))).toBe(false)
 })

 it('includes direct-assigned followup inputs without assistant_decisions in timeline deliveries',async()=>{
  const h=await hostFixture()
  new Ops.AssistantIdentity(h.store).bind(h.source)
  const admission=installAssistantAdmission(h.ctx)
  const {inputId}=h.store.assistantInbox!.admit({sessionId:h.source,clientMessageId:'msg-init',content:'初始委托'})
  const committed=h.store.assistantInbox!.commit({sessionId:h.source,requestKey:'accept-init',decisions:[{inputId,kind:'accept',title:'追问投递测试'}]})
  const taskId=committed.results[0]!.taskId!
  const task=h.store.readTx((tx:any)=>tx.prepare('SELECT revision,control_revision FROM tasks WHERE id=?').get(taskId)!)
  const followup=h.store.assistantInbox!.admit({
   sessionId:h.source,
   taskId,
   clientMessageId:'followup-direct-1',
   expectedRevision:Number(task.revision),
   expectedControlRevision:Number(task.control_revision),
   content:'直接投递给任务的补充信息',
  })
  expect(followup.state).toBe('assigned')

  const tl=admission.timeline(h.source)
  const entry=tl.deliveries.find((d:any)=>d.root===followup.inputId)
  expect(entry).toBeTruthy()
  expect(entry).toMatchObject({kind:'followup',taskId})
 })
})

describe('DockMatterPage retry and deduplication fixes',()=>{
 let ui:any
 beforeAll(async()=>{
  const dshReq=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
  const webReq=createRequire(dshReq.resolve('@deepseek-ai/dsh-tool-web'))
  const win=createRequire(webReq.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
  for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
  const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
  const {createElement,act}=await import(react),{createRoot}=await import(dom)
  const factory=new Map(),host=createRequire(req.resolve('../packages/plugin-ops-ui/package.json'))
  win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
  const primitivesPath='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
  await import(primitivesPath)
  const modules=new Map()
  const loadMod=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(loadMod):host(k));return modules.get(k)}
  vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>loadMod('@deepseek-ai/dsh-client-ui-primitives'))
  const {DockMatterPage}=await import('../packages/plugin-ops-ui/client/dock-pages.tsx')
  ui={win,act,createRoot,createElement,DockMatterPage}
 })
 afterAll(()=>{vi.unstubAllGlobals()})

 it('renders only one 重新执行 and one 查看报错步骤 button, and calls control(run) on interrupted task',async()=>{
  const {win,act,createRoot,createElement,DockMatterPage}=ui
  const page=win.document
  const root=createRoot(page.getElementById('root'))
  const task={
   id:'t-fail',kind:'discovery',title:'分析已规划清单并导入台账纳管',
   status:'interrupted',reason:'run_failed',accepted:false,
   revision:1,controlRevision:1,controlIntent:'run',scope:'global',createdAt:1_700_000_000_000,
  }
  const store=new AssistantStore(async()=>structuredClone({
   assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:1,quarantined:false},
   items:[{...task,children:[]}],pendingCount:0,policy:{},
  } as never))
  store.select('s');await Promise.resolve()
  const calls:{route:string;payload:any}[]=[]
  const b={
   target:{sessionId:'s',taskId:'t-fail'},
   assistantStore:store,visible:true,quarantined:false,signal:new AbortController().signal,
   reference:vi.fn(),locate:vi.fn(),resume:vi.fn(()=>true),open:vi.fn(),openFiles:vi.fn(),refreshScope:async()=>{},
   call:async(route:string,payload:any)=>{
    calls.push({route,payload})
    if(route==='cluskit.ui/dockOverview')return {
     task,
     displayState:{
      status:'failed',badgeText:'执行失败',tone:'red',
      diagnostic:{
       diagnosticId:'d1',exitReason:'run_failed',summary:'初始化执行环境时发生错误',
       likelyCause:'写锁被占',evidenceItems:[],suggestedAction:'重新执行',generatedBy:'host_native',createdAt:100,
      },
     },
     execution:{trigger:'user' as const,triggerLabel:'对话委托',basisLabel:'任务约定 · 第 1 版',scopeLabel:'全局'},
     recoveryGeneration:1,
    }
    if(route==='cluskit.ui/dockReceipts')return {assets:[],receipts:[]}
    if(route==='cluskit.ui/runtimeTask')return {task:{taskId:'t-fail',status:'interrupted',revision:1,controlRevision:1,controlIntent:'run'},inputs:[],runs:[],questions:[],reports:[],waits:[],budget:{unknown:0}}
    if(route==='cluskit.ui/workerProjection')return null
    if(route==='cluskit.ui/control')return {...task,status:'active',controlRevision:2}
    if(route==='cluskit.ui/submitFollowup')return {id:'f1',state:'queued'}
    throw Error(route)
   },
  }
  try{
   await act(async()=>root.render(createElement(DockMatterPage,{b})))
   const buttons=Array.from(page.querySelectorAll('button')).map((el:any)=>el.textContent.trim())
   const rerunButtons=Array.from(page.querySelectorAll('button')).filter((el:any)=>el.textContent.trim()==='重新执行') as HTMLElement[]
   const traceButtons=Array.from(page.querySelectorAll('button')).filter((el:any)=>el.textContent.trim().includes('查看报错步骤'))
   expect(buttons.filter(t=>t==='重新执行')).toHaveLength(1)
   expect(traceButtons).toHaveLength(1)
   expect(page.querySelector('[data-testid="cluskit-error-diagnostic-card"]')).toBeTruthy()
   await act(async()=>{rerunButtons[0]!.click()})
   const controlCall=calls.find(c=>c.route==='cluskit.ui/control')
   const followupCall=calls.find(c=>c.route==='cluskit.ui/submitFollowup')
   expect(controlCall).toBeTruthy()
   expect(controlCall!.payload).toMatchObject({
    sessionId:'s',taskId:'t-fail',intent:'run',expectedControlRevision:1,
   })
   expect(followupCall).toBeUndefined()
  }finally{
   await act(async()=>root.unmount())
   store.close()
  }
 })
})
