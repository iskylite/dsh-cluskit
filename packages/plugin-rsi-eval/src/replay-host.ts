import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import {bindEmbeddedExperience,assertRuntimeOwner,type OpsDatabase,type OpsStore,type RuntimeOwner} from '@cluskit/plugin-ops-store'
import { hostReplayModel, ReplayEval, syncExperienceIn, type CorrectionSource, type EvaluationSendGuard } from './replay-eval.ts'

// Process-local daemon installation only; never put the owner token on an
// RPC, an OpsStore property, a render context or a persisted profile.
const daemonOwners=new WeakMap<OpsStore,RuntimeOwner>()
const consumers=new WeakSet<RuntimeOwner>()
export function bindExperienceOwner(store:OpsStore,owner:RuntimeOwner){
  assertRuntimeOwner(owner)
  if(store.controlPlane?.role==='ui'||daemonOwners.has(store))
    throw Error('experience_consumer_not_available')
  daemonOwners.set(store,owner)
}

/** The browser provides a pointer, never a message body, turn-nonce or evidence. */
export function installReplay(ctx:Context,privateSkillsRoot:string,guard:EvaluationSendGuard,supportsPolicyRoute:(provider:string)=>boolean=()=>false):ReplayEval {
  const getAssistantSource=async(sessionId:string,messageId:string):Promise<CorrectionSource|null>=>{
    try{
      const snapshot=await ctx.sessionQuery.readSession(SessionId(sessionId))
      const event=snapshot.events.slice(snapshot.inheritedEventCount).find(
        e=>e.type==='assistant/message'&&e.data.message.id===messageId&&e.data.interrupted!==true)
      return event?{sessionId,messageId,seq:Number(event.seq)}:null
    }catch{return null}
  }
  const svc=new ReplayEval(ctx.cluskitDb,hostReplayModel(ctx.llm,guard),privateSkillsRoot,{
    getAssistantSource,supportsPolicyRoute,
    async getProjectionSession(sessionId){
      try{return await ctx.sessionQuery.readSession(SessionId(sessionId))}
      catch{return null}
    },
  })
  const store=ctx.cluskitDb
  if(!daemonOwners.has(store))bindEmbeddedExperience(store,bindExperienceOwner)
  const owner=daemonOwners.get(store)
  const sweep=()=>{
    try{
      if(owner){
        assertRuntimeOwner(owner)
        store.writeTx(tx=>{assertRuntimeOwner(owner);syncExperienceIn(tx,Date.now,owner)})
      }else svc.syncAccepted()
    }
    catch{ctx.logger.warn('RSI accepted-task evidence sweep deferred')}
  }
  // The database receipts are durable across app/controller crashes. The
  // worker does not seed candidates from guessed status or from a model.
  ctx.effect(()=>{
    if(ctx.cluskitDb.controlPlane?.role==='ui')return ()=>svc.close()
    if(owner&&consumers.has(owner))throw Error('experience_consumer_not_available')
    const stop=observeExperience(store,sweep)
    if(owner)consumers.add(owner)
    return ()=>{stop();if(owner)consumers.delete(owner);svc.close()}
  })
  return svc
}

function observeExperience(store:Pick<OpsStore,'onWriteCommit'>,sweep:()=>void){
  // A commit observer must not open a nested transaction. Coalesce bursts and
  // retain the durable sweep for peer writes and restarts.
  let queued:ReturnType<typeof setImmediate>|undefined
  const wake=()=>{
    queued??=setImmediate(()=>{queued=undefined;sweep()})
    return undefined
  }
  const off=store.onWriteCommit?.(wake)
  const interval=setInterval(wake,15_000)
  interval.unref()
  wake()
  return ()=>{off?.();clearInterval(interval);if(queued)clearImmediate(queued)}
}

/** Standalone split daemon only. Never attach a second observer when RSI is
 * installed by cognition. No session reader, model handle or projection. */
export function startExperienceConsumer(db:OpsDatabase,owner:RuntimeOwner,warn:()=>void){
  assertRuntimeOwner(owner)
  if(consumers.has(owner))throw Error('experience_consumer_not_available')
  db.watchPeerCommits()
  const stop=observeExperience(db,()=>{
    try{
      assertRuntimeOwner(owner)
      db.writeTx(tx=>{assertRuntimeOwner(owner);syncExperienceIn(tx,Date.now,owner)})
    }catch{warn()}
  })
  consumers.add(owner)
  let closed=false
  return {close(){
    if(closed)return
    closed=true
    stop()
    consumers.delete(owner)
  }}
}
