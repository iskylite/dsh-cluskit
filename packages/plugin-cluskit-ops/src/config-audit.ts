import {createHash} from 'node:crypto'
import {canonicalMcpJson,mcpPlan,type McpPlan,type Gateway} from '@cluskit/plugin-ops-mcp'
import type {ActionTargetResolver,OpsStore} from '@cluskit/plugin-ops-store'
import {scopedReadError} from './serving-probe.ts'
import {ledgerActionTargets} from './action-targets.ts'
import {assessConfiguration,versionFields,type ConfigurationBaseline,type ConfigurationObservation} from './config-assessment.ts'

const contract='cluskit_configuration_versions_v1'
type GatewayRead=Pick<Gateway,'servingReadCatalogIn'|'readServingTool'>
export type ConfigReadPin={selection:McpPlan;revision:number;catalogDigest:string}
type AdmissionFence={validate:(tx:Tx)=>void;claim:()=>void}
type AuditInput={pin:ConfigReadPin;targetRefs:readonly string[];baseline?:ConfigurationBaseline;maxAgeMs:number}
type ReadScope={generation:number}&ReturnType<ActionTargetResolver>
type AuditReceipt={scopeDigest:string;generation:number;evaluatedAt:number
 failures:{objectRef:string;reason:'source_unavailable'|'receipt_unverified'}[]
 report:ReturnType<typeof assessConfiguration>}
export type RecordedInput=Omit<AuditInput,'baseline'>&{
 ownerId:string;requestKey:string;baselineRef:Pick<ConfigurationBaseline,'id'|'version'>
}
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
const stableId=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(v)
const digest=(v:unknown)=>createHash('sha256').update(canonicalMcpJson(v)).digest('hex')
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
function closedSchema(schema:unknown,fields:readonly string[]){
 if(!record(schema)||schema.type!=='object'||schema.additionalProperties!==false||!record(schema.properties)||!Array.isArray(schema.required)||
    Object.keys(schema.properties).length!==fields.length||fields.some(key=>!Object.hasOwn(schema.properties as object,key)||!(schema.required as unknown[]).includes(key)))
  throw Error('configuration_read_contract_unavailable')
 return schema.properties
}

/** Internal B03 read path. The control-plane caller supplies the trusted owner
 * identity; this is not itself an RPC, scheduler, or write-action admission. */
