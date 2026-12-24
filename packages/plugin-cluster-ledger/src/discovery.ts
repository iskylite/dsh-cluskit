import {discoveryPreviewByDigestIn,projectRunIn} from '@cluskit/plugin-ops-store'
import {isIP} from 'node:net'
import {createHash,randomUUID} from 'node:crypto'
import {createCronScheduleRecord,resolveCronOccurrence,ScheduleId} from '@deepseek-ai/dsh-schedule'
import {discoveryArgs,discoveryAddressInScope,mcpPlan,renderPlanArgs,compileMcpSchema,type McpPlan,type PlanJson,type DiscoveryAuthority,type DiscoveryBinding,type DiscoveryKind,type DiscoveryScope,type Gateway} from '@cluskit/plugin-ops-mcp'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalSerial,type AssetIdentity,type DiscoverySample} from './identity.ts'
import {retainNativeReceiptIn} from './native-receipt.ts'
import {discoveryReceipt,reviewedBatchReceipt,record,remoteDiscoveryId,taskState,terminalState} from './discovery-receipt.ts'

type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'|'controlPlane'|'actionAuthority'>
type Tx=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Tx['prepare']>['get']>>
type Provider=Pick<Gateway,'discoveryCatalog'|'discoveryCatalogAvailable'|'dispatchDiscoveryLease'|'observeDiscoveryLease'|'planCatalog'|'readPlannedTool'>
type Policy='skip'|'catch_up_once'
type Reason='recovery_quarantine'|'misfire'|'original_scan_pending'|'source_unavailable'
export interface DiscoveryPlanInput{
 planId?:string;name:string;sourceKind:DiscoveryKind;connectionId:string;scope:DiscoveryScope;
 cronExpr:string;timezone:string;misfirePolicy:Policy;revision?:number;enabled?:boolean;review:DiscoveryBinding
}
export interface ToolDiscoveryPlanInput extends Omit<DiscoveryPlanInput,'review'|'connectionId'> { selection:McpPlan }
export interface ScanNowInput{planId:string;requestKey:string;revision?:number}
const tickMillis=5_000,leaseMillis=30_000
const maxPreSendRetries=2,preSendBackoffBaseMillis=1_500
const maxReconcileVersions=12,maxReconcileMillis=10*60_000
const nonRetryablePreSendCodes=/^(?:schema_drift_revoked|unknown_tool|mcp_plan_tool_unavailable|mcp_plan_tool_risk|mcp_plan_status_unavailable|revision_conflict|unknown_connection|connection_disabled|source_unavailable|MCP_INVALID_ARGUMENTS|discovery_scope_mismatch|invalid_discovery_request|invalid_discovery_scope|action_provider_identity_unavailable)/u
function sanitizeDiscoveryError(error:unknown):string{
 const raw=error instanceof Error?error.message:typeof error==='string'?error:''
 if(!raw)return 'dispatch_failed'
 const scrubbed=raw
  .replace(/(?:bearer\s+|(?:password|passwd|token|api[_-]?key|secret|credential)\s*[:=]\s*)[^\s,;]+/giu,'[REDACTED]')
  .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s]+/giu,'[URL]')
  .replace(/[\x00-\x1f\x7f]+/gu,' ')
  .trim()
 const codeMatch=/^([a-zA-Z][a-zA-Z0-9_.:-]{1,119})/.exec(scrubbed)
 if(codeMatch)return codeMatch[1]!.slice(0,120)
 return scrubbed?scrubbed.slice(0,120):'dispatch_failed'
}
const fail=(code:string):never=>{throw new Error(code)}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=8_640_000_000_000_000
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,249}$/.test(v)
const grant=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const current=(d:Tx)=>d.prepare('SELECT recovery_quarantine,recovery_generation FROM runtime_state WHERE singleton=1').get()!
const planSql='SELECT * FROM discovery_plans WHERE id=?'
const leaseSql='SELECT * FROM discovery_scan_leases WHERE lease_id=?'
const activeSql='SELECT 1 FROM discovery_scan_leases WHERE plan_id=? AND settled_at IS NULL LIMIT 1'
const oncePlanId=(taskId:string)=>'once:'+taskId
const onceRequestKey=(taskId:string,attempt:number)=>attempt===1?oncePlanId(taskId):oncePlanId(taskId)+':'+attempt
const onceAttemptOf=(planId:string,requestKey:string)=>{
 if(requestKey===planId)return 1
 const suffix=requestKey.startsWith(planId+':')?requestKey.slice(planId.length+1):''
 return /^[1-9]\d*$/u.test(suffix)?Number(suffix):1
}
const cron=(id:string,cronExpr:string,timezone:string,now:number)=>createCronScheduleRecord(ScheduleId(id),'Read-only discovery',{expression:cronExpr,time_zone:timezone},now,'Cluskit discovery')
function planBinding(p:Row):DiscoveryAuthority&{kind:DiscoveryKind;scope:DiscoveryScope}{
 const {scope,review}=JSON.parse(String(p.scope_json)) as {scope:DiscoveryScope;review:DiscoveryBinding}
 return {...review,connectionId:String(p.connection_id),kind:String(p.source_kind) as DiscoveryKind,scope}
}
type ThirdPartyBinding={connectionId:string;revision:number;kind:DiscoveryKind;scope:DiscoveryScope;selection:McpPlan;planRevision:number}
const planRow=(d:Tx,id:string)=>d.prepare('SELECT * FROM discovery_mcp_plans WHERE plan_id=?').get(id)
const nativeReview=(d:Tx,id:string)=>d.prepare('SELECT * FROM discovery_native_review WHERE plan_id=?').get(id)
const driftCodes=/^(?:schema_drift_revoked|unknown_tool|mcp_plan_tool_unavailable|mcp_plan_tool_risk|mcp_plan_status_unavailable|revision_conflict|unknown_connection)$/u
const bindingVars=(scope:DiscoveryScope,key:string):Record<string,PlanJson|undefined>=>({
 targets:scope.targets,targetsCsv:scope.targets?.join(','),ipRange:scope.ipRange,bmcRange:scope.bmcRange,requestKey:key,
})
// Private storage envelope, never a plan argument or part of the lease.
function storedGenericScope(p:Row){
 const envelope:unknown=JSON.parse(String(p.scope_json))
 if(!record(envelope)||Object.keys(envelope).some(k=>k!=='scope'&&k!=='cursorReview')||
    Object.hasOwn(envelope,'cursorReview')&&!grant(envelope.cursorReview))return fail('invalid_discovery_scope')
 discoveryArgs(p.source_kind as DiscoveryKind,envelope.scope)
 return envelope as {scope:DiscoveryScope;cursorReview?:string}
}
function genericBinding(d:Tx,p:Row){
 const g=planRow(d,String(p.id));if(!g)return undefined
 const {scope}=storedGenericScope(p)
 return {connectionId:String(p.connection_id),revision:Number(g.connection_revision),kind:String(p.source_kind) as DiscoveryKind,
  scope,selection:mcpPlan(JSON.parse(String(g.tool_plan_json))),planRevision:Number(p.revision)} satisfies ThirdPartyBinding
}
function notice(d:Tx,generation:number,planId:string,kind:'mapping'|'needs_review',reason:string,identity:string,at:number){
 const assistant=d.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id
 if(typeof assistant!=='string')return
 d.prepare(`INSERT INTO mcp_business_notices(notice_id,session_id,generation,plan_id,kind,reason,created_at)
  VALUES(?,?,?,?,?,?,?) ON CONFLICT(notice_id) DO NOTHING`).run(hash([kind,planId,identity,generation,assistant].join(':')),assistant,generation,planId,kind,reason,at)
}
export class DiscoveryService {
 private replay=new Map<string,Promise<void>>()
 private preSendRetries=new Map<string,{attempts:number;nextAt:number}>()
 private stopping=new AbortController()
 private timer:ReturnType<typeof setTimeout>|undefined
 private report:(error:unknown)=>void=()=>console.warn('discovery_background_persistence_failure')
 private timerActive=false
 constructor(private store:Store,private provider:Provider,private identity:Pick<AssetIdentity,'ingestIn'>,private time:()=>number=Date.now){}
 savePlan(input:DiscoveryPlanInput,settle?:(d:Tx)=>void){
   const {planId:id=randomUUID(),name,connectionId,sourceKind,scope,cronExpr,timezone,misfirePolicy,revision,enabled=true,review}=input
   if(id.startsWith('once:'))fail('one_time_discovery_only')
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
     settle?.(d)
     if(!p){
       d.prepare('INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at,cursor_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,next)
       return {planId:id,revision:1,nextScheduledAt:next}
     }
     if(planRow(d,id)&&d.prepare(activeSql).get(id))fail('pending_original_scan')
     d.prepare('DELETE FROM discovery_mcp_plans WHERE plan_id=?').run(id)
     d.prepare('DELETE FROM discovery_native_review WHERE plan_id=?').run(id)
     const cursor=p.cron_expr===rule.expression&&p.timezone===rule.timeZone&&p.enabled===1&&p.cursor_at_utc!==null?Number(p.cursor_at_utc):next
     d.prepare('UPDATE discovery_plans SET name=?,source_kind=?,connection_id=?,scope_json=?,cron_expr=?,timezone=?,misfire_policy=?,enabled=?,updated_at=?,cursor_at_utc=?,revision=revision+1 WHERE id=? AND revision=?').run(name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,cursor,id,revision!)
     return {planId:id,revision:Number(revision)+1,nextScheduledAt:cursor}
   })
 }
 /** Confirmed owner flow only. Selecting and validating a tool never opens
  * it or runs a scan; manual/scheduled execution claims its own frozen lease. */
 saveToolPlan(input:ToolDiscoveryPlanInput,settle?:(d:Tx)=>void){
   const selection=mcpPlan(input.selection)
   const prepared=this.provider.planCatalog(selection,'discovery')
   const {ref}=prepared
   const known=selection.toolName==='discover'?this.discoveryDefaults(ref.connectionId,ref.revision):undefined
   const native=known&&known.discoverDigest===ref.digest&&grant(known.statusDigest)&&grant(known.streamDigest)&&
    record(prepared.inputSchema.properties)&&['protocol','idempotency_key','sync'].every(k=>Object.hasOwn(prepared.inputSchema.properties as object,k))
   if(native)return this.savePlan({...input,connectionId:selection.connectionId,review:known},settle)
   if(selection.resultMapping==='cluskit2')fail('invalid_discovery_fast_path')
   const {planId:id=randomUUID(),name,sourceKind,scope,cronExpr,timezone,misfirePolicy,revision,enabled=true}=input
   if(id.startsWith('once:'))fail('one_time_discovery_only')
   if(!validId(id)||typeof name!=='string'||!name.trim()||name.length>120||typeof cronExpr!=='string'||cronExpr.length>160||
    typeof timezone!=='string'||timezone.length>80||!['skip','catch_up_once'].includes(misfirePolicy)||typeof enabled!=='boolean')fail('invalid_discovery_plan')
   discoveryArgs(sourceKind,scope)
   const tokens=Object.values(selection.argsTemplate).flatMap(v=>v&&typeof v==='object'&&!Array.isArray(v)?[v.$cluskit]:[])
   if(scope.targets&&!tokens.some(t=>t==='targets'||t==='targetsCsv')||scope.ipRange&&!tokens.includes('ipRange')||
      scope.bmcRange&&!tokens.includes('bmcRange')||scope.bmcMap)fail('mcp_plan_scope_template_required')
   const initial=renderPlanArgs(selection.argsTemplate,bindingVars(scope,'plan-validation-key'))
   if(!compileMcpSchema(prepared.inputSchema)(initial))fail('MCP_INVALID_ARGUMENTS')
   if(selection.statusTool){
     const probe=renderPlanArgs(selection.statusTool.argsTemplate,bindingVars(scope,'plan-validation-key'))
     // An async recovery query can only look up the immutable original key.
     if(!Object.values(probe).includes('plan-validation-key')||!Object.values(initial).includes('plan-validation-key'))fail('mcp_plan_status_original_key_required')
   }
   const now=this.time(),rule=cron(id,cronExpr,timezone,now),next=Date.parse(rule.scheduledAt)
   const connectionId=ref.connectionId,selectionJson=JSON.stringify(selection)
   return this.store.writeTx(d=>{
    if(current(d).recovery_quarantine!==0)fail('quarantine_active')
    const p=d.prepare(planSql).get(id)
    if(input.planId!==undefined&&(!p||p.revision!==revision))fail('revision_conflict')
    if(p&&d.prepare(activeSql).get(id))fail('pending_original_scan')
    // A display-only edit must not erase due slots or reset a prior read failure.
    // Pin the read approvals for cursor continuity only, never as permission to send.
    // Older plans without this proof, re-review and changed schedules start afresh.
    const cursorReview=this.cursorReviewIn(d,id,ref.revision,selection)
    const snapshot=JSON.stringify({scope,cursorReview}),old=p&&planRow(d,id)
    if(p&&old)storedGenericScope(p)
    const rename=p&&p.name!==name&&enabled&&p.enabled===1&&finite(p.cursor_at_utc)&&cursorReview!==undefined&&
      p.source_kind===sourceKind&&p.connection_id===connectionId&&p.scope_json===snapshot&&p.cron_expr===rule.expression&&
      p.timezone===rule.timeZone&&p.misfire_policy===misfirePolicy&&old?.review_state==='ready'&&
      old.connection_revision===ref.revision&&old.tool_plan_json===selectionJson
    const cursor=rename?Number(p.cursor_at_utc):next
    settle?.(d)
    if(!p)d.prepare('INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at,cursor_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,next)
    else d.prepare('UPDATE discovery_plans SET name=?,source_kind=?,connection_id=?,scope_json=?,cron_expr=?,timezone=?,misfire_policy=?,enabled=?,updated_at=?,cursor_at_utc=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(name,sourceKind,connectionId,snapshot,rule.expression,rule.timeZone,misfirePolicy,Number(enabled),now,cursor,id,revision!)
    d.prepare('DELETE FROM discovery_native_review WHERE plan_id=?').run(id)
    if(!rename)d.prepare(`INSERT INTO discovery_mcp_plans(plan_id,connection_revision,tool_plan_json) VALUES(?,?,?) ON CONFLICT(plan_id) DO UPDATE SET
     connection_revision=excluded.connection_revision,tool_plan_json=excluded.tool_plan_json,review_state='ready',failure_count=0,review_reason=NULL`)
      .run(id,ref.revision,selectionJson)
    return {planId:id,revision:p?Number(revision)+1:1,nextScheduledAt:cursor}
   })
 }
 private cursorReviewIn(d:Tx,id:string,revision:number,selection:McpPlan){
   const tools=selection.statusTool?[selection,selection.statusTool]:[selection]
   const pins=tools.map(t=>this.store.actionAuthority?.semanticForToolIn(d,{
     connectionId:selection.connectionId,revision,toolName:t.toolName,digest:t.toolDigest,
   }))
   return pins.every(pin=>pin?.effect==='read')
     ?hash(JSON.stringify(['discovery.cursor.review.v1',id,current(d).recovery_generation,pins])):undefined
 }
 private discoveryDefaults(connectionId:string,revision:number):DiscoveryBinding{
   return this.store.readTx(d=>{
    const pick=(name:string)=>String(d.prepare('SELECT definition_digest FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(connectionId,name)?.definition_digest??'')
    return {revision,discoverDigest:pick('discover'),statusDigest:pick('task_status'),streamDigest:pick('task_stream')}
   })
 }
 private verifyPlan(p:Row){
   const binding=this.store.readTx(d=>genericBinding(d,p))
   if(!binding){
     if(this.store.readTx(d=>nativeReview(d,String(p.id))?.review_state)==='needs_review')fail('mcp_plan_needs_review')
     this.provider.discoveryCatalog(planBinding(p));return
   }
   const state=this.store.readTx(d=>planRow(d,String(p.id)))
   if(state?.review_state!=='ready')fail('mcp_plan_needs_review')
   this.provider.planCatalog(binding.selection,'discovery',binding.revision)
 }
 isPlanAvailable(id:string){
   const plan=this.store.readTx(d=>d.prepare(planSql).get(id))
   if(!plan)return false
   try{this.verifyPlan(plan);return true}catch{return false}
 }
 deletePlan(input:{planId:string;revision:number}){
   if(!validId(input.planId)||input.planId.startsWith('once:')||!Number.isSafeInteger(input.revision)||input.revision<1)fail('invalid_discovery_plan')
   return this.store.writeTx(d=>{
     if(current(d).recovery_quarantine!==0)fail('quarantine_active')
     const p=d.prepare(planSql).get(input.planId)
     if(!p||Number(p.revision)!==input.revision)fail('revision_conflict')
     if(d.prepare(activeSql).get(input.planId))fail('pending_original_scan')
     d.prepare('DELETE FROM discovery_plans WHERE id=? AND revision=?').run(input.planId,input.revision)
     return {deleted:true}
   })
 }
 listPlans(){
   return this.store.readTx(d=>d.prepare("SELECT * FROM discovery_plans WHERE id NOT LIKE 'once:%' ORDER BY name,id").all().map(p=>{
     const generic=genericBinding(d,p),binding=generic??planBinding(p),g=generic?planRow(d,String(p.id)):nativeReview(d,String(p.id))
     const review=generic?undefined:planBinding(p)
     return {planId:String(p.id),name:String(p.name),connectionId:binding.connectionId,sourceKind:binding.kind,scope:binding.scope,revision:Number(p.revision),
       ...(review?{review:{revision:review.revision,discoverDigest:review.discoverDigest,statusDigest:review.statusDigest,streamDigest:review.streamDigest}}:
        {selection:generic!.selection}),...(generic||g?.review_state==='needs_review'?{reviewState:g?.review_state??'ready',reviewReason:g?.review_reason??null}:{}),
       cronExpr:String(p.cron_expr),timezone:String(p.timezone),misfirePolicy:p.misfire_policy,enabled:p.enabled===1,nextScheduledAt:p.cursor_at_utc}
   }))
 }
 scanOnce(session:string,taskId:string,digest:string,generation:number,attempt=1,overrideTargets?:readonly string[]){
   // attempt 1 keeps the legacy key; a failed terminal attempt can be retried in place
   // with once:<taskId>:<attempt> under the same plan id (gateway joins once:<taskId>).
   if(!Number.isSafeInteger(attempt)||attempt<1||attempt>9999)fail('invalid_discovery_attempt')
   const pin=this.store.readTx(d=>discoveryPreviewByDigestIn(d,session,taskId,digest,overrideTargets))
   const scope={targets:pin.targets},now=this.time(),planId=oncePlanId(taskId),key=onceRequestKey(taskId,attempt)
   discoveryArgs('inband_ssh',scope)
   this.provider.discoveryCatalog({connectionId:pin.connectionId,...pin.review})
   const lease=this.store.writeTx(d=>{
    if(current(d).recovery_generation!==generation||current(d).recovery_quarantine!==0||
      discoveryPreviewByDigestIn(d,session,taskId,digest,overrideTargets).digest!==digest)fail('discovery_preview_stale')
    if(d.prepare('SELECT 1 FROM discovery_scan_leases WHERE request_key=?').get(key))fail('pending_original_scan')
    const oldPlan=d.prepare(planSql).get(planId)
    if(attempt===1){
      if(oldPlan)fail('pending_original_scan')
    }else{
      if(!oldPlan)fail('previous_discovery_scan_missing')
      const previous=d.prepare(`SELECT l.settled_at,l.outcome_unknown,o.status AS occurrence_status
       FROM discovery_scan_leases l LEFT JOIN discovery_occurrences o ON o.lease_id=l.lease_id
       WHERE l.plan_id=? ORDER BY l.scheduled_at_utc DESC,l.lease_id DESC LIMIT 1`).get(planId)??fail('previous_discovery_scan_missing')
      // Unsettled leases must still be reconciled against the original key; once a
      // read-only once-scan lease has settled as failed, allow retrying with a new attempt.
      if(previous.settled_at===null)fail('pending_original_scan')
      if(previous.occurrence_status!=='failed')fail('discovery_retry_not_allowed')
      if(d.prepare(activeSql).get(planId))fail('pending_original_scan')
    }
    let when=now
    while(d.prepare('SELECT 1 FROM discovery_occurrences WHERE plan_id=? AND scheduled_at_utc=?').get(planId,when))when++
    // A disabled parent satisfies the occurrence FK; it has no schedule or cursor.
    const scopeJson=JSON.stringify({scope,review:pin.review,epochs:pin.epochs,bindingRevision:pin.bindingRevision,session})
    if(!oldPlan)d.prepare(`INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,updated_at)
      VALUES(?, '一次性发现','inband_ssh',?,?,'','UTC','skip',0,?)`).run(planId,pin.connectionId,scopeJson,now)
    else d.prepare('UPDATE discovery_plans SET connection_id=?,scope_json=?,revision=revision+1,updated_at=? WHERE id=?').run(pin.connectionId,scopeJson,now,planId)
    const result=this.claim(d,d.prepare(planSql).get(planId)!,when,key,now)
    d.prepare("UPDATE tasks SET status='active',status_reason='running',updated_at=? WHERE id=?").run(now,taskId)
    return result
   })
   if(this.store.controlPlane?.role!=='ui')this.run(String(lease.lease_id),()=>this.dispatch(lease))
   return this.project(lease)
 }
 scanNow(input:ScanNowInput){
   if(input.planId?.startsWith('once:'))fail('one_time_discovery_only')
   if(!validId(input.planId)||!validId(input.requestKey)||input.requestKey.startsWith('schedule:'))fail('invalid_discovery_request')
   const now=this.time()
   const p=this.store.readTx(d=>d.prepare(planSql).get(input.planId))??fail('unknown_discovery_plan')
   const pre=this.store.readTx(d=>d.prepare('SELECT * FROM discovery_scan_leases WHERE request_key=?').get(input.requestKey))
   if(pre){if(pre.plan_id!==p.id)fail('discovery_request_key_conflict');return this.project(pre)}
   if(input.revision!==undefined&&input.revision!==p.revision)fail('revision_conflict')
   if(this.store.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')
   this.verifyPlan(p)
   const lease=this.store.writeTx(d=>{
     if(current(d).recovery_quarantine!==0)fail('quarantine_active')
     if(d.prepare(activeSql).get(input.planId))fail('pending_original_scan')
     let when=now
     while(d.prepare('SELECT 1 FROM discovery_occurrences WHERE plan_id=? AND scheduled_at_utc=?').get(input.planId,when))when++
     return this.claim(d,p,when,input.requestKey,now)
   })
   if(this.store.controlPlane?.role!=='ui')this.run(String(lease.lease_id),()=>this.dispatch(lease))
   return this.project(lease)
 }
 private claim(d:Tx,p:Row,when:number,key:string,now:number){
   const id=randomUUID(),binding=genericBinding(d,p)??planBinding(p),gen=current(d).recovery_generation!
   // Reconciliation may advance lease.generation. Preserve the original one
   // in the immutable local pin, never in the provider's request arguments.
   const native=!('selection' in binding)&&binding.kind==='inband_ssh'&&binding.scope.targets?.length===1&&isIP(binding.scope.targets[0]!)===4
   d.prepare('INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,binding_json) VALUES(?,?,?,?,1,?,?,?,?,?)').run(id,p.id!,key,gen,now+leaseMillis,binding.connectionId,binding.revision,when,JSON.stringify({...binding,planRevision:Number(p.revision),...(native?{originGeneration:gen}:{})}))
   d.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id) VALUES(?,?,'queued','pending_original_scan',?,?)").run(p.id!,when,now,id)
   return d.prepare(leaseSql).get(id)!
 }
 private run(id:string,fn:()=>Promise<void>){
   if(this.stopping.signal.aborted||this.replay.has(id))return
   const waiter=Promise.resolve().then(fn).finally(()=>this.replay.delete(id))
   this.replay.set(id,waiter)
   // Do not log raw exceptions (may include endpoints/arguments). Preserve a
   // sanitized error code instead of swallowing every failure behind one label.
   void waiter.catch(err=>this.report(new Error('discovery_background_error:'+sanitizeDiscoveryError(err))))
 }
 private settleTerminalOnceLease(d:Tx,lease:Row,now:number){
   const planId=String(lease.plan_id)
   if(!planId.startsWith('once:'))return false
   const taskId=planId.slice(5)
   const task=d.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)
   if(!task||!['cancelled','completed','failed'].includes(String(task.status)))return false
   const id=String(lease.lease_id),version=Number(lease.version)
   if(lease.submitted_at===null){
     const updated=d.prepare('UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0,coverage=NULL WHERE lease_id=? AND version=? AND submitted_at IS NULL AND settled_at IS NULL').run(now,id,version)
     if(updated.changes)d.prepare("UPDATE discovery_occurrences SET status='skipped',reason='task_terminal',finished_at=? WHERE lease_id=? AND status IN ('queued','running')").run(now,id)
   }else{
     const updated=d.prepare('UPDATE discovery_scan_leases SET settled_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL').run(now,id,version)
     if(updated.changes)d.prepare("UPDATE discovery_occurrences SET status='skipped',reason='task_terminal',finished_at=? WHERE lease_id=? AND status IN ('queued','running')").run(now,id)
   }
   this.preSendRetries.delete(id)
   return true
 }
 private async dispatch(lease:Row){
   const id=String(lease.lease_id),version=Number(lease.version),signal=this.stopping.signal
   if(signal.aborted)return
   if(this.store.controlPlane?.role==='ui')throw Error('control_plane_daemon_required')
   if(!this.store.writeTx(d=>{
     const live=d.prepare(leaseSql).get(id)
     if(!live||live.version!==version||live.settled_at!==null)return false
     if(this.settleTerminalOnceLease(d,live,this.time()))return false
     return d.prepare(`UPDATE discovery_occurrences SET status='running' WHERE lease_id=? AND status='queued'
       AND EXISTS(SELECT 1 FROM discovery_scan_leases l JOIN runtime_state s ON s.singleton=1
         WHERE l.lease_id=? AND l.version=? AND l.generation=s.recovery_generation AND s.recovery_quarantine=0 AND l.settled_at IS NULL)`).run(id,id,version).changes>0
   }))return
   const generic=JSON.parse(String(lease.binding_json)) as Partial<ThirdPartyBinding>
   if(generic.selection)return this.dispatchGeneric(lease,generic as ThirdPartyBinding,false)
   try{
     const result=await this.provider.dispatchDiscoveryLease(id,version,signal)
     const remote=remoteDiscoveryId(result.task_id)
     if(!remote)fail('incomplete_discovery_acceptance')
     this.preSendRetries.delete(id)
     this.store.writeTx(d=>d.prepare('UPDATE discovery_scan_leases SET remote_scan_id=? WHERE lease_id=? AND version=? AND settled_at IS NULL AND remote_scan_id IS NULL').run(remote!,id,version))
     await this.observe(id,version)
   }catch(error){
     const code=sanitizeDiscoveryError(error)
     const now=this.time()
     const snap=this.store.readTx(d=>d.prepare(leaseSql).get(id))
     if(!snap||snap.settled_at!==null||Number(snap.version)!==version){
       this.preSendRetries.delete(id)
       return
     }
     // Positive local proof the request never crossed the network boundary:
     // submitted_at IS NULL must NEVER enter outcome_unknown=1 polling loops.
     if(snap.submitted_at===null){
       if(error instanceof Error&&error.message==='discovery_claim_not_current'){
         this.preSendRetries.delete(id)
         const closed=this.store.writeTx(d=>{
           const update=d.prepare('UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0,coverage=NULL WHERE lease_id=? AND version=? AND submitted_at IS NULL AND settled_at IS NULL').run(now,id,version)
           if(update.changes)d.prepare("UPDATE discovery_occurrences SET status='skipped',reason='review_superseded',finished_at=? WHERE lease_id=?").run(now,id)
           return !!update.changes
         })
         if(closed)return
       }
       const closedTerminal=this.store.writeTx(d=>{
         const live=d.prepare(leaseSql).get(id)
         if(!live||live.settled_at!==null||Number(live.version)!==version)return true
         return this.settleTerminalOnceLease(d,live,now)
       })
       if(closedTerminal)return
       const isDrift=error instanceof Error&&driftCodes.test(error.message)
       if(isDrift)this.store.writeTx(d=>{
         this.updateNativeReview(d,String(lease.plan_id),Number(generic.planRevision),Number(lease.generation),false,true)
       })
       // During recovery quarantine, retain legacy unresolved leases as unknown
       // instead of settling them away while the principal/connection is suspended.
       const quarantined=this.store.readTx(d=>current(d).recovery_quarantine!==0)
       if(quarantined){
         this.preSendRetries.delete(id)
         this.unknown(id,version,code)
         return
       }
       const prev=this.preSendRetries.get(id)?.attempts??0
       const retryable=!isDrift&&!nonRetryablePreSendCodes.test(code)&&prev<maxPreSendRetries
       if(retryable){
         const nextAttempts=prev+1
         this.preSendRetries.set(id,{attempts:nextAttempts,nextAt:now+preSendBackoffBaseMillis*nextAttempts})
         this.store.writeTx(d=>{
           const stillUnsent=d.prepare('SELECT 1 FROM discovery_scan_leases WHERE lease_id=? AND version=? AND submitted_at IS NULL AND settled_at IS NULL').get(id,version)
           if(stillUnsent)d.prepare("UPDATE discovery_occurrences SET status='queued',reason=? WHERE lease_id=? AND status IN ('queued','running')").run(code,id)
         })
         return
       }
       this.preSendRetries.delete(id)
       this.store.writeTx(d=>{
         const update=d.prepare('UPDATE discovery_scan_leases SET settled_at=?,outcome_unknown=0,coverage=NULL WHERE lease_id=? AND version=? AND submitted_at IS NULL AND settled_at IS NULL').run(now,id,version)
         if(update.changes)d.prepare("UPDATE discovery_occurrences SET status='failed',reason=?,finished_at=? WHERE lease_id=?").run(code,now,id)
       })
       return
     }
     this.preSendRetries.delete(id)
     if(error instanceof Error&&driftCodes.test(error.message))this.store.writeTx(d=>{
       this.updateNativeReview(d,String(lease.plan_id),Number(generic.planRevision),Number(lease.generation),false,true)
     })
     this.unknown(id,version,code)
   }
 }
 private updateNativeReview(d:Tx,id:string,rev:number,generation:number,success:boolean,immediate=false){
   if(current(d).recovery_generation!==generation||current(d).recovery_quarantine!==0||d.prepare(planSql).get(id)?.revision!==rev||planRow(d,id))return
   const old=nativeReview(d,id)
   if(old?.review_state==='needs_review')return
   const count=success?0:Number(old?.failure_count??0)+1
   const reason=immediate?'mcp_plan_schema_changed':count>=2?'mcp_plan_provider_failed':null
   d.prepare(`INSERT INTO discovery_native_review VALUES(?,?,?,?) ON CONFLICT(plan_id) DO UPDATE SET
    failure_count=excluded.failure_count,review_state=excluded.review_state,review_reason=excluded.review_reason`).run(id,count,reason?'needs_review':'ready',reason)
   if(reason)notice(d,generation,id,'needs_review',reason,String(rev),this.time())
 }
 private reviewFailure(d:Tx,lease:Row,reason:string,immediate:boolean){
   // Only the same saved revision may be parked. An old callback may not
   // poison a concurrently edited/reviewed replacement.
   d.prepare(`UPDATE discovery_mcp_plans SET failure_count=failure_count+1,
    review_state=CASE WHEN ?=1 OR failure_count+1>=2 THEN 'needs_review' ELSE review_state END,
    review_reason=CASE WHEN ?=1 OR failure_count+1>=2 THEN ? ELSE review_reason END
    WHERE plan_id=? AND EXISTS(SELECT 1 FROM discovery_plans p WHERE p.id=discovery_mcp_plans.plan_id AND p.revision=?)`)
     .run(Number(immediate),Number(immediate),reason,lease.plan_id!,Number((JSON.parse(String(lease.binding_json)) as ThirdPartyBinding).planRevision))
   const current=planRow(d,String(lease.plan_id))
   if(current?.review_state==='needs_review')notice(d,Number(lease.generation),String(lease.plan_id),'needs_review',reason,
     String((JSON.parse(String(lease.binding_json)) as ThirdPartyBinding).planRevision),this.time())
 }
 private async dispatchGeneric(lease:Row,b:ThirdPartyBinding,lookup:boolean){
   const id=String(lease.lease_id),version=Number(lease.version),key=String(lease.request_key)
   // Without lookup, unresolved results remain unresolved. An expired worker
   // cannot construct replacement arguments or manufacture a completion.
   if(lookup&&!b.selection.statusTool)return this.unknown(id,version)
   const claims=()=>{
     this.store.writeTx(d=>{
       const rt=current(d),l=d.prepare(leaseSql).get(id)
       if(rt.recovery_quarantine!==0||l?.version!==version||l.settled_at!==null||l.generation!==rt.recovery_generation)
         fail('discovery_claim_not_current')
       if(lookup)return
       const p=d.prepare(planSql).get(lease.plan_id!),g=planRow(d,String(lease.plan_id))
       // A fresh schedule always starts after its edit. An already-due slot
       // carried across a rename must still match the same review at final CAS.
       if(p&&key.startsWith('schedule:')&&Number(lease.scheduled_at_utc)<=Number(p.updated_at)){
         const {cursorReview}=storedGenericScope(p)
         if(!cursorReview||cursorReview!==this.cursorReviewIn(d,String(p.id),b.revision,b.selection))
           fail('discovery_claim_not_current')
       }
       if(!p||p.revision!==b.planRevision||g?.review_state!=='ready'||p.connection_id!==b.connectionId||
          key.startsWith('schedule:')&&p.enabled!==1||
          !d.prepare('UPDATE discovery_scan_leases SET submitted_at=? WHERE lease_id=? AND submitted_at IS NULL').run(this.time(),id).changes)
         fail('discovery_claim_not_current')
     })
   }
   try{
     const {data,isError}=await this.provider.readPlannedTool(b.selection,'discovery',b.revision,bindingVars(b.scope,key),claims,this.stopping.signal,lookup)
     // A configured lookup speaks the explicit original-key envelope.
     // Never mistake a README/help response or 'not found' during eventual
     // consistency for the authoritative result of the pending scan.
     if(lookup&&(!record(data)||data.requestKey!==key||data.state!=='completed'||!Object.hasOwn(data,'result')))
       return this.unknown(id,version)
     if(!lookup&&!isError&&b.selection.statusTool){
       this.unknown(id,version)
       await this.dispatchGeneric(lease,b,true)
       return
     }
     const now=this.time()
     this.store.writeTx(d=>{
      const l=d.prepare(leaseSql).get(id),rt=current(d)
      if(!l||l.version!==version||l.settled_at!==null||rt.recovery_quarantine!==0||l.generation!==rt.recovery_generation)throw Error('stale_discovery_lease')
      if(isError)this.reviewFailure(d,l,'mcp_plan_provider_failed',false)
      else{
       const payload=JSON.stringify(lookup?(data as Record<string,PlanJson>).result:data)
       d.prepare('INSERT INTO discovery_mcp_results(lease_id,generation,payload_json,payload_sha256,created_at) VALUES(?,?,?,?,?)').run(id,l.generation!,payload,hash(payload),now)
       d.prepare('UPDATE discovery_mcp_plans SET failure_count=0 WHERE plan_id=?').run(l.plan_id!)
       notice(d,Number(l.generation),String(l.plan_id),'mapping',id,id,now)
      }
      d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=0,settled_at=?,remote_scan_id=? WHERE lease_id=? AND version=?')
       .run(now,'review:'+id,id,version)
      d.prepare("UPDATE discovery_occurrences SET status=?,reason=?,finished_at=? WHERE lease_id=?")
       .run(isError?'failed':'completed',isError?'mcp_plan_provider_failed':'mcp_mapping_required',now,id)
     })
   }catch(e){
     const reason=e instanceof Error?e.message:''
     const availability=driftCodes.test(reason)
     const now=this.time()
     const settled=this.store.writeTx(d=>{
       const l=d.prepare(leaseSql).get(id)
       if(!l||l.version!==version||l.settled_at!==null)return true
       if(reason!=='discovery_claim_not_current')this.reviewFailure(d,l,availability?'mcp_plan_schema_changed':'mcp_plan_provider_failed',availability)
       if(l.submitted_at!==null)return false // unknown sends are never reconstructed
       d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=0,settled_at=? WHERE lease_id=? AND version=?').run(now,id,version)
       d.prepare("UPDATE discovery_occurrences SET status='failed',reason=?,finished_at=? WHERE lease_id=?").run(availability?'mcp_plan_schema_changed':'mcp_plan_provider_failed',now,id)
       return true
     })
     if(!settled)this.unknown(id,version)
   }
 }
 /** Return only the redacted sealed payload for the active assistant. The
  * model must return an explicit evidence-bound draft, not device state. */
 mappingSource(leaseId:string){
   if(!validId(leaseId))return fail('invalid_discovery_request')
   return this.store.readTx(d=>{
     const state=current(d)
     const row=d.prepare('SELECT * FROM discovery_mcp_results WHERE lease_id=? AND generation=? AND pending=1').get(leaseId,state.recovery_generation!)
     if(!row||state.recovery_quarantine!==0)return fail('mcp_mapping_unavailable')
     return {leaseId,sha256:String(row.payload_sha256),data:JSON.parse(String(row.payload_json)) as PlanJson}
   })
 }
 mapCandidates(leaseId:string,sha256:string,proposed:unknown){
   if(!validId(leaseId)||!grant(sha256)||!Array.isArray(proposed)||!proposed.length||proposed.length>2000)fail('invalid_mcp_mapping')
   const now=this.time()
   return this.store.writeTx(d=>{
     const state=current(d),l=d.prepare(leaseSql).get(leaseId)
     const r=d.prepare('SELECT * FROM discovery_mcp_results WHERE lease_id=? AND generation=? AND pending=1').get(leaseId,state.recovery_generation!)
     if(!l||!r||state.recovery_quarantine!==0||r.payload_sha256!==sha256||hash(String(r.payload_json))!==sha256)throw Error('mcp_mapping_unavailable')
     const b=JSON.parse(String(l.binding_json)) as ThirdPartyBinding
     const payload=JSON.parse(String(r.payload_json)) as PlanJson
     const rows:Set<PlanJson>[]=[]
     const collect=(v:PlanJson)=>{
       if(Array.isArray(v)){for(const x of v)collect(x);return}
       if(v!==null&&typeof v==='object'){
        const list=Object.values(v)
        rows.push(new Set(list.filter(i=>typeof i==='string')))
        for(const x of list)collect(x)
       }
     }
     collect(payload)
     const channel=b.kind==='outband_redfish'?'outband_redfish':'inband_ssh'
     const observations=(proposed as unknown[]).map((x):DiscoverySample=>{
       if(!record(x)||Object.keys(x).some(k=>!['hostname','address','serial','kind'].includes(k))||
        !(x.kind==='node'||x.kind==='switch')||typeof x.address!=='string'||!isIP(x.address)||
        x.hostname!==undefined&&typeof x.hostname!=='string'||typeof x.serial!=='string'||!canonicalSerial(x.serial)||
        !rows.some(fields=>fields.has(x.address as string)&&fields.has(x.serial as string)&&(x.hostname===undefined||fields.has(x.hostname as string))))return fail('mcp_mapping_not_in_evidence')
       if(!discoveryAddressInScope(b.scope,x.address,typeof x.hostname==='string'?x.hostname:undefined))fail('mcp_mapping_outside_scope')
       return {channel,sourceKey:'mcp:'+b.connectionId,sampledAt:Number(r.created_at),address:x.address,serial:x.serial,kind:x.kind,
        ...(typeof x.hostname==='string'?{hostname:x.hostname}:{})}
     })
     const out=this.identity.ingestIn(d,{batchId:leaseId,observations,receivedAt:now,allowEnrichment:false})
     d.prepare('UPDATE discovery_mcp_results SET pending=0,mapped_at=? WHERE lease_id=? AND pending=1').run(now,leaseId)
     d.prepare('UPDATE discovery_occurrences SET reason=NULL,observation_count=? WHERE lease_id=?').run(out.observationCount,leaseId)
     return {batchId:leaseId,observationCount:out.observationCount}
   })
 }
 private unknown(id:string,version:number,reason='pending_original_scan'){
   const now=this.time()
   this.store.writeTx(d=>{
     const touched=d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=1,coverage=NULL,lease_expires_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL').run(now+leaseMillis,id,version)
     if(touched.changes)d.prepare("UPDATE discovery_occurrences SET reason=?,status='running' WHERE lease_id=? AND status IN ('running','queued')").run(reason,id)
   })
 }
 private async observe(id:string,version:number){
   const signal=this.stopping.signal;if(signal.aborted)return
   const l=this.store.readTx(d=>d.prepare(leaseSql).get(id));if(!l||l.version!==version||l.settled_at!==null)return
   const generic=JSON.parse(String(l.binding_json)) as Partial<ThirdPartyBinding>
   if(generic.selection)return this.dispatchGeneric(l,generic as ThirdPartyBinding,true)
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
         if(i>=512||!finite(next)||next<1)fail('invalid_discovery_cursor')
         const page=await this.provider.observeDiscoveryLease(id,version,next as number,signal)
         if(page.task_id!==job||taskState(page.state)!==state||!Array.isArray(page.events)||events.length+page.events.length>65536)fail('invalid_discovery_event_page')
         events.push(...page.events as unknown[])
         if(page.terminal===true)break
         const cursor=page.next_seq
         if(!finite(cursor)||cursor<=Number(next))fail('invalid_discovery_cursor')
         next=cursor
       }
     }
     const targets=generic.scope?.targets
     const batch=generic.kind==='inband_ssh'&&String(l.request_key).startsWith('reviewed-plan:')&&Array.isArray(targets)&&targets.length>1
     const once=String(l.request_key).startsWith('once:')
     const receipt=batch?reviewedBatchReceipt(events,state,String(l.provider_id),id,job!,targets):
       discoveryReceipt(events,state,String(l.provider_id),id)
     if(once&&(!targets||receipt.observations.some(o=>!discoveryAddressInScope({targets},o.address??'',o.hostname,o.target))))fail('discovery_scope_mismatch')
     const now=this.time()
     this.store.writeTx(d=>{
       const snapshot=d.prepare(leaseSql).get(id)
       if(!snapshot||snapshot.version!==version||snapshot.remote_scan_id!==job||snapshot.settled_at!==null)fail('stale_discovery_lease')
       const runtime=current(d)
       if(batch&&snapshot!.binding_json!==l.binding_json)fail('discovery_scope_mismatch')
       const registered=this.identity.ingestIn(d,{batchId:id,observations:receipt.observations,receivedAt:now,allowEnrichment:!once&&runtime.recovery_quarantine===0&&runtime.recovery_generation===l.generation})
       this.updateNativeReview(d,String(l.plan_id),Number(generic.planRevision),Number(l.generation),receipt.success)
       d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=0,coverage=?,settled_at=? WHERE lease_id=? AND version=?').run(receipt.coverage===null?null:receipt.coverage*100,now,id,version)
       d.prepare('UPDATE discovery_occurrences SET status=?,reason=?,observation_count=?,finished_at=? WHERE lease_id=?').run(receipt.success?'completed':'failed',receipt.reason,registered.observationCount,now,id)
       if(once&&runtime.recovery_generation===l.generation&&runtime.recovery_quarantine===0){
         const taskId=String(l.plan_id).startsWith('once:')?String(l.plan_id).slice(5):String(l.request_key).slice(5)
         const activeWorker=d.prepare("SELECT 1 FROM task_runs WHERE task_id=? AND state IN ('queued','running','result_pending') LIMIT 1").get(taskId)
         if(!activeWorker){
           const updated=d.prepare("UPDATE tasks SET status=?,status_reason=?,updated_at=? WHERE id=? AND status='active' AND control_intent='run'").run(receipt.success?'waiting_user':'interrupted',receipt.success?'discovery_result':'run_failed',now,taskId)
           if(updated.changes)projectRunIn(d,taskId,(receipt.success?receipt.reason==='partial_results'?'部分目标发现成功':'已收到发现结果':'远端发现未成功')+`，共 ${registered.observationCount} 条观察记录。未自动纳管。`,now)
         }
       }
       if(Object.hasOwn(generic,'originGeneration'))retainNativeReceiptIn(d,id,events,state)
     })
   }catch(e){
     const code=e instanceof Error?e.message:'discovery_observe_failed'
     if(driftCodes.test(code))this.store.writeTx(d=>this.updateNativeReview(d,String(l.plan_id),Number(generic.planRevision),Number(l.generation),false,true))
     const once=String(l.request_key).startsWith('once:')
     const terminalReceiptErrors=new Set(['discovery_scope_mismatch','incomplete_discovery_receipt','incomplete_discovery_coverage','invalid_discovery_cursor','invalid_discovery_event_page'])
     if(once&&terminalReceiptErrors.has(code)){
       const now=this.time()
       this.store.writeTx(d=>{
         const closed=d.prepare('UPDATE discovery_scan_leases SET outcome_unknown=0,coverage=NULL,settled_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL').run(now,id,version)
         if(closed.changes)d.prepare("UPDATE discovery_occurrences SET status='failed',reason=?,finished_at=? WHERE lease_id=? AND status IN ('queued','running')").run(code,now,id)
       })
       this.preSendRetries.delete(id)
       return
     }
     this.unknown(id,version,code==='discovery_scope_mismatch'?code:undefined)
   }
 }
 /** Eligible after an original worker's 30-second lease; take over for read-only lookup, not dispatch. */
 reconcilePending(now=this.time()){
   if(this.store.controlPlane?.role==='ui'||this.stopping.signal.aborted)return
   const eligible=this.store.readTx(d=>d.prepare(`SELECT * FROM discovery_scan_leases l WHERE settled_at IS NULL
     AND lease_expires_at<=? AND provider_id IS NOT NULL AND NOT (? AND submitted_at IS NULL
       AND generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1) AND EXISTS(
        SELECT 1 FROM discovery_occurrences o WHERE o.lease_id=l.lease_id AND o.status='queued'))
     ORDER BY lease_expires_at LIMIT 50`).all(now,Number(this.store.controlPlane?.role!=='ui')))
   for(const l of eligible){
     const id=String(l.lease_id);if(this.replay.has(id))continue
     const stopped=this.store.writeTx(d=>{
       const live=d.prepare(leaseSql).get(id)
       if(!live||live.settled_at!==null)return true
       if(this.settleTerminalOnceLease(d,live,now))return true
       if(current(d).recovery_quarantine===0&&(Number(live.version)>=maxReconcileVersions||(Number(live.version)>=2&&now-Number(live.scheduled_at_utc)>=maxReconcileMillis))){
         const closed=d.prepare('UPDATE discovery_scan_leases SET settled_at=? WHERE lease_id=? AND version=? AND settled_at IS NULL').run(now,id,live.version!)
         if(closed.changes)d.prepare("UPDATE discovery_occurrences SET status='failed',reason=COALESCE(NULLIF(NULLIF(reason,''),'pending_original_scan'),'reconcile_timeout'),finished_at=? WHERE lease_id=? AND status IN ('queued','running')").run(now,id)
         this.preSendRetries.delete(id)
         return true
       }
       return false
     })
     if(stopped)continue
     const v=this.store.writeTx(d=>{
       const r=d.prepare('UPDATE discovery_scan_leases SET lease_expires_at=?,version=version+1,generation=? WHERE lease_id=? AND version=? AND settled_at IS NULL AND lease_expires_at<=?').run(now+leaseMillis,current(d).recovery_generation!,id,l.version!,now)
       return r.changes?Number(l.version)+1:undefined
     })
     if(v!==undefined)this.run(id,()=>this.observe(id,v))
   }
 }
 tick(now=this.time()){
   if(this.store.controlPlane?.role==='ui'||!finite(now)||this.stopping.signal.aborted)return
   // queued + never submitted is positive local proof of no send; running/unknown follows only the original-key lookup.
   const pending=this.store.readTx(d=>d.prepare(`SELECT l.* FROM discovery_scan_leases l
     JOIN discovery_occurrences o USING(lease_id) JOIN runtime_state r ON r.singleton=1
     WHERE o.status='queued' AND l.submitted_at IS NULL AND l.settled_at IS NULL AND r.recovery_quarantine=0
     AND l.generation=r.recovery_generation ORDER BY o.started_at LIMIT 50`).all())
   for(const l of pending){
     const id=String(l.lease_id)
     const closedTerminal=this.store.writeTx(d=>{
       const live=d.prepare(leaseSql).get(id)
       return live?this.settleTerminalOnceLease(d,live,now):true
     })
     if(closedTerminal)continue
     const retry=this.preSendRetries.get(id)
     if(retry&&now<retry.nextAt)continue
     this.run(id,()=>this.dispatch(l))
   }
   this.reconcilePending(now)
   const list=this.store.readTx(d=>d.prepare('SELECT * FROM discovery_plans WHERE enabled=1 AND cursor_at_utc IS NOT NULL AND cursor_at_utc<=? ORDER BY cursor_at_utc,id LIMIT 100').all(now))
   for(const p of list){
     const id=String(p.id),first=Number(p.cursor_at_utc),rule=cron(id,String(p.cron_expr),String(p.timezone),first-60_000)
     const resolved=resolveCronOccurrence({...rule,scheduledAt:new Date(first).toISOString()},now)
     const last=Date.parse(resolved.occurrenceAt)
     let source=true
     try{this.verifyPlan(p)}catch(e){
      source=false
      // Do not reparse a rejected envelope and starve unrelated plans.
      const generic=this.store.readTx(d=>planRow(d,id))
      if(e instanceof Error&&driftCodes.test(e.message))this.store.writeTx(d=>{
       if(Number(current(d).recovery_quarantine)!==0)return
       if(!generic){this.updateNativeReview(d,id,Number(p.revision),Number(current(d).recovery_generation),false,true);return}
       const changed=d.prepare(`UPDATE discovery_mcp_plans SET review_state='needs_review',review_reason='mcp_plan_schema_changed' WHERE plan_id=? AND
        EXISTS(SELECT 1 FROM discovery_plans p WHERE p.id=discovery_mcp_plans.plan_id AND p.revision=?)`).run(id,p.revision!)
       if(changed.changes)notice(d,Number(current(d).recovery_generation),id,'needs_review','mcp_plan_schema_changed',String(p.revision),now)
      })
     }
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
   if(this.store.controlPlane?.role==='ui'||this.timerActive||this.stopping.signal.aborted)return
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
    const planId=String(l.plan_id),requestKey=String(l.request_key)
    return {leaseId:String(l.lease_id),planId:String(l.plan_id),requestKey:String(l.request_key),remoteScanId:l.remote_scan_id,scheduledAt:Number(l.scheduled_at_utc),
      outcomeUnknown:l.outcome_unknown===1,coverage:l.coverage,settledAt:l.settled_at,state:l.settled_at!==null?'settled':l.outcome_unknown===1?'pending_original_scan':'running',
      ...(requestKey.startsWith('once:')?{attempt:onceAttemptOf(planId,requestKey)}:{})}
  }
 setupStatus(planId?:string){
   const p=this.store.readTx(d=>typeof planId==='string'?d.prepare(planSql).get(planId):d.prepare('SELECT * FROM discovery_plans WHERE enabled=1 ORDER BY updated_at DESC,id LIMIT 1').get())
   const state=(status:string,reason:string|null=null)=>({status,reason,planId:p?String(p.id):null,observationCount:0,outcomeUnknown:false,coverage:null as Row[string]})
   if(!p)return this.provider.discoveryCatalogAvailable()?state('no_active_plan'):state('source_unavailable')
   const snap=this.store.readTx(d=>d.prepare('SELECT o.*,l.outcome_unknown,l.coverage FROM discovery_occurrences o LEFT JOIN discovery_scan_leases l ON l.lease_id=o.lease_id WHERE o.plan_id=? ORDER BY o.scheduled_at_utc DESC LIMIT 1').get(p.id!))
   if(!snap||snap.status!=='skipped'){
     try{this.verifyPlan(p)}catch{if(!snap||!snap.outcome_unknown)return state('source_unavailable')}
   }
   if(p.enabled!==1&&(!snap||snap.status!=='skipped'))return state('no_active_plan')
   const projection=!snap||snap.status==='queued'||snap.status==='running'?'waiting_for_result':snap.status==='failed'?'run_failed':snap.status==='skipped'?'run_skipped':snap.observation_count?'observations_available':'no_observations'
   return {...state(projection,typeof snap?.reason==='string'?snap.reason:null),observationCount:Number(snap?.observation_count??0),outcomeUnknown:snap?.outcome_unknown===1,coverage:snap?.coverage??null}
 }
}
