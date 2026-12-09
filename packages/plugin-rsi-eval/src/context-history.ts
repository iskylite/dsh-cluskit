import {createUserMessage,type ContextFormed,type Message,type ToolResultMessage,type UserMessage} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-compaction'
import {createSystemMessage} from '@deepseek-ai/dsh-llm/message'
import type {Session,SessionSeq,SessionEvent,SessionEventInput} from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-llm' {
 interface MessageSourceMap {
  'runtime-context':{kind:'runtime-context'}&ContextFormed
  'cluskit-history-fence':{kind:'cluskit-history-fence';form:'notice';summary:string}
 }
}
import {conservativeReserve,contextByteCeiling,opsContextPressure,type OpsContextPressure} from './context-budget.ts'

const contextName='cluskit-ops-context'
type AgentSession=Readonly<{session:Session}>
type Part={name:string;text:string}
interface Node {seq:SessionSeq;event:SessionEvent;message:Message|null;turn:number|null}
interface Span {nodes:Node[];message:UserMessage}
function runtimeParts(message:Message|null):Part[]|null{
 if(message?.role!=='user')return null
 const source=message.source as {kind:string;form?:string;sections?:unknown}
 if(source.kind!=='runtime-context'||source.form!=='snapshot'||!Array.isArray(source.sections)||
   !source.sections.every(p=>p&&typeof p==='object'&&typeof p.name==='string'&&typeof p.text==='string'))return null
 return source.sections
}
function paired(nodes:readonly Node[]){
 const calls=new Set<string>(),seen=new Set<string>()
 for(const node of nodes){
  const m=node.message
  if(m?.role==='system'||m?.role==='developer')return false
  if(m?.role==='assistant'){
   for(const block of m.content)if(block.type==='tool-call'){
    if(seen.has(block.id))return false
    seen.add(block.id);calls.add(block.id)
   }
  }else if(m?.role==='tool'&&!calls.delete(m.toolCallId))return false
 }
 return calls.size===0
}
function notice(text:string,summary:string):UserMessage{
 return createUserMessage({content:[{type:'text',text}],source:{kind:'cluskit-history-fence',form:'notice',summary}})
}
function retainedSections(parts:readonly Part[]){
 const rest=parts.filter(p=>p.name!==contextName)
 return notice(rest.length
  ? '<system-reminder>\n'+rest.map(p=>p.text).join('\n\n').replace(/<\/system-reminder\s*>/giu,'<\\/system-reminder>')+'\n</system-reminder>'
  : '此前的 Cluskit 运维上下文已换版，请以本轮提供的新信息为准。','先前运维快照已替换')
}
function matchesStaleSummary(node:Node,events:ReadonlyMap<SessionSeq,SessionEvent>,stale:ReadonlySet<SessionSeq>){
 // Native model-generated checkpoints can contain an unseparable copy of a
 // now stale runtime section. Never send that opaque copy as current context.
 if(node.message?.source.kind!=='compact-checkpoint'||node.event.type!=='user/message')return false
 const stack=[...(node.event.sourceEventSeqs??[])],seen=new Set<SessionSeq>()
 while(stack.length){
  const seq=stack.pop()!
  if(seen.has(seq))continue
  if(stale.has(seq))return true
  seen.add(seq)
  const e=events.get(seq)
  // Our deterministic omission/section replacement never summarizes the old
  // Cluskit text. Its provenance alone is not a second copy of stale content.
  if(e?.type==='user/message'&&e.data.source.kind!=='cluskit-history-fence')stack.push(...(e.sourceEventSeqs??[]))
 }
 return false
}
interface Price {bytes:number;tokens:number}
const zero:Price={bytes:0,tokens:0}
const plus=(a:Price,b:Price):Price=>({bytes:a.bytes+b.bytes,tokens:a.tokens+b.tokens})
const minus=(a:Price,b:Price):Price=>({bytes:a.bytes-b.bytes,tokens:a.tokens-b.tokens})
function price(value:unknown):Price{
 const encoded=JSON.stringify(value),ascii=encoded.replace(/[^\x00-\x7f]/gu,'').length, bytes=Buffer.byteLength(encoded,'utf8')+1
 return {bytes,tokens:bytes-ascii+Math.ceil(ascii/3)}
}
/** Local transcript references are relative to this session, never a filesystem
 * path or a capability to retrieve content. Do not echo a tool-controlled
 * snippet or an error object: this marker must be safe even on partial errors. */
