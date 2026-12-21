import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {classifyShellCommand} from '../packages/plugin-ops-ui/src/policy.ts'
import {
 determineRoutingTier,
 inferRequestedMetrics,
 parseClusbenchTable,
 unwrapMcpResultTexts,
} from '../packages/plugin-ops-ui/src/bench-parser.ts'
import {chartSnapshot} from '../packages/plugin-ops-ui/src/chart-projection.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {UiChangeBus} from '../packages/plugin-ops-ui/src/ui-change-bus.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
import {createWorkerWatchdogMonitor} from '../packages/plugin-ops-ui/src/worker-watchdog.ts'
import {makeChartTiles} from '../packages/plugin-ops-ui/client/chart-data.ts'
import {executeDiscoveryAdmitOrDefer} from '../packages/plugin-ops-ui/src/domain-commands/discovery.ts'

const SAMPLE_CLUSBENCH_STREAM_TABLE=`
| Node | Benchmark | Device | Step | Rmax | Rpeak | Efficiency | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p2c0 | dcu_stream | dcu0 | 1 | 1120.5 GB/s | 1200.0 GB/s | 93.4% | PASS |
| p2c0 | dcu_stream | dcu1 | 1 | 1118.2 GB/s | 1200.0 GB/s | 93.2% | PASS |
| p2c0 | dcu_stream | dcu2 | 1 | 1121.0 GB/s | 1200.0 GB/s | 93.4% | PASS |
| p2c0 | dcu_stream | dcu3 | 1 | 1119.4 GB/s | 1200.0 GB/s | 93.3% | PASS |
| p2c0 | dcu_stream | dcu4 | 1 | 1115.8 GB/s | 1200.0 GB/s | 93.0% | PASS |
| p2c0 | dcu_stream | dcu5 | 1 | 1117.6 GB/s | 1200.0 GB/s | 93.1% | PASS |
| p2c0 | dcu_stream | dcu6 | 1 | 1122.1 GB/s | 1200.0 GB/s | 93.5% | PASS |
| p2c0 | dcu_stream | dcu7 | 1 | 1116.9 GB/s | 1200.0 GB/s | 93.1% | PASS |
`

function openTempStore(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-v2-conv-'))
 const handle=Ops.openStore(home,()=>{})
 const db=handle.db
 const now=Date.now()
 new Ops.AssistantIdentity(db).bind('sess-1')
 const assistantId=db.readTx(tx=>String(tx.prepare("SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id='sess-1'").get()?.assistant_id??''))
 db.writeTx(tx=>{
  tx.prepare('UPDATE runtime_state SET recovery_quarantine=0 WHERE singleton=1').run()
  tx.prepare("INSERT OR IGNORE INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('cluskit-assistant-policy','ops','staged_routing',NULL,NULL,1,1,?)").run(now)
 })
 return {home,db,assistantId,cleanup:()=>{handle.close();rmSync(home,{recursive:true,force:true})}}
}

describe('Module 1: clusbench/clusops SSH bypass risk classification',()=>{
 it('classifies read-only flags as read and execution args as write',()=>{
  expect(classifyShellCommand('clusbench --list').risk).toBe('read')
  expect(classifyShellCommand('clusbench -l').risk).toBe('read')
  expect(classifyShellCommand('clusbench --status').risk).toBe('read')
  expect(classifyShellCommand('clusbench --help').risk).toBe('read')
  expect(classifyShellCommand('clusops status').risk).toBe('read')
  expect(classifyShellCommand('clusbench run -c dcu_stream -n p2c0').risk).toBe('write')
  expect(classifyShellCommand('clusbench -t dcu_stream p2c0').risk).toBe('write')
  expect(classifyShellCommand('clusops deploy --nodes p2c0').risk).toBe('write')
  expect(classifyShellCommand('ssh p2c0 "clusbench run -c dcu_stream"').risk).toBe('write')
  expect(classifyShellCommand('sudo clusbench --config stream.yaml').risk).toBe('write')
 })
})

