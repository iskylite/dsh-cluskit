import type {Agent} from '@deepseek-ai/dsh-agent'
import type {Context} from '@deepseek-ai/cordis'
import type {AssistantInput} from '@cluskit/plugin-ops-store'
import {conversationText,createStreamSanitizer,guardedMaterialText,publicReplyHeader,type StreamChannel} from './stream-sanitizer.ts'

export {conversationText,guardedMaterialText}

export function canPreview(inputs:readonly AssistantInput[],_hasQuestions=false){
 const input=inputs[0]
 if(inputs.length!==1||!input||input.taskId||input.parentInputId)return false
 const text=input.content.trim()
 return text.length>0&&conversationText(text,48*1024)
}

/** Only a single explicit, tool-free attempt may publish incrementally.
 * Native ids, reasoning, block-end payloads and tool arguments never cross
 * this boundary. A terminal frame is not a durable business decision. */
export function observePublicReply(ctx:Context,agent:Agent,eligible:boolean,begin:()=>StreamChannel){
 let attempt:string|undefined,index=0,channel:StreamChannel|undefined,closed=false,ended=false
 const sanitizer=createStreamSanitizer({
  stripPublicHeader:true,
  onEmit:delta=>{
   try{
    channel??=begin()
    channel.append(delta)
   }catch{cancel()}
  },
  onCancel:()=>{
   closed=true
   channel?.cancel()
   channel=undefined
  },
 })
 function cancel(){
  closed=true
  sanitizer.cancel()
  channel?.cancel()
  channel=undefined
 }
 const unsubscribe=eligible?ctx.on('agent/assistant-stream',event=>{
  if(closed||event.agent!==agent)return
  const frame=event.frame
  if(frame.type==='start'){
   if(attempt!==undefined)return cancel()
   attempt=frame.attemptId
   return
  }
  if(ended||frame.attemptId!==attempt)return
  if(frame.index<index)return
  if(frame.index!==index)return cancel()
  if(frame.type==='end'){
   ended=true
   if(frame.outcome.kind!=='committed'||frame.outcome.eventType!=='assistant/message')cancel()
   else sanitizer.flushSafe()
   return
  }
  index++
  const c=frame.chunk
  if(c.type==='tool-call-delta'||c.type==='block-start'&&c.blockType==='tool-call'||
   c.type==='block-end'&&c.block.type==='tool-call'||c.type==='finish'&&c.reason.kind!=='stop')return cancel()
  if(c.type!=='text-delta')return
  sanitizer.push(c.text)
 }):undefined
 return {
  read(text:string){
   const reply=text.startsWith(publicReplyHeader)?text.slice(publicReplyHeader.length).trim():text.trim()
   if(text===sanitizer.raw&&conversationText(reply)&&!sanitizer.cancelled){
    sanitizer.flushSafe()
   }else{
    cancel()
   }
   return {reply,streamed:!!channel}
  },
  finish(){channel?.finish();channel=undefined},
  [Symbol.dispose](){unsubscribe?.();cancel()},
 }
}
