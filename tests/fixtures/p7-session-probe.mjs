import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
const require=createRequire(import.meta.url),dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json')),
 load=name=>import(pathToFileURL(base.resolve(name)).href)
const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context()
await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(process.env.DSH_HOME,'sessions'),compression:'none'})
let handle
try{
 handle=await ctx.sessionPersistence.open(process.argv[2],process.argv[3]??'read')
 const read=await handle.read()
 const originalQuestion=process.argv[4]==='check-fixture-question'?read.events.some(e=>{
  if(e.type!=='tool/call'||e.data.name!=='assistant_worker_question')return false
  const q=JSON.parse(e.data.arguments)
  return q.requestKey==='t11-question'&&q.prompt==='请确认所需成果。'&&JSON.stringify(q.options)==='["继续","等待"]'
 }):undefined
 console.log(JSON.stringify({state:'probe',acquired:true,count:read.events.length,types:read.events.map(e=>e.type),originalQuestion}))
}catch(e){console.log(JSON.stringify({state:'probe',acquired:false,error:e.name}))}
finally{await handle?.close();await ctx.fiber.dispose()}
