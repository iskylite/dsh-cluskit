import type { OpsStore } from '@clusclaw/plugin-ops-store'

export type TrendRange='24h'|'7d'|'30d'
type ReadStore=Pick<OpsStore,'readTx'>
const ranges:Record<TrendRange,{count:number;span:number}>={'24h':{count:24,span:3_600_000},'7d':{count:7,span:86_400_000},'30d':{count:30,span:86_400_000}}
const categories=['nhc','oob_alert','network','service','other'] as const
type FaultCategory=typeof categories[number]
interface StateEvent{at:number;state:string;rank:number}
interface FaultCounts{nhc:number;oob_alert:number;network:number;service:number;other:number}
export interface TrendBucket{
 start:number;end:number;observed_until:number;total_nodes:number;in_service_nodes:number;unknown_nodes:number
 in_service_percent:number|null;fault_segments:FaultCounts;fault_nodes:number;unassigned_fault_segments:number
}
function numberValue(value:unknown){if(typeof value!=='number'||!Number.isSafeInteger(value))throw new Error('invalid_recorded_time');return value}
function ordered(events:StateEvent[]):StateEvent[]{
 return events.sort((a,b)=>a.at-b.at||a.rank-b.rank)
}
export function clusterTrends(store:ReadStore,range:TrendRange,now=Date.now()){
 if(typeof range!=='string'||!Object.hasOwn(ranges,range)||!Number.isSafeInteger(now)||now<0||now>8_640_000_000_000_000)throw new Error('invalid_trend_range')
 const {count,span}=ranges[range]
 const end=Math.floor(now/span)*span+span,start=end-count*span
 return store.readTx(sql=>{
  const assets=sql.prepare("SELECT object_ref,lifecycle_state,created_at,updated_at FROM ops_assets WHERE kind='node' AND created_at<=? ORDER BY object_ref").all(now)
  const keys=new Map(assets.map(a=>[String(a.object_ref),numberValue(a.created_at)])),events=new Map<string,StateEvent[]>()
  const put=(ref:string,ev:StateEvent)=>{
   if(!keys.has(ref)||ev.at>now)return
   const seq=events.get(ref);if(seq)seq.push(ev);else events.set(ref,[ev])
  }
  // A received observation describes its lifecycle snapshot at recording time;
  // its sampled_at is the freshness of the observed health, not a state transition.
  for(const t of sql.prepare("SELECT t.object_ref,t.lifecycle_state,t.recorded_at FROM asset_transitions t JOIN ops_assets a ON a.object_ref=t.object_ref WHERE a.kind='node' AND t.recorded_at<=?").all(now)){
   put(String(t.object_ref),{at:numberValue(t.recorded_at),state:String(t.lifecycle_state),rank:1})
  }
  for(const t of sql.prepare("SELECT r.object_ref,r.to_state,r.created_at FROM asset_lifecycle_receipts r JOIN ops_assets a ON a.object_ref=r.object_ref WHERE a.kind='node' AND r.created_at<=?").all(now)){
   put(String(t.object_ref),{at:numberValue(t.created_at),state:String(t.to_state),rank:2})
  }
  for(const a of assets)put(String(a.object_ref),{at:numberValue(a.updated_at),state:String(a.lifecycle_state),rank:0})
  for(const seq of events.values())ordered(seq)
  const faultRefs=Array.from({length:count},()=>new Set<string>())
  const buckets:TrendBucket[]=Array.from({length:count},(_,i)=>{
   const bucketStart=start+i*span,bucketEnd=bucketStart+span
   return {start:bucketStart,end:bucketEnd,observed_until:Math.min(bucketEnd,now+1),
    total_nodes:0,in_service_nodes:0,unknown_nodes:0,in_service_percent:null,
    fault_segments:{nhc:0,oob_alert:0,network:0,service:0,other:0},fault_nodes:0,unassigned_fault_segments:0}
  })
  for(const a of assets){
   const ref=String(a.object_ref),created=numberValue(a.created_at),seq=events.get(ref)??[]
   let next=0,last:StateEvent|undefined,conflicting=false
   for(const b of buckets){
    if(created>=b.observed_until)continue
    b.total_nodes++
    while(next<seq.length&&seq[next]!.at<b.observed_until){
     const event=seq[next++]!
     if(event.at<created)continue
     if(last?.at===event.at&&last.rank===event.rank&&last.state!==event.state)conflicting=true
     else if(!last||last.at!==event.at||last.rank!==event.rank)conflicting=false
     last=event
    }
    if(!last||conflicting)b.unknown_nodes++
    else if(last.state==='in_service')b.in_service_nodes++
   }
  }
  for(const f of sql.prepare('SELECT object_ref,fault_category,window_start FROM fault_segments WHERE window_start>=? AND window_start<=? ORDER BY window_start').all(start,now)){
   const i=Math.floor((numberValue(f.window_start)-start)/span),b=buckets[i]!
   const cat=f.fault_category as FaultCategory;if(!categories.includes(cat))throw new Error('invalid_fault_category')
   b.fault_segments[cat]++
   const ref=f.object_ref==null?null:String(f.object_ref)
   if(ref!==null&&(keys.get(ref)??Infinity)<=numberValue(f.window_start))faultRefs[i]!.add(ref)
   else b.unassigned_fault_segments++
  }
  for(const [i,b] of buckets.entries()){
   b.fault_nodes=faultRefs[i]!.size
   if(b.total_nodes>0&&b.unknown_nodes===0)b.in_service_percent=100*b.in_service_nodes/b.total_nodes
  }
  return {range,start,end,state_history_basis:'recorded_events_may_be_incomplete' as const,buckets}
 })
}
