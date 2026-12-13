import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {BenchProviderConfig} from '../../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
const fixture = [
 "import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'",
 "import {createHash} from 'node:crypto'",
 "import {basename,dirname,join} from 'node:path'",
 "import {createInterface} from 'node:readline'",
 "let checks=0;const nhc=basename(process.argv[1])==='clusconf', root=process.env.CLUS_TASK_DIR||join(dirname(dirname(dirname(process.argv[1]))),'tasks')",
 "const calllog=join(root,nhc?'nhc-calls.jsonl':'bench-calls.jsonl'), control=join(root,nhc?'nhc-control.json':'bench-control.json')",
 "const sha=x=>createHash('sha256').update(x).digest('hex'), record=x=>appendFileSync(calllog,JSON.stringify(x)+'\\n')",
 "const schema=(fields,optional=[])=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,{type:v}])),required:Object.keys(fields).filter(k=>!optional.includes(k))})",
 "const readonly={readOnlyHint:true,destructiveHint:false}",
 "const tools=nhc?[{name:'nhc',annotations:readonly,inputSchema:schema({nodes:'string',protocol:'string',sync:'boolean'})}]:[",
 " {name:'bench_run',annotations:{readOnlyHint:false,destructiveHint:true},inputSchema:schema({benchmark:'string',nodes:'string',protocol:'string',device:'string',mode:'string',fanout:'integer',sync:'boolean',idempotency_key:'string',percent:'number',iterations:'integer',group_size:'integer'},['percent','iterations','group_size'])},",
 " {name:'task_status',annotations:readonly,inputSchema:schema({tool:'string',idempotency_key:'string',include_results:'boolean',task_id:'string'},['task_id','include_results'])},",
 " {name:'task_stream',annotations:readonly,inputSchema:schema({task_id:'string',from_seq:'integer',event_filter:'string',limit:'integer',wait_ms:'integer'},['event_filter','limit','wait_ms'])}]",
 "const rawLog=Buffer.from('WR00L2C2 1024 256 1 1 0.12 5.961e+00\\n||Ax-b||_oo = 1.0e-10 ...... PASSED\\n')",
 "createInterface({input:process.stdin}).on('line',line=>{",
 " const {id,method,params}=JSON.parse(line);if(id===undefined)return",
 " const out=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')",
 " const err=(code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\\n')",
 " const content=(structuredContent,isError=false)=>out({resultType:'complete',content:[{type:'text',text:'sealed fixture receipt'}],structuredContent,isError})",
 " if(method==='initialize')return err(-32601,'use modern discovery')",
 " if(params?._meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return err(-32602,'missing modern metadata')",
 " if(method==='server/discover')return out({resultType:'complete',supportedVersions:['2026-07-28'],ttlMs:0,cacheScope:'private',capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:nhc?'clusconf':'clusbench',version:'0.0.0-g4-fixture'}}})",
 " if(method==='tools/list')return out({resultType:'complete',ttlMs:0,cacheScope:'private',tools})",
 " if(method!=='tools/call')return err(-32601,'unknown method')",
 " const {name,arguments:args}=params;record({name,args})",
 " const mode=existsSync(control)?JSON.parse(readFileSync(control)):{}",
 " if(nhc){",
 "  if(name!=='nhc'||args.sync!==true||args.protocol!=='ssh')return err(-32602,'expected independent NHC')",
 "  const addrs=args.nodes.split(','), health=mode.health??'healthy', success=health==='healthy'",
 "  return content({mode:'sync',terminal:true,task_id:'nhc-'+sha(JSON.stringify([process.pid,++checks,args])).slice(0,16),state:success?'COMPLETE':'FAILED',total:addrs.length,succeeded:success?addrs.length:0,failed:success?0:addrs.length,canceled:0,command_results:addrs.map(node=>({node,state:success?'succeeded':'failed',code:success?0:1,data:{health,source:'nhc',protocol:'ssh',exit_code:success?0:1,truncated:false}}))},!success)",
 " }",
 " if(name==='bench_run'){",
 "  if(args.sync!==false||!args.idempotency_key)return err(-32602,'expected asynchronously persisted benchmark')",
 "  const generation=sha(args.idempotency_key).slice(0,32), tid='bench-'+generation, dest=join(root,tid), filepath=join(root,tid+'.json')",
 "  if(existsSync(filepath))return err(-32602,'duplicate benchmark must not occur')",
 "  const nodes=args.nodes.split(','), events=[], sealed={}",
 "  mkdirSync(join(dest,'.state'),{mode:0o700,recursive:true})",
 "  for(let i=0;i<nodes.length;i++){",
 "   const node=nodes[i], seq=i+1, stamp=new Date().toISOString(), path='hpl-'+seq+'.log'",
 "   events.push({event:'result',seq,ts:stamp,task_id:tid,main_id:tid,stage:'benchmark',node,state:'succeeded',data:{result_id:generation+':'+seq,benchmark:'hpl',item_index:0,step:1,metrics:{N:1024,NB:256,P:1,Q:1,Time:0.12,Rmax:0.005961,Residual:1e-10,Unit:'TFLOPS'},row:{benchmark:'hpl',item_index:0,node,device:'cpu',step:1,status:'succeeded',start_time:stamp,end_time:stamp}}})",
 "   sealed[path]={meta:{task_id:tid,generation:tid,protocol:'ssh',benchmark:'hpl',item:0,step:0,nodes:[node]},path,size:rawLog.length,sha256:sha(rawLog)}",
 "   writeFileSync(join(dest,path),rawLog,{mode:0o600})",
 "  }",
 "  writeFileSync(join(dest,'.state','benchmark-logs.json'),JSON.stringify(sealed),{mode:0o600})",
 "  writeFileSync(join(dest,'.state','bench-result-rows.json'),JSON.stringify({version:1,task_id:tid,generation,last_sequence:events.length,delivered_through:events.length}),{mode:0o600})",
 "  writeFileSync(filepath,JSON.stringify({tid,generation,events}),{mode:0o600})",
 "  if(mode.loseReply)process.exit(0)",
 "  return content({task_id:tid,state:'RUNNING',mode:'async'})",
 " }",
 " if(name==='task_status'&&(args.task_id||args.tool!=='bench_run'))return err(-32602,'only original-key lookup permitted')",
 " const rid=args.task_id||'bench-'+sha(args.idempotency_key).slice(0,32), path=join(root,rid+'.json')",
 " if(!existsSync(path))return content({found:false,state:'NOT_FOUND',idempotency_key:args.idempotency_key})",
 " const native=JSON.parse(readFileSync(path)), base={task_id:native.tid,state:'COMPLETE'}, tail=native.events.length+1",
 " if(name==='task_status')return content({...base,found:true,task_type:'BASE_BENCH',remote_exit_verified:true,remote_execution_state:'EXITED',remote_exit_generation:native.generation,results:args.include_results?native.events.slice(0,1):[],results_next_seq:2,results_complete:tail<=2})",
 " if(name==='task_stream'){const events=native.events.filter(e=>e.seq>=args.from_seq);return content({...base,events,count:events.length,next_seq:tail,terminal:true})}",
 " return err(-32602,'unexpected tool')",
 "})",
].join('\n')

