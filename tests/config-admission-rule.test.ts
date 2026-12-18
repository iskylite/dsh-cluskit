import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it,vi} from 'vitest'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {CluskitOps} from '../packages/plugin-cluskit-ops/src/index.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {ConfigurationAuditRemote} from '../packages/plugin-cluskit-ops/src/qualification-remote.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {acquireRuntimeOwner,createAssistantRuntime,discoveryHint,openStore,TaskControl,TaskRuntime} from '../packages/plugin-ops-store/src/index.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

async function fixture(withTask=false,hasProfile=true){
 const home=mkdtempSync(join(tmpdir(),'config-admission-')),store=openStore(home,()=>{}),db=store.db
 const gateway=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gateway),now=Date.now()
 const wire=join(home,'wire.jsonl'),control=join(home,'control.json')
 gateway.bindAssistant('owner')
 const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/config-audit-stdio.mjs',import.meta.url)),control,wire],env:[]}
 const conn=gateway.save({name:'Config admission',config,previewDigest:gateway.preview(config).digest})
 await gateway.syncTools(conn)
 const tool=gateway.list()[0]!
 const selection={connectionId:conn.connectionId,toolName:tool.tools[0]!.toolName,toolDigest:tool.tools[0]!.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
 const profile={profileId:'versions',selection,revision:conn.revision,maxAgeMs:10000}
 const identity=new AssetIdentity(db),life=new Lifecycle(db),audit=new ConfigurationAudit(db,gateway)
 const daemon=(role:'daemon'|'ui'='daemon')=>new ConfigurationAuditControl({controlPlane:{role},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)},audit,[profile])
 const ui=daemon('ui')
 const owner=withTask?acquireRuntimeOwner(home,'embedded'):undefined
 const linked=owner?(()=>{
  const runtime=new TaskRuntime(db,owner),sessionId='owner'
  const {assistantInbox:inbox,router,routerContext,bindConfigurationVerdict}=createAssistantRuntime(db,owner)
  const service=new CluskitOps({
   bindConfigurationVerdict,readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),
   getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db),releaseQuarantine:()=>{throw Error('not_applicable')},
  },{configurationAudit:hasProfile?[profile]:[]},gateway)
  db.writeTx(tx=>{
   tx.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()
   tx.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,enabled,revision,updated_at) VALUES('p','测试','inband_ssh',?,?,'0 0 * * *',0,1,1)").run(conn.connectionId,JSON.stringify({scope:{targets:['192.0.2.1']},review:{revision:conn.revision}}))
  })
  const content='请按发现计划「测试」第 1 版单次核对资产 192.0.2.1'
  const a=inbox.admit({sessionId,clientMessageId:'original',content})
  const taskId=inbox.commit({sessionId,requestKey:'original',decisions:[{inputId:a.inputId,intents:[{kind:'accept',quote:content,title:'测试发现'}]}]}).results[0]!.taskId!
  const c=runtime.claimNext()!
  for(const d of runtime.deliveries(c)){
   if(d.state==='pending')runtime.markDelivered(c,d.messageId,2)
   if(d.state!=='included')runtime.markIncluded(c,d.messageId,1)
  }
  const result=runtime.storeResult(c,'worker-ask',{kind:'waiting',summary:'等待复核',question:{prompt:'是否确认？'}})
  runtime.applyResult(result.resultId);runtime.endAssignment(c)
  const hint=db.readTx(tx=>discoveryHint(tx,{sessionId,taskId}))
  if(hint?.state!=='review')throw Error('missing_reviewed_task')
  function ask(reference=true,quote='查配置是否与基线一致'){
   const {inputId,admissionId}=inbox.admit({sessionId,clientMessageId:'query',content:quote,...reference?{referenceTaskId:taskId}:{}})
   const epoch=router.ensureEpoch({sourceSessionId:sessionId,modelRef:'fixture/model',policyRevision:1})
   const batch=router.beginBatch(epoch,{inputIds:[inputId],manifest:{inputs:[inbox.get(admissionId)]}})
   const querySnapshotId=routerContext.search({sessionId,epochId:epoch.epochId,batchId:batch.batchId},{requestKey:'lookup',query:taskId}).snapshotId
   const proposal={sessionId,requestKey:batch.requestKey,decisions:[{inputId,intents:[{kind:'query' as const,quote,querySnapshotId}]}]}
   router.storeProposal(batch,JSON.stringify(proposal));inbox.commit(proposal)
   return inbox.timeline(sessionId).at(-1)!.content
  }
  return {requestKey:hint.requestKey,ask,service}
 })():undefined
 const stage=(batchId:string)=>{
  db.writeTx(tx=>{
   if(linked&&batchId==='first'){
    // Synthetic, already-settled receipt for this exact task. Do not edit a
    // historical lease or hand-author any compliance assessment.
    tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at,
     plan_id,provider_id,provider_revision,binding_json) VALUES(?,?,?,1,0,?,?,'p',?,?,?)`).run(
     batchId,linked.requestKey,'scan:'+batchId,now,now,conn.connectionId,conn.revision,JSON.stringify({planRevision:1}))
   }else tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
    VALUES(?,?,?,1,0,?,?)`).run(batchId,'key:'+batchId,'scan:'+batchId,now,now)
   identity.ingestIn(tx,{batchId,receivedAt:now,observations:[
    {channel:'inband_ssh',address:'192.0.2.1',sampledAt:now,serial:'admission-001',sourceKey:'local-fixture'},
   ]})
  })
  return identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'confirm:'+batchId}).items[0]!.objectRef!
 }
 const objectRef=stage('first')
 writeFileSync(control,JSON.stringify({receipt:{contract:'cluskit_configuration_versions_v1',objectRef,physicalKey:objectRef,observedAt:now,versions:{'dtk.version':'26.10'}}}),{mode:0o600})
 // V2 direct admission is already pending_debug. Keep this helper compatible
 // with the legacy pending_review branch without failing on the new state.
 const review=()=>{
  const asset=db.readTx(tx=>tx.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(objectRef)) as {lifecycle_state:string;revision:number}|undefined
  if(!asset||asset.lifecycle_state==='pending_debug')return
  life.apply({objectRef,targetState:'pending_debug',reason:'independent identity review',requestKey:'life-check',expectedRevision:Number(asset.revision),expectedGeneration:1})
 }
 const auth={sessionId:'owner',expectedBindingRevision:1,expectedGeneration:1},q={...auth,objectRef,batchId:'first',baselineRef:{id:'dtk',version:1},profileId:profile.profileId,expectedProfileRevision:profile.revision}
 const baseline={...q.baselineRef,expected:{'dtk.version':'26.10'}}
 const approve=()=>reviewer.review({...conn,toolName:selection.toolName,digest:selection.toolDigest},'owner')
 const remote=(kind='owner')=>Object.assign(Object.create(ConfigurationAuditRemote.prototype),{ctx:{invocation:{peer:{principal:{kind}}},cluskitOps:{configurationAudit:ui}}}) as ConfigurationAuditRemote
 const publish=()=>remote().publishAdmissionAudit(q)!.requestKey
 const withdraw=(requestKey:string)=>remote().withdrawAdmissionAudit({...auth,requestKey})
 const calls=()=>existsSync(wire)?readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 const queue=()=>db.readTx(tx=>tx.prepare("SELECT * FROM ops_outbox WHERE id GLOB 'configuration-admission:*'").all())
 let stopped=false
 const close=async(keep=false)=>{
  if(!stopped){await linked?.service.close();await ui.close();reviewer.close();await gateway.close();owner?.close();store.close();stopped=true}
  if(!keep)rmSync(home,{recursive:true,force:true})
 }
 return {home,linked,auth,db,ui,daemon,gateway,close,remote,publish,withdraw,approve,review,baseline,queue,calls,q,stage,audit}
}