describe('Module 2: V2 bench-parser, charts, dynamic tabs, and dock projections',()=>{
 it('unwraps structuredContent.command_results[].data.output and parses 8-card DCU STREAM table',()=>{
  const envelope=JSON.stringify({
   structuredContent:{
    command_results:[
     {node:'p2c0',state:'ok',code:0,data:{output:SAMPLE_CLUSBENCH_STREAM_TABLE}},
    ],
   },
  })
  const {texts}=unwrapMcpResultTexts(envelope)
  expect(texts.some(t=>t.includes('dcu7'))).toBe(true)
  const parsed=parseClusbenchTable(texts.find(t=>t.includes('dcu7'))!)
  expect(parsed.streamCards).toHaveLength(8)
  expect(parsed.streamCards[0]).toMatchObject({
   node:'p2c0',
   device:'dcu0',
   step:1,
   rmaxGBs:1120.5,
   rpeakGBs:1200,
   efficiencyPct:93.4,
   passed:true,
  })
 })

 it('unwraps live cluskit2-mcp bench_run BASE_BENCH_STEP envelope into 8-card streamCards',()=>{
  const {db,cleanup}=openTempStore()
  try{
   const now=Date.now()
   const crs=['p2c0','p2c2'].flatMap(node=>[0,1,2,3].map(dcu=>({
    code:0,node,state:'succeeded',
    data:{
     benchmark:'stream',device:'dcu',event:'BASE_BENCH_STEP',item_index:dcu,message:'',
     metrics:{Add:1633.25,Copy:1573.28+dcu,DCU:dcu,Dot:1429.31,Efficiency:0.838,Mul:1582.31,Read:2012.01,Write:1755.33,Rpeak:2400,Triad:1633.34,Unit:'GB/s'},
     row:{benchmark:'stream',card_level:true,device:'dcu',node,metrics:{primary:1573.28+dcu,rpeak:2400,efficiency:0.838,state:'PASSED',unit:'GB/s',fields:{DCU:dcu,Rpeak:2400,Efficiency:0.838}}},
    },
   })))
   const preview=JSON.stringify({structuredContent:{command_results:crs}})
   db.writeTx(tx=>{
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,scope_label,revision,control_revision,current_contract_revision,created_at,updated_at) VALUES('t-live','sess-1','benchmark','dcu_stream p2c0/2','dcu_stream','completed','accepted','run','p2c0/2',1,1,1,?,?)").run(now-5000,now)
    tx.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES('t-live',1,1,'dig-live',?,?)").run(JSON.stringify({requirements:'dcu_stream'}),now-5000)
    tx.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at) VALUES('r-live','t-live',1,'dig-live',1,1,'admission','in-live',1,'initial','readonly_worker','completed',1,0,?,?)").run(now-4000,now)
    tx.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('asg-live','r-live','t-live','ep-1','exec-live',1,'ended',?,?)").run(now-4000,now)
    tx.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,enabled,handshake_state,revision,created_at,updated_at) VALUES('conn-1','cluskit2-mcp','stdio','{}',1,'healthy',1,?,?)").run(now-5000,now-5000)
    tx.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,public_name,args_redacted_json,preview_text,truncated,status,outcome_unknown,duration_ms,created_at) VALUES('call-live','conn-1',1,'exec-live','bench_run','mcp__cluskit2-mcp__bench_run',?,?,0,'ok',0,9500,?)").run(JSON.stringify({case:'dcu_stream',nodes:'p2c0/2'}),preview,now-3000)
   })
   const ov=new DockDataService(db).overview({sessionId:'sess-1',taskId:'t-live'})
   expect(ov.benchData?.streamCards).toHaveLength(8)
   expect(ov.benchData?.streamCards?.[0]).toMatchObject({node:'p2c0',device:'dcu0',rmaxGBs:2012.01,rmaxOp:'Read',rpeakGBs:2400,efficiencyPct:83.83,passed:true})
   expect(ov.benchData?.streamCards?.[0]?.operators).toMatchObject({Copy:1573.28,Read:2012.01,Write:1755.33,Triad:1633.34})
   expect(ov.benchData?.streamCards?.[7]).toMatchObject({node:'p2c2',device:'dcu3',passed:true})
   const snap=db.readTx(tx=>chartSnapshot(tx,{taskId:'t-live'}))
   expect(snap.series.every(s=>s.scope==='node')).toBe(true)
   const tiles=makeChartTiles(snap)
   expect(tiles.some(t=>t.model.title==='DCU STREAM 带宽')).toBe(true)
   expect(tiles.every(t=>!t.description.includes('联机组'))).toBe(true)
  }finally{cleanup()}
 })

 it('distinguishes L1 native bench_run from L2 run+clusbench/skill fallback',()=>{
  expect(determineRoutingTier([{tool_name:'mcp__cluskit2-mcp__bench_run',status:'ok',args_redacted_json:'{"case":"dcu_stream"}'}],false)).toBe('L1')
  expect(determineRoutingTier([{tool_name:'mcp__cluskit2-mcp__bench_run',status:'ok',args_redacted_json:'{"help_args":true}'},{tool_name:'mcp__cluskit2-mcp__run',status:'ok',args_redacted_json:'{"cmd":"clusbench run dcu_stream"}'}],false)).toBe('L2')
  expect(determineRoutingTier([{tool_name:'skill_read',status:'ok',args_redacted_json:'{"name":"clusbench"}'}],false)).toBe('L2')
  expect(inferRequestedMetrics('到p2c0/2上跑下dcu_stream显存测试',[])).toEqual(['stream'])
 })

 it('enforces dynamic tab filtering and hides SegmentedTabs for single-metric bench views',()=>{
  for(const file of ['ComputeBenchBody.tsx','NetworkBody.tsx','RcclBody.tsx','RuncBody.tsx']){
   const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/bench',file),'utf8')
   expect(src).toContain('visibleTabs.length>1')
   expect(src).toContain('requestedMetrics')
  }
  const computeSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/bench/ComputeBenchBody.tsx'),'utf8')
  expect(computeSrc).toContain('streamCards')
  expect(computeSrc).toContain('stream-card-summary')
  const actionTaskSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/action-task.tsx'),'utf8')
  expect(actionTaskSrc).toContain('confirmationSource')
  const inlineBenchSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/bench/InlineBenchSummaryCard.tsx'),'utf8')
  expect(inlineBenchSrc).toContain('cluskit-inline-bench-card')
  const chartViewSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/chart-view.tsx'),'utf8')
  expect(chartViewSrc).toContain("model.xUnit==='B'")
  expect(chartViewSrc).toContain('实测值')
  expect(chartViewSrc).toContain('查看完整曲线 ›')
  expect(chartViewSrc).toContain('hideTableToggle')
  const chartCssSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/chart.css'),'utf8')
  expect(chartCssSrc).toContain('.cluskit-chart-detail-table .ck-ot-table { width:100%; min-width:100%; }')
  expect(chartCssSrc).toContain('.cluskit-chart-unit-select')
  const bizCardsSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/biz-cards.tsx'),'utf8')
  expect(bizCardsSrc).not.toContain('data.series.slice(0,3)')
  expect(bizCardsSrc).toContain('最高 Rmax')
 })

 it('projects V2 ad-hoc benchmark chart series, scopeLabel, triggerLabel, and V2 incidentGraph without V1 tables',()=>{
  const {db,assistantId,cleanup}=openTempStore()
  try{
   const now=Date.now()
   db.writeTx(tx=>{
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,scope_label,revision,control_revision,current_contract_revision,created_at,updated_at) VALUES('t-bench','sess-1','benchmark','到p2c0上跑下dcu_stream显存测试','到p2c0上跑下dcu_stream显存测试','completed','accepted','run','global',1,1,1,?,?)").run(now-5000,now)
    tx.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES('t-bench',1,1,'dig-1',?,?)").run(JSON.stringify({requirements:'到p2c0上跑下dcu_stream显存测试'}),now-5000)
    tx.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at) VALUES('r-bench','t-bench',1,'dig-1',1,1,'wait_group','wg-1',1,'resume','readonly_worker','completed',1,0,?,?)").run(now-4000,now)
    tx.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('asg-1','r-bench','t-bench','ep-1','exec-bench',1,'ended',?,?)").run(now-4000,now)
    tx.prepare("INSERT OR IGNORE INTO mcp_connections(id,name,transport,config_json,enabled,handshake_state,revision,created_at,updated_at) VALUES('conn-1','cluskit2-mcp','stdio','{}',1,'healthy',1,?,?)").run(now-5000,now-5000)
    const preview=JSON.stringify({structuredContent:{command_results:[{node:'p2c0',state:'ok',code:0,data:{output:SAMPLE_CLUSBENCH_STREAM_TABLE}}]}})
    tx.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,public_name,args_redacted_json,preview_text,truncated,status,outcome_unknown,duration_ms,created_at) VALUES('call-1','conn-1',1,'exec-bench','bench_run','mcp__cluskit2-mcp__bench_run',?,?,0,'ok',0,12500,?)").run(JSON.stringify({case:'dcu_stream',nodes:'p2c0'}),preview,now-3000)

    // Troubleshooting task with NO V1 incidents row
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,scope_label,revision,control_revision,current_contract_revision,created_at,updated_at) VALUES('t-inc','sess-1','general','找下有没有空闲节点（hy-smi --showpids）','找下有没有空闲节点（hy-smi --showpids）','completed','accepted','run','global',1,1,1,?,?)").run(now-4000,now)
    tx.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES('t-inc',1,1,'dig-2',?,?)").run(JSON.stringify({requirements:'hy-smi --showpids'}),now-4000)
    tx.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at) VALUES('r-inc','t-inc',1,'dig-2',1,1,'admission','in-1',1,'initial','readonly_worker','completed',1,0,?,?)").run(now-3500,now)
    tx.prepare("INSERT INTO run_assignments(assignment_id,run_id,task_id,owner_epoch,execution_session_id,fence,state,claimed_at,ended_at) VALUES('asg-2','r-inc','t-inc','ep-1','exec-inc',1,'ended',?,?)").run(now-3500,now)
    tx.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,session_id,tool_name,public_name,args_redacted_json,preview_text,truncated,status,outcome_unknown,duration_ms,created_at) VALUES('call-2','conn-1',1,'exec-inc','run','mcp__cluskit2-mcp__run',?,?,0,'ok',0,820,?)").run(JSON.stringify({nodes:'p2c0',cmd:'hy-smi --showpids'}),'No running processes',now-2000)
    tx.prepare("INSERT INTO run_results(result_id,assignment_id,request_key,kind,body_json,body_hash,input_watermark,stored_at) VALUES('res-2','asg-2','rk-res-2','ready',?,'hash-2',0,?)").run(JSON.stringify({summary:'p2c0 当前无 DCU 作业，处于空闲状态。'}),now-1000)
   })

   const dock=new DockDataService(db)
   const benchOverview=dock.overview({sessionId:'sess-1',taskId:'t-bench'})
   expect(benchOverview.execution?.triggerLabel).not.toBe('未知来源')
   expect(benchOverview.execution?.scopeLabel).toBe('p2c0')
   expect(benchOverview.benchData?.routingTier).toBe('L1')
   expect(benchOverview.benchData?.streamCards).toHaveLength(8)
   expect(benchOverview.benchData?.requestedMetrics).toContain('stream')

   const snap=db.readTx(tx=>chartSnapshot(tx,{taskId:'t-bench'}))
   expect(snap.series.length).toBeGreaterThanOrEqual(1)
   const tiles=makeChartTiles(snap)
   expect(tiles.some(t=>t.model.title==='DCU STREAM 带宽')).toBe(true)

   const incOverview=dock.overview({sessionId:'sess-1',taskId:'t-inc'})
   expect(incOverview.incidentGraph).toBeDefined()
   expect(incOverview.incidentGraph!.steps.length).toBe(1)
   expect(incOverview.incidentGraph!.causalChain.some(n=>n.kind==='root')).toBe(true)
  }finally{cleanup()}
 })

 it('exempts long-running in-flight V2 tool calls in Watchdog',async()=>{
  const {db,assistantId,cleanup}=openTempStore()
  try{
   const now=Date.now()
   db.writeTx(tx=>{
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,scope_label,revision,control_revision,current_contract_revision,created_at,updated_at) VALUES('t-w','sess-1','benchmark','watch test','watch test','active','running','run','global',1,1,1,?,?)").run(now,now)
    tx.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES('t-w',1,1,'dig-w','{}',?)").run(now)
    tx.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at) VALUES('r-w','t-w',1,'dig-w',1,1,'admission','in-w',1,'initial','readonly_worker','running',1,0,?,?)").run(now,now)
   })
   let clock=1_000_000
   const mon=createWorkerWatchdogMonitor({
    ctx:{} as never,
    store:db as never,
    claim:{taskId:'t-w',runId:'r-w',executionSessionId:'exec-w',sourceSessionId:'sess-1'} as never,
    agent:{cancel:()=>{throw new Error('must not abort')}} as never,
    pollIntervalMs:60_000,
    now:()=>clock,
   })
   try{
    mon.toolStarted('cid-1','mcp__cluskit2-mcp__bench_run')
    clock+=180_000 // exceed default 90s silent threshold
    const verdict=await mon.evaluateOnce()
    expect(verdict).toBeNull()
    const events=db.readTx(tx=>tx.prepare('SELECT kind,action_taken FROM watchdog_events WHERE task_id=?').all('t-w'))
    expect(events[0]).toMatchObject({kind:'long_job_heartbeat_ok',action_taken:'exempted'})
    mon.toolFinished('cid-1')
   }finally{mon[Symbol.dispose]()}
  }finally{cleanup()}
 })
})

