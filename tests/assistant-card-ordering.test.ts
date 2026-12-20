import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {OpsDatabase,AssistantInbox,RouterState,TaskControl,bindAssistantIdentityIn,stampAssistantObjectIn,acquireRuntimeOwner} from '@cluskit/plugin-ops-store'
import {installAssistantRouter} from '../packages/plugin-ops-ui/src/assistant-router.ts'

function createFixture(sessionId='assistant'){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-card-order-')))
 mkdirSync(join(home,'cluskit'),{recursive:true,mode:0o700})
 const db=new OpsDatabase(join(home,'cluskit','ops.db'),true)
 const owner=acquireRuntimeOwner(home,'embedded')
 const inbox=new AssistantInbox(db)
 const router=new RouterState(db,owner)
 Object.assign(db,{assistantInbox:inbox,router,controlPlane:{role:'embedded'}})

 const assistantId=db.writeTx(d=>bindAssistantIdentityIn(d,sessionId,1000).assistantId)
 const generation=db.readTx(d=>Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation))

 const events:string[]=[]
 const offers:Array<Record<string,unknown>>=[]
 const effects:Array<()=>void>=[]

 const services:Record<string,unknown>={
  cluskitDb:db,
  rsiEval:{manifest:{registerRouter:()=>{}}},
  cluskitUi:{
   cards:{
    offer:async(req:Record<string,unknown>)=>{
     events.push(`offer:${String(req.action)}`)
     offers.push(req)
    },
   },
  },
 }
 const ctx={
  get:(name:string)=>services[name],
  cluskitDb:db,
  logger:{warn:()=>{},info:()=>{},error:()=>{}},
  on:()=>()=>{},
  effect:(fn:()=>void|(()=>void))=>{const ret=fn();if(typeof ret==='function')effects.push(ret)},
 } as any

 const project=async()=>{events.push('project')}
 const host=installAssistantRouter(ctx,{project})

 const seedDiscovery=(id:string,leaseId:string,runState:string)=>{
  const now=Date.now()
  return db.writeTx(d=>{
   const taskId=TaskControl.createTaskIn(d,sessionId,`发现任务 ${id}`,'discovery')
   stampAssistantObjectIn(d,'task',taskId,assistantId)
   const runId=`run-${id}`
   d.prepare(`INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,policy_revision,input_watermark,created_at,updated_at)
    VALUES(?,?,1,'hash',1,?,'user_input',?,1,'discover','readonly_worker',?,1,0,?,?)`).run(runId,taskId,generation,`input-${id}`,runState,now,now)
   d.prepare(`INSERT INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,enabled,revision,updated_at)
    VALUES(?,?, 'inband_ssh','{}','0 0 * * *',0,1,?)`).run('once:'+taskId,`once-${id}`,now)
   d.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
    VALUES(?,?,?, 'scan-1',?,0,?,?)`).run(leaseId,'once:'+taskId,'once:'+taskId,generation,now+60_000,now)
   d.prepare(`INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at)
    VALUES(?,?, 'serial',?, 'ready','{}',?)`).run(`cand-${id}`,leaseId,`sn-${id}`,now)
   return {taskId,runId,leaseId}
  })
 }

 return {
  db,host,events,offers,sessionId,seedDiscovery,
  async close(){
   await host.close()
   for(const cleanup of effects.reverse())cleanup()
   owner.close()
   db.close()
   rmSync(home,{recursive:true,force:true})
  },
 }
}

it('holds off discovery review card while worker run is active and projects before offering once completed',async()=>{
 const f=createFixture()
 try{
  const {leaseId,runId}=f.seedDiscovery('1','lease-1','running')
  f.host.wake(f.sessionId,{immediate:true})
  await f.host.whenIdle()
  expect(f.offers).toHaveLength(0)

  f.db.writeTx(d=>{d.prepare("UPDATE task_runs SET state='completed',updated_at=? WHERE run_id=?").run(Date.now(),runId)})
  f.host.wake(f.sessionId,{immediate:true})
  await f.host.whenIdle()

  expect(f.events).toEqual(['project','offer:cluskit.discovery.review'])
  expect(f.offers).toEqual([{sessionId:f.sessionId,action:'cluskit.discovery.review',batchId:leaseId}])
 }finally{
  await f.close()
 }
})

it('holds off discovery review card while an open discovery_lease wait exists and projects before offering once closed',async()=>{
 const f=createFixture()
 try{
  const {leaseId,runId}=f.seedDiscovery('2','lease-2','waiting')
  const now=Date.now()
  f.db.writeTx(d=>{
   d.prepare(`INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage)
    VALUES('grp-2',?,1,'all','review','failed','timeout')`).run(runId)
   d.prepare(`INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,state)
    VALUES('wait-2','grp-2','external_operation',?,1,'open')`).run('discovery_lease:'+leaseId)
  })

  f.host.wake(f.sessionId,{immediate:true})
  await f.host.whenIdle()
  expect(f.offers).toHaveLength(0)

  f.db.writeTx(d=>{
   d.prepare("UPDATE run_wait_members SET state='satisfied',satisfied_at=? WHERE wait_id='wait-2'").run(now)
   d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE group_id=?').run(now,'grp-2')
  })
  f.host.wake(f.sessionId,{immediate:true})
  await f.host.whenIdle()

  expect(f.events).toEqual(['project','offer:cluskit.discovery.review'])
  expect(f.offers).toEqual([{sessionId:f.sessionId,action:'cluskit.discovery.review',batchId:leaseId}])
 }finally{
  await f.close()
 }
})
