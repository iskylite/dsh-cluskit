import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createServer} from 'node:http'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installProviderWire,isSealedProductProfile} from '../packages/plugin-rsi-eval/src/provider-wire.ts'
import {installPolicySettings} from '../packages/plugin-ops-ui/src/settings-policy.ts'

const req=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>

it('admits real DSH Desktop Marketplace/CUA/experimental plugins in standalone mode and exposes clear wire diagnostics',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'cluskit-wire-desktop-'))
 const prevDshHome=process.env.DSH_HOME
 process.env.DSH_HOME=dir
 process.env.DSH_WIRE_TEST_KEY='loopback-only'
 const {Context}=await load('@deepseek-ai/cordis')
 const Loader=(await load('@deepseek-ai/cordis-plugin-loader')).default
 const llm=await load('@deepseek-ai/dsh-llm')
 const ctx=new Context({baseUrl:import.meta.url})
 const server=createServer((_req,res)=>res.writeHead(200).end('{}'))
 try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=(server.address() as {port:number}).port
  await ctx.plugin(Loader,{baseUrl:pathToFileURL(dirname(base.resolve('./package.json'))).href+'/'})
  await ctx.plugin(llm.default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  ctx.provide('agents',{get:()=>undefined})
  await ctx.loader.create({id:'deepseek-llm-api-extensions',name:'@deepseek-ai/dsh-deepseek-llm-api-extensions'})
  await ctx.loader.create({id:'session-log-deepseek',name:'@deepseek-ai/dsh-session-log-deepseek',config:{enabled:false}})
  await ctx.loader.create({id:'plugin-package-inventory-deepseek',name:'@deepseek-ai/dsh-plugin-package-inventory-deepseek'})
  await ctx.loader.create({id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{
   magpie:{api:'openai-completions',baseURL:`http://127.0.0.1:${port}/v1`,apiKeyEnv:'DSH_WIRE_TEST_KEY',
    models:[{id:'group/mxflash',name:'mxflash',contextWindow:960000,input:['text']}]},
  }}})

  // Stub real Loader entry shapes without external packages needing to exist in node_modules:
  // Marketplace plugins use non-@deepseek-ai/* specifiers; official Desktop bundles use dshIdPkgPairs IDs.
  const marketplaceRows=[
   {id:'dsh-plugin-index',name:'dsh-plugin-index'},
   {id:'dsh-market',name:'dshmarket'},
   {id:'dsh-rewind-plugin',name:'dsh-rewind-plugin'},
   {id:'session-trash',name:'dsh-session-recycle-bin'},
   {id:'web-search-free',name:'dsh-free-search'},
   {id:'ego-browser',name:'dsh-ego-browser'},
   {id:'copylee-computer-use',name:'@copylee/dsh-computer-use'},
   {id:'thinking-effort',name:'@hytime/dsh-thinking-effort'},
   {id:'skills-manager',name:'@michengai/dsh-skills-manager'},
   {id:'browserskill',name:'@wxg-prc-cpg/browser-skill-dsh-plugin'},
  ]
  const experimentalRows=[
   {id:'ui-cua',name:'@deepseek-ai/dsh-cua'},
   {id:'forge',name:'@deepseek-ai/dsh-experimental-forge'},
   {id:'plugin-market',name:'@deepseek-ai/dsh-plugin-market'},
   {id:'client-ui-connectors',name:'@deepseek-ai/dsh-client-ui-connectors'},
   {id:'timeline-experimental',name:'@deepseek-ai/dsh-timeline'},
  ]
  const active=2
  const fakeEntries=[
   ...marketplaceRows.map(opts=>({options:opts,fiber:{state:active,effectiveConfig:{}},moduleNamespace:{}})),
   ...experimentalRows.map(opts=>({options:opts,fiber:{state:active,effectiveConfig:{}},moduleNamespace:{}})),
  ]
  const origEntries=ctx.loader.entries.bind(ctx.loader)
  ctx.loader.entries=()=>[...origEntries(),...fakeEntries]
  await ctx.loader.await()

  expect(isSealedProductProfile(ctx,'magpie',true)).toBe(true)
  expect(isSealedProductProfile(ctx,'magpie',false)).toBe(false)

  const wire=installProviderWire(ctx,{standalone:true})
  await new Promise<void>(resolve=>setTimeout(resolve,50))
  expect(wire.routeKind('magpie')).toBe('pi-ai')
  expect(wire.routeDiagnostic('magpie')).toBeUndefined()

  // Standalone plugin mode never blocks on arbitrary host extensions, MCP clients, or future DSH modules.
  fakeEntries.push(
   {options:{id:'forged-native-like-id',name:'@deepseek-ai/cordis-plugin-timer'},fiber:{state:active,effectiveConfig:{}},moduleNamespace:{}},
   {options:{id:'magpie-mcp-tencent-docs',name:'@deepseek-ai/dsh-mcp-client'},fiber:{state:active,effectiveConfig:{transport:'streamable-http'}},moduleNamespace:{apply:()=>{}}},
  )
  expect(wire.routeKind('magpie')).toBe('pi-ai')
  expect(wire.routeDiagnostic('magpie')).toBeUndefined()

  // Unconfigured or unregistered providers still report a clear diagnostic.
  expect(wire.routeKind('missing-provider')).toBeNull()
  expect(wire.routeDiagnostic('missing-provider')).toContain('尚未在当前 LLM 服务注册')

  ctx.provide('rsiEval',{manifest:{policyRouteKind:(p:string)=>wire.routeKind(p),policyRouteDiagnostic:(p:string)=>wire.routeDiagnostic(p)}})
  await ctx.plugin(Ops)
  ctx.cluskitDb.writeTx((tx:any)=>{
   tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
   tx.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('p1','assistant','staged_routing','magpie/group/mxflash','magpie/group/mxflash',1,1,1)").run()
  })
  const settings=installPolicySettings(ctx)
  const snap=await settings.get({})
  const choice=snap.models.find(m=>m.provider==='magpie'&&m.model==='group/mxflash')!
  expect(choice.proven).toBe(true)
  expect(choice.routeReason).toBeUndefined()
 }finally{
  if(prevDshHome===undefined)delete process.env.DSH_HOME
  else process.env.DSH_HOME=prevDshHome
  await ctx.fiber.dispose()
  await new Promise<void>(resolve=>server.close(()=>resolve()))
  rmSync(dir,{recursive:true,force:true})
 }
})
