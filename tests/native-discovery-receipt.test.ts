import {afterEach,it,expect} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,readdirSync} from 'node:fs'
import {latestSchemaVersion,migrate,nativeDiscoveryReceiptSql,verifySchema} from '../packages/plugin-ops-store/src/migrations.ts'
import {nativeReceiptIn,validateNativeReceiptsIn} from '../packages/plugin-ops-store/src/native-discovery-receipt.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssetIdentity,DiscoveryService} from '../packages/plugin-cluster-ledger/src/index.ts'
import {nativeSummary,exactNativeObservationIn} from '../packages/plugin-cluster-ledger/src/native-receipt.ts'
const dbs:OpsDatabase[]=[]
afterEach(()=>{for(const db of dbs.splice(0))db.close()})
const address='192.0.2.10',leaseId='origin-read-1',job='discover-1',barrier=1100,at=1400
const item=(target=address,ssh=true)=>({node:target,state:'succeeded',code:0,data:{asset_discovery:{target,status:'succeeded',observed_at:new Date(1300).toISOString(),...(ssh?{ssh:{node_type:'superpod_compute',serial:'HOST-A',address}}:{})}}})
const done=(n=1,outcome='complete')=>({state:'COMPLETE',data:{task_id:job,state:'COMPLETE',discovery_outcome:outcome,total:n,succeeded:n,partial:0,canceled:0,skipped:0,failed:0}})
const snapshot=(db:OpsDatabase)=>db.readTx(d=>Object.fromEntries(['discovery_plans','discovery_scan_leases','discovery_occurrences','discovery_native_review',
 'discovery_identity_batches','discovery_candidates','discovery_observations','discovery_mcp_results'].map(table=>[table,d.prepare('SELECT * FROM '+table).all()])))
