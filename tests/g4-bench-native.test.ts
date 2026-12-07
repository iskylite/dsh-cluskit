import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {CluskitOps,type Config} from '../packages/plugin-cluskit-ops/src/index.ts'
import type {BenchmarkPreflightIntent} from '../packages/plugin-cluskit-ops/src/preflight.ts'
import {openStore,TaskControl,releaseQuarantine} from '../packages/plugin-ops-store/src/index.ts'

it('accepted step → separate native-protocol stdio → lost ack → reopen -> old-key lookup -> sealed exit; complete alone never authorizes release',async()=>{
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
 const open=()=>{
  const handle=openStore(home,()=>{}),d=handle.db
  const store={readTx:d.readTx.bind(d),writeTx:d.writeTx.bind(d),getRuntimeState:d.getRuntimeState.bind(d),tasks:new TaskControl(d),releaseQuarantine:(g:number,n:string)=>releaseQuarantine(d,g,n)}
  return {handle,store,ops:new CluskitOps(store,config)}
 }
 let f=open()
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
  const lost=await f.ops.dispatchAccepted(req)
  expect(lost).toMatchObject({state:'unknown',waitClosed:false,remoteJobId:null})
  await f.ops.close();f.handle.close();mode({state:'COMPLETE'})
  f=open()
  const op=lost.operationId,uncertain=await f.ops.reconcileUnknown(op)
  const holds=()=>Number(f.store.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n))
  expect(uncertain).toMatchObject({operationId:op,state:'unknown',waitClosed:false,reason:'remote_exit_unproven'})
  expect(uncertain.remoteJobId).toMatch(/^bench-m6-/);expect(holds()).toBe(1)
  mode({state:'COMPLETE',proof:true})
  const done=await f.ops.reconcileUnknown(op)
  expect(done).toMatchObject({operationId:op,remoteJobId:uncertain.remoteJobId,state:'completed',waitClosed:true})
  expect(holds()).toBe(0)
  const wire=(readFileSync(join(logs,'calls.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x)) as {name?:string;args?:Record<string,unknown>}[]).filter(x=>x.name)
  expect(wire.map(x=>x.name)).toEqual(['bench_run','task_status','task_status'])
  expect(wire[0]!.args).toMatchObject({nodes:'192.0.2.91',benchmark:'stream',sync:false,idempotency_key:'m6-original',device:'cpu',fanout:1})
  for(const x of wire.slice(1)){expect(x.args).toMatchObject({tool:'bench_run',idempotency_key:'m6-original'});expect(x.args).not.toHaveProperty('task_id')}
 }finally{await f.ops.close();f.handle.close();rmSync(home,{recursive:true,force:true})}
})