describe('Module 3: Unified Domain Command and UiChangeBus uiChangeSeq',()=>{
 it('emits uiChangeSeq on unified executeDiscoveryAdmitOrDefer and exposes it in UiState',async()=>{
  const {db,assistantId,cleanup}=openTempStore()
  const bus=new UiChangeBus()
  try{
   const service=new OpsUiService(db as never,()=>[],Date.now,bus)
   expect(service.state('sess-1').uiChangeSeq).toBe(0)
   const now=Date.now()
   db.writeTx(tx=>{
    tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,control_intent,scope_label,revision,control_revision,current_contract_revision,created_at,updated_at) VALUES('t-disc','sess-1','discovery','发现节点','发现 p2c0','waiting_user','input_required','run','global',1,1,1,?,?)").run(now,now)
    tx.prepare("INSERT OR IGNORE INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,timezone,misfire_policy,enabled,revision,updated_at) VALUES('once:t-disc','once discovery','inband_ssh','{}','0 0 * * *','UTC','skip',0,1,?)").run(now)
    tx.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at) VALUES('batch-1','once:t-disc','rk-scan-1','scan-1',1,0,?,?)").run(now+60000,now)
   })
   const fakeCtx={
    cluskitDb:db,
    cluskitUi:{changeBus:bus},
    cluskitLedger:{
     identity:{
      admitBatch:()=>({batchId:'batch-1',items:[{candidateId:'cand-1',status:'admitted',objectRef:'node-p2c0'}]}),
      deferBatch:()=>({batchId:'batch-1',items:[]}),
      previewBatch:()=>({batchId:'batch-1',previewDigest:'dig-b',items:[{candidateId:'cand-1',status:'admitted'}]}),
     },
    },
    get:()=>undefined,
   }
   const res=await executeDiscoveryAdmitOrDefer(fakeCtx as never,{
    sessionId:'sess-1',
    taskId:'t-disc',
    batchId:'batch-1',
    previewDigest:'dig-b',
    candidateIds:['cand-1'],
    mode:'admit',
    requestKey:'rk-1',
    reason:'test admit',
    generation:1,
   })
   expect(res.mode).toBe('admit')
   expect(bus.seq()).toBe(1)
   expect(service.state('sess-1').uiChangeSeq).toBe(1)
   expect(db.readTx(tx=>tx.prepare('SELECT status FROM tasks WHERE id=?').get('t-disc')?.status)).toBe('completed')
  }finally{cleanup()}
 })
})

