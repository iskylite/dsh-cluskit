import {createHash} from 'node:crypto'
import {canonicalMcpJson,mcpPlan,type McpPlan} from '@cluskit/plugin-ops-mcp'
import type {ActionAuthority,ActionBindingRef,ActionPreparedValidator} from '@cluskit/plugin-ops-store'
import {isAbsolute,normalize} from 'node:path'
import type {ConfigurationAuditControl,ChangePreview} from './config-audit-control.ts'
import type {ServingReadSources} from './serving-probe.ts'
import {verifyConfigurationFile,type ReviewedFile} from './config-change-artifacts.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Draft=ReturnType<ConfigurationAuditControl['previewChange']>
type Source={ref:string;selection:McpPlan;revision:number}
type Artifact=ReviewedFile&{ref:string}
type Backup=Artifact&{targetRefs:string[];generation:number;scopeDigest:string}
export type ChangePreflightProfile={
 profileId:string;binding:ActionBindingRef;artifact:Artifact;backup:Backup
 drain:Source;probe:Source;rollback?:Artifact
}
const digest=(value:unknown)=>createHash('sha256').update(canonicalMcpJson(value)).digest('hex')
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(v)
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x))
function closed(value:unknown,fields:readonly string[],optional:readonly string[]=[]){
 if(!object(value)||fields.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!fields.includes(k)&&!optional.includes(k)))throw Error('invalid_configuration_change_profile')
 return value
}
function filePin(p:unknown,extra:string[]=[]):Artifact{
 const f=closed(p,['ref','path','sha256','maxBytes',...extra])
 if(!id(f.ref)||typeof f.path!=='string'||!isAbsolute(f.path)||normalize(f.path)!==f.path||!sha(f.sha256)||!integer(f.maxBytes)||f.maxBytes>16*1024**3)throw Error('invalid_configuration_change_profile')
 return {ref:f.ref,path:f.path,sha256:f.sha256,maxBytes:f.maxBytes}
}
function source(value:unknown):Source{
 const s=closed(value,['ref','revision','selection'])
 if(!id(s.ref)||!integer(s.revision))throw Error('invalid_configuration_change_profile')
 return {ref:s.ref,revision:s.revision,selection:mcpPlan(s.selection)}
}
export function changePreflightProfiles(value:unknown):ChangePreflightProfile[]{
 if(!Array.isArray(value)||value.length>16_384)throw Error('invalid_configuration_change_profile')
 const ids=new Set<string>()
 return value.map(v=>{
  const p=closed(v,['profileId','binding','artifact','backup','drain','probe'],['rollback']),b=closed(p.binding,['bindingId','version','sha256'])
  if(!id(p.profileId)||ids.has(p.profileId)||!id(b.bindingId)||!integer(b.version)||!sha(b.sha256))throw Error('invalid_configuration_change_profile')
  ids.add(p.profileId)
  const raw=closed(p.backup,['ref','path','sha256','maxBytes','targetRefs','generation','scopeDigest'])
  if(!Array.isArray(raw.targetRefs)||!raw.targetRefs.length||raw.targetRefs.length>16_384||!raw.targetRefs.every(id)||new Set(raw.targetRefs).size!==raw.targetRefs.length||!integer(raw.generation)||!sha(raw.scopeDigest))
   throw Error('invalid_configuration_change_profile')
  const drain=source(p.drain),probe=source(p.probe)
  if(drain.ref===probe.ref||drain.selection.connectionId===probe.selection.connectionId&&drain.selection.toolName===probe.selection.toolName)throw Error('configuration_change_sources_not_independent')
  const artifact=filePin(p.artifact),backup=filePin(raw,['targetRefs','generation','scopeDigest'])
  if(artifact.path===backup.path||artifact.sha256===backup.sha256)throw Error('configuration_change_backup_not_independent')
  return {profileId:p.profileId,binding:{bindingId:b.bindingId,version:b.version,sha256:b.sha256},
   artifact,backup:{...backup,targetRefs:[...raw.targetRefs].sort(),generation:raw.generation,scopeDigest:raw.scopeDigest},
   drain,probe,...p.rollback===undefined?{}:{rollback:filePin(p.rollback)}}
 })
}

/** Compare reviewed inventory, file bytes and source contracts. Reading a source
 * Schema here is deliberately not a drain observation or a write permit. */
