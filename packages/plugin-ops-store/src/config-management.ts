import {createHash,randomUUID} from 'node:crypto'
import type {OpsDatabase} from './db.ts'

type Store=Pick<OpsDatabase,'readTx'|'writeTx'>

/** Cluskit2-MCP configmgt 能力标注：只有 getter 的项为 check_only，带 setter 的项为 updatable。 */
export type ConfigCapability='check_only'|'updatable'
/** Cluskit2-MCP setter postaction 枚举（原样保留 REBOOT 语义）。 */
export type ConfigPostAction='NONE'|'RESET'|'REBOOT'
export type ConfigDomain='outband'|'inband'

export type ConfigItemKind='param'|'firmware'|'driver'|'package'
export interface ConfigBaselineEntry{
 domain:ConfigDomain
 group:string
 instance:string
 capability:ConfigCapability
 postaction:ConfigPostAction
 want:unknown
 note?:string
 itemKind?:ConfigItemKind
 packagePath?:string
}
const PARAM_ITEM_RE=/(ntp|snmp|clock|timezone|sysctl|ulimit|tuned|selinux)/iu
const PKG_ITEM_RE=/(fw|firmware|vbios|driver|drv|pciesw|pkg|package|rocm|cpld|bios_fw|bmc_fw|bios_version|bmc_version)/iu
export function inferConfigItemKind(entry:Pick<ConfigBaselineEntry,'group'|'instance'|'itemKind'>):ConfigItemKind{
 if(entry.itemKind)return entry.itemKind
 const key=`${entry.group}.${entry.instance}`
 if(/(driver|drv)/iu.test(key))return 'driver'
 if(/(pkg|package|rpm|deb|rocm)/iu.test(key))return 'package'
 if(PARAM_ITEM_RE.test(entry.instance)&&!PKG_ITEM_RE.test(entry.instance))return 'param'
 if(PKG_ITEM_RE.test(key))return 'firmware'
 return 'param'
}
export function isPackageRequiredConfigItem(entry:Pick<ConfigBaselineEntry,'group'|'instance'|'itemKind'>):boolean{
 return inferConfigItemKind(entry)!=='param'
}
export interface ConfigUpdatePrerequisiteResult{
 ok:boolean
 missingPackagePaths:string[]
 missingTargetValues:string[]
}
export function checkConfigUpdatePrerequisites(items:Array<Pick<ConfigBaselineEntry,'group'|'instance'|'itemKind'|'packagePath'|'want'>>):ConfigUpdatePrerequisiteResult{
 const missingPackagePaths:string[]=[]
 const missingTargetValues:string[]=[]
 for(const item of items){
  const key=`${item.group}.${item.instance}`
  if(isPackageRequiredConfigItem(item)){
   if(typeof item.packagePath!=='string'||!item.packagePath.trim())missingPackagePaths.push(key)
  }else{
   const emptyWant=item.want===undefined||item.want===null||(typeof item.want==='string'&&!item.want.trim())
   if(emptyWant)missingTargetValues.push(key)
  }
 }
 return {ok:missingPackagePaths.length===0&&missingTargetValues.length===0,missingPackagePaths,missingTargetValues}
}
export interface ConfigBaselineDefinition{
 schema:'cluskit2-config-baseline/v1'
 entries:ConfigBaselineEntry[]
}
export interface ConfigBaselineSpec{
 specId:string;version:number;name:string;description:string;model:'server'|'switch'
 status:'draft'|'published'|'archived';isDefault:boolean
 definition:ConfigBaselineDefinition;source:Record<string,unknown>
 createdAt:number;updatedAt:number;publishedAt:number|null
}
export interface DebugBundleTemplate{
 templateId:string;version:number;name:string;description:string
 status:'draft'|'published'|'archived';isDefault:boolean
 configBaselineSpecId:string;configBaselineVersion:number
 performanceBaseline:Record<string,unknown>;switches:Record<string,unknown>
 createdAt:number;updatedAt:number;publishedAt:number|null
}
export interface AssetDebugBinding{
 objectRef:string;templateId:string;templateVersion:number
 stageSwitches:Record<string,unknown>;overrides:Record<string,unknown>
 boundAt:number;updatedAt:number
}
export interface ConfigObservation{
 observationId:string;objectRef:string
 source:'umodel_cache'|'mcp_live'
 sampledAt:number;recordedAt:number
 state:'ok'|'partial'|'empty'|'error'
 values:Record<string,unknown>
 requestKey:string|null
}
export interface ConfigUpdateGate{
 gateId:string;objectRef:string;requestKey:string
 state:'previewed'|'approved'|'awaiting_reboot'|'verifying'|'verified'|'failed'|'cancelled'
 requiresReboot:boolean;preview:Record<string,unknown>
 createdAt:number;updatedAt:number
 approvedAt:number|null;rebootObservedAt:number|null;verifiedAt:number|null
 lastCheckAt:number|null;lastCheckReason:string|null
}

const isRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
export const configManagementDigest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,249}$/u.test(v)

/** Validate a Cluskit2-MCP-aligned baseline definition. No free-form scripts: only the
 * declared configmgt enumerations (domain/group/instance/capability/postaction) are accepted. */
export function validateConfigBaselineDefinition(v:unknown):ConfigBaselineDefinition{
 if(!isRecord(v)||v.schema!=='cluskit2-config-baseline/v1'||!Array.isArray(v.entries))throw Error('invalid_config_baseline_definition')
 for(const e of v.entries){
  if(!isRecord(e)||(e.domain!=='outband'&&e.domain!=='inband')||typeof e.group!=='string'||!e.group||typeof e.instance!=='string'||!e.instance||
   (e.capability!=='check_only'&&e.capability!=='updatable')||(e.postaction!=='NONE'&&e.postaction!=='RESET'&&e.postaction!=='REBOOT'))throw Error('invalid_config_baseline_definition')
  if(e.capability==='check_only'&&e.postaction==='REBOOT')throw Error('check_only_cannot_require_reboot')
  if(e.capability==='check_only'&&e.postaction==='RESET')throw Error('check_only_cannot_require_reset')
  if(e.itemKind!==undefined&&e.itemKind!=='param'&&e.itemKind!=='firmware'&&e.itemKind!=='driver'&&e.itemKind!=='package')throw Error('invalid_config_baseline_definition')
  if(e.packagePath!==undefined&&typeof e.packagePath!=='string')throw Error('invalid_config_baseline_definition')
 }
 return v as unknown as ConfigBaselineDefinition
}

function baseline(row:Record<string,unknown>):ConfigBaselineSpec{
 return {specId:String(row.spec_id),version:Number(row.version),name:String(row.name),description:String(row.description),
  model:row.model==='switch'?'switch':'server',status:String(row.status) as ConfigBaselineSpec['status'],isDefault:Number(row.is_default)===1,
  definition:JSON.parse(String(row.definition_json)) as ConfigBaselineDefinition,
  source:JSON.parse(String(row.source_json)) as Record<string,unknown>,
  createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),publishedAt:row.published_at==null?null:Number(row.published_at)}
}
function template(row:Record<string,unknown>):DebugBundleTemplate{
 return {templateId:String(row.template_id),version:Number(row.version),name:String(row.name),description:String(row.description),
  status:String(row.status) as DebugBundleTemplate['status'],isDefault:Number(row.is_default)===1,
  configBaselineSpecId:String(row.config_baseline_spec_id),configBaselineVersion:Number(row.config_baseline_version),
  performanceBaseline:JSON.parse(String(row.performance_baseline_json)) as Record<string,unknown>,
  switches:JSON.parse(String(row.switches_json)) as Record<string,unknown>,
  createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),publishedAt:row.published_at==null?null:Number(row.published_at)}
}
function observation(row:Record<string,unknown>):ConfigObservation{
 return {observationId:String(row.observation_id),objectRef:String(row.object_ref),source:String(row.source) as ConfigObservation['source'],
  sampledAt:Number(row.sampled_at),recordedAt:Number(row.recorded_at),state:String(row.state) as ConfigObservation['state'],
  values:JSON.parse(String(row.values_json)) as Record<string,unknown>,requestKey:row.request_key==null?null:String(row.request_key)}
}
function gate(row:Record<string,unknown>):ConfigUpdateGate{
 return {gateId:String(row.gate_id),objectRef:String(row.object_ref),requestKey:String(row.request_key),
  state:String(row.state) as ConfigUpdateGate['state'],requiresReboot:Number(row.requires_reboot)===1,
  preview:JSON.parse(String(row.preview_json)) as Record<string,unknown>,createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),
  approvedAt:row.approved_at==null?null:Number(row.approved_at),rebootObservedAt:row.reboot_observed_at==null?null:Number(row.reboot_observed_at),verifiedAt:row.verified_at==null?null:Number(row.verified_at),lastCheckAt:row.last_check_at==null?null:Number(row.last_check_at),lastCheckReason:row.last_check_reason==null?null:String(row.last_check_reason)}
}

