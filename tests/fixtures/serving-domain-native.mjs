/** Isolated external serving protocol simulator; not a site or quality witness. */
import {createInterface} from 'node:readline'
import {existsSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const [controlFile,logFile,jobsFile]=process.argv.slice(2)
const read=()=>JSON.parse(readFileSync(controlFile,'utf8'))
const jobs=()=>existsSync(jobsFile)?JSON.parse(readFileSync(jobsFile,'utf8')):{}
const sha=value=>createHash('sha256').update(value).digest('hex')
const ro={readOnlyHint:true,destructiveHint:false},server={name:'clusmcp',version:'serving-domain-fixture-v1'}
const field=type=>({type}),schema=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
function tools(){const c=read();return [
 ...['clusops_online','clusops_offline'].map(name=>({name,description:c.schemaDrift&&name==='clusops_online'?'Changed guarded online contract':'Isolated exact-member serving effect',annotations:{readOnlyHint:false,destructiveHint:true},recommended_proxy:'direct',inputSchema:schema({nodes:field('string'),idempotency_key:field('string'),sync:field('boolean'),bypart:field('boolean'),force:field('boolean'),override:field('boolean')},[])})),
 {name:'clus_tool_schema',annotations:ro,inputSchema:schema({names:{type:'array',items:field('string')}})},
 {name:'task_status',annotations:ro,inputSchema:schema({idempotency_key:field('string'),tool:field('string'),include_results:field('boolean')})},
 {name:'nhc',annotations:ro,inputSchema:schema({nodes:field('string'),protocol:{type:'string',enum:['ssh']},sync:field('boolean')})},
 ...['business_probe','scheduler_probe'].map(name=>({name,annotations:ro,inputSchema:schema({nodes:field('string'),sync:field('boolean')}),outputSchema:c.untyped?undefined:schema({contract:{type:'string',const:name==='business_probe'?'cluskit_serving_probe_v1':'cluskit_serving_scheduler_v1'},objectRef:field('string'),physicalKey:field('string'),observedAt:field('integer'),...name==='business_probe'?{healthy:field('boolean')}:{serving:field('boolean'),drained:field('boolean'),state:field('string')}})}))
]}
const pending=new Map()
function execute(q,released=false){const {name,arguments:a}=q.params,c=read(),all=jobs(),record={name,args:a,at:Date.now()};if(!released)appendFileSync(logFile,JSON.stringify(record)+'\n')
 let data,isError=false
 if(name==='clus_tool_schema')data={tools:a.names.map(n=>tools().find(t=>t.name===n))}
 else if(name==='nhc'){
  if(c.holdNhc){pending.set(q.id,q);return}
  const nodes=a.nodes.split(','),bad=c.nhcHealth==='unhealthy',health=bad?'unhealthy':'healthy'
  data={task_id:'nhc-'+sha(JSON.stringify([q.id,a])).slice(0,20),state:bad?'FAILED':'COMPLETE',mode:'sync',terminal:true,total:nodes.length,succeeded:bad?0:nodes.length,failed:bad?nodes.length:0,canceled:0,command_results:nodes.map(node=>({node,state:bad?'failed':'succeeded',code:bad?1:0,data:{health,source:'nhc',protocol:'ssh',exit_code:bad?1:0,truncated:false}}))};isError=bad
 }else if(name==='clusops_online'||name==='clusops_offline'){
  if(!a.idempotency_key||a.sync!==false||a.bypart!==false||a.force!==false||a.override!==false||a.nodes.includes(','))throw Error('invalid simulator scope')
  if(all[a.idempotency_key])throw Error('duplicate external Start prohibited')
  const job={key:a.idempotency_key,tool:name,node:a.nodes,job:'serving-'+sha(a.idempotency_key).slice(0,20),generation:sha(a.idempotency_key).slice(0,32),applied:name==='clusops_online'}
  all[a.idempotency_key]=job;writeFileSync(jobsFile,JSON.stringify(all),{mode:0o600})
  if(c.unknownStart?.includes(a.nodes)){isError=true;data={reason:'fixture_start_ack_lost'}}
  else data={idempotency_key:job.key,tool:name,task_id:job.job,state:'RUNNING',mode:'async'}
 }else if(name==='task_status'){
  const job=all[a.idempotency_key]
  if(!job)data={found:false,idempotency_key:a.idempotency_key,tool:a.tool,state:'NOT_FOUND'}
  else if(a.tool!==job.tool)throw Error('original tool changed')
  else{const unknown=c.unknownLookup?.includes(job.node),failed=c.failOnline?.includes(job.node)&&job.tool==='clusops_online';data={found:true,idempotency_key:job.key,tool:job.tool,task_id:job.job,state:unknown?'RUNNING':failed?'FAILED':'COMPLETE',...unknown?{}:{remote_execution_state:'EXITED',remote_exit_verified:true,remote_exit_generation:job.generation}}}
 }else if(name==='business_probe'||name==='scheduler_probe'){
  const target=c.nodes?.[a.nodes];if(!target)throw Error('unregistered simulator member')
  const latest=Object.values(all).filter(j=>j.node===a.nodes).at(-1),serving=c.servingByNode?.[a.nodes]??latest?.applied??false
  data={contract:name==='business_probe'?'cluskit_serving_probe_v1':'cluskit_serving_scheduler_v1',objectRef:target.objectRef,physicalKey:c.wrongIdentity?'wrong-physical':target.physicalKey,observedAt:(c.now??Date.now())+(c.future?60000:0)+(name==='scheduler_probe'?(c.schedulerObservedOffset??0):(c.probeObservedOffset??0)),...name==='business_probe'?{healthy:c.unhealthyProbe?.includes(a.nodes)!==true}:{serving,drained:!serving,state:serving?'IDLE':'DRAINED'}}
 }else throw Error('unknown simulator tool')
 return {_meta:{'io.modelcontextprotocol/serverInfo':server},content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,...isError?{isError:true}:{}}
}
function reply(q,result){const raw=JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n';if(q.method==='tools/call')appendFileSync(logFile+'.responses.jsonl',raw);process.stdout.write(raw)}
const input=createInterface({input:process.stdin})
input.on('line',line=>{const q=JSON.parse(line);if(q.id===undefined)return
 try{
  if(q.method==='initialize')return reply(q,{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:server})
  if(q.method==='tools/list')return reply(q,{tools:tools()})
  if(q.method==='ping')return reply(q,{})
  if(q.method==='tools/call'){const result=execute(q);if(result)reply(q,result);return}
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32601,message:'unknown'}})+'\n')
 }catch(e){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32602,message:e.message}})+'\n')}
})
const clock=setInterval(()=>{if(!pending.size||read().holdNhc)return;for(const [id,q]of pending){pending.delete(id);const result=execute(q,true);if(result)reply(q,result)}},10);clock.unref()
