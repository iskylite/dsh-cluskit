import {createHash, randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import {assertNoPhysicalHolds} from '@clusclaw/plugin-cluster-ledger'
import type {OpsStore} from '@clusclaw/plugin-ops-store'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Sql=Parameters<Parameters<Store['writeTx']>[0]>[0]
type Row=NonNullable<ReturnType<ReturnType<Sql['prepare']>['get']>>
type Health='healthy'|'unhealthy'|'unknown'
export interface IncidentNhcReceipt {evidenceId:string; requestKey:string; targetRef:string; health:Health}
export interface IncidentNhc {
  run(q:{targetRef:string;requestKey:string;expectedGeneration:number}):Promise<IncidentNhcReceipt>
  verify(d:Sql,q:{targetRef:string;requestKey:string;evidenceId:string;notBefore:number;now:number}):IncidentNhcReceipt
}
export interface StartIncident {targetRef:string;requestKey:string;expectedGeneration:number;taskId?:string;originalOperationId?:string}
export interface IncidentMutation {incidentId:string;requestKey:string;expectedRevision:number;expectedGeneration:number}
export interface IncidentNote extends IncidentMutation {note:string}
export interface AdvanceIncident extends IncidentNote {stepNo:2|3|5; observationIds?:string[]; confirmedHypothesisId?:string}
export interface IncidentHypothesis extends IncidentMutation {summary:string;supportingObservationIds:string[];counterObservationIds:string[]}
export interface IncidentReplacement extends IncidentNote {componentRef?:string}
export interface IncidentDetail {
  incidentId:string; taskId:string|null; targetRef:string; stepNo:number; observeOnly:true;
  partsReplaced:boolean; status:string; revision:number; updatedAt:number;
  nhcEvidenceId:string|null; readOnly:boolean; finalLifecycle:string|null; confirmedHypothesisId:string|null;
  steps:{stepNo:number;status:string;note:string|null;updatedAt:number}[];
  observationIds:string[];
  hypotheses:{hypothesisId:string;summary:string;supportingObservationIds:string[];counterObservationIds:string[];createdBy:string}[];
  rechecks:{attemptId:string;outcome:string;startedAt:number;settledAt:number|null;evidenceId:string|null}[];
}

type Command='create'|'hypothesis'|'observe'|'maintain'|'replace'|'recheck'|'close'
const RECHECK_TTL=120_000
const maintainable=['pending_review','pending_debug','debugging','pending_delivery','in_service','maintenance']
function fail(code:string):never{throw Error(code)}
function hash(v:unknown){return createHash('sha256').update(JSON.stringify(v)).digest('hex')}
function id(v:unknown){if(typeof v!=='string'||!/^[A-Za-z0-9_.:@/+\-]{1,250}$/u.test(v))fail('invalid_incident_reference');return v}
function text(v:unknown){if(typeof v!=='string'||v.trim().length===0||v.trim()!==v||v.length>2048||/[\u0000-\u001f\u007f]/u.test(v))fail('invalid_incident_note');return v}
function positive(v:unknown){if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1)fail('invalid_incident_revision');return v}
function ids(v:unknown){if(!Array.isArray(v)||v.length===0||v.length>64)fail('incident_evidence_required');const refs=v.map(id).sort();if(new Set(refs).size!==refs.length)fail('duplicate_incident_evidence');return refs}
function runtime(d:Sql,g:number){const r=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get();if(!r||r.recovery_generation!==g)fail('stale_recovery_generation');if(r.recovery_quarantine!==0)fail('recovery_quarantine')}
function head(d:Sql,i:string){return d.prepare('SELECT * FROM incidents WHERE incident_id=?').get(i)??fail('incident_not_found')}
function qualification(d:Sql,i:string){return d.prepare('SELECT * FROM incident_qualification WHERE incident_id=?').get(i)??fail('incident_history_read_only')}
function asset(d:Sql,t:string){return d.prepare('SELECT * FROM ops_assets WHERE object_ref=?').get(t)??fail('incident_target_not_found')}
function existing(d:Sql,key:string,action:Command,digest:string){
  const r=d.prepare('SELECT * FROM incident_commands WHERE request_key=?').get(key)
  if(r&&(r.action!==action||r.input_digest!==digest))fail('request_key_conflict')
  return r
}
function save(d:Sql,key:string,action:Command,i:string,digest:string,rev:number,gen:number,details:unknown,at:number){
  d.prepare('INSERT INTO incident_commands(request_key,incident_id,action,input_digest,revision,generation,detail_json,saved_at) VALUES(?,?,?,?,?,?,?,?)')
  .run(key,i,action,digest,rev,gen,JSON.stringify(details),at)
}
function requested(q:IncidentMutation){
  return {i:id(q.incidentId),key:id(q.requestKey),rev:positive(q.expectedRevision),gen:positive(q.expectedGeneration)}
}
type Fence=ReturnType<typeof requested>
function owned(d:Sql,{i,rev}:Fence,...steps:number[]){
  const h=head(d,i);if(h.revision!==rev)fail('stale_incident_revision')
  if(h.status==='closed'||!steps.includes(Number(h.current_step)))fail('incident_stage_out_of_order')
  const base=qualification(d,i)
  return {h,base,target:String(h.target_ref)}
}
function transition(d:Sql,input:{i:string;rev:number;step:number;status:string;now:number;evidence?:string;replaced?:true}){
  const {i,rev,step,status,now,evidence,replaced}=input
  if(d.prepare('UPDATE incidents SET revision=revision+1,current_step=?,status=?,updated_at=?,nhc_evidence_id=?,parts_replaced=CASE WHEN ?=1 THEN 1 ELSE parts_replaced END WHERE incident_id=? AND revision=?')
    .run(step,status,now,evidence??null,replaced?1:0,i,rev).changes!==1)fail('stale_incident_revision')
}
function step(d:Sql,i:string,n:number,status:string,now:number,note?:string){
  if(d.prepare("UPDATE incident_steps SET status=?,log_excerpt=CASE WHEN ?='pending' THEN NULL ELSE COALESCE(?,log_excerpt) END,updated_at=? WHERE incident_id=? AND step_no=?").run(status,status,note??null,now,i,n).changes!==1)fail('incident_step_unavailable')
}
function changeAsset(d:Sql,a:Row,expected:string,next:string,now:number){
  const t=String(a.object_ref)
  if(d.prepare('UPDATE ops_assets SET lifecycle_state=?,revision=revision+1,updated_at=? WHERE object_ref=? AND lifecycle_state=? AND revision=?')
    .run(next,now,t,expected,a.revision!).changes!==1)fail('incident_asset_changed')
  d.prepare('INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) SELECT ?,object_ref,lifecycle_state,health_state,?,? FROM ops_assets WHERE object_ref=?')
    .run(randomUUID(),now,now,t)
}
function observation(d:Sql,ref:string,target:string,now:number){
  if(!d.prepare('SELECT 1 FROM discovery_observations WHERE observation_id=? AND object_ref=? AND sampled_at<=? AND received_at<=? AND json_valid(payload_json)').get(ref,target,now,now))
    fail('incident_evidence_unbound')
}
function link(d:Sql,i:string,observations:readonly string[]){
  const insert=d.prepare('INSERT INTO incident_observation_links(incident_id,observation_id) VALUES(?,?) ON CONFLICT(incident_id,observation_id) DO NOTHING')
  for(const obs of observations)insert.run(i,obs)
}
function relatedOperation(d:Sql,o:string,t:string){
  if(!d.prepare("SELECT 1 FROM ops_operations o JOIN ops_hold_members m ON o.operation_id=m.operation_id WHERE o.operation_id=? AND o.kind='benchmark_run' AND m.object_ref=?")
    .get(o,t))fail('incident_operation_unbound')
}
function previousJobSettled(d:Sql,o:string|null,t:string){
  if(!o)return
  relatedOperation(d,o,t)
  if(!d.prepare(`SELECT 1 FROM ops_operations o JOIN ops_waits w ON w.operation_id=o.operation_id
     JOIN ops_hold_members m ON m.operation_id=o.operation_id JOIN ops_hold_releases l ON l.hold_id=m.hold_id
     WHERE o.operation_id=? AND o.effect_state IN ('completed','failed') AND w.closed_at IS NOT NULL AND m.object_ref=?`).get(o,t))
    fail('incident_original_operation_unsettled')
}
function independent(d:Sql,nhc:IncidentNhc,attempt:Row,e:string,t:string,now:number){
 const proof=nhc.verify(d,{targetRef:t,requestKey:String(attempt.request_key),evidenceId:e,notBefore:Number(attempt.started_at),now})
 if(proof.evidenceId!==e||proof.targetRef!==t||proof.requestKey!==attempt.request_key||proof.health!=='healthy')fail('independent_recheck_required')
 const record=d.prepare("SELECT checked_at FROM nhc_evidences WHERE evidence_id=? AND target_ref=? AND health='healthy' AND checked_at>=? AND checked_at<=? AND expires_at>?").get(e,t,attempt.started_at!,now,now)
 if(!record)fail('independent_recheck_required')
 return record
}
function needsPostReplacementObservation(d:Sql,t:string,replacedAt:unknown,checkedBy:number){
 if(typeof replacedAt!=='number')return
 // The independent probe must be matched to a *post-replacement* binding. A
 // copied serial, old cfg or operator label isn't a physical observation.
 const observed=d.prepare(`SELECT json_extract(payload_json,'$.address') AS address FROM discovery_observations
    WHERE object_ref=? AND channel='inband_ssh' AND sampled_at>? AND sampled_at<=? AND received_at<=?
    AND json_valid(payload_json)
    ORDER BY sampled_at DESC,received_at DESC,observation_id LIMIT 1`).get(t,replacedAt,checkedBy,checkedBy)
 if(typeof observed?.address!=='string'||isIP(observed.address)===0)fail('replacement_awaiting_identity_review')
}

