import { createInterface } from 'node:readline'
// A disposable MCP peer for the wire transport only; no external commands or network.
const input=createInterface({input:process.stdin})
for await(const line of input){
 const req=JSON.parse(line);if(req.id===undefined)continue
 let result
 if(req.method==='initialize')result={protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:true}},serverInfo:{name:'loopback-fixture',version:'1'}}
 else if(req.method==='tools/list')result={tools:[{name:'inspect',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}]}
 else if(req.method==='tools/call')result={content:[{type:'text',text:JSON.stringify({argv:process.argv.slice(2),env:Object.keys(process.env).sort()})}]}
 else {console.log(JSON.stringify({jsonrpc:'2.0',id:req.id,error:{code:-32601,message:'unsupported method'}}));continue}
 console.log(JSON.stringify({jsonrpc:'2.0',id:req.id,result}))
 if(req.method==='tools/list'&&process.argv.includes('catalog-event'))console.log(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'}))
}
