import {createHash} from 'node:crypto'
import {describe,expect,it} from 'vitest'
import {AssetIdentity,hasAdmissibleIdentity,type DiscoverySample} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {DiscoveryService} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {bindAssistantIdentityIn} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {discoveryPreviewByDigestIn,discoveryPreviewIn,discoveryScope,discoveryTurn,draftDescription} from '../packages/plugin-ops-store/src/discovery-drafts.ts'

const UUID='4c40af0e-5739-4d5d-b9f1-bc3152a6b495'
const OTHER_UUID='5d97af8a-6c62-4002-b77d-a42a14423038'
const MAC='00:11:22:33:44:56'
const nic=(value=MAC)=>({value,permanent:true,physicalEthernet:true})
const sample=(o:Partial<DiscoverySample>={}):DiscoverySample=>({channel:'inband_ssh',sampledAt:1000,sourceKey:'lab-provider',...o})
function identityFixture(){
 const db=new OpsDatabase(':memory:',true),service=new AssetIdentity(db)
 const stage=(batchId:string,observations:DiscoverySample[])=>{service.recordBatch({batchId,observations,receivedAt:1700});return service.previewBatch(batchId)}
 const admit=(batchId:string,observations:DiscoverySample[])=>{const p=stage(batchId,observations);return service.admitBatch({batchId,previewDigest:p.previewDigest,requestKey:'admit-'+batchId})}
 return {db,service,stage,admit}
}

