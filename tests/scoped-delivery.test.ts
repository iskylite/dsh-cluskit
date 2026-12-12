import {afterEach,expect,it} from 'vitest'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes,randomUUID} from 'node:crypto'
import {openStore,TaskControl} from '../packages/plugin-ops-store/src/index.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {AssetIdentity,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {CluskitPool} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {DeliveryService} from '../packages/plugin-cluskit-ops/src/delivery.ts'
import {PodDelivery,markPodAcceptanceStale} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {benchmarkDomainOwner} from './fixtures/benchmark-domain-owner.ts'
import {provision} from './fixtures/benchmark-witness.ts'
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const off of cleanup.splice(0).reverse())await off()})
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'scoped-delivery-')),home=join(root,'home'),install=provision(home),handle=openStore(home,()=>{}),db=handle.db,pool=new CluskitPool(install.source)
 await pool.start()
 const capacity=()=>({providerId:pool.providerId,available:true,revision:1,maxNodes:1,maxDevices:0,maxConcurrentOperations:1,maxParallelism:1}),domain=await benchmarkDomainOwner(db,home,pool,capacity)
 let closed=false;const shutdown=async()=>{if(closed)return;closed=true;try{await domain.close();await pool.close()}finally{handle.close()}}
 cleanup.push(async()=>{await shutdown();rmSync(root,{recursive:true,force:true})})
 const identity=new AssetIdentity(db),observation={channel:'inband_ssh' as const,address:'192.0.2.64',serial:'SCOPED-0064',health:'healthy' as const}
 identity.recordBatch({batchId:'discovered',observations:[{...observation,sampledAt:Date.now()}]})
 const node=identity.admitBatch({batchId:'discovered',previewDigest:identity.previewBatch('discovered').previewDigest,requestKey:'admit'}).items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const)new Lifecycle(db).apply({objectRef:node,targetState,requestKey:randomUUID(),reason:'核对隔离夹具台账',expectedRevision:Number(db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision)),expectedGeneration:1})
 await new Promise(done=>setTimeout(done,2));identity.recordBatch({batchId:'fresh',observations:[{...observation,sampledAt:Date.now()}]})
 const step:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:.01},metrics:{Rmax:{unit:'TFLOPS',min:.005}},weight:1,acceptanceEvidenceTtlMs:300000}
 const profiles=new BenchmarkProfiles(db),draft=profiles.manageProfileDraft({profileId:'scoped',name:'Single node',spec:{steps:[step]},requestKey:'draft'}),profile=profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'publish'}),taskId=new TaskControl(db).createTask('owner-session','单节点真实原件台账签署','benchmark')
 const p=domain.preview({taskId,targetRef:node,...profile,bindings:[{stepName:'hpl',targets:[{objectRef:node,deviceRefs:[]}]}]});domain.approve(p)
 const stepId=String(db.readTx(d=>d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=?').get(p.runId)!.step_id)),started=await domain.dispatch(taskId,stepId)
 expect((await domain.effects.reconcile(started.operationId)).state).toBe('completed')
 const coverage=await new BenchmarkEvidence(db,pool).collect(taskId,started.operationId)
 expect(coverage.ready).toBe(true);expect(coverage.required.cells[0]!.historical_observation!.originalSha256).toMatch(/^[a-f0-9]{64}$/u)
 expect(domain.verify(taskId)).toEqual({released:true})
 let now=Date.now();const delivery=new DeliveryService(db,()=>now),request={targetRef:node,scopeKind:'node' as const,taskId,revision:0,expectedGeneration:1}
 return {root,home,db,node,taskId,delivery,request,shutdown,advance:(ms:number)=>{now+=ms},starts:()=>readFileSync(join(install.tasks,'bench-calls.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(c=>c.name==='bench_run')}
}
it('signs an exact actual node only after one real Action, original evidence and quality release; replays the original signing after expiry',async()=>{
 const f=await fixture(),preview=f.delivery.preview(f.request)
 expect(preview).toMatchObject({ready:true,scopeKind:'node',targetRef:f.node,serving:'unknown',memberSnapshot:[{objectRef:f.node,kind:'node',physicalKey:expect.any(String)}]})
 f.advance(1);expect(f.delivery.preview(f.request).previewDigest).toBe(preview.previewDigest)
 const q={...f.request,requestKey:'accept-node',previewDigest:preview.previewDigest},[a,b]=await Promise.all([Promise.resolve().then(()=>f.delivery.accept(q)),Promise.resolve().then(()=>f.delivery.accept(q))])
 expect(a).toEqual(b);expect(a).toMatchObject({targetRef:f.node,scopeKind:'node',stage:'accepted',serving:'unknown'});expect(a).not.toHaveProperty('podRef')
 expect(f.db.readTx(d=>d.prepare('SELECT kind,lifecycle_state FROM ops_assets').all())).toEqual([{kind:'node',lifecycle_state:'pending_delivery'}])
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM pod_acceptance_bases').get()!.n)).toBe(1)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(0)
 f.advance(300001);expect(f.delivery.accept(q)).toEqual(a)
 expect(()=>f.delivery.accept({...q,previewDigest:'0'.repeat(64)})).toThrow('delivery_request_key_conflict')
 expect(f.delivery.read({targetRef:f.node,scopeKind:'node',taskId:f.taskId})).toMatchObject({stage:'accepted',revision:1,serving:'unknown'})
 expect(f.starts()).toHaveLength(1)
 const legacy=new PodDelivery(f.db,{run:async()=>{throw Error('no health call expected')}})
 expect(()=>legacy.accept({podRef:f.node,taskId:f.taskId,revision:1,requestKey:'fake-pod'})).toThrow('delivery_scope_kind_mismatch')
})
it('rejects a stale configuration basis and a forged node/POD scope without a second operation or acceptance',async()=>{
 const f=await fixture(),preview=f.delivery.preview(f.request)
 expect(()=>f.delivery.preview({...f.request,scopeKind:'pod'})).toThrow('delivery_scope_kind_mismatch')
 f.db.writeTx(d=>markPodAcceptanceStale(d,f.node,Date.now()+1,'configuration_changed'))
 expect(()=>f.delivery.accept({...f.request,requestKey:'stale',previewDigest:preview.previewDigest})).toThrow('delivery_preview_stale')
 expect(f.delivery.preview(f.request).ready).toBe(false)
 expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM pod_deliveries').get()!.n)).toBe(0)
 expect(f.starts()).toHaveLength(1)
})
it('refuses an old archive that would erase the new node signing and restores an exact scoped archive under quarantine',async()=>{
 const f=await fixture();await f.shutdown()
 const before=join(f.root,'before'),exact=join(f.root,'exact');backup(f.home,before)
 const edit=openStore(f.home,()=>{})
 let signed:ReturnType<DeliveryService['accept']>
 try{const s=new DeliveryService(edit.db),p=s.preview(f.request);signed=s.accept({...f.request,requestKey:'durable-node-signature',previewDigest:p.previewDigest})}finally{edit.close()}
 expect(()=>restore(f.home,before)).toThrow('target has unrepresented live evidence: pod_deliveries')
 const legacyHome=join(f.root,'legacy22'),legacyArchive=join(f.root,'legacy-archive22'),directory=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 mkdirSync(join(legacyHome,'cluskit'),{recursive:true,mode:0o700});writeFileSync(join(legacyHome,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 const legacyFile=join(legacyHome,'cluskit','ops.db'),legacy=new DatabaseSync(legacyFile)
 try{for(const name of readdirSync(directory).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=22).sort()){
  legacy.exec(readFileSync(new URL(name,directory),'utf8'));legacy.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
 }}finally{legacy.close();chmodSync(legacyFile,0o600)}
 backup(legacyHome,legacyArchive)
 expect(()=>restore(f.home,legacyArchive)).toThrow('scoped delivery requires archive schema 23')
 backup(f.home,exact);expect(restore(f.home,exact)).toMatchObject({quarantined:true,generation:2})
 const restored=openStore(f.home,()=>{});try{expect(new DeliveryService(restored.db).read({targetRef:f.node,scopeKind:'node',taskId:f.taskId})).toMatchObject({deliveryId:signed!.deliveryId,stage:'accepted',serving:'unknown'})}finally{restored.close()}
})
