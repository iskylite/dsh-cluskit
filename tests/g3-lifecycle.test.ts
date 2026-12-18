import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {Lifecycle,lifecycleStates,type Change} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'
const active:OpsDatabase[]=[];afterEach(()=>{for(const db of active.splice(0))db.close()})
function setup(){
 const db=new OpsDatabase(':memory:',true);active.push(db);const ledger=new Lifecycle(db,()=>5000)
 db.writeTx(d=>{
  for(const [ref,kind] of [['P','pod'],['N1','node'],['N2','node'],['DCU','accelerator']] as const){
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?, 'pending_debug',100,100)").run(ref,kind,ref,ref+'_phys')
  }
  for(const [p,c,t] of [['P','N1','physical_parent'],['P','N2','physical_parent'],['N2','DCU','physical_component']] as const){
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES(?,'membership',?,?,?,1)").run(p+c,t,p,c)
  }
 })
 const q:Change={objectRef:'P',targetState:'debugging',expectedGeneration:1,expectedTopologyRevision:1,expectedRevision:1,requestKey:'job-A',reason:'开始整组调试'}
 return {db,ledger,q}
}
describe('M5 ledger state, explicit topology and D-17',()=>{
 it('aligns a reviewed POD without changing directly admitted members twice',()=>{
  const {db,ledger,q}=setup()
  db.writeTx(d=>d.prepare("UPDATE ops_assets SET lifecycle_state='pending_review' WHERE object_ref='P'").run())
  const receipt=ledger.apply({...q,targetState:'pending_debug'})
  expect(receipt.changed.map(x=>x.objectRef)).toEqual(['P'])
  expect(ledger.apply({...q,expectedRevision:2,requestKey:'job-B'}).changed).toHaveLength(3)
 })
 it('blocks the whole group on a held accelerator alias; reports the conflicting operation and never dispatches a benchmark',()=>{
  const {db,ledger,q}=setup()
  db.writeTx(d=>d.prepare("INSERT INTO physical_holds VALUES('hold','DCU_phys','other/alias','benchmark','existing',1,1,NULL)").run())
  let error:unknown;try{ledger.apply(q)}catch(e){error=e}
  expect(error).toMatchObject({code:'hold_conflict',conflicts:[{holdId:'hold',holderRef:'existing'}]})
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM asset_transitions').get()?.n)).toBe(0)
  expect(db.readTx(d=>d.prepare("SELECT count(*) n FROM ops_assets WHERE lifecycle_state='pending_debug'").get()?.n)).toBe(4)
  db.writeTx(d=>d.prepare("UPDATE physical_holds SET released_at=100 WHERE hold_id='hold'").run())
  const receipt=ledger.apply(q);expect(receipt.changed.map(m=>m.objectRef)).toEqual(['P','N1','N2'])
  expect(ledger.apply(q)).toEqual(receipt)
  expect(()=>ledger.apply({...q,reason:'不是原请求'})).toThrow('request_key_conflict')
  expect(db.readTx(d=>d.prepare('SELECT (SELECT count(*) FROM ops_operations) ops,(SELECT count(*) FROM benchmark_runs) jobs,(SELECT count(*) FROM asset_transitions) transitions').get())).toEqual({ops:0,jobs:0,transitions:3})
 })
 it('fails closed on stale revision, missing group topology version, wrong generation, quarantine, blank reason and non-uniform member state',()=>{
  const {db,ledger,q}=setup()
  const {expectedTopologyRevision,...withoutTopo}=q
  expect(()=>ledger.apply({...q,expectedRevision:2})).toThrow('stale_asset_revision')
  expect(()=>ledger.apply(withoutTopo)).toThrow('stale_topology_revision')
  expect(()=>ledger.apply({...q,expectedGeneration:999})).toThrow('stale_recovery_generation')
  expect(()=>ledger.apply({...q,reason:' '})).toThrow('invalid_lifecycle')
  db.writeTx(d=>d.prepare("UPDATE ops_assets SET lifecycle_state='in_service' WHERE object_ref='N2'").run())
  expect(()=>ledger.apply(q)).toThrow('group_member_state_mismatch')
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM asset_lifecycle_receipts').get()?.n)).toBe(0)
  db.writeTx(d=>d.prepare("UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1").run())
  expect(()=>ledger.apply(q)).toThrow('recovery_quarantine')
 })
 it('never admits a borrowed state or offers an unverified accept/activate shortcut',()=>{
  const {ledger,q}=setup()
  expect(lifecycleStates).toHaveLength(9);expect(lifecycleStates).toContain('pending_identity');expect(lifecycleStates).not.toContain('loaned')
  for(const s of ['pending_delivery','in_service'] as const)expect(()=>ledger.apply({...q,targetState:s})).toThrow('delivery_evidence_workflow_required')
  expect(()=>ledger.apply({...q,targetState:'loaned' as Change['targetState']})).toThrow('unknown_lifecycle_state')
 })
 it('retirement and retake require separate owner attested evidence bound to the same generation, asset and revision',()=>{
  const {db,ledger}=setup()
  db.writeTx(d=>d.prepare("UPDATE ops_assets SET lifecycle_state='in_service' WHERE kind='node'").run())
  const q={objectRef:'N1',targetState:'retired',expectedRevision:1,expectedGeneration:1,reason:'设备移交已结束',requestKey:'retire'} as const
  expect(()=>ledger.apply(q)).toThrow('disposition_evidence_required')
  const form={objectRef:'N1',kind:'retirement',note:'机架已清点，设备已交回',requestKey:'doc1',expectedRevision:1,expectedGeneration:1} as const
  const {evidenceId}=ledger.recordDisposition(form)
  expect(ledger.recordDisposition(form).evidenceId).toBe(evidenceId)
  expect(()=>ledger.recordDisposition({...form,note:'替换记录'})).toThrow('request_key_conflict')
  expect(()=>ledger.apply({...q,objectRef:'N2',evidenceRef:evidenceId})).toThrow('disposition_evidence_required')
  expect(ledger.apply({...q,evidenceRef:evidenceId})).toMatchObject({revision:2})
  const retake={...q,expectedRevision:2,targetState:'pending_review' as const,requestKey:'retake'}
  expect(()=>ledger.apply({...retake,evidenceRef:evidenceId})).toThrow('disposition_evidence_required')
  const next=ledger.recordDisposition({...form,kind:'retake',expectedRevision:2,requestKey:'doc2',note:'设备已收回并待复核'})
  expect(ledger.apply({...retake,evidenceRef:next.evidenceId}).changed[0]?.toState).toBe('pending_review')
 })
 it('requires real incident and independent, target-specific, fresh healthy evidence to leave maintenance',()=>{
  const {db,ledger}=setup()
  db.writeTx(d=>{d.prepare("UPDATE ops_assets SET lifecycle_state='in_service' WHERE object_ref='N1'").run();d.prepare("INSERT INTO incidents(incident_id,target_ref,status,created_at,updated_at) VALUES('i1','N1','open',1,1)").run()})
  const q={objectRef:'N1',expectedGeneration:1,expectedRevision:1,targetState:'maintenance' as const,reason:'已确认需维护',requestKey:'take'}
  expect(()=>ledger.apply(q)).toThrow('active_incident_evidence_required')
  ledger.apply({...q,evidenceRef:'i1'})
  const next={...q,targetState:'pending_review' as const,expectedRevision:2,requestKey:'review',evidenceRef:'nhc'}
  expect(()=>ledger.apply(next)).toThrow('independent_recheck_required')
  db.writeTx(d=>d.prepare("INSERT INTO nhc_evidences VALUES('nhc','N1','healthy','call',?,'{}',5000,6000)").run('a'.repeat(64)))
  expect(ledger.apply(next).changed[0]?.toState).toBe('pending_review')
 })
})
