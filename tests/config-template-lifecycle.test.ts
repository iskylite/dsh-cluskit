import {describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssetIdentity,hasAdmissibleIdentity,triadComplete,type DiscoverySample} from '../packages/plugin-cluster-ledger/src/identity.ts'

const UUID='4c40af0e-5739-4d5d-b9f1-bc3152a6b495'
const MAC='00:11:22:33:44:56'
const nic={value:MAC,permanent:true,physicalEthernet:true}
const sample=(o:Partial<DiscoverySample>={}):DiscoverySample=>({channel:'inband_ssh',sampledAt:1000,address:'192.0.2.10',...o})

function fixture(){
 const db=new OpsDatabase(':memory:',true);const s=new AssetIdentity(db)
 return {db,s}
}
describe('pending_identity / pending_debug admission lifecycle (patch 10)',()=>{
 it('lands a triad-complete node directly in pending_debug without any dispatch',()=>{
  const {db,s}=fixture()
  const obs=[sample({serial:'TRIAD-1',systemUuid:UUID,permanentMac:nic}),sample({channel:'outband_redfish',serial:'TRIAD-1',systemUuid:UUID,permanentMac:nic,address:'192.0.2.11'})]
  s.recordBatch({batchId:'triad',observations:obs,receivedAt:1})
  const p=s.previewBatch('triad')
  expect(p.items[0]?.status).toBe('ready')
  const r=s.admitBatch({batchId:'triad',previewDigest:p.previewDigest,requestKey:'triad-admit'}).items[0]!
  expect(r.status).toBe('admitted')
  const a=db.readTx(d=>d.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(r.objectRef!))!
  expect(a).toEqual({lifecycle_state:'pending_debug',revision:1})
  const receipts=db.readTx(d=>d.prepare('SELECT from_state,to_state FROM asset_lifecycle_receipts WHERE object_ref=?').all(r.objectRef!))
  expect(receipts).toEqual([{from_state:'pending_admission',to_state:'pending_debug'}])
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_operations').get())).toEqual({n:0})
  db.close()
 })
 it('lands an outband-only node with one valid identity directly in pending_debug',()=>{
  const {db,s}=fixture()
  const oob=[sample({channel:'outband_redfish',serial:'OOB-1',systemUuid:UUID,permanentMac:nic,address:'192.0.2.20'})]
  s.recordBatch({batchId:'oob',observations:oob,receivedAt:1})
  const p=s.previewBatch('oob')
  const r=s.admitBatch({batchId:'oob',previewDigest:p.previewDigest,requestKey:'oob-admit'}).items[0]!
  expect(r.status).toBe('admitted')
  expect(db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(r.objectRef!)!.lifecycle_state)).toBe('pending_debug')
  s.recordBatch({batchId:'oob-inband',receivedAt:2,observations:[sample({serial:'OOB-1',systemUuid:UUID,permanentMac:nic,address:'192.0.2.21'}),sample({channel:'outband_redfish',serial:'OOB-1',systemUuid:UUID,permanentMac:nic,address:'192.0.2.22'})]})
  expect(db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(r.objectRef!)!.lifecycle_state)).toBe('pending_debug')
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM ops_assets').get())).toEqual({n:1})
  db.close()
 })
 it('promotes a historical pending_identity asset with any single valid alias on the next observation',()=>{
  const {db,s}=fixture()
  s.recordBatch({batchId:'one',observations:[sample({serial:'SINGLE-1'})],receivedAt:1})
  const p=s.previewBatch('one')
  const r=s.admitBatch({batchId:'one',previewDigest:p.previewDigest,requestKey:'one-admit'}).items[0]!
  expect(r.status).toBe('admitted')
  db.writeTx(d=>d.prepare("UPDATE ops_assets SET lifecycle_state='pending_identity' WHERE object_ref=?").run(r.objectRef!))
  expect(db.readTx(d=>hasAdmissibleIdentity(d,r.objectRef!))).toBe(true)
  s.recordBatch({batchId:'one-again',observations:[sample({serial:'SINGLE-1',sampledAt:2000})],receivedAt:2})
  expect(db.readTx(d=>d.prepare('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?').get(r.objectRef!)!.lifecycle_state)).toBe('pending_debug')
  expect(db.readTx(d=>d.prepare("SELECT from_state,to_state,reason FROM asset_lifecycle_receipts WHERE object_ref=? AND from_state='pending_identity'").get(r.objectRef!)))
    .toEqual({from_state:'pending_identity',to_state:'pending_debug',reason:'identity_replenished'})
  db.close()
 })
 it('hasAdmissibleIdentity accepts any one valid tier but not invalid or empty evidence',()=>{
  expect(triadComplete({observedSerial:['S'],observedUuid:[UUID],observedMac:[MAC]})).toBe(true)
  expect(hasAdmissibleIdentity({observedSerial:['S'],observedUuid:[],observedMac:[]})).toBe(true)
  expect(hasAdmissibleIdentity({observedSerial:[],observedUuid:[UUID],observedMac:[]})).toBe(true)
  expect(hasAdmissibleIdentity({observedSerial:[],observedUuid:[],observedMac:[MAC]})).toBe(true)
  expect(hasAdmissibleIdentity({observedSerial:[],observedUuid:[],observedMac:[],reason:'identity_unavailable'})).toBe(false)
  expect(hasAdmissibleIdentity({observedSerial:[],observedUuid:[],observedMac:[]})).toBe(false)
 })
})
