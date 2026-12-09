import {createElement,type ComponentType} from 'react'
import type {ChatNodeViewProps} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import {findOpsError,formatOpsError,lookupOpsError} from '../../plugin-ops-store/src/error-catalog.ts'

/** RPC middleware may prefix a safe code with a generic failure code. Do not echo arbitrary RPC text. */
export function opsFailureMessage(text:string):string|undefined{
 const truncated=text.slice(0,2400)
 const end=/\[([\w:-]{1,96})\](?: \(call ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\))?$/iu.exec(truncated)
 const code=end?.[1]&&lookupOpsError(end[1])?end[1]:findOpsError(truncated)
 if(!code)return undefined
 const callId=end?.[2]??/\(call ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)/i.exec(truncated)?.[1]
 const source=lookupOpsError(code)!
 // A plain RPC message can contain unreviewed command/response text. Accept
 // identifiers only from our envelope; expose allowlisted SSH diagnostic fields.
 const pair=/^「([\p{L}\d_ .@-]{1,100})(?: \/ ([\w.-]{1,128}))?」/u.exec(truncated.split(source.title+'：')[1]??'')
 const hop=/跳板机 \(jump\)|目标机 \(target\)/u.exec(truncated)?.[0]
 const endpoint=hop?/\bhost=([\da-z.:-]{1,260})(?= · |$)/iu.exec(truncated)?.[0]:undefined
 const system=hop?/\bcode=([A-Z0-9_]{1,40})(?= · |$)/u.exec(truncated)?.[0]:undefined
 const level=hop?/\blevel=(client-(?:socket|authentication|ssh|timeout)|protocol|handshake)(?= · |$)/u.exec(truncated)?.[0]:undefined
 const msg=hop?/\b(All configured authentication methods failed|Timed out while waiting for handshake|Handshake failed|(?:read|write|connect|getaddrinfo) E[A-Z0-9_]{2,32})\b/iu.exec(truncated)?.[0]:undefined
 return formatOpsError(code,{connectionName:pair?.[1],toolName:pair?.[2],detail:[hop,endpoint,system,level,msg].filter(Boolean).join(' · '),
  callId,retried:truncated.includes('已在发送前重连 1 次')})
}

/** Scoped by the caller to the selected operations session. Keep native account,
 * quota and interruption rows (including their original locale and styling). */
export function mountOpsTurnError(slots:SlotRegistry){
 return slots.inject('conversation.chat.node',()=>slots.register({
  name:'conversation.chat.node',key:'turn-error',priority:-10,locale:'chat',
 },props=>{
  const failure=props.node.data
  const formatted=opsFailureMessage(failure.message)
  const code=(formatted&&findOpsError(formatted.slice(formatted.lastIndexOf('['))))??(failure.code&&lookupOpsError(failure.code)?failure.code:undefined)
  if(code){
   const error=lookupOpsError(code)!
   const message=formatted??formatOpsError(code)
   return <div role="status" className="ckm-alert" data-cluskit-session-ui><strong>{error.title}</strong><p>{message.slice(error.title.length+1)}</p></div>
  }
  const stock=slots.entries('conversation.chat.node').find(e=>e.options.key==='turn-error'&&(e.options.priority??0)===0)
  if(stock)return createElement(stock.component as ComponentType<ChatNodeViewProps<'turn-error'>>,props)
  // Only reachable while the native chat plugin is still mounting/unmounting.
  return <div role="status">{failure.message||props.t('message.turnError')}</div>
 }))
}