describe('V2 Stage 1 identity ladder',()=>{
 it('selects SN, then mainboard UUID, then the first physical MAC and never merges by IP or hostname',()=>{
  const {stage}=identityFixture()
  const bySn=stage('by-sn',[sample({hostname:'same',address:'192.0.2.8',serial:'SN-1',systemUuid:UUID,permanentMac:nic()})])
  expect(bySn.items).toMatchObject([{status:'ready',primary:{kind:'serial',value:'SN-1'}}])
  const byUuid=stage('by-uuid',[sample({serial:'Default string',systemUuid:UUID,permanentMac:nic()})])
  expect(byUuid.items).toMatchObject([{status:'ready',primary:{kind:'system_uuid',value:UUID}}])
  const byMac=stage('by-mac',[sample({serial:'To be filled by O.E.M.',systemUuid:'00000000-0000-0000-0000-000000000000',permanentMacs:[nic('00:11:22:33:44:57'),nic(MAC)]})])
  expect(byMac.items).toMatchObject([{status:'ready',primary:{kind:'ethernet_mac',value:'00:11:22:33:44:57'}}])
  const sameAddress=stage('same-address',[
   sample({hostname:'dup',address:'192.0.2.9',serial:'SN-A'}),sample({hostname:'dup',address:'192.0.2.9',serial:'SN-B'}),
  ])
  expect(sameAddress.items.map(i=>i.primary.value).sort()).toEqual(['SN-A','SN-B'])
  expect(sameAddress.items.every(i=>i.status==='ready')).toBe(true)
 })

 it('falls back from a vendor-duplicate SN to UUID and then to the first physical MAC',()=>{
  const {stage}=identityFixture()
  const uuidFallback=stage('dup-sn-uuid',[
   sample({serial:'DUP-SN',systemUuid:UUID,address:'192.0.2.10'}),
   sample({serial:'DUP-SN',systemUuid:OTHER_UUID,address:'192.0.2.11'}),
  ])
  expect(uuidFallback.items.map(i=>i.primary)).toEqual(expect.arrayContaining([
   {kind:'system_uuid',value:UUID},{kind:'system_uuid',value:OTHER_UUID},]))
  expect(uuidFallback.items.every(i=>i.status==='ready')).toBe(true)
  expect(uuidFallback.counts).toMatchObject({ready:2,conflict:0,deferred:0})
  const macFallback=stage('dup-sn-mac',[
   sample({serial:'DUP-MAC',permanentMac:nic('00:11:22:33:44:60'),address:'192.0.2.12'}),
   sample({serial:'DUP-MAC',permanentMac:nic('00:11:22:33:44:61'),address:'192.0.2.13'}),
  ])
  expect(macFallback.items.map(i=>i.primary.value).sort()).toEqual(['00:11:22:33:44:60','00:11:22:33:44:61'])
  expect(macFallback.items.every(i=>i.status==='ready')).toBe(true)
 })

 it('groups two channel samples by the first physical MAC without a provider correlation',()=>{
  const {stage}=identityFixture()
  const batch=stage('mac-group',[
   sample({channel:'inband_ssh',permanentMac:nic(),hostname:'mac-only',address:'192.0.2.70',sampledAt:1000}),
   sample({channel:'outband_redfish',permanentMac:nic(),hostname:'mac-only',address:'192.0.2.71',sampledAt:1000}),
  ])
  expect(batch.items).toHaveLength(1)
  expect(batch.items).toMatchObject([{status:'ready',primary:{kind:'ethernet_mac',value:MAC}}])
  expect(batch.items[0]!.candidateId).toMatch(/^candidate:/)
 })

 it('defers a sample with no valid identity and never overwrites a conflicting asset',()=>{
  const {db,service,stage,admit}=identityFixture()
  const existing=admit('existing',[sample({serial:'SN-1',systemUuid:UUID,permanentMac:nic(),address:'192.0.2.20'})]).items[0]!
  expect(existing.status).toBe('admitted')
  const before=db.readTx(d=>d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(existing.objectRef!))
  const conflict=stage('uuid-change',[sample({serial:'SN-1',systemUuid:OTHER_UUID})])
  expect(conflict.items).toMatchObject([{status:'conflict',reason:'uuid_conflict',conflictAssetRef:existing.objectRef}])
  const result=service.admitBatch({batchId:conflict.batchId,previewDigest:conflict.previewDigest,requestKey:'conflict-attempt'})
  expect(result.items).toMatchObject([{status:'conflict',objectRef:null}])
  expect(db.readTx(d=>d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(existing.objectRef!))).toEqual(before)
  const unknown=stage('no-identity',[sample({hostname:'unknown-host',address:'192.0.2.30'})])
  expect(unknown.items).toMatchObject([{status:'deferred',reason:'identity_unavailable',primary:{kind:'unknown'}}])
  expect(unknown.counts).toMatchObject({total:1,ready:0,deferred:1,unselected:0})
  const unknownResult=service.admitBatch({batchId:unknown.batchId,previewDigest:unknown.previewDigest,requestKey:'unknown-attempt'})
  expect(unknownResult.items).toMatchObject([{status:'deferred',objectRef:null,reason:'identity_unavailable'}])
 })

 it('admits single-channel SSH directly to pending_debug and reports suitable/unselected counts',()=>{
  const {db,service,stage}=identityFixture()
  const batch=stage('ssh-only',[sample({serial:'SSH-ONLY-1',address:'192.0.2.40'})])
  expect(batch).toMatchObject({counts:{total:1,ready:1,conflict:0,admitted:0,deferred:0,unselected:1,forceEligible:0}})
  expect(batch.suitableIds).toEqual([batch.items[0]!.candidateId])
  expect(batch.unselectedIds).toEqual(batch.suitableIds)
  const result=service.admitBatch({batchId:batch.batchId,previewDigest:batch.previewDigest,requestKey:'ssh-only-admit'}).items[0]!
  expect(result).toMatchObject({status:'admitted',objectRef:expect.stringMatching(/^node:/)})
  expect(db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(result.objectRef!))).toEqual({lifecycle_state:'pending_debug'})
  expect(db.readTx(d=>d.prepare("SELECT from_state,to_state FROM asset_lifecycle_receipts WHERE object_ref=?").all(result.objectRef!))).toEqual([{from_state:'pending_admission',to_state:'pending_debug'}])
  expect(db.readTx(d=>d.prepare("SELECT alias_kind,alias_value,paired FROM discovery_identity_aliases WHERE object_ref=?").all(result.objectRef!))).toEqual([{alias_kind:'serial',alias_value:'SSH-ONLY-1',paired:1}])
  expect(db.readTx(d=>hasAdmissibleIdentity(d,result.objectRef!))).toBe(true)
  const after=service.previewBatch(batch.batchId)
  expect(after.counts).toMatchObject({admitted:1,ready:0,unselected:0})
  expect(after.suitableIds).toEqual([])
  const pair=stage('two-unselected',[sample({serial:'LEFT-1'}),sample({serial:'LEFT-2'})])
  const chosen=pair.items.find(i=>i.primary.value==='LEFT-1')!
  service.admitBatch({batchId:pair.batchId,previewDigest:pair.previewDigest,requestKey:'admit-one',candidateIds:[chosen.candidateId]})
  const remaining=service.previewBatch(pair.batchId)
  expect(remaining.counts).toMatchObject({total:2,admitted:1,deferred:0,unselected:1,ready:1})
  expect(remaining.unselectedIds).toEqual(remaining.suitableIds)
  expect(remaining.deferredIds).toEqual([])
 })

 it('keeps legacy deferred MAC review working without turning the MAC into a ledger alias',()=>{
  const {db,service}=identityFixture()
  db.writeTx(d=>{
   d.prepare("INSERT INTO discovery_identity_batches(batch_id,input_digest,received_at) VALUES('legacy','legacy-digest',1)").run()
   const evidence={kind:'node',samples:[],observationIds:[],proofs:[{kind:'ethernet_mac',value:MAC,paired:false}],observedSerial:[],observedUuid:[],observedMac:[MAC],reason:'mac_review_required'}
   d.prepare("INSERT INTO discovery_candidates(candidate_id,batch_id,primary_identity_kind,primary_identity_value,status,payload_json,created_at) VALUES('candidate:legacy','legacy','ethernet_mac',?,'deferred',?,1)").run(MAC,JSON.stringify(evidence))
  })
  const preview=service.previewBatch('legacy')
  expect(preview.items).toMatchObject([{status:'deferred',forceEligible:true,reason:'mac_review_required'}])
  expect(preview.forceEligibleIds).toEqual(['candidate:legacy'])
  expect(service.admitBatch({batchId:'legacy',previewDigest:preview.previewDigest,requestKey:'legacy-no-force'}).items).toMatchObject([{status:'deferred'}])
  const args={batchId:'legacy',previewDigest:preview.previewDigest,requestKey:'legacy-review',candidateId:'candidate:legacy',evidenceNote:'Operator verified the chassis label'}
  expect(()=>service.reviewUnpairedMac({...args,evidenceNote:' '})).toThrow('manual_mac_review_evidence_required')
  const review=service.reviewUnpairedMac(args)
  expect(review.item).toMatchObject({candidateId:'candidate:legacy',status:'admitted',reason:null})
  expect(db.readTx(d=>d.prepare('SELECT alias_kind FROM discovery_identity_aliases WHERE object_ref=?').all(review.item.objectRef))).toEqual([{alias_kind:'manual_id'}])
  expect(db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(review.item.objectRef!))).toEqual({lifecycle_state:'pending_debug'})
 })
})

