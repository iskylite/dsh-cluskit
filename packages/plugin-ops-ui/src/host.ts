import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId,type SessionHeader} from '@deepseek-ai/dsh-session'
import type {Agent,ModelSelection} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import {types} from 'node:util'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@clusclaw/plugin-ops-mcp'
import type {} from '@clusclaw/plugin-ops-store'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {createUserMessage} from '@deepseek-ai/dsh-llm'
import {assistantId,assertAssistant,assertNotQuarantined,beginPolicyTurn,seedPolicy} from './policy.ts'
import {OpsUiService} from './service.ts'
import type {TaskChild} from './contract.ts'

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
async function privateWorkspace(){
 let path=await realpath(resolveDshHome())
 for(const part of ['clusclaw','workspaces','assistant']){
  path=join(path,part)
  try{await mkdir(path,{mode:0o700})}catch(e){if(typeof e!=='object'||e===null||!('code' in e)||e.code!=='EEXIST')throw e}
  const st=await lstat(path)
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path||(process.getuid&&st.uid!==process.getuid())||(st.mode&0o022)!==0)
   throw Error('untrusted_assistant_workspace')
 }
 return path
}
export function installOpsUiHost(ctx:Context){
 const db=ctx.clusclawDb
 const authorized=()=>db.readTx(assistantId)
 const nativeDefault=()=>ctx.get('agentDefaultModel')?.currentSelection()
 const currentTurns=new WeakMap<Agent,TurnModel>()
 let opening:Promise<{sessionId:string;workspaceId?:string}>|undefined,closed=false
 const childRecords=new Map<string,{taskId:string;item:TaskChild}>()
 // A live child is classified only when its actual parent and still-open Turn
 // match a persisted task edge, never from a child title or display text.
 const service=new OpsUiService(db,taskId=>[...childRecords.values()].filter(c=>c.taskId===taskId).map(c=>c.item))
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
    if(registered)return {sessionId,workspaceId:registered.id}
    if(db.getRuntimeState().recovery_quarantine!==0)return {sessionId} // inspect even a legacy ungrouped timeline
    // Repair older ungrouped assistant without acquiring its Session log writer.
    const cwd=header.cwd
    if(!cwd)throw Error('assistant_workspace_unavailable')
    verify()
    const workspace=await ctx.workspaceRegistry.create(cwd,'运维工作区')
    verify()
    await workspace.attachSession(sessionId)
    return {sessionId,workspaceId:workspace.id}
   }
   verify()
   if(!sid.startsWith('session-cluskit-'))throw Error('assistant_timeline_unavailable')
   const cwd=await privateWorkspace()
   verify()
   const workspace=await ctx.workspaceRegistry.create(cwd,'运维工作区')
   verify()
   const created=await ctx.sessionController.create({sessionId,workspaceId:workspace.id})
   if(created.sessionId!==sessionId)throw Error('assistant_identity_changed')
   db.writeTx(tx=>{assertAssistant(tx,sid);assertNotQuarantined(tx);seedPolicy(tx,nativeDefault(),Date.now())})
   return {sessionId,workspaceId:workspace.id}
  }
  opening=run().finally(()=>{opening=undefined})
  return opening
 }
 // AgentLoop opens turn/start, commits its inbox claim, emits inbox/claimed
 // synchronously, THEN captures model.current() for pre-step. The native
 // session/event publication itself forbids a reentrant model/selection append.
 ctx.on('agent/inbox/claimed',({agent,turn,message})=>{
  if(message.source.kind==='cluskit-card-offer'||agent.id!==authorized())return
  const session=agent.session
  if(session.header.isSeeded||session.header.parentSession||session.header.origin||currentTurns.get(agent)?.turn===turn)return
  currentTurns.set(agent,{turn,route:null}) // fail closed on an exception
  const defaults=nativeDefault()
  try{
   const frozen=db.writeTx(tx=>beginPolicyTurn(tx,session.id,turn,defaults,Date.now()))
   const route=frozen.route
    ? (frozen.route.reasoningEffort===undefined&&defaults?.provider===frozen.route.provider&&defaults.model===frozen.route.model?defaults:frozen.route):null
   if(route)agent.model.select(route)
   currentTurns.set(agent,{turn,route})
  }catch(error){ctx.logger.warn('Cluskit could not admit the next model policy',error)}
 })
 ctx.on('agent/pre-step',async({agent,turn,modelSelection},next)=>{
  if(agent.id!==authorized())return next()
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
 const pumps=new Set<Agent>()
 function wakeFollowup(sessionId:string){
  const a=ctx.agents.get(SessionId(sessionId))
  if(!a||pumps.has(a)||closed)return
  pumps.add(a)
  void a.whenIdle().then(()=>{
   if(closed||a.id!==authorized()||a.status!=='idle'||(a.inbox.nextTurn.length||a.inbox.nextStep.length))return
   const next=ctx.agents.turnBoundaryOf(a.session).lastTurn+1
   const task=db.readTx(tx=>{
    if(tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return
    const policy=tx.prepare("SELECT mode,worker_model_ref FROM model_routing_policies WHERE is_active_assistant=1 OR policy_id='clusclaw-assistant-pending' ORDER BY is_active_assistant LIMIT 1").get()
    if(!policy||!policy.worker_model_ref||policy.mode==='deterministic_only')return
    if(tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(sessionId,next))return
    return tx.prepare(`SELECT t.id,t.control_revision FROM tasks t JOIN task_followups f ON f.task_id=t.id
      WHERE t.session_id=? AND t.status='active' AND t.control_intent='run' AND f.state='queued' AND f.expected_revision=t.revision
      AND (f.expected_control_revision=t.control_revision OR (f.expected_control_revision=t.control_revision-1 AND EXISTS
        (SELECT 1 FROM control_records r WHERE r.task_id=t.id AND r.intent='run' AND r.control_revision=t.control_revision)))
      ORDER BY f.created_at,f.rowid LIMIT 1`).get(sessionId)
   })
   if(!task)return
   // Reserve the exact turn and its same-session material selection under one
   // synchronous transaction, then wake the native inbox without duplicating
   // the stored user followup text. No external task is launched here.
   const bound=db.writeTx(tx=>{
    assertAssistant(tx,sessionId);assertNotQuarantined(tx)
    const t=tx.prepare("SELECT revision,control_revision FROM tasks WHERE id=? AND session_id=? AND status='active' AND control_intent='run'").get(task.id!,sessionId)
    if(!t||t.control_revision!==task.control_revision)return false
    const staged=tx.prepare(`SELECT f.material_ids_json FROM task_followups f WHERE f.task_id=? AND f.state='queued' AND f.expected_revision=?
      AND (f.expected_control_revision=? OR (f.expected_control_revision=?-1 AND EXISTS
        (SELECT 1 FROM control_records r WHERE r.task_id=f.task_id AND r.intent='run' AND r.control_revision=?)))`)
      .all(task.id!,t.revision!,t.control_revision!,t.control_revision!,t.control_revision!)
    const refs=[...new Set(staged.flatMap(row=>JSON.parse(String(row.material_ids_json)) as string[]))]
    if(!staged.length||refs.length>4)return false
    for(const m of refs)if(!tx.prepare('SELECT 1 FROM materials WHERE material_id=? AND session_id=?').get(m,sessionId))return false
    tx.prepare("INSERT INTO task_turns VALUES(?,?,?,?,'bound',NULL)").run(sessionId,next,task.id!,t.control_revision!)
    if(refs.length)tx.prepare('INSERT INTO rsi_turn_inputs VALUES(?,?,?,?,?,?)').run(sessionId,next,task.id!,'[]',JSON.stringify(refs),Date.now())
    return true
   })
   if(!bound)return
   a.followup(createUserMessage({content:[{type:'text',text:'继续已绑定的事项。'}],source:{kind:'cluskit-followup-wake'}}))
  }).catch(error=>{ctx.logger.warn('Cluskit followup remains queued',error)}).finally(()=>pumps.delete(a))
 }
 ctx.effect(()=>()=>{closed=true;childRecords.clear();pumps.clear()})
 return {service,openAssistant,wakeFollowup}
}
export type OpsUiHost=ReturnType<typeof installOpsUiHost>
