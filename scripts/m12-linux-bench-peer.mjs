#!/usr/local/bin/node
// Deterministic local Cluskit2-MCP wire fixture. No SSH, network, binaries or GPU calls.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const root=process.env.CLUS_TASK_DIR
const hash=s=>createHash('sha256').update(s).digest('hex')
const stateFor=id=>join(root,id+'.json')
const ro={readOnlyHint:true,destructiveHint:false}
const schema=(properties,optional=[])=>({type:'object',additionalProperties:false,
  properties:Object.fromEntries(Object.entries(properties).map(([key,type])=>[key,{type}])),
  required:Object.keys(properties).filter(k=>!optional.includes(k)),
})
const tools=[
  {name:'bench_run',annotations:{readOnlyHint:false,destructiveHint:true},inputSchema:schema({benchmark:'string',nodes:'string',
    protocol:'string',device:'string',mode:'string',fanout:'integer',sync:'boolean',idempotency_key:'string',percent:'number',iterations:'integer',group_size:'integer'},['percent','iterations','group_size'])},
  {name:'task_status',annotations:ro,inputSchema:schema({tool:'string',idempotency_key:'string',include_results:'boolean',task_id:'string'},['task_id','include_results'])},
  {name:'task_stream',annotations:ro,inputSchema:schema({task_id:'string',from_seq:'integer',event_filter:'string',limit:'integer',wait_ms:'integer'},['event_filter','limit','wait_ms'])},
]
const read=id=>JSON.parse(readFileSync(stateFor(id),'utf8'))
const log=Buffer.from('WR00L2C2 1024 256 1 1 0.12 5.961e+00\n||Ax-b||_oo = 1.0e-10 ...... PASSED\n')
const complete=()=>existsSync(join(root,'finish-after-browser-close'))
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line)
  if(id===undefined)return
  const emit=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...value})+'\n')
  const ok=result=>emit({result})
  const bad=(code,message)=>emit({error:{code,message}})
  const content=structuredContent=>ok({resultType:'complete',content:[{type:'text',text:'isolated deterministic Linux fixture'}],structuredContent})
  if(method==='initialize')return bad(-32601,'use modern discovery')
  if(params?._meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return bad(-32602,'missing modern metadata')
  if(method==='server/discover')return ok({resultType:'complete',supportedVersions:['2026-07-28'],ttlMs:0,cacheScope:'private',capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'clusbench-linux-fixture',version:'0.0.0-m12'}}})
  if(method==='tools/list')return ok({resultType:'complete',ttlMs:0,cacheScope:'private',tools})
  if(method!=='tools/call')return bad(-32601,'unknown operation')
  const {name,arguments:args}=params
  appendFileSync(join(root,'calls.jsonl'),JSON.stringify({name,args})+'\n')
  if(name==='bench_run'){
    if(args.sync!==false||args.protocol!=='ssh'||args.nodes!=='192.0.2.71'||args.benchmark!=='hpl')return bad(-32602,'isolated expected workload only')
    const generation=hash(args.idempotency_key).slice(0,32),tid='bench-'+generation,dir=join(root,tid)
    if(existsSync(stateFor(tid)))return bad(-32602,'must not submit twice')
    mkdirSync(join(dir,'.state'),{mode:0o700,recursive:true})
    const stamp=new Date().toISOString(),result={event:'result',seq:1,ts:stamp,task_id:tid,main_id:tid,stage:'benchmark',node:args.nodes,state:'succeeded',
      data:{result_id:generation+':1',benchmark:'hpl',item_index:0,step:1,metrics:{N:1024,NB:256,P:1,Q:1,Time:0.12,Rmax:0.005961,Residual:1e-10,Unit:'TFLOPS'},
      row:{benchmark:'hpl',item_index:0,node:args.nodes,device:'cpu',step:1,status:'succeeded',start_time:stamp,end_time:stamp}}}
    const file='hpl-1.log'
    writeFileSync(join(dir,file),log,{mode:0o600})
    writeFileSync(join(dir,'.state','benchmark-logs.json'),JSON.stringify({[file]:{meta:{task_id:tid,generation:tid,protocol:'ssh',benchmark:'hpl',item:0,step:0,nodes:[args.nodes]},path:file,size:log.length,sha256:hash(log)}}),{mode:0o600})
    writeFileSync(join(dir,'.state','bench-result-rows.json'),JSON.stringify({version:1,task_id:tid,generation,last_sequence:1,delivered_through:1}),{mode:0o600})
    writeFileSync(stateFor(tid),JSON.stringify({tid,generation,result}),{mode:0o600})
    return content({task_id:tid,state:'RUNNING',mode:'async'})
  }
  if(name==='task_status'){
    if(args.task_id||args.tool!=='bench_run'||!args.idempotency_key)return bad(-32602,'lookup needs the exact original request key')
    const tid='bench-'+hash(args.idempotency_key).slice(0,32)
    if(!existsSync(stateFor(tid)))return content({state:'NOT_FOUND',found:false})
    const stored=read(tid)
    if(!complete())return content({task_type:'BASE_BENCH',task_id:tid,found:true,state:'RUNNING'})
    return content({task_type:'BASE_BENCH',task_id:tid,found:true,state:'COMPLETE',remote_exit_verified:true,
      remote_execution_state:'EXITED',remote_exit_generation:stored.generation,results:args.include_results?[stored.result]:[],results_next_seq:2,results_complete:true})
  }
  if(name==='task_stream'){
    if(typeof args.task_id!=='string'||!/^bench-[a-f0-9]{32}$/.test(args.task_id)||!existsSync(stateFor(args.task_id)))return bad(-32602,'unknown isolated run')
    const events=complete()&&args.from_seq<=1?[read(args.task_id).result]:[]
    return content({task_id:args.task_id,state:complete()?'COMPLETE':'RUNNING',events,next_seq:events.length?2:args.from_seq,terminal:complete()})
  }
  return bad(-32602,'unknown isolated tool')
})