describe('Module 4: Assistant message footer hover CSS rule',()=>{
 it('restores @media (hover: hover) visibility gating with :focus-within and :has([data-active])',()=>{
  const css=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/assistant-bubbles.css'),'utf8')
  expect(css).toContain('@media (hover: hover)')
  expect(css).toContain('.cluskit-bubble-row:hover .cluskit-bubble-actions')
  expect(css).toContain('.cluskit-bubble-row:focus-within .cluskit-bubble-actions')
  expect(css).toContain('.cluskit-bubble-actions:has([data-active])')
 })

 it('gates native turn-tail card footer actions to hover/focus/active without blocking pointer events',()=>{
  const css=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/assistant-bubbles.css'),'utf8')
  expect(css).toContain('.cluskit-conversation [data-turn-tail] [data-clock="end"]')
  expect(css).toContain('.cluskit-conversation [data-turn-tail]:hover [data-clock="end"]')
  expect(css).toContain('.cluskit-conversation [data-turn-tail]:focus-within [data-clock="end"]')
  expect(css).toContain('.cluskit-conversation [data-turn-tail] [data-clock="end"]:has([data-active])')
  expect(css).toContain('.cluskit-conversation [data-turn-tail] [data-clock="end"]:has([data-action-ongoing])')
  const ruleStart=css.indexOf('.cluskit-conversation [data-turn-tail] [data-clock="end"] {')
  const ruleEnd=css.indexOf('}',ruleStart)
  expect(ruleStart).toBeGreaterThan(-1)
  expect(css.slice(ruleStart,ruleEnd)).not.toContain('pointer-events: none')
 })

 it('drains pending assistant_projection_outbox rows in router pump() and projects immediately after actCard()',()=>{
  const routerSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/assistant-router.ts'),'utf8')
  expect(routerSrc).toContain('const hasPendingProjection=store.readTx(')
  expect(routerSrc).toContain("FROM assistant_projection_outbox p")
  expect(routerSrc).toContain('if(hasPendingProjection)await options.project(sessionId).catch(()=>{})')
  const indexSrc=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/index.ts'),'utf8')
  expect(indexSrc).toContain('async actCard(input:unknown){')
  expect(indexSrc).toContain('if(sessionId)void h.admission.project(sessionId).catch(()=>{})')
 })

 it('matches prefixed cluskit.conversation.chat.assistant-actions in withCardTail and renders QuoteActionButton + LocalRsiActions',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/biz-cards.tsx'),'utf8')
  expect(src).toContain("key==='conversation.chat.assistant-actions'||key==='cluskit.conversation.chat.assistant-actions'")
  expect(src).toContain('<QuoteActionButton messageId={owner.messageId} excerpt={cardExcerpt}/>')
  expect(src).toContain('<LocalRsiActions messageId={owner.messageId} text={cleanText}/>')
 })

 it('uses icon-only buttons with Tooltip and aria-label for assistant bubble actions',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/assistant-bubbles.tsx'),'utf8')
  const css=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/client/assistant-bubbles.css'),'utf8')
  expect(src).toContain('export function QuoteActionButton')
  expect(src).toContain('function ReplyQuoteIcon()')
  expect(src).toContain('M2 7l4-3.5v2.2c3.2 0 5 1.3 6 4-1.3-1.2-3-1.7-6-1.7v2.3L2 7z')
  expect(src).toContain('icon={<ReplyQuoteIcon/>}')
  expect(src).not.toContain('icon={quoted?<IconCheckOutlineRegular size={14}/>:<IconQuoteOutlineRegular size={14}/>}')
  expect(src).toContain('aria-label={quoted?\'已引用\':\'引用回复\'}')
  expect(src).toContain('aria-label={current?.rating===\'correction\'?\'已标记纠正\':\'标记为纠正\'}')
  expect(src).toContain('aria-label="Worker 投影"')
  expect(src).toContain('aria-label="资源台账"')
  expect(src).not.toContain('}>引用回复</Button>')
  expect(src).not.toContain('>\n    赞\n')
  expect(src).not.toContain('>\n    踩\n')
  expect(src).not.toContain('>\n   {current?.rating===\'correction\'?\'已标记纠正\':\'标记为纠正\'}\n')
  expect(src).not.toContain('>Worker 投影</Button>')
  expect(src).not.toContain('>资源台账</Button>')
  expect(css).toContain('.cluskit-bubble-action-btn {')
  expect(css).toContain('width: 24px;')
  expect(css).toContain('border: 0;')
 })
})

