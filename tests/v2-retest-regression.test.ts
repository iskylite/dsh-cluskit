import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {TaskFlowStore} from '../packages/plugin-ops-store/src/task-flows.ts'
import {assetFactsIn,createAssistantRuntime} from '../packages/plugin-ops-store/src/index.ts'
import {isolateAgentSurface} from '../packages/plugin-ops-ui/src/internal-sessions.ts'
import {isRemoteOperationalQuery,prepareDomainInquiry} from '../packages/plugin-ops-ui/src/assistant-domains.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {formatWorkerPromptText} from '../packages/plugin-ops-ui/client/plain-labels.ts'
import {buildSessionActivityItems} from '../packages/plugin-ops-ui/client/assistant-activities.tsx'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn()})

function makeRuntimeFixture(){
 const home=mkdtempSync(join(tmpdir(),'v2-retest-reg-'))
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const store=openStore(home,()=>{})
 cleanup.push(()=>store.close())
 const owner=acquireRuntimeOwner(home,'embedded')
 cleanup.push(()=>owner.close())
 const db=store.db
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
 })
 const runtime=new TaskRuntime(db,owner)
 const flows=new TaskFlowStore(db)
 const {assistantInbox}=createAssistantRuntime(db,owner)
 const accept=(content:string,title=content)=>{
  const admitted=assistantInbox.admit({sessionId:'assistant',clientMessageId:randomUUID(),content})
  const committed=assistantInbox.commit({sessionId:'assistant',requestKey:randomUUID(),decisions:[{inputId:admitted.inputId,kind:'accept',title}]})
  return {taskId:committed.results[0]!.taskId!,inputId:admitted.inputId}
 }
 const deliver=(claim:any)=>{
  for(const d of runtime.deliveries(claim)){
   if(d.state==='pending')runtime.markDelivered(claim,d.messageId,2)
   if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)
  }
 }
 return {home,db,runtime,flows,assistantInbox,accept,deliver}
}

