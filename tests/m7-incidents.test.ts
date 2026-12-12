import {AssetIdentity,DiscoveryService,LedgerRemote,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {afterEach,describe,expect,it} from 'vitest'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {IncidentRemote,registerQualificationRoutes} from '../packages/plugin-cluskit-ops/src/qualification-remote.ts'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {initSql,controlledMcpSql,clusterLedgerSql,operationsSql} from '../packages/plugin-ops-store/src/migrations.ts'
import {OpsDatabase,type Sql} from '../packages/plugin-ops-store/src/db.ts'
import {bindAssistantIdentityIn,stampAssistantObjectIn} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {Incidents,currentIncidentRecheckIn,assertIncidentRequalificationIn,type IncidentMutation} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {IncidentManualRepair} from '../packages/plugin-cluskit-ops/src/incident-manual-repair.ts'
import {ServingService} from '../packages/plugin-cluskit-ops/src/serving-service.ts'
import {HealthMonitor} from '../packages/plugin-cluskit-ops/src/health-monitor.ts'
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
 const incidents=new Incidents(db,{run:(q,fence)=>nhc.run(q,fence),verify:verifyNhcEvidence},()=>time)
 return {db,incidents,nhc,state,tick:(by=20)=>time+=by,time:()=>time}
}
function observedAfterWork(f:ReturnType<typeof fixture>){
 const source=new AssetIdentity(f.db)
 return (batchId:string,sampledAt:number)=>source.recordBatch({batchId,receivedAt:f.time(),
  observations:[{channel:'inband_ssh',sampledAt,kind:'node',address:'192.0.2.10',serial:'HOST-A',sourceKey:'mcp:read'}]})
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
 it('starts observe-only and retains maintenance after healthy NHC when actual service recovery is unavailable',async()=>{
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
  for(const command of [signed,signed,{...signed,requestKey:'sign-another-key'}]){
   expect(()=>f.incidents.advance(command)).toThrow('incident_serving_adapter_unavailable')
   expect(f.incidents.detail(good.incidentId)).toEqual(good)
   expect(status(f)).toBe('maintenance')
  }
  expect(f.state.calls).toBe(1)
  expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM incident_commands WHERE action='close'").get()!.n)).toBe(0)
 })
 it('retains only fresh owner-bound requalification evidence without changing lifecycle or creating work',async()=>{
  const f=fixture()
  f.db.writeTx(d=>{
   const b=bindAssistantIdentityIn(d,'owner-display',f.time())
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES('incident-task','owner-display','incident','incident','active','accepted',1,1)").run()
   stampAssistantObjectIn(d,'task','incident-task',b.assistantId)
  })
  const i=f.incidents.create({targetRef:'a',requestKey:'create',expectedGeneration:1,taskId:'incident-task'})
  const m=maintenance(f,hypothesis(f,investigate(f,i)))
  const pending={...req(m,'handoff'),sessionId:'owner-display'}
  expect(()=>f.incidents.retainRequalification(pending)).toThrow('incident_stage_out_of_order')
  f.tick()
  const good=await f.incidents.recheck({...req(m,'recheck-handoff'),note:'独立复检'})
  const q={...req(good,'handoff'),sessionId:'owner-display'}
  expect(()=>f.incidents.retainRequalification({...q,sessionId:'other'})).toThrow('assistant_scope_denied')
  expect(()=>f.incidents.retainRequalification({...q,expectedRevision:good.revision-1})).toThrow('stale_incident_revision')
  expect(()=>f.incidents.retainRequalification({...q,requestKey:'probe-result:another'})).toThrow('invalid_incident_reference')
  const proof=f.incidents.retainRequalification(q)
  expect(proof).toMatchObject({incidentId:good.incidentId,incidentRevision:good.revision,generation:1,incidentTaskId:'incident-task',
   targetRef:'a',physicalKey:'physical-a',evidenceId:good.nhcEvidenceId})
  expect(f.incidents.retainRequalification(q)).toEqual(proof)
  expect(()=>f.incidents.retainRequalification({...q,expectedRevision:good.revision-1})).toThrow('request_key_conflict')
  expect(status(f)).toBe('maintenance')
  expect(f.incidents.detail(good.incidentId)).toEqual(good)
  expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM benchmark_runs").get()!.n)).toBe(0)
  expect(()=>f.db.writeTx(d=>d.prepare("UPDATE serving_owner_receipts SET result_json='{}' WHERE request_key='handoff'").run())).toThrow('immutable_serving_evidence')
  expect(()=>f.db.readTx(d=>assertIncidentRequalificationIn(d,q.sessionId,{...proof,physicalKey:'physical-b'}))).toThrow('incident_requalification_changed')
  f.tick()
  await f.incidents.recheck({...req(good,'new-recheck-handoff'),note:'新的独立复检'})
  expect(()=>f.db.readTx(d=>assertIncidentRequalificationIn(d,q.sessionId,proof))).toThrow('incident_requalification_changed')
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
 it('direct replacement: a fast device clock cannot supersede a genuinely newer receipt',async()=>{
  const f=fixture(),m=maintenance(f),observe=observedAfterWork(f)
  const old=f.tick()
  observe('clock-ahead',old+60)
  f.tick()
  const r=f.incidents.recordReplacement({...req(m,'replace'),note:'更换加速卡',componentRef:'card'})
  // The NHC resolver uses the latest device timestamp. An older row with
  // both times after the barrier must not mask the newer row’s stale receipt.
  observe('other-receipt',f.tick())
  f.tick(40)
  await expect(f.incidents.recheck({...req(r,'stale-replacement'),note:'不能按快钟放行'})).rejects.toThrow('replacement_awaiting_identity_review')
  expect(f.state.calls).toBe(0)
  observe('current',f.tick())
  const result=await f.incidents.recheck({...req(r,'fresh-replacement'),note:'已核验最新身份'})
  expect(result.stepNo).toBe(5);expect(f.state.calls).toBe(1);expect(status(f)).toBe('maintenance')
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
  expect(()=>f.incidents.advance({...req(ok,'sign'),stepNo:5,note:'复检通过，硬件换过，重新走验收'})).toThrow('incident_serving_adapter_unavailable')
  expect(f.incidents.detail(ok.incidentId)).toEqual(ok);expect(status(f)).toBe('maintenance')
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
 it('keeps a replaced node in maintenance when a closed ticket supplies the old IP but another serial, or NHC fails',async()=>{
  const f=fixture(),m=maintenance(f)
  const replaced=f.incidents.recordReplacement({...req(m,'ticket-done'),note:'供应商工单已结束，待核换件及健康',componentRef:'card'})
  f.tick();f.db.writeTx(d=>observation(d,'ip-reused','a',f.time(),'inband_ssh','HOST-B'))
  const mismatch=await f.incidents.recheck({...req(replaced,'same-ip'),note:'地址相同，身份仍需核验'})
  expect(mismatch).toMatchObject({stepNo:4,nhcEvidenceId:null,rechecks:[{outcome:'unknown'}]})
  expect(f.state.calls).toBe(0);expect(status(f)).toBe('maintenance')
  f.tick();f.db.writeTx(d=>observation(d,'identity-corrected','a',f.time()))
  f.state.wire='unhealthy'
  const failed=await f.incidents.recheck({...req(mismatch,'check-after-replacement'),note:'更正带内身份后重新独立复检'})
  expect(failed).toMatchObject({stepNo:4,nhcEvidenceId:null,rechecks:[{outcome:'unknown'},{outcome:'unhealthy'}]})
  expect(f.state.calls).toBe(1);expect(status(f)).toBe('maintenance')
  expect(()=>f.incidents.advance({...req(failed,'close-ticket'),stepNo:5,note:'工单已关闭不代表修复成功'})).toThrow('incident_stage_out_of_order')
  expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
 })
 it('rejects an independent check key already occupied by another in-flight read of the same object',async()=>{
  const f=fixture(),m=maintenance(f)
  let release!:()=>void,entered!:()=>void
  const ready=new Promise<void>(ok=>{entered=ok})
  f.state.fetch=()=>{entered();return new Promise<void>(ok=>{release=ok})}
  const prior=f.nhc.run({targetRef:'a',requestKey:'external-check',expectedGeneration:1})
  await ready;f.tick()
  const command={...req(m,'external-check'),note:'维修工单结束，请独立复检'}
  const next=expect(f.incidents.recheck(command)).rejects.toThrow('nhc_request_key_conflict')
  release();await Promise.all([prior,next])
  await expect(f.incidents.recheck(command)).rejects.toThrow('nhc_request_key_conflict')
  expect(f.incidents.detail(m.incidentId)).toEqual(m)
  expect(f.state.calls).toBe(1)
  f.state.fetch=undefined
  const check={...req(m,'independent-check'),note:'本次维修结束后另行独立复检'}
  const valid=await f.incidents.recheck(check)
  expect(valid).toMatchObject({stepNo:5,rechecks:[{outcome:'healthy'}]})
  expect(await f.incidents.recheck(check)).toEqual(valid)
  expect(f.state.calls).toBe(2)
 })
 async function monitoredIncident(){
  const f=fixture()
  f.db.writeTx(d=>bindAssistantIdentityIn(d,'owner-display',f.time()))
  const monitor=new HealthMonitor(f.db,f.nhc,f.incidents,f.time)
  const input={targetRef:'a',category:'nhc',onUnhealthy:'open_incident',intervalMs:30000,freshnessMs:120000,
   unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1} as const
  const rule=monitor.save({...input,previewDigest:monitor.preview(input).previewDigest,requestKey:'save-health'})
  const enabled=monitor.setEnabled({ruleId:rule.ruleId,expectedRevision:rule.revision,expectedGeneration:1,requestKey:'enable-health',enabled:true,previewDigest:rule.previewDigest})
  const sample=async(requestKey:string,health:WireResult)=>{
   f.state.wire=health;f.tick()
   monitor.sampleNow({ruleId:rule.ruleId,expectedRevision:enabled.revision,expectedGeneration:1,requestKey})
   await monitor.tick()
  }
  await sample('first-alert','unhealthy')
  const first=monitor.list().episodes[0]!
  const initial=f.incidents.detail(first.incidentId!)
  return {f,monitor,initial,sample,first}
 }
 it('retains a typed manual repair proposal for a monitored investigation, never a drain, approval, Wait or write',async()=>{
  const {f,initial,first,monitor}=await monitoredIncident()
  const observed=investigate(f,initial)
  const h=hypothesis(f,observed)
  expect(hypothesis(f,observed)).toEqual(h)
  const candidate=h.hypotheses[0]!
  expect(candidate.repairProposal).toMatchObject({
   kind:'manual_repair_v1',state:'proposal_only',executable:false,authorized:false,action:'manual_inspection',
   incidentId:h.incidentId,taskId:h.taskId,hypothesisId:candidate.hypothesisId,episodeId:first.episodeId,
   targetRef:'a',physicalKey:'physical-a',generation:1,source:'model',
   supportingObservationIds:['observed'],counterObservationIds:['counter'],
   drain:{required:true,proof:null},verification:['rediscover_identity','independent_nhc','affected_requalification','fresh_serving_recovery']
  })
  const stored=f.db.readTx(d=>JSON.parse(String(d.prepare("SELECT detail_json FROM incident_commands WHERE request_key='hyp'").get()?.detail_json)))
  expect(stored.repairProposal).toEqual(candidate.repairProposal)
  expect(h).toMatchObject({stepNo:2,status:'open',observeOnly:true})
  expect(status(f)).toBe('in_service')
  // Recording an operator's existing maintenance decision cannot certify a scheduler drain.
  const m=maintenance(f,h)
  expect(m.hypotheses[0]?.repairProposal).toBeUndefined()
  expect(m.nhcEvidenceId).toBeNull()
  expect(f.state.calls).toBe(1)
  for(const table of ['ops_operations','ops_waits','run_wait_members','physical_holds','action_mandates','work_mandates']){
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM '+table).all())).toEqual([])
  }
  await monitor.close()
 })
 async function ownerIncidentRpc(f:ReturnType<typeof fixture>,manualRepair?:IncidentManualRepair){
  const reqDsh=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
  const base=createRequire(reqDsh.resolve('@deepseek-ai/dsh-base/package.json'))
  const load=(name:string)=>import(pathToFileURL(base.resolve('@deepseek-ai/'+name)).href)
  const {Context}=await load('cordis'),ctx=new Context()
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway'])await ctx.plugin((await load(name)).default)
  ctx.provide('cluskitOps',{incidents:f.incidents,manualRepair});registerQualificationRoutes(ctx);await ctx.plugin(IncidentRemote)
  const {Peer}=await load('dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.incident',method,args:{request}})
  return {send,guest,dispose:()=>ctx.fiber.dispose()}
 }
 async function manualWorkOrder(){
  const {f,initial,monitor}=await monitoredIncident()
  const m=maintenance(f,hypothesis(f,investigate(f,initial)))
  const state={reads:0,identity:'site-v1',fault:'',arrive:undefined as undefined|(()=>void)}
  const parser='cluskit_serving_scheduler_v1'
  const fields={contract:'string',objectRef:'string',physicalKey:'string',observedAt:'integer',serving:'boolean',drained:'boolean',state:'string'}
  const outputSchema={type:'object',additionalProperties:false,required:Object.keys(fields),
   properties:{...Object.fromEntries(Object.entries(fields).map(([k,type])=>[k,{type}])),contract:{type:'string',const:parser}}}
  const gateway={
   servingReadCatalogIn:()=>{if(state.fault==='unreviewed')throw Error('serving_profile_unavailable');return {outputSchema,credentialIdentity:state.identity}},
   async readServingTool(_selection:unknown,_revision:number,args:{targets:string[];requestKey:string},fence:()=>void){
    fence();state.reads++
    expect(args.targets).toEqual(['192.0.2.10'])
    expect(args.requestKey).toBe('repair-drain:start-ticket')
    if(state.fault==='lost')throw Error('reply unavailable')
    state.arrive?.()
    return {isError:false,data:{contract:parser,objectRef:'a',physicalKey:state.fault==='foreign'?'physical-b':'physical-a',
     observedAt:f.time()-(state.fault==='stale'?1:0),serving:false,drained:state.fault!=='busy',
     state:state.fault==='draining'?'DRAINING':'DRAINED'}}
   }
  }
  const selection={connectionId:'read',toolName:'scheduler_probe',toolDigest:checksum,
    argsTemplate:{nodes:{$cluskit:'targetsCsv'},sync:true},resultMapping:'model' as const}
  const profile={profileId:'scheduler',name:'scheduler',revision:1,scheduler:{parser,selection,revision:1},
   probe:{parser:'cluskit_serving_probe_v1',selection,revision:1},onlineBinding:{bindingId:'invalid',version:1,sha256:checksum},
   sampleIntervalMs:100,stabilityWindowMs:200,maxSampleAgeMs:5000,compensation:'none'} as const
  const serving=new ServingService(f.db as never,f.nhc,gateway as never,[profile],f.time)
  const restart=()=>new IncidentManualRepair(f.db,f.incidents,serving,f.time)
  const service=restart(),{send,guest,dispose}=await ownerIncidentRpc(f,service)
  const scope={incidentId:m.incidentId,sessionId:'owner-display',expectedBindingRevision:1,expectedRevision:m.revision,
   expectedGeneration:1,profileId:'scheduler',ticketRef:'TKT-42'}
  const preview=await send('previewManualRepair',scope)
  const begin={...scope,requestKey:'start-ticket',previewDigest:preview.previewDigest,confirmed:true} as const
  const lookup={sessionId:scope.sessionId,incidentId:scope.incidentId,requestKey:begin.requestKey}
  const report=(waitId:string)=>({sessionId:scope.sessionId,incidentId:scope.incidentId,expectedBindingRevision:1,expectedGeneration:1,
   expectedRevision:m.revision,requestKey:'done-ticket',ticketRef:'TKT-42',confirmed:true,partsReplaced:false,waitId})
  const holds=()=>f.db.readTx(d=>d.prepare('SELECT * FROM physical_holds WHERE released_at IS NULL').all())
  const close=async()=>{await dispose();await service.close();await serving.close();await monitor.close()}
  return {f,m,state,service,restart,scope,preview,begin,lookup,report,holds,send,guest,close}
 }
 it('a work-order form only offers reviewed read sources and that owner’s exact current Wait; no action or drain is implied',async()=>{
  const {f,m,state,service,scope,begin,send,report,holds,guest,close}=await manualWorkOrder()
  try{
   const {ticketRef,profileId,...base}=scope,q={...base,taskId:m.taskId}
   const options=(input:object=q)=>send('manualRepairOptions',input)
   await expect(send('manualRepairOptions',q,guest)).rejects.toThrow()
   for(const wrong of [{sessionId:'other'},{expectedBindingRevision:2},{taskId:'another'},{expectedGeneration:2},
     {expectedRevision:m.revision-1},{profileId},{ticketRef},{waitId:'fake'},{expectedGeneration:undefined}])
    await expect(options({...q,...wrong})).rejects.toThrow()
   const changes=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()?.n)
   const n=changes()
   const listing=await options()
   expect(listing).toEqual({targetRef:'a',physicalKey:'physical-a',profiles:[{profileId,name:'scheduler',revision:1,
    readDigest:expect.stringMatching(/^[0-9a-f]{64}$/)}],report:null})
   expect(changes()).toBe(n);expect(state.reads).toBe(0);expect(holds()).toHaveLength(0)
   state.fault='unreviewed';expect((await options()).profiles).toEqual([])
   await expect(send('beginManualRepair',begin)).rejects.toThrow()
   state.fault=''
   await send('beginManualRepair',begin)
   expect(await options()).toMatchObject({profiles:[],report:null})
   await service.tick()
   const o=await options()
   expect(o).toEqual({targetRef:'a',physicalKey:'physical-a',profiles:[],report:{waitId:expect.stringMatching(/^manual-repair:/u),
    ticketRef,requestKey:begin.requestKey,physicalKey:'physical-a'}})
   expect(state.reads).toBe(1);expect(holds()).toHaveLength(1)
   const credential=report(o.report.waitId)
   await expect(send('reportManualRepair',{...credential,partsReplaced:undefined})).rejects.toThrow()
   await expect(send('reportManualRepair',{...credential,expectedBindingRevision:2})).rejects.toThrow()
   const ack=await send('reportManualRepair',credential)
   const {matchesWorkOrderReceipt}=await import('../packages/plugin-ops-ui/client/incident-work-order.tsx')
   const ref={requestKey:begin.requestKey,reportKey:credential.requestKey,waitId:credential.waitId}
   const exact={taskId:q.taskId!,incidentId:q.incidentId}
   expect(matchesWorkOrderReceipt(ack,ref,exact)).toBe(true)
   expect(matchesWorkOrderReceipt(await send('manualRepairStatus',{sessionId:q.sessionId,incidentId:q.incidentId,requestKey:begin.requestKey}),ref,exact)).toBe(true)
   for(const changed of [{taskId:'other'},{incidentId:'other'},{requestKey:'other'},{reportKey:'another-report'},
     {reportKey:null},{waitId:'other'},{restoreService:true},{stage:null}])
     expect(matchesWorkOrderReceipt({...ack,...changed},ref,exact)).toBe(false)
   expect(await options()).toMatchObject({profiles:[],report:null})
   expect(state.reads).toBe(1);expect(holds()).toHaveLength(1)
  }finally{await close()}
 })
 it.each(['pause','generation','quarantine','identity'] as const)('the work-order form and report reject stale ownership at %s',async change=>{
  const {f,m,service,scope,begin,send,report,holds,close}=await manualWorkOrder()
  try{
   const {ticketRef,profileId,...base}=scope,q={...base,taskId:m.taskId}
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=(await send('manualRepairOptions',q)).report
   if(change==='pause'){
    const rev=Number(f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(m.taskId!)!.control_revision))
    new TaskControl(f.db).control(m.taskId!,'pause',rev,'等待现场确认')
   }
   if(change==='generation')f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2'))
   if(change==='quarantine')f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
   if(change==='identity')f.db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key='different' WHERE object_ref='a'"))
   await expect(send('manualRepairOptions',q)).rejects.toThrow()
   await expect(send('reportManualRepair',report(waitId))).rejects.toThrow()
   expect(holds()).toHaveLength(1)
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM incident_repair_reports').all())).toHaveLength(0)
  }finally{await close()}
 })

 it('incident detail shows only the latest owner-bound work order; opening or refreshing it does not advance work',async()=>{
  const {m,state,service,scope,begin,lookup,send,guest,close}=await manualWorkOrder()
  const q={incidentId:m.incidentId,sessionId:scope.sessionId,taskId:m.taskId,expectedBindingRevision:1}
  const detail=async()=>(await send('detail',q)).manualRepair
  try{
   expect(await detail()).toBeNull()
   await send('beginManualRepair',begin)
   await expect(send('detail',q,guest)).rejects.toThrow()
   for(const invalid of [{...q,sessionId:'other'},{...q,expectedBindingRevision:2},{...q,taskId:'wrong'},
     {incidentId:q.incidentId,sessionId:q.sessionId},{...q,ticketRef:'TKT-42'}])
    await expect(send('detail',invalid)).rejects.toThrow()
   expect(await send('detail',{incidentId:m.incidentId})).not.toHaveProperty('manualRepair')
   const queued={ticketRef:scope.ticketRef,physicalKey:'physical-a',generation:1,stage:'queued',historyOnly:false,
     blocked:true,held:false,partsReplaced:null}
   expect(await detail()).toEqual(queued)
   expect(state.reads).toBe(0)
   state.fault='busy'
   await service.tick()
   expect(await detail()).toEqual({...queued,stage:'not_drained',blocked:false})
   state.fault=''
   const next={...scope,ticketRef:'TKT-43'}
   await send('beginManualRepair',{...next,requestKey:'second',confirmed:true,previewDigest:(await send('previewManualRepair',next)).previewDigest})
   expect(await detail()).toEqual({...queued,ticketRef:next.ticketRef})
   expect((await send('manualRepairStatus',lookup)).stage).toBe('not_drained')
  }finally{await close()}
 })
 it('manual repair Wait: owner commands only, a ticket never proves repair or restores service',async()=>{
  const {f,m,state,service,restart,scope,preview,begin,lookup,report,holds,send,guest,close}=await manualWorkOrder()
  try{
   expect(preview).toMatchObject({deviceWrite:false,restoreService:false,plan:{taskId:m.taskId,incidentId:m.incidentId,physicalKey:'physical-a'}})
   await expect(send('beginManualRepair',begin,guest)).rejects.toThrow()
   await expect(send('beginManualRepair',{...begin,drained:true})).rejects.toThrow('invalid_benchmark_request')
   await expect(send('beginManualRepair',{...begin,confirmed:false})).rejects.toThrow('incident_repair_confirmation_required')
   await expect(send('beginManualRepair',{...begin,ticketRef:'other'})).rejects.toThrow('incident_repair_preview_changed')
   await expect(send('previewManualRepair',{...scope,sessionId:'other'})).rejects.toThrow()
   await expect(send('beginManualRepair',begin)).resolves.toMatchObject({stage:'queued',waitId:null})
   expect(state.reads).toBe(0);expect(holds()).toHaveLength(0)
   await Promise.all([service.tick(),service.tick()])
   const {waitId}=await send('manualRepairStatus',lookup)
   expect(waitId).toMatch(/^manual-repair:/)
   const view=async()=>(await send('detail',{sessionId:scope.sessionId,taskId:m.taskId,incidentId:m.incidentId,expectedBindingRevision:1})).manualRepair
   const waiting={ticketRef:scope.ticketRef,physicalKey:'physical-a',generation:1,stage:'waiting_ticket',historyOnly:false,
     blocked:true,held:true,partsReplaced:null}
   expect(await view()).toEqual(waiting)
   expect(await view()).toEqual(waiting)
   await expect(send('beginManualRepair',begin)).resolves.toMatchObject({stage:'waiting_ticket',waitId})
   expect(state.reads).toBe(1);expect(holds()).toMatchObject([{holder_kind:'maintenance',holder_ref:waitId,physical_key:'physical-a'}])
   expect(()=>f.db.writeTx(d=>d.prepare('UPDATE physical_holds SET released_at=10000').run())).toThrow('incident_repair_hold_unverified')
   await expect(send('recheck',{...req(m,'shortcut'),note:'直接跳过工单'})).rejects.toThrow('incident_repair_wait_pending')
   await expect(send('recordReplacement',{...req(m,'shortcut'),note:'跳过身份核验'})).rejects.toThrow('incident_repair_wait_pending')
   await expect(send('reportManualRepair',{...report(waitId),ticketRef:'wrong'})).rejects.toThrow('incident_repair_binding_changed')
   await expect(send('reportManualRepair',{...report(waitId),expectedGeneration:2})).rejects.toThrow()
   await expect(send('reportManualRepair',{...report(waitId),recheck:true})).rejects.toThrow()
   await expect(send('reportManualRepair',report(waitId))).resolves.toMatchObject({stage:'awaiting_rediscovery'})
   expect(await view()).toEqual({...waiting,stage:'awaiting_rediscovery',partsReplaced:false})
   await service.tick()
   expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   const next=restart();await service.close()
   try{
    f.state.wire='healthy'
    f.tick();f.db.writeTx(d=>observation(d,'wrong-identity','a',f.time(),'inband_ssh','HOST-B'))
    await next.tick();expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
    f.tick();f.db.writeTx(d=>observation(d,'fresh-after-work','a',f.time()))
    await next.tick();await next.tick()
    expect(f.state.calls).toBe(2);expect(state.reads).toBe(1)
    expect(f.incidents.detail(m.incidentId)).toMatchObject({stepNo:5,status:'recheck_pending',rechecks:[{outcome:'healthy'}]})
    expect(holds()).toHaveLength(0);expect(status(f)).toBe('maintenance')
    await expect(send('manualRepairStatus',lookup)).resolves.toMatchObject({stage:'recheck_verified',restoreService:false})
    expect(await view()).toEqual({...waiting,stage:'recheck_verified',partsReplaced:false,blocked:false,held:false})
    await expect(send('reportManualRepair',report(waitId))).resolves.toMatchObject({stage:'recheck_verified'})
    expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
    expect(f.db.readTx(d=>d.prepare('SELECT * FROM incident_repair_releases').all())).toHaveLength(1)
   }finally{await next.close()}
  }finally{await close()}
 })

 // Exercise original-key B02 reconciliation in the real work-order flow.
 // No scan is started; the injected peer can only return an existing result.
 async function readExistingJob(f:ReturnType<typeof fixture>,fault:string){
  const address='192.0.2.10',target=fault==='foreign'?'192.0.2.88':address
  const started=f.tick(),at=f.tick(),job='original-job',id='original-lease'
  const review={revision:1,discoverDigest:checksum,statusDigest:checksum,streamDigest:checksum}
  const scope={targets:[address]},binding={...review,connectionId:'read',kind:'inband_ssh',scope,planRevision:1,originGeneration:1}
  f.db.writeTx(d=>{
   d.prepare(`INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,updated_at)
    VALUES('plan','one','inband_ssh','read',?,'0 * * * *',1)`).run(JSON.stringify({scope,review}))
   d.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,
    lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,binding_json)
    VALUES(?,'plan','original-key',?,1,1,?,'read',1,?,?,?)`).run(id,job,at,started,started+1,JSON.stringify(binding))
   d.prepare(`INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,started_at,lease_id)
    VALUES('plan',?,'running',?,?)`).run(started,started,id)
  })
  const item={node:target,state:'succeeded',data:{asset_discovery:{target,status:'succeeded',observed_at:new Date(at-1).toISOString(),
    ssh:{node_type:'compute',address,serial:'HOST-A'}}}}
  const results=[item,{data:{discovery_outcome:fault==='partial'?'partial':'complete',total:1,succeeded:1}}]
  const calls:string[]=[]
  const source=new DiscoveryService(f.db,{
   async observeDiscoveryLease(key:string,v:number){calls.push(key+':'+v);return {found:true,task_id:job,state:'COMPLETE',results_complete:true,results}},
   async dispatchDiscoveryLease(){calls.push('unexpected');throw Error('no new discovery')}
  } as never,new AssetIdentity(f.db),f.time)
  try{source.reconcilePending(at);await source.drain()}finally{await source.close()}
  expect(calls).toEqual([id+':2'])
  const origin=f.db.readTx(d=>d.prepare(`SELECT n.receipt_sha256 AS receiptSha,n.lease_id AS leaseId,
    json_extract(c.payload_json,'$.observationIds[0]') AS observationId FROM discovery_native_receipts n
    JOIN discovery_candidates c ON c.batch_id=n.lease_id WHERE c.status='admitted' AND c.admitted_asset_ref='a'`).get())
  expect(origin).toBeDefined()
  return origin!
 }
 it.each(['valid','foreign','partial','ambiguous','drift','replacement','missing-link','mutated','unknown'] as const)('manual repair Wait binds only the original native receipt: %s',async mode=>{
  const {f,m,service,begin,lookup,report,holds,send,guest,restart,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=await send('manualRepairStatus',lookup)
   await send('reportManualRepair',{...report(waitId),partsReplaced:mode==='replacement'})
   f.tick()
   if(mode==='replacement')await service.tick()
   const origin=await readExistingJob(f,mode)
   if(mode==='ambiguous')f.db.writeTx(d=>d.exec(`INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,
    primary_identity_value,conflict_asset_ref,status,payload_json,created_at,admitted_asset_ref)
    SELECT 'other-candidate','other-batch',primary_identity_kind,primary_identity_value,conflict_asset_ref,status,payload_json,
      created_at,admitted_asset_ref FROM discovery_candidates WHERE batch_id='original-lease'`))
   if(mode==='missing-link')f.db.writeTx(d=>d.exec("DELETE FROM discovery_candidates WHERE batch_id='original-lease'"))
   if(mode==='mutated')f.db.writeTx(d=>d.exec("UPDATE discovery_scan_leases SET version=version+1 WHERE lease_id='original-lease'"))
   if(mode==='drift')f.state.fetch=async()=>{
    f.tick();f.db.writeTx(d=>observation(d,'new-but-same-address','a',f.time()))
   }
   f.state.wire=mode==='unknown'?'unknown':'healthy';f.tick()
   const query={sessionId:begin.sessionId,taskId:m.taskId,incidentId:m.incidentId,expectedBindingRevision:1,
     expectedGeneration:1,expectedRevision:f.incidents.detail(m.incidentId).revision,expectedWaitId:waitId,
     expectedReportKey:'done-ticket',discoveryLeaseId:origin.leaseId}
   const changes=()=>f.db.readTx(d=>d.prepare("SELECT total_changes() AS n").get()?.n)
   const n=changes(),invalid=['foreign','partial','ambiguous','missing-link','mutated'].includes(mode)
   if(invalid)await expect(send('manualRepairOptions',query)).rejects.toThrow()
   else{
    await expect(send('manualRepairOptions',query,guest)).rejects.toThrow()
    for(const bad of [{expectedWaitId:'none'},{expectedReportKey:'foreign'},{discoveryLeaseId:'unknown'},
      {expectedGeneration:2},{expectedBindingRevision:0},{taskId:'wrong'},{expectedReportKey:undefined}])
      await expect(send('manualRepairOptions',{...query,...bad})).rejects.toThrow()
    expect(await send('manualRepairOptions',query)).toEqual({targetRef:'a',physicalKey:'physical-a',profiles:[],report:null,
     discoveryPreview:{waitId,reportKey:'done-ticket',...origin,authorized:false}})
   }
   expect(changes()).toBe(n);expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   await service.tick();await service.tick()
   const command=f.db.readTx(d=>d.prepare("SELECT detail_json FROM incident_commands WHERE request_key='repair-check:done-ticket'").get())
   expect(status(f)).toBe('maintenance')
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
   if(invalid){
    expect(command).toBeUndefined();expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   }else{
    const unknown=mode==='drift'||mode==='unknown'
    expect(f.state.calls).toBe(2);expect(command).toBeDefined()
    expect(JSON.parse(String(command?.detail_json)).repairDiscovery).toBeUndefined()
    expect(f.incidents.detail(m.incidentId).rechecks).toMatchObject([{outcome:unknown?'unknown':'healthy'}])
    expect(holds()).toHaveLength(unknown?1:0)
    await expect(send('manualRepairOptions',{...query,expectedRevision:f.incidents.detail(m.incidentId).revision})).rejects.toThrow()
    if(unknown){
     await service.close();const next=restart()
     f.state.wire='healthy';f.tick();f.db.writeTx(d=>observation(d,'another','a',f.time()))
     try{await next.tick()}finally{await next.close()}
     expect(f.state.calls).toBe(2);expect(holds()).toHaveLength(1)
     expect((await send('manualRepairStatus',lookup)).stage).toBe('unknown')
    }
   }
  }finally{await close()}
 })

 it.each(['busy','draining','foreign','stale','lost','credential','stop'] as const)('manual repair Wait rejects invalid or changed scheduler result: %s',async fault=>{
  const {f,m,state,service,begin,lookup,holds,send,close}=await manualWorkOrder()
  try{
   state.fault=fault
   await send('beginManualRepair',begin)
   if(fault==='credential')state.identity='new-review'
   if(fault==='stop')state.arrive=()=>{
    const rev=Number(f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(m.taskId!)!.control_revision))
    new TaskControl(f.db).control(m.taskId!,'stop',rev,'停止开单')
   }
   await service.tick();await service.tick()
   expect(state.reads).toBe(fault==='credential'?0:1)
   const result=await send('manualRepairStatus',lookup)
   expect(result.stage).toBe(fault==='busy'?'not_drained':fault==='credential'?'withdrawn':'unknown')
   expect(result.waitId).toBeNull();expect(holds()).toHaveLength(0)
   expect(f.incidents.detail(m.incidentId).stepNo).toBe(3);expect(status(f)).toBe('maintenance')
   expect(f.state.calls).toBe(1)
  }finally{await close()}
 })
 it.each([false,true])('manual repair Wait: a fast device clock cannot make a pre-barrier receipt fresh (replacement=%s)',async partsReplaced=>{
  const {f,m,service,begin,lookup,report,holds,send,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=await send('manualRepairStatus',lookup)
   const observe=observedAfterWork(f)
   const submit=()=>send('reportManualRepair',{...report(waitId),partsReplaced})
   // For replacement, this receipt arrives after the report but before
   // the separate local invalidation of the old hardware qualifications.
   if(partsReplaced)await submit()
   const receivedAt=f.tick()
   observe('clock-ahead',receivedAt+40)
   f.tick()
   if(partsReplaced)await service.tick()
   else await submit()
   const barrier=f.time()
   f.tick(10);f.state.wire='healthy'
   observe('late-old-sample',barrier)
   await service.tick()
   expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   // The device timestamp now looks fresh, but the same observation was
   // already received before the relevant report or replacement barrier.
   f.tick()
   expect(f.db.readTx(d=>d.prepare("SELECT received_at FROM discovery_observations WHERE object_ref='a' AND sampled_at=?")
     .get(receivedAt+40)?.received_at)).toBe(receivedAt)
   await service.tick()
   expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   expect(f.incidents.detail(m.incidentId).rechecks).toHaveLength(0)
   await expect(send('manualRepairStatus',lookup)).resolves.toMatchObject({waitId,stage:'awaiting_rediscovery',restoreService:false})
   observe('post-event',f.tick());await service.tick()
   expect(f.state.calls).toBe(2);expect(holds()).toHaveLength(0)
   await expect(send('manualRepairStatus',lookup)).resolves.toMatchObject({waitId,stage:'recheck_verified',restoreService:false})
   expect(status(f)).toBe('maintenance')
  }finally{await close()}
 })
 it('manual repair Wait: a reported replacement invalidates original qualifications before fresh discovery',async()=>{
  const {f,m,service,begin,lookup,report,holds,send,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=await send('manualRepairStatus',lookup)
   const reply={...report(waitId),partsReplaced:true}
   await send('reportManualRepair',reply)
   f.tick();f.db.writeTx(d=>observation(d,'before-installed','a',f.time()))
   await service.tick();await service.tick()
   expect(f.incidents.detail(m.incidentId)).toMatchObject({stepNo:3,partsReplaced:true})
   expect(f.state.calls).toBe(1);expect(holds()).toHaveLength(1)
   expect(f.db.readTx(d=>d.prepare("SELECT object_ref FROM asset_drift_events WHERE cause='hardware_changed' ORDER BY object_ref").all().map(r=>r.object_ref))).toEqual(['a','card','p'])
   await expect(send('reportManualRepair',{...reply,partsReplaced:false})).rejects.toThrow('request_key_conflict')
   f.tick();f.db.writeTx(d=>observation(d,'after-installed','a',f.time()))
   f.state.wire='healthy';await service.tick();await service.tick()
   expect(f.state.calls).toBe(2);expect(holds()).toHaveLength(0)
   expect(f.incidents.detail(m.incidentId)).toMatchObject({stepNo:5,status:'recheck_pending',partsReplaced:true})
   expect(status(f)).toBe('maintenance')
  }finally{await close()}
 })
 it.each(['stop','unknown','unhealthy','generation','identity','old-key'] as const)('manual repair Wait keeps the hold and does not authorize new action for %s',async fault=>{
  const {f,m,state,service,begin,lookup,report,holds,send,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=await send('manualRepairStatus',lookup)
   await send('reportManualRepair',report(waitId))
   f.tick();f.db.writeTx(d=>observation(d,'post-ticket','a',f.time()))
   f.state.wire=fault==='unknown'||fault==='unhealthy'?fault:'healthy'
   if(fault==='old-key')await f.nhc.run({requestKey:'repair-check:done-ticket',targetRef:'a',expectedGeneration:1})
   if(fault==='generation')f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2'))
   f.state.fetch=async()=>{
    if(fault==='stop'){
     const rev=Number(f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(m.taskId!)!.control_revision))
     new TaskControl(f.db).control(m.taskId!,'stop',rev,'现场中止')
    }
    if(fault==='identity'){f.tick();f.db.writeTx(d=>observation(d,'different','a',f.time(),'inband_ssh','HOST-B'))}
   }
   await service.tick();await service.tick()
   expect(f.state.calls).toBe(fault==='generation'?1:2);expect(state.reads).toBe(1)
   expect(holds()).toHaveLength(1);expect(status(f)).toBe('maintenance')
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM incident_repair_releases').all())).toHaveLength(0)
   const revision=f.incidents.detail(m.incidentId).revision
   const next={...report(waitId),expectedRevision:revision,requestKey:'new-report'}
   if(fault==='unhealthy'){
    expect((await send('manualRepairOptions',{sessionId:begin.sessionId,taskId:m.taskId,incidentId:m.incidentId,
     expectedBindingRevision:1,expectedGeneration:1,expectedRevision:revision})).report).toMatchObject({waitId,requestKey:begin.requestKey})
    await send('reportManualRepair',next)
    f.state.wire='healthy';await service.tick();expect(f.state.calls).toBe(2)
    f.tick();f.db.writeTx(d=>observation(d,'post-repair','a',f.time()))
    await service.tick();expect(f.state.calls).toBe(3)
    expect(holds()).toHaveLength(0);expect(status(f)).toBe('maintenance')
   }else await expect(send('reportManualRepair',next)).rejects.toThrow()
  }finally{await close()}
 })

 it('manual repair Wait: a lost scheduler reply cannot be retried under a different key',async()=>{
  const {state,service,begin,lookup,send,close}=await manualWorkOrder()
  try{
   state.fault='lost';await send('beginManualRepair',begin);await service.tick()
   await expect(send('manualRepairStatus',lookup)).resolves.toMatchObject({stage:'unknown'})
   await expect(send('beginManualRepair',{...begin,requestKey:'wrong-key'})).rejects.toThrow('incident_repair_wait_pending')
   await service.tick();expect(state.reads).toBe(1)
  }finally{await close()}
 })
 it('manual repair Wait: a changed NHC source is not the reviewed recheck',async()=>{
  const {f,service,begin,lookup,report,holds,send,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin);await service.tick()
   const {waitId}=await send('manualRepairStatus',lookup)
   await send('reportManualRepair',report(waitId))
   f.tick();f.db.writeTx(d=>observation(d,'post-ticket','a',f.time()))
   f.nhc.bindSource({connectionId:'read',revision:1,digest:checksum,requestKey:'new-read-review',expectedGeneration:1})
   f.state.wire='healthy';await service.tick()
   expect(holds()).toHaveLength(1);expect(f.state.calls).toBe(1)
   expect(f.incidents.detail(begin.incidentId).stepNo).toBe(3)
  }finally{await close()}
 })

 it.each(['quarantine','other-generation','in-flight'] as const)('manual repair Wait leaves pre-restore requests untouched: %s',async mode=>{
  const {f,state,service,begin,lookup,holds,send,close}=await manualWorkOrder()
  try{
   await send('beginManualRepair',begin)
   const restore=()=>f.db.writeTx(d=>d.exec(mode==='quarantine'?"UPDATE runtime_state SET recovery_quarantine=1,quarantine_reason='recovery'":"UPDATE runtime_state SET recovery_generation=2"))
   if(mode==='in-flight')state.arrive=restore
   else restore()
   await service.tick();await service.tick()
   expect(state.reads).toBe(mode==='in-flight'?1:0)
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM incident_repair_claims').all())).toHaveLength(state.reads)
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM incident_repair_samples').all())).toEqual([])
   await expect(send('manualRepairStatus',lookup)).resolves.toMatchObject({stage:state.reads?'claimed_unknown':'queued'})
   await expect(send('detail',{incidentId:begin.incidentId,sessionId:begin.sessionId,taskId:f.incidents.detail(begin.incidentId).taskId,expectedBindingRevision:1}))
    .resolves.toMatchObject({manualRepair:{historyOnly:true,generation:1,blocked:true,held:false}})
   expect(holds()).toHaveLength(0)
  }finally{await close()}
 })
 it('reads the fixed proposal through owner Typert only; neither a supplied drain nor an action is accepted',async()=>{
  const {f,initial,monitor}=await monitoredIncident()
  const {send,guest,dispose}=await ownerIncidentRpc(f)
  try{
   const observed=await send('advanceStep',{...req(initial,'obs'),stepNo:2,note:'检查来源',observationIds:['observed']})
   const input={...req(observed,'inspect'),summary:'链路异常，需人工核验',supportingObservationIds:['observed'],counterObservationIds:['counter']}
   await expect(send('addHypothesis',input,guest)).rejects.toThrow()
   await expect(send('addHypothesis',{...input,drained:true})).rejects.toThrow('invalid_benchmark_request')
   const h=await send('addHypothesis',input)
   expect(h.hypotheses[0].repairProposal).toMatchObject({kind:'manual_repair_v1',source:'operator',executable:false})
   expect(await send('detail',{incidentId:initial.incidentId})).toEqual(h)
   await expect(send('advanceStep',{...req(h,'manual'),stepNo:3,confirmedHypothesisId:h.hypotheses[0].hypothesisId,note:'排空',drainProof:'config'}))
    .rejects.toThrow('invalid_benchmark_request')
   await expect(send('executeRepair',h.hypotheses[0].repairProposal)).rejects.toThrow()
   expect(status(f)).toBe('in_service')
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
  }finally{await dispose();await monitor.close()}
 })
 it.each(['relapse','source','identity','generation','stop','stale'] as const)('withdraws a repair proposal on %s without erasing its original evidence',async reason=>{
  const {f,initial,monitor,sample}=await monitoredIncident()
  const h=hypothesis(f,investigate(f,initial))
  const old=h.hypotheses[0]?.repairProposal
  expect(old?.kind).toBe('manual_repair_v1')
  if(reason==='relapse'){await sample('recovered','healthy');await sample('again','unhealthy')}
  if(reason==='identity')f.db.writeTx(d=>observation(d,'new-host','a',f.tick(),'inband_ssh','HOST-X'))
  if(reason==='source')f.nhc.bindSource({connectionId:'read',revision:1,digest:checksum,requestKey:'rebind',expectedGeneration:1})
  if(reason==='generation')f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2'))
  if(reason==='stop')f.db.writeTx(d=>d.exec("UPDATE tasks SET control_intent='stop',control_revision=control_revision+1"))
  if(reason==='stale')f.tick(120001)
  expect(f.incidents.detail(h.incidentId).hypotheses[0]?.repairProposal).toBeUndefined()
  const confirm={...req(h,'claim',reason==='generation'?2:1),stepNo:3 as const,note:'已排空',confirmedHypothesisId:h.hypotheses[0]!.hypothesisId}
  expect(()=>f.incidents.advance(confirm)).toThrow('incident_repair_proposal_changed')
  expect(status(f)).toBe('in_service')
  expect(f.db.readTx(d=>JSON.parse(String(d.prepare("SELECT detail_json FROM incident_commands WHERE request_key='hyp'").get()?.detail_json))).repairProposal).toEqual(old)
  await monitor.close()
 })
 it.each(['stop','pause-then-run'] as const)('does not advance an incident on a healthy answer after task %s in flight',async mode=>{
  const {f,initial,monitor}=await monitoredIncident()
  try{
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   f.tick();f.state.wire='healthy'
   const control=new TaskControl(f.db)
   const taskId=m.taskId!
   const rev=Number(f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(taskId)!.control_revision))
   let release!:()=>void;let entered!:()=>void
   const started=new Promise<void>(ok=>{entered=ok})
   f.state.fetch=()=>{entered();return new Promise<void>(ok=>{release=ok})}
   const command={...req(m,'check-after-manual'),note:'等待现场独立复核'}
   const pending=f.incidents.recheck(command)
   await started
   try{
    if(mode==='stop')control.control(taskId,'stop',rev,'终止本次调查')
    else{
     control.control(taskId,'pause',rev,'暂停本次调查')
     control.control(taskId,'run',rev+1,'恢复任务不复用旧的复检')
    }
   }finally{release()}
   const late=await pending
   expect(late).toMatchObject({stepNo:4,nhcEvidenceId:null,rechecks:[{outcome:'superseded'}]})
   expect(status(f)).toBe('maintenance')
   expect(await f.incidents.recheck(command)).toEqual(late)
   expect(f.state.calls).toBe(2)
   expect(f.db.readTx(d=>d.prepare("SELECT health FROM nhc_evidences WHERE health='healthy'").all())).toHaveLength(1)
   if(mode==='stop'){
    await expect(f.incidents.recheck({...req(late,'denied-recheck'),note:'停止后不能新开复检'})).rejects.toThrow('incident_task_not_active')
    expect(f.state.calls).toBe(2)
   }else{
    f.tick();f.state.fetch=undefined
    const next=await f.incidents.recheck({...req(late,'new-recheck'),note:'新控制修订重新申请独立复检'})
    expect(next).toMatchObject({stepNo:5,rechecks:[{outcome:'superseded'},{outcome:'healthy'}]})
    expect(f.state.calls).toBe(3)
   }
  }finally{await monitor.close()}
 })
 it.each(['stop','pause-then-run'] as const)('owner Typert rejects a new handoff after %s; original receipt is read-only',async mode=>{
  const {f,initial,monitor}=await monitoredIncident()
  const {send,guest,dispose}=await ownerIncidentRpc(f)
  try{
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   f.tick();f.state.wire='healthy'
   const check={...req(m,'check-first'),note:'独立检验后进入待重测'}
   await expect(send('recheck',check,guest)).rejects.toThrow()
   const checked=await send('recheck',check)
   const command={...req(checked,'before-stop'),sessionId:'owner-display'}
   const proof=await send('retainRequalification',command)
   const rev=Number(f.db.readTx(d=>d.prepare('SELECT control_revision FROM tasks WHERE id=?').get(m.taskId!)!.control_revision))
   const control=new TaskControl(f.db)
   if(mode==='stop')control.control(m.taskId!,'stop',rev,'停止，保留原件')
   else{
    control.control(m.taskId!,'pause',rev,'暂停')
    control.control(m.taskId!,'run',rev+1,'新控制修订')
   }
   await expect(send('retainRequalification',command)).resolves.toEqual(proof)
   await expect(send('retainRequalification',command,guest)).rejects.toThrow()
   await expect(send('retainRequalification',{...command,requestKey:'after-stop'}))
    .rejects.toThrow(mode==='stop'?'incident_task_not_active':'independent_recheck_required')
   expect(f.db.readTx(d=>currentIncidentRecheckIn(d,m.incidentId))).toBe(false)
   expect(f.db.readTx(d=>d.prepare('SELECT * FROM serving_owner_receipts').all())).toHaveLength(1)
   expect(status(f)).toBe('maintenance')
   expect(f.state.calls).toBe(2)
   for(const table of ['ops_operations','ops_waits','physical_holds','serving_plans']){
    expect(f.db.readTx(d=>d.prepare('SELECT * FROM '+table).all())).toEqual([])
   }
  }finally{await dispose();await monitor.close()}
 })
 async function ownerLedger(f:ReturnType<typeof fixture>){
  const dsh=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
  const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
  const load=(name:string)=>import(pathToFileURL(base.resolve('@deepseek-ai/'+name)).href)
  const {Context}=await load('cordis'),ctx=new Context()
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway'])await ctx.plugin((await load(name)).default)
  ctx.provide('cluskitLedger',{lifecycle:new Lifecycle(f.db,f.time)});await ctx.plugin(LedgerRemote)
  const {Peer}=await load('dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const apply=(request:unknown,peer=owner):Promise<unknown>=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ledger',method:'applyLifecycle',args:{request}})
  return {apply,guest,dispose:()=>ctx.fiber.dispose()}
 }
 it.each([1,2])('owner ledger isolation at step %i keeps the in-service origin until verified recovery',async stage=>{
  const {f,monitor,sample,initial}=await monitoredIncident()
  const {apply,dispose}=await ownerLedger(f)
  try{
   const current=stage===1?initial:investigate(f,initial)
   const snapshot=()=>f.db.readTx(d=>d.prepare(`SELECT a.revision,a.lifecycle_state,q.previous_state,q.maintained_at,
     i.current_step,i.status,total_changes() AS writes FROM incidents i JOIN incident_qualification q USING(incident_id)
     JOIN ops_assets a ON a.object_ref=i.target_ref WHERE i.incident_id=?`).get(initial.incidentId)!)
   const enter={objectRef:'a',targetState:'maintenance',expectedGeneration:1,expectedRevision:snapshot().revision,
    reason:'人工记录临时隔离',requestKey:'emergency',evidenceRef:initial.incidentId}
   const receipt=await apply(enter),isolated=snapshot()
   expect(await apply(enter)).toEqual(receipt);expect(snapshot()).toEqual(isolated)
   expect(isolated).toMatchObject({lifecycle_state:'maintenance',maintained_at:null,current_step:stage,status:'open'})
   await sample('recovery','healthy');f.tick()
   const early=await f.nhc.run({targetRef:'a',expectedGeneration:1,requestKey:'unconnected'})
   expect(early.health).toBe('healthy')
   const exit={objectRef:'a',targetState:'pending_review',expectedGeneration:1,expectedRevision:isolated.revision,
    reason:'人工退出维护',requestKey:'exit',evidenceRef:early.evidenceId}
   const before=snapshot()
   await expect(apply(exit)).rejects.toThrow('independent_recheck_required')
   expect(snapshot()).toEqual(before);expect(before.previous_state).toBe('in_service')
  }finally{await dispose();await monitor.close()}
 })
 it('ledger first cannot downgrade a replaced in-service node to NHC-only closure',async()=>{
  const {f,monitor,sample,initial}=await monitoredIncident()
  const {apply,dispose}=await ownerLedger(f)
  try{
   const revision=f.db.readTx(d=>d.prepare("SELECT revision FROM ops_assets WHERE object_ref='a'").get()!.revision)
   await apply({objectRef:'a',targetState:'maintenance',expectedGeneration:1,expectedRevision:revision,
    reason:'人工记录临时隔离',requestKey:'emergency',evidenceRef:initial.incidentId})
   f.tick()
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   await sample('resolved','healthy');f.tick()
   const changed=f.incidents.recordReplacement({...req(m,'replace'),note:'换件',componentRef:'card'})
   f.tick();f.db.writeTx(d=>observation(d,'rediscovered','a',f.time()))
   f.tick();const checked=await f.incidents.recheck({...req(changed,'check'),note:'独立复检'})
   expect(checked.stepNo).toBe(5)
   const writes=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n)
   const before=writes()
   expect(()=>f.incidents.advance({...req(checked,'sign'),stepNo:5,note:'仅 NHC'})).toThrow('incident_serving_adapter_unavailable')
   expect(writes()).toBe(before);expect(status(f)).toBe('maintenance')
   const evidence=f.db.readTx(d=>d.prepare(`SELECT q.previous_state,json_extract(c.detail_json,'$.stateBefore') AS origin
    FROM incident_qualification q JOIN incident_commands c USING(incident_id)
    WHERE q.incident_id=? AND c.action='maintain' AND c.saved_at=q.maintained_at`).get(initial.incidentId))
   expect(evidence).toEqual({previous_state:'in_service',origin:'in_service'})
   const proof=f.incidents.retainRequalification({...req(checked,'retain'),sessionId:'owner-display'})
   await apply({objectRef:'a',targetState:'pending_review',expectedGeneration:1,expectedRevision:proof.assetRevision,
    reason:'重新验收',requestKey:'exit',evidenceRef:proof.evidenceId})
   expect(status(f)).toBe('pending_review')
   expect(f.incidents.detail(initial.incidentId).status).toBe('recheck_pending')
  }finally{await dispose();await monitor.close()}
 })
 it.each(['before-review','after-replacement'] as const)('a pre-upgrade isolation receipt can veto but cannot prove service restoration: %s',async mode=>{
  const {f,monitor,sample,initial}=await monitoredIncident()
  const {apply,dispose}=await ownerLedger(f)
  try{
   const snapshot=()=>f.db.readTx(d=>d.prepare(`SELECT a.revision,a.lifecycle_state,q.previous_state,q.maintained_at,
     i.current_step,i.status,total_changes() AS writes FROM incidents i JOIN incident_qualification q USING(incident_id)
     JOIN ops_assets a ON a.object_ref=i.target_ref WHERE i.incident_id=?`).get(initial.incidentId)!)
   await apply({objectRef:'a',targetState:'maintenance',expectedGeneration:1,expectedRevision:snapshot().revision,
    reason:'旧版隔离',requestKey:'legacy',evidenceRef:initial.incidentId})
   // Pre-upgrade ledger wrote the asset and its receipt, not the qualification origin.
   f.db.writeTx(d=>d.prepare('UPDATE incident_qualification SET previous_state=NULL WHERE incident_id=?').run(initial.incidentId))
   const exit=(evidenceRef:string)=>apply({objectRef:'a',targetState:'pending_review',expectedGeneration:1,
    expectedRevision:snapshot().revision,reason:'旧版隔离后申请复核',requestKey:'exit',evidenceRef})
   if(mode==='before-review'){
    await sample('resolved','healthy');f.tick()
    const healthy=await f.nhc.run({targetRef:'a',expectedGeneration:1,requestKey:'just-nhc'})
    expect(healthy.health).toBe('healthy')
    const before=snapshot()
    await expect(exit(healthy.evidenceId)).rejects.toThrow('independent_recheck_required')
    expect(snapshot()).toEqual(before)
    return
   }
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   await sample('resolved','healthy');f.tick()
   const changed=f.incidents.recordReplacement({...req(m,'replace'),note:'换件',componentRef:'card'})
   f.tick();f.db.writeTx(d=>observation(d,'rediscovered','a',f.time()))
   f.tick();const checked=await f.incidents.recheck({...req(changed,'check'),note:'独立复检'})
   const before=snapshot()
   expect(before).toMatchObject({previous_state:'maintenance',lifecycle_state:'maintenance',current_step:5,status:'recheck_pending'})
   await expect(exit(checked.nhcEvidenceId!)).rejects.toThrow('incident_maintenance_origin_unverified')
   expect(()=>f.incidents.advance({...req(checked,'close'),stepNo:5,note:'仅复检'})).toThrow('incident_maintenance_origin_unverified')
   expect(()=>f.incidents.retainRequalification({...req(checked,'retain'),sessionId:'owner-display'})).toThrow('incident_requalification_ineligible')
   expect(snapshot()).toEqual(before)
  }finally{await dispose();await monitor.close()}
 })
 it('cannot substitute a fresh NHC for a missing owner binding after an in-service replacement',async()=>{
  const f=fixture(),m=maintenance(f),{apply,dispose}=await ownerLedger(f)
  try{
   f.db.writeTx(d=>bindAssistantIdentityIn(d,'owner-display',f.time()))
   f.tick();const r=f.incidents.recordReplacement({...req(m,'replace'),note:'换件后待核对任务',componentRef:'card'})
   f.tick();f.db.writeTx(d=>observation(d,'rediscovered','a',f.time()))
   f.tick();const checked=await f.incidents.recheck({...req(r,'check'),note:'独立复检'})
   expect(checked).toMatchObject({stepNo:5,taskId:null})
   const snapshot=()=>f.db.readTx(d=>d.prepare(`SELECT revision,lifecycle_state,total_changes() AS writes FROM ops_assets WHERE object_ref='a'`).get()!)
   const before=snapshot()
   expect(()=>f.incidents.retainRequalification({...req(checked,'retain'),sessionId:'owner-display'})).toThrow('incident_task_unbound')
   await expect(apply({objectRef:'a',targetState:'pending_review',expectedGeneration:1,expectedRevision:before.revision,
    reason:'无任务绑定',requestKey:'exit',evidenceRef:checked.nhcEvidenceId})).rejects.toThrow('incident_requalification_required')
   expect(snapshot()).toEqual(before);expect(status(f)).toBe('maintenance')
  }finally{await dispose()}
 })
 it.each(['missing','superseded','unchanged'] as const)('owner ledger retains the current handoff before a replaced in-service node leaves maintenance: %s',async mode=>{
  const {f,monitor,sample,initial}=await monitoredIncident()
  const {apply,dispose}=await ownerLedger(f)
  try{
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   await sample('resolved','healthy');f.tick()
   let current=m
   if(mode!=='unchanged'){
    current=f.incidents.recordReplacement({...req(m,'replace'),note:'更换加速卡',componentRef:'card'})
    f.tick();f.db.writeTx(d=>observation(d,'rediscovered','a',f.time()))
   }
   f.tick()
   let checked=await f.incidents.recheck({...req(current,'check'),note:'独立复检'})
   const retain=(key:string)=>f.incidents.retainRequalification({...req(checked,key),sessionId:'owner-display'})
   if(mode==='superseded'){
    const old=retain('first')
    f.tick();checked=await f.incidents.recheck({...req(checked,'retry'),note:'重新独立复检'})
    expect(checked.nhcEvidenceId).not.toEqual(old.evidenceId)
   }
   expect(checked.stepNo).toBe(5)
   const revision=f.db.readTx(d=>d.prepare("SELECT revision FROM ops_assets WHERE object_ref='a'").get()!.revision)
   const q={objectRef:'a',targetState:'pending_review',expectedGeneration:1,expectedRevision:revision,reason:'重新验收',requestKey:'exit',evidenceRef:checked.nhcEvidenceId}
   const writes=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n)
   if(mode!=='unchanged'){
    const before=writes()
    await expect(apply(q)).rejects.toThrow('incident_requalification_required')
    expect(writes()).toBe(before);expect(status(f)).toBe('maintenance')
    expect(retain('current').evidenceId).toBe(checked.nhcEvidenceId)
   }
   const exit=await apply(q)
   expect(status(f)).toBe('pending_review')
   expect(f.incidents.detail(checked.incidentId).status).toBe('recheck_pending')
   f.tick(400000);const after=writes()
   expect(await apply(q)).toEqual(exit);expect(writes()).toBe(after)
  }finally{await dispose();await monitor.close()}
 })
 it.each(['unhealthy','unknown','relapse','replacement','generation','source','identity','superseded','fresh'] as const)('owner ledger requires the current incident check before leaving maintenance: %s',async mode=>{
  const {f,monitor,sample,initial}=await monitoredIncident()
  const {apply,guest,dispose}=await ownerLedger(f)
  try{
   const m=maintenance(f,hypothesis(f,investigate(f,initial)))
   await sample('initial-recovered','healthy');f.tick()
   const ok=await f.incidents.recheck({...req(m,'independent'),note:'维修后独立复检'})
   const old=f.incidents.retainRequalification({...req(ok,'retain-old'),sessionId:'owner-display'})
   const q={objectRef:'a',targetState:'pending_review',expectedGeneration:1,expectedRevision:old.assetRevision,reason:'重新进行资格验收',requestKey:'review-step',evidenceRef:old.evidenceId}
   await expect(apply(q,guest)).rejects.toThrow()
   if(mode==='relapse'){
    await sample('recurring-alert','unhealthy')
    await sample('recurring-recovered','healthy')
    expect(monitor.list().episodes[0]?.state).toBe('resolved')
    expect(()=>f.incidents.retainRequalification({...req(ok,'deny-old'),sessionId:'owner-display'})).toThrow('independent_recheck_required')
   }else if(mode==='unhealthy'||mode==='unknown'){
    f.tick();f.state.wire=mode
    const bad=await f.incidents.recheck({...req(ok,'new-check'),note:'再次独立复检'})
    expect(bad).toMatchObject({stepNo:4,status:'recheck_pending',nhcEvidenceId:null})
    expect(bad.rechecks.at(-1)?.outcome).toBe(mode)
    expect(()=>f.incidents.advance({...req(bad,'no-close'),stepNo:5,note:'现场已完工'})).toThrow('incident_stage_out_of_order')
   }else if(mode==='replacement'){
    f.tick()
    f.incidents.recordReplacement({...req(ok,'new-part'),note:'更换后必须重新核对资产',componentRef:'card'})
    q.expectedRevision=f.db.readTx(d=>Number(d.prepare("SELECT revision FROM ops_assets WHERE object_ref='a'").get()!.revision))
   }else if(mode==='generation'){
    f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2'));q.expectedGeneration=2
   }else if(mode==='source'){
    f.nhc.bindSource({connectionId:'read',revision:1,digest:checksum,requestKey:'rebind',expectedGeneration:1})
   }else if(mode==='identity'){
    f.tick();f.db.writeTx(d=>observation(d,'changed','a',f.time(),'inband_ssh','HOST-X'))
   }else if(mode==='superseded'){
    f.tick();const next=await f.incidents.recheck({...req(ok,'new-check'),note:'较新的复检已替代旧凭证'})
    expect(next).toMatchObject({stepNo:5});expect(next.nhcEvidenceId).not.toBe(old.evidenceId)
   }
   const totals=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
   const before=totals()
   expect(status(f)).toBe('maintenance')
   if(mode!=='fresh'){
    await expect(apply(q)).rejects.toThrow(mode==='source'?'healthy_nhc_evidence_required':mode==='identity'?'nhc_target_identity_ambiguous':'independent_recheck_required')
    expect(totals()).toBe(before);expect(status(f)).toBe('maintenance')
    if(mode!=='unhealthy'&&mode!=='unknown'&&mode!=='relapse'&&mode!=='superseded')return
    const last=f.incidents.detail(ok.incidentId)
    f.tick();f.state.wire='healthy'
    const current=await f.incidents.recheck({...req(last,'retry'),note:'恢复后重新复检'})
    const proof=f.incidents.retainRequalification({...req(current,'retained-fresh'),sessionId:'owner-display'})
    expect(proof.evidenceId).not.toBe(old.evidenceId);expect(proof.physicalKey).toBe(old.physicalKey)
    q.evidenceRef=proof.evidenceId
   }
   const accepted=await apply(q)
   expect(accepted).toMatchObject({changed:[{objectRef:'a',fromState:'maintenance',toState:'pending_review'}]})
   expect(status(f)).toBe('pending_review')
   expect(f.incidents.detail(ok.incidentId)).toMatchObject({status:'recheck_pending',stepNo:5})
   f.tick(400000)
   const after=totals()
   expect(await apply(q)).toEqual(accepted)
   expect(totals()).toBe(after)
   expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
  }finally{await dispose();await monitor.close()}
 })
 it('does not reuse a healthy incident check after a recurring confirmed health episode, even after the episode resolves',async()=>{
  const {f,monitor,sample,initial,first}=await monitoredIncident()
  const m=maintenance(f,hypothesis(f,investigate(f,initial)))
  await sample('first-recovered','healthy');f.tick()
  const ok=await f.incidents.recheck({...req(m,'independent'),note:'维修后独立复检'})
  const q={...req(ok,'retain-old'),sessionId:'owner-display'}
  const old=f.incidents.retainRequalification(q)
  await sample('recurring-alert','unhealthy')
  expect(monitor.list().episodes[0]).toMatchObject({incidentId:first.incidentId,previousEpisodeId:first.episodeId,state:'active'})
  expect(()=>f.incidents.retainRequalification({...q,requestKey:'after-recurrence'})).toThrow('independent_recheck_required')
  await sample('recurring-recovered','healthy')
  expect(monitor.list().episodes[0]?.state).toBe('resolved')
  expect(f.incidents.retainRequalification(q)).toEqual(old) // historical replay only
  expect(()=>f.incidents.retainRequalification({...q,requestKey:'after-resolved'})).toThrow('independent_recheck_required')
  expect(status(f)).toBe('maintenance')
  f.tick()
  const fresh=await f.incidents.recheck({...req(ok,'fresh-independent'),note:'复发后重新独立复核'})
  expect(f.incidents.retainRequalification({...req(fresh,'fresh-proof'),sessionId:'owner-display'}).evidenceId).toBe(fresh.nhcEvidenceId)
  expect(f.db.readTx(d=>d.prepare('SELECT * FROM ops_operations').all())).toEqual([])
  await monitor.close()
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
  const sign={...req(ok,'sign'),stepNo:5 as const,note:'通过不等于交付'}
  const closed=next.incidents.advance(sign)
  expect(closed.finalLifecycle).toBe('pending_review')
  expect(next.incidents.advance(sign)).toEqual(closed)
  expect(()=>next.incidents.advance({...sign,note:'其他证据'})).toThrow('request_key_conflict')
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