export class Incidents {
 constructor(private readonly store:Store,private readonly nhc:IncidentNhc,private readonly now:()=>number=Date.now){}
 detail(incidentId:string){return this.store.readTx(d=>this.#detail(d,id(incidentId)))}
 #detail(d:Sql,i:string):IncidentDetail{
   const h=head(d,i),base=d.prepare('SELECT * FROM incident_qualification WHERE incident_id=?').get(i)
   return {incidentId:i,taskId:h.task_id as string|null,targetRef:String(h.target_ref),stepNo:Number(h.current_step),observeOnly:true,
    partsReplaced:h.parts_replaced===1,status:String(h.status),revision:Number(h.revision),updatedAt:Number(h.updated_at),
    nhcEvidenceId:h.nhc_evidence_id as string|null,readOnly:!base,
    finalLifecycle:h.status==='closed'?String(d.prepare("SELECT json_extract(detail_json,'$.lifecycle') AS state FROM incident_commands WHERE incident_id=? AND action='close'").get(i)?.state??'')||null:null,
    steps:d.prepare('SELECT step_no AS stepNo,status,log_excerpt AS note,updated_at AS updatedAt FROM incident_steps WHERE incident_id=? ORDER BY step_no').all(i).map(r=>({stepNo:Number(r.stepNo),status:String(r.status),note:r.note as string|null,updatedAt:Number(r.updatedAt)})),
    observationIds:d.prepare('SELECT observation_id FROM incident_observation_links WHERE incident_id=? ORDER BY observation_id').all(i).map(r=>String(r.observation_id)),
    hypotheses:d.prepare('SELECT * FROM incident_hypotheses WHERE incident_id=? ORDER BY created_at,hypothesis_id').all(i).map(r=>({
       hypothesisId:String(r.hypothesis_id),summary:String(r.summary),supportingObservationIds:JSON.parse(String(r.supporting_evidence_json)) as string[],
       counterObservationIds:JSON.parse(String(r.counter_evidence_json)) as string[],createdBy:String(r.created_by)})),
    confirmedHypothesisId:(base?.confirmed_hypothesis_id as string|null|undefined)??null,
    rechecks:d.prepare('SELECT attempt_id AS attemptId, outcome, started_at AS startedAt, settled_at AS settledAt,evidence_id AS evidenceId FROM incident_rechecks WHERE incident_id=? ORDER BY started_at,attempt_id').all(i).map(r=>({
      attemptId:String(r.attemptId),outcome:String(r.outcome),startedAt:Number(r.startedAt),
      settledAt:r.settledAt===null?null:Number(r.settledAt),evidenceId:r.evidenceId as string|null}))}
 }
 create(q:StartIncident){
   const t=id(q.targetRef),key=id(q.requestKey),gen=positive(q.expectedGeneration),task=q.taskId===undefined?null:id(q.taskId),
    op=q.originalOperationId===undefined?null:id(q.originalOperationId),digest=hash([t,key,gen,task,op])
   const i=this.store.writeTx(d=>{
     runtime(d,gen); const old=existing(d,key,'create',digest);if(old)return String(old.incident_id)
     const a=asset(d,t)
     if(!['node','switch'].includes(String(a.kind))||!maintainable.includes(String(a.lifecycle_state)))fail('incident_target_ineligible')
     if(d.prepare("SELECT 1 FROM incidents JOIN incident_qualification USING(incident_id) WHERE target_ref=? AND status<>'closed'").get(t))fail('incident_already_open')
     if(task&&!d.prepare("SELECT 1 FROM tasks WHERE id=? AND task_kind='incident'").get(task))fail('incident_task_unbound')
     if(op)relatedOperation(d,op,t)
     const i='incident:'+randomUUID(),now=this.now()
     d.prepare("INSERT INTO incidents(incident_id,task_id,target_ref,status,created_at,updated_at) VALUES(?,?,?,'open',?,?)").run(i,task,t,now,now)
     d.prepare('INSERT INTO incident_qualification(incident_id,original_operation_id) VALUES(?,?)').run(i,op)
     const insert=d.prepare('INSERT INTO incident_steps(incident_id,step_no,status,updated_at) VALUES(?,?,?,?)')
     for(let n=1;n<=5;n++)insert.run(i,n,n===1?'in_progress':'pending',now)
     save(d,key,'create',i,digest,1,gen,{targetRef:t,taskId:task,originalOperationId:op},now)
     return i
   })
   return this.detail(i)
 }
 // Hypothesis storage is not an action capability: it has no adjudication,
 // maintenance, execution or closure branch, even with source='model'.
 addHypothesis(q:IncidentHypothesis,source:'operator'|'model'='operator'){
   if(source!=='operator'&&source!=='model')fail('invalid_incident_actor')
   const f=requested(q),s=text(q.summary),support=ids(q.supportingObservationIds),counter=ids(q.counterObservationIds)
   if(support.some(ref=>counter.includes(ref)))fail('incident_evidence_not_distinct')
   const digest=hash([f,s,support,counter,source])
   this.store.writeTx(d=>{
     runtime(d,f.gen); if(existing(d,f.key,'hypothesis',digest))return
     const {h,target}=owned(d,f,2),now=this.now()
     for(const obs of [...support,...counter])observation(d,obs,target,now)
     link(d,f.i,[...support,...counter])
     const hypothesisId='hypothesis:'+randomUUID()
     d.prepare('INSERT INTO incident_hypotheses(hypothesis_id,incident_id,summary,supporting_evidence_json,counter_evidence_json,created_by,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(hypothesisId,f.i,s,JSON.stringify(support),JSON.stringify(counter),source,now)
     save(d,f.key,'hypothesis',f.i,digest,f.rev+1,f.gen,{hypothesisId},now)
     transition(d,{i:f.i,rev:f.rev,step:2,status:String(h.status),now})
   })
   return this.detail(f.i)
 }
 advance(q:AdvanceIncident){
   const f=requested(q),note=text(q.note),n=q.stepNo
   if(n!==2&&n!==3&&n!==5)fail('invalid_incident_step')
   if((q.observationIds!==undefined)!==(n===2)||(q.confirmedHypothesisId!==undefined)!==(n===3))fail('invalid_incident_evidence_input')
   const observations=n===2?ids(q.observationIds):[],hypothesis=n===3?id(q.confirmedHypothesisId):null
   const action=n===2?'observe':n===3?'maintain':'close',digest=hash([f,n,note,observations,hypothesis])
   this.store.writeTx(d=>{
    runtime(d,f.gen);if(existing(d,f.key,action,digest))return
    const {h,base,target}=owned(d,f,n===5?5:n-1),a=asset(d,target),now=this.now()
    if(n===2){
      for(const obs of observations)observation(d,obs,target,now)
      link(d,f.i,observations)
      save(d,f.key,action,f.i,digest,f.rev+1,f.gen,{observationIds:observations,note},now)
      step(d,f.i,1,'completed',now);step(d,f.i,2,'in_progress',now,note)
      transition(d,{i:f.i,rev:f.rev,step:2,status:'open',now})
      return
    }
    assertNoPhysicalHolds(d,target)
    previousJobSettled(d,base.original_operation_id as string|null,target)
    if(n===3){
      const selected=d.prepare('SELECT * FROM incident_hypotheses WHERE incident_id=? AND hypothesis_id=?').get(f.i,hypothesis)
      if(!selected)fail('incident_confirmed_hypothesis_required')
      const supporting=ids(JSON.parse(String(selected.supporting_evidence_json))),counter=ids(JSON.parse(String(selected.counter_evidence_json)))
      if(supporting.some(ref=>counter.includes(ref)))fail('incident_evidence_not_distinct')
      for(const obs of [...supporting,...counter])observation(d,obs,target,now)
      const state=String(a.lifecycle_state);if(!maintainable.includes(state))fail('incident_asset_changed')
      if(state!=='maintenance')changeAsset(d,a,state,'maintenance',now)
      d.prepare('UPDATE incident_qualification SET previous_state=?,maintained_at=?,confirmed_hypothesis_id=? WHERE incident_id=?').run(state,now,hypothesis,f.i)
      save(d,f.key,action,f.i,digest,f.rev+1,f.gen,{note,hypothesisId:hypothesis,stateBefore:state},now)
      step(d,f.i,2,'completed',now);step(d,f.i,3,'in_progress',now,note)
      transition(d,{i:f.i,rev:f.rev,step:3,status:'maintenance',now})
      return
    }
    const last=d.prepare("SELECT * FROM incident_rechecks WHERE attempt_id=? AND incident_id=? AND outcome='healthy'").get(base.recheck_attempt_id!,f.i)
    if(!last||last.generation!==f.gen||last.asset_revision!==a.revision||a.lifecycle_state!=='maintenance'||!h.nhc_evidence_id||h.nhc_evidence_id!==last.evidence_id)
      fail('independent_recheck_required')
    const proof=independent(d,this.nhc,last,String(h.nhc_evidence_id),target,now)
    needsPostReplacementObservation(d,target,base.replaced_at,Number(proof.checked_at))
    const lifecycle=h.parts_replaced===0&&base.previous_state==='in_service'?'in_service':'pending_review'
    save(d,f.key,action,f.i,digest,f.rev+1,f.gen,{note,lifecycle,evidenceId:h.nhc_evidence_id,attemptId:last.attempt_id},now)
    d.prepare('UPDATE incident_qualification SET closed_at=? WHERE incident_id=?').run(now,f.i)
    step(d,f.i,5,'completed',now,note)
    transition(d,{i:f.i,rev:f.rev,step:5,status:'closed',now,evidence:String(h.nhc_evidence_id)})
    changeAsset(d,a,'maintenance',lifecycle,now)
   })
   return this.detail(f.i)
 }
 recordReplacement(q:IncidentReplacement){
   const f=requested(q),note=text(q.note),component=q.componentRef===undefined?null:id(q.componentRef),digest=hash([f,note,component])
   this.store.writeTx(d=>{
    runtime(d,f.gen);if(existing(d,f.key,'replace',digest))return
    const {target}=owned(d,f,3,4,5),a=asset(d,target),now=this.now()
    if(a.lifecycle_state!=='maintenance')fail('incident_asset_changed')
    assertNoPhysicalHolds(d,target)
    if(component&&!d.prepare("SELECT 1 FROM asset_topology_relations r JOIN ops_assets x ON x.object_ref=r.child_ref WHERE r.relation_type='physical_component' AND r.parent_ref=? AND r.child_ref=? AND x.kind='accelerator'").get(target,component))fail('incident_component_unbound')
    const upstream=d.prepare(`WITH RECURSIVE affected(ref) AS (SELECT ? UNION SELECT r.parent_ref FROM asset_topology_relations r JOIN affected a
      ON r.child_ref=a.ref WHERE r.relation_category='membership')
      SELECT affected.ref,ops_assets.kind FROM affected JOIN ops_assets ON affected.ref=ops_assets.object_ref ORDER BY affected.ref`).all(target)
    const installed=component?[component]:d.prepare("SELECT child_ref FROM asset_topology_relations WHERE relation_type='physical_component' AND parent_ref=?").all(target).map(x=>String(x.child_ref))
    const affected=[...new Set([...upstream.map(x=>String(x.ref)),...installed])].sort()
    for(const ref of affected){
      d.prepare("INSERT INTO asset_drift_events(event_id,object_ref,cause,evidence_ref,observed_at,created_at) VALUES(?,?,'hardware_changed',?,?,?)").run(randomUUID(),ref,f.i,now,now)
      d.prepare("UPDATE benchmark_results SET applicability='review_required' WHERE object_ref=? AND applicability='current'").run(ref)
      d.prepare("UPDATE pod_deliveries SET stage='review_required',revision=revision+1 WHERE pod_ref=? AND stage IN ('accepted','activated')").run(ref)
    }
    for(const ref of [target,...installed]){
      d.prepare("UPDATE ops_assets SET health_state='unknown',health_sampled_at=?,revision=revision+1,updated_at=? WHERE object_ref=?").run(now,now,ref)
      d.prepare("INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) SELECT ?,object_ref,lifecycle_state,health_state,?,? FROM ops_assets WHERE object_ref=?").run(randomUUID(),now,now,ref)
    }
    d.prepare("UPDATE incident_rechecks SET outcome='superseded',settled_at=? WHERE incident_id=? AND outcome='running'").run(now,f.i)
    d.prepare('UPDATE incident_qualification SET replaced_at=?,recheck_attempt_id=NULL WHERE incident_id=?').run(now,f.i)
    save(d,f.key,'replace',f.i,digest,f.rev+1,f.gen,{note,componentRef:component,affected},now)
    step(d,f.i,3,'in_progress',now,note);step(d,f.i,4,'pending',now);step(d,f.i,5,'pending',now)
    transition(d,{i:f.i,rev:f.rev,step:3,status:'maintenance',now,replaced:true})
   })
   return this.detail(f.i)
 }
 async recheck(q:IncidentNote){
   const f=requested(q),note=text(q.note),digest=hash([f,note])
   const claim=this.store.writeTx(d=>{
    runtime(d,f.gen);if(existing(d,f.key,'recheck',digest))return null
    const {base,target}=owned(d,f,3,4,5),a=asset(d,target),now=this.now()
    if(a.lifecycle_state!=='maintenance')fail('incident_asset_changed')
    assertNoPhysicalHolds(d,target)
    previousJobSettled(d,base.original_operation_id as string|null,target)
    needsPostReplacementObservation(d,target,base.replaced_at,now)
    const running=d.prepare("SELECT * FROM incident_rechecks WHERE incident_id=? AND outcome='running'").get(f.i)
    if(running){
      if(running.generation===f.gen&&Number(running.expires_at)>now)fail('incident_recheck_already_running')
      d.prepare("UPDATE incident_rechecks SET outcome='superseded',settled_at=? WHERE attempt_id=? AND outcome='running'").run(now,running.attempt_id!)
    }
    const attempt='recheck:'+randomUUID(),rev=f.rev+1
    save(d,f.key,'recheck',f.i,digest,rev,f.gen,{note,attemptId:attempt},now)
    d.prepare("INSERT INTO incident_rechecks(attempt_id,incident_id,request_key,revision,generation,asset_revision,started_at,expires_at,outcome) VALUES(?,?,?,?,?,?,?,?,'running')")
     .run(attempt,f.i,f.key,rev,f.gen,a.revision!,now,now+RECHECK_TTL)
    d.prepare('UPDATE incident_qualification SET recheck_attempt_id=? WHERE incident_id=?').run(attempt,f.i)
    step(d,f.i,3,'completed',now);step(d,f.i,4,'in_progress',now,note);step(d,f.i,5,'pending',now)
    transition(d,{i:f.i,rev:f.rev,step:4,status:'recheck_pending',now})
    return {attempt,target,rev}
   })
   if(claim){
    let receipt:IncidentNhcReceipt|null=null
    try{receipt=await this.nhc.run({targetRef:claim.target,requestKey:f.key,expectedGeneration:f.gen})}catch{/* Never turn lack of read evidence into successful repair. */}
    this.store.writeTx(d=>{
      const attempt=d.prepare('SELECT * FROM incident_rechecks WHERE attempt_id=?').get(claim.attempt),now=this.now()
      if(!attempt||attempt.outcome!=='running')return
      const h=head(d,f.i),base=qualification(d,f.i),a=asset(d,claim.target)
      const r=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
      if(base.recheck_attempt_id!==claim.attempt||h.revision!==claim.rev||h.current_step!==4||r.recovery_generation!==f.gen||r.recovery_quarantine!==0){
        d.prepare("UPDATE incident_rechecks SET outcome='superseded',settled_at=? WHERE attempt_id=?").run(now,claim.attempt);return
      }
      let health:Health='unknown',evidenceId:string|null=null
      if(receipt&&receipt.targetRef===claim.target&&receipt.requestKey===f.key&&a.revision===attempt.asset_revision&&a.lifecycle_state==='maintenance'&&Number(attempt.expires_at)>now){
        try{
          const ref=id(receipt.evidenceId)
          if(receipt.health==='healthy'){
            assertNoPhysicalHolds(d,claim.target)
            const proof=independent(d,this.nhc,attempt,ref,claim.target,now)
            needsPostReplacementObservation(d,claim.target,base.replaced_at,Number(proof.checked_at))
            health='healthy';evidenceId=ref
          }else if(receipt.health==='unhealthy'){
            // Failure retains maintenance even without a receipt. Attach only a
            // persisted, same-target negative sample within this attempt.
            if(d.prepare(`SELECT 1 FROM nhc_evidences e JOIN nhc_evidence_bindings b USING(evidence_id)
             JOIN nhc_checks n ON n.check_id=b.check_id AND n.evidence_id=e.evidence_id
             WHERE e.evidence_id=? AND n.request_key=? AND n.generation=? AND e.target_ref=?
             AND e.health='unhealthy' AND e.checked_at>=? AND e.checked_at<=?`)
             .get(ref,f.key,f.gen,claim.target,attempt.started_at!,now))
              {health='unhealthy';evidenceId=ref}
          }
        }catch{/* Drift, uncertified, expired or unrelated receipt: keep maintenance. */}
      }
      d.prepare('UPDATE incident_rechecks SET outcome=?,evidence_id=?,settled_at=? WHERE attempt_id=? AND outcome=\'running\'').run(health,evidenceId,now,claim.attempt)
      step(d,f.i,4,health==='healthy'?'completed':'failed',now,health==='healthy'?'独立复检通过':health==='unhealthy'?'独立复检未通过':'未取得有效独立复检证据')
      if(health==='healthy')step(d,f.i,5,'in_progress',now)
      transition(d,{i:f.i,rev:claim.rev,step:health==='healthy'?5:4,status:'recheck_pending',now,...(evidenceId&&health==='healthy'?{evidence:evidenceId}:{})})
    })
   }
   return this.detail(f.i)
 }
}