export function omittedToolMessage(m:ToolResultMessage,sourceSeq:SessionSeq):ToolResultMessage{
 const bytes=Buffer.byteLength(JSON.stringify(m.content))
 const text='[已省略工具结果] '+(m.isError?'调用失败':'调用返回')+'；'+m.content.length+' 个内容块，'+bytes+' 字节。原文见本机会话事件 #'+sourceSeq+'。'
 return {...m,content:[{type:'text',text}]}
}
export interface HistoryOptions{
 /** Fence stale projections and cap each result; give native compaction first chance at total pressure. */
 onlySanitize?:boolean
 actions?:string[]
 onPressure?:(pressure:OpsContextPressure)=>void
 /** Non-message overhead from the fully assembled request, when available. */
 extra?:Readonly<Price>
 /** Only owner-proven native summaries qualify for a safe provenance-only
  * replacement. A legacy opaque checkpoint is not automatically trusted. */
 trustedCheckpointSeqs?:ReadonlySet<SessionSeq>
}
export function toolResultByteLimit(window:number){
 // Don't let one tool take the entire input; large windows still do not need
 // to replay more than 64 KiB of any one result on every later model step.
 return Math.min(64*1024,Math.floor(contextByteCeiling(window)/8))
}
function retainedToolCost(m:ToolResultMessage):Price{
 const base=price(m)
 // File blocks are already on disk and enter as small host-generated handles;
 // a retained image can expand to substantially more than its JSON reference.
 const extra=m.content.reduce((n,b)=>b.type==='image'&&!b.offloaded?n+Math.ceil(b.attachment.bytes/3)*4:n,0)
 return plus(base,{bytes:extra,tokens:extra})
}
/**
 * Replace on the public Session surface only. Even after a restart, the human
 * transcript contains every original append event. The atomic batch is
 * guarded by the same event sequence AND surface generation we inspected.
 * Caller invokes this after the native guard and only on the ops private route.
 */
