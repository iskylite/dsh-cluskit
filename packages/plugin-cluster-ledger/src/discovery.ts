import {createHash,randomUUID} from 'node:crypto'
import {createCronScheduleRecord,resolveCronOccurrence,ScheduleId} from '@deepseek-ai/dsh-schedule'
import {discoveryArgs,type DiscoveryAuthority,type DiscoveryBinding,type DiscoveryKind,type DiscoveryScope,type Gateway} from '@clusclaw/plugin-ops-mcp'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import type {AssetIdentity} from './identity.ts'
import {discoveryReceipt,record,remoteDiscoveryId,taskState,terminalState} from './discovery-receipt.ts'

type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
type Provider=Pick<Gateway,'discoveryCatalog'|'discoveryCatalogAvailable'|'dispatchDiscoveryLease'|'observeDiscoveryLease'>
type Policy='skip'|'catch_up_once'
type Reason='recovery_quarantine'|'misfire'|'original_scan_pending'|'source_unavailable'
export interface DiscoveryPlanInput{
 planId?:string;name:string;sourceKind:DiscoveryKind;connectionId:string;scope:DiscoveryScope;
 cronExpr:string;timezone:string;misfirePolicy:Policy;revision?:number;enabled?:boolean;review:DiscoveryBinding
}
export interface ScanNowInput{planId:string;requestKey:string;revision?:number}
const tickMillis=5_000,leaseMillis=30_000
const fail=(code:string):never=>{throw new Error(code)}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=8_640_000_000_000_000
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,249}$/.test(v)
const grant=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const current=(d:Tx)=>d.prepare('SELECT recovery_quarantine,recovery_generation FROM runtime_state WHERE singleton=1').get()!
const planSql='SELECT * FROM discovery_plans WHERE id=?'
const leaseSql='SELECT * FROM discovery_scan_leases WHERE lease_id=?'
const activeSql='SELECT 1 FROM discovery_scan_leases WHERE plan_id=? AND settled_at IS NULL LIMIT 1'
const cron=(id:string,cronExpr:string,timezone:string,now:number)=>createCronScheduleRecord(ScheduleId(id),'Read-only discovery',{expression:cronExpr,time_zone:timezone},now,'Cluskit discovery')
function planBinding(p:Row):DiscoveryAuthority&{kind:DiscoveryKind;scope:DiscoveryScope}{
 const {scope,review}=JSON.parse(String(p.scope_json)) as {scope:DiscoveryScope;review:DiscoveryBinding}
 return {...review,connectionId:String(p.connection_id),kind:String(p.source_kind) as DiscoveryKind,scope}
}
export class DiscoveryService {
 private replay=new Map<string,Promise<void>>()
 private stopping=new AbortController()
 private timer:ReturnType<typeof setTimeout>|undefined
 private report:(error:unknown)=>void=()=>console.warn('discovery_background_persistence_failure')
 private timerActive=false
 constructor(private store:Store,private provider:Provider,private identity:Pick<AssetIdentity,'ingestIn'>,private time:()=>number=Date.now){}
 savePlan(input:DiscoveryPlanInput){
   const {planId:id=randomUUID(),name,connectionId,sourceKind,scope,cronExpr,timezone,misfirePolicy,revision,enabled=true,review}=input
   if(!validId(id)||!validId(connectionId)||typeof name!=='string'||!name.trim()||name.length>120||typeof cronExpr!=='string'||cronExpr.length>160||typeof timezone!=='string'||timezone.length>80||
      !['skip','catch_up_once'].includes(misfirePolicy)||typeof enabled!=='boolean'||!record(review)||Object.keys(review).length!==4||!finite(review.revision)||review.revision<1||!grant(review.discoverDigest)||!grant(review.statusDigest)||!grant(review.streamDigest))fail('invalid_discovery_plan')
   discoveryArgs(sourceKind,scope)
   this.provider.discoveryCatalog({connectionId,...review})
   const now=this.time(),rule=cron(id,cronExpr,timezone,now)
   const next=Date.parse(rule.scheduledAt),snapshot=JSON.stringify({scope,review})
   return this.store.writeTx(d=>{
     if(current(d).recovery_quarantine!==0)fail('quarantine_active')
     const p=d.prepare(planSql).get(id)
     if(input.planId!==undefined&&(!p||p.revision!==revision))fail('revision_conflict')
     if(!p){
       d.prepare('INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at,cursor_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,next)
       return {planId:id,revision:1,nextScheduledAt:next}
     }
     const cursor=p.cron_expr===rule.expression&&p.timezone===rule.timeZone&&p.enabled===1&&p.cursor_at_utc!==null?Number(p.cursor_at_utc):next
     d.prepare('UPDATE discovery_plans SET name=?,source_kind=?,connection_id=?,scope_json=?,cron_expr=?,timezone=?,misfire_policy=?,enabled=?,updated_at=?,cursor_at_utc=?,revision=revision+1 WHERE id=? AND revision=?').run(name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,cursor,id,revision!)
     return {planId:id,revision:Number(revision)+1,nextScheduledAt:cursor}
   })
 }
 listPlans(){
   return this.store.readTx(d=>d.prepare('SELECT * FROM discovery_plans ORDER BY name,id').all()).map(p=>{
     const binding=planBinding(p)
     return {planId:String(p.id),name:String(p.name),connectionId:binding.connectionId,sourceKind:binding.kind,scope:binding.scope,revision:Number(p.revision),
       review:{revision:binding.revision,discoverDigest:binding.discoverDigest,statusDigest:binding.statusDigest,streamDigest:binding.streamDigest},
       cronExpr:String(p.cron_expr),timezone:String(p.timezone),misfirePolicy:p.misfire_policy,enabled:p.enabled===1,nextScheduledAt:p.cursor_at_utc}
   })
 }
 scanNow(input:ScanNowInput){
   if(!validId(input.planId)||!validId(input.requestKey)||input.requestKey.startsWith('schedule:'))fail('invalid_discovery_request')
   const now=this.time()
   const p=this.store.readTx(d=>d.prepare(planSql).get(input.planId))??fail('unknown_discovery_plan')
   const pre=this.store.readTx(d=>d.prepare('SELECT * FROM discovery_scan_leases WHERE request_key=?').get(input.requestKey))
   if(pre){if(pre.plan_id!==p.id)fail('discovery_request_key_conflict');return this.project(pre)}
   if(input.revision!==undefined&&input.revision!==p.revision)fail('revision_conflict')
   if(this.store.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')
   this.provider.discoveryCatalog(planBinding(p))
   const lease=this.store.writeTx(d=>{
     if(current(d).recovery_quarantine!==0)fail('quarantine_active')
     if(d.prepare(activeSql).get(input.planId))fail('pending_original_scan')
     let when=now
     while(d.prepare('SELECT 1 FROM discovery_occurrences WHERE plan_id=? AND scheduled_at_utc=?').get(input.planId,when))when++
     return this.claim(d,p,when,input.requestKey,now)
   })
   this.run(String(lease.lease_id),()=>this.dispatch(lease))
   return this.project(lease)
 }
 private claim(d:Tx,p:Row,when:number,key:string,now:number){
   const id=randomUUID(),binding=planBinding(p),gen=current(d).recovery_generation!
   d.prepare('INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json) VALUES(?,?,?,?,1,?,?,?,?,?)').run(id,p.id!,key,gen,now+leaseMillis,binding.connectionId,binding.revision,when,JSON.stringify({...binding,planRevision:Number(p.revision)}))
   d.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id) VALUES(?,?,'queued','pending_original_scan',?,?)").run(p.id!,when,now,id)
   return d.prepare(leaseSql).get(id)!
 }
 private run(id:string,fn:()=>Promise<void>){
   if(this.stopping.signal.aborted||this.replay.has(id))return
   const waiter=Promise.resolve().then(fn).finally(()=>this.replay.delete(id))
   this.replay.set(id,waiter)
   // Do not log raw exceptions (may include endpoints/arguments). The durable lease
   // stays unresolved; report genuine local failures instead of swallowing them.
   void waiter.catch(()=>this.report(new Error('discovery_background_persistence_failure')))
 }
 private async dispatch(lease:Row){
   const id=String(lease.lease_id),version=Number(lease.version),signal=this.stopping.signal
   if(signal.aborted)return
   this.store.writeTx(d=>d.prepare("UPDATE discovery_occurrences SET status='running' WHERE lease_id=? AND status='queued'").run(id))
   try{
     const result=await this.provider.dispatchDiscoveryLease(id,version,signal)
     const remote=remoteDiscoveryId(result.task_id)
     if(!remote)fail('incomplete_discovery_acceptance')
     this.store.writeTx(d=>d.prepare('UPDATE discovery_scan_leases SET remote_scan_id=? WHERE lease_id=? AND version=? AND settled_at IS NULL AND remote_scan_id IS NULL').run(remote!,id,version))
     await this.observe(id,version)
   }catch(error){
     // A local CAS refusal before the dispatch claim is positive evidence the scan
     // never crossed the boundary. A timeout or lost peer reply is NOT such evidence.
     if(error instanceof Error&&error.message==='discovery_claim_not_current'){
       const closed=this.store.writeTx(d=>{
         const at=this.time()
         const update=d.prepare('UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0,coverage=NULL WHERE lease_id=? AND version=? AND submitted_at IS NULL AND settled_at IS NULL').run(at,id,version)
         if(update.changes)d.prepare("UPDATE discovery_occurrences SET status='skipped',reason='review_superseded',finished_at=? WHERE lease_id=?").run(at,id)
         return !!update.changes
       })
       if(closed)return
     }
     this.unknown(id,version)
   }
 }
 private unknown(id:string,version:number){
   const now=this.time()
   this.store.writeTx(d=>{
     const touched=d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=1,coverage=NULL,lease_expires_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL').run(now+leaseMillis,id,version)
     if(touched.changes)d.prepare("UPDATE discovery_occurrences SET reason='pending_original_scan',status='running' WHERE lease_id=? AND status IN ('running','queued')").run(id)
   })
 }
 private async observe(id:string,version:number){
   const signal=this.stopping.signal;if(signal.aborted)return
   const l=this.store.readTx(d=>d.prepare(leaseSql).get(id));if(!l||l.version!==version||l.settled_at!==null)return
   try{
     const status=await this.provider.observeDiscoveryLease(id,version,undefined,signal)
     const state=taskState(status.state),job=remoteDiscoveryId(status.task_id)
     if(status.found!==true||!job||(l.remote_scan_id!==null&&l.remote_scan_id!==job))return this.unknown(id,version)
     if(l.remote_scan_id===null)this.store.writeTx(d=>d.prepare('UPDATE discovery_scan_leases SET remote_scan_id=? WHERE lease_id=? AND version=? AND settled_at IS NULL AND remote_scan_id IS NULL').run(job,id,version))
     if(!terminalState(state)){
       if(['ACTIVE','RUNNING','RRUNNING','PENDING','QUEUED'].includes(state)){
         this.store.writeTx(d=>{
           const touched=d.prepare("UPDATE discovery_scan_leases SET outcome_unknown=0,lease_expires_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL").run(this.time()+tickMillis,id,version)
           if(touched.changes)d.prepare("UPDATE discovery_occurrences SET reason=NULL,status='running' WHERE lease_id=?").run(id)
         })
         return
       }
       return this.unknown(id,version)
     }
     if(!Array.isArray(status.results))fail('incomplete_discovery_receipt')
     const events=[...(status.results as unknown[])]
     if(status.results_complete!==true){
       let next=status.results_next_seq
       for(let i=0;;i++){
         if(i>=32||!finite(next)||next<1)fail('invalid_discovery_cursor')
         const page=await this.provider.observeDiscoveryLease(id,version,next as number,signal)
         if(page.task_id!==job||taskState(page.state)!==state||!Array.isArray(page.events)||events.length+page.events.length>8000)fail('invalid_discovery_event_page')
         events.push(...page.events as unknown[])
         if(page.terminal===true)break
         const cursor=page.next_seq
         if(!finite(cursor)||cursor<=Number(next))fail('invalid_discovery_cursor')
         next=cursor
       }
     }
     const receipt=discoveryReceipt(events,state,String(l.provider_id),id),now=this.time()
     this.store.writeTx(d=>{
       const snapshot=d.prepare(leaseSql).get(id)
       if(!snapshot||snapshot.version!==version||snapshot.remote_scan_id!==job||snapshot.settled_at!==null)fail('stale_discovery_lease')
       const runtime=current(d)
       const registered=this.identity.ingestIn(d,{batchId:id,observations:receipt.observations,receivedAt:now,allowEnrichment:runtime.recovery_quarantine===0&&runtime.recovery_generation===l.generation})
       d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=0,coverage=?,settled_at=? WHERE lease_id=? AND version=?').run(receipt.coverage===null?null:receipt.coverage*100,now,id,version)
       d.prepare('UPDATE discovery_occurrences SET status=?,reason=?,observation_count=?,finished_at=? WHERE lease_id=?').run(receipt.success?'completed':'failed',receipt.reason,registered.observationCount,now,id)
     })
   }catch{this.unknown(id,version)}
 }
 /** Eligible after an original worker's 30-second lease; take over for read-only lookup, not dispatch. */
 reconcilePending(now=this.time()){
   if(this.stopping.signal.aborted)return
   const eligible=this.store.readTx(d=>d.prepare('SELECT * FROM discovery_scan_leases WHERE settled_at IS NULL AND lease_expires_at<=? AND provider_id IS NOT NULL ORDER BY lease_expires_at LIMIT 50').all(now))
   for(const l of eligible){
     const id=String(l.lease_id);if(this.replay.has(id))continue
     const v=this.store.writeTx(d=>{
       const r=d.prepare('UPDATE discovery_scan_leases SET lease_expires_at=?,version=version+1,generation=? WHERE lease_id=? AND version=? AND settled_at IS NULL AND lease_expires_at<=?').run(now+leaseMillis,current(d).recovery_generation!,id,l.version!,now)
       return r.changes?Number(l.version)+1:undefined
     })
     if(v!==undefined)this.run(id,()=>this.observe(id,v))
   }
 }
 tick(now=this.time()){
   if(!finite(now)||this.stopping.signal.aborted)return
   this.reconcilePending(now)
   const list=this.store.readTx(d=>d.prepare('SELECT * FROM discovery_plans WHERE enabled=1 AND cursor_at_utc IS NOT NULL AND cursor_at_utc<=? ORDER BY cursor_at_utc,id LIMIT 100').all(now))
   for(const p of list){
     const id=String(p.id),first=Number(p.cursor_at_utc),rule=cron(id,String(p.cron_expr),String(p.timezone),first-60_000)
     const resolved=resolveCronOccurrence({...rule,scheduledAt:new Date(first).toISOString()},now)
     const last=Date.parse(resolved.occurrenceAt)
     let source=true;try{this.provider.discoveryCatalog(planBinding(p))}catch{source=false}
     const dispatched=this.store.writeTx(d=>{
       const latest=d.prepare(planSql).get(id);if(!latest||latest.cursor_at_utc!==first||latest.revision!==p.revision||latest.enabled!==1)return undefined
       let outcome:Row|undefined,at=first, iterations=0
       while(at<=last&&iterations++<200){
         if(!d.prepare('SELECT 1 FROM discovery_occurrences WHERE plan_id=? AND scheduled_at_utc=?').get(id,at)){
           const reason:Reason|null=current(d).recovery_quarantine===1?'recovery_quarantine':
             at<last||p.misfire_policy==='skip'&&now-at>tickMillis*2?'misfire':
             d.prepare(activeSql).get(id)?'original_scan_pending':!source?'source_unavailable':null
           if(reason)d.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,finished_at) VALUES(?,?,'skipped',?,?)").run(id,at,reason,now)
           else outcome=this.claim(d,p,at,'schedule:'+hash(id+':'+at),now)
         }
         if(at===last){at=resolved.nextScheduledAt===undefined?Number.MAX_SAFE_INTEGER:Date.parse(resolved.nextScheduledAt);break}
         at=Date.parse(cron(id,String(p.cron_expr),String(p.timezone),at).scheduledAt)
       }
       d.prepare('UPDATE discovery_plans SET cursor_at_utc=? WHERE id=? AND revision=?').run(at===Number.MAX_SAFE_INTEGER?null:at,id,p.revision!)
       return outcome
     })
     if(dispatched)this.run(String(dispatched.lease_id),()=>this.dispatch(dispatched))
   }
 }
 start(report:(error:unknown)=>void=this.report){
   if(this.timerActive||this.stopping.signal.aborted)return
   this.report=report
   this.timerActive=true
   const wake=()=>{
     if(this.stopping.signal.aborted)return
     try{this.tick()}catch(e){report(e)}
     this.timer=setTimeout(wake,tickMillis);this.timer.unref()
   }
   wake()
 }
 async drain(){await Promise.allSettled([...this.replay.values()])}
 async close(){
   this.stopping.abort();clearTimeout(this.timer);await this.drain()
 }
 private project(l:Row){
   return {leaseId:String(l.lease_id),planId:String(l.plan_id),requestKey:String(l.request_key),remoteScanId:l.remote_scan_id,scheduledAt:Number(l.scheduled_at_utc),
     outcomeUnknown:l.outcome_unknown===1,coverage:l.coverage,settledAt:l.settled_at,state:l.settled_at!==null?'settled':l.outcome_unknown===1?'pending_original_scan':'running'}
 }
 setupStatus(planId?:string){
   const p=this.store.readTx(d=>typeof planId==='string'?d.prepare(planSql).get(planId):d.prepare('SELECT * FROM discovery_plans WHERE enabled=1 ORDER BY updated_at DESC,id LIMIT 1').get())
   const state=(status:string,reason:string|null=null)=>({status,reason,planId:p?String(p.id):null,observationCount:0,outcomeUnknown:false,coverage:null as Row[string]})
   if(!p)return this.provider.discoveryCatalogAvailable()?state('no_active_plan'):state('source_unavailable')
   const snap=this.store.readTx(d=>d.prepare('SELECT o.*,l.outcome_unknown,l.coverage FROM discovery_occurrences o LEFT JOIN discovery_scan_leases l ON l.lease_id=o.lease_id WHERE o.plan_id=? ORDER BY o.scheduled_at_utc DESC LIMIT 1').get(p.id!))
   if(!snap||snap.status!=='skipped'){
     try{this.provider.discoveryCatalog(planBinding(p))}catch{if(!snap||!snap.outcome_unknown)return state('source_unavailable')}
   }
   if(p.enabled!==1&&(!snap||snap.status!=='skipped'))return state('no_active_plan')
   const projection=!snap||snap.status==='queued'||snap.status==='running'?'waiting_for_result':snap.status==='failed'?'run_failed':snap.status==='skipped'?'run_skipped':snap.observation_count?'observations_available':'no_observations'
   return {...state(projection,typeof snap?.reason==='string'?snap.reason:null),observationCount:Number(snap?.observation_count??0),outcomeUnknown:snap?.outcome_unknown===1,coverage:snap?.coverage??null}
 }
}