/**
 * Versioned desired-state store for the 基线与组合模板 settings page and the
 * seeding wizards. All writes are small synchronous SQLite transactions.
 * Observations are a separate, append-only stream and can never mutate a template.
 */
export class ConfigManagement{
 private readonly store:Store
 private readonly now:()=>number
 constructor(store:Store,now:()=>number=Date.now){this.store=store;this.now=now}

 listConfigBaselineSpecs():ConfigBaselineSpec[]{
  return this.store.readTx(d=>d.prepare('SELECT * FROM config_baseline_specs ORDER BY spec_id,version').all().map(baseline))
 }
 getConfigBaselineSpec(specId:string,version?:number):ConfigBaselineSpec{
  const row=this.store.readTx(d=>(version===undefined
   ?d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? ORDER BY version DESC LIMIT 1').get(specId)
   :d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)))
  if(!row)throw Error('config_baseline_spec_not_found')
  return baseline(row)
 }
 createConfigBaselineDraft(input:{specId?:string;name:string;description?:string;model?:'server'|'switch';definition:unknown;source?:Record<string,unknown>;baseVersion?:number}):ConfigBaselineSpec{
  const definition=validateConfigBaselineDefinition(input.definition)
  if(typeof input.name!=='string'||!input.name.trim())throw Error('config_baseline_name_required')
  const now=this.now()
  return this.store.writeTx(d=>{
   const specId=input.specId??'baseline:'+randomUUID()
   if(!validId(specId))throw Error('invalid_config_baseline_id')
   if(input.baseVersion!==undefined&&!d.prepare('SELECT 1 FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,input.baseVersion))throw Error('config_baseline_base_missing')
   const max=Number(d.prepare('SELECT max(version) AS v FROM config_baseline_specs WHERE spec_id=?').get(specId)?.v??0)
   d.prepare("INSERT INTO config_baseline_specs(spec_id,version,name,description,model,status,is_default,definition_json,source_json,created_at,updated_at) VALUES(?,?,?,?,?,'draft',0,?,?,?,?)")
    .run(specId,max+1,input.name.trim(),input.description??'',input.model??'server',JSON.stringify(definition),JSON.stringify(input.source??{}),now,now)
   return baseline(d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,max+1)!)
  })
 }
 updateConfigBaselineDraft(specId:string,version:number,patch:{name?:string;description?:string;definition?:unknown;source?:Record<string,unknown>}):ConfigBaselineSpec{
  const now=this.now()
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)
   if(!row)throw Error('config_baseline_spec_not_found')
   if(row.status!=='draft')throw Error('config_baseline_published_immutable')
   const definition=patch.definition===undefined?JSON.parse(String(row.definition_json)):validateConfigBaselineDefinition(patch.definition)
   d.prepare("UPDATE config_baseline_specs SET name=?,description=?,definition_json=?,source_json=?,updated_at=? WHERE spec_id=? AND version=? AND status='draft'")
    .run(patch.name??String(row.name),patch.description??String(row.description),JSON.stringify(definition),JSON.stringify(patch.source??JSON.parse(String(row.source_json))),now,specId,version)
   return baseline(d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)!)
  })
 }
 publishConfigBaselineDraft(specId:string,version:number):ConfigBaselineSpec{
  const now=this.now()
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)
   if(!row)throw Error('config_baseline_spec_not_found')
   if(row.status!=='draft')throw Error('config_baseline_not_draft')
   d.prepare("UPDATE config_baseline_specs SET status='published',published_at=?,updated_at=? WHERE spec_id=? AND version=?").run(now,now,specId,version)
   return baseline(d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)!)
  })
 }
 setDefaultConfigBaseline(specId:string,version:number):ConfigBaselineSpec{
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT status FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)
   if(!row)throw Error('config_baseline_spec_not_found')
   if(row.status!=='published')throw Error('config_baseline_not_published')
   d.prepare('UPDATE config_baseline_specs SET is_default=0 WHERE is_default=1').run()
   d.prepare('UPDATE config_baseline_specs SET is_default=1 WHERE spec_id=? AND version=?').run(specId,version)
   return baseline(d.prepare('SELECT * FROM config_baseline_specs WHERE spec_id=? AND version=?').get(specId,version)!)
  })
 }

 listDebugBundleTemplates():DebugBundleTemplate[]{
  return this.store.readTx(d=>d.prepare('SELECT * FROM debug_bundle_templates ORDER BY template_id,version').all().map(template))
 }
 getDebugBundleTemplate(templateId:string,version?:number):DebugBundleTemplate{
  const row=this.store.readTx(d=>(version===undefined
   ?d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? ORDER BY version DESC LIMIT 1').get(templateId)
   :d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)))
  if(!row)throw Error('debug_bundle_template_not_found')
  return template(row)
 }
 createDebugBundleTemplateDraft(input:{templateId?:string;name:string;description?:string;configBaselineSpecId:string;configBaselineVersion:number;performanceBaseline?:Record<string,unknown>;switches?:Record<string,unknown>}):DebugBundleTemplate{
  const now=this.now()
  return this.store.writeTx(d=>{
   if(!d.prepare('SELECT 1 FROM config_baseline_specs WHERE spec_id=? AND version=?').get(input.configBaselineSpecId,input.configBaselineVersion))throw Error('config_baseline_spec_not_found')
   const templateId=input.templateId??'bundle:'+randomUUID()
   if(!validId(templateId))throw Error('invalid_debug_bundle_id')
   const max=Number(d.prepare('SELECT max(version) AS v FROM debug_bundle_templates WHERE template_id=?').get(templateId)?.v??0)
   d.prepare("INSERT INTO debug_bundle_templates(template_id,version,name,description,status,is_default,config_baseline_spec_id,config_baseline_version,performance_baseline_json,switches_json,created_at,updated_at) VALUES(?,?,?,?,'draft',0,?,?,?,?,?,?)")
    .run(templateId,max+1,input.name,input.description??'',input.configBaselineSpecId,input.configBaselineVersion,JSON.stringify(input.performanceBaseline??{}),JSON.stringify(input.switches??{}),now,now)
   return template(d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,max+1)!)
  })
 }
 updateDebugBundleTemplateDraft(templateId:string,version:number,patch:{name?:string;description?:string;configBaselineSpecId?:string;configBaselineVersion?:number;performanceBaseline?:Record<string,unknown>;switches?:Record<string,unknown>}):DebugBundleTemplate{
  const now=this.now()
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)
   if(!row)throw Error('debug_bundle_template_not_found')
   if(row.status!=='draft')throw Error('debug_bundle_template_published_immutable')
   d.prepare('UPDATE debug_bundle_templates SET name=?,description=?,config_baseline_spec_id=?,config_baseline_version=?,performance_baseline_json=?,switches_json=?,updated_at=? WHERE template_id=? AND version=?')
    .run(patch.name??String(row.name),patch.description??String(row.description),patch.configBaselineSpecId??String(row.config_baseline_spec_id),patch.configBaselineVersion??Number(row.config_baseline_version),JSON.stringify(patch.performanceBaseline??JSON.parse(String(row.performance_baseline_json))),JSON.stringify(patch.switches??JSON.parse(String(row.switches_json))),now,templateId,version)
   return template(d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)!)
  })
 }
 publishDebugBundleTemplate(templateId:string,version:number):DebugBundleTemplate{
  const now=this.now()
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)
   if(!row)throw Error('debug_bundle_template_not_found')
   if(row.status!=='draft')throw Error('debug_bundle_template_not_draft')
   d.prepare("UPDATE debug_bundle_templates SET status='published',published_at=?,updated_at=? WHERE template_id=? AND version=?").run(now,now,templateId,version)
   return template(d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)!)
  })
 }
 setDefaultDebugBundleTemplate(templateId:string,version:number):DebugBundleTemplate{
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT status FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)
   if(!row)throw Error('debug_bundle_template_not_found')
   if(row.status!=='published')throw Error('debug_bundle_template_not_published')
   d.prepare('UPDATE debug_bundle_templates SET is_default=0 WHERE is_default=1').run()
   d.prepare('UPDATE debug_bundle_templates SET is_default=1 WHERE template_id=? AND version=?').run(templateId,version)
   return template(d.prepare('SELECT * FROM debug_bundle_templates WHERE template_id=? AND version=?').get(templateId,version)!)
  })
 }

 getAssetDebugBinding(objectRef:string):AssetDebugBinding|null{
  const row=this.store.readTx(d=>d.prepare('SELECT * FROM asset_debug_bindings WHERE object_ref=?').get(objectRef))
  if(!row)return null
  return {objectRef:String(row.object_ref),templateId:String(row.template_id),templateVersion:Number(row.template_version),stageSwitches:JSON.parse(String(row.stage_switches_json)),overrides:JSON.parse(String(row.overrides_json)),boundAt:Number(row.bound_at),updatedAt:Number(row.updated_at)}
 }
 bindAssetDebugTemplate(input:{objectRef:string;templateId:string;templateVersion:number;stageSwitches?:Record<string,unknown>;overrides?:Record<string,unknown>}):AssetDebugBinding{
  const asset=this.store.readTx(d=>d.prepare('SELECT 1 AS ok FROM ops_assets WHERE object_ref=?').get(input.objectRef))
  if(!asset)throw Error('asset_not_found')
  const now=this.now()
  this.store.writeTx(d=>{
   const exists=d.prepare('SELECT status FROM debug_bundle_templates WHERE template_id=? AND version=?').get(input.templateId,input.templateVersion)
   if(!exists)throw Error('debug_bundle_template_not_found')
   if(exists.status!=='published')throw Error('debug_bundle_template_not_published')
   d.prepare('INSERT INTO asset_debug_bindings(object_ref,template_id,template_version,stage_switches_json,overrides_json,bound_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(object_ref) DO UPDATE SET template_id=excluded.template_id,template_version=excluded.template_version,stage_switches_json=excluded.stage_switches_json,overrides_json=excluded.overrides_json,updated_at=excluded.updated_at')
    .run(input.objectRef,input.templateId,input.templateVersion,JSON.stringify(input.stageSwitches??{}),JSON.stringify(input.overrides??{}),now,now)
  })
  return this.getAssetDebugBinding(input.objectRef)!
 }
 listAssetDebugBindings():AssetDebugBinding[]{
  return this.store.readTx(d=>d.prepare('SELECT * FROM asset_debug_bindings ORDER BY object_ref').all().map(r=>({objectRef:String(r.object_ref),templateId:String(r.template_id),templateVersion:Number(r.template_version),stageSwitches:JSON.parse(String(r.stage_switches_json)) as Record<string,unknown>,overrides:JSON.parse(String(r.overrides_json)) as Record<string,unknown>,boundAt:Number(r.bound_at),updatedAt:Number(r.updated_at)})))
 }

 /** Append a config observation. Never writes any template/spec/binding row. */
 recordConfigObservation(input:{objectRef:string;source?:'umodel_cache'|'mcp_live';sampledAt:number;state?:'ok'|'partial'|'empty'|'error';values:Record<string,unknown>;requestKey?:string}):ConfigObservation{
  const now=this.now()
  if(!Number.isSafeInteger(input.sampledAt)||input.sampledAt<=0)throw Error('invalid_config_observation_time')
  return this.store.writeTx(d=>{
   if(!d.prepare('SELECT 1 AS ok FROM ops_assets WHERE object_ref=?').get(input.objectRef))throw Error('asset_not_found')
   if(input.requestKey){
    const prior=d.prepare('SELECT * FROM config_observations WHERE request_key=?').get(input.requestKey)
    if(prior)return observation(prior)
   }
   const id='config-obs:'+randomUUID()
   d.prepare('INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json,request_key) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,input.objectRef,input.source??'mcp_live',input.sampledAt,now,input.state??'ok',JSON.stringify(input.values),input.requestKey??null)
   return observation(d.prepare('SELECT * FROM config_observations WHERE observation_id=?').get(id)!)
  })
 }
 listConfigObservations(objectRef:string,limit=20):ConfigObservation[]{
  return this.store.readTx(d=>d.prepare('SELECT * FROM config_observations WHERE object_ref=? ORDER BY sampled_at DESC, recorded_at DESC LIMIT ?').all(objectRef,limit).map(observation))
 }
 latestConfigObservation(objectRef:string):ConfigObservation|null{
  const rows=this.listConfigObservations(objectRef,1);return rows[0]??null
 }

 createConfigUpdateGate(input:{objectRef:string;requestKey:string;requiresReboot:boolean;preview:Record<string,unknown>}):ConfigUpdateGate{
  const now=this.now()
  return this.store.writeTx(d=>{
   const prior=d.prepare('SELECT * FROM config_update_gates WHERE request_key=?').get(input.requestKey)
   if(prior)return gate(prior)
   const id='config-gate:'+randomUUID()
   d.prepare("INSERT INTO config_update_gates(gate_id,object_ref,request_key,state,requires_reboot,preview_json,created_at,updated_at) VALUES(?,?,?,'previewed',?,?,?,?)")
    .run(id,input.objectRef,input.requestKey,Number(input.requiresReboot),JSON.stringify(input.preview),now,now)
   return gate(d.prepare('SELECT * FROM config_update_gates WHERE gate_id=?').get(id)!)
  })
 }
 advanceConfigUpdateGate(gateId:string,to:'approved'|'awaiting_reboot'|'verifying'|'verified'|'failed'|'cancelled',observationId?:string):ConfigUpdateGate{
  const now=this.now()
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT * FROM config_update_gates WHERE gate_id=?').get(gateId)
   if(!row)throw Error('config_update_gate_not_found')
   const from=String(row.state)
   const allowed:Record<string,string[]>={previewed:['approved','cancelled'],approved:['awaiting_reboot','verifying','cancelled'],awaiting_reboot:['verifying','failed'],verifying:['verified','failed']}
   if(!(allowed[from]??[]).includes(to))throw Error('invalid_config_update_gate_transition')
   if(from==='approved'&&(to==='verifying'&&row.requires_reboot===1||to==='awaiting_reboot'&&row.requires_reboot!==1))throw Error('invalid_config_update_gate_transition')
   if(to==='verified'||from==='awaiting_reboot'&&to==='verifying'){
    if(!observationId||!d.prepare("SELECT 1 FROM config_observations WHERE observation_id=? AND object_ref=? AND source='mcp_live' AND state='ok' AND sampled_at>?").get(observationId,row.object_ref!,row.approved_at!))throw Error('config_update_evidence_invalid')
   }
   if(to==='approved')d.prepare('UPDATE config_update_gates SET state=?,updated_at=?,approved_at=? WHERE gate_id=?').run(to,now,now,gateId)
   else if(from==='awaiting_reboot'&&to==='verifying')d.prepare('UPDATE config_update_gates SET state=?,updated_at=?,reboot_observed_at=? WHERE gate_id=?').run(to,now,now,gateId)
   else if(to==='verified')d.prepare('UPDATE config_update_gates SET state=?,updated_at=?,verified_at=? WHERE gate_id=?').run(to,now,now,gateId)
   else d.prepare('UPDATE config_update_gates SET state=?,updated_at=? WHERE gate_id=?').run(to,now,gateId)
   return gate(d.prepare('SELECT * FROM config_update_gates WHERE gate_id=?').get(gateId)!)
  })
 }
 recordConfigUpdateGateCheck(gateId:string,reason:string):ConfigUpdateGate{
  const now=this.now(),why=reason.slice(0,500)
  return this.store.writeTx(d=>{
   const row=d.prepare('SELECT state FROM config_update_gates WHERE gate_id=?').get(gateId)
   if(!row)throw Error('config_update_gate_not_found')
    const state=String(row.state)
    if(state!=='awaiting_reboot'&&state!=='verifying')throw Error('config_update_gate_not_awaiting_reboot')
   d.prepare('UPDATE config_update_gates SET last_check_at=?,last_check_reason=?,updated_at=? WHERE gate_id=?').run(now,why,now,gateId)
   return gate(d.prepare('SELECT * FROM config_update_gates WHERE gate_id=?').get(gateId)!)
  })
 }
 listConfigUpdateGates(objectRef?:string):ConfigUpdateGate[]{
  return this.store.readTx(d=>(objectRef===undefined?d.prepare('SELECT * FROM config_update_gates ORDER BY created_at,gate_id').all():d.prepare('SELECT * FROM config_update_gates WHERE object_ref=? ORDER BY created_at,gate_id').all(objectRef)).map(gate))
 }
}
