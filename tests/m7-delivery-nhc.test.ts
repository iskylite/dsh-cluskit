import {afterEach,describe,expect,it} from 'vitest'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,readFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import {NhcService,verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {PodDelivery,markPodAcceptanceStale} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {DeliveryService} from '../packages/plugin-cluskit-ops/src/delivery.ts'
import {coverageReport} from '../packages/plugin-cluskit-ops/src/coverage.ts'

const next:Array<()=>void|Promise<void>>=[];afterEach(async()=>{for(const f of next.splice(0).reverse())await f()})
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'m7-nhc-'));next.push(()=>rmSync(dir,{recursive:true,force:true}))
 const ctx=openStore(dir,()=>{}),db=ctx.db;next.push(()=>ctx.close())
 const gw=new Gateway(db,dir);next.push(()=>gw.close());gw.bindAssistant('ops')
 const reviewer=installFixtureReadReviewer(db,gw);next.push(reviewer.close)
 const bin=join(dir,'clusconf'),wire=join(dir,'wire'),mode=join(dir,'mode')
 writeFileSync(bin,`#!${process.execPath}
const fs=require('node:fs'),{createInterface}=require('node:readline'),path=require('node:path')
if(process.argv[2]!=='mcp')process.exit(1)
const root=path.dirname(__filename),mode=()=>fs.readFileSync(path.join(root,'mode'),'utf8')
const annotations=()=>({readOnlyHint:mode()!=='missinghint',destructiveHint:mode()==='destructive'})
const tool=()=>({name:mode().startsWith('third-')?'health_nodes':'nhc',description:mode()==='drift'?'changed':'Read-only NHC',annotations:annotations(),inputSchema:{type:'object',additionalProperties:false,required:mode().startsWith('third-')?['hosts']:['nodes','protocol','sync'],properties:mode().startsWith('third-')?{hosts:{type:'array',items:{type:'string'}}}:{nodes:{type:'string'},protocol:{type:'string',enum:['ssh']},sync:{type:'boolean'}}}})
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);if(id===undefined)return
 const out=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')
 if(method==='server/discover')return out({resultType:'complete',supportedVersions:['2026-07-28'],ttlMs:0,cacheScope:'private',capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'m7-clusconf',version:'1'}}})
 if(method==='tools/list')return out({resultType:'complete',ttlMs:0,cacheScope:'private',tools:[tool()]})
 if(method!=='tools/call'||params.name!==tool().name)return out({resultType:'complete',isError:true,content:[]})
 fs.appendFileSync(path.join(root,'wire'),JSON.stringify(params.arguments)+'\\n')
 const m=mode(),nodes=params.arguments.hosts??params.arguments.nodes.split(','),bad=m==='unhealthy'
 if(m==='loss')return process.exit(0)
 if(m==='third-untyped')return out({resultType:'complete',content:[],structuredContent:{healthy:true,nodes}})
 const rows=nodes.map((node,i)=>({node,state:bad&&i===0?'failed':'succeeded',code:bad&&i===0?1:0,data:{health:bad&&i===0?'unhealthy':'healthy',source:'nhc',protocol:'ssh',exit_code:0,truncated:m==='truncated'}}))
 if(m==='missing')rows.pop()
 if(m==='duplicate')rows.push(rows[0])
 if(m==='unrelated')rows[0].node='192.0.2.99'
 out({resultType:'complete',isError:bad||m==='error-with-positive',content:[{type:'text',text:'NHC fixture'}],
  structuredContent:{task_id:'nhc-1',state:bad?'FAILED':'COMPLETE',mode:'sync',terminal:m!=='nonterminal',total:nodes.length,failed:bad?1:0,canceled:0,succeeded:nodes.length-(bad?1:0),command_results:rows}})
})`,{mode:0o700})
 writeFileSync(mode,'normal')
 mkdirSync(join(dir,'working'))
 let now=100_000
 db.writeTx(d=>{
  for(const [id,kind] of [['pod','pod'],['n1','node'],['n2','node']])d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'debugging',?,?)").run(id!,kind!,id!,'physical:'+id,now,now)
  for(const [x,i] of [['n1',1],['n2',2]] as const){
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,'membership','physical_parent','pod',?,?)").run('r'+i,x,now)
   d.prepare("INSERT INTO discovery_identity_aliases VALUES(?,?,'serial',?,0,?)").run('a'+i,x,'SERIAL-'+i,now)
   d.prepare("INSERT INTO discovery_observations VALUES(?,?,'inband_ssh',?,?,'healthy',?)").run('o'+i,x,now,now,JSON.stringify({address:'192.0.2.'+i,serial:'SERIAL-'+i}))
  }
 })
 const nhc=new NhcService(db,gw,()=>now)
 const config={transport:'stdio',command:bin,args:['mcp'],env:[]}
 const {connectionId,revision}=gw.save({name:'fixture',config,previewDigest:gw.preview(config).digest})
 const conn={connectionId,revision}
 return {db,gw,nhc,conn,reviewer,clock:(n:number)=>{now+=n},options:(m:string)=>writeFileSync(mode,m),
  wire:()=>existsSync(wire)?readFileSync(wire,'utf8').trim().split('\n').map(s=>JSON.parse(s)):[]}
}
async function bind(f:ReturnType<typeof fixture>,review=true){
 await f.gw.syncTools(f.conn)
 const tool=f.gw.list()[0]!.tools.find(t=>t.toolName==='nhc')!
 if(review)f.reviewer.review({...f.conn,toolName:'nhc',digest:tool.digest},'ops')
 return f.nhc.bindSource({...f.conn,digest:tool.digest,requestKey:'allow-nhc',expectedGeneration:1})
}
describe('M7 independent native NHC authority',()=>{
 it('requires the exact published native read; stale first-source previews never replace another source or authorize a tool',async()=>{
  const f=fixture();await f.gw.syncTools(f.conn)
  const t=f.gw.list()[0]!.tools.find(t=>t.toolName==='nhc')!
  const review={...f.conn,digest:t.digest},tool={...review,toolName:'nhc'}
  expect(()=>f.nhc.previewSource(review)).toThrow()
  expect(f.nhc.source()).toBeNull()
  f.reviewer.review(tool,'ops')
  const preview=()=>{const p=f.nhc.previewSource(review);if(!p.initial)throw Error('busy');return p}
  const first=preview(),bind={...review,requestKey:'first-source',expectedGeneration:first.expectedGeneration,previewDigest:first.previewDigest}
  expect(()=>f.nhc.bindSource({...bind,revision:2})).toThrow()
  expect(()=>f.nhc.bindSource({...bind,digest:'0'.repeat(64)})).toThrow()
  expect(()=>f.nhc.bindSource({...bind,expectedGeneration:2})).toThrow('stale_recovery_generation')
  expect(()=>f.nhc.bindSource({...bind,selection:{connectionId:review.connectionId,toolName:'nhc',toolDigest:t.digest,argsTemplate:{},resultMapping:'model'}})).toThrow('invalid_nhc_binding')
  f.gw.reviewToolSemantics({...tool,sessionId:'ops',expectedBindingRevision:1,requestKey:'changed-semantic-review',bindingId:first.binding.bindingId,expectedRevision:1,effect:'read',action:'reviewed.nhc.changed'})
  expect(()=>f.nhc.bindSource(bind)).toThrow('nhc_binding_changed')
  expect(f.nhc.source()).toBeNull()
  const fresh={...bind,previewDigest:preview().previewDigest}
  const receipt=f.nhc.bindSource(fresh)
  expect(f.nhc.bindSource(fresh)).toEqual(receipt)
  expect(()=>f.nhc.bindSource({...fresh,requestKey:'racing-tab'})).toThrow('nhc_binding_changed')
  expect(f.nhc.previewSource(review)).toMatchObject({initial:false,source:{revision:1,toolDigest:t.digest}})
  expect(f.gw.tools('ordinary')).toEqual([])
  f.nhc.unbindSource({requestKey:'revoke-first-source',expectedGeneration:1,sourceRevision:1})
  expect(f.nhc.previewSource(review)).toEqual({initial:false,source:null})
  expect(()=>f.nhc.bindSource({...fresh,requestKey:'replayed-tab'})).toThrow('nhc_binding_changed')
  expect(f.nhc.source()).toBeNull();expect(f.wire()).toEqual([])
  expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM nhc_checks').get()!.n)).toBe(0)
 })
 it('keeps the reserved tool out of all assistant scopes and queries only exact trusted node literals',async()=>{
  const f=fixture();await bind(f);f.gw.bindAssistant('ops')
  expect(f.gw.tools('ordinary')).toEqual([])
  const q={targetRef:'pod',requestKey:'health-1',expectedGeneration:1},r=await f.nhc.run(q)
  expect(r.health).toBe('healthy')
  expect(f.wire()).toEqual([{nodes:'192.0.2.1,192.0.2.2',protocol:'ssh',sync:true}])
  expect(await f.nhc.run(q)).toEqual(r);expect(f.wire()).toHaveLength(1)
  expect(f.db.readTx(d=>verifyNhcEvidence(d,{evidenceId:r.evidenceId,targetRef:'pod',requestKey:q.requestKey,notBefore:100_000,now:100_000}))).toEqual(r)
  f.nhc.unbindSource({requestKey:'revoke-nhc',expectedGeneration:1,sourceRevision:1})
  expect(()=>f.db.readTx(d=>verifyNhcEvidence(d,{evidenceId:r.evidenceId,targetRef:'pod',notBefore:100_000,now:100_001}))).toThrow()
 })
 it.each(['third-normal','third-untyped'])('uses a selected named NHC and actual scoped arguments: %s',async mode=>{
  const f=fixture();f.options(mode)
  const synced=await f.gw.syncTools(f.conn),t=synced.tools!.find(t=>t.toolName==='health_nodes')!
  f.reviewer.review({...f.conn,toolName:t.toolName,digest:t.digest},'ops')
  const selection={connectionId:f.conn.connectionId,toolName:t.toolName,toolDigest:t.digest,argsTemplate:{hosts:{$cluskit:'targets'}},resultMapping:'model' as const}
  f.nhc.bindSource({...f.conn,digest:t.digest,selection,requestKey:'bind-named',expectedGeneration:1})
  expect(f.wire()).toEqual([])
  const out=await f.nhc.run({targetRef:'pod',requestKey:'run-named'})
  expect(out.health).toBe(mode==='third-normal'?'healthy':'unknown')
  expect(f.wire()).toEqual([{hosts:['192.0.2.1','192.0.2.2']}])
  expect(f.db.readTx(d=>d.prepare('SELECT tool_name FROM mcp_connection_calls WHERE call_id=?').get(out.evidenceCallId))).toEqual({tool_name:'health_nodes'})
 })
 it.each(['unhealthy','missing','duplicate','nonterminal','unrelated','truncated','loss','error-with-positive'])('never reports health from incomplete native evidence: %s',async mode=>{
  const f=fixture();f.options(mode);await bind(f)
  expect((await f.nhc.run({targetRef:'pod',requestKey:'negative'})).health).toBe(mode==='unhealthy'?'unhealthy':'unknown')
  expect(f.wire()).toHaveLength(1)
 })
 it.each(['missinghint','destructive'])('cannot bind native tool without exact read-only proof: %s',async mode=>{
  const f=fixture();f.options(mode);await expect(bind(f,false)).rejects.toThrow('mcp_semantics_review_required');expect(f.wire()).toEqual([])
 })
 it('marks existing scope uncovered for switches instead of probing a subset or promoting full-POD health',async()=>{
  const f=fixture();await bind(f)
  f.db.writeTx(d=>d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('switch','switch','Switch','physical:switch','debugging',1,1);
    INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('r-switch','membership','physical_parent','pod','switch',1)`))
  const r=await f.nhc.run({targetRef:'pod',requestKey:'switch-check'})
  expect(r.health).toBe('unknown');expect(f.wire()).toEqual([])
  expect(f.db.readTx(d=>JSON.parse(String(d.prepare('SELECT details_json FROM nhc_evidences').get()!.details_json)).uncovered)).toEqual(['switch'])
 })
 it('schema drift, stale observations and unbound endpoint cannot create fresh healthy evidence',async()=>{
  const f=fixture();await bind(f);f.options('drift')
  expect((await f.nhc.run({targetRef:'pod',requestKey:'changed-provider'})).health).toBe('unknown');expect(f.wire()).toEqual([])
  const a=fixture();await bind(a);a.clock(86400_001)
  await expect(a.nhc.run({targetRef:'pod',requestKey:'old-proofs'})).rejects.toThrow('identity')
  expect(a.wire()).toEqual([])
 })
})
function benchmark(f:ReturnType<typeof fixture>,subset=false,deviceIds:string[]=[]){
 const members=subset?['n1']:['n1','n2'],args='a'.repeat(64),sample=subset?'node':'group',target=subset?'n1':'pod'
 const fixtureBytes=Buffer.from('verified sample fixture')
 const sha=createHash('sha256').update(fixtureBytes).digest('hex')
 const scope={scopeKind:sample,benchmark:'hpl',parserVersion:'native.v1',memberRefs:members,memberKeys:members.map(n=>'physical:'+n),argumentDigest:args,sampleScale:members.length,deviceIds}
 const rule={...scope,acceptanceEvidenceTtlMs:60000,metrics:{rmax:{unit:'TFLOPS',min:1}}}
 f.db.writeTx(d=>{
  d.exec(`INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('test','test','benchmark','test','active','queued',2,2);
    INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','test','pod','hpl',1,2,2);
    INSERT INTO benchmark_run_bindings VALUES('run',1,NULL,'run-proof','{}',2);
    INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
      VALUES('op','benchmark_run','test','step',1,'bench','rkey','${args}','remote','completed',2,2);
    INSERT INTO ops_operation_bindings VALUES('op','fixture-catalog','fixture-admission','{}');
    INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id)
      VALUES('step','run','HPL','{}','native.v1','completed','op');`)
  d.prepare("INSERT INTO benchmark_plan_cells VALUES('cell','run','step','HPL',?,?,1,?,1)").run(sample,target,JSON.stringify(rule))
  d.prepare("INSERT INTO benchmark_coverage_baselines VALUES('test','HPL',?,?,2)").run(target,JSON.stringify(rule))
  d.prepare("INSERT INTO benchmark_results VALUES('result','step','op',?,'{\"rmax\":{\"value\":1.1,\"unit\":\"TFLOPS\"}}','cluskit://tasks/remote/log','native.v1','current',99999)").run(target)
  d.prepare("INSERT INTO benchmark_result_sources(result_id,provider_id,request_key,provider_revision,remote_job_id,native_result_id,remote_fingerprint,original_sha256,original_bytes,rule_binding_json,observed_at) VALUES('result','bench','rkey','fixture-catalog','remote','point','remote-unique',?,?,?,99999)")
   .run(sha,fixtureBytes,JSON.stringify({...scope,actualConfig:{},measured:true,executionStart:99996}))
 })
}
const draft={podRef:'pod',taskId:'test',revision:0,requestKey:'accept-pod',expectedGeneration:1}
const activation={...draft,revision:1,requestKey:'activate-pod'}
const states=(f:ReturnType<typeof fixture>)=>f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets ORDER BY object_ref').all().map(x=>x.lifecycle_state))
describe('M7 separate POD acceptance and activation',()=>{
 it.each(['scoped','legacy','device','pod','switch'])('applies invalidation to the measured scope in both denominators (%s)',kind=>{
  const f=fixture()
  if(kind==='device'||kind==='switch')f.db.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('part',?,'part','physical:part','debugging',1,1)")
    .run(kind==='device'?'accelerator':'switch')
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('part-edge','membership',?,?,'part',1)")
    .run(kind==='device'?'physical_component':'physical_parent',kind==='device'?'n2':'pod')
  })
  benchmark(f,false,kind==='device'?['physical:part']:[])
  const now=100000,service=new DeliveryService(f.db,()=>now)
  const request={targetRef:'pod',scopeKind:'pod' as const,taskId:'test',revision:0,expectedGeneration:1}
  // Separate measured cells: n1 started before the n2 change; the group
  // covering both members ran afterwards. Both originals must be retained.
  f.db.writeTx(d=>{
   const args='b'.repeat(64),bytes=Buffer.from('independent n1 sample')
   const scope={scopeKind:'node',benchmark:'hpl',parserVersion:'native.v1',memberRefs:['n1'],memberKeys:['physical:n1'],argumentDigest:args,sampleScale:1,deviceIds:[]}
   const rule=JSON.stringify({...scope,acceptanceEvidenceTtlMs:60000,metrics:{rmax:{unit:'TFLOPS',min:1}}})
   d.exec(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
     VALUES('n1-op','benchmark_run','test','n1-step',1,'bench','n1-key','${args}','n1-job','completed',99980,99998);
     INSERT INTO ops_operation_bindings VALUES('n1-op','fixture-catalog','fixture-admission','{}');
     INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id)
     VALUES('n1-step','run','solo','{}','native.v1','completed','n1-op');
     INSERT INTO benchmark_results VALUES('solo-result','n1-step','n1-op','n1','{"rmax":{"value":1.2,"unit":"TFLOPS"}}','cluskit://tasks/n1-job/log','native.v1','current',99998)`)
   d.prepare("INSERT INTO benchmark_plan_cells VALUES('solo-cell','run','n1-step','solo','node','n1',1,?,1)").run(rule)
   d.prepare("INSERT INTO benchmark_coverage_baselines VALUES('test','solo','n1',?,2)").run(rule)
   d.prepare("INSERT INTO benchmark_result_sources VALUES('solo-result','bench','n1-key','fixture-catalog','n1-job','n1-point','n1-unique',?,?,?,99998)")
    .run(createHash('sha256').update(bytes).digest('hex'),bytes,JSON.stringify({...scope,actualConfig:{},measured:true,executionStart:99980}))
  })
  const before=service.preview(request)
  expect(before.ready).toBe(true)
  const changed=kind==='device'||kind==='switch'?'part':kind==='pod'?'pod':'n2'
  f.db.writeTx(d=>markPodAcceptanceStale(d,changed,99995,kind==='device'?'hardware_changed':'configuration_changed'))
  expect(()=>service.accept({...request,requestKey:'old-preview',previewDigest:before.previewDigest})).toThrow('delivery_preview_stale')
  const coverage=()=>f.db.readTx(d=>coverageReport(d,{taskId:'test',targetRef:'pod',now}))
  const preview=service.preview(request)
  if(kind==='pod'||kind==='switch'){
   expect(preview.ready).toBe(false)
   expect(()=>new PodDelivery(f.db,f.nhc,()=>now).accept(draft)).toThrow(kind==='switch'?'delivery_measurement_invalidated':'delivery_coverage_required')
   return
  }
  // V2 dual denominator: the device-bound rule also counts its accelerator card.
  const extra=kind==='device'?1:0
  expect(coverage()).toMatchObject({ready:true,required:{passed:2+extra,total:2+extra,deviceTotal:extra,devicePassed:extra},planned:{passed:2+extra,total:2+extra,deviceTotal:extra,devicePassed:extra}})
  if(kind!=='legacy'){
   expect(preview.reasons).toEqual([])
   expect(service.accept({...request,requestKey:'new-preview',previewDigest:preview.previewDigest})).toMatchObject({stage:'accepted',serving:'unknown'})
  }else expect(new PodDelivery(f.db,f.nhc,()=>now).accept(draft)).toMatchObject({stage:'accepted'})
  // An event exactly at the group's start invalidates the group for
  // that physical card; an n1-only change before it invalidates just solo.
  f.db.writeTx(d=>kind==='device'?markPodAcceptanceStale(d,'part',99996,'hardware_changed'):markPodAcceptanceStale(d,'n1',99995,'configuration_changed'))
  const after=coverage()
  for(const layer of [after.required,after.planned]){
   expect(layer).toMatchObject({passed:1,total:2+extra})
   expect(layer.cells.find(c=>!c.passed)).toMatchObject({reason:'stale_evidence',historical_observation:{resultId:kind==='device'?'result':'solo-result'}})
  }
  expect(service.preview({...request,revision:2}).ready).toBe(false)
  expect(states(f)).not.toContain('in_service');expect(f.wire()).toEqual([])
 })
 it('refuses partial expanded baseline or still-held evidence and never invokes NHC on refusal',async()=>{
  const partial=fixture();benchmark(partial,true)
  expect(()=>new PodDelivery(partial.db,partial.nhc).accept(draft)).toThrow('delivery_coverage_required')
  expect(states(partial)).toEqual(['debugging','debugging','debugging']);expect(partial.wire()).toEqual([])
  const held=fixture();benchmark(held)
  held.db.writeTx(d=>d.exec("INSERT INTO physical_holds VALUES('conflict','physical:n2','n2','maintenance','other',1,99,NULL)"))
  expect(()=>new PodDelivery(held.db,held.nhc,()=>100000).accept(draft)).toThrow('hold_conflict')
  expect(held.wire()).toEqual([])
 })
 it('keeps an accepted delivery pending even after fresh healthy NHC when actual serving is unavailable',async()=>{
  const f=fixture();benchmark(f);await bind(f)
  const service=new PodDelivery(f.db,f.nhc,()=>100000),accepted=service.accept(draft)
  expect(accepted).toMatchObject({stage:'accepted',revision:1});expect(service.accept(draft)).toEqual(accepted)
  expect(states(f)).toEqual(['pending_delivery','pending_delivery','pending_delivery'])
  expect(f.wire()).toEqual([])
  await expect(service.activate(activation)).rejects.toThrow('delivery_serving_adapter_unavailable')
  expect(f.db.readTx(d=>d.prepare('SELECT health FROM nhc_evidences').all())).toEqual([{health:'healthy'}])
  expect(f.db.readTx(d=>d.prepare('SELECT stage,revision,activated_at,nhc_evidence_id FROM pod_deliveries').all()))
   .toEqual([{stage:'accepted',revision:1,activated_at:null,nhc_evidence_id:null}])
  expect(states(f)).toEqual(['pending_delivery','pending_delivery','pending_delivery'])
  expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM pod_delivery_actions WHERE kind='activate'").get()!.n)).toBe(0)
  await expect(service.activate(activation)).rejects.toThrow('delivery_serving_adapter_unavailable')
  expect(f.wire()).toHaveLength(1)
 })
 it('replays an immutable historical activation receipt without new NHC or serving authority',async()=>{
  const f=fixture();benchmark(f);await bind(f)
  const service=new PodDelivery(f.db,f.nhc,()=>100000),accepted=service.accept(draft)
  const nhc=await f.nhc.run({targetRef:'pod',requestKey:'historical-nhc',expectedGeneration:1})
  const historical={...accepted,stage:'activated' as const,revision:2,nhc}
  // Legacy projection fixture only: no current API is used to manufacture a
  // new activation. An immutable receipt must remain readable after upgrade.
  f.db.writeTx(d=>{
   d.prepare("UPDATE pod_deliveries SET stage='activated',activated_at=100000,nhc_evidence_id=?,revision=2 WHERE delivery_id=?")
    .run(nhc.evidenceId,accepted.deliveryId)
   d.exec("UPDATE ops_assets SET lifecycle_state='in_service'")
   const actionDigest=createHash('sha256').update(JSON.stringify(['activate',activation.podRef,activation.taskId,activation.revision,activation.expectedGeneration])).digest('hex')
   d.prepare('INSERT INTO pod_delivery_actions VALUES(?,?,?,?,?,?)').run(activation.requestKey,accepted.deliveryId,'activate',actionDigest,JSON.stringify(historical),100000)
  })
  expect(await service.activate(activation)).toEqual(historical)
  expect(await service.activate(activation)).toEqual(historical)
  expect(f.wire()).toHaveLength(1)
  await expect(service.activate({...activation,revision:2,requestKey:'new-after-historical'})).rejects.toThrow('delivery_requires_current_acceptance')
  await expect(service.activate({...activation,revision:2})).rejects.toThrow('delivery_request_key_conflict')
  expect(f.wire()).toHaveLength(1)
 })
 it.each(['member-insert','hardware-swap','config-change','expiry'])('downgrades accepted baseline on %s without starting NHC',async reason=>{
  const f=fixture();benchmark(f);await bind(f)
  let now=100000
  const service=new PodDelivery(f.db,f.nhc,()=>now);service.accept(draft)
  if(reason==='expiry')now+=60000
  if(reason==='hardware-swap')f.db.writeTx(d=>d.prepare("INSERT INTO asset_drift_events VALUES('drift','n1','hardware_changed','receipt',?,?)").run(now+1,now+1))
  if(reason==='config-change')f.db.writeTx(d=>d.exec("INSERT INTO pod_delivery_invalidations VALUES('changed','n2','configuration_changed',100001)"))
  if(reason==='member-insert')f.db.writeTx(d=>d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('new','node','new','physical:new','pending_delivery',1,1);
    INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('new-edge','membership','physical_parent','pod','new',1)`))
  expect(await service.activate(activation)).toMatchObject({stage:'review_required'})
  expect(states(f)).toContain('pending_delivery');expect(states(f)).not.toContain('in_service');expect(f.wire()).toEqual([])
 })
 it('rechecks scope after NHC returns and refuses a concurrent configuration change',async()=>{
  const f=fixture();benchmark(f);await bind(f)
  const service=new PodDelivery(f.db,{run:async q=>{
   const observed=await f.nhc.run(q)
   expect(observed.health).toBe('healthy')
   f.db.writeTx(d=>markPodAcceptanceStale(d,'n2',100002,'configuration_changed'))
   return observed
  }},()=>100000);service.accept(draft)
  await expect(service.activate(activation)).rejects.toThrow('delivery_acceptance_changed')
  expect(states(f)).not.toContain('in_service');expect(f.wire()).toHaveLength(1)
 })
 it('keeps accepted, not activated, on real negative NHC even when bench evidence was valid',async()=>{
  const f=fixture();benchmark(f);f.options('unhealthy');await bind(f)
  const service=new PodDelivery(f.db,f.nhc,()=>100000);service.accept(draft)
  await expect(service.activate(activation)).rejects.toThrow('healthy_nhc_evidence_required')
  expect(states(f)).toEqual(['pending_delivery','pending_delivery','pending_delivery']);expect(f.wire()).toHaveLength(1)
 })
})
