import {createInterface} from 'node:readline'
const tool={name:'gather_node',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:{type:'object',properties:{node:{type:'string'}},required:['node'],additionalProperties:false}}
createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line)
 if(q.id===undefined)return
 const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n')
 if(q.method==='initialize')return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'gather-fixture',version:'1'}})
 if(q.method==='tools/list')return reply({tools:[tool]})
 if(q.method==='ping')return reply({})
 if(q.method==='tools/call'&&q.params.name===tool.name&&q.params.arguments.node==='node:e2e-seed'){
  const values={os_kernel_version:'5.10.134',selinux_status:process.argv[2]}
  return reply({content:[{type:'text',text:JSON.stringify({values})}]})
 }
 reply({isError:true,content:[{type:'text',text:'unexpected target'}]})
})
