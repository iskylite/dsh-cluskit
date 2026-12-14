// Loaded only by the isolated Playwright host. Connect two independently
// controlled producers to its own stream registry. No test endpoint, RPC or
// special cases are installed in the shipping plugin.
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {watch,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs'
import {randomUUID} from 'node:crypto'

const home=process.env.DSH_HOME
if(!home||home!==process.env.CLUSKIT_STREAM_TEST_HOME)throw Error('expected isolated stream profile')
const plugin=new URL('../../packages/plugin-ops-ui/dist/index.js',import.meta.url).href
registerHooks({load(url,context,next){
 if(url!==plugin)return next(url,context)
 // Wrap the package entry point, leaving its implementation intact.
 return {format:'module',shortCircuit:true,source:`
   export * from '${plugin}?original'
   import {apply as original} from '${plugin}?original'
   import {observe} from '${import.meta.url}'
   export async function apply(ctx){await original(ctx);observe(ctx)}
 `}
}})

export function observe(ctx){
 const db=ctx.cluskitDb,channels=new Map()
 async function handle({op,label,text}){
  const {assistantStreams}=await import('../../packages/plugin-ops-ui/dist/assistant-streams.js')
  const sessionId=db.assistantIdentity.current().displaySessionId
  let channel=channels.get(label)
  if(!channel){
   if(op!=='append')throw Error('missing test source')
   const messageId=randomUUID()
   const writer=assistantStreams(db).begin({sessionId,messageId,attemptId:randomUUID(),label})
   channel={writer,messageId,content:''}
   channels.set(label,channel)
  }
  const {writer,messageId}=channel
  if(op==='append'){
   writer.append(text)
   channel.content+=text
  }else if(op==='finish'){
   if(!channel.finished)db.writeTx(tx=>{
    const {input_id}=tx.prepare("SELECT input_id FROM assistant_projection_outbox WHERE session_id=? AND kind='input' ORDER BY rowid DESC LIMIT 1").get(sessionId)
    tx.prepare("INSERT INTO assistant_projection_outbox(projection_id,session_id,input_id,message_id,kind,content,created_at) VALUES(?,?,?,?,'reply',?,?)")
      .run(randomUUID(),sessionId,input_id,messageId,label?'「'+label+'」'+channel.content:channel.content,Date.now())
   })
   channel.finished=true
   writer.finish()
   await ctx.cluskitUi.admission.project(sessionId)
  }else if(op==='cancel')writer.cancel()
  else throw Error('unknown test command')
  return messageId
 }
 const watcher=watch(home,async(_,file)=>{
  if(!/^stream-[\da-f-]+\.request$/.test(file))return
  const path=join(home,file)
  let command
  try{command=readFileSync(path,'utf8');unlinkSync(path)}catch{return}
  let response
  try{response={id:await handle(JSON.parse(command))}}catch(err){response={error:String(err)}}
  writeFileSync(path+'.tmp',JSON.stringify(response),{mode:0o600})
  renameSync(path+'.tmp',path+'.done')
 })
 watcher.unref()
 ctx.effect(()=>()=>watcher.close())
}
