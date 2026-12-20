import {createHash,randomUUID} from 'node:crypto'
import type {SQLOutputValue} from 'node:sqlite'
import {currentAssistantIn,TaskControl,type OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import {checkGeneration,type NhcResult,type NhcService} from './nhc.ts'
import {aggregateFaultDomainIn,type Incidents} from './incidents.ts'
type Store=Pick<OpsStore,'readTx'|'writeTx'|'controlPlane'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Row=Record<string,SQLOutputValue>
export interface HealthRuleConfig{category:'nhc';onUnhealthy:'observe'|'open_incident';intervalMs:number;freshnessMs:number;unhealthyCount:number;recoveryCount:number;recoveryWindowMs:number}
export interface HealthRuleInput extends HealthRuleConfig{ruleId?:string;targetRef:string;expectedRevision:number;expectedGeneration:number}
export interface HealthSourcePin{connectionId:string;revision:number;connectionRevision:number;toolDigest:string;toolName:string}
export interface HealthRulePreview{previewDigest:string;targetRef:string;physicalKey:string;sourcePin:HealthSourcePin;config:HealthRuleConfig}
export interface HealthRuleView extends HealthRuleConfig{ruleId:string;targetRef:string;targetName:string;physicalKey:string;sourcePin:HealthSourcePin;revision:number;generation:number;enabled:boolean;nextDueAt:number|null;previewDigest:string}
export interface HealthSampleReceipt{occurrenceId:string;sourceKey:string;state:string}
export interface HealthSignalView{occurrenceId:string;sourceKey:string;state:string;evidenceId:string|null;sampledAt:number|null;health:string|null;reason:string|null}
export interface HealthEpisodeView{episodeId:string;targetRef:string;targetName:string;physicalKey:string;category:'nhc';state:'active'|'resolved';firstSampleAt:number;lastSampleAt:number;resolvedAt:number|null;previousEpisodeId:string|null;incidentId:string|null;taskId:string|null;signals:HealthSignalView[]}
export type HealthSensingLevel='off'|'observe'|'auto_readonly'
export type HealthSensingSource={get():{level?:unknown;updatedAt?:unknown}}|(()=>unknown)|HealthSensingLevel
function validSensingLevel(value:unknown):value is HealthSensingLevel{return value==='off'||value==='observe'||value==='auto_readonly'}
/** Resolve the V2 external-sensing policy for NHC consumption. Unconfigured
 * installations keep the historic open-incident behavior; an explicit policy
 * is honored from the injected service or the persistent assistant settings. */
function sensingLevelIn(d:Tx,injected?:HealthSensingSource):HealthSensingLevel|'legacy'{
 let service:HealthSensingLevel|undefined,updatedAt=0
 if(typeof injected==='string'){if(validSensingLevel(injected)){service=injected;updatedAt=1}}
 else if(typeof injected==='function'){const v=injected();if(validSensingLevel(v)){service=v;updatedAt=1}}
 else if(injected&&typeof injected==='object'&&typeof (injected as {get?:unknown}).get==='function'){
  const p=(injected as {get():{level?:unknown;updatedAt?:unknown}}).get()
  if(p&&validSensingLevel(p.level)){service=p.level;updatedAt=typeof p.updatedAt==='number'?p.updatedAt:0}
 }
 if(service&&updatedAt>0)return service
 try{
  const raw=d.prepare("SELECT value FROM assistant_settings WHERE key='sensing'").get()?.value
  if(typeof raw==='string'){
   const parsed=JSON.parse(raw) as {level?:unknown;updatedAt?:unknown}
   if(validSensingLevel(parsed.level))return parsed.level
  }
 }catch{/* older archives without settings keep the legacy path */}
 return service??'legacy'
}
/** B4/B6: bmc_resetting only fences out-of-band BMC work and never blocks the
 * in-band SSH read-only NHC sample. Whole-machine reboot or exclusive benchmark
 * holds and maintenance lifecycle silently defer the scheduled sample. */
function holdKindMeaning(holderKind:unknown,holderRef:unknown):string{
 const k=String(holderKind??''),text=(k+' '+String(holderRef??'')).toLowerCase()
 // Existing physical_holds holder_kind CHECK only permits benchmark/maintenance/
 // group_debug, so fine-grained restart windows may be encoded in holder_ref.
 if(/bmc[_\- ]?resetting|bmc[_\- ]?reset/.test(text))return 'bmc_resetting'
 if(/host[_\- ]?rebooting|host[_\- ]?reboot/.test(text))return 'host_rebooting'
 if(k==='benchmark'||/benchmark/.test(text))return 'benchmark'
 if(k==='maintenance')return 'maintenance_hold'
 return k||'active_hold'
}
function samplingDeferredIn(d:Tx,targetRef:string,physicalKey:string):string|null{
 if(d.prepare(`WITH RECURSIVE scope(ref) AS (SELECT ? UNION SELECT r.parent_ref FROM asset_topology_relations r
  JOIN scope s ON r.child_ref=s.ref WHERE r.relation_category='membership')
  SELECT 1 FROM scope s JOIN ops_assets a ON a.object_ref=s.ref WHERE a.lifecycle_state='maintenance' LIMIT 1`).get(targetRef))return 'maintenance'
 const holds=d.prepare(`SELECT h.holder_kind,h.holder_ref FROM physical_holds h WHERE h.released_at IS NULL
  AND (h.object_ref=? OR h.physical_key=? OR EXISTS(SELECT 1 FROM ops_hold_members m WHERE m.hold_id=h.hold_id
   AND (m.object_ref=? OR m.physical_key=?))) ORDER BY h.acquired_at,h.hold_id`).all(targetRef,physicalKey,targetRef,physicalKey)
 for(const hold of holds){
  const meaning=holdKindMeaning(hold.holder_kind,hold.holder_ref)
  if(meaning==='bmc_resetting')continue
  return meaning==='benchmark'?'active_benchmark_hold':meaning
 }
 return null
}
const fail=(code:string):never=>{throw Error(code)},hash=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_.:@/+\-]{1,250}$/u.test(v)
const integer=(v:unknown,min:number,max=Number.MAX_SAFE_INTEGER)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max
const config=(q:HealthRuleConfig):HealthRuleConfig=>({category:'nhc',onUnhealthy:q.onUnhealthy,intervalMs:q.intervalMs,freshnessMs:q.freshnessMs,unhealthyCount:q.unhealthyCount,recoveryCount:q.recoveryCount,recoveryWindowMs:q.recoveryWindowMs})
const inputFields=['ruleId','targetRef','category','onUnhealthy','intervalMs','freshnessMs','unhealthyCount','recoveryCount','recoveryWindowMs','expectedRevision','expectedGeneration']
function fields(q:unknown,allowed:readonly string[]):asserts q is Record<string,unknown>{if(!q||typeof q!=='object'||Array.isArray(q)||![Object.prototype,null].includes(Object.getPrototypeOf(q))||Object.keys(q).some(k=>!allowed.includes(k)))fail('invalid_health_request')}
function input(q:HealthRuleInput,extra:readonly string[]=[]){
 fields(q,[...inputFields,...extra]);if(!id(q.targetRef)||q.ruleId!==undefined&&!id(q.ruleId)||!integer(q.expectedRevision,0)||!integer(q.expectedGeneration,1)||
  q.category!=='nhc'||!['observe','open_incident'].includes(q.onUnhealthy)||!integer(q.intervalMs,30000,300000)||!integer(q.freshnessMs,q.intervalMs,300000)||
  !integer(q.unhealthyCount,1,10)||!integer(q.recoveryCount,1,10)||!integer(q.recoveryWindowMs,0,86400000))fail('invalid_health_rule')
}
function owner(d:Tx){return currentAssistantIn(d)??fail('health_owner_required')}
function rule(d:Tx,ruleId:string){const r=d.prepare('SELECT * FROM health_rules WHERE rule_id=?').get(ruleId)??fail('health_rule_not_found');if(r.assistant_id!==owner(d).assistantId)fail('health_rule_scope_denied');return r}
function target(d:Tx,ref:string){const a=d.prepare('SELECT kind,physical_key,lifecycle_state,display_name FROM ops_assets WHERE object_ref=?').get(ref)
 if(!a||!['node','pod','switch'].includes(String(a.kind))||(a.kind==='node'&&(typeof a.physical_key!=='string'||!a.physical_key))||['pending_admission','pending_review','pending_identity','retired'].includes(String(a.lifecycle_state)))fail('health_target_not_eligible')
 if(d.prepare("SELECT 1 FROM config_update_gates WHERE object_ref=? AND state IN ('awaiting_reboot','verifying')").get(ref))fail('config_reboot_verification_pending')
 return a!}
