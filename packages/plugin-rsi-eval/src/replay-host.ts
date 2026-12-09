import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@cluskit/plugin-ops-store'
import { hostReplayModel, ReplayEval, type CorrectionSource, type EvaluationSendGuard } from './replay-eval.ts'

/** The browser provides a pointer, never a message body, turn-nonce or evidence. */
export function installReplay(ctx:Context,privateSkillsRoot:string,guard:EvaluationSendGuard):ReplayEval {
  const getAssistantSource=async(sessionId:string,messageId:string):Promise<CorrectionSource|null>=>{
    try{
      const snapshot=await ctx.sessionQuery.readSession(SessionId(sessionId))
      const event=snapshot.events.slice(snapshot.inheritedEventCount).find(
        e=>e.type==='assistant/message'&&e.data.message.id===messageId&&e.data.interrupted!==true)
      return event?{sessionId,messageId,seq:Number(event.seq)}:null
    }catch{return null}
  }
  const svc=new ReplayEval(ctx.cluskitDb,hostReplayModel(ctx.llm,guard),privateSkillsRoot,{getAssistantSource})
  const sweep=()=>{
    try{svc.syncAccepted()}
    catch{ctx.logger.warn('RSI accepted-task evidence sweep deferred')}
  }
  // The database receipts are durable across app/controller crashes. The
  // worker does not seed candidates from guessed status or from a model.
  ctx.effect(()=>{
    const interval=setInterval(sweep,15_000)
    interval.unref()
    queueMicrotask(sweep)
    return ()=>{clearInterval(interval);svc.close()}
  })
  return svc
}
