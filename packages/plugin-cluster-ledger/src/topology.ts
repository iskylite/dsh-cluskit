import { createHash, randomUUID } from 'node:crypto'
import { CLUSTER_MAX_TARGETS, type OpsStore } from '@cluskit/plugin-ops-store'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Sql=Parameters<Parameters<OpsStore['writeTx']>[0]>[0]
export type AssetKind='cluster'|'pod'|'rack'|'node'|'accelerator'|'switch'
export type Category='location'|'membership'|'dependency'
export type RelationType='located_in'|'physical_parent'|'physical_component'|'depends_on'|'connected_to'
type Pair={category:Category;type:RelationType;parentRef:string;childRef:string}
type Json=null|boolean|number|string|Json[]|{[k:string]:Json}
export type TopologyChange=({op:'upsert';metadata?:Record<string,Json>}&Pair)|{op:'remove';relationId:string}
export interface TopologyEdit { changes:TopologyChange[]; expectedTopologyRevision:number }
export interface TopologyCommit extends TopologyEdit {previewDigest:string}
export interface InventoryQuery {filterState?:string;cursor?:string;limit?:number}
interface Entity{objectRef:string;kind:AssetKind;displayName:string;physicalKey:string|null;lifecycleState:string;health:string;healthSampledAt:number|null;revision:number}
interface Edge extends Pair {relationId:string;metadata:Record<string,Json>;revision:number}
interface Graph{assets:Map<string,Entity>;edges:Edge[]}
export interface Hold {holdId:string;objectRef:string;physicalKey:string;holderKind:string;holderRef:string;acquiredAt:number}
export class TopologyError extends Error {
 constructor(public readonly code:string, public readonly conflicts:Hold[]=[]){super(code)}
}
function fail(code:string):never{throw new TopologyError(code)}
const categoryFor:Record<RelationType,Category>={located_in:'location',physical_parent:'membership',physical_component:'membership',depends_on:'dependency',connected_to:'dependency'}
const kinds=['cluster','pod','rack','node','accelerator','switch'] as const
const computeOrSwitch=['node','switch']
const pairs:Record<RelationType,Readonly<Record<string,readonly AssetKind[]>>>={
 located_in:{cluster:['rack'],rack:['pod','node','switch']},
 physical_parent:{cluster:['cluster','pod','node','switch'],pod:['node','switch']},
 physical_component:{pod:['node','switch'],node:['accelerator']},
 depends_on:{node:['node','switch'],switch:['node','switch'],accelerator:['node','switch']},
 connected_to:{node:['node','switch'],switch:['node','switch']},
}
function sorted<T extends string>(s:Iterable<T>):T[]{return [...s].sort()}
const hash=(s:unknown)=>createHash('sha256').update(JSON.stringify(s)).digest('hex')
function cleanRef(v:unknown){if(typeof v!=='string'||!v.trim()||v.length>250||/[\x00-\x1f\x7f]/.test(v))fail('invalid_object_ref');return v}
function stringOrder(a:string,b:string){return a<b?-1:a>b?1:0}
function plain(v:unknown):v is Record<string,unknown>{return v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)}
function json(v:unknown,depth=0):Json{
 if(depth>12)fail('invalid_relation_metadata')
 if(v===null||typeof v==='boolean'||typeof v==='string'||typeof v==='number'&&Number.isFinite(v))return v
 if(Array.isArray(v))return v.map(item=>json(item,depth+1))
 if(!plain(v))return fail('invalid_relation_metadata')
 return Object.fromEntries(Object.keys(v).sort().map(k=>[k,json(v[k],depth+1)]))
}
function meta(v:unknown):Record<string,Json>{
 if(!plain(v))return fail('invalid_relation_metadata')
 const result=json(v) as Record<string,Json>
 if(Buffer.byteLength(JSON.stringify(result))>16*1024)fail('relation_metadata_too_large')
 return result
}
function load(sql:Sql):Graph {
 const assets=new Map(sql.prepare('SELECT * FROM ops_assets ORDER BY object_ref').all().map(r=>{
  const asset:Entity={objectRef:String(r.object_ref),kind:r.kind as AssetKind,displayName:String(r.display_name),physicalKey:r.physical_key==null?null:String(r.physical_key),lifecycleState:String(r.lifecycle_state),health:String(r.health_state),healthSampledAt:r.health_sampled_at==null?null:Number(r.health_sampled_at),revision:Number(r.revision)}
  return [asset.objectRef,asset] as const
 }))
 const edges=sql.prepare('SELECT * FROM asset_topology_relations ORDER BY relation_id').all().map(r=>({
  relationId:String(r.relation_id),category:r.relation_category as Category,type:r.relation_type as RelationType,parentRef:String(r.parent_ref),childRef:String(r.child_ref),
  metadata:meta(JSON.parse(String(r.metadata_json))),revision:Number(r.revision),
 }))
 return {assets,edges}
}
function asPairKey(p:Pair,metadata?:Record<string,Json>){
 if(p.type==='connected_to'){
  const srcPort=typeof metadata?.src_port==='string'?metadata.src_port:''
  const dstPort=typeof metadata?.dst_port==='string'?metadata.dst_port:''
  const plane=typeof metadata?.plane==='string'?metadata.plane:''
  if(srcPort||dstPort||plane)return JSON.stringify([p.type,...sorted([p.parentRef+':'+srcPort,p.childRef+':'+dstPort]),plane])
  return JSON.stringify([p.type,...sorted([p.parentRef,p.childRef])])
 }
 return JSON.stringify([p.type,p.parentRef,p.childRef])
}
function checkPair(p:Pair,assets:Graph['assets']):string|undefined{
 if(!Object.hasOwn(categoryFor,p.type)||categoryFor[p.type]!==p.category)return 'relation_category_mismatch'
 const parent=assets.get(p.parentRef),child=assets.get(p.childRef)
 if(!parent||!child)return 'unknown_object_ref'
 if(parent.objectRef===child.objectRef)return 'topology_cycle'
 if(!pairs[p.type][parent.kind]?.includes(child.kind))return 'incompatible_relation_pair'
 return undefined
}
function indexEdges(edges:Edge[],key:'parentRef'|'childRef',filter:(e:Edge)=>boolean){
 const out=new Map<string,Edge[]>()
 for(const e of edges)if(filter(e)){const group=out.get(e[key]);if(group)group.push(e);else out.set(e[key],[e])}
 return out
}
const membership=(e:Edge)=>e.category==='membership'
const directional=(e:Edge)=>e.type!=='connected_to'
function traversed(start:Iterable<string>,graph:Map<string,Edge[]>,to:'parentRef'|'childRef'){
 const refs=new Set(start),queue=[...refs]
 for(let i=0;i<queue.length;i++)for(const e of graph.get(queue[i]!)??[]){const next=e[to];if(!refs.has(next)){refs.add(next);queue.push(next)}}
 return refs
}
function validateGraph(g:Graph){
 const pairs=new Set<string>(),parents=new Set<string>()
 for(const p of g.edges){
  const err=checkPair(p,g.assets);if(err)fail(err)
  const key=asPairKey(p,p.metadata);if(pairs.has(key))fail('duplicate_relation');pairs.add(key)
  // V2 Patch 2: POD is membership-scoped and may span multiple racks via located_in.
  if(p.category!=='dependency'&&!(p.type==='located_in'&&g.assets.get(p.childRef)?.kind==='pod')){
    const slot=JSON.stringify([p.category,p.childRef]);if(parents.has(slot))fail('parent_conflict');parents.add(slot)
  }
 }
 // Kahn's algorithm for the directed categories; connected_to represents physical
 // redundancy and permits meshes. Mixing spatial and physical edges is never a cycle.
 for(const category of ['location','membership','dependency'] as const){
  const outgoing=indexEdges(g.edges,'parentRef',e=>directional(e)&&e.category===category)
  const counts=new Map<string,number>()
  for(const edges of outgoing.values())for(const e of edges){
   if(!counts.has(e.parentRef))counts.set(e.parentRef,0)
   counts.set(e.childRef,(counts.get(e.childRef)??0)+1)
  }
  const roots=[...counts].filter(([,v])=>v===0).map(([r])=>r)
  for(let i=0;i<roots.length;i++)for(const e of outgoing.get(roots[i]!)??[]){
   const more=counts.get(e.childRef)!-1;counts.set(e.childRef,more);if(more===0)roots.push(e.childRef)
  }
  if(roots.length!==counts.size)fail('topology_cycle')
 }
}
function holdsScoped(sql:Sql,refs:Set<string>,keys:Set<string>):Hold[]{
 if(!refs.size&&!keys.size)return []
 const refJson=JSON.stringify([...refs])
 const keyJson=JSON.stringify([...keys])
 return sql.prepare(`SELECT hold_id,object_ref,physical_key,holder_kind,holder_ref,acquired_at
  FROM physical_holds
  WHERE released_at IS NULL
    AND (object_ref IN (SELECT value FROM json_each(?)) OR physical_key IN (SELECT value FROM json_each(?)))
  ORDER BY physical_key,hold_id`).all(refJson,keyJson).map(r=>({
  holdId:String(r.hold_id),objectRef:String(r.object_ref),physicalKey:String(r.physical_key),holderKind:String(r.holder_kind),holderRef:String(r.holder_ref),acquiredAt:Number(r.acquired_at),
 }))
}
function scopedSubgraph(sql:Sql,targets:Iterable<string>){
 const list=[...new Set([...targets].map(cleanRef))]
 if(!list.length)return {assets:new Map<string,Entity>(),leaves:[] as string[],refs:new Set<string>(),keys:new Set<string>(),parentEdges:new Map<string,Array<{parentRef:string;childRef:string;type:RelationType}>>(),childEdges:new Map<string,Array<{parentRef:string;childRef:string;type:RelationType}>>()}
 const targetJson=JSON.stringify(list)
 const relRows=sql.prepare(`WITH RECURSIVE
  down(ref) AS (
   SELECT value FROM json_each(?)
   UNION
   SELECT r.child_ref FROM asset_topology_relations r JOIN down d ON r.parent_ref=d.ref WHERE r.relation_category='membership'
  ),
  up(ref) AS (
   SELECT value FROM json_each(?)
   UNION
   SELECT r.parent_ref FROM asset_topology_relations r JOIN up u ON r.child_ref=u.ref WHERE r.relation_category='membership'
  ),
  scope_refs(ref) AS (SELECT ref FROM down UNION SELECT ref FROM up)
  SELECT r.parent_ref,r.child_ref,r.relation_type
  FROM asset_topology_relations r
  WHERE r.relation_category='membership'
    AND (r.parent_ref IN (SELECT ref FROM scope_refs) OR r.child_ref IN (SELECT ref FROM scope_refs))`).all(targetJson,targetJson)
 const allRefs=new Set<string>(list)
 const parentEdges=new Map<string,Array<{parentRef:string;childRef:string;type:RelationType}>>()
 const childEdges=new Map<string,Array<{parentRef:string;childRef:string;type:RelationType}>>()
 for(const row of relRows){
  const parentRef=String(row.parent_ref),childRef=String(row.child_ref),type=row.relation_type as RelationType
  allRefs.add(parentRef);allRefs.add(childRef)
  const e={parentRef,childRef,type}
  const downList=childEdges.get(parentRef);if(downList)downList.push(e);else childEdges.set(parentRef,[e])
  const upList=parentEdges.get(childRef);if(upList)upList.push(e);else parentEdges.set(childRef,[e])
 }
 const assetRows=sql.prepare(`SELECT object_ref,kind,display_name,physical_key,lifecycle_state,health_state,health_sampled_at,revision
  FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...allRefs]))
 const assets=new Map<string,Entity>()
 for(const r of assetRows){
  const a:Entity={objectRef:String(r.object_ref),kind:r.kind as AssetKind,displayName:String(r.display_name),physicalKey:r.physical_key==null?null:String(r.physical_key),lifecycleState:String(r.lifecycle_state),health:String(r.health_state),healthSampledAt:r.health_sampled_at==null?null:Number(r.health_sampled_at),revision:Number(r.revision)}
  assets.set(a.objectRef,a)
 }
 const leaves=new Set<string>(),refs=new Set<string>(),keys=new Set<string>()
 for(const rootRef of list){
  if(!assets.has(rootRef))fail('unknown_object_ref')
  const desc=new Set<string>([rootRef]),dq=[rootRef]
  for(let i=0;i<dq.length;i++)for(const e of childEdges.get(dq[i]!)??[]){if(!desc.has(e.childRef)){desc.add(e.childRef);dq.push(e.childRef)}}
  const anc=new Set<string>([rootRef]),aq=[rootRef]
  for(let i=0;i<aq.length;i++)for(const e of parentEdges.get(aq[i]!)??[]){if(!anc.has(e.parentRef)){anc.add(e.parentRef);aq.push(e.parentRef)}}
  for(const ref of desc){
   const up=parentEdges.get(ref)??[]
   if(up.length>1)fail('topology_unknown')
   for(const e of up){
    const p=assets.get(e.parentRef),c=assets.get(e.childRef)
    if(!p||!c||!pairs[e.type]?.[p.kind]?.includes(c.kind))fail('topology_unknown')
   }
  }
  const partLeaves=[...desc].filter(ref=>{const k=assets.get(ref)?.kind;return k==='node'||k==='switch'||(ref===rootRef&&k==='accelerator')})
  const rootKind=assets.get(rootRef)!.kind
  if((rootKind==='pod'||rootKind==='cluster')&&!partLeaves.length)fail('topology_unknown')
  if(!partLeaves.length)fail('physical_members_required')
  for(const r of desc){refs.add(r);const pk=assets.get(r)?.physicalKey;if(pk)keys.add(pk)}
  for(const r of anc){refs.add(r);const pk=assets.get(r)?.physicalKey;if(pk)keys.add(pk)}
  for(const l of partLeaves)leaves.add(l)
 }
 return {assets,leaves:sorted(leaves),refs,keys,parentEdges,childEdges}
}
function holds(sql:Sql,graph:Graph,refs:Set<string>):Hold[]{
 const keys=new Set([...refs].map(r=>graph.assets.get(r)?.physicalKey).filter((k):k is string=>k!=null))
 return holdsScoped(sql,refs,keys)
}
function membershipIndexes(g:Graph){
 return {f:indexEdges(g.edges,'parentRef',membership),r:indexEdges(g.edges,'childRef',membership)}
}
function scope(g:Graph,objectRef:string,index=membershipIndexes(g)){
 cleanRef(objectRef);if(!g.assets.has(objectRef))fail('unknown_object_ref')
 const {f,r}=index
 const descendants=traversed([objectRef],f,'childRef')
 for(const ref of descendants){
  if((r.get(ref)?.length??0)>1||(r.get(ref)??[]).some(e=>checkPair(e,g.assets)))fail('topology_unknown')
 }
 for(const ref of descendants){
  const seen=new Set<string>()
  for(let current:string|undefined=ref;current;){
   if(seen.has(current)||(r.get(current)?.length??0)>1)fail('topology_unknown')
   const edge:Edge|undefined=r.get(current)?.[0]
   if(edge&&checkPair(edge,g.assets))fail('topology_unknown')
   seen.add(current);current=edge?.parentRef
  }
 }
 const leaves=[...descendants].filter(ref=>computeOrSwitch.includes(g.assets.get(ref)!.kind)||ref===objectRef&&g.assets.get(ref)!.kind==='accelerator')
 const kind=g.assets.get(objectRef)!.kind
 if((kind==='pod'||kind==='cluster')&&!leaves.length)fail('topology_unknown')
 const refs=new Set([...descendants,...traversed([objectRef],r,'parentRef')])
 return {leaves:leaves.sort(),refs}
}
/** Caller holds the write transaction when the result guards any mutation. */
export function physicalLeaves(sql:Sql,objectRef:string):string[]{return scopedSubgraph(sql,[objectRef]).leaves}
/** Batch admission: scoped WITH RECURSIVE traversal instead of full-graph SELECT *. */
export function unlockedPhysicalLeaves(sql:Sql,targets:Iterable<string>):string[]{
 const sg=scopedSubgraph(sql,targets)
 const conflicts=holdsScoped(sql,sg.refs,sg.keys)
 if(conflicts.length)throw new TopologyError('hold_conflict',conflicts)
 return sg.leaves
}
export function assertNoPhysicalHolds(sql:Sql,objectRef:string):void{
 const sg=scopedSubgraph(sql,[objectRef])
 const conflicts=holdsScoped(sql,sg.refs,sg.keys)
 if(conflicts.length)throw new TopologyError('hold_conflict',conflicts)
}
function topoKnown(graph:Graph,parents:Map<string,Edge[]>,ref:string):boolean{
 const visited=new Set<string>();let current=ref
 while(true){
  if(visited.has(current))return false;visited.add(current)
  const edges=parents.get(current)??[]
  if(edges.length!==1)return edges.length===0&&current!==ref&&graph.assets.get(current)?.kind==='cluster'
  const e=edges[0]!
  if(checkPair(e,graph.assets))return false
  // A standalone POD can be a legitimate explicitly managed authority.
  if(graph.assets.get(e.parentRef)?.kind==='pod'&&!parents.has(e.parentRef))return true
  current=e.parentRef
 }
}
function stateRevision(sql:Sql){
 const state=sql.prepare('SELECT topology_revision,recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(!state||!Number.isSafeInteger(state.topology_revision))return fail('invalid_topology_revision')
 return {revision:Number(state.topology_revision),generation:Number(state.recovery_generation),quarantine:state.recovery_quarantine===1}
}
function edits(sql:Sql,input:TopologyEdit){
 if(!plain(input))fail('invalid_topology_changes')
 const state=stateRevision(sql)
 if(input.expectedTopologyRevision!==state.revision)fail('revision_conflict')
 if(!Array.isArray(input.changes)||input.changes.length<1||input.changes.length>CLUSTER_MAX_TARGETS)fail('invalid_topology_changes')
 const before=load(sql),after={assets:before.assets,edges:before.edges.slice()}
 const previousById=new Map(before.edges.map(e=>[e.relationId,e]))
 const updated=new Map<string,Edge>(),deleted=new Set<string>(),seen=new Set<string>()
 const previousByPair=new Map(before.edges.map(e=>[asPairKey(e),e]))
 for(const raw of input.changes){
  if(!plain(raw))fail('invalid_topology_changes')
  if(raw.op==='remove'){
   const id=cleanRef(raw.relationId),old=previousById.get(id)
   if(!old)fail('unknown_relation')
   const key=asPairKey(old);if(seen.has(key))fail('duplicate_topology_change')
   seen.add(key);deleted.add(id)
  }else if(raw.op==='upsert'){
   const p:Pair={category:raw.category,type:raw.type,parentRef:cleanRef(raw.parentRef),childRef:cleanRef(raw.childRef)}
   const err=checkPair(p,before.assets);if(err)fail(err)
   if(p.type==='connected_to'&&p.parentRef>p.childRef)[p.parentRef,p.childRef]=[p.childRef,p.parentRef]
   const key=asPairKey(p);if(seen.has(key))fail('duplicate_topology_change');seen.add(key)
   const old=previousByPair.get(key)
   const data=raw.metadata===undefined?(old?.metadata??{}):meta(raw.metadata)
   if(old&&old.category===p.category&&JSON.stringify(old.metadata)===JSON.stringify(data))continue
   const relationId=old?.relationId??'relation-'+hash(p)
   updated.set(relationId,{...p,metadata:data,relationId,revision:(old?.revision??0)+1})
  }else fail('invalid_topology_change')
 }
 after.edges=[...after.edges.filter(e=>!deleted.has(e.relationId)&&!updated.has(e.relationId)),...updated.values()]
 validateGraph(after)
 const changed=[...updated.values(),...[...deleted].map(id=>previousById.get(id)!)]
 const covered=new Set<string>(),affected=new Set<string>(),holdRefs=new Set<string>()
 for(const g of [before,after]){
  const down=indexEdges(g.edges,'parentRef',membership),up=indexEdges(g.edges,'childRef',membership)
  const locationDown=indexEdges(g.edges,'parentRef',e=>e.category==='location')
  const locationUp=indexEdges(g.edges,'childRef',e=>e.category==='location')
  for(const edge of changed){
   // Reassigning a rack affects only things located in that rack, not all
   // members of its old and new sites. Membership is kept as a separate graph.
   const spatial=edge.category==='location'?traversed([edge.childRef],locationDown,'childRef'):new Set<string>()
   const downstream=traversed(edge.category==='location'?spatial:edge.category==='membership'?[edge.childRef]:[edge.parentRef,edge.childRef],down,'childRef')
   for(const ref of downstream){affected.add(ref);holdRefs.add(ref);covered.add(ref)}
   for(const ref of traversed([edge.parentRef,edge.childRef,...downstream],up,'parentRef')){
    affected.add(ref);holdRefs.add(ref)
    const owner=g.assets.get(ref)?.kind;if(owner==='pod'||owner==='node')covered.add(ref)
   }
   if(edge.category==='location')for(const ref of traversed([edge.parentRef,edge.childRef],locationUp,'parentRef'))affected.add(ref)
  }
 }
 const objects=sorted(affected),affectedLeaves=sorted([...holdRefs].filter(r=>computeOrSwitch.includes(before.assets.get(r)!.kind)))
 const conflicts=holds(sql,before,holdRefs)
 const semantic={topologyRevision:state.revision,generation:state.generation,objects,affectedLeaves,conflicts,updates:[...updated.values()].sort((a,b)=>stringOrder(a.relationId,b.relationId)),removals:sorted(deleted)}
 return {state,before,covered,updated,deleted,semantic,previewDigest:hash(semantic)}
}
export class Topology{
 constructor(private readonly store:Store){}
 snapshot(input:InventoryQuery={}){
  if(!plain(input)||input.filterState!==undefined&&(typeof input.filterState!=='string'||input.filterState.length>40))fail('invalid_inventory_query')
  return this.store.readTx(sql=>{
   const g=load(sql),parents=indexEdges(g.edges,'childRef',membership),assets=[...g.assets.values()]
   const items=assets.map(a=>({...a,topology_unknown:computeOrSwitch.includes(a.kind)&&!topoKnown(g,parents,a.objectRef)}))
   const nodes=items.filter(a=>a.kind==='node'),unknown=nodes.filter(a=>a.topology_unknown).map(a=>a.objectRef)
   const summary={
    total_assets:assets.length,total_nodes:nodes.length,topology_unknown_nodes:unknown.length,
    unknown_health_nodes:nodes.filter(a=>a.health==='unknown'||a.healthSampledAt===null).length,
    states:Object.fromEntries(sorted(new Set(items.map(a=>a.lifecycleState))).map(k=>[k,items.filter(a=>a.lifecycleState===k).length])),
    kinds:Object.fromEntries(kinds.map(k=>[k,items.filter(a=>a.kind===k).length])),
    health_percent:null as number|null,
   }
   if(nodes.length&&!summary.unknown_health_nodes&&!unknown.length)summary.health_percent=100*nodes.filter(a=>a.health==='healthy').length/nodes.length
   const limit=input.limit??50;if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>1000)fail('invalid_page_limit')
   const cursor=input.cursor===undefined?null:Buffer.from(cleanRef(input.cursor))
   const filtered=items.filter(a=>(!input.filterState||a.lifecycleState===input.filterState)&&(!cursor||Buffer.compare(Buffer.from(a.objectRef),cursor)>0))
   const page=filtered.slice(0,limit),visible=new Set(page.map(a=>a.objectRef))
   const related=traversed(visible,indexEdges(g.edges,'parentRef',membership),'childRef')
   for(const ref of traversed(visible,parents,'parentRef'))related.add(ref)
   return {topologyRevision:stateRevision(sql).revision,summary,items:page,nextCursor:filtered.length>limit?page.at(-1)!.objectRef:null,
    activeHolds:holds(sql,g,related),links:g.edges.filter(e=>visible.has(e.childRef)||visible.has(e.parentRef)),anomalies:unknown.map(objectRef=>({code:'topology_unknown',objectRef})),
    health_basis:'latest_recorded_observation' as const}
  })
 }
 preview(input:TopologyEdit){
  return this.store.readTx(sql=>{
   const {semantic,previewDigest}=edits(sql,input)
   return {...semantic,previewDigest}
  })
 }
 commit(input:TopologyCommit){
  return this.store.writeTx(sql=>{
   const plan=edits(sql,input)
   if(plan.state.quarantine)fail('quarantine_active')
   if(plan.semantic.conflicts.length)throw new TopologyError('hold_conflict',plan.semantic.conflicts)
   if(plan.previewDigest!==input.previewDigest)fail('preview_digest_mismatch')
   if(!plan.updated.size&&!plan.deleted.size)return {topologyRevision:plan.state.revision,objects:[]}
   const now=Date.now()
   for(const id of plan.deleted)sql.prepare('DELETE FROM asset_topology_relations WHERE relation_id=?').run(id)
   for(const e of plan.updated.values())sql.prepare(`INSERT INTO asset_topology_relations
(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES (?,?,?,?,?,?,?,?)
ON CONFLICT(relation_id) DO UPDATE SET relation_category=excluded.relation_category,metadata_json=excluded.metadata_json,revision=excluded.revision,updated_at=excluded.updated_at`)
   .run(e.relationId,e.category,e.type,e.parentRef,e.childRef,JSON.stringify(e.metadata),e.revision,now)
   for(const ref of plan.covered){
    sql.prepare("UPDATE benchmark_results SET applicability='review_required' WHERE object_ref=? AND applicability='current'").run(ref)
    sql.prepare("UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE pod_ref=? AND stage IN ('accepted','activated')").run(ref)
   }
   for(const ref of plan.semantic.objects){
    sql.prepare("INSERT INTO asset_drift_events(event_id,object_ref,cause,evidence_ref,observed_at,created_at) VALUES(?,?,'topology_changed',?,?,?)").run(randomUUID(),ref,input.previewDigest,now,now)
    sql.prepare(`UPDATE memories SET review_state='stale',stale_reason='topology_changed',revision=revision+1,updated_at=?
                 WHERE review_state='active' AND EXISTS(SELECT 1 FROM memory_entity_links AS mel WHERE mel.memory_id=memories.memory_id AND mel.object_ref=?)`).run(now,ref)
   }
   const changed=sql.prepare('UPDATE runtime_state SET topology_revision=topology_revision+1 WHERE singleton=1 AND topology_revision=? AND recovery_generation=? AND recovery_quarantine=0').run(plan.state.revision,plan.state.generation)
   if(!changed.changes)fail('revision_conflict')
   return {topologyRevision:plan.state.revision+1,objects:plan.semantic.objects}
  })
 }
}
