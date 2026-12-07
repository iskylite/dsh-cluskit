import {createServer} from 'node:http'
import {afterEach,expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {chartSnapshot} from '../packages/plugin-ops-ui/src/chart-projection.ts'
import {hplLines,osuLines,streamLines} from '../packages/plugin-ops-ui/src/chart-parsers.ts'
import {chartCsv,makeChartTiles,trendPlots} from '../packages/plugin-ops-ui/client/chart-data.ts'
import {convertUnit} from '../packages/plugin-ops-ui/client/chart-model.ts'

const when=1_795_900_000_000,revision='f'.repeat(64),params='e'.repeat(64),job='bench-original-job',generation='01ab'.repeat(8)
const a='192.0.2.7',b='192.0.2.9'
const directories:string[]=[],databases:OpsDatabase[]=[]
afterEach(()=>{for(const db of databases.splice(0))db.close();for(const dir of directories.splice(0))rmSync(dir,{recursive:true,force:true})})

function harness(benchmark:string,group=true,scope='group'){
 const dir=mkdtempSync(join(tmpdir(),'m10-chart-'));directories.push(dir)
 const db=new OpsDatabase(join(dir,'ops.db'),true);databases.push(db)
 const target=group?'p':'a',refs=group?['a','b']:['a'],addresses=group?[a,b]:[a]
 const rule={scopeKind:group?'group':'node',benchmark,parserVersion:'m10-native',memberRefs:refs,memberKeys:refs.map(x=>'p:'+x),
  metrics:{Rmax:{unit:'TFLOPS',min:0}},argumentDigest:params,acceptanceEvidenceTtlMs:1000}
 db.writeTx(d=>{
  d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('t','s','benchmark','测试','active','queued',0,0)").run()
  for(const [ref,kind] of [['p','pod'],['a','node'],['b','node']] as const)d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'debugging',0,0)").run(ref,kind,ref,'p:'+ref)
  for(const n of ['a','b'])d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,'membership','physical_parent','p',?,0)").run('edge-'+n,n)
  d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','t',?,'p',1,0,0)").run(target)
  d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES('step','run','item',?,'m10-native','queued')").run(JSON.stringify({args:{benchmark,iterations:3}}))
  d.prepare("INSERT INTO benchmark_run_bindings(run_id,generation,admitted_digest,binding_json,admitted_at) VALUES('run',1,'fixture','{}',0)").run()
  d.prepare("INSERT INTO benchmark_plan_cells(cell_id,run_id,step_id,step_name,scope_kind,target_ref,mandatory,required_rule_json) VALUES('c','run','step','item',?,?,1,?)").run(scope,target,JSON.stringify(rule))
  d.prepare("INSERT INTO benchmark_coverage_baselines(task_id,step_name,target_ref,required_rule_json,frozen_at) VALUES('t','item',?,?,0)").run(target,JSON.stringify(rule))
  d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,remote_job_id,created_at,updated_at)
   VALUES('o','benchmark_run','t','step',1,'provider','request-key',?,'dispatched',?,?,?)`).run(params,job,when-100,when-90)
  d.prepare('INSERT INTO ops_operation_bindings(operation_id,provider_revision,input_digest,target_snapshot_json) VALUES(?,?,?,?)')
   .run('o',revision,params,JSON.stringify({targets:refs.map((objectRef,i)=>({objectRef,physicalKey:'p:'+objectRef,address:addresses[i],devices:[]}))}))
  d.prepare("UPDATE benchmark_steps SET operation_id='o' WHERE step_id='step'").run()
 })
 const observation=(metric:string,value:number,unit:string,dimensions:Record<string,unknown>)=>({metric,value,unit,dimensions})
 function ev(seq:number,metrics:object,observations:unknown[],details?:object,row?:object){
  return {seq,event:'result',stage:'benchmark',node:a,task_id:job,main_id:job,data:{
   benchmark,item_index:0,step:1,result_id:generation+':'+seq,metrics,
   ...group?{nodes:addresses,group:'group-1',group_id:1}:{},observations,
   row:{benchmark,item_index:0,step:1,node:a,device:'dcu',status:'succeeded',end_time:new Date(when-50).toISOString(),metrics:details,...row}}}
 }
 const live=(seq:number,ordinal:number,fraction:number,override:object={})=>({
  seq,event:'stage_progress',stage:'benchmark',task_id:job,main_id:job,state:'running',
  data:{event:'BENCH_MEASUREMENT',sample_id:generation+':hpl:0:1:1:'+ordinal,benchmark,step:1,group:'group-1',nodes:addresses,device:'dcu',
   observations:[observation('throughput',ordinal,'GFLOPS',{fraction_pct:fraction,column:256})],...override}})
 let now=when,events:unknown[]=[],samples:{events:unknown[];next:number;terminal:boolean}={events:[],next:1,terminal:false}
 const chartEvents=vi.fn(async()=>samples)
 const impl={evidenceEvents:async()=>events,originalLogs:async()=>new Map<string,Buffer>(),chartEvents}
 const evidence=new BenchmarkEvidence(db,impl,()=>now)
 return {db,ev,live,observation,events:(v:unknown[])=>events=v,samples:(v:typeof samples)=>samples=v,
  pass:()=>evidence.collect('t','o'),read:()=>db.readTx(tx=>chartSnapshot(tx,{taskId:'t',operationId:'o'})),
  progress:()=>evidence.chartProgress('t','o'),chartEvents,advance:()=>now+=5000}
}
it('archives RCCL producer observations under their original receipt, without promoting a visual result to D-19 coverage',async()=>{
 const f=harness('rccl:allreduce'),dims={placement:'out-of-place',datatype:'float',reduction:'sum',root:-1}
 const m=[f.observation('algbw',0,'GB/s',{...dims,size_bytes:1024}),f.observation('algbw',78.7,'GB/s',{...dims,size_bytes:4096}),
  f.observation('busbw',85,'GB/s',{...dims,size_bytes:4096}),f.observation('time',6.2,'us',{...dims,size_bytes:4096}),
  f.observation('busbw',33.3,'GB/s',{...dims,placement:'in-place',size_bytes:4096}),
  f.observation('busbw',999,'file:///secret',{...dims,size_bytes:4096})]
 f.events([f.ev(1,{},m)])
 expect((await f.pass()).ready).toBe(false)
 const snapshot=f.read(),tiles=makeChartTiles(snapshot),out=tiles.find(t=>t.model.kind==='line'&&t.description.includes('out-of-place'))
 expect(out).toMatchObject({verified:false,model:{xType:'number',xUnit:'B',series:[
  {label:'AlgBW',unit:'GB/s',points:[{x:1024,value:0},{x:4096,value:78.7}]},
  {label:'BusBW',unit:'GB/s',points:[{x:4096,value:85}]},
 ]}})
 expect(snapshot.series.find(s=>s.metric==='Latency')?.points[0]?.value).toBe(6.2)
 expect(snapshot.series.some(s=>s.unit.includes('file'))).toBe(false)
 expect(snapshot.series.find(s=>s.variant?.includes('in-place'))?.points[0]?.value).toBe(33.3)
 expect(()=>f.db.writeTx(tx=>tx.exec('UPDATE benchmark_chart_receipts SET observation_json=\'{}\''))).toThrow('immutable_benchmark_chart_receipt')
 await f.pass()
 expect(f.read()).toEqual(snapshot)
 f.events([f.ev(1,{},[...m,f.observation('wrong',1,'count',{...dims,size_bytes:4096})])])
 await expect(f.pass()).rejects.toThrow('conflicting_chart_observation_replay')
})
it('does not alias matrix directions, observed zero or unknown cells',async()=>{
 const f=harness('hsl')
 f.events([f.ev(1,{},[],{unit:'GB/s',details:{DeviceHeaders:JSON.stringify([a+':0',b+':0']),
  BidirectionalMatrix:'[[null,0],[102.5,null]]',UnidirectionalMatrix:'[[1,8],[3,4]]'}})])
 await f.pass()
 expect(f.read().matrices).toEqual([expect.objectContaining({metric:'BidirectionalMatrix',cells:[[null,0],[102.5,null]],rows:[a+':0',b+':0'],columns:[a+':0',b+':0']})])
 const bad=harness('hsl')
 bad.events([bad.ev(1,{},[],{unit:'GB/s',details:{DeviceHeaders:'["p7c9:0","rogue:0"]',BidirectionalMatrix:'[[null,0],[102.5,null]]'}})])
 await bad.pass()
 expect(bad.read().matrices).toEqual([])
})
it('keeps DCU Copy/Mul/Add/Triad/Dot bandwidth separate from timing and INT8 TOPS separate from FLOPS',async()=>{
 const f=harness('stream',false,'node')
 const d=['Copy','Mul','Add','Triad','Dot'].map((fn,i)=>f.observation('bandwidth',i*2+1,'GB/s',{function:fn}))
 f.events([f.ev(1,{},[...d,...['min','avg','max'].map((statistic,i)=>f.observation('duration',i+1,'s',{function:'Triad',statistic}))])])
 await f.pass()
 const [band,...rest]=makeChartTiles(f.read())
 expect(band!.model).toMatchObject({title:'STREAM 带宽',series:['Copy','Mul','Add','Triad','Dot'].map(label=>({label}))})
 expect(rest.map(r=>r.model.unit)).toEqual(['s','s','s'])
 expect(convertUnit(7,'TOPS','TFLOPS')).toBeNull()
 expect(convertUnit(1,'GiB/s','GB/s')).toBe(1.073741824)
})
it('records only original-key exact live HPL samples, coalesces readers, leaves ordinal gap blank and ignores cross-node samples',async()=>{
 const f=harness('hpl')
 f.samples({events:[f.live(1,1,1.5),f.live(2,2,20,{nodes:[b,a]}),f.live(3,3,40)],next:4,terminal:false})
 await Promise.all([f.progress(),f.progress()])
 expect(f.chartEvents).toHaveBeenCalledExactlyOnceWith('provider','request-key',job,revision,1)
 const series=f.read().series.find(s=>s.source==='progress_event')
 expect(series).toMatchObject({axis:'progress_pct',verified:false,points:[
  {x:1.5,value:1,label:'列 256'},{x:20.75,value:null,label:'采样缺失'},{x:40,value:3,label:'列 256'},
 ]})
 await f.progress();expect(f.chartEvents).toHaveBeenCalledTimes(1)
 f.advance();f.samples({events:[f.live(4,4,63.1)],next:5,terminal:false});await f.progress()
 expect(f.chartEvents).toHaveBeenLastCalledWith('provider','request-key',job,revision,4)
 expect(f.read().series[0]?.points.at(-1)).toMatchObject({x:63.1,value:4})
 expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) AS n FROM benchmark_results').get())).toEqual({n:0})
 expect(()=>f.db.readTx(tx=>chartSnapshot(tx,{taskId:'unrelated',operationId:'o'}))).toThrow('assistant_task_scope_denied')
})
it('ports verified headers, zero and native units; CSV remains text instead of formula execution',()=>{
 expect(hplLines('Fraction=25% GFlop/s=10\n')).toEqual([])
 const lines='N : 100 2000\nFraction=25% GFlop/s=10\nWR00L2C2 100 10 1 2 1.0 5\n% | Column | Step Time (s) | Overall GFLOPS\n25% | 25 | 1.2 | 0\n60% | 60 | 1.4 | 11.5'
 expect(hplLines(lines).map(x=>[x.point.x,x.point.value,x.metric])).toEqual([[25,0,'FactorizationThroughput'],[60,11.5,'FactorizationThroughput']])
 expect(osuLines('# OSU MPI Allreduce Latency Test\n# Size Avg Latency(us)\n0 0\n1024 4.25')?.points).toEqual([{x:0,value:0},{x:1024,value:4.25}])
 expect(streamLines('Copy: 200.5 2.0 1.0 3.0').map(x=>x.value)).toEqual([200.5,2,1,3])
 expect(chartCsv([['范围','@cmd','a"b'],[0,null,-2]])).toBe('"范围","\'@cmd","a""b"\r\n0,,-2\r\n')
})

it('uses five independent persisted fault categories without filling an in-service history hole',()=>{
 const source={nhc:1,oob_alert:0,network:2,service:3,other:4}
 const plots=trendPlots({buckets:[
  {start:1,end:2,observed_until:2,total_nodes:2,unknown_nodes:0,in_service_percent:0,fault_segments:source},
  {start:2,end:3,observed_until:3,total_nodes:2,unknown_nodes:1,in_service_percent:null,fault_segments:source},
  {start:3,end:4,observed_until:3,total_nodes:0,unknown_nodes:0,in_service_percent:null,fault_segments:source},
 ]})
 expect(plots.health.series[0]?.points.map(p=>p.value)).toEqual([0,null,null])
 expect(plots.faults).toMatchObject({kind:'bar',stacked:true})
 expect(plots.faults.series.map(s=>s.points.map(p=>p.value))).toEqual([[1,1,null],[0,0,null],[2,2,null],[3,3,null],[4,4,null]])
})

it('through actual MCP transport only reads matching original key and typed progress cursor; no new submit or wrong-job fetch',async()=>{
 const calls:{name:string;args:Record<string,unknown>}[]=[]
 let crossed=false
 const schema=(keys:Record<string,string>)=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(keys).map(([key,type])=>[key,{type}]))})
 const server=createServer(async(req,res)=>{
  if(req.url!=='/mcp'||req.method!=='POST'){res.writeHead(405).end();return}
  let body='';for await(const data of req)body+=data
  const q=JSON.parse(body)
  if(q.id===undefined){res.writeHead(202).end();return}
  const send=(result:unknown)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))
  if(q.method==='initialize'){send({protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'native-chart-fixture',version:'1'}});return}
  if(q.method==='tools/list'){
   send({tools:[
    {name:'task_status',inputSchema:schema({idempotency_key:'string',tool:'string',include_results:'boolean'}),annotations:{readOnlyHint:true}},
    {name:'task_stream',inputSchema:schema({task_id:'string',from_seq:'integer',limit:'integer',wait_ms:'integer',event_filter:'string'}),annotations:{readOnlyHint:true}},
   ]});return
  }
  if(q.method!=='tools/call'){res.writeHead(400).end();return}
  calls.push({name:q.params.name,args:q.params.arguments})
  if(q.params.name==='task_status')send({content:[],structuredContent:{found:true,task_id:crossed?'for-other-job':job,state:'RUNNING',tool:'bench_run',idempotency_key:'request-key'}})
  else send({content:[],structuredContent:{task_id:job,terminal:false,next_seq:18,events:[
   {event:'stage_progress',task_id:job,main_id:job,seq:17,data:{event:'BENCH_MEASUREMENT'}},
  ]}})
 })
 await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
 const listen=server.address()
 if(!listen||typeof listen==='string')throw Error('no_loopback_port')
 const pool=new CluskitPool({type:'http',url:'http://127.0.0.1:'+listen.port+'/mcp'})
 try{
  const pin=await pool.start()
  expect(await pool.chartEvents(pin.providerId,'request-key',job,pin.catalogDigest,17)).toMatchObject({next:18,terminal:false,events:[{seq:17}]})
  expect(calls).toEqual([{name:'task_status',args:{idempotency_key:'request-key',tool:'bench_run',include_results:false}},
   {name:'task_stream',args:{task_id:job,from_seq:17,limit:128,wait_ms:0,event_filter:'stage_progress'}}])
  crossed=true
  await expect(pool.chartEvents(pin.providerId,'request-key',job,pin.catalogDigest,18)).rejects.toThrow('invalid_benchmark_receipt')
  expect(calls.map(x=>x.name)).toEqual(['task_status','task_stream','task_status'])
  const abort=new AbortController();abort.abort()
  await expect(pool.chartEvents(pin.providerId,'request-key',job,pin.catalogDigest,18,abort.signal)).rejects.toThrow()
  expect(calls).toHaveLength(3)
 }finally{await pool.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()))}
})
