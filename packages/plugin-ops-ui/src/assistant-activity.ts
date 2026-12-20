import {randomUUID} from 'node:crypto'
import {assertAssistantDisplayIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {fail,fields,id,revision} from './contract.ts'
import {activityModules,activitySources,activityStatuses,type AssistantActivityEvent as Event,
 type AssistantActivityFilter as Filter,type AssistantActivityPage} from './trajectory-contract.ts'
import {activityFacts} from './trajectory-facts.ts'

type Reader=Pick<OpsStore,'readTx'>
const invalid=():never=>fail('invalid_ops_ui_request')
const stale=():never=>fail('assistant_activity_cursor_expired')
function choice<T extends string>(input:unknown,values:readonly T[]):T{
 if(typeof input!=='string'||!values.includes(input as T))return invalid()
 return input as T
}
function readFilter(input:unknown){
 const f:Filter={}
 if(input===undefined)return f
 const raw=fields(input,'from','to','taskId','unlinked','scheduleId','batchId','source','module','status','view','search','hideModelUsage')
 for(const k of ['from','to'] as const)if(raw[k]!==undefined){
  const ms=revision(raw[k],0)
  if(ms>8640000000000000)return invalid()
  f[k]=ms
 }
 if(f.from!==undefined&&f.to!==undefined&&f.from>f.to)return invalid()
 for(const k of ['taskId','scheduleId','batchId'] as const)if(raw[k]!==undefined)f[k]=id(raw[k])
 if(raw.unlinked!==undefined&&typeof raw.unlinked!=='boolean')return invalid()
 if(raw.unlinked)f.unlinked=true
 if(f.batchId&&!f.scheduleId||f.unlinked&&(f.taskId||f.scheduleId)||f.taskId&&f.scheduleId)return invalid()
 if(raw.source!==undefined)f.source=choice(raw.source,activitySources)
 if(raw.module!==undefined)f.module=choice(raw.module,activityModules)
 if(raw.status!==undefined)f.status=choice(raw.status,activityStatuses)
 if(raw.view!==undefined)f.view=choice(raw.view,['all','pending','exception'] as const)
 if(raw.search!==undefined){
  if(typeof raw.search!=='string'||raw.search.length>128||raw.search.includes('\0'))return invalid()
  if(raw.search.trim())f.search=raw.search.trim().toLowerCase()
 }
 if(raw.hideModelUsage!==undefined){
  if(typeof raw.hideModelUsage!=='boolean')return invalid()
  if(raw.hideModelUsage)f.hideModelUsage=true
 }
 return f
}
function matches(e:Event,f:Filter,related?:Pick<Event,'scheduleId'|'batchId'>[]){
 if(f.hideModelUsage&&(e.title==='执行模型用量登记'||e.title==='路由模型用量登记'))return false
 if(f.from!==undefined&&e.at<f.from||f.to!==undefined&&e.at>f.to||f.unlinked&&e.taskId)return false
 // A run may consume several simultaneous schedule events. Match their
 // exact context references, without relabelling the run's actual trigger.
 if(f.scheduleId&&![e,...related??[]].some(l=>l.scheduleId===f.scheduleId&&(!f.batchId||l.batchId===f.batchId)))return false
 for(const k of ['taskId','source','module','status'] as const)
  if(f[k]!==undefined&&f[k]!==e[k])return false
 if(f.view==='pending'&&e.status!=='waiting')return false
 if(f.view==='exception'&&!['unknown','partial','failed'].includes(e.status))return false
 return !f.search||[e.title,e.summary,e.taskId,e.taskCode,e.taskTitle,e.operationId,e.receiptId,...e.details?.map(d=>d.value)??[]]
  .some(t=>t?.toLowerCase().includes(f.search!))
}

// Bookmarks contain no bodies or raw rows. Re-read authorization and visible evidence
// in one transaction on every request. Expiry/rebind/retention never grants stale access.
type Snapshot={scope:string;ids:Set<string>;expires:number;positions:Float64Array;watermark:number;stamp:string;seen?:Set<number>}
type Bookmark={snapshot:Snapshot;direction:'before'|'after';edge?:number;messageEnd?:number}
const pages=new WeakMap<Reader,Map<string,Bookmark>>()
const key=(e:Event)=>JSON.stringify([e.at,e.id])
const order=(a:Event,b:Event)=>a.at-b.at||(a.id<b.id?-1:a.id>b.id?1:0)
const limit=50
export function findAssistantActivityEvent(db:Reader,sessionId:string,eventId:string):Event|undefined{
 return db.readTx(tx=>{
  const binding=assertAssistantDisplayIn(tx,sessionId)
  const facts=activityFacts(tx,binding.assistantId)
  return facts.events.find(e=>e.id===eventId)
 })
}

export function assistantActivity(db:Reader,input:unknown):AssistantActivityPage{
 const q=fields(input,'sessionId','filter','before','after','selectedId'),sessionId=id(q.sessionId)
 const filter=readFilter(q.filter),selectedId=q.selectedId===undefined?undefined:id(q.selectedId)
 if(q.before!==undefined&&q.after!==undefined)return invalid()
 const direction=q.before!==undefined?'before':'after'
 const token=q[direction]===undefined?undefined:id(q[direction])
 const now=Date.now(),cache=pages.get(db)??new Map<string,Bookmark>()
 pages.set(db,cache)
 for(const [k,v] of cache)if(v.snapshot.expires<=now)cache.delete(k)
 function save(bookmark:Bookmark){
  for(const [k,v] of cache)if(v.snapshot===bookmark.snapshot&&v.direction===bookmark.direction&&v.edge===bookmark.edge&&v.messageEnd===bookmark.messageEnd)return k
  const k=randomUUID()
  cache.set(k,bookmark)
  // Multiple bookmarks normally share one immutable vector. Limit the
  // total retained vectors across independent searches, not the history.
  const seen=new Set<Snapshot>();let bytes=0
  for(const v of [...cache.values()].reverse()){
   if(seen.has(v.snapshot))continue
   seen.add(v.snapshot)
   bytes+=v.snapshot.positions.byteLength+v.snapshot.ids.size*176
   if(bytes>32*1024*1024&&v.snapshot!==bookmark.snapshot){
    for(const [id,item] of cache)if(item.snapshot===v.snapshot)cache.delete(id)
   }
  }
  while(cache.size>512)cache.delete(cache.keys().next().value!)
  return k
 }
 return db.readTx(tx=>{
  const binding=assertAssistantDisplayIn(tx,sessionId)
  const scope=JSON.stringify([binding.assistantId,sessionId,binding.revision,filter])
  const previous=token?cache.get(token):undefined,prior=previous?.snapshot
  if(token&&(!previous||previous.snapshot.scope!==scope||previous.direction!==direction))return stale()
  const facts=activityFacts(tx,binding.assistantId)
  const events=facts.events.filter(e=>matches(e,filter,facts.related.get(e))).map(e=>{
   if(filter.scheduleId&&(e.scheduleId!==filter.scheduleId||filter.batchId&&e.batchId!==filter.batchId))
    return {...e,summary:'仅关联计划上下文，不能据此认定触发来源。'+e.summary}
   return e
  }).sort(order)
  const incoming=prior?events.filter(e=>!prior.ids.has(key(e))):[]
  const frozen=prior?events.filter(e=>prior.ids.has(key(e))):events
  const incremental=previous?.direction==='after'
  // A filter based on mutable facts (e.g. input task assignment) must be
  // re-evaluated. Never use a raw-body SQL LIKE in place of a redacted search.
  const stamp=facts.assignmentStamp
  const dynamic=!!(prior?.seen&&prior.stamp!==stamp||filter.status||filter.search&&['助手回复','回复已登记'].some(title=>title.includes(filter.search!))||
    prior&&stamp!==prior.stamp&&(filter.search||filter.taskId||filter.unlinked))
  const skip=filter.view==='exception'||filter.view==='pending'||filter.scheduleId||
   filter.module&&filter.module!=='user'&&filter.module!=='assistant'
  const low=prior&&!dynamic?prior.watermark:0
  let positions:Float64Array=skip?new Float64Array():facts.positions(low,filter.from??0,filter.to??8640000000000000,filter)
  let watermark=low
  for(const pos of positions)if(pos>watermark)watermark=pos
  if(filter.search&&positions.length)positions=facts.narrowSearch(positions,filter.search)
  if((filter.search||filter.status)&&positions.length){
   const matching:number[]=[]
   for(let at=0;at<positions.length;at+=256){
    for(const e of facts.messages(positions.subarray(at,at+256)))if(matches(e,filter))matching.push(facts.position(e.id)!)
   }
   positions=Float64Array.from(matching)
  }
  const existing=prior&&dynamic?new Set(prior.positions):undefined
  const added=!prior?new Float64Array():existing?positions.filter(seq=>!existing.has(seq)):prior.seen?positions.filter(seq=>!prior.seen!.has(seq)):positions
  if(prior&&!incremental&&(frozen.length!==prior.ids.size||existing&&positions.length-added.length!==existing.size))return stale()
  const snapshot=prior??{scope,stamp,ids:new Set(events.map(key)),positions,watermark,expires:0}
  snapshot.expires=now+30*60*1000
  const end=previous?.edge??frozen.length,messageEnd=previous?.messageEnd??snapshot.positions.length
  const ids=incremental?added.subarray(0,limit):snapshot.positions.subarray(Math.max(0,messageEnd-limit),messageEnd)
  const projected=facts.messages(ids)
  if(projected.length!==ids.length||projected.some(e=>!matches(e,filter)))return stale()
  const records=incremental?incoming.slice(0,limit):frozen.slice(Math.max(0,end-limit),end)
  const merged=records.concat(projected).sort(order)
  const items=incremental?merged.slice(0,limit):merged.slice(-limit)
  const newCount=incoming.length+added.length
  const hasMoreNew=incremental&&newCount>items.length
  const consumed=items.filter(e=>facts.position(e.id)!==undefined).length
  const nextEnd=end-(items.length-consumed),nextMessageEnd=messageEnd-consumed
  const before=!incremental&&nextEnd+nextMessageEnd>0?
   save({direction:'before',snapshot,edge:nextEnd,messageEnd:nextMessageEnd}):undefined
  let next=snapshot
  if(incremental&&(newCount||dynamic&&prior&&(prior.stamp!==stamp||positions.length!==prior.positions.length))){
   let known:Float64Array
   if(dynamic&&!hasMoreNew)known=positions
   else{
    known=new Float64Array(snapshot.positions.length+consumed)
    known.set(snapshot.positions);known.set(added.subarray(0,consumed),snapshot.positions.length)
   }
   // If several out-of-order arrivals span pages, do not advance past
   // the unconsumed positions. Continue in event-time order, not row order.
   next={scope,stamp:dynamic&&hasMoreNew?snapshot.stamp:stamp,expires:snapshot.expires,positions:known,watermark:hasMoreNew?snapshot.watermark:watermark,
    ...hasMoreNew?{seen:new Set([...snapshot.seen??[],...added.subarray(0,consumed)])}:{},
    ids:hasMoreNew?new Set([...snapshot.ids,...items.filter(e=>facts.position(e.id)===undefined).map(key)]):new Set(events.map(key))}
  }
  const after=save({direction:'after',snapshot:next})
  let selected=selectedId?events.find(e=>e.id===selectedId):undefined
  if(selectedId&&!selected){
   const pos=facts.position(selectedId)
   if(pos!==undefined&&(positions.includes(pos)||!dynamic&&snapshot.positions.includes(pos))){
    selected=facts.messages(Float64Array.of(pos)).find(e=>e.id===selectedId&&matches(e,filter))
   }
  }
  const total=incremental?events.length+(dynamic?positions.length:snapshot.positions.length+added.length):frozen.length+snapshot.positions.length
  return {items,after,total,newCount,hasMoreNew,options:facts.options,...before?{before}:{},...selected?{selected}:{}}
 })
}