function pinIn(d:Tx):HealthSourcePin|null{
 const s=d.prepare(`SELECT b.* FROM nhc_source_binding b JOIN mcp_connections c ON c.id=b.connection_id AND c.revision=b.connection_revision
 JOIN mcp_connection_tools t ON t.connection_id=c.id AND t.tool_name=b.tool_name AND t.definition_digest=b.tool_digest
 WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1`).get()
 return s?{connectionId:String(s.connection_id),revision:Number(s.revision),connectionRevision:Number(s.connection_revision),toolDigest:String(s.tool_digest),toolName:String(s.tool_name)}:null
}
function previewIn(d:Tx,q:HealthRuleInput,pin:HealthSourcePin):HealthRulePreview{
 checkGeneration(d,q.expectedGeneration);owner(d);const a=target(d,q.targetRef),r=q.ruleId?rule(d,q.ruleId):undefined
 if(r&&(r.target_ref!==q.targetRef||r.category!==q.category))fail('immutable_health_rule_identity')
 if(Number(r?.revision??0)!==q.expectedRevision)fail('stale_health_rule_revision')
 if(hash(pinIn(d))!==hash(pin))fail('health_source_changed')
 const body={targetRef:q.targetRef,physicalKey:String(a.physical_key),sourcePin:pin,config:config(q)}
 return {...body,previewDigest:hash({body,ruleId:q.ruleId??null,revision:q.expectedRevision,generation:q.expectedGeneration,assistant:owner(d).assistantId})}
}
function view(d:Tx,r:Row):HealthRuleView{
 const c=JSON.parse(String(r.config_json)) as HealthRuleConfig,p=JSON.parse(String(r.source_pin_json)) as HealthSourcePin,
  q={...c,ruleId:String(r.rule_id),targetRef:String(r.target_ref),expectedRevision:Number(r.revision),expectedGeneration:Number(r.generation)}
 // A stale binding remains visible and disableable; its saved digest does not
 // silently become a fresh approval of the current source or physical target.
 const body={targetRef:q.targetRef,physicalKey:String(r.physical_key),sourcePin:p,config:c}
 return {...c,ruleId:q.ruleId,targetRef:q.targetRef,targetName:String(d.prepare('SELECT display_name FROM ops_assets WHERE object_ref=?').get(q.targetRef)?.display_name??q.targetRef),physicalKey:String(r.physical_key),sourcePin:p,revision:q.expectedRevision,generation:q.expectedGeneration,enabled:r.enabled===1,nextDueAt:r.next_due_at===null?null:Number(r.next_due_at),
  previewDigest:hash({body,ruleId:q.ruleId,revision:q.expectedRevision,generation:q.expectedGeneration,assistant:String(r.assistant_id)})}
}
function previous<T>(d:Tx,key:string,kind:string,digest:string):T|undefined{
 const r=d.prepare('SELECT * FROM health_rule_actions WHERE request_key=?').get(key);if(!r)return;rule(d,String(r.rule_id))
 if(r.kind!==kind||r.params_digest!==digest)fail('health_request_key_conflict');return JSON.parse(String(r.receipt_json)) as T
}
function saveReceipt(d:Tx,key:string,kind:string,digest:string,ruleId:string,result:unknown,now:number){d.prepare('INSERT INTO health_rule_actions VALUES(?,?,?,?,?,?)').run(key,ruleId,kind,digest,JSON.stringify(result),now)}
/** Reviewed NHC reads and local investigation causes only. No model, repair,
 * service restoration or second device scheduler is installed here. */
