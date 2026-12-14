import type {Agent} from '@deepseek-ai/dsh-agent'
import type {Context} from '@deepseek-ai/cordis'
import {assertNoCredentials,assertPortableExperience,type AssistantInput} from '@cluskit/plugin-ops-store'

const header='PUBLIC_REPLY\n'
// Guard private host identifiers and internal channels, not generic language,
// punctuation or JSON syntax. Model text is a conversation, never an operation
// receipt: only a typed proposal + the ledger may change task state.
const privateFields=/PUBLIC_REPLY|assistant[_/](?:router|worker)|cluskit-(?:router|worker)|<\/?(?:think|reasoning|tool)|(?:querySnapshotId|snapshotId|inputId|taskId|materialId|sessionId|attemptId|epochId|ownerEpoch|batchId|requestKey|controlIntent|pendingQuestions|priorOwnership|expected(?:Control)?Revision|tool_calls|reasoning_content|frozenBatch|executionSessionId|bindingRevision|policyRevision|materialIds)["']?[:=]|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/iu
export function conversationText(text:string,maxBytes=16384){
 if(!text.trim()||text.includes('\0')||Buffer.byteLength(text)>maxBytes)return false
 const normalized=text.normalize('NFKC').replace(/[\p{Cf}]/gu,'')
 const compact=normalized.replace(/[\s*]/gu,'')
 if(privateFields.test(compact)||/(?:密码|口令|令牌|密钥|凭据|token|secret|password|api[_-]?key)["']?\s*(?:是|为|[:=])\s*\S/iu.test(normalized))return false
 try{assertNoCredentials(normalized);return true}catch{return false}
}

// Do not apply the owner-facing display exception to an outbound file,
// persisted report, or speculative streaming preview.
export function guardedMaterialText(text:string,maxBytes=16384){
 if(!conversationText(text,maxBytes))return false
 try{assertPortableExperience(text);return true}catch{return false}
}

export function canPreview(inputs:readonly AssistantInput[],hasQuestions:boolean){
 const input=inputs[0]
 if(inputs.length!==1||!input||hasQuestions||input.referenceTaskId||input.taskId||input.parentInputId||
  input.materialIds.length||input.priorOwnership.length)return false
 const text=input.content.trim()
 // Positive scope: greetings, capability questions and general discussion.
 // Operational, compound and ambiguous prompts retain normal Router validation.
 return text.length<=512&&conversationText(text)&&
  /^(?:你好|您好|嗨|早上好|晚上好|谢谢|你(?:现在)?(?:能|可以|会|是)|(?:请|帮我)?(?:解释|介绍|讲讲|说说|举例|写|简述|比较|讨论|什么是|如何|怎么|为什么)|.{1,48}是什么|简单点|通俗点|\b(?:hi|hello|explain|what|why|how)\b)/iu.test(text)&&
  !/[;；\r\n{}]|任务|进度|状态|查询|查一下|排查|检查|节点|执行|运行|启动|下发|停止|取消|暂停|恢复|创建|删除|审批|批准|确认|验收|再帮|然后|同时|\b(?:run|check|execute|restart|stop|task|status)\b/iu.test(text)
}

interface Channel {append(text:string):void;finish():void;cancel():void}

/** Only a single explicit, tool-free attempt may publish. Buffer split
 * identifiers and partial clauses until a complete sentence is available.
 * Native ids, reasoning, block-end payloads and tool arguments never cross
 * this boundary. A terminal frame is not a durable business decision. */
export function observePublicReply(ctx:Context,agent:Agent,eligible:boolean,begin:()=>Channel){
 let attempt:string|undefined,index=0,raw='',published='',channel:Channel|undefined,closed=false,ended=false
 function cancel(){
  closed=true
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
   return
  }
  index++
  const c=frame.chunk
  if(c.type==='tool-call-delta'||c.type==='block-start'&&c.blockType==='tool-call'||
   c.type==='block-end'&&c.block.type==='tool-call'||c.type==='finish'&&c.reason.kind!=='stop')return cancel()
  if(c.type!=='text-delta')return
  raw+=c.text
  if(header.startsWith(raw))return
  if(!raw.startsWith(header)||raw.length>16384+header.length)return cancel()
  const body=raw.slice(header.length).trimStart()
  const sentence=body.slice(published.length).match(/^[\s\S]*(?:[。！？!?]|\.(?=\s))/u)?.[0]
  if(!sentence)return
  const boundary=published+sentence
  // Rich structures and sensitive or operational output wait for the final
  // record. Never stream an incomplete Markdown link, protocol or code block.
  if(!guardedMaterialText(boundary)||/[{}\[\]<>`_=\\\p{Cf}]|https?:|密码|密钥|令牌|口令|凭据|secret|password|bearer|api[- ]?key|\btoken\b|[a-z\d-]{28,}/iu.test(boundary))return cancel()
  try{
   channel??=begin()
   channel.append(sentence)
   published=boundary
  }catch{cancel()}
 }):undefined
 return {
  read(text:string){
   const reply=text.startsWith(header)?text.slice(header.length).trim():text.trim()
   // Only the exact durable answer can consume this presentation identity.
   if(text!==raw||!reply.startsWith(published)||!conversationText(reply))cancel()
   return {reply,streamed:!!channel}
  },
  finish(){channel?.finish();channel=undefined},
  [Symbol.dispose](){unsubscribe?.();cancel()},
 }
}
