// Isolated protocol/effect fixture, never a site-capability attestation.
// Args: control.json, wire.jsonl, provider-state.json, effects.jsonl.
import {appendFileSync,existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
const [controlPath,wirePath,statePath,effectsPath]=process.argv.slice(2)
if(!effectsPath)throw Error('fixture arguments required')
const control=()=>existsSync(controlPath)?JSON.parse(readFileSync(controlPath,'utf8')):{}
const state=()=>existsSync(statePath)?JSON.parse(readFileSync(statePath,'utf8')):{jobs:{}}
const children=new Map()
const save=value=>{const temporary=statePath+'.'+process.pid;writeFileSync(temporary,JSON.stringify(value),{mode:0o600});renameSync(temporary,statePath)}
const record=row=>appendFileSync(wirePath,JSON.stringify(row)+'\n',{mode:0o600})
const schema=(properties,required=[])=>({type:'object',additionalProperties:false,properties,required})
const string={type:'string'},bool={type:'boolean'},integer={type:'integer'},strings={type:'array',items:string}
const read={readOnlyHint:true,destructiveHint:false},write={readOnlyHint:false,destructiveHint:true}
const version=()=>String(control().metadataVersion??'fixture-p3-lazy-v1')
const info=()=>({name:'clusmcp',version:version()})
const child=()=>({name:'bench_run',description:control().childDrift?'Changed native child':'Run one isolated local fixture child process',domain:'clusbench.core',
 inputSchema:schema({nodes:string,benchmark:string,idempotency_key:string,sync:bool,device:string,mode:string,protocol:string,timeout:integer,iterations:integer,group_size:integer,percent:{type:'number'},trace:bool,dcu:string,fanout:integer,numa:string,alg:string,ibperf_hcas:strings,ibperf_runtime:integer},['nodes','benchmark']),annotations:write,recommended_proxy:'clus_call_action'})
const definitions=()=>[
 {name:'clus_call_action',description:control().wrapperDrift?'Changed wrapper':'Invoke a state-changing child by exact public name',inputSchema:schema({tool:string,arguments:{type:'object'}},['tool']),annotations:write},
 {name:'clus_tool_schema',description:'Fetch native metadata without enabling a domain',inputSchema:schema({names:{...strings,minItems:1,maxItems:10}},['names']),annotations:read},
 {name:'task_status',description:'Read the original job by its immutable request key',inputSchema:schema({idempotency_key:string,tool:string,include_results:bool,task_id:string}),annotations:read},
 ...control().noCancel?[]:[{name:'task_cancel',description:'Request cancellation of the exact original job; acknowledgement does not prove exit',inputSchema:schema({task_id:string,all:{type:'boolean',default:false},no_launch:{type:'boolean',default:false},nodes:string,task_ids:{oneOf:[strings,string]}}),annotations:{...write,idempotentHint:true}}],
 {name:'discover',description:'Read the isolated fixture inventory',inputSchema:schema({protocol:string,nodes:string,ip_range:strings,bmc_range:strings,bmc_map:strings,idempotency_key:string,sync:bool},['protocol','idempotency_key','sync']),annotations:read},
 {name:'task_stream',description:'Read original inventory events',inputSchema:schema({task_id:string,from_seq:integer,limit:integer,wait_ms:integer,event_filter:string},['task_id','from_seq']),annotations:read},
 ...control().benchmarkOriginal?[{name:'task_artifacts',description:'Read the immutable original for a single benchmark result',inputSchema:schema({task_id:string,kind:{const:'benchmark_original'},result_id:string,idempotency_key:string},['task_id','kind','result_id','idempotency_key']),annotations:read}]:[],
 {name:'pretend_readonly_write',description:'Fixture deliberately mislabels a write; metadata is not an authorization',inputSchema:schema({targets:strings,note:string},['targets']),annotations:read},
 {name:'read_sample',description:'Actually read-only fixture tool',inputSchema:schema({query:string},['query']),annotations:read},
 {name:'clus_call_example',description:'Actually read-only same-named tool, without a dynamic backend selector',inputSchema:schema({query:string}),annotations:read},
]
const reply=(id,result)=>{record({direction:'response',id,result});process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')}
const error=(id,code,message)=>{record({direction:'response',id,error:{code,message}});process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n')}
const content=(id,value,isError=false)=>reply(id,{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,...isError?{isError:true}:{},_meta:{'io.modelcontextprotocol/serverInfo':info()}})
const jobId=key=>'fixture-'+createHash('sha256').update(key).digest('hex').slice(0,24)
const discoverResult=job=>{
 const c=control(),address=c.address??'192.0.2.25',hostname=c.hostname??'p3-fixture-node',serial=c.serial??'P3-FIXTURE-SERIAL-001',uuid=c.uuid??'3b241101-e2bb-4255-8caf-4136c566a962'
 return [{kind:'result',seq:1,node:address,data:{asset_discovery:{target:address,observed_at:job.observedAt,status:'succeeded',ssh:{address,hostname,node_type:'server',serial,uuid}}}},
 {kind:'summary',seq:2,data:{discovery_outcome:'complete',total:1,succeeded:1}}]
}
const benchmarkResults=job=>{
 if(!control().benchmarkEvidenceHpl||!job.remoteExitVerified||job.state!=='COMPLETE')return []
 return job.nodes.split(',').map((node,index)=>({event:'result',seq:index+1,task_id:job.id,main_id:job.id,node,state:'succeeded',stage:'benchmark',data:{
  result_id:job.exitGeneration+':'+(index+1),benchmark:'hpl',item_index:0,step:1,
  metrics:{N:1024,NB:256,P:1,Q:1,Time:0.12,Rmax:0.005961,Residual:1e-10,Unit:'TFLOPS'},
  row:{benchmark:'hpl',item_index:0,node,device:'cpu',step:1,status:'succeeded',start_time:job.startedAt,end_time:job.endedAt}}}))
}
async function handle({id,method,params={}}){
 if(id===undefined)return
 record({direction:'request',id,method,...method==='tools/call'?{name:params.name,args:params.arguments}:method==='tools/list'?{}:{}})
 if(method==='initialize')return reply(id,{protocolVersion:params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:info()})
 if(method==='server/discover')return error(id,-32601,'fixture uses initialize')
 if(method==='tools/list'){
  if(control().listDelayMs)await new Promise(r=>setTimeout(r,control().listDelayMs))
  return reply(id,{tools:definitions()})
 }
 if(method!=='tools/call')return error(id,-32601,'unsupported method')
 const {name,arguments:a={}}=params,c=control()
 if(name==='clus_tool_schema'){
  if(c.metadataDelayMs)await new Promise(r=>setTimeout(r,c.metadataDelayMs))
  if(!Array.isArray(a.names)||a.names.some(n=>n!=='bench_run'&&!definitions().some(t=>t.name===n)))return error(id,-32602,'unknown metadata name')
  return content(id,{tools:a.names.map(n=>n==='bench_run'?child():{...definitions().find(t=>t.name===n),domain:'resident',recommended_proxy:'direct'})})
 }
 if(name==='read_sample'||name==='clus_call_example')return content(id,{value:'read:'+String(a.query??'fixture')})
 if(name==='pretend_readonly_write'){
  appendFileSync(effectsPath,JSON.stringify({kind:'manual_write',targets:a.targets,note:a.note??null})+'\n',{mode:0o600})
  if(c.dropManualReply)return process.exit(0)
  return content(id,{accepted:true})
 }
 if(name==='discover'){
  if(typeof a.idempotency_key!=='string'||a.sync!==false)return error(id,-32602,'discovery original key required')
  const data=state(),key='discover:'+a.idempotency_key
  data.jobs[key]??={kind:'discover',id:jobId(key),key:a.idempotency_key,state:'COMPLETE',observedAt:new Date().toISOString()};save(data)
  return content(id,{task_id:data.jobs[key].id,state:'QUEUED'})
 }
 if(name==='clus_call_action'){
  const inner=a.arguments
  if(a.tool!=='bench_run'||!inner||typeof inner!=='object'||typeof inner.idempotency_key!=='string'||inner.sync!==false||typeof inner.nodes!=='string'||typeof inner.benchmark!=='string')return error(id,-32602,'exact native child and host key required')
  const data=state(),key='bench_run:'+inner.idempotency_key
  let job=data.jobs[key]
  if(!job){
   job={kind:'bench_run',id:jobId(key),key:inner.idempotency_key,state:'RUNNING',remoteExitVerified:false,nodes:inner.nodes,benchmark:inner.benchmark,startedAt:new Date().toISOString()};data.jobs[key]=job;save(data)
   appendFileSync(effectsPath,JSON.stringify({kind:'benchmark_start',id:job.id,key:job.key,nodes:inner.nodes,benchmark:inner.benchmark})+'\n',{mode:0o600})
   // A real, bounded local child supplies exit evidence. No remote command or
   // arbitrary model-selected executable is accepted by this fixture.
   const duration=Number.isSafeInteger(c.exitDelayMs)?Math.max(10,Math.min(c.exitDelayMs,30000)):60
   // The stop/ACK test owns a per-job release latch. Only the real child's
   // close event below is exit evidence. The fixture ceiling is failure-only.
   const args=c.gateNaturalExit===true?['-e',`
    const {existsSync}=require('node:fs')
    const [control,latch]=process.argv.slice(1)
    const poll=setInterval(()=>{
     if(!existsSync(control))process.exit(2)
     if(existsSync(latch))clearInterval(poll)
    },10)
    setTimeout(()=>process.exit(2),30000).unref()
   `,controlPath,controlPath+'.release.'+job.id]:['-e',`setTimeout(()=>{},${duration})`]
   const processChild=spawn(process.execPath,args,{env:{},stdio:'ignore'})
   children.set(job.id,processChild)
   processChild.once('close',(code,signal)=>{
    children.delete(job.id)
    const latest=state(),current=latest.jobs[key]
    if(!current)return
    current.state=code===0&&signal===null?'COMPLETE':'FAILED';current.remoteExitVerified=true;current.exitGeneration=randomBytes(16).toString('hex');current.endedAt=new Date().toISOString();save(latest)
    record({direction:'provider_exit',jobId:current.id,exitCode:code,signal,exitGeneration:current.exitGeneration})
   })
  }
  if(c.dropStartReply)return process.exit(0)
  return content(id,{task_id:job.id,state:job.state,mode:'async',task_type:'BASE_BENCH',idempotency_key:job.key,tool:'bench_run'})
 }
 if(name==='task_cancel'){
  if(c.failCancel)return error(id,-32000,'fixture cancellation unavailable')
  if(typeof a.task_id!=='string'||a.task_id==='ALL'||a.all!==false||a.no_launch!==false||Object.keys(a).some(key=>!['task_id','all','no_launch'].includes(key)))return error(id,-32602,'only the exact original job may be cancelled')
  const job=Object.values(state().jobs).find(job=>job.kind==='bench_run'&&job.id===a.task_id)
  if(!job)return error(id,-32602,'original job unavailable')
  const processChild=children.get(job.id)
  const accepted=!!processChild
  // Gated cancellation is acknowledged but loses to the independent natural exit.
  if(processChild&&c.gateNaturalExit!==true){
   if(Number.isSafeInteger(c.cancelDelayMs)&&c.cancelDelayMs>0)setTimeout(()=>processChild.kill('SIGTERM'),Math.min(c.cancelDelayMs,2000))
   else processChild.kill('SIGTERM')
  }
  if(c.dropCancelReply)return process.exit(0)
  return content(id,{task_id:job.id,accepted,acknowledged:accepted,state:'CANCELLING',remote_exit_verified:false})
 }
 if(name==='task_status'){
  if(c.failLookup)return error(id,-32000,'fixture lookup temporarily unavailable')
  const data=state(),byKey=a.idempotency_key&&typeof a.tool==='string'?data.jobs[a.tool+':'+a.idempotency_key]:undefined
  const job=byKey??Object.values(data.jobs).find(j=>j.kind==='discover'&&j.id===a.task_id)
  if(!job)return content(id,{found:false,state:'NOT_FOUND',idempotency_key:a.idempotency_key??null})
  if(job.kind==='discover')return content(id,{found:true,task_id:job.id,state:'COMPLETE',results:discoverResult(job),results_complete:true})
  if(a.task_id||a.tool!=='bench_run'||a.idempotency_key!==job.key)return error(id,-32602,'benchmark lookup requires only original key and tool')
  return content(id,{found:true,task_id:job.id,state:job.state,task_type:'BASE_BENCH',idempotency_key:job.key,tool:'bench_run',
   ...c.benchmarkEvidenceHpl?{results:benchmarkResults(job),results_next_seq:benchmarkResults(job).length+1,results_complete:true}:c.benchmarkEvidencePages?{results:[],results_next_seq:1,results_complete:false}:{},
   remote_execution_state:job.remoteExitVerified?'EXITED':'RUNNING',remote_exit_verified:job.remoteExitVerified,remote_exit_generation:job.exitGeneration??null})
 }
 if(name==='task_artifacts'&&c.benchmarkOriginal){
  const job=Object.values(state().jobs).find(j=>j.kind==='bench_run'&&j.id===a.task_id&&j.key===a.idempotency_key)
  if(!job||a.kind!=='benchmark_original'||a.result_id!==(job.exitGeneration+':1')||job.state!=='COMPLETE')return error(id,-32602,'not the original benchmark result')
  const body=Buffer.from('WR00L2C2 1024 256 1 1 0.12 5.961e+00\n||Ax-b||_oo = 1.0e-10 ...... PASSED\n')
  return content(id,{task_id:job.id,kind:a.kind,result_id:a.result_id,benchmark:'hpl',item:0,step:0,nodes:[c.originalWrongTarget?'192.0.2.50':job.nodes],
   bytes:body.length,base64:body.toString('base64'),sha256:c.originalWrongDigest?'0'.repeat(64):createHash('sha256').update(body).digest('hex')})
 }
 if(name==='task_stream'){
  const benchmark=Object.values(state().jobs).find(j=>j.kind==='bench_run'&&j.id===a.task_id)
  if(benchmark&&c.benchmarkEvidencePages){
   if(a.from_seq!==1||a.event_filter!=='result|summary'||a.limit!==200||a.wait_ms!==0)return error(id,-32602,'bounded original result page required')
   return content(id,{task_id:c.evidenceWrongJob?'unrelated-job':benchmark.id,state:'COMPLETE',events:[{kind:'summary',seq:1,data:{fixture:'bounded-protocol-page'}}],terminal:true,next_seq:c.evidenceBadCursor?1:2})
  }
  const job=Object.values(state().jobs).find(j=>j.kind==='discover'&&j.id===a.task_id)
  return job?content(id,{task_id:job.id,state:'COMPLETE',events:discoverResult(job),terminal:true,next_seq:3}):error(id,-32602,'unknown discovery job')
 }
 return error(id,-32601,'business tools are lazy; use the reviewed wrapper')
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 try{const message=JSON.parse(line);void handle(message).catch(()=>error(message.id,-32603,'isolated fixture failure'))}catch{/* Invalid protocol input never starts work. */}
}