it('binds a single first admission to a reviewed read, never authorizes a write or sends before independent review',async()=>{
 const f=await fixture()
 try{
  const {remote,publish,withdraw,ui,daemon,review,queue,calls,q,db}=f
  for(const role of ['worker','tool','model'])expect(()=>remote(role).publishAdmissionAudit(q)).toThrow('owner_required')
  expect(()=>remote().publishAdmissionAudit({...q,targets:['*']})).toThrow()
  expect(()=>remote().publishAdmissionAudit({...q,sessionId:'bad'})).toThrow('assistant_scope_denied')
  expect(()=>publish()).toThrow()
  f.approve()
  expect(()=>publish()).toThrow('configuration_baseline_unavailable')
  ui.publish('owner',f.baseline)
  const k=publish(),pump=daemon()
  expect(publish()).toBe(k)
  expect(()=>remote().publishAdmissionAudit({...q,baselineRef:{id:'dtk',version:2}})).toThrow('key_conflict')
  expect(ui.admissionNextStep('first',1)).toBeNull()
  // V2 direct admission can be read immediately after the reviewed source and
  // baseline exist; there is no waiting_review gate.
  await pump.tick()
  await ui.tick()
  await Promise.all([pump.tick(),pump.tick()])
  expect(remote().status({requestKey:k})).toMatchObject({state:'settled',requestKey:k,current:true,compliant:true,receipt:{generation:1}})
  expect(queue()).toMatchObject([{attempts:1}])
  expect(withdraw(k).state).toBe('already_started')
  await pump.close()
  db.writeTx(tx=>tx.exec("UPDATE ops_outbox SET settled_at=NULL WHERE id GLOB 'configuration-admission:*'"))
  await daemon().tick()
  expect(calls()).toEqual([{name:'read_versions',args:{nodes:'192.0.2.1',sync:true}}])
  for(const table of ['ops_operations','physical_holds','action_plans'])expect(db.readTx(d=>d.prepare('SELECT 1 FROM '+table).all())).toEqual([])
 }finally{await f.close()}
})

