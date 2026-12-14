import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {apply as installUi} from '../packages/plugin-ops-ui/src/index.ts'
import {OpsDatabase,TaskControl,AssistantIdentity,type OpsStore} from '../packages/plugin-ops-store/src/index.ts'
import {Topology} from '../packages/plugin-cluster-ledger/src/topology.ts'
import {OpsUiService} from '../packages/plugin-ops-ui/src/service.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'

function fixture(){
 const home=mkdtempSync(join(tmpdir(),'m10-dock-db-'))
 mkdirSync(join(home,'ops'))
 const db=new OpsDatabase(join(home,'ops','ops.db'),true),tasks=new TaskControl(db)
 const store:OpsStore={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),tasks,getRuntimeState:()=>db.getRuntimeState(),releaseQuarantine:()=>{throw Error('not used')}}
 new AssistantIdentity(db).bind('assistant')
 const taskId=tasks.createTask('assistant','HPL 长时任务','benchmark'),otherId=tasks.createTask('assistant','其他事项'),foreignId=tasks.createTask('ordinary','普通会话')
 const base={sessionId:'assistant',taskId}
 db.writeTx(tx=>{
  tx.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('node:test','node','测试节点','physical:internal','debugging',1,1)").run()
  tx.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run',?,'node:test','pinned-profile',1,1,1)").run(taskId)
  const op=tx.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,last_poll_at,created_at,updated_at)
    VALUES(?,'benchmark_run',?,?,1,'visible-provider',?,'digest','remote-job','dispatched',100,1,1)`)
  op.run('operation',taskId,'step','original-key');op.run('other-op',otherId,null,'other-key')
  tx.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id) VALUES('step','run','HPL','{\"args\":{\"benchmark\":\"cpu_hpl\",\"mode\":\"mp\",\"password\":\"never-send\"}}','pinned-parser','running','operation')").run()
  tx.prepare("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('bench-wait:operation','operation','benchmark','node:test',999)").run()
  const rec=tx.prepare(`INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_verified,outcome,received_at)
   VALUES(?,?,'visible-provider',?,1,'remote-job',0,?,?)`)
  rec.run('own-1','operation','original-key','running',100)
  rec.run('foreign','other-op','other-key','completed',101)
  rec.run('own-2','operation','original-key','running',700_000)
  tx.prepare("UPDATE ops_operations SET last_poll_at=700000 WHERE operation_id='operation'").run()
 })
 const data=new DockDataService(db,undefined,new Topology(store))
 return {home,db,store,data,base,otherId,foreignId,destroy(){db.close();rmSync(home,{recursive:true,force:true})}}
}

it('shows verified step progress and the remote job for the matching assistant task',()=>{
 const f=fixture()
 try{
  const ui=new OpsUiService(f.store)
  f.db.writeTx(tx=>{
   tx.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status) VALUES('done','run','check','{}','v1','completed')").run()
   tx.prepare("INSERT INTO incidents(incident_id,task_id,target_ref,current_step,status,created_at,updated_at) VALUES('incident',?,'node:test',1,'open',1,1)").run(f.otherId)
  })
  const tasks=ui.state('assistant').items!
  expect(tasks.find(t=>t.id===f.base.taskId)).toMatchObject({progress:{kind:'benchmark',completed:1,total:2},
   children:[{remoteJobId:'remote-job',status:'remote_running'}]})
  expect(tasks.find(t=>t.id===f.otherId)?.progress).toEqual({kind:'incident',step:1})
  expect(ui.state('ordinary').items).toBeUndefined()
 }finally{f.destroy()}
})

it('projects the task target\u2019s latest recorded NHC result without inventing nodes',()=>{
 const f=fixture()
 try{
  f.db.writeTx(tx=>{
   tx.prepare("INSERT INTO incidents(incident_id,task_id,target_ref,current_step,status,created_at,updated_at) VALUES('inspection-incident',?,'node:test',1,'open',1,1)").run(f.otherId)
   const created=Number(tx.prepare('SELECT created_at FROM tasks WHERE id=?').get(f.otherId)!.created_at)
   tx.prepare(`INSERT INTO nhc_evidences(evidence_id,target_ref,health,evidence_call_id,evidence_sha256,details_json,checked_at,expires_at)
    VALUES('evidence','node:test','unknown','nhc-call',?,?,?,?)`).run('a'.repeat(64),
    JSON.stringify({items:[{address:'192.0.2.1',health:'healthy'},{address:'192.0.2.2',health:'unknown'}],remoteTaskId:'NHC-2042-01'}),
    created+10,created+1000)
  })
  const details=f.data.overview({sessionId:'assistant',taskId:f.otherId})
  expect(details.task.createdAt).toBeGreaterThan(0)
  expect(details.inspection).toMatchObject({verified:1,total:2,receiptRef:'NHC-2042-01',readOnly:true,inputSummary:'只读 · 2 台',
   nodes:[{ref:'192.0.2.1',health:'healthy',status:'已核实'},{ref:'192.0.2.2',health:'unknown',status:'结果未知'}]})
  expect(details.inspection!.summary).toContain('1 台检查正常')
  expect(details.inspection!.summary).toContain('1 台未收到节点回执')
  // Another session keeps its own scope: the same target is never projected across owners.
  const other=f.data.overview({sessionId:'assistant',taskId:f.base.taskId})
  expect(other.inspection).toBeUndefined()
 }finally{f.destroy()}
})

it('reads a real HPL operation without confusing solver silence, paginates receipt sequence, and rejects other task/ordinary session',async()=>{
 const f=fixture()
 try{
  const own=await f.data.poll({...f.base,operationId:'operation'})
  expect(own.operation).toMatchObject({phase:'heavy',state:'remote_running',lastProgressAt:null,control:'available',lastSuccessfulControlAt:700000,waitClosed:false})
  expect(own.logs.map(l=>l.seq)).toEqual([1,3])
  expect(own.logs.every(l=>l.text.includes('远端作业运行中'))).toBe(true)
  expect(await f.data.poll({...f.base,operationId:'operation',sinceSeq:1})).toMatchObject({nextSeq:3,logs:[{seq:3}]})
  expect(await f.data.poll({...f.base,operationId:'operation',sinceSeq:3})).toMatchObject({nextSeq:3,logs:[],hasMore:false})
  await expect(f.data.poll({...f.base,operationId:'other-op'})).rejects.toThrow('assistant_operation_scope_denied')
  await expect(f.data.poll({...f.base,sessionId:'ordinary',operationId:'operation'})).rejects.toThrow('assistant_scope_denied')
  await expect(f.data.poll({...f.base,operationId:'operation',sinceSeq:-1})).rejects.toThrow('invalid_dock_log_cursor')
  const details=f.data.overview(f.base)
  expect(details).toMatchObject({task:{id:f.base.taskId,accepted:false},asset:{name:'测试节点',state:'debugging'},
   benchmark:{runId:'run',steps:[{id:'step',benchmark:'cpu_hpl',args:{benchmark:'cpu_hpl',mode:'mp'}}]}})
  expect(JSON.stringify(details)).not.toContain('never-send')
  expect(f.data.revision(f.base)).toMatchObject({runId:'run',controlRevision:1,steps:[{id:'step',status:'running'}]})
  expect(f.data.coverage(f.base)).toEqual({coverage:null})
  expect(f.data.receipts(f.base).receipts.map(r=>r.id)).toEqual(['own-2','own-1'])
  const topology=f.data.topology({sessionId:'assistant',filterState:'debugging'})
  expect(topology.items).toMatchObject([{objectRef:'node:test',displayName:'测试节点'}])
  expect(JSON.stringify(topology)).not.toContain('physical:internal')
  expect(()=>f.data.topology({sessionId:'ordinary'})).toThrow('assistant_scope_denied')
  expect(()=>f.data.topology({sessionId:'assistant',filterState:'borrowed'})).toThrow('unknown_lifecycle_state')
 }finally{f.destroy()}
})

it('reports a bounded transport outage separate from the latest status; rechecks session authority after an awaited provider poll',async()=>{
 const f=fixture()
 try{
  f.db.writeTx(d=>{
   d.prepare("UPDATE ops_operations SET effect_state='unknown',last_poll_at=730000,last_poll_error='original_lookup_unavailable' WHERE operation_id='operation'").run()
   const rec=d.prepare(`INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_verified,outcome,received_at)
   VALUES(?,'operation','visible-provider','original-key',1,'remote-job',0,'unknown',?)`)
   rec.run('lost-1',720_000);rec.run('lost-2',730_000)
  })
  const r=await f.data.poll({...f.base,operationId:'operation',sinceSeq:3})
  expect(r.operation).toMatchObject({state:'remote_running',control:'unreachable',firstControlFailureAt:720_000,lastSuccessfulControlAt:700_000,lastProgressAt:null,waitClosed:false})
  const delayed=new DockDataService(f.store,{
   async pollOperation(){
    new AssistantIdentity(f.db).rebind({sessionId:'assistant',targetSessionId:'new-authority',expectedRevision:1,requestKey:'change-during-poll',cutoff:0})
    return {} as Awaited<ReturnType<import('../packages/plugin-cluskit-ops/src/index.ts').CluskitOps['pollOperation']>>
   },
   coverage(){throw Error('not exercised')},readOriginal(){throw Error('not exercised')},
  })
  await expect(delayed.poll({...f.base,operationId:'operation'})).rejects.toThrow('assistant_scope_denied')
 }finally{f.destroy()}
})

it('checks the actual Typert owner and authoritative session on every Dock read',async()=>{
 const f=fixture(),req=createRequire(import.meta.url),dsh=createRequire(req.resolve('@deepseek-ai/dsh/package.json'))
 const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
 const load=(name:string,mod=base)=>import(pathToFileURL(mod.resolve(name)).href) as Promise<any>
 const {Context}=await load('@deepseek-ai/cordis',dsh),ctx=new Context()
 try{
  for(const name of ['typert-registry','api-remote-access','api-gateway','session-store','session-projection'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(f.home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  ctx.provide('cluskitDb',f.store)
  await installUi(ctx)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url)))
  const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:object,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ui',method,args:{request}})
  await expect(send('dockOverview',f.base,guest)).rejects.toThrow()
  await expect(send('dockPoll',{...f.base,operationId:'operation',isOwner:true},guest)).rejects.toThrow()
  await expect(send('dockPoll',{...f.base,operationId:'operation',isOwner:true})).rejects.toThrow()
  await expect(send('dockOverview',{...f.base,sessionId:'ordinary'})).rejects.toThrow()
  await expect(send('dockOriginal',{...f.base,resultId:'foreign-source'})).rejects.toThrow()
  expect(await send('dockOverview',f.base)).toMatchObject({task:{id:f.base.taskId,title:'HPL 长时任务'}})
  expect(await send('dockPoll',{...f.base,operationId:'operation',sinceSeq:1})).toMatchObject({logs:[{seq:3}]})
 }finally{await ctx.fiber.dispose();f.destroy()}
})

it('cancels a closed Dock request without manufacturing data or retrying the original operation',async()=>{
 const f=fixture()
 try{
  let calls=0,complete!:()=>void
  const providerWait=new Promise<void>(resolve=>{complete=resolve})
  const fromProvider=new DockDataService(f.store,{
   async pollOperation(){
    calls++;await providerWait
    return {} as Awaited<ReturnType<import('../packages/plugin-cluskit-ops/src/index.ts').CluskitOps['pollOperation']>>
   },
   coverage(){throw Error('not exercised')},readOriginal(){throw Error('not exercised')},
   async chartProgress(){throw Error('fixture secret api_key=never-export')},
  })
  const c=new AbortController(),pending=fromProvider.poll({...f.base,operationId:'operation'},c.signal)
  c.abort(new DOMException('Dock switched','AbortError'))
  await expect(pending).rejects.toMatchObject({name:'AbortError'})
  expect(calls).toBe(1);complete()
  const chart=await fromProvider.chart({...f.base,operationId:'operation'})
  expect(chart).toMatchObject({series:[],matrices:[],warnings:expect.arrayContaining(['本次未取得实时测量，仍保留已有证据。'])})
  expect(JSON.stringify(chart)).not.toContain('never-export')
  await expect(fromProvider.chart({...f.base,operationId:'other-op'})).rejects.toThrow('assistant_operation_scope_denied')
 }finally{f.destroy()}
})

it('distinguishes sent, acknowledged, explicit queueing, real running and verified cancellation from an allocated job ID',async()=>{
 const f=fixture()
 try{
  const q={...f.base,operationId:'operation'}
  const add=(id:string,outcome:string,at:number,job='remote-job',verified=0)=>f.db.writeTx(tx=>{
   tx.prepare(`INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_verified,outcome,received_at)
    VALUES(?,'operation','visible-provider','original-key',1,?,?,?,?)`).run(id,job,verified,outcome,at)
  })
  expect((await f.data.poll({sessionId:'assistant',taskId:f.otherId,operationId:'other-op'})).operation.state).toBe('dispatched')
  add('later-ack','accepted',710_000)
  expect((await f.data.poll(q)).operation.state).toBe('accepted')
  add('queued-real','queued',715_000)
  add('spoof-runnable','running',716_000,'other-job')
  const queued=await f.data.poll(q)
  expect(queued.operation.state).toBe('queued')
  expect(queued.logs.map(l=>l.time)).not.toContain(716_000)
  f.db.writeTx(tx=>tx.prepare("UPDATE ops_operations SET effect_state='unknown',last_poll_error='original_lookup_unavailable',last_poll_at=720000 WHERE operation_id='operation'").run())
  add('watch-failed','unknown',720_000)
  expect((await f.data.poll(q)).operation).toMatchObject({state:'queued',control:'unreachable'})
  add('definite-run','running',730_000)
  expect((await f.data.poll(q)).operation.state).toBe('remote_running')
  add('verified-cancel','cancelled',740_000,'remote-job',1)
  f.db.writeTx(tx=>{
   tx.prepare("UPDATE ops_operations SET effect_state='failed',last_poll_error=NULL,last_poll_at=740000 WHERE operation_id='operation'").run()
   tx.prepare("UPDATE ops_waits SET closed_at=740000,close_reason='cancelled' WHERE operation_id='operation'").run()
  })
  add('late-earlier-run','running',739_000)
  expect((await f.data.poll(q)).operation).toMatchObject({state:'cancelled',waitClosed:true})
 }finally{f.destroy()}
})