describe('V2 Stage 1 discovery drafts and one-shot retries',()=>{
 it('accepts IP targets and does not turn fault reports into discovery intent',()=>{
  expect(discoveryScope('发现节点 192.0.2.8、192.0.2.9')).toMatchObject({targets:['192.0.2.8','192.0.2.9'],invalid:false})
  expect(discoveryScope('发现 192.0.2.[1-3]')).toMatchObject({targets:['192.0.2.1','192.0.2.2','192.0.2.3'],invalid:false})
  expect(discoveryScope('发现 192.0.2.999').invalid).toBe(true)
  expect(draftDescription('发现节点 192.0.2.8')).toContain('192.0.2.8')
  expect(discoveryTurn('我发现 p1c9 掉线了')).toBeUndefined()
  expect(discoveryTurn('我发现 p1c9 节点掉线了')).toBeUndefined()
  expect(discoveryTurn('刚才的发现任务怎么样了')).toBeUndefined()
  expect(discoveryTurn('发现 POD1 节点 p1c[0-9]和p1s[0-3]')).toBe('create')
  expect(discoveryTurn('你发现下POD1超节点的节点吧，主要包括p1c[0-9]和p1s[0-3]')).toBe('create')
 })

 it('returns all reviewed MCP sources and resolves the selected digest',()=>{
  const f=draftFixture()
  const pin=f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-1'))
  expect(pin.sources).toHaveLength(2)
  expect(pin.sources.map(s=>s.connectionId).sort()).toEqual(['c1','c2'])
  expect(pin.connectionId).toBe('c1')
  expect(new Set(pin.sources.map(s=>s.digest)).size).toBe(2)
  const selected=f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-1','c2'))
  expect(selected).toMatchObject({connectionId:'c2',name:'Beta'})
  expect(selected.digest).not.toBe(pin.digest)
  expect(f.db.readTx(d=>discoveryPreviewByDigestIn(d,'assistant','task-1',selected.digest))).toMatchObject({connectionId:'c2',digest:selected.digest})
  expect(()=>f.db.readTx(d=>discoveryPreviewByDigestIn(d,'assistant','task-1','0'.repeat(64)))).toThrow('discovery_preview_stale')
  expect(()=>f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-1','missing'))).toThrow('discovery_source_required')
  const ip=f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-ip'))
  expect(ip.targets).toEqual(['192.0.2.8','192.0.2.9'])
 })

 it('retries only terminal failures under once:<taskId>:<attempt> while keeping plan id once:<taskId>',()=>{
  const f=draftFixture()
  const pin=f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-1'))
  const generation=f.db.readTx(d=>Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation))
  const scan=(digest:string,attempt?:number)=>f.service.scanOnce('assistant','task-1',digest,generation,attempt)
  const first=scan(pin.digest)
  expect(first).toMatchObject({planId:'once:task-1',requestKey:'once:task-1',attempt:1,state:'pending_original_scan'})
  expect(()=>scan(pin.digest,2)).toThrow('pending_original_scan')
  f.db.writeTx(d=>{
   d.prepare("UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0 WHERE lease_id=?").run(f.now,first.leaseId)
   d.prepare("UPDATE discovery_occurrences SET status='failed',reason='remote_discovery_failed',finished_at=? WHERE lease_id=?").run(f.now,first.leaseId)
  })
  const second=scan(pin.digest,2)
  expect(second).toMatchObject({planId:'once:task-1',requestKey:'once:task-1:2',attempt:2,state:'pending_original_scan'})
  expect(f.db.readTx(d=>d.prepare('SELECT revision,connection_id FROM discovery_plans WHERE id=?').get('once:task-1'))).toEqual({revision:2,connection_id:'c1'})
  expect(f.db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get('task-1'))).toEqual({status:'active',status_reason:'running'})
  expect(()=>scan(pin.digest,3)).toThrow('pending_original_scan')
  f.db.writeTx(d=>{
   d.prepare("UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0 WHERE lease_id=?").run(f.now,second.leaseId)
   d.prepare("UPDATE discovery_occurrences SET status='completed',reason=NULL,finished_at=? WHERE lease_id=?").run(f.now,second.leaseId)
  })
  expect(()=>scan(pin.digest,3)).toThrow('discovery_retry_not_allowed')
  f.db.writeTx(d=>d.prepare("UPDATE discovery_occurrences SET status='failed',reason='remote_discovery_failed' WHERE lease_id=?").run(second.leaseId))
  const other=f.db.readTx(d=>discoveryPreviewIn(d,'assistant','task-1','c2'))
  const third=scan(other.digest,3)
  expect(third).toMatchObject({planId:'once:task-1',requestKey:'once:task-1:3',attempt:3})
  expect(f.db.readTx(d=>d.prepare('SELECT revision,connection_id FROM discovery_plans WHERE id=?').get('once:task-1'))).toEqual({revision:3,connection_id:'c2'})
  expect(f.db.readTx(d=>d.prepare('SELECT request_key,provider_id,plan_id FROM discovery_scan_leases WHERE lease_id=?').get(third.leaseId))).toEqual({request_key:'once:task-1:3',provider_id:'c2',plan_id:'once:task-1'})
  expect(()=>scan(pin.digest,0)).toThrow('invalid_discovery_attempt')
 })
})

