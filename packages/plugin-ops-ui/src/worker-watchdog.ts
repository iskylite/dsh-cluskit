import {createHash,randomUUID} from 'node:crypto'
import type {Context} from '@deepseek-ai/cordis'
import type {Agent} from '@deepseek-ai/dsh-agent'
import type {GenerateOptions} from '@deepseek-ai/dsh-llm'
import type {OpsStore,WorkerClaim} from '@cluskit/plugin-ops-store'
import {decodeRoute,policyState} from './policy.ts'

export interface WatchdogActivity{
 kind:'tool'|'text'|'stream'
 toolName?:string
 signature?:string
 timestamp?:number
}

export interface WatchdogVerdict{
 eventId:string
 kind:'stalled'|'repetitive_loop'|'long_job_heartbeat_ok'
 actionTaken:'alert_only'|'aborted'|'exempted'
 silentSec:number|null
 repeatCount:number|null
 reason:string
}

interface WindowItem{
 kind:'tool'|'text'
 sig:string
 toolName?:string
 at:number
}

function digestSig(value:string){
 return createHash('sha256').update(value).digest('hex').slice(0,16)
}

function detectLoop(window:readonly WindowItem[]):{repeatCount:number;pattern:string}|null{
 const tools=window.filter(w=>w.kind==='tool')
 if(tools.length>=4){
  const last=tools[tools.length-1]!
  let consecutive=0
  for(let i=tools.length-1;i>=0;i--){
   if(tools[i]!.sig===last.sig)consecutive++
   else break
  }
  // Defer to native @deepseek-ai/dsh-repeat-tool-reminder nudges at [3, 5, 8];
  // Watchdog escalates only if the exact same call repeats >= 9 times with zero progress.
  if(consecutive>=9){
   return {repeatCount:consecutive,pattern:`连续 ${consecutive} 次重复相同工具调用 (${last.toolName??last.sig})`}
  }
 }
 // 2-step or 3-step ping-pong cycle repeated >= 3 times (must involve >= 2 distinct calls;
 // identical single-tool repeats are handled by native repeat-tool-reminder until >= 9)
 for(const period of [2,3]){
  if(tools.length>=period*3){
   const tail=tools.slice(-period*3)
   const head=tail.slice(0,period)
   if(new Set(head.map(t=>t.sig)).size<2)continue
   let match=true
   for(let i=0;i<tail.length;i++){
    if(tail[i]!.sig!==head[i%period]!.sig){match=false;break}
   }
   if(match){
    const names=head.map(t=>t.toolName??t.sig).join(' → ')
    return {repeatCount:3,pattern:`检测到 ${period} 步工具循环 (${names}) 连续重复 3 轮`}
   }
  }
 }
 const texts=window.filter(w=>w.kind==='text')
 if(texts.length>=4){
  const last=texts[texts.length-1]!
  let same=0
  for(let i=texts.length-1;i>=0;i--){
   if(texts[i]!.sig===last.sig)same++
   else break
  }
  if(same>=4){
   return {repeatCount:same,pattern:`连续 ${same} 次输出完全相同文本且无工具进展`}
  }
 }
 return null
}

async function confirmWithWatchdogAgent(
 ctx:Context,
 modelRef:string|null,
 summary:{kind:'stalled'|'repetitive_loop';silentSec:number|null;repeatCount:number|null;reason:string;recentSteps:string[]},
){
 if(!modelRef)return null
 const route=decodeRoute(modelRef)
 if(!route)return null
 const llm=(ctx as unknown as {llm?:{prepareCall?:(opts:Record<string,unknown>,signal:AbortSignal)=>Promise<{config:Record<string,unknown>;stream:(req:GenerateOptions)=>AsyncIterable<{type:string;text?:string;block?:{type:string;text?:string}}>}>}}).llm
 if(!llm?.prepareCall)return null
 const signal=AbortSignal.timeout(20_000)
 try{
  const prepared=await llm.prepareCall({...route,maxTokens:2048,reasoningEffort:'low'},signal)
  const prompt=JSON.stringify({
   kind:summary.kind,
   silentSec:summary.silentSec,
   repeatCount:summary.repeatCount,
   hostObservation:summary.reason,
   recentSteps:summary.recentSteps.slice(-8),
  })
  const req={
   ...prepared.config,
   system:'你是 Worker 运行态 Watchdog 监控官（无任何工具）。根据主机遥测判断是否真正在停滞或死循环，仅输出一行 JSON：{"anomaly":true|false,"reason":"简短中文原因"}。若显示正常推进则为 false，否则为 true。',
   messages:[{role:'user',content:prompt}],
   tools:[],
   signal,
  } as unknown as GenerateOptions
  let raw=''
  for await(const chunk of prepared.stream(req)){
   if(chunk.type==='text-delta'&&typeof chunk.text==='string')raw+=chunk.text
   else if(chunk.type==='block-end'&&chunk.block?.type==='text'&&typeof chunk.block.text==='string'&&!raw)raw+=chunk.block.text
  }
  const match=/\{[\s\S]*\}/u.exec(raw)
  if(!match)return null
  const parsed=JSON.parse(match[0]) as {anomaly?:boolean;reason?:string}
  return {
   anomaly:typeof parsed.anomaly==='boolean'?parsed.anomaly:true,
   reason:typeof parsed.reason==='string'&&parsed.reason.trim()?parsed.reason.trim().slice(0,240):summary.reason,
  }
 }catch{
  return null
 }
}

