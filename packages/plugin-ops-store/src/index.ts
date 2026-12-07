import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Session } from '@deepseek-ai/dsh-session'
import { TaskControl } from './control.ts'
import { openStore } from './inspect.ts'
import { OpsDatabase } from './db.ts'

export { TaskControl, OpsDatabase, openStore }
export interface OpsStore {
  readTx:OpsDatabase['readTx']
  writeTx:OpsDatabase['writeTx']
  getRuntimeState:OpsDatabase['getRuntimeState']
  tasks:TaskControl
}
declare module '@deepseek-ai/cordis' {interface Context {clusclawDb:OpsStore}}
export const name='clusclaw-ops-store'
export function apply(ctx:Context){
  const store=openStore(resolveDshHome(),db=>new TaskControl(db).recoverAfterRestart())
  ctx.effect(()=>()=>store.close())
  const db=store.db, tasks=new TaskControl(db)
  const ready=new WeakMap<Session,Promise<void>>()
  async function replay(session:Session){
    if(!tasks.hasSession(session.id))return
    const events=await session.readEvents(session.inheritedEventCount)
    for(const event of events)tasks.observe(session.id,event)
  }
  ctx.on('session/created',session=>{if(tasks.hasSession(session.id)){
    const p=replay(session);ready.set(session,p);return p
  }})
  ctx.on('session/event',(session,event)=>{if(tasks.hasSession(session.id))tasks.observe(session.id,event)})
  ctx.on('agent/pre-step',async({agent,turn,signal},next)=>{
    if(!tasks.isBound(agent.id,turn))return next()
    await ready.get(agent.session)
    if(signal.aborted||!tasks.check(agent.id,turn))return {kind:'reject'}
    const downstream=await next()
    if(downstream.kind==='reject'||signal.aborted)return {kind:'reject'}
    const extra=tasks.admit(agent.id,turn,()=>agent.cancel({kind:'user'},{keepInbox:true}))
    if(extra===false)return {kind:'reject'}
    return {...downstream,messages:[...downstream.messages,...extra]}
  })
  ctx.on('agent/turn-stopping',async({agent,turn})=>{
    if(tasks.isBound(agent.id,turn))await replay(agent.session)
  })
  ctx.provide('clusclawDb',{readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks})
}
