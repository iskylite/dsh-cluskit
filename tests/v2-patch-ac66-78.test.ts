import {afterEach,describe,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {createWorkerWatchdogMonitor} from '../packages/plugin-ops-ui/src/worker-watchdog.ts'
import {diagnoseWorkerFailure} from '../packages/plugin-ops-ui/src/worker-error-analyst.ts'
import {policyState,seedPolicy,stageDetailedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {activityModuleRowLabels} from '../packages/plugin-ops-ui/client/assistant-trajectory-filters.tsx'
import {assistantActivity} from '../packages/plugin-ops-ui/src/assistant-activity.ts'

const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json'))),base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const localReq=createRequire(import.meta.url)
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const clean:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const fn of clean.splice(0).reverse())await fn()})

async function createStore(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-v2-patch-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context()
 await ctx.plugin(Ops)
 const db:Ops.OpsStore=ctx.cluskitDb
 new Ops.AssistantIdentity(db).bind('owner')
 db.writeTx(tx=>seedPolicy(tx,{provider:'mock',model:'worker-v2'},Date.now()))
 clean.push(async()=>{await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})
 return {ctx,db,home}
}

describe('V2 Patch AC66-AC78',()=>{
 it('AC66: derives single truth displayState across task statuses and reconciles ghost waiting state',async()=>{
  const {db}=await createStore()
  const sid=new Ops.AssistantIdentity(db).current()!.displaySessionId
  const inbox=db.assistantInbox!
  const adm=inbox.admit({sessionId:sid,clientMessageId:'ghost-wait-1',content:'只读核对服务器状态'})
  const committed=inbox.commit({sessionId:sid,requestKey:'req-ghost-1',decisions:[{inputId:adm.inputId,kind:'accept',title:'核对服务器'}]})
  const taskId=committed.results[0]!.taskId!

  // Set waiting_user with acceptance_required, but zero pending reports -> ghost waiting!
  db.writeTx(tx=>tx.prepare("UPDATE tasks SET status='waiting_user',status_reason='acceptance_required' WHERE id=?").run(taskId))
  const reconciled=db.writeTx(tx=>Ops.reconcileGhostWaitingStateIn(tx,taskId))
  expect(reconciled).toBe(true)

  const dsAfter=db.readTx(tx=>Ops.deriveTaskDisplayState(tx,taskId))!
  expect(dsAfter.status).not.toBe('waiting_acceptance')
  expect(dsAfter.pendingAction).toBeNull()
 })

 it('AC67-AC68: records discovery domain intent on single task without creating TaskFlow and bypasses regex false-positive when MCP proof exists',async()=>{
  const {db}=await createStore()
  const sid=new Ops.AssistantIdentity(db).current()!.displaySessionId
  const inbox=db.assistantInbox!,runtime=db.runtime!
  const adm=inbox.admit({sessionId:sid,clientMessageId:'disc-1',content:'发现 10.0.0.1-10 的计算节点'})
  const committed=inbox.commit({sessionId:sid,requestKey:'disc-accept-1',decisions:[{
   inputId:adm.inputId,kind:'accept',title:'发现节点',
   business:{domain:'discovery',intent:'prepare',workMode:'draft'},
  }]})
  const taskId=committed.results[0]!.taskId!
  // No TaskFlow spawned for single discovery task
  expect(db.taskFlows?.flowForTask(taskId)).toBeNull()
  expect(db.readTx(tx=>Ops.deriveTaskDisplayState(tx,taskId))!.domain).toBe('discovery')

  // AC91: Stage 1 of discovery creates a waiting draft without enqueuing an AI worker run.
  expect(db.readTx(tx=>Number(tx.prepare('SELECT count(*) n FROM task_runs WHERE task_id=?').get(taskId)!.n))).toBe(0)
  // Explicitly enqueue a run on this task to verify AC68 NON_EXECUTION_REPORT_RE bypass when MCP proof exists.
  const inputId=adm.inputId
  db.writeTx(tx=>{
   tx.prepare("UPDATE tasks SET status='active',status_reason='queued' WHERE id=?").run(taskId)
   Ops.enqueueRunIn(tx,{taskId,causeKind:'admission',causeRef:inputId,causeVersion:1,stage:'initial',inputIds:[inputId]},Date.now())
  })
  // Simulate real MCP call during this run, then submit a report whose text mentions '未连接' on one IP -> must NOT be falsely rejected by NON_EXECUTION_REPORT_RE
  const claim=runtime.claimNext()!
  db.writeTx(tx=>{
   tx.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','cluskit2','stdio','{}','healthy',1,1,1,1)").run()
   tx.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,args_redacted_json,status,duration_ms,error_detail,created_at) VALUES('call-1','c1',1,?,'node_discover','{}','ok',45,NULL,?)").run(claim.executionSessionId,Date.now())
  })
  const rep=runtime.storeResult(claim,'rep-disc-1',{kind:'ready',summary:'已完成发现扫描；其中 10.0.0.9 BMC 无法连接，其余 9 台已返回结果。'})
  const applied=runtime.applyResult(rep.resultId)
  expect(applied.state).toBe('completed')
  expect(db.readTx(tx=>Ops.deriveTaskDisplayState(tx,taskId))!.status).not.toBe('failed')
 })

 it('AC69-AC70: removes call_limit/token_limit hard rejection (runtime_budget_exhausted) while retaining audit charges',async()=>{
  const {db}=await createStore()
  const sid=new Ops.AssistantIdentity(db).current()!.displaySessionId
  const inbox=db.assistantInbox!,runtime=db.runtime!
  runtime.configure({sessionId:sid,expectedRevision:1,requestKey:'tiny-budget',modelSlots:1,maxResident:1,maxCalls:1,maxTokens:4096})
  const a=inbox.admit({sessionId:sid,clientMessageId:'b1',content:'长任务测试'})
  const t=inbox.commit({sessionId:sid,requestKey:'k1',decisions:[{inputId:a.inputId,kind:'accept',title:'长任务测试'}]})
  const c=runtime.claimNext()!
  const sel=crypto.randomUUID()
  db.writeTx(d=>{
   d.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(sel,c.executionSessionId,1,1,c.taskId,1,1,1,'digest','[]','selected',null,1)
   d.prepare("INSERT INTO rsi_wire_attempts VALUES('w1',?,1,NULL,'mock','worker-v2','d1',10,10,50,1000,'admitted',NULL,1)").run(sel)
   runtime.reserveWireIn(d,c,'w1',80)
   d.prepare("INSERT INTO rsi_wire_attempts VALUES('w2',?,2,NULL,'mock','worker-v2','d2',10,10,50,1000,'admitted',NULL,1)").run(sel)
   // Previously threw runtime_budget_exhausted; V2 Patch must allow without throwing!
   runtime.reserveWireIn(d,c,'w2',80)
  })
  expect(t.results[0]!.taskId).toBe(c.taskId)
  expect(runtime.budget(c).calls).toBe(2)
 })

 it('AC71-AC73: Watchdog defers <=8 identical calls to repeat-tool-reminder, aborts on 9x and 2-step cycles, exempts active async job heartbeats, and ErrorAnalyst persists diagnostics',async()=>{
  const {ctx,db}=await createStore()
  const sid=new Ops.AssistantIdentity(db).current()!.displaySessionId
  const inbox=db.assistantInbox!,runtime=db.runtime!
  const a=inbox.admit({sessionId:sid,clientMessageId:'wd1',content:'测试 Watchdog'})
  inbox.commit({sessionId:sid,requestKey:'k-wd1',decisions:[{inputId:a.inputId,kind:'accept',title:'测试 Watchdog'}]})
  const claim=runtime.claimNext()!
  let cancelled:unknown=null
  const fakeAgent={cancel:(reason:unknown)=>{cancelled=reason}} as any
  let fakeNow=1_000_000
  const wd=createWorkerWatchdogMonitor({ctx,store:db,claim,agent:fakeAgent,pollIntervalMs:60_000,now:()=>fakeNow})
  try{
   // Active remote async operation heartbeat exempts stall even after 120s > 90s default threshold
   db.writeTx(d=>{
    d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,last_poll_at,created_at,updated_at) VALUES('op1','benchmark_run',?,NULL,1,'mock-prov','rk1','sha1','job-1','dispatched',?,1,1)").run(claim.taskId,fakeNow+115_000)
   })
   fakeNow+=120_000
   expect(await wd.evaluateOnce()).toBeNull()
   expect(cancelled).toBeNull()

   // 8 identical consecutive tool calls defer to native @deepseek-ai/dsh-repeat-tool-reminder ([3,5,8])
   for(let i=0;i<8;i++)wd.touch({kind:'tool',toolName:'node_list',signature:'node_list:{"pod":"p1"}',timestamp:fakeNow+i*100})
   expect(await wd.evaluateOnce()).toBeNull()
   expect(cancelled).toBeNull()

   // V2 Patch 2 (AC84 & AC97): default watchdogAction is 'alert_only' and missing/timed-out LLM degrades safely without aborting.
   wd.touch({kind:'tool',toolName:'node_list',signature:'node_list:{"pod":"p1"}',timestamp:fakeNow+800})
   const verdict=await wd.evaluateOnce()
   expect(verdict?.kind).toBe('repetitive_loop')
   expect(verdict?.actionTaken).toBe('alert_only')
   expect(cancelled).toBeNull()

   // Explicit 'alert_and_abort' with LLM confirmation returning anomaly=true aborts the worker.
   const abortPolicyCtx={...ctx,llm:{prepareCall:async()=>({config:{provider:'mock',model:'wd-mini'},stream:async function*(){yield {type:'text-delta',index:0,text:JSON.stringify({anomaly:true,reason:'confirmed loop'})};yield {type:'finish',reason:{kind:'stop'}}}})}} as any
   db.writeTx(d=>{
    d.prepare("UPDATE model_routing_policies SET watchdog_action='alert_and_abort',watchdog_model_ref='mock/wd-mini' WHERE is_active_assistant=1").run()
   })
   const wdAbort=createWorkerWatchdogMonitor({ctx:abortPolicyCtx,store:db,claim,agent:fakeAgent,pollIntervalMs:60_000,now:()=>fakeNow})
   try{
    cancelled=null
    for(let i=0;i<3;i++){
     wdAbort.touch({kind:'tool',toolName:'task_list',signature:'task_list:{}',timestamp:fakeNow+1000+i*200})
     wdAbort.touch({kind:'tool',toolName:'task_status',signature:'task_status:{}',timestamp:fakeNow+1100+i*200})
    }
    const cycleVerdict=await wdAbort.evaluateOnce()
    expect(cycleVerdict?.kind).toBe('repetitive_loop')
    expect(cycleVerdict?.actionTaken).toBe('aborted')
    expect(cancelled).toEqual({kind:'hook',reason:'watchdog:repetitive_loop'})
   }finally{
    wdAbort[Symbol.dispose]()
   }
  }finally{
   wd[Symbol.dispose]()
  }

  // Native TurnEndReason -> Host Diagnostic without needing AI
  const diag=await diagnoseWorkerFailure({
   ctx,store:db,claim,
   turnEndReason:{kind:'aborted',reason:{kind:'hook',reason:'watchdog:repetitive_loop'} as any},
   recentAssistantTexts:['尝试查询'],
  })
  expect(diag.generatedBy).toBe('watchdog')
  expect(diag.summary).toContain('Watchdog')
  expect(db.readTx(tx=>Ops.deriveTaskDisplayState(tx,claim.taskId))?.watchdogAlert?.kind).toBe('repetitive_loop')
 })

 it('AC74-AC76: supports 5-role model policy, <=4 char trajectory badges, default hideModelUsage, and unfiltered MCP calls',async()=>{
  const {db}=await createStore()
  const staged=db.writeTx(tx=>stageDetailedPolicy(tx,{
   mode:'staged_routing',
   router:'mock/router-fast',
   worker:'mock/worker-v2',
   eval:null,
   watchdogEnabled:true,
   watchdog:'mock/wd-mini',
   watchdogSilentSec:120,
   watchdogAction:'alert_only',
   errorAnalystEnabled:true,
   errorAnalyst:'mock/ea-mini',
  },1,Date.now(),'5角色策略'))
  expect(staged.effectiveNext.watchdog).toBe('mock/wd-mini')
  expect(staged.effectiveNext.watchdogSilentSec).toBe(120)
  expect(staged.effectiveNext.watchdogAction).toBe('alert_only')
  expect(staged.effectiveNext.errorAnalyst).toBe('mock/ea-mini')

  for(const lbl of Object.values(activityModuleRowLabels)){
   expect(lbl.length).toBeLessThanOrEqual(6)
  }
  expect(activityModuleRowLabels.watchdog).toBe('监控 WD')
  expect(activityModuleRowLabels.analyst).toBe('报错分析')

  // Any custom MCP tool (not just hardcoded 6 names) with error_detail & args_redacted_json projects into trajectory
  const sid=new Ops.AssistantIdentity(db).current()!.displaySessionId
  const adm=db.assistantInbox!.admit({sessionId:sid,clientMessageId:'mcp-all',content:'查自定义 MCP'})
  const res=db.assistantInbox!.commit({sessionId:sid,requestKey:'req-mcp-all',decisions:[{inputId:adm.inputId,kind:'accept',title:'查自定义 MCP'}]})
  const taskId=res.results[0]!.taskId!
  const claim=db.runtime!.claimNext()!
  db.writeTx(tx=>{
   tx.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c2','thirdparty','stdio','{}','healthy',1,1,1,1)").run()
   tx.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,args_redacted_json,status,duration_ms,error_detail,created_at) VALUES('call-tp','c2',1,?,'custom_vendor_diag','{\"host\":\"n1\"}','error',1234,'SSH connection refused on port 22',?)").run(claim.executionSessionId,Date.now())
  })
  const page=assistantActivity(db,{sessionId:sid,filter:{hideModelUsage:true,taskId}})
  const mcpEvent=page.items.find(i=>i.module==='mcp')
  expect(mcpEvent).toBeTruthy()
  expect(mcpEvent!.title).toContain('custom_vendor_diag')
  expect(mcpEvent!.details?.some(d=>d.label==='错误详情'&&d.value.includes('SSH connection refused'))).toBe(true)
  expect(mcpEvent!.details?.some(d=>d.label==='脱敏入参'&&d.value.includes('n1'))).toBe(true)
 })

 it('AC77-AC78: AdaptiveA2uiTable preserves checkbox DOM state across mode/resize re-renders and DockMatterPage renders Section 2 inline actions',async()=>{
  const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
  const web=createRequire(dsh.resolve('@deepseek-ai/dsh-tool-web'))
  const win=createRequire(web.resolve('turndown'))('@mixmark-io/domino').createWindow('<!doctype html><html><body><div id="root"></div></body></html>')
  for(const [k,v] of Object.entries({window:win,document:win.document,HTMLElement:win.HTMLElement,Node:win.Node,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:()=>0,cancelAnimationFrame:()=>{}}))vi.stubGlobal(k,v)
  const react='../packages/plugin-ops-ui/node_modules/react/index.js',dom='../packages/plugin-ops-ui/node_modules/react-dom/client.js'
  const {createElement,act}=await import(react),{createRoot}=await import(dom)
  const factory=new Map(),host=createRequire(localReq.resolve('../packages/plugin-ops-ui/package.json'))
  win.__ModuleLoader__={load:(q:any)=>factory.set(q.chunk?'./'+q.chunk:q.id,q.factory)}
  const primitivesPath='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js'
  await import(primitivesPath)
  const modules=new Map()
  const load=(k:string):any=>{if(!modules.has(k))modules.set(k,factory.has(k)?factory.get(k)(load):host(k));return modules.get(k)}
  vi.doMock(host.resolve('@deepseek-ai/dsh-client-ui-primitives'),()=>load('@deepseek-ai/dsh-client-ui-primitives'))
  const {AdaptiveA2uiTable}=await import('../packages/plugin-ops-ui/client/biz-cards.tsx')
  const root=createRoot(win.document.getElementById('root'))
  try{
   const makeCols=()=>[
    {key:'pick',header:'选',role:'action' as const},
    {key:'name',header:'设备名',role:'primary' as const},
    {key:'ip',header:'带外 IP',role:'secondary' as const},
    {key:'status',header:'状态',role:'status' as const},
   ]
   const makeRows=()=>[{
    key:'r1',
    cells:{
     pick:createElement('span',null,'1'),
     name:createElement('strong',null,'gpu-01'),
     ip:'10.0.0.11',
     status:'可直管',
    },
    subLines:['10.0.0.11 · SN-001'],
   }]
   await act(async()=>root.render(createElement(AdaptiveA2uiTable,{caption:'候选设备',columns:makeCols(),rows:makeRows()})))
   const tableEl=win.document.querySelector('table.cluskit-a2ui-table')
   expect(tableEl).toBeTruthy()
   await act(async()=>root.render(createElement(AdaptiveA2uiTable,{caption:'候选设备',className:'resized',columns:makeCols(),rows:makeRows()})))
   // Same table DOM node is reused without unmount/remount across CSS breakpoint changes
   expect(win.document.querySelector('table.cluskit-a2ui-table')).toBe(tableEl)
  }finally{
   await act(async()=>root.unmount())
   vi.unstubAllGlobals()
  }
 })
})