// A kernel shebang splits "DeepSeek Harness Next.app" at the first space.
// The shell execs the exact test runtime; Node sees the exec as a comment.
// Keep argv[1] intact: the same witness serves clusbench and clusconf.
export function writeNodeWitness(bin:string,source:string){
 const executable="'"+process.execPath.replaceAll("'","'\\''")+"'"
 writeFileSync(bin,`#!/bin/sh\n':' //; exec ${executable} "$0" "$@"\n`+source,{mode:0o700})
}

export function provision(home:string){
 const dirs={root:join(home,'install'),tasks:join(home,'tasks'),logs:join(home,'logs')}
 for(const path of [join(dirs.root,'bin'),dirs.tasks,dirs.logs])mkdirSync(path,{recursive:true,mode:0o700})
 const bench=join(dirs.root,'bin','clusbench'),nhc=join(dirs.root,'bin','clusconf'),cfg=join(home,'cluskit.yaml')
 for(const bin of [bench,nhc])writeNodeWitness(bin,fixture)
 writeFileSync(cfg,'{}',{mode:0o600})
 const source:BenchProviderConfig={type:'stdio',command:bench,env:{CLUS_ROOT:dirs.root,CLUS_TASK_DIR:dirs.tasks,CLUSKIT_LOG_DIR:dirs.logs,CLUS_CONFIG_FILE:cfg}}
 return {...dirs,source,nhc,mode:(value:object)=>writeFileSync(join(dirs.tasks,'bench-control.json'),JSON.stringify(value),{mode:0o600}),nhcMode:(value:object)=>writeFileSync(join(dirs.tasks,'nhc-control.json'),JSON.stringify(value),{mode:0o600})}
}
