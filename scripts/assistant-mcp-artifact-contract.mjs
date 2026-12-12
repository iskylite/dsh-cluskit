/** Bounded formal-205 read window: three local history rows, one completed
 * benchmark, one event page and one artifact page. Never submits a job.
 * Saves structural evidence and hashes, not log/config/credential contents. */
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'

const args=process.argv.slice(2)
if(args.length!==3||args[0]!=='--read-only'||args[1]!=='--out'||!args[2])throw Error('Use --read-only --out FILE')
const out=resolve(args[2]);if(existsSync(out))throw Error('Never overwrite original evidence')
const privateRoot=join(homedir(),'.codex/private-infra/x40')
readFileSync(join(privateRoot,'connection.md'),'utf8')
const password=readFileSync(join(privateRoot,'root-password'),'utf8').trim()
if(!password)throw Error('Private authentication unavailable')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
function shape(value,depth=0){
 if(depth>6)return {type:'depth_limit'}
 if(value===null)return {type:'null'}
 if(typeof value==='string')return {type:'string',bytes:Buffer.byteLength(value),sha256:sha(value)}
 if(typeof value==='number'||typeof value==='boolean')return {type:typeof value,value}
 if(Array.isArray(value))return {type:'array',length:value.length,items:value.slice(0,3).map(item=>shape(item,depth+1))}
 if(object(value))return {type:'object',properties:Object.fromEntries(Object.entries(value).map(([key,item])=>[key,shape(item,depth+1)]))}
 return {type:'unknown'}
}
const evidence={version:1,at:new Date().toISOString(),scope:'Formal205 existing completed-task contract inspection only; no original Operation binding or quality proof; no job/model/config export',calls:[]}
let client
try{
 const {openClient}=await import('../packages/plugin-ops-mcp/dist/transport.js')
 const endpoint=host=>({host,port:22,username:'root',auth:'password',hostKeyCheck:false})
 client=await openClient({transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',args:[],target:endpoint('10.2.209.205'),jump:endpoint('10.2.209.202')},{targetPassword:password,jumpPassword:password},AbortSignal.timeout(45000),()=>{})
 const list=await client.request({method:'tools/list',params:{}},{signal:AbortSignal.timeout(15000),timeout:15000})
 for(const name of ['task_list','task_status','task_stream','task_artifacts']){
  const tool=list.tools.find(tool=>tool.name===name)
  if(!tool||tool.annotations?.readOnlyHint!==true||tool.annotations?.destructiveHint===true)throw Error('Known read contract unavailable')
 }
 async function call(name,parameters){
  const row={name,parameters};evidence.calls.push(row)
  const result=await client.request({method:'tools/call',params:{name,arguments:parameters}},{signal:AbortSignal.timeout(20000),timeout:20000})
  const raw=JSON.stringify(result);if(Buffer.byteLength(raw)>2*1024*1024)throw Error('Response byte ceiling')
  const body=result.structuredContent
  Object.assign(row,{status:result.isError===true?'tool_error':'received',responseBytes:Buffer.byteLength(raw),responseSha256:sha(raw),serverInfo:result._meta?.['io.modelcontextprotocol/serverInfo'],structure:shape(body)})
  if(result.isError===true||!object(body))throw Error('Read did not return successful structured data')
  return body
 }
 const history=await call('task_list',{status:'all',limit:3})
 if(!Array.isArray(history.tasks)||history.tasks.length>3)throw Error('Unexpected task_list shape or bound')
 evidence.listed=history.tasks.map(row=>({taskId:row.task_id,status:row.status,taskType:row.task_type}))
 const selected=history.tasks.find(row=>typeof row.task_id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u.test(row.task_id)&&
  /^(COMPLETE|COMPLETED)$/iu.test(String(row.status??row.state))&&/BENCH/iu.test(String(row.task_type)))
 if(!selected){evidence.status='no_suitable_completed_sample'}
 else{
  evidence.taskId=selected.task_id
  const originalKey=selected.idempotency_key
  if(typeof originalKey==='string'&&originalKey.length){
   await call('task_status',{tool:'bench_run',idempotency_key:originalKey,include_results:false})
  }else evidence.statusLookupSkipped='task_list does not expose original key; no task_id-only status query'
  const events=await call('task_stream',{task_id:selected.task_id,from_seq:1,limit:20,wait_ms:0})
  if(events.task_id!==selected.task_id||!Array.isArray(events.events)||events.events.length>20)throw Error('Unexpected event page identity or bound')
  const node=events.events.map(event=>event.node).find(value=>typeof value==='string'&&/^[A-Za-z0-9_.:@+-]{1,200}$/u.test(value))
  const artifact=await call('task_artifacts',{task_id:selected.task_id,kind:'node_log',offset:0,limit:8,...node?{node}:{}})
  if(artifact.task_id!==selected.task_id||artifact.kind!=='node_log'||artifact.offset!==0||artifact.limit!==8)throw Error('Unexpected artifact identity or page')
  evidence.artifact={source:artifact.source,lines:Array.isArray(artifact.lines)?artifact.lines.length:null,records:Array.isArray(artifact.records)?artifact.records.length:null,total:artifact.total,hasMore:artifact.has_more}
  evidence.status='observed_completed_sample'
 }
}catch(error){evidence.status='failed';evidence.error=error instanceof Error?error.message:'Read failed'}
finally{
 try{await client?.close();evidence.clientClosed=true}catch{evidence.clientClosed=false;evidence.status='failed';evidence.error='Client cleanup failed'}
 evidence.finishedAt=new Date().toISOString()
 const safe=JSON.stringify(evidence,null,2).split(password).join('[REDACTED]')+'\n'
 writeFileSync(out,safe,{mode:0o600,flag:'wx'})
 console.log(JSON.stringify({status:evidence.status,calls:evidence.calls.map(row=>row.name),artifact:evidence.artifact,clientClosed:evidence.clientClosed,evidence:out}))
 if(evidence.status==='failed')process.exitCode=1
}
