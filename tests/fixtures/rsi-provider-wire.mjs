import {channel} from 'node:diagnostics_channel'
import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {dirname,join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'

const [home] = process.argv.slice(2)
if (!home || process.env.DSH_HOME !== home) throw Error('expected isolated provider fixture home')
const req = createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base = createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load = (name, from=base) => import(pathToFileURL(from.resolve(name)).href)
const pin=req('./package.json').version
if (pin!=='0.3.0-rc.2') throw Error('unexpected host version')
// As in the real host, the plugin and dsh-base must resolve the same
// provider exports. Never inject a resolver hook to hide split peers here.
const {installProviderWire,isSealedProductProfile}=await import('../../packages/plugin-rsi-eval/dist/provider-wire.js')
const {Context}=await load('@deepseek-ai/cordis',req)
const llm=await load('@deepseek-ai/dsh-llm')
const {default:Loader}=await load('@deepseek-ai/cordis-plugin-loader')
const {buildSessionHeader}=await load('@deepseek-ai/dsh-session')

const posts=[],piPosts=[],lateRevocations=[]
let recordBoundary
const model='deepseek-flash',provider='deepseek-official'
const hash=b=>createHash('sha256').update(b).digest('hex')
const wireServer=createServer(async (request,response)=>{
  try {
    if(request.method==='GET'&&request.url==='/models'){
      response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:[{
        id:model,name:'DeepSeek Flash',context_window:131072,max_output_tokens:4096,
        input_modalities:['text'],output_modalities:['text'],api_capabilities:{anthropic_messages:{}},
      }]}))
      return
    }
    const chunks=[]
    for await (const chunk of request) chunks.push(chunk)
    const body=Buffer.concat(chunks)
    recordBoundary?.('received',body.length)
    const isChat=request.url==='/v1/chat/completions'
    const {dsh_plugin_packages:inventory,dsh_session_log:sessionLog,...baseBody}=JSON.parse(body)
    const raw=JSON.stringify(baseBody)
    ;(isChat?piPosts:posts).push({model:baseBody.model,path:request.url,method:request.method,bytes:body.length,sha256:hash(body),
      guardHeader:Object.hasOwn(request.headers,'x-deepseek-harness-cluskit-guard'),
      guardField:Object.hasOwn(baseBody,'cluskit_request_guard'),nativeRawLog:sessionLog!==undefined,
      inventory:inventory?.version===1&&inventory.packages.some(p=>p.name==='@deepseek-ai/dsh-plugin-package-inventory-deepseek'),
      historyLeaked:body.includes('raw historical marker outside admitted context'),
      baseBytes:Buffer.byteLength(raw),baseSha256:hash(raw)})
    response.writeHead(200,{'content-type':'text/event-stream'})
    if(isChat){
      const event={id:'chatcmpl-policy-fixture',object:'chat.completion.chunk',created:1,model:baseBody.model}
      for(const [delta,finish_reason] of [[{role:'assistant',content:'ok'},null],[{},'stop']]){
        response.write('data: '+JSON.stringify({...event,choices:[{index:0,delta,finish_reason}]})+'\n\n')
      }
      response.end('data: [DONE]\n\n')
      return
    }
    const rows=[
      ['message_start',{message:{id:'msg_fixture_guard',type:'message',role:'assistant',model,
        content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:8,output_tokens:0}}}],
      ['content_block_start',{index:0,content_block:{type:'text',text:''}}],
      ['content_block_delta',{index:0,delta:{type:'text_delta',text:'local verified response'}}],
      ['content_block_stop',{index:0}],['message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}}],
      ['message_stop',{}],
    ]
    for (const [type,row] of rows) response.write('event: '+type+'\ndata: '+JSON.stringify({type,...row})+'\n\n')
    response.end()
  } catch(error) { response.destroy(error) }
})
await new Promise((resolve,reject)=>{
  wireServer.once('error',reject).listen(0,'127.0.0.1',resolve)
})
const address=wireServer.address()
if (address===null || typeof address==='string') throw Error('unexpected loopback address')
// Negative control only. Observe this fixture's loopback client after encoding,
// never replace fetch, mutate requests or install a production interceptor.
// A header/envelope check is not a veto immediately before socket dispatch.
async function observeRevocation(path, current, revoke, run) {
  const created=channel('undici:request:create'),sending=channel('undici:client:sendHeaders')
  const events=[]
  recordBoundary=(event,bytes)=>events.push({event,bytes,current:current()})
  const matches=request=>String(request.origin)==='http://127.0.0.1:'+address.port&&request.path===path
  const onCreate=({request})=>{
    if(!matches(request))return
    recordBoundary('encoded',request.contentLength)
    revoke()
  }
  const onSend=({request})=>{if(matches(request))recordBoundary('sending',request.contentLength)}
  created.subscribe(onCreate)
  sending.subscribe(onSend)
  try { await run() }
  finally {
    sending.unsubscribe(onSend)
    created.unsubscribe(onCreate)
    recordBoundary=undefined
  }
  lateRevocations.push({path,events})
}
const ctx=new Context(), sessions=[]
let state='fresh',measuredBoundaries=0
try {
  await ctx.plugin(llm.default)
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(base.resolve('./package.json'))).href+'/'})
  await ctx.loader.create({id:'deepseek-llm-api-extensions',name:'@deepseek-ai/dsh-deepseek-llm-api-extensions'})
  const registryEntry=ctx.loader.resolve('deepseek-llm-api-extensions')
  await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.loader.create({id:'session-log-deepseek',name:'@deepseek-ai/dsh-session-log-deepseek',config:{enabled:true}})
  // The real inventory inspects active Loader packages, with no agent preset in this fixture.
  ctx.provide('agents',{get:()=>undefined})
  await ctx.loader.create({id:'plugin-package-inventory-deepseek',name:'@deepseek-ai/dsh-plugin-package-inventory-deepseek',config:{enabled:false}})
  const inventory=ctx.loader.resolve('plugin-package-inventory-deepseek')
  async function seedSession(id){
    const data=await ctx.sessionData.create(buildSessionHeader(id),{})
    const session=ctx.sessions.prepare(data,{mode:'create'})
    await data.flush()
    const detach=ctx.sessions.enter(session)
    sessions.push(async()=>{await data.close();detach()})
    ctx.sessions.announce(session)
    session.append('turn/start',{turn:1})
    session.append('user/message',llm.createUserMessage({
      content:[{type:'text',text:'raw historical marker outside admitted context'}],source:{kind:'user'},
    }),{surfaceOp:'append'})
    return session
  }
  await seedSession('m8-admitted')
  await seedSession('m8-inventory')
  await seedSession('m8-account')
  await seedSession('ordinary-other')
  ctx.provide('deepseekAuth',{
    connect:()=>()=>{},
    authorize:async()=>{
      if (state==='credential-wait') {
        await tick()
        state='changed'
      }
      if (state==='detach-wait') {
        await tick()
        await registryEntry.fiber.dispose()
      }
      return {headers:{'x-api-key':'test-only-loopback-placeholder'}}
    },
  })
  await ctx.loader.create({id:'llm-deepseek',name:'@deepseek-ai/dsh-llm-deepseek-api-key',
    config:{baseURL:'http://127.0.0.1:'+address.port,maxTokens:128}})
  await ctx.loader.await()
  const canonicalRoute=ctx.loader.resolve('llm-deepseek')
  const nativeProfile=isSealedProductProfile(ctx,provider)
  if(!nativeProfile)throw Error('real native product roster did not seal')
  const sealed=installProviderWire(ctx,{standalone:true,fixtureRoutes:['explicit-in-process-fixture']})
  const strict=installProviderWire(ctx,{standalone:false,fixtureRoutes:['explicit-in-process-fixture']})
  ctx.deepseekLlmApiExtensions.register('inert_late_fixture',{
    async prepare(req){
      if (req.sessionId==='m8-late') {
        await tick()
        state='changed'
      }
      // This extension is only a chronology probe; it never contributes payload.
      return undefined
    },
  })
  const cases=[]
  async function invoke(name,{body='你好 from native physical fixture',route=provider,doesChange=false,byteCeiling,wire=sealed}={}){
    const signal=new AbortController(),proofs=[],before=posts.length,streamOutcome=[]
    const sessionId='m8-'+name
    let nextCount=0,error=null,abort=null
    const guard={provider:route,sessionId,signal:signal.signal,byteCeiling,
      abort:(reason)=>{abort=reason;signal.abort(Error(reason))},
      check:(proof)=>{
        if (state==='changed' && doesChange) throw Error('fixture_rights_revision_changed')
        if(proof) {recordBoundary?.('guard',proof.bytes);proofs.push(proof);measuredBoundaries++}
      },
    }
    let prepared
    if (route===provider||route==='deepseek-account') prepared=await ctx.llm.prepareCall({provider:route,model,maxTokens:128},signal.signal)
    try{
      for await (const chunk of wire.stream(guard,()=>{
        nextCount++
        if (!prepared) return (async function*() {yield {type:'finish',reason:{kind:'stop'}}})()
        return prepared.stream({...prepared.config,sessionId,
          messages:[{role:'user',content:[{type:'text',text:body}]}],tools:[],signal:signal.signal})
      })){
        if (chunk.type==='finish') streamOutcome.push(chunk.reason.kind)
      }
    } catch(e) { error=e instanceof Error?e.message:String(e) }
    const item={name,error,abort,nextCount,postCount:posts.length-before,proofs,streamOutcome}
    cases.push(item)
    return item
  }
  await invoke('admitted')
  await observeRevocation('/v1/messages',()=>state!=='changed',()=>{state='changed'},
    ()=>invoke('after-encoding',{doesChange:true}))
  state='credential-wait'
  await invoke('after-auth',{doesChange:true})
  state='fresh'
  await invoke('late',{doesChange:true})
  state='fresh'
  await invoke('oversized',{body:'🧪'.repeat(140_000)})
  await invoke('unsupported',{route:'openai-opaque'})
  await invoke('test-adapter',{route:'explicit-in-process-fixture'})
  await inventory.update({config:{enabled:true}})
  await ctx.loader.create({id:'llm-deepseek-account',name:'@deepseek-ai/dsh-llm-deepseek-account',
    config:{baseURL:'http://127.0.0.1:'+address.port,maxTokens:128}})
  await ctx.loader.await()
  await invoke('inventory',{byteCeiling:8192})
  await invoke('account',{route:'deepseek-account'})
  await invoke('reserved',{body:'x'.repeat(500*1024)})
  state='credential-wait'
  await invoke('inventory-revoked',{doesChange:true})
  state='fresh'
  await inventory.update({config:{enabled:false}})
  await ctx.loader.await()
  await ctx.loader.create({id:'forged-native-like-id',name:'@deepseek-ai/cordis-plugin-timer'})
  await ctx.loader.await()
  await invoke('unknown-loader-id',{wire:strict})
  await ctx.loader.remove('forged-native-like-id')
  await ctx.loader.await()
  const genuineNamespace=canonicalRoute.moduleNamespace
  canonicalRoute.moduleNamespace={apply:()=>{}}
  await invoke('forged-native-module',{wire:strict})
  canonicalRoute.moduleNamespace=genuineNamespace
  // Use the shipped pi-ai adapter, plugin row and its real SDK against a
  // loopback OpenAI-compatible server, not a stream/headers callback mock.
  const piRoute='magpie',rowRoute='standalone-fixture',piModel='scnetx-apan/deepseek-v4-pro-0813'
  process.env.M8_PI_FIXTURE_KEY='test-only-loopback-placeholder'
  const piProfile={api:'openai-completions',baseURL:'http://127.0.0.1:'+address.port+'/v1',
    apiKeyEnv:'M8_PI_FIXTURE_KEY',models:[{id:piModel,contextWindow:8192}]}
  await ctx.loader.create({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{[piRoute]:piProfile}}})
  await ctx.loader.create({id:'fixture-gateway-row',name:'@deepseek-ai/dsh-llm-pi-ai/provider',
    config:{provider:rowRoute,...piProfile}})
  await ctx.loader.await()
  const piEntry=ctx.loader.resolve('llm-pi-ai'), rowEntry=ctx.loader.resolve('fixture-gateway-row')
  const piKinds={dict:sealed.routeKind(piRoute),row:sealed.routeKind(rowRoute),native:sealed.routeKind(provider),
    fixture:sealed.routeKind('explicit-in-process-fixture'),absent:sealed.routeKind('unregistered-route')}
  // Exercise the real rc.1 MCP bridge with an isolated stdio responder.
  // No tools, model credentials, user profile, or external services involved.
  await ctx.plugin((await load('@deepseek-ai/dsh-session-projection')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'wire fixture'})
  await ctx.plugin((await load('@deepseek-ai/dsh-tools')).default)
  const bridgeName='@deepseek-ai/dsh-mcp-client'
  for(const [id,serverName] of [['mcp-local-test','local_test'],['magpie-mcp-docs','docs'],['mcp-local','local']]){
    await ctx.loader.create({id,name:bridgeName,config:{transport:'stdio',serverName,
    command:process.execPath,args:['-e',`
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method,params}=JSON.parse(line)
        if(id===undefined)return
        const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},
          serverInfo:{name:'local-fixture',version:'1'}}:{tools:[]}
        console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
      })`],failOnStartupError:true}})
    await ctx.loader.await()
    if(ctx.loader.resolve(id).fiber.state!==2)throw Error('MCP fixture not active')
  }
  const mcp=ctx.loader.resolve('mcp-local-test')
  const genuineBridge=mcp.moduleNamespace
  if(genuineBridge.apply!==(await load(bridgeName)).apply)throw Error('MCP fixture identity mismatch')
  // Boot-time profile reconciliation refreshes live entries without
  // disposing them. Exercise the real Cordis partial-dispose(active=true).
  for(const current of [mcp,rowEntry])await current.update({},false,true)
  await ctx.loader.await()
  const bridge={row:sealed.routeKind(rowRoute),kind:sealed.routeKind(piRoute),legacy:isSealedProductProfile(ctx,piRoute),diagnostics:[]}
  mcp.moduleNamespace={apply:()=>{}}
  bridge.forged=sealed.routeKind(piRoute,r=>bridge.diagnostics.push(r))
  mcp.moduleNamespace=genuineBridge
  const server=mcp.options.config.serverName
  mcp.options.config.serverName='remapped'
  bridge.remapped=sealed.routeKind(piRoute)
  mcp.options.config.serverName=server
  const piCases=[]
  let eligible=true,currentControl=null
  ctx.on('llm-pi-ai/request-headers',(request,_headers,next)=>{
    if(request.sessionId==='pi-rights')eligible=false
    if(request.sessionId==='pi-budget')eligible=false
    if(request.sessionId==='pi-abort')currentControl.abort(Error('fixture_cancelled'))
    return next()
  })
  async function piInvoke(name,route=piRoute,guardChange={},requestChange={},nextRoute=route,wire=sealed){
    const controller=new AbortController();currentControl=controller;eligible=true
    const proofs=[],outcomes=[],before=piPosts.length
    let error=null,abort=null,entered=0
    const sessionId='pi-'+name
    const body={provider:route,model:piModel,messages:[{role:'user',content:[{type:'text',text:'ok?'}]}],tools:[],maxTokens:256,sessionId}
    const raw=JSON.stringify(body),envelope={bytes:Buffer.byteLength(raw),estimatedTokens:Math.ceil(raw.length/3),maxTokens:256,sha256:hash(raw)}
    const guard={provider:route,model:piModel,sessionId,signal:controller.signal,envelopeProof:envelope,...guardChange,
      abort:reason=>{abort=reason;controller.abort(Error(reason))},check:proof=>{
        if(!eligible)throw Error(name==='budget'?'fixture_budget_changed':'fixture_rights_revision_changed')
        if(proof){
          if(!Object.isFrozen(proof))throw Error('proof_not_frozen')
          recordBoundary?.('guard',proof.bytes)
          proofs.push(proof)
        }
      }}
    try{
      const prepared=await ctx.llm.prepareCall({provider:nextRoute,model:piModel,maxTokens:256})
      for await(const chunk of wire.stream(guard,()=>{
        entered++
        return prepared.stream({...body,...prepared.config,...requestChange,signal:controller.signal})
      }))if(chunk.type==='finish')outcomes.push(chunk.reason.kind)
    }catch(e){error=e instanceof Error?e.message:String(e)}
    piCases.push({name,error,abort,entered,postCount:piPosts.length-before,outcomes,proofs,envelope})
  }
  await inventory.update({config:{enabled:true}})
  await ctx.loader.await()
  const standalone={dict:sealed.routeKind(piRoute),row:sealed.routeKind(rowRoute),
    native:sealed.routeKind(provider),legacyPi:isSealedProductProfile(ctx,piRoute),
    legacyNative:isSealedProductProfile(ctx,provider)}
  await piInvoke('success')
  await piInvoke('row',rowRoute)
  await observeRevocation('/v1/chat/completions',()=>eligible,()=>{eligible=false},
    ()=>piInvoke('after-encoding'))
  await piInvoke('rights')
  await piInvoke('budget')
  await piInvoke('abort')
  await piInvoke('missing-proof',piRoute,{envelopeProof:undefined})
  await piInvoke('session',piRoute,{}, {sessionId:'different'})
  await piInvoke('purpose',piRoute,{purpose:'other'})
  await piInvoke('model',piRoute,{model:'wrong'})
  await piInvoke('provider',piRoute,{}, {},rowRoute)
  await inventory.update({config:{enabled:false}})
  await ctx.loader.await()
  const orig=piEntry.moduleNamespace
  piEntry.moduleNamespace={apply:()=>{}}
  await piInvoke('spoof-adapter',piRoute,{},{},piRoute,strict)
  piEntry.moduleNamespace=orig
  const origRow=rowEntry.moduleNamespace
  rowEntry.moduleNamespace={apply:()=>{}}
  await piInvoke('spoof-row',rowRoute,{},{},rowRoute,strict)
  rowEntry.moduleNamespace=origRow
  await inventory.update({config:{enabled:true}})
  await ctx.loader.await()
  // The catalog directory publishes unconfigured model addresses as well.
  // Strict mode rejects an unrelated adapter; standalone plugin mode admits configured providers.
  const opaque=ctx.llm.registerAdapter(['openai'],new class extends llm.LlmAdapter{
    async *stream(){throw Error('must_not_dispatch')}
  }())
  piKinds.opaque=strict.routeKind('openai')
  piKinds.standaloneOpaque=sealed.routeKind('openai')
  opaque()
  const ordinaryPi=[]
  const piPrepared=await ctx.llm.prepareCall({provider:piRoute,model:piModel,maxTokens:256})
  for await(const chunk of piPrepared.stream({...piPrepared.config,sessionId:'ordinary-pi',tools:[],
    messages:[{role:'user',content:[{type:'text',text:'ordinary'}]}]})){
    if(chunk.type==='finish')ordinaryPi.push(chunk.reason.kind)
  }
  const piInfo=await ctx.llm.resolveModelInfo(piRoute,piModel)
  const headerlessReplay=await ctx.llm.prepareCall({provider,model,maxTokens:128})
  const ordinary=[]
  for await (const chunk of headerlessReplay.stream({...headerlessReplay.config,sessionId:'ordinary-other',
    messages:[{role:'user',content:[{type:'text',text:'independent ordinary session'}]}],tools:[]})){
    if(chunk.type==='finish')ordinary.push(chunk.reason.kind)
  }
  await inventory.update({config:{enabled:false}})
  await ctx.loader.await()
  state='detach-wait'
  await invoke('detached')
  console.log('rsi-wire: '+JSON.stringify({pin,nativeProfile,posts,cases,ordinary,measuredBoundaries,piKinds,bridge,standalone,piCases,piPosts,ordinaryPi,lateRevocations,noConfiguredDefault:piInfo.defaultMaxTokens===undefined}))
} finally {
  wireServer.closeAllConnections()
  await new Promise(resolve=>wireServer.close(resolve))
  for (const close of sessions.reverse()) await close()
  await ctx.fiber.dispose()
}
