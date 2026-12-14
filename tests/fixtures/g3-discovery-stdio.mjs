import {appendFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const control=process.env.DSH_G3_CONTROL, log=process.env.DSH_G3_LOG, provider=process.env.DSH_G3_PROVIDER
const get=()=>JSON.parse(readFileSync(control,'utf8'))
const remote='discover-g3-abc'
const schema=(keys,required=[])=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,{type:v,...(v==='array'?{items:{type:'string'}}:{})}])),required})
const definitions=[
 {name:'scan_hosts',inputSchema:schema({targets:'array'},['targets'])},
 {name:'discover',inputSchema:schema({protocol:'string',nodes:'string',ip_range:'array',bmc_range:'array',bmc_map:'array',idempotency_key:'string',sync:'boolean'},['protocol','idempotency_key','sync'])},
 {name:'task_status',inputSchema:schema({task_id:'string',idempotency_key:'string',tool:'string',include_results:'boolean'})},
 {name:'task_stream',inputSchema:schema({task_id:'string',from_seq:'integer',limit:'integer',wait_ms:'integer',event_filter:'string'},['task_id','from_seq'])}
]
const dsid='3b241101-e2bb-4255-8caf-4136c566a962'
const observed_at='2026-12-07T01:00:00Z'
function result(target){
 const c=get(),sample=c.observations===0?{}:c.macOnly?{ssh:{address:'192.0.2.8',hostname:'synthetic',node_type:'server',serial:'To Be Filled By O.E.M.',
 permanent_ethernet_macs:['00:11:22:33:44:11','00:11:22:33:44:12','00:11:22:33:44:13','00:11:22:33:44:14']}}:{ssh:{address:'192.0.2.8',hostname:'synthetic',node_type:'server',...c.uuidOnly?{uuid:dsid}:{serial:'G3-SERIAL-AC992'}},
 redfish:{address:'198.51.100.8',assets:[{kind:'manager',uuid:'9d09600d-e451-40d0-b6cf-cf2f2f279488'},{kind:'server',resource:'/redfish/v1/Systems/1',health:'OK',...c.uuidOnly?{uuid:dsid}:{serial:'G3-SERIAL-AC992'}}]},
 management_endpoint:'198.51.100.8'}
 return {kind:'result',seq:4,node:target,data:{asset_discovery:{target,observed_at,status:c.partial?'partial':'succeeded',...sample}}}
}
createInterface({input:process.stdin}).on('line',async line=>{
 const {id,method,params}=JSON.parse(line)
 const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
 const err=(code,message)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}})+'\n')
 const content=structuredContent=>send({resultType:'complete',content:[{type:'text',text:'fixture'}],structuredContent})
 if(id===undefined)return
 if(method==='initialize')return err(-32601,'initialize unsupported')
 const meta=params?._meta
 if(meta?.['io.modelcontextprotocol/protocolVersion']!=='2026-07-28')return err(-32602,'missing modern metadata')
 if(method==='server/discover')return send({resultType:'complete',supportedVersions:['2026-07-28'],cacheScope:'private',ttlMs:0,capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'fixture-native-clusconf',version:'1'}}})
 if(method==='tools/list')return send({resultType:'complete',ttlMs:0,cacheScope:'private',tools:definitions.map(t=>({...t,description:get().drift===t.name?'changed':'fixture native '+t.name,annotations:{readOnlyHint:get().denied!==t.name,destructiveHint:false}}))})
 if(method!=='tools/call')return
 const {name,arguments:a}=params,c=get()
 appendFileSync(log,JSON.stringify({name,args:a})+'\n')
 if(name==='scan_hosts'){
   if(c.fail)return send({resultType:'complete',isError:true,content:[{type:'text',text:'fixture failure'}]})
   return content({inventory:[{ip:'192.0.2.8',host:'synthetic',sn:'THIRD-PARTY-01'},{ip:'192.0.2.9',host:'other',sn:'THIRD-PARTY-02'}]})
 }
 if(name==='discover'){
   writeFileSync(provider,JSON.stringify({request:a.idempotency_key,target:a.nodes??'192.0.2.8'}))
   if(c.loseAccept){process.exit(0);return}
   return content({task_id:remote,state:'QUEUED'})
 }
 const valid=existsSync(provider)?JSON.parse(readFileSync(provider,'utf8')):undefined
 if(c.unknown||!valid||a.task_id!==remote&&a.idempotency_key!==valid.request)return content({found:false,state:'NOT_FOUND'})
 if(name==='task_status'&&c.singleCompute){
   const ip=valid.target,item={kind:'result',seq:1,node:ip,state:'succeeded',code:0,data:{asset_discovery:{
    target:ip,observed_at:new Date().toISOString(),status:'succeeded',
    ssh:{address:ip,hostname:'synthetic',node_type:'compute',serial:'G3-COMPUTE-01'}
   }}}
   const summary={kind:'summary',seq:2,state:'COMPLETE',data:{task_id:remote,discovery_outcome:'complete',total:1,succeeded:1,command_results:[item]}}
   return content({task_id:remote,found:true,state:'COMPLETE',results:[item,summary],results_complete:true})
 }
 if(name==='task_status'&&c.batch){
   // Keep the first result behind a test-owned gate until the UI has rendered the accepted request.
   if(c.holdBatch)for(let n=0;n<400&&!existsSync(control+'.release');n++)await new Promise(done=>setTimeout(done,25))
   const results=valid.target.split(',').map((target,i)=>({kind:'result',seq:4+i,node:target,data:{asset_discovery:{
    target,observed_at,status:'succeeded',ssh:{address:c.mismatch&&i===1?'192.0.2.72':target,hostname:'synthetic-'+(i+1),node_type:'server',serial:'G3-BATCH-AC99'+i}
   }}}))
   if(c.oneFailed){
     const item=results[1]
     item.state='failed'
     item.data.asset_discovery={target:item.node,status:'failed',observed_at,errors:{ssh:'fixture-unavailable'}}
   }
   const summary={kind:'summary',seq:4+results.length,data:{discovery_outcome:c.oneFailed?'partial':'complete',total:results.length,
    succeeded:c.oneFailed?1:results.length,...c.oneFailed?{failed:1,partial_results:true}:{}}}
   return content({task_id:remote,found:true,state:'COMPLETE',results:[...results,summary],results_complete:true})
 }
 if(name==='task_status'&&c.running)return content({task_id:remote,found:true,state:'RUNNING'})
 const state=c.fail?'FAILED':'COMPLETE'
 const summary={kind:'summary',seq:8,data:{discovery_outcome:c.fail?'failed':c.partial?'partial':'complete',total:1,succeeded:c.partial?0:1}}
 if(name==='task_status')return content({task_id:remote,found:true,state,results:c.multi?[result(valid.target)]:[result(valid.target),summary],results_complete:!c.multi,results_next_seq:5})
 if(name==='task_stream')return a.from_seq===5?content({task_id:remote,state,events:[],next_seq:8,terminal:false}):content({task_id:remote,state,events:[summary],next_seq:9,terminal:true})
})
