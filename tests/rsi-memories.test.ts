import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {Memories,extractMemorySource,matchedMemories,freezeRunMemories,readRunMemories,validateMemoryRefs,type CreateMemory,type MemorySourceReader} from '../packages/plugin-rsi-eval/src/memories.ts'
import {Incidents,type IncidentDetail} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {attachSkillDependencies} from '../packages/plugin-rsi-eval/src/drift-guard.ts'

const dbs:OpsDatabase[]=[]
afterEach(()=>{for(const db of dbs.splice(0))db.close()})
const conversation='ops-assistant'
const eventText='𠮷'.repeat(178)+'你好看不见'
function event(seq:number,text:string,role:'user'|'assistant'='user'){
 const message={role,id:'msg:'+seq,source:{kind:role==='user'?'user':'model'},content:[{type:'text',text},{type:'thinking',text:'unexposed reasoning'}]}
 return {seq,surfaceOp:'append',type:role+'/message',data:role==='assistant'?{message}:message}
}
function fixture(source?:MemorySourceReader){
 const db=new OpsDatabase(':memory:',true);dbs.push(db);expect(db.schemaVersion()).toBeGreaterThanOrEqual(6)
 let time=10_000
 const reader=source??(async (id,seq)=>extractMemorySource(id,seq,[event(seq,eventText)]))
 const memories=new Memories(db,reader,()=>++time)
 db.writeTx(d=>{
  const asset=d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'in_service',1,1)")
  asset.run('cluster1','cluster','区域一','asset:c1');asset.run('cluster2','cluster','区域二','asset:c2')
  asset.run('compute-a','node','p3c0','asset:a');asset.run('compute-b','node','p4c0','asset:b')
  d.exec(`INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES
  ('member1','membership','physical_parent','cluster1','compute-a',1),('member2','membership','physical_parent','cluster2','compute-b',1)`)
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('address','compute-a','inband_ssh',1,1,?)").run(JSON.stringify({address:'192.0.2.21',hostname:'p3c0'}))
  d.exec("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('serial1','compute-a','serial','old-value',0,1)")
 })
 let counter=0
 async function remember(q:Partial<CreateMemory>={}){
  return memories.create({title:'记录校验口径',content:'给出证据和结论',scopeKind:'global_preference',scopeValue:'global',
    requestKey:'mem-'+(++counter),sourceConversationId:conversation,sourceMessageSeq:14,activate:true,...q},conversation)
 }
 const get=(id:string)=>memories.list().find(r=>r.memoryId===id)
 return {db,memories,get,remember}
}
describe('M8 source-anchored persistent memories and transactional drift',()=>{
 it('extracts exact user/assistant text, refuses inherited/synthetic/replaced/hidden events, caps Unicode excerpts at 180',async()=>{
  const f=fixture()
  expect(extractMemorySource(conversation,2,[event(2,'plain','assistant')])).toMatchObject({seq:2,role:'assistant',text:'plain'})
  expect(extractMemorySource(conversation,2,[event(3,'fake')])).toBeNull()
  expect(extractMemorySource(conversation,2,[event(2,'inherited')],3)).toBeNull()
  expect(extractMemorySource(conversation,2,[{...event(2,'hidden'),surfaceOp:{op:'replace',startSeq:1,endSeq:1}}])).toBeNull()
  expect(extractMemorySource(conversation,2,[{...event(2,'plugin'),data:{role:'user',id:'msg:2',source:{kind:'plugin'},content:[{type:'text',text:'scope'}]}}])).toBeNull()
  const ref=await f.remember()
  const actual=await f.memories.sourceExcerpt(ref,conversation)
  expect([...actual.excerpt]).toHaveLength(180);expect(actual.excerpt).toBe('𠮷'.repeat(178)+'你好')
  await expect(f.memories.sourceExcerpt(ref,'another-session')).rejects.toThrow('memory_source_not_visible')
  await expect(f.remember({sourceConversationId:'another-session'})).rejects.toThrow('invalid_memory_source')
 })
 it('rereads source bytes, rejects source replacement and never leaks during an in-flight revocation',async()=>{
  let text='first source',later:undefined|(()=>void)
  let delayed=false
  const f=fixture(async (id,seq)=>{
   if(delayed)await new Promise<void>(resolve=>{later=resolve})
   return extractMemorySource(id,seq,[event(seq,text)])
  })
  const ref=await f.remember()
  text='wrong body';await expect(f.memories.sourceExcerpt(ref,conversation)).rejects.toThrow('memory_source_changed')
  text='first source';delayed=true
  const pending=f.memories.sourceExcerpt(ref,conversation)
  const gone=f.memories.revoke({memoryId:ref.memoryId,expectedRevision:1,requestKey:'revoke'})
  later!()
  await expect(pending).rejects.toThrow('memory_source_not_visible')
  await expect(f.memories.sourceExcerpt(gone,conversation)).rejects.toThrow('memory_source_not_visible')
  expect(f.get(ref.memoryId)?.content).toBe('')
 })
 it('requires exact scoped identities for literal hosts and IPs; no cross-cluster or global synthetic registration',async()=>{
  const f=fixture()
  await expect(f.remember({content:'读取192.0.2.21'})).rejects.toThrow('memory_requires_parameterized_address')
  await expect(f.remember({content:'读取 [2001:db8::5]'})).rejects.toThrow('memory_requires_parameterized_address')
  await expect(f.remember({title:'诊断 p3c0'})).rejects.toThrow('memory_requires_parameterized_node')
  await expect(f.remember({content:'检查 cn001'})).rejects.toThrow('memory_requires_parameterized_node')
  await expect(f.remember({scopeKind:'cluster',scopeValue:'cluster1',objectRefs:['compute-b'],content:'节点归属冲突'})).rejects.toThrow('outside_memory_cluster')
  await expect(f.remember({scopeKind:'cluster',scopeValue:'cluster1',content:'访问 192.0.2.21'})).rejects.toThrow('memory_requires_parameterized_address')
  expect(await f.remember({scopeKind:'cluster',scopeValue:'cluster1',objectRefs:['compute-a'],content:'特指集群节点 p3c0 (192.0.2.21)'})).toMatchObject({revision:1})
  expect(await f.remember({content:'从 {target_pod} 找出 {leaf_switch} 角色'})).toMatchObject({revision:1})
 })
 it('matches all five scopes by trusted explicit values and object links; unrelated, drafts and legacy unanchored rows stay inert',async()=>{
  const f=fixture()
  const global=await f.remember()
  const task=await f.remember({scopeKind:'task_type',scopeValue:'benchmark'})
  const hw=await f.remember({scopeKind:'hardware_profile',scopeValue:'DCU-Z100',objectRefs:['compute-a']})
  const top=await f.remember({scopeKind:'topology_pattern',scopeValue:'physical_parent',objectRefs:['compute-a']})
  const cluster=await f.remember({scopeKind:'cluster',scopeValue:'cluster1'})
  await f.remember({activate:false})
  f.db.writeTx(tx=>tx.exec("INSERT INTO memories VALUES('old','global_preference','global','Old','Unknown source',0,'active',NULL,'untrusted',0,1,1,1)"))
  const pick=(frame:Parameters<typeof matchedMemories>[1])=>f.db.readTx(d=>matchedMemories(d,frame).map(x=>x.memoryId).sort())
  expect(pick({})).toEqual([global.memoryId])
  expect(pick({cluster:'cluster1',hardwareProfiles:['DCU-Z100'],topologyPatterns:['physical_parent'],taskType:'benchmark',objectRefs:['cluster1','compute-a']}))
   .toEqual([global.memoryId,task.memoryId,hw.memoryId,top.memoryId,cluster.memoryId].sort())
  expect(pick({cluster:'cluster1',hardwareProfiles:['DCU-Z100'],topologyPatterns:['physical_parent'],taskType:'benchmark',objectRefs:['compute-b']}))
   .toEqual([global.memoryId,task.memoryId].sort())
 })
 it('snapshots exact immutable revision and invalidates it synchronously on edit/pin/revoke without replacing old attribution',async()=>{
  const f=fixture(),ref=await f.remember({requestKey:'create-fixed'})
  expect(await f.remember({requestKey:'create-fixed'})).toEqual(ref)
  const persist=(r=ref,run='run1')=>f.db.writeTx(d=>freezeRunMemories(d,run,[r],10))
  const view=(run='run1')=>f.db.readTx(d=>readRunMemories(d,run))[0]
  persist();persist();expect(view()).toMatchObject({content:'给出证据和结论',revision:1,invalidatedAt:null})
  const edited=f.memories.edit({memoryId:ref.memoryId,expectedRevision:1,requestKey:'edit',content:'新版本'})
  expect(edited.revision).toBe(2)
  expect(view()).toMatchObject({content:null,revision:1,invalidationReason:'memory_changed',sourceMessageSeq:14})
  expect(()=>persist()).toThrow('stale_or_revoked_memory')
  expect(()=>persist(edited)).toThrow('stale_run_memory')
  persist(edited,'run2')
  const pinned=f.memories.pin({memoryId:ref.memoryId,expectedRevision:2,requestKey:'pin',pinned:true})
  expect(f.get(ref.memoryId)).toMatchObject({pinned:true,revision:3})
  expect(view('run2')).toMatchObject({content:null,revision:2})
  persist(pinned,'run3')
  f.memories.revoke({memoryId:ref.memoryId,expectedRevision:3,requestKey:'remove'})
  expect(view('run3')).toMatchObject({content:null,revision:3,invalidationReason:'revoked'})
  expect(f.db.readTx(d=>matchedMemories(d,{}))).toEqual([])
  expect(()=>f.db.writeTx(d=>d.exec("UPDATE run_memory_snapshots SET invalidated_at=NULL"))).toThrow('immutable_run_memory_snapshot')
 })
 it.each([
  ['upstream parts replacement',"INSERT INTO asset_drift_events VALUES('changed','compute-a','hardware_changed','actual-incident',11000,11000)"],
  ['native serial rewrite',"UPDATE discovery_identity_aliases SET alias_value='new-value' WHERE alias_id='serial1'"],
  ['topology modification',"UPDATE asset_topology_relations SET metadata_json='{\"network\":\"changed\"}',updated_at=11000 WHERE relation_id='member1'"],
 ] as const)('marks related memory/skill reasons and snapshots in the same transaction after %s; owner review does not revive old run',async(_reason,sql)=>{
  const f=fixture(),ref=await f.remember({scopeKind:'cluster',scopeValue:'cluster1',objectRefs:['compute-a']})
  const other=await f.remember({scopeKind:'cluster',scopeValue:'cluster2',objectRefs:['compute-b']})
  f.db.writeTx(d=>{
   freezeRunMemories(d,'run',[ref],10)
   d.exec("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state) VALUES('s',1,'cluster1','rsi_proposal','src','setup','body','active'),('s',2,'cluster2','rsi_proposal','src','setup','body','active')")
   attachSkillDependencies(d,{skillId:'s',version:1,objectRefs:['cluster1'],parsers:[]})
   attachSkillDependencies(d,{skillId:'s',version:2,objectRefs:['cluster2'],parsers:[]})
   d.exec(sql)
   expect(d.prepare('SELECT review_state FROM memories WHERE memory_id=?').get(ref.memoryId)?.review_state).toBe('stale')
   expect(d.prepare('SELECT review_state FROM skill_bundles WHERE skill_id=? AND version=1').get('s')?.review_state).toBe('stale')
   expect(d.prepare('SELECT review_state FROM skill_bundles WHERE skill_id=? AND version=2').get('s')?.review_state).toBe('active')
   expect(readRunMemories(d,'run')[0]?.invalidatedAt).not.toBeNull()
  })
  expect(f.get(other.memoryId)?.reviewState).toBe('active')
  expect(()=>f.db.readTx(d=>validateMemoryRefs(d,[ref]))).toThrow('stale_or_revoked_memory')
  const newer=f.memories.review({memoryId:ref.memoryId,expectedRevision:2,requestKey:'inspect',reason:'重新核对现场'})
  expect(f.db.readTx(d=>validateMemoryRefs(d,[newer]))[0]?.reviewState).toBe('active')
  expect(f.db.readTx(d=>readRunMemories(d,'run'))[0]?.content).toBeNull()
 })
 it('uses the real M7 partsReplaced action to stale active memory and attached skill, excluding both from next assembly',async()=>{
  const f=fixture();let now=10000
  const m=await f.remember({scopeKind:'cluster',scopeValue:'cluster1',objectRefs:['compute-a']})
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('counter','compute-a','outband_redfish',2,2,?)").run(JSON.stringify({address:'192.0.2.72'}))
   d.exec("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state) VALUES('s',1,'cluster1','rsi_proposal','src','setup','body','active')")
   attachSkillDependencies(d,{skillId:'s',version:1,objectRefs:['cluster1'],parsers:[]})
   freezeRunMemories(d,'run',[m],now)
  })
  const incident=new Incidents(f.db,{run:async()=>{throw Error('replacement fixture must not call NHC')},verify:()=>{throw Error('replacement fixture must not read NHC')}},()=>++now)
  const owner=(r:IncidentDetail,k:string)=>({incidentId:r.incidentId,requestKey:k,expectedGeneration:1,expectedRevision:r.revision})
  const created=incident.create({targetRef:'compute-a',requestKey:'incident',expectedGeneration:1})
  const observed=incident.advance({...owner(created,'observe'),stepNo:2,note:'现场核实',observationIds:['address']})
  const hypothesis=incident.addHypothesis({...owner(observed,'hypothesis'),summary:'疑似端点与物理拓扑异常',supportingObservationIds:['address'],counterObservationIds:['counter']},'model')
  const active=incident.advance({...owner(hypothesis,'maintain'),stepNo:3,note:'人工决定进入维护',confirmedHypothesisId:hypothesis.hypotheses[0]!.hypothesisId})
  const state=incident.recordReplacement({...owner(active,'replace-real'),note:'现场记录更换部件'})
  expect(state).toMatchObject({partsReplaced:true,status:'maintenance'})
  f.db.readTx(d=>{
   expect(matchedMemories(d,{cluster:'cluster1',objectRefs:['cluster1','compute-a']})).toEqual([])
   expect(readRunMemories(d,'run')[0]).toMatchObject({content:null,invalidationReason:'hardware_changed'})
   expect(d.prepare("SELECT review_state,stale_reason FROM skill_bundles WHERE skill_id='s'").get()).toMatchObject({review_state:'stale',stale_reason:'hardware_changed'})
  })
 })
 it('scopes parser drift to the published predecessor benchmark/version; unrelated and identical publish leaves current',async()=>{
  const f=fixture(),ref=await f.remember({scopeKind:'task_type',scopeValue:'benchmark',parsers:[{benchmark:'hpl',parserVersion:'hpl-v1'}]})
  const other=await f.remember({scopeKind:'task_type',scopeValue:'benchmark',parsers:[{benchmark:'stream',parserVersion:'hpl-v1'}]})
  const profile=(name:string,n:number,benchmark:string,parserVersion:string)=>f.db.writeTx(d=>{
   d.prepare("INSERT INTO benchmark_profiles(profile_id,version,name,spec_json,parser_version,published_at) VALUES(?,?,?,?,?,?)")
    .run(name,n,name,JSON.stringify({steps:[{id:'1',args:{benchmark},parserVersion}]}),parserVersion,11000+n)
  })
  f.db.writeTx(d=>{
   d.exec("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state) VALUES('s',1,'benchmark','rsi_proposal','src','setup','body','active')")
   attachSkillDependencies(d,{skillId:'s',version:1,objectRefs:[],parsers:[{benchmark:'hpl',parserVersion:'hpl-v1'}]})
  })
  profile('a',1,'hpl','hpl-v1');profile('a',2,'hpl','hpl-v1');profile('b',1,'hpl','hpl-v2')
  expect(f.get(ref.memoryId)?.reviewState).toBe('active')
  profile('a',3,'hpl','hpl-v2')
  expect(f.get(ref.memoryId)).toMatchObject({reviewState:'stale',staleReason:'parser_version_changed'})
  expect(f.get(other.memoryId)?.reviewState).toBe('active')
  expect(f.db.readTx(d=>d.prepare("SELECT stale_reason FROM skill_bundles WHERE skill_id='s'").get()?.stale_reason)).toBe('parser_version_changed')
 })
 it('does not let pre-v6 malformed-but-valid profile entries break a new publication or fabricate parser drift',async()=>{
  const f=fixture(),memory=await f.remember({scopeKind:'task_type',scopeValue:'benchmark',parsers:[{benchmark:'hpl',parserVersion:'original'}]})
  f.db.writeTx(d=>{
   const p=d.prepare("INSERT INTO benchmark_profiles(profile_id,version,name,spec_json,parser_version,published_at) VALUES('profile',?,'profile',?,?,?)")
   p.run(1,JSON.stringify({steps:['malformed legacy step',null]}),'old',10)
   p.run(2,JSON.stringify({steps:[{id:'hpl',args:{benchmark:'hpl'},parserVersion:'new'}]}),'new',20)
  })
  expect(f.get(memory.memoryId)?.reviewState).toBe('active')
 })

})
