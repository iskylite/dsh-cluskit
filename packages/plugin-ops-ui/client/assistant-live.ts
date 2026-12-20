import type {NodeKey,RenderEntry} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {ChatNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import {assistantRowKey} from './assistant-timeline.ts'

export type StreamKind='chat'|'task'
export type StreamOrigin='status'|'budget'|'model'|'receipt'|'prompt'|'record'
export type ReplyPhase='thinking'|'responding'
export interface PublicStream {
 sessionId:string
 messageId:string
 attemptId:string
 seq:number
 text:string
 phase?:ReplyPhase
 label?:string
 streamKind?:StreamKind
 threadKey?:string
 inputId?:string
 taskId?:string
 anchorMessageId?:string
 origin?:StreamOrigin
 stageOnly?:boolean
 truncated?:boolean
 status:'streaming'|'settled'
 time:number
}
export type StreamSnapshot={cursor:string;streams:PublicStream[]}
type LiveRow={source:PublicStream;node:ChatNode<'assistant-step'>}
type Listener=()=>void

// Completion order can differ from arrival order. Remember only overlapping
// message IDs in this tab, never content, labels or a second history.
function readGroups(key:string):string[][]{
 if(typeof window==='undefined')return []
 try{
  const groups:unknown=JSON.parse(window.sessionStorage.getItem(key)??'[]')
  if(Array.isArray(groups)&&groups.length<=16&&groups.every(group=>Array.isArray(group)&&group.length<=64&&
   group.every(id=>typeof id==='string'&&id.length<=128)))return groups
 }catch{/* Optional tab storage may be unavailable. */}
 return []
}
export function replaySiblings(entries:readonly RenderEntry[],groups:readonly string[][]){
 if(!groups.length)return entries
 const index=new Map<string,number>()
 entries.forEach((row,i)=>{if(row.kind==='node'&&!row.groupPart)index.set(row.key,i)})
 const ordered=[...entries]
 for(const group of groups){
  const members=[...new Set(group)].flatMap(id=>{
   const position=index.get(assistantRowKey(id))
   return position===undefined?[]:[position]
  })
  if(members.length<2)continue
  // Only permute sibling slots. Other messages and cards stay exactly put.
  const rows=members.map(i=>ordered[i]!)
  members.sort((a,b)=>a-b).forEach((i,j)=>{ordered[i]=rows[j]!})
 }
 return ordered
}

// One serialized channel per retained panel. Each response is an authoritative
// snapshot, so a gap in seq does not require buffering or replaying deltas.
export class LiveReplies {
 private rows=new Map<string,LiveRow>()
 private labels=new Map<string,string>()
 private retired=new Set<string>()
 private phases=new Map<string,ReplyPhase>()
 inputPhases=():ReadonlyMap<string,ReplyPhase>=>this.phases
 private taskStages=new Map<string,string>()
 taskStageMap=():ReadonlyMap<string,string>=>this.taskStages
 private order:NodeKey[]=[]
 private listeners=new Set<Listener>()
 private seats=new Map<string,Set<Listener>>()
 private readonly storageKey:string
 private readonly sessionId:string
 private readonly onSettled:(()=>void)|undefined
 groups:string[][]
 constructor(sessionId:string,onSettled?:()=>void){
  this.sessionId=sessionId
  this.onSettled=onSettled
  this.storageKey='cluskit:reply-order:'+sessionId
  this.groups=readGroups(this.storageKey)
 }
 private remember(){
  const ids=Array.from(this.rows.values()).filter(row=>row.source.status==='streaming'&&!row.source.stageOnly&&row.source.text.trim()).map(row=>row.source.messageId)
  if(ids.length<2)return
  const related=(group:string[])=>group.some(id=>ids.includes(id))
  const group=Array.from(new Set([...this.groups.filter(related).flat(),...ids])).slice(-64)
  this.groups=[...this.groups.filter(old=>!related(old)),group].slice(-16)
  if(typeof window!=='undefined')try{window.sessionStorage.setItem(this.storageKey,JSON.stringify(this.groups))}catch{/* Private browsing. */}
 }
 label=(key:string)=>this.labels.get(key)
 anchor=(key:string)=>this.rows.get(key)?.source.anchorMessageId
 meta=(key:string)=>this.rows.get(key)?.source
 keys=()=>this.order
 get=(key:string)=>{
  const row=this.rows.get(key)
  if(!row||!row.source.text.trim()||(row.source.status==='streaming'&&row.source.stageOnly))return undefined
  return row
 }
 subscribe=(fn:Listener)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)}}
 watch(key:string,fn:Listener){
  const set=this.seats.get(key)??new Set<Listener>()
  this.seats.set(key,set);set.add(fn)
  return ()=>{set.delete(fn);if(!set.size)this.seats.delete(key)}
 }
 // A transport gap is not a cancellation. A new connection may reconcile
 // the same still-live attempt, without keeping its stale text on screen.
 disconnect(){this.update([],true)}
 update(streams:readonly PublicStream[],disconnected=false){
  const next=new Map<string,LiveRow>()
  for(const source of streams){
   if(source.sessionId!==this.sessionId||!source.messageId||!source.attemptId||!Number.isSafeInteger(source.seq)||source.seq<0)continue
   const key=assistantRowKey(source.messageId),prior=next.get(key)??this.rows.get(key)
   if(this.retired.has(JSON.stringify([key,source.attemptId]))){
    if(prior)next.set(key,prior)
    continue
   }
   if(prior){
    const old=prior.source
    if(old.status==='settled'||(old.attemptId===source.attemptId&&source.seq<=old.seq&&
     !(source.seq===old.seq&&source.status==='settled'))){next.set(key,prior);continue}
    if(old.attemptId!==source.attemptId)this.retired.add(JSON.stringify([key,old.attemptId]))
   }
   if(source.label)this.labels.set(key,source.label)
   else this.labels.delete(key)
   next.set(key,{source,node:{key,id:source.messageId,kind:'assistant-step',target:'chat',anchorSeq:0,
    location:{kind:'session'},visibility:'visible',data:{turn:0,step:0,time:source.time,...source.label?{label:source.label}:{},
     status:source.status==='streaming'?'running':'settled',blocks:[{kind:'text',text:source.text}]}}})
  }
  const prior=this.rows;this.rows=next
  let newlySettled=false
  for(const [key,row] of next){
   if(row.source.status==='settled'&&prior.get(key)?.source.status!=='settled')newlySettled=true
  }
  for(const [key,{source}] of prior)if(!disconnected&&!next.has(key)&&source.status==='streaming'){
   this.retired.add(JSON.stringify([key,source.attemptId]))
   this.labels.delete(key)
  }
  const phases=new Map<string,ReplyPhase>()
  const taskStages=new Map<string,string>()
  const keys:NodeKey[]=[]
  for(const [key,{source}] of next){
   if(source.status==='streaming'&&source.stageOnly){
    const latest=source.text.trim().split(/\n+/).map(s=>s.trim()).filter(Boolean).at(-1)?.replace(/[。.]$/,'')
    if(source.taskId&&latest)taskStages.set(source.taskId,latest)
    continue
   }
   const visible=!!source.text.trim()
   if(visible)keys.push(key as NodeKey)
   const {inputId}=source
   if(!inputId||source.status!=='streaming')continue
   if(visible)phases.set(inputId,'responding')
   else if(source.phase==='thinking'&&!phases.has(inputId))phases.set(inputId,'thinking')
  }
  const changed=phases.size!==this.phases.size||[...phases].some(([id,p])=>this.phases.get(id)!==p)
  if(changed)this.phases=phases
  const stagesChanged=taskStages.size!==this.taskStages.size||[...taskStages].some(([id,s])=>this.taskStages.get(id)!==s)
  if(stagesChanged)this.taskStages=taskStages
  if(keys.length!==this.order.length||keys.some((key,i)=>key!==this.order[i])){
   this.order=keys
   this.remember()
   for(const fn of this.listeners)fn()
  }else if(changed||stagesChanged)for(const fn of this.listeners)fn()
  for(const key of new Set([...prior.keys(),...keys])){
   if(prior.get(key)!==next.get(key))for(const fn of this.seats.get(key)??[])fn()
  }
  if(newlySettled)this.onSettled?.()
 }
}

