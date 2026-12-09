import {createUserMessage,type ContextFormed,type Message,type UserMessage} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-compaction'
import {createSystemMessage} from '@deepseek-ai/dsh-llm/message'
import type {Session,SessionSeq,SessionEvent,SessionEventInput} from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-llm' {
 interface MessageSourceMap {
  'runtime-context':{kind:'runtime-context'}&ContextFormed
  'cluskit-history-fence':{kind:'cluskit-history-fence';form:'notice';summary:string}
 }
}
const contextName='cluskit-ops-context'
const hardBytes=512*1024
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
function stillFits(size:Price,window:number,output:number){
 return size.bytes<=hardBytes&&size.tokens+output<=Math.floor(window*0.9)
}
/**
 * Stage a durable *surface* override before the irreversible provider boundary.
 * The real session keeps every original log event and provenance. This does not
 * summarize with another model or turn notices into false human messages.
 *
 * Only complete, balanced oldest turns are eligible for full omission. Current
 * input, immutable contract/text, system/developer deltas, and paired active
 * tools are never trimmed. Atomic Session.append commits the whole cut together.
 */
export async function prepareContextHistory(agent:AgentSession,turn:number,pending:readonly UserMessage[],text:string,window:number,output:number):Promise<boolean>{
 if(!Number.isSafeInteger(turn)||turn<1||!Number.isSafeInteger(window)||window<1||!Number.isSafeInteger(output)||output<0||typeof text!=='string')return false
 const session=agent.session
 const generation=session.surface.contentGeneration,initialSeq=session.seq
 const activeNodes=[...session.surface.nodes],activeSet=new Set(activeNodes)
 const mandatory=pending.reduce((n,m)=>plus(n,price(m)),plus(price(text),{bytes:256,tokens:86}))
 if(!stillFits(mandatory,window,output))return false
 const events=await session.readEvents()
 if(session.seq!==initialSeq||session.surface.contentGeneration!==generation)return false
 const history=new Map<SessionSeq,SessionEvent>(), visible=new Map<SessionSeq,Node>(),complete=new Set<number>(),stale=new Set<SessionSeq>()
 let open:number|null=null
 for(const event of events){
  history.set(event.seq,event)
  if(event.type==='turn/start')open=event.data.turn
  if(event.type==='turn/end'){
   if(event.data.turn===open&&event.data.reason.kind==='completed')complete.add(event.data.turn)
   open=null
  }
  if(event.type==='user/message'&&runtimeParts(event.data)?.some(part=>part.name===contextName))stale.add(event.seq)
  if(activeSet.has(event.seq))visible.set(event.seq,{seq:event.seq,event,message:session.deriveEventMessage(event),turn:open})
 }
 // Never apply cuts for another concurrently amended live turn.
 if(open!==turn||visible.size!==activeNodes.length)return false
 const nodes=activeNodes.map(seq=>visible.get(seq)!)
 if(nodes.some(n=>matchesStaleSummary(n,history,stale)))return false
 const strips=new Map<SessionSeq,Span>()
 for(const n of nodes){
  const p=runtimeParts(n.message)
  if(p?.some(x=>x.name===contextName))strips.set(n.seq,{nodes:[n],message:retainedSections(p)})
 }
 let cost=nodes.reduce((n,node)=>plus(n,strips.has(node.seq)?price(strips.get(node.seq)!.message):node.message?price(node.message):zero),mandatory)
 const omitted:Span[]=[]
 if(!stillFits(cost,window,output)){
  if(output===0)return false // Unknown reservation is not sufficient reason to evict history.
  const byTurn=new Map<number,{first:number;last:number;nodes:Node[]}>()
  for(const [i,node] of nodes.entries()){
   if(node.turn===null||node.turn>=turn||!complete.has(node.turn))continue
   const group=byTurn.get(node.turn)
   if(group){group.last=i;group.nodes.push(node)}
   else byTurn.set(node.turn,{first:i,last:i,nodes:[node]})
  }
  for(const [,g] of [...byTurn].sort(([a],[b])=>a-b)){
   if(stillFits(cost,window,output))break
   if(g.last-g.first+1!==g.nodes.length||!paired(g.nodes)||
    !g.nodes.some(n=>n.message?.role==='user'&&n.message.source.kind==='user')||
    !g.nodes.some(n=>n.message?.role==='assistant')||
    g.nodes.some(n=>n.message?.role==='user'&&n.message.source.kind!=='user'&&n.event.type==='user/message'&&
      (!stale.has(n.seq)||runtimeParts(n.message)?.some(p=>p.name!==contextName))))continue
   const saved=g.nodes.reduce((n,m)=>plus(n,strips.has(m.seq)?price(strips.get(m.seq)!.message):m.message?price(m.message):zero),zero)
   const marker=notice('一轮更早、已完整结束的对话仅从本次模型上下文省略；原始用户消息、回复和配对工具记录仍可查看。','早期完整轮次已从模型上下文省略')
   const shrinks=minus(saved,price(marker))
   if(shrinks.bytes<=0||shrinks.tokens<=0)continue
   cost=minus(cost,shrinks)
   for(const n of g.nodes)strips.delete(n.seq)
   omitted.push({nodes:g.nodes,message:marker})
  }
 }
 if(!stillFits(cost,window,output))return false // leave the durable session unchanged on failure
 const batch:SessionEventInput[]=[...strips.values(),...omitted].map(s=>{
  const seqs=s.nodes.map(n=>n.seq)
  return ['user/message',s.message,{surfaceOp:{op:'replace',startSeq:seqs[0]!,endSeq:seqs.at(-1)!},sourceEventSeqs:seqs}]
 })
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
