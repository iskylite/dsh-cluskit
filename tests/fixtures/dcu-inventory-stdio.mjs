import {appendFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const control=process.env.DSH_G3_CONTROL, log=process.env.DSH_G3_LOG, provider=process.env.DSH_G3_PROVIDER
const get=()=>JSON.parse(readFileSync(control,'utf8'))
const remote='discover-g3-abc'
const schema=(keys,required=[])=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,{type:v,...(v==='array'?{items:{type:'string'}}:{})}])),required})
const info=JSON.parse(readFileSync(new URL('./bench-info-48-schema.json',import.meta.url),'utf8'))
const definitions=[
 {name:'scan_hosts',inputSchema:schema({targets:'array'},['targets'])},
 {name:'discover',inputSchema:schema({protocol:'string',nodes:'string',ip_range:'array',bmc_range:'array',bmc_map:'array',idempotency_key:'string',sync:'boolean'},['protocol','idempotency_key','sync'])},
 {name:'task_status',inputSchema:schema({task_id:'string',idempotency_key:'string',tool:'string',include_results:'boolean'})},
 {name:'task_stream',inputSchema:schema({task_id:'string',from_seq:'integer',limit:'integer',wait_ms:'integer',event_filter:'string'},['task_id','from_seq'])}
]
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
 const err=(code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n')
 const content=structuredContent=>send({resultType:'complete',content:[{type:'text',text:'fixture'}],structuredContent})
 if(id===undefined)return
 if(method==='initialize')return err(-32601,'initialize unsupported')
 const meta=params?._meta
 if(meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return err(-32602,'missing modern metadata')
 if(method==='server/discover')return send({resultType:'complete',supportedVersions:['2026-07-28'],cacheScope:'private',ttlMs:0,capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'clusmcp',version:'1'}}})
 if(method==='tools/list')return send({resultType:'complete',ttlMs:0,cacheScope:'private',tools:[info,...definitions.map(t=>({...t,description:get().drift===t.name?'changed':'fixture native '+t.name,annotations:{readOnlyHint:get().denied!==t.name,destructiveHint:false}}))]})
 if(method!=='tools/call')return
 const {name,arguments:a}=params,c=get()
 appendFileSync(log,JSON.stringify({name,args:a})+'\n')
 if(name==='bench_info'){
  if(c.mode==='drop')return process.exit(0)
  const info={device:'dcu',model:'BW1300_LC',sockets:4,vendor:'fixture',frequency:1300}
  const item={node:c.mode==='mismatch'?'192.0.2.9':a.nodes,state:'succeeded',code:0,data:{device_info:info,topology:info,cli_task_id:'bench-info-1'}}
  return content({task_id:'bench-info-1',mode:'sync',state:'COMPLETE',terminal:true,
   total:1,succeeded:c.mode==='contradiction'?0:1,failed:0,skipped:0,canceled:0,running:0,command_results:[item],partial_results:c.mode==='partial'})
 }
 if(name==='discover'){
   writeFileSync(provider,JSON.stringify({request:a.idempotency_key,target:a.nodes??'192.0.2.8'}))
   if(c.loseAccept){process.exit(0);return}
   return content({task_id:remote,state:'QUEUED'})
 }
 const valid=existsSync(provider)?JSON.parse(readFileSync(provider,'utf8')):undefined
 if(c.unknown||!valid||a.task_id!==remote&&a.idempotency_key!==valid.request)return content({found:false,state:'NOT_FOUND'})
 if(name==='task_status'&&c.running)return content({task_id:remote,found:true,state:'RUNNING'})
 const state=c.fail?'FAILED':'COMPLETE'
 const addr=valid.target
 const row={target:addr,status:'succeeded',observed_at:new Date().toISOString(),
  ssh:{address:addr,hostname:'p2c5',node_type:'superpod_compute',serial:'HOST-10',os:'fixture',kernel:'5.10.0'}}
 const item={kind:'result',seq:1,node:addr,state:'succeeded',code:0,data:{asset_discovery:row}}
 const summary={kind:'summary',seq:2,state:'COMPLETE',data:{task_id:remote,discovery_outcome:'complete',total:1,succeeded:1,command_results:[item]}}
 if(name==='task_status')return content({task_id:remote,found:true,state,results:[item,summary],results_complete:true,results_next_seq:3})
 if(name==='task_stream')return content({task_id:remote,state,events:[item,summary],terminal:true,next_seq:3})
})
