import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { Session } from '@deepseek-ai/dsh-session'
import { TaskControl } from './control.ts'
import { openStore } from './inspect.ts'
import { backup } from './backup.ts'
import { restore, releaseQuarantine } from './restore.ts'
import { OpsDatabase } from './db.ts'
import { openRuntimeStore, type ControlPlane } from './control-plane.ts'
export {openRuntimeStore,type ControlPlane}

export { TaskControl, OpsDatabase, openStore }
export interface OpsStore {
  controlPlane?:ControlPlane
  readTx:OpsDatabase['readTx']
  writeTx:OpsDatabase['writeTx']
  onWriteCommit?:OpsDatabase['onWriteCommit']
  getRuntimeState:OpsDatabase['getRuntimeState']
  releaseQuarantine:(generation:number,note:string)=>ReturnType<typeof releaseQuarantine>
  tasks:TaskControl
}
declare module '@deepseek-ai/cordis' {interface Context {cluskitDb:OpsStore}}
export const name='cluskit-ops-store'
export function apply(ctx:Context, config:{offline?:boolean}={}){
  if(config.offline){
    const args=ctx.get('cmdlineArgs'), ready=ctx.get('appReady'), exit=ctx.get('appExit')
    if(!args||!ready||!exit)throw new Error('offline command needs a DSH launcher')
    ctx.effect(()=>ready.onReady(()=>{
      try{
        const [action,path,...rest]=args.get(),home=resolveDshHome()
        if(!path||rest.length||!['backup','restore'].includes(action??''))throw new Error('usage: dsh cluskit backup|restore <archive-directory>')
        console.log(JSON.stringify(action==='backup'?backup(home,path):restore(home,path)));exit(0)
      }catch(e){console.error('cluskit:',e instanceof Error?e.message:String(e));exit(1)}
    }))
    return
  }
  const store=openRuntimeStore(resolveDshHome(),'ui',(db,role)=>new TaskControl(db,role==='ui').recoverAfterRestart())
  ctx.effect(()=>()=>store.close())
  const db=store.db, tasks=new TaskControl(db,store.controlPlane.role==='ui')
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
  ctx.provide('cluskitDb',{controlPlane:store.controlPlane,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),onWriteCommit:db.onWriteCommit.bind(db),getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:(g,n)=>releaseQuarantine(db,g,n),tasks})
}

export { backup, readManifest, type OfflineStoreGuard } from './backup.ts'
export { acquireStoreOwner } from './inspect.ts'
export { disjoint } from './archive-files.ts'
export { restore, originalLookup, assertDispatchAllowed, releaseQuarantine } from './restore.ts'

export { publicToolName, saveConnectionIdentity, ensureToolComponent } from './mcp-names.ts'
export { formatOpsError, lookupOpsError, findOpsError, opsErrorCatalog } from './error-catalog.ts'
export { riskTier, type McpRisk, type McpToolMode } from './mcp-risk.ts'