export async function prepareContextHistory(agent:AgentSession,turn:number,pending:readonly UserMessage[],text:string,window:number,output:number,options:HistoryOptions={}):Promise<boolean>{
 if(!Number.isSafeInteger(turn)||turn<1||!Number.isSafeInteger(window)||window<1||!Number.isSafeInteger(output)||output<0||typeof text!=='string')return false
 const reserve=output||conservativeReserve(window),limit=toolResultByteLimit(window)
 const pressure=(n:Price)=>opsContextPressure({estimated:n.tokens,bytes:n.bytes,reserve,window})
 const fits=(n:Price)=>!pressure(n).exceeded.length
 const session=agent.session
 const generation=session.surface.contentGeneration,initialSeq=session.seq
 const activeNodes=[...session.surface.nodes],activeSet=new Set(activeNodes)
 const pendingContext=pending.some(m=>runtimeParts(m)?.some(p=>p.name===contextName&&p.text===text))
 let mandatory=pending.reduce((n,m)=>plus(n,price(m)),plus({bytes:256,tokens:86},options.extra??zero))
 const events=await session.readEvents()
 if(session.seq!==initialSeq||session.surface.contentGeneration!==generation)return false
 const history=new Map<SessionSeq,SessionEvent>(),visible=new Map<SessionSeq,Node>(),complete=new Set<number>(),stale=new Set<SessionSeq>()
 const eventTurns=new Map<SessionSeq,number|null>()
 let open:number|null=null
 for(const event of events){
  history.set(event.seq,event)
  if(event.type==='turn/start')open=event.data.turn
  if(event.type==='turn/end'){
   if(event.data.turn===open&&event.data.reason.kind==='completed')complete.add(event.data.turn)
   open=null
  }
  if(event.type==='user/message'&&runtimeParts(event.data)?.some(p=>p.name===contextName))stale.add(event.seq)
  // Content-only rewrites and local notices may have been recorded many
  // turns after their origin. An opaque span covering multiple turns never
  // becomes an ordinary completed turn just because its replacement is old.
  let owner=event.type==='tool/result'||event.type==='assistant/message'?event.data.turn:open
  if(event.type==='user/message'&&event.surfaceOp!=='append'){
   const from=eventTurns.get(event.surfaceOp.startSeq),to=eventTurns.get(event.surfaceOp.endSeq)
   owner=from!==undefined&&from===to?from:null
  }
  eventTurns.set(event.seq,owner)
  if(activeSet.has(event.seq))visible.set(event.seq,{seq:event.seq,event,message:session.deriveEventMessage(event),turn:owner})
 }
 if(open!==turn||visible.size!==activeNodes.length)return false
 const nodes=activeNodes.map(seq=>visible.get(seq)!)
 const activeContext=nodes.some(n=>n.turn===turn&&runtimeParts(n.message)?.some(p=>p.name===contextName&&p.text===text))
 if(!pendingContext&&!activeContext)mandatory=plus(mandatory,price(text))
 if(!options.onlySanitize&&!fits(mandatory)){options.onPressure?.(pressure(mandatory));return false}
 const strips=new Map<SessionSeq,Span>()
 for(const n of nodes){
  if(matchesStaleSummary(n,history,stale)){
   if(!options.trustedCheckpointSeqs?.has(n.seq))return false
   strips.set(n.seq,{nodes:[n],message:notice('先前摘要包含已换版运维信息，原文仅供本地查阅。','过期运维摘要已省略')})
   continue
  }
  const p=runtimeParts(n.message)
  if(!p?.some(x=>x.name===contextName))continue
  if(!pendingContext&&n.turn===turn&&p.filter(x=>x.name===contextName).every(x=>x.text===text))continue
  strips.set(n.seq,{nodes:[n],message:retainedSections(p)})
 }
 const initialPrices=new Map(nodes.map(n=>[n.seq,n.message?.role==='tool'?retainedToolCost(n.message):n.message?price(n.message):zero]))
 const projectedPrice=(n:Node)=>strips.has(n.seq)?price(strips.get(n.seq)!.message):initialPrices.get(n.seq)!
 let cost=nodes.reduce((n,node)=>plus(n,projectedPrice(node)),mandatory)
 const tools=new Map<SessionSeq,SessionEventInput>(),omitted:Span[]=[]
 const actionCounts=new Map<string,number>()
 const count=(s:string)=>actionCounts.set(s,(actionCounts.get(s)??0)+1)
 const shrinkTool=(n:Node,reason:string)=>{
  if(n.message?.role!=='tool'||n.event.type!=='tool/result'||tools.has(n.seq))return
  if(n.event.surfaceOp!=='append'&&n.event.surfaceOp.startSeq===n.event.surfaceOp.endSeq){
   const prev=history.get(n.event.surfaceOp.startSeq)
   if(prev?.type==='tool/result'&&JSON.stringify(n.message.content)===JSON.stringify(omittedToolMessage(prev.data.message,prev.seq).content))return
  }
  const m=omittedToolMessage(n.message,n.seq),saved=minus(initialPrices.get(n.seq)!,price(m))
  if(saved.bytes<=0||saved.tokens<=0)return
  cost=minus(cost,saved);count(reason)
  tools.set(n.seq,['tool/result',{...n.event.data,message:m},
   {surfaceOp:{op:'replace',startSeq:n.seq,endSeq:n.seq},sourceEventSeqs:[n.seq]}])
 }
 // A per-result cap applies even when the whole conversation is far below
 // its ceiling. No disk writes outside the already durable session log.
 for(const n of nodes)if(n.message?.role==='tool'&&initialPrices.get(n.seq)!.bytes>limit)shrinkTool(n,'tool_size_cap')
 if(!options.onlySanitize&&!fits(cost)){
  const byTurn=new Map<number,{first:number;last:number;nodes:Node[]}>()
  for(const [i,node] of nodes.entries()){
   if(node.turn===null||node.turn>=turn||!complete.has(node.turn))continue
   const group=byTurn.get(node.turn)
   if(group){group.last=i;group.nodes.push(node)}else byTurn.set(node.turn,{first:i,last:i,nodes:[node]})
  }
  for(const [,g] of [...byTurn].sort(([a],[b])=>a-b)){
   if(fits(cost))break
   if(g.last-g.first+1!==g.nodes.length||
    !g.nodes.some(n=>n.message?.role==='user'&&n.message.source.kind==='user')||
    !g.nodes.some(n=>n.message?.role==='assistant'))continue
   // Keep other plugins' control context and nonhuman notices. They are
   // boundaries, not a reason to give up on a whole completed turn. Never
   // slice across a call/result pair or remove only part of an unbalanced turn.
   const segments:Node[][]=[]
   let segment:Node[]=[]
   for(const n of g.nodes){
    const m=n.message,p=runtimeParts(m)
    const keep=m?.role==='system'||m?.role==='developer'||(m?.role==='user'&&m.source.kind!=='user'&&
     !(p&&p.length>0&&p.every(x=>x.name===contextName)))
    if(keep){if(segment.length)segments.push(segment);segment=[]}else segment.push(n)
   }
   if(segment.length)segments.push(segment)
   if(!segments.every(paired))continue
   for(const span of segments){
    if(fits(cost))break
    if(!span.some(n=>n.message?.role==='user'||n.message?.role==='assistant'))continue
    const saved=span.reduce((v,n)=>plus(v,tools.has(n.seq)&&n.message?.role==='tool'?price(omittedToolMessage(n.message,n.seq)):projectedPrice(n)),zero)
    const marker=notice('更早、已完整结束的对话片段仅从本次模型上下文省略；原始用户消息、回复和配对工具记录仍可查看。','早期已完成轮次的片段已从模型上下文省略')
    const shrinks=minus(saved,price(marker))
    if(shrinks.bytes<=0||shrinks.tokens<=0)continue
    cost=minus(cost,shrinks)
    for(const n of span){strips.delete(n.seq);tools.delete(n.seq)}
    omitted.push({nodes:span,message:marker});count('completed_turn')
   }
  }
 }
 // Within the active turn, keep the call, result identity, order, and outcome;
 // replace only result content. Walk the native surface oldest first, never
 // omitting user instructions, tool inputs, receipts' raw history or ACLs.
 for(const n of nodes){
  if(options.onlySanitize||fits(cost))break
  if(n.turn===turn)shrinkTool(n,'current_turn_tool')
 }
 options.actions?.push(...[...actionCounts].map(([kind,n])=>kind+':'+n))
 options.onPressure?.(pressure(cost))
 if(!options.onlySanitize&&!fits(cost))return false
 const batch:SessionEventInput[]=[...strips.values(),...omitted].map(s=>{
  const seqs=s.nodes.map(n=>n.seq)
  return ['user/message',s.message,{surfaceOp:{op:'replace',startSeq:seqs[0]!,endSeq:seqs.at(-1)!},sourceEventSeqs:seqs}]
 })
 if(session.seq!==initialSeq||session.surface.contentGeneration!==generation)return false
 batch.push(...tools.values())
 if(batch.length)session.append(batch)
 return true
}

