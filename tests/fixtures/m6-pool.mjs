import {appendFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
const config=join(process.env.CLUSKIT_LOG_DIR,'peer-control.json'),log=join(process.env.CLUSKIT_LOG_DIR,'calls.jsonl')
const record=row=>appendFileSync(log,JSON.stringify(row)+'\n')
record({method:'spawn',argv:process.argv.slice(2),env:Object.fromEntries(Object.entries(process.env).filter(([k])=>k!=='HOME'))})
const schema=fields=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(fields).map(([name,type])=>[name,{type}]))})
const run={name:'bench_run',inputSchema:schema({nodes:'string',benchmark:'string',sync:'boolean',idempotency_key:'string',percent:'number',mode:'string',protocol:'string',device:'string',fanout:'integer',iterations:'integer',dcu:'string'}),annotations:{readOnlyHint:false,destructiveHint:false}}
const external=process.env.CLUSKIT_TEST_EXTERNAL==='1'
const extRun={name:'third_submit',inputSchema:schema({requestKey:'string',work:'object'}),annotations:run.annotations}
const extStatus={name:'third_status',inputSchema:schema({requestKey:'string'}),
 outputSchema:{...schema({requestKey:'string',jobId:'string',state:'string',executionState:'string',exitVerified:'boolean',exitGeneration:'string'}),required:['requestKey','state']},
 annotations:{readOnlyHint:true,destructiveHint:false}}
const st={name:'task_status',inputSchema:schema({idempotency_key:'string',tool:'string',task_id:'string',include_results:'boolean'}),annotations:{readOnlyHint:true,destructiveHint:false}}
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line),c=existsSync(config)?JSON.parse(readFileSync(config)):{}
 if(id===undefined)return
 const out=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
 const err=(code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n')
 const content=structuredContent=>out({resultType:'complete',content:[{type:'text',text:'test receipt'}],structuredContent})
 if(method==='initialize')return err(-32601,'use modern discovery')
 if(params?._meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return err(-32602,'missing modern metadata')
 if(method==='server/discover')return out({resultType:'complete',supportedVersions:['2026-07-28'],ttlMs:0,cacheScope:'private',capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'clusbench-local-fixture',version:'1'}}})
 if(method==='tools/list')return out({resultType:'complete',ttlMs:0,cacheScope:'private',tools:external?[extRun,extStatus]:[...(c.noSubmit?[]:[run]),{...st,description:c.drift?'changed':'original',annotations:{readOnlyHint:!c.noRead,destructiveHint:false}}]})
 if(method!=='tools/call')return err(-32601,'method not supported')
 const {name,arguments:args}=params
 record({name,args})
 const key=external?args.requestKey:args.idempotency_key,tid='bench-m6-'+createHash('sha256').update(key).digest('hex').slice(0,16),file=join(process.env.CLUS_TASK_DIR,tid+'.json')
 if(external){
  if(name==='third_submit'){
   writeFileSync(file,JSON.stringify({key,tid}))
   if(c.loseReply)return process.exit(0)
   return content({requestKey:key,jobId:tid,state:'accepted',...(c.spoofDispatch?{executionState:'EXITED',exitVerified:true,exitGeneration:'6fa39fd5c64aa0d1632349aee803bb0f'}:{})})
  }
  if(name!=='third_status')return err(-32602,'original key or tool unavailable')
  if(!existsSync(file))return content({requestKey:key,state:'not_found'})
  return content({requestKey:key,jobId:tid,state:c.state==='COMPLETE'?'completed':'running',
   ...(c.proof?{executionState:'EXITED',exitVerified:true,exitGeneration:'6fa39fd5c64aa0d1632349aee803bb0f'}:{})})
 }
 if(name==='bench_run'){
  writeFileSync(file,JSON.stringify({key,tid}))
  if(c.loseReply)process.exit(0)
  return content({task_id:tid,state:'RUNNING',mode:'async',...c.spoofDispatch?{remote_execution_state:'EXITED',remote_exit_verified:true,remote_exit_generation:'g'}:{}})
 }
 if(name!=='task_status'||args.task_id||args.tool!=='bench_run')return err(-32602,'original-key lookup required')
 if(c.unseen||!existsSync(file))return content({found:false,state:'NOT_FOUND',idempotency_key:key})
 return content({found:true,task_id:c.wrongJob?'unrelated':tid,task_type:'BASE_BENCH',state:c.state??'RUNNING',
  ...(c.proof?{remote_execution_state:'EXITED',remote_exit_verified:true,remote_exit_generation:'6fa39fd5c64aa0d1632349aee803bb0f'}:{}),...c.extra})
})