function draftFixture(){
 const db=new OpsDatabase(':memory:',true),now=1_700_000_000_000
 db.writeTx(d=>{
  bindAssistantIdentityIn(d,'assistant',now)
  for(const [id,name,digest] of [['c1','Alpha','a'.repeat(64)],['c2','Beta','b'.repeat(64)]] as const){
   d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES(?,?,'stdio','{}','healthy',1,1,?,?)").run(id,name,now,now)
   for(const tool of ['discover','task_status','task_stream'])
    d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES(?,?,'','{}',1,0,?,1,'read_only',1,?,NULL)").run(id,tool,digest,digest)
  }
  for(const [id,requirements] of [['task-1','发现 POD1 节点 p1c[0-9]'],['task-ip','发现节点 192.0.2.8 和 192.0.2.9']] as const){
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,status,status_reason,created_at,updated_at) VALUES(?,?,'general',?,?,'waiting_user','input_required',?,?)").run(id,'assistant',requirements,requirements,now,now)
   const contract=JSON.stringify({oneTimeDraft:true,requirements})
   d.prepare('INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES(?,1,1,?,?,?)').run(id,createHash('sha256').update(contract).digest('hex'),contract,now)
  }
 })
 const provider={discoveryCatalog(){},discoveryCatalogAvailable(){return true},dispatchDiscoveryLease(){throw Error('not_dispatched')},observeDiscoveryLease(){throw Error('not_dispatched')},planCatalog(){throw Error('unused')},readPlannedTool(){throw Error('unused')}}
 const store={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),controlPlane:{role:'ui'}}
 const service=new DiscoveryService(store as never,provider as never,{} as never,()=>now)
 return {db,service,now}
}
