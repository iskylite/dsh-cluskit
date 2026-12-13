import {afterEach,it,expect} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {coverageReport,benchmarkComparable,type CoverageRule} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {BenchmarkEvidence,autoVerifiableEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {DeliveryService} from '../packages/plugin-cluskit-ops/src/delivery.ts'
import {nativeOriginals} from '../packages/plugin-cluskit-ops/src/coverage-originals.ts'

const now=1_795_900_000_000,at=now-20,revision='b'.repeat(64),params='d'.repeat(64),gen='01ab'.repeat(8),job='m7-native-job'
const open:{db:OpsDatabase;dir:string}[]=[]
afterEach(()=>{for(const {db,dir} of open.splice(0)){db.close();rmSync(dir,{recursive:true,force:true})}})
const hpl={N:1024,NB:256,P:1,Q:1,Time:0.12,Rmax:0.005961,Unit:'TFLOPS'}
const bytes=Buffer.from('WR00L2C2 1024 256 1 1 0.12 5.961e+00\n||Ax-b||_oo  = 1.0e-10 ...... PASSED\n')
const osu={Unit:'us',Size:16,Latency:2.4}
const osuBytes=Buffer.from('# OSU MPI Allreduce Latency Test v7.5\n# Size       Avg Latency(us)\n8               2.00\n16              2.40\n')
function setup(group=false,ruleExtras:Partial<CoverageRule>={},extraRequired=false,iterations=1,devices:unknown[]=[]){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'m7-cov-'))),db=new OpsDatabase(join(dir,'ops.db'),true);open.push({dir,db})
 const target=group?'p':'a',bench=group?'osu:allreduce':'hpl',parse=group?'cluskit-osu-v1':'cluskit-hpl-v1'
 const addresses=group?['192.0.2.7','192.0.2.9']:['192.0.2.7'],memberRefs=group?['a','b']:['a']
 const rule:CoverageRule={scopeKind:group?'group':'node',benchmark:bench,parserVersion:parse,metrics:group?{Latency:{unit:'us',max:3}}:{Rmax:{unit:'TFLOPS',min:0.005}},
  acceptanceEvidenceTtlMs:1_000,memberRefs,memberKeys:memberRefs.map(x=>'physical:'+x),argumentDigest:params,...ruleExtras}
 db.writeTx(d=>{
  d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t','s','benchmark','测试','active','queued',?,?)").run(now-200,now-200)
  for(const [id,kind] of [['p','pod'],['a','node'],['b','node']] as const)d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'debugging',0,0)").run(id,kind,id,'physical:'+id)
  for(const n of ['a','b'])d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,'membership','physical_parent','p',?,0)").run('edge-'+n,n)
  d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','t',?,'p',1,0,0)").run(target)
  d.prepare("INSERT INTO benchmark_run_bindings(run_id,generation,admitted_digest,binding_json,admitted_at) VALUES('run',1,'fixture','{}',0)").run()
  d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES('step','run','item',?,?,'queued')").run(JSON.stringify({args:{benchmark:bench,iterations}}),parse)
  d.prepare("INSERT INTO benchmark_plan_cells(cell_id,run_id,step_id,step_name,scope_kind,target_ref,mandatory,required_rule_json) VALUES('c','run','step','item',?,?,1,?)").run(rule.scopeKind,target,JSON.stringify(rule))
  d.prepare("INSERT INTO benchmark_coverage_baselines(task_id,step_name,target_ref,required_rule_json,frozen_at) VALUES('t','item',?,?,0)").run(target,JSON.stringify(rule))
  if(extraRequired)d.prepare("INSERT INTO benchmark_coverage_baselines(task_id,step_name,target_ref,required_rule_json,frozen_at) VALUES('t','removed',?,?,0)").run(target,JSON.stringify(rule))
  d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,remote_job_id,created_at,updated_at)
   VALUES('o','benchmark_run','t','step',1,'provider','key',?,'completed',?,?,?)`).run(params,job,now-100,now-90)
  d.prepare('INSERT INTO ops_operation_bindings(operation_id,provider_revision,input_digest,target_snapshot_json) VALUES(?,?,?,?)')
   .run('o',revision,params,JSON.stringify({targets:memberRefs.map((objectRef,i)=>({objectRef,physicalKey:'physical:'+objectRef,address:addresses[i],devices}))}))
  d.prepare("UPDATE benchmark_steps SET operation_id='o',status='completed' WHERE step_id='step'").run()
 })
 const task=join(dir,job);mkdirSync(task,{mode:0o700});mkdirSync(join(task,'.state'),{mode:0o700})
 const log=join(task,'measurement.log')
 const archive=(original:Buffer=group?osuBytes:bytes,vs:Record<string,unknown>={})=>{
  writeFileSync(log,original,{mode:0o600})
  writeFileSync(join(task,'.state','bench-result-rows.json'),JSON.stringify({version:1,task_id:job,generation:gen,last_sequence:1,delivered_through:1}),{mode:0o600})
  writeFileSync(join(task,'.state','benchmark-logs.json'),JSON.stringify({native:{
   meta:{task_id:job,generation:job,benchmark:bench,item:0,step:0,nodes:addresses.map(a=>'root@'+a+':22'),...group?{group:1,grouped:true,launcher:true}:{},...vs},
   path:'measurement.log',size:original.length,sha256:createHash('sha256').update(original).digest('hex')
  }}),{mode:0o600})
 }
 function ev(metrics=hpl as Record<string,unknown>,changes:{data?:object;row?:object;event?:object}={}){
  const {data,row,event}=changes
  return {seq:1,event:'result',stage:'benchmark',node:addresses[0],task_id:job,main_id:job,...event,data:{benchmark:bench,item_index:0,step:1,result_id:gen+':1',metrics,
    ...(group?{nodes:addresses,group:'group-1',group_id:1}:{}),...data,
    row:{benchmark:bench,item_index:0,step:1,node:addresses[0],device:'cpu',status:'succeeded',end_time:new Date(at).toISOString(),...row}}}
 }
 const seen:unknown[][]=[]
 let events:unknown[]=[ev(group?osu:hpl)]
 const evidence=new BenchmarkEvidence(db,{async evidenceEvents(...args){seen.push(args);return events},originalLogs:(id,d,selectors)=>nativeOriginals(dir,id,selectors)},()=>now)
 return {db,archive,log,dir,target,seen,ev,collect:()=>evidence.collect('t','o'),change:(v:unknown[])=>events=v,
  read:(t=now)=>db.readTx(d=>coverageReport(d,{taskId:'t',targetRef:target,now:t}))}
}
it('original archived bytes, original request binding and independent HPL parse produce current D-19 evidence',async()=>{
 const f=setup(false,{actualConfig:{N:1024,NB:256,ranks:1}});f.archive()
 const report=await f.collect(),cell=report.required.cells[0]!
 expect(f.seen).toEqual([['provider','key',job,revision]])
 expect(report).toMatchObject({ready:true,required:{total:1,passed:1},planned:{total:1,passed:1},current_applicability:'current'})
 expect(cell.historical_observation).toMatchObject({operationId:'o',remoteJobId:job,metrics:{Rmax:{value:0.005961,unit:'TFLOPS'}}})
 const o=cell.historical_observation!;expect(benchmarkComparable(o,o,true)).toBe(true);expect(benchmarkComparable(o,o,false)).toBe(false)
 expect(benchmarkComparable(o,{...o,binding:{...o.binding,parserVersion:'other'}},true)).toBe(false)
 expect(f.read(at+1000)).toMatchObject({ready:false,current_applicability:'review_required',required:{passed:0}})
 expect((await f.collect()).basisDigest).toBe(report.basisDigest)
})
it('required remains frozen when current plan omits a required cell',async()=>{
 const f=setup(false,{},true);f.archive()
 expect(await f.collect()).toMatchObject({ready:false,required:{total:2,passed:1},planned:{total:1,passed:1}})
 expect(()=>f.db.writeTx(d=>d.exec("DELETE FROM benchmark_coverage_baselines"))).toThrow('retained_benchmark_baseline')
})
it('a COMPLETE event, user-pasted hash, forged wrong generation log, and symlink do not prove the original',async()=>{
 const f=setup()
 f.change([f.ev(hpl,{data:{uploaded_sha256:'b'.repeat(64)}})])
 expect(await f.collect()).toMatchObject({ready:false,required:{total:1,passed:0}})
 f.archive(bytes,{generation:'04fb'.repeat(8)})
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
 f.archive();const original=f.log+'.incoming';writeFileSync(original,bytes,{mode:0o600});rmSync(f.log);symlinkSync(original,f.log)
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
 rmSync(f.log);f.archive()
 expect(await f.collect()).toMatchObject({ready:true,required:{total:1,passed:1}})
})
it('wrong metric, mismatched unit and mismatched runtime configuration cannot falsely score',async()=>{
 for(const rule of [{metrics:{Rmax:{unit:'GFLOPS'}}},{actualConfig:{N:2048}},{metrics:{Rmax:{unit:'TFLOPS',min:1}}}] as Partial<CoverageRule>[]){
  const f=setup(false,rule);f.archive();expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
 }
 const f=setup();f.archive();f.change([f.ev({...hpl,Rmax:111})]);expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
})
// Match the Go ResultEventData projection: a card index of 0 is present, not
// a sentinel. CPU NUMA indices occupy a separate dimension and are valid.
const passed={state:'PASSED',raw_exit:0,code:0}
it('accepts a passed native CPU HPL row with NUMA index zero and matching original',async()=>{
 const f=setup();f.archive()
 f.change([f.ev({...hpl,NUMA:0},{event:{state:'succeeded',code:0},data:{device:'cpu',observations:[{dimensions:{numa_index:0}}]},
  row:{metrics:{...passed,fields:{NUMA:0}}}})])
 expect(await f.collect()).toMatchObject({ready:true,required:{passed:1},planned:{passed:1}})
})
it.each([
 ['flat DCU index 0',{DCU:0},{}],
 ['legacy card index 0',{Card:0},{}],
 ['row DCU index 0',{},{row:{metrics:{...passed,fields:{DCU:0}}}}],
 ['observation DCU index 0',{},{data:{observations:[{dimensions:{device_index:0}}]}}],
 ['event device',{},{data:{device:'dcu'}}],
 ['card-level row',{},{row:{card_level:true}}],
 ['event state',{},{event:{state:'failed'}}],
 ['row state',{},{row:{metrics:{...passed,state:'FAILED'}}}],
 ['row exit',{},{row:{metrics:{...passed,raw_exit:1}}}],
 ['row code',{},{row:{metrics:{...passed,code:1}}}],
] as const)('does not credit contradictory %s even with a valid CPU HPL archive',async(_,metrics,changes)=>{
 const f=setup();f.archive();f.change([f.ev({...hpl,...metrics},changes)])
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0,cells:[{historical_observation:{originalSha256:null,binding:{measured:false}}}]},planned:{passed:0}})
})
it('does not discard incomplete frozen card identities and then certify the node as CPU only',async()=>{
 const f=setup(false,{},false,1,[{index:0}]);f.archive()
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0,cells:[{historical_observation:{originalSha256:null,binding:{measured:false}}}]}})
})
it('does not replace an unsuccessful native observation by replaying the same result as passed',async()=>{
 const f=setup();f.archive();f.change([f.ev(hpl,{row:{metrics:{...passed,raw_exit:1}}})])
 await f.collect()
 f.change([f.ev(hpl,{row:{metrics:passed}})])
 await expect(f.collect()).rejects.toThrow('conflicting_benchmark_replay')
 expect(f.read().ready).toBe(false)
})
it('does not score a single CPU node as four cards or overlook a failed original HPL check',async()=>{
 const scale=setup(false,{sampleScale:4});scale.archive()
 expect(await scale.collect()).toMatchObject({ready:false,required:{passed:0},planned:{passed:0}})
 const failure=setup();failure.archive(Buffer.from(bytes.toString().replace('PASSED','FAILED')))
 expect(await failure.collect()).toMatchObject({ready:false,required:{passed:0},planned:{passed:0}})
})
it('a group OSU archive proves only the ordered group; flipped direction and node row cannot impersonate it',async()=>{
 const f=setup(true);f.archive()
 f.change([f.ev(osu,{data:{nodes:['192.0.2.9','192.0.2.7']}})])
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
 f.change([f.ev(osu,{data:{group:undefined,group_id:undefined,nodes:undefined}})])
 expect(await f.collect()).toMatchObject({ready:false,required:{passed:0}})
 f.change([f.ev(osu)])
 const out=await f.collect()
 expect(out).toMatchObject({ready:true,required:{total:1,passed:1},planned:{total:1,passed:1}})
 expect(out.planned.cells.map(c=>c.targetRef)).toEqual(['p'])
 f.db.writeTx(d=>d.exec("DELETE FROM asset_topology_relations WHERE child_ref='b'"))
 expect(f.read()).toMatchObject({ready:false,current_applicability:'review_required',required:{passed:0,cells:[{historical_observation:{remoteJobId:job}}]}})
})
it('hardware replacement while the operation was running invalidates current applicability but preserves the original',async()=>{
 const f=setup(true);f.archive();expect((await f.collect()).ready).toBe(true)
 f.db.writeTx(d=>d.prepare("INSERT INTO asset_drift_events(event_id,object_ref,cause,evidence_ref,observed_at,created_at) VALUES('hw','b','hardware_changed','service-receipt',?,?)").run(at-20,at))
 const out=f.read();expect(out).toMatchObject({ready:false,current_applicability:'review_required'})
 expect(out.required.cells[0]!.historical_observation!.originalSha256).toMatch(/^[0-9a-f]{64}$/)
})
it('there is no credit for a failed row or a missing second round, even with raw measurable bytes',async()=>{
 const f=setup();f.archive();f.change([f.ev(hpl,{row:{status:'failed'}})])
 expect((await f.collect()).ready).toBe(false)
 const multi=setup(false,{},false,2);multi.archive()
 expect((await multi.collect()).required.cells[0]!.reason).toBe('incomplete_rounds')
})
it('parser selection never pretends that an unimplemented family is auto-verifiable',()=>{
 expect(autoVerifiableEvidence('osu:allreduce','cluskit-osu-v1')).toBe(true)
 expect(autoVerifiableEvidence('rccl:allreduce','cluskit-osu-v1')).toBe(false)
})

// Each historical fixture row goes through the same immutable source trigger
// and has its own Operation, request key and native invocation.
function retainedRepeat(db:OpsDatabase,source:string,n:number,variant:{changeArgs?:boolean;parser?:string;unit?:string;scope?:boolean;original?:Buffer;sha256?:string;missing?:boolean}={}){
 const resultId='bench-evidence-'+createHash('sha256').update('repeat-'+n).digest('hex')+'-original'
 db.writeTx(d=>{
  const s=d.prepare("SELECT r.*,a.* FROM benchmark_results r JOIN benchmark_result_sources a USING(result_id) WHERE result_id=?").get(source)!
  const op='repeat-'+n,step='step-repeat-'+n,remote='job-repeat-'+n,key='request-repeat-'+n,parser=variant.parser??String(s.parser_version),args=variant.changeArgs?'e'.repeat(64):params
  const binding=JSON.parse(String(s.rule_binding_json)) as Record<string,unknown>,metrics=JSON.parse(String(s.metrics_json))
  const original=variant.missing?null:variant.original??s.original_bytes!
  const sha=variant.missing?null:variant.sha256??s.original_sha256!
  binding.executionStart=now-80+n;binding.parserVersion=parser;binding.argumentDigest=args
  if(variant.scope)binding.memberKeys=['replaced:node']
  if(variant.unit)metrics.Rmax.unit=variant.unit
  d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES(?,'run','repeat','{}',?,'queued')").run(step,parser)
  d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,remote_job_id,created_at,updated_at)
      VALUES(?,'benchmark_run','t',?,1,'provider',?,?,'completed',?,?,?)`).run(op,step,key,args,remote,now-80+n,now)
  d.prepare('INSERT INTO ops_operation_bindings(operation_id,provider_revision,input_digest,target_snapshot_json) VALUES(?,?,?,?)').run(op,revision,params,'{}')
  d.prepare("UPDATE benchmark_steps SET operation_id=?,status='completed' WHERE step_id=?").run(op,step)
  d.prepare(`INSERT INTO benchmark_results(result_id,step_id,operation_id,object_ref,metrics_json,evidence_uri,parser_version,applicability,recorded_at)
     VALUES(?,?,?,'a',?,?,?,'current',?)`).run(resultId,step,op,JSON.stringify(metrics),'cluskit://benchmark-evidence/'+resultId,parser,now)
  d.prepare(`INSERT INTO benchmark_result_sources(result_id,provider_id,request_key,provider_revision,remote_job_id,native_result_id,remote_fingerprint,original_sha256,original_bytes,rule_binding_json,observed_at)
    VALUES(?,'provider',?,?,?,?,?,?,?,?,?)`).run(resultId,key,revision,remote,gen+':'+n,params,sha,original,JSON.stringify(binding),at)
 })
 return resultId
}
it.each(['valid','same-length substitution','wrong digest','missing','invalid UTF8','embedded NUL'])('rechecks retained original bytes before qualification and signing: %s',async kind=>{
 const f=setup();f.archive()
 const source=(await f.collect()).required.cells[0]!.historical_observation!.resultId
 // Simulate a damaged import at insertion, not a mutation of an immutable
 // source. Both rows may claim the same hash; only the second one is damaged.
 const original=Buffer.from(bytes)
 if(kind==='same-length substitution')original[0]=0x58
 if(kind==='invalid UTF8')original[0]=0xff
 if(kind==='embedded NUL')original[0]=0
 const sha256=kind==='wrong digest'?'0'.repeat(64):kind==='same-length substitution'?undefined:createHash('sha256').update(original).digest('hex')
 const id=retainedRepeat(f.db,source,2,{original,missing:kind==='missing',...sha256?{sha256}:{}})
 f.db.writeTx(d=>{
  d.exec(`INSERT INTO benchmark_plan_cells SELECT 'repeat-cell',run_id,'step-repeat-2','repeat',scope_kind,target_ref,mandatory,required_rule_json,active FROM benchmark_plan_cells WHERE cell_id='c';
   INSERT INTO benchmark_coverage_baselines SELECT task_id,'repeat',target_ref,required_rule_json,frozen_at FROM benchmark_coverage_baselines WHERE task_id='t' AND step_name='item'`)
 })
 const report=f.read(),valid=kind==='valid'
 expect(report.ready).toBe(valid)
 for(const layer of [report.required,report.planned]){
  expect(layer).toMatchObject({passed:valid?2:1,total:2})
  expect(layer.cells.find(c=>c.stepName==='item')).toMatchObject({passed:true,historical_observation:{resultId:source}})
  expect(layer.cells.find(c=>c.stepName==='repeat')).toMatchObject({passed:valid,historical_observation:{resultId:id,originalSha256:valid?sha256:null}})
 }
 const delivery=new DeliveryService(f.db,()=>now),q={taskId:'t',targetRef:f.target,scopeKind:'node' as const,revision:0}
 const preview=delivery.preview(q)
 expect(preview.ready).toBe(valid)
 const accept=()=>delivery.accept({...q,requestKey:'sign',previewDigest:preview.previewDigest})
 if(valid)expect(accept()).toMatchObject({stage:'accepted',serving:'unknown'})
 else expect(accept).toThrow('delivery_coverage_required')
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM pod_acceptance_bases').get()!.n)).toBe(valid?1:0)
 expect(f.seen).toHaveLength(1)
})
it('historical comparison matches dimensions across independent original runs but never labels side-by-side deltas',async()=>{
 const {compareBenchResults}=await import('../packages/plugin-cluskit-ops/src/coverage-history.ts')
 const f=setup();f.archive();const source=(await f.collect()).required.cells[0]!.historical_observation!.resultId
 const compare=(b:string)=>f.db.readTx(d=>compareBenchResults(d,source,b))
 const repeat=retainedRepeat(f.db,source,2)
 expect(compare(repeat)).toMatchObject({mode:'quantitative',reason:'matched',differences:{Rmax:{left:0.005961,right:0.005961,change:0,unit:'TFLOPS'}}})
 expect(compare(source)).toMatchObject({mode:'side_by_side',reason:'same_observation',differences:null})
 const variations=[{changeArgs:true},{parser:'different-parser'},{unit:'GFLOPS'},{scope:true},{missing:true}]
 for(const [i,v] of variations.entries()){
  const out=compare(retainedRepeat(f.db,source,3+i,v))
  expect(out).toMatchObject({mode:'side_by_side',reason:['different_configuration','different_parser','different_units','different_scope','original_unavailable'][i],differences:null})
 }
})
it('owner original reader returns byte-for-byte UTF8 without inferring proof from malformed hash, absolute path, or invalid bytes',async()=>{
 const {readBenchOriginal}=await import('../packages/plugin-cluskit-ops/src/coverage-history.ts')
 const f=setup();f.archive();const source=(await f.collect()).required.cells[0]!.historical_observation!.resultId
 const read=(id:string)=>f.db.readTx(d=>readBenchOriginal(d,id))
 expect(read(source)).toMatchObject({resultId:source,operationId:'o',providerId:'provider',remoteJobId:job,sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length,text:bytes.toString('utf8')})
 const bom=Buffer.from('\uFEFFexact\r\ntrailer\r\n')
 const faithful=retainedRepeat(f.db,source,2,{original:bom,sha256:createHash('sha256').update(bom).digest('hex')})
 expect(Buffer.from(read(faithful).text,'utf8')).toEqual(bom)
 const invalid=Buffer.from([0x61,0xff])
 const tamper=[retainedRepeat(f.db,source,3,{original:Buffer.from('tampered')}),retainedRepeat(f.db,source,4,{original:invalid,sha256:createHash('sha256').update(invalid).digest('hex')})]
 for(const id of tamper)expect(()=>read(id)).toThrow('benchmark_original_unavailable')
 for(const invalidId of ['/etc/hosts','../measurement.log','cluskit://benchmark-evidence/'+source])expect(()=>read(invalidId)).toThrow('invalid_benchmark_result_id')
})
it('keeps the original but makes an affected node’s earlier result inapplicable after its parent configuration changed',async()=>{
 const f=setup();f.archive();expect((await f.collect()).ready).toBe(true)
 f.db.writeTx(d=>d.prepare("INSERT INTO pod_delivery_invalidations VALUES('change-on-pod','p','configuration_changed',?)").run(at))
 const out=f.read(at+2)
 expect(out.required.cells[0]).toMatchObject({passed:false,status:'review_required',historical_observation:{remoteJobId:job}})
})