export class HealthMonitor{
 #closed=false;#flight:Promise<void>|undefined
 constructor(readonly store:Store,readonly nhc:Pick<NhcService,'source'|'run'>,readonly incidents:Pick<Incidents,'createIn'>,readonly now=Date.now,readonly sensing?:HealthSensingSource){}
 preview(q:HealthRuleInput):HealthRulePreview{input(q);const pin=this.nhc.source()??fail('nhc_source_unavailable');return this.store.readTx(d=>previewIn(d,q,pin))}
 save(q:HealthRuleInput&{requestKey:string;previewDigest:string}):HealthRuleView{
  input(q,['requestKey','previewDigest']);if(!id(q.requestKey)||typeof q.previewDigest!=='string')fail('invalid_health_request');const digest=hash(q)
  const old=this.store.readTx(d=>previous<HealthRuleView>(d,q.requestKey,'save',digest));if(old)return old
  const pin=this.nhc.source()??fail('nhc_source_unavailable')
  return this.store.writeTx(d=>{
   const replay=previous<HealthRuleView>(d,q.requestKey,'save',digest);if(replay)return replay
   const p=previewIn(d,q,pin);if(p.previewDigest!==q.previewDigest)fail('health_preview_stale')
   const now=this.now(),ruleId=q.ruleId??'health-rule:'+randomUUID(),assistant=owner(d)
   if(q.ruleId)d.prepare('UPDATE health_rules SET physical_key=?,source_pin_json=?,config_json=?,revision=revision+1,enabled=0,generation=?,next_due_at=NULL,updated_at=? WHERE rule_id=?').run(p.physicalKey,JSON.stringify(pin),JSON.stringify(p.config),q.expectedGeneration,now,ruleId)
   else{d.prepare('INSERT INTO health_rules VALUES(?,?,?,?,?,?,?,1,0,?,NULL,?,?)').run(ruleId,assistant.assistantId,q.targetRef,'nhc',p.physicalKey,JSON.stringify(pin),JSON.stringify(p.config),q.expectedGeneration,now,now)}
   this.#supersede(d,ruleId,now);const out=view(d,rule(d,ruleId));saveReceipt(d,q.requestKey,'save',digest,ruleId,out,now);return out
  })
 }
 setEnabled(q:{ruleId:string;expectedRevision:number;expectedGeneration:number;requestKey:string;enabled:boolean;previewDigest?:string}):HealthRuleView{
  fields(q,['ruleId','expectedRevision','expectedGeneration','requestKey','enabled','previewDigest']);if(!id(q.ruleId)||!id(q.requestKey)||typeof q.enabled!=='boolean'||!integer(q.expectedRevision,1)||!integer(q.expectedGeneration,1))fail('invalid_health_request')
  const digest=hash(q);return this.store.writeTx(d=>{
   const old=previous<HealthRuleView>(d,q.requestKey,'enable',digest);if(old)return old
   checkGeneration(d,q.expectedGeneration);const r=rule(d,q.ruleId);if(r.revision!==q.expectedRevision)fail('stale_health_rule_revision')
   if(q.enabled){const c=JSON.parse(String(r.config_json)) as HealthRuleConfig,p=previewIn(d,{...c,ruleId:q.ruleId,targetRef:String(r.target_ref),expectedRevision:q.expectedRevision,expectedGeneration:q.expectedGeneration},pinIn(d)??fail('nhc_source_unavailable'))
    if(hash(p.sourcePin)!==hash(JSON.parse(String(r.source_pin_json)))||p.physicalKey!==r.physical_key||p.previewDigest!==q.previewDigest)fail('health_preview_stale')}
   const now=this.now(),c=JSON.parse(String(r.config_json)) as HealthRuleConfig
   d.prepare('UPDATE health_rules SET revision=revision+1,enabled=?,generation=?,next_due_at=?,updated_at=? WHERE rule_id=?').run(Number(q.enabled),q.expectedGeneration,q.enabled?now+c.intervalMs:null,now,q.ruleId)
   this.#supersede(d,q.ruleId,now);const out=view(d,rule(d,q.ruleId));saveReceipt(d,q.requestKey,'enable',digest,q.ruleId,out,now);return out
  })
 }
 sampleNow(q:{ruleId:string;expectedRevision:number;expectedGeneration:number;requestKey:string}):HealthSampleReceipt{
  fields(q,['ruleId','expectedRevision','expectedGeneration','requestKey']);if(!id(q.ruleId)||!id(q.requestKey)||!integer(q.expectedRevision,1)||!integer(q.expectedGeneration,1))fail('invalid_health_request')
  const digest=hash(q);return this.store.writeTx(d=>{const old=previous<HealthSampleReceipt>(d,q.requestKey,'sample',digest);if(old)return old
   checkGeneration(d,q.expectedGeneration);const r=rule(d,q.ruleId);if(r.revision!==q.expectedRevision)fail('stale_health_rule_revision');this.#fence(d,r)
   const out=this.#enqueue(d,r,'manual:'+q.requestKey,this.now());saveReceipt(d,q.requestKey,'sample',digest,q.ruleId,out,this.now());return out})
 }
 list(q:Record<string,never>={}):{rules:HealthRuleView[];episodes:HealthEpisodeView[]}{fields(q,[]);return this.store.readTx(d=>{const a=owner(d);return {
  rules:d.prepare('SELECT * FROM health_rules WHERE assistant_id=? ORDER BY created_at,rule_id LIMIT 32').all(a.assistantId).map(r=>view(d,r)),
  episodes:d.prepare('SELECT episode_id FROM health_episodes WHERE assistant_id=? ORDER BY first_sample_at DESC,episode_id LIMIT 32').all(a.assistantId).map(r=>this.#episode(d,String(r.episode_id),false))}})}
 episode(q:{episodeId:string}):HealthEpisodeView{fields(q,['episodeId']);if(!id(q.episodeId))fail('invalid_health_request');return this.store.readTx(d=>this.#episode(d,q.episodeId,true))}
 #episode(d:Tx,id:string,signals:boolean):HealthEpisodeView{
  const e=d.prepare('SELECT e.*,a.display_name FROM health_episodes e JOIN ops_assets a ON a.object_ref=e.target_ref WHERE episode_id=? AND assistant_id=?').get(id,owner(d).assistantId)??fail('health_episode_not_found')
  return {episodeId:id,targetRef:String(e.target_ref),targetName:String(e.display_name),physicalKey:String(e.physical_key),category:'nhc',state:e.state as 'active'|'resolved',firstSampleAt:Number(e.first_sample_at),lastSampleAt:Number(e.last_sample_at),resolvedAt:e.resolved_at===null?null:Number(e.resolved_at),previousEpisodeId:e.previous_episode_id as string|null,incidentId:e.incident_id as string|null,taskId:e.task_id as string|null,
   signals:signals?d.prepare(`SELECT * FROM health_occurrences WHERE episode_id=? OR (rule_id=? AND rule_revision=?
    AND sampled_at BETWEEN ? AND ? AND json_extract(rule_snapshot_json,'$.physical_key')=?) ORDER BY sampled_at DESC,created_at DESC LIMIT 32`)
    .all(id,e.rule_id!,e.rule_revision!,e.first_sample_at!,e.last_sample_at!,e.physical_key!).map(o=>({occurrenceId:String(o.occurrence_id),sourceKey:String(o.source_key),state:String(o.state),evidenceId:o.evidence_id as string|null,sampledAt:o.sampled_at===null?null:Number(o.sampled_at),health:o.health as string|null,reason:o.reason as string|null})):[]}
 }
 #supersede(d:Tx,ruleId:string,now:number){d.prepare("UPDATE health_occurrences SET state='superseded',processed_at=?,reason='health_rule_changed' WHERE rule_id=? AND state='queued' AND processed_at IS NULL").run(now,ruleId)}
 #fence(d:Tx,r:Row){
  if(this.#closed)fail('health_monitor_closed');checkGeneration(d,Number(r.generation));const latest=rule(d,String(r.rule_id))
  if(latest.revision!==r.revision||latest.enabled!==1)fail('health_rule_changed')
  if(target(d,String(r.target_ref)).physical_key!==r.physical_key)fail('health_target_changed')
  if(hash(pinIn(d))!==hash(JSON.parse(String(r.source_pin_json))))fail('health_source_changed')
 }
 #enqueue(d:Tx,r:Row,sourceKey:string,at:number):HealthSampleReceipt{
  const existing=d.prepare('SELECT * FROM health_occurrences WHERE source_key=?').get(sourceKey)
  if(existing)return {occurrenceId:String(existing.occurrence_id),sourceKey,state:String(existing.state)}
  const deferred=sourceKey.startsWith('schedule:')?samplingDeferredIn(d,String(r.target_ref),String(r.physical_key)):null
  // Only the scheduled NHC cadence is silently deferred; explicit incident
  // rechecks (manual sampleNow) must still be able to observe maintenance.
  if(deferred)return {occurrenceId:'',sourceKey,state:'deferred:'+deferred}
  const occurrenceId='health-sample:'+randomUUID(),key='health-nhc:'+hash(occurrenceId)
  d.prepare("INSERT INTO health_occurrences(occurrence_id,rule_id,rule_revision,generation,source_key,nhc_request_key,scheduled_at,created_at,state,rule_snapshot_json) VALUES(?,?,?,?,?,?,?,?,'queued',?)")
   .run(occurrenceId,r.rule_id!,r.revision!,r.generation!,sourceKey,key,at,this.now(),JSON.stringify(r))
  return {occurrenceId,sourceKey,state:'queued'}
 }
 tick():Promise<void>{
  if(this.#closed||this.store.controlPlane?.role==='ui')return Promise.resolve()
  if(this.#flight)return this.#flight
  this.#flight=this.#tick().finally(()=>{this.#flight=undefined});return this.#flight
 }
 async #tick(){
  const pending=this.store.writeTx(d=>{
   if(d.prepare('SELECT recovery_quarantine FROM runtime_state').get()!.recovery_quarantine!==0)return []
   if(!currentAssistantIn(d))return []
   const a=owner(d),now=this.now()
   for(const r of d.prepare('SELECT * FROM health_rules WHERE assistant_id=? AND enabled=1 AND next_due_at<=? ORDER BY next_due_at LIMIT 64').all(a.assistantId,now)){
    try{
     this.#fence(d,r)
     const deferred=samplingDeferredIn(d,String(r.target_ref),String(r.physical_key))
     if(!deferred&&!d.prepare("SELECT 1 FROM health_occurrences WHERE rule_id=? AND processed_at IS NULL AND state IN('queued','submitted','unknown')").get(r.rule_id!))
      this.#enqueue(d,r,'schedule:'+r.rule_id+':'+r.revision+':'+r.next_due_at,Number(r.next_due_at))
    }catch{/* visible saved rule stays stale, never silently repins */}
    const c=JSON.parse(String(r.config_json)) as HealthRuleConfig;d.prepare('UPDATE health_rules SET next_due_at=? WHERE rule_id=? AND revision=?').run(now+c.intervalMs,r.rule_id!,r.revision!)
   }
   return d.prepare(`SELECT o.* FROM health_occurrences o JOIN health_rules r USING(rule_id) WHERE r.assistant_id=? AND o.processed_at IS NULL
    AND o.state IN('queued','submitted','unknown') ORDER BY CASE o.state WHEN 'queued' THEN 0 ELSE 1 END,o.last_lookup_at,o.created_at,o.occurrence_id LIMIT 64`).all(a.assistantId)
  })
  let idx=0
  const pool=Array.from({length:Math.min(16,pending.length)},async()=>{
   while(idx<pending.length){const o=pending[idx++]!;await this.#sample(o)}
  })
  await Promise.allSettled(pool)
 }
 async #sample(o:Row){
  const snapshot=JSON.parse(String(o.rule_snapshot_json)) as Row
  if(o.state==='queued'){
   const claimed=this.store.writeTx(d=>{try{this.#fence(d,snapshot)}catch{d.prepare("UPDATE health_occurrences SET state='superseded',processed_at=?,reason='health_rule_changed' WHERE occurrence_id=? AND state='queued'").run(this.now(),o.occurrence_id!);return false}
    const deferred=String(o.source_key).startsWith('schedule:')?samplingDeferredIn(d,String(snapshot.target_ref),String(snapshot.physical_key)):null
    if(deferred){d.prepare("UPDATE health_occurrences SET state='superseded',processed_at=?,reason=? WHERE occurrence_id=? AND state='queued'").run(this.now(),'skipped:'+deferred,o.occurrence_id!);return false}
    return d.prepare("UPDATE health_occurrences SET state='submitted' WHERE occurrence_id=? AND state='queued' AND processed_at IS NULL").run(o.occurrence_id!).changes===1})
   if(!claimed)return
   try{await this.nhc.run({targetRef:String(snapshot.target_ref),requestKey:String(o.nhc_request_key),expectedGeneration:Number(o.generation),expiresWithinMs:Math.min(300000,(JSON.parse(String(snapshot.config_json)) as HealthRuleConfig).freshnessMs)},d=>this.#fence(d,snapshot))}
   catch{this.store.writeTx(d=>d.prepare("UPDATE health_occurrences SET state='unknown',reason='original_nhc_unconfirmed' WHERE occurrence_id=? AND processed_at IS NULL").run(o.occurrence_id!))}
  }
  // Restart/in-flight path only reads the original persisted check/evidence.
  // It never calls NHC again when submission is unresolved.
  this.store.writeTx(d=>{
   const current=d.prepare('SELECT * FROM health_occurrences WHERE occurrence_id=?').get(o.occurrence_id!);if(!current||current.processed_at!==null)return
   const e=d.prepare(`SELECT e.*,n.binding_revision,n.connection_id,n.connection_revision,n.tool_digest,n.tool_name,n.target_ref AS checked_target,b.generation
    FROM nhc_checks n JOIN nhc_evidences e ON e.evidence_id=n.evidence_id JOIN nhc_evidence_bindings b ON b.evidence_id=e.evidence_id AND b.check_id=n.check_id
    WHERE n.request_key=?`).get(o.nhc_request_key!)
   if(!e){d.prepare("UPDATE health_occurrences SET state='unknown',reason='original_nhc_unconfirmed',last_lookup_at=? WHERE occurrence_id=? AND processed_at IS NULL").run(this.now(),o.occurrence_id!);return}
   const pin=JSON.parse(String(snapshot.source_pin_json)) as HealthSourcePin,now=this.now(),c=JSON.parse(String(snapshot.config_json)) as HealthRuleConfig
   let reason:string|null=null
   try{this.#fence(d,snapshot)}catch{reason='health_rule_changed'}
   if(e.checked_target!==snapshot.target_ref||e.generation!==o.generation||e.binding_revision!==pin.revision||e.connection_id!==pin.connectionId||e.connection_revision!==pin.connectionRevision||e.tool_digest!==pin.toolDigest||e.tool_name!==pin.toolName)reason='health_evidence_unbound'
   if(Number(e.checked_at)>now||now-Number(e.checked_at)>c.freshnessMs||Number(e.expires_at)<=now)reason='health_evidence_stale'
   const s=d.prepare("SELECT * FROM health_states WHERE target_ref=? AND physical_key=? AND category='nhc'").get(snapshot.target_ref!,snapshot.physical_key!)
   if(s&&Number(e.checked_at)<=Number(s.last_sample_at))reason='health_sample_out_of_order'
   let episodeId=s?.active_episode_id as string|null??null
   if(!reason)episodeId=this.#apply(d,snapshot,c,current,e,s)
   d.prepare("UPDATE health_occurrences SET state='complete',evidence_id=?,sampled_at=?,health=?,processed_at=?,reason=?,episode_id=? WHERE occurrence_id=? AND processed_at IS NULL")
    .run(e.evidence_id!,e.checked_at!,e.health!,now,reason,episodeId,o.occurrence_id!)
  })
 }
 #apply(d:Tx,r:Row,c:HealthRuleConfig,o:Row,e:Row,s:Row|undefined):string|null{
  const at=Number(e.checked_at),continuous=s&&at-Number(s.last_sample_at)<=c.freshnessMs&&s.last_rule_revision===r.revision,
   bad=e.health==='unhealthy'?Math.min(10,(continuous?Number(s.bad_count):0)+1):0,
   badSince=bad?(continuous&&s.bad_since!==null?Number(s.bad_since):at):null,
   good=e.health==='healthy'?Math.min(10,(continuous?Number(s.good_count):0)+1):0,
   since=good?(continuous&&s.good_since!==null?Number(s.good_since):at):null
  let episodeId=s?.active_episode_id as string|null??null
  if(!episodeId&&bad>=c.unhealthyCount){
   const fingerprint=hash([r.target_ref,r.physical_key,'nhc']),old=d.prepare('SELECT episode_id FROM health_episodes WHERE target_ref=? AND category=? ORDER BY first_sample_at DESC,episode_id DESC LIMIT 1').get(r.target_ref!,'nhc')
   episodeId='health-episode:'+randomUUID()
   d.prepare("INSERT INTO health_episodes VALUES(?,?,?,?,?,?,'active',?,?,NULL,?,?,?,?,?,NULL,NULL,NULL)")
    .run(episodeId,r.assistant_id!,r.target_ref!,r.physical_key!,'nhc',fingerprint,badSince,at,old?.episode_id??null,r.rule_id!,r.revision!,JSON.stringify(c),JSON.stringify({kind:'health_episode',sourceKey:o.source_key,evidenceId:e.evidence_id,ruleId:r.rule_id,ruleRevision:r.revision}))
  }
  if(episodeId){
   const episode=d.prepare('SELECT * FROM health_episodes WHERE episode_id=?').get(episodeId)!,frozen=JSON.parse(String(episode.config_json)) as HealthRuleConfig
   d.prepare('UPDATE health_episodes SET last_sample_at=? WHERE episode_id=?').run(at,episodeId)
   if(e.health==='unhealthy'&&bad>=c.unhealthyCount&&c.onUnhealthy==='open_incident'&&episode.incident_id===null)this.#investigate(d,r,o,e,episodeId)
   if(e.health==='healthy'&&good>=frozen.recoveryCount&&since!==null&&at-since>=frozen.recoveryWindowMs){d.prepare("UPDATE health_episodes SET state='resolved',resolved_at=? WHERE episode_id=?").run(at,episodeId);episodeId=null}
  }
  d.prepare("INSERT INTO health_states VALUES(?,?,'nhc',?,?,?,?,?,?,?) ON CONFLICT(target_ref,physical_key,category) DO UPDATE SET last_sample_at=excluded.last_sample_at,bad_count=excluded.bad_count,bad_since=excluded.bad_since,good_count=excluded.good_count,good_since=excluded.good_since,last_rule_revision=excluded.last_rule_revision,active_episode_id=excluded.active_episode_id")
   .run(r.target_ref!,r.physical_key!,at,bad,badSince,good,since,r.revision!,episodeId)
  // A resolving sample must remain associated with the resolved episode.
  return episodeId??s?.active_episode_id as string|null??null
 }
 #investigate(d:Tx,r:Row,o:Row,e:Row,episodeId:string){
  const assistant=owner(d);if(assistant.assistantId!==r.assistant_id)fail('health_rule_scope_denied')
  const level=sensingLevelIn(d,this.sensing)
  const cause={kind:'health_episode',episodeId,ruleId:r.rule_id,ruleRevision:r.revision,sourceKey:o.source_key,evidenceId:e.evidence_id,workMode:'readonly' as const}
  // Global off/observe never opens an incident or dispatches a task. Observe
  // records a gentle reminder timeline fact; off only retains the observation.
  if(level==='off'||level==='observe'){
   d.prepare('UPDATE health_episodes SET incident_cause_json=? WHERE episode_id=? AND incident_id IS NULL AND incident_cause_json IS NULL')
    .run(JSON.stringify({...cause,sensing:level,action:level==='off'?'observe_only':'remind_only',reminder:level==='observe',notify:level==='observe'?'gentle_reminder':null}),episodeId)
   return
  }
  // V2 Patch 2 (AC88): Fault-domain topology aggregation — collapse >= 3 unhealthy nodes under the same switch/rack/POD.
  const now=this.now()
  const parentDomains=d.prepare(`SELECT DISTINCT r.parent_ref FROM asset_topology_relations r
   JOIN ops_assets a ON a.object_ref=r.parent_ref
   WHERE r.child_ref=? AND a.kind IN ('switch','rack','pod')
   ORDER BY CASE a.kind WHEN 'switch' THEN 0 WHEN 'rack' THEN 1 ELSE 2 END, r.parent_ref LIMIT 4`).all(r.target_ref!)
  for(const parent of parentDomains){
   const faultDomainRef=String(parent.parent_ref)
   const siblingRows=d.prepare(`SELECT DISTINCT e2.target_ref FROM health_episodes e2
    JOIN asset_topology_relations r2 ON r2.child_ref=e2.target_ref
    WHERE r2.parent_ref=? AND e2.state='active' AND e2.last_sample_at>=?`).all(faultDomainRef,now-60_000)
   const affectedRefs=[...new Set([String(r.target_ref),...siblingRows.map(x=>String(x.target_ref))])]
   const agg=aggregateFaultDomainIn(d,{faultDomainRef,affectedRefs,windowMs:60_000,threshold:3,now})
   if(agg){
    d.prepare('UPDATE health_episodes SET incident_id=?,incident_cause_json=? WHERE episode_id=? AND incident_id IS NULL')
     .run(agg.incidentId,JSON.stringify({...cause,faultDomainAggregated:true,faultDomainRef:agg.faultDomainRef,affectedNodeset:agg.affectedNodeset,memberCount:agg.memberCount,sensing:level==='legacy'?'auto_readonly':level}),episodeId)
    return
   }
  }
  const existing=d.prepare("SELECT i.incident_id,i.task_id FROM incidents i JOIN incident_qualification q USING(incident_id) WHERE i.target_ref=? AND i.status<>'closed' ORDER BY i.created_at LIMIT 1").get(r.target_ref!)
  let taskId=existing?.task_id as string|null??null,incidentId=existing?.incident_id as string|undefined
  if(taskId&&!d.prepare('SELECT 1 FROM assistant_task_owners WHERE task_id=? AND assistant_id=?').get(taskId,assistant.assistantId))return
  if(!incidentId){
   taskId=TaskControl.createTaskIn(d,assistant.displaySessionId,'NHC 健康告警：待人工调查','incident')
   if(level==='auto_readonly'){
    // Auto-readonly dispatch is investigation only: annotate the immutable
    // contract with workMode=readonly and keep the task queued for read-only work.
    const revision=d.prepare('SELECT contract_json FROM task_revisions WHERE task_id=? AND revision=1').get(taskId)
    if(revision){
     const next={...(JSON.parse(String(revision.contract_json)) as Record<string,unknown>),workMode:'readonly',sensing:'auto_readonly'}
     const raw=JSON.stringify(next)
     d.prepare('UPDATE task_revisions SET contract_json=?,content_digest=? WHERE task_id=? AND revision=1').run(raw,createHash('sha256').update(raw).digest('hex'),taskId)
    }
    d.prepare("UPDATE tasks SET status='active',status_reason='queued' WHERE id=?").run(taskId)
   }else d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required' WHERE id=?").run(taskId)
   incidentId=this.incidents.createIn(d,{targetRef:String(r.target_ref),taskId,expectedGeneration:Number(r.generation),requestKey:'health-incident:'+hash(episodeId)})
  }
  d.prepare('UPDATE health_episodes SET incident_id=?,task_id=?,incident_cause_json=? WHERE episode_id=? AND incident_id IS NULL')
   .run(incidentId,taskId,JSON.stringify({...cause,action:level==='auto_readonly'?'dispatch_readonly_investigation':'open_investigation_only',sensing:level==='legacy'?'auto_readonly':level}),episodeId)
 }
 async close(){this.#closed=true;await this.#flight}
}