// Read an already submitted original key. A new send is never part of this test.
async function readOriginal(results:unknown[],original:number|null,state:string){
 const db=new OpsDatabase(':memory:',true);dbs.push(db)
 const review={revision:1,discoverDigest:'a'.repeat(64),statusDigest:'b'.repeat(64),streamDigest:'c'.repeat(64)}
 const scope={targets:[address]},binding={...review,connectionId:'read',kind:'inband_ssh',scope,planRevision:3,...(original===null?{}:{originGeneration:original})}
 db.writeTx(d=>{
  d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,health_state,created_at,updated_at) VALUES('a','node','a','physical-a','maintenance','unknown',1,1);
   INSERT INTO discovery_identity_aliases VALUES('serial','a','serial','HOST-A',0,1);
   INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('read','native','stdio','{}','healthy',1,1)`)
  d.prepare(`INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,revision,updated_at)
   VALUES('plan','one','inband_ssh','read',?,'0 * * * *',3,900)`).run(JSON.stringify({scope,review}))
  d.prepare(`INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,binding_json)
   VALUES(?,'plan','original-key',?,1,1,1350,'read',1,1180,1200,?)`).run(leaseId,job,JSON.stringify(binding))
  d.prepare(`INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id)
   VALUES('plan',1180,'running','pending_original_scan',1180,?)`).run(leaseId)
 })
 const calls:string[]=[]
 const service=new DiscoveryService(db,{
    async observeDiscoveryLease(id:string,v:number){calls.push(id+':'+v);return {found:true,task_id:job,state,results_complete:true,results}},
    async dispatchDiscoveryLease(){calls.push('forbidden');throw Error('no dispatch')}
 } as never,new AssetIdentity(db),()=>at)
 try{
  service.reconcilePending(at);await service.drain()
  expect(calls).toEqual([leaseId+':2'])
  return db
 }finally{await service.close()}
}
async function reconcile(results:unknown[],original:number|null=1){
  const db=await readOriginal(results,original,'COMPLETE')
  const rows=snapshot(db)
  expect(rows.discovery_occurrences).toMatchObject([{status:'completed',observation_count:1}])
  expect(rows.discovery_scan_leases).toMatchObject([{coverage:100,settled_at:at,outcome_unknown:0}])
  expect(rows.discovery_candidates).toMatchObject([{status:'admitted',admitted_asset_ref:'a'}])
  const q={leaseId,job,requestKey:'original-key',provider:'read',providerRevision:1,planId:'plan',planRevision:3,
    objectRef:'a',physicalKey:'physical-a',observationId:String(rows.discovery_observations![0]!.observation_id),address,
    generation:1,after:barrier,checkedBy:at}
  const read=(patch:Partial<typeof q>={})=>db.readTx(d=>exactNativeObservationIn(d,{...q,...patch}))
  return {db,rows,q,read,receipt:db.readTx(d=>nativeReceiptIn(d,leaseId))}
}
const marker={node:'',state:'',code:0,data:{cli_summary:true,total:1,succeeded:1,failed:0,canceled:0,skipped:0,partial:0,observations:[]}}
const mirrored=(rows:unknown[])=>({...done(),data:{...done().data,command_results:rows}})
const changes=(db:OpsDatabase)=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)

it('retains a bounded source proof, verifies only the exact source expectation and issues no write or repeat',async()=>{
 const data=item(),row={...data,data:{...data.data,unexpected:'do-not-store'}}
 const {db,read,q,receipt}=await reconcile([row,marker,mirrored([row,marker])])
 expect(receipt?.proof).toMatchObject({complete:true,requested:address,target:address,streamCount:1,mirrorCount:1,sampledAt:1300,failed:0})
 expect(JSON.stringify(receipt?.proof)).not.toContain('do-not-store')
 const before=changes(db)
 db.readTx(validateNativeReceiptsIn)
 expect(read()).toEqual({observationId:q.observationId,receiptSha:receipt!.digest})
 for(const drift of [{provider:'x'},{providerRevision:2},{leaseId:'new'},{job:'other'},{requestKey:'changed'},
   {planId:'new'},{planRevision:4},{address:'192.0.2.11'},{generation:2},{objectRef:'other'},{physicalKey:'other'},
   {observationId:'other'},{after:1180},{checkedBy:1399}])expect(read(drift)).toBeNull()
 expect(changes(db)).toBe(before)
 for(const statement of ['DELETE FROM discovery_native_receipts','UPDATE discovery_native_receipts SET receipt_json=receipt_json',
   'INSERT OR REPLACE INTO discovery_native_receipts SELECT * FROM discovery_native_receipts'])
   expect(()=>db.writeTx(d=>d.exec(statement))).toThrow(/native_receipt/)
 db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
 expect(read()).toBeNull()
 db.writeTx(d=>d.exec('UPDATE discovery_scan_leases SET version=version+1'))
 expect(()=>db.readTx(validateNativeReceiptsIn)).toThrow('native_receipt_changed')
})
it('keeps the original B02 outcomes while distinguishing hidden, repeated and foreign raw targets',async()=>{
 const good=await reconcile([item(),done()])
 expect(good.read()).not.toBeNull()
 for(const events of [[item('192.0.2.88'),done()],[item(),item('192.0.2.88',false),done(2)],
     [item(),item(),done()],[item(),mirrored([item(),item()])]]){
  const bad=await reconcile(events)
  expect(bad.rows).toEqual(good.rows)
  expect(bad.receipt?.proof.complete).toBe(false)
  expect(bad.read()).toBeNull()
 }
 const partial=await reconcile([item(),done(1,'partial')])
 expect(partial.rows.discovery_occurrences).toMatchObject([{reason:'partial_results'}])
 expect(partial.receipt?.proof).toMatchObject({outcome:'partial',complete:false})
 expect(partial.read()).toBeNull()
})
it('never backfills an old lease or re-uses a different original generation',async()=>{
 const old=await reconcile([item(),done()],null)
 expect(old.receipt).toBeUndefined()
 expect(old.read()).toBeNull()
 old.db.readTx(validateNativeReceiptsIn)
 const other=await reconcile([item(),done()],2)
 expect(other.receipt?.originGeneration).toBe(2)
 expect(other.read()).toBeNull()
})
it('accepts a valid mirror but not a truncated, ambiguous or contradictory summary',()=>{
 const row={event:'result',main_id:job,task_id:job,...item()},s={event:'summary',main_id:job,task_id:job,...done()}
 const valid=(events:unknown[])=>nativeSummary(events,'COMPLETE',job,address).complete
 expect(valid([mirrored([row,marker])])).toBe(true)
 expect(valid([row,{...s,data:{...s.data,observations:[{serial:'HOST-A',address}]}}])).toBe(true)
 expect(valid([row,marker,mirrored([row,marker])])).toBe(true)
 for(const events of [[{...row,task_id:'other'},s],[row,{...s,main_id:'other'}],[row,{...s,event:'sub_finished'}],
  [row,{...s,data:{...s.data,observations:[{serial:'OTHER',address}]}}],[row,{...marker,state:'failed'},s],[row,s,s],[row,marker,marker,s],[row,{...s,data:{...s.data,task_id:'other'}}],
  [row,mirrored([{...row,data:{...row.data,unexpected:true}}])],[row,mirrored([])],[row,mirrored([row,marker,marker])],
  [row,{...s,data:{...s.data,failed:1}}],[{...row,code:1},s],[{...row,truncated:true},s],
  [{...row,node:'other'},s],[{...row,state:'failed'},s],[{...row,data:{asset_discovery:{...row.data.asset_discovery,status:'partial'}}},s]])
  expect(valid(events)).toBe(false)
})

it('migrates a populated 35 atomically without manufacturing evidence behind a settled single-target lease',()=>{
 const db=new DatabaseSync(':memory:'),dir=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 try{
  db.exec('PRAGMA foreign_keys=ON')
  for(const file of readdirSync(dir).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=35).sort()){
   db.exec(readFileSync(new URL(file,dir),'utf8'))
   db.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(file.slice(0,3)),file)
  }
  db.exec(`INSERT INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,updated_at)
    VALUES('old','old','inband_ssh','{"scope":{"targets":["192.0.2.10"]}}','0 * * * *',1);
   INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,lease_expires_at,
      provider_id,provider_revision,scheduled_at_utc,submitted_at,settled_at,binding_json,coverage)
    VALUES('old-lease','old','old-key','old-job',1,999,'old-provider',1,11,11,12,
      '{"kind":"inband_ssh","scope":{"targets":["192.0.2.10"]},"planRevision":1}',100);
   INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,observation_count,started_at,finished_at,lease_id)
    VALUES('old',11,'completed',1,11,12,'old-lease');
   INSERT INTO discovery_identity_batches VALUES('old-lease','historical-digest',12)`)
  const rows=()=>['discovery_plans','discovery_scan_leases','discovery_occurrences','discovery_identity_batches']
    .map(t=>db.prepare('SELECT rowid,* FROM '+t).all())
  const before=rows()
  expect(verifySchema(db)).toBe(35)
  db.exec('BEGIN IMMEDIATE')
  try{
   db.exec(nativeDiscoveryReceiptSql)
   expect(()=>db.exec("INSERT INTO schema_migrations VALUES(35,1,'interruption')")).toThrow()
  }finally{db.exec('ROLLBACK')}
  expect(verifySchema(db)).toBe(35)
  expect(rows()).toEqual(before)
  db.exec('BEGIN IMMEDIATE')
  migrate(db,false)
  db.exec('COMMIT')
  expect(verifySchema(db)).toBe(latestSchemaVersion)
  expect(rows()).toEqual(before)
  expect(db.prepare('SELECT * FROM discovery_native_receipts').all()).toEqual([])
  validateNativeReceiptsIn(db)
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
 }finally{db.close()}
})

it.each(['failed','empty'] as const)('does not lose the lease pin or require a synthetic receipt for %s',async mode=>{
 const db=await readOriginal(mode==='empty'?[]:[{data:{discovery_outcome:'failed',total:1,succeeded:0,failed:1}}],1,'FAILED')
 db.readTx(validateNativeReceiptsIn)
 const lease=db.readTx(d=>d.prepare("SELECT json_extract(binding_json,'$.originGeneration') AS pin,outcome_unknown,settled_at FROM discovery_scan_leases").get())
 expect(lease).toEqual({pin:1,outcome_unknown:mode==='empty'?1:0,settled_at:mode==='empty'?null:at})
 const proof=db.readTx(d=>nativeReceiptIn(d,leaseId))
 if(mode==='empty')expect(proof).toBeUndefined()
 else expect(proof?.proof).toMatchObject({complete:false,outcome:'failed',target:null})
})