it.each(['withdraw','withdraw_at_wire','lost_ack','generation','baseline','drift','fake_review','refresh'])('does not repeat or bypass %s',async(mode)=>{
 const f=await fixture()
 try{
  const {db,ui,daemon,remote,publish,withdraw,review,gateway,calls,queue,q}=f
  f.approve()
  ui.publish('owner',f.baseline)
  if(mode==='refresh'){
   expect(f.stage('again')).toBe(q.objectRef)
   expect(()=>remote().publishAdmissionAudit({...q,batchId:'again'})).toThrow('admission_unverified')
   return
  }
  const k=publish()
  if(mode==='withdraw')expect(withdraw(k)).toEqual(withdraw(k))
  if(mode==='fake_review')db.writeTx(tx=>tx.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',revision=2 WHERE object_ref=?").run(q.objectRef))
  else review()
  if(mode==='generation')db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=2'))
  if(mode==='baseline')ui.publish('owner',{...f.baseline,version:2})
  if(mode==='drift')db.writeTx(tx=>tx.exec("UPDATE discovery_identity_aliases SET alias_value='replacement'"))
  const read=gateway.readServingTool.bind(gateway)
  gateway.readServingTool=async(p,r,args,claim,signal)=>{
   if(mode==='withdraw_at_wire')withdraw(k)
   const result=await read(p,r,args,claim,signal)
   if(mode==='lost_ack')throw Error('simulated missing ACK')
   return result
  }
  await daemon().tick()
  if(mode==='lost_ack'){
   db.writeTx(tx=>tx.exec("UPDATE ops_outbox SET settled_at=NULL WHERE id GLOB 'configuration-admission:*'"))
   expect(withdraw(k).state).toBe('already_started')
  }
  await daemon().tick()
  expect(calls()).toHaveLength(mode==='lost_ack'?1:0)
  if(mode.startsWith('withdraw'))expect(remote().status({requestKey:k})?.state).toBe('withdrawn')
  if(mode==='lost_ack'){
   expect(remote().status({requestKey:k})?.state).toBe('unknown')
   db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=2'))
   expect(remote().status({requestKey:k})?.state).toBe('unknown')
  }
  if(['generation','fake_review','withdraw'].includes(mode))expect(queue()).toHaveLength(0)
  expect(db.readTx(tx=>tx.prepare('SELECT 1 FROM configuration_assessments').all())).toHaveLength(0)
 }finally{await f.close()}
})

it('does not consume an old queued command after recovery, even once quarantine is released',async()=>{
 const f=await fixture()
 try{
  f.approve();f.ui.publish('owner',f.baseline)
  const requestKey=f.publish()
  f.review()
  const pump=f.daemon(),read=f.gateway.readServingTool.bind(f.gateway)
  f.gateway.readServingTool=async()=>{void pump.close();throw Error('shutdown before send')}
  await pump.tick()
  f.gateway.readServingTool=read
  expect(f.queue()).toMatchObject([{attempts:0,settled_at:null}])
  expect(f.remote().status({requestKey})?.state).toBe('queued')
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1'))
  expect(f.remote().status({requestKey})?.state).toBe('stale')
  await f.daemon().tick()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=0'))
  await f.daemon().tick()
  expect(f.queue()).toMatchObject([{attempts:0,settled_at:null}])
  expect(f.remote().status({requestKey})?.state).toBe('stale')
  expect(f.calls()).toHaveLength(0)
 }finally{await f.close()}
})

it('isolates old explicit audits before dequeue and between receipt and ACK; only the new generation can feed B04',async()=>{
 const f=await fixture(),pump=f.daemon()
 try{
  f.approve();f.review()
  f.ui.publish('owner',{...f.baseline,expected:{'dtk.version':'26.04'}})
  const {objectRef,profileId,baselineRef}=f.q
  const submit=(requestKey:string,expectedGeneration=1)=>f.remote().enqueue({profileId,targetRefs:[objectRef],baselineRef,requestKey,expectedGeneration})
  const status=(requestKey:string)=>f.remote().status({requestKey})
  const rows=()=>f.db.readTx(tx=>tx.prepare("SELECT * FROM ops_outbox WHERE id GLOB 'configuration-read:*' ORDER BY id").all())
  submit('ack')
  const run=f.audit.runRecorded.bind(f.audit)
  f.audit.runRecorded=async(...args)=>{
   const result=await run(...args)
   f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
   return result
  }
  const before=rows()
  await pump.tick()
  expect(rows()).toEqual(before)
  f.audit.runRecorded=run
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=0'))
  for(let n=0;n<5;n++)submit('queued-'+n)
  const pending=rows()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1,recovery_generation=2'))
  await pump.tick()
  expect(rows()).toEqual(pending)
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=0'))
  submit('new',2)
  await pump.tick()
  expect(rows().filter(r=>r.settled_at===null)).toEqual(pending)
  expect(status('queued-0')?.state).toBe('stale')
  expect(status('ack')).toMatchObject({state:'settled',current:false,compliant:null,receipt:{generation:1}})
  const fresh=status('new')
  if(fresh?.state!=='settled')throw Error('new generation audit starved')
  expect(fresh).toMatchObject({current:true,compliant:false,receipt:{generation:2}})
  const draft={assessmentKey:'new',expectedReportDigest:fresh.receipt.report.reportDigest,
   artifact:{ref:'dtk/26.04',sha256:'a'.repeat(64)},drainRef:'scheduler/drain',bindingRef:'binding/install',
   probeRef:'service/probe',backupRef:'backup/last',window:{notBefore:Date.now(),notAfter:Date.now()+60000},batches:[[objectRef]],
   reversibility:{kind:'manual_recovery' as const}}
  expect(f.remote().previewChange(draft)).toMatchObject({generation:2,executable:false})
  expect(()=>f.remote().previewChange({...draft,assessmentKey:'ack'})).toThrow('configuration_change_basis_unavailable')
  expect(f.calls()).toHaveLength(2)
  for(const table of ['ops_operations','physical_holds','action_plans'])expect(f.db.readTx(d=>d.prepare('SELECT 1 FROM '+table).all())).toEqual([])
 }finally{await pump.close();await f.close()}
})

it('protects an owner withdrawal from a valid but older nonempty backup',async()=>{
 const f=await fixture(),dir=mkdtempSync(join(tmpdir(),'config-opt-in-backup-')),archive=join(dir,'sealed')
 try{
  f.approve();f.ui.publish('owner',f.baseline)
  const requestKey=f.publish()
  await f.close(true)
  backup(f.home,archive)
  const reopened=openStore(f.home,()=>{})
  try{
   const ui=new ConfigurationAuditControl(reopened.db,undefined,[])
   expect(ui.admission.withdraw({...f.auth,requestKey}).state).toBe('withdrawn')
  }finally{reopened.close()}
  expect(()=>restore(f.home,archive)).toThrow('target has unrepresented live evidence: action_owner_receipts')
 }finally{await f.close();rmSync(dir,{recursive:true,force:true})}
})

it('B03 two keys: newer explicit audit supersedes the first-admission view without changing its receipt',async()=>{
 const f=await fixture()
 const pump=f.daemon()
 try {
  f.approve()
  f.ui.publish('owner',f.baseline)
  const k=f.publish()
  f.review()
  await pump.tick()
  const before=f.ui.status('owner',k)
  if(before?.state!=='settled')throw Error('missing admission audit')
  expect(before).toMatchObject({current:true,compliant:true})
  const objectRef=f.q.objectRef
  writeFileSync(join(f.home,'control.json'),JSON.stringify({receipt:{contract:'cluskit_configuration_versions_v1',
    objectRef,physicalKey:objectRef,observedAt:Date.now(),versions:{'dtk.version':'26.04'}}}))
  f.ui.enqueue('owner',{targetRefs:[objectRef],profileId:f.q.profileId,baselineRef:f.q.baselineRef,requestKey:'next',expectedGeneration:1})
  await pump.tick()
  const next=f.ui.status('owner','next')
  if(next?.state!=='settled')throw Error('missing manual audit')
  expect(next.receipt.scopeDigest).toBe(before.receipt.scopeDigest)
  expect(next).toMatchObject({current:true,compliant:false})
  const old=f.ui.status('owner',k)
  expect(f.calls()).toHaveLength(2)
  expect(old).toMatchObject({state:'settled',current:false,compliant:null,receipt:before.receipt})
 } finally {await pump.close();await f.close()}
})

it.each([true,false])('T30: a missing local profile is not a failed device read (configured=%s)',async configured=>{
 const f=await fixture(true,configured)
 try{
  const answer=f.linked!.ask(true)
  expect(answer).toContain('没有可用于判断当前配置是否与基线一致的报告')
  if(configured)expect(answer).not.toContain('当前没有配置只读版本来源')
  else expect(answer).toContain('当前没有配置只读版本来源。请先接入并审核来源；本次未向节点发起请求。')
  expect(f.calls()).toHaveLength(0)
  expect(f.queue()).toHaveLength(0)
  expect(f.db.readTx(tx=>tx.prepare('SELECT 1 FROM ops_operations').all())).toEqual([])
 }finally{await f.close()}
})

it.each(['match','different','new-baseline','identity-drift','no-reader','no-reference','no-report','expired','unverified','incomplete','group','spoken'])('T30: original-task read-only version receipt (%s)',async mode=>{
 const f=await fixture(true),pump=f.daemon()
 try{
  const {db,ui,q,linked}=f
  f.approve()
  ui.publish('owner',mode==='different'?{...f.baseline,expected:{'dtk.version':'25.00'}}:
   mode==='incomplete'?{...f.baseline,expected:{...f.baseline.expected,'mpi.version':'5'}}:f.baseline)
  f.publish();f.review()
  if(mode!=='no-report')await pump.tick()
  const count=mode==='no-report'?0:1
  expect(f.calls()).toHaveLength(count)
  expect(db.readTx(tx=>ui.admission.verdictIn(tx,{...q,sessionId:'different'}))).toBeUndefined()
  expect(db.readTx(tx=>ui.admission.verdictIn(tx,{...q,batchId:'different'}))).toBeUndefined()
  if(mode==='new-baseline')ui.publish('owner',{...f.baseline,version:2})
  if(mode==='identity-drift')db.writeTx(tx=>tx.exec("UPDATE discovery_identity_aliases SET alias_value='replacement'"))
  if(mode==='no-reader')await linked!.service.close()
  if(mode==='expired')vi.spyOn(linked!.service.configurationAudit,'now').mockReturnValue(Date.now()+120_000)
  if(mode==='unverified')db.writeTx(tx=>tx.exec("UPDATE ops_outbox SET payload_json='{}' WHERE id GLOB 'configuration-admission:*'"))
  const answer=linked!.ask(mode!=='no-reference',mode==='group'?'这些节点的配置符合基线吗？':
   mode==='spoken'?'这台机器的配置符合基线吗？':undefined)
  if(mode==='group')expect(answer).toContain('批量发现结果不能代替逐节点的配置核对')
  if(mode==='match'||mode==='different'||mode==='spoken'){
   expect(answer).toContain('基线第 1 版')
   expect(answer).toContain(mode==='different'?'0 项一致，1 项不一致':'全部一致')
   expect(answer).toContain('未重新采集或修改配置')
  }else expect(answer).toContain('没有可用于判断当前配置是否与基线一致的报告')
  expect(answer).not.toMatch(/192\.0\.2\.|dtk\.version|26\.10|admission-001|configuration-admission:/u)
  expect(f.calls()).toHaveLength(count)
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM task_runs').get()?.n)).toBe(1)
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()?.n)).toBe(0)
 }finally{await pump.close();await f.close()}
})