export function createWorkerWatchdogMonitor(params:{
 ctx:Context
 store:OpsStore
 claim:WorkerClaim
 agent:Agent
 pollIntervalMs?:number
 now?:()=>number
 onAlert?:(sessionId:string)=>void
}){
 const {ctx,store,claim,agent,pollIntervalMs=10_000,now=Date.now,onAlert}=params
 let lastActivityAt=now()
 let closed=false
 let evaluating=false
 let alertedInCooldown=false
 let exemptedAt=0
 const window:WindowItem[]=[]
 const inFlightTools=new Map<string,{toolName:string;startedAt:number}>()
 const startedAt=now()

 function toolStarted(callId:string,toolName:string){
  const ts=now()
  lastActivityAt=ts
  if(callId)inFlightTools.set(callId,{toolName:toolName||'tool',startedAt:ts})
 }

 function toolFinished(callId:string){
  lastActivityAt=now()
  if(callId)inFlightTools.delete(callId)
 }

 function resolveAlertOnlyEvents(){
  try{
   const ts=now()
   store.writeTx(d=>{
    d.prepare("UPDATE watchdog_events SET action_taken='acknowledged',resolved_at=? WHERE run_id=? AND action_taken='alert_only' AND resolved_at IS NULL").run(ts,claim.runId)
   })
  }catch{/* best-effort cleanup */}
 }

 function touch(activity?:WatchdogActivity){
  const ts=activity?.timestamp??now()
  lastActivityAt=ts
  if(!activity)return
  if(activity.kind==='tool'||activity.kind==='text'){
   window.push({
    kind:activity.kind,
    sig:activity.signature?digestSig(activity.signature):digestSig(activity.toolName??activity.kind),
    ...(activity.toolName?{toolName:activity.toolName}:{}),
    at:ts,
   })
   if(window.length>16)window.splice(0,window.length-16)
   alertedInCooldown=false
   resolveAlertOnlyEvents()
  }
 }

 async function evaluateOnce():Promise<WatchdogVerdict|null>{
  if(closed||evaluating)return null
  evaluating=true
  try{
   const policy=store.readTx(d=>policyState(d).active)
   if(!policy.watchdogEnabled)return null
   const currentTs=now()
   const silentMs=currentTs-lastActivityAt
   const silentSec=Math.max(0,Math.floor(silentMs/1000))
   const loop=detectLoop(window)

   if(loop&&!alertedInCooldown){
    alertedInCooldown=true
    const modelRef=policy.watchdog??policy.worker??policy.router
    const ai=await confirmWithWatchdogAgent(ctx,modelRef,{
     kind:'repetitive_loop',
     silentSec:null,
     repeatCount:loop.repeatCount,
     reason:loop.pattern,
     recentSteps:window.map(w=>`${w.kind}:${w.toolName??w.sig}`),
    })
    if(closed)return null
    // V2 Patch 2: Never fail closed to anomaly=true when the Watchdog confirmation LLM times out or fails.
    const anomaly=ai?ai.anomaly:false
    const degraded=!ai
    const verdictReason=ai?.reason??(degraded?'Watchdog 确认模型超时或不可用，已降级为观察告警，未中止 Worker':loop.pattern)
    const actionTaken:WatchdogVerdict['actionTaken']=degraded?'alert_only':!anomaly?'exempted':policy.watchdogAction==='alert_and_abort'?'aborted':'alert_only'
    const eventId=randomUUID()
    store.writeTx(d=>{
     d.prepare(`INSERT INTO watchdog_events(event_id,task_id,run_id,session_id,kind,action_taken,silent_sec,repeat_count,evidence_json,verdict_reason,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      eventId,claim.taskId,claim.runId,claim.executionSessionId,'repetitive_loop',actionTaken,
      silentSec,loop.repeatCount,JSON.stringify({steps:window.slice(-8)}),verdictReason,currentTs,
     )
    })
    onAlert?.(claim.sourceSessionId)
    if(actionTaken==='aborted'){
     agent.cancel({kind:'hook',reason:'watchdog:repetitive_loop'} as never,{keepInbox:true})
    }
    return {eventId,kind:'repetitive_loop',actionTaken,silentSec,repeatCount:loop.repeatCount,reason:verdictReason}
   }

   if(silentMs>=(policy.watchdogSilentSec??90)*1000&&!alertedInCooldown){
    // Exempt long-running async control-plane operations whose poll heartbeat is fresh,
    // AND in-flight MCP tool calls whose outcome is still pending (outcome_unknown=1, status='timeout', duration_ms=0).
    const activeRemoteOp=store.readTx(d=>d.prepare(`SELECT operation_id,kind,remote_job_id,last_poll_at FROM ops_operations
     WHERE task_id=? AND effect_state IN ('prepared','dispatched') AND last_poll_at IS NOT NULL AND (? - last_poll_at) <= 60000
     ORDER BY last_poll_at DESC LIMIT 1`).get(claim.taskId,currentTs))
    const activeMcpCall=!activeRemoteOp?store.readTx(d=>d.prepare(`SELECT call_id,tool_name,created_at FROM mcp_connection_calls
     WHERE session_id=? AND outcome_unknown=1 AND status IN ('timeout','running','pending') AND (? - created_at) <= 86400000
     ORDER BY created_at DESC LIMIT 1`).get(claim.executionSessionId,currentTs)):undefined
    const inFlightEntry=!activeRemoteOp&&!activeMcpCall?[...inFlightTools.entries()].sort((a,b)=>a[1].startedAt-b[1].startedAt)[0]:undefined
    if(activeRemoteOp||activeMcpCall||inFlightEntry){
     if(currentTs-exemptedAt>=60_000){
      exemptedAt=currentTs
      const eventId=randomUUID()
      const reason=activeRemoteOp
       ?`远端异步作业（${String(activeRemoteOp.kind)} ${String(activeRemoteOp.remote_job_id??activeRemoteOp.operation_id)}）控制面心跳正常，豁免静默超时判定`
       :activeMcpCall
        ?`在途 MCP 工具调用（${String(activeMcpCall.tool_name)} ${String(activeMcpCall.call_id)}）仍在执行中，豁免静默超时判定`
        :`在途工具调用（${inFlightEntry![1].toolName} ${inFlightEntry![0]}）仍在执行中，豁免静默超时判定`
      store.writeTx(d=>{
       d.prepare(`INSERT INTO watchdog_events(event_id,task_id,run_id,session_id,kind,action_taken,silent_sec,repeat_count,evidence_json,verdict_reason,resolved_at,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        eventId,claim.taskId,claim.runId,claim.executionSessionId,'long_job_heartbeat_ok','exempted',
        silentSec,null,JSON.stringify(activeRemoteOp?{operationId:activeRemoteOp.operation_id}:activeMcpCall?{callId:activeMcpCall.call_id,toolName:activeMcpCall.tool_name}:{callId:inFlightEntry![0],toolName:inFlightEntry![1].toolName}),reason,currentTs,currentTs,
       )
      })
     }
     return null
    }

    alertedInCooldown=true
    const modelRef=policy.watchdog??policy.worker??policy.router
    const hostReason=`已连续 ${silentSec} 秒无工具调用与文本输出（阈值 ${policy.watchdogSilentSec}s）`
    const ai=await confirmWithWatchdogAgent(ctx,modelRef,{
     kind:'stalled',
     silentSec,
     repeatCount:null,
     reason:hostReason,
     recentSteps:window.map(w=>`${w.kind}:${w.toolName??w.sig}`),
    })
    if(closed)return null
    // V2 Patch 2: Never fail closed to anomaly=true when the Watchdog confirmation LLM times out or fails.
    const anomaly=ai?ai.anomaly:false
    const degraded=!ai
    const verdictReason=ai?.reason??(degraded?'Watchdog 确认模型超时或不可用，已降级为观察告警，未中止 Worker':hostReason)
    const actionTaken:WatchdogVerdict['actionTaken']=degraded?'alert_only':!anomaly?'exempted':policy.watchdogAction==='alert_and_abort'?'aborted':'alert_only'
    const eventId=randomUUID()
    store.writeTx(d=>{
     d.prepare(`INSERT INTO watchdog_events(event_id,task_id,run_id,session_id,kind,action_taken,silent_sec,repeat_count,evidence_json,verdict_reason,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      eventId,claim.taskId,claim.runId,claim.executionSessionId,'stalled',actionTaken,
      silentSec,null,JSON.stringify({elapsedSinceStartSec:Math.floor((currentTs-startedAt)/1000),steps:window.slice(-8)}),verdictReason,currentTs,
     )
    })
    onAlert?.(claim.sourceSessionId)
    if(actionTaken==='aborted'){
     agent.cancel({kind:'hook',reason:'watchdog:stalled'} as never,{keepInbox:true})
    }
    return {eventId,kind:'stalled',actionTaken,silentSec,repeatCount:null,reason:verdictReason}
   }

   return null
  }finally{
   evaluating=false
  }
 }

 const timer=setInterval(()=>{void evaluateOnce().catch(()=>{})},pollIntervalMs)
 timer.unref()

 return {
  touch,
  toolStarted,
  toolFinished,
  evaluateOnce,
  [Symbol.dispose](){
   closed=true
   inFlightTools.clear()
   clearInterval(timer)
   resolveAlertOnlyEvents()
  },
 }
}
