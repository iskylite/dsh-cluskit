import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,readFileSync,existsSync,rmSync,mkdirSync,writeFileSync,readdirSync,chmodSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openStore,AssistantIdentity} from '../packages/plugin-ops-store/src/index.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {AssetIdentity,Lifecycle} from '../packages/plugin-cluster-ledger/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {NhcService,verifyNhcEvidence} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {Incidents} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {HealthMonitor,type HealthRuleConfig} from '../packages/plugin-cluskit-ops/src/health-monitor.ts'
import {provision} from './fixtures/benchmark-witness.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f()})
const defaults:HealthRuleConfig={category:'nhc',onUnhealthy:'open_incident',intervalMs:30000,freshnessMs:120000,unhealthyCount:2,recoveryCount:2,recoveryWindowMs:30000}
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'health-episodes-')),home=join(root,'home'),install=provision(home),handle=openStore(home,()=>{}),db=handle.db
 const identity=new AssistantIdentity(db);identity.bind('owner');const gw=new Gateway(db,home),reviewer=installFixtureReadReviewer(db,gw)
 const assets=new AssetIdentity(db);let now=Date.now(),sampleAt=now
 assets.recordBatch({batchId:'identity',observations:[{channel:'inband_ssh',address:'192.0.2.78',serial:'HEALTH-0078',sampledAt:now-1000,health:'healthy'}]})
 const node=assets.admitBatch({batchId:'identity',previewDigest:assets.previewBatch('identity').previewDigest,requestKey:'admit'}).items[0]!.objectRef!
 for(const targetState of ['pending_debug','debugging'] as const)new Lifecycle(db).apply({objectRef:node,targetState,reason:'隔离健康采样台账已核对',expectedRevision:Number(db.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision)),expectedGeneration:1,requestKey:randomUUID()})
 const cfg={transport:'stdio' as const,command:install.nhc,args:['mcp'],env:[]},connection=gw.save({name:'Real local NHC protocol fixture',config:cfg,previewDigest:gw.preview(cfg).digest}),tools=(await gw.syncTools(connection)).tools!,digest=tools.find(t=>t.toolName==='nhc')!.digest
 reviewer.review({...connection,toolName:'nhc',digest},'owner')
 const nhc=new NhcService(db,gw,()=>sampleAt);nhc.bindSource({...connection,digest,requestKey:'bind-nhc',expectedGeneration:1})
 const incidents=new Incidents(db,{run:q=>nhc.run(q),verify:verifyNhcEvidence},()=>now),monitor=new HealthMonitor(db,nhc,incidents,()=>now)
 let closed=false;const shutdown=async()=>{if(closed)return;closed=true;await monitor.close();await nhc.close();await gw.close();reviewer.close();handle.close()}
 cleanup.push(async()=>{await shutdown();rmSync(root,{recursive:true,force:true})})
 const rows=(sql:string,...args:any[])=>db.readTx(d=>d.prepare(sql).all(...args)),calls=()=>existsSync(join(install.tasks,'nhc-calls.jsonl'))?readFileSync(join(install.tasks,'nhc-calls.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[]
 const save=(c:Partial<HealthRuleConfig>={})=>{const q={...defaults,...c,targetRef:node,expectedRevision:0,expectedGeneration:1},preview=monitor.preview(q);return monitor.save({...q,requestKey:'save-rule',previewDigest:preview.previewDigest})}
 const enable=(saved:ReturnType<typeof save>)=>monitor.setEnabled({ruleId:saved.ruleId,expectedRevision:saved.revision,expectedGeneration:1,requestKey:'enable-rule',enabled:true,previewDigest:saved.previewDigest})
 const sample=async(ruleId:string,health:'healthy'|'unhealthy'|'unknown',key=randomUUID(),advance=30000)=>{
  now+=advance;sampleAt=now;install.nhcMode({health});const r=monitor.list().rules.find(r=>r.ruleId===ruleId)!
  const q={ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:key},receipt=monitor.sampleNow(q);await monitor.tick();return {q,receipt}
 }
 return {root,home,db,gw,nhc,monitor,incidents,identity,node,rows,calls,save,enable,sample,install,shutdown,now:()=>now,advance:(ms:number)=>{now+=ms;sampleAt=now},sampleClock:(at:number)=>{sampleAt=at}}
}
it('uses actual scoped NHC evidence for threshold, alarm merging, unknown hysteresis, stable recovery and recurrence linked to one investigation',async()=>{
 const h=await fixture(),saved=h.save();expect(saved.enabled).toBe(false);await h.monitor.tick();expect(h.calls()).toEqual([])
 const r=h.enable(saved);await h.sample(r.ruleId,'unhealthy');const firstBadAt=h.now();expect(h.monitor.list().episodes).toEqual([])
 const second=await h.sample(r.ruleId,'unhealthy');let episodes=h.monitor.list().episodes
 expect(episodes).toHaveLength(1);const first=episodes[0]!
 expect(first).toMatchObject({state:'active',incidentId:expect.any(String),taskId:expect.any(String)})
 expect(first.firstSampleAt).toBe(firstBadAt);expect(h.monitor.episode({episodeId:first.episodeId}).signals).toHaveLength(2)
 expect(h.rows('SELECT status,status_reason,task_kind FROM tasks')).toEqual([{status:'waiting_user',status_reason:'input_required',task_kind:'incident'}])
 expect(h.rows('SELECT task_id FROM assistant_task_owners')).toEqual([{task_id:first.taskId}]);expect(h.rows('SELECT * FROM task_runs')).toEqual([])
 const count=h.calls().length;expect(h.monitor.sampleNow(second.q)).toEqual(second.receipt);await h.monitor.tick();expect(h.calls()).toHaveLength(count)
 await h.sample(r.ruleId,'unhealthy');expect(h.monitor.list().episodes).toHaveLength(1)
 await h.sample(r.ruleId,'healthy');await h.sample(r.ruleId,'unknown');expect(h.monitor.list().episodes[0]!.state).toBe('active')
 await h.sample(r.ruleId,'healthy');expect(h.monitor.list().episodes[0]!.state).toBe('active')
 await h.sample(r.ruleId,'healthy');expect(h.monitor.episode({episodeId:first.episodeId}).state).toBe('resolved')
 expect(h.incidents.detail(first.incidentId!).status).toBe('open')
 await h.sample(r.ruleId,'unhealthy');await h.sample(r.ruleId,'unhealthy');episodes=h.monitor.list().episodes
 expect(episodes).toHaveLength(2);expect(episodes.find(e=>e.state==='active')).toMatchObject({previousEpisodeId:first.episodeId,incidentId:first.incidentId,taskId:first.taskId})
 expect(h.rows('SELECT * FROM incidents')).toHaveLength(1);expect(h.rows('SELECT * FROM tasks')).toHaveLength(1)
 expect(h.rows('SELECT * FROM ops_operations')).toEqual([])
 expect(h.rows('SELECT lifecycle_state FROM ops_assets WHERE object_ref=?',h.node)[0]!.lifecycle_state).toBe('debugging')
 expect(h.rows('SELECT evidence_id,health FROM health_occurrences WHERE processed_at IS NOT NULL').every(o=>typeof o.evidence_id==='string')).toBe(true)
})
it('keeps observe mode and UI role inert until the owner enables a rule and the unique consumer advances the request',async()=>{
 const h=await fixture(),saved=h.save({onUnhealthy:'observe',unhealthyCount:1})
 expect(()=>h.monitor.sampleNow({ruleId:saved.ruleId,expectedRevision:saved.revision,expectedGeneration:1,requestKey:'disabled'})).toThrow('health_rule_changed')
 const r=h.enable(saved),ui=new HealthMonitor({readTx:h.db.readTx.bind(h.db),writeTx:h.db.writeTx.bind(h.db),controlPlane:{role:'ui'} as any},h.nhc,h.incidents,()=>h.now())
 h.install.nhcMode({health:'unhealthy'});ui.sampleNow({ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:'ui-command'})
 await ui.tick();expect(h.calls()).toEqual([]);await h.monitor.tick()
 expect(h.monitor.list().episodes).toHaveLength(1);expect(h.monitor.list().episodes[0]).toMatchObject({incidentId:null,taskId:null})
 expect(h.rows('SELECT * FROM tasks')).toEqual([]);await ui.close()
})
it('runs the rule revision guard after asynchronous NHC preparation and before the real raw send',async()=>{
 const h=await fixture(),r=h.enable(h.save()),original=h.gw.callNhc.bind(h.gw)
 let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(done=>{release=done}),ready=new Promise<void>(done=>{entered=done})
 h.gw.callNhc=async(check,fence,signal)=>{entered();await gate;return original(check,fence,signal)}
 h.monitor.sampleNow({ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:'inflight'})
 const flight=h.monitor.tick();await ready
 h.monitor.setEnabled({ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:'withdraw',enabled:false})
 release();await flight;expect(h.calls()).toEqual([]);expect(h.monitor.list().episodes).toEqual([])
 expect(h.rows('SELECT health,reason FROM health_occurrences')).toEqual([{health:'unknown',reason:'health_rule_changed'}])
 const before=h.rows('SELECT * FROM nhc_checks');await h.monitor.tick();expect(h.rows('SELECT * FROM nhc_checks')).toEqual(before)
})
it('audits a real late NHC sample without regressing the current episode and keeps the rule through logical display rebind',async()=>{
 const h=await fixture(),r=h.enable(h.save({unhealthyCount:1}));await h.sample(r.ruleId,'unhealthy');const current=h.monitor.list().episodes[0]!,last=current.lastSampleAt
 h.identity.rebind({sessionId:'owner',targetSessionId:'new-display',expectedRevision:1,requestKey:'move',cutoff:0})
 h.advance(30000);h.sampleClock(last-1);h.install.nhcMode({health:'healthy'});h.monitor.sampleNow({ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:'late'})
 await h.monitor.tick();expect(h.monitor.episode({episodeId:current.episodeId})).toMatchObject({state:'active',lastSampleAt:last})
 expect(h.rows("SELECT reason FROM health_occurrences WHERE source_key='manual:late'")).toEqual([{reason:'health_sample_out_of_order'}])
 expect(()=>h.monitor.preview({...defaults,targetRef:h.node,expectedRevision:0,expectedGeneration:1,health:'healthy'} as any)).toThrow('invalid_health_request')
})
it('does not let an old archive erase an active episode; exact restore retains its evidence and disables future sampling',async()=>{
 const h=await fixture(),r=h.enable(h.save({unhealthyCount:1}));await h.sample(r.ruleId,'unhealthy');const e=h.monitor.list().episodes[0]!
 await h.shutdown()
 const legacyHome=join(h.root,'legacy23'),archive=join(h.root,'old23'),directory=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 mkdirSync(join(legacyHome,'cluskit'),{recursive:true,mode:0o700});writeFileSync(join(legacyHome,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 const oldFile=join(legacyHome,'cluskit','ops.db'),raw=new DatabaseSync(oldFile)
 try{for(const name of readdirSync(directory).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=23).sort()){raw.exec(readFileSync(new URL(name,directory),'utf8'));raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)}}finally{raw.close();chmodSync(oldFile,0o600)}
 backup(legacyHome,archive);expect(()=>restore(h.home,archive)).toThrow('health requires archive schema 24')
 const exact=join(h.root,'exact');backup(h.home,exact);expect(restore(h.home,exact)).toMatchObject({generation:2,quarantined:true})
 const restored=openStore(h.home,()=>{});try{
  expect(restored.db.readTx(d=>d.prepare('SELECT state,incident_id,task_id FROM health_episodes WHERE episode_id=?').get(e.episodeId))).toEqual({state:'active',incident_id:e.incidentId,task_id:e.taskId})
  expect(restored.db.readTx(d=>d.prepare('SELECT enabled FROM health_rules').all())).toEqual([{enabled:0}])
 }finally{restored.close()}
})
it('reconciles a persisted submitted occurrence only by its original key and never resubmits an unconfirmed read',async()=>{
 const h=await fixture(),r=h.enable(h.save()),sample=h.monitor.sampleNow({ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:1,requestKey:'crash-gap'})
 // Explicit crash-gap fixture: the owner's real occurrence was claimed, but
 // the process ended before it could prove any complete original NHC result.
 h.db.writeTx(d=>d.prepare("UPDATE health_occurrences SET state='submitted' WHERE occurrence_id=?").run(sample.occurrenceId))
 await h.monitor.tick();h.advance(1000);await h.monitor.tick()
 expect(h.calls()).toEqual([]);expect(h.rows('SELECT * FROM nhc_checks')).toEqual([])
 expect(h.rows('SELECT state,processed_at,reason FROM health_occurrences')).toEqual([{state:'unknown',processed_at:null,reason:'original_nhc_unconfirmed'}])
 expect(h.monitor.list().episodes).toEqual([])
})
it('requires the current rule threshold before attaching a repair proposal to an open investigation',async()=>{
 const h=await fixture(),r=h.enable(h.save({unhealthyCount:1}))
 await h.sample(r.ruleId,'unhealthy')
 const e=h.monitor.list().episodes[0]!,incidentId=e.incidentId!
 const q={...defaults,expectedGeneration:1,ruleId:r.ruleId,targetRef:h.node,expectedRevision:r.revision,unhealthyCount:2}
 expect(()=>h.monitor.preview({...q,onUnhealthy:'auto_repair'} as any)).toThrow('invalid_health_rule')
 const saved=h.monitor.save({...q,previewDigest:h.monitor.preview(q).previewDigest,requestKey:'save-stricter'})
 const next=h.monitor.setEnabled({ruleId:r.ruleId,expectedRevision:saved.revision,expectedGeneration:1,requestKey:'enable-stricter',enabled:true,previewDigest:saved.previewDigest})
 await h.sample(r.ruleId,'unhealthy')
 const observation=String(h.rows('SELECT observation_id FROM discovery_observations WHERE object_ref=?',h.node)[0]!.observation_id)
 h.db.writeTx(d=>d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES('secondary',?,'manual',?,?,'{}')").run(h.node,h.now(),h.now()))
 const common={incidentId,expectedGeneration:1}
 const observed=h.incidents.advance({...common,expectedRevision:1,requestKey:'observed',stepNo:2,note:'异常待复核',observationIds:[observation]})
 const hypothesis={...common,summary:'待排查',supportingObservationIds:[observation],counterObservationIds:['secondary']}
 const early=h.incidents.addHypothesis({...hypothesis,expectedRevision:observed.revision,requestKey:'early'},'model')
 const first=early.hypotheses[0]!
 expect(first.repairProposal).toBeUndefined()
 expect(()=>h.incidents.advance({...common,requestKey:'maintain',expectedRevision:early.revision,stepNo:3,note:'维护',confirmedHypothesisId:first.hypothesisId})).toThrow('incident_repair_proposal_changed')
 await h.sample(r.ruleId,'unhealthy')
 const ready=h.incidents.addHypothesis({...hypothesis,expectedRevision:early.revision,requestKey:'ready'},'model')
 expect(ready.hypotheses.find(x=>x.hypothesisId===first.hypothesisId)?.repairProposal).toBeUndefined()
 expect(ready.hypotheses.find(x=>x.hypothesisId!==first.hypothesisId)?.repairProposal).toMatchObject({episodeId:e.episodeId,ruleRevision:next.revision,authorized:false,executable:false})
 expect(h.rows('SELECT * FROM incidents')).toHaveLength(1)
 expect(h.rows('SELECT * FROM ops_operations')).toEqual([])
})
