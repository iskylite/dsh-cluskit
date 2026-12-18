import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Bench from '../packages/plugin-cluskit-ops/src/index.ts'
import {openStore,TaskControl,releaseQuarantine} from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'

const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)
it('publishes the approved three namespaces through real DSH Typert, with no peer route for fake metrics, cause, credentials or raw dispatch',async()=>{
 const home=mkdtempSync(join(tmpdir(),'dsh-m7-host-')),handle=openStore(home,()=>{}),db=handle.db
 const store={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db),releaseQuarantine:(g:number,n:string)=>releaseQuarantine(db,g,n)}
 const gateway=new Gateway(db,home),{Context}=await load('@deepseek-ai/cordis',req),ctx=new Context()
 try{
  await ctx.plugin((await load('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-remote-access')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-gateway')).default)
  ctx.provide('cluskitDb',store);ctx.provide('opsMcp',gateway);await ctx.plugin(Bench)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',req),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(ns:string,method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.'+ns,method,args:{request}})
  const draft={profileId:'smoke',name:'CPU HPL 验收',requestKey:'draft-one',spec:{steps:[{id:'node-hpl',dependsOn:[],mandatory:true,
    verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,weight:1,
    metrics:{Rmax:{unit:'GFLOPS',min:1}},args:{benchmark:'hpl',percent:.01},acceptanceEvidenceTtlMs:10000}]}}
  for(const [ns,m] of [['bench','manageProfileDraft'],['pod','nhcSource'],['incident','create']])await expect(send(ns!,m!,draft,guest)).rejects.toThrow()
  const saved=await send('bench','manageProfileDraft',draft)
  await expect(send('bench','publishProfile',{draftId:saved.draftId,expectedRevision:saved.revision,requestKey:'publish'})).resolves.toMatchObject({profileId:'smoke',version:1})
  await expect(send('bench','setDefault',{profileId:'smoke',version:1,expectedEpoch:1,requestKey:'default'})).resolves.toMatchObject({epoch:2})
  expect((await send('bench','profileDetail',{profileId:'smoke',version:1})).spec.steps[0].args.percent).toBe(.01)
  expect((await send('bench','doubleCoverage',{taskId:'never-created'})).required).toEqual({state:'unavailable',passed:0,total:null,cells:[],deviceTotal:0,devicePassed:0})
  await expect(send('bench','manageProfileDraft',{...draft,profileId:'miss',requestKey:'wrong-parser',spec:{steps:[{...draft.spec.steps[0],parserVersion:'invented'}]}})).rejects.toThrow()
  const review={connectionId:'nhc-one',revision:1,digest:'1'.repeat(64)}
  await expect(send('pod','nhcSource',{review},guest)).rejects.toThrow('access denied (no-allow)')
  await expect(send('pod','bindNhc',{...review,expectedGeneration:1,requestKey:'not-owner',previewDigest:'2'.repeat(64)},guest)).rejects.toThrow('access denied (no-allow)')
  await expect(send('pod','nhcSource',{review:{...review,nodes:'not-a-target'}})).rejects.toThrow('invalid_benchmark_request')
  await expect(send('pod','nhcSource',{})).resolves.toBeNull()
  for(const [ns,m,b] of [['pod','activate',{health:'healthy'}],['bench','collectEvidence',{result:{score:1}}],['incident','advanceStep',{closed:true}],
     ['bench','dispatchAccepted',{}],['pod','verifyNhcEvidence',{}],['incident','markFixed',{}],['bench','readOriginal',{path:'/private/arbitrary'}],['bench','compareResults',{leftResultId:'missing',rightResultId:'missing',authorized:true}]] as const)await expect(send(ns,m,b)).rejects.toThrow()
  expect(db.readTx(d=>d.prepare('SELECT (SELECT count(*) FROM ops_operations) ops,(SELECT count(*) FROM nhc_checks) health,(SELECT count(*) FROM incidents) incidents').get())).toEqual({ops:0,health:0,incidents:0})
 }finally{await ctx.fiber.dispose();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
