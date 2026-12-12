import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId,type SessionHeader} from '@deepseek-ai/dsh-session'
import type {Agent,ModelSelection} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import {types} from 'node:util'
import type {Workspace} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-ops-store'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {createUserMessage} from '@deepseek-ai/dsh-llm'
import {assistantId,assertAssistant,assertNotQuarantined,beginPolicyTurn,decodeRoute,policyState,seedPolicy} from './policy.ts'
import {OpsUiService} from './service.ts'
import type {TaskChild} from './contract.ts'
import {installAssistantAdmission} from './assistant-admission.ts'
import {installAssistantWorkers} from './assistant-workers.ts'
import {currentAssistantIn} from '@cluskit/plugin-ops-store'

declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap {
 'cluskit-followup-wake': {kind:'cluskit-followup-wake'}
}}
interface TurnModel {turn:number;route:ModelSelection|null}
const sameRoute=(a:ModelSelection,b:ModelSelection)=>a.provider===b.provider&&a.model===b.model&&a.reasoningEffort===b.reasoningEffort
/** Desktop can load an independently packaged copy of the exact same DSH
 * contract. Prototype identity is not stable across those two module graphs. */
export function isMissingAssistantTimeline(error:unknown):boolean{
 return types.isNativeError(error)&&error.name==='SessionQueryError'&&
   Object.getOwnPropertyDescriptor(error,'code')?.value==='SESSION_QUERY_SESSION_NOT_FOUND'
}
/** 助手工作区的显示标题；侧栏对每个 workspace 实体都渲染一行分组，标题就是用户看到的分组名。 */
const assistantWorkspaceTitle='运维助手'
/** 旧版本给助手分组用的标题；它们只由本插件写过，所以见到就能安全改名。 */
const retiredAssistantWorkspaceTitles=new Set(['运维工作区','个人运维助手'])
/** 助手专属目录相对 DSH_HOME 的路径分段，建目录与算路径共用。 */
const assistantSegments=['cluskit','workspaces','assistant']
/** 助手专属目录的规范路径；只拼路径，不创建目录，DSH_HOME 还不存在时返回 undefined。 */
const assistantDirectory=()=>realpath(resolveDshHome()).then(home=>join(home,...assistantSegments),()=>undefined)
/**
 * 把已有助手分组就地改名，不再新建实体。
 * 只改两种工作区：助手专属目录上的实体，以及标题仍是本插件旧标题的实体。
 * 修复历史未分组助手时 cwd 来自会话 header，可能落在用户自有目录，
 * 那种工作区若已被用户改过名就保持原样。
 * @param workspace - 已存在的工作区实体。
 */
async function retireAssistantTitle(workspace:Workspace){
 if(workspace.title===assistantWorkspaceTitle)return
 if(!retiredAssistantWorkspaceTitles.has(workspace.title)&&workspace.path!==await assistantDirectory())return
 await workspace.setTitle(assistantWorkspaceTitle)
}
/**
 * 复用助手目录上已有的工作区，只在确实不存在时创建，避免同一目录堆出多行分组。
 * @param ctx - 宿主上下文，读取 workspaceRegistry。
 * @param path - 助手工作区的绝对目录。
 * @returns 已存在或新建的助手工作区。
 */
