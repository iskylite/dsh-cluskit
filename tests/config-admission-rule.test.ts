import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {ConfigurationAuditRemote} from '../packages/plugin-cluskit-ops/src/qualification-remote.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {openStore} from '../packages/plugin-ops-store/src/index.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

async function fixture(){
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
 const stage=(batchId:string)=>{
  db.writeTx(tx=>{
   tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
    VALUES(?,?,?,1,0,?,?)`).run(batchId,'key:'+batchId,'scan:'+batchId,now,now)
   identity.ingestIn(tx,{batchId,receivedAt:now,observations:[
    {channel:'inband_ssh',address:'192.0.2.1',sampledAt:now,serial:'admission-001',sourceKey:'local-fixture'},
   ]})
  })
  return identity.admitBatch({batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'confirm:'+batchId}).items[0]!.objectRef!
 }
 const objectRef=stage('first')
 writeFileSync(control,JSON.stringify({receipt:{contract:'cluskit_configuration_versions_v1',objectRef,physicalKey:objectRef,observedAt:now,versions:{'dtk.version':'26.10'}}}),{mode:0o600})
 const review=()=>life.apply({objectRef,targetState:'pending_debug',reason:'independent identity review',requestKey:'life-check',expectedRevision:1,expectedGeneration:1})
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
  if(!stopped){await ui.close();reviewer.close();await gateway.close();store.close();stopped=true}
  if(!keep)rmSync(home,{recursive:true,force:true})
 }
 return {home,auth,db,ui,daemon,gateway,close,remote,publish,withdraw,approve,review,baseline,queue,calls,q,stage,audit}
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
  await pump.tick()
  expect(queue()).toHaveLength(0)
  expect(remote().status({requestKey:k})).toEqual({state:'waiting_review',requestKey:k})
  review()
  await ui.tick()
  expect(queue()).toHaveLength(0)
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
