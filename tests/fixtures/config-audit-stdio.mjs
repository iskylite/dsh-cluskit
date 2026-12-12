import {createInterface} from 'node:readline'
import {appendFileSync,readFileSync} from 'node:fs'
const [control,wire,mode]=process.argv.slice(2)
const schema=(properties)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const field=type=>({type})
const contract='cluskit_configuration_versions_v1',serverInfo={name:'clusmcp',version:'config-audit-fixture-v1'}
const versions=schema({'dtk.version':field('string')})
if(mode==='--per-node')versions.properties['kernel.version']=field('string')
const tool={name:'read_versions',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:schema({nodes:field('string'),sync:field('boolean')}),
 outputSchema:schema({contract:{type:'string',const:contract},objectRef:field('string'),physicalKey:field('string'),observedAt:field('integer'),versions})}
createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line)
 if(q.id===undefined)return
 const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n')
 if(q.method==='initialize')return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo})
 if(q.method==='tools/list')return reply({tools:[tool],_meta:{'io.modelcontextprotocol/serverInfo':serverInfo}})
 if(q.method==='ping')return reply({})
 if(q.method==='tools/call'){
  const {name,arguments:args}=q.params,address=args.nodes
  if(name!==tool.name||args.sync!==true||!['192.0.2.1','192.0.2.2'].includes(address))throw Error('wrong fixture read scope')
  appendFileSync(wire,JSON.stringify({name,args})+'\n')
  const config=JSON.parse(readFileSync(control,'utf8')),node=address.endsWith('1')?'a':'b'
  const data=(mode==='--per-node'?config.receipts?.[node]:config.receipt)??{contract,objectRef:'node-'+node,physicalKey:config.wrongNode===node?'replaced':'physical:'+node,observedAt:9500,versions:{'dtk.version':node==='a'?'26.10':'26.04'}}
  return reply({_meta:{'io.modelcontextprotocol/serverInfo':serverInfo},content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,...config.offline===node?{isError:true}:{}})
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32601,message:'unknown'}})+'\n')
})