async function assistantWorkspace(ctx:Context,path:string){
 const registry=ctx.workspaceRegistry
 // 目录已消失时 resolveByPath 拒绝，沿用 create 抛出的同一个不可用错误。
 const existing=await registry.resolveByPath(path).catch(()=>undefined)
 if(!existing)return registry.create(path,assistantWorkspaceTitle)
 await retireAssistantTitle(existing)
 return existing
}
async function privateWorkspace(){
 let path=await realpath(resolveDshHome())
 for(const part of assistantSegments){
  path=join(path,part)
  try{await mkdir(path,{mode:0o700})}catch(e){if(typeof e!=='object'||e===null||!('code' in e)||e.code!=='EEXIST')throw e}
  const st=await lstat(path)
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path||(process.getuid&&st.uid!==process.getuid())||(st.mode&0o022)!==0)
   throw Error('untrusted_assistant_workspace')
 }
 return path
}
export function installOpsUiHost(ctx:Context,options:{onDisplayBound?:(sessionId:string)=>Promise<void>}={}){
 const db=ctx.cluskitDb,splitUi=db.controlPlane?.role==='ui'
 const authorized=()=>db.readTx(assistantId)
 const nativeDefault=()=>ctx.get('agentDefaultModel')?.currentSelection()
 const currentTurns=new WeakMap<Agent,TurnModel>()
 let opening:Promise<{sessionId:string;workspaceId?:string}>|undefined,replacing=false,closed=false
 const childRecords=new Map<string,{taskId:string;item:TaskChild}>()
 // A live child is classified only when its actual parent and still-open Turn
 // match a persisted task edge, never from a child title or display text.
 const service=new OpsUiService(db,taskId=>[...childRecords.values()].filter(c=>c.taskId===taskId).map(c=>c.item))
 const admission=installAssistantAdmission(ctx)
 const workers=installAssistantWorkers(ctx,{onOutput:sessionId=>{void admission.project(sessionId).catch(()=>{})}})
 function openAssistant(){
  if(opening)return opening
  const run=async()=>{
   let sid=authorized()
   if(!sid){
    db.readTx(assertNotQuarantined)
    sid='session-cluskit-'+randomUUID()
    // Reserve one durable identity before starting filesystem/session work.
    ctx.opsMcp.bindAssistant(sid)
   }
   const sessionId=SessionId(sid)
   const verify=()=>db.readTx(tx=>{assertAssistant(tx,sid);assertNotQuarantined(tx)})
   const existingWorkspace=()=>ctx.get('workspaceRegistry')?.list().find(w=>w.sessionIds.includes(sessionId))
   const assertHeader=(header:SessionHeader,inherited:number)=>{
    if(header.id!==sessionId||header.isSeeded||header.origin||header.parentSession||inherited!==0)throw Error('invalid_assistant_timeline')
   }
   let header:SessionHeader|undefined
   const resident=ctx.sessions.get(sessionId)
   if(resident){header=resident.header;assertHeader(header,resident.inheritedEventCount)}
   else{
    try{
     // A persisted native timeline can be navigated without claiming its
     // writer. Native conversation send still acquires/validates the lease.
     using observed=await ctx.sessionQuery.observeSession(sessionId,{projectionMode:'none'})
     assertHeader(observed.header,observed.inheritedEventCount)
     header=observed.header
    }catch(error){
     if(!isMissingAssistantTimeline(error))throw error
    }
   }
   if(header){
    db.readTx(tx=>assertAssistant(tx,sid))
    const registered=existingWorkspace()
    // Isolation permits inspecting the timeline, never repairing its workspace or title.
    if(db.getRuntimeState().recovery_quarantine!==0)return registered?{sessionId,workspaceId:registered.id}:{sessionId}
    if(registered){
     await retireAssistantTitle(registered)
     return {sessionId,workspaceId:registered.id}
    }
    // Repair older ungrouped assistant without acquiring its Session log writer.
    const cwd=header.cwd
    if(!cwd)throw Error('assistant_workspace_unavailable')
    verify()
    const workspace=await assistantWorkspace(ctx,cwd)
    verify()
    await workspace.attachSession(sessionId)
    return {sessionId,workspaceId:workspace.id}
   }
   verify()
   if(!sid.startsWith('session-cluskit-'))throw Error('assistant_timeline_unavailable')
   const cwd=await privateWorkspace()
   verify()
   const workspace=await assistantWorkspace(ctx,cwd)
   verify()
   const created=await ctx.sessionController.create({sessionId,workspaceId:workspace.id})
   if(created.sessionId!==sessionId)throw Error('assistant_identity_changed')
   db.writeTx(tx=>{assertAssistant(tx,sid);assertNotQuarantined(tx);seedPolicy(tx,undefined,Date.now())})
   return {sessionId,workspaceId:workspace.id}
  }
  opening=run().then(result=>{
   attachFollowups(result.sessionId)
   // Reopening retries only the output projection. Pending cognitive work
   // needs a fresh owner admission/retry, never a surprise model dispatch.
   void admission.project(result.sessionId).catch(()=>{})
   void options.onDisplayBound?.(result.sessionId).catch(()=>ctx.logger.warn('Cluskit card projection remains pending'))
   return result
  }).finally(()=>{opening=undefined})
  return opening
 }
 async function rebindAssistant(expected:string,expectedBindingRevision:number,requestKey:string){
  const identity=db.assistantIdentity
  if(!identity)throw Error('assistant_identity_unavailable')
  // Read an exact original receipt before sampling a new cutoff or creating
  // a Session. A historical receipt never rolls the current binding back.
  const replay=identity.rebindReceipt({sessionId:expected,expectedRevision:expectedBindingRevision,requestKey})
  if(replay){
   const workspace=ctx.get('workspaceRegistry')?.list().find(w=>w.sessionIds.includes(SessionId(replay.targetSessionId)))
   if(identity.current()?.displaySessionId===replay.targetSessionId){
    await admission.project(replay.targetSessionId).catch(()=>ctx.logger.warn('Cluskit timeline projection remains pending'))
    await options.onDisplayBound?.(replay.targetSessionId).catch(()=>ctx.logger.warn('Cluskit card projection remains pending'))
   }
   return {sessionId:replay.targetSessionId,...workspace?{workspaceId:workspace.id}:{},previousSessionId:expected,assistantId:replay.binding.assistantId,bindingRevision:replay.binding.revision,duplicate:true}
  }
  if(replacing||opening)throw Error('assistant_rebind_busy')
  replacing=true
  try{
   const verify=()=>db.readTx(tx=>{assertAssistant(tx,expected);assertNotQuarantined(tx);if(currentAssistantIn(tx)?.revision!==expectedBindingRevision)throw Error('assistant_binding_conflict')})
   verify()
   const old=await ctx.sessionController.resolveAgent(SessionId(expected))
   if('error' in old)throw Error('assistant_timeline_unavailable')
   const {agent}=old
   if(agent.id!==expected||agent.session.header.id!==expected||agent.session.header.isSeeded||agent.session.header.origin||agent.session.header.parentSession||agent.session.inheritedEventCount!==0)throw Error('invalid_assistant_timeline')
   const stillIdle=()=>agent.status==='idle'&&!agent.inbox.nextTurn.length&&!agent.inbox.nextStep.length
   if(!stillIdle())throw Error('assistant_rebind_busy')
   const workspace=await assistantWorkspace(ctx,await privateWorkspace())
   const sessionId=SessionId('session-cluskit-'+randomUUID())
   const created=await ctx.sessionController.create({sessionId,workspaceId:workspace.id})
   if(created.sessionId!==sessionId)throw Error('assistant_identity_changed')
   if(!stillIdle())throw Error('assistant_rebind_busy')
   verify()
   const binding=ctx.opsMcp.rebindAssistant(expected,sessionId,Number(agent.session.seq),{expectedRevision:expectedBindingRevision,requestKey})
   attachFollowups(sessionId)
   await admission.project(sessionId).catch(()=>ctx.logger.warn('Cluskit display binding is saved; timeline projection remains pending'))
   await options.onDisplayBound?.(sessionId).catch(()=>ctx.logger.warn('Cluskit display binding is saved; card projection remains pending'))
   return {sessionId,workspaceId:workspace.id,previousSessionId:expected,assistantId:binding.assistantId,bindingRevision:binding.revision,duplicate:binding.duplicate}
  }finally{replacing=false}
 }
 // AgentLoop opens turn/start, commits its inbox claim, emits inbox/claimed
 // synchronously, THEN captures model.current() for pre-step. The native
 // session/event publication itself forbids a reentrant model/selection append.
 ctx.on('agent/inbox/claimed',({agent,turn,message})=>{
  if(message.source.kind==='cluskit-card-offer'||agent.id!==authorized())return
  const session=agent.session
  if(session.header.isSeeded||session.header.parentSession||session.header.origin||currentTurns.get(agent)?.turn===turn)return
  currentTurns.set(agent,{turn,route:null}) // fail closed on an exception
  try{
   // Session acceptance is not task admission. Never seed or consume
   // a pending policy for a claim that pre-step must reject.
   if(!db.tasks.isBound(agent.id,turn)){
    // DSH requires a selection *before* pre-step, even for a rejection.
    // Older agents without one may reuse only an existing active/default
    // selection. Leave the frame closed: this is not permission to send.
    if(!agent.model.current()){
     const active=db.readTx(tx=>{assertAssistant(tx,session.id);assertNotQuarantined(tx);return policyState(tx).active})
     const selection=decodeRoute(active.mode==='single_model'?active.worker:active.router)??nativeDefault()
     if(selection)agent.model.select(selection)
    }
    return
   }
   // A legacy task binding does not authorize importing a native model.
   const frozen=db.writeTx(tx=>beginPolicyTurn(tx,session.id,turn,undefined,Date.now()))
   const defaults=frozen.route?nativeDefault():undefined
   const route=frozen.route
    ? (frozen.route.reasoningEffort===undefined&&defaults?.provider===frozen.route.provider&&defaults.model===frozen.route.model?defaults:frozen.route):null
   if(route)agent.model.select(route)
   currentTurns.set(agent,{turn,route})
  }catch(error){ctx.logger.warn('Cluskit could not admit the next model policy',error)}
 })
 ctx.on('agent/pre-step',async({agent,turn,modelSelection},next)=>{
  if(agent.id!==authorized())return next()
  // The personal assistant's unbound native composer is retired. Cognitive
  // input must first enter the durable public admission API; legacy bound
  // followups alone retain their exact task/control guard until P2 migration.
  if(!db.tasks.isBound(agent.id,turn))return {kind:'reject'}
  const frame=currentTurns.get(agent)
  if(!frame||frame.turn!==turn||!frame.route||!sameRoute(frame.route,modelSelection))return {kind:'reject'}
  return next()
 })
 ctx.on('subagent/start',info=>{
  if(info.parentSessionId!==authorized())return
  const a=ctx.agents.get(info.parentSessionId)
  if(!a)return
  const edge=ctx.agents.turnBoundaryOf(a.session)
  if(edge.openTurnStartSeq===null)return
  const task=db.readTx(tx=>tx.prepare('SELECT task_id FROM task_turns WHERE session_id=? AND turn=?').get(a.id,edge.lastTurn)?.task_id)
  if(typeof task!=='string')return
  childRecords.set(info.runId,{taskId:task,item:{id:info.id,label:'子智能体',kind:'subagent',status:'running'}})
  while(childRecords.size>256){const key=childRecords.keys().next().value;if(key===undefined)break;childRecords.delete(key)}
 })
 ctx.on('subagent/end',info=>{
  const found=childRecords.get(info.runId)
  if(found)found.item.status=info.stopReason==='completed'?'completed':'ended'
 })
 type Tx=Parameters<Parameters<typeof db.readTx>[0]>[0]
 function eligibleFollowup(tx:Tx,sessionId:string,next?:number){
  if(assistantId(tx)!==sessionId||tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return
  const policy=policyState(tx).effectiveNext
  if(policy.mode==='deterministic_only'||!decodeRoute(policy.worker)||policy.mode==='staged_routing'&&!decodeRoute(policy.router))return
  if(next!==undefined&&tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(sessionId,next))return
  const task=tx.prepare(`SELECT t.id,t.revision,t.control_revision FROM tasks t JOIN task_followups f ON f.task_id=t.id
    WHERE t.session_id=? AND t.status='active' AND t.control_intent='run' AND f.state='queued' AND f.expected_revision=t.revision
    AND (f.expected_control_revision=t.control_revision OR (f.expected_control_revision=t.control_revision-1 AND EXISTS
      (SELECT 1 FROM control_records r WHERE r.task_id=t.id AND r.intent='run' AND r.control_revision=t.control_revision)))
    ORDER BY f.created_at,f.rowid LIMIT 1`).get(sessionId)
  if(typeof task?.id!=='string'||typeof task.revision!=='number'||typeof task.control_revision!=='number')return
  const rows=tx.prepare(`SELECT f.material_ids_json FROM task_followups f WHERE f.task_id=? AND f.state='queued' AND f.expected_revision=?
    AND (f.expected_control_revision=? OR (f.expected_control_revision=?-1 AND EXISTS
      (SELECT 1 FROM control_records r WHERE r.task_id=f.task_id AND r.intent='run' AND r.control_revision=?)))`)
    .all(task.id,task.revision,task.control_revision,task.control_revision,task.control_revision)
  const materials=new Set<string>()
  for(const row of rows){
   const values:unknown=JSON.parse(String(row.material_ids_json))
   if(!Array.isArray(values))return
   for(const id of values){if(typeof id!=='string')return;materials.add(id)}
  }
  if(!rows.length||materials.size>4)return
  for(const id of materials)if(!tx.prepare('SELECT 1 FROM materials WHERE material_id=? AND session_id=?').get(id,sessionId))return
  return {taskId:task.id,controlRevision:task.control_revision,materials:[...materials]}
 }
 const pumps=new Set<Agent>()
 function wakeFollowup(sessionId:string){
  const a=ctx.agents.get(SessionId(sessionId))
  if(!a||pumps.has(a)||closed||replacing)return
  const {header,inheritedEventCount}=a.session
  if(header.id!==sessionId||header.isSeeded||header.parentSession||header.origin||inheritedEventCount!==0)return
  pumps.add(a)
  void a.whenIdle().then(()=>{
   if(closed||replacing||ctx.agents.get(a.id)!==a||a.status!=='idle'||a.inbox.nextTurn.length||a.inbox.nextStep.length)return
   const next=ctx.agents.turnBoundaryOf(a.session).lastTurn+1
   if(!db.readTx(tx=>eligibleFollowup(tx,sessionId,next)))return
   // Take the exact turn under a write lock and recheck the selected policy,
   // authority, revisions and same-session material against peer commits.
   const bound=db.writeTx(tx=>{
    const queued=eligibleFollowup(tx,sessionId,next)
    if(!queued)return false
    tx.prepare("INSERT INTO task_turns VALUES(?,?,?,?,'bound',NULL)").run(sessionId,next,queued.taskId,queued.controlRevision)
    if(queued.materials.length)tx.prepare('INSERT INTO rsi_turn_inputs VALUES(?,?,?,?,?,?)')
     .run(sessionId,next,queued.taskId,'[]',JSON.stringify(queued.materials),Date.now())
    return true
   })
   if(!bound)return
   a.followup(createUserMessage({content:[{type:'text',text:'继续已绑定的事项。'}],source:{kind:'cluskit-followup-wake'}}))
  }).catch(error=>{ctx.logger.warn('Cluskit followup remains queued',error)}).finally(()=>pumps.delete(a))
 }
 // A database notification never opens a timeline or calls a model itself.
 // Only explicitly opened/rebound assistants can resume a cold writer, and
 // only for an already queued, currently admissible turn.
 let selectedFollowups:string|undefined,checkQueued=false,allowResume=false
 const resolving=new Set<string>()
 async function checkFollowups(sessionId:string,resume:boolean){
  if(closed||replacing||selectedFollowups!==sessionId)return
  if(!db.readTx(tx=>eligibleFollowup(tx,sessionId)))return
  if(!ctx.agents.get(SessionId(sessionId))){
   if(!resume||resolving.has(sessionId))return
   resolving.add(sessionId)
   try{
    const reopened=await ctx.sessionController.resolveAgent(SessionId(sessionId))
    if('error' in reopened)throw Error('assistant_timeline_unavailable')
   }finally{resolving.delete(sessionId)}
  }
  if(!closed&&selectedFollowups===sessionId)wakeFollowup(sessionId)
 }
 function scheduleFollowups(resume=false){
  if(closed||!selectedFollowups)return
  allowResume ||= resume
  if(checkQueued)return
  checkQueued=true
  queueMicrotask(()=>{
   checkQueued=false
   const sessionId=selectedFollowups,mayResume=allowResume
   allowResume=false
   if(!closed&&sessionId)void checkFollowups(sessionId,mayResume)
    .catch(error=>{if(!closed)ctx.logger.warn('Cluskit followup remains queued',error)})
  })
 }
 function attachFollowups(sessionId:string){
  if(!splitUi)return
  selectedFollowups=sessionId
  scheduleFollowups(true)
 }
 const subscribe=db.onWriteCommit
 if(splitUi&&subscribe)ctx.effect(()=>subscribe.call(db,()=>{scheduleFollowups()}),'Cluskit: observe followup queue notifications')
 ctx.effect(()=>()=>{closed=true;childRecords.clear();pumps.clear()})
 return {service,admission,workers,openAssistant,rebindAssistant,wakeFollowup:(sessionId:string)=>{
  // An owner RPC has explicitly submitted or resumed a queued followup.
  if(splitUi&&sessionId===selectedFollowups)scheduleFollowups(true)
  else wakeFollowup(sessionId)
 }}
}
export type OpsUiHost=ReturnType<typeof installOpsUiHost>
