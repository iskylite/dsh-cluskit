import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {ConfigurationAuditControl} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore} from '../packages/plugin-ops-store/src/index.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

it('offers the next step only for first admission; neither a reviewed reader nor a published baseline authorizes a read',async()=>{
 const home=mkdtempSync(join(tmpdir(),'config-admission-')),store=openStore(home,()=>{}),db=store.db
 const gateway=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gateway),now=Date.now()
 const wire=join(home,'wire.jsonl'),control=join(home,'control.json')
 try{
  gateway.bindAssistant('owner')
  writeFileSync(control,'{}',{mode:0o600})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/config-audit-stdio.mjs',import.meta.url)),control,wire],env:[]}
  const conn=gateway.save({name:'Config admission',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(conn)
  const tool=gateway.list()[0]!.tools[0]!
  const selection={connectionId:conn.connectionId,toolName:tool.toolName,toolDigest:tool.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
  const profile={profileId:'versions',selection,revision:conn.revision,maxAgeMs:1000}
  const identity=new AssetIdentity(db),life=new Lifecycle(db),audit=new ConfigurationAudit(db,gateway)
  const daemon=()=>new ConfigurationAuditControl({controlPlane:{role:'daemon'},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)},audit,[profile])
  const pump=daemon()
  const stage=(batchId:string,allowEnrichment=true)=>{
   db.writeTx(tx=>{
    tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
     VALUES(?,?,?,1,0,?,?)`).run(batchId,'key:'+batchId,'scan:'+batchId,now,now)
    identity.ingestIn(tx,{batchId,allowEnrichment,receivedAt:now,observations:[
     {channel:'inband_ssh',address:'192.0.2.1',sampledAt:now,serial:'admission-001',sourceKey:'local-fixture'},
    ]})
   })
   return {batchId,previewDigest:identity.previewBatch(batchId).previewDigest,requestKey:'confirm:'+batchId}
  }
  const first=stage('first')
  expect(pump.admissionNextStep('first',1)).toBeNull()
  const saved=identity.admitBatch(first),objectRef=saved.items[0]!.objectRef!
  expect(identity.admitBatch(first)).toEqual(saved)
  expect(pump.admissionNextStep('first',1)).toBe('review')
  expect(pump.admissionNextStep('first',2)).toBeNull()
  stage('refresh')
  expect(identity.previewBatch('refresh').items[0]).toMatchObject({status:'admitted',objectRef})
  expect(pump.admissionNextStep('refresh',1)).toBeNull()
  expect(identity.admitBatch(stage('reconfirmed',false)).items[0]).toMatchObject({status:'admitted',objectRef})
  expect(pump.admissionNextStep('reconfirmed',1)).toBeNull()
  life.apply({objectRef,targetState:'pending_debug',reason:'identity reviewed',requestKey:'life-check',expectedRevision:1,expectedGeneration:1})
  expect(pump.admissionNextStep('first',1)).toBe('source')
  reviewer.review({...conn,toolName:tool.toolName,digest:tool.digest},'owner')
  const baseline={id:'dtk',version:1,expected:{'dtk.version':'26.10'}}
  pump.publish('other',baseline)
  expect(pump.admissionNextStep('first',1)).toBe('baseline')
  pump.publish('owner',baseline)
  expect(pump.admissionNextStep('first',1)).toBe('select')
  const expired=new ConfigurationAuditControl(db,new ConfigurationAudit(db,gateway,()=>now+86400001),[profile])
  expect(expired.admissionNextStep('first',1)).toBe('identity')
  await expired.close()
  const many=Array.from({length:17},(_,i)=>({channel:'inband_ssh' as const,address:'192.0.2.'+(i+2),sampledAt:now,serial:'admission-batch-'+i}))
  db.writeTx(tx=>{
   tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
    VALUES('many','key:many','scan:many',1,0,?,?)`).run(now,now)
   identity.ingestIn(tx,{batchId:'many',receivedAt:now,observations:many})
  })
  const batch=identity.admitBatch({batchId:'many',previewDigest:identity.previewBatch('many').previewDigest,requestKey:'confirm:many'})
  for(const item of batch.items)life.apply({objectRef:item.objectRef!,targetState:'pending_debug',reason:'reviewed',requestKey:'review:'+item.candidateId,expectedRevision:1,expectedGeneration:1})
  expect(pump.admissionNextStep('many',1)).toBe('split')
  await Promise.all([pump.tick(),pump.tick()])
  await pump.close()
  const reopened=daemon()
  expect(reopened.admissionNextStep('first',1)).toBe('select')
  await reopened.tick()
  await reopened.close()
  expect(existsSync(wire)).toBe(false)
  expect(db.readTx(d=>d.prepare("SELECT id FROM ops_outbox WHERE id GLOB 'configuration-read:*'").all())).toEqual([])
  for(const table of ['ops_operations','physical_holds','configuration_assessments'])expect(db.readTx(d=>d.prepare('SELECT 1 FROM '+table).all())).toEqual([])
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  expect(pump.admissionNextStep('first',1)).toBeNull()
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0,recovery_generation=2'))
  expect(pump.admissionNextStep('first',2)).toBeNull()
 }finally{reviewer.close();await gateway.close();store.close();rmSync(home,{recursive:true,force:true})}
})
