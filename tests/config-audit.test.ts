import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {openStore,type ActionTargetResolver} from '../packages/plugin-ops-store/src/index.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
it('requires a real reviewed MCP read, pins exact members, and keeps unreachable or wrong nodes unknown',async()=>{
 const home=mkdtempSync(join(tmpdir(),'config-audit-')),handle=openStore(home,()=>{}),gateway=new Gateway(handle.db,home),reviewer=installFixtureReadReviewer(handle.db,gateway)
 try{
  gateway.bindAssistant('owner')
  const control=join(home,'control.json'),wire=join(home,'wire.jsonl'),mode=(v:object)=>{
   writeFileSync(control+'.tmp',JSON.stringify(v),{mode:0o600});renameSync(control+'.tmp',control)
  }
  mode({})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/config-audit-stdio.mjs',import.meta.url)),control,wire],env:[]}
  const conn=gateway.save({name:'Config audit fixture',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(conn)
  const tool=gateway.list()[0]!.tools[0]!
  let topology=1
  const targets:ActionTargetResolver=(_tx,refs)=>({topologyRevision:topology,targets:refs.map(objectRef=>{
   const node=objectRef.at(-1)
   return {objectRef,physicalKey:'physical:'+node,revision:1,configurationRevision:'r1',snapshot:{address:node==='a'?'192.0.2.1':'192.0.2.2'}}
  })})
  let now=10000
  const audit=new ConfigurationAudit(handle.db,gateway,()=>now,targets)
  const selection={connectionId:conn.connectionId,toolName:tool.toolName,toolDigest:tool.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
  expect(()=>audit.pin(selection,conn.revision)).toThrow()
  expect(existsSync(wire)).toBe(false)
  reviewer.review({...conn,toolName:tool.toolName,digest:tool.digest},'owner')
  const pin=audit.pin(selection,conn.revision)
  const input={pin,targetRefs:['node-a','node-b'],baseline:{id:'dtk',version:1,expected:{'dtk.version':'26.10'}},maxAgeMs:1000}
  expect(await audit.run(input)).toMatchObject({failures:[],report:{compliant:false,coverage:{matched:1,different:1,unknown:0}}})
  expect(readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line).args.nodes)).toEqual(['192.0.2.1','192.0.2.2'])
  const baseline=input.baseline, recorded={...input,ownerId:'owner',requestKey:'request-1',baselineRef:baseline}
  expect(audit.publishBaseline('owner',baseline).publishedAt).toBe(10000)
  expect(()=>audit.publishBaseline('owner',{...baseline,expected:{'dtk.version':'26.11'}})).toThrow('configuration_baseline_version_conflict')
  expect(()=>handle.db.writeTx(d=>d.exec('INSERT OR REPLACE INTO configuration_baselines SELECT * FROM configuration_baselines'))).toThrow('immutable_configuration_evidence')
  await expect(audit.runRecorded({...recorded,ownerId:'unrelated'})).rejects.toThrow('configuration_baseline_unavailable')
  const saved=await audit.runRecorded(recorded)
  expect(saved).toMatchObject({current:true,replayed:false,compliant:false,receipt:{evaluatedAt:10000}})
  const countWire=()=>readFileSync(wire,'utf8').trim().split('\n').length
  const afterCommit=countWire()
  const peer=new OpsDatabase(join(home,'cluskit','ops.db'),false)
  try{
   const reopened=new ConfigurationAudit(peer,gateway,()=>now,targets)
   expect(await reopened.runRecorded(recorded)).toEqual({...saved,replayed:true})
   await expect(reopened.runRecorded({...recorded,targetRefs:['node-b']})).rejects.toThrow('configuration_request_key_conflict')
   now=12000
   expect(await reopened.runRecorded(recorded)).toMatchObject({current:false,replayed:true,compliant:null,receipt:saved.receipt})
   now=10000
   topology++
   expect(await reopened.runRecorded(recorded)).toMatchObject({current:false,replayed:true,compliant:null})
   topology--
   expect(countWire()).toBe(afterCommit)
   const read=reopened.run.bind(reopened)
   reopened.run=async (...args)=>{const receipt=await read(...args);topology++;return receipt}
   await expect(reopened.runRecorded({...recorded,requestKey:'late'})).rejects.toThrow('configuration_read_scope_changed')
   topology--
   reopened.run=read
   expect(peer.readTx(d=>d.prepare('SELECT request_key FROM configuration_assessments').all())).toEqual([{request_key:'request-1'}])
   const failing={readTx:peer.readTx.bind(peer),writeTx:((fn)=>peer.writeTx(tx=>{fn(tx);throw Error('simulated crash before commit')})) as typeof peer.writeTx}
   const crashing=new ConfigurationAudit(failing,gateway,()=>now,targets)
   await expect(crashing.runRecorded({...recorded,requestKey:'crash'})).rejects.toThrow('simulated crash before commit')
   expect(peer.readTx(d=>d.prepare('SELECT request_key FROM configuration_assessments').all())).toEqual([{request_key:'request-1'}])
   expect(await reopened.runRecorded({...recorded,requestKey:'crash'})).toMatchObject({current:true,replayed:false})
   // Hard process exit after SQLite INSERT but before COMMIT. No cleanup hook
   // or JS exception can roll back for the child; SQLite must recover it.
   const exit=spawnSync(process.execPath,['--input-type=module','--eval',`
    import {DatabaseSync} from 'node:sqlite'
    const db=new DatabaseSync(process.argv[1])
    db.exec("BEGIN IMMEDIATE; INSERT INTO configuration_assessments SELECT owner_id,'process-exit',intent_digest,baseline_id,baseline_version,scope_digest,generation,evaluated_at,receipt_json FROM configuration_assessments WHERE request_key='crash'")
    process.exit(79)
   `,join(home,'cluskit','ops.db')],{encoding:'utf8'})
   expect(exit.status,exit.stderr).toBe(79)
   expect(peer.readTx(d=>d.prepare("SELECT 1 FROM configuration_assessments WHERE request_key='process-exit'").get())).toBeUndefined()

   expect(()=>peer.writeTx(d=>d.exec('DELETE FROM configuration_assessments'))).toThrow('immutable_configuration_evidence')
   expect(peer.readTx(d=>d.prepare('SELECT COUNT(*) AS n FROM ops_operations').get()?.n)).toBe(0)
   audit.publishBaseline('owner',{...baseline,version:2})
   expect(await reopened.runRecorded(recorded)).toMatchObject({current:false,replayed:true,compliant:null})
   const version2={...recorded,requestKey:'after-publication',baselineRef:{id:baseline.id,version:2}}
   expect(await reopened.runRecorded(version2)).toMatchObject({current:true,replayed:false,receipt:{generation:1}})
   const beforeRecovery=countWire()
   peer.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1 WHERE singleton=1'))
   expect(await reopened.runRecorded(version2)).toMatchObject({current:false,replayed:true,receipt:{generation:1}})
   await expect(reopened.runRecorded({...version2,requestKey:'quarantined'})).rejects.toThrow('configuration_read_quarantined')
   peer.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0 WHERE singleton=1'))
   expect(await reopened.runRecorded(version2)).toMatchObject({current:false,replayed:true,receipt:{generation:1}})
   expect(countWire()).toBe(beforeRecovery)
  }finally{peer.close()}
  const profiles=[{profileId:'versions',selection,revision:conn.revision,maxAgeMs:1000}]
  const asRole=(role:'ui'|'daemon')=>({controlPlane:{role},readTx:handle.db.readTx.bind(handle.db),writeTx:handle.db.writeTx.bind(handle.db)})
  const ui=new ConfigurationAuditControl(asRole('ui'),audit,profiles,()=>now)
  const daemon=new ConfigurationAuditControl(asRole('daemon'),audit,profiles,()=>now)
  const enqueue={profileId:'versions',targetRefs:['node-a','node-b'],baselineRef:{id:baseline.id,version:2},requestKey:'queue-1',expectedGeneration:2}
  const beforeQueue=countWire()
  expect(ui.options()).toEqual([{profileId:'versions',revision:conn.revision,maxAgeMs:1000,available:true}])
  expect(ui.enqueue('owner',enqueue)).toEqual({state:'queued',requestKey:'queue-1'})
  expect(ui.enqueue('owner',enqueue)).toEqual({state:'queued',requestKey:'queue-1'})
  expect(()=>ui.enqueue('owner',{...enqueue,targetRefs:['node-a']})).toThrow('configuration_request_key_conflict')
  expect(ui.status('unrelated','queue-1')).toBeNull()
  await ui.tick()
  expect(countWire()).toBe(beforeQueue)
  await Promise.all([daemon.tick(),daemon.tick()])
  expect(ui.status('owner','queue-1')).toMatchObject({state:'settled',current:true,compliant:false})
  expect(countWire()).toBe(beforeQueue+2)
  const auditView=ui.status('owner','queue-1')
  if(auditView?.state!=='settled')throw Error('missing fixture assessment')
  const changes={assessmentKey:'queue-1',expectedReportDigest:auditView.receipt.report.reportDigest,
   artifact:{ref:'dtk/26.10',sha256:'a'.repeat(64)},drainRef:'scheduler/drain',bindingRef:'binding/install',
   probeRef:'service/probe',backupRef:'backup/last',window:{notBefore:now,notAfter:now+900},batches:[['node-b']],
   reversibility:{kind:'manual_recovery' as const}}
  expect(ui.previewChange('owner',changes)).toMatchObject({executable:false,compensationMode:'manual_only',draft:{batches:[{canary:true,targets:[{objectRef:'node-b'}]}]}})
  expect(()=>ui.previewChange('unrelated',changes)).toThrow('configuration_change_basis_unavailable')
  expect(()=>ui.previewChange('owner',{...changes,drainRef:changes.probeRef})).toThrow('invalid_configuration_change_request')
  expect(countWire()).toBe(beforeQueue+2)
  // Crash boundary after the immutable receipt COMMIT but before the outbox
  // acknowledgement. Resume exactly that queued request; no second tool read.
  const beforeAck=countWire()
  ui.enqueue('owner',{...enqueue,requestKey:'ack-lost'})
  const flaky={...asRole('daemon'),writeTx:((_callback)=>{throw Error('outbox acknowledgement interrupted')}) as typeof handle.db.writeTx}
  const interrupted=new ConfigurationAuditControl(flaky,audit,profiles,()=>now)
  await expect(interrupted.tick()).rejects.toThrow('outbox acknowledgement interrupted')
  expect(ui.status('owner','ack-lost')).toMatchObject({state:'queued'})
  expect(countWire()).toBe(beforeAck+2)
  await daemon.tick()
  expect(ui.status('owner','ack-lost')).toMatchObject({state:'settled',current:true,receipt:{evaluatedAt:now}})
  expect(countWire()).toBe(beforeAck+2)
  await interrupted.close()
  const beforeDrift=countWire()
  ui.enqueue('owner',{...enqueue,requestKey:'drift'})
  topology++
  await daemon.tick()
  expect(ui.status('owner','drift')).toMatchObject({state:'rejected',reason:'configuration_read_scope_changed'})
  expect(ui.status('owner','queue-1')).toMatchObject({state:'settled',current:false,compliant:null})
  expect(()=>ui.previewChange('owner',changes)).toThrow('configuration_change_basis_unavailable')
  expect(countWire()).toBe(beforeDrift)
  topology--
  ui.enqueue('owner',{...enqueue,requestKey:'removed-profile'})
  const changed=new ConfigurationAuditControl(asRole('daemon'),audit,[],()=>now)
  await changed.tick()
  expect(ui.status('owner','removed-profile')).toMatchObject({state:'rejected',reason:'configuration_audit_profile_changed'})
  expect(countWire()).toBe(beforeDrift)
  await Promise.all([ui.close(),daemon.close(),changed.close()])
  mode({wrongNode:'b',offline:'a'})
  expect(await audit.run(input)).toMatchObject({failures:[{objectRef:'node-a'},{objectRef:'node-b',reason:'receipt_unverified'}],report:{compliant:null,coverage:{required:2,checked:0,unknown:2}}})
  const send=gateway.readServingTool.bind(gateway)
  gateway.readServingTool=(plan,revision,bindings,fence,signal)=>send(plan,revision,bindings,()=>{topology++;fence()},signal)
  const count=readFileSync(wire,'utf8').trim().split('\n').length
  await expect(audit.run(input)).rejects.toThrow('configuration_read_scope_changed')
  expect(readFileSync(wire,'utf8').trim().split('\n').length).toBe(count)
  expect(handle.db.readTx(d=>d.prepare('SELECT COUNT(*) AS n FROM physical_holds').get()?.n)).toBe(0)
 }finally{reviewer.close();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})

it.each([
 ['overlap',false],['overlap',true],['overlap-tie',true],['overlap-late',false],['overlap-down',false],
 ['overlap-other-down',false],['overlap-topology',true],['overlap-physical',true],['overlap-config',true],
 ['partial',true],['overlap-clock',true],['page',true],['same',false],['same',true],['late',false],['late',true],
 ['target',true],['owner',true],['baseline',true],['equal',true],['equal',false],
 ['duplicate',true],['offline',true],['offline',false],['late-failure',true],['wrong-target',true],['stale',true],
] as const)('B03 two keys: %s, reversed=%s',async(kind,reverse)=>{
 const home=mkdtempSync(join(tmpdir(),'config-audit-')),handle=openStore(home,()=>{}),gateway=new Gateway(handle.db,home),reviewer=installFixtureReadReviewer(handle.db,gateway)
 try{
  gateway.bindAssistant('owner')
  const control=join(home,'control.json'),wire=join(home,'wire.jsonl'),mode=(v:object)=>{
   writeFileSync(control+'.tmp',JSON.stringify(v),{mode:0o600});renameSync(control+'.tmp',control)
  }
  mode({})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/config-audit-stdio.mjs',import.meta.url)),control,wire,...(kind==='partial'||kind.startsWith('overlap'))?['--per-node']:[]],env:[]}
  const conn=gateway.save({name:'Config audit fixture',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(conn)
  const tool=gateway.list()[0]!.tools[0]!
  let topology=1,physicalA='physical:a',configurationA='r1'
  const targets:ActionTargetResolver=(_tx,refs)=>({topologyRevision:topology,targets:refs.map(objectRef=>{
   const node=objectRef.at(-1)
   return {objectRef,physicalKey:node==='a'?physicalA:'physical:'+node,revision:1,configurationRevision:node==='a'?configurationA:'r1',snapshot:{address:node==='a'?'192.0.2.1':'192.0.2.2'}}
  })})
  let now=10000
  const audit=new ConfigurationAudit(handle.db,gateway,()=>now,targets)
  const selection={connectionId:conn.connectionId,toolName:tool.toolName,toolDigest:tool.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
  expect(()=>audit.pin(selection,conn.revision)).toThrow()
  expect(existsSync(wire)).toBe(false)
  reviewer.review({...conn,toolName:tool.toolName,digest:tool.digest},'owner')
  const pin=audit.pin(selection,conn.revision)
  const baseline={id:'dtk',version:1,expected:{'dtk.version':'26.10'}}
  const baselineRef={id:'dtk',version:1}
  const profiles=[{profileId:'versions',selection,revision:conn.revision,maxAgeMs:1000}]
  const asRole=(role:'ui'|'daemon')=>({controlPlane:{role},readTx:handle.db.readTx.bind(handle.db),writeTx:handle.db.writeTx.bind(handle.db)})
  const ui=new ConfigurationAuditControl(asRole('ui'),audit,profiles,()=>now)
  const daemon=new ConfigurationAuditControl(asRole('daemon'),audit,profiles,()=>now)
  const countWire=()=>readFileSync(wire,'utf8').trim().split('\n').length
  const read=async(requestKey:string,node:string,observedAt:number,value:string,ownerId='owner',ref=baselineRef)=>{
   mode({...(value==='offline'?{offline:node}:{}),receipt:{contract:'cluskit_configuration_versions_v1',objectRef:'node-'+node,physicalKey:'physical:'+node,observedAt,versions:{'dtk.version':value}}})
   const targetRefs=['node-'+node]
   ui.enqueue(ownerId,{profileId:'versions',targetRefs,baselineRef:ref,requestKey,expectedGeneration:1})
   await daemon.tick()
   const status=ui.status(ownerId,requestKey)
   if(status?.state!=='settled')throw Error('missing fixture assessment')
   if(value==='offline'||kind==='stale'&&requestKey==='k2'){
    expect(status.receipt.report.rows[0]!.cells[0]).toMatchObject({state:'unknown'})
    expect(status.receipt.report.compliant).toBeNull()
   }else{
    expect(status.receipt.report.rows[0]!.cells[0]!.evidence!.observedAt).toBe(observedAt)
    expect(status.receipt.report.compliant).toBe(value==='26.10')
   }
   return {status,input:{pin,targetRefs,maxAgeMs:1000,ownerId,requestKey,baselineRef:ref}}
  }
  try {
   if(kind==='overlap-clock'){
    // This baseline asks only for the optional field, not the mandatory
    // DTK wire field. An omitted kernel leaves no sibling cell to date it.
    ui.publish('owner',{...baseline,expected:{'kernel.version':'6.1'}})
    profiles.push({...profiles[0]!,profileId:'short',maxAgeMs:10})
    const take=async(requestKey:string,observedAt:number,kernel?:string,profileId='versions')=>{
     mode({receipts:{a:{contract:'cluskit_configuration_versions_v1',objectRef:'node-a',physicalKey:'physical:a',
      observedAt,versions:{'dtk.version':'26.10',...kernel?{'kernel.version':kernel}:{}}}}})
     ui.enqueue('owner',{profileId,targetRefs:['node-a'],baselineRef,requestKey,expectedGeneration:1})
     await daemon.tick()
     const r=ui.status('owner',requestKey)
     if(r?.state!=='settled')throw Error('missing clock assessment')
     return r
    }
    const first=await take('original',9900,'6.0')
    const {generation,scopeDigest,report}=first.receipt
    const basis=()=>handle.db.readTx(tx=>ui.assertCurrentAssessmentIn(tx,'owner',
      {assessmentKey:'original',generation,scopeDigest,reportDigest:report.reportDigest}))
    expect(first).toMatchObject({current:true,compliant:false})
    now=10100
    const late=await take('late',9800)
    expect(late.receipt.report.rows[0]!.cells).toEqual([{field:'kernel.version',expected:'6.1',state:'unknown',reason:'field_missing'}])
    expect.soft(basis).not.toThrow()
    expect.soft(ui.status('owner','original')).toMatchObject({current:true,compliant:false})
    now=10120; const fresh=await take('fresh',10110,'6.0')
    expect(fresh).toMatchObject({current:true,compliant:false})
    now=10200
    const strict=await take('shorter',10150,'6.1','short')
    expect(strict).toMatchObject({current:false,compliant:null})
    expect(strict.receipt.report.rows[0]!.cells).toEqual([{field:'kernel.version',expected:'6.1',state:'unknown',reason:'stale'}])
    expect.soft(ui.status('owner','fresh')).toMatchObject({current:false,compliant:null})
    expect.soft(()=>handle.db.readTx(tx=>ui.assertCurrentAssessmentIn(tx,'owner',
     {assessmentKey:'fresh',generation,scopeDigest,reportDigest:fresh.receipt.report.reportDigest}))).toThrow('configuration_change_basis_unavailable')
    expect(await take('renewed',10190,'6.1')).toMatchObject({current:true,compliant:true})
    expect(countWire()).toBe(5)
    expect(handle.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
    return
   }
   if(kind==='partial'){
    // Distinct device clocks, same exact two-member scope. The optional
    // kernel field is required by this baseline, not by the wire schema.
    ui.publish('owner',{...baseline,expected:{...baseline.expected,'kernel.version':'6.1'}})
    const readPair=async(requestKey:string,a:number,b:number,missing=false,offline=false)=>{
     const item=(node:string,observedAt:number)=>({contract:'cluskit_configuration_versions_v1',objectRef:'node-'+node,
      physicalKey:'physical:'+node,observedAt,versions:{'dtk.version':'26.10',...node==='a'&&missing?{}:{'kernel.version':'6.1'}}})
     mode({receipts:{a:item('a',a),b:item('b',b)},...offline?{offline:'b'}:{}})
     const targetRefs=['node-a','node-b']
     ui.enqueue('owner',{profileId:'versions',targetRefs,baselineRef,requestKey,expectedGeneration:1})
     await daemon.tick()
     const r=ui.status('owner',requestKey)
     if(r?.state!=='settled')throw Error('missing pair assessment')
     return r
    }
    expect(await readPair('pair1',9900,9500)).toMatchObject({current:true,compliant:true})
    now=10100
    const partial=await readPair('pair2',9800,9500,true)
    expect(partial).toMatchObject({current:false,compliant:null,receipt:{failures:[],report:{coverage:{checked:3,unknown:1}}}})
    expect(partial.receipt.report.rows[0]!.cells[0]).toEqual({field:'kernel.version',expected:'6.1',state:'unknown',reason:'field_missing'})
    // The older partial A reading cannot be compared to B at 9500 or
    // treated as equipment evidence at the later local time (10100).
    expect(ui.status('owner','pair1')).toMatchObject({current:true})
    await readPair('pair3',9900,9500,true)
    expect(ui.status('owner','pair1')).toMatchObject({current:false,compliant:null})
    expect(await readPair('pair4',10070,9600)).toMatchObject({current:true,compliant:true})
    now=10200
    const unavailable=await readPair('pair5',10070,0,false,true)
    expect(unavailable).toMatchObject({current:false,receipt:{failures:[{objectRef:'node-b'}],report:{coverage:{unknown:2}}}})
    expect(unavailable.receipt.report.rows[1]!.cells.every(c=>c.reason==='not_observed'&&!c.evidence)).toBe(true)
    expect(ui.status('owner','pair4')).toMatchObject({current:false,compliant:null})
    now=10300
    // Only B must be newer than the local failure barrier of 10200.
    expect(await readPair('pair6',10150,10210)).toMatchObject({current:true,compliant:true})
    expect(countWire()).toBe(12)
    expect(handle.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
    return
   }
   ui.publish('owner',baseline)
   if(kind.startsWith('overlap')){
    const take=async(requestKey:string,members:string[],sample:number,offline?:string)=>{
     const receipts=Object.fromEntries(members.map(n=>[n,{contract:'cluskit_configuration_versions_v1',
      objectRef:'node-'+n,physicalKey:n==='a'?physicalA:'physical:'+n,observedAt:sample,
      versions:{'dtk.version':requestKey==='old'&&n==='a'?'26.04':'26.10'}}]))
     mode({receipts,offline})
     const targetRefs=members.map(n=>'node-'+n)
     ui.enqueue('owner',{profileId:'versions',targetRefs,baselineRef,requestKey,expectedGeneration:1})
     await daemon.tick()
     const r=ui.status('owner',requestKey)
     if(r?.state!=='settled')throw Error('missing overlap assessment')
     return {input:{ownerId:'owner',requestKey,pin,targetRefs,baselineRef,maxAgeMs:1000},receipt:r.receipt}
    }
    const first=reverse?['a','b']:['a'],second=reverse?['a']:['a','b']
    const old=await take('old',first,9900)
    expect(ui.status('owner','old')).toMatchObject({current:true,compliant:false})
    const check=async (k:typeof old,current:boolean)=>{
     const {input,receipt}=k
     const changes=()=>handle.db.readTx(tx=>tx.prepare('SELECT total_changes() AS n,(SELECT count(*) FROM ops_operations) ops,(SELECT count(*) FROM action_plans) plans,(SELECT count(*) FROM physical_holds) holds').get())
     const before=changes(),wire=countWire()
     expect(before).toMatchObject({ops:0,plans:0,holds:0})
     const expected={current,compliant:current?receipt.report.compliant:null,receipt}
     expect.soft(ui.status('owner',input.requestKey)).toMatchObject(expected)
     expect.soft(await audit.runRecorded(input)).toMatchObject({...expected,replayed:true})
     const basis={assessmentKey:input.requestKey,expectedReportDigest:receipt.report.reportDigest,
      artifact:{ref:'dtk/26.10',sha256:'a'.repeat(64)},drainRef:'scheduler/drain',bindingRef:'binding/install',
      probeRef:'service/probe',backupRef:'backup/last',window:{notBefore:now,notAfter:now+900},batches:[['node-a']],
      reversibility:{kind:'manual_recovery' as const}}
     if(current&&receipt.report.compliant===false)expect.soft(ui.previewChange('owner',basis)).toMatchObject({executable:false})
     else expect.soft(()=>ui.previewChange('owner',basis)).toThrow('configuration_change_basis_unavailable')
     expect(changes()).toEqual(before)
     expect(countWire()).toBe(wire)
    }
    now=10100
    if(kind==='overlap-topology')topology++
    if(kind==='overlap-physical')physicalA='physical:replacement'
    if(kind==='overlap-config')configurationA='r2'
    const other=await take('new',second,kind==='overlap-late'||kind==='overlap-other-down'?9800:kind==='overlap-tie'?9900:10050,
      kind==='overlap-down'?'a':kind==='overlap-other-down'?'b':undefined)
    expect(other.receipt.scopeDigest).not.toBe(old.receipt.scopeDigest)
    const unrelated=['overlap-topology','overlap-physical','overlap-config'].includes(kind)
    await check(other,unrelated||kind==='overlap')
    // Restore the candidate's exact frozen scope. A different configuration,
    // physical identity or topology must not have suppressed its evidence.
    topology=1;physicalA='physical:a';configurationA='r1'
    await check(old,unrelated||kind==='overlap-late'||kind==='overlap-other-down')
    if(kind==='overlap-down'||kind==='overlap-other-down'){
     expect(other.receipt.report.coverage.unknown).toBe(1)
     now=10200
     const last=await take('fresh',first,10180)
     await check(last,true)
     await check(old,false)
    }
    if(kind==='overlap'&&reverse){
     // A and B can be checked independently; never splice them into a new
     // complete report in place of the original [A,B] assessment.
     const onlyB=await take('only-b',['b'],10080)
     await check(onlyB,true);await check(other,true);await check(old,false)
    }
    return
   }
   if(kind==='page'){
    for(let i=0;i<17;i++)await read('m'+i,'a',9900,'26.04')
    expect(ui.status('owner','m0')).toMatchObject({current:true})
    now=10100
    await read('z','a',10050,'26.10')
    expect(ui.status('owner','m0')).toMatchObject({current:false,compliant:null})
    expect(countWire()).toBe(18)
    return
   }
   let late:Promise<Awaited<ReturnType<typeof audit.runRecorded>>>|undefined,release:()=>void=()=>{}
   if(kind==='late-failure'){
    // First read evaluated before K1, but its receipt will commit AFTER K1.
    now=9800
    const older=new ConfigurationAudit(handle.db,gateway,()=>now,targets)
    const raw=older.run.bind(older)
    let seen!:()=>void
    const evaluated=new Promise<void>(resolve=>{seen=resolve})
    const wait=new Promise<void>(resolve=>{release=resolve})
    mode({offline:'a'})
    older.run=async(...args)=>{const receipt=await raw(...args);seen();await wait;return receipt}
    late=older.runRecorded({ownerId:'owner',requestKey:'prior-outage',pin,baselineRef,targetRefs:['node-a'],maxAgeMs:1000})
    await Promise.race([evaluated,late])
    now=10000
   }
   const k1=await read('k1','a',9900,reverse?'26.04':'26.10')
   expect(k1.status.current).toBe(true)
   if(late){
    release()
    expect(await late).toMatchObject({receipt:{evaluatedAt:9800,report:{compliant:null}}})
    expect(ui.status('owner','k1')).toMatchObject({current:true,compliant:false})
    expect(countWire()).toBe(2)
    return
   }
   now=10100
   const owner=kind==='owner'?'second-owner':'owner',target=kind==='target'||kind==='wrong-target'?'b':'a'
   if(owner!=='owner')ui.publish(owner,baseline)
   const ref=kind==='baseline'?{id:'alternative',version:1}:baselineRef
   if(ref!==baselineRef)ui.publish(owner,{...baseline,...ref})
   const observed=kind==='late'?9800:kind==='stale'?9000:['duplicate','equal'].includes(kind)?9900:10050
   const value=['offline','wrong-target'].includes(kind)?'offline':kind==='duplicate'?'26.04':reverse?'26.10':'26.04'
   const k2=await read('k2',target,observed,value,owner,ref)
   expect(k1.status.receipt.scopeDigest===k2.status.receipt.scopeDigest).toBe(!['target','wrong-target'].includes(kind))
   const snapshot=()=>handle.db.readTx(tx=>tx.prepare('SELECT total_changes() n,(SELECT count(*) FROM configuration_assessments) nrows').get())
   const before=countWire(),saved=snapshot()
   const check=async(k:typeof k1,active:boolean)=>{
    const {ownerId,requestKey, targetRefs}=k.input
    const {receipt}=k.status
    const status=ui.status(ownerId,requestKey)
    const replay=await audit.runRecorded(k.input)
    const changes={assessmentKey:requestKey,expectedReportDigest:receipt.report.reportDigest,
     artifact:{ref:'dtk/26.10',sha256:'a'.repeat(64)},drainRef:'scheduler/drain',bindingRef:'binding/install',
     probeRef:'service/probe',backupRef:'backup/last',window:{notBefore:now,notAfter:now+900},batches:[targetRefs],
     reversibility:{kind:'manual_recovery' as const}}
    const preview=()=>ui.previewChange(ownerId,changes)
    const assertBasis=()=>handle.db.readTx(tx=>ui.assertCurrentAssessmentIn(tx,ownerId,{assessmentKey:requestKey,generation:1,
     scopeDigest:receipt.scopeDigest,reportDigest:receipt.report.reportDigest}))
    const outcome=(fn:()=>unknown)=>{try{fn();return 'accepted'}catch(e){return (e as Error).message}}
    const expected={current:active,compliant:active?receipt.report.compliant:null}
    expect.soft(status).toMatchObject({state:'settled',...expected})
    expect.soft(replay).toMatchObject({replayed:true,...expected})
    expect(replay.receipt).toEqual(receipt)
    expect.soft(outcome(preview)).toBe(active&&!receipt.report.compliant?'accepted':'configuration_change_basis_unavailable')
    expect.soft(outcome(assertBasis)).toBe(active?'accepted':'configuration_change_basis_unavailable')
   }
   await check(k1,!['same','equal','offline'].includes(kind))
   await check(k2,!['late','equal','offline','wrong-target','stale'].includes(kind))
   expect(snapshot()).toEqual(saved)
   expect(countWire()).toBe(before)
   expect(before).toBe(2)
   if(kind==='offline'||kind==='equal'){
    now=10200
    const k3=await read('k3','a',10150,'26.10')
    await check(k3,true)
    await check(k1,false)
    await check(k2,false)
    expect(countWire()).toBe(3)
   }
   expect(handle.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
  } finally { await Promise.all([ui.close(),daemon.close()]) }
 } finally {reviewer.close();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
