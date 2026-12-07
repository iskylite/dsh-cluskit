import { afterEach, describe, expect, it } from 'vitest'
import { OpsDatabase } from '../packages/plugin-ops-store/src/db.ts'
import { assertNoPhysicalHolds, physicalLeaves, Topology, type TopologyChange } from '../packages/plugin-cluster-ledger/src/topology.ts'
import { clusterTrends } from '../packages/plugin-cluster-ledger/src/trends.ts'

const dbs:OpsDatabase[]=[]
afterEach(()=>{for(const db of dbs.splice(0))db.close()})
const hour=3_600_000
const at=Date.UTC(2026,11,7,12)
function fixture(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db)
 return {db,topo:new Topology(db)}
}
function asset(db:OpsDatabase,id:string,kind:string,state='pending_debug',health='healthy',created=at-10*hour,updated=created){
 db.writeTx(sql=>sql.prepare(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,health_sampled_at,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?)`).run(id,kind,id,'physical:'+id,state,health,health==='unknown'?null:updated,created,updated))
}
function set(topo:Topology,...changes:TopologyChange[]){
 const input={changes,expectedTopologyRevision:topo.snapshot().topologyRevision}
 const {previewDigest}=topo.preview(input)
 return topo.commit({...input,previewDigest})
}
const contains=(parentRef:string,childRef:string):TopologyChange=>({op:'upsert',type:'physical_parent',category:'membership',parentRef,childRef})
const component=(parentRef:string,childRef:string):TopologyChange=>({op:'upsert',type:'physical_component',category:'membership',parentRef,childRef})
const loc=(parentRef:string,childRef:string,slot?:number):TopologyChange=>({op:'upsert',type:'located_in',category:'location',parentRef,childRef,...(slot===undefined?{}:{metadata:{slot}})})
const dep=(parentRef:string,childRef:string):TopologyChange=>({op:'upsert',type:'depends_on',category:'dependency',parentRef,childRef})
const connected=(parentRef:string,childRef:string):TopologyChange=>({op:'upsert',type:'connected_to',category:'dependency',parentRef,childRef})
function nodes(f:ReturnType<typeof fixture>){
 asset(f.db,'P1','pod');asset(f.db,'P2','pod');asset(f.db,'p1c0','node');asset(f.db,'p1s0','switch');asset(f.db,'dcu','accelerator')
}
describe('G3 topology projections, mutation and physical holds',()=>{
 it('never guesses POD membership from names or location and preserves all-asset summary under paged filtration',()=>{
  const {db,topo}=fixture();asset(db,'P1','pod');asset(db,'p1c0','node');asset(db,'p1c1','node','in_service','unhealthy');asset(db,'R','rack')
  set(topo,loc('R','p1c0',2),contains('P1','p1c1'))
  const a=topo.snapshot({limit:1,filterState:'pending_debug'})
  expect(a.summary).toMatchObject({total_nodes:2,total_assets:4,topology_unknown_nodes:1,health_percent:null})
  expect(a.anomalies).toEqual([{code:'topology_unknown',objectRef:'p1c0'}]);expect(a.items.map(x=>x.objectRef)).toEqual(['P1'])
  expect(topo.snapshot({limit:1,cursor:a.nextCursor!}).items[0]?.objectRef).toBe('R')
  set(topo,contains('P1','p1c0'))
  expect(topo.snapshot().summary).toMatchObject({topology_unknown_nodes:0,health_percent:50})
  expect(topo.snapshot().links.find(l=>l.category==='location')?.metadata).toEqual({slot:2})
 })
 it('emits unknown for missing health, an empty inventory, and historical double-parent conflict',()=>{
  const f=fixture();expect(f.topo.snapshot().summary.health_percent).toBeNull();nodes(f)
  set(f.topo,contains('P1','p1c0'))
  f.db.writeTx(d=>d.prepare("UPDATE ops_assets SET health_state='unknown' WHERE object_ref='p1c0'").run())
  expect(f.topo.snapshot().summary).toMatchObject({topology_unknown_nodes:0,unknown_health_nodes:1,health_percent:null})
  f.db.writeTx(d=>d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('legacy-conflict','membership','physical_component','P2','p1c0',1)").run())
  expect(f.topo.snapshot().summary).toMatchObject({topology_unknown_nodes:1,health_percent:null})
  expect(()=>f.db.readTx(d=>physicalLeaves(d,'P1'))).toThrow('topology_unknown')
  set(f.topo,{op:'remove',relationId:'legacy-conflict'})
  expect(f.db.readTx(d=>physicalLeaves(d,'P1'))).toEqual(['p1c0'])
 })
 it('rejects relation type/category mismatch, incompatible endpoints, shared parent edges, cycles and unknown objects',()=>{
  const f=fixture();nodes(f);asset(f.db,'farm','cluster');asset(f.db,'segment','cluster')
  expect(()=>set(f.topo,{...contains('P1','p1c0'),category:'location'} as TopologyChange)).toThrow('relation_category_mismatch')
  expect(()=>set(f.topo,contains('P1','dcu'))).toThrow('incompatible_relation_pair')
  expect(()=>set(f.topo,contains('P1','missing'))).toThrow('unknown_object_ref')
  expect(()=>set(f.topo,contains('P1','p1c0'),component('P2','p1c0'))).toThrow('parent_conflict')
  expect(()=>set(f.topo,contains('farm','segment'),contains('segment','farm'))).toThrow('topology_cycle')
  expect(()=>set(f.topo,dep('p1c0','p1s0'),dep('p1s0','p1c0'))).toThrow('topology_cycle')
  expect(()=>set(f.topo,connected('p1c0','p1s0'),connected('p1s0','p1c0'))).toThrow('duplicate_topology_change')
  expect(f.topo.snapshot().links).toEqual([])
 })
 it('accepts redundant undirected fabric and keeps its links orthogonal to physical membership',()=>{
  const f=fixture();nodes(f);asset(f.db,'other','switch')
  set(f.topo,connected('p1c0','p1s0'),connected('p1s0','other'),connected('other','p1c0'))
  expect(f.topo.snapshot().links).toHaveLength(3);expect(f.topo.snapshot().summary.topology_unknown_nodes).toBe(1)
  expect(()=>f.db.readTx(sql=>physicalLeaves(sql,'P1'))).toThrow('topology_unknown')
  set(f.topo,contains('P1','p1c0'),contains('P1','p1s0'),component('p1c0','dcu'))
  expect(f.db.readTx(sql=>physicalLeaves(sql,'P1'))).toEqual(['p1c0','p1s0'])
  expect(f.db.readTx(sql=>physicalLeaves(sql,'p1c0'))).toEqual(['p1c0'])
 })
 it('D-17 catches every physical leaf, canonical aliases and ancestor locks; released holds do not block',()=>{
  const f=fixture();nodes(f);set(f.topo,contains('P1','p1c0'),contains('P1','p1s0'),component('p1c0','dcu'))
  f.db.writeTx(d=>d.prepare("INSERT INTO physical_holds VALUES('h','physical:dcu','other-alias','benchmark','work',1,4,NULL)").run())
  for(const target of ['P1','p1c0'])expect(()=>f.db.writeTx(d=>assertNoPhysicalHolds(d,target))).toThrow('hold_conflict')
  f.db.writeTx(d=>{
   d.prepare("UPDATE physical_holds SET released_at=5 WHERE hold_id='h'").run()
   d.prepare("INSERT INTO physical_holds VALUES('whole-group','physical:P1','P1','group_debug','work',1,5,NULL)").run()
  })
  expect(()=>f.db.writeTx(d=>assertNoPhysicalHolds(d,'p1s0'))).toThrow('hold_conflict')
  expect(f.topo.snapshot({limit:1}).activeHolds.some(h=>h.holdId==='whole-group')).toBe(true)
  f.db.writeTx(d=>d.prepare("UPDATE physical_holds SET released_at=6 WHERE hold_id='whole-group'").run())
  expect(()=>f.db.writeTx(d=>assertNoPhysicalHolds(d,'P1'))).not.toThrow()
 })
 it('preview binds old and new owners, digest, revision and generation; commit rechecks a late hold and rolls back',()=>{
  const f=fixture();nodes(f);set(f.topo,contains('P1','p1c0'))
  const old=f.topo.snapshot().links[0]!
  const q={expectedTopologyRevision:2,changes:[{op:'remove',relationId:old.relationId},contains('P2','p1c0')] as TopologyChange[]}
  const p=f.topo.preview(q)
  expect(p.objects).toEqual(['P1','P2','p1c0']);expect(p.affectedLeaves).toEqual(['p1c0'])
  expect(()=>f.topo.commit({...q,previewDigest:'wrong'})).toThrow('preview_digest_mismatch')
  f.db.writeTx(d=>d.prepare("INSERT INTO physical_holds VALUES('late','physical:p1c0','alt','maintenance','work',1,5,NULL)").run())
  expect(f.topo.preview(q).conflicts[0]?.holderRef).toBe('work')
  expect(()=>f.topo.commit({...q,previewDigest:p.previewDigest})).toThrow('hold_conflict')
  expect(f.topo.snapshot().links[0]?.parentRef).toBe('P1')
  f.db.writeTx(d=>d.prepare("UPDATE physical_holds SET released_at=6 WHERE hold_id='late'").run())
  f.db.writeTx(d=>d.prepare("UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1 WHERE singleton=1").run())
  expect(()=>f.topo.commit({...q,previewDigest:p.previewDigest})).toThrow('quarantine_active')
  f.db.writeTx(d=>d.prepare("UPDATE runtime_state SET recovery_quarantine=0 WHERE singleton=1").run())
  expect(()=>f.topo.commit({...q,previewDigest:p.previewDigest})).toThrow('preview_digest_mismatch')
  const changed=f.topo.commit({...q,previewDigest:f.topo.preview(q).previewDigest})
  expect(changed.topologyRevision).toBe(3);expect(f.topo.snapshot().links[0]?.parentRef).toBe('P2')
  expect(()=>f.topo.commit({...q,previewDigest:p.previewDigest})).toThrow('revision_conflict')
 })
 it('changes physical evidence applicability without deleting receipts, and no-op replays create no drift',()=>{
  const f=fixture();nodes(f);asset(f.db,'elsewhere','node')
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('task','session','pod_delivery','task','active','queued',0,0)").run()
   d.prepare("INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,member_snapshot_sha256,accepted_at) VALUES('delivery','P1','task','accepted','original-snapshot',100)").run()
   d.prepare("INSERT INTO memories(memory_id,scope_kind,scope_value,title,content,source_conversation_id,source_message_seq,created_at,updated_at) VALUES('M','cluster','P1','Title','evidence','session',1,0,0),('Other','cluster','X','Other','separate','session',2,0,0)").run()
   d.prepare("INSERT INTO memory_entity_links VALUES('M','P1','pod'),('Other','elsewhere','node')").run()
  })
  const r=set(f.topo,contains('P1','p1c0'))
  expect(r).toEqual({topologyRevision:2,objects:['P1','p1c0']})
  expect(set(f.topo,contains('P1','p1c0'))).toEqual({topologyRevision:2,objects:[]})
  const facts=f.db.readTx(d=>({delivery:d.prepare('SELECT * FROM pod_deliveries').get(),memory:d.prepare('SELECT review_state,revision FROM memories ORDER BY memory_id').all(),events:d.prepare('SELECT object_ref,cause FROM asset_drift_events ORDER BY object_ref').all()}))
  expect(facts.delivery).toMatchObject({stage:'review_required',revision:2,accepted_at:100,member_snapshot_sha256:'original-snapshot'})
  expect(facts.memory).toEqual([{review_state:'stale',revision:2},{review_state:'active',revision:1}])
  expect(facts.events).toEqual([{object_ref:'P1',cause:'topology_changed'},{object_ref:'p1c0',cause:'topology_changed'}])
 })
})
describe('G3 UTC bucket projections',()=>{
 it('returns 24/7/30 UTC buckets: no observations or nodes ≠ 0% in service',()=>{
  const {db}=fixture()
  for(const [range,count,span] of [['24h',24,hour],['7d',7,hour*24],['30d',30,hour*24]] as const){
   const p=clusterTrends(db,range,at+1000)
   expect(p.buckets).toHaveLength(count);expect(p.end-p.start).toBe(count*span)
   expect(p.buckets.every(b=>b.start%span===0&&b.end-b.start===span&&b.in_service_percent===null)).toBe(true)
   expect(p.buckets.at(-1)?.observed_until).toBe(at+1001)
  }
 })
 it('reconstructs lifecycle with true UTC boundaries; no current-state backfill over historical gaps',()=>{
  const {db}=fixture(),later=at+1000
  asset(db,'A','node','maintenance','degraded',at-4*hour,later)
  asset(db,'B','node','in_service','healthy',at-hour,later)
  db.writeTx(d=>{
   d.prepare("INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,created_at) VALUES('r1','A','pending_delivery','in_service','verified','r1',?),('r2','A','in_service','maintenance','recheck','r2',?)").run(at-2*hour,at)
   d.prepare("INSERT INTO asset_transitions VALUES('late-observation','B','in_service','healthy',?,?)").run(at-2*hour,later)
  })
  const p=clusterTrends(db,'24h',later)
  expect(p.state_history_basis).toBe('recorded_events_may_be_incomplete')
  expect(p.buckets.find(b=>b.end===at-2*hour)).toMatchObject({total_nodes:1,unknown_nodes:1,in_service_percent:null})
  expect(p.buckets.find(b=>b.end===at-hour)).toMatchObject({total_nodes:1,unknown_nodes:0,in_service_percent:100})
  expect(p.buckets.find(b=>b.end===at)).toMatchObject({total_nodes:2,in_service_nodes:1,unknown_nodes:1,in_service_percent:null})
  expect(p.buckets.at(-1)).toMatchObject({total_nodes:2,in_service_nodes:1,unknown_nodes:0,in_service_percent:50})
 })
 it('counts fault snippets by start once and attributes only known nodes without inventing absence',()=>{
  const {db}=fixture();asset(db,'A','node');asset(db,'S','switch')
  db.writeTx(d=>{
   const s=d.prepare('INSERT INTO fault_segments(segment_id,object_ref,fault_category,window_start,window_end,summary) VALUES (?,?,?,?,?,?)')
   s.run('1','A','nhc',at-hour,at+100,'observed')
   s.run('2','A','network',at-hour+100,at+100,'observed')
   s.run('3','S','oob_alert',at,at+100,'switch')
   s.run('4',null,'other',at,at+100,'unassigned')
   s.run('5','A','service',at+1000,at+2000,'future')
  })
  const p=clusterTrends(db,'24h',at+1)
  expect(p.buckets.find(b=>b.start===at-hour)).toMatchObject({fault_nodes:1,unassigned_fault_segments:0,fault_segments:{nhc:1,network:1}})
  expect(p.buckets.at(-1)).toMatchObject({fault_nodes:0,unassigned_fault_segments:2,fault_segments:{oob_alert:1,other:1,service:0,nhc:0}})
 })
})
