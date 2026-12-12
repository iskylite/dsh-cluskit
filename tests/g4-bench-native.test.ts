import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {CluskitOps,type Config} from '../packages/plugin-cluskit-ops/src/index.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {OperationEngine} from '../packages/plugin-cluskit-ops/src/operations.ts'
import type {BenchmarkPreflightIntent} from '../packages/plugin-cluskit-ops/src/preflight.ts'
import {openStore,TaskControl,releaseQuarantine} from '../packages/plugin-ops-store/src/index.ts'

it.each(['fixed','directory','external'] as const)('%s adapter: new legacy Start is denied; historical lost-ack work reopens through real original-key lookup and sealed exit',async kind=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-m6-native-')))
 const root=join(home,'install'),logs=join(home,'log'),tasks=join(home,'tasks'),cfg=join(home,'site.yaml'),bin=join(root,'bin','clusbench')
 for(const dir of [join(root,'bin'),logs,tasks])mkdirSync(dir,{mode:0o700,recursive:true})
 writeFileSync(bin,'#!'+process.execPath+'\n'+readFileSync(new URL('./fixtures/m6-pool.mjs',import.meta.url),'utf8'),{mode:0o700})
 // Fixture controls are outside operator input, operator limits and the task/operation contract.
 writeFileSync(cfg,'{}',{mode:0o600})
 const mode=(v:object)=>writeFileSync(join(logs,'peer-control.json'),JSON.stringify(v),{mode:0o600})
 mode({loseReply:true})
 const config:Config={benchmark:{cluskit_stdio:{command:bin,env:{CLUS_ROOT:root,CLUS_TASK_DIR:tasks,CLUSKIT_LOG_DIR:logs,CLUS_CONFIG_FILE:cfg}},
  limits:{revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}}}
 let directory:Config['benchmark']
 let connectionId:string
 const open=async()=>{

  const handle=openStore(home,()=>{}),d=handle.db
  const store={readTx:d.readTx.bind(d),writeTx:d.writeTx.bind(d),getRuntimeState:d.getRuntimeState.bind(d),tasks:new TaskControl(d),releaseQuarantine:(g:number,n:string)=>releaseQuarantine(d,g,n)}
  const gateway=new Gateway(d,home)
  if(kind!=='fixed'&&!directory){
   process.env.CLUSKIT_PLAN_TEST_LOGS=logs;process.env.CLUSKIT_PLAN_TEST_TASKS=tasks
   const command=join(home,'reviewed-mcp-service')
   writeFileSync(command,'#!/bin/sh\n'+(kind==='external'?'export CLUSKIT_TEST_EXTERNAL=1\n':'')+'export CLUSKIT_LOG_DIR="$CLUSKIT_PLAN_TEST_LOGS" CLUS_TASK_DIR="$CLUSKIT_PLAN_TEST_TASKS"\nexec '+JSON.stringify(bin)+'\n',{mode:0o700})
   const preview=gateway.preview({transport:'stdio',command,env:['CLUSKIT_PLAN_TEST_LOGS','CLUSKIT_PLAN_TEST_TASKS']})
   const c=gateway.save({name:'Reviewed directory fixture',config:preview.config,previewDigest:preview.digest})
   const synced=await gateway.syncTools(c)
   const get=(name:string)=>synced.tools!.find(t=>t.toolName===name)!.digest
   connectionId=c.connectionId
   const external=kind==='external',run=external?'third_submit':'bench_run',status=external?'third_status':'task_status'
   const key=external?'requestKey':'idempotency_key'
   directory={mcp_directory:{revision:c.revision,selection:{connectionId,toolName:run,toolDigest:get(run),resultMapping:external?'model':'cluskit2',
    argsTemplate:{[key]:{$cluskit:'requestKey'},...external?{work:{$cluskit:'benchmarkArgs'}}:{nodes:{$cluskit:'targetsCsv'}}},statusTool:{toolName:status,toolDigest:get(status),
     argsTemplate:{[key]:{$cluskit:'requestKey'}}}}},limits:config.benchmark!.limits!}
  }
  return {handle,store,gateway,ops:new CluskitOps(store,directory?{benchmark:directory}:config,gateway)}
 }
 let f=await open()
 const now=Date.now(),intent:BenchmarkPreflightIntent={targetRef:'node:m6',scope:'node',targets:[{objectRef:'node:m6',deviceRefs:[]}],nodeCount:1,deviceCount:0,concurrency:1,verification:'auto_verifiable',parserVersion:'stream:v1'}
 try{
  f.store.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node:m6','node','test','sn:CLUS-M6','debugging',?,?)").run(now,now)
   d.prepare("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('alias','node:m6','serial','CLUS-M6',0,?)").run(now)
   d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('host','node:m6','inband_ssh',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'192.0.2.91',serial:'CLUS-M6'}))
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('ticket','private','benchmark','STREAM','active','queued',?,?)").run(now,now)
   d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','ticket','node:m6','m6:stream',1,?,?)").run(now,now)
   d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES('s','run','STREAM',?,'stream:v1','queued')").run(JSON.stringify({intent,args:{benchmark:'stream'}}))
  })
  const frozen=await f.ops.preparePreflight(intent)
  const req={taskId:'ticket',stepId:'s',requestKey:'m6-original',generation:1,taskRevision:1,controlRevision:1,stepRevision:1,runRevision:1,frozen}
  await expect(f.ops.dispatchAccepted(req)).rejects.toThrow('needs_action_adoption')
  expect(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
  expect(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds').get()!.n)).toBe(0)
  // Historical pre-adoption commitment fixture. The trusted in-memory provider
  // initializes the original local ledger and loses its acknowledgement; it
  // never crosses a real transport or grants a new production mandate. Actual
  // approved Start/lost-ACK coverage lives in assistant-action-engine.test.ts.
  const source=directory?.mcp_directory?{type:'directory' as const,...directory.mcp_directory}:{type:'stdio' as const,...config.benchmark!.cluskit_stdio!},oldPool=new CluskitPool(source,f.gateway)
  const pin=await oldPool.start();await oldPool.close()
  const oldEngine=new OperationEngine(f.store,{providerId:pin.providerId,catalogDigest:pin.catalogDigest,
   async dispatch(){throw Error('historical_ack_lost')},async lookup(){throw Error('not_used_by_historical_fixture')}},
   ()=>({...config.benchmark!.limits!,providerId:pin.providerId,available:true}))
  const lost=await oldEngine.dispatch(req);await oldEngine.close()
  // Initialize the provider's existing original-key index, without sending a
  // current bench_run/third_submit. Native read/exit parsing stays real stdio.
  const tid='bench-m6-'+createHash('sha256').update('m6-original').digest('hex').slice(0,16)
  writeFileSync(join(tasks,tid+'.json'),JSON.stringify({key:'m6-original',tid}),{mode:0o600})
  expect(lost).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null})
  await f.ops.close();await f.gateway.close();f.handle.close();mode({state:'COMPLETE'})
  f=await open()
  const op=lost.operationId,uncertain=await f.ops.reconcileUnknown(op)
  const holds=()=>Number(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))
  expect(uncertain).toMatchObject({operationId:op,state:'unknown',waitClosed:false,reason:'remote_exit_unproven'})
  expect(uncertain.remoteJobId).toMatch(/^bench-m6-/);expect(holds()).toBe(1)
  mode({state:'COMPLETE',proof:true})
  const done=await f.ops.reconcileUnknown(op)
  expect(done).toMatchObject({operationId:op,remoteJobId:uncertain.remoteJobId,state:'completed',waitClosed:true})
  expect(holds()).toBe(0)
  const wire=(readFileSync(join(logs,'calls.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x)) as {name?:string;args?:Record<string,unknown>}[]).filter(x=>x.name)
  if(kind==='external'){
   expect(wire.map(x=>x.name)).toEqual(['third_status','third_status'])
   for(const x of wire)expect(x.args).toEqual({requestKey:'m6-original'})
  }else{
   expect(wire.map(x=>x.name)).toEqual(['task_status','task_status'])
   for(const x of wire){expect(x.args).toMatchObject({tool:'bench_run',idempotency_key:'m6-original'});expect(x.args).not.toHaveProperty('task_id')}
  }
 }finally{await f.ops.close();await f.gateway.close();f.handle.close();delete process.env.CLUSKIT_PLAN_TEST_LOGS;delete process.env.CLUSKIT_PLAN_TEST_TASKS;rmSync(home,{recursive:true,force:true})}
})
