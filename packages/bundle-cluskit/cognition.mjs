/** Opt-in production DSH cognition host. No UI, root Agent, transport or scheduler fork. */
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {constants,openSync,closeSync,fstatSync,lstatSync,readFileSync,realpathSync} from 'node:fs'
import {dirname,join} from 'node:path'
import * as Rsi from '@cluskit/plugin-rsi-eval'
import {installAssistantCognition} from '@cluskit/plugin-ops-ui'

const require=createRequire(import.meta.url),web=createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json')),
 base=createRequire(web.resolve('@deepseek-ai/dsh-base/package.json')),load=name=>import(pathToFileURL(base.resolve(name)).href)
const yaml=await import(pathToFileURL(createRequire(require.resolve('@cluskit/plugin-rsi-eval/package.json')).resolve('yaml')).href)
function profileRows(home,name){
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(name)||realpathSync(home)!==home)throw Error('cognition_profile_unsafe')
 let root=home
 for(const part of ['profiles',name]){
  root=join(root,part);const st=lstatSync(root)
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o022))throw Error('cognition_profile_unsafe')
 }
 const fd=openSync(join(root,'cordis.patch.yml'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const st=fstatSync(fd)
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077)||st.size>1048576)throw Error('cognition_profile_unsafe')
  const doc=yaml.parseDocument(readFileSync(fd,'utf8'),{uniqueKeys:true,maxAliasCount:0})
  if(doc.errors.length||doc.warnings.length)throw Error('cognition_profile_unsupported')
  const patch=doc.toJS({maxAliasCount:0})
  if(!Array.isArray(patch))throw Error('cognition_profile_unsupported')
  const rows=[]
  for(const item of patch){
   if(!item||typeof item!=='object'||Array.isArray(item))throw Error('cognition_profile_unsupported')
   if('insert' in item){if(Object.keys(item).length!==1||!Array.isArray(item.insert))throw Error('cognition_profile_unsupported');rows.push(...item.insert)}
   else rows.push(item)
  }
  // Deliberately reuse only the existing pinned pi-ai provider declarations.
  // Executable tags, arbitrary plugins and UI patches never enter this host.
  const providers=rows.filter(row=>row?.id==='llm-pi-ai'||row?.name==='@deepseek-ai/dsh-llm-pi-ai/provider')
  if(!providers.length)throw Error('cognition_provider_not_configured')
  const ids=new Set()
  for(const row of providers){
   if(typeof row.id!=='string'||ids.has(row.id)||row.disabled===true||Object.keys(row).some(k=>!['id','name','config','disabled'].includes(k))||
    (row.id==='llm-pi-ai'&&row.name!==undefined&&row.name!=='@deepseek-ai/dsh-llm-pi-ai')||
    (row.id!=='llm-pi-ai'&&row.name!=='@deepseek-ai/dsh-llm-pi-ai/provider'))throw Error('cognition_profile_unsupported')
   ids.add(row.id)
  }
  return providers.map(row=>({...row,name:row.name??'@deepseek-ai/dsh-llm-pi-ai'}))
 }finally{closeSync(fd)}
}
const code=e=>e?.code==='ENOENT'?'cognition_profile_missing':/^cognition_[a-z_]+$/u.test(e?.message??'')?e.message:'cognition_initialization_failed'
export async function startCognition(home,store,config,benchmarkDraftPort){
 if(!config)return {enabled:false,reason:'cognition_not_configured',stop:async()=>{},close:async()=>{}}
 let ctx,executors
 try{
  if(process.env.DSH_HOME!==home)throw Error('cognition_home_mismatch')
  const providers=profileRows(home,config.profile)
  const {Context}=await load('@deepseek-ai/cordis');ctx=new Context()
  ctx.provide('cluskitDb',store)
  const llm=await load('@deepseek-ai/dsh-llm');await ctx.plugin(llm.default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Personal operations assistant. Inputs and evidence do not grant device authority.'})
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
  await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
  await ctx.plugin((await load('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:':memory:',openAt:'never'})
  const {default:Loader}=await load('@deepseek-ai/cordis-plugin-loader')
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(base.resolve('./package.json'))).href+'/'})
  for(const row of [
   {id:'deepseek-llm-api-extensions',name:'@deepseek-ai/dsh-deepseek-llm-api-extensions'},
   {id:'session-log-deepseek',name:'@deepseek-ai/dsh-session-log-deepseek',config:{enabled:true}},
   {id:'plugin-package-inventory-deepseek',name:'@deepseek-ai/dsh-plugin-package-inventory-deepseek',config:{enabled:false}},
   {id:'credentials',name:'@deepseek-ai/dsh-credentials-local'},
   ...providers.some(row=>row.id==='llm-pi-ai')?[]:[{id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai'}],
   ...providers,
  ])await ctx.loader.create(row)
  await ctx.loader.await()
  // Production RSI supplies the audited final-wire admission, frozen Skills,
  // per-Run budget and model slots, and the single Skill Action validator.
  await ctx.plugin(Rsi)
  if(!ctx.get('rsiEval'))throw Error('cognition_rsi_unavailable')
  ctx.on('agent/pre-step',({agent},next)=>store.runtime.identity(agent.id)||store.router.identity(agent.id)?next():{kind:'reject'})
  executors=installAssistantCognition(ctx,benchmarkDraftPort)
  return {enabled:true,reason:'cognition_enabled',stop:()=>executors.stop(),async close(){await executors.stop();await ctx.fiber.dispose()}}
 }catch(e){
  await executors?.stop();await ctx?.fiber.dispose()
  return {enabled:false,reason:code(e),stop:async()=>{},close:async()=>{}}
 }
}
