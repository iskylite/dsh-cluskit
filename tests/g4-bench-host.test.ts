import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Bench from '../packages/plugin-cluskit-ops/src/index.ts'
import {openStore,TaskControl,backup,restore} from '../packages/plugin-ops-store/src/index.ts'

const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)
it('requires one fixed provider and operator limits; none is implicit, zero capacity is not silently raised',()=>{
 expect(Bench.configuration({})).toEqual({provider:null,limits:null})
 expect(()=>Bench.configuration({benchmark:{}})).toThrow('exactly_one')
 expect(()=>Bench.configuration({benchmark:{cluskit_stdio:{} as never,fixed_http:{url:'https://test.invalid'}}})).toThrow('exactly_one')
 expect(()=>Bench.configuration({benchmark:{fixed_http:{url:'https://test.invalid'},limits:{revision:1,maxNodes:0,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}})).toThrow('invalid_benchmark_limits')
 expect(()=>Bench.configuration({benchmark:{fixed_http:{url:'https://test.invalid',command:'/bin/false'} as never}})).toThrow('invalid_benchmark_configuration')
 const limits={revision:1,maxNodes:2,maxDevices:0,maxConcurrentOperations:1,maxParallelism:2}
 const config=Bench.configuration({benchmark:{fixed_http:{url:'https://example.test/mcp'},limits}})
 expect(config).toEqual({provider:{type:'http',url:'https://example.test/mcp'},limits});expect(Object.isFrozen(config.limits)).toBe(true)
})
it('real Typert owner can inspect saved work when provider is absent, while guests and ordinary model callers cannot submit, cancel or attest',async()=>{
 const root=mkdtempSync(join(tmpdir(),'dsh-m6-bench-host-')),home=join(root,'home'),archive=join(root,'snapshot')
 const original=openStore(home,()=>{})
 try{
  original.db.writeTx(d=>{
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('bench','session','benchmark','受托小测','active','accepted',1,1)").run()
   d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES('op','benchmark_run','bench','step',1,'retired-provider','original-key','digest','unknown',1,1)").run()
  })
 }finally{original.close()}
 backup(home,archive)
 expect(restore(home,archive)).toMatchObject({generation:2,quarantined:true})
 const handle=openStore(home,()=>{}),db=handle.db
 const store={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db)}
 const {Context}=await load('@deepseek-ai/cordis',req),ctx=new Context()
 try{
  await ctx.plugin((await load('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-remote-access')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-gateway')).default)
  ctx.provide('cluskitDb',store);await ctx.plugin(Bench)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',req),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const invoke=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.bench',method,args:{request}})
  await expect(invoke('pollOperation',{taskId:'bench',operationId:'op'})).resolves.toMatchObject({operationId:'op',state:'unknown',remoteJobId:null,waitClosed:false})
  await expect(invoke('reconcileUnknown',{operationId:'op'})).resolves.toMatchObject({providerId:'retired-provider',requestKey:'original-key'})
  await expect(invoke('pollOperation',{taskId:'wrong-task',operationId:'op'})).rejects.toThrow()
  await expect(invoke('reconcileUnknown',{operationId:'op',receipt:{exitProven:true}})).rejects.toThrow('invalid_benchmark_request')
  // A plain Lookup is not consent to adopt a pre-restore operation. Unpaired,
  // stale, fabricated, or quarantined confirmation is rejected without a send.
  for(const b of [{confirmRestoredSettlement:true},{expectedRecoveryGeneration:2},{confirmRestoredSettlement:false,expectedRecoveryGeneration:2}])
   await expect(invoke('reconcileUnknown',{operationId:'op',...b})).rejects.toThrow('invalid_restored_settlement_request')
  await expect(invoke('reconcileUnknown',{operationId:'op',confirmRestoredSettlement:true,expectedRecoveryGeneration:5})).rejects.toThrow('restored_settlement_not_authorized')
  expect(db.getRuntimeState().recovery_quarantine).toBe(1)
  await expect(invoke('reconcileUnknown',{operationId:'op',confirmRestoredSettlement:true,expectedRecoveryGeneration:2})).rejects.toThrow('restored_settlement_not_authorized')
  await expect(invoke('reconcileUnknown',{operationId:'op'})).resolves.toMatchObject({state:'unknown',waitClosed:false})
  releaseReviewed(db,home,2,'已人工复核恢复环境')
  await expect(invoke('reconcileUnknown',{operationId:'op',confirmRestoredSettlement:true,expectedRecoveryGeneration:2})).rejects.toThrow('original_provider_unavailable')

  await expect(invoke('reconcileUnknown',{operationId:'op'},guest)).rejects.toThrow()
  expect(()=>ctx.cluskitBenchRemote.reconcileUnknown({operationId:'op'})).toThrow('benchmark_owner_required')
  for(const method of ['dispatch','dispatchAccepted','bench_run','cancel','activate','releasePhysicalHolds','preparePreflight','pollRemote','start','close'])await expect(invoke(method,{})).rejects.toThrow()
  expect(db.readTx(d=>d.prepare("SELECT (SELECT count(*) FROM ops_operations) ops,(SELECT count(*) FROM ops_effect_receipts) evidence,(SELECT count(*) FROM physical_holds) holds").get())).toEqual({ops:1,evidence:0,holds:0})
 }finally{await ctx.fiber.dispose();handle.close();rmSync(root,{recursive:true,force:true})}
})