describe('V2 desktop retest P0/P1 anti-regression',()=>{
 it('1) internal-sessions allows cluskit:mcp:catalog and cluskit-worker-* prompt sections while filtering disallowed ones',async()=>{
  let handler:((assembly:any,context:any,next:any)=>Promise<any>)|undefined
  const agent={session:{id:'exec-worker-1'}} as any
  const agentCtx={
   tools:{restrict:()=>{},setRoot:()=>{}},
   on:(event:string,fn:any)=>{if(event==='system-prompt/assemble')handler=fn},
  } as any
  isolateAgentSurface(agentCtx,agent,new Set(['mcp_load_tools']))
  expect(handler).toBeTypeOf('function')
  const assembled=await handler!(undefined,{scope:agent},async()=>({
   sections:[
    {name:'cluskit:mcp:catalog',text:'mcp catalog'},
    {name:'cluskit-worker-catalog',text:'worker catalog'},
    {name:'cluskit-worker-history',text:'worker history'},
    {name:'cluskit-flow-retry',text:'flow retry'},
    {name:'harness:source',text:'blocked source'},
    {name:'random-foreign-plugin',text:'blocked foreign'},
   ],
   contexts:[{name:'cluskit-router-context',text:'ok'},{name:'foreign-ctx',text:'blocked'}],
  }))
  expect(assembled.sections.map((s:any)=>s.name)).toEqual([
   'cluskit:mcp:catalog',
   'cluskit-worker-catalog',
   'cluskit-worker-history',
   'cluskit-flow-retry',
  ])
  expect(assembled.contexts.map((c:any)=>c.name)).toEqual(['cluskit-router-context'])

  const workersSrc=readFileSync('packages/plugin-ops-ui/src/assistant-workers.ts','utf8')
  expect(workersSrc).toContain("name:'cluskit-flow-retry'")
  expect(workersSrc).toContain("name:'cluskit-worker-history'")
  expect(workersSrc).toContain("name:'cluskit-worker-catalog'")
 })

 it('2) readonly auto_readonly NEVER marks reports as completed/accepted when lacking real remote/tool evidence or claiming non-execution',()=>{
  const f=makeRuntimeFixture()
  // Case A: summary explicitly admits remote calls were not executed
  const t1=f.accept('只读检查 p1c8 磁盘使用情况','检查 p1c8 磁盘')
  const c1=f.runtime.claimNext()!
  f.deliver(c1)
  const r1=f.runtime.storeResult(c1,randomUUID(),{kind:'ready',summary:'当前无法读取远端节点，未调用远端工具，无法确认磁盘状态'})
  const res1=f.runtime.applyResult(r1.resultId)
  expect(res1.state).toBe('interrupted')
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason,completed_by FROM tasks WHERE id=?').get(t1.taskId))).toEqual({
   status:'interrupted',
   status_reason:'waiting_dependencies',
   completed_by:null,
  })

  // Case B: enabled MCP connection exists, remote disk check reports ready with zero mcp_connection_calls and empty evidenceRefs
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,display_name,transport,config_json,handshake_state,enabled,last_handshake_at,created_at,updated_at) VALUES('conn-1','clus','集群A','stdio','{}','healthy',1,100,100,100)").run()
  })
  const t2=f.accept('只读检查 p1c8 磁盘与负载','实时检查 p1c8 磁盘')
  const c2=f.runtime.claimNext()!
  f.deliver(c2)
  const r2=f.runtime.storeResult(c2,randomUUID(),{kind:'ready',summary:'p1c8 磁盘一切正常'})
  const res2=f.runtime.applyResult(r2.resultId)
  expect(res2.state).toBe('interrupted')
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason,completed_by FROM tasks WHERE id=?').get(t2.taskId))).toEqual({
   status:'interrupted',
   status_reason:'waiting_dependencies',
   completed_by:null,
  })

  // Case C: when real evidenceRefs (or mcp_connection_calls) exist, readonly task DOES auto-complete
  const t3=f.accept('只读检查 p1c8 磁盘使用率','核查 p1c8 磁盘')
  const c3=f.runtime.claimNext()!
  f.deliver(c3)
  const r3=f.runtime.storeResult(c3,randomUUID(),{kind:'ready',summary:'p1c8 根分区使用率 42%',evidenceRefs:['mcp:call-real-1']})
  const res3=f.runtime.applyResult(r3.resultId)
  expect(res3.state).toBe('completed')
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason,completed_by FROM tasks WHERE id=?').get(t3.taskId))).toEqual({
   status:'completed',
   status_reason:'accepted',
   completed_by:'policy:auto_complete',
  })
 })

 it('3) assistant_router_asset_fact with empty or generic query returns all managed assets instead of throwing ZodError',()=>{
  const f=makeRuntimeFixture()
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,created_at,updated_at) VALUES('node:p1c7','node','p1c7','pending_debug','healthy','discovered',1,1),('node:p1c8','node','p1c8','in_service','healthy','discovered',1,1)").run()
  })
  const emptyRes=f.db.readTx(d=>assetFactsIn(d,'assistant',''))
  expect(emptyRes.matched).toBe(true)
  expect(emptyRes.rows.map(r=>r.name).sort()).toEqual(['p1c7','p1c8'])

  const genericRes=f.db.readTx(d=>assetFactsIn(d,'assistant','全部已纳管'))
  expect(genericRes.matched).toBe(true)
  expect(genericRes.rows.length).toBe(2)

  const routerSrc=readFileSync('packages/plugin-ops-ui/src/assistant-router.ts','utf8')
  expect(routerSrc).toContain('const factSchema=z.object({query:z.string().max(200).optional()}).strict()')
 })

 it('4) ordinary sessions expose opened MCP tools and bundle patches inject agents into ops-mcp',()=>{
  const f=makeRuntimeFixture()
  const gw=new Gateway(f.db,f.home)
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,display_name,transport,config_json,handshake_state,enabled,expose_to_normal_session,revision,last_handshake_at,created_at,updated_at) VALUES('c1','cluskit2','集群A','stdio','{\"transport\":\"stdio\",\"command\":\"/bin/true\",\"args\":[],\"env\":[]}','healthy',1,1,1,100,100,100)").run()
   for(let i=0;i<15;i++){
    d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,read_only_hint,expose_to_normal_session) VALUES('c1',?,'desc','{\"type\":\"object\",\"properties\":{}}','dg',1,'read_only',1,'dg',1,1)").run('read_tool_'+i)
   }
  })
  const ordinaryTools=gw.tools('ordinary-session-xyz')
  expect(ordinaryTools.length).toBe(15)
  expect(ordinaryTools.every(t=>t.mode==='read_only'&&!t.requireConfirmation)).toBe(true)

  const cordisPatch=readFileSync('packages/bundle-cluskit/cordis.patch.yml','utf8')
  const pluginPatch=readFileSync('packages/bundle-cluskit/plugin.patch.yml','utf8')
  expect(cordisPatch).toMatch(/id:\s*mcp-manager[\s\S]*?inject:\s*\[cluskitDb,\s*tools,\s*agents,\s*typert\]/u)
  expect(pluginPatch).toMatch(/id:\s*cluskit-mcp-manager[\s\S]*?inject:\s*\[cluskitDb,\s*tools,\s*agents,\s*typert\]/u)
 })

 it('5) TaskFlowStore.syncTasks synchronizes tasks.status=interrupted (waiting_dependencies & run_failed) consistently across Node and Flow',()=>{
  const f=makeRuntimeFixture()
  const t1=f.accept('检查 p1c7','步骤一')
  const t2=f.accept('汇总结果','步骤二')
  const flow=f.flows.createFlow({
   sessionId:'assistant',
   title:'复合核查流',
   pattern:'serial',
   createdFromInputId:t1.inputId,
   nodes:[
    {nodeKey:'n1',domain:'general',title:'步骤一',objective:'检查 p1c7',joinPolicy:'all_completed'},
    {nodeKey:'n2',domain:'general',title:'步骤二',objective:'汇总结果',joinPolicy:'all_completed'},
   ],
   edges:[{fromNodeKey:'n1',toNodeKey:'n2',edgeKind:'finish_to_start'}],
  })
  f.flows.bindNodeTask(flow.flowId,'n1',t1.taskId)
  f.flows.bindNodeTask(flow.flowId,'n2',t2.taskId)

  f.db.writeTx(d=>{
   d.prepare("UPDATE tasks SET status='interrupted',status_reason='waiting_dependencies' WHERE id=?").run(t1.taskId)
   TaskFlowStore.inTransaction(d).syncTasks(d)
  })
  const synced=f.flows.getFlow(flow.flowId)!
  expect(synced.nodes.find(n=>n.nodeKey==='n1')?.status).toBe('failed')
  expect(synced.nodes.find(n=>n.nodeKey==='n2')?.status).toBe('skipped')
  expect(synced.nodes.find(n=>n.nodeKey==='n2')?.skipReason).toBe('upstream_failed')
  expect(synced.status).toBe('failed')
  const t2Row=f.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(t2.taskId) as {status:string;status_reason:string})
  expect(t2Row).toEqual({status:'interrupted',status_reason:'waiting_dependencies'})
 })

 it('6) assistant-bubbles passes exact taskId/sessionId and worker-projection-tab stays strictly locked when switching sibling nodes',()=>{
  const bubblesSrc=readFileSync('packages/plugin-ops-ui/client/assistant-bubbles.tsx','utf8')
  expect(bubblesSrc).toContain("kind:'cluskit-worker-projection',sessionId:liveMeta?.sessionId??delivery?.sessionId,taskId:liveMeta?.taskId??delivery?.taskId")

  const wpSrc=readFileSync('packages/plugin-ops-ui/client/worker-projection-tab.tsx','utf8')
  expect(wpSrc).toContain('const flowLockedOut=Boolean(lockedId&&detail&&!detail.nodes.some(n=>n.taskId===lockedId))')
  expect(wpSrc).toContain('const safeFlow=flowLockedOut?null:detail')
  expect(wpSrc).toContain("b.openTask?.(n.taskId,'cluskit-worker-projection')")
  expect(wpSrc).not.toContain('if(!selectedId&&list[0])setSelectedId(list[0].flowId)')
 })

 it('7) prepareDomainInquiry does not hijack real-time node/disk/health inspection even if tagged platform/investigate',()=>{
  expect(isRemoteOperationalQuery('只读实时检查 p1c8 磁盘使用与基本健康状态')).toBe(true)
  expect(isRemoteOperationalQuery('只读实时检查 p1c8 和 p1c7 磁盘使用情况')).toBe(true)
  expect(isRemoteOperationalQuery('帮我梳理平台当前可用的服务')).toBe(false)
  expect(isRemoteOperationalQuery('委托 worker 调查 MCP 连接情况')).toBe(false)

  const fakeClaim:any={
   taskId:'t1',runId:'r1',sourceSessionId:'assistant',
   business:{domain:'platform',intent:'investigate',workMode:'investigation'},
   frozenInputs:[{inputId:'i1',inputMode:'own',content:'只读实时检查 p1c8 磁盘使用与基本健康状态',materialIds:[],contextRefs:[]}],
  }
  expect(prepareDomainInquiry({} as any,fakeClaim,()=>{})).toBeUndefined()
 })

 it('8) ops-mcp keeps managed Worker inline tools compact (<=4 core + mcp_load_tools) to stay inside 131072-token task budget',()=>{
  const mcpSrc=readFileSync('packages/plugin-ops-mcp/src/index.ts','utf8')
  expect(mcpSrc).toContain('if (desired.size > (managed?12:10))')
  expect(mcpSrc).toContain('const inline=new Set(managed.filter(name=>desired.has(name)).slice(0,4))')
 })

 it('9) counts user-level active TaskFlows as 1, never hides non-ended tasks in TaskActivities, and opens full projection on Worker click',()=>{
  const actSrc=readFileSync('packages/plugin-ops-ui/client/assistant-activities.tsx','utf8')
  expect(actSrc).toContain('const activeFlowTaskIds=new Set(activeFlows.flatMap')
  expect(actSrc).toContain('!activeFlowTaskIds.has(t.id)')
  expect(actSrc).toContain('onOpen={launchProjection}')
  expect(actSrc).toContain('if(onOpen)onOpen()')

  const bubblesSrc=readFileSync('packages/plugin-ops-ui/client/assistant-bubbles.tsx','utf8')
  expect(bubblesSrc).toContain('const store=useContext(FeedbackContext)?.store')
  expect(bubblesSrc).toContain('tasksSig')

  const svcSrc=readFileSync('packages/plugin-ops-ui/src/service.ts','utf8')
  expect(svcSrc).toContain('flowRunning+Number(totals.running)')
 })

 it('10) formats readonly_worker JSON envelope into readable prompt text and keeps Worker projection free of TaskFlow clutter',()=>{
  const envelope=JSON.stringify({
   runId:'1b0eb198-5e0d-4766-9abc-937257d711ea',
   purpose:'readonly_worker',
   business:{domain:'discovery',intent:'prepare',workMode:'draft'},
   requirements:'发现 pod2 超节点 p2c[0-9] 与 p2s[0-3] 共 14 台资产',
   acceptanceCriteria:'确认所有设备可达且无异常',
   answers:[{question_id:'q1',answer:'包含带外地址'}],
   excludedTargets:['p2c9'],
  })
  const formatted=formatWorkerPromptText(envelope)
  expect(formatted).toContain('发现 pod2 超节点 p2c[0-9] 与 p2s[0-3] 共 14 台资产')
  expect(formatted).toContain('验收标准：确认所有设备可达且无异常')
  expect(formatted).toContain('补充回答：包含带外地址')
  expect(formatted).toContain('已剔除目标：p2c9')
  expect(formatted).not.toContain('readonly_worker')
  expect(formatWorkerPromptText('普通用户文本')).toBe('普通用户文本')
  expect(formatWorkerPromptText('{"foo":"bar"}')).toBe('{"foo":"bar"}')

  const dockSrc=readFileSync('packages/plugin-ops-ui/client/dock.tsx','utf8')
  expect(dockSrc).toContain('text.cluskit-worker-envelope')
  expect(dockSrc).toContain('formatWorkerPromptText')

  const wpSrc=readFileSync('packages/plugin-ops-ui/client/worker-projection-tab.tsx','utf8')
  expect(wpSrc).toContain('cluskit-wp-lineage-bar')
  expect(wpSrc).toContain('cluskit-wp-chat-host')
  expect(wpSrc).not.toContain('会话任务流切换')
  expect(wpSrc).not.toContain('剔除失败并继续')
 })

 it('11) projects TaskFlows and standalone Tasks into native DSH SessionPanelActivityItems',()=>{
  const opened:string[]=[]
  const tasks=[
   {
    id:'t-flow-1',title:'发现超节点',status:'completed',reason:'completed',
    controlIntent:'run' as const,controlRevision:1,revision:1,anchorTurnId:null,updatedAt:1000,children:[],
   },
   {
    id:'t-failed',title:'纳管 pod2',status:'interrupted',reason:'run_failed',
    controlIntent:'run' as const,controlRevision:1,revision:2,anchorTurnId:null,updatedAt:2000,
    worker:{state:'failed',summary:'Worker 未完成本次认知段（turn）：SessionHandleClosedError'},
    children:[],
   },
   {
    id:'t-running',title:'核查 POD1 基线',status:'active',reason:'running',
    controlIntent:'run' as const,controlRevision:1,revision:1,anchorTurnId:null,updatedAt:3000,
    children:[],
   },
  ]
  const flows=[
   {
    flowId:'f1',sessionId:'s1',title:'发现 pod2 超节点并纳管',pattern:'serial',status:'waiting_user',
    nodes:[
     {nodeKey:'n1',title:'资产发现',taskId:'t-flow-1',status:'completed'},
     {nodeKey:'n2',title:'纳管确认',taskId:null,status:'waiting_user'},
    ],
    edges:[{fromNodeKey:'n1',toNodeKey:'n2'}],
   } as any,
  ]
  const result=buildSessionActivityItems(tasks,flows,{
   openTask:t=>{opened.push(t.id)},
   onCancelFlow:async()=>true,
  })
  expect(result.map(r=>r.id)).toEqual(['flow:f1','task:t-failed','task:t-running'])
  expect(result[0]).toMatchObject({status:'attention',text:'发现 pod2 超节点并纳管',time:'1/2',action:{kind:'expand'}})
  expect(result[0]!.onStop).toBeTypeOf('function')
  expect(result[1]).toMatchObject({status:'failed',text:'纳管 pod2',time:2000,action:{kind:'expand'}})
  expect(result[1]!.details?.description).toContain('执行请求时发生错误，本次执行未完成。')
  expect(result[2]).toMatchObject({status:'running',text:'核查 POD1 基线',time:3000,action:{kind:'goto'}})
  if(result[2]!.action?.kind==='goto')result[2]!.action.onClick()
  expect(opened).toEqual(['t-running'])
 })
})