const retiredSummary='已换绑：先前的运维会话仅供本地查阅'
/** Only replace the demoted prefix on the projected model surface. Native logs
 * and prior human/assistant messages remain available for local audit. */
export function redactRetiredHistory(session:Session,cutoff:number,turn:number,step:number){
 const head=session.surface.nodes[0],prior=session.surface.nodes.filter(seq=>seq<=cutoff)
 const batch:SessionEventInput[]=[]
 if(head!==undefined&&head===prior[0]&&session.deriveMessages()[0]?.role==='system'){
  prior.shift()
  // The pinned surface reserves node zero for a same-type exact replacement.
  // Send no text from that archived system projection; the ordinary runtime
  // will supply its current system prompt through the normal API.
  batch.push(['system/message',{turn,step,message:createSystemMessage('')},
   {surfaceOp:{op:'replace',startSeq:head,endSeq:head},sourceEventSeqs:[head]}])
 }
 if(prior.length)batch.push(['user/message',notice(
  '这个会话已转成普通会话。原有运维历史没有发送给模型；从换绑后的新消息继续。',
  retiredSummary),{surfaceOp:{op:'replace',startSeq:prior[0]!,endSeq:prior.at(-1)!},sourceEventSeqs:prior}])
 if(batch.length)session.append(batch)
}
/** An opaque checkpoint cannot make the private prefix eligible again. */
export async function assertRetiredHistory(session:Session,cutoff:number){
 const events=await session.readEvents(),active=[...session.surface.nodes]
 const map=new Map(events.map(e=>[e.seq,e])),seen=new Set<SessionSeq>()
 while(active.length){
  const seq=active.pop()!
  if(seen.has(seq))continue
  seen.add(seq)
  if(seq<=cutoff)throw Error('former_assistant_context_blocked')
  const e=map.get(seq)
  if(!e)throw Error('former_assistant_context_blocked')
  if(e.type==='user/message'&&e.data.source.kind==='cluskit-history-fence'&&e.data.source.summary===retiredSummary)continue
  if(e.type==='system/message'&&e.data.message.content.length===0)continue
  active.push(...e.sourceEventSeqs??[])
 }
}