it('never treats an owner-only first-admission menu as a general discovery or configuration grant',async()=>{
 const f=await fixture(true)
 try{
  f.approve()
  f.ui.publish('owner',f.baseline)
  const t={sessionId:'owner',taskId:'unrelated',objectRef:f.q.objectRef,evidenceRef:'node-review:'+'a'.repeat(64)}
  const choice='b'.repeat(64)
  for(const role of ['model','worker','tool']){
   expect(()=>f.remote(role).reviewAdmissionAudit(t)).toThrow('owner_required')
   expect(()=>f.remote(role).confirmAdmissionAudit({...t,choice})).toThrow('owner_required')
  }
  expect(()=>f.remote().reviewAdmissionAudit({...t,sessionId:'other'})).toThrow('assistant_scope_denied')
  expect(()=>f.remote().confirmAdmissionAudit({...t,choice,targets:['*']})).toThrow()
  expect(()=>f.remote().confirmAdmissionAudit({...t,choice,profileId:'versions'})).toThrow()
  expect(()=>f.remote().confirmAdmissionAudit({...t,choice})).toThrow('configuration_admission_stale')
  expect(()=>f.daemon().admission.review(t)).toThrow('configuration_admission_unavailable')
  expect(f.db.readTx(d=>d.prepare("SELECT request_key FROM action_owner_receipts WHERE kind='configuration_admission_v1'").all())).toEqual([])
  expect(f.queue()).toEqual([])
  expect(f.calls()).toEqual([])
 }finally{await f.close()}
})