export class ConfigurationAudit {
 #inFlight=new Set<string>()
 constructor(readonly store:Pick<OpsStore,'readTx'|'writeTx'>,readonly gateway:GatewayRead,readonly now:()=>number=Date.now,readonly targets:ActionTargetResolver=ledgerActionTargets(now)){}
 pin(input:McpPlan,revision:number):ConfigReadPin{
  return this.store.readTx(tx=>this.readerIn(tx,input,revision).pin)
 }
 readerIn(tx:Tx,input:McpPlan,revision:number){
  const selection=mcpPlan(input)
  if(selection.statusTool||!Number.isSafeInteger(revision)||revision<1||
     canonicalMcpJson(selection.argsTemplate)!==canonicalMcpJson({nodes:{$cluskit:'targetsCsv'},sync:true}))throw Error('configuration_read_scope_unavailable')
  const catalog=this.gateway.servingReadCatalogIn(tx,selection,revision)
  const fields=closedSchema(catalog.outputSchema,['contract','objectRef','physicalKey','observedAt','versions'])
  const fieldTypes={contract:'string',objectRef:'string',physicalKey:'string',observedAt:'integer'}
  if(Object.entries(fieldTypes).some(([key,type])=>!record(fields[key])||(fields[key] as Record<string,unknown>).type!==type)||
     (fields.contract as Record<string,unknown>).const!==contract||
     !record(fields.versions)||fields.versions.type!=='object'||fields.versions.additionalProperties!==false||!record(fields.versions.properties)||
     !Object.keys(fields.versions.properties).length||Object.entries(fields.versions.properties).some(([k,v])=>!versionFields.includes(k as typeof versionFields[number])||!record(v)||v.type!=='string'))
   throw Error('configuration_read_contract_unavailable')
  return {pin:{selection,revision,catalogDigest:digest(catalog)},fields:Object.keys(fields.versions.properties)}
 }
 #scope(tx:Tx,pin:ConfigReadPin,refs:readonly string[]):ReadScope{
  const runtime=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
  if(!runtime||runtime.recovery_quarantine!==0)throw Error('configuration_read_quarantined')
  const catalog=this.gateway.servingReadCatalogIn(tx,pin.selection,pin.revision)
  if(digest(catalog)!==pin.catalogDigest)throw Error('configuration_read_binding_changed')
  return {generation:Number(runtime.recovery_generation),...this.targets(tx,refs)}
 }
 /** Immutable publication; existing versions cannot be edited or replaced. */
 publishBaseline(ownerId:string,input:ConfigurationBaseline){
  if(!stableId(ownerId))throw Error('invalid_configuration_owner')
  const baseline={id:input.id,version:input.version,expected:structuredClone(input.expected)},now=this.now()
  assessConfiguration({targets:[{objectRef:'validation',physicalKey:'validation',configurationRevision:'validation'}],topologyRevision:1,baseline,observations:[],now,maxAgeMs:1})
  const expected=canonicalMcpJson(baseline.expected)
  return this.store.writeTx(tx=>{
   const prior=tx.prepare('SELECT expected_json,published_at FROM configuration_baselines WHERE owner_id=? AND baseline_id=? AND version=?').get(ownerId,baseline.id,baseline.version)
   if(prior){
    if(prior.expected_json!==expected)throw Error('configuration_baseline_version_conflict')
    return {...baseline,publishedAt:Number(prior.published_at)}
   }
   const head=Number(tx.prepare('SELECT max(version) AS v FROM configuration_baselines WHERE owner_id=? AND baseline_id=?').get(ownerId,baseline.id)?.v??0)
   if(baseline.version<=head)throw Error('configuration_baseline_version_stale')
   tx.prepare('INSERT INTO configuration_baselines VALUES(?,?,?,?,?)').run(ownerId,baseline.id,baseline.version,expected,now)
   return {...baseline,publishedAt:now}
  })
 }
 /** On replay return original evidence and separately say if it is usable now.
  * The remote read is outside SQLite; the final fence and append are atomic. */
 freeze(pin:ConfigReadPin,targetRefs:readonly string[]){
  return this.store.readTx(tx=>this.freezeIn(tx,pin,targetRefs))
 }
 freezeIn(tx:Tx,pin:ConfigReadPin,targetRefs:readonly string[]){
  const scope=this.#scope(tx,pin,targetRefs)
  return {generation:scope.generation,scopeDigest:digest(scope)}
 }
 receiptIn(tx:Tx,ownerId:string,requestKey:string){
  const row=tx.prepare('SELECT receipt_json FROM configuration_assessments WHERE owner_id=? AND request_key=?').get(ownerId,requestKey)
  return row?JSON.parse(String(row.receipt_json)) as AuditReceipt:null
 }
 /** Single read-only verdict for owner status, admission and idempotent replay.
  * A receipt is immutable; its eligibility is not. Never compose a new report
  * from unrelated keys, nor order observations by insert time or request id. */
 currentIn(tx:Tx,q:RecordedInput,receipt:AuditReceipt,scope:{generation:number;scopeDigest:string},now:number){
  const {ownerId,requestKey,baselineRef,maxAgeMs}=q,{report,evaluatedAt,scopeDigest,generation}=receipt
  if(scope.generation!==generation||scope.scopeDigest!==scopeDigest||!report.baseline||
    report.baseline.id!==baselineRef.id||report.baseline.version!==baselineRef.version||
    now<evaluatedAt||now-evaluatedAt>maxAgeMs||report.coverage.unknown!==0||report.compliant===null)return false
  const head=tx.prepare('SELECT max(version) AS v FROM configuration_baselines WHERE owner_id=? AND baseline_id=?')
   .get(ownerId,baselineRef.id)
  if(head?.v!==baselineRef.version)return false
  let oldest=evaluatedAt
  for(const row of report.rows)for(const cell of row.cells){
   if(!cell.evidence||cell.evidence.observedAt>evaluatedAt||now-cell.evidence.observedAt>maxAgeMs)return false
   oldest=Math.min(oldest,cell.evidence.observedAt)
  }
  // Every admitted observation was sampled at or before evaluation. Read
  // every overlapping receipt, in bounded pages, inside this same snapshot.
  const page=tx.prepare(`SELECT request_key,receipt_json FROM configuration_assessments
    WHERE owner_id=? AND baseline_id=? AND baseline_version=? AND generation=?
    AND evaluated_at>=? AND request_key<>? AND request_key>? ORDER BY request_key LIMIT 16`)
  let cursor=''
  for(;;){
   const rows=page.all(ownerId,baselineRef.id,baselineRef.version,generation,oldest,requestKey,cursor)
   for(const row of rows){
    cursor=String(row.request_key)
    const other=JSON.parse(String(row.receipt_json)) as AuditReceipt
    // A subset or superset has another scopeDigest. Its matching member
    // can veto, never supply a missing cell or make a whole group current.
    // The candidate itself must still match its full live scope above.
    if(other.report.topologyRevision!==report.topologyRevision)continue
    if(other.report.baseline?.digest!==report.baseline.digest)return false
    for(const target of other.report.rows){
     const mine=report.rows.find(r=>r.objectRef===target.objectRef&&r.physicalKey===target.physicalKey&&
      r.configurationRevision===target.configurationRevision)
     if(!mine)continue
     for(const incoming of target.cells){
      const prior=mine.cells.find(c=>c.field===incoming.field&&c.expected!==undefined)
      if(!prior?.evidence)continue
      const at=prior.evidence.observedAt
      if(incoming.evidence){
       const sample=incoming.evidence.observedAt
       if(sample>at||(sample===at&&incoming.observed!==prior.observed))return false
      }else if(incoming.expected===prior.expected&&incoming.state==='unknown'&&
       (incoming.reason==='field_missing'||incoming.reason==='stale'||incoming.reason==='not_observed'&&other.failures.some(f=>f.objectRef===target.objectRef))){
       // A stricter profile can mark a newer sample stale. Compare clocks
       // per member even when every requested field is unknown. For legacy
       // undated rows and failed reads the local evaluation is veto-only.
       const barrier=target.cells.find(c=>c.evidence)?.evidence?.observedAt??target.vetoObservedAt??other.evaluatedAt
       if(barrier>=at)return false
      }
     }
    }
   }
   if(rows.length<16)return true
  }
 }
 async runRecorded(q:RecordedInput,signal?:AbortSignal,expected?:{generation:number;scopeDigest:string},admission?:AdmissionFence){
  const {ownerId,requestKey}=q,{id,version}=q.baselineRef
  if(!stableId(ownerId)||!stableId(requestKey)||!stableId(id)||!Number.isSafeInteger(version)||version<1)throw Error('invalid_configuration_request')
  const input=structuredClone({pin:q.pin,targetRefs:[...q.targetRefs],maxAgeMs:q.maxAgeMs})
  const intent=digest({id,version,...input}),flight=digest([ownerId,requestKey])
  const lookup=(tx:Tx)=>{
   const row=tx.prepare('SELECT intent_digest,receipt_json FROM configuration_assessments WHERE owner_id=? AND request_key=?').get(ownerId,requestKey)
   if(!row)return
   if(row.intent_digest!==intent)throw Error('configuration_request_key_conflict')
   return JSON.parse(String(row.receipt_json)) as AuditReceipt
  }
  const active=(tx:Tx)=>Number(tx.prepare('SELECT max(version) AS v FROM configuration_baselines WHERE owner_id=? AND baseline_id=?').get(ownerId,id)?.v??0)===version
  const present=(tx:Tx,receipt:AuditReceipt,replayed:boolean)=>{
   let current=false
   try{current=this.currentIn(tx,{ownerId,requestKey,baselineRef:{id,version},...input},receipt,this.freezeIn(tx,input.pin,input.targetRefs),this.now())}
   catch{/* Preserve the original result as history when scope or evidence cannot be confirmed. */}
   return {receipt,replayed,current,compliant:current?receipt.report.compliant:null}
  }
  signal?.throwIfAborted()
  const read=this.store.readTx(tx=>{
   const receipt=lookup(tx)
   if(receipt)return {existing:present(tx,receipt,true)} as const
   const row=tx.prepare('SELECT expected_json FROM configuration_baselines WHERE owner_id=? AND baseline_id=? AND version=?').get(ownerId,id,version)
   if(!row||!active(tx))throw Error('configuration_baseline_unavailable')
   return {baseline:{id,version,expected:JSON.parse(String(row.expected_json)) as ConfigurationBaseline['expected']}} as const
  })
  if(read.existing)return read.existing
  if(this.#inFlight.has(flight))throw Error('configuration_request_in_progress')
  this.#inFlight.add(flight)
  try{
   const receipt=await this.run({...input,baseline:read.baseline},signal,expected,tx=>{admission?.validate(tx);if(!active(tx))throw Error('configuration_baseline_unavailable')},undefined,admission?.claim)
   signal?.throwIfAborted()
   return this.store.writeTx(tx=>{
    const existing=lookup(tx)
    if(existing)return present(tx,existing,true)
    admission?.validate(tx)
    if(!active(tx)||digest(this.#scope(tx,input.pin,input.targetRefs))!==receipt.scopeDigest)throw Error('configuration_read_scope_changed')
    tx.prepare('INSERT INTO configuration_assessments VALUES(?,?,?,?,?,?,?,?,?)').run(ownerId,requestKey,intent,id,version,receipt.scopeDigest,receipt.generation,receipt.evaluatedAt,canonicalMcpJson(receipt))
    return present(tx,receipt,false)
   })
  }finally{this.#inFlight.delete(flight)}
 }
 async run(q:AuditInput,signal?:AbortSignal,expected?:{generation:number;scopeDigest:string},guardIn?:(tx:Tx)=>void,externalFence?:()=>void,claim?:()=>void,
  postcheck?:(fact:{kind:'unavailable'}|{kind:'observed';observedAt:number;receiptDigest:string})=>void):Promise<AuditReceipt>{
  const pin=this.pin(q.pin.selection,q.pin.revision)
  if(pin.catalogDigest!==q.pin.catalogDigest)throw Error('configuration_read_binding_changed')
  const targetRefs=[...q.targetRefs],maxAgeMs=q.maxAgeMs
  const readScope=()=>this.store.readTx(tx=>{guardIn?.(tx);return this.#scope(tx,pin,targetRefs)})
  const frozen=readScope(),scopeDigest=digest(frozen),fence=()=>{if(digest(readScope())!==scopeDigest)throw Error('configuration_read_scope_changed');externalFence?.()}
  if(expected&&(expected.generation!==frozen.generation||expected.scopeDigest!==scopeDigest))throw Error('configuration_read_scope_changed')
  const baseline=q.baseline?{baseline:structuredClone(q.baseline)}:{}
  // Validate operator inputs and the complete denominator before making calls.
  const targets=frozen.targets.map(({objectRef,physicalKey,configurationRevision})=>({objectRef,physicalKey,configurationRevision}))
  assessConfiguration({targets,topologyRevision:frozen.topologyRevision,...baseline,observations:[],now:this.now(),maxAgeMs})
  const observations:ConfigurationObservation[]=[]
  const failures:{objectRef:string;reason:'source_unavailable'|'receipt_unverified'}[]=[]
  for(const target of frozen.targets){
   signal?.throwIfAborted()
   fence()
   const address=record(target.snapshot)?target.snapshot.address:undefined
   if(typeof address!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/u.test(address))throw Error('configuration_read_scope_unavailable')
   const args={targets:[address],targetsCsv:address}
   let data:unknown
   try{
    const receipt=await this.gateway.readServingTool(pin.selection,pin.revision,args,()=>{fence();claim?.()},signal)
    data=receipt.isError?undefined:receipt.data
    if(postcheck&&scopedReadError(receipt,contract,target))postcheck({kind:'unavailable'})
   }catch(e){
    if(claim)throw e
    signal?.throwIfAborted()
    fence()
    failures.push({objectRef:target.objectRef,reason:'source_unavailable'})
    continue
   }
   fence()
   if(!record(data)||data.contract!==contract||data.objectRef!==target.objectRef||data.physicalKey!==target.physicalKey||typeof data.observedAt!=='number'||!record(data.versions)){
    failures.push({objectRef:target.objectRef,reason:'receipt_unverified'})
    continue
   }
   // A remote tool cannot attest our Ledger's configuration revision. The
   // pre/post scope fences bind the independent read to that local revision.
   const observation:ConfigurationObservation={objectRef:target.objectRef,physicalKey:target.physicalKey,configurationRevision:target.configurationRevision,sourceRef:pin.catalogDigest,receiptDigest:digest(data),observedAt:data.observedAt,versions:data.versions as ConfigurationObservation['versions']}
   try{assessConfiguration({targets:[target],topologyRevision:frozen.topologyRevision,...baseline,observations:[observation],now:this.now(),maxAgeMs})}
   catch{failures.push({objectRef:target.objectRef,reason:'receipt_unverified'});continue}
   observations.push(observation)
   // B04 needs the sealed observation time even if an expected field is
   // absent. Do not attach evidence to unknown cells in the B03 projection.
   postcheck?.({kind:'observed',observedAt:observation.observedAt,receiptDigest:observation.receiptDigest})
  }
  fence()
  const evaluatedAt=this.now()
  return {scopeDigest,generation:frozen.generation,evaluatedAt,failures,report:assessConfiguration({targets,topologyRevision:frozen.topologyRevision,...baseline,observations,now:evaluatedAt,maxAgeMs})}
 }
}
