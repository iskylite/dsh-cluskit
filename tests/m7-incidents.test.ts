import {afterEach,describe,expect,it} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {initSql,controlledMcpSql,clusterLedgerSql,operationsSql} from '../packages/plugin-ops-store/src/migrations.ts'
import {OpsDatabase,type Sql} from '../packages/plugin-ops-store/src/db.ts'
import {Incidents,type IncidentMutation} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {NhcService,verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {freezeBenchmarkPreflight} from '../packages/plugin-cluskit-ops/src/preflight.ts'
import {acquirePhysicalHolds,releasePhysicalHolds} from '../packages/plugin-cluskit-ops/src/physical-holds.ts'

const dbs:OpsDatabase[]=[],temps:string[]=[]
afterEach(()=>{for(const db of dbs.splice(0))db.close();for(const dir of temps.splice(0))rmSync(dir,{force:true,recursive:true})})
const generation='0123456789abcdef'.repeat(2),checksum='a'.repeat(64)
type WireResult='healthy'|'unhealthy'|'unknown'
type Issue=ReturnType<Incidents['detail']>
function observation(d:Sql,id:string,target:string,at:number,channel='inband_ssh',serial='HOST-A',address='192.0.2.10'){
 d.prepare("INSERT INTO discovery_observations VALUES(?,?,?,?,?,'healthy',?)").run(id,target,channel,at,at,JSON.stringify({serial,address}))
}
function fixture(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db);let time=1000
 const state={wire:'healthy' as WireResult, calls:0,fetch:undefined as undefined|(()=>Promise<void>)}
 db.writeTx(d=>{
  const a=d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,created_at,updated_at) VALUES(?,?,?,?,'in_service','healthy',1,1)")
  for(const [ref,kind] of [['p','pod'],['a','node'],['b','node'],['card','accelerator'],['s','switch']])a.run(ref!,kind!,ref!,'physical-'+ref)
  d.exec(`INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at)
    VALUES('a','membership','physical_parent','p','a',1),('b','membership','physical_parent','p','b',1),('card','membership','physical_component','a','card',1);
    INSERT INTO discovery_identity_aliases VALUES('serial','a','serial','HOST-A',0,1);
    INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('read','native','stdio','{}','healthy',1,1)`)
  d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,read_only_hint,destructive_hint,definition_digest) VALUES('read','nhc','{}',1,0,?)").run(checksum)
  observation(d,'observed','a',10)
  observation(d,'counter','a',15,'outband_redfish')
  observation(d,'foreign','b',10,'inband_ssh','HOST-B','192.0.2.11')
  observation(d,'future','a',99999,'manual')
 })
 const nhc=new NhcService(db,{
  nhcCatalog:()=>({connectionId:'read',connectionRevision:1,toolDigest:checksum}),
  async callNhc(callId,before){
   before?.();state.calls++;
   const addresses=db.readTx(d=>JSON.parse(String(d.prepare('SELECT addresses_json FROM nhc_checks WHERE check_id=?').get(callId)?.addresses_json)))
   expect(addresses).toEqual(['192.0.2.10'])
   await state.fetch?.()
   if(state.wire==='unknown')throw Error('no response')
   const success=state.wire==='healthy'
   db.writeTx(d=>d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at)
    VALUES(?,'read','nhc','@independent-nhc','{}',?,10,?)`).run(callId,success?'ok':'error',time))
   return {callId,wireDigest:checksum,isError:!success,structured:{mode:'sync',state:'COMPLETE',terminal:true,task_id:'nhc-001',total:1,succeeded:success?1:0,failed:success?0:1,canceled:0,command_results:[{
     node:'192.0.2.10',code:success?0:1,data:{source:'nhc',protocol:'ssh',truncated:false,exit_code:success?0:1,health:state.wire},
   }]}}
  }
 },()=>time)
 nhc.bindSource({connectionId:'read',revision:1,digest:checksum,requestKey:'bind',expectedGeneration:1})
 const incidents=new Incidents(db,{run:q=>nhc.run(q),verify:verifyNhcEvidence},()=>time)
 return {db,incidents,nhc,state,tick:(by=20)=>time+=by,time:()=>time}
}
function req(i:Issue,key:string,gen=1):IncidentMutation{
 return {incidentId:i.incidentId,expectedGeneration:gen,expectedRevision:i.revision,requestKey:key}
}
function start(f:ReturnType<typeof fixture>,originalOperationId?:string){
 return f.incidents.create({targetRef:'a',requestKey:'create',expectedGeneration:1,...(originalOperationId?{originalOperationId}:{})})
}
function investigate(f:ReturnType<typeof fixture>,i=start(f)){
 return f.incidents.advance({...req(i,'observe'),stepNo:2,note:'保留故障观测',observationIds:['observed']})
}
function hypothesis(f:ReturnType<typeof fixture>,i=investigate(f)){
 return f.incidents.addHypothesis({...req(i,'hyp'),summary:'疑似主机链路异常',supportingObservationIds:['observed'],counterObservationIds:['counter']},'model')
}
function maintenance(f:ReturnType<typeof fixture>,i=hypothesis(f)){
 return f.incidents.advance({...req(i,'maintain'),stepNo:3,note:'现场人工复核，已记下支持及反对证据，已执行人工隔离',confirmedHypothesisId:i.hypotheses[0]!.hypothesisId})
}
function status(f:ReturnType<typeof fixture>,ref='a'){
 return f.db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(ref)!.lifecycle_state)
}
function measure(f:ReturnType<typeof fixture>){
 f.db.writeTx(d=>d.exec(`
 INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at)
   VALUES('b-task','ops','benchmark','bench','active','accepted',1,1);
 INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
   VALUES('hist','benchmark_run',1,'ref','histkey','digest','completed',1,1);
 INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at)
   VALUES('run','b-task','p','profile',1,1,1);
 INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id)
   VALUES('step','run','measure','{}','v1','completed','hist');
 INSERT INTO benchmark_results(result_id,step_id,operation_id,object_ref,metrics_json,evidence_uri,parser_version,recorded_at)
   VALUES('R-a','step','hist','a','{"value":42}','test/a','v1',1),('R-b','step','hist','b','{"value":99}','test/b','v1',1),
   ('R-p','step','hist','p','{"value":44}','test/p','v1',1),('R-card','step','hist','card','{"value":32}','test/card','v1',1);
 INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,member_snapshot_sha256,accepted_at)
   VALUES('accepted','p','b-task','accepted','scope',1)`))
}
describe('M7 incident five-stage G4 gates',()=>{
 it('starts observe-only, forbids model evidence as a closure, then requires human NHC signoff',async()=>{
  const f=fixture(),i=start(f)
  expect(i).toMatchObject({stepNo:1,observeOnly:true,status:'open',revision:1})
  expect(i.steps.map(r=>r.status)).toEqual(['in_progress','pending','pending','pending','pending'])
  expect(()=>f.incidents.advance({...req(i,'skip'),stepNo:5,note:'试图越过实测'})).toThrow('incident_stage_out_of_order')
  const h=hypothesis(f,investigate(f,i))
  expect(h.hypotheses[0]).toMatchObject({createdBy:'model',supportingObservationIds:['observed'],counterObservationIds:['counter']})
  expect(h.confirmedHypothesisId).toBeNull();expect(status(f)).toBe('in_service')
  const m=maintenance(f,h)
  expect(m.confirmedHypothesisId).toBe(h.hypotheses[0]!.hypothesisId);expect(status(f)).toBe('maintenance')
  f.tick()
  const good=await f.incidents.recheck({...req(m,'safe'),note:'人工要求独立复查'})
  expect(good).toMatchObject({stepNo:5,status:'recheck_pending',observeOnly:true})
  expect(status(f)).toBe('maintenance');expect(f.state.calls).toBe(1)
  f.tick()
  const signed={...req(good,'sign'),stepNo:5 as const,note:'人工确认本次复检，签收'}
  const done=f.incidents.advance(signed)
  expect(done).toMatchObject({status:'closed',finalLifecycle:'in_service',observeOnly:true})
  expect(status(f)).toBe('in_service');expect(done.steps.every(s=>s.status==='completed')).toBe(true)
  expect(f.incidents.advance(signed)).toEqual(done)
  expect(()=>f.incidents.advance({...signed,note:'其他证据'})).toThrow('request_key_conflict')
 })
 it('requires anchored, distinct support and counter-evidence, with no future or missing evidence',()=>{
  const f=fixture(),i=start(f)
  for(const ref of ['foreign','missing','future']){
    expect(()=>f.incidents.advance({...req(i,'observe-wrong'),stepNo:2,note:'核对观测',observationIds:[ref]})).toThrow('incident_evidence_unbound')
  }
  const j=investigate(f,i)
  const q={...req(j,'hyp-wrong'),summary:'仅是可能的假设',supportingObservationIds:['observed'],counterObservationIds:['foreign']}
  expect(()=>f.incidents.addHypothesis(q,'model')).toThrow('incident_evidence_unbound')
  expect(()=>f.incidents.addHypothesis({...q,counterObservationIds:['observed']},'model')).toThrow('incident_evidence_not_distinct')
  expect(()=>f.incidents.addHypothesis({...q,counterObservationIds:[]},'model')).toThrow('incident_evidence_required')
  expect(()=>f.incidents.advance({...req(j,'confirm'),stepNo:3,note:'不能凭空确认',confirmedHypothesisId:'hypothesis:absent'})).toThrow('incident_confirmed_hypothesis_required')
  expect(f.incidents.detail(i.incidentId).hypotheses).toEqual([])
 })
 it('rejects stale owner revisions, direct SQL closure, and duplicate active incident or non-leaf target',()=>{
  const f=fixture(),i=start(f),j=investigate(f,i)
  expect(()=>f.incidents.create({targetRef:'a',requestKey:'duplicate',expectedGeneration:1})).toThrow('incident_already_open')
  expect(()=>f.incidents.create({targetRef:'p',requestKey:'group',expectedGeneration:1})).toThrow('incident_target_ineligible')
  expect(()=>f.incidents.advance({...req(i,'stale'),stepNo:2,note:'不能覆盖较新修订',observationIds:['observed']})).toThrow('stale_incident_revision')
  expect(()=>f.db.writeTx(d=>d.prepare("UPDATE incidents SET status='closed',current_step=5,revision=revision+1 WHERE incident_id=?").run(i.incidentId))).toThrow('invalid_incident_transition')
  expect(f.incidents.detail(i.incidentId)).toEqual(j)
 })
 it.each(['unhealthy','unknown'] as const)('keeps maintenance on %s and retries under same incident, not a new ticket',async wire=>{
  const f=fixture(),m=maintenance(f)
  f.state.wire=wire;f.tick()
  const q={...req(m,'first'),note:'用当前故障记录进行独立复检'}
  const bad=await f.incidents.recheck(q)
  expect(bad).toMatchObject({stepNo:4,status:'recheck_pending',nhcEvidenceId:null,rechecks:[{outcome:wire}]})
  expect(status(f)).toBe('maintenance')
  expect(await f.incidents.recheck(q)).toEqual(bad);expect(f.state.calls).toBe(1)
  expect(()=>f.incidents.advance({...req(bad,'premature'),stepNo:5,note:'尚未通过'})).toThrow('incident_stage_out_of_order')
  f.state.wire='healthy';f.tick()
  const next=await f.incidents.recheck({...req(bad,'second'),note:'原位重跑复检'})
  expect(next.incidentId).toBe(m.incidentId);expect(next.stepNo).toBe(5);expect(next.rechecks.map(r=>r.outcome)).toEqual([wire,'healthy'])
  expect(f.state.calls).toBe(2)
 })
 it('records only actual related replacement and invalidates exact hardware, results and POD acceptance atomically',async()=>{
  const f=fixture();measure(f);const m=maintenance(f)
  f.tick()
  expect(()=>f.incidents.recordReplacement({...req(m,'invalid'),note:'替换无关部件',componentRef:'b'})).toThrow('incident_component_unbound')
  const r=f.incidents.recordReplacement({...req(m,'replace'),note:'更换对应加速卡',componentRef:'card'})
  expect(r).toMatchObject({stepNo:3,partsReplaced:true,nhcEvidenceId:null})
  const snapshot=f.db.readTx(d=>({
   drift:d.prepare("SELECT object_ref,cause,evidence_ref FROM asset_drift_events ORDER BY object_ref").all(),
   results:d.prepare('SELECT result_id,metrics_json,applicability FROM benchmark_results ORDER BY result_id').all(),
   delivery:d.prepare("SELECT stage,revision,accepted_at FROM pod_deliveries WHERE delivery_id='accepted'").get(),
   identity:d.prepare("SELECT physical_key,health_state FROM ops_assets WHERE object_ref='card'").get(),
  }))
  expect(snapshot.drift).toEqual(['a','card','p'].map(object_ref=>({object_ref,cause:'hardware_changed',evidence_ref:r.incidentId})))
  expect(snapshot.results.map(r=>[r.result_id,r.applicability])).toEqual([['R-a','review_required'],['R-b','current'],['R-card','review_required'],['R-p','review_required']])
  expect(snapshot.results[0]!.metrics_json).toBe('{"value":42}')
  expect(snapshot.delivery).toEqual({stage:'review_required',revision:2,accepted_at:1})
  expect(snapshot.identity).toEqual({physical_key:'physical-card',health_state:'unknown'})
  await expect(f.incidents.recheck({...req(r,'stale'),note:'旧识别不能充当复检'})).rejects.toThrow('replacement_awaiting_identity_review')
  f.db.writeTx(d=>observation(d,'same-ms','a',f.time()))
  await expect(f.incidents.recheck({...req(r,'same-ms'),note:'换件记录同毫秒采样不能证明先后'})).rejects.toThrow('replacement_awaiting_identity_review')
  f.tick();f.db.writeTx(d=>observation(d,'new','a',f.time()))
  const ok=await f.incidents.recheck({...req(r,'new-hardware'),note:'已重新采集带内身份，发起独立复检'})
  expect(ok.stepNo).toBe(5);expect(f.state.calls).toBe(1)
  const closed=f.incidents.advance({...req(ok,'sign'),stepNo:5,note:'复检通过，硬件换过，重新走验收'})
  expect(closed.finalLifecycle).toBe('pending_review');expect(status(f)).toBe('pending_review')
  expect(status(f,'p')).toBe('in_service') // Historical in-service POD state is not rewritten as another lifecycle action.
 })
 it('bars both planned and direct new benchmark claims through a node, its POD or its card during maintenance',()=>{
  const f=fixture(),capacity={providerId:'bench',available:true,revision:1,maxNodes:8,maxDevices:8,maxConcurrentOperations:2,maxParallelism:2}
  const preview=()=>f.db.readTx(d=>freezeBenchmarkPreflight(d,{
    scope:'node',targetRef:'a',targets:[{objectRef:'a',deviceRefs:[]}],nodeCount:1,deviceCount:0,
    concurrency:1,verification:'auto_verifiable',parserVersion:'cpu_hpl.v1',
  },capacity,f.time()))
  expect(preview().targets[0]?.objectRef).toBe('a')
  maintenance(f)
  expect(preview).toThrow('benchmark_target_unavailable')
  f.db.writeTx(d=>d.exec(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES('blocked','benchmark_run',1,'peer','would-run','digest','prepared',1,1);
    INSERT INTO ops_operation_bindings VALUES('blocked','peer:version','digest','{}')`))
  for(const target of ['a','p','card'])expect(()=>f.db.writeTx(d=>acquirePhysicalHolds(d,{operationId:'blocked',generation:1,objectRefs:[target]},f.time())))
    .toThrow('asset_not_admitted_for_execution')
  expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM physical_holds").get()?.n)).toBe(0)
 })
 it('still forbids administrative direct-close SQL even with an already healthy audited NHC',async()=>{
  const f=fixture(),m=maintenance(f);f.tick()
  const ok=await f.incidents.recheck({...req(m,'healthy-no-owner-signature'),note:'已有健康观测不等于签收'})
  expect(ok.stepNo).toBe(5)
  expect(()=>f.db.writeTx(d=>d.prepare("UPDATE incidents SET status='closed',revision=revision+1 WHERE incident_id=?").run(ok.incidentId))).toThrow('invalid_incident_transition')
  expect(status(f)).toBe('maintenance')
 })
 it('new replacement invalidates an old in-flight NHC result and returns to the same maintenance step',async()=>{
  const f=fixture(),m=maintenance(f);f.tick()
  let unblock!:()=>void;let started!:()=>void;const reached=new Promise<void>(r=>{started=r})
  f.state.fetch=()=>{started();return new Promise<void>(r=>{unblock=r})}
  const pending=f.incidents.recheck({...req(m,'pending'),note:'开始一次可能慢的独立复检'})
  await reached;const running=f.incidents.detail(m.incidentId)
  await expect(f.incidents.recheck({...req(running,'duplicate'),note:'避免重复触发同一检查'})).rejects.toThrow('incident_recheck_already_running')
  f.tick();const r=f.incidents.recordReplacement({...req(running,'urgent-replacement'),note:'晚到的换件记录必须阻断旧复检'})
  unblock()
  expect((await pending)).toMatchObject({stepNo:3,revision:r.revision,partsReplaced:true,rechecks:[{outcome:'superseded'}]})
  expect(status(f)).toBe('maintenance');expect(f.state.calls).toBe(1)
 })
 it('fresh checks do not authorize closure after provider revoke, asset change, or expiry',async()=>{
  const f=fixture(),m=maintenance(f);f.tick()
  const ok=await f.incidents.recheck({...req(m,'safe'),note:'起初健康'})
  expect(ok.stepNo).toBe(5)
  f.db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET definition_digest='changed' WHERE connection_id='read'"))
  expect(()=>f.incidents.advance({...req(ok,'close'),stepNo:5,note:'工具定义变化，不能签收'})).toThrow('healthy_nhc_evidence_required')
  f.db.writeTx(d=>d.prepare("UPDATE mcp_connection_tools SET definition_digest=? WHERE connection_id='read'").run(checksum))
  f.tick(3600_000)
  expect(()=>f.incidents.advance({...req(ok,'close'),stepNo:5,note:'证据过期，不能签收'})).toThrow('healthy_nhc_evidence_required')
  f.db.writeTx(d=>d.exec("UPDATE ops_assets SET revision=revision+1 WHERE object_ref='a'"))
  expect(()=>f.incidents.advance({...req(ok,'close'),stepNo:5,note:'资产修订已改变'})).toThrow('independent_recheck_required')
  expect(status(f)).toBe('maintenance')
 })
 it('cannot borrow another request’s asserted healthy result even for the same asset',async()=>{
  const f=fixture(),m=maintenance(f);f.tick()
  const other=await f.nhc.run({targetRef:'a',requestKey:'not-this-request',expectedGeneration:1})
  const forged=new Incidents(f.db,{run:async()=>({...other,requestKey:'its-own'}),verify:verifyNhcEvidence},f.time)
  const bad=await forged.recheck({...req(m,'its-own'),note:'交叉验表中的真实原键'})
  expect(bad).toMatchObject({stepNo:4,nhcEvidenceId:null,rechecks:[{outcome:'unknown'}]})
  expect(status(f)).toBe('maintenance')
 })
 it('preserves locks and requires the explicitly linked original work to settle before maintenance',()=>{
  const f=fixture()
  f.db.writeTx(d=>{
    d.exec(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
      VALUES('work','benchmark_run',1,'peer','original','digest','prepared',1,1);
      INSERT INTO ops_operation_bindings VALUES('work','peer:version','digest','{}')`)
    acquirePhysicalHolds(d,{operationId:'work',generation:1,objectRefs:['a']},f.time())
    d.exec("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('wait','work','benchmark.await_exit','a',4000)")
  })
  const h=hypothesis(f,investigate(f,start(f,'work')))
  expect(()=>maintenance(f,h)).toThrow('hold_conflict')
  expect(status(f)).toBe('in_service')
  f.db.writeTx(d=>{
    d.exec("UPDATE ops_operations SET remote_job_id='job',effect_state='failed' WHERE operation_id='work'")
    d.prepare("INSERT INTO ops_effect_receipts(receipt_id,operation_id,provider_id,request_key,generation,remote_job_id,remote_exit_generation,remote_execution_state,remote_exit_verified,outcome,received_at) VALUES('exit','work','peer','original',1,'job',?,'EXITED',1,'failed',?)").run(generation,f.time())
    releasePhysicalHolds(d,{operationId:'work',generation:1,providerId:'peer',requestKey:'original',remoteJobId:'job',outcome:'failed',receiptId:'exit'},f.time())
  })
  expect(()=>maintenance(f,h)).toThrow('incident_original_operation_unsettled')
  f.db.writeTx(d=>d.exec("UPDATE ops_waits SET version=2,closed_at=1000,close_reason='proved_exit' WHERE wait_id='wait'"))
  expect(maintenance(f,h).stepNo).toBe(3);expect(status(f)).toBe('maintenance')
 })
 it('quarantines write intents and never promotes a previously undelivered asset',async()=>{
  const f=fixture()
  f.db.writeTx(d=>d.exec("UPDATE ops_assets SET lifecycle_state='debugging' WHERE object_ref='a'"))
  const m=maintenance(f);f.tick()
  f.db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=1,recovery_generation=2 WHERE singleton=1"))
  await expect(f.incidents.recheck({...req(m,'stale'),note:'旧请求'})).rejects.toThrow('stale_recovery_generation')
  await expect(f.incidents.recheck({...req(m,'quarantine',2),note:'隔离时不能写'})).rejects.toThrow('recovery_quarantine')
  expect(f.state.calls).toBe(0)
  const next=fixture()
  next.db.writeTx(d=>d.exec("UPDATE ops_assets SET lifecycle_state='debugging' WHERE object_ref='a'"))
  const n=maintenance(next)
  const ok=await next.incidents.recheck({...req(n,'safe'),note:'独立验证'})
  expect(next.incidents.advance({...req(ok,'sign'),stepNo:5,note:'通过不等于交付'}).finalLifecycle).toBe('pending_review')
 })

 it('preserves two v4 legacy tickets read-only during real migration without claiming or blocking a v5 incident',()=>{
  const dir=mkdtempSync(join(tmpdir(),'incident-v4-'));temps.push(dir)
  const path=join(dir,'ops.db'),old=new DatabaseSync(path)
  try{
   for(const sql of [initSql,controlledMcpSql,clusterLedgerSql,operationsSql])old.exec(sql)
   old.exec(`INSERT INTO schema_migrations VALUES(1,1,'base'),(2,2,'MCP'),(3,3,'ledger'),(4,4,'operations');
    INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('a','node','legacy','in_service',1,1);
    INSERT INTO incidents(incident_id,target_ref,current_step,status,revision,created_at,updated_at) VALUES('old1','a',1,'open',1,1,1),('old3','a',3,'maintenance',4,1,2)`)
  }finally{old.close()}
  const db=new OpsDatabase(path,false,true);dbs.push(db)
  const engine=new Incidents(db,{run:async()=>{throw Error('not connected')},verify:()=>{throw Error('unverified')}},()=>1000)
  expect(engine.detail('old1')).toMatchObject({readOnly:true,stepNo:1})
  expect(engine.detail('old3')).toMatchObject({readOnly:true,stepNo:3})
  expect(()=>engine.advance({incidentId:'old1',expectedRevision:1,expectedGeneration:1,requestKey:'legacy',stepNo:2,note:'历史记录只读',observationIds:['example']})).toThrow('incident_history_read_only')
  expect(engine.create({targetRef:'a',requestKey:'new',expectedGeneration:1})).toMatchObject({readOnly:false,stepNo:1})
  expect(engine.detail('old3').revision).toBe(4)
 })
 it('preserves a late answer from an old recovery generation only as superseded',async()=>{
   const f=fixture(),m=maintenance(f);f.tick()
   let unblock!:()=>void,start!:()=>void;const reached=new Promise<void>(r=>{start=r})
   f.state.fetch=()=>{start();return new Promise<void>(r=>{unblock=r})}
   const wait=f.incidents.recheck({...req(m,'before-recovery'),note:'恢复切换前的复查'})
   await reached
   f.db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1 WHERE singleton=1"))
   unblock()
   expect(await wait).toMatchObject({stepNo:4,nhcEvidenceId:null,rechecks:[{outcome:'superseded'}]})
   expect(status(f)).toBe('maintenance')
 })
})
