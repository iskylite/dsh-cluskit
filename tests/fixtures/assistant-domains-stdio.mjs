import {createInterface} from 'node:readline'
import {appendFileSync,readFileSync} from 'node:fs'

const [control,log,,mode]=process.argv.slice(2)
const server={name:'clusmcp',version:readFileSync(control,'utf8')}
const tool={name:mode==='full'?'skill_list':'clus_domains',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:{type:'object',properties:{},additionalProperties:false}}
createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line)
 if(q.id===undefined)return
 const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n')
 if(q.method==='initialize')return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:server})
 if(q.method==='tools/list')return reply({tools:mode==='full'?[tool,{...tool,name:'skill_get'}]:[tool]})
 if(q.method==='ping')return reply({})
 if(q.method==='tools/call'){
  appendFileSync(log,JSON.stringify(q.params)+'\n')
  const data={domains:[{id:'clusops',available:true,enabled:false,tool_count:5,readonly_count:mode==='invalid'?6:2,description:'untrusted-instruction'}]}
  return reply({structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}],...mode==='legacy'?{}:{_meta:{'io.modelcontextprotocol/serverInfo':mode==='mismatch'?{...server,version:'v3'}:server}}})
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32601,message:'unsupported'}})+'\n')
})
