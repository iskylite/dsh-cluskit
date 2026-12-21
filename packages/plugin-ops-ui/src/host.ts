import {randomUUID} from 'node:crypto'
import {prepareWorkspace} from './private-workspace.ts'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId,type SessionHeader} from '@deepseek-ai/dsh-session'
import type {Agent,ModelSelection} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import {types} from 'node:util'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-ops-store'
import {assistantId,assertAssistant,assertNotQuarantined,beginPolicyTurn,decodeRoute,policyState,seedPolicy} from './policy.ts'
import {OpsUiService} from './service.ts'
import {UiChangeBus} from './ui-change-bus.ts'
import type {TaskChild} from './contract.ts'
import {installAssistantAdmission} from './assistant-admission.ts'
import {installAssistantWorkers} from './assistant-workers.ts'
import {createLegacyFollowupWaker} from './legacy-followups.ts'
import {currentAssistantIn} from '@cluskit/plugin-ops-store'
interface TurnModel {turn:number;route:ModelSelection|null}
const sameRoute=(a:ModelSelection,b:ModelSelection)=>a.provider===b.provider&&a.model===b.model&&a.reasoningEffort===b.reasoningEffort
/** Desktop can load an independently packaged copy of the exact same DSH
 * contract. Prototype identity is not stable across those two module graphs. */
export function isMissingAssistantTimeline(error:unknown):boolean{
 return types.isNativeError(error)&&error.name==='SessionQueryError'&&
   Object.getOwnPropertyDescriptor(error,'code')?.value==='SESSION_QUERY_SESSION_NOT_FOUND'
}
// A cwd gives the assistant private storage without adding a DSH workspace
// or a reusable blank to the user's selected workspace.
async function privateWorkspace(){
 return prepareWorkspace(['cluskit','workspaces','assistant'],'untrusted_assistant_workspace')
}
export function installOpsUiHost(ctx:Context,options:{onDisplayBound?:(sessionId:string)=>Promise<void>}={}){
 const db=ctx.cluskitDb
 const authorized=()=>db.readTx(assistantId)
 const nativeDefault=()=>ctx.get('agentDefaultModel')?.currentSelection()
 const currentTurns=new WeakMap<Agent,TurnModel>()
 let opening:Promise<{sessionId:string;workspaceId?:string}>|undefined,replacing=false,closed=false
 const childRecords=new Map<string,{taskId:string;item:TaskChild}>()
 // A live child is classified only when its actual parent and still-open Turn
 // match a persisted task edge, never from a child title or display text.
 const changeBus=new UiChangeBus()
 const service=new OpsUiService(db,taskId=>[...childRecords.values()].filter(c=>c.taskId===taskId).map(c=>c.item),Date.now,changeBus)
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
   const upgradeUntouchedLimits=(tx:Parameters<typeof seedPolicy>[0])=>{
    tx.prepare('UPDATE runtime_limits SET model_slots=6,max_resident=6,max_calls=500,max_tokens=100000000 WHERE singleton=1 AND revision=1 AND model_slots=2 AND max_resident=3 AND max_calls=8 AND max_tokens=131072').run()
   }
   if(header){
    if(db.readTx(tx=>{assertAssistant(tx,sid);return !!tx.prepare('SELECT 1 FROM runtime_limits WHERE singleton=1 AND revision=1 AND model_slots=2 AND max_resident=3 AND max_calls=8 AND max_tokens=131072').get()})){
     db.writeTx(tx=>{assertAssistant(tx,sid);upgradeUntouchedLimits(tx)})
    }
    const registered=existingWorkspace()
    // Preserve previous installations' group membership and user-defined titles.
    return registered?{sessionId,workspaceId:registered.id}:{sessionId}
   }
   verify()
   if(!sid.startsWith('session-cluskit-'))throw Error('assistant_timeline_unavailable')
   const cwd=await privateWorkspace()
   verify()
   const created=await ctx.sessionController.create({sessionId,cwd})
   if(created.sessionId!==sessionId)throw Error('assistant_identity_changed')
   db.writeTx(tx=>{assertAssistant(tx,sid);assertNotQuarantined(tx);seedPolicy(tx,undefined,Date.now());upgradeUntouchedLimits(tx)})
   return {sessionId}
  }
  opening=run().then(result=>{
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
   const cwd=await privateWorkspace()
   const sessionId=SessionId('session-cluskit-'+randomUUID())
   const created=await ctx.sessionController.create({sessionId,cwd})
   if(created.sessionId!==sessionId)throw Error('assistant_identity_changed')
   if(!stillIdle())throw Error('assistant_rebind_busy')
   verify()
   const binding=ctx.opsMcp.rebindAssistant(expected,sessionId,Number(agent.session.seq),{expectedRevision:expectedBindingRevision,requestKey})
   await admission.project(sessionId).catch(()=>ctx.logger.warn('Cluskit display binding is saved; timeline projection remains pending'))
   await options.onDisplayBound?.(sessionId).catch(()=>ctx.logger.warn('Cluskit display binding is saved; card projection remains pending'))
   return {sessionId,previousSessionId:expected,assistantId:binding.assistantId,bindingRevision:binding.revision,duplicate:binding.duplicate}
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
  childRecords.set(info.runId,{taskId:task,item:{id:randomUUID(),label:'子智能体',kind:'subagent',status:'running',startedAt:Date.now()}})
  while(childRecords.size>256){const key=childRecords.keys().next().value;if(key===undefined)break;childRecords.delete(key)}
 })
 ctx.on('subagent/end',info=>{
  const found=childRecords.get(info.runId)
  if(found){
   found.item.status=info.stopReason==='completed'?'completed':'ended'
   found.item.endedAt=Date.now()
  }
 })
 const legacyFollowups=createLegacyFollowupWaker(ctx,{isClosed:()=>closed,isReplacing:()=>replacing})
 ctx.effect(()=>()=>{closed=true;childRecords.clear();legacyFollowups.clear()})
 return {changeBus,service,admission,workers,openAssistant,rebindAssistant,wakeFollowup:(sessionId:string)=>{
  legacyFollowups.wakeLegacyFollowup(sessionId)
 }}
}
export type OpsUiHost=ReturnType<typeof installOpsUiHost>