describe('Module 1 follow-up: terminalReport race & main-chat approval convergence',()=>{
 it('checks terminalReport before assert(claim), ignores post-terminal stale_runtime_assignment, routes resolveAsk to assistant_worker_question, and scopes approval answers by contract_revision',()=>{
  const src=readFileSync(join(process.cwd(),'packages/plugin-ops-ui/src/assistant-workers.ts'),'utf8')
  expect(src).toContain('if(item.terminalReport)return \'assistant_worker_tool_scope_denied\'')
  expect(src).toContain("if(item.terminalReport)return {kind:'reject'}\n    try{assert(claim);await reconcile(claim,agent);return next()}")
  expect(src).toContain('settled:()=>item.terminalReport')
  expect(src).toContain("if(item.terminalReport&&safeFailure(error)==='stale_runtime_assignment')return")
  const manifestSrc=readFileSync(join(process.cwd(),'packages/plugin-rsi-eval/src/worker-manifest.ts'),'utf8')
  expect(manifestSrc).toContain('settled?:()=>boolean')
  expect(manifestSrc).toContain("if(binding.options.settled?.()||binding.options.domainRead?.settled())return {kind:'reject'}")
  expect(src).toContain("WHERE task_id=? AND contract_revision=? AND state='answered'")
  expect(src).toContain('hasAnsweredQuestionApproval(store,claim.taskId,claim.contractRevision)')
  expect(src).toContain('后台 Worker 写/压测操作需在主对话区确认，请先调用 assistant_worker_question')
  expect(src).not.toContain("if(approvalPolicy==='never')return {kind:'deny'")
 })
})