export class ConfigurationChangePreflight{
 #active=false
 constructor(readonly profiles:readonly ChangePreflightProfile[],readonly authority:Pick<ActionAuthority,'hasLocalConfigurationDomain'|'reviewConfigurationBinding'|'reviewConfigurationBindingIn'|'configurationDraftReceipt'|'configurationDraftIn'|'configurationOriginalIn'|'retainConfigurationDraft'>|undefined,
             readonly sources:Pick<ServingReadSources,'preview'|'previewIn'>|undefined){}
 list(){return this.profiles.map(p=>({profileId:p.profileId,bindingRef:p.binding.bindingId,artifactRef:p.artifact.ref,backupRef:p.backup.ref}))}
 async inspect(profileId:string,sessionId:string,readDraft:()=>Draft,signal?:AbortSignal){
  if(this.#active)throw Error('configuration_change_preflight_busy')
  this.#active=true
  try{return await this.#inspect(profileId,sessionId,readDraft,signal)}finally{this.#active=false}
 }
 /** Copies a verified preview into the existing immutable owner receipt
  * ledger. It deliberately creates no Task, Operation, mandate or hold. */
 async retain(ownerId:string,q:{profileId:string;sessionId:string;requestKey:string;expectedEvidenceDigest:string;draft:ChangePreview},audit:Pick<ConfigurationAuditControl,'previewChange'|'previewChangeIn'>){
  if(!this.authority||!this.sources||!id(q.profileId)||!id(q.sessionId)||!id(q.requestKey)||!sha(q.expectedEvidenceDigest))
   throw Error('invalid_configuration_request')
  const input=structuredClone(q)
  const intentDigest=digest({profileId:input.profileId,evidence:input.expectedEvidenceDigest,draft:input.draft})
  const scope={sessionId:input.sessionId,requestKey:input.requestKey,intentDigest}
  const old=this.authority.configurationDraftReceipt<RetainedConfigurationDraft>(scope)
  if(old)return {draft:old,replayed:true}
  const evidence=await this.inspect(input.profileId,input.sessionId,()=>audit.previewChange(ownerId,input.draft))
  if(evidence.evidenceDigest!==input.expectedEvidenceDigest)throw Error('configuration_change_preflight_scope_changed')
  const profile=this.profiles.find(p=>p.profileId===input.profileId)!
  return this.authority.retainConfigurationDraft({...scope,expectedGeneration:evidence.generation},tx=>{
   const plan=audit.previewChangeIn(tx,ownerId,input.draft)
   const pins=this.#pins(profile,input.sessionId,tx)
   if(plan.previewDigest!==evidence.previewDigest||digest(pins)!==digest({binding:evidence.binding,drainCatalog:evidence.drainCatalog,probeCatalog:evidence.probeCatalog}))
    throw Error('configuration_change_preflight_scope_changed')
   return {kind:'configuration_change_draft_v1' as const,profileId:input.profileId,requestKey:input.requestKey,plan,evidence,executable:false as const}
  })
 }
 read(sessionId:string,requestKey:string){
  if(!this.authority)throw Error('configuration_change_preflight_unavailable')
  return this.authority.configurationDraftReceipt<RetainedConfigurationDraft>({sessionId,requestKey})
 }
 #pins(profile:ChangePreflightProfile,sessionId:string,tx?:Tx){
  const binding=tx?this.authority!.reviewConfigurationBindingIn(tx,sessionId,profile.binding,true):this.authority!.reviewConfigurationBinding(sessionId,profile.binding)
  const scheduler={...profile.drain,parser:'cluskit_serving_scheduler_v1' as const},business={...profile.probe,parser:'cluskit_serving_probe_v1' as const}
  const drain=tx?this.sources!.previewIn(tx,scheduler):this.sources!.preview(scheduler)
  const probe=tx?this.sources!.previewIn(tx,business):this.sources!.preview(business)
  return {binding,drainCatalog:drain.catalogDigest,probeCatalog:probe.catalogDigest}
 }
 /** Retained bytes are historical. Re-check the selected deployment pins
  * before consuming drain evidence, not just at the first preview. */
 assertProfileScope(profile:ChangePreflightProfile,before:Draft){
  const d=before.draft
  const targets=d.batches.flatMap(batch=>batch.targets.map(t=>t.objectRef)).sort()
  if(d.bindingRef!==profile.binding.bindingId||d.artifact.ref!==profile.artifact.ref||d.artifact.sha256!==profile.artifact.sha256||
     d.backupRef!==profile.backup.ref||before.drainRef!==profile.drain.ref||d.probeRef!==profile.probe.ref||
     before.generation!==profile.backup.generation||before.scopeDigest!==profile.backup.scopeDigest||
     canonicalMcpJson(targets)!==canonicalMcpJson(profile.backup.targetRefs))
   throw Error('configuration_change_preflight_scope_changed')
  const rollback=d.reversibility.kind==='restore_artifact'?profile.rollback:undefined
  if(d.reversibility.kind==='restore_artifact'&&(!rollback||d.reversibility.artifactRef!==rollback.ref||d.reversibility.sha256!==rollback.sha256))
   throw Error('configuration_change_compensation_unavailable')
  return rollback
 }
 async #inspect(profileId:string,sessionId:string,readDraft:()=>Draft,signal?:AbortSignal){
  const profile=this.profiles.find(p=>p.profileId===profileId)
  if(!profile||!this.authority||!this.sources||!id(sessionId))throw Error('configuration_change_preflight_unavailable')
  const before=readDraft(),rollback=this.assertProfileScope(profile,before)
  const pins=()=>this.#pins(profile,sessionId)
  const approved=pins()
  signal?.throwIfAborted()
  const checked=(file:ReviewedFile)=>verifyConfigurationFile(file,signal).catch(error=>{
   signal?.throwIfAborted()
   if(error instanceof Error&&/^configuration_artifact_[a-z_]+$/.test(error.message))throw error
   throw Error('configuration_artifact_unavailable')
  })
  const artifact=await checked(profile.artifact),backup=await checked(profile.backup)
  const recovery=rollback?await checked(rollback):null
  signal?.throwIfAborted()
  if(readDraft().previewDigest!==before.previewDigest||digest(pins())!==digest(approved))throw Error('configuration_change_preflight_scope_changed')
  const result={previewDigest:before.previewDigest,generation:before.generation,scopeDigest:before.scopeDigest,
   artifact:{ref:profile.artifact.ref,...artifact},backup:{ref:profile.backup.ref,...backup},recovery,
   ...approved,remaining:['prove_current_drained','observe_independent_business_probe','verify_backup_restore','confirm_owner_and_reserve'],
   executable:false as const}
  return {...result,evidenceDigest:digest(result)}
 }
}

export type RetainedConfigurationDraft={kind:'configuration_change_draft_v1';requestKey:string;profileId:string;plan:Draft
 evidence:Awaited<ReturnType<ConfigurationChangePreflight['inspect']>>;executable:false}
