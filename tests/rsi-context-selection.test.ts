import {publicToolName} from '../packages/plugin-ops-store/src/index.ts'
import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {contextSelectionPlan,pairedContextReceipts,selectContext,type ContextInput,type ContextReadTx} from '../packages/plugin-rsi-eval/src/context-selection.ts'

const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex')
const sid='cluskit-session', tid='task-origin'
const taskContract=JSON.stringify({requirements:'比较原值',acceptance_criteria:'要有原件',scope_label:'POD',materials:[],object_refs:['node-a']})
const model='registered-model-a'
function asset(t:ContextReadTx,ref:string,kind:string){
 t.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,health_sampled_at,created_at,updated_at) VALUES(?,?,?,?,'debugging','healthy',42,0,0)").run(ref,kind,ref,'phys:'+ref)
}
function memory(t:ContextReadTx,id:string,kind:string,value:string,status:string,ref?:string){
 t.prepare("INSERT INTO memories(memory_id,scope_kind,scope_value,title,content,review_state,source_conversation_id,source_message_seq,created_at,updated_at) VALUES(?,?,?,?,?,?,'source-task',4,0,0)")
 .run(id,kind,value,id,'记忆:'+id,status)
 t.prepare("INSERT INTO memory_source_anchors(memory_id,source_message_id,source_sha256,source_role,created_at) VALUES(?,?,?,'user',0)").run(id,'src-'+id,hash('memory:'+id))
 if(ref)t.prepare("INSERT INTO memory_entity_links(memory_id,object_ref,entity_kind) VALUES(?,?,'asset')").run(id,ref)
}
function skill(t:ContextReadTx,id:string,active:string,session?:string,rev=1){
 const instructions='技术参考:'+id
 t.prepare("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,approved_at) VALUES(?,1,'global','skill_bundle',?,?,?, ?,1)")
 .run(id,hash('bundle'),instructions,hash(instructions),active)
 if(session)t.prepare('INSERT INTO rsi_session_skills(session_id,skill_id,version,skill_revision,bound_at) VALUES(?,?,1,?,1)').run(session,id,rev)
}
function receipts(t:ContextReadTx){
 const definition=hash('schema')
 t.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('peer','untrusted text peer','stdio','{}','healthy',0,0)").run()
 t.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,
  authorized_mode,authorized_at_revision,authorization_epoch,authorized_digest) VALUES('peer','metrics','{}',1,0,?,1,'read_only',1,4,?)`).run(definition,definition)
 const add=t.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at,truncated,outcome_unknown) VALUES(?,'peer',1,'metrics',?,?,?, ?,1,2,?,?)")
 add.run('ok',sid,'{"node":"node-a","secret":"[REDACTED]","access_token":"do-not-show"}','{"count":20,"authorization":"Bearer not-present"}','ok',0,0)
 add.run('wrong','other','{}','CROSS SESSION RECEIPT','ok',0,0)
 add.run('timeout',sid,'{}','INDETERMINATE RECEIPT','timeout',0,1)
 add.run('oversized',sid,'{}','x'.repeat(17*1024),'ok',0,0)
 add.run('unpaired',sid,'{}','OTHER TURN RECEIPT','ok',0,0)
}
describe('M8 authorized context selection, no privilege promotion',()=>{
 let dir:string,db:OpsDatabase,root:string
 const req=(options:Partial<ContextInput>={}):ContextInput=>({sessionId:sid,taskId:tid,...options})
 const select=(options:Partial<ContextInput>={})=>selectContext(db,req(options),root)
 beforeEach(()=>{
  dir=realpathSync(mkdtempSync(join(tmpdir(),'rsi-context-')));root=join(dir,'materials');mkdirSync(root,{mode:0o700});db=new OpsDatabase(join(dir,'ops.db'),true)
  db.writeTx(t=>{
   t.prepare('INSERT INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,?)').run(sid)
   const insert=t.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,acceptance_criteria,status,status_reason,created_at,updated_at) VALUES(?,?,'benchmark',?,'比较原值','要有原件','active','queued',0,0)")
   insert.run(tid,sid,'PERSONAL TASK');insert.run('task-other','other','OTHER SESSION TASK')
   t.prepare('INSERT INTO task_revisions VALUES(?,1,1,?,?,0)').run(tid,hash(taskContract),taskContract)
   for(const [id,kind] of [['cluster-a','cluster'],['pod-a','pod'],['node-a','node'],['node-b','node'],['cluster-isolated','cluster'],['node-irrelevant','node'],['third-hop','node']] as const)asset(t,id,kind)
   const edge=t.prepare('INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,?,?,?,?,0)')
   edge.run('01','membership','physical_parent','cluster-a','pod-a');edge.run('02','membership','physical_parent','pod-a','node-a');edge.run('03','membership','physical_parent','pod-a','node-b')
   edge.run('04','dependency','connected_to','node-b','third-hop');edge.run('99','membership','physical_parent','cluster-isolated','node-irrelevant')
   t.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('sample-a','node-a','inband_ssh',60,61,'degraded',?)")
   .run(JSON.stringify({address:'192.0.2.80',token:'UNNEEDED SECRET',details:{model}}))
   t.prepare("INSERT INTO incidents(incident_id,task_id,target_ref,status,created_at,updated_at) VALUES('inc-room',?,'node-a','open',20,21)").run(tid)
   t.prepare("INSERT INTO physical_holds(hold_id,object_ref,physical_key,holder_kind,holder_ref,generation,acquired_at) VALUES('hold-a','node-a','phys:node-a','maintenance','fixture',1,4)").run()
  })
 })
 afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 it('does not read from ordinary conversations and refuses task/session spoof, pause, and quarantine',async()=>{
  expect(await select({sessionId:'other',taskId:'task-other',objectRefs:['node-a']})).toBeNull()
  await expect(select({taskId:'task-other'})).rejects.toThrow('context_task_not_owned_by_session')
  db.writeTx(t=>t.prepare("UPDATE tasks SET control_intent='pause' WHERE id=?").run(tid))
  await expect(select()).rejects.toThrow('context_task_not_running')
  db.writeTx(t=>t.exec("UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1"))
  await expect(select()).rejects.toThrow('recovery_quarantine')
 })
 it('projects the real mandate and exact two-hop scoped assets, holds and incidents without copying raw health evidence',async()=>{
  const s=(await select())!,body=s.blocks.map(x=>x.text).join('\n')
  expect(s.references.objects.map(o=>o.objectRef)).toEqual(['cluster-a','node-a','node-b','pod-a'])
  for(const x of ['PERSONAL TASK','node-a','inc-room','最近现场观测','降级','调试中','在用占用'])expect(body).toContain(x)
  for(const x of ['OTHER SESSION','inc-closed','third-hop','192.0.2.80','UNNEEDED SECRET','node-irrelevant'])expect(body).not.toContain(x)
  expect(s.objectSubgraphDigest).toMatch(/^[0-9a-f]{64}$/)
  expect(s.sourcesDigest).toBe(db.readTx(t=>contextSelectionPlan(t,req())!).sourcesDigest)
  db.writeTx(t=>t.exec("UPDATE ops_assets SET revision=revision+1 WHERE object_ref='node-a'"))
  expect((await select())!.objectSubgraphDigest).not.toBe(s.objectSubgraphDigest)
 })
 it('only approved in-scope memories and explicit active skill-version grants enter the context',async()=>{
  db.writeTx(t=>{
   memory(t,'global-pref','global_preference','global','active')
   memory(t,'task-type','task_type','benchmark','active')
   memory(t,'local-cluster','cluster','cluster-a','active','node-a')
   memory(t,'known-hardware','hardware_profile',model,'active','node-a')
   memory(t,'alien-cluster','cluster','cluster-isolated','active','node-irrelevant')
   memory(t,'alien-hardware','hardware_profile',model,'active','node-irrelevant')
   for(const s of ['stale','draft','revoked'])memory(t,'mem-'+s,'global_preference','global',s)
   skill(t,'enabled','active',sid);skill(t,'never-enabled','active');skill(t,'other-session','active','other')
   skill(t,'stale','stale',sid);skill(t,'wrong-revision','active',sid,70)
  })
  const s=(await select())!
  expect(s.references.memories.map(x=>x.memoryId).sort()).toEqual(['global-pref','known-hardware','local-cluster','task-type'])
  expect(s.references.skills.map(x=>x.skillId)).toEqual(['enabled'])
  db.writeTx(t=>t.exec("UPDATE skill_bundles SET review_state='stale',revision=revision+1 WHERE skill_id='enabled'"))
  expect((await select())!.references.skills).toEqual([])
  expect((await select())!.sourcesDigest).not.toBe(s.sourcesDigest)
 })
 it('uses only explicitly authorized, hashed, safe UTF-8 snapshots with max 4×32 KiB',async()=>{
  const mat=(id:string,pathname:string,body:string,session=sid)=>{
   writeFileSync(join(root,pathname),body,{mode:0o600})
   db.writeTx(t=>t.prepare("INSERT INTO materials(material_id,session_id,rel_path,mime_type,size_bytes,sha256,created_at) VALUES(?,?,?,'text/plain',?,?,0)")
   .run(id,session,'materials/'+pathname,Buffer.byteLength(body),hash(body)))
  }
  mat('else','else.txt','PRIVATE OTHER SESSION','other');mat('big','big.txt','x'.repeat(32*1024+1))
  for(let i=1;i<=5;i++)mat('m'+i,'m'+i+'.txt','设备'+i+'\npassword=do-not-show')
  const s=(await select({materialIds:['else','big','m1','m2','m3','m4','m5']}))!
  expect(s.references.materials.map(m=>m.materialId)).toEqual(['m1','m2','m3','m4'])
  expect(s.truncated).toBe(true)
  const body=s.blocks.find(x=>x.kind==='附带资料')!.text
  expect(body).toContain('设备4');expect(body).toContain('已隐藏凭据')
  for(const x of ['do-not-show','设备5','PRIVATE OTHER'])expect(body).not.toContain(x)
  writeFileSync(join(root,'m1.txt'),'changed after selection');await expect(select({materialIds:['m1']})).rejects.toThrow()
  rmSync(join(root,'m1.txt'));symlinkSync(join(root,'m2.txt'),join(root,'m1.txt'))
  await expect(select({materialIds:['m1']})).rejects.toThrow()
 })
 it('emits only scoped paired, scrubbed MCP receipts under an aggregate 16 KiB budget and revocation changes the pin',async()=>{
  db.writeTx(receipts)
  const pairFor=(receiptId:string)=>({receiptId,publicToolName:db.readTx(tx=>publicToolName(tx,'peer','metrics')),
    callSeq:5,resultSeq:6,messageId:'out',connectionRevision:1,authorizationEpoch:4,definitionDigest:hash('schema')})
  const input={receiptPairs:['wrong','timeout','oversized','ok'].map(pairFor)}
  const s=(await select(input))!
  expect(s.references.receipts.map(o=>o.callId)).toEqual(['ok'])
  const body=s.blocks.find(x=>x.kind==='工具调用回执')!.text
  expect(body).toContain('count')
  for(const forbidden of ['CROSS SESSION','INDETERMINATE','do-not-show','not-present','OTHER TURN'])expect(body).not.toContain(forbidden)
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(16*1024)
  db.writeTx(t=>t.exec("UPDATE mcp_connection_tools SET authorized=0,authorization_epoch=authorization_epoch+1 WHERE connection_id='peer'"))
  const after=(await select(input))!
  expect(after.references.receipts).toEqual([]);expect(after.sourcesDigest).not.toBe(s.sourcesDigest)
  db.writeTx(t=>t.exec("UPDATE mcp_connection_tools SET authorized=1,authorization_epoch=authorization_epoch+1 WHERE connection_id='peer'"))
  const pair=pairFor('ok')
  expect((await select({receiptPairs:[pair]}))!.references.receipts).toEqual([])
  expect((await select({receiptPairs:[{...pair,authorizationEpoch:6}]}))!.references.receipts.map(r=>r.callId)).toEqual(['ok'])
 })
})

it('resolves actual native tool/call→tool/result pairs, not tool text, mismatched turn/sequence, or fork history',()=>{
 const rid='0abef319-409e-459e-a2ca-bd70628ad5f0'
 const toolName='mcp__123456abcdef__probe'
 const before={type:'tool/call',seq:52,data:{turn:8,step:1,callId:'native-call',name:toolName,arguments:'{}'}}
 const result={type:'tool/result',seq:54,surfaceOp:'append',sourceEventSeqs:[52],data:{turn:8,step:1,
  message:{id:'surface-result',role:'tool',toolCallId:'native-call',source:{kind:'tool',callId:'native-call'},content:[{type:'text',text:JSON.stringify({callId:rid})}]},
  meta:{kind:'cluskit-mcp-receipt',callId:rid,connectionRevision:1,authorizationEpoch:4,definitionDigest:hash('schema')}}}
 const v=new Set(['surface-result'])
 expect(pairedContextReceipts([before,result],8,2,50,v)).toEqual([{receiptId:rid,publicToolName:toolName,callSeq:52,resultSeq:54,messageId:'surface-result',connectionRevision:1,authorizationEpoch:4,definitionDigest:hash('schema')}])
 for(const rows of [[result],[before,{...result,data:{...result.data,meta:undefined}}], [before,{...result,sourceEventSeqs:[53]}],
  [before,{...result,data:{...result.data,turn:9}}],[{...before,data:{...before.data,name:'other_tool'}},result],[before,result,{...result,seq:55}]])
  expect(pairedContextReceipts(rows,8,2,50,v)).toEqual([])
 expect(pairedContextReceipts([before,result],8,2,53,v)).toEqual([])
 expect(pairedContextReceipts([before,result],8,2,50,new Set())).toEqual([])
})