// Only streamed rows are pinned. Keep the surrounding native entries intact,
// including groups, split reasoning rows, cards and prepended history.
export type Pins=Map<NodeKey,string|undefined>
export function replyPositions(
 previous:Pins,
 native:readonly RenderEntry[],
 live:readonly NodeKey[],
 anchorOf?:(key:NodeKey)=>NodeKey|undefined,
 anchored?:Set<NodeKey>,
){
 const present=new Set<string>(native.map(row=>row.key)),active=new Set(live)
 const pins:Pins=new Map()
 for(const [key,anchor] of previous){
  if(active.has(key)||present.has(key))pins.set(key,anchor)
  else anchored?.delete(key)
 }
 const base=native.filter(item=>item.kind!=='node'||!pins.has(item.key))
 const tail=base.at(-1)?.key
 for(const key of live){
  // A durable row loaded on fresh mount/reload without an active pin already sits in `native`.
  if(present.has(key)&&!pins.has(key))continue
  const preferred=anchorOf?.(key)
  if(preferred&&present.has(preferred)&&!anchored?.has(key)){
   pins.set(key,preferred)
   anchored?.add(key)
   continue
  }
  if(!pins.has(key))pins.set(key,tail)
 }
 if(!pins.size)return {pins,entries:native}
 const positions=new Map<string|undefined,RenderEntry[]>()
 for(const [key,anchor] of pins){
  const after=anchor!==undefined&&!present.has(anchor)?base.at(-1)?.key:anchor
  const list=positions.get(after)??[]
  list.push({kind:'node',key})
  positions.set(after,list)
 }
 const entries:RenderEntry[]=[...positions.get(undefined)??[]]
 for(const [i,item] of base.entries()){
  entries.push(item)
  if(item.key!==base[i+1]?.key)entries.push(...positions.get(item.key)??[])
 }
 return {pins,entries}
}
